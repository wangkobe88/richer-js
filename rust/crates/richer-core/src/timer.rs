//! TimerScheduler contract + deterministic FakeScheduler (M1-T3 spec §3.5).
//!
//! M1 only provides the pure state machines and this scheduler abstraction; real
//! async timer drivers (tokio) live in M2/M5. `FakeScheduler` implements the step
//! protocol: `advance_clock`, `fire_next_due`, `run_until_idle`, same-due ordering
//! by `(due, seq)`, handle invalidation and clear no-op semantics.

use crate::error::{RicherError, RicherResult};
use crate::js::js_math_max;
use crate::time::TimeMs;
use serde::{Deserialize, Serialize};

/// Monotonic timer handle starting at 1 (one increment per `set_timeout` call).
pub type TimerHandle = u64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum TimerKind {
    Debounce,
    MaxWait,
}

/// Timer scheduling abstraction.
///
/// JS `setTimeout` delay normalisation: `NaN`/negative/`undefined` (callers pass
/// `NaN` or `0`) -> 0; fractional ms preserved as f64; `+Infinity` -> never due
/// (treated as unscheduled, though a handle is still allocated).
/// Callbacks are never invoked synchronously.
pub trait TimerScheduler {
    fn set_timeout(&mut self, delay_ms: TimeMs, token: String, kind: TimerKind) -> TimerHandle;
    /// Cancel a timer; unknown / already fired / already cleared handle -> no-op.
    fn clear_timeout(&mut self, handle: TimerHandle);
}

/// Normalize a JS `setTimeout` delay as used by the FakeScheduler.
/// Returns `None` for `+Infinity` (never scheduled).
pub fn normalize_timeout_delay(delay_ms: TimeMs) -> Option<TimeMs> {
    if delay_ms.is_nan() || delay_ms < 0.0 {
        return Some(0.0);
    }
    if delay_ms == f64::INFINITY {
        return None;
    }
    Some(delay_ms)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledTimer {
    pub handle: TimerHandle,
    pub seq: u64,
    pub due_ms: TimeMs,
    pub token: String,
    pub kind: TimerKind,
}

/// Shape returned by `fire_next_due` (and passed to `on_*_timer` callbacks).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FiredTimer {
    pub handle: TimerHandle,
    pub token: String,
    pub kind: TimerKind,
    pub fired_at: TimeMs,
}

/// Enriched fired entry recorded in the FakeScheduler trace (`dueMs`/`seq` included).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FiredTimerLog {
    pub handle: TimerHandle,
    pub due_ms: TimeMs,
    pub seq: u64,
    pub token: String,
    pub kind: TimerKind,
    pub fired_at: TimeMs,
}

/// Deterministic fake timer scheduler for M1 state-machine tests.
#[derive(Debug, Clone)]
pub struct FakeScheduler {
    clock_ms: TimeMs,
    next_handle: TimerHandle,
    timers: Vec<ScheduledTimer>,
    scheduled_log: Vec<ScheduledTimer>,
    cleared_log: Vec<ScheduledTimer>,
    clear_calls_log: Vec<TimerHandle>,
    fired_log: Vec<FiredTimerLog>,
}

impl Default for FakeScheduler {
    fn default() -> Self {
        Self::new()
    }
}

impl FakeScheduler {
    pub fn new() -> Self {
        Self::at(0.0)
    }

    pub fn at(start_ms: TimeMs) -> Self {
        Self {
            clock_ms: start_ms,
            next_handle: 0,
            timers: Vec::new(),
            scheduled_log: Vec::new(),
            cleared_log: Vec::new(),
            clear_calls_log: Vec::new(),
            fired_log: Vec::new(),
        }
    }

    pub fn now(&self) -> TimeMs {
        self.clock_ms
    }

    /// Set current clock to `to_ms`. Only increasing moves are allowed; use
    /// `set_clock_regress` for regression test cases.
    pub fn advance_clock(&mut self, to_ms: TimeMs) {
        assert!(
            !to_ms.is_nan() && to_ms >= self.clock_ms,
            "FakeScheduler::advance_clock 只允许增大（clock={}, to={}）",
            self.clock_ms,
            to_ms
        );
        self.clock_ms = to_ms;
    }

