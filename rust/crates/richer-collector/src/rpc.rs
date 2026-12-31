//! Production JSON-RPC over HTTP for `richer-collector` (M4 adapters).
//!
//! - `JsonRpcTransport`: injectable transport seam (fake in tests; safe
//!   `curl -K` in production via `richer_supabase::curl_transport`).
//! - `RpcClient`: JSON-RPC 2.0 request/response encoding + error mapping.
//! - `HttpRpcProvider`: `SenderResolver` `SrProvider` backed by JSON-RPC HTTP.
//! - `CurlRpc`: `sinks::ChainRpc` (+ external-market `EvmRpc`) backed by
//!   JSON-RPC HTTP with ethers-compatible ABI calldata encoding.
//!
//! Security: endpoints (which may carry API keys) are only passed to the
//! injected transport; with the default `SafeCurlTransport` they are written
//! to a `0600` `curl -K` config file and never appear in argv. This module
//! never logs URLs.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use indexmap::IndexMap;

use serde_json::{json, Value};

use richer_supabase::curl_transport::{RawHttpTransport, SafeCurlTransport};
use richer_supabase::HttpRequest;

use crate::abi::{abi_decode, keccak256, parse_biguint, AbiType, AbiValue};
use crate::config::{
    BSC_DATASEED_RPC_URL, FM_DEFAULT_TOKEN_MANAGER_V2, PCS_V2_FACTORY, PCS_V3_FACTORY,
    TOKEN_MANAGER_HELPER3,
};
use crate::external_market::pool_discovery::{
    BlockTag, EvmRpc, Observations, RpcError, Slot0,
};
use crate::external_market::u256::U256;
use crate::sinks::{
    ChainRpc, HelperTokenInfo, Logger, QuoteRateFetchOutcome, RawLog, Tm2TokenInfo, V3Slot0,
};
use crate::tax_profile::{
    encode_call_addr, encode_call_noargs, hex_decode as tax_hex_decode, normalize_fourmeme_tax_bps,
    parse_flap_v8, parse_helper_token_info, parse_single_uint_dec, parse_tm2_token_infos,
    selector4, LiveTokenTaxProfile, FLAP_PORTAL_V8, FLAP_PROTOCOL_FEE_BPS, FM_HELPER3,
};
use crate::types::{js_number_of, parse_int_hex};

// ───────────────────────────── JSON-RPC transport ─────────────────────────────

/// Low-level JSON-RPC call transport (method + params -> `result` value).
/// Implementations must map HTTP/transport failures and JSON-RPC `error`
/// objects to `Err` (fail-loud, never fabricate a result).
pub trait JsonRpcTransport: Send {
    fn call(
        &mut self,
        url: &str,
        method: &str,
        params: &Value,
        timeout_ms: u64,
    ) -> Result<Value, String>;
}

/// HTTP JSON-RPC transport over an injected `RawHttpTransport`.
pub struct HttpJsonRpcTransport<T: RawHttpTransport> {
    pub timeout_ms: u64,
    transport: T,
    next_id: AtomicU64,
}

impl<T: RawHttpTransport> HttpJsonRpcTransport<T> {
    pub fn new(transport: T) -> Self {
        Self {
            timeout_ms: 8_000,
            transport,
            next_id: AtomicU64::new(1),
        }
    }

    pub fn with_timeout_ms(mut self, timeout_ms: u64) -> Self {
        self.timeout_ms = timeout_ms;
        self
    }
}

impl<T: RawHttpTransport> JsonRpcTransport for HttpJsonRpcTransport<T> {
    fn call(
        &mut self,
        url: &str,
        method: &str,
        params: &Value,
        timeout_ms: u64,
    ) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let body = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        let effective_timeout = if timeout_ms == 0 {
            self.timeout_ms
        } else {
            timeout_ms
        };
        let req = HttpRequest {
            method: "POST".to_string(),
            url: url.to_string(),
            headers: vec![(
                "Content-Type".to_string(),
                "application/json".to_string(),
            )],
            body: Some(body.to_string()),
            timeout_ms: effective_timeout,
        };
        let resp = self.transport.request(&req)?;
        let text = resp.body_string();
        let parsed: Result<Value, _> = serde_json::from_str(&text);
        if !(200..300).contains(&resp.status) {
            if let Ok(v) = &parsed {
                if let Some(err) = v.get("error").filter(|e| !e.is_null()) {
                    return Err(json_rpc_error_message(err));
                }
            }
            return Err(format!(
                "RPC HTTP {}: {}",
                resp.status,
                if text.is_empty() { "empty body" } else { &text }
            ));
        }
        let v = parsed.map_err(|e| format!("RPC JSON invalid: {e}"))?;
        if let Some(err) = v.get("error").filter(|e| !e.is_null()) {
            return Err(json_rpc_error_message(err));
        }
        Ok(v.get("result").cloned().unwrap_or(Value::Null))
    }
}

fn json_rpc_error_message(err: &Value) -> String {
    if let Some(msg) = err.get("message").and_then(|m| m.as_str()) {
        return msg.to_string();
    }
    if let Some(s) = err.as_str() {
        return s.to_string();
    }
    err.to_string()
}

/// Parse a JSON-RPC quantity: hex strings ("0x...") use parseInt base 16,
/// decimal numbers/strings use JS Number() semantics (fake transports).
fn parse_quantity(v: Option<&Value>) -> f64 {
    match v {
        Some(Value::String(s)) if s.trim_start().starts_with("0x") || s.trim_start().starts_with("0X") => {
            parse_int_hex(v)
        }
        Some(Value::String(_)) => js_number_of(v),
        Some(Value::Number(_)) => js_number_of(v),
        _ => parse_int_hex(v),
    }
}

/// Production transport: system `curl -K` (0600 config, secrets out of argv).
pub fn curl_json_rpc_transport(timeout_ms: u64) -> HttpJsonRpcTransport<SafeCurlTransport> {
    HttpJsonRpcTransport::new(SafeCurlTransport::new()).with_timeout_ms(timeout_ms)
}

/// JSON-RPC 2.0 client over an injected transport. All methods take `&self` so
/// the same client can back `ChainRpc` (`&mut self` methods) and `EvmRpc`
/// (`&self` methods).
pub struct RpcClient {
    pub url: String,
    pub timeout_ms: u64,
    transport: Mutex<Box<dyn JsonRpcTransport>>,
}

impl RpcClient {
    pub fn new(url: impl Into<String>, transport: Box<dyn JsonRpcTransport>) -> Self {
        Self {
            url: url.into(),
            timeout_ms: 8_000,
            transport: Mutex::new(transport),
        }
    }

    pub fn with_curl(url: impl Into<String>) -> Self {
        Self::new(url, Box::new(curl_json_rpc_transport(8_000)))
    }

    pub fn with_timeout_ms(mut self, timeout_ms: u64) -> Self {
        self.timeout_ms = timeout_ms;
        self
    }

    pub fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        let mut guard = match self.transport.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.call(&self.url, method, &params, self.timeout_ms)
    }
}

// ───────────────────────────── SenderResolver provider ─────────────────────────────

/// `SrProvider` backed by JSON-RPC HTTP. `host()` mirrors the resolver's
/// URL-host extraction (never logs full URL / API key).
pub struct HttpRpcProvider {
    client: RpcClient,
    host: String,
}

impl HttpRpcProvider {
    pub fn new(url: impl Into<String>, transport: Box<dyn JsonRpcTransport>) -> Self {
        let url_s = url.into();
        let host = host_of_url(&url_s);
        Self {
            client: RpcClient::new(url_s, transport),
            host,
        }
    }
    pub fn with_curl(url: impl Into<String>) -> Self {
        let url_s = url.into();
        let host = host_of_url(&url_s);
        Self {
            client: RpcClient::with_curl(url_s),
            host,
        }
    }
    pub fn with_timeout_ms(mut self, timeout_ms: u64) -> Self {
        self.client.timeout_ms = timeout_ms;
        self
    }
}

