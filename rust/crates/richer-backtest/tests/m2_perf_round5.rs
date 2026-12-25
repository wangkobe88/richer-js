//! M2 perf round 5: batched write-buffer signal UPDATEs over one curl process
//! (connection reuse), per-item error/retry parity, bounded background flush
//! worker coalescing, and flush-gate RAII release on panic. Zero DB / external
//! network (raw TCP loopback or in-memory transports only).

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use richer_backtest::determinism::{ClockError, ClockSite};
use richer_backtest::js_json::{self, JsonValue};
use richer_backtest::logging::{LogLevel, Logger, NullLogger, RecordingLogger};
use richer_backtest::prod::{PostgrestBacktestClient, ProdReplaySink};
use richer_backtest::replay::ReplaySink;
use richer_backtest::runtime::RecordingSleeper;
use richer_backtest::write_buffer::{
    BacktestWriteBuffer, DbError, WriteBufferOptions, WriteSink,
};
use richer_core::FixedClock;
use richer_engine::r#abstract::live::adapters::prod::{
    HttpRequest, PostgrestStore, RawHttpResponse, RawHttpTransport, SafeCurlTransport,
    SupabaseConfig,
};

struct TestClock;
impl richer_backtest::determinism::Clock for TestClock {
    fn now_ms(&self, _site: ClockSite) -> Result<i64, ClockError> {
        Ok(NOW_MS)
    }
}
use serde_json::json;

fn jv(s: &str) -> JsonValue {
    js_json::parse_json(s).unwrap()
}

const EXP: &str = "exp-1";
const NOW_MS: i64 = 1_798_101_460_316;

// ── in-memory recording sink with batch hook ──

#[derive(Default)]
struct BatchSink {
    batches: Mutex<Vec<Vec<JsonValue>>>,
    singles: Mutex<Vec<JsonValue>>,
    fail_rule: Mutex<Option<Box<dyn Fn(&JsonValue) -> Option<DbError> + Send + Sync>>>,
}

impl BatchSink {
    fn new() -> Self {
        Self::default()
    }
    fn with_rule(f: impl Fn(&JsonValue) -> Option<DbError> + Send + Sync + 'static) -> Self {
        let s = Self::new();
        *s.fail_rule.lock().unwrap() = Some(Box::new(f));
        s
    }
    fn rule(&self, id: &JsonValue) -> Option<DbError> {
        let g = self.fail_rule.lock().unwrap();
        g.as_ref().and_then(|f| f(id))
    }
    fn update_single(&self, id: &JsonValue) -> Result<(), DbError> {
        self.singles.lock().unwrap().push(id.clone());
        match self.rule(id) {
            Some(e) => Err(e),
            None => Ok(()),
        }
    }
}

impl WriteSink for BatchSink {
    fn insert(&self, _table: &str, _rows: &[JsonValue]) -> Result<(), DbError> {
        Ok(())
    }
    fn update_signal(&self, signal_id: &JsonValue, _update_data: &JsonValue) -> Result<(), DbError> {
        self.update_single(signal_id)
    }
    fn update_token_status(
        &self,
        _experiment_id: &JsonValue,
        _token_address: &JsonValue,
        _status: &JsonValue,
        _updated_at: &str,
    ) -> Result<(), DbError> {
        Ok(())
    }
    fn upsert(&self, _table: &str, _rows: &[JsonValue], _on_conflict: &str) -> Result<(), DbError> {
        Ok(())
    }
    fn update_signals_batch(
        &self,
        ids: &[&JsonValue],
        updates: &[&JsonValue],
    ) -> Vec<Result<(), DbError>> {
        assert_eq!(ids.len(), updates.len());
        self.batches
            .lock()
            .unwrap()
            .push(ids.iter().map(|id| (*id).clone()).collect());
        ids.iter()
            .map(|id| match self.rule(id) {
                Some(e) => Err(e),
                None => Ok(()),
            })
            .collect()
    }
}

fn opts(concurrency: usize, attempts: usize, base_ms: f64) -> WriteBufferOptions {
    WriteBufferOptions {
        db_write_max_attempts: attempts,
        db_write_retry_base_ms: base_ms,
        signal_update_concurrency: concurrency,
    }
}

