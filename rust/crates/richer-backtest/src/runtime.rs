//! Injected runtime traits for deterministic zero-DB tests.

use std::sync::Mutex;

/// Sleep abstraction (retry backoff). Tests inject a recorder; production
/// callers inject std::thread::sleep.
pub trait Sleeper: Sync {
    fn sleep_ms(&self, ms: u64);
}

pub struct NoopSleeper;

impl Sleeper for NoopSleeper {
    fn sleep_ms(&self, _ms: u64) {}
}

#[derive(Default)]
pub struct RecordingSleeper {
    sleeps: Mutex<Vec<u64>>,
}

impl RecordingSleeper {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn recorded(&self) -> Vec<u64> {
        self.sleeps.lock().map(|g| g.clone()).unwrap_or_default()
    }
}

impl Sleeper for RecordingSleeper {
    fn sleep_ms(&self, ms: u64) {
        if let Ok(mut g) = self.sleeps.lock() {
            g.push(ms);
        }
    }
}
