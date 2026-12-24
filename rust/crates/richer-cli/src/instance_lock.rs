//! Experiment-level single-instance lock (experiment-instance-lock.js).
//! OS cmdline interop: reads the holder pid's OS command line (`/proc/<pid>` or
//! `ps`), never the lock payload's diagnostic `cmd` field. Rust CLI argv keeps
//! the experiment id (`-e <id>`) so JS→Rust and Rust→JS lock checks agree.

use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LockWriteError {
    Exists,
    Other(String),
}

pub trait LockFs {
    fn temp_dir(&self) -> String;
    fn write_new(&self, path: &str, content: &str) -> Result<(), LockWriteError>;
    fn read(&self, path: &str) -> Result<String, String>;
    fn remove(&self, path: &str) -> Result<(), String>;
}

pub trait LockProcess {
    fn pid(&self) -> u32;
    fn argv(&self) -> Vec<String>;
    fn pid_alive(&self, pid: u32) -> bool;
    fn read_pid_cmdline(&self, pid: u32) -> Option<String>;
}

pub const LOCK_TAG: &str = "richer-js-exp";

pub fn lock_file_path(fs: &dyn LockFs, experiment_id: &str) -> String {
    let dir = fs.temp_dir();
    let trimmed = dir.trim_end_matches('/');
    if trimmed.is_empty() {
        format!("/{}-{}.lock", LOCK_TAG, experiment_id)
    } else {
        format!("{}/{}-{}.lock", trimmed, LOCK_TAG, experiment_id)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LockDeniedReason {
    Held,
    UnknownAlive,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LockDenied {
    pub reason: LockDeniedReason,
    pub holder_pid: i64,
    pub holder_cmd: Option<String>,
    pub lock_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AcquireResult {
    Ok { lock_path: String },
    Denied(LockDenied),
}

fn json_escape(s: &str) -> String {
    let quoted = serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string());
    quoted
}

fn parse_holder_pid(text: &str) -> Option<i64> {
    let v: Value = serde_json::from_str(text).ok()?;
    let pid = v.get("pid")?.as_i64()?;
    if pid > 0 {
        Some(pid)
    } else {
        None
    }
}

/// Acquire the per-experiment lock. Up to 3 attempts (stale cleanup + retry).
pub fn acquire_experiment_lock(
    experiment_id: &str,
    fs: &dyn LockFs,
    process: &dyn LockProcess,
    acquired_at_iso: &str,
) -> Result<AcquireResult, String> {
    if experiment_id.is_empty() {
        return Err(format!(
            "acquireExperimentLock: experimentId 无效: {}",
            experiment_id
        ));
    }
    let lock_path = lock_file_path(fs, experiment_id);
    let cmd = process.argv().join(" ");
    let payload = format!(
        "{{\"pid\":{},\"cmd\":{},\"acquiredAt\":{}}}",
        process.pid(),
        json_escape(&cmd),
        json_escape(acquired_at_iso)
    );
    for _attempt in 0..3 {
        match fs.write_new(&lock_path, &payload) {
            Ok(()) => {
                return Ok(AcquireResult::Ok {
                    lock_path,
                })
            }
            Err(LockWriteError::Exists) => {}
            Err(LockWriteError::Other(e)) => return Err(e),
        }
        let holder_text = fs.read(&lock_path).ok();
        let holder_pid = holder_text.as_deref().and_then(parse_holder_pid);
        let Some(holder_pid) = holder_pid else {
            let _ = fs.remove(&lock_path);
            continue;
        };
        let pid_u32 = if holder_pid > 0 && holder_pid <= (u32::MAX as i64) {
            holder_pid as u32
        } else {
            0
        };
        if !process.pid_alive(pid_u32) {
            let _ = fs.remove(&lock_path);
            continue;
        }
        let holder_cmd = process.read_pid_cmdline(pid_u32);
        let Some(holder_cmd) = holder_cmd else {
            return Ok(AcquireResult::Denied(LockDenied {
                reason: LockDeniedReason::UnknownAlive,
                holder_pid,
                holder_cmd: None,
                lock_path,
            }));
        };
        if holder_cmd.contains(experiment_id) {
            return Ok(AcquireResult::Denied(LockDenied {
                reason: LockDeniedReason::Held,
                holder_pid,
                holder_cmd: Some(holder_cmd),
                lock_path,
            }));
        }
        // pid alive but cmdline unrelated => pid reuse: stale lock can be removed.
        let _ = fs.remove(&lock_path);
    }
    Ok(AcquireResult::Denied(LockDenied {
        reason: LockDeniedReason::UnknownAlive,
        holder_pid: -1,
        holder_cmd: None,
        lock_path,
    }))
}

pub fn release_experiment_lock(fs: &dyn LockFs, experiment_id: &str) -> Result<(), String> {
    if experiment_id.is_empty() {
        return Ok(());
    }
    let path = lock_file_path(fs, experiment_id);
    fs.remove(&path)
}

/// Exact JS `lockDeniedMessage(result)` text.
pub fn lock_denied_message(denied: &LockDenied) -> String {
    match denied.reason {
        LockDeniedReason::Held => {
            let cmd = denied.holder_cmd.as_deref().unwrap_or("");
            [
                format!(
                    "实验已有活进程在跑（PID {}），拒绝启动——防双进程双跑（双记账/双卖/nonce 冲突）。",
                    denied.holder_pid
                ),
                format!("持有者命令行: {}", cmd),
                "请先优雅停止旧进程（SIGTERM 等 flush 完成，勿 SIGKILL 防丢行）:".to_string(),
                format!("  kill {}", denied.holder_pid),
                "确认退出后再启动。若确认无进程在跑而锁残留（机器重启等），删除锁文件:"
                    .to_string(),
                format!("  rm {}", denied.lock_path),
            ]
            .join("\n")
        }
        LockDeniedReason::UnknownAlive => [
            format!(
                "锁文件被 PID {} 占用且无法核验其命令行（fail-closed 拒启）。",
                denied.holder_pid
            ),
            format!("请手动核实该进程: ps -p {} -o command=", denied.holder_pid),
            format!(
                "与本实验无关时删除锁文件后重启: rm {}",
                denied.lock_path
            ),
        ]
        .join("\n"),
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Production adapters
// ─────────────────────────────────────────────────────────────────────────────

pub struct StdLockFs;

impl LockFs for StdLockFs {
    fn temp_dir(&self) -> String {
        std::env::temp_dir().to_string_lossy().to_string()
    }

    fn write_new(&self, path: &str, content: &str) -> Result<(), LockWriteError> {
        use std::io::Write;
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
        {
            Ok(mut f) => f
                .write_all(content.as_bytes())
                .map_err(|e| LockWriteError::Other(e.to_string())),
            Err(e) => {
                if e.kind() == std::io::ErrorKind::AlreadyExists {
                    Err(LockWriteError::Exists)
                } else {
                    Err(LockWriteError::Other(e.to_string()))
                }
            }
        }
    }

    fn read(&self, path: &str) -> Result<String, String> {
        std::fs::read_to_string(path).map_err(|e| e.to_string())
    }

    fn remove(&self, path: &str) -> Result<(), String> {
        match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

pub struct StdLockProcess;

impl LockProcess for StdLockProcess {
    fn pid(&self) -> u32 {
        std::process::id()
    }

    fn argv(&self) -> Vec<String> {
        std::env::args().collect()
    }

    fn pid_alive(&self, pid: u32) -> bool {
        if pid == 0 {
            return false;
        }
        let out = std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .output();
        match out {
            Ok(o) if o.status.success() => true,
            Ok(o) => {
                let stderr = String::from_utf8_lossy(&o.stderr).to_lowercase();
                stderr.contains("not permitted") || stderr.contains("operation not permitted")
            }
            Err(_) => false,
        }
    }

    fn read_pid_cmdline(&self, pid: u32) -> Option<String> {
        let proc_path = format!("/proc/{}/cmdline", pid);
        if std::path::Path::new(&proc_path).exists() {
            if let Ok(bytes) = std::fs::read(&proc_path) {
                let joined = String::from_utf8_lossy(&bytes).replace('\0', " ");
                let trimmed = joined.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
        }
        let out = std::process::Command::new("ps")
            .args(["-p", &pid.to_string(), "-o", "command="])
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if text.is_empty() {
            None
        } else {
            Some(text)
        }
    }
}
