//! `token-tax-backfill` — 代币税率信息全量回填/补漏（全局表 `token_tax_profiles`）。
//!
//! 用法：
//!   richer-cli token-tax-backfill [--commit] [--platform both|flap|fourmeme]
//!        [--days N | --from ISO --to ISO] [--limit N] [--only-missing]
//!        [--workers N] [--batch N] [--rpc-url URL]
//!
//! 口径（链上 view 为唯一权威；只读 eth_call，零 gas）：
//! - flap：`Portal.getTokenV8Safe(token)` → tokenVersion / buyTaxRate / sellTaxRate
//!   （已是 bps，100 = 1%）/ quoteTokenAddress / lpFeeProfile / dexId；协议费 1% = 100 bps。
//! - four.meme：`TokenManagerHelper3.getTokenInfo(token)`（tradingFeeRate 100/10000 = 1%）
//!   + `TokenManager2._tokenInfos(token)`（template → creatorType=(t>>10)&0x3F、
//!   X Mode bit 0x10000）。creatorType 0=标准币无税；5=TaxToken（feeRate() 已是 bps，
//!   买卖同率）；8/9=TaxToken8/9（feeRateBuy()/feeRateSell() 是**百分数**，×100 转 bps）。
//! - 读失败 = `read_status='failed'` 且税率列 NULL（绝不冒充 0）；`--only-missing`
//!   只跳过 `read_status='ok'` 的票，失败/未读的下次自动重试。
//! - 缺省 dry-run 只统计 token 宇宙（零 RPC 零写库）；`--commit` 才拉链上并 upsert。

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use richer_collector::config::{resolve_ankr_http_from_env, BSC_DATASEED_RPC_URL};
use richer_engine::r#abstract::live::adapters::prod::{
    HttpRequest, PgFilter, PostgrestStore, RawHttpTransport, SafeCurlTransport, SelectSpec,
    StdEnvConfig,
};
use serde_json::{json, Value};

pub const MULTICALL3: &str = "0xcA11bde05977b3631167028862bE2a173976CA11";
pub const FLAP_PORTAL: &str = "0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0";
pub const FM_HELPER3: &str = "0xF251F83e40a78868FcfA3FA4599Dad6494E46034";
pub const FM_TOKEN_MANAGER2: &str = "0x5c952063c7fc8610FFDB798152D69F0B9550762b";
pub const ZERO_ADDR: &str = "0x0000000000000000000000000000000000000000";
pub const TAX_TABLE: &str = "token_tax_profiles";
pub const TAX_SCHEMA_VERSION: i64 = 1;
pub const FLAP_PROTOCOL_FEE_BPS: i64 = 100;
pub const PAGE_LIMIT: usize = 1000;
pub const UPSERT_BATCH: usize = 200;

fn arg<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1))
        .map(|s| s.as_str())
}

