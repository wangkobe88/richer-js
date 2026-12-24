//! Deterministic timer trace recorder (test/fixture parity helper).
//!
//! Mirrors the JS fake scheduler's ids/events without requiring async timers
//! in the synchronous core. Production callers may leave it unset (zero cost).

use std::collections::BTreeMap;

use serde_json::{json, Map, Value};

use crate::types::{f64_json, f64_json as enc_num};

#[derive(Debug, Clone)]
struct TimerRecord {
    id: u64,
    kind: &'static str,
    delay_ms: f64,
    interval_ms: f64,
    due_ms: f64,
}

#[derive(Debug, Clone, Default)]
pub struct TimerTrace {
    seq: u64,
    timers: BTreeMap<u64, TimerRecord>,
    events: Vec<Value>,
    errors: Vec<Value>,
}

fn norm_delay(ms: f64) -> f64 {
    if ms.is_nan() || ms == f64::NEG_INFINITY {
        0.0
    } else if ms < 0.0 {
        0.0
    } else {
        ms
    }
}

impl TimerTrace {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn schedule(&mut self, kind: &'static str, delay_ms: f64, due_ms: f64) -> u64 {
        self.seq += 1;
        let id = self.seq;
        let delay = norm_delay(delay_ms);
        let interval = if kind == "interval" { delay } else { 0.0 };
        let rec = TimerRecord {
            id,
            kind,
            delay_ms: delay,
            interval_ms: interval,
            due_ms,
        };
        self.timers.insert(id, rec);
        self.events.push(json!({
            "event": "schedule",
            "id": id,
            "kind": kind,
            "delayMs": enc_num(delay),
            "dueMs": enc_num(due_ms),
        }));
        id
    }

    pub fn clear(&mut self, id: u64) {
        if let Some(t) = self.timers.remove(&id) {
            self.events.push(json!({
                "event": "clear",
                "id": id,
                "kind": t.kind,
                "dueMs": enc_num(t.due_ms),
            }));
        }
    }

    pub fn fire_interval(&mut self, id: u64, now_ms: f64) {
        if let Some(t) = self.timers.get_mut(&id) {
            let step = if t.interval_ms > 0.0 { t.interval_ms } else { 1.0 };
            t.due_ms = if t.due_ms.is_infinite() {
                f64::INFINITY
            } else {
                t.due_ms + step
            };
            self.events.push(json!({
                "event": "fire",
                "id": id,
                "kind": "interval",
                "atMs": enc_num(now_ms),
            }));
        }
    }

    pub fn fire_timeout(&mut self, id: u64, now_ms: f64) {
        if let Some(t) = self.timers.remove(&id) {
            self.events.push(json!({
                "event": "fire",
                "id": id,
                "kind": t.kind,
                "atMs": enc_num(now_ms),
            }));
        }
    }

    pub fn push_error(&mut self, id: u64, kind: &str, name: Option<&str>, message: &str) {
        self.errors.push(json!({
            "id": id,
            "kind": kind,
            "name": name.map(|s| Value::String(s.to_string())).unwrap_or(Value::Null),
            "message": message,
        }));
    }

    pub fn active_json(&self) -> Value {
        let mut active: Vec<Value> = Vec::new();
        for t in self.timers.values() {
            let mut m = Map::new();
            m.insert("id".to_string(), Value::from(t.id));
            m.insert("kind".to_string(), Value::String(t.kind.to_string()));
            m.insert("dueMs".to_string(), enc_num(t.due_ms));
            m.insert("delayMs".to_string(), enc_num(t.delay_ms));
            active.push(Value::Object(m));
        }
        Value::Array(active)
    }

    pub fn snapshot(&self, now_ms: f64, active_only: bool) -> Value {
        let mut m = Map::new();
        m.insert("now".to_string(), f64_json(now_ms));
        m.insert("active".to_string(), self.active_json());
        if !active_only {
            m.insert("events".to_string(), Value::Array(self.events.clone()));
            m.insert("errors".to_string(), Value::Array(self.errors.clone()));
        }
        Value::Object(m)
    }
}
