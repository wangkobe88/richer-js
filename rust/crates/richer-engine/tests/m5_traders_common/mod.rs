#![allow(dead_code)]
//! Shared zero-DB/zero-network fakes for `tests/m5_traders_*.rs`.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Condvar, Mutex};

use richer_engine::r#abstract::live::adapters::{
    ready_pending_nonce, ChainRpc, FeeData, LegacyTx, LiveClock, ManualLiveClock, PendingNonce,
    PendingSeenWait, PendingTxWait, PureAddressCodec, RecordingLatencySink, RecordingLiveLogger,
    RpcError, TxReceipt, TxRequest, TxResponse, TxSeenSource, Wallet, WalletFactory,
};
use richer_engine::traders::TraderDeps;
use richer_engine::traits::EnvConfig;
use richer_engine::traders::uint::{parse_ether, U256};
use richer_engine::traders::util::{hex_decode, hex_encode_lower};

pub type CallFn = Box<dyn Fn(&str, &[u8]) -> Result<Vec<u8>, RpcError> + Send + Sync>;
pub type BalanceFn = Box<dyn Fn(&str) -> Result<U256, RpcError> + Send + Sync>;
pub type CodeFn = Box<dyn Fn(&str) -> Result<String, RpcError> + Send + Sync>;
pub type EstimateFn = Box<dyn Fn(&TxRequest) -> Result<U256, RpcError> + Send + Sync>;
pub type BroadcastFn = Box<dyn Fn(&[u8]) -> Result<TxResponse, RpcError> + Send + Sync>;
pub type GetTxFn = Box<dyn Fn(&str) -> Result<Option<TxResponse>, RpcError> + Send + Sync>;
pub type ReceiptFn = Box<dyn Fn(&str) -> Result<Option<TxReceipt>, RpcError> + Send + Sync>;
pub type WaitFn =
    Box<dyn Fn(&str, u64, f64) -> Result<TxReceipt, RpcError> + Send + Sync>;

#[derive(Debug, Clone, PartialEq)]
pub enum RpcCall {
    ChainId,
    Balance(String),
    Code(String),
    Call { to: String, data: Vec<u8> },
    FeeData,
    EstimateGas(TxRequest),
    TxCount(String, String),
    Broadcast(Vec<u8>),
    GetTx(String),
    GetReceipt(String),
    Wait(String, u64, f64),
    BlockNumber,
}

pub struct FakeRpc {
    pub calls: Mutex<Vec<RpcCall>>,
    pub on_call: Mutex<Option<CallFn>>,
    pub on_balance: Mutex<Option<BalanceFn>>,
    pub on_code: Mutex<Option<CodeFn>>,
    pub fee_data: Mutex<Result<FeeData, RpcError>>,
    pub on_estimate: Mutex<Option<EstimateFn>>,
    pub tx_count: Mutex<Result<u64, RpcError>>,
    pub on_broadcast: Mutex<Option<BroadcastFn>>,
    pub on_get_tx: Mutex<Option<GetTxFn>>,
    pub on_receipt: Mutex<Option<ReceiptFn>>,
    pub on_wait: Mutex<Option<WaitFn>>,
    pub chain_id: Mutex<U256>,
    pub block_number: Mutex<u64>,
    pub wait_handle: Mutex<Option<Arc<dyn PendingTxWait>>>,
}

impl Default for FakeRpc {
    fn default() -> Self {
        Self {
            calls: Mutex::new(Vec::new()),
            on_call: Mutex::new(None),
            on_balance: Mutex::new(None),
            on_code: Mutex::new(None),
            fee_data: Mutex::new(Ok(FeeData {
                gas_price: Some(U256::from_u64(50_000_000)), // 0.05 gwei
                max_fee_per_gas: None,
                max_priority_fee_per_gas: None,
            })),
            on_estimate: Mutex::new(None),
            tx_count: Mutex::new(Ok(0)),
            on_broadcast: Mutex::new(None),
            on_get_tx: Mutex::new(None),
            on_receipt: Mutex::new(None),
            on_wait: Mutex::new(None),
            chain_id: Mutex::new(U256::from_u64(56)),
            block_number: Mutex::new(100),
            wait_handle: Mutex::new(None),
        }
    }
}

