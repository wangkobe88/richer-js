//! `richer_supabase::curl_transport::parse_curl_stdout` / `run_curl_raw`
//! regression tests for M4 QA N15 (1xx interim blocks, redirect without
//! Location, HTTP 101). Zero external network: raw TCP loopback only.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use richer_supabase::curl_transport::{
    check_curl_available, parse_curl_stdout, run_curl_raw,
};
use richer_supabase::HttpRequest;

#[test]
fn parse_skips_all_1xx_interim_blocks_until_final_response() {
    let raw = b"HTTP/1.1 100 Continue\r\nX-Interim: 100\r\n\r\n\
HTTP/1.1 102 Processing\r\nX-Interim: 102\r\n\r\n\
HTTP/1.1 103 Early Hints\r\nLink: </app.js>\r\n\r\n\
HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 2\r\n\r\nok"
        .to_vec();
    let (status, headers, body) = parse_curl_stdout(raw).expect("102/103 then 200 must parse");
    assert_eq!(status, 200);
    assert_eq!(body, b"ok");
    assert!(headers
        .iter()
        .any(|(k, v)| k == "content-type" && v == "text/plain"));
    assert!(
        !headers.iter().any(|(k, _)| k == "x-interim"),
        "interim headers must not leak into final response: {headers:?}"
    );

    // 100 + 200 with LF line endings (existing behavior preserved).
    let lf = b"HTTP/1.1 100 Continue\n\nHTTP/1.1 200 OK\nX-Test: a\n\nbody".to_vec();
    let (status, headers, body) = parse_curl_stdout(lf).expect("100 then 200 (LF)");
    assert_eq!(status, 200);
    assert_eq!(body, b"body");
    assert!(headers.iter().any(|(k, v)| k == "x-test" && v == "a"));
}

#[test]
fn parse_returns_redirect_without_location_as_final_response() {
    let raw = b"HTTP/1.1 302 Found\r\nContent-Length: 3\r\n\r\nabc".to_vec();
    let (status, headers, body) = parse_curl_stdout(raw).expect("302 without Location is final");
    assert_eq!(status, 302);
    assert_eq!(body, b"abc");
    assert!(headers.iter().any(|(k, v)| k == "content-length" && v == "3"));

    let empty_loc = b"HTTP/1.1 302 Found\r\nLocation: \r\nContent-Length: 3\r\n\r\nabc".to_vec();
    let (status, headers, body) =
        parse_curl_stdout(empty_loc).expect("302 with empty Location is final");
    assert_eq!(status, 302);
    assert_eq!(body, b"abc");
    assert!(headers.iter().any(|(k, v)| k == "location" && v.is_empty()));

    // Any 3xx without/empty Location is final as-is: curl 8.9.1 `-L` only
    // follows 3xx codes that carry a non-empty Location header.
    for raw in [
        b"HTTP/1.1 300 Multiple Choices\r\nContent-Length: 3\r\n\r\nabc".to_vec(),
        b"HTTP/1.1 304 Not Modified\r\nContent-Length: 0\r\n\r\n".to_vec(),
        b"HTTP/1.1 305 Use Proxy\r\nContent-Length: 3\r\n\r\nabc".to_vec(),
        b"HTTP/1.1 306 Switch Proxy\r\nContent-Length: 3\r\n\r\nabc".to_vec(),
        b"HTTP/1.1 308 Permanent Redirect\r\nContent-Length: 3\r\n\r\nabc".to_vec(),
        b"HTTP/1.1 399 Unknown\r\nContent-Length: 3\r\n\r\nabc".to_vec(),
    ] {
        let expected = raw
            .split(|&b| b == b' ')
            .nth(1)
            .and_then(|s| std::str::from_utf8(s).ok())
            .and_then(|s| s.parse::<u16>().ok())
            .expect("test status code");
        let has_body = !raw.ends_with(b"\r\n\r\n");
        let (status, _headers, body) = parse_curl_stdout(raw).expect("3xx no-Location final");
        assert_eq!(status, expected);
        assert_eq!(body, if has_body { b"abc".to_vec() } else { Vec::new() });
    }

    // Empty and whitespace-only Location values are not followed either.
    for code in [300u16, 304, 305, 306, 308, 399] {
        for loc in ["Location: ", "Location:    "] {
            let raw = format!(
                "HTTP/1.1 {code} X\r\n{loc}\r\nContent-Length: 3\r\n\r\nabc"
            )
            .into_bytes();
            let (status, headers, body) =
                parse_curl_stdout(raw).expect("3xx empty Location is final");
            assert_eq!(status, code);
            assert_eq!(body, b"abc");
            assert!(headers.iter().any(|(k, v)| k == "location" && v.is_empty()));
        }
    }
}

