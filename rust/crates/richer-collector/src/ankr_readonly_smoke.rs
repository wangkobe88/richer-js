//! Read-only ANKR WSS smoke diagnostics (M4 Gate 4 evidence support).
//!
//! Scope (deliberately *diagnostic only*):
//! - Connects to the production ANKR WSS endpoint (`config.ws_url`, i.e.
//!   `ANKR_WS_URL` / `ANKR_API_KEY` from env or an explicit config override)
//!   through the production [`ThreadedWsTransport`] (`wss://` via system
//!   `openssl s_client` with strict verification).
//! - Sends the exact production subscriptions for the selected platform
//!   (`newHeads` + `logs` with the production address set and `topic0`
//!   whitelist from [`build_subscribe_requests`]); no unrelated global topics.
//! - Decodes received logs with the production event decoders and keeps
//!   in-memory counters only: per-event counts, field validity, decode
//!   failures, unknown topics, latency summaries and sanitized samples.
//! - **Zero side effects**: no DB client, no `WssEventWriter`, no sender
//!   resolver, no JSON-RPC calls (not even `eth_getBlockByNumber`), no files
//!   written. The only network traffic is the single read-only WSS session.
//! - Secrets: the full URL (which may embed the API key) is never logged or
//!   returned; endpoints are reported only via [`RedactedEndpoint`]. Error /
//!   detail strings are scrubbed with the URL's path/query secret candidates
//!   ([`collect_url_secrets`] + [`sanitize_error_text_with_secrets`]) so even
//!   a bare secret echoed by a peer or stderr never reaches a library report.
//!
//! The example binary `examples/ankr_readonly_smoke.rs` is a thin CLI shell
//! over [`run_smoke_platform`]; it only connects when explicitly invoked with
//! a configured endpoint. Tests cover the pure message processor and loopback
//! `ws://` / TLS `wss://` servers (no external network).

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::collector::{host_of_url, mask_ws_url};
use crate::config::{CollectorConfig, Platform};
use crate::event_decode::{
    decode_fl_launch, decode_fl_quote_set, decode_fl_trade, decode_fm_liq, decode_fm_trade,
    decode_fm_trade_stop, parse_fl_token_created_fields, parse_fm_token_create_fields,
};
use crate::sinks::{WsEvent, WsTransport};
use crate::topic0::{
    fl_event_name, fl_topic0_lookup, fl_whitelist_topics, fm_event_name, fm_topic0_lookup,
    fm_whitelist_topics,
};
use crate::types::parse_int_hex;
use crate::ws_protocol::DEFAULT_MAX_MESSAGE_BYTES;
use crate::ws_transport::{
    check_openssl_available_for, parse_ws_url, ThreadedWsTransport, WsTransportConfig,
};

const BLOCK_TIME_CACHE_SIZE: usize = 600;
const PENDING_LATENCY_LIMIT: usize = 5_000;
const LATENCY_SAMPLE_LIMIT: usize = 200_000;
const ERROR_SAMPLE_LIMIT: usize = 8;
const OPEN_GRACE_MS: u64 = 2_000;

/// Failure categories returned in [`SmokeFailure::category`] (no secrets).
pub mod failure_category {
    pub const MISSING_URL: &str = "missing_url";
    pub const INVALID_URL: &str = "invalid_url";
    pub const CONFIG_ERROR: &str = "config_error";
    pub const OPENSSL_PREFLIGHT: &str = "openssl_preflight";
    pub const CONNECT_TIMEOUT: &str = "connect_timeout";
    pub const DNS_ERROR: &str = "dns_error";
    pub const TCP_CONNECT_ERROR: &str = "tcp_connect_error";
    pub const HANDSHAKE_ERROR: &str = "handshake_error";
    pub const TRANSPORT_ERROR: &str = "transport_error";
    pub const CONNECTION_CLOSED_EARLY: &str = "connection_closed_early";
    pub const CONNECTION_CLOSED_DURING_HANDSHAKE: &str = "connection_closed_during_handshake";
    pub const SUBSCRIBE_NOT_ACKED: &str = "subscribe_not_acked";
}

/// Smoke session tuning. Production defaults (30s window, 15s connect timeout).
#[derive(Debug, Clone)]
pub struct SmokeOptions {
    pub duration_ms: u64,
    pub connect_timeout_ms: u64,
    /// `None` -> use the per-platform collector config `pingIntervalMs`.
    pub ping_interval_ms: Option<u64>,
    pub openssl_program: String,
    pub openssl_ca_file: Option<String>,
    pub max_message_bytes: usize,
    pub max_samples: usize,
}

impl Default for SmokeOptions {
    fn default() -> Self {
        Self {
            duration_ms: 30_000,
            connect_timeout_ms: 15_000,
            ping_interval_ms: None,
            openssl_program: "openssl".to_string(),
            openssl_ca_file: None,
            max_message_bytes: DEFAULT_MAX_MESSAGE_BYTES,
            max_samples: 8,
        }
    }
}

/// Redacted endpoint summary. Never contains the full path/API key.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RedactedEndpoint {
    pub masked_url: String,
    pub host: String,
    pub tls: bool,
    pub port: u16,
}

/// Redact a `ws://` / `wss://` URL for logs/reports. Error text never echoes
/// the URL bytes (`parse_ws_url` is sanitized).
pub fn redact_endpoint(url: &str) -> Result<RedactedEndpoint, String> {
    let parts = parse_ws_url(url)?;
    Ok(RedactedEndpoint {
        masked_url: mask_ws_url(url),
        host: host_of_url(url),
        tls: parts.tls,
        port: parts.port,
    })
}

/// Mask a hex identifier for sanitized samples: keeps 8 leading + 4 trailing
/// characters, short values are fully masked.
pub fn mask_hex(v: &str) -> String {
    let chars: Vec<char> = v.chars().collect();
    if chars.len() <= 12 {
        return "***".to_string();
    }
    let head: String = chars.iter().take(8).collect();
    let tail: String = chars.iter().skip(chars.len() - 4).collect();
    format!("{head}…{tail}")
}

