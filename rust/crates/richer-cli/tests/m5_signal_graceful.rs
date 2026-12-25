//! M5 N4: SIGINT/SIGTERM graceful shutdown tests (zero real network / DB).
//!
//! - In-process signal-module tests live in `richer-cli/src/signal.rs`.
//! - This file covers real OS signal delivery:
//!   1. a real child process verifies the second signal force-exits with
//!      POSIX `128 + signal` while the first signal only records the stop;
//!   2. the real `richer-cli` binary runs `engine` against a loopback fake
//!      PostgREST + loopback (unreachable) WSS/RPC, receives SIGINT/SIGTERM,
//!      and must log graceful stop, write `stopped`, release the lock and
//!      exit 0 (no real DB/external network/trades).

#![cfg(unix)]

mod support;

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use support::{FakePostgrest, RecordedRequest, ServerResponse, TEST_SERVICE_KEY};

static SEQ: AtomicU64 = AtomicU64::new(0);

fn unique_tag(prefix: &str) -> String {
    let n = SEQ.fetch_add(1, Ordering::SeqCst);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{prefix}-{}-{nanos}-{n}", std::process::id())
}

fn make_temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("richer-sig-{}", unique_tag(tag)));
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn read_to_string(path: &Path) -> String {
    fs::read_to_string(path).unwrap_or_default()
}

