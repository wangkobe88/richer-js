//! M5 instance lock + TxSeenSignal (deterministic, zero real fs/process/time).

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll, Waker};

use richer_engine::lock::*;
use richer_engine::traits::{FileSystem, FsWriteError, ProcessProbe};
use richer_engine::tx_seen::{ManualTimeoutDriver, TimeoutDriver, TxSeenSignal};

// ───────────────────────────── lock fakes ─────────────────────────────

#[derive(Default)]
struct FakeFs {
    files: HashMap<String, String>,
    /// when set, write_exclusive reports this error instead of creating
    force_write: Option<FsWriteError>,
    force_remove_error: bool,
    write_calls: usize,
    remove_calls: usize,
}

impl FileSystem for FakeFs {
    fn read_to_string(&self, path: &str) -> Result<String, String> {
        self.files
            .get(path)
            .cloned()
            .ok_or_else(|| "ENOENT".to_string())
    }
    fn write_exclusive(&mut self, path: &str, contents: &str) -> Result<(), FsWriteError> {
        self.write_calls += 1;
        if let Some(e) = &self.force_write {
            return Err(e.clone());
        }
        if self.files.contains_key(path) {
            return Err(FsWriteError::AlreadyExists);
        }
        self.files.insert(path.to_string(), contents.to_string());
        Ok(())
    }
    fn remove_file(&mut self, path: &str) -> Result<(), FsWriteError> {
        self.remove_calls += 1;
        if self.force_remove_error {
            return Err(FsWriteError::Other("EPERM".into()));
        }
        if self.files.remove(path).is_some() {
            Ok(())
        } else {
            Err(FsWriteError::NotFound)
        }
    }
    fn read_to_string_optional(&self, path: &str) -> Result<Option<String>, String> {
        Ok(self.files.get(path).cloned())
    }
}

#[derive(Default)]
struct FakeProbe {
    alive: HashMap<i64, bool>,
    cmdlines: HashMap<i64, Option<String>>,
}

impl ProcessProbe for FakeProbe {
    fn is_pid_alive(&self, pid: i64) -> bool {
        self.alive.get(&pid).copied().unwrap_or(false)
    }
    fn read_pid_cmdline(&self, pid: i64) -> Option<String> {
        self.cmdlines.get(&pid).cloned().flatten()
    }
}

#[test]
fn lock_acquire_release_and_payload_shape() {
    let dir = "/tmp/richer-test";
    assert_eq!(lock_file_path(dir, "exp-1"), "/tmp/richer-test/richer-js-exp-exp-1.lock");
    assert_eq!(lock_file_path("/tmp/richer-test/", "exp-1"), "/tmp/richer-test/richer-js-exp-exp-1.lock");
    let payload = lock_payload_json(1234, "node main.js start-experiment -e exp-1", "2026-12-24T00:00:00.000Z");
    assert_eq!(
        payload,
        "{\"pid\":1234,\"cmd\":\"node main.js start-experiment -e exp-1\",\"acquiredAt\":\"2026-12-24T00:00:00.000Z\"}"
    );

    let mut fs = FakeFs::default();
    let probe = FakeProbe::default();
    let res = acquire_experiment_lock("exp-1", dir, 111, "cmd exp-1", "2026-12-24T00:00:00.000Z", &mut fs, &probe)
        .unwrap();
    assert!(res.is_ok());
    assert_eq!(res.lock_path(), "/tmp/richer-test/richer-js-exp-exp-1.lock");
    assert!(fs.files.contains_key(res.lock_path()));
    assert_eq!(lock_denied_message(&res), None);

    // second acquirer sees live holder whose cmdline contains experiment id → held
    let mut probe2 = FakeProbe::default();
    probe2.alive.insert(111, true);
    probe2.cmdlines.insert(111, Some("node main.js start-experiment -e exp-1".into()));
    let denied = acquire_experiment_lock("exp-1", dir, 222, "cmd2 exp-1", "t", &mut fs, &probe2).unwrap();
    assert!(!denied.is_ok());
    assert_eq!(denied.reason(), Some("held"));
    assert_eq!(denied.holder_pid(), Some(111));
    let msg = lock_denied_message(&denied).unwrap();
    assert_eq!(
        msg,
        "实验已有活进程在跑（PID 111），拒绝启动——防双进程双跑（双记账/双卖/nonce 冲突）。\n持有者命令行: node main.js start-experiment -e exp-1\n请先优雅停止旧进程（SIGTERM 等 flush 完成，勿 SIGKILL 防丢行）:\n  kill 111\n确认退出后再启动。若确认无进程在跑而锁残留（机器重启等），删除锁文件:\n  rm /tmp/richer-test/richer-js-exp-exp-1.lock"
    );

    // release idempotent
    release_experiment_lock("exp-1", dir, &mut fs).unwrap();
    assert!(fs.files.is_empty());
    release_experiment_lock("exp-1", dir, &mut fs).unwrap();
    release_experiment_lock("", dir, &mut fs).unwrap();
    assert_eq!(
        acquire_experiment_lock("", dir, 1, "c", "t", &mut fs, &probe).unwrap_err(),
        "acquireExperimentLock: experimentId 无效: "
    );
}

