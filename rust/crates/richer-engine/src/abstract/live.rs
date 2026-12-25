//! Live execution layer (`_initializeLiveTrader`, per-platform trader map,
//! PCS V2 graduated routing, `_executeBuyLive`, `_executeSellLive`,
//! `_closeDustPosition`, `_liveRecordTrade` DIV-M5-LIVE-003, circuit
//! breakers/cooling, `_syncHoldings`, `_reconcileLiveCash`;
//! traders-live.md §4.8 / abstract-engine-mechanisms.md §7.3).
//!
//! Pure traits + in-memory helpers. No network / DB / wall clock / async
//! runtime here; production adapters (tokio/reqwest/alloy/crypto/fs/DB) are
//! wired at the CLI/web boundary.

pub mod adapters;

use indexmap::IndexMap;
use richer_core::decimal::{Decimal, DECIMAL20};
use richer_core::js::js_number_to_string;
use richer_core::jsnum;
use serde_json::{Map, Value};

use crate::config::to_js_number;
use crate::entities::{js_truthy, Trade};
use crate::js_format::js_to_fixed;
use crate::r#abstract::lifecycle::{AbstractEngine, EngineError, RoundLedgerEntry};
use crate::r#abstract::r#virtual::signal_cards_value;
use crate::r#abstract::signals::{CardTrade, EngineSignal, TradeOutcome};
use crate::traits::{
    BuyTokenOptions, BuyTokenResult, LogLevel, SellTokenOptions, SellTokenResult, Trader,
};

/// Redact a malformed-private-key input echoed by the ethers-parity error
/// text `invalid BytesLike value (argument="value", value="<input>", ...)`
/// at the CLI/engine boundary (QA N1-R).
///
/// The signer library (`traders::util::validate_private_key_hex`,
/// `SignerWallet`, `PureAddressCodec`, `parse_private_key_str`) keeps its
/// ethers v6.16.0 parity text verbatim (O-18); engine/CLI callers apply this
/// helper before surfacing or logging an error so a mistyped key cannot leak
/// to stderr/logs. Only the echoed `value="..."` payload of that specific
/// error is replaced with `[REDACTED]`; every other error message (length,
/// range, address, etc.) is returned unchanged. Idempotent.
pub fn redact_private_key_echo(msg: &str) -> String {
    const MARKER: &str = "invalid BytesLike value (argument=\"value\", value=\"";
    const END: &str = "\", code=INVALID_ARGUMENT, version=6.16.0)";
    let Some(idx) = msg.find(MARKER) else {
        return msg.to_string();
    };
    let value_start = idx + MARKER.len();
    let mut out = String::with_capacity(msg.len());
    out.push_str(&msg[..value_start]);
    out.push_str("[REDACTED]");
    let after = &msg[value_start..];
    // Ethers terminates the value with the exact END suffix. Use the last
    // occurrence so a malformed input that itself contains that text cannot
    // end redaction early and leak the remainder; if the suffix is absent,
    // redact through end of string.
    if let Some(end) = after.rfind(END) {
        out.push_str(&after[end..]);
    }
    out
}

/// LAT-6 native balance prefetch slot (`_nativeBalancePrefetch`).
#[derive(Debug, Clone, PartialEq)]
pub struct NativeBalancePrefetch {
    pub token_address: String,
    pub epoch: u64,
    pub started_at: f64,
    pub ok: bool,
    pub value: Option<String>,
}

// ───────────────────────────── pure DIV-M5-LIVE-003 helpers ─────────────────────────────

/// Sell-accounting precision clamp (relative diff ≤ 1e-9 → clamp to held).
/// Returns `(amount_to_book, clamped)`.
pub fn clamp_live_sell_qty(
    direction: &str,
    first_err: &str,
    amount: &Decimal,
    held: Option<&Decimal>,
) -> (Decimal, bool) {
    if direction == "sell" && first_err.contains("Insufficient token balance") {
        let held_dec = held.cloned().unwrap_or_else(|| Decimal::zero(DECIMAL20));
        let zero = Decimal::zero(DECIMAL20);
        if held_dec.gt(&zero) && amount.gt(&held_dec) {
            let rel = amount.minus(&held_dec).div(&held_dec);
            if rel.lte_f64(1e-9) {
                return (held_dec, true);
            }
        }
    }
    (amount.clone(), false)
}

pub fn clamp_live_sell_log(sell: &Decimal, held: &Decimal) -> String {
    format!(
        "卖出记账数量 {} 略超账面 {}（相对差≤1e-9），钳到账面持有量重试",
        sell, held
    )
}

pub fn live_first_failure_warn(first_err: &str) -> String {
    format!("记账失败（{first_err}），对账修正 cash 后重试")
}

pub fn live_reconcile_failure_log(err: &str) -> String {
    format!("对账失败（不影响链上成交事实）: {err}")
}

pub fn live_reconcile_failure_alert(direction: &str, token_address: &str, err: &str) -> (String, String) {
    (
        "⚠️ live 记账/对账失败（链上已成交）".to_string(),
        format!("{direction} {token_address} 链上已成交，对账失败: {err}"),
    )
}

pub fn live_second_failure_log(err: &str) -> String {
    format!("记账失败（链上已成交，持仓账目待 _syncHoldings 对账）: {err}")
}

pub fn live_second_failure_alert(direction: &str, token_address: &str, err: &str) -> (String, String) {
    (
        "⚠️ live 记账失败（链上已成交）".to_string(),
        format!("{direction} {token_address} 链上已成交，记账失败: {err}"),
    )
}

/// DIV-M5-LIVE-003 pure contract for `_liveRecordTrade`: never throws;
/// clamps sell overshoot within relative 1e-9; isolates `_reconcileLiveCash`
/// errors (log + alert) and still retries the portfolio execution.
///
/// Returns `Some(amount_booked)` when the booking (after optional clamp
/// retry) succeeded, `None` when the second attempt failed (trade row saving
/// is the caller's responsibility and must still proceed).
#[allow(clippy::too_many_arguments)]
pub fn live_record_trade(
    direction: &str,
    token_address: &str,
    token_amount: &Decimal,
    _price_usd: f64,
    position_amount: &mut dyn FnMut() -> Option<Decimal>,
    execute_trade: &mut dyn FnMut(&Decimal) -> Result<(), String>,
    reconcile_cash: &mut dyn FnMut() -> Result<(), String>,
    alert: &mut dyn FnMut(&str, &str) -> Result<(), String>,
    log: &mut dyn FnMut(LogLevel, &str),
) -> Option<Decimal> {
    let first_err = match execute_trade(token_amount) {
        Ok(()) => return Some(token_amount.clone()),
        Err(e) => e,
    };
    let held = if direction == "sell" && first_err.contains("Insufficient token balance") {
        position_amount()
    } else {
        None
    };
    let (amount, clamped) = clamp_live_sell_qty(direction, &first_err, token_amount, held.as_ref());
    if clamped {
        if let Some(h) = &held {
            log(LogLevel::Warn, &clamp_live_sell_log(token_amount, h));
        }
    }
    log(LogLevel::Warn, &live_first_failure_warn(&first_err));
    if let Err(reconcile_err) = reconcile_cash() {
        log(LogLevel::Error, &live_reconcile_failure_log(&reconcile_err));
        let (title, msg) = live_reconcile_failure_alert(direction, token_address, &reconcile_err);
        let _ = alert(&title, &msg);
    }
    match execute_trade(&amount) {
        Ok(()) => Some(amount),
        Err(second_err) => {
            log(LogLevel::Error, &live_second_failure_log(&second_err));
            let (title, msg) = live_second_failure_alert(direction, token_address, &second_err);
            let _ = alert(&title, &msg);
            None
        }
    }
}

// ───────────────────────────── small JS helpers ─────────────────────────────

fn dec_from_f64(x: f64) -> Decimal {
    Decimal::from_f64_with(DECIMAL20, x)
}

fn dec_from_str(s: &str) -> Result<Decimal, String> {
    Decimal::from_str_default(s).map_err(|e| e.message().to_string())
}

/// JS `parseFloat(v)` (`undefined`/`null`/empty → NaN).
fn parse_float_opt(v: Option<&str>) -> f64 {
    match v {
        None => f64::NAN,
        Some(s) => jsnum::parse_float(s),
    }
}

/// JS `String(n)` for f64.
fn num_str(x: f64) -> String {
    js_number_to_string(x)
}

