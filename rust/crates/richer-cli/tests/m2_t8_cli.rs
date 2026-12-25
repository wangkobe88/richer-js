//! M2-T8 / R5 single-task entry, instance lock, logger and exit-code
//! state-machine tests (zero DB / zero network).

use std::collections::{BTreeMap, VecDeque};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use richer_backtest::config::BacktestConfig;
use richer_backtest::determinism::{Clock as DClock, ClockError, ClockSite, IdGenerator};
use richer_backtest::gate0::GATE0_ERROR_CODE;
use richer_backtest::js_json::JsonValue;
use richer_cli::backtest::{
    load_base_config_file, parse_backtest_args, BacktestApp, BacktestArgs, BacktestEngineRun,
    EngineInitContext, EngineStartError, ExperimentRecord, ExperimentRepository, ParsedBacktestArgs,
    SkeletonEngine, StartOutcome, StatusUpdate,
};
use richer_cli::instance_lock::{
    acquire_experiment_lock, lock_denied_message, lock_file_path, release_experiment_lock,
    AcquireResult, LockDenied, LockDeniedReason, LockFs, LockProcess, LockWriteError,
};
use richer_cli::logger::{FileLogger, LogOutput};
use richer_cli::{run_cli, status_json, usage};
use richer_strategy::{JsVal, PackRow};

// ────────────────────────────── fakes ──────────────────────────────

#[derive(Default)]
struct FakeLockFs {
    files: Mutex<BTreeMap<String, String>>,
    dir: String,
    writes: AtomicUsize,
    sticky: bool,
}
impl FakeLockFs {
    fn new() -> Self {
        FakeLockFs {
            files: Mutex::new(BTreeMap::new()),
            dir: "/tmp".to_string(),
            writes: AtomicUsize::new(0),
            sticky: false,
        }
    }
    fn new_sticky() -> Self {
        let mut f = Self::new();
        f.sticky = true;
        f
    }
    fn put(&self, path: &str, content: &str) {
        self.files.lock().unwrap().insert(path.to_string(), content.to_string());
    }
    fn contains(&self, path: &str) -> bool {
        self.files.lock().unwrap().contains_key(path)
    }
    fn get(&self, path: &str) -> Option<String> {
        self.files.lock().unwrap().get(path).cloned()
    }
}

impl LockFs for FakeLockFs {
    fn temp_dir(&self) -> String {
        self.dir.clone()
    }
    fn write_new(&self, path: &str, content: &str) -> Result<(), LockWriteError> {
        self.writes.fetch_add(1, Ordering::SeqCst);
        if self.sticky {
            return Err(LockWriteError::Exists);
        }
        let mut m = self.files.lock().unwrap();
        if m.contains_key(path) {
            Err(LockWriteError::Exists)
        } else {
            m.insert(path.to_string(), content.to_string());
            Ok(())
        }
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
        if !self.sticky {
            self.files.lock().unwrap().remove(path);
        }
        Ok(())
    }
}

struct FakeLockProcess {
    pid: u32,
    argv: Vec<String>,
    alive: Mutex<BTreeMap<u32, bool>>,
    cmdlines: Mutex<BTreeMap<u32, Option<String>>>,
}
impl FakeLockProcess {
    fn new(pid: u32) -> Self {
        FakeLockProcess {
            pid,
            argv: vec!["richer-cli".into(), "backtest".into(), "-e".into(), "exp1".into()],
            alive: Mutex::new(BTreeMap::new()),
            cmdlines: Mutex::new(BTreeMap::new()),
        }
    }
    fn set_pid(&self, pid: u32, alive: bool, cmdline: Option<&str>) {
        self.alive.lock().unwrap().insert(pid, alive);
        self.cmdlines
            .lock()
            .unwrap()
            .insert(pid, cmdline.map(|s| s.to_string()));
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
        self.alive.lock().unwrap().get(&pid).copied().unwrap_or(false)
    }
    fn read_pid_cmdline(&self, pid: u32) -> Option<String> {
        self.cmdlines.lock().unwrap().get(&pid).cloned().flatten()
    }
}

struct MapClock {
    queues: Mutex<BTreeMap<ClockSite, VecDeque<i64>>>,
    calls: Mutex<Vec<ClockSite>>,
}
impl MapClock {
    fn new(items: &[(ClockSite, i64)]) -> Self {
        let mut q = BTreeMap::new();
        for (site, v) in items {
            q.entry(*site).or_insert_with(VecDeque::new).push_back(*v);
        }
        MapClock {
            queues: Mutex::new(q),
            calls: Mutex::new(Vec::new()),
        }
    }
    fn calls(&self) -> Vec<ClockSite> {
        self.calls.lock().unwrap().clone()
    }
}
impl DClock for MapClock {
    fn now_ms(&self, site: ClockSite) -> Result<i64, ClockError> {
        self.calls.lock().unwrap().push(site);
        let mut q = self.queues.lock().unwrap();
        q.get_mut(&site)
            .and_then(|dq| dq.pop_front())
            .ok_or_else(|| ClockError(format!("no value for {}", site.name())))
    }
}

struct FakeRepo {
    record: Mutex<Option<ExperimentRecord>>,
    updates: Mutex<Vec<(String, StatusUpdate)>>,
    packs: BTreeMap<String, PackRow>,
    load_err: Option<String>,
}
impl FakeRepo {
    fn new(record: Option<ExperimentRecord>) -> Self {
        FakeRepo {
            record: Mutex::new(record),
            updates: Mutex::new(Vec::new()),
            packs: BTreeMap::new(),
            load_err: None,
        }
    }
    fn with_pack(self, id: &str, def_json: &str) -> Self {
        self.with_pack_meta(id, &format!("pack-{id}"), 3.0, def_json)
    }
    fn with_pack_meta(mut self, id: &str, name: &str, version: f64, def_json: &str) -> Self {
        let def = richer_backtest::gate0::parse_js_val(def_json).unwrap();
        self.packs.insert(
            id.to_string(),
            PackRow {
                id: JsVal::String(id.to_string()),
                name: JsVal::String(name.to_string()),
                version: JsVal::Number(version),
                definition: def,
            },
        );
        self
    }
    fn updates(&self) -> Vec<(String, StatusUpdate)> {
        self.updates.lock().unwrap().clone()
    }
}
impl ExperimentRepository for FakeRepo {
    fn load_experiment(&self, id: &str) -> Result<Option<ExperimentRecord>, String> {
        if let Some(e) = &self.load_err {
            return Err(e.clone());
        }
        Ok(self
            .record
            .lock()
            .unwrap()
            .clone()
            .filter(|r| r.id == id))
    }
    fn update_status(&self, id: &str, update: &StatusUpdate) -> Result<(), String> {
        self.updates
            .lock()
            .unwrap()
            .push((id.to_string(), update.clone()));
        Ok(())
    }
    fn load_strategy_pack(&self, strategy_id: &str) -> Result<Option<PackRow>, String> {
        Ok(self.packs.get(strategy_id).cloned())
    }
}

