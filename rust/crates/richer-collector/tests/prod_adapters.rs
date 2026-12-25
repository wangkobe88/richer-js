//! M4 production adapter tests (zero external network / real keys).
//! Uses local loopback HTTP/WS servers and recorded protocol frames.

mod support;

use std::cell::RefCell;
use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use richer_collector::adapters::{
    build_curl_args, build_curl_config, write_curl_config_file, CurlRpc, HttpRpcProvider,
    JsonRpcTransport, RpcClient,
};
use richer_collector::collector_host::{
    CollectorRuntime, RuntimeDeps,
};
use richer_collector::config::{EnvConfig, Platform};
use richer_collector::external_market::external_market_watcher::WatcherWsClient;
use richer_collector::external_market::ankr_ws_client::{Timer, TimerAction};
use richer_collector::external_market::prod::{SimpleTimer, WatcherClientHandle};
use richer_collector::rpc::http_provider_factory;
use richer_collector::sender_resolver::{SenderResolver, SrProvider};
use richer_collector::sinks::{
    Callbacks, ChainRpc, Clock, FactorSink, LatencySink, Logger, NoopSleeper, RecordingLogger,
    SharedClock, Sleeper, TickHooks, TokenPoolSink, WsTransport,
};
use richer_collector::token_create_backfill::{
    backfill_missed_token_creates_with, BackfillConfig, BackfillOpts,
};
use richer_collector::topic0::*;
use richer_collector::types::TickRow;
use richer_collector::ws_protocol::{
    accept_key, build_handshake_request, encode_client_frame, encode_close_payload,
    encode_server_frame, find_header_end, validate_handshake_response, FrameReader, IncomingEvent,
    OPCODE_CONTINUATION, OPCODE_PING, OPCODE_TEXT,
};
use richer_collector::ws_transport::{
    check_openssl_available, openssl_s_client_args, parse_ws_url, ThreadedWsTransport,
    WsTransportConfig,
};
use richer_supabase::HttpRequest;
use serde_json::{json, Value};

use support::*;

// ───────────────────────────── helpers ─────────────────────────────

fn selector(sig: &str) -> String {
    let h = richer_collector::abi::keccak256_hex(sig.as_bytes());
    h[..10].to_string()
}

fn hex_u64(n: u64) -> String {
    format!("{:064x}", n)
}

fn word_addr(addr: &str) -> String {
    format!("{:0>64}", addr.trim_start_matches("0x").to_lowercase())
}

/// Read one HTTP request from a stream; returns (path, body value).
fn read_http_request(stream: &mut TcpStream) -> Result<(String, Value), String> {
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .map_err(|e| e.to_string())?;
    let mut buf: Vec<u8> = Vec::new();
    let mut tmp = [0u8; 2048];
    let head_end = loop {
        let n = stream.read(&mut tmp).map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("EOF before request header".into());
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some((end, sep)) = find_header_end(&buf) {
            break (end, sep);
        }
        if buf.len() > 128 * 1024 {
            return Err("request header too large".into());
        }
    };
    let head = String::from_utf8_lossy(&buf[..head_end.0]).to_string();
    let first = head.lines().next().unwrap_or("");
    let path = first
        .split_whitespace()
        .nth(1)
        .unwrap_or("")
        .to_string();
    let mut content_len = 0usize;
    for line in head.lines().skip(1) {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                content_len = v.trim().parse().unwrap_or(0);
            }
        }
    }
    let mut body = buf[head_end.0 + head_end.1..].to_vec();
    while body.len() < content_len {
        let n = stream.read(&mut tmp).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&tmp[..n]);
    }
    body.truncate(content_len);
    let val: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    Ok((path, val))
}

fn write_http_json(stream: &mut TcpStream, status: u16, body: &Value) {
    let text = body.to_string();
    let resp = format!(
        "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
        text.len()
    );
    let _ = stream.write_all(resp.as_bytes());
}

/// Loopback HTTP JSON-RPC server handling `expected` requests.
fn spawn_rpc_server<F>(
    expected: usize,
    handler: F,
) -> (String, thread::JoinHandle<Vec<(String, Value)>>)
where
    F: Fn(&str, &Value) -> Value + Send + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let handle = thread::spawn(move || {
        let mut seen = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(10);
        while seen.len() < expected && Instant::now() < deadline {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    if let Ok((path, req)) = read_http_request(&mut stream) {
                        let id = req.get("id").cloned().unwrap_or(json!(1));
                        let method = req.get("method").and_then(|m| m.as_str()).unwrap_or("");
                        let result = handler(method, &req);
                        let resp = if method.is_empty() {
                            result
                        } else {
                            json!({"jsonrpc":"2.0","id":id,"result":result})
                        };
                        write_http_json(&mut stream, 200, &resp);
                        seen.push((path, req));
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(5));
                }
                Err(_) => break,
            }
        }
        seen
    });
    (format!("http://127.0.0.1:{}/", addr.port()), handle)
}

fn read_ws_client_frame(stream: &mut TcpStream, reader: &mut FrameReader) -> Result<IncomingEvent, String> {
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut buf = [0u8; 4096];
    loop {
        if let Some(ev) = reader.next_event().map_err(|e| e.to_string())? {
            return Ok(ev);
        }
        if Instant::now() >= deadline {
            return Err("timeout waiting ws frame".into());
        }
        match stream.read(&mut buf) {
            Ok(0) => return Err("EOF waiting ws frame".into()),
            Ok(n) => reader.push(&buf[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut => {
                return Err("timeout io waiting ws frame".into());
            }
            Err(e) => return Err(format!("read ws frame: {e}")),
        }
    }
}

/// Accept a WebSocket client on loopback; returns (stream, path, reader with leftover bytes).
fn ws_accept(listener: &TcpListener) -> Result<(TcpStream, String, FrameReader), String> {
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut stream = loop {
        match listener.accept() {
            Ok((s, _)) => {
                s.set_nonblocking(false).map_err(|e| e.to_string())?;
                break s;
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if Instant::now() >= deadline {
                    return Err("accept timeout".into());
                }
                thread::sleep(Duration::from_millis(5));
            }
            Err(e) => return Err(format!("accept: {e}")),
        }
    };
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .map_err(|e| e.to_string())?;
    let mut buf: Vec<u8> = Vec::new();
    let mut tmp = [0u8; 2048];
    let (head_end, sep) = loop {
        let n = stream.read(&mut tmp).map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("EOF before handshake".into());
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(x) = find_header_end(&buf) {
            break x;
        }
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let mut lines = head.lines();
    let req_line = lines.next().unwrap_or("");
    let path = req_line.split_whitespace().nth(1).unwrap_or("").to_string();
    let mut key = String::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("sec-websocket-key") {
                key = v.trim().to_string();
            }
        }
    }
    if key.is_empty() {
        return Err("missing Sec-WebSocket-Key".into());
    }
    let accept = accept_key(&key);
    let resp = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
    );
    stream.write_all(resp.as_bytes()).map_err(|e| e.to_string())?;
    let mut reader = FrameReader::new(1 << 20);
    let leftover = &buf[head_end + sep..];
    if !leftover.is_empty() {
        reader.push(leftover);
    }
    Ok((stream, path, reader))
}

fn send_ws_text(stream: &mut TcpStream, text: &str) {
    let frame = encode_server_frame(true, OPCODE_TEXT, text.as_bytes());
    let _ = stream.write_all(&frame);
}

fn send_ws_json(stream: &mut TcpStream, v: &Value) {
    send_ws_text(stream, &v.to_string());
}

fn wait_until<F: FnMut() -> bool>(timeout_ms: u64, mut pred: F) -> bool {
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    while Instant::now() < deadline {
        if pred() {
            return true;
        }
        thread::sleep(Duration::from_millis(10));
    }
    pred()
}

// ───────────────────────────── ws protocol / transport ─────────────────────────────

