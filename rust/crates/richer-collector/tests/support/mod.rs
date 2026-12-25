#![allow(dead_code)]

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::rc::Rc;

use richer_collector::quote_map::QuoteMapStreamHandle;
use richer_collector::sinks::*;
use richer_collector::types::TickRow;
use serde_json::Value;

// ── Logging ─────────────────────────────────────────────────────────────

pub fn logger() -> Rc<RecordingLogger> {
    Rc::new(RecordingLogger::new())
}

// ── Clock ───────────────────────────────────────────────────────────────

pub fn clock(now: f64) -> SharedClock {
    SharedClock::new(now)
}

// ── Fake DbClient ───────────────────────────────────────────────────────

pub struct MockDb {
    pub inserts: Vec<(String, Vec<Value>)>,
    pub upserts: Vec<(String, Vec<Value>, String, bool)>,
    pub selects: Vec<SelectQuery>,
    pub insert_error: Option<DbError>,
    pub insert_handler: Option<Box<dyn FnMut(&Value) -> Result<(), DbError>>>,
    pub upsert_error: Option<DbError>,
    pub upsert_handler: Option<Box<dyn FnMut(&[Value]) -> Result<(), DbError>>>,
    pub select_handler: Option<Box<dyn FnMut(&SelectQuery) -> Result<Vec<Value>, DbError>>>,
    pub select_queue: VecDeque<Result<Vec<Value>, DbError>>,
    pub fail_insert_after: Option<usize>,
    /// Optional async QuoteSet stream handle returned once by
    /// `start_quote_map_stream` (None keeps legacy synchronous loader).
    pub quote_stream: Option<QuoteMapStreamHandle>,
}

impl MockDb {
    pub fn new() -> Self {
        Self {
            inserts: Vec::new(),
            upserts: Vec::new(),
            selects: Vec::new(),
            insert_error: None,
            insert_handler: None,
            upsert_error: None,
            upsert_handler: None,
            select_handler: None,
            select_queue: VecDeque::new(),
            fail_insert_after: None,
            quote_stream: None,
        }
    }
}

impl DbClient for MockDb {
    fn insert(&mut self, table: &str, rows: &[Value]) -> Result<(), DbError> {
        if let Some(h) = self.insert_handler.as_mut() {
            for row in rows {
                h(row)?;
            }
            self.inserts.push((table.to_string(), rows.to_vec()));
            return Ok(());
        }
        if let Some(after) = self.fail_insert_after {
            if self.inserts.len() >= after {
                return Err(DbError::new("injected insert failure"));
            }
        }
        if let Some(e) = &self.insert_error {
            return Err(e.clone());
        }
        self.inserts.push((table.to_string(), rows.to_vec()));
        Ok(())
    }
    fn upsert(
        &mut self,
        table: &str,
        rows: &[Value],
        on_conflict: &str,
        ignore_duplicates: bool,
    ) -> Result<(), DbError> {
        self.upserts.push((
            table.to_string(),
            rows.to_vec(),
            on_conflict.to_string(),
            ignore_duplicates,
        ));
        if let Some(h) = self.upsert_handler.as_mut() {
            return h(rows);
        }
        if let Some(e) = &self.upsert_error {
            return Err(e.clone());
        }
        Ok(())
    }
    fn select(&mut self, query: &SelectQuery) -> Result<Vec<Value>, DbError> {
        self.selects.push(query.clone());
        if let Some(h) = self.select_handler.as_mut() {
            return h(query);
        }
        if let Some(r) = self.select_queue.pop_front() {
            return r;
        }
        Ok(Vec::new())
    }
    fn start_quote_map_stream(&mut self, _workers: usize) -> Option<QuoteMapStreamHandle> {
        self.quote_stream.take()
    }
}

// ── Fake ChainRpc ───────────────────────────────────────────────────────

