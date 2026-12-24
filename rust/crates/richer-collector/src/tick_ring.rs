//! per-token tick row ring (spec §6.3).

use indexmap::IndexMap;

use crate::config::{RING_HEAD_LIMIT, RING_IDLE_MAX_MS, RING_SWEEP_INTERVAL_MS, RING_TAIL_LIMIT};
use crate::types::{js_num_to_string, TickRow, MAX_SAFE_INTEGER};

#[derive(Debug, Clone)]
pub struct RingEntry {
    pub head: Vec<TickRow>,
    pub tail: Vec<TickRow>,
    pub total: u64,
    pub last_push_at: f64,
    pub partial: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PullResult {
    pub rows: Vec<TickRow>,
    pub anchor_tick_count: usize,
    pub capped: bool,
    pub partial: bool,
}

#[derive(Debug, Clone, Default)]
pub struct RingStats {
    pub ring_tokens: usize,
    pub ring_swept: i64,
    pub ring_partial_pulls: i64,
}

pub struct TokenRing {
    pub entries: IndexMap<String, RingEntry>,
    pub last_sweep_at: f64,
    pub stats: RingStats,
}

impl Default for TokenRing {
    fn default() -> Self {
        Self::new()
    }
}

impl TokenRing {
    pub fn new() -> Self {
        Self {
            entries: IndexMap::new(),
            last_sweep_at: 0.0,
            stats: RingStats::default(),
        }
    }

    /// TokenCreate seeding (only when absent; existing lazy/partial entry untouched — Q14).
    pub fn seed(&mut self, token_lower: &str, now_ms: f64) {
        if !self.entries.contains_key(token_lower) {
            self.entries.insert(
                token_lower.to_string(),
                RingEntry {
                    head: Vec::new(),
                    tail: Vec::new(),
                    total: 0,
                    last_push_at: now_ms,
                    partial: false,
                },
            );
            self.stats.ring_tokens = self.entries.len();
        }
    }

    pub fn push(&mut self, row: &TickRow, now_ms: f64) {
        let tok = row.token_address.clone();
        if tok.is_empty() {
            return;
        }
        if !self.entries.contains_key(&tok) {
            self.entries.insert(
                tok.clone(),
                RingEntry {
                    head: Vec::new(),
                    tail: Vec::new(),
                    total: 0,
                    last_push_at: 0.0,
                    partial: true,
                },
            );
            self.stats.ring_tokens = self.entries.len();
        }
        let now;
        if let Some(e) = self.entries.get_mut(&tok) {
            e.total += 1;
            e.last_push_at = now_ms;
            if e.head.len() < RING_HEAD_LIMIT {
                e.head.push(row.clone());
            }
            e.tail.push(row.clone());
            if e.tail.len() > RING_TAIL_LIMIT {
                let excess = e.tail.len() - RING_TAIL_LIMIT;
                e.tail.drain(0..excess);
            }
            now = e.last_push_at;
        } else {
            return;
        }
        if now - self.last_sweep_at >= RING_SWEEP_INTERVAL_MS {
            self.last_sweep_at = now;
            self.sweep(now);
        }
    }

    pub fn sweep(&mut self, now_ms: f64) {
        let stale: Vec<String> = self
            .entries
            .iter()
            .filter(|(_, e)| now_ms - e.last_push_at > RING_IDLE_MAX_MS)
            .map(|(k, _)| k.clone())
            .collect();
        for k in stale {
            if self.entries.shift_remove(&k).is_some() {
                self.stats.ring_swept += 1;
            }
        }
        self.stats.ring_tokens = self.entries.len();
    }

    fn cmp_rows(a: &TickRow, b: &TickRow) -> std::cmp::Ordering {
        let ab = if a.block_number.is_finite() {
            a.block_number
        } else {
            MAX_SAFE_INTEGER
        };
        let bb = if b.block_number.is_finite() {
            b.block_number
        } else {
            MAX_SAFE_INTEGER
        };
        if ab != bb {
            return if ab < bb {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            };
        }
        let al = if a.log_index.is_finite() { a.log_index } else { 0.0 };
        let bl = if b.log_index.is_finite() { b.log_index } else { 0.0 };
        if al < bl {
            std::cmp::Ordering::Less
        } else if al > bl {
            std::cmp::Ordering::Greater
        } else {
            std::cmp::Ordering::Equal
        }
    }

    fn row_key(r: &TickRow) -> String {
        let bn = if r.block_number.is_finite() {
            js_num_to_string(r.block_number)
        } else {
            "NaN".to_string()
        };
        let li = if r.log_index.is_finite() {
            js_num_to_string(r.log_index)
        } else {
            "NaN".to_string()
        };
        format!("{}:{}", bn, li)
    }

    /// `pullTokenTicks(token, pullLimit=3000, headLimit=300)`.
    pub fn pull(&mut self, token: &str, pull_limit: usize, _head_limit: usize) -> Option<PullResult> {
        let e = self.entries.get(token)?;
        if e.total == 0 {
            return None;
        }
        if e.partial {
            self.stats.ring_partial_pulls += 1;
        }
        let partial = e.partial;
        let mut tail = e.tail.clone();
        tail.sort_by(Self::cmp_rows);
        if (e.total as usize) <= pull_limit {
            return Some(PullResult {
                rows: tail,
                anchor_tick_count: e.total as usize,
                capped: false,
                partial,
            });
        }
        let seen: std::collections::HashSet<String> = tail.iter().map(Self::row_key).collect();
        let mut rows: Vec<TickRow> = e
            .head
            .iter()
            .filter(|r| !seen.contains(&Self::row_key(r)))
            .cloned()
            .collect();
        let anchor = tail.len();
        rows.extend(tail);
        Some(PullResult {
            rows,
            anchor_tick_count: anchor,
            capped: true,
            partial,
        })
    }

    pub fn clear(&mut self) {
        // JS `_tokenRing.clear()` does not touch stats.ringTokens.
        self.entries.clear();
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}
