//! Production chain RPC + BNB/USD price oracle over an injected HTTP
//! transport (JSON-RPC 2.0 -> `curl -K` in production, fake/loopback in tests).
//!
//! No signing/ECDSA is implemented in this workspace (no alloy/secp256k1
//! dependency available offline): `HttpChainRpc` implements the full read +
//! broadcast transport surface, while `UnavailableSignerWalletFactory` fails
//! loud instead of faking signatures.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};

use crate::r#abstract::live::adapters::prod::curl_http::RawHttpTransport;
use crate::r#abstract::live::adapters::{
    ChainRpc, FeeData, LiveClock, RpcError, TxLog, TxReceipt, TxRequest, TxResponse, Wallet,
    WalletFactory,
};
use crate::traders::abi;
use crate::traders::uint::{format_ether, format_units, U256};
use crate::traits::PriceOracle;

pub const PCS_V2_ROUTER: &str = "0x10ED43C718714eb63d5aA57B78B54704E256024E";
pub const WBNB: &str = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
pub const USDT: &str = "0x55d398326f99059fF775485246999027B3197955";

fn bytes_to_hex(bytes: &[u8]) -> String {
    let mut out = String::from("0x");
    for b in bytes {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

fn hex_to_bytes(s: &str) -> Result<Vec<u8>, RpcError> {
    let body = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")).unwrap_or(s);
    if body.len() % 2 != 0 {
        return Err(RpcError::new(format!("invalid hex data length: {}", s)));
    }
    let mut out = Vec::with_capacity(body.len() / 2);
    let bytes = body.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let pair = std::str::from_utf8(&bytes[i..i + 2])
            .map_err(|_| RpcError::new("invalid hex data"))?;
        let byte = u8::from_str_radix(pair, 16)
            .map_err(|_| RpcError::new(format!("invalid hex data: {}", s)))?;
        out.push(byte);
        i += 2;
    }
    Ok(out)
}

fn value_hex_u256(v: &Value) -> Result<U256, RpcError> {
    match v {
        Value::String(s) => U256::from_hex_str(s).map_err(RpcError::new),
        _ => Err(RpcError::new(format!("expected hex quantity, got {v}"))),
    }
}

fn value_hex_u64(v: &Value) -> Result<u64, RpcError> {
    let u = value_hex_u256(v)?;
    u.as_u64()
        .ok_or_else(|| RpcError::new(format!("quantity overflow: {v}")))
}

fn value_hex_u256_opt(v: Option<&Value>) -> Result<Option<U256>, RpcError> {
    match v {
        None | Some(Value::Null) => Ok(None),
        Some(x) => value_hex_u256(x).map(Some),
    }
}

fn json_field_string(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Null => None,
        other => Some(other.to_string()),
    }
}

fn rpc_error_from_json(error: &Value) -> RpcError {
    let mut err = RpcError::default();
    if let Some(obj) = error.as_object() {
        err.message = obj
            .get("message")
            .and_then(json_field_string)
            .unwrap_or_else(|| "RPC error".to_string());
        err.code = obj.get("code").and_then(|c| match c {
            Value::String(s) => Some(s.clone()),
            Value::Number(n) => Some(n.to_string()),
            _ => None,
        });
        if let Some(d) = obj.get("data").and_then(json_field_string) {
            err.data = Some(d);
        }
        if let Some(inner) = obj.get("error").and_then(|e| e.get("data")) {
            err.inner_error_data = json_field_string(inner);
        }
        if let Some(info_data) = obj
            .get("info")
            .and_then(|i| i.get("error"))
            .and_then(|e| e.get("data"))
        {
            err.info_error_data = json_field_string(info_data);
        }
        if let Some(p0) = obj
            .get("info")
            .and_then(|i| i.get("payload"))
            .and_then(|p| p.get("params"))
            .and_then(|p| p.get(0))
            .and_then(|v| v.as_str())
        {
            err.info_payload_params0 = Some(p0.to_string());
        }
        match obj.get("revert") {
            Some(Value::String(s)) => err.revert_data = Some(s.clone()),
            Some(r) => {
                if let Some(d) = r.get("data").and_then(json_field_string) {
                    err.revert_data = Some(d);
                }
            }
            None => {}
        }
        match obj.get("transaction") {
            Some(Value::String(s)) => err.transaction = Some(s.clone()),
            Some(t) => {
                if let Some(s) = t.get("serialized").and_then(|v| v.as_str()) {
                    err.transaction_serialized = Some(s.to_string());
                }
            }
            None => {}
        }
    } else if let Some(s) = error.as_str() {
        err.message = s.to_string();
    }
    err.is_timeout = err.code.as_deref() == Some("TIMEOUT")
        || err.message.to_lowercase().contains("timeout");
    err
}