pub struct MockRpc {
    pub helper_results: HashMap<String, VecDeque<Result<HelperTokenInfo, String>>>,
    pub tm2_results: HashMap<String, VecDeque<Result<Tm2TokenInfo, String>>>,
    pub pairs: HashMap<(String, String), Option<String>>,
    pub reserves: HashMap<String, (String, String)>,
    pub token0: HashMap<String, String>,
    pub pools: HashMap<(String, String, u32), Option<String>>,
    pub liquidity: HashMap<String, String>,
    pub slot0: HashMap<String, V3Slot0>,
    pub decimals: HashMap<String, f64>,
    pub amounts_out: VecDeque<Result<Vec<String>, String>>,
    pub amounts_out_pairs: HashMap<Vec<String>, Result<Vec<String>, String>>,
    pub block_number: Result<u64, String>,
    pub logs: VecDeque<Result<Vec<RawLog>, String>>,
    pub logs_by_range: HashMap<(u64, u64), Result<Vec<RawLog>, String>>,
    pub block_ts: HashMap<u64, Result<Option<f64>, String>>,
    pub block_ts_calls: Vec<u64>,
    pub helper_calls: Vec<(String, Option<u64>)>,
    // Optional per-call scripted queues (checked before the map lookups) so
    // tests can inject deferred markers at any V2 stage.
    pub pair_results: VecDeque<Result<Option<String>, String>>,
    pub reserves_results: VecDeque<Result<(String, String), String>>,
    pub token0_results: VecDeque<Result<String, String>>,
    pub decimals_results: VecDeque<Result<f64, String>>,
    // Role-specific backfill call counters (dual provider routing tests).
    pub quote_backfill_block_number_calls: usize,
    pub quote_backfill_logs_calls: Vec<(String, u64, u64, String)>,
    pub token_create_backfill_block_number_calls: usize,
    pub token_create_backfill_logs_calls: Vec<(Vec<String>, u64, u64, String)>,
    pub token_create_backfill_block_ts_calls: Vec<u64>,
    // Async (background) RPC hooks for M5 live non-blocking tests.
    pub async_quote_enabled: bool,
    pub async_quote_calls: Vec<(richer_collector::config::Platform, String, f64, f64)>,
    pub async_quote_done: VecDeque<(String, QuoteRateFetchOutcome)>,
    pub async_helper_enabled: bool,
    pub async_helper_calls: Vec<(String, Option<u64>)>,
    pub async_helper_done: VecDeque<(String, Result<Value, String>)>,
}

impl Default for MockRpc {
    fn default() -> Self {
        Self::new()
    }
}

impl MockRpc {
    pub fn new() -> Self {
        Self {
            helper_results: HashMap::new(),
            tm2_results: HashMap::new(),
            pairs: HashMap::new(),
            reserves: HashMap::new(),
            token0: HashMap::new(),
            pools: HashMap::new(),
            liquidity: HashMap::new(),
            slot0: HashMap::new(),
            decimals: HashMap::new(),
            amounts_out: VecDeque::new(),
            amounts_out_pairs: HashMap::new(),
            block_number: Ok(0),
            logs: VecDeque::new(),
            logs_by_range: HashMap::new(),
            block_ts: HashMap::new(),
            block_ts_calls: Vec::new(),
            helper_calls: Vec::new(),
            pair_results: VecDeque::new(),
            reserves_results: VecDeque::new(),
            token0_results: VecDeque::new(),
            decimals_results: VecDeque::new(),
            quote_backfill_block_number_calls: 0,
            quote_backfill_logs_calls: Vec::new(),
            token_create_backfill_block_number_calls: 0,
            token_create_backfill_logs_calls: Vec::new(),
            token_create_backfill_block_ts_calls: Vec::new(),
            async_quote_enabled: false,
            async_quote_calls: Vec::new(),
            async_quote_done: VecDeque::new(),
            async_helper_enabled: false,
            async_helper_calls: Vec::new(),
            async_helper_done: VecDeque::new(),
        }
    }
    pub fn push_helper(&mut self, token: &str, r: Result<HelperTokenInfo, String>) {
        self.helper_results
            .entry(token.to_string())
            .or_default()
            .push_back(r);
    }
    pub fn push_tm2(&mut self, token: &str, r: Result<Tm2TokenInfo, String>) {
        self.tm2_results
            .entry(token.to_string())
            .or_default()
            .push_back(r);
    }
}

