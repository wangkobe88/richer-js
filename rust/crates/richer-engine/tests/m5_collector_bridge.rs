//! M5 engine collector-host bridge + external watcher pump tests.
//!
//! Zero real network / DB / real trading: loopback WS / HTTP servers and
//! injected recording DB/fake repos only.

mod m5_orchestration_support;

use std::cell::{Cell, RefCell};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::rc::Rc;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use m5_orchestration_support::*;
use richer_collector::collector_host::{EventWriterHandle, SharedDbClient};
use richer_collector::config::{EnvConfig as CollectorEnvConfig, Platform, SenderResolveConfig};
use richer_collector::sinks::{
    ChainRpc, Clock as CollectorClock, DbClient, DbError, HelperTokenInfo, LatencySink,
    Logger as CollectorLogger, NoopLatency, NoopSleeper, RawLog, SelectQuery, Tm2TokenInfo, V3Slot0,
};
use richer_collector::topic0::*;
use richer_collector::ws_protocol::{
    accept_key, encode_server_frame, find_header_end, FrameReader, IncomingEvent, OPCODE_TEXT,
};
use richer_collector::ws_transport::ThreadedWsTransport;
use richer_collector::wss_event_writer::WssEventWriter;
use richer_engine::r#abstract::collector_bridge::{
    CollectorClockFromEngine, CollectorLoggerFromEngine, HostedCollectorConfig, HostedCollectorRuntime,
    SharedFa as BridgeSharedFa,
};
use serde_json::{json, Value};

// ───────────────────────────── loopback WS helpers ─────────────────────────────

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

// ───────────────────────────── ABI helpers ─────────────────────────────

fn pad_dec_u256(dec: &str) -> String {
    let mut digits = dec.to_string();
    let mut out = Vec::new();
    loop {
        if digits.is_empty() {
            break;
        }
        let mut rem = 0u32;
        let mut next = String::new();
        for c in digits.chars() {
            let cur = rem * 10 + (c as u32 - '0' as u32);
            let d = cur / 16;
            rem = cur % 16;
            if !next.is_empty() || d != 0 {
                next.push(std::char::from_digit(d, 16).unwrap());
            }
        }
        out.push(std::char::from_digit(rem, 16).unwrap());
        digits = next;
    }
    let s: String = out.iter().rev().collect();
    format!("{:0>64}", s)
}

fn pad_addr(addr: &str) -> String {
    format!("{:0>64}", addr.trim_start_matches("0x").to_lowercase())
}

fn abi_string_tail(s: &str) -> String {
    let bytes = s.as_bytes();
    let len = format!("{:0>64}", format!("{:x}", bytes.len()));
    let mut hex = String::new();
    for b in bytes {
        hex.push_str(&format!("{:02x}", b));
    }
    while hex.len() % 64 != 0 {
        hex.push('0');
    }
    format!("{len}{hex}")
}

fn fm_create_data(token: &str, symbol: &str, total_supply_wei: &str) -> String {
    let creator = pad_addr("0x1111111111111111111111111111111111111111");
    let tok = pad_addr(token);
    let req = pad_dec_u256("7");
    let total = pad_dec_u256(total_supply_wei);
    let s1_tail = abi_string_tail(symbol);
    let s1_bytes = s1_tail.len() / 2;
    let off2 = 8 * 32 + s1_bytes;
    let s2_tail = abi_string_tail(symbol);
    let mut data = String::new();
    data.push_str(&creator);
    data.push_str(&tok);
    data.push_str(&req);
    data.push_str(&pad_dec_u256(&format!("{}", 8 * 32)));
    data.push_str(&pad_dec_u256(&format!("{}", off2)));
    data.push_str(&total);
    data.push_str(&pad_dec_u256("0"));
    data.push_str(&pad_dec_u256("0"));
    data.push_str(&s1_tail);
    data.push_str(&s2_tail);
    format!("0x{}", data)
}

fn fm_trade_data(
    token: &str,
    trader: &str,
    price_wei: &str,
    amount_wei: &str,
    cost_wei: &str,
    offers_wei: &str,
    funds_wei: &str,
) -> String {
    let mut s = String::from("0x");
    s.push_str(&pad_addr(token));
    s.push_str(&pad_addr(trader));
    s.push_str(&pad_dec_u256(price_wei));
    s.push_str(&pad_dec_u256(amount_wei));
    s.push_str(&pad_dec_u256(cost_wei));
    s.push_str(&pad_dec_u256("0"));
    s.push_str(&pad_dec_u256(offers_wei));
    s.push_str(&pad_dec_u256(funds_wei));
    s
}

fn fm_liq_data(token: &str, offers_wei: &str, quote: &str, funds_wei: &str) -> String {
    let mut s = String::from("0x");
    s.push_str(&pad_addr(token));
    s.push_str(&pad_dec_u256(offers_wei));
    s.push_str(&pad_addr(quote));
    s.push_str(&pad_dec_u256(funds_wei));
    s
}

fn log_json(address: &str, topic0: &str, data: &str, bn: u64, li: u64, tx: &str) -> Value {
    json!({
        "address": address,
        "topics": [topic0],
        "data": data,
        "blockNumber": format!("0x{:x}", bn),
        "logIndex": format!("0x{:x}", li),
        "transactionHash": tx
    })
}

// ───────────────────────────── injected scripted RPC / DB / logger ─────────────────────────────

#[derive(Default)]
struct ScriptedRpcState {
    helper_calls: Vec<String>,
    tm2_calls: Vec<String>,
    backfill_block_calls: usize,
    backfill_logs_calls: usize,
    backfill_logs: Vec<RawLog>,
    amounts_out: Vec<String>,
    quote: String,
    max_raising: String,
}

#[derive(Clone)]
struct ScriptedRpc(Rc<RefCell<ScriptedRpcState>>);

impl ScriptedRpc {
    fn new() -> Self {
        Self(Rc::new(RefCell::new(ScriptedRpcState {
            quote: "0x0000000000000000000000000000000000000000".into(),
            max_raising: "1000000000000000000".into(),
            amounts_out: vec![
                "1000000000000000000".into(),
                "600000000000000000000".into(),
            ],
            ..Default::default()
        })))
    }
}

