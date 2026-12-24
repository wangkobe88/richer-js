//! `FastLegacyNonceManager` (traders-live §4.3): shared pending nonce cache
//! with synchronous delta capture and explicit-gas legacy signing.
//!
//! JS concurrency invariant:
//! `const noncePromise = this.getNonce('pending'); this.increment(); const nonce = await noncePromise;`
//! `get_nonce_pending_start` captures `delta` synchronously and returns the
//! pending handle; callers increment before resolving.

use std::sync::{Arc, Mutex};

use crate::r#abstract::live::adapters::{
    ChainRpc, LegacyTx, LiveClock, PendingNonce, RpcError, TxResponse, Wallet,
};
use crate::traders::uint::U256;

pub type StageHook = Arc<dyn Fn(&str, f64) + Send + Sync>;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct SendTxRequest {
    pub to: Option<String>,
    pub value: Option<U256>,
    pub data: Option<Vec<u8>>,
    pub gas_limit: Option<U256>,
    pub gas_price: Option<U256>,
}

struct NonceState {
    base: Option<Arc<dyn PendingNonce>>,
    delta: u64,
}

pub struct FastLegacyNonceManager {
    wallet: Arc<dyn Wallet>,
    provider: Arc<dyn ChainRpc>,
    clock: Arc<dyn LiveClock>,
    chain_id: u64,
    state: Mutex<NonceState>,
    stage_hook: Mutex<Option<StageHook>>,
}

impl FastLegacyNonceManager {
    pub fn new(
        wallet: Arc<dyn Wallet>,
        provider: Arc<dyn ChainRpc>,
        clock: Arc<dyn LiveClock>,
        chain_id: f64,
    ) -> Result<Self, String> {
        let cid = chain_id;
        if !cid.is_finite() || cid <= 0.0 {
            return Err(format!(
                "FastLegacyNonceManager 缺有效 chainId: {}",
                richer_core::js::js_number_to_string(chain_id)
            ));
        }
        Ok(Self {
            wallet,
            provider,
            clock,
            chain_id: cid as u64,
            state: Mutex::new(NonceState {
                base: None,
                delta: 0,
            }),
            stage_hook: Mutex::new(None),
        })
    }

    pub fn chain_id(&self) -> u64 {
        self.chain_id
    }

    pub fn wallet(&self) -> &Arc<dyn Wallet> {
        &self.wallet
    }

    fn emit_stage(&self, stage: &str) {
        let hook = self
            .stage_hook
            .lock()
            .ok()
            .and_then(|g| g.as_ref().cloned());
        if let Some(h) = hook {
            let at = self.clock.now_ms();
            h(stage, at);
        }
    }

    pub fn set_stage_hook(&self, hook: Option<StageHook>) {
        if let Ok(mut g) = self.stage_hook.lock() {
            *g = hook;
        }
    }

    /// `getNonce('pending')` synchronous form (captures current delta, does
    /// **not** increment).
    pub fn get_nonce_pending(&self) -> Result<u64, String> {
        let (delta, task) = self.capture_pending_start();
        match self.resolve_pending(delta, &task) {
            Ok(n) => Ok(n),
            Err(first_err) => {
                // Mirror JS `prefetchPendingNonce().catch(clear)` semantics: a
                // stale rejected base is dropped and retried once so the next
                // pending lookup succeeds against a fresh base once RPC is back.
                let fresh = self.refresh_failed_base(&task);
                self.resolve_pending(delta, &fresh).map_err(|_| first_err)
            }
        }
    }

    /// Internal: ensure a pending-nonce base task exists and return `(delta, task)`
    /// without consuming a nonce. Caller holds no lock.
    fn capture_pending_start(&self) -> (u64, Arc<dyn PendingNonce>) {
        let mut st = match self.state.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if st.base.is_none() {
            st.base = Some(self.wallet.begin_pending_nonce());
        }
        let delta = st.delta;
        let task = match st.base.as_ref() {
            Some(t) => t.clone(),
            None => self.wallet.begin_pending_nonce(),
        };
        (delta, task)
    }

    /// Atomic JS pattern `const noncePromise = getNonce('pending'); increment();`:
    /// reads/creates the cached base task, captures `delta` and increments it
    /// inside the same mutex critical section. Concurrent callers therefore
    /// never observe the same delta.
    pub fn allocate_pending_start(&self) -> (u64, Arc<dyn PendingNonce>) {
        let mut st = match self.state.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if st.base.is_none() {
            st.base = Some(self.wallet.begin_pending_nonce());
        }
        let delta = st.delta;
        st.delta = st.delta.saturating_add(1);
        let task = match st.base.as_ref() {
            Some(t) => t.clone(),
            None => self.wallet.begin_pending_nonce(),
        };
        (delta, task)
    }

    /// Backwards-compatible name: atomically allocates the next pending nonce
    /// slot (same contract as JS `getNonce('pending')` + `increment()`).
    pub fn get_nonce_pending_start(&self) -> (u64, Arc<dyn PendingNonce>) {
        self.allocate_pending_start()
    }

