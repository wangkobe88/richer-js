//! M5 CLI engine wiring tests: zero real network / DB.
//!
//! Covers argument parsing, lock contention (exit 1, no status change),
//! status read, dry-run initialization validation, virtual run status
//! writeback (`running` pre-write + engine.start + `stopped`), stop order,
//! timer-loop snapshot driving, live approval/test-mode refusal and the
//! production ports factory fail-loud WSS gap.

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use richer_cli::engine::{
    engine_kind_for_row, parse_engine_args, parse_engine_args_with, resolve_test_mode, EngineApp,
    EngineCliArgs, EngineKind, EngineOutput, EnginePortsFactory, EngineRunLoop,
    ProductionPortsFactory, EXIT_LIVE_APPROVAL_REQUIRED, EXIT_OK, EXIT_STARTUP_FAILED,
};
use richer_cli::instance_lock::{
    lock_file_path, LockFs, LockProcess, LockWriteError,
};
use richer_core::timer::{FakeScheduler, FiredTimer, TimerHandle, TimerKind, TimerScheduler};
use richer_engine::r#abstract::lifecycle::{EngineMode, EnginePorts};
use richer_engine::r#abstract::live::adapters::prod::{
    HttpRequest, PostgrestStore, RawHttpResponse, RawHttpTransport, StdEnvConfig, SupabaseConfig,
    COLLECTOR_HOST_DB_CONFIG_ERROR,
};
use richer_engine::r#abstract::live::adapters::ManualTradeStore;
use richer_engine::traits::{
    Clock, Collector, EnvConfig, EventWriterHandle, ExperimentRepo, FreshWalletProfilesLoader,
    IdGenerator, Logger, LogLevel, MarketRegimeRepo, ObservationRepo, RecordingLogger, RepoError,
    RepoResult, SenderResolverHandle, SignalRepo, Sleeper, SnapshotRepo, StrategyPackRepo,
    TokenRepo, TradeRepo, WssEventRepo,
};
use richer_fa::{FaConfig, FactorAggregator, SharedFaState};

// ───────────────────────────── shared fakes ─────────────────────────────

#[derive(Default)]
struct BackendState {
    row: Option<Value>,
    pack: Option<Value>,
    updates: Vec<(String, Value)>,
    snapshots: Vec<Value>,
    regimes: Vec<Value>,
    trades: Vec<Value>,
    fail_load: Option<String>,
}

#[derive(Clone, Default)]
struct FakeBackend(Arc<Mutex<BackendState>>);

impl FakeBackend {
    fn new(row: Value, pack: Value) -> Self {
        let b = Self::default();
        {
            let mut g = b.0.lock().unwrap();
            g.row = Some(row);
            g.pack = Some(pack);
        }
        b
    }
    fn set_row(&self, row: Option<Value>) {
        self.0.lock().unwrap().row = row;
    }
    fn updates(&self) -> Vec<(String, Value)> {
        self.0.lock().unwrap().updates.clone()
    }
    fn snapshots(&self) -> Vec<Value> {
        self.0.lock().unwrap().snapshots.clone()
    }
    fn set_fail_load(&self, msg: Option<String>) {
        self.0.lock().unwrap().fail_load = msg;
    }
}

impl ExperimentRepo for FakeBackend {
    fn load(&self, _experiment_id: &str) -> RepoResult<Value> {
        let g = self.0.lock().unwrap();
        if let Some(m) = &g.fail_load {
            return Err(RepoError::Db(m.clone()));
        }
        match &g.row {
            Some(r) => Ok(r.clone()),
            None => Err(RepoError::NotFound),
        }
    }
    fn update_config(&self, _id: &str, _config: &Value, _updated_at: &str) -> RepoResult<()> {
        Ok(())
    }
    fn update_status(&self, id: &str, patch: &Value) -> RepoResult<()> {
        self.0
            .lock()
            .unwrap()
            .updates
            .push((id.to_string(), patch.clone()));
        Ok(())
    }
    fn update_stats(&self, _id: &str, _stats: &Value) -> RepoResult<()> {
        Ok(())
    }
}

impl StrategyPackRepo for FakeBackend {
    fn find_by_id(&self, _id: &str) -> RepoResult<Option<Value>> {
        Ok(self.0.lock().unwrap().pack.clone())
    }
}

impl SignalRepo for FakeBackend {
    fn insert_signal(&self, row: &Value) -> RepoResult<Value> {
        Ok(row.clone())
    }
    fn select_metadata(&self, _signal_id: &str) -> RepoResult<Value> {
        Ok(Value::Null)
    }
    fn update_metadata(&self, _signal_id: &str, _metadata: &Value) -> RepoResult<()> {
        Ok(())
    }
    fn update_status(&self, _signal_id: &str, _patch: &Value) -> RepoResult<()> {
        Ok(())
    }
    fn select_full(&self, _signal_id: &str) -> RepoResult<Option<Value>> {
        Ok(None)
    }
}

impl TradeRepo for FakeBackend {
    fn get_trades(&self, _experiment_id: &str, _limit: usize) -> RepoResult<Vec<Value>> {
        Ok(self.0.lock().unwrap().trades.clone())
    }
    fn insert_trade(&self, _row: &Value) -> RepoResult<String> {
        Ok("trade-1".to_string())
    }
}

impl TokenRepo for FakeBackend {
    fn save_token(&self, _experiment_id: &str, _insert_data: &Value) -> RepoResult<bool> {
        Ok(true)
    }
    fn update_token_status(&self, _e: &str, _t: &str, _s: &str) -> RepoResult<()> {
        Ok(())
    }
    fn get_tokens_meta_for_restore(&self, _e: &str, _a: &[String]) -> RepoResult<Vec<Value>> {
        Ok(Vec::new())
    }
}

impl SnapshotRepo for FakeBackend {
    fn insert_portfolio_snapshot(&self, row: &Value) -> RepoResult<()> {
        self.0.lock().unwrap().snapshots.push(row.clone());
        Ok(())
    }
}

impl MarketRegimeRepo for FakeBackend {
    fn upsert_market_regime(&self, row: &Value) -> RepoResult<()> {
        self.0.lock().unwrap().regimes.push(row.clone());
        Ok(())
    }
}

impl ObservationRepo for FakeBackend {
    fn list_observe_signals(&self, _e: &str, _o: usize, _l: usize) -> RepoResult<Vec<Value>> {
        Ok(Vec::new())
    }
}

impl WssEventRepo for FakeBackend {
    fn find_events(&self, _t: &str, _k: &[&str], _l: usize) -> RepoResult<Vec<Value>> {
        Ok(Vec::new())
    }
}

impl FreshWalletProfilesLoader for FakeBackend {
    fn load_fresh_wallet_winrates(&self) -> Result<BTreeMap<String, f64>, String> {
        Ok(BTreeMap::new())
    }
}

impl ManualTradeStore for FakeBackend {
    fn list_open_manual_requests(
        &self,
        _e: &str,
        _s: &[&str],
        _l: usize,
    ) -> Result<Vec<Value>, richer_engine::r#abstract::live::adapters::StoreError> {
        Ok(Vec::new())
    }
    fn claim_manual_request(
        &self,
        _id: &str,
    ) -> Result<bool, richer_engine::r#abstract::live::adapters::StoreError> {
        Ok(false)
    }
    fn finalize_manual_request(
        &self,
        _id: &str,
        _patch: &Value,
    ) -> Result<(), richer_engine::r#abstract::live::adapters::StoreError> {
        Ok(())
    }
    fn expire_or_fail_crashed(
        &self,
        _id: &str,
        _from: &str,
        _patch: &Value,
    ) -> Result<bool, richer_engine::r#abstract::live::adapters::StoreError> {
        Ok(false)
    }
    fn insert_manual_request(
        &self,
        _row: &Value,
    ) -> Result<Value, richer_engine::r#abstract::live::adapters::StoreError> {
        Ok(json!({"id":"req-1"}))
    }
    fn list_recent_manual_requests(
        &self,
        _e: &str,
        _l: usize,
    ) -> Result<Vec<Value>, richer_engine::r#abstract::live::adapters::StoreError> {
        Ok(Vec::new())
    }
    fn get_experiment(
        &self,
        _id: &str,
    ) -> Result<Option<Value>, richer_engine::r#abstract::live::adapters::StoreError> {
        Ok(None)
    }
    fn count_experiment_tokens(
        &self,
        _e: &str,
        _t: &str,
    ) -> Result<i64, richer_engine::r#abstract::live::adapters::StoreError> {
        Ok(0)
    }
    fn list_manual_locks(
        &self,
        _e: &str,
        _c: &str,
    ) -> Result<Vec<String>, richer_engine::r#abstract::live::adapters::StoreError> {
        Ok(Vec::new())
    }
    fn update_manual_lock(
        &self,
        _e: &str,
        _t: &str,
        _c: &str,
        _locked: bool,
    ) -> Result<Option<Value>, richer_engine::r#abstract::live::adapters::StoreError> {
        Ok(None)
    }
}

#[derive(Clone)]
struct SharedClock(Arc<Mutex<f64>>);

impl SharedClock {
    fn new(ms: f64) -> Self {
        Self(Arc::new(Mutex::new(ms)))
    }
    fn set(&self, ms: f64) {
        *self.0.lock().unwrap() = ms;
    }
}

