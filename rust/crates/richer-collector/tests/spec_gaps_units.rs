//! Additional spec-gap unit tests (S1–S6 boundaries/quirks + red-line scans).

mod support;

use std::cell::RefCell;
use std::rc::Rc;

use indexmap::IndexMap;
use richer_collector::cli::*;
use richer_collector::collector::*;
use richer_collector::config::*;
use richer_collector::event_decode::*;
use richer_collector::quote_rate::*;
use richer_collector::router_events::*;
use richer_collector::sender_resolver::*;
use richer_collector::sinks::*;
use richer_collector::token_create_backfill::*;
use richer_collector::topic0::*;
use richer_collector::types::*;
use richer_collector::wss_event_writer::*;
use serde_json::{json, Value};
use support::*;

fn env_config() -> EnvConfig {
    EnvConfig::from_pairs(&[("ANKR_WS_URL", "wss://rpc.ankr.com/bsc/ws/testkey12345678901234567890")])
}

#[allow(dead_code)]
struct Env {
    c: Collector,
    clock: SharedClock,
    logger: Rc<RecordingLogger>,
    ws: WsRec,
    rpc: Rc<RefCell<MockRpc>>,
    db: Rc<RefCell<MockDb>>,
    factor: Rc<RefCell<RecordingFactor>>,
    pool: Rc<RefCell<RecordingPool>>,
    callbacks: Rc<RefCell<RecordingCallbacks>>,
    hooks: RecordingHooks,
    latency: Rc<RefCell<Vec<LatencyRecord>>>,
}

fn make_env(platform: Platform, section: Value) -> Env {
    let mut full = serde_json::Map::new();
    full.insert(platform.section_key().to_string(), section);
    let full = Value::Object(full);
    let clock = SharedClock::new(1_700_000_000_000.0);
    let logger = Rc::new(RecordingLogger::new());
    let (ws, rec) = MockWs::new();
    let rpc = Rc::new(RefCell::new(MockRpc::new()));
    let db = Rc::new(RefCell::new(MockDb::new()));
    let factor = Rc::new(RefCell::new(RecordingFactor::new()));
    let pool = Rc::new(RefCell::new(RecordingPool {
        add_result: true,
        ..Default::default()
    }));
    let callbacks = Rc::new(RefCell::new(RecordingCallbacks {
        enable_token_create: true,
        enable_tick: true,
        enable_graduation: true,
        enable_quote_set: true,
        ..Default::default()
    }));
    let hooks = RecordingHooks::default();
    let latency = Rc::new(RefCell::new(Vec::new()));
    let deps = CollectorDeps {
        clock: Rc::new(clock.clone()),
        logger: logger.clone(),
        ws: Box::new(ws),
        rpc: Box::new(SharedRpc(rpc.clone())),
        db: Some(Box::new(SharedDb(db.clone()))),
        factor: Some(Box::new(SharedFactor(factor.clone()))),
        token_pool: Some(Box::new(SharedPool(pool.clone()))),
        callbacks: Box::new(SharedCallbacks(callbacks.clone())),
        hooks: Box::new(hooks.clone()),
        latency: Box::new(SharedLatency(latency.clone())),
        sleeper: Rc::new(richer_collector::sinks::ClockAdvancingSleeper::new(clock.clone())),
    };
    let c = Collector::new(platform, &full, &env_config(), deps).expect("collector cfg");
    Env {
        c,
        clock,
        logger,
        ws: rec,
        rpc,
        db,
        factor,
        pool,
        callbacks,
        hooks,
        latency,
    }
}

fn base_section(platform: Platform) -> Value {
    CollectorConfig::default_json_section(platform)
}

fn open_and_ack(c: &mut Collector, resolver: Option<&mut SenderResolver>) {
    c.start().expect("start");
    c.on_ws_open(resolver);
    for (id, sub) in [(1u64, "0xhead"), (2, "0xlog")] {
        let raw = json!({"jsonrpc": "2.0", "id": id, "result": sub}).to_string();
        c.on_ws_frame(&raw, None).unwrap();
    }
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
    send_log_r(c, None, log);
}

fn send_log_r(
    c: &mut Collector,
    mut resolver: Option<&mut SenderResolver>,
    log: Value,
) {
    let raw = json!({
        "jsonrpc": "2.0",
        "method": "eth_subscription",
        "params": {"subscription": "0xlog", "result": log}
    })
    .to_string();
    c.on_ws_frame(&raw, resolver.as_deref_mut()).unwrap();
}

fn fm_trade_log(token: &str, trader: &str, price: &str, cost: &str, bn: u64, li: u64, tx: &str) -> Value {
    log_json(
        "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
        FM_TOKEN_PURCHASE_TOPIC0,
        &fm_trade_data(token, trader, price, "1000000000000000000", cost, "1", "2"),
        bn,
        li,
        tx,
    )
}

fn fl_trade_log(topic0: &str, token: &str, trader: &str, post_price: &str, eth: &str, bn: u64, li: u64, tx: &str) -> Value {
    log_json(
        "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0",
        topic0,
        &fl_trade_data(token, trader, "1000000000000000000", eth, post_price, "1700000000"),
        bn,
        li,
        tx,
    )
}

#[test]
fn collector_redline_static_scans() {
    let src_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                walk(&p, out);
            } else if p.extension().and_then(|x| x.to_str()) == Some("rs") {
                out.push(p);
            }
        }
    }
    walk(&src_dir, &mut files);
    assert!(!files.is_empty());
    let banned = [
        ".unwrap(",
        ".expect(",
        "panic!",
        "unreachable!",
        "todo!",
        "unimplemented!",
        "SystemTime",
        "Date.now",
        ".round()",
        "unsafe {",
        "unsafe{",
    ];
    let retired = [
        "GmgnRiskCheckService",
        "GmgnPreBuyService",
        "GmgnWalletStats",
        "GmgnEntryCheck",
        "GMGNTokenAPI",
        "OnlineProfileBuilder",
        "JevClient",
        "NarrativeAnalyzer",
        "src/narrative",
        "GnosisSafe",
    ];
    for f in &files {
        let text = std::fs::read_to_string(f).unwrap();
        for b in banned.iter() {
            assert!(
                !text.contains(b),
                "banned construct {:?} found in {}",
                b,
                f.display()
            );
        }
        // retired services (case-insensitive), with router-events GMGN whitelist
        for (lineno, line) in text.lines().enumerate() {
            let lower = line.to_lowercase();
            for r in retired.iter() {
                assert!(
                    !lower.contains(&r.to_lowercase()),
                    "retired service {:?} referenced in {}:{}",
                    r,
                    f.display(),
                    lineno + 1
                );
            }
            if lower.contains("gmgn") {
                assert!(
                    f.file_name().and_then(|x| x.to_str()) == Some("router_events.rs"),
                    "unexpected gmgn reference in {}:{}: {}",
                    f.display(),
                    lineno + 1,
                    line
                );
            }
        }
    }
    // Whitelist must remain: router-events GMGN aggregation router subscription.
    let re = std::fs::read_to_string(src_dir.join("router_events.rs")).unwrap();
    assert!(re.contains("GMGN_ROUTER_ADDRESS"));
    assert!(re.contains("0x1de460f363af910f51726def188f9004276bf4bc"));
    assert_eq!(ROUTER_EVENT_SOURCE_ADDRS.len(), 6);
    assert_eq!(ROUTER_EVENT_TOPIC0_WHITELIST.len(), 7);
    assert_eq!(ROUTER_EVENT_SOURCE_ADDRS[0], GMGN_ROUTER_ADDRESS);
}

fn mk_resolver(clock: &SharedClock, logger: Rc<RecordingLogger>, cfg: SenderResolveConfig) -> SenderResolver {
    SenderResolver::new(
        cfg,
        EnvConfig::new(),
        Rc::new(clock.clone()),
        logger,
        None,
    )
}

