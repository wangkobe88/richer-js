//! M2 perf round 2: PostgrestStore per-request transport concurrency over a
//! real loopback HTTP server (no external network/DB/key). Shared-transport
//! stores stay serialized (deterministic test/mock semantics); per-request
//! stores (production `from_env_concurrent`) issue concurrent curl requests.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use richer_engine::r#abstract::live::adapters::prod::{
    PostgrestStore, RawHttpTransport, SafeCurlTransport, SelectSpec,
};
use richer_engine::traits::EnvConfig;
use richer_supabase::SupabaseConfig;

struct LoopbackState {
    active: AtomicUsize,
    peak: AtomicUsize,
    requests: Mutex<Vec<String>>,
    delay_ms: u64,
}

struct LoopbackServer {
    addr: String,
    state: Arc<LoopbackState>,
    stop: Arc<AtomicBool>,
    handle: Option<std::thread::JoinHandle<()>>,
}

impl LoopbackServer {
    fn start(delay_ms: u64) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let addr = format!("http://{}", listener.local_addr().unwrap());
        let state = Arc::new(LoopbackState {
            active: AtomicUsize::new(0),
            peak: AtomicUsize::new(0),
            requests: Mutex::new(Vec::new()),
            delay_ms,
        });
        let stop = Arc::new(AtomicBool::new(false));
        let state_thread = state.clone();
        let stop_thread = stop.clone();
        let handle = std::thread::spawn(move || loop {
            if stop_thread.load(Ordering::SeqCst) {
                break;
            }
            match listener.accept() {
                Ok((stream, _)) => {
                    // macOS: accepted sockets inherit O_NONBLOCK from a nonblocking
                    // listener. Clear it before any read (mirrors production
                    // richer-web/src/server.rs); otherwise reads fail with WouldBlock
                    // and the empty request gets misrecorded as `GET /`.
                    let _ = stream.set_nonblocking(false);
                    let st = state_thread.clone();
                    std::thread::spawn(move || handle_conn(stream, st));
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
    fn state(&self) -> &Arc<LoopbackState> {
        &self.state
    }
    fn reset(&self) {
        self.state.active.store(0, Ordering::SeqCst);
        self.state.peak.store(0, Ordering::SeqCst);
        self.state.requests.lock().unwrap().clear();
    }
}

impl Drop for LoopbackServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

fn handle_conn(mut stream: std::net::TcpStream, state: Arc<LoopbackState>) {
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
    let a = state.active.fetch_add(1, Ordering::SeqCst) + 1;
    let mut p = state.peak.load(Ordering::SeqCst);
    while a > p {
        match state
            .peak
            .compare_exchange(p, a, Ordering::SeqCst, Ordering::SeqCst)
        {
            Ok(_) => break,
            Err(cur) => p = cur,
        }
    }
    state.requests.lock().unwrap().push(format!("{} {}", method, path));
    std::thread::sleep(Duration::from_millis(state.delay_ms));
    state.active.fetch_sub(1, Ordering::SeqCst);
    let body = b"[]";
    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn cfg(addr: &str) -> SupabaseConfig {
    SupabaseConfig {
        url: addr.to_string(),
        service_key: "test-service-key".to_string(),
    }
}

#[test]
fn per_request_transport_runs_concurrent_http_shared_transport_serializes() {
    let server = LoopbackServer::start(120);
    let per_request = PostgrestStore::new_per_request_transport(
        cfg(&server.addr),
        Arc::new(|| Box::new(SafeCurlTransport::new()) as Box<dyn RawHttpTransport>),
    );
    assert!(per_request.is_per_request_transport());

    let spec = SelectSpec::new().columns("id").limit(1);
    let results: Vec<Result<usize, String>> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..4)
            .map(|_| {
                let store = &per_request;
                let spec = &spec;
                scope.spawn(move || {
                    store
                        .select_rows("trades", spec)
                        .map(|rows| rows.len())
                        .map_err(|e| e.message)
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });
    for r in &results {
        assert_eq!(*r.as_ref().unwrap(), 0);
    }
    let peak = server.state().peak.load(Ordering::SeqCst);
    assert!(peak >= 2, "per-request transport must issue concurrent HTTP, peak={}", peak);
    assert!(peak <= 4, "four callers only, peak={}", peak);
    assert_eq!(server.state().requests.lock().unwrap().len(), 4);

    // Shared-transport store keeps the historical single-Mutex serialization.
    server.reset();
    let shared = PostgrestStore::new(
        cfg(&server.addr),
        Box::new(SafeCurlTransport::new()),
    );
    assert!(!shared.is_per_request_transport());
    let results2: Vec<Result<usize, String>> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..4)
            .map(|_| {
                let store = &shared;
                let spec = &spec;
                scope.spawn(move || {
                    store
                        .select_rows("trades", spec)
                        .map(|rows| rows.len())
                        .map_err(|e| e.message)
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });
    for r in &results2 {
        assert_eq!(*r.as_ref().unwrap(), 0);
    }
    assert_eq!(
        server.state().peak.load(Ordering::SeqCst),
        1,
        "shared transport must serialize all requests"
    );
    assert_eq!(server.state().requests.lock().unwrap().len(), 4);
}

struct LoopbackEnv {
    url: String,
    key: String,
}
impl EnvConfig for LoopbackEnv {
    fn get_env(&self, key: &str) -> Option<String> {
        match key {
            "SUPABASE_URL" => Some(self.url.clone()),
            "SUPABASE_SERVICE_KEY" => Some(self.key.clone()),
            _ => None,
        }
    }
}

#[test]
fn from_env_concurrent_is_per_request_and_concurrent() {
    let server = LoopbackServer::start(100);
    let env = LoopbackEnv {
        url: server.addr.clone(),
        key: "test-service-key".to_string(),
    };
    let store = PostgrestStore::from_env_concurrent(&env).unwrap();
    assert!(store.is_per_request_transport());
    let spec = SelectSpec::new().columns("id").limit(1);
    let ok_count = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..3)
            .map(|_| {
                let store = &store;
                let spec = &spec;
                scope.spawn(move || store.select_rows("trades", spec).is_ok())
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().unwrap())
            .filter(|ok| *ok)
            .count()
    });
    assert_eq!(ok_count, 3);
    let peak = server.state().peak.load(Ordering::SeqCst);
    assert!(peak >= 2 && peak <= 3, "from_env_concurrent peak={}", peak);
}

