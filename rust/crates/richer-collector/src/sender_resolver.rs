//! Port of `src/collectors/sender-resolver.js` (spec §7).
//!
//! Synchronous deterministic core over injected providers/clock/logger.
//! The six-layer resolution chain, caches, block prefetch shape gate, WSS
//! breaker, retry timers and per-token watermarks mirror JS verbatim.

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::rc::Rc;

use indexmap::IndexMap;
use richer_core::jsnum;
use serde_json::{json, Map, Value};

use crate::config::{lower_addr_opt, EnvConfig, SenderResolveConfig, SR_LOG_TAG};
use crate::sinks::{Clock, Logger};
use crate::timer_trace::TimerTrace;
use crate::types::{js_num_to_string, TickRow, MAX_SAFE_INTEGER};

pub const KIND_EOA: &str = "eoa";

// ── Provider pool (dataseed RPC fallback) ──────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SrCallError {
    /// CD377 block shape degradation (must trigger endpoint failover; all
    /// endpoints degraded -> negative cache + breaker).
    Shape(String),
    Timeout(String),
    Other(String),
    /// Harness/injected transport deferred response marker (sync core suspends
    /// the item until `complete_deferred`).
    Deferred(String),
}

impl SrCallError {
    pub fn message(&self) -> &str {
        match self {
            SrCallError::Shape(m)
            | SrCallError::Timeout(m)
            | SrCallError::Other(m)
            | SrCallError::Deferred(m) => m,
        }
    }
}

pub trait SrProvider {
    fn host(&self) -> String;
    /// Raw JSON-RPC request (`send(method, params)` → result value).
    fn request(&mut self, method: &str, params: &Value) -> Result<Value, String>;
    fn destroy(&mut self) {}
}

/// WSS same-connection single-tx lookup channel (CD378).
pub trait WssRpcFn {
    /// `(method, params, timeoutMs) -> Promise<msg frame>`; Err = rejection.
    fn call(&mut self, method: &str, params: &[Value], timeout_ms: f64) -> Result<Value, String>;
}

/// Lazy provider factory (mirrors JS `_makeProvider` invocation inside
/// `_ensureProviders`): called once per resolved RPC URL on the first RPC call.
pub type SrProviderFactory = Box<dyn Fn(&str) -> Box<dyn SrProvider>>;

#[derive(Debug, Clone, PartialEq)]
pub struct SrStats {
    pub submitted: i64,
    pub eoa_fast: i64,
    pub router_map_hits: i64,
    pub router_map_late_hits: i64,
    pub router_map_retry_hits: i64,
    pub router_map_misses: i64,
    pub block_pulls: i64,
    pub block_join_rows: i64,
    pub block_not_found: i64,
    pub block_shape_degrades: i64,
    pub block_fallback_rows: i64,
    pub wss_tx_resolved: i64,
    pub wss_tx_lookups: i64,
    pub wss_tx_fallbacks: i64,
    pub wss_overflows: i64,
    pub wss_cooldowns: i64,
    pub tx_from_resolved: i64,
    pub sender_null: i64,
    pub retried: i64,
    pub backlog_overflow: i64,
    pub backlog_high_water: i64,
    pub block_lookups: i64,
    pub tx_lookups: i64,
    pub tx_from_cache_hits: i64,
    pub call_timeouts: i64,
    pub rpc_errors: i64,
    pub push_failures: i64,
}

impl Default for SrStats {
    fn default() -> Self {
        Self {
            submitted: 0,
            eoa_fast: 0,
            router_map_hits: 0,
            router_map_late_hits: 0,
            router_map_retry_hits: 0,
            router_map_misses: 0,
            block_pulls: 0,
            block_join_rows: 0,
            block_not_found: 0,
            block_shape_degrades: 0,
            block_fallback_rows: 0,
            wss_tx_resolved: 0,
            wss_tx_lookups: 0,
            wss_tx_fallbacks: 0,
            wss_overflows: 0,
            wss_cooldowns: 0,
            tx_from_resolved: 0,
            sender_null: 0,
            retried: 0,
            backlog_overflow: 0,
            backlog_high_water: 0,
            block_lookups: 0,
            tx_lookups: 0,
            tx_from_cache_hits: 0,
            call_timeouts: 0,
            rpc_errors: 0,
            push_failures: 0,
        }
    }
}

impl SrStats {
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        let mut put = |k: &str, v: i64| {
            m.insert(k.to_string(), Value::from(v));
        };
        put("submitted", self.submitted);
        put("eoaFast", self.eoa_fast);
        put("routerMapHits", self.router_map_hits);
        put("routerMapLateHits", self.router_map_late_hits);
        put("routerMapRetryHits", self.router_map_retry_hits);
        put("routerMapMisses", self.router_map_misses);
        put("blockPulls", self.block_pulls);
        put("blockJoinRows", self.block_join_rows);
        put("blockNotFound", self.block_not_found);
        put("blockShapeDegrades", self.block_shape_degrades);
        put("blockFallbackRows", self.block_fallback_rows);
        put("wssTxResolved", self.wss_tx_resolved);
        put("wssTxLookups", self.wss_tx_lookups);
        put("wssTxFallbacks", self.wss_tx_fallbacks);
        put("wssOverflows", self.wss_overflows);
        put("wssCooldowns", self.wss_cooldowns);
        put("txFromResolved", self.tx_from_resolved);
        put("senderNull", self.sender_null);
        put("retried", self.retried);
        put("backlogOverflow", self.backlog_overflow);
        put("backlogHighWater", self.backlog_high_water);
        put("blockLookups", self.block_lookups);
        put("txLookups", self.tx_lookups);
        put("txFromCacheHits", self.tx_from_cache_hits);
        put("callTimeouts", self.call_timeouts);
        put("rpcErrors", self.rpc_errors);
        put("pushFailures", self.push_failures);
        Value::Object(m)
    }
}

#[derive(Debug, Clone)]
pub struct ResolvedRow {
    pub entry_id: u64,
    pub row: TickRow,
}

#[derive(Debug, Clone)]
struct SrEntry {
    entry_id: u64,
    tick_row: TickRow,
    trader: String,
    tx_hash: String,
    retries: i64,
    resolved: bool,
}

#[derive(Debug, Clone)]
struct RetryTimer {
    due_at: f64,
    seq: u64,
    timer_id: Option<u64>,
    entry: SrEntry,
}

struct PendingTimeout {
    timer_id: Option<u64>,
    due_at: f64,
    timeout_ms: f64,
    label: String,
}

struct PendingBlock {
    deferred_key: String,
    block_key: Option<i64>,
    block_number: f64,
    waiters: Vec<SrEntry>,
    timeout: Option<PendingTimeout>,
}

struct PendingWss {
    tx_hash: String,
    deferred_key: String,
    waiters: Vec<SrEntry>,
}

struct PendingTxLookup {
    deferred_key: String,
    tx_hash: String,
    waiters: Vec<SrEntry>,
    timeout: Option<PendingTimeout>,
}

#[derive(Debug, Clone)]
struct IdleWaiter {
    id: u64,
    target: i64,
    deadline_at: f64,
    timer_id: Option<u64>,
    resolved: bool,
}

pub struct SenderResolver {
    pub cfg: SenderResolveConfig,
    pub env: EnvConfig,
    pub clock: Rc<dyn Clock>,
    pub logger: Rc<dyn Logger>,
    pub stats: SrStats,

    pub kind_cache: IndexMap<String, String>,
    pub tx_from_cache: IndexMap<String, String>,
    pub block_tx_cache: IndexMap<i64, HashMap<String, String>>,
    pub router_event_map: IndexMap<String, String>,

