//! M5 B1: async streaming QuoteSet persistence-map loader tests (zero DB /
//! zero network except loopback fake PostgREST for production adapter query
//! shape checks).

mod support;

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;
use std::sync::mpsc::{sync_channel, SyncSender};

use richer_collector::collector::*;
use richer_collector::config::*;
use richer_collector::quote_map::*;
use richer_collector::sinks::*;
use richer_collector::topic0::*;
use serde_json::{json, Value};
use support::*;

struct Env {
    c: Collector,
    clock: SharedClock,
    logger: Rc<RecordingLogger>,
    rpc: Rc<RefCell<MockRpc>>,
    db: Rc<RefCell<MockDb>>,
    callbacks: Rc<RefCell<RecordingCallbacks>>,
}

fn env_config() -> EnvConfig {
    EnvConfig::from_pairs(&[("ANKR_WS_URL", "wss://rpc.ankr.com/bsc/ws/testkey12345678901234567890")])
}

fn make_env(platform: Platform, section: Value) -> Env {
    let mut full = serde_json::Map::new();
    full.insert(platform.section_key().to_string(), section);
    let full = Value::Object(full);
    let clock = SharedClock::new(1_700_000_000_000.0);
    let clock_rc: Rc<dyn Clock> = Rc::new(clock.clone());
    let logger = Rc::new(RecordingLogger::new());
    let logger_rc: Rc<dyn Logger> = logger.clone();
    let (ws, _rec) = MockWs::new();
    let rpc = Rc::new(RefCell::new(MockRpc::new()));
    let db = Rc::new(RefCell::new(MockDb::new()));
    let factor = Rc::new(RefCell::new(RecordingFactor::new()));
    let pool = Rc::new(RefCell::new(RecordingPool {
        add_result: true,
        ..Default::default()
    }));
    let callbacks = Rc::new(RefCell::new(RecordingCallbacks {
        enable_token_create: true,
        ..Default::default()
    }));
    let deps = CollectorDeps {
        clock: clock_rc,
        logger: logger_rc,
        ws: Box::new(ws),
        rpc: Box::new(SharedRpc(rpc.clone())),
        db: Some(Box::new(SharedDb(db.clone()))),
        factor: Some(Box::new(SharedFactor(factor.clone()))),
        token_pool: Some(Box::new(SharedPool(pool.clone()))),
        callbacks: Box::new(SharedCallbacks(callbacks.clone())),
        hooks: Box::new(RecordingHooks::default()),
        latency: Box::new(SharedLatency(Rc::new(RefCell::new(Vec::new())))),
        sleeper: Rc::new(ClockAdvancingSleeper::new(clock.clone())),
    };
    let c = Collector::new(platform, &full, &env_config(), deps).expect("collector cfg");
    Env {
        c,
        clock,
        logger,
        rpc,
        db,
        callbacks,
    }
}

fn base_section() -> Value {
    let mut sec = CollectorConfig::default_json_section(Platform::Flap);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    sec["tokenCreateBackfill"] = json!(false);
    sec
}

fn ack(c: &mut Collector, id: u64, sub: &str) {
    let raw = json!({"jsonrpc": "2.0", "id": id, "result": sub}).to_string();
    c.on_ws_frame(&raw, None).unwrap();
}

fn open_and_ack(c: &mut Collector) {
    c.start().expect("start");
    c.on_ws_open(None);
    ack(c, 1, "0xhead");
    ack(c, 2, "0xlog");
}

fn send_head(c: &mut Collector, bn: u64, ts: u64) {
    let raw = json!({
        "jsonrpc": "2.0",
        "method": "eth_subscription",
        "params": {"subscription": "0xhead", "result": {"number": format!("0x{:x}", bn), "timestamp": format!("0x{:x}", ts)}}
    })
    .to_string();
    c.on_ws_frame(&raw, None).unwrap();
}

fn send_log(c: &mut Collector, log: Value) {
    let raw = json!({
        "jsonrpc": "2.0",
        "method": "eth_subscription",
        "params": {"subscription": "0xlog", "result": log}
    })
    .to_string();
    c.on_ws_frame(&raw, None).unwrap();
}

fn fl_trade_log(
    topic0: &str,
    token: &str,
    trader: &str,
    post_price: &str,
    eth: &str,
    bn: u64,
    li: u64,
    tx: &str,
) -> Value {
    log_json(
        "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0",
        topic0,
        &fl_trade_data(token, trader, "1000000000000000000", eth, post_price, "1700000000"),
        bn,
        li,
        tx,
    )
}

fn fl_log(topic0: &str, data: &str, bn: u64, li: u64, tx: &str) -> Value {
    log_json(
        "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0",
        topic0,
        data,
        bn,
        li,
        tx,
    )
}

fn stream_channel() -> (SyncSender<QuoteMapStreamMsg>, QuoteMapStreamHandle) {
    let (tx, rx) = sync_channel(64);
    (tx, QuoteMapStreamHandle::new(rx))
}