#[test]
fn parse_follows_any_3xx_with_location_until_final_response() {
    // curl 8.9.1 `-L` follows arbitrary 3xx with a non-empty Location
    // (measured 300..=308 and 399), not just 301/302/303/307/308.
    for code in [300u16, 301, 302, 303, 304, 305, 306, 307, 308, 399] {
        let loc_header = if code == 300 { "LoCaTiOn" } else { "Location" };
        let raw = format!(
            "HTTP/1.1 {code} X\r\n{loc_header}: /next\r\nContent-Length: 0\r\n\r\n\
HTTP/1.1 200 OK\r\nX-Final: yes\r\nContent-Length: 2\r\n\r\nok"
        )
        .into_bytes();
        let (status, headers, body) =
            parse_curl_stdout(raw).unwrap_or_else(|e| panic!("{code}+Location: {e}"));
        assert_eq!(status, 200, "{code}+Location must follow to 200");
        assert_eq!(body, b"ok", "{code}+Location");
        assert!(
            !headers.iter().any(|(k, _)| k == "location"),
            "{code}+Location redirect headers must not leak"
        );
        assert!(headers.iter().any(|(k, v)| k == "x-final" && v == "yes"));
    }

    // Mixed multi-hop chain across non-standard 3xx codes.
    let chain = b"HTTP/1.1 300 Multiple Choices\r\nLocation: /a\r\n\r\n\
HTTP/1.1 304 Not Modified\r\nLocation: /b\r\n\r\n\
HTTP/1.1 399 Unknown\r\nLocation: /c\r\n\r\n\
HTTP/1.1 200 OK\r\nX-Final: yes\r\n\r\npayload"
        .to_vec();
    let (status, headers, body) = parse_curl_stdout(chain).expect("multi-hop 3xx chain");
    assert_eq!(status, 200);
    assert!(headers.iter().any(|(k, v)| k == "x-final" && v == "yes"));
    assert_eq!(body, b"payload");
}

#[test]
fn parse_follows_redirect_blocks_with_location_and_keeps_final_body() {
    let raw = b"HTTP/1.1 301 Moved Permanently\r\nLocation: /a\r\n\r\n\
HTTP/1.1 302 Found\r\nLocation: /b\r\n\r\n\
HTTP/1.1 200 OK\r\nX-Final: yes\r\n\r\nHTTP/1.1 500 Fake Body\r\n\r\npayload"
        .to_vec();
    let (status, headers, body) = parse_curl_stdout(raw).expect("redirect chain");
    assert_eq!(status, 200);
    assert!(headers.iter().any(|(k, v)| k == "x-final" && v == "yes"));
    assert_eq!(body, b"HTTP/1.1 500 Fake Body\r\n\r\npayload");
}

