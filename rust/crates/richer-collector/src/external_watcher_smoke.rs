//! Read-only external-market watcher smoke diagnostics (M4 Gate 4 evidence
//! support).
//!
//! Scope (deliberately *diagnostic only*):
//! - Builds the production watcher stack (`build_production_watcher` →
//!   `AnkrWatcherClient` / `WatcherClientHandle` / `ThreadedWsTransport` +
//!   safe-curl `CurlRpc`) and connects it to a real or loopback endpoint.
//! - Performs production pool discovery (`getPair` when no pair is supplied, or
//!   direct `dexPool` validation) and subscribes **only** to the single pool's
//!   PCS V2 `Swap`/`Sync` logs (`pool:<pair>` subscription; never the global
//!   factory/router).
//! - Pumps notifications through the production `ExternalMarketWatcher`
//!   state machine and decodes logs with the production `swap_decoder`
//!   functions; keeps in-memory counters/sanitized samples only (event counts,
//!   buy/sell counts, price/amount ranges, watcher price events, decode/errors,
//!   reconnect/subscribe-ack counters).
//! - **Zero side effects**: no DB client, no `WssEventWriter`, no sender
//!   resolver, no experiment changes, no orders, no persistent product files
//!   written. (Production `CurlRpc` → `SafeCurlTransport` writes a transient
//!   0600 `curl -K` config per HTTP JSON-RPC call and removes it via RAII; the
//!   smoke tool itself writes no files.) The only network traffic is the
//!   read-only JSON-RPC HTTP calls made by the production watcher during pool
//!   discovery/anchor/quote-rate resolution and the single pool-level WSS
//!   session.
//! - Secrets: endpoints are never printed in full. Reports carry only
//!   [`RedactedEndpoint`] (`mask_ws_url` + host) and the HTTP host (no path or
//!   query); error/detail/logger strings are scrubbed with URL secret
//!   candidates ([`collect_watcher_secrets`] +
//!   [`sanitize_error_text_with_secrets`]).
//!
//! The example binary `examples/external_watcher_smoke.rs` is a thin CLI shell
//! over [`run_watcher_smoke`]; it only connects when explicitly invoked.
//! Tests cover loopback `ws://` + loopback JSON-RPC end-to-end through the
//! production stack and failure/cleanup paths (zero external network).

use std::cell::RefCell;
use std::collections::{BTreeMap, HashSet};
use std::rc::Rc;
use std::time::{Duration, Instant};

use richer_core::decimal::Decimal;
use richer_core::time::{Clock, SystemClock};
use serde_json::{json, Value};

use crate::ankr_readonly_smoke::{
    collect_url_secrets, mask_hex, redact_endpoint, sanitize_error_text_with_secrets,
    scrub_secrets, RedactedEndpoint, SmokeFailure,
};
use crate::collector::host_of_url;
use crate::config::EnvConfig;
use crate::external_market::ankr_ws_client::ClientStats;
use crate::external_market::chain_configs::classify_topic0;
use crate::external_market::external_market_watcher::{
    PriceEvent, WatcherConfig, WatcherLogger, WatcherStats, WatcherWatchArgs, WatcherWsClient,
};
use crate::external_market::prod::{
    build_production_watcher, resolve_prod_watcher_urls, WatcherClientHandle,
};
use crate::external_market::swap_decoder::{
    decode_v2_sync_data, decode_v2_swap, js_string_value, parse_block_number_value,
    parse_log_index_value, swap_from_v2, BuiltSwap, PoolInfo,
};
use crate::types::truthy;

const DEFAULT_EXPERIMENT_ID: &str = "m4-external-watcher-smoke";
const MAX_TRACKED_IDS: usize = 100_000;
const MAX_WATCHER_LOG_LINES: usize = 64;

/// Failure categories returned in [`SmokeFailure::category`] (no secrets).
pub mod failure_category {
    pub const MISSING_URL: &str = "missing_url";
    pub const INVALID_URL: &str = "invalid_url";
    pub const CONFIG_ERROR: &str = "config_error";
    pub const INVALID_ADDRESS: &str = "invalid_address";
    pub const WATCH_FAILED: &str = "watch_failed";
    pub const WS_NOT_OPENED: &str = "ws_not_opened";
    pub const SUBSCRIBE_NOT_ACKED: &str = "subscribe_not_acked";
    pub const THREAD_PANIC: &str = "thread_panic";
}

/// Smoke session tuning. Defaults: 30s sampling window, 15s connect/ack
/// timeouts, 20ms pump cadence.
#[derive(Debug, Clone)]
pub struct WatcherSmokeOptions {
    pub duration_ms: u64,
    pub poll_interval_ms: u64,
    pub connect_timeout_ms: u64,
    pub subscribe_timeout_ms: u64,
    pub max_samples: usize,
}

impl Default for WatcherSmokeOptions {
    fn default() -> Self {
        Self {
            duration_ms: 30_000,
            poll_interval_ms: 20,
            connect_timeout_ms: 15_000,
            subscribe_timeout_ms: 15_000,
            max_samples: 8,
        }
    }
}

/// Inputs for one read-only watcher smoke session. `pair` (dexPool) is
/// optional; when absent the production watcher discovers the V2 pair via
/// `factory.getPair(token, quote ?? WBNB)`.
#[derive(Clone, Debug)]
pub struct WatcherSmokeRequest {
    pub token: String,
    pub pair: Option<String>,
    pub quote: Option<String>,
    pub platform: Option<String>,
    pub config: WatcherConfig,
}

/// Pool identity captured from the production `Watch` (public chain data only).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PoolSummary {
    pub address: String,
    pub version: u32,
    pub token: String,
    pub quote: String,
    pub token0: String,
    pub token1: String,
    pub decimals0: u32,
    pub decimals1: u32,
}

impl PoolSummary {
    fn from_pool(p: &PoolInfo) -> Self {
        Self {
            address: p.address.clone(),
            version: p.version,
            token: p.token.clone(),
            quote: p.quote.clone(),
            token0: p.token0.clone(),
            token1: p.token1.clone(),
            decimals0: p.decimals0,
            decimals1: p.decimals1,
        }
    }

    fn to_json(&self) -> Value {
        json!({
            "address": self.address,
            "version": self.version,
            "token": self.token,
            "quote": self.quote,
            "token0": self.token0,
            "token1": self.token1,
            "decimals0": self.decimals0,
            "decimals1": self.decimals1,
        })
    }
}

/// Watcher state-machine counters (mirrors `WatcherStats`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WatcherCounters {
    pub watch_requests: u64,
    pub watched: u64,
    pub unwatched: u64,
    pub logs_received: u64,
    pub dropped_foreign_logs: u64,
    pub stale_logs: u64,
    pub decode_errors: u64,
    pub price_events: u64,
    pub anchor_count: u64,
    pub subscribe_failures: u64,
}

