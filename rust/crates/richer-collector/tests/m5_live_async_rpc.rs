//! M5 B-LIVE-1 residual: live pump-loop blocking RPC offload.
//!
//! Production `CurlRpc` executes quote-rate fetches / helper token-quote
//! lookups on a background worker pool (JS event-loop async parity). These
//! zero-network tests pin the collector-side contract with a fake ChainRpc:
//!  * stale-while-revalidate never blocks the triggering tick and applies the
//!    refreshed rate when the worker completes;
//!  * cache-miss (`Refresh`) defers the triggering trade without stalling the
//!    collector and resumes it when the worker result is polled;
//!  * helper token-quote lookups are enqueued instead of called synchronously;
//!  * tamper: results that are never polled stay pending (no silent fallback
//!    to the synchronous RPC path).

mod support;

use std::cell::RefCell;
use std::rc::Rc;

use richer_collector::collector::*;
use richer_collector::config::*;
use richer_collector::quote_rate::ConversionDecision;
use richer_collector::sinks::*;
use richer_collector::topic0::*;
use serde_json::{json, Value};
use support::*;

struct Env {
    c: Collector,
    clock: SharedClock,
    logger: Rc<RecordingLogger>,
    rpc: Rc<RefCell<MockRpc>>,
    callbacks: Rc<RefCell<RecordingCallbacks>>,
    factor: Rc<RefCell<RecordingFactor>>,
}

fn env_config() -> EnvConfig {
    EnvConfig::from_pairs(&[(
        "ANKR_WS_URL",
        "wss://rpc.ankr.com/bsc/ws/testkey12345678901234567890",
    )])
}

fn make_env(platform: Platform, section: Value) -> Env {
    let mut full = serde_json::Map::new();
    full.insert(platform.section_key().to_string(), section);
    let full = Value::Object(full);
    let clock = SharedClock::new(1_700_000_000_000.0);
    let clock_rc: Rc<dyn Clock> = Rc::new(clock.clone());
    let logger = Rc::new(RecordingLogger::new());
    let logger_rc: Rc<dyn Logger> = logger.clone();
    let (ws, _ws_rec) = MockWs::new();
    let rpc = Rc::new(RefCell::new(MockRpc::new()));
    let callbacks = Rc::new(RefCell::new(RecordingCallbacks::default()));
    let factor = Rc::new(RefCell::new(RecordingFactor::new()));
    let deps = CollectorDeps {
        clock: clock_rc,
        logger: logger_rc,
        ws: Box::new(ws),
        rpc: Box::new(SharedRpc(rpc.clone())),
        db: None,
        factor: Some(Box::new(SharedFactor(factor.clone()))),
        token_pool: None,
        callbacks: Box::new(SharedCallbacks(callbacks.clone())),
        hooks: Box::new(RecordingHooks::default()),
        latency: Box::new(NoopLatency),
        sleeper: Rc::new(richer_collector::sinks::ClockAdvancingSleeper::new(clock.clone())),
    };
    let c = Collector::new(platform, &full, &env_config(), deps).expect("collector cfg");
    Env {
        c,
        clock,
        logger,
        rpc,
        callbacks,
        factor,
    }
}

fn open_and_ack(c: &mut Collector) {
    while !c.sent_frames.is_empty() {
        c.sent_frames.clear();
    }
    // Drain transport events: `start()` called first, then open/ack frames.
    c.start().expect("start");
    c.on_ws_open(None);
    let ack1 = json!({"jsonrpc": "2.0", "id": 1, "result": "0xhead"}).to_string();
    c.on_ws_frame(&ack1, None).unwrap();
    let ack2 = json!({"jsonrpc": "2.0", "id": 2, "result": "0xlog"}).to_string();
    c.on_ws_frame(&ack2, None).unwrap();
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
    let data = support::fl_trade_data(
        token,
        trader,
        "1000000000000000000",
        eth,
        post_price,
        "1700000000",
    );
    log_json(
        "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0",
        topic0,
        &data,
        bn,
        li,
        tx,
    )
}