    /// Set clock backwards without firing timers (regression test helper).
    pub fn set_clock_regress(&mut self, to_ms: TimeMs) {
        self.clock_ms = to_ms;
    }

    /// Fire the earliest due timer (`due_ms <= clock_ms`) ordered by `(due_ms, seq)`.
    /// `fired_at = max(clock_ms, due_ms)`, i.e. the current clock when a callback runs
    /// late (matching Node `Date.now()` in a late callback).
    pub fn fire_next_due(&mut self) -> Option<FiredTimer> {
        let mut best: Option<(usize, ScheduledTimer)> = None;
        for (idx, t) in self.timers.iter().enumerate() {
            if t.due_ms <= self.clock_ms {
                let better = match &best {
                    None => true,
                    Some((_, b)) => {
                        t.due_ms < b.due_ms || (t.due_ms == b.due_ms && t.seq < b.seq)
                    }
                };
                if better {
                    best = Some((idx, t.clone()));
                }
            }
        }
        let (idx, t) = best?;
        self.timers.remove(idx);
        let fired_at = js_math_max(self.clock_ms, t.due_ms);
        let fired = FiredTimer {
            handle: t.handle,
            token: t.token.clone(),
            kind: t.kind,
            fired_at,
        };
        self.fired_log.push(FiredTimerLog {
            handle: t.handle,
            due_ms: t.due_ms,
            seq: t.seq,
            token: t.token,
            kind: t.kind,
            fired_at,
        });
        Some(fired)
    }

    /// Fire all currently due timers (including timers registered with due <= clock
    /// during the process). Returns the fired sequence.
    pub fn run_until_idle(&mut self) -> Vec<FiredTimer> {
        self.run_until_idle_limited(1000)
            .unwrap_or_else(|e| panic!("{e}"))
    }

    /// Bounded variant (default fixture guard is 1000 steps).
    pub fn run_until_idle_limited(&mut self, max_steps: usize) -> RicherResult<Vec<FiredTimer>> {
        let mut out = Vec::new();
        while let Some(f) = self.fire_next_due() {
            out.push(f);
            if out.len() > max_steps {
                return Err(RicherError::Config(format!(
                    "FakeScheduler::run_until_idle 超过步数上限 {max_steps}"
                )));
            }
        }
        Ok(out)
    }

    /// Force-fire a specific timer handle regardless of its due time (test helper
    /// for reentrancy / targeted callback checks). Returns None if handle is not pending.
    pub fn fire_handle(&mut self, handle: TimerHandle) -> Option<FiredTimer> {
        let idx = self.timers.iter().position(|t| t.handle == handle)?;
        let t = self.timers.remove(idx);
        let fired_at = js_math_max(self.clock_ms, t.due_ms);
        let fired = FiredTimer {
            handle: t.handle,
            token: t.token.clone(),
            kind: t.kind,
            fired_at,
        };
        self.fired_log.push(FiredTimerLog {
            handle: t.handle,
            due_ms: t.due_ms,
            seq: t.seq,
            token: t.token,
            kind: t.kind,
            fired_at,
        });
        Some(fired)
    }

    /// Whether at least one timer is due at the current fake clock.
    pub fn has_due(&self) -> bool {
        self.timers.iter().any(|t| t.due_ms <= self.clock_ms)
    }

    pub fn pending(&self) -> &[ScheduledTimer] {
        &self.timers
    }

    pub fn scheduled(&self) -> &[ScheduledTimer] {
        &self.scheduled_log
    }

    /// Effective removals (clearing fired/unknown handles is a no-op and not logged here).
    pub fn cleared(&self) -> &[ScheduledTimer] {
        &self.cleared_log
    }

    /// Every `clear_timeout` call in order (including no-op calls) — matches JS
    /// harness clear-op trace for `_fire`/`clear` ordering assertions.
    pub fn clear_calls(&self) -> &[TimerHandle] {
        &self.clear_calls_log
    }

    pub fn fired(&self) -> &[FiredTimerLog] {
        &self.fired_log
    }
}