impl FakeRpc {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }
    pub fn set_call(&self, f: CallFn) {
        if let Ok(mut g) = self.on_call.lock() {
            *g = Some(f);
        }
    }
    pub fn set_code(&self, f: CodeFn) {
        if let Ok(mut g) = self.on_code.lock() {
            *g = Some(f);
        }
    }
    pub fn set_balance(&self, f: BalanceFn) {
        if let Ok(mut g) = self.on_balance.lock() {
            *g = Some(f);
        }
    }
    pub fn set_estimate(&self, f: EstimateFn) {
        if let Ok(mut g) = self.on_estimate.lock() {
            *g = Some(f);
        }
    }
    pub fn set_broadcast(&self, f: BroadcastFn) {
        if let Ok(mut g) = self.on_broadcast.lock() {
            *g = Some(f);
        }
    }
    pub fn set_get_tx(&self, f: GetTxFn) {
        if let Ok(mut g) = self.on_get_tx.lock() {
            *g = Some(f);
        }
    }
    pub fn set_receipt(&self, f: ReceiptFn) {
        if let Ok(mut g) = self.on_receipt.lock() {
            *g = Some(f);
        }
    }
    pub fn set_wait(&self, f: WaitFn) {
        if let Ok(mut g) = self.on_wait.lock() {
            *g = Some(f);
        }
    }
    pub fn set_wait_handle(&self, h: Option<Arc<dyn PendingTxWait>>) {
        if let Ok(mut g) = self.wait_handle.lock() {
            *g = h;
        }
    }
    pub fn calls(&self) -> Vec<RpcCall> {
        self.calls.lock().map(|g| g.clone()).unwrap_or_default()
    }
    pub fn count_calls_kind(&self, pred: impl Fn(&RpcCall) -> bool) -> usize {
        self.calls().iter().filter(|c| pred(c)).count()
    }
    pub fn set_fee_data(&self, r: Result<FeeData, RpcError>) {
        if let Ok(mut g) = self.fee_data.lock() {
            *g = r;
        }
    }
    fn record(&self, c: RpcCall) {
        if let Ok(mut g) = self.calls.lock() {
            g.push(c);
        }
    }
}

impl ChainRpc for FakeRpc {
    fn get_chain_id(&self) -> Result<U256, RpcError> {
        self.record(RpcCall::ChainId);
        Ok(self.chain_id.lock().map(|g| *g).unwrap_or(U256::ZERO))
    }
    fn get_balance(&self, addr: &str) -> Result<U256, RpcError> {
        self.record(RpcCall::Balance(addr.to_string()));
        let guard = self.on_balance.lock().unwrap();
        if let Some(f) = guard.as_ref() {
            return f(addr);
        }
        Ok(parse_ether("1").unwrap_or(U256::ZERO))
    }
    fn get_code(&self, addr: &str) -> Result<String, RpcError> {
        self.record(RpcCall::Code(addr.to_string()));
        let guard = self.on_code.lock().unwrap();
        if let Some(f) = guard.as_ref() {
            return f(addr);
        }
        Ok("0x6000".to_string())
    }
    fn call(&self, to: &str, data: &[u8], _block_tag: Option<&str>) -> Result<Vec<u8>, RpcError> {
        self.record(RpcCall::Call {
            to: to.to_string(),
            data: data.to_vec(),
        });
        let guard = self.on_call.lock().unwrap();
        if let Some(f) = guard.as_ref() {
            return f(to, data);
        }
        Ok(Vec::new())
    }
    fn get_fee_data(&self) -> Result<FeeData, RpcError> {
        self.record(RpcCall::FeeData);
        self.fee_data.lock().map(|g| g.clone()).unwrap_or(Err(RpcError::new("lock")))
    }
    fn estimate_gas(&self, tx: &TxRequest) -> Result<U256, RpcError> {
        self.record(RpcCall::EstimateGas(tx.clone()));
        let guard = self.on_estimate.lock().unwrap();
        if let Some(f) = guard.as_ref() {
            return f(tx);
        }
        Ok(U256::from_u64(100_000))
    }
    fn get_transaction_count(&self, addr: &str, block_tag: &str) -> Result<u64, RpcError> {
        self.record(RpcCall::TxCount(addr.to_string(), block_tag.to_string()));
        self.tx_count.lock().map(|g| g.clone()).unwrap_or(Err(RpcError::new("lock")))
    }
    fn broadcast_raw_transaction(&self, raw: &[u8]) -> Result<TxResponse, RpcError> {
        self.record(RpcCall::Broadcast(raw.to_vec()));
        let guard = self.on_broadcast.lock().unwrap();
        if let Some(f) = guard.as_ref() {
            return f(raw);
        }
        Ok(TxResponse {
            hash: "0xtx".to_string(),
        })
    }
    fn get_transaction(&self, hash: &str) -> Result<Option<TxResponse>, RpcError> {
        self.record(RpcCall::GetTx(hash.to_string()));
        let guard = self.on_get_tx.lock().unwrap();
        if let Some(f) = guard.as_ref() {
            return f(hash);
        }
        Ok(None)
    }
    fn get_transaction_receipt(&self, hash: &str) -> Result<Option<TxReceipt>, RpcError> {
        self.record(RpcCall::GetReceipt(hash.to_string()));
        let guard = self.on_receipt.lock().unwrap();
        if let Some(f) = guard.as_ref() {
            return f(hash);
        }
        Ok(None)
    }
    fn wait_for_transaction(
        &self,
        hash: &str,
        confirmations: u64,
        timeout_ms: f64,
    ) -> Result<TxReceipt, RpcError> {
        self.record(RpcCall::Wait(hash.to_string(), confirmations, timeout_ms));
        let guard = self.on_wait.lock().unwrap();
        if let Some(f) = guard.as_ref() {
            return f(hash, confirmations, timeout_ms);
        }
        Err(RpcError::timeout("timeout"))
    }
    fn get_block_number(&self) -> Result<u64, RpcError> {
        self.record(RpcCall::BlockNumber);
        Ok(self.block_number.lock().map(|g| *g).unwrap_or(0))
    }
    fn begin_wait_for_transaction(
        &self,
        _hash: &str,
        _confirmations: u64,
        _timeout_ms: f64,
    ) -> Option<Arc<dyn PendingTxWait>> {
        self.wait_handle.lock().ok().and_then(|g| g.clone())
    }
}