#[test]
fn ws_protocol_sha1_accept_frames_and_validation() {
    let h = richer_collector::ws_protocol::sha1(b"abc");
    let hex: String = h.iter().map(|b| format!("{:02x}", b)).collect();
    assert_eq!(hex, "a9993e364706816aba3e25717850c26c9cd0d89d");
    assert_eq!(
        accept_key("dGhlIHNhbXBsZSBub25jZQ=="),
        "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
    );
    let req = build_handshake_request("rpc.ankr.com", "/bsc/ws/SECRETKEY", "abc==");
    assert!(req.starts_with("GET /bsc/ws/SECRETKEY HTTP/1.1\r\n"));
    assert!(req.contains("Sec-WebSocket-Key: abc=="));
    let accept = accept_key("abc==");
    let resp = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
    );
    let (hend, sep) = find_header_end(resp.as_bytes()).unwrap();
    let (code, _) = validate_handshake_response(&resp.as_bytes()[..hend], &accept).unwrap();
    assert_eq!(code, 101);
    assert_eq!(hend + sep, resp.len());
    let bad = resp.replace(&accept, "wrong");
    assert!(validate_handshake_response(bad.as_bytes(), &accept).is_err());

    // Client frames are masked; server frames (fragmented, extended length, control) decode.
    let mask = [1u8, 2, 3, 4];
    let frame = encode_client_frame(OPCODE_TEXT, b"hello", mask);
    assert_eq!(frame[0], 0x81);
    assert_eq!(frame[1] & 0x80, 0x80);
    assert_ne!(&frame[6..], b"hello");
    let mut r = FrameReader::new(1 << 20);
    r.push(&encode_server_frame(true, OPCODE_TEXT, "你好".as_bytes()));
    assert_eq!(r.next_event().unwrap(), Some(IncomingEvent::Text("你好".into())));
    r.push(&encode_server_frame(true, OPCODE_PING, b"p"));
    assert_eq!(r.next_event().unwrap(), Some(IncomingEvent::Ping(b"p".to_vec())));
    r.push(&encode_server_frame(false, OPCODE_TEXT, b"he"));
    assert_eq!(r.next_event().unwrap(), None);
    r.push(&encode_server_frame(true, OPCODE_CONTINUATION, b"llo"));
    assert_eq!(r.next_event().unwrap(), Some(IncomingEvent::Text("hello".into())));
    r.push(&encode_server_frame(
        true,
        0x8,
        &encode_close_payload(1000, "bye"),
    ));
    assert_eq!(
        r.next_event().unwrap(),
        Some(IncomingEvent::Close {
            code: Some(1000),
            reason: "bye".into()
        })
    );
    // malformed fragmented control frame -> Err
    let mut r2 = FrameReader::new(1024);
    r2.push(&[0x09, 0x00]);
    assert!(r2.next_event().is_err());
    // extended length (>65535)
    let big = vec![b'a'; 70000];
    let mut r3 = FrameReader::new(1_000_000);
    r3.push(&encode_server_frame(true, 0x2, &big));
    assert_eq!(r3.next_event().unwrap(), Some(IncomingEvent::Binary(big)));
}

#[test]
fn ws_url_security_and_openssl_args() {
    let p = parse_ws_url("wss://rpc.ankr.com/bsc/ws/SECRETKEY123").unwrap();
    assert!(p.tls);
    assert_eq!(p.host, "rpc.ankr.com");
    assert_eq!(p.port, 443);
    assert_eq!(p.host_header, "rpc.ankr.com");
    assert_eq!(p.path, "/bsc/ws/SECRETKEY123");
    let tcp = parse_ws_url("ws://127.0.0.1:8080/ws?a=1").unwrap();
    assert!(!tcp.tls);
    assert_eq!(tcp.port, 8080);
    assert_eq!(tcp.host_header, "127.0.0.1:8080");
    assert!(parse_ws_url("https://x/y").is_err());
    let err = parse_ws_url("wss:///bad").unwrap_err();
    assert!(!err.contains("bad"));
    let args = openssl_s_client_args("openssl", "rpc.ankr.com", 443);
    let joined = args.join(" ");
    assert!(joined.contains("-verify_hostname rpc.ankr.com"));
    assert!(joined.contains("-verify_return_error"));
    assert!(!joined.contains("SECRET"));
    // Host environment check (openssl present with strict flags; production preflight).
    let active = std::env::var("PATH").unwrap_or_default();
    if active.contains("openssl") || std::path::Path::new("/opt/anaconda3/bin/openssl").exists() {
        // Best-effort informational check only; must not fail in minimal CI images.
        let _ = check_openssl_available();
    }
}

#[test]
fn threaded_ws_transport_loopback_roundtrip_and_cleanup() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        let (mut stream, path, mut reader) = ws_accept(&listener).unwrap();
        assert!(path.contains("SECRETKEY12345678901234567890"));
        // Greeting fragmented text
        let part1 = encode_server_frame(false, OPCODE_TEXT, b"hel");
        let part2 = encode_server_frame(true, OPCODE_CONTINUATION, b"lo");
        stream.write_all(&part1).unwrap();
        stream.write_all(&part2).unwrap();
        // Ping -> expect auto Pong
        stream
            .write_all(&encode_server_frame(true, OPCODE_PING, b"pp"))
            .unwrap();
        let ev = read_ws_client_frame(&mut stream, &mut reader).unwrap();
        assert_eq!(ev, IncomingEvent::Pong(b"pp".to_vec()));
        // Client text frame
        let ev = read_ws_client_frame(&mut stream, &mut reader).unwrap();
        match ev {
            IncomingEvent::Text(s) => assert_eq!(s, "hi"),
            other => panic!("expected text, got {other:?}"),
        }
        // Close handshake
        stream
            .write_all(&encode_server_frame(
                true,
                0x8,
                &encode_close_payload(1000, "bye"),
            ))
            .unwrap();
        let _ = read_ws_client_frame(&mut stream, &mut reader);
    });
    let mut t = ThreadedWsTransport::with_config(WsTransportConfig {
        connect_timeout_ms: 3000,
        max_message_bytes: 1 << 20,
        openssl_program: "openssl".into(),
        openssl_ca_file: None,
    });
    t.connect(&format!(
        "ws://127.0.0.1:{}/ws/SECRETKEY12345678901234567890",
        addr.port()
    ));
    let mut events = Vec::new();
    let mut sent_text = false;
    assert!(wait_until(5000, || {
        while let Some(ev) = t.poll_event() {
            events.push(ev.clone());
            if ev == richer_collector::sinks::WsEvent::Open && !sent_text {
                t.send_text("hi");
                sent_text = true;
            }
        }
        events.iter().any(|e| matches!(e, richer_collector::sinks::WsEvent::Close { .. }))
    }));
    assert!(events.iter().any(|e| e == &richer_collector::sinks::WsEvent::Open));
    assert!(events.iter().any(|e| matches!(e, richer_collector::sinks::WsEvent::Text(s) if s == "hello")));
    assert!(events.iter().any(|e| matches!(e, richer_collector::sinks::WsEvent::Close { code: 1000, .. })));
    drop(t);
    server.join().unwrap();

    // Invalid scheme emits Error+Close, never panics or echoes secret.
    let mut bad = ThreadedWsTransport::new();
    bad.connect("wss:///SECRETPATH");
    let mut evs = Vec::new();
    while let Some(ev) = bad.poll_event() {
        evs.push(ev);
    }
    assert!(evs.iter().any(|e| matches!(e, richer_collector::sinks::WsEvent::Error(_))));
    assert!(evs.iter().any(|e| matches!(e, richer_collector::sinks::WsEvent::Close { .. })));
    assert!(!format!("{evs:?}").contains("SECRETPATH"));
}

#[test]
fn threaded_ws_transport_reconnect_after_peer_close() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        for i in 0..2 {
            let (mut stream, path, mut reader) = ws_accept(&listener).unwrap();
            assert!(path.contains("SECRETKEY"));
            if i == 0 {
                stream
                    .write_all(&encode_server_frame(
                        true,
                        0x8,
                        &encode_close_payload(1011, "restart"),
                    ))
                    .unwrap();
                let _ = read_ws_client_frame(&mut stream, &mut reader);
            } else {
                send_ws_text(&mut stream, "reconnected");
                thread::sleep(Duration::from_millis(200));
            }
        }
    });
    let url = format!("ws://127.0.0.1:{}/ws/SECRETKEY", addr.port());
    let mut t = ThreadedWsTransport::new();
    t.connect(&url);
    let mut events = Vec::new();
    assert!(wait_until(4000, || {
        while let Some(e) = t.poll_event() {
            events.push(e);
        }
        events
            .iter()
            .any(|e| matches!(e, richer_collector::sinks::WsEvent::Close { .. }))
    }));
    assert!(events.iter().any(|e| matches!(e, richer_collector::sinks::WsEvent::Close { code: 1011, .. })));
    // Explicit reconnect creates a fresh connection / generation.
    events.clear();
    t.connect(&url);
    assert!(wait_until(4000, || {
        while let Some(e) = t.poll_event() {
            events.push(e);
        }
        events
            .iter()
            .any(|e| matches!(e, richer_collector::sinks::WsEvent::Text(s) if s == "reconnected"))
    }));
    assert!(events.iter().any(|e| e == &richer_collector::sinks::WsEvent::Open));
    drop(t);
    server.join().unwrap();
}