impl ChainRpc for MockRpc {
    fn helper_get_token_info(
        &mut self,
        token: &str,
        block_tag: Option<u64>,
    ) -> Result<HelperTokenInfo, String> {
        self.helper_calls.push((token.to_string(), block_tag));
        match self.helper_results.get_mut(token).and_then(|q| q.pop_front()) {
            Some(r) => r,
            None => Err("no helper canned response".to_string()),
        }
    }
    fn tm2_token_infos(&mut self, token: &str) -> Result<Tm2TokenInfo, String> {
        match self.tm2_results.get_mut(token).and_then(|q| q.pop_front()) {
            Some(r) => r,
            None => Err("no tm2 canned response".to_string()),
        }
    }
    fn factory_get_pair(&mut self, token_a: &str, token_b: &str) -> Result<Option<String>, String> {
        if let Some(r) = self.pair_results.pop_front() {
            return r;
        }
        Ok(self
            .pairs
            .get(&(token_a.to_string(), token_b.to_string()))
            .cloned()
            .unwrap_or(None))
    }
    fn pair_reserves(&mut self, pair: &str) -> Result<(String, String), String> {
        if let Some(r) = self.reserves_results.pop_front() {
            return r;
        }
        self.reserves
            .get(pair)
            .cloned()
            .ok_or_else(|| "no reserves canned".to_string())
    }
    fn pair_token0(&mut self, pair: &str) -> Result<String, String> {
        if let Some(r) = self.token0_results.pop_front() {
            return r;
        }
        self.token0
            .get(pair)
            .cloned()
            .ok_or_else(|| "no token0 canned".to_string())
    }
    fn v3_factory_get_pool(
        &mut self,
        token_a: &str,
        token_b: &str,
        fee: u32,
    ) -> Result<Option<String>, String> {
        Ok(self
            .pools
            .get(&(token_a.to_string(), token_b.to_string(), fee))
            .cloned()
            .unwrap_or(None))
    }
    fn v3_liquidity(&mut self, pool: &str) -> Result<String, String> {
        self.liquidity
            .get(pool)
            .cloned()
            .ok_or_else(|| "no liquidity canned".to_string())
    }
    fn v3_slot0_token0(&mut self, pool: &str) -> Result<V3Slot0, String> {
        self.slot0
            .get(pool)
            .cloned()
            .ok_or_else(|| "no slot0 canned".to_string())
    }
    fn erc20_decimals(&mut self, token: &str) -> Result<f64, String> {
        if let Some(r) = self.decimals_results.pop_front() {
            return r;
        }
        self.decimals
            .get(token)
            .cloned()
            .ok_or_else(|| "no decimals canned".to_string())
    }
    fn router_get_amounts_out(
        &mut self,
        amount_in: &str,
        path: &[String],
    ) -> Result<Vec<String>, String> {
        let key = format!("{}|{}", amount_in, path.join(","));
        let key_path: Vec<String> = std::iter::once(key).collect();
        if let Some(r) = self.amounts_out_pairs.get(&key_path) {
            return r.clone();
        }
        match self.amounts_out.pop_front() {
            Some(r) => r,
            None => Err("no amounts_out canned".to_string()),
        }
    }
    fn get_block_number(&mut self) -> Result<u64, String> {
        self.block_number.clone()
    }
    fn get_logs(
        &mut self,
        _addresses: &[String],
        from_block: u64,
        to_block: u64,
        _topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        if let Some(r) = self.logs_by_range.get(&(from_block, to_block)) {
            return r.clone();
        }
        match self.logs.pop_front() {
            Some(r) => r,
            None => Ok(Vec::new()),
        }
    }
    fn get_block_timestamp_sec(&mut self, block: u64) -> Result<Option<f64>, String> {
        self.block_ts_calls.push(block);
        match self.block_ts.get(&block) {
            Some(r) => r.clone(),
            None => Err("no block ts canned".to_string()),
        }
    }
    fn quote_backfill_block_number(&mut self) -> Result<u64, String> {
        self.quote_backfill_block_number_calls += 1;
        self.get_block_number()
    }
    fn quote_backfill_get_logs_single(
        &mut self,
        address: &str,
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        self.quote_backfill_logs_calls
            .push((address.to_string(), from_block, to_block, topic0.to_string()));
        self.get_logs(&[address.to_string()], from_block, to_block, topic0)
    }
    fn token_create_backfill_block_number(&mut self) -> Result<u64, String> {
        self.token_create_backfill_block_number_calls += 1;
        self.get_block_number()
    }
    fn token_create_backfill_get_logs(
        &mut self,
        addresses: &[String],
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        self.token_create_backfill_logs_calls.push((
            addresses.to_vec(),
            from_block,
            to_block,
            topic0.to_string(),
        ));
        self.get_logs(addresses, from_block, to_block, topic0)
    }
    fn token_create_backfill_block_timestamp_sec(
        &mut self,
        block: u64,
    ) -> Result<Option<f64>, String> {
        self.token_create_backfill_block_ts_calls.push(block);
        self.get_block_timestamp_sec(block)
    }
    fn enqueue_quote_rate_fetch(
        &mut self,
        platform: richer_collector::config::Platform,
        quote: &str,
        bnb_usd: f64,
        min_wbnb: f64,
        _decimals_snapshot: &[(String, f64)],
    ) -> Option<String> {
        if !self.async_quote_enabled {
            return None;
        }
        self.async_quote_calls
            .push((platform, quote.to_string(), bnb_usd, min_wbnb));
        Some(format!("__test_async_quote_{}", self.async_quote_calls.len()))
    }
    fn drain_quote_rate_fetches(&mut self) -> Vec<(String, QuoteRateFetchOutcome)> {
        self.async_quote_done.drain(..).collect()
    }
    fn enqueue_helper_token_quote(
        &mut self,
        token: &str,
        block_tag: Option<u64>,
    ) -> Option<String> {
        if !self.async_helper_enabled {
            return None;
        }
        self.async_helper_calls.push((token.to_string(), block_tag));
        Some(format!("__test_async_helper_{}", self.async_helper_calls.len()))
    }
    fn drain_helper_token_quotes(&mut self) -> Vec<(String, Result<Value, String>)> {
        self.async_helper_done.drain(..).collect()
    }
}