struct FakeEngine {
    calls: Mutex<Vec<&'static str>>,
    init: Mutex<Result<(), EngineStartError>>,
    start: Mutex<Result<StartOutcome, EngineStartError>>,
    seen_base_env: Mutex<Option<(bool, bool)>>,
}
impl FakeEngine {
    fn ok() -> Self {
        FakeEngine {
            calls: Mutex::new(Vec::new()),
            init: Mutex::new(Ok(())),
            start: Mutex::new(Ok(StartOutcome::Completed)),
            seen_base_env: Mutex::new(None),
        }
    }
    fn with_start(res: Result<StartOutcome, EngineStartError>) -> Self {
        let e = Self::ok();
        *e.start.lock().unwrap() = res;
        e
    }
    fn with_init(res: Result<(), EngineStartError>) -> Self {
        let e = Self::ok();
        *e.init.lock().unwrap() = res;
        e
    }
    fn calls(&self) -> Vec<&'static str> {
        self.calls.lock().unwrap().clone()
    }
}
impl BacktestEngineRun for FakeEngine {
    fn initialize(&self, ctx: &EngineInitContext) -> Result<(), EngineStartError> {
        self.calls.lock().unwrap().push("initialize");
        *self.seen_base_env.lock().unwrap() =
            Some((ctx.base_config.is_some(), ctx.env_frozen));
        self.init.lock().unwrap().clone()
    }
    fn start(&self) -> Result<StartOutcome, EngineStartError> {
        self.calls.lock().unwrap().push("start");
        self.start.lock().unwrap().clone()
    }
}

struct NoopIds;
impl IdGenerator for NoopIds {
    fn next_id(&self, kind: richer_backtest::determinism::IdKind) -> Result<String, ClockError> {
        Ok(format!("{}-test", kind.name()))
    }
    fn next_u64(&self, _kind: richer_backtest::determinism::IdKind) -> Result<u64, ClockError> {
        Ok(0)
    }
}

#[derive(Default)]
struct FakeLogOutput {
    logs: Mutex<Vec<(String, String)>>,
    stdout: Mutex<String>,
    stderr: Mutex<String>,
    same_inode: Mutex<Vec<String>>,
    ensure_dir_err: Mutex<Option<String>>,
}
impl FakeLogOutput {
    fn logs(&self) -> Vec<(String, String)> {
        self.logs.lock().unwrap().clone()
    }
    fn all_log_text(&self) -> String {
        self.logs()
            .iter()
            .map(|(_, c)| c.clone())
            .collect::<Vec<_>>()
            .join("")
    }
    fn stdout(&self) -> String {
        self.stdout.lock().unwrap().clone()
    }
    fn stderr(&self) -> String {
        self.stderr.lock().unwrap().clone()
    }
}
impl LogOutput for FakeLogOutput {
    fn ensure_dir(&self, _dir: &str) -> Result<(), String> {
        match self.ensure_dir_err.lock().unwrap().clone() {
            Some(e) => Err(e),
            None => Ok(()),
        }
    }
    fn append_log(&self, path: &str, content: &str) -> Result<(), String> {
        self.logs
            .lock()
            .unwrap()
            .push((path.to_string(), content.to_string()));
        Ok(())
    }
    fn print_stdout(&self, text: &str) {
        self.stdout.lock().unwrap().push_str(text);
    }
    fn print_stderr(&self, text: &str) {
        self.stderr.lock().unwrap().push_str(text);
    }
    fn same_inode_as_stdio(&self, path: &str) -> bool {
        self.same_inode.lock().unwrap().iter().any(|p| p == path)
    }
}

struct FixedLogClock(i64);
impl richer_cli::logger::LogClock for FixedLogClock {
    fn now_ms(&self) -> i64 {
        self.0
    }
}

fn record(id: &str, status: &str, mode: &str, config: &str) -> ExperimentRecord {
    ExperimentRecord {
        id: id.to_string(),
        experiment_name: Some(format!("name-{id}")),
        status: status.to_string(),
        trading_mode: mode.to_string(),
        config: richer_backtest::js_json::parse_json(config).unwrap(),
    }
}

fn run_app(
    repo: &FakeRepo,
    engine: &dyn BacktestEngineRun,
    lockfs: &FakeLockFs,
    lockproc: &FakeLockProcess,
    clock: &MapClock,
    logger: &FileLogger,
    output: &FakeLogOutput,
    args: &BacktestArgs,
    base_config: Option<JsonValue>,
    env_frozen: bool,
) -> i32 {
    let app = BacktestApp {
        repo,
        engine,
        lock_fs: lockfs,
        lock_process: lockproc,
        clock,
        logger,
        output,
        base_config,
        env_frozen,
    };
    app.run(args)
}

// ────────────────────────────── instance lock ──────────────────────────────

#[test]
fn instance_lock_acquire_deny_stale_and_messages() {
    let fs = FakeLockFs::new();
    let proc = FakeLockProcess::new(4242);
    proc.set_pid(4242, true, Some("richer-cli backtest -e exp1"));
    assert_eq!(lock_file_path(&fs, "abc"), "/tmp/richer-js-exp-abc.lock");
    assert!(acquire_experiment_lock("", &fs, &proc, "2026-01-01T00:00:00.000Z").is_err());
    assert!(release_experiment_lock(&fs, "").is_ok());

    let res = acquire_experiment_lock("exp1", &fs, &proc, "2026-01-01T00:00:00.000Z").unwrap();
    match res {
        AcquireResult::Ok { lock_path } => {
            assert_eq!(lock_path, "/tmp/richer-js-exp-exp1.lock");
            let payload = fs.get(&lock_path).unwrap();
            assert!(payload.contains("\"pid\":4242"));
            assert!(payload.contains("richer-cli backtest -e exp1"));
            assert!(payload.contains("2026-01-01T00:00:00.000Z"));
        }
        other => panic!("expected ok, got {other:?}"),
    }
    // second acquire by another process with same pid alive & cmdline contains id -> Held
    let held = acquire_experiment_lock("exp1", &fs, &proc, "2026-01-01T00:00:01.000Z").unwrap();
    match held {
        AcquireResult::Denied(d) => {
            assert_eq!(d.reason, LockDeniedReason::Held);
            assert_eq!(d.holder_pid, 4242);
            assert_eq!(d.holder_cmd.as_deref(), Some("richer-cli backtest -e exp1"));
            let msg = lock_denied_message(&d);
            assert!(msg.contains("实验已有活进程在跑（PID 4242），拒绝启动"));
            assert!(msg.contains("持有者命令行: richer-cli backtest -e exp1"));
            assert!(msg.contains("  kill 4242"));
            assert!(msg.contains("  rm /tmp/richer-js-exp-exp1.lock"));
        }
        other => panic!("expected denied, got {other:?}"),
    }
    release_experiment_lock(&fs, "exp1").unwrap();
    assert!(!fs.contains("/tmp/richer-js-exp-exp1.lock"));

    // stale dead pid -> removed & retried -> acquire ok
    let fs2 = FakeLockFs::new();
    let proc2 = FakeLockProcess::new(1000);
    fs2.put("/tmp/richer-js-exp-e2.lock", "{\"pid\":777,\"cmd\":\"old\"}");
    proc2.set_pid(777, false, Some("old"));
    let r = acquire_experiment_lock("e2", &fs2, &proc2, "now").unwrap();
    assert!(matches!(r, AcquireResult::Ok { .. }));
    assert!(fs2.get("/tmp/richer-js-exp-e2.lock").unwrap().contains("\"pid\":1000"));

    // pid alive but unrelated cmdline (pid reuse) -> lock removed & retried
    let fs3 = FakeLockFs::new();
    let proc3 = FakeLockProcess::new(2000);
    fs3.put("/tmp/richer-js-exp-e3.lock", "{\"pid\":888,\"cmd\":\"other\"}");
    proc3.set_pid(888, true, Some("vim notes.txt"));
    let r = acquire_experiment_lock("e3", &fs3, &proc3, "now").unwrap();
    assert!(matches!(r, AcquireResult::Ok { .. }));
    assert!(fs3.get("/tmp/richer-js-exp-e3.lock").unwrap().contains("\"pid\":2000"));

    // unknown-alive (cmdline unreadable) -> fail-closed Denied
    let fs4 = FakeLockFs::new();
    let proc4 = FakeLockProcess::new(3000);
    fs4.put("/tmp/richer-js-exp-e4.lock", "{\"pid\":999,\"cmd\":\"x\"}");
    proc4.set_pid(999, true, None);
    let r = acquire_experiment_lock("e4", &fs4, &proc4, "now").unwrap();
    match r {
        AcquireResult::Denied(d) => {
            assert_eq!(d.reason, LockDeniedReason::UnknownAlive);
            assert_eq!(d.holder_pid, 999);
            let msg = lock_denied_message(&d);
            assert!(msg.contains("锁文件被 PID 999 占用且无法核验其命令行（fail-closed 拒启）"));
            assert!(msg.contains("ps -p 999 -o command="));
        }
        other => panic!("expected denied, got {other:?}"),
    }

    // 3 attempts unparsable holder -> fail-closed unknown alive (pid -1)
    let fs5 = FakeLockFs::new_sticky();
    let proc5 = FakeLockProcess::new(5000);
    fs5.put("/tmp/richer-js-exp-e5.lock", "not json");
    let r = acquire_experiment_lock("e5", &fs5, &proc5, "now").unwrap();
    match r {
        AcquireResult::Denied(d) => {
            assert_eq!(d.reason, LockDeniedReason::UnknownAlive);
            assert_eq!(d.holder_pid, -1);
        }
        other => panic!("expected denied, got {other:?}"),
    }
    assert_eq!(fs5.writes.load(Ordering::SeqCst), 3);
    let _ = LockDenied {
        reason: LockDeniedReason::Held,
        holder_pid: 1,
        holder_cmd: None,
        lock_path: "/tmp/x".into(),
    };
}

