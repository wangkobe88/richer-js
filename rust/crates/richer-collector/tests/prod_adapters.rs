//! M4 production adapter tests (zero external network / real keys).
//! Uses local loopback HTTP/WS servers and recorded protocol frames.

mod support;

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use richer_collector::adapters::{
    build_curl_args, build_curl_config, collector_rpc_for_platform, curl_failure_message,
    parse_curl_stdout, run_curl_raw, write_curl_config_file, CurlRpc, HttpRpcProvider,
    JsonRpcTransport, RpcClient,
};
use richer_collector::collector_host::{
    CollectorRuntime, EventWriterHandle, RuntimeDeps, SharedDbClient,
};
use richer_collector::config::{
    EnvConfig, Platform, SenderResolveConfig, BSC_DATASEED_RPC_URL,
    FM_DEFAULT_TOKEN_MANAGER_V2,
};
use richer_collector::external_market::external_market_watcher::{
    NoopLogger as WatcherNoopLogger, WatcherConfig, WatcherWsClient,
};
use richer_collector::external_market::ankr_ws_client::{Timer, TimerAction};
use richer_collector::external_market::pool_discovery::{BlockTag, EvmRpc};
use richer_collector::external_market::prod::{
    build_production_watcher, resolve_prod_watcher_urls, SimpleTimer, WatcherClientHandle,
};
use richer_collector::rpc::http_provider_factory;
use richer_collector::sender_resolver::{SenderResolver, SrProvider};
use richer_collector::sinks::{
    Callbacks, ChainRpc, Clock, DbClient, DbError, FactorSink, LatencySink, Logger, NoopSleeper,
    RecordingLogger, SelectQuery, SharedClock, Sleeper, TickHooks, TokenPoolSink, WsTransport,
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
    check_openssl_available, check_openssl_available_for, openssl_s_client_args,
    openssl_s_client_args_with_ca, parse_ws_url, ThreadedWsTransport, WsTransportConfig,
};
use richer_collector::wss_event_writer::WssEventWriter;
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
    let mut reader = FrameReader::new_for_client_frames(1 << 20);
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
        eprintln!("skip threaded_ws_transport_tls_loopback_with_openssl_s_client: openssl/python3 unavailable");
        return;
    }
    if check_openssl_available().is_err() {
        eprintln!("skip threaded_ws_transport_tls_loopback_with_openssl_s_client: openssl check failed");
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


// ───────────────────────────── QA M4 B1–B5 / N regression tests ─────────────────────────────

struct ScriptedTransport {
    seen: Arc<Mutex<Vec<(String, String)>>>,
    results: Arc<Mutex<VecDeque<Result<Value, String>>>>,
}

impl ScriptedTransport {
    fn new(results: Vec<Result<Value, String>>) -> (Self, Arc<Mutex<Vec<(String, String)>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        (
            Self {
                seen: seen.clone(),
                results: Arc::new(Mutex::new(VecDeque::from(results))),
            },
            seen,
        )
    }
}

impl JsonRpcTransport for ScriptedTransport {
    fn call(
        &mut self,
        url: &str,
        method: &str,
        _params: &Value,
        _timeout_ms: u64,
    ) -> Result<Value, String> {
        self.seen
            .lock()
            .unwrap()
            .push((url.to_string(), method.to_string()));
        self.results
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or_else(|| Err("no scripted response".into()))
    }
}

fn rpc_with_scripted(
    results: Vec<Result<Value, String>>,
) -> (CurlRpc, Arc<Mutex<Vec<(String, String)>>>) {
    let (t, seen) = ScriptedTransport::new(results);
    (CurlRpc::with_transport("https://rpc.test", Box::new(t)), seen)
}

fn helper_rpc_with_scripted(
    results: Vec<Result<Value, String>>,
) -> (CurlRpc, Arc<Mutex<Vec<(String, String)>>>) {
    let (t, seen) = ScriptedTransport::new(results);
    (
        CurlRpc::with_transport(
            "https://rpc.test",
            Box::new(ScriptedTransport::new(vec![]).0),
        )
        .with_helper_transport("https://helper.test", Box::new(t)),
        seen,
    )
}

fn token_rpc_with_scripted(
    results: Vec<Result<Value, String>>,
) -> (CurlRpc, Arc<Mutex<Vec<(String, String)>>>) {
    let (t, seen) = ScriptedTransport::new(results);
    (
        CurlRpc::with_transport(
            "https://rpc.test",
            Box::new(ScriptedTransport::new(vec![]).0),
        )
        .with_token_create_backfill_transport("https://tcb.test", Box::new(t)),
        seen,
    )
}

#[test]
fn evm_rpc_slot0_decodes_ethers_vectors_all_fields() {
    // Vectors generated with ethers@6.16.0 `AbiCoder.encode([uint160,int24,
    // uint16,uint16,uint16,uint8,bool], ...)` for `slot0()` (7-word layout).
    let vectors: [(&str, &str, i64, u16, u16, u16, u8, bool); 6] = [
        (
            "0x000000000000000000000000fffd8963efd1fc6a506488495d951d5263988d25fffffffffffffffffffffffffffffffffffffffffffffffffffffffffff27618000000000000000000000000000000000000000000000000000000000000000c0000000000000000000000000000000000000000000000000000000000000190000000000000000000000000000000000000000000000000000000000000019100000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000001",
            "1461446703485210103287273052203988822378723970341",
            -887272,
            12,
            400,
            401,
            2,
            true,
        ),
        (
            "0x0000000000000000000000000000000000000001000000000000000000000000ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
            "79228162514264337593543950336",
            -1,
            0,
            0,
            0,
            0,
            false,
        ),
        (
            "0x0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
            "0",
            0,
            0,
            0,
            0,
            0,
            false,
        ),
        (
            "0x0000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000300000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000001",
            "79228162514264337593543950336",
            1,
            1,
            2,
            3,
            1,
            true,
        ),
        (
            "0x000000000000000000000000fffd8963efd1fc6a506488495d951d5263988d2500000000000000000000000000000000000000000000000000000000000d89e8000000000000000000000000000000000000000000000000000000000000ffff000000000000000000000000000000000000000000000000000000000000ffff000000000000000000000000000000000000000000000000000000000000ffff00000000000000000000000000000000000000000000000000000000000000ff0000000000000000000000000000000000000000000000000000000000000001",
            "1461446703485210103287273052203988822378723970341",
            887272,
            65535,
            65535,
            65535,
            255,
            true,
        ),
        (
            "0x000000000000000000000000000000000000638392cdbdce1d11094fa7a9fd3500000000000000000000000000000000000000000000000000000000000318a7000000000000000000000000000000000000000000000000000000000000003100000000000000000000000000000000000000000000000000000000000003e800000000000000000000000000000000000000000000000000000000000003e800000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001",
            "2018382873588440326581633304624437",
            202919,
            49,
            1000,
            1000,
            0,
            true,
        ),
    ];
    let results: Vec<Result<Value, String>> = vectors
        .iter()
        .map(|v| Ok(Value::String(v.0.to_string())))
        .collect();
    let (rpc, seen) = rpc_with_scripted(results);
    let pool = "0x00000000000000000000000000000000000000f2";
    for (i, v) in vectors.iter().enumerate() {
        let slot = EvmRpc::slot0(&rpc, pool, BlockTag::Latest).unwrap();
        assert_eq!(slot.sqrt_price_x96.to_dec_string(), v.1, "sqrt vec {i}");
        assert_eq!(slot.tick, v.2, "tick vec {i}");
        assert_eq!(slot.observation_index, v.3, "obsIndex vec {i}");
        assert_eq!(slot.observation_cardinality, v.4, "obsCard vec {i}");
        assert_eq!(slot.observation_cardinality_next, v.5, "obsNext vec {i}");
        assert_eq!(slot.fee_protocol, v.6, "feeProtocol vec {i}");
        assert_eq!(slot.unlocked, v.7, "unlocked vec {i}");
    }
    let calls = seen.lock().unwrap();
    assert_eq!(calls.len(), vectors.len());
    assert!(calls
        .iter()
        .all(|(url, method)| url == "https://rpc.test" && method == "eth_call"));
}

#[test]
fn evm_rpc_observations_ethers_vectors_and_56bit_masking() {
    let obs = "0x000000000000000000000000000000000000000000000000000000006553f10000000000000000000000000000000000000000000000000000007048860ddf790000000000000000000000000000000000000000000000000003824430f8500d0000000000000000000000000000000000000000000000000000000000000001";
    let obs_raw = "0x000000000000000000000000000000000000000000000000000001006553f100000000000000000000000000000000000000000000000000100000000000007b00000000000000000000000000000000000000100000000000000000000001c80000000000000000000000000000000000000000000000000000000000000001";
    let (rpc, _seen) = rpc_with_scripted(vec![
        Ok(Value::String(obs.to_string())),
        Ok(Value::String(obs_raw.to_string())),
    ]);
    let pool = "0x00000000000000000000000000000000000000f2";
    let a = EvmRpc::observations(&rpc, pool, 1, BlockTag::Latest).unwrap();
    assert_eq!(a.block_timestamp, 1700000000);
    assert_eq!(a.tick_cumulative, 123456789012345);
    assert_eq!(a.seconds_per_liquidity_cumulative_x128, 987654321098765);
    assert!(a.initialized);
    // Raw words with bits above ABI width set: ethers `uint32/uint56` decode
    // masks to low bits (obsrawdec = 1700000000, 123, 456, true).
    let b = EvmRpc::observations(&rpc, pool, 2, BlockTag::Latest).unwrap();
    assert_eq!(b.block_timestamp, 1700000000);
    assert_eq!(b.tick_cumulative, 123);
    assert_eq!(b.seconds_per_liquidity_cumulative_x128, 456);
    assert!(b.initialized);
}

#[test]
fn rpc_decoders_reject_malformed_results_without_panic() {
    let path = vec![
        "0x55d398326f99059ff775485246999027b3197955".to_string(),
        "0x00000000000000000000000000000000000000c1".to_string(),
    ];
    let max_word = "f".repeat(64);
    let high_bits_word = format!("{}{}", "ff".repeat(24), hex_u64(1));
    let mul_overflow_len = format!("{:064x}", (usize::MAX / 32 + 1) as u128);
    let trailing_words = format!(
        "0x{}{}{}{}{}",
        hex_u64(32),
        hex_u64(2),
        hex_u64(1),
        hex_u64(2),
        hex_u64(9)
    );
    let malformed_uints = vec![
        "0x".to_string(),
        format!("0x{}", hex_u64(0)),
        format!("0x{}{}", max_word, hex_u64(1)),
        format!("0x{}{}{}", hex_u64(33), hex_u64(1), hex_u64(1)),
        format!("0x{}{}", hex_u64(32), max_word),
        format!("0x{}{}", hex_u64(32), high_bits_word),
        format!("0x{}{}", hex_u64(32), mul_overflow_len),
        format!("0x{}{}{}", hex_u64(32), hex_u64(2), hex_u64(1)),
        trailing_words,
        "0x123".to_string(),
        "0xzz".to_string(),
    ];
    let mut results: Vec<Result<Value, String>> = malformed_uints
        .iter()
        .map(|h| Ok(Value::String(h.clone())))
        .collect();
    results.push(Ok(Value::Null));
    results.push(Ok(json!(12)));
    results.push(Err("transport boom".into()));
    let valid_arr = "0x00000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000003000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000020000000000000100000000000000000000000000000000000000000000000007";
    results.push(Ok(Value::String(valid_arr.to_string())));
    let (mut rpc, _seen) = rpc_with_scripted(results);
    for (i, _) in malformed_uints.iter().enumerate() {
        let err = rpc
            .router_get_amounts_out("1000000000000000000", &path)
            .unwrap_err();
        assert!(!err.is_empty(), "malformed uint[] #{i}");
    }
    assert!(rpc
        .router_get_amounts_out("1000000000000000000", &path)
        .is_err());
    assert!(rpc
        .router_get_amounts_out("1000000000000000000", &path)
        .is_err());
    assert!(rpc
        .router_get_amounts_out("1000000000000000000", &path)
        .is_err());
    let ok = rpc
        .router_get_amounts_out("1000000000000000000", &path)
        .unwrap();
    assert_eq!(
        ok,
        vec![
            "1".to_string(),
            "2".to_string(),
            "1606938044258990275541962092341162602522202993782792835301383".to_string()
        ]
    );

    // Fixed-word decoders: empty / truncated / trailing / bad hex / non-string.
    let seven_word_valid = "0x0000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000300000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000001";
    let slot0_malformed = vec![
        "0x".to_string(),
        format!("0x{}", "00".repeat(32 * 6)),
        format!("{}{}", seven_word_valid, hex_u64(0)),
        "0x123".to_string(),
        "0xzz".to_string(),
    ];
    let mut results: Vec<Result<Value, String>> = slot0_malformed
        .iter()
        .map(|h| Ok(Value::String(h.clone())))
        .collect();
    results.push(Ok(Value::Null));
    results.push(Ok(Value::String(seven_word_valid.to_string())));
    let (rpc, _seen) = rpc_with_scripted(results);
    let pool = "0x00000000000000000000000000000000000000f2";
    for _ in 0..slot0_malformed.len() {
        assert!(EvmRpc::slot0(&rpc, pool, BlockTag::Latest).is_err());
    }
    assert!(EvmRpc::slot0(&rpc, pool, BlockTag::Latest).is_err());
    let slot = EvmRpc::slot0(&rpc, pool, BlockTag::Latest).unwrap();
    assert_eq!(slot.tick, 1);

    // observations malformed
    let obs_valid = "0x000000000000000000000000000000000000000000000000000000006553f10000000000000000000000000000000000000000000000000000007048860ddf790000000000000000000000000000000000000000000000000003824430f8500d0000000000000000000000000000000000000000000000000000000000000001";
    let obs_malformed = vec![
        "0x".to_string(),
        format!("0x{}", "00".repeat(32 * 3)),
        format!("{}{}", obs_valid, hex_u64(0)),
        "0x123".to_string(),
        "0xzz".to_string(),
    ];
    let mut results: Vec<Result<Value, String>> = obs_malformed
        .iter()
        .map(|h| Ok(Value::String(h.clone())))
        .collect();
    results.push(Ok(Value::Null));
    results.push(Ok(Value::String(obs_valid.to_string())));
    let (rpc, _seen) = rpc_with_scripted(results);
    for _ in 0..obs_malformed.len() {
        assert!(EvmRpc::observations(&rpc, pool, 0, BlockTag::Latest).is_err());
    }
    assert!(EvmRpc::observations(&rpc, pool, 0, BlockTag::Latest).is_err());
    assert_eq!(
        EvmRpc::observations(&rpc, pool, 0, BlockTag::Latest)
            .unwrap()
            .block_timestamp,
        1700000000
    );

    // pair_reserves (ChainRpc) + get_reserves (EvmRpc): require exactly 3 words.
    let reserves_ok = format!("0x{}{}{}", hex_u64(1000), hex_u64(2000), hex_u64(99));
    let reserves_bad = vec![
        "0x".to_string(),
        format!("0x{}", "00".repeat(32 * 2)),
        format!("{}{}", reserves_ok, hex_u64(0)),
        "0xzz".to_string(),
    ];
    let mut results: Vec<Result<Value, String>> = Vec::new();
    for b in &reserves_bad {
        results.push(Ok(Value::String(b.clone())));
    }
    results.push(Ok(Value::String(reserves_ok.clone())));
    for b in &reserves_bad {
        results.push(Ok(Value::String(b.clone())));
    }
    results.push(Ok(Value::String(reserves_ok.clone())));
    let (mut rpc, _seen) = rpc_with_scripted(results);
    for _ in 0..reserves_bad.len() {
        assert!(rpc.pair_reserves(pool).is_err());
    }
    assert_eq!(
        rpc.pair_reserves(pool).unwrap(),
        ("1000".to_string(), "2000".to_string())
    );
    for _ in 0..reserves_bad.len() {
        assert!(EvmRpc::get_reserves(&rpc, pool, BlockTag::Latest).is_err());
    }
    let (r0, r1, ts) = EvmRpc::get_reserves(&rpc, pool, BlockTag::Latest).unwrap();
    assert_eq!(r0.to_dec_string(), "1000");
    assert_eq!(r1.to_dec_string(), "2000");
    assert_eq!(ts, 99);

    // address / uint single-word decoders
    let word_ok = format!("0x{}", hex_u64(6));
    let bad_words = vec![
        "0x".to_string(),
        format!("0x{}", "00".repeat(16)),
        format!("{}{}", word_ok, hex_u64(0)),
        "0x123".to_string(),
        "0xzz".to_string(),
    ];
    let mut results: Vec<Result<Value, String>> = Vec::new();
    // EvmRpc liquidity
    for b in &bad_words {
        results.push(Ok(Value::String(b.clone())));
    }
    results.push(Ok(Value::String(word_ok.clone())));
    // EvmRpc balance_of
    for b in &bad_words {
        results.push(Ok(Value::String(b.clone())));
    }
    results.push(Ok(Value::String(word_ok.clone())));
    // EvmRpc decimals
    for b in &bad_words {
        results.push(Ok(Value::String(b.clone())));
    }
    results.push(Ok(Value::String(word_ok.clone())));
    // EvmRpc token0 / token1 / get_pair / get_pool
    for _m in 0..4 {
        for b in &bad_words {
            results.push(Ok(Value::String(b.clone())));
        }
        let addr_word = format!("0x{}", word_addr("0x00000000000000000000000000000000000000c1"));
        results.push(Ok(Value::String(addr_word)));
    }
    // ChainRpc pair_token0 / factory_get_pair / v3_factory_get_pool / v3_liquidity / erc20_decimals
    for _m in 0..5 {
        for b in &bad_words {
            results.push(Ok(Value::String(b.clone())));
        }
        let ok_word = if _m >= 3 {
            word_ok.clone()
        } else {
            format!("0x{}", word_addr("0x00000000000000000000000000000000000000c1"))
        };
        results.push(Ok(Value::String(ok_word)));
    }
    let (mut rpc, _seen) = rpc_with_scripted(results);
    for _ in 0..bad_words.len() {
        assert!(EvmRpc::liquidity(&rpc, pool, BlockTag::Latest).is_err());
    }
    assert_eq!(
        EvmRpc::liquidity(&rpc, pool, BlockTag::Latest)
            .unwrap()
            .to_dec_string(),
        "6"
    );
    let owner = "0x00000000000000000000000000000000000000c2";
    for _ in 0..bad_words.len() {
        assert!(EvmRpc::balance_of(&rpc, pool, owner, BlockTag::Latest).is_err());
    }
    assert_eq!(
        EvmRpc::balance_of(&rpc, pool, owner, BlockTag::Latest)
            .unwrap()
            .to_dec_string(),
        "6"
    );
    for _ in 0..bad_words.len() {
        assert!(EvmRpc::decimals(&rpc, pool, BlockTag::Latest).is_err());
    }
    assert_eq!(EvmRpc::decimals(&rpc, pool, BlockTag::Latest).unwrap(), 6);
    for _ in 0..bad_words.len() {
        assert!(EvmRpc::token0(&rpc, pool, BlockTag::Latest).is_err());
    }
    assert_eq!(
        EvmRpc::token0(&rpc, pool, BlockTag::Latest).unwrap(),
        "0x00000000000000000000000000000000000000c1"
    );
    for _ in 0..bad_words.len() {
        assert!(EvmRpc::token1(&rpc, pool, BlockTag::Latest).is_err());
    }
    assert_eq!(
        EvmRpc::token1(&rpc, pool, BlockTag::Latest).unwrap(),
        "0x00000000000000000000000000000000000000c1"
    );
    for _ in 0..bad_words.len() {
        assert!(EvmRpc::get_pair(&rpc, owner, pool, BlockTag::Latest).is_err());
    }
    assert_eq!(
        EvmRpc::get_pair(&rpc, owner, pool, BlockTag::Latest).unwrap(),
        "0x00000000000000000000000000000000000000c1"
    );
    for _ in 0..bad_words.len() {
        assert!(EvmRpc::get_pool(&rpc, pool, owner, pool, 500, BlockTag::Latest).is_err());
    }
    assert_eq!(
        EvmRpc::get_pool(&rpc, pool, owner, pool, 500, BlockTag::Latest).unwrap(),
        "0x00000000000000000000000000000000000000c1"
    );
    for _ in 0..bad_words.len() {
        assert!(rpc.pair_token0(pool).is_err());
    }
    assert_eq!(rpc.pair_token0(pool).unwrap(), "0x00000000000000000000000000000000000000c1");
    for _ in 0..bad_words.len() {
        assert!(rpc.factory_get_pair(owner, pool).is_err());
    }
    assert_eq!(
        rpc.factory_get_pair(owner, pool).unwrap().as_deref(),
        Some("0x00000000000000000000000000000000000000c1")
    );
    for _ in 0..bad_words.len() {
        assert!(rpc.v3_factory_get_pool(owner, pool, 500).is_err());
    }
    assert_eq!(
        rpc.v3_factory_get_pool(owner, pool, 500).unwrap().as_deref(),
        Some("0x00000000000000000000000000000000000000c1")
    );
    for _ in 0..bad_words.len() {
        assert!(rpc.v3_liquidity(pool).is_err());
    }
    assert_eq!(rpc.v3_liquidity(pool).unwrap(), "6");
    for _ in 0..bad_words.len() {
        assert!(rpc.erc20_decimals(pool).is_err());
    }
    assert_eq!(rpc.erc20_decimals(pool).unwrap(), 6.0);

    // helper getTokenInfo (helper client) + tm2 fixed word-count/value checks
    let helper_bad = vec![
        "0x".to_string(),
        format!("0x{}", "00".repeat(32 * 11)),
        format!("{}{}", "00".repeat(32 * 11), hex_u64(2)),
        "0x123".to_string(),
        "0xzz".to_string(),
    ];
    let mut results: Vec<Result<Value, String>> = helper_bad
        .iter()
        .map(|h| Ok(Value::String(h.clone())))
        .collect();
    results.push(Ok(Value::Null));
    let helper_ok = format!("0x{}{}", "00".repeat(32 * 11), hex_u64(1));
    results.push(Ok(Value::String(helper_ok)));
    let (mut rpc, seen) = helper_rpc_with_scripted(results);
    for _ in 0..helper_bad.len() {
        assert!(rpc.helper_get_token_info("0x00000000000000000000000000000000000000c1", None).is_err());
    }
    assert!(rpc.helper_get_token_info("0x00000000000000000000000000000000000000c1", None).is_err());
    assert!(rpc.helper_get_token_info("0x00000000000000000000000000000000000000c1", None).unwrap().liquidity_added);
    assert!(seen
        .lock()
        .unwrap()
        .iter()
        .all(|(u, m)| u == "https://helper.test" && m == "eth_call"));

    let tm2_bad = vec![
        "0x".to_string(),
        format!("0x{}", "00".repeat(32 * 12)),
        format!("{}{}", "00".repeat(32 * 13), hex_u64(0)),
        "0x123".to_string(),
        "0xzz".to_string(),
    ];
    let mut results: Vec<Result<Value, String>> = tm2_bad
        .iter()
        .map(|h| Ok(Value::String(h.clone())))
        .collect();
    results.push(Ok(Value::String(format!("0x{}", "00".repeat(32 * 13)))));
    let (mut rpc, _seen) = rpc_with_scripted(results);
    for _ in 0..tm2_bad.len() {
        assert!(rpc.tm2_token_infos("0x00000000000000000000000000000000000000c1").is_err());
    }
    assert_eq!(
        rpc.tm2_token_infos("0x00000000000000000000000000000000000000c1")
            .unwrap()
            .max_raising_wei,
        "0"
    );

    // symbol(): dynamic string decoder malformed vectors
    let sym_ok = "0x0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000850455045f09f9a80000000000000000000000000000000000000000000000000";
    let sym_bad = vec![
        "0x".to_string(),
        format!("0x{}", hex_u64(32)),
        format!("0x{}{}", max_word, max_word),
        format!("0x{}{}{}", hex_u64(32), max_word, "00".repeat(32)),
        format!("0x{}{}", hex_u64(32), hex_u64(64)),
        format!("0x{}{}{}", hex_u64(32), hex_u64(2), format!("{}{}", "fffe", "00".repeat(30))),
        "0x123".to_string(),
        "0xzz".to_string(),
    ];
    let mut results: Vec<Result<Value, String>> = sym_bad
        .iter()
        .map(|h| Ok(Value::String(h.clone())))
        .collect();
    results.push(Ok(Value::Null));
    results.push(Ok(Value::String(sym_ok.to_string())));
    let (rpc, _seen) = rpc_with_scripted(results);
    for _ in 0..sym_bad.len() {
        assert!(EvmRpc::symbol(&rpc, pool, BlockTag::Latest).is_err());
    }
    assert!(EvmRpc::symbol(&rpc, pool, BlockTag::Latest).is_err());
    assert_eq!(
        EvmRpc::symbol(&rpc, pool, BlockTag::Latest).unwrap(),
        "PEPE🚀"
    );
}

#[test]
fn role_specific_rpc_clients_route_separately() {
    let (mut rpc, tcb_seen) = token_rpc_with_scripted(vec![
        Ok(json!("0xb")),
        Ok(json!([])),
        Ok(json!({"timestamp":"0x6553f100"})),
    ]);
    rpc = rpc.with_quote_backfill_transport(
        "https://quote.test",
        Box::new(ScriptedTransport::new(vec![
            Ok(json!("0x16")),
            Ok(json!([])),
        ])
        .0),
    );
    // quote_seen is not needed: distinct URLs + distinct block numbers prove routing.
    let addrs = vec!["0x5c952063c7fc8610ffdb798152d69f0b9550762b".to_string()];
    assert_eq!(rpc.token_create_backfill_block_number().unwrap(), 11);
    assert_eq!(
        rpc.token_create_backfill_get_logs(&addrs, 1, 2, FM_TOKEN_CREATE_TOPIC0)
            .unwrap(),
        Vec::new()
    );
    assert_eq!(
        rpc.token_create_backfill_block_timestamp_sec(3).unwrap(),
        Some(0x6553f100 as f64)
    );
    assert_eq!(rpc.quote_backfill_block_number().unwrap(), 22);
    assert_eq!(
        rpc.quote_backfill_get_logs_single(&addrs[0], 4, 5, FL_TOKEN_QUOTE_SET_TOPIC0)
            .unwrap(),
        Vec::new()
    );
    let tcb = tcb_seen.lock().unwrap();
    assert_eq!(tcb.len(), 3);
    assert!(tcb.iter().all(|(u, _)| u == "https://tcb.test"));
    assert_eq!(tcb[0].1, "eth_blockNumber");
    assert_eq!(tcb[1].1, "eth_getLogs");
    assert_eq!(tcb[2].1, "eth_getBlockByNumber");
}


#[test]
fn prod_watcher_url_error_does_not_leak_secret_urls() {
    let cfg = WatcherConfig::from_json(&json!({
        "wsUrl": "wss://custom.example/SECRET_PATH_0123456789abcdef",
        "pingIntervalMs": 100
    }));
    let err = resolve_prod_watcher_urls(&cfg, &EnvConfig::new()).unwrap_err();
    for needle in ["SECRET_PATH", "custom.example", "wss://", "0123456789abcdef"] {
        assert!(!err.contains(needle), "leaked {needle} in {err}");
    }
    let cfg2 = WatcherConfig::from_json(&json!({
        "wsUrl": "wss://user:pass@custom.example/SECRET_PATH?apikey=SECRET_QUERY"
    }));
    let err2 = resolve_prod_watcher_urls(&cfg2, &EnvConfig::new()).unwrap_err();
    for needle in ["SECRET", "user:pass", "custom.example", "apikey"] {
        assert!(!err2.contains(needle), "leaked {needle} in {err2}");
    }
    // Standard ANKR-shaped wsUrl can still derive the HTTP endpoint.
    let key = "012345678901234567890123456789";
    let cfg3 = WatcherConfig::from_json(&json!({
        "wsUrl": format!("wss://rpc.ankr.com/bsc/ws/{key}")
    }));
    let (ws, http) = resolve_prod_watcher_urls(&cfg3, &EnvConfig::new()).unwrap();
    assert_eq!(ws, format!("wss://rpc.ankr.com/bsc/ws/{key}"));
    assert_eq!(http, format!("https://rpc.ankr.com/bsc/{key}"));
}

#[test]
fn watcher_prod_forwards_tunables_and_builds_without_network() {
    let cfg = WatcherConfig::from_json(&json!({
        "wsUrl": "ws://127.0.0.1:1/ws/SECRETKEY_WATCHER_0123456789",
        "httpUrl": "http://127.0.0.1:1",
        "pingIntervalMs": 1234,
        "heartbeatMs": 2345,
        "rpcTimeoutMs": 3456,
        "subAckMs": 4567,
        "reconnectMinMs": 5678,
        "reconnectMaxMs": 6789,
        "fetchTimeoutMs": 999,
        "quoteRateTtlMs": 888
    }));
    let clock: Rc<dyn richer_core::time::Clock> = Rc::new(CoreTestClock::new(0.0));
    let handle = WatcherClientHandle::production_with_watcher_config(
        &cfg,
        "ws://127.0.0.1:1/ws/SECRETKEY_WATCHER_0123456789",
        clock.clone(),
    )
    .unwrap();
    {
        let rc = handle.inner_rc();
        let g = rc.borrow();
        assert_eq!(g.client.config.ping_interval_ms, 1234.0);
        assert_eq!(g.client.config.heartbeat_ms, 2345.0);
        assert_eq!(g.client.config.rpc_timeout_ms, 3456.0);
        assert_eq!(g.client.config.sub_ack_ms, 4567.0);
        assert_eq!(g.client.config.reconnect_min_ms, 5678.0);
        assert_eq!(g.client.config.reconnect_max_ms, 6789.0);
    }
    let (_watcher, h2) = build_production_watcher(
        cfg,
        &EnvConfig::new(),
        "exp-watch".to_string(),
        clock,
        Box::new(WatcherNoopLogger),
        Box::new(|_| {}),
    )
    .unwrap();
    assert_eq!(
        h2.inner_rc().borrow().client.config.heartbeat_ms,
        2345.0
    );
    assert_eq!(h2.inner_rc().borrow().client.config.ping_interval_ms, 1234.0);
}

#[test]
fn host_of_url_redacts_query_and_userinfo() {
    let prov = HttpRpcProvider::new(
        "https://user:pass@rpc.example:8545/path?apikey=SECRET_QUERY",
        Box::new(ScriptedTransport::new(vec![]).0),
    );
    assert_eq!(prov.host(), "rpc.example:8545");
    assert!(!prov.host().contains("SECRET"));
    let prov2 = HttpRpcProvider::new(
        "https://rpc.example?apikey=SECRET_QUERY#frag",
        Box::new(ScriptedTransport::new(vec![]).0),
    );
    assert_eq!(prov2.host(), "rpc.example");
    let prov3 = HttpRpcProvider::new(
        "https://[::1]:8545/path?apikey=SECRET",
        Box::new(ScriptedTransport::new(vec![]).0),
    );
    assert_eq!(prov3.host(), "[::1]:8545");
}

#[test]
fn sender_resolver_rpc_pool_log_redacts_url_query_secrets() {
    struct HostProvider;
    impl SrProvider for HostProvider {
        fn host(&self) -> String {
            "rpc.example:8545".to_string()
        }
        fn request(&mut self, _method: &str, _params: &Value) -> Result<Value, String> {
            Ok(Value::Null)
        }
    }
    let logger = Rc::new(RecordingLogger::new());
    let clock = SharedClock::new(1_700_000_000_000.0);
    let mut cfg = SenderResolveConfig::default_config();
    cfg.enabled = true;
    cfg.rpc_mode = "urls".into();
    cfg.rpc_urls = Some(vec![
        "https://user:pass@rpc.example:8545/?apikey=SECRET_QUERY".to_string(),
    ]);
    cfg.retry_limit = 0.0;
    cfg.router_event_map = false;
    let mut resolver = SenderResolver::new(
        cfg,
        EnvConfig::new(),
        Rc::new(clock.clone()),
        logger.clone(),
        None,
    );
    resolver.set_provider_factory(Box::new(|_url: &str| Box::new(HostProvider)));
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
    resolver.pump_timers(1_700_000_000_000.0);
    let msgs = logger.messages().join("\n");
    assert!(msgs.contains("RPC 池就绪: rpc.example:8545"), "{msgs}");
    assert!(!msgs.contains("SECRET_QUERY"), "{msgs}");
    assert!(!msgs.contains("user:pass"), "{msgs}");
}

#[test]
fn curl_failure_messages_never_echo_stderr_url_or_secrets() {
    let simulated = "curl: (3) bad range specification in URL position 9:\nhttp://[::1/SECRET_CURL_KEY_0123456789\n        ^\nAuthorization: Bearer SECRET_AUTH_0123456789\n{\"secret\":\"SECRET_BODY_0123456789\"}";
    for code in [
        None,
        Some(2),
        Some(3),
        Some(5),
        Some(6),
        Some(7),
        Some(28),
        Some(35),
        Some(52),
        Some(60),
        Some(99),
    ] {
        let msg = curl_failure_message(code, 5000, simulated);
        assert!(!msg.is_empty());
        for needle in ["SECRET_CURL_KEY", "SECRET_AUTH", "SECRET_BODY", "http://", "Authorization"] {
            assert!(!msg.contains(needle), "code={code:?} leaked {needle}: {msg}");
        }
    }
    assert_eq!(
        curl_failure_message(Some(28), 5000, simulated),
        "请求超时（超过 5 秒）"
    );
    assert!(curl_failure_message(Some(3), 5000, simulated).contains("URL 格式非法"));
    assert!(curl_failure_message(Some(6), 5000, simulated).contains("域名解析失败"));
    assert!(curl_failure_message(Some(7), 5000, simulated).contains("连接失败"));
    assert!(curl_failure_message(Some(60), 5000, simulated).contains("TLS"));
}

#[test]
fn curl_malformed_url_error_does_not_leak_secret() {
    let req = HttpRequest {
        method: "POST".into(),
        url: "http://[::1/SECRET_CURL_KEY_0123456789".into(),
        headers: vec![
            ("apikey".into(), "SECRET_HEADER_KEY_abcdef".into()),
            ("Authorization".into(), "Bearer SECRET_AUTH_abcdef".into()),
        ],
        body: Some("{\"secret\":\"SECRET_BODY_abcdef\"}".into()),
        timeout_ms: 2000,
    };
    let err = run_curl_raw(&req, 2000).unwrap_err();
    for needle in [
        "SECRET_CURL_KEY",
        "SECRET_HEADER_KEY",
        "SECRET_AUTH",
        "SECRET_BODY",
        "http://",
    ] {
        assert!(!err.contains(needle), "leaked {needle}: {err}");
    }
    assert!(err.contains("curl"), "diagnostic message expected: {err}");
}

#[test]
fn curl_timeout_and_connection_refused_errors_are_sanitized() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        if let Ok((_s, _)) = listener.accept() {
            thread::sleep(Duration::from_millis(1500));
        }
    });
    let req = HttpRequest {
        method: "GET".into(),
        url: format!("http://127.0.0.1:{}/SECRET_TIMEOUT_PATH_0123456789", addr.port()),
        headers: vec![("Authorization".into(), "Bearer SECRET_AUTH_TIMEOUT".into())],
        body: None,
        timeout_ms: 1000,
    };
    let err = run_curl_raw(&req, 1000).unwrap_err();
    assert!(err.contains("请求超时"), "{err}");
    for needle in ["SECRET_TIMEOUT_PATH", "SECRET_AUTH_TIMEOUT", "http://"] {
        assert!(!err.contains(needle), "leaked {needle}: {err}");
    }
    let _ = server.join();

    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    drop(l);
    let req2 = HttpRequest {
        method: "POST".into(),
        url: format!("http://127.0.0.1:{port}/SECRET_REFUSED_PATH_0123456789"),
        headers: vec![("apikey".into(), "SECRET_REFUSED_KEY".into())],
        body: Some("SECRET_BODY".into()),
        timeout_ms: 2000,
    };
    let err2 = run_curl_raw(&req2, 2000).unwrap_err();
    assert!(err2.contains("连接失败") || err2.contains("curl"), "{err2}");
    for needle in ["SECRET_REFUSED_PATH", "SECRET_REFUSED_KEY", "SECRET_BODY", "http://"] {
        assert!(!err2.contains(needle), "leaked {needle}: {err2}");
    }
}