// ───────────────────────────── collector runtime end-to-end ─────────────────────────────

struct RecordingHooksWrapper {
    inner: RecordingHooks,
}
impl TickHooks for RecordingHooksWrapper {
    fn on_tick_emitted(&mut self, tx_hash: &str) {
        self.inner.on_tick_emitted(tx_hash)
    }
    fn on_tick_buffered(&mut self, row: &TickRow) {
        self.inner.on_tick_buffered(row)
    }
    fn on_tick_buffer_high_watermark(&mut self, len: usize) -> Result<(), String> {
        self.inner.on_tick_buffer_high_watermark(len)
    }
}

#[test]
fn collector_runtime_production_ws_end_to_end() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    let token = "0x00000000000000000000000000000000000000a1";
    let token_for_server = token.to_string();
    let server = thread::spawn(move || {
        let (mut stream, path, mut reader) = ws_accept(&listener).unwrap();
        assert!(path.contains("SECRETKEY"));
        // Receive two subscribe requests in order (newHeads then logs whitelist).
        let f1 = read_ws_client_frame(&mut stream, &mut reader).unwrap();
        let j1: Value = match f1 {
            IncomingEvent::Text(s) => serde_json::from_str(&s).unwrap(),
            other => panic!("expected text frame, got {other:?}"),
        };
        assert_eq!(j1["method"], "eth_subscribe");
        assert_eq!(j1["params"][0], "newHeads");
        assert_eq!(j1["id"], 1);
        send_ws_json(&mut stream, &json!({"jsonrpc":"2.0","id":1,"result":"0xhead"}));

        let f2 = read_ws_client_frame(&mut stream, &mut reader).unwrap();
        let j2: Value = match f2 {
            IncomingEvent::Text(s) => serde_json::from_str(&s).unwrap(),
            other => panic!("expected text frame, got {other:?}"),
        };
        assert_eq!(j2["method"], "eth_subscribe");
        assert_eq!(j2["params"][0], "logs");
        let obj = &j2["params"][1];
        assert!(obj["address"].is_array());
        let topics = obj["topics"][0].as_array().unwrap();
        assert!(topics.iter().any(|t| t.as_str() == Some(FM_TOKEN_CREATE_TOPIC0)));
        assert_eq!(j2["id"], 2);
        send_ws_json(&mut stream, &json!({"jsonrpc":"2.0","id":2,"result":"0xlog"}));

        // Head with timestamp, then token create + purchase log in block 0x10.
        send_ws_json(
            &mut stream,
            &json!({
                "jsonrpc":"2.0","method":"eth_subscription",
                "params":{"subscription":"0xhead","result":{"number":"0x10","timestamp":"0x6553f100"}}
            }),
        );
        let create_log = log_json(
            "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
            FM_TOKEN_CREATE_TOPIC0,
            &fm_create_data(&token_for_server, "TST", "1000000000000000000000000000"),
            16,
            0,
            "0xcreate",
        );
        send_ws_json(
            &mut stream,
            &json!({
                "jsonrpc":"2.0","method":"eth_subscription",
                "params":{"subscription":"0xlog","result": create_log}
            }),
        );
        let trade_log = log_json(
            "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
            FM_TOKEN_PURCHASE_TOPIC0,
            &fm_trade_data(
                &token_for_server,
                "0x00000000000000000000000000000000000000b2",
                "1000000000000000",
                "1000000000000000000",
                "1000000000000000",
                "0",
                "0",
            ),
            16,
            1,
            "0xbuy",
        );
        send_ws_json(
            &mut stream,
            &json!({
                "jsonrpc":"2.0","method":"eth_subscription",
                "params":{"subscription":"0xlog","result": trade_log}
            }),
        );
        // Keep connection alive briefly so client can pump messages.
        thread::sleep(Duration::from_millis(400));
        drop(stream);
    });

    let clock = Rc::new(SharedClock::new(1_700_000_000_000.0));
    let rec_logger = Rc::new(RecordingLogger::new());
    let logger: Rc<dyn Logger> = rec_logger.clone();
    let rpc = Rc::new(RefCell::new(MockRpc::new()));
    {
        let mut r = rpc.borrow_mut();
        for _ in 0..2 {
            r.push_helper(
                token,
                Ok(richer_collector::sinks::HelperTokenInfo {
                    version: "1".into(),
                    token_manager: "0x5c952063c7fc8610ffdb798152d69f0b9550762b".into(),
                    quote: "0x0000000000000000000000000000000000000000".into(),
                    ..Default::default()
                }),
            );
        }
        r.push_tm2(
            token,
            Ok(richer_collector::sinks::Tm2TokenInfo {
                base: token.into(),
                quote: "0x0000000000000000000000000000000000000000".into(),
                max_raising_wei: "1000000000000000000".into(),
            }),
        );
    }
    let db = Rc::new(RefCell::new(MockDb::new()));
    let factor = Rc::new(RefCell::new(RecordingFactor::new()));
    let pool = Rc::new(RefCell::new(RecordingPool::default()));
    let callbacks = Rc::new(RefCell::new(RecordingCallbacks {
        token_create: Vec::new(),
        tick: Vec::new(),
        graduation: Vec::new(),
        quote_set: Vec::new(),
        backfill: Vec::new(),
        events: Vec::new(),
        enable_token_create: true,
        enable_tick: true,
        enable_graduation: true,
        enable_quote_set: false,
        enable_backfill: false,
    }));
    let hooks_inner = RecordingHooks::default();
    let hooks_events = hooks_inner.events.clone();
    let hooks_events_closure = hooks_events.clone();
    let latency = Rc::new(RefCell::new(Vec::new()));

    let rpc_ref = rpc.clone();
    let db_ref = db.clone();
    let factor_ref = factor.clone();
    let pool_ref = pool.clone();
    let cb_ref = callbacks.clone();
    let lat_ref = latency.clone();
    let ws_url = format!("ws://127.0.0.1:{}/ws/SECRETKEY", addr.port());
    let full_config = json!({
        "fourmemeWs": {
            "endpointFrom": "config",
            "endpoint": ws_url,
            "contracts": {
                "tokenManagerV2": "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
                "tokenManagerV1": "0xec4549cadce5da21df6e6422d448034b5233bfbc"
            },
            "subscribeV1": false,
            "pingIntervalMs": 100000,
            "tickBuffer": {"flushIntervalMs": 100000},
            "bnbUsd": {"refreshMs": 100000}
        }
    });
    let mut runtime = CollectorRuntime::build(RuntimeDeps {
        platforms: vec![Platform::Fourmeme],
        full_config,
        env: EnvConfig::new(),
        clock: clock.clone(),
        logger: logger.clone(),
        sleeper: Rc::new(NoopSleeper),
        ws_factory: Box::new(|_p| Box::new(ThreadedWsTransport::new())),
        rpc_factory: Box::new(move |_p| Box::new(SharedRpc(rpc_ref.clone()))),
        db_factory: Box::new(move |_p| Some(Box::new(SharedDb(db_ref.clone())))),
        factor_factory: Box::new(move |_p| Some(Box::new(SharedFactor(factor_ref.clone())))),
        token_pool_factory: Box::new(move |_p| Some(Box::new(SharedPool(pool_ref.clone())))),
        callbacks_factory: Box::new(move |_p| Box::new(SharedCallbacks(cb_ref.clone()))),
        hooks_factory: Box::new(move |_p| {
            Box::new(RecordingHooksWrapper {
                inner: RecordingHooks {
                    events: hooks_events_closure.clone(),
                    ..Default::default()
                },
            })
        }),
        latency_factory: Box::new(move |_p| Box::new(SharedLatency(lat_ref.clone()))),
        resolver: None,
        event_writer: None,
    })
    .unwrap();
    runtime.start().unwrap();

    let ok = wait_until(5000, || {
        runtime.pump();
        !callbacks.borrow().token_create.is_empty() && !callbacks.borrow().tick.is_empty()
    });
    runtime.pump();
    assert!(ok, "collector did not process token create + trade via production ws transport: log={:?} cb={:?}", rec_logger.messages(), callbacks.borrow().events);
    assert_eq!(factor.borrow().registers.len(), 1);
    assert_eq!(factor.borrow().registers[0].0, token);
    assert!(factor.borrow().process_ticks.len() >= 1);
    assert_eq!(pool.borrow().added.len(), 1);
    assert_eq!(pool.borrow().added[0].token, token);
    assert!(hooks_events.borrow().iter().any(|(k, _)| k == "onTickBuffered"));
    runtime.stop();
    server.join().unwrap();
}

