//! Experiment instance lock (`src/trading-engine/core/experiment-instance-lock.js`,
//! abstract-engine-mechanisms.md §2.4 / §9.6).
//!
//! Pure acquire/release state machine over injected `FileSystem` + `ProcessProbe`
//! (no real fs / process / clock / env access in this module). Up to 3 rounds:
//! `wx` exclusive create → on EEXIST inspect holder (pid alive + cmdline contains
//! experiment id) → stale/corrupt/unrelated-pid self-heal unlink → retry.

use crate::traits::{FileSystem, FsWriteError, ProcessProbe};
use serde_json::{Map, Value};

pub const LOCK_TAG: &str = "richer-js-exp";

/// `lockFilePath(experimentId)`.
pub fn lock_file_path(tmpdir: &str, experiment_id: &str) -> String {
    let base = tmpdir.trim_end_matches('/');
    format!("{}/{}-{}.lock", base, LOCK_TAG, experiment_id)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LockDeniedReason {
    Held,
    UnknownAlive,
}

impl LockDeniedReason {
    pub fn as_str(&self) -> &'static str {
        match self {
            LockDeniedReason::Held => "held",
            LockDeniedReason::UnknownAlive => "unknown-alive",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum AcquireLockResult {
    Ok {
        lock_path: String,
    },
    Denied {
        reason: LockDeniedReason,
        holder_pid: i64,
        holder_cmd: Option<String>,
        lock_path: String,
    },
}

impl AcquireLockResult {
    pub fn is_ok(&self) -> bool {
        matches!(self, AcquireLockResult::Ok { .. })
    }
    pub fn reason(&self) -> Option<&str> {
        match self {
            AcquireLockResult::Ok { .. } => None,
            AcquireLockResult::Denied { reason, .. } => Some(reason.as_str()),
        }
    }
    pub fn holder_pid(&self) -> Option<i64> {
        match self {
            AcquireLockResult::Ok { .. } => None,
            AcquireLockResult::Denied { holder_pid, .. } => Some(*holder_pid),
        }
    }
    pub fn lock_path(&self) -> &str {
        match self {
            AcquireLockResult::Ok { lock_path } => lock_path,
            AcquireLockResult::Denied { lock_path, .. } => lock_path,
        }
    }
}

/// Build payload JSON `{"pid":..,"cmd":..,"acquiredAt":..}` with exact key order.
pub fn lock_payload_json(pid: i64, cmd: &str, acquired_at: &str) -> String {
    let mut m = Map::new();
    m.insert("pid".to_string(), Value::from(pid));
    m.insert("cmd".to_string(), Value::String(cmd.to_string()));
    m.insert(
        "acquiredAt".to_string(),
        Value::String(acquired_at.to_string()),
    );
    serde_json::to_string(&Value::Object(m)).unwrap_or_else(|_| "{}".to_string())
}

fn parse_holder(raw: &str) -> Option<i64> {
    let v: Value = serde_json::from_str(raw).ok()?;
    let obj = v.as_object()?;
    let pid_v = obj.get("pid")?;
    // Number.isInteger(holder.pid) && holder.pid > 0
    let pid = match pid_v {
        Value::Number(n) => {
            let f = n.as_f64()?;
            if f.fract() != 0.0 || !f.is_finite() {
                return None;
            }
            f as i64
        }
        _ => return None,
    };
    if pid <= 0 {
        return None;
    }
    Some(pid)
}

/// `acquireExperimentLock(experimentId)`.
pub fn acquire_experiment_lock(
    experiment_id: &str,
    tmpdir: &str,
    pid: i64,
    cmd: &str,
    acquired_at: &str,
    fs: &mut dyn FileSystem,
    probe: &dyn ProcessProbe,
) -> Result<AcquireLockResult, String> {
    if experiment_id.is_empty() {
        return Err(format!(
            "acquireExperimentLock: experimentId 无效: {}",
            experiment_id
        ));
    }
    let lock_path = lock_file_path(tmpdir, experiment_id);
    let payload = lock_payload_json(pid, cmd, acquired_at);

    for _attempt in 0..3 {
        match fs.write_exclusive(&lock_path, &payload) {
            Ok(()) => {
                return Ok(AcquireLockResult::Ok { lock_path });
            }
            Err(FsWriteError::AlreadyExists) => {}
            Err(FsWriteError::NotFound) => {
                return Err("ENOENT: lock write failed".to_string());
            }
            Err(FsWriteError::Other(msg)) => return Err(msg),
        }

        let holder = fs
            .read_to_string(&lock_path)
            .ok()
            .and_then(|s| parse_holder(&s));
        let holder_pid = match holder {
            Some(p) => p,
            None => {
                // Corrupt lock or missing file → clear and retry.
                let _ = fs.remove_file(&lock_path);
                continue;
            }
        };

        if !probe.is_pid_alive(holder_pid) {
            let _ = fs.remove_file(&lock_path);
            continue;
        }

        match probe.read_pid_cmdline(holder_pid) {
            None => {
                return Ok(AcquireLockResult::Denied {
                    reason: LockDeniedReason::UnknownAlive,
                    holder_pid,
                    holder_cmd: None,
                    lock_path,
                });
            }
            Some(holder_cmd) => {
                if holder_cmd.contains(experiment_id) {
                    return Ok(AcquireLockResult::Denied {
                        reason: LockDeniedReason::Held,
                        holder_pid,
                        holder_cmd: Some(holder_cmd),
                        lock_path,
                    });
                }
                // PID alive but cmdline unrelated = PID reuse → stale overwrite.
                let _ = fs.remove_file(&lock_path);
            }
        }
    }

    // 3 rounds did not converge → conservative fail-closed.
    Ok(AcquireLockResult::Denied {
        reason: LockDeniedReason::UnknownAlive,
        holder_pid: -1,
        holder_cmd: None,
        lock_path,
    })
}

/// `releaseExperimentLock(experimentId)` — idempotent (ENOENT ignored).
pub fn release_experiment_lock(
    experiment_id: &str,
    tmpdir: &str,
    fs: &mut dyn FileSystem,
) -> Result<(), String> {
    if experiment_id.is_empty() {
        return Ok(());
    }
    let lock_path = lock_file_path(tmpdir, experiment_id);
    match fs.remove_file(&lock_path) {
        Ok(()) | Err(FsWriteError::NotFound) => Ok(()),
        Err(FsWriteError::AlreadyExists) => Ok(()),
        Err(FsWriteError::Other(msg)) => Err(msg),
    }
}

/// `lockDeniedMessage(result)` — exact actionable Chinese guidance.
pub fn lock_denied_message(result: &AcquireLockResult) -> Option<String> {
    match result {
        AcquireLockResult::Ok { .. } => None,
        AcquireLockResult::Denied {
            reason: LockDeniedReason::Held,
            holder_pid,
            holder_cmd,
            lock_path,
        } => Some(
            [
                format!(
                    "实验已有活进程在跑（PID {}），拒绝启动——防双进程双跑（双记账/双卖/nonce 冲突）。",
                    holder_pid
                ),
                format!(
                    "持有者命令行: {}",
                    holder_cmd.clone().unwrap_or_default()
                ),
                "请先优雅停止旧进程（SIGTERM 等 flush 完成，勿 SIGKILL 防丢行）:".to_string(),
                format!("  kill {}", holder_pid),
                "确认退出后再启动。若确认无进程在跑而锁残留（机器重启等），删除锁文件:".to_string(),
                format!("  rm {}", lock_path),
            ]
            .join("\n"),
        ),
        AcquireLockResult::Denied {
            reason: LockDeniedReason::UnknownAlive,
            holder_pid,
            lock_path,
            ..
        } => Some(
            [
                format!(
                    "锁文件被 PID {} 占用且无法核验其命令行（fail-closed 拒启）。",
                    holder_pid
                ),
                format!("请手动核实该进程: ps -p {} -o command=", holder_pid),
                format!("与本实验无关时删除锁文件后重启: rm {}", lock_path),
            ]
            .join("\n"),
        ),
    }
}