#[test]
fn parse_rejects_101_and_malformed_or_incomplete_output() {
    let err = parse_curl_stdout(
        b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"
            .to_vec(),
    )
    .expect_err("101 must fail loud");
    assert!(err.contains("101"), "clear 101 diagnostic expected: {err}");

    // Interim-only / redirect-only output (no final block) must not become 500.
    for raw in [
        b"HTTP/1.1 103 Early Hints\r\n\r\n".to_vec(),
        b"HTTP/1.1 302 Found\r\nLocation: /next\r\n\r\n".to_vec(),
        b"HTTP/1.1 300 Multiple Choices\r\nLocation: /next\r\n\r\n".to_vec(),
        b"HTTP/1.1 304 Not Modified\r\nLocation: /next\r\n\r\n".to_vec(),
        b"HTTP/1.1 399 Unknown\r\nLocation: /next\r\n\r\n".to_vec(),
        b"HTTP/1.1 200 OK\r\nX-Test: no-terminator".to_vec(),
        b"".to_vec(),
        b"not-http\r\n\r\nbody".to_vec(),
        b"HTTP/1.1\r\n\r\n".to_vec(),
    ] {
        assert!(
            parse_curl_stdout(raw.clone()).is_err(),
            "malformed/incomplete output must error: {:?}",
            String::from_utf8_lossy(&raw)
        );
    }
}

#[test]
fn parse_preserves_normal_200_4xx_5xx_and_http_prefixed_body() {
    for (raw, expected_status, expected_body) in [
        (
            b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}".to_vec(),
            200u16,
            b"{}".to_vec(),
        ),
        (
            b"HTTP/1.1 404 Not Found\r\nX: 1\r\n\r\nmissing".to_vec(),
            404u16,
            b"missing".to_vec(),
        ),
        (
            b"HTTP/1.1 500 Internal Server Error\r\n\r\nHTTP/1.1 200 Fake\r\n\r\nbody".to_vec(),
            500u16,
            b"HTTP/1.1 200 Fake\r\n\r\nbody".to_vec(),
        ),
        (
            b"HTTP/1.1 206 Partial Content\nContent-Range: */7\n\n[]".to_vec(),
            206u16,
            b"[]".to_vec(),
        ),
    ] {
        let (status, _headers, body) = parse_curl_stdout(raw).expect("normal response");
        assert_eq!(status, expected_status);
        assert_eq!(body, expected_body);
    }
}

// ───────────────────── real curl loopback (raw TCP server) ─────────────────────

/// Serve `responses` in order on raw TCP loopback; returns (URL, handle with
/// captured request lines). One response per accepted connection (combined
/// interim + final responses are a single connection).
fn serve_raw(
    responses: Vec<Vec<u8>>,
) -> (String, thread::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
    let addr = listener.local_addr().expect("addr");
    let handle = thread::spawn(move || {
        let mut request_lines = Vec::new();
        for response in responses {
            let (mut stream, _) = listener.accept().expect("accept");
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .expect("timeout");
            let mut buf = Vec::new();
            let mut tmp = [0u8; 1024];
            loop {
                let n = stream.read(&mut tmp).expect("read request");
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&tmp[..n]);
                if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
            }
            let head = String::from_utf8_lossy(&buf);
            request_lines.push(head.lines().next().unwrap_or("").to_string());
            stream.write_all(&response).expect("write response");
            let _ = stream.flush();
        }
        request_lines
    });
    (format!("http://127.0.0.1:{}/start", addr.port()), handle)
}

fn get_req(url: String) -> HttpRequest {
    HttpRequest {
        method: "GET".to_string(),
        url,
        headers: vec![],
        body: None,
        timeout_ms: 3000,
    }
}

#[test]
fn curl_loopback_102_103_and_100_then_200() {
    check_curl_available().expect("system curl required");
    let cases: Vec<(&str, Vec<u8>)> = vec![
        (
            "102+200",
            b"HTTP/1.1 102 Processing\r\nX-Interim: 102\r\n\r\n\
HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"
                .to_vec(),
        ),
        (
            "103+200",
            b"HTTP/1.1 103 Early Hints\r\nLink: </x>\r\n\r\n\
HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"
                .to_vec(),
        ),
        (
            "100+200",
            b"HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"
                .to_vec(),
        ),
    ];
    for (label, response) in cases {
        let (url, server) = serve_raw(vec![response]);
        let resp = run_curl_raw(&get_req(url), 3000)
            .unwrap_or_else(|e| panic!("{label}: run_curl_raw failed: {e}"));
        assert_eq!(resp.status, 200, "{label}");
        assert_eq!(resp.body_string(), "ok", "{label}");
        let reqs = server.join().expect("server join");
        assert_eq!(reqs.len(), 1, "{label}: one connection expected");
        assert!(reqs[0].starts_with("GET /start "), "{label}: {}", reqs[0]);
    }
}