impl WatcherCounters {
    fn from_stats(s: &WatcherStats) -> Self {
        Self {
            watch_requests: s.watch_requests,
            watched: s.watched,
            unwatched: s.unwatched,
            logs_received: s.logs_received,
            dropped_foreign_logs: s.dropped_foreign_logs,
            stale_logs: s.stale_logs,
            decode_errors: s.decode_errors,
            price_events: s.price_events,
            anchor_count: s.anchor_count,
            subscribe_failures: s.subscribe_failures,
        }
    }

    fn to_json(&self) -> Value {
        json!({
            "watch_requests": self.watch_requests,
            "watched": self.watched,
            "unwatched": self.unwatched,
            "logs_received": self.logs_received,
            "dropped_foreign_logs": self.dropped_foreign_logs,
            "stale_logs": self.stale_logs,
            "decode_errors": self.decode_errors,
            "price_events": self.price_events,
            "anchor_count": self.anchor_count,
            "subscribe_failures": self.subscribe_failures,
        })
    }
}

/// `AnkrWsClient` connection counters (mirrors `ClientStats`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ClientCounters {
    pub connects: u64,
    pub reconnects: u64,
    pub notifications: u64,
    pub unknown_notifications: u64,
    pub rpc_requests: u64,
    pub rpc_errors: u64,
    pub subscribe_acks: u64,
    pub subscribe_errors: u64,
    pub ack_timeouts: u64,
    pub server_errors: u64,
    pub parse_errors: u64,
}

impl ClientCounters {
    fn from_stats(s: &ClientStats) -> Self {
        Self {
            connects: s.connects,
            reconnects: s.reconnects,
            notifications: s.notifications,
            unknown_notifications: s.unknown_notifications,
            rpc_requests: s.rpc_requests,
            rpc_errors: s.rpc_errors,
            subscribe_acks: s.subscribe_acks,
            subscribe_errors: s.subscribe_errors,
            ack_timeouts: s.ack_timeouts,
            server_errors: s.server_errors,
            parse_errors: s.parse_errors,
        }
    }

    fn to_json(&self) -> Value {
        json!({
            "connects": self.connects,
            "reconnects": self.reconnects,
            "notifications": self.notifications,
            "unknown_notifications": self.unknown_notifications,
            "rpc_requests": self.rpc_requests,
            "rpc_errors": self.rpc_errors,
            "subscribe_acks": self.subscribe_acks,
            "subscribe_errors": self.subscribe_errors,
            "ack_timeouts": self.ack_timeouts,
            "server_errors": self.server_errors,
            "parse_errors": self.parse_errors,
        })
    }
}

/// Sanitized sample of a decoded V2 swap log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SwapSample {
    pub side: String,
    pub price_quote: Option<String>,
    pub amount_token: String,
    pub amount_quote: String,
    pub tx: String,
    pub block_number: i64,
    pub log_index: i64,
}

impl SwapSample {
    fn to_json(&self) -> Value {
        json!({
            "side": self.side,
            "price_quote": self.price_quote,
            "amount_token": self.amount_token,
            "amount_quote": self.amount_quote,
            "tx": self.tx,
            "block_number": self.block_number,
            "log_index": self.log_index,
        })
    }
}

/// Raw log decode counters (production `swap_decoder`, independent of the
/// watcher's price-event path) plus sanitized samples.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RawLogCounters {
    pub logs_received: u64,
    pub foreign_logs_dropped: u64,
    pub unknown_topic_logs: u64,
    pub sync_logs: u64,
    pub swap_logs: u64,
    pub buy_swaps: u64,
    pub sell_swaps: u64,
    pub other_swaps: u64,
    pub decode_errors: u64,
    pub zero_token_swaps: u64,
    pub price_quote_min: Option<String>,
    pub price_quote_max: Option<String>,
    pub quote_amount_min: Option<String>,
    pub quote_amount_max: Option<String>,
    pub token_amount_min: Option<String>,
    pub token_amount_max: Option<String>,
    pub distinct_txs: usize,
    pub distinct_blocks: usize,
    pub block_min: Option<i64>,
    pub block_max: Option<i64>,
    pub decode_error_samples: Vec<String>,
    pub samples: Vec<SwapSample>,
}

impl RawLogCounters {
    fn to_json(&self) -> Value {
        json!({
            "logs_received": self.logs_received,
            "foreign_logs_dropped": self.foreign_logs_dropped,
            "unknown_topic_logs": self.unknown_topic_logs,
            "sync_logs": self.sync_logs,
            "swap_logs": self.swap_logs,
            "buy_swaps": self.buy_swaps,
            "sell_swaps": self.sell_swaps,
            "other_swaps": self.other_swaps,
            "decode_errors": self.decode_errors,
            "zero_token_swaps": self.zero_token_swaps,
            "price_quote_min": self.price_quote_min,
            "price_quote_max": self.price_quote_max,
            "quote_amount_min": self.quote_amount_min,
            "quote_amount_max": self.quote_amount_max,
            "token_amount_min": self.token_amount_min,
            "token_amount_max": self.token_amount_max,
            "distinct_txs": self.distinct_txs,
            "distinct_blocks": self.distinct_blocks,
            "block_min": self.block_min,
            "block_max": self.block_max,
            "decode_error_samples": self.decode_error_samples,
            "samples": self.samples.iter().map(|s| s.to_json()).collect::<Vec<_>>(),
        })
    }
}

/// Sanitized sample of a watcher-emitted price event.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PriceSample {
    pub kind: String,
    pub side: Option<String>,
    pub price_quote: Option<String>,
    pub price_bnb: String,
    pub amount_token: Option<String>,
    pub amount_quote: Option<String>,
    pub tx: String,
    pub block_number: i64,
    pub log_index: i64,
}

impl PriceSample {
    fn to_json(&self) -> Value {
        json!({
            "kind": self.kind,
            "side": self.side,
            "price_quote": self.price_quote,
            "price_bnb": self.price_bnb,
            "amount_token": self.amount_token,
            "amount_quote": self.amount_quote,
            "tx": self.tx,
            "block_number": self.block_number,
            "log_index": self.log_index,
        })
    }
}

