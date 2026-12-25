//! External dependency injection seams for M5 live execution (traders-live §2.2).
//!
//! Production adapters live under [`prod`] (safe curl transport, PostgREST
//! repositories, JSON-RPC `ChainRpc`, trader factory, gate services, system
//! clock/env/fs/lock/Telegram); everything here remains trait-injected and
//! zero-network in tests.

pub mod prod;

use std::sync::{Arc, Mutex};

use serde_json::Value;

use crate::traders::uint::{format_units, parse_units, U256};
use crate::traits::iso_from_ms;

// ───────────────────────────── RPC errors / chain data ─────────────────────────────

/// Transport/RPC error envelope preserving the JS shapes needed by
/// `_errorRawTx`, `_isNonceError`, `_isAlreadyKnownError`, `_revertDataCandidates`
/// and timeout classification.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct RpcError {
    pub message: String,
    pub code: Option<String>,
    /// `error.data` (string)
    pub data: Option<String>,
    /// `error.error?.data` (string)
    pub inner_error_data: Option<String>,
    /// `error.info?.error?.data` (string)
    pub info_error_data: Option<String>,
    /// `error.revert?.data` or `error.revert` string
    pub revert_data: Option<String>,
    /// `error.info.payload.params[0]` string (raw signed tx)
    pub info_payload_params0: Option<String>,
    /// `error.transaction` string (raw or serialized)
    pub transaction: Option<String>,
    /// `error.transaction.serialized` string
    pub transaction_serialized: Option<String>,
    pub is_timeout: bool,
}

