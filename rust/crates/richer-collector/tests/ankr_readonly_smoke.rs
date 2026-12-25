//! M4 real ANKR WSS read-only smoke diagnostics tests (zero external network).
//!
//! Covers: subscription request shape (production config/whitelist), endpoint
//! resolution/redaction/failure categories, pure message dispatch/decoder
//! counters for FM and FL, loopback `ws://` end-to-end via the production
//! `ThreadedWsTransport` (including Ping/Pong + cleanup), loopback failure
//! paths (connect refused, missing subscribe ack), and a TLS loopback `wss://`
//! session through system `openssl s_client` (skipped gracefully if
//! openssl/python3 are unavailable).

mod support;

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

use richer_collector::ankr_readonly_smoke::{
    build_subscribe_requests, failure_category, mask_hex, redact_endpoint, run_smoke_platform,
    sanitize_error_text, PlatformSmokeReport, SmokeMessageProcessor, SmokeOptions,
};
use richer_collector::config::{
    CollectorConfig, EnvConfig, Platform, FL_DEFAULT_PORTAL, FM_DEFAULT_TOKEN_MANAGER_V1,
    FM_DEFAULT_TOKEN_MANAGER_V2,
};
use richer_collector::topic0::*;
use richer_collector::ws_protocol::{
    accept_key, encode_server_frame, find_header_end, FrameReader, IncomingEvent, OPCODE_PING,
    OPCODE_TEXT,
};
use richer_collector::ws_transport::check_openssl_available;
use serde_json::{json, Value};
use support::*;

const TOKEN_A: &str = "0x00000000000000000000000000000000000000a1";
const TOKEN_B: &str = "0x00000000000000000000000000000000000000a2";
const TOKEN_C: &str = "0x00000000000000000000000000000000000000a3";
const TRADER: &str = "0x00000000000000000000000000000000000000b1";
const QUOTE: &str = "0x00000000000000000000000000000000000000c1";

fn tx_hash(pair: &str) -> String {
    format!("0x{}", pair.repeat(32))
}

fn hex_ts(sec: i64) -> String {
    format!("0x{:x}", sec)
}

fn env_with(pairs: &[(&str, &str)]) -> EnvConfig {
    EnvConfig::from_pairs(pairs)
}

fn config_with_endpoint(
    platform: Platform,
    endpoint: Option<&str>,
    env: &EnvConfig,
    subscribe_v1: bool,
) -> CollectorConfig {
    let mut sec = CollectorConfig::default_json_section(platform);
    if let Some(u) = endpoint {
        sec["endpointFrom"] = json!("config");
        sec["endpoint"] = json!(u);
    }
    sec["pingIntervalMs"] = json!(100000);
    if subscribe_v1 && platform == Platform::Fourmeme {
        sec["subscribeV1"] = json!(true);
    }
    let mut full = json!({});
    full[platform.section_key()] = sec;
    CollectorConfig::from_full_config(platform, &full, env).expect("config")
}

fn config_from_env(platform: Platform, env: &EnvConfig) -> CollectorConfig {
    let mut full = json!({});
    full[platform.section_key()] = CollectorConfig::default_json_section(platform);
    CollectorConfig::from_full_config(platform, &full, env).expect("config")
}

fn ack_text(id: u64, sub: &str) -> String {
    json!({"jsonrpc": "2.0", "id": id, "result": sub}).to_string()
}

fn head_push_text(sub: &str, bn: i64, ts_sec: i64) -> String {
    json!({
        "jsonrpc": "2.0",
        "method": "eth_subscription",
        "params": {
            "subscription": sub,
            "result": {"number": format!("0x{:x}", bn), "timestamp": hex_ts(ts_sec)}
        }
    })
    .to_string()
}

fn log_push_text(sub: &str, log: &Value) -> String {
    json!({
        "jsonrpc": "2.0",
        "method": "eth_subscription",
        "params": {"subscription": sub, "result": log}
    })
    .to_string()
}