fn base_flap_section() -> Value {
    let mut sec = CollectorConfig::default_json_section(Platform::Flap);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    sec["quoteRate"] = json!({"ttlMs": 30000, "staleMaxMs": 300000, "negTtlMs": 60000});
    sec
}

/// Configure a V2 quote→WBNB pair giving rate = 2.0 (1 quote = 2 BNB).
fn seed_v2_pair(rpc: &Rc<RefCell<MockRpc>>, quote: &str) {
    let mut r = rpc.borrow_mut();
    r.pairs
        .insert((quote.to_string(), WBNB_BSC.to_string()), Some("0xpair".into()));
    r.reserves
        .insert("0xpair".into(), ("1000000000000000000".into(), "2000000000000000000".into()));
    r.token0.insert("0xpair".into(), quote.to_string());
    r.decimals.insert(quote.to_string(), 18.0);
}

const TOK: &str = "0x00000000000000000000000000000000000000c1";
const QUOTE: &str = "0x00000000000000000000000000000000000000d2";
const TRADER: &str = "0x00000000000000000000000000000000000000e3";

/// Stale-while-revalidate (age in [ttl, staleMax)): the triggering trade tick
/// must be emitted immediately with the old cached rate; the refresh runs via
/// `enqueue_quote_rate_fetch` and updates the cache on a later pump.
#[test]
fn quote_rate_swr_refresh_does_not_block_tick_and_applies_on_pump() {
    let mut e = make_env(Platform::Flap, base_flap_section());
    e.rpc.borrow_mut().block_number = Ok(0);
    e.callbacks.borrow_mut().enable_tick = true;
    seed_v2_pair(&e.rpc, QUOTE);
    open_and_ack(&mut e.c);
    send_head(&mut e.c, 100, 1_700_000_000);

    // QuoteSet preheat with async disabled -> synchronous V2 fetch caches rate 2.0.
    let qs = log_json(
        "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0",
        FL_TOKEN_QUOTE_SET_TOPIC0,
        &fl_quote_set_data(TOK, QUOTE),
        100,
        0,
        "0xqs1",
    );
    send_log(&mut e.c, qs);
    assert!(e.c.quote_rates_cache().has(QUOTE));

    // Age past TTL (30s) but within staleMax (300s); enable background execution.
    e.clock.advance(31_000.0);
    e.rpc.borrow_mut().async_quote_enabled = true;

    // Trade tick #1: must NOT block; emitted immediately with old rate 2.0.
    send_log(
        &mut e.c,
        fl_trade_log(
            FL_TOKEN_BOUGHT_TOPIC0,
            TOK,
            TRADER,
            "2000000000000000000",
            "1000000000000000000",
            100,
            1,
            "0xt1",
        ),
    );
    assert_eq!(e.rpc.borrow().async_quote_calls.len(), 1, "SWR refresh enqueued");
    assert_eq!(
        e.rpc.borrow().async_quote_calls[0].1, QUOTE,
        "async quote fetch keyed by quote token"
    );
    assert_eq!(e.c.tick_buffer.len(), 1, "tick emitted without waiting");
    assert!(
        (e.c.tick_buffer[0].price_bnb - 4.0).abs() < 1e-12,
        "old rate 2.0 applied: {}",
        e.c.tick_buffer[0].price_bnb
    );

    // Worker completes later with new rate 3.0 (+ buffered log + dust counter).
    e.rpc.borrow_mut().async_quote_done.push_back((
        "__test_async_quote_1".to_string(),
        QuoteRateFetchOutcome {
            res: Ok(Some(3.0)),
            logs: vec![(0, "quote 汇率源=测试后台刷新".to_string())],
            v2_dust_pair_downgraded: 1,
        },
    ));
    // Tamper: before polling, the cache still holds the old rate.
    assert_eq!(
        e.c.quote_rates_cache().decide(QUOTE, e.clock.now_ms()),
        ConversionDecision::StaleUseOld(2.0)
    );
    e.c.pump_timers(None);
    assert_eq!(
        e.c.quote_rates_cache().decide(QUOTE, e.clock.now_ms()),
        ConversionDecision::PositiveFresh(3.0)
    );
    assert_eq!(e.c.stats.v2_dust_pair_downgraded, 1);
    assert!(e
        .logger
        .contains("quote 汇率源=测试后台刷新"));

    // Trade tick #2 inside fresh TTL: uses new rate 3.0, no new async call.
    send_log(
        &mut e.c,
        fl_trade_log(
            FL_TOKEN_BOUGHT_TOPIC0,
            TOK,
            TRADER,
            "2000000000000000000",
            "1000000000000000000",
            100,
            2,
            "0xt2",
        ),
    );
    assert_eq!(e.rpc.borrow().async_quote_calls.len(), 1);
    assert_eq!(e.c.tick_buffer.len(), 2);
    assert!(
        (e.c.tick_buffer[1].price_bnb - 6.0).abs() < 1e-12,
        "new rate 3.0 applied: {}",
        e.c.tick_buffer[1].price_bnb
    );
}