impl Clock for SharedClock {
    fn now_ms(&self) -> f64 {
        *self.0.lock().unwrap()
    }
}

#[derive(Clone)]
struct SharedScheduler(Arc<Mutex<FakeScheduler>>);

impl SharedScheduler {
    fn new(at_ms: f64) -> Self {
        Self(Arc::new(Mutex::new(FakeScheduler::at(at_ms))))
    }
    fn advance_to(&self, ms: f64) {
        self.0.lock().unwrap().advance_clock(ms);
    }
    fn fire_next_due(&self) -> Option<FiredTimer> {
        self.0.lock().unwrap().fire_next_due()
    }
}

impl TimerScheduler for SharedScheduler {
    fn set_timeout(&mut self, delay_ms: f64, token: String, kind: TimerKind) -> TimerHandle {
        self.0.lock().unwrap().set_timeout(delay_ms, token, kind)
    }
    fn clear_timeout(&mut self, handle: TimerHandle) {
        self.0.lock().unwrap().clear_timeout(handle);
    }
}

#[derive(Clone)]
struct SeqIds(Arc<Mutex<u64>>);

impl SeqIds {
    fn new() -> Self {
        Self(Arc::new(Mutex::new(0)))
    }
}

impl IdGenerator for SeqIds {
    fn uuid_v4(&self) -> String {
        let mut g = self.0.lock().unwrap();
        *g += 1;
        format!("sig-{}", *g)
    }
    fn portfolio_id(&self, next_n: u64, now_ms: f64) -> String {
        format!("portfolio_{}_{}", next_n, now_ms as i64)
    }
    fn trade_id(&self, now_ms: f64) -> String {
        format!("trade_{}", now_ms as i64)
    }
    fn engine_id(&self, class: &str, _now_ms: f64) -> String {
        format!("{class}_id")
    }
}

struct SharedLogger(Arc<RecordingLogger>);

impl Logger for SharedLogger {
    fn log(&self, level: LogLevel, tag: &str, msg: &str) {
        self.0.log(level, tag, msg);
    }
}

struct NoopEngineSleeper;

impl Sleeper for NoopEngineSleeper {
    fn sleep_ms(&mut self, _ms: f64) {}
}

#[derive(Clone)]
struct FakeCollector {
    label: String,
    log: Arc<Mutex<Vec<String>>>,
    starts: Arc<AtomicUsize>,
    stops: Arc<AtomicUsize>,
    pumps: Arc<AtomicUsize>,
    fail_start: Arc<Mutex<Option<String>>>,
}

impl Collector for FakeCollector {
    fn start(&mut self) -> Result<(), String> {
        self.starts.fetch_add(1, Ordering::SeqCst);
        self.log
            .lock()
            .unwrap()
            .push(format!("collector_start:{}", self.label));
        if let Some(msg) = self.fail_start.lock().unwrap().clone() {
            return Err(msg);
        }
        Ok(())
    }
    fn stop(&mut self) -> Result<(), String> {
        self.stops.fetch_add(1, Ordering::SeqCst);
        self.log
            .lock()
            .unwrap()
            .push(format!("collector_stop:{}", self.label));
        Ok(())
    }
    fn pull_token_ticks(
        &self,
        _token_address: &str,
    ) -> Option<richer_engine::traits::PulledTicks> {
        None
    }
    fn get_bnb_usd(&self) -> f64 {
        600.0
    }
    fn get_last_message_at(&self) -> Option<f64> {
        None
    }
    fn force_reconnect(&mut self) -> Result<(), String> {
        Ok(())
    }
    fn platform_label(&self) -> &str {
        &self.label
    }
    fn pump(&mut self) {
        self.pumps.fetch_add(1, Ordering::SeqCst);
    }
}

struct FakeEventWriter {
    log: Arc<Mutex<Vec<String>>>,
}

impl EventWriterHandle for FakeEventWriter {
    fn enqueue(&self, _kind: &str, _platform: &str, _payload: &Value) {}
    fn stop(&mut self) -> Result<(), String> {
        self.log.lock().unwrap().push("event_writer_stop".to_string());
        Ok(())
    }
}

struct FakeSenderResolver {
    log: Arc<Mutex<Vec<String>>>,
}

impl SenderResolverHandle for FakeSenderResolver {
    fn wait_token_idle(&self, _token_address: &str, _deadline_ms: f64) -> bool {
        true
    }
    fn stop(&mut self) -> Result<(), String> {
        self.log
            .lock()
            .unwrap()
            .push("sender_resolver_stop".to_string());
        Ok(())
    }
}

// ───────────────────────────── lock fakes ─────────────────────────────

#[derive(Clone)]
struct FakeLockFs {
    files: Arc<Mutex<HashMap<String, String>>>,
}

impl FakeLockFs {
    fn new() -> Self {
        Self {
            files: Arc::new(Mutex::new(HashMap::new())),
        }
    }
    fn keys(&self) -> Vec<String> {
        self.files.lock().unwrap().keys().cloned().collect()
    }
}

impl LockFs for FakeLockFs {
    fn temp_dir(&self) -> String {
        "/tmp".to_string()
    }
    fn write_new(&self, path: &str, content: &str) -> Result<(), LockWriteError> {
        let mut g = self.files.lock().unwrap();
        if g.contains_key(path) {
            return Err(LockWriteError::Exists);
        }
        g.insert(path.to_string(), content.to_string());
        Ok(())
    }
    fn read(&self, path: &str) -> Result<String, String> {
        self.files
            .lock()
            .unwrap()
            .get(path)
            .cloned()
            .ok_or_else(|| "ENOENT".to_string())
    }
    fn remove(&self, path: &str) -> Result<(), String> {
        self.files.lock().unwrap().remove(path);
        Ok(())
    }
}

#[derive(Clone)]
struct FakeLockProcess {
    pid: u32,
    argv: Vec<String>,
    alive: Arc<Mutex<HashMap<u32, String>>>,
}

