mod support;

use std::cell::RefCell;
use std::rc::Rc;

use indexmap::IndexMap;
use richer_collector::collector::*;
use richer_collector::config::*;
use richer_collector::sinks::*;
use richer_collector::topic0::*;
use richer_collector::router_events::*;
use richer_collector::types::*;
use serde_json::{json, Value};
use support::*;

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
    let (ws, rec) = MockWs::new();
    let rpc = Rc::new(RefCell::new(MockRpc::new()));
    let db = Rc::new(RefCell::new(MockDb::new()));
    let factor = Rc::new(RefCell::new(RecordingFactor::new()));
    let pool = Rc::new(RefCell::new(RecordingPool {
        add_result: true,
        ..Default::default()
    }));
    let callbacks = Rc::new(RefCell::new(RecordingCallbacks::default()));
    let hooks = RecordingHooks::default();
    let latency = Rc::new(RefCell::new(Vec::new()));
    let deps = CollectorDeps {
        clock: clock_rc,
        logger: logger_rc,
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

fn ack(c: &mut Collector, resolver: Option<&mut richer_collector::sender_resolver::SenderResolver>, id: u64, sub: &str) {
    let raw = json!({"jsonrpc": "2.0", "id": id, "result": sub}).to_string();
    c.on_ws_frame(&raw, resolver).unwrap();
}

fn open_and_ack(
    c: &mut Collector,
    mut resolver: Option<&mut richer_collector::sender_resolver::SenderResolver>,
    router: bool,
) {
    c.start().expect("start");
    c.on_ws_open(resolver.as_deref_mut());
    ack(c, resolver.as_deref_mut(), 1, "0xhead");
    ack(c, resolver.as_deref_mut(), 2, "0xlog");
    if router {
        ack(c, resolver.as_deref_mut(), 3, "0xrouter");
    }
}

fn send_head(c: &mut Collector, resolver: Option<&mut richer_collector::sender_resolver::SenderResolver>, bn: u64, ts: u64) {
    let raw = json!({
        "jsonrpc": "2.0",
        "method": "eth_subscription",
        "params": {"subscription": "0xhead", "result": {"number": format!("0x{:x}", bn), "timestamp": format!("0x{:x}", ts)}}
    })
    .to_string();
    c.on_ws_frame(&raw, resolver).unwrap();
}

fn send_log(c: &mut Collector, resolver: Option<&mut richer_collector::sender_resolver::SenderResolver>, sub: &str, log: Value) {
    let raw = json!({
        "jsonrpc": "2.0",
        "method": "eth_subscription",
        "params": {"subscription": sub, "result": log}
    })
    .to_string();
    c.on_ws_frame(&raw, resolver).unwrap();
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

fn fl_env_with(section: Value) -> Env {
    let e = make_env(Platform::Flap, section);
    e.rpc.borrow_mut().block_number = Ok(0);
    e
}

#[test]
fn lifecycle_subscriptions_and_gang_fail_fast() {
    // gang explicit fail fast
    assert!(matches!(resolve_collector_platforms("gang"), Err(CollectorError::UnsupportedPlatform(p)) if p == "gang"));
    assert!(resolve_collector_platforms("fourmeme,gang").is_err());
    assert_eq!(resolve_collector_platforms("both").unwrap(), vec![Platform::Fourmeme, Platform::Flap]);
    assert_eq!(resolve_collector_platforms("flap").unwrap(), vec![Platform::Flap]);
    assert_eq!(resolve_collector_platforms("fourmeme").unwrap(), vec![Platform::Fourmeme]);
    // QA M5 N8: unknown platform values follow JS resolvePlatforms legacy
    // fallback (['fourmeme']), including unknown/mixed comma lists.
    assert_eq!(resolve_collector_platforms("pumpfun").unwrap(), vec![Platform::Fourmeme]);
    assert_eq!(resolve_collector_platforms("").unwrap(), vec![Platform::Fourmeme]);
    assert_eq!(resolve_collector_platforms("flap,pumpfun").unwrap(), vec![Platform::Fourmeme]);
    assert_eq!(
        resolve_collector_platforms("flap,fourmeme").unwrap(),
        vec![Platform::Flap, Platform::Fourmeme]
    );
    let clock = Rc::new(SharedClock::new(0.0));
    let logger = Rc::new(RecordingLogger::new());
    let err = Collector::from_platform_name(
        "gang",
        &json!({"gangWs": {}}),
        &env_config(),
        CollectorDeps::minimal(clock, logger),
    );
    assert!(matches!(err, Err(CollectorError::UnsupportedPlatform(_))));

    // missing endpoint error
    let clock2 = Rc::new(SharedClock::new(0.0));
    let logger2 = Rc::new(RecordingLogger::new());
    let mut no_ep = Collector::new(
        Platform::Fourmeme,
        &json!({"fourmemeWs": {"endpointFrom": "env"}}),
        &EnvConfig::new(),
        CollectorDeps::minimal(clock2, logger2),
    )
    .unwrap();
    let err = no_ep.start().unwrap_err();
    assert_eq!(err.message(), FM_START_ERROR);
    let mut no_ep_fl = Collector::new(
        Platform::Flap,
        &json!({"flapWs": {}}),
        &EnvConfig::new(),
        CollectorDeps::minimal(Rc::new(SharedClock::new(0.0)), Rc::new(RecordingLogger::new())),
    )
    .unwrap();
    assert_eq!(no_ep_fl.start().unwrap_err().message(), FL_START_ERROR);

    // FM subscriptions incl v1 + router, ping timer, stats
    let mut sec = base_section(Platform::Fourmeme);
    sec["subscribeV1"] = json!(true);
    let mut e = make_env(Platform::Fourmeme, sec);
    let resolver_clock = SharedClock::new(1_700_000_000_000.0);
    let resolver = richer_collector::sender_resolver::SenderResolver::new(
        SenderResolveConfig::default_config(),
        EnvConfig::new(),
        Rc::new(resolver_clock),
        e.logger.clone(),
        None,
    );
    let mut resolver = resolver;
    open_and_ack(&mut e.c, Some(&mut resolver), true);
    assert_eq!(e.ws.connects.borrow().len(), 1);
    assert!(e.ws.connects.borrow()[0].starts_with("wss://rpc.ankr.com/bsc/ws/"));
    assert_eq!(e.c.sent_frames.len(), 3);
    assert_eq!(e.c.sent_frames[0], json!({"jsonrpc":"2.0","id":1,"method":"eth_subscribe","params":["newHeads"]}));
    let f2 = &e.c.sent_frames[1];
    assert_eq!(f2["id"], 2);
    assert_eq!(f2["params"][0], "logs");
    let addrs = f2["params"][1]["address"].as_array().unwrap();
    assert_eq!(addrs.len(), 2);
    assert_eq!(addrs[0], "0x5c952063c7fc8610ffdb798152d69f0b9550762b");
    assert_eq!(addrs[1], "0xec4549cadce5da21df6e6422d448034b5233bfbc");
    let topics = f2["params"][1]["topics"][0].as_array().unwrap();
    assert_eq!(topics.len(), 5);
    assert_eq!(e.c.sent_frames[2]["id"], 3);
    assert_eq!(e.c.sent_frames[2]["params"][1]["address"].as_array().unwrap().len(), 6);
    assert!(resolver.wss_state().0 == 0);
    // ping timer
    e.clock.advance(10000.0);
    let mut resolver_opt = Some(&mut resolver);
    e.c.pump_timers(resolver_opt.as_deref_mut());
    assert_eq!(e.logger.messages().len() > 0, true);
    // stats initial fields
    let s = e.c.get_stats();
    assert_eq!(s["connected"], true);
    assert_eq!(s["startTime"], 1_700_000_000_000.0);
    assert_eq!(s["headsReceived"], 0);
    assert_eq!(s["tickBufferLength"], 0);
    assert_eq!(s["uptimeSeconds"], 10);
    // no experiment id set
    assert!(s.get("experiment_id").is_none());

    // FL subscription: router disabled -> no id3; id3 not logged
    let mut fsec = base_section(Platform::Flap);
    fsec["senderResolve"] = json!({"routerEventMap": false});
    let mut fe = fl_env_with(fsec);
    let mut rcfg = SenderResolveConfig::default_config();
    rcfg.router_event_map = false;
    let mut fres = richer_collector::sender_resolver::SenderResolver::new(
        rcfg,
        EnvConfig::new(),
        Rc::new(fe.clock.clone()),
        fe.logger.clone(),
        None,
    );
    fe.c.start().unwrap();
    fe.c.on_ws_open(Some(&mut fres));
    ack(&mut fe.c, Some(&mut fres), 1, "0xhead");
    ack(&mut fe.c, Some(&mut fres), 2, "0xlog");
    assert_eq!(fe.c.sent_frames.len(), 2);
    let ff = &fe.c.sent_frames[1];
    assert_eq!(ff["params"][1]["address"], json!(["0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0"]));
    assert_eq!(ff["params"][1]["topics"][0].as_array().unwrap().len(), 5);
    let fs = fe.c.get_stats();
    assert!(fs.get("unknownTopic0").is_some());
    assert!(fs.get("nonBnbQuoteTracked").is_some());
    assert!(fs.get("quoteRateCacheSize").is_some());
}

#[test]
fn fm_decode_e2e_trade_quote_retry_and_tick_row() {
    let mut sec = base_section(Platform::Fourmeme);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e = make_env(Platform::Fourmeme, sec);
    // bnbUsd 500 via start()
    e.rpc.borrow_mut().amounts_out.push_back(Ok(vec!["1000000000000000000".into(), "500000000000000000000".into()]));
    // token quote: first not visible (zero tokenManager), second BNB pool (quote 0x0)
    let tok = "0x00000000000000000000000000000000000000a1";
    let trader = "0x00000000000000000000000000000000000000b2";
    e.rpc.borrow_mut().push_helper(tok, Ok(HelperTokenInfo { token_manager: ZERO_ADDRESS.into(), quote: ZERO_ADDRESS.into(), ..Default::default() }));
    e.rpc.borrow_mut().push_helper(tok, Ok(HelperTokenInfo { token_manager: "0xTokenManager".into(), quote: ZERO_ADDRESS.into(), ..Default::default() }));
    e.callbacks.borrow_mut().enable_tick = true;
    open_and_ack(&mut e.c, None, false);
    send_head(&mut e.c, None, 100, 1700000000);
    let log = fm_trade_log(tok, trader, "10000000000000000000", "1000000000000000000", 100, 0, "0xTxHash1");
    send_log(&mut e.c, None, "0xlog", log.clone());
    let st = &e.c.stats;
    assert_eq!(st.logs_received, 1);
    assert_eq!(st.purchase_decoded, 1);
    assert_eq!(st.quote_token_not_visible, 1);
    assert_eq!(st.quote_token_queried, 1);
    assert_eq!(st.token_quote_await_count, 1);
    assert_eq!(st.ticks_buffered, 1);
    assert_eq!(st.bnb_usd_updates, 1);
    assert_eq!(e.c.bnb_usd, 500.0);
    let calls = e.rpc.borrow().helper_calls.clone();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0], (tok.to_string(), None));
    assert_eq!(calls[1], (tok.to_string(), None));
    // tick row
    let row = &e.c.tick_buffer[0];
    assert_eq!(row.experiment_id, None);
    assert_eq!(row.token_address, tok);
    assert_eq!(row.tx_hash, "0xTxHash1"); // original case preserved
    assert_eq!(row.log_index, 0.0);
    assert_eq!(row.trade_type, "buy");
    assert_eq!(row.trader_address, trader);
    assert_eq!(row.sender_address, None);
    assert_eq!(row.price_bnb, 10.0);
    assert_eq!(row.price_usd, Some(5000.0));
    assert_eq!(row.bnb_amount, 1.0);
    assert_eq!(row.token_amount, 1.0);
    assert_eq!(row.price_outlier, false);
    assert_eq!(row.block_number, 100.0);
    assert_eq!(row.block_time, "2023-11-14T22:13:20.000Z");
    // Real retry sleep(1000ms) advances injected virtual clock before emit.
    assert_eq!(row.received_at, "2023-11-14T22:13:21.000Z");
    assert_eq!(row.platform, "fourmeme");
    assert_eq!(row.quote_token, None);
    // pool update
    assert_eq!(e.pool.borrow().price_updates.len(), 0); // token not in pool
    // factor price stage
    let pt = e.factor.borrow().process_ticks.clone();
    assert_eq!(pt.len(), 1);
    assert_eq!(pt[0].1, false); // no resolver -> no defer
    let tj = &pt[0].0;
    assert_eq!(tj["token_address"], tok);
    assert_eq!(tj["sender_address"], Value::Null);
    assert_eq!(tj["price_usd"], 5000.0);
    assert_eq!(tj["quote_token"], Value::Null);
    assert!(tj.get("offers").is_none());
    assert!(tj.get("funds_bnb").is_none());
    assert_eq!(tj.as_object().unwrap().len(), 13);
    assert_eq!(e.factor.borrow().wallet_ticks.len(), 0);
    // callbacks onTick
    assert_eq!(e.callbacks.borrow().tick.len(), 1);
    assert_eq!(e.callbacks.borrow().tick[0], json!({
        "token_address": tok, "trade_type": "buy", "price_bnb": 10, "price_usd": 5000, "timestamp": 1700000000000i64
    }));
    // hooks + latency
    assert_eq!(e.hooks.emitted.borrow().as_slice(), &["0xTxHash1".to_string()]);
    assert_eq!(e.hooks.buffered.borrow().len(), 1);
    assert_eq!(e.latency.borrow().len(), 1);
    assert_eq!(e.latency.borrow()[0].token, tok);
    assert_eq!(e.latency.borrow()[0].emit_at, 1_700_000_001_000.0);
    assert_eq!(e.latency.borrow()[0].platform, "fourmeme");
    // onTick fires after emit (callbacks tick present)
    // dedupe (same tx hash + logIndex)
    send_log(&mut e.c, None, "0xlog", log.clone());
    assert_eq!(e.c.stats.duplicate_ticks, 1);
    assert_eq!(e.c.stats.ticks_buffered, 1);
    // mixed-case tx hash counts separately (Q5)
    let log_upper = fm_trade_log(tok, trader, "10000000000000000000", "1000000000000000000", 100, 0, "0xTXHASH1");
    send_log(&mut e.c, None, "0xlog", log_upper);
    assert_eq!(e.c.stats.duplicate_ticks, 1);
    assert_eq!(e.c.stats.ticks_buffered, 2);
    assert_eq!(e.c.tick_buffer[1].tx_hash, "0xTXHASH1");
    assert_eq!(e.c.stats.quote_token_queried, 1); // cache hit on second trade
    // ring seeded? no create -> partial lazy
    let pull = e.c.ring.pull(tok, 3000, 300).unwrap();
    assert!(pull.partial);
    assert_eq!(pull.rows.len(), 2);
    let _ = e.logger;
}