#[test]
fn threaded_ws_transport_tls_loopback_with_openssl_s_client() {
    use std::process::Command;
    // Skip gracefully when python3 / openssl are unavailable in the runner.
    let openssl_ok = Command::new("openssl")
        .arg("version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    let python_ok = Command::new("python3")
        .arg("--version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !openssl_ok || !python_ok {
        return;
    }
    if check_openssl_available().is_err() {
        return;
    }
    let dir = std::env::temp_dir().join(format!("rm-m4-tls-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let cert = dir.join("cert.pem");
    let key = dir.join("key.pem");
    let gen = Command::new("openssl")
        .args([
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-keyout",
            key.to_str().unwrap(),
            "-out",
            cert.to_str().unwrap(),
            "-days",
            "1",
            "-subj",
            "/CN=localhost",
            "-addext",
            "subjectAltName=DNS:localhost",
        ])
        .output();
    let gen_ok = matches!(&gen, Ok(o) if o.status.success());
    if !gen_ok {
        let _ = std::fs::remove_dir_all(&dir);
        return;
    }
    // Reserve a free loopback port.
    let port = {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let script = r#"
import socket, ssl, sys, base64, hashlib, struct, time
port, cert, key = int(sys.argv[1]), sys.argv[2], sys.argv[3]
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(cert, key)
srv = socket.socket()
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", port))
srv.listen(2)
srv.settimeout(15)
for i in range(2):
    try:
        conn, _ = srv.accept()
    except Exception:
        break
    conn.settimeout(10)
    try:
        tls = ctx.wrap_socket(conn, server_side=True)
    except Exception:
        conn.close()
        continue
    if i == 0:
        data = b""
        while b"\r\n\r\n" not in data:
            chunk = tls.recv(4096)
            if not chunk:
                break
            data += chunk
        head = data.split(b"\r\n\r\n", 1)[0].decode()
        key_hdr = ""
        for line in head.split("\r\n")[1:]:
            if line.lower().startswith("sec-websocket-key:"):
                key_hdr = line.split(":", 1)[1].strip()
        acc = base64.b64encode(hashlib.sha1((key_hdr + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
        tls.sendall(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + acc + "\r\n\r\n").encode())
        payload = b"hello-tls"
        tls.sendall(bytes([0x81, len(payload)]) + payload)
        try:
            tls.recv(4096)
        except Exception:
            pass
        tls.sendall(bytes([0x88, 2]) + struct.pack(">H", 1000))
        time.sleep(0.2)
    tls.close()
srv.close()
"#;
    let mut child = Command::new("python3")
        .args([
            "-I",
            "-c",
            script,
            &port.to_string(),
            cert.to_str().unwrap(),
            key.to_str().unwrap(),
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    // Wait for the Python TLS server to bind/listen before connecting.
    thread::sleep(Duration::from_millis(500));
    let mut t = ThreadedWsTransport::with_config(WsTransportConfig {
        connect_timeout_ms: 5000,
        max_message_bytes: 1 << 20,
        openssl_program: "openssl".into(),
        openssl_ca_file: Some(cert.to_string_lossy().to_string()),
    });
    t.connect(&format!(
        "wss://localhost:{}/ws/SECRETKEY_TLS_0123456789abcdef",
        port
    ));
    let mut events = Vec::new();
    let mut sent = false;
    let ok = wait_until(8000, || {
        while let Some(ev) = t.poll_event() {
            events.push(ev.clone());
            if ev == richer_collector::sinks::WsEvent::Open && !sent {
                t.send_text("hi");
                sent = true;
            }
        }
        events
            .iter()
            .any(|e| matches!(e, richer_collector::sinks::WsEvent::Close { .. }))
    });
    assert!(
        ok,
        "TLS transport did not complete: events={events:?}"
    );
    assert!(
        events.iter().any(|e| e == &richer_collector::sinks::WsEvent::Open),
        "events={events:?}"
    );
    assert!(events.iter().any(|e| matches!(e, richer_collector::sinks::WsEvent::Text(s) if s == "hello-tls")));
    assert!(events.iter().any(|e| matches!(e, richer_collector::sinks::WsEvent::Close { code: 1000, .. })));
    // Ensure error paths never leak the URL path/key.
    let mut bad = ThreadedWsTransport::with_config(WsTransportConfig {
        connect_timeout_ms: 500,
        max_message_bytes: 1 << 20,
        openssl_program: "openssl".into(),
        openssl_ca_file: None,
    });
    bad.connect(&format!("wss://localhost:{}/ws/SECRETKEY_TLS_0123456789abcdef", port));
    let mut evs = Vec::new();
    assert!(wait_until(3000, || {
        while let Some(e) = bad.poll_event() {
            evs.push(e);
        }
        evs.iter().any(|e| matches!(e, richer_collector::sinks::WsEvent::Close { .. }))
    }));
    // Without the test CA file, certificate verification must fail (no Open).
    assert!(!evs.iter().any(|e| e == &richer_collector::sinks::WsEvent::Open), "verification unexpectedly passed: {evs:?}");
    let dump = format!("{evs:?}");
    assert!(!dump.contains("SECRETKEY_TLS_0123456789abcdef"), "{dump}");
    let _ = child.wait();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn collector_runtime_production_ws_sender_resolver_bridge_and_two_phase_fa() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    let token = "0x00000000000000000000000000000000000000c1";
    let token_for_server = token.to_string();
    let sender = "0x00000000000000000000000000000000000000f9";
    let sender_for_server = sender.to_string();
    let server = thread::spawn(move || {
        let (mut stream, _path, mut reader) = ws_accept(&listener).unwrap();
        // subscribe newHeads + logs
        for _ in 0..2 {
            let ev = read_ws_client_frame(&mut stream, &mut reader).unwrap();
            match ev {
                IncomingEvent::Text(s) => {
                    let j: Value = serde_json::from_str(&s).unwrap();
                    let sub = if j["params"][0] == "newHeads" { "0xhead" } else { "0xlog" };
                    send_ws_json(
                        &mut stream,
                        &json!({"jsonrpc":"2.0","id":j["id"],"result":sub}),
                    );
                }
                other => panic!("expected text frame, got {other:?}"),
            }
        }
        send_ws_json(
            &mut stream,
            &json!({
                "jsonrpc":"2.0","method":"eth_subscription",
                "params":{"subscription":"0xhead","result":{"number":"0x40","timestamp":"0x6553f100"}}
            }),
        );
        send_ws_json(
            &mut stream,
            &json!({
                "jsonrpc":"2.0","method":"eth_subscription",
                "params":{"subscription":"0xlog","result": log_json(
                    "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
                    FM_TOKEN_CREATE_TOPIC0,
                    &fm_create_data(&token_for_server, "RST", "1000000000000000000000000000"),
                    64,
                    0,
                    "0xrstcreate"
                )}
            }),
        );
        send_ws_json(
            &mut stream,
            &json!({
                "jsonrpc":"2.0","method":"eth_subscription",
                "params":{"subscription":"0xlog","result": log_json(
                    "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
                    FM_TOKEN_PURCHASE_TOPIC0,
                    &fm_trade_data(
                        &token_for_server,
                        "0x00000000000000000000000000000000000000c3",
                        "1000000000000000",
                        "1000000000000000000",
                        "1000000000000000",
                        "0",
                        "0"
                    ),
                    64,
                    1,
                    "0xrstbuy"
                )}
            }),
        );
        // Same-connection WSS RPC bridge: respond to eth_getTransactionByHash.
        for _ in 0..4 {
            let ev = match read_ws_client_frame(&mut stream, &mut reader) {
                Ok(v) => v,
                Err(_) => return,
            };
            if let IncomingEvent::Text(s) = ev {
                let j: Value = serde_json::from_str(&s).unwrap();
                if j["method"] == "eth_getTransactionByHash" {
                    send_ws_json(
                        &mut stream,
                        &json!({
                            "jsonrpc":"2.0",
                            "id":j["id"],
                            "result":{"hash":"0xrstbuy","from":sender_for_server}
                        }),
                    );
                    break;
                }
            }
        }
        thread::sleep(Duration::from_millis(400));
    });
    let clock = Rc::new(SharedClock::new(1_700_000_000_000.0));
    let logger: Rc<dyn Logger> = Rc::new(RecordingLogger::new());
    let mut rpc = MockRpc::new();
    for _ in 0..2 {
        rpc.push_helper(
            token,
            Ok(richer_collector::sinks::HelperTokenInfo {
                version: "1".into(),
                token_manager: "0x5c952063c7fc8610ffdb798152d69f0b9550762b".into(),
                quote: "0x0000000000000000000000000000000000000000".into(),
                ..Default::default()
            }),
        );
    }
    rpc.push_tm2(
        token,
        Ok(richer_collector::sinks::Tm2TokenInfo {
            base: token.into(),
            quote: "0x0000000000000000000000000000000000000000".into(),
            max_raising_wei: "1000000000000000000".into(),
        }),
    );
    let rpc = Rc::new(RefCell::new(rpc));
    let db = Rc::new(RefCell::new(MockDb::new()));
    let factor = Rc::new(RefCell::new(RecordingFactor::new()));
    let pool = Rc::new(RefCell::new(RecordingPool::default()));
    let callbacks = Rc::new(RefCell::new(RecordingCallbacks {
        token_create: Vec::new(),
        tick: Vec::new(),
        graduation: Vec::new(),
        quote_set: Vec::new(),
        backfill: Vec::new(),
        events: Vec::new(),
        enable_token_create: true,
        enable_tick: true,
        enable_graduation: false,
        enable_quote_set: false,
        enable_backfill: false,
    }));
    let hooks_events = RecordingHooks::default().events;
    let hooks_events_closure = hooks_events.clone();
    let latency = Rc::new(RefCell::new(Vec::new()));
    let mut rcfg = richer_collector::config::SenderResolveConfig::default_config();
    rcfg.enabled = true;
    rcfg.rpc_mode = "urls".into();
    rcfg.rpc_urls = Some(Vec::new());
    rcfg.router_event_map = false;
    rcfg.retry_limit = 0.0;
    let resolver = SenderResolver::new(rcfg, EnvConfig::new(), clock.clone(), logger.clone(), None);
    let rpc_ref = rpc.clone();
    let db_ref = db.clone();
    let factor_ref = factor.clone();
    let pool_ref = pool.clone();
    let cb_ref = callbacks.clone();
    let lat_ref = latency.clone();
    let ws_url = format!("ws://127.0.0.1:{}/ws/SECRETKEY_RESOLVER", addr.port());
    let full_config = json!({
        "fourmemeWs": {
            "endpointFrom": "config",
            "endpoint": ws_url,
            "contracts": {
                "tokenManagerV2": "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
                "tokenManagerV1": "0xec4549cadce5da21df6e6422d448034b5233bfbc"
            },
            "subscribeV1": false,
            "pingIntervalMs": 100000,
            "tickBuffer": {"flushIntervalMs": 100000},
            "bnbUsd": {"refreshMs": 100000}
        }
    });
    let mut runtime = CollectorRuntime::build(RuntimeDeps {
        platforms: vec![Platform::Fourmeme],
        full_config,
        env: EnvConfig::new(),
        clock,
        logger,
        sleeper: Rc::new(NoopSleeper),
        ws_factory: Box::new(|_p| Box::new(ThreadedWsTransport::new())),
        rpc_factory: Box::new(move |_p| Box::new(SharedRpc(rpc_ref.clone()))),
        db_factory: Box::new(move |_p| Some(Box::new(SharedDb(db_ref.clone())))),
        factor_factory: Box::new(move |_p| Some(Box::new(SharedFactor(factor_ref.clone())))),
        token_pool_factory: Box::new(move |_p| Some(Box::new(SharedPool(pool_ref.clone())))),
        callbacks_factory: Box::new(move |_p| Box::new(SharedCallbacks(cb_ref.clone()))),
        hooks_factory: Box::new(move |_p| {
            Box::new(RecordingHooksWrapper {
                inner: RecordingHooks {
                    events: hooks_events_closure.clone(),
                    ..Default::default()
                },
            })
        }),
        latency_factory: Box::new(move |_p| Box::new(SharedLatency(lat_ref.clone()))),
        resolver: Some(resolver),
        event_writer: None,
    })
    .unwrap();
    runtime.start().unwrap();
    let ok = wait_until(5000, || {
        runtime.pump();
        !factor.borrow().wallet_ticks.is_empty() && !callbacks.borrow().tick.is_empty()
    });
    runtime.pump();
    assert!(
        ok,
        "resolver bridge/two-phase FA did not complete: proc={} wallet={} cb={:?}",
        factor.borrow().process_ticks.len(),
        factor.borrow().wallet_ticks.len(),
        callbacks.borrow().events
    );
    let wallet = &factor.borrow().wallet_ticks[0].0;
    assert_eq!(wallet["sender_address"], sender);
    assert_eq!(wallet["token_address"], token);
    assert_eq!(factor.borrow().process_ticks.len(), 1);
    runtime.stop();
    server.join().unwrap();
}

#[test]
fn collector_runtime_production_ws_flap_portal_subscription_end_to_end() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    let token = "0x00000000000000000000000000000000000000b1";
    let token_for_server = token.to_string();
    let server = thread::spawn(move || {
        let (mut stream, path, mut reader) = ws_accept(&listener).unwrap();
        assert!(path.contains("SECRETKEY_FLAP"));
        let f1 = read_ws_client_frame(&mut stream, &mut reader).unwrap();
        let j1: Value = match f1 {
            IncomingEvent::Text(s) => serde_json::from_str(&s).unwrap(),
            other => panic!("expected text frame, got {other:?}"),
        };
        assert_eq!(j1["params"][0], "newHeads");
        send_ws_json(&mut stream, &json!({"jsonrpc":"2.0","id":j1["id"],"result":"0xhead"}));
        let f2 = read_ws_client_frame(&mut stream, &mut reader).unwrap();
        let j2: Value = match f2 {
            IncomingEvent::Text(s) => serde_json::from_str(&s).unwrap(),
            other => panic!("expected text frame, got {other:?}"),
        };
        assert_eq!(j2["params"][0], "logs");
        let addresses = j2["params"][1]["address"].as_array().unwrap();
        assert!(addresses.iter().any(|a| a.as_str() == Some("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0")));
        let topics = j2["params"][1]["topics"][0].as_array().unwrap();
        assert!(topics.iter().any(|t| t.as_str() == Some(FL_TOKEN_CREATED_TOPIC0)));
        assert!(topics.iter().any(|t| t.as_str() == Some(FL_TOKEN_BOUGHT_TOPIC0)));
        send_ws_json(&mut stream, &json!({"jsonrpc":"2.0","id":j2["id"],"result":"0xlog"}));
        send_ws_json(
            &mut stream,
            &json!({
                "jsonrpc":"2.0","method":"eth_subscription",
                "params":{"subscription":"0xhead","result":{"number":"0x20","timestamp":"0x6553f100"}}
            }),
        );
        // TokenCreated (nonce 9) then TokenBought on the same block.
        let create_log = log_json(
            "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0",
            FL_TOKEN_CREATED_TOPIC0,
            &fl_create_data(&token_for_server, "FLP", "1700000000", "9"),
            32,
            0,
            "0xflcreate",
        );
        send_ws_json(
            &mut stream,
            &json!({
                "jsonrpc":"2.0","method":"eth_subscription",
                "params":{"subscription":"0xlog","result": create_log}
            }),
        );
        let buy_log = log_json(
            "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0",
            FL_TOKEN_BOUGHT_TOPIC0,
            &fl_trade_data(
                &token_for_server,
                "0x00000000000000000000000000000000000000b2",
                "1000000000000000000",
                "1000000000000000",
                "1000000000000000",
                "1700000000",
            ),
            32,
            1,
            "0xflbuy",
        );
        send_ws_json(
            &mut stream,
            &json!({
                "jsonrpc":"2.0","method":"eth_subscription",
                "params":{"subscription":"0xlog","result": buy_log}
            }),
        );
        thread::sleep(Duration::from_millis(400));
        drop(stream);
    });
    let clock = Rc::new(SharedClock::new(1_700_000_000_000.0));
    let logger: Rc<dyn Logger> = Rc::new(RecordingLogger::new());
    let rpc = Rc::new(RefCell::new(MockRpc::new()));
    let db = Rc::new(RefCell::new(MockDb::new()));
    let factor = Rc::new(RefCell::new(RecordingFactor::new()));
    let pool = Rc::new(RefCell::new(RecordingPool::default()));
    let callbacks = Rc::new(RefCell::new(RecordingCallbacks {
        token_create: Vec::new(),
        tick: Vec::new(),
        graduation: Vec::new(),
        quote_set: Vec::new(),
        backfill: Vec::new(),
        events: Vec::new(),
        enable_token_create: true,
        enable_tick: true,
        enable_graduation: false,
        enable_quote_set: false,
        enable_backfill: false,
    }));
    let hooks_events = RecordingHooks::default().events;
    let hooks_events_closure = hooks_events.clone();
    let latency = Rc::new(RefCell::new(Vec::new()));
    let rpc_ref = rpc.clone();
    let db_ref = db.clone();
    let factor_ref = factor.clone();
    let pool_ref = pool.clone();
    let cb_ref = callbacks.clone();
    let lat_ref = latency.clone();
    let ws_url = format!("ws://127.0.0.1:{}/ws/SECRETKEY_FLAP", addr.port());
    let full_config = json!({
        "flapWs": {
            "endpointFrom": "config",
            "endpoint": ws_url,
            "contracts": {"portal": "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0"},
            "pingIntervalMs": 100000,
            "tickBuffer": {"flushIntervalMs": 100000},
            "bnbUsd": {"refreshMs": 100000}
        }
    });
    let mut runtime = CollectorRuntime::build(RuntimeDeps {
        platforms: vec![Platform::Flap],
        full_config,
        env: EnvConfig::new(),
        clock,
        logger,
        sleeper: Rc::new(NoopSleeper),
        ws_factory: Box::new(|_p| Box::new(ThreadedWsTransport::new())),
        rpc_factory: Box::new(move |_p| Box::new(SharedRpc(rpc_ref.clone()))),
        db_factory: Box::new(move |_p| Some(Box::new(SharedDb(db_ref.clone())))),
        factor_factory: Box::new(move |_p| Some(Box::new(SharedFactor(factor_ref.clone())))),
        token_pool_factory: Box::new(move |_p| Some(Box::new(SharedPool(pool_ref.clone())))),
        callbacks_factory: Box::new(move |_p| Box::new(SharedCallbacks(cb_ref.clone()))),
        hooks_factory: Box::new(move |_p| {
            Box::new(RecordingHooksWrapper {
                inner: RecordingHooks {
                    events: hooks_events_closure.clone(),
                    ..Default::default()
                },
            })
        }),
        latency_factory: Box::new(move |_p| Box::new(SharedLatency(lat_ref.clone()))),
        resolver: None,
        event_writer: None,
    })
    .unwrap();
    runtime.start().unwrap();
    let ok = wait_until(5000, || {
        runtime.pump();
        !callbacks.borrow().token_create.is_empty() && !callbacks.borrow().tick.is_empty()
    });
    runtime.pump();
    assert!(ok, "flap collector did not process TokenCreated/TokenBought: cb={:?}", callbacks.borrow().events);
    assert_eq!(factor.borrow().registers.len(), 1);
    assert_eq!(factor.borrow().registers[0].0, token);
    assert_eq!(factor.borrow().registers[0].1.platform, "flap");
    assert!(factor.borrow().process_ticks.len() >= 1);
    assert_eq!(pool.borrow().added.len(), 1);
    runtime.stop();
    server.join().unwrap();
}

// ───────────────────────────── HTTP JSON-RPC / getLogs / backfill ─────────────────────────────

#[test]
fn curl_rpc_loopback_end_to_end() {
    // Valid placeholder pair/pool addresses (40 hex chars).
    let token = "0x00000000000000000000000000000000000000c1";
    let quote = "0x55d398326f99059ff775485246999027b3197955";
    let pair = "0x00000000000000000000000000000000000000f1";
    let pool = "0x00000000000000000000000000000000000000f2";
    let token_owned = token.to_string();
    let quote_owned = quote.to_string();
    let pair_owned = pair.to_string();
    let pool_owned = pool.to_string();
    let (base, server) = spawn_rpc_server(14, move |method, req| match method {
        "eth_blockNumber" => json!("0x10"),
        "eth_getBlockByNumber" => json!({"timestamp":"0x6553f100"}),
        "eth_getLogs" => json!([{
            "address": "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
            "topics": [FM_TOKEN_CREATE_TOPIC0],
            "data": fm_create_data(&token_owned, "X", "1000"),
            "blockNumber": "0x10",
            "logIndex": "0x0",
            "transactionHash": "0xtx"
        }]),
        "eth_call" => {
            let tx = &req["params"][0];
            let data = tx["data"].as_str().unwrap_or("");
            let sel = &data[..10.min(data.len())];
            if sel == selector("getTokenInfo(address)") {
                let mut out = String::from("0x");
                out.push_str(&hex_u64(1));
                out.push_str(&word_addr("0x5c952063c7fc8610ffdb798152d69f0b9550762b"));
                out.push_str(&word_addr(&quote_owned));
                out.push_str(&hex_u64(2));
                out.push_str(&hex_u64(3));
                out.push_str(&hex_u64(4));
                out.push_str(&hex_u64(5));
                out.push_str(&hex_u64(6));
                out.push_str(&hex_u64(7));
                out.push_str(&hex_u64(8));
                out.push_str(&hex_u64(9));
                out.push_str(&hex_u64(1));
                json!(out)
            } else if sel == selector("_tokenInfos(address)") {
                let mut out = String::from("0x");
                out.push_str(&word_addr(&token_owned));
                out.push_str(&word_addr(&quote_owned));
                for i in 2..13 {
                    out.push_str(&hex_u64(if i == 5 { 999 } else { i as u64 }));
                }
                json!(out)
            } else if sel == selector("decimals()") {
                json!(format!("0x{}", hex_u64(6)))
            } else if sel == selector("getPair(address,address)") {
                json!(format!("0x{}", word_addr(&pair_owned)))
            } else if sel == selector("getReserves()") {
                json!(format!("0x{}{}{}", hex_u64(1000), hex_u64(2000), hex_u64(99)))
            } else if sel == selector("token0()") {
                json!(format!("0x{}", word_addr(&token_owned)))
            } else if sel == selector("getPool(address,address,uint24)") {
                json!(format!("0x{}", word_addr(&pool_owned)))
            } else if sel == selector("liquidity()") {
                json!(format!("0x{}", hex_u64(500)))
            } else if sel == selector("slot0()") {
                json!(format!(
                    "0x{}{}{}{}{}{}{}",
                    hex_u64(12345),
                    hex_u64(7),
                    hex_u64(0),
                    hex_u64(1),
                    hex_u64(2),
                    hex_u64(0),
                    hex_u64(1)
                ))
            } else if sel == selector("getAmountsOut(uint256,address[])") {
                json!(format!(
                    "0x{}{}{}{}",
                    hex_u64(32),
                    hex_u64(2),
                    hex_u64(1_000_000_000_000_000_000),
                    hex_u64(300)
                ))
            } else {
                json!("0x")
            }
        }
        _ => json!(null),
    });
    let secret = "SECRETKEY_0123456789abcdefghijklmnop";
    let url = format!("{base}{secret}");
    let mut rpc = CurlRpc::new(&url);
    assert_eq!(rpc.get_block_number().unwrap(), 16);
    assert_eq!(rpc.get_block_timestamp_sec(16).unwrap(), Some(0x6553f100 as f64));
    let logs = rpc
        .get_logs(&[token.to_string()], 1, 2, FM_TOKEN_CREATE_TOPIC0)
        .unwrap();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].transaction_hash, "0xtx");
    let helper = rpc.helper_get_token_info(token, Some(16)).unwrap();
    assert_eq!(helper.version, "1");
    assert_eq!(helper.quote, quote);
    assert_eq!(helper.token_manager, "0x5c952063c7fc8610ffdb798152d69f0b9550762b");
    assert_eq!(helper.funds, "8");
    assert!(helper.liquidity_added);
    let tm2 = rpc.tm2_token_infos(token).unwrap();
    assert_eq!(tm2.max_raising_wei, "999");
    assert_eq!(rpc.factory_get_pair(quote, token).unwrap().as_deref(), Some(pair));
    assert_eq!(
        rpc.pair_reserves(pair).unwrap(),
        ("1000".to_string(), "2000".to_string())
    );
    assert_eq!(rpc.pair_token0(pair).unwrap(), token);
    assert_eq!(rpc.v3_factory_get_pool(quote, token, 500).unwrap().as_deref(), Some(pool));
    assert_eq!(rpc.v3_liquidity(pool).unwrap(), "500");
    let slot = rpc.v3_slot0_token0(pool).unwrap();
    assert_eq!(slot.sqrt_price_x96, "12345");
    assert_eq!(slot.token0, token);
    assert_eq!(rpc.erc20_decimals(quote).unwrap(), 6.0);
    let amounts = rpc
        .router_get_amounts_out("1000000000000000000", &[quote.to_string(), token.to_string()])
        .unwrap();
    assert_eq!(
        amounts,
        vec!["1000000000000000000".to_string(), "300".to_string()]
    );

    let seen = server.join().unwrap();
    assert_eq!(seen.len(), 14);
    // Secret URL must be carried in curl -K config, never argv; config file 0600 + removed.
    let req = HttpRequest {
        method: "POST".into(),
        url: url.clone(),
        headers: vec![("Content-Type".into(), "application/json".into())],
        body: Some("{}".into()),
        timeout_ms: 5000,
    };
    let cfg_text = build_curl_config(&req).unwrap();
    assert!(cfg_text.contains(secret));
    let args = build_curl_args(&req, 5000, "/tmp/x.conf");
    assert!(!args.join(" ").contains(secret));
    let tmp = write_curl_config_file(&req).unwrap();
    let path = tmp.path.clone();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }
    drop(tmp);
    assert!(!path.exists());
    // Request shapes: getLogs address array + hex block tags + helper blockTag hex; eth_call tx.to present.
    let getlogs_req = seen
        .iter()
        .find(|(_, r)| r["method"] == "eth_getLogs")
        .map(|(_, r)| r.clone())
        .unwrap();
    assert!(getlogs_req["params"][0]["address"].is_array());
    assert_eq!(getlogs_req["params"][0]["fromBlock"], "0x1");
    assert_eq!(getlogs_req["params"][0]["toBlock"], "0x2");
    assert_eq!(getlogs_req["params"][0]["topics"][0], FM_TOKEN_CREATE_TOPIC0);
    let helper_req = seen
        .iter()
        .find(|(_, r)| {
            r["method"] == "eth_call"
                && r["params"][0]["to"]
                    .as_str()
                    .map(|t| t.to_lowercase() == "0xf251f83e40a78868fcfa3fa4599dad6494e46034")
                    .unwrap_or(false)
        })
        .map(|(_, r)| r.clone())
        .unwrap();
    assert_eq!(helper_req["params"][1], "0x10");
}

#[test]
fn backfill_curl_rpc_getlogs_chunks_loopback() {
    let token = "0x00000000000000000000000000000000000000d1";
    let token_owned = token.to_string();
    let (base, server) = spawn_rpc_server(3, move |method, req| match method {
        "eth_getLogs" => {
            let f = &req["params"][0];
            let from = f["fromBlock"].as_str().unwrap_or("");
            let to = f["toBlock"].as_str().unwrap_or("");
            if from == "0xa" && to == "0xb" {
                json!([{
                    "address": "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
                    "topics": [FM_TOKEN_CREATE_TOPIC0],
                    "data": fm_create_data(&token_owned, "BK", "1000000000000000000000000000"),
                    "blockNumber": "0xa",
                    "logIndex": "0x0",
                    "transactionHash": "0xbktx"
                }])
            } else {
                json!([])
            }
        }
        "eth_getBlockByNumber" => json!({"timestamp":"0x6553f100"}),
        _ => json!(null),
    });
    let mut rpc = CurlRpc::new(&format!("{base}KEY012345678901234567890123456"));
    let mut db = MockDb::new();
    let logger = RecordingLogger::new();
    let mut callbacks = RecordingCallbacks {
        token_create: Vec::new(),
        tick: Vec::new(),
        graduation: Vec::new(),
        quote_set: Vec::new(),
        backfill: Vec::new(),
        events: Vec::new(),
        enable_token_create: false,
        enable_tick: false,
        enable_graduation: false,
        enable_quote_set: false,
        enable_backfill: true,
    };
    let clock = SharedClock::new(0.0);
    let sleeper = NoopSleeper;
    let mut decode_log = |log_like: &Value, block_time_ms: f64| -> Result<Option<Value>, String> {
        let data = log_like["data"].as_str().unwrap_or("0x");
        let bn = richer_collector::types::parse_int_hex(log_like.get("blockNumber"));
        richer_collector::event_decode::parse_fm_token_create_info(
            data,
            bn,
            block_time_ms,
            log_like.get("transactionHash").and_then(|v| v.as_str()),
        )
        .map(Some)
    };
    let cfg = BackfillConfig {
        enabled: true,
        max_blocks: 20000.0,
        overlap_blocks: 0.0,
        chunk_blocks: 2.0,
        rpc_url: None,
    };
    let opts = BackfillOpts {
        platform: "fourmeme".into(),
        module_name: "FourMemeAnkrWsCollector".into(),
        addresses: vec!["0x5c952063c7fc8610ffdb798152d69f0b9550762b".into()],
        topic0: FM_TOKEN_CREATE_TOPIC0.into(),
        decode_log: &mut decode_log,
        callbacks: &mut callbacks,
        logger: &logger,
        config: cfg,
        rpc: Some(&mut rpc),
        db: Some(&mut db),
        dry_run: false,
        range_override: Some(json!({"fromBlock": 10, "toBlock": 13})),
    };
    let summary = backfill_missed_token_creates_with(opts, &sleeper, &clock).unwrap();
    assert_eq!(summary["logs"], 1);
    assert_eq!(summary["decoded"], 1);
    assert_eq!(summary["inserted"], 1);
    assert_eq!(callbacks.backfill.len(), 1);
    assert_eq!(callbacks.backfill[0]["token"], token);
    // DB dedupe query happened + callback captured.
    assert!(db.selects.iter().any(|q| q.table == "wss_events"));
    let seen = server.join().unwrap();
    assert_eq!(seen.len(), 3, "2 getLogs chunks + 1 getBlockByNumber: {seen:?}");
}

#[test]
fn sender_resolver_http_provider_loopback() {
    let sender = "0x00000000000000000000000000000000000000e1";
    let sender_owned = sender.to_string();
    let (base, server) = spawn_rpc_server(1, move |method, _req| match method {
        "eth_getTransactionByHash" => json!({
            "hash":"0xtxhash",
            "from": sender_owned,
            "to":"0x00000000000000000000000000000000000000e2"
        }),
        _ => json!(null),
    });
    let url = format!("{base}KEY012345678901234567890123456789");
    let mut cfg = richer_collector::config::SenderResolveConfig::default_config();
    cfg.enabled = true;
    cfg.rpc_mode = "urls".into();
    cfg.rpc_urls = Some(vec![url.clone()]);
    cfg.retry_limit = 0.0;
    let clock = Rc::new(SharedClock::new(1_700_000_000_000.0));
    let logger = Rc::new(RecordingLogger::new());
    let mut resolver = SenderResolver::new(
        cfg,
        EnvConfig::new(),
        clock.clone(),
        logger.clone(),
        None,
    );
    resolver.set_provider_factory(http_provider_factory());
    let row = TickRow {
        experiment_id: None,
        token_address: "0x00000000000000000000000000000000000000e3".into(),
        tx_hash: "0xtxhash".into(),
        log_index: 0.0,
        trade_type: "BUY".into(),
        trader_address: "0x00000000000000000000000000000000000000d4".into(),
        sender_address: None,
        price_bnb: 0.001,
        price_usd: None,
        bnb_amount: 0.1,
        token_amount: 100.0,
        price_outlier: false,
        block_number: f64::NAN,
        block_time: "2023-11-14T22:13:20.000Z".into(),
        received_at: "2023-11-14T22:13:20.000Z".into(),
        platform: "fourmeme".into(),
        quote_token: None,
    };
    resolver.submit(1, row, "0x00000000000000000000000000000000000000d4", "0xtxhash");
    resolver.pump_timers(registry_now(&clock));
    let rows = resolver.drain_resolved();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].row.sender_address.as_deref(), Some(sender));
    let seen = server.join().unwrap();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].1["method"], "eth_getTransactionByHash");
    assert_eq!(seen[0].1["params"][0], "0xtxhash");
    // Provider host() hides full URL and HttpRpcProvider works with injected transport too.
    let mut prov = HttpRpcProvider::with_curl(&url);
    assert_eq!(prov.host(), format!("127.0.0.1:{}", base.rsplit(':').next().unwrap().trim_end_matches('/')));
    let _ = &mut prov;
}