#[test]
fn curl_failure_message_and_stdout_parser_edge_cases() {
    // Body that starts with "HTTP/" must not be re-parsed as another header
    // block once the final status line is seen.
    let raw = b"HTTP/1.1 302 Found\r\nLocation: /next\r\n\r\nHTTP/1.1 200 OK\r\nX-Test: a\r\n\r\nHTTP/1.1 500 Fake\r\n\r\nstill body".to_vec();
    let (status, headers, body) = parse_curl_stdout(raw).unwrap();
    assert_eq!(status, 200);
    assert!(headers.iter().any(|(k, v)| k == "x-test" && v == "a"));
    assert_eq!(body, b"HTTP/1.1 500 Fake\r\n\r\nstill body");
}

#[test]
fn tm2_token_infos_reads_contracts_token_manager_v2_and_routes_target_loopback() {
    let token = "0x00000000000000000000000000000000000000c1";
    let quote = "0x00000000000000000000000000000000000000c2";
    let custom_mixed = "0x00000000000000000000000000000000000000A1";
    let custom_lower = custom_mixed.to_ascii_lowercase();

    // JS precedence: per-platform config section shallow-merged (default.json +
    // experiment override) -> lowerAddr(contracts.tokenManagerV2). Missing or
    // blank config falls back to the default TokenManager2 constant.
    let cfg_custom = json!({"fourmemeWs": {"contracts": {"tokenManagerV2": custom_mixed}}});
    let rpc_cfg = collector_rpc_for_platform(&EnvConfig::new(), Platform::Fourmeme, &cfg_custom);
    assert_eq!(rpc_cfg.token_manager_v2, custom_lower);

    let cfg_default = json!({"fourmemeWs": {"contracts": {"tokenManagerV2": FM_DEFAULT_TOKEN_MANAGER_V2}}});
    let rpc_def = collector_rpc_for_platform(&EnvConfig::new(), Platform::Fourmeme, &cfg_default);
    assert_eq!(
        rpc_def.token_manager_v2,
        FM_DEFAULT_TOKEN_MANAGER_V2.to_ascii_lowercase(),
        "configured default is lowercased like JS lowerAddr"
    );

    for cfg in [
        json!({"fourmemeWs": {}}),
        json!({"fourmemeWs": {"contracts": {}}}),
        json!({"fourmemeWs": {"contracts": {"tokenManagerV2": ""}}}),
        json!({"fourmemeWs": {"contracts": {"tokenManagerV2": "   "}}}),
    ] {
        let rpc = collector_rpc_for_platform(&EnvConfig::new(), Platform::Fourmeme, &cfg);
        assert_eq!(rpc.token_manager_v2, FM_DEFAULT_TOKEN_MANAGER_V2);
    }
    // Transport constructor has the same default seam and override method.
    let (scripted_rpc, _seen) = rpc_with_scripted(vec![]);
    assert_eq!(scripted_rpc.token_manager_v2, FM_DEFAULT_TOKEN_MANAGER_V2);
    assert_eq!(
        scripted_rpc.with_token_manager_v2(custom_mixed).token_manager_v2,
        custom_lower
    );

    let token_owned = token.to_string();
    let quote_owned = quote.to_string();
    let (base, server) = spawn_rpc_server(3, move |method, _req| {
        assert_eq!(method, "eth_call");
        let mut out = String::from("0x");
        out.push_str(&word_addr(&token_owned));
        out.push_str(&word_addr(&quote_owned));
        for i in 2..13 {
            out.push_str(&hex_u64(if i == 5 { 999 } else { i as u64 }));
        }
        json!(out)
    });
    let url = format!("{base}KEY0123456789");
    let expected_data = format!(
        "{}{}",
        selector("_tokenInfos(address)"),
        word_addr(token)
    );

    let default_rpc = CurlRpc::new(&url);
    let custom_rpc = CurlRpc::new(&url).with_token_manager_v2(custom_mixed);
    let blank_rpc = CurlRpc::new(&url).with_token_manager_v2("   ");
    assert_eq!(default_rpc.token_manager_v2, FM_DEFAULT_TOKEN_MANAGER_V2);
    assert_eq!(custom_rpc.token_manager_v2, custom_lower);
    assert_eq!(blank_rpc.token_manager_v2, FM_DEFAULT_TOKEN_MANAGER_V2);

    for rpc in [default_rpc, custom_rpc, blank_rpc] {
        let mut rpc = rpc;
        let info = rpc.tm2_token_infos(token).expect("tm2_token_infos");
        assert_eq!(info.base, token);
        assert_eq!(info.quote, quote);
        assert_eq!(info.max_raising_wei, "999");
    }

    let seen = server.join().expect("server join");
    assert_eq!(seen.len(), 3);
    let expected_targets = [
        FM_DEFAULT_TOKEN_MANAGER_V2.to_string(),
        custom_lower,
        FM_DEFAULT_TOKEN_MANAGER_V2.to_string(),
    ];
    for ((_, req), expected_target) in seen.iter().zip(expected_targets.iter()) {
        assert_eq!(req["method"], "eth_call");
        assert_eq!(req["params"][0]["to"], expected_target.as_str());
        assert_eq!(req["params"][0]["data"], expected_data.as_str());
        assert_eq!(req["params"][1], "latest");
    }
}

