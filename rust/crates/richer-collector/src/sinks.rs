//! Injected dependency traits & value shapes (spec §12.4, §2.4).
//!
//! All external effects (clock, timers, network, DB, FA, TokenPool, hooks,
//! logging) are injected here so the collector core is zero-network testable.

use std::cell::Cell;
use std::rc::Rc;

use serde_json::Value;

use crate::quote_map::QuoteMapStreamHandle;
use crate::types::TickRow;

// ── Clock ──────────────────────────────────────────────────────────────

/// Millisecond wall clock abstraction.
pub trait Clock {
    fn now_ms(&self) -> f64;
}

/// Shared mutable clock for deterministic tests (advance from outside).
#[derive(Debug, Clone)]
pub struct SharedClock {
    now: Rc<Cell<f64>>,
}

impl SharedClock {
    pub fn new(now_ms: f64) -> Self {
        Self {
            now: Rc::new(Cell::new(now_ms)),
        }
    }

    pub fn set(&self, now_ms: f64) {
        self.now.set(now_ms);
    }

    pub fn advance(&self, delta_ms: f64) {
        self.now.set(self.now.get() + delta_ms);
    }
}

impl Clock for SharedClock {
    fn now_ms(&self) -> f64 {
        self.now.get()
    }
}

/// Null clock fixed at 0 (for config-only constructors that must not read time).
pub struct EpochClock;

impl Clock for EpochClock {
    fn now_ms(&self) -> f64 {
        0.0
    }
}

// ── Sleeper (injectable retry/chunk backoff; test clocks advance virtually) ──

pub trait Sleeper {
    fn sleep_ms(&self, ms: f64);
}

pub struct NoopSleeper;

impl Sleeper for NoopSleeper {
    fn sleep_ms(&self, _ms: f64) {}
}

/// Production blocking sleeper (sync adapter; async adapters should inject a
/// non-blocking Sleeper once tokio is available).
pub struct ThreadSleeper;

impl Sleeper for ThreadSleeper {
    fn sleep_ms(&self, ms: f64) {
        if ms.is_finite() && ms > 0.0 {
            std::thread::sleep(std::time::Duration::from_secs_f64(ms / 1000.0));
        }
    }
}

/// Deterministic sleeper that records calls and advances an injected
/// [`SharedClock`] (used by fixture harness/unit tests so sleeps originate
/// from production core instead of mock RPCs).
pub struct ClockAdvancingSleeper {
    clock: SharedClock,
    calls: Rc<std::cell::RefCell<Vec<f64>>>,
}

impl ClockAdvancingSleeper {
    pub fn new(clock: SharedClock) -> Self {
        Self {
            clock,
            calls: Rc::new(std::cell::RefCell::new(Vec::new())),
        }
    }
    pub fn calls_handle(&self) -> Rc<std::cell::RefCell<Vec<f64>>> {
        self.calls.clone()
    }
}

impl Sleeper for ClockAdvancingSleeper {
    fn sleep_ms(&self, ms: f64) {
        self.calls.borrow_mut().push(ms);
        if ms.is_finite() && ms > 0.0 {
            self.clock.advance(ms);
        }
    }
}

// ── Logger ─────────────────────────────────────────────────────────────

pub trait Logger {
    fn info(&self, msg: &str);
    fn warn(&self, msg: &str);
    fn error(&self, msg: &str);
    fn debug(&self, _msg: &str) {}
}

pub struct NullLogger;

impl Logger for NullLogger {
    fn info(&self, _msg: &str) {}
    fn warn(&self, _msg: &str) {}
    fn error(&self, _msg: &str) {}
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogEntry {
    pub level: String,
    pub msg: String,
}

/// Records log messages (for `logContains` assertions).
#[derive(Clone, Default)]
pub struct RecordingLogger {
    pub entries: Rc<std::cell::RefCell<Vec<LogEntry>>>,
}

impl RecordingLogger {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn messages(&self) -> Vec<String> {
        self.entries
            .borrow()
            .iter()
            .map(|e| e.msg.clone())
            .collect()
    }