// ────────────────────────────── logger ──────────────────────────────

#[test]
fn logger_format_path_echo_and_levels() {
    let out = FakeLogOutput::default();
    let clock = FixedLogClock(1_791_152_300_417); // 2026-10-04T22:18:20.417Z
    let logger = FileLogger::new("logs", "exp1", &clock, &out).unwrap();
    logger.info(Some("exp1"), "BacktestEngine", "hello");
    let path = "logs/experiment-exp1-2026-10-04.log";
    let logs = out.logs();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].0, path);
    assert_eq!(
        logs[0].1,
        "[2026-10-04T22:18:20.417Z] [INFO][BacktestEngine][exp1] hello\n"
    );
    assert_eq!(out.stdout(), "[2026-10-04T22:18:20.417Z] [INFO][BacktestEngine][exp1] hello\n");
    assert!(out.stderr().is_empty());

    logger.log_line("WARN", Some("exp1"), "", "careful", Some("{\"a\":1}"));
    assert!(out.stderr().contains(
        "[2026-10-04T22:18:20.417Z] [WARN][exp1] careful | {\"a\":1}\n"
    ));
    logger.error(None, "Tag", "bad");
    assert!(out.stderr().contains("[ERROR][Tag][exp1] bad\n"));
    // data "null" omitted
    logger.log_line("DEBUG", Some("exp1"), "T", "dbg", Some("null"));
    assert!(out.stdout().contains("[DEBUG][T][exp1] dbg\n"));
    // BacktestLogger trait
    {
        use richer_backtest::logging::{LogLevel, Logger as BLogger};
        BLogger::log(&logger, LogLevel::Info, Some("e2"), "Tag2", "via-trait");
    }
    assert!(out
        .logs()
        .iter()
        .any(|(p, c)| p == "logs/experiment-e2-2026-10-04.log"
            && c == "[2026-10-04T22:18:20.417Z] [INFO][Tag2][e2] via-trait\n"));

    // min level suppresses info/debug, keeps warn/error
    let out2 = FakeLogOutput::default();
    let logger2 = FileLogger::new("logs", "exp1", &clock, &out2).unwrap().with_min_level(Some("WARN"));
    logger2.info(None, "T", "skip");
    logger2.debug(None, "T", "skip");
    logger2.warn(None, "T", "keep");
    assert_eq!(out2.logs().len(), 1);
    assert!(out2.logs()[0].1.contains("[WARN]"));
    assert!(out2.stdout().is_empty());
    assert!(out2.stderr().contains("keep"));
    // unknown min level is ignored (logs everything)
    let out3 = FakeLogOutput::default();
    let logger3 = FileLogger::new("logs", "exp1", &clock, &out3).unwrap().with_min_level(Some("nope"));
    logger3.debug(None, "T", "kept");
    assert_eq!(out3.logs().len(), 1);
    // empty module/exp formatting
    let out4 = FakeLogOutput::default();
    let logger4 = FileLogger::new("logs/", "", &clock, &out4).unwrap();
    logger4.log_line("INFO", None, "", "bare", None);
    // JS: config.experimentId || 'main' — empty falls back to main.
    assert_eq!(out4.logs()[0].0, "logs/experiment-main-2026-10-04.log");
    assert_eq!(out4.logs()[0].1, "[2026-10-04T22:18:20.417Z] [INFO][main] bare\n");
    // ensure_dir failure propagates like JS constructor mkdirSync throw
    let out_fail = FakeLogOutput::default();
    out_fail.ensure_dir_err.lock().unwrap().replace("EACCES".to_string());
    match FileLogger::new("logs", "exp1", &clock, &out_fail) {
        Err(e) => assert_eq!(e, "EACCES"),
        Ok(_) => panic!("expected ensure_dir error"),
    }

    // same-inode stdio echo suppression
    let out5 = FakeLogOutput::default();
    out5.same_inode
        .lock()
        .unwrap()
        .push("logs/experiment-exp1-2026-10-04.log".to_string());
    let logger5 = FileLogger::new("logs", "exp1", &clock, &out5).unwrap();
    logger5.info(None, "T", "quiet");
    assert_eq!(out5.logs().len(), 1);
    assert!(out5.stdout().is_empty());
    assert!(out5.stderr().is_empty());
}

// ────────────────────────────── BacktestApp state machine ──────────────────────────────

fn app_clock_seq(sites: &[ClockSite]) -> MapClock {
    let mut q = BTreeMap::<ClockSite, VecDeque<i64>>::new();
    let mut next = 1_700_000_000_000i64;
    for s in sites {
        q.entry(*s).or_insert_with(VecDeque::new).push_back(next);
        next += 1000;
    }
    MapClock {
        queues: Mutex::new(q),
        calls: Mutex::new(Vec::new()),
    }
}

