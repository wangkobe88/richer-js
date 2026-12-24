//! `TxSeenSignal` — live WSS fast-receipt signal (abstract-engine-mechanisms.md §9.6).
//!
//! Exact JS interface (B5): `notify(txHash)`, `waitFor(txHash, timeoutMs)`,
//! `pendingCount`, plus `notifyCount` / `wakeCount` counters.
//! `waitFor` never rejects: resolves `true` when notified, `false` on timeout.
//! Timeout scheduling goes through the injected `TimeoutDriver` (production
//! adapter uses `TimerScheduler`; tests use a deterministic manual driver).

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex, Weak};
use std::task::{Context, Poll, Waker};

/// Deterministic timeout scheduling seam.
pub trait TimeoutDriver: Send + Sync {
    fn set_timeout(&self, delay_ms: f64, callback: Box<dyn FnOnce() + Send>) -> u64;
    fn clear_timeout(&self, handle: u64);
}

struct WaiterShared {
    state: Mutex<WaiterState>,
    inner: Weak<TxSeenInner>,
    key: String,
    driver: Arc<dyn TimeoutDriver>,
}

struct WaiterState {
    ready: Option<bool>,
    waker: Option<Waker>,
    timer: Option<u64>,
}

impl WaiterShared {
    fn resolve(&self, value: bool) -> bool {
        let mut st = match self.state.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if st.ready.is_some() {
            return false;
        }
        st.ready = Some(value);
        if let Some(w) = st.waker.take() {
            w.wake();
        }
        true
    }

    fn set_timer(&self, handle: u64) {
        let mut st = match self.state.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        st.timer = Some(handle);
    }

    fn take_timer(&self) -> Option<u64> {
        let mut st = match self.state.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        st.timer.take()
    }
}

struct TxSeenInner {
    waiters: Mutex<HashMap<String, Vec<Arc<WaiterShared>>>>,
    notify_count: Mutex<u64>,
    wake_count: Mutex<u64>,
}

impl TxSeenInner {
    fn remove_waiter(&self, key: &str, target: &Arc<WaiterShared>) {
        let mut map = match self.waiters.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if let Some(list) = map.get_mut(key) {
            if let Some(pos) = list.iter().position(|w| Arc::ptr_eq(w, target)) {
                list.remove(pos);
            }
            if list.is_empty() {
                map.remove(key);
            }
        }
    }
}

/// Shared signal handle (cloneable).
#[derive(Clone)]
pub struct TxSeenSignal {
    inner: Arc<TxSeenInner>,
}

impl Default for TxSeenSignal {
    fn default() -> Self {
        Self::new()
    }
}

impl TxSeenSignal {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(TxSeenInner {
                waiters: Mutex::new(HashMap::new()),
                notify_count: Mutex::new(0),
                wake_count: Mutex::new(0),
            }),
        }
    }

    /// `notify(txHash)`: empty hash no-op; counts `notifyCount++`; wakes all
    /// waiters for the lowercased hash and removes the entry. Returns woken count.
    pub fn notify(&self, tx_hash: &str) -> usize {
        if tx_hash.is_empty() {
            return 0;
        }
        if let Ok(mut n) = self.inner.notify_count.lock() {
            *n += 1;
        }
        let key = tx_hash.to_lowercase();
        let waiters = {
            let mut map = match self.inner.waiters.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            map.remove(&key).unwrap_or_default()
        };
        if waiters.is_empty() {
            return 0;
        }
        let count = waiters.len();
        if let Ok(mut wc) = self.inner.wake_count.lock() {
            *wc += count as u64;
        }
        for w in waiters {
            if let Some(h) = w.take_timer() {
                w.driver.clear_timeout(h);
            }
            w.resolve(true);
        }
        count
    }

    /// `waitFor(txHash, timeoutMs)` — never rejects.
    ///
    /// The timeout is scheduled on `driver`; if it fires before notify, the
    /// waiter removes itself from the map and resolves `false`.
    pub fn wait_for(
        &self,
        tx_hash: &str,
        timeout_ms: f64,
        driver: Arc<dyn TimeoutDriver>,
    ) -> TxSeenWait {
        let key = tx_hash.to_lowercase();
        let waiter = Arc::new(WaiterShared {
            state: Mutex::new(WaiterState {
                ready: None,
                waker: None,
                timer: None,
            }),
            inner: Arc::downgrade(&self.inner),
            key: key.clone(),
            driver: driver.clone(),
        });
        {
            let mut map = match self.inner.waiters.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            map.entry(key.clone()).or_default().push(waiter.clone());
        }
        let weak_waiter = Arc::downgrade(&waiter);
        let weak_inner = Arc::downgrade(&self.inner);
        let timeout_key = key;
        let handle = driver.set_timeout(
            timeout_ms,
            Box::new(move || {
                let w = match weak_waiter.upgrade() {
                    Some(w) => w,
                    None => return,
                };
                if let Some(inner) = weak_inner.upgrade() {
                    inner.remove_waiter(&timeout_key, &w);
                }
                w.resolve(false);
            }),
        );
        waiter.set_timer(handle);
        TxSeenWait { waiter }
    }

    /// Current number of pending waiters (`pendingCount`).
    pub fn pending_count(&self) -> usize {
        let map = match self.inner.waiters.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        map.values().map(|v| v.len()).sum()
    }

    pub fn notify_count(&self) -> u64 {
        self.inner
            .notify_count
            .lock()
            .map(|g| *g)
            .unwrap_or(0)
    }

    pub fn wake_count(&self) -> u64 {
        self.inner.wake_count.lock().map(|g| *g).unwrap_or(0)
    }
}