    pub enq_seq: IndexMap<String, i64>,
    pub done_seq: IndexMap<String, i64>,
    idle_waiters: HashMap<String, Vec<IdleWaiter>>,
    waiter_next_id: u64,
    waiter_results: HashMap<u64, bool>,

    backlog: VecDeque<SrEntry>,
    retry_timers: Vec<RetryTimer>,
    retry_seq: u64,
    pub resolved_out: VecDeque<ResolvedRow>,

    pub rr_index: usize,
    providers: Option<Vec<Box<dyn SrProvider>>>,
    provider_factory: Option<SrProviderFactory>,
    pub stopped: bool,

    warn_ts: HashMap<String, f64>,

    wss_fn: Option<Box<dyn WssRpcFn>>,
    wss_attached: bool,
    wss_error_streak: i64,
    wss_cooldown_until: f64,
    inflight: usize,
    pending_blocks: Vec<PendingBlock>,
    pending_wss: Vec<PendingWss>,
    pending_tx_lookups: Vec<PendingTxLookup>,

    shape_degrade_streak: i64,
    prefetch_paused_until: f64,
    providers_logged: bool,
    timer_trace: Option<Rc<RefCell<TimerTrace>>>,
    /// Completion queue for async `SrProvider` calls (production). When set,
    /// `poll_async_provider_results` resumes deferred resolver items on the
    /// pump thread instead of blocking the loop inside `request`.
    async_provider_results: Option<crate::rpc::AsyncSrProviderQueue>,
}

impl SenderResolver {
    pub fn new(
        cfg: SenderResolveConfig,
        env: EnvConfig,
        clock: Rc<dyn Clock>,
        logger: Rc<dyn Logger>,
        providers: Option<Vec<Box<dyn SrProvider>>>,
    ) -> Self {
        Self {
            cfg,
            env,
            clock,
            logger,
            stats: SrStats::default(),
            kind_cache: IndexMap::new(),
            tx_from_cache: IndexMap::new(),
            block_tx_cache: IndexMap::new(),
            router_event_map: IndexMap::new(),
            enq_seq: IndexMap::new(),
            done_seq: IndexMap::new(),
            idle_waiters: HashMap::new(),
            waiter_next_id: 1,
            waiter_results: HashMap::new(),
            backlog: VecDeque::new(),
            retry_timers: Vec::new(),
            retry_seq: 0,
            resolved_out: VecDeque::new(),
            rr_index: 0,
            providers,
            provider_factory: None,
            stopped: false,
            warn_ts: HashMap::new(),
            wss_fn: None,
            wss_attached: false,
            wss_error_streak: 0,
            wss_cooldown_until: 0.0,
            inflight: 0,
            pending_blocks: Vec::new(),
            pending_wss: Vec::new(),
            pending_tx_lookups: Vec::new(),
            shape_degrade_streak: 0,
            prefetch_paused_until: 0.0,
            providers_logged: false,
            timer_trace: None,
            async_provider_results: None,
        }
    }

    pub fn set_timer_trace(&mut self, trace: Rc<RefCell<TimerTrace>>) {
        self.timer_trace = Some(trace);
    }

    fn trace_schedule_timeout(&mut self, delay_ms: f64, due_at: f64) -> Option<u64> {
        match &self.timer_trace {
            Some(tr) => Some(tr.borrow_mut().schedule("timeout", delay_ms, due_at)),
            None => None,
        }
    }

    fn trace_clear_id(&mut self, id: Option<u64>) {
        if let (Some(tr), Some(id)) = (&self.timer_trace, id) {
            tr.borrow_mut().clear(id);
        }
    }

    fn trace_fire_timeout_id(&mut self, id: Option<u64>, now_ms: f64) {
        if let (Some(tr), Some(id)) = (&self.timer_trace, id) {
            tr.borrow_mut().fire_timeout(id, now_ms);
        }
    }

    fn now(&self) -> f64 {
        self.clock.now_ms()
    }

    /// Inject lazy provider factory (used by the fixture harness; production
    /// network adapter supplies providers directly or via this factory).
    pub fn set_provider_factory(&mut self, f: SrProviderFactory) {
        self.provider_factory = Some(f);
    }

    /// Whether a provider factory has already been injected (used by
    /// `CollectorRuntime::build` to auto-wire production curl providers only
    /// when the host did not supply one).
    pub fn has_provider_factory(&self) -> bool {
        self.provider_factory.is_some()
    }

    /// Attach the shared completion queue produced by
    /// `rpc::async_http_provider_factory` so the pump can resume deferred
    /// provider calls without blocking (`JS resolver async await` parity).
    pub fn enable_async_provider_results(
        &mut self,
        queue: crate::rpc::AsyncSrProviderQueue,
    ) {
        self.async_provider_results = Some(queue);
    }

    /// Drain completed background provider requests and resume their deferred
    /// resolver items. Returns the number of completions processed.
    pub fn poll_async_provider_results(&mut self) -> usize {
        let q = match &self.async_provider_results {
            Some(q) => q.clone(),
            None => return 0,
        };
        let items: Vec<(String, Result<Value, String>)> = {
            let mut g = match q.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            std::mem::take(&mut *g)
        };
        let n = items.len();
        for (key, res) in items {
            self.complete_deferred(&key, res);
        }
        n
    }

    /// Earliest pending timer due time (retry timers + idle-waiter deadlines).
    pub fn next_timer_due(&self) -> Option<f64> {
        let mut best: Option<f64> = None;
        for t in self.retry_timers.iter() {
            best = Some(match best {
                None => t.due_at,
                Some(b) => b.min(t.due_at),
            });
        }
        for list in self.idle_waiters.values() {
            for w in list.iter() {
                if !w.resolved {
                    best = Some(match best {
                        None => w.deadline_at,
                        Some(b) => b.min(w.deadline_at),
                    });
                }
            }
        }
        for p in self.pending_blocks.iter() {
            if let Some(t) = &p.timeout {
                best = Some(match best {
                    None => t.due_at,
                    Some(b) => b.min(t.due_at),
                });
            }
        }
        for p in self.pending_tx_lookups.iter() {
            if let Some(t) = &p.timeout {
                best = Some(match best {
                    None => t.due_at,
                    Some(b) => b.min(t.due_at),
                });
            }
        }
        best
    }

    pub fn kind_sync(&self, trader: &str) -> Option<String> {
        self.kind_cache.get(trader).cloned()
    }

    pub fn cache_kind_public(&mut self, addr: &str, kind: &str) {
        self.cache_kind(addr, kind);
    }

    pub fn cache_tx_from_public(&mut self, tx_hash: &str, from: &str) {
        self.cache_tx_from(tx_hash, from);
    }

    pub fn lookup_tx_from_public(&mut self, tx_hash: &str) -> Option<String> {
        self.lookup_tx_from(tx_hash)
    }

    pub fn block_tx_cache_has_public(&self, block: f64) -> bool {
        if block.is_finite() && block.fract() == 0.0 {
            self.block_tx_cache.contains_key(&(block as i64))
        } else {
            false
        }
    }

    pub fn router_event_map_enabled(&self) -> bool {
        self.cfg.router_event_map
    }

    pub fn set_router_event_user(&mut self, tx_hash: &str, user: &str) {
        if tx_hash.is_empty() || user.is_empty() {
            return;
        }
        self.router_event_map
            .insert(tx_hash.to_lowercase(), user.to_lowercase());
        let limit = self.cfg.router_event_map_limit as usize;
        if self.router_event_map.len() > limit {
            let n = self.router_event_map.len() / 2;
            let keys: Vec<String> = self.router_event_map.keys().take(n).cloned().collect();
            for k in keys {
                self.router_event_map.shift_remove(&k);
            }
        }
    }