/// Watcher `on_price` callback counters.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PriceEventCounters {
    pub total: u64,
    pub by_kind: BTreeMap<String, u64>,
    pub swap_present: u64,
    pub swap_buy: u64,
    pub swap_sell: u64,
    pub price_quote_min: Option<String>,
    pub price_quote_max: Option<String>,
    pub price_bnb_min: Option<String>,
    pub price_bnb_max: Option<String>,
    pub last_price_quote: Option<String>,
    pub last_price_bnb: Option<String>,
    pub distinct_txs: usize,
    pub distinct_blocks: usize,
    pub block_min: Option<i64>,
    pub block_max: Option<i64>,
    pub samples: Vec<PriceSample>,
}

impl Default for PriceEventCounters {
    fn default() -> Self {
        Self {
            total: 0,
            by_kind: BTreeMap::new(),
            swap_present: 0,
            swap_buy: 0,
            swap_sell: 0,
            price_quote_min: None,
            price_quote_max: None,
            price_bnb_min: None,
            price_bnb_max: None,
            last_price_quote: None,
            last_price_bnb: None,
            distinct_txs: 0,
            distinct_blocks: 0,
            block_min: None,
            block_max: None,
            samples: Vec::new(),
        }
    }
}

impl PriceEventCounters {
    fn to_json(&self) -> Value {
        json!({
            "total": self.total,
            "by_kind": self.by_kind,
            "swap_present": self.swap_present,
            "swap_buy": self.swap_buy,
            "swap_sell": self.swap_sell,
            "price_quote_min": self.price_quote_min,
            "price_quote_max": self.price_quote_max,
            "price_bnb_min": self.price_bnb_min,
            "price_bnb_max": self.price_bnb_max,
            "last_price_quote": self.last_price_quote,
            "last_price_bnb": self.last_price_bnb,
            "distinct_txs": self.distinct_txs,
            "distinct_blocks": self.distinct_blocks,
            "block_min": self.block_min,
            "block_max": self.block_max,
            "samples": self.samples.iter().map(|s| s.to_json()).collect::<Vec<_>>(),
        })
    }
}

/// Sanitized watcher logger line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapturedLogLine {
    pub level: String,
    pub module: String,
    pub message: String,
}

impl CapturedLogLine {
    fn to_json(&self) -> Value {
        json!({
            "level": self.level,
            "module": self.module,
            "message": self.message,
        })
    }
}

/// Public read-only smoke report (no full URLs/keys).
#[derive(Debug, Clone)]
pub struct ExternalWatcherSmokeReport {
    pub ok: bool,
    pub failure: Option<SmokeFailure>,
    pub token: String,
    pub pair: String,
    pub quote: String,
    pub platform: Option<String>,
    pub endpoint: Option<RedactedEndpoint>,
    pub http_host: String,
    pub discovery_mode: String,
    pub duration_requested_ms: u64,
    pub session_elapsed_ms: u64,
    pub connect_elapsed_ms: Option<u64>,
    pub subscribe_elapsed_ms: Option<u64>,
    pub opened: bool,
    pub watch_ok: bool,
    pub subscription_name: String,
    pub subscription_acked: bool,
    pub pool: Option<PoolSummary>,
    pub watcher_stats: WatcherCounters,
    pub client_stats: ClientCounters,
    pub raw_logs: RawLogCounters,
    pub price_events: PriceEventCounters,
    pub watcher_logs: Vec<CapturedLogLine>,
    pub client_errors: Vec<String>,
    pub warnings: Vec<String>,
    pub cleanup_stopped: bool,
    pub active_sockets_after_stop: usize,
}

impl ExternalWatcherSmokeReport {
    /// Build the sanitized JSON summary (schema `m4-external-watcher-smoke-v1`).
    pub fn to_json(&self) -> Value {
        json!({
            "tool": "external_watcher_smoke",
            "schema": "m4-external-watcher-smoke-v1",
            "ok": self.ok,
            "scope": "read-only external-market watcher smoke: production build_production_watcher/AnkrWatcherClient/CurlRpc, single pool-level V2 logs subscription, in-memory counters only (no DB, no orders, no experiment changes)",
            "failure": self.failure.as_ref().map(|f| json!({
                "category": f.category,
                "detail": f.detail,
            })),
            "token": self.token,
            "pair": self.pair,
            "quote": self.quote,
            "platform": self.platform,
            "endpoint": self.endpoint.as_ref().map(|e| json!({
                "masked_url": e.masked_url,
                "host": e.host,
                "tls": e.tls,
                "port": e.port,
                "http_host": self.http_host,
            })),
            "discovery_mode": self.discovery_mode,
            "duration_requested_ms": self.duration_requested_ms,
            "session_elapsed_ms": self.session_elapsed_ms,
            "connect_elapsed_ms": self.connect_elapsed_ms,
            "subscribe_elapsed_ms": self.subscribe_elapsed_ms,
            "subscription": {
                "name": self.subscription_name,
                "acked": self.subscription_acked,
                "watch_ok": self.watch_ok,
                "opened": self.opened,
                "pool": self.pool.as_ref().map(|p| p.to_json()),
            },
            "watcher_stats": self.watcher_stats.to_json(),
            "client_stats": self.client_stats.to_json(),
            "raw_logs": self.raw_logs.to_json(),
            "price_events": self.price_events.to_json(),
            "watcher_logs": self.watcher_logs.iter().map(|l| l.to_json()).collect::<Vec<_>>(),
            "client_errors": self.client_errors,
            "warnings": self.warnings,
            "cleanup": {
                "stopped": self.cleanup_stopped,
                "active_sockets_after_stop": self.active_sockets_after_stop,
            },
        })
    }