#[test]
fn evm_rpc_slot0_observations_reserves_liquidity_decimals_ethers_width_masking() {
    let pool = "0x00000000000000000000000000000000000000f2";
    let quote = "0x55d398326f99059ff775485246999027b3197955";
    // Dirty high bytes above each declared ABI width; ethers NumberCoder masks
    // to low bits (`uintN = mask(readValue, N)`), bool is `!!readValue()`.
    let dirty_u160 = format!("{}{:040x}", "ff".repeat(12), 12345u64);
    let dirty_int24 = format!("{}{:06x}", "0".repeat(58), 0xfffffd_u32);
    let dirty_u16_12 = format!("{}{:04x}", "ff".repeat(30), 12u64);
    let dirty_u16_400 = format!("{}{:04x}", "ff".repeat(30), 400u64);
    let dirty_u16_401 = format!("{}{:04x}", "ff".repeat(30), 401u64);
    let dirty_u8_2 = format!("{}{:02x}", "ff".repeat(31), 2u64);
    let bool_two = hex_u64(2);
    let high_only_bit = format!("{:0>64}", format!("1{}", "0".repeat(50))); // 1 << 200

    let slot_dirty = format!(
        "0x{}{}{}{}{}{}{}",
        dirty_u160, dirty_int24, dirty_u16_12, dirty_u16_400, dirty_u16_401, dirty_u8_2, bool_two
    );
    let slot_high_bool = format!("0x{}{}", clean_slot0_prefix_hex(), high_only_bit);
    let obs_high_bool = format!(
        "0x{}{}{}{}",
        hex_u64(1_700_000_000),
        hex_u64(123),
        hex_u64(456),
        high_only_bit
    );

    let dirty_u112 = |v: u64| format!("{}{:028x}", "ff".repeat(18), v);
    let dirty_u32 = |v: u64| format!("{}{:08x}", "ff".repeat(28), v);
    let dirty_u128 = format!("{}{:032x}", "ff".repeat(16), 500u64);
    let dirty_u8_18 = format!("{}{:02x}", "ff".repeat(31), 18u64);
    let reserves_dirty = format!(
        "0x{}{}{}",
        dirty_u112(1000),
        dirty_u112(2000),
        dirty_u32(99)
    );

    let slot_results = vec![
        Ok(Value::String(slot_dirty)),
        Ok(Value::String(slot_high_bool)),
        Ok(Value::String(obs_high_bool)),
    ];
    let (rpc_slot, _seen) = rpc_with_scripted(slot_results);
    let s1 = EvmRpc::slot0(&rpc_slot, pool, BlockTag::Latest).expect("slot dirty");
    assert_eq!(s1.sqrt_price_x96.to_dec_string(), "12345");
    assert_eq!(s1.tick, -3);
    assert_eq!(s1.observation_index, 12);
    assert_eq!(s1.observation_cardinality, 400);
    assert_eq!(s1.observation_cardinality_next, 401);
    assert_eq!(s1.fee_protocol, 2);
    assert!(s1.unlocked, "bool word 2 must be true like ethers !readValue()");
    let s2 = EvmRpc::slot0(&rpc_slot, pool, BlockTag::Latest).expect("slot clean");
    assert_eq!(s2.sqrt_price_x96.to_dec_string(), "12345");
    assert_eq!(s2.tick, -3);
    assert!(s2.unlocked, "high-bit-only non-zero bool word must be true");
    let obs = EvmRpc::observations(&rpc_slot, pool, 1, BlockTag::Latest).expect("obs");
    assert_eq!(obs.block_timestamp, 1_700_000_000);
    assert_eq!(obs.tick_cumulative, 123);
    assert_eq!(obs.seconds_per_liquidity_cumulative_x128, 456);
    assert!(obs.initialized, "bool non-zero word must be true");

    let reserve_results = vec![
        Ok(Value::String(reserves_dirty.clone())),
        Ok(Value::String(reserves_dirty.clone())),
        Ok(Value::String(format!("0x{}", dirty_u128))),
        Ok(Value::String(format!("0x{}", dirty_u128))),
        Ok(Value::String(format!("0x{}", dirty_u8_18))),
        Ok(Value::String(format!("0x{}", dirty_u8_18))),
    ];
    let (mut rpc_res, _seen) = rpc_with_scripted(reserve_results);
    let (r0, r1, ts) =
        EvmRpc::get_reserves(&rpc_res, pool, BlockTag::Latest).expect("get_reserves dirty");
    assert_eq!(r0.to_dec_string(), "1000");
    assert_eq!(r1.to_dec_string(), "2000");
    assert_eq!(ts, 99);
    assert_eq!(
        rpc_res.pair_reserves(pool).expect("pair_reserves dirty"),
        ("1000".to_string(), "2000".to_string())
    );
    assert_eq!(rpc_res.v3_liquidity(pool).expect("v3_liquidity dirty"), "500");
    assert_eq!(
        EvmRpc::liquidity(&rpc_res, pool, BlockTag::Latest)
            .expect("liquidity dirty")
            .to_dec_string(),
        "500"
    );
    assert_eq!(rpc_res.erc20_decimals(quote).expect("erc20 decimals dirty"), 18.0);
    assert_eq!(
        EvmRpc::decimals(&rpc_res, pool, BlockTag::Latest).expect("evm decimals dirty"),
        18
    );
}