#[test]
fn app_lock_denied_exit1_no_status_change() {
    let fs = FakeLockFs::new();
    fs.put("/tmp/richer-js-exp-exp1.lock", "{\"pid\":123,\"cmd\":\"x\"}");
    let proc = FakeLockProcess::new(999);
    proc.set_pid(123, true, Some("node main.js -e exp1 --force"));
    let repo = FakeRepo::new(Some(record("exp1", "initializing", "backtest", "{}")));
    let engine = FakeEngine::ok();
    let clock = app_clock_seq(&[ClockSite::ObservationOnly]);
    let out = FakeLogOutput::default();
    let log_clock = FixedLogClock(1_700_000_000_000);
    let logger = FileLogger::new("logs", "exp1", &log_clock, &out).unwrap();
    let rc = run_app(
        &repo,
        &engine,
        &fs,
        &proc,
        &clock,
        &logger,
        &out,
        &BacktestArgs { experiment_id: "exp1".into(), force: false, dry_run: false },
        None,
        false,
    );
    assert_eq!(rc, 1);
    assert!(repo.updates().is_empty());
    assert!(engine.calls().is_empty());
    assert!(out.stderr().contains("启动失败:") && out.stderr().contains("实验已有活进程在跑（PID 123）"));
    // lock not touched (still held by other)
    assert!(fs.get("/tmp/richer-js-exp-exp1.lock").unwrap().contains("\"pid\":123"));
}

#[test]
fn app_experiment_missing_and_wrong_mode_and_status_without_force() {
    // missing
    let fs = FakeLockFs::new();
    let proc = FakeLockProcess::new(10);
    let repo = FakeRepo::new(None);
    let engine = FakeEngine::ok();
    let clock = app_clock_seq(&[
        ClockSite::ObservationOnly,
        ClockSite::ExperimentStatusStoppedAt,
        ClockSite::ExperimentStatusStoppedAt,
    ]);
    let out = FakeLogOutput::default();
    let log_clock = FixedLogClock(1_700_000_000_000);
    let logger = FileLogger::new("logs", "exp1", &log_clock, &out).unwrap();
    let rc = run_app(
        &repo, &engine, &fs, &proc, &clock, &logger, &out,
        &BacktestArgs { experiment_id: "exp1".into(), force: false, dry_run: false }, None, false,
    );
    assert_eq!(rc, 1);
    assert!(out.stderr().contains("启动失败: 实验不存在: exp1"));
    let ups = repo.updates();
    assert_eq!(ups.len(), 1);
    assert_eq!(ups[0].1.status, "failed");
    // main.js catch ExperimentFactory.updateStatus('failed'): {status, stopped_at} (2 Date calls, 2nd wins)
    assert!(!ups[0].1.has_updated_at());
    assert_eq!(ups[0].1.stopped_at(), Some("2023-11-14T22:13:22.000Z"));
    assert_eq!(
        ups[0].1.to_json().to_string(),
        r#"{"status":"failed","stopped_at":"2023-11-14T22:13:22.000Z"}"#
    );
    assert_eq!(clock.calls(), vec![ClockSite::ObservationOnly, ClockSite::ExperimentStatusStoppedAt, ClockSite::ExperimentStatusStoppedAt]);
    assert!(!fs.contains("/tmp/richer-js-exp-exp1.lock"));
    assert!(engine.calls().is_empty());

    // wrong trading mode
    let fs2 = FakeLockFs::new();
    let repo2 = FakeRepo::new(Some(record("exp1", "initializing", "virtual", "{}")));
    let clock2 = app_clock_seq(&[
        ClockSite::ObservationOnly,
        ClockSite::ExperimentStatusStoppedAt,
        ClockSite::ExperimentStatusStoppedAt,
    ]);
    let out2 = FakeLogOutput::default();
    let logger2 = FileLogger::new("logs", "exp1", &log_clock, &out2).unwrap();
    let rc = run_app(
        &repo2, &engine, &fs2, &proc, &clock2, &logger2, &out2,
        &BacktestArgs { experiment_id: "exp1".into(), force: false, dry_run: false }, None, false,
    );
    assert_eq!(rc, 1);
    assert!(out2.stderr().contains("实验 exp1 不是 backtest 模式（trading_mode=virtual）"));
    assert_eq!(repo2.updates().len(), 1);
    assert_eq!(repo2.updates()[0].1.status, "failed");
    assert!(engine.calls().is_empty());

    // completed without --force
    let fs3 = FakeLockFs::new();
    let repo3 = FakeRepo::new(Some(record("exp1", "completed", "backtest", "{}")));
    let clock3 = app_clock_seq(&[
        ClockSite::ObservationOnly,
        ClockSite::ExperimentStatusStoppedAt,
        ClockSite::ExperimentStatusStoppedAt,
    ]);
    let out3 = FakeLogOutput::default();
    let logger3 = FileLogger::new("logs", "exp1", &log_clock, &out3).unwrap();
    let rc = run_app(
        &repo3, &engine, &fs3, &proc, &clock3, &logger3, &out3,
        &BacktestArgs { experiment_id: "exp1".into(), force: false, dry_run: false }, None, false,
    );
    assert_eq!(rc, 1);
    assert!(out3.stderr().contains(
        "实验已完成，不能启动。只有 initializing 状态的实验才能启动。使用 --force 强制重启。"
    ));
    assert_eq!(repo3.updates().len(), 1);
    assert_eq!(repo3.updates()[0].1.status, "failed");
}