fn host_of_url(u: &str) -> String {
    let without_scheme = match u.find("://") {
        Some(p) => &u[p + 3..],
        None => u,
    };
    // Keep authority host[:port] only: strip path/query/fragment and any
    // userinfo (`user:pass@host`) so credentials/keys never reach logs.
    let authority = without_scheme
        .split(|c| c == '/' || c == '?' || c == '#')
        .next()
        .unwrap_or("");
    let host = authority.rsplit_once('@').map(|(_, h)| h).unwrap_or(authority);
    if host.is_empty() {
        "unknown".to_string()
    } else {
        host.to_string()
    }
}

impl crate::sender_resolver::SrProvider for HttpRpcProvider {
    fn host(&self) -> String {
        self.host.clone()
    }
    fn request(&mut self, method: &str, params: &Value) -> Result<Value, String> {
        self.client.call(method, params.clone())
    }
}

/// Default production `SrProviderFactory`: every resolved URL gets its own
/// `HttpRpcProvider` over the safe curl transport.
pub fn http_provider_factory() -> crate::sender_resolver::SrProviderFactory {
    Box::new(|url: &str| -> Box<dyn crate::sender_resolver::SrProvider> {
        Box::new(HttpRpcProvider::with_curl(url))
    })
}

/// Shared completion queue for async `SrProvider` calls (key → raw RPC result).
pub type AsyncSrProviderQueue = std::sync::Arc<Mutex<Vec<(String, Result<Value, String>)>>>;

/// Production `SrProvider` that runs each JSON-RPC request on a background
/// thread and returns the existing resolver deferred sentinel
/// (`__deferred__:<key>`). The resolver's deferred state machine is resumed by
/// `SenderResolver::poll_async_provider_results` on the pump thread, so a slow
/// dataseed block pull / tx lookup never stalls WS event processing or timers
/// (JS resolver awaits asynchronously on the event loop).
pub struct AsyncHttpRpcProvider {
    url: String,
    host: String,
    queue: AsyncSrProviderQueue,
    seq: std::sync::Arc<AtomicU64>,
}

impl AsyncHttpRpcProvider {
    pub fn new(
        url: &str,
        queue: AsyncSrProviderQueue,
        seq: std::sync::Arc<AtomicU64>,
    ) -> Self {
        Self {
            url: url.to_string(),
            host: host_of_url(url),
            queue,
            seq,
        }
    }
}

impl crate::sender_resolver::SrProvider for AsyncHttpRpcProvider {
    fn host(&self) -> String {
        self.host.clone()
    }
    fn request(&mut self, method: &str, params: &Value) -> Result<Value, String> {
        let key = format!(
            "__async_srpc_{}",
            self.seq.fetch_add(1, Ordering::SeqCst)
        );
        let url = self.url.clone();
        let queue = self.queue.clone();
        let key_for_thread = key.clone();
        let method = method.to_string();
        let params = params.clone();
        std::thread::spawn(move || {
            let mut inner = HttpRpcProvider::with_curl(url);
            let res = crate::sender_resolver::SrProvider::request(&mut inner, &method, &params);
            if let Ok(mut q) = queue.lock() {
                q.push((key_for_thread, res));
            }
        });
        Err(format!("__deferred__:{}", key))
    }
}

/// Factory producing [`AsyncHttpRpcProvider`] bound to a shared completion
/// queue. Production wiring pairs this with
/// `SenderResolver::enable_async_provider_results`.
pub fn async_http_provider_factory(
    queue: AsyncSrProviderQueue,
) -> crate::sender_resolver::SrProviderFactory {
    let seq = std::sync::Arc::new(AtomicU64::new(1));
    Box::new(move |url: &str| -> Box<dyn crate::sender_resolver::SrProvider> {
        Box::new(AsyncHttpRpcProvider::new(url, queue.clone(), seq.clone()))
    })
}

// ───────────────────────────── ABI calldata encode/decode helpers ─────────────────────────────

fn fn_selector(signature: &str) -> [u8; 4] {
    let h = keccak256(signature.as_bytes());
    [h[0], h[1], h[2], h[3]]
}

fn bytes_to_hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2 + 2);
    s.push_str("0x");
    for b in bytes {
        s.push_str(&format!("{:02x}", b));
    }
    s
}

fn hex_decode(s: &str) -> Result<Vec<u8>, String> {
    let body = s
        .strip_prefix("0x")
        .or_else(|| s.strip_prefix("0X"))
        .unwrap_or(s);
    if body.len() % 2 != 0 {
        return Err("invalid hex data length".to_string());
    }
    let bytes = body.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    let mut i = 0;
    while i < bytes.len() {
        let hi = hex_nibble(bytes[i]).ok_or_else(|| "invalid hex data".to_string())?;
        let lo = hex_nibble(bytes[i + 1]).ok_or_else(|| "invalid hex data".to_string())?;
        out.push((hi << 4) | lo);
        i += 2;
    }
    Ok(out)
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn encode_address_word(addr: &str) -> Result<[u8; 32], String> {
    let raw = addr.trim();
    let body = raw
        .strip_prefix("0x")
        .or_else(|| raw.strip_prefix("0X"))
        .ok_or_else(|| format!("invalid address: {addr}"))?;
    if body.len() != 40 {
        return Err(format!("invalid address: {addr}"));
    }
    let bytes = hex_decode(body)?;
    let mut word = [0u8; 32];
    word[12..].copy_from_slice(&bytes);
    Ok(word)
}

fn decimal_to_be32(dec: &str) -> Result<[u8; 32], String> {
    let mut v = parse_biguint(dec).ok_or_else(|| format!("invalid uint: {dec}"))?;
    let mut word = [0u8; 32];
    for i in (0..32).rev() {
        let (next, rem) = v.div_rem_small(256);
        word[i] = rem as u8;
        v = next;
    }
    if !v.is_zero() {
        return Err(format!("uint overflow 256 bits: {dec}"));
    }
    Ok(word)
}

fn encode_u256_str(s: &str) -> Result<[u8; 32], String> {
    let t = s.trim();
    if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        let bytes = hex_decode(hex)?;
        if bytes.len() > 32 {
            return Err(format!("uint overflow 256 bits: {s}"));
        }
        let mut word = [0u8; 32];
        let off = 32 - bytes.len();
        word[off..].copy_from_slice(&bytes);
        Ok(word)
    } else {
        decimal_to_be32(t)
    }
}

fn encode_u256_u64(v: u64) -> [u8; 32] {
    let mut word = [0u8; 32];
    word[24..].copy_from_slice(&v.to_be_bytes());
    word
}

fn calldata(signature: &str, words: &[[u8; 32]]) -> Vec<u8> {
    let mut out = Vec::with_capacity(4 + words.len() * 32);
    out.extend_from_slice(&fn_selector(signature));
    for w in words {
        out.extend_from_slice(w);
    }
    out
}

fn eth_call_data(
    client: &RpcClient,
    to: &str,
    data: &[u8],
    block_tag: Option<&str>,
) -> Result<String, String> {
    let mut tx = serde_json::Map::new();
    tx.insert("to".to_string(), Value::String(to.to_string()));
    tx.insert("data".to_string(), Value::String(bytes_to_hex(data)));
    let tag = block_tag.unwrap_or("latest");
    let res = client.call("eth_call", json!([Value::Object(tx), tag]))?;
    match res {
        Value::String(s) if !s.is_empty() => Ok(s),
        other => Err(format!("invalid eth_call result: {other}")),
    }
}

fn block_tag_hex(block: u64) -> String {
    format!("0x{:x}", block)
}

fn block_tag_str(block: BlockTag) -> String {
    match block {
        BlockTag::Latest => "latest".to_string(),
        BlockTag::Number(n) => block_tag_hex(n),
    }
}

fn require_abi_words(data: &str, words: usize, label: &str) -> Result<(), String> {
    let bytes = data_bytes(data)?;
    if bytes.len() != words * 32 {
        return Err(format!("invalid {label} result"));
    }
    Ok(())
}

fn decode_address_result(data: &str) -> Result<String, String> {
    require_abi_words(data, 1, "address")?;
    let vals = abi_decode(&[AbiType::Address], data)?;
    match vals.first() {
        Some(AbiValue::Address(a)) => Ok(a.clone()),
        _ => Err("invalid address result".to_string()),
    }
}