// ── Recording sinks ─────────────────────────────────────────────────────

#[derive(Default)]
pub struct RecordingCallbacks {
    pub token_create: Vec<Value>,
    pub tick: Vec<Value>,
    pub graduation: Vec<Value>,
    pub quote_set: Vec<Value>,
    pub backfill: Vec<Value>,
    pub events: Vec<(String, Value)>,
    pub enable_token_create: bool,
    pub enable_tick: bool,
    pub enable_graduation: bool,
    pub enable_quote_set: bool,
    pub enable_backfill: bool,
}

impl Callbacks for RecordingCallbacks {
    fn on_token_create(&mut self, info: &Value) {
        self.token_create.push(info.clone());
        self.events.push(("onTokenCreate".to_string(), info.clone()));
    }
    fn on_tick(&mut self, info: &Value) {
        self.tick.push(info.clone());
        self.events.push(("onTick".to_string(), info.clone()));
    }
    fn on_graduation(&mut self, info: &Value) {
        self.graduation.push(info.clone());
        self.events.push(("onGraduation".to_string(), info.clone()));
    }
    fn on_quote_set(&mut self, info: &Value) {
        self.quote_set.push(info.clone());
        self.events.push(("onQuoteSet".to_string(), info.clone()));
    }
    fn on_backfill_token_create(&mut self, info: &Value) {
        self.backfill.push(info.clone());
        self.events.push(("onBackfillTokenCreate".to_string(), info.clone()));
    }
    fn has_on_token_create(&self) -> bool {
        self.enable_token_create
    }
    fn has_on_tick(&self) -> bool {
        self.enable_tick
    }
    fn has_on_graduation(&self) -> bool {
        self.enable_graduation
    }
    fn has_on_quote_set(&self) -> bool {
        self.enable_quote_set
    }
    fn has_on_backfill_token_create(&self) -> bool {
        self.enable_backfill
    }
}

#[derive(Default, Clone)]
pub struct RecordingHooks {
    pub emitted: Rc<RefCell<Vec<String>>>,
    pub buffered: Rc<RefCell<Vec<TickRow>>>,
    pub hwm: Rc<RefCell<Vec<usize>>>,
    pub events: Rc<RefCell<Vec<(String, Value)>>>,
}

impl TickHooks for RecordingHooks {
    fn on_tick_emitted(&mut self, tx_hash: &str) {
        self.emitted.borrow_mut().push(tx_hash.to_string());
        self.events
            .borrow_mut()
            .push(("onTickEmitted".to_string(), Value::String(tx_hash.to_string())));
    }
    fn on_tick_buffered(&mut self, row: &TickRow) {
        self.buffered.borrow_mut().push(row.clone());
        self.events.borrow_mut().push((
            "onTickBuffered".to_string(),
            row.to_json(),
        ));
    }
    fn on_tick_buffer_high_watermark(&mut self, len: usize) -> Result<(), String> {
        self.hwm.borrow_mut().push(len);
        self.events
            .borrow_mut()
            .push(("onTickBufferHighWatermark".to_string(), Value::from(len as i64)));
        Ok(())
    }
}

#[derive(Default)]
pub struct RecordingLatency {
    pub ticks: Vec<LatencyRecord>,
}

pub struct LatencyRecord {
    pub token: String,
    pub block_time_ms: f64,
    pub ws_log_at: Option<f64>,
    pub emit_at: f64,
    pub platform: &'static str,
}

impl LatencySink for RecordingLatency {
    fn note_tick(&mut self, tick: &LatencyTick) {
        self.ticks.push(LatencyRecord {
            token: tick.token.clone(),
            block_time_ms: tick.block_time_ms,
            ws_log_at: tick.ws_log_at,
            emit_at: tick.emit_at,
            platform: tick.platform,
        });
    }
}

pub type TickLog = (
    String, // phase: process/apply
    Value,
);

pub struct RecordingFactor {
    pub registers: Vec<(String, FaRegisterInfo)>,
    pub process_ticks: Vec<(Value, bool)>,
    pub wallet_ticks: Vec<(Value, bool)>,
    pub launch_prices: Vec<(String, f64)>,
    pub process_results: VecDeque<Option<FaResult>>,
    pub wallet_results: VecDeque<Option<FaResult>>,
    pub events: Vec<(String, Value)>,
    pub default_outlier: bool,
}

impl RecordingFactor {
    pub fn new() -> Self {
        Self {
            registers: Vec::new(),
            process_ticks: Vec::new(),
            wallet_ticks: Vec::new(),
            launch_prices: Vec::new(),
            process_results: VecDeque::new(),
            wallet_results: VecDeque::new(),
            events: Vec::new(),
            default_outlier: false,
        }
    }
}

