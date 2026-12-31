//! Shared FM/FL collector state machine (spec §1–§6, §10.5).
//!
//! Single implementation parameterized by [`Platform`]; per-platform differences
//! follow spec §5.8 exactly.

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::rc::Rc;

use indexmap::{IndexMap, IndexSet};
use richer_core::jsnum;
use serde_json::{json, Map, Value};

use crate::config::{
    resolve_ankr_http_from_env, CollectorConfig, EnvConfig, Platform,
    BSC_DATASEED_RPC_URL, FLAP_TOTAL_SUPPLY, HEARTBEAT_INTERVAL_MS, PENDING_LOG_MAX_WAIT_MS,
    QUOTE_SET_BACKFILL_CHUNK, WBNB_BSC, ZERO_ADDRESS,
};
use crate::event_decode::{
    decode_fl_launch, decode_fl_quote_set, decode_fl_trade, decode_fm_liq, decode_fm_trade,
    decode_fm_trade_stop, decode_stash_token, parse_fl_token_created_info,
    parse_fm_token_create_info,
};
use crate::quote_map::QuoteMapStreamMsg;
use crate::quote_rate::{
    fetch_quote_rate_from_rpc, fetch_quote_rate_from_rpc_after_v2, fetch_quote_rate_multihop,
    fetch_quote_rate_v2, fetch_quote_rate_v2_after_pair, fetch_quote_rate_v3, p0_bnb,
    quote_fetch_begin, quote_fetch_resume, ConversionDecision, QuoteFetchProgress,
    QuoteFetchState, QuoteRateCache,
};
use crate::router_events::{
    extract_router_event_users, router_event_subscription, RouterDecodeError,
};
use crate::sinks::{
    Callbacks, ChainRpc, Clock, DbClient, DbError, FactorSink, FaRegisterInfo, FaResult, FaTick,
    FaWalletTick, LatencySink, LatencyTick, Logger, TickHooks, TokenPoolAddInfo, TokenPoolSink,
    WsEvent, WsTransport, NoopHooks, NoopLatency, UnavailableChainRpc, WS_CONNECTING, WS_OPEN,
};
use crate::tick_ring::TokenRing;
use crate::timer_trace::TimerTrace;
use crate::token_create_backfill::{backfill_missed_token_creates_with, BackfillOpts};
use crate::topic0::{
    fl_event_name, fl_topic0_lookup, fl_whitelist_topics, fm_event_name, fm_topic0_lookup,
    fm_whitelist_topics, FlEvent, FmEvent, FL_TOKEN_QUOTE_SET_TOPIC0, FL_TOKEN_CREATED_TOPIC0,
    FM_TOKEN_CREATE_TOPIC0,
};
use crate::types::{
    f64_json, format_ether_f64, format_ether_str, iso_from_ms, js_max2, js_num_to_string,
    js_number_of, js_number_to_hex, js_string_of, obj_json, opt_f64_json, opt_str_json,
    parse_int_hex, truthy, CollectorError, DecodedTick, TickRow,
};

// ── Dependencies bundle ────────────────────────────────────────────────

pub struct CollectorDeps {
    pub clock: Rc<dyn Clock>,
    pub logger: Rc<dyn Logger>,
    pub ws: Box<dyn WsTransport>,
    pub rpc: Box<dyn ChainRpc>,
    pub db: Option<Box<dyn DbClient>>,
    pub factor: Option<Box<dyn FactorSink>>,
    pub token_pool: Option<Box<dyn TokenPoolSink>>,
    pub callbacks: Box<dyn Callbacks>,
    pub hooks: Box<dyn TickHooks>,
    pub latency: Box<dyn LatencySink>,
    pub sleeper: Rc<dyn crate::sinks::Sleeper>,
}

impl CollectorDeps {
    pub fn minimal(clock: Rc<dyn Clock>, logger: Rc<dyn Logger>) -> Self {
        Self {
            clock,
            logger,
            ws: Box::new(crate::sinks::NoopWs),
            rpc: Box::new(UnavailableChainRpc),
            db: None,
            factor: None,
            token_pool: None,
            callbacks: Box::new(crate::sinks::NoopCallbacks),
            hooks: Box::new(NoopHooks),
            latency: Box::new(NoopLatency),
            sleeper: Rc::new(crate::sinks::ThreadSleeper),
        }
    }
}

/// Platform selector mirroring `_wsPlatforms` (with explicit gang fail-fast — OQ Q15).
pub fn resolve_collector_platforms(platform: &str) -> Result<Vec<Platform>, CollectorError> {
    match platform {
        "both" => Ok(vec![Platform::Fourmeme, Platform::Flap]),
        "flap" => Ok(vec![Platform::Flap]),
        "fourmeme" | "" => Ok(vec![Platform::Fourmeme]),
        "gang" => Err(CollectorError::UnsupportedPlatform("gang".to_string())),
        other => {
            if other.split(',').any(|p| p.trim() == "gang") {
                return Err(CollectorError::UnsupportedPlatform("gang".to_string()));
            }
            // Comma-separated platform lists (M5 `_wsPlatforms` equivalent):
            // only fourmeme/flap are valid; 'both' expands to fourmeme+flap.
            // JS `resolvePlatforms` treats any other (unknown) platform value
            // as the legacy default `['fourmeme']`; keep the same explicit
            // fallback when the whole string is not a known/comma-known list
            // (QA M5 N8, documented + tested).
            let parts: Vec<&str> = other
                .split(',')
                .map(|p| p.trim())
                .filter(|p| !p.is_empty())
                .collect();
            let all_known = !parts.is_empty()
                && parts
                    .iter()
                    .all(|p| matches!(*p, "fourmeme" | "flap" | "both"));
            if !all_known {
                return Ok(vec![Platform::Fourmeme]);
            }
            let mut out: Vec<Platform> = Vec::new();
            for p in parts {
                match p {
                    "fourmeme" | "both" => {
                        if !out.contains(&Platform::Fourmeme) {
                            out.push(Platform::Fourmeme);
                        }
                        if p == "both" && !out.contains(&Platform::Flap) {
                            out.push(Platform::Flap);
                        }
                    }
                    "flap" => {
                        if !out.contains(&Platform::Flap) {
                            out.push(Platform::Flap);
                        }
                    }
                    _ => {}
                }
            }
            Ok(out)
        }
    }
}

/// Reject gang explicitly at collector construction entry.
pub fn reject_gang_platform(platform: &str) -> Result<(), CollectorError> {
    if platform == "gang" || platform.split(',').any(|p| p.trim() == "gang") {
        Err(CollectorError::UnsupportedPlatform("gang".to_string()))
    } else {
        Ok(())
    }
}

// ── Stats ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Default)]
pub struct CollectorStats {
    pub start_time: Option<f64>,
    pub last_message_at: Option<f64>,
    pub heads_received: i64,
    pub logs_received: i64,
    pub wss_rpc_requests: i64,
    pub wss_rpc_errors: i64,
    pub create_decoded: i64,
    pub purchase_decoded: i64,
    pub sale_decoded: i64,
    pub liquidity_added: i64,
    pub trade_stop: i64,
    pub unknown_events: i64,
    pub decode_failed: i64,
    pub duplicate_ticks: i64,
    pub tokens_added_to_pool: i64,
    pub pool_updates: i64,
    pub pending_logs_resolved: i64,
    pub pending_logs_fallback_rpc: i64,
    pub pending_wait_count: i64,
    pub pending_wait_ms_sum: f64,
    pub pending_wait_ms_max: f64,
    pub token_quote_await_count: i64,
    pub token_quote_await_ms_sum: f64,
    pub token_quote_await_ms_max: f64,
    pub ticks_buffered: i64,
    pub ticks_written: i64,
    pub ticks_flush_failed: i64,
    pub tick_buffer_high_watermark_peak: i64,
    pub tick_buffer_high_watermark_alerts: i64,
    pub bnb_usd_updates: i64,
    pub quote_token_queried: i64,
    pub quote_token_query_failed: i64,
    pub quote_token_query_retried: i64,
    pub quote_token_not_visible: i64,
    pub quote_converted: i64,
    pub quote_rate_unavailable: i64,
    pub non_bnb_quote_skipped: i64,
    pub reconnects: i64,
    pub router_events: i64,
    pub router_event_users: i64,
    pub ring_tokens: i64,
    pub ring_swept: i64,
    pub ring_partial_pulls: i64,
    // flap-specific
    pub token_created: i64,
    pub token_bought: i64,
    pub token_sold: i64,
    pub launched_to_dex: i64,
    pub quote_set_events: i64,
    pub v2_dust_pair_downgraded: i64,
    pub quote_set_backfilled: i64,
    pub quote_set_persist_loaded: i64,
    pub pending_during_backfill: i64,
    pub pending_backfill_flushed: i64,
    pub pending_backfill_dropped: i64,
    pub session_bypass_during_backfill: i64,
    pub quote_conversion_await_count: i64,
    pub quote_conversion_await_ms_sum: f64,
    pub quote_conversion_await_ms_max: f64,
}

#[derive(Debug, Clone)]
struct PendingLog {
    log_entry: Value,
    block_number: f64,
    received_at: f64,
    rpc_requested: bool,
}

#[derive(Debug, Clone)]
struct PendingBackfill {
    log_entry: Value,
    block_time_sec: f64,
}

/// Incremental QuoteSet persistence-map load state (M5 B1 async stream).
struct QuoteMapStreamState {
    rx: std::sync::mpsc::Receiver<QuoteMapStreamMsg>,
    raw_rows: i64,
    valid_rows: i64,
    max_block: Option<f64>,
    /// Previous retry delay for 30s→60s→…→300s backoff escalation (same
    /// semantics as the synchronous backfill path; 0 on first attempt).
    retry_delay_ms: f64,
}

/// Production async stream workers + per-pump drain cap (keeps pump bounded).
const QUOTE_MAP_STREAM_WORKERS: usize = 16;
const QUOTE_MAP_STREAM_BATCHES_PER_POLL: usize = 8;

#[derive(Debug, Clone)]
struct RpcPending {
    method: String,
    timeout_at: f64,
}