/// JS JSON serialization of a number (NaN/±Inf → null; integral → integer).
fn num_json(x: f64) -> Value {
    if !x.is_finite() {
        return Value::Null;
    }
    if x == 0.0 {
        return Value::from(0);
    }
    if x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_992.0 {
        if x > 0.0 {
            return Value::from(x as u64);
        }
        return Value::from(x as i64);
    }
    serde_json::Number::from_f64(x)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

/// JS `String.prototype.slice(0, n)` (BMP-safe char slice).
fn js_slice(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// JS template interpolation of a JSON value (`undefined` → "undefined").
fn js_value_display(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::String(s) => s.clone(),
        other => crate::entities::js_to_string(other),
    }
}

fn opt_str_display(v: Option<&str>) -> String {
    match v {
        Some(s) => s.to_string(),
        None => "undefined".to_string(),
    }
}

fn to_exp4(x: f64) -> String {
    jsnum::to_exponential(x, Some(&jsnum::JsValue::Number(4.0)))
        .unwrap_or_else(|_| js_number_to_string(x))
}

fn json_number(x: f64) -> Value {
    num_json(x)
}

fn prop<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.as_object().and_then(|m| m.get(key))
}

fn value_string(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Null) | None => None,
        Some(other) => Some(crate::entities::js_to_string(other)),
    }
}

fn value_string_or_empty(v: Option<&Value>) -> String {
    value_string(v).unwrap_or_default()
}

fn truthy_string(v: Option<&Value>) -> Option<String> {
    match v {
        Some(x) if js_truthy(x) => Some(crate::entities::js_to_string(x)),
        _ => None,
    }
}

fn trade_exchange_hash(res_hash: Option<&str>, res_tx_hash: Option<&str>) -> Option<String> {
    match res_hash {
        Some(s) if !s.is_empty() => Some(s.to_string()),
        _ => match res_tx_hash {
            Some(s) if !s.is_empty() => Some(s.to_string()),
            _ => None,
        },
    }
}

fn trade_result_view(trade: &Trade) -> Value {
    let mut m = Map::new();
    m.insert("id".into(), Value::String(trade.id.clone()));
    m.insert("experimentId".into(), trade.experiment_id.clone());
    m.insert("signalId".into(), trade.signal_id.clone());
    m.insert("tokenAddress".into(), trade.token_address.clone());
    m.insert("tokenSymbol".into(), trade.token_symbol.clone());
    m.insert("tradeDirection".into(), trade.trade_direction.clone());
    m.insert("tradeStatus".into(), trade.trade_status.clone());
    m.insert("success".into(), trade.success.clone());
    m.insert("isVirtualTrade".into(), trade.is_virtual_trade.clone());
    m.insert("inputCurrency".into(), trade.input_currency.clone());
    m.insert("outputCurrency".into(), trade.output_currency.clone());
    m.insert("inputAmount".into(), trade.input_amount.clone());
    m.insert("outputAmount".into(), trade.output_amount.clone());
    m.insert("unitPrice".into(), trade.unit_price.clone());
    m.insert("txHash".into(), trade.tx_hash.clone());
    m.insert("gasUsed".into(), trade.gas_used.clone());
    m.insert("gasPrice".into(), trade.gas_price.clone());
    m.insert(
        "createdAt".into(),
        Value::String(crate::traits::iso_from_ms(trade.created_at_ms)),
    );
    m.insert(
        "executedAt".into(),
        trade
            .executed_at_ms
            .map(|ms| Value::String(crate::traits::iso_from_ms(ms)))
            .unwrap_or(Value::Null),
    );
    m.insert("metadata".into(), trade.metadata.clone());
    Value::Object(m)
}

/// `_liveTraderTypeFor(platform)` — gang not migrated; unknown platform fail-closed.
fn live_trader_type_for(platform: &str) -> Result<&'static str, EngineError> {
    match platform {
        "flap" => Ok("flap"),
        "fourmeme" => Ok("fourmeme"),
        other => Err(EngineError::new(format!(
            "live trader 平台映射失败: {other}（未知平台，拒绝跨协议盲发）"
        ))),
    }
}

/// Extract ANKR key from `wss://rpc.ankr.com/bsc/ws/<hex>[/]`.
fn extract_ankr_ws_key(ws_url: &str) -> Option<String> {
    let prefix = "wss://rpc.ankr.com/bsc/ws/";
    let rest = ws_url.strip_prefix(prefix)?;
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    if rest.is_empty() {
        return None;
    }
    if !rest.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()) {
        return None;
    }
    Some(rest.to_string())
}

fn has_own_key(v: &Value, key: &str) -> bool {
    v.as_object().map(|m| m.contains_key(key)).unwrap_or(false)
}

fn decimal_from_executor_number(v: &Value) -> Result<Decimal, String> {
    match v {
        Value::Number(n) => Ok(dec_from_f64(n.as_f64().unwrap_or(f64::NAN))),
        Value::String(s) => dec_from_str(s),
        Value::Bool(b) => Ok(dec_from_f64(if *b { 1.0 } else { 0.0 })),
        Value::Null => Ok(Decimal::zero(DECIMAL20)),
        other => dec_from_str(&crate::entities::js_to_string(other)),
    }
}

impl AbstractEngine {
    // ───────────────────────────── trader/wallet init ─────────────────────────────

    pub fn primary_live_platform(&self) -> Option<String> {
        if let Some(p) = &self.live_primary_platform {
            if self.live_traders.contains_key(p) {
                return Some(p.clone());
            }
        }
        self.live_traders.keys().next().cloned()
    }