impl ChainRpc for ScriptedRpc {
    fn helper_get_token_info(&mut self, token: &str, _block_tag: Option<u64>) -> Result<HelperTokenInfo, String> {
        self.0.borrow_mut().helper_calls.push(token.to_string());
        let quote = self.0.borrow().quote.clone();
        Ok(HelperTokenInfo {
            version: "1".into(),
            token_manager: "0x5c952063c7fc8610ffdb798152d69f0b9550762b".into(),
            quote,
            ..Default::default()
        })
    }
    fn tm2_token_infos(&mut self, token: &str) -> Result<Tm2TokenInfo, String> {
        self.0.borrow_mut().tm2_calls.push(token.to_string());
        let quote = self.0.borrow().quote.clone();
        let max_raising = self.0.borrow().max_raising.clone();
        Ok(Tm2TokenInfo {
            base: token.into(),
            quote,
            max_raising_wei: max_raising,
        })
    }
    fn factory_get_pair(&mut self, _a: &str, _b: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn pair_reserves(&mut self, _pair: &str) -> Result<(String, String), String> {
        Err("no pair".into())
    }
    fn pair_token0(&mut self, _pair: &str) -> Result<String, String> {
        Err("no pair".into())
    }
    fn v3_factory_get_pool(&mut self, _a: &str, _b: &str, _fee: u32) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn v3_liquidity(&mut self, _pool: &str) -> Result<String, String> {
        Err("no pool".into())
    }
    fn v3_slot0_token0(&mut self, _pool: &str) -> Result<V3Slot0, String> {
        Err("no pool".into())
    }
    fn erc20_decimals(&mut self, _token: &str) -> Result<f64, String> {
        Ok(18.0)
    }
    fn router_get_amounts_out(
        &mut self,
        _amount_in: &str,
        _path: &[String],
    ) -> Result<Vec<String>, String> {
        Ok(self.0.borrow().amounts_out.clone())
    }
    fn get_block_number(&mut self) -> Result<u64, String> {
        Ok(100)
    }
    fn get_logs(
        &mut self,
        _addresses: &[String],
        _from_block: u64,
        _to_block: u64,
        _topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        Ok(Vec::new())
    }
    fn get_block_timestamp_sec(&mut self, _block: u64) -> Result<Option<f64>, String> {
        Ok(Some(1_700_000_000.0))
    }
    fn token_create_backfill_block_number(&mut self) -> Result<u64, String> {
        self.0.borrow_mut().backfill_block_calls += 1;
        Ok(100)
    }
    fn token_create_backfill_get_logs(
        &mut self,
        _addresses: &[String],
        _from_block: u64,
        _to_block: u64,
        _topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        let mut st = self.0.borrow_mut();
        st.backfill_logs_calls += 1;
        Ok(st.backfill_logs.clone())
    }
}

struct ScriptedSharedRpc(ScriptedRpc);
impl ChainRpc for ScriptedSharedRpc {
    fn helper_get_token_info(&mut self, token: &str, b: Option<u64>) -> Result<HelperTokenInfo, String> {
        self.0.helper_get_token_info(token, b)
    }
    fn tm2_token_infos(&mut self, token: &str) -> Result<Tm2TokenInfo, String> {
        self.0.tm2_token_infos(token)
    }
    fn factory_get_pair(&mut self, a: &str, b: &str) -> Result<Option<String>, String> {
        self.0.factory_get_pair(a, b)
    }
    fn pair_reserves(&mut self, p: &str) -> Result<(String, String), String> {
        self.0.pair_reserves(p)
    }
    fn pair_token0(&mut self, p: &str) -> Result<String, String> {
        self.0.pair_token0(p)
    }
    fn v3_factory_get_pool(&mut self, a: &str, b: &str, f: u32) -> Result<Option<String>, String> {
        self.0.v3_factory_get_pool(a, b, f)
    }
    fn v3_liquidity(&mut self, p: &str) -> Result<String, String> {
        self.0.v3_liquidity(p)
    }
    fn v3_slot0_token0(&mut self, p: &str) -> Result<V3Slot0, String> {
        self.0.v3_slot0_token0(p)
    }
    fn erc20_decimals(&mut self, t: &str) -> Result<f64, String> {
        self.0.erc20_decimals(t)
    }
    fn router_get_amounts_out(&mut self, a: &str, p: &[String]) -> Result<Vec<String>, String> {
        self.0.router_get_amounts_out(a, p)
    }
    fn get_block_number(&mut self) -> Result<u64, String> {
        self.0.get_block_number()
    }
    fn get_logs(&mut self, a: &[String], f: u64, t: u64, topic0: &str) -> Result<Vec<RawLog>, String> {
        self.0.get_logs(a, f, t, topic0)
    }
    fn get_block_timestamp_sec(&mut self, b: u64) -> Result<Option<f64>, String> {
        self.0.get_block_timestamp_sec(b)
    }
    fn token_create_backfill_block_number(&mut self) -> Result<u64, String> {
        self.0.token_create_backfill_block_number()
    }
    fn token_create_backfill_get_logs(
        &mut self,
        a: &[String],
        f: u64,
        t: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        self.0.token_create_backfill_get_logs(a, f, t, topic0)
    }
}

#[derive(Clone, Default)]
struct RecordingDb {
    log: Rc<RefCell<Vec<String>>>,
    fail_events_once: Rc<Cell<bool>>,
    select_events: Rc<RefCell<Vec<Value>>>,
}

impl DbClient for RecordingDb {
    fn insert(&mut self, table: &str, rows: &[Value]) -> Result<(), DbError> {
        if table == "wss_events" && self.fail_events_once.get() {
            self.fail_events_once.set(false);
            return Err(DbError::new("injected wss_events failure"));
        }
        self.log.borrow_mut().push(format!("insert:{table}:{}", rows.len()));
        Ok(())
    }
    fn upsert(
        &mut self,
        table: &str,
        rows: &[Value],
        _on_conflict: &str,
        _ignore_duplicates: bool,
    ) -> Result<(), DbError> {
        self.log.borrow_mut().push(format!("upsert:{table}:{}", rows.len()));
        Ok(())
    }
    fn select(&mut self, query: &SelectQuery) -> Result<Vec<Value>, DbError> {
        self.log.borrow_mut().push(format!("select:{}", query.table));
        if query.table == "wss_events" {
            return Ok(self.select_events.borrow().clone());
        }
        Ok(Vec::new())
    }
}

// ───────────────────────────── bridge world helper ─────────────────────────────

fn install_bridge_world(
    w: &mut World,
    ws_url: &str,
    rpc: ScriptedRpc,
    db: RecordingDb,
    with_resolver: bool,
    extra_fourmeme_cfg: Value,
) -> BridgeSharedFa {
    install_bridge_world_platform(
        w,
        Platform::Fourmeme,
        ws_url,
        rpc,
        db,
        with_resolver,
        extra_fourmeme_cfg,
    )
}

fn install_bridge_world_platform(
    w: &mut World,
    platform: Platform,
    ws_url: &str,
    rpc: ScriptedRpc,
    db: RecordingDb,
    with_resolver: bool,
    extra_cfg: Value,
) -> BridgeSharedFa {
    let engine_clock_rc: Rc<dyn richer_engine::traits::Clock> = Rc::new(w.clock.clone());
    let logger_rc: Rc<dyn richer_engine::traits::Logger> = Rc::new(w.logger.clone());
    let collector_clock: Rc<dyn CollectorClock> =
        Rc::new(CollectorClockFromEngine::new(engine_clock_rc.clone()));
    let collector_logger: Rc<dyn CollectorLogger> =
        Rc::new(CollectorLoggerFromEngine::new(logger_rc.clone()));
    let fa_cfg = richer_fa::FaConfig::from_json(&json!({
        "fourmemeWs": {"minTickBnb": 0.001},
        "maintainClassifierTracks": false,
    }));
    let fa = richer_fa::FactorAggregator::new(
        fa_cfg,
        std::sync::Arc::new(std::sync::Mutex::new(richer_fa::SharedFaState::default())),
    );
    let shared_fa = BridgeSharedFa::new(fa, collector_clock.clone(), collector_logger.clone());

    let shared_db = SharedDbClient::new(Box::new(db.clone()));
    let writer_handle = EventWriterHandle::new(
        WssEventWriter::new(Default::default()),
        shared_db.handle(),
        collector_clock.clone(),
        collector_logger.clone(),
    );
    let resolver = if with_resolver {
        let mut cfg = SenderResolveConfig::default_config();
        cfg.enabled = true;
        cfg.rpc_mode = "urls".into();
        cfg.rpc_urls = Some(Vec::new());
        cfg.router_event_map = false;
        cfg.retry_limit = 0.0;
        Some(richer_collector::sender_resolver::SenderResolver::new(
            cfg,
            CollectorEnvConfig::new(),
            collector_clock.clone(),
            collector_logger.clone(),
            None,
        ))
    } else {
        None
    };
    let mut section_cfg = match platform {
        Platform::Fourmeme => json!({
            "endpointFrom": "config",
            "endpoint": ws_url,
            "contracts": {
                "tokenManagerV2": "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
                "tokenManagerV1": "0xec4549cadce5da21df6e6422d448034b5233bfbc"
            },
            "subscribeV1": false,
            "pingIntervalMs": 100000,
            "tickBuffer": {"flushIntervalMs": 100000, "flushThreshold": 1},
            "bnbUsd": {"refreshMs": 100000},
            "minTickBnb": 0.001,
        }),
        Platform::Flap => json!({
            "endpointFrom": "config",
            "endpoint": ws_url,
            "contracts": {"portal": "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0"},
            "pingIntervalMs": 100000,
            "tickBuffer": {"flushIntervalMs": 100000, "flushThreshold": 1},
            "bnbUsd": {"refreshMs": 100000},
            "minTickBnb": 0.001,
        }),
    };
    if let (Some(dst), Some(extra)) = (section_cfg.as_object_mut(), extra_cfg.as_object()) {
        for (k, v) in extra {
            dst.insert(k.clone(), v.clone());
        }
    }
    let mut full_map = serde_json::Map::new();
    full_map.insert(platform.section_key().to_string(), section_cfg);
    let full_config = Value::Object(full_map);
    let db_factory = db.clone();
    let rpc_for_factory = rpc.clone();
    let hosted = HostedCollectorRuntime::build(
        HostedCollectorConfig {
            platforms: vec![platform],
            full_config,
            env: CollectorEnvConfig::new(),
            clock: collector_clock,
            logger: collector_logger,
            sleeper: Rc::new(NoopSleeper),
            ws_factory: Box::new(|_p| Box::new(ThreadedWsTransport::new())),
            rpc_factory: Box::new(move |_p| Box::new(ScriptedSharedRpc(rpc_for_factory.clone()))),
            db_factory: Box::new(move |_p| Some(Box::new(db_factory.clone()) as Box<dyn DbClient>)),
            latency_factory: Box::new(|_p| Box::new(NoopLatency) as Box<dyn LatencySink>),
            resolver,
            event_writer: Some(writer_handle),
        },
        &shared_fa,
    )
    .expect("hosted collector runtime build");

    w.engine.ports.fa = shared_fa.engine_fa();
    w.engine.collectors_rc = Rc::new(RefCell::new(hosted.collectors()));
    w.engine.ports.event_writer = hosted.event_writer_port();
    w.engine.ports.sender_resolver = hosted.sender_resolver_port();
    shared_fa
}

fn fm_ws_script(
    token: &str,
    symbol: &str,
    create_block_time_ms: f64,
    trade_block_time_ms: f64,
    trader: &str,
) -> (Vec<Value>, Vec<Value>) {
    let head = json!({
        "jsonrpc":"2.0","method":"eth_subscription",
        "params":{"subscription":"0xhead","result":{"number":"0x10","timestamp":"0x6553f100"}}
    });
    // Token created at block 16 (1700000000s); trade at block 17 (1700000060s,
    // +60s) so tokenAgeSec ≈ 60 ≥ both the FA preFilter lower bound (3s) and
    // the buy leg condition.
    let head2 = json!({
        "jsonrpc":"2.0","method":"eth_subscription",
        "params":{"subscription":"0xhead","result":{"number":"0x11","timestamp":"0x6553f13c"}}
    });
    let create = json!({
        "jsonrpc":"2.0","method":"eth_subscription",
        "params":{"subscription":"0xlog","result": log_json(
            "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
            FM_TOKEN_CREATE_TOPIC0,
            &fm_create_data(token, symbol, "1000000000000000000000000000"),
            16,
            0,
            "0xcreate"
        )}
    });
    let trade = json!({
        "jsonrpc":"2.0","method":"eth_subscription",
        "params":{"subscription":"0xlog","result": log_json(
            "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
            FM_TOKEN_PURCHASE_TOPIC0,
            &fm_trade_data(
                token,
                trader,
                "1000000000000000", // 0.001 BNB
                "1000000000000000000", // 1 token
                "1000000000000000",
                "0",
                "0"
            ),
            17,
            1,
            "0xbuy"
        )}
    });
    let _ = (create_block_time_ms, trade_block_time_ms);
    (vec![head, create, head2], vec![trade])
}

#[test]
fn bridge_collector_loopback_e2e_buy_and_graduation_sell() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    let token = "0x00000000000000000000000000000000000000e1";
    let token_for_server = token.to_string();
    let (tx, rx) = mpsc::channel::<Value>();
    let server = thread::spawn(move || {
        let (mut stream, path, mut reader) = ws_accept(&listener).unwrap();
        assert!(path.contains("/ws/"), "path should be ws endpoint: {path}");
        let mut ids = Vec::new();
        for _ in 0..2 {
            let ev = read_ws_client_frame(&mut stream, &mut reader).unwrap();
            match ev {
                IncomingEvent::Text(s) => {
                    let j: Value = serde_json::from_str(&s).unwrap();
                    let sub = if j["params"][0] == "newHeads" { "0xhead" } else { "0xlog" };
                    ids.push((j["id"].clone(), sub));
                }
                other => panic!("expected text frame, got {other:?}"),
            }
        }
        for (id, sub) in ids {
            send_ws_json(
                &mut stream,
                &json!({"jsonrpc":"2.0","id":id,"result":sub}),
            );
        }
        let (initial, trade) = fm_ws_script(
            &token_for_server,
            "BRD",
            0.0,
            0.0,
            "0x00000000000000000000000000000000000000d1",
        );
        for frame in initial.into_iter().chain(trade.into_iter()) {
            send_ws_json(&mut stream, &frame);
        }
        // Wait for the test to ask for extra frames (graduation) while keeping
        // the socket alive; also respond to pings. Ignore EOF.
        loop {
            match rx.recv_timeout(Duration::from_secs(5)) {
                Ok(v) => send_ws_json(&mut stream, &v),
                Err(_) => break,
            }
        }
        let _ = stream.flush();
    });