#[test]
fn curl_loopback_302_without_location_is_returned_as_final() {
    check_curl_available().expect("system curl required");
    let (url, server) = serve_raw(vec![
        b"HTTP/1.1 302 Found\r\nContent-Length: 3\r\n\r\nabc".to_vec(),
    ]);
    let resp = run_curl_raw(&get_req(url), 3000).expect("302 no Location should parse");
    assert_eq!(resp.status, 302);
    assert_eq!(resp.body_string(), "abc");
    let reqs = server.join().expect("server join");
    assert_eq!(reqs.len(), 1, "curl -L must not follow 302 without Location");
}

#[test]
fn curl_loopback_302_with_location_follows_to_200() {
    check_curl_available().expect("system curl required");
    let (url, server) = serve_raw(vec![
        b"HTTP/1.1 302 Found\r\nLocation: /next\r\nContent-Length: 0\r\n\r\n".to_vec(),
        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok".to_vec(),
    ]);
    let resp = run_curl_raw(&get_req(url), 3000).expect("redirect chain should parse");
    assert_eq!(resp.status, 200);
    assert_eq!(resp.body_string(), "ok");
    let reqs = server.join().expect("server join");
    assert_eq!(reqs.len(), 2, "curl -L must follow Location");
    assert!(reqs[0].starts_with("GET /start "), "{}", reqs[0]);
    assert!(reqs[1].starts_with("GET /next "), "{}", reqs[1]);
}

#[test]
fn curl_loopback_any_3xx_with_location_follows_to_200() {
    check_curl_available().expect("system curl required");
    for code in [300u16, 304, 305, 306, 308, 399] {
        let (url, server) = serve_raw(vec![
            format!("HTTP/1.1 {code} X\r\nLocation: /next\r\nContent-Length: 0\r\n\r\n")
                .into_bytes(),
            b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok".to_vec(),
        ]);
        let resp = run_curl_raw(&get_req(url), 3000)
            .unwrap_or_else(|e| panic!("{code}+Location: run_curl_raw failed: {e}"));
        assert_eq!(resp.status, 200, "{code}+Location must follow to 200");
        assert_eq!(resp.body_string(), "ok", "{code}+Location");
        let reqs = server.join().expect("server join");
        assert_eq!(reqs.len(), 2, "{code}+Location: curl -L must follow");
        assert!(reqs[0].starts_with("GET /start "), "{code}: {}", reqs[0]);
        assert!(reqs[1].starts_with("GET /next "), "{code}: {}", reqs[1]);
    }
}

#[test]
fn curl_loopback_any_3xx_without_or_empty_location_is_final() {
    check_curl_available().expect("system curl required");
    for code in [300u16, 304, 305, 306, 308, 399] {
        for (label, loc) in [("no-location", None), ("empty-location", Some(""))] {
            let header = match loc {
                Some(v) => format!("Location: {v}\r\n"),
                None => String::new(),
            };
            // HTTP 304 never carries a body; curl omits it from stdout.
            let expected_body = if code == 304 { "" } else { "abc" };
            let raw = if code == 304 {
                format!("HTTP/1.1 {code} X\r\n{header}Content-Length: 0\r\n\r\n").into_bytes()
            } else {
                format!("HTTP/1.1 {code} X\r\n{header}Content-Length: 3\r\n\r\nabc").into_bytes()
            };
            let (url, server) = serve_raw(vec![raw]);
            let resp = run_curl_raw(&get_req(url), 3000)
                .unwrap_or_else(|e| panic!("{code} {label}: run_curl_raw failed: {e}"));
            assert_eq!(resp.status, code, "{code} {label} must be final");
            assert_eq!(resp.body_string(), expected_body, "{code} {label}");
            let reqs = server.join().expect("server join");
            assert_eq!(reqs.len(), 1, "{code} {label}: curl -L must not follow");
        }
    }
}