#[test]
fn lock_stale_corrupt_pid_reuse_and_unknown_alive() {
    let dir = "/tmp/t";
    // live pid + unreadable cmdline → unknown-alive fail-closed
    let mut fs = FakeFs::default();
    let mut probe = FakeProbe::default();
    probe.alive.insert(500, true);
    probe.cmdlines.insert(500, None);
    fs.files.insert(
        lock_file_path(dir, "e1"),
        "{\"pid\":500,\"cmd\":\"x\",\"acquiredAt\":\"t\"}".into(),
    );
    let res = acquire_experiment_lock("e1", dir, 600, "cmd", "t", &mut fs, &probe).unwrap();
    assert_eq!(res.reason(), Some("unknown-alive"));
    assert_eq!(res.holder_pid(), Some(500));
    let msg = lock_denied_message(&res).unwrap();
    assert_eq!(
        msg,
        "锁文件被 PID 500 占用且无法核验其命令行（fail-closed 拒启）。\n请手动核实该进程: ps -p 500 -o command=\n与本实验无关时删除锁文件后重启: rm /tmp/t/richer-js-exp-e1.lock"
    );

    // dead pid → stale self-heal, acquire succeeds
    let mut fs = FakeFs::default();
    let probe = FakeProbe::default();
    fs.files.insert(lock_file_path(dir, "e2"), "{\"pid\":77,\"cmd\":\"x\",\"acquiredAt\":\"t\"}".into());
    let res = acquire_experiment_lock("e2", dir, 88, "cmd", "t", &mut fs, &probe).unwrap();
    assert!(res.is_ok());
    let stored = fs.files.get(res.lock_path()).unwrap();
    assert!(stored.contains("\"pid\":88"));

    // pid alive but cmdline unrelated (pid reuse) → stale overwrite
    let mut fs = FakeFs::default();
    let mut probe = FakeProbe::default();
    probe.alive.insert(77, true);
    probe.cmdlines.insert(77, Some("some other process".into()));
    fs.files.insert(lock_file_path(dir, "e3"), "{\"pid\":77,\"cmd\":\"x\",\"acquiredAt\":\"t\"}".into());
    let res = acquire_experiment_lock("e3", dir, 88, "cmd", "t", &mut fs, &probe).unwrap();
    assert!(res.is_ok());
    assert_eq!(fs.remove_calls, 1);
    assert!(fs.files.get(res.lock_path()).unwrap().contains("\"pid\":88"));

    // corrupt lock / non-integer pid / pid <= 0 → stale unlink retry
    for bad in ["not-json", "{\"pid\":\"12\"}", "{\"pid\":0}", "{\"pid\":1.5}", "{}"] {
        let mut fs = FakeFs::default();
        let probe = FakeProbe::default();
        fs.files.insert(lock_file_path(dir, "e4"), bad.into());
        let res = acquire_experiment_lock("e4", dir, 99, "cmd", "t", &mut fs, &probe).unwrap();
        assert!(res.is_ok(), "bad payload {bad}");
        assert_eq!(fs.remove_calls, 1, "bad payload {bad}");
    }

    // 3 rounds without convergence → unknown-alive holder_pid -1
    let mut fs = FakeFs::default();
    let probe = FakeProbe::default();
    fs.force_write = Some(FsWriteError::AlreadyExists);
    fs.force_remove_error = true;
    fs.files.insert(lock_file_path(dir, "e5"), "corrupt".into());
    let res = acquire_experiment_lock("e5", dir, 1, "cmd", "t", &mut fs, &probe).unwrap();
    assert_eq!(res.reason(), Some("unknown-alive"));
    assert_eq!(res.holder_pid(), Some(-1));
    assert_eq!(fs.write_calls, 3);

    // non-EEXIST write error propagates
    let mut fs = FakeFs::default();
    fs.force_write = Some(FsWriteError::Other("EACCES".into()));
    assert_eq!(
        acquire_experiment_lock("e6", dir, 1, "cmd", "t", &mut fs, &probe).unwrap_err(),
        "EACCES"
    );
}