#[test]
fn sender_resolver_http_block_prefetch_shape_failover_loopback() {
    let sender = "0x00000000000000000000000000000000000000e4";
    let sender_owned = sender.to_string();
    let (base, server) = spawn_rpc_server(2, move |method, _req| match method {
        // First: degraded block shape (hash array, verbose not honored) -> must
        // be rejected, counted, and fall back to single-tx lookup.
        "eth_getBlockByNumber" => json!({"transactions": ["0xhash"]}),
        "eth_getTransactionByHash" => json!({"hash":"0xhash","from": sender_owned}),
        _ => json!(null),
    });
    let url = format!("{base}KEY012345678901234567890123456789");
    let mut cfg = richer_collector::config::SenderResolveConfig::default_config();
    cfg.enabled = true;
    cfg.rpc_mode = "urls".into();
    cfg.rpc_urls = Some(vec![url]);
    cfg.retry_limit = 0.0;
    let clock = Rc::new(SharedClock::new(1_700_000_000_000.0));
    let logger = Rc::new(RecordingLogger::new());
    let mut resolver = SenderResolver::new(cfg, EnvConfig::new(), clock.clone(), logger.clone(), None);
    resolver.set_provider_factory(http_provider_factory());
    let row = TickRow {
        experiment_id: None,
        token_address: "0x00000000000000000000000000000000000000e5".into(),
        tx_hash: "0xhash".into(),
        log_index: 0.0,
        trade_type: "BUY".into(),
        trader_address: "0x00000000000000000000000000000000000000d5".into(),
        sender_address: None,
        price_bnb: 0.001,
        price_usd: None,
        bnb_amount: 0.1,
        token_amount: 100.0,
        price_outlier: false,
        block_number: 16.0,
        block_time: "2023-11-14T22:13:20.000Z".into(),
        received_at: "2023-11-14T22:13:20.000Z".into(),
        platform: "fourmeme".into(),
        quote_token: None,
    };
    resolver.submit(1, row, "0x00000000000000000000000000000000000000d5", "0xhash");
    resolver.pump_timers(clock.now_ms());
    let rows = resolver.drain_resolved();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].row.sender_address.as_deref(), Some(sender));
    assert_eq!(resolver.stats.block_shape_degrades, 1);
    assert_eq!(resolver.stats.block_fallback_rows, 1);
    let seen = server.join().unwrap();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].1["method"], "eth_getBlockByNumber");
    assert_eq!(seen[0].1["params"][0], "0x10");
    assert_eq!(seen[0].1["params"][1], true);
    assert_eq!(seen[1].1["method"], "eth_getTransactionByHash");
    assert_eq!(seen[1].1["params"][0], "0xhash");
}