fn push_secret_candidate(out: &mut Vec<String>, raw: &str) {
    let t = raw.trim();
    if t.chars().count() >= 8 && !out.iter().any(|x| x == t) {
        out.push(t.to_string());
    }
}

/// Extract bare secret candidates from a `ws://` / `wss://` URL (or any
/// URL-like string): every path segment, query parameter value and fragment
/// of at least 8 characters. This lets the library scrub secrets that appear
/// *without* the URL itself (e.g. the ANKR `/ws/<key>` token echoed alone in
/// an error message or openssl stderr). The full URL is handled separately by
/// the URL-shaped-token replacement in [`sanitize_error_text_with_secrets`].
pub fn collect_url_secrets(url: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return out;
    }
    let rest = match trimmed.find("://") {
        Some(p) => &trimmed[p + 3..],
        None => trimmed,
    };
    let auth_end = rest
        .find(|c| c == '/' || c == '?' || c == '#')
        .unwrap_or(rest.len());
    let tail = &rest[auth_end..];
    let path_end = tail.find(|c| c == '?' || c == '#').unwrap_or(tail.len());
    for seg in tail[..path_end].split('/') {
        push_secret_candidate(&mut out, seg);
    }
    let after_path = &tail[path_end..];
    let (query_and_frag, fragment) = match after_path.find('#') {
        Some(p) => (&after_path[..p], &after_path[p + 1..]),
        None => (after_path, ""),
    };
    let query = query_and_frag.strip_prefix('?').unwrap_or("");
    for pair in query.split('&').filter(|p| !p.is_empty()) {
        let value = match pair.split_once('=') {
            Some((_k, v)) => v,
            None => pair,
        };
        push_secret_candidate(&mut out, value);
    }
    push_secret_candidate(&mut out, fragment);
    out
}

/// Replace known secret candidates anywhere in `text` with `***` (longest
/// first so a shorter candidate cannot split a longer one).
pub fn scrub_secrets(text: &str, secrets: &[String]) -> String {
    let mut ordered: Vec<&String> = secrets.iter().filter(|s| !s.is_empty()).collect();
    ordered.sort_by(|a, b| b.chars().count().cmp(&a.chars().count()));
    let mut out = text.to_string();
    for s in ordered {
        if out.contains(s.as_str()) {
            out = out.replace(s.as_str(), "***");
        }
    }
    out
}

/// Context-aware error/detail sanitizer: strips control characters, replaces
/// any whitespace token that looks like a URL (contains `://`) with
/// `<redacted-url>`, scrubs every known secret candidate (bare occurrences
/// included) with `***`, and truncates to 240 chars.
pub fn sanitize_error_text_with_secrets(input: &str, secrets: &[String]) -> String {
    let mut parts: Vec<String> = Vec::new();
    for tok in input.split_whitespace() {
        let clean: String = tok.chars().filter(|c| !c.is_control()).collect();
        if clean.contains("://") {
            parts.push("<redacted-url>".to_string());
        } else {
            parts.push(scrub_secrets(&clean, secrets));
        }
    }
    let joined = parts.join(" ");
    joined.chars().take(240).collect()
}

/// Sanitize an error/detail string without extra secret context: strips
/// control characters, replaces any whitespace token that looks like a URL
/// (contains `://`) and truncates to 240 chars. Callers holding a URL/secret
/// should use [`collect_url_secrets`] + [`sanitize_error_text_with_secrets`]
/// (the session driver and message processor do this internally).
pub fn sanitize_error_text(input: &str) -> String {
    sanitize_error_text_with_secrets(input, &[])
}

fn classify_transport_error(msg: &str) -> &'static str {
    let lower = msg.to_lowercase();
    if lower.contains("超时") || lower.contains("timed out") || lower.contains("timeout") {
        return failure_category::CONNECT_TIMEOUT;
    }
    if lower.contains("openssl 启动失败")
        || lower.contains("openssl 缺少")
        || lower.contains("无法执行")
    {
        return failure_category::OPENSSL_PREFLIGHT;
    }
    if lower.contains("解析失败") || lower.contains("dns") {
        return failure_category::DNS_ERROR;
    }
    if lower.contains("tcp 连接失败") || lower.contains("connection refused") {
        return failure_category::TCP_CONNECT_ERROR;
    }
    if lower.contains("握手") || lower.contains("handshake") {
        return failure_category::HANDSHAKE_ERROR;
    }
    failure_category::TRANSPORT_ERROR
}

/// One production-shaped subscribe request (`newHeads` id=1, `logs` id=2) for
/// `platform`. Address/topic sets come from the normalized [`CollectorConfig`]
/// and the production `topic0` whitelist (same values the collector sends on
/// `on_ws_open`); the aggregation-router event subscription (id=3) is
/// intentionally omitted because the sender resolver is not part of this smoke.
#[derive(Debug, Clone, PartialEq)]
pub struct SubscribeRequest {
    pub id: u64,
    pub payload: Value,
}

impl SubscribeRequest {
    pub fn text(&self) -> String {
        self.payload.to_string()
    }
}

pub fn build_subscribe_requests(
    config: &CollectorConfig,
    platform: Platform,
) -> Vec<SubscribeRequest> {
    let addresses = config.log_addresses();
    let whitelist = match platform {
        Platform::Fourmeme => fm_whitelist_topics(),
        Platform::Flap => fl_whitelist_topics(),
    };
    vec![
        SubscribeRequest {
            id: 1,
            payload: json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "eth_subscribe",
                "params": ["newHeads"]
            }),
        },
        SubscribeRequest {
            id: 2,
            payload: json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "eth_subscribe",
                "params": ["logs", {
                    "address": addresses,
                    "topics": [whitelist]
                }]
            }),
        },
    ]
}

/// Per-event-type decode counters.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EventTypeStats {
    pub total: u64,
    pub decoded_ok: u64,
    pub decoded_failed: u64,
    /// Decoded OK *and* log metadata (address/topics/txHash/blockNumber/logIndex/data) valid.
    pub field_valid: u64,
}