fn sorted_non_bnb(c: &Collector) -> BTreeMap<String, String> {
    c.non_bnb_quote_map()
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

fn sorted_blocks(c: &Collector) -> BTreeMap<String, (f64, f64)> {
    c.quote_set_blocks_map()
        .iter()
        .map(|(k, v)| (k.clone(), *v))
        .collect()
}

#[test]
fn stream_start_is_nonblocking_drains_frames_and_preserves_startup_tokens() {
    let mut e = make_env(Platform::Flap, base_section());
    let (tx, handle) = stream_channel();
    e.db.borrow_mut().quote_stream = Some(handle);
    e.rpc.borrow_mut().block_number = Ok(200);
    // ack id=2 starts the async stream and must return immediately.
    open_and_ack(&mut e.c);
    assert!(e.c.quote_map_stream_active());
    assert!(!e.c.quote_backfill_state().1, "not settled while stream active");
    assert_eq!(e.c.stats.quote_set_persist_loaded, 0);
    assert!(e.logger.contains("QuoteSet 持久映射加载(异步流式): workers=16 页大小=1000"));
    // No legacy DB select was issued by the ack path; no blocking 1000-row loop.
    assert!(e.db.borrow().selects.is_empty());

    // WSS frames continue to be pumped while the historical DB map loads.
    let mapped = "0x0000000000000000000000000000000000000a01";
    let unknown = "0x0000000000000000000000000000000000000a02";
    let new_tok = "0x0000000000000000000000000000000000000a03";
    send_head(&mut e.c, 151, 1_700_000_001);
    let cdata = fl_create_data(new_tok, "NEW", "1700000000", "1");
    send_log(&mut e.c, fl_log(FL_TOKEN_CREATED_TOPIC0, &cdata, 151, 0, "0xcreate_startup"));
    assert_eq!(e.c.stats.token_created, 1, "token_create during load must not be lost");
    let cb = e.callbacks.borrow();
    assert!(cb.token_create.iter().any(|v| v.get("token").and_then(|t| t.as_str()) == Some(new_tok)));
    drop(cb);
    // Trade for a token not yet in the map is stashed (unknown quote) — not dropped.
    let trade = fl_trade_log(
        FL_TOKEN_BOUGHT_TOPIC0,
        unknown,
        "0x00000000000000000000000000000000000000b1",
        "2000000000000000000",
        "1000000000000000000",
        151,
        1,
        "0xtrade_pending",
    );
    send_log(&mut e.c, trade);
    assert_eq!(e.c.stats.pending_during_backfill, 1);
    assert_eq!(e.c.stats.token_bought, 0);

    // Advance clock 4 minutes while stream still loads; a pumped frame updates
    // last_message_at so the engine wssDownGuard (5min self-heal) never fires.
    e.clock.advance(240_000.0);
    send_head(&mut e.c, 152, 1_700_000_240);
    assert_eq!(e.c.get_last_message_at(), Some(1_700_000_240_000.0));
    e.c.pump_ws(None);
    assert!(e.c.quote_map_stream_active());
    assert!(!e.logger.contains("强制重连"));

    // First worker result arrives: map entry applied; stream still open.
    let q1 = "0x0000000000000000000000000000000000000b01";
    tx.send(QuoteMapStreamMsg::Entries(vec![QuoteMapEntry {
        token: mapped.to_string(),
        quote: q1.to_string(),
        block_number: 150.0,
        log_index: 0.0,
    }]))
    .unwrap();
    e.c.pump_ws(None);
    assert_eq!(e.c.non_bnb_quote_map().get(mapped).map(|s| s.as_str()), Some(q1));
    assert!(e.c.quote_map_stream_active());
    assert_eq!(e.c.stats.pending_during_backfill, 1, "not settled until stream ends");

    // Finish stream: summary + disconnect -> load log + replay + pending flush.
    tx.send(QuoteMapStreamMsg::Summary {
        raw_rows: 5,
        valid_rows: 4,
        max_block: Some(150.0),
    })
    .unwrap();
    drop(tx);
    e.c.pump_ws(None);
    assert!(!e.c.quote_map_stream_active());
    assert!(e.c.quote_backfill_state().1);
    assert!(e.c.quote_map_db_loaded_public());
    assert_eq!(e.c.stats.quote_set_persist_loaded, 4);
    assert_eq!(e.c.stats.pending_during_backfill, 0);
    assert_eq!(e.c.stats.token_bought, 1, "pending trade replayed after settle");
    assert!(e.logger.contains("QuoteSet 持久映射加载: 4 条 → 非BNB计价=1 水位=150"));
    assert!(e.logger.contains(
        "TokenQuoteSet 启动回放完成: blocks 50→200（水位=150 增量） events=0 applied后非BNB计价=1 rpc=rpc.ankr.com"
    ));
    let rpc = e.rpc.borrow();
    assert_eq!(rpc.quote_backfill_logs_calls.len(), 1);
    assert_eq!(rpc.quote_backfill_logs_calls[0].1, 50);
    assert_eq!(rpc.quote_backfill_logs_calls[0].2, 200);
}

#[test]
fn stream_error_schedules_retry_keeps_pending_and_retry_starts_new_stream() {
    let mut e = make_env(Platform::Flap, base_section());
    let (tx, handle) = stream_channel();
    e.db.borrow_mut().quote_stream = Some(handle);
    e.rpc.borrow_mut().block_number = Ok(500);
    open_and_ack(&mut e.c);
    assert!(e.c.quote_map_stream_active());
    send_head(&mut e.c, 151, 1_700_000_001);
    let unknown = "0x0000000000000000000000000000000000000a02";
    send_log(
        &mut e.c,
        fl_trade_log(
            FL_TOKEN_BOUGHT_TOPIC0,
            unknown,
            "0x00000000000000000000000000000000000000b1",
            "2000000000000000000",
            "1000000000000000000",
            151,
            1,
            "0xtrade_pending",
        ),
    );
    assert_eq!(e.c.stats.pending_during_backfill, 1);
    tx.send(QuoteMapStreamMsg::Error("db down".into())).unwrap();
    drop(tx);
    e.c.pump_ws(None);
    assert!(!e.c.quote_map_stream_active());
    assert!(!e.c.quote_map_db_loaded_public());
    assert!(!e.c.quote_backfill_state().1);
    assert_eq!(e.c.stats.pending_during_backfill, 1, "pending kept across DB error");
    assert!(e.logger.contains(
        "TokenQuoteSet 启动回放失败(30s 后重试): QuoteSet 持久映射加载失败: db down"
    ));
    assert_eq!(e.db.borrow().selects.len(), 0, "no synchronous fallback select after stream error");

    // Retry timer: 30s later a fresh stream is started (not legacy sync loop).
    let (tx2, handle2) = stream_channel();
    e.db.borrow_mut().quote_stream = Some(handle2);
    e.clock.advance(30_000.0);
    e.c.pump_timers(None);
    assert!(e.c.quote_map_stream_active());
    assert_eq!(e.db.borrow().selects.len(), 0);
    tx2.send(QuoteMapStreamMsg::Summary {
        raw_rows: 1,
        valid_rows: 0,
        max_block: None,
    })
    .unwrap();
    drop(tx2);
    e.c.pump_ws(None);
    assert!(!e.c.quote_map_stream_active());
    assert!(e.c.quote_backfill_state().1);
    // raw>0 valid=0 logs 0 + null watermark like legacy; replay uses full window.
    assert!(e.logger.contains("QuoteSet 持久映射加载: 0 条 → 非BNB计价=0 水位=null"));
    assert_eq!(e.c.stats.pending_during_backfill, 0);
}

#[test]
fn stream_error_backoff_escalates_30_60_120_240_300_and_resets() {
    let mut e = make_env(Platform::Flap, base_section());
    e.rpc.borrow_mut().block_number = Ok(300);
    let (tx, handle) = stream_channel();
    e.db.borrow_mut().quote_stream = Some(handle);
    open_and_ack(&mut e.c);
    assert!(e.c.quote_map_stream_active());

    // Attempt 1 error: 0 -> next 30s.
    tx.send(QuoteMapStreamMsg::Error("e1".into())).unwrap();
    e.c.pump_ws(None);
    assert!(e.logger.contains("TokenQuoteSet 启动回放失败(30s 后重试): QuoteSet 持久映射加载失败: e1"));
    assert_eq!(e.c.quote_backfill_retry_due_at(), Some(e.clock.now_ms() + 30_000.0));

    let expected = [
        (30_000u64, 60u64, "e2"),
        (60_000u64, 120u64, "e3"),
        (120_000u64, 240u64, "e4"),
        (240_000u64, 300u64, "e5"),
        (300_000u64, 300u64, "e6"),
    ];
    for (advance_ms, expect_next_secs, msg) in expected {
        // Before expiry no new stream is started.
        e.clock.advance(advance_ms as f64 - 1.0);
        e.c.pump_timers(None);
        assert!(!e.c.quote_map_stream_active(), "stream must wait full backoff");
        let (txn, handlen) = stream_channel();
        e.db.borrow_mut().quote_stream = Some(handlen);
        e.clock.advance(1.0);
        e.c.pump_timers(None);
        assert!(e.c.quote_map_stream_active(), "retry stream starts after {advance_ms}ms");
        txn.send(QuoteMapStreamMsg::Error(msg.into())).unwrap();
        e.c.pump_ws(None);
        assert!(
            e.logger.contains(&format!(
                "TokenQuoteSet 启动回放失败({}s 后重试): QuoteSet 持久映射加载失败: {}",
                expect_next_secs, msg
            )),
            "expected {}s backoff for {}; got log: {}",
            expect_next_secs,
            msg,
            e.logger.messages().join(" | ")
        );
        assert_eq!(
            e.c.quote_backfill_retry_due_at(),
            Some(e.clock.now_ms() + (expect_next_secs as f64) * 1000.0)
        );
        drop(txn);
    }
    // Final retry succeeds: map loads, replay settles, pending not involved.
    e.clock.advance(299_999.0);
    e.c.pump_timers(None);
    assert!(!e.c.quote_map_stream_active());
    let (tx_ok, handle_ok) = stream_channel();
    e.db.borrow_mut().quote_stream = Some(handle_ok);
    e.clock.advance(1.0);
    e.c.pump_timers(None);
    assert!(e.c.quote_map_stream_active());
    tx_ok
        .send(QuoteMapStreamMsg::Summary { raw_rows: 1, valid_rows: 0, max_block: None })
        .unwrap();
    drop(tx_ok);
    e.c.pump_ws(None);
    assert!(!e.c.quote_map_stream_active());
    assert!(e.c.quote_backfill_state().1);
}

fn legacy_loaded_collector(rows: Vec<Value>) -> Env {
    let mut e = make_env(Platform::Flap, base_section());
    e.rpc.borrow_mut().block_number = Ok(300);
    e.db.borrow_mut().select_queue.push_back(Ok(rows));
    open_and_ack(&mut e.c);
    e
}

#[test]
fn stream_final_state_equivalence_matrix_matches_legacy_loader() {
    let a = "0x0000000000000000000000000000000000000c01";
    let b_tok = "0x0000000000000000000000000000000000000c02";
    let c_tok = "0x0000000000000000000000000000000000000c03";
    let q1 = "0x0000000000000000000000000000000000000d01";
    let q2 = "0x0000000000000000000000000000000000000d02";
    let q3 = "0x0000000000000000000000000000000000000d03";
    let legacy_rows = vec![
        json!({"id": 1, "payload": {"token": a.to_uppercase(), "quoteToken": q1.to_uppercase(), "blockNumber": 10, "logIndex": 1}}),
        json!({"id": 2, "payload": {"token": a, "quoteToken": q2, "blockNumber": 11, "logIndex": 0}}),
        json!({"id": 3, "payload": {"token": a, "quoteToken": ZERO_ADDRESS, "blockNumber": 12, "logIndex": 0}}),
        json!({"id": 4, "payload": {"token": b_tok, "quoteToken": q1, "blockNumber": 9, "logIndex": 0}}),
        json!({"id": 5, "payload": {"token": "0x0000000000000000000000000000000000000c09", "blockNumber": 13, "logIndex": 0}}),
        json!({"id": 6, "payload": {"token": "0x0000000000000000000000000000000000000c0a", "quoteToken": q1, "blockNumber": "bad", "logIndex": 0}}),
        json!({"id": 7, "payload": {"token": b_tok, "quoteToken": q1, "blockNumber": 9, "logIndex": 0}}),
        json!({"id": 8, "payload": {"token": c_tok, "quoteToken": q3, "blockNumber": 20, "logIndex": 2}}),
    ];
    let legacy = legacy_loaded_collector(legacy_rows.clone());
    assert_eq!(legacy.c.stats.quote_set_persist_loaded, 6);
    assert_eq!(sorted_non_bnb(&legacy.c).len(), 2);
    assert_eq!(sorted_blocks(&legacy.c).get(a), Some(&(12.0, 0.0)));
    assert_eq!(sorted_blocks(&legacy.c).get(b_tok), Some(&(9.0, 0.0)));
    assert_eq!(sorted_blocks(&legacy.c).get(c_tok), Some(&(20.0, 2.0)));
    assert_eq!(sorted_non_bnb(&legacy.c).get(b_tok), Some(&q1.to_string()));
    assert_eq!(sorted_non_bnb(&legacy.c).get(c_tok), Some(&q3.to_string()));

    // Stream: two workers split ranges arbitrarily / out of order; duplicate +
    // invalid rows counted in raw/valid summaries like the legacy scan.
    let mut e = make_env(Platform::Flap, base_section());
    let (tx, handle) = stream_channel();
    e.db.borrow_mut().quote_stream = Some(handle);
    e.rpc.borrow_mut().block_number = Ok(300);
    open_and_ack(&mut e.c);
    // entries arrive out of order and partially per worker (a's zero arrives
    // before an older nonzero from the other worker must not regress final).
    tx.send(QuoteMapStreamMsg::Entries(vec![
        QuoteMapEntry { token: c_tok.into(), quote: q3.into(), block_number: 20.0, log_index: 2.0 },
        QuoteMapEntry { token: a.into(), quote: ZERO_ADDRESS.into(), block_number: 12.0, log_index: 0.0 },
        QuoteMapEntry { token: b_tok.into(), quote: q1.into(), block_number: 9.0, log_index: 0.0 },
    ]))
    .unwrap();
    tx.send(QuoteMapStreamMsg::Summary { raw_rows: 4, valid_rows: 3, max_block: Some(20.0) }).unwrap();
    e.c.pump_ws(None);
    // second worker sends an OLDER a->q2 event after zero: monotone apply rejects.
    tx.send(QuoteMapStreamMsg::Entries(vec![
        QuoteMapEntry { token: a.into(), quote: q2.into(), block_number: 11.0, log_index: 0.0 },
        QuoteMapEntry { token: b_tok.into(), quote: q1.into(), block_number: 9.0, log_index: 0.0 },
    ]))
    .unwrap();
    tx.send(QuoteMapStreamMsg::Summary { raw_rows: 4, valid_rows: 3, max_block: Some(12.0) }).unwrap();
    drop(tx);
    e.c.pump_ws(None);
    assert!(e.c.quote_backfill_state().1);
    assert_eq!(e.c.stats.quote_set_persist_loaded, 6);
    assert_eq!(sorted_non_bnb(&e.c), sorted_non_bnb(&legacy.c));
    assert_eq!(sorted_blocks(&e.c), sorted_blocks(&legacy.c));
    assert!(e.logger.contains("QuoteSet 持久映射加载: 6 条 → 非BNB计价=2 水位=20"));
    assert!(e.logger.contains(
        "TokenQuoteSet 启动回放完成: blocks 0→300（水位=20 增量） events=0 applied后非BNB计价=2 rpc=rpc.ankr.com"
    ));
    assert_eq!(e.rpc.borrow().quote_backfill_logs_calls[0].1, 0);
    assert_eq!(e.rpc.borrow().quote_backfill_logs_calls[0].2, 300);
}

#[test]
fn empty_stream_matches_legacy_empty_db_full_window() {
    let legacy = {
        let mut e = make_env(Platform::Flap, base_section());
        e.rpc.borrow_mut().block_number = Ok(100);
        e.db.borrow_mut().select_queue.push_back(Ok(vec![]));
        open_and_ack(&mut e.c);
        e
    };
    assert!(legacy.c.quote_backfill_state().1);
    assert_eq!(legacy.c.stats.quote_set_persist_loaded, 0);
    assert!(legacy.logger.contains("（DB空·全量窗）"));
    assert!(!legacy.logger.contains("QuoteSet 持久映射加载:"));
    let legacy_calls = legacy.rpc.borrow().quote_backfill_logs_calls.clone();
    assert_eq!(legacy_calls.len(), 1);

    let mut e = make_env(Platform::Flap, base_section());
    let (tx, handle) = stream_channel();
    e.db.borrow_mut().quote_stream = Some(handle);
    e.rpc.borrow_mut().block_number = Ok(100);
    open_and_ack(&mut e.c);
    drop(tx); // controller returns immediately for empty DB -> no messages
    e.c.pump_ws(None);
    assert!(e.c.quote_backfill_state().1);
    assert_eq!(e.c.stats.quote_set_persist_loaded, 0);
    assert!(e.logger.contains("（DB空·全量窗）"));
    assert!(!e.logger.contains("QuoteSet 持久映射加载:"));
    let calls = e.rpc.borrow().quote_backfill_logs_calls.clone();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].1, legacy_calls[0].1);
    assert_eq!(calls[0].2, legacy_calls[0].2);
}