// ───────────────────────────── wallets ─────────────────────────────

pub struct DeferredNonce {
    state: Mutex<Option<Result<u64, String>>>,
    cv: Condvar,
}

impl DeferredNonce {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(None),
            cv: Condvar::new(),
        })
    }
    pub fn resolve(&self, value: Result<u64, String>) {
        if let Ok(mut g) = self.state.lock() {
            *g = Some(value);
            self.cv.notify_all();
        }
    }
}

impl PendingNonce for DeferredNonce {
    fn wait(&self) -> Result<u64, String> {
        let mut g = self.state.lock().unwrap();
        loop {
            if let Some(v) = g.as_ref() {
                return v.clone();
            }
            g = self.cv.wait(g).unwrap();
        }
    }
    fn poll_wait(&self) -> Option<Result<u64, String>> {
        self.state.lock().ok().and_then(|g| g.clone())
    }
}

pub struct FakeWallet {
    pub address: String,
    pub pk: String,
    pub nonce: Mutex<Result<u64, String>>,
    pub pending_queue: Mutex<VecDeque<Arc<dyn PendingNonce>>>,
    pub default_pending: Mutex<u64>,
    pub pending_calls: Mutex<usize>,
    pub signed: Mutex<Vec<LegacyTx>>,
    pub raw: Mutex<Vec<u8>>,
}

impl FakeWallet {
    pub fn new(address: &str, pk: &str, nonce: u64) -> Arc<Self> {
        Arc::new(Self {
            address: address.to_string(),
            pk: pk.to_string(),
            nonce: Mutex::new(Ok(nonce)),
            pending_queue: Mutex::new(VecDeque::new()),
            default_pending: Mutex::new(nonce),
            pending_calls: Mutex::new(0),
            signed: Mutex::new(Vec::new()),
            raw: Mutex::new(Vec::new()),
        })
    }
    pub fn set_nonce(&self, n: Result<u64, String>) {
        *self.nonce.lock().unwrap() = n;
    }
    pub fn push_pending(&self, t: Arc<dyn PendingNonce>) {
        self.pending_queue.lock().unwrap().push_back(t);
    }
    pub fn pending_calls(&self) -> usize {
        *self.pending_calls.lock().unwrap()
    }
    pub fn signed(&self) -> Vec<LegacyTx> {
        self.signed.lock().unwrap().clone()
    }
}

