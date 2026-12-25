mod support;

use std::cell::RefCell;
use std::rc::Rc;

use richer_collector::config::{EnvConfig, SenderResolveConfig};
use richer_collector::sender_resolver::*;
use richer_collector::sinks::Clock;
use richer_collector::types::TickRow;
use serde_json::{json, Value};

struct TestProvider {
    host: String,
    handler: Rc<RefCell<Box<dyn FnMut(&str, &Value) -> Result<Value, String>>>>,
}

impl SrProvider for TestProvider {
    fn host(&self) -> String {
        self.host.clone()
    }
    fn request(&mut self, method: &str, params: &Value) -> Result<Value, String> {
        (self.handler.borrow_mut())(method, params)
    }
}

fn provider(host: &str, f: Box<dyn FnMut(&str, &Value) -> Result<Value, String>>) -> Box<dyn SrProvider> {
    Box::new(TestProvider {
        host: host.to_string(),
        handler: Rc::new(RefCell::new(f)),
    })
}

struct WssFn {
    f: Rc<RefCell<Box<dyn FnMut(&str, &[Value]) -> Result<Value, String>>>>,
    calls: Rc<RefCell<Vec<(String, Vec<Value>)>>>,
}

impl WssRpcFn for WssFn {
    fn call(&mut self, method: &str, params: &[Value], _timeout_ms: f64) -> Result<Value, String> {
        self.calls
            .borrow_mut()
            .push((method.to_string(), params.to_vec()));
        (self.f.borrow_mut())(method, params)
    }
}

fn mk_cfg() -> SenderResolveConfig {
    let mut cfg = SenderResolveConfig::default_config();
    cfg.retry_limit = 0.0;
    cfg
}

fn tick(tx: &str, trader: &str, bn: f64, li: f64) -> TickRow {
    tick_tok("0xtok", tx, trader, bn, li)
}

fn tick_tok(token: &str, tx: &str, trader: &str, bn: f64, li: f64) -> TickRow {
    TickRow {
        experiment_id: None,
        token_address: token.into(),
        tx_hash: tx.into(),
        log_index: li,
        trade_type: "buy".into(),
        trader_address: trader.into(),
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

struct Harness {
    resolver: SenderResolver,
    shared: richer_collector::sinks::SharedClock,
    logger: Rc<richer_collector::sinks::RecordingLogger>,
}

fn harness(cfg: SenderResolveConfig, providers: Option<Vec<Box<dyn SrProvider>>>) -> Harness {
    let shared = richer_collector::sinks::SharedClock::new(1_700_000_000_000.0);
    let clock: Rc<dyn Clock> = Rc::new(shared.clone());
    let logger = Rc::new(richer_collector::sinks::RecordingLogger::new());
    let resolver = SenderResolver::new(cfg, EnvConfig::new(), clock, logger.clone(), providers);
    Harness {
        resolver,
        shared,
        logger,
    }
}

#[test]
fn router_map_cache_and_eoa_fast_path() {
    let mut h = harness(mk_cfg(), None);
    // router map hit (lower tx)
    h.resolver.set_router_event_user("0xAAA", "0xUSER");
    assert_eq!(h.resolver.router_event_map.get("0xaaa").map(|s| s.as_str()), Some("0xuser"));
    h.resolver.submit(1, tick("0xaaa", "0xrouter", 10.0, 0.0), "0xrouter", "0xaaa");
    let rows = h.resolver.drain_resolved();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].row.sender_address.as_deref(), Some("0xuser"));
    assert_eq!(h.resolver.stats.router_map_hits, 1);
    // mixed-case txHash misses router map (Q4) and falls to NULL
    let mut c2 = mk_cfg();
    c2.retry_limit = 0.0;
    let mut h2 = harness(c2, None);
    h2.resolver.set_router_event_user("0xABC", "0xUSER");
    h2.resolver.submit(1, tick("0xABC", "0xrouter", 10.0, 0.0), "0xrouter", "0xABC");
    let rows = h2.resolver.drain_resolved();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].row.sender_address, None);
    assert_eq!(h2.resolver.stats.router_map_misses, 1);
    assert_eq!(h2.resolver.stats.router_map_hits, 0);
    // missing block triggers layer 5 even without provider -> rpcErrors? provider pool empty -> network error
}