    /// Human-readable summary (sanitized).
    pub fn format_human(&self) -> String {
        let mut lines: Vec<String> = Vec::new();
        let ep = match &self.endpoint {
            Some(e) => format!(
                "endpoint={} host={} tls={} port={} http_host={}",
                e.masked_url, e.host, e.tls, e.port, self.http_host
            ),
            None => format!("endpoint=<none> http_host={}", self.http_host),
        };
        let failure = match &self.failure {
            Some(f) => format!("category={} detail={}", f.category, f.detail),
            None => "none".to_string(),
        };
        lines.push(format!("ok={} failure={}", self.ok, failure));
        lines.push(format!(
            "token={} pair={} quote={} platform={} discovery={}",
            self.token,
            self.pair,
            if self.quote.is_empty() { "<none>" } else { self.quote.as_str() },
            self.platform.as_deref().unwrap_or("?"),
            self.discovery_mode
        ));
        lines.push(ep);
        lines.push(format!(
            "session: opened={} watch_ok={} sub_acked={} server_sub={} elapsed_ms={}/{} connect_ms={} subscribe_ms={}",
            self.opened,
            self.watch_ok,
            self.subscription_acked,
            self.subscription_name,
            self.session_elapsed_ms,
            self.duration_requested_ms,
            self.connect_elapsed_ms
                .map(|v| v.to_string())
                .unwrap_or_else(|| "-".to_string()),
            self.subscribe_elapsed_ms
                .map(|v| v.to_string())
                .unwrap_or_else(|| "-".to_string()),
        ));
        let ws = &self.watcher_stats;
        lines.push(format!(
            "watcher: watch_requests={} watched={} logs_received={} dropped_foreign={} stale={} decode_errors={} price_events={} anchors={} subscribe_failures={}",
            ws.watch_requests,
            ws.watched,
            ws.logs_received,
            ws.dropped_foreign_logs,
            ws.stale_logs,
            ws.decode_errors,
            ws.price_events,
            ws.anchor_count,
            ws.subscribe_failures
        ));
        let cs = &self.client_stats;
        lines.push(format!(
            "client: connects={} reconnects={} notifications={} rpc_requests={} rpc_errors={} subscribe_acks={} subscribe_errors={} ack_timeouts={} server_errors={} parse_errors={}",
            cs.connects,
            cs.reconnects,
            cs.notifications,
            cs.rpc_requests,
            cs.rpc_errors,
            cs.subscribe_acks,
            cs.subscribe_errors,
            cs.ack_timeouts,
            cs.server_errors,
            cs.parse_errors
        ));
        let raw = &self.raw_logs;
        lines.push(format!(
            "raw logs: received={} foreign={} unknown_topic={} sync={} swap={} buy={} sell={} other={} decode_errors={} zero_token={} distinct_txs={} distinct_blocks={} blocks={:?}..{:?}",
            raw.logs_received,
            raw.foreign_logs_dropped,
            raw.unknown_topic_logs,
            raw.sync_logs,
            raw.swap_logs,
            raw.buy_swaps,
            raw.sell_swaps,
            raw.other_swaps,
            raw.decode_errors,
            raw.zero_token_swaps,
            raw.distinct_txs,
            raw.distinct_blocks,
            raw.block_min,
            raw.block_max
        ));
        lines.push(format!(
            "raw ranges: price_quote={:?}..{:?} quote_amount={:?}..{:?} token_amount={:?}..{:?}",
            raw.price_quote_min,
            raw.price_quote_max,
            raw.quote_amount_min,
            raw.quote_amount_max,
            raw.token_amount_min,
            raw.token_amount_max
        ));
        let pe = &self.price_events;
        let kinds: Vec<String> = pe
            .by_kind
            .iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect();
        lines.push(format!(
            "price events: total={} kinds=[{}] swap_present={} buy={} sell={} price_quote={:?}..{:?} price_bnb={:?}..{:?} blocks={:?}..{:?}",
            pe.total,
            kinds.join(","),
            pe.swap_present,
            pe.swap_buy,
            pe.swap_sell,
            pe.price_quote_min,
            pe.price_quote_max,
            pe.price_bnb_min,
            pe.price_bnb_max,
            pe.block_min,
            pe.block_max
        ));
        for s in &raw.samples {
            lines.push(format!(
                "raw sample: side={} price_quote={} amount_token={} amount_quote={} tx={} block={} logIndex={}",
                s.side,
                s.price_quote.as_deref().unwrap_or("-"),
                s.amount_token,
                s.amount_quote,
                s.tx,
                s.block_number,
                s.log_index
            ));
        }
        for s in &pe.samples {
            lines.push(format!(
                "price sample: kind={} side={} price_quote={} price_bnb={} tx={} block={} logIndex={}",
                s.kind,
                s.side.as_deref().unwrap_or("-"),
                s.price_quote.as_deref().unwrap_or("-"),
                s.price_bnb,
                s.tx,
                s.block_number,
                s.log_index
            ));
        }
        for e in &raw.decode_error_samples {
            lines.push(format!("decode error sample: {e}"));
        }
        for l in &self.watcher_logs {
            lines.push(format!("watcher log [{}][{}]: {}", l.level, l.module, l.message));
        }
        for e in &self.client_errors {
            lines.push(format!("client error: {e}"));
        }
        for w in &self.warnings {
            lines.push(format!("warning: {w}"));
        }
        lines.push(format!(
            "cleanup: stopped={} active_sockets_after_stop={}",
            self.cleanup_stopped, self.active_sockets_after_stop
        ));
        lines.join("\n")
    }
}

// ───────────────────────────── internal accumulators ─────────────────────────────

struct CaptureLogger {
    lines: Rc<RefCell<Vec<(String, String, String)>>>,
    limit: usize,
}

impl WatcherLogger for CaptureLogger {
    fn log(&mut self, level: &str, _experiment_id: &str, module: &str, message: &str) {
        let mut lines = self.lines.borrow_mut();
        if lines.len() < self.limit {
            lines.push((
                level.to_string(),
                module.to_string(),
                message.to_string(),
            ));
        }
    }
}

fn upd_min(slot: &mut Option<Decimal>, v: &Decimal) {
    let replace = match slot {
        None => true,
        Some(cur) => v.lt(cur),
    };
    if replace {
        *slot = Some(v.clone());
    }
}

fn upd_max(slot: &mut Option<Decimal>, v: &Decimal) {
    let replace = match slot {
        None => true,
        Some(cur) => v.gt(cur),
    };
    if replace {
        *slot = Some(v.clone());
    }
}

fn upd_i64_min(slot: &mut Option<i64>, v: i64) {
    let replace = match slot {
        None => true,
        Some(cur) => v < *cur,
    };
    if replace {
        *slot = Some(v);
    }
}

fn upd_i64_max(slot: &mut Option<i64>, v: i64) {
    let replace = match slot {
        None => true,
        Some(cur) => v > *cur,
    };
    if replace {
        *slot = Some(v);
    }
}

fn push_id(set: &mut HashSet<String>, v: &str) {
    if set.len() < MAX_TRACKED_IDS && !v.is_empty() {
        set.insert(v.to_string());
    }
}

fn push_block(set: &mut HashSet<i64>, v: i64) {
    if set.len() < MAX_TRACKED_IDS {
        set.insert(v);
    }
}

fn dec_str(v: &Option<Decimal>) -> Option<String> {
    v.as_ref().map(|d| d.to_string())
}

struct PriceAccumulator {
    total: u64,
    by_kind: BTreeMap<String, u64>,
    swap_present: u64,
    swap_buy: u64,
    swap_sell: u64,
    price_quote_min: Option<Decimal>,
    price_quote_max: Option<Decimal>,
    price_bnb_min: Option<Decimal>,
    price_bnb_max: Option<Decimal>,
    last_price_quote: Option<Decimal>,
    last_price_bnb: Option<Decimal>,
    block_min: Option<i64>,
    block_max: Option<i64>,
    tx_hashes: HashSet<String>,
    blocks: HashSet<i64>,
    samples: Vec<PriceSample>,
    max_samples: usize,
}