#[test]
fn fm_quote_conversion_ttl_swr_and_outlier_writeback() {
    let tok = "0x00000000000000000000000000000000000000c1";
    let trader = "0x00000000000000000000000000000000000000d2";
    let quote = "0x00000000000000000000000000000000000000e3";
    let pair = "0x00000000000000000000000000000000000000f4";
    let mut sec = base_section(Platform::Fourmeme);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e = make_env(Platform::Fourmeme, sec);
    e.rpc.borrow_mut().block_number = Ok(0);
    // helper quote lookup -> quote address
    e.rpc.borrow_mut().push_helper(tok, Ok(HelperTokenInfo { token_manager: "0xtm".into(), quote: quote.into(), ..Default::default() }));
    {
        let mut r = e.rpc.borrow_mut();
        r.pairs.insert((quote.into(), WBNB_BSC.into()), Some(pair.into()));
        r.reserves.insert(pair.into(), ("1000000000".into(), "2000000000000000000".into())); // rate 0.002
        r.token0.insert(pair.into(), quote.into());
        r.decimals.insert(quote.into(), 6.0);
    }
    e.factor.borrow_mut().process_results.push_back(Some(FaResult { price_outlier: true, price_accepted: false }));
    open_and_ack(&mut e.c, None, false);
    send_head(&mut e.c, None, 100, 1700000000);
    send_log(&mut e.c, None, "0xlog", fm_trade_log(tok, trader, "5000000000000000000", "1000000000000000000", 100, 0, "0xt1"));
    let row = &e.c.tick_buffer[0];
    assert!((row.price_bnb - 0.01).abs() < 1e-12);
    assert!((row.bnb_amount - 0.002).abs() < 1e-12);
    assert_eq!(row.quote_token.as_deref(), Some(quote));
    assert_eq!(row.price_outlier, true); // outlier writeback before buffer
    assert_eq!(e.c.stats.quote_converted, 1);
    let pt = e.factor.borrow().process_ticks[0].0.clone();
    assert_eq!(pt["quote_token"], quote);
    assert!((pt["price_bnb"].as_f64().unwrap() - 0.01).abs() < 1e-12);
    // within TTL: cache used, changing reserves has no effect
    {
        let mut r = e.rpc.borrow_mut();
        r.reserves.insert(pair.into(), ("1000000000".into(), "4000000000000000000".into())); // would be 0.004
    }
    e.clock.advance(20000.0);
    send_log(&mut e.c, None, "0xlog", fm_trade_log(tok, trader, "5000000000000000000", "1000000000000000000", 100, 1, "0xt2"));
    assert!((e.c.tick_buffer[1].price_bnb - 0.01).abs() < 1e-12);
    // stale window: returns old rate, triggers background refresh -> next tick uses new 0.004
    e.clock.advance(15000.0); // total age 35000 (< staleMax 300000)
    send_log(&mut e.c, None, "0xlog", fm_trade_log(tok, trader, "5000000000000000000", "1000000000000000000", 100, 2, "0xt3"));
    assert!((e.c.tick_buffer[2].price_bnb - 0.01).abs() < 1e-12);
    // now cache refreshed to 0.004
    e.clock.advance(1000.0);
    send_log(&mut e.c, None, "0xlog", fm_trade_log(tok, trader, "5000000000000000000", "1000000000000000000", 100, 3, "0xt4"));
    assert!((e.c.tick_buffer[3].price_bnb - 0.02).abs() < 1e-12);
    assert_eq!(e.c.stats.quote_converted, 4);
    // advance beyond staleMax -> blocking refresh: change reserves to 0.008 => price 0.04
    {
        let mut r = e.rpc.borrow_mut();
        r.reserves.insert(pair.into(), ("1000000000".into(), "8000000000000000000".into()));
    }
    e.clock.advance(400000.0);
    send_log(&mut e.c, None, "0xlog", fm_trade_log(tok, trader, "5000000000000000000", "1000000000000000000", 100, 4, "0xt5"));
    assert!((e.c.tick_buffer[4].price_bnb - 0.04).abs() < 1e-12);
}

#[test]
fn fm_quote_sources_v3_multihop_wbnb_case_and_negative_cache() {
    // Q3 dead branch check (direct pure fetch): mixed-case WBNB_BSC -> 1 without RPC; lower -> sources
    let logger = logger();
    let mut rpc = MockRpc::new();
    let mut dec_cache = IndexMap::new();
    let mut dust = 0i64;
    let r = richer_collector::quote_rate::fetch_quote_rate_from_rpc(
        Platform::Fourmeme, &mut rpc, &mut dec_cache, WBNB_BSC, 0.0, 0.01, &mut dust, logger.as_ref()
    ).unwrap();
    assert_eq!(r, Some(1.0));
    let lower_wbnb = WBNB_BSC.to_lowercase();
    // no pairs/pools/multihop -> None (sources actually called)
    let r2 = richer_collector::quote_rate::fetch_quote_rate_from_rpc(
        Platform::Fourmeme, &mut rpc, &mut dec_cache, &lower_wbnb, 0.0, 0.01, &mut dust, logger.as_ref()
    ).unwrap();
    assert_eq!(r2, None);

    // FM trade with quote lower WBNB via V2? config V2 pair for (lower_wbnb, WBNB_BSC) -> rate 1
    let tok = "0x0000000000000000000000000000000000000011";
    let trader = "0x0000000000000000000000000000000000000022";
    let mut sec = base_section(Platform::Fourmeme);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e = make_env(Platform::Fourmeme, sec.clone());
    e.rpc.borrow_mut().block_number = Ok(0);
    e.rpc.borrow_mut().push_helper(tok, Ok(HelperTokenInfo { token_manager: "0xtm".into(), quote: WBNB_BSC.to_lowercase(), ..Default::default() }));
    {
        let mut r = e.rpc.borrow_mut();
        r.pairs.insert((lower_wbnb.clone(), WBNB_BSC.into()), Some("0xpairw".into()));
        r.reserves.insert("0xpairw".into(), ("1000000000000000000".into(), "1000000000000000000".into()));
        r.token0.insert("0xpairw".into(), lower_wbnb.clone());
        r.decimals.insert(lower_wbnb.clone(), 18.0);
    }
    open_and_ack(&mut e.c, None, false);
    send_head(&mut e.c, None, 100, 1700000000);
    send_log(&mut e.c, None, "0xlog", fm_trade_log(tok, trader, "2000000000000000000", "1000000000000000000", 100, 0, "0xw1"));
    let row = &e.c.tick_buffer[0];
    assert_eq!(row.price_bnb, 2.0); // rate 1 via V2
    assert_eq!(e.c.stats.quote_converted, 1);
    assert_eq!(row.quote_token.as_deref(), Some(lower_wbnb.as_str()));

    // quote with no pool at all -> skip (negative cache)
    let tok_skip = "0x0000000000000000000000000000000000000033";
    let mut e2 = make_env(Platform::Fourmeme, sec.clone());
    e2.rpc.borrow_mut().block_number = Ok(0);
    e2.rpc.borrow_mut().push_helper(tok_skip, Ok(HelperTokenInfo { token_manager: "0xtm".into(), quote: "0x0000000000000000000000000000000000000033".into(), ..Default::default() }));
    open_and_ack(&mut e2.c, None, false);
    send_head(&mut e2.c, None, 100, 1700000000);
    send_log(&mut e2.c, None, "0xlog", fm_trade_log(tok_skip, trader, "2000000000000000000", "1000000000000000000", 100, 0, "0xw2"));
    assert_eq!(e2.c.stats.quote_rate_unavailable, 1);
    assert_eq!(e2.c.stats.non_bnb_quote_skipped, 1);
    assert_eq!(e2.c.stats.ticks_buffered, 0);
    assert_eq!(e2.c.stats.quote_converted, 0);
}

fn fl_env_with_section(section: Value) -> Env {
    let e = make_env(Platform::Flap, section);
    e.rpc.borrow_mut().block_number = Ok(0);
    e
}

#[test]
fn fl_v3_usdt_rate_and_bnb_usd_zero_early_null() {
    // FL: V3 USDT path with bnbUsd=500, deepest pool wins, liq=0 filtered
    let tok = "0x0000000000000000000000000000000000000044";
    let trader = "0x0000000000000000000000000000000000000066";
    let q = "0x0000000000000000000000000000000000000055";
    let mut sec = base_section(Platform::Flap);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e = fl_env_with_section(sec);
    e.rpc.borrow_mut().amounts_out.push_back(Ok(vec!["1".into(), "500000000000000000000".into()]));
    {
        let mut r = e.rpc.borrow_mut();
        r.push_helper(tok, Ok(HelperTokenInfo { token_manager: "0xtm".into(), quote: ZERO_ADDRESS.into(), ..Default::default() }));
        // make quote mapping via QuoteSet later; first configure pools
        r.pools.insert((q.into(), USDT_BSC.into(), 100), Some("0xp0".into()));
        r.pools.insert((q.into(), USDT_BSC.into(), 500), Some("0xp1".into()));
        r.pools.insert((q.into(), USDT_BSC.into(), 2500), Some("0xp2".into()));
        r.liquidity.insert("0xp0".into(), "0".into());
        r.liquidity.insert("0xp1".into(), "100".into());
        r.liquidity.insert("0xp2".into(), "50".into());
        // sqrtP = floor(2^96*sqrt2); token0=quote (18 decimals) => otherPerQuote = 2.0000000000000004 USDT
        r.slot0.insert("0xp1".into(), V3Slot0 { sqrt_price_x96: "112045541949572279837463876454".into(), token0: q.into() });
        r.decimals.insert(q.into(), 18.0);
        // 2.0000000000000004 / 500 = 0.004000000000000001
    }
    open_and_ack(&mut e.c, None, false);
    send_head(&mut e.c, None, 100, 1700000000);
    // QuoteSet event at bn 100 li 0 sets mapping; preheat refreshes quote rate (will consume USDT V3)
    let qs = log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", FL_TOKEN_QUOTE_SET_TOPIC0, &fl_quote_set_data(tok, q), 100, 0, "0xqs1");
    send_log(&mut e.c, None, "0xlog", qs);
    assert_eq!(e.c.stats.quote_set_events, 1);
    assert_eq!(e.c.stats.quote_set_backfilled, 0);
    assert_eq!(e.c.non_bnb_quote_map().get(tok).map(|s| s.as_str()), Some(q));
    assert!(e.c.quote_rates_cache().has(q));
    assert!(e.logger.contains("quote 汇率源=PCS V3 USDT 中转"));
    // trade for token converts at ~0.004
    let log = fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, tok, trader, "2000000000000000000", "1000000000000000000", 100, 1, "0xtfl1");
    send_log(&mut e.c, None, "0xlog", log);
    assert_eq!(e.c.stats.token_bought, 1);
    assert_eq!(e.c.stats.quote_converted, 1);
    let row = &e.c.tick_buffer[0];
    assert!((row.price_bnb - 0.008000000000000002).abs() < 1e-12, "{}", row.price_bnb);
    assert_eq!(row.quote_token.as_deref(), Some(q));
    assert_eq!(row.platform, "flap");

    // bnbUsd<=0: FL returns null immediately (no multihop); FM continues to multihop
    let tok2 = "0x0000000000000000000000000000000000000077";
    let q2 = "0x0000000000000000000000000000000000000088";
    let mut sec2 = base_section(Platform::Flap);
    sec2["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e2 = make_env(Platform::Flap, sec2); // no bnbUsd update -> 0
    e2.rpc.borrow_mut().block_number = Ok(0);
    open_and_ack(&mut e2.c, None, false);
    send_head(&mut e2.c, None, 100, 1700000000);
    e2.clock.advance(1.0);
    let qs2 = log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", FL_TOKEN_QUOTE_SET_TOPIC0, &fl_quote_set_data(tok2, q2), 100, 0, "0xqs2");
    send_log(&mut e2.c, None, "0xlog", qs2);
    // preheat failed -> negative cache (no V2/V3 pools, bnbUsd<=0)
    assert!(e2.c.quote_rates_cache().has(q2));
    let log2 = fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, tok2, trader, "2000000000000000000", "1000000000000000000", 100, 1, "0xtfl2");
    send_log(&mut e2.c, None, "0xlog", log2);
    assert_eq!(e2.c.stats.non_bnb_quote_skipped, 1);
    assert_eq!(e2.c.stats.token_bought, 0); // incremented after conversion only
    assert_eq!(e2.c.stats.ticks_buffered, 0);

    // FM same setup: V2 None, V3 None, bnbUsd=0 -> multihop succeeds rate 2
    let tokfm = "0x0000000000000000000000000000000000000099";
    let qfm = "0x00000000000000000000000000000000000000aa";
    let mut secf = base_section(Platform::Fourmeme);
    secf["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut ef = make_env(Platform::Fourmeme, secf);
    ef.rpc.borrow_mut().push_helper(tokfm, Ok(HelperTokenInfo { token_manager: "0xtm".into(), quote: qfm.into(), ..Default::default() }));
    // start() fetch_bnb_usd consumes first entry (Err -> bnbUsd stays 0); then multihop consumes second
    ef.rpc.borrow_mut().amounts_out.push_back(Err("no bnb usd".into()));
    ef.rpc.borrow_mut().amounts_out.push_back(Ok(vec!["1000000".into(), "2000000000000000000".into()]));
    ef.rpc.borrow_mut().decimals.insert(qfm.into(), 6.0);
    open_and_ack(&mut ef.c, None, false);
    send_head(&mut ef.c, None, 100, 1700000000);
    let lf = fm_trade_log(tokfm, trader, "1000000000000000000", "1000000000000000000", 100, 0, "0xfmh1");
    send_log(&mut ef.c, None, "0xlog", lf);
    assert_eq!(ef.c.stats.quote_converted, 1);
    assert!((ef.c.tick_buffer[0].price_bnb - 2.0).abs() < 1e-12);
}