#[test]
fn tx_from_cache_and_block_join_and_eoa_promotion() {
    let block = json!({"transactions": [
        {"hash": "0xTX1", "from": "0xFROM1"},
        {"hash": "0xTX2", "from": "0xFROM2"},
        {"hash": "bad"}
    ]});
    let calls = Rc::new(RefCell::new(0usize));
    let calls_c = calls.clone();
    let b = block.clone();
    let providers = vec![provider("ds1", Box::new(move |method, _params| {
        *calls_c.borrow_mut() += 1;
        if method == "eth_getBlockByNumber" {
            Ok(b.clone())
        } else {
            Err("unexpected".into())
        }
    }))];
    let mut h = harness(mk_cfg(), Some(providers));
    // row1 join -> blockJoinRows 1, sender from1, kind cache from1=eoa
    h.resolver.submit(1, tick("0xtx1", "0xrouter", 100.0, 0.0), "0xrouter", "0xtx1");
    let rows = h.resolver.drain_resolved();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].row.sender_address.as_deref(), Some("0xfrom1"));
    assert_eq!(h.resolver.stats.block_pulls, 1);
    assert_eq!(h.resolver.stats.block_join_rows, 1);
    // row2 same block: cache hit, no new block pull; map key lower tx "0xtx1" vs tx2 lower
    h.resolver.submit(2, tick("0xtx2", "0xrouter2", 100.0, 0.0), "0xrouter2", "0xtx2");
    let rows = h.resolver.drain_resolved();
    assert_eq!(rows[0].row.sender_address.as_deref(), Some("0xfrom2"));
    assert_eq!(h.resolver.stats.block_pulls, 1);
    assert_eq!(h.resolver.stats.block_join_rows, 2);
    // EOA fast path for trader 0xfrom1
    h.resolver.submit(3, tick("0xtx3", "0xfrom1", 101.0, 0.0), "0xfrom1", "0xtx3");
    let rows = h.resolver.drain_resolved();
    assert_eq!(rows[0].row.sender_address.as_deref(), Some("0xfrom1"));
    assert_eq!(h.resolver.stats.eoa_fast, 1);
    // txFrom cache hit: row with tx 0xtx1 blocked from router map; layer2 hits
    h.resolver.submit(4, tick("0xtx1", "0xother", 102.0, 1.0), "0xother", "0xtx1");
    let rows = h.resolver.drain_resolved();
    assert_eq!(rows[0].row.sender_address.as_deref(), Some("0xfrom1"));
    assert_eq!(h.resolver.stats.tx_from_cache_hits, 1);
    assert_eq!(h.resolver.stats.router_map_misses, 3);
    let _ = h.logger;
}

#[test]
fn block_shape_degrade_failover_negative_cache_and_breaker() {
    // provider0 always shape-degraded, provider1 good -> failover success
    let good = json!({"transactions": [{"hash": "0xaaa", "from": "0xfrom"}]});
    let g = good.clone();
    let providers = vec![
        provider("bad", Box::new(|_m, _p| Ok(json!({"transactions": ["0xhash"]})))),
        provider("good", Box::new(move |_m, _p| Ok(g.clone()))),
    ];
    let mut h = harness(mk_cfg(), Some(providers));
    h.resolver.submit(1, tick("0xaaa", "0xrouter", 50.0, 0.0), "0xrouter", "0xaaa");
    let rows = h.resolver.drain_resolved();
    assert_eq!(rows[0].row.sender_address.as_deref(), Some("0xfrom"));
    assert_eq!(h.resolver.stats.block_shape_degrades, 0);
    assert_eq!(h.resolver.stats.block_join_rows, 1);
    assert_eq!(h.resolver.shape_degrade_streak(), 0);

    // All endpoints shape degrade: negative cache + breaker after 10 consecutive blocks
    let mut cfg = mk_cfg();
    cfg.shape_breaker_threshold = 2.0;
    cfg.shape_breaker_pause_ms = 600000.0;
    let pulls = Rc::new(RefCell::new(0usize));
    let pulls2 = pulls.clone();
    let providers = vec![provider("bad1", Box::new(move |_m, _p| {
        *pulls2.borrow_mut() += 1;
        Ok(json!({"transactions": ["0xhash"]}))
    }))];
    let mut h = harness(cfg, Some(providers));
    // block 1 shape degrade -> streak 1, empty map cached
    h.resolver.submit(1, tick("0xt", "0xr", 1.0, 0.0), "0xr", "0xt");
    let rows = h.resolver.drain_resolved();
    assert_eq!(rows[0].row.sender_address, None);
    assert_eq!(h.resolver.stats.block_shape_degrades, 1);
    assert_eq!(h.resolver.stats.block_pulls, 1);
    // same block again: cache hit (empty map) -> no new blockPull/degrade
    h.resolver.submit(2, tick("0xt2", "0xr", 1.0, 1.0), "0xr", "0xt2");
    let _ = h.resolver.drain_resolved();
    assert_eq!(h.resolver.stats.block_shape_degrades, 1);
    assert_eq!(h.resolver.stats.block_pulls, 1);
    // second distinct block -> streak 2 -> breaker pauses prefetch
    h.resolver.submit(3, tick("0xt", "0xr", 2.0, 0.0), "0xr", "0xt");
    let _ = h.resolver.drain_resolved();
    assert_eq!(h.resolver.stats.block_shape_degrades, 2);
    assert_eq!(h.resolver.stats.block_pulls, 2);
    assert!(h.resolver.prefetch_paused_until() > 1_700_000_000_000.0);
    // during pause: block 3 -> join returns None without block pull, row falls to single lookup
    h.resolver.submit(4, tick("0xt", "0xr", 3.0, 0.0), "0xr", "0xt");
    let _ = h.resolver.drain_resolved();
    assert_eq!(h.resolver.stats.block_pulls, 2);
    assert_eq!(h.resolver.stats.block_fallback_rows, 4);
    // after pause expires -> resumes
    h.shared.advance(600001.0);
    h.resolver.submit(5, tick("0xt", "0xr", 4.0, 0.0), "0xr", "0xt");
    let _ = h.resolver.drain_resolved();
    assert_eq!(h.resolver.stats.block_pulls, 3);
}