impl RpcError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            ..Default::default()
        }
    }
    pub fn timeout(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: Some("TIMEOUT".to_string()),
            is_timeout: true,
            ..Default::default()
        }
    }
    pub fn revert(message: impl Into<String>, data: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: Some("CALL_EXCEPTION".to_string()),
            revert_data: Some(data.into()),
            ..Default::default()
        }
    }
    pub fn is_timeout_err(&self) -> bool {
        self.is_timeout
            || self.code.as_deref() == Some("TIMEOUT")
            || self.message.to_lowercase().contains("timeout")
    }
    /// `_errorRawTx` order: info.payload.params[0] → transaction → transaction.serialized.
    pub fn raw_tx_candidate(&self) -> Option<String> {
        for cand in [
            self.info_payload_params0.as_deref(),
            self.transaction.as_deref(),
            self.transaction_serialized.as_deref(),
        ] {
            if let Some(s) = cand {
                if s.starts_with("0x") {
                    return Some(s.to_string());
                }
            }
        }
        None
    }
    /// `_revertDataCandidates` order (error.data, error.error?.data,
    /// error.info?.error?.data, error.revert?.data | error.revert string,
    /// error.message).
    pub fn revert_data_candidates(&self) -> Vec<String> {
        let mut out = Vec::new();
        if let Some(s) = &self.data {
            out.push(s.clone());
        }
        if let Some(s) = &self.inner_error_data {
            out.push(s.clone());
        }
        if let Some(s) = &self.info_error_data {
            out.push(s.clone());
        }
        if let Some(s) = &self.revert_data {
            out.push(s.clone());
        }
        if !self.message.is_empty() {
            out.push(self.message.clone());
        }
        out
    }
    pub fn is_native_to_quote_swap_not_supported(&self) -> bool {
        // `0x6a855977` = `NativeToQuoteSwapNotSupported()` selector
        self.revert_data_candidates()
            .iter()
            .any(|d| d.to_lowercase().contains("0x6a855977"))
    }
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for RpcError {}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct FeeData {
    pub gas_price: Option<U256>,
    pub max_fee_per_gas: Option<U256>,
    pub max_priority_fee_per_gas: Option<U256>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct TxRequest {
    pub from: Option<String>,
    pub to: Option<String>,
    pub data: Vec<u8>,
    pub value: U256,
    pub gas_limit: Option<U256>,
    pub gas_price: Option<U256>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct TxLog {
    pub address: String,
    pub topics: Vec<String>,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct TxReceipt {
    pub hash: String,
    pub block_number: i64,
    pub gas_used: U256,
    pub gas_price: Option<U256>,
    /// `receipt.status` (1 success, 0 revert). `None` is treated as not-1.
    pub status: Option<i64>,
    pub logs: Vec<TxLog>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct TxResponse {
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct LegacyTx {
    pub chain_id: u64,
    pub nonce: u64,
    pub gas_price: U256,
    pub gas_limit: U256,
    pub to: String,
    pub value: U256,
    pub data: Vec<u8>,
}

/// Minimal live chain RPC surface (traders-live §2.2).
pub trait ChainRpc: Send + Sync {
    fn get_chain_id(&self) -> Result<U256, RpcError>;
    fn get_balance(&self, addr: &str) -> Result<U256, RpcError>;
    /// Hex bytes; empty bytecode is `"0x"`.
    fn get_code(&self, addr: &str) -> Result<String, RpcError>;
    fn call(&self, to: &str, data: &[u8], block_tag: Option<&str>) -> Result<Vec<u8>, RpcError>;
    fn get_fee_data(&self) -> Result<FeeData, RpcError>;
    fn estimate_gas(&self, tx: &TxRequest) -> Result<U256, RpcError>;
    fn get_transaction_count(&self, addr: &str, block_tag: &str) -> Result<u64, RpcError>;
    fn broadcast_raw_transaction(&self, raw: &[u8]) -> Result<TxResponse, RpcError>;
    fn get_transaction(&self, hash: &str) -> Result<Option<TxResponse>, RpcError>;
    fn get_transaction_receipt(&self, hash: &str) -> Result<Option<TxReceipt>, RpcError>;
    fn wait_for_transaction(
        &self,
        hash: &str,
        confirmations: u64,
        timeout_ms: f64,
    ) -> Result<TxReceipt, RpcError>;
    fn get_block_number(&self) -> Result<u64, RpcError>;

    /// Non-blocking handle for concurrent receipt racing (JS
    /// `Promise.race([fastPath, wssPath, provider.waitForTransaction(...)])`).
    /// Return `None` when the adapter only implements the blocking method
    /// above; the receipt layer then uses the deterministic deadline-capped
    /// legacy path.
    fn begin_wait_for_transaction(
        &self,
        hash: &str,
        confirmations: u64,
        timeout_ms: f64,
    ) -> Option<Arc<dyn PendingTxWait>> {
        let _ = (hash, confirmations, timeout_ms);
        None
    }
}

// ───────────────────────────── Wallet / signer / nonce ─────────────────────────────

/// A pending `getNonce('pending')` promise (JS: `signer.getNonce('pending')`).
/// `wait` may be called by several concurrent senders and must be repeatable.
pub trait PendingNonce: Send + Sync {
    fn wait(&self) -> Result<u64, String>;

    /// Non-blocking observation used to emulate JS `prefetchPendingNonce()`
    /// `.catch` cleanup: a prefetched promise that already rejected is dropped
    /// before the next allocation; an in-flight promise returns `None` and is
    /// awaited normally (its rejection is NOT retried internally).
    fn poll_wait(&self) -> Option<Result<u64, String>> {
        None
    }
}

pub struct ReadyPendingNonce(pub Result<u64, String>);

impl PendingNonce for ReadyPendingNonce {
    fn wait(&self) -> Result<u64, String> {
        self.0.clone()
    }
    fn poll_wait(&self) -> Option<Result<u64, String>> {
        Some(self.0.clone())
    }
}

/// Raw wallet (JS `ethers.Wallet` + provider nonce access + legacy signing).
pub trait Wallet: Send + Sync {
    fn address(&self) -> String;
    /// Plaintext `0x`-hex private key (JS `wallet.privateKey` parity; required
    /// by `BaseTrader` / shared-signer contracts). Returned `String` is NOT
    /// zeroized (QA N8).
    fn private_key(&self) -> Option<String>;
    fn get_nonce(&self, block_tag: &str) -> Result<u64, String>;
    /// Starts `getNonce('pending')` and returns an immediately-available handle
    /// (the RPC itself may still be in flight). Synced on the same provider.
    /// The production `SignerWallet` implementation is a synchronous blocking
    /// seam (the RPC call completes before this method returns), unlike the JS
    /// asynchronous `prefetchPendingNonce` (QA N8).
    fn begin_pending_nonce(&self) -> Arc<dyn PendingNonce>;
    fn sign_legacy_tx(&self, tx: &LegacyTx) -> Result<Vec<u8>, String>;
}

/// Adapter seam for `new ethers.Wallet(privateKey, provider)`.
pub trait WalletFactory: Send + Sync {
    fn create(
        &self,
        private_key: &str,
        provider: Arc<dyn ChainRpc>,
    ) -> Result<Arc<dyn Wallet>, String>;
}

// ───────────────────────────── Address / integer codec ─────────────────────────────

pub trait AddressCodec: Send + Sync {
    fn get_address(&self, s: &str) -> Result<String, String>;
    /// Validate/normalize a private key (`0x` + 64 hex); errors follow ethers v6
    /// plus BaseTrader's `Invalid private key length` pre-check. Malformed-hex
    /// input echoes the input in ethers' `invalid BytesLike value` text
    /// (ethers v6 parity, O-18, QA N1); range/length errors never echo it.
    fn parse_private_key(&self, s: &str) -> Result<String, String>;
    fn format_units(&self, value: &U256, decimals: u32) -> String;
    fn parse_units(&self, s: &str, decimals: u32) -> Result<U256, String>;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct PureAddressCodec;

impl AddressCodec for PureAddressCodec {
    fn get_address(&self, s: &str) -> Result<String, String> {
        crate::traders::util::get_address(s)
    }
    fn parse_private_key(&self, s: &str) -> Result<String, String> {
        if !s.starts_with("0x") && s.len() != 64 {
            return Err("Invalid private key length".to_string());
        }
        let pk = if s.starts_with("0x") {
            s.to_string()
        } else {
            format!("0x{}", s)
        };
        if pk.len() != 66 {
            return Err("Invalid private key length".to_string());
        }
        crate::traders::util::validate_private_key_hex(&pk)?;
        Ok(pk)
    }
    fn format_units(&self, value: &U256, decimals: u32) -> String {
        format_units(value, decimals)
    }
    fn parse_units(&self, s: &str, decimals: u32) -> Result<U256, String> {
        parse_units(s, decimals)
    }
}

// ───────────────────────────── Clock / timer / logger / latency ─────────────────────────────

/// Injected business clock with a synchronous sleep seam (virtual in tests).
pub trait LiveClock: Send + Sync {
    fn now_ms(&self) -> f64;
    fn now_iso(&self) -> String {
        iso_from_ms(self.now_ms())
    }
    fn sleep_ms(&self, ms: f64);
}

/// Deterministic manual clock; `sleep_ms` advances time and records delays.
pub struct ManualLiveClock {
    now_ms: Mutex<f64>,
    sleeps: Mutex<Vec<f64>>,
}

impl ManualLiveClock {
    pub fn new(now_ms: f64) -> Self {
        Self {
            now_ms: Mutex::new(now_ms),
            sleeps: Mutex::new(Vec::new()),
        }
    }
    pub fn set(&self, ms: f64) {
        if let Ok(mut g) = self.now_ms.lock() {
            *g = ms;
        }
    }
    pub fn advance(&self, delta_ms: f64) {
        if let Ok(mut g) = self.now_ms.lock() {
            *g += delta_ms;
        }
    }
    pub fn sleeps(&self) -> Vec<f64> {
        self.sleeps.lock().map(|g| g.clone()).unwrap_or_default()
    }
}

impl LiveClock for ManualLiveClock {
    fn now_ms(&self) -> f64 {
        self.now_ms.lock().map(|g| *g).unwrap_or(0.0)
    }
    fn sleep_ms(&self, ms: f64) {
        if let Ok(mut g) = self.sleeps.lock() {
            g.push(ms);
        }
        if ms > 0.0 {
            self.advance(ms);
        }
    }
}

/// Three-argument live logger: `(experimentId, module, message)`.
pub trait ThreeArgLogger: Send + Sync {
    fn info(&self, experiment_id: &str, module: &str, message: &str);
    fn warn(&self, experiment_id: &str, module: &str, message: &str);
    fn error(&self, experiment_id: &str, module: &str, message: &str);
    fn debug(&self, experiment_id: &str, module: &str, message: &str) {
        let _ = (experiment_id, module, message);
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveLogEntry {
    pub level: crate::traits::LogLevel,
    pub experiment_id: String,
    pub module: String,
    pub message: String,
}

#[derive(Default)]
pub struct RecordingLiveLogger {
    entries: Mutex<Vec<LiveLogEntry>>,
}

impl RecordingLiveLogger {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn entries(&self) -> Vec<LiveLogEntry> {
        self.entries.lock().map(|g| g.clone()).unwrap_or_default()
    }
    pub fn messages(&self) -> Vec<String> {
        self.entries().into_iter().map(|e| e.message).collect()
    }
    fn push(&self, level: crate::traits::LogLevel, exp: &str, module: &str, msg: &str) {
        if let Ok(mut g) = self.entries.lock() {
            g.push(LiveLogEntry {
                level,
                experiment_id: exp.to_string(),
                module: module.to_string(),
                message: msg.to_string(),
            });
        }
    }
}

impl ThreeArgLogger for RecordingLiveLogger {
    fn info(&self, experiment_id: &str, module: &str, message: &str) {
        self.push(crate::traits::LogLevel::Info, experiment_id, module, message);
    }
    fn warn(&self, experiment_id: &str, module: &str, message: &str) {
        self.push(crate::traits::LogLevel::Warn, experiment_id, module, message);
    }
    fn error(&self, experiment_id: &str, module: &str, message: &str) {
        self.push(crate::traits::LogLevel::Error, experiment_id, module, message);
    }
    fn debug(&self, experiment_id: &str, module: &str, message: &str) {
        self.push(crate::traits::LogLevel::Debug, experiment_id, module, message);
    }
}

pub struct NoopLiveLogger;
impl ThreeArgLogger for NoopLiveLogger {
    fn info(&self, _experiment_id: &str, _module: &str, _message: &str) {}
    fn warn(&self, _experiment_id: &str, _module: &str, _message: &str) {}
    fn error(&self, _experiment_id: &str, _module: &str, _message: &str) {}
}

/// Observation-only latency marks (`latencyTrace.markActive`).
pub trait LatencySink: Send + Sync {
    fn mark_active(&self, token_address: &str, name: &str, at_ms: f64);
}

pub struct NoopLatencySink;
impl LatencySink for NoopLatencySink {
    fn mark_active(&self, _token_address: &str, _name: &str, _at_ms: f64) {}
}

pub struct RecordingLatencySink {
    marks: Mutex<Vec<(String, String, f64)>>,
}
impl RecordingLatencySink {
    pub fn new() -> Self {
        Self {
            marks: Mutex::new(Vec::new()),
        }
    }
    pub fn marks(&self) -> Vec<(String, String, f64)> {
        self.marks.lock().map(|g| g.clone()).unwrap_or_default()
    }
    pub fn get(&self, token: &str, name: &str) -> Option<f64> {
        self.marks().into_iter().find_map(|(t, n, at)| {
            if t.to_lowercase() == token.to_lowercase() && n == name {
                Some(at)
            } else {
                None
            }
        })
    }
}
impl LatencySink for RecordingLatencySink {
    fn mark_active(&self, token_address: &str, name: &str, at_ms: f64) {
        if let Ok(mut g) = self.marks.lock() {
            // JS keep-first for same (token,name)
            let exists = g.iter().any(|(t, n, _)| {
                t.to_lowercase() == token_address.to_lowercase() && n == name
            });
            if !exists {
                g.push((token_address.to_string(), name.to_string(), at_ms));
            }
        }
    }
}

// ───────────────────────────── WSS fast receipt seam ─────────────────────────────

/// Non-blocking poll handle for `waitForTransaction`. `poll_wait` returns
/// `None` while pending, or the settled result once. `next_wake_ms` lets a
/// deterministic scheduler sleep to the next known event (absolute epoch ms);
/// adapters that only settle on external wakes/default return `None`.
pub trait PendingTxWait: Send + Sync {
    fn poll_wait(&self) -> Option<Result<TxReceipt, RpcError>>;
    fn next_wake_ms(&self) -> Option<f64> {
        None
    }
}

/// Non-blocking poll handle for `TxSeenSignal.waitFor(hash, timeoutMs)`.
/// `poll_seen` returns `None` while pending, `Some(true)` when the tx hash was
/// seen, `Some(false)` on the timeout branch.
pub trait PendingSeenWait: Send + Sync {
    fn poll_seen(&self) -> Option<bool>;
    fn next_wake_ms(&self) -> Option<f64> {
        None
    }
}

/// Deterministic pollable `waitForTransaction` fake/helper used by tests and
/// adapters that resolve from a callback/event source.
pub struct PollTxWait {
    state: Mutex<Option<Result<TxReceipt, RpcError>>>,
    due_ms: Mutex<Option<f64>>,
}

impl PollTxWait {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(None),
            due_ms: Mutex::new(None),
        }
    }
    pub fn as_pending_tx_wait(self: &Arc<Self>) -> Arc<dyn PendingTxWait> {
        self.clone()
    }
    pub fn resolve(&self, value: Result<TxReceipt, RpcError>) {
        if let Ok(mut g) = self.state.lock() {
            *g = Some(value);
        }
    }
    pub fn set_next_wake_ms(&self, due_ms: Option<f64>) {
        if let Ok(mut g) = self.due_ms.lock() {
            *g = due_ms;
        }
    }
}

impl Default for PollTxWait {
    fn default() -> Self {
        Self::new()
    }
}

impl PendingTxWait for PollTxWait {
    fn poll_wait(&self) -> Option<Result<TxReceipt, RpcError>> {
        self.state.lock().ok().and_then(|g| g.clone())
    }
    fn next_wake_ms(&self) -> Option<f64> {
        self.due_ms.lock().ok().and_then(|g| *g)
    }
}

/// Deterministic pollable `waitFor` seen helper.
pub struct PollSeenWait {
    state: Mutex<Option<bool>>,
    due_ms: Mutex<Option<f64>>,
}

impl PollSeenWait {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(None),
            due_ms: Mutex::new(None),
        }
    }
    pub fn as_pending_seen_wait(self: &Arc<Self>) -> Arc<dyn PendingSeenWait> {
        self.clone()
    }
    pub fn resolve(&self, seen: bool) {
        if let Ok(mut g) = self.state.lock() {
            *g = Some(seen);
        }
    }
    pub fn set_next_wake_ms(&self, due_ms: Option<f64>) {
        if let Ok(mut g) = self.due_ms.lock() {
            *g = due_ms;
        }
    }
}

impl Default for PollSeenWait {
    fn default() -> Self {
        Self::new()
    }
}

impl PendingSeenWait for PollSeenWait {
    fn poll_seen(&self) -> Option<bool> {
        self.state.lock().ok().and_then(|g| *g)
    }
    fn next_wake_ms(&self) -> Option<f64> {
        self.due_ms.lock().ok().and_then(|g| *g)
    }
}

/// Consumption seam for `TxSeenSignal` (`waitFor(hash, timeoutMs)` → bool,
/// never rejects). Sync adapters are wired from `crate::tx_seen::TxSeenSignal`
/// (see `TxSeenSignalSource` in `traders::receipt`).
pub trait TxSeenSource: Send + Sync {
    fn wait_for(&self, tx_hash: &str, timeout_ms: f64) -> bool;

    /// Optional non-blocking wait register used by the receipt race scheduler.
    fn begin_wait_for(&self, tx_hash: &str, timeout_ms: f64) -> Option<Arc<dyn PendingSeenWait>> {
        let _ = (tx_hash, timeout_ms);
        None
    }
}

// ───────────────────────────── DB / storage traits ─────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoreError {
    pub code: Option<String>,
    pub message: String,
    pub details: Option<String>,
    pub hint: Option<String>,
}

impl StoreError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            code: None,
            message: message.into(),
            details: None,
            hint: None,
        }
    }
    pub fn with_code(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: Some(code.into()),
            message: message.into(),
            details: None,
            hint: None,
        }
    }
    pub fn is_pgrst116(&self) -> bool {
        self.code.as_deref() == Some("PGRST116")
    }
    pub fn is_23505(&self) -> bool {
        self.code.as_deref() == Some("23505")
    }
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for StoreError {}

