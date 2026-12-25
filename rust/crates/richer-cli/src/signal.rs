//! Process signal handling for graceful shutdown (SIGINT / SIGTERM).
//!
//! Platform support: Unix (Linux / macOS). On non-Unix targets
//! [`install`] returns an explicit runtime error; the CLI logs a warning and
//! continues (long-running engine still stops gracefully via
//! `--max-runtime-ms` / normal completion).
//!
//! Safety / async-signal-safety contract:
//! - All `unsafe` FFI lives in this module. The handler only executes
//!   lock-free atomic operations (`AtomicI32` / `AtomicUsize`) and, on a
//!   second signal, POSIX async-signal-safe `libc::_exit`. It never allocates,
//!   locks, logs, formats, unwinds or calls into Rust user code.
//! - The first SIGINT/SIGTERM records the signal number; callers poll
//!   [`current_stop_signal`] and stop gracefully. A second signal (while the
//!   graceful stop is still in progress) forces immediate exit with POSIX
//!   convention `128 + signal` (SIGINT=130, SIGTERM=143).
//! - `unsafe` blocks are limited to `libc::sigaction` / `sigemptyset` /
//!   `_exit` with comments stating their preconditions.
//!
//! Reference: JS `src/run-engine.js` / `main.js` register SIGINT/SIGTERM and
//! call `engine.stop()` then exit 0. On a single signal the Rust CLI mirrors
//! that (graceful `engine.stop()` -> lock release -> status `stopped` -> exit
//! 0). Force exit on a second signal is a deliberate Rust extension (JS does
//! not force-exit; Node simply re-enters the handler).

use std::sync::atomic::{AtomicBool, AtomicI32, AtomicUsize, Ordering};

/// Signal that requested a graceful stop.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopSignal {
    SigInt,
    SigTerm,
}

impl StopSignal {
    pub const fn name(self) -> &'static str {
        match self {
            StopSignal::SigInt => "SIGINT",
            StopSignal::SigTerm => "SIGTERM",
        }
    }

    /// POSIX signal number (SIGINT=2, SIGTERM=15 on Linux and macOS).
    pub const fn number(self) -> i32 {
        match self {
            StopSignal::SigInt => 2,
            StopSignal::SigTerm => 15,
        }
    }

    pub const fn from_number(sig: i32) -> Option<Self> {
        match sig {
            2 => Some(StopSignal::SigInt),
            15 => Some(StopSignal::SigTerm),
            _ => None,
        }
    }

    /// Exit code used when a second signal forces immediate termination
    /// (POSIX shell convention `128 + signo`).
    pub const fn forced_exit_code(self) -> i32 {
        128 + self.number()
    }
}

/// Signal number captured by the handler (0 = none).
static RECEIVED_SIGNAL: AtomicI32 = AtomicI32::new(0);
/// SIG-safe stop flag (written after `RECEIVED_SIGNAL` on the first signal).
static STOP_REQUESTED: AtomicBool = AtomicBool::new(false);
/// Number of handled signals received in this process (first = graceful
/// stop request, second = force exit).
static SIGNAL_COUNT: AtomicUsize = AtomicUsize::new(0);

/// Signal recorded by the handler, if any. Lock-free read, safe from any
/// thread / polling loop; remains set until the [`SignalGuard`] is dropped.
pub fn current_stop_signal() -> Option<StopSignal> {
    if !STOP_REQUESTED.load(Ordering::SeqCst) {
        return None;
    }
    StopSignal::from_number(RECEIVED_SIGNAL.load(Ordering::SeqCst))
}

#[cfg(unix)]
mod unix {
    use super::*;

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub(super) enum SignalAction {
        /// First signal: record it and let the polling loop stop gracefully.
        RecordFirst,
        /// Second signal while graceful stop is running: terminate at once.
        ForceExit,
    }

    #[inline]
    pub(super) const fn next_signal_action(previous_count: usize) -> SignalAction {
        if previous_count == 0 {
            SignalAction::RecordFirst
        } else {
            SignalAction::ForceExit
        }
    }