#[test]
fn fm_malformed_data_per_event_stats_order() {
    let mut sec = base_section(Platform::Fourmeme);
    sec["tokenCreateBackfill"] = json!(false);
    let mut e = make_env(Platform::Fourmeme, sec);
    e.rpc.borrow_mut().block_number = Ok(0);
    open_and_ack(&mut e.c, None, false);
    send_head(&mut e.c, None, 100, 1700000000);
    let bad = "0x1234";
    // TokenCreate: createDecoded++ then decodeFailed++
    send_log(&mut e.c, None, "0xlog", log_json("0x5c952063c7fc8610ffdb798152d69f0b9550762b", FM_TOKEN_CREATE_TOPIC0, bad, 100, 0, "0xm1"));
    assert_eq!(e.c.stats.create_decoded, 1);
    assert_eq!(e.c.stats.decode_failed, 1);
    // Purchase: decode first -> not counted, decodeFailed++
    send_log(&mut e.c, None, "0xlog", log_json("0x5c952063c7fc8610ffdb798152d69f0b9550762b", FM_TOKEN_PURCHASE_TOPIC0, bad, 100, 1, "0xm2"));
    assert_eq!(e.c.stats.purchase_decoded, 0);
    assert_eq!(e.c.stats.decode_failed, 2);
    // Sale: same
    send_log(&mut e.c, None, "0xlog", log_json("0x5c952063c7fc8610ffdb798152d69f0b9550762b", FM_TOKEN_SALE_TOPIC0, bad, 100, 2, "0xm3"));
    assert_eq!(e.c.stats.sale_decoded, 0);
    assert_eq!(e.c.stats.decode_failed, 3);
    // LiquidityAdded: decode first
    send_log(&mut e.c, None, "0xlog", log_json("0x5c952063c7fc8610ffdb798152d69f0b9550762b", FM_LIQUIDITY_ADDED_TOPIC0, bad, 100, 3, "0xm4"));
    assert_eq!(e.c.stats.liquidity_added, 0);
    assert_eq!(e.c.stats.decode_failed, 4);
    // TradeStop: count first then decode
    send_log(&mut e.c, None, "0xlog", log_json("0x5c952063c7fc8610ffdb798152d69f0b9550762b", FM_TRADE_STOP_TOPIC0, bad, 100, 4, "0xm5"));
    assert_eq!(e.c.stats.trade_stop, 1);
    assert_eq!(e.c.stats.decode_failed, 5);
    // unknown topic
    send_log(&mut e.c, None, "0xlog", log_json("0x5c952063c7fc8610ffdb798152d69f0b9550762b", "0xdeadbeef", bad, 100, 5, "0xm6"));
    assert_eq!(e.c.stats.unknown_events, 1);
    // FL per-event stats malformed
    let mut fe = fl_env_with_section(base_section(Platform::Flap));
    open_and_ack(&mut fe.c, None, false);
    send_head(&mut fe.c, None, 100, 1700000000);
    send_log(&mut fe.c, None, "0xlog", log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", FL_TOKEN_CREATED_TOPIC0, bad, 100, 0, "0xfm1"));
    assert_eq!(fe.c.stats.token_created, 1); // FL counts tokenCreated before parse
    assert_eq!(fe.c.stats.decode_failed, 1);
    send_log(&mut fe.c, None, "0xlog", log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", FL_TOKEN_BOUGHT_TOPIC0, bad, 100, 1, "0xfm2"));
    assert_eq!(fe.c.stats.token_bought, 0);
    assert_eq!(fe.c.stats.decode_failed, 2);
    send_log(&mut fe.c, None, "0xlog", log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", FL_TOKEN_QUOTE_SET_TOPIC0, bad, 100, 2, "0xfm3"));
    assert_eq!(fe.c.stats.quote_set_events, 0);
    assert_eq!(fe.c.stats.decode_failed, 3);
    send_log(&mut fe.c, None, "0xlog", log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", FL_LAUNCHED_TO_DEX_TOPIC0, bad, 100, 3, "0xfm4"));
    assert_eq!(fe.c.stats.launched_to_dex, 0);
    assert_eq!(fe.c.stats.decode_failed, 4);
    send_log(&mut fe.c, None, "0xlog", log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", "0xunknown", bad, 100, 4, "0xfm5"));
    assert_eq!(fe.c.stats.unknown_events, 1);
    let s = fe.c.get_stats();
    assert_eq!(s["unknownTopic0"]["0xunknown"], 1);
    // unknown null topic (no topics?)
    send_log(&mut fe.c, None, "0xlog", json!({"address": "0x", "topics": [], "data": "0x", "blockNumber": "0x64", "logIndex": "0x5", "transactionHash": "0xfm6"}));
    let s = fe.c.get_stats();
    assert_eq!(s["unknownTopic0"]["null"], 1);
}

#[test]
fn fm_token_create_launch_price_q21_and_pool_register() {
    let tok = "0x0000000000000000000001000000000000000001";
    let mut sec = base_section(Platform::Fourmeme);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e = make_env(Platform::Fourmeme, sec);
    e.rpc.borrow_mut().block_number = Ok(0);
    // Q21: all-zero tm2 structure -> quote 0x0 permanently cached, maxRaising 0 -> no launch price
    e.rpc.borrow_mut().push_tm2(tok, Ok(Tm2TokenInfo { base: ZERO_ADDRESS.into(), quote: ZERO_ADDRESS.into(), max_raising_wei: "0".into() }));
    e.callbacks.borrow_mut().enable_token_create = true;
    open_and_ack(&mut e.c, None, false);
    send_head(&mut e.c, None, 500, 1700000000);
    let data = fm_create_data(tok, "TEST", "1000000000000000000000000000");
    send_log(&mut e.c, None, "0xlog", log_json("0x5c952063c7fc8610ffdb798152d69f0b9550762b", FM_TOKEN_CREATE_TOPIC0, &data, 500, 7, "0xCrt1"));
    assert_eq!(e.c.stats.create_decoded, 1);
    assert_eq!(e.c.token_quote_cache().get(tok).map(|s| s.as_str()), Some(ZERO_ADDRESS));
    // JS starts `_getTokenQuote` synchronously before `_tokenInfos` continuation
    // commits `_tokenQuote`; helper fails retries (1 + retryMaxAttempts = 4).
    assert_eq!(e.rpc.borrow().helper_calls.len(), 4);
    assert_eq!(e.factor.borrow().launch_prices.len(), 0);
    assert_eq!(e.factor.borrow().registers.len(), 1);
    let (rtok, reg) = e.factor.borrow().registers[0].clone();
    assert_eq!(rtok, tok);
    assert_eq!(reg.created_at_ms, 1700000000000.0);
    assert_eq!(reg.total_supply, 1e9);
    assert_eq!(reg.name, "TEST");
    assert_eq!(reg.symbol, "TEST");
    assert_eq!(reg.creator_address, "0x1111111111111111111111111111111111111111");
    assert_eq!(reg.create_tx_hash.as_deref(), Some("0xCrt1"));
    assert_eq!(reg.platform, "fourmeme");
    let added = e.pool.borrow().added.clone();
    assert_eq!(added.len(), 1);
    assert_eq!(added[0].token, tok);
    assert_eq!(added[0].chain, "bsc");
    assert_eq!(added[0].platform, "fourmeme");
    assert_eq!(added[0].data_source, "wss");
    assert_eq!(added[0].created_at, 1700000000.0);
    assert_eq!(added[0].current_price_usd, None);
    assert_eq!(added[0].creator_address, "0x1111111111111111111111111111111111111111");
    assert_eq!(e.c.stats.tokens_added_to_pool, 1);
    // ring seeded partial false
    assert!(e.c.ring.entries.contains_key(tok));
    assert!(!e.c.ring.entries.get(tok).unwrap().partial);
    assert_eq!(e.c.stats.ring_tokens, 1);
    // callback info
    let cb = e.callbacks.borrow().token_create[0].clone();
    assert_eq!(cb["token"], tok);
    assert_eq!(cb["creator"], "0x1111111111111111111111111111111111111111");
    assert_eq!(cb["requestId"], "7");
    assert_eq!(cb["totalSupply"], 1e9);
    assert_eq!(cb["blockNumber"], 500);
    assert_eq!(cb["blockTimeMs"], 1700000000000.0);
    assert_eq!(cb["txHash"], "0xCrt1");

    // normal launch price via maxRaising (rate 1 BNB pool)
    let tok2 = "0x0000000000000000000001000000000000000002";
    let mut e2 = make_env(Platform::Fourmeme, base_section(Platform::Fourmeme));
    e2.rpc.borrow_mut().block_number = Ok(0);
    e2.rpc.borrow_mut().push_tm2(tok2, Ok(Tm2TokenInfo { quote: ZERO_ADDRESS.into(), max_raising_wei: "14100000000000000000".into(), ..Default::default() }));
    open_and_ack(&mut e2.c, None, false);
    send_head(&mut e2.c, None, 500, 1700000000);
    let data2 = fm_create_data(tok2, "T2", "1000000000000000000000000000");
    send_log(&mut e2.c, None, "0xlog", log_json("0x5c952063c7fc8610ffdb798152d69f0b9550762b", FM_TOKEN_CREATE_TOPIC0, &data2, 500, 0, "0xcrt2"));
    let lp = e2.factor.borrow().launch_prices.clone();
    assert_eq!(lp.len(), 1);
    assert_eq!(lp[0].0, tok2);
    assert_eq!(lp[0].1, 4.496208e-9);
    // JS starts `_getTokenQuote` before `_tokenInfos` continuation commits cache.
    assert_eq!(e2.rpc.borrow().helper_calls.len(), 4);
    assert_eq!(e2.c.token_quote_cache().get(tok2).map(|s| s.as_str()), Some(ZERO_ADDRESS));
}

#[test]
fn fm_archive_quote_retry_exhaustion_and_skip_no_dedupe() {
    let tok = "0x0000000000000000000001000000000000000003";
    let trader = "0x0000000000000000000000000000000000000033";
    let mut sec = base_section(Platform::Fourmeme);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e = make_env(Platform::Fourmeme, sec);
    e.rpc.borrow_mut().block_number = Ok(0);
    // TokenCreate: tm2 fails -> no cache; then _getTokenQuote with blockTag 500: zero tokenManager then success BNB
    e.rpc.borrow_mut().push_helper(tok, Ok(HelperTokenInfo { token_manager: ZERO_ADDRESS.into(), quote: ZERO_ADDRESS.into(), ..Default::default() }));
    e.rpc.borrow_mut().push_helper(tok, Ok(HelperTokenInfo { token_manager: "0xtm".into(), quote: ZERO_ADDRESS.into(), ..Default::default() }));
    open_and_ack(&mut e.c, None, false);
    send_head(&mut e.c, None, 500, 1700000000);
    let data = fm_create_data(tok, "T", "1000000000000000000000000000");
    send_log(&mut e.c, None, "0xlog", log_json("0x5c952063c7fc8610ffdb798152d69f0b9550762b", FM_TOKEN_CREATE_TOPIC0, &data, 500, 0, "0xcrt3"));
    let calls = e.rpc.borrow().helper_calls.clone();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0], (tok.to_string(), Some(500)));
    assert_eq!(calls[1], (tok.to_string(), Some(500)));
    assert_eq!(e.c.stats.quote_token_not_visible, 1);
    assert_eq!(e.c.stats.quote_token_queried, 1);
    assert_eq!(e.c.stats.token_quote_await_count, 1);
    assert_eq!(e.c.token_quote_cache().get(tok).map(|s| s.as_str()), Some(ZERO_ADDRESS));

    // exhaustion: 4 errors -> 3 retried + 1 failed, await count 1, skip without dedupe
    let tok2 = "0x0000000000000000000001000000000000000004";
    for _ in 0..4 {
        e.rpc.borrow_mut().push_helper(tok2, Err("boom".into()));
    }
    let log = fm_trade_log(tok2, trader, "1000000000000000000", "1000000000000000000", 500, 1, "0xskip1");
    send_log(&mut e.c, None, "0xlog", log.clone());
    assert_eq!(e.c.stats.quote_token_query_retried, 3);
    assert_eq!(e.c.stats.quote_token_query_failed, 1);
    assert_eq!(e.c.stats.non_bnb_quote_skipped, 1);
    assert_eq!(e.c.stats.ticks_buffered, 0);
    assert_eq!(e.c.stats.token_quote_await_count, 2);
    assert!(e.logger.contains("盘型查询失败(tick 将跳过)"));
    // now success -> same log processes (not deduped because skipped path didn't record)
    e.rpc.borrow_mut().push_helper(tok2, Ok(HelperTokenInfo { token_manager: "0xtm".into(), quote: ZERO_ADDRESS.into(), ..Default::default() }));
    send_log(&mut e.c, None, "0xlog", log);
    assert_eq!(e.c.stats.duplicate_ticks, 0);
    assert_eq!(e.c.stats.ticks_buffered, 1);
    assert_eq!(e.c.stats.quote_token_queried, 2);
}

#[test]
fn fm_dust_graduation_and_bnb_quote_paths() {
    let tok = "0x0000000000000000000001000000000000000005";
    let quote = "0x0000000000000000000001000000000000000006";
    let trader = "0x0000000000000000000000000000000000000044";
    let mut sec = base_section(Platform::Fourmeme);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e = make_env(Platform::Fourmeme, sec);
    e.rpc.borrow_mut().block_number = Ok(0);
    e.callbacks.borrow_mut().enable_graduation = true;
    e.rpc.borrow_mut().push_helper(tok, Ok(HelperTokenInfo { token_manager: "0xtm".into(), quote: ZERO_ADDRESS.into(), ..Default::default() }));
    open_and_ack(&mut e.c, None, false);
    send_head(&mut e.c, None, 100, 1700000000);
    // dust cost 0.0009 BNB -> buffered but not fed to FA
    send_log(&mut e.c, None, "0xlog", fm_trade_log(tok, trader, "10000000000000000000", "900000000000000", 100, 0, "0xdust1"));
    assert_eq!(e.c.stats.ticks_buffered, 1);
    assert_eq!(e.factor.borrow().process_ticks.len(), 0);
    assert_eq!(e.c.tick_buffer[0].price_outlier, false);
    assert_eq!(e.c.tick_buffer[0].bnb_amount, 0.0009);
    // graduation BNB quote (0x0)
    let liq = log_json("0x5c952063c7fc8610ffdb798152d69f0b9550762b", FM_LIQUIDITY_ADDED_TOPIC0, &fm_liq_data(tok, "500000000000000000000", ZERO_ADDRESS, "2000000000000000000"), 100, 1, "0xgrad1");
    send_log(&mut e.c, None, "0xlog", liq);
    assert_eq!(e.c.stats.liquidity_added, 1);
    let g = e.callbacks.borrow().graduation[0].clone();
    assert_eq!(g["token"], tok);
    assert_eq!(g["offers"], 500.0);
    assert_eq!(g["quote"], ZERO_ADDRESS);
    assert_eq!(g["fundsBnb"], 2.0);
    assert_eq!(g["txHash"], "0xgrad1");
    // quote non-zero unavailable -> fundsBnb null
    let liq2 = log_json("0x5c952063c7fc8610ffdb798152d69f0b9550762b", FM_LIQUIDITY_ADDED_TOPIC0, &fm_liq_data(tok, "1", quote, "2000000000000000000"), 100, 2, "0xgrad2");
    send_log(&mut e.c, None, "0xlog", liq2);
    assert_eq!(e.c.stats.quote_rate_unavailable, 1);
    let g2 = e.callbacks.borrow().graduation[1].clone();
    assert_eq!(g2["token"], tok);
    assert_eq!(g2["quote"], quote);
    assert_eq!(g2["fundsBnb"], Value::Null);
    assert!(e.logger.contains("未换算"));
    // TradeStop decodes and logs
    let ts = log_json("0x5c952063c7fc8610ffdb798152d69f0b9550762b", FM_TRADE_STOP_TOPIC0, &format!("0x{}", pad_addr_u(tok)), 100, 3, "0xts");
    send_log(&mut e.c, None, "0xlog", ts);
    assert_eq!(e.c.stats.trade_stop, 1);
}

#[test]
fn fl_token_created_trades_quoteset_monotonic_and_graduation() {
    let tok = "0x0000000000000000000000000000000000007777";
    let quote = "0x0000000000000000000000000000000000008888";
    let trader = "0x0000000000000000000000000000000000009999";
    let mut sec = base_section(Platform::Flap);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e = fl_env_with_section(sec);
    e.callbacks.borrow_mut().enable_token_create = true;
    e.callbacks.borrow_mut().enable_quote_set = true;
    e.callbacks.borrow_mut().enable_graduation = true;
    open_and_ack(&mut e.c, None, false);
    send_head(&mut e.c, None, 100, 1700000000);
    // TokenCreated taxToken suffix 7777
    let cdata = fl_create_data(tok, "FLT", "1700000000", "42");
    send_log(&mut e.c, None, "0xlog", log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", FL_TOKEN_CREATED_TOPIC0, &cdata, 100, 0, "0xfc1"));
    assert_eq!(e.c.stats.token_created, 1);
    let reg = e.factor.borrow().registers[0].clone();
    assert_eq!(reg.0, tok);
    assert_eq!(reg.1.total_supply, 1e9); // FLAP_TOTAL_SUPPLY
    assert_eq!(reg.1.platform, "flap");
    let cb = e.callbacks.borrow().token_create[0].clone();
    assert_eq!(cb["eventTsSec"], 1700000000.0);
    assert_eq!(cb["nonce"], "42");
    assert_eq!(cb["taxToken"], true);
    assert_eq!(cb["meta"], "ipfs://meta");
    assert_eq!(cb["name"], "FLT");
    // BNB trade
    send_log(&mut e.c, None, "0xlog", fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, tok, trader, "3000000000000000000", "1000000000000000000", 100, 1, "0xft1"));
    assert_eq!(e.c.stats.token_bought, 1);
    assert_eq!(e.c.tick_buffer[0].quote_token, None);
    assert_eq!(e.c.tick_buffer[0].price_bnb, 3.0);
    assert_eq!(e.c.tick_buffer[0].platform, "flap");
    // sell
    send_log(&mut e.c, None, "0xlog", fl_trade_log(FL_TOKEN_SOLD_TOPIC0, tok, trader, "2000000000000000000", "1000000000000000000", 100, 2, "0xft2"));
    assert_eq!(e.c.stats.token_sold, 1);
    assert_eq!(e.c.tick_buffer[1].trade_type, "sell");
    // QuoteSet realtime applied + preheat (no pool -> negative cache)
    let qs = log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", FL_TOKEN_QUOTE_SET_TOPIC0, &fl_quote_set_data(tok, quote), 100, 3, "0xqs1");
    send_log(&mut e.c, None, "0xlog", qs);
    assert_eq!(e.c.stats.quote_set_events, 1);
    assert_eq!(e.callbacks.borrow().quote_set.len(), 1);
    assert_eq!(e.callbacks.borrow().quote_set[0]["token"], tok);
    assert_eq!(e.callbacks.borrow().quote_set[0]["quoteToken"], quote);
    assert_eq!(e.callbacks.borrow().quote_set[0]["blockNumber"], 100);
    assert_eq!(e.callbacks.borrow().quote_set[0]["logIndex"], 3);
    assert_eq!(e.callbacks.borrow().quote_set[0]["blockTimeMs"], 1700000000000.0);
    assert!(e.logger.contains("非 BNB 计价代币"));
    // monotonic dedupe: old block/equal position ignored
    let qs_old = log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", FL_TOKEN_QUOTE_SET_TOPIC0, &fl_quote_set_data(tok, ZERO_ADDRESS), 100, 3, "0xqs2");
    send_log(&mut e.c, None, "0xlog", qs_old);
    assert_eq!(e.c.stats.quote_set_events, 2);
    assert_eq!(e.callbacks.borrow().quote_set.len(), 1); // rejected -> no callback
    assert_eq!(e.c.non_bnb_quote_map().get(tok).map(|s| s.as_str()), Some(quote));
    // zero address at later position removes mapping
    let qs_zero = log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", FL_TOKEN_QUOTE_SET_TOPIC0, &fl_quote_set_data(tok, ZERO_ADDRESS), 100, 4, "0xqs3");
    send_log(&mut e.c, None, "0xlog", qs_zero);
    assert_eq!(e.callbacks.borrow().quote_set.len(), 2);
    assert_eq!(e.callbacks.borrow().quote_set[1]["quoteToken"], ZERO_ADDRESS);
    assert!(!e.c.non_bnb_quote_map().contains_key(tok));
    // LaunchedToDEX BNB
    let launch = log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", FL_LAUNCHED_TO_DEX_TOPIC0, &fl_launch_data(tok, "0x0000000000000000000000000000000000000b01", "500000000000000000000", "3000000000000000000"), 100, 5, "0xL1");
    send_log(&mut e.c, None, "0xlog", launch);
    assert_eq!(e.c.stats.launched_to_dex, 1);
    let g = e.callbacks.borrow().graduation[0].clone();
    assert_eq!(g["token"], tok);
    assert_eq!(g["dexPool"], "0x0000000000000000000000000000000000000b01");
    assert_eq!(g["tokenAmount"], 500.0);
    assert_eq!(g["fundsBnb"], 3.0);
    assert_eq!(g["fundsQuote"], Value::Null);
    assert_eq!(g["quoteToken"], Value::Null);
    // LaunchedToDEX non-bnb with rate unavailable -> fundsBnb null, fundsQuote original
    let qs_back = log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", FL_TOKEN_QUOTE_SET_TOPIC0, &fl_quote_set_data(tok, quote), 100, 6, "0xqs4");
    send_log(&mut e.c, None, "0xlog", qs_back);
    let launch2 = log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", FL_LAUNCHED_TO_DEX_TOPIC0, &fl_launch_data(tok, "0x0000000000000000000000000000000000000b02", "500000000000000000000", "4000000000000000000"), 100, 7, "0xL2");
    send_log(&mut e.c, None, "0xlog", launch2);
    let g2 = e.callbacks.borrow().graduation[1].clone();
    assert_eq!(g2["token"], tok);
    assert_eq!(g2["fundsBnb"], Value::Null);
    assert_eq!(g2["fundsQuote"], 4.0);
    assert_eq!(g2["quoteToken"], quote);
    // LaunchedToDEX non-bnb with rate success: set pair reserves rate 0.5, advance past neg ttl
    let pair = "0xpairQ";
    {
        let mut r = e.rpc.borrow_mut();
        r.pairs.insert((quote.into(), WBNB_BSC.into()), Some(pair.into()));
        r.reserves.insert(pair.into(), ("1000000".into(), "500000000000000000".into())); // rate 0.5 (1 quote = 0.5 WBNB)
        r.token0.insert(pair.into(), quote.into());
        r.decimals.insert(quote.into(), 6.0);
    }
    e.clock.advance(60001.0);
    let launch3 = log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", FL_LAUNCHED_TO_DEX_TOPIC0, &fl_launch_data(tok, "0x0000000000000000000000000000000000000b03", "500000000000000000000", "4000000000000000000"), 100, 8, "0xL3");
    send_log(&mut e.c, None, "0xlog", launch3);
    let g3 = e.callbacks.borrow().graduation[2].clone();
    assert_eq!(g3["fundsBnb"], 2.0);
    assert_eq!(g3["fundsQuote"], 4.0);
    assert_eq!(g3["quoteToken"], quote);
}

#[test]
fn fl_blind_window_stash_whitelist_retry_replay_and_stop() {
    let hist_tok = "0x0000000000000000000000000000000000000a01";
    let new_tok = "0x0000000000000000000000000000000000000a02";
    let quote = "0x0000000000000000000000000000000000000a03";
    let trader = "0x0000000000000000000000000000000000000a04";
    let mut sec = base_section(Platform::Flap);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e = make_env(Platform::Flap, sec);
    e.rpc.borrow_mut().block_number = Ok(1100);
    // First backfill logs fetch fails -> settled false, retry timer 30s
    e.rpc.borrow_mut().logs_by_range.insert((0, 1100), Err("rpc down".into()));
    open_and_ack(&mut e.c, None, false);
    send_head(&mut e.c, None, 100, 1700000000);
    assert!(e.logger.contains("TokenQuoteSet 启动回放失败(30s 后重试)"));
    assert!(e.logger.warn_count() > 0);
    // history trade -> stashed
    send_log(&mut e.c, None, "0xlog", fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, hist_tok, trader, "2000000000000000000", "1000000000000000000", 100, 0, "0xh1"));
    assert_eq!(e.c.stats.pending_during_backfill, 1);
    assert_eq!(e.c.pending_during_backfill_len(), 1);
    assert_eq!(e.c.stats.token_bought, 0);
    // session-created token -> bypass whitelist; trade processed immediately
    let cdata = fl_create_data(new_tok, "NEW", "1700000000", "1");
    send_log(&mut e.c, None, "0xlog", log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", FL_TOKEN_CREATED_TOPIC0, &cdata, 100, 1, "0xfc9"));
    assert_eq!(e.c.stats.token_created, 1);
    send_log(&mut e.c, None, "0xlog", fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, new_tok, trader, "2000000000000000000", "1000000000000000000", 100, 2, "0xh2"));
    assert_eq!(e.c.stats.session_bypass_during_backfill, 1);
    assert_eq!(e.c.stats.token_bought, 1);
    // realtime QuoteSet mapping -> token bypasses stash
    let qtok = "0x0000000000000000000000000000000000000a05";
    send_log(&mut e.c, None, "0xlog", log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", FL_TOKEN_QUOTE_SET_TOPIC0, &fl_quote_set_data(qtok, quote), 100, 3, "0xqs9"));
    send_log(&mut e.c, None, "0xlog", fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, qtok, trader, "2000000000000000000", "1000000000000000000", 100, 4, "0xh3"));
    assert_eq!(e.c.stats.session_bypass_during_backfill, 2);
    // quote conversion for qtok fails (no pool) -> skipped (not counted tokenBought)
    assert_eq!(e.c.stats.non_bnb_quote_skipped, 1);
    // malformed trade decode failure -> conservatively stashed (no decodeFailed yet)
    send_log(&mut e.c, None, "0xlog", log_json("0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0", FL_TOKEN_BOUGHT_TOPIC0, "0x1234", 100, 5, "0xbad1"));
    assert_eq!(e.c.stats.pending_during_backfill, 2);
    assert_eq!(e.c.stats.decode_failed, 0);
    // retry at 30s succeeds
    e.rpc.borrow_mut().logs_by_range.insert((0, 1100), Ok(vec![]));
    e.clock.advance(30000.0);
    e.c.pump_timers(None);
    assert_eq!(e.c.stats.pending_during_backfill, 0);
    assert_eq!(e.c.stats.pending_backfill_flushed, 2);
    // history trade replayed as BNB -> token_bought increment (plus new_tok earlier = 2)
    assert_eq!(e.c.stats.token_bought, 2);
    // malformed replay counted decodeFailed
    assert_eq!(e.c.stats.decode_failed, 1);
    assert!(e.logger.contains("回放缺口暂存重放完成"));
    assert!(e.logger.contains("TokenQuoteSet 启动回放完成"));

    // stop while unsettled discards pending with warn
    let mut sec2 = base_section(Platform::Flap);
    sec2["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e2 = make_env(Platform::Flap, sec2);
    e2.rpc.borrow_mut().block_number = Ok(1100);
    e2.rpc.borrow_mut().logs_by_range.insert((0, 1100), Err("down".into()));
    open_and_ack(&mut e2.c, None, false);
    send_head(&mut e2.c, None, 100, 1700000000);
    send_log(&mut e2.c, None, "0xlog", fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, hist_tok, trader, "2000000000000000000", "1000000000000000000", 100, 0, "0xs1"));
    assert_eq!(e2.c.stats.pending_during_backfill, 1);
    e2.c.stop(None);
    assert_eq!(e2.c.stats.pending_during_backfill, 0);
    assert_eq!(e2.c.pending_during_backfill_len(), 0);
    assert!(e2.logger.contains("停止时 QuoteSet 回放未完成，丢弃暂存事件 1 条"));
}

#[test]
fn fl_quote_backfill_db_load_sort_watermark_and_chunks() {
    let q1 = "0x0000000000000000000000000000000000000b01";
    let q2 = "0x0000000000000000000000000000000000000b02";
    let a = "0x0000000000000000000000000000000000000b10";
    let b = "0x0000000000000000000000000000000000000b11";
    let c = "0x0000000000000000000000000000000000000b12";
    let mut sec = base_section(Platform::Flap);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e = make_env(Platform::Flap, sec);
    e.rpc.borrow_mut().block_number = Ok(2500);
    // DB rows unordered: A->Q1@10/1, A->ZERO@12/0, A->Q2@11/0, B->Q1@9/0, invalid missing quoteToken
    e.db.borrow_mut().select_queue.push_back(Ok(vec![
        json!({"id": 1, "payload": {"token": a.to_uppercase(), "quoteToken": q1.to_uppercase(), "blockNumber": 10, "logIndex": 1}}),
        json!({"id": 2, "payload": {"token": a, "quoteToken": ZERO_ADDRESS, "blockNumber": 12, "logIndex": 0}}),
        json!({"id": 3, "payload": {"token": a, "quoteToken": q2, "blockNumber": 11, "logIndex": 0}}),
        json!({"id": 4, "payload": {"token": b, "quoteToken": q1, "blockNumber": 9, "logIndex": 0}}),
        json!({"id": 5, "payload": {"token": b, "blockNumber": 20, "logIndex": 0}}),
    ]));
    // watermark=12 -> from=max(0,12-100)=0; chunks (0..1999),(2000..2500)
    let log1 = RawLog {
        address: "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0".into(),
        topics: vec![FL_TOKEN_QUOTE_SET_TOPIC0.into()],
        data: fl_quote_set_data(c, q2),
        block_number: Some("0x1e".into()),
        log_index: Some("0x1".into()),
        transaction_hash: "0xtq1".into(),
    };
    let log2 = RawLog {
        address: "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0".into(),
        topics: vec![FL_TOKEN_QUOTE_SET_TOPIC0.into()],
        data: fl_quote_set_data(c, zzz()),
        block_number: Some("0x9c4".into()),
        log_index: Some("0x0".into()),
        transaction_hash: "0xtq2".into(),
    };
    e.rpc.borrow_mut().logs_by_range.insert((0, 1999), Ok(vec![log1]));
    e.rpc.borrow_mut().logs_by_range.insert((2000, 2500), Ok(vec![log2]));
    open_and_ack(&mut e.c, None, false);
    assert_eq!(e.c.stats.quote_set_persist_loaded, 4);
    // after DB load: A went Q1@10 -> Q2@11 -> ZERO@12 (removed), B->Q1; C from logs: Q2@30 then ZERO@2500 removed
    assert!(!e.c.non_bnb_quote_map().contains_key(a));
    assert_eq!(e.c.non_bnb_quote_map().get(b).map(|s| s.as_str()), Some(q1));
    assert!(!e.c.non_bnb_quote_map().contains_key(c));
    assert_eq!(e.c.stats.quote_set_backfilled, 2);
    assert_eq!(e.c.quote_set_blocks_map().get(a), Some(&(12.0, 0.0)));
    assert!(e.logger.contains("QuoteSet 持久映射加载: 4 条 → 非BNB计价=1 水位=12"), "{:?}", e.logger.messages());
    assert!(e.logger.contains("blocks 0→2500（水位=12 增量） events=2 applied后非BNB计价=1 rpc=rpc.ankr.com"), "{:?}", e.logger.messages());
    // select query ordered by id asc with kind/platform filters, then dedupe? (no token create backfill callback off)
    let selects = e.db.borrow().selects.clone();
    assert!(selects.len() >= 1);
    let q = &selects[0];
    assert_eq!(q.table, "wss_events");
    assert_eq!(q.columns, vec!["id".to_string(), "payload".to_string()]);
    assert!(q.order.is_some());
    assert_eq!(q.limit, Some(1000));

    // DB error -> backfill retries with wrapped message
    let mut e2 = make_env(Platform::Flap, base_section(Platform::Flap));
    e2.rpc.borrow_mut().block_number = Ok(0);
    e2.db.borrow_mut().select_queue.push_back(Err(DbError::new("db down")));
    open_and_ack(&mut e2.c, None, false);
    // default to_block 0 with db fail -> QuoteSet 持久映射加载失败 msg
    assert!(e2.logger.contains("TokenQuoteSet 启动回放失败(30s 后重试): QuoteSet 持久映射加载失败: db down"));
}

fn zzz() -> &'static str {
    ZERO_ADDRESS
}

#[test]
fn pending_logs_lat4_fallback_head_backfill_and_caps() {
    let tok = "0x0000000000000000000000000000000000000c01";
    let trader = "0x0000000000000000000000000000000000000c02";
    let mut sec = base_section(Platform::Fourmeme);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    sec["tickBuffer"]["flushIntervalMs"] = json!(100000);
    let mut e = make_env(Platform::Fourmeme, sec);
    e.rpc.borrow_mut().block_number = Ok(0);
    e.rpc.borrow_mut().push_helper(tok, Ok(HelperTokenInfo { token_manager: "0xtm".into(), quote: ZERO_ADDRESS.into(), ..Default::default() }));
    open_and_ack(&mut e.c, None, false);
    // log at unknown block 200 -> pending, no decode yet
    let log = fm_trade_log(tok, trader, "1000000000000000000", "1000000000000000000", 200, 0, "0xp1");
    send_log(&mut e.c, None, "0xlog", log.clone());
    assert_eq!(e.c.stats.pending_logs_resolved, 0);
    assert_eq!(e.c.stats.logs_received, 1);
    assert_eq!(e.c.get_stats()["pendingLogs"], 1);
    assert_eq!(e.c.stats.ticks_buffered, 0);
    // immediately: no fallback yet
    e.c.pump_timers(None);
    let sent_before = e.c.sent_frames.len();
    assert_eq!(sent_before, 2); // only subscriptions
    // advance 300ms -> fallback rpc for block 200
    e.clock.advance(300.0);
    send_log(&mut e.c, None, "0xlog", fm_trade_log(tok, trader, "1000000000000000000", "1000000000000000000", 201, 1, "0xp2"));
    // only the older log (age 300) gets fallback RPC; block 201 is still within grace
    assert_eq!(e.c.stats.pending_logs_fallback_rpc, 1);
    let frames: Vec<Value> = e.c.sent_frames.clone();
    let f200 = frames.iter().find(|f| f.get("method") == Some(&json!("eth_getBlockByNumber"))).unwrap();
    assert_eq!(f200["id"], 100);
    assert_eq!(f200["params"], json!(["0xc8", false]));
    // respond with block time for block 200 -> resolves pending p1
    let resp = json!({"jsonrpc": "2.0", "id": f200["id"], "result": {"timestamp": "0x6553f100"}});
    e.c.on_ws_frame(&resp.to_string(), None).unwrap();
    assert_eq!(e.c.stats.pending_logs_resolved, 1);
    assert_eq!(e.c.stats.pending_wait_count, 1);
    assert!(e.c.stats.pending_wait_ms_sum >= 300.0);
    let row = &e.c.tick_buffer[0];
    assert_eq!(row.block_time, "2023-11-14T22:13:20.000Z");
    assert_eq!(row.block_number, 200.0);
    // block 201 still pending; after grace timer it gets fallback RPC id 101
    assert_eq!(e.c.get_stats()["pendingLogs"], 1);
    e.clock.advance(300.0);
    e.c.pump_timers(None);
    assert_eq!(e.c.stats.pending_logs_fallback_rpc, 2);
    let f201 = e.c.sent_frames.iter().find(|f| f.get("id") == Some(&json!(101)) && f.get("method") == Some(&json!("eth_getBlockByNumber"))).cloned().unwrap();
    let bad_resp = json!({"jsonrpc": "2.0", "id": f201["id"], "result": {}});
    e.c.on_ws_frame(&bad_resp.to_string(), None).unwrap();
    assert_eq!(e.c.stats.pending_logs_resolved, 1);
    let frames_len = e.c.sent_frames.len();
    e.clock.advance(1000.0);
    e.c.pump_timers(None);
    // no retry frame for block 201 (rpcRequested=true Q8)
    let block_reqs_201 = e.c.sent_frames.iter().filter(|f| f.get("method") == Some(&json!("eth_getBlockByNumber")) && f.get("params").and_then(|p| p.get(0)) == Some(&json!("0xc9"))).count();
    assert_eq!(block_reqs_201, 1);
    assert!(e.c.sent_frames.len() >= frames_len);
    // head backfills pending 201
    send_head(&mut e.c, None, 201, 1700000100);
    assert_eq!(e.c.stats.pending_logs_resolved, 2);
    assert_eq!(e.c.get_stats()["pendingLogs"], 0);
    assert_eq!(e.c.tick_buffer.len(), 2);
    // block time cache cap 600: send 601 heads -> size 600, smallest removed
    for bn in 1000..=1600u64 {
        send_head(&mut e.c, None, bn, 1700001000 + bn);
    }
    assert_eq!(e.c.get_stats()["blockTimeCacheSize"], 600);
    // heads 1000 pruned? 601 heads after existing; 601+? total keys > 600 sorted removes smallest: existing 200,201 + 1000..1600 => 603 keys? Hmm 2+601=603 -> removes 3 smallest -> 200,201,1000 removed; 1001..1600 remain 600.
    // block 200 old pruned -> log pending again
    send_log(&mut e.c, None, "0xlog", fm_trade_log(tok, trader, "1000000000000000000", "1000000000000000000", 200, 2, "0xp3"));
    assert_eq!(e.c.get_stats()["pendingLogs"], 1);
    // pending cap 2000
    e.clock.advance(1000.0);
    for i in 0..2001u64 {
        send_log(&mut e.c, None, "0xlog", fm_trade_log(tok, trader, "1000000000000000000", "1000000000000000000", 5000 + i, 0, &format!("0xcap{}", i)));
    }
    assert_eq!(e.c.get_stats()["pendingLogs"], 2000);
    // newest kept: first of last 2000 is block 5001 => respond/head for 5001 resolves, for 5000 not present
    let before = e.c.stats.pending_logs_resolved;
    send_head(&mut e.c, None, 5001, 1700001000);
    assert_eq!(e.c.stats.pending_logs_resolved, before + 1);
}

#[test]
fn rpc_request_channel_timeout_disconnect_stop_and_arbitration() {
    let mut e = make_env(Platform::Fourmeme, base_section(Platform::Fourmeme));
    // not open
    let err = e.c.request_rpc("eth_test", json!([]), 8000.0).unwrap_err();
    assert_eq!(err, "wss_not_open");
    assert_eq!(e.c.stats.wss_rpc_errors, 1);
    open_and_ack(&mut e.c, None, false);
    // resolve
    let id = e.c.request_rpc("eth_test", json!(["a"]), 8000.0).unwrap();
    assert_eq!(id, 100);
    assert_eq!(e.c.stats.wss_rpc_requests, 1);
    let last = e.c.sent_frames.last().unwrap().clone();
    assert_eq!(last["method"], "eth_test");
    assert_eq!(last["params"], json!(["a"]));
    e.c.on_ws_frame(&json!({"jsonrpc":"2.0","id":100,"result":{"ok":1}}).to_string(), None).unwrap();
    assert_eq!(e.c.take_rpc_result(100).unwrap().unwrap()["result"]["ok"], 1);
    assert!(e.c.take_rpc_result(100).is_none());
    // error frame
    let id2 = e.c.request_rpc("eth_err", json!([]), 8000.0).unwrap();
    assert_eq!(id2, 101);
    e.c.on_ws_frame(&json!({"jsonrpc":"2.0","id":101,"error":{"code":-32000,"message":"boom"}}).to_string(), None).unwrap();
    let r = e.c.take_rpc_result(101).unwrap().unwrap_err();
    assert!(r.starts_with("wss_rpc_error: "));
    assert!(r.contains("boom"));
    assert_eq!(e.c.stats.wss_rpc_errors, 2);
    // timeout
    let id3 = e.c.request_rpc("eth_slow", json!([]), 5000.0).unwrap();
    e.clock.advance(5000.0);
    e.c.pump_timers(None);
    let r = e.c.take_rpc_result(id3).unwrap().unwrap_err();
    assert_eq!(r, "wss_rpc_timeout: eth_slow");
    assert_eq!(e.c.stats.wss_rpc_errors, 3);
    // disconnect rejects pending with wss_connection_closed
    let id4 = e.c.request_rpc("eth_disc", json!([]), 8000.0).unwrap();
    e.c.on_ws_close(1001, "bye");
    let r = e.c.take_rpc_result(id4).unwrap().unwrap_err();
    assert_eq!(r, "wss_connection_closed");
    assert_eq!(e.c.stats.wss_rpc_errors, 4);
    assert_eq!(e.c.stats.reconnects, 1);
    // stop rejects pending with wss_stopped
    let mut e2 = make_env(Platform::Fourmeme, base_section(Platform::Fourmeme));
    open_and_ack(&mut e2.c, None, false);
    let id5 = e2.c.request_rpc("eth_stop", json!([]), 8000.0).unwrap();
    e2.c.stop(None);
    let r = e2.c.take_rpc_result(id5).unwrap().unwrap_err();
    assert_eq!(r, "wss_stopped");
    assert_eq!(e2.c.stats.wss_rpc_errors, 1);
    // id>=100 arbitration: block time request id wins over rpcPending? (shared rpcId prevents collision;
    // test response matching blockTimeRequests is handled as block time)
    let mut e3 = make_env(Platform::Fourmeme, base_section(Platform::Fourmeme));
    e3.rpc.borrow_mut().block_number = Ok(0);
    open_and_ack(&mut e3.c, None, false);
    send_log(&mut e3.c, None, "0xlog", fm_trade_log("0x0000000000000000000000000000000000000d00", "0x0000000000000000000000000000000000000d01", "1000000000000000000", "1000000000000000000", 900, 0, "0xarb1"));
    e3.clock.advance(300.0);
    send_log(&mut e3.c, None, "0xlog", fm_trade_log("0x0000000000000000000000000000000000000d00", "0x0000000000000000000000000000000000000d01", "1000000000000000000", "1000000000000000000", 901, 0, "0xarb2"));
    assert_eq!(e3.c.stats.pending_logs_fallback_rpc, 1);
    // respond id 100 with timestamp: processed as block time, not rpc result
    e3.c.on_ws_frame(&json!({"jsonrpc":"2.0","id":100,"result":{"timestamp":"0x6553f100"}}).to_string(), None).unwrap();
    assert!(e3.c.take_rpc_result(100).is_none());
    assert_eq!(e3.c.stats.pending_logs_resolved, 1);
}

#[test]
fn timers_reconnect_heartbeat_force_and_stop_cleanup() {
    let mut e = make_env(Platform::Fourmeme, base_section(Platform::Fourmeme));
    e.c.start().unwrap();
    assert_eq!(e.ws.connects.borrow().len(), 1);
    // not open: heartbeat at 30s schedules reconnect
    e.clock.advance(30000.0);
    e.c.pump_timers(None);
    assert_eq!(e.c.stats.reconnects, 1);
    assert_eq!(e.c.stats.reconnects, 1);
    assert_eq!(*e.ws.terminates.borrow(), 1); // CONNECTING -> terminate
    // reconnect at +2000 -> connect, delay doubled to 4000
    e.clock.advance(2000.0);
    e.c.pump_timers(None);
    assert_eq!(e.ws.connects.borrow().len(), 2);
    // forceReconnect while timer pending returns false; otherwise true
    e.c.on_ws_close(0, "");
    // peerClose sets readyState=CLOSED first -> _scheduleReconnect calls close()
    // (not terminate) on the old socket, matching FakeWebSocket/hermetic parity.
    assert_eq!(*e.ws.closes.borrow(), 1);
    assert_eq!(*e.ws.terminates.borrow(), 1);
    assert!(!e.c.force_reconnect(None));
    e.clock.advance(4000.0);
    e.c.pump_timers(None);
    assert_eq!(e.ws.connects.borrow().len(), 3);
    // open resets via heartbeat when OPEN; ping interval timer
    e.c.on_ws_open(None);
    e.clock.advance(10000.0);
    e.c.pump_timers(None);
    assert_eq!(e.ws.pings.borrow().len(), 1);
    // stop clears timers & closes ws
    e.c.stop(None);
    assert_eq!(*e.ws.closes.borrow(), 2);
    let connects_before = e.ws.connects.borrow().len();
    e.clock.advance(100000.0);
    e.c.pump_timers(None);
    assert_eq!(e.ws.connects.borrow().len(), connects_before);
    assert_eq!(e.ws.pings.borrow().len(), 1);
}

#[test]
fn tick_buffer_watermark_and_flush_bisect_never_drop() {
    // watermark timing
    let mut sec = base_section(Platform::Flap);
    sec["tickBuffer"]["flushIntervalMs"] = json!(100000);
    sec["tickBuffer"]["flushThreshold"] = json!(100000);
    sec["tickBuffer"]["alertThresholdRows"] = json!(5);
    sec["tickBuffer"]["alertReAlertMs"] = json!(150);
    let mut e = make_env(Platform::Flap, sec);
    e.rpc.borrow_mut().block_number = Ok(0);
    open_and_ack(&mut e.c, None, false);
    send_head(&mut e.c, None, 100, 1700000000);
    let tok = "0x0000000000000000000000000000000000000e01";
    let trader = "0x0000000000000000000000000000000000000e02";
    for i in 0..5u64 {
        send_log(&mut e.c, None, "0xlog", fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, tok, trader, "1000000000000000000", "1000000000000000000", 100, i, &format!("0xw{}", i)));
    }
    assert_eq!(e.c.tick_buffer.len(), 5);
    assert_eq!(e.c.stats.tick_buffer_high_watermark_alerts, 1);
    assert_eq!(e.c.stats.tick_buffer_high_watermark_peak, 5);
    assert_eq!(*e.hooks.hwm.borrow(), vec![5]);
    assert!(e.logger.contains("[TickBuffer高水位] buffer=5 阈值=5 累计写失败=0"));
    for i in 5..25u64 {
        send_log(&mut e.c, None, "0xlog", fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, tok, trader, "1000000000000000000", "1000000000000000000", 100, i, &format!("0xw{}", i)));
    }
    assert_eq!(e.c.tick_buffer.len(), 25);
    assert_eq!(e.c.stats.tick_buffer_high_watermark_alerts, 1); // throttled
    assert_eq!(e.c.stats.tick_buffer_high_watermark_peak, 5);
    e.clock.advance(160.0);
    send_log(&mut e.c, None, "0xlog", fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, tok, trader, "1000000000000000000", "1000000000000000000", 100, 25, "0xw25"));
    assert_eq!(e.c.tick_buffer.len(), 26);
    assert_eq!(e.c.stats.tick_buffer_high_watermark_alerts, 2);
    assert_eq!(e.c.stats.tick_buffer_high_watermark_peak, 26);
    // no drop: 26 rows in ring too
    assert_eq!(e.c.ring.pull(tok, 3000, 300).unwrap().rows.len(), 26);
    // flush manually -> 26 written
    e.c.flush_tick_buffer();
    assert_eq!(e.c.tick_buffer.len(), 0);
    assert_eq!(e.c.stats.ticks_written, 26);
    let ups = e.db.borrow().upserts.clone();
    assert_eq!(ups.len(), 1);
    assert_eq!(ups[0].0, "wss_price_ticks");
    assert_eq!(ups[0].2, "tx_hash,log_index");
    assert_eq!(ups[0].3, true);
    assert_eq!(ups[0].1.len(), 26);
    assert_eq!(ups[0].1[0]["experiment_id"], Value::Null);
    // recovery once
    send_log(&mut e.c, None, "0xlog", fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, tok, trader, "1000000000000000000", "1000000000000000000", 100, 30, "0xw30"));
    assert!(e.logger.contains("[TickBuffer高水位恢复] buffer=1 已回落至阈值 5 以下"));
    let recover_count = e.logger.messages().iter().filter(|m| m.contains("高水位恢复")).count();
    assert_eq!(recover_count, 1);
    send_log(&mut e.c, None, "0xlog", fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, tok, trader, "1000000000000000000", "1000000000000000000", 100, 31, "0xw31"));
    assert_eq!(e.logger.messages().iter().filter(|m| m.contains("高水位恢复")).count(), 1);
    e.clock.advance(160.0);
    for i in 32..36u64 {
        send_log(&mut e.c, None, "0xlog", fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, tok, trader, "1000000000000000000", "1000000000000000000", 100, i, &format!("0xw{}", i)));
    }
    assert_eq!(e.c.stats.tick_buffer_high_watermark_alerts, 3);
}

