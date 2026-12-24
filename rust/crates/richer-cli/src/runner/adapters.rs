//! Production adapters for the injected R3/R4 runner traits. All wall-clock,
//! filesystem and process access for the runner lives here (logic stays in
//! `gate`/`driver`/`serial`/`result` and is tested with fakes).

use std::collections::BTreeMap;
use std::fs::OpenOptions;
use std::io::Write;
use std::process::{Command, Stdio};

use crate::runner::traits::{
    ChildExit, ChildHandle, DirEntry, ExperimentQuery, ExperimentRow, GitOps, KillSignal,
    ProcessSpawner, ProbeOutput, RunnerClock, RunnerFs, RunningBacktest, SpawnError, SpawnSpec,
    VersionProbe,
};


fn file_mtime_ms(entry: &std::fs::DirEntry) -> f64 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let Ok(meta) = entry.metadata() {
            let secs = meta.mtime() as f64;
            let nsecs = meta.mtime_nsec() as f64;
            return secs * 1000.0 + nsecs / 1_000_000.0;
        }
        0.0
    }
    #[cfg(not(unix))]
    {
        let _ = entry;
        0.0
    }
}

pub struct StdRunnerFs;

impl RunnerFs for StdRunnerFs {
    fn write_file(&self, path: &str, content: &str) -> Result<(), String> {
        std::fs::write(path, content).map_err(|e| e.to_string())
    }

    fn append_file(&self, path: &str, content: &str) -> Result<(), String> {
        let mut f = OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|e| e.to_string())?;
        f.write_all(content.as_bytes()).map_err(|e| e.to_string())
    }

    fn read_file(&self, path: &str) -> Result<String, String> {
        std::fs::read_to_string(path).map_err(|e| e.to_string())
    }

    fn read_dir(&self, dir: &str) -> Result<Vec<DirEntry>, String> {
        let mut out = Vec::new();
        let iter = std::fs::read_dir(dir).map_err(|e| e.to_string())?;
        for entry in iter {
            let entry = entry.map_err(|e| e.to_string())?;
            let name = entry.file_name().to_string_lossy().to_string();
            let mtime_ms = file_mtime_ms(&entry);
            out.push(DirEntry { name, mtime_ms });
        }
        Ok(out)
    }

    fn mkdir_p(&self, dir: &str) -> Result<(), String> {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())
    }

    fn print_stdout(&self, text: &str) {
        print!("{}", text);
    }

    fn print_stderr(&self, text: &str) {
        eprint!("{}", text);
    }
}

pub struct StdRunnerClock;

impl RunnerClock for StdRunnerClock {
    fn now_ms(&self) -> f64 {
        richer_core::Clock::now_ms(&richer_core::SystemClock)
    }
}

pub struct StdProcessSpawner;

struct StdChild {
    child: std::process::Child,
}

fn status_to_exit(status: std::process::ExitStatus) -> ChildExit {
    let code = status.code();
    #[cfg(unix)]
    let signal = {
        use std::os::unix::process::ExitStatusExt;
        status.signal().map(|s| match s {
            15 => "SIGTERM".to_string(),
            9 => "SIGKILL".to_string(),
            2 => "SIGINT".to_string(),
            other => format!("signal:{other}"),
        })
    };
    #[cfg(not(unix))]
    let signal = None;
    ChildExit { code, signal }
}

impl ProcessSpawner for StdProcessSpawner {
    fn spawn(&self, spec: &SpawnSpec) -> Result<Box<dyn ChildHandle>, SpawnError> {
        let out = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&spec.out_path)
            .map_err(|e| SpawnError {
                message: e.to_string(),
                spawn_level: true,
            })?;
        let err = out.try_clone().map_err(|e| SpawnError {
            message: e.to_string(),
            spawn_level: true,
        })?;
        let mut cmd = Command::new(&spec.program);
        cmd.args(&spec.args)
            .current_dir(&spec.cwd)
            .env_clear()
            .envs(&spec.env)
            .stdin(Stdio::null())
            .stdout(Stdio::from(out))
            .stderr(Stdio::from(err));
        let child = cmd.spawn().map_err(|e| {
            let spawn_level = matches!(
                e.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied
            );
            SpawnError {
                message: e.to_string(),
                spawn_level,
            }
        })?;
        Ok(Box::new(StdChild { child }))
    }
}