impl PriceAccumulator {
    fn new(max_samples: usize) -> Self {
        Self {
            total: 0,
            by_kind: BTreeMap::new(),
            swap_present: 0,
            swap_buy: 0,
            swap_sell: 0,
            price_quote_min: None,
            price_quote_max: None,
            price_bnb_min: None,
            price_bnb_max: None,
            last_price_quote: None,
            last_price_bnb: None,
            block_min: None,
            block_max: None,
            tx_hashes: HashSet::new(),
            blocks: HashSet::new(),
            samples: Vec::new(),
            max_samples,
        }
    }

    fn observe(&mut self, evt: &PriceEvent) {
        self.total += 1;
        let kind_key = evt.kind.to_string();
        let count = self.by_kind.get(&kind_key).copied().unwrap_or(0);
        self.by_kind.insert(kind_key.clone(), count + 1);
        let side = match &evt.swap {
            Some(sw) => {
                self.swap_present += 1;
                match sw.side {
                    "buy" => self.swap_buy += 1,
                    "sell" => self.swap_sell += 1,
                    _ => {}
                }
                Some(sw.side.to_string())
            }
            None => None,
        };
        upd_min(&mut self.price_quote_min, &evt.price_quote);
        upd_max(&mut self.price_quote_max, &evt.price_quote);
        upd_min(&mut self.price_bnb_min, &evt.price_bnb);
        upd_max(&mut self.price_bnb_max, &evt.price_bnb);
        self.last_price_quote = Some(evt.price_quote.clone());
        self.last_price_bnb = Some(evt.price_bnb.clone());
        upd_i64_min(&mut self.block_min, evt.block_number);
        upd_i64_max(&mut self.block_max, evt.block_number);
        push_id(&mut self.tx_hashes, &evt.tx_hash);
        push_block(&mut self.blocks, evt.block_number);
        if self.samples.len() < self.max_samples {
            let sw: Option<&BuiltSwap> = evt.swap.as_ref();
            self.samples.push(PriceSample {
                kind: kind_key,
                side,
                price_quote: Some(evt.price_quote.to_string()),
                price_bnb: evt.price_bnb.to_string(),
                amount_token: sw.map(|s| s.amount_token.to_string()),
                amount_quote: sw.map(|s| s.amount_quote.to_string()),
                tx: mask_hex(&evt.tx_hash),
                block_number: evt.block_number,
                log_index: evt.log_index,
            });
        }
    }

    fn summary(&self) -> PriceEventCounters {
        PriceEventCounters {
            total: self.total,
            by_kind: self.by_kind.clone(),
            swap_present: self.swap_present,
            swap_buy: self.swap_buy,
            swap_sell: self.swap_sell,
            price_quote_min: dec_str(&self.price_quote_min),
            price_quote_max: dec_str(&self.price_quote_max),
            price_bnb_min: dec_str(&self.price_bnb_min),
            price_bnb_max: dec_str(&self.price_bnb_max),
            last_price_quote: dec_str(&self.last_price_quote),
            last_price_bnb: dec_str(&self.last_price_bnb),
            distinct_txs: self.tx_hashes.len(),
            distinct_blocks: self.blocks.len(),
            block_min: self.block_min,
            block_max: self.block_max,
            samples: self.samples.clone(),
        }
    }
}

struct RawLogAccumulator {
    logs_received: u64,
    foreign_logs_dropped: u64,
    unknown_topic_logs: u64,
    sync_logs: u64,
    swap_logs: u64,
    buy_swaps: u64,
    sell_swaps: u64,
    other_swaps: u64,
    decode_errors: u64,
    zero_token_swaps: u64,
    price_quote_min: Option<Decimal>,
    price_quote_max: Option<Decimal>,
    quote_amount_min: Option<Decimal>,
    quote_amount_max: Option<Decimal>,
    token_amount_min: Option<Decimal>,
    token_amount_max: Option<Decimal>,
    block_min: Option<i64>,
    block_max: Option<i64>,
    tx_hashes: HashSet<String>,
    blocks: HashSet<i64>,
    decode_error_samples: Vec<String>,
    samples: Vec<SwapSample>,
    max_samples: usize,
}

impl RawLogAccumulator {
    fn new(max_samples: usize) -> Self {
        Self {
            logs_received: 0,
            foreign_logs_dropped: 0,
            unknown_topic_logs: 0,
            sync_logs: 0,
            swap_logs: 0,
            buy_swaps: 0,
            sell_swaps: 0,
            other_swaps: 0,
            decode_errors: 0,
            zero_token_swaps: 0,
            price_quote_min: None,
            price_quote_max: None,
            quote_amount_min: None,
            quote_amount_max: None,
            token_amount_min: None,
            token_amount_max: None,
            block_min: None,
            block_max: None,
            tx_hashes: HashSet::new(),
            blocks: HashSet::new(),
            decode_error_samples: Vec::new(),
            samples: Vec::new(),
            max_samples,
        }
    }

    fn record_decode_error(&mut self, msg: &str) {
        self.decode_errors += 1;
        if self.decode_error_samples.len() < self.max_samples {
            self.decode_error_samples.push(msg.to_string());
        }
    }

