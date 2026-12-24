//! Live receipt waiting (`_awaitReceipt` / `_receiptFastPoll` /
//! `_receiptViaWssSeen`; traders-live §4.7).
//!
//! DIV-M5-LIVE-002 (Rust safety contract): `_receiptViaWssSeen` MUST catch
//! `getTransactionReceipt` errors, log a warning and keep the arm pending
//! (letting `waitForTransaction` / fastPoll win; never reject / reset /
//! resend).
//!
//! Concurrency model:
//! - `await_receipt` drives a deterministic event-driven race over injected
//!   `LiveClock` + pollable `PendingTxWait` / `PendingSeenWait` handles
//!   (JS `Promise.race([fastPath, wssPath, provider.waitForTransaction(...)])`).
//!   All arms start at `t0`; fastPoll/WSS polling are interleaved on the
//!   virtual clock; timeout fires exactly at `t0 + txWaitTimeoutMs`.
//! - Adapters that only implement the legacy blocking methods use a
//!   deadline-capped deterministic fallback (no overrun past `timeoutMs` via
//!   already-consumed budget; WSS fallback keeps fastPoll alive).
//! - `TxSeenSignalSource` bridges the existing async `crate::tx_seen::TxSeenSignal`
//!   (`waitFor` Future + injected `TimeoutDriver`) to `TxSeenSource`, avoiding
//!   a second WSS fast-receipt interface around the traders.

use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Condvar, Mutex};
use std::task::{Context, Poll, Wake, Waker};

use crate::tx_seen::{TimeoutDriver, TxSeenSignal, TxSeenWait};
use crate::r#abstract::live::adapters::{
    ChainRpc, LiveClock, PendingSeenWait, PendingTxWait, PollSeenWait, TxReceipt, TxSeenSource,
};
use crate::traits::LogLevel;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ReceiptTunables {
    pub tx_wait_timeout_ms: f64,
    pub fast_receipt_poll_ms: f64,
    pub fast_receipt_poll_max_ms: f64,
    pub seen_receipt_poll_ms: f64,
    pub seen_receipt_poll_max_ms: f64,
    pub approve_receipt_poll_ms: f64,
    pub approve_receipt_poll_max_ms: f64,
}

impl Default for ReceiptTunables {
    fn default() -> Self {
        Self {
            tx_wait_timeout_ms: 120_000.0,
            fast_receipt_poll_ms: 120.0,
            fast_receipt_poll_max_ms: 10_000.0,
            seen_receipt_poll_ms: 150.0,
            seen_receipt_poll_max_ms: 10_000.0,
            approve_receipt_poll_ms: 150.0,
            approve_receipt_poll_max_ms: 30_000.0,
        }
    }
}

pub struct ReceiptRuntime<'a> {
    pub provider: &'a dyn ChainRpc,
    pub tx_seen: Option<&'a dyn TxSeenSource>,
    pub clock: &'a dyn LiveClock,
    pub tunables: ReceiptTunables,
    /// `this.signer.reset()` (called on timeout-without-receipt only).
    pub on_reset: &'a dyn Fn(),
    pub emit: &'a mut dyn FnMut(LogLevel, &str),
}

fn status_display(status: Option<i64>) -> String {
    match status {
        Some(v) => v.to_string(),
        None => "null".to_string(),
    }
}

fn timeout_message(label: &str, timeout_ms: f64, tx_hash: &str) -> String {
    let secs = timeout_ms / 1000.0;
    format!(
        "{}确认超时({}s)，txHash={} —— 请人工核查链上终态（已停止等待，未重发防双买）",
        label,
        richer_core::js::js_number_to_string(secs),
        tx_hash
    )
}