    pub fn attach_wss(&mut self, f: Box<dyn WssRpcFn>) {
        self.wss_fn = Some(f);
        self.wss_attached = true;
        self.wss_error_streak = 0;
        self.wss_cooldown_until = 0.0;
    }

    /// Collector `open` re-attach semantics when no synchronous WSS fn adapter is
    /// available: reset error streak and breaker cooldown (same as attachWss).
    pub fn reset_wss_channel(&mut self) {
        self.wss_attached = true;
        self.wss_error_streak = 0;
        self.wss_cooldown_until = 0.0;
    }

    pub fn submit(&mut self, entry_id: u64, tick_row: TickRow, trader: &str, tx_hash: &str) {
        self.stats.submitted += 1;
        let token = tick_row.token_address.clone();
        if !token.is_empty() {
            self.bump_seq_enq(&token);
        }
        if self.kind_sync(trader).as_deref() == Some(KIND_EOA) {
            self.stats.eoa_fast += 1;
            let entry = SrEntry {
                entry_id,
                tick_row,
                trader: trader.to_string(),
                tx_hash: tx_hash.to_string(),
                retries: 0,
                resolved: false,
            };
            self.push_resolved(entry, Some(trader.to_string()));
            return;
        }
        if self.stopped {
            self.stats.sender_null += 1;
            let entry = SrEntry {
                entry_id,
                tick_row,
                trader: trader.to_string(),
                tx_hash: tx_hash.to_string(),
                retries: 0,
                resolved: false,
            };
            self.push_resolved(entry, None);
            return;
        }
        let entry = SrEntry {
            entry_id,
            tick_row,
            trader: trader.to_string(),
            tx_hash: tx_hash.to_string(),
            retries: 0,
            resolved: false,
        };
        self.enqueue(entry);
        if (self.backlog.len() as i64) > self.stats.backlog_high_water {
            self.stats.backlog_high_water = self.backlog.len() as i64;
        }
        let log_every = self.cfg.log_every;
        if log_every > 0.0 && (self.stats.submitted as f64) % log_every == 0.0 {
            let msg = format!("进度: {}", stats_json_string(&self.stats));
            self.log_info(&msg);
        }
        self.pump();
    }

    fn enqueue(&mut self, entry: SrEntry) {
        let limit = self.cfg.backlog_limit;
        if (self.backlog.len() as f64) >= limit {
            let oldest = self.backlog.pop_front();
            self.stats.backlog_overflow += 1;
            self.log_warn(&format!(
                "暂存队列溢出（上限 {}），最老 1 行 sender=NULL 强制落库（累计 {}）",
                js_num_to_string(limit),
                self.stats.backlog_overflow
            ));
            if let Some(o) = oldest {
                self.push_resolved(o, None);
            }
        }
        self.backlog.push_back(entry);
    }

    fn pump(&mut self) {
        if self.cfg.concurrency <= 0.0 {
            return;
        }
        loop {
            if self.stopped {
                break;
            }
            if (self.inflight as f64) >= self.cfg.concurrency {
                break;
            }
            let item = match self.backlog.pop_front() {
                Some(i) => i,
                None => break,
            };
            self.inflight += 1;
            let suspended = self.process_item(item);
            if !suspended && self.inflight > 0 {
                self.inflight -= 1;
            }
        }
    }

    fn complete_resumed(&mut self, suspended: bool) {
        if !suspended && self.inflight > 0 {
            self.inflight -= 1;
        }
        self.pump();
    }

    fn process_item(&mut self, item: SrEntry) -> bool {
        // Layer 1: router event map (raw txHash lookup — OQ Q4 case quirk preserved)
        if let Some(user) = self.router_event_map.get(&item.tx_hash).cloned() {
            self.stats.router_map_hits += 1;
            self.push_resolved(item, Some(user));
            return false;
        }
        self.stats.router_map_misses += 1;

        // Layer 2: txFrom cache (raw txHash)
        if let Some(cached) = self.tx_from_cache.get(&item.tx_hash).cloned() {
            self.stats.tx_from_cache_hits += 1;
            self.push_resolved(item, Some(cached));
            return false;
        }
        self.process_from_layer3(item)
    }

    fn process_from_layer3(&mut self, item: SrEntry) -> bool {
        let now = self.now();
        if self.wss_fn.is_some() && now >= self.wss_cooldown_until {
            let limit_f = self.cfg.wss_inflight_limit;
            let limit = if limit_f < 0.0 { 0usize } else { limit_f as usize };
            if self.pending_wss.len() >= limit {
                self.stats.wss_overflows += 1;
                self.stats.wss_tx_fallbacks += 1;
            } else {
                if let Some(pos) = self
                    .pending_wss
                    .iter()
                    .position(|p| p.tx_hash == item.tx_hash)
                {
                    self.pending_wss[pos].waiters.push(item);
                    return true;
                }
                self.stats.wss_tx_lookups += 1;
                match self.wss_lookup_tx_result(&item.tx_hash) {
                    WssLookupRes::From(Some(from)) => {
                        self.stats.wss_tx_resolved += 1;
                        self.push_resolved(item, Some(from));
                        return false;
                    }
                    WssLookupRes::From(None) => {
                        self.stats.wss_tx_fallbacks += 1;
                        if let Some(late) = self.router_event_map.get(&item.tx_hash).cloned() {
                            self.stats.router_map_late_hits += 1;
                            self.push_resolved(item, Some(late));
                            return false;
                        }
                    }
                    WssLookupRes::Failed(err) => {
                        self.on_wss_error(&err);
                        self.stats.wss_tx_fallbacks += 1;
                        if let Some(late) = self.router_event_map.get(&item.tx_hash).cloned() {
                            self.stats.router_map_late_hits += 1;
                            self.push_resolved(item, Some(late));
                            return false;
                        }
                    }
                    WssLookupRes::Deferred(key) => {
                        let tx_hash = item.tx_hash.clone();
                        self.pending_wss.push(PendingWss {
                            tx_hash,
                            deferred_key: key,
                            waiters: vec![item],
                        });
                        return true;
                    }
                }
            }
        }
        self.process_from_layer4(item)
    }

    fn process_after_block_null(&mut self, item: SrEntry) -> bool {
        // CD377 复查点①：块路径未定值（lag/空块/负缓存/熔断/形状退化）
        if let Some(late) = self.router_event_map.get(&item.tx_hash).cloned() {
            self.stats.router_map_late_hits += 1;
            self.push_resolved(item, Some(late));
            return false;
        }
        self.stats.block_fallback_rows += 1;
        self.process_from_layer5(item)
    }

    fn process_from_layer4(&mut self, item: SrEntry) -> bool {
        let block_number = item.tick_row.block_number;
        if !block_number.is_nan() {
            let block_key = if block_number.is_finite()
                && block_number.fract() == 0.0
                && block_number.abs() <= MAX_SAFE_INTEGER
                && block_number >= 0.0
            {
                Some(block_number as i64)
            } else {
                None
            };
            if let Some(k) = block_key {
                if let Some(pos) = self
                    .pending_blocks
                    .iter()
                    .position(|p| p.block_key == Some(k))
                {
                    self.pending_blocks[pos].waiters.push(item);
                    return true;
                }
            }
            let now = self.now();
            if now < self.prefetch_paused_until {
                return self.process_after_block_null(item);
            }
            if let Some(k) = block_key {
                if let Some(map) = self.block_tx_cache.get(&k) {
                    let from = map.get(&item.tx_hash).cloned().filter(|s| !s.is_empty());
                    if let Some(f) = &from {
                        self.cache_tx_from(&item.tx_hash, f);
                        self.cache_kind(f, KIND_EOA);
                        self.stats.block_join_rows += 1;
                        self.push_resolved(item, Some(f.clone()));
                        return false;
                    }
                    return self.process_after_block_null(item);
                }
            }
            self.stats.block_pulls += 1;
            match self.start_block_pull(block_number) {
                BlockPullStart::Deferred(key) => {
                    if let Some(k) = block_key {
                        self.block_tx_cache.insert(k, HashMap::new());
                        self.evict_block_cache();
                    }
                    let label = format!("getBlock({})", js_num_to_string(block_number));
                    let timeout = self.make_call_timeout(&label);
                    self.pending_blocks.push(PendingBlock {
                        deferred_key: key,
                        block_key,
                        block_number,
                        waiters: vec![item],
                        timeout,
                    });
                    return true;
                }
                BlockPullStart::Outcome(outcome) => {
                    return self.finish_block_outcome(item, block_key, block_number, outcome);
                }
            }
        }
        self.process_from_layer5(item)
    }