    /// Mirror the watcher's pair-matching + decode path on the raw log.
    fn observe(
        &mut self,
        name: &str,
        log: &Value,
        pair: &str,
        pool: &PoolInfo,
    ) {
        if !truthy(Some(log)) {
            return;
        }
        let address = match log.get("address") {
            Some(v) if truthy(Some(v)) => js_string_value(v).to_lowercase(),
            _ => return,
        };
        let name_pair = name.strip_prefix("pool:");
        if name_pair != Some(pair) || address != pair {
            self.foreign_logs_dropped += 1;
            return;
        }
        self.logs_received += 1;
        let block_number = match parse_block_number_value(log) {
            Ok(v) => v,
            Err(e) => {
                self.record_decode_error(&e);
                return;
            }
        };
        let log_index = match parse_log_index_value(log) {
            Ok(v) => v,
            Err(e) => {
                self.record_decode_error(&e);
                return;
            }
        };
        upd_i64_min(&mut self.block_min, block_number);
        upd_i64_max(&mut self.block_max, block_number);
        push_block(&mut self.blocks, block_number);
        let tx_hash = log
            .get("transactionHash")
            .map(js_string_value)
            .unwrap_or_default()
            .to_lowercase();
        let topics = log.get("topics").and_then(|v| v.as_array());
        let kind = topics
            .and_then(|a| a.first())
            .map(|first| js_string_value(first).to_lowercase())
            .and_then(|t| classify_topic0(&t));
        let kind = match kind {
            Some(k) => k,
            None => {
                self.unknown_topic_logs += 1;
                return;
            }
        };
        let data = log
            .get("data")
            .map(js_string_value)
            .unwrap_or_else(|| "undefined".to_string());
        match kind {
            "v2-sync" => match decode_v2_sync_data(&data) {
                Ok(_) => self.sync_logs += 1,
                Err(e) => self.record_decode_error(&e),
            },
            "v2-swap" => {
                let topics_vec: Vec<String> = topics
                    .map(|a| a.iter().map(js_string_value).collect())
                    .unwrap_or_default();
                let decoded = match decode_v2_swap(&topics_vec, &data) {
                    Ok(d) => d,
                    Err(e) => {
                        self.record_decode_error(&e);
                        return;
                    }
                };
                let sw = match swap_from_v2(&decoded, pool) {
                    Ok(s) => s,
                    Err(e) => {
                        self.record_decode_error(&e);
                        return;
                    }
                };
                self.swap_logs += 1;
                match sw.side {
                    "buy" => self.buy_swaps += 1,
                    "sell" => self.sell_swaps += 1,
                    _ => self.other_swaps += 1,
                }
                upd_min(&mut self.quote_amount_min, &sw.amount_quote);
                upd_max(&mut self.quote_amount_max, &sw.amount_quote);
                upd_min(&mut self.token_amount_min, &sw.amount_token);
                upd_max(&mut self.token_amount_max, &sw.amount_token);
                if let Some(p) = &sw.price_quote {
                    upd_min(&mut self.price_quote_min, p);
                    upd_max(&mut self.price_quote_max, p);
                } else {
                    self.zero_token_swaps += 1;
                }
                push_id(&mut self.tx_hashes, &tx_hash);
                if self.samples.len() < self.max_samples {
                    self.samples.push(SwapSample {
                        side: sw.side.to_string(),
                        price_quote: sw.price_quote.as_ref().map(|p| p.to_string()),
                        amount_token: sw.amount_token.to_string(),
                        amount_quote: sw.amount_quote.to_string(),
                        tx: mask_hex(&tx_hash),
                        block_number,
                        log_index,
                    });
                }
            }
            _ => {}
        }
    }

    fn summary(&self, secrets: &[String]) -> RawLogCounters {
        RawLogCounters {
            logs_received: self.logs_received,
            foreign_logs_dropped: self.foreign_logs_dropped,
            unknown_topic_logs: self.unknown_topic_logs,
            sync_logs: self.sync_logs,
            swap_logs: self.swap_logs,
            buy_swaps: self.buy_swaps,
            sell_swaps: self.sell_swaps,
            other_swaps: self.other_swaps,
            decode_errors: self.decode_errors,
            zero_token_swaps: self.zero_token_swaps,
            price_quote_min: dec_str(&self.price_quote_min),
            price_quote_max: dec_str(&self.price_quote_max),
            quote_amount_min: dec_str(&self.quote_amount_min),
            quote_amount_max: dec_str(&self.quote_amount_max),
            token_amount_min: dec_str(&self.token_amount_min),
            token_amount_max: dec_str(&self.token_amount_max),
            distinct_txs: self.tx_hashes.len(),
            distinct_blocks: self.blocks.len(),
            block_min: self.block_min,
            block_max: self.block_max,
            decode_error_samples: self
                .decode_error_samples
                .iter()
                .map(|e| sanitize_error_text_with_secrets(e, secrets))
                .collect(),
            samples: self.samples.clone(),
        }
    }
}

// ───────────────────────────── helpers ─────────────────────────────

fn push_secret(out: &mut Vec<String>, raw: &str) {
    let t = raw.trim();
    if t.chars().count() >= 8 && !out.iter().any(|x| x == t) {
        out.push(t.to_string());
    }
}

/// Collect secret candidates from env + watcher config so reports can be
/// scrubbed even when an error string echoes a bare key/path segment.
pub fn collect_watcher_secrets(cfg: &WatcherConfig, env: &EnvConfig) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for key in ["ANKR_WS_URL", "ANKR_API_KEY", "ANKR_HTTP_RPC_URL"] {
        if let Some(v) = env.get(key) {
            if key == "ANKR_API_KEY" {
                push_secret(&mut out, v);
            } else {
                for s in collect_url_secrets(v) {
                    push_secret(&mut out, &s);
                }
            }
        }
    }
    for u in [
        cfg.ws_url.as_deref(),
        cfg.endpoint.as_deref(),
        cfg.http_url.as_deref(),
    ] {
        if let Some(s) = u {
            for x in collect_url_secrets(s) {
                push_secret(&mut out, &x);
            }
        }
    }
    out
}

fn sanitize_with(msg: &str, secrets: &[String]) -> String {
    sanitize_error_text_with_secrets(msg, secrets)
}

fn classify_url_error(msg: &str) -> &'static str {
    if msg.contains("ANKR_WS_URL 环境变量必须设置") {
        failure_category::MISSING_URL
    } else if msg.contains("格式不符") {
        failure_category::INVALID_URL
    } else {
        failure_category::CONFIG_ERROR
    }
}

fn normalize_address(raw: &str) -> Result<String, String> {
    let t = raw.trim();
    if t.len() != 42 || !(t.starts_with("0x") || t.starts_with("0X")) {
        return Err(format!("地址格式非法: {t}（须为 0x + 40 位十六进制）"));
    }
    let body = &t[2..];
    if !body.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!("地址含非十六进制字符: {t}"));
    }
    Ok(t.to_lowercase())
}

fn normalize_opt_address(raw: Option<&str>, label: &str) -> Result<Option<String>, String> {
    match raw {
        None => Ok(None),
        Some(s) if s.trim().is_empty() => Ok(None),
        Some(s) => normalize_address(s)
            .map(Some)
            .map_err(|e| format!("{label}: {e}")),
    }
}

fn base_report(
    token: &str,
    pair: Option<&str>,
    quote: Option<&str>,
    platform: Option<&str>,
    opts: &WatcherSmokeOptions,
) -> ExternalWatcherSmokeReport {
    ExternalWatcherSmokeReport {
        ok: false,
        failure: None,
        token: token.to_string(),
        pair: pair.unwrap_or("").to_string(),
        quote: quote.unwrap_or("").to_string(),
        platform: platform.map(|s| s.to_string()),
        endpoint: None,
        http_host: String::new(),
        discovery_mode: if pair.is_some() {
            "provided_pair".to_string()
        } else {
            "factory_get_pair".to_string()
        },
        duration_requested_ms: opts.duration_ms,
        session_elapsed_ms: 0,
        connect_elapsed_ms: None,
        subscribe_elapsed_ms: None,
        opened: false,
        watch_ok: false,
        subscription_name: String::new(),
        subscription_acked: false,
        pool: None,
        watcher_stats: WatcherCounters::default(),
        client_stats: ClientCounters::default(),
        raw_logs: RawLogCounters::default(),
        price_events: PriceEventCounters::default(),
        watcher_logs: Vec::new(),
        client_errors: Vec::new(),
        warnings: Vec::new(),
        cleanup_stopped: false,
        active_sockets_after_stop: 0,
    }
}