// ── loopback WS harness ────────────────────────────────────────────────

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
        if buf.len() > 64 * 1024 {
            return Err("handshake header too large".into());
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

fn read_client_json(stream: &mut TcpStream, reader: &mut FrameReader) -> Value {
    match read_client_frame(stream, reader).expect("client frame") {
        IncomingEvent::Text(s) => serde_json::from_str(&s).expect("client json"),
        other => panic!("expected text frame, got {other:?}"),
    }
}

fn send_ws_json(stream: &mut TcpStream, v: &Value) {
    let text = v.to_string();
    let frame = encode_server_frame(true, OPCODE_TEXT, text.as_bytes());
    stream.write_all(&frame).expect("send ws json");
}

// ── subscription shape ────────────────────────────────────────────────

#[test]
fn subscribe_requests_match_production_config_and_whitelists() {
    let env = env_with(&[("ANKR_WS_URL", "wss://rpc.ankr.com/bsc/ws/SECRET_KEY_0123456789abcdef")]);
    let fm = config_from_env(Platform::Fourmeme, &env);
    assert_eq!(
        fm.ws_url.as_deref(),
        Some("wss://rpc.ankr.com/bsc/ws/SECRET_KEY_0123456789abcdef")
    );
    let reqs = build_subscribe_requests(&fm, Platform::Fourmeme);
    assert_eq!(reqs.len(), 2);
    assert_eq!(reqs[0].id, 1);
    assert_eq!(reqs[0].payload["method"], "eth_subscribe");
    assert_eq!(reqs[0].payload["params"], json!(["newHeads"]));
    assert_eq!(reqs[1].id, 2);
    assert_eq!(reqs[1].payload["params"][0], "logs");
    let fm_obj = &reqs[1].payload["params"][1];
    assert_eq!(
        fm_obj["address"],
        json!([FM_DEFAULT_TOKEN_MANAGER_V2.to_lowercase()])
    );
    assert_eq!(fm_obj["topics"][0], json!(fm_whitelist_topics()));
    assert_eq!(fm_whitelist_topics().len(), 5);
    let fm_text = reqs[1].text();
    assert!(fm_text.contains(FM_TOKEN_CREATE_TOPIC0));
    assert!(fm_text.contains(FM_TRADE_STOP_TOPIC0));
    assert!(!fm_text.contains(FL_TOKEN_CREATED_TOPIC0));

    // subscribeV1=true adds TokenManagerV1 to the log address list.
    let fm_v1 = config_with_endpoint(
        Platform::Fourmeme,
        Some("wss://rpc.ankr.com/bsc/ws/SECRET_KEY_0123456789abcdef"),
        &env,
        true,
    );
    let fm_v1_reqs = build_subscribe_requests(&fm_v1, Platform::Fourmeme);
    assert_eq!(
        fm_v1_reqs[1].payload["params"][1]["address"],
        json!([
            FM_DEFAULT_TOKEN_MANAGER_V2.to_lowercase(),
            FM_DEFAULT_TOKEN_MANAGER_V1.to_lowercase()
        ])
    );

    // Flap: single portal address + FL whitelist.
    let flap = config_from_env(Platform::Flap, &env);
    let fl_reqs = build_subscribe_requests(&flap, Platform::Flap);
    assert_eq!(fl_reqs.len(), 2);
    let fl_obj = &fl_reqs[1].payload["params"][1];
    assert_eq!(fl_obj["address"], json!([FL_DEFAULT_PORTAL.to_lowercase()]));
    assert_eq!(fl_obj["topics"][0], json!(fl_whitelist_topics()));
    assert_eq!(fl_whitelist_topics().len(), 5);
    let fl_text = fl_reqs[1].text();
    assert!(fl_text.contains(FL_TOKEN_CREATED_TOPIC0));
    assert!(fl_text.contains(FL_TOKEN_QUOTE_SET_TOPIC0));
    assert!(!fl_text.contains(FM_TOKEN_CREATE_TOPIC0));
    // No GMGN router-event subscription (id 3) is ever built.
    for r in reqs.iter().chain(fl_reqs.iter()) {
        assert!(r.id == 1 || r.id == 2);
    }
}

// ── URL resolution/redaction/failures ─────────────────────────────────

#[test]
fn endpoint_resolution_redaction_and_failure_categories() {
    // wss URL from env: redaction masks the path secret.
    let secret = "SENTINEL_SECRET_KEY_1234567890";
    let url = format!("wss://rpc.ankr.com/bsc/ws/{secret}");
    let ep = redact_endpoint(&url).expect("valid url");
    assert!(ep.tls);
    assert_eq!(ep.host, "rpc.ankr.com");
    assert_eq!(ep.port, 443);
    assert_eq!(ep.masked_url, "wss://rpc.ankr.com/bsc/ws/***");
    assert!(!format!("{ep:?}").contains(secret));

    // ANKR_API_KEY derivation matches production resolve_ws_url.
    let env = env_with(&[("ANKR_API_KEY", secret)]);
    let cfg = config_from_env(Platform::Fourmeme, &env);
    assert_eq!(
        cfg.ws_url.as_deref(),
        Some(format!("wss://rpc.ankr.com/bsc/ws/{secret}").as_str())
    );
    let ep2 = redact_endpoint(cfg.ws_url.as_deref().unwrap_or("")).expect("valid url");
    assert!(!ep2.masked_url.contains(secret));
    assert!(!ep2.host.contains(secret));

    // Missing endpoint -> fail-loud `missing_url`, zero network.
    let empty_env = EnvConfig::new();
    let cfg_missing = config_from_env(Platform::Flap, &empty_env);
    assert!(cfg_missing.ws_url.is_none());
    let opts = SmokeOptions::default();
    let rep = run_smoke_platform(
        Platform::Flap,
        &cfg_missing,
        &opts,
        &(|| 1_700_000_000_000.0),
    );
    assert!(!rep.ok);
    let f = rep.failure.clone().expect("failure");
    assert_eq!(f.category, failure_category::MISSING_URL);
    assert!(rep.to_json()["failure"]["category"] == failure_category::MISSING_URL);

    // Invalid URL -> `invalid_url`, detail never echoes the sentinel.
    for bad in [
        format!("https://rpc.ankr.com/bsc/ws/{secret}"),
        format!("wss:///bsc/ws/{secret}"),
        format!("wss://rpc.ankr.com/bsc/ws/{secret} bad"),
    ] {
        let cfg_bad = config_with_endpoint(Platform::Fourmeme, Some(&bad), &empty_env, false);
        let rep_bad =
            run_smoke_platform(Platform::Fourmeme, &cfg_bad, &opts, &(|| 1_700_000_000_000.0));
        assert!(!rep_bad.ok);
        let f = rep_bad.failure.clone().expect("failure");
        assert_eq!(f.category, failure_category::INVALID_URL);
        let dump = rep_bad.to_json().to_string();
        assert!(!dump.contains(secret), "secret leaked: {dump}");
    }

    // openssl preflight failure (missing binary) -> fail-loud before connecting.
    let cfg_tls = config_with_endpoint(
        Platform::Fourmeme,
        Some(&format!("wss://rpc.ankr.com/bsc/ws/{secret}")),
        &empty_env,
        false,
    );
    let mut bad_opts = SmokeOptions::default();
    bad_opts.openssl_program = "/nonexistent/openssl-for-smoke-test".to_string();
    let rep_ssl = run_smoke_platform(
        Platform::Fourmeme,
        &cfg_tls,
        &bad_opts,
        &(|| 1_700_000_000_000.0),
    );
    assert!(!rep_ssl.ok);
    let f = rep_ssl.failure.clone().expect("failure");
    assert_eq!(f.category, failure_category::OPENSSL_PREFLIGHT);
    let dump = rep_ssl.to_json().to_string();
    assert!(!dump.contains(secret), "secret leaked: {dump}");
    assert!(!rep_ssl.opened);

    // Error text sanitizer + hex mask.
    let clean = sanitize_error_text("failed wss://rpc.ankr.com/ws/SECRETKEY_XYZ\nretry");
    assert!(clean.contains("<redacted-url>"));
    assert!(!clean.contains("SECRETKEY_XYZ"));
    assert!(!clean.contains('\n'));
    let long = "a".repeat(500);
    assert_eq!(sanitize_error_text(&long).chars().count(), 240);
    assert_eq!(mask_hex("0x"), "***");
    assert_eq!(mask_hex("0x1234567890abcdef"), "0x123456…cdef");
}

// ── pure FM message processor ─────────────────────────────────────────

#[test]
fn fm_message_processor_counts_decode_validity_latency() {
    let t0 = 1_700_000_000_000.0_f64;
    let mut p = SmokeMessageProcessor::new(Platform::Fourmeme, 8);
    assert_eq!(p.report().messages_total, 0);

    p.process_text("not-json", t0);
    p.process_text("[]", t0);
    p.process_text(&ack_text(1, "0xhead"), t0);
    p.process_text(&ack_text(2, "0xlog"), t0);
    p.process_text(
        &json!({"id": 99, "error": {"code": -32000, "message": "bad wss://rpc.example/ws/SECRETKEY_XYZ"}})
            .to_string(),
        t0,
    );
    // Head 0x10 ts=1700000000 arrives 1500ms after chain timestamp.
    p.process_text(&head_push_text("0xhead", 0x10, 1_700_000_000), t0 + 1500.0);

    let tm = "0x5c952063c7fc8610ffdb798152d69f0b9550762b";
    let create_a = log_json(
        tm,
        FM_TOKEN_CREATE_TOPIC0,
        &fm_create_data(TOKEN_A, "TST", "1000000000000000000000000000"),
        0x10,
        0,
        &tx_hash("aa"),
    );
    let purchase_a = log_json(
        tm,
        FM_TOKEN_PURCHASE_TOPIC0,
        &fm_trade_data(
            TOKEN_A,
            TRADER,
            "1000000000000000",
            "1000000000000000000",
            "1000000000000000",
            "0",
            "0",
        ),
        0x10,
        1,
        &tx_hash("bb"),
    );
    let sale_b = log_json(
        tm,
        FM_TOKEN_SALE_TOPIC0,
        &fm_trade_data(
            TOKEN_B,
            TRADER,
            "2000000000000000",
            "500000000000000000",
            "1000000000000000",
            "0",
            "0",
        ),
        0x11,
        0,
        &tx_hash("cc"),
    );
    p.process_text(&log_push_text("0xlog", &create_a), t0 + 1500.0);
    p.process_text(&log_push_text("0xlog", &purchase_a), t0 + 1700.0);
    // Block 0x11 log arrives before its head -> pending latency resolved later.
    p.process_text(&log_push_text("0xlog", &sale_b), t0 + 2000.0);
    assert_eq!(p.report().pending_log_latency_unresolved, 0);
    p.process_text(&head_push_text("0xhead", 0x11, 1_700_000_001), t0 + 2500.0);

    // Unknown topic0 (valid metadata) on known block.
    let unknown_topic = format!("0x{}", "ab".repeat(32));
    let unknown_log = log_json(
        tm,
        &unknown_topic,
        "0x",
        0x11,
        1,
        &tx_hash("dd"),
    );
    p.process_text(&log_push_text("0xlog", &unknown_log), t0 + 2600.0);

    // Known topic with malformed ABI data -> decode_failed++.
    let malformed_log = log_json(
        tm,
        FM_TOKEN_PURCHASE_TOPIC0,
        "0x1234",
        0x11,
        2,
        &tx_hash("ee"),
    );
    p.process_text(&log_push_text("0xlog", &malformed_log), t0 + 2700.0);

    // Missing transactionHash -> decodes, but metadata invalid (not field_valid).
    let mut missing_tx = create_a.clone();
    if let Some(o) = missing_tx.as_object_mut() {
        o.remove("transactionHash");
        o.insert("blockNumber".to_string(), json!("0x11"));
        o.insert("logIndex".to_string(), json!("0x3"));
    }
    p.process_text(&log_push_text("0xlog", &missing_tx), t0 + 2800.0);

    // Unknown subscription, malformed push, id-less error, malformed head, unknown frame.
    p.process_text(
        &json!({"method": "eth_subscription", "params": {"subscription": "0xother", "result": {}}}).to_string(),
        t0,
    );
    p.process_text(
        &json!({"method": "eth_subscription", "params": null}).to_string(),
        t0,
    );
    p.process_text(&json!({"error": {"message": "boom"}}).to_string(), t0);
    p.process_text(
        &json!({"method": "eth_subscription", "params": {"subscription": "0xhead", "result": {"number": "0x12", "timestamp": "zz"}}}).to_string(),
        t0,
    );
    p.process_text(&json!({"foo": 1}).to_string(), t0);

    let r = p.finish();
    assert!(r.ack_new_heads && r.ack_logs);
    assert_eq!(r.head_sub_id.as_deref(), Some("0xhead"));
    assert_eq!(r.log_sub_id.as_deref(), Some("0xlog"));
    assert_eq!(r.messages_total, 18);
    assert_eq!(r.json_parse_failed, 1);
    assert_eq!(r.non_object_frames, 1);
    assert_eq!(r.rpc_results, 2);
    assert_eq!(r.rpc_errors, 2);
    assert_eq!(r.rpc_error_samples.len(), 2);
    assert!(r.rpc_error_samples[0].contains("<redacted-url>"));
    assert!(!r.rpc_error_samples[0].contains("SECRETKEY_XYZ"));
    assert_eq!(r.head_pushes, 3);
    assert_eq!(r.malformed_heads, 1);
    assert_eq!(r.logs_received, 6);
    assert_eq!(r.logs_decoded_ok, 4);
    assert_eq!(r.logs_decode_failed, 1);
    assert_eq!(r.logs_metadata_valid, 5);
    assert_eq!(r.logs_field_valid, 3);
    assert_eq!(r.decode_failed_samples.len(), 1);
    assert!(r.decode_failed_samples[0].contains("[TokenPurchase]"));
    assert_eq!(r.subscription_pushes_unknown, 1);
    assert_eq!(r.malformed_subscription_pushes, 1);
    assert_eq!(r.unknown_frames, 1);

    assert_eq!(r.unknown_topic0.get(&unknown_topic), Some(&1));
    assert_eq!(r.events_by_type.len(), 3);
    let create = r.events_by_type.get("TokenCreate").cloned().unwrap_or_default();
    assert_eq!((create.total, create.decoded_ok, create.decoded_failed, create.field_valid), (2, 2, 0, 1));
    let purchase = r.events_by_type.get("TokenPurchase").cloned().unwrap_or_default();
    assert_eq!((purchase.total, purchase.decoded_ok, purchase.decoded_failed, purchase.field_valid), (2, 1, 1, 1));
    let sale = r.events_by_type.get("TokenSale").cloned().unwrap_or_default();
    assert_eq!((sale.total, sale.decoded_ok, sale.decoded_failed, sale.field_valid), (1, 1, 0, 1));

    assert_eq!(r.field_validity.address, 6);
    assert_eq!(r.field_validity.topics, 6);
    assert_eq!(r.field_validity.tx_hash, 5);
    assert_eq!(r.field_validity.block_number, 6);
    assert_eq!(r.field_validity.log_index, 6);
    assert_eq!(r.field_validity.data, 6);
    assert_eq!(r.field_validity.token_address, 4);
    assert_eq!(r.distinct_tokens, 2);
    assert_eq!(r.distinct_txs, 5);
    assert_eq!(r.distinct_blocks, 2);
    assert_eq!(r.block_min, Some(0x10));
    assert_eq!(r.block_max, Some(0x11));
    assert_eq!(r.pending_log_latency_unresolved, 0);

    let hl = r.head_latency.clone().expect("head latency");
    assert_eq!(hl.count, 2);
    assert_eq!(hl.min_ms, 1500.0);
    assert_eq!(hl.median_ms, 1500.0);
    assert_eq!(hl.p95_ms, 1500.0);
    assert_eq!(hl.max_ms, 1500.0);

    // Log latencies: 1500 (create), 1700 (purchase), 1000 (sale pending->head),
    // 1600 (unknown), 1700 (malformed), 1800 (missing tx).
    let ll = r.log_latency.clone().expect("log latency");
    assert_eq!(ll.count, 6);
    assert_eq!(ll.min_ms, 1000.0);
    assert_eq!(ll.median_ms, 1650.0);
    assert_eq!(ll.p95_ms, 1800.0);
    assert_eq!(ll.max_ms, 1800.0);

    // Samples are masked digests; full token/tx never appear in the report JSON.
    assert!(!r.samples.is_empty());
    assert!(r.samples.iter().any(|s| s.event == "TokenCreate" && s.token == mask_hex(TOKEN_A) && s.decode_ok));
    let dump = r.to_json().to_string();
    assert!(!dump.contains(TOKEN_A), "full token leaked in report");
    assert!(!dump.contains(TOKEN_B), "full token leaked in report");
    assert!(!dump.contains(&tx_hash("aa")), "full tx leaked in report");
    assert!(!dump.contains("SECRETKEY_XYZ"));
    let rate = r.to_json()["events"]["field_valid_rate"]
        .as_f64()
        .unwrap_or(-1.0);
    assert!((rate - 3.0 / 6.0).abs() < 1e-12, "rate={rate}");
    let decode_rate = r.to_json()["events"]["decode_ok_rate"]
        .as_f64()
        .unwrap_or(-1.0);
    assert!((decode_rate - 0.8).abs() < 1e-12, "decode_rate={decode_rate}");
}

// ── pure FL message processor ─────────────────────────────────────────

#[test]
fn fl_message_processor_decodes_all_production_event_types() {
    let t0 = 1_700_000_000_000.0_f64;
    let mut p = SmokeMessageProcessor::new(Platform::Flap, 8);
    p.process_text(&ack_text(1, "0xh"), t0);
    p.process_text(&ack_text(2, "0xl"), t0);
    p.process_text(&head_push_text("0xh", 0x20, 1_700_000_000), t0 + 500.0);

    let portal = FL_DEFAULT_PORTAL.to_lowercase();
    let logs: Vec<(Value, f64)> = vec![
        (
            log_json(
                &portal,
                FL_TOKEN_CREATED_TOPIC0,
                &fl_create_data(TOKEN_A, "FLT", "1700000000", "1"),
                0x20,
                0,
                &tx_hash("a1"),
            ),
            t0 + 500.0,
        ),
        (
            log_json(
                &portal,
                FL_TOKEN_BOUGHT_TOPIC0,
                &fl_trade_data(TOKEN_A, TRADER, "1000000000000000000", "1000000000000000", "2000000", "1700000000"),
                0x20,
                1,
                &tx_hash("b1"),
            ),
            t0 + 600.0,
        ),
        (
            log_json(
                &portal,
                FL_TOKEN_SOLD_TOPIC0,
                &fl_trade_data(TOKEN_B, TRADER, "500000000000000000", "900000000000000", "1000000", "1700000001"),
                0x20,
                2,
                &tx_hash("c1"),
            ),
            t0 + 700.0,
        ),
        (
            log_json(
                &portal,
                FL_LAUNCHED_TO_DEX_TOPIC0,
                &fl_launch_data(TOKEN_A, QUOTE, "1000000000000000000", "1000000000000000"),
                0x20,
                3,
                &tx_hash("d1"),
            ),
            t0 + 800.0,
        ),
        (
            log_json(
                &portal,
                FL_TOKEN_QUOTE_SET_TOPIC0,
                &fl_quote_set_data(TOKEN_C, QUOTE),
                0x20,
                4,
                &tx_hash("e1"),
            ),
            t0 + 900.0,
        ),
    ];
    for (log, wall) in &logs {
        p.process_text(&log_push_text("0xl", log), *wall);
    }
    let unknown_topic = format!("0x{}", "cd".repeat(32));
    p.process_text(
        &log_push_text("0xl", &log_json(&portal, &unknown_topic, "0x", 0x20, 5, &tx_hash("f1"))),
        t0 + 1000.0,
    );
    p.process_text(
        &log_push_text(
            "0xl",
            &log_json(&portal, FL_TOKEN_BOUGHT_TOPIC0, "0xdead", 0x20, 6, &tx_hash("12")),
        ),
        t0 + 1100.0,
    );

    let r = p.finish();
    assert_eq!(r.logs_received, 7);
    assert_eq!(r.logs_decoded_ok, 5);
    assert_eq!(r.logs_decode_failed, 1);
    assert_eq!(r.logs_metadata_valid, 7);
    assert_eq!(r.logs_field_valid, 5);
    assert_eq!(r.distinct_tokens, 3);
    assert_eq!(r.distinct_txs, 7);
    assert_eq!(r.distinct_blocks, 1);
    assert_eq!(r.block_min, Some(0x20));
    assert_eq!(r.block_max, Some(0x20));
    assert_eq!(r.unknown_topic0.get(&unknown_topic), Some(&1));
    assert_eq!(r.events_by_type.len(), 5);
    for name in ["TokenCreated", "TokenSold", "LaunchedToDEX", "TokenQuoteSet"] {
        let e = r.events_by_type.get(name).cloned().unwrap_or_default();
        assert_eq!((e.total, e.decoded_ok, e.decoded_failed, e.field_valid), (1, 1, 0, 1), "{name}");
    }
    let bought = r.events_by_type.get("TokenBought").cloned().unwrap_or_default();
    assert_eq!((bought.total, bought.decoded_ok, bought.decoded_failed, bought.field_valid), (2, 1, 1, 1));
    assert_eq!(r.field_validity.token_address, 5);
    assert_eq!(r.field_validity.tx_hash, 7);
    let hl = r.head_latency.clone().expect("head latency");
    assert_eq!(hl.count, 1);
    assert_eq!(hl.median_ms, 500.0);
    let ll = r.log_latency.clone().expect("log latency");
    assert_eq!(ll.count, 7);
    assert_eq!(ll.min_ms, 500.0);
    assert_eq!(ll.median_ms, 800.0);
    assert_eq!(ll.p95_ms, 1100.0);
    assert_eq!(ll.max_ms, 1100.0);
}

// ── loopback end-to-end (production ThreadedWsTransport over ws://) ────

#[test]
fn loopback_ws_smoke_end_to_end_with_ping_pong_and_cleanup() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    let secret = "SECRETKEY_LOOPBACK_123456";
    let create_data = fm_create_data(TOKEN_A, "TST", "1000000000000000000000000000");
    let trade_data = fm_trade_data(
        TOKEN_A,
        TRADER,
        "1000000000000000",
        "1000000000000000000",
        "1000000000000000",
        "0",
        "0",
    );
    let server = thread::spawn(move || {
        let (mut stream, path, mut reader) = ws_accept(&listener).unwrap();
        assert_eq!(path, format!("/ws/{secret}"));
        let j1 = read_client_json(&mut stream, &mut reader);
        assert_eq!(j1["method"], "eth_subscribe");
        assert_eq!(j1["params"], json!(["newHeads"]));
        assert_eq!(j1["id"], 1);
        let j2 = read_client_json(&mut stream, &mut reader);
        assert_eq!(j2["method"], "eth_subscribe");
        assert_eq!(j2["params"][0], "logs");
        assert_eq!(
            j2["params"][1]["address"],
            json!([FM_DEFAULT_TOKEN_MANAGER_V2.to_lowercase()])
        );
        assert_eq!(j2["params"][1]["topics"][0], json!(fm_whitelist_topics()));
        assert_eq!(j2["id"], 2);
        send_ws_json(&mut stream, &json!({"jsonrpc": "2.0", "id": 1, "result": "0xhead"}));
        send_ws_json(&mut stream, &json!({"jsonrpc": "2.0", "id": 2, "result": "0xlog"}));
        // Server-side Ping must be auto-Ponged by the production transport.
        stream
            .write_all(&encode_server_frame(true, OPCODE_PING, b"hb"))
            .unwrap();
        match read_client_frame(&mut stream, &mut reader).unwrap() {
            IncomingEvent::Pong(p) => assert_eq!(p, b"hb".to_vec()),
            other => panic!("expected Pong, got {other:?}"),
        }
        send_ws_json(&mut stream, &json!({
            "jsonrpc": "2.0",
            "method": "eth_subscription",
            "params": {"subscription": "0xhead", "result": {"number": "0x10", "timestamp": "0x6553f100"}}
        }));
        let tm = FM_DEFAULT_TOKEN_MANAGER_V2.to_lowercase();
        let create_log = log_json(
            &tm,
            FM_TOKEN_CREATE_TOPIC0,
            &create_data,
            0x10,
            0,
            &tx_hash("aa"),
        );
        let trade_log = log_json(
            &tm,
            FM_TOKEN_PURCHASE_TOPIC0,
            &trade_data,
            0x10,
            1,
            &tx_hash("bb"),
        );
        send_ws_json(&mut stream, &json!({
            "jsonrpc": "2.0",
            "method": "eth_subscription",
            "params": {"subscription": "0xlog", "result": create_log}
        }));
        send_ws_json(&mut stream, &json!({
            "jsonrpc": "2.0",
            "method": "eth_subscription",
            "params": {"subscription": "0xlog", "result": trade_log}
        }));
        thread::sleep(Duration::from_millis(900));
    });

    let env = EnvConfig::new();
    let cfg = config_with_endpoint(
        Platform::Fourmeme,
        Some(&format!("ws://127.0.0.1:{port}/ws/{secret}")),
        &env,
        false,
    );
    let opts = SmokeOptions {
        duration_ms: 600,
        connect_timeout_ms: 3000,
        ping_interval_ms: None,
        ..SmokeOptions::default()
    };
    let t_start = Instant::now();
    let rep = run_smoke_platform(Platform::Fourmeme, &cfg, &opts, &(|| 1_700_000_001_250.0));
    let elapsed = t_start.elapsed();
    assert!(rep.ok, "report: {}", rep.to_json());
    assert!(rep.failure.is_none());
    assert!(rep.opened);
    assert!(rep.ack_new_heads && rep.ack_logs);
    assert!(rep.connect_elapsed_ms.is_some());
    assert_eq!(rep.logs_received, 2);
    assert_eq!(rep.logs_decoded_ok, 2);
    assert_eq!(rep.logs_decode_failed, 0);
    assert_eq!(rep.logs_field_valid, 2);
    assert_eq!(rep.logs_metadata_valid, 2);
    assert_eq!(rep.distinct_tokens, 1);
    assert_eq!(rep.distinct_txs, 2);
    assert_eq!(rep.distinct_blocks, 1);
    assert_eq!(rep.pings_sent, 0);
    assert_eq!(rep.reconnects, 0);
    assert!(rep.graceful_close_sent);
    let create = rep.events_by_type.get("TokenCreate").cloned().unwrap_or_default();
    assert_eq!((create.total, create.decoded_ok, create.field_valid), (1, 1, 1));
    let purchase = rep.events_by_type.get("TokenPurchase").cloned().unwrap_or_default();
    assert_eq!((purchase.total, purchase.decoded_ok, purchase.field_valid), (1, 1, 1));
    // Fixed wall clock 1700000001250 vs head ts 1700000000 -> 1250ms.
    let hl = rep.head_latency.clone().expect("head latency");
    assert_eq!(hl.count, 1);
    assert_eq!(hl.median_ms, 1250.0);
    let ll = rep.log_latency.clone().expect("log latency");
    assert_eq!(ll.count, 2);
    assert_eq!(ll.median_ms, 1250.0);
    let ep = rep.endpoint.clone().expect("endpoint");
    assert!(!ep.tls);
    assert!(ep.masked_url.ends_with("/ws/***"));
    assert!(!ep.masked_url.contains(secret));
    assert!(ep.host.starts_with("127.0.0.1"));
    let dump = rep.to_json().to_string();
    assert!(!dump.contains(secret), "secret leaked in report: {dump}");
    assert_eq!(rep.samples.len(), 2);
    assert!(rep.samples.iter().all(|s| s.decode_ok && s.token.starts_with("0x")));
    // Ran roughly the requested window and closed promptly (no lingering work).
    assert!(elapsed >= Duration::from_millis(550), "elapsed={elapsed:?}");
    assert!(elapsed < Duration::from_secs(4), "elapsed={elapsed:?}");
    assert!(rep.session_elapsed_ms >= 550);
    server.join().unwrap();
}

