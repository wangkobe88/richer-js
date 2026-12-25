//! `richer_supabase::curl_transport::parse_curl_stdout` / `run_curl_raw`
//! regression tests for M4 QA N15 (1xx interim blocks, redirect without
//! Location, HTTP 101). Zero external network: raw TCP loopback only.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, Ordering};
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
