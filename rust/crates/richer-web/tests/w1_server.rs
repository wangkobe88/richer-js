//! Local loopback TCP adapter tests for `richer_web::server::Server` (no
//! external network; ephemeral 127.0.0.1 port).

mod support;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use richer_core::time::FixedClock;
use richer_web::app::{WebApp, WebAppState};
use richer_web::config::WebEnv;
use richer_web::db::FakeDb;
use richer_web::fs::{RealFs, WebRoots};
use richer_web::logger::MemoryLogger;
use richer_web::server::Server;
use richer_web::time_fmt::WebClock;

const FIXED_MS: i64 = 1_798_156_800_000;

struct TestServer {
    addr: std::net::SocketAddr,
    stop: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

impl TestServer {
    fn start(env: WebEnv, limit: Option<usize>) -> Self {
        let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(FIXED_MS));
        let logger = Arc::new(MemoryLogger::new());
        let mut state = WebAppState::new(
            clock,
            env,
            Arc::new(FakeDb::new()),
            Arc::new(RealFs),
            logger,
            WebRoots::default_repo_root(),
        );
        if let Some(l) = limit {
            state = state.with_body_limit(l);
        }
        let app = Arc::new(WebApp::new(state));
        let server = Server::bind("127.0.0.1", 0, app).expect("bind");
        let addr = server.local_addr();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_clone = stop.clone();
        let handle = thread::spawn(move || {
            let _ = server.serve_until(stop_clone);
        });
        Self {
            addr,
            stop,
            handle: Some(handle),
        }
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

#[derive(Debug)]
struct RawResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl RawResponse {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    fn header_values(&self, name: &str) -> Vec<&str> {
        self.headers
            .iter()
            .filter(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
            .collect()
    }
}

fn send_raw(addr: std::net::SocketAddr, request: &str) -> TcpStream {
    let mut stream = TcpStream::connect(addr).expect("connect");
    stream.set_read_timeout(Some(Duration::from_secs(5))).expect("timeout");
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .expect("timeout");
    stream.write_all(request.as_bytes()).expect("write");
    stream.flush().expect("flush");
    stream
}

fn read_response(reader: &mut BufReader<TcpStream>, head_only: bool) -> RawResponse {
    let mut line = String::new();
    reader.read_line(&mut line).expect("status line");
    let status = line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .expect("status code");
    let mut headers = Vec::new();
    loop {
        let mut h = String::new();
        reader.read_line(&mut h).expect("header line");
        let trimmed = h.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some(idx) = trimmed.find(':') {
            headers.push((
                trimmed[..idx].trim().to_string(),
                trimmed[idx + 1..].trim().to_string(),
            ));
        }
    }
    let cl = headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
        .and_then(|(_, v)| v.parse::<usize>().ok());
    let no_body = head_only || status == 204 || status == 304;
    let body = if no_body {
        Vec::new()
    } else if let Some(len) = cl {
        let mut buf = vec![0u8; len];
        reader.read_exact(&mut buf).expect("body");
        buf
    } else {
        Vec::new()
    };
    RawResponse {
        status,
        headers,
        body,
    }
}

fn fixture_env(with_token: bool) -> WebEnv {
    let mut env = WebEnv::new();
    env.insert("SUPABASE_URL", "http://127.0.0.1:9");
    env.insert("SUPABASE_ANON_KEY", "anon-key");
    env.insert("SUPABASE_SERVICE_KEY", "svc-key");
    if with_token {
        env.insert("API_TOKEN", "T");
    }
    env
}


fn send_http(
    addr: std::net::SocketAddr,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &[u8],
) -> RawResponse {
    let mut head = format!(
        "{} {} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n",
        method, path
    );
    let mut has_len = false;
    for (k, v) in headers {
        if k.eq_ignore_ascii_case("content-length") {
            has_len = true;
        }
        head.push_str(&format!("{}: {}\r\n", k, v));
    }
    if !has_len && !body.is_empty() {
        head.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    head.push_str("\r\n");
    let mut bytes = head.into_bytes();
    bytes.extend_from_slice(body);
    let mut stream = TcpStream::connect(addr).expect("connect");
    stream.set_read_timeout(Some(Duration::from_secs(10))).expect("timeout");
    stream.set_write_timeout(Some(Duration::from_secs(10))).expect("timeout");
    stream.write_all(&bytes).expect("write");
    stream.flush().expect("flush");
    let mut reader = BufReader::new(stream);
    read_response(&mut reader, method.eq_ignore_ascii_case("HEAD"))
}

#[test]
fn server_health_static_auth_head_options_keepalive() {
    let server = TestServer::start(fixture_env(true), None);
    let addr = server.addr;

    // 1) keep-alive connection: health with query token sets cookie
    let mut stream = send_raw(
        addr,
        "GET /health?token=T HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n",
    );
    let mut reader = BufReader::new(stream.try_clone().expect("clone"));
    let r1 = read_response(&mut reader, false);
    assert_eq!(r1.status, 200);
    assert_eq!(r1.header("Content-Type"), Some("application/json; charset=utf-8"));
    assert_eq!(r1.header("Content-Length"), Some("76"));
    assert_eq!(r1.header("Vary"), Some("Origin"));
    assert_eq!(r1.header("Access-Control-Allow-Credentials"), Some("true"));
    assert_eq!(
        r1.header_values("Set-Cookie"),
        vec!["api_token=T; Max-Age=604800; Path=/; Expires=Fri, 01 Jan 2027 00:00:00 GMT; HttpOnly; SameSite=Strict"]
    );
    assert_eq!(
        String::from_utf8_lossy(&r1.body),
        "{\"status\":\"ok\",\"timestamp\":\"2026-12-25T00:00:00.000Z\",\"service\":\"richer-js\"}"
    );

    // 2) second request on the same connection using the cookie -> 404 JSON
    stream
        .write_all(
            b"GET /api/x HTTP/1.1\r\nHost: 127.0.0.1\r\nCookie: api_token=T\r\nConnection: close\r\n\r\n",
        )
        .expect("write 2");
    stream.flush().expect("flush 2");
    let r2 = read_response(&mut reader, false);
    assert_eq!(r2.status, 404);
    assert_eq!(
        String::from_utf8_lossy(&r2.body),
        "{\"success\":false,\"error\":\"Not found\"}"
    );
    drop(stream);

    // 3) static hit (authenticated via cookie) + headers
    let static_stream = send_raw(
        addr,
        "GET /static/js/simple-init.js HTTP/1.1\r\nHost: 127.0.0.1\r\nCookie: api_token=T\r\nConnection: close\r\n\r\n",
    );
    let mut static_reader = BufReader::new(static_stream.try_clone().expect("clone"));
    let r3 = read_response(&mut static_reader, false);
    assert_eq!(r3.status, 200);
    assert_eq!(r3.header("Content-Type"), Some("text/javascript; charset=utf-8"));
    assert_eq!(
        r3.header("Cache-Control"),
        Some("no-store, no-cache, must-revalidate, proxy-revalidate")
    );
    assert_eq!(r3.header("Pragma"), Some("no-cache"));
    assert_eq!(r3.header("Expires"), Some("0"));
    assert_eq!(r3.header("Content-Length"), Some("116"));
    let expected = std::fs::read(
        WebRoots::default_repo_root()
            .static_root
            .join("js/simple-init.js"),
    )
    .expect("static file");
    assert_eq!(r3.body, expected);
    let _ = static_stream;

    // 4) HEAD keeps Content-Length but sends no body
    let head_stream = send_raw(
        addr,
        "HEAD /health HTTP/1.1\r\nHost: 127.0.0.1\r\nCookie: api_token=T\r\nConnection: close\r\n\r\n",
    );
    let mut head_reader = BufReader::new(head_stream.try_clone().expect("clone"));
    let r4 = read_response(&mut head_reader, true);
    assert_eq!(r4.status, 200);
    assert_eq!(r4.header("Content-Length"), Some("76"));
    assert!(r4.body.is_empty());
    // ensure server closed after Connection: close
    let mut trailing = Vec::new();
    let _ = head_reader.read_to_end(&mut trailing);
    assert!(trailing.is_empty());
    let _ = head_stream;

    // 5) OPTIONS preflight short-circuits auth (no token) with 204
    let mut ok_origin_env = fixture_env(false);
    ok_origin_env.insert("ALLOWED_ORIGINS", "http://localhost:3000");
    let cors_server = TestServer::start(ok_origin_env, None);
    let opt_stream = send_raw(
        cors_server.addr,
        "OPTIONS /health HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: http://localhost:3000\r\nAccess-Control-Request-Method: POST\r\nConnection: close\r\n\r\n",
    );
    let mut opt_reader = BufReader::new(opt_stream.try_clone().expect("clone"));
    let r5 = read_response(&mut opt_reader, false);
    assert_eq!(r5.status, 204);
    assert_eq!(r5.header("Content-Length"), Some("0"));
    assert_eq!(r5.header("Access-Control-Allow-Origin"), Some("http://localhost:3000"));
    assert_eq!(r5.header("Access-Control-Allow-Credentials"), Some("true"));
    assert_eq!(
        r5.header("Vary"),
        Some("Origin, Access-Control-Request-Headers")
    );
    let _ = opt_stream;
}

#[test]
fn server_body_limit_invalid_json_and_chunked() {
    let server = TestServer::start(fixture_env(false), Some(10));

    // Too large via Content-Length (server drains body then responds 500)
    let body = "{\"a\":12345678}";
    let request = format!(
        "POST /api/nope HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body.len(),
        body
    );
    let s1 = send_raw(server.addr, &request);
    let mut rd1 = BufReader::new(s1.try_clone().expect("clone"));
    let r1 = read_response(&mut rd1, false);
    assert_eq!(r1.status, 500);
    assert_eq!(
        String::from_utf8_lossy(&r1.body),
        "{\"success\":false,\"error\":\"request entity too large\"}"
    );
    let _ = s1;

    // Valid small JSON -> passes parser then 404
    let ok_body = "{\"a\":1}";
    let ok_req = format!(
        "POST /api/nope HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        ok_body.len(),
        ok_body
    );
    let s2 = send_raw(server.addr, &ok_req);
    let mut rd2 = BufReader::new(s2.try_clone().expect("clone"));
    let r2 = read_response(&mut rd2, false);
    assert_eq!(r2.status, 404);
    let _ = s2;

    // Invalid JSON -> 500 with V8 message
    let bad_body = "{bad";
    let bad_req = format!(
        "POST /api/nope HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        bad_body.len(),
        bad_body
    );
    let s3 = send_raw(server.addr, &bad_req);
    let mut rd3 = BufReader::new(s3.try_clone().expect("clone"));
    let r3 = read_response(&mut rd3, false);
    assert_eq!(r3.status, 500);
    assert_eq!(
        String::from_utf8_lossy(&r3.body),
        "{\"success\":false,\"error\":\"Expected property name or '}' in JSON at position 1 (line 1 column 2)\"}"
    );
    let _ = s3;

    // Chunked body over limit -> 500 request entity too large
    let chunk = "e\r\n{\"a\":12345678}\r\n0\r\n\r\n";
    let chunk_req = format!(
        "POST /api/nope HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{}",
        chunk
    );
    let s4 = send_raw(server.addr, &chunk_req);
    let mut rd4 = BufReader::new(s4.try_clone().expect("clone"));
    let r4 = read_response(&mut rd4, false);
    assert_eq!(r4.status, 500);
    assert_eq!(
        String::from_utf8_lossy(&r4.body),
        "{\"success\":false,\"error\":\"request entity too large\"}"
    );
    let _ = s4;

    // Malformed request line -> 400
    let s5 = send_raw(server.addr, "BADREQUEST\r\n\r\n");
    let mut rd5 = BufReader::new(s5);
    let mut status_line = String::new();
    rd5.read_line(&mut status_line).expect("status");
    assert!(status_line.starts_with("HTTP/1.1 400 "), "got {status_line}");
}


#[test]
fn server_qa_regressions_b1_b4() {
    let server = TestServer::start(fixture_env(false), None);
    let addr = server.addr;

    // B1: unsatisfiable range preserves send headers + 500 error middleware body
    let r1 = send_http(addr, "GET", "/static/css/style.css", &[("range", "bytes=999999-")], b"");
    assert_eq!(r1.status, 500);
    assert_eq!(r1.header("Content-Type"), Some("text/css; charset=utf-8"));
    assert_eq!(r1.header("Content-Range"), Some("bytes */15502"));
    assert_eq!(r1.header("Content-Length"), Some("49"));
    assert_eq!(
        String::from_utf8_lossy(&r1.body),
        "{\"success\":false,\"error\":\"Range Not Satisfiable\"}"
    );

    // B1: invalid range syntax -> 500 Range Not Satisfiable (not 200)
    let r1b = send_http(addr, "GET", "/static/css/style.css", &[("range", "bytes=abc")], b"");
    assert_eq!(r1b.status, 500);
    assert_eq!(r1b.header("Content-Range"), Some("bytes */15502"));
    assert_eq!(
        String::from_utf8_lossy(&r1b.body),
        "{\"success\":false,\"error\":\"Range Not Satisfiable\"}"
    );

    // B2: V8 token context message via HTTP
    let r2 = send_http(
        addr,
        "POST",
        "/api/nope",
        &[("content-type", "application/json")],
        b"{\"a\":1,\"b\":x}",
    );
    assert_eq!(r2.status, 500);
    assert_eq!(
        String::from_utf8_lossy(&r2.body),
        "{\"success\":false,\"error\":\"Unexpected token 'x', \\\"{\\\"a\\\":1,\\\"b\\\":x}\\\" is not valid JSON\"}"
    );

    // B3: +json is skipped (404); UTF-8 BOM JSON parses
    let r3 = send_http(
        addr,
        "POST",
        "/api/nope",
        &[("content-type", "application/vnd.api+json")],
        b"{bad",
    );
    assert_eq!(r3.status, 404);
    let mut bom = vec![0xEF, 0xBB, 0xBF];
    bom.extend_from_slice(b"{\"a\":1}");
    let r3b = send_http(
        addr,
        "POST",
        "/api/nope",
        &[("content-type", "application/json")],
        &bom,
    );
    assert_eq!(r3b.status, 404);

    // B3: urlencoded 1001 params
    let form: String = (0..1001).map(|i| format!("k{i}=1")).collect::<Vec<_>>().join("&");
    let r3c = send_http(
        addr,
        "POST",
        "/api/nope",
        &[("content-type", "application/x-www-form-urlencoded")],
        form.as_bytes(),
    );
    assert_eq!(r3c.status, 500);
    assert_eq!(
        String::from_utf8_lossy(&r3c.body),
        "{\"success\":false,\"error\":\"too many parameters\"}"
    );

    // B4: gzip body decompressed
    let gz = support::decode_base64("H4sIAAAAAAAAE6tWSlSyMqwFAK+sG1YHAAAA").expect("gz");
    let r4 = send_http(
        addr,
        "POST",
        "/api/nope",
        &[("content-type", "application/json"), ("content-encoding", "gzip")],
        &gz,
    );
    assert_eq!(r4.status, 404);

    // B4: UTF-16LE JSON
    let mut utf16le = vec![0xFF, 0xFE];
    for unit in "{\"a\":1}".encode_utf16() {
        utf16le.extend_from_slice(&unit.to_le_bytes());
    }
    let r4b = send_http(
        addr,
        "POST",
        "/api/nope",
        &[("content-type", "application/json; charset=utf-16le")],
        &utf16le,
    );
    assert_eq!(r4b.status, 404);

    // B4: extreme JSON number accepted as JS Infinity
    let r4c = send_http(
        addr,
        "POST",
        "/api/nope",
        &[("content-type", "application/json")],
        b"{\"a\":1e400}",
    );
    assert_eq!(r4c.status, 404);

    // R2-B1a: page res.sendFile Range 206 / unsat 500
    let p206 = send_http(addr, "GET", "/experiments", &[("range", "bytes=0-9")], b"");
    assert_eq!(p206.status, 206);
    assert_eq!(p206.header("Content-Range"), Some("bytes 0-9/19131"));
    assert_eq!(p206.header("Content-Length"), Some("10"));
    assert_eq!(p206.body, b"<!DOCTYPE ");
    let p500 = send_http(addr, "GET", "/experiments", &[("range", "bytes=999999-")], b"");
    assert_eq!(p500.status, 500);
    assert_eq!(p500.header("Content-Range"), Some("bytes */19131"));
    assert_eq!(
        String::from_utf8_lossy(&p500.body),
        "{\"success\":false,\"error\":\"Range Not Satisfiable\"}"
    );

    // R2-B1b: static empty If-Range -> Range honored
    let ir = send_http(
        addr,
        "GET",
        "/static/css/style.css",
        &[("range", "bytes=0-1"), ("if-range", "")],
        b"",
    );
    assert_eq!(ir.status, 206);
    assert_eq!(ir.header("Content-Range"), Some("bytes 0-1/15502"));

    // R2-B1c: PNG unsatisfiable Range preserves send charset suffix
    let png = send_http(
        addr,
        "GET",
        "/static/bsc-logo.png",
        &[("range", "bytes=999999999-")],
        b"",
    );
    assert_eq!(png.status, 500);
    assert_eq!(png.header("Content-Type"), Some("image/png; charset=utf-8"));
    assert_eq!(png.header("Content-Range"), Some("bytes */104712"));

    // R2-B4c: empty Content-Encoding treated as identity
    let empty_ce = send_http(
        addr,
        "POST",
        "/api/nope",
        &[("content-type", "application/json"), ("content-encoding", "")],
        b"{\"a\":1}",
    );
    assert_eq!(empty_ce.status, 404);

    // R3-B1: INM takes precedence over IMS on pages and static
    let p_inm_ims = send_http(
        addr,
        "GET",
        "/experiments",
        &[("if-none-match", "*"), ("if-modified-since", "Wed, 21 Oct 2015 07:28:00 GMT")],
        b"",
    );
    assert_eq!(p_inm_ims.status, 304);
    assert!(p_inm_ims.body.is_empty());
    let s_inm_ims_range = send_http(
        addr,
        "GET",
        "/static/css/style.css",
        &[
            ("if-none-match", "*"),
            ("if-modified-since", "Wed, 21 Oct 2015 07:28:00 GMT"),
            ("range", "bytes=0-1"),
        ],
        b"",
    );
    assert_eq!(s_inm_ims_range.status, 304);
    assert!(s_inm_ims_range.body.is_empty());

    // R3-B2: static If-Match / If-Unmodified-Since preconditions -> 500
    for (name, value) in [
        ("if-match", "*"),
        ("if-match", "W/\"nope\""),
        ("if-unmodified-since", "Wed, 21 Oct 2015 07:28:00 GMT"),
        ("if-unmodified-since", "Wed, 21 Oct 2099 07:28:00 GMT"),
    ] {
        let r = send_http(addr, "GET", "/static/css/style.css", &[(name, value)], b"");
        assert_eq!(r.status, 500, "{name}={value}");
        assert_eq!(r.header("Content-Type"), Some("text/css; charset=utf-8"));
        assert_eq!(r.header("Content-Length"), Some("47"));
        assert_eq!(
            String::from_utf8_lossy(&r.body),
            "{\"success\":false,\"error\":\"Precondition Failed\"}"
        );
    }
    let empty_match = send_http(addr, "GET", "/static/css/style.css", &[("if-match", "")], b"");
    assert_eq!(empty_match.status, 200);
    let garbage_ius = send_http(
        addr,
        "GET",
        "/static/css/style.css",
        &[("if-unmodified-since", "garbage")],
        b"",
    );
    assert_eq!(garbage_ius.status, 200);
}
