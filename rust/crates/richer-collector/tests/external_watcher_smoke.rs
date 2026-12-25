//! External-market watcher read-only smoke tests (zero external network).
//!
//! Covers the production `build_production_watcher` / `AnkrWatcherClient` /
//! `WatcherClientHandle` / `ThreadedWsTransport` / `CurlRpc` stack against a
//! loopback JSON-RPC HTTP server and a loopback WebSocket server: provided-pair
//! validation, factory `getPair` discovery, pool-level subscription shape,
//! `Swap`/`Sync` decode + buy/sell counts + price/amount ranges, watcher price
//! events via `pump`, subscribe-ack timeout, watch failure, secret redaction,
//! and stop/cleanup (zero active sockets).

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use richer_collector::config::EnvConfig;
use richer_collector::external_market::chain_configs::{topic0_v2_swap, topic0_v2_sync, WBNB};
use richer_collector::external_market::external_market_watcher::WatcherConfig;
use richer_collector::external_watcher_smoke::{
    failure_category, run_watcher_smoke, WatcherSmokeOptions, WatcherSmokeRequest,
};
use richer_collector::ws_protocol::{
    accept_key, encode_server_frame, find_header_end, FrameReader, IncomingEvent, OPCODE_CLOSE,
    OPCODE_TEXT,
};
use serde_json::{json, Value};

const TOKEN: &str = "0x00000000000000000000000000000000000000a1";
const PAIR: &str = "0x00000000000000000000000000000000000000b1";
const OTHER_TOKEN: &str = "0x00000000000000000000000000000000000000c1";
const BAD_PAIR: &str = "0x00000000000000000000000000000000000000b2";
const SENDER: &str = "0x00000000000000000000000000000000000000d1";
const RECIPIENT: &str = "0x00000000000000000000000000000000000000e1";
const SECRET_PATH: &str = "SECRETKEY_WATCHER_0123456789abcdef";

fn selector(sig: &str) -> String {
    let h = richer_collector::abi::keccak256_hex(sig.as_bytes());
    h[..10].to_string()
}

fn word_addr(addr: &str) -> String {
    format!("{:0>64}", addr.trim_start_matches("0x").to_lowercase())
}

fn word_u128(n: u128) -> String {
    format!("{:064x}", n)
}

fn word_u64(n: u64) -> String {
    format!("{:064x}", n)
}

fn word_u256_str(n: u128) -> String {
    format!("0x{}", word_u128(n))
}

fn topic_addr(addr: &str) -> String {
    format!("0x{}", word_addr(addr))
}

fn tx_hash(ch: char) -> String {
    format!("0x{}", std::iter::repeat(ch).take(64).collect::<String>())
}

// ── loopback HTTP JSON-RPC ─────────────────────────────────────────────

fn read_http_request(stream: &mut TcpStream) -> Result<Value, String> {
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .map_err(|e| e.to_string())?;
    let mut buf: Vec<u8> = Vec::new();
    let mut tmp = [0u8; 2048];
    let (head_end, sep) = loop {
        let n = stream.read(&mut tmp).map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("EOF before request header".into());
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(x) = find_header_end(&buf) {
            break x;
        }
        if buf.len() > 128 * 1024 {
            return Err("request header too large".into());
        }
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let mut content_len = 0usize;
    for line in head.lines().skip(1) {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                content_len = v.trim().parse().unwrap_or(0);
            }
        }
    }
    let mut body = buf[head_end + sep..].to_vec();
    while body.len() < content_len {
        let n = stream.read(&mut tmp).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&tmp[..n]);
    }
    body.truncate(content_len);
    serde_json::from_slice(&body).map_err(|e| format!("bad json: {e}"))
}

fn write_http_json(stream: &mut TcpStream, body: &Value) {
    let text = body.to_string();
    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
        text.len()
    );
    let _ = stream.write_all(resp.as_bytes());
}