#[test]
fn flush_bisect_data_errors_network_unshift_and_dryrun() {
    // bisect: 4 rows, one bad token triggers data error on batches containing it
    let mut sec = base_section(Platform::Flap);
    sec["tickBuffer"]["flushIntervalMs"] = json!(100000);
    sec["tickBuffer"]["flushThreshold"] = json!(4);
    sec["tickBuffer"]["batchSize"] = json!(10);
    let mut e = make_env(Platform::Flap, sec);
    e.rpc.borrow_mut().block_number = Ok(0);
    open_and_ack(&mut e.c, None, false);
    send_head(&mut e.c, None, 100, 1700000000);
    let trader = "0x0000000000000000000000000000000000000f02";
    let good1 = "0x0000000000000000000000000000000000000f11";
    let bad = "0x0000000000000000000000000000000000000f12";
    let good2 = "0x0000000000000000000000000000000000000f13";
    let good3 = "0x0000000000000000000000000000000000000f14";
    {
        let mut db = e.db.borrow_mut();
        db.upsert_handler = Some(Box::new(|rows: &[Value]| {
            if rows.iter().any(|r| r["token_address"].as_str() == Some("0x0000000000000000000000000000000000000f12")) {
                Err(DbError::new("bad value for type numeric"))
            } else {
                Ok(())
            }
        }));
    }
    for (i, tok) in [good1, bad, good2, good3].iter().enumerate() {
        send_log(&mut e.c, None, "0xlog", fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, tok, trader, "1000000000000000000", "1000000000000000000", 100, i as u64, &format!("0xbis{}", i)));
    }
    // 4th push triggers flush; bisect drops only bad row
    assert_eq!(e.c.tick_buffer.len(), 0);
    assert_eq!(e.c.stats.ticks_written, 3);
    assert_eq!(e.c.stats.ticks_flush_failed, 1);
    assert!(e.logger.contains("tick 字段非法已丢弃"));
    let ups = e.db.borrow().upserts.clone();
    // calls: top(4), left(2), leaf(1) good1+leaf(1) bad, right(2)
    assert_eq!(ups.len(), 5);
    assert_eq!(ups[0].1.len(), 4);
    assert_eq!(ups[1].1.len(), 2);
    assert_eq!(ups[2].1.len(), 1);
    assert_eq!(ups[2].1[0]["token_address"], good1);
    assert_eq!(ups[3].1.len(), 1);
    assert_eq!(ups[3].1[0]["token_address"], bad);
    assert_eq!(ups[4].1.len(), 2);

    // network error unshifts batch back, preserves order; multi-batch partial
    let mut sec2 = base_section(Platform::Flap);
    sec2["tickBuffer"]["flushIntervalMs"] = json!(100000);
    sec2["tickBuffer"]["flushThreshold"] = json!(1000);
    sec2["tickBuffer"]["batchSize"] = json!(2);
    let mut e2 = make_env(Platform::Flap, sec2);
    e2.rpc.borrow_mut().block_number = Ok(0);
    open_and_ack(&mut e2.c, None, false);
    send_head(&mut e2.c, None, 100, 1700000000);
    for i in 0..3u64 {
        send_log(&mut e2.c, None, "0xlog", fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, good1, trader, "1000000000000000000", "1000000000000000000", 100, i, &format!("0xnet{}", i)));
    }
    assert_eq!(e2.c.tick_buffer.len(), 3);
    e2.db.borrow_mut().upsert_error = Some(DbError::new("network timeout"));
    e2.c.flush_tick_buffer();
    assert_eq!(e2.c.tick_buffer.len(), 3);
    assert_eq!(e2.c.stats.ticks_written, 0);
    assert_eq!(e2.c.stats.ticks_flush_failed, 2);
    assert_eq!(e2.c.tick_buffer[0].tx_hash, "0xnet0");
    assert_eq!(e2.c.tick_buffer[2].tx_hash, "0xnet2");
    e2.db.borrow_mut().upsert_error = None;
    e2.c.flush_tick_buffer();
    assert_eq!(e2.c.tick_buffer.len(), 0);
    assert_eq!(e2.c.stats.ticks_written, 3);
    // duplicate error counts written
    for i in 0..2u64 {
        send_log(&mut e2.c, None, "0xlog", fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, good1, trader, "1000000000000000000", "1000000000000000000", 100, 10 + i, &format!("0xdup{}", i)));
    }
    e2.db.borrow_mut().upsert_error = Some(DbError::with_code("23505", "duplicate key value"));
    e2.c.flush_tick_buffer();
    assert_eq!(e2.c.tick_buffer.len(), 0);
    assert_eq!(e2.c.stats.ticks_written, 5);
    assert_eq!(e2.c.stats.ticks_flush_failed, 2);
    // dry run: discards buffer without db call
    let mut sec3 = base_section(Platform::Flap);
    sec3["dryRun"] = json!(true);
    sec3["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e3 = make_env(Platform::Flap, sec3);
    e3.rpc.borrow_mut().block_number = Ok(0);
    open_and_ack(&mut e3.c, None, false);
    send_head(&mut e3.c, None, 100, 1700000000);
    send_log(&mut e3.c, None, "0xlog", fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, good1, trader, "1000000000000000000", "1000000000000000000", 100, 0, "0xdry1"));
    assert_eq!(e3.c.tick_buffer.len(), 1);
    e3.c.flush_tick_buffer();
    assert_eq!(e3.c.tick_buffer.len(), 0);
    assert_eq!(e3.db.borrow().upserts.len(), 0);
    assert_eq!(e3.c.stats.ticks_written, 0);
}