impl TimerScheduler for FakeScheduler {
    fn set_timeout(&mut self, delay_ms: TimeMs, token: String, kind: TimerKind) -> TimerHandle {
        self.next_handle += 1;
        let handle = self.next_handle;
        let seq = handle;
        let normalized = normalize_timeout_delay(delay_ms);
        if let Some(delay) = normalized {
            let due_ms = self.clock_ms + delay;
            let timer = ScheduledTimer {
                handle,
                seq,
                due_ms,
                token,
                kind,
            };
            self.scheduled_log.push(timer.clone());
            self.timers.push(timer);
        }
        handle
    }

    fn clear_timeout(&mut self, handle: TimerHandle) {
        self.clear_calls_log.push(handle);
        if let Some(idx) = self.timers.iter().position(|t| t.handle == handle) {
            let timer = self.timers.remove(idx);
            self.cleared_log.push(timer);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timer_scheduler_trait_contract() {
        let mut s = FakeScheduler::at(1000.0);
        // delay normalization: NaN / negative / 0 -> 0ms; fractional preserved.
        let h1 = s.set_timeout(f64::NAN, "a".into(), TimerKind::Debounce);
        let h2 = s.set_timeout(-5.0, "b".into(), TimerKind::Debounce);
        let h3 = s.set_timeout(10.5, "c".into(), TimerKind::Debounce);
        let h4 = s.set_timeout(f64::INFINITY, "inf".into(), TimerKind::Debounce);
        assert_eq!((h1, h2, h3, h4), (1, 2, 3, 4));
        assert_eq!(s.pending().len(), 3); // infinity not scheduled
        assert_eq!(s.pending()[0].due_ms, 1000.0);
        assert_eq!(s.pending()[1].due_ms, 1000.0);
        assert_eq!(s.pending()[2].due_ms, 1010.5);

        // Same-due ordering is (due, seq): h1 then h2.
        let f1 = s.fire_next_due().unwrap();
        assert_eq!(f1.handle, 1);
        assert_eq!(f1.fired_at, 1000.0);
        let f2 = s.fire_next_due().unwrap();
        assert_eq!(f2.handle, 2);

        // clear no-op for fired/already-cleared handles; clear removes pending timer.
        s.clear_timeout(1);
        assert!(s.cleared().is_empty());
        s.clear_timeout(3);
        assert_eq!(s.cleared().iter().map(|t| t.handle).collect::<Vec<_>>(), vec![3]);
        s.clear_timeout(3);
        assert_eq!(s.cleared().iter().map(|t| t.handle).collect::<Vec<_>>(), vec![3]);
        assert!(s.fire_next_due().is_none());
    }

    #[test]
    fn fake_scheduler_advance_late_fire_and_reentrancy_order() {
        let mut s = FakeScheduler::at(0.0);
        let h1 = s.set_timeout(5.0, "T".into(), TimerKind::Debounce);
        let h2 = s.set_timeout(5.0, "T".into(), TimerKind::MaxWait);
        s.advance_clock(100.0);
        let shot = s.run_until_idle();
        assert_eq!(shot.len(), 2);
        assert_eq!(shot[0].handle, h1);
        assert_eq!(shot[1].handle, h2);
        assert_eq!(shot[0].fired_at, 100.0); // late callback sees current clock
        assert_eq!(shot[1].fired_at, 100.0);
        // advance_clock only increases
        let mut s2 = FakeScheduler::at(10.0);
        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            s2.advance_clock(5.0);
        }));
        assert!(panicked.is_err());
        s2.set_clock_regress(5.0);
        assert_eq!(s2.now(), 5.0);
    }

    #[test]
    fn fake_scheduler_zero_delay_new_timers_are_ordered_by_seq() {
        let mut s = FakeScheduler::at(50.0);
        let h1 = s.set_timeout(0.0, "a".into(), TimerKind::Debounce);
        let h2 = s.set_timeout(0.0, "b".into(), TimerKind::Debounce);
        let fired1 = s.fire_next_due().unwrap();
        assert_eq!(fired1.handle, h1);
        // Register a new zero-delay timer during "callback"; due <= clock, seq later.
        let h3 = s.set_timeout(0.0, "c".into(), TimerKind::Debounce);
        let rest = s.run_until_idle();
        assert_eq!(rest.iter().map(|f| f.handle).collect::<Vec<_>>(), vec![h2, h3]);
        assert_eq!(s.fired().len(), 3);
    }
}