/// `executors` table + live experiments listing (service-key semantics).
pub trait ExecutorStore: Send + Sync {
    fn list_executors(&self) -> Result<Vec<Value>, StoreError>;
    fn get_executor(&self, id: &str) -> Result<Option<Value>, StoreError>;
    fn insert_executor(&self, row: &Value) -> Result<Value, StoreError>;
    fn update_executor(&self, id: &str, patch: &Value) -> Result<Value, StoreError>;
    fn delete_executor(&self, id: &str) -> Result<(), StoreError>;
    /// `experiments` where `trading_mode='live'` (id, experiment_name, config).
    fn list_live_experiments(&self) -> Result<Vec<Value>, StoreError>;
    /// `experimentFactory.list({tradingMode:'live', limit:200})` for
    /// `/api/live-wallets` (newest first).
    fn list_live_experiments_for_wallets(&self, limit: usize) -> Result<Vec<Value>, StoreError>;
}

/// `manual_trade_requests` / `experiment_tokens` lock mirror / experiments.
pub trait ManualTradeStore: Send + Sync {
    fn list_open_manual_requests(
        &self,
        experiment_id: &str,
        statuses: &[&str],
        limit: usize,
    ) -> Result<Vec<Value>, StoreError>;
    /// CAS `update {status:'executing'} eq id eq status='pending' select id`.
    fn claim_manual_request(&self, request_id: &str) -> Result<bool, StoreError>;
    fn finalize_manual_request(&self, request_id: &str, patch: &Value) -> Result<(), StoreError>;
    /// CAS `eq id eq status=from_status`; returns whether a row was updated.
    fn expire_or_fail_crashed(
        &self,
        request_id: &str,
        from_status: &str,
        patch: &Value,
    ) -> Result<bool, StoreError>;
    fn insert_manual_request(&self, row: &Value) -> Result<Value, StoreError>;
    fn list_recent_manual_requests(
        &self,
        experiment_id: &str,
        limit: usize,
    ) -> Result<Vec<Value>, StoreError>;
    fn get_experiment(&self, id: &str) -> Result<Option<Value>, StoreError>;
    fn count_experiment_tokens(
        &self,
        experiment_id: &str,
        token_address: &str,
    ) -> Result<i64, StoreError>;
    fn list_manual_locks(
        &self,
        experiment_id: &str,
        column: &str,
    ) -> Result<Vec<String>, StoreError>;
    fn update_manual_lock(
        &self,
        experiment_id: &str,
        token_address: &str,
        column: &str,
        locked: bool,
    ) -> Result<Option<Value>, StoreError>;
}