#[test]
fn stream_drain_is_bounded_per_pump_call() {
    let mut e = make_env(Platform::Flap, base_section());
    let (tx, handle) = stream_channel();
    e.db.borrow_mut().quote_stream = Some(handle);
    e.rpc.borrow_mut().block_number = Ok(100);
    open_and_ack(&mut e.c);
    // Preload 20 batches; pump_ws polls at start and end -> at most 16 batches.
    for bi in 0..20u64 {
        let entries = (0..10u64)
            .map(|i| {
                let n = bi * 10 + i;
                QuoteMapEntry {
                    token: format!("0x{:040x}", 0x10000 + n),
                    quote: format!("0x{:040x}", 0x50000 + (n % 5)),
                    block_number: (n + 1) as f64,
                    log_index: 0.0,
                }
            })
            .collect();
        tx.send(QuoteMapStreamMsg::Entries(entries)).unwrap();
    }
    tx.send(QuoteMapStreamMsg::Summary { raw_rows: 200, valid_rows: 200, max_block: Some(200.0) }).unwrap();
    drop(tx);
    e.c.pump_ws(None);
    assert!(e.c.quote_map_stream_active(), "bounded drain must leave work for next pump");
    let after_one = e.c.non_bnb_quote_map().len();
    assert!(after_one > 0 && after_one <= 160, "got {after_one}");
    e.c.pump_ws(None);
    assert!(!e.c.quote_map_stream_active());
    assert_eq!(e.c.non_bnb_quote_map().len(), 200);
    assert!(e.c.quote_backfill_state().1);
}

