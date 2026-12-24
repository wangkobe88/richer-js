//! Injectable runtime traits for the R3/R4 runner (zero DB / zero network /
//! deterministic clock in tests).

use std::collections::{BTreeMap, VecDeque};
use std::sync::Mutex;

#[derive(Debug, Clone, PartialEq)]
pub struct DirEntry {
    pub name: String,
    pub mtime_ms: f64,
}

pub trait RunnerFs: Send + Sync {
    fn write_file(&self, path: &str, content: &str) -> Result<(), String>;
    fn append_file(&self, path: &str, content: &str) -> Result<(), String>;
    fn read_file(&self, path: &str) -> Result<String, String>;
    fn read_dir(&self, dir: &str) -> Result<Vec<DirEntry>, String>;
    fn mkdir_p(&self, dir: &str) -> Result<(), String>;
    fn print_stdout(&self, text: &str);
    fn print_stderr(&self, text: &str);
}

pub trait RunnerClock: Send + Sync {
    fn now_ms(&self) -> f64;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KillSignal {
    SigTerm,
    SigKill,
    SigInt,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChildExit {
    pub code: Option<i32>,
    pub signal: Option<String>,
}

pub trait ChildHandle: Send {
    fn try_wait(&mut self) -> Result<Option<ChildExit>, String>;
    fn kill(&mut self, signal: KillSignal) -> Result<(), String>;
}

#[derive(Debug, Clone, PartialEq)]
pub struct SpawnSpec {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: String,
    pub env: BTreeMap<String, String>,
    pub out_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpawnError {
    pub message: String,
    /// True for spawn-level failures (`ENOENT`/`EACCES`/missing binary) where
    /// `ENGINE_FALLBACK=js` may retry with the JS engine.
    pub spawn_level: bool,
}

pub trait ProcessSpawner: Send + Sync {
    fn spawn(&self, spec: &SpawnSpec) -> Result<Box<dyn ChildHandle>, SpawnError>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProbeOutput {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

pub trait VersionProbe: Send + Sync {
    fn probe(&self, expect_pt: &str, expect_fp: &str) -> Result<ProbeOutput, String>;
    /// Serial gate probe (shell parity: additionally requires
    /// `market_maker_rhythm_pit.active === false`); default delegates.
    fn probe_serial(&self, expect_pt: &str, expect_fp: &str) -> Result<ProbeOutput, String> {
        self.probe(expect_pt, expect_fp)
    }
}

pub trait GitOps: Send + Sync {
    fn status_short(&self) -> Result<String, String>;
    fn rev_parse_short_head(&self) -> Result<String, String>;
    fn is_ancestor(&self, ancestor: &str) -> Result<bool, String>;
}

#[derive(Debug, Clone, PartialEq)]
pub struct RunningBacktest {
    pub id: String,
    pub experiment_name: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ExperimentRow {
    pub id: String,
    pub experiment_name: Option<String>,
    pub config: crate::runner::json_compat::JsonValue,
    pub trading_mode: Option<String>,
}

pub trait ExperimentQuery: Send + Sync {
    fn running_backtests(&self) -> Result<Vec<RunningBacktest>, String>;
    fn load_experiments(&self, ids: &[String]) -> Result<Vec<ExperimentRow>, String>;
}


// ─────────────────────────────────────────────────────────────────────────────
// Spec-named aliases + injected Sleeper / Signal traits (M2-T8 / R4)
// ─────────────────────────────────────────────────────────────────────────────

/// Process orchestration trait (spec R4 name; injected fake in tests).
pub use ProcessSpawner as Process;
/// Filesystem trait (spec R4 name).
pub use RunnerFs as Fs;
/// Clock trait (spec R4 name).
pub use RunnerClock as Clock;

/// Sleep abstraction injected into runner/drivers (never call `thread::sleep`
/// in logic; production uses [`StdSleeper`]).
pub trait Sleeper: Send + Sync {
    fn sleep_ms(&self, ms: u64);
}

#[derive(Debug, Default, Clone, Copy)]
pub struct NoopSleeper;

impl Sleeper for NoopSleeper {
    fn sleep_ms(&self, _ms: u64) {}
}

#[derive(Default)]
pub struct RecordingSleeper {
    sleeps: Mutex<Vec<u64>>,
}

impl RecordingSleeper {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn recorded(&self) -> Vec<u64> {
        self.sleeps.lock().map(|g| g.clone()).unwrap_or_default()
    }
}

impl Sleeper for RecordingSleeper {
    fn sleep_ms(&self, ms: u64) {
        if let Ok(mut g) = self.sleeps.lock() {
            g.push(ms);
        }
    }
}

#[derive(Debug, Default, Clone, Copy)]
pub struct StdSleeper;

impl Sleeper for StdSleeper {
    fn sleep_ms(&self, ms: u64) {
        std::thread::sleep(core::time::Duration::from_millis(ms));
    }
}

/// Signal delivery abstraction injected into the parallel runner driver.
/// Tests queue scripted signals; production single-task backtest entry does
/// not register graceful shutdown (spec §5.4.3 #11), so [`NoopSignal`] is the
/// correct production default for that entry.
pub trait Signal: Send + Sync {
    /// Non-blocking poll for the next delivered signal name (`SIGINT`/`SIGTERM`).
    fn try_recv(&self) -> Option<String>;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct NoopSignal;

impl Signal for NoopSignal {
    fn try_recv(&self) -> Option<String> {
        None
    }
}

#[derive(Default)]
pub struct ScriptedSignal {
    queue: Mutex<VecDeque<String>>,
}

impl ScriptedSignal {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn push(&self, signal: &str) {
        if let Ok(mut q) = self.queue.lock() {
            q.push_back(signal.to_string());
        }
    }
}

impl Signal for ScriptedSignal {
    fn try_recv(&self) -> Option<String> {
        self.queue.lock().ok().and_then(|mut q| q.pop_front())
    }
}