    fn make_call_timeout(&mut self, label: &str) -> Option<PendingTimeout> {
        let timeout_ms = self.cfg.call_timeout_ms;
        if !(timeout_ms > 0.0) {
            return None;
        }
        let due_at = self.now() + timeout_ms;
        let timer_id = self.trace_schedule_timeout(timeout_ms, due_at);
        Some(PendingTimeout {
            timer_id,
            due_at,
            timeout_ms,
            label: label.to_string(),
        })
    }

    fn finish_block_outcome(
        &mut self,
        item: SrEntry,
        block_key: Option<i64>,
        block_number: f64,
        outcome: BlockOutcome,
    ) -> bool {
        match outcome {
            BlockOutcome::Map(map) => {
                self.shape_degrade_streak = 0;
                if let Some(k) = block_key {
                    self.block_tx_cache.insert(k, map.clone());
                    self.evict_block_cache();
                }
                let from = map.get(&item.tx_hash).cloned().filter(|s| !s.is_empty());
                if let Some(f) = &from {
                    self.cache_tx_from(&item.tx_hash, f);
                    self.cache_kind(f, KIND_EOA);
                    self.stats.block_join_rows += 1;
                    self.push_resolved(item, Some(f.clone()));
                    return false;
                }
                self.process_after_block_null(item)
            }
            BlockOutcome::Shape(msg) => {
                self.stats.block_shape_degrades += 1;
                self.shape_degrade_streak += 1;
                let streak = self.shape_degrade_streak;
                let warn_msg =
                    format!("全端点块形状退化({} 连续) 负缓存生效: {}", streak, msg);
                self.warn_throttled("blockShape", &warn_msg, 30000.0);
                if streak >= self.cfg.shape_breaker_threshold as i64 {
                    let until = self.now() + self.cfg.shape_breaker_pause_ms;
                    self.prefetch_paused_until = until;
                    let mins =
                        jsnum::number_to_string(self.cfg.shape_breaker_pause_ms / 60000.0);
                    self.log_error(&format!(
                        "块预取熔断 {}min（连续 {} 块全端点退化），期间行直落单行 fallback",
                        mins, streak
                    ));
                }
                if let Some(k) = block_key {
                    self.block_tx_cache.insert(k, HashMap::new());
                    self.evict_block_cache();
                }
                self.process_after_block_null(item)
            }
            BlockOutcome::Lag(_msg) => {
                self.stats.block_not_found += 1;
                if let Some(k) = block_key {
                    self.block_tx_cache.shift_remove(&k);
                }
                // cache p.catch eviction already handled
                self.process_after_block_null(item)
            }
            BlockOutcome::Other(msg) => {
                self.stats.rpc_errors += 1;
                let warn_msg = format!(
                    "块拉取失败走单行 fallback: block={} {}",
                    js_num_to_string(block_number),
                    msg
                );
                self.warn_throttled("blockFetchFail", &warn_msg, 30000.0);
                if let Some(k) = block_key {
                    self.block_tx_cache.shift_remove(&k);
                }
                self.process_after_block_null(item)
            }
        }
    }

    fn process_from_layer5(&mut self, item: SrEntry) -> bool {
        match self.lookup_tx_from_async(&item.tx_hash) {
            TxLookupOutcome::Found(Some(from)) => {
                self.stats.tx_from_resolved += 1;
                self.push_resolved(item, Some(from));
                false
            }
            TxLookupOutcome::Found(None) => self.finish_after_lookup_none(item),
            TxLookupOutcome::Deferred { key, timeout } => {
                let tx_hash = item.tx_hash.clone();
                self.pending_tx_lookups.push(PendingTxLookup {
                    deferred_key: key,
                    tx_hash,
                    waiters: vec![item],
                    timeout,
                });
                true
            }
        }
    }

    fn finish_after_lookup_none(&mut self, item: SrEntry) -> bool {
        // CD377 复查点②
        if let Some(retry_user) = self.router_event_map.get(&item.tx_hash).cloned() {
            self.stats.router_map_retry_hits += 1;
            self.push_resolved(item, Some(retry_user));
            return false;
        }
        // Layer 6: retry backoff or NULL
        let retry_limit = self.cfg.retry_limit;
        let now = self.now();
        if (item.retries as f64) < retry_limit && !self.stopped {
            let mut item = item;
            item.retries += 1;
            self.stats.retried += 1;
            self.retry_seq += 1;
            let delay = self.cfg.retry_delay_ms;
            let due = now + delay;
            let timer_id = self.trace_schedule_timeout(delay, due);
            self.retry_timers.push(RetryTimer {
                due_at: due,
                seq: self.retry_seq,
                timer_id,
                entry: item,
            });
            return false;
        }
        self.stats.sender_null += 1;
        self.log_warn(&format!(
            "tx 反查耗尽留 NULL: tx={} trader={}",
            item.tx_hash, item.trader
        ));
        self.push_resolved(item, None);
        false
    }

    fn wss_lookup_tx_result(&mut self, tx_hash: &str) -> WssLookupRes {
        let timeout_ms = self.cfg.wss_request_timeout_ms;
        let res = match &mut self.wss_fn {
            Some(f) => f.call(
                "eth_getTransactionByHash",
                &[Value::String(tx_hash.to_string())],
                timeout_ms,
            ),
            None => return WssLookupRes::From(None),
        };
        match res {
            Err(err) => {
                if let Some(key) = err.strip_prefix("__deferred__:") {
                    WssLookupRes::Deferred(key.to_string())
                } else {
                    WssLookupRes::Failed(err)
                }
            }
            Ok(msg) => {
                self.wss_error_streak = 0;
                let from = msg
                    .get("result")
                    .and_then(|r| r.get("from"))
                    .and_then(|f| f.as_str())
                    .map(|s| s.to_lowercase());
                match from {
                    Some(f) => {
                        if !f.is_empty() {
                            self.cache_tx_from(tx_hash, &f);
                            self.cache_kind(&f, KIND_EOA);
                        }
                        WssLookupRes::From(Some(f))
                    }
                    None => WssLookupRes::From(None),
                }
            }
        }
    }

    fn on_wss_error(&mut self, err: &str) {
        self.wss_error_streak += 1;
        let now = self.now();
        if self.wss_error_streak >= self.cfg.wss_error_breaker_threshold as i64
            && self.wss_cooldown_until < now
        {
            self.wss_cooldown_until = now + self.cfg.wss_cooldown_ms;
            self.stats.wss_cooldowns += 1;
            let mins = jsnum::number_to_string(jsnum::round(self.cfg.wss_cooldown_ms / 60000.0));
            let msg = format!(
                "SenderResolver WSS 通道连续 {} 次错误，熔断 {}min 走 dataseed：{}",
                self.wss_error_streak, mins, err
            );
            self.warn_throttled("wssCooldown", &msg, self.cfg.wss_cooldown_ms);
        }
    }