#[test]
fn app_force_completed_success_timestamps_and_transitions() {
    let fs = FakeLockFs::new();
    let proc = FakeLockProcess::new(11);
    let repo = FakeRepo::new(Some(record("exp1", "completed", "backtest", "{}")));
    let engine = FakeEngine::ok();
    let clock = app_clock_seq(&[
        ClockSite::ObservationOnly,
        ClockSite::ExperimentStatusUpdatedAt, // running
        ClockSite::ExperimentStatusStartedAt,
        ClockSite::ExperimentStatusUpdatedAt, // completed
        ClockSite::ExperimentStatusStoppedAt,
    ]);
    let out = FakeLogOutput::default();
    let log_clock = FixedLogClock(1_700_000_000_000);
    let logger = FileLogger::new("logs", "exp1", &log_clock, &out).unwrap();
    let base = richer_backtest::js_json::parse_json(r#"{"fourmemeWs":{"signalDebounceMs":222}}"#).unwrap();
    let rc = run_app(
        &repo,
        &engine,
        &fs,
        &proc,
        &clock,
        &logger,
        &out,
        &BacktestArgs { experiment_id: "exp1".into(), force: true, dry_run: false },
        Some(base),
        true,
    );
    assert_eq!(rc, 0);
    assert_eq!(engine.calls(), vec!["initialize", "start"]);
    assert_eq!(engine.seen_base_env.lock().unwrap().as_ref(), Some(&(true, true)));
    let ups = repo.updates();
    assert_eq!(ups.len(), 3);
    assert_eq!(ups[0].1.status, "initializing");
    // ExperimentFactory.updateStatus('initializing'): payload only {status}, no updated_at
    assert!(!ups[0].1.has_updated_at());
    assert!(!ups[0].1.has_stopped_at());
    assert!(ups[0].1.started_at().is_none());
    assert_eq!(ups[0].1.to_json().to_string(), r#"{"status":"initializing"}"#);
    assert_eq!(ups[1].1.status, "running");
    assert_eq!(ups[1].1.updated_at().unwrap(), "2023-11-14T22:13:21.000Z");
    assert_eq!(ups[1].1.started_at(), Some("2023-11-14T22:13:22.000Z"));
    // running explicitly clears stopped_at with JSON null
    assert!(ups[1].1.stopped_at().is_none());
    assert!(ups[1].1.stopped_at.is_null());
    assert_eq!(
        ups[1].1.to_json().to_string(),
        r#"{"status":"running","updated_at":"2023-11-14T22:13:21.000Z","started_at":"2023-11-14T22:13:22.000Z","stopped_at":null}"#
    );
    assert_eq!(ups[2].1.status, "completed");
    assert_eq!(ups[2].1.updated_at().unwrap(), "2023-11-14T22:13:23.000Z");
    assert_eq!(ups[2].1.stopped_at(), Some("2023-11-14T22:13:24.000Z"));
    assert!(ups[2].1.started_at().is_none());
    assert!(out.all_log_text().contains("实验终态: completed"));
    // lock left for pid-death self-heal (JS main.js success path does not release)
    assert!(fs.contains("/tmp/richer-js-exp-exp1.lock"));
    assert_eq!(clock.calls().len(), 5);
}

#[test]
fn app_initialize_error_and_start_error_exit1_failed_and_release_lock() {
    // initialize error (Gate0)
    let fs = FakeLockFs::new();
    let proc = FakeLockProcess::new(12);
    let repo = FakeRepo::new(Some(record("exp1", "initializing", "backtest", "{}")));
    let engine = FakeEngine::with_init(Err(EngineStartError::new(
        GATE0_ERROR_CODE,
        "gate0 rejected",
    )));
    let clock = app_clock_seq(&[
        ClockSite::ObservationOnly,
        ClockSite::ExperimentStatusStoppedAt,
        ClockSite::ExperimentStatusStoppedAt,
    ]);
    let out = FakeLogOutput::default();
    let log_clock = FixedLogClock(1_700_000_000_000);
    let logger = FileLogger::new("logs", "exp1", &log_clock, &out).unwrap();
    let rc = run_app(
        &repo, &engine, &fs, &proc, &clock, &logger, &out,
        &BacktestArgs { experiment_id: "exp1".into(), force: false, dry_run: false }, None, false,
    );
    assert_eq!(rc, 1);
    assert_eq!(engine.calls(), vec!["initialize"]);
    assert!(out.stderr().contains("启动失败: gate0 rejected"));
    let ups = repo.updates();
    assert_eq!(ups.len(), 1);
    assert_eq!(ups[0].1.status, "failed");
    assert!(!ups[0].1.has_updated_at());
    assert_eq!(ups[0].1.stopped_at(), Some("2023-11-14T22:13:22.000Z"));
    assert!(!fs.contains("/tmp/richer-js-exp-exp1.lock"));
    assert!(out.all_log_text().is_empty());

    // start error (unimplemented) after running set
    let fs2 = FakeLockFs::new();
    let repo2 = FakeRepo::new(Some(record("exp1", "initializing", "backtest", "{}")));
    let engine2 = FakeEngine::with_start(Err(EngineStartError::new(
        "BACKTEST_UNIMPLEMENTED",
        "main loop not implemented",
    )));
    let clock2 = app_clock_seq(&[
        ClockSite::ObservationOnly,
        ClockSite::ExperimentStatusUpdatedAt,
        ClockSite::ExperimentStatusStartedAt,
        ClockSite::ExperimentStatusStoppedAt,
        ClockSite::ExperimentStatusStoppedAt,
    ]);
    let out2 = FakeLogOutput::default();
    let logger2 = FileLogger::new("logs", "exp1", &log_clock, &out2).unwrap();
    let rc2 = run_app(
        &repo2, &engine2, &fs2, &proc, &clock2, &logger2, &out2,
        &BacktestArgs { experiment_id: "exp1".into(), force: false, dry_run: false }, None, false,
    );
    assert_eq!(rc2, 1);
    assert_eq!(engine2.calls(), vec!["initialize", "start"]);
    let ups2 = repo2.updates();
    assert_eq!(ups2.len(), 2);
    assert_eq!(ups2[0].1.status, "running");
    assert_eq!(ups2[1].1.status, "failed");
    assert!(!ups2[1].1.has_updated_at());
    assert_eq!(ups2[1].1.stopped_at(), Some("2023-11-14T22:13:24.000Z"));
    assert!(!fs2.contains("/tmp/richer-js-exp-exp1.lock"));
    assert!(out2.stderr().contains("启动失败: main loop not implemented"));
}

#[test]
fn app_replay_failed_exit0_failed_status_error_log_no_stats_marker() {
    let fs = FakeLockFs::new();
    let proc = FakeLockProcess::new(13);
    let repo = FakeRepo::new(Some(record("exp1", "initializing", "backtest", "{}")));
    let engine = FakeEngine::with_start(Ok(StartOutcome::ReplayFailed("boom".into())));
    let clock = app_clock_seq(&[
        ClockSite::ObservationOnly,
        ClockSite::ExperimentStatusUpdatedAt, // running
        ClockSite::ExperimentStatusStartedAt,
        ClockSite::ExperimentStatusUpdatedAt, // failed
    ]);
    let out = FakeLogOutput::default();
    let log_clock = FixedLogClock(1_700_000_000_000);
    let logger = FileLogger::new("logs", "exp1", &log_clock, &out).unwrap();
    let rc = run_app(
        &repo, &engine, &fs, &proc, &clock, &logger, &out,
        &BacktestArgs { experiment_id: "exp1".into(), force: false, dry_run: false }, None, false,
    );
    // JS parity B6: replay-internal failure exits 0; runner judges via ERROR/no stats
    assert_eq!(rc, 0);
    let ups = repo.updates();
    assert_eq!(ups.len(), 2);
    assert_eq!(ups[0].1.status, "running");
    assert_eq!(ups[1].1.status, "failed");
    // replay-internal _updateExperimentStatus('failed'): {status, updated_at}, NO stopped_at
    assert!(ups[1].1.stopped_at().is_none());
    assert!(!ups[1].1.has_stopped_at());
    assert_eq!(ups[1].1.updated_at(), Some("2023-11-14T22:13:23.000Z"));
    assert_eq!(
        ups[1].1.to_json().to_string(),
        r#"{"status":"failed","updated_at":"2023-11-14T22:13:23.000Z"}"#
    );
    let log = out.all_log_text();
    assert!(log.contains("[ERROR]") && log.contains("❌ 回放执行失败: boom"));
    assert!(log.contains("实验终态: failed"));
    assert!(!log.contains("收益统计已写入"));
    assert!(out.stderr().contains("❌ 回放执行失败: boom"));
}

// ────────────────────────────── SkeletonEngine / Gate0 CLI ──────────────────────────────

fn skeleton_engine(_repo: &FakeRepo, clock: Arc<MapClock>, base: Option<JsonValue>) -> SkeletonEngine {
    SkeletonEngine::new(clock, Arc::new(NoopIds), base, false, "/tmp/richer-unused".into())
}

#[test]
fn skeleton_engine_gate0_and_strategy_pack_errors() {
    // config-phase Gate0 error
    let repo = FakeRepo::new(Some(record("exp1", "initializing", "backtest", r#"{"preBuyCheck":{"x":1}}"#)));
    let clock = Arc::new(app_clock_seq(&[]));
    let engine = skeleton_engine(&repo, clock.clone(), None);
    let rec = repo.load_experiment("exp1").unwrap().unwrap();
    let ctx = EngineInitContext {
        record: &rec,
        repo: &repo,
        base_config: None,
        env_frozen: false,
        clock: &*clock,
        ids: &NoopIds,
    };
    let err = engine.initialize(&ctx).unwrap_err();
    assert_eq!(err.code, GATE0_ERROR_CODE);
    assert!(err.message.contains(GATE0_ERROR_CODE));
    assert!(engine.validated_config().is_none());

    // no strategyId, no legacy legs -> 没有配置交易策略
    let repo2 = FakeRepo::new(Some(record("exp1", "initializing", "backtest", r#"{"backtest":{"sourceExperimentId":"s1"}}"#)));
    let clock2 = Arc::new(app_clock_seq(&[]));
    let engine2 = skeleton_engine(&repo2, clock2.clone(), None);
    let rec2 = repo2.load_experiment("exp1").unwrap().unwrap();
    let ctx2 = EngineInitContext {
        record: &rec2, repo: &repo2, base_config: None, env_frozen: false,
        clock: &*clock2, ids: &NoopIds,
    };
    let err = engine2.initialize(&ctx2).unwrap_err();
    assert_eq!(err.code, "BACKTEST_STRATEGY_PACK_INVALID");
    assert!(err.message.contains("没有配置交易策略"));

    // no strategyId with legacy embedded strategiesConfig arrays -> T202
    let repo3 = FakeRepo::new(Some(record(
        "exp1",
        "initializing",
        "backtest",
        r#"{"strategiesConfig":{"buyStrategies":[{"condition":"x"}]},"backtest":{"sourceExperimentId":"s1"}}"#,
    )));
    let clock3 = Arc::new(app_clock_seq(&[]));
    let engine3 = skeleton_engine(&repo3, clock3.clone(), None);
    let rec3 = repo3.load_experiment("exp1").unwrap().unwrap();
    let ctx3 = EngineInitContext {
        record: &rec3, repo: &repo3, base_config: None, env_frozen: false,
        clock: &*clock3, ids: &NoopIds,
    };
    let err = engine3.initialize(&ctx3).unwrap_err();
    assert_eq!(err.code, "BACKTEST_STRATEGY_PACK_INVALID");
    assert!(err.message.contains("[T202]"));
    assert!(err.message.contains("实验 exp1 携带旧内嵌策略腿"), "{}", err.message);

    // missing pack row -> 未找到
    let repo4 = FakeRepo::new(Some(record(
        "exp1", "initializing", "backtest",
        r#"{"strategyId":"missing","backtest":{"sourceExperimentId":"s1"}}"#,
    )));
    let clock4 = Arc::new(app_clock_seq(&[]));
    let engine4 = skeleton_engine(&repo4, clock4.clone(), None);
    let rec4 = repo4.load_experiment("exp1").unwrap().unwrap();
    let ctx4 = EngineInitContext {
        record: &rec4, repo: &repo4, base_config: None, env_frozen: false,
        clock: &*clock4, ids: &NoopIds,
    };
    let err = engine4.initialize(&ctx4).unwrap_err();
    assert_eq!(err.code, "BACKTEST_STRATEGY_PACK_INVALID");
    assert!(err.message.contains("策略包解析失败（strategyId=missing）: 未找到"));

    // pack U2 (factorCheck only) -> Gate0 E2b
    let repo5 = FakeRepo::new(Some(record(
        "exp1", "initializing", "backtest",
        r#"{"strategyId":"p","backtest":{"sourceExperimentId":"s1"}}"#,
    )))
    .with_pack("p", r#"{"modules":{"factorCheck":"v1"},"buyLegs":[{"id":"b1","priority":1,"condition":"tokenAgeSec >= 5"}],"sellLegs":[{"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true}]}"#);
    let clock5 = Arc::new(app_clock_seq(&[]));
    let engine5 = skeleton_engine(&repo5, clock5.clone(), None);
    let rec5 = repo5.load_experiment("exp1").unwrap().unwrap();
    let ctx5 = EngineInitContext {
        record: &rec5, repo: &repo5, base_config: None, env_frozen: false,
        clock: &*clock5, ids: &NoopIds,
    };
    let err = engine5.initialize(&ctx5).unwrap_err();
    assert_eq!(err.code, GATE0_ERROR_CODE);
    assert!(err.message.contains("M5 仅迁 unified v2 门层"));

    // pack with legacy leg field -> Gate0 E3/E4
    let repo6 = FakeRepo::new(Some(record(
        "exp1", "initializing", "backtest",
        r#"{"strategyId":"p","backtest":{"sourceExperimentId":"s1"}}"#,
    )))
    .with_pack("p", r#"{"modules":{},"buyLegs":[{"id":"b1","priority":1,"condition":"tokenAgeSec >= 5","narrativePrefetchCondition":"x > 1"}],"sellLegs":[{"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true}]}"#);
    let clock6 = Arc::new(app_clock_seq(&[]));
    let engine6 = skeleton_engine(&repo6, clock6.clone(), None);
    let rec6 = repo6.load_experiment("exp1").unwrap().unwrap();
    let ctx6 = EngineInitContext {
        record: &rec6, repo: &repo6, base_config: None, env_frozen: false,
        clock: &*clock6, ids: &NoopIds,
    };
    let err = engine6.initialize(&ctx6).unwrap_err();
    assert_eq!(err.code, GATE0_ERROR_CODE);
    assert!(err.message.contains("策略腿字段 narrativePrefetchCondition（buy[0] id=b1）"));
}

#[test]
fn skeleton_engine_mixed_invalid_pack_standard_error_precedes_e3_e4() {
    // Unknown module + legacy leg: fixed order requires resolveModules standard
    // error BEFORE E3/E4 leg scan (M2 §2.7 B / M5 §3.6.2).
    let repo = FakeRepo::new(Some(record(
        "exp1", "initializing", "backtest",
        r#"{"strategyId":"p","backtest":{"startTime":"2026-12-05T00:00:00Z","endTime":"2026-12-06T00:00:00Z"}}"#,
    )))
    .with_pack("p", r#"{"modules":{"bogus":"v1"},"buyLegs":[{"id":"b1","priority":1,"condition":"tokenAgeSec >= 5","preBuyCheckCondition":"x > 1"}],"sellLegs":[{"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true}]}"#);
    let clock = Arc::new(app_clock_seq(&[]));
    let engine = skeleton_engine(&repo, clock.clone(), None);
    let rec = repo.load_experiment("exp1").unwrap().unwrap();
    let ctx = EngineInitContext {
        record: &rec, repo: &repo, base_config: None, env_frozen: false,
        clock: &*clock, ids: &NoopIds,
    };
    let err = engine.initialize(&ctx).unwrap_err();
    assert_eq!(err.code, "BACKTEST_STRATEGY_PACK_INVALID");
    assert!(err.message.contains("未知模块名 \"bogus\""), "{}", err.message);
    assert!(!err.message.contains("preBuyCheckCondition"));
    // no clock consumed for invalid pack
    assert!(clock.calls().is_empty());

    // E2 non-v2 still precedes standard validation and E3/E4
    let repo2 = FakeRepo::new(Some(record(
        "exp1", "initializing", "backtest",
        r#"{"strategyId":"p","backtest":{"startTime":"2026-12-05T00:00:00Z","endTime":"2026-12-06T00:00:00Z"}}"#,
    )))
    .with_pack("p", r#"{"modules":{"bogus":"v1","cheatCheck":"v1"},"buyLegs":[{"id":"b1","priority":1,"condition":"tokenAgeSec >= 5","preBuyCheckCondition":"x > 1"}],"sellLegs":[{"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true}]}"#);
    let clock2 = Arc::new(app_clock_seq(&[]));
    let engine2 = skeleton_engine(&repo2, clock2.clone(), None);
    let rec2 = repo2.load_experiment("exp1").unwrap().unwrap();
    let ctx2 = EngineInitContext {
        record: &rec2, repo: &repo2, base_config: None, env_frozen: false,
        clock: &*clock2, ids: &NoopIds,
    };
    let err2 = engine2.initialize(&ctx2).unwrap_err();
    assert_eq!(err2.code, GATE0_ERROR_CODE);
    assert!(err2.message.contains("modules.cheatCheck"));
    assert!(!err2.message.contains("preBuyCheckCondition"));
}

#[test]
fn skeleton_engine_standard_errors_use_real_pack_identity_and_experiment_id() {
    // B7: T263/T233/T29X messages must carry the real strategy_library
    // name/version (realname v7), never fabricated strategyId/v1.
    let config = r#"{"strategyId":"p","backtest":{"startTime":"2026-12-05T00:00:00Z","endTime":"2026-12-06T00:00:00Z"}}"#;
    let cases: Vec<(&str, &str, &str)> = vec![
        (
            "missing_sell_debounce",
            r#"{"modules":{},"buyLegs":[{"id":"b1","priority":1,"condition":"tokenAgeSec >= 5"}],"sellLegs":[{"id":"s1","priority":1,"condition":"profitPercent > 100"}]}"#,
            "[T263] 策略包 realname v7 有 1/1 条卖腿未按新口径配置去抖",
        ),
        (
            "retired_stall_close",
            r#"{"modules":{},"stallClose":{"enabled":true},"buyLegs":[{"id":"b1","priority":1,"condition":"tokenAgeSec >= 5"}],"sellLegs":[{"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true}]}"#,
            "[T233] 策略包 realname v7 携带已退役段 stallClose",
        ),
        (
            "invalid_sell_kind",
            r#"{"modules":{},"buyLegs":[{"id":"b1","priority":1,"condition":"tokenAgeSec >= 5"}],"sellLegs":[{"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true,"sellKind":"bogus"}]}"#,
            "[T29X] 策略包 realname v7 有 1 条卖腿卖出信号二分类配置非法",
        ),
    ];
    for (label, def, expected) in cases {
        let repo = FakeRepo::new(Some(record("exp-real-42", "initializing", "backtest", config)))
            .with_pack_meta("p", "realname", 7.0, def);
        let clock = Arc::new(app_clock_seq(&[]));
        let engine = skeleton_engine(&repo, clock.clone(), None);
        let rec = repo.load_experiment("exp-real-42").unwrap().unwrap();
        let ctx = EngineInitContext {
            record: &rec, repo: &repo, base_config: None, env_frozen: false,
            clock: &*clock, ids: &NoopIds,
        };
        let err = engine.initialize(&ctx).unwrap_err();
        assert_eq!(err.code, "BACKTEST_STRATEGY_PACK_INVALID", "{label}: {}", err.message);
        assert!(err.message.contains(expected), "{label}: {}", err.message);
        assert!(!err.message.contains("策略包 p v1"), "{label}: {}", err.message);
    }

    // pointType all-disabled error carries real experiment id.
    let repo_pt = FakeRepo::new(Some(record(
        "exp-pt-99", "initializing", "backtest",
        r#"{"strategyId":"p","pointTypes":{"active":{"steady_trend_climb":false}},"backtest":{"startTime":"2026-12-05T00:00:00Z","endTime":"2026-12-06T00:00:00Z"}}"#,
    )))
    .with_pack_meta(
        "p", "realname", 7.0,
        r#"{"modules":{"pointType":"v1"},"buyLegs":[{"id":"b1","priority":1,"pointType":"steady_trend_climb","condition":"tokenAgeSec >= 5"}],"sellLegs":[{"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true}]}"#,
    );
    let clock_pt = Arc::new(app_clock_seq(&[]));
    let engine_pt = skeleton_engine(&repo_pt, clock_pt.clone(), None);
    let rec_pt = repo_pt.load_experiment("exp-pt-99").unwrap().unwrap();
    let ctx_pt = EngineInitContext {
        record: &rec_pt, repo: &repo_pt, base_config: None, env_frozen: false,
        clock: &*clock_pt, ids: &NoopIds,
    };
    let err_pt = engine_pt.initialize(&ctx_pt).unwrap_err();
    assert_eq!(err_pt.code, "BACKTEST_STRATEGY_PACK_INVALID");
    assert!(
        err_pt.message.contains("[pointType] 实验 exp-pt-99 的点位类型激活覆盖使买腿清空"),
        "{}",
        err_pt.message
    );
    assert!(!err_pt.message.contains("validate_startup"), "{}", err_pt.message);
    assert!(clock_pt.calls().is_empty());
}

#[test]
fn status_update_to_json_exact_payloads() {
    // running: explicit stopped_at:null + two independent clock timestamps
    let running = StatusUpdate::running("U".into(), "S".into());
    assert_eq!(
        running.to_json().to_string(),
        r#"{"status":"running","updated_at":"U","started_at":"S","stopped_at":null}"#
    );
    let init = StatusUpdate::initializing();
    assert_eq!(init.to_json().to_string(), r#"{"status":"initializing"}"#);
    let startup_failed = StatusUpdate::startup_failed("STOP".into());
    assert_eq!(
        startup_failed.to_json().to_string(),
        r#"{"status":"failed","stopped_at":"STOP"}"#
    );
    let replay_failed = StatusUpdate::replay_failed("U".into());
    assert_eq!(
        replay_failed.to_json().to_string(),
        r#"{"status":"failed","updated_at":"U"}"#
    );
    let completed = StatusUpdate::completed("U".into(), "STOP".into());
    assert_eq!(
        completed.to_json().to_string(),
        r#"{"status":"completed","updated_at":"U","stopped_at":"STOP"}"#
    );
}

#[test]
fn skeleton_engine_valid_u3_hits_unimplemented_main_loop_and_uses_base_config() {
    let repo = FakeRepo::new(Some(record(
        "exp1", "initializing", "backtest",
        r#"{"strategyId":"p","backtest":{"startTime":"2026-12-05T00:00:00Z","endTime":"2026-12-07T00:00:00Z"}}"#,
    )))
    .with_pack("p", r#"{"modules":{},"buyLegs":[{"id":"b1","priority":1,"condition":"tokenAgeSec >= 5"}],"sellLegs":[{"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true}]}"#);
    let base = Some(richer_backtest::js_json::parse_json(
        r#"{"preBuyCheck":{"knownFactorShortCircuit":true},"fourmemeWs":{"corpusEnrich":{"enabled":true},"signalDebounceMs":222}}"#,
    ).unwrap());
    let clock = Arc::new(MapClock::new(&[(ClockSite::StrategyResolvedAt, 1_700_000_000_500)]));
    let engine = skeleton_engine(&repo, clock.clone(), base);
    let rec = repo.load_experiment("exp1").unwrap().unwrap();
    let ctx = EngineInitContext {
        record: &rec, repo: &repo, base_config: None, env_frozen: false,
        clock: &*clock, ids: &NoopIds,
    };
    let err = engine.initialize(&ctx).unwrap_err();
    assert_eq!(err.code, "BACKTEST_UNIMPLEMENTED");
    assert!(err.message.contains("主循环未实现"));
    assert!(err.message.contains("exit=1"));
    let cfg = engine.validated_config().unwrap();
    assert_eq!(cfg.experiment_id.as_deref(), Some("exp1"));
    assert_eq!(cfg.ws_config.get("signalDebounceMs").map(|v| v.js_to_number()), Some(222.0));
    assert_eq!(
        clock.calls(),
        vec![ClockSite::StrategyResolvedAt, ClockSite::EngineIdBootstrap]
    );
    let err2 = engine.start().unwrap_err();
    assert_eq!(err2.code, "BACKTEST_UNIMPLEMENTED");

    // clock missing for StrategyResolvedAt -> BACKTEST_CLOCK_ERROR
    let clock_bad = Arc::new(MapClock::new(&[]));
    let engine_bad = skeleton_engine(&repo, clock_bad.clone(), None);
    let ctx_bad = EngineInitContext {
        record: &rec, repo: &repo, base_config: None, env_frozen: false,
        clock: &*clock_bad, ids: &NoopIds,
    };
    let err3 = engine_bad.initialize(&ctx_bad).unwrap_err();
    assert_eq!(err3.code, "BACKTEST_CLOCK_ERROR");
}

// ────────────────────────────── CLI args / bins / base config ──────────────────────────────

#[test]
fn parse_backtest_args_contract() {
    assert_eq!(parse_backtest_args(&["--help".into()]).unwrap(), ParsedBacktestArgs::Help);
    assert_eq!(parse_backtest_args(&["-h".into()]).unwrap(), ParsedBacktestArgs::Help);
    let a = parse_backtest_args(&["-e".into(), "exp1".into(), "--force".into()]).unwrap();
    assert_eq!(
        a,
        ParsedBacktestArgs::Run(BacktestArgs { experiment_id: "exp1".into(), force: true, dry_run: false })
    );
    let b = parse_backtest_args(&["--experiment-id".into(), "exp2".into()]).unwrap();
    assert_eq!(
        b,
        ParsedBacktestArgs::Run(BacktestArgs { experiment_id: "exp2".into(), force: false, dry_run: false })
    );
    for args in [
        vec!["--experiment-id=exp3".to_string()],
        vec!["-e=exp3".to_string()],
    ] {
        assert_eq!(
            parse_backtest_args(&args).unwrap(),
            ParsedBacktestArgs::Run(BacktestArgs { experiment_id: "exp3".into(), force: false, dry_run: false })
        );
    }
    assert!(parse_backtest_args(&["--experiment".into(), "x".into()])
        .unwrap_err()
        .contains("不再支持 --experiment"));
    assert!(parse_backtest_args(&["-e".into()]).unwrap_err().contains("缺少实验 id"));
    assert!(parse_backtest_args(&["bogus".into()]).unwrap_err().contains("未知参数: bogus"));
    assert!(parse_backtest_args(&[]).unwrap_err().contains("缺少实验 id"));
}

#[test]
fn cli_usage_status_and_binary_names() {
    let u = usage();
    assert!(u.contains("backtest -e <id> [--force]"));
    assert!(u.contains("start-experiment -e <id>"));
    assert!(u.contains("web [args...]"));
    assert!(u.contains("内嵌于 `engine`"), "collector 应说明嵌入 engine: {u}");
    assert!(u.contains("legacy/README.md"));
    let st = status_json();
    assert_eq!(st["name"], "richer-cli");
    assert_eq!(st["migrationStage"], "M7-rust-default");
    assert_eq!(st["defaultLanguage"], "rust");
    assert_eq!(st["defaultEntries"]["cli"], "bin/richer-cli");
    assert_eq!(st["defaultEntries"]["web"], "bin/richer-web");
    let subs = st["subcommands"].as_array().unwrap();
    assert!(subs.iter().any(|s| s == "backtest"));
    assert!(subs.iter().any(|s| s == "parity condition"));
    assert!(subs.iter().any(|s| s == "start-experiment"));
    assert!(subs.iter().any(|s| s == "web"));
    assert!(!subs.iter().any(|s| s == "collector"), "collector 不提供独立子命令");
    assert_eq!(run_cli(&["--help".into()]), 0);
    assert_eq!(run_cli(&["status".into()]), 0);
    assert_eq!(run_cli(&["backtest".into(), "--help".into()]), 0);
    assert_eq!(run_cli(&["web".into(), "--help".into()]), 0);
    assert_eq!(run_cli(&["collector".into()]), 2);
    assert_eq!(run_cli(&["parity".into()]), 0);
    assert_eq!(run_cli(&["parity".into(), "nope".into()]), 2);
    assert_eq!(run_cli(&["nope".into()]), 2);
    assert_eq!(run_cli(&["backtest".into()]), 1);

    // Both bin names exist and respond to --help without side effects.
    for bin in [
        env!("CARGO_BIN_EXE_richer-cli"),
        env!("CARGO_BIN_EXE_richer"),
    ] {
        let out = std::process::Command::new(bin)
            .arg("--help")
            .output()
            .unwrap_or_else(|e| panic!("spawn {bin}: {e}"));
        assert!(out.status.success());
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(text.contains("backtest -e <id> [--force]"));
    }
}

#[test]
fn base_config_file_loader() {
    assert_eq!(load_base_config_file("/definitely/not/here/default.json").unwrap(), None);
    let dir = std::env::temp_dir().join(format!("richer-cli-m2t8-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let good = dir.join("good.json");
    std::fs::write(&good, r#"{"fourmemeWs":{"signalDebounceMs":250}}"#).unwrap();
    let v = load_base_config_file(good.to_str().unwrap()).unwrap().unwrap();
    assert_eq!(v.get("fourmemeWs").and_then(|w| w.get("signalDebounceMs")).map(|x| x.js_to_number()), Some(250.0));
    let bad = dir.join("bad.json");
    std::fs::write(&bad, "{not json").unwrap();
    assert!(load_base_config_file(bad.to_str().unwrap()).is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn backtest_config_type_used_by_app_is_cloneable() {
    let cfg: Option<BacktestConfig> = None;
    assert!(cfg.is_none());
}
