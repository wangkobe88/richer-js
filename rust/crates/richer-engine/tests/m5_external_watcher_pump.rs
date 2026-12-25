//! External-market production watcher adapter (M5 engine bridge): loopback
//! WS swap notifications + loopback HTTP JSON-RPC pool discovery, pumped through
//! the engine (`pump_host_cycle` -> `ExternalMarketWatcher::pump` ->
//! `on_client_notification` -> `on_price` -> `on_external_market_price`) on a
//! mock live trader. Zero real network / DB.

mod m5_orchestration_support;

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use m5_orchestration_support::*;
use richer_collector::config::EnvConfig as CollectorEnvConfig;
use richer_collector::external_market::chain_configs::BSC;
use richer_collector::ws_protocol::{
    accept_key, encode_server_frame, find_header_end, FrameReader, IncomingEvent, OPCODE_TEXT,
};
use richer_engine::r#abstract::lifecycle::EngineMode;
use richer_engine::r#abstract::live::adapters::prod::ProdExternalMarketFactory;
use richer_engine::r#abstract::scans::GraduationInfo;
use richer_engine::traits::ExternalMarketFactory;
use serde_json::{json, Value};

// ───────────────────────────── loopback HTTP RPC ─────────────────────────────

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
    let path = first.split_whitespace().nth(1).unwrap_or("").to_string();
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

fn word_hex(v: u128) -> String {
    format!("{:064x}", v)
}

fn word_addr(addr: &str) -> String {
    format!("{:0>64}", addr.trim_start_matches("0x").to_lowercase())
}

fn selector(sig: &str) -> String {
    let h = richer_collector::abi::keccak256_hex(sig.as_bytes());
    h[..10].to_string()
}

fn spawn_rpc_server(
    token: &str,
    pair: &str,
    stop: Arc<AtomicBool>,
) -> (String, thread::JoinHandle<usize>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let token = token.to_string();
    let pair = pair.to_string();
    let handle = thread::spawn(move || {
        let sel_reserves = selector("getReserves()");
        let sel_token0 = selector("token0()");
        let sel_token1 = selector("token1()");
        let sel_decimals = selector("decimals()");
        let mut handled = 0usize;
        let deadline = Instant::now() + Duration::from_secs(15);
        while !stop.load(Ordering::SeqCst) && Instant::now() < deadline {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    if let Ok((_path, req)) = read_http_request(&mut stream) {
                        let id = req.get("id").cloned().unwrap_or(json!(1));
                        let method = req.get("method").and_then(|m| m.as_str()).unwrap_or("");
                        let result = match method {
                            "eth_blockNumber" => json!("0x64"),
                            "eth_call" => {
                                let call = &req["params"][0];
                                let to = call
                                    .get("to")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_lowercase();
                                let data = call
                                    .get("data")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_lowercase();
                                let sel = data.get(..10).unwrap_or("");
                                if sel == sel_reserves && to == pair.to_lowercase() {
                                    // reserve0=1000e18 tokens, reserve1=10000e18 WBNB -> price 10 BNB
                                    json!(format!(
                                        "0x{}{}{}",
                                        word_hex(1_000_000_000_000_000_000_000u128),
                                        word_hex(10_000_000_000_000_000_000_000u128),
                                        word_hex(1_700_000_000)
                                    ))
                                } else if sel == sel_token0 && to == pair.to_lowercase() {
                                    json!(format!("0x{}", word_addr(&token)))
                                } else if sel == sel_token1 && to == pair.to_lowercase() {
                                    json!(format!("0x{}", word_addr(BSC.wbnb)))
                                } else if sel == sel_decimals {
                                    json!(format!("0x{}", word_hex(18)))
                                } else {
                                    json!("0x")
                                }
                            }
                            _ => json!(null),
                        };
                        let resp = json!({"jsonrpc":"2.0","id":id,"result":result});
                        write_http_json(&mut stream, 200, &resp);
                        handled += 1;
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(5));
                }
                Err(_) => break,
            }
        }
        handled
    });
    (format!("http://127.0.0.1:{}/", addr.port()), handle)
}

// ───────────────────────────── loopback WS (watcher client) ─────────────────────────────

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
            Err(e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                return Err("timeout io waiting ws frame".into())
            }
            Err(e) => return Err(format!("read ws frame: {e}")),
        }
    }
}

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

fn send_ws_json(stream: &mut TcpStream, v: &Value) {
    let frame = encode_server_frame(true, OPCODE_TEXT, v.to_string().as_bytes());
    let _ = stream.write_all(&frame);
}