fn registry_now(clock: &SharedClock) -> f64 {
    clock.now_ms()
}

// Injected JsonRpcTransport test (no curl): RpcClient error mapping & method sequence.
struct ScriptedRpc {
    seen: Arc<Mutex<Vec<(String, String)>>>,
    responses: Arc<Mutex<VecDeque<Result<Value, String>>>>,
}
impl JsonRpcTransport for ScriptedRpc {
    fn call(&mut self, url: &str, method: &str, _params: &Value, _timeout_ms: u64) -> Result<Value, String> {
        self.seen.lock().unwrap().push((url.to_string(), method.to_string()));
        self.responses
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or_else(|| Err("no scripted response".into()))
    }
}

#[test]
fn rpc_client_injected_transport_error_mapping() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let responses = Arc::new(Mutex::new(VecDeque::from(vec![
        Ok(json!("0x2a")),
        Err("RPC HTTP 502: bad gateway".into()),
    ])));
    let client = RpcClient::new(
        "https://rpc.ankr.com/bsc/KEY012345678901234567890123456",
        Box::new(ScriptedRpc {
            seen: seen.clone(),
            responses: responses.clone(),
        }),
    );
    assert_eq!(client.call("eth_blockNumber", json!([])).unwrap(), json!("0x2a"));
    let err = client.call("eth_getLogs", json!([])).unwrap_err();
    assert!(err.contains("502"));
    let s = seen.lock().unwrap().clone();
    assert_eq!(s.len(), 2);
    assert!(s[0].0.ends_with("KEY012345678901234567890123456"));
}