impl Wallet for FakeWallet {
    fn address(&self) -> String {
        self.address.clone()
    }
    fn private_key(&self) -> Option<String> {
        Some(self.pk.clone())
    }
    fn get_nonce(&self, _block_tag: &str) -> Result<u64, String> {
        self.nonce.lock().unwrap().clone()
    }
    fn begin_pending_nonce(&self) -> Arc<dyn PendingNonce> {
        *self.pending_calls.lock().unwrap() += 1;
        if let Some(t) = self.pending_queue.lock().unwrap().pop_front() {
            return t;
        }
        let v = *self.default_pending.lock().unwrap();
        ready_pending_nonce(Ok(v))
    }
    fn sign_legacy_tx(&self, tx: &LegacyTx) -> Result<Vec<u8>, String> {
        self.signed.lock().unwrap().push(tx.clone());
        let raw = format!("raw:{}:{}", tx.chain_id, tx.nonce).into_bytes();
        *self.raw.lock().unwrap() = raw.clone();
        Ok(raw)
    }
}


pub struct FakeWalletFactory {
    pub address: String,
    pub created: Mutex<Vec<Arc<FakeWallet>>>,
    pub nonce: u64,
    pub pending_queue: Mutex<VecDeque<Arc<dyn PendingNonce>>>,
}

impl FakeWalletFactory {
    pub fn new(address: &str, nonce: u64) -> Arc<Self> {
        Arc::new(Self {
            address: address.to_string(),
            created: Mutex::new(Vec::new()),
            nonce,
            pending_queue: Mutex::new(VecDeque::new()),
        })
    }
    pub fn last_wallet(&self) -> Option<Arc<FakeWallet>> {
        self.created.lock().ok().and_then(|g| g.last().cloned())
    }
    pub fn push_pending(&self, t: Arc<dyn PendingNonce>) {
        self.pending_queue.lock().unwrap().push_back(t);
    }
}

impl WalletFactory for FakeWalletFactory {
    fn create(
        &self,
        private_key: &str,
        _provider: Arc<dyn ChainRpc>,
    ) -> Result<Arc<dyn Wallet>, String> {
        let w = FakeWallet::new(&self.address, private_key, self.nonce);
        {
            let mut q = self.pending_queue.lock().unwrap();
            while let Some(t) = q.pop_front() {
                w.push_pending(t);
            }
        }
        self.created.lock().unwrap().push(w.clone());
        Ok(w)
    }
}

pub fn word_u256(v: &U256) -> Vec<u8> {
    v.to_be_bytes_32().to_vec()
}

pub fn word_u64(v: u64) -> Vec<u8> {
    U256::from_u64(v).to_be_bytes_32().to_vec()
}

pub fn word_bool(v: bool) -> Vec<u8> {
    word_u64(if v { 1 } else { 0 })
}

pub fn word_addr(a: &str) -> Vec<u8> {
    let mut w = vec![0u8; 32];
    let bytes = hex_decode(a).unwrap_or_default();
    for (i, b) in bytes.iter().take(20).enumerate() {
        w[12 + i] = *b;
    }
    w
}

pub fn encode_words(words: &[Vec<u8>]) -> Vec<u8> {
    let mut out = Vec::new();
    for w in words {
        out.extend_from_slice(w);
    }
    out
}

pub fn sel_of(data: &[u8]) -> String {
    let n = data.len().min(4);
    format!("0x{}", hex_encode_lower(&data[..n]))
}

pub fn receipt_ok(hash: &str, block: i64, gas_used: u64, gas_price: u64) -> TxReceipt {
    TxReceipt {
        hash: hash.to_string(),
        block_number: block,
        gas_used: U256::from_u64(gas_used),
        gas_price: Some(U256::from_u64(gas_price)),
        status: Some(1),
        logs: Vec::new(),
    }
}

pub struct FixedEnv {
    pub vars: HashMap<String, String>,
}
impl FixedEnv {
    pub fn new(pairs: &[(&str, &str)]) -> Self {
        let mut vars = HashMap::new();
        for (k, v) in pairs {
            vars.insert((*k).to_string(), (*v).to_string());
        }
        Self { vars }
    }
}
impl EnvConfig for FixedEnv {
    fn get_env(&self, key: &str) -> Option<String> {
        self.vars.get(key).cloned()
    }
}