/// Long-running loopback HTTP JSON-RPC server; stops when the returned flag is
/// set (or after a safety timeout).
fn spawn_rpc_server<F>(handler: F) -> (String, Arc<AtomicBool>, thread::JoinHandle<()>)
where
    F: Fn(&str, &Value) -> Value + Send + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let stop_for_thread = stop.clone();
    let handle = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(20);
        while !stop_for_thread.load(Ordering::SeqCst) && Instant::now() < deadline {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    if let Ok(req) = read_http_request(&mut stream) {
                        let id = req.get("id").cloned().unwrap_or(json!(1));
                        let method = req
                            .get("method")
                            .and_then(|m| m.as_str())
                            .unwrap_or("");
                        let result = handler(method, &req);
                        let resp = json!({"jsonrpc": "2.0", "id": id, "result": result});
                        write_http_json(&mut stream, &resp);
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(2));
                }
                Err(_) => break,
            }
        }
    });
    (format!("http://127.0.0.1:{}/", addr.port()), stop, handle)
}

fn make_rpc_handler(
    pair: &'static str,
    token0: &'static str,
    token1: &'static str,
) -> impl Fn(&str, &Value) -> Value + Send + 'static {
    move |method: &str, req: &Value| match method {
        "eth_blockNumber" => json!("0x63"),
        "eth_call" => {
            let txobj = &req["params"][0];
            let to = txobj["to"].as_str().unwrap_or("").to_lowercase();
            let data = txobj["data"].as_str().unwrap_or("").to_lowercase();
            let sel = if data.len() >= 10 { &data[..10] } else { "" };
            if sel == selector("getPair(address,address)") {
                json!(format!("0x{}", word_addr(pair)))
            } else if sel == selector("decimals()") {
                json!(word_u256_str(18))
            } else if to == pair {
                if sel == selector("token0()") {
                    json!(format!("0x{}", word_addr(token0)))
                } else if sel == selector("token1()") {
                    json!(format!("0x{}", word_addr(token1)))
                } else if sel == selector("getReserves()") {
                    let r0 = word_u128(1000u128 * 1_000_000_000_000_000_000u128);
                    let r1 = word_u128(2u128 * 1_000_000_000_000_000_000u128);
                    let ts = word_u64(1_700_000_000);
                    json!(format!("0x{r0}{r1}{ts}"))
                } else {
                    json!("0x")
                }
            } else {
                json!("0x")
            }
        }
        _ => json!(null),
    }
}

// ── loopback WebSocket ─────────────────────────────────────────────────

fn accept_ws(listener: &TcpListener) -> Result<(TcpStream, String, FrameReader), String> {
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

fn read_client_frame(
    stream: &mut TcpStream,
    reader: &mut FrameReader,
) -> Result<IncomingEvent, String> {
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
            Err(e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                return Err("timeout io waiting ws frame".into());
            }
            Err(e) => return Err(format!("read ws frame: {e}")),
        }
    }
}

fn send_ws_json(stream: &mut TcpStream, v: &Value) {
    let frame = encode_server_frame(true, OPCODE_TEXT, v.to_string().as_bytes());
    let _ = stream.write_all(&frame);
}

enum FramePoll {
    Frame(IncomingEvent),
    Timeout,
    Closed,
}

/// Poll one client frame with a short wait so a test server can keep checking
/// its stop flag while the smoke host is still running.
fn poll_client_frame(
    stream: &mut TcpStream,
    reader: &mut FrameReader,
    wait: Duration,
) -> FramePoll {
    let deadline = Instant::now() + wait;
    let mut buf = [0u8; 4096];
    loop {
        if let Ok(Some(ev)) = reader.next_event() {
            return FramePoll::Frame(ev);
        }
        if Instant::now() >= deadline {
            return FramePoll::Timeout;
        }
        let _ = stream.set_read_timeout(Some(Duration::from_millis(20)));
        match stream.read(&mut buf) {
            Ok(0) => return FramePoll::Closed,
            Ok(n) => reader.push(&buf[..n]),
            Err(e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(_) => return FramePoll::Closed,
        }
    }
}

fn swap_log(
    block: i64,
    log_index: i64,
    tx: &str,
    amount0_in: u128,
    amount1_in: u128,
    amount0_out: u128,
    amount1_out: u128,
) -> Value {
    let data = format!(
        "0x{}{}{}{}",
        word_u128(amount0_in),
        word_u128(amount1_in),
        word_u128(amount0_out),
        word_u128(amount1_out)
    );
    json!({
        "address": PAIR,
        "blockNumber": format!("0x{:x}", block),
        "logIndex": format!("0x{:x}", log_index),
        "transactionHash": tx,
        "topics": [topic0_v2_swap(), topic_addr(SENDER), topic_addr(RECIPIENT)],
        "data": data,
    })
}

fn sync_log(block: i64, log_index: i64, tx: &str, r0: u128, r1: u128) -> Value {
    let data = format!("0x{}{}{}", word_u128(r0), word_u128(r1), word_u64(1_700_000_000));
    json!({
        "address": PAIR,
        "blockNumber": format!("0x{:x}", block),
        "logIndex": format!("0x{:x}", log_index),
        "transactionHash": tx,
        "topics": [topic0_v2_sync()],
        "data": data,
    })
}

fn notification(sub_id: &Value, log: &Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "method": "eth_subscription",
        "params": {"subscription": sub_id, "result": log}
    })
}