impl FakeLockProcess {
    fn new(exp_id: &str) -> Self {
        Self {
            pid: 100,
            argv: vec![
                "richer".to_string(),
                "engine".to_string(),
                "-e".to_string(),
                exp_id.to_string(),
            ],
            alive: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

impl LockProcess for FakeLockProcess {
    fn pid(&self) -> u32 {
        self.pid
    }
    fn argv(&self) -> Vec<String> {
        self.argv.clone()
    }
    fn pid_alive(&self, pid: u32) -> bool {
        self.alive.lock().unwrap().contains_key(&pid)
    }
    fn read_pid_cmdline(&self, pid: u32) -> Option<String> {
        self.alive.lock().unwrap().get(&pid).cloned()
    }
}

// ───────────────────────────── output / ports ─────────────────────────────

#[derive(Clone, Default)]
struct BufferOutput {
    stdout: Arc<Mutex<String>>,
    stderr: Arc<Mutex<String>>,
}

impl BufferOutput {
    fn out(&self) -> String {
        self.stdout.lock().unwrap().clone()
    }
    fn err(&self) -> String {
        self.stderr.lock().unwrap().clone()
    }
}

impl EngineOutput for BufferOutput {
    fn stdout(&self, text: &str) {
        self.stdout.lock().unwrap().push_str(text);
    }
    fn stderr(&self, text: &str) {
        self.stderr.lock().unwrap().push_str(text);
    }
}

#[derive(Clone)]
struct FakePortsFactory {
    backend: FakeBackend,
    clock: SharedClock,
    scheduler: SharedScheduler,
    log: Arc<Mutex<Vec<String>>>,
    collector_starts: Arc<AtomicUsize>,
    collector_stops: Arc<AtomicUsize>,
    collector_pumps: Arc<AtomicUsize>,
    built: Arc<AtomicUsize>,
    fail: Arc<Mutex<Option<String>>>,
    fail_collector_start: Arc<Mutex<Option<String>>>,
    with_collector: bool,
}

impl FakePortsFactory {
    fn new(
        backend: FakeBackend,
        clock: SharedClock,
        scheduler: SharedScheduler,
        log: Arc<Mutex<Vec<String>>>,
    ) -> Self {
        Self {
            backend,
            clock,
            scheduler,
            log,
            collector_starts: Arc::new(AtomicUsize::new(0)),
            collector_stops: Arc::new(AtomicUsize::new(0)),
            collector_pumps: Arc::new(AtomicUsize::new(0)),
            built: Arc::new(AtomicUsize::new(0)),
            fail: Arc::new(Mutex::new(None)),
            fail_collector_start: Arc::new(Mutex::new(None)),
            with_collector: true,
        }
    }
}

impl EnginePortsFactory for FakePortsFactory {
    fn build(
        &self,
        _experiment_row: &Value,
        _mode: EngineMode,
        _kind: EngineKind,
    ) -> Result<EnginePorts, String> {
        self.built.fetch_add(1, Ordering::SeqCst);
        if let Some(msg) = self.fail.lock().unwrap().clone() {
            return Err(msg);
        }
        let fa = FactorAggregator::new(
            FaConfig::default(),
            Arc::new(Mutex::new(SharedFaState::default())),
        );
        let mut ports = EnginePorts::new(
            Box::new(self.clock.clone()),
            Box::new(SeqIds::new()),
            Box::new(SharedLogger(Arc::new(RecordingLogger::new()))),
            Box::new(self.scheduler.clone()),
            Box::new(NoopEngineSleeper),
            Box::new(fa),
        );
        ports.strategy_pack_repo = Some(Box::new(self.backend.clone()));
        ports.signal_repo = Some(Box::new(self.backend.clone()));
        ports.trade_repo = Some(Box::new(self.backend.clone()));
        ports.token_repo = Some(Box::new(self.backend.clone()));
        ports.experiment_repo = Some(Box::new(self.backend.clone()));
        ports.snapshot_repo = Some(Box::new(self.backend.clone()));
        ports.market_regime_repo = Some(Box::new(self.backend.clone()));
        ports.observation_repo = Some(Box::new(self.backend.clone()));
        ports.wss_event_repo = Some(Box::new(self.backend.clone()));
        ports.fresh_wallet_loader = Some(Box::new(self.backend.clone()));
        ports.manual_store = Some(Box::new(self.backend.clone()));
        if self.with_collector {
            ports.collectors.push(Box::new(FakeCollector {
                label: "fourmeme".to_string(),
                log: self.log.clone(),
                starts: self.collector_starts.clone(),
                stops: self.collector_stops.clone(),
                pumps: self.collector_pumps.clone(),
                fail_start: self.fail_collector_start.clone(),
            }));
        }
        ports.event_writer = Some(Box::new(FakeEventWriter {
            log: self.log.clone(),
        }));
        ports.sender_resolver = Some(Box::new(FakeSenderResolver {
            log: self.log.clone(),
        }));
        Ok(ports)
    }
}

/// Test run loop that advances the shared clock + scheduler by `delta_ms` and
/// dispatches every due timer back into the engine.
struct ManualTimerLoop {
    clock: SharedClock,
    scheduler: SharedScheduler,
    delta_ms: f64,
    fired: Arc<AtomicUsize>,
}

/// Test loop that simulates a stop already executed inside the loop (e.g. a
/// signal path that stopped the engine early): EngineApp then calls
/// `engine.stop()` again and must stay idempotent.
struct StopAlreadyDoneLoop;

impl EngineRunLoop for StopAlreadyDoneLoop {
    fn run(
        &mut self,
        engine: &mut richer_cli::engine::EngineHandle,
        _max_runtime_ms: Option<u64>,
    ) -> Result<(), String> {
        engine.stop();
        Ok(())
    }

    fn stop_signal(&self) -> Option<richer_cli::signal::StopSignal> {
        Some(richer_cli::signal::StopSignal::SigInt)
    }
}

impl EngineRunLoop for ManualTimerLoop {
    fn run(
        &mut self,
        engine: &mut richer_cli::engine::EngineHandle,
        _max_runtime_ms: Option<u64>,
    ) -> Result<(), String> {
        let target = self.clock.now_ms() + self.delta_ms;
        self.clock.set(target);
        self.scheduler.advance_to(target);
        let mut guard = 0;
        while let Some(fired) = self.scheduler.fire_next_due() {
            engine.on_engine_timer(&fired);
            engine.drain_fa_events();
            self.fired.fetch_add(1, Ordering::SeqCst);
            guard += 1;
            if guard > 1000 {
                break;
            }
        }
        Ok(())
    }
}

// ───────────────────────────── fixtures ─────────────────────────────

fn pure_pack() -> Value {
    json!({
        "id": "pack-pure",
        "name": "pure-pack",
        "version": 1,
        "definition": {
            "buyLegs": [{"condition": "tokenAgeSec >= 3"}],
            "sellLegs": [{"condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true}]
        }
    })
}

fn exp_row(trading_mode: &str, status: &str, extra_config: Value) -> Value {
    let mut cfg = json!({
        "strategyId": "pack-pure",
        "tradeAmount": 0.1,
        "platform": "fourmeme",
    });
    if let (Some(dst), Some(src)) = (cfg.as_object_mut(), extra_config.as_object()) {
        for (k, v) in src {
            dst.insert(k.clone(), v.clone());
        }
    }
    json!({
        "id": "exp-1",
        "experiment_name": "Engine CLI Test",
        "status": status,
        "trading_mode": trading_mode,
        "blockchain": "bsc",
        "initial_capital": 100,
        "config": cfg,
        "created_at": "2026-01-01T00:00:00.000Z",
        "started_at": null,
        "stopped_at": null
    })
}

struct Harness {
    backend: FakeBackend,
    factory: FakePortsFactory,
    lock_fs: FakeLockFs,
    lock_proc: FakeLockProcess,
    clock: SharedClock,
    scheduler: SharedScheduler,
    output: BufferOutput,
    log: Arc<Mutex<Vec<String>>>,
    iterations: Arc<AtomicUsize>,
}

fn harness(row: Value, now_ms: f64) -> Harness {
    let backend = FakeBackend::new(row, pure_pack());
    let clock = SharedClock::new(now_ms);
    let scheduler = SharedScheduler::new(now_ms);
    let log = Arc::new(Mutex::new(Vec::new()));
    let factory = FakePortsFactory::new(backend.clone(), clock.clone(), scheduler.clone(), log.clone());
    let iterations = Arc::new(AtomicUsize::new(0));
    Harness {
        backend,
        factory,
        lock_fs: FakeLockFs::new(),
        lock_proc: FakeLockProcess::new("exp-1"),
        clock,
        scheduler,
        output: BufferOutput::default(),
        log,
        iterations,
    }
}

fn default_args() -> EngineCliArgs {
    EngineCliArgs::new("exp-1")
}

fn run_app(h: &mut Harness, args: &EngineCliArgs, run_loop: &mut dyn EngineRunLoop) -> i32 {
    let clock = h.clock.clone();
    let main_clock = ClockImpl(clock);
    let mut app = EngineApp {
        repo: &h.backend,
        lock_fs: &h.lock_fs,
        lock_process: &h.lock_proc,
        clock: &main_clock,
        output: &h.output,
        ports_factory: &h.factory,
        run_loop,
    };
    app.run(args)
}

struct ClockImpl(SharedClock);

impl Clock for ClockImpl {
    fn now_ms(&self) -> f64 {
        self.0.now_ms()
    }
}

const NOW: f64 = 1_700_000_000_000.0;

// ───────────────────────────── argument parsing ─────────────────────────────

#[test]
fn parse_engine_args_contract() {
    use richer_cli::engine::ParsedEngineArgs;
    match parse_engine_args(&["-e".into(), "exp-1".into(), "--dry-run".into()]).unwrap() {
        ParsedEngineArgs::Run(a) => {
            assert_eq!(a.experiment_id, "exp-1");
            assert!(a.dry_run && !a.status && !a.force && !a.approve_live && !a.virtual_only);
        }
        ParsedEngineArgs::Help => panic!("unexpected help"),
    }
    match parse_engine_args(&[
        "--experiment-id=exp-2".into(),
        "--approve-live".into(),
        "--max-runtime-ms=0".into(),
        "--base-config".into(),
        "cfg.json".into(),
        "--env-file".into(),
        ".env.test".into(),
        "--force".into(),
    ])
    .unwrap()
    {
        ParsedEngineArgs::Run(a) => {
            assert_eq!(a.experiment_id, "exp-2");
            assert!(a.approve_live && a.force);
            assert_eq!(a.max_runtime_ms, Some(0));
            assert_eq!(a.base_config_path.as_deref(), Some("cfg.json"));
            assert_eq!(a.env_file.as_deref(), Some(".env.test"));
        }
        ParsedEngineArgs::Help => panic!("unexpected help"),
    }
    assert_eq!(parse_engine_args(&["--help".into()]).unwrap(), ParsedEngineArgs::Help);
    assert!(parse_engine_args(&[]).is_err());
    assert!(parse_engine_args(&["-e".into()]).is_err());
    assert!(parse_engine_args(&["-e".into(), "x".into(), "--bogus".into()]).is_err());
    assert!(parse_engine_args(&["-e".into(), "x".into(), "--max-runtime-ms".into(), "-1".into()]).is_err());
    assert!(parse_engine_args(&["-e".into(), "x".into(), "--max-runtime-ms=".into()]).is_err());
    assert!(parse_engine_args(&["-e".into(), "x".into(), "--max-runtime-ms".into(), "".into()]).is_err());
    match parse_engine_args_with(&["-e".into(), "x".into()], true).unwrap() {
        ParsedEngineArgs::Run(a) => assert!(a.virtual_only),
        _ => panic!("expected run"),
    }
    // CLI dispatch: usage/help/parse errors never touch DB/network.
    assert_eq!(richer_cli::run_cli(&["engine".into(), "--help".into()]), 0);
    assert_eq!(richer_cli::run_cli(&["run-engine".into(), "--help".into()]), 0);
    assert_eq!(richer_cli::run_cli(&["start-experiment".into(), "--help".into()]), 0);
    assert_eq!(richer_cli::run_cli(&["engine".into()]), 2);
    assert_eq!(richer_cli::run_cli(&["engine".into(), "--bogus".into()]), 2);
    assert_eq!(richer_cli::run_cli(&["run-engine".into(), "-e".into(), "x".into(), "--bad".into()]), 2);
}

// ───────────────────────────── status / lock / validation ─────────────────────────────

#[test]
fn status_reads_experiment_without_lock_or_status_writes() {
    let mut h = harness(exp_row("virtual", "stopped", json!({})), NOW);
    let mut args = default_args();
    args.status = true;
    let mut loop_ = richer_cli::engine::ImmediateRunLoop;
    let code = run_app(&mut h, &args, &mut loop_);
    assert_eq!(code, EXIT_OK);
    let out: Value = serde_json::from_str(&h.output.out()).unwrap();
    assert_eq!(out["experimentId"], "exp-1");
    assert_eq!(out["status"], "stopped");
    assert_eq!(out["tradingMode"], "virtual");
    assert_eq!(out["experimentName"], "Engine CLI Test");
    assert!(h.backend.updates().is_empty());
    assert!(h.lock_fs.keys().is_empty());
    assert_eq!(h.factory.built.load(Ordering::SeqCst), 0);
}

#[test]
fn status_missing_experiment_exits_1() {
    let mut h = harness(exp_row("virtual", "initializing", json!({})), NOW);
    h.backend.set_row(None);
    let mut args = default_args();
    args.status = true;
    let mut loop_ = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h, &args, &mut loop_), EXIT_STARTUP_FAILED);
    assert!(h.output.err().contains("实验不存在"));
    assert!(h.backend.updates().is_empty());
}

#[test]
fn lock_denied_exits_1_without_touching_status() {
    let mut h = harness(exp_row("virtual", "initializing", json!({})), NOW);
    let lock_path = lock_file_path(&h.lock_fs, "exp-1");
    h.lock_fs
        .write_new(&lock_path, r#"{"pid":777,"cmd":"richer engine -e exp-1","acquiredAt":"x"}"#)
        .unwrap();
    h.lock_proc.alive.lock().unwrap().insert(777, "richer engine -e exp-1".to_string());
    let args = default_args();
    let mut loop_ = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h, &args, &mut loop_), EXIT_STARTUP_FAILED);
    assert!(h.output.err().contains("实验已有活进程在跑（PID 777）"));
    assert!(h.backend.updates().is_empty());
    assert_eq!(h.factory.built.load(Ordering::SeqCst), 0);
    // lock file remains (held by other process)
    assert!(h.lock_fs.keys().contains(&lock_path));
}

#[test]
fn missing_experiment_and_wrong_mode_write_startup_failed() {
    // missing
    let mut h = harness(exp_row("virtual", "initializing", json!({})), NOW);
    h.backend.set_row(None);
    let mut loop_ = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h, &default_args(), &mut loop_), EXIT_STARTUP_FAILED);
    let ups = h.backend.updates();
    assert_eq!(ups.len(), 1);
    assert_eq!(ups[0].1["status"], "failed");
    assert!(ups[0].1["stopped_at"].as_str().unwrap().ends_with('Z'));
    assert!(ups[0].1.get("updated_at").is_none());
    assert!(h.lock_fs.keys().is_empty());