// Clean slot0 payload for the high-bit bool check (same fields as `slot_dirty`).
fn clean_slot0_prefix_hex() -> String {
    format!(
        "{}{}{}{}{}{}",
        format!("{:064x}", 12345u64),
        format!("{}{:06x}", "0".repeat(58), 0xfffffd_u32),
        format!("{:064x}", 12u64),
        format!("{:064x}", 400u64),
        format!("{:064x}", 401u64),
        format!("{:064x}", 2u64)
    )
}

#[test]
fn evm_rpc_string_and_address_ethers_parity_edges() {
    let pool = "0x00000000000000000000000000000000000000f2";
    let w = |n: u64| format!("{:064x}", n);
    let sym_trailing = format!(
        "0x{}{}6869{}{}",
        w(32),
        w(2),
        "00".repeat(30),
        w(9)
    );
    let sym_offset0_len0 = format!("0x{}", "00".repeat(32));
    let sym_unpadded = format!("0x{}{}6869", w(32), w(2));
    let dirty_addr_word = format!("{}{}", "ff".repeat(12), "11".repeat(20));

    let results = vec![
        Ok(Value::String(sym_trailing)),
        Ok(Value::String(sym_offset0_len0)),
        Ok(Value::String(sym_unpadded)),
        Ok(Value::String(format!("0x{}", dirty_addr_word))),
    ];
    let (rpc, _seen) = rpc_with_scripted(results);
    assert_eq!(
        EvmRpc::symbol(&rpc, pool, BlockTag::Latest).expect("trailing garbage parity"),
        "hi"
    );
    assert_eq!(
        EvmRpc::symbol(&rpc, pool, BlockTag::Latest).expect("offset 0 len 0 parity"),
        ""
    );
    assert!(
        EvmRpc::symbol(&rpc, pool, BlockTag::Latest).is_err(),
        "unpadded string data must stay rejected (ethers allowLoose=false)"
    );
    assert!(
        EvmRpc::token0(&rpc, pool, BlockTag::Latest).is_err(),
        "non-zero high 12 bytes in address word must be rejected like ethers"
    );
}