/// Production JSON-RPC client over an injected `RawHttpTransport`.
pub struct HttpChainRpc<T: RawHttpTransport> {
    pub rpc_url: String,
    pub timeout_ms: u64,
    transport: Mutex<T>,
    clock: Arc<dyn LiveClock>,
    next_id: AtomicU64,
}

impl<T: RawHttpTransport> HttpChainRpc<T> {
    pub fn new(rpc_url: impl Into<String>, transport: T, clock: Arc<dyn LiveClock>) -> Self {
        Self {
            rpc_url: rpc_url.into(),
            timeout_ms: 72_000,
            transport: Mutex::new(transport),
            clock,
            next_id: AtomicU64::new(0),
        }
    }

    pub fn with_timeout_ms(mut self, timeout_ms: u64) -> Self {
        self.timeout_ms = timeout_ms;
        self
    }

    pub fn rpc_call(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let body = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        let req = richer_supabase::HttpRequest {
            method: "POST".to_string(),
            url: self.rpc_url.clone(),
            headers: vec![(
                "Content-Type".to_string(),
                "application/json".to_string(),
            )],
            body: Some(body.to_string()),
            timeout_ms: self.timeout_ms,
        };
        let resp = {
            let mut guard = match self.transport.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.request(&req).map_err(RpcError::new)?
        };
        let text = String::from_utf8_lossy(&resp.body).to_string();
        let parsed: Result<Value, _> = serde_json::from_str(&text);
        if !(200..300).contains(&resp.status) {
            if let Ok(v) = &parsed {
                if let Some(err) = v.get("error") {
                    return Err(rpc_error_from_json(err));
                }
            }
            return Err(RpcError::new(format!(
                "RPC HTTP {}: {}",
                resp.status,
                if text.is_empty() { "empty body" } else { &text }
            )));
        }
        let v = parsed.map_err(|e| RpcError::new(format!("RPC JSON invalid: {e}")))?;
        if let Some(err) = v.get("error") {
            if !err.is_null() {
                return Err(rpc_error_from_json(err));
            }
        }
        Ok(v.get("result").cloned().unwrap_or(Value::Null))
    }
}

impl<T: RawHttpTransport> ChainRpc for HttpChainRpc<T> {
    fn get_chain_id(&self) -> Result<U256, RpcError> {
        value_hex_u256(&self.rpc_call("eth_chainId", json!([]))?)
    }

    fn get_balance(&self, addr: &str) -> Result<U256, RpcError> {
        value_hex_u256(&self.rpc_call("eth_getBalance", json!([addr, "latest"]))?)
    }

    fn get_code(&self, addr: &str) -> Result<String, RpcError> {
        let v = self.rpc_call("eth_getCode", json!([addr, "latest"]))?;
        Ok(v.as_str().filter(|s| !s.is_empty()).unwrap_or("0x").to_string())
    }

    fn call(&self, to: &str, data: &[u8], block_tag: Option<&str>) -> Result<Vec<u8>, RpcError> {
        let mut tx = Map::new();
        tx.insert("to".to_string(), Value::String(to.to_string()));
        tx.insert("data".to_string(), Value::String(bytes_to_hex(data)));
        let tag = block_tag.unwrap_or("latest");
        let res = self.rpc_call("eth_call", json!([Value::Object(tx), tag]))?;
        match res.as_str() {
            Some(s) => hex_to_bytes(s),
            None => Err(RpcError::new(format!("invalid eth_call result: {res}"))),
        }
    }

    fn get_fee_data(&self) -> Result<FeeData, RpcError> {
        let gp = value_hex_u256(&self.rpc_call("eth_gasPrice", json!([]))?)?;
        Ok(FeeData {
            gas_price: Some(gp),
            max_fee_per_gas: None,
            max_priority_fee_per_gas: None,
        })
    }