fn smoke_config(ws_url: String, http_url: String) -> WatcherConfig {
    WatcherConfig::from_json(&json!({
        "wsUrl": ws_url,
        "httpUrl": http_url,
        "pingIntervalMs": 100000,
        "heartbeatMs": 0,
        "subAckMs": 5000,
        "fetchTimeoutMs": 5000,
    }))
}

fn stop_and_join(
    stop: Arc<AtomicBool>,
    handles: Vec<thread::JoinHandle<()>>,
) {
    stop.store(true, Ordering::SeqCst);
    for h in handles {
        let _ = h.join();
    }
}

// ── tests ──────────────────────────────────────────────────────────────

#[test]
fn provided_pair_end_to_end_decodes_sync_swap_and_pumps_price_events() {
    let (http_url, rpc_stop, rpc_handle) =
        spawn_rpc_server(make_rpc_handler(PAIR, TOKEN, WBNB));
    let ws_stop = rpc_stop.clone();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let ws_port = listener.local_addr().unwrap().port();
    let ws_url = format!("ws://127.0.0.1:{ws_port}/ws/{SECRET_PATH}");
    let ws_handle = thread::spawn(move || {
        let (mut stream, path, mut reader) = accept_ws(&listener).unwrap();
        assert!(path.contains(SECRET_PATH));
        let ev = read_client_frame(&mut stream, &mut reader).unwrap();
        let req: Value = match ev {
            IncomingEvent::Text(s) => serde_json::from_str(&s).unwrap(),
            other => panic!("expected subscribe text frame, got {other:?}"),
        };
        // Pool-level subscription shape: only this pair's Swap/Sync topics.
        assert_eq!(req["method"], "eth_subscribe");
        assert_eq!(req["params"][0], "logs");
        assert_eq!(req["params"][1]["address"], PAIR);
        let topics = req["params"][1]["topics"][0].as_array().unwrap();
        assert_eq!(topics.len(), 2);
        let topic_strs: Vec<String> = topics
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        assert!(topic_strs.contains(&topic0_v2_swap()));
        assert!(topic_strs.contains(&topic0_v2_sync()));
        let sub_id = json!("0xsub1");
        send_ws_json(
            &mut stream,
            &json!({"jsonrpc": "2.0", "id": req["id"], "result": sub_id}),
        );
        // Sync updates reserves (1000 token / 2 WBNB -> spot 0.002).
        let r0 = 1000u128 * 1_000_000_000_000_000_000u128;
        let r1 = 2u128 * 1_000_000_000_000_000_000u128;
        send_ws_json(
            &mut stream,
            &notification(&sub_id, &sync_log(100, 0, &tx_hash('a'), r0, r1)),
        );
        // Swap buy (quote token1 in -> token0 out) and swap sell.
        let buy = swap_log(
            101,
            0,
            &tx_hash('b'),
            0,
            100_000_000_000_000_000,
            50_000_000_000_000_000_000,
            0,
        );
        let sell = swap_log(
            102,
            0,
            &tx_hash('c'),
            100_000_000_000_000_000_000,
            0,
            0,
            200_000_000_000_000_000,
        );
        send_ws_json(&mut stream, &notification(&sub_id, &buy));
        send_ws_json(&mut stream, &notification(&sub_id, &sell));
        // Wait for the smoke window to finish and the client to stop.
        while !ws_stop.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(10));
        }
        let _ = stream.write_all(&encode_server_frame(true, OPCODE_CLOSE, &[]));
        let _ = stream.flush();
    });

    let req = WatcherSmokeRequest {
        token: TOKEN.to_string(),
        pair: Some(PAIR.to_string()),
        quote: Some(WBNB.to_string()),
        platform: Some("fourmeme".to_string()),
        config: smoke_config(ws_url, http_url),
    };
    let opts = WatcherSmokeOptions {
        duration_ms: 400,
        poll_interval_ms: 5,
        connect_timeout_ms: 3000,
        subscribe_timeout_ms: 3000,
        max_samples: 8,
    };
    let report = run_watcher_smoke(&req, &EnvConfig::new(), &opts);
    let text = report.to_json().to_string();
    assert!(report.ok, "failure={:?}", report.failure);
    assert!(report.opened && report.watch_ok && report.subscription_acked);
    assert_eq!(report.discovery_mode, "provided_pair");
    assert_eq!(report.pair, PAIR);
    assert_eq!(report.quote, WBNB.to_lowercase());
    assert_eq!(
        report.subscription_name,
        format!("pool:{PAIR}")
    );
    let pool = report.pool.as_ref().unwrap();
    assert_eq!(pool.token0, TOKEN);
    assert_eq!(pool.token1, WBNB.to_lowercase());
    assert_eq!(pool.decimals0, 18);
    assert_eq!(pool.decimals1, 18);
    assert_eq!(report.raw_logs.logs_received, 3);
    assert_eq!(report.raw_logs.sync_logs, 1);
    assert_eq!(report.raw_logs.swap_logs, 2);
    assert_eq!(report.raw_logs.buy_swaps, 1);
    assert_eq!(report.raw_logs.sell_swaps, 1);
    assert_eq!(report.raw_logs.decode_errors, 0);
    assert_eq!(report.raw_logs.distinct_txs, 2);
    assert_eq!(report.raw_logs.samples.len(), 2);
    assert_eq!(report.raw_logs.samples[0].side, "buy");
    assert_eq!(report.raw_logs.samples[1].side, "sell");
    assert_eq!(report.raw_logs.quote_amount_min.as_deref(), Some("0.1"));
    assert_eq!(report.raw_logs.quote_amount_max.as_deref(), Some("0.2"));
    assert_eq!(report.raw_logs.token_amount_min.as_deref(), Some("50"));
    assert_eq!(report.raw_logs.token_amount_max.as_deref(), Some("100"));
    assert_eq!(report.raw_logs.price_quote_min.as_deref(), Some("0.002"));
    assert_eq!(report.raw_logs.price_quote_max.as_deref(), Some("0.002"));
    assert!(report.price_events.total >= 3);
    assert!(report.price_events.by_kind.get("v2-sync").copied().unwrap_or(0) >= 1);
    assert!(report.price_events.swap_buy >= 1);
    assert!(report.price_events.swap_sell >= 1);
    assert_eq!(report.price_events.price_bnb_min.as_deref(), Some("0.002"));
    assert_eq!(report.price_events.price_bnb_max.as_deref(), Some("0.002"));
    assert_eq!(report.watcher_stats.logs_received, 3);
    assert_eq!(report.watcher_stats.decode_errors, 0);
    assert!(report.cleanup_stopped);
    assert_eq!(report.active_sockets_after_stop, 0);
    assert!(!text.contains(SECRET_PATH));
    assert!(text.contains("/ws/***"));
    assert!(text.contains("ws://127.0.0.1"));
    let ep = report.endpoint.as_ref().unwrap();
    assert!(ep.host.starts_with("127.0.0.1"));
    assert!(!ep.tls);
    assert!(report.http_host.starts_with("127.0.0.1"));
    assert!(!report.http_host.contains(SECRET_PATH));

    stop_and_join(rpc_stop, vec![rpc_handle, ws_handle]);
}