#[test]
fn curl_loopback_multi_hop_3xx_chain_follows_to_200() {
    check_curl_available().expect("system curl required");
    let (url, server) = serve_raw(vec![
        b"HTTP/1.1 300 Multiple Choices\r\nLocation: /a\r\nContent-Length: 0\r\n\r\n".to_vec(),
        b"HTTP/1.1 304 Not Modified\r\nLocation: /b\r\nContent-Length: 0\r\n\r\n".to_vec(),
        b"HTTP/1.1 399 Unknown\r\nLocation: /c\r\nContent-Length: 0\r\n\r\n".to_vec(),
        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok".to_vec(),
    ]);
    let resp = run_curl_raw(&get_req(url), 3000).expect("multi-hop 3xx chain should parse");
    assert_eq!(resp.status, 200);
    assert_eq!(resp.body_string(), "ok");
    let reqs = server.join().expect("server join");
    assert_eq!(reqs.len(), 4, "all three redirect hops must be followed");
    assert!(reqs[0].starts_with("GET /start "), "{}", reqs[0]);
    assert!(reqs[1].starts_with("GET /a "), "{}", reqs[1]);
    assert!(reqs[2].starts_with("GET /b "), "{}", reqs[2]);
    assert!(reqs[3].starts_with("GET /c "), "{}", reqs[3]);
}

#[test]
fn curl_loopback_redirect_loop_fails_loud_at_curl_cap() {
    check_curl_available().expect("system curl required");
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
    let addr = listener.local_addr().expect("addr");
    listener.set_nonblocking(true).expect("nonblocking");
    let stop = Arc::new(AtomicBool::new(false));
    let stop_server = Arc::clone(&stop);
    let server = thread::spawn(move || {
        let mut count = 0usize;
        while !stop_server.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    // macOS: accepted sockets inherit O_NONBLOCK from a nonblocking
                    // listener. Clear it before any read (mirrors production
                    // richer-web/src/server.rs).
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
                    count += 1;
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 1024];
                    loop {
                        match stream.read(&mut tmp) {
                            Ok(0) => break,
                            Ok(n) => {
                                buf.extend_from_slice(&tmp[..n]);
                                if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                                    break;
                                }
                            }
                            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                            Err(_) => break,
                        }
                    }
                    if !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                        continue;
                    }
                    let _ = stream.write_all(
                        b"HTTP/1.1 300 Multiple Choices\r\nLocation: /loop\r\nContent-Length: 0\r\n\r\n",
                    );
                    let _ = stream.flush();
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(2));
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        count
    });
    let url = format!("http://127.0.0.1:{}/loop", addr.port());
    let err = run_curl_raw(&get_req(url), 5000).expect_err("redirect cap must fail loud");
    stop.store(true, Ordering::SeqCst);
    let count = server.join().expect("server join");
    assert!(err.contains("curl"), "curl cap diagnostic expected: {err}");
    assert!(count > 2, "expected multiple followed redirects, got {count}");
}

#[test]
fn curl_loopback_101_fails_loud() {
    check_curl_available().expect("system curl required");
    let (url, server) = serve_raw(vec![
        b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"
            .to_vec(),
    ]);
    let err = run_curl_raw(&get_req(url), 3000).expect_err("101 must fail");
    // Real curl 8.9.1 exits 52 (or a curl version could exit 0 and reach the
    // parser's explicit 101 rejection); either way error is loud and clear.
    assert!(
        err.contains("101") || err.contains("curl"),
        "101 diagnostic expected: {err}"
    );
    let reqs = server.join().expect("server join");
    assert_eq!(reqs.len(), 1);
}

// ───────────────────── run_curl_batch (one process, reused connection) ─────────────────────

use richer_supabase::curl_transport::{run_curl_batch, SafeCurlTransport};
use richer_supabase::curl_transport::RawHttpTransport;
use std::sync::Mutex;

