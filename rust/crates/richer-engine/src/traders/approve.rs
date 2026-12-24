//! Pre-approve in-flight table + `_awaitApproveReceipt` (traders-live §4.2.5).

use std::collections::HashSet;
use std::sync::Mutex;

use crate::r#abstract::live::adapters::{ChainRpc, TxReceipt};
use crate::traders::receipt::{await_receipt, ReceiptRuntime};

#[derive(Default)]
pub struct PreApproveTracker {
    in_flight: Mutex<HashSet<String>>,
}

impl PreApproveTracker {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn key(token_address: &str, spender: &str) -> String {
        format!(
            "{}|{}",
            token_address.to_lowercase(),
            spender.to_lowercase()
        )
    }
    pub fn is_in_flight(&self, token_address: &str, spender: &str) -> bool {
        let k = Self::key(token_address, spender);
        self.in_flight
            .lock()
            .map(|g| g.contains(&k))
            .unwrap_or(false)
    }
    /// Returns true when this call inserted the key (owner); false = join.
    pub fn begin(&self, token_address: &str, spender: &str) -> bool {
        let k = Self::key(token_address, spender);
        self.in_flight
            .lock()
            .map(|mut g| g.insert(k))
            .unwrap_or(false)
    }
    pub fn end(&self, token_address: &str, spender: &str) {
        let k = Self::key(token_address, spender);
        if let Ok(mut g) = self.in_flight.lock() {
            g.remove(&k);
        }
    }
}

/// `_awaitApproveReceipt(tx, label)`:
/// short-poll `getTransactionReceipt` (RPC errors propagate uncaught; status
/// != 1 throws reverted); window expiry falls back to `await_receipt`.
pub fn await_approve_receipt(
    provider: &dyn ChainRpc,
    runtime: &mut ReceiptRuntime<'_>,
    tx_hash: &str,
    label: &str,
) -> Result<TxReceipt, String> {
    let interval = runtime.tunables.approve_receipt_poll_ms;
    let max_ms = runtime.tunables.approve_receipt_poll_max_ms;
    let deadline = runtime.clock.now_ms() + max_ms;
    while runtime.clock.now_ms() < deadline {
        match provider.get_transaction_receipt(tx_hash) {
            Ok(Some(r)) => {
                if r.status != Some(1) {
                    return Err(format!("{}链上执行失败(reverted): {}", label, tx_hash));
                }
                return Ok(r);
            }
            Ok(None) => {}
            Err(err) => return Err(err.message),
        }
        runtime.clock.sleep_ms(interval);
    }
    await_receipt(runtime, tx_hash, label)
}
