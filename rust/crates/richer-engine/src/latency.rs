//! Latency trace — observation only (abstract-engine-mechanisms.md §9.6).
//!
//! Never feeds decisions. Deterministic in-memory implementation with injected
//! timestamps (equivalent to `latency-trace.js` Map + mark records; module-level
//! event loop lag monitor / histograms are observability adapters).

use indexmap::IndexMap;
use serde_json::{Map, Value};

#[derive(Debug, Clone, PartialEq)]
pub struct LatencyEntry {
    pub token_address: String,
    pub op: String,
    pub platform: Option<String>,
    pub begin_at_ms: f64,
    pub marks: IndexMap<String, f64>,
    pub outcome: Option<String>,
    pub signal_id: Option<String>,
    pub finished_at_ms: Option<f64>,
}

/// Observation-only tracer. `Noop` is provided for production paths where
/// latency metadata is not required.
#[derive(Debug, Clone, Default)]
pub struct LatencyTrace {
    entries: IndexMap<String, LatencyEntry>,
    last_factor_updated: IndexMap<String, f64>,
    last_fire: IndexMap<String, f64>,
}

impl LatencyTrace {
    pub fn new() -> Self {
        Self::default()
    }

    fn key(token: &str, op: &str) -> String {
        // JS `keyOf(token)` lowercases the token key.
        format!("{}|{}", token.to_lowercase(), op)
    }

    pub fn begin(&mut self, token: &str, op: &str, at_ms: f64, platform: Option<&str>) {
        self.entries.insert(
            Self::key(token, op),
            LatencyEntry {
                token_address: token.to_string(),
                op: op.to_string(),
                platform: platform.map(|s| s.to_string()),
                begin_at_ms: at_ms,
                marks: IndexMap::new(),
                outcome: None,
                signal_id: None,
                finished_at_ms: None,
            },
        );
    }

    pub fn mark(&mut self, token: &str, op: &str, name: &str, at_ms: f64) {
        if let Some(e) = self.entries.get_mut(&Self::key(token, op)) {
            // JS `if (handle.marks[name] == null) handle.marks[name] = at` (keep-first)
            e.marks.entry(name.to_string()).or_insert(at_ms);
        }
    }

    pub fn mark_active(&mut self, token: &str, op: &str, name: &str, at_ms: f64) {
        let key = Self::key(token, op);
        if let Some(e) = self.entries.get_mut(&key) {
            e.marks.entry(name.to_string()).or_insert(at_ms);
        }
    }

    pub fn attach_signal_id(&mut self, token: &str, op: &str, signal_id: &str) {
        if let Some(e) = self.entries.get_mut(&Self::key(token, op)) {
            e.signal_id = Some(signal_id.to_string());
        }
    }

    pub fn finish(&mut self, token: &str, op: &str, outcome: &str, at_ms: f64) {
        if let Some(e) = self.entries.get_mut(&Self::key(token, op)) {
            e.outcome = Some(outcome.to_string());
            e.finished_at_ms = Some(at_ms);
        }
    }

    pub fn note_factor_updated(&mut self, token: &str, at_ms: f64) {
        self.last_factor_updated.insert(token.to_string(), at_ms);
    }

    pub fn note_fire(&mut self, token: &str, op: &str, at_ms: f64) {
        self.last_fire.insert(Self::key(token, op), at_ms);
    }

    pub fn entry(&self, token: &str, op: &str) -> Option<&LatencyEntry> {
        self.entries.get(&Self::key(token, op))
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.last_factor_updated.clear();
        self.last_fire.clear();
    }

    /// Snapshot suitable for `metadata.latencyTrace` (observation-excluded).
    pub fn snapshot(&self, token: &str, op: &str) -> Option<Value> {
        let e = self.entry(token, op)?;
        let mut m = Map::new();
        m.insert("token".to_string(), Value::String(e.token_address.clone()));
        m.insert("op".to_string(), Value::String(e.op.clone()));
        m.insert(
            "platform".to_string(),
            e.platform
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        m.insert("beginAt".to_string(), Value::from(e.begin_at_ms));
        let mut marks = Map::new();
        for (k, v) in &e.marks {
            marks.insert(k.clone(), Value::from(*v));
        }
        m.insert("marks".to_string(), Value::Object(marks));
        m.insert(
            "outcome".to_string(),
            e.outcome.clone().map(Value::String).unwrap_or(Value::Null),
        );
        m.insert(
            "signalId".to_string(),
            e.signal_id.clone().map(Value::String).unwrap_or(Value::Null),
        );
        m.insert(
            "finishedAt".to_string(),
            e.finished_at_ms
                .map(|v| Value::from(v))
                .unwrap_or(Value::Null),
        );
        Some(Value::Object(m))
    }

    pub fn summarize(&self) -> Value {
        Value::Number((self.entries.len() as i64).into())
    }
}