#[test]
fn router_integration_two_phase_wallet_shapes_fm14_fl13_and_router_malformed() {
    let user_hex = "aa".repeat(20);
    let pad_aa = format!("{:0>64}", user_hex);
    let router_tx = "0xabababababababababababababababababababababababababababababababab";
    // FM with resolver
    let tok = "0x0000000000000000000000000000000000001a01";
    let trader = "0x0000000000000000000000000000000000001a02";
    let mut sec = base_section(Platform::Fourmeme);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e = make_env(Platform::Fourmeme, sec);
    e.rpc.borrow_mut().block_number = Ok(0);
    e.rpc.borrow_mut().push_helper(tok, Ok(HelperTokenInfo { token_manager: "0xtm".into(), quote: ZERO_ADDRESS.into(), ..Default::default() }));
    let rcfg = SenderResolveConfig { retry_limit: 0.0, ..SenderResolveConfig::default_config() };
    let mut resolver = richer_collector::sender_resolver::SenderResolver::new(
        rcfg,
        EnvConfig::new(),
        Rc::new(e.clock.clone()),
        e.logger.clone(),
        None,
    );
    open_and_ack(&mut e.c, Some(&mut resolver), true);
    send_head(&mut e.c, Some(&mut resolver), 100, 1700000000);
    // malformed router frame (topics [null]) -> decodeFailed++, routerEvents++, subsequent frames still processed
    let bad_router = log_json(GMGN_ROUTER_ADDRESS, ROUTER_SWAP_TOPIC0, "0x", 100, 0, router_tx);
    let mut bad_router = bad_router;
    bad_router["topics"] = json!([null]);
    send_log(&mut e.c, Some(&mut resolver), "0xrouter", bad_router);
    assert_eq!(e.c.stats.decode_failed, 1);
    assert_eq!(e.c.stats.router_events, 1);
    assert!(e.logger.contains("消息处理异常: Cannot read properties of null (reading 'toLowerCase')"));
    // valid router event
    let good_router = json!({
        "address": GMGN_ROUTER_ADDRESS,
        "topics": [ROUTER_SWAP_TOPIC0, format!("0x{}", pad_aa), format!("0x{}", pad_aa)],
        "data": "0x",
        "blockNumber": "0x64",
        "logIndex": "0x1",
        "transactionHash": router_tx
    });
    send_log(&mut e.c, Some(&mut resolver), "0xrouter", good_router);
    assert_eq!(e.c.stats.router_events, 2);
    assert_eq!(e.c.stats.router_event_users, 2);
    assert_eq!(resolver.router_event_map.get(router_tx).map(|s| s.as_str()), Some(format!("0x{}", user_hex).as_str()));
    // trade with same tx hash -> router map hit -> wallet feed with FM include quote_token true (14 keys)
    send_log(&mut e.c, Some(&mut resolver), "0xlog", fm_trade_log(tok, trader, "2000000000000000000", "1000000000000000000", 100, 2, router_tx));
    assert_eq!(e.factor.borrow().process_ticks.len(), 1);
    assert_eq!(e.factor.borrow().process_ticks[0].1, true); // deferWallet true
    assert_eq!(e.factor.borrow().wallet_ticks.len(), 1);
    let (wj, include_q) = e.factor.borrow().wallet_ticks[0].clone();
    assert!(include_q);
    assert_eq!(wj.as_object().unwrap().len(), 14);
    assert!(wj.get("quote_token").is_some());
    assert_eq!(wj["price_accepted"], true);
    assert_eq!(wj["sender_address"], format!("0x{}", user_hex));
    assert_eq!(e.c.tick_buffer.len(), 1);
    assert_eq!(e.c.tick_buffer[0].sender_address.as_deref(), Some(format!("0x{}", user_hex).as_str()));
    assert_eq!(e.c.stats.ticks_buffered, 1);

    // FL wallet tick 13 keys without quote_token
    let ftok = "0x0000000000000000000000000000000000001b01";
    let ftrader = "0x0000000000000000000000000000000000001b02";
    let mut secf = base_section(Platform::Flap);
    secf["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut ef = make_env(Platform::Flap, secf);
    ef.rpc.borrow_mut().block_number = Ok(0);
    let mut fres = richer_collector::sender_resolver::SenderResolver::new(
        SenderResolveConfig { retry_limit: 0.0, ..SenderResolveConfig::default_config() },
        EnvConfig::new(),
        Rc::new(ef.clock.clone()),
        ef.logger.clone(),
        None,
    );
    open_and_ack(&mut ef.c, Some(&mut fres), true);
    send_head(&mut ef.c, Some(&mut fres), 100, 1700000000);
    let ftx = "0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd";
    let router2 = json!({
        "address": GMGN_ROUTER_ADDRESS,
        "topics": [ROUTER_SWAP_TOPIC0, format!("0x{}", pad_aa)],
        "data": "0x",
        "blockNumber": "0x64",
        "logIndex": "0x0",
        "transactionHash": ftx
    });
    send_log(&mut ef.c, Some(&mut fres), "0xrouter", router2);
    send_log(&mut ef.c, Some(&mut fres), "0xlog", fl_trade_log(FL_TOKEN_BOUGHT_TOPIC0, ftok, ftrader, "2000000000000000000", "1000000000000000000", 100, 1, ftx));
    let (fwj, finclude) = ef.factor.borrow().wallet_ticks[0].clone();
    assert!(!finclude);
    assert_eq!(fwj.as_object().unwrap().len(), 13);
    assert!(fwj.get("quote_token").is_none());
    assert_eq!(ef.c.tick_buffer[0].sender_address.as_deref(), Some(format!("0x{}", user_hex).as_str()));
    // price stage for both platforms includes quote_token
    assert!(e.factor.borrow().process_ticks[0].0.get("quote_token").is_some());
    assert!(ef.factor.borrow().process_ticks[0].0.get("quote_token").is_some());
}

#[test]
fn token_create_backfill_ack_and_engine_host_stop_order() {
    // ack id2 triggers token_create backfill once when callback provided
    let tok = "0x0000000000000000000000000000000000002a01";
    let mut sec = base_section(Platform::Fourmeme);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e = make_env(Platform::Fourmeme, sec);
    e.callbacks.borrow_mut().enable_backfill = true;
    // watermark row then dedupe select empty
    e.db.borrow_mut().select_queue.push_back(Ok(vec![json!({"payload": {"blockNumber": 1000}, "block_time": "x"})]));
    e.db.borrow_mut().select_queue.push_back(Ok(vec![]));
    e.rpc.borrow_mut().block_number = Ok(1100);
    let blog = RawLog {
        address: "0x5c952063c7fc8610ffdb798152d69f0b9550762b".into(),
        topics: vec![FM_TOKEN_CREATE_TOPIC0.into()],
        data: fm_create_data(tok, "BK", "1000000000000000000000000000"),
        block_number: Some("0x3e8".into()),
        log_index: Some("0x0".into()),
        transaction_hash: "0xbf1".into(),
    };
    e.rpc.borrow_mut().logs_by_range.insert((950, 1100), Ok(vec![blog]));
    e.rpc.borrow_mut().block_ts.insert(1000, Ok(Some(1700000000.0)));
    open_and_ack(&mut e.c, None, false);
    assert_eq!(e.callbacks.borrow().backfill.len(), 1);
    assert_eq!(e.callbacks.borrow().backfill[0]["token"], tok);
    assert!(e.logger.contains("TokenCreate 启动回填完成"));
    // no side effects: factor/pool/ring untouched
    assert_eq!(e.factor.borrow().registers.len(), 0);
    assert_eq!(e.pool.borrow().added.len(), 0);
    assert_eq!(e.c.ring.len(), 0);
    // reconnect + ack id2 again -> backfill not re-run
    let selects_before = e.db.borrow().selects.len();
    ack(&mut e.c, None, 2, "0xlog");
    assert_eq!(e.db.borrow().selects.len(), selects_before);

    // engine host fake: eventWriter stop -> resolver stop -> collect resolved rows -> collector stop
    let htok = "0x0000000000000000000000000000000000002b01";
    let htrader = "0x0000000000000000000000000000000000002b02";
    let mut hsec = base_section(Platform::Fourmeme);
    hsec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut he = make_env(Platform::Fourmeme, hsec);
    he.rpc.borrow_mut().block_number = Ok(0);
    he.rpc.borrow_mut().push_helper(htok, Ok(HelperTokenInfo { token_manager: "0xtm".into(), quote: ZERO_ADDRESS.into(), ..Default::default() }));
    // resolver with concurrency 0 so row stays pending
    let mut hres = richer_collector::sender_resolver::SenderResolver::new(
        SenderResolveConfig { concurrency: 0.0, retry_limit: 0.0, ..SenderResolveConfig::default_config() },
        EnvConfig::new(),
        Rc::new(he.clock.clone()),
        he.logger.clone(),
        None,
    );
    open_and_ack(&mut he.c, Some(&mut hres), false);
    send_head(&mut he.c, Some(&mut hres), 100, 1700000000);
    send_log(&mut he.c, Some(&mut hres), "0xlog", fm_trade_log(htok, htrader, "2000000000000000000", "1000000000000000000", 100, 0, "0xhost1"));
    assert_eq!(he.c.tick_buffer.len(), 0); // pending in resolver
    // eventWriter started earlier shared db
    let mut writer = richer_collector::wss_event_writer::WssEventWriter::new(Default::default());
    writer.start(he.logger.as_ref(), he.clock.now_ms());
    let cb = he.callbacks.clone();
    {
        let mut db = he.db.borrow_mut();
        writer.enqueue("token_create", "fourmeme", &json!({"token": htok, "blockTimeMs": 1700000000000.0}), Some(&mut *db), he.clock.now_ms(), he.logger.as_ref());
    }
    // stop order: writer -> resolver -> collector
    {
        let mut db = he.db.borrow_mut();
        writer.stop(&mut *db, he.clock.now_ms(), he.logger.as_ref());
    }
    hres.stop();
    let rows = hres.drain_resolved();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].row.sender_address, None);
    he.c.apply_resolved_rows(rows);
    assert_eq!(he.factor.borrow().wallet_ticks.len(), 1); // wallet segment still fed before buffer
    assert_eq!(he.c.tick_buffer.len(), 1);
    he.c.stop(None);
    assert_eq!(he.c.tick_buffer.len(), 0);
    let db = he.db.borrow();
    assert_eq!(db.inserts.len(), 1);
    assert_eq!(db.inserts[0].0, "wss_events");
    assert_eq!(db.upserts.len(), 1);
    assert_eq!(db.upserts[0].0, "wss_price_ticks");
    assert_eq!(db.upserts[0].1[0]["sender_address"], Value::Null);
    assert_eq!(db.upserts[0].1[0]["experiment_id"], Value::Null);
    let _ = cb;
}