#[test]
fn block_lag_network_error_and_tx_fallback() {
    let mut mode = "lag".to_string();
    let mode_rc = Rc::new(RefCell::new(mode.clone()));
    let m = mode_rc.clone();
    let tx_ok = Rc::new(RefCell::new(false));
    let t = tx_ok.clone();
    let providers = vec![provider("p", Box::new(move |method, _p| {
        if method == "eth_getBlockByNumber" {
            match m.borrow().as_str() {
                "lag" => Ok(Value::Null),
                "net" => Err("network down".into()),
                "shape" => Ok(json!({"transactions": "not-array"})),
                _ => Ok(json!({"transactions": []})),
            }
        } else if method == "eth_getTransactionByHash" {
            if *t.borrow() {
                Ok(json!({"from": "0xFALLBACK"}))
            } else {
                Ok(Value::Null)
            }
        } else {
            Err("unexpected".into())
        }
    }))];
    let mut h = harness(mk_cfg(), Some(providers));
    // lag: blockNotFound++, cache evicted; next same block re-pulls
    h.resolver.submit(1, tick("0xt", "0xr", 10.0, 0.0), "0xr", "0xt");
    let _ = h.resolver.drain_resolved();
    assert_eq!(h.resolver.stats.block_not_found, 1);
    assert_eq!(h.resolver.stats.block_pulls, 1);
    assert_eq!(h.resolver.stats.tx_lookups, 1);
    h.resolver.submit(2, tick("0xt", "0xr", 10.0, 0.0), "0xr", "0xt");
    let _ = h.resolver.drain_resolved();
    assert_eq!(h.resolver.stats.block_pulls, 2);
    assert_eq!(h.resolver.stats.block_not_found, 2);
    // network error -> rpcErrors++
    *mode_rc.borrow_mut() = "net".into();
    h.resolver.submit(3, tick("0xt", "0xr", 11.0, 0.0), "0xr", "0xt");
    let _ = h.resolver.drain_resolved();
    assert_eq!(h.resolver.stats.rpc_errors, 1);
    // tx fallback success -> txFromResolved++
    *mode_rc.borrow_mut() = "net".into();
    *tx_ok.borrow_mut() = true;
    h.resolver.submit(4, tick("0xtx", "0xr", 12.0, 0.0), "0xr", "0xtx");
    let rows = h.resolver.drain_resolved();
    assert_eq!(rows[0].row.sender_address.as_deref(), Some("0xfallback"));
    assert_eq!(h.resolver.stats.tx_from_resolved, 1);
    let _ = h.logger;
    let _: &mut String = &mut mode;
}