    pub fn resolve_pending(
        &self,
        delta: u64,
        task: &Arc<dyn PendingNonce>,
    ) -> Result<u64, String> {
        match task.wait() {
            Ok(base) => match base.checked_add(delta) {
                Some(v) => Ok(v),
                None => Err("pending nonce overflow".to_string()),
            },
            Err(err) => {
                if let Ok(mut st) = self.state.lock() {
                    if let Some(cur) = st.base.as_ref() {
                        if Arc::ptr_eq(cur, task) {
                            st.base = None;
                        }
                    }
                }
                Err(err)
            }
        }
    }

    /// Replace a failed base task with a fresh one if it is still current.
    /// Used by `send_transaction` to mirror JS `prefetchPendingNonce().catch`
    /// clearing the cached rejected promise before the next allocation.
    fn refresh_failed_base(&self, failed: &Arc<dyn PendingNonce>) -> Arc<dyn PendingNonce> {
        let mut st = match self.state.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let still_failed = st
            .base
            .as_ref()
            .map(|cur| Arc::ptr_eq(cur, failed))
            .unwrap_or(true);
        if still_failed {
            st.base = Some(self.wallet.begin_pending_nonce());
        }
        match st.base.as_ref() {
            Some(t) => t.clone(),
            None => self.wallet.begin_pending_nonce(),
        }
    }

    pub fn get_nonce(&self, block_tag: &str) -> Result<u64, String> {
        if block_tag == "pending" {
            self.get_nonce_pending()
        } else {
            self.wallet.get_nonce(block_tag)
        }
    }

    pub fn increment(&self) {
        if let Ok(mut st) = self.state.lock() {
            st.delta = st.delta.saturating_add(1);
        }
    }

    pub fn reset(&self) {
        if let Ok(mut st) = self.state.lock() {
            st.delta = 0;
            st.base = None;
        }
    }

    /// LAT-8: start pending nonce prefetch (idempotent; failures clear cache
    /// when observed by a later resolver).
    pub fn prefetch_pending_nonce(&self) {
        let mut st = match self.state.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if st.base.is_some() {
            return;
        }
        st.base = Some(self.wallet.begin_pending_nonce());
    }

    /// `sendTransaction(tx)` — explicit gasLimit/gasPrice required; validates
    /// `to` before allocating a nonce.
    pub fn send_transaction(&self, tx: &SendTxRequest) -> Result<TxResponse, RpcError> {
        if tx.gas_limit.is_none() || tx.gas_price.is_none() {
            return Err(RpcError::new(
                "FastLegacyNonceManager 要求显式 gasLimit/gasPrice（拒绝隐式 RPC 填充）",
            ));
        }
        let to = match tx.to.as_ref().filter(|s| !s.is_empty()) {
            Some(t) => t.clone(),
            None => return Err(RpcError::new("FastLegacyNonceManager 缺 to 地址")),
        };
        // Atomic capture+reserve: same critical section as JS
        // `getNonce('pending'); increment();` (no await between).
        let (delta, task) = self.allocate_pending_start();
        let nonce = match self.resolve_pending(delta, &task) {
            Ok(n) => n,
            Err(first_err) => {
                // Cached prefetch/pending base rejected before this send was
                // allocated: JS's `.catch` clears it so the send retries with a
                // fresh base. Reuse the already-reserved delta (do not consume
                // a second slot).
                let fresh = self.refresh_failed_base(&task);
                match self.resolve_pending(delta, &fresh) {
                    Ok(n) => n,
                    Err(_) => return Err(RpcError::new(first_err)),
                }
            }
        };
        self.emit_stage("nonceReady");
        let gas_price = tx.gas_price.unwrap_or(U256::ZERO);
        let gas_limit = tx.gas_limit.unwrap_or(U256::ZERO);
        let raw_tx = LegacyTx {
            chain_id: self.chain_id,
            nonce,
            gas_price,
            gas_limit,
            to,
            value: tx.value.unwrap_or(U256::ZERO),
            data: tx.data.clone().unwrap_or_default(),
        };
        let raw = self
            .wallet
            .sign_legacy_tx(&raw_tx)
            .map_err(RpcError::new)?;
        self.emit_stage("signed");
        let resp = self.provider.broadcast_raw_transaction(&raw)?;
        self.emit_stage("broadcasted");
        Ok(resp)
    }

    /// Construct the exact legacy raw tx object sans signing (useful for
    /// adapters/tests).
    pub fn build_legacy_tx(&self, nonce: u64, tx: &SendTxRequest) -> LegacyTx {
        LegacyTx {
            chain_id: self.chain_id,
            nonce,
            gas_price: tx.gas_price.unwrap_or(U256::ZERO),
            gas_limit: tx.gas_limit.unwrap_or(U256::ZERO),
            to: tx.to.clone().unwrap_or_default(),
            value: tx.value.unwrap_or(U256::ZERO),
            data: tx.data.clone().unwrap_or_default(),
        }
    }
}