#[test]
fn tick_pipeline_eoa_two_phase_fm14_fl13_and_c4_timestamp() {
    // FM EOA fast path: processTick (defer=true) -> applyWalletTick (14 keys incl quote_token)
    let mut sec = base_section(Platform::Fourmeme);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e = make_env(Platform::Fourmeme, sec);
    {
        let mut r = e.rpc.borrow_mut();
        r.block_number = Ok(0);
        r.push_helper(
            "0x00000000000000000000000000000000000000a1",
            Ok(HelperTokenInfo {
                token_manager: "0xtm".into(),
                quote: ZERO_ADDRESS.into(),
                ..Default::default()
            }),
        );
    }
    let mut res = mk_resolver(&e.clock, e.logger.clone(), SenderResolveConfig::default_config());
    res.kind_cache.insert("0x00000000000000000000000000000000000000a2".into(), "eoa".into());
    open_and_ack(&mut e.c, Some(&mut res));
    send_head(&mut e.c, 100, 1700000000);
    // TokenCreate first so ring is seeded partial=false (token lower)
    let tok = "0x00000000000000000000000000000000000000a1";
    let creator_log = log_json(
        "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
        FM_TOKEN_CREATE_TOPIC0,
        &fm_create_data(tok, "AA", "1000000000000000000000000000"),
        100,
        0,
        "0xcreate1",
    );
    send_log_r(&mut e.c, Some(&mut res), creator_log);
    // clear any prewarm effects on factor events for clean two-phase assertions
    e.factor.borrow_mut().events.clear();
    send_log_r(&mut e.c, Some(&mut res), fm_trade_log(tok, "0x00000000000000000000000000000000000000a2", "2000000000000000000", "1000000000000000000", 100, 1, "0xtx1"));
    // Same tick both phases; EOA fast path pushes row synchronously
    {
        let guard = e.factor.borrow();
        let events = &guard.events;
        assert_eq!(events.len(), 2, "events={:?}", events);
        assert_eq!(events[0].0, "processTick");
        assert_eq!(events[1].0, "applyWalletTick");
        assert_eq!(events[0].1["opts"]["deferWallet"], true);
        let pt = &events[0].1["tick"];
        assert!(pt.get("offers").is_none());
        assert!(pt.get("funds_bnb").is_none());
        assert_eq!(pt["quote_token"], Value::Null);
        // FM wallet tick has quote_token key (14 keys total)
        let wt = &events[1].1;
        assert!(wt.get("quote_token").is_some());
        assert_eq!(wt.as_object().unwrap().len(), 14);
    }
    // Row sender resolved; experiment_id NULL; hooks order emitted before buffered
    assert_eq!(e.c.tick_buffer.len(), 1);
    let row = &e.c.tick_buffer[0];
    assert_eq!(row.sender_address.as_deref(), Some("0x00000000000000000000000000000000000000a2"));
    assert_eq!(row.experiment_id, None);
    let hev = &*e.hooks.events.borrow();
    let names: Vec<&str> = hev.iter().map(|(n, _)| n.as_str()).collect();
    assert_eq!(names, vec!["onTickEmitted", "onTickBuffered"]);
    // onTick callback fired after push with decoded fields
    assert_eq!(e.callbacks.borrow().tick.len(), 1);
    assert_eq!(e.callbacks.borrow().tick[0]["price_bnb"], 2.0);
    // Ring seeded by TokenCreate counted row
    assert_eq!(e.c.ring.entries.get(tok).unwrap().total, 1);
    assert!(!e.c.ring.entries.get(tok).unwrap().partial);

    // FL EOA fast path: wallet tick has NO quote_token (13 keys)
    let mut fsec = base_section(Platform::Flap);
    fsec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut fe = make_env(Platform::Flap, fsec);
    fe.rpc.borrow_mut().block_number = Ok(0);
    let mut fres = mk_resolver(&fe.clock, fe.logger.clone(), SenderResolveConfig::default_config());
    fres.kind_cache.insert("0x00000000000000000000000000000000000000b2".into(), "eoa".into());
    open_and_ack(&mut fe.c, Some(&mut fres));
    send_head(&mut fe.c, 100, 1700000000);
    let ftok = "0x00000000000000000000000000000000000000b1";
    let fcreate = log_json(
        "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0",
        FL_TOKEN_CREATED_TOPIC0,
        &fl_create_data(ftok, "BB", "1700000000", "1"),
        100,
        0,
        "0xfcreate",
    );
    send_log_r(&mut fe.c, Some(&mut fres), fcreate);
    fe.factor.borrow_mut().events.clear();
    send_log_r(&mut fe.c, Some(&mut fres), fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, ftok, "0x00000000000000000000000000000000000000b2", "1000000000000000000", "1000000000000000000", 100, 1, "0xftx1"));
    {
        let guard = fe.factor.borrow();
        let fev = &guard.events;
        assert_eq!(fev.len(), 2);
        assert!(fev[0].1["tick"].get("quote_token").is_some());
        let fw = fev[1].1.as_object().unwrap();
        assert_eq!(fw.len(), 13);
        assert!(!fw.contains_key("quote_token"));
    }
    // dust tick skips both phases but still buffers/rings
    fe.factor.borrow_mut().events.clear();
    // bnb cost below minTickBnb (0.001): 1 wei
    send_log_r(&mut fe.c, Some(&mut fres), fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, ftok, "0x00000000000000000000000000000000000000b2", "1000000000000000000", "1", 100, 2, "0xftx2"));
    assert!(fe.factor.borrow().events.is_empty());
    assert_eq!(fe.c.tick_buffer.len(), 2);
    assert_eq!(fe.c.ring.entries.get(ftok).unwrap().total, 2);
}

#[test]
fn tick_pipeline_deferred_resolver_preserves_old_timestamp_c4() {
    let mut sec = base_section(Platform::Fourmeme);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e = make_env(Platform::Fourmeme, sec);
    {
        let mut r = e.rpc.borrow_mut();
        r.block_number = Ok(0);
        r.push_helper(
            "0x00000000000000000000000000000000000000c1",
            Ok(HelperTokenInfo {
                token_manager: "0xtm".into(),
                quote: ZERO_ADDRESS.into(),
                ..Default::default()
            }),
        );
    }
    let mut cfg = SenderResolveConfig::default_config();
    cfg.concurrency = 0.0; // keep item in backlog so wallet stage is deferred
    cfg.retry_limit = 0.0;
    let mut res = mk_resolver(&e.clock, e.logger.clone(), cfg);
    res.set_router_event_user("0xc2", "0x00000000000000000000000000000000000000a2");
    res.set_router_event_user("0xc3", "0xother");
    open_and_ack(&mut e.c, Some(&mut res));
    send_head(&mut e.c, 100, 1700000000);
    let tok = "0x00000000000000000000000000000000000000c1";
    let create = log_json(
        "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
        FM_TOKEN_CREATE_TOPIC0,
        &fm_create_data(tok, "CC", "1000000000000000000000000000"),
        100,
        0,
        "0xc1",
    );
    send_log_r(&mut e.c, Some(&mut res), create);
    e.factor.borrow_mut().events.clear();
    // Block time 1700000000 -> timestamp 1700000000000; current clock 1700000000000.
    send_log_r(&mut e.c, Some(&mut res), fm_trade_log(tok, "0x00000000000000000000000000000000000000a2", "2000000000000000000", "1000000000000000000", 100, 1, "0xc2"));
    // Price stage already fed with defer=true; wallet stage pending in backlog.
    let ev = e.factor.borrow().events.clone();
    assert_eq!(ev.len(), 1);
    assert_eq!(ev[0].0, "processTick");
    assert_eq!(e.c.tick_buffer.len(), 0);
    // Advance wall clock 123456ms before resolving pushRows.
    e.clock.advance(123456.0);
    res.cfg.concurrency = 1.0;
    res.submit(999, {
        TickRow {
            experiment_id: None,
            token_address: tok.into(),
            tx_hash: "0xc3".into(),
            log_index: 1.0,
            trade_type: "buy".into(),
            trader_address: "0xother".into(),
            sender_address: None,
            price_bnb: 2.0,
            price_usd: None,
            bnb_amount: 1.0,
            token_amount: 1.0,
            price_outlier: false,
            block_number: 100.0,
            block_time: "1970-01-01T00:00:00.000Z".into(),
            received_at: "1970-01-01T00:00:00.000Z".into(),
            platform: "fourmeme".into(),
            quote_token: None,
        }
    }, "0xother", "0xc3");
    // Drain whatever resolver resolved (includes original row now that concurrency pump runs).
    let rows = res.drain_resolved();
    let orig: Vec<_> = rows.into_iter().filter(|r| r.row.tx_hash == "0xc2").collect();
    assert!(!orig.is_empty());
    e.c.apply_resolved_rows(orig);
    let ev2 = e.factor.borrow().events.clone();
    assert_eq!(ev2.len(), 2);
    assert_eq!(ev2[1].0, "applyWalletTick");
    // c4: deferred emit clock uses that deferred tick's own old timestamp (1700000000000)
    assert_eq!(ev2[1].1["timestamp"], 1_700_000_000_000.0);
    assert!(ev2[1].1.get("quote_token").is_some());
    // Row stamped with old decoded block time; wall clock only affects received_at.
    assert_eq!(e.c.tick_buffer.len(), 1);
    assert_eq!(e.c.tick_buffer[0].block_time, iso_from_ms(1_700_000_000_000.0));
    assert_eq!(e.c.tick_buffer[0].sender_address.as_deref(), Some("0x00000000000000000000000000000000000000a2"));
}

#[test]
fn direct_no_resolver_single_stage_and_bnbusd_zero() {
    let mut sec = base_section(Platform::Flap);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e = make_env(Platform::Flap, sec);
    // no bnbUsd canned -> stays 0
    open_and_ack(&mut e.c, None);
    send_head(&mut e.c, 100, 1700000000);
    let tok = "0x00000000000000000000000000000000000000d1";
    send_log(&mut e.c, fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, tok, "0x00000000000000000000000000000000000000d2", "1000000000000000000", "1000000000000000000", 100, 0, "0xd1"));
    let ev = e.factor.borrow().events.clone();
    assert_eq!(ev.len(), 1);
    assert_eq!(ev[0].0, "processTick");
    assert_eq!(ev[0].1["opts"]["deferWallet"], false);
    assert_eq!(e.c.tick_buffer.len(), 1);
    assert_eq!(e.c.tick_buffer[0].price_usd, None);
    assert_eq!(e.c.tick_buffer[0].sender_address, None);
    assert_eq!(e.factor.borrow().wallet_ticks.len(), 0);
}

#[test]
fn ring_4000_cap_sweep_throttle_and_collector_stats_sync() {
    let mut sec = base_section(Platform::Flap);
    sec["tickBuffer"]["flushThreshold"] = json!(100000);
    let mut e = make_env(Platform::Flap, sec);
    e.rpc.borrow_mut().block_number = Ok(0);
    let mk = |i: u64, token: &str| {
        let mut r = TickRow {
            experiment_id: None,
            token_address: token.into(),
            tx_hash: format!("0x{}", i),
            log_index: 0.0,
            trade_type: "buy".into(),
            trader_address: "0xt".into(),
            sender_address: None,
            price_bnb: 1.0,
            price_usd: None,
            bnb_amount: 1.0,
            token_amount: 1.0,
            price_outlier: false,
            block_number: i as f64,
            block_time: "1970-01-01T00:00:00.000Z".into(),
            received_at: "1970-01-01T00:00:00.000Z".into(),
            platform: "flap".into(),
            quote_token: None,
        };
        r.token_address = token.to_string();
        r
    };
    // Lazy push (no seed) -> partial true; 4000 rows -> head 0..299 + tail 1000..3999
    e.c.ring_seed_public("0xother");
    for i in 0..4000u64 {
        e.c.ring_push_public(&mk(i, "0xbig"));
    }
    let p = e.c.pull_token_ticks("0xbig", 3000, 300).unwrap();
    assert!(p.capped);
    assert!(p.partial);
    assert_eq!(p.anchor_tick_count, 3000);
    assert_eq!(p.rows.len(), 3300);
    assert_eq!(p.rows[0].tx_hash, "0x0");
    assert_eq!(p.rows[299].tx_hash, "0x299");
    assert_eq!(p.rows[300].tx_hash, "0x1000");
    assert_eq!(p.rows[3299].tx_hash, "0x3999");
    // partial pull stat synced into collector stats
    assert_eq!(e.c.get_stats()["ringPartialPulls"], 1);
    assert_eq!(e.c.get_stats()["ringTokens"], 2);
    // Sweep throttle: advance 61min then one push triggers sweep; idle 0xother (or 0xbig)
    // Push happened at clock start; advance 61min then push new token triggers sweep.
    e.clock.advance(61.0 * 60_000.0);
    e.c.ring_push_public(&mk(1, "0xfresh"));
    // 0xbig and 0xother idle > 60min removed; fresh kept (lazy partial)
    assert!(e.c.ring.entries.get("0xbig").is_none());
    assert!(e.c.ring.entries.get("0xother").is_none());
    assert!(e.c.ring.entries.contains_key("0xfresh"));
    assert!(e.c.ring.entries.get("0xfresh").unwrap().partial);
    assert_eq!(e.c.get_stats()["ringSwept"], 2);
    assert_eq!(e.c.get_stats()["ringTokens"], 1);
    // constants
    assert_eq!(RING_HEAD_LIMIT, 300);
    assert_eq!(RING_TAIL_LIMIT, 3000);
    assert_eq!(RING_SWEEP_INTERVAL_MS, 300000.0);
    assert_eq!(RING_IDLE_MAX_MS, 3600000.0);
}