    let ws_url = format!("ws://127.0.0.1:{}/ws/TESTKEY_E2E", addr.port());
    let mut w = World::new(WorldOpts::default());
    let rpc = ScriptedRpc::new();
    let db = RecordingDb::default();
    let shared_fa = install_bridge_world(&mut w, &ws_url, rpc.clone(), db.clone(), false, json!({}));
    let pack = unified_pack(
        json!([{
            "priority": 1,
            "cards": 4,
            "condition": "tokenAgeSec >= 3",
            "signalGate": {"maxTriggers": 2, "cheatRecheck": false, "bpPassLevels": ["good","neutral"], "fpRetry": 1, "triggerCooldownSec": 0.5}
        }]),
        json!([{"condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true}]),
    );
    w.init(
        pack,
        json!({
            "tradeAmount": 0.1,
            "positionManagement": {"perCardBNB": 0.025},
            "fourmemeWs": {"buySignalCooldownMs": 3000, "buySignalMaxPerToken": 2}
        }),
    )
    .unwrap();
    // Age the create timestamp before the tick arrives (server frame timestamps
    // are decoded from block_time_sec default 1_700_000_000; World clock is
    // 1_700_000_000_000 so tokenAgeSec ≈ 0. To ensure the age gate passes we
    // advance the engine clock well past the create timestamp before pumping.)
    w.clock.advance(60_000.0);
    w.scheduler.advance_clock(w.clock.now());
    w.engine.start().unwrap();

    let mut bought = false;
    let _ok = wait_until(5000, || {
        w.engine.pump_host_cycle();
        let before = w.signals.0.borrow().rows.len();
        // Fire any due engine timers (debounced buy) as the clock advances.
        w.scheduler.advance_clock(w.clock.now() + 500.0);
        w.clock.advance(500.0);
        while let Some(fired) = w.scheduler.fire_next() {
            w.engine.on_engine_timer(&fired);
            w.engine.pump_host_cycle();
            if w.signals.0.borrow().rows.len() > before {
                break;
            }
        }
        bought = w
            .engine
            .get_token(token)
            .map(|t| t.status == "bought")
            .unwrap_or(false);
        bought
    });
    assert!(
        bought,
        "bridge loopback E2E did not buy: token={:?} saved_tokens={} signals={} log={}",
        w.engine.get_token(token).map(|t| t.status.clone()),
        w.tokens.0.borrow().saved.len(),
        w.signals.0.borrow().rows.len(),
        w.logger.messages().join("\n")
    );
    assert!(
        w.tokens.0.borrow().saved.iter().any(|r| r["token_address"] == token),
        "token_create callback should persist experiment_tokens"
    );
    let log = db.log.borrow().clone();
    assert!(log.iter().any(|l| l.starts_with("insert:wss_events:")), "event writer rows missing: {log:?}");
    assert!(log.iter().any(|l| l.starts_with("upsert:wss_price_ticks:")), "ticks not flushed: {log:?}");
    let stats = shared_fa.stats_json();
    assert!(stats["ticksProcessed"].as_i64().unwrap_or(0) >= 1, "FA did not process tick: {stats}");
    assert_eq!(w.engine.metrics.factors_updated_count > 0, true);

    // Graduation event through the same loopback WS -> engine hook -> virtual
    // graduation sell.
    let grad = json!({
        "jsonrpc":"2.0","method":"eth_subscription",
        "params":{"subscription":"0xlog","result": log_json(
            "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
            FM_LIQUIDITY_ADDED_TOPIC0,
            &fm_liq_data(token, "0", "0x0000000000000000000000000000000000000000", "1000000000000000000"),
            17,
            2,
            "0xgrad"
        )}
    });
    tx.send(grad).unwrap();
    let sold = wait_until(5000, || {
        w.engine.pump_host_cycle();
        w.engine
            .get_token(token)
            .map(|t| t.status == "sold")
            .unwrap_or(false)
    });
    assert!(
        sold,
        "graduation sell did not run: {:?} log={} trades={}",
        w.engine.get_token(token).map(|t| t.status.clone()),
        w.logger.messages().join("\n"),
        w.trades.0.borrow().inserted.len()
    );
    assert!(db.log.borrow().iter().any(|l| l.starts_with("insert:wss_events:")));
    // Bridge wrapper surfaces BnbUsd/startTime/stats and force_reconnect.
    {
        let collectors = w.engine.collectors_rc.borrow();
        assert_eq!(collectors.len(), 1);
        assert_eq!(collectors[0].platform_label(), "fourmeme");
        assert!(collectors[0].get_start_time().is_some());
        assert!(collectors[0].get_stats().is_some());
        assert!(collectors[0].get_bnb_usd() > 0.0, "collector bnbUsd should be populated");
        assert!(collectors[0].get_last_message_at().is_some());
    }
    {
        let mut collectors = w.engine.collectors_rc.borrow_mut();
        collectors[0].force_reconnect().unwrap();
    }
    assert!(
        w.logger.contains("强制重连（断流守护触发）"),
        "bridge force_reconnect did not reach collector: {}",
        w.logger.messages().join("\n")
    );
    w.engine.stop();
    drop(tx);
    let _ = server.join();
}

#[test]
fn bridge_resolver_two_phase_wallet_and_wss_bridge_loopback() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    let token = "0x00000000000000000000000000000000000000e2";
    let token_for_server = token.to_string();
    let sender = "0x00000000000000000000000000000000000000f2";
    let sender_for_server = sender.to_string();
    let server = thread::spawn(move || {
        let (mut stream, _path, mut reader) = ws_accept(&listener).unwrap();
        for _ in 0..2 {
            let ev = read_ws_client_frame(&mut stream, &mut reader).unwrap();
            if let IncomingEvent::Text(s) = ev {
                let j: Value = serde_json::from_str(&s).unwrap();
                let sub = if j["params"][0] == "newHeads" { "0xhead" } else { "0xlog" };
                send_ws_json(&mut stream, &json!({"jsonrpc":"2.0","id":j["id"],"result":sub}));
            }
        }
        send_ws_json(&mut stream, &json!({
            "jsonrpc":"2.0","method":"eth_subscription",
            "params":{"subscription":"0xhead","result":{"number":"0x10","timestamp":"0x6553f100"}}
        }));
        send_ws_json(&mut stream, &json!({
            "jsonrpc":"2.0","method":"eth_subscription",
            "params":{"subscription":"0xlog","result": log_json(
                "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
                FM_TOKEN_CREATE_TOPIC0,
                &fm_create_data(&token_for_server, "R2P", "1000000000000000000000000000"),
                16, 0, "0xr2create"
            )}
        }));
        send_ws_json(&mut stream, &json!({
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
                    "0","0"
                ),
                16, 1, "0xr2buy"
            )}
        }));
        // Same-connection WSS RPC bridge: answer eth_getTransactionByHash.
        for _ in 0..8 {
            let ev = match read_ws_client_frame(&mut stream, &mut reader) {
                Ok(v) => v,
                Err(_) => return,
            };
            if let IncomingEvent::Text(s) = ev {
                let j: Value = serde_json::from_str(&s).unwrap();
                if j["method"] == "eth_getTransactionByHash" {
                    send_ws_json(&mut stream, &json!({
                        "jsonrpc":"2.0","id":j["id"],
                        "result":{"hash":"0xr2buy","from":sender_for_server}
                    }));
                    break;
                }
            }
        }
        thread::sleep(Duration::from_millis(300));
    });

    let ws_url = format!("ws://127.0.0.1:{}/ws/TESTKEY_R2P", addr.port());
    let mut w = World::new(WorldOpts::default());
    let rpc = ScriptedRpc::new();
    let db = RecordingDb::default();
    let shared_fa = install_bridge_world(&mut w, &ws_url, rpc.clone(), db.clone(), true, json!({}));
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([{"condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true}]),
    );
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    w.clock.advance(60_000.0);
    w.scheduler.advance_clock(w.clock.now());
    w.engine.start().unwrap();

    let ok = wait_until(6000, || {
        w.engine.pump_host_cycle();
        let stats = shared_fa.stats_json();
        stats["walletDeferredApplied"].as_i64().unwrap_or(0) >= 1
    });
    assert!(
        ok,
        "two-phase wallet applied missing: stats={} log={}",
        shared_fa.stats_json(),
        w.logger.messages().join("\n")
    );
    let stats = shared_fa.stats_json();
    assert!(stats["ticksProcessed"].as_i64().unwrap_or(0) >= 1, "{stats}");
    assert_eq!(stats["walletDeferredApplied"].as_i64(), Some(1));
    // Resolver resolved sender via WSS bridge; holder/wallet state populated.
    let sender_seen = shared_fa.with_inner(|fa| {
        fa.get_token_state(token)
            .map(|s| {
                s._wallet_net_tokens
                    .keys()
                    .any(|k| k.eq_ignore_ascii_case(sender))
            })
            .unwrap_or(false)
    });
    assert!(
        sender_seen,
        "resolved sender should appear in FA wallet aggregation; state={:?}",
        shared_fa.with_inner(|fa| fa
            .get_token_state(token)
            .map(|s| (s.tick_count, s._wallet_net_tokens.len())))
    );
    w.engine.stop();
    let _ = server.join();
}

#[test]
fn bridge_backfill_token_create_only_enqueues_wss_events() {
    let token = "0x00000000000000000000000000000000000000e3";
    let server_token = token.to_string();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        let (mut stream, _path, mut reader) = ws_accept(&listener).unwrap();
        for _ in 0..2 {
            let ev = read_ws_client_frame(&mut stream, &mut reader).unwrap();
            if let IncomingEvent::Text(s) = ev {
                let j: Value = serde_json::from_str(&s).unwrap();
                let sub = if j["params"][0] == "newHeads" { "0xhead" } else { "0xlog" };
                send_ws_json(&mut stream, &json!({"jsonrpc":"2.0","id":j["id"],"result":sub}));
            }
        }
        thread::sleep(Duration::from_millis(200));
        let _ = server_token;
    });
    let ws_url = format!("ws://127.0.0.1:{}/ws/TESTKEY_BF", addr.port());
    let mut w = World::new(WorldOpts::default());
    let rpc = ScriptedRpc::new();
    // Watermark row returned by DB select -> backfill triggers.
    let db = RecordingDb {
        log: Rc::new(RefCell::new(Vec::new())),
        fail_events_once: Rc::new(Cell::new(false)),
        select_events: Rc::new(RefCell::new(vec![json!({
            "kind": "token_create",
            "platform": "fourmeme",
            "token_address": "0xwatermark",
            "payload": {"blockNumber": 50, "txHash": "0xwm"}
        })])),
    };
    // Backfill RPC returns one missed TokenCreate log.
    rpc.0.borrow_mut().backfill_logs = vec![RawLog {
        address: "0x5c952063c7fc8610ffdb798152d69f0b9550762b".into(),
        topics: vec![FM_TOKEN_CREATE_TOPIC0.to_string()],
        data: fm_create_data(token, "BFK", "1000000000000000000000000000"),
        block_number: Some("0x40".into()),
        log_index: Some("0x0".into()),
        transaction_hash: "0xbackfill".into(),
    }];
    let shared_fa = install_bridge_world(&mut w, &ws_url, rpc.clone(), db.clone(), false, json!({}));
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([{"condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true}]),
    );
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    w.engine.start().unwrap();
    let ok = wait_until(5000, || {
        w.engine.pump_host_cycle();
        rpc.0.borrow().backfill_logs_calls >= 1
            && db.log.borrow().iter().any(|l| l.starts_with("insert:wss_events:"))
    });
    assert!(
        ok,
        "backfill did not run: rpc_calls={} db={:?} log={}",
        rpc.0.borrow().backfill_logs_calls,
        db.log.borrow(),
        w.logger.messages().join("\n")
    );
    // Pump a little more so any queued callback ops drain.
    for _ in 0..20 {
        w.engine.pump_host_cycle();
        thread::sleep(Duration::from_millis(10));
    }
    assert!(rpc.0.borrow().backfill_block_calls >= 1, "backfill watermark RPC not called");
    assert!(
        w.engine.get_token(token).is_none(),
        "backfill must not register token into TokenPool"
    );
    assert!(
        w.tokens.0.borrow().saved.is_empty(),
        "backfill must not save experiment_tokens"
    );
    let fa_stats = shared_fa.stats_json();
    assert_eq!(fa_stats["tokens"].as_i64().unwrap_or(0), 0, "backfill must not seed FA: {fa_stats}");
    assert!(db.log.borrow().iter().any(|l| l.starts_with("insert:wss_events:")));
    w.engine.stop();
    let _ = server.join();
}

#[test]
fn bridge_engine_stop_drives_writer_resolver_collectors_order_and_idempotent() {
    // Writer has a queued event (first insert fails), resolver leaves a trade
    // pending (concurrency=0). Engine stop must flush writer -> resolver ->
    // collectors (which flushes the tick buffer).
    let token = "0x00000000000000000000000000000000000000e4";
    let token_for_server = token.to_string();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        let (mut stream, _path, mut reader) = ws_accept(&listener).unwrap();
        for _ in 0..2 {
            let ev = read_ws_client_frame(&mut stream, &mut reader).unwrap();
            if let IncomingEvent::Text(s) = ev {
                let j: Value = serde_json::from_str(&s).unwrap();
                let sub = if j["params"][0] == "newHeads" { "0xhead" } else { "0xlog" };
                send_ws_json(&mut stream, &json!({"jsonrpc":"2.0","id":j["id"],"result":sub}));
            }
        }
        send_ws_json(&mut stream, &json!({
            "jsonrpc":"2.0","method":"eth_subscription",
            "params":{"subscription":"0xhead","result":{"number":"0x10","timestamp":"0x6553f100"}}
        }));
        // Token create callback is enqueued by engine pump; force event writer
        // first insert to fail so the row waits in retry queue until stop.
        send_ws_json(&mut stream, &json!({
            "jsonrpc":"2.0","method":"eth_subscription",
            "params":{"subscription":"0xlog","result": log_json(
                "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
                FM_TOKEN_CREATE_TOPIC0,
                &fm_create_data(&token_for_server, "STP", "1000000000000000000000000000"),
                16, 0, "0xstpcreate"
            )}
        }));
        // Contract trade: resolver concurrency 0 leaves it pending until stop.
        send_ws_json(&mut stream, &json!({
            "jsonrpc":"2.0","method":"eth_subscription",
            "params":{"subscription":"0xlog","result": log_json(
                "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
                FM_TOKEN_PURCHASE_TOPIC0,
                &fm_trade_data(
                    &token_for_server,
                    "0x00000000000000000000000000000000000000c4",
                    "1000000000000000",
                    "1000000000000000000",
                    "1000000000000000",
                    "0","0"
                ),
                16, 1, "0xstpbuy"
            )}
        }));
        thread::sleep(Duration::from_millis(300));
    });
    let ws_url = format!("ws://127.0.0.1:{}/ws/TESTKEY_STOP", addr.port());
    let mut w = World::new(WorldOpts::default());
    let rpc = ScriptedRpc::new();
    let db = RecordingDb::default();
    // Custom install with resolver concurrency=0 and fail_events_once.
    let engine_clock_rc: Rc<dyn richer_engine::traits::Clock> = Rc::new(w.clock.clone());
    let logger_rc: Rc<dyn richer_engine::traits::Logger> = Rc::new(w.logger.clone());
    let collector_clock: Rc<dyn CollectorClock> =
        Rc::new(CollectorClockFromEngine::new(engine_clock_rc.clone()));
    let collector_logger: Rc<dyn CollectorLogger> =
        Rc::new(CollectorLoggerFromEngine::new(logger_rc.clone()));
    let fa_cfg = richer_fa::FaConfig::from_json(&json!({"fourmemeWs": {"minTickBnb": 0.001}}));
    let fa = richer_fa::FactorAggregator::new(
        fa_cfg,
        std::sync::Arc::new(std::sync::Mutex::new(richer_fa::SharedFaState::default())),
    );
    let shared_fa = BridgeSharedFa::new(fa, collector_clock.clone(), collector_logger.clone());
    let shared_db = SharedDbClient::new(Box::new(db.clone()));
    let writer_handle = EventWriterHandle::new(
        WssEventWriter::new(Default::default()),
        shared_db.handle(),
        collector_clock.clone(),
        collector_logger.clone(),
    );
    let mut rcfg = SenderResolveConfig::default_config();
    rcfg.enabled = true;
    rcfg.rpc_urls = Some(Vec::new());
    rcfg.concurrency = 0.0;
    rcfg.retry_limit = 0.0;
    rcfg.router_event_map = false;
    let resolver = richer_collector::sender_resolver::SenderResolver::new(
        rcfg,
        CollectorEnvConfig::new(),
        collector_clock.clone(),
        collector_logger.clone(),
        None,
    );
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
            "tickBuffer": {"flushIntervalMs": 100000, "flushThreshold": 1000},
            "bnbUsd": {"refreshMs": 100000},
            "minTickBnb": 0.001,
        }
    });
    let db_factory = db.clone();
    let rpc_for_factory = rpc.clone();
    let hosted = HostedCollectorRuntime::build(
        HostedCollectorConfig {
            platforms: vec![Platform::Fourmeme],
            full_config,
            env: CollectorEnvConfig::new(),
            clock: collector_clock,
            logger: collector_logger,
            sleeper: Rc::new(NoopSleeper),
            ws_factory: Box::new(|_p| Box::new(ThreadedWsTransport::new())),
            rpc_factory: Box::new(move |_p| Box::new(ScriptedSharedRpc(rpc_for_factory.clone()))),
            db_factory: Box::new(move |_p| Some(Box::new(db_factory.clone()) as Box<dyn DbClient>)),
            latency_factory: Box::new(|_p| Box::new(NoopLatency) as Box<dyn LatencySink>),
            resolver: Some(resolver),
            event_writer: Some(writer_handle),
        },
        &shared_fa,
    )
    .unwrap();
    w.engine.ports.fa = shared_fa.engine_fa();
    w.engine.collectors_rc = Rc::new(RefCell::new(hosted.collectors()));
    w.engine.ports.event_writer = hosted.event_writer_port();
    w.engine.ports.sender_resolver = hosted.sender_resolver_port();
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([{"condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true}]),
    );
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    w.engine.start().unwrap();
    // Wait until create processed and tick pending in resolver.
    let ok = wait_until(5000, || {
        w.engine.pump_host_cycle();
        w.tokens.0.borrow().saved.len() >= 1
    });
    assert!(ok, "create not processed: log={}", w.logger.messages().join("\n"));
    // Arm the writer failure right before the callback write? Callback already
    // wrote (or queued). Force writer to fail on next event by enqueueing a
    // second event? Simpler: failure flag was set below; instead assert stop
    // order via log: tick row pending in resolver must flush after writer stop.
    // Set failure flag now and inject a second create through engine hook to
    // queue it in event writer retry queue.
    // Pump a few more cycles so the trade frame reaches the resolver queue and
    // stays pending (concurrency=0).
    for _ in 0..10 {
        w.engine.pump_host_cycle();
        thread::sleep(Duration::from_millis(10));
    }
    db.log.borrow_mut().clear();
    db.fail_events_once.set(true);
    w.engine
        .ports
        .event_writer
        .as_ref()
        .unwrap()
        .enqueue(
            "token_create",
            "fourmeme",
            &json!({"token": "0x00000000000000000000000000000000000000e5", "symbol": "Q", "name": "Q"}),
        );
    // stop twice -> idempotent; writer retry queue flushes first, then
    // resolver drains pending trade into collector tick buffer and flushes.
    w.engine.stop();
    w.engine.stop();
    let log = db.log.borrow().clone();
    let idx_writer = log.iter().position(|l| l.starts_with("insert:wss_events:"));
    let idx_ticks = log.iter().position(|l| l.starts_with("upsert:wss_price_ticks:"));
    assert!(idx_writer.is_some() && idx_ticks.is_some(), "missing stop writes: {log:?}");
    assert!(
        idx_writer < idx_ticks,
        "stop order must flush writer before resolver/collector ticks: {log:?}"
    );
    assert!(
        w.logger.messages().iter().all(|m| !m.contains("collector(四")),
        "collector stop failures: {:?}",
        w.logger.messages()
    );
    drop(server);
}


fn fl_create_data(token: &str, symbol: &str, event_ts: &str, nonce: &str) -> String {
    let creator = pad_addr("0x2222222222222222222222222222222222222222");
    let tok = pad_addr(token);
    let mut data = String::new();
    data.push_str(&pad_dec_u256(event_ts));
    data.push_str(&creator);
    data.push_str(&pad_dec_u256(nonce));
    data.push_str(&tok);
    let t1 = abi_string_tail(symbol);
    let off_b = 7 * 32 + t1.len() / 2;
    let t2 = abi_string_tail(symbol);
    let off_c = off_b + t1.len() / 2;
    let t3 = abi_string_tail("ipfs://meta");
    data.push_str(&pad_dec_u256(&format!("{}", 7 * 32)));
    data.push_str(&pad_dec_u256(&format!("{}", off_b)));
    data.push_str(&pad_dec_u256(&format!("{}", off_c)));
    data.push_str(&t1);
    data.push_str(&t2);
    data.push_str(&t3);
    format!("0x{}", data)
}

fn fl_trade_data(
    token: &str,
    trader: &str,
    amount_wei: &str,
    eth_wei: &str,
    post_price_wei: &str,
    ts: &str,
) -> String {
    let mut s = String::from("0x");
    s.push_str(&pad_dec_u256(ts));
    s.push_str(&pad_addr(token));
    s.push_str(&pad_addr(trader));
    s.push_str(&pad_dec_u256(amount_wei));
    s.push_str(&pad_dec_u256(eth_wei));
    s.push_str(&pad_dec_u256("0"));
    s.push_str(&pad_dec_u256(post_price_wei));
    s
}

fn fl_quote_set_data(token: &str, quote: &str) -> String {
    format!("0x{}{}", pad_addr(token), pad_addr(quote))
}

#[test]
fn bridge_flap_collector_loopback_e2e_buy_and_sell_leg() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    let token = "0x00000000000000000000000000000000000000f1";
    let token_for_server = token.to_string();
    let portal = "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0";
    let (tx, rx) = mpsc::channel::<Value>();
    let server = thread::spawn(move || {
        let (mut stream, _path, mut reader) = ws_accept(&listener).unwrap();
        // subscription 1: newHeads
        let ev1 = read_ws_client_frame(&mut stream, &mut reader).unwrap();
        let j1: Value = match ev1 {
            IncomingEvent::Text(s) => serde_json::from_str(&s).unwrap(),
            other => panic!("expected text frame, got {other:?}"),
        };
        assert_eq!(j1["params"][0], "newHeads");
        send_ws_json(&mut stream, &json!({"jsonrpc":"2.0","id":j1["id"],"result":"0xhead"}));
        // subscription 2: logs (Portal + FL topic whitelist)
        let ev2 = read_ws_client_frame(&mut stream, &mut reader).unwrap();
        let j2: Value = match ev2 {
            IncomingEvent::Text(s) => serde_json::from_str(&s).unwrap(),
            other => panic!("expected text frame, got {other:?}"),
        };
        assert_eq!(j2["params"][0], "logs");
        let addrs = j2["params"][1]["address"].as_array().unwrap();
        assert!(addrs.iter().any(|a| a.as_str() == Some(portal)));
        let topics = j2["params"][1]["topics"][0].as_array().unwrap();
        assert!(topics.iter().any(|t| t.as_str() == Some(FL_TOKEN_CREATED_TOPIC0)));
        assert!(topics.iter().any(|t| t.as_str() == Some(FL_TOKEN_BOUGHT_TOPIC0)));
        send_ws_json(&mut stream, &json!({"jsonrpc":"2.0","id":j2["id"],"result":"0xlog"}));

        send_ws_json(&mut stream, &json!({
            "jsonrpc":"2.0","method":"eth_subscription",
            "params":{"subscription":"0xhead","result":{"number":"0x20","timestamp":"0x6553f100"}}
        }));
        let create_log = log_json(
            portal,
            FL_TOKEN_CREATED_TOPIC0,
            &fl_create_data(&token_for_server, "FLB", "1700000000", "9"),
            32,
            0,
            "0xflcreate",
        );
        send_ws_json(&mut stream, &json!({
            "jsonrpc":"2.0","method":"eth_subscription",
            "params":{"subscription":"0xlog","result":create_log}
        }));
        // TokenQuoteSet (BNB = zero address) -> bridge QuoteSet op.
        let qs_log = log_json(
            portal,
            FL_TOKEN_QUOTE_SET_TOPIC0,
            &fl_quote_set_data(&token_for_server, "0x0000000000000000000000000000000000000000"),
            32,
            1,
            "0xflqs",
        );
        send_ws_json(&mut stream, &json!({
            "jsonrpc":"2.0","method":"eth_subscription",
            "params":{"subscription":"0xlog","result":qs_log}
        }));
        // Next block +60s so tokenAgeSec >= 3 passes preFilter/buy leg.
        send_ws_json(&mut stream, &json!({
            "jsonrpc":"2.0","method":"eth_subscription",
            "params":{"subscription":"0xhead","result":{"number":"0x21","timestamp":"0x6553f13c"}}
        }));
        let buy_log = log_json(
            portal,
            FL_TOKEN_BOUGHT_TOPIC0,
            &fl_trade_data(
                &token_for_server,
                "0x00000000000000000000000000000000000000b2",
                "1000000000000000000",
                "1000000000000000",
                "1000000000000000",
                "1700000060",
            ),
            33,
            0,
            "0xflbuy",
        );
        send_ws_json(&mut stream, &json!({
            "jsonrpc":"2.0","method":"eth_subscription",
            "params":{"subscription":"0xlog","result":buy_log}
        }));
        // Test-driven second block with higher price (+50%) to trigger the
        // sell leg after the buy has been evaluated.
        loop {
            match rx.recv_timeout(Duration::from_secs(5)) {
                Ok(v) => send_ws_json(&mut stream, &v),
                Err(_) => break,
            }
        }
        let _ = stream.flush();
    });

    let ws_url = format!("ws://127.0.0.1:{}/ws/TESTKEY_FLAP", addr.port());
    let mut w = World::new(WorldOpts::default());
    let rpc = ScriptedRpc::new();
    let db = RecordingDb::default();
    let shared_fa =
        install_bridge_world_platform(&mut w, Platform::Flap, &ws_url, rpc.clone(), db.clone(), false, json!({}));
    let pack = unified_pack(
        json!([{
            "priority": 1,
            "cards": 4,
            "condition": "tokenAgeSec >= 3",
            "signalGate": {"maxTriggers": 2, "cheatRecheck": false, "bpPassLevels": ["good","neutral"], "fpRetry": 1, "triggerCooldownSec": 0.5}
        }]),
        json!([{"condition": "profitPercent >= 20", "cards": "all", "bypassDebounce": true}]),
    );
    w.init(
        pack,
        json!({
            "platform": "flap",
            "tradeAmount": 0.1,
            "positionManagement": {"perCardBNB": 0.025},
            "fourmemeWs": {"buySignalCooldownMs": 3000, "buySignalMaxPerToken": 2}
        }),
    )
    .unwrap();
    w.clock.advance(60_000.0);
    w.scheduler.advance_clock(w.clock.now());
    w.engine.start().unwrap();

    let bought = wait_until(6000, || {
        w.engine.pump_host_cycle();
        // Drive debounced buy timers as time advances in small steps.
        w.scheduler.advance_clock(w.clock.now() + 500.0);
        w.clock.advance(500.0);
        while let Some(fired) = w.scheduler.fire_next() {
            w.engine.on_engine_timer(&fired);
            w.engine.pump_host_cycle();
        }
        w.engine
            .get_token(token)
            .map(|t| t.status == "bought")
            .unwrap_or(false)
    });
    assert!(
        bought,
        "flap bridge never bought: status={:?} log={} signals={}",
        w.engine.get_token(token).map(|t| t.status.clone()),
        w.logger.messages().join("\n"),
        w.signals.0.borrow().rows.len()
    );
    // Now send the second block: price 0.0015 BNB (+50%) -> sell leg
    // `profitPercent >= 20` must trigger.
    tx.send(json!({
        "jsonrpc":"2.0","method":"eth_subscription",
        "params":{"subscription":"0xhead","result":{"number":"0x22","timestamp":"0x6553f1a0"}}
    }))
    .unwrap();
    let buy2_log = log_json(
        portal,
        FL_TOKEN_BOUGHT_TOPIC0,
        &fl_trade_data(
            token,
            "0x00000000000000000000000000000000000000b3",
            "1000000000000000000",
            "1000000000000000",
            "1500000000000000",
            "1700000160",
        ),
        34,
        0,
        "0xflbuy2",
    );
    tx.send(json!({
        "jsonrpc":"2.0","method":"eth_subscription",
        "params":{"subscription":"0xlog","result":buy2_log}
    }))
    .unwrap();
    let sold = wait_until(6000, || {
        w.engine.pump_host_cycle();
        w.scheduler.advance_clock(w.clock.now() + 500.0);
        w.clock.advance(500.0);
        while let Some(fired) = w.scheduler.fire_next() {
            w.engine.on_engine_timer(&fired);
            w.engine.pump_host_cycle();
        }
        w.engine
            .get_token(token)
            .map(|t| t.status == "sold")
            .unwrap_or(false)
    });
    assert!(
        sold,
        "flap sell leg did not execute: status={:?} trades={} log={}",
        w.engine.get_token(token).map(|t| t.status.clone()),
        w.trades.0.borrow().inserted.len(),
        w.logger.messages().join("\n")
    );
    assert!(
        w.trades.0.borrow().inserted.iter().any(|r| r["trade_direction"] == "sell"),
        "expected a sell trade row"
    );
    // token_create + token_quote_set + ticks all reached wss_events/ticks via bridge.
    let log = db.log.borrow().clone();
    assert!(log.iter().any(|l| l.starts_with("insert:wss_events:")), "{log:?}");
    assert!(log.iter().any(|l| l.starts_with("upsert:wss_price_ticks:")), "{log:?}");
    assert!(
        w.tokens
            .0
            .borrow()
            .saved
            .iter()
            .any(|r| r["token_address"] == token && r["platform"] == "flap"),
        "flap token_create callback should persist platform=flap"
    );
    let stats = shared_fa.stats_json();
    assert!(stats["ticksProcessed"].as_i64().unwrap_or(0) >= 2, "{stats}");
    w.engine.stop();
    drop(tx);
    let _ = server.join();
}