#[test]
fn factory_get_pair_discovery_subscribes_to_pool_only() {
    let (http_url, rpc_stop, rpc_handle) =
        spawn_rpc_server(make_rpc_handler(PAIR, TOKEN, WBNB));
    let ws_stop = rpc_stop.clone();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let ws_port = listener.local_addr().unwrap().port();
    let ws_url = format!("ws://127.0.0.1:{ws_port}/ws/{SECRET_PATH}");
    let ws_handle = thread::spawn(move || {
        let (mut stream, _path, mut reader) = accept_ws(&listener).unwrap();
        let ev = read_client_frame(&mut stream, &mut reader).unwrap();
        let req: Value = match ev {
            IncomingEvent::Text(s) => serde_json::from_str(&s).unwrap(),
            other => panic!("expected subscribe text frame, got {other:?}"),
        };
        assert_eq!(req["method"], "eth_subscribe");
        assert_eq!(req["params"][0], "logs");
        assert_eq!(req["params"][1]["address"], PAIR);
        let sub_id = json!("0xsub2");
        send_ws_json(
            &mut stream,
            &json!({"jsonrpc": "2.0", "id": req["id"], "result": sub_id}),
        );
        // One Sync log is enough to exercise decode + price event.
        let r0 = 500u128 * 1_000_000_000_000_000_000u128;
        let r1 = 1u128 * 1_000_000_000_000_000_000u128;
        send_ws_json(
            &mut stream,
            &notification(&sub_id, &sync_log(200, 0, &tx_hash('d'), r0, r1)),
        );
        while !ws_stop.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(10));
        }
    });

    let req = WatcherSmokeRequest {
        token: TOKEN.to_string(),
        pair: None,
        quote: Some(WBNB.to_string()),
        platform: None,
        config: smoke_config(ws_url, http_url),
    };
    let opts = WatcherSmokeOptions {
        duration_ms: 250,
        poll_interval_ms: 5,
        connect_timeout_ms: 3000,
        subscribe_timeout_ms: 3000,
        max_samples: 4,
    };
    let report = run_watcher_smoke(&req, &EnvConfig::new(), &opts);
    assert!(report.ok, "failure={:?}", report.failure);
    assert_eq!(report.discovery_mode, "factory_get_pair");
    assert_eq!(report.pair, PAIR);
    assert_eq!(report.quote, WBNB.to_lowercase());
    assert_eq!(report.raw_logs.sync_logs, 1);
    assert_eq!(report.raw_logs.swap_logs, 0);
    assert!(report.price_events.total >= 1);
    assert_eq!(report.active_sockets_after_stop, 0);
    stop_and_join(rpc_stop, vec![rpc_handle, ws_handle]);
}

