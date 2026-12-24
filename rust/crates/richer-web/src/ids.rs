//! Injected UUID generator for experiment creation. Fixtures use a fixed
//! counter sequence matching the recorder's `uuid.v4` stub; production uses
//! `RandomSource` (OS randomness).

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use crate::crypto::RandomSource;

pub trait IdGenerator: Send + Sync {
    fn uuid_v4(&self) -> String;
}

/// Counter sequence: `00000000-0000-4000-8000-<12-digit counter>`.
pub struct CounterIds {
    next: AtomicU64,
}

impl CounterIds {
    pub fn new() -> Self {
        Self {
            next: AtomicU64::new(1),
        }
    }
}

impl Default for CounterIds {
    fn default() -> Self {
        Self::new()
    }
}

impl IdGenerator for CounterIds {
    fn uuid_v4(&self) -> String {
        let n = self.next.fetch_add(1, Ordering::SeqCst);
        format!("00000000-0000-4000-8000-{n:012}")
    }
}

pub struct RandomIds {
    random: Arc<dyn RandomSource>,
}

impl RandomIds {
    pub fn new(random: Arc<dyn RandomSource>) -> Self {
        Self { random }
    }
}

impl IdGenerator for RandomIds {
    fn uuid_v4(&self) -> String {
        let bytes = match self.random.random_bytes(16) {
            Ok(b) if b.len() == 16 => b,
            _ => vec![0u8; 16],
        };
        let mut b = [0u8; 16];
        for (i, v) in bytes.iter().enumerate().take(16) {
            b[i] = *v;
        }
        b[6] = (b[6] & 0x0f) | 0x40;
        b[8] = (b[8] & 0x3f) | 0x80;
        format!(
            "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
            b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
        )
    }
}