impl ChildHandle for StdChild {
    fn try_wait(&mut self) -> Result<Option<ChildExit>, String> {
        match self.child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => Ok(Some(status_to_exit(status))),
            None => Ok(None),
        }
    }

    fn kill(&mut self, signal: KillSignal) -> Result<(), String> {
        if matches!(signal, KillSignal::SigKill) {
            return self.child.kill().map_err(|e| e.to_string());
        }
        #[cfg(unix)]
        {
            let flag = if matches!(signal, KillSignal::SigTerm) {
                "-TERM"
            } else {
                "-INT"
            };
            let pid = self.child.id().to_string();
            let status = Command::new("kill")
                .args([flag, &pid])
                .status()
                .map_err(|e| e.to_string())?;
            if status.success() {
                Ok(())
            } else {
                Err(format!("kill {flag} {} 失败", pid))
            }
        }
        #[cfg(not(unix))]
        {
            self.child.kill().map_err(|e| e.to_string())
        }
    }
}

pub struct StdGitOps {
    pub work_tree: String,
}

impl StdGitOps {
    pub fn new(work_tree: impl Into<String>) -> Self {
        StdGitOps {
            work_tree: work_tree.into(),
        }
    }

    fn run(&self, args: &[&str]) -> Result<(bool, String, String), String> {
        let out = Command::new("git")
            .args(args)
            .current_dir(&self.work_tree)
            .output()
            .map_err(|e| e.to_string())?;
        Ok((
            out.status.success(),
            String::from_utf8_lossy(&out.stdout).to_string(),
            String::from_utf8_lossy(&out.stderr).to_string(),
        ))
    }
}

impl GitOps for StdGitOps {
    fn status_short(&self) -> Result<String, String> {
        let (ok, stdout, stderr) = self.run(&["status", "--short"])?;
        if !ok {
            return Err(stderr.trim().to_string());
        }
        Ok(stdout)
    }

    fn rev_parse_short_head(&self) -> Result<String, String> {
        let (ok, stdout, stderr) = self.run(&["rev-parse", "--short", "HEAD"])?;
        if !ok {
            return Err(stderr.trim().to_string());
        }
        Ok(stdout.trim().to_string())
    }

    fn is_ancestor(&self, ancestor: &str) -> Result<bool, String> {
        let (ok, _, stderr) = self.run(&["merge-base", "--is-ancestor", ancestor, "HEAD"])?;
        if ok {
            Ok(true)
        } else if stderr.trim().is_empty() {
            Ok(false)
        } else {
            // merge-base returns non-zero for non-ancestor and for missing
            // commits; both fail the gate identically.
            Ok(false)
        }
    }
}

/// Production tree version probe mirroring `run-backtests-parallel.cjs`
/// gate ② (`node -e` snippet). The JS runner itself remains the orchestrator
/// until integration wiring; this adapter exists for library completeness.
pub struct NodeVersionProbe {
    pub work_tree: String,
    pub node_bin: String,
}

const VERSION_SNIPPET: &str = r#"
const R=require('./src/market-analysis/point-type-router.js');
const FP=require('./src/market-analysis/factor-pre-buy-check.js');
const S=require('./src/market-analysis/sell-point-type-router.js');
console.log('VERSION_CHECK HEAD='+process.argv[1]+' PT='+R.POINT_TYPE_VERSION+' FP='+FP.FACTOR_PREBUY_VERSION+' SPT='+S.SELL_POINT_TYPE_VERSION
  +' active='+R.POINT_TYPES.filter(t=>t.active!==false).map(t=>t.id).join(','));