    fn estimate_gas(&self, tx: &TxRequest) -> Result<U256, RpcError> {
        let mut obj = Map::new();
        if let Some(from) = &tx.from {
            obj.insert("from".to_string(), Value::String(from.clone()));
        }
        if let Some(to) = &tx.to {
            obj.insert("to".to_string(), Value::String(to.clone()));
        }
        obj.insert("data".to_string(), Value::String(bytes_to_hex(&tx.data)));
        obj.insert(
            "value".to_string(),
            Value::String(tx.value.to_hex_minimal()),
        );
        if let Some(g) = &tx.gas_limit {
            obj.insert("gas".to_string(), Value::String(g.to_hex_minimal()));
        }
        let res = self.rpc_call("eth_estimateGas", json!([Value::Object(obj)]))?;
        value_hex_u256(&res)
    }

    fn get_transaction_count(&self, addr: &str, block_tag: &str) -> Result<u64, RpcError> {
        value_hex_u64(&self.rpc_call("eth_getTransactionCount", json!([addr, block_tag]))?)
    }

    fn broadcast_raw_transaction(&self, raw: &[u8]) -> Result<TxResponse, RpcError> {
        let res = self.rpc_call("eth_sendRawTransaction", json!([bytes_to_hex(raw)]))?;
        let hash = res
            .as_str()
            .ok_or_else(|| RpcError::new(format!("invalid tx hash response: {res}")))?;
        Ok(TxResponse {
            hash: hash.to_string(),
        })
    }

    fn get_transaction(&self, hash: &str) -> Result<Option<TxResponse>, RpcError> {
        let res = self.rpc_call("eth_getTransactionByHash", json!([hash]))?;
        if res.is_null() {
            return Ok(None);
        }
        let h = res
            .get("hash")
            .and_then(|v| v.as_str())
            .unwrap_or(hash)
            .to_string();
        Ok(Some(TxResponse { hash: h }))
    }