/// Cache-miss (`Refresh`): QuoteSet preheat + trade both attach to the same
/// pending async fetch; the trade tick stays deferred until the worker result
/// is polled, and no synchronous RPC chain runs on the pump thread.
#[test]
fn quote_rate_refresh_defers_trade_until_worker_result_polled() {
    let mut e = make_env(Platform::Flap, base_flap_section());
    e.rpc.borrow_mut().block_number = Ok(0);
    e.callbacks.borrow_mut().enable_tick = true;
    // Intentionally seed NO synchronous pools: any sync fetch would
    // negative-cache and let the trade skip; only the async worker supplies rate.
    e.rpc.borrow_mut().async_quote_enabled = true;
    open_and_ack(&mut e.c);
    send_head(&mut e.c, 100, 1_700_000_000);

    let qs = log_json(
        "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0",
        FL_TOKEN_QUOTE_SET_TOPIC0,
        &fl_quote_set_data(TOK, QUOTE),
        100,
        0,
        "0xqs1",
    );
    send_log(&mut e.c, qs);
    assert_eq!(e.rpc.borrow().async_quote_calls.len(), 1, "preheat enqueued");
    assert!(
        !e.c.quote_rates_cache().has(QUOTE),
        "no synchronous RPC fallback populated the cache"
    );

    // Trade arrives while fetch is in flight -> waiter attaches, tick deferred.
    send_log(
        &mut e.c,
        fl_trade_log(
            FL_TOKEN_BOUGHT_TOPIC0,
            TOK,
            TRADER,
            "2000000000000000000",
            "1000000000000000000",
            100,
            1,
            "0xt1",
        ),
    );
    assert_eq!(e.rpc.borrow().async_quote_calls.len(), 1, "joined in-flight");
    assert_eq!(e.c.tick_buffer.len(), 0, "trade waits for quote rate");
    assert_eq!(e.c.stats.token_bought, 0);

    // Tamper: pumping with no completed result must not release the trade.
    e.c.pump_timers(None);
    assert_eq!(e.c.tick_buffer.len(), 0);

    // Worker completes -> pump resumes the queued trade with rate 2.0.
    e.rpc.borrow_mut().async_quote_done.push_back((
        "__test_async_quote_1".to_string(),
        QuoteRateFetchOutcome {
            res: Ok(Some(2.0)),
            logs: vec![],
            v2_dust_pair_downgraded: 0,
        },
    ));
    e.c.pump_timers(None);
    assert_eq!(e.c.tick_buffer.len(), 1);
    assert_eq!(e.c.stats.token_bought, 1);
    assert_eq!(e.c.stats.quote_converted, 1);
    assert!((e.c.tick_buffer[0].price_bnb - 4.0).abs() < 1e-12);
    assert_eq!(e.c.tick_buffer[0].quote_token.as_deref(), Some(QUOTE));

    // Second pump must not duplicate the trade.
    e.c.pump_timers(None);
    assert_eq!(e.c.tick_buffer.len(), 1);
    assert_eq!(e.c.stats.token_bought, 1);
}