/// `_receiptFastPoll(hash, stop)` — returns None when the window expires
/// (JS: perpetual-pending promise yielded to the other race arms).
pub fn receipt_fast_poll(
    provider: &dyn ChainRpc,
    clock: &dyn LiveClock,
    hash: &str,
    interval_ms: f64,
    max_ms: f64,
    emit: &mut dyn FnMut(LogLevel, &str),
) -> Option<TxReceipt> {
    let t0 = clock.now_ms();
    let interval = if interval_ms > 0.0 { interval_ms } else { 0.0 };
    loop {
        if !(clock.now_ms() - t0 < max_ms) {
            return None;
        }
        match provider.get_transaction_receipt(hash) {
            Ok(Some(r)) => {
                let elapsed = clock.now_ms() - t0;
                emit(
                    LogLevel::Info,
                    &format!(
                        "⚡ 快速回执 | 广播→receipt {}ms: {}",
                        richer_core::js::js_number_to_string(elapsed),
                        hash
                    ),
                );
                return Some(r);
            }
            Ok(None) => {}
            Err(_) => {
                // Single RPC error (LB glitch) does not fail the poll.
            }
        }
        if interval <= 0.0 {
            return None;
        }
        // Clamp the sleep to the remaining poll budget so a 120ms interval
        // after a partially-consumed deadline never overshoots `max_ms`.
        let remaining = max_ms - (clock.now_ms() - t0);
        if remaining <= 0.0 {
            return None;
        }
        let sleep_ms = if interval < remaining { interval } else { remaining };
        clock.sleep_ms(sleep_ms);
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum WssReceiptOutcome {
    Receipt(TxReceipt),
    /// `seen == false` or poll window expired → perpetual pending.
    Pending,
    /// DIV-M5-LIVE-002: caught RPC error → arm stays pending, log warning.
    FallbackAfterError,
}

/// Poll receipts after `TxSeenSource::wait_for` has already resolved true
/// (shared by direct `receipt_via_wss_seen` and legacy `await_receipt`).
fn poll_wss_receipt_after_seen(
    provider: &dyn ChainRpc,
    clock: &dyn LiveClock,
    hash: &str,
    interval_ms: f64,
    max_ms: f64,
    emit: &mut dyn FnMut(LogLevel, &str),
) -> WssReceiptOutcome {
    let t0 = clock.now_ms();
    let deadline = t0 + max_ms;
    let interval = if interval_ms > 0.0 { interval_ms } else { 0.0 };
    loop {
        if !(clock.now_ms() < deadline) {
            return WssReceiptOutcome::Pending;
        }
        match provider.get_transaction_receipt(hash) {
            Ok(Some(r)) => {
                let elapsed = clock.now_ms() - t0;
                emit(
                    LogLevel::Info,
                    &format!(
                        "⚡ WSS 快速回执 | seen→receipt {}ms: {}",
                        richer_core::js::js_number_to_string(elapsed),
                        hash
                    ),
                );
                return WssReceiptOutcome::Receipt(r);
            }
            Ok(None) => {}
            Err(err) => {
                emit(
                    LogLevel::Warn,
                    &format!(
                        "⚡ WSS 快速回执轮询异常，回落 waitForTransaction: {}",
                        err.message
                    ),
                );
                return WssReceiptOutcome::FallbackAfterError;
            }
        }
        if interval <= 0.0 {
            return WssReceiptOutcome::Pending;
        }
        let remaining = deadline - clock.now_ms();
        if remaining <= 0.0 {
            return WssReceiptOutcome::Pending;
        }
        let sleep_ms = if interval < remaining { interval } else { remaining };
        clock.sleep_ms(sleep_ms);
    }
}

/// `_receiptViaWssSeen(hash, timeoutMs)` with DIV-M5-LIVE-002 catch.
pub fn receipt_via_wss_seen(
    provider: &dyn ChainRpc,
    tx_seen: &dyn TxSeenSource,
    clock: &dyn LiveClock,
    hash: &str,
    timeout_ms: f64,
    interval_ms: f64,
    max_ms: f64,
    emit: &mut dyn FnMut(LogLevel, &str),
) -> WssReceiptOutcome {
    let seen = tx_seen.wait_for(hash, timeout_ms);
    if !seen {
        return WssReceiptOutcome::Pending;
    }
    poll_wss_receipt_after_seen(provider, clock, hash, interval_ms, max_ms, emit)
}

fn timeout_recheck(
    runtime: &mut ReceiptRuntime<'_>,
    tx_hash: &str,
    label: &str,
    timeout_ms: f64,
) -> Result<TxReceipt, String> {
    match runtime.provider.get_transaction_receipt(tx_hash) {
        Ok(Some(r)) => {
            (runtime.emit)(
                LogLevel::Warn,
                &format!(
                    "{} waitForTransaction 超时但回查已上链: {} status={}",
                    label,
                    tx_hash,
                    status_display(r.status)
                ),
            );
            finish_receipt(r, tx_hash, label)
        }
        Ok(None) => {
            (runtime.on_reset)();
            Err(timeout_message(label, timeout_ms, tx_hash))
        }
        Err(recheck_err) => Err(recheck_err.message),
    }
}

fn finish_receipt(r: TxReceipt, tx_hash: &str, label: &str) -> Result<TxReceipt, String> {
    if r.status != Some(1) {
        return Err(format!("{}链上执行失败(reverted): {}", label, tx_hash));
    }
    Ok(r)
}

/// Legacy deterministic fallback for adapters that only provide blocking
/// methods. Deadlines never sum across arms: each arm receives only the
/// remaining budget; WSS DIV-002 fallback keeps fastPoll active.
fn await_receipt_legacy(
    runtime: &mut ReceiptRuntime<'_>,
    tx_hash: &str,
    label: &str,
) -> Result<TxReceipt, String> {
    let timeout_ms = runtime.tunables.tx_wait_timeout_ms;
    let start = runtime.clock.now_ms();
    let deadline = start + timeout_ms;
    let mut receipt: Option<TxReceipt> = None;

    // 1) WSS seen arm (blocking bridge).
    if receipt.is_none() {
        if let Some(seen_src) = runtime.tx_seen {
            let now = runtime.clock.now_ms();
            let remaining = deadline - now;
            if remaining > 0.0 {
                // Blocking wait is bounded by its own timeout input; pass the
                // remaining budget so already-consumed time is not re-spent.
                let seen_wait_ms = if remaining < timeout_ms { remaining } else { timeout_ms };
                let seen = seen_src.wait_for(tx_hash, seen_wait_ms);
                if seen {
                    let now2 = runtime.clock.now_ms();
                    let rem2 = deadline - now2;
                    if rem2 > 0.0 {
                        let seen_max = runtime
                            .tunables
                            .seen_receipt_poll_max_ms
                            .min(rem2);
                        match poll_wss_receipt_after_seen(
                            runtime.provider,
                            runtime.clock,
                            tx_hash,
                            runtime.tunables.seen_receipt_poll_ms,
                            seen_max,
                            runtime.emit,
                        ) {
                            WssReceiptOutcome::Receipt(r) => receipt = Some(r),
                            WssReceiptOutcome::Pending
                            | WssReceiptOutcome::FallbackAfterError => {}
                        }
                    }
                }
            }
        }
    }

    // 2) Broadcast fast poll (120ms), capped by remaining budget. WSS
    //    fallback does NOT skip this arm (DIV-002 keeps fastPath in race).
    if receipt.is_none() {
        let now = runtime.clock.now_ms();
        let rem = deadline - now;
        if rem > 0.0 {
            let fast_max = runtime.tunables.fast_receipt_poll_max_ms.min(rem);
            if fast_max > 0.0 {
                receipt = receipt_fast_poll(
                    runtime.provider,
                    runtime.clock,
                    tx_hash,
                    runtime.tunables.fast_receipt_poll_ms,
                    fast_max,
                    runtime.emit,
                );
            }
        }
    }

    // 3) waitForTransaction(hash, 1, remaining), timeout recheck semantics.
    if receipt.is_none() {
        let now = runtime.clock.now_ms();
        let rem = deadline - now;
        let wait_ms = if rem > 0.0 { rem } else { 0.0 };
        match runtime
            .provider
            .wait_for_transaction(tx_hash, 1, wait_ms)
        {
            Ok(r) => receipt = Some(r),
            Err(err) => {
                if !err.is_timeout_err() {
                    return Err(err.message);
                }
                return timeout_recheck(runtime, tx_hash, label, timeout_ms);
            }
        }
    }

    match receipt {
        Some(r) => finish_receipt(r, tx_hash, label),
        None => Err(format!("{}确认超时（未取得回执）", label)),
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum WssArmState {
    WaitingSeen,
    Polling { seen_at_ms: f64 },
    PendingForever,
}

struct RaceArms<'a> {
    wait: Arc<dyn PendingTxWait + 'a>,
    seen: Option<Arc<dyn PendingSeenWait + 'a>>,
}

/// Deterministic event-driven `Promise.race` over injected virtual clock and
/// pollable wait handles. All three arms start at `t0`; the overall timeout
/// fires at exactly `t0 + timeoutMs`; arms are cancelled once a winner lands.
fn await_receipt_race(
    runtime: &mut ReceiptRuntime<'_>,
    tx_hash: &str,
    label: &str,
    arms: RaceArms<'_>,
) -> Result<TxReceipt, String> {
    let timeout_ms = runtime.tunables.tx_wait_timeout_ms;
    let timeout_ms = if timeout_ms.is_finite() && timeout_ms > 0.0 {
        timeout_ms
    } else {
        0.0
    };
    let start = runtime.clock.now_ms();
    let deadline = start + timeout_ms;
    let fast_interval = runtime.tunables.fast_receipt_poll_ms;
    let fast_cap = start
        + runtime
            .tunables
            .fast_receipt_poll_max_ms
            .min(timeout_ms);
    let seen_interval = runtime.tunables.seen_receipt_poll_ms;
    let seen_poll_max = runtime.tunables.seen_receipt_poll_max_ms;

    let mut fast_next = start;
    let mut fast_active = fast_cap > start && fast_interval > 0.0;
    let mut wss_state = if arms.seen.is_some() {
        WssArmState::WaitingSeen
    } else {
        WssArmState::PendingForever
    };
    let mut wss_next = start;
    let mut seen_wait_next = start;
    // Fallback polling cadence for WSS seen handles without an explicit wake
    // timestamp (e.g. TxSeenSignal bridge): event wake remains preferred via
    // `next_wake_ms`; otherwise poll periodically until deadline so late seen
    // (> fastPoll window) is still observed.
    let seen_wait_fallback = if seen_interval.is_finite() && seen_interval > 0.0 {
        seen_interval.min(100.0)
    } else {
        100.0
    };

    loop {
        let now = runtime.clock.now_ms();
        if now >= deadline {
            // Overall wait timeout wins at the deadline (unless the wait arm
            // already settled; check it once first for a normal result).
            if let Some(res) = arms.wait.poll_wait() {
                match res {
                    Ok(r) => return finish_receipt(r, tx_hash, label),
                    Err(err) if !err.is_timeout_err() => return Err(err.message),
                    Err(_) => {}
                }
            }
            return timeout_recheck(runtime, tx_hash, label, timeout_ms);
        }

        // 1) waitForTransaction arm (pollable).
        if let Some(res) = arms.wait.poll_wait() {
            match res {
                Ok(r) => return finish_receipt(r, tx_hash, label),
                Err(err) => {
                    if err.is_timeout_err() {
                        return timeout_recheck(runtime, tx_hash, label, timeout_ms);
                    }
                    return Err(err.message);
                }
            }
        }

        // 2) WSS seen arm.
        if let Some(seen_handle) = arms.seen.as_ref() {
            match wss_state {
                WssArmState::WaitingSeen => {
                    if let Some(seen) = seen_handle.poll_seen() {
                        if seen {
                            wss_state = WssArmState::Polling { seen_at_ms: now };
                            wss_next = now;
                        } else {
                            wss_state = WssArmState::PendingForever;
                        }
                    } else if let Some(due) = seen_handle.next_wake_ms() {
                        if due > now {
                            seen_wait_next = due;
                        } else {
                            seen_wait_next = now + seen_wait_fallback;
                        }
                    } else if now >= seen_wait_next {
                        seen_wait_next = now + seen_wait_fallback;
                    }
                }
                WssArmState::Polling { seen_at_ms } => {
                    if now >= wss_next && now - seen_at_ms < seen_poll_max {
                        match runtime.provider.get_transaction_receipt(tx_hash) {
                            Ok(Some(r)) => {
                                let elapsed = now - seen_at_ms;
                                (runtime.emit)(
                                    LogLevel::Info,
                                    &format!(
                                        "⚡ WSS 快速回执 | seen→receipt {}ms: {}",
                                        richer_core::js::js_number_to_string(elapsed),
                                        tx_hash
                                    ),
                                );
                                return finish_receipt(r, tx_hash, label);
                            }
                            Ok(None) => {
                                wss_next = now + seen_interval;
                                if wss_next - seen_at_ms >= seen_poll_max || seen_interval <= 0.0 {
                                    wss_state = WssArmState::PendingForever;
                                }
                            }
                            Err(err) => {
                                // DIV-M5-LIVE-002: log warning once and keep
                                // this arm pending (fast/wait arms continue).
                                (runtime.emit)(
                                    LogLevel::Warn,
                                    &format!(
                                        "⚡ WSS 快速回执轮询异常，回落 waitForTransaction: {}",
                                        err.message
                                    ),
                                );
                                wss_state = WssArmState::PendingForever;
                            }
                        }
                    } else if now - seen_at_ms >= seen_poll_max {
                        wss_state = WssArmState::PendingForever;
                    }
                }
                WssArmState::PendingForever => {}
            }
        }

        // 3) Broadcast fast-poll arm.
        if fast_active && now >= fast_next && now < fast_cap {
            match runtime.provider.get_transaction_receipt(tx_hash) {
                Ok(Some(r)) => {
                    let elapsed = now - start;
                    (runtime.emit)(
                        LogLevel::Info,
                        &format!(
                            "⚡ 快速回执 | 广播→receipt {}ms: {}",
                            richer_core::js::js_number_to_string(elapsed),
                            tx_hash
                        ),
                    );
                    return finish_receipt(r, tx_hash, label);
                }
                Ok(None) | Err(_) => {}
            }
            if fast_interval <= 0.0 {
                fast_active = false;
            } else {
                fast_next = now + fast_interval;
                if fast_next >= fast_cap {
                    fast_active = false;
                }
            }
        }

        // Compute next scheduled wake; never spin and never overshoot deadline.
        let now2 = runtime.clock.now_ms();
        let mut next_at = deadline;
        if fast_active && fast_next < next_at {
            next_at = fast_next;
        }
        if let Some(seen_handle) = arms.seen.as_ref() {
            match wss_state {
                WssArmState::WaitingSeen => {
                    let due = seen_handle
                        .next_wake_ms()
                        .filter(|d| *d > now2)
                        .unwrap_or(seen_wait_next);
                    if due > now2 && due < next_at {
                        next_at = due;
                    }
                }
                WssArmState::Polling { seen_at_ms } => {
                    if wss_next < next_at {
                        next_at = wss_next;
                    }
                    let seen_deadline = seen_at_ms + seen_poll_max;
                    if seen_deadline < next_at {
                        next_at = seen_deadline;
                    }
                }
                WssArmState::PendingForever => {}
            }
        }
        if let Some(due) = arms.wait.next_wake_ms() {
            if due > now2 && due < next_at {
                next_at = due;
            }
        }
        if next_at <= now2 {
            // Immediate arm due at the current virtual time (e.g. WSS seen
            // just became true on this same tick): re-enter without sleeping.
            let immediate_wss = matches!(wss_state, WssArmState::Polling { .. }) && wss_next <= now2;
            let immediate_seen_wait =
                matches!(wss_state, WssArmState::WaitingSeen) && seen_wait_next <= now2;
            let immediate_fast = fast_active && fast_next <= now2;
            if immediate_wss || immediate_seen_wait || immediate_fast {
                continue;
            }
            // No progress possible until the overall deadline.
            if now2 >= deadline {
                continue;
            }
            next_at = deadline;
        }
        if next_at > now2 {
            runtime.clock.sleep_ms(next_at - now2);
        }
    }
}

/// `_awaitReceipt(tx, label)` with DIV-M5-LIVE-002 safety fallback.
pub fn await_receipt(
    runtime: &mut ReceiptRuntime<'_>,
    tx_hash: &str,
    label: &str,
) -> Result<TxReceipt, String> {
    let timeout_ms = runtime.tunables.tx_wait_timeout_ms;

    // Race path requires pollable handles for every active arm. Probe the
    // provider wait handle FIRST: a legacy-only provider (None) must not cause
    // us to create a WSS waiter that would later be dropped and duplicated by
    // the legacy fallback path.
    if let Some(wait_handle) =
        runtime.provider.begin_wait_for_transaction(tx_hash, 1, timeout_ms)
    {
        match runtime.tx_seen {
            None => {
                return await_receipt_race(
                    runtime,
                    tx_hash,
                    label,
                    RaceArms {
                        wait: wait_handle,
                        seen: None,
                    },
                );
            }
            Some(seen_src) => {
                if let Some(seen_handle) = seen_src.begin_wait_for(tx_hash, timeout_ms) {
                    return await_receipt_race(
                        runtime,
                        tx_hash,
                        label,
                        RaceArms {
                            wait: wait_handle,
                            seen: Some(seen_handle),
                        },
                    );
                }
                // Mixed adapter (pollable wait + legacy blocking seen): fall
                // through to legacy below; no seen waiter was created above.
            }
        }
    }
    await_receipt_legacy(runtime, tx_hash, label)
}

// ───────────────────── TxSeenSignal bridge & deterministic handles ─────────────────────

struct SignalWake {
    woken: Mutex<bool>,
    cv: Condvar,
}

impl SignalWake {
    fn new() -> Self {
        Self {
            woken: Mutex::new(false),
            cv: Condvar::new(),
        }
    }
    fn reset(&self) {
        if let Ok(mut g) = self.woken.lock() {
            *g = false;
        }
    }
    fn wait_woken(&self) {
        let mut g = match self.woken.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        while !*g {
            g = match self.cv.wait(g) {
                Ok(v) => v,
                Err(p) => p.into_inner(),
            };
        }
        *g = false;
    }
}

impl Wake for SignalWake {
    fn wake(self: Arc<Self>) {
        self.wake_by_ref();
    }
    fn wake_by_ref(self: &Arc<Self>) {
        if let Ok(mut g) = self.woken.lock() {
            *g = true;
        }
        self.cv.notify_all();
    }
}

fn poll_wait_future(
    fut: &mut Pin<Box<TxSeenWait>>,
    waker: &Waker,
) -> Option<bool> {
    let mut cx = Context::from_waker(waker);
    match fut.as_mut().poll(&mut cx) {
        Poll::Ready(v) => Some(v),
        Poll::Pending => None,
    }
}

/// Bridges `crate::tx_seen::TxSeenSignal` (async `waitFor` Future with an
/// injected `TimeoutDriver`) to the traders' synchronous `TxSeenSource`
/// contract. The host supplies the `TimeoutDriver` (production timer adapter);
/// no wall clock is read here.
#[derive(Clone)]
pub struct TxSeenSignalSource {
    pub signal: TxSeenSignal,
    pub driver: Arc<dyn TimeoutDriver>,
}

impl TxSeenSignalSource {
    pub fn new(signal: TxSeenSignal, driver: Arc<dyn TimeoutDriver>) -> Self {
        Self { signal, driver }
    }
    fn start_wait(&self, tx_hash: &str, timeout_ms: f64) -> (Pin<Box<TxSeenWait>>, Arc<SignalWake>) {
        let wake = Arc::new(SignalWake::new());
        let fut = Box::pin(self.signal.wait_for(tx_hash, timeout_ms, self.driver.clone()));
        (fut, wake)
    }
}

impl TxSeenSource for TxSeenSignalSource {
    fn wait_for(&self, tx_hash: &str, timeout_ms: f64) -> bool {
        let (mut fut, wake) = self.start_wait(tx_hash, timeout_ms);
        let waker = Waker::from(wake.clone());
        loop {
            wake.reset();
            if let Some(v) = poll_wait_future(&mut fut, &waker) {
                return v;
            }
            wake.wait_woken();
        }
    }

    fn begin_wait_for(
        &self,
        tx_hash: &str,
        timeout_ms: f64,
    ) -> Option<Arc<dyn PendingSeenWait>> {
        // Pollable bridge: returns a handle whose `poll_seen` polls the future
        // non-blockingly; callers/wake drivers poll it when woken or at events.
        // The handle also exposes the timeout due so a scheduler can wake.
        let (fut, wake) = self.start_wait(tx_hash, timeout_ms);
        let handle = PollSeenWait::new();
        let due = if timeout_ms.is_finite() && timeout_ms > 0.0 {
            // No clock available in TxSeenSource; leave wake hints to caller.
            None
        } else {
            None
        };
        handle.set_next_wake_ms(due);
        Some(Arc::new(SignalSeenWait {
            future: Mutex::new(Some(fut)),
            wake,
            resolved: handle,
        }))
    }
}

struct SignalSeenWait {
    future: Mutex<Option<Pin<Box<TxSeenWait>>>>,
    wake: Arc<SignalWake>,
    resolved: PollSeenWait,
}

impl PendingSeenWait for SignalSeenWait {
    fn poll_seen(&self) -> Option<bool> {
        if let Some(v) = self.resolved.poll_seen() {
            return Some(v);
        }
        let waker = Waker::from(self.wake.clone());
        let mut guard = match self.future.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if let Some(fut) = guard.as_mut() {
            if let Some(v) = poll_wait_future(fut, &waker) {
                *guard = None;
                self.resolved.resolve(v);
                return Some(v);
            }
        }
        None
    }

    fn next_wake_ms(&self) -> Option<f64> {
        self.resolved.next_wake_ms()
    }
}