fn wait_until<F: FnMut() -> bool>(timeout: Duration, mut cond: F) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if cond() {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn send_signal(pid: u32, signal: &str) -> Result<(), String> {
    let status = Command::new("kill")
        .args(["-s", signal, &pid.to_string()])
        .status()
        .map_err(|e| format!("spawn kill failed: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("kill -s {signal} {pid} failed: {status}"))
    }
}

fn wait_child_exit(child: &mut Child, timeout: Duration) -> Option<ExitStatus> {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) => {}
            Err(_) => return None,
        }
        if Instant::now() >= deadline {
            return None;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn kill_child_force(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

// ───────────────────────────── child helper: second signal ─────────────────────────────

#[test]
fn child_second_signal_force_exit() {
    if std::env::var("RICHER_SIGNAL_CHILD").as_deref() != Ok("second_signal") {
        return;
    }
    let ready = std::env::var("RICHER_SIGNAL_READY").expect("ready path");
    let _guard = richer_cli::signal::install().expect("install signal handler");
    fs::write(&ready, "ready").expect("write ready");
    // Simulate a graceful stop that is stuck: the first signal is recorded
    // by the handler but this helper never polls/exits. The second signal
    // must force-exit from the handler itself.
    std::thread::sleep(Duration::from_secs(30));
}

#[test]
fn second_signal_forces_immediate_exit_with_128_plus_signal() {
    let dir = make_temp_dir("second-signal");
    let ready = dir.join("ready");
    let exe = std::env::current_exe().expect("current test exe");
    let mut child = Command::new(exe)
        .args(["--exact", "child_second_signal_force_exit", "--nocapture"])
        .env("RICHER_SIGNAL_CHILD", "second_signal")
        .env("RICHER_SIGNAL_READY", &ready)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn child helper");
    if !wait_until(Duration::from_secs(10), || ready.exists()) {
        kill_child_force(&mut child);
        panic!("child helper did not become ready");
    }
    let pid = child.id();
    send_signal(pid, "INT").expect("send first SIGINT");
    // First signal only records stop state; handler must NOT kill the process.
    std::thread::sleep(Duration::from_millis(250));
    let after_first = child.try_wait().expect("try_wait after first signal");
    assert!(
        after_first.is_none(),
        "first SIGINT must not terminate the process (got {after_first:?})"
    );
    let started = Instant::now();
    send_signal(pid, "INT").expect("send second SIGINT");
    let status = wait_child_exit(&mut child, Duration::from_secs(5));
    let elapsed = started.elapsed();
    let Some(status) = status else {
        kill_child_force(&mut child);
        panic!("second SIGINT did not force exit within 5s");
    };
    assert_eq!(
        status.code(),
        Some(130),
        "second SIGINT must exit 130 (128+2), status={status:?}"
    );
    assert!(elapsed < Duration::from_secs(3), "force exit too slow: {elapsed:?}");
    // Reaped: no residual child process.
    assert!(child.try_wait().expect("try_wait reaped").is_some());
    let _ = fs::remove_dir_all(&dir);
}

// ───────────────────────────── real richer-cli binary ─────────────────────────────

fn minimal_base_config() -> Value {
    // Copy the tracked production base config (no secrets; dotenv is path-only
    // and the test passes an empty --env-file). Keeps engine/collector defaults
    // identical to production without hardcoding a subset.
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .join("config/default.json");
    let text = fs::read_to_string(&path).expect("tracked config/default.json");
    serde_json::from_str(&text).expect("parse config/default.json")
}

fn pure_pack() -> Value {
    json!({
        "id": "pack-sigint",
        "name": "sigint-pack",
        "version": 1,
        "definition": {
            "buyLegs": [{"condition": "tokenAgeSec >= 3"}],
            "sellLegs": [{"condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true}]
        }
    })
}

fn exp_row(id: &str) -> Value {
    json!({
        "id": id,
        "experiment_name": "Signal Graceful Test",
        "status": "initializing",
        "trading_mode": "virtual",
        "blockchain": "bsc",
        "initial_capital": 100,
        "config": {
            "strategyId": "pack-sigint",
            "tradeAmount": 0.1,
            "platform": "fourmeme"
        },
        "created_at": "2026-01-01T00:00:00.000Z",
        "started_at": null,
        "stopped_at": null
    })
}

fn fake_handler(row: Value, pack: Value) -> impl Fn(&RecordedRequest) -> ServerResponse {
    move |req: &RecordedRequest| {
        if req.path.starts_with("/rest/v1/experiments") {
            return match req.method.as_str() {
                "GET" => ServerResponse::rows(&[row.clone()]),
                _ => ServerResponse::json(200, "[]"),
            };
        }
        if req.path.starts_with("/rest/v1/strategy_library") {
            return match req.method.as_str() {
                "GET" => ServerResponse::rows(&[pack.clone()]),
                _ => ServerResponse::json(200, "[]"),
            };
        }
        if req.path.starts_with("/rest/v1/") {
            return match req.method.as_str() {
                "GET" => ServerResponse::rows(&[]),
                _ => ServerResponse::json(200, "[]"),
            };
        }
        // Loopback RPC endpoint (ANKR_HTTP_RPC_URL): deterministic error so no
        // external network is ever attempted.
        ServerResponse::json(
            200,
            r#"{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"loopback test rpc"}}"#,
        )
    }
}

fn spawn_engine_child(
    dir: &Path,
    store_addr: &str,
    base_config: &Path,
    env_file: &Path,
    log_path: &Path,
    cli_args: &[&str],
) -> Child {
    let log = fs::File::create(log_path).expect("create log file");
    let log_err = log.try_clone().expect("clone log handle");
    // Loopback-only endpoints: fake PostgREST + closed loopback WSS port
    // (ws://127.0.0.1:1/ - connection refused immediately, zero external net).
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_richer-cli"));
    cmd.args(cli_args)
        .current_dir(dir)
        .env("TMPDIR", dir)
        .env("SUPABASE_URL", store_addr)
        .env("SUPABASE_SERVICE_KEY", TEST_SERVICE_KEY)
        .env_remove("SUPABASE_ANON_KEY")
        .env("ANKR_WS_URL", "ws://127.0.0.1:1/ws")
        .env_remove("ANKR_API_KEY")
        .env("ANKR_HTTP_RPC_URL", store_addr)
        .env("RICHER_ENGINE_TEST_MODE", "1")
        .env_remove("TELEGRAM_BOT_TOKEN")
        .env_remove("TELEGRAM_CHAT_ID")
        .env_remove("AVE_API_KEY")
        .env_remove("ENCRYPTION_KEY")
        .env_remove("SILICONFLOW_FALLBACK_KEY")
        .args(["--base-config", base_config.to_str().unwrap()])
        .args(["--env-file", env_file.to_str().unwrap()])
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err));
    cmd.spawn().expect("spawn richer-cli engine")
}

fn run_real_binary_signal_test(signal: &str, expected_log_signal: &str) {
    let dir = make_temp_dir(&format!("bin-{}", signal.to_ascii_lowercase()));
    let id = format!("exp-sig-{}", unique_tag("x"));
    let row = exp_row(&id);
    let pack = pure_pack();
    let server = FakePostgrest::start(fake_handler(row, pack));
    let base_config = dir.join("default.json");
    fs::write(
        &base_config,
        serde_json::to_string_pretty(&minimal_base_config()).unwrap(),
    )
    .expect("write base config");
    let env_file = dir.join("empty.env");
    fs::write(&env_file, "").expect("write empty env");
    let log_path = dir.join("engine.log");
    let mut child = spawn_engine_child(
        &dir,
        &server.addr,
        &base_config,
        &env_file,
        &log_path,
        &["engine", "-e", &id],
    );
    let pid = child.id();

    // Wait until the engine started its run loop (StdLogger "引擎启动") or
    // fail with the log if it exited early.
    let started = wait_until(Duration::from_secs(15), || {
        let text = read_to_string(&log_path);
        text.contains("引擎启动") || child.try_wait().ok().flatten().is_some()
    });
    if !started {
        kill_child_force(&mut child);
        panic!(
            "engine did not start in time; log:\n{}",
            read_to_string(&log_path)
        );
    }
    if let Ok(Some(status)) = child.try_wait() {
        panic!(
            "engine exited before signal ({status:?}); log:\n{}",
            read_to_string(&log_path)
        );
    }

    send_signal(pid, signal).expect("send signal");
    let status = wait_child_exit(&mut child, Duration::from_secs(15));
    let Some(status) = status else {
        kill_child_force(&mut child);
        panic!(
            "engine did not exit after {signal} within 15s; log:\n{}",
            read_to_string(&log_path)
        );
    };
    let log = read_to_string(&log_path);
    assert_eq!(
        status.code(),
        Some(0),
        "{signal} graceful exit must be 0 (JS parity); status={status:?}\nlog:\n{log}"
    );
    assert!(
        log.contains(&format!("收到 {expected_log_signal}，开始优雅停止…")),
        "missing graceful-stop log for {expected_log_signal}:\n{log}"
    );
    assert!(log.contains("优雅停止完成"), "missing graceful-stop done log:\n{log}");
    assert!(log.contains("\"finalStatus\":\"stopped\""), "missing stopped result:\n{log}");
    assert!(
        log.contains(&format!("\"stoppedBySignal\":\"{expected_log_signal}\"")),
        "missing stoppedBySignal field:\n{log}"
    );
    // No residual process.
    assert!(child.try_wait().expect("reaped").is_some());

    // DB status: running pre-write + start running + stop stopped (loopback
    // fake PostgREST only).
    let reqs = server.requests();
    let mut statuses: Vec<String> = Vec::new();
    for r in &reqs {
        if r.method == "PATCH" && r.path == "/rest/v1/experiments" {
            if let Some(body) = &r.body {
                if let Ok(v) = serde_json::from_str::<Value>(body) {
                    if let Some(s) = v.get("status").and_then(|s| s.as_str()) {
                        statuses.push(s.to_string());
                    }
                }
            }
        }
    }
    assert!(
        statuses.iter().any(|s| s == "running") && statuses.iter().any(|s| s == "stopped"),
        "expected running+stopped PATCHes, got {statuses:?}"
    );
    // Lock released (TMPDIR-isolated lock file for this experiment id).
    let lock_path = dir.join(format!("richer-js-exp-{id}.lock"));
    assert!(!lock_path.exists(), "lock file must be removed after graceful stop");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn real_binary_engine_graceful_stop_on_sigint() {
    run_real_binary_signal_test("INT", "SIGINT");
}

#[test]
fn real_binary_engine_graceful_stop_on_sigterm() {
    run_real_binary_signal_test("TERM", "SIGTERM");
}