/// Helper token-quote lookups on FourMeme token create go through the async
/// hook instead of blocking the pump loop; completion fills the quote cache.
#[test]
fn helper_token_quote_is_enqueued_async_and_resolves_on_pump() {
    let tok = "0x0000000000000000000000000000000000000101";
    let mut sec = CollectorConfig::default_json_section(Platform::Fourmeme);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    sec["tokenCreateBackfill"] = json!(false);
    let mut e = make_env(Platform::Fourmeme, sec);
    e.rpc.borrow_mut().block_number = Ok(0);
    e.rpc.borrow_mut().async_helper_enabled = true;
    e.rpc.borrow_mut().push_tm2(
        tok,
        Ok(Tm2TokenInfo {
            base: ZERO_ADDRESS.into(),
            quote: ZERO_ADDRESS.into(),
            max_raising_wei: "0".into(),
        }),
    );
    e.callbacks.borrow_mut().enable_token_create = true;
    open_and_ack(&mut e.c);
    send_head(&mut e.c, 500, 1_700_000_000);

    let data = fm_create_data(tok, "TEST", "1000000000000000000000000000");
    send_log(
        &mut e.c,
        log_json(
            "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
            FM_TOKEN_CREATE_TOPIC0,
            &data,
            500,
            7,
            "0xCrt1",
        ),
    );
    assert_eq!(e.c.stats.create_decoded, 1);
    assert_eq!(
        e.rpc.borrow().helper_calls.len(),
        0,
        "sync helper_get_token_info not called on pump thread"
    );
    assert_eq!(e.rpc.borrow().async_helper_calls.len(), 1);
    assert_eq!(e.rpc.borrow().async_helper_calls[0].0, tok);
    assert_eq!(e.c.stats.quote_token_queried, 0);

    // Completion arrives later (object shape consumed by helper_info_from_value).
    e.rpc.borrow_mut().async_helper_done.push_back((
        "__test_async_helper_1".to_string(),
        Ok(json!({
            "version": "1",
            "tokenManager": "0x00000000000000000000000000000000000000aa",
            "quote": "0x00000000000000000000000000000000000000bb",
            "lastPrice": "0",
            "tradingFeeRate": "0",
            "minTradingFee": "0",
            "launchTime": "0",
            "offers": "0",
            "maxOffers": "0",
            "funds": "0",
            "maxFunds": "0",
            "liquidityAdded": false
        })),
    ));
    e.c.pump_timers(None);
    assert_eq!(e.c.stats.quote_token_queried, 1);
    assert_eq!(
        e.c.token_quote_cache().get(tok).map(|s| s.as_str()),
        Some("0x00000000000000000000000000000000000000bb")
    );

    // Tamper: a second token whose helper completion is NOT available stays
    // unresolved (cache keeps tm2 zero quote, quote_token_queried unchanged,
    // sync helper_calls still 0) until the worker result is actually polled.
    let tok2 = "0x0000000000000000000000000000000000000102";
    e.rpc.borrow_mut().push_tm2(
        tok2,
        Ok(Tm2TokenInfo {
            base: ZERO_ADDRESS.into(),
            quote: ZERO_ADDRESS.into(),
            max_raising_wei: "0".into(),
        }),
    );
    let data2 = fm_create_data(tok2, "TEST2", "1000000000000000000000000000");
    send_log(
        &mut e.c,
        log_json(
            "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
            FM_TOKEN_CREATE_TOPIC0,
            &data2,
            500,
            8,
            "0xCrt2",
        ),
    );
    assert_eq!(e.rpc.borrow().async_helper_calls.len(), 2);
    assert_eq!(e.rpc.borrow().helper_calls.len(), 0);
    e.c.pump_timers(None);
    assert_eq!(e.c.stats.quote_token_queried, 1);
    assert_eq!(
        e.c.token_quote_cache().get(tok2).map(|s| s.as_str()),
        Some(ZERO_ADDRESS)
    );

    e.rpc.borrow_mut().async_helper_done.push_back((
        "__test_async_helper_2".to_string(),
        Ok(json!({
            "tokenManager": "0x00000000000000000000000000000000000000aa",
            "quote": "0x00000000000000000000000000000000000000cc",
        })),
    ));
    e.c.pump_timers(None);
    assert_eq!(e.c.stats.quote_token_queried, 2);
    assert_eq!(
        e.c.token_quote_cache().get(tok2).map(|s| s.as_str()),
        Some("0x00000000000000000000000000000000000000cc")
    );
    assert_eq!(e.rpc.borrow().helper_calls.len(), 0);
}


