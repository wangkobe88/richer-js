//! M2-T8 / R2–R4 runner tests with injected fakes (zero DB / zero network).

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use richer_backtest::parallel_plan::FrozenMode;
use richer_backtest::task_result::{
    collect_task_result, TaskLogFile, TaskResultInput, TaskResultOutput,
};
use richer_cli::runner::dispatch::{
    build_engine_command, build_task_env, parse_engine, parse_fallback, resolve_richer_bin,
    should_fallback_to_js, EngineFallback, EngineKind,
};
use richer_cli::runner::driver::{DriverDeps, ParallelDriver, RunnerConfig};
use richer_cli::runner::gate::{
    parse_frozen_mode, parse_max_concurrent, parse_parallel_argv, parse_serial_argv,
    resolve_expect_fp, run_gate, validate_runner_args, GateMode, experiment_row,
};
use richer_cli::runner::result::{
    collect_serial_task_result, signal_wait_status, SerialTaskResultInput,
};
use richer_cli::runner::serial::SerialDriver;
use richer_cli::runner::traits::{
    ChildExit, ChildHandle, DirEntry, ExperimentQuery, ExperimentRow, GitOps, KillSignal,
    ProcessSpawner, ProbeOutput, RunnerClock, RunnerFs, RunningBacktest, ScriptedSignal, Signal,
    SpawnError, SpawnSpec, Sleeper, VersionProbe,
};

// ────────────────────────────── fakes ──────────────────────────────

#[derive(Default)]
struct FakeFs {
    files: Mutex<BTreeMap<String, String>>,
    mtimes: Mutex<BTreeMap<String, f64>>,
    dirs: Mutex<Vec<String>>,
    stdout: Mutex<String>,
    stderr: Mutex<String>,
}

impl FakeFs {
    fn put(&self, path: &str, content: &str) {
        self.files.lock().unwrap().insert(path.to_string(), content.to_string());
    }
    fn get(&self, path: &str) -> String {
        self.files.lock().unwrap().get(path).cloned().unwrap_or_default()
    }
    fn has(&self, path: &str) -> bool {
        self.files.lock().unwrap().contains_key(path)
    }
    fn stdout(&self) -> String {
        self.stdout.lock().unwrap().clone()
    }
}

impl RunnerFs for FakeFs {
    fn write_file(&self, path: &str, content: &str) -> Result<(), String> {
        self.put(path, content);
        Ok(())
    }
    fn append_file(&self, path: &str, content: &str) -> Result<(), String> {
        let mut m = self.files.lock().unwrap();
        m.entry(path.to_string()).or_default().push_str(content);
        Ok(())
    }
    fn read_file(&self, path: &str) -> Result<String, String> {
        self.files
            .lock()
            .unwrap()
            .get(path)
            .cloned()
            .ok_or_else(|| format!("ENOENT {path}"))
    }
    fn read_dir(&self, dir: &str) -> Result<Vec<DirEntry>, String> {
        let prefix = format!("{}/", dir.trim_end_matches('/'));
        let files = self.files.lock().unwrap();
        let mtimes = self.mtimes.lock().unwrap();
        let mut out = Vec::new();
        for k in files.keys() {
            if let Some(name) = k.strip_prefix(&prefix) {
                if name.contains('/') {
                    continue;
                }
                out.push(DirEntry {
                    name: name.to_string(),
                    mtime_ms: mtimes.get(k).copied().unwrap_or(1.0),
                });
            }
        }
        Ok(out)
    }
    fn mkdir_p(&self, dir: &str) -> Result<(), String> {
        self.dirs.lock().unwrap().push(dir.to_string());
        Ok(())
    }
    fn print_stdout(&self, text: &str) {
        self.stdout.lock().unwrap().push_str(text);
    }
    fn print_stderr(&self, text: &str) {
        self.stderr.lock().unwrap().push_str(text);
    }
}

struct FakeClock {
    now: Mutex<f64>,
}
impl FakeClock {
    fn new(ms: f64) -> Self {
        FakeClock { now: Mutex::new(ms) }
    }
    fn set(&self, ms: f64) {
        *self.now.lock().unwrap() = ms;
    }
}
impl RunnerClock for FakeClock {
    fn now_ms(&self) -> f64 {
        *self.now.lock().unwrap()
    }
}

#[derive(Default)]
struct ChildState {
    exit: Option<ChildExit>,
    kills: Vec<KillSignal>,
}

struct FakeChild {
    state: Arc<Mutex<ChildState>>,
}
impl ChildHandle for FakeChild {
    fn try_wait(&mut self) -> Result<Option<ChildExit>, String> {
        Ok(self.state.lock().unwrap().exit.clone())
    }
    fn kill(&mut self, signal: KillSignal) -> Result<(), String> {
        self.state.lock().unwrap().kills.push(signal);
        Ok(())
    }
}

#[derive(Default)]
struct FakeSpawner {
    spawned: Mutex<Vec<SpawnSpec>>,
    states: Mutex<BTreeMap<String, Arc<Mutex<ChildState>>>>,
    fail_next: Mutex<Option<SpawnError>>,
}

fn task_id_from_spec(spec: &SpawnSpec) -> String {
    for i in 0..spec.args.len() {
        if (spec.args[i] == "-e" || spec.args[i] == "--experiment-id") && i + 1 < spec.args.len() {
            return spec.args[i + 1].clone();
        }
        if let Some(v) = spec.args[i].strip_prefix("--experiment-id=") {
            return v.to_string();
        }
    }
    String::new()
}

impl FakeSpawner {
    fn new() -> Self {
        Self::default()
    }
    fn fail_next(&self, err: SpawnError) {
        *self.fail_next.lock().unwrap() = Some(err);
    }
    fn spawned(&self) -> Vec<SpawnSpec> {
        self.spawned.lock().unwrap().clone()
    }
    fn complete(&self, id: &str, code: Option<i32>, signal: Option<&str>) {
        let state = self
            .states
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .unwrap_or_else(|| panic!("no child for {id}"));
        state.lock().unwrap().exit = Some(ChildExit {
            code,
            signal: signal.map(|s| s.to_string()),
        });
    }
    fn kills(&self, id: &str) -> Vec<KillSignal> {
        self.states
            .lock()
            .unwrap()
            .get(id)
            .map(|s| s.lock().unwrap().kills.clone())
            .unwrap_or_default()
    }
}

impl ProcessSpawner for FakeSpawner {
    fn spawn(&self, spec: &SpawnSpec) -> Result<Box<dyn ChildHandle>, SpawnError> {
        let id = task_id_from_spec(spec);
        self.spawned.lock().unwrap().push(spec.clone());
        if let Some(err) = self.fail_next.lock().unwrap().take() {
            return Err(err);
        }
        let state = Arc::new(Mutex::new(ChildState::default()));
        self.states.lock().unwrap().insert(id, state.clone());
        Ok(Box::new(FakeChild { state }))
    }
}

struct FakeGit {
    status: Result<String, String>,
    head: Result<String, String>,
    ancestor: Result<bool, String>,
}
impl FakeGit {
    fn clean(head: &str) -> Self {
        FakeGit {
            status: Ok(String::new()),
            head: Ok(head.to_string()),
            ancestor: Ok(true),
        }
    }
}
impl GitOps for FakeGit {
    fn status_short(&self) -> Result<String, String> {
        self.status.clone()
    }
    fn rev_parse_short_head(&self) -> Result<String, String> {
        self.head.clone()
    }
    fn is_ancestor(&self, _ancestor: &str) -> Result<bool, String> {
        self.ancestor.clone()
    }
}

