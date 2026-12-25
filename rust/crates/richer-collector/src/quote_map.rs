//! Flap QuoteSet persistence-map loading types (M5 B1 startup fix).
//!
//! `wss_events(kind='token_quote_set', platform='flap')` rebuilds the
//! `token -> quoteToken` terminal map + monotone `(blockNumber, logIndex)`
//! dedupe watermark. The legacy synchronous loader (`Collector::
//! load_quote_map_from_db`) is kept bit-identical for fixtures/small DBs.
//! Production `SupabaseDbClient` implements an asynchronous streaming loader
//! (parallel id-range workers, keyset pagination, compact per-token final
//! state) so the collector pump never blocks on the historical 3.8M+ rows;
//! see `adapters.rs` and docs/rust-migration/gates/m5-quote-map-startup-fix-report.md.

use std::sync::mpsc::Receiver;

use serde_json::Value;

use crate::types::{js_string_of, truthy};

/// One validated `token_quote_set` row (token/quote lowercased, matching the
/// legacy loader / JS `lowerAddr` semantics).
#[derive(Debug, Clone, PartialEq)]
pub struct QuoteMapEntry {
    pub token: String,
    pub quote: String,
    pub block_number: f64,
    pub log_index: f64,
}

/// Messages streamed from background QuoteSet DB workers to the collector.
#[derive(Debug, Clone, PartialEq)]
pub enum QuoteMapStreamMsg {
    /// Per-token terminal entries for one worker id-range (already compacted:
    /// O(distinct tokens), not O(raw rows)).
    Entries(Vec<QuoteMapEntry>),
    /// Per-worker counters: raw rows returned by DB (including invalid),
    /// valid rows (legacy `quoteSetPersistLoaded` count), max valid blockNumber.
    Summary {
        raw_rows: i64,
        valid_rows: i64,
        max_block: Option<f64>,
    },
    Error(String),
}

/// Receiver handle returned by [`crate::sinks::DbClient::start_quote_map_stream`].
pub struct QuoteMapStreamHandle {
    pub rx: Receiver<QuoteMapStreamMsg>,
}

impl QuoteMapStreamHandle {
    pub fn new(rx: Receiver<QuoteMapStreamMsg>) -> Self {
        Self { rx }
    }
}

/// Parse one `wss_events` row (`payload` JSONB) with the exact legacy
/// `Collector::load_quote_map_from_db` validation:
/// `payload.token && payload.quoteToken && Number.isFinite(blockNumber-ish)`.
///
/// Legacy semantics: `blockNumber`/`logIndex` must be JSON numbers (not numeric
/// strings) and finite; token/quote go through JS truthiness + `String()` +
/// lowercase.
pub fn parse_quote_set_row(row: &Value) -> Option<QuoteMapEntry> {
    let p = match row.get("payload") {
        Some(Value::Object(o)) => o,
        _ => return None,
    };
    let token_v = p.get("token");
    let quote_v = p.get("quoteToken");
    if !truthy(token_v) || !truthy(quote_v) {
        return None;
    }
    let bn = match p.get("blockNumber") {
        Some(Value::Number(n)) => match n.as_f64() {
            Some(x) if x.is_finite() => x,
            _ => return None,
        },
        _ => return None,
    };
    let li = match p.get("logIndex") {
        Some(Value::Number(n)) => match n.as_f64() {
            Some(x) if x.is_finite() => x,
            _ => return None,
        },
        _ => return None,
    };
    let token = js_string_of(token_v).to_lowercase();
    let quote = js_string_of(quote_v).to_lowercase();
    Some(QuoteMapEntry {
        token,
        quote,
        block_number: bn,
        log_index: li,
    })
}