impl FactorSink for RecordingFactor {
    fn register_token(&mut self, token: &str, info: &FaRegisterInfo) {
        self.registers.push((token.to_string(), info.clone()));
        self.events.push((
            "registerToken".to_string(),
            serde_json::json!({
                "token": token,
                "createdAtMs": info.created_at_ms,
                "totalSupply": info.total_supply,
                "name": info.name,
                "symbol": info.symbol,
                "creatorAddress": info.creator_address,
                "createTxHash": info.create_tx_hash,
                "platform": info.platform,
            }),
        ));
    }
    fn process_tick(&mut self, tick: &FaTick, defer_wallet: bool) -> Option<FaResult> {
        self.process_ticks
            .push((tick.to_json_value(), defer_wallet));
        self.events.push((
            "processTick".to_string(),
            serde_json::json!({"tick": tick.to_json_value(), "opts": {"deferWallet": defer_wallet}}),
        ));
        match self.process_results.pop_front() {
            Some(r) => r,
            None => Some(FaResult {
                price_outlier: self.default_outlier,
                price_accepted: !self.default_outlier,
            }),
        }
    }
    fn apply_wallet_tick(
        &mut self,
        tick: &FaWalletTick,
        include_quote_token: bool,
    ) -> Option<FaResult> {
        self.wallet_ticks
            .push((tick.to_json_value(include_quote_token), include_quote_token));
        self.events.push((
            "applyWalletTick".to_string(),
            tick.to_json_value(include_quote_token),
        ));
        match self.wallet_results.pop_front() {
            Some(r) => r,
            None => Some(FaResult {
                price_outlier: false,
                price_accepted: true,
            }),
        }
    }
    fn set_launch_price_bnb(&mut self, token: &str, p0: f64) {
        self.launch_prices.push((token.to_string(), p0));
        self.events.push((
            "setLaunchPriceBnb".to_string(),
            serde_json::json!({"token": token, "p0": p0}),
        ));
    }
}

#[derive(Default)]
pub struct RecordingPool {
    pub tokens: HashMap<String, bool>,
    pub added: Vec<TokenPoolAddInfo>,
    pub price_updates: Vec<(String, String, f64, f64)>,
    pub add_result: bool,
}

impl TokenPoolSink for RecordingPool {
    fn get_token(&mut self, token: &str, _chain: &str) -> bool {
        *self.tokens.get(token).unwrap_or(&false)
    }
    fn add_token(&mut self, info: &TokenPoolAddInfo) -> bool {
        self.added.push(info.clone());
        self.tokens.insert(info.token.clone(), true);
        self.add_result
    }
    fn update_price(&mut self, token: &str, chain: &str, price_usd: f64, received_at_ms: f64) {
        self.price_updates
            .push((token.to_string(), chain.to_string(), price_usd, received_at_ms));
    }
}

// ── ABI encoding helpers for building log data in tests ─────────────────

pub fn pad_u256(hex_or_dec: &str) -> String {
    let dec = if let Some(h) = hex_or_dec.strip_prefix("0x") {
        let mut v = 0u128;
        for c in h.chars() {
            v = v * 16 + c.to_digit(16).unwrap() as u128;
        }
        v.to_string()
    } else {
        hex_or_dec.to_string()
    };
    let mut digits = dec;
    let mut out = Vec::new();
    loop {
        let mut rem = 0u128;
        let mut next = String::new();
        for c in digits.chars() {
            let cur = rem * 10 + (c as u32 - '0' as u32) as u128;
            let d = cur / 16;
            rem = cur % 16;
            if !next.is_empty() || d != 0 {
                next.push(std::char::from_digit(d as u32, 16).unwrap());
            }
        }
        let ch = std::char::from_digit(rem as u32, 16).unwrap();
        out.push(ch);
        digits = next;
        if digits.is_empty() {
            break;
        }
    }
    let s: String = out.iter().rev().collect();
    format!("{:0>64}", s)
}

pub fn pad_addr(addr: &str) -> String {
    let a = addr.trim_start_matches("0x").to_lowercase();
    format!("{:0>64}", a)
}

pub fn abi_word_addr(addr: &str) -> String {
    pad_addr(addr)
}

pub fn abi_encode_uints(vals: &[&str]) -> String {
    vals.iter().map(|v| pad_u256(v)).collect()
}

pub fn abi_encode_addr(a: &str) -> String {
    pad_addr(a)
}

/// Encode a single dynamic string arg tuple starting at offset base_words*32.
pub fn abi_string_tail(s: &str) -> String {
    let bytes = s.as_bytes();
    let len_hex = pad_u256(&format!("{}", bytes.len()));
    let mut hex = String::new();
    for b in bytes {
        hex.push_str(&format!("{:02x}", b));
    }
    while hex.len() % 64 != 0 {
        hex.push('0');
    }
    format!("{}{}", len_hex, hex)
}