fn sync_log(pair: &str, reserve0: u128, reserve1: u128, block: u64, log_index: u64) -> Value {
    let topic0 = richer_collector::external_market::chain_configs::topic0_v2_sync();
    json!({
        "address": pair,
        "topics": [topic0],
        "data": format!("0x{}{}", word_hex(reserve0), word_hex(reserve1)),
        "blockNumber": format!("0x{:x}", block),
        "logIndex": format!("0x{:x}", log_index),
        "transactionHash": format!("0xtx{:x}", block),
    })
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

#[test]
fn external_watcher_prod_factory_loopback_swap_trailing_exit_and_pool_scope() {
    let token = "0x0000000000000000000000000000000000000aa1";
    let pair = "0x0000000000000000000000000000000000000bb1";
    let stop_rpc = Arc::new(AtomicBool::new(false));
    let (rpc_url, rpc_handle) = spawn_rpc_server(token, pair, stop_rpc.clone());

    // Loopback WS for the watcher client: subscription ack then test-driven
    // swap notifications.
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    let pair_for_server = pair.to_string();
    let subscriptions: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let subs_for_server = subscriptions.clone();
    let (tx, rx) = mpsc::channel::<Value>();
    let ws_server = thread::spawn(move || {
        let (mut stream, path, mut reader) = ws_accept(&listener).expect("ws accept");
        assert!(path.contains("/ws/"), "watcher client connected path {path}");
        // Read the pool-scoped logs subscription.
        let ev = read_ws_client_frame(&mut stream, &mut reader).expect("subscribe frame");
        let req = match ev {
            IncomingEvent::Text(s) => serde_json::from_str::<Value>(&s).unwrap(),
            other => panic!("expected text subscribe frame, got {other:?}"),
        };
        subs_for_server.lock().unwrap().push(req.clone());
        let id = req.get("id").cloned().unwrap_or(json!(1));
        send_ws_json(
            &mut stream,
            &json!({"jsonrpc":"2.0","id":id,"result":"0xsub1"}),
        );
        // Subscription ack notification path is handled by AnkrWsClient; the
        // engine adapter also feeds `handle_subscribed` (re-anchor). Then send
        // notifications driven by the test.
        loop {
            match rx.recv_timeout(Duration::from_secs(5)) {
                Ok(log) => send_ws_json(
                    &mut stream,
                    &json!({
                        "jsonrpc":"2.0",
                        "method":"eth_subscription",
                        "params":{"subscription":"0xsub1","result":log}
                    }),
                ),
                Err(_) => break,
            }
        }
        let _ = stream.flush();
        let _ = pair_for_server;
    });

    let ws_url = format!("ws://127.0.0.1:{}/ws/TESTKEY_EXT", addr.port());
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        with_external: false,
        ..WorldOpts::default()
    });
    let factory = ProdExternalMarketFactory::from_engine_clock(
        CollectorEnvConfig::new(),
        Rc::new(w.clock.clone()),
        Rc::new(w.logger.clone()),
    );
    w.engine.ports.external_market_factory = Some(Box::new(factory));

    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([{"condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true}]),
    );
    w.init(
        pack,
        json!({
            "tradeAmount": 0.1,
            "fourmemeWs": {
                "externalMarket": {
                    "enabled": true,
                    "drawdownSellPct": 25,
                    "retryIntervalMs": 15000,
                    "wsUrl": ws_url,
                    "httpUrl": rpc_url,
                    "pingIntervalMs": 100000
                }
            }
        }),
    )
    .unwrap();
    assert!(w.engine.external_market_enabled, "external watcher should be enabled");
    assert!(!w.engine.external_market_degraded);
    assert!(w.alerts.borrow().is_empty());
    w.engine.start().unwrap();

    // Seed a live holding and mark it graduated -> engine arms external watch
    // using the production adapter (pool discovery via loopback HTTP RPC).
    w.seed_holding(token, "EXT", 1.0, 1.0);
    if let Some(t) = w.engine.token_pool.get_token_mut(token, Some("bsc")) {
        t.platform = "fourmeme".into();
    }
    w.fa.factors(
        token,
        &[
            ("profitPercent", FactorValueLike::Num(30.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
        ],
    );
    // wait for socket open + watch subscription before arming? arm watch adds
    // subscription (queued until open), so arming immediately is fine.
    w.engine.handle_graduation(&GraduationInfo {
        token: token.to_string(),
        funds_bnb: Some(15.0),
        quote_token: Some(BSC.wbnb.to_string()),
        dex_pool: Some(pair.to_string()),
        quote: None,
        platform: Some("fourmeme".to_string()),
        offers: None,
        token_amount: None,
        funds_quote: None,
        block_number: Some(100),
        block_time_ms: Some(w.clock.now()),
        tx_hash: Some("0xgradtx".to_string()),
        quote_defined: false,
    });
    assert!(
        w.engine.external_managed_tokens.contains(token),
        "graduation in live mode must arm external managed takeover: log={}",
        w.logger.messages().join("\n")
    );
    // Wait until subscription arrived at loopback WS (client opened + sent).
    let subscribed = wait_until(5000, || {
        w.engine.pump_host_cycle();
        !subscriptions.lock().unwrap().is_empty()
    });
    assert!(
        subscribed,
        "no ws subscription; log={} alerts={:?}",
        w.logger.messages().join("\n"),
        w.alerts.borrow()
    );
    {
        let subs = subscriptions.lock().unwrap().clone();
        assert_eq!(subs.len(), 1, "must subscribe only to the holding's pool: {subs:?}");
        let req = &subs[0];
        assert_eq!(req["method"], "eth_subscribe");
        assert_eq!(req["params"][0], "logs");
        assert_eq!(
            req["params"][1]["address"].as_str().unwrap().to_lowercase(),
            pair.to_lowercase()
        );
        assert_ne!(
            req["params"][1]["address"].as_str().unwrap().to_lowercase(),
            BSC.v2_factory.to_lowercase(),
            "must never subscribe to global factory"
        );
        assert_ne!(
            req["params"][1]["address"].as_str().unwrap().to_lowercase(),
            BSC.v2_router.to_lowercase(),
            "must never subscribe to global router"
        );
    }

    // Pump once more so the subscription ack (handle_subscribed re-anchor)
    // finishes; then send price 10 (peak).
    for _ in 0..10 {
        w.engine.pump_host_cycle();
        thread::sleep(Duration::from_millis(10));
    }
    let reanchor_count = w
        .logger
        .messages()
        .iter()
        .filter(|m| m.starts_with("重锚 "))
        .count();
    assert!(
        reanchor_count >= 2,
        "subscription ack must be fed to handle_subscribed (initial anchor + re-anchor); logs={}",
        w.logger.messages().join("\n")
    );
    tx.send(sync_log(pair, 1_000_000_000_000_000_000_000, 10_000_000_000_000_000_000_000, 101, 0))
        .unwrap();
    let peaked = wait_until(5000, || {
        w.engine.pump_host_cycle();
        w.engine
            .external_trailing_states
            .get(token)
            .and_then(|s| s.get("peakPriceBnb"))
            .and_then(|v| v.as_str())
            == Some("10")
    });
    assert!(
        peaked,
        "peak not set: state={:?} log={}",
        w.engine.external_trailing_states.get(token),
        w.logger.messages().join("\n")
    );
    assert!(w.trades.0.borrow().inserted.is_empty(), "no sell at new peak");

    // 24.999% drawdown (7.5001) -> no sell.
    tx.send(sync_log(pair, 1_000_000_000_000_000_000_000, 7_500_100_000_000_000_000_000, 102, 0))
        .unwrap();
    let dipped = wait_until(5000, || {
        w.engine.pump_host_cycle();
        w.engine
            .external_trailing_states
            .get(token)
            .and_then(|s| s.get("lastPriceBnb"))
            .and_then(|v| v.as_str())
            == Some("7.5001")
    });
    assert!(
        dipped,
        "dip price not applied: state={:?} log={}",
        w.engine.external_trailing_states.get(token),
        w.logger.messages().join("\n")
    );
    assert!(
        w.trades.0.borrow().inserted.is_empty(),
        "24.999% drawdown must not sell"
    );

    // Exactly 25% drawdown (7.5) -> trailing exit sell on mock live trader.
    tx.send(sync_log(pair, 1_000_000_000_000_000_000_000, 7_500_000_000_000_000_000_000, 103, 0))
        .unwrap();
    let sold = wait_until(5000, || {
        w.engine.pump_host_cycle();
        !w.trades.0.borrow().inserted.is_empty()
    });
    assert!(
        sold,
        "25% trailing exit did not sell: state={:?} log={} alerts={:?}",
        w.engine.external_trailing_states.get(token),
        w.logger.messages().join("\n"),
        w.alerts.borrow()
    );
    let trades = w.trades.0.borrow().inserted.clone();
    assert_eq!(trades.len(), 1);
    assert_eq!(trades[0]["trade_direction"], "sell");
    assert_eq!(trades[0]["success"], true);
    assert!(w.logger.contains("📉 外盘回撤触发卖出"));
    assert!(w.logger.contains("✅ 外盘回撤卖出成交/清仓"));
    assert!(w.engine.get_holding(token).is_none());
    assert!(!w.engine.external_managed_tokens.contains(token));
    // On sell/disarm the watcher unsubscribes.
    w.engine.stop();
    drop(tx);
    stop_rpc.store(true, Ordering::SeqCst);
    let _ = ws_server.join();
    let rpc_requests = rpc_handle.join().unwrap();
    assert!(rpc_requests >= 4, "expected loopback RPC pool discovery calls, got {rpc_requests}");
}

#[test]
fn external_factory_prod_create_reports_sanitized_url_error() {
    let mut factory = ProdExternalMarketFactory::from_engine_clock(
        CollectorEnvConfig::new(),
        Rc::new(SharedClock::new(1_700_000_000_000.0)),
        Rc::new(SharedLogger::new()),
    );
    let err = match factory.create(
        "exp-x",
        &json!({"enabled": true, "drawdownSellPct": 25, "wsUrl": "ws://127.0.0.1:1/ws/SECRETKEY?x=1"}),
    ) {
        Ok(_) => panic!("expected env missing error"),
        Err(e) => e,
    };
    assert!(!err.contains("SECRETKEY"), "error must not leak ws secret: {err}");
}

// ───────────────────────────── N6: ack order / structured close hooks ─────────────────────────────

fn setup_live_external_world(ws_url: &str, rpc_url: &str, token: &str, pair: &str) -> World {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        with_external: false,
        ..WorldOpts::default()
    });
    let factory = ProdExternalMarketFactory::from_engine_clock(
        CollectorEnvConfig::new(),
        Rc::new(w.clock.clone()),
        Rc::new(w.logger.clone()),
    );
    w.engine.ports.external_market_factory = Some(Box::new(factory));
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([{"condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true}]),
    );
    w.init(
        pack,
        json!({
            "tradeAmount": 0.1,
            "fourmemeWs": {
                "externalMarket": {
                    "enabled": true,
                    "drawdownSellPct": 25,
                    "retryIntervalMs": 15000,
                    "wsUrl": ws_url,
                    "httpUrl": rpc_url,
                    "pingIntervalMs": 100000
                }
            }
        }),
    )
    .unwrap();
    w.engine.start().unwrap();
    w.seed_holding(token, "EXT", 1.0, 1.0);
    if let Some(t) = w.engine.token_pool.get_token_mut(token, Some("bsc")) {
        t.platform = "fourmeme".into();
    }
    w.fa.factors(
        token,
        &[
            ("profitPercent", FactorValueLike::Num(30.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
        ],
    );
    w.engine.handle_graduation(&GraduationInfo {
        token: token.to_string(),
        funds_bnb: Some(15.0),
        quote_token: Some(BSC.wbnb.to_string()),
        dex_pool: Some(pair.to_string()),
        quote: None,
        platform: Some("fourmeme".to_string()),
        offers: None,
        token_amount: None,
        funds_quote: None,
        block_number: Some(100),
        block_time_ms: Some(w.clock.now()),
        tx_hash: Some("0xgradtx".to_string()),
        quote_defined: false,
    });
    assert!(
        w.engine.external_managed_tokens.contains(token),
        "graduation in live mode must arm external managed takeover: log={}",
        w.logger.messages().join("\n")
    );
    w
}

#[test]
fn external_watcher_pump_feeds_subscribed_ack_before_same_pump_notification() {
    let token = "0x0000000000000000000000000000000000000aa2";
    let pair = "0x0000000000000000000000000000000000000bb2";
    let stop_rpc = Arc::new(AtomicBool::new(false));
    let (rpc_url, rpc_handle) = spawn_rpc_server(token, pair, stop_rpc.clone());

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    let pair_for_server = pair.to_string();
    let (sub_tx, sub_rx) = mpsc::channel::<()>();
    let (go_tx, go_rx) = mpsc::channel::<()>();
    let ws_server = thread::spawn(move || {
        let (mut stream, _path, mut reader) = ws_accept(&listener).expect("ws accept");
        let ev = read_ws_client_frame(&mut stream, &mut reader).expect("subscribe frame");
        let req: Value = match ev {
            IncomingEvent::Text(s) => serde_json::from_str(&s).unwrap(),
            other => panic!("expected text subscribe frame, got {other:?}"),
        };
        let id = req.get("id").cloned().unwrap_or(json!(1));
        let _ = sub_tx.send(());
        let _ = go_rx.recv_timeout(Duration::from_secs(5));
        // Ack and a bad sync notification in the same batch (same socket).
        send_ws_json(&mut stream, &json!({"jsonrpc":"2.0","id":id,"result":"0xsub1"}));
        let bad_log = json!({
            "address": pair_for_server,
            "topics": [richer_collector::external_market::chain_configs::topic0_v2_sync()],
            "data": "0x", // too short -> decode error log
            "blockNumber": "0x65",
            "logIndex": "0x0",
            "transactionHash": "0xbad"
        });
        send_ws_json(
            &mut stream,
            &json!({
                "jsonrpc":"2.0",
                "method":"eth_subscription",
                "params":{"subscription":"0xsub1","result":bad_log}
            }),
        );
        thread::sleep(Duration::from_millis(400));
        let _ = stream.flush();
    });

    let ws_url = format!("ws://127.0.0.1:{}/ws/TESTKEY_EXT_ORDER", addr.port());
    let mut w = setup_live_external_world(&ws_url, &rpc_url, token, pair);
    let subscribed = wait_until(5000, || {
        w.engine.pump_host_cycle();
        sub_rx.try_recv().is_ok()
    });
    assert!(
        subscribed,
        "no ws subscription received; log={}",
        w.logger.messages().join("\n")
    );
    let log_before = w.logger.messages().len();
    go_tx.send(()).unwrap();
    // Let the loopback transport read both frames before a single pump.
    thread::sleep(Duration::from_millis(250));
    w.engine.pump_host_cycle();
    let new_logs: Vec<String> = w.logger.messages()[log_before..].to_vec();
    let reanchor_pos = new_logs.iter().position(|m| m.starts_with("重锚 "));
    let error_pos = new_logs
        .iter()
        .position(|m| m.contains("外盘日志处理异常"));
    assert!(
        reanchor_pos.is_some(),
        "ack re-anchor log missing: {new_logs:?}"
    );
    assert!(
        error_pos.is_some(),
        "bad notification was not processed: {new_logs:?}"
    );
    assert!(
        reanchor_pos < error_pos,
        "subscribed ack must be fed before notifications in the same pump: {new_logs:?}"
    );
    w.engine.stop();
    stop_rpc.store(true, Ordering::SeqCst);
    let _ = ws_server.join();
    let _ = rpc_handle.join();
}

#[test]
fn external_watcher_pump_wires_structured_close_hook() {
    let token = "0x0000000000000000000000000000000000000aa3";
    let pair = "0x0000000000000000000000000000000000000bb3";
    let stop_rpc = Arc::new(AtomicBool::new(false));
    let (rpc_url, rpc_handle) = spawn_rpc_server(token, pair, stop_rpc.clone());

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    let ws_server = thread::spawn(move || {
        let (mut stream, _path, mut reader) = ws_accept(&listener).expect("ws accept");
        let ev = read_ws_client_frame(&mut stream, &mut reader).expect("subscribe frame");
        let req: Value = match ev {
            IncomingEvent::Text(s) => serde_json::from_str(&s).unwrap(),
            other => panic!("expected text subscribe frame, got {other:?}"),
        };
        let id = req.get("id").cloned().unwrap_or(json!(1));
        send_ws_json(&mut stream, &json!({"jsonrpc":"2.0","id":id,"result":"0xsub1"}));
        let _ = stream.flush();
        thread::sleep(Duration::from_millis(40));
        // Drop the socket -> transport Close event -> adapter on_client_close.
    });

    let ws_url = format!("ws://127.0.0.1:{}/ws/TESTKEY_EXT_CLOSE", addr.port());
    let mut w = setup_live_external_world(&ws_url, &rpc_url, token, pair);
    let closed = wait_until(5000, || {
        w.engine.pump_host_cycle();
        w.logger.contains("外盘 WSS 关闭")
    });
    assert!(
        closed,
        "structured on_client_close hook not wired; logs={}",
        w.logger.messages().join("\n")
    );
    w.engine.stop();
    stop_rpc.store(true, Ordering::SeqCst);
    let _ = ws_server.join();
    let _ = rpc_handle.join();
}