fn failure_detail(
    category: &str,
    detail: String,
    secrets: &[String],
    endpoint: Option<RedactedEndpoint>,
    http_host: String,
    base: ExternalWatcherSmokeReport,
) -> ExternalWatcherSmokeReport {
    let mut r = base;
    r.failure = Some(SmokeFailure {
        category: category.to_string(),
        detail: sanitize_with(&detail, secrets),
    });
    r.endpoint = endpoint;
    r.http_host = http_host;
    r
}

struct LoopState {
    opened: bool,
    subscribed_ack: bool,
    connect_elapsed_ms: Option<u64>,
    subscribe_elapsed_ms: Option<u64>,
    client_errors: Vec<String>,
}

fn handle_is_open(handle: &WatcherClientHandle) -> bool {
    WatcherWsClient::is_open(handle)
}

fn pump_once(
    watcher: &mut crate::external_market::external_market_watcher::ExternalMarketWatcher,
    handle: &WatcherClientHandle,
    clock: &dyn Clock,
    raw: &mut RawLogAccumulator,
    pair: &str,
    pool: &PoolInfo,
    sub_name: &str,
    state: &mut LoopState,
) {
    let now = clock.now_ms();
    let notifications = handle.pump(now);
    let subscribed = handle.drain_subscribed();
    for name in subscribed {
        if name == sub_name {
            state.subscribed_ack = true;
        }
        watcher.handle_subscribed(&name);
    }
    for (name, log) in notifications {
        raw.observe(&name, &log, pair, pool);
        let _ = watcher.on_client_notification(&name, &log);
    }
    let errors = handle.drain_errors();
    for e in errors {
        if e.starts_with("socket ") && e.contains(": close code=") {
            watcher.on_client_close(Some(&e));
        } else {
            watcher.on_client_error(&e);
        }
        state.client_errors.push(e);
    }
}