/// Raw log field validity counters (denominator = `logs_received`; token address
/// denominator = `logs_decoded_ok`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FieldValidityStats {
    pub address: u64,
    pub topics: u64,
    pub tx_hash: u64,
    pub block_number: u64,
    pub log_index: u64,
    pub data: u64,
    pub token_address: u64,
}

/// Latency summary in milliseconds. `log_latency` is `receipt_wall_ms -
/// block_timestamp(sec)*1000` (block timestamps are 1s resolution); `head_latency`
/// is the same for `newHeads` pushes.
#[derive(Debug, Clone, PartialEq)]
pub struct LatencySummary {
    pub count: u64,
    pub min_ms: f64,
    pub median_ms: f64,
    pub p95_ms: f64,
    pub max_ms: f64,
}

/// Sanitized sample of a received log (digests only, no full identifiers).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogSample {
    pub event: String,
    pub token: String,
    pub block_number: Option<i64>,
    pub log_index: Option<i64>,
    pub tx: String,
    pub decode_ok: bool,
    pub metadata_valid: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CloseEventSummary {
    pub code: i64,
    pub reason: String,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SmokeFailure {
    pub category: String,
    pub detail: String,
}

/// Per-platform read-only smoke result (memory only).
#[derive(Debug, Clone, Default)]
pub struct PlatformSmokeReport {
    pub platform: String,
    pub ok: bool,
    pub failure: Option<SmokeFailure>,
    pub endpoint: Option<RedactedEndpoint>,
    pub duration_requested_ms: u64,
    pub session_elapsed_ms: u64,
    pub connect_elapsed_ms: Option<u64>,
    pub opened: bool,
    pub ack_new_heads: bool,
    pub ack_logs: bool,
    pub head_sub_id: Option<String>,
    pub log_sub_id: Option<String>,
    pub log_addresses: Vec<String>,
    pub topic_whitelist_count: usize,
    // transport / frame stats
    pub messages_total: u64,
    pub json_parse_failed: u64,
    pub non_object_frames: u64,
    pub rpc_results: u64,
    pub rpc_errors: u64,
    pub rpc_error_samples: Vec<String>,
    pub head_pushes: u64,
    pub malformed_heads: u64,
    pub logs_received: u64,
    pub subscription_pushes_unknown: u64,
    pub malformed_subscription_pushes: u64,
    pub unknown_frames: u64,
    // event decode stats
    pub logs_decoded_ok: u64,
    pub logs_decode_failed: u64,
    pub logs_metadata_valid: u64,
    pub logs_field_valid: u64,
    pub field_validity: FieldValidityStats,
    pub events_by_type: BTreeMap<String, EventTypeStats>,
    pub unknown_topic0: BTreeMap<String, u64>,
    pub distinct_tokens: usize,
    pub distinct_txs: usize,
    pub distinct_blocks: usize,
    pub block_min: Option<i64>,
    pub block_max: Option<i64>,
    // latency / samples / lifecycle
    pub head_latency: Option<LatencySummary>,
    pub log_latency: Option<LatencySummary>,
    pub pending_log_latency_unresolved: u64,
    pub decode_failed_samples: Vec<String>,
    pub samples: Vec<LogSample>,
    pub transport_errors: Vec<String>,
    pub close_events: Vec<CloseEventSummary>,
    pub pings_sent: u64,
    pub reconnects: u64,
    pub graceful_close_sent: bool,
    pub warnings: Vec<String>,
}

impl PlatformSmokeReport {
    /// Build a terminal failure report (used for config/URL/preflight errors).
    pub fn failure(platform: Platform, category: &str, detail: String) -> Self {
        Self::failure_with_secrets(platform, category, detail, &[])
    }

    /// Like [`Self::failure`] but also scrubs known secret candidates (see
    /// [`collect_url_secrets`]) from `detail`, so callers holding the URL can
    /// print the returned report directly without leaking bare secrets.
    pub fn failure_with_secrets(
        platform: Platform,
        category: &str,
        detail: String,
        secrets: &[String],
    ) -> Self {
        let mut r = Self::default();
        r.platform = platform.as_str().to_string();
        r.ok = false;
        r.failure = Some(SmokeFailure {
            category: category.to_string(),
            detail: sanitize_error_text_with_secrets(&detail, secrets),
        });
        r
    }

    pub fn to_json(&self) -> Value {
        let endpoint = self.endpoint.as_ref().map(|e| {
            json!({
                "masked_url": e.masked_url,
                "host": e.host,
                "tls": e.tls,
                "port": e.port
            })
        });
        let failure = self.failure.as_ref().map(|f| {
            json!({
                "category": f.category,
                "detail": f.detail
            })
        });
        let mut events_map = Map::new();
        for (k, v) in &self.events_by_type {
            events_map.insert(
                k.clone(),
                json!({
                    "total": v.total,
                    "decoded_ok": v.decoded_ok,
                    "decoded_failed": v.decoded_failed,
                    "field_valid": v.field_valid
                }),
            );
        }
        let mut unknown_map = Map::new();
        for (k, v) in &self.unknown_topic0 {
            unknown_map.insert(k.clone(), Value::from(*v));
        }
        let log_valid_rate = if self.logs_received > 0 {
            Some(self.logs_field_valid as f64 / self.logs_received as f64)
        } else {
            None
        };
        let decode_ok_rate = if self.logs_decoded_ok + self.logs_decode_failed > 0 {
            Some(
                self.logs_decoded_ok as f64
                    / (self.logs_decoded_ok + self.logs_decode_failed) as f64,
            )
        } else {
            None
        };
        json!({
            "platform": self.platform,
            "ok": self.ok,
            "failure": failure,
            "endpoint": endpoint,
            "duration_requested_ms": self.duration_requested_ms,
            "session_elapsed_ms": self.session_elapsed_ms,
            "connect_elapsed_ms": self.connect_elapsed_ms,
            "opened": self.opened,
            "subscriptions": {
                "new_heads_acked": self.ack_new_heads,
                "logs_acked": self.ack_logs,
                "head_sub_id": self.head_sub_id,
                "log_sub_id": self.log_sub_id,
                "log_addresses": self.log_addresses,
                "topic_whitelist_count": self.topic_whitelist_count
            },
            "transport": {
                "messages_total": self.messages_total,
                "json_parse_failed": self.json_parse_failed,
                "non_object_frames": self.non_object_frames,
                "rpc_results": self.rpc_results,
                "rpc_errors": self.rpc_errors,
                "rpc_error_samples": self.rpc_error_samples,
                "head_pushes": self.head_pushes,
                "malformed_heads": self.malformed_heads,
                "subscription_pushes_unknown": self.subscription_pushes_unknown,
                "malformed_subscription_pushes": self.malformed_subscription_pushes,
                "unknown_frames": self.unknown_frames,
                "pings_sent": self.pings_sent,
                "reconnects": self.reconnects,
                "graceful_close_sent": self.graceful_close_sent,
                "transport_errors": self.transport_errors,
                "close_events": self.close_events.iter().map(|c| json!({
                    "code": c.code,
                    "reason": c.reason,
                    "elapsed_ms": c.elapsed_ms
                })).collect::<Vec<_>>()
            },
            "events": {
                "logs_received": self.logs_received,
                "decoded_ok": self.logs_decoded_ok,
                "decode_failed": self.logs_decode_failed,
                "metadata_valid_logs": self.logs_metadata_valid,
                "field_valid_logs": self.logs_field_valid,
                "field_valid_rate": log_valid_rate,
                "decode_ok_rate": decode_ok_rate,
                "field_validity": {
                    "address": self.field_validity.address,
                    "topics": self.field_validity.topics,
                    "tx_hash": self.field_validity.tx_hash,
                    "block_number": self.field_validity.block_number,
                    "log_index": self.field_validity.log_index,
                    "data": self.field_validity.data,
                    "token_address": self.field_validity.token_address
                },
                "by_type": Value::Object(events_map),
                "unknown_topic0": Value::Object(unknown_map),
                "distinct_tokens": self.distinct_tokens,
                "distinct_txs": self.distinct_txs,
                "distinct_blocks": self.distinct_blocks,
                "block_min": self.block_min,
                "block_max": self.block_max,
                "decode_failed_samples": self.decode_failed_samples,
                "samples": self.samples.iter().map(|s| json!({
                    "event": s.event,
                    "token": s.token,
                    "block_number": s.block_number,
                    "log_index": s.log_index,
                    "tx": s.tx,
                    "decode_ok": s.decode_ok,
                    "metadata_valid": s.metadata_valid
                })).collect::<Vec<_>>()
            },
            "latency": {
                "definition": "receipt_wall_ms - block_timestamp_sec*1000 (block ts 1s resolution)",
                "head": self.head_latency.as_ref().map(latency_to_json),
                "log": self.log_latency.as_ref().map(latency_to_json),
                "pending_log_latency_unresolved": self.pending_log_latency_unresolved
            },
            "warnings": self.warnings
        })
    }
}

fn latency_to_json(l: &LatencySummary) -> Value {
    json!({
        "count": l.count,
        "min_ms": l.min_ms,
        "median_ms": l.median_ms,
        "p95_ms": l.p95_ms,
        "max_ms": l.max_ms
    })
}

fn summarize_latency(samples: &[f64]) -> Option<LatencySummary> {
    if samples.is_empty() {
        return None;
    }
    let mut v: Vec<f64> = samples.to_vec();
    v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = v.len();
    let min_ms = *v.first().unwrap_or(&0.0);
    let max_ms = *v.last().unwrap_or(&0.0);
    let median_ms = if n % 2 == 1 {
        *v.get(n / 2).unwrap_or(&0.0)
    } else {
        let a = *v.get(n / 2 - 1).unwrap_or(&0.0);
        let b = *v.get(n / 2).unwrap_or(&0.0);
        (a + b) / 2.0
    };
    let idx = ((n as f64) * 0.95).ceil() as usize;
    let p95_idx = if idx == 0 { 0 } else { idx - 1 }.min(n - 1);
    let p95_ms = *v.get(p95_idx).unwrap_or(&0.0);
    Some(LatencySummary {
        count: n as u64,
        min_ms,
        median_ms,
        p95_ms,
        max_ms,
    })
}

fn is_lower_hex(s: &str) -> bool {
    !s.is_empty() && s.chars().all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
}

fn is_addr(s: &str) -> bool {
    match s.strip_prefix("0x") {
        Some(rest) => rest.len() == 40 && is_lower_hex(rest),
        None => false,
    }
}

fn is_hex32(s: &str) -> bool {
    match s.strip_prefix("0x") {
        Some(rest) => rest.len() == 64 && is_lower_hex(rest),
        None => false,
    }
}

fn is_hex_data(s: &str) -> bool {
    match s.strip_prefix("0x") {
        Some(rest) => rest.len() % 2 == 0 && (rest.is_empty() || is_lower_hex(rest)),
        None => false,
    }
}

fn extract_data_for_decode(obj: &Map<String, Value>) -> Result<String, String> {
    match obj.get("data") {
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

fn decode_event_token(platform: Platform, event_name: &str, data: &str) -> Result<String, String> {
    match (platform, event_name) {
        (Platform::Fourmeme, "TokenCreate") => {
            parse_fm_token_create_fields(data).map(|f| f.token)
        }
        (Platform::Fourmeme, "TokenPurchase") | (Platform::Fourmeme, "TokenSale") => {
            decode_fm_trade(data).map(|d| d.token)
        }
        (Platform::Fourmeme, "LiquidityAdded") => decode_fm_liq(data).map(|d| d.token),
        (Platform::Fourmeme, "TradeStop") => decode_fm_trade_stop(data),
        (Platform::Flap, "TokenCreated") => {
            parse_fl_token_created_fields(data).map(|f| f.token)
        }
        (Platform::Flap, "TokenBought") | (Platform::Flap, "TokenSold") => {
            decode_fl_trade(data).map(|d| d.token)
        }
        (Platform::Flap, "LaunchedToDEX") => decode_fl_launch(data).map(|d| d.token),
        (Platform::Flap, "TokenQuoteSet") => decode_fl_quote_set(data).map(|(t, _q)| t),
        _ => Err("unknown event".to_string()),
    }
}

/// Token extraction function used after an event is classified: receives
/// `(platform, event_name, data)` and returns the decoded token address.
/// Production default is the shared [`decode_event_token`] (production
/// decoders); tests may override it to exercise the defensive token-shape
/// guard in `field_valid`.
pub type TokenDecoder = fn(Platform, &str, &str) -> Result<String, String>;

/// Pure per-platform JSON-RPC frame processor: counts acks, heads, logs,
/// decoder results, field validity, latency and sanitized samples. No I/O.
pub struct SmokeMessageProcessor {
    platform: Platform,
    report: PlatformSmokeReport,
    block_times: BTreeMap<i64, i64>,
    pending_latency: VecDeque<(i64, f64)>,
    log_latencies: Vec<f64>,
    head_latencies: Vec<f64>,
    distinct_tokens: BTreeSet<String>,
    distinct_txs: BTreeSet<String>,
    distinct_blocks: BTreeSet<i64>,
    max_samples: usize,
    secrets: Vec<String>,
    token_decoder: TokenDecoder,
}

impl SmokeMessageProcessor {
    pub fn new(platform: Platform, max_samples: usize) -> Self {
        let mut report = PlatformSmokeReport::default();
        report.platform = platform.as_str().to_string();
        Self {
            platform,
            report,
            block_times: BTreeMap::new(),
            pending_latency: VecDeque::new(),
            log_latencies: Vec::new(),
            head_latencies: Vec::new(),
            distinct_tokens: BTreeSet::new(),
            distinct_txs: BTreeSet::new(),
            distinct_blocks: BTreeSet::new(),
            max_samples,
            secrets: Vec::new(),
            token_decoder: decode_event_token,
        }
    }

    /// Attach known secret candidates (e.g. from [`collect_url_secrets`]) so
    /// error/decode-failure samples scrub bare occurrences too.
    pub fn with_secrets(mut self, secrets: Vec<String>) -> Self {
        self.secrets = secrets;
        self
    }

    /// Override the token extraction step (default: production event
    /// decoders). Used by tests to exercise the defensive `token_valid`
    /// guard in `field_valid` with a decoded-but-malformed token.
    pub fn with_token_decoder(mut self, decoder: TokenDecoder) -> Self {
        self.token_decoder = decoder;
        self
    }

    pub fn report(&self) -> &PlatformSmokeReport {
        &self.report
    }

    /// Finalize latency/aggregate fields and return the report.
    pub fn finish(mut self) -> PlatformSmokeReport {
        while let Some((bn, received_wall_ms)) = self.pending_latency.pop_front() {
            if let Some(ts) = self.block_times.get(&bn).copied() {
                self.push_log_latency(received_wall_ms - ts as f64 * 1000.0);
            } else {
                self.report.pending_log_latency_unresolved += 1;
            }
        }
        self.report.head_latency = summarize_latency(&self.head_latencies);
        self.report.log_latency = summarize_latency(&self.log_latencies);
        self.report.distinct_tokens = self.distinct_tokens.len();
        self.report.distinct_txs = self.distinct_txs.len();
        self.report.distinct_blocks = self.distinct_blocks.len();
        self.report.block_min = self.distinct_blocks.iter().next().copied();
        self.report.block_max = self.distinct_blocks.iter().next_back().copied();
        self.report
    }

    fn push_log_latency(&mut self, v: f64) {
        if self.log_latencies.len() < LATENCY_SAMPLE_LIMIT {
            self.log_latencies.push(v);
        }
    }

    fn push_head_latency(&mut self, v: f64) {
        if self.head_latencies.len() < LATENCY_SAMPLE_LIMIT {
            self.head_latencies.push(v);
        }
    }

    fn push_rpc_error_sample(&mut self, id: Option<&Value>, err: &Value) {
        if self.report.rpc_error_samples.len() >= ERROR_SAMPLE_LIMIT {
            return;
        }
        let err_text = sanitize_error_text_with_secrets(&err.to_string(), &self.secrets);
        let id_text = match id {
            Some(v) => format!("id={}", v),
            None => "id=<none>".to_string(),
        };
        self.report
            .rpc_error_samples
            .push(format!("{id_text} error={err_text}"));
    }

    fn push_decode_failed_sample(&mut self, event: &str, reason: &str) {
        if self.report.decode_failed_samples.len() >= ERROR_SAMPLE_LIMIT {
            return;
        }
        self.report
            .decode_failed_samples
            .push(format!("[{event}] {}", sanitize_error_text_with_secrets(reason, &self.secrets)));
    }

    fn maybe_push_sample(
        &mut self,
        event: &str,
        token_masked: Option<String>,
        bn: Option<i64>,
        li: Option<i64>,
        tx: Option<&str>,
        decode_ok: bool,
        metadata_valid: bool,
    ) {
        if self.report.samples.len() >= self.max_samples || self.max_samples == 0 {
            return;
        }
        self.report.samples.push(LogSample {
            event: event.to_string(),
            token: token_masked.unwrap_or_else(|| "***".to_string()),
            block_number: bn,
            log_index: li,
            tx: tx.map(mask_hex).unwrap_or_else(|| "***".to_string()),
            decode_ok,
            metadata_valid,
        });
    }

    /// Process one text frame received at `wall_ms` (epoch milliseconds from
    /// the injected wall clock).
    pub fn process_text(&mut self, text: &str, wall_ms: f64) {
        self.report.messages_total += 1;
        let msg: Value = match serde_json::from_str(text) {
            Ok(v) => v,
            Err(_) => {
                self.report.json_parse_failed += 1;
                return;
            }
        };
        let obj = match msg.as_object() {
            Some(o) => o,
            None => {
                self.report.non_object_frames += 1;
                return;
            }
        };
        // Subscription acknowledgements: {"id": 1|2, "result": "<subId>"}.
        if let (Some(id_v), Some(Value::String(sub_id))) = (obj.get("id"), obj.get("result")) {
            let id_num = id_v.as_f64();
            if id_num == Some(1.0) {
                self.report.rpc_results += 1;
                self.report.ack_new_heads = true;
                self.report.head_sub_id = Some(sub_id.clone());
                return;
            }
            if id_num == Some(2.0) {
                self.report.rpc_results += 1;
                self.report.ack_logs = true;
                self.report.log_sub_id = Some(sub_id.clone());
                return;
            }
            if id_num.is_some() {
                self.report.rpc_results += 1;
                return;
            }
        }
        // JSON-RPC error response.
        if obj.get("id").map(|v| !v.is_null()).unwrap_or(false)
            && richer_truthy(obj.get("error"))
        {
            self.report.rpc_errors += 1;
            let err = obj.get("error").cloned().unwrap_or(Value::Null);
            let id = obj.get("id");
            self.push_rpc_error_sample(id, &err);
            return;
        }
        // Subscription push: {"method":"eth_subscription","params":{"subscription":..,"result":..}}
        if obj.get("method").and_then(|m| m.as_str()) == Some("eth_subscription") {
            let params = obj.get("params").and_then(|p| p.as_object());
            let params = match params {
                Some(p) => p,
                None => {
                    self.report.malformed_subscription_pushes += 1;
                    return;
                }
            };
            let sub = params.get("subscription").and_then(|s| s.as_str());
            let result = params.get("result").cloned().unwrap_or(Value::Null);
            if let (Some(ss), Some(h)) = (sub, self.report.head_sub_id.as_deref()) {
                if ss == h {
                    self.handle_head(&result, wall_ms);
                    return;
                }
            }
            if let (Some(ss), Some(l)) = (sub, self.report.log_sub_id.as_deref()) {
                if ss == l {
                    self.handle_log(&result, wall_ms);
                    return;
                }
            }
            self.report.subscription_pushes_unknown += 1;
            return;
        }
        if richer_truthy(obj.get("error")) {
            self.report.rpc_errors += 1;
            let err = obj.get("error").cloned().unwrap_or(Value::Null);
            self.push_rpc_error_sample(None, &err);
            return;
        }
        self.report.unknown_frames += 1;
    }

    fn handle_head(&mut self, head: &Value, wall_ms: f64) {
        self.report.head_pushes += 1;
        let obj = match head.as_object() {
            Some(o) => o,
            None => {
                self.report.malformed_heads += 1;
                return;
            }
        };
        let bn = parse_int_hex(obj.get("number"));
        let ts = parse_int_hex(obj.get("timestamp"));
        if !bn.is_finite() || !ts.is_finite() {
            self.report.malformed_heads += 1;
            return;
        }
        let bn_i = bn as i64;
        let ts_i = ts as i64;
        self.block_times.insert(bn_i, ts_i);
        if self.block_times.len() > BLOCK_TIME_CACHE_SIZE {
            let excess = self.block_times.len() - BLOCK_TIME_CACHE_SIZE;
            let keys: Vec<i64> = self.block_times.keys().take(excess).copied().collect();
            for k in keys {
                self.block_times.remove(&k);
            }
        }
        self.push_head_latency(wall_ms - ts_i as f64 * 1000.0);
        // Resolve logs that arrived before their head.
        let mut remain: VecDeque<(i64, f64)> = VecDeque::new();
        while let Some((pbn, received_wall_ms)) = self.pending_latency.pop_front() {
            if pbn == bn_i {
                self.push_log_latency(received_wall_ms - ts_i as f64 * 1000.0);
            } else {
                remain.push_back((pbn, received_wall_ms));
            }
        }
        self.pending_latency = remain;
    }

    fn handle_log(&mut self, log: &Value, wall_ms: f64) {
        self.report.logs_received += 1;
        let obj = match log.as_object() {
            Some(o) => o,
            None => {
                self.report.logs_decode_failed += 1;
                let entry = self
                    .report
                    .events_by_type
                    .entry("<non_object_log>".to_string())
                    .or_default();
                entry.total += 1;
                entry.decoded_failed += 1;
                self.push_decode_failed_sample("<non_object_log>", "log entry is not an object");
                self.maybe_push_sample("<non_object_log>", None, None, None, None, false, false);
                return;
            }
        };
        // Metadata field validity.
        let addr_valid = obj
            .get("address")
            .and_then(|v| v.as_str())
            .map(is_addr)
            .unwrap_or(false);
        if addr_valid {
            self.report.field_validity.address += 1;
        }
        let topics_arr = obj.get("topics").and_then(|v| v.as_array());
        let topic0 = topics_arr
            .and_then(|a| a.first())
            .and_then(|v| v.as_str());
        let topics_valid = topics_arr
            .map(|a| !a.is_empty() && a.iter().all(|t| t.as_str().map(is_hex32).unwrap_or(false)))
            .unwrap_or(false);
        if topics_valid {
            self.report.field_validity.topics += 1;
        }
        let tx_hash = obj.get("transactionHash").and_then(|v| v.as_str());
        let tx_valid = tx_hash.map(is_hex32).unwrap_or(false);
        if tx_valid {
            self.report.field_validity.tx_hash += 1;
            if let Some(h) = tx_hash {
                self.distinct_txs.insert(h.to_lowercase());
            }
        }
        let bn = parse_int_hex(obj.get("blockNumber"));
        let bn_valid = bn.is_finite();
        let bn_opt = if bn_valid { Some(bn as i64) } else { None };
        if bn_valid {
            self.report.field_validity.block_number += 1;
        }
        let li = parse_int_hex(obj.get("logIndex"));
        let li_valid = li.is_finite();
        let li_opt = if li_valid { Some(li as i64) } else { None };
        if li_valid {
            self.report.field_validity.log_index += 1;
        }
        let data_str = obj.get("data").and_then(|v| v.as_str());
        let data_valid = data_str.map(is_hex_data).unwrap_or(false);
        if data_valid {
            self.report.field_validity.data += 1;
        }
        let metadata_valid =
            addr_valid && topics_valid && tx_valid && bn_valid && li_valid && data_valid;
        if metadata_valid {
            self.report.logs_metadata_valid += 1;
        }
        if let Some(bn_i) = bn_opt {
            self.distinct_blocks.insert(bn_i);
            if let Some(ts) = self.block_times.get(&bn_i).copied() {
                self.push_log_latency(wall_ms - ts as f64 * 1000.0);
            } else if self.pending_latency.len() < PENDING_LATENCY_LIMIT {
                self.pending_latency.push_back((bn_i, wall_ms));
            } else {
                self.report.pending_log_latency_unresolved += 1;
            }
        }
        // Event classification by topic0 (production whitelist/lookup).
        let topic0_str = topic0.unwrap_or("");
        let event_name = match self.platform {
            Platform::Fourmeme => fm_topic0_lookup(topic0_str).map(fm_event_name),
            Platform::Flap => fl_topic0_lookup(topic0_str).map(fl_event_name),
        };
        let event_name = match event_name {
            Some(n) => n,
            None => {
                let key = topic0
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| "null".to_string());
                *self.report.unknown_topic0.entry(key).or_insert(0) += 1;
                self.maybe_push_sample(
                    "unknown_topic0",
                    None,
                    bn_opt,
                    li_opt,
                    tx_hash,
                    false,
                    metadata_valid,
                );
                return;
            }
        };
        self.report
            .events_by_type
            .entry(event_name.to_string())
            .or_default()
            .total += 1;
        let data_res = extract_data_for_decode(obj);
        let decoder = self.token_decoder;
        let decoded = match data_res {
            Ok(data) => decoder(self.platform, event_name, &data),
            Err(e) => Err(e),
        };
        match decoded {
            Ok(token) => {
                let token_valid = is_addr(&token);
                if token_valid {
                    self.report.field_validity.token_address += 1;
                    self.distinct_tokens.insert(token.clone());
                }
                self.report.logs_decoded_ok += 1;
                let valid = metadata_valid && token_valid;
                if valid {
                    self.report.logs_field_valid += 1;
                }
                if let Some(entry) = self.report.events_by_type.get_mut(event_name) {
                    entry.decoded_ok += 1;
                    if valid {
                        entry.field_valid += 1;
                    }
                }
                self.maybe_push_sample(
                    event_name,
                    Some(mask_hex(&token)),
                    bn_opt,
                    li_opt,
                    tx_hash,
                    true,
                    metadata_valid,
                );
            }
            Err(err) => {
                self.report.logs_decode_failed += 1;
                if let Some(entry) = self.report.events_by_type.get_mut(event_name) {
                    entry.decoded_failed += 1;
                }
                self.push_decode_failed_sample(event_name, &err);
                self.maybe_push_sample(
                    event_name,
                    None,
                    bn_opt,
                    li_opt,
                    tx_hash,
                    false,
                    metadata_valid,
                );
            }
        }
    }
}

fn richer_truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|x| x != 0.0 && !x.is_nan()).unwrap_or(false),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(_)) | Some(Value::Object(_)) => true,
    }
}