pub fn build_deps(
    rpc: Arc<FakeRpc>,
    clock: Arc<ManualLiveClock>,
    factory: Arc<FakeWalletFactory>,
) -> TraderDeps {
    TraderDeps::new(
        rpc as Arc<dyn ChainRpc>,
        clock,
        Arc::new(RecordingLiveLogger::new()),
        Arc::new(RecordingLatencySink::new()),
        Arc::new(PureAddressCodec),
        factory,
    )
}

pub fn default_deps() -> (Arc<FakeRpc>, Arc<ManualLiveClock>, Arc<FakeWalletFactory>, TraderDeps) {
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(1_700_000_000_000.0));
    let factory = FakeWalletFactory::new("0x1111111111111111111111111111111111111111", 5);
    let deps = build_deps(rpc.clone(), clock.clone(), factory.clone());
    (rpc, clock, factory, deps)
}

pub fn set_nonce_rpc(rpc: &FakeRpc, n: u64) {
    if let Ok(mut g) = rpc.tx_count.lock() {
        *g = Ok(n);
    }
}

pub struct FakeTxSeen {
    pub seen: bool,
    pub calls: Mutex<Vec<(String, f64)>>,
    pub handle: Mutex<Option<Arc<dyn PendingSeenWait>>>,
}
impl FakeTxSeen {
    pub fn new(seen: bool) -> Arc<Self> {
        Arc::new(Self {
            seen,
            calls: Mutex::new(Vec::new()),
            handle: Mutex::new(None),
        })
    }
    pub fn with_handle(seen: bool, handle: Arc<dyn PendingSeenWait>) -> Arc<Self> {
        let s = Self::new(seen);
        if let Ok(mut g) = s.handle.lock() {
            *g = Some(handle);
        }
        s
    }
    pub fn set_handle(&self, handle: Option<Arc<dyn PendingSeenWait>>) {
        if let Ok(mut g) = self.handle.lock() {
            *g = handle;
        }
    }
}
impl TxSeenSource for FakeTxSeen {
    fn wait_for(&self, tx_hash: &str, timeout_ms: f64) -> bool {
        self.calls
            .lock()
            .unwrap()
            .push((tx_hash.to_string(), timeout_ms));
        self.seen
    }
    fn begin_wait_for(&self, _tx_hash: &str, _timeout_ms: f64) -> Option<Arc<dyn PendingSeenWait>> {
        self.handle.lock().ok().and_then(|g| g.clone())
    }
}

/// Virtual-clock gated pollable waitForTransaction handle: settles only once
/// the shared ManualLiveClock reaches `due_ms`.
pub struct GatedTxWait {
    pub clock: Arc<ManualLiveClock>,
    pub due_ms: f64,
    pub result: Mutex<Option<Result<TxReceipt, RpcError>>>,
    pub polls: Mutex<usize>,
}
impl GatedTxWait {
    pub fn new(
        clock: Arc<ManualLiveClock>,
        due_ms: f64,
        result: Result<TxReceipt, RpcError>,
    ) -> Arc<Self> {
        Arc::new(Self {
            clock,
            due_ms,
            result: Mutex::new(Some(result)),
            polls: Mutex::new(0),
        })
    }
}
impl PendingTxWait for GatedTxWait {
    fn poll_wait(&self) -> Option<Result<TxReceipt, RpcError>> {
        if let Ok(mut g) = self.polls.lock() {
            *g += 1;
        }
        if self.clock.now_ms() >= self.due_ms {
            self.result.lock().ok().and_then(|g| g.clone())
        } else {
            None
        }
    }
    fn next_wake_ms(&self) -> Option<f64> {
        Some(self.due_ms)
    }
}

/// Virtual-clock gated pollable waitFor seen handle.
pub struct GatedSeenWait {
    pub clock: Arc<ManualLiveClock>,
    pub due_ms: f64,
    pub seen: bool,
    pub polls: Mutex<usize>,
}
impl GatedSeenWait {
    pub fn new(clock: Arc<ManualLiveClock>, due_ms: f64, seen: bool) -> Arc<Self> {
        Arc::new(Self {
            clock,
            due_ms,
            seen,
            polls: Mutex::new(0),
        })
    }
}
impl PendingSeenWait for GatedSeenWait {
    fn poll_seen(&self) -> Option<bool> {
        if let Ok(mut g) = self.polls.lock() {
            *g += 1;
        }
        if self.clock.now_ms() >= self.due_ms {
            Some(self.seen)
        } else {
            None
        }
    }
    fn next_wake_ms(&self) -> Option<f64> {
        Some(self.due_ms)
    }
}