/// Run one read-only external-market watcher smoke session.
///
/// Network traffic: production `CurlRpc` JSON-RPC calls for discovery/anchor
/// and a single pool-level `logs` WSS subscription. No DB/order/persistent-file
/// side effects (transient 0600 `curl -K` config is removed via RAII).
pub fn run_watcher_smoke(
    request: &WatcherSmokeRequest,
    env: &EnvConfig,
    opts: &WatcherSmokeOptions,
) -> ExternalWatcherSmokeReport {
    let secrets = collect_watcher_secrets(&request.config, env);
    let token = match normalize_address(&request.token) {
        Ok(t) => t,
        Err(e) => {
            let base = base_report(
                &request.token,
                request.pair.as_deref(),
                request.quote.as_deref(),
                request.platform.as_deref(),
                opts,
            );
            return failure_detail(
                failure_category::INVALID_ADDRESS,
                e,
                &secrets,
                None,
                String::new(),
                base,
            );
        }
    };
    let pair_req = match normalize_opt_address(request.pair.as_deref(), "pair") {
        Ok(v) => v,
        Err(e) => {
            let base = base_report(
                &token,
                request.pair.as_deref(),
                request.quote.as_deref(),
                request.platform.as_deref(),
                opts,
            );
            return failure_detail(
                failure_category::INVALID_ADDRESS,
                e,
                &secrets,
                None,
                String::new(),
                base,
            );
        }
    };
    let quote_req = match normalize_opt_address(request.quote.as_deref(), "quote") {
        Ok(v) => v,
        Err(e) => {
            let base = base_report(
                &token,
                pair_req.as_deref(),
                request.quote.as_deref(),
                request.platform.as_deref(),
                opts,
            );
            return failure_detail(
                failure_category::INVALID_ADDRESS,
                e,
                &secrets,
                None,
                String::new(),
                base,
            );
        }
    };
    let base = base_report(
        &token,
        pair_req.as_deref(),
        quote_req.as_deref(),
        request.platform.as_deref(),
        opts,
    );

    let (ws_url, http_url) = match resolve_prod_watcher_urls(&request.config, env) {
        Ok(x) => x,
        Err(e) => {
            let cat = classify_url_error(&e);
            return failure_detail(cat, e, &secrets, None, String::new(), base);
        }
    };
    let mut all_secrets = secrets.clone();
    for s in collect_url_secrets(&ws_url) {
        push_secret(&mut all_secrets, &s);
    }
    for s in collect_url_secrets(&http_url) {
        push_secret(&mut all_secrets, &s);
    }
    let endpoint = match redact_endpoint(&ws_url) {
        Ok(mut ep) => {
            ep.masked_url = scrub_secrets(&ep.masked_url, &all_secrets);
            ep
        }
        Err(e) => {
            return failure_detail(
                failure_category::INVALID_URL,
                e,
                &all_secrets,
                None,
                String::new(),
                base,
            );
        }
    };
    let http_host = host_of_url(&http_url);

    let logger_lines: Rc<RefCell<Vec<(String, String, String)>>> = Rc::new(RefCell::new(Vec::new()));
    let price_acc = Rc::new(RefCell::new(PriceAccumulator::new(opts.max_samples)));
    let logger = Box::new(CaptureLogger {
        lines: logger_lines.clone(),
        limit: MAX_WATCHER_LOG_LINES,
    });
    let on_price = {
        let acc = price_acc.clone();
        Box::new(move |evt: PriceEvent| {
            acc.borrow_mut().observe(&evt);
        })
    };
    let clock: Rc<dyn Clock> = Rc::new(SystemClock);
    let (mut watcher, handle) = match build_production_watcher(
        request.config.clone(),
        env,
        DEFAULT_EXPERIMENT_ID.to_string(),
        clock.clone(),
        logger,
        on_price,
    ) {
        Ok(x) => x,
        Err(e) => {
            return failure_detail(
                failure_category::CONFIG_ERROR,
                e,
                &all_secrets,
                Some(endpoint),
                http_host,
                base,
            );
        }
    };

    let session_start = Instant::now();
    watcher.start();
    let watch = match watcher.watch(&WatcherWatchArgs {
        token: Some(token.clone()),
        quote_token: quote_req.clone(),
        dex_pool: pair_req.clone(),
        platform: request.platform.clone(),
    }) {
        Ok(w) => w,
        Err(e) => {
            watcher.stop();
            let sockets_after = handle.inner_rc().borrow().ws.active_socket_count();
            let detail = match &e.code {
                Some(c) => format!("code={c} message={}", e.message),
                None => format!("message={}", e.message),
            };
            let mut r = failure_detail(
                failure_category::WATCH_FAILED,
                detail,
                &all_secrets,
                Some(endpoint),
                http_host,
                base,
            );
            r.session_elapsed_ms = session_start.elapsed().as_millis() as u64;
            r.watcher_stats = WatcherCounters::from_stats(&watcher.stats);
            r.client_stats = ClientCounters::from_stats(&handle.stats_snapshot());
            r.cleanup_stopped = true;
            r.active_sockets_after_stop = sockets_after;
            r.watcher_logs = logger_lines
                .borrow()
                .iter()
                .map(|(level, module, message)| CapturedLogLine {
                    level: level.clone(),
                    module: module.clone(),
                    message: sanitize_with(message, &all_secrets),
                })
                .collect();
            return r;
        }
    };

    let pair = watch.pair.clone();
    let quote = watch.quote.clone();
    let sub_name = format!("pool:{pair}");
    let pool = watcher
        .get_watch(&token)
        .map(|w| w.pool.clone())
        .unwrap_or_default();
    let mut raw_acc = RawLogAccumulator::new(opts.max_samples);
    let mut state = LoopState {
        opened: false,
        subscribed_ack: false,
        connect_elapsed_ms: None,
        subscribe_elapsed_ms: None,
        client_errors: Vec::new(),
    };
    let poll = Duration::from_millis(opts.poll_interval_ms.max(1));
    let mut failure: Option<(String, String)> = None;

    // Phase 1: wait for the WSS handshake to open.
    let open_deadline = Instant::now() + Duration::from_millis(opts.connect_timeout_ms);
    while !state.opened {
        pump_once(
            &mut watcher,
            &handle,
            &*clock,
            &mut raw_acc,
            &pair,
            &pool,
            &sub_name,
            &mut state,
        );
        if handle_is_open(&handle) {
            state.opened = true;
            state.connect_elapsed_ms = Some(session_start.elapsed().as_millis() as u64);
            break;
        }
        if Instant::now() >= open_deadline {
            failure = Some((
                failure_category::WS_NOT_OPENED.to_string(),
                format!("{}ms 内 WSS 未打开", opts.connect_timeout_ms),
            ));
            break;
        }
        std::thread::sleep(poll);
    }

    // Phase 2: wait for the pool-level subscription ack (logs also prove it).
    if failure.is_none() {
        let ack_deadline = Instant::now() + Duration::from_millis(opts.subscribe_timeout_ms);
        loop {
            pump_once(
                &mut watcher,
                &handle,
                &*clock,
                &mut raw_acc,
                &pair,
                &pool,
                &sub_name,
                &mut state,
            );
            if state.subscribed_ack || watcher.stats.logs_received > 0 {
                state.subscribed_ack = true;
                state.subscribe_elapsed_ms = Some(session_start.elapsed().as_millis() as u64);
                break;
            }
            if Instant::now() >= ack_deadline {
                failure = Some((
                    failure_category::SUBSCRIBE_NOT_ACKED.to_string(),
                    format!("{}ms 内未收到 {} 订阅确认", opts.subscribe_timeout_ms, sub_name),
                ));
                break;
            }
            std::thread::sleep(poll);
        }
    }

    // Phase 3: fixed read-only sampling window after subscribe ack.
    if failure.is_none() {
        let window_start = Instant::now();
        let window = Duration::from_millis(opts.duration_ms);
        loop {
            pump_once(
                &mut watcher,
                &handle,
                &*clock,
                &mut raw_acc,
                &pair,
                &pool,
                &sub_name,
                &mut state,
            );
            if window_start.elapsed() >= window {
                break;
            }
            std::thread::sleep(poll);
        }
    }

    watcher.stop();
    let active_sockets_after_stop = handle.inner_rc().borrow().ws.active_socket_count();
    let session_elapsed_ms = session_start.elapsed().as_millis() as u64;
    let watcher_stats = WatcherCounters::from_stats(&watcher.stats);
    let client_stats = ClientCounters::from_stats(&handle.stats_snapshot());
    let raw_summary = raw_acc.summary(&all_secrets);
    let price_summary = price_acc.borrow().summary();
    let watcher_logs: Vec<CapturedLogLine> = logger_lines
        .borrow()
        .iter()
        .map(|(level, module, message)| CapturedLogLine {
            level: level.clone(),
            module: module.clone(),
            message: sanitize_with(message, &all_secrets),
        })
        .collect();
    let client_errors: Vec<String> = state
        .client_errors
        .iter()
        .map(|e| sanitize_with(e, &all_secrets))
        .collect();

    let mut warnings: Vec<String> = Vec::new();
    if failure.is_none() {
        if watcher_stats.logs_received == 0 {
            warnings.push("no_pool_logs_in_window".to_string());
        }
        if watcher_stats.price_events == 0 {
            warnings.push("no_price_events_in_window".to_string());
        }
        if client_stats.reconnects > 0 {
            warnings.push(format!("reconnects={}", client_stats.reconnects));
        }
        if !client_errors.is_empty() {
            warnings.push(format!("client_errors={}", client_errors.len()));
        }
    }

    let failure_out = failure.map(|(category, detail)| SmokeFailure {
        category,
        detail: sanitize_with(&detail, &all_secrets),
    });
    let ok = failure_out.is_none() && state.opened && state.subscribed_ack;
    ExternalWatcherSmokeReport {
        ok,
        failure: failure_out,
        token,
        pair,
        quote,
        platform: watch.platform.clone(),
        endpoint: Some(endpoint),
        http_host,
        discovery_mode: watch.discovery_source.to_string(),
        duration_requested_ms: opts.duration_ms,
        session_elapsed_ms,
        connect_elapsed_ms: state.connect_elapsed_ms,
        subscribe_elapsed_ms: state.subscribe_elapsed_ms,
        opened: state.opened,
        watch_ok: true,
        subscription_name: sub_name,
        subscription_acked: state.subscribed_ack,
        pool: Some(PoolSummary::from_pool(&pool)),
        watcher_stats,
        client_stats,
        raw_logs: raw_summary,
        price_events: price_summary,
        watcher_logs,
        client_errors,
        warnings,
        cleanup_stopped: true,
        active_sockets_after_stop,
    }
}