#[test]
fn fl_quote_backfill_retry_backoff_and_stop_discards_pending() {
    let mut sec = base_section(Platform::Flap);
    sec["tickBuffer"]["flushThreshold"] = json!(100000);
    sec["quoteRate"]["pendingBackfillMax"] = json!(2);
    sec["tokenCreateBackfill"] = json!(false);
    let mut e = make_env(Platform::Flap, sec);
    e.rpc.borrow_mut().block_number = Ok(200);
    // Force DB load failure every select
    let fail_logger = e.logger.clone();
    e.db.borrow_mut().select_handler = Some(Box::new(move |_q| {
        let _ = &fail_logger;
        Err(DbError::new("quote map load boom"))
    }));
    // id2 ack triggers quote backfill (fails) + sets settled=false
    open_and_ack(&mut e.c, None);
    let now = e.clock.now_ms();
    assert_eq!(e.c.quote_backfill_retry_due_at(), Some(now + 30000.0));
    assert!(e.logger.contains("TokenQuoteSet 启动回放失败(30s 后重试)"));
    let (backfilled, settled) = e.c.quote_backfill_state();
    assert!(backfilled);
    assert!(!settled);

    // Send trade for historical token (not session-created / not in quote map) -> stashed
    send_head(&mut e.c, 100, 1700000000);
    let old_tok = "0x00000000000000000000000000000000000000e1";
    send_log(&mut e.c, fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, old_tok, "0xold", "1000000000000000000", "1000000000000000000", 100, 0, "0xold1"));
    assert_eq!(e.c.tick_buffer.len(), 0);
    assert_eq!(e.c.pending_during_backfill_len(), 1);
    assert_eq!(e.c.get_stats()["pendingDuringBackfill"], 1);
    // cap=2: push 2 more -> overflow drops oldest, pendingBackfillDropped=1
    send_log(&mut e.c, fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, old_tok, "0xold", "1000000000000000000", "1000000000000000000", 100, 1, "0xold2"));
    send_log(&mut e.c, fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, old_tok, "0xold", "1000000000000000000", "1000000000000000000", 100, 2, "0xold3"));
    assert_eq!(e.c.pending_during_backfill_len(), 2);
    assert_eq!(e.c.get_stats()["pendingBackfillDropped"], 1);
    assert!(e.logger.contains("回放缺口暂存队列溢出（上限 2）"));

    // Retry backoff: pump at due -> next 60s, then 120s, then 240s, then cap 300s
    e.clock.advance(30000.0);
    e.c.pump_timers(None);
    let now2 = e.clock.now_ms();
    assert_eq!(e.c.quote_backfill_retry_due_at(), Some(now2 + 60000.0));
    e.clock.advance(60000.0);
    e.c.pump_timers(None);
    let now3 = e.clock.now_ms();
    assert_eq!(e.c.quote_backfill_retry_due_at(), Some(now3 + 120000.0));
    e.clock.advance(120000.0);
    e.c.pump_timers(None);
    let now4 = e.clock.now_ms();
    assert_eq!(e.c.quote_backfill_retry_due_at(), Some(now4 + 240000.0));
    e.clock.advance(240000.0);
    e.c.pump_timers(None);
    let now5 = e.clock.now_ms();
    assert_eq!(e.c.quote_backfill_retry_due_at(), Some(now5 + 300000.0));

    // stop while unsettled: warn + discard pending, retry timer cleared, ring cleared
    let selects_before = e.db.borrow().selects.len();
    e.c.stop(None);
    assert!(e.logger.contains("停止时 QuoteSet 回放未完成，丢弃暂存事件 2 条"));
    assert_eq!(e.c.pending_during_backfill_len(), 0);
    assert_eq!(e.c.get_stats()["pendingDuringBackfill"], 0);
    assert_eq!(e.c.ring.len(), 0);
    e.clock.advance(1_000_000.0);
    e.c.pump_timers(None);
    assert_eq!(e.db.borrow().selects.len(), selects_before);
}

#[test]
fn pending_logs_cap_block_cache_eviction_and_frame_edges() {
    let mut sec = base_section(Platform::Fourmeme);
    sec["tickBuffer"]["flushThreshold"] = json!(100000);
    let mut e = make_env(Platform::Fourmeme, sec);
    open_and_ack(&mut e.c, None);
    // 2005 logs with unknown block times (no head yet) -> pending capped to latest 2000
    for i in 1..=2005u64 {
        let tok = format!("0x{:040x}", i);
        let log = fm_trade_log(&tok, "0x00000000000000000000000000000000000000a2", "1000000000000000000", "1000000000000000000", i, 0, &format!("0xp{}", i));
        send_log(&mut e.c, log);
    }
    assert_eq!(e.c.pending_logs_len(), 2000);
    let snap = e.c.pending_logs_snapshot();
    assert_eq!(snap[0]["blockNumber"], 6.0);
    assert_eq!(snap[1999]["blockNumber"], 2005.0);
    // block time cache eviction: 605 heads -> 600 kept (smallest 1..5 evicted)
    for bn in 1..=605u64 {
        send_head(&mut e.c, bn, 1700000000 + bn);
    }
    assert_eq!(e.c.get_stats()["blockTimeCacheSize"], 600);
    assert_eq!(e.c.block_time_at(1), None);
    assert_eq!(e.c.block_time_at(5), None);
    assert_eq!(e.c.block_time_at(6), Some(1700000006));
    assert_eq!(e.c.block_time_at(605), Some(1700000605));
    // Head with non-object non-null result: no decodeFailed; null head throws (decodeFailed++)
    let before_fail = e.c.stats.decode_failed;
    let raw = json!({
        "jsonrpc": "2.0",
        "method": "eth_subscription",
        "params": {"subscription": "0xhead", "result": 5}
    })
    .to_string();
    e.c.on_ws_frame(&raw, None).unwrap();
    assert_eq!(e.c.stats.decode_failed, before_fail);
    let raw = json!({
        "jsonrpc": "2.0",
        "method": "eth_subscription",
        "params": {"subscription": "0xhead", "result": null}
    })
    .to_string();
    e.c.on_ws_frame(&raw, None).unwrap();
    assert_eq!(e.c.stats.decode_failed, before_fail + 1);
    // JSON null frame -> JS msg.id throws TypeError caught -> decodeFailed++
    e.c.on_ws_frame("null", None).unwrap();
    assert_eq!(e.c.stats.decode_failed, before_fail + 2);
    // non-object primitives/arrays do not throw
    e.c.on_ws_frame("[]", None).unwrap();
    e.c.on_ws_frame("5", None).unwrap();
}

#[test]
fn resolver_shape_breaker_reset_fifo_cache_and_empty_from_join() {
    // block cache FIFO limit 2 + empty-from coerced to null
    let shared = SharedClock::new(1000.0);
    let logger = Rc::new(RecordingLogger::new());
    let calls = Rc::new(RefCell::new(Vec::<(String, Value)>::new()));
    let c = calls.clone();
    let bdata = Rc::new(RefCell::new(0u64));
    let bd = bdata.clone();
    let providers: Vec<Box<dyn SrProvider>> = vec![fix_prov(move |method: &str, params: &Value| {
        c.borrow_mut().push((method.to_string(), params.clone()));
        if method == "eth_getBlockByNumber" {
            let bn = *bd.borrow();
            Ok(json!({"transactions": [{"hash": format!("0xtx{}", bn), "from": format!("0xfrom{}", bn)}]}))
        } else {
            Ok(Value::Null)
        }
    })];
    let mut cfg = SenderResolveConfig::default_config();
    cfg.block_cache_limit = 2.0;
    cfg.retry_limit = 0.0;
    let mut res = SenderResolver::new(cfg.clone(), EnvConfig::new(), Rc::new(shared.clone()), logger.clone(), Some(providers));
    for (i, bn) in [(1u64, 1u64), (2, 2), (3, 3)] {
        *bdata.borrow_mut() = bn;
        res.submit(i, mk_tick(&format!("0xtx{}", bn), bn as f64), "0xr", &format!("0xtx{}", bn));
        let rows = res.drain_resolved();
        assert_eq!(rows[0].row.sender_address.as_deref(), Some(format!("0xfrom{}", bn).as_str()));
        assert_eq!(res.stats.tx_from_cache_hits, 0);
    }
    assert_eq!(res.block_tx_cache.len(), 2);
    assert!(!res.block_tx_cache.contains_key(&1));
    assert!(res.block_tx_cache.contains_key(&2));
    assert!(res.block_tx_cache.contains_key(&3));

    // empty from string in block map -> coerced to null (JS `|| null`)
    let providers2: Vec<Box<dyn SrProvider>> = vec![fix_prov(|method: &str, _params: &Value| {
        if method == "eth_getBlockByNumber" {
            Ok(json!({"transactions": [{"hash": "0xemptytx", "from": ""}]}))
        } else {
            Ok(Value::Null)
        }
    })];
    let mut cfg2 = SenderResolveConfig::default_config();
    cfg2.retry_limit = 0.0;
    let mut res2 = SenderResolver::new(cfg2, EnvConfig::new(), Rc::new(shared.clone()), logger.clone(), Some(providers2));
    res2.submit(1, mk_tick("0xemptytx", 20.0), "0xr", "0xemptytx");
    let rows = res2.drain_resolved();
    assert_eq!(rows[0].row.sender_address, None);
    assert_eq!(res2.stats.sender_null, 1);

    // shape degrade streak reset on success; breaker at threshold
    let mode = Rc::new(RefCell::new("shape".to_string()));
    let m = mode.clone();
    let providers3: Vec<Box<dyn SrProvider>> = vec![fix_prov(move |method: &str, params: &Value| {
        if method != "eth_getBlockByNumber" {
            return Ok(Value::Null);
        }
        match m.borrow().as_str() {
            "shape" => Ok(json!({"transactions": ["0xhash"]})),
            "good" => {
                let bn = params.get(0).and_then(|v| v.as_str()).unwrap_or("0x0");
                let n = u64::from_str_radix(bn.trim_start_matches("0x"), 16).unwrap_or(0);
                Ok(json!({"transactions": [{"hash": format!("0xtx{}", n), "from": format!("0xF{}", n)}]}))
            }
            _ => Err("net".into()),
        }
    })];
    let mut cfg3 = SenderResolveConfig::default_config();
    cfg3.shape_breaker_threshold = 2.0;
    cfg3.shape_breaker_pause_ms = 600000.0;
    cfg3.retry_limit = 0.0;
    let mut res3 = SenderResolver::new(cfg3, EnvConfig::new(), Rc::new(shared.clone()), logger.clone(), Some(providers3));
    // shape -> streak1
    res3.submit(1, mk_tick("0xtx1", 30.0), "0xr", "0xtx1");
    let _ = res3.drain_resolved();
    assert_eq!(res3.stats.block_shape_degrades, 1);
    assert_eq!(res3.shape_degrade_streak(), 1);
    // good block 2 resets streak
    *mode.borrow_mut() = "good".into();
    res3.submit(2, mk_tick("0xtx2", 31.0), "0xr", "0xtx2");
    let _ = res3.drain_resolved();
    assert_eq!(res3.shape_degrade_streak(), 0);
    // shape block 3 -> streak1 (not breaker yet)
    *mode.borrow_mut() = "shape".into();
    res3.submit(3, mk_tick("0xtx3", 32.0), "0xr", "0xtx3");
    let _ = res3.drain_resolved();
    assert_eq!(res3.shape_degrade_streak(), 1);
    assert_eq!(res3.prefetch_paused_until(), 0.0);
    // block 4 shape hits threshold -> pause set
    res3.submit(4, mk_tick("0xtx4", 33.0), "0xr", "0xtx4");
    let _ = res3.drain_resolved();
    assert_eq!(res3.shape_degrade_streak(), 2);
    assert!(res3.prefetch_paused_until() >= 1000.0 + 600000.0);
}