    // backtest mode refused before ports build
    let mut h2 = harness(exp_row("backtest", "initializing", json!({})), NOW);
    let mut loop2 = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h2, &default_args(), &mut loop2), EXIT_STARTUP_FAILED);
    assert!(h2.output.err().contains("backtest 模式"));
    assert_eq!(h2.backend.updates()[0].1["status"], "failed");
    assert_eq!(h2.factory.built.load(Ordering::SeqCst), 0);
    assert!(h2.lock_fs.keys().is_empty());

    // load DB error
    let mut h3 = harness(exp_row("virtual", "initializing", json!({})), NOW);
    h3.backend.set_fail_load(Some("connection reset".into()));
    let mut loop3 = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h3, &default_args(), &mut loop3), EXIT_STARTUP_FAILED);
    assert!(h3.output.err().contains("实验加载失败: connection reset"));
    assert_eq!(h3.backend.updates()[0].1["status"], "failed");
}

#[test]
fn non_initializing_requires_force_and_force_rewrites_initializing() {
    let mut h = harness(exp_row("virtual", "stopped", json!({})), NOW);
    let mut loop_ = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h, &default_args(), &mut loop_), EXIT_STARTUP_FAILED);
    assert!(h.output.err().contains("已停止，不能启动"));
    assert_eq!(h.backend.updates()[0].1["status"], "failed");
    assert_eq!(h.factory.built.load(Ordering::SeqCst), 0);

    let mut h2 = harness(exp_row("virtual", "stopped", json!({})), NOW);
    let mut args = default_args();
    args.force = true;
    let mut loop2 = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h2, &args, &mut loop2), EXIT_OK);
    let ups = h2.backend.updates();
    assert_eq!(ups[0].1, json!({"status": "initializing"}));
    assert!(ups[0].1.get("updated_at").is_none());
    assert_eq!(ups[1].1["status"], "running");
    assert_eq!(h2.factory.built.load(Ordering::SeqCst), 1);
}

// ───────────────────────────── live refusal / approval ─────────────────────────────

#[test]
fn live_requires_explicit_approval_and_test_mode_refuses() {
    let wallet_cfg = json!({"wallet": {"address": "0x1111111111111111111111111111111111111111", "privateKey": "enc:x"}});
    let row = exp_row("live", "initializing", wallet_cfg);

    let mut h = harness(row.clone(), NOW);
    let mut loop_ = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(
        run_app(&mut h, &default_args(), &mut loop_),
        EXIT_LIVE_APPROVAL_REQUIRED
    );
    assert!(h.output.err().contains("LIVE_APPROVAL_REQUIRED"));
    assert!(h.backend.updates().is_empty());
    assert!(h.lock_fs.keys().is_empty());
    assert_eq!(h.factory.built.load(Ordering::SeqCst), 0);

    let mut h2 = harness(row.clone(), NOW);
    let mut args = default_args();
    args.approve_live = true;
    args.test_mode = true;
    let mut loop2 = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h2, &args, &mut loop2), EXIT_LIVE_APPROVAL_REQUIRED);
    assert!(h2.output.err().contains("LIVE_TEST_MODE_REFUSED"));
    assert!(h2.backend.updates().is_empty());
    assert!(h2.lock_fs.keys().is_empty());
    assert_eq!(h2.factory.built.load(Ordering::SeqCst), 0);

    // Approved live in (fake) non-test mode enters ports build; our fake
    // factory fails with an explicit signer-unavailable error -> startup failed.
    let mut h3 = harness(row, NOW);
    *h3.factory.fail.lock().unwrap() = Some("SECP256K1_SIGNER_UNAVAILABLE: 生产签名器未实现".into());
    let mut args3 = default_args();
    args3.approve_live = true;
    let mut loop3 = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h3, &args3, &mut loop3), EXIT_STARTUP_FAILED);
    assert!(h3.output.err().contains("SECP256K1_SIGNER_UNAVAILABLE"));
    assert_eq!(h3.factory.built.load(Ordering::SeqCst), 1);
    assert_eq!(h3.backend.updates()[0].1["status"], "failed");
    assert!(h3.lock_fs.keys().is_empty());
}

#[test]
fn run_engine_alias_refuses_live_without_status_change() {
    let mut h = harness(exp_row("live", "initializing", json!({})), NOW);
    let mut args = default_args();
    args.virtual_only = true;
    args.approve_live = true;
    let mut loop_ = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h, &args, &mut loop_), EXIT_STARTUP_FAILED);
    assert!(h.output.err().contains("live 实验不能用 run-engine 启动"));
    assert!(h.backend.updates().is_empty());
    assert!(h.lock_fs.keys().is_empty());
    assert_eq!(h.factory.built.load(Ordering::SeqCst), 0);
}

// ───────────────────────────── dry-run / virtual run ─────────────────────────────

#[test]
fn dry_run_initializes_without_status_writes_or_start() {
    let mut h = harness(exp_row("virtual", "initializing", json!({})), NOW);
    let mut args = default_args();
    args.dry_run = true;
    let mut loop_ = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h, &args, &mut loop_), EXIT_OK);
    let out: Value = serde_json::from_str(&h.output.out()).unwrap();
    assert_eq!(out["ok"], true);
    assert_eq!(out["dryRun"], true);
    assert_eq!(out["initialized"], true);
    assert_eq!(out["experimentId"], "exp-1");
    assert_eq!(out["tradingMode"], "virtual");
    assert_eq!(out["engineKind"], "fourmeme");
    assert_eq!(out["platforms"], json!(["fourmeme"]));
    assert!(h.backend.updates().is_empty());
    assert!(h.log.lock().unwrap().is_empty());
    assert_eq!(h.factory.collector_starts.load(Ordering::SeqCst), 0);
    assert!(h.lock_fs.keys().is_empty());
}