// ── B2/B3/B4/B5 regression tests (QA fixes) ───────────────────────────

#[test]
fn fm_graduation_waits_for_pending_quote_rate_release() {
    let tok = "0x000000000000000000000000000000000000c001";
    let quote = "0x000000000000000000000000000000000000c002";
    let pair = "0x000000000000000000000000000000000000c003";
    let mut sec = base_section(Platform::Fourmeme);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    let mut e = make_env(Platform::Fourmeme, sec);
    e.rpc.borrow_mut().block_number = Ok(0);
    e.callbacks.borrow_mut().enable_graduation = true;
    {
        let mut r = e.rpc.borrow_mut();
        r.pair_results
            .push_back(Err("__deferred__:gpair".to_string()));
        r.reserves_results
            .push_back(Err("__deferred__:gres".to_string()));
        r.token0.insert(pair.to_string(), quote.to_string());
        r.decimals.insert(quote.to_string(), 6.0);
    }
    open_and_ack(&mut e.c, None, false);
    send_head(&mut e.c, None, 100, 1700000000);
    let liq = log_json(
        "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
        FM_LIQUIDITY_ADDED_TOPIC0,
        &fm_liq_data(tok, "500000000000000000000", quote, "1000000000000000000"),
        100,
        1,
        "0xgpq1",
    );
    send_log(&mut e.c, None, "0xlog", liq);
    assert_eq!(e.c.stats.liquidity_added, 1);
    assert_eq!(e.callbacks.borrow().graduation.len(), 0);
    assert_eq!(e.c.stats.quote_rate_unavailable, 0);
    assert_eq!(e.c.stats.quote_converted, 0);
    // Intermediate deferred stage (reserves) keeps the graduation waiter pending.
    e.c.complete_quote_deferred("gpair", Ok(Value::String(pair.to_string())), None);
    assert_eq!(e.callbacks.borrow().graduation.len(), 0);
    assert_eq!(e.c.stats.quote_rate_unavailable, 0);
    e.c.complete_quote_deferred(
        "gres",
        Ok(json!(["1000000", "500000000000000000"])),
        None,
    );
    assert_eq!(e.callbacks.borrow().graduation.len(), 1);
    let g = e.callbacks.borrow().graduation[0].clone();
    assert_eq!(g["token"], tok);
    assert_eq!(g["quote"], quote);
    assert_eq!(g["fundsBnb"], 0.5);
    assert_eq!(e.c.stats.quote_converted, 1);
    assert_eq!(e.c.stats.quote_rate_unavailable, 0);
}