/// `experiment_events` insert + `strategy_signals` buy-index head count.
pub trait EventStore: Send + Sync {
    fn insert_experiment_event(&self, row: &Value) -> Result<(), StoreError>;
    /// count exact head, `.eq(token).eq(exp).eq(action,'buy').lte(created_at,?)`.
    fn count_buy_signals(
        &self,
        token_address: &str,
        experiment_id: &str,
        created_at: &str,
    ) -> Result<Option<i64>, StoreError>;
}

/// Optional DB reads for Telegram signal notification enrichment.
pub trait TokenDiscoveryStore: Send + Sync {
    fn get_token_discovery(
        &self,
        token_address: &str,
        experiment_id: &str,
    ) -> Result<Option<Value>, StoreError>;
}

// ───────────────────────────── HTTP / Telegram seam ─────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct TelegramHttpResponse {
    pub status: u16,
    pub status_text: String,
    pub body: String,
}

impl TelegramHttpResponse {
    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }
}

/// Minimal HTTP POST JSON seam (fake in tests; reqwest adapter in production).
pub trait TelegramHttp: Send + Sync {
    fn post_json(&self, url: &str, payload: &Value) -> Result<TelegramHttpResponse, String>;
}

/// Injectable logger for services that used `console.log/error/warn`.
pub trait ConsoleSink: Send + Sync {
    fn log(&self, message: &str);
    fn warn(&self, message: &str);
    fn error(&self, message: &str);
}