/// Decode one ABI word as `uintN` (`width_bytes` bytes), masking bits above
/// the declared ABI width exactly like ethers v6 `NumberCoder.decode`.
fn decode_uint_masked_result(
    data: &str,
    width_bytes: usize,
    label: &str,
) -> Result<String, String> {
    require_abi_words(data, 1, label)?;
    let bytes = data_bytes(data)?;
    Ok(word_to_masked_dec(&bytes[0..32], width_bytes))
}

fn decode_bool_result(data: &str) -> Result<bool, String> {
    require_abi_words(data, 1, "bool")?;
    let vals = abi_decode(&[AbiType::Bool], data)?;
    match vals.first() {
        Some(AbiValue::Bool(b)) => Ok(*b),
        _ => Err("invalid bool result".to_string()),
    }
}

fn data_bytes(data: &str) -> Result<Vec<u8>, String> {
    hex_decode(data)
}

fn word_to_usize_checked(w: &[u8]) -> Result<usize, String> {
    if w.len() < 32 {
        return Err("word out-of-bounds".to_string());
    }
    if w[..24].iter().any(|&b| b != 0) {
        return Err("uint exceeds usize".to_string());
    }
    let mut b = [0u8; 8];
    b.copy_from_slice(&w[24..32]);
    let v = u64::from_be_bytes(b);
    usize::try_from(v).map_err(|_| "uint exceeds usize".to_string())
}

fn word_to_u256_word(w: &[u8]) -> U256 {
    let mut s = String::with_capacity(64);
    for b in w {
        s.push_str(&format!("{:02x}", b));
    }
    U256::from_hex_str(&s).unwrap_or_else(U256::zero)
}

fn word_to_dec(w: &[u8]) -> String {
    crate::abi::word_to_decimal(w)
}

/// Keep only the low `width_bytes` bytes of an ABI word (left-pads with
/// zeros), matching ethers v6 `NumberCoder.decode` width masking.
fn low_width_word(w: &[u8], width_bytes: usize) -> [u8; 32] {
    let mut out = [0u8; 32];
    let width = width_bytes.min(32).min(w.len());
    out[32 - width..].copy_from_slice(&w[w.len() - width..]);
    out
}

fn word_to_masked_u256(w: &[u8], width_bytes: usize) -> U256 {
    word_to_u256_word(&low_width_word(w, width_bytes))
}

fn word_to_masked_dec(w: &[u8], width_bytes: usize) -> String {
    word_to_dec(&low_width_word(w, width_bytes))
}

fn word_to_low_u64(w: &[u8]) -> u64 {
    if w.len() < 32 {
        return 0;
    }
    let mut b = [0u8; 8];
    b.copy_from_slice(&w[24..32]);
    u64::from_be_bytes(b)
}

fn decode_uint_array(data: &str) -> Result<Vec<String>, String> {
    let bytes = data_bytes(data)?;
    if bytes.len() < 64 {
        return Err("invalid uint[] result".to_string());
    }
    let offset = word_to_usize_checked(&bytes[..32])
        .map_err(|_| "invalid uint[] offset".to_string())?;
    if offset % 32 != 0 {
        return Err("invalid uint[] offset alignment".to_string());
    }
    let len_end = offset
        .checked_add(32)
        .ok_or_else(|| "uint[] offset overflow".to_string())?;
    if len_end > bytes.len() {
        return Err("invalid uint[] offset".to_string());
    }
    let len = word_to_usize_checked(&bytes[offset..len_end])
        .map_err(|_| "invalid uint[] length".to_string())?;
    let data_start = len_end;
    let data_bytes_len = len
        .checked_mul(32)
        .ok_or_else(|| "uint[] length overflow".to_string())?;
    let data_end = data_start
        .checked_add(data_bytes_len)
        .ok_or_else(|| "uint[] length overflow".to_string())?;
    if data_end > bytes.len() {
        return Err("invalid uint[] length".to_string());
    }
    if data_end != bytes.len() {
        return Err("trailing data in uint[] result".to_string());
    }
    let mut out = Vec::with_capacity(len);
    for i in 0..len {
        let start = data_start + i * 32;
        let w = &bytes[start..start + 32];
        out.push(word_to_dec(w));
    }
    Ok(out)
}

fn sign_extend_int24(low: u32) -> i64 {
    let v = low & 0x00ff_ffff;
    if v & 0x0080_0000 != 0 {
        (v | 0xff00_0000) as i32 as i64
    } else {
        v as i64
    }
}

fn decode_slot0(data: &str) -> Result<Slot0, String> {
    let bytes = data_bytes(data)?;
    if bytes.len() != 7 * 32 {
        return Err("invalid slot0 result".to_string());
    }
    // Uniswap/PancakeSwap V3 `slot0()` ABI layout (7 x 32-byte words):
    // 0 sqrtPriceX96(uint160), 1 tick(int24), 2 observationIndex(uint16),
    // 3 observationCardinality(uint16), 4 observationCardinalityNext(uint16),
    // 5 feeProtocol(uint8), 6 unlocked(bool).
    // ethers v6 masks every fixed-width integer to its ABI width and decodes
    // `bool` as `!!reader.readValue()` (any non-zero 32-byte word = true).
    let sqrt = word_to_masked_u256(&bytes[0..32], 20);
    let tick_low = word_to_low_u64(&bytes[32..64]) as u32;
    let tick = sign_extend_int24(tick_low);
    let observation_index = word_to_low_u64(&bytes[64..96]) as u16;
    let observation_cardinality = word_to_low_u64(&bytes[96..128]) as u16;
    let observation_cardinality_next = word_to_low_u64(&bytes[128..160]) as u16;
    let fee_protocol = word_to_low_u64(&bytes[160..192]) as u8;
    let unlocked = bytes[192..224].iter().any(|&b| b != 0);
    Ok(Slot0 {
        sqrt_price_x96: sqrt,
        tick,
        observation_index,
        observation_cardinality,
        observation_cardinality_next,
        fee_protocol,
        unlocked,
    })
}

fn decode_observations(data: &str) -> Result<Observations, String> {
    let bytes = data_bytes(data)?;
    if bytes.len() != 4 * 32 {
        return Err("invalid observations result".to_string());
    }
    // JS ABI: `(uint32 blockTimestamp, uint56 tickCumulative,
    // uint56 secondsPerLiquidityCumulativeX128, bool initialized)`;
    // mask each unsigned integer to its ABI width like ethers does.
    Ok(Observations {
        block_timestamp: (word_to_low_u64(&bytes[0..32]) & 0xffff_ffff) as u32,
        tick_cumulative: word_to_low_u64(&bytes[32..64]) & 0x00ff_ffff_ffff_ffff,
        seconds_per_liquidity_cumulative_x128: word_to_low_u64(&bytes[64..96])
            & 0x00ff_ffff_ffff_ffff,
        initialized: bytes[96..128].iter().any(|&b| b != 0),
    })
}

// ───────────────────────────── ChainRpc / EvmRpc adapter ─────────────────────────────


// ───────────────────────────── background RPC pool ─────────────────────────────

struct BufferingLogger {
    logs: std::sync::Arc<Mutex<Vec<(u8, String)>>>,
}

impl Logger for BufferingLogger {
    fn info(&self, msg: &str) {
        if let Ok(mut g) = self.logs.lock() {
            g.push((0, msg.to_string()));
        }
    }
    fn warn(&self, msg: &str) {
        if let Ok(mut g) = self.logs.lock() {
            g.push((1, msg.to_string()));
        }
    }
    fn error(&self, msg: &str) {
        if let Ok(mut g) = self.logs.lock() {
            g.push((2, msg.to_string()));
        }
    }
    fn debug(&self, msg: &str) {
        if let Ok(mut g) = self.logs.lock() {
            g.push((3, msg.to_string()));
        }
    }
}

enum BgRpcJob {
    QuoteRate {
        key: String,
        platform: crate::config::Platform,
        rpc_url: String,
        quote: String,
        bnb_usd: f64,
        min_wbnb: f64,
        decimals: Vec<(String, f64)>,
    },
    HelperTokenQuote {
        key: String,
        rpc_url: String,
        helper_url: Option<String>,
        token_manager_v2: String,
        token: String,
        block_tag: Option<u64>,
    },
}

enum BgRpcDone {
    QuoteRate(String, QuoteRateFetchOutcome),
    HelperTokenQuote(String, Result<Value, String>),
}