/// FourMeme token create launch-price conversion (`_fetchLaunchPriceBnb`):
/// a non-BNB quote read is enqueued on the background pool instead of running
/// the blocking quote-rate chain inside the pump; the resulting rate sets P0
/// when the worker completes.
#[test]
fn launch_price_quote_fetch_is_async_and_sets_p0_on_pump() {
    let tok = "0x0000000000000000000000000000000000000201";
    let mut sec = CollectorConfig::default_json_section(Platform::Fourmeme);
    sec["tickBuffer"]["flushThreshold"] = json!(1000);
    sec["tokenCreateBackfill"] = json!(false);
    let mut e = make_env(Platform::Fourmeme, sec);
    e.rpc.borrow_mut().block_number = Ok(0);
    e.rpc.borrow_mut().async_quote_enabled = true;
    e.rpc.borrow_mut().push_tm2(
        tok,
        Ok(Tm2TokenInfo {
            base: ZERO_ADDRESS.into(),
            quote: QUOTE.into(),
            max_raising_wei: "1000000000000000000".into(),
        }),
    );
    e.callbacks.borrow_mut().enable_token_create = true;
    open_and_ack(&mut e.c);
    send_head(&mut e.c, 500, 1_700_000_000);

    let data = fm_create_data(tok, "TEST", "1000000000000000000000000000");
    send_log(
        &mut e.c,
        log_json(
            "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
            FM_TOKEN_CREATE_TOPIC0,
            &data,
            500,
            7,
            "0xCrt1",
        ),
    );
    assert_eq!(e.rpc.borrow().async_quote_calls.len(), 1, "launch price quote enqueued");
    assert_eq!(e.rpc.borrow().async_quote_calls[0].1, QUOTE);
    assert_eq!(e.c.stats.create_decoded, 1);
    assert!(
        e.factor.borrow().launch_prices.is_empty(),
        "P0 waits for async quote rate"
    );
    assert!(
        !e.c.quote_rates_cache().has(QUOTE),
        "launch-price read is a direct fetch (JS _fetchQuoteRateFromRpc), not cache write"
    );

    e.rpc.borrow_mut().async_quote_done.push_back((
        "__test_async_quote_1".to_string(),
        QuoteRateFetchOutcome {
            res: Ok(Some(2.0)),
            logs: vec![(0, "quote 汇率源=PCS V3 WBNB: 测试".to_string())],
            v2_dust_pair_downgraded: 0,
        },
    ));
    e.c.pump_timers(None);
    let lp = e.factor.borrow().launch_prices.clone();
    assert_eq!(lp.len(), 1, "P0 set after worker result polled");
    assert_eq!(lp[0].0, tok);
    assert!(lp[0].1 > 0.0);
    assert!(e.logger.contains("quote 汇率源=PCS V3 WBNB: 测试"));

    // Tamper: second token with no polled completion stays without P0.
    let tok2 = "0x0000000000000000000000000000000000000202";
    e.rpc.borrow_mut().push_tm2(
        tok2,
        Ok(Tm2TokenInfo {
            base: ZERO_ADDRESS.into(),
            quote: QUOTE.into(),
            max_raising_wei: "1000000000000000000".into(),
        }),
    );
    let data2 = fm_create_data(tok2, "TEST2", "1000000000000000000000000000");
    send_log(
        &mut e.c,
        log_json(
            "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
            FM_TOKEN_CREATE_TOPIC0,
            &data2,
            500,
            8,
            "0xCrt2",
        ),
    );
    assert_eq!(e.rpc.borrow().async_quote_calls.len(), 2);
    e.c.pump_timers(None);
    assert_eq!(e.factor.borrow().launch_prices.len(), 1);
}