#[test]
fn http_json_rpc_transport_maps_errors_loopback() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let server = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut count = 0usize;
        while count < 2 && Instant::now() < deadline {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    if let Ok((_path, req)) = read_http_request(&mut stream) {
                        let id = req.get("id").cloned().unwrap_or(json!(1));
                        if count == 0 {
                            write_http_json(
                                &mut stream,
                                200,
                                &json!({"jsonrpc":"2.0","id":id,"error":{"code":-32005,"message":"rate limited"}}),
                            );
                        } else {
                            let body = "gateway down";
                            let resp = format!(
                                "HTTP/1.1 502 Bad Gateway\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                                body.len(),
                                body
                            );
                            let _ = stream.write_all(resp.as_bytes());
                        }
                        count += 1;
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(5));
                }
                Err(_) => break,
            }
        }
    });
    let mut rpc = CurlRpc::new(&format!(
        "http://127.0.0.1:{}/KEY012345678901234567890123456789",
        addr.port()
    ));
    let e1 = rpc.get_block_number().unwrap_err();
    assert!(e1.contains("rate limited"), "{e1}");
    let e2 = rpc.get_block_number().unwrap_err();
    assert!(e2.contains("502") && e2.contains("gateway down"), "{e2}");
    server.join().unwrap();
}