    fn get_transaction_receipt(&self, hash: &str) -> Result<Option<TxReceipt>, RpcError> {
        let res = self.rpc_call("eth_getTransactionReceipt", json!([hash]))?;
        if res.is_null() {
            return Ok(None);
        }
        let mut logs: Vec<TxLog> = Vec::new();
        if let Some(arr) = res.get("logs").and_then(|v| v.as_array()) {
            for l in arr {
                let address = l
                    .get("address")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let topics = l
                    .get("topics")
                    .and_then(|v| v.as_array())
                    .map(|a| {
                        a.iter()
                            .filter_map(|t| t.as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default();
                let data = match l.get("data").and_then(|v| v.as_str()) {
                    Some(s) => hex_to_bytes(s)?,
                    None => Vec::new(),
                };
                logs.push(TxLog {
                    address,
                    topics,
                    data,
                });
            }
        }
        let block_number = match res.get("blockNumber") {
            Some(v) if !v.is_null() => value_hex_u64(v).map_err(|e| {
                RpcError::new(format!("invalid receipt blockNumber: {}", e.message))
            })? as i64,
            _ => 0,
        };
        let gas_used = match res.get("gasUsed") {
            Some(v) if !v.is_null() => value_hex_u256(v)?,
            _ => U256::ZERO,
        };
        let gas_price = match res.get("effectiveGasPrice") {
            Some(v) if !v.is_null() => value_hex_u256_opt(Some(v))?,
            _ => value_hex_u256_opt(res.get("gasPrice"))?,
        };
        let status = match res.get("status") {
            Some(v) if !v.is_null() => match value_hex_u256(v) {
                Ok(u) => u.as_u64().map(|x| x as i64),
                Err(_) => None,
            },
            _ => None,
        };
        let receipt_hash = res
            .get("transactionHash")
            .and_then(|v| v.as_str())
            .unwrap_or(hash)
            .to_string();
        Ok(Some(TxReceipt {
            hash: receipt_hash,
            block_number,
            gas_used,
            gas_price,
            status,
            logs,
        }))
    }

    fn wait_for_transaction(
        &self,
        hash: &str,
        confirmations: u64,
        timeout_ms: f64,
    ) -> Result<TxReceipt, RpcError> {
        let deadline = if timeout_ms.is_finite() && timeout_ms >= 0.0 {
            Some(self.clock.now_ms() + timeout_ms)
        } else {
            None
        };
        let needed = if confirmations == 0 { 1 } else { confirmations } as i64;
        loop {
            if let Some(receipt) = self.get_transaction_receipt(hash)? {
                if needed <= 1 {
                    return Ok(receipt);
                }
                if let Ok(latest) = self.get_block_number() {
                    if latest as i64 >= receipt.block_number + needed - 1 {
                        return Ok(receipt);
                    }
                }
            }
            if let Some(d) = deadline {
                if self.clock.now_ms() >= d {
                    return Err(RpcError::timeout("timeout"));
                }
            }
            self.clock.sleep_ms(500.0);
        }
    }

    fn get_block_number(&self) -> Result<u64, RpcError> {
        value_hex_u64(&self.rpc_call("eth_blockNumber", json!([]))?)
    }
}

impl<T: RawHttpTransport> crate::traits::ChainRpc for HttpChainRpc<T> {
    fn erc20_balance_of(&self, token: &str, owner: &str) -> Result<Option<f64>, String> {
        let data = abi::encode_balance_of(owner)?;
        let bytes = ChainRpc::call(self, token, &data, None).map_err(|e| e.message)?;
        let v = abi::decode_single_u256(&bytes)?;
        let s = format_units(&v, 18);
        let n = s.parse::<f64>().map_err(|e| format!("invalid balance {s}: {e}"))?;
        Ok(Some(n))
    }

    fn native_balance(&self, owner: &str) -> Result<String, String> {
        let bal = ChainRpc::get_balance(self, owner).map_err(|e| e.message)?;
        Ok(format_ether(&bal))
    }
}

/// Production `PriceOracle`: PCS V2 Router `getAmountsOut(1e18, [WBNB, USDT])`.
pub struct RpcPriceOracle {
    rpc: Arc<dyn ChainRpc>,
    last: Mutex<Option<f64>>,
}

impl RpcPriceOracle {
    pub fn new(rpc: Arc<dyn ChainRpc>) -> Self {
        Self {
            rpc,
            last: Mutex::new(None),
        }
    }

    fn read_bnb_usd(&self) -> Option<f64> {
        let data = abi::encode_get_amounts_out(&U256::from_u64(1_000_000_000_000_000_000), &[
            WBNB.to_string(),
            USDT.to_string(),
        ])
        .ok()?;
        let bytes = self
            .rpc
            .call(PCS_V2_ROUTER, &data, None)
            .ok()?;
        let amounts = abi::decode_u256_array(&bytes).ok()?;
        let usdt = amounts.last()?;
        let s = format_units(usdt, 18);
        let n = s.parse::<f64>().ok()?;
        if n.is_finite() && n > 0.0 {
            Some(n)
        } else {
            None
        }
    }
}

impl PriceOracle for RpcPriceOracle {
    fn bnb_usd(&self) -> Option<f64> {
        match self.last.lock() {
            Ok(g) => *g,
            Err(p) => *p.into_inner(),
        }
    }

    fn refresh_bnb_usd_once(&self) -> Option<f64> {
        let rate = self.read_bnb_usd()?;
        match self.last.lock() {
            Ok(mut g) => *g = Some(rate),
            Err(p) => *p.into_inner() = Some(rate),
        }
        Some(rate)
    }
}

/// Explicit production placeholder: no secp256k1/ECDSA signing backend exists
/// in this offline workspace (no alloy/crypto dependency), so wallet creation
/// fails loud instead of fabricating signatures or transactions.
pub struct UnavailableSignerWalletFactory;

impl WalletFactory for UnavailableSignerWalletFactory {
    fn create(
        &self,
        _private_key: &str,
        _provider: Arc<dyn ChainRpc>,
    ) -> Result<Arc<dyn Wallet>, String> {
        Err(
            "SECP256K1_SIGNER_UNAVAILABLE: 生产签名器未实现（workspace 无 alloy/secp256k1 依赖，离线不可新增 crate）；拒绝伪造签名或发送真实交易"
                .to_string(),
        )
    }
}