/// Future returned by `TxSeenSignal::wait_for`.
pub struct TxSeenWait {
    waiter: Arc<WaiterShared>,
}

impl TxSeenWait {
    /// Manually expire this waiter (used by drivers/tests when a timeout fires);
    /// mirrors the JS `onTimeout` self-cleanup path.
    pub fn expire(&self) {
        if let Some(inner) = self.waiter.inner.upgrade() {
            inner.remove_waiter(&self.waiter.key, &self.waiter);
        }
        self.waiter.resolve(false);
    }
}

// Like JS: a pending waiter stays registered until notify/timeout; dropping the
// future does not cancel the registration.

impl Future for TxSeenWait {
    type Output = bool;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<bool> {
        let mut st = match self.waiter.state.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if let Some(v) = st.ready {
            let timer = st.timer.take();
            drop(st);
            if let Some(h) = timer {
                self.waiter.driver.clear_timeout(h);
            }
            return Poll::Ready(v);
        }
        st.waker = Some(cx.waker().clone());
        Poll::Pending
    }
}

/// Deterministic manual timeout driver for tests.
#[derive(Default)]
pub struct ManualTimeoutDriver {
    next: Mutex<u64>,
    timers: Mutex<HashMap<u64, (f64, Box<dyn FnOnce() + Send>)>>,
    cleared: Mutex<Vec<u64>>,
}

impl ManualTimeoutDriver {
    pub fn new() -> Self {
        Self::default()
    }

    /// Fire every currently scheduled timer with `delay <= max_delay_ms` in
    /// registration order (deterministic). Returns fired handles.
    pub fn fire_due(&self, max_delay_ms: f64) -> Vec<u64> {
        let mut due: Vec<(u64, f64, Box<dyn FnOnce() + Send>)> = Vec::new();
        {
            let mut timers = match self.timers.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            let handles: Vec<u64> = timers.keys().copied().collect();
            let mut sorted = handles;
            sorted.sort_unstable();
            for h in sorted {
                if let Some((delay, _)) = timers.get(&h) {
                    if *delay <= max_delay_ms {
                        if let Some((d, cb)) = timers.remove(&h) {
                            due.push((h, d, cb));
                        }
                    }
                }
            }
        }
        let mut fired = Vec::new();
        for (h, _, cb) in due {
            cb();
            fired.push(h);
        }
        fired
    }

    pub fn pending_timers(&self) -> usize {
        self.timers.lock().map(|g| g.len()).unwrap_or(0)
    }

    pub fn cleared(&self) -> Vec<u64> {
        self.cleared.lock().map(|g| g.clone()).unwrap_or_default()
    }
}

impl TimeoutDriver for ManualTimeoutDriver {
    fn set_timeout(&self, delay_ms: f64, callback: Box<dyn FnOnce() + Send>) -> u64 {
        let h = {
            let mut n = match self.next.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            *n += 1;
            *n
        };
        if let Ok(mut timers) = self.timers.lock() {
            timers.insert(h, (delay_ms, callback));
        }
        h
    }

    fn clear_timeout(&self, handle: u64) {
        if let Ok(mut timers) = self.timers.lock() {
            timers.remove(&handle);
        }
        if let Ok(mut c) = self.cleared.lock() {
            c.push(handle);
        }
    }
}