    fn evict_block_cache(&mut self) {
        let limit = self.cfg.block_cache_limit;
        let limit_usize = if limit < 0.0 { 0usize } else { limit as usize };
        while self.block_tx_cache.len() > limit_usize {
            let first = self.block_tx_cache.keys().next().cloned();
            match first {
                Some(k) => {
                    self.block_tx_cache.shift_remove(&k);
                }
                None => break,
            }
        }
    }

    fn start_block_pull(&mut self, block_number: f64) -> BlockPullStart {
        self.stats.block_lookups += 1;
        let n = block_number;
        if !n.is_finite() || n < 0.0 || n.fract() != 0.0 || n > MAX_SAFE_INTEGER {
            return BlockPullStart::Outcome(BlockOutcome::Other(format!(
                "块号非法: {}",
                js_num_to_string(n)
            )));
        }
        let hex_tag = format!("0x{:x}", n as u64);
        let label = format!("getBlock({})", js_num_to_string(n));
        let params = json!([hex_tag.clone(), true]);
        let block_res = self.rpc_call(&label, &mut |p: &mut dyn SrProvider| {
            let b = p
                .request("eth_getBlockByNumber", &params)
                .map_err(|e| match e.strip_prefix("__deferred__:") {
                    Some(k) => SrCallError::Deferred(k.to_string()),
                    None => SrCallError::Other(e),
                })?;
            if b.is_null() {
                return Ok(Value::Null);
            }
            let txns = b.get("transactions").and_then(|t| t.as_array());
            if txns.is_none() {
                return Err(SrCallError::Shape(format!(
                    "块形状退化(transactions 非数组) host={}",
                    p.host()
                )));
            }
            let txns = match txns {
                Some(a) => a,
                None => return Ok(Value::Null),
            };
            if let Some(first) = txns.first() {
                if first.is_string() {
                    return Err(SrCallError::Shape(format!(
                        "块形状退化(hash 数组,verbose 未生效) host={}",
                        p.host()
                    )));
                }
            }
            Ok(b)
        });
        let block = match block_res {
            Ok(b) => b,
            Err(SrCallError::Deferred(key)) => return BlockPullStart::Deferred(key),
            Err(SrCallError::Shape(msg)) => {
                return BlockPullStart::Outcome(BlockOutcome::Shape(msg))
            }
            Err(SrCallError::Timeout(msg)) | Err(SrCallError::Other(msg)) => {
                return BlockPullStart::Outcome(BlockOutcome::Other(msg))
            }
        };
        self.shape_degrade_streak = 0;
        if block.is_null() {
            return BlockPullStart::Outcome(BlockOutcome::Lag(format!(
                "端点暂无该块(lag): {}",
                hex_tag
            )));
        }
        let mut map: HashMap<String, String> = HashMap::new();
        if let Some(txns) = block.get("transactions").and_then(|t| t.as_array()) {
            for tx in txns {
                if let (Some(h), Some(f)) = (
                    tx.get("hash").and_then(|x| x.as_str()),
                    tx.get("from").and_then(|x| x.as_str()),
                ) {
                    map.insert(h.to_lowercase(), f.to_lowercase());
                }
            }
        }
        BlockPullStart::Outcome(BlockOutcome::Map(map))
    }

    fn parse_block_outcome(value: Result<Value, String>) -> BlockOutcome {
        match value {
            Err(msg) => BlockOutcome::Other(msg),
            Ok(v) => {
                if v.is_null() {
                    return BlockOutcome::Lag("lag".to_string());
                }
                let txns = v.get("transactions").and_then(|t| t.as_array());
                if txns.is_none() {
                    return BlockOutcome::Shape("块形状退化(transactions 非数组)".to_string());
                }
                let txns = match txns {
                    Some(a) => a,
                    None => return BlockOutcome::Map(HashMap::new()),
                };
                if let Some(first) = txns.first() {
                    if first.is_string() {
                        return BlockOutcome::Shape(
                            "块形状退化(hash 数组,verbose 未生效)".to_string(),
                        );
                    }
                }
                let mut map: HashMap<String, String> = HashMap::new();
                for tx in txns {
                    if let (Some(h), Some(f)) = (
                        tx.get("hash").and_then(|x| x.as_str()),
                        tx.get("from").and_then(|x| x.as_str()),
                    ) {
                        map.insert(h.to_lowercase(), f.to_lowercase());
                    }
                }
                BlockOutcome::Map(map)
            }
        }
    }

    /// Complete a suspended resolver item when the injected transport resolves
    /// a deferred RPC (block prefetch) or WSS single-tx lookup key.
    /// `Ok(value)` = fulfilled response; `Err(message)` = rejected/deferred error.
    pub fn complete_deferred(&mut self, key: &str, value: Result<Value, String>) {
        if self
            .pending_tx_lookups
            .iter()
            .any(|p| p.deferred_key == key)
        {
            self.complete_pending_tx_lookup(key, value);
            return;
        }
        if let Some(pos) = self
            .pending_blocks
            .iter()
            .position(|p| p.deferred_key == key)
        {
            let mut pending = self.pending_blocks.remove(pos);
            if let Some(t) = pending.timeout.take() {
                self.trace_clear_id(t.timer_id);
            }
            let outcome = Self::parse_block_outcome(value);
            if let BlockOutcome::Map(_) = &outcome {
                self.shape_degrade_streak = 0;
            }
            let waiters = std::mem::take(&mut pending.waiters);
            for waiter in waiters {
                let suspended = self.finish_block_outcome(
                    waiter,
                    pending.block_key,
                    pending.block_number,
                    outcome.clone(),
                );
                self.complete_resumed(suspended);
            }
            return;
        }
        if let Some(pos) = self
            .pending_wss
            .iter()
            .position(|p| p.deferred_key == key)
        {
            let pending = self.pending_wss.remove(pos);
            let waiters = pending.waiters;
            match value {
                Ok(msg) => {
                    self.wss_error_streak = 0;
                    let from_s = msg
                        .get("result")
                        .and_then(|r| r.get("from"))
                        .and_then(|f| f.as_str())
                        .map(|s| s.to_lowercase());
                    match from_s {
                        Some(f) => {
                            if !f.is_empty() {
                                self.cache_tx_from(&pending.tx_hash, &f);
                                self.cache_kind(&f, KIND_EOA);
                            }
                            for waiter in waiters {
                                self.stats.wss_tx_resolved += 1;
                                self.push_resolved(waiter, Some(f.clone()));
                                self.complete_resumed(false);
                            }
                        }
                        None => {
                            for waiter in waiters {
                                self.stats.wss_tx_fallbacks += 1;
                                let suspended = if let Some(late) =
                                    self.router_event_map.get(&waiter.tx_hash).cloned()
                                {
                                    self.stats.router_map_late_hits += 1;
                                    self.push_resolved(waiter, Some(late));
                                    false
                                } else {
                                    self.process_from_layer4(waiter)
                                };
                                self.complete_resumed(suspended);
                            }
                        }
                    }
                }
                Err(err) => {
                    self.on_wss_error(&err);
                    for waiter in waiters {
                        self.stats.wss_tx_fallbacks += 1;
                        let suspended =
                            if let Some(late) = self.router_event_map.get(&waiter.tx_hash).cloned() {
                                self.stats.router_map_late_hits += 1;
                                self.push_resolved(waiter, Some(late));
                                false
                            } else {
                                self.process_from_layer4(waiter)
                            };
                        self.complete_resumed(suspended);
                    }
                }
            }
            return;
        }
    }

    pub fn pending_inflight_count(&self) -> usize {
        self.inflight
    }

