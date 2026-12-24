//! `FastLegacyNonceManager` (traders-live §4.3): shared pending nonce cache
//! with atomic delta reservation and explicit-gas legacy signing.
//!
//! JS concurrency invariant:
//! `const noncePromise = this.getNonce('pending'); this.increment(); const nonce = await noncePromise;`
//! `allocate_pending_start()` (aliased by `get_nonce_pending_start()`) performs
//! capture + increment inside one mutex critical section; no separate
//! `increment()` call is needed or permitted alongside it.
//!
//! Rejection semantics match JS: an in-flight pending-base rejection rejects
//! this call directly (no internal retry); the failed cache entry is cleared
//! so a later call can refetch. A prefetched base that already rejected is
//! dropped before allocation (JS `prefetchPendingNonce().catch` cleanup).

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
        self.resolve_pending(delta, &task)
    }

    /// Ensure a usable pending-nonce base exists (dropping a prefetched base
    /// that already settled with Err, mirroring JS `.catch` clearing) and
    /// return it. Caller holds the state lock.
    fn ensure_base_locked(&self, st: &mut NonceState) -> Arc<dyn PendingNonce> {
        if let Some(cur) = st.base.as_ref() {
            if let Some(Err(_)) = cur.poll_wait() {
                st.base = None;
            }
        }
        if st.base.is_none() {
            st.base = Some(self.wallet.begin_pending_nonce());
        }
        match st.base.as_ref() {
            Some(t) => t.clone(),
            None => self.wallet.begin_pending_nonce(),
        }
    }

    /// Internal: ensure a pending-nonce base task exists and return `(delta, task)`
    /// without consuming a nonce. Caller holds no lock.
    fn capture_pending_start(&self) -> (u64, Arc<dyn PendingNonce>) {
        let mut st = match self.state.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let task = self.ensure_base_locked(&mut st);
        let delta = st.delta;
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
        let task = self.ensure_base_locked(&mut st);
        let delta = st.delta;
        st.delta = st.delta.saturating_add(1);
        (delta, task)
    }

    /// Backwards-compatible alias for [`allocate_pending_start`] (atomic
    /// capture + increment). Do NOT pair with `increment()` — that would
    /// double-consume a nonce.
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

    pub fn get_nonce(&self, block_tag: &str) -> Result<u64, String> {
        if block_tag == "pending" {
            self.get_nonce_pending()
        } else {
            self.wallet.get_nonce(block_tag)
        }
    }

    /// Legacy JS-parity low-level increment (NOT used by `send_transaction` /
    /// `get_nonce_pending_start`, which already increment atomically).
    /// Calling this after either of those double-consumes a nonce.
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
        let task = self.wallet.begin_pending_nonce();
        if matches!(task.poll_wait(), Some(Err(_))) {
            return;
        }
        st.base = Some(task);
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
        // JS `await noncePromise` rejects directly on an in-flight pending
        // base rejection (no internal retry); resolve_pending clears the
        // failed cache entry for the next call.
        let nonce = self
            .resolve_pending(delta, &task)
            .map_err(RpcError::new)?;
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