fn helper_info_to_value(info: &HelperTokenInfo) -> Value {
    json!({
        "version": info.version,
        "tokenManager": info.token_manager,
        "quote": info.quote,
        "lastPrice": info.last_price,
        "tradingFeeRate": info.trading_fee_rate,
        "minTradingFee": info.min_trading_fee,
        "launchTime": info.launch_time,
        "offers": info.offers,
        "maxOffers": info.max_offers,
        "funds": info.funds,
        "maxFunds": info.max_funds,
        "liquidityAdded": info.liquidity_added,
    })
}

fn run_bg_job(job: BgRpcJob) -> BgRpcDone {
    match job {
        BgRpcJob::QuoteRate {
            key,
            platform,
            rpc_url,
            quote,
            bnb_usd,
            min_wbnb,
            decimals,
        } => {
            let mut client = CurlRpc::new(&rpc_url);
            let mut cache: IndexMap<String, f64> = IndexMap::new();
            for (k, v) in decimals {
                cache.insert(k, v);
            }
            let logs = std::sync::Arc::new(Mutex::new(Vec::<(u8, String)>::new()));
            let logger = BufferingLogger { logs: logs.clone() };
            let mut dust = 0i64;
            let res = crate::quote_rate::fetch_quote_rate_from_rpc(
                platform,
                &mut client,
                &mut cache,
                &quote,
                bnb_usd,
                min_wbnb,
                &mut dust,
                &logger,
            );
            let logs_v = match logs.lock() {
                Ok(mut g) => std::mem::take(&mut *g),
                Err(p) => std::mem::take(&mut *p.into_inner()),
            };
            BgRpcDone::QuoteRate(
                key,
                QuoteRateFetchOutcome {
                    res,
                    logs: logs_v,
                    v2_dust_pair_downgraded: dust,
                },
            )
        }
        BgRpcJob::HelperTokenQuote {
            key,
            rpc_url,
            helper_url,
            token_manager_v2,
            token,
            block_tag,
        } => {
            let mut client = CurlRpc::new(&rpc_url);
            if let Some(h) = helper_url {
                client = client.with_helper_url(h);
            }
            client = client.with_token_manager_v2(token_manager_v2);
            let res = client
                .helper_get_token_info(&token, block_tag)
                .map(|info| helper_info_to_value(&info));
            BgRpcDone::HelperTokenQuote(key, res)
        }
    }
}

struct BackgroundRpcPool {
    tx: std::sync::mpsc::Sender<BgRpcJob>,
    done: std::sync::Arc<Mutex<Vec<BgRpcDone>>>,
    quote_seq: u64,
    helper_seq: u64,
}

impl BackgroundRpcPool {
    const WORKERS: usize = 4;

    fn new() -> Self {
        let (tx, rx) = std::sync::mpsc::channel::<BgRpcJob>();
        let rx = std::sync::Arc::new(Mutex::new(rx));
        let done = std::sync::Arc::new(Mutex::new(Vec::<BgRpcDone>::new()));
        for _ in 0..Self::WORKERS {
            let rx = rx.clone();
            let done = done.clone();
            std::thread::spawn(move || loop {
                let job = {
                    let g = match rx.lock() {
                        Ok(g) => g,
                        Err(p) => p.into_inner(),
                    };
                    g.recv()
                };
                let job = match job {
                    Ok(j) => j,
                    Err(_) => break,
                };
                let out = run_bg_job(job);
                if let Ok(mut d) = done.lock() {
                    d.push(out);
                }
            });
        }
        Self {
            tx,
            done,
            quote_seq: 0,
            helper_seq: 0,
        }
    }

    fn enqueue_quote(
        &mut self,
        platform: crate::config::Platform,
        rpc_url: &str,
        quote: &str,
        bnb_usd: f64,
        min_wbnb: f64,
        decimals_snapshot: &[(String, f64)],
    ) -> String {
        self.quote_seq += 1;
        let key = format!("__async_quote_{}", self.quote_seq);
        let job = BgRpcJob::QuoteRate {
            key: key.clone(),
            platform,
            rpc_url: rpc_url.to_string(),
            quote: quote.to_string(),
            bnb_usd,
            min_wbnb,
            decimals: decimals_snapshot.to_vec(),
        };
        let _ = self.tx.send(job);
        key
    }

    fn enqueue_helper(
        &mut self,
        rpc_url: &str,
        helper_url: Option<&str>,
        token_manager_v2: &str,
        token: &str,
        block_tag: Option<u64>,
    ) -> String {
        self.helper_seq += 1;
        let key = format!("__async_helper_{}", self.helper_seq);
        let job = BgRpcJob::HelperTokenQuote {
            key: key.clone(),
            rpc_url: rpc_url.to_string(),
            helper_url: helper_url.map(|s| s.to_string()),
            token_manager_v2: token_manager_v2.to_string(),
            token: token.to_string(),
            block_tag,
        };
        let _ = self.tx.send(job);
        key
    }

    fn take_quote_results(&self) -> Vec<(String, QuoteRateFetchOutcome)> {
        let mut g = match self.done.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let mut out = Vec::new();
        let mut keep = Vec::new();
        for item in g.drain(..) {
            match item {
                BgRpcDone::QuoteRate(k, o) => out.push((k, o)),
                other => keep.push(other),
            }
        }
        *g = keep;
        out
    }

    fn take_helper_results(&self) -> Vec<(String, Result<Value, String>)> {
        let mut g = match self.done.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let mut out = Vec::new();
        let mut keep = Vec::new();
        for item in g.drain(..) {
            match item {
                BgRpcDone::HelperTokenQuote(k, r) => out.push((k, r)),
                other => keep.push(other),
            }
        }
        *g = keep;
        out
    }
}

/// Production `sinks::ChainRpc` + external-market `EvmRpc` adapter over
/// JSON-RPC HTTP (ethers-compatible calldata/result encoding).
///
/// `rpc_url` is used for quote math / PCS reads (JS: dataseed); `helper_url`
/// is used for `TokenManagerHelper3.getTokenInfo` (JS: ANKR HTTP) when set.
pub struct CurlRpc {
    pub rpc_url: String,
    pub helper_url: Option<String>,
    /// Legacy general logs endpoint (`with_logs_url`); used as fallback for
    /// quote/token-create backfill clients and direct `get_logs*` calls.
    pub logs_url: Option<String>,
    /// Independent Flap quote-rate backfill provider (JS
    /// `quoteRate.backfillRpcUrl` / `_resolveBackfillRpcUrl`).
    pub quote_backfill_url: Option<String>,
    /// Independent TokenCreate startup backfill provider (JS
    /// `tokenCreateBackfill.rpcUrl` / `_resolveTokenCreateBackfillRpcUrl`).
    pub token_create_backfill_url: Option<String>,
    /// TokenManager2 address used by `_tokenInfos(address)` (JS
    /// `contracts.tokenManagerV2`; default matches `config/default.json`).
    pub token_manager_v2: String,
    /// True only when every client is a real curl transport (production).
    /// Custom injected transports (tests/fixtures) stay synchronous.
    curl_backed: bool,
    /// Lazily-created background worker pool for quote-rate fetches and helper
    /// token-quote lookups (production only; `curl_backed`).
    async_pool: Option<BackgroundRpcPool>,
    client: RpcClient,
    helper_client: Option<RpcClient>,
    logs_client: Option<RpcClient>,
    quote_backfill_client: Option<RpcClient>,
    token_create_backfill_client: Option<RpcClient>,
}

impl CurlRpc {
    /// Default production constructor: primary URL `url`; helper calls use the
    /// same URL unless `with_helper_url` is called.
    pub fn new(url: &str) -> Self {
        Self {
            rpc_url: url.to_string(),
            helper_url: None,
            client: RpcClient::with_curl(url),
            helper_client: None,
            logs_url: None,
            logs_client: None,
            quote_backfill_url: None,
            quote_backfill_client: None,
            token_create_backfill_url: None,
            token_create_backfill_client: None,
            token_manager_v2: FM_DEFAULT_TOKEN_MANAGER_V2.to_string(),
            curl_backed: true,
            async_pool: None,
        }
    }