    /// Async-signal-safe handler: only lock-free atomics (+ `_exit` on the
    /// second signal). No allocation, locks, logging or formatting.
    extern "C" fn handle_signal(sig: libc::c_int) {
        let previous = SIGNAL_COUNT.fetch_add(1, Ordering::SeqCst);
        match next_signal_action(previous) {
            SignalAction::RecordFirst => {
                // First writer wins; first signal in normal use is unique.
                // Store the signal first, then publish the stop flag.
                RECEIVED_SIGNAL.store(sig, Ordering::SeqCst);
                STOP_REQUESTED.store(true, Ordering::SeqCst);
            }
            SignalAction::ForceExit => {
                // SAFETY: `libc::_exit` is async-signal-safe (POSIX) and
                // terminates the process immediately without running atexit
                // handlers or unwinding. `128 + sig` is the conventional
                // "terminated by signal" exit status.
                unsafe {
                    libc::_exit(128 + sig);
                }
            }
        }
    }

    /// Restores previous handlers and clears signal state when dropped.
    pub struct SignalGuard {
        prev_int: libc::sigaction,
        prev_term: libc::sigaction,
    }

    /// Install SIGINT/SIGTERM handlers. Idempotent in effect (a second call
    /// saves the current handlers — including ours — as the previous ones;
    /// callers normally install once at process startup).
    pub fn install() -> Result<SignalGuard, String> {
        RECEIVED_SIGNAL.store(0, Ordering::SeqCst);
        STOP_REQUESTED.store(false, Ordering::SeqCst);
        SIGNAL_COUNT.store(0, Ordering::SeqCst);
        // SAFETY: `sigaction` is a POD C struct; all-zero is a valid initial
        // value and every field we rely on is overwritten before use.
        let mut action: libc::sigaction = unsafe { std::mem::zeroed() };
        action.sa_sigaction = handle_signal as *const () as usize;
        // SAFETY: `action.sa_mask` is a valid, initialized sigset_t; the
        // handler is a bare `extern "C" fn(i32)` (no captures, async-signal-
        // safe) and `sigemptyset` only writes the mask.
        let empty_res = unsafe { libc::sigemptyset(&mut action.sa_mask) };
        if empty_res != 0 {
            let err = std::io::Error::last_os_error();
            return Err(format!("sigemptyset 失败: {err}"));
        }
        action.sa_flags = libc::SA_RESTART;
        // SAFETY: POD C structs; filled by the successful `sigaction` calls
        // below before being stored in `SignalGuard`.
        let mut prev_int: libc::sigaction = unsafe { std::mem::zeroed() };
        let mut prev_term: libc::sigaction = unsafe { std::mem::zeroed() };
        // SAFETY: `action` is fully initialized above with a static FFI-safe
        // handler and `prev_int` is a valid out-pointer for the previous
        // action. All error formatting happens outside this `unsafe` block.
        let int_res = unsafe { libc::sigaction(libc::SIGINT, &action, &mut prev_int) };
        if int_res != 0 {
            let err = std::io::Error::last_os_error();
            return Err(format!("sigaction(SIGINT) 失败: {err}"));
        }
        // SAFETY: same as SIGINT above; `prev_term` receives the previous
        // SIGTERM action.
        let term_res = unsafe { libc::sigaction(libc::SIGTERM, &action, &mut prev_term) };
        if term_res != 0 {
            let err = std::io::Error::last_os_error();
            // Roll back SIGINT so a partial install does not change process
            // behavior while returning an error.
            // SAFETY: `prev_int` was filled by the successful SIGINT
            // `sigaction` call above and is a valid previous action.
            unsafe {
                libc::sigaction(libc::SIGINT, &prev_int, std::ptr::null_mut());
            }
            RECEIVED_SIGNAL.store(0, Ordering::SeqCst);
            STOP_REQUESTED.store(false, Ordering::SeqCst);
            SIGNAL_COUNT.store(0, Ordering::SeqCst);
            return Err(format!("sigaction(SIGTERM) 失败: {err}"));
        }
        Ok(SignalGuard { prev_int, prev_term })
    }

    impl Drop for SignalGuard {
        fn drop(&mut self) {
            // SAFETY: both saved `sigaction` structs came from successful
            // `sigaction` calls in `install`; restoring them is well-defined.
            unsafe {
                libc::sigaction(libc::SIGINT, &self.prev_int, std::ptr::null_mut());
                libc::sigaction(libc::SIGTERM, &self.prev_term, std::ptr::null_mut());
            }
            RECEIVED_SIGNAL.store(0, Ordering::SeqCst);
            STOP_REQUESTED.store(false, Ordering::SeqCst);
            SIGNAL_COUNT.store(0, Ordering::SeqCst);
        }
    }