#[derive(Default)]
pub struct RecordingConsole {
    entries: Mutex<Vec<(String, String)>>,
}
impl RecordingConsole {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn entries(&self) -> Vec<(String, String)> {
        self.entries.lock().map(|g| g.clone()).unwrap_or_default()
    }
    fn push(&self, kind: &str, msg: &str) {
        if let Ok(mut g) = self.entries.lock() {
            g.push((kind.to_string(), msg.to_string()));
        }
    }
}
impl ConsoleSink for RecordingConsole {
    fn log(&self, message: &str) {
        self.push("log", message);
    }
    fn warn(&self, message: &str) {
        self.push("warn", message);
    }
    fn error(&self, message: &str) {
        self.push("error", message);
    }
}

pub struct NoopConsole;
impl ConsoleSink for NoopConsole {
    fn log(&self, _message: &str) {}
    fn warn(&self, _message: &str) {}
    fn error(&self, _message: &str) {}
}

/// Engine live alert seam (`_notifyLiveAlert` already logs an error line).
pub trait LiveAlert: Send + Sync {
    fn notify(&self, title: &str, message: &str);
}

/// Convenience constructor for a ready pending nonce (tests/adapters).
pub fn ready_pending_nonce(result: Result<u64, String>) -> Arc<dyn PendingNonce> {
    Arc::new(ReadyPendingNonce(result))
}