fn session_secrets(url: &str, config: &CollectorConfig) -> Vec<String> {
    let mut out = collect_url_secrets(url);
    if let Some(cfg_url) = config.ws_url.as_deref() {
        for s in collect_url_secrets(cfg_url) {
            if !out.iter().any(|x| x == &s) {
                out.push(s);
            }
        }
    }
    out
}

/// Run one read-only smoke session over an injected transport. Used with the
/// production [`ThreadedWsTransport`] by [`run_smoke_platform`] and with
/// loopback transports in tests.
pub fn run_session_with_transport(
    platform: Platform,
    config: &CollectorConfig,
    url: &str,
    opts: &SmokeOptions,
    wall_clock: &dyn Fn() -> f64,
    transport: &mut dyn WsTransport,
) -> PlatformSmokeReport {
    let secrets = session_secrets(url, config);
    let endpoint = match redact_endpoint(url) {
        Ok(e) => e,
        Err(e) => {
            let mut r = PlatformSmokeReport::failure_with_secrets(
                platform,
                failure_category::INVALID_URL,
                e,
                &secrets,
            );
            r.duration_requested_ms = opts.duration_ms;
            return r;
        }
    };
    let subs = build_subscribe_requests(config, platform);
    let mut proc =
        SmokeMessageProcessor::new(platform, opts.max_samples).with_secrets(secrets.clone());
    let t0 = Instant::now();
    let duration = Duration::from_millis(opts.duration_ms.max(1));
    let connect_timeout = Duration::from_millis(opts.connect_timeout_ms.max(1));
    let open_wait_deadline = t0 + connect_timeout + Duration::from_millis(OPEN_GRACE_MS);
    let deadline = t0 + duration;
    let ping_ms: u64 = match opts.ping_interval_ms {
        Some(v) => v,
        None => {
            let v = config.ping_interval_ms;
            if v.is_finite() && v >= 0.0 {
                v as u64
            } else {
                10_000
            }
        }
    };
    let mut opened = false;
    let mut connect_elapsed_ms: Option<u64> = None;
    let mut transport_errors: Vec<String> = Vec::new();
    let mut close_events: Vec<CloseEventSummary> = Vec::new();
    let mut failure: Option<SmokeFailure> = None;
    let mut pings_sent: u64 = 0;
    let mut fatal = false;
    let mut graceful_close_sent = false;
    let mut next_ping: Instant = t0;

    transport.connect(url);
    while Instant::now() < deadline {
        while let Some(ev) = transport.poll_event() {
            match ev {
                WsEvent::Open => {
                    if !opened {
                        opened = true;
                        connect_elapsed_ms = Some(t0.elapsed().as_millis() as u64);
                        for req in &subs {
                            transport.send_text(&req.text());
                        }
                        next_ping = Instant::now() + Duration::from_millis(ping_ms);
                    }
                }
                WsEvent::Text(text) => {
                    let now_wall = wall_clock();
                    proc.process_text(&text, now_wall);
                }
                WsEvent::Error(msg) => {
                    let clean = sanitize_error_text_with_secrets(&msg, &secrets);
                    if transport_errors.len() < ERROR_SAMPLE_LIMIT {
                        transport_errors.push(clean.clone());
                    }
                    if failure.is_none() {
                        let category = classify_transport_error(&clean).to_string();
                        failure = Some(SmokeFailure {
                            category,
                            detail: clean,
                        });
                    }
                    fatal = true;
                }
                WsEvent::Close { code, reason } => {
                    let clean_reason = sanitize_error_text_with_secrets(&reason, &secrets);
                    close_events.push(CloseEventSummary {
                        code,
                        reason: clean_reason.clone(),
                        elapsed_ms: t0.elapsed().as_millis() as u64,
                    });
                    if failure.is_none() {
                        let category = if opened {
                            failure_category::CONNECTION_CLOSED_EARLY
                        } else {
                            failure_category::CONNECTION_CLOSED_DURING_HANDSHAKE
                        };
                        failure = Some(SmokeFailure {
                            category: category.to_string(),
                            detail: format!("close code={code} reason={clean_reason}"),
                        });
                    }
                    fatal = true;
                }
            }
        }
        if fatal {
            break;
        }
        let now = Instant::now();
        if !opened && now >= open_wait_deadline {
            if failure.is_none() {
                failure = Some(SmokeFailure {
                    category: failure_category::CONNECT_TIMEOUT.to_string(),
                    detail: "连接/握手超时（未收到 Open）".to_string(),
                });
            }
            break;
        }
        if opened && ping_ms > 0 && now >= next_ping {
            transport.ping();
            pings_sent += 1;
            next_ping = now + Duration::from_millis(ping_ms);
        }
        std::thread::sleep(Duration::from_millis(5));
    }

    if opened && failure.is_none() {
        transport.close();
        graceful_close_sent = true;
    } else {
        transport.terminate();
    }

    let mut report = proc.finish();
    report.endpoint = Some(endpoint);
    report.duration_requested_ms = opts.duration_ms;
    report.session_elapsed_ms = t0.elapsed().as_millis() as u64;
    report.connect_elapsed_ms = connect_elapsed_ms;
    report.opened = opened;
    report.log_addresses = config.log_addresses();
    report.topic_whitelist_count = match platform {
        Platform::Fourmeme => fm_whitelist_topics().len(),
        Platform::Flap => fl_whitelist_topics().len(),
    };
    if failure.is_none() && opened && !(report.ack_new_heads && report.ack_logs) {
        let mut missing: Vec<&str> = Vec::new();
        if !report.ack_new_heads {
            missing.push("newHeads");
        }
        if !report.ack_logs {
            missing.push("logs");
        }
        failure = Some(SmokeFailure {
            category: failure_category::SUBSCRIBE_NOT_ACKED.to_string(),
            detail: format!("未收到订阅确认: {}", missing.join(",")),
        });
    }
    if failure.is_none() && !opened {
        failure = Some(SmokeFailure {
            category: failure_category::CONNECT_TIMEOUT.to_string(),
            detail: "连接未建立".to_string(),
        });
    }
    report.transport_errors = transport_errors;
    report.close_events = close_events;
    report.pings_sent = pings_sent;
    report.reconnects = 0;
    report.graceful_close_sent = graceful_close_sent;
    if failure.is_none() && report.logs_received == 0 {
        report
            .warnings
            .push("窗口内未收到任何 logs 推送（连接/订阅已确认）".to_string());
    }
    if failure.is_none() && report.logs_decode_failed > 0 {
        report
            .warnings
            .push(format!("存在 {} 条解码失败", report.logs_decode_failed));
    }
    if failure.is_none() && !report.unknown_topic0.is_empty() {
        report
            .warnings
            .push(format!("存在 {} 种未知 topic0", report.unknown_topic0.len()));
    }
    report.ok = failure.is_none();
    report.failure = failure;
    report
}