const mm=R.POINT_TYPES.find(t=>t.id==='market_maker_regular_pit');
const ok=R.POINT_TYPE_VERSION===process.argv[2]&&!!mm&&mm.active===true&&!!R.POINT_TYPES.find(t=>t.id==='market_maker_rhythm_pit')&&FP.FACTOR_PREBUY_VERSION===process.argv[3];
console.log('  普通做市币因子门激活臂='+JSON.stringify(mm.policy.factorCheckArmActivate));
process.exit(ok?0:3);
"#;

const VERSION_SNIPPET_SERIAL: &str = r#"
const R=require('./src/market-analysis/point-type-router.js');
const FP=require('./src/market-analysis/factor-pre-buy-check.js');
const S=require('./src/market-analysis/sell-point-type-router.js');
console.log('VERSION_CHECK HEAD='+process.argv[1]+' PT='+R.POINT_TYPE_VERSION+' FP='+FP.FACTOR_PREBUY_VERSION+' SPT='+S.SELL_POINT_TYPE_VERSION
  +' active='+R.POINT_TYPES.filter(t=>t.active!==false).map(t=>t.id).join(','));
const mm=R.POINT_TYPES.find(t=>t.id==='market_maker_regular_pit');
const ok=R.POINT_TYPE_VERSION===process.argv[2]&&!!mm&&mm.active===true&&R.POINT_TYPES.find(t=>t.id==='market_maker_rhythm_pit').active===false&&FP.FACTOR_PREBUY_VERSION===process.argv[3];
console.log('  普通做市币因子门激活臂='+JSON.stringify(mm.policy.factorCheckArmActivate));
process.exit(ok?0:3);
"#;

impl NodeVersionProbe {
    fn run_snippet(&self, snippet: &str, expect_pt: &str, expect_fp: &str) -> Result<ProbeOutput, String> {
        let head = Command::new("git")
            .args(["rev-parse", "--short", "HEAD"])
            .current_dir(&self.work_tree)
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default();
        let out = Command::new(&self.node_bin)
            .args(["-e", snippet, &head, expect_pt, expect_fp])
            .current_dir(&self.work_tree)
            .output()
            .map_err(|e| e.to_string())?;
        Ok(ProbeOutput {
            exit_code: out.status.code().unwrap_or(1),
            stdout: String::from_utf8_lossy(&out.stdout).to_string(),
            stderr: String::from_utf8_lossy(&out.stderr).to_string(),
        })
    }
}

impl VersionProbe for NodeVersionProbe {
    fn probe(&self, expect_pt: &str, expect_fp: &str) -> Result<ProbeOutput, String> {
        self.run_snippet(VERSION_SNIPPET, expect_pt, expect_fp)
    }

    fn probe_serial(&self, expect_pt: &str, expect_fp: &str) -> Result<ProbeOutput, String> {
        self.run_snippet(VERSION_SNIPPET_SERIAL, expect_pt, expect_fp)
    }
}

/// Production DB query adapter is not wired in this batch (richer-supabase
/// HTTP transport / service key land in integration); every call fails loudly.
pub struct UnavailableExperimentQuery;

impl ExperimentQuery for UnavailableExperimentQuery {
    fn running_backtests(&self) -> Result<Vec<RunningBacktest>, String> {
        Err("BACKTEST_DB_UNAVAILABLE: 生产 DB 适配未接入（richer-supabase HTTP 传输待 integration）".to_string())
    }

    fn load_experiments(&self, _ids: &[String]) -> Result<Vec<ExperimentRow>, String> {
        Err("BACKTEST_DB_UNAVAILABLE: 生产 DB 适配未接入".to_string())
    }
}

/// Helper for adapters that need a fresh child env map (used by future
/// production runner entrypoint).
pub fn current_env_map() -> BTreeMap<String, String> {
    std::env::vars().collect()
}