/// Named signer seam (JS `ethers.Wallet` signing face); blanket-implemented by `Wallet`.
pub trait Signer: Send + Sync {
    fn address(&self) -> String;
    fn sign_legacy_tx(&self, tx: &LegacyTx) -> Result<Vec<u8>, String>;
}

impl<T: Wallet + ?Sized> Signer for T {
    fn address(&self) -> String {
        Wallet::address(self)
    }
    fn sign_legacy_tx(&self, tx: &LegacyTx) -> Result<Vec<u8>, String> {
        Wallet::sign_legacy_tx(self, tx)
    }
}

/// Named nonce-source seam (JS `signer.getNonce('pending')` + delta); provided by `Wallet`.
pub trait NonceSource: Send + Sync {
    fn get_nonce(&self, block_tag: &str) -> Result<u64, String>;
    fn begin_pending_nonce(&self) -> Arc<dyn PendingNonce>;
}

impl<T: Wallet + ?Sized> NonceSource for T {
    fn get_nonce(&self, block_tag: &str) -> Result<u64, String> {
        Wallet::get_nonce(self, block_tag)
    }
    fn begin_pending_nonce(&self) -> Arc<dyn PendingNonce> {
        Wallet::begin_pending_nonce(self)
    }
}

/// Combined live DB gateway alias (executors/manual-trades/events/token discovery).
pub trait DbGateway: ExecutorStore + ManualTradeStore + EventStore + TokenDiscoveryStore {}
impl<T> DbGateway for T where T: ExecutorStore + ManualTradeStore + EventStore + TokenDiscoveryStore {}

/// Named Telegram seam alias (payload/HTTP contract); blanket-implemented by `TelegramHttp`.
pub trait TelegramSink: TelegramHttp {}
impl<T: TelegramHttp + ?Sized> TelegramSink for T {}