#[test]
fn fl_launched_to_dex_waits_for_pending_quote_rate_release() {
    let tok = "0x000000000000000000000000000000000000c011";
    let quote = "0x000000000000000000000000000000000000c012";
    let pair = "0x000000000000000000000000000000000000c013";
    let mut e = make_env(Platform::Flap, base_section(Platform::Flap));
    e.rpc.borrow_mut().block_number = Ok(0);
    e.callbacks.borrow_mut().enable_graduation = true;
    e.c.non_bnb_quote_map_mut()
        .insert(tok.to_string(), quote.to_string());
    {
        let mut r = e.rpc.borrow_mut();
        r.pair_results
            .push_back(Err("__deferred__:flgpair".to_string()));
        r.reserves.insert(
            pair.to_string(),
            ("1000000".to_string(), "500000000000000000".to_string()),
        );
        r.token0.insert(pair.to_string(), quote.to_string());
        r.decimals.insert(quote.to_string(), 6.0);
    }
    open_and_ack(&mut e.c, None, false);
    send_head(&mut e.c, None, 100, 1700000000);
    let launch = log_json(
        "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0",
        FL_LAUNCHED_TO_DEX_TOPIC0,
        &fl_launch_data(
            tok,
            "0x000000000000000000000000000000000000c014",
            "500000000000000000000",
            "4000000000000000000",
        ),
        100,
        2,
        "0xflgpq1",
    );
    send_log(&mut e.c, None, "0xlog", launch);
    assert_eq!(e.c.stats.launched_to_dex, 1);
    assert_eq!(e.callbacks.borrow().graduation.len(), 0);
    assert_eq!(e.c.stats.quote_rate_unavailable, 0);
    assert_eq!(e.c.stats.quote_converted, 0);
    e.c.complete_quote_deferred("flgpair", Ok(Value::String(pair.to_string())), None);
    assert_eq!(e.callbacks.borrow().graduation.len(), 1);
    let g = e.callbacks.borrow().graduation[0].clone();
    assert_eq!(g["token"], tok);
    assert_eq!(g["quoteToken"], quote);
    assert_eq!(g["fundsBnb"], 2.0);
    assert_eq!(g["fundsQuote"], 4.0);
    assert_eq!(e.c.stats.quote_converted, 1);
    assert_eq!(e.c.stats.quote_rate_unavailable, 0);
    assert_eq!(e.c.stats.quote_conversion_await_count, 1);
}