#[test]
fn bare_abi_decode_ignores_trailing_word_but_rpc_decoders_are_strict() {
    // N-R2 distinction: ethers ignores trailing static words; so does the
    // bare ABI codec. Strict word-count checks live in the RPC decoders.
    let w = |n: u64| format!("{:064x}", n);
    let two_words = format!("0x{}{}", w(42), w(7));
    let vals = richer_collector::abi::abi_decode(
        &[richer_collector::abi::AbiType::Uint256],
        &two_words,
    )
    .expect("bare abi_decode ignores trailing static word like ethers");
    assert_eq!(vals.len(), 1);
    assert_eq!(vals[0].as_uint_dec(), Some("42"));

    let three_words = format!("0x{}{}{}", w(1), w(2), w(3));
    let vals = richer_collector::abi::abi_decode(
        &[
            richer_collector::abi::AbiType::Uint256,
            richer_collector::abi::AbiType::Uint256,
        ],
        &three_words,
    )
    .expect("two typed words with one trailing word");
    assert_eq!(vals.len(), 2);
    assert_eq!(vals[0].as_uint_dec(), Some("1"));
    assert_eq!(vals[1].as_uint_dec(), Some("2"));

    // Non-word-aligned trailing bytes still fail the bare codec (ethers
    // BUFFER_OVERRUN parity).
    assert!(richer_collector::abi::abi_decode(
        &[richer_collector::abi::AbiType::Uint256],
        &format!("0x{}ff", w(42)),
    )
    .is_err());

    // Fixed-word RPC decoders enforce exact word count: 64-byte balanceOf
    // result is rejected (not silently decoded to the first word).
    let pool = "0x00000000000000000000000000000000000000f2";
    let owner = "0x00000000000000000000000000000000000000c2";
    let (rpc, _seen) = rpc_with_scripted(vec![Ok(Value::String(two_words))]);
    assert!(
        EvmRpc::balance_of(&rpc, pool, owner, BlockTag::Latest).is_err(),
        "RPC decoder must reject trailing word in balanceOf result"
    );
}