    /// `_liveTraderTypeFor(platform)` public helper for adapters/tests.
    pub fn live_trader_type(platform: &str) -> Result<&'static str, EngineError> {
        live_trader_type_for(platform)
    }

    /// `_liveTraderFor(tokenAddress)` key resolution (fail-closed on dual platform
    /// unknown/mismatched platform).
    pub fn live_trader_key_for(&self, token_address: &str) -> Result<String, EngineError> {
        if self.live_traders.is_empty() {
            return Err(EngineError::new("live trader 未初始化"));
        }
        if self.live_traders.len() == 1 {
            if let Some(k) = self.live_traders.keys().next() {
                return Ok(k.clone());
            }
        }
        let platform = self.platform_for_token(token_address);
        if let Some(p) = platform.as_deref() {
            if self.live_traders.contains_key(p) {
                return Ok(p.to_string());
            }
        }
        Err(EngineError::new(format!(
            "live trader 分派失败: {} platform={}（token 池/FA 均无平台标记，拒绝跨协议盲发）",
            token_address,
            platform.as_deref().unwrap_or("null")
        )))
    }

    fn env_get(&self, key: &str) -> Option<String> {
        self.ports
            .env
            .as_ref()
            .and_then(|e| e.get_env(key))
            .filter(|s| !s.is_empty())
    }

    fn decrypt_secret(&self, ciphertext: &str, executor: bool) -> Result<String, String> {
        let decryptor = self.ports.wallet_decryptor.as_ref().ok_or_else(|| {
            if executor {
                "WalletDecryptor 未注入".to_string()
            } else {
                "WalletDecryptor 未注入".to_string()
            }
        })?;
        decryptor.decrypt(ciphertext)
    }

    /// `_initializeLiveTrader()` (traders-live §4.8.1; O-23 accepted parity).
    pub fn initialize_live_trader(&mut self) -> Result<(), EngineError> {
        let wallet_cfg = match prop(&self.experiment_config, "wallet") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => return Err(EngineError::new("live 实验缺少钱包配置 (config.wallet)")),
        };
        let wallet_obj = match wallet_cfg.as_object() {
            Some(m) => Value::Object(m.clone()),
            None => Value::Object(Map::new()),
        };
        let executor_id = truthy_string(prop(&wallet_obj, "executorId"));
        let raw_pk = truthy_string(prop(&wallet_obj, "privateKey"));
        if executor_id.is_some() && raw_pk.is_some() {
            return Err(EngineError::new(
                "config.wallet.executorId 与 privateKey 互斥（钱包双源只能选一）",
            ));
        }

        let private_key: String;
        if let Some(exec_id) = executor_id {
            let row = match self.ports.executor_repo.as_ref() {
                None => {
                    return Err(EngineError::new(format!(
                        "执行器加载失败: {exec_id} ExecutorRepo 未注入"
                    )))
                }
                Some(repo) => match repo.load(&exec_id) {
                    Ok(r) => r,
                    Err(crate::traits::RepoError::NotFound) => {
                        return Err(EngineError::new(format!(
                            "执行器加载失败: {exec_id} 不存在"
                        )))
                    }
                    Err(crate::traits::RepoError::Db(msg)) => {
                        return Err(EngineError::new(format!(
                            "执行器加载失败: {exec_id} {msg}"
                        )))
                    }
                },
            };
            let blockchain = match row.get("blockchain") {
                None => "undefined".to_string(),
                Some(v) => js_value_display(v),
            };
            if blockchain != "bsc" {
                return Err(EngineError::new(format!(
                    "执行器区块链不符: {blockchain}（BSC-only）"
                )));
            }
            self.wallet_address = Some(value_string_or_empty(row.get("address")));
            let name = value_string_or_empty(row.get("name"));
            self.wallet_source = Some(format!("executor:{name}"));
            let auth_token = value_string_or_empty(row.get("auth_token"));
            let pk = self.decrypt_secret(&auth_token, true).map_err(|e| {
                EngineError::new(format!("执行器私钥解密失败（auth_token 可能损坏）: {e}"))
            })?;
            private_key = pk;
            // O-23 accepted parity: executor reserve_native only applies when the
            // merged ws.live object has no own `reserveNative` key.
            let live_section_has_key = self
                .ws_merged
                .get("live")
                .map(|live| has_own_key(live, "reserveNative"))
                .unwrap_or(false);
            if !live_section_has_key {
                if let Some(rv) = row.get("reserve_native").filter(|v| !v.is_null()) {
                    let num = crate::config::to_js_number(rv);
                    if num.is_finite() && num >= 0.0 {
                        self.reserve_native = decimal_from_executor_number(rv).map_err(EngineError::new)?;
                    }
                }
            }
        } else {
            let addr = truthy_string(prop(&wallet_obj, "address"));
            let pk_truthy = truthy_string(prop(&wallet_obj, "privateKey"));
            if addr.is_none() || pk_truthy.is_none() {
                return Err(EngineError::new(
                    "live 实验缺少钱包配置 (config.wallet.address / config.wallet.privateKey 或 config.wallet.executorId)",
                ));
            }
            self.wallet_address = addr;
            self.wallet_source = Some("config".to_string());
            let ciphertext = value_string_or_empty(prop(&wallet_obj, "privateKey"));
            let pk = self
                .decrypt_secret(&ciphertext, false)
                .map_err(|e| EngineError::new(format!("钱包私钥解密失败: {e}")))?;
            private_key = pk;
        }

        // RPC resolution (B4): ANKR_HTTP_RPC_URL > ANKR_API_KEY > ANKR_WS_URL key.
        let ankr_http_rpc = self.env_get("ANKR_HTTP_RPC_URL").or_else(|| {
            self.env_get("ANKR_API_KEY")
                .map(|k| format!("https://rpc.ankr.com/bsc/{k}"))
        }).or_else(|| {
            self.env_get("ANKR_WS_URL")
                .and_then(|ws| extract_ankr_ws_key(&ws))
                .map(|k| format!("https://rpc.ankr.com/bsc/{k}"))
        });
        let engine_tag = "FourMemeWssTradingEngine";
        if ankr_http_rpc.is_some() {
            self.log_info(engine_tag, "发单 RPC: ANKR HTTP（与 WSS 同源账号）");
        } else {
            self.log_warn(
                engine_tag,
                "发单 RPC: 公共节点（未配置 ANKR_HTTP_RPC_URL/ANKR_API_KEY/ANKR_WS_URL，有限流风险）",
            );
        }
        let gas_msg = format!(
            "⛽ live 执行层 | gas 竞价={}×/最低 {} gwei/上限 {} gwei | 高税拒买阈值={} bps",
            num_str(self.ws.live_gas_bid_multiplier),
            num_str(self.ws.live_gas_bid_min_gwei),
            num_str(self.ws.live_max_gas_price_gwei),
            num_str(self.ws.live_max_tax_bps)
        );
        self.log_info(engine_tag, &gas_msg);

        // traderConfig forward (traders-live §4.8.1)
        let mut trader_cfg = Map::new();
        trader_cfg.insert("blockchain".into(), Value::String("bsc".into()));
        trader_cfg.insert("chain".into(), Value::String("bsc".into()));
        if let Some(rpc) = &ankr_http_rpc {
            trader_cfg.insert("network".into(), serde_json::json!({"rpcUrl": rpc}));
        }
        if let Some(live_sec) = self.ws_merged.get("live").and_then(|v| v.as_object()) {
            if let Some(gs) = live_sec.get("gasStrategy") {
                if js_truthy(gs) {
                    trader_cfg.insert("gasStrategy".into(), gs.clone());
                }
            }
        }
        trader_cfg.insert(
            "gasBidMultiplier".into(),
            json_number(self.ws.live_gas_bid_multiplier),
        );
        trader_cfg.insert(
            "gasBidMinGwei".into(),
            json_number(self.ws.live_gas_bid_min_gwei),
        );
        trader_cfg.insert("maxTaxBps".into(), json_number(self.ws.live_max_tax_bps));
        let trader_cfg_val = Value::Object(trader_cfg);

        // per-platform trader construction
        let platforms = self.platforms.clone();
        let mut created: Vec<(String, Box<dyn Trader>)> = Vec::new();
        for platform in &platforms {
            let kind = live_trader_type_for(platform)?;
            let factory = self.ports.live_trader_factory.as_mut().ok_or_else(|| {
                EngineError::new("live trader 工厂未注入（TraderFactory）")
            })?;
            let mut trader = factory
                .create_with_config(kind, ankr_http_rpc.as_deref(), &trader_cfg_val)
                .map_err(EngineError::new)?;
            trader.set_tx_wait_timeout_ms(self.ws.live_tx_wait_timeout_ms);
            trader
                .set_wallet(&private_key)
                .map_err(|e| EngineError::new(redact_private_key_echo(&e)))?;
            created.push((platform.clone(), trader));
        }
        if created.is_empty() {
            return Err(EngineError::new("live trader 初始化失败: 无平台"));
        }
        if created.len() > 1 {
            let (first, rest) = created.split_at_mut(1);
            let first_trader: &dyn Trader = &*first[0].1;
            for (_, trader) in rest.iter_mut() {
                trader
                    .share_signer_from(first_trader)
                    .map_err(EngineError::new)?;
            }
        }
        let primary_platform = created[0].0.clone();
        let primary_derived = created[0].1.wallet_address();
        let mut map: IndexMap<String, Box<dyn Trader>> = IndexMap::new();
        for (platform, trader) in created {
            map.insert(platform, trader);
        }
        self.live_traders = map;
        self.live_primary_platform = Some(primary_platform);

        let configured = self.wallet_address.clone().unwrap_or_default();
        let derived = primary_derived.clone();
        let mismatch = match &derived {
            Some(d) => d.to_lowercase() != configured.to_lowercase(),
            None => true,
        };
        if mismatch {
            let source = self.wallet_source.clone().unwrap_or_default();
            let suffix = if source.starts_with("executor") {
                "（执行器表数据损坏，检查 executors 行）"
            } else {
                "（检查 config.wallet）"
            };
            return Err(EngineError::new(format!(
                "钱包地址不一致: 私钥推导 {} ≠ 配置 {}{}",
                opt_str_display(derived.as_deref()),
                configured,
                suffix
            )));
        }

        // connectivity probe + BNB/USD anchor + nonce prefetch
        let native_balance = {
            let key = match self.primary_live_platform() {
                Some(k) => k,
                None => return Err(EngineError::new("live trader 未初始化")),
            };
            match self.live_traders.get_mut(&key) {
                Some(t) => t.get_native_balance().map_err(EngineError::new)?,
                None => return Err(EngineError::new("live trader 未初始化")),
            }
        };
        self.fetch_bnb_usd_once();
        self.prefetch_live_nonce();
        let ready_msg = format!(
            "✅ live 交易器就绪 | 钱包 {} 链上 {} BNB（reserve {}） BNB/USD≈{} 滑点 {}% gas≤{}gwei",
            configured,
            native_balance,
            self.reserve_native.value_of(),
            num_str(self.last_known_bnb_usd),
            num_str(self.ws.live_slippage_pct),
            num_str(self.ws.live_max_gas_price_gwei)
        );
        self.log_info(engine_tag, &ready_msg);
        Ok(())
    }

    /// `_ensurePcsTrader()` — lazy PCS V2 trader sharing wallet + nonce manager.
    pub fn ensure_pcs_trader(&mut self) -> Result<(), EngineError> {
        if self.pcs_trader.is_some() {
            return Ok(());
        }
        let primary_key = self
            .primary_live_platform()
            .ok_or_else(|| EngineError::new("PCS V2 trader 初始化失败: 主 trader 未初始化"))?;
        let (rpc_url, pk) = match self.live_traders.get(&primary_key) {
            Some(t) => (
                t.network_rpc_url(),
                t.wallet_private_key(),
            ),
            None => {
                return Err(EngineError::new(
                    "PCS V2 trader 初始化失败: 主 trader 未初始化",
                ))
            }
        };
        let pk = match pk {
            Some(p) => p,
            None => {
                return Err(EngineError::new(
                    "PCS V2 trader 初始化失败: 主 trader 缺少钱包私钥",
                ))
            }
        };
        let factory = self.ports.live_trader_factory.as_mut().ok_or_else(|| {
            EngineError::new("live trader 工厂未注入（TraderFactory）")
        })?;
        let mut pcs = factory
            .create("pancakeswap-v2", rpc_url.as_deref())
            .map_err(EngineError::new)?;
        pcs.set_wallet(&pk)
            .map_err(|e| EngineError::new(redact_private_key_echo(&e)))?;
        {
            let first = self
                .live_traders
                .get(&primary_key)
                .ok_or_else(|| EngineError::new("PCS V2 trader 初始化失败: 主 trader 未初始化"))?;
            pcs.share_signer_from(&**first)
                .map_err(EngineError::new)?;
        }
        let addr = pcs.wallet_address().unwrap_or_else(|| "undefined".to_string());
        self.pcs_trader = Some(pcs);
        self.log_info(
            "GraduatedPcs",
            &format!("PCS V2 trader 就绪（毕业票外盘卖）: {addr}"),
        );
        Ok(())
    }

    /// `_fetchBnbUsdOnce()` (PCS V2 Router getAmountsOut; injected PriceOracle).
    pub fn fetch_bnb_usd_once(&mut self) {
        let oracle = match self.ports.price_oracle.as_ref() {
            Some(o) => o,
            None => {
                let msg = format!(
                    "BNB/USD 直读失败（沿用缓存 {}）: PriceOracle 未注入",
                    num_str(self.last_known_bnb_usd)
                );
                self.log_warn("FourMemeWssTradingEngine", &msg);
                return;
            }
        };
        match oracle.refresh_bnb_usd_once() {
            Some(rate) => {
                if rate > 0.0 {
                    self.last_known_bnb_usd = rate;
                }
            }
            None => {
                let msg = format!(
                    "BNB/USD 直读失败（沿用缓存 {}）: 直读失败",
                    num_str(self.last_known_bnb_usd)
                );
                self.log_warn("FourMemeWssTradingEngine", &msg);
            }
        }
    }

    /// `_getOnChainTokenBalance(tokenAddress)` — chain balance as token units.
    pub fn get_on_chain_token_balance(&self, token_address: &str) -> Option<f64> {
        let rpc = match self.ports.chain_rpc.as_ref() {
            Some(r) => r,
            None => {
                self.log_warn(
                    "FourMemeWssTradingEngine",
                    &format!("链上余额查询失败 | {token_address} ChainRpc 未注入"),
                );
                return None;
            }
        };
        let wallet = match self.wallet_address.as_deref().filter(|s| !s.is_empty()) {
            Some(w) => w,
            None => {
                self.log_warn(
                    "FourMemeWssTradingEngine",
                    &format!("链上余额查询失败 | {token_address} 钱包地址缺失"),
                );
                return None;
            }
        };
        match rpc.erc20_balance_of(token_address, wallet) {
            Ok(v) => v,
            Err(e) => {
                self.log_warn(
                    "FourMemeWssTradingEngine",
                    &format!("链上余额查询失败 | {token_address} {e}"),
                );
                None
            }
        }
    }

    /// `_reconcileLiveCash()` — cash = max(0, native - reserve) × bnbUsd.
    pub fn reconcile_live_cash(&mut self) -> Result<(), String> {
        let rate = self.get_bnb_usd();
        if self
            .portfolio_manager
            .get_portfolio(&self.portfolio_id)
            .is_none()
            || !(rate > 0.0)
        {
            return Ok(());
        }
        let key = match self.primary_live_platform() {
            Some(k) => k,
            None => return Err("live trader 未初始化".to_string()),
        };
        let native_raw = match self.live_traders.get_mut(&key) {
            Some(t) => t.get_native_balance()?,
            None => return Err("live trader 未初始化".to_string()),
        };
        let native = dec_from_str(&native_raw)?;
        let minus = native.minus(&self.reserve_native);
        let zero = Decimal::zero(DECIMAL20);
        let avail = if minus.lt(&zero) { zero } else { minus };
        let usd = avail.times(&dec_from_f64(rate));
        if let Some(pf) = self.portfolio_manager.portfolios.get_mut(&self.portfolio_id) {
            pf.cash_balance = usd;
        }
        Ok(())
    }

    // ───────────────────────────── LAT-6 prefetch / LAT-8 nonce ─────────────────────────────

    pub fn start_native_balance_prefetch(&mut self, token_address: &str) {
        if !self.is_live() || self.live_traders.is_empty() {
            return;
        }
        let key = match self.primary_live_platform() {
            Some(k) => k,
            None => return,
        };
        let result = match self.live_traders.get_mut(&key) {
            Some(t) => t.get_native_balance(),
            None => Err("live trader 未初始化".to_string()),
        };
        let (ok, value) = match result {
            Ok(v) => (true, Some(v)),
            Err(_) => (false, None),
        };
        self.native_balance_prefetch = Some(NativeBalancePrefetch {
            token_address: token_address.to_string(),
            epoch: self.native_balance_epoch,
            started_at: self.now_ms(),
            ok,
            value,
        });
    }

    pub fn take_native_balance_prefetch(
        &mut self,
        token_address: &str,
    ) -> Option<NativeBalancePrefetch> {
        let pf = self.native_balance_prefetch.take()?;
        let fresh = self.now_ms() - pf.started_at <= 5000.0;
        if pf.token_address == token_address && pf.epoch == self.native_balance_epoch && fresh {
            Some(pf)
        } else {
            None
        }
    }

    // ───────────────────────────── DIV-M5-LIVE-003 engine booking ─────────────────────────────

    fn pm_live_execute_trade(
        &mut self,
        direction: &str,
        token_address: &str,
        amount: &Decimal,
        price_usd: f64,
    ) -> Result<(), String> {
        let price = dec_from_f64(price_usd);
        let clock: &dyn crate::traits::Clock = &*self.ports.clock;
        let ids: &dyn crate::traits::IdGenerator = &*self.ports.ids;
        self.portfolio_manager
            .execute_trade(
                &self.portfolio_id,
                token_address,
                direction,
                amount,
                &price,
                Some(0.0),
                clock,
                ids,
            )
            .map(|_| ())
    }

    /// `_liveRecordTrade` engine wiring (never returns Err; DIV-M5-LIVE-003).
    pub fn live_record_trade_engine(
        &mut self,
        direction: &str,
        token_address: &str,
        token_amount: &Decimal,
        price_usd: f64,
    ) -> Option<Decimal> {
        let first_err = match self.pm_live_execute_trade(direction, token_address, token_amount, price_usd) {
            Ok(()) => return Some(token_amount.clone()),
            Err(e) => e,
        };
        let held = if direction == "sell" && first_err.contains("Insufficient token balance") {
            self.portfolio_manager
                .get_portfolio(&self.portfolio_id)
                .and_then(|pf| pf.positions.get(&token_address.to_lowercase()))
                .map(|p| p.amount.clone())
        } else {
            None
        };
        let (amount, clamped) =
            clamp_live_sell_qty(direction, &first_err, token_amount, held.as_ref());
        if clamped {
            if let Some(h) = &held {
                self.log_warn(
                    "_liveRecordTrade",
                    &clamp_live_sell_log(token_amount, h),
                );
            }
        }
        self.log_warn("_liveRecordTrade", &live_first_failure_warn(&first_err));
        if let Err(reconcile_err) = self.reconcile_live_cash() {
            self.log_error("_liveRecordTrade", &live_reconcile_failure_log(&reconcile_err));
            let (title, msg) = live_reconcile_failure_alert(direction, token_address, &reconcile_err);
            self.notify_live_alert(&title, &msg);
        }
        match self.pm_live_execute_trade(direction, token_address, &amount, price_usd) {
            Ok(()) => Some(amount),
            Err(second_err) => {
                self.log_error("_liveRecordTrade", &live_second_failure_log(&second_err));
                let (title, msg) = live_second_failure_alert(direction, token_address, &second_err);
                self.notify_live_alert(&title, &msg);
                None
            }
        }
    }

    // ───────────────────────────── trade rows / alerts ─────────────────────────────

    /// `_liveSaveTradeRow` — never throws; returns trade id or None (LOST log).
    pub fn live_save_trade_row(
        &mut self,
        trade: &Trade,
        direction: &str,
        signal: &EngineSignal,
        tx_hash: Option<&str>,
    ) -> Option<String> {
        let row = match trade.to_database_format() {
            Ok(r) => r,
            Err(e) => {
                self.log_trade_row_lost(direction, signal, tx_hash, &e);
                return None;
            }
        };
        let repo = match self.ports.trade_repo.as_deref() {
            Some(r) => r,
            None => {
                self.log_trade_row_lost(direction, signal, tx_hash, "TradeRepo 未注入");
                return None;
            }
        };
        match repo.insert_trade(&row) {
            Ok(id) => Some(id),
            Err(e) => {
                self.log_trade_row_lost(direction, signal, tx_hash, &e.to_string());
                None
            }
        }
    }

    fn log_trade_row_lost(
        &mut self,
        direction: &str,
        signal: &EngineSignal,
        tx_hash: Option<&str>,
        err: &str,
    ) {
        let consequence = match direction {
            "buy" => "⚠需人工核对：买入行缺失=重启恢复看不到该仓位（_loadHoldingsLive 只重放 trades 行，不扫链上余额），请对照 txHash 补 trades 行",
            "dust" => "⚠需人工核对：粉尘清账行缺失=重启后该粉尘仓会复活并再走一次粉尘清理，请补 trades 行",
            _ => "⚠需人工核对：卖出行缺失=重启恢复会按账面仍持仓（对账见链上余额 0 跳过并告警）、盈亏统计缺此笔，请对照 txHash 补 trades 行",
        };
        let msg = format!(
            "📛 [LIVE_TRADE_ROW_LOST][{direction}] 链上已成交但 trade 行落库失败（交易按成功收口，不回滚不重发） | {} {} tx={} | 异常: {err} | {consequence}",
            signal.symbol,
            signal.token_address,
            tx_hash.unwrap_or("-")
        );
        self.log_error("_liveTradeRow", &msg);
    }

    // ───────────────────────────── buy failure circuit breaker ─────────────────────────────

    pub fn register_buy_failure(&mut self, signal: &EngineSignal, fail_reason: &str) {
        let addr = signal.token_address.clone();
        let streak = self.buy_fail_streak.get(&addr).copied().unwrap_or(0) + 1;
        let threshold = self.ws.buy_cb_failures;
        if (streak as f64) >= threshold {
            self.buy_fail_streak.shift_remove(&addr);
            self.buy_blocked_tokens.insert(addr.clone());
            let msg = format!(
                "🛑 买入熔断 | {} 连续买入失败 {streak} 次（阈值 {}），已拉黑至进程重启 | 最后失败: {}",
                signal.symbol,
                num_str(threshold),
                js_slice(fail_reason, 120)
            );
            self.log_error("_executeBuyLive", &msg);
            let alert_msg = format!(
                "{} 连续买入失败 {streak} 次（阈值 {}），已拉黑至进程重启。\ntoken: {addr}\n最后失败: {}",
                signal.symbol,
                num_str(threshold),
                js_slice(fail_reason, 200)
            );
            self.notify_live_alert("🛑 买入熔断", &alert_msg);
        } else {
            self.buy_fail_streak.insert(addr, streak);
        }
    }

    pub fn estimate_buy_token_out(amount_in_bnb: f64, signal_price_usd: f64, bnb_usd: f64) -> f64 {
        if !(signal_price_usd > 0.0) || !(bnb_usd > 0.0) {
            return 0.0;
        }
        dec_from_f64(amount_in_bnb)
            .times(&dec_from_f64(bnb_usd))
            .div(&dec_from_f64(signal_price_usd))
            .to_number()
    }

    // ───────────────────────────── _executeBuyLive ─────────────────────────────

    pub fn execute_buy_live(
        &mut self,
        signal: &EngineSignal,
        signal_id: Option<&str>,
        metadata: &Value,
    ) -> Result<TradeOutcome, String> {
        match self.execute_buy_live_inner(signal, signal_id, metadata) {
            Ok(o) => Ok(o),
            Err(error) => {
                self.log_error("_executeBuyLive", &format!("异常 | {error}"));
                self.register_buy_failure(signal, &error);
                let reason = if error.is_empty() {
                    "live 买入执行异常".to_string()
                } else {
                    error.clone()
                };
                Ok(TradeOutcome {
                    success: false,
                    reason: Some(reason),
                    error: Some(error),
                    ..TradeOutcome::default()
                })
            }
        }
    }

    fn execute_buy_live_inner(
        &mut self,
        signal: &EngineSignal,
        signal_id: Option<&str>,
        metadata: &Value,
    ) -> Result<TradeOutcome, String> {
        let addr = signal.token_address.clone();
        let amount_in_bnb = self.buy_amount_for_signal(signal);
        if !(amount_in_bnb > 0.0) {
            return Ok(TradeOutcome::fail("tradeAmount 未配置或为 0"));
        }
        let card_trade: Option<CardTrade> =
            if self.cards_enabled && signal.manual_amount_bnb.is_none() {
                let cards_n = match signal_cards_value(signal) {
                    Some(v) => to_js_number(v),
                    None => 1.0,
                } as i64;
                let before = self.token_cards.get(&addr).copied().unwrap_or(0);
                Some(CardTrade {
                    cards: cards_n,
                    before,
                    after: before + cards_n,
                })
            } else {
                None
            };
        // maxPositionTokens gates only new opens
        if self.ws.live_max_position_tokens > 0.0 && self.get_holding(&addr).is_none() {
            let held_count = self
                .get_all_holdings()
                .into_iter()
                .filter(|h| h.amount.to_number() > 0.0)
                .count();
            if held_count as f64 >= self.ws.live_max_position_tokens {
                return Ok(TradeOutcome::fail(format!(
                    "持仓数已达上限 {}（当前 {}），拒绝新开仓 | {}",
                    num_str(self.ws.live_max_position_tokens),
                    held_count,
                    signal.symbol
                )));
            }
        }

        // native balance check (LAT-6 prefetch first, else direct)
        let mut native_raw: Option<String> = None;
        if let Some(pf) = self.take_native_balance_prefetch(&addr) {
            if pf.ok {
                native_raw = pf.value;
            }
        }
        let raw = match native_raw {
            Some(v) => v,
            None => {
                // JS balance check always reads the primary `this._trader`
                // (platform-agnostic read; same wallet/provider for dual platform).
                let key = match self.primary_live_platform() {
                    Some(k) => k,
                    None => return Err("live trader 未初始化".to_string()),
                };
                match self.live_traders.get_mut(&key) {
                    Some(t) => t.get_native_balance()?,
                    None => return Err("live trader 未初始化".to_string()),
                }
            }
        };
        self.native_balance_epoch = self.native_balance_epoch.wrapping_add(1);
        let native_dec = dec_from_str(&raw)?;
        let need = dec_from_f64(amount_in_bnb).plus(&self.reserve_native);
        if native_dec.lt(&need) {
            return Ok(TradeOutcome::fail(format!(
                "链上余额不足: 实际 {}, 需要 {}+reserve {}",
                native_dec.value_of(),
                num_str(amount_in_bnb),
                self.reserve_native.value_of()
            )));
        }
        let amount_in_wei = crate::traders::uint::parse_ether(&num_str(amount_in_bnb))?;

        let bnb_usd = self.get_bnb_usd();
        let signal_price_usd = if signal.price.is_finite() && signal.price != 0.0 {
            signal.price
        } else {
            0.0
        };
        let expected_token_out: Option<f64> = if bnb_usd > 0.0 && signal_price_usd > 0.0 {
            Some(
                dec_from_f64(amount_in_bnb)
                    .times(&dec_from_f64(bnb_usd))
                    .div(&dec_from_f64(signal_price_usd))
                    .to_number(),
            )
        } else {
            None
        };
        let options = BuyTokenOptions {
            slippage_tolerance: self.ws.live_slippage_pct,
            max_gas_price: self.ws.live_max_gas_price_gwei,
            min_out_ratio: self.ws.live_min_out_ratio,
            expected_token_out,
        };
        self.log_info(
            "_executeBuyLive",
            &format!(
                "📡 live 买入 | {} {} BNB（滑点 {}% gas≤{}gwei）",
                signal.symbol,
                num_str(amount_in_bnb),
                num_str(self.ws.live_slippage_pct),
                num_str(self.ws.live_max_gas_price_gwei)
            ),
        );
        let key = self
            .live_trader_key_for(&addr)
            .map_err(|e| e.message().to_string())?;
        let buy_result: BuyTokenResult = match self.live_traders.get_mut(&key) {
            Some(t) => t.buy_token(&addr, &amount_in_wei.to_dec_string(), &options)?,
            None => return Err("live trader 未初始化".to_string()),
        };
        if !buy_result.success {
            let err_msg = buy_result.error.clone().unwrap_or_default();
            if !buy_result.preflight_reject {
                self.register_buy_failure(signal, &err_msg);
            } else {
                self.log_info(
                    "_executeBuyLive",
                    &format!(
                        "preflight 拒单（不计熔断）| {} | {}",
                        signal.symbol,
                        js_slice(&err_msg, 160)
                    ),
                );
            }
            let warn_reason = if err_msg.is_empty() {
                "live 买入交易失败".to_string()
            } else {
                err_msg.clone()
            };
            self.log_warn(
                "_executeBuyLive",
                &format!(
                    "❌ live 买入失败 | {} {} | {}",
                    signal.symbol,
                    addr,
                    js_slice(&warn_reason, 300)
                ),
            );
            return Ok(TradeOutcome::fail(warn_reason));
        }

        // actual fill quantity (receipt parse; fallback estimate by signal price)
        let mut actual_token_amount = parse_float_opt(buy_result.actual_amount_out.as_deref());
        if !actual_token_amount.is_finite() || actual_token_amount <= 0.0 {
            actual_token_amount = Self::estimate_buy_token_out(
                amount_in_bnb,
                signal_price_usd,
                bnb_usd,
            );
            self.log_warn(
                "_executeBuyLive",
                &format!(
                    "实际成交数量未知（receipt 解析失败），按信号价估算 {}",
                    num_str(actual_token_amount)
                ),
            );
        }
        if !(actual_token_amount > 0.0) {
            return Ok(TradeOutcome::fail(format!(
                "成交数量无效: {}",
                opt_str_display(buy_result.actual_amount_out.as_deref())
            )));
        }
        let actual_price_usd = if bnb_usd > 0.0 {
            dec_from_f64(amount_in_bnb)
                .times(&dec_from_f64(bnb_usd))
                .div(&dec_from_f64(actual_token_amount))
                .to_number()
        } else {
            signal_price_usd
        };
        let actual_price_bnb = dec_from_f64(amount_in_bnb)
            .div(&dec_from_f64(actual_token_amount))
            .to_number();

        let amount_dec = dec_from_f64(actual_token_amount);
        let _ = self.live_record_trade_engine("buy", &addr, &amount_dec, actual_price_usd);

        let tx_hash = trade_exchange_hash(
            buy_result.tx_hash.as_deref(),
            None,
        );
        let pt_quota = self.point_type_card_quota(signal);
        let mut trade_meta = match metadata.as_object() {
            Some(m) => m.clone(),
            None => Map::new(),
        };
        let pt_type = signal
            .metadata
            .get("pointType")
            .and_then(|p| p.get("type"))
            .and_then(|t| t.as_str())
            .map(|s| s.to_string());
        if let Some(t) = &pt_type {
            trade_meta.insert("pointType".into(), Value::String(t.clone()));
        }
        if pt_quota.configured {
            let mut q = Map::new();
            q.insert(
                "type".into(),
                pt_quota
                    .ty
                    .clone()
                    .map(Value::String)
                    .unwrap_or(Value::Null),
            );
            q.insert("ratio".into(), json_number(pt_quota.ratio));
            let leg_cards = match signal_cards_value(signal) {
                Some(v) => v.clone(),
                None => Value::from(1),
            };
            q.insert("legCards".into(), leg_cards);
            trade_meta.insert("pointTypeCardQuota".into(), Value::Object(q));
        }
        trade_meta.insert(
            "txHash".into(),
            tx_hash
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        trade_meta.insert("bnbUsd".into(), json_number(bnb_usd));
        trade_meta.insert("amountInBnb".into(), Value::String(num_str(amount_in_bnb)));
        if let Some(ct) = &card_trade {
            trade_meta.insert("cardTrade".into(), ct.to_value());
        }
        trade_meta.insert(
            "protocol".into(),
            Value::String(
                buy_result
                    .protocol
                    .clone()
                    .unwrap_or_else(|| "FourMeme TokenManager2".to_string()),
            ),
        );
        trade_meta.insert(
            "method".into(),
            Value::String(
                buy_result
                    .method
                    .clone()
                    .unwrap_or_else(|| "buyTokenAMAP".to_string()),
            ),
        );

        let mut data = Map::new();
        data.insert("experimentId".into(), Value::String(self.experiment_id.clone()));
        data.insert(
            "signalId".into(),
            signal_id
                .map(|s| Value::String(s.to_string()))
                .unwrap_or(Value::Null),
        );
        data.insert("tokenAddress".into(), Value::String(addr.clone()));
        data.insert("tokenSymbol".into(), Value::String(signal.symbol.clone()));
        data.insert("tradeDirection".into(), Value::String("buy".into()));
        data.insert("tradeStatus".into(), Value::String("success".into()));
        data.insert("success".into(), Value::Bool(true));
        data.insert("isVirtualTrade".into(), Value::Bool(false));
        data.insert("inputCurrency".into(), Value::String("BNB".into()));
        data.insert("outputCurrency".into(), Value::String(signal.symbol.clone()));
        data.insert("inputAmount".into(), Value::String(num_str(amount_in_bnb)));
        data.insert(
            "outputAmount".into(),
            Value::String(num_str(actual_token_amount)),
        );
        data.insert("unitPrice".into(), Value::String(num_str(actual_price_usd)));
        data.insert(
            "txHash".into(),
            tx_hash
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        data.insert(
            "gasUsed".into(),
            buy_result
                .gas_used
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        data.insert(
            "gasPrice".into(),
            buy_result
                .gas_price
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        data.insert("executedAt".into(), Value::String(self.now_iso()));
        data.insert("metadata".into(), Value::Object(trade_meta));
        let trade = Trade::from_js(
            &Value::Object(data),
            &*self.ports.ids,
            &*self.ports.clock,
        );
        self.await_signal_row_ready_for_trade(signal, signal_id);
        let trade_id = self.live_save_trade_row(&trade, "buy", signal, tx_hash.as_deref());
        let tx_display = match &trade.tx_hash {
            Value::Null => "null".to_string(),
            other => js_value_display(other),
        };
        self.log_info(
            "_executeBuyLive",
            &format!(
                "✅ live 买入成交 | {} tx={} 得 {} @ {} USD",
                signal.symbol,
                tx_display,
                num_str(actual_token_amount),
                to_exp4(actual_price_usd)
            ),
        );
        if let Some(ct) = &card_trade {
            self.token_cards.insert(addr.clone(), ct.after);
        }
        let now = self.now_ms();
        let buy_usd = if bnb_usd > 0.0 {
            dec_from_f64(amount_in_bnb)
                .times(&dec_from_f64(bnb_usd))
                .to_number()
        } else {
            amount_in_bnb
        };
        self.round_ledger.insert(
            addr.clone(),
            RoundLedgerEntry {
                buy_usd,
                sell_usd_gross: 0.0,
                buy_time: now,
                leg_count: 0,
            },
        );
        self.buy_fail_streak.shift_remove(&addr);
        Ok(TradeOutcome {
            success: true,
            trade_id,
            tx_hash: tx_hash.clone(),
            trade: Some(trade_result_view(&trade)),
            price_usd: Some(actual_price_usd),
            price_bnb: Some(actual_price_bnb),
            ..TradeOutcome::default()
        })
    }

    // ───────────────────────────── _executeSellLive ─────────────────────────────

    #[allow(clippy::too_many_arguments)]
    pub fn execute_sell_live(
        &mut self,
        signal: &EngineSignal,
        signal_id: Option<&str>,
        metadata: &Value,
        holding: &crate::ledger::Position,
        sell_pct: f64,
        trader_override: Option<&mut dyn Trader>,
    ) -> Result<TradeOutcome, String> {
        let addr = signal.token_address.clone();
        let holding_dec = holding.amount.clone();
        let amount_to_sell = holding_dec
            .times(&dec_from_f64(sell_pct))
            .to_number();
        let mut qty_sold = amount_to_sell;
        let on_chain_qty = self.get_on_chain_token_balance(&addr);
        let grad_info = self.live_graduated_info(&addr);
        if let Some(oc) = on_chain_qty {
            if oc < amount_to_sell {
                if oc <= 0.0 {
                    return Ok(TradeOutcome {
                        success: false,
                        reason: Some(format!(
                            "链上余额为 0（可能已外部处置），账面 {}",
                            num_str(amount_to_sell)
                        )),
                        external_disposal: true,
                        ..TradeOutcome::default()
                    });
                }
                self.log_warn(
                    "_executeSellLive",
                    &format!(
                        "账面 {} > 链上 {}，按链上数量卖出 | {}",
                        num_str(amount_to_sell),
                        num_str(oc),
                        signal.symbol
                    ),
                );
                qty_sold = oc;
            }
        }
        let fixed18 = jsnum::to_fixed(
            qty_sold,
            Some(&jsnum::JsValue::Number(18.0)),
        )
        .map_err(|e| e.message().to_string())?;
        let amount_out_wei = crate::traders::uint::parse_units(&fixed18, 18)?;

        let bnb_usd_sell = self.get_bnb_usd();
        let signal_price_sell = if signal.price.is_finite() && signal.price != 0.0 {
            signal.price
        } else {
            0.0
        };
        let expected_native_out: Option<f64> =
            if bnb_usd_sell > 0.0 && signal_price_sell > 0.0 {
                Some(
                    dec_from_f64(qty_sold)
                        .times(&dec_from_f64(signal_price_sell))
                        .div(&dec_from_f64(bnb_usd_sell))
                        .to_number(),
                )
            } else {
                None
            };

        // dust close gate (strict `<`; anchor missing fail-open; 0 disables)
        if self.ws.dust_close_value_bnb > 0.0 {
            if let Some(en) = expected_native_out {
                if en < self.ws.dust_close_value_bnb {
                    return self.close_dust_position(signal, signal_id, metadata, holding, en);
                }
            }
        }

        // graduated PCS routing (JS: pcsRoute = trader && trader === this._pcsTrader)
        let mut pcs_route = trader_override
            .as_deref()
            .map(|t| t.is_pcs_trader())
            .unwrap_or(false);
        let mut auto_pcs = false;
        if trader_override.is_none() && grad_info.graduated {
            self.ensure_pcs_trader()
                .map_err(|e| e.message().to_string())?;
            self.log_info(
                "_executeSellLive",
                &format!(
                    "毕业票自动卖路由 PCS V2 外盘 | {} {}",
                    signal.symbol, addr
                ),
            );
            pcs_route = true;
            auto_pcs = true;
        }
        let options = if pcs_route {
            SellTokenOptions::Pcs {
                slippage: (self.ws.live_slippage_pct / 100.0).max(0.001).min(0.5),
                quote_address: grad_info.quote_token.clone(),
                quote_token: grad_info.quote_token.clone(),
            }
        } else {
            SellTokenOptions::Platform {
                slippage_tolerance: self.ws.live_slippage_pct,
                max_gas_price: self.ws.live_max_gas_price_gwei,
                min_out_ratio: self.ws.live_min_out_ratio,
                expected_native_out,
            }
        };
        self.log_info(
            "_executeSellLive",
            &format!(
                "📡 live 卖出 | {} {}（滑点 {}%{}）",
                signal.symbol,
                num_str(qty_sold),
                num_str(self.ws.live_slippage_pct),
                if pcs_route { "，PCS 外盘" } else { "" }
            ),
        );

        let sell_res: Result<SellTokenResult, String> = if let Some(t) = trader_override {
            t.sell_token(&addr, &amount_out_wei.to_dec_string(), &options)
        } else if auto_pcs {
            match self.pcs_trader.as_mut() {
                Some(t) => t.sell_token(&addr, &amount_out_wei.to_dec_string(), &options),
                None => Err("PCS V2 trader 未就绪".to_string()),
            }
        } else {
            match self.live_trader_key_for(&addr) {
                Ok(key) => match self.live_traders.get_mut(&key) {
                    Some(t) => t.sell_token(&addr, &amount_out_wei.to_dec_string(), &options),
                    None => Err("live trader 未初始化".to_string()),
                },
                Err(e) => Err(e.message().to_string()),
            }
        };
        let sell_result = match sell_res {
            Ok(r) => r,
            Err(err) => {
                self.log_error(
                    "_executeSellLive",
                    &format!("trader.sellToken 抛异常 | {} {}", signal.symbol, err),
                );
                return Ok(TradeOutcome::fail(if err.is_empty() {
                    "live 卖出异常".to_string()
                } else {
                    err
                }));
            }
        };
        if !sell_result.success {
            return Ok(TradeOutcome::fail(
                sell_result
                    .error
                    .clone()
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "live 卖出交易失败".to_string()),
            ));
        }

        let bnb_usd = self.get_bnb_usd();
        let mut bnb_received = parse_float_opt(sell_result.actual_received.as_deref());
        if !bnb_received.is_finite() || bnb_received <= 0.0 {
            bnb_received = if signal_price_sell > 0.0 && bnb_usd > 0.0 {
                dec_from_f64(qty_sold)
                    .times(&dec_from_f64(signal_price_sell))
                    .div(&dec_from_f64(bnb_usd))
                    .to_number()
            } else {
                0.0
            };
            self.log_warn(
                "_executeSellLive",
                &format!("实收 BNB 解析失败，按信号价估算 {}", num_str(bnb_received)),
            );
        }
        let actual_price_usd =
            if qty_sold > 0.0 && bnb_received > 0.0 && bnb_usd > 0.0 {
                dec_from_f64(bnb_received)
                    .times(&dec_from_f64(bnb_usd))
                    .div(&dec_from_f64(qty_sold))
                    .to_number()
            } else {
                signal_price_sell
            };

        // ledgerQty: full close uses exact Decimal holding amount (prevents ghost dust)
        let ledger_qty = if sell_pct >= 1.0 {
            holding_dec.clone()
        } else {
            dec_from_f64(qty_sold)
        };
        let _ = self.live_record_trade_engine("sell", &addr, &ledger_qty, actual_price_usd);

        let tx_hash = trade_exchange_hash(
            sell_result.tx_hash.as_deref(),
            sell_result.tx_hash.as_deref(),
        );
        let mut trade_meta = match metadata.as_object() {
            Some(m) => m.clone(),
            None => Map::new(),
        };
        trade_meta.insert(
            "txHash".into(),
            tx_hash
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        trade_meta.insert("bnbUsd".into(), json_number(bnb_usd));
        trade_meta.insert(
            "bnbReceived".into(),
            Value::String(num_str(bnb_received)),
        );
        trade_meta.insert("sellPercentage".into(), json_number(sell_pct));
        if let Some(ct) = &signal.card_trade {
            trade_meta.insert("cardTrade".into(), ct.to_value());
        }
        trade_meta.insert(
            "protocol".into(),
            Value::String(
                sell_result
                    .protocol
                    .clone()
                    .unwrap_or_else(|| "FourMeme TokenManager2".to_string()),
            ),
        );
        trade_meta.insert(
            "method".into(),
            Value::String(
                sell_result
                    .method
                    .clone()
                    .unwrap_or_else(|| "sellToken".to_string()),
            ),
        );
        let mut data = Map::new();
        data.insert("experimentId".into(), Value::String(self.experiment_id.clone()));
        data.insert(
            "signalId".into(),
            signal_id
                .map(|s| Value::String(s.to_string()))
                .unwrap_or(Value::Null),
        );
        data.insert("tokenAddress".into(), Value::String(addr.clone()));
        data.insert("tokenSymbol".into(), Value::String(signal.symbol.clone()));
        data.insert("tradeDirection".into(), Value::String("sell".into()));
        data.insert("tradeStatus".into(), Value::String("success".into()));
        data.insert("success".into(), Value::Bool(true));
        data.insert("isVirtualTrade".into(), Value::Bool(false));
        data.insert("inputCurrency".into(), Value::String(signal.symbol.clone()));
        data.insert("outputCurrency".into(), Value::String("BNB".into()));
        data.insert("inputAmount".into(), Value::String(num_str(qty_sold)));
        data.insert("outputAmount".into(), Value::String(num_str(bnb_received)));
        data.insert("unitPrice".into(), Value::String(num_str(actual_price_usd)));
        data.insert(
            "txHash".into(),
            tx_hash
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        data.insert(
            "gasUsed".into(),
            sell_result
                .gas_used
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        data.insert(
            "gasPrice".into(),
            sell_result
                .gas_price
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        data.insert("executedAt".into(), Value::String(self.now_iso()));
        data.insert("metadata".into(), Value::Object(trade_meta));
        let trade = Trade::from_js(
            &Value::Object(data),
            &*self.ports.ids,
            &*self.ports.clock,
        );
        self.await_signal_row_ready_for_trade(signal, signal_id);
        let trade_id = self.live_save_trade_row(&trade, "sell", signal, tx_hash.as_deref());
        let tx_display = match &trade.tx_hash {
            Value::Null => "null".to_string(),
            other => js_value_display(other),
        };
        self.log_info(
            "_executeSellLive",
            &format!(
                "✅ live 卖出成交 | {} {}%腿 tx={} 得 {} BNB @ {} USD",
                signal.symbol,
                js_to_fixed(sell_pct * 100.0, 0),
                tx_display,
                num_str(bnb_received),
                to_exp4(actual_price_usd)
            ),
        );
        Ok(TradeOutcome {
            success: true,
            trade_id,
            tx_hash: tx_hash.clone(),
            trade: Some(trade_result_view(&trade)),
            price_usd: Some(actual_price_usd),
            price_bnb: None,
            qty_sold: Some(qty_sold),
            bnb_received: Some(bnb_received),
            dust_close: false,
            external_disposal: false,
            graduated_manual: false,
            reason: None,
            message: None,
            error: None,
        })
    }

    /// `_closeDustPosition` — dust residual close without on-chain sell.
    pub fn close_dust_position(
        &mut self,
        signal: &EngineSignal,
        signal_id: Option<&str>,
        metadata: &Value,
        holding: &crate::ledger::Position,
        expected_native_out: f64,
    ) -> Result<TradeOutcome, String> {
        let addr = signal.token_address.clone();
        let ledger_qty = holding.amount.clone();
        let signal_price = if signal.price.is_finite() && signal.price != 0.0 {
            signal.price
        } else {
            0.0
        };
        let _ = self.live_record_trade_engine("sell", &addr, &ledger_qty, signal_price);

        let expected_str = num_str(expected_native_out);
        let dust_line = num_str(self.ws.dust_close_value_bnb);
        let mut trade_meta = match metadata.as_object() {
            Some(m) => m.clone(),
            None => Map::new(),
        };
        trade_meta.insert("dustClose".into(), Value::Bool(true));
        trade_meta.insert(
            "expectedNativeOut".into(),
            Value::String(expected_str.clone()),
        );
        trade_meta.insert(
            "reason".into(),
            Value::String(format!(
                "粉尘残仓清理：预期卖出所得 {} BNB < 清理价值线 {} BNB（不值 gas，就地清账）",
                expected_str, dust_line
            )),
        );
        let mut data = Map::new();
        data.insert("experimentId".into(), Value::String(self.experiment_id.clone()));
        data.insert(
            "signalId".into(),
            signal_id
                .map(|s| Value::String(s.to_string()))
                .unwrap_or(Value::Null),
        );
        data.insert("tokenAddress".into(), Value::String(addr.clone()));
        data.insert("tokenSymbol".into(), Value::String(signal.symbol.clone()));
        data.insert("tradeDirection".into(), Value::String("sell".into()));
        data.insert("tradeStatus".into(), Value::String("success".into()));
        data.insert("success".into(), Value::Bool(true));
        data.insert("isVirtualTrade".into(), Value::Bool(false));
        data.insert("inputCurrency".into(), Value::String(signal.symbol.clone()));
        data.insert("outputCurrency".into(), Value::String("BNB".into()));
        data.insert("inputAmount".into(), Value::String(ledger_qty.value_of()));
        data.insert("outputAmount".into(), Value::String("0".into()));
        data.insert("unitPrice".into(), Value::String(num_str(signal_price)));
        data.insert("txHash".into(), Value::Null);
        data.insert("executedAt".into(), Value::String(self.now_iso()));
        data.insert("metadata".into(), Value::Object(trade_meta));
        let trade = Trade::from_js(
            &Value::Object(data),
            &*self.ports.ids,
            &*self.ports.clock,
        );
        self.await_signal_row_ready_for_trade(signal, signal_id);
        let trade_id = self.live_save_trade_row(&trade, "dust", signal, None);
        self.log_warn(
            "_executeSellLive",
            &format!(
                "🧹 粉尘残仓清理 | {} 账面 {} 预期所得 {} BNB < {}，不发链上卖单直接清仓 | {}",
                signal.symbol,
                ledger_qty.value_of(),
                expected_str,
                dust_line,
                addr
            ),
        );
        let alert_msg = format!(
            "{} 残仓账面 {}，预期卖出所得 {} BNB 低于清理价值线（不值 gas）。已就地清账删仓，链上卖单未发。token: {}",
            signal.symbol,
            ledger_qty.value_of(),
            expected_str,
            addr
        );
        self.notify_live_alert("🧹 粉尘残仓清理", &alert_msg);
        Ok(TradeOutcome {
            success: true,
            trade_id,
            tx_hash: None,
            trade: Some(trade_result_view(&trade)),
            price_usd: Some(signal_price),
            price_bnb: None,
            qty_sold: Some(ledger_qty.to_number()),
            bnb_received: Some(0.0),
            dust_close: true,
            external_disposal: false,
            graduated_manual: false,
            reason: None,
            message: None,
            error: None,
        })
    }

    // ───────────────────────────── _syncHoldings ─────────────────────────────

    pub fn sync_holdings(&mut self) {
        if !self.is_live() || self.live_traders.is_empty() {
            return;
        }
        let positions: Vec<(String, crate::ledger::Position)> = match self
            .portfolio_manager
            .get_portfolio(&self.portfolio_id)
        {
            Some(pf) => pf
                .positions
                .iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect(),
            None => return,
        };
        for (token_address, position) in positions {
            let amount_num = position.amount.to_number();
            if !(amount_num > 0.0) {
                continue;
            }
            let on_chain_qty = self.get_on_chain_token_balance(&token_address);
            let on_chain = match on_chain_qty {
                Some(q) => q,
                None => continue,
            };
            if on_chain <= 0.0 {
                self.log_warn(
                    "SyncHoldings",
                    &format!(
                        "⚠️ 链上余额为 0（可能已外部处置），账面 {}——卖出触发将失败 | {}",
                        position.amount.value_of(),
                        token_address
                    ),
                );
            } else if (on_chain - amount_num).abs() / amount_num > 0.01 {
                self.log_warn(
                    "SyncHoldings",
                    &format!(
                        "⚠️ 持仓偏差>1%：链上 {} vs 账面 {} | {}",
                        num_str(on_chain),
                        position.amount.value_of(),
                        token_address
                    ),
                );
            }
        }
        let rate = self.get_bnb_usd();
        if rate > 0.0 {
            let key = match self.primary_live_platform() {
                Some(k) => k,
                None => return,
            };
            let native_raw = match self.live_traders.get_mut(&key) {
                Some(t) => match t.get_native_balance() {
                    Ok(v) => v,
                    Err(e) => {
                        self.log_error("SyncHoldings", &format!("对账失败: {e}"));
                        return;
                    }
                },
                None => return,
            };
            let native = match dec_from_str(&native_raw) {
                Ok(d) => d,
                Err(e) => {
                    self.log_error("SyncHoldings", &format!("对账失败: {e}"));
                    return;
                }
            };
            let usd = native.times(&dec_from_f64(rate));
            let (cash_str, count) = match self.portfolio_manager.get_portfolio(&self.portfolio_id) {
                Some(pf) => (pf.cash_balance.to_fixed(2), pf.positions.len()),
                None => return,
            };
            self.log_info(
                "SyncHoldings",
                &format!(
                    "对账 | 链上 {} BNB ≈ {} USD vs cash {}（持仓 {} 个）",
                    native.to_fixed(4),
                    usd.to_fixed(2),
                    cash_str,
                    count
                ),
            );
        }
    }

    // ───────────────────────────── PCS helper / signal quota ─────────────────────────────



}