struct FakeProbe {
    out: ProbeOutput,
    calls: Mutex<Vec<(String, String)>>,
}
impl VersionProbe for FakeProbe {
    fn probe(&self, expect_pt: &str, expect_fp: &str) -> Result<ProbeOutput, String> {
        self.calls
            .lock()
            .unwrap()
            .push((expect_pt.to_string(), expect_fp.to_string()));
        Ok(self.out.clone())
    }
}

struct FakeDb {
    running: Result<Vec<RunningBacktest>, String>,
    rows: Result<Vec<ExperimentRow>, String>,
}
impl ExperimentQuery for FakeDb {
    fn running_backtests(&self) -> Result<Vec<RunningBacktest>, String> {
        self.running.clone()
    }
    fn load_experiments(&self, _ids: &[String]) -> Result<Vec<ExperimentRow>, String> {
        self.rows.clone()
    }
}

fn ok_probe() -> ProbeOutput {
    ProbeOutput {
        exit_code: 0,
        stdout: "VERSION_CHECK HEAD=abc PT=PT333 FP=FP183 SPT=SPT8\n".to_string(),
        stderr: String::new(),
    }
}

fn base_config() -> RunnerConfig {
    RunnerConfig {
        ancestor: "0000001".to_string(),
        tag: "t8".to_string(),
        timeout_s: 10.0,
        expect_pt: "PT333".to_string(),
        expect_pack: "v42".to_string(),
        expect_fp: "FP183".to_string(),
        max_concurrent: 2,
        frozen_mode: FrozenMode::Auto,
        work_tree: "/wt".to_string(),
        log_dir: "logs".to_string(),
        engine: EngineKind::Js,
        engine_fallback: EngineFallback::Off,
        node_bin: "node".to_string(),
        richer_bin: "rust/target/release/richer-cli".to_string(),
        base_env: BTreeMap::from([
            ("PATH".to_string(), "/bin".to_string()),
            ("ENGINE".to_string(), "rust".to_string()),
            ("BACKTEST_TICK_CACHE_FROZEN".to_string(), "1".to_string()),
        ]),
    }
}

fn good_log(id: &str) -> String {
    format!(
        "[2026-12-24T00:00:00.000Z] [INFO][BacktestEngine][{id}] 策略包解析 | main v42 | 买1/1 腿\n\
         [2026-12-24T00:00:00.000Z] [INFO][BacktestEngine][{id}] pointType 模块启用 | PT333\n\
         [2026-12-24T00:00:00.000Z] [INFO][BacktestEngine][{id}] 点位类型激活（注册表缺省）| 激活 normal | 未激活 x | 专属腿停用 y\n\
         [2026-12-24T00:00:00.000Z] [INFO][BacktestEngine][{id}] ✅ 回放完成，耗时 5ms | 初始 100 -> 最终 101\n\
         [2026-12-24T00:00:00.000Z] [INFO][BacktestEngine][{id}] 📊 收益统计已写入: 2 票 | 胜率 50.0% | 净额 +1.0000 BNB | 收益率 +1.00%\n"
    )
}

// ────────────────────────────── dispatch ──────────────────────────────

#[test]
fn dispatch_env_commands_and_fallback() {
    assert_eq!(parse_engine(None).unwrap(), EngineKind::Js);
    assert_eq!(parse_engine(Some("")).unwrap(), EngineKind::Js);
    assert_eq!(parse_engine(Some("js")).unwrap(), EngineKind::Js);
    assert_eq!(parse_engine(Some("rust")).unwrap(), EngineKind::Rust);
    assert_eq!(
        parse_engine(Some("go")).unwrap_err(),
        "ENGINE 仅支持 js|rust（当前 go）"
    );
    assert_eq!(parse_fallback(None).unwrap(), EngineFallback::Off);
    assert_eq!(parse_fallback(Some("js")).unwrap(), EngineFallback::Js);
    assert_eq!(
        parse_fallback(Some("rust")).unwrap_err(),
        "ENGINE_FALLBACK 仅支持 off|js（当前 rust）"
    );
    assert_eq!(resolve_richer_bin(None), "rust/target/release/richer-cli");
    assert_eq!(resolve_richer_bin(Some("")), "rust/target/release/richer-cli");
    assert_eq!(resolve_richer_bin(Some("/x/richer-cli")), "/x/richer-cli");

    let js = build_engine_command(EngineKind::Js, "node", "rb", "exp1");
    assert_eq!(js.program, "node");
    assert_eq!(js.args, vec!["main.js", "start-experiment", "-e", "exp1", "--force"]);
    let rust = build_engine_command(EngineKind::Rust, "node", "/rb", "exp1");
    assert_eq!(rust.program, "/rb");
    assert_eq!(rust.args, vec!["backtest", "-e", "exp1", "--force"]);

    let base = BTreeMap::from([
        ("PATH".to_string(), "/bin".to_string()),
        ("ENGINE".to_string(), "rust".to_string()),
        ("BACKTEST_TICK_CACHE_FROZEN".to_string(), "1".to_string()),
    ]);
    let frozen = build_task_env(&base, true, EngineKind::Rust);
    assert_eq!(frozen.get("BACKTEST_TICK_CACHE_FROZEN").map(String::as_str), Some("1"));
    assert_eq!(frozen.get("ENGINE").map(String::as_str), Some("rust"));
    let warm = build_task_env(&base, false, EngineKind::Rust);
    assert!(!warm.contains_key("BACKTEST_TICK_CACHE_FROZEN"));
    assert_eq!(warm.get("ENGINE").map(String::as_str), Some("rust"));

    let spawn_err = SpawnError { message: "ENOENT".into(), spawn_level: true };
    let run_err = SpawnError { message: "exit 1".into(), spawn_level: false };
    assert!(should_fallback_to_js(EngineKind::Rust, EngineFallback::Js, &spawn_err));
    assert!(!should_fallback_to_js(EngineKind::Rust, EngineFallback::Off, &spawn_err));
    assert!(!should_fallback_to_js(EngineKind::Rust, EngineFallback::Js, &run_err));
    assert!(!should_fallback_to_js(EngineKind::Js, EngineFallback::Js, &spawn_err));
}

// ────────────────────────────── result parsing ──────────────────────────────

fn task_logs(id: &str, content: &str, mtime: f64) -> Vec<TaskLogFile> {
    vec![TaskLogFile {
        name: format!("experiment-{id}-2026-12-24.log"),
        content: content.to_string(),
        mtime_ms: mtime,
    }]
}

#[test]
fn task_result_parallel_ok_protocol_exact() {
    let inp = TaskResultInput {
        task_id: "exp1".into(),
        scope: "win-x".into(),
        frozen: true,
        code: Some(0),
        signal: None,
        timed_out: false,
        elapsed_ms: 12_600.0,
        log_files: task_logs("exp1", &good_log("exp1"), 10.0),
        logs_dir: "logs".into(),
        tag: "t8".into(),
        out_path: None,
        timeout_s: 10.0,
        expect_pack: "v42".into(),
        expect_pt: "PT333".into(),
        head: "abc123".into(),
        now_ms: 1_700_000_000_000.0,
    };
    let out: TaskResultOutput = collect_task_result(&inp);
    assert!(out.ok, "{:?}", out.note_lines);
    assert_eq!(out.log_path.as_deref(), Some("logs/experiment-exp1-2026-12-24.log"));
    let expected = concat!(
        "EXP=exp1\n",
        "HEAD=abc123\n",
        "RC=0\n",
        "MODE=frozen\n",
        "SCOPE=win-x\n",
        "LOG=logs/experiment-exp1-2026-12-24.log\n",
        "ERROR=0 WRITE_FAIL=0 GATE_EXC=0\n",
        "REPLAY=回放完成，耗时 5ms | 初始 100 -> 最终 101\n",
        "STATS=收益统计已写入: 2 票 | 胜率 50.0% | 净额 +1.0000 BNB | 收益率 +1.00%\n",
        "PACK=策略包解析 | main v42 | 买1/1 腿\n",
        "PT=pointType 模块启用 | PT333\n",
        "TYPES=点位类型激活（注册表缺省）| 激活 normal | 未激活 x | 专属腿停用 y\n"
    );
    assert_eq!(out.done_text, expected);
    assert_eq!(
        out.summary_line.as_deref(),
        Some("用时 13s | MODE=frozen | 收益统计已写入: 2 票 | 胜率 50.0% | 净额 +1.0000 BNB | 收益率 +1.00%")
    );
    assert!(out.note_lines.is_empty());
}