#[test]
fn virtual_run_writes_running_then_stopped_with_stop_order() {
    let mut h = harness(exp_row("virtual", "initializing", json!({})), NOW);
    let mut loop_ = richer_cli::engine::ImmediateRunLoop;
    let code = run_app(&mut h, &default_args(), &mut loop_);
    assert_eq!(code, EXIT_OK);
    let ups = h.backend.updates();
    // main.js pre-write running + engine.start running + engine.stop stopped
    assert_eq!(ups.len(), 3, "{ups:?}");
    assert_eq!(ups[0].1["status"], "running");
    assert_eq!(ups[0].1["stopped_at"], Value::Null);
    assert!(ups[0].1["started_at"].as_str().unwrap().ends_with('Z'));
    // N5: main.js pre-write uses ExperimentFactory.updateStatus (NO updated_at).
    assert!(ups[0].1.get("updated_at").is_none(), "pre-write must not add updated_at: {}", ups[0].1);
    assert_eq!(ups[1].1["status"], "running");
    assert_eq!(ups[1].1["stopped_at"], Value::Null);
    assert!(ups[1].1.get("updated_at").is_some());
    assert_eq!(ups[2].1["status"], "stopped");
    assert!(ups[2].1["stopped_at"].as_str().unwrap().ends_with('Z'));
    assert!(ups[2].1.get("started_at").is_none());

    let log = h.log.lock().unwrap().clone();
    let start_pos = log.iter().position(|s| s == "collector_start:fourmeme").unwrap();
    let ew = log.iter().position(|s| s == "event_writer_stop").unwrap();
    let sr = log.iter().position(|s| s == "sender_resolver_stop").unwrap();
    let cs = log.iter().position(|s| s == "collector_stop:fourmeme").unwrap();
    assert!(start_pos < ew && ew < sr && sr < cs, "{log:?}");
    assert_eq!(h.factory.collector_starts.load(Ordering::SeqCst), 1);
    assert_eq!(h.factory.collector_stops.load(Ordering::SeqCst), 1);
    // stop creates a final portfolio snapshot
    assert_eq!(h.backend.snapshots().len(), 1);
    let out: Value = serde_json::from_str(&h.output.out()).unwrap();
    assert_eq!(out["ok"], true);
    assert_eq!(out["finalStatus"], "stopped");
    assert!(h.lock_fs.keys().is_empty());
}

#[test]
fn virtual_run_timer_loop_fires_snapshot_interval() {
    let mut h = harness(exp_row("virtual", "initializing", json!({})), NOW);
    let mut timer_loop = ManualTimerLoop {
        clock: h.clock.clone(),
        scheduler: h.scheduler.clone(),
        delta_ms: 30_000.0,
        fired: h.iterations.clone(),
    };
    let code = run_app(&mut h, &default_args(), &mut timer_loop);
    assert_eq!(code, EXIT_OK);
    assert!(h.iterations.load(Ordering::SeqCst) > 0);
    let snaps = h.backend.snapshots();
    // one from the 30s portfolioSnapshot interval + one from engine.stop
    assert!(snaps.len() >= 2, "snapshots={snaps:?}");
    let first = &snaps[0];
    assert_eq!(first["experiment_id"], "exp-1");
    assert_eq!(first["positions_count"], 0);
    assert!(first["metadata"].as_str().unwrap().contains("\"loop_count\":1"));
}

#[test]
fn real_run_loop_pumps_collector_host_each_iteration() {
    let mut h = harness(exp_row("virtual", "initializing", json!({})), NOW);
    let mut args = default_args();
    args.max_runtime_ms = Some(40);
    let mut loop_ = richer_cli::engine::RealRunLoop::new(
        richer_cli::engine::SharedRealTimer::new(),
        5,
    );
    let code = run_app(&mut h, &args, &mut loop_);
    assert_eq!(code, EXIT_OK);
    assert!(
        h.factory.collector_pumps.load(Ordering::SeqCst) > 0,
        "RealRunLoop must pump collectors via engine.pump_host each iteration"
    );
    // max_runtime_ms contract unchanged: no signal => no graceful-signal log.
    assert!(!h.output.out().contains("开始优雅停止"), "{}", h.output.out());
    assert!(loop_.stop_signal().is_none());
}

#[test]
fn real_run_loop_injected_stop_flag_gracefully_stops_in_red_line_order() {
    // N4 signal path: injected stop flag -> RealRunLoop exits promptly ->
    // EngineApp logs graceful shutdown, calls engine.stop() in red-line order
    // (eventWriter -> senderResolver -> collectors), writes stopped status,
    // releases lock and exits 0 (JS run-engine/main.js parity).
    let mut h = harness(exp_row("virtual", "initializing", json!({})), NOW);
    let mut args = default_args();
    // Upper bound keeps the test non-hanging if graceful stop regresses:
    // tamper (ignore stop flag) exits only at max_runtime (~3s) and fails the
    // elapsed assertion below.
    args.max_runtime_ms = Some(3000);
    let stop_flag = Arc::new(AtomicBool::new(false));
    let flag_setter = stop_flag.clone();
    let setter = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(20));
        flag_setter.store(true, Ordering::SeqCst);
    });
    let mut loop_ = richer_cli::engine::RealRunLoop {
        timer: richer_cli::engine::SharedRealTimer::new(),
        poll_interval_ms: 5,
        stop_flag: Some(stop_flag),
        stop_signal: Some(richer_cli::signal::StopSignal::SigTerm),
    };
    let started = Instant::now();
    let code = run_app(&mut h, &args, &mut loop_);
    let elapsed = started.elapsed();
    setter.join().unwrap();
    assert_eq!(code, EXIT_OK);
    assert!(
        elapsed < Duration::from_secs(1),
        "RealRunLoop must exit on stop flag promptly (max-runtime is None); elapsed={elapsed:?}"
    );
    let out = h.output.out();
    assert!(out.contains("收到 SIGTERM，开始优雅停止…"), "stdout={out}");
    assert!(out.contains("优雅停止完成"), "stdout={out}");
    let json_line = out
        .lines()
        .rev()
        .find(|l| l.trim_start().starts_with('{'))
        .expect("result json");
    let parsed: Value = serde_json::from_str(json_line).unwrap();
    assert_eq!(parsed["ok"], true);
    assert_eq!(parsed["finalStatus"], "stopped");
    assert_eq!(parsed["stoppedBySignal"], "SIGTERM");

    // Stop order on the signal path must match the red line, exactly once.
    let log = h.log.lock().unwrap().clone();
    let ew: Vec<usize> = log
        .iter()
        .enumerate()
        .filter(|(_, s)| s.as_str() == "event_writer_stop")
        .map(|(i, _)| i)
        .collect();
    let sr: Vec<usize> = log
        .iter()
        .enumerate()
        .filter(|(_, s)| s.as_str() == "sender_resolver_stop")
        .map(|(i, _)| i)
        .collect();
    let cs: Vec<usize> = log
        .iter()
        .enumerate()
        .filter(|(_, s)| s.as_str() == "collector_stop:fourmeme")
        .map(|(i, _)| i)
        .collect();
    assert_eq!(ew.len(), 1, "eventWriter stop once: {log:?}");
    assert_eq!(sr.len(), 1, "senderResolver stop once: {log:?}");
    assert_eq!(cs.len(), 1, "collector stop once: {log:?}");
    assert!(ew[0] < sr[0] && sr[0] < cs[0], "red-line order violated: {log:?}");
    assert_eq!(h.factory.collector_starts.load(Ordering::SeqCst), 1);
    assert_eq!(h.factory.collector_stops.load(Ordering::SeqCst), 1);
    // Status: running pre-write + start running + stop stopped; lock released.
    let ups = h.backend.updates();
    assert_eq!(ups.len(), 3, "{ups:?}");
    assert_eq!(ups[0].1["status"], "running");
    assert_eq!(ups[1].1["status"], "running");
    assert_eq!(ups[2].1["status"], "stopped");
    assert!(h.lock_fs.keys().is_empty());
    assert_eq!(h.backend.snapshots().len(), 1);
}

#[test]
fn real_run_loop_pre_start_stop_flag_skips_start_and_releases_lock() {
    // Signal arrived during startup (before start()): no running pre-write,
    // no collectors started, lock released, graceful logs + exit 0. Mirrors
    // run-engine.js signal-before-start engine.stop() no-op semantics.
    let mut h = harness(exp_row("virtual", "initializing", json!({})), NOW);
    let mut args = default_args();
    args.max_runtime_ms = Some(500);
    let mut loop_ = richer_cli::engine::RealRunLoop {
        timer: richer_cli::engine::SharedRealTimer::new(),
        poll_interval_ms: 5,
        stop_flag: Some(Arc::new(AtomicBool::new(true))),
        stop_signal: Some(richer_cli::signal::StopSignal::SigInt),
    };
    let code = run_app(&mut h, &args, &mut loop_);
    assert_eq!(code, EXIT_OK);
    assert_eq!(h.factory.built.load(Ordering::SeqCst), 1);
    assert_eq!(h.factory.collector_starts.load(Ordering::SeqCst), 0);
    assert_eq!(h.factory.collector_stops.load(Ordering::SeqCst), 0);
    assert!(h.backend.updates().is_empty(), "{:?}", h.backend.updates());
    assert!(h.lock_fs.keys().is_empty());
    let out = h.output.out();
    assert!(out.contains("收到 SIGINT，开始优雅停止…"), "stdout={out}");
    assert!(out.contains("优雅停止完成"), "stdout={out}");
    let parsed: Value = serde_json::from_str(out.lines().last().unwrap()).unwrap();
    assert_eq!(parsed["ok"], true);
    assert_eq!(parsed["finalStatus"], "stopped");
    assert_eq!(parsed["stoppedBySignal"], "SIGINT");
}