#[test]
fn collector_rpc_for_platform_dual_backfill_provider_resolution() {
    let key = "ankrkey01234567890123456789";
    let ankr_ws = format!("wss://rpc.ankr.com/bsc/ws/{key}");
    let ankr_http = format!("https://rpc.ankr.com/bsc/{key}");
    let env_ankr = EnvConfig::from_pairs(&[("ANKR_WS_URL", ankr_ws.as_str())]);
    let env_empty = EnvConfig::new();
    let main = BSC_DATASEED_RPC_URL;

    // Defaults: both roles resolve to ANKR when env has a key, else dataseed.
    for (env, expected) in [(&env_ankr, ankr_http.as_str()), (&env_empty, main)] {
        let cfg = json!({"flapWs": {}});
        let rpc = collector_rpc_for_platform(env, Platform::Flap, &cfg);
        assert_eq!(rpc.helper_url.as_deref(), env.get_truthy("ANKR_WS_URL").map(|_| ankr_http.as_str()));
        assert_eq!(rpc.token_create_backfill_endpoint(), expected);
        assert_eq!(rpc.quote_backfill_endpoint(), expected);
        if env.get_truthy("ANKR_WS_URL").is_some() {
            assert_eq!(rpc.logs_url.as_deref(), Some(ankr_http.as_str()));
        } else {
            assert_eq!(rpc.logs_url, None);
        }
        let cfg2 = json!({"flapWs": {"quoteRate": {"backfillRpcUrl": "ankrFromEnv"}}});
        let rpc2 = collector_rpc_for_platform(env, Platform::Flap, &cfg2);
        assert_eq!(rpc2.token_create_backfill_endpoint(), expected);
        assert_eq!(rpc2.quote_backfill_endpoint(), expected);
    }

    // Both overrides set to different endpoints stay independent.
    let cfg_both = json!({"flapWs": {
        "tokenCreateBackfill": {"rpcUrl": "https://tcb.example"},
        "quoteRate": {"backfillRpcUrl": "https://quote.example"}
    }});
    let rpc = collector_rpc_for_platform(&env_ankr, Platform::Flap, &cfg_both);
    assert_eq!(rpc.token_create_backfill_endpoint(), "https://tcb.example");
    assert_eq!(rpc.quote_backfill_endpoint(), "https://quote.example");
    assert_eq!(rpc.logs_url.as_deref(), Some("https://tcb.example"));

    // Only quote override: token-create keeps ANKR (env) / dataseed (no env).
    let cfg_quote = json!({"flapWs": {"quoteRate": {"backfillRpcUrl": "https://quote.example"}}});
    let rpc_q_ankr = collector_rpc_for_platform(&env_ankr, Platform::Flap, &cfg_quote);
    assert_eq!(rpc_q_ankr.token_create_backfill_endpoint(), ankr_http);
    assert_eq!(rpc_q_ankr.quote_backfill_endpoint(), "https://quote.example");
    assert_eq!(rpc_q_ankr.logs_url.as_deref(), Some(ankr_http.as_str()));
    let rpc_q_main = collector_rpc_for_platform(&env_empty, Platform::Flap, &cfg_quote);
    assert_eq!(rpc_q_main.token_create_backfill_endpoint(), main);
    assert_eq!(rpc_q_main.quote_backfill_endpoint(), "https://quote.example");
    assert_eq!(rpc_q_main.logs_url, None);

    // Only TokenCreate override: quote keeps ANKR / dataseed per config/env.
    let cfg_tcb = json!({"flapWs": {"tokenCreateBackfill": {"rpcUrl": "https://tcb.example"}}});
    let rpc_t_ankr = collector_rpc_for_platform(&env_ankr, Platform::Flap, &cfg_tcb);
    assert_eq!(rpc_t_ankr.token_create_backfill_endpoint(), "https://tcb.example");
    assert_eq!(rpc_t_ankr.quote_backfill_endpoint(), ankr_http);
    let rpc_t_main = collector_rpc_for_platform(&env_empty, Platform::Flap, &cfg_tcb);
    assert_eq!(rpc_t_main.token_create_backfill_endpoint(), "https://tcb.example");
    assert_eq!(rpc_t_main.quote_backfill_endpoint(), main);

    // Explicit null quote backfillRpcUrl -> JS fallback to main rpc (dataseed).
    let cfg_null = json!({"flapWs": {"quoteRate": {"backfillRpcUrl": null}}});
    let rpc_n = collector_rpc_for_platform(&env_ankr, Platform::Flap, &cfg_null);
    assert_eq!(rpc_n.token_create_backfill_endpoint(), ankr_http);
    assert_eq!(rpc_n.quote_backfill_endpoint(), main);

    // Fourmeme tokenCreateBackfill override independent of helper env.
    let cfg_fm = json!({"fourmemeWs": {"tokenCreateBackfill": {"rpcUrl": "https://tcb.example"}}});
    let rpc_fm = collector_rpc_for_platform(&env_ankr, Platform::Fourmeme, &cfg_fm);
    assert_eq!(rpc_fm.helper_url.as_deref(), Some(ankr_http.as_str()));
    assert_eq!(rpc_fm.token_create_backfill_endpoint(), "https://tcb.example");
}

#[test]
fn collector_rpc_for_platform_dual_prefill_routes_loopback_endpoints() {
    let (tcb_base, tcb_server) = spawn_rpc_server(3, move |method, _req| match method {
        "eth_blockNumber" => json!("0xb"),
        "eth_getLogs" => json!([]),
        "eth_getBlockByNumber" => json!({"timestamp": "0x6553f100"}),
        _ => json!(null),
    });
    let (quote_base, quote_server) = spawn_rpc_server(2, move |method, _req| match method {
        "eth_blockNumber" => json!("0x16"),
        "eth_getLogs" => json!([]),
        _ => json!(null),
    });
    let tcb_url = format!("{tcb_base}tcb");
    let quote_url = format!("{quote_base}quote");
    let cfg = json!({"flapWs": {
        "tokenCreateBackfill": {"rpcUrl": tcb_url},
        "quoteRate": {"backfillRpcUrl": quote_url}
    }});
    let mut rpc = collector_rpc_for_platform(&EnvConfig::new(), Platform::Flap, &cfg);
    assert_eq!(rpc.token_create_backfill_endpoint(), tcb_url);
    assert_eq!(rpc.quote_backfill_endpoint(), quote_url);
    let addrs = vec!["0x5c952063c7fc8610ffdb798152d69f0b9550762b".to_string()];
    assert_eq!(rpc.token_create_backfill_block_number().unwrap(), 11);
    assert_eq!(
        rpc.token_create_backfill_get_logs(&addrs, 1, 2, FM_TOKEN_CREATE_TOPIC0)
            .unwrap(),
        Vec::new()
    );
    assert_eq!(
        rpc.token_create_backfill_block_timestamp_sec(3).unwrap(),
        Some(0x6553f100 as f64)
    );
    assert_eq!(rpc.quote_backfill_block_number().unwrap(), 22);
    assert_eq!(
        rpc.quote_backfill_get_logs_single(&addrs[0], 4, 5, FL_TOKEN_QUOTE_SET_TOPIC0)
            .unwrap(),
        Vec::new()
    );
    let tcb_seen = tcb_server.join().unwrap();
    let quote_seen = quote_server.join().unwrap();
    assert_eq!(tcb_seen.len(), 3);
    assert_eq!(quote_seen.len(), 2);
    assert_eq!(
        tcb_seen.iter().map(|(_, r)| r["method"].as_str().unwrap()).collect::<Vec<_>>(),
        vec!["eth_blockNumber", "eth_getLogs", "eth_getBlockByNumber"]
    );
    assert_eq!(
        quote_seen.iter().map(|(_, r)| r["method"].as_str().unwrap()).collect::<Vec<_>>(),
        vec!["eth_blockNumber", "eth_getLogs"]
    );
    // QuoteSingle sends a single address string; token-create sends an array.
    assert!(quote_seen[1].1["params"][0]["address"].is_string());
    assert!(tcb_seen[1].1["params"][0]["address"].is_array());
}

#[test]
fn collector_runtime_build_auto_wires_production_resolver_provider_factory() {
    let clock: Rc<dyn Clock> = Rc::new(SharedClock::new(0.0));
    let logger: Rc<dyn Logger> = Rc::new(RecordingLogger::new());
    let mut rcfg = SenderResolveConfig::default_config();
    rcfg.enabled = true;
    rcfg.rpc_urls = Some(vec![]);
    rcfg.router_event_map = false;
    let resolver = SenderResolver::new(rcfg, EnvConfig::new(), clock.clone(), logger.clone(), None);
    assert!(!resolver.has_provider_factory());
    let runtime = CollectorRuntime::build(RuntimeDeps {
        platforms: vec![],
        full_config: json!({}),
        env: EnvConfig::new(),
        clock: clock.clone(),
        logger: logger.clone(),
        sleeper: Rc::new(NoopSleeper),
        ws_factory: Box::new(|_p| Box::new(MockWs::new().0)),
        rpc_factory: Box::new(|_p| Box::new(MockRpc::new())),
        db_factory: Box::new(|_p| None),
        factor_factory: Box::new(|_p| None),
        token_pool_factory: Box::new(|_p| None),
        callbacks_factory: Box::new(|_p| Box::new(RecordingCallbacks::default())),
        hooks_factory: Box::new(|_p| Box::new(RecordingHooks::default())),
        latency_factory: Box::new(|_p| Box::new(RecordingLatency::default())),
        resolver: Some(resolver),
        event_writer: None,
    })
    .unwrap();
    assert!(runtime
        .resolver
        .as_ref()
        .unwrap()
        .has_provider_factory());
}