#[test]
fn subscribe_ack_timeout_fails_loud_and_cleans_up() {
    let (http_url, rpc_stop, rpc_handle) =
        spawn_rpc_server(make_rpc_handler(PAIR, TOKEN, WBNB));
    let ws_stop = rpc_stop.clone();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let ws_port = listener.local_addr().unwrap().port();
    let ws_url = format!("ws://127.0.0.1:{ws_port}/ws/{SECRET_PATH}");
    let ws_handle = thread::spawn(move || {
        let (mut stream, _path, mut reader) = accept_ws(&listener).unwrap();
        let ev = read_client_frame(&mut stream, &mut reader).unwrap();
        let req: Value = match ev {
            IncomingEvent::Text(s) => serde_json::from_str(&s).unwrap(),
            other => panic!("expected subscribe text frame, got {other:?}"),
        };
        assert_eq!(req["method"], "eth_subscribe");
        // Deliberately never send the subscribe ack.
        while !ws_stop.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(10));
        }
        let _ = stream.flush();
    });

    let req = WatcherSmokeRequest {
        token: TOKEN.to_string(),
        pair: Some(PAIR.to_string()),
        quote: Some(WBNB.to_string()),
        platform: None,
        config: smoke_config(ws_url, http_url),
    };
    let opts = WatcherSmokeOptions {
        duration_ms: 200,
        poll_interval_ms: 5,
        connect_timeout_ms: 2000,
        subscribe_timeout_ms: 300,
        max_samples: 4,
    };
    let report = run_watcher_smoke(&req, &EnvConfig::new(), &opts);
    let f = report.failure.as_ref().expect("expected failure");
    assert_eq!(f.category, failure_category::SUBSCRIBE_NOT_ACKED);
    assert!(!report.ok);
    assert!(report.opened);
    assert!(report.watch_ok);
    assert!(!report.subscription_acked);
    assert!(report.cleanup_stopped);
    assert_eq!(report.active_sockets_after_stop, 0);
    assert!(!report.to_json().to_string().contains(SECRET_PATH));
    stop_and_join(rpc_stop, vec![rpc_handle, ws_handle]);
}