type ProvFn = Rc<RefCell<Box<dyn FnMut(&str, &Value) -> Result<Value, String>>>>;

fn fix_prov<F: FnMut(&str, &Value) -> Result<Value, String> + 'static>(f: F) -> Box<dyn SrProvider> {
    Box::new(FixProv {
        host: "p".into(),
        f: Rc::new(RefCell::new(Box::new(f))),
    })
}

struct FixProv {
    host: String,
    f: ProvFn,
}
impl SrProvider for FixProv {
    fn host(&self) -> String {
        self.host.clone()
    }
    fn request(&mut self, method: &str, params: &Value) -> Result<Value, String> {
        (self.f.borrow_mut())(method, params)
    }
}

fn mk_tick(tx: &str, bn: f64) -> TickRow {
    TickRow {
        experiment_id: None,
        token_address: "0xtok".into(),
        tx_hash: tx.into(),
        log_index: 0.0,
        trade_type: "buy".into(),
        trader_address: "0x00000000000000000000000000000000000000a3".into(),
        sender_address: None,
        price_bnb: 1.0,
        price_usd: None,
        bnb_amount: 1.0,
        token_amount: 1.0,
        price_outlier: false,
        block_number: bn,
        block_time: "1970-01-01T00:00:00.000Z".into(),
        received_at: "1970-01-01T00:00:00.000Z".into(),
        platform: "fourmeme".into(),
        quote_token: None,
    }
}

#[test]
fn resolver_call_timeout_and_wss_breaker_reset_on_success() {
    // callTimeoutMs: provider advances clock beyond timeout -> Timeout counted
    let shared = SharedClock::new(5000.0);
    let logger = Rc::new(RecordingLogger::new());
    let sc = shared.clone();
    let providers: Vec<Box<dyn SrProvider>> = vec![fix_prov(move |method: &str, params: &Value| {
        sc.advance(50.0);
        if method == "eth_getBlockByNumber" {
            Ok(json!({"transactions": [{"hash": "0xtx1", "from": "0xf1"}]}))
        } else {
            let _ = params;
            Ok(json!({"from": "0xf2"}))
        }
    })];
    let mut cfg = SenderResolveConfig::default_config();
    cfg.call_timeout_ms = 20.0;
    cfg.retry_limit = 0.0;
    let mut res = SenderResolver::new(cfg, EnvConfig::new(), Rc::new(shared.clone()), logger.clone(), Some(providers));
    res.submit(1, mk_tick("0xtx1", 1.0), "0xr", "0xtx1");
    let rows = res.drain_resolved();
    // both block pull and tx fallback time out under elapsed > timeout; row NULL
    assert_eq!(rows[0].row.sender_address, None);
    assert!(res.stats.call_timeouts >= 1);
    assert_eq!(res.stats.rpc_errors, 2);
    assert_eq!(res.stats.sender_null, 1);

    // WSS breaker: two errors then success resets streak, then two errors no cooldown
    let shared2 = SharedClock::new(1000.0);
    let logger2 = Rc::new(RecordingLogger::new());
    let mut cfg2 = SenderResolveConfig::default_config();
    cfg2.wss_error_breaker_threshold = 3.0;
    cfg2.wss_cooldown_ms = 600000.0;
    cfg2.retry_limit = 0.0;
    let mut res2 = SenderResolver::new(cfg2, EnvConfig::new(), Rc::new(shared2.clone()), logger2.clone(), None);
    let state = Rc::new(RefCell::new("err".to_string()));
    let s = state.clone();
    let calls = Rc::new(RefCell::new(0usize));
    let c2 = calls.clone();
    struct WssF(Rc<RefCell<String>>, Rc<RefCell<usize>>);
    impl WssRpcFn for WssF {
        fn call(&mut self, _m: &str, _p: &[Value], _t: f64) -> Result<Value, String> {
            *self.1.borrow_mut() += 1;
            if self.0.borrow().as_str() == "err" {
                Err("wss boom".into())
            } else {
                Ok(json!({"result": {"from": "0xuser"}}))
            }
        }
    }
    res2.attach_wss(Box::new(WssF(s, c2)));
    for i in 0..2 {
        res2.submit(10 + i, mk_tick(&format!("0xw{}", i), f64::NAN), "0xr", &format!("0xw{}", i));
        let _ = res2.drain_resolved();
    }
    assert_eq!(res2.wss_state(), (2, 0.0));
    *state.borrow_mut() = "ok".into();
    res2.submit(20, mk_tick("0xok", f64::NAN), "0xr", "0xok");
    let rows = res2.drain_resolved();
    assert_eq!(rows[0].row.sender_address.as_deref(), Some("0xuser"));
    assert_eq!(res2.wss_state(), (0, 0.0));
    *state.borrow_mut() = "err".into();
    for i in 0..2 {
        res2.submit(30 + i, mk_tick(&format!("0xw{}", 10 + i), f64::NAN), "0xr", &format!("0xw{}", 10 + i));
        let _ = res2.drain_resolved();
    }
    assert_eq!(res2.stats.wss_cooldowns, 0);
    assert_eq!(res2.wss_state().0, 2);
}

#[test]
fn writer_prestart_and_poststop_lifecycle_and_config_types() {
    let logger = Rc::new(RecordingLogger::new());
    let mut db = MockDb::new();
    let mut w = WssEventWriter::new(WssEventWriterConfig::from_json(Some(&json!({
        "eventRetryMs": "500",
        "eventAlertThresholdRows": "1",
        "eventAlertReAlertMs": "1000"
    }))));
    assert_eq!(w.cfg.event_retry_ms, 500.0);
    assert_eq!(w.cfg.event_alert_threshold_rows, 1.0);
    // enqueue before start: _supabase null -> write throws -> queued
    w.enqueue("token_create", "fourmeme", &json!({"token": "0xs", "blockTimeMs": 1700000000000.0}), Some(&mut db), 1000.0, logger.as_ref());
    assert_eq!(w.queue.len(), 1);
    assert_eq!(w.stats.events_written, 0);
    assert_eq!(w.stats.queue_alerts, 0); // strict > threshold (1 > 1 false)
    assert_eq!(db.inserts.len(), 0);
    // flush before start fails all rows and keeps them
    w.flush(&mut db, 1000.0, logger.as_ref());
    assert_eq!(w.queue.len(), 1);
    assert_eq!(w.stats.events_failed, 1);
    assert_eq!(db.inserts.len(), 0);
    // start + timer pump flushes queued row
    w.start(logger.as_ref(), 1000.0);
    w.pump_timers(1500.0, &mut db, logger.as_ref());
    assert_eq!(w.queue.len(), 0);
    assert_eq!(w.stats.events_written, 1);
    assert_eq!(db.inserts.len(), 1);
    // stop idempotent; enqueue after stop still attempts write (_supabase retained)
    w.stop(&mut db, 1600.0, logger.as_ref());
    w.stop(&mut db, 1600.0, logger.as_ref());
    w.enqueue("graduation", "flap", &json!({"token": "0xg"}), Some(&mut db), 1700.0, logger.as_ref());
    assert_eq!(w.stats.events_written, 2);
    assert_eq!(db.inserts.len(), 2);
    // after stop failure still queued (no automatic flush)
    db.insert_error = Some(DbError::new("db boom"));
    w.enqueue("graduation", "flap", &json!({"token": "0xg2"}), Some(&mut db), 1800.0, logger.as_ref());
    assert_eq!(w.queue.len(), 1);
}

#[test]
fn writer_alert_threshold_strict_greater_and_requeue_order() {
    let logger = Rc::new(RecordingLogger::new());
    let cfg = WssEventWriterConfig {
        event_retry_ms: 1000.0,
        event_alert_threshold_rows: 2.0,
        event_alert_re_alert_ms: 500.0,
    };
    let mut w = WssEventWriter::new(cfg);
    let mut db = MockDb::new();
    w.start(logger.as_ref(), 0.0);
    db.insert_error = Some(DbError::new("boom"));
    for i in 0..2 {
        w.enqueue("token_create", "fourmeme", &json!({"token": format!("0x{}", i)}), Some(&mut db), 100.0, logger.as_ref());
    }
    // len == 2 == threshold -> no alert (strict >)
    assert_eq!(w.stats.queue_alerts, 0);
    w.enqueue("token_create", "fourmeme", &json!({"token": "0x2"}), Some(&mut db), 200.0, logger.as_ref());
    assert_eq!(w.stats.queue_alerts, 1);
    // throttled within 500ms even if len grows
    w.enqueue("token_create", "fourmeme", &json!({"token": "0x3"}), Some(&mut db), 300.0, logger.as_ref());
    assert_eq!(w.stats.queue_alerts, 1);
    // at +500ms re-alert
    w.enqueue("token_create", "fourmeme", &json!({"token": "0x4"}), Some(&mut db), 700.0, logger.as_ref());
    assert_eq!(w.stats.queue_alerts, 2);
    assert_eq!(w.stats.queue_peak, 5);
}

