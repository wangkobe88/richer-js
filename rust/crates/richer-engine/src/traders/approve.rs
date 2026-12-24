//! Pre-approve in-flight table + `_awaitApproveReceipt` (traders-live §4.2.5).

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Condvar, Mutex};

use crate::r#abstract::live::adapters::{ChainRpc, TxReceipt};
use crate::traders::receipt::{await_receipt, ReceiptRuntime};

/// Background pre-approve promise equivalent (JS `_approveInFlight` Map value):
/// awaiting/joining waits for the job to finish; background errors are
/// swallowed by the runner (sell path only awaits completion).
#[derive(Default)]
pub struct PreApproveJob {
    done: Mutex<bool>,
    cv: Condvar,
}

impl PreApproveJob {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }
    pub fn finish(&self) {
        if let Ok(mut g) = self.done.lock() {
            *g = true;
        }
        self.cv.notify_all();
    }
    pub fn wait_done(&self) {
        let mut g = match self.done.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        while !*g {
            g = match self.cv.wait(g) {
                Ok(v) => v,
                Err(p) => p.into_inner(),
            };
        }
    }
    pub fn is_done(&self) -> bool {
        self.done.lock().map(|g| *g).unwrap_or(false)
    }
}

#[derive(Default)]
pub struct PreApproveTracker {
    in_flight: Mutex<HashSet<String>>,
    jobs: Mutex<HashMap<String, Arc<PreApproveJob>>>,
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
        let generic = self
            .in_flight
            .lock()
            .map(|g| g.contains(&k))
            .unwrap_or(false);
        if generic {
            return true;
        }
        self.jobs
            .lock()
            .map(|g| g.contains_key(&k))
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

    /// Atomically register a background grant job. Returns `(true, job)` when
    /// this caller owns a new job; `(false, existing)` when an in-flight job
    /// for the same `(token, spender)` already exists (join same promise).
    pub fn begin_job(&self, token_address: &str, spender: &str) -> (bool, Arc<PreApproveJob>) {
        let k = Self::key(token_address, spender);
        let mut g = match self.jobs.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if let Some(existing) = g.get(&k) {
            return (false, existing.clone());
        }
        let job = PreApproveJob::new();
        g.insert(k, job.clone());
        (true, job)
    }

    pub fn finish_job(&self, token_address: &str, spender: &str, job: &Arc<PreApproveJob>) {
        let k = Self::key(token_address, spender);
        let mut g = match self.jobs.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let is_current = g
            .get(&k)
            .map(|cur| Arc::ptr_eq(cur, job))
            .unwrap_or(false);
        if is_current {
            // Mark done + notify while still holding the map lock so a join
            // racing with cleanup can never observe "no job" before done.
            g.remove(&k);
            job.finish();
        }
    }

    /// JS sell-path `await inflightApprove`: wait until any in-flight job for
    /// `(token, spender)` completes. Returns true when a job was joined.
    pub fn wait_job(&self, token_address: &str, spender: &str) -> bool {
        let k = Self::key(token_address, spender);
        let job = self
            .jobs
            .lock()
            .ok()
            .and_then(|g| g.get(&k).cloned());
        match job {
            Some(j) => {
                j.wait_done();
                true
            }
            None => false,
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