fn flag(args: &[String], name: &str) -> bool {
    args.iter().any(|a| a == name)
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

// ───────────────────────────── ABI helpers ─────────────────────────────

/// 4-byte function selector = keccak256(signature)[0..4].
pub fn selector4(signature: &str) -> [u8; 4] {
    let h = richer_collector::abi::keccak256(signature.as_bytes());
    [h[0], h[1], h[2], h[3]]
}

pub fn hex_decode(s: &str) -> Result<Vec<u8>, String> {
    let t = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")).unwrap_or(s);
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
    let t = addr.strip_prefix("0x").or_else(|| addr.strip_prefix("0X")).unwrap_or(addr);
    if t.len() != 40 {
        return Err(format!("地址长度非法: {addr}"));
    }
    let bytes = hex_decode(t)?;
    let mut w = [0u8; 32];
    w[12..].copy_from_slice(&bytes);
    Ok(w)
}

fn pad32(data: &[u8]) -> Vec<u8> {
    let mut out = data.to_vec();
    while out.len() % 32 != 0 {
        out.push(0);
    }
    out
}

pub fn encode_call_addr(sel: &[u8; 4], addr: &str) -> Result<Vec<u8>, String> {
    let mut out = sel.to_vec();
    out.extend_from_slice(&addr_word(addr)?);
    Ok(out)
}

pub fn encode_call_noargs(sel: &[u8; 4]) -> Vec<u8> {
    sel.to_vec()
}

/// Encode `aggregate3((address,bool,bytes)[])` calldata.
pub fn encode_multicall3(calls: &[(String, bool, Vec<u8>)]) -> Result<Vec<u8>, String> {
    let sel = selector4("aggregate3((address,bool,bytes)[])");
    let mut out = Vec::new();
    out.extend_from_slice(&sel);
    // offset to array = 0x20
    out.extend_from_slice(&u256_usize(0x20));
    // array length
    out.extend_from_slice(&u256_usize(calls.len()));
    // element offsets (relative to start of the head right after length)
    let n = calls.len();
    let mut tails: Vec<Vec<u8>> = Vec::with_capacity(n);
    for (target, allow_failure, data) in calls {
        let mut elem = Vec::new();
        elem.extend_from_slice(&addr_word(target)?);
        elem.extend_from_slice(&u256_usize(if *allow_failure { 1 } else { 0 }));
        // bytes offset within element = 0x60 (3 head words)
        elem.extend_from_slice(&u256_usize(0x60));
        elem.extend_from_slice(&u256_usize(data.len()));
        elem.extend_from_slice(&pad32(data));
        tails.push(elem);
    }
    let mut off = (n * 32) as u64;
    for t in &tails {
        out.extend_from_slice(&u256_usize(off as usize));
        off += t.len() as u64;
    }
    for t in &tails {
        out.extend_from_slice(t);
    }
    Ok(out)
}

fn u256_usize(v: usize) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[24..].copy_from_slice(&(v as u64).to_be_bytes());
    w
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
    Ok(richer_collector::abi::word_to_decimal(w))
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

fn read_u256_len(bytes: &[u8], offset: usize) -> Result<usize, String> {
    if offset + 32 > bytes.len() {
        return Err("ABI 动态偏移越界".to_string());
    }
    let w = &bytes[offset..offset + 32];
    if w[..24].iter().any(|&b| b != 0) {
        return Err("动态长度超出 usize".to_string());
    }
    let mut v = [0u8; 8];
    v.copy_from_slice(&w[24..32]);
    let n = u64::from_be_bytes(v) as usize;
    if n > bytes.len() {
        return Err("ABI 动态长度越界".to_string());
    }
    Ok(n)
}

/// Decode `aggregate3` return `(bool success, bytes returnData)[]`.
/// Each element is `Ok(returnData)` on success=true, `Err("call_failed")` otherwise.
pub fn decode_aggregate3(hex: &str) -> Result<Vec<Result<Vec<u8>, String>>, String> {
    let bytes = hex_decode(hex)?;
    if bytes.len() < 32 {
        return Err("aggregate3 返回为空".to_string());
    }
    let arr_start = read_u256_len(&bytes, 0)?;
    if arr_start + 32 > bytes.len() {
        return Err("aggregate3 数组偏移越界".to_string());
    }
    let len = read_u256_len(&bytes, arr_start)?;
    let base = arr_start + 32;
    if base + len * 32 > bytes.len() {
        return Err("aggregate3 元素偏移表越界".to_string());
    }
    let mut out = Vec::with_capacity(len);
    for i in 0..len {
        let rel = read_u256_len(&bytes, base + i * 32)?;
        let elem = base
            .checked_add(rel)
            .ok_or_else(|| "aggregate3 元素偏移溢出".to_string())?;
        if elem + 64 > bytes.len() {
            return Err("aggregate3 元素越界".to_string());
        }
        let success = read_word_u64(&bytes, elem / 32)? != 0;
        let bytes_rel = read_u256_len(&bytes, elem + 32)?;
        let bs = elem
            .checked_add(bytes_rel)
            .ok_or_else(|| "aggregate3 bytes 偏移溢出".to_string())?;
        let blen = read_u256_len(&bytes, bs)?;
        let data_start = bs + 32;
        let data_end = data_start
            .checked_add(blen)
            .ok_or_else(|| "aggregate3 bytes 长度溢出".to_string())?;
        if data_end > bytes.len() {
            return Err("aggregate3 bytes 数据越界".to_string());
        }
        if success {
            out.push(Ok(bytes[data_start..data_end].to_vec()));
        } else {
            out.push(Err("call_failed".to_string()));
        }
    }
    Ok(out)
}

// ───────────────────────────── flap parsing ─────────────────────────────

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
    let quote_token = if quote_addr.eq_ignore_ascii_case(ZERO_ADDR) {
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

// ───────────────────────────── four.meme parsing ─────────────────────────────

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

fn bit_of_word(word: &[u8], bit: usize) -> u64 {
    if bit >= 256 || word.len() != 32 {
        return 0;
    }
    let byte_from_end = bit / 8;
    let idx = 31 - byte_from_end;
    ((word[idx] >> (bit % 8)) & 1) as u64
}

fn bits_of_word(word: &[u8], start: usize, width: usize) -> u64 {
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
    let template_dec = richer_collector::abi::word_to_decimal(tpl_word);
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

/// four.meme 税率归一化到 bps：
/// - creatorType 0：无税 (0, 0)
/// - creatorType 5（TaxToken）：feeRate() 已是 bps（单值，买卖同率）
/// - creatorType 8/9（TaxToken8/9）：feeRateBuy()/feeRateSell() 是百分数（1/3/10），×100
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

// ───────────────────────────── JSON-RPC ─────────────────────────────

pub struct JsonRpc {
    url: String,
    transport: SafeCurlTransport,
    next_id: u64,
    retries: usize,
}

impl JsonRpc {
    pub fn new(url: String, retries: usize) -> Self {
        Self {
            url,
            transport: SafeCurlTransport::default().with_timeout_ms(60_000),
            next_id: 1,
            retries,
        }
    }

    fn call_once(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id += 1;
        let body = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        let req = HttpRequest {
            method: "POST".to_string(),
            url: self.url.clone(),
            headers: vec![(
                "Content-Type".to_string(),
                "application/json".to_string(),
            )],
            body: Some(body.to_string()),
            timeout_ms: 60_000,
        };
        let resp = self.transport.request(&req)?;
        let text = resp.body_string();
        let parsed: Value = serde_json::from_str(&text)
            .map_err(|e| format!("RPC 返回非 JSON (HTTP {}): {e}", resp.status))?;
        if let Some(err) = parsed.get("error").filter(|e| !e.is_null()) {
            return Err(format!("RPC error: {err}"));
        }
        if !(200..300).contains(&resp.status) {
            return Err(format!("RPC HTTP {}: {}", resp.status, text));
        }
        parsed
            .get("result")
            .cloned()
            .ok_or_else(|| "RPC 响应缺少 result".to_string())
    }

    pub fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let mut last = String::new();
        for attempt in 0..=self.retries {
            match self.call_once(method, params.clone()) {
                Ok(v) => return Ok(v),
                Err(e) => {
                    last = e;
                    if attempt < self.retries {
                        std::thread::sleep(Duration::from_millis(400 * (attempt as u64 + 1)));
                    }
                }
            }
        }
        Err(last)
    }

    pub fn eth_call(&mut self, to: &str, data: &[u8]) -> Result<String, String> {
        let raw = self.call(
            "eth_call",
            json!([{
                "to": to,
                "data": format!("0x{}", hex_encode(data)),
            }, "latest"]),
        )?;
        raw.as_str()
            .map(|s| s.to_string())
            .ok_or_else(|| format!("eth_call result 非字符串: {raw}"))
    }

    pub fn block_number(&mut self) -> Result<u64, String> {
        let v = self.call("eth_blockNumber", json!([]))?;
        let s = v
            .as_str()
            .ok_or_else(|| format!("eth_blockNumber 返回非字符串: {v}"))?;
        let t = s.strip_prefix("0x").unwrap_or(s);
        u64::from_str_radix(t, 16).map_err(|_| format!("eth_blockNumber 非法: {s}"))
    }

    pub fn multicall(
        &mut self,
        calls: &[(String, bool, Vec<u8>)],
    ) -> Result<Vec<Result<Vec<u8>, String>>, String> {
        let data = encode_multicall3(calls)?;
        let raw = self.eth_call(MULTICALL3, &data)?;
        let out = decode_aggregate3(&raw)?;
        if out.len() != calls.len() {
            return Err(format!(
                "aggregate3 返回条数不符: 期望 {} 实际 {}",
                calls.len(),
                out.len()
            ));
        }
        Ok(out)
    }
}

// ───────────────────────────── row builders ─────────────────────────────

fn truncate_err(s: &str) -> String {
    s.chars().take(500).collect()
}

fn failed_row(
    token: &str,
    platform: &str,
    block: u64,
    source: &str,
    now_iso: &str,
    err: &str,
) -> Value {
    json!({
        "token_address": token,
        "platform": platform,
        "chain_id": 56,
        "buy_tax_bps": Value::Null,
        "sell_tax_bps": Value::Null,
        "is_tax_token": Value::Null,
        "protocol_fee_bps": if platform == "flap" { json!(FLAP_PROTOCOL_FEE_BPS) } else { Value::Null },
        "raw_version": Value::Null,
        "creator_type": Value::Null,
        "template": Value::Null,
        "x_mode": Value::Null,
        "tax_duration_sec": Value::Null,
        "tax_expires_at": Value::Null,
        "lp_fee_profile": Value::Null,
        "dex_id": Value::Null,
        "quote_token": Value::Null,
        "raw": json!({"error": truncate_err(err)}),
        "read_status": "failed",
        "read_error": truncate_err(err),
        "source": source,
        "schema_version": TAX_SCHEMA_VERSION,
        "observed_block": block,
        "last_verified_at": now_iso,
        "updated_at": now_iso,
    })
}

fn flap_row(token: &str, parsed: &FlapTax, block: u64, source: &str, now_iso: &str) -> Value {
    json!({
        "token_address": token,
        "platform": "flap",
        "chain_id": 56,
        "buy_tax_bps": parsed.buy_tax_bps,
        "sell_tax_bps": parsed.sell_tax_bps,
        "is_tax_token": parsed.buy_tax_bps > 0 || parsed.sell_tax_bps > 0,
        "protocol_fee_bps": FLAP_PROTOCOL_FEE_BPS,
        "raw_version": parsed.token_version.to_string(),
        "creator_type": Value::Null,
        "template": Value::Null,
        "x_mode": false,
        "tax_duration_sec": Value::Null,
        "tax_expires_at": Value::Null,
        "lp_fee_profile": parsed.lp_fee_profile,
        "dex_id": parsed.dex_id,
        "quote_token": parsed.quote_token,
        "raw": parsed.to_raw_json(),
        "read_status": "ok",
        "read_error": Value::Null,
        "source": source,
        "schema_version": TAX_SCHEMA_VERSION,
        "observed_block": block,
        "last_verified_at": now_iso,
        "updated_at": now_iso,
    })
}

#[derive(Clone)]
struct FourmemeBase {
    helper: HelperTokenInfo,
    tm2: Tm2TokenTemplate,
    creator_type: u64,
}

fn fourmeme_row(
    token: &str,
    base: &FourmemeBase,
    buy_bps: i64,
    sell_bps: i64,
    phase_b_raw: Value,
    block: u64,
    source: &str,
    now_iso: &str,
) -> Value {
    let protocol_fee = base.helper.trading_fee_rate.parse::<i64>().ok();
    let quote = if base.helper.quote.eq_ignore_ascii_case(ZERO_ADDR) {
        None
    } else {
        Some(base.helper.quote.clone())
    };
    json!({
        "token_address": token,
        "platform": "fourmeme",
        "chain_id": 56,
        "buy_tax_bps": buy_bps,
        "sell_tax_bps": sell_bps,
        "is_tax_token": buy_bps > 0 || sell_bps > 0,
        "protocol_fee_bps": protocol_fee,
        "raw_version": base.helper.version,
        "creator_type": base.creator_type as i64,
        "template": base.tm2.template_dec,
        "x_mode": base.tm2.x_mode,
        "tax_duration_sec": Value::Null,
        "tax_expires_at": Value::Null,
        "lp_fee_profile": Value::Null,
        "dex_id": Value::Null,
        "quote_token": quote,
        "raw": {
            "helperGetTokenInfo": base.helper.to_json(),
            "tokenManager2TokenInfos": base.tm2.to_json(),
            "feeGetters": phase_b_raw,
        },
        "read_status": "ok",
        "read_error": Value::Null,
        "source": source,
        "schema_version": TAX_SCHEMA_VERSION,
        "observed_block": block,
        "last_verified_at": now_iso,
        "updated_at": now_iso,
    })
}

// ───────────────────────────── batch fetchers ─────────────────────────────

pub fn fetch_flap_batch(
    rpc: &mut JsonRpc,
    tokens: &[String],
    block: u64,
    source: &str,
    now_iso: &str,
) -> Vec<Value> {
    let sel_v8 = selector4("getTokenV8Safe(address)");
    let mut rows: Vec<Option<Value>> = vec![None; tokens.len()];
    let mut calls: Vec<(String, bool, Vec<u8>)> = Vec::new();
    let mut idx_map: Vec<usize> = Vec::new();
    for (i, t) in tokens.iter().enumerate() {
        match encode_call_addr(&sel_v8, t) {
            Ok(data) => {
                calls.push((FLAP_PORTAL.to_string(), true, data));
                idx_map.push(i);
            }
            Err(e) => {
                rows[i] = Some(failed_row(t, "flap", block, source, now_iso, &e));
            }
        }
    }
    if !calls.is_empty() {
        match rpc.multicall(&calls) {
            Ok(res) => {
                for (k, r) in res.into_iter().enumerate() {
                    let ti = idx_map[k];
                    let t = &tokens[ti];
                    rows[ti] = Some(match r {
                        Ok(data) => match parse_flap_v8(&data) {
                            Ok(p) => flap_row(t, &p, block, source, now_iso),
                            Err(e) => failed_row(t, "flap", block, source, now_iso, &e),
                        },
                        Err(e) => failed_row(t, "flap", block, source, now_iso, &e),
                    });
                }
            }
            Err(e) => {
                for ti in idx_map {
                    rows[ti] = Some(failed_row(
                        &tokens[ti],
                        "flap",
                        block,
                        source,
                        now_iso,
                        &format!("multicall 失败: {e}"),
                    ));
                }
            }
        }
    }
    rows.into_iter()
        .enumerate()
        .map(|(i, r)| {
            r.unwrap_or_else(|| failed_row(&tokens[i], "flap", block, source, now_iso, "无结果"))
        })
        .collect()
}

pub fn fetch_fourmeme_batch(
    rpc: &mut JsonRpc,
    tokens: &[String],
    block: u64,
    source: &str,
    now_iso: &str,
) -> Vec<Value> {
    let sel_helper = selector4("getTokenInfo(address)");
    let sel_infos = selector4("_tokenInfos(address)");
    let sel_fee_rate = selector4("feeRate()");
    let sel_buy = selector4("feeRateBuy()");
    let sel_sell = selector4("feeRateSell()");

    let mut rows: Vec<Option<Value>> = vec![None; tokens.len()];
    let mut calls_a: Vec<(String, bool, Vec<u8>)> = Vec::new();
    let mut map_a: Vec<(usize, bool)> = Vec::new(); // (token idx, is_tm2)
    for (i, t) in tokens.iter().enumerate() {
        let h = encode_call_addr(&sel_helper, t);
        let m = encode_call_addr(&sel_infos, t);
        match (h, m) {
            (Ok(ha), Ok(ma)) => {
                calls_a.push((FM_HELPER3.to_string(), true, ha));
                map_a.push((i, false));
                calls_a.push((FM_TOKEN_MANAGER2.to_string(), true, ma));
                map_a.push((i, true));
            }
            (Err(e), _) | (_, Err(e)) => {
                rows[i] = Some(failed_row(t, "fourmeme", block, source, now_iso, &e));
            }
        }
    }

    let mut bases: Vec<Option<FourmemeBase>> = vec![None; tokens.len()];
    if !calls_a.is_empty() {
        match rpc.multicall(&calls_a) {
            Ok(res) => {
                let mut helpers: Vec<Option<Result<HelperTokenInfo, String>>> = vec![None; tokens.len()];
                let mut tm2s: Vec<Option<Result<Tm2TokenTemplate, String>>> = vec![None; tokens.len()];
                for (k, r) in res.into_iter().enumerate() {
                    let (ti, is_tm2) = map_a[k];
                    if is_tm2 {
                        tm2s[ti] = Some(match r {
                            Ok(d) => parse_tm2_token_infos(&d),
                            Err(e) => Err(e),
                        });
                    } else {
                        helpers[ti] = Some(match r {
                            Ok(d) => parse_helper_token_info(&d),
                            Err(e) => Err(e),
                        });
                    }
                }
                for i in 0..tokens.len() {
                    if rows[i].is_some() {
                        continue;
                    }
                    let t = &tokens[i];
                    let h = match helpers[i].take() {
                        Some(Ok(h)) => h,
                        Some(Err(e)) => {
                            rows[i] = Some(failed_row(
                                t,
                                "fourmeme",
                                block,
                                source,
                                now_iso,
                                &format!("getTokenInfo 解析失败: {e}"),
                            ));
                            continue;
                        }
                        None => {
                            rows[i] = Some(failed_row(t, "fourmeme", block, source, now_iso, "缺少 getTokenInfo 结果"));
                            continue;
                        }
                    };
                    let m = match tm2s[i].take() {
                        Some(Ok(m)) => m,
                        Some(Err(e)) => {
                            rows[i] = Some(failed_row(
                                t,
                                "fourmeme",
                                block,
                                source,
                                now_iso,
                                &format!("_tokenInfos 解析失败: {e}"),
                            ));
                            continue;
                        }
                        None => {
                            rows[i] = Some(failed_row(t, "fourmeme", block, source, now_iso, "缺少 _tokenInfos 结果"));
                            continue;
                        }
                    };
                    let creator_type = m.creator_type;
                    if creator_type == 0 {
                        let base = FourmemeBase { helper: h, tm2: m, creator_type };
                        rows[i] = Some(fourmeme_row(
                            t,
                            &base,
                            0,
                            0,
                            json!({"type": "none"}),
                            block,
                            source,
                            now_iso,
                        ));
                    } else if matches!(creator_type, 5 | 8 | 9) {
                        bases[i] = Some(FourmemeBase { helper: h, tm2: m, creator_type });
                    } else {
                        rows[i] = Some(failed_row(
                            t,
                            "fourmeme",
                            block,
                            source,
                            now_iso,
                            &format!("未知 creatorType={creator_type}"),
                        ));
                    }
                }
            }
            Err(e) => {
                for (ti, _) in map_a {
                    rows[ti] = Some(failed_row(
                        &tokens[ti],
                        "fourmeme",
                        block,
                        source,
                        now_iso,
                        &format!("multicall A 失败: {e}"),
                    ));
                }
            }
        }
    }

    // Phase B: tax getters for creatorType 5/8/9
    let mut calls_b: Vec<(String, bool, Vec<u8>)> = Vec::new();
    // map: (result index, token idx, kind) kinds: "feeRate" | "buy" | "sell"
    let mut map_b: Vec<(usize, &'static str)> = Vec::new();
    for (i, b) in bases.iter().enumerate() {
        if let Some(base) = b {
            let t = &tokens[i];
            match base.creator_type {
                5 => {
                    calls_b.push((t.clone(), true, encode_call_noargs(&sel_fee_rate)));
                    map_b.push((i, "feeRate"));
                }
                8 | 9 => {
                    calls_b.push((t.clone(), true, encode_call_noargs(&sel_buy)));
                    map_b.push((i, "buy"));
                    calls_b.push((t.clone(), true, encode_call_noargs(&sel_sell)));
                    map_b.push((i, "sell"));
                }
                _ => {}
            }
        }
    }
    if !calls_b.is_empty() {
        match rpc.multicall(&calls_b) {
            Ok(res) => {
                let mut got: HashMap<(usize, &'static str), Result<String, String>> = HashMap::new();
                for (k, r) in res.into_iter().enumerate() {
                    let (ti, kind) = map_b[k];
                    let parsed = match r {
                        Ok(d) => parse_single_uint_dec(&d),
                        Err(e) => Err(e),
                    };
                    got.insert((ti, kind), parsed);
                }
                for (i, b) in bases.iter().enumerate() {
                    let Some(base) = b else { continue };
                    let t = &tokens[i];
                    let norm = match base.creator_type {
                        5 => {
                            let r = got.get(&(i, "feeRate"));
                            match r {
                                Some(Ok(v)) => normalize_fourmeme_tax_bps(5, v, None),
                                Some(Err(e)) => Err(format!("feeRate 调用失败: {e}")),
                                None => Err("缺少 feeRate 结果".to_string()),
                            }
                        }
                        8 | 9 => {
                            let rb = got.get(&(i, "buy"));
                            let rs = got.get(&(i, "sell"));
                            match (rb, rs) {
                                (Some(Ok(bv)), Some(Ok(sv))) => {
                                    normalize_fourmeme_tax_bps(base.creator_type, bv, Some(sv))
                                }
                                (Some(Err(e)), _) => Err(format!("feeRateBuy 调用失败: {e}")),
                                (_, Some(Err(e))) => Err(format!("feeRateSell 调用失败: {e}")),
                                _ => Err("缺少 feeRateBuy/Sell 结果".to_string()),
                            }
                        }
                        other => Err(format!("未知 creatorType={other}")),
                    };
                    rows[i] = Some(match norm {
                        Ok((buy, sell)) => {
                            let mut fb = serde_json::Map::new();
                            if let Some(Ok(v)) = got.get(&(i, "feeRate")) {
                                fb.insert("feeRate".into(), json!(v));
                            }
                            if let Some(Ok(v)) = got.get(&(i, "buy")) {
                                fb.insert("feeRateBuy".into(), json!(v));
                            }
                            if let Some(Ok(v)) = got.get(&(i, "sell")) {
                                fb.insert("feeRateSell".into(), json!(v));
                            }
                            fourmeme_row(
                                t,
                                base,
                                buy,
                                sell,
                                Value::Object(fb),
                                block,
                                source,
                                now_iso,
                            )
                        }
                        Err(e) => failed_row(t, "fourmeme", block, source, now_iso, &e),
                    });
                }
            }
            Err(e) => {
                for (i, b) in bases.iter().enumerate() {
                    if b.is_some() && rows[i].is_none() {
                        rows[i] = Some(failed_row(
                            &tokens[i],
                            "fourmeme",
                            block,
                            source,
                            now_iso,
                            &format!("multicall B 失败: {e}"),
                        ));
                    }
                }
            }
        }
    }
    rows.into_iter()
        .enumerate()
        .map(|(i, r)| {
            r.unwrap_or_else(|| {
                failed_row(&tokens[i], "fourmeme", block, source, now_iso, "无结果")
            })
        })
        .collect()
}

// ───────────────────────────── DB universe ─────────────────────────────

fn load_existing_ok(store: &PostgrestStore) -> Result<HashSet<String>, String> {
    let mut set = HashSet::new();
    let mut cursor: Option<String> = None;
    let mut pages = 0usize;
    loop {
        let mut spec = SelectSpec::new()
            .columns("token_address")
            .eq("read_status", "ok")
            .order("token_address", true)
            .limit(PAGE_LIMIT);
        if let Some(c) = &cursor {
            spec = spec.filter(PgFilter::gt("token_address", c.clone()));
        }
        let rows = store
            .select_rows(TAX_TABLE, &spec)
            .map_err(|e| format!("查询 {TAX_TABLE} 已存在行失败: {}", e.message))?;
        let n = rows.len();
        for r in &rows {
            if let Some(a) = r.get("token_address").and_then(|v| v.as_str()) {
                set.insert(a.to_lowercase());
            }
        }
        pages += 1;
        if n < PAGE_LIMIT {
            break;
        }
        cursor = rows
            .last()
            .and_then(|r| r.get("token_address"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        if cursor.is_none() {
            break;
        }
        if pages % 100 == 0 {
            println!("已加载已存在 token_tax_profiles 行 {} 条", set.len());
        }
    }
    Ok(set)
}

struct UniverseOpts {
    platform_filter: Option<String>,
    from_iso: Option<String>,
    to_iso: Option<String>,
    limit: Option<usize>,
    only_missing: Option<HashSet<String>>,
}

fn iso_to_ms(s: &str) -> Option<f64> {
    let jv = richer_backtest::js_json::JsonValue::String(s.to_string());
    let ms = richer_backtest::time_iso::js_date_value_ms(Some(&jv));
    if ms.is_finite() {
        Some(ms)
    } else {
        None
    }
}

fn fetch_earliest_create_ms(store: &PostgrestStore) -> Result<f64, String> {
    let spec = SelectSpec::new()
        .columns("block_time")
        .eq("kind", "token_create")
        .order("block_time", true)
        .limit(1);
    let rows = store
        .select_rows("wss_events", &spec)
        .map_err(|e| format!("查询最早 wss_events token_create 失败: {}", e.message))?;
    let s = rows
        .first()
        .and_then(|r| r.get("block_time"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| "wss_events 无 token_create 行".to_string())?;
    iso_to_ms(s).ok_or_else(|| format!("block_time 无法解析: {s}"))
}

fn load_universe_slice(
    store: &PostgrestStore,
    from_iso: &str,
    to_iso: &str,
    opts: &UniverseOpts,
    out: &mut Vec<(String, String)>,
    seen: &mut HashSet<String>,
) -> Result<usize, String> {
    let mut rows_slice = 0usize;
    let mut cursor: Option<(String, String)> = None;
    loop {
        let mut spec = SelectSpec::new()
            .columns("token_address,platform,block_time")
            .eq("kind", "token_create")
            .filter(PgFilter::gte("block_time", from_iso.to_string()))
            .filter(PgFilter::lt("block_time", to_iso.to_string()))
            .order("block_time", true)
            .order("token_address", true)
            .limit(PAGE_LIMIT);
        if let Some((bt, addr)) = &cursor {
            spec = spec.filter(PgFilter::or(format!(
                "block_time.gt.{bt},and(block_time.eq.{bt},token_address.gt.{addr})"
            )));
        }
        let rows = store
            .select_rows("wss_events", &spec)
            .map_err(|e| format!("wss_events token_create 查询失败（{from_iso} ~ {to_iso}）: {}", e.message))?;
        let n = rows.len();
        rows_slice += n;
        for r in &rows {
            let token = r
                .get("token_address")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_lowercase();
            let platform = r
                .get("platform")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_lowercase();
            if token.is_empty() || platform.is_empty() {
                continue;
            }
            if let Some(pf) = &opts.platform_filter {
                if &platform != pf {
                    continue;
                }
            }
            if !matches!(platform.as_str(), "flap" | "fourmeme") {
                continue;
            }
            if !seen.insert(token.clone()) {
                continue;
            }
            if let Some(existing) = &opts.only_missing {
                if existing.contains(&token) {
                    continue;
                }
            }
            out.push((token, platform));
            if let Some(lim) = opts.limit {
                if out.len() >= lim {
                    return Ok(rows_slice);
                }
            }
        }
        if n < PAGE_LIMIT {
            break;
        }
        let last = rows.last().unwrap();
        let bt = last
            .get("block_time")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let addr = last
            .get("token_address")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if bt.is_empty() || addr.is_empty() {
            break;
        }
        cursor = Some((bt, addr));
    }
    Ok(rows_slice)
}

fn load_token_universe(
    store: &PostgrestStore,
    opts: &UniverseOpts,
) -> Result<Vec<(String, String)>, String> {
    let mut out: Vec<(String, String)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let now = now_ms();
    let start_ms = match &opts.from_iso {
        Some(f) => iso_to_ms(f).ok_or_else(|| format!("--from 无法解析: {f}"))?,
        None => fetch_earliest_create_ms(store)?,
    };
    let end_ms = match &opts.to_iso {
        Some(t) => iso_to_ms(t).ok_or_else(|| format!("--to 无法解析: {t}"))?,
        None => now + 86_400_000.0,
    };
    // 12 小时切片：保证每页只扫小块 block_time 索引，避免全程 keyset OR 在
    // wss_events 大表翻页触发 statement timeout。
    const SLICE_MS: f64 = 12.0 * 3_600_000.0;
    let mut cur = (start_ms / SLICE_MS).floor() * SLICE_MS;
    let mut slices = 0usize;
    let mut rows_seen = 0usize;
    while cur < end_ms {
        let next = (cur + SLICE_MS).min(end_ms);
        let f = richer_engine::traits::iso_from_ms(cur);
        let t = richer_engine::traits::iso_from_ms(next);
        let n = load_universe_slice(store, &f, &t, opts, &mut out, &mut seen)?;
        rows_seen += n;
        slices += 1;
        if slices % 20 == 0 {
            println!(
                "wss_events token_create 已扫 {} 个 12h 片 / {} 行 → 有效 token {}（当前片 {}）",
                slices,
                rows_seen,
                out.len(),
                f
            );
        }
        if let Some(lim) = opts.limit {
            if out.len() >= lim {
                break;
            }
        }
        cur = next;
    }
    Ok(out)
}

fn platform_arg(args: &[String]) -> Option<String> {
    match arg(args, "--platform").unwrap_or("both") {
        "both" | "all" => None,
        "flap" => Some("flap".to_string()),
        "fourmeme" => Some("fourmeme".to_string()),
        other => Some(other.to_string()),
    }
}

fn usage() -> &'static str {
    "用法: richer-cli token-tax-backfill [--commit] [--platform both|flap|fourmeme]\n\
     \x20      [--days N | --from ISO --to ISO] [--limit N] [--only-missing]\n\
     \x20      [--workers N] [--batch N] [--rpc-url URL]\n\
     \x20  缺省 dry-run 只统计 token 宇宙（零 RPC 零写库）；--commit 才拉链上并 upsert token_tax_profiles。"
}

pub fn run(args: &[String]) -> Result<i32, String> {
    let env = StdEnvConfig::from_process().with_dotenv_file("config/.env");
    let store = PostgrestStore::from_env_concurrent(&env)
        .map_err(|e| format!("DB 配置错误: {e}"))?;

    let platform_filter = platform_arg(args);
    if let Some(pf) = &platform_filter {
        if pf != "flap" && pf != "fourmeme" {
            return Err(format!("--platform 非法: {pf}（可选 both|flap|fourmeme）"));
        }
    }

    let now = now_ms();
    let from_iso = arg(args, "--from").map(|s| s.to_string()).or_else(|| {
        arg(args, "--days").map(|d| {
            let days: f64 = d.parse().unwrap_or(0.0);
            richer_engine::traits::iso_from_ms(now - days * 86_400_000.0)
        })
    });
    let to_iso = arg(args, "--to").map(|s| s.to_string());
    let limit: Option<usize> = match arg(args, "--limit") {
        Some(s) => Some(s.parse::<usize>().map_err(|_| format!("--limit 非法: {s}"))?),
        None => None,
    };
    let only_missing = if flag(args, "--only-missing") {
        Some(load_existing_ok(&store)?)
    } else {
        None
    };
    let commit = flag(args, "--commit");

    let uopts = UniverseOpts {
        platform_filter,
        from_iso,
        to_iso,
        limit,
        only_missing,
    };
    let universe = load_token_universe(&store, &uopts)?;
    let n_flap = universe.iter().filter(|(_, p)| p == "flap").count();
    let n_fm = universe.len() - n_flap;
    println!(
        "token 宇宙（wss_events kind=token_create 去重）: {} 个（flap {} / fourmeme {}）",
        universe.len(),
        n_flap,
        n_fm
    );
    if !commit {
        println!("dry-run：未拉取链上、未写库（加 --commit 执行回填）");
        return Ok(0);
    }
    if universe.is_empty() {
        println!("无待处理 token");
        return Ok(0);
    }

    let workers: usize = arg(args, "--workers")
        .unwrap_or("4")
        .parse()
        .map_err(|_| "--workers 非法".to_string())?;
    let workers = workers.max(1).min(32);
    let batch_size: usize = arg(args, "--batch")
        .unwrap_or("100")
        .parse()
        .map_err(|_| "--batch 非法".to_string())?;
    let batch_size = batch_size.max(1).min(500);

    let mut collector_env = richer_collector::config::EnvConfig::new();
    {
        use richer_engine::traits::EnvConfig as EnvTrait;
        for key in ["ANKR_WS_URL", "ANKR_API_KEY"] {
            if let Some(v) = env.get_env(key) {
                collector_env.vars.insert(key.to_string(), v);
            }
        }
    }
    let rpc_url = arg(args, "--rpc-url")
        .map(|s| s.to_string())
        .or_else(|| resolve_ankr_http_from_env(&collector_env))
        .unwrap_or_else(|| BSC_DATASEED_RPC_URL.to_string());

    let now_iso = richer_engine::traits::iso_from_ms(now);
    let source = "onchain_backfill";
    let started = std::time::Instant::now();

    // observed_block: 取一次当前块号（税率创建后锁定；记录本次观测块高）
    let mut probe_rpc = JsonRpc::new(rpc_url.clone(), 4);
    let block = probe_rpc
        .block_number()
        .map_err(|e| format!("eth_blockNumber 失败: {e}"))?;

    // 构造批次
    struct Batch {
        platform: String,
        tokens: Vec<String>,
    }
    let mut batches: Vec<Batch> = Vec::new();
    let mut flap_toks: Vec<String> = Vec::new();
    let mut fm_toks: Vec<String> = Vec::new();
    for (t, p) in &universe {
        if p == "flap" {
            flap_toks.push(t.clone());
        } else {
            fm_toks.push(t.clone());
        }
    }
    for chunk in flap_toks.chunks(batch_size) {
        batches.push(Batch { platform: "flap".to_string(), tokens: chunk.to_vec() });
    }
    for chunk in fm_toks.chunks(batch_size) {
        batches.push(Batch { platform: "fourmeme".to_string(), tokens: chunk.to_vec() });
    }
    let n_batches = batches.len();
    println!(
        "开始回填: {} 个 token / {} 批（workers={} batch={} observed_block={}）",
        universe.len(),
        n_batches,
        workers,
        batch_size,
        block
    );

    let work = AtomicUsize::new(0);
    let results: Mutex<Vec<Option<Vec<Value>>>> = Mutex::new((0..n_batches).map(|_| None).collect());
    let processed = AtomicUsize::new(0);

    std::thread::scope(|scope| {
        for _ in 0..workers.max(1).min(n_batches.max(1)) {
            let rpc_url = rpc_url.clone();
            let batches_ref = &batches;
            let results_ref = &results;
            let work_ref = &work;
            let processed_ref = &processed;
            let now_iso_ref = &now_iso;
            scope.spawn(move || {
                let mut rpc = JsonRpc::new(rpc_url, 4);
                loop {
                    let idx = work_ref.fetch_add(1, Ordering::SeqCst);
                    if idx >= batches_ref.len() {
                        break;
                    }
                    let b = &batches_ref[idx];
                    let rows = if b.platform == "flap" {
                        fetch_flap_batch(&mut rpc, &b.tokens, block, source, now_iso_ref)
                    } else {
                        fetch_fourmeme_batch(&mut rpc, &b.tokens, block, source, now_iso_ref)
                    };
                    processed_ref.fetch_add(rows.len(), Ordering::SeqCst);
                    results_ref.lock().unwrap()[idx] = Some(rows);
                }
            });
        }
    });

    let mut all_rows: Vec<Value> = Vec::with_capacity(universe.len());
    for (i, r) in results.into_inner().unwrap().into_iter().enumerate() {
        let rows = r.ok_or_else(|| format!("批次 {i} 未产出结果"))?;
        if all_rows.is_empty() {
            println!("首批结果就绪，开始写库...");
        }
        all_rows.extend(rows);
        if (i + 1) % 200 == 0 {
            println!(
                "回填进度: {}/{} 批（{} tokens）",
                i + 1,
                n_batches,
                all_rows.len()
            );
        }
    }

    let mut total_ok = 0usize;
    let mut total_failed = 0usize;
    let mut tax_tokens = 0usize;
    for r in &all_rows {
        let status = r.get("read_status").and_then(|v| v.as_str()).unwrap_or("");
        if status == "ok" {
            total_ok += 1;
            if r.get("is_tax_token").and_then(|v| v.as_bool()) == Some(true) {
                tax_tokens += 1;
            }
        } else {
            total_failed += 1;
        }
    }

    let mut written = 0usize;
    for chunk in all_rows.chunks(UPSERT_BATCH) {
        store
            .upsert_rows(TAX_TABLE, chunk, Some("token_address"))
            .map_err(|e| format!("写入 {TAX_TABLE} 失败: {}", e.message))?;
        written += chunk.len();
        if written % 2000 == 0 || written == all_rows.len() {
            println!("已 upsert {}/{} 行", written, all_rows.len());
        }
    }

    // 汇总（按平台/状态）
    let mut fm_ok = 0;
    let mut fm_fail = 0;
    let mut flap_ok = 0;
    let mut flap_fail = 0;
    let mut fm_tax = 0;
    let mut flap_tax = 0;
    let mut fm_versions: HashMap<String, usize> = HashMap::new();
    for r in &all_rows {
        let platform = r.get("platform").and_then(|v| v.as_str()).unwrap_or("");
        let ok = r.get("read_status").and_then(|v| v.as_str()) == Some("ok");
        let is_tax = r.get("is_tax_token").and_then(|v| v.as_bool()) == Some(true);
        if platform == "fourmeme" {
            if ok {
                fm_ok += 1;
                if is_tax {
                    fm_tax += 1;
                }
                let v = r
                    .get("creator_type")
                    .map(|v| v.to_string())
                    .unwrap_or_else(|| "null".to_string());
                *fm_versions.entry(v).or_insert(0) += 1;
            } else {
                fm_fail += 1;
            }
        } else {
            if ok {
                flap_ok += 1;
                if is_tax {
                    flap_tax += 1;
                }
            } else {
                flap_fail += 1;
            }
        }
    }
    println!(
        "完成: 共 {} tokens → ok={} failed={} tax_token={} | flap ok={} failed={} tax={} | fourmeme ok={} failed={} tax={} | 写入 {} 行 | 用时 {:.1}s",
        all_rows.len(),
        total_ok,
        total_failed,
        tax_tokens,
        flap_ok,
        flap_fail,
        flap_tax,
        fm_ok,
        fm_fail,
        fm_tax,
        written,
        started.elapsed().as_secs_f64()
    );
    if !fm_versions.is_empty() {
        println!("four.meme creatorType 分布: {:?}", fm_versions);
    }
    if total_failed > 0 {
        println!("注意: {} 个 token 读取失败（read_status='failed'，税率列为 NULL；下次 --only-missing 会自动重试）", total_failed);
        return Ok(2);
    }
    Ok(0)
}

pub fn run_cli_subcommand(args: &[String]) -> i32 {
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!("{}", usage());
        return 0;
    }
    match run(args) {
        Ok(code) => code,
        Err(e) => {
            eprintln!("FAIL: {e}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selectors_match_known_values() {
        assert_eq!(hex_encode(&selector4("aggregate3((address,bool,bytes)[])")), "82ad56cb");
        assert_eq!(hex_encode(&selector4("getTokenV8Safe(address)")), "62fafcca");
        assert_eq!(hex_encode(&selector4("getTokenInfo(address)")), "1f69565f");
        assert_eq!(hex_encode(&selector4("_tokenInfos(address)")), "e684626b");
        assert_eq!(hex_encode(&selector4("feeRateBuy()")), "509e0ec1");
        assert_eq!(hex_encode(&selector4("feeRateSell()")), "34fb976a");
        assert_eq!(hex_encode(&selector4("feeRate()")), "978bbdb9");
    }

    #[test]
    fn multicall3_encode_matches_eth_abi_vector() {
        let d1 = {
            let mut v = hex_decode("62fafcca").unwrap();
            v.extend_from_slice(&[0u8; 12]);
            v.extend_from_slice(&[0x11u8; 20]);
            v
        };
        let d2 = {
            let mut v = hex_decode("1f69565f").unwrap();
            v.extend_from_slice(&[0u8; 12]);
            v.extend_from_slice(&[0x22u8; 20]);
            v
        };
        let calls = vec![
            (
                "0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0".to_string(),
                true,
                d1,
            ),
            (
                "0xF251F83e40a78868FcfA3FA4599Dad6494E46034".to_string(),
                false,
                d2,
            ),
        ];
        let got = format!("0x{}", hex_encode(&encode_multicall3(&calls).unwrap()));
        let expect = "0x82ad56cb0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000100000000000000000000000000e2ce6ab80874fa9fa2aae65d277dd6b8e65c9de000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000000000000000000000000002462fafcca000000000000000000000000111111111111111111111111111111111111111100000000000000000000000000000000000000000000000000000000000000000000000000000000f251f83e40a78868fcfa3fa4599dad6494e460340000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000241f69565f000000000000000000000000222222222222222222222222222222222222222200000000000000000000000000000000000000000000000000000000";
        assert_eq!(got, expect);
    }

    #[test]
    fn aggregate3_decode_matches_eth_abi_vector() {
        let hex = "0x00000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000000e0000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000040000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000000";
        let out = decode_aggregate3(hex).unwrap();
        assert_eq!(out.len(), 2);
        let first = out[0].as_ref().unwrap();
        assert_eq!(first.len(), 64);
        assert_eq!(first[0], 0);
        assert_eq!(first[63], 63);
        assert!(out[1].is_err());
    }

    fn word_u64(v: u64) -> Vec<u8> {
        let mut w = vec![0u8; 32];
        w[24..].copy_from_slice(&v.to_be_bytes());
        w
    }

    fn word_addr(a: &str) -> Vec<u8> {
        let t = a.strip_prefix("0x").unwrap();
        let mut w = vec![0u8; 32];
        w[12..].copy_from_slice(&hex_decode(t).unwrap());
        w
    }

    #[test]
    fn flap_v8_parse_and_rates() {
        let mut data = Vec::new();
        data.extend(word_u64(1)); // status
        data.extend(word_u64(1000)); // reserve
        data.extend(word_u64(2000)); // circ
        data.extend(word_u64(0)); // price
        data.extend(word_u64(6)); // tokenVersion
        for _ in 5..9 {
            data.extend(word_u64(0));
        }
        data.extend(word_addr(ZERO_ADDR)); // quoteTokenAddress = 0x0 (BNB)
        data.extend(word_u64(0)); // nativeToQuoteSwapEnabled
        data.extend(word_u64(0)); // extensionID
        data.extend(word_u64(300)); // buyTaxRate bps
        data.extend(word_u64(500)); // sellTaxRate bps
        data.extend(word_addr(ZERO_ADDR)); // pool
        data.extend(word_u64(123456)); // progress
        data.extend(word_u64(0)); // lpFeeProfile
        data.extend(word_u64(0)); // dexId
        let p = parse_flap_v8(&data).unwrap();
        assert_eq!(p.token_version, 6);
        assert_eq!(p.buy_tax_bps, 300);
        assert_eq!(p.sell_tax_bps, 500);
        assert_eq!(p.quote_token, None);
        assert_eq!(p.lp_fee_profile, 0);
        assert_eq!(p.dex_id, 0);

        // out-of-range bps rejected
        let mut bad = data.clone();
        let off = 12 * 32;
        bad[off..off + 32].copy_from_slice(&word_u64(20_000));
        assert!(parse_flap_v8(&bad).is_err());
    }

    #[test]
    fn fourmeme_units_and_template_bits() {
        assert_eq!(normalize_fourmeme_tax_bps(0, "x", None).unwrap(), (0, 0));
        assert_eq!(normalize_fourmeme_tax_bps(5, "300", None).unwrap(), (300, 300));
        assert_eq!(normalize_fourmeme_tax_bps(8, "3", Some("5")).unwrap(), (300, 500));
        assert_eq!(normalize_fourmeme_tax_bps(9, "10", Some("2")).unwrap(), (1000, 200));
        assert!(normalize_fourmeme_tax_bps(9, "101", Some("2")).is_err());
        assert!(normalize_fourmeme_tax_bps(7, "0", None).is_err());

        // template bits: creatorType=9 at bit10..15, x_mode bit16
        let mut tpl = vec![0u8; 32];
        let mut set_bits = |start: usize, width: usize, val: u64| {
            for k in 0..width {
                if (val >> k) & 1 == 1 {
                    let bit = start + k;
                    let idx = 31 - bit / 8;
                    tpl[idx] |= 1 << (bit % 8);
                }
            }
        };
        set_bits(10, 6, 9);
        assert_eq!(bits_of_word(&tpl, 10, 6), 9);
        assert_eq!(bit_of_word(&tpl, 16), 0);
        // x_mode bit
        tpl[31 - 2] |= 1; // bit 16
        assert_eq!(bit_of_word(&tpl, 16), 1);
        let mut infos = Vec::new();
        infos.extend(word_addr(ZERO_ADDR));
        infos.extend(word_addr(ZERO_ADDR));
        infos.extend_from_slice(&tpl);
        for _ in 3..13 {
            infos.extend(word_u64(0));
        }
        let m = parse_tm2_token_infos(&infos).unwrap();
        assert_eq!(m.creator_type, 9);
        assert!(m.x_mode);
    }

    #[test]
    fn helper_token_info_parse() {
        let mut d = Vec::new();
        d.extend(word_u64(2)); // version
        d.extend(word_addr("0x5c952063c7fc8610FFDB798152D69F0B9550762b"));
        d.extend(word_addr(ZERO_ADDR));
        d.extend(word_u64(123)); // lastPrice
        d.extend(word_u64(100)); // tradingFeeRate
        d.extend(word_u64(0)); // minTradingFee
        d.extend(word_u64(1000)); // launchTime
        d.extend(word_u64(10));
        d.extend(word_u64(20));
        d.extend(word_u64(30));
        d.extend(word_u64(40));
        d.extend(word_u64(1)); // liquidityAdded
        let h = parse_helper_token_info(&d).unwrap();
        assert_eq!(h.version, "2");
        assert_eq!(h.trading_fee_rate, "100");
        assert_eq!(h.min_trading_fee, "0");
        assert!(h.liquidity_added);
    }

    #[test]
    fn biguint_decimal_word() {
        // 0x...01 word → "1"
        let mut w = vec![0u8; 32];
        w[31] = 1;
        assert_eq!(richer_collector::abi::word_to_decimal(&w), "1");
        let big = richer_core::jsnum::bigint::BigUint::from_radix_digits("ff", 16).unwrap();
        assert_eq!(big.to_decimal_string(), "255");
    }
}
