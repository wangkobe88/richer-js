//! M2 perf round 2: production `ProdReplaySink` + `PostgrestBacktestClient`
//! flush concurrency over a real multi-connection loopback HTTP server.
//! Proves phase-2 table inserts / bounded signal updates issue concurrent curl
//! requests through per-request transports (zero external network/DB/key).

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use richer_backtest::determinism::{Clock, ClockError, ClockSite};
use richer_backtest::logging::{LogLevel, RecordingLogger};
use richer_backtest::prod::{PostgrestBacktestClient, ProdReplaySink};
use richer_backtest::replay::ReplaySink;
use richer_backtest::runtime::NoopSleeper;
use richer_engine::r#abstract::live::adapters::prod::{
    PostgrestStore, RawHttpTransport, SafeCurlTransport, SupabaseConfig,
};
use serde_json::json;

struct FixedClock(i64);
impl Clock for FixedClock {
    fn now_ms(&self, _site: ClockSite) -> Result<i64, ClockError> {
        Ok(self.0)
    }
}

struct ServerState {
    post_active: AtomicUsize,
    post_peak: AtomicUsize,
    patch_active: AtomicUsize,
    patch_peak: AtomicUsize,
    get_active: AtomicUsize,
    get_peak: AtomicUsize,
    requests: Mutex<Vec<String>>,
    delay_ms: u64,
}

struct MultiServer {
    addr: String,
    state: Arc<ServerState>,
    stop: Arc<AtomicBool>,
    handle: Option<std::thread::JoinHandle<()>>,
}

impl MultiServer {
    fn start(delay_ms: u64) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let addr = format!("http://{}", listener.local_addr().unwrap());
        let state = Arc::new(ServerState {
            post_active: AtomicUsize::new(0),
            post_peak: AtomicUsize::new(0),
            patch_active: AtomicUsize::new(0),
            patch_peak: AtomicUsize::new(0),
            get_active: AtomicUsize::new(0),
            get_peak: AtomicUsize::new(0),
            requests: Mutex::new(Vec::new()),
            delay_ms,
        });
        let stop = Arc::new(AtomicBool::new(false));
        let st = state.clone();
        let stop_t = stop.clone();
        let handle = std::thread::spawn(move || loop {
            if stop_t.load(Ordering::SeqCst) {
                break;
            }
            match listener.accept() {
                Ok((stream, _)) => {
                    // macOS: accepted sockets inherit O_NONBLOCK from a nonblocking
                    // listener. Clear it before any read (mirrors production
                    // richer-web/src/server.rs); otherwise reads fail with WouldBlock
                    // and the empty request gets misrecorded as `GET /`.
                    let _ = stream.set_nonblocking(false);
                    let st2 = st.clone();
                    std::thread::spawn(move || handle_conn(stream, st2));
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(2));
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        });
        Self {
            addr,
            state,
            stop,
            handle: Some(handle),
        }
    }
}

impl Drop for MultiServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

fn bump(active: &AtomicUsize, peak: &AtomicUsize) {
    let a = active.fetch_add(1, Ordering::SeqCst) + 1;
    let mut p = peak.load(Ordering::SeqCst);
    while a > p {
        match peak.compare_exchange(p, a, Ordering::SeqCst, Ordering::SeqCst) {
            Ok(_) => break,
            Err(cur) => p = cur,
        }
    }
}