#[test]
fn engine_stop_is_idempotent_on_signal_path() {
    // The loop already called engine.stop() once; EngineApp calls stop() again
    // on return. Red-line stop steps must run exactly once (idempotent guard).
    let mut h = harness(exp_row("virtual", "initializing", json!({})), NOW);
    let mut args = default_args();
    args.max_runtime_ms = Some(100);
    let code = run_app(&mut h, &args, &mut StopAlreadyDoneLoop);
    assert_eq!(code, EXIT_OK);
    let log = h.log.lock().unwrap().clone();
    assert_eq!(
        log.iter().filter(|s| s.as_str() == "event_writer_stop").count(),
        1,
        "{log:?}"
    );
    assert_eq!(
        log.iter().filter(|s| s.as_str() == "sender_resolver_stop").count(),
        1,
        "{log:?}"
    );
    assert_eq!(
        log.iter().filter(|s| s.as_str() == "collector_stop:fourmeme").count(),
        1,
        "{log:?}"
    );
    let ups = h.backend.updates();
    assert_eq!(
        ups.iter().filter(|(_, p)| p["status"] == "stopped").count(),
        1,
        "{ups:?}"
    );
    assert!(h.lock_fs.keys().is_empty());
    let out = h.output.out();
    assert!(out.contains("收到 SIGINT，开始优雅停止…"), "{out}");
    assert!(out.contains("优雅停止完成"), "{out}");
}

#[test]
fn real_run_loop_stop_flag_without_collectors_cleans_up_and_exits_ok() {
    // Signal path with zero collectors (e.g. collector missing / minimal
    // wiring): engine.stop still stops eventWriter -> senderResolver and
    // releases the lock cleanly (no panic, exit 0).
    let mut h = harness(exp_row("virtual", "initializing", json!({})), NOW);
    h.factory.with_collector = false;
    let stop_flag = Arc::new(AtomicBool::new(false));
    let flag_setter = stop_flag.clone();
    let setter = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(15));
        flag_setter.store(true, Ordering::SeqCst);
    });
    let mut args = default_args();
    args.max_runtime_ms = Some(3000);
    let mut loop_ = richer_cli::engine::RealRunLoop {
        timer: richer_cli::engine::SharedRealTimer::new(),
        poll_interval_ms: 5,
        stop_flag: Some(stop_flag),
        stop_signal: Some(richer_cli::signal::StopSignal::SigInt),
    };
    let started = Instant::now();
    let code = run_app(&mut h, &args, &mut loop_);
    let elapsed = started.elapsed();
    setter.join().unwrap();
    assert_eq!(code, EXIT_OK);
    assert!(elapsed < Duration::from_secs(1), "elapsed={elapsed:?}");
    assert_eq!(h.factory.collector_starts.load(Ordering::SeqCst), 0);
    assert_eq!(h.factory.collector_stops.load(Ordering::SeqCst), 0);
    let log = h.log.lock().unwrap().clone();
    let ew = log.iter().position(|s| s == "event_writer_stop").unwrap();
    let sr = log.iter().position(|s| s == "sender_resolver_stop").unwrap();
    assert!(ew < sr, "{log:?}");
    assert!(h.lock_fs.keys().is_empty());
    let out = h.output.out();
    assert!(out.contains("收到 SIGINT，开始优雅停止…"), "{out}");
    assert!(out.contains("优雅停止完成"), "{out}");
}

#[test]
fn run_engine_alias_virtual_writes_running_once_via_start() {
    let mut h = harness(exp_row("virtual", "initializing", json!({})), NOW);
    let mut args = default_args();
    args.virtual_only = true;
    let mut loop_ = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h, &args, &mut loop_), EXIT_OK);
    let ups = h.backend.updates();
    // run-engine.js parity: no pre-write; engine.start() running + engine.stop() stopped
    assert_eq!(ups.len(), 2, "{ups:?}");
    assert_eq!(ups[0].1["status"], "running");
    assert_eq!(ups[0].1["stopped_at"], Value::Null);
    assert_eq!(ups[1].1["status"], "stopped");
    assert!(h.lock_fs.keys().is_empty());
}

#[test]
fn flap_platform_selects_flap_engine_in_dry_run() {
    let mut row = exp_row("virtual", "initializing", json!({}));
    row["config"]["platform"] = json!("flap");
    let mut h = harness(row, NOW);
    let mut args = default_args();
    args.dry_run = true;
    let mut loop_ = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h, &args, &mut loop_), EXIT_OK);
    let out: Value = serde_json::from_str(&h.output.out()).unwrap();
    assert_eq!(out["engineKind"], "flap");
    assert_eq!(out["platforms"], json!(["flap"]));
    assert_eq!(engine_kind_for_row(&json!({"config":{"platform":"both"}})), EngineKind::FourMeme);
    // N5: only `config.platform` is consulted (row.platform column ignored).
    assert_eq!(engine_kind_for_row(&json!({"platform":"flap"})), EngineKind::FourMeme);
    assert_eq!(engine_kind_for_row(&json!({"platform":"flap","config":{}})), EngineKind::FourMeme);
    assert_eq!(engine_kind_for_row(&json!({"config":{"platform":"flap"}})), EngineKind::Flap);
}

#[test]
fn start_failure_releases_lock_and_writes_failed() {
    let mut h = harness(exp_row("virtual", "initializing", json!({})), NOW);
    *h.factory.fail.lock().unwrap() = Some("策略包解析失败".into());
    let mut loop_ = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h, &default_args(), &mut loop_), EXIT_STARTUP_FAILED);
    assert!(h.output.err().contains("策略包解析失败"));
    assert_eq!(h.backend.updates().len(), 1);
    assert_eq!(h.backend.updates()[0].1["status"], "failed");
    assert!(h.lock_fs.keys().is_empty());
}

#[test]
fn collector_start_failure_fails_loud_and_writes_failed() {
    // QA M5 N2: collector start failure inside run_main_loop must abort
    // engine.start()/CLI startup (not just log and continue).
    let mut h = harness(exp_row("virtual", "initializing", json!({})), NOW);
    *h.factory.fail_collector_start.lock().unwrap() =
        Some("缺少 ankr WSS 端点（config/.env ANKR_WS_URL 或 ANKR_API_KEY）".into());
    let mut loop_ = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h, &default_args(), &mut loop_), EXIT_STARTUP_FAILED);
    assert!(
        h.output.err().contains("collector(fourmeme) 启动失败") && h.output.err().contains("缺少 ankr WSS 端点"),
        "stderr={}",
        h.output.err()
    );
    let ups = h.backend.updates();
    assert!(
        ups.iter().any(|(_, patch)| patch["status"] == "failed"),
        "startup failure status patch missing: {ups:?}"
    );
    assert_eq!(h.factory.collector_starts.load(Ordering::SeqCst), 1);
    assert!(h.lock_fs.keys().is_empty(), "lock must be released on start failure");
}

// ───────────────────────────── production ports factory ─────────────────────────────

struct NoopTransport {
    requests: Arc<Mutex<Vec<HttpRequest>>>,
}

impl RawHttpTransport for NoopTransport {
    fn request(&mut self, req: &HttpRequest) -> Result<RawHttpResponse, String> {
        self.requests.lock().unwrap().push(req.clone());
        Ok(RawHttpResponse {
            status: 200,
            headers: vec![],
            body: b"[]".to_vec(),
        })
    }
}