// ───────────────────────────── TxSeenSignal ─────────────────────────────

fn poll_once<F: Future>(fut: Pin<&mut F>) -> Poll<F::Output> {
    let waker = Waker::noop();
    let mut cx = Context::from_waker(waker);
    fut.poll(&mut cx)
}

#[test]
fn tx_seen_notify_wakes_waiters_and_is_case_insensitive() {
    let signal = TxSeenSignal::new();
    let driver = Arc::new(ManualTimeoutDriver::new());
    let mut w1 = Box::pin(signal.wait_for("0xAbC", 5000.0, driver.clone()));
    let mut w2 = Box::pin(signal.wait_for("0xabc", 5000.0, driver.clone()));
    assert_eq!(signal.pending_count(), 2);
    assert_eq!(driver.pending_timers(), 2);
    // pending before notify
    assert!(matches!(poll_once(w1.as_mut()), Poll::Pending));

    let woken = signal.notify("0XABC");
    assert_eq!(woken, 2);
    assert_eq!(signal.notify_count(), 1);
    assert_eq!(signal.wake_count(), 2);
    assert_eq!(signal.pending_count(), 0);
    // timers cleared on notify
    assert_eq!(driver.pending_timers(), 0);
    assert_eq!(driver.cleared().len(), 2);
    assert!(matches!(poll_once(w1.as_mut()), Poll::Ready(true)));
    assert!(matches!(poll_once(w2.as_mut()), Poll::Ready(true)));

    // empty hash no-op; no-waiter notify still counts notify
    assert_eq!(signal.notify(""), 0);
    assert_eq!(signal.notify_count(), 1);
    assert_eq!(signal.notify("0xunknown"), 0);
    assert_eq!(signal.notify_count(), 2);
    assert_eq!(signal.wake_count(), 2);
}

#[test]
fn tx_seen_timeout_resolves_false_and_self_cleans() {
    let signal = TxSeenSignal::new();
    let driver = Arc::new(ManualTimeoutDriver::new());
    let mut w = Box::pin(signal.wait_for("0xT", 1000.0, driver.clone()));
    assert!(matches!(poll_once(w.as_mut()), Poll::Pending));
    assert_eq!(signal.pending_count(), 1);

    // not due yet
    assert!(driver.fire_due(999.0).is_empty());
    assert_eq!(signal.pending_count(), 1);
    let fired = driver.fire_due(1000.0);
    assert_eq!(fired.len(), 1);
    assert_eq!(signal.pending_count(), 0);
    assert!(matches!(poll_once(w.as_mut()), Poll::Ready(false)));
    // late notify finds no waiter
    assert_eq!(signal.notify("0xt"), 0);
    assert_eq!(signal.wake_count(), 0);
    assert_eq!(signal.notify_count(), 1);

    // manual expire resolves false and removes
    let mut w2 = Box::pin(signal.wait_for("0xZ", 5000.0, driver.clone()));
    assert_eq!(signal.pending_count(), 1);
    w2.as_mut().expire();
    assert_eq!(signal.pending_count(), 0);
    assert!(matches!(poll_once(w2.as_mut()), Poll::Ready(false)));
}

#[test]
fn manual_timeout_driver_registration_order_and_cancel() {
    let driver = Arc::new(ManualTimeoutDriver::new());
    let log = Arc::new(std::sync::Mutex::new(Vec::new()));
    let l1 = log.clone();
    let h1 = driver.set_timeout(100.0, Box::new(move || l1.lock().unwrap().push(1)));
    let l2 = log.clone();
    let _h2 = driver.set_timeout(200.0, Box::new(move || l2.lock().unwrap().push(2)));
    let l3 = log.clone();
    let h3 = driver.set_timeout(100.0, Box::new(move || l3.lock().unwrap().push(3)));
    driver.clear_timeout(h1);
    assert_eq!(driver.cleared(), vec![h1]);
    let fired = driver.fire_due(150.0);
    assert_eq!(fired, vec![h3]);
    assert_eq!(*log.lock().unwrap(), vec![3]);
    let fired = driver.fire_due(250.0);
    assert_eq!(fired.len(), 1);
    assert_eq!(*log.lock().unwrap(), vec![3, 2]);
}