#[derive(Debug, Clone)]
struct BatchSeen {
    conn_id: usize,
    line: String,
    headers: Vec<(String, String)>,
    body: String,
}

struct BatchServer {
    port: u16,
    seen: Arc<Mutex<Vec<BatchSeen>>>,
    conns: Arc<AtomicUsize>,
    stop: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

impl BatchServer {
    fn start(mode: &'static str) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let port = listener.local_addr().expect("addr").port();
        listener.set_nonblocking(true).expect("nonblocking");
        let seen = Arc::new(Mutex::new(Vec::new()));
        let conns = Arc::new(AtomicUsize::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let seen_s = seen.clone();
        let conns_s = conns.clone();
        let stop_s = stop.clone();
        let handle = thread::spawn(move || {
            while !stop_s.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let cid = conns_s.fetch_add(1, Ordering::SeqCst) + 1;
                        let seen_c = seen_s.clone();
                        let stop_c = stop_s.clone();
                        thread::spawn(move || handle_batch_conn(stream, cid, seen_c, stop_c, mode));
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(2));
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        });
        Self {
            port,
            seen,
            conns,
            stop,
            handle: Some(handle),
        }
    }
    fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{}", self.port, path)
    }
    fn request(&self, method: &str, path: &str, headers: Vec<(&str, &str)>, body: Option<&str>) -> HttpRequest {
        HttpRequest {
            method: method.to_string(),
            url: self.url(path),
            headers: headers
                .into_iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            body: body.map(|s| s.to_string()),
            timeout_ms: 5000,
        }
    }
}

impl Drop for BatchServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

