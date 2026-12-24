//! JS-faithful time model (M1-T3 spec §3.2).
//!
//! JS `number` is IEEE-754 `f64`; every timestamp / interval / `vt` / `fireTs` in
//! the M1 pure modules is `TimeMs = f64`, and arithmetic order must match the JS
//! expressions exactly (no re-association).

use std::time::{SystemTime, UNIX_EPOCH};

/// Milliseconds as JS number (`f64`). Epoch ms values are exact integers in f64.
pub type TimeMs = f64;

/// Wall-clock abstraction so deterministic tests can inject time.
/// `now_ms()` mirrors JS `Date.now()` (integer ms) represented as `f64`.
pub trait Clock {
    fn now_ms(&self) -> TimeMs;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> TimeMs {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock before unix epoch")
            .as_millis() as f64
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FixedClock {
    now_ms: TimeMs,
}

impl FixedClock {
    pub fn new(now_ms: TimeMs) -> Self {
        Self { now_ms }
    }

    /// Compatibility constructor for integer-millisecond callers.
    pub fn from_i64(now_ms: i64) -> Self {
        Self {
            now_ms: now_ms as f64,
        }
    }
}

impl Clock for FixedClock {
    fn now_ms(&self) -> TimeMs {
        self.now_ms
    }
}

/// Deterministic manually-advanced clock (FakeClock for scheduler/real-mode tests).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ManualClock {
    now_ms: TimeMs,
}

impl ManualClock {
    pub fn new(now_ms: TimeMs) -> Self {
        Self { now_ms }
    }

    pub fn set(&mut self, now_ms: TimeMs) {
        self.now_ms = now_ms;
    }

    pub fn advance(&mut self, delta_ms: TimeMs) {
        self.now_ms += delta_ms;
    }
}

impl Clock for ManualClock {
    fn now_ms(&self) -> TimeMs {
        self.now_ms
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixed_clock_is_deterministic() {
        let c = FixedClock::new(1_700_000_000_000.0);
        assert_eq!(c.now_ms(), 1_700_000_000_000.0);
        let c2 = FixedClock::from_i64(1_700_000_000_000);
        assert_eq!(c2.now_ms(), 1_700_000_000_000.0);
    }

    #[test]
    fn system_clock_is_after_2020() {
        assert!(SystemClock.now_ms() > 1_577_836_800_000.0);
    }

    #[test]
    fn time_ms_clock_f64_contract() {
        // TimeMs is f64 and Clock::now_ms returns TimeMs.
        let v: TimeMs = 1_700_000_000_000.5_f64;
        let c = FixedClock::new(v);
        let got: TimeMs = c.now_ms();
        assert_eq!(got, v);
        // System clock returns an integral value representable in f64.
        let s: TimeMs = SystemClock.now_ms();
        assert!(s.is_finite());
        assert_eq!(s.fract(), 0.0);
        // ManualClock supports deterministic wall-clock simulation.
        let mut m = ManualClock::new(1000.0);
        assert_eq!(m.now_ms(), 1000.0);
        m.advance(8.0);
        assert_eq!(m.now_ms(), 1008.0);
        m.set(2000.0);
        assert_eq!(m.now_ms(), 2000.0);
    }
}
