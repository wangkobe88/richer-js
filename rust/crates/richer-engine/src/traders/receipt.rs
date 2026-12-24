//! Live receipt waiting (`_awaitReceipt` / `_receiptFastPoll` /
//! `_receiptViaWssSeen`; traders-live §4.7).
//!
//! DIV-M5-LIVE-002 (Rust safety contract): `_receiptViaWssSeen` MUST catch
//! `getTransactionReceipt` errors, log a warning and fall back to
//! `waitForTransaction` (never reject / reset / resend). The sequential
//! deterministic race below models `Promise.race([fastPath, wssPath, wait])`
//! over the injected virtual clock (no real sleep).

use crate::r#abstract::live::adapters::{ChainRpc, LiveClock, TxReceipt, TxSeenSource};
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
    while clock.now_ms() - t0 < max_ms {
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
        clock.sleep_ms(interval_ms);
    }
    None
}

#[derive(Debug, Clone, PartialEq)]
pub enum WssReceiptOutcome {
    Receipt(TxReceipt),
    /// `seen == false` or poll window expired → perpetual pending.
    Pending,
    /// DIV-M5-LIVE-002: caught RPC error → fall back to waitForTransaction.
    FallbackAfterError,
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
    let t0 = clock.now_ms();
    let deadline = t0 + max_ms;
    while clock.now_ms() < deadline {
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
                // DIV-M5-LIVE-002: never reject / reset / resend.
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
        clock.sleep_ms(interval_ms);
    }
    WssReceiptOutcome::Pending
}

/// `_awaitReceipt(tx, label)` with DIV-M5-LIVE-002 safety fallback.
pub fn await_receipt(
    runtime: &mut ReceiptRuntime<'_>,
    tx_hash: &str,
    label: &str,
) -> Result<TxReceipt, String> {
    let timeout_ms = runtime.tunables.tx_wait_timeout_ms;
    let mut receipt: Option<TxReceipt> = None;

    // 1) WSS fast path (only when TxSeenSource is injected).
    let mut wss_fallback_after_error = false;
    if let Some(seen_src) = runtime.tx_seen {
        match receipt_via_wss_seen(
            runtime.provider,
            seen_src,
            runtime.clock,
            tx_hash,
            timeout_ms,
            runtime.tunables.seen_receipt_poll_ms,
            runtime.tunables.seen_receipt_poll_max_ms,
            runtime.emit,
        ) {
            WssReceiptOutcome::Receipt(r) => receipt = Some(r),
            WssReceiptOutcome::Pending => {}
            WssReceiptOutcome::FallbackAfterError => wss_fallback_after_error = true,
        }
    }

    // 2) Broadcast fast poll (120ms), skipped when WSS error arm yielded.
    if receipt.is_none() && !wss_fallback_after_error {
        let fast_max = if runtime.tunables.fast_receipt_poll_max_ms < timeout_ms {
            runtime.tunables.fast_receipt_poll_max_ms
        } else {
            timeout_ms
        };
        receipt = receipt_fast_poll(
            runtime.provider,
            runtime.clock,
            tx_hash,
            runtime.tunables.fast_receipt_poll_ms,
            fast_max,
            runtime.emit,
        );
    }

    // 3) waitForTransaction(hash, 1, timeoutMs), timeout recheck semantics.
    if receipt.is_none() {
        match runtime
            .provider
            .wait_for_transaction(tx_hash, 1, timeout_ms)
        {
            Ok(r) => receipt = Some(r),
            Err(err) => {
                if !err.is_timeout_err() {
                    return Err(err.message);
                }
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
                        receipt = Some(r);
                    }
                    Ok(None) => {
                        (runtime.on_reset)();
                        let secs = timeout_ms / 1000.0;
                        return Err(format!(
                            "{}确认超时({}s)，txHash={} —— 请人工核查链上终态（已停止等待，未重发防双买）",
                            label,
                            richer_core::js::js_number_to_string(secs),
                            tx_hash
                        ));
                    }
                    Err(recheck_err) => return Err(recheck_err.message),
                }
            }
        }
    }

    let r = match receipt {
        Some(r) => r,
        None => return Err(format!("{}确认超时（未取得回执）", label)),
    };
    if r.status != Some(1) {
        return Err(format!("{}链上执行失败(reverted): {}", label, tx_hash));
    }
    Ok(r)
}