#[test]
fn pair_mismatch_watch_failure_is_loud_sanitized_and_cleaned_up() {
    let (http_url, rpc_stop, rpc_handle) =
        spawn_rpc_server(make_rpc_handler(PAIR, OTHER_TOKEN, WBNB));
    let ws_stop = rpc_stop.clone();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let ws_port = listener.local_addr().unwrap().port();
    let ws_url = format!("ws://127.0.0.1:{ws_port}/ws/{SECRET_PATH}");
    let ws_handle = thread::spawn(move || {
        let _ws = accept_ws(&listener);
        while !ws_stop.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(10));
        }
    });

    let req = WatcherSmokeRequest {
        token: TOKEN.to_string(),
        pair: Some(PAIR.to_string()),
        quote: Some(WBNB.to_string()),
        platform: None,
        config: smoke_config(ws_url, http_url),
    };
    let opts = WatcherSmokeOptions {
        duration_ms: 200,
        poll_interval_ms: 5,
        connect_timeout_ms: 2000,
        subscribe_timeout_ms: 2000,
        max_samples: 4,
    };
    let report = run_watcher_smoke(&req, &EnvConfig::new(), &opts);
    let f = report.failure.as_ref().expect("expected watch failure");
    assert_eq!(f.category, failure_category::WATCH_FAILED);
    assert!(f.detail.contains("PAIR_MISMATCH"), "detail={}", f.detail);
    assert!(!report.ok);
    assert!(!report.watch_ok);
    assert!(report.cleanup_stopped);
    assert_eq!(report.active_sockets_after_stop, 0);
    assert!(!report.to_json().to_string().contains(SECRET_PATH));
    stop_and_join(rpc_stop, vec![rpc_handle, ws_handle]);
}

#[test]
fn config_and_address_errors_fail_before_network_and_do_not_leak_secrets() {
    // Missing URL.
    let req = WatcherSmokeRequest {
        token: TOKEN.to_string(),
        pair: Some(PAIR.to_string()),
        quote: Some(WBNB.to_string()),
        platform: None,
        config: WatcherConfig::default_config(),
    };
    let report = run_watcher_smoke(
        &req,
        &EnvConfig::new(),
        &WatcherSmokeOptions::default(),
    );
    let f = report.failure.as_ref().expect("expected failure");
    assert_eq!(f.category, failure_category::MISSING_URL);
    assert!(!report.ok);

    // Secret in explicit wsUrl with no derivable http endpoint: fixed error.
    let secret_cfg = WatcherConfig::from_json(&json!({
        "wsUrl": format!("wss://custom.example/{SECRET_PATH}")
    }));
    let report2 = run_watcher_smoke(
        &WatcherSmokeRequest {
            token: TOKEN.to_string(),
            pair: Some(PAIR.to_string()),
            quote: Some(WBNB.to_string()),
            platform: None,
            config: secret_cfg,
        },
        &EnvConfig::new(),
        &WatcherSmokeOptions::default(),
    );
    let f2 = report2.failure.as_ref().expect("expected failure");
    assert_eq!(f2.category, failure_category::CONFIG_ERROR);
    let text2 = report2.to_json().to_string();
    assert!(!text2.contains(SECRET_PATH));
    assert!(!f2.detail.contains(SECRET_PATH));
    assert!(!f2.detail.contains("custom.example"));

    // Invalid address rejects before any network call.
    let report3 = run_watcher_smoke(
        &WatcherSmokeRequest {
            token: "not-an-address".to_string(),
            pair: None,
            quote: None,
            platform: None,
            config: smoke_config(
                format!("ws://127.0.0.1:1/ws/{SECRET_PATH}"),
                "http://127.0.0.1:1/".to_string(),
            ),
        },
        &EnvConfig::new(),
        &WatcherSmokeOptions::default(),
    );
    let f3 = report3.failure.as_ref().expect("expected failure");
    assert_eq!(f3.category, failure_category::INVALID_ADDRESS);
    assert!(!report3.ok);
}