/// Production entry: validate/resolve the endpoint from `config.ws_url`, run
/// the strict openssl preflight for `wss://`, then drive the production
/// [`ThreadedWsTransport`]. Zero DB/RPC/Writer side effects.
pub fn run_smoke_platform(
    platform: Platform,
    config: &CollectorConfig,
    opts: &SmokeOptions,
    wall_clock: &dyn Fn() -> f64,
) -> PlatformSmokeReport {
    let url = match config.ws_url.as_deref().filter(|s| !s.is_empty()) {
        Some(u) => u.to_string(),
        None => {
            let mut r = PlatformSmokeReport::failure(
                platform,
                failure_category::MISSING_URL,
                "缺少 ankr WSS 端点（config/.env ANKR_WS_URL 或 ANKR_API_KEY）".to_string(),
            );
            r.duration_requested_ms = opts.duration_ms;
            return r;
        }
    };
    let secrets = session_secrets(&url, config);
    let endpoint = match redact_endpoint(&url) {
        Ok(e) => e,
        Err(e) => {
            let mut r = PlatformSmokeReport::failure_with_secrets(
                platform,
                failure_category::INVALID_URL,
                e,
                &secrets,
            );
            r.duration_requested_ms = opts.duration_ms;
            return r;
        }
    };
    if endpoint.tls {
        if let Err(e) = check_openssl_available_for(&opts.openssl_program) {
            let mut r = PlatformSmokeReport::failure_with_secrets(
                platform,
                failure_category::OPENSSL_PREFLIGHT,
                e,
                &secrets,
            );
            r.endpoint = Some(endpoint);
            r.duration_requested_ms = opts.duration_ms;
            return r;
        }
    }
    let cfg = WsTransportConfig {
        connect_timeout_ms: opts.connect_timeout_ms,
        max_message_bytes: opts.max_message_bytes,
        openssl_program: opts.openssl_program.clone(),
        openssl_ca_file: opts.openssl_ca_file.clone(),
    };
    let mut transport = ThreadedWsTransport::with_config(cfg);
    run_session_with_transport(platform, config, &url, opts, wall_clock, &mut transport)
}