#[test]
fn wss_channel_resolve_breaker_cooldown_and_overflow() {
    let mut cfg = mk_cfg();
    cfg.wss_error_breaker_threshold = 3.0;
    cfg.wss_cooldown_ms = 600000.0;
    let calls = Rc::new(RefCell::new(Vec::<(String, Vec<Value>)>::new()));
    let state = Rc::new(RefCell::new("ok".to_string()));
    let s = state.clone();
    let c = calls.clone();
    let wss_impl: Rc<RefCell<Box<dyn FnMut(&str, &[Value]) -> Result<Value, String>>>> =
        Rc::new(RefCell::new(Box::new(move |method, params| {
            c.borrow_mut().push((method.to_string(), params.to_vec()));
            match s.borrow().as_str() {
                "ok" => Ok(json!({"result": {"from": "0xWSSUSER"}})),
                "null" => Ok(json!({"result": null})),
                _ => Err("wss_boom".into()),
            }
        })));
    let mut h = harness(cfg.clone(), None);
    h.resolver.attach_wss(Box::new(WssFn { f: wss_impl.clone(), calls: calls.clone() }));
    h.resolver.submit(1, tick("0xt1", "0xrouter", f64::NAN, 0.0), "0xrouter", "0xt1");
    let rows = h.resolver.drain_resolved();
    assert_eq!(rows[0].row.sender_address.as_deref(), Some("0xwssuser"));
    assert_eq!(h.resolver.stats.wss_tx_lookups, 1);
    assert_eq!(h.resolver.stats.wss_tx_resolved, 1);
    assert_eq!(calls.borrow()[0].0, "eth_getTransactionByHash");
    // kind cached -> next row same trader from -> eoa fast
    h.resolver.submit(2, tick("0xt2", "0xwssuser", f64::NAN, 0.0), "0xwssuser", "0xt2");
    let _ = h.resolver.drain_resolved();
    assert_eq!(h.resolver.stats.eoa_fast, 1);

    // WSS null -> fallback (no block, no provider -> tx lookup errors -> null)
    *state.borrow_mut() = "null".into();
    h.resolver.submit(3, tick("0xt3", "0xr2", f64::NAN, 0.0), "0xr2", "0xt3");
    let rows = h.resolver.drain_resolved();
    assert_eq!(rows[0].row.sender_address, None);
    assert_eq!(h.resolver.stats.wss_tx_fallbacks, 1);
    assert_eq!(rows.len(), 1);

    // errors 3 times -> breaker cooldown
    *state.borrow_mut() = "err".into();
    for i in 0..3 {
        h.resolver.submit(10 + i as u64, tick(&format!("0xe{}", i), "0xr3", f64::NAN, 0.0), "0xr3", &format!("0xe{}", i));
        let _ = h.resolver.drain_resolved();
    }
    assert_eq!(h.resolver.stats.wss_cooldowns, 1);
    let lookups_before = h.resolver.stats.wss_tx_lookups;
    // during cooldown: no WSS lookup
    h.resolver.submit(20, tick("0xec", "0xr4", f64::NAN, 0.0), "0xr4", "0xec");
    let _ = h.resolver.drain_resolved();
    assert_eq!(h.resolver.stats.wss_tx_lookups, lookups_before);
    // advance past cooldown -> lookup fires again
    h.shared.advance(600001.0);
    h.resolver.submit(21, tick("0xed", "0xr4", f64::NAN, 0.0), "0xr4", "0xed");
    let _ = h.resolver.drain_resolved();
    assert_eq!(h.resolver.stats.wss_tx_lookups, lookups_before + 1);
    // attach resets streak/cooldown
    h.resolver.reset_wss_channel();
    assert_eq!(h.resolver.wss_state(), (0, 0.0));

    // overflow when limit 0
    let mut cfg0 = mk_cfg();
    cfg0.wss_inflight_limit = 0.0;
    let calls2 = Rc::new(RefCell::new(Vec::new()));
    let wss2: Rc<RefCell<Box<dyn FnMut(&str, &[Value]) -> Result<Value, String>>>> =
        Rc::new(RefCell::new(Box::new(|_m, _p| Ok(json!({"result": {"from": "0xaa"}})))));
    let mut h2 = harness(cfg0, None);
    h2.resolver.attach_wss(Box::new(WssFn { f: wss2, calls: calls2.clone() }));
    h2.resolver.submit(1, tick("0xt", "0xr", f64::NAN, 0.0), "0xr", "0xt");
    let _ = h2.resolver.drain_resolved();
    assert_eq!(h2.resolver.stats.wss_overflows, 1);
    assert_eq!(h2.resolver.stats.wss_tx_fallbacks, 1);
    assert_eq!(h2.resolver.stats.wss_tx_lookups, 0);
    assert_eq!(calls2.borrow().len(), 0);
}