struct OrderDb {
    log: Rc<RefCell<Vec<String>>>,
    fail_inserts: Rc<Cell<bool>>,
}

impl DbClient for OrderDb {
    fn insert(&mut self, table: &str, rows: &[Value]) -> Result<(), DbError> {
        if self.fail_inserts.get() {
            return Err(DbError::new("injected insert failure"));
        }
        self.log
            .borrow_mut()
            .push(format!("insert:{table}:{}", rows.len()));
        Ok(())
    }
    fn upsert(
        &mut self,
        table: &str,
        rows: &[Value],
        _on_conflict: &str,
        _ignore_duplicates: bool,
    ) -> Result<(), DbError> {
        self.log
            .borrow_mut()
            .push(format!("upsert:{table}:{}", rows.len()));
        Ok(())
    }
    fn select(&mut self, _query: &SelectQuery) -> Result<Vec<Value>, DbError> {
        Ok(Vec::new())
    }
}

#[test]
fn collector_runtime_stop_order_writer_then_resolver_then_collectors() {
    let token = "0x00000000000000000000000000000000000000a1";
    let trader = "0x00000000000000000000000000000000000000b2";
    let log = Rc::new(RefCell::new(Vec::new()));
    let fail_inserts = Rc::new(Cell::new(true));
    let clock_shared = SharedClock::new(1_700_000_000_000.0);
    let clock: Rc<dyn Clock> = Rc::new(clock_shared.clone());
    let logger: Rc<dyn Logger> = Rc::new(RecordingLogger::new());
    // 1) Pending event row queued in WssEventWriter (insert failed once).
    let writer_db = SharedDbClient::new(Box::new(OrderDb {
        log: log.clone(),
        fail_inserts: fail_inserts.clone(),
    }));
    let mut writer = WssEventWriter::new(Default::default());
    writer.start(logger.as_ref(), clock_shared.now_ms());
    let handle = EventWriterHandle::new(writer, writer_db, clock.clone(), logger.clone());
    handle.enqueue(
        "token_create",
        "fourmeme",
        &json!({"token": token, "blockTimeMs": 1_700_000_000_000.0}),
    );
    fail_inserts.set(false);
    // 2) Shared resolver with concurrency 0 leaves the trade pending until stop.
    let mut rcfg = SenderResolveConfig::default_config();
    rcfg.enabled = true;
    rcfg.concurrency = 0.0;
    rcfg.retry_limit = 0.0;
    rcfg.rpc_urls = Some(Vec::new());
    rcfg.router_event_map = false;
    let resolver = SenderResolver::new(
        rcfg,
        EnvConfig::new(),
        clock.clone(),
        logger.clone(),
        None,
    );
    let rpc = Rc::new(RefCell::new(MockRpc::new()));
    {
        let mut r = rpc.borrow_mut();
        r.block_number = Ok(16);
        r.amounts_out.push_back(Ok(vec![
            "1000000000000000000".into(),
            "500000000000000000000".into(),
        ]));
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
    let factor_ref = factor.clone();
    let pool_ref = pool.clone();
    let cb_ref = callbacks.clone();
    let lat_ref = latency.clone();
    let collect_log = log.clone();
    let full_config = json!({
        "fourmemeWs": {
            "endpointFrom": "config",
            "endpoint": "ws://mock/ws/SECRETKEY",
            "contracts": {
                "tokenManagerV2": "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
                "tokenManagerV1": "0xec4549cadce5da21df6e6422d448034b5233bfbc"
            },
            "subscribeV1": false,
            "pingIntervalMs": 100000,
            "tickBuffer": {"flushIntervalMs": 100000, "flushThreshold": 1000},
            "bnbUsd": {"refreshMs": 100000}
        }
    });
    let mut runtime = CollectorRuntime::build(RuntimeDeps {
        platforms: vec![Platform::Fourmeme],
        full_config,
        env: EnvConfig::new(),
        clock,
        logger: logger.clone(),
        sleeper: Rc::new(NoopSleeper),
        ws_factory: Box::new(|_p| Box::new(MockWs::new().0)),
        rpc_factory: Box::new(move |_p| Box::new(SharedRpc(rpc_ref.clone()))),
        db_factory: Box::new(move |_p| {
            Some(Box::new(OrderDb {
                log: collect_log.clone(),
                fail_inserts: Rc::new(Cell::new(false)),
            }) as Box<dyn DbClient>)
        }),
        factor_factory: Box::new(move |_p| Some(Box::new(SharedFactor(factor_ref.clone())))),
        token_pool_factory: Box::new(move |_p| Some(Box::new(SharedPool(pool_ref.clone())))),
        callbacks_factory: Box::new(move |_p| Box::new(SharedCallbacks(cb_ref.clone()))),
        hooks_factory: Box::new(move |_p| {
            Box::new(RecordingHooks {
                events: hooks_events_closure.clone(),
                ..Default::default()
            })
        }),
        latency_factory: Box::new(move |_p| Box::new(SharedLatency(lat_ref.clone()))),
        resolver: Some(resolver),
        event_writer: Some(handle),
    })
    .unwrap();
    runtime.start().unwrap();
    let ack1 = json!({"jsonrpc":"2.0","id":1,"result":"0xhead"}).to_string();
    let ack2 = json!({"jsonrpc":"2.0","id":2,"result":"0xlog"}).to_string();
    let head = json!({
        "jsonrpc":"2.0","method":"eth_subscription",
        "params":{"subscription":"0xhead","result":{"number":"0x10","timestamp":"0x6553f100"}}
    })
    .to_string();
    let create = json!({
        "jsonrpc":"2.0","method":"eth_subscription",
        "params":{"subscription":"0xlog","result": log_json(
            "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
            FM_TOKEN_CREATE_TOPIC0,
            &fm_create_data(token, "ST", "1000000000000000000000000000"),
            16, 0, "0xcreate"
        )}
    })
    .to_string();
    let trade = json!({
        "jsonrpc":"2.0","method":"eth_subscription",
        "params":{"subscription":"0xlog","result": log_json(
            "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
            FM_TOKEN_PURCHASE_TOPIC0,
            &fm_trade_data(
                token, trader, "2000000000000000000",
                "1000000000000000000", "1000000000000000000", "0", "0"
            ),
            16, 1, "0xbuy"
        )}
    })
    .to_string();
    {
        let (collectors, resolver_slot) = (&mut runtime.collectors, &mut runtime.resolver);
        let c = &mut collectors[0];
        let r = resolver_slot.as_mut().unwrap();
        c.on_ws_open(Some(&mut *r));
        c.on_ws_frame(&ack1, Some(&mut *r)).unwrap();
        c.on_ws_frame(&ack2, Some(&mut *r)).unwrap();
        c.on_ws_frame(&head, Some(&mut *r)).unwrap();
        c.on_ws_frame(&create, Some(&mut *r)).unwrap();
        c.on_ws_frame(&trade, Some(&mut *r)).unwrap();
        // Pending in resolver: collector has not buffered the tick yet.
        assert_eq!(c.tick_buffer.len(), 0, "trade should await resolver");
    }
    runtime.stop();
    let ops = log.borrow().clone();
    assert_eq!(
        ops,
        vec!["insert:wss_events:1", "upsert:wss_price_ticks:1"],
        "stop order must flush eventWriter -> resolver -> collectors; got {ops:?}"
    );
    assert!(runtime.collectors.is_empty());
    assert!(runtime.resolver.is_none());
    let _ = (factor, pool, hooks_events);
}


#[test]
fn ws_protocol_rejects_masked_server_frames_invalid_utf8_and_bad_close() {
    // RFC 6455 §5.1: client MUST fail on a masked server→client frame.
    let mut r = FrameReader::new(1024);
    r.push(&encode_client_frame(OPCODE_TEXT, b"x", [1, 2, 3, 4]));
    let err = r.next_event().unwrap_err();
    assert!(err.contains("掩码"), "{err}");
    // Test-server decoder accepts masked client→server frames.
    let mut srv = FrameReader::new_for_client_frames(1024);
    srv.push(&encode_client_frame(OPCODE_TEXT, b"x", [1, 2, 3, 4]));
    assert_eq!(
        srv.next_event().unwrap(),
        Some(IncomingEvent::Text("x".into()))
    );

    // Invalid UTF-8 single frame.
    let mut r = FrameReader::new(1024);
    r.push(&encode_server_frame(true, OPCODE_TEXT, &[0xff, 0xfe]));
    assert!(r.next_event().is_err());
    // Invalid UTF-8 across fragments.
    let mut r = FrameReader::new(1024);
    r.push(&encode_server_frame(false, OPCODE_TEXT, &[0xe2, 0x82]));
    r.push(&encode_server_frame(true, OPCODE_CONTINUATION, &[0x41]));
    assert!(r.next_event().is_err());
    // Invalid UTF-8 close reason (lossy decoding would have accepted).
    let mut r = FrameReader::new(1024);
    let mut close = encode_close_payload(1000, "");
    close.push(0xff);
    r.push(&encode_server_frame(true, 0x8, &close));
    assert!(r.next_event().is_err());
    // Invalid close code (1005 is reserved on-the-wire).
    let mut r = FrameReader::new(1024);
    r.push(&encode_server_frame(
        true,
        0x8,
        &encode_close_payload(1005, ""),
    ));
    assert!(r.next_event().is_err());
    // Non-minimal length encoding rejected.
    let mut r = FrameReader::new(1024);
    r.push(&[0x81, 126, 0, 5, b'h', b'i', b'!', b'!', b'!']);
    assert!(r.next_event().is_err());
    // 64-bit length with MSB set rejected before allocation.
    let mut r = FrameReader::new(1024);
    r.push(&[0x81, 127, 0x80, 0, 0, 0, 0, 0, 0, 1]);
    assert!(r.next_event().is_err());
    // Empty close payload (no code) remains valid.
    let mut r = FrameReader::new(1024);
    r.push(&encode_server_frame(true, 0x8, &[]));
    assert_eq!(
        r.next_event().unwrap(),
        Some(IncomingEvent::Close {
            code: None,
            reason: String::new()
        })
    );
}

#[test]
fn ws_url_fragment_stripped_and_openssl_argv_strict() {
    let p = parse_ws_url("wss://rpc.ankr.com/bsc/ws/KEY12345678901234567890#fragment").unwrap();
    assert_eq!(p.path, "/bsc/ws/KEY12345678901234567890");
    let p2 = parse_ws_url("wss://host#frag").unwrap();
    assert_eq!(p2.host, "host");
    assert_eq!(p2.path, "/");
    let p3 = parse_ws_url("ws://127.0.0.1:8080/ws?a=1#frag").unwrap();
    assert_eq!(p3.path, "/ws?a=1");

    let args = openssl_s_client_args_with_ca("openssl", "rpc.ankr.com", 443, Some("/tmp/ca.pem"));
    let joined = args.join(" ");
    assert_eq!(
        args.iter().filter(|a| *a == "-verify_return_error").count(),
        1
    );
    assert_eq!(
        args.iter().filter(|a| *a == "-verify_hostname").count(),
        1
    );
    assert!(args.windows(2).any(|w| w == ["-verify", "5"]));
    assert!(args.windows(2).any(|w| w == ["-verify_hostname", "rpc.ankr.com"]));
    assert!(joined.contains("-CAfile /tmp/ca.pem"));
    assert!(!joined.contains("KEY"));

    // Preflight must reject an openssl whose s_client help lacks
    // `-verify_return_error` (guards removal of the strict flag check).
    let dir = std::env::temp_dir().join(format!("rm-m4-fake-openssl-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let prog = dir.join("openssl-noverify");
    std::fs::write(
        &prog,
        "#!/bin/sh\nif [ \"$1\" = \"version\" ]; then echo 'OpenSSL 3.0.0'; exit 0; fi\necho 's_client help: -verify_hostname'; exit 0\n",
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&prog, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let err = check_openssl_available_for(prog.to_str().unwrap()).unwrap_err();
    assert!(err.contains("-verify_return_error"), "{err}");
    let _ = std::fs::remove_dir_all(&dir);
}

const TLS_WS_ONCE_SCRIPT: &str = r#"
import socket, ssl, sys, base64, hashlib, time
port, cert, key = int(sys.argv[1]), sys.argv[2], sys.argv[3]
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(cert, key)
srv = socket.socket()
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", port))
srv.listen(1)
srv.settimeout(10)
try:
    conn, _ = srv.accept()
    conn.settimeout(8)
    tls = ctx.wrap_socket(conn, server_side=True)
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
    payload = b"ok-tls"
    tls.sendall(bytes([0x81, len(payload)]) + payload)
    time.sleep(0.1)
    try:
        tls.sendall(bytes([0x88, 2]) + __import__("struct").pack(">H", 1000))
    except Exception:
        pass
    time.sleep(0.1)
    try:
        tls.close()
    except Exception:
        pass
except Exception:
    pass
srv.close()
"#;

fn tls_tools_ready() -> bool {
    let openssl_ok = std::process::Command::new("openssl")
        .arg("version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    let python_ok = std::process::Command::new("python3")
        .arg("--version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    openssl_ok && python_ok && check_openssl_available().is_ok()
}

fn gen_self_signed(dir: &std::path::Path, cn: &str, san: &str) -> Option<(std::path::PathBuf, std::path::PathBuf)> {
    let cert = dir.join("cert.pem");
    let key = dir.join("key.pem");
    let out = std::process::Command::new("openssl")
        .args([
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-keyout",
            key.to_str()?,
            "-out",
            cert.to_str()?,
            "-days",
            "1",
            "-subj",
            &format!("/CN={cn}"),
            "-addext",
            &format!("subjectAltName=DNS:{san}"),
        ])
        .output()
        .ok()?;
    if out.status.success() {
        Some((cert, key))
    } else {
        None
    }
}

fn spawn_tls_once_server(port: u16, cert: &std::path::Path, key: &std::path::Path) -> std::process::Child {
    std::process::Command::new("python3")
        .args([
            "-I",
            "-c",
            TLS_WS_ONCE_SCRIPT,
            &port.to_string(),
            cert.to_str().unwrap(),
            key.to_str().unwrap(),
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap()
}

#[test]
fn threaded_ws_transport_tls_hostname_mismatch_rejected() {
    if !tls_tools_ready() {
        eprintln!("skip threaded_ws_transport_tls_hostname_mismatch_rejected: openssl/python3 unavailable");
        return;
    }
    let dir = std::env::temp_dir().join(format!("rm-m4-tls-hostname-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let Some((cert, key)) = gen_self_signed(&dir, "other.local", "other.local") else {
        let _ = std::fs::remove_dir_all(&dir);
        return;
    };
    let port = {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let mut child = spawn_tls_once_server(port, &cert, &key);
    thread::sleep(Duration::from_millis(400));
    let mut t = ThreadedWsTransport::with_config(WsTransportConfig {
        connect_timeout_ms: 3000,
        max_message_bytes: 1 << 20,
        openssl_program: "openssl".into(),
        openssl_ca_file: Some(cert.to_string_lossy().to_string()),
    });
    let secret = "SECRETKEY_HOSTNAME_0123456789abcdef";
    t.connect(&format!("wss://localhost:{port}/ws/{secret}"));
    let mut events = Vec::new();
    assert!(wait_until(5000, || {
        while let Some(ev) = t.poll_event() {
            events.push(ev);
        }
        events
            .iter()
            .any(|e| matches!(e, richer_collector::sinks::WsEvent::Close { .. }))
    }));
    assert!(
        !events.iter().any(|e| e == &richer_collector::sinks::WsEvent::Open),
        "hostname mismatch must not open: {events:?}"
    );
    assert!(events
        .iter()
        .any(|e| matches!(e, richer_collector::sinks::WsEvent::Error(_))));
    let dump = format!("{events:?}");
    assert!(!dump.contains(secret), "{dump}");
    drop(t);
    let _ = child.kill();
    let _ = child.wait();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn threaded_ws_transport_tls_argv_flags_and_child_reap() {
    if !tls_tools_ready() {
        eprintln!("skip threaded_ws_transport_tls_argv_flags_and_child_reap: openssl/python3 unavailable");
        return;
    }
    let real_openssl = match std::process::Command::new("sh")
        .args(["-c", "command -v openssl"])
        .output()
    {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).trim().to_string(),
        _ => return,
    };
    let dir = std::env::temp_dir().join(format!("rm-m4-tls-argv-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let Some((cert, key)) = gen_self_signed(&dir, "localhost", "localhost") else {
        let _ = std::fs::remove_dir_all(&dir);
        return;
    };
    let argv_file = dir.join("argv.txt");
    let pid_file = dir.join("pid.txt");
    let wrapper = dir.join("openssl-wrap");
    let sq = |p: &std::path::Path| p.to_string_lossy().replace('\'', "'\\''");
    let script = format!(
        "#!/bin/sh\n{{ printf '%s\\n' \"$@\"; }} > '{}'\necho $$ > '{}'\nexec '{}' \"$@\"\n",
        sq(&argv_file),
        sq(&pid_file),
        sq(std::path::Path::new(&real_openssl))
    );
    std::fs::write(&wrapper, script).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let port = {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let mut child = spawn_tls_once_server(port, &cert, &key);
    thread::sleep(Duration::from_millis(400));
    let secret = "SECRETKEY_ARGV_0123456789abcdef";
    let mut t = ThreadedWsTransport::with_config(WsTransportConfig {
        connect_timeout_ms: 5000,
        max_message_bytes: 1 << 20,
        openssl_program: wrapper.to_string_lossy().to_string(),
        openssl_ca_file: Some(cert.to_string_lossy().to_string()),
    });
    t.connect(&format!("wss://localhost:{port}/ws/{secret}"));
    let mut events = Vec::new();
    let opened = wait_until(8000, || {
        while let Some(ev) = t.poll_event() {
            events.push(ev.clone());
            if ev == richer_collector::sinks::WsEvent::Open {
                // wait for the text frame too
            }
        }
        events.iter().any(|e| e == &richer_collector::sinks::WsEvent::Open)
            && events
                .iter()
                .any(|e| matches!(e, richer_collector::sinks::WsEvent::Text(s) if s == "ok-tls"))
    });
    assert!(opened, "TLS wrapper handshake failed: {events:?}");
    drop(t);
    // Ensure the openssl child was killed and reaped (no zombie/leak).
    assert!(wait_until(3000, || argv_file.exists() && pid_file.exists()));
    let pid: i32 = std::fs::read_to_string(&pid_file)
        .unwrap_or_default()
        .trim()
        .parse()
        .unwrap_or(-1);
    assert!(pid > 0);
    assert!(
        wait_until(3000, || {
            !std::process::Command::new("kill")
                .args(["-0", &pid.to_string()])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false)
        }),
        "openssl child pid {pid} still alive after drop"
    );
    let argv = std::fs::read_to_string(&argv_file).unwrap_or_default();
    let joined = argv.replace('\n', " ");
    for needle in ["-verify_return_error", "-verify_hostname", "-servername", "-connect", "-quiet"] {
        assert!(joined.contains(needle), "missing {needle} in argv: {joined}");
    }
    assert!(joined.contains("-verify 5 "), "missing -verify 5: {joined}");
    assert!(joined.contains(&format!("-verify_hostname localhost")));
    assert!(joined.contains(&format!("-connect localhost:{port}")));
    assert!(!joined.contains(secret), "secret leaked into argv: {joined}");
    assert!(!joined.contains("/ws/"), "path leaked into argv: {joined}");
    let _ = child.kill();
    let _ = child.wait();
    let _ = std::fs::remove_dir_all(&dir);
}

// Engine compile-time only dependencies (keeps helper imports used).
#[allow(dead_code)]
fn _unused_imports_keep<T: Callbacks + FactorSink + TokenPoolSink + LatencySink + Sleeper + Logger>(
    _: T,
) {
}