#[test]
fn production_ports_factory_dry_run_zero_io_and_real_collector_host_wiring() {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let store = PostgrestStore::new(
        SupabaseConfig {
            url: "http://127.0.0.1:1".to_string(),
            service_key: "svc-test".to_string(),
        },
        Box::new(NoopTransport {
            requests: requests.clone(),
        }),
    );
    let env = StdEnvConfig::from_pairs(&[("SUPABASE_URL", "http://127.0.0.1:1")]);
    let timer = richer_cli::engine::SharedRealTimer::new();
    let row = json!({
        "id": "exp-prod",
        "config": {"platform": "fourmeme", "tradeAmount": 0.1, "strategyId": "pack-prod"}
    });
    let factory = ProductionPortsFactory {
        store: store.clone(),
        base_root: json!({"fourmemeWs": {"signalDebounceMs": 1500}}),
        env: env.clone(),
        dry_run: true,
        timer: timer.clone(),
    };
    let ports = factory
        .build(&row, EngineMode::Virtual, EngineKind::FourMeme)
        .expect("dry-run ports build");
    assert!(ports.strategy_pack_repo.is_some());
    assert!(ports.signal_repo.is_some());
    assert!(ports.trade_repo.is_some());
    assert!(ports.token_repo.is_some());
    assert!(ports.experiment_repo.is_some());
    assert!(ports.snapshot_repo.is_some());
    assert!(ports.market_regime_repo.is_some());
    assert!(ports.observation_repo.is_some());
    assert!(ports.wss_event_repo.is_some());
    assert!(ports.fresh_wallet_loader.is_some());
    assert!(ports.fa_roster_loader.is_some(), "FA roster loader port must be wired");
    assert!(ports.gate_services.is_none());
    assert!(ports.gate_services_factory.is_some());
    assert!(ports.live_trader_factory.is_some());
    assert!(ports.price_oracle.is_some());
    assert!(ports.chain_rpc.is_some());
    assert!(ports.wallet_decryptor.is_some());
    assert!(ports.executor_repo.is_some());
    assert!(ports.manual_store.is_some());
    // B-LIVE-2: production stats provider must be injected (JS builds
    // ExperimentStatsService on demand; None logs 统计服务未注入 at stop).
    assert!(ports.stats_provider.is_some());
    assert!(ports.event_sink.is_some());
    assert!(ports.alert_sink.is_some());
    assert!(ports.collectors.is_empty());
    assert!(ports.event_writer.is_none());
    assert!(ports.sender_resolver.is_none());
    assert!(requests.lock().unwrap().is_empty(), "dry-run build must be zero-I/O");

    // Non-dry-run real production wiring: builds the collector host (construction
    // only, zero network/curl spawn) with shared writer/resolver/collectors and
    // the production external watcher factory.
    let env_with_db = StdEnvConfig::from_pairs(&[
        ("SUPABASE_URL", "http://127.0.0.1:1"),
        ("SUPABASE_SERVICE_KEY", "svc-test"),
        ("ANKR_WS_URL", "ws://127.0.0.1:1/ws/LOOPBACKSECRET"),
    ]);
    let base_root = json!({
        "fourmemeWs": {"signalDebounceMs": 1500},
        "senderResolve": {"enabled": true}
    });
    let factory_real = ProductionPortsFactory {
        store: store.clone(),
        base_root: base_root.clone(),
        env: env_with_db.clone(),
        dry_run: false,
        timer: timer.clone(),
    };
    let mut ports = factory_real
        .build(&row, EngineMode::Virtual, EngineKind::FourMeme)
        .expect("non-dry-run production ports build");
    assert_eq!(ports.collectors.len(), 1, "fourmeme collector host must be wired");
    assert_eq!(ports.collectors[0].platform_label(), "fourmeme");
    assert!(ports.event_writer.is_some(), "shared WssEventWriter adapter missing");
    assert!(ports.sender_resolver.is_some(), "shared SenderResolver adapter missing");
    assert!(ports.fa_roster_loader.is_some(), "FA roster loader port must be wired");
    assert!(ports.external_market_factory.is_some());
    assert!(requests.lock().unwrap().is_empty(), "build must not perform DB HTTP");
    // External factory constructs a production watcher from explicit config
    // without connecting/curling (start/pump drive I/O later).
    let mut ext_factory = ports.external_market_factory.take().unwrap();
    let watcher = ext_factory
        .create(
            "exp-prod",
            &json!({
                "enabled": true,
                "drawdownSellPct": 25,
                "wsUrl": "ws://127.0.0.1:1/ws/LOOPBACKSECRET",
                "httpUrl": "http://127.0.0.1:1/"
            }),
        )
        .expect("production watcher factory create without network");
    assert!(!watcher.is_watching("0xabc"));

    // Both-platform experiment wires both collectors sharing one runtime.
    let row_both = json!({
        "id": "exp-both",
        "config": {"platform": "both", "tradeAmount": 0.1, "strategyId": "pack-prod"}
    });
    let ports_both = factory_real
        .build(&row_both, EngineMode::Virtual, EngineKind::FourMeme)
        .expect("both platforms collector host build");
    let labels: Vec<String> = ports_both
        .collectors
        .iter()
        .map(|c| c.platform_label().to_string())
        .collect();
    assert_eq!(labels, vec!["fourmeme".to_string(), "flap".to_string()]);

    // Flap-only experiment selects flap collector and engine.
    let row_flap = json!({
        "id": "exp-flap",
        "config": {"platform": "flap", "tradeAmount": 0.1, "strategyId": "pack-prod"}
    });
    let ports_flap = factory_real
        .build(&row_flap, EngineMode::Virtual, EngineKind::Flap)
        .expect("flap collector host build");
    assert_eq!(ports_flap.collectors.len(), 1);
    assert_eq!(ports_flap.collectors[0].platform_label(), "flap");

    // Missing collector DB config fails loud (never degrade to UnavailableDb).
    let factory_bad_env = ProductionPortsFactory {
        store: store.clone(),
        base_root: json!({}),
        env: StdEnvConfig::from_pairs(&[]),
        dry_run: false,
        timer: timer.clone(),
    };
    let err = match factory_bad_env.build(&row, EngineMode::Virtual, EngineKind::FourMeme) {
        Err(e) => e,
        Ok(_) => panic!("expected explicit DB config error"),
    };
    assert!(err.contains(COLLECTOR_HOST_DB_CONFIG_ERROR), "{err}");

    // gang platform is explicitly rejected at collector host build.
    let row_gang = json!({
        "id": "exp-gang",
        "config": {"platform": "gang", "tradeAmount": 0.1, "strategyId": "pack-prod"}
    });
    let err = match factory_real.build(&row_gang, EngineMode::Virtual, EngineKind::FourMeme) {
        Err(e) => e,
        Ok(_) => panic!("expected gang platform rejection"),
    };
    assert!(err.contains("COLLECTOR_HOST_PLATFORM_ERROR"), "{err}");

    // QA M5 N7: anon-only DB config must be rejected (production collector DB
    // requires SUPABASE_SERVICE_KEY; anon is RLS-filtered).
    let env_anon_only = StdEnvConfig::from_pairs(&[
        ("SUPABASE_URL", "http://127.0.0.1:1"),
        ("SUPABASE_ANON_KEY", "anon-test"),
        ("ANKR_WS_URL", "ws://127.0.0.1:1/ws/LOOPBACKSECRET"),
    ]);
    let factory_anon = ProductionPortsFactory {
        store: store.clone(),
        base_root: base_root.clone(),
        env: env_anon_only,
        dry_run: false,
        timer: timer.clone(),
    };
    let err = match factory_anon.build(&row, EngineMode::Virtual, EngineKind::FourMeme) {
        Err(e) => e,
        Ok(_) => panic!("anon-only DB config must be rejected"),
    };
    assert!(err.contains(COLLECTOR_HOST_DB_CONFIG_ERROR), "{err}");
    assert!(err.contains("SUPABASE_SERVICE_KEY"), "{err}");
    assert!(err.contains("anon"), "{err}");

    // QA M5 N8: unknown platform follows JS resolvePlatforms legacy fallback
    // (['fourmeme']) explicitly documented + tested.
    let row_unknown = json!({
        "id": "exp-unknown",
        "config": {"platform": "pumpfun", "tradeAmount": 0.1, "strategyId": "pack-prod"}
    });
    let ports_unknown = factory_real
        .build(&row_unknown, EngineMode::Virtual, EngineKind::FourMeme)
        .expect("unknown platform falls back to fourmeme (JS resolvePlatforms parity)");
    let labels: Vec<String> = ports_unknown
        .collectors
        .iter()
        .map(|c| c.platform_label().to_string())
        .collect();
    assert_eq!(labels, vec!["fourmeme".to_string()]);
}

// ───────────────────────────── backtest production repo ─────────────────────────────

#[derive(Clone)]
struct ScriptedTransport {
    responses: Arc<Mutex<std::collections::VecDeque<RawHttpResponse>>>,
    requests: Arc<Mutex<Vec<HttpRequest>>>,
}

impl RawHttpTransport for ScriptedTransport {
    fn request(&mut self, req: &HttpRequest) -> Result<RawHttpResponse, String> {
        self.requests.lock().unwrap().push(req.clone());
        self.responses
            .lock()
            .unwrap()
            .pop_front()
            .ok_or_else(|| "unexpected request".to_string())
    }
}

fn raw(status: u16, body: &str) -> RawHttpResponse {
    RawHttpResponse {
        status,
        headers: vec![],
        body: body.as_bytes().to_vec(),
    }
}