// ───────────────────────────── external watcher client ─────────────────────────────

#[test]
fn external_watcher_client_loopback_subscribe_notification() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        let (mut stream, path, mut reader) = ws_accept(&listener).unwrap();
        assert!(path.contains("SECRETKEY"));
        // Receive eth_subscribe for pool:<pair>
        let ev = read_ws_client_frame(&mut stream, &mut reader).unwrap();
        let req: Value = match ev {
            IncomingEvent::Text(s) => serde_json::from_str(&s).unwrap(),
            other => panic!("expected subscribe, got {other:?}"),
        };
        assert_eq!(req["method"], "eth_subscribe");
        let sub_id = "0xsub1";
        send_ws_json(
            &mut stream,
            &json!({"jsonrpc":"2.0","id":req["id"],"result":sub_id}),
        );
        // Notification for the subscribed pool
        send_ws_json(
            &mut stream,
            &json!({
                "jsonrpc":"2.0","method":"eth_subscription",
                "params":{"subscription":sub_id,"result":{"address":"0xpair","data":"0x"}}
            }),
        );
        thread::sleep(Duration::from_millis(300));
    });
    let clock = Rc::new(CoreTestClock::new(1_700_000_000_000.0));
    let handle = WatcherClientHandle::production(
        &format!("ws://127.0.0.1:{}/ws/SECRETKEY", addr.port()),
        Some(100_000.0),
        clock.clone(),
    )
    .unwrap();
    let mut client = handle.clone();
    client.connect();
    // Pump until open, then subscribe and pump until notification.
    let mut opened = false;
    assert!(wait_until(5000, || {
        let _ = handle.pump(clock.now_ms());
        if !opened && client.is_open() {
            client
                .add_subscription(
                    "pool:0xpair",
                    json!(["logs", {"address":"0xpair","topics":[["0x1"]]}]),
                )
                .unwrap();
            opened = true;
        }
        opened
    }));
    let mut got = Vec::new();
    assert!(wait_until(5000, || {
        got.extend(handle.pump(clock.now_ms()));
        !got.is_empty()
    }));
    assert_eq!(got[0].0, "pool:0xpair");
    assert_eq!(got[0].1["address"], "0xpair");
    client.stop();
    server.join().unwrap();
    // SimpleTimer: absolute scheduling from injected clock.
    let mut timer = SimpleTimer::new(clock.clone());
    let h = timer.set_timeout(1000.0, TimerAction::Ping);
    assert!(timer.pop_due(clock.now_ms()).is_empty());
    clock.advance(1000.0);
    assert_eq!(timer.pop_due(clock.now_ms()).len(), 1);
    timer.clear(h);
}

struct CoreTestClock {
    inner: Rc<RefCell<f64>>,
}
impl CoreTestClock {
    fn new(now: f64) -> Self {
        Self {
            inner: Rc::new(RefCell::new(now)),
        }
    }
    fn now_ms(&self) -> f64 {
        *self.inner.borrow()
    }
    fn advance(&self, delta: f64) {
        *self.inner.borrow_mut() += delta;
    }
}
impl richer_core::time::Clock for CoreTestClock {
    fn now_ms(&self) -> f64 {
        *self.inner.borrow()
    }
}

// Engine compile-time only dependencies (keeps helper imports used).
#[allow(dead_code)]
fn _unused_imports_keep<T: Callbacks + FactorSink + TokenPoolSink + LatencySink + Sleeper + Logger>(
    _: T,
) {
}