    pub fn contains(&self, needle: &str) -> bool {
        self.entries.borrow().iter().any(|e| e.msg.contains(needle))
    }

    pub fn warn_count(&self) -> usize {
        self.entries.borrow().iter().filter(|e| e.level == "warn").count()
    }

    fn push(&self, level: &str, msg: &str) {
        self.entries.borrow_mut().push(LogEntry {
            level: level.to_string(),
            msg: msg.to_string(),
        });
    }
}

impl Logger for RecordingLogger {
    fn info(&self, msg: &str) {
        self.push("info", msg);
    }
    fn warn(&self, msg: &str) {
        self.push("warn", msg);
    }
    fn error(&self, msg: &str) {
        self.push("error", msg);
    }
    fn debug(&self, msg: &str) {
        self.push("debug", msg);
    }
}

// ── Database (PostgREST semantics, service key already bound by host) ──

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DbError {
    pub code: Option<String>,
    pub message: String,
}

impl DbError {
    pub fn new(message: &str) -> Self {
        Self {
            code: None,
            message: message.to_string(),
        }
    }
    pub fn with_code(code: &str, message: &str) -> Self {
        Self {
            code: Some(code.to_string()),
            message: message.to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum DbFilter {
    Eq(String, Value),
    In(String, Vec<Value>),
    Gt(String, Value),
}

#[derive(Debug, Clone, PartialEq)]
pub struct SelectQuery {
    pub table: String,
    pub columns: Vec<String>,
    pub filters: Vec<DbFilter>,
    pub order: Option<(String, bool)>,
    pub limit: Option<usize>,
}

impl SelectQuery {
    pub fn new(table: &str, columns: &[&str]) -> Self {
        Self {
            table: table.to_string(),
            columns: columns.iter().map(|c| c.to_string()).collect(),
            filters: Vec::new(),
            order: None,
            limit: None,
        }
    }
    pub fn eq(mut self, col: &str, val: Value) -> Self {
        self.filters.push(DbFilter::Eq(col.to_string(), val));
        self
    }
    pub fn gt(mut self, col: &str, val: Value) -> Self {
        self.filters.push(DbFilter::Gt(col.to_string(), val));
        self
    }
    pub fn r#in(mut self, col: &str, vals: Vec<Value>) -> Self {
        self.filters.push(DbFilter::In(col.to_string(), vals));
        self
    }
    pub fn order(mut self, col: &str, ascending: bool) -> Self {
        self.order = Some((col.to_string(), ascending));
        self
    }
    pub fn limit(mut self, n: usize) -> Self {
        self.limit = Some(n);
        self
    }
}

pub trait DbClient {
    fn insert(&mut self, table: &str, rows: &[Value]) -> Result<(), DbError>;
    fn upsert(
        &mut self,
        table: &str,
        rows: &[Value],
        on_conflict: &str,
        ignore_duplicates: bool,
    ) -> Result<(), DbError>;
    fn select(&mut self, query: &SelectQuery) -> Result<Vec<Value>, DbError>;

    /// Optional asynchronous QuoteSet persistence-map loader (M5 B1).
    ///
    /// When `Some(handle)`, the collector pump drains stream messages
    /// incrementally (non-blocking) instead of calling the legacy synchronous
    /// `load_quote_map_from_db` / paged `select` loop. Default `None` keeps
    /// the legacy synchronous path bit-identical (fixtures / fake DBs).
    fn start_quote_map_stream(&mut self, _workers: usize) -> Option<QuoteMapStreamHandle> {
        None
    }
}

/// DB client that always fails (used when supabase is not configured; lazy
/// client acquisition failure semantics).
pub struct UnavailableDb;

impl DbClient for UnavailableDb {
    fn insert(&mut self, _table: &str, _rows: &[Value]) -> Result<(), DbError> {
        Err(DbError::new("supabase client unavailable"))
    }
    fn upsert(
        &mut self,
        _table: &str,
        _rows: &[Value],
        _on_conflict: &str,
        _ignore_duplicates: bool,
    ) -> Result<(), DbError> {
        Err(DbError::new("supabase client unavailable"))
    }
    fn select(&mut self, _query: &SelectQuery) -> Result<Vec<Value>, DbError> {
        Err(DbError::new("supabase client unavailable"))
    }
}

// ── Chain RPC (contract calls needed by collector quote/backfill/BNB-USD) ─

#[derive(Debug, Clone, PartialEq, Eq, Default)]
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

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Tm2TokenInfo {
    pub base: String,
    pub quote: String,
    pub max_raising_wei: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct V3Slot0 {
    pub sqrt_price_x96: String,
    pub token0: String,
}

/// Raw log returned from `eth_getLogs` (already JSON-decoded fields).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RawLog {
    pub address: String,
    pub topics: Vec<String>,
    pub data: String,
    pub block_number: Option<String>,
    pub log_index: Option<String>,
    pub transaction_hash: String,
}

impl RawLog {
    /// Extract a field from the raw log preserving original JSON types where needed.
    pub fn from_value(v: &Value) -> Self {
        let str_of = |key: &str| -> Option<String> {
            v.get(key).and_then(|x| match x {
                Value::String(s) => Some(s.clone()),
                Value::Number(n) => Some(n.to_string()),
                _ => None,
            })
        };
        let topics = v
            .get("topics")
            .and_then(|t| t.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        Self {
            address: str_of("address").unwrap_or_default(),
            topics,
            data: str_of("data").unwrap_or_else(|| "0x".to_string()),
            block_number: str_of("blockNumber"),
            log_index: str_of("logIndex"),
            transaction_hash: v
                .get("transactionHash")
                .and_then(|x| x.as_str())
                .map(|s| s.to_string())
                .unwrap_or_default(),
        }
    }
}

pub trait ChainRpc {
    /// Eagerly materialize provider pool / contracts (JS `_ensurePcsContracts`).
    fn ensure_pcs_providers(&mut self) {}
    fn helper_get_token_info(
        &mut self,
        token: &str,
        block_tag: Option<u64>,
    ) -> Result<HelperTokenInfo, String>;
    fn tm2_token_infos(&mut self, token: &str) -> Result<Tm2TokenInfo, String>;
    fn factory_get_pair(&mut self, token_a: &str, token_b: &str) -> Result<Option<String>, String>;
    fn pair_reserves(&mut self, pair: &str) -> Result<(String, String), String>;
    fn pair_token0(&mut self, pair: &str) -> Result<String, String>;
    fn v3_factory_get_pool(
        &mut self,
        token_a: &str,
        token_b: &str,
        fee: u32,
    ) -> Result<Option<String>, String>;
    fn v3_liquidity(&mut self, pool: &str) -> Result<String, String>;
    fn v3_slot0_token0(&mut self, pool: &str) -> Result<V3Slot0, String>;
    fn erc20_decimals(&mut self, token: &str) -> Result<f64, String>;
    fn router_get_amounts_out(
        &mut self,
        amount_in: &str,
        path: &[String],
    ) -> Result<Vec<String>, String>;
    fn get_block_number(&mut self) -> Result<u64, String>;
    fn get_logs(
        &mut self,
        addresses: &[String],
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String>;
    /// QuoteSet startup replay uses a single portal address (JS passes string,
    /// not array). Defaults to get_logs for simple adapters.
    fn get_logs_single(
        &mut self,
        address: &str,
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        self.get_logs(&[address.to_string()], from_block, to_block, topic0)
    }
    fn get_block_timestamp_sec(&mut self, block: u64) -> Result<Option<f64>, String>;
    /// Flap `TokenQuoteSet` startup replay head lookup (JS quote backfill
    /// provider: `quoteRate.backfillRpcUrl` / `_resolveBackfillRpcUrl`).
    fn quote_backfill_block_number(&mut self) -> Result<u64, String> {
        self.get_block_number()
    }
    /// Flap `TokenQuoteSet` startup replay `eth_getLogs` (single portal
    /// address; JS quote backfill provider).
    fn quote_backfill_get_logs_single(
        &mut self,
        address: &str,
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        self.get_logs_single(address, from_block, to_block, topic0)
    }
    /// TokenCreate startup backfill head lookup (JS
    /// `tokenCreateBackfill.rpcUrl` / `_resolveTokenCreateBackfillRpcUrl`).
    fn token_create_backfill_block_number(&mut self) -> Result<u64, String> {
        self.get_block_number()
    }
    /// TokenCreate startup backfill `eth_getLogs` (JS token-create provider).
    fn token_create_backfill_get_logs(
        &mut self,
        addresses: &[String],
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        self.get_logs(addresses, from_block, to_block, topic0)
    }
    /// TokenCreate startup backfill block timestamp lookup (JS token-create
    /// provider `provider.getBlock`).
    fn token_create_backfill_block_timestamp_sec(
        &mut self,
        block: u64,
    ) -> Result<Option<f64>, String> {
        self.get_block_timestamp_sec(block)
    }

    /// Production hook: offload a quote→BNB rate lookup to a background worker
    /// (JS `_fetchQuoteRateFromRpc` runs off the event loop; a synchronous
    /// multi-RPC chain here stalls the single pump loop for seconds every TTL
    /// refresh). Returns `Some(key)` when the result must be awaited via
    /// [`ChainRpc::drain_quote_rate_fetches`]; `None` = caller falls back to
    /// synchronous RPC (tests / injected transports stay deterministic).
    fn enqueue_quote_rate_fetch(
        &mut self,
        _platform: crate::config::Platform,
        _quote: &str,
        _bnb_usd: f64,
        _min_wbnb: f64,
        _decimals_snapshot: &[(String, f64)],
    ) -> Option<String> {
        None
    }

    /// Drain completed background quote-rate fetches (`key` matches the
    /// `__deferred__` key returned from `enqueue_quote_rate_fetch`).
    fn drain_quote_rate_fetches(&mut self) -> Vec<(String, QuoteRateFetchOutcome)> {
        Vec::new()
    }

    /// 代币税率档案（链上 view 实读；flap getTokenV8Safe / four.meme helper +
    /// _tokenInfos + feeRateBuy/Sell|feeRate）→ FA 税率因子 snapshot（5 键）。
    /// 默认 Err（注入 fake 不受影响；采集器缺失时因子保持 undefined）。
    fn fetch_token_tax_profile(
        &mut self,
        _platform: &str,
        _token: &str,
    ) -> Result<crate::tax_profile::LiveTokenTaxProfile, String> {
        Err("token tax rpc unavailable".to_string())
    }

    /// Production hook: offload `helper_get_token_info` to a background worker
    /// (same rationale as `enqueue_quote_rate_fetch`). `None` = sync fallback.
    fn enqueue_helper_token_quote(
        &mut self,
        _token: &str,
        _block_tag: Option<u64>,
    ) -> Option<String> {
        None
    }

    /// Drain completed background helper token-quote lookups; `Ok(v)` is the
    /// raw helper-info JSON object shape consumed by `complete_quote_deferred`.
    fn drain_helper_token_quotes(&mut self) -> Vec<(String, Result<Value, String>)> {
        Vec::new()
    }
}

/// Result of an asynchronous quote-rate fetch worker.
/// `logs` = buffered `(level, msg)` lines (0=info, 1=warn, 2=error, 3=debug)
/// replayed in order on the pump thread.
#[derive(Debug, Clone)]
pub struct QuoteRateFetchOutcome {
    pub res: Result<Option<f64>, String>,
    pub logs: Vec<(u8, String)>,
    pub v2_dust_pair_downgraded: i64,
}

/// Chain RPC where every call fails (offline default).
pub struct UnavailableChainRpc;

impl ChainRpc for UnavailableChainRpc {
    fn helper_get_token_info(
        &mut self,
        _token: &str,
        _block_tag: Option<u64>,
    ) -> Result<HelperTokenInfo, String> {
        Err("rpc unavailable".to_string())
    }
    fn tm2_token_infos(&mut self, _token: &str) -> Result<Tm2TokenInfo, String> {
        Err("rpc unavailable".to_string())
    }
    fn factory_get_pair(
        &mut self,
        _token_a: &str,
        _token_b: &str,
    ) -> Result<Option<String>, String> {
        Err("rpc unavailable".to_string())
    }
    fn pair_reserves(&mut self, _pair: &str) -> Result<(String, String), String> {
        Err("rpc unavailable".to_string())
    }
    fn pair_token0(&mut self, _pair: &str) -> Result<String, String> {
        Err("rpc unavailable".to_string())
    }
    fn v3_factory_get_pool(
        &mut self,
        _token_a: &str,
        _token_b: &str,
        _fee: u32,
    ) -> Result<Option<String>, String> {
        Err("rpc unavailable".to_string())
    }
    fn v3_liquidity(&mut self, _pool: &str) -> Result<String, String> {
        Err("rpc unavailable".to_string())
    }
    fn v3_slot0_token0(&mut self, _pool: &str) -> Result<V3Slot0, String> {
        Err("rpc unavailable".to_string())
    }
    fn erc20_decimals(&mut self, _token: &str) -> Result<f64, String> {
        Err("rpc unavailable".to_string())
    }
    fn router_get_amounts_out(
        &mut self,
        _amount_in: &str,
        _path: &[String],
    ) -> Result<Vec<String>, String> {
        Err("rpc unavailable".to_string())
    }
    fn get_block_number(&mut self) -> Result<u64, String> {
        Err("rpc unavailable".to_string())
    }
    fn get_logs(
        &mut self,
        _addresses: &[String],
        _from_block: u64,
        _to_block: u64,
        _topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        Err("rpc unavailable".to_string())
    }
    fn get_logs_single(
        &mut self,
        _address: &str,
        _from_block: u64,
        _to_block: u64,
        _topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        Err("rpc unavailable".to_string())
    }
    fn get_block_timestamp_sec(&mut self, _block: u64) -> Result<Option<f64>, String> {
        Err("rpc unavailable".to_string())
    }
}

// ── WebSocket transport ────────────────────────────────────────────────

pub const WS_CONNECTING: u8 = 0;
pub const WS_OPEN: u8 = 1;
pub const WS_CLOSING: u8 = 2;
pub const WS_CLOSED: u8 = 3;

/// Transport-level WebSocket event delivered to the collector host loop.
/// Production transports expose events through `WsTransport::poll_event`;
/// fixture/in-memory transports may keep returning `None` and be driven
/// directly via `Collector::on_ws_*`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WsEvent {
    Open,
    Text(String),
    Close { code: i64, reason: String },
    Error(String),
}

pub trait WsTransport {
    fn connect(&mut self, url: &str);
    fn send_text(&mut self, text: &str);
    fn ping(&mut self);
    fn close(&mut self);
    fn terminate(&mut self);
    /// Non-blocking dequeue of the next transport event (production hosts).
    fn poll_event(&mut self) -> Option<WsEvent> {
        None
    }
}

pub struct NoopWs;

impl WsTransport for NoopWs {
    fn connect(&mut self, _url: &str) {}
    fn send_text(&mut self, _text: &str) {}
    fn ping(&mut self) {}
    fn close(&mut self) {}
    fn terminate(&mut self) {}
}

// ── FA sink (two-phase feeding contract) ───────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct FaRegisterInfo {
    pub created_at_ms: f64,
    pub total_supply: f64,
    pub name: String,
    pub symbol: String,
    pub creator_address: String,
    pub create_tx_hash: Option<String>,
    pub platform: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FaTick {
    pub token_address: String,
    pub trade_type: String,
    pub trader_address: String,
    pub sender_address: Option<String>,
    pub price_bnb: f64,
    pub price_usd: Option<f64>,
    pub bnb_amount: f64,
    pub token_amount: f64,
    pub block_number: f64,
    pub timestamp: f64,
    pub tx_hash: String,
    pub log_index: f64,
    pub quote_token: Option<String>,
}

fn insert_opt_f64(obj: &mut serde_json::Map<String, Value>, key: &str, v: Option<f64>) {
    match v {
        Some(x) if x.is_finite() => {
            obj.insert(key.to_string(), Value::from(x));
        }
        _ => {
            obj.insert(key.to_string(), Value::Null);
        }
    }
}

fn insert_opt_str(obj: &mut serde_json::Map<String, Value>, key: &str, v: &Option<String>) {
    match v {
        Some(s) => {
            obj.insert(key.to_string(), Value::String(s.clone()));
        }
        None => {
            obj.insert(key.to_string(), Value::Null);
        }
    }
}

fn insert_num(obj: &mut serde_json::Map<String, Value>, key: &str, v: f64) {
    if v.is_finite() {
        obj.insert(key.to_string(), Value::from(v));
    } else {
        obj.insert(key.to_string(), Value::Null);
    }
}

impl FaTick {
    /// JS `_feedFa` tick object (both platforms include `quote_token`).
    pub fn to_json_value(&self) -> Value {
        let mut o = serde_json::Map::new();
        o.insert("token_address".into(), Value::String(self.token_address.clone()));
        o.insert("trade_type".into(), Value::String(self.trade_type.clone()));
        o.insert("trader_address".into(), Value::String(self.trader_address.clone()));
        insert_opt_str(&mut o, "sender_address", &self.sender_address);
        insert_num(&mut o, "price_bnb", self.price_bnb);
        insert_opt_f64(&mut o, "price_usd", self.price_usd);
        insert_num(&mut o, "bnb_amount", self.bnb_amount);
        insert_num(&mut o, "token_amount", self.token_amount);
        insert_num(&mut o, "block_number", self.block_number);
        insert_num(&mut o, "timestamp", self.timestamp);
        o.insert("tx_hash".into(), Value::String(self.tx_hash.clone()));
        insert_num(&mut o, "log_index", self.log_index);
        insert_opt_str(&mut o, "quote_token", &self.quote_token);
        Value::Object(o)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FaWalletTick {
    pub token_address: String,
    pub trade_type: String,
    pub trader_address: String,
    pub sender_address: Option<String>,
    pub price_bnb: f64,
    pub price_usd: Option<f64>,
    pub bnb_amount: f64,
    pub token_amount: f64,
    pub block_number: f64,
    pub timestamp: f64,
    pub tx_hash: String,
    pub log_index: f64,
    pub quote_token: Option<String>,
    pub price_accepted: bool,
}

impl FaWalletTick {
    /// JS `_feedWallet` tick object:
    /// - FM: 14 keys incl `quote_token` (before `price_accepted`)
    /// - FL: 13 keys, no `quote_token`
    pub fn to_json_value(&self, include_quote_token: bool) -> Value {
        let mut o = serde_json::Map::new();
        o.insert("token_address".into(), Value::String(self.token_address.clone()));
        o.insert("trade_type".into(), Value::String(self.trade_type.clone()));
        o.insert("trader_address".into(), Value::String(self.trader_address.clone()));
        insert_opt_str(&mut o, "sender_address", &self.sender_address);
        insert_num(&mut o, "price_bnb", self.price_bnb);
        insert_opt_f64(&mut o, "price_usd", self.price_usd);
        insert_num(&mut o, "bnb_amount", self.bnb_amount);
        insert_num(&mut o, "token_amount", self.token_amount);
        insert_num(&mut o, "block_number", self.block_number);
        insert_num(&mut o, "timestamp", self.timestamp);
        o.insert("tx_hash".into(), Value::String(self.tx_hash.clone()));
        insert_num(&mut o, "log_index", self.log_index);
        if include_quote_token {
            insert_opt_str(&mut o, "quote_token", &self.quote_token);
        }
        o.insert("price_accepted".into(), Value::Bool(self.price_accepted));
        Value::Object(o)
    }
}

/// Result of FA `processTick` (price stage). Wallet stage returns same shape.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FaResult {
    pub price_outlier: bool,
    pub price_accepted: bool,
}

pub trait FactorSink {
    fn register_token(&mut self, token: &str, info: &FaRegisterInfo);
    fn process_tick(&mut self, tick: &FaTick, defer_wallet: bool) -> Option<FaResult>;
    fn apply_wallet_tick(
        &mut self,
        tick: &FaWalletTick,
        include_quote_token: bool,
    ) -> Option<FaResult>;
    fn set_launch_price_bnb(&mut self, token: &str, p0: f64);
    /// 代币税率因子 snapshot（5 键：buyTaxBps/sellTaxBps/taxRoundTripBps/
    /// isTaxToken/protocolFeeBps）。默认 no-op（脚本化 fake 不受影响）。
    fn set_token_tax_profile(&mut self, _token: &str, _snapshot: &Value) -> bool {
        false
    }
}

// ── TokenPool sink ─────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct TokenPoolAddInfo {
    pub token: String,
    pub chain: String,
    pub platform: String,
    pub data_source: String,
    pub name: String,
    pub symbol: String,
    pub created_at: f64,
    pub current_price_usd: Option<f64>,
    pub creator_address: String,
}

pub trait TokenPoolSink {
    fn get_token(&mut self, token: &str, chain: &str) -> bool;
    fn add_token(&mut self, info: &TokenPoolAddInfo) -> bool;
    fn update_price(
        &mut self,
        token: &str,
        chain: &str,
        price_usd: f64,
        received_at_ms: f64,
    );
}

// ── Latency trace sink ─────────────────────────────────────────────────

pub struct LatencyTick {
    pub token: String,
    pub block_time_ms: f64,
    pub ws_log_at: Option<f64>,
    pub emit_at: f64,
    pub platform: &'static str,
}

pub trait LatencySink {
    fn note_tick(&mut self, tick: &LatencyTick);
}

pub struct NoopLatency;

impl LatencySink for NoopLatency {
    fn note_tick(&mut self, _tick: &LatencyTick) {}
}

// ── Collector callbacks (engine side) ──────────────────────────────────

pub trait Callbacks {
    fn on_token_create(&mut self, _info: &Value) {}
    fn on_tick(&mut self, _info: &Value) {}
    fn on_graduation(&mut self, _info: &Value) {}
    fn on_quote_set(&mut self, _info: &Value) {}
    fn on_backfill_token_create(&mut self, _info: &Value) {}
    /// Whether each optional callback is provided (JS checks `typeof ... === 'function'`).
    fn has_on_token_create(&self) -> bool {
        true
    }
    fn has_on_tick(&self) -> bool {
        true
    }
    fn has_on_graduation(&self) -> bool {
        true
    }
    fn has_on_quote_set(&self) -> bool {
        true
    }
    fn has_on_backfill_token_create(&self) -> bool {
        false
    }
}

pub struct NoopCallbacks;

impl Callbacks for NoopCallbacks {
    fn has_on_token_create(&self) -> bool {
        false
    }
    fn has_on_tick(&self) -> bool {
        false
    }
    fn has_on_graduation(&self) -> bool {
        false
    }
    fn has_on_quote_set(&self) -> bool {
        false
    }
}

// ── Collector hooks ────────────────────────────────────────────────────

pub trait TickHooks {
    fn on_tick_emitted(&mut self, _tx_hash: &str) {}
    fn on_tick_buffered(&mut self, _row: &TickRow) {}
    /// Returning `Err` models JS callback exception swallowed by collector
    /// (`try { cb(len) } catch {}`); collector ignores the error.
    fn on_tick_buffer_high_watermark(&mut self, _len: usize) -> Result<(), String> {
        Ok(())
    }
}

pub struct NoopHooks;

impl TickHooks for NoopHooks {}