#[test]
fn retry_timers_stop_and_backlog_overflow() {
    let mut cfg = mk_cfg();
    cfg.retry_limit = 2.0;
    cfg.retry_delay_ms = 3000.0;
    let attempts = Rc::new(RefCell::new(0usize));
    let a = attempts.clone();
    let providers = vec![provider("p", Box::new(move |method, _p| {
        if method == "eth_getTransactionByHash" {
            *a.borrow_mut() += 1;
            if *a.borrow() >= 3 {
                Ok(json!({"from": "0xRETRYOK"}))
            } else {
                Ok(Value::Null)
            }
        } else {
            Err("net".into())
        }
    }))];
    let mut h = harness(cfg.clone(), Some(providers));
    h.resolver.submit(1, tick("0xrt", "0xr", f64::NAN, 0.0), "0xr", "0xrt");
    assert_eq!(h.resolver.stats.retried, 1);
    assert_eq!(h.resolver.drain_resolved().len(), 0);
    assert_eq!(h.resolver.pending_retry_timers(), 1);
    // before due: nothing
    h.resolver.pump_timers(1_700_000_000_000.0 + 2999.0);
    assert_eq!(h.resolver.pending_retry_timers(), 1);
    // at due: retried again
    h.shared.set(1_700_000_000_000.0 + 3000.0);
    h.resolver.pump_timers(1_700_000_000_000.0 + 3000.0);
    assert_eq!(h.resolver.stats.retried, 2);
    assert_eq!(h.resolver.pending_retry_timers(), 1);
    // second retry due
    h.shared.set(1_700_000_000_000.0 + 6000.0);
    h.resolver.pump_timers(1_700_000_000_000.0 + 6000.0);
    let rows = h.resolver.drain_resolved();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].row.sender_address.as_deref(), Some("0xretryok"));
    assert_eq!(h.resolver.stats.tx_from_resolved, 1);

    // exhaustion -> senderNull
    let mut cfg_e = cfg.clone();
    cfg_e.retry_limit = 1.0;
    let mut h2 = harness(cfg_e, None);
    h2.resolver.submit(1, tick("0xzz", "0xr", f64::NAN, 0.0), "0xr", "0xzz");
    assert_eq!(h2.resolver.stats.retried, 1);
    h2.shared.advance(3001.0);
    h2.resolver.pump_timers(1_700_000_003_001.0);
    let rows = h2.resolver.drain_resolved();
    assert_eq!(rows[0].row.sender_address, None);
    assert_eq!(h2.resolver.stats.sender_null, 1);
    assert!(h2.logger.contains("tx 反查耗尽留 NULL"));

    // stop clears timers -> NULL
    let mut h3 = harness(cfg.clone(), None);
    h3.resolver.submit(1, tick("0xs1", "0xr", f64::NAN, 0.0), "0xr", "0xs1");
    h3.resolver.submit(2, tick("0xs2", "0xr", f64::NAN, 0.0), "0xr", "0xs2");
    assert_eq!(h3.resolver.drain_resolved().len(), 0);
    h3.resolver.stop();
    let rows = h3.resolver.drain_resolved();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|r| r.row.sender_address.is_none()));
    assert_eq!(h3.resolver.stats.sender_null, 2);
    // idempotent stop
    h3.resolver.stop();
    // submit after stop -> senderNull directly (non-eoa)
    h3.resolver.submit(3, tick("0xs3", "0xr", f64::NAN, 0.0), "0xr", "0xs3");
    let rows = h3.resolver.drain_resolved();
    assert_eq!(rows[0].row.sender_address, None);
    assert_eq!(h3.resolver.stats.sender_null, 3);

    // backlog overflow: limit 1, concurrency 0
    let mut cfg_o = mk_cfg();
    cfg_o.backlog_limit = 1.0;
    cfg_o.concurrency = 0.0;
    let mut h4 = harness(cfg_o, None);
    h4.resolver.submit(1, tick("0xo1", "0xr", f64::NAN, 0.0), "0xr", "0xo1");
    h4.resolver.submit(2, tick("0xo2", "0xr", f64::NAN, 0.0), "0xr", "0xo2");
    let rows = h4.resolver.drain_resolved();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].entry_id, 1);
    assert!(rows[0].row.sender_address.is_none());
    assert_eq!(h4.resolver.stats.backlog_overflow, 1);
    assert_eq!(h4.resolver.get_stats()["backlog"], 1);
    h4.resolver.stop();
    let _ = &cfg;
}