#[test]
fn loopback_ws_connect_refused_fails_loud_without_leaking_secret() {
    let port = {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let secret = "SECRET_REFUSED_123456";
    let env = EnvConfig::new();
    let cfg = config_with_endpoint(
        Platform::Flap,
        Some(&format!("ws://127.0.0.1:{port}/ws/{secret}")),
        &env,
        false,
    );
    let opts = SmokeOptions {
        duration_ms: 2000,
        connect_timeout_ms: 1000,
        ..SmokeOptions::default()
    };
    let t0 = Instant::now();
    let rep = run_smoke_platform(Platform::Flap, &cfg, &opts, &(|| 1_700_000_000_000.0));
    assert!(!rep.ok);
    assert!(!rep.opened);
    let f = rep.failure.clone().expect("failure");
    assert_eq!(f.category, failure_category::TCP_CONNECT_ERROR, "detail={}", f.detail);
    assert_eq!(rep.reconnects, 0);
    assert!(rep.transport_errors.len() >= 1);
    assert!(t0.elapsed() < Duration::from_millis(1500));
    let dump = rep.to_json().to_string();
    assert!(!dump.contains(secret), "secret leaked: {dump}");
    assert!(dump.contains("tcp_connect_error"));
}

#[test]
fn loopback_ws_missing_logs_ack_fails_loud() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    let secret = "SECRET_NOACK_123456";
    let server = thread::spawn(move || {
        let (mut stream, path, mut reader) = ws_accept(&listener).unwrap();
        assert_eq!(path, format!("/ws/{secret}"));
        let _ = read_client_json(&mut stream, &mut reader);
        let _ = read_client_json(&mut stream, &mut reader);
        // Only acknowledge newHeads; logs ack is intentionally missing.
        send_ws_json(&mut stream, &json!({"jsonrpc": "2.0", "id": 1, "result": "0xhead"}));
        thread::sleep(Duration::from_millis(800));
    });
    let env = EnvConfig::new();
    let cfg = config_with_endpoint(
        Platform::Flap,
        Some(&format!("ws://127.0.0.1:{port}/ws/{secret}")),
        &env,
        false,
    );
    let opts = SmokeOptions {
        duration_ms: 300,
        connect_timeout_ms: 3000,
        ..SmokeOptions::default()
    };
    let rep = run_smoke_platform(Platform::Flap, &cfg, &opts, &(|| 1_700_000_000_000.0));
    assert!(!rep.ok);
    assert!(rep.opened);
    assert!(rep.ack_new_heads);
    assert!(!rep.ack_logs);
    let f = rep.failure.clone().expect("failure");
    assert_eq!(f.category, failure_category::SUBSCRIBE_NOT_ACKED);
    assert!(f.detail.contains("logs"));
    assert!(rep.graceful_close_sent);
    let dump = rep.to_json().to_string();
    assert!(!dump.contains(secret));
    server.join().unwrap();
}