    fn ensure_providers(&mut self) -> Result<(), String> {
        if self.providers.is_none() {
            let urls = self.cfg.resolve_rpc_urls(&self.env)?;
            let built: Vec<Box<dyn SrProvider>> = match &self.provider_factory {
                Some(f) => urls.iter().map(|u| f(u)).collect(),
                None => Vec::new(),
            };
            // Without a factory/network adapter, zero providers means all RPC
            // calls fail over to "RPC 全端点失败" (dependency gap).
            self.providers = Some(built);
            if !self.providers_logged {
                self.providers_logged = true;
                let hosts: Vec<String> = urls
                    .iter()
                    .map(|u| host_of_url(u))
                    .collect();
                self.log_info(&format!("RPC 池就绪: {}", hosts.join(", ")));
            }
        } else if !self.providers_logged {
            self.providers_logged = true;
            let hosts: Vec<String> = match &self.providers {
                Some(ps) => ps.iter().map(|p| p.host()).collect(),
                None => Vec::new(),
            };
            self.log_info(&format!("RPC 池就绪: {}", hosts.join(", ")));
        }
        Ok(())
    }

    fn rpc_call<T>(
        &mut self,
        label: &str,
        f: &mut dyn FnMut(&mut dyn SrProvider) -> Result<T, SrCallError>,
    ) -> Result<T, SrCallError> {
        self.ensure_providers().map_err(SrCallError::Other)?;
        let t0 = self.now();
        let result: Result<T, SrCallError> = {
            let n = match &self.providers {
                Some(ps) => ps.len(),
                None => 0,
            };
            if n == 0 {
                Err(SrCallError::Other("RPC 全端点失败".to_string()))
            } else {
                let mut idx = self.rr_index % n;
                self.rr_index = self.rr_index.wrapping_add(1);
                let mut last_err: Option<SrCallError> = None;
                let mut out: Option<T> = None;
                let providers = match &mut self.providers {
                    Some(ps) => ps,
                    None => &mut Vec::new(),
                };
                for _ in 0..n {
                    match f(providers[idx].as_mut()) {
                        Ok(v) => {
                            out = Some(v);
                            last_err = None;
                            break;
                        }
                        Err(e) => {
                            if let SrCallError::Deferred(k) = e {
                                return Err(SrCallError::Deferred(k));
                            }
                            last_err = Some(e);
                        }
                    }
                    idx = (idx + 1) % n;
                }
                match out {
                    Some(v) => Ok(v),
                    None => Err(last_err.unwrap_or_else(|| {
                        SrCallError::Other("RPC 全端点失败".to_string())
                    })),
                }
            }
        };
        let timeout = self.cfg.call_timeout_ms;
        if timeout > 0.0 {
            let elapsed = self.now() - t0;
            if elapsed > timeout && result.is_ok() {
                self.stats.call_timeouts += 1;
                let msg = format!("{} 超时 {}ms", label, js_num_to_string(timeout));
                return Err(SrCallError::Timeout(msg));
            }
        }
        result
    }

    fn parse_tx_from_value(&mut self, tx_hash: &str, tx: &Value) -> Option<String> {
        let from_v = tx.get("from");
        let from_truthy = match from_v {
            Some(Value::String(s)) => !s.is_empty(),
            Some(Value::Null) | None => false,
            Some(Value::Bool(b)) => *b,
            Some(Value::Number(n)) => n.as_f64().map(|x| x != 0.0).unwrap_or(false),
            Some(_) => true,
        };
        if !from_truthy {
            return None;
        }
        match from_v {
            Some(Value::String(s)) => {
                let from = s.to_lowercase();
                self.cache_tx_from(tx_hash, &from);
                self.cache_kind(&from, KIND_EOA);
                Some(from)
            }
            Some(_) => {
                self.stats.rpc_errors += 1;
                self.log_warn(&format!(
                    "getTransactionByHash 失败: tx={} from.toLowerCase is not a function",
                    tx_hash
                ));
                None
            }
            None => None,
        }
    }

    fn lookup_tx_from_async(&mut self, tx_hash: &str) -> TxLookupOutcome {
        self.stats.tx_lookups += 1;
        let label = format!("getTransaction({})", tx_hash);
        let params = json!([tx_hash]);
        let res = self.rpc_call(&label, &mut |p: &mut dyn SrProvider| {
            p.request("eth_getTransactionByHash", &params)
                .map_err(|e| match e.strip_prefix("__deferred__:") {
                    Some(k) => SrCallError::Deferred(k.to_string()),
                    None => SrCallError::Other(e),
                })
        });
        match res {
            Err(SrCallError::Deferred(key)) => {
                let timeout = self.make_call_timeout(&label);
                TxLookupOutcome::Deferred { key, timeout }
            }
            Err(e) => {
                self.stats.rpc_errors += 1;
                self.log_warn(&format!(
                    "getTransactionByHash 失败: tx={} {}",
                    tx_hash,
                    e.message()
                ));
                TxLookupOutcome::Found(None)
            }
            Ok(tx) => TxLookupOutcome::Found(self.parse_tx_from_value(tx_hash, &tx)),
        }
    }

    fn lookup_tx_from(&mut self, tx_hash: &str) -> Option<String> {
        match self.lookup_tx_from_async(tx_hash) {
            TxLookupOutcome::Found(v) => v,
            TxLookupOutcome::Deferred { .. } => None,
        }
    }

    fn complete_pending_tx_lookup(
        &mut self,
        key: &str,
        value: Result<Value, String>,
    ) {
        let pos = match self
            .pending_tx_lookups
            .iter()
            .position(|p| p.deferred_key == key)
        {
            Some(p) => p,
            None => return,
        };
        let mut pending = self.pending_tx_lookups.remove(pos);
        if let Some(t) = pending.timeout.take() {
            self.trace_clear_id(t.timer_id);
        }
        let waiters = std::mem::take(&mut pending.waiters);
        let mut from_opt: Option<String> = None;
        match value {
            Ok(v) => {
                from_opt = self.parse_tx_from_value(&pending.tx_hash, &v);
            }
            Err(msg) => {
                self.stats.rpc_errors += 1;
                self.log_warn(&format!(
                    "getTransactionByHash 失败: tx={} {}",
                    pending.tx_hash, msg
                ));
            }
        }
        for waiter in waiters {
            let suspended = match &from_opt {
                Some(f) => {
                    self.stats.tx_from_resolved += 1;
                    self.push_resolved(waiter, Some(f.clone()));
                    false
                }
                None => self.finish_after_lookup_none(waiter),
            };
            self.complete_resumed(suspended);
        }
    }

    fn bump_seq_enq(&mut self, token: &str) {
        let limit = self.cfg.seq_cache_limit;
        bump_seq(&mut self.enq_seq, token, limit);
    }

    fn bump_seq_done(&mut self, token: &str) {
        let limit = self.cfg.seq_cache_limit;
        bump_seq(&mut self.done_seq, token, limit);
    }

    pub fn pending_for(&self, token: &str) -> i64 {
        let enq = self.enq_seq.get(token).copied().unwrap_or(0);
        let done = self.done_seq.get(token).copied().unwrap_or(0);
        enq - done
    }

    /// Immediate check for `waitTokenIdle` (done >= enq target).
    pub fn wait_token_idle_immediate(&self, token: &str) -> bool {
        let target = self.enq_seq.get(token).copied().unwrap_or(0);
        self.done_seq.get(token).copied().unwrap_or(0) >= target
    }