#[test]
fn cli_platform_order_and_readback_no_dedupe() {
    // -platforms order "flap,fourmeme" still runs FM rows first then FL (JS if-order)
    let argv: Vec<String> = ["--from-block", "1", "--to-block", "2", "--platforms", "flap,fourmeme"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let parsed = parse_args(&argv).unwrap();
    assert_eq!(parsed.platforms.len(), 2);
    let tok = "0x00000000000000000000000000000000000000f1";
    let fm = RawLog {
        address: "0x5c952063c7fc8610ffdb798152d69f0b9550762b".into(),
        topics: vec![FM_TOKEN_CREATE_TOPIC0.into()],
        data: fm_create_data(tok, "FM", "1000000000000000000000000000"),
        block_number: Some("0x1".into()),
        log_index: Some("0x0".into()),
        transaction_hash: "0xta".into(),
    };
    let fl = RawLog {
        address: "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0".into(),
        topics: vec![FL_TOKEN_CREATED_TOPIC0.into()],
        data: fl_create_data(tok, "FL", "1700000000", "1"),
        block_number: Some("0x1".into()),
        log_index: Some("0x1".into()),
        transaction_hash: "0xtb".into(),
    };
    let mut rpc = MockRpc::new();
    rpc.block_number = Ok(2);
    rpc.logs.push_back(Ok(vec![fm]));
    rpc.logs.push_back(Ok(vec![fl]));
    rpc.block_ts.insert(1, Ok(Some(1700000000.0)));
    let mut db = MockDb::new();
    // two dedupe selects (FM then FL) empty, then one readback select
    db.select_queue.push_back(Ok(vec![]));
    db.select_queue.push_back(Ok(vec![]));
    db.select_queue.push_back(Ok(vec![json!({"token_address": tok})]));
    let logger = Rc::new(RecordingLogger::new());
    let out = run_backfill_cli(&parsed, &mut rpc, &mut db, &EnvConfig::new(), logger.as_ref()).unwrap_or_else(|e| panic!("{}", e));
    assert_eq!(out.head, 2);
    assert_eq!(out.rows.len(), 2);
    assert_eq!(out.rows[0]["platform"], "fourmeme");
    assert_eq!(out.rows[1]["platform"], "flap");
    assert_eq!(out.summaries.len(), 2);
    // readback addrs not deduped: same token twice -> In filter has 2 values
    let last_sel = db.selects.last().unwrap();
    let in_len = last_sel
        .filters
        .iter()
        .find_map(|f| match f {
            DbFilter::In(c, v) if c == "token_address" => Some(v.len()),
            _ => None,
        })
        .unwrap();
    assert_eq!(in_len, 2);
    assert_eq!(out.readback, 1);
    // insert error prefix and readback error prefix
    let mut db2 = MockDb::new();
    db2.insert_error = Some(DbError::new("write boom"));
    let mut rpc2 = MockRpc::new();
    rpc2.block_number = Ok(2);
    rpc2.logs.push_back(Ok(vec![fm_log_cli(tok)]));
    rpc2.block_ts.insert(1, Ok(Some(1700000000.0)));
    db2.select_queue.push_back(Ok(vec![]));
    let argv_fm: Vec<String> = ["--from-block", "1", "--to-block", "2", "--platforms", "fourmeme"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let parsed_fm = parse_args(&argv_fm).unwrap();
    let err = run_backfill_cli(&parsed_fm, &mut rpc2, &mut db2, &EnvConfig::new(), logger.as_ref()).unwrap_err();
    assert!(err.contains("wss_events 写入失败: write boom"), "{}", err);
}

fn fm_log_cli(tok: &str) -> RawLog {
    RawLog {
        address: "0x5c952063c7fc8610ffdb798152d69f0b9550762b".into(),
        topics: vec![FM_TOKEN_CREATE_TOPIC0.into()],
        data: fm_create_data(tok, "FM", "1000000000000000000000000000"),
        block_number: Some("0x1".into()),
        log_index: Some("0x0".into()),
        transaction_hash: "0xta".into(),
    }
}

#[test]
fn cli_parse_js_error_messages_and_platforms() {
    let e = parse_args(&[]).unwrap_err();
    assert!(e.contains("用法:"));
    let e = parse_args(&["--from-block", "-1", "--to-block", "2"]
        .iter()
        .map(|s| s.to_string())
        .collect::<Vec<_>>())
    .unwrap_err();
    assert!(e.contains("FATAL --from-block/--to-block 非法: -1 ~ 2"));
    let e = parse_args(&["--from-block", "5", "--to-block", "2"]
        .iter()
        .map(|s| s.to_string())
        .collect::<Vec<_>>())
    .unwrap_err();
    assert!(e.contains("FATAL --from-block/--to-block 非法: 5 ~ 2"));
    let e = parse_args(&["--from-block", "1", "--to-block", "2", "--platforms", "flap,gang"]
        .iter()
        .map(|s| s.to_string())
        .collect::<Vec<_>>())
    .unwrap_err();
    assert!(e.contains("FATAL 未知平台: gang（仅支持 fourmeme/flap）"));
    // duplicate platforms allowed in args; execution runs each platform block once
    let p = parse_args(&["--from-block", "1", "--to-block", "2", "--platforms", "flap,flap"]
        .iter()
        .map(|s| s.to_string())
        .collect::<Vec<_>>())
    .unwrap();
    assert_eq!(p.platforms.len(), 2);
}

#[test]
fn config_and_ankr_edges_and_quote_rate_v3_selection() {
    // ankr key length boundary 19 vs 20
    let env19 = EnvConfig::from_pairs(&[("ANKR_API_KEY", "1234567890123456789")]);
    assert_eq!(resolve_ankr_http_from_env(&env19), None);
    let env20 = EnvConfig::from_pairs(&[("ANKR_API_KEY", "12345678901234567890")]);
    assert_eq!(
        resolve_ankr_http_from_env(&env20).as_deref(),
        Some("https://rpc.ankr.com/bsc/12345678901234567890")
    );
    // env ANKR_WS_URL tail wins over API key if >=20
    let env_both = EnvConfig::from_pairs(&[
        ("ANKR_WS_URL", "wss://rpc.ankr.com/bsc/ws/aaaaaaaaaaaaaaaaaaaa"),
        ("ANKR_API_KEY", "bbbbbbbbbbbbbbbbbbbb"),
    ]);
    assert_eq!(
        resolve_ankr_http_from_env(&env_both).as_deref(),
        Some("https://rpc.ankr.com/bsc/aaaaaaaaaaaaaaaaaaaa")
    );
    // explicit endpoint map when endpointFrom != env; empty -> null
    assert_eq!(
        resolve_ws_url(Some("env"), None, &env19),
        Some("wss://rpc.ankr.com/bsc/ws/1234567890123456789".to_string())
    );
    assert_eq!(resolve_ws_url(Some("config"), Some("wss://x"), &env19), Some("wss://x".into()));
    assert_eq!(resolve_ws_url(Some("config"), Some(""), &env19), None);
    // senderResolve empty rpcUrls -> default, non-array -> default
    let c = SenderResolveConfig::from_json(Some(&json!({"rpcUrls": [], "routerEventMap": 0})));
    assert_eq!(c.resolve_rpc_urls(&EnvConfig::new()).unwrap().len(), 5);
    assert!(c.router_event_map);
    // dryRun only === true
    let cfg = CollectorConfig::from_section(Platform::Fourmeme, &json!({"dryRun": 1}), &EnvConfig::new()).unwrap();
    assert!(!cfg.dry_run);
    let cfg = CollectorConfig::from_section(Platform::Fourmeme, &json!({"dryRun": true}), &EnvConfig::new()).unwrap();
    assert!(cfg.dry_run);
    // wss guard defaults
    let (down, heal) = wss_guard_defaults(&json!({}));
    assert_eq!((down, heal), (900000.0, 300000.0));
    let (down, heal) = wss_guard_defaults(&json!({"wssDownGuardMs": 0, "downGuardSelfHealMs": 100}));
    assert_eq!((down, heal), (0.0, 100.0));

    // V3 pool selection: zero-liquidity ignored, deepest pool wins (stable on tie)
    let mut rpc = MockRpc::new();
    let q = "0xquote";
    let other = WBNB_BSC;
    rpc.pools.insert((q.into(), other.into(), 100), Some("0xp100".into()));
    rpc.liquidity.insert("0xp100".into(), "0".into());
    rpc.pools.insert((q.into(), other.into(), 500), Some("0xp500".into()));
    rpc.liquidity.insert("0xp500".into(), "100".into());
    rpc.pools.insert((q.into(), other.into(), 2500), Some("0xp2500".into()));
    rpc.liquidity.insert("0xp2500".into(), "50".into());
    rpc.decimals.insert(q.into(), 18.0);
    let sqrtp = "112045541949572279837463876454";
    rpc.slot0.insert(
        "0xp500".into(),
        V3Slot0 {
            sqrt_price_x96: sqrtp.into(),
            token0: q.into(),
        },
    );
    rpc.slot0.insert(
        "0xp2500".into(),
        V3Slot0 {
            sqrt_price_x96: sqrtp.into(),
            token0: q.into(),
        },
    );
    let mut cache = IndexMap::new();
    let mut dust = 0i64;
    let logger = RecordingLogger::new();
    let rate = fetch_quote_rate_from_rpc(
        Platform::Fourmeme,
        &mut rpc,
        &mut cache,
        q,
        0.0,
        0.01,
        &mut dust,
        &logger,
    )
    .unwrap();
    let rate = rate.unwrap();
    assert!((rate - 2.0000000000000004).abs() < 1e-12);
    // WBNB special case is case-sensitive (Q3 accepted-replicate):
    // exact mixed-case constant -> 1 without any RPC; lowercased quote does not hit it.
    let mut rpc2 = MockRpc::new();
    let mut cache2 = IndexMap::new();
    let mut dust2 = 0i64;
    let r_mixed = fetch_quote_rate_from_rpc(
        Platform::Fourmeme,
        &mut rpc2,
        &mut cache2,
        WBNB_BSC,
        0.0,
        0.01,
        &mut dust2,
        &logger,
    )
    .unwrap();
    assert_eq!(r_mixed, Some(1.0));
    let lower = WBNB_BSC.to_lowercase();
    let r_lower = fetch_quote_rate_from_rpc(
        Platform::Fourmeme,
        &mut rpc2,
        &mut cache2,
        &lower,
        0.0,
        0.01,
        &mut dust2,
        &logger,
    )
    .unwrap();
    // No V2/V3/multihop canned -> None (not 1)
    assert_eq!(r_lower, None);
    // FL bnbUsd=0 returns None early without multihop; FM continues multihop
    let mut rpc3 = MockRpc::new();
    rpc3.amounts_out.push_back(Ok(vec!["1000000000000000000".to_string(), "500000000000000000".to_string()]));
    rpc3.decimals.insert(q.into(), 18.0);
    let mut cache3 = IndexMap::new();
    let mut dust3 = 0i64;
    let fm_rate = fetch_quote_rate_from_rpc(Platform::Fourmeme, &mut rpc3, &mut cache3, q, 0.0, 0.01, &mut dust3, &logger).unwrap();
    assert_eq!(fm_rate, Some(0.5));
    let mut rpc4 = MockRpc::new();
    rpc4.decimals.insert(q.into(), 18.0);
    let mut cache4 = IndexMap::new();
    let mut dust4 = 0i64;
    let fl_rate = fetch_quote_rate_from_rpc(Platform::Flap, &mut rpc4, &mut cache4, q, 0.0, 0.01, &mut dust4, &logger).unwrap();
    assert_eq!(fl_rate, None);
    assert!(rpc4.amounts_out.is_empty());
}

#[test]
fn event_decode_edges_and_router_sentinel() {
    // FM malformed data variants all Err
    for bad in ["0x", "0x0", "0xzz", "0x1234"] {
        assert!(decode_fm_trade(bad).is_err(), "bad={}", bad);
        assert!(parse_fm_token_create_info(bad, 1.0, 2.0, None).is_err());
        assert!(decode_fm_liq(bad).is_err());
        assert!(decode_fm_trade_stop(bad).is_err());
        assert!(decode_fl_trade(bad).is_err());
        assert!(decode_fl_launch(bad).is_err());
        assert!(decode_fl_quote_set(bad).is_err());
        assert!(parse_fl_token_created_info(bad, 1.0, 2.0, None).is_err());
    }
    // FM TokenCreate txHash omitted when None; requestId string; totalSupply formatted
    let tok = "0x00000000000000000000000000000000000000aa";
    let data = fm_create_data(tok, "SYM", "1000000000000000000000000000");
    let info = parse_fm_token_create_info(&data, 12.0, 34.0, None).unwrap();
    assert!(!info.as_object().unwrap().contains_key("txHash"));
    assert_eq!(info["requestId"], "7");
    assert_eq!(info["totalSupply"], 1e9);
    assert_eq!(info["token"], tok);
    assert_eq!(info["creator"], "0x1111111111111111111111111111111111111111");
    let info2 = parse_fm_token_create_info(&data, 12.0, 34.0, Some("0xMiXeD")).unwrap();
    assert_eq!(info2["txHash"], "0xMiXeD");
    // FL TokenCreated taxToken suffix 7777, eventTsSec, nonce string, meta
    let tok7 = "0x0000000000000000000000000000000000007777";
    let data_fl = fl_create_data(tok7, "TAX", "1700000000", "9");
    let finfo = parse_fl_token_created_info(&data_fl, 5.0, 6000.0, Some("0xtx")).unwrap();
    assert_eq!(finfo["taxToken"], true);
    assert_eq!(finfo["eventTsSec"], 1700000000.0);
    assert_eq!(finfo["nonce"], "9");
    assert_eq!(finfo["meta"], "ipfs://meta");
    assert_eq!(finfo["token"], tok7);
    // Router events: 0xEeee sentinel excluded, candidate word3 used for d36b
    let eeee = format!("0x{}", "e".repeat(40));
    let pad_e = format!("{:0>64}", "e".repeat(40));
    let pad_user = format!("{:0>64}", format!("0x{}", "ab".repeat(20)).trim_start_matches("0x"));
    let data = format!("0x{}{}{}{}", pad_e, "11".repeat(32), "22".repeat(32), pad_user);
    let log = json!({
        "address": RD36B_ROUTER_ADDRESS.to_uppercase().replace("0X", "0x"),
        "topics": [ANON_SWAP_TOPIC0],
        "transactionHash": "0xABC",
        "data": data
    });
    let r = extract_router_event_users(&log).unwrap().unwrap();
    assert_eq!(r.tx_hash, "0xabc");
    assert_eq!(r.users, vec![format!("0x{}", "ab".repeat(20))]);
    assert_ne!(r.users[0], eeee);
    // topics slot short string (<26) yields "0x"
    let l = json!({
        "address": GMGN_ROUTER_ADDRESS,
        "topics": [ROUTER_SWAP_TOPIC0, "0x12"],
        "transactionHash": "0x1"
    });
    let r = extract_router_event_users(&l).unwrap().unwrap();
    assert_eq!(r.users, vec!["0x".to_string()]);
    // non-string truthy transactionHash with users -> TypeError
    let pad_aa_word = format!("{:0>64}", "aa".repeat(20));
    let l = json!({
        "address": GMGN_ROUTER_ADDRESS,
        "topics": [ROUTER_SWAP_TOPIC0, format!("0x{}", pad_aa_word)],
        "transactionHash": 123
    });
    let e = extract_router_event_users(&l).unwrap_err();
    assert_eq!(e.name(), "TypeError");
    // missing address -> null (even if address would be unknown)
    let l = json!({"topics": [ROUTER_SWAP_TOPIC0], "transactionHash": "0x1", "address": ""});
    assert!(extract_router_event_users(&l).unwrap().is_none());
}

#[test]
fn collector_stop_drains_resolver_rows_before_flush() {
    let mut sec = base_section(Platform::Fourmeme);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e = make_env(Platform::Fourmeme, sec);
    e.rpc.borrow_mut().block_number = Ok(0);
    e.rpc.borrow_mut().push_helper(
        "0x00000000000000000000000000000000000000a1",
        Ok(HelperTokenInfo {
            token_manager: "0xtm".into(),
            quote: ZERO_ADDRESS.into(),
            ..Default::default()
        }),
    );
    let mut cfg = SenderResolveConfig::default_config();
    cfg.concurrency = 0.0;
    cfg.retry_limit = 0.0;
    let mut res = SenderResolver::new(
        cfg,
        EnvConfig::new(),
        Rc::new(e.clock.clone()),
        e.logger.clone(),
        None,
    );
    open_and_ack(&mut e.c, Some(&mut res));
    send_head(&mut e.c, 100, 1700000000);
    let tok = "0x00000000000000000000000000000000000000a1";
    send_log_r(&mut e.c, Some(&mut res), fm_trade_log(tok, "0x00000000000000000000000000000000000000a3", "2000000000000000000", "1000000000000000000", 100, 0, "0xh1"));
    assert_eq!(e.c.tick_buffer.len(), 0);
    // engine order: resolver.stop() queues resolved rows; collector.stop drains them via resolver arg
    res.stop();
    assert_eq!(e.c.tick_buffer.len(), 0);
    e.c.stop(Some(&mut res));
    assert_eq!(e.c.tick_buffer.len(), 0);
    assert_eq!(e.factor.borrow().wallet_ticks.len(), 1);
    let db = e.db.borrow();
    assert_eq!(db.upserts.len(), 1);
    assert_eq!(db.upserts[0].1[0]["sender_address"], Value::Null);
    assert_eq!(db.upserts[0].1[0]["experiment_id"], Value::Null);
}

#[test]
fn backfill_missing_block_number_and_decode_failure_and_blockshape() {
    // RawLog missing blockNumber: JS Number(undefined)=NaN -> decodeFailed; blockTs 0 must not rescue
    let tok = "0x00000000000000000000000000000000000000b1";
    let raw = RawLog {
        address: "0x5c952063c7fc8610ffdb798152d69f0b9550762b".into(),
        topics: vec![FM_TOKEN_CREATE_TOPIC0.into()],
        data: fm_create_data(tok, "NB", "1000000000000000000000000000"),
        block_number: None,
        log_index: Some("0x0".into()),
        transaction_hash: "0xnb".into(),
    };
    let mut rpc = MockRpc::new();
    rpc.block_number = Ok(10);
    rpc.logs.push_back(Ok(vec![raw]));
    let mut db = MockDb::new();
    let mut cb = RecordingCallbacks {
        enable_backfill: true,
        ..Default::default()
    };
    let logger = RecordingLogger::new();
    let mut decode = |log_like: &Value, btm: f64| -> Result<Option<Value>, String> {
        let data = log_like.get("data").and_then(|v| v.as_str()).unwrap_or("0x");
        let bn = parse_int_hex(log_like.get("blockNumber"));
        let tx = log_like.get("transactionHash").and_then(|v| v.as_str());
        parse_fm_token_create_info(data, bn, btm, tx).map(Some)
    };
    let opts = BackfillOpts {
        platform: "fourmeme".into(),
        module_name: "m".into(),
        addresses: vec!["0x5c952063c7fc8610ffdb798152d69f0b9550762b".into()],
        topic0: FM_TOKEN_CREATE_TOPIC0.into(),
        decode_log: &mut decode,
        callbacks: &mut cb,
        logger: &logger,
        config: BackfillConfig {
            enabled: true,
            max_blocks: 100.0,
            overlap_blocks: 0.0,
            chunk_blocks: 100.0,
            rpc_url: None,
        },
        rpc: Some(&mut rpc),
        db: Some(&mut db),
        dry_run: false,
        range_override: Some(json!({"fromBlock": 1, "toBlock": 5})),
    };
    let summary = backfill_missed_token_creates(opts).unwrap();
    assert_eq!(summary["logs"], 1);
    assert_eq!(summary["decodeFailed"], 1);
    assert_eq!(summary["decoded"], 0);
    assert_eq!(cb.backfill.len(), 0);

    // getBlock failure after 3 attempts -> Err
    let raw2 = RawLog {
        address: "0x5c952063c7fc8610ffdb798152d69f0b9550762b".into(),
        topics: vec![FM_TOKEN_CREATE_TOPIC0.into()],
        data: fm_create_data(tok, "GB", "1000000000000000000000000000"),
        block_number: Some("0x2".into()),
        log_index: Some("0x0".into()),
        transaction_hash: "0xgb".into(),
    };
    let mut rpc2 = MockRpc::new();
    rpc2.logs.push_back(Ok(vec![raw2]));
    rpc2.block_ts.insert(2, Err("block boom".into()));
    let mut db2 = MockDb::new();
    let mut cb2 = RecordingCallbacks {
        enable_backfill: true,
        ..Default::default()
    };
    let mut decode2 = |_l: &Value, _btm: f64| -> Result<Option<Value>, String> { Ok(None) };
    let opts2 = BackfillOpts {
        platform: "fourmeme".into(),
        module_name: "m".into(),
        addresses: vec!["0x5c952063c7fc8610ffdb798152d69f0b9550762b".into()],
        topic0: FM_TOKEN_CREATE_TOPIC0.into(),
        decode_log: &mut decode2,
        callbacks: &mut cb2,
        logger: &logger,
        config: BackfillConfig::defaults(),
        rpc: Some(&mut rpc2),
        db: Some(&mut db2),
        dry_run: false,
        range_override: Some(json!({"fromBlock": 1, "toBlock": 5})),
    };
    let err = backfill_missed_token_creates(opts2).unwrap_err();
    assert!(err.contains("getBlock 2 失败: block boom"), "{}", err);
    // getLogs 3 failures -> error and no callbacks/writes
    let mut rpc3 = MockRpc::new();
    rpc3.logs.push_back(Err("a".into()));
    rpc3.logs.push_back(Err("b".into()));
    rpc3.logs.push_back(Err("c".into()));
    let mut db3 = MockDb::new();
    let mut cb3 = RecordingCallbacks {
        enable_backfill: true,
        ..Default::default()
    };
    let mut decode3 = |_l: &Value, _btm: f64| -> Result<Option<Value>, String> { Ok(None) };
    let opts3 = BackfillOpts {
        platform: "fourmeme".into(),
        module_name: "m".into(),
        addresses: vec!["0x5c952063c7fc8610ffdb798152d69f0b9550762b".into()],
        topic0: FM_TOKEN_CREATE_TOPIC0.into(),
        decode_log: &mut decode3,
        callbacks: &mut cb3,
        logger: &logger,
        config: BackfillConfig::defaults(),
        rpc: Some(&mut rpc3),
        db: Some(&mut db3),
        dry_run: false,
        range_override: Some(json!({"fromBlock": 1, "toBlock": 5})),
    };
    let err = backfill_missed_token_creates(opts3).unwrap_err();
    assert!(err.contains("getLogs 1-5 失败: c"), "{}", err);
    assert_eq!(cb3.backfill.len(), 0);
    assert_eq!(db3.selects.len(), 0);
}

#[test]
fn resolver_path_invariants_and_router_event_map_toggle() {
    // Router map hit, txFrom cache hit, block join, lag, network error, tx fallback, null
    let shared = SharedClock::new(1000.0);
    let logger = Rc::new(RecordingLogger::new());
    let mode = Rc::new(RefCell::new("ok".to_string()));
    let m = mode.clone();
    let txmode = Rc::new(RefCell::new("miss".to_string()));
    let tm = txmode.clone();
    let providers: Vec<Box<dyn SrProvider>> = vec![fix_prov(move |method: &str, params: &Value| {
        if method == "eth_getBlockByNumber" {
            let bn = params
                .get(0)
                .and_then(|v| v.as_str())
                .and_then(|s| u64::from_str_radix(s.trim_start_matches("0x"), 16).ok())
                .unwrap_or(0);
            match m.borrow().as_str() {
                "ok" => Ok(json!({"transactions": [
                    {"hash": format!("0xjoin{}", bn), "from": format!("0xFROM{}", bn)},
                    {"hash": format!("0xcache{}", bn), "from": format!("0xCACHE{}", bn)}
                ]})),
                "lag" => Ok(Value::Null),
                "net" => Err("net down".into()),
                _ => Err("unexpected".into()),
            }
        } else if method == "eth_getTransactionByHash" {
            match tm.borrow().as_str() {
                "hit" => Ok(json!({"from": "0xFALLBACK"})),
                _ => Ok(Value::Null),
            }
        } else {
            Err("unexpected".into())
        }
    })];
    let mut cfg = SenderResolveConfig::default_config();
    cfg.retry_limit = 0.0;
    let mut res = SenderResolver::new(cfg, EnvConfig::new(), Rc::new(shared.clone()), logger.clone(), Some(providers));
    res.set_router_event_user("0xroute", "0xUSER");
    // 1 router hit
    res.submit(1, mk_tick("0xroute", 5.0), "0xr", "0xroute");
    let rows = res.drain_resolved();
    assert_eq!(rows[0].row.sender_address.as_deref(), Some("0xuser"));
    // 2 block join for block 5 (tx lower join5)
    res.submit(2, mk_tick("0xjoin5", 5.0), "0xr", "0xjoin5");
    let rows = res.drain_resolved();
    assert_eq!(rows[0].row.sender_address.as_deref(), Some("0xfrom5"));
    // 3 txFrom cache hit via second row same tx
    res.submit(3, mk_tick("0xjoin5", 5.0), "0xr", "0xjoin5");
    let rows = res.drain_resolved();
    assert_eq!(rows[0].row.sender_address.as_deref(), Some("0xfrom5"));
    assert_eq!(res.stats.tx_from_cache_hits, 1);
    // 4 lag -> blockNotFound -> tx fallback miss -> senderNull (router check miss)
    *mode.borrow_mut() = "lag".into();
    res.submit(4, mk_tick("0xlagtx", 6.0), "0xr", "0xlagtx");
    let rows = res.drain_resolved();
    assert_eq!(rows[0].row.sender_address, None);
    assert_eq!(res.stats.block_not_found, 1);
    // 5 network error -> rpcErrors, then tx fallback hit
    *mode.borrow_mut() = "net".into();
    *txmode.borrow_mut() = "hit".into();
    res.submit(5, mk_tick("0xnewtx", 7.0), "0xr", "0xnewtx");
    let rows = res.drain_resolved();
    assert_eq!(rows[0].row.sender_address.as_deref(), Some("0xfallback"));
    assert_eq!(res.stats.rpc_errors, 1);
    // path invariant: resolved rows == sum of path counts
    let s = &res.stats;
    let paths = s.eoa_fast
        + s.router_map_hits
        + s.tx_from_cache_hits
        + s.wss_tx_resolved
        + s.block_join_rows
        + s.tx_from_resolved
        + s.router_map_late_hits
        + s.router_map_retry_hits
        + s.sender_null
        + s.backlog_overflow;
    assert_eq!(paths, 5, "stats={:?}", s);
    // routerEventMapEnabled toggle
    let mut cfg2 = SenderResolveConfig::default_config();
    cfg2.router_event_map = false;
    let r2 = SenderResolver::new(cfg2, EnvConfig::new(), Rc::new(shared.clone()), logger.clone(), None);
    assert!(!r2.router_event_map_enabled());
}

// ── B8: resumable quote fetch state machine across V2/V3/multihop ──────

#[derive(Default)]
struct ScriptQuoteRpc {
    pairs: std::collections::VecDeque<Result<Option<String>, String>>,
    reserves: std::collections::VecDeque<Result<(String, String), String>>,
    token0s: std::collections::VecDeque<Result<String, String>>,
    pools: std::collections::VecDeque<Result<Option<String>, String>>,
    liqs: std::collections::VecDeque<Result<String, String>>,
    slots: std::collections::VecDeque<Result<V3Slot0, String>>,
    decs: std::collections::VecDeque<Result<f64, String>>,
    amounts: std::collections::VecDeque<Result<Vec<String>, String>>,
    calls: Vec<String>,
}

impl ChainRpc for ScriptQuoteRpc {
    fn helper_get_token_info(
        &mut self,
        _token: &str,
        _block_tag: Option<u64>,
    ) -> Result<HelperTokenInfo, String> {
        Err("unused".into())
    }
    fn tm2_token_infos(&mut self, _token: &str) -> Result<Tm2TokenInfo, String> {
        Err("unused".into())
    }
    fn factory_get_pair(&mut self, _token_a: &str, _token_b: &str) -> Result<Option<String>, String> {
        self.calls.push("getPair".into());
        self.pairs.pop_front().unwrap_or_else(|| Err("no scripted getPair".into()))
    }
    fn pair_reserves(&mut self, _pair: &str) -> Result<(String, String), String> {
        self.calls.push("getReserves".into());
        self.reserves.pop_front().unwrap_or_else(|| Err("no scripted reserves".into()))
    }
    fn pair_token0(&mut self, _pair: &str) -> Result<String, String> {
        self.calls.push("token0".into());
        self.token0s.pop_front().unwrap_or_else(|| Err("no scripted token0".into()))
    }
    fn v3_factory_get_pool(
        &mut self,
        _token_a: &str,
        _token_b: &str,
        _fee: u32,
    ) -> Result<Option<String>, String> {
        self.calls.push("getPool".into());
        self.pools.pop_front().unwrap_or_else(|| Err("no scripted getPool".into()))
    }
    fn v3_liquidity(&mut self, _pool: &str) -> Result<String, String> {
        self.calls.push("liquidity".into());
        self.liqs.pop_front().unwrap_or_else(|| Err("no scripted liquidity".into()))
    }
    fn v3_slot0_token0(&mut self, _pool: &str) -> Result<V3Slot0, String> {
        self.calls.push("slot0".into());
        self.slots.pop_front().unwrap_or_else(|| Err("no scripted slot0".into()))
    }
    fn erc20_decimals(&mut self, _token: &str) -> Result<f64, String> {
        self.calls.push("decimals".into());
        self.decs.pop_front().unwrap_or_else(|| Err("no scripted decimals".into()))
    }
    fn router_get_amounts_out(
        &mut self,
        _amount_in: &str,
        _path: &[String],
    ) -> Result<Vec<String>, String> {
        self.calls.push("getAmountsOut".into());
        self.amounts.pop_front().unwrap_or_else(|| Err("no scripted amounts".into()))
    }
    fn get_block_number(&mut self) -> Result<u64, String> {
        Err("unused".into())
    }
    fn get_logs(
        &mut self,
        _addresses: &[String],
        _from_block: u64,
        _to_block: u64,
        _topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        Err("unused".into())
    }
    fn get_block_timestamp_sec(&mut self, _block: u64) -> Result<Option<f64>, String> {
        Err("unused".into())
    }
}

fn expect_quote_deferred(
    p: QuoteFetchProgress,
    key: &str,
) -> QuoteFetchState {
    match p {
        QuoteFetchProgress::Deferred { key: k, state } => {
            assert_eq!(k, key);
            state
        }
        QuoteFetchProgress::Done(other) => {
            panic!("expected deferred {}, got Done({:?})", key, other)
        }
    }
}

#[test]
fn deferred_quote_fetch_state_machine_v2_v3_multihop_and_reject() {
    let quote = "0x55d398326f99059ff775485246999027b3197955";
    let pair = "0x000000000000000000000000000000000000d001";
    let logger = RecordingLogger::new();
    let mut dust = 0i64;

    // V2: getPair -> getReserves -> token0 -> decimals, each deferred.
    {
        let mut rpc = ScriptQuoteRpc::default();
        rpc.pairs.push_back(Err("__deferred__:p".into()));
        rpc.reserves.push_back(Err("__deferred__:r".into()));
        rpc.token0s.push_back(Err("__deferred__:t".into()));
        rpc.decs.push_back(Err("__deferred__:d".into()));
        let mut cache = IndexMap::new();
        let state = expect_quote_deferred(
            quote_fetch_begin(
                Platform::Fourmeme,
                &mut rpc,
                &mut cache,
                quote,
                500.0,
                0.01,
                &mut dust,
                &logger,
            ),
            "p",
        );
        let state = expect_quote_deferred(
            quote_fetch_resume(
                state,
                Some(Ok(json!(pair))),
                &mut rpc,
                &mut cache,
                &mut dust,
                &logger,
            ),
            "r",
        );
        let state = expect_quote_deferred(
            quote_fetch_resume(
                state,
                Some(Ok(json!(["1000000", "500000000000000000"]))),
                &mut rpc,
                &mut cache,
                &mut dust,
                &logger,
            ),
            "t",
        );
        let state = expect_quote_deferred(
            quote_fetch_resume(
                state,
                Some(Ok(json!(quote))),
                &mut rpc,
                &mut cache,
                &mut dust,
                &logger,
            ),
            "d",
        );
        match quote_fetch_resume(
            state,
            Some(Ok(json!(6.0))),
            &mut rpc,
            &mut cache,
            &mut dust,
            &logger,
        ) {
            QuoteFetchProgress::Done(Ok(Some(rate))) => {
                assert!((rate - 0.5).abs() < 1e-12, "rate={}", rate)
            }
            other => panic!("expected V2 done, got {:?}", other),
        }
        assert_eq!(rpc.calls, vec!["getPair", "getReserves", "token0", "decimals"]);
    }

    // V3: fee tiers 0..2 none, tier 3 deferred -> liquidity -> slot0 -> decimals.
    {
        let mut rpc = ScriptQuoteRpc::default();
        rpc.pairs.push_back(Ok(None));
        for _ in 0..3 {
            rpc.pools.push_back(Ok(None));
        }
        rpc.pools.push_back(Err("__deferred__:v3pool".into()));
        rpc.liqs.push_back(Err("__deferred__:v3liq".into()));
        rpc.slots.push_back(Err("__deferred__:v3slot".into()));
        rpc.decs.push_back(Err("__deferred__:v3dec".into()));
        let mut cache = IndexMap::new();
        let state = expect_quote_deferred(
            quote_fetch_begin(
                Platform::Fourmeme,
                &mut rpc,
                &mut cache,
                quote,
                500.0,
                0.01,
                &mut dust,
                &logger,
            ),
            "v3pool",
        );
        let pool = "0x000000000000000000000000000000000000d002";
        let state = expect_quote_deferred(
            quote_fetch_resume(
                state,
                Some(Ok(json!(pool))),
                &mut rpc,
                &mut cache,
                &mut dust,
                &logger,
            ),
            "v3liq",
        );
        let state = expect_quote_deferred(
            quote_fetch_resume(
                state,
                Some(Ok(json!("1000000"))),
                &mut rpc,
                &mut cache,
                &mut dust,
                &logger,
            ),
            "v3slot",
        );
        let state = expect_quote_deferred(
            quote_fetch_resume(
                state,
                Some(Ok(json!({
                    "sqrtPriceX96": "79228162514264337593543950336",
                    "token0": quote
                }))),
                &mut rpc,
                &mut cache,
                &mut dust,
                &logger,
            ),
            "v3dec",
        );
        match quote_fetch_resume(
            state,
            Some(Ok(json!(6.0))),
            &mut rpc,
            &mut cache,
            &mut dust,
            &logger,
        ) {
            QuoteFetchProgress::Done(Ok(Some(rate))) => {
                assert!(rate.is_finite() && rate > 0.0, "rate={}", rate)
            }
            other => panic!("expected V3 done, got {:?}", other),
        }
    }

    // Multihop: all V3 sources empty, FM bnb_usd=0 -> decimals -> amountsOut deferred.
    {
        let mut rpc = ScriptQuoteRpc::default();
        rpc.pairs.push_back(Ok(None));
        for _ in 0..4 {
            rpc.pools.push_back(Ok(None));
        }
        rpc.decs.push_back(Err("__deferred__:mdec".into()));
        rpc.amounts.push_back(Err("__deferred__:mamt".into()));
        let mut cache = IndexMap::new();
        let state = expect_quote_deferred(
            quote_fetch_begin(
                Platform::Fourmeme,
                &mut rpc,
                &mut cache,
                quote,
                0.0,
                0.01,
                &mut dust,
                &logger,
            ),
            "mdec",
        );
        let state = expect_quote_deferred(
            quote_fetch_resume(
                state,
                Some(Ok(json!(6.0))),
                &mut rpc,
                &mut cache,
                &mut dust,
                &logger,
            ),
            "mamt",
        );
        match quote_fetch_resume(
            state,
            Some(Ok(json!(["1000000", "500000000000000000"]))),
            &mut rpc,
            &mut cache,
            &mut dust,
            &logger,
        ) {
            QuoteFetchProgress::Done(Ok(Some(rate))) => {
                assert!((rate - 0.5).abs() < 1e-12, "rate={}", rate)
            }
            other => panic!("expected multihop done, got {:?}", other),
        }
    }

    // Deferred rejection resumes as Done(Err).
    {
        let mut rpc = ScriptQuoteRpc::default();
        rpc.pairs.push_back(Err("__deferred__:p".into()));
        let mut cache = IndexMap::new();
        let state = expect_quote_deferred(
            quote_fetch_begin(
                Platform::Fourmeme,
                &mut rpc,
                &mut cache,
                quote,
                500.0,
                0.01,
                &mut dust,
                &logger,
            ),
            "p",
        );
        match quote_fetch_resume(
            state,
            Some(Err("rpc boom".into())),
            &mut rpc,
            &mut cache,
            &mut dust,
            &logger,
        ) {
            QuoteFetchProgress::Done(Err(e)) => assert_eq!(e, "rpc boom"),
            other => panic!("expected reject done, got {:?}", other),
        }
    }
}

#[test]
fn supabase_adapter_maps_dbclient_ops_headers_and_errors() {
    use richer_collector::adapters::SupabaseDbClient;
    use richer_supabase::{HttpRequest, HttpResponse, HttpTransport, SupabaseConfig};

    struct RecTransport {
        reqs: Rc<RefCell<Vec<HttpRequest>>>,
        responses: Rc<RefCell<std::collections::VecDeque<Result<HttpResponse, String>>>>,
    }
    impl HttpTransport for RecTransport {
        fn request(&mut self, req: HttpRequest) -> Result<HttpResponse, String> {
            self.reqs.borrow_mut().push(req);
            self.responses
                .borrow_mut()
                .pop_front()
                .unwrap_or_else(|| Ok(HttpResponse { status: 200, body: "[]".into() }))
        }
    }
    let reqs = Rc::new(RefCell::new(Vec::new()));
    let responses = Rc::new(RefCell::new(std::collections::VecDeque::new()));
    let cfg = SupabaseConfig {
        url: "https://example.supabase.co/".into(),
        service_key: "svc".into(),
    };
    let mut db = SupabaseDbClient::with_transport(
        cfg,
        Box::new(RecTransport {
            reqs: reqs.clone(),
            responses: responses.clone(),
        }),
    );
    responses
        .borrow_mut()
        .push_back(Ok(HttpResponse { status: 201, body: "[]".into() }));
    db.insert("wss_events", &[json!({"kind": "token_create"})])
        .unwrap();
    {
        let q = reqs.borrow();
        let r = q.last().unwrap();
        assert_eq!(r.method, "POST");
        assert_eq!(r.url, "https://example.supabase.co/rest/v1/wss_events");
        assert_eq!(r.timeout_ms, 72_000);
        assert!(r.headers.iter().any(|(k, v)| k == "apikey" && v == "svc"));
        assert!(r.headers.iter().any(|(k, v)| k == "Authorization" && v == "Bearer svc"));
        assert!(r.headers.iter().any(|(k, v)| k == "Prefer" && v == "return=minimal"));
        assert_eq!(r.body.as_deref(), Some("[{\"kind\":\"token_create\"}]"));
    }
    responses
        .borrow_mut()
        .push_back(Ok(HttpResponse { status: 201, body: "[]".into() }));
    db.upsert(
        "wss_price_ticks",
        &[json!({"tx_hash": "t", "log_index": 1})],
        "tx_hash,log_index",
        true,
    )
    .unwrap();
    {
        let q = reqs.borrow();
        let r = q.last().unwrap();
        assert_eq!(
            r.url,
            "https://example.supabase.co/rest/v1/wss_price_ticks?on_conflict=tx_hash,log_index"
        );
        assert!(r
            .headers
            .iter()
            .any(|(k, v)| k == "Prefer" && v == "resolution=ignore-duplicates"));
    }
    responses.borrow_mut().push_back(Ok(HttpResponse {
        status: 200,
        body: "[{\"token_address\":\"0x1\"}]".into(),
    }));
    let query = SelectQuery::new("wss_events", &["token_address"])
        .eq("kind", Value::String("token_create".into()))
        .r#in(
            "token_address",
            vec![Value::String("a".into()), Value::String("b".into())],
        )
        .gt("id", json!(5))
        .order("id", false)
        .limit(10);
    let rows = db.select(&query).unwrap();
    assert_eq!(rows.len(), 1);
    {
        let q = reqs.borrow();
        let r = q.last().unwrap();
        assert_eq!(r.method, "GET");
        assert!(r.url.contains("select=token_address"));
        assert!(r.url.contains("kind=eq.token_create"));
        assert!(r.url.contains("token_address=in.(a,b)"));
        assert!(r.url.contains("id=gt.5"));
        assert!(r.url.contains("order=id.desc"));
        assert!(r.url.contains("limit=10"));
    }
    responses.borrow_mut().push_back(Ok(HttpResponse {
        status: 409,
        body: "{\"code\":\"23505\",\"message\":\"duplicate key value violates unique constraint\"}"
            .into(),
    }));
    let err = db.insert("wss_events", &[]).unwrap_err();
    assert_eq!(err.code.as_deref(), Some("23505"));
    assert_eq!(err.message, "duplicate key value violates unique constraint");
    responses
        .borrow_mut()
        .push_back(Err("connection reset".into()));
    let err = db.insert("wss_events", &[]).unwrap_err();
    assert_eq!(err.code, None);
    assert_eq!(err.message, "connection reset");
}