#[test]
fn on_ws_open_attaches_wss_bridge_and_resets_resolver_cooldown() {
    let mut e = make_env(Platform::Fourmeme, base_section(Platform::Fourmeme));
    let mut resolver = richer_collector::sender_resolver::SenderResolver::new(
        SenderResolveConfig::default_config(),
        EnvConfig::new(),
        Rc::new(e.clock.clone()),
        e.logger.clone(),
        None,
    );
    assert!(!resolver.wss_fn_attached());
    resolver.set_wss_breaker_state(3, 9_999_999.0);
    e.c.start().unwrap();
    e.c.on_ws_open(Some(&mut resolver));
    assert!(resolver.wss_fn_attached());
    assert_eq!(resolver.wss_state(), (0, 0.0));
}

fn dummy_tick_row(token: &str) -> TickRow {
    TickRow {
        experiment_id: None,
        token_address: token.to_string(),
        tx_hash: format!("0x{}", "11".repeat(32)),
        log_index: 0.0,
        trade_type: "buy".to_string(),
        trader_address: "0x00000000000000000000000000000000000000aa".to_string(),
        sender_address: None,
        price_bnb: 1e-9,
        price_usd: None,
        bnb_amount: 0.1,
        token_amount: 100.0,
        price_outlier: false,
        block_number: 100.0,
        block_time: "2023-11-14T22:15:00.000Z".to_string(),
        received_at: "2023-11-14T22:15:00.000Z".to_string(),
        platform: "fourmeme".to_string(),
        quote_token: None,
    }
}

#[test]
fn two_collectors_shared_resolver_namespace_and_route_helper() {
    let tok_fm = "0x000000000000000000000000000000000000c021";
    let tok_fl = "0x000000000000000000000000000000000000c022";
    let mut e1 = make_env(Platform::Fourmeme, base_section(Platform::Fourmeme));
    let mut e2 = make_env(Platform::Flap, base_section(Platform::Flap));
    e1.rpc.borrow_mut().block_number = Ok(0);
    e2.rpc.borrow_mut().block_number = Ok(0);
    e1.c.token_quote_cache_mut()
        .insert(tok_fm.to_string(), ZERO_ADDRESS.to_string());
    assert_ne!(e1.c.entry_namespace(), e2.c.entry_namespace());
    let mut resolver = richer_collector::sender_resolver::SenderResolver::new(
        SenderResolveConfig {
            retry_limit: 1.0,
            retry_delay_ms: 1000.0,
            ..SenderResolveConfig::default_config()
        },
        EnvConfig::new(),
        Rc::new(e1.clock.clone()),
        e1.logger.clone(),
        None,
    );
    open_and_ack(&mut e1.c, None, false);
    open_and_ack(&mut e2.c, None, false);
    send_head(&mut e1.c, None, 100, 1700000000);
    send_head(&mut e2.c, None, 100, 1700000000);
    let fm_log = fm_trade_log(
        tok_fm,
        "0x00000000000000000000000000000000000000b1",
        "1000000000000000000",
        "100000000000000000",
        100,
        1,
        "0xtwo1",
    );
    send_log(&mut e1.c, Some(&mut resolver), "0xlog", fm_log);
    let fl_log = fl_trade_log(
        FL_TOKEN_BOUGHT_TOPIC0,
        tok_fl,
        "0x00000000000000000000000000000000000000b2",
        "1000000000000000000",
        "100000000000000000",
        100,
        2,
        "0xtwo2",
    );
    send_log(&mut e2.c, Some(&mut resolver), "0xlog", fl_log);
    let ids1 = e1.c.pending_entry_ids();
    let ids2 = e2.c.pending_entry_ids();
    assert_eq!(ids1.len(), 1);
    assert_eq!(ids2.len(), 1);
    assert_ne!(ids1[0], ids2[0]);
    assert_eq!(ids1[0] >> 32, e1.c.entry_namespace());
    assert_eq!(ids2[0] >> 32, e2.c.entry_namespace());
    let bogus_id = ids1[0] + 1;
    let rows = vec![
        richer_collector::sender_resolver::ResolvedRow {
            entry_id: ids2[0],
            row: dummy_tick_row(tok_fl),
        },
        richer_collector::sender_resolver::ResolvedRow {
            entry_id: ids1[0],
            row: dummy_tick_row(tok_fm),
        },
        richer_collector::sender_resolver::ResolvedRow {
            entry_id: bogus_id,
            row: dummy_tick_row("0x0000000000000000000000000000000000000000"),
        },
    ];
    let mut collectors = [e1.c, e2.c];
    let unmatched = Collector::route_resolved_rows_to_collectors(&mut collectors, rows);
    assert_eq!(unmatched.len(), 1);
    assert_eq!(unmatched[0].entry_id, bogus_id);
    assert!(collectors[0].pending_entry_ids().is_empty());
    assert!(collectors[1].pending_entry_ids().is_empty());
}

#[test]
fn fm_token_quote_retry_sleeps_advance_injected_clock() {
    let tok = "0x000000000000000000000000000000000000c031";
    let mut e = make_env(Platform::Fourmeme, base_section(Platform::Fourmeme));
    let started = e.clock.now_ms();
    for _ in 0..4 {
        e.rpc.borrow_mut().push_helper(
            tok,
            Ok(HelperTokenInfo {
                token_manager: ZERO_ADDRESS.to_string(),
                quote: ZERO_ADDRESS.to_string(),
                ..Default::default()
            }),
        );
    }
    let q = e.c.get_token_quote_public(tok);
    assert!(q.is_none());
    assert_eq!(e.rpc.borrow().helper_calls.len(), 4);
    assert_eq!(e.c.stats.quote_token_not_visible, 4);
    assert_eq!(e.clock.now_ms() - started, 3000.0);
    assert_eq!(e.c.stats.token_quote_await_count, 1);
    assert_eq!(e.c.stats.token_quote_await_ms_sum, 3000.0);
}

#[test]
fn fm_token_quote_error_retry_sleeps_advance_injected_clock() {
    let tok = "0x000000000000000000000000000000000000c032";
    let mut e = make_env(Platform::Fourmeme, base_section(Platform::Fourmeme));
    let started = e.clock.now_ms();
    for _ in 0..4 {
        e.rpc
            .borrow_mut()
            .push_helper(tok, Err("helper boom".to_string()));
    }
    let q = e.c.get_token_quote_public(tok);
    assert!(q.is_none());
    assert_eq!(e.rpc.borrow().helper_calls.len(), 4);
    assert_eq!(e.c.stats.quote_token_query_retried, 3);
    assert_eq!(e.c.stats.quote_token_query_failed, 1);
    assert_eq!(e.clock.now_ms() - started, 3000.0);
}

#[test]
fn fm_token_quote_deferred_resume_zero_then_error_then_success() {
    let tok = "0x000000000000000000000000000000000000c033";
    let quote = "0x000000000000000000000000000000000000c034";
    let mut e = make_env(Platform::Fourmeme, base_section(Platform::Fourmeme));
    let started = e.clock.now_ms();
    {
        let mut r = e.rpc.borrow_mut();
        r.push_helper(tok, Err("__deferred__:hq1".to_string()));
        r.push_helper(tok, Err("__deferred__:hq2".to_string()));
        r.push_helper(
            tok,
            Ok(HelperTokenInfo {
                token_manager: "0x5c952063c7fc8610ffdb798152d69f0b9550762b".to_string(),
                quote: quote.to_string(),
                ..Default::default()
            }),
        );
    }
    assert!(e.c.get_token_quote_public(tok).is_none());
    assert_eq!(e.rpc.borrow().helper_calls.len(), 1);
    e.c.complete_quote_deferred(
        "hq1",
        Ok(json!({
            "tokenManager": ZERO_ADDRESS,
            "quote": ZERO_ADDRESS,
            "version": "1"
        })),
        None,
    );
    assert_eq!(e.c.stats.quote_token_not_visible, 1);
    assert_eq!(e.rpc.borrow().helper_calls.len(), 2);
    assert_eq!(e.clock.now_ms() - started, 1000.0);
    e.c.complete_quote_deferred("hq2", Err("helper reject".to_string()), None);
    assert_eq!(e.c.stats.quote_token_query_retried, 1);
    assert_eq!(e.c.stats.quote_token_query_failed, 0);
    assert_eq!(e.rpc.borrow().helper_calls.len(), 3);
    assert_eq!(e.clock.now_ms() - started, 2000.0);
    assert_eq!(
        e.c.token_quote_cache_mut().get(tok).map(|s| s.as_str()),
        Some(quote)
    );
    assert_eq!(e.c.stats.quote_token_queried, 1);
    assert_eq!(e.c.stats.token_quote_await_count, 1);
    assert_eq!(e.c.stats.token_quote_await_ms_sum, 2000.0);
}

#[test]
fn fl_quote_set_backfill_chunks_sleep_between_chunks() {
    let mut e = make_env(Platform::Flap, base_section(Platform::Flap));
    e.rpc.borrow_mut().block_number = Ok(0);
    let started = e.clock.now_ms();
    let logs = e.c.fetch_quote_set_logs_public(1, 5001).unwrap();
    assert!(logs.is_empty());
    assert_eq!(e.clock.now_ms() - started, 1000.0);
}

#[test]
fn backfill_dual_role_routing_uses_quote_and_token_create_methods() {
    let mut sec = base_section(Platform::Flap);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    sec["tokenCreateBackfill"] = json!({
        "enabled": true,
        "maxBlocks": 100,
        "overlapBlocks": 5,
        "chunkBlocks": 100
    });
    let mut e = make_env(Platform::Flap, sec);
    e.callbacks.borrow_mut().enable_backfill = true;
    e.rpc.borrow_mut().block_number = Ok(10);
    // First DB select (quote map) -> empty; second (token_create watermark) -> row.
    e.db.borrow_mut().select_queue.push_back(Ok(vec![]));
    e.db.borrow_mut().select_queue.push_back(Ok(vec![
        json!({"payload": {"blockNumber": 8}, "block_time": "x"}),
    ]));
    open_and_ack(&mut e.c, None, false);
    let r = e.rpc.borrow();
    assert_eq!(r.quote_backfill_block_number_calls, 1);
    assert_eq!(r.quote_backfill_logs_calls.len(), 1);
    assert_eq!(
        r.quote_backfill_logs_calls[0].0,
        "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0"
    );
    assert_eq!(r.token_create_backfill_block_number_calls, 1);
    assert_eq!(r.token_create_backfill_logs_calls.len(), 1);
    assert_eq!(
        r.token_create_backfill_logs_calls[0].0,
        vec!["0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0".to_string()]
    );
}

#[test]
fn collector_logs_and_quote_host_redact_secrets() {
    // Connection log redacts non-/ws/ secret paths, userinfo and query.
    let mut sec = base_section(Platform::Fourmeme);
    sec["endpointFrom"] = json!("config");
    sec["endpoint"] =
        json!("wss://user:pass@custom.example/SECRET_PATH?apikey=SECRET_QUERY");
    let mut e = make_env(Platform::Fourmeme, sec);
    e.rpc
        .borrow_mut()
        .amounts_out
        .push_back(Ok(vec!["1000000000000000000".into(), "500000000000000000000".into()]));
    e.c.start().unwrap();
    let msgs = e.logger.messages().join("\n");
    assert!(
        msgs.contains("连接 ankr WSS: wss://custom.example/***"),
        "{msgs}"
    );
    for needle in ["SECRET_PATH", "SECRET_QUERY", "user:pass"] {
        assert!(!msgs.contains(needle), "leaked {needle}: {msgs}");
    }
    // Standard /ws/<key> keeps the JS-style /ws/*** mask.
    let mut sec_std = base_section(Platform::Fourmeme);
    sec_std["endpointFrom"] = json!("config");
    sec_std["endpoint"] = json!("wss://rpc.ankr.com/bsc/ws/SECRETKEY_0123456789");
    let mut e_std = make_env(Platform::Fourmeme, sec_std);
    e_std
        .rpc
        .borrow_mut()
        .amounts_out
        .push_back(Ok(vec!["1000000000000000000".into(), "500000000000000000000".into()]));
    e_std.c.start().unwrap();
    let msgs_std = e_std.logger.messages().join("\n");
    assert!(
        msgs_std.contains("连接 ankr WSS: wss://rpc.ankr.com/bsc/ws/***"),
        "{msgs_std}"
    );
    assert!(!msgs_std.contains("SECRETKEY_0123456789"));

    // Quote backfill completion log host strips query/userinfo.
    let mut qsec = base_section(Platform::Flap);
    qsec["quoteRate"]["backfillRpcUrl"] =
        json!("https://user:pass@rpc.example:8545/?apikey=SECRET_QUERY");
    let mut qe = make_env(Platform::Flap, qsec);
    qe.rpc.borrow_mut().block_number = Ok(0);
    qe.c.backfill_quote_sets_public(None).unwrap();
    let qmsgs = qe.logger.messages().join("\n");
    assert!(qmsgs.contains("rpc=rpc.example:8545"), "{qmsgs}");
    for needle in ["SECRET_QUERY", "user:pass"] {
        assert!(!qmsgs.contains(needle), "leaked {needle}: {qmsgs}");
    }
}


#[test]
fn supabase_db_client_from_env_requires_service_key() {
    // QA M5 N7: production collector DB config must reject anon-only envs.
    let anon_only = EnvConfig::from_pairs(&[
        ("SUPABASE_URL", "https://example.supabase.co"),
        ("SUPABASE_ANON_KEY", "anon-key"),
    ]);
    let err = match richer_collector::adapters::SupabaseDbClient::from_env(&anon_only) {
        Ok(_) => panic!("anon-only env must be rejected"),
        Err(e) => e,
    };
    assert!(err.contains("SUPABASE_SERVICE_KEY"), "{err}");
    assert!(err.contains("anon"), "{err}");
    let svc = EnvConfig::from_pairs(&[
        ("SUPABASE_URL", "https://example.supabase.co"),
        ("SUPABASE_SERVICE_KEY", "svc-key"),
        ("SUPABASE_ANON_KEY", "anon-key"),
    ]);
    assert!(richer_collector::adapters::SupabaseDbClient::from_env(&svc).is_ok());
}