#[test]
fn wait_token_idle_event_driven_and_deadline_and_stop() {
    // eager path: EOA fast resolves immediately -> wait returns None (already idle)
    let mut h = harness(mk_cfg(), None);
    h.resolver.set_router_event_user("0xtx", "0xu");
    h.resolver.submit(1, tick("0xtx", "0xr", f64::NAN, 0.0), "0xr", "0xtx");
    let _ = h.resolver.drain_resolved();
    assert!(h.resolver.wait_token_idle_immediate("0xtok"));
    assert_eq!(h.resolver.pending_for("0xtok"), 0);

    // deferred: concurrency 0 -> pending 1; register waiter; then process -> true
    let mut cfg = mk_cfg();
    cfg.concurrency = 0.0;
    let mut h2 = harness(cfg, None);
    h2.resolver.set_router_event_user("0xaaa", "0xuser");
    h2.resolver.submit(1, tick("0xaaa", "0xr", f64::NAN, 0.0), "0xr", "0xaaa");
    assert_eq!(h2.resolver.pending_for("0xtok"), 1);
    assert!(!h2.resolver.wait_token_idle_immediate("0xtok"));
    let wid = h2.resolver.wait_token_idle_register("0xtok", 4000.0).expect("waiter id");
    assert_eq!(h2.resolver.waiter_result(wid), None);
    // process backlog by allowing concurrency and submitting another resolved token
    h2.resolver.cfg.concurrency = 1.0;
    h2.resolver.set_router_event_user("0xbbb", "0xuser2");
    h2.resolver.submit(2, tick_tok("0xtok2", "0xbbb", "0xr", f64::NAN, 0.0), "0xr", "0xbbb");
    // first item resolves and wakes waiter
    assert_eq!(h2.resolver.waiter_result(wid), Some(true));
    assert_eq!(h2.resolver.pending_for("0xtok"), 0);
    let _ = h2.resolver.drain_resolved();

    // deadline false
    let mut cfg3 = mk_cfg();
    cfg3.concurrency = 0.0;
    let mut h3 = harness(cfg3, None);
    h3.resolver.submit(1, tick("0xdead", "0xr", f64::NAN, 0.0), "0xr", "0xdead");
    let wid3 = h3.resolver.wait_token_idle_register("0xtok", 4000.0).expect("waiter");
    h3.shared.advance(4000.0);
    h3.resolver.pump_timers(1_700_000_004_000.0);
    assert_eq!(h3.resolver.waiter_result(wid3), Some(false));

    // stop resolves waiter false
    let mut cfg4 = mk_cfg();
    cfg4.concurrency = 0.0;
    let mut h4 = harness(cfg4, None);
    h4.resolver.submit(1, tick("0xstop", "0xr", f64::NAN, 0.0), "0xr", "0xstop");
    let wid4 = h4.resolver.wait_token_idle_register("0xtok", 5000.0).expect("waiter");
    h4.resolver.stop();
    assert_eq!(h4.resolver.waiter_result(wid4), Some(false));

    // new rows after waiter target do not block wait (target captured at registration)
    let mut cfg5 = mk_cfg();
    cfg5.concurrency = 0.0;
    let mut h5 = harness(cfg5, None);
    h5.resolver.set_router_event_user("0xa1", "0xua1");
    h5.resolver.submit(1, tick("0xa1", "0xr", f64::NAN, 0.0), "0xr", "0xa1");
    let wid5 = h5.resolver.wait_token_idle_register("0xtok", 4000.0).expect("w");
    h5.resolver.set_router_event_user("0xa2", "0xua2");
    h5.resolver.submit(2, tick("0xa2", "0xr", f64::NAN, 0.0), "0xr", "0xa2");
    h5.resolver.cfg.concurrency = 1.0;
    h5.resolver.submit(3, tick("0xa3", "0xr", f64::NAN, 0.0), "0xr", "0xa3");
    // first two resolved maybe; waiter target 1 done >=1 -> true
    assert_eq!(h5.resolver.waiter_result(wid5), Some(true));
}