// ── loopback TLS wss:// through system openssl s_client ────────────────

#[test]
fn loopback_tls_wss_smoke_with_openssl_and_ca_verification() {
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
    if !openssl_ok || !python_ok || check_openssl_available().is_err() {
        eprintln!("skip loopback_tls_wss_smoke_with_openssl_and_ca_verification: openssl/python3 unavailable");
        return;
    }
    let dir = std::env::temp_dir().join(format!("rm-m4-ankr-tls-{}", std::process::id()));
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
    if !matches!(&gen, Ok(o) if o.status.success()) {
        let _ = std::fs::remove_dir_all(&dir);
        eprintln!("skip loopback_tls_wss_smoke_with_openssl_and_ca_verification: cert generation failed");
        return;
    }
    let port = {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let create_data = fl_create_data(TOKEN_A, "FLT", "1700000000", "1");
    let trade_data = fl_trade_data(
        TOKEN_A,
        TRADER,
        "1000000000000000000",
        "1000000000000000",
        "2000000",
        "1700000000",
    );
    let script = r#"
import socket, ssl, sys, base64, hashlib, struct, time, json
port, cert, key, create_topic, trade_topic, create_data, trade_data = sys.argv[1:8]
port = int(port)
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(cert, key)
srv = socket.socket()
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", port))
srv.listen(2)
srv.settimeout(15)
def ws_text(s):
    b = s.encode()
    n = len(b)
    if n <= 125:
        return bytes([0x81, n]) + b
    if n <= 0xffff:
        return bytes([0x81, 126]) + struct.pack(">H", n) + b
    return bytes([0x81, 127]) + struct.pack(">Q", n) + b
for i in range(2):
    try:
        conn, _ = srv.accept()
    except Exception:
        break
    conn.settimeout(10)
    try:
        tls = ctx.wrap_socket(conn, server_side=True)
    except Exception:
        try:
            conn.close()
        except Exception:
            pass
        continue
    try:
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
        portal = "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0"
        msgs = [
            {"jsonrpc": "2.0", "id": 1, "result": "0xh"},
            {"jsonrpc": "2.0", "id": 2, "result": "0xl"},
            {"jsonrpc": "2.0", "method": "eth_subscription", "params": {"subscription": "0xh", "result": {"number": "0x20", "timestamp": "0x6553f100"}}},
            {"jsonrpc": "2.0", "method": "eth_subscription", "params": {"subscription": "0xl", "result": {"address": portal, "topics": [create_topic], "data": create_data, "blockNumber": "0x20", "logIndex": "0x0", "transactionHash": "0x" + "aa" * 32}}},
            {"jsonrpc": "2.0", "method": "eth_subscription", "params": {"subscription": "0xl", "result": {"address": portal, "topics": [trade_topic], "data": trade_data, "blockNumber": "0x20", "logIndex": "0x1", "transactionHash": "0x" + "bb" * 32}}},
        ]
        for m in msgs:
            tls.sendall(ws_text(json.dumps(m)))
        time.sleep(0.7)
    except Exception:
        pass
    try:
        tls.close()
    except Exception:
        pass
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
            FL_TOKEN_CREATED_TOPIC0,
            FL_TOKEN_BOUGHT_TOPIC0,
            &create_data,
            &trade_data,
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("spawn python tls server");
    thread::sleep(Duration::from_millis(400));

    let secret = "SECRET_TLS_0123456789abcdef";
    let url = format!("wss://localhost:{port}/ws/{secret}");
    let env = EnvConfig::new();
    let cfg = config_with_endpoint(Platform::Flap, Some(&url), &env, false);
    // Success case: CA file pins the self-signed cert; hostname verified.
    let opts = SmokeOptions {
        duration_ms: 600,
        connect_timeout_ms: 5000,
        openssl_ca_file: Some(cert.to_string_lossy().to_string()),
        ..SmokeOptions::default()
    };
    let rep = run_smoke_platform(Platform::Flap, &cfg, &opts, &(|| 1_700_000_001_500.0));
    assert!(rep.ok, "report: {}", rep.to_json());
    assert!(rep.opened);
    assert!(rep.ack_new_heads && rep.ack_logs);
    assert_eq!(rep.logs_received, 2);
    assert_eq!(rep.logs_decoded_ok, 2);
    assert_eq!(rep.distinct_tokens, 1);
    let ep = rep.endpoint.clone().expect("endpoint");
    assert!(ep.tls);
    assert_eq!(ep.host, format!("localhost:{port}"));
    assert_eq!(ep.masked_url, format!("wss://localhost:{port}/ws/***"));
    assert!(!ep.masked_url.contains(secret));
    let dump = rep.to_json().to_string();
    assert!(!dump.contains(secret), "secret leaked: {dump}");
    assert_eq!(rep.events_by_type.len(), 2);
    let created = rep.events_by_type.get("TokenCreated").cloned().unwrap_or_default();
    assert_eq!((created.total, created.decoded_ok, created.field_valid), (1, 1, 1));
    let bought = rep.events_by_type.get("TokenBought").cloned().unwrap_or_default();
    assert_eq!((bought.total, bought.decoded_ok, bought.field_valid), (1, 1, 1));

    // Failure case without CA: strict TLS verification must reject (no Open).
    let mut bad_opts = opts.clone();
    bad_opts.openssl_ca_file = None;
    bad_opts.duration_ms = 2000;
    bad_opts.connect_timeout_ms = 4000;
    let t0 = Instant::now();
    let bad = run_smoke_platform(Platform::Flap, &cfg, &bad_opts, &(|| 1_700_000_001_500.0));
    assert!(!bad.ok);
    assert!(!bad.opened, "TLS verification unexpectedly passed: {}", bad.to_json());
    let f = bad.failure.clone().expect("failure");
    assert_eq!(f.category, failure_category::HANDSHAKE_ERROR, "detail={}", f.detail);
    assert!(t0.elapsed() < Duration::from_secs(6));
    let bad_dump = bad.to_json().to_string();
    assert!(!bad_dump.contains(secret), "secret leaked: {bad_dump}");
    let _ = child.wait();
    let _ = std::fs::remove_dir_all(&dir);
}

// Small smoke of the failure report helper shape (no network).
#[test]
fn failure_report_json_shape_is_stable() {
    let r = PlatformSmokeReport::failure(
        Platform::Fourmeme,
        failure_category::MISSING_URL,
        "wss://host/ws/SECRET_SHOULD_BE_REDACTED".to_string(),
    );
    let j = r.to_json();
    assert_eq!(j["platform"], "fourmeme");
    assert_eq!(j["ok"], false);
    assert_eq!(j["failure"]["category"], "missing_url");
    assert!(j["failure"]["detail"].as_str().unwrap_or("").contains("<redacted-url>"));
    assert!(!j.to_string().contains("SECRET_SHOULD_BE_REDACTED"));
    assert_eq!(j["transport"]["reconnects"], 0);
}