// ── Mock WS transport ───────────────────────────────────────────────────

#[derive(Clone, Default)]
pub struct WsRec {
    pub connects: Rc<RefCell<Vec<String>>>,
    pub pings: Rc<RefCell<Vec<f64>>>,
    pub closes: Rc<RefCell<usize>>,
    pub terminates: Rc<RefCell<usize>>,
    pub sends: Rc<RefCell<Vec<String>>>,
}

pub struct MockWs {
    pub rec: WsRec,
}

impl MockWs {
    pub fn new() -> (Self, WsRec) {
        let rec = WsRec::default();
        (Self { rec: rec.clone() }, rec)
    }
}

impl WsTransport for MockWs {
    fn connect(&mut self, url: &str) {
        self.rec.connects.borrow_mut().push(url.to_string());
    }
    fn send_text(&mut self, text: &str) {
        self.rec.sends.borrow_mut().push(text.to_string());
    }
    fn ping(&mut self) {
        self.rec.pings.borrow_mut().push(0.0);
    }
    fn close(&mut self) {
        *self.rec.closes.borrow_mut() += 1;
    }
    fn terminate(&mut self) {
        *self.rec.terminates.borrow_mut() += 1;
    }
}

// ── Event log encoders ──────────────────────────────────────────────────

pub fn pad_hex_u256(v: u128) -> String {
    format!("{:064x}", v)
}

pub fn pad_addr_u(addr: &str) -> String {
    format!("{:0>64}", addr.trim_start_matches("0x").to_lowercase())
}

/// Encode FM TokenPurchase/TokenSale 8-tuple.
pub fn fm_trade_data(token: &str, trader: &str, price_wei: &str, amount_wei: &str, cost_wei: &str, offers_wei: &str, funds_wei: &str) -> String {
    let mut s = String::from("0x");
    s.push_str(&pad_addr_u(token));
    s.push_str(&pad_addr_u(trader));
    s.push_str(&pad_u256(price_wei));
    s.push_str(&pad_u256(amount_wei));
    s.push_str(&pad_u256(cost_wei));
    s.push_str(&pad_u256("0"));
    s.push_str(&pad_u256(offers_wei));
    s.push_str(&pad_u256(funds_wei));
    s
}

pub fn fm_liq_data(token: &str, offers_wei: &str, quote: &str, funds_wei: &str) -> String {
    let mut s = String::from("0x");
    s.push_str(&pad_addr_u(token));
    s.push_str(&pad_u256(offers_wei));
    s.push_str(&pad_addr_u(quote));
    s.push_str(&pad_u256(funds_wei));
    s
}

pub fn fm_create_data(token: &str, symbol: &str, total_supply_wei: &str) -> String {
    let creator = pad_addr_u("0x1111111111111111111111111111111111111111");
    let tok = pad_addr_u(token);
    let req = pad_u256("7");
    let total = pad_u256(total_supply_wei);
    let s1_tail = abi_string_tail(symbol);
    let s1_bytes = s1_tail.len() / 2;
    let off2 = 8 * 32 + s1_bytes;
    let s2_tail = abi_string_tail(symbol);
    let mut data = String::new();
    data.push_str(&creator);
    data.push_str(&tok);
    data.push_str(&req);
    data.push_str(&pad_u256(&format!("{}", 8 * 32)));
    data.push_str(&pad_u256(&format!("{}", off2)));
    data.push_str(&total);
    data.push_str(&pad_u256("0"));
    data.push_str(&pad_u256("0"));
    data.push_str(&s1_tail);
    data.push_str(&s2_tail);
    format!("0x{}", data)
}

pub fn fl_create_data(token: &str, symbol: &str, event_ts: &str, nonce: &str) -> String {
    let creator = pad_addr_u("0x2222222222222222222222222222222222222222");
    let tok = pad_addr_u(token);
    let mut data = String::new();
    data.push_str(&pad_u256(event_ts));
    data.push_str(&creator);
    data.push_str(&pad_u256(nonce));
    data.push_str(&tok);
    let t1 = abi_string_tail(symbol);
    let off_b = 7 * 32 + t1.len() / 2;
    let t2 = abi_string_tail(symbol);
    let off_c = off_b + t2.len() / 2;
    let t3 = abi_string_tail("ipfs://meta");
    data.push_str(&pad_u256(&format!("{}", 7 * 32)));
    data.push_str(&pad_u256(&format!("{}", off_b)));
    data.push_str(&pad_u256(&format!("{}", off_c)));
    data.push_str(&t1);
    data.push_str(&t2);
    data.push_str(&t3);
    format!("0x{}", data)
}