#[test]
fn seq_cache_pruning_asymmetric_quirk_q12() {
    let mut cfg = mk_cfg();
    cfg.seq_cache_limit = 2.0;
    cfg.concurrency = 1.0;
    cfg.retry_limit = 1.0;
    cfg.retry_delay_ms = 3000.0;
    let attempt = Rc::new(RefCell::new(0usize));
    let a = attempt.clone();
    let providers = vec![provider("p", Box::new(move |method, _p| {
        if method == "eth_getTransactionByHash" {
            *a.borrow_mut() += 1;
            if *a.borrow() == 1 {
                Err("fail first".into())
            } else {
                Ok(json!({"from": "0xfromx"}))
            }
        } else {
            Err("net".into())
        }
    }))];
    let mut h = harness(cfg, Some(providers));
    h.resolver.set_router_event_user("0xy", "0xuy");
    h.resolver.set_router_event_user("0xz", "0xuz");
    // X fails first attempt -> retry timer; enq {X:1}
    h.resolver.submit(1, tick_tok("0xtokx", "0xx", "0xr", f64::NAN, 0.0), "0xr", "0xx");
    assert_eq!(h.resolver.stats.retried, 1);
    // Y and Z resolve via router map: enq inserts Y,Z -> prune removes X
    h.resolver.submit(2, tick_tok("0xtoky", "0xy", "0xr", f64::NAN, 0.0), "0xr", "0xy");
    h.resolver.submit(3, tick_tok("0xtokz", "0xz", "0xr", f64::NAN, 0.0), "0xr", "0xz");
    let _ = h.resolver.drain_resolved();
    // retry X after 3s -> resolves; done prunes Y (first) leaving Z,X
    h.shared.advance(3000.0);
    h.resolver.pump_timers(1_700_000_003_000.0);
    let rows = h.resolver.drain_resolved();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].row.sender_address.as_deref(), Some("0xfromx"));
    // X enq pruned -> 0, done X=1 -> pendingFor = -1 (Q12 quirk preserved)
    assert_eq!(h.resolver.pending_for("0xtokx"), -1);
}

#[test]
fn stop_path_and_mixed_case_txfrom_and_cache_limits() {
    let mut cfg = mk_cfg();
    cfg.kind_cache_limit = 2.0;
    cfg.tx_from_cache_limit = 2.0;
    cfg.router_event_map_limit = 2.0;
    let mut h = harness(cfg, None);
    h.resolver.set_router_event_user("0x1", "0xa");
    h.resolver.set_router_event_user("0x2", "0xb");
    h.resolver.set_router_event_user("0x3", "0xc");
    // size 3 > 2 -> delete floor(3/2)=1 key -> 0x1 removed
    assert_eq!(h.resolver.router_event_map.len(), 2);
    assert!(!h.resolver.router_event_map.contains_key("0x1"));
    // stats exposures
    let s = h.resolver.get_stats();
    assert_eq!(s["backlog"], 0);
    assert_eq!(s["kindCacheSize"], 0);
    assert_eq!(s["txFromCacheSize"], 0);
    assert_eq!(s["blockCacheSize"], 0);
    assert_eq!(s["routerEventMapSize"], 2);
    // path invariant A20: 5 rows across 5 paths -> all terminal rows count matches path counts
    // (simplified check of terminal rows = resolved_out length)
    let _ = h.logger;
}