#[derive(Debug, Clone)]
struct PendingMeta {
    decoded: DecodedTick,
    price_usd: Option<f64>,
    price_fa: Option<FaResult>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct UpsertResult {
    written: usize,
    failed: usize,
}

#[derive(Clone)]
struct PendingFmTrade {
    token: String,
    trade_type: String,
    trader: String,
    price_bnb_raw: f64,
    token_amount: f64,
    bnb_amount_raw: f64,
    funds_bnb_raw: f64,
    offers: f64,
    block_number: f64,
    block_time_ms: f64,
    tx_hash: String,
    ws_log_at: Option<f64>,
    obj: Map<String, Value>,
}

#[derive(Clone)]
struct PendingFmGraduation {
    grad_token: String,
    funds_wei: String,
    offers_wei: String,
    block_number: f64,
    block_time_ms: f64,
    tx_hash: Option<String>,
}

#[derive(Clone)]
struct PendingFlGraduation {
    grad_token: String,
    dex_pool: String,
    token_amount_wei: String,
    eth_wei: String,
    block_number: f64,
    block_time_ms: f64,
    tx_hash: Option<String>,
}

#[derive(Clone)]
struct PendingFlTrade {
    token: String,
    trade_type: String,
    trader: String,
    price_raw: f64,
    bnb_raw: f64,
    token_amount: f64,
    block_number: f64,
    block_time_ms: f64,
    tx_hash: String,
    ws_log_at: Option<f64>,
    obj: Map<String, Value>,
}

enum TokenQuoteWaiter {
    Warm { started_at: f64 },
    FmTrade { trade: PendingFmTrade, started_at: f64 },
}

struct TokenQuoteState {
    token: String,
    block_tag: Option<u64>,
    attempt: f64,
    max_attempts: f64,
    retry_delay_ms: f64,
}

struct PendingTokenQuote {
    deferred_key: String,
    token: String,
    waiters: Vec<TokenQuoteWaiter>,
    state: Option<TokenQuoteState>,
}

enum QuoteRateWaiter {
    RefreshOnly,
    External(u64),
    FmTrade(PendingFmTrade),
    FlTrade(PendingFlTrade),
    FmGraduation { grad: PendingFmGraduation },
    FlGraduation { grad: PendingFlGraduation },
}

struct PendingQuoteRate {
    deferred_key: String,
    quote: String,
    waiters: Vec<QuoteRateWaiter>,
    state: Option<QuoteFetchState>,
}

/// JS `_fetchLaunchPriceBnb` awaits a fresh quote-rate read only to convert
/// `maxRaising` into launch price P0; production runs it on the background RPC
/// pool so FourMeme token creates never stall the pump loop.
struct PendingLaunchPriceQuote {
    deferred_key: String,
    token: String,
    max_raising_wei: String,
}

enum QuoteRateStart {
    Done(Option<f64>),
    Deferred {
        key: String,
        state: Option<QuoteFetchState>,
    },
}

enum TokenQuoteStart {
    Ready(Option<String>),
    Deferred {
        key: String,
        state: TokenQuoteState,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub enum QuoteConvBegin {
    Done(Option<f64>),
    Pending,
}

#[derive(Debug, Clone)]
struct WssBridgeCall {
    synth_key: String,
    method: String,
    params: Vec<Value>,
    timeout_ms: f64,
}

#[derive(Default)]
struct WssBridgeQueue {
    seq: u64,
    calls: Vec<WssBridgeCall>,
}

struct CollectorWssBridge {
    queue: Rc<RefCell<WssBridgeQueue>>,
}

impl crate::sender_resolver::WssRpcFn for CollectorWssBridge {
    fn call(
        &mut self,
        method: &str,
        params: &[Value],
        timeout_ms: f64,
    ) -> Result<Value, String> {
        let mut q = self.queue.borrow_mut();
        q.seq += 1;
        let synth = format!("__wss_core_{}", q.seq);
        q.calls.push(WssBridgeCall {
            synth_key: synth.clone(),
            method: method.to_string(),
            params: params.to_vec(),
            timeout_ms,
        });
        Err(format!("__deferred__:{}", synth))
    }
}

static NEXT_COLLECTOR_NAMESPACE: AtomicU64 = AtomicU64::new(1);

pub struct Collector {
    pub cfg: CollectorConfig,
    pub platform: Platform,

    clock: Rc<dyn Clock>,
    logger: Rc<dyn Logger>,
    ws: Box<dyn WsTransport>,
    rpc: Box<dyn ChainRpc>,
    db: Option<Box<dyn DbClient>>,
    factor: Option<Box<dyn FactorSink>>,
    token_pool: Option<Box<dyn TokenPoolSink>>,
    callbacks: Box<dyn Callbacks>,
    hooks: Box<dyn TickHooks>,
    latency: Box<dyn LatencySink>,
    sleeper: Rc<dyn crate::sinks::Sleeper>,

    pub stats: CollectorStats,

    ws_present: bool,
    ws_state: u8,
    head_sub_id: Option<String>,
    log_sub_id: Option<String>,
    router_event_sub_id: Option<String>,
    rpc_id: u64,
    block_time_requests: IndexMap<u64, f64>,
    rpc_pending: IndexMap<u64, RpcPending>,
    pub rpc_results: HashMap<u64, Result<Value, String>>,
    pub sent_frames: Vec<Value>,

    reconnect_delay: f64,
    reconnect_due: Option<f64>,
    ping_due: Option<f64>,
    heartbeat_due: Option<f64>,
    tick_flush_due: Option<f64>,
    bnb_usd_due: Option<f64>,
    pending_fallback_due: Option<f64>,
    quote_backfill_retry_due: Option<(f64, f64)>,

    block_times: IndexMap<i64, i64>,
    pending_logs: VecDeque<PendingLog>,
    log_arrivals: IndexMap<String, f64>,
    last_head_at: Option<f64>,
    processed_tick_keys: IndexSet<String>,

    pub tick_buffer: Vec<TickRow>,
    tick_flush_in_progress: bool,
    tick_buffer_high_watermark: bool,
    tick_last_alert_at: f64,

    pub ring: TokenRing,
    pub bnb_usd: f64,
    experiment_id: Option<String>,
    token_create_backfilled: bool,

    // FM quote state (kept on both platforms; only FM uses token_quote)
    token_quote: IndexMap<String, String>,
    token_create_block: IndexMap<String, f64>,
    quote_rates: QuoteRateCache,
    quote_decimals_cache: IndexMap<String, f64>,

    // FL quote-set state
    non_bnb_quote_tokens: IndexMap<String, String>,
    quote_set_blocks: IndexMap<String, (f64, f64)>,
    quote_backfilled: bool,
    quote_backfill_settled: bool,
    quote_map_stream: Option<QuoteMapStreamState>,
    quote_map_db_loaded: bool,
    quote_map_watermark: Option<f64>,
    pending_during_backfill: Vec<PendingBackfill>,
    session_created_tokens: IndexSet<String>,
    unknown_topic0_counts: IndexMap<String, i64>,

    pending_meta: HashMap<u64, PendingMeta>,
    unmatched_resolved: Vec<crate::sender_resolver::ResolvedRow>,
    next_entry_id: u64,
    /// Test/fixture stub overriding `_fetchQuoteRateFromRpc` (Q19 prewarm stub).
    pub quote_rate_stub: Option<Result<Option<f64>, String>>,
    /// Rust-first fixture harness extras: sequence/throw/calls matching JS
    /// monkeypatch semantics (`quote_rate_stub` op).
    pub quote_rate_stub_seq: Option<(Vec<Result<Option<f64>, String>>, usize)>,
    pub quote_rate_stub_throw: Option<String>,
    pub quote_rate_stub_calls: Vec<String>,
    entry_namespace: u64,
    timer_trace: Option<Rc<RefCell<TimerTrace>>>,
    timer_ids: HashMap<&'static str, u64>,
    pending_quote_rates: Vec<PendingQuoteRate>,
    pending_launch_price_quotes: Vec<PendingLaunchPriceQuote>,
    pending_token_quotes: Vec<PendingTokenQuote>,
    quote_conv_results: HashMap<u64, Option<f64>>,
    wss_bridge: Rc<RefCell<WssBridgeQueue>>,
    wss_bridge_active: IndexMap<u64, (String, String)>,
    wss_bridge_results: Vec<(String, Result<Value, String>)>,
    /// Re-entrancy guard for `poll_async_rpc_results` (token_quote retry path
    /// calls `pump_timers(None)` recursively while handling a completion).
    async_poll_active: bool,
}

impl Collector {
    pub fn new(
        platform: Platform,
        full_config: &Value,
        env: &EnvConfig,
        deps: CollectorDeps,
    ) -> Result<Self, CollectorError> {
        let cfg = CollectorConfig::from_full_config(platform, full_config, env)
            .map_err(CollectorError::Config)?;
        Ok(Self::with_config(platform, cfg, deps))
    }

    /// Explicitly reject gang before constructing anything (OQ Q15).
    pub fn from_platform_name(
        platform_name: &str,
        full_config: &Value,
        env: &EnvConfig,
        deps: CollectorDeps,
    ) -> Result<Self, CollectorError> {
        reject_gang_platform(platform_name)?;
        let platform = match platform_name {
            "flap" => Platform::Flap,
            "fourmeme" | "" => Platform::Fourmeme,
            _ => return Err(CollectorError::UnsupportedPlatform(platform_name.to_string())),
        };
        Self::new(platform, full_config, env, deps)
    }

    pub fn with_config(platform: Platform, cfg: CollectorConfig, deps: CollectorDeps) -> Self {
        let qr = &cfg.quote_rate;
        let quote_rates = QuoteRateCache::new(qr.ttl_ms, qr.stale_max_ms, qr.neg_ttl_ms);
        let reconnect_delay = cfg.reconnect.min_delay_ms;
        let ns = NEXT_COLLECTOR_NAMESPACE.fetch_add(1, Ordering::SeqCst);
        Self {
            cfg,
            platform,
            clock: deps.clock,
            logger: deps.logger,
            ws: deps.ws,
            rpc: deps.rpc,
            db: deps.db,
            factor: deps.factor,
            token_pool: deps.token_pool,
            callbacks: deps.callbacks,
            hooks: deps.hooks,
            latency: deps.latency,
            sleeper: deps.sleeper,
            stats: CollectorStats::default(),
            ws_present: false,
            ws_state: crate::sinks::WS_CLOSED,
            head_sub_id: None,
            log_sub_id: None,
            router_event_sub_id: None,
            rpc_id: 100,
            block_time_requests: IndexMap::new(),
            rpc_pending: IndexMap::new(),
            rpc_results: HashMap::new(),
            sent_frames: Vec::new(),
            reconnect_delay,
            reconnect_due: None,
            ping_due: None,
            heartbeat_due: None,
            tick_flush_due: None,
            bnb_usd_due: None,
            pending_fallback_due: None,
            quote_backfill_retry_due: None,
            block_times: IndexMap::new(),
            pending_logs: VecDeque::new(),
            log_arrivals: IndexMap::new(),
            last_head_at: None,
            processed_tick_keys: IndexSet::new(),
            tick_buffer: Vec::new(),
            tick_flush_in_progress: false,
            tick_buffer_high_watermark: false,
            tick_last_alert_at: 0.0,
            ring: TokenRing::new(),
            bnb_usd: 0.0,
            experiment_id: None,
            token_create_backfilled: false,
            token_quote: IndexMap::new(),
            token_create_block: IndexMap::new(),
            quote_rates,
            quote_decimals_cache: IndexMap::new(),
            non_bnb_quote_tokens: IndexMap::new(),
            quote_set_blocks: IndexMap::new(),
            quote_backfilled: false,
            quote_backfill_settled: true,
            quote_map_stream: None,
            quote_map_db_loaded: false,
            quote_map_watermark: None,
            pending_during_backfill: Vec::new(),
            session_created_tokens: IndexSet::new(),
            unknown_topic0_counts: IndexMap::new(),
            pending_meta: HashMap::new(),
            unmatched_resolved: Vec::new(),
            next_entry_id: ns.saturating_mul(1u64 << 32).max(1),
            entry_namespace: ns,
            quote_rate_stub: None,
            quote_rate_stub_seq: None,
            quote_rate_stub_throw: None,
            quote_rate_stub_calls: Vec::new(),
            timer_trace: None,
            timer_ids: HashMap::new(),
            pending_quote_rates: Vec::new(),
            pending_launch_price_quotes: Vec::new(),
            pending_token_quotes: Vec::new(),
            quote_conv_results: HashMap::new(),
            wss_bridge: Rc::new(RefCell::new(WssBridgeQueue::default())),
            wss_bridge_active: IndexMap::new(),
            wss_bridge_results: Vec::new(),
            async_poll_active: false,
        }
    }

    /// Resolve a WSS bridge RPC result and resume the suspended resolver item.
    fn handle_bridge_rpc_result(
        &mut self,
        id: u64,
        res: Result<Value, String>,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        let synth = match self.wss_bridge_active.shift_remove(&id) {
            Some((key, _method)) => key,
            None => {
                return;
            }
        };
        match resolver.as_deref_mut() {
            Some(r) => {
                r.complete_deferred(&synth, res);
                let rows = r.drain_resolved();
                self.apply_resolved_rows(rows);
                self.flush_wss_bridge(Some(&mut *r));
                let rows = r.drain_resolved();
                self.apply_resolved_rows(rows);
            }
            None => self.wss_bridge_results.push((synth, res)),
        }
    }

    /// Flush core-owned `attachWss` requests queued by resolver. Sends real
    /// `_rpcRequest` frames (starting the timeout timer) and drains any stored
    /// deferred results into the resolver.
    pub fn flush_wss_bridge(
        &mut self,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        let mut guard = 0usize;
        loop {
            guard += 1;
            if guard > 1000 {
                break;
            }
            if let Some(r) = resolver.as_deref_mut() {
                let results = std::mem::take(&mut self.wss_bridge_results);
                if !results.is_empty() {
                    for (key, res) in results {
                        r.complete_deferred(&key, res);
                    }
                    let rows = r.drain_resolved();
                    self.apply_resolved_rows(rows);
                }
            }
            let calls: Vec<WssBridgeCall> = {
                let mut q = self.wss_bridge.borrow_mut();
                std::mem::take(&mut q.calls)
            };
            if calls.is_empty() {
                // If resolver still has stored results only loop once more.
                if self.wss_bridge_results.is_empty() {
                    break;
                }
                continue;
            }
            for c in calls {
                match self.request_rpc(&c.method, Value::Array(c.params), c.timeout_ms) {
                    Ok(id) => {
                        self.wss_bridge_active
                            .insert(id, (c.synth_key, c.method));
                    }
                    Err(err) => {
                        self.wss_bridge_results.push((c.synth_key, Err(err)));
                    }
                }
            }
            // Errors may have stored results; loop to deliver them, but avoid
            // spinning forever when requests are awaiting wire responses.
            if self.wss_bridge_results.is_empty() {
                break;
            }
        }
    }

    pub fn set_timer_trace(&mut self, trace: Rc<RefCell<TimerTrace>>) {
        self.timer_trace = Some(trace);
    }

    fn trace_schedule(&mut self, slot: &'static str, kind: &'static str, delay_ms: f64, due_ms: f64) {
        if let Some(tr) = &self.timer_trace {
            let id = tr.borrow_mut().schedule(kind, delay_ms, due_ms);
            self.timer_ids.insert(slot, id);
        }
    }

    fn trace_clear(&mut self, slot: &'static str) {
        if let Some(tr) = &self.timer_trace {
            if let Some(id) = self.timer_ids.get(slot).copied() {
                tr.borrow_mut().clear(id);
            }
        }
        self.timer_ids.remove(slot);
    }

    fn trace_fire_timeout(&mut self, slot: &'static str, now_ms: f64) {
        if let Some(tr) = &self.timer_trace {
            if let Some(id) = self.timer_ids.get(slot).copied() {
                tr.borrow_mut().fire_timeout(id, now_ms);
            }
        }
        self.timer_ids.remove(slot);
    }

    fn trace_fire_interval(&mut self, slot: &'static str, now_ms: f64) {
        if let Some(tr) = &self.timer_trace {
            if let Some(id) = self.timer_ids.get(slot).copied() {
                tr.borrow_mut().fire_interval(id, now_ms);
            }
        }
    }

    fn now(&self) -> f64 {
        self.clock.now_ms()
    }

    fn tag(&self) -> &'static str {
        self.platform.log_tag()
    }

    fn log_info(&self, msg: &str) {
        self.logger.info(msg);
    }
    fn log_warn(&self, msg: &str) {
        self.logger.warn(msg);
    }
    fn log_error(&self, msg: &str) {
        self.logger.error(msg);
    }
    fn log_debug(&self, msg: &str) {
        self.logger.debug(msg);
    }

    /// Collector method exists like JS (`setExperimentId`), but engine never calls it
    /// (red line 1). Rows default `experiment_id: null`.
    pub fn set_experiment_id(&mut self, experiment_id: Option<String>) {
        self.experiment_id = experiment_id;
    }

    pub fn get_last_message_at(&self) -> Option<f64> {
        self.stats.last_message_at
    }

    pub fn get_bnb_usd(&self) -> f64 {
        self.bnb_usd
    }

    // ── Lifecycle ──────────────────────────────────────────────────────

    pub fn start(&mut self) -> Result<(), CollectorError> {
        let ws_url = match &self.cfg.ws_url {
            Some(u) => u.clone(),
            None => return Err(CollectorError::Other(self.platform.start_error().to_string())),
        };
        let now = self.now();
        self.stats.start_time = Some(now);
        self.connect(&ws_url);

        let flush_ms = self.cfg.tick_buffer.flush_interval_ms;
        self.trace_schedule("tick_flush", "interval", flush_ms, now + flush_ms);
        self.tick_flush_due = Some(now + flush_ms);
        // JS logs 已启动 synchronously before the async _fetchBnbUsd rejection
        // continuation can emit its BNB/USD failure warn.
        match self.platform {
            Platform::Fourmeme => {
                self.log_info(&format!(
                    "已启动：TokenManager2={} 订阅V1={}",
                    self.cfg.token_manager_v2, self.cfg.subscribe_v1
                ));
            }
            Platform::Flap => {
                self.log_info(&format!("已启动：Portal={}", self.cfg.portal));
            }
        }
        self.fetch_bnb_usd();
        let bnb_delay = self.cfg.bnb_usd_refresh_ms;
        let bnb_now = self.now();
        self.trace_schedule("bnb_usd", "interval", bnb_delay, bnb_now + bnb_delay);
        self.bnb_usd_due = Some(bnb_now + bnb_delay);
        self.start_heartbeat();
        Ok(())
    }

    fn connect(&mut self, ws_url: &str) {
        let masked = mask_ws_url(ws_url);
        self.log_info(&format!("连接 ankr WSS: {}", masked));
        self.ws.connect(ws_url);
        self.ws_present = true;
        self.ws_state = WS_CONNECTING;
    }

    fn start_heartbeat(&mut self) {
        let now = self.now();
        self.trace_schedule(
            "heartbeat",
            "interval",
            HEARTBEAT_INTERVAL_MS,
            now + HEARTBEAT_INTERVAL_MS,
        );
        self.heartbeat_due = Some(now + HEARTBEAT_INTERVAL_MS);
    }

    pub fn stop(&mut self, mut resolver: Option<&mut crate::sender_resolver::SenderResolver>) {
        // 1) reject all pending WSS rpc requests
        let pending: Vec<(u64, RpcPending)> = self.rpc_pending.drain(..).collect();
        if !pending.is_empty() {
            self.stats.wss_rpc_errors += pending.len() as i64;
            for (id, _p) in pending {
                if let Some((synth, _m)) = self.wss_bridge_active.shift_remove(&id) {
                    self.wss_bridge_results
                        .push((synth, Err("wss_stopped".to_string())));
                } else {
                    self.rpc_results.insert(id, Err("wss_stopped".to_string()));
                }
            }
        }
        if resolver.is_some() {
            self.flush_wss_bridge(resolver.as_deref_mut());
        }
        // 2) close/terminate websocket
        if self.ws_present {
            if self.ws_state == WS_CONNECTING {
                self.ws.terminate();
            } else {
                self.ws.close();
            }
            self.ws_present = false;
            self.ws_state = crate::sinks::WS_CLOSED;
        }
        // 3) clear all timers in JS stop() array order
        self.trace_clear("ping");
        self.trace_clear("heartbeat");
        self.trace_clear("tick_flush");
        self.trace_clear("bnb_usd");
        self.trace_clear("reconnect");
        if self.platform == Platform::Flap {
            self.trace_clear("quote_retry");
        }
        self.trace_clear("pending_fallback");
        self.ping_due = None;
        self.heartbeat_due = None;
        self.tick_flush_due = None;
        self.bnb_usd_due = None;
        self.reconnect_due = None;
        self.pending_fallback_due = None;
        self.quote_backfill_retry_due = None;

        // 3b) drain resolver pushRow callbacks (engine order: writer -> resolver
        // stop -> collector stop; resolver.stop() pushes residual/in-flight rows
        // through pushRow, which must land in the buffer before flush).
        if let Some(res) = resolver {
            let rows = res.drain_resolved();
            self.apply_resolved_rows(rows);
        }

        // 4) flush tick buffer
        self.flush_tick_buffer();

        // 5) FL pending-during-backfill discard before ring clear
        self.quote_map_stream = None;
        if self.platform == Platform::Flap
            && !self.quote_backfill_settled
            && !self.pending_during_backfill.is_empty()
        {
            let n = self.pending_during_backfill.len();
            self.log_warn(&format!(
                "停止时 QuoteSet 回放未完成，丢弃暂存事件 {} 条（计价未知，宁丢不污染）",
                n
            ));
            self.pending_during_backfill.clear();
            self.stats.pending_during_backfill = 0;
        }
        self.ring.clear();
        self.log_info("已停止");
    }

    fn ensure_intervals(&mut self) {
        if self.heartbeat_due.is_none() {
            self.start_heartbeat();
        }
        if self.tick_flush_due.is_none() {
            let now = self.now();
            let delay = self.cfg.tick_buffer.flush_interval_ms;
            self.trace_schedule("tick_flush", "interval", delay, now + delay);
            self.tick_flush_due = Some(now + delay);
        }
        if self.bnb_usd_due.is_none() {
            self.fetch_bnb_usd();
            let now = self.now();
            let delay = self.cfg.bnb_usd_refresh_ms;
            self.trace_schedule("bnb_usd", "interval", delay, now + delay);
            self.bnb_usd_due = Some(now + delay);
        }
    }

    pub fn force_reconnect(
        &mut self,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> bool {
        let _ = resolver;
        if self.reconnect_due.is_some() {
            return false;
        }
        self.log_warn("强制重连（断流守护触发）");
        self.ensure_intervals();
        self.schedule_reconnect();
        true
    }

    fn schedule_reconnect(&mut self) {
        if self.reconnect_due.is_some() {
            return;
        }
        let pending: Vec<(u64, RpcPending)> = self.rpc_pending.drain(..).collect();
        if !pending.is_empty() {
            self.stats.wss_rpc_errors += pending.len() as i64;
            for (id, _p) in pending {
                if let Some((synth, _m)) = self.wss_bridge_active.shift_remove(&id) {
                    self.wss_bridge_results
                        .push((synth, Err("wss_connection_closed".to_string())));
                } else {
                    self.rpc_results
                        .insert(id, Err("wss_connection_closed".to_string()));
                }
            }
        }
        self.stats.reconnects += 1;
        if self.ws_present {
            if self.ws_state == WS_CONNECTING {
                self.ws.terminate();
            } else {
                self.ws.close();
            }
            self.ws_present = false;
            self.ws_state = crate::sinks::WS_CLOSED;
        }
        self.trace_clear("ping");
        self.ping_due = None;
        self.log_sub_id = None;
        self.head_sub_id = None;
        self.router_event_sub_id = None;
        let now = self.now();
        let delay = self.reconnect_delay;
        self.log_info(&format!(
            "计划重连: delay={}ms attempt={}",
            js_num_to_string(delay),
            self.stats.reconnects
        ));
        self.trace_schedule("reconnect", "timeout", delay, now + delay);
        self.reconnect_due = Some(now + delay);
        let doubled = delay * 2.0;
        let max = self.cfg.reconnect.max_delay_ms;
        self.reconnect_delay = if doubled < max { doubled } else { max };
    }

    // ── WSS send / open / frame dispatch ───────────────────────────────

    fn send(&mut self, payload: Value) {
        if self.ws_present && self.ws_state == WS_OPEN {
            let text = serde_json::to_string(&payload).unwrap_or_else(|_| "{}".to_string());
            self.ws.send_text(&text);
            self.sent_frames.push(payload);
        }
    }

    /// Production host pump: drain transport events and dispatch them into
    /// the collector state machine (`on_ws_open` / `on_ws_frame` /
    /// `on_ws_close` / `on_ws_error`) in arrival order.
    pub fn pump_ws(
        &mut self,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        self.poll_quote_map_stream(resolver.as_deref_mut());
        loop {
            let ev = match self.ws.poll_event() {
                Some(e) => e,
                None => break,
            };
            match ev {
                WsEvent::Open => self.on_ws_open(resolver.as_deref_mut()),
                WsEvent::Text(text) => {
                    if let Err(err) = self.on_ws_frame(&text, resolver.as_deref_mut()) {
                        self.log_error(&format!("WSS 帧分发失败: {}", err));
                    }
                }
                WsEvent::Close { code, reason } => self.on_ws_close(code, &reason),
                WsEvent::Error(msg) => self.on_ws_error(&msg),
            }
        }
        self.poll_quote_map_stream(resolver.as_deref_mut());
    }

    pub fn on_ws_open(&mut self, resolver: Option<&mut crate::sender_resolver::SenderResolver>) {
        self.ws_state = WS_OPEN;
        self.log_info("WSS 已连接，发送订阅请求");
        self.send(json!({"jsonrpc": "2.0", "id": 1, "method": "eth_subscribe", "params": ["newHeads"]}));
        let addresses = self.cfg.log_addresses();
        let whitelist = match self.platform {
            Platform::Fourmeme => fm_whitelist_topics(),
            Platform::Flap => fl_whitelist_topics(),
        };
        self.send(json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "eth_subscribe",
            "params": ["logs", {
                "address": addresses,
                "topics": [whitelist]
            }]
        }));
        let mut attach_resolver = false;
        if let Some(r) = resolver.as_ref() {
            if r.router_event_map_enabled() {
                self.router_event_sub_id = None;
                let sub = router_event_subscription();
                self.send(json!({
                    "jsonrpc": "2.0",
                    "id": 3,
                    "method": "eth_subscribe",
                    "params": ["logs", sub]
                }));
            }
            attach_resolver = true;
        }
        if attach_resolver {
            if let Some(r) = resolver {
                self.flush_wss_bridge(Some(&mut *r));
                r.attach_wss(Box::new(CollectorWssBridge {
                    queue: self.wss_bridge.clone(),
                }));
            }
        }
        let now = self.now();
        let ping_delay = self.cfg.ping_interval_ms;
        self.trace_schedule("ping", "interval", ping_delay, now + ping_delay);
        self.ping_due = Some(now + ping_delay);
    }

    pub fn on_ws_error(&mut self, msg: &str) {
        self.log_error(&format!("WSS 错误: {}", msg));
    }

    pub fn on_ws_close(&mut self, code: i64, reason: &str) {
        // FakeWebSocket.peerClose sets readyState=CLOSED before emitting close;
        // the collector then logs and schedules reconnect (which calls close()
        // because the socket is no longer CONNECTING).
        self.ws_state = crate::sinks::WS_CLOSED;
        self.log_warn(&format!("WSS 关闭: {} {}", code, reason));
        self.schedule_reconnect();
    }