pub fn fl_trade_data(token: &str, trader: &str, amount_wei: &str, eth_wei: &str, post_price_wei: &str, ts: &str) -> String {
    let mut s = String::from("0x");
    s.push_str(&pad_u256(ts));
    s.push_str(&pad_addr_u(token));
    s.push_str(&pad_addr_u(trader));
    s.push_str(&pad_u256(amount_wei));
    s.push_str(&pad_u256(eth_wei));
    s.push_str(&pad_u256("0"));
    s.push_str(&pad_u256(post_price_wei));
    s
}

pub fn fl_launch_data(token: &str, pool: &str, amount_wei: &str, eth_wei: &str) -> String {
    let mut s = String::from("0x");
    s.push_str(&pad_addr_u(token));
    s.push_str(&pad_addr_u(pool));
    s.push_str(&pad_u256(amount_wei));
    s.push_str(&pad_u256(eth_wei));
    s
}

pub fn fl_quote_set_data(token: &str, quote: &str) -> String {
    format!("0x{}{}", pad_addr_u(token), pad_addr_u(quote))
}

/// Build a log JSON object.
pub fn log_json(address: &str, topic0: &str, data: &str, bn: u64, li: u64, tx: &str) -> Value {
    serde_json::json!({
        "address": address,
        "topics": [topic0],
        "data": data,
        "blockNumber": format!("0x{:x}", bn),
        "logIndex": format!("0x{:x}", li),
        "transactionHash": tx
    })
}

// ── Shared wrappers (keep Rc handles in tests) ──────────────────────────

pub struct SharedRpc(pub Rc<RefCell<MockRpc>>);
impl ChainRpc for SharedRpc {
    fn helper_get_token_info(&mut self, token: &str, block_tag: Option<u64>) -> Result<HelperTokenInfo, String> {
        self.0.borrow_mut().helper_get_token_info(token, block_tag)
    }
    fn tm2_token_infos(&mut self, token: &str) -> Result<Tm2TokenInfo, String> {
        self.0.borrow_mut().tm2_token_infos(token)
    }
    fn factory_get_pair(&mut self, a: &str, b: &str) -> Result<Option<String>, String> {
        self.0.borrow_mut().factory_get_pair(a, b)
    }
    fn pair_reserves(&mut self, pair: &str) -> Result<(String, String), String> {
        self.0.borrow_mut().pair_reserves(pair)
    }
    fn pair_token0(&mut self, pair: &str) -> Result<String, String> {
        self.0.borrow_mut().pair_token0(pair)
    }
    fn v3_factory_get_pool(&mut self, a: &str, b: &str, fee: u32) -> Result<Option<String>, String> {
        self.0.borrow_mut().v3_factory_get_pool(a, b, fee)
    }
    fn v3_liquidity(&mut self, pool: &str) -> Result<String, String> {
        self.0.borrow_mut().v3_liquidity(pool)
    }
    fn v3_slot0_token0(&mut self, pool: &str) -> Result<V3Slot0, String> {
        self.0.borrow_mut().v3_slot0_token0(pool)
    }
    fn erc20_decimals(&mut self, token: &str) -> Result<f64, String> {
        self.0.borrow_mut().erc20_decimals(token)
    }
    fn router_get_amounts_out(&mut self, amount_in: &str, path: &[String]) -> Result<Vec<String>, String> {
        self.0.borrow_mut().router_get_amounts_out(amount_in, path)
    }
    fn get_block_number(&mut self) -> Result<u64, String> {
        self.0.borrow_mut().get_block_number()
    }
    fn get_logs(&mut self, addrs: &[String], from: u64, to: u64, topic0: &str) -> Result<Vec<RawLog>, String> {
        self.0.borrow_mut().get_logs(addrs, from, to, topic0)
    }
    fn get_block_timestamp_sec(&mut self, block: u64) -> Result<Option<f64>, String> {
        self.0.borrow_mut().get_block_timestamp_sec(block)
    }
    fn quote_backfill_block_number(&mut self) -> Result<u64, String> {
        self.0.borrow_mut().quote_backfill_block_number()
    }
    fn quote_backfill_get_logs_single(
        &mut self,
        address: &str,
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        self.0
            .borrow_mut()
            .quote_backfill_get_logs_single(address, from_block, to_block, topic0)
    }
    fn token_create_backfill_block_number(&mut self) -> Result<u64, String> {
        self.0.borrow_mut().token_create_backfill_block_number()
    }
    fn token_create_backfill_get_logs(
        &mut self,
        addresses: &[String],
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        self.0
            .borrow_mut()
            .token_create_backfill_get_logs(addresses, from_block, to_block, topic0)
    }
    fn token_create_backfill_block_timestamp_sec(
        &mut self,
        block: u64,
    ) -> Result<Option<f64>, String> {
        self.0
            .borrow_mut()
            .token_create_backfill_block_timestamp_sec(block)
    }
    fn enqueue_quote_rate_fetch(
        &mut self,
        platform: richer_collector::config::Platform,
        quote: &str,
        bnb_usd: f64,
        min_wbnb: f64,
        decimals_snapshot: &[(String, f64)],
    ) -> Option<String> {
        self.0.borrow_mut().enqueue_quote_rate_fetch(
            platform,
            quote,
            bnb_usd,
            min_wbnb,
            decimals_snapshot,
        )
    }
    fn drain_quote_rate_fetches(&mut self) -> Vec<(String, QuoteRateFetchOutcome)> {
        self.0.borrow_mut().drain_quote_rate_fetches()
    }
    fn enqueue_helper_token_quote(
        &mut self,
        token: &str,
        block_tag: Option<u64>,
    ) -> Option<String> {
        self.0.borrow_mut().enqueue_helper_token_quote(token, block_tag)
    }
    fn drain_helper_token_quotes(&mut self) -> Vec<(String, Result<Value, String>)> {
        self.0.borrow_mut().drain_helper_token_quotes()
    }
}