#[test]
fn open_before_first_pump_watch_subscribes_once_without_duplicates() {
    // QA M4 N11 / supplier N1 regression: make discovery RPCs slow enough that
    // the WSS transport reaches OPEN during `watcher.watch()` discovery, before
    // the host's first pump handles the queued transport `Open` event. The
    // client must send exactly one `eth_subscribe` (from on_open), receive one
    // ack / one notification and produce zero stale logs.
    let ws_ready = Arc::new(AtomicBool::new(false));
    let ws_ready_rpc = ws_ready.clone();
    let inner = make_rpc_handler(PAIR, TOKEN, WBNB);
    let (http_url, rpc_stop, rpc_handle) = spawn_rpc_server(move |method, req| {
        // Hold the first discovery RPC until the loopback WS handshake is
        // complete, then let the transport thread settle to OPEN before
        // returning. This deterministically reproduces the QA N11 / N1 window
        // (transport OPEN before watch() calls add_subscription, with the host
        // pump not yet draining the queued Open event).
        if !ws_ready_rpc.load(Ordering::SeqCst) {
            let deadline = Instant::now() + Duration::from_secs(5);
            while !ws_ready_rpc.load(Ordering::SeqCst) && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(5));
            }
            thread::sleep(Duration::from_millis(150));
        }
        inner(method, req)
    });
    let ws_stop = rpc_stop.clone();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let ws_port = listener.local_addr().unwrap().port();
    let ws_url = format!("ws://127.0.0.1:{ws_port}/ws/{SECRET_PATH}");
    let sub_count = Arc::new(AtomicUsize::new(0));
    let sub_count_server = sub_count.clone();
    let ws_handle = thread::spawn(move || {
        let (mut stream, _path, mut reader) = accept_ws(&listener).unwrap();
        ws_ready.store(true, Ordering::SeqCst);
        let r0 = 1000u128 * 1_000_000_000_000_000_000u128;
        let r1 = 2u128 * 1_000_000_000_000_000_000u128;
        while !ws_stop.load(Ordering::SeqCst) {
            match poll_client_frame(&mut stream, &mut reader, Duration::from_millis(50)) {
                FramePoll::Frame(IncomingEvent::Text(s)) => {
                    let req: Value = match serde_json::from_str(&s) {
                        Ok(v) => v,
                        Err(_) => continue,
                    };
                    if req["method"] == "eth_subscribe" {
                        let n = sub_count_server.fetch_add(1, Ordering::SeqCst) + 1;
                        let sub_id = format!("0xsub{n}");
                        send_ws_json(
                            &mut stream,
                            &json!({"jsonrpc": "2.0", "id": req["id"], "result": sub_id}),
                        );
                        // Respond to every subscription with one log; a
                        // pre-fix duplicate subscribe would therefore deliver
                        // the same log twice (stale_logs > 0).
                        send_ws_json(
                            &mut stream,
                            &notification(
                                &json!(sub_id),
                                &sync_log(100, 0, &tx_hash('e'), r0, r1),
                            ),
                        );
                    }
                }
                FramePoll::Frame(_) => {}
                FramePoll::Timeout => {}
                FramePoll::Closed => break,
            }
        }
        let _ = stream.write_all(&encode_server_frame(true, OPCODE_CLOSE, &[]));
        let _ = stream.flush();
    });

    let req = WatcherSmokeRequest {
        token: TOKEN.to_string(),
        pair: Some(PAIR.to_string()),
        quote: Some(WBNB.to_string()),
        platform: Some("fourmeme".to_string()),
        config: smoke_config(ws_url, http_url),
    };
    let opts = WatcherSmokeOptions {
        duration_ms: 200,
        poll_interval_ms: 5,
        connect_timeout_ms: 5000,
        subscribe_timeout_ms: 5000,
        max_samples: 4,
    };
    let report = run_watcher_smoke(&req, &EnvConfig::new(), &opts);
    assert!(report.ok, "failure={:?}", report.failure);
    assert_eq!(report.discovery_mode, "provided_pair");
    assert_eq!(report.pair, PAIR);
    assert_eq!(
        sub_count.load(Ordering::SeqCst),
        1,
        "exactly one eth_subscribe should be sent for the pool subscription"
    );
    assert_eq!(report.client_stats.subscribe_acks, 1);
    assert_eq!(report.client_stats.notifications, 1);
    assert_eq!(report.watcher_stats.logs_received, 1);
    assert_eq!(report.watcher_stats.stale_logs, 0);
    assert_eq!(
        report.watcher_stats.anchor_count, 2,
        "initial anchor + one re-anchor on the single subscribed ack"
    );
    assert_eq!(report.raw_logs.logs_received, 1);
    assert_eq!(report.raw_logs.sync_logs, 1);
    assert_eq!(report.price_events.total, 1);
    assert_eq!(report.active_sockets_after_stop, 0);
    stop_and_join(rpc_stop, vec![rpc_handle, ws_handle]);
}