    pub fn with_transport(
        url: impl Into<String>,
        transport: Box<dyn JsonRpcTransport>,
    ) -> Self {
        let url_s = url.into();
        Self {
            rpc_url: url_s.clone(),
            helper_url: None,
            client: RpcClient::new(url_s, transport),
            helper_client: None,
            logs_url: None,
            logs_client: None,
            quote_backfill_url: None,
            quote_backfill_client: None,
            token_create_backfill_url: None,
            token_create_backfill_client: None,
            token_manager_v2: FM_DEFAULT_TOKEN_MANAGER_V2.to_string(),
            curl_backed: false,
            async_pool: None,
        }
    }

    /// Override the TokenManager2 target for `tm2_token_infos` (JS
    /// `contracts.tokenManagerV2`, lowercased like `lowerAddr`). Empty/blank
    /// values fall back to the default constant so unconfigured configs keep
    /// the production default instead of calling `0x`.
    pub fn with_token_manager_v2(mut self, token_manager_v2: impl Into<String>) -> Self {
        let raw = token_manager_v2.into();
        let trimmed = raw.trim();
        self.token_manager_v2 = if trimmed.is_empty() {
            FM_DEFAULT_TOKEN_MANAGER_V2.to_string()
        } else {
            trimmed.to_ascii_lowercase()
        };
        self
    }

    /// Route `TokenManagerHelper3.getTokenInfo` to `helper_url` (e.g. ANKR
    /// HTTP archive endpoint) while PCS reads stay on `rpc_url`.
    pub fn with_helper_url(mut self, helper_url: impl Into<String>) -> Self {
        let h = helper_url.into();
        self.helper_client = Some(RpcClient::with_curl(h.clone()));
        self.helper_url = Some(h);
        self
    }

    pub fn with_helper_transport(
        mut self,
        helper_url: impl Into<String>,
        transport: Box<dyn JsonRpcTransport>,
    ) -> Self {
        let h = helper_url.into();
        self.curl_backed = false;
        self.helper_client = Some(RpcClient::new(h.clone(), transport));
        self.helper_url = Some(h);
        self
    }

    /// Route `eth_getLogs` / backfill block timestamps to `logs_url`
    /// (JS backfill/quote-set replay use the ANKR HTTP endpoint).
    pub fn with_logs_url(mut self, logs_url: impl Into<String>) -> Self {
        let u = logs_url.into();
        // Backfill getLogs chunks can span thousands of blocks; keep the
        // original CLI adapter's 72s request timeout.
        self.logs_client = Some(RpcClient::with_curl(u.clone()).with_timeout_ms(72_000));
        self.logs_url = Some(u);
        self
    }

    pub fn with_logs_transport(
        mut self,
        logs_url: impl Into<String>,
        transport: Box<dyn JsonRpcTransport>,
    ) -> Self {
        let u = logs_url.into();
        self.curl_backed = false;
        self.logs_client =
            Some(RpcClient::new(u.clone(), transport).with_timeout_ms(72_000));
        self.logs_url = Some(u);
        self
    }

    /// Route Flap `TokenQuoteSet` startup replay reads to a dedicated provider
    /// (JS `quoteRate.backfillRpcUrl`) independent of TokenCreate backfill.
    pub fn with_quote_backfill_url(mut self, url: impl Into<String>) -> Self {
        let u = url.into();
        self.quote_backfill_client =
            Some(RpcClient::with_curl(u.clone()).with_timeout_ms(72_000));
        self.quote_backfill_url = Some(u);
        self
    }

    pub fn with_quote_backfill_transport(
        mut self,
        url: impl Into<String>,
        transport: Box<dyn JsonRpcTransport>,
    ) -> Self {
        let u = url.into();
        self.curl_backed = false;
        self.quote_backfill_client =
            Some(RpcClient::new(u.clone(), transport).with_timeout_ms(72_000));
        self.quote_backfill_url = Some(u);
        self
    }

    /// Route TokenCreate startup backfill reads to a dedicated provider (JS
    /// `tokenCreateBackfill.rpcUrl`) independent of Flap quote backfill.
    pub fn with_token_create_backfill_url(mut self, url: impl Into<String>) -> Self {
        let u = url.into();
        self.token_create_backfill_client =
            Some(RpcClient::with_curl(u.clone()).with_timeout_ms(72_000));
        self.token_create_backfill_url = Some(u.clone());
        // Legacy observable field follows the TokenCreate backfill override
        // (the only production multi-address getLogs caller); quote backfill
        // stays independent and never overwrites this.
        self.logs_url = Some(u);
        self
    }

    pub fn with_token_create_backfill_transport(
        mut self,
        url: impl Into<String>,
        transport: Box<dyn JsonRpcTransport>,
    ) -> Self {
        let u = url.into();
        self.curl_backed = false;
        self.token_create_backfill_client =
            Some(RpcClient::new(u.clone(), transport).with_timeout_ms(72_000));
        self.token_create_backfill_url = Some(u.clone());
        self.logs_url = Some(u);
        self
    }

    fn helper(&self) -> &RpcClient {
        match &self.helper_client {
            Some(c) => c,
            None => &self.client,
        }
    }

    fn quote_backfill(&self) -> &RpcClient {
        self.quote_backfill_client
            .as_ref()
            .or(self.logs_client.as_ref())
            .unwrap_or(&self.client)
    }

    fn token_create_backfill(&self) -> &RpcClient {
        self.token_create_backfill_client
            .as_ref()
            .or(self.logs_client.as_ref())
            .unwrap_or(&self.client)
    }

    /// Effective Flap quote-backfill endpoint URL (never log this in
    /// production; exposed for adapter routing tests).
    pub fn quote_backfill_endpoint(&self) -> &str {
        &self.quote_backfill().url
    }

    /// Effective TokenCreate-backfill endpoint URL (never log this in
    /// production; exposed for adapter routing tests).
    pub fn token_create_backfill_endpoint(&self) -> &str {
        &self.token_create_backfill().url
    }

    pub fn rpc_call(&self, method: &str, params: Value) -> Result<Value, String> {
        self.client.call(method, params)
    }

    fn call_data(
        &self,
        to: &str,
        data: &[u8],
        block_tag: Option<&str>,
    ) -> Result<String, String> {
        eth_call_data(&self.client, to, data, block_tag)
    }

    fn call_helper_data(
        &self,
        to: &str,
        data: &[u8],
        block_tag: Option<&str>,
    ) -> Result<String, String> {
        eth_call_data(self.helper(), to, data, block_tag)
    }

    fn evm_call(&self, to: &str, data: &[u8], block: BlockTag) -> Result<String, String> {
        let tag = block_tag_str(block);
        self.call_data(to, data, Some(&tag))
    }

    /// Raw JSON-RPC helper for host adapters/tests (same transport).
    pub fn get_transaction_by_hash(&self, hash: &str) -> Result<Value, String> {
        self.client
            .call("eth_getTransactionByHash", json!([hash]))
    }

    /// Raw `eth_getBlockByNumber(block, true)` helper (verbose tx objects,
    /// matching SenderResolver's raw verbose block call contract).
    pub fn get_block_by_number_verbose(&self, block: f64) -> Result<Value, String> {
        let hex = format!("0x{:x}", block as u64);
        self.client
            .call("eth_getBlockByNumber", json!([hex, true]))
    }
}