pub struct SharedDb(pub Rc<RefCell<MockDb>>);
impl DbClient for SharedDb {
    fn insert(&mut self, table: &str, rows: &[Value]) -> Result<(), DbError> {
        self.0.borrow_mut().insert(table, rows)
    }
    fn upsert(&mut self, table: &str, rows: &[Value], on_conflict: &str, ignore_duplicates: bool) -> Result<(), DbError> {
        self.0.borrow_mut().upsert(table, rows, on_conflict, ignore_duplicates)
    }
    fn select(&mut self, query: &SelectQuery) -> Result<Vec<Value>, DbError> {
        self.0.borrow_mut().select(query)
    }
    fn start_quote_map_stream(&mut self, workers: usize) -> Option<QuoteMapStreamHandle> {
        self.0.borrow_mut().start_quote_map_stream(workers)
    }
}

pub struct SharedFactor(pub Rc<RefCell<RecordingFactor>>);
impl FactorSink for SharedFactor {
    fn register_token(&mut self, token: &str, info: &FaRegisterInfo) {
        self.0.borrow_mut().register_token(token, info)
    }
    fn process_tick(&mut self, tick: &FaTick, defer_wallet: bool) -> Option<FaResult> {
        self.0.borrow_mut().process_tick(tick, defer_wallet)
    }
    fn apply_wallet_tick(&mut self, tick: &FaWalletTick, include_quote_token: bool) -> Option<FaResult> {
        self.0.borrow_mut().apply_wallet_tick(tick, include_quote_token)
    }
    fn set_launch_price_bnb(&mut self, token: &str, p0: f64) {
        self.0.borrow_mut().set_launch_price_bnb(token, p0)
    }
}

pub struct SharedPool(pub Rc<RefCell<RecordingPool>>);
impl TokenPoolSink for SharedPool {
    fn get_token(&mut self, token: &str, chain: &str) -> bool {
        self.0.borrow_mut().get_token(token, chain)
    }
    fn add_token(&mut self, info: &TokenPoolAddInfo) -> bool {
        self.0.borrow_mut().add_token(info)
    }
    fn update_price(&mut self, token: &str, chain: &str, price_usd: f64, received_at_ms: f64) {
        self.0.borrow_mut().update_price(token, chain, price_usd, received_at_ms)
    }
}

pub struct SharedCallbacks(pub Rc<RefCell<RecordingCallbacks>>);
impl Callbacks for SharedCallbacks {
    fn on_token_create(&mut self, info: &Value) { self.0.borrow_mut().on_token_create(info) }
    fn on_tick(&mut self, info: &Value) { self.0.borrow_mut().on_tick(info) }
    fn on_graduation(&mut self, info: &Value) { self.0.borrow_mut().on_graduation(info) }
    fn on_quote_set(&mut self, info: &Value) { self.0.borrow_mut().on_quote_set(info) }
    fn on_backfill_token_create(&mut self, info: &Value) { self.0.borrow_mut().on_backfill_token_create(info) }
    fn has_on_token_create(&self) -> bool { self.0.borrow().has_on_token_create() }
    fn has_on_tick(&self) -> bool { self.0.borrow().has_on_tick() }
    fn has_on_graduation(&self) -> bool { self.0.borrow().has_on_graduation() }
    fn has_on_quote_set(&self) -> bool { self.0.borrow().has_on_quote_set() }
    fn has_on_backfill_token_create(&self) -> bool { self.0.borrow().has_on_backfill_token_create() }
}

pub struct SharedLatency(pub Rc<RefCell<Vec<LatencyRecord>>>);
impl LatencySink for SharedLatency {
    fn note_tick(&mut self, tick: &LatencyTick) {
        self.0.borrow_mut().push(LatencyRecord {
            token: tick.token.clone(),
            block_time_ms: tick.block_time_ms,
            ws_log_at: tick.ws_log_at,
            emit_at: tick.emit_at,
            platform: tick.platform,
        });
    }
}