// ───────────────────── production SupabaseDbClient loopback stream ─────────────────────

mod loopback_supabase {
    use super::*;
    use std::collections::HashMap;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread;
    use std::time::{Duration, Instant};

    use richer_collector::adapters::SupabaseDbClient;

    struct FakeServer {
        base_url: String,
        requests: Arc<Mutex<Vec<String>>>,
        stop: Arc<AtomicBool>,
        handle: Option<thread::JoinHandle<()>>,
    }

    impl FakeServer {
        fn start(rows: Vec<Value>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            listener.set_nonblocking(true).unwrap();
            let requests = Arc::new(Mutex::new(Vec::new()));
            let stop = Arc::new(AtomicBool::new(false));
            let req_clone = requests.clone();
            let stop_clone = stop.clone();
            let handle = thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_secs(20);
                while !stop_clone.load(Ordering::SeqCst) && Instant::now() < deadline {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            let rows = rows.clone();
                            let reqs = req_clone.clone();
                            thread::spawn(move || handle_conn(stream, &rows, &reqs));
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(2));
                        }
                        Err(_) => break,
                    }
                }
            });
            Self {
                base_url: format!("http://127.0.0.1:{}/", addr.port()),
                requests,
                stop,
                handle: Some(handle),
            }
        }
        fn finish(mut self) -> Vec<String> {
            self.stop.store(true, Ordering::SeqCst);
            if let Some(h) = self.handle.take() {
                let _ = h.join();
            }
            self.requests.lock().unwrap().clone()
        }
    }

    fn url_decode(s: &str) -> String {
        let bytes = s.as_bytes();
        let mut out = String::new();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' && i + 2 < bytes.len() {
                let hi = (bytes[i + 1] as char).to_digit(16);
                let lo = (bytes[i + 2] as char).to_digit(16);
                if let (Some(h), Some(l)) = (hi, lo) {
                    out.push(((h * 16 + l) as u8) as char);
                    i += 3;
                    continue;
                }
            }
            out.push(bytes[i] as char);
            i += 1;
        }
        out
    }

    fn parse_query(q: &str) -> HashMap<String, String> {
        let mut m = HashMap::new();
        for part in q.split('&') {
            if let Some((k, v)) = part.split_once('=') {
                m.insert(url_decode(k), url_decode(v));
            }
        }
        m
    }

    fn handle_conn(mut stream: TcpStream, rows: &[Value], reqs: &Arc<Mutex<Vec<String>>>) {
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let mut buf = Vec::new();
        let mut tmp = [0u8; 1024];
        loop {
            match stream.read(&mut tmp) {
                Ok(0) => return,
                Ok(n) => {
                    buf.extend_from_slice(&tmp[..n]);
                    if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                        break;
                    }
                }
                Err(_) => return,
            }
        }
        let text = String::from_utf8_lossy(&buf).to_string();
        let line = text.lines().next().unwrap_or("");
        let mut parts = line.split_whitespace();
        let _method = parts.next().unwrap_or("");
        let target = parts.next().unwrap_or("");
        let query = target.split_once('?').map(|(_, q)| q).unwrap_or("");
        let params = parse_query(query);
        reqs.lock().unwrap().push(query.to_string());
        let kind_ok = params.get("kind").map(|v| v == "eq.token_quote_set").unwrap_or(false);
        let plat_ok = params.get("platform").map(|v| v == "eq.flap").unwrap_or(false);
        if !kind_ok || !plat_ok {
            let body = r#"{"message":"missing kind/platform filter"}"#;
            let resp = format!(
                "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(), body
            );
            let _ = stream.write_all(resp.as_bytes());
            return;
        }
        let select = params.get("select").map(|s| s.as_str()).unwrap_or("*").to_string();
        let gt = params
            .get("id")
            .and_then(|v| v.strip_prefix("gt."))
            .and_then(|x| x.parse::<f64>().ok());
        let desc = params
            .get("order")
            .map(|v| v == "id.desc")
            .unwrap_or(false);
        let limit = params
            .get("limit")
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(1000);
        let mut out: Vec<Value> = rows
            .iter()
            .filter(|r| {
                r.get("kind").and_then(|v| v.as_str()) == Some("token_quote_set")
                    && r.get("platform").and_then(|v| v.as_str()) == Some("flap")
            })
            .filter(|r| match gt {
                Some(a) => r.get("id").and_then(|v| v.as_f64()).map(|x| x > a).unwrap_or(false),
                None => true,
            })
            .cloned()
            .collect();
        out.sort_by(|a, b| {
            let ai = a.get("id").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let bi = b.get("id").and_then(|v| v.as_f64()).unwrap_or(0.0);
            ai.partial_cmp(&bi).unwrap_or(std::cmp::Ordering::Equal)
        });
        if desc {
            out.reverse();
        }
        out.truncate(limit);
        let projected: Vec<Value> = out
            .into_iter()
            .map(|r| {
                let mut m = serde_json::Map::new();
                if select.split(',').any(|c| c.trim() == "id") {
                    m.insert("id".into(), r.get("id").cloned().unwrap_or(Value::Null));
                }
                if select.split(',').any(|c| c.trim() == "payload") {
                    m.insert("payload".into(), r.get("payload").cloned().unwrap_or(Value::Null));
                }
                Value::Object(m)
            })
            .collect();
        let body = serde_json::to_string(&projected).unwrap_or_else(|_| "[]".into());
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(), body
        );
        let _ = stream.write_all(resp.as_bytes());
    }

    fn make_client(server: &FakeServer) -> SupabaseDbClient {
        let env = EnvConfig::from_pairs(&[
            ("SUPABASE_URL", server.base_url.as_str()),
            ("SUPABASE_SERVICE_KEY", "test-service-key-not-a-secret"),
        ]);
        SupabaseDbClient::from_env(&env).expect("loopback supabase client")
    }

    fn collect_stream(mut client: SupabaseDbClient, workers: usize) -> (Vec<QuoteMapEntry>, i64, i64, Option<f64>, Vec<String>) {
        let handle = client
            .spawn_quote_map_stream(workers)
            .expect("stream handle");
        let mut entries = Vec::new();
        let mut raw = 0i64;
        let mut valid = 0i64;
        let mut max_block: Option<f64> = None;
        loop {
            match handle.rx.recv_timeout(Duration::from_secs(10)) {
                Ok(QuoteMapStreamMsg::Entries(mut e)) => entries.append(&mut e),
                Ok(QuoteMapStreamMsg::Summary { raw_rows, valid_rows, max_block: mb }) => {
                    raw += raw_rows;
                    valid += valid_rows;
                    max_block = match (max_block, mb) {
                        (Some(a), Some(b)) => Some(a.max(b)),
                        (None, Some(b)) => Some(b),
                        (x, _) => x,
                    };
                }
                Ok(QuoteMapStreamMsg::Error(e)) => panic!("stream error: {e}"),
                Err(_) => break,
            }
        }
        (entries, raw, valid, max_block, Vec::new())
    }

    #[test]
    fn loopback_stream_query_shape_compaction_and_semantic_equivalence() {
        // 2300 quote_set rows over 40 tokens (1 page boundary at 1000/2000),
        // plus 200 unrelated events that the kind/platform filter must exclude.
        let mut rows = Vec::new();
        let mut expected_non_bnb: BTreeMap<String, String> = BTreeMap::new();
        let mut expected_blocks: BTreeMap<String, (f64, f64)> = BTreeMap::new();
        let mut expected_valid = 0i64;
        for i in 0..2300u64 {
            let id = 1 + i;
            let token = format!("0x{:040x}", 0x1000 + (i % 40));
            let is_invalid = i % 37 == 0;
            let is_zero = i % 5 == 0;
            let quote = if is_zero {
                ZERO_ADDRESS.to_string()
            } else {
                format!("0x{:040x}", 0x5000 + (i % 3))
            };
            let bn = 100 + (i / 7);
            let li = i % 7;
            let bnf = bn as f64;
            let lif = li as f64;
            let payload = if is_invalid {
                json!({"token": token, "blockNumber": bn, "logIndex": li})
            } else {
                let token_s = if i % 3 == 0 { token.to_uppercase() } else { token.clone() };
                json!({"token": token_s, "quoteToken": quote, "blockNumber": bn, "logIndex": li})
            };
            rows.push(json!({
                "id": id,
                "kind": "token_quote_set",
                "platform": "flap",
                "payload": payload,
            }));
            if !is_invalid {
                expected_valid += 1;
                // terminal max by (bn, li) over ascending id order (tie keeps earlier id)
                let cur_best = expected_blocks.get(&token).copied();
                if cur_best.map(|(bbn, bli)| bnf > bbn || (bnf == bbn && lif > bli)).unwrap_or(true) {
                    expected_blocks.insert(token.clone(), (bnf, lif));
                    if quote == ZERO_ADDRESS {
                        expected_non_bnb.remove(&token);
                    } else {
                        expected_non_bnb.insert(token.clone(), quote.clone());
                    }
                }
            }
        }
        // Unrelated events interleaved in id space must never be returned.
        for j in 0..200u64 {
            rows.push(json!({
                "id": 5000 + j,
                "kind": "token_create",
                "platform": "flap",
                "payload": {"token": format!("0x{:040x}", 0x9000 + j)},
            }));
        }
        let server = FakeServer::start(rows);
        let client = make_client(&server);
        // Run workers=4 on a small id slice; max id from filtered rows is 2300.
        let (entries, raw, valid, max_block, _) = collect_stream(client, 4);
        assert_eq!(raw, 2300, "only quote_set/flap rows read (unrelated 200 excluded)");
        assert_eq!(valid, expected_valid);
        assert_eq!(max_block, Some(*expected_blocks.values().map(|(b, _)| b).max_by(|a, b| a.partial_cmp(b).unwrap()).unwrap()));
        assert!(
            entries.len() <= 40 * 4,
            "stream must compact per-token per range, not send {} raw rows",
            entries.len()
        );
        // Replay entries with collector's monotone apply semantics (id-range
        // order irrelevant for final max key; tie same quote).
        let mut non_bnb: BTreeMap<String, String> = BTreeMap::new();
        let mut blocks: BTreeMap<String, (f64, f64)> = BTreeMap::new();
        let mut ordered = entries.clone();
        ordered.sort_by(|a, b| {
            a.block_number.partial_cmp(&b.block_number).unwrap()
                .then(a.log_index.partial_cmp(&b.log_index).unwrap())
        });
        for e in ordered {
            if let Some((bbn, bli)) = blocks.get(&e.token).copied() {
                if e.block_number < bbn || (e.block_number == bbn && e.log_index <= bli) {
                    continue;
                }
            }
            blocks.insert(e.token.clone(), (e.block_number, e.log_index));
            if e.quote == ZERO_ADDRESS {
                non_bnb.remove(&e.token);
            } else {
                non_bnb.insert(e.token.clone(), e.quote.clone());
            }
        }
        assert_eq!(non_bnb, expected_non_bnb);
        assert_eq!(blocks, expected_blocks);

        let requests = server.finish();
        assert!(requests.len() >= 4, "expected max_id + worker pages, got {requests:?}");
        for q in &requests {
            let params = parse_query(q);
            assert_eq!(params.get("kind").map(|s| s.as_str()), Some("eq.token_quote_set"), "{q}");
            assert_eq!(params.get("platform").map(|s| s.as_str()), Some("eq.flap"), "{q}");
            let select = params.get("select").map(|s| s.as_str()).unwrap_or("*");
            assert!(select == "id" || select == "id,payload", "unexpected select: {q}");
            assert_ne!(select, "*", "must never select=*");
            if select == "id" {
                assert_eq!(params.get("limit").map(|s| s.as_str()), Some("1"), "{q}");
                assert_eq!(params.get("order").map(|s| s.as_str()), Some("id.desc"), "{q}");
            } else {
                assert_eq!(params.get("limit").map(|s| s.as_str()), Some("1000"), "{q}");
            }
        }
        let page_queries: Vec<&String> = requests
            .iter()
            .filter(|q| parse_query(q).get("select").map(|s| s.as_str()) == Some("id,payload"))
            .collect();
        assert!(!page_queries.is_empty());
        for q in &page_queries {
            let params = parse_query(q);
            assert!(params.get("id").map(|v| v.starts_with("gt.")).unwrap_or(false), "{q}");
            assert_eq!(params.get("order").map(|s| s.as_str()), Some("id.asc"), "{q}");
        }
        // Bounded pages: 2300 rows / 1000/page ~= 3 pages + one boundary page
        // per worker boundary (< 20 total), never a full-table single query.
        assert!(requests.len() <= 4 + 8, "too many requests: {}", requests.len());
    }

    #[test]
    fn loopback_stream_empty_db_and_error_mapping() {
        let server = FakeServer::start(vec![]);
        let client = make_client(&server);
        let (entries, raw, valid, max_block, _) = collect_stream(client, 4);
        assert!(entries.is_empty());
        assert_eq!((raw, valid, max_block), (0, 0, None));
        let requests = server.finish();
        assert!(!requests.is_empty());
        assert!(requests.iter().all(|q| parse_query(q).get("kind").map(|s| s.as_str()) == Some("eq.token_quote_set")));

        // DB error (HTTP 503) maps to QuoteMapStreamMsg::Error with PostgREST
        // message preserved (collector wraps it as 持久映射加载失败 -> retry).
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 2048];
            let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
            let _ = stream.read(&mut buf);
            let body = r#"{"message":"db down"}"#;
            let resp = format!(
                "HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(), body
            );
            let _ = stream.write_all(resp.as_bytes());
        });
        let env = EnvConfig::from_pairs(&[
            ("SUPABASE_URL", format!("http://127.0.0.1:{}/", addr.port()).as_str()),
            ("SUPABASE_SERVICE_KEY", "test-service-key-not-a-secret"),
        ]);
        let mut client = SupabaseDbClient::from_env(&env).unwrap();
        let handle = client.spawn_quote_map_stream(2).expect("handle");
        let msg = handle.rx.recv_timeout(Duration::from_secs(5)).expect("stream msg");
        match msg {
            QuoteMapStreamMsg::Error(m) => assert!(m.contains("db down"), "got {m}"),
            other => panic!("expected Error, got {other:?}"),
        }
        srv.join().unwrap();
    }

    #[test]
    fn shared_db_client_forwards_stream_in_production_wiring() {
        use richer_collector::collector_host::SharedDbClient;
        let tok = "0x0000000000000000000000000000000000000e01";
        let q = "0x0000000000000000000000000000000000000f01";
        let rows = vec![json!({
            "id": 1,
            "kind": "token_quote_set",
            "platform": "flap",
            "payload": {"token": tok, "quoteToken": q, "blockNumber": 10, "logIndex": 0},
        })];
        let server = FakeServer::start(rows);
        let client = make_client(&server);
        let mut shared = SharedDbClient::new(Box::new(client));
        let handle = DbClient::start_quote_map_stream(&mut shared, 2).expect("forwarded stream");
        let handle = QuoteMapStreamHandle::new(handle.rx);
        let mut got = Vec::new();
        let mut valid = 0i64;
        loop {
            match handle.rx.recv_timeout(Duration::from_secs(5)) {
                Ok(QuoteMapStreamMsg::Entries(mut e)) => got.append(&mut e),
                Ok(QuoteMapStreamMsg::Summary { valid_rows, .. }) => valid += valid_rows,
                Ok(QuoteMapStreamMsg::Error(e)) => panic!("stream error: {e}"),
                Err(_) => break,
            }
        }
        assert_eq!(valid, 1);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].token, tok);
        assert_eq!(got[0].quote, q);
        let _ = server.finish();
    }
}