#[test]
fn invalid_provided_pair_fallback_is_labelled_factory_get_pair() {
    // QA M4 N4: when the provided dexPool passes read but does not contain the
    // target token, discovery falls back to factory.getPair; the report must
    // reflect the actual discovery source (`factory_get_pair`), not the request.
    let inner = make_rpc_handler(PAIR, TOKEN, WBNB);
    let (http_url, rpc_stop, rpc_handle) = spawn_rpc_server(move |method, req| {
        if method == "eth_call" {
            let tx = &req["params"][0];
            let to = tx["to"].as_str().unwrap_or("").to_lowercase();
            let data = tx["data"].as_str().unwrap_or("").to_lowercase();
            let sel = if data.len() >= 10 { &data[..10] } else { "" };
            if to == BAD_PAIR {
                if sel == selector("token0()") {
                    return json!(format!("0x{}", word_addr(OTHER_TOKEN)));
                }
                if sel == selector("token1()") {
                    return json!(format!("0x{}", word_addr(WBNB)));
                }
                if sel == selector("getReserves()") {
                    let r0 = word_u128(100u128 * 1_000_000_000_000_000_000u128);
                    let r1 = word_u128(1u128 * 1_000_000_000_000_000_000u128);
                    let ts = word_u64(1_700_000_000);
                    return json!(format!("0x{r0}{r1}{ts}"));
                }
            }
        }
        inner(method, req)
    });
    let ws_stop = rpc_stop.clone();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let ws_port = listener.local_addr().unwrap().port();
    let ws_url = format!("ws://127.0.0.1:{ws_port}/ws/{SECRET_PATH}");
    let ws_handle = thread::spawn(move || {
        let (mut stream, _path, mut reader) = accept_ws(&listener).unwrap();
        let ev = read_client_frame(&mut stream, &mut reader).unwrap();
        let req: Value = match ev {
            IncomingEvent::Text(s) => serde_json::from_str(&s).unwrap(),
            other => panic!("expected subscribe text frame, got {other:?}"),
        };
        assert_eq!(req["method"], "eth_subscribe");
        assert_eq!(req["params"][0], "logs");
        assert_eq!(req["params"][1]["address"], PAIR);
        let sub_id = json!("0xsubbad");
        send_ws_json(
            &mut stream,
            &json!({"jsonrpc": "2.0", "id": req["id"], "result": sub_id}),
        );
        let r0 = 500u128 * 1_000_000_000_000_000_000u128;
        let r1 = 1u128 * 1_000_000_000_000_000_000u128;
        send_ws_json(
            &mut stream,
            &notification(&sub_id, &sync_log(300, 0, &tx_hash('f'), r0, r1)),
        );
        while !ws_stop.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(10));
        }
    });

    let req = WatcherSmokeRequest {
        token: TOKEN.to_string(),
        pair: Some(BAD_PAIR.to_string()),
        quote: Some(WBNB.to_string()),
        platform: None,
        config: smoke_config(ws_url, http_url),
    };
    let opts = WatcherSmokeOptions {
        duration_ms: 200,
        poll_interval_ms: 5,
        connect_timeout_ms: 3000,
        subscribe_timeout_ms: 3000,
        max_samples: 4,
    };
    let report = run_watcher_smoke(&req, &EnvConfig::new(), &opts);
    assert!(report.ok, "failure={:?}", report.failure);
    assert_eq!(report.pair, PAIR, "fallback factory.getPair pair");
    assert_eq!(report.discovery_mode, "factory_get_pair");
    assert_eq!(report.raw_logs.sync_logs, 1);
    assert_eq!(report.price_events.total, 1);
    assert_eq!(report.active_sockets_after_stop, 0);
    stop_and_join(rpc_stop, vec![rpc_handle, ws_handle]);
}