#[test]
fn task_result_parallel_failures_notes_order_and_missing_log() {
    let bad_log = format!(
        "{}[2026-12-24T00:00:00.000Z] [ERROR][BacktestEngine][exp2] 落库失败 x\n[WARN] 因子门异常（fail-open 放行） y\n",
        good_log("exp2")
    );
    let inp = TaskResultInput {
        task_id: "exp2".into(),
        scope: "case-x".into(),
        frozen: false,
        code: Some(1),
        signal: None,
        timed_out: true,
        elapsed_ms: 2_400.0,
        log_files: vec![
            TaskLogFile {
                name: "experiment-exp2-2026-12-24.log".into(),
                content: bad_log,
                mtime_ms: 5.0,
            },
            TaskLogFile {
                name: "experiment-exp2-old.log".into(),
                content: "old".into(),
                mtime_ms: 1.0,
            },
        ],
        logs_dir: "/wt/logs".into(),
        tag: "t8".into(),
        out_path: None,
        timeout_s: 10.0,
        expect_pack: "v42".into(),
        expect_pt: "PT999".into(),
        head: "abc123".into(),
        now_ms: 1_700_000_000_000.0,
    };
    let out = collect_task_result(&inp);
    assert!(!out.ok);
    // Failure notes in JS order: timeout, exit code (relative path), integrity, no stats? (stats present), pack/pt
    let msgs: Vec<String> = out
        .note_lines
        .iter()
        .map(|l| l.split_once("] ").map(|x| x.1.to_string()).unwrap_or_else(|| l.clone()))
        .collect();
    assert!(msgs[0].starts_with("FAIL exp2 超时 10s，已 kill"), "{msgs:?}");
    assert_eq!(
        msgs[1],
        "FAIL exp2 引擎退出码 1（见 logs/run-parallel-t8-exp2.out 尾部）"
    );
    assert_eq!(
        msgs[2],
        "FAIL exp2 完整性三条不为 0（ERROR=1 WRITE_FAIL=1 GATE_EXC=1）"
    );
    assert_eq!(msgs[3], "FAIL exp2 引擎横幅没有 PT999");
    assert_eq!(out.done_text.lines().nth(2), Some("RC=1"));
    assert!(out.done_text.contains("ERROR=1 WRITE_FAIL=1 GATE_EXC=1\n"));
    assert!(out.done_text.contains("SCOPE=case-x\n"));
    assert!(!out.note_lines.iter().any(|l| l.contains("日志无「收益统计已写入」")));

    // Missing log -> short done text with NONE
    let mut miss = inp.clone();
    miss.task_id = "exp3".into();
    miss.logs_dir = "logs".into();
    miss.log_files.clear();
    miss.timed_out = false;
    miss.code = Some(0);
    let out = collect_task_result(&miss);
    assert!(!out.ok);
    assert_eq!(out.log_path, None);
    assert_eq!(
        out.done_text,
        "EXP=exp3\nHEAD=abc123\nRC=0\nMODE=warm\nSCOPE=case-x\nLOG=NONE\n"
    );
    assert!(out
        .note_lines
        .iter()
        .any(|l| l.ends_with("FAIL exp3 找不到日志（out: logs/run-parallel-t8-exp3.out）")));
}

#[test]
fn task_result_serial_protocol_and_missing_log() {
    let inp = SerialTaskResultInput {
        task_id: "exp1".into(),
        code: Some(0),
        elapsed_ms: 3_900.0,
        log_files: task_logs("exp1", &good_log("exp1"), 10.0),
        logs_dir: "logs".into(),
        head: "abc123".into(),
        expect_pack: "v42".into(),
        expect_pt: "PT333".into(),
        out_path: "logs/run-serial-t8-exp1.out".into(),
    };
    let out = collect_serial_task_result(&inp);
    assert!(out.ok);
    let lines: Vec<&str> = out.done_text.lines().collect();
    assert_eq!(
        lines,
        vec![
            "EXP=exp1",
            "HEAD=abc123",
            "RC=0",
            "LOG=logs/experiment-exp1-2026-12-24.log",
            "ERROR=0 WRITE_FAIL=0 GATE_EXC=0",
            "REPLAY=回放完成，耗时 5ms | 初始 100 -> 最终 101",
            "STATS=收益统计已写入: 2 票 | 胜率 50.0% | 净额 +1.0000 BNB | 收益率 +1.00%",
            "PACK=策略包解析 | main v42 | 买1/1 腿",
            "PT=pointType 模块启用 | PT333",
            "TYPES=点位类型激活（注册表缺省）| 激活 normal | 未激活 x | 专属腿停用 y",
        ]
    );
    assert_eq!(out.summary_line.as_deref(), Some("exp1 跑批完成（用时 3s）"));
    assert!(out.note_lines.is_empty());

    let mut miss = inp.clone();
    miss.log_files.clear();
    let out = collect_serial_task_result(&miss);
    assert!(!out.ok);
    assert_eq!(out.log_path, None);
    assert_eq!(out.note_lines, vec!["FAIL exp1 找不到日志"]);
    assert_eq!(out.done_text, "");
    assert_eq!(out.summary_line, None);
}

// ────────────────────────────── gate ──────────────────────────────