#[test]
fn batched_signal_update_chunks_and_preserves_per_item_retry_logs() {
    FLAKY_CALLS.store(0, Ordering::SeqCst);
    let sink = BatchSink::with_rule(|id| match id.as_str() {
        Some("det") => Some(DbError::with_code("column does not exist", "42703")),
        Some("flaky") => {
            // fail the batched first attempt + first individual retry, then ok
            let n = FLAKY_CALLS.fetch_add(1, Ordering::SeqCst);
            if n < 2 {
                Some(DbError::message("fetch failed"))
            } else {
                None
            }
        }
        Some("down") => Some(DbError::message("fetch failed")),
        _ => None,
    });
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(NOW_MS);
    let sleeper = RecordingSleeper::new();
    let buf = BacktestWriteBuffer::new(
        &sink,
        Some(&logger),
        &clock,
        &sleeper,
        opts(1, 4, 500.0),
    );
    for id in ["det", "flaky", "ok1", "down", "ok2"] {
        buf.add_signal_update(
            jv(&format!("\"{}\"", id)),
            jv(&format!(r#"{{"executed":true,"who":"{}"}}"#, id)),
        );
    }
    let st = buf.flush(EXP);
    assert_eq!(st.signals_updated, 3, "ok1 ok2 + flaky eventually succeeds");

    // concurrency=1 -> one chunk = one batch call containing all 5 ids in order.
    let batches = sink.batches.lock().unwrap().clone();
    assert_eq!(batches.len(), 1, "one batched first attempt");
    let ids: Vec<String> = batches[0]
        .iter()
        .map(|v| v.as_str().unwrap_or("").to_string())
        .collect();
    assert_eq!(ids, vec!["det", "flaky", "ok1", "down", "ok2"]);

    // Individual retries only for failed items, in input order:
    // flaky needs 2 retries (attempt 3 succeeds), down needs 3 retries (attempts 2..4).
    let singles: Vec<String> = sink
        .singles
        .lock()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap_or("").to_string())
        .collect();
    assert_eq!(singles, vec!["flaky", "flaky", "down", "down", "down"]);
    assert_eq!(sleeper.recorded(), vec![500, 1000, 500, 1000, 2000]);

    let msgs = logger.messages();
    let warns: Vec<String> = msgs
        .iter()
        .filter(|(l, m)| *l == LogLevel::Warn && m.contains("瞬断重试"))
        .map(|(_, m)| m.clone())
        .collect();
    assert_eq!(
        warns,
        vec![
            "更新信号 strategy_signals 瞬断重试 1/4: fetch failed",
            "更新信号 strategy_signals 瞬断重试 2/4: fetch failed",
            "更新信号 strategy_signals 瞬断重试 1/4: fetch failed",
            "更新信号 strategy_signals 瞬断重试 2/4: fetch failed",
            "更新信号 strategy_signals 瞬断重试 3/4: fetch failed",
        ]
    );
    let errs: Vec<String> = msgs
        .iter()
        .filter(|(l, _)| *l == LogLevel::Error)
        .map(|(_, m)| m.clone())
        .collect();
    assert_eq!(
        errs,
        vec![
            "更新信号失败: column does not exist, signalId=det",
            "更新信号失败: fetch failed, signalId=down（已尝试4次）",
        ],
        "final errors in input order; attempt note only when retried"
    );
}

static FLAKY_CALLS: AtomicUsize = AtomicUsize::new(0);

#[test]
fn batched_signal_update_splits_into_bounded_chunks_and_keeps_unique_ids() {
    FLAKY_CALLS.store(0, Ordering::SeqCst);
    let sink = BatchSink::new();
    let clock = FixedClock::from_i64(NOW_MS);
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    let buf = BacktestWriteBuffer::new(
        &sink,
        Some(&logger),
        &clock,
        &sleeper,
        opts(4, 4, 0.0),
    );
    let n = 10usize;
    for i in 0..n {
        buf.add_signal_update(jv(&format!("\"s{}\"", i)), jv(r#"{"executed":true}"#));
    }
    let st = buf.flush(EXP);
    assert_eq!(st.signals_updated, n);
    let batches = sink.batches.lock().unwrap().clone();
    // concurrency=4, n=10 -> chunk = ceil(10/4) = 3 -> sizes 3,3,3,1 (4 chunks).
    let mut sizes: Vec<usize> = batches.iter().map(|b| b.len()).collect();
    sizes.sort();
    assert_eq!(sizes, vec![1, 3, 3, 3], "sizes={:?}", sizes);
    let mut seen: Vec<String> = batches
        .iter()
        .flatten()
        .map(|v| v.as_str().unwrap_or("").to_string())
        .collect();
    seen.sort();
    let expected: Vec<String> = (0..n).map(|i| format!("s{}", i)).collect();
    assert_eq!(seen, expected, "every update attempted exactly once in a batch");
    assert!(sink.singles.lock().unwrap().is_empty(), "no per-item calls on success");
    assert_eq!(sink.batches.lock().unwrap().iter().map(|b| b.len()).sum::<usize>(), n);
}

#[test]
fn flush_gate_is_released_when_do_flush_panics() {
    struct PanicOnceSink {
        fired: AtomicBool,
    }
    impl WriteSink for PanicOnceSink {
        fn insert(&self, _table: &str, _rows: &[JsonValue]) -> Result<(), DbError> {
            if !self.fired.swap(true, Ordering::SeqCst) {
                panic!("sink boom");
            }
            Ok(())
        }
        fn update_signal(&self, _: &JsonValue, _: &JsonValue) -> Result<(), DbError> {
            Ok(())
        }
        fn update_token_status(
            &self,
            _: &JsonValue,
            _: &JsonValue,
            _: &JsonValue,
            _: &str,
        ) -> Result<(), DbError> {
            Ok(())
        }
        fn upsert(&self, _: &str, _: &[JsonValue], _: &str) -> Result<(), DbError> {
            Ok(())
        }
    }
    let sink = PanicOnceSink {
        fired: AtomicBool::new(false),
    };
    let clock = FixedClock::from_i64(NOW_MS);
    let sleeper = RecordingSleeper::new();
    let buf = BacktestWriteBuffer::new(&sink, None, &clock, &sleeper, opts(1, 1, 0.0));
    buf.add_trade_insert(jv(r#"{"id":"t1"}"#));
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| buf.flush(EXP)));
    assert!(result.is_err(), "sink panic must propagate out of flush");
    assert!(
        !buf.is_flushing(),
        "flush gate must be released by RAII guard after panic (QA N7)"
    );
    // A subsequent flush must proceed (not deadlock) and land rows.
    buf.add_trade_insert(jv(r#"{"id":"t2"}"#));
    let st = buf.flush(EXP);
    // The panicking batch was already swapped out before the sink call; the
    // subsequent flush still proceeds normally and lands the new row.
    assert_eq!(st.trades_inserted, 1, "t2 flushed after panic release");
}

// ── end-to-end production sink over loopback keep-alive server ──

#[derive(Clone)]
struct SeenReq {
    conn_id: usize,
    method: String,
    path: String,
    body: String,
    headers: HashMap<String, String>,
}

struct LoopServer {
    base: String,
    seen: Arc<Mutex<Vec<SeenReq>>>,
    conns: Arc<AtomicUsize>,
    stop: Arc<AtomicBool>,
    handle: Option<std::thread::JoinHandle<()>>,
}

impl LoopServer {
    fn start(fail_substr: Option<&'static str>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let port = listener.local_addr().expect("addr").port();
        listener.set_nonblocking(true).expect("nonblocking");
        let seen = Arc::new(Mutex::new(Vec::new()));
        let conns = Arc::new(AtomicUsize::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let seen_s = seen.clone();
        let conns_s = conns.clone();
        let stop_s = stop.clone();
        let handle = std::thread::spawn(move || {
            while !stop_s.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let cid = conns_s.fetch_add(1, Ordering::SeqCst) + 1;
                        let seen_c = seen_s.clone();
                        let stop_c = stop_s.clone();
                        std::thread::spawn(move || {
                            handle_loop_conn(stream, cid, seen_c, stop_c, fail_substr)
                        });
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(2));
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        });
        Self {
            base: format!("http://127.0.0.1:{}", port),
            seen,
            conns,
            stop,
            handle: Some(handle),
        }
    }
    fn cfg(&self) -> SupabaseConfig {
        SupabaseConfig {
            url: self.base.clone(),
            service_key: "test-service-key".to_string(),
        }
    }
    fn store(&self) -> PostgrestStore {
        PostgrestStore::new_per_request_transport(
            self.cfg(),
            Arc::new(|| Box::new(SafeCurlTransport::new()) as Box<dyn RawHttpTransport>),
        )
    }
}

impl Drop for LoopServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

fn handle_loop_conn(
    mut stream: std::net::TcpStream,
    cid: usize,
    seen: Arc<Mutex<Vec<SeenReq>>>,
    stop: Arc<AtomicBool>,
    fail_substr: Option<&'static str>,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(250)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let mut buf: Vec<u8> = Vec::new();
    let mut tmp = [0u8; 4096];
    loop {
        if stop.load(Ordering::SeqCst) {
            break;
        }
        let parsed = loop {
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                let head = String::from_utf8_lossy(&buf[..pos]).to_string();
                let cl = head
                    .lines()
                    .find_map(|l| {
                        let (k, v) = l.split_once(':')?;
                        if k.eq_ignore_ascii_case("content-length") {
                            v.trim().parse::<usize>().ok()
                        } else {
                            None
                        }
                    })
                    .unwrap_or(0);
                if buf.len() >= pos + 4 + cl {
                    let body = String::from_utf8_lossy(&buf[pos + 4..pos + 4 + cl]).to_string();
                    let start = pos + 4 + cl;
                    buf = buf[start..].to_vec();
                    break Some((head, body));
                }
            }
            match stream.read(&mut tmp) {
                Ok(0) => break None,
                Ok(n) => buf.extend_from_slice(&tmp[..n]),
                Err(e)
                    if e.kind() == std::io::ErrorKind::WouldBlock
                        || e.kind() == std::io::ErrorKind::TimedOut =>
                {
                    if stop.load(Ordering::SeqCst) {
                        break None;
                    }
                    continue;
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break None,
            }
        };
        let Some((head, body)) = parsed else {
            break;
        };
        let mut lines = head.lines();
        let line = lines.next().unwrap_or("").to_string();
        let mut parts = line.split_whitespace();
        let method = parts.next().unwrap_or("GET").to_string();
        let path = parts.next().unwrap_or("/").to_string();
        let headers: HashMap<String, String> = lines
            .filter_map(|l| {
                let (k, v) = l.split_once(':')?;
                Some((k.trim().to_ascii_lowercase(), v.trim().to_string()))
            })
            .collect();
        seen.lock().expect("seen").push(SeenReq {
            conn_id: cid,
            method: method.clone(),
            path: path.clone(),
            body,
            headers,
        });
        let fail = fail_substr.map(|s| path.contains(s)).unwrap_or(false);
        let (status, resp): (&str, &str) = if fail {
            (
                "400 Bad Request",
                r#"{"code":"42703","message":"bad id"}"#,
            )
        } else {
            ("200 OK", "[]")
        };
        let resp_head = format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n",
            resp.len()
        );
        if stream.write_all(resp_head.as_bytes()).is_err() {
            break;
        }
        if stream.write_all(resp.as_bytes()).is_err() {
            break;
        }
        let _ = stream.flush();
    }
}

#[test]
fn prod_sink_batched_signal_updates_reuse_connections_and_match_patch_shapes() {
    let server = LoopServer::start(None);
    let db = PostgrestBacktestClient::new(server.store());
    let clock: Arc<dyn richer_backtest::determinism::Clock> =
        Arc::new(TestClock);
    let logger: Arc<dyn Logger> = Arc::new(NullLogger);
    let mut sink = ProdReplaySink::new(
        EXP,
        clock,
        logger,
        db,
        true,
        Arc::new(richer_backtest::runtime::NoopSleeper),
    );
    let n = 20usize;
    for i in 0..n {
        sink.add_signal_update(
            json!(format!("s{}", i)),
            json!({"executed": true, "metadata": {"u": i}}),
        );
    }
    sink.flush(EXP).expect("flush ok");

    let seen = server.seen.lock().expect("seen").clone();
    assert_eq!(seen.len(), n, "one PATCH per update, no coalescing at HTTP level");
    let mut seen_ids: Vec<String> = Vec::new();
    for req in &seen {
        assert_eq!(req.method, "PATCH");
        assert!(
            req.path.starts_with("/rest/v1/strategy_signals?id=eq.s"),
            "path={}",
            req.path
        );
        let id = req
            .path
            .split("id=eq.")
            .nth(1)
            .unwrap_or("")
            .split('&')
            .next()
            .unwrap_or("")
            .to_string();
        seen_ids.push(id.clone());
        let body: serde_json::Value = serde_json::from_str(&req.body).expect("json patch body");
        let idx: usize = id.trim_start_matches('s').parse().expect("id index");
        assert_eq!(body["executed"], json!(true));
        assert_eq!(body["metadata"]["u"], json!(idx as i64));
        assert!(
            req.headers.iter().any(|(k, v)| k == "prefer" && v == "return=minimal"),
            "headers={:?}",
            req.headers
        );
        assert!(req.headers.iter().any(|(k, _)| k == "apikey"));
        assert!(req.headers.iter().any(|(k, _)| k == "authorization"));
    }
    seen_ids.sort();
    let mut expected: Vec<String> = (0..n).map(|i| format!("s{}", i)).collect();
    expected.sort();
    assert_eq!(seen_ids, expected);
    // 8 chunks (concurrency 8) => at most 8 curl processes; keep-alive reuse
    // means far fewer TCP connections than 20 requests.
    let conns = server.conns.load(Ordering::SeqCst);
    assert!(conns <= 8, "expected <=8 connections via --next reuse, got {conns}");
    let mut per_conn: HashMap<usize, usize> = HashMap::new();
    for req in &seen {
        *per_conn.entry(req.conn_id).or_insert(0) += 1;
    }
    assert!(
        per_conn.values().any(|&c| c >= 2),
        "at least one connection must serve multiple PATCHes: {:?}",
        per_conn
    );
}

#[test]
fn prod_sink_batched_signal_update_http_error_is_isolated_and_logged() {
    let server = LoopServer::start(Some("id=eq.bad"));
    let db = PostgrestBacktestClient::new(server.store());
    let clock: Arc<dyn richer_backtest::determinism::Clock> =
        Arc::new(TestClock);
    let logger = Arc::new(RecordingLogger::new());
    let logger_dyn: Arc<dyn Logger> = logger.clone();
    let mut sink = ProdReplaySink::new(
        EXP,
        clock,
        logger_dyn,
        db,
        true,
        Arc::new(richer_backtest::runtime::NoopSleeper),
    );
    for id in ["good1", "bad", "good2", "good3"] {
        sink.add_signal_update(json!(id), json!({"executed": true}));
    }
    sink.flush(EXP).expect("flush returns Ok (error is logged like sync path)");
    let seen = server.seen.lock().expect("seen").clone();
    assert_eq!(seen.len(), 4, "all four PATCH requests still sent (failures isolated)");
    let errs: Vec<String> = logger
        .messages()
        .into_iter()
        .filter(|(l, _)| *l == LogLevel::Error)
        .map(|(_, m)| m)
        .collect();
    assert_eq!(errs, vec!["更新信号失败: bad id, signalId=bad".to_string()]);
    let warns: Vec<_> = logger
        .messages()
        .into_iter()
        .filter(|(l, _)| *l == LogLevel::Warn)
        .collect();
    assert!(warns.is_empty(), "deterministic 400 must not retry: {:?}", warns);
}

// ── bounded background flush worker (QA N7) + N1 premise parity ──

struct RecordingTransport {
    seen: Arc<Mutex<Vec<(String, String)>>>,
    delay_ms: u64,
    started: Option<std::sync::mpsc::Sender<()>>,
    fail_post: bool,
}

impl RawHttpTransport for RecordingTransport {
    fn request(&mut self, req: &HttpRequest) -> Result<RawHttpResponse, String> {
        self.seen
            .lock()
            .unwrap()
            .push((req.method.clone(), req.url.clone()));
        if let Some(tx) = &self.started {
            let _ = tx.send(());
        }
        if self.delay_ms > 0 {
            std::thread::sleep(Duration::from_millis(self.delay_ms));
        }
        if self.fail_post && req.method == "POST" {
            return Ok(RawHttpResponse {
                status: 400,
                headers: vec![],
                body: br#"{"code":"42703","message":"bad trade"}"#.to_vec(),
            });
        }
        Ok(RawHttpResponse {
            status: 201,
            headers: vec![],
            body: b"[]".to_vec(),
        })
    }
}

#[test]
fn periodic_flush_worker_coalesces_boundaries_and_drains_all_rows() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    let transport = RecordingTransport {
        seen: seen.clone(),
        delay_ms: 120,
        started: Some(tx),
        fail_post: false,
    };
    let store = PostgrestStore::new(
        SupabaseConfig {
            url: "http://fake.supabase.test".to_string(),
            service_key: "test-service-key".to_string(),
        },
        Box::new(transport),
    );
    let db = PostgrestBacktestClient::new(store);
    let clock: Arc<dyn richer_backtest::determinism::Clock> =
        Arc::new(TestClock);
    let logger = Arc::new(RecordingLogger::new());
    let logger_dyn: Arc<dyn Logger> = logger.clone();
    let mut sink = ProdReplaySink::new(
        EXP,
        clock,
        logger_dyn,
        db,
        true,
        Arc::new(richer_backtest::runtime::NoopSleeper),
    )
    .with_async_periodic_flush(true);
    sink.add_trade_insert(json!({"id": "t0"}));
    sink.periodic_flush(EXP);
    rx.recv_timeout(Duration::from_secs(2))
        .expect("first background flush started");
    // While the first flush's HTTP request is in flight, queue 10 more rows
    // and hit 10 more periodic boundaries. Only one queued flush is retained
    // (bounded worker queue); duplicates coalesce with no row loss.
    for i in 1..=10 {
        sink.add_trade_insert(json!({"id": format!("t{}", i)}));
    }
    let t0 = Instant::now();
    for _ in 0..10 {
        sink.periodic_flush(EXP);
    }
    assert!(
        t0.elapsed().as_millis() < 100,
        "periodic_flush must stay non-blocking under coalescing ({}ms)",
        t0.elapsed().as_millis()
    );
    sink.drain_background_flushes();
    let posts: Vec<(String, String)> = seen
        .lock()
        .unwrap()
        .iter()
        .filter(|(m, _)| m == "POST")
        .cloned()
        .collect();
    assert_eq!(
        posts.len(),
        2,
        "one in-flight + one coalesced flush for 11 boundaries: {:?}",
        posts
    );
    assert!(
        posts.iter().all(|(_, url)| url.contains("/rest/v1/trades")),
        "posts={:?}",
        posts
    );
    let errs: Vec<_> = logger
        .messages()
        .into_iter()
        .filter(|(l, _)| *l == LogLevel::Error)
        .collect();
    assert!(errs.is_empty(), "no errors expected: {:?}", errs);
    // Terminal flush afterwards is empty and non-blocking.
    sink.flush(EXP).expect("terminal flush ok");
    assert_eq!(
        seen.lock()
            .unwrap()
            .iter()
            .filter(|(m, _)| m == "POST")
            .count(),
        2,
        "terminal flush has nothing new to write"
    );
}

#[test]
fn insert_failure_is_logged_and_flush_returns_ok_in_sync_and_async_paths() {
    // Documents the QA N1 premise honestly: WriteBufferStats.errors is never
    // populated by insert failures; both sync and async paths log the exact
    // same ERROR lines and return Ok (JS flush also swallows DB errors).
    let run = |async_mode: bool| -> (Result<(), String>, Vec<String>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let transport = RecordingTransport {
            seen,
            delay_ms: 0,
            started: None,
            fail_post: true,
        };
        let store = PostgrestStore::new(
            SupabaseConfig {
                url: "http://fake.supabase.test".to_string(),
                service_key: "test-service-key".to_string(),
            },
            Box::new(transport),
        );
        let db = PostgrestBacktestClient::new(store);
        let clock: Arc<dyn richer_backtest::determinism::Clock> =
            Arc::new(TestClock);
        let logger = Arc::new(RecordingLogger::new());
        let logger_dyn: Arc<dyn Logger> = logger.clone();
        let mut sink = ProdReplaySink::new(
            EXP,
            clock,
            logger_dyn,
            db,
            true,
            Arc::new(richer_backtest::runtime::NoopSleeper),
        )
        .with_async_periodic_flush(async_mode);
        sink.add_trade_insert(json!({"id": "bad1"}));
        if async_mode {
            sink.periodic_flush(EXP);
            sink.drain_background_flushes();
        }
        let res = sink.flush(EXP);
        let errs: Vec<String> = logger
            .messages()
            .into_iter()
            .filter(|(l, _)| *l == LogLevel::Error)
            .map(|(_, m)| m)
            .collect();
        (res, errs)
    };
    let (sync_res, sync_errs) = run(false);
    let (async_res, async_errs) = run(true);
    assert!(sync_res.is_ok(), "sync terminal flush returns Ok on insert error: {:?}", sync_res);
    assert!(async_res.is_ok(), "async path same: {:?}", async_res);
    assert!(sync_errs.iter().any(|m| m.contains("批量插入 trades 失败: bad trade")));
    assert!(sync_errs.iter().any(|m| m.contains("单条插入 trades 失败: bad trade")));
    assert_eq!(sync_errs, async_errs, "error logs identical between sync and async paths");
}