    pub fn on_ws_frame(
        &mut self,
        raw: &str,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> Result<(), String> {
        let msg: Value = match serde_json::from_str(raw) {
            Ok(v) => v,
            Err(_) => {
                self.stats.decode_failed += 1;
                return Ok(());
            }
        };
        let now = self.now();
        self.stats.last_message_at = Some(now);
        let res = self.dispatch_frame(&msg, resolver.as_deref_mut());
        if let Err(err) = res {
            self.stats.decode_failed += 1;
            self.log_error(&format!("消息处理异常: {}", err));
        }
        Ok(())
    }

    fn dispatch_frame(
        &mut self,
        msg: &Value,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> Result<(), String> {
        let obj = match msg.as_object() {
            Some(o) => o,
            None => {
                // JS `_onMessage(null)` -> `msg.id` throws TypeError (caught by
                // ws message handler -> decodeFailed++). Other primitives/arrays box
                // and have undefined properties (no error, lastMessageAt updated).
                if msg.is_null() {
                    return Err(
                        "Cannot read properties of null (reading 'id')".to_string()
                    );
                }
                return Ok(());
            }
        };
        // Subscription acknowledgement frames
        if let (Some(id_v), Some(Value::String(result))) =
            (obj.get("id"), obj.get("result"))
        {
            if obj.contains_key("result") {
                let id_num = id_v.as_f64();
                if id_num == Some(1.0) {
                    self.head_sub_id = Some(result.clone());
                }
                let mut schedule_quote = false;
                let mut schedule_backfill = false;
                if id_num == Some(2.0) {
                    self.log_sub_id = Some(result.clone());
                    if self.platform == Platform::Flap && !self.quote_backfilled {
                        self.quote_backfilled = true;
                        self.quote_backfill_settled = false;
                        schedule_quote = true;
                    }
                    if !self.token_create_backfilled {
                        self.token_create_backfilled = true;
                        schedule_backfill = true;
                    }
                }
                if id_num == Some(3.0) {
                    self.router_event_sub_id = Some(result.clone());
                }
                // JS schedules the async backfills (fire-and-forget) and logs this
                // line before their continuations complete; emit it first so the sync
                // core keeps JS log order.
                match self.platform {
                    Platform::Fourmeme => {
                        if matches!(id_num, Some(1.0) | Some(2.0) | Some(3.0)) {
                            self.log_info(&format!(
                                "订阅确认 id={} subId={}",
                                js_num_to_string(id_num.unwrap_or(f64::NAN)),
                                result
                            ));
                        }
                    }
                    Platform::Flap => {
                        if matches!(id_num, Some(1.0) | Some(2.0)) {
                            self.log_info(&format!(
                                "订阅确认 id={} subId={}",
                                js_num_to_string(id_num.unwrap_or(f64::NAN)),
                                result
                            ));
                        }
                    }
                }
                if schedule_quote {
                    self.schedule_quote_backfill(0.0, resolver.as_deref_mut());
                }
                if schedule_backfill {
                    self.schedule_token_create_backfill();
                }
                return Ok(());
            }
        }
        // RPC responses (id >= 100)
        if let Some(id_v) = obj.get("id") {
            if !id_v.is_null() {
                let id_num = js_number_of(Some(id_v));
                if id_num >= 100.0 && id_num.is_finite() {
                    // JS `Map.get(msg.id)` / `Map.has(msg.id)` use strict key identity:
                    // string ids ("100"), fractional ids or non-number ids never match
                    // numeric keys inserted by the collector, so they fall through.
                    let id_key_opt = match id_v {
                        Value::Number(n) => n.as_f64().filter(|x| x.is_finite() && x.fract() == 0.0),
                        _ => None,
                    };
                    if let Some(id_num_key) = id_key_opt {
                        let id_key = id_num_key as u64;
                        if self.block_time_requests.contains_key(&id_key) {
                            self.on_block_time_response(msg, resolver)?;
                            return Ok(());
                        }
                        if let Some(_entry) = self.rpc_pending.shift_remove(&id_key) {
                            let result = if truthy(obj.get("error")) {
                                self.stats.wss_rpc_errors += 1;
                                let err_str = serde_json::to_string(obj.get("error").unwrap_or(&Value::Null))
                                    .unwrap_or_else(|_| "null".to_string());
                                let truncated: String = err_str.chars().take(200).collect();
                                Err(format!("wss_rpc_error: {}", truncated))
                            } else {
                                Ok(msg.clone())
                            };
                            if self.wss_bridge_active.contains_key(&id_key) {
                                self.handle_bridge_rpc_result(
                                    id_key,
                                    result,
                                    resolver.as_deref_mut(),
                                );
                            } else {
                                self.rpc_results.insert(id_key, result);
                            }
                        }
                    }
                    return Ok(());
                }
            }
        }
        // Subscription push
        let method = obj.get("method").and_then(|m| m.as_str());
        if method == Some("eth_subscription") && truthy(obj.get("params")) {
            let params = obj.get("params");
            let sub = params.and_then(|p| p.get("subscription"));
            let result = params.and_then(|p| p.get("result"));
            let sub_str = sub.and_then(|s| s.as_str()).map(|s| s.to_string());
            let hs = self.head_sub_id.clone();
            if let (Some(ss), Some(h)) = (sub_str.as_deref(), hs.as_deref()) {
                if ss == h {
                    let r = result.cloned().unwrap_or(Value::Null);
                    self.handle_head(&r, resolver)?;
                    return Ok(());
                }
            }
            let ls = self.log_sub_id.clone();
            if let (Some(ss), Some(l)) = (sub_str.as_deref(), ls.as_deref()) {
                if ss == l {
                    let r = result.cloned().unwrap_or(Value::Null);
                    self.handle_log(&r, resolver)?;
                    return Ok(());
                }
            }
            let rs = self.router_event_sub_id.clone();
            if let (Some(ss), Some(rsub)) = (sub_str.as_deref(), rs.as_deref()) {
                if ss == rsub {
                    let r = result.cloned().unwrap_or(Value::Null);
                    self.handle_router_event(&r, resolver.as_deref_mut())
                        .map_err(|e| e.message().to_string())?;
                    return Ok(());
                }
            }
            return Ok(());
        }
        if truthy(obj.get("error")) {
            let err_str = serde_json::to_string(obj.get("error").unwrap_or(&Value::Null))
                .unwrap_or_else(|_| "null".to_string());
            let truncated: String = err_str.chars().take(200).collect();
            self.log_warn(&format!("RPC 错误帧: {}", truncated));
        }
        Ok(())
    }

    // ── Router events ──────────────────────────────────────────────────

    pub fn handle_router_event(
        &mut self,
        log: &Value,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> Result<(), RouterDecodeError> {
        self.stats.router_events += 1;
        let extracted = extract_router_event_users(log)?;
        let extracted = match extracted {
            Some(e) => e,
            None => return Ok(()),
        };
        self.stats.router_event_users += extracted.users.len() as i64;
        match resolver {
            Some(r) => {
                for user in &extracted.users {
                    r.set_router_event_user(&extracted.tx_hash, user);
                }
                Ok(())
            }
            None => Err(RouterDecodeError::TypeError(
                "Cannot read properties of null (reading 'setRouterEventUser')".to_string(),
            )),
        }
    }

    // ── newHeads & pending logs ────────────────────────────────────────

    fn handle_head(
        &mut self,
        head: &Value,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> Result<(), String> {
        self.stats.heads_received += 1;
        self.last_head_at = Some(self.now());
        let obj = match head.as_object() {
            Some(o) => o,
            None => {
                if head.is_null() {
                    return Err("Cannot read properties of null (reading 'number')".to_string());
                }
                // JS property access on number/string/array boxes -> undefined
                // number/timestamp -> parseInt -> NaN -> silent return.
                return Ok(());
            }
        };
        let block_number = parse_int_hex(obj.get("number"));
        let ts = parse_int_hex(obj.get("timestamp"));
        if block_number.is_nan() || ts.is_nan() {
            return Ok(());
        }
        let bn_i = block_number as i64;
        self.block_times.insert(bn_i, ts as i64);
        if self.block_times.len() > crate::config::BLOCK_TIME_CACHE_SIZE {
            let mut keys: Vec<i64> = self.block_times.keys().cloned().collect();
            keys.sort();
            let excess = keys.len() - crate::config::BLOCK_TIME_CACHE_SIZE;
            for k in keys.into_iter().take(excess) {
                self.block_times.shift_remove(&k);
            }
        }
        if !self.pending_logs.is_empty() {
            let items: Vec<PendingLog> = self.pending_logs.drain(..).collect();
            let mut remain: VecDeque<PendingLog> = VecDeque::new();
            for item in items {
                let found = if item.block_number.is_finite() {
                    self.block_times.get(&(item.block_number as i64)).copied()
                } else {
                    None
                };
                if let Some(bt) = found {
                    self.stats.pending_logs_resolved += 1;
                    self.record_pending_wait(&item);
                    let r = self.process_log(&item.log_entry, bt as f64, resolver.as_deref_mut());
                    if let Err(err) = r {
                        self.log_error(&format!("pending log 回放处理异常: {}", err));
                    }
                } else {
                    remain.push_back(item);
                }
            }
            self.pending_logs = remain;
            self.maybe_fallback_pending_blocks();
        }
        Ok(())
    }

    fn schedule_pending_fallback(&mut self) {
        if self.pending_fallback_due.is_some() || self.pending_logs.is_empty() {
            return;
        }
        let now = self.now();
        self.trace_schedule(
            "pending_fallback",
            "timeout",
            PENDING_LOG_MAX_WAIT_MS,
            now + PENDING_LOG_MAX_WAIT_MS,
        );
        self.pending_fallback_due = Some(now + PENDING_LOG_MAX_WAIT_MS);
    }

    fn maybe_fallback_pending_blocks(&mut self) {
        let now = self.now();
        let mut jobs: Vec<(u64, f64)> = Vec::new();
        for item in self.pending_logs.iter_mut() {
            if now - item.received_at < PENDING_LOG_MAX_WAIT_MS {
                continue;
            }
            if item.rpc_requested {
                continue;
            }
            item.rpc_requested = true;
            self.stats.pending_logs_fallback_rpc += 1;
            let id = self.rpc_id;
            self.rpc_id += 1;
            self.block_time_requests.insert(id, item.block_number);
            jobs.push((id, item.block_number));
        }
        for (id, bn) in jobs {
            let hex = js_number_to_hex(bn);
            self.send(json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "eth_getBlockByNumber",
                "params": [format!("0x{}", hex), false]
            }));
        }
    }

    fn on_block_time_response(
        &mut self,
        msg: &Value,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> Result<(), String> {
        let id_key = match msg.get("id") {
            Some(Value::Number(n)) => match n.as_f64() {
                Some(x) if x.is_finite() && x.fract() == 0.0 => x as u64,
                _ => return Ok(()),
            },
            _ => return Ok(()),
        };
        let block_number = match self.block_time_requests.shift_remove(&id_key) {
            Some(b) => b,
            None => return Ok(()),
        };
        let ts_raw = msg
            .get("result")
            .and_then(|r| r.get("timestamp"))
            .cloned()
            .unwrap_or(Value::Null);
        let ts = if truthy(Some(&ts_raw)) {
            parse_int_hex(Some(&ts_raw))
        } else {
            f64::NAN
        };
        if ts.is_nan() {
            return Ok(());
        }
        if block_number.is_finite() {
            self.block_times.insert(block_number as i64, ts as i64);
        }
        let items: Vec<PendingLog> = self.pending_logs.drain(..).collect();
        let mut remain: VecDeque<PendingLog> = VecDeque::new();
        for item in items {
            let found = if item.block_number.is_finite() {
                self.block_times.get(&(item.block_number as i64)).copied()
            } else {
                None
            };
            if let Some(bt) = found {
                self.stats.pending_logs_resolved += 1;
                self.record_pending_wait(&item);
                let r = self.process_log(&item.log_entry, bt as f64, resolver.as_deref_mut());
                if let Err(err) = r {
                    self.log_error(&format!("log 处理异常: {}", err));
                }
            } else {
                remain.push_back(item);
            }
        }
        self.pending_logs = remain;
        Ok(())
    }

    fn record_pending_wait(&mut self, item: &PendingLog) {
        if !item.received_at.is_finite() {
            return;
        }
        let ms = js_max2(0.0, self.now() - item.received_at);
        self.stats.pending_wait_count += 1;
        self.stats.pending_wait_ms_sum += ms;
        if ms > self.stats.pending_wait_ms_max {
            self.stats.pending_wait_ms_max = ms;
        }
    }

    fn log_arrival_key(log_entry: &Value) -> Option<String> {
        let obj = log_entry.as_object()?;
        let h = obj.get("transactionHash");
        if !truthy(h) {
            return None;
        }
        let li_raw = obj.get("logIndex");
        if li_raw.is_none() || matches!(li_raw, Some(Value::Null)) {
            return None;
        }
        let li = parse_int_hex(li_raw);
        if li.is_nan() {
            return None;
        }
        Some(format!("{}:{}", js_string_of(h).to_lowercase(), js_num_to_string(li)))
    }

    fn take_log_arrival(&mut self, log_entry: &Value) -> Option<f64> {
        let key = Self::log_arrival_key(log_entry)?;
        self.log_arrivals.shift_remove(&key)
    }

    fn handle_log(
        &mut self,
        log_entry: &Value,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> Result<(), String> {
        self.stats.logs_received += 1;
        if log_entry.is_null() {
            return Err("Cannot read properties of null (reading 'topics')".to_string());
        }
        let obj_opt = log_entry.as_object();
        let topic0: Option<Value> = match obj_opt.and_then(|o| o.get("topics")) {
            Some(Value::Array(a)) => match a.first() {
                Some(v) if truthy(Some(v)) => Some(v.clone()),
                _ => None,
            },
            _ => None,
        };
        let topic0_str = topic0.as_ref().and_then(|v| v.as_str());
        let event_name: Option<&'static str> = match self.platform {
            Platform::Fourmeme => topic0_str.and_then(fm_topic0_lookup).map(fm_event_name),
            Platform::Flap => fl_event_name_opt(topic0_str),
        };
        if event_name.is_none() {
            self.stats.unknown_events += 1;
            if self.platform == Platform::Flap {
                let key = match &topic0 {
                    Some(Value::String(s)) => s.clone(),
                    Some(other) => js_string_of(Some(other)),
                    None => "null".to_string(),
                };
                let c = self.unknown_topic0_counts.get(&key).copied().unwrap_or(0);
                self.unknown_topic0_counts.insert(key, c + 1);
            }
            return Ok(());
        }
        let obj = match obj_opt {
            Some(o) => o,
            None => return Ok(()),
        };
        let has_bn = obj.get("blockNumber").map(|v| !v.is_null()).unwrap_or(false);
        let block_number = if has_bn {
            Some(parse_int_hex(obj.get("blockNumber")))
        } else {
            None
        };
        if block_number.is_some() {
            if let Some(key) = Self::log_arrival_key(log_entry) {
                let now = self.now();
                self.log_arrivals.insert(key, now);
                if self.log_arrivals.len() > 50000 {
                    let excess = self.log_arrivals.len() - 25000;
                    let keys: Vec<String> = self.log_arrivals.keys().take(excess).cloned().collect();
                    for k in keys {
                        self.log_arrivals.shift_remove(&k);
                    }
                }
            }
        }
        let bn = match block_number {
            Some(b) => b,
            None => {
                self.stats.decode_failed += 1;
                return Ok(());
            }
        };
        let block_time_sec = if bn.is_finite() {
            self.block_times.get(&(bn as i64)).copied()
        } else {
            None
        };
        if let Some(bts) = block_time_sec {
            let r = self.process_log(log_entry, bts as f64, resolver.as_deref_mut());
            if let Err(err) = r {
                self.log_error(&format!("log 处理异常: {}", err));
            }
            return Ok(());
        }
        let now = self.now();
        self.pending_logs.push_back(PendingLog {
            log_entry: log_entry.clone(),
            block_number: bn,
            received_at: now,
            rpc_requested: false,
        });
        if self.pending_logs.len() > 2000 {
            let excess = self.pending_logs.len() - 2000;
            for _ in 0..excess {
                self.pending_logs.pop_front();
            }
        }
        self.maybe_fallback_pending_blocks();
        self.schedule_pending_fallback();
        Ok(())
    }

    // ── Log processing ─────────────────────────────────────────────────

    fn process_log(
        &mut self,
        log_entry: &Value,
        block_time_sec: f64,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> Result<(), String> {
        let obj = match log_entry.as_object() {
            Some(o) => o,
            None => return Ok(()),
        };
        let topic0_str = obj
            .get("topics")
            .and_then(|t| t.get(0))
            .and_then(|t| t.as_str());
        let (event_name, fm_ev, fl_ev): (&'static str, Option<FmEvent>, Option<FlEvent>) =
            match self.platform {
                Platform::Fourmeme => match topic0_str.and_then(fm_topic0_lookup) {
                    Some(e) => (fm_event_name(e), Some(e), None),
                    None => return Ok(()),
                },
                Platform::Flap => match topic0_str.and_then(fl_topic0_lookup) {
                    Some(e) => (fl_event_name(e), None, Some(e)),
                    None => return Ok(()),
                },
            };
        let ws_log_at = self.take_log_arrival(log_entry);
        // JS `const data = logEntry.data || '0x'` does not validate (AbiCoder decode
        // happens per-event inside try/catch). The blind-window stash check decodes
        // independently and fails closed to "stash"; keep the same ordering so a
        // malformed data during unsettled QuoteSet replay is stashed (not counted
        // decodeFailed at receive time).
        let data_parse = data_string(obj.get("data"));
        let data_for_stash: String = match &data_parse {
            Ok(d) => d.clone(),
            Err(_) => "0x".to_string(),
        };
        if self.platform == Platform::Flap && !self.quote_backfill_settled {
            if let Some(ev) = fl_ev {
                if matches!(ev, FlEvent::TokenBought | FlEvent::TokenSold | FlEvent::LaunchedToDex)
                {
                    let is_launch = ev == FlEvent::LaunchedToDex;
                    if self.stash_exempt_during_backfill(is_launch, &data_for_stash) {
                        self.stats.session_bypass_during_backfill += 1;
                    } else {
                        self.pending_during_backfill.push(PendingBackfill {
                            log_entry: log_entry.clone(),
                            block_time_sec,
                        });
                        let max = self.cfg.quote_rate.pending_backfill_max;
                        if (self.pending_during_backfill.len() as f64) > max {
                            let excess = self.pending_during_backfill.len() - (max.max(0.0) as usize);
                            if excess > 0 {
                                self.pending_during_backfill.drain(0..excess);
                            }
                            self.stats.pending_backfill_dropped += 1;
                            let dropped = self.stats.pending_backfill_dropped;
                            if dropped == 1 || dropped % 1000 == 0 {
                                self.log_error(&format!(
                                    "回放缺口暂存队列溢出（上限 {}）：已丢弃 {} 条最老事件——QuoteSet 回放持续失败，请检查回放 RPC",
                                    js_num_to_string(max),
                                    dropped
                                ));
                            }
                        }
                        self.stats.pending_during_backfill =
                            self.pending_during_backfill.len() as i64;
                        return Ok(());
                    }
                }
            }
        }
        let data = match data_parse {
            Ok(d) => d,
            Err(e) => {
                self.stats.decode_failed += 1;
                self.log_error(&format!(
                    "[{}] 解码失败: {} tx={}",
                    event_name,
                    e,
                    js_string_of(obj.get("transactionHash"))
                ));
                return Ok(());
            }
        };
        let block_number = parse_int_hex(obj.get("blockNumber"));
        let block_time_ms = block_time_sec * 1000.0;
        let tx_hash = obj.get("transactionHash").map(|v| js_string_of(Some(v)));
        let tx_hash_arg = obj.get("transactionHash").and_then(|v| v.as_str());
        let res = match self.platform {
            Platform::Fourmeme => self.process_fm_event(
                fm_ev,
                &data,
                obj,
                log_entry,
                block_number,
                block_time_ms,
                tx_hash_arg,
                ws_log_at,
                resolver.as_deref_mut(),
            ),
            Platform::Flap => self.process_fl_event(
                fl_ev,
                &data,
                obj,
                log_entry,
                block_number,
                block_time_ms,
                tx_hash_arg,
                ws_log_at,
                resolver.as_deref_mut(),
            ),
        };
        if let Err(err) = res {
            self.stats.decode_failed += 1;
            self.log_error(&format!(
                "[{}] 解码失败: {} tx={}",
                event_name,
                err,
                tx_hash.unwrap_or_else(|| "undefined".to_string())
            ));
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn process_fm_event(
        &mut self,
        ev: Option<FmEvent>,
        data: &str,
        obj: &Map<String, Value>,
        log_entry: &Value,
        block_number: f64,
        block_time_ms: f64,
        tx_hash: Option<&str>,
        ws_log_at: Option<f64>,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> Result<(), String> {
        let ev = match ev {
            Some(e) => e,
            None => return Ok(()),
        };
        match ev {
            FmEvent::TokenCreate => {
                self.stats.create_decoded += 1;
                let info = parse_fm_token_create_info(data, block_number, block_time_ms, tx_hash)?;
                self.handle_token_create(&info);
                Ok(())
            }
            FmEvent::TokenPurchase | FmEvent::TokenSale => {
                let d = decode_fm_trade(data)?;
                if ev == FmEvent::TokenPurchase {
                    self.stats.purchase_decoded += 1;
                } else {
                    self.stats.sale_decoded += 1;
                }
                let token = d.token.clone();
                let trade_type = if ev == FmEvent::TokenPurchase {
                    "buy".to_string()
                } else {
                    "sell".to_string()
                };
                let trade = PendingFmTrade {
                    token: token.clone(),
                    trade_type,
                    trader: d.trader.clone(),
                    price_bnb_raw: format_ether_f64(&d.price_wei),
                    token_amount: format_ether_f64(&d.token_amount_wei),
                    bnb_amount_raw: format_ether_f64(&d.bnb_amount_wei),
                    funds_bnb_raw: format_ether_f64(&d.funds_wei),
                    offers: format_ether_f64(&d.offers_wei),
                    block_number,
                    block_time_ms,
                    tx_hash: tx_hash.unwrap_or("").to_string(),
                    ws_log_at,
                    obj: obj.clone(),
                };
                if let Some(q) = self.token_quote.get(&token).cloned() {
                    self.finish_fm_after_token_quote(trade, Some(q), resolver);
                    return Ok(());
                }
                let t0 = self.now();
                if let Some(pos) = self
                    .pending_token_quotes
                    .iter()
                    .position(|p| p.token == token)
                {
                    self.pending_token_quotes[pos].waiters.push(
                        TokenQuoteWaiter::FmTrade {
                            trade,
                            started_at: t0,
                        },
                    );
                    return Ok(());
                }
                match self.token_quote_fetch_start(&token) {
                    TokenQuoteStart::Ready(res) => {
                        let ms = js_max2(0.0, self.now() - t0);
                        self.increment_token_quote_await(ms);
                        self.finish_fm_after_token_quote(trade, res, resolver);
                    }
                    TokenQuoteStart::Deferred { key, state } => {
                        self.pending_token_quotes.push(PendingTokenQuote {
                            deferred_key: key,
                            token,
                            waiters: vec![TokenQuoteWaiter::FmTrade {
                                trade,
                                started_at: t0,
                            }],
                            state: Some(state),
                        });
                    }
                }
                Ok(())
            }
            FmEvent::LiquidityAdded => {
                let d = decode_fm_liq(data)?;
                self.stats.liquidity_added += 1;
                let grad = PendingFmGraduation {
                    grad_token: d.token,
                    funds_wei: d.funds_wei,
                    offers_wei: d.offers_wei,
                    block_number,
                    block_time_ms,
                    tx_hash: tx_hash.map(|s| s.to_string()),
                };
                let quote = d.quote;
                if quote == ZERO_ADDRESS {
                    self.finish_fm_graduation(&quote, None, grad);
                } else {
                    let now = self.now();
                    match self.quote_rates.decide(&quote, now) {
                        ConversionDecision::NegativeFresh => {
                            self.finish_fm_graduation(&quote, None, grad);
                        }
                        ConversionDecision::PositiveFresh(r) => {
                            self.finish_fm_graduation(&quote, Some(r), grad);
                        }
                        ConversionDecision::StaleUseOld(r) => {
                            self.start_background_quote_refresh(&quote);
                            self.finish_fm_graduation(&quote, Some(r), grad);
                        }
                        ConversionDecision::Refresh => {
                            if let Some(pos) = self
                                .pending_quote_rates
                                .iter()
                                .position(|p| p.quote == quote)
                            {
                                self.pending_quote_rates[pos]
                                    .waiters
                                    .push(QuoteRateWaiter::FmGraduation { grad });
                                return Ok(());
                            }
                            match self.quote_rate_fetch_start(&quote) {
                                QuoteRateStart::Done(rate) => {
                                    self.finish_fm_graduation(&quote, rate, grad);
                                }
                                QuoteRateStart::Deferred { key, state } => {
                                    self.pending_quote_rates.push(PendingQuoteRate {
                                        deferred_key: key,
                                        quote,
                                        waiters: vec![QuoteRateWaiter::FmGraduation { grad }],
                                        state,
                                    });
                                }
                            }
                        }
                    }
                }
                Ok(())
            }
            FmEvent::TradeStop => {
                self.stats.trade_stop += 1;
                let token = decode_fm_trade_stop(data)?;
                let tx = tx_hash.unwrap_or("");
                self.log_info(&format!("交易停止: token={} tx={}", token, tx));
                let _ = log_entry;
                Ok(())
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn process_fl_event(
        &mut self,
        ev: Option<FlEvent>,
        data: &str,
        obj: &Map<String, Value>,
        log_entry: &Value,
        block_number: f64,
        block_time_ms: f64,
        tx_hash: Option<&str>,
        ws_log_at: Option<f64>,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> Result<(), String> {
        let ev = match ev {
            Some(e) => e,
            None => return Ok(()),
        };
        let _ = log_entry;
        match ev {
            FlEvent::TokenCreated => {
                self.stats.token_created += 1;
                let info = parse_fl_token_created_info(data, block_number, block_time_ms, tx_hash)?;
                if let Some(tok) = info.get("token").and_then(|t| t.as_str()) {
                    self.session_created_tokens.insert(tok.to_string());
                }
                self.handle_token_create(&info);
                Ok(())
            }
            FlEvent::TokenBought | FlEvent::TokenSold => {
                let d = decode_fl_trade(data)?;
                let token = d.token.clone();
                let trade_type = if ev == FlEvent::TokenBought {
                    "buy".to_string()
                } else {
                    "sell".to_string()
                };
                let trade = PendingFlTrade {
                    token: token.clone(),
                    trade_type,
                    trader: d.trader.clone(),
                    price_raw: format_ether_f64(&d.post_price_wei),
                    bnb_raw: format_ether_f64(&d.bnb_amount_wei),
                    token_amount: format_ether_f64(&d.token_amount_wei),
                    block_number,
                    block_time_ms,
                    tx_hash: tx_hash.unwrap_or("").to_string(),
                    ws_log_at,
                    obj: obj.clone(),
                };
                if let Some(quote) = self.non_bnb_quote_tokens.get(&token).cloned() {
                    let now = self.now();
                    match self.quote_rates.decide(&quote, now) {
                        ConversionDecision::NegativeFresh => {
                            self.stats.non_bnb_quote_skipped += 1;
                        }
                        ConversionDecision::PositiveFresh(r) => {
                            self.finish_fl_after_conversion(trade, &quote, Some(r), resolver);
                        }
                        ConversionDecision::StaleUseOld(r) => {
                            self.start_background_quote_refresh(&quote);
                            self.finish_fl_after_conversion(trade, &quote, Some(r), resolver);
                        }
                        ConversionDecision::Refresh => {
                            let counted = self.platform == Platform::Flap;
                            if let Some(pos) = self
                                .pending_quote_rates
                                .iter()
                                .position(|p| p.quote == quote)
                            {
                                self.pending_quote_rates[pos]
                                    .waiters
                                    .push(QuoteRateWaiter::FlTrade(trade));
                                return Ok(());
                            }
                            match self.quote_rate_fetch_start(&quote) {
                                QuoteRateStart::Done(rate) => {
                                    if counted {
                                        self.increment_quote_conversion_await(0.0);
                                    }
                                    self.finish_fl_after_conversion(
                                        trade, &quote, rate, resolver,
                                    );
                                }
                                QuoteRateStart::Deferred { key, state } => {
                                    self.pending_quote_rates.push(PendingQuoteRate {
                                        deferred_key: key,
                                        quote,
                                        waiters: vec![QuoteRateWaiter::FlTrade(trade)],
                                        state,
                                    });
                                }
                            }
                        }
                    }
                    return Ok(());
                }
                self.finish_fl_trade_final(trade, None, None, resolver);
                Ok(())
            }
            FlEvent::TokenQuoteSet => {
                let (token, quote_token) = decode_fl_quote_set(data)?;
                self.stats.quote_set_events += 1;
                let log_index = parse_int_hex(obj.get("logIndex"));
                let applied =
                    self.apply_quote_set(&token, &quote_token, block_number, log_index);
                if applied && self.callbacks.has_on_quote_set() {
                    let tx = tx_hash.map(|s| Value::String(s.to_string())).unwrap_or(Value::Null);
                    let info = obj_json(vec![
                        ("token", Value::String(token.clone())),
                        ("quoteToken", Value::String(quote_token.clone())),
                        ("blockNumber", f64_json(block_number)),
                        ("logIndex", f64_json(log_index)),
                        ("blockTimeMs", f64_json(block_time_ms)),
                        ("txHash", tx),
                    ]);
                    self.callbacks.on_quote_set(&info);
                }
                if applied && quote_token != ZERO_ADDRESS {
                    if !self.quote_rates.has(&quote_token)
                        && !self
                            .pending_quote_rates
                            .iter()
                            .any(|p| p.quote == quote_token)
                    {
                        self.start_background_quote_refresh(&quote_token);
                    }
                    let tx = tx_hash.unwrap_or("");
                    self.log_info(&format!(
                        "非 BNB 计价代币: token={} quote={} tx={}",
                        token, quote_token, tx
                    ));
                }
                Ok(())
            }
            FlEvent::LaunchedToDex => {
                let d = decode_fl_launch(data)?;
                self.stats.launched_to_dex += 1;
                let grad = PendingFlGraduation {
                    grad_token: d.token,
                    dex_pool: d.pool,
                    token_amount_wei: d.token_amount_wei,
                    eth_wei: d.eth_wei,
                    block_number,
                    block_time_ms,
                    tx_hash: tx_hash.map(|s| s.to_string()),
                };
                if let Some(quote) = self.non_bnb_quote_tokens.get(&grad.grad_token).cloned() {
                    let now = self.now();
                    match self.quote_rates.decide(&quote, now) {
                        ConversionDecision::NegativeFresh => {
                            self.finish_fl_graduation(Some(&quote), None, grad);
                        }
                        ConversionDecision::PositiveFresh(r) => {
                            self.finish_fl_graduation(Some(&quote), Some(r), grad);
                        }
                        ConversionDecision::StaleUseOld(r) => {
                            self.start_background_quote_refresh(&quote);
                            self.finish_fl_graduation(Some(&quote), Some(r), grad);
                        }
                        ConversionDecision::Refresh => {
                            let counted = self.platform == Platform::Flap;
                            if let Some(pos) = self
                                .pending_quote_rates
                                .iter()
                                .position(|p| p.quote == quote)
                            {
                                self.pending_quote_rates[pos]
                                    .waiters
                                    .push(QuoteRateWaiter::FlGraduation { grad });
                                return Ok(());
                            }
                            match self.quote_rate_fetch_start(&quote) {
                                QuoteRateStart::Done(rate) => {
                                    if counted {
                                        self.increment_quote_conversion_await(0.0);
                                    }
                                    self.finish_fl_graduation(Some(&quote), rate, grad);
                                }
                                QuoteRateStart::Deferred { key, state } => {
                                    self.pending_quote_rates.push(PendingQuoteRate {
                                        deferred_key: key,
                                        quote,
                                        waiters: vec![QuoteRateWaiter::FlGraduation { grad }],
                                        state,
                                    });
                                }
                            }
                        }
                    }
                } else {
                    self.finish_fl_graduation(None, None, grad);
                }
                Ok(())
            }
        }
    }

    fn is_duplicate_tick(&mut self, obj: &Map<String, Value>) -> bool {
        let tx_part = js_string_of(obj.get("transactionHash"));
        let li_part = js_num_to_string(parse_int_hex(obj.get("logIndex")));
        let key = format!("{}-{}", tx_part, li_part);
        if self.processed_tick_keys.contains(&key) {
            self.stats.duplicate_ticks += 1;
            return true;
        }
        self.processed_tick_keys.insert(key);
        if self.processed_tick_keys.len() > 200000 {
            let len = self.processed_tick_keys.len();
            let skip = len / 2;
            let kept: Vec<String> = self.processed_tick_keys.iter().skip(skip).cloned().collect();
            self.processed_tick_keys = IndexSet::new();
            for k in kept {
                self.processed_tick_keys.insert(k);
            }
        }
        false
    }

    // ── TokenCreate handling ───────────────────────────────────────────

    fn handle_token_create(&mut self, info: &Value) {
        let token = if truthy(info.get("token")) {
            js_string_of(info.get("token"))
        } else {
            String::new()
        };
        let token_lower = token.to_lowercase();
        let block_number = match info.get("blockNumber") {
            Some(Value::Null) | None => None,
            Some(_) => Some(js_number_of(info.get("blockNumber"))),
        };
        let block_time_ms = js_number_of(info.get("blockTimeMs"));
        let name = js_string_of(info.get("name"));
        let symbol = js_string_of(info.get("symbol"));
        let creator = js_string_of(info.get("creator"));
        let tx_hash = info.get("txHash").and_then(|v| v.as_str()).map(|s| s.to_string());
        let now = self.now();

        if self.platform == Platform::Fourmeme {
            if let Some(bn) = block_number {
                if !bn.is_nan() {
                    self.token_create_block.insert(token_lower.clone(), bn);
                }
            }
        }
        // Ring seeding (only absent; partial not upgraded — Q14)
        self.ring.seed(&token_lower, now);
        self.stats.ring_tokens = self.ring.stats.ring_tokens as i64;

        if let Some(f) = self.factor.as_mut() {
            let total_supply = match self.platform {
                Platform::Fourmeme => js_number_of(info.get("totalSupply")),
                Platform::Flap => FLAP_TOTAL_SUPPLY,
            };
            let reg = FaRegisterInfo {
                created_at_ms: block_time_ms,
                total_supply,
                name: name.clone(),
                symbol: symbol.clone(),
                creator_address: creator.clone(),
                create_tx_hash: tx_hash.clone().filter(|s| !s.is_empty()),
                platform: self.platform.as_str().to_string(),
            };
            f.register_token(&token, &reg);
        }

        // 代币税率因子：token_create 当场链上实读（flap getTokenV8Safe /
        // four.meme helper+_tokenInfos+feeRate*），注入 FA 并落 token_tax_profiles
        // （未来新币随采集自动收录；失败静默跳过 → 因子 undefined fail-closed，
        // 增量 cron 兜底补库）。放在 callbacks.on_token_create 之前，使引擎
        // handle_new_token 查库能立刻读到该行。
        if !self.cfg.dry_run && !token.is_empty() {
            let platform_str = self.platform.as_str();
            if let Ok(prof) = self.rpc.fetch_token_tax_profile(platform_str, &token) {
                let snap = prof.factor_snapshot();
                if let Some(f) = self.factor.as_mut() {
                    f.set_token_tax_profile(&token, &snap);
                }
                if let Some(db) = self.db.as_mut() {
                    let now_iso = crate::types::iso_from_ms(now);
                    let row = prof.db_row(&token_lower, platform_str, None, &now_iso);
                    if let Err(e) =
                        db.upsert("token_tax_profiles", &[row], "token_address", false)
                    {
                        self.log_warn(&format!(
                            "税率档案落库失败(增量 cron 兜底): token={} {}",
                            token, e.message
                        ));
                    }
                }
            }
        }

        let existing = match self.token_pool.as_mut() {
            Some(p) => p.get_token(&token, "bsc"),
            None => false,
        };
        if !existing {
            if let Some(p) = self.token_pool.as_mut() {
                let add = TokenPoolAddInfo {
                    token: token.clone(),
                    chain: "bsc".to_string(),
                    platform: self.platform.as_str().to_string(),
                    data_source: "wss".to_string(),
                    name: name.clone(),
                    symbol: symbol.clone(),
                    created_at: jsnum::floor(block_time_ms / 1000.0),
                    current_price_usd: None,
                    creator_address: creator.clone(),
                };
                let added = p.add_token(&add);
                if added {
                    self.stats.tokens_added_to_pool += 1;
                    let label = if !symbol.is_empty() {
                        symbol.clone()
                    } else {
                        name.clone()
                    };
                    match self.platform {
                        Platform::Fourmeme => self.log_info(&format!(
                            "新代币入池: {} {} creator={} block={}",
                            label,
                            token,
                            creator,
                            block_number.map(js_num_to_string).unwrap_or_else(|| "null".to_string())
                        )),
                        Platform::Flap => {
                            let tax = info.get("taxToken") == Some(&Value::Bool(true));
                            self.log_info(&format!(
                                "新代币入池: {} {}{} creator={} block={}",
                                label,
                                token,
                                if tax { " [税币]" } else { "" },
                                creator,
                                block_number.map(js_num_to_string).unwrap_or_else(|| "null".to_string())
                            ));
                        }
                    }
                }
            }
        }

        if self.callbacks.has_on_token_create() {
            self.callbacks.on_token_create(info);
        }

        if self.platform == Platform::Fourmeme {
            // JS starts `_fetchLaunchPriceBnb` (which dispatches _tokenInfos)
            // and then synchronously starts `_getTokenQuote` (helper getTokenInfo)
            // before the first await continuation commits `_tokenQuote`; preserve
            // that RPC ordering in the sync core.
            let tm2 = self.rpc.tm2_token_infos(&token);
            let tl = token.to_lowercase();
            if !token.is_empty() {
                let _ = self.get_token_quote(&tl);
            }
            self.finish_launch_price_bnb(&token, tm2);
        }
    }

    // ── FM quote / launch price ────────────────────────────────────────

    fn fetch_launch_price_bnb(&mut self, token: &str) {
        let tm2 = self.rpc.tm2_token_infos(token);
        self.finish_launch_price_bnb(token, tm2);
    }

    fn finish_launch_price_bnb(
        &mut self,
        token: &str,
        tm2_res: Result<crate::sinks::Tm2TokenInfo, String>,
    ) {
        let tm2 = match tm2_res {
            Ok(i) => i,
            Err(msg) => {
                self.log_debug(&format!(
                    "发行价反解失败(回落常量): token={} {}",
                    token, msg
                ));
                return;
            }
        };
        let quote_raw = if tm2.quote.is_empty() {
            ZERO_ADDRESS.to_string()
        } else {
            tm2.quote.to_lowercase()
        };
        let tk = token.to_lowercase();
        if !self.token_quote.contains_key(&tk) {
            self.token_quote.insert(tk.clone(), quote_raw.clone());
        }
        let max_raising = tm2.max_raising_wei;
        let max_num = jsnum::string_to_number(&crate::types::normalize_bigint_string(&max_raising));
        if !(max_num > 0.0) {
            return;
        }
        let mut quote_bnb_rate = 1.0;
        if quote_raw != ZERO_ADDRESS {
            if self.quote_rate_stub.is_none()
                && self.quote_rate_stub_seq.is_none()
                && self.quote_rate_stub_throw.is_none()
            {
                let decimals_snapshot: Vec<(String, f64)> = self
                    .quote_decimals_cache
                    .iter()
                    .map(|(k, v)| (k.clone(), *v))
                    .collect();
                let platform = self.platform;
                let bnb_usd = self.bnb_usd;
                let min_wbnb = self.cfg.quote_rate.v2_min_wbnb_reserve;
                if let Some(key) = self.rpc.enqueue_quote_rate_fetch(
                    platform,
                    &quote_raw,
                    bnb_usd,
                    min_wbnb,
                    &decimals_snapshot,
                ) {
                    self.pending_launch_price_quotes.push(PendingLaunchPriceQuote {
                        deferred_key: key,
                        token: tk,
                        max_raising_wei: max_raising,
                    });
                    return;
                }
            }
            match self.fetch_quote_rate_from_rpc(&quote_raw) {
                Ok(Some(rate)) if rate > 0.0 => quote_bnb_rate = rate,
                Ok(_) => return,
                Err(msg) => {
                    self.log_debug(&format!(
                        "发行价反解失败(回落常量): token={} {}",
                        token, msg
                    ));
                    return;
                }
            }
        }
        if let Some(p0) = p0_bnb(&max_raising, quote_bnb_rate) {
            if let Some(f) = self.factor.as_mut() {
                f.set_launch_price_bnb(&tk, p0);
            }
        }
    }

    fn fetch_quote_rate_from_rpc(&mut self, quote: &str) -> Result<Option<f64>, String> {
        if self.quote_rate_stub.is_some()
            || self.quote_rate_stub_seq.is_some()
            || self.quote_rate_stub_throw.is_some()
        {
            self.quote_rate_stub_calls.push(quote.to_string());
            if let Some(err) = &self.quote_rate_stub_throw {
                return Err(err.clone());
            }
            if let Some((seq, idx)) = &mut self.quote_rate_stub_seq {
                if !seq.is_empty() {
                    let i = (*idx).min(seq.len() - 1);
                    *idx = idx.saturating_add(1);
                    return seq[i].clone();
                }
            }
            if let Some(stub) = &self.quote_rate_stub {
                return stub.clone();
            }
        }
        let platform = self.platform;
        let bnb_usd = self.bnb_usd;
        let min_wbnb = self.cfg.quote_rate.v2_min_wbnb_reserve;
        let rpc = self.rpc.as_mut();
        let cache = &mut self.quote_decimals_cache;
        let dust = &mut self.stats.v2_dust_pair_downgraded;
        let logger = self.logger.as_ref();
        fetch_quote_rate_from_rpc(platform, rpc, cache, quote, bnb_usd, min_wbnb, dust, logger)
    }

    fn helper_info_from_value(v: &Value) -> Result<crate::sinks::HelperTokenInfo, String> {
        let get = |name: &str, idx: usize| -> Option<Value> {
            match v {
                Value::Object(o) => o.get(name).cloned(),
                Value::Array(a) => a.get(idx).cloned(),
                _ => None,
            }
        };
        if v.is_null() {
            return Err("Cannot read properties of null (reading 'tokenManager')".to_string());
        }
        let val = |name: &str, idx: usize| -> String {
            get(name, idx).map(|x| js_string_of(Some(&x))).unwrap_or_default()
        };
        Ok(crate::sinks::HelperTokenInfo {
            version: val("version", 0),
            token_manager: val("tokenManager", 1),
            quote: val("quote", 2),
            last_price: val("lastPrice", 3),
            trading_fee_rate: val("tradingFeeRate", 4),
            min_trading_fee: val("minTradingFee", 5),
            launch_time: val("launchTime", 6),
            offers: val("offers", 7),
            max_offers: val("maxOffers", 8),
            funds: val("funds", 9),
            max_funds: val("maxFunds", 10),
            liquidity_added: get("liquidityAdded", 11)
                .map(|x| truthy(Some(&x)))
                .unwrap_or(false),
        })
    }

    fn token_quote_run_state(
        &mut self,
        mut state: TokenQuoteState,
        mut first_result: Option<Result<crate::sinks::HelperTokenInfo, String>>,
    ) -> TokenQuoteStart {
        loop {
            let res: Result<crate::sinks::HelperTokenInfo, String> = match first_result.take() {
                Some(r) => r,
                None => {
                    if let Some(key) = self
                        .rpc
                        .enqueue_helper_token_quote(&state.token, state.block_tag)
                    {
                        return TokenQuoteStart::Deferred { key, state };
                    }
                    match self
                        .rpc
                        .helper_get_token_info(&state.token, state.block_tag)
                    {
                        Ok(info) => Ok(info),
                        Err(msg) => match msg.strip_prefix("__deferred__:") {
                            Some(key) => {
                                return TokenQuoteStart::Deferred {
                                    key: key.to_string(),
                                    state,
                                }
                            }
                            None => Err(msg),
                        },
                    }
                }
            };
            match res {
                Ok(info) => {
                    let token_manager = info.token_manager.to_lowercase();
                    if token_manager == ZERO_ADDRESS {
                        self.stats.quote_token_not_visible += 1;
                        if state.attempt + 1.0 < state.max_attempts {
                            self.log_debug(&format!(
                                "盘型查询 token 尚未可见(第{}次，{}ms 后重试): token={}",
                                js_num_to_string(state.attempt + 1.0),
                                js_num_to_string(state.retry_delay_ms),
                                state.token
                            ));
                            self.sleeper.sleep_ms(state.retry_delay_ms);
                            self.pump_timers(None);
                            state.attempt += 1.0;
                            continue;
                        }
                        self.log_debug(&format!(
                            "盘型查询 token 重试耗尽仍不可见(本 tick 跳过): token={}",
                            state.token
                        ));
                        return TokenQuoteStart::Ready(None);
                    }
                    let quote = info.quote.to_lowercase();
                    self.token_quote
                        .insert(state.token.clone(), quote.clone());
                    self.stats.quote_token_queried += 1;
                    return TokenQuoteStart::Ready(Some(quote));
                }
                Err(msg) => {
                    if state.attempt + 1.0 < state.max_attempts {
                        self.stats.quote_token_query_retried += 1;
                        self.sleeper.sleep_ms(state.retry_delay_ms);
                        self.pump_timers(None);
                        state.attempt += 1.0;
                        continue;
                    }
                    self.stats.quote_token_query_failed += 1;
                    self.log_warn(&format!(
                        "盘型查询失败(tick 将跳过): token={} {}",
                        state.token, msg
                    ));
                    return TokenQuoteStart::Ready(None);
                }
            }
        }
    }

    fn token_quote_fetch_start(&mut self, token: &str) -> TokenQuoteStart {
        let create_block = self.token_create_block.get(token).copied();
        let block_tag = match create_block {
            Some(b) if b.is_finite() && b >= 0.0 => Some(b as u64),
            _ => None,
        };
        let state = TokenQuoteState {
            token: token.to_string(),
            block_tag,
            attempt: 0.0,
            max_attempts: 1.0 + self.cfg.quote_rate.retry_max_attempts,
            retry_delay_ms: self.cfg.quote_rate.retry_delay_ms,
        };
        self.token_quote_run_state(state, None)
    }

    fn token_quote_resume(&mut self, state: TokenQuoteState, value: Result<Value, String>) -> TokenQuoteStart {
        let first = match value {
            Ok(v) => Self::helper_info_from_value(&v),
            Err(msg) => Err(msg),
        };
        self.token_quote_run_state(state, Some(first))
    }

    fn increment_token_quote_await(&mut self, ms: f64) {
        self.stats.token_quote_await_count += 1;
        self.stats.token_quote_await_ms_sum += ms;
        if ms > self.stats.token_quote_await_ms_max {
            self.stats.token_quote_await_ms_max = ms;
        }
    }

    fn increment_quote_conversion_await(&mut self, ms: f64) {
        self.stats.quote_conversion_await_count += 1;
        self.stats.quote_conversion_await_ms_sum += ms;
        if ms > self.stats.quote_conversion_await_ms_max {
            self.stats.quote_conversion_await_ms_max = ms;
        }
    }

    fn get_token_quote(&mut self, token: &str) -> Option<String> {
        if let Some(q) = self.token_quote.get(token) {
            return Some(q.clone());
        }
        let t0 = self.now();
        let waiter = TokenQuoteWaiter::Warm { started_at: t0 };
        if let Some(pos) = self
            .pending_token_quotes
            .iter()
            .position(|p| p.token == token)
        {
            self.pending_token_quotes[pos].waiters.push(waiter);
            return None;
        }
        match self.token_quote_fetch_start(token) {
            TokenQuoteStart::Ready(res) => {
                let ms = js_max2(0.0, self.now() - t0);
                self.increment_token_quote_await(ms);
                res
            }
            TokenQuoteStart::Deferred { key, state } => {
                self.pending_token_quotes.push(PendingTokenQuote {
                    deferred_key: key,
                    token: token.to_string(),
                    waiters: vec![waiter],
                    state: Some(state),
                });
                None
            }
        }
    }

    fn finish_quote_fetch_result(
        &mut self,
        quote: &str,
        res: Result<Option<f64>, String>,
    ) -> QuoteRateStart {
        let now = self.now();
        match res {
            Ok(rate) => {
                self.quote_rates.set_result(quote, rate, now);
                QuoteRateStart::Done(rate)
            }
            Err(msg) => {
                let neg_s = js_num_to_string(jsnum::round(
                    self.cfg.quote_rate.neg_ttl_ms / 1000.0,
                ));
                self.log_warn(&format!(
                    "quote 汇率获取失败(负缓存{}s): quote={} {}",
                    neg_s, quote, msg
                ));
                self.quote_rates.set_negative(quote, now);
                QuoteRateStart::Done(None)
            }
        }
    }

    fn quote_rate_fetch_start(&mut self, quote: &str) -> QuoteRateStart {
        if self.quote_rate_stub.is_some()
            || self.quote_rate_stub_seq.is_some()
            || self.quote_rate_stub_throw.is_some()
        {
            let res = self.fetch_quote_rate_from_rpc(quote);
            if let Err(msg) = &res {
                if let Some(key) = msg.strip_prefix("__deferred__:") {
                    return QuoteRateStart::Deferred {
                        key: key.to_string(),
                        state: None,
                    };
                }
            }
            return self.finish_quote_fetch_result(quote, res);
        }
        // Production background execution: JS `_fetchQuoteRateFromRpc` is
        // async/off-event-loop; running its multi-RPC chain synchronously here
        // would stall WS event processing and timers for seconds. The deferred
        // key is completed by `poll_async_rpc_results` and routed through the
        // same pending_quote_rates waiters path as the sync/deferred state
        // machine.
        let platform = self.platform;
        let bnb_usd = self.bnb_usd;
        let min_wbnb = self.cfg.quote_rate.v2_min_wbnb_reserve;
        let decimals_snapshot: Vec<(String, f64)> = self
            .quote_decimals_cache
            .iter()
            .map(|(k, v)| (k.clone(), *v))
            .collect();
        if let Some(key) = self.rpc.enqueue_quote_rate_fetch(
            platform,
            quote,
            bnb_usd,
            min_wbnb,
            &decimals_snapshot,
        ) {
            return QuoteRateStart::Deferred { key, state: None };
        }
        let platform = self.platform;
        let bnb_usd = self.bnb_usd;
        let min_wbnb = self.cfg.quote_rate.v2_min_wbnb_reserve;
        let rpc = self.rpc.as_mut();
        let cache = &mut self.quote_decimals_cache;
        let dust = &mut self.stats.v2_dust_pair_downgraded;
        let logger = self.logger.as_ref();
        let progress = quote_fetch_begin(
            platform, rpc, cache, quote, bnb_usd, min_wbnb, dust, logger,
        );
        match progress {
            QuoteFetchProgress::Done(res) => self.finish_quote_fetch_result(quote, res),
            QuoteFetchProgress::Deferred { key, state } => QuoteRateStart::Deferred {
                key,
                state: Some(state),
            },
        }
    }

    fn start_background_quote_refresh(&mut self, quote: &str) {
        if self.pending_quote_rates.iter().any(|p| p.quote == quote) {
            return;
        }
        match self.quote_rate_fetch_start(quote) {
            QuoteRateStart::Done(_) => {}
            QuoteRateStart::Deferred { key, state } => {
                self.pending_quote_rates.push(PendingQuoteRate {
                    deferred_key: key,
                    quote: quote.to_string(),
                    waiters: vec![QuoteRateWaiter::RefreshOnly],
                    state,
                });
            }
        }
    }

    fn refresh_quote_rate(&mut self, quote: &str) -> Option<f64> {
        if self.pending_quote_rates.iter().any(|p| p.quote == quote) {
            return None;
        }
        match self.quote_rate_fetch_start(quote) {
            QuoteRateStart::Done(r) => r,
            QuoteRateStart::Deferred { key, state } => {
                self.pending_quote_rates.push(PendingQuoteRate {
                    deferred_key: key,
                    quote: quote.to_string(),
                    waiters: vec![QuoteRateWaiter::RefreshOnly],
                    state,
                });
                None
            }
        }
    }

    fn get_quote_conversion(&mut self, quote: &str) -> Option<f64> {
        let now = self.now();
        match self.quote_rates.decide(quote, now) {
            ConversionDecision::NegativeFresh => None,
            ConversionDecision::PositiveFresh(r) => Some(r),
            ConversionDecision::StaleUseOld(r) => {
                self.start_background_quote_refresh(quote);
                Some(r)
            }
            ConversionDecision::Refresh => {
                let counted = self.platform == Platform::Flap;
                if let Some(pos) = self.pending_quote_rates.iter().position(|p| p.quote == quote) {
                    self.pending_quote_rates[pos]
                        .waiters
                        .push(QuoteRateWaiter::RefreshOnly);
                    let _ = counted;
                    return None;
                }
                match self.quote_rate_fetch_start(quote) {
                    QuoteRateStart::Done(rate) => {
                        if counted {
                            self.increment_quote_conversion_await(0.0);
                        }
                        rate
                    }
                    QuoteRateStart::Deferred { key, state } => {
                        self.pending_quote_rates.push(PendingQuoteRate {
                            deferred_key: key,
                            quote: quote.to_string(),
                            waiters: vec![QuoteRateWaiter::RefreshOnly],
                            state,
                        });
                        None
                    }
                }
            }
        }
    }

    /// Begin an externally awaited `_getQuoteConversion(quote)` (harness async).
    pub fn begin_quote_conversion_external(&mut self, quote: &str, waiter_id: u64) -> QuoteConvBegin {
        let now = self.now();
        match self.quote_rates.decide(quote, now) {
            ConversionDecision::NegativeFresh => QuoteConvBegin::Done(None),
            ConversionDecision::PositiveFresh(r) => QuoteConvBegin::Done(Some(r)),
            ConversionDecision::StaleUseOld(r) => {
                self.start_background_quote_refresh(quote);
                QuoteConvBegin::Done(Some(r))
            }
            ConversionDecision::Refresh => {
                let counted = self.platform == Platform::Flap;
                if let Some(pos) = self.pending_quote_rates.iter().position(|p| p.quote == quote) {
                    self.pending_quote_rates[pos]
                        .waiters
                        .push(QuoteRateWaiter::External(waiter_id));
                    return QuoteConvBegin::Pending;
                }
                match self.quote_rate_fetch_start(quote) {
                    QuoteRateStart::Done(rate) => {
                        if counted {
                            self.increment_quote_conversion_await(0.0);
                        }
                        QuoteConvBegin::Done(rate)
                    }
                    QuoteRateStart::Deferred { key, state } => {
                        self.pending_quote_rates.push(PendingQuoteRate {
                            deferred_key: key,
                            quote: quote.to_string(),
                            waiters: vec![QuoteRateWaiter::External(waiter_id)],
                            state,
                        });
                        QuoteConvBegin::Pending
                    }
                }
            }
        }
    }

    pub fn take_quote_conversion_result(&mut self, waiter_id: u64) -> Option<Option<f64>> {
        self.quote_conv_results.remove(&waiter_id)
    }

    fn finish_fm_graduation(
        &mut self,
        quote: &str,
        rate: Option<f64>,
        grad: PendingFmGraduation,
    ) {
        let mut funds_bnb: Option<f64> = Some(format_ether_f64(&grad.funds_wei));
        let mut quote_token: Option<String> = None;
        if quote != ZERO_ADDRESS {
            quote_token = Some(quote.to_string());
            match rate {
                Some(r) => {
                    if let Some(f) = funds_bnb {
                        funds_bnb = Some(f * r);
                    }
                    self.stats.quote_converted += 1;
                }
                None => {
                    funds_bnb = None;
                    self.stats.quote_rate_unavailable += 1;
                }
            }
        }
        let funds_desc = match funds_bnb {
            Some(f) => format!("{:.6} BNB", f),
            None => format!(
                "{} {}(未换算)",
                format_ether_str(&grad.funds_wei),
                quote_token.clone().unwrap_or_default()
            ),
        };
        let tx = grad.tx_hash.as_deref().unwrap_or("");
        self.log_info(&format!(
            "毕业事件: token={} funds={} tx={}",
            grad.grad_token, funds_desc, tx
        ));
        if self.callbacks.has_on_graduation() {
            let info = obj_json(vec![
                ("token", Value::String(grad.grad_token.clone())),
                ("offers", f64_json(format_ether_f64(&grad.offers_wei))),
                ("quote", Value::String(quote.to_string())),
                ("fundsBnb", opt_f64_json(funds_bnb)),
                ("blockNumber", f64_json(grad.block_number)),
                ("blockTimeMs", f64_json(grad.block_time_ms)),
                (
                    "txHash",
                    grad.tx_hash
                        .map(Value::String)
                        .unwrap_or(Value::Null),
                ),
            ]);
            self.callbacks.on_graduation(&info);
        }
    }

    fn finish_fl_graduation(
        &mut self,
        quote: Option<&str>,
        rate: Option<f64>,
        grad: PendingFlGraduation,
    ) {
        let raw_funds = format_ether_f64(&grad.eth_wei);
        let mut funds_bnb: Option<f64> = Some(raw_funds);
        let mut funds_quote: Option<f64> = None;
        let mut quote_token: Option<String> = None;
        if let Some(q) = quote {
            funds_quote = Some(raw_funds);
            quote_token = Some(q.to_string());
            match rate {
                Some(r) => {
                    if let Some(f) = funds_bnb {
                        funds_bnb = Some(f * r);
                    }
                    self.stats.quote_converted += 1;
                }
                None => {
                    funds_bnb = None;
                    self.stats.quote_rate_unavailable += 1;
                }
            }
        }
        let funds_desc = match funds_bnb {
            Some(f) => format!("{:.6} BNB", f),
            None => format!(
                "{} {}(未换算)",
                funds_quote
                    .map(|q| js_num_to_string(q))
                    .unwrap_or_else(|| "null".to_string()),
                quote_token.clone().unwrap_or_default()
            ),
        };
        let tx = grad.tx_hash.as_deref().unwrap_or("");
        self.log_info(&format!(
            "毕业事件: token={} pool={} funds={} tx={}",
            grad.grad_token, grad.dex_pool, funds_desc, tx
        ));
        if self.callbacks.has_on_graduation() {
            let info = obj_json(vec![
                ("token", Value::String(grad.grad_token.clone())),
                ("dexPool", Value::String(grad.dex_pool.clone())),
                (
                    "tokenAmount",
                    f64_json(format_ether_f64(&grad.token_amount_wei)),
                ),
                ("fundsBnb", opt_f64_json(funds_bnb)),
                ("fundsQuote", opt_f64_json(funds_quote)),
                ("quoteToken", opt_str_json(&quote_token)),
                ("blockNumber", f64_json(grad.block_number)),
                ("blockTimeMs", f64_json(grad.block_time_ms)),
                (
                    "txHash",
                    grad.tx_hash
                        .map(Value::String)
                        .unwrap_or(Value::Null),
                ),
            ]);
            self.callbacks.on_graduation(&info);
        }
    }

    fn finish_fm_trade_final(
        &mut self,
        trade: PendingFmTrade,
        quote_token: Option<String>,
        rate: Option<f64>,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        let mut price_bnb = trade.price_bnb_raw;
        let mut bnb_amount = trade.bnb_amount_raw;
        let mut funds_bnb = trade.funds_bnb_raw;
        if let Some(q) = &quote_token {
            let r = match rate {
                Some(r) => r,
                None => return,
            };
            price_bnb *= r;
            bnb_amount *= r;
            funds_bnb *= r;
            self.stats.quote_converted += 1;
            let _ = q;
        }
        if self.is_duplicate_tick(&trade.obj) {
            return;
        }
        let log_index = parse_int_hex(trade.obj.get("logIndex"));
        let decoded = DecodedTick {
            token: trade.token,
            trade_type: trade.trade_type,
            trader: trade.trader,
            price_bnb,
            token_amount: trade.token_amount,
            bnb_amount,
            offers: Some(trade.offers),
            funds_bnb: Some(funds_bnb),
            quote_token,
            block_number: trade.block_number,
            block_time_ms: trade.block_time_ms,
            tx_hash: trade.tx_hash,
            log_index,
            ws_log_at: trade.ws_log_at,
        };
        self.emit_tick(decoded, resolver);
    }

    fn finish_fm_after_token_quote(
        &mut self,
        trade: PendingFmTrade,
        quote: Option<String>,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        let quote = match quote {
            Some(q) => q,
            None => {
                self.stats.non_bnb_quote_skipped += 1;
                return;
            }
        };
        if quote == ZERO_ADDRESS {
            self.finish_fm_trade_final(trade, None, Some(1.0), resolver);
            return;
        }
        let now = self.now();
        match self.quote_rates.decide(&quote, now) {
            ConversionDecision::NegativeFresh => {
                self.stats.quote_rate_unavailable += 1;
                self.stats.non_bnb_quote_skipped += 1;
            }
            ConversionDecision::PositiveFresh(r) => {
                self.finish_fm_trade_final(trade, Some(quote), Some(r), resolver);
            }
            ConversionDecision::StaleUseOld(r) => {
                self.start_background_quote_refresh(&quote);
                self.finish_fm_trade_final(trade, Some(quote), Some(r), resolver);
            }
            ConversionDecision::Refresh => {
                if let Some(pos) = self.pending_quote_rates.iter().position(|p| p.quote == quote) {
                    self.pending_quote_rates[pos]
                        .waiters
                        .push(QuoteRateWaiter::FmTrade(trade));
                    return;
                }
                match self.quote_rate_fetch_start(&quote) {
                    QuoteRateStart::Done(Some(r)) => {
                        self.finish_fm_trade_final(trade, Some(quote), Some(r), resolver);
                    }
                    QuoteRateStart::Done(None) => {
                        self.stats.quote_rate_unavailable += 1;
                        self.stats.non_bnb_quote_skipped += 1;
                    }
                    QuoteRateStart::Deferred { key, state } => {
                        self.pending_quote_rates.push(PendingQuoteRate {
                            deferred_key: key,
                            quote,
                            waiters: vec![QuoteRateWaiter::FmTrade(trade)],
                            state,
                        });
                    }
                }
            }
        }
    }

    fn finish_fm_after_conversion(
        &mut self,
        trade: PendingFmTrade,
        quote: &str,
        conv: Option<f64>,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        match conv {
            None => {
                self.stats.quote_rate_unavailable += 1;
                self.stats.non_bnb_quote_skipped += 1;
            }
            Some(rate) => {
                self.finish_fm_trade_final(trade, Some(quote.to_string()), Some(rate), resolver);
            }
        }
    }

    fn finish_fl_trade_final(
        &mut self,
        trade: PendingFlTrade,
        quote_token: Option<String>,
        rate: Option<f64>,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        let mut price_bnb = trade.price_raw;
        let mut bnb_amount = trade.bnb_raw;
        if let Some(q) = &quote_token {
            match rate {
                None => {
                    self.stats.non_bnb_quote_skipped += 1;
                    return;
                }
                Some(r) => {
                    price_bnb *= r;
                    bnb_amount *= r;
                    self.stats.quote_converted += 1;
                    let _ = q;
                }
            }
        }
        if trade.trade_type == "buy" {
            self.stats.token_bought += 1;
        } else {
            self.stats.token_sold += 1;
        }
        if self.is_duplicate_tick(&trade.obj) {
            return;
        }
        let log_index = parse_int_hex(trade.obj.get("logIndex"));
        let decoded = DecodedTick {
            token: trade.token,
            trade_type: trade.trade_type,
            trader: trade.trader,
            price_bnb,
            token_amount: trade.token_amount,
            bnb_amount,
            offers: None,
            funds_bnb: None,
            quote_token,
            block_number: trade.block_number,
            block_time_ms: trade.block_time_ms,
            tx_hash: trade.tx_hash,
            log_index,
            ws_log_at: trade.ws_log_at,
        };
        self.emit_tick(decoded, resolver);
    }

    fn finish_fl_after_conversion(
        &mut self,
        trade: PendingFlTrade,
        quote: &str,
        conv: Option<f64>,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        self.finish_fl_trade_final(trade, Some(quote.to_string()), conv, resolver);
    }

    /// Complete a deferred quote/helper-token RPC key (pair address or helper
    /// `getTokenInfo` response).
    pub fn complete_quote_deferred(
        &mut self,
        key: &str,
        value: Result<Value, String>,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        if let Some(pos) = self
            .pending_token_quotes
            .iter()
            .position(|p| p.deferred_key == key)
        {
            let mut pending = self.pending_token_quotes.remove(pos);
            let outcome = if let Some(state) = pending.state.take() {
                self.token_quote_resume(state, value)
            } else {
                let res: Option<String> = match value {
                    Ok(v) => match Self::helper_info_from_value(&v) {
                        Ok(info) => {
                            let tm = info.token_manager.to_lowercase();
                            if tm == ZERO_ADDRESS {
                                self.stats.quote_token_not_visible += 1;
                                None
                            } else {
                                let quote = info.quote.to_lowercase();
                                self.token_quote
                                    .insert(pending.token.clone(), quote.clone());
                                self.stats.quote_token_queried += 1;
                                Some(quote)
                            }
                        }
                        Err(_) => None,
                    },
                    Err(msg) => {
                        self.stats.quote_token_query_failed += 1;
                        self.log_warn(&format!(
                            "盘型查询失败(tick 将跳过): token={} {}",
                            pending.token, msg
                        ));
                        None
                    }
                };
                TokenQuoteStart::Ready(res)
            };
            let res_opt = match outcome {
                TokenQuoteStart::Deferred { key: next_key, state } => {
                    pending.deferred_key = next_key;
                    pending.state = Some(state);
                    self.pending_token_quotes.push(pending);
                    return;
                }
                TokenQuoteStart::Ready(res) => res,
            };
            let now = self.now();
            for w in pending.waiters {
                match w {
                    TokenQuoteWaiter::Warm { started_at } => {
                        let ms = js_max2(0.0, now - started_at);
                        self.increment_token_quote_await(ms);
                    }
                    TokenQuoteWaiter::FmTrade { trade, started_at } => {
                        let ms = js_max2(0.0, now - started_at);
                        self.increment_token_quote_await(ms);
                        self.finish_fm_after_token_quote(
                            trade,
                            res_opt.clone(),
                            resolver.as_deref_mut(),
                        );
                    }
                }
            }
            return;
        }
        if let Some(pos) = self
            .pending_quote_rates
            .iter()
            .position(|p| p.deferred_key == key)
        {
            let mut pending = self.pending_quote_rates.remove(pos);
            let progress: QuoteFetchProgress = if let Some(st) = pending.state.take() {
                let rpc = self.rpc.as_mut();
                let cache = &mut self.quote_decimals_cache;
                let dust = &mut self.stats.v2_dust_pair_downgraded;
                let logger = self.logger.as_ref();
                quote_fetch_resume(st, Some(value), rpc, cache, dust, logger)
            } else {
                // Legacy fallback (stub sentinel path): interpret value as V2 pair.
                let platform = self.platform;
                let bnb_usd = self.bnb_usd;
                let min_wbnb = self.cfg.quote_rate.v2_min_wbnb_reserve;
                match value {
                    Err(msg) => QuoteFetchProgress::Done(Err(msg)),
                    Ok(v) => {
                        let pair_s = if v.is_null() || !truthy(Some(&v)) {
                            None
                        } else {
                            let s_v = js_string_of(Some(&v));
                            if s_v.is_empty() || s_v.eq_ignore_ascii_case(ZERO_ADDRESS) {
                                None
                            } else {
                                Some(s_v)
                            }
                        };
                        let rpc = self.rpc.as_mut();
                        let cache = &mut self.quote_decimals_cache;
                        let dust = &mut self.stats.v2_dust_pair_downgraded;
                        let logger = self.logger.as_ref();
                        let res = fetch_quote_rate_v2_after_pair(
                            platform, rpc, cache, &pending.quote, pair_s, min_wbnb, dust, logger,
                        )
                        .and_then(|r| match r {
                            Some(v) => Ok(Some(v)),
                            None => {
                                let rpc2 = self.rpc.as_mut();
                                let cache2 = &mut self.quote_decimals_cache;
                                let logger2 = self.logger.as_ref();
                                fetch_quote_rate_from_rpc_after_v2(
                                    platform, rpc2, cache2, &pending.quote, bnb_usd, logger2,
                                )
                            }
                        });
                        QuoteFetchProgress::Done(res)
                    }
                }
            };
            match progress {
                QuoteFetchProgress::Deferred { key: next_key, state } => {
                    pending.deferred_key = next_key;
                    pending.state = Some(state);
                    self.pending_quote_rates.push(pending);
                    return;
                }
                QuoteFetchProgress::Done(res) => {
                    self.finish_quote_rate_pending(pending, res, resolver);
                }
            }
        }
    }

    /// Apply a resolved quote-rate fetch result to the cache and fan out to
    /// any pending waiters (shared by the sync/deferred transport path and the
    /// production background worker path).
    fn finish_quote_rate_pending(
        &mut self,
        pending: PendingQuoteRate,
        res: Result<Option<f64>, String>,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        let now = self.now();
        let rate: Option<f64> = match res {
            Ok(r) => {
                self.quote_rates.set_result(&pending.quote, r, now);
                r
            }
            Err(msg) => {
                let neg_s = js_num_to_string(jsnum::round(
                    self.cfg.quote_rate.neg_ttl_ms / 1000.0,
                ));
                self.log_warn(&format!(
                    "quote 汇率获取失败(负缓存{}s): quote={} {}",
                    neg_s, pending.quote, msg
                ));
                self.quote_rates.set_negative(&pending.quote, now);
                None
            }
        };
        for w in pending.waiters {
            match w {
                QuoteRateWaiter::RefreshOnly => {}
                QuoteRateWaiter::External(id) => {
                    if self.platform == Platform::Flap {
                        self.increment_quote_conversion_await(0.0);
                    }
                    self.quote_conv_results.insert(id, rate);
                }
                QuoteRateWaiter::FmTrade(trade) => {
                    self.finish_fm_after_conversion(
                        trade,
                        &pending.quote,
                        rate,
                        resolver.as_deref_mut(),
                    );
                }
                QuoteRateWaiter::FlTrade(trade) => {
                    if self.platform == Platform::Flap {
                        self.increment_quote_conversion_await(0.0);
                    }
                    self.finish_fl_after_conversion(
                        trade,
                        &pending.quote,
                        rate,
                        resolver.as_deref_mut(),
                    );
                }
                QuoteRateWaiter::FmGraduation { grad } => {
                    self.finish_fm_graduation(&pending.quote, rate, grad);
                }
                QuoteRateWaiter::FlGraduation { grad } => {
                    if self.platform == Platform::Flap {
                        self.increment_quote_conversion_await(0.0);
                    }
                    self.finish_fl_graduation(Some(&pending.quote), rate, grad);
                }
            }
        }
    }

    /// Apply a background quote-rate result to a pending `finish_launch_price_bnb`
    /// computation (JS `_fetchLaunchPriceBnb`: failure silently keeps the
    /// platform-constant fallback, rate<=0/null returns without setting P0).
    fn finish_launch_price_quote(
        &mut self,
        pending: PendingLaunchPriceQuote,
        res: Result<Option<f64>, String>,
    ) {
        match res {
            Ok(Some(rate)) if rate > 0.0 => {
                if let Some(p0) = p0_bnb(&pending.max_raising_wei, rate) {
                    if let Some(f) = self.factor.as_mut() {
                        f.set_launch_price_bnb(&pending.token, p0);
                    }
                }
            }
            Ok(_) => {}
            Err(msg) => {
                self.log_debug(&format!(
                    "发行价反解失败(回落常量): token={} {}",
                    pending.token, msg
                ));
            }
        }
    }

    /// Replay buffered worker logs in order on the pump thread (level:
    /// 0=info 1=warn 2=error 3=debug).
    fn replay_buffered_logs(&self, logs: &[(u8, String)]) {
        for (level, msg) in logs {
            match level {
                0 => self.logger.info(msg),
                1 => self.logger.warn(msg),
                2 => self.logger.error(msg),
                _ => self.logger.debug(msg),
            }
        }
    }

    /// Drain background RPC completions (quote-rate fetches + helper token
    /// quotes) and resume their pending entries/waiters.
    pub fn poll_async_rpc_results(
        &mut self,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        if self.async_poll_active {
            return;
        }
        self.async_poll_active = true;
        loop {
            let quotes = self.rpc.drain_quote_rate_fetches();
            let helpers = self.rpc.drain_helper_token_quotes();
            if quotes.is_empty() && helpers.is_empty() {
                break;
            }
            for (key, outcome) in quotes {
                self.replay_buffered_logs(&outcome.logs);
                if outcome.v2_dust_pair_downgraded != 0 {
                    self.stats.v2_dust_pair_downgraded += outcome.v2_dust_pair_downgraded;
                }
                if let Some(pos) = self
                    .pending_quote_rates
                    .iter()
                    .position(|p| p.deferred_key == key)
                {
                    let pending = self.pending_quote_rates.remove(pos);
                    self.finish_quote_rate_pending(pending, outcome.res, resolver.as_deref_mut());
                    continue;
                }
                if let Some(pos) = self
                    .pending_launch_price_quotes
                    .iter()
                    .position(|p| p.deferred_key == key)
                {
                    let pending = self.pending_launch_price_quotes.remove(pos);
                    self.finish_launch_price_quote(pending, outcome.res);
                }
            }
            for (key, res) in helpers {
                self.complete_quote_deferred(&key, res, resolver.as_deref_mut());
            }
        }
        self.async_poll_active = false;
    }

    // ── Tick pipeline ──────────────────────────────────────────────────

    fn emit_tick(
        &mut self,
        decoded: DecodedTick,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        self.hooks.on_tick_emitted(&decoded.tx_hash);
        let price_usd = if self.bnb_usd > 0.0 {
            Some(decoded.price_bnb * self.bnb_usd)
        } else {
            None
        };
        let received_at = self.now();
        let platform_str = self.platform.as_str();
        self.latency.note_tick(&LatencyTick {
            token: decoded.token.clone(),
            block_time_ms: decoded.block_time_ms,
            ws_log_at: decoded.ws_log_at,
            emit_at: received_at,
            platform: platform_str,
        });
        if let Some(p) = price_usd {
            if p > 0.0 {
                let token_found = match self.token_pool.as_mut() {
                    Some(pool) => pool.get_token(&decoded.token, "bsc"),
                    None => false,
                };
                if token_found {
                    if let Some(pool) = self.token_pool.as_mut() {
                        pool.update_price(&decoded.token, "bsc", p, received_at);
                    }
                    self.stats.pool_updates += 1;
                }
            }
        }
        let tick_row = TickRow {
            experiment_id: self.experiment_id.clone(),
            token_address: decoded.token.clone(),
            tx_hash: decoded.tx_hash.clone(),
            log_index: decoded.log_index,
            trade_type: decoded.trade_type.clone(),
            trader_address: decoded.trader.clone(),
            sender_address: None,
            price_bnb: decoded.price_bnb,
            price_usd,
            bnb_amount: decoded.bnb_amount,
            token_amount: decoded.token_amount,
            price_outlier: false,
            block_number: decoded.block_number,
            block_time: iso_from_ms(decoded.block_time_ms),
            received_at: iso_from_ms(received_at),
            platform: platform_str.to_string(),
            quote_token: decoded.quote_token.clone(),
        };
        match resolver {
            Some(r) => {
                let mut row = tick_row;
                let price_fa = self.feed_fa(&decoded, &mut row, price_usd, true);
                let entry_id = self.next_entry_id;
                self.next_entry_id += 1;
                self.pending_meta.insert(
                    entry_id,
                    PendingMeta {
                        decoded: decoded.clone(),
                        price_usd,
                        price_fa,
                    },
                );
                r.submit(entry_id, row, &decoded.trader, &decoded.tx_hash);
                self.flush_wss_bridge(Some(&mut *r));
                let rows = r.drain_resolved();
                self.apply_resolved_rows(rows);
            }
            None => {
                let mut row = tick_row;
                self.feed_fa(&decoded, &mut row, price_usd, false);
                self.push_tick_row(row);
            }
        }
        if self.callbacks.has_on_tick() {
            let info = obj_json(vec![
                ("token_address", Value::String(decoded.token.clone())),
                ("trade_type", Value::String(decoded.trade_type.clone())),
                ("price_bnb", f64_json(decoded.price_bnb)),
                ("price_usd", opt_f64_json(price_usd)),
                ("timestamp", f64_json(decoded.block_time_ms)),
            ]);
            self.callbacks.on_tick(&info);
        }
    }

    pub fn apply_resolved_rows(&mut self, rows: Vec<crate::sender_resolver::ResolvedRow>) {
        for r in rows {
            if let Some(meta) = self.pending_meta.remove(&r.entry_id) {
                let row = r.row;
                let _ = self.feed_wallet(&meta.decoded, &row, meta.price_usd, meta.price_fa);
                self.push_tick_row(row);
            } else {
                // Row belongs to another collector sharing the same resolver
                // (harness namespaces entry ids). Preserve it for routing.
                self.unmatched_resolved.push(r);
            }
        }
    }

    pub fn take_unmatched_resolved(&mut self) -> Vec<crate::sender_resolver::ResolvedRow> {
        std::mem::take(&mut self.unmatched_resolved)
    }

    fn feed_fa(
        &mut self,
        decoded: &DecodedTick,
        tick_row: &mut TickRow,
        price_usd: Option<f64>,
        defer_wallet: bool,
    ) -> Option<FaResult> {
        if self.factor.is_none() || decoded.bnb_amount < self.cfg.min_tick_bnb {
            return None;
        }
        let sender = tick_row
            .sender_address
            .clone()
            .filter(|s| !s.is_empty());
        let tick = FaTick {
            token_address: decoded.token.clone(),
            trade_type: decoded.trade_type.clone(),
            trader_address: decoded.trader.clone(),
            sender_address: sender,
            price_bnb: decoded.price_bnb,
            price_usd,
            bnb_amount: decoded.bnb_amount,
            token_amount: decoded.token_amount,
            block_number: decoded.block_number,
            timestamp: decoded.block_time_ms,
            tx_hash: decoded.tx_hash.clone(),
            log_index: decoded.log_index,
            quote_token: decoded.quote_token.clone(),
        };
        let res = match self.factor.as_mut() {
            Some(f) => f.process_tick(&tick, defer_wallet),
            None => None,
        };
        if let Some(r) = res {
            if r.price_outlier {
                tick_row.price_outlier = true;
            }
        }
        res
    }

    fn feed_wallet(
        &mut self,
        decoded: &DecodedTick,
        tick_row: &TickRow,
        price_usd: Option<f64>,
        price_fa: Option<FaResult>,
    ) -> Option<FaResult> {
        if self.factor.is_none() || decoded.bnb_amount < self.cfg.min_tick_bnb {
            return None;
        }
        let sender = tick_row
            .sender_address
            .clone()
            .filter(|s| !s.is_empty());
        let wallet = FaWalletTick {
            token_address: decoded.token.clone(),
            trade_type: decoded.trade_type.clone(),
            trader_address: decoded.trader.clone(),
            sender_address: sender,
            price_bnb: decoded.price_bnb,
            price_usd,
            bnb_amount: decoded.bnb_amount,
            token_amount: decoded.token_amount,
            block_number: decoded.block_number,
            timestamp: decoded.block_time_ms,
            tx_hash: decoded.tx_hash.clone(),
            log_index: decoded.log_index,
            quote_token: decoded.quote_token.clone(),
            price_accepted: price_fa.map(|r| r.price_accepted).unwrap_or(false),
        };
        let include_quote = self.platform == Platform::Fourmeme;
        match self.factor.as_mut() {
            Some(f) => f.apply_wallet_tick(&wallet, include_quote),
            None => None,
        }
    }

    fn push_tick_row(&mut self, row: TickRow) {
        self.stats.ticks_buffered += 1;
        let now = self.now();
        self.ring.push(&row, now);
        self.stats.ring_tokens = self.ring.stats.ring_tokens as i64;
        self.stats.ring_swept = self.ring.stats.ring_swept;
        self.stats.ring_partial_pulls = self.ring.stats.ring_partial_pulls;
        self.tick_buffer.push(row.clone());
        self.hooks.on_tick_buffered(&row);
        let threshold = self.cfg.tick_buffer.flush_threshold;
        if (self.tick_buffer.len() as f64) >= threshold {
            self.flush_tick_buffer();
        }
        self.check_tick_buffer_watermark();
    }

    fn check_tick_buffer_watermark(&mut self) {
        let len = self.tick_buffer.len() as f64;
        let threshold = self.cfg.tick_buffer.alert_threshold_rows;
        let re_alert = self.cfg.tick_buffer.alert_re_alert_ms;
        if len >= threshold {
            let now = self.now();
            if now - self.tick_last_alert_at >= re_alert {
                self.tick_last_alert_at = now;
                self.tick_buffer_high_watermark = true;
                let len_i = self.tick_buffer.len() as i64;
                if len_i > self.stats.tick_buffer_high_watermark_peak {
                    self.stats.tick_buffer_high_watermark_peak = len_i;
                }
                self.stats.tick_buffer_high_watermark_alerts += 1;
                self.log_error(&format!(
                    "[TickBuffer高水位] buffer={} 阈值={} 累计写失败={}——落库速度跟不上，绝不丢行",
                    js_num_to_string(len),
                    js_num_to_string(threshold),
                    self.stats.ticks_flush_failed
                ));
                let _ = self.hooks.on_tick_buffer_high_watermark(self.tick_buffer.len());
            }
        } else if self.tick_buffer_high_watermark {
            self.tick_buffer_high_watermark = false;
            self.log_info(&format!(
                "[TickBuffer高水位恢复] buffer={} 已回落至阈值 {} 以下",
                js_num_to_string(len),
                js_num_to_string(threshold)
            ));
        }
    }

    pub fn flush_tick_buffer(&mut self) {
        if self.tick_buffer.is_empty() {
            return;
        }
        if self.tick_flush_in_progress {
            return;
        }
        if self.cfg.dry_run {
            self.tick_buffer.clear();
            return;
        }
        self.tick_flush_in_progress = true;
        let logger = self.logger.clone();
        let tag = self.tag();
        if self.db.is_none() {
            self.tick_flush_in_progress = false;
            return;
        }
        let batch_size = self.cfg.tick_buffer.batch_size.max(1.0) as usize;
        let mut total_written = 0usize;
        loop {
            if self.tick_buffer.is_empty() {
                break;
            }
            let take_n = std::cmp::min(batch_size, self.tick_buffer.len());
            let batch: Vec<TickRow> = self.tick_buffer.drain(0..take_n).collect();
            if batch.is_empty() {
                break;
            }
            let upsert_res = {
                let db = match self.db.as_deref_mut() {
                    Some(d) => d,
                    None => break,
                };
                upsert_tick_batch(db, &batch, &mut self.stats, logger.as_ref(), tag)
            };
            match upsert_res {
                Ok(r) => {
                    total_written += r.written;
                }
                Err(err) => {
                    logger.warn(&format!(
                        "tick 写入失败(将重试): {} batchSize={}",
                        err.message,
                        batch.len()
                    ));
                    self.stats.ticks_flush_failed += batch.len() as i64;
                    // unshift batch back to front preserving order
                    let mut restored = batch;
                    restored.extend(self.tick_buffer.drain(..));
                    self.tick_buffer = restored;
                    break;
                }
            }
        }
        self.stats.ticks_written += total_written as i64;
        self.tick_flush_in_progress = false;
    }

    // ── BNB/USD ────────────────────────────────────────────────────────

    pub fn fetch_bnb_usd(&mut self) {
        let path = vec![WBNB_BSC.to_string(), crate::config::USDT_BSC.to_string()];
        let res = self.rpc.router_get_amounts_out("1000000000000000000", &path);
        match res {
            Ok(amounts) => match amounts.get(1) {
                Some(second) => {
                    let price = format_ether_f64(second);
                    if price > 0.0 {
                        self.bnb_usd = price;
                        self.stats.bnb_usd_updates += 1;
                    }
                }
                None => {
                    self.log_warn(&format!(
                        "BNB/USD 获取失败(沿用缓存 {}): amounts[1] undefined",
                        js_num_to_string(self.bnb_usd)
                    ));
                }
            },
            Err(msg) => {
                self.log_warn(&format!(
                    "BNB/USD 获取失败(沿用缓存 {}): {}",
                    js_num_to_string(self.bnb_usd),
                    msg
                ));
            }
        }
    }

    // ── FL QuoteSet backfill & blind window ────────────────────────────

    fn resolve_backfill_rpc_url(&self) -> Option<String> {
        match self.cfg.quote_rate.backfill_rpc_url.as_deref() {
            Some("ankrFromEnv") => resolve_ankr_http_from_env(&self.cfg.env),
            Some(s) if !s.is_empty() => Some(s.to_string()),
            _ => None,
        }
    }

    fn stash_exempt_during_backfill(&self, is_launch: bool, data: &str) -> bool {
        match decode_stash_token(is_launch, data) {
            Some(token) => {
                self.non_bnb_quote_tokens.contains_key(&token)
                    || self.session_created_tokens.contains(&token)
            }
            None => false,
        }
    }

    fn apply_quote_set(&mut self, token: &str, quote_token: &str, block_number: f64, log_index: f64) -> bool {
        if let Some((lbn, lli)) = self.quote_set_blocks.get(token).copied() {
            if block_number < lbn || (block_number == lbn && log_index <= lli) {
                return false;
            }
        }
        self.quote_set_blocks
            .insert(token.to_string(), (block_number, log_index));
        if quote_token == ZERO_ADDRESS {
            self.non_bnb_quote_tokens.shift_remove(token);
        } else {
            self.non_bnb_quote_tokens
                .insert(token.to_string(), quote_token.to_string());
        }
        true
    }

    fn schedule_quote_backfill(
        &mut self,
        retry_delay_ms: f64,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        if self.quote_map_stream.is_some() {
            return;
        }
        if self.platform == Platform::Flap && !self.quote_map_db_loaded {
            // M5 B1: production DbClient streams QuoteSet rows from background
            // workers (keyset pagination + id-range partitions). The pump only
            // drains batches incrementally, so WSS frames / wssDownGuard keep
            // advancing while historical rows load.
            if let Some(handle) = self
                .db
                .as_mut()
                .and_then(|db| db.start_quote_map_stream(QUOTE_MAP_STREAM_WORKERS))
            {
                self.log_info(&format!(
                    "QuoteSet 持久映射加载(异步流式): workers={} 页大小=1000",
                    QUOTE_MAP_STREAM_WORKERS
                ));
                self.quote_map_stream = Some(QuoteMapStreamState {
                    rx: handle.rx,
                    raw_rows: 0,
                    valid_rows: 0,
                    max_block: None,
                    retry_delay_ms,
                });
                return;
            }
        }
        let r = if self.quote_map_db_loaded {
            self.settle_quote_backfill(resolver.as_deref_mut())
        } else {
            self.backfill_quote_sets(resolver.as_deref_mut())
        };
        if let Err(err) = r {
            self.handle_quote_backfill_error(retry_delay_ms, err);
        }
    }

    fn handle_quote_backfill_error(&mut self, retry_delay_ms: f64, err: String) {
        let next_delay = if retry_delay_ms == 0.0 {
            30000.0
        } else {
            let d = retry_delay_ms * 2.0;
            if d < 300000.0 {
                d
            } else {
                300000.0
            }
        };
        let secs = js_num_to_string(jsnum::round(next_delay / 1000.0));
        self.log_warn(&format!(
            "TokenQuoteSet 启动回放失败({}s 后重试): {}",
            secs, err
        ));
        let due = self.now() + next_delay;
        self.trace_schedule("quote_retry", "timeout", next_delay, due);
        self.quote_backfill_retry_due = Some((due, next_delay));
    }

    /// Drain a bounded number of async QuoteSet stream messages per pump call.
    /// When the stream disconnects cleanly, finish the DB-map log bookkeeping
    /// and run the existing replay/flush settlement (same semantics as the
    /// synchronous path).
    fn poll_quote_map_stream(
        &mut self,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        let mut state = match self.quote_map_stream.take() {
            Some(s) => s,
            None => return,
        };
        let mut done = false;
        let mut error: Option<String> = None;
        let mut handled = 0usize;
        while handled < QUOTE_MAP_STREAM_BATCHES_PER_POLL {
            match state.rx.try_recv() {
                Ok(QuoteMapStreamMsg::Entries(entries)) => {
                    for e in entries {
                        self.apply_quote_set(&e.token, &e.quote, e.block_number, e.log_index);
                    }
                }
                Ok(QuoteMapStreamMsg::Summary {
                    raw_rows,
                    valid_rows,
                    max_block,
                }) => {
                    state.raw_rows += raw_rows;
                    state.valid_rows += valid_rows;
                    state.max_block = match (state.max_block, max_block) {
                        (Some(a), Some(b)) => Some(if a >= b { a } else { b }),
                        (None, Some(b)) => Some(b),
                        (Some(a), None) => Some(a),
                        (None, None) => None,
                    };
                }
                Ok(QuoteMapStreamMsg::Error(msg)) => {
                    error = Some(msg);
                    break;
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => break,
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                    done = true;
                    break;
                }
            }
            handled += 1;
        }
        if let Some(msg) = error {
            self.handle_quote_backfill_error(
                state.retry_delay_ms,
                format!("QuoteSet 持久映射加载失败: {}", msg),
            );
            return;
        }
        if !done {
            self.quote_map_stream = Some(state);
            return;
        }
        self.quote_map_db_loaded = true;
        self.quote_map_watermark = state.max_block;
        self.stats.quote_set_persist_loaded = state.valid_rows;
        if state.raw_rows > 0 {
            let wm_str = match state.max_block {
                Some(w) => js_num_to_string(w),
                None => "null".to_string(),
            };
            self.log_info(&format!(
                "QuoteSet 持久映射加载: {} 条 → 非BNB计价={} 水位={}",
                state.valid_rows,
                self.non_bnb_quote_tokens.len(),
                wm_str
            ));
        }
        if let Err(err) = self.settle_quote_backfill(resolver.as_deref_mut()) {
            self.handle_quote_backfill_error(state.retry_delay_ms, err);
        }
    }

    fn backfill_quote_sets(
        &mut self,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> Result<(), String> {
        let rpc_url = self
            .resolve_backfill_rpc_url()
            .unwrap_or_else(|| BSC_DATASEED_RPC_URL.to_string());
        let to_block = self.rpc.quote_backfill_block_number()? as f64;
        let watermark = self
            .load_quote_map_from_db()
            .map_err(|e| format!("QuoteSet 持久映射加载失败: {}", e))?;
        self.run_quote_backfill_replay(&rpc_url, to_block, watermark, resolver.as_deref_mut())
    }

    /// Async-stream settlement after DB map is loaded (`quote_map_watermark`
    /// holds the persisted watermark). Skips the legacy DB `select` loop.
    fn settle_quote_backfill(
        &mut self,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> Result<(), String> {
        let rpc_url = self
            .resolve_backfill_rpc_url()
            .unwrap_or_else(|| BSC_DATASEED_RPC_URL.to_string());
        let to_block = self.rpc.quote_backfill_block_number()? as f64;
        let watermark = self.quote_map_watermark;
        self.run_quote_backfill_replay(&rpc_url, to_block, watermark, resolver)
    }

    fn run_quote_backfill_replay(
        &mut self,
        rpc_url: &str,
        to_block: f64,
        watermark: Option<f64>,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> Result<(), String> {
        let from_block = match watermark {
            Some(w) => js_max2(0.0, w - 100.0),
            None => {
                let window = jsnum::ceil(
                    self.cfg.quote_rate.full_backfill_minutes
                        * crate::config::QUOTE_BACKFILL_BLOCKS_PER_MIN,
                );
                js_max2(0.0, to_block - window)
            }
        };
        let from_i = jsnum::floor(from_block);
        let to_i = jsnum::floor(to_block);
        let logs = if to_i >= from_i {
            self.fetch_quote_set_logs(from_i as u64, to_i as u64)?
        } else {
            Vec::new()
        };
        self.apply_quote_set_logs(&logs)?;
        let wm_desc = match watermark {
            Some(w) => format!("（水位={} 增量）", js_num_to_string(w)),
            None => "（DB空·全量窗）".to_string(),
        };
        let host = host_of_url(rpc_url);
        self.log_info(&format!(
            "TokenQuoteSet 启动回放完成: blocks {}→{}{} events={} applied后非BNB计价={} rpc={}",
            js_num_to_string(from_i),
            js_num_to_string(to_i),
            wm_desc,
            logs.len(),
            self.non_bnb_quote_tokens.len(),
            host
        ));
        self.flush_pending_during_backfill(resolver.as_deref_mut());
        Ok(())
    }

    fn load_quote_map_from_db(&mut self) -> Result<Option<f64>, String> {
        // Compact streaming page parse (M5 B1 memory fix): never retain the
        // serde_json row Vec across pages; exact legacy ordering
        // (blockNumber, logIndex stable sort over id order) is preserved.
        struct CompactRow {
            token: String,
            quote: String,
            bn: f64,
            li: f64,
        }
        let mut rows: Vec<CompactRow> = Vec::new();
        let mut raw_rows: i64 = 0;
        let mut after_id: f64 = 0.0;
        let db = match self.db.as_mut() {
            Some(d) => d,
            None => return Err("supabase client unavailable".to_string()),
        };
        loop {
            let q = crate::sinks::SelectQuery::new("wss_events", &["id", "payload"])
                .eq("kind", Value::String("token_quote_set".to_string()))
                .eq("platform", Value::String("flap".to_string()))
                .gt("id", f64_json(after_id))
                .order("id", true)
                .limit(1000);
            let page = db.select(&q).map_err(|e| e.message)?;
            if page.is_empty() {
                break;
            }
            let last_id = page
                .last()
                .and_then(|r| r.get("id"))
                .map(|v| js_number_of(Some(v)))
                .unwrap_or(after_id);
            let page_len = page.len();
            raw_rows += page_len as i64;
            for row in &page {
                if let Some(e) = crate::quote_map::parse_quote_set_row(row) {
                    rows.push(CompactRow {
                        token: e.token,
                        quote: e.quote,
                        bn: e.block_number,
                        li: e.log_index,
                    });
                }
            }
            after_id = last_id;
            if page_len < 1000 {
                break;
            }
        }
        if raw_rows == 0 {
            return Ok(None);
        }
        rows.sort_by(|a, b| {
            a.bn.partial_cmp(&b.bn)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(a.li.partial_cmp(&b.li).unwrap_or(std::cmp::Ordering::Equal))
        });
        for r in &rows {
            self.apply_quote_set(&r.token, &r.quote, r.bn, r.li);
        }
        self.stats.quote_set_persist_loaded = rows.len() as i64;
        let watermark = rows.last().map(|x| x.bn);
        let wm_str = match watermark {
            Some(w) => js_num_to_string(w),
            None => "null".to_string(),
        };
        self.log_info(&format!(
            "QuoteSet 持久映射加载: {} 条 → 非BNB计价={} 水位={}",
            rows.len(),
            self.non_bnb_quote_tokens.len(),
            wm_str
        ));
        Ok(watermark)
    }

    fn fetch_quote_set_logs(&mut self, from_block: u64, to_block: u64) -> Result<Vec<crate::sinks::RawLog>, String> {
        let mut out: Vec<crate::sinks::RawLog> = Vec::new();
        let topic0 = FL_TOKEN_QUOTE_SET_TOPIC0;
        let portal = self.cfg.portal.clone();
        let chunk = QUOTE_SET_BACKFILL_CHUNK;
        let mut start = from_block;
        loop {
            if start > to_block {
                break;
            }
            let end = std::cmp::min(start.saturating_add(chunk - 1), to_block);
            let logs = self
                .rpc
                .quote_backfill_get_logs_single(&portal, start, end, topic0)?;
            out.extend(logs);
            if end < to_block {
                // JS awaits 500ms between chunks (injected Sleeper; test clock advances virtually).
                self.sleeper.sleep_ms(500.0);
                self.pump_timers(None);
            }
            if end == u64::MAX {
                break;
            }
            start = end + 1;
        }
        Ok(out)
    }

    fn apply_quote_set_logs(&mut self, logs: &[crate::sinks::RawLog]) -> Result<(), String> {
        let mut applied = 0i64;
        for log in logs {
            let (token, quote) = decode_fl_quote_set(&log.data)?;
            let bn = parse_int_hex(log.block_number.as_ref().map(|s| Value::String(s.clone())).as_ref());
            let li = parse_int_hex(log.log_index.as_ref().map(|s| Value::String(s.clone())).as_ref());
            if self.apply_quote_set(&token, &quote, bn, li) {
                applied += 1;
            }
        }
        self.stats.quote_set_backfilled = applied;
        Ok(())
    }

    fn flush_pending_during_backfill(
        &mut self,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        self.quote_backfill_settled = true;
        if self.pending_during_backfill.is_empty() {
            return;
        }
        let pending = std::mem::take(&mut self.pending_during_backfill);
        self.stats.pending_during_backfill = 0;
        self.log_info(&format!(
            "回放缺口暂存重放开始: {} 条（含 BNB 盘/非 BNB 盘 trade 与 graduation）",
            pending.len()
        ));
        for item in &pending {
            let r = self.process_log(&item.log_entry, item.block_time_sec, resolver.as_deref_mut());
            if let Err(err) = r {
                self.log_error(&format!(
                    "回放缺口暂存重放中断: {}（已重放条数不计入 flushed，剩余丢弃——单条 _processLog 内部有全 catch，此为防御层）",
                    err
                ));
                return;
            }
        }
        self.stats.pending_backfill_flushed += pending.len() as i64;
        self.log_info(&format!(
            "回放缺口暂存重放完成: {} 条（换算={}）",
            pending.len(),
            self.stats.quote_converted
        ));
    }

    // ── TokenCreate startup backfill ───────────────────────────────────

    fn schedule_token_create_backfill(&mut self) {
        if self.cfg.dry_run || !self.cfg.token_create_backfill.enabled {
            return;
        }
        if !self.callbacks.has_on_backfill_token_create() {
            return;
        }
        let r = self.run_token_create_backfill();
        if let Err(err) = r {
            self.log_warn(&format!(
                "TokenCreate 启动回填失败（不影响实时采集）: {}",
                err
            ));
        }
    }

    fn resolve_token_create_backfill_rpc_url(&self) -> String {
        if let Some(u) = &self.cfg.token_create_backfill.rpc_url {
            if !u.is_empty() {
                return u.clone();
            }
        }
        match self.platform {
            Platform::Fourmeme => {
                if let Some(u) = resolve_ankr_http_from_env(&self.cfg.env) {
                    return u;
                }
            }
            Platform::Flap => {
                if let Some(u) = resolve_ankr_http_from_env(&self.cfg.env) {
                    return u;
                }
            }
        }
        BSC_DATASEED_RPC_URL.to_string()
    }

    fn run_token_create_backfill(&mut self) -> Result<Value, String> {
        if self.cfg.dry_run {
            return Ok(json!({"skipped": "dry_run"}));
        }
        if !self.cfg.token_create_backfill.enabled {
            return Ok(json!({"skipped": "disabled"}));
        }
        if !self.callbacks.has_on_backfill_token_create() {
            return Ok(json!({"skipped": "no_callback"}));
        }
        let _rpc_url = self.resolve_token_create_backfill_rpc_url();
        let platform = self.platform;
        let cfg = self.cfg.token_create_backfill.clone();
        let mut decode_log = move |log_like: &Value, block_time_ms: f64| -> Result<Option<Value>, String> {
            let data = match log_like.get("data") {
                Some(Value::String(s)) if !s.is_empty() => s.clone(),
                _ => "0x".to_string(),
            };
            let bn = parse_int_hex(log_like.get("blockNumber"));
            let tx_hash = log_like.get("transactionHash").and_then(|v| v.as_str());
            match platform {
                Platform::Fourmeme => {
                    parse_fm_token_create_info(&data, bn, block_time_ms, tx_hash).map(Some)
                }
                Platform::Flap => {
                    parse_fl_token_created_info(&data, bn, block_time_ms, tx_hash).map(Some)
                }
            }
        };
        let addresses = match self.platform {
            Platform::Fourmeme => self.cfg.fm_backfill_addresses(),
            Platform::Flap => vec![self.cfg.portal.clone()],
        };
        let topic0 = match self.platform {
            Platform::Fourmeme => FM_TOKEN_CREATE_TOPIC0.to_string(),
            Platform::Flap => FL_TOKEN_CREATED_TOPIC0.to_string(),
        };
        let module_name = match self.platform {
            Platform::Fourmeme => crate::config::FM_BACKFILL_MODULE.to_string(),
            Platform::Flap => crate::config::FL_BACKFILL_MODULE.to_string(),
        };
        let dry_run = self.cfg.dry_run;
        let platform_str = self.platform.as_str().to_string();
        let logger = self.logger.clone();
        let sleeper = self.sleeper.clone();
        let clock = self.clock.clone();
        // Borrow fields disjointly.
        let rpc_opt: Option<&mut (dyn ChainRpc + 'static)> = Some(self.rpc.as_mut());
        let db_opt: Option<&mut (dyn DbClient + 'static)> = self.db.as_deref_mut();
        let callbacks: &mut (dyn Callbacks + 'static) = self.callbacks.as_mut();
        let opts = BackfillOpts {
            platform: platform_str,
            module_name,
            addresses,
            topic0,
            decode_log: &mut decode_log,
            callbacks,
            logger: logger.as_ref(),
            config: cfg,
            rpc: rpc_opt,
            db: db_opt,
            dry_run,
            range_override: None,
        };
        backfill_missed_token_creates_with(opts, sleeper.as_ref(), clock.as_ref())
    }

    // ── WSS RPC request channel (§3.3) ─────────────────────────────────

    pub fn request_rpc(
        &mut self,
        method: &str,
        params: Value,
        timeout_ms: f64,
    ) -> Result<u64, String> {
        if !(self.ws_present && self.ws_state == WS_OPEN) {
            self.stats.wss_rpc_errors += 1;
            return Err("wss_not_open".to_string());
        }
        let id = self.rpc_id;
        self.rpc_id += 1;
        let now = self.now();
        self.rpc_pending.insert(
            id,
            RpcPending {
                method: method.to_string(),
                timeout_at: now + timeout_ms,
            },
        );
        self.stats.wss_rpc_requests += 1;
        self.send(json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        }));
        Ok(id)
    }

    pub fn take_rpc_result(&mut self, id: u64) -> Option<Result<Value, String>> {
        self.rpc_results.remove(&id)
    }

    pub fn pending_rpc_count(&self) -> usize {
        self.rpc_pending.len()
    }

    // ── Timer pump (manual deterministic event loop) ───────────────────

    pub fn pump_timers(
        &mut self,
        mut resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        self.poll_async_rpc_results(resolver.as_deref_mut());
        let mut guard = 0;
        loop {
            guard += 1;
            if guard > 200_000 {
                break;
            }
            let now = self.now();
            // Find earliest due timer
            let mut best: Option<(f64, u8)> = None; // (due, kind)
            let consider = |due: Option<f64>, kind: u8, best: &mut Option<(f64, u8)>| {
                if let Some(d) = due {
                    if d <= now {
                        match best {
                            None => *best = Some((d, kind)),
                            Some((bd, bk)) => {
                                if d < *bd || (d == *bd && kind < *bk) {
                                    *best = Some((d, kind));
                                }
                            }
                        }
                    }
                }
            };
            // Tie priority follows JS timer creation order:
            // tickFlush(id1) < bnbUsd(id2) < heartbeat(id3) < ping(id4) <
            // pending_fallback/quote_retry/reconnect/rpc_timeout (created later).
            let mut rpc_due: Option<(u64, f64)> = None;
            for (id, p) in self.rpc_pending.iter() {
                if p.timeout_at <= now {
                    match rpc_due {
                        None => rpc_due = Some((*id, p.timeout_at)),
                        Some((_, d)) if p.timeout_at < d => rpc_due = Some((*id, p.timeout_at)),
                        _ => {}
                    }
                }
            }
            if let Some((id, d)) = rpc_due {
                consider(Some(d), 7, &mut best);
                let _ = id;
            }
            consider(self.reconnect_due, 6, &mut best);
            consider(self.pending_fallback_due, 5, &mut best);
            consider(self.quote_backfill_retry_due.map(|(d, _)| d), 4, &mut best);
            consider(self.ping_due, 3, &mut best);
            consider(self.heartbeat_due, 2, &mut best);
            consider(self.bnb_usd_due, 1, &mut best);
            consider(self.tick_flush_due, 0, &mut best);
            let (_due, kind) = match best {
                Some(x) => x,
                None => break,
            };
            match kind {
                7 => {
                    if let Some((id, _)) = rpc_due {
                        if let Some(entry) = self.rpc_pending.shift_remove(&id) {
                            self.stats.wss_rpc_errors += 1;
                            let msg = format!("wss_rpc_timeout: {}", entry.method);
                            if self.wss_bridge_active.contains_key(&id) {
                                self.handle_bridge_rpc_result(
                                    id,
                                    Err(msg),
                                    resolver.as_deref_mut(),
                                );
                            } else {
                                self.rpc_results.insert(id, Err(msg));
                            }
                        }
                    } else {
                        break;
                    }
                }
                6 => {
                    self.trace_fire_timeout("reconnect", now);
                    self.reconnect_due = None;
                    let ws_url = match &self.cfg.ws_url {
                        Some(u) => u.clone(),
                        None => {
                            self.log_warn("缺少 ankr WSS 端点，无法重连");
                            continue;
                        }
                    };
                    self.connect(&ws_url);
                }
                5 => {
                    self.trace_fire_timeout("pending_fallback", now);
                    self.pending_fallback_due = None;
                    self.maybe_fallback_pending_blocks();
                    if !self.pending_logs.is_empty() && self.ws_present && self.ws_state == WS_OPEN
                    {
                        self.schedule_pending_fallback();
                    }
                }
                4 => {
                    self.trace_fire_timeout("quote_retry", now);
                    if let Some((_, arg)) = self.quote_backfill_retry_due.take() {
                        self.schedule_quote_backfill(arg, resolver.as_deref_mut());
                    }
                }
                3 => {
                    self.trace_fire_interval("ping", now);
                    if self.ws_present && self.ws_state == WS_OPEN {
                        self.ws.ping();
                    }
                    let interval = self.cfg.ping_interval_ms;
                    let next = if interval > 0.0 {
                        Some(now + interval)
                    } else {
                        None
                    };
                    self.ping_due = next;
                }
                2 => {
                    self.trace_fire_interval("heartbeat", now);
                    if !(self.ws_present && self.ws_state == WS_OPEN) {
                        self.log_warn("WebSocket 未连接，触发重连");
                        self.schedule_reconnect();
                    } else {
                        self.reconnect_delay = self.cfg.reconnect.min_delay_ms;
                    }
                    self.heartbeat_due = Some(now + HEARTBEAT_INTERVAL_MS);
                }
                0 => {
                    self.trace_fire_interval("tick_flush", now);
                    self.flush_tick_buffer();
                    let interval = self.cfg.tick_buffer.flush_interval_ms;
                    self.tick_flush_due = if interval > 0.0 {
                        Some(now + interval)
                    } else {
                        None
                    };
                }
                1 => {
                    self.trace_fire_interval("bnb_usd", now);
                    self.fetch_bnb_usd();
                    let interval = self.cfg.bnb_usd_refresh_ms;
                    self.bnb_usd_due = if interval > 0.0 {
                        Some(now + interval)
                    } else {
                        None
                    };
                }
                _ => break,
            }
        }
    }

    // ── Stats getters ──────────────────────────────────────────────────

    pub fn get_stats(&self) -> Value {
        let now = self.now();
        let mut m = Map::new();
        let uptime = |start: Option<f64>| -> i64 {
            match start {
                Some(s) if s != 0.0 => jsnum::floor((now - s) / 1000.0) as i64,
                _ => 0,
            }
        };
        match self.platform {
            Platform::Fourmeme => {
                m.insert("startTime".into(), opt_f64_json(self.stats.start_time));
                m.insert("lastMessageAt".into(), opt_f64_json(self.stats.last_message_at));
                m.insert("headsReceived".into(), Value::from(self.stats.heads_received));
                m.insert("logsReceived".into(), Value::from(self.stats.logs_received));
                m.insert("wssRpcRequests".into(), Value::from(self.stats.wss_rpc_requests));
                m.insert("wssRpcErrors".into(), Value::from(self.stats.wss_rpc_errors));
                m.insert("createDecoded".into(), Value::from(self.stats.create_decoded));
                m.insert("purchaseDecoded".into(), Value::from(self.stats.purchase_decoded));
                m.insert("saleDecoded".into(), Value::from(self.stats.sale_decoded));
                m.insert("liquidityAdded".into(), Value::from(self.stats.liquidity_added));
                m.insert("tradeStop".into(), Value::from(self.stats.trade_stop));
                m.insert("unknownEvents".into(), Value::from(self.stats.unknown_events));
                m.insert("decodeFailed".into(), Value::from(self.stats.decode_failed));
                m.insert("duplicateTicks".into(), Value::from(self.stats.duplicate_ticks));
                m.insert("tokensAddedToPool".into(), Value::from(self.stats.tokens_added_to_pool));
                m.insert("poolUpdates".into(), Value::from(self.stats.pool_updates));
                m.insert("pendingLogsResolved".into(), Value::from(self.stats.pending_logs_resolved));
                m.insert("pendingLogsFallbackRpc".into(), Value::from(self.stats.pending_logs_fallback_rpc));
                m.insert("pendingWaitCount".into(), Value::from(self.stats.pending_wait_count));
                m.insert("pendingWaitMsSum".into(), f64_json(self.stats.pending_wait_ms_sum));
                m.insert("pendingWaitMsMax".into(), f64_json(self.stats.pending_wait_ms_max));
                m.insert("tokenQuoteAwaitCount".into(), Value::from(self.stats.token_quote_await_count));
                m.insert("tokenQuoteAwaitMsSum".into(), f64_json(self.stats.token_quote_await_ms_sum));
                m.insert("tokenQuoteAwaitMsMax".into(), f64_json(self.stats.token_quote_await_ms_max));
                m.insert("ticksBuffered".into(), Value::from(self.stats.ticks_buffered));
                m.insert("ticksWritten".into(), Value::from(self.stats.ticks_written));
                m.insert("ticksFlushFailed".into(), Value::from(self.stats.ticks_flush_failed));
                m.insert("tickBufferHighWatermarkPeak".into(), Value::from(self.stats.tick_buffer_high_watermark_peak));
                m.insert("tickBufferHighWatermarkAlerts".into(), Value::from(self.stats.tick_buffer_high_watermark_alerts));
                m.insert("bnbUsdUpdates".into(), Value::from(self.stats.bnb_usd_updates));
                m.insert("quoteTokenQueried".into(), Value::from(self.stats.quote_token_queried));
                m.insert("quoteTokenQueryFailed".into(), Value::from(self.stats.quote_token_query_failed));
                m.insert("quoteTokenQueryRetried".into(), Value::from(self.stats.quote_token_query_retried));
                m.insert("quoteTokenNotVisible".into(), Value::from(self.stats.quote_token_not_visible));
                m.insert("quoteConverted".into(), Value::from(self.stats.quote_converted));
                m.insert("quoteRateUnavailable".into(), Value::from(self.stats.quote_rate_unavailable));
                m.insert("nonBnbQuoteSkipped".into(), Value::from(self.stats.non_bnb_quote_skipped));
                m.insert("reconnects".into(), Value::from(self.stats.reconnects));
                m.insert("routerEvents".into(), Value::from(self.stats.router_events));
                m.insert("routerEventUsers".into(), Value::from(self.stats.router_event_users));
                m.insert("ringTokens".into(), Value::from(self.stats.ring_tokens));
                m.insert("ringSwept".into(), Value::from(self.stats.ring_swept));
                m.insert("ringPartialPulls".into(), Value::from(self.stats.ring_partial_pulls));
            }
            Platform::Flap => {
                m.insert("startTime".into(), opt_f64_json(self.stats.start_time));
                m.insert("lastMessageAt".into(), opt_f64_json(self.stats.last_message_at));
                m.insert("headsReceived".into(), Value::from(self.stats.heads_received));
                m.insert("logsReceived".into(), Value::from(self.stats.logs_received));
                m.insert("wssRpcRequests".into(), Value::from(self.stats.wss_rpc_requests));
                m.insert("wssRpcErrors".into(), Value::from(self.stats.wss_rpc_errors));
                m.insert("tokenCreated".into(), Value::from(self.stats.token_created));
                m.insert("tokenBought".into(), Value::from(self.stats.token_bought));
                m.insert("tokenSold".into(), Value::from(self.stats.token_sold));
                m.insert("launchedToDex".into(), Value::from(self.stats.launched_to_dex));
                m.insert("quoteSetEvents".into(), Value::from(self.stats.quote_set_events));
                m.insert("nonBnbQuoteSkipped".into(), Value::from(self.stats.non_bnb_quote_skipped));
                m.insert("quoteConverted".into(), Value::from(self.stats.quote_converted));
                m.insert("quoteRateUnavailable".into(), Value::from(self.stats.quote_rate_unavailable));
                m.insert("v2DustPairDowngraded".into(), Value::from(self.stats.v2_dust_pair_downgraded));
                m.insert("quoteSetBackfilled".into(), Value::from(self.stats.quote_set_backfilled));
                m.insert("quoteSetPersistLoaded".into(), Value::from(self.stats.quote_set_persist_loaded));
                m.insert("pendingDuringBackfill".into(), Value::from(self.stats.pending_during_backfill));
                m.insert("pendingBackfillFlushed".into(), Value::from(self.stats.pending_backfill_flushed));
                m.insert("pendingBackfillDropped".into(), Value::from(self.stats.pending_backfill_dropped));
                m.insert("sessionBypassDuringBackfill".into(), Value::from(self.stats.session_bypass_during_backfill));
                m.insert("unknownEvents".into(), Value::from(self.stats.unknown_events));
                m.insert("decodeFailed".into(), Value::from(self.stats.decode_failed));
                m.insert("duplicateTicks".into(), Value::from(self.stats.duplicate_ticks));
                m.insert("tokensAddedToPool".into(), Value::from(self.stats.tokens_added_to_pool));
                m.insert("poolUpdates".into(), Value::from(self.stats.pool_updates));
                m.insert("pendingLogsResolved".into(), Value::from(self.stats.pending_logs_resolved));
                m.insert("pendingLogsFallbackRpc".into(), Value::from(self.stats.pending_logs_fallback_rpc));
                m.insert("pendingWaitCount".into(), Value::from(self.stats.pending_wait_count));
                m.insert("pendingWaitMsSum".into(), f64_json(self.stats.pending_wait_ms_sum));
                m.insert("pendingWaitMsMax".into(), f64_json(self.stats.pending_wait_ms_max));
                m.insert("quoteConversionAwaitCount".into(), Value::from(self.stats.quote_conversion_await_count));
                m.insert("quoteConversionAwaitMsSum".into(), f64_json(self.stats.quote_conversion_await_ms_sum));
                m.insert("quoteConversionAwaitMsMax".into(), f64_json(self.stats.quote_conversion_await_ms_max));
                m.insert("ticksBuffered".into(), Value::from(self.stats.ticks_buffered));
                m.insert("ticksWritten".into(), Value::from(self.stats.ticks_written));
                m.insert("ticksFlushFailed".into(), Value::from(self.stats.ticks_flush_failed));
                m.insert("tickBufferHighWatermarkPeak".into(), Value::from(self.stats.tick_buffer_high_watermark_peak));
                m.insert("tickBufferHighWatermarkAlerts".into(), Value::from(self.stats.tick_buffer_high_watermark_alerts));
                m.insert("bnbUsdUpdates".into(), Value::from(self.stats.bnb_usd_updates));
                m.insert("reconnects".into(), Value::from(self.stats.reconnects));
                m.insert("routerEvents".into(), Value::from(self.stats.router_events));
                m.insert("routerEventUsers".into(), Value::from(self.stats.router_event_users));
                m.insert("ringTokens".into(), Value::from(self.stats.ring_tokens));
                m.insert("ringSwept".into(), Value::from(self.stats.ring_swept));
                m.insert("ringPartialPulls".into(), Value::from(self.stats.ring_partial_pulls));
            }
        }
        m.insert(
            "connected".into(),
            Value::Bool(self.ws_present && self.ws_state == WS_OPEN),
        );
        m.insert("bnbUsd".into(), f64_json(self.bnb_usd));
        m.insert("tickBufferLength".into(), Value::from(self.tick_buffer.len() as i64));
        m.insert("pendingLogs".into(), Value::from(self.pending_logs.len() as i64));
        m.insert("blockTimeCacheSize".into(), Value::from(self.block_times.len() as i64));
        m.insert("dedupeSetSize".into(), Value::from(self.processed_tick_keys.len() as i64));
        if self.platform == Platform::Flap {
            m.insert(
                "nonBnbQuoteTracked".into(),
                Value::from(self.non_bnb_quote_tokens.len() as i64),
            );
            m.insert(
                "quoteRateCacheSize".into(),
                Value::from(self.quote_rates.size() as i64),
            );
        }
        m.insert("uptimeSeconds".into(), Value::from(uptime(self.stats.start_time)));
        if self.platform == Platform::Flap {
            let mut um = Map::new();
            for (k, v) in self.unknown_topic0_counts.iter() {
                um.insert(k.clone(), Value::from(*v));
            }
            m.insert("unknownTopic0".into(), Value::Object(um));
        }
        Value::Object(m)
    }

    /// `pullTokenTicks(token, pullLimit=3000, headLimit=300)` (cheat gate memSource).
    /// Syncs ring stats (partial pulls / token count) into collector stats like JS.
    pub fn pull_token_ticks(
        &mut self,
        token: &str,
        pull_limit: usize,
        head_limit: usize,
    ) -> Option<crate::tick_ring::PullResult> {
        let res = self.ring.pull(token, pull_limit, head_limit);
        self.stats.ring_tokens = self.ring.stats.ring_tokens as i64;
        self.stats.ring_swept = self.ring.stats.ring_swept;
        self.stats.ring_partial_pulls = self.ring.stats.ring_partial_pulls;
        res
    }

    // Test/observability accessors
    pub fn token_quote_cache(&self) -> &IndexMap<String, String> {
        &self.token_quote
    }
    pub fn non_bnb_quote_map(&self) -> &IndexMap<String, String> {
        &self.non_bnb_quote_tokens
    }
    pub fn quote_set_blocks_map(&self) -> &IndexMap<String, (f64, f64)> {
        &self.quote_set_blocks
    }
    pub fn quote_rates_cache(&self) -> &QuoteRateCache {
        &self.quote_rates
    }
    pub fn pending_during_backfill_len(&self) -> usize {
        self.pending_during_backfill.len()
    }
    pub fn ws_present(&self) -> bool {
        self.ws_present
    }
    pub fn ws_state(&self) -> u8 {
        self.ws_state
    }

    pub fn set_ws_state_public(&mut self, v: u8) {
        self.ws_state = v;
    }

    pub fn ensure_pcs_contracts_public(&mut self) {
        self.rpc.ensure_pcs_providers();
    }

    pub fn schedule_quote_backfill_public(
        &mut self,
        retry_delay_ms: f64,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        self.schedule_quote_backfill(retry_delay_ms, resolver);
    }

    pub fn block_time_requests_len(&self) -> usize {
        self.block_time_requests.len()
    }

    pub fn block_times_len(&self) -> usize {
        self.block_times.len()
    }

    pub fn set_rpc_id_public(&mut self, id: u64) {
        self.rpc_id = id;
    }

    pub fn set_block_time_requests_public(&mut self, pairs: Vec<(u64, f64)>) {
        self.block_time_requests.clear();
        for (k, v) in pairs {
            self.block_time_requests.insert(k, v);
        }
    }

    pub fn set_pending_logs_public(&mut self, items: Vec<(Value, f64, f64, bool)>) {
        self.pending_logs.clear();
        for (log_entry, block_number, received_at, rpc_requested) in items {
            self.pending_logs.push_back(PendingLog {
                log_entry,
                block_number,
                received_at,
                rpc_requested,
            });
        }
    }

    pub fn set_pending_during_backfill_public(&mut self, items: Vec<(Value, f64)>) {
        self.pending_during_backfill.clear();
        for (log_entry, block_time_sec) in items {
            self.pending_during_backfill.push(PendingBackfill {
                log_entry,
                block_time_sec,
            });
        }
    }

    pub fn pending_during_backfill_len_public(&self) -> usize {
        self.pending_during_backfill.len()
    }

    pub fn processed_tick_keys_clear_public(&mut self) {
        self.processed_tick_keys.clear();
    }

    pub fn processed_tick_key_insert_public(&mut self, key: &str) {
        self.processed_tick_keys.insert(key.to_string());
    }

    pub fn processed_tick_key_has_public(&self, key: &str) -> bool {
        self.processed_tick_keys.contains(key)
    }

    pub fn processed_tick_keys_len_public(&self) -> usize {
        self.processed_tick_keys.len()
    }

    // ── Public harness/observability hooks (mirror JS private methods) ──

    /// Harness helper: namespace entry ids so multiple collectors sharing one
    /// resolver don't collide in `pending_meta`.
    pub fn set_entry_id_namespace(&mut self, ns: u64) {
        self.entry_namespace = ns;
        self.next_entry_id = ns.saturating_mul(1u64 << 32).max(1);
    }

    /// Deterministic per-collector namespace (high 32 bits of resolver entry_id).
    pub fn entry_namespace(&self) -> u64 {
        self.entry_namespace
    }

    /// Production host routing helper: dispatch resolved rows drained from a
    /// shared SenderResolver back to the owning collector by namespace/id.
    /// Returns rows that matched no collector (diagnostic; should be empty).
    pub fn route_resolved_rows_to_collectors(
        collectors: &mut [Collector],
        rows: Vec<crate::sender_resolver::ResolvedRow>,
    ) -> Vec<crate::sender_resolver::ResolvedRow> {
        let mut unmatched = Vec::new();
        for row in rows {
            let ns = row.entry_id >> 32;
            let idx = collectors.iter().position(|c| {
                c.entry_namespace == ns && c.pending_meta.contains_key(&row.entry_id)
            });
            match idx {
                Some(i) => collectors[i].apply_resolved_rows(vec![row]),
                None => unmatched.push(row),
            }
        }
        unmatched
    }

    pub fn has_pending_entry(&self, entry_id: u64) -> bool {
        self.pending_meta.contains_key(&entry_id)
    }

    pub fn pending_entry_ids(&self) -> Vec<u64> {
        let mut ids: Vec<u64> = self.pending_meta.keys().copied().collect();
        ids.sort();
        ids
    }

    pub fn set_quote_rate_stub(&mut self, stub: Option<Result<Option<f64>, String>>) {
        self.quote_rate_stub = stub;
        self.quote_rate_stub_seq = None;
        self.quote_rate_stub_throw = None;
        self.quote_rate_stub_calls.clear();
    }

    pub fn set_quote_rate_stub_sequence(
        &mut self,
        seq: Vec<Result<Option<f64>, String>>,
        throw_msg: Option<String>,
    ) {
        self.quote_rate_stub = None;
        self.quote_rate_stub_seq = Some((seq, 0));
        self.quote_rate_stub_throw = throw_msg;
        self.quote_rate_stub_calls.clear();
    }

    pub fn clear_quote_rate_stub(&mut self) {
        self.quote_rate_stub = None;
        self.quote_rate_stub_seq = None;
        self.quote_rate_stub_throw = None;
    }

    pub fn quote_rate_stub_calls_ref(&self) -> &[String] {
        &self.quote_rate_stub_calls
    }

    pub fn quote_rate_stub_active(&self) -> bool {
        self.quote_rate_stub.is_some()
            || self.quote_rate_stub_seq.is_some()
            || self.quote_rate_stub_throw.is_some()
    }

    pub fn set_bnb_usd_public(&mut self, v: f64) {
        self.bnb_usd = v;
    }

    pub fn handle_log_public(
        &mut self,
        log_entry: &Value,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> Result<(), String> {
        self.handle_log(log_entry, resolver)
    }

    pub fn handle_head_public(
        &mut self,
        head: &Value,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> Result<(), String> {
        self.handle_head(head, resolver)
    }

    pub fn fetch_quote_rate_v2_public(&mut self, quote: &str) -> Result<Option<f64>, String> {
        let platform = self.platform;
        let min_wbnb = self.cfg.quote_rate.v2_min_wbnb_reserve;
        let rpc = self.rpc.as_mut();
        let cache = &mut self.quote_decimals_cache;
        let dust = &mut self.stats.v2_dust_pair_downgraded;
        let logger = self.logger.as_ref();
        fetch_quote_rate_v2(
            platform,
            rpc,
            cache,
            quote,
            min_wbnb,
            dust,
            logger,
        )
    }

    pub fn fetch_quote_rate_v3_public(
        &mut self,
        quote: &str,
        other: &str,
    ) -> Result<Option<f64>, String> {
        let platform = self.platform;
        let rpc = self.rpc.as_mut();
        let cache = &mut self.quote_decimals_cache;
        let logger = self.logger.as_ref();
        fetch_quote_rate_v3(platform, rpc, cache, quote, other, logger)
    }

    pub fn fetch_quote_rate_multihop_public(&mut self, quote: &str) -> Option<f64> {
        let rpc = self.rpc.as_mut();
        let cache = &mut self.quote_decimals_cache;
        fetch_quote_rate_multihop(rpc, cache, quote)
    }

    pub fn stash_exempt_public(&self, is_launch: bool, data: &str) -> bool {
        self.stash_exempt_during_backfill(is_launch, data)
    }

    pub fn handle_token_create_public(&mut self, info: &Value) {
        self.handle_token_create(info);
    }

    pub fn handle_router_event_public(
        &mut self,
        log: &Value,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> Result<(), RouterDecodeError> {
        self.handle_router_event(log, resolver)
    }

    pub fn process_log_public(
        &mut self,
        log_entry: &Value,
        block_time_sec: f64,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> Result<(), String> {
        self.process_log(log_entry, block_time_sec, resolver)
    }

    pub fn emit_tick_public(
        &mut self,
        decoded: DecodedTick,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        self.emit_tick(decoded, resolver);
    }

    pub fn feed_fa_public(
        &mut self,
        decoded: &DecodedTick,
        tick_row: &mut TickRow,
        price_usd: Option<f64>,
        defer_wallet: bool,
    ) -> Option<FaResult> {
        self.feed_fa(decoded, tick_row, price_usd, defer_wallet)
    }

    pub fn feed_wallet_public(
        &mut self,
        decoded: &DecodedTick,
        tick_row: &TickRow,
        price_usd: Option<f64>,
        price_fa: Option<FaResult>,
    ) -> Option<FaResult> {
        self.feed_wallet(decoded, tick_row, price_usd, price_fa)
    }

    pub fn push_tick_row_public(&mut self, row: TickRow) {
        self.push_tick_row(row);
    }

    pub fn ring_push_public(&mut self, row: &TickRow) {
        let now = self.now();
        self.ring.push(row, now);
        self.stats.ring_tokens = self.ring.stats.ring_tokens as i64;
        self.stats.ring_swept = self.ring.stats.ring_swept;
        self.stats.ring_partial_pulls = self.ring.stats.ring_partial_pulls;
    }

    pub fn ring_seed_public(&mut self, token: &str) {
        let now = self.now();
        self.ring.seed(token, now);
        self.stats.ring_tokens = self.ring.stats.ring_tokens as i64;
    }

    pub fn ring_sweep_public(&mut self) {
        let now = self.now();
        self.ring.sweep(now);
        self.stats.ring_tokens = self.ring.stats.ring_tokens as i64;
        self.stats.ring_swept = self.ring.stats.ring_swept;
    }

    pub fn ring_clear_public(&mut self) {
        self.ring.clear();
    }

    pub fn token_quote_cache_mut(&mut self) -> &mut IndexMap<String, String> {
        &mut self.token_quote
    }

    pub fn non_bnb_quote_map_mut(&mut self) -> &mut IndexMap<String, String> {
        &mut self.non_bnb_quote_tokens
    }

    pub fn quote_set_blocks_map_mut(&mut self) -> &mut IndexMap<String, (f64, f64)> {
        &mut self.quote_set_blocks
    }

    pub fn quote_rates_cache_mut(&mut self) -> &mut QuoteRateCache {
        &mut self.quote_rates
    }

    pub fn session_created_tokens_mut(&mut self) -> &mut IndexSet<String> {
        &mut self.session_created_tokens
    }

    pub fn get_token_quote_public(&mut self, token: &str) -> Option<String> {
        self.get_token_quote(token)
    }

    pub fn get_quote_conversion_public(&mut self, quote: &str) -> Option<f64> {
        self.get_quote_conversion(quote)
    }

    pub fn refresh_quote_rate_public(&mut self, quote: &str) -> Option<f64> {
        self.refresh_quote_rate(quote)
    }

    pub fn fetch_quote_rate_from_rpc_public(
        &mut self,
        quote: &str,
    ) -> Result<Option<f64>, String> {
        self.fetch_quote_rate_from_rpc(quote)
    }

    pub fn fetch_launch_price_bnb_public(&mut self, token: &str) {
        self.fetch_launch_price_bnb(token);
    }

    pub fn apply_quote_set_public(
        &mut self,
        token: &str,
        quote_token: &str,
        block_number: f64,
        log_index: f64,
    ) -> bool {
        self.apply_quote_set(token, quote_token, block_number, log_index)
    }

    pub fn load_quote_map_from_db_public(&mut self) -> Result<Option<f64>, String> {
        self.load_quote_map_from_db()
    }

    pub fn quote_map_stream_active(&self) -> bool {
        self.quote_map_stream.is_some()
    }

    pub fn quote_map_db_loaded_public(&self) -> bool {
        self.quote_map_db_loaded
    }

    pub fn backfill_quote_sets_public(
        &mut self,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) -> Result<(), String> {
        self.backfill_quote_sets(resolver)
    }

    pub fn apply_quote_set_logs_public(
        &mut self,
        logs: &[crate::sinks::RawLog],
    ) -> Result<(), String> {
        self.apply_quote_set_logs(logs)
    }

    pub fn fetch_quote_set_logs_public(
        &mut self,
        from_block: u64,
        to_block: u64,
    ) -> Result<Vec<crate::sinks::RawLog>, String> {
        self.fetch_quote_set_logs(from_block, to_block)
    }

    pub fn flush_pending_during_backfill_public(
        &mut self,
        resolver: Option<&mut crate::sender_resolver::SenderResolver>,
    ) {
        self.flush_pending_during_backfill(resolver);
    }

    pub fn resolve_backfill_rpc_url_public(&self) -> Option<String> {
        self.resolve_backfill_rpc_url()
    }

    pub fn resolve_token_create_backfill_rpc_url_public(&self) -> String {
        self.resolve_token_create_backfill_rpc_url()
    }

    pub fn quote_backfill_state(&self) -> (bool, bool) {
        (self.quote_backfilled, self.quote_backfill_settled)
    }

    pub fn pending_during_backfill_snapshot(&self) -> Vec<(Value, f64)> {
        self.pending_during_backfill
            .iter()
            .map(|p| (p.log_entry.clone(), p.block_time_sec))
            .collect()
    }

    pub fn pending_logs_len(&self) -> usize {
        self.pending_logs.len()
    }

    pub fn pending_logs_snapshot(&self) -> Vec<Value> {
        self.pending_logs
            .iter()
            .map(|p| {
                let mut m = Map::new();
                m.insert("logEntry".to_string(), p.log_entry.clone());
                m.insert("blockNumber".to_string(), f64_json(p.block_number));
                m.insert("receivedAt".to_string(), f64_json(p.received_at));
                if p.rpc_requested {
                    m.insert("rpcRequested".to_string(), Value::Bool(true));
                }
                Value::Object(m)
            })
            .collect()
    }

    pub fn block_times_snapshot(&self) -> Value {
        let mut m = Map::new();
        for (k, v) in self.block_times.iter() {
            m.insert(k.to_string(), Value::from(*v));
        }
        Value::Object(m)
    }

    pub fn quote_rates_snapshot(&self) -> Value {
        let mut m = Map::new();
        for (q, e) in self.quote_rates.entries.iter() {
            let mut em = Map::new();
            em.insert("rate".to_string(), opt_f64_json(e.rate));
            em.insert("fetchedAtMs".to_string(), f64_json(e.fetched_at_ms));
            em.insert("negative".to_string(), Value::Bool(e.negative));
            m.insert(q.clone(), Value::Object(em));
        }
        Value::Object(m)
    }

    pub fn pending_fallback_rpc_requested(&self) -> Vec<(f64, bool)> {
        self.pending_logs
            .iter()
            .map(|p| (p.block_number, p.rpc_requested))
            .collect()
    }

    pub fn pending_rpc_ids(&self) -> Vec<u64> {
        self.rpc_pending.keys().cloned().collect()
    }

    pub fn quote_backfill_retry_due_at(&self) -> Option<f64> {
        self.quote_backfill_retry_due.map(|(d, _)| d)
    }

    pub fn token_create_backfilled_flag(&self) -> bool {
        self.token_create_backfilled
    }

    pub fn log_arrivals_len(&self) -> usize {
        self.log_arrivals.len()
    }

    pub fn block_time_at(&self, block_number: i64) -> Option<i64> {
        self.block_times.get(&block_number).copied()
    }

    pub fn processed_tick_keys_len(&self) -> usize {
        self.processed_tick_keys.len()
    }

    pub fn unknown_topic0_map(&self) -> &IndexMap<String, i64> {
        &self.unknown_topic0_counts
    }

    pub fn token_create_block_map(&self) -> &IndexMap<String, f64> {
        &self.token_create_block
    }

    pub fn set_token_create_block_public(&mut self, pairs: Vec<(String, f64)>) {
        self.token_create_block.clear();
        for (k, v) in pairs {
            self.token_create_block.insert(k, v);
        }
    }

    pub fn quote_decimals_cache_map(&self) -> &IndexMap<String, f64> {
        &self.quote_decimals_cache
    }

    pub fn non_bnb_quote_count(&self) -> usize {
        self.non_bnb_quote_tokens.len()
    }

    pub fn current_config(&self) -> &CollectorConfig {
        &self.cfg
    }

    pub fn config_mut(&mut self) -> &mut CollectorConfig {
        &mut self.cfg
    }

    pub fn reconnect_delay_public(&self) -> f64 {
        self.reconnect_delay
    }

    pub fn set_reconnect_delay_public(&mut self, v: f64) {
        self.reconnect_delay = v;
    }

    pub fn set_quote_backfilled_public(&mut self, v: bool) {
        self.quote_backfilled = v;
    }

    pub fn set_quote_backfill_settled_public(&mut self, v: bool) {
        self.quote_backfill_settled = v;
    }

    pub fn set_token_create_backfilled_public(&mut self, v: bool) {
        self.token_create_backfilled = v;
    }

    pub fn quote_backfilled_value(&self) -> bool {
        self.quote_backfilled
    }

    pub fn quote_backfill_settled_value(&self) -> bool {
        self.quote_backfill_settled
    }

    pub fn current_platform(&self) -> Platform {
        self.platform
    }

    pub fn experiment_id_value(&self) -> Option<String> {
        self.experiment_id.clone()
    }

    pub fn session_created_tokens_ref(&self) -> &IndexSet<String> {
        &self.session_created_tokens
    }

    pub fn token_ring_entries(&self) -> &IndexMap<String, crate::tick_ring::RingEntry> {
        &self.ring.entries
    }

    /// Earliest pending collector timer due time (mirrors JS scheduler view).
    pub fn next_timer_due(&self) -> Option<f64> {
        let mut best: Option<f64> = None;
        let mut consider = |d: Option<f64>| {
            if let Some(x) = d {
                best = Some(match best {
                    None => x,
                    Some(b) => b.min(x),
                });
            }
        };
        for p in self.rpc_pending.values() {
            consider(Some(p.timeout_at));
        }
        consider(self.reconnect_due);
        consider(self.pending_fallback_due);
        consider(self.quote_backfill_retry_due.map(|(d, _)| d));
        consider(self.ping_due);
        consider(self.heartbeat_due);
        consider(self.tick_flush_due);
        consider(self.bnb_usd_due);
        best
    }

    pub fn tick_buffer_snapshot(&self) -> Vec<Value> {
        self.tick_buffer.iter().map(|r| r.to_json()).collect()
    }

    pub fn pending_during_backfill_json(&self) -> Vec<Value> {
        self.pending_during_backfill
            .iter()
            .map(|p| {
                let mut m = Map::new();
                m.insert("logEntry".to_string(), p.log_entry.clone());
                m.insert("blockTimeSec".to_string(), f64_json(p.block_time_sec));
                Value::Object(m)
            })
            .collect()
    }

    pub fn quote_backfill_retry_timer_armed(&self) -> bool {
        self.quote_backfill_retry_due.is_some()
    }

    pub fn pending_fallback_timer_armed(&self) -> bool {
        self.pending_fallback_due.is_some()
    }

    pub fn ping_timer_armed(&self) -> bool {
        self.ping_due.is_some()
    }

    pub fn heartbeat_timer_armed(&self) -> bool {
        self.heartbeat_due.is_some()
    }

    pub fn tick_flush_timer_armed(&self) -> bool {
        self.tick_flush_due.is_some()
    }

    pub fn reconnect_timer_armed(&self) -> bool {
        self.reconnect_due.is_some()
    }

    pub fn bnb_usd_timer_armed(&self) -> bool {
        self.bnb_usd_due.is_some()
    }
}

fn fl_event_name_opt(topic0: Option<&str>) -> Option<&'static str> {
    topic0.and_then(fl_topic0_lookup).map(fl_event_name)
}

fn data_string(v: Option<&Value>) -> Result<String, String> {
    match v {
        None | Some(Value::Null) => Ok("0x".to_string()),
        Some(Value::String(s)) => {
            if s.is_empty() {
                Ok("0x".to_string())
            } else {
                Ok(s.clone())
            }
        }
        Some(Value::Bool(false)) => Ok("0x".to_string()),
        Some(Value::Number(n)) => {
            let x = n.as_f64().unwrap_or(f64::NAN);
            if x == 0.0 && !x.is_nan() {
                Ok("0x".to_string())
            } else {
                Err("invalid BytesLike value".to_string())
            }
        }
        Some(_) => Err("invalid BytesLike value".to_string()),
    }
}

/// Log-safe WebSocket URL mask: keeps `scheme://host[:port]` and `/ws` marker
/// only; strips userinfo, query, fragment and any non-`/ws/` path (which may
/// carry an API key or secret path).
pub(crate) fn mask_ws_url(url: &str) -> String {
    let (scheme, rest) = match url.find("://") {
        Some(p) => (&url[..p + 3], &url[p + 3..]),
        None => ("", url),
    };
    let auth_end = rest.find(|c| c == '/' || c == '?' || c == '#').unwrap_or(rest.len());
    let authority = &rest[..auth_end];
    let tail = &rest[auth_end..];
    let hostpart = authority.rsplit_once('@').map(|(_, h)| h).unwrap_or(authority);
    let path_part = tail.split(|c| c == '?' || c == '#').next().unwrap_or("");
    let masked_path = if let Some(pos) = path_part.find("/ws/") {
        let after = &path_part[pos + 4..];
        if !after.is_empty() && !after.starts_with('/') {
            let end = after.find('/').unwrap_or(after.len());
            format!("{}/ws/***{}", &path_part[..pos], &after[end..])
        } else {
            path_part.to_string()
        }
    } else if path_part.is_empty() || path_part == "/" || path_part == "/ws" {
        path_part.to_string()
    } else {
        "/***".to_string()
    };
    format!("{scheme}{hostpart}{masked_path}")
}

pub(crate) fn host_of_url(u: &str) -> String {
    let without = match u.find("://") {
        Some(p) => &u[p + 3..],
        None => u,
    };
    let authority = without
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

fn is_data_error_message(msg: &str) -> bool {
    let lower = msg.to_lowercase();
    lower.contains("out of range")
        || lower.contains("invalid input syntax")
        || lower.contains("does not exist")
        || lower.contains("bad value")
}

fn upsert_tick_batch(
    db: &mut dyn DbClient,
    batch: &[TickRow],
    stats: &mut CollectorStats,
    logger: &dyn Logger,
    tag: &str,
) -> Result<UpsertResult, DbError> {
    let _ = tag;
    if batch.is_empty() {
        return Ok(UpsertResult {
            written: 0,
            failed: 0,
        });
    }
    let rows: Vec<Value> = batch.iter().map(|r| r.to_json()).collect();
    match db.upsert("wss_price_ticks", &rows, "tx_hash,log_index", true) {
        Ok(()) => Ok(UpsertResult {
            written: batch.len(),
            failed: 0,
        }),
        Err(err) => {
            if err.code.as_deref() == Some("23505") || err.message.contains("duplicate") {
                return Ok(UpsertResult {
                    written: batch.len(),
                    failed: 0,
                });
            }
            if is_data_error_message(&err.message) {
                if batch.len() == 1 {
                    let t = &batch[0];
                    logger.warn(&format!(
                        "tick 字段非法已丢弃: token={} price_bnb={} block={} tx={} err={}",
                        t.token_address,
                        js_num_to_string(t.price_bnb),
                        js_num_to_string(t.block_number),
                        t.tx_hash,
                        err.message
                    ));
                    stats.ticks_flush_failed += 1;
                    return Ok(UpsertResult {
                        written: 0,
                        failed: 1,
                    });
                }
                let mid = batch.len() / 2;
                let r1 = upsert_tick_batch(db, &batch[..mid], stats, logger, tag)?;
                let r2 = upsert_tick_batch(db, &batch[mid..], stats, logger, tag)?;
                return Ok(UpsertResult {
                    written: r1.written + r2.written,
                    failed: r1.failed + r2.failed,
                });
            }
            Err(err)
        }
    }
}