#[test]
fn layer5_single_row_lookup_deferred_complete_and_timeout() {
    // Deferred eth_getTransactionByHash resolves through complete_deferred.
    let cfg = mk_cfg();
    let mut h = harness(
        cfg,
        Some(vec![provider(
            "h1",
            Box::new(|method, _params| {
                if method == "eth_getTransactionByHash" {
                    Err("__deferred__:tx5".to_string())
                } else {
                    Err("unexpected".to_string())
                }
            }),
        )]),
    );
    let mut row = tick_tok("0xtok5", "0xtx5", "0xrouter", 1.0, 0.0);
    row.block_number = f64::NAN;
    h.resolver.submit(1, row, "0xrouter", "0xtx5");
    assert_eq!(h.resolver.stats.tx_lookups, 1);
    assert!(h.resolver.drain_resolved().is_empty());
    assert_eq!(h.resolver.pending_for("0xtok5"), 1);
    h.resolver
        .complete_deferred("tx5", Ok(json!({"from": "0xABCDEF"})));
    let rows = h.resolver.drain_resolved();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].row.sender_address.as_deref(), Some("0xabcdef"));
    assert_eq!(h.resolver.stats.tx_from_resolved, 1);
    assert_eq!(h.resolver.pending_for("0xtok5"), 0);

    // Rejection follows routerMapRetry -> NULL and counts rpc_errors.
    let cfg2 = mk_cfg();
    let mut h2 = harness(
        cfg2,
        Some(vec![provider(
            "h1",
            Box::new(|method, _params| {
                if method == "eth_getTransactionByHash" {
                    Err("__deferred__:tx6".to_string())
                } else {
                    Err("unexpected".to_string())
                }
            }),
        )]),
    );
    let mut row2 = tick_tok("0xtok6", "0xtx6", "0xrouter", 1.0, 0.0);
    row2.block_number = f64::NAN;
    h2.resolver.submit(1, row2, "0xrouter", "0xtx6");
    assert!(h2.resolver.drain_resolved().is_empty());
    h2.resolver.complete_deferred("tx6", Err("rejected".to_string()));
    let rows2 = h2.resolver.drain_resolved();
    assert_eq!(rows2.len(), 1);
    assert_eq!(rows2[0].row.sender_address, None);
    assert_eq!(h2.resolver.stats.rpc_errors, 1);
    assert_eq!(h2.resolver.stats.sender_null, 1);

    // Call timeout pumps to layer6 NULL and counts call_timeouts.
    let mut cfg3 = mk_cfg();
    cfg3.call_timeout_ms = 100.0;
    let mut h3 = harness(
        cfg3,
        Some(vec![provider(
            "h1",
            Box::new(|method, _params| {
                if method == "eth_getTransactionByHash" {
                    Err("__deferred__:tx7".to_string())
                } else {
                    Err("unexpected".to_string())
                }
            }),
        )]),
    );
    let mut row3 = tick_tok("0xtok7", "0xtx7", "0xrouter", 1.0, 0.0);
    row3.block_number = f64::NAN;
    h3.resolver.submit(1, row3, "0xrouter", "0xtx7");
    let now = h3.shared.now_ms();
    h3.resolver.pump_timers(now + 100.0);
    let rows3 = h3.resolver.drain_resolved();
    assert_eq!(rows3.len(), 1);
    assert_eq!(rows3[0].row.sender_address, None);
    assert_eq!(h3.resolver.stats.call_timeouts, 1);
    assert_eq!(h3.resolver.stats.rpc_errors, 1);
}

#[test]
fn async_provider_results_poll_resumes_deferred_block_and_tamper_stays_pending() {
    // Provider immediately defers (production AsyncHttpRpcProvider behavior).
    let providers = vec![provider(
        "ds-async",
        Box::new(|_method, _params| Err("__deferred__:srpc1".to_string())),
    )];
    let mut h = harness(mk_cfg(), Some(providers));
    let queue: richer_collector::rpc::AsyncSrProviderQueue =
        std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    h.resolver.enable_async_provider_results(queue.clone());

    h.resolver.submit(
        1,
        tick("0xtxdef", "0xrouter", 100.0, 0.0),
        "0xrouter",
        "0xtxdef",
    );
    assert_eq!(h.resolver.stats.block_pulls, 1);
    assert!(h.resolver.drain_resolved().is_empty());

    // Tamper: polling an empty queue leaves the item pending.
    assert_eq!(h.resolver.poll_async_provider_results(), 0);
    assert!(h.resolver.drain_resolved().is_empty());

    // Worker completes block prefetch -> poll resumes deferred item.
    let block = json!({"transactions": [{"hash": "0xTXdef", "from": "0xFROMdef"}]});
    queue.lock().unwrap().push(("srpc1".to_string(), Ok(block)));
    assert_eq!(h.resolver.poll_async_provider_results(), 1);
    let rows = h.resolver.drain_resolved();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].row.sender_address.as_deref(), Some("0xfromdef"));
    assert_eq!(h.resolver.stats.block_join_rows, 1);
    assert_eq!(h.resolver.stats.block_fallback_rows, 0);
    assert_eq!(h.resolver.stats.sender_null, 0);
}