    /// Register an event-driven idle waiter (spec §7.7). Returns `Some(waiter_id)`
    /// when waiting is required; `None` if already idle. Result is available via
    /// [`waiter_result`] after wake / deadline pump.
    pub fn wait_token_idle_register(&mut self, token: &str, deadline_ms: f64) -> Option<u64> {
        let target = self.enq_seq.get(token).copied().unwrap_or(0);
        if self.done_seq.get(token).copied().unwrap_or(0) >= target {
            return None;
        }
        let wait_ms = if deadline_ms.is_nan() || deadline_ms < 0.0 {
            0.0
        } else {
            deadline_ms
        };
        let id = self.waiter_next_id;
        self.waiter_next_id += 1;
        let deadline_at = self.now() + wait_ms;
        let timer_id = self.trace_schedule_timeout(wait_ms, deadline_at);
        let waiter = IdleWaiter {
            id,
            target,
            deadline_at,
            timer_id,
            resolved: false,
        };
        self.idle_waiters
            .entry(token.to_string())
            .or_default()
            .push(waiter);
        // Post-registration recheck (defensive; sync path no race).
        self.notify_idle_waiters(token);
        Some(id)
    }

    pub fn waiter_result(&self, id: u64) -> Option<bool> {
        self.waiter_results.get(&id).copied()
    }

    /// `waitTokenIdle(token)` default deadline (4000ms).
    pub fn wait_token_idle_register_default(&mut self, token: &str) -> Option<u64> {
        self.wait_token_idle_register(token, 4000.0)
    }

    pub fn backlog_len(&self) -> usize {
        self.backlog.len()
    }

    pub fn idle_waiters_len(&self) -> usize {
        self.idle_waiters.values().map(|v| v.len()).sum()
    }

    pub fn resolved_out_len(&self) -> usize {
        self.resolved_out.len()
    }

    pub fn wss_fn_attached(&self) -> bool {
        self.wss_fn.is_some()
    }

    pub fn set_wss_channel(&mut self, f: Option<Box<dyn WssRpcFn>>) {
        match f {
            Some(fn_) => {
                self.wss_fn = Some(fn_);
                self.wss_attached = true;
                self.wss_error_streak = 0;
                self.wss_cooldown_until = 0.0;
            }
            None => {
                self.wss_fn = None;
            }
        }
    }

    pub fn clear_retry_timers_public(&mut self) {
        let ids: Vec<Option<u64>> = self.retry_timers.iter().map(|t| t.timer_id).collect();
        for id in ids {
            self.trace_clear_id(id);
        }
        self.retry_timers.clear();
    }

    pub fn set_shape_breaker_state(&mut self, streak: i64, paused_until: f64) {
        self.shape_degrade_streak = streak;
        self.prefetch_paused_until = paused_until;
    }

    pub fn set_wss_breaker_state(&mut self, streak: i64, cooldown_until: f64) {
        self.wss_error_streak = streak;
        self.wss_cooldown_until = cooldown_until;
    }

    fn notify_idle_waiters(&mut self, token: &str) {
        let done = self.done_seq.get(token).copied().unwrap_or(0);
        let mut resolved: Vec<u64> = Vec::new();
        let mut still: Vec<IdleWaiter> = Vec::new();
        let mut cleared_ids: Vec<Option<u64>> = Vec::new();
        if let Some(list) = self.idle_waiters.remove(token) {
            for mut w in list {
                if w.resolved {
                    continue;
                }
                if done >= w.target {
                    w.resolved = true;
                    cleared_ids.push(w.timer_id);
                    resolved.push(w.id);
                } else {
                    still.push(w);
                }
            }
        }
        for id in cleared_ids {
            self.trace_clear_id(id);
        }
        if !still.is_empty() {
            self.idle_waiters.insert(token.to_string(), still);
        }
        for id in resolved {
            self.waiter_results.insert(id, true);
        }
    }

    fn push_resolved(&mut self, mut entry: SrEntry, sender: Option<String>) {
        if entry.resolved {
            return;
        }
        entry.resolved = true;
        entry.tick_row.sender_address = sender;
        let token = entry.tick_row.token_address.clone();
        if !token.is_empty() {
            self.bump_seq_done(&token);
            if self.idle_waiters.contains_key(&token) {
                self.notify_idle_waiters(token.as_str());
            }
        }
        self.resolved_out.push_back(ResolvedRow {
            entry_id: entry.entry_id,
            row: entry.tick_row,
        });
    }

    pub fn drain_resolved(&mut self) -> Vec<ResolvedRow> {
        self.resolved_out.drain(..).collect()
    }

    /// Fire due retry timers and idle-waiter deadlines (manual clock driver).
    pub fn pump_timers(&mut self, now_ms: f64) {
        // Due retry timers + pending-block call-timeout timers, ordered by due.
        loop {
            let mut best_retry: Option<usize> = None;
            for (i, t) in self.retry_timers.iter().enumerate() {
                if t.due_at <= now_ms {
                    match best_retry {
                        None => best_retry = Some(i),
                        Some(b) => {
                            let tb = &self.retry_timers[b];
                            if t.due_at < tb.due_at || (t.due_at == tb.due_at && t.seq < tb.seq) {
                                best_retry = Some(i);
                            }
                        }
                    }
                }
            }
            let mut best_timeout: Option<(u8, usize, f64, Option<u64>)> = None;
            for (i, p) in self.pending_blocks.iter().enumerate() {
                if let Some(t) = &p.timeout {
                    if t.due_at <= now_ms {
                        match best_timeout {
                            None => best_timeout = Some((0, i, t.due_at, t.timer_id)),
                            Some((_, _, d, id)) => {
                                if t.due_at < d
                                    || (t.due_at == d && t.timer_id.unwrap_or(0) < id.unwrap_or(0))
                                {
                                    best_timeout = Some((0, i, t.due_at, t.timer_id));
                                }
                            }
                        }
                    }
                }
            }
            for (i, p) in self.pending_tx_lookups.iter().enumerate() {
                if let Some(t) = &p.timeout {
                    if t.due_at <= now_ms {
                        match best_timeout {
                            None => best_timeout = Some((1, i, t.due_at, t.timer_id)),
                            Some((_, _, d, id)) => {
                                if t.due_at < d
                                    || (t.due_at == d && t.timer_id.unwrap_or(0) < id.unwrap_or(0))
                                {
                                    best_timeout = Some((1, i, t.due_at, t.timer_id));
                                }
                            }
                        }
                    }
                }
            }
            let retry_due = best_retry.map(|i| self.retry_timers[i].due_at);
            let timeout_due = best_timeout.map(|x| x.2);
            let choose_timeout = match (retry_due, timeout_due) {
                (None, None) => break,
                (None, Some(_)) => true,
                (Some(_), None) => false,
                (Some(rd), Some(td)) => td < rd,
            };
            if choose_timeout {
                let (kind, idx, _due, _tid) = match best_timeout {
                    Some(x) => x,
                    None => break,
                };
                if kind == 1 {
                    let mut pending = self.pending_tx_lookups.remove(idx);
                    let timeout = match pending.timeout.take() {
                        Some(t) => t,
                        None => continue,
                    };
                    self.trace_fire_timeout_id(timeout.timer_id, timeout.due_at);
                    self.stats.call_timeouts += 1;
                    let msg = format!(
                        "{} 超时 {}ms",
                        timeout.label,
                        js_num_to_string(timeout.timeout_ms)
                    );
                    let waiters = std::mem::take(&mut pending.waiters);
                    self.stats.rpc_errors += waiters.len() as i64;
                    for waiter in waiters {
                        self.log_warn(&format!(
                            "getTransactionByHash 失败: tx={} {}",
                            pending.tx_hash, msg
                        ));
                        let suspended = self.finish_after_lookup_none(waiter);
                        self.complete_resumed(suspended);
                    }
                    continue;
                }
                let mut pending = self.pending_blocks.remove(idx);
                let timeout = match pending.timeout.take() {
                    Some(t) => t,
                    None => continue,
                };
                self.trace_fire_timeout_id(timeout.timer_id, timeout.due_at);
                self.stats.call_timeouts += 1;
                let msg = format!(
                    "{} 超时 {}ms",
                    timeout.label,
                    js_num_to_string(timeout.timeout_ms)
                );
                let waiters = std::mem::take(&mut pending.waiters);
                for waiter in waiters {
                    let suspended = self.finish_block_outcome(
                        waiter,
                        pending.block_key,
                        pending.block_number,
                        BlockOutcome::Other(msg.clone()),
                    );
                    self.complete_resumed(suspended);
                }
                continue;
            }
            let idx = match best_retry {
                Some(i) => i,
                None => break,
            };
            let timer = self.retry_timers.remove(idx);
            self.trace_fire_timeout_id(timer.timer_id, now_ms);
            if self.stopped {
                self.stats.sender_null += 1;
                self.push_resolved(timer.entry, None);
            } else {
                self.backlog.push_front(timer.entry);
                self.pump();
            }
        }
        // Idle waiter deadlines -> false
        let tokens: Vec<String> = self.idle_waiters.keys().cloned().collect();
        for tok in tokens {
            let mut expired_ids: Vec<u64> = Vec::new();
            let mut fired_timers: Vec<(Option<u64>, f64)> = Vec::new();
            if let Some(list) = self.idle_waiters.get_mut(&tok) {
                for w in list.iter_mut() {
                    if !w.resolved && w.deadline_at <= now_ms {
                        w.resolved = true;
                        fired_timers.push((w.timer_id, w.deadline_at));
                        w.timer_id = None;
                        expired_ids.push(w.id);
                    }
                }
                list.retain(|w| !w.resolved);
            }
            for (tid, at) in fired_timers {
                self.trace_fire_timeout_id(tid, at);
            }
            if let Some(list) = self.idle_waiters.get(&tok) {
                if list.is_empty() {
                    self.idle_waiters.remove(&tok);
                }
            }
            for id in expired_ids {
                self.waiter_results.insert(id, false);
            }
        }
    }