    #[cfg(test)]
    pub(super) fn reset_state_for_tests() {
        RECEIVED_SIGNAL.store(0, Ordering::SeqCst);
        STOP_REQUESTED.store(false, Ordering::SeqCst);
        SIGNAL_COUNT.store(0, Ordering::SeqCst);
    }

    #[cfg(test)]
    pub(super) fn invoke_handler(sig: libc::c_int) {
        handle_signal(sig);
    }
}

#[cfg(unix)]
pub use unix::{install, SignalGuard};

#[cfg(not(unix))]
pub struct SignalGuard;

/// Non-Unix: graceful signal handling is explicitly unsupported at runtime.
/// The CLI prints this reason once and continues running (engine stop still
/// works via `--max-runtime-ms` / normal exit).
#[cfg(not(unix))]
pub fn install() -> Result<SignalGuard, String> {
    Err(
        "SIGINT/SIGTERM 优雅退出仅支持 Unix 平台（Linux/macOS）；当前平台请使用 --max-runtime-ms 到点优雅停止"
            .to_string(),
    )
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::Mutex;

    static TEST_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn stop_signal_names_numbers_and_forced_exit_codes() {
        assert_eq!(StopSignal::SigInt.name(), "SIGINT");
        assert_eq!(StopSignal::SigTerm.name(), "SIGTERM");
        assert_eq!(StopSignal::SigInt.number(), 2);
        assert_eq!(StopSignal::SigTerm.number(), 15);
        assert_eq!(StopSignal::from_number(2), Some(StopSignal::SigInt));
        assert_eq!(StopSignal::from_number(15), Some(StopSignal::SigTerm));
        assert_eq!(StopSignal::from_number(9), None);
        assert_eq!(StopSignal::from_number(0), None);
        assert_eq!(StopSignal::SigInt.forced_exit_code(), 130);
        assert_eq!(StopSignal::SigTerm.forced_exit_code(), 143);
    }

    #[test]
    fn first_signal_records_and_is_idempotent_until_second_signal() {
        let _g = TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        unix::reset_state_for_tests();
        assert_eq!(current_stop_signal(), None);
        unix::invoke_handler(libc::SIGINT);
        assert_eq!(current_stop_signal(), Some(StopSignal::SigInt));
        // Repeated polling is stable (no consumption / no state mutation).
        assert_eq!(current_stop_signal(), Some(StopSignal::SigInt));
        assert_eq!(current_stop_signal(), Some(StopSignal::SigInt));
        unix::reset_state_for_tests();
        assert_eq!(current_stop_signal(), None);
    }

    #[test]
    fn sigterm_is_recorded_too() {
        let _g = TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        unix::reset_state_for_tests();
        unix::invoke_handler(libc::SIGTERM);
        assert_eq!(current_stop_signal(), Some(StopSignal::SigTerm));
        unix::reset_state_for_tests();
    }

    #[test]
    fn second_signal_action_is_force_exit_first_is_record() {
        // `next_signal_action` is the pure transition used by the handler; the
        // destructive second-signal `_exit` path is tested in a child process
        // (tests/m5_signal_graceful.rs) so it cannot terminate the test runner.
        assert_eq!(
            unix::next_signal_action(0),
            unix::SignalAction::RecordFirst
        );
        assert_eq!(
            unix::next_signal_action(1),
            unix::SignalAction::ForceExit
        );
        assert_eq!(
            unix::next_signal_action(2),
            unix::SignalAction::ForceExit
        );
    }

    #[test]
    fn install_then_drop_restores_and_resets_state() {
        let _g = TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        unix::reset_state_for_tests();
        let guard = install().expect("install signal handlers");
        assert_eq!(current_stop_signal(), None);
        drop(guard);
        assert_eq!(current_stop_signal(), None);
        // A fresh install still works after a previous guard was dropped.
        let guard2 = install().expect("re-install signal handlers");
        drop(guard2);
    }
}