#[test]
fn gate_arg_env_parsers() {
    let ids = vec!["a".to_string(), "b".to_string()];
    validate_runner_args("abc", "tag", 60.0, "PT333", "v1", &ids, GateMode::Parallel).unwrap();
    assert_eq!(
        validate_runner_args("", "tag", 60.0, "PT333", "v1", &ids, GateMode::Parallel).unwrap_err(),
        "参数不合法（ancestor/标签/超时秒/期望PT/期望主包版本/实验id 必填）"
    );
    assert_eq!(
        validate_runner_args("abc", "tag", 0.0, "PT333", "v1", &ids, GateMode::Parallel).unwrap_err(),
        "参数不合法（ancestor/标签/超时秒/期望PT/期望主包版本/实验id 必填）"
    );
    let dup = vec!["a".to_string(), "a".to_string()];
    assert_eq!(
        validate_runner_args("abc", "tag", 60.0, "PT333", "v1", &dup, GateMode::Parallel).unwrap_err(),
        "实验 id 列表含重复：拒绝启动（避免同实验并发互相覆盖数据）"
    );
    // serial allows duplicate ids (stale shell behavior) and uses serial usage on invalid
    validate_runner_args("abc", "tag", 60.0, "PT333", "v1", &dup, GateMode::Serial).unwrap();
    assert!(validate_runner_args("abc", "tag", 60.0, "PT333", "v1", &[], GateMode::Serial)
        .unwrap_err()
        .starts_with("用法：tmp-run-backtests-serial.sh"));

    assert_eq!(parse_frozen_mode(None).unwrap(), FrozenMode::Auto);
    assert_eq!(parse_frozen_mode(Some("")).unwrap(), FrozenMode::Auto);
    assert_eq!(parse_frozen_mode(Some("all")).unwrap(), FrozenMode::All);
    assert_eq!(parse_frozen_mode(Some("off")).unwrap(), FrozenMode::Off);
    assert_eq!(
        parse_frozen_mode(Some("auto ")).unwrap_err(),
        "FROZEN_MODE 仅支持 auto|all|off（当前 auto ）"
    );
    assert_eq!(parse_max_concurrent(None), 2);
    assert_eq!(parse_max_concurrent(Some("")), 2);
    assert_eq!(parse_max_concurrent(Some("3")), 3);
    assert_eq!(parse_max_concurrent(Some("3abc")), 3);
    assert_eq!(parse_max_concurrent(Some("abc")), 2);
    assert_eq!(parse_max_concurrent(Some("0")), 2);
    assert_eq!(parse_max_concurrent(Some("-5")), 1);
    assert_eq!(parse_max_concurrent(Some(" 4")), 4);
    assert_eq!(resolve_expect_fp(None), "FP75");
    assert_eq!(resolve_expect_fp(Some("")), "FP75");
    assert_eq!(resolve_expect_fp(Some("FP183")), "FP183");

    // argv parsers mirror script argv handling
    let argv: Vec<String> = ["anc", "tag", "60", "PT333", "v1", "e1", "e2"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let pa = parse_parallel_argv(&argv).unwrap();
    assert_eq!(pa.ancestor, "anc");
    assert_eq!(pa.timeout_s, 60.0);
    assert_eq!(pa.ids, vec!["e1".to_string(), "e2".to_string()]);
    assert_eq!(
        parse_parallel_argv(&argv[..5]).unwrap_err(),
        "用法：node scripts/run-backtests-parallel.cjs <ancestor提交> <标签> <超时秒> <期望PT> <期望主包版本> <实验id> [<实验id>…]"
    );
    let bad: Vec<String> = ["anc", "tag", "0", "PT333", "v1", "e1"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    assert_eq!(
        parse_parallel_argv(&bad).unwrap_err(),
        "参数不合法（ancestor/标签/超时秒/期望PT/期望主包版本/实验id 必填）"
    );
    let dup: Vec<String> = ["anc", "tag", "60", "PT333", "v1", "e1", "e1"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    assert_eq!(
        parse_parallel_argv(&dup).unwrap_err(),
        "实验 id 列表含重复：拒绝启动（避免同实验并发互相覆盖数据）"
    );
    // serial: empty timeout -> 3600 default; duplicate ids allowed
    let sargv: Vec<String> = ["anc", "tag", "", "PT333", "v1", "e1", "e1"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let sa = parse_serial_argv(&sargv).unwrap();
    assert_eq!(sa.timeout_s, 3600.0);
    assert_eq!(sa.ids.len(), 2);
    assert_eq!(
        parse_serial_argv(&sargv[..5]).unwrap_err(),
        "用法：tmp-run-backtests-serial.sh <须是 HEAD 祖先的提交> <标签> <超时秒> <期望 PT> <期望主包版本> <实验id>…"
    );
}

#[test]
fn gate_sequence_success_and_failures() {
    let git = FakeGit::clean("abc123");
    let probe = FakeProbe { out: ok_probe(), calls: Mutex::new(Vec::new()) };
    let db = FakeDb {
        running: Ok(vec![]),
        rows: Ok(vec![
            experiment_row("e1", Some("one"), Some("backtest"), r#"{"backtest":{"startTime":"2026-12-05T00:00:00Z","endTime":"2026-12-06T00:00:00Z"}}"#),
            experiment_row("e2", Some("two"), Some("backtest"), r#"{"backtest":{"sourceExperimentId":"src","cacheEnabled":false}}"#),
        ]),
    };
    let ids = vec!["e1".to_string(), "e2".to_string()];
    let ok = run_gate(GateMode::Parallel, "0001", "PT333", "FP183", &ids, &git, &probe, &db).unwrap();
    assert_eq!(ok.head, "abc123");
    assert_eq!(ok.tasks.len(), 2);
    assert_eq!(ok.tasks[0].id, "e1");
    assert!(ok.tasks[0].scope.starts_with("win-"));
    assert!(ok.tasks[0].freezable);
    assert_eq!(ok.tasks[1].scope, "src:src");
    assert!(!ok.tasks[1].freezable);
    assert_eq!(
        ok.notes,
        vec![
            "━━ 闸门① 工作树已跟踪文件干净；HEAD 含指定提交 0001",
            "━━ 闸门② 树内版本断言",
            "━━ 闸门③ 无其它回测在跑（DB running/initializing backtest）",
            "闸门通过：HEAD=abc123",
        ]
    );
    assert_eq!(probe.calls.lock().unwrap().as_slice(), &[("PT333".to_string(), "FP183".to_string())]);
    // untracked files allowed
    let git_untracked = FakeGit { status: Ok("?? foo\n?? bar\n".into()), ..FakeGit::clean("abc") };
    assert!(run_gate(GateMode::Parallel, "0001", "PT333", "FP183", &ids, &git_untracked, &probe, &db).is_ok());

    // dirty tracked
    let dirty = FakeGit { status: Ok(" M src/a.js\n?? ok\n".into()), ..FakeGit::clean("abc") };
    let fail = run_gate(GateMode::Parallel, "0001", "PT333", "FP183", &ids, &dirty, &probe, &db).unwrap_err();
    assert_eq!(fail.message, "工作树有已跟踪文件改动:  M src/a.js");
    assert_eq!(fail.notes.last().unwrap(), "FAIL 工作树有已跟踪文件改动:  M src/a.js");

    // ancestor false
    let bad_anc = FakeGit { ancestor: Ok(false), ..FakeGit::clean("abc123") };
    let fail = run_gate(GateMode::Parallel, "0001", "PT333", "FP183", &ids, &bad_anc, &probe, &db).unwrap_err();
    assert_eq!(fail.message, "HEAD abc123 不含指定提交 0001");

    // probe failure messages differ parallel vs serial
    let bad_probe = FakeProbe {
        out: ProbeOutput { exit_code: 3, stdout: "VERSION_CHECK ...\n".into(), stderr: "err".into() },
        calls: Mutex::new(Vec::new()),
    };
    let fp = run_gate(GateMode::Parallel, "0001", "PT333", "FP183", &ids, &git, &bad_probe, &db).unwrap_err();
    assert_eq!(
        fp.message,
        "树内版本断言不过（期望 PT333 / FP183 / 普通做市币激活；T362 起强势做市币可激活，不再要求其停用）"
    );
    assert_eq!(fp.raw_stdout, "VERSION_CHECK ...\n");
    let fs = run_gate(GateMode::Serial, "0001", "PT333", "FP183", &ids, &git, &bad_probe, &db).unwrap_err();
    assert_eq!(
        fs.message,
        "树内版本断言不过（期望 PT333 / FP183 / 普通做市币激活 / 强势做市币不激活）"
    );

    // running query failure: parallel fail-loud, serial silently passes (shell parity)
    let err_db = FakeDb { running: Err("timeout".into()), rows: Ok(vec![]) };
    let fail = run_gate(GateMode::Parallel, "0001", "PT333", "FP183", &ids, &git, &probe, &err_db).unwrap_err();
    assert_eq!(fail.message, "查询运行中回测失败: timeout");
    run_gate(GateMode::Serial, "0001", "PT333", "FP183", &ids, &git, &probe, &err_db).unwrap();

    // running row blocks both
    let busy = FakeDb {
        running: Ok(vec![RunningBacktest { id: "x".into(), experiment_name: "busy".into() }]),
        rows: Ok(vec![]),
    };
    let fp = run_gate(GateMode::Parallel, "0001", "PT333", "FP183", &ids, &git, &probe, &busy).unwrap_err();
    assert_eq!(
        fp.message,
        "有别的回测在跑（本跑批器只在无其它回测时启动，避免 DB/缓存争用）：x busy"
    );
    let fs_run = run_gate(GateMode::Serial, "0001", "PT333", "FP183", &ids, &git, &probe, &busy).unwrap_err();
    assert_eq!(fs_run.message, "有别的回测在跑（同一时间只跑一个回测）：x busy");

    // target row validation
    let missing = FakeDb { running: Ok(vec![]), rows: Ok(vec![]) };
    let f = run_gate(GateMode::Parallel, "0001", "PT333", "FP183", &ids, &git, &probe, &missing).unwrap_err();
    assert_eq!(f.message, "实验不存在: e1");
    let wrong_mode = FakeDb {
        running: Ok(vec![]),
        rows: Ok(vec![experiment_row("e1", None, Some("virtual"), "{}")]),
    };
    let f = run_gate(GateMode::Parallel, "0001", "PT333", "FP183", &["e1".to_string()], &git, &probe, &wrong_mode).unwrap_err();
    assert_eq!(f.message, "实验 e1 不是 backtest 模式（trading_mode=virtual）");
    let rows_err = FakeDb { running: Ok(vec![]), rows: Err("read fail".into()) };
    let f = run_gate(GateMode::Parallel, "0001", "PT333", "FP183", &ids, &git, &probe, &rows_err).unwrap_err();
    assert_eq!(f.message, "读取实验行失败: read fail");
}

#[test]
fn gate_probe_stdout_ordering_matches_script() {
    // Parallel: gate①, gate②, probe stdout, gate③, pass
    let fs = FakeFs::default();
    let clock = FakeClock::new(1_000_000.0);
    let spawner = FakeSpawner::new();
    let git = FakeGit::clean("abc123");
    let probe = FakeProbe {
        out: ProbeOutput {
            exit_code: 0,
            stdout: "VERSION_CHECK_RAW\n".into(),
            stderr: String::new(),
        },
        calls: Mutex::new(Vec::new()),
    };
    let db = FakeDb { running: Ok(vec![]), rows: Ok(vec![]) };
    let mut drv = ParallelDriver::new(
        base_config(),
        DriverDeps { fs: &fs, clock: &clock, spawner: &spawner, git: &git },
    );
    assert!(drv.begin_gate_parallel_with_ids(&probe, &db, &[]));
    let out = fs.stdout();
    let i1 = out.find("闸门①").unwrap();
    let i2 = out.find("闸门②").unwrap();
    let iraw = out.find("VERSION_CHECK_RAW").unwrap();
    let i3 = out.find("闸门③").unwrap();
    let ipass = out.find("闸门通过").unwrap();
    assert!(i1 < i2 && i2 < iraw && iraw < i3 && i3 < ipass, "{out}");

    // Probe failure: gate①, gate②, probe stdout, FAIL
    let fs2 = FakeFs::default();
    let clock2 = FakeClock::new(2_000_000.0);
    let probe_fail = FakeProbe {
        out: ProbeOutput {
            exit_code: 3,
            stdout: "VERSION_FAIL_RAW\n".into(),
            stderr: String::new(),
        },
        calls: Mutex::new(Vec::new()),
    };
    let mut drv2 = ParallelDriver::new(
        base_config(),
        DriverDeps { fs: &fs2, clock: &clock2, spawner: &spawner, git: &git },
    );
    assert!(!drv2.begin_gate_parallel_with_ids(&probe_fail, &db, &[]));
    let out2 = fs2.stdout();
    let i1 = out2.find("闸门①").unwrap();
    let i2 = out2.find("闸门②").unwrap();
    let iraw = out2.find("VERSION_FAIL_RAW").unwrap();
    let ifail = out2.find("FAIL 树内版本断言不过").unwrap();
    assert!(i1 < i2 && i2 < iraw && iraw < ifail, "{out2}");
}

// ────────────────────────────── parallel driver ──────────────────────────────

fn run_parallel_driver(
    cfg: RunnerConfig,
    fs: &FakeFs,
    clock: &FakeClock,
    spawner: &FakeSpawner,
    git: &FakeGit,
) -> ParallelDriver<'static> {
    // Leak-free? We only use inside a function scope via helper struct; instead
    // construct inline in tests. This stub exists to document shape.
    let _ = (cfg, fs, clock, spawner, git);
    panic!("use inline construction")
}

#[test]
fn parallel_driver_happy_path_warm_then_frozen_and_protocol() {
    let fs = FakeFs::default();
    let clock = FakeClock::new(1_700_000_000_000.0);
    let spawner = FakeSpawner::new();
    let git = FakeGit::clean("abc123");
    let probe = FakeProbe { out: ok_probe(), calls: Mutex::new(Vec::new()) };
    let db = FakeDb {
        running: Ok(vec![]),
        rows: Ok(vec![
            experiment_row("e1", Some("one"), Some("backtest"), r#"{"backtest":{"startTime":"2026-12-05T00:00:00Z","endTime":"2026-12-06T00:00:00Z"}}"#),
            experiment_row("e2", Some("two"), Some("backtest"), r#"{"backtest":{"startTime":"2026-12-05T00:00:00Z","endTime":"2026-12-06T00:00:00Z"}}"#),
        ]),
    };
    fs.put("logs/experiment-e1-2026-12-24.log", &good_log("e1"));
    fs.put("logs/experiment-e2-2026-12-24.log", &good_log("e2"));
    let mut cfg = base_config();
    cfg.max_concurrent = 1;
    let mut drv = ParallelDriver::new(
        cfg,
        DriverDeps {
            fs: &fs,
            clock: &clock,
            spawner: &spawner,
            git: &git,
        },
    );
    assert!(drv.begin_gate_parallel_with_ids(&probe, &db, &["e1".into(), "e2".into()]));
    drv.start_parallel_tasks();
    // Only first task spawned (MAX_CONCURRENT=1); warm clears frozen env.
    let spawned = spawner.spawned();
    assert_eq!(spawned.len(), 1);
    assert_eq!(spawned[0].program, "node");
    assert_eq!(spawned[0].args, vec!["main.js", "start-experiment", "-e", "e1", "--force"]);
    assert_eq!(spawned[0].cwd, "/wt");
    assert!(!spawned[0].env.contains_key("BACKTEST_TICK_CACHE_FROZEN"));
    assert_eq!(spawned[0].env.get("ENGINE").map(String::as_str), Some("rust"));
    assert_eq!(spawned[0].out_path, "logs/run-parallel-t8-e1.out");

    clock.set(1_700_000_002_000.0);
    spawner.complete("e1", Some(0), None);
    drv.step(1_700_000_002_000.0);
    // e2 now spawned frozen (same scope auto), env frozen=1
    let spawned = spawner.spawned();
    assert_eq!(spawned.len(), 2);
    assert_eq!(spawned[1].args, vec!["main.js", "start-experiment", "-e", "e2", "--force"]);
    assert_eq!(spawned[1].env.get("BACKTEST_TICK_CACHE_FROZEN").map(String::as_str), Some("1"));
    // done file for e1
    let done1 = fs.get("logs/run-parallel-t8-e1-done.txt");
    assert!(done1.contains("EXP=e1\nHEAD=abc123\nRC=0\nMODE=warm\n") || done1.contains("MODE=warm"));
    assert!(done1.contains("ERROR=0 WRITE_FAIL=0 GATE_EXC=0\n"));
    assert!(done1.contains("STATS=收益统计已写入"));
    // stdout note includes 开始 + 跑批完成
    let stdout = fs.stdout();
    assert!(stdout.contains("━━ e1 开始（MODE=warm 正常预热，scope="));
    assert!(stdout.contains("e1 跑批完成（用时 2s | MODE=warm | 收益统计已写入"));

    clock.set(1_700_000_005_500.0);
    spawner.complete("e2", Some(0), None);
    drv.step(1_700_000_005_500.0);
    assert!(drv.is_finished());
    assert_eq!(drv.exit_code, Some(0));
    let done2 = fs.get("logs/run-parallel-t8-e2-done.txt");
    assert!(done2.contains("MODE=frozen\n"));
    let summary = fs.get("logs/run-parallel-t8-summary.txt");
    assert!(summary.contains("◆ 并行跑批标签=t8 | MAX_CONCURRENT=1 | FROZEN_MODE=auto | 任务 2 个"));
    assert!(summary.contains("PARALLEL_DONE t8 rc=0\n"));
    assert!(summary.trim_end().ends_with("PARALLEL_DONE t8 rc=0"));
    assert!(summary.contains("并行回测结束 rc=0"));
    // done raw text appended once (plus note)
    assert!(summary.contains("EXP=e1\nHEAD=abc123"));
    let _ = run_parallel_driver;
}

#[test]
fn parallel_driver_timeout_kill_escalation_and_failure_rc() {
    let fs = FakeFs::default();
    let clock = FakeClock::new(1_000_000.0);
    let spawner = FakeSpawner::new();
    let git = FakeGit::clean("abc");
    let probe = FakeProbe { out: ok_probe(), calls: Mutex::new(Vec::new()) };
    let db = FakeDb {
        running: Ok(vec![]),
        rows: Ok(vec![
            experiment_row("e1", Some("one"), Some("backtest"), "{}"),
            experiment_row("e2", Some("two"), Some("backtest"), "{}"),
        ]),
    };
    let mut cfg = base_config();
    cfg.timeout_s = 5.0;
    cfg.max_concurrent = 2;
    let mut drv = ParallelDriver::new(
        cfg,
        DriverDeps { fs: &fs, clock: &clock, spawner: &spawner, git: &git },
    );
    assert!(drv.begin_gate_parallel_with_ids(&probe, &db, &["e1".into(), "e2".into()]));
    drv.start_parallel_tasks();
    assert_eq!(spawner.spawned().len(), 2);
    // just before timeout: no kill
    drv.step(1_004_999.0);
    assert!(spawner.kills("e1").is_empty());
    // at t0+5s exactly: JS setTimeout fires (>= timeout) -> SIGTERM both, no SIGKILL yet
    drv.step(1_005_000.0);
    assert_eq!(spawner.kills("e1"), vec![KillSignal::SigTerm]);
    assert_eq!(spawner.kills("e2"), vec![KillSignal::SigTerm]);
    // 10s grace elapsed: SIGKILL
    clock.set(1_015_000.0);
    drv.step(1_015_000.0);
    assert_eq!(spawner.kills("e1"), vec![KillSignal::SigTerm, KillSignal::SigKill]);
    // children close with no code (signal)
    spawner.complete("e1", None, Some("SIGTERM"));
    spawner.complete("e2", None, Some("SIGTERM"));
    drv.step(1_015_010.0);
    assert!(drv.is_finished());
    assert_eq!(drv.exit_code, Some(1));
    let done = fs.get("logs/run-parallel-t8-e1-done.txt");
    assert_eq!(done.lines().nth(2), Some("RC=signal:SIGTERM"));
    assert!(done.contains("LOG=NONE\n"));
    let stdout = fs.stdout();
    assert!(stdout.contains("FAIL e1 超时 5s，已 kill"));
    // no log file -> collectTaskResult returns early with 找不到日志（out: ...）
    assert!(stdout.contains("FAIL e1 找不到日志（out: logs/run-parallel-t8-e1.out）"));
    let summary = fs.get("logs/run-parallel-t8-summary.txt");
    assert!(summary.trim_end().ends_with("PARALLEL_DONE t8 rc=1"));
}

#[test]
fn parallel_driver_signal_stop_and_spawn_failure_fallback() {
    // Signal stop path
    let fs = FakeFs::default();
    let clock = FakeClock::new(1_000_000.0);
    let spawner = FakeSpawner::new();
    let git = FakeGit::clean("abc");
    let probe = FakeProbe { out: ok_probe(), calls: Mutex::new(Vec::new()) };
    let db = FakeDb {
        running: Ok(vec![]),
        rows: Ok(vec![
            experiment_row("e1", None, Some("backtest"), "{}"),
            experiment_row("e2", None, Some("backtest"), "{}"),
        ]),
    };
    let mut cfg = base_config();
    cfg.max_concurrent = 2;
    let mut drv = ParallelDriver::new(
        cfg.clone(),
        DriverDeps { fs: &fs, clock: &clock, spawner: &spawner, git: &git },
    );
    assert!(drv.begin_gate_parallel_with_ids(&probe, &db, &["e1".into(), "e2".into()]));
    drv.start_parallel_tasks();
    let signals = ScriptedSignal::new();
    signals.push("SIGTERM");
    signals.push("SIGKILL"); // second signal ignored while stopping
    drv.step_with_signal(1_000_100.0, &signals);
    let stdout = fs.stdout();
    assert!(stdout.contains("收到 SIGTERM：停止派发新任务，终止 2 个在跑任务"));
    assert!(!stdout.contains("收到 SIGKILL"));
    assert_eq!(spawner.kills("e1"), vec![KillSignal::SigTerm]);
    assert_eq!(spawner.kills("e2"), vec![KillSignal::SigTerm]);
    spawner.complete("e1", None, Some("SIGTERM"));
    spawner.complete("e2", None, Some("SIGTERM"));
    drv.step(1_000_200.0);
    assert!(drv.is_finished());
    assert_eq!(drv.exit_code, Some(1));

    // Signal with no active tasks finalizes immediately
    let fs2 = FakeFs::default();
    let clock2 = FakeClock::new(2_000_000.0);
    let spawner2 = FakeSpawner::new();
    let mut drv2 = ParallelDriver::new(
        cfg.clone(),
        DriverDeps { fs: &fs2, clock: &clock2, spawner: &spawner2, git: &git },
    );
    let signals2 = ScriptedSignal::new();
    signals2.push("SIGINT");
    drv2.poll_signal(&signals2, 2_000_000.0);
    assert!(drv2.is_finished());
    assert_eq!(drv2.exit_code, Some(1));
    assert!(fs2.stdout().contains("收到 SIGINT：停止派发新任务，终止 0 个在跑任务"));

    // Rust engine spawn-level failure + ENGINE_FALLBACK=js retries JS command
    let fs3 = FakeFs::default();
    let clock3 = FakeClock::new(3_000_000.0);
    let spawner3 = FakeSpawner::new();
    spawner3.fail_next(SpawnError { message: "ENOENT".into(), spawn_level: true });
    let probe3 = FakeProbe { out: ok_probe(), calls: Mutex::new(Vec::new()) };
    let db3 = FakeDb {
        running: Ok(vec![]),
        rows: Ok(vec![experiment_row("e1", None, Some("backtest"), "{}")]),
    };
    let mut rcfg = cfg.clone();
    rcfg.engine = EngineKind::Rust;
    rcfg.engine_fallback = EngineFallback::Js;
    let mut drv3 = ParallelDriver::new(
        rcfg.clone(),
        DriverDeps { fs: &fs3, clock: &clock3, spawner: &spawner3, git: &git },
    );
    assert!(drv3.begin_gate_parallel_with_ids(&probe3, &db3, &["e1".into()]));
    drv3.start_parallel_tasks();
    let spawned = spawner3.spawned();
    assert_eq!(spawned.len(), 2);
    assert_eq!(spawned[0].program, "rust/target/release/richer-cli");
    assert_eq!(spawned[0].args, vec!["backtest", "-e", "e1", "--force"]);
    assert_eq!(spawned[1].program, "node");
    assert_eq!(spawned[1].args, vec!["main.js", "start-experiment", "-e", "e1", "--force"]);
    // ENGINE stays inherited on fallback child (ordinary env var)
    assert_eq!(spawned[1].env.get("ENGINE").map(String::as_str), Some("rust"));
    assert!(fs3.stdout().contains("ENGINE=rust spawn 级故障，按 ENGINE_FALLBACK=js 回退"));
    let out3 = fs3.stdout();
    let p_start = out3.find("━━ e1 开始（MODE=warm 正常预热").unwrap();
    let p_fallback = out3.find("ENGINE=rust spawn 级故障").unwrap();
    assert!(p_start < p_fallback, "{}", out3);

    // Without fallback: spawn failure marks FAIL and task result rc=1
    let fs4 = FakeFs::default();
    let clock4 = FakeClock::new(4_000_000.0);
    let spawner4 = FakeSpawner::new();
    spawner4.fail_next(SpawnError { message: "ENOENT".into(), spawn_level: true });
    let mut nofb = rcfg.clone();
    nofb.engine_fallback = EngineFallback::Off;
    let mut drv4 = ParallelDriver::new(
        nofb,
        DriverDeps { fs: &fs4, clock: &clock4, spawner: &spawner4, git: &git },
    );
    assert!(drv4.begin_gate_parallel_with_ids(&probe3, &db3, &["e1".into()]));
    drv4.start_parallel_tasks();
    assert!(drv4.is_finished());
    assert_eq!(drv4.exit_code, Some(1));
    assert!(fs4.stdout().contains("FAIL e1 spawn 失败: ENOENT"));
    let out4 = fs4.stdout();
    let p_start4 = out4.find("━━ e1 开始（MODE=warm 正常预热").unwrap();
    let p_fail4 = out4.find("FAIL e1 spawn 失败: ENOENT").unwrap();
    assert!(p_start4 < p_fail4, "{}", out4);
    let done = fs4.get("logs/run-parallel-t8-e1-done.txt");
    assert!(done.contains("LOG=NONE\n"));
}

// ────────────────────────────── serial driver ──────────────────────────────

fn serial_driver<'a>(
    cfg: RunnerConfig,
    fs: &'a FakeFs,
    clock: &'a FakeClock,
    spawner: &'a FakeSpawner,
    git: &'a FakeGit,
    ids: Vec<String>,
) -> SerialDriver<'a> {
    SerialDriver::new(
        cfg,
        DriverDeps { fs, clock, spawner, git },
        ids,
    )
}

#[test]
fn serial_driver_sequential_done_protocol_and_failure_continuation() {
    let fs = FakeFs::default();
    let clock = FakeClock::new(10_000_000.0);
    let spawner = FakeSpawner::new();
    let git = FakeGit::clean("abc123");
    fs.put("logs/experiment-e1-2026-12-24.log", &good_log("e1"));
    fs.put("logs/experiment-e2-2026-12-24.log", &good_log("e2"));
    // serial does NOT set/remove frozen env; inherit base as-is
    let cfg = base_config();
    let mut drv = serial_driver(cfg, &fs, &clock, &spawner, &git, vec!["e1".into(), "e2".into()]);
    drv.start_serial();
    assert_eq!(spawner.spawned().len(), 1);
    assert_eq!(spawner.spawned()[0].env.get("BACKTEST_TICK_CACHE_FROZEN").map(String::as_str), Some("1"));
    clock.set(10_003_000.0);
    spawner.complete("e1", Some(0), None);
    drv.step(10_003_000.0);
    // second task starts only after first finishes
    assert_eq!(spawner.spawned().len(), 2);
    assert_eq!(spawner.spawned()[1].args, vec!["main.js", "start-experiment", "-e", "e2", "--force"]);
    let done1 = fs.get("logs/run-serial-t8-e1-done.txt");
    let lines: Vec<&str> = done1.lines().collect();
    assert_eq!(lines[0], "EXP=e1");
    assert_eq!(lines[1], "HEAD=abc123");
    assert_eq!(lines[2], "RC=0");
    assert_eq!(lines[3], "LOG=logs/experiment-e1-2026-12-24.log");
    assert_eq!(lines[4], "ERROR=0 WRITE_FAIL=0 GATE_EXC=0");
    assert!(lines.iter().all(|l| !l.starts_with("MODE=") && !l.starts_with("SCOPE=")));
    let stdout = fs.stdout();
    assert!(stdout.contains("e1 跑批完成（用时 3s）"));
    clock.set(10_005_500.0);
    spawner.complete("e2", Some(0), None);
    drv.step(10_005_500.0);
    assert!(drv.is_finished());
    assert_eq!(drv.exit_code, Some(0));
    let summary = fs.get("logs/run-serial-t8-summary.txt");
    assert!(summary.contains("━━ e1 开始"));
    assert!(summary.contains("串行回测结束 rc=0"));
    assert!(summary.trim_end().ends_with("SERIAL_DONE t8 rc=0"));
}

#[test]
fn serial_driver_missing_log_continues_and_timeout_strict_gt_kills() {
    // missing log for e1 -> FAIL note, no done, continue e2
    let fs = FakeFs::default();
    let clock = FakeClock::new(20_000_000.0);
    let spawner = FakeSpawner::new();
    let git = FakeGit::clean("abc");
    fs.put("logs/experiment-e2-2026-12-24.log", &good_log("e2"));
    let mut drv = serial_driver(base_config(), &fs, &clock, &spawner, &git, vec!["e1".into(), "e2".into()]);
    drv.start_serial();
    spawner.complete("e1", Some(0), None);
    drv.step(20_001_000.0);
    assert!(fs.stdout().contains("FAIL e1 找不到日志"));
    assert!(!fs.has("logs/run-serial-t8-e1-done.txt"));
    assert_eq!(spawner.spawned().len(), 2);
    spawner.complete("e2", Some(0), None);
    drv.step(20_002_000.0);
    assert!(drv.is_finished());
    assert_eq!(drv.exit_code, Some(1));
    assert!(fs.has("logs/run-serial-t8-e2-done.txt"));

    // timeout: shell condition uses floor epoch seconds difference > timeout_s
    let fs2 = FakeFs::default();
    // t0 epoch seconds = 30_000_000.999 -> floor 30_000_000
    let clock2 = FakeClock::new(30_000_000.0);
    let spawner2 = FakeSpawner::new();
    let mut cfg = base_config();
    cfg.timeout_s = 2.0;
    let mut drv2 = serial_driver(cfg, &fs2, &clock2, &spawner2, &git, vec!["e1".into(), "e2".into()]);
    drv2.start_serial();
    // elapsed epoch seconds = 2 -> not > 2
    drv2.step(30_002_000.0);
    assert!(spawner2.kills("e1").is_empty());
    assert!(!drv2.is_finished());
    // elapsed epoch seconds = 3 -> > 2 -> SIGTERM + fail immediately (no SIGKILL, no e2)
    drv2.step(30_003_000.0);
    assert_eq!(spawner2.kills("e1"), vec![KillSignal::SigTerm]);
    assert!(drv2.is_finished());
    assert_eq!(drv2.exit_code, Some(1));
    assert_eq!(spawner2.spawned().len(), 1);
    let out = fs2.stdout();
    assert!(out.contains("FAIL e1 超时 2s，已 kill"));
    let summary = fs2.get("logs/run-serial-t8-summary.txt");
    assert!(summary.trim_end().ends_with("SERIAL_DONE t8 rc=1"));
    assert!(!summary.contains("串行回测结束"));
}

#[test]
fn serial_driver_failure_notes_and_rc1_continue() {
    let fs = FakeFs::default();
    let clock = FakeClock::new(40_000_000.0);
    let spawner = FakeSpawner::new();
    let git = FakeGit::clean("abc");
    let bad_log = good_log("e1")
        .replace("PT333", "PT000")
        .replace("v42", "v99");
    fs.put("logs/experiment-e1-2026-12-24.log", &bad_log);
    fs.put("logs/experiment-e2-2026-12-24.log", &good_log("e2"));
    let mut drv = serial_driver(base_config(), &fs, &clock, &spawner, &git, vec!["e1".into(), "e2".into()]);
    drv.start_serial();
    spawner.complete("e1", Some(2), None);
    drv.step(40_001_000.0);
    let out = fs.stdout();
    assert!(out.contains("FAIL e1 引擎退出码 2（见 logs/run-serial-t8-e1.out 尾部）"));
    assert!(out.contains("FAIL e1 引擎横幅没有主包 v42"));
    assert!(out.contains("FAIL e1 引擎横幅没有 PT333"));
    // B5: shell order = done block FIRST, then FAIL notes; same in summary.
    let p_done = out.find("EXP=e1").unwrap();
    let p_note = out.find("FAIL e1 引擎退出码 2").unwrap();
    assert!(p_done < p_note, "{}", out);
    let summary = fs.get("logs/run-serial-t8-summary.txt");
    let s_done = summary.find("EXP=e1").unwrap();
    let s_note = summary.find("FAIL e1 引擎退出码 2").unwrap();
    assert!(s_done < s_note, "{}", summary);
    // e2 still runs and passes
    spawner.complete("e2", Some(0), None);
    drv.step(40_002_000.0);
    assert!(drv.is_finished());
    assert_eq!(drv.exit_code, Some(1));
    assert!(fs.has("logs/run-serial-t8-e1-done.txt"));
    assert!(fs.has("logs/run-serial-t8-e2-done.txt"));
    let summary = fs.get("logs/run-serial-t8-summary.txt");
    assert!(summary.rfind("SERIAL_DONE t8 rc=1").unwrap() > summary.find("FAIL e1 引擎退出码 2").unwrap());
}

#[test]
fn serial_driver_spawn_failure_continues_and_finalizes() {
    let fs = FakeFs::default();
    let clock = FakeClock::new(50_000_000.0);
    let spawner = FakeSpawner::new();
    let git = FakeGit::clean("abc");
    // fail e1 spawn; e2 spawns/finishes ok
    spawner.fail_next(SpawnError { message: "ENOENT".into(), spawn_level: true });
    fs.put("logs/experiment-e2-2026-12-24.log", &good_log("e2"));
    let mut drv = serial_driver(base_config(), &fs, &clock, &spawner, &git, vec!["e1".into(), "e2".into()]);
    drv.start_serial();
    // e1 failed spawn -> e2 launched immediately; note FAIL
    assert!(fs.stdout().contains("FAIL e1 spawn 失败: ENOENT"));
    assert_eq!(spawner.spawned().len(), 2);
    assert_eq!(spawner.spawned()[1].args, vec!["main.js", "start-experiment", "-e", "e2", "--force"]);
    spawner.complete("e2", Some(0), None);
    drv.step(50_001_000.0);
    assert!(drv.is_finished());
    assert_eq!(drv.exit_code, Some(1)); // rc stays 1 from e1 spawn failure
    assert!(fs.has("logs/run-serial-t8-e2-done.txt"));
    assert!(fs.get("logs/run-serial-t8-summary.txt").trim_end().ends_with("SERIAL_DONE t8 rc=1"));

    // single task spawn failure finalizes without hanging
    let fs2 = FakeFs::default();
    let clock2 = FakeClock::new(60_000_000.0);
    let spawner2 = FakeSpawner::new();
    spawner2.fail_next(SpawnError { message: "EACCES".into(), spawn_level: true });
    let mut drv2 = serial_driver(base_config(), &fs2, &clock2, &spawner2, &git, vec!["e1".into()]);
    drv2.start_serial();
    assert!(drv2.is_finished());
    assert_eq!(drv2.exit_code, Some(1));
    assert!(fs2.stdout().contains("FAIL e1 spawn 失败: EACCES"));
    assert!(fs2.get("logs/run-serial-t8-summary.txt").trim_end().ends_with("SERIAL_DONE t8 rc=1"));
}

#[test]
fn serial_driver_signal_exit_uses_shell_numeric_wait_code() {
    assert_eq!(signal_wait_status(Some("SIGTERM")), Some(143));
    assert_eq!(signal_wait_status(Some("SIGKILL")), Some(137));
    assert_eq!(signal_wait_status(Some("SIGINT")), Some(130));
    assert_eq!(signal_wait_status(Some("signal:SIGTERM")), Some(143));
    assert_eq!(signal_wait_status(Some("signal:15")), Some(143));
    assert_eq!(signal_wait_status(None), None);
    assert_eq!(signal_wait_status(Some("bogus")), None);

    let fs = FakeFs::default();
    let clock = FakeClock::new(70_000_000.0);
    let spawner = FakeSpawner::new();
    let git = FakeGit::clean("abc");
    fs.put("logs/experiment-e1-2026-12-24.log", &good_log("e1"));
    let mut drv = serial_driver(base_config(), &fs, &clock, &spawner, &git, vec!["e1".into()]);
    drv.start_serial();
    spawner.complete("e1", None, Some("SIGTERM"));
    drv.step(70_001_000.0);
    assert!(drv.is_finished());
    assert_eq!(drv.exit_code, Some(1));
    let done = fs.get("logs/run-serial-t8-e1-done.txt");
    assert!(done.contains("RC=143\n"), "{}", done);
    assert!(fs.stdout().contains("FAIL e1 引擎退出码 143（见 logs/run-serial-t8-e1.out 尾部）"));
}

#[test]
fn serial_driver_engine_fallback_js_on_spawn_failure() {
    let fs = FakeFs::default();
    let clock = FakeClock::new(80_000_000.0);
    let spawner = FakeSpawner::new();
    let git = FakeGit::clean("abc");
    spawner.fail_next(SpawnError { message: "ENOENT".into(), spawn_level: true });
    fs.put("logs/experiment-e1-2026-12-24.log", &good_log("e1"));
    let mut cfg = base_config();
    cfg.engine = EngineKind::Rust;
    cfg.engine_fallback = EngineFallback::Js;
    let mut drv = serial_driver(cfg, &fs, &clock, &spawner, &git, vec!["e1".into()]);
    drv.start_serial();
    let spawned = spawner.spawned();
    assert_eq!(spawned.len(), 2);
    assert_eq!(spawned[0].program, "rust/target/release/richer-cli");
    assert_eq!(spawned[0].args, vec!["backtest", "-e", "e1", "--force"]);
    assert_eq!(spawned[1].program, "node");
    assert_eq!(spawned[1].args, vec!["main.js", "start-experiment", "-e", "e1", "--force"]);
    let out = fs.stdout();
    let p_start = out.find("━━ e1 开始").unwrap();
    let p_fallback = out.find("▷ e1 ENGINE=rust spawn 级故障，按 ENGINE_FALLBACK=js 回退: ENOENT").unwrap();
    assert!(p_start < p_fallback, "{}", out);
    spawner.complete("e1", Some(0), None);
    drv.step(80_001_000.0);
    assert!(drv.is_finished());
    assert_eq!(drv.exit_code, Some(0));
    assert!(fs.has("logs/run-serial-t8-e1-done.txt"));
}

#[test]
fn sleeper_trait_records_and_noop() {
    let rec = richer_cli::runner::traits::RecordingSleeper::new();
    rec.sleep_ms(1000);
    rec.sleep_ms(2000);
    assert_eq!(rec.recorded(), vec![1000, 2000]);
    let noop: &dyn Sleeper = &richer_cli::runner::traits::NoopSleeper;
    noop.sleep_ms(5);
    let _: &dyn Signal = &richer_cli::runner::traits::NoopSignal;
}