    pub fn stop(&mut self) {
        if self.stopped {
            return;
        }
        self.stopped = true;
        // Resolve all idle waiters false.
        let waiter_lists: Vec<Vec<IdleWaiter>> = self.idle_waiters.drain().map(|(_, v)| v).collect();
        for list in waiter_lists {
            for w in list {
                self.trace_clear_id(w.timer_id);
                if !w.resolved {
                    self.waiter_results.insert(w.id, false);
                }
            }
        }
        self.wss_fn = None;
        let timers: Vec<RetryTimer> = self.retry_timers.drain(..).collect();
        for t in timers {
            self.trace_clear_id(t.timer_id);
            self.stats.sender_null += 1;
            self.push_resolved(t.entry, None);
        }
        while let Some(item) = self.backlog.pop_front() {
            self.stats.sender_null += 1;
            self.push_resolved(item, None);
        }
        if let Some(ps) = &mut self.providers {
            for p in ps.iter_mut() {
                p.destroy();
            }
            self.providers = None;
        }
        let msg = format!("已停止: {}", stats_json_string(&self.stats));
        self.log_info(&msg);
    }

    fn cache_kind(&mut self, addr: &str, kind: &str) {
        self.kind_cache.insert(addr.to_string(), kind.to_string());
        let limit = self.cfg.kind_cache_limit as usize;
        if self.kind_cache.len() > limit {
            let n = self.kind_cache.len() / 2;
            let keys: Vec<String> = self.kind_cache.keys().take(n).cloned().collect();
            for k in keys {
                self.kind_cache.shift_remove(&k);
            }
        }
    }

    fn cache_tx_from(&mut self, tx_hash: &str, from: &str) {
        self.tx_from_cache
            .insert(tx_hash.to_string(), from.to_string());
        let limit = self.cfg.tx_from_cache_limit as usize;
        if self.tx_from_cache.len() > limit {
            let n = self.tx_from_cache.len() / 2;
            let keys: Vec<String> = self.tx_from_cache.keys().take(n).cloned().collect();
            for k in keys {
                self.tx_from_cache.shift_remove(&k);
            }
        }
    }

    fn warn_throttled(&mut self, key: &str, msg: &str, ms: f64) {
        let now = self.now();
        let last = self.warn_ts.get(key).copied().unwrap_or(0.0);
        if now - last < ms {
            return;
        }
        self.warn_ts.insert(key.to_string(), now);
        self.log_warn(msg);
    }

    fn log_info(&self, msg: &str) {
        let _ = SR_LOG_TAG;
        self.logger.info(msg);
    }
    fn log_warn(&self, msg: &str) {
        self.logger.warn(msg);
    }
    fn log_error(&self, msg: &str) {
        self.logger.error(msg);
    }

    pub fn get_stats(&self) -> Value {
        let mut m = match self.stats.to_json() {
            Value::Object(m) => m,
            _ => Map::new(),
        };
        m.insert("backlog".to_string(), Value::from(self.backlog.len() as i64));
        m.insert(
            "kindCacheSize".to_string(),
            Value::from(self.kind_cache.len() as i64),
        );
        m.insert(
            "txFromCacheSize".to_string(),
            Value::from(self.tx_from_cache.len() as i64),
        );
        m.insert(
            "blockCacheSize".to_string(),
            Value::from(self.block_tx_cache.len() as i64),
        );
        m.insert(
            "routerEventMapSize".to_string(),
            Value::from(self.router_event_map.len() as i64),
        );
        Value::Object(m)
    }

    /// Test/observability helper: number of pending retry timers.
    pub fn pending_retry_timers(&self) -> usize {
        self.retry_timers.len()
    }

    /// Test helper: current wss error streak/cooldown.
    pub fn wss_state(&self) -> (i64, f64) {
        (self.wss_error_streak, self.wss_cooldown_until)
    }

    pub fn shape_degrade_streak(&self) -> i64 {
        self.shape_degrade_streak
    }

    pub fn prefetch_paused_until(&self) -> f64 {
        self.prefetch_paused_until
    }

    pub fn tick_waiter_id_placeholder(&self) -> u64 {
        self.waiter_next_id
    }
}

#[derive(Clone)]
enum BlockOutcome {
    Map(HashMap<String, String>),
    Shape(String),
    Lag(String),
    Other(String),
}

enum BlockPullStart {
    Deferred(String),
    Outcome(BlockOutcome),
}

enum WssLookupRes {
    From(Option<String>),
    Failed(String),
    Deferred(String),
}

enum TxLookupOutcome {
    Found(Option<String>),
    Deferred {
        key: String,
        timeout: Option<PendingTimeout>,
    },
}

fn bump_seq(map: &mut IndexMap<String, i64>, token: &str, limit: f64) {
    let cur = map.get(token).copied().unwrap_or(0);
    map.insert(token.to_string(), cur + 1);
    let lim = if limit < 0.0 { 0usize } else { limit as usize };
    if map.len() > lim {
        let n = map.len() / 2;
        let keys: Vec<String> = map.keys().take(n).cloned().collect();
        for k in keys {
            map.shift_remove(&k);
        }
    }
}

fn host_of_url(u: &str) -> String {
    let without_scheme = match u.find("://") {
        Some(p) => &u[p + 3..],
        None => u,
    };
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

fn stats_json_string(stats: &SrStats) -> String {
    serde_json::to_string(&stats.to_json()).unwrap_or_else(|_| "{}".to_string())
}

// ── resolveAnkrHttpUrlFromEnv re-export used by tests ──────────────────

pub fn resolve_ankr_http_url_from_env(env: &EnvConfig) -> Option<String> {
    crate::config::resolve_ankr_http_from_env(env)
}

pub fn default_rpc_urls() -> Vec<String> {
    crate::config::DEFAULT_RPC_URLS
        .iter()
        .map(|s| s.to_string())
        .collect()
}

pub fn lower_addr(a: Option<&str>) -> String {
    lower_addr_opt(a)
}