fn handle_batch_conn(
    mut stream: std::net::TcpStream,
    cid: usize,
    seen: Arc<Mutex<Vec<BatchSeen>>>,
    stop: Arc<AtomicBool>,
    mode: &'static str,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(250)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    let mut buf: Vec<u8> = Vec::new();
    let mut tmp = [0u8; 4096];
    loop {
        if stop.load(Ordering::SeqCst) {
            break;
        }
        // Extract one complete request if available.
        let parsed = loop {
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                let head = String::from_utf8_lossy(&buf[..pos]).to_string();
                let content_len = head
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
                if buf.len() >= pos + 4 + content_len {
                    let body = String::from_utf8_lossy(&buf[pos + 4..pos + 4 + content_len]).to_string();
                    let start = pos + 4 + content_len;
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
        let headers: Vec<(String, String)> = lines
            .filter_map(|l| {
                let (k, v) = l.split_once(':')?;
                Some((k.trim().to_ascii_lowercase(), v.trim().to_string()))
            })
            .collect();
        seen.lock().expect("seen lock").push(BatchSeen {
            conn_id: cid,
            line: line.clone(),
            headers: headers.clone(),
            body: body.clone(),
        });
        let path = line.split_whitespace().nth(1).unwrap_or("/");
        let (status_line, extra_headers, resp_body): (&str, &str, Vec<u8>) = match (mode, path) {
            ("errors", "/slow") => {
                thread::sleep(Duration::from_millis(1300));
                ("HTTP/1.1 200 OK", "", b"late".to_vec())
            }
            ("errors", "/500") => (
                "HTTP/1.1 500 Internal Server Error",
                "",
                b"{\"code\":\"XX000\",\"message\":\"boom\"}".to_vec(),
            ),
            ("keepalive", "/redir") => (
                "HTTP/1.1 302 Found",
                "Location: /final\r\n",
                Vec::new(),
            ),
            ("keepalive", "/final") => (
                "HTTP/1.1 200 OK",
                "X-Final: yes\r\n",
                b"final-body".to_vec(),
            ),
            (_, p) => {
                let payload = format!("resp:{}:{}", p, body);
                (
                    "HTTP/1.1 200 OK",
                    "X-Echo: 1\r\n",
                    payload.into_bytes(),
                )
            }
        };
        let head = format!(
            "{status_line}\r\n{extra_headers}Content-Type: text/plain\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n",
            resp_body.len()
        );
        if stream.write_all(head.as_bytes()).is_err() {
            break;
        }
        if stream.write_all(&resp_body).is_err() {
            break;
        }
        let _ = stream.flush();
    }
}

#[test]
fn run_curl_batch_reuses_one_connection_and_preserves_requests_and_responses() {
    check_curl_available().expect("system curl required");
    let server = BatchServer::start("keepalive");
    let r1 = server.request("POST", "/a", vec![("X-Test", "one"), ("apikey", "k1")], Some("{\"a\":1}"));
    let r2 = server.request("PATCH", "/b?x=1", vec![("apikey", "k1")], Some("{\"b\":2}"));
    let r3 = server.request("GET", "/c", vec![("apikey", "k1")], None);
    let r4 = server.request("GET", "/redir", vec![("apikey", "k1")], None);
    let r5 = server.request("HEAD", "/h", vec![("apikey", "k1")], Some("ignored-for-head"));
    let items: Vec<(&HttpRequest, u64)> = vec![(&r1, 5000), (&r2, 5000), (&r3, 5000), (&r4, 5000), (&r5, 5000)];
    let res = run_curl_batch(&items);
    assert_eq!(res.len(), 5, "one result per item");
    let ok = |i: usize| res[i].as_ref().unwrap_or_else(|e| panic!("item {i}: {e}"));
    let a = ok(0);
    assert_eq!(a.status, 200);
    assert_eq!(a.body, b"resp:/a:{\"a\":1}");
    assert_eq!(a.header("x-echo"), Some("1"));
    let b = ok(1);
    assert_eq!(b.status, 200);
    assert_eq!(b.body, b"resp:/b?x=1:{\"b\":2}");
    let c = ok(2);
    assert_eq!(c.body, b"resp:/c:");
    let d = ok(3);
    assert_eq!(d.status, 200, "redirect followed to /final");
    assert_eq!(d.body, b"final-body");
    assert_eq!(d.header("x-final"), Some("yes"));
    assert!(d.header("location").is_none(), "redirect block headers must not leak");
    let h = ok(4);
    assert_eq!(h.status, 200);
    assert!(h.body.is_empty(), "HEAD has no body");

    let conns = server.conns.load(Ordering::SeqCst);
    assert_eq!(conns, 1, "all transfers must share one TCP/TLS connection (connections={conns})");
    let seen = server.seen.lock().expect("seen").clone();
    // 5 items + one followed redirect = 6 requests on the single connection.
    assert_eq!(seen.len(), 6, "seen={:?}", seen);
    assert!(seen.iter().all(|s| s.conn_id == 1), "every request must be on connection 1: {:?}", seen);
    assert!(seen[0].line.starts_with("POST /a "), "{:?}", seen[0]);
    assert_eq!(seen[0].body, "{\"a\":1}");
    assert!(seen[0].headers.iter().any(|(k, v)| k == "x-test" && v == "one"));
    assert!(seen[0].headers.iter().any(|(k, v)| k == "apikey" && v == "k1"));
    assert!(seen[1].line.starts_with("PATCH /b?x=1 "), "{:?}", seen[1]);
    assert_eq!(seen[1].body, "{\"b\":2}");
    assert!(seen[2].line.starts_with("GET /c "), "{:?}", seen[2]);
    assert_eq!(seen[2].body, "");
    assert!(seen[3].line.starts_with("GET /redir "), "{:?}", seen[3]);
    assert!(seen[4].line.starts_with("GET /final "), "{:?}", seen[4]);
    assert!(seen[5].line.starts_with("HEAD /h "), "{:?}", seen[5]);
    assert_eq!(seen[5].body, "", "HEAD must not send a body");
}

#[test]
fn run_curl_batch_isolates_network_timeout_and_http_errors_per_item() {
    check_curl_available().expect("system curl required");
    let server = BatchServer::start("errors");
    // Reserve a port that is immediately closed -> connection refused.
    let dead_port = {
        let l = TcpListener::bind("127.0.0.1:0").expect("bind");        let p = l.local_addr().expect("addr").port();
        drop(l);
        p
    };
    let dead = HttpRequest {
        method: "GET".to_string(),
        url: format!("http://127.0.0.1:{dead_port}/dead"),
        headers: vec![],
        body: None,
        timeout_ms: 0,
    };
    let slow = server.request("GET", "/slow", vec![], None);
    let e500 = server.request("GET", "/500", vec![], None);
    let good = server.request("POST", "/ok", vec![], Some("after"));
    let items: Vec<(&HttpRequest, u64)> = vec![
        (&dead, 5000),
        (&slow, 250),
        (&e500, 5000),
        (&good, 5000),
    ];
    let res = run_curl_batch(&items);
    assert_eq!(res.len(), 4);
    match &res[0] {
        Err(e) => assert!(e.contains("curl") && e.contains("exit 7"), "dead port error: {e}"),
        Ok(r) => panic!("dead port must fail, got status {}", r.status),
    }
    match &res[1] {
        Err(e) => assert!(e.contains("请求超时") && e.contains("0.25"), "timeout error: {e}"),
        Ok(r) => panic!("slow request must time out, got status {}", r.status),
    }
    let five = res[2].as_ref().unwrap_or_else(|e| panic!("500 item transport failed: {e}"));
    assert_eq!(five.status, 500, "HTTP 500 is a valid response, not a transport error");
    assert_eq!(five.body, b"{\"code\":\"XX000\",\"message\":\"boom\"}");
    let ok = res[3].as_ref().unwrap_or_else(|e| panic!("item after failures: {e}"));
    assert_eq!(ok.status, 200);
    assert_eq!(ok.body, b"resp:/ok:after");
    // Item 3 was still sent (failures isolated). Item 1 timed out client-side.
    let seen = server.seen.lock().expect("seen").clone();
    assert!(seen.iter().any(|s| s.line.starts_with("GET /500 ")), "500 request seen: {:?}", seen);
    assert!(seen.iter().any(|s| s.line.starts_with("POST /ok ")), "post-failure request seen: {:?}", seen);
}

#[test]
fn run_curl_batch_single_item_and_empty_match_existing_semantics() {
    check_curl_available().expect("system curl required");
    let empty: Vec<(&HttpRequest, u64)> = Vec::new();
    assert!(run_curl_batch(&empty).is_empty());

    let server = BatchServer::start("keepalive");
    let req = server.request("PATCH", "/only", vec![("X-One", "1")], Some("{\"z\":9}"));
    let batch = run_curl_batch(&[(&req, 5000)]);
    assert_eq!(batch.len(), 1);
    let lone = run_curl_raw(&req, 5000).expect("single run_curl_raw");
    let batched = batch[0].as_ref().expect("single item batch");
    assert_eq!(batched.status, lone.status);
    assert_eq!(batched.headers, lone.headers);
    assert_eq!(batched.body, lone.body);
    assert_eq!(batched.body, b"resp:/only:{\"z\":9}");
    let seen = server.seen.lock().expect("seen").clone();
    assert_eq!(seen.len(), 2);
    assert!(seen[0].line.starts_with("PATCH /only ") && seen[0].body == "{\"z\":9}");
    assert!(seen[1].line.starts_with("PATCH /only ") && seen[1].body == "{\"z\":9}");
}

#[test]
fn safe_curl_transport_request_batch_uses_per_request_timeout_and_returns_in_order() {
    check_curl_available().expect("system curl required");
    let server = BatchServer::start("keepalive");
    let mut transport = SafeCurlTransport::new().with_timeout_ms(5000);
    let mut r1 = server.request("POST", "/x", vec![], Some("one"));
    r1.timeout_ms = 0; // falls back to transport default, like request()
    let r2 = server.request("GET", "/y", vec![], None);
    let res = transport.request_batch(&[r1, r2]);
    assert_eq!(res.len(), 2);
    assert_eq!(res[0].as_ref().expect("r1").body, b"resp:/x:one");
    assert_eq!(res[1].as_ref().expect("r2").body, b"resp:/y:");
}