impl ChainRpc for CurlRpc {
    fn fetch_token_tax_profile(
        &mut self,
        platform: &str,
        token: &str,
    ) -> Result<LiveTokenTaxProfile, String> {
        match platform {
            "flap" => {
                let data = encode_call_addr(&selector4("getTokenV8Safe(address)"), token)?;
                let raw = self.call_data(FLAP_PORTAL_V8, &data, None)?;
                let p = parse_flap_v8(&tax_hex_decode(&raw)?)?;
                Ok(LiveTokenTaxProfile {
                    buy_tax_bps: p.buy_tax_bps,
                    sell_tax_bps: p.sell_tax_bps,
                    is_tax_token: p.buy_tax_bps > 0 || p.sell_tax_bps > 0,
                    protocol_fee_bps: Some(FLAP_PROTOCOL_FEE_BPS),
                    raw_version: Some(p.token_version.to_string()),
                    creator_type: None,
                    template: None,
                    x_mode: Some(false),
                    lp_fee_profile: Some(p.lp_fee_profile),
                    dex_id: Some(p.dex_id),
                    quote_token: p.quote_token.clone(),
                    raw: p.to_raw_json(),
                })
            }
            "fourmeme" => {
                let addr_data = encode_call_addr(&selector4("getTokenInfo(address)"), token)?;
                let raw_h = self.call_helper_data(FM_HELPER3, &addr_data, None)?;
                let h = parse_helper_token_info(&tax_hex_decode(&raw_h)?)?;
                let info_data = encode_call_addr(&selector4("_tokenInfos(address)"), token)?;
                let tm2_target = self.token_manager_v2.clone();
                let raw_i = self.call_data(&tm2_target, &info_data, None)?;
                let tm2 = parse_tm2_token_infos(&tax_hex_decode(&raw_i)?)?;
                let ct = tm2.creator_type;
                let mut fee_raw = serde_json::Map::new();
                let (buy, sell) = match ct {
                    0 => (0, 0),
                    5 => {
                        let fd = encode_call_noargs(&selector4("feeRate()"));
                        let raw_f = self.call_data(token, &fd, None)?;
                        let v = parse_single_uint_dec(&tax_hex_decode(&raw_f)?)?;
                        fee_raw.insert("feeRate".to_string(), Value::String(v.clone()));
                        normalize_fourmeme_tax_bps(5, &v, None)?
                    }
                    8 | 9 => {
                        let bd = encode_call_noargs(&selector4("feeRateBuy()"));
                        let raw_b = self.call_data(token, &bd, None)?;
                        let bv = parse_single_uint_dec(&tax_hex_decode(&raw_b)?)?;
                        let sd = encode_call_noargs(&selector4("feeRateSell()"));
                        let raw_s = self.call_data(token, &sd, None)?;
                        let sv = parse_single_uint_dec(&tax_hex_decode(&raw_s)?)?;
                        fee_raw.insert("feeRateBuy".to_string(), Value::String(bv.clone()));
                        fee_raw.insert("feeRateSell".to_string(), Value::String(sv.clone()));
                        normalize_fourmeme_tax_bps(ct, &bv, Some(&sv))?
                    }
                    other => return Err(format!("未知 four.meme creatorType={other}")),
                };
                let protocol = h.trading_fee_rate.parse::<i64>().ok();
                let quote = if h.quote.eq_ignore_ascii_case(crate::tax_profile::ZERO_ADDRESS) {
                    None
                } else {
                    Some(h.quote.clone())
                };
                let raw = serde_json::json!({
                    "helperGetTokenInfo": h.to_json(),
                    "tokenManager2TokenInfos": tm2.to_json(),
                    "feeGetters": Value::Object(fee_raw),
                });
                Ok(LiveTokenTaxProfile {
                    buy_tax_bps: buy,
                    sell_tax_bps: sell,
                    is_tax_token: buy > 0 || sell > 0,
                    protocol_fee_bps: protocol,
                    raw_version: Some(h.version.clone()),
                    creator_type: Some(ct as i64),
                    template: Some(tm2.template_dec.clone()),
                    x_mode: Some(tm2.x_mode),
                    lp_fee_profile: None,
                    dex_id: None,
                    quote_token: quote,
                    raw,
                })
            }
            other => Err(format!("未知平台税率拉取: {other}")),
        }
    }

    fn helper_get_token_info(
        &mut self,
        token: &str,
        block_tag: Option<u64>,
    ) -> Result<HelperTokenInfo, String> {
        let words = [encode_address_word(token)?];
        let data = calldata("getTokenInfo(address)", &words);
        let tag = block_tag.map(block_tag_hex);
        let raw = self.call_helper_data(TOKEN_MANAGER_HELPER3, &data, tag.as_deref())?;
        require_abi_words(&raw, 12, "getTokenInfo")?;
        let vals = abi_decode(
            &[
                AbiType::Uint256,
                AbiType::Address,
                AbiType::Address,
                AbiType::Uint256,
                AbiType::Uint256,
                AbiType::Uint256,
                AbiType::Uint256,
                AbiType::Uint256,
                AbiType::Uint256,
                AbiType::Uint256,
                AbiType::Uint256,
                AbiType::Bool,
            ],
            &raw,
        )?;
        let get_uint = |i: usize| -> String {
            vals.get(i)
                .and_then(|v| v.as_uint_dec())
                .unwrap_or("0")
                .to_string()
        };
        let get_addr = |i: usize| -> String {
            vals.get(i)
                .and_then(|v| v.as_address())
                .unwrap_or("")
                .to_string()
        };
        let get_bool = |i: usize| -> bool {
            vals.get(i).and_then(|v| v.as_bool()).unwrap_or(false)
        };
        Ok(HelperTokenInfo {
            version: get_uint(0),
            token_manager: get_addr(1),
            quote: get_addr(2),
            last_price: get_uint(3),
            trading_fee_rate: get_uint(4),
            min_trading_fee: get_uint(5),
            launch_time: get_uint(6),
            offers: get_uint(7),
            max_offers: get_uint(8),
            funds: get_uint(9),
            max_funds: get_uint(10),
            liquidity_added: get_bool(11),
        })
    }

    fn tm2_token_infos(&mut self, token: &str) -> Result<Tm2TokenInfo, String> {
        let words = [encode_address_word(token)?];
        let data = calldata("_tokenInfos(address)", &words);
        let raw = self.call_data(&self.token_manager_v2, &data, None)?;
        require_abi_words(&raw, 13, "_tokenInfos")?;
        let vals = abi_decode(
            &[
                AbiType::Address,
                AbiType::Address,
                AbiType::Uint256,
                AbiType::Uint256,
                AbiType::Uint256,
                AbiType::Uint256,
                AbiType::Uint256,
                AbiType::Uint256,
                AbiType::Uint256,
                AbiType::Uint256,
                AbiType::Uint256,
                AbiType::Uint256,
                AbiType::Uint256,
            ],
            &raw,
        )?;
        let base = vals
            .first()
            .and_then(|v| v.as_address())
            .unwrap_or("")
            .to_string();
        let quote = vals
            .get(1)
            .and_then(|v| v.as_address())
            .unwrap_or("")
            .to_string();
        let max_raising = vals
            .get(5)
            .and_then(|v| v.as_uint_dec())
            .unwrap_or("0")
            .to_string();
        Ok(Tm2TokenInfo {
            base,
            quote,
            max_raising_wei: max_raising,
        })
    }

    fn factory_get_pair(&mut self, token_a: &str, token_b: &str) -> Result<Option<String>, String> {
        let data = calldata(
            "getPair(address,address)",
            &[encode_address_word(token_a)?, encode_address_word(token_b)?],
        );
        let raw = self.call_data(PCS_V2_FACTORY, &data, None)?;
        let a = decode_address_result(&raw)?;
        Ok(Some(a))
    }

    fn pair_reserves(&mut self, pair: &str) -> Result<(String, String), String> {
        let data = calldata("getReserves()", &[]);
        let raw = self.call_data(pair, &data, None)?;
        let bytes = data_bytes(&raw)?;
        if bytes.len() != 96 {
            return Err("invalid getReserves result".to_string());
        }
        // JS ABI: `getReserves() returns (uint112, uint112, uint32)`;
        // ethers masks each uint to its declared width (uint112 = 14 bytes).
        let r0 = word_to_masked_dec(&bytes[0..32], 14);
        let r1 = word_to_masked_dec(&bytes[32..64], 14);
        Ok((r0, r1))
    }

    fn pair_token0(&mut self, pair: &str) -> Result<String, String> {
        let data = calldata("token0()", &[]);
        let raw = self.call_data(pair, &data, None)?;
        decode_address_result(&raw)
    }

    fn v3_factory_get_pool(
        &mut self,
        token_a: &str,
        token_b: &str,
        fee: u32,
    ) -> Result<Option<String>, String> {
        let data = calldata(
            "getPool(address,address,uint24)",
            &[
                encode_address_word(token_a)?,
                encode_address_word(token_b)?,
                encode_u256_u64(fee as u64),
            ],
        );
        let raw = self.call_data(PCS_V3_FACTORY, &data, None)?;
        let a = decode_address_result(&raw)?;
        Ok(Some(a))
    }

