//! `richer_supabase::curl_transport::parse_curl_stdout` / `run_curl_raw`
//! regression tests for M4 QA N15 (1xx interim blocks, redirect without
//! Location, HTTP 101). Zero external network: raw TCP loopback only.

use std::io::{Read, Write};
use std::net::TcpListener;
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

    // Non-redirect 3xx statuses are final as-is (curl -L does not follow).
    for (code, raw) in [
        (300u16, b"HTTP/1.1 300 Multiple Choices\r\nContent-Length: 3\r\n\r\nabc".to_vec()),
        (304u16, b"HTTP/1.1 304 Not Modified\r\nContent-Length: 0\r\n\r\n".to_vec()),
    ] {
        let (status, _headers, body) = parse_curl_stdout(raw).expect("3xx non-followed final");
        assert_eq!(status, code);
        if code == 300 {
            assert_eq!(body, b"abc");
        }
    }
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