fn handle_conn(mut stream: std::net::TcpStream, state: Arc<ServerState>) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let mut buf: Vec<u8> = Vec::new();
    let mut tmp = [0u8; 4096];
    let mut content_len = 0usize;
    let mut header_end: Option<usize> = None;
    loop {
        match stream.read(&mut tmp) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&tmp[..n]);
                if header_end.is_none() {
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = Some(pos + 4);
                        let head = String::from_utf8_lossy(&buf[..pos]).to_string();
                        content_len = head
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
                    }
                }
                if let Some(he) = header_end {
                    if buf.len() >= he + content_len {
                        break;
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    // Empty or truncated read (client closed / timed out before a complete
    // header): do not fabricate a `GET /` request or a 200 response.
    let Some(he) = header_end else {
        return;
    };
    let head = String::from_utf8_lossy(&buf[..he]).to_string();
    let request_line = head.lines().next().unwrap_or("");
    if request_line.trim().is_empty() {
        return;
    }
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_string();
    let path = parts.next().unwrap_or("/").to_string();
    state
        .requests
        .lock()
        .unwrap()
        .push(format!("{} {}", method, path));
    match method.as_str() {
        "POST" => {
            bump(&state.post_active, &state.post_peak);
            std::thread::sleep(Duration::from_millis(state.delay_ms));
            state.post_active.fetch_sub(1, Ordering::SeqCst);
        }
        "PATCH" => {
            bump(&state.patch_active, &state.patch_peak);
            std::thread::sleep(Duration::from_millis(state.delay_ms));
            state.patch_active.fetch_sub(1, Ordering::SeqCst);
        }
        "GET" => {
            bump(&state.get_active, &state.get_peak);
            std::thread::sleep(Duration::from_millis(state.delay_ms));
            state.get_active.fetch_sub(1, Ordering::SeqCst);
        }
        _ => {}
    }
    let body = b"[]";
    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

#[test]
fn prod_replay_sink_flush_issues_concurrent_post_and_patch_requests() {
    let server = MultiServer::start(80);
    let cfg = SupabaseConfig {
        url: server.addr.clone(),
        service_key: "test-service-key".to_string(),
    };
    let store = PostgrestStore::new_per_request_transport(
        cfg,
        Arc::new(|| Box::new(SafeCurlTransport::new()) as Box<dyn RawHttpTransport>),
    );
    let db = PostgrestBacktestClient::new(store);
    let clock: Arc<dyn Clock> = Arc::new(FixedClock(1_700_000_000_000));
    let logger = Arc::new(RecordingLogger::new());
    let logger_dyn: Arc<dyn richer_backtest::logging::Logger> = logger.clone();
    let mut sink = ProdReplaySink::new(
        "exp1",
        clock,
        logger_dyn,
        db,
        true,
        Arc::new(NoopSleeper),
    );
    // Phase 1: two signal inserts (single batch request).
    sink.add_signal_insert(json!({"id":"s1","experiment_id":"exp1","token_address":"0xA","metadata":{"a":1}}));
    sink.add_signal_insert(json!({"id":"s2","experiment_id":"exp1","token_address":"0xB","metadata":{"a":1}}));
    // Phase 2: three independent tables (one batch each) -> concurrent POSTs.
    sink.add_trade_insert(json!({"id":"t1","experiment_id":"exp1","signal_id":"s1"}));
    sink.add_trade_insert(json!({"id":"t2","experiment_id":"exp1","signal_id":"s2"}));
    sink.record_portfolio_snapshot(json!({"id":"p1","experiment_id":"exp1"}), true);
    sink.record_portfolio_snapshot(json!({"id":"p2","experiment_id":"exp1"}), true);
    sink.insert_token_row(json!({"id":"tok1","experiment_id":"exp1","token_address":"0xA"}))
        .unwrap();
    sink.insert_token_row(json!({"id":"tok2","experiment_id":"exp1","token_address":"0xB"}))
        .unwrap();
    // Phase 3: 10 signal updates (bounded concurrency 8 -> concurrent PATCHes).
    for i in 1..=10 {
        sink.add_signal_update(
            json!(format!("s{}", i)),
            json!({"executed": true, "metadata": {"u": i}}),
        );
    }
    // Phase 4: token status updates (serial PATCHes).
    sink.add_token_status_update("0xA", "bought", "");
    sink.add_token_status_update("0xB", "bought", "");
    sink.flush("exp1").unwrap();

    let post_peak = server.state.post_peak.load(Ordering::SeqCst);
    assert!(
        post_peak >= 2 && post_peak <= 3,
        "phase-2 tables must POST concurrently (cap 3): post_peak={}",
        post_peak
    );
    let patch_peak = server.state.patch_peak.load(Ordering::SeqCst);
    assert!(
        patch_peak >= 2 && patch_peak <= 8,
        "signal updates must PATCH concurrently (cap 8): patch_peak={}",
        patch_peak
    );
    let reqs = server.state.requests.lock().unwrap().clone();
    let count = |m: &str, path_part: &str| {
        reqs.iter()
            .filter(|r| r.starts_with(&format!("{} ", m)) && r.contains(path_part))
            .count()
    };
    assert_eq!(count("POST", "/rest/v1/strategy_signals"), 1);
    assert_eq!(count("POST", "/rest/v1/trades"), 1);
    assert_eq!(count("POST", "/rest/v1/portfolio_snapshots"), 1);
    assert_eq!(count("POST", "/rest/v1/experiment_tokens"), 1);
    assert_eq!(count("PATCH", "/rest/v1/strategy_signals"), 10);
    assert_eq!(count("PATCH", "/rest/v1/experiment_tokens"), 2);
    assert_eq!(reqs.len(), 16, "reqs={:?}", reqs);

    // Flush barrier: an immediate second flush has nothing pending -> zero calls.
    sink.flush("exp1").unwrap();
    assert_eq!(server.state.requests.lock().unwrap().len(), 16);
    // No ERROR logs from the flush (loopback returns 2xx).
    let errors: Vec<String> = logger
        .messages()
        .into_iter()
        .filter(|(l, _)| *l == LogLevel::Error)
        .map(|(_, m)| m)
        .collect();
    assert!(errors.is_empty(), "errors={:?}", errors);
}

#[test]
fn prod_tpa_profile_chunks_fetch_concurrently_in_input_order() {
    use richer_backtest::init::TpaProfileSource;
    let server = MultiServer::start(60);
    let cfg = SupabaseConfig {
        url: server.addr.clone(),
        service_key: "test-service-key".to_string(),
    };
    let store = PostgrestStore::new_per_request_transport(
        cfg,
        Arc::new(|| Box::new(SafeCurlTransport::new()) as Box<dyn RawHttpTransport>),
    );
    let mut client = PostgrestBacktestClient::new(store);
    let tokens: Vec<String> = (0..520).map(|i| format!("0xtok{:03}", i)).collect();
    let rows = client.load_token_profiles(&tokens).unwrap();
    assert!(rows.is_empty());
    let get_peak = server.state.get_peak.load(Ordering::SeqCst);
    assert!(
        get_peak >= 2 && get_peak <= 5,
        "token_profiles chunks must fetch concurrently (cap 5): get_peak={}",
        get_peak
    );
    let reqs = server.state.requests.lock().unwrap().clone();
    assert_eq!(reqs.len(), 6, "520 tokens / 100 per chunk = 6 requests");
    for r in &reqs {
        assert!(r.starts_with("GET /rest/v1/token_profiles?"), "{}", r);
        assert!(r.contains("token_address=in.%28"), "{}", r);
    }
    for i in 0..6 {
        let first = format!("0xtok{:03}", i * 100);
        assert!(
            reqs.iter().any(|r| r.contains(&first)),
            "missing chunk starting {}",
            first
        );
    }
}