    fn v3_liquidity(&mut self, pool: &str) -> Result<String, String> {
        let data = calldata("liquidity()", &[]);
        let raw = self.call_data(pool, &data, None)?;
        decode_uint_masked_result(&raw, 16, "liquidity")
    }

    fn v3_slot0_token0(&mut self, pool: &str) -> Result<V3Slot0, String> {
        let slot_data = calldata("slot0()", &[]);
        let slot_raw = self.call_data(pool, &slot_data, None)?;
        let slot = decode_slot0(&slot_raw)?;
        let token0_data = calldata("token0()", &[]);
        let token0_raw = self.call_data(pool, &token0_data, None)?;
        let token0 = decode_address_result(&token0_raw)?;
        Ok(V3Slot0 {
            sqrt_price_x96: slot.sqrt_price_x96.to_dec_string(),
            token0,
        })
    }

    fn erc20_decimals(&mut self, token: &str) -> Result<f64, String> {
        let data = calldata("decimals()", &[]);
        let raw = self.call_data(token, &data, None)?;
        let dec = decode_uint_masked_result(&raw, 1, "decimals")?;
        let n = dec.parse::<f64>().map_err(|e| format!("invalid decimals: {e}"))?;
        Ok(n)
    }

    fn router_get_amounts_out(
        &mut self,
        amount_in: &str,
        path: &[String],
    ) -> Result<Vec<String>, String> {
        // getAmountsOut(uint256,address[]): selector + amount + offset(0x40) + len + addrs.
        let mut out = Vec::new();
        out.extend_from_slice(&fn_selector("getAmountsOut(uint256,address[])"));
        out.extend_from_slice(&encode_u256_str(amount_in)?);
        out.extend_from_slice(&encode_u256_u64(64));
        out.extend_from_slice(&encode_u256_u64(path.len() as u64));
        for p in path {
            out.extend_from_slice(&encode_address_word(p)?);
        }
        let raw = self.call_data(crate::config::PANCAKE_V2_ROUTER, &out, None)?;
        decode_uint_array(&raw)
    }

    fn enqueue_quote_rate_fetch(
        &mut self,
        platform: crate::config::Platform,
        quote: &str,
        bnb_usd: f64,
        min_wbnb: f64,
        decimals_snapshot: &[(String, f64)],
    ) -> Option<String> {
        if !self.curl_backed {
            return None;
        }
        let pool = self.async_pool.get_or_insert_with(BackgroundRpcPool::new);
        Some(pool.enqueue_quote(
            platform,
            &self.rpc_url,
            quote,
            bnb_usd,
            min_wbnb,
            decimals_snapshot,
        ))
    }

    fn drain_quote_rate_fetches(&mut self) -> Vec<(String, QuoteRateFetchOutcome)> {
        match self.async_pool.as_ref() {
            Some(pool) => pool.take_quote_results(),
            None => Vec::new(),
        }
    }

    fn enqueue_helper_token_quote(
        &mut self,
        token: &str,
        block_tag: Option<u64>,
    ) -> Option<String> {
        if !self.curl_backed {
            return None;
        }
        let pool = self.async_pool.get_or_insert_with(BackgroundRpcPool::new);
        Some(pool.enqueue_helper(
            &self.rpc_url,
            self.helper_url.as_deref(),
            &self.token_manager_v2,
            token,
            block_tag,
        ))
    }

    fn drain_helper_token_quotes(&mut self) -> Vec<(String, Result<Value, String>)> {
        match self.async_pool.as_ref() {
            Some(pool) => pool.take_helper_results(),
            None => Vec::new(),
        }
    }

    fn get_block_number(&mut self) -> Result<u64, String> {
        block_number_on(&self.client)
    }

    fn get_logs(
        &mut self,
        addresses: &[String],
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        // JS token-create backfill provider (multi-address getLogs).
        get_logs_on(
            self.token_create_backfill(),
            addresses,
            from_block,
            to_block,
            topic0,
        )
    }

    fn get_logs_single(
        &mut self,
        address: &str,
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        // JS Flap quote-set replay provider (single portal address).
        get_logs_single_on(self.quote_backfill(), address, from_block, to_block, topic0)
    }

    fn get_block_timestamp_sec(&mut self, block: u64) -> Result<Option<f64>, String> {
        // JS token-create backfill `provider.getBlock` path.
        get_block_timestamp_sec_on(self.token_create_backfill(), block)
    }

    fn quote_backfill_block_number(&mut self) -> Result<u64, String> {
        block_number_on(self.quote_backfill())
    }

    fn quote_backfill_get_logs_single(
        &mut self,
        address: &str,
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        get_logs_single_on(self.quote_backfill(), address, from_block, to_block, topic0)
    }

    fn token_create_backfill_block_number(&mut self) -> Result<u64, String> {
        block_number_on(self.token_create_backfill())
    }

    fn token_create_backfill_get_logs(
        &mut self,
        addresses: &[String],
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        get_logs_on(
            self.token_create_backfill(),
            addresses,
            from_block,
            to_block,
            topic0,
        )
    }

    fn token_create_backfill_block_timestamp_sec(
        &mut self,
        block: u64,
    ) -> Result<Option<f64>, String> {
        get_block_timestamp_sec_on(self.token_create_backfill(), block)
    }
}

fn block_number_on(client: &RpcClient) -> Result<u64, String> {
    let res = client.call("eth_blockNumber", json!([]))?;
    let n = parse_quantity(Some(&res));
    if !n.is_finite() || n < 0.0 {
        return Err("invalid blockNumber".to_string());
    }
    Ok(n as u64)
}

fn get_logs_on(
    client: &RpcClient,
    addresses: &[String],
    from_block: u64,
    to_block: u64,
    topic0: &str,
) -> Result<Vec<RawLog>, String> {
    let addr_v = Value::Array(
        addresses
            .iter()
            .map(|a| Value::String(a.clone()))
            .collect(),
    );
    let filter = json!({
        "address": addr_v,
        "fromBlock": format!("0x{:x}", from_block),
        "toBlock": format!("0x{:x}", to_block),
        "topics": [topic0],
    });
    let res = client.call("eth_getLogs", json!([filter]))?;
    match res {
        Value::Array(a) => Ok(a.iter().map(RawLog::from_value).collect()),
        Value::Null => Ok(Vec::new()),
        other => Err(format!("无效 getLogs 结果: {}", other)),
    }
}

fn get_logs_single_on(
    client: &RpcClient,
    address: &str,
    from_block: u64,
    to_block: u64,
    topic0: &str,
) -> Result<Vec<RawLog>, String> {
    let filter = json!({
        "address": address,
        "fromBlock": format!("0x{:x}", from_block),
        "toBlock": format!("0x{:x}", to_block),
        "topics": [topic0],
    });
    let res = client.call("eth_getLogs", json!([filter]))?;
    match res {
        Value::Array(a) => Ok(a.iter().map(RawLog::from_value).collect()),
        Value::Null => Ok(Vec::new()),
        other => Err(format!("无效 getLogs 结果: {}", other)),
    }
}

fn get_block_timestamp_sec_on(client: &RpcClient, block: u64) -> Result<Option<f64>, String> {
    let tag = format!("0x{:x}", block);
    let res = client.call("eth_getBlockByNumber", json!([tag, false]))?;
    if res.is_null() {
        return Ok(None);
    }
    let ts = res
        .get("timestamp")
        .ok_or_else(|| "block timestamp missing".to_string())?;
    let n = parse_quantity(Some(ts));
    if !n.is_finite() {
        return Err("invalid block timestamp".to_string());
    }
    Ok(Some(n))
}

fn map_rpc_err(e: String) -> RpcError {
    RpcError::new(e)
}

fn u256_to_dec(v: &U256) -> String {
    v.to_dec_string()
}

impl EvmRpc for CurlRpc {
    fn block_number(&self) -> Result<u64, RpcError> {
        block_number_on(&self.client).map_err(map_rpc_err)
    }

    fn get_pair(&self, token_a: &str, token_b: &str, block: BlockTag) -> Result<String, RpcError> {
        let data = calldata(
            "getPair(address,address)",
            &[
                encode_address_word(token_a).map_err(map_rpc_err)?,
                encode_address_word(token_b).map_err(map_rpc_err)?,
            ],
        );
        let raw = self.evm_call(&crate::external_market::chain_configs::BSC.v2_factory, &data, block)
            .map_err(map_rpc_err)?;
        decode_address_result(&raw).map_err(map_rpc_err)
    }