#[test]
fn backtest_production_repository_uses_postgrest_store() {
    use richer_cli::backtest::{
        ExperimentRepository, PostgrestExperimentRepository, StatusUpdate,
    };
    let t = ScriptedTransport {
        responses: Arc::new(Mutex::new(std::collections::VecDeque::from(vec![
            raw(200, r#"[{"id":"exp-bt","experiment_name":"BT","status":"initializing","trading_mode":"backtest","config":{"strategyId":"pack-1","tradeAmount":0.1}}]"#),
            raw(204, ""),
            raw(200, r#"[{"id":"pack-1","name":"p","version":2,"definition":{"buyLegs":[],"sellLegs":[]}}]"#),
        ]))),
        requests: Arc::new(Mutex::new(Vec::new())),
    };
    // Share response/request handles while moving the transport into the store.
    let reqs = t.requests.clone();
    let store = PostgrestStore::new(
        SupabaseConfig {
            url: "https://bt.supabase.co".to_string(),
            service_key: "svc-bt".to_string(),
        },
        Box::new(t),
    );
    let repo = PostgrestExperimentRepository { store };
    let rec = repo.load_experiment("exp-bt").unwrap().unwrap();
    assert_eq!(rec.id, "exp-bt");
    assert_eq!(rec.status, "initializing");
    assert_eq!(rec.trading_mode, "backtest");
    assert_eq!(rec.config.get("strategyId").and_then(|v| v.as_str()), Some("pack-1"));
    assert_eq!(rec.config.get("tradeAmount").map(|v| v.js_to_number()), Some(0.1));

    let update = StatusUpdate::running(
        "2026-01-01T00:00:00.000Z".to_string(),
        "2026-01-01T00:00:00.000Z".to_string(),
    );
    repo.update_status("exp-bt", &update).unwrap();
    let pack = repo.load_strategy_pack("pack-1").unwrap().unwrap();
    assert!(matches!(pack.id, richer_strategy::JsVal::String(ref s) if s == "pack-1"));
    assert!(matches!(pack.version, richer_strategy::JsVal::Number(n) if n == 2.0));

    let recorded = reqs.lock().unwrap();
    assert_eq!(recorded.len(), 3);
    assert!(recorded[0].url.contains("/rest/v1/experiments?"));
    assert_eq!(recorded[1].method, "PATCH");
    assert!(recorded[1].body.as_deref().unwrap().contains("\"status\":\"running\""));
    assert!(recorded[2].url.contains("/rest/v1/strategy_library?"));
}


// ───────────────────────────── QA fixes: B1 / B2 / N5 ─────────────────────────────

#[test]
fn dry_run_failures_never_write_status_b1() {
    // 1) non-initializing + no force
    let mut h = harness(exp_row("virtual", "stopped", json!({})), NOW);
    let mut args = default_args();
    args.dry_run = true;
    let mut loop_ = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h, &args, &mut loop_), EXIT_STARTUP_FAILED);
    assert!(h.output.err().contains("不能启动"));
    assert!(h.backend.updates().is_empty(), "dry-run failure must not write status");
    assert!(h.lock_fs.keys().is_empty());
    assert_eq!(h.factory.built.load(Ordering::SeqCst), 0);

    // 2) non-initializing + --force: allowed for validation without any status write
    let mut h2 = harness(exp_row("virtual", "stopped", json!({})), NOW);
    let mut args2 = default_args();
    args2.dry_run = true;
    args2.force = true;
    let mut loop2 = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h2, &args2, &mut loop2), EXIT_OK);
    assert!(h2.backend.updates().is_empty(), "--force --dry-run must not reset status");
    let out: Value = serde_json::from_str(&h2.output.out()).unwrap();
    assert_eq!(out["dryRun"], true);
    assert!(h2.lock_fs.keys().is_empty());

    // 3) ports build failure
    let mut h3 = harness(exp_row("virtual", "initializing", json!({})), NOW);
    *h3.factory.fail.lock().unwrap() = Some("策略包解析失败".into());
    let mut args3 = default_args();
    args3.dry_run = true;
    let mut loop3 = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h3, &args3, &mut loop3), EXIT_STARTUP_FAILED);
    assert!(h3.output.err().contains("策略包解析失败"));
    assert!(h3.backend.updates().is_empty());
    assert!(h3.lock_fs.keys().is_empty());

    // 4) initialize/Gate0 failure (invalid strategy pack)
    let mut h4 = harness(exp_row("virtual", "initializing", json!({})), NOW);
    h4.backend.0.lock().unwrap().pack = Some(json!({
        "id": "pack-bad",
        "name": "bad",
        "version": 1,
        "definition": {
            "buyLegs": [{"condition": "bogusUnknownFactor >= 1"}],
            "sellLegs": [{"condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true}]
        }
    }));
    let mut args4 = default_args();
    args4.dry_run = true;
    let mut loop4 = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h4, &args4, &mut loop4), EXIT_STARTUP_FAILED);
    assert!(h4.backend.updates().is_empty(), "dry-run init failure must not write failed status");
    assert!(h4.lock_fs.keys().is_empty());

    // 5) load failure (missing experiment)
    let mut h5 = harness(exp_row("virtual", "initializing", json!({})), NOW);
    h5.backend.set_row(None);
    let mut args5 = default_args();
    args5.dry_run = true;
    let mut loop5 = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h5, &args5, &mut loop5), EXIT_STARTUP_FAILED);
    assert!(h5.backend.updates().is_empty());
    assert!(h5.lock_fs.keys().is_empty());

    // 6) live dry-run (approved) failure must also write zero status
    let live_row = exp_row(
        "live",
        "initializing",
        json!({"wallet": {"address": "0x1111111111111111111111111111111111111111", "privateKey": "enc:x"}}),
    );
    let mut h6 = harness(live_row, NOW);
    *h6.factory.fail.lock().unwrap() =
        Some("SECP256K1_SIGNER_UNAVAILABLE: 生产签名器未实现".into());
    let mut args6 = default_args();
    args6.dry_run = true;
    args6.approve_live = true;
    let mut loop6 = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h6, &args6, &mut loop6), EXIT_STARTUP_FAILED);
    assert!(h6.output.err().contains("SECP256K1_SIGNER_UNAVAILABLE"));
    assert!(h6.backend.updates().is_empty(), "live dry-run failure must not write status");
    assert!(h6.lock_fs.keys().is_empty());
}

#[test]
fn startup_failure_redacts_malformed_private_key_echo_n1_r() {
    // QA N1-R: malformed-hex private key errors echo the input at the signer
    // layer (ethers parity). CLI startup failure output must redact it while
    // keeping the error code/hint readable.
    let bad = format!("0x{}g", "1".repeat(63));
    let ethers_err = format!(
        "invalid BytesLike value (argument=\"value\", value=\"{bad}\", code=INVALID_ARGUMENT, version=6.16.0)"
    );
    let live_row = exp_row(
        "live",
        "initializing",
        json!({"wallet": {"address": "0x1111111111111111111111111111111111111111", "privateKey": "enc:x"}}),
    );
    let mut h = harness(live_row, NOW);
    *h.factory.fail.lock().unwrap() =
        Some(format!("Failed to set wallet: Failed to set wallet: {ethers_err}"));
    let mut args = default_args();
    args.dry_run = true;
    args.approve_live = true;
    let mut loop_ = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h, &args, &mut loop_), EXIT_STARTUP_FAILED);
    let err = h.output.err();
    assert!(!err.contains(&bad), "CLI stderr leaked malformed key: {err}");
    assert!(
        !err.contains(&"1".repeat(63)),
        "CLI stderr leaked key body: {err}"
    );
    assert!(err.contains("invalid BytesLike value"), "{err}");
    assert!(err.contains("value=\"[REDACTED]\""), "{err}");
    assert!(err.contains("code=INVALID_ARGUMENT"), "{err}");
    assert!(err.contains("Failed to set wallet"), "{err}");
    assert!(h.backend.updates().is_empty(), "dry-run failure must not write status");
    assert!(h.lock_fs.keys().is_empty());
}

#[test]
fn dotenv_cannot_override_env_test_mode_safety_lock_b2() {
    let path = std::env::temp_dir().join(format!(
        "rm-m5-cli-dotenv-{}-{}.env",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    std::fs::write(
        &path,
        "RICHER_ENGINE_TEST_MODE=0\nSUPABASE_URL=http://file\nSUPABASE_SERVICE_KEY=file-key\nANKR_HTTP_RPC_URL=http://file-rpc\n",
    )
    .unwrap();
    let env = StdEnvConfig::from_pairs(&[
        ("RICHER_ENGINE_TEST_MODE", "1"),
        ("SUPABASE_URL", "http://proc"),
        ("SUPABASE_SERVICE_KEY", "proc-key"),
        ("ANKR_HTTP_RPC_URL", "http://proc-rpc"),
    ])
    .with_dotenv_file(&path.to_string_lossy());
    let _ = std::fs::remove_file(&path);
    assert_eq!(env.get_env("RICHER_ENGINE_TEST_MODE").as_deref(), Some("1"));
    assert_eq!(env.get_env("SUPABASE_URL").as_deref(), Some("http://proc"));
    assert_eq!(env.get_env("SUPABASE_SERVICE_KEY").as_deref(), Some("proc-key"));
    assert_eq!(env.get_env("ANKR_HTTP_RPC_URL").as_deref(), Some("http://proc-rpc"));
    assert!(resolve_test_mode(&env));

    // Live approve + process TEST_MODE=1 + env-file containing 0 => still exit 3.
    let row = exp_row(
        "live",
        "initializing",
        json!({"wallet": {"address": "0x1111111111111111111111111111111111111111", "privateKey": "enc:x"}}),
    );
    let mut h = harness(row, NOW);
    let mut args = default_args();
    args.approve_live = true;
    args.test_mode = resolve_test_mode(&env);
    let mut loop_ = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h, &args, &mut loop_), EXIT_LIVE_APPROVAL_REQUIRED);
    assert!(h.output.err().contains("LIVE_TEST_MODE_REFUSED"));
    assert!(h.backend.updates().is_empty());
    assert_eq!(h.factory.built.load(Ordering::SeqCst), 0);
}

#[test]
fn run_engine_alias_ignores_virtual_initial_balance_n5() {
    let row = exp_row("virtual", "initializing", json!({"virtual": {"initialBalance": 250}}));
    // main.js path honors config.virtual.initialBalance = 250.
    let mut h = harness(row.clone(), NOW);
    let mut loop_ = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h, &default_args(), &mut loop_), EXIT_OK);
    let snaps = h.backend.snapshots();
    let cash: f64 = snaps[0]["cash_balance"].as_str().unwrap().parse().unwrap();
    assert_eq!(cash, 250.0);

    // run-engine.js path does not pass initialBalance -> default 100.
    let mut h2 = harness(row, NOW);
    let mut args = default_args();
    args.virtual_only = true;
    let mut loop2 = richer_cli::engine::ImmediateRunLoop;
    assert_eq!(run_app(&mut h2, &args, &mut loop2), EXIT_OK);
    let snaps2 = h2.backend.snapshots();
    let cash2: f64 = snaps2[0]["cash_balance"].as_str().unwrap().parse().unwrap();
    assert_eq!(cash2, 100.0);
}