    fn get_pool(
        &self,
        factory: &str,
        token_a: &str,
        token_b: &str,
        fee: u32,
        block: BlockTag,
    ) -> Result<String, RpcError> {
        let data = calldata(
            "getPool(address,address,uint24)",
            &[
                encode_address_word(token_a).map_err(map_rpc_err)?,
                encode_address_word(token_b).map_err(map_rpc_err)?,
                encode_u256_u64(fee as u64),
            ],
        );
        let raw = self.evm_call(factory, &data, block).map_err(map_rpc_err)?;
        decode_address_result(&raw).map_err(map_rpc_err)
    }

    fn get_reserves(&self, pair: &str, block: BlockTag) -> Result<(U256, U256, u32), RpcError> {
        let data = calldata("getReserves()", &[]);
        let raw = self.evm_call(pair, &data, block).map_err(map_rpc_err)?;
        let bytes = data_bytes(&raw).map_err(map_rpc_err)?;
        if bytes.len() != 96 {
            return Err(RpcError::new("bad getReserves result"));
        }
        // ethers masks uint112/uint112/uint32 to their ABI widths.
        Ok((
            word_to_masked_u256(&bytes[0..32], 14),
            word_to_masked_u256(&bytes[32..64], 14),
            word_to_low_u64(&bytes[64..96]) as u32,
        ))
    }

    fn token0(&self, pool: &str, block: BlockTag) -> Result<String, RpcError> {
        let data = calldata("token0()", &[]);
        let raw = self.evm_call(pool, &data, block).map_err(map_rpc_err)?;
        decode_address_result(&raw).map_err(map_rpc_err)
    }

    fn token1(&self, pool: &str, block: BlockTag) -> Result<String, RpcError> {
        let data = calldata("token1()", &[]);
        let raw = self.evm_call(pool, &data, block).map_err(map_rpc_err)?;
        decode_address_result(&raw).map_err(map_rpc_err)
    }

    fn decimals(&self, token: &str, block: BlockTag) -> Result<u64, RpcError> {
        let data = calldata("decimals()", &[]);
        let raw = self.evm_call(token, &data, block).map_err(map_rpc_err)?;
        let dec = decode_uint_masked_result(&raw, 1, "decimals").map_err(map_rpc_err)?;
        dec.parse::<u64>()
            .map_err(|e| RpcError::new(format!("bad decimals: {e}")))
    }

    fn symbol(&self, token: &str, block: BlockTag) -> Result<String, RpcError> {
        let data = calldata("symbol()", &[]);
        let raw = self.evm_call(token, &data, block).map_err(map_rpc_err)?;
        let vals = abi_decode(&[AbiType::String], &raw).map_err(map_rpc_err)?;
        match vals.first() {
            Some(AbiValue::String(s)) => Ok(s.clone()),
            _ => Err(RpcError::new("bad symbol")),
        }
    }

    fn balance_of(&self, token: &str, owner: &str, block: BlockTag) -> Result<U256, RpcError> {
        let data = calldata(
            "balanceOf(address)",
            &[encode_address_word(owner).map_err(map_rpc_err)?],
        );
        let raw = self.evm_call(token, &data, block).map_err(map_rpc_err)?;
        let bytes = data_bytes(&raw).map_err(map_rpc_err)?;
        if bytes.len() != 32 {
            return Err(RpcError::new("bad balanceOf result"));
        }
        Ok(word_to_u256_word(&bytes[0..32]))
    }

    fn slot0(&self, pool: &str, block: BlockTag) -> Result<Slot0, RpcError> {
        let data = calldata("slot0()", &[]);
        let raw = self.evm_call(pool, &data, block).map_err(map_rpc_err)?;
        decode_slot0(&raw).map_err(map_rpc_err)
    }

    fn liquidity(&self, pool: &str, block: BlockTag) -> Result<U256, RpcError> {
        let data = calldata("liquidity()", &[]);
        let raw = self.evm_call(pool, &data, block).map_err(map_rpc_err)?;
        let bytes = data_bytes(&raw).map_err(map_rpc_err)?;
        if bytes.len() != 32 {
            return Err(RpcError::new("bad liquidity result"));
        }
        // `liquidity()` returns uint128; ethers masks to 16 bytes.
        Ok(word_to_masked_u256(&bytes[0..32], 16))
    }

    fn observations(
        &self,
        pool: &str,
        index: u16,
        block: BlockTag,
    ) -> Result<Observations, RpcError> {
        let data = calldata("observations(uint256)", &[encode_u256_u64(index as u64)]);
        let raw = self.evm_call(pool, &data, block).map_err(map_rpc_err)?;
        decode_observations(&raw).map_err(map_rpc_err)
    }
}

/// Compatibility helper used by tests: encode `eth_getLogs` filter for a
/// range (addresses array / topics[0]). Pure; no transport.
pub fn build_get_logs_params(
    addresses: &[String],
    from_block: u64,
    to_block: u64,
    topic0: &str,
) -> Value {
    json!([{
        "address": Value::Array(addresses.iter().map(|a| Value::String(a.clone())).collect()),
        "fromBlock": format!("0x{:x}", from_block),
        "toBlock": format!("0x{:x}", to_block),
        "topics": [topic0],
    }])
}

/// Default RPC endpoint resolution for the collector core (ANKR HTTP ->
/// `BSC_DATASEED_RPC_URL`), mirroring JS `BlockchainConfig` fallback.
pub fn default_collector_rpc_url(env: &crate::config::EnvConfig) -> String {
    crate::config::resolve_ankr_http_from_env(env)
        .unwrap_or_else(|| BSC_DATASEED_RPC_URL.to_string())
}

// Keep unused helpers referenced for future adapters without warnings.
#[allow(dead_code)]
fn _reserved_helpers(v: &Value) -> Value {
    v.clone()
}

#[allow(dead_code)]
fn _reserved_u256(v: &U256) -> String {
    u256_to_dec(v)
}

#[allow(dead_code)]
fn _reserved_bool(data: &str) -> Result<bool, String> {
    decode_bool_result(data)
}

#[allow(dead_code)]
fn _reserved_slot0(data: &str) -> Result<Slot0, String> {
    decode_slot0(data)
}


#[cfg(test)]
mod bg_pool_tests {
    use super::*;

    #[test]
    fn helper_info_to_value_roundtrips_expected_camel_case_shape() {
        let info = HelperTokenInfo {
            version: "1".into(),
            token_manager: "0xtm".into(),
            quote: "0xq".into(),
            last_price: "10".into(),
            trading_fee_rate: "2".into(),
            min_trading_fee: "3".into(),
            launch_time: "4".into(),
            offers: "5".into(),
            max_offers: "6".into(),
            funds: "7".into(),
            max_funds: "8".into(),
            liquidity_added: true,
        };
        let v = helper_info_to_value(&info);
        assert_eq!(v["version"], "1");
        assert_eq!(v["tokenManager"], "0xtm");
        assert_eq!(v["quote"], "0xq");
        assert_eq!(v["lastPrice"], "10");
        assert_eq!(v["tradingFeeRate"], "2");
        assert_eq!(v["minTradingFee"], "3");
        assert_eq!(v["launchTime"], "4");
        assert_eq!(v["offers"], "5");
        assert_eq!(v["maxOffers"], "6");
        assert_eq!(v["funds"], "7");
        assert_eq!(v["maxFunds"], "8");
        assert_eq!(v["liquidityAdded"], true);
    }

    #[test]
    fn default_chainrpc_async_hooks_are_noop_sync_fallback() {
        let mut rpc = crate::sinks::UnavailableChainRpc;
        assert!(rpc
            .enqueue_quote_rate_fetch(
                crate::config::Platform::Flap,
                "0xq",
                0.0,
                0.01,
                &[]
            )
            .is_none());
        assert!(rpc.drain_quote_rate_fetches().is_empty());
        assert!(rpc.enqueue_helper_token_quote("0xt", None).is_none());
        assert!(rpc.drain_helper_token_quotes().is_empty());
    }
}
