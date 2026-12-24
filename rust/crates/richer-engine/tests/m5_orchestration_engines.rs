//! M5 engine wrappers: FourMemeWssTradingEngine / FlapWssTradingEngine thin
//! orchestration layer (ws section, platform override, collector hooks,
//! collector payload contract, M4 Callbacks bridge, processSignal delegation)
//! — abstract-engine-mechanisms.md §2.3, §5.5, §8.5; collector-core §2.2.

mod m5_orchestration_support;

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use m5_orchestration_support::*;
use richer_collector::sinks::Callbacks;
use richer_engine::engine::flap::FlapWssTradingEngine;
use richer_engine::engine::fourmeme::FourMemeWssTradingEngine;
use richer_engine::r#abstract::lifecycle::{
    EngineMode, EnginePorts, EngineStatus, ExperimentInit,
};
use richer_engine::r#abstract::signals::EngineSignal;
use richer_engine::traits::NoopSleeper;
use serde_json::{json, Value};

#[allow(dead_code)]
struct Handles {
    clock: SharedClock,
    scheduler: SharedScheduler,
    logger: SharedLogger,
    fa: SharedFa,
    signals: FakeSignalRepo,
    trades: FakeTradeRepo,
    tokens: FakeTokenRepo,
    exps: FakeExperimentRepo,
    packs: FakePackRepo,
    stops: StopLog,
    events: Rc<RefCell<Vec<(Value, Value)>>>,
    alerts: Rc<RefCell<Vec<(String, String)>>>,
    writer_events: Rc<RefCell<Vec<(String, String, Value)>>>,
    collector_starts: Rc<std::cell::Cell<u32>>,
    collector_last_msg: Rc<std::cell::Cell<Option<f64>>>,
    collector_reconnect: Rc<std::cell::Cell<u32>>,
}

fn make_parts(with_collector: bool, with_writer: bool) -> (Handles, EnginePorts) {
    let clock = SharedClock::new(1_700_000_000_000.0);
    let scheduler = SharedScheduler::new(1_700_000_000_000.0);
    let logger = SharedLogger::new();
    let fa = SharedFa::new();
    let signals = FakeSignalRepo::new();
    let trades = FakeTradeRepo::new(Vec::new());
    let tokens = FakeTokenRepo::new();
    let exps = FakeExperimentRepo::new();
    let packs = FakePackRepo(Rc::new(RefCell::new(None)));
    let stops = StopLog(Rc::new(RefCell::new(Vec::new())));
    let events = Rc::new(RefCell::new(Vec::new()));
    let alerts = Rc::new(RefCell::new(Vec::new()));
    let writer_events = Rc::new(RefCell::new(Vec::new()));
    let snapshots = Rc::new(RefCell::new(Vec::new()));
    let regimes = Rc::new(RefCell::new(Vec::new()));
    let wss_events = Rc::new(RefCell::new(HashMap::new()));
    let stats = FakeStatsProvider(Rc::new(RefCell::new(Default::default())));
    let collector_starts = Rc::new(std::cell::Cell::new(0));
    let collector_last_msg = Rc::new(std::cell::Cell::new(None));
    let collector_start_time = Rc::new(std::cell::Cell::new(None));
    let collector_pulled = Rc::new(RefCell::new(HashMap::new()));
    let collector_reconnect = Rc::new(std::cell::Cell::new(0));

    let mut ports = EnginePorts::new(
        Box::new(clock.clone()),
        Box::new(SeqIds::new()),
        Box::new(logger.clone()),
        Box::new(SharedTimer(scheduler.clone())),
        Box::new(NoopSleeper),
        Box::new(FakeFa(fa.clone())),
    );
    ports.signal_repo = Some(Box::new(signals.clone()));
    ports.trade_repo = Some(Box::new(trades.clone()));
    ports.token_repo = Some(Box::new(tokens.clone()));
    ports.experiment_repo = Some(Box::new(exps.clone()));
    ports.strategy_pack_repo = Some(Box::new(packs.clone()));
    ports.snapshot_repo = Some(Box::new(FakeSnapshotRepo(snapshots)));
    ports.market_regime_repo = Some(Box::new(FakeMarketRegimeRepo(regimes)));
    ports.wss_event_repo = Some(Box::new(FakeWssEventRepo(wss_events)));
    ports.event_sink = Some(Box::new(FakeEventSink(events.clone())));
    ports.alert_sink = Some(Box::new(FakeAlertSink(alerts.clone())));
    ports.stats_provider = Some(Box::new(stats));
    ports.fresh_wallet_loader = Some(Box::new(FakeFreshWalletLoader {
        result: Ok(Default::default()),
    }));
    if with_collector {
        ports.collectors.push(Box::new(FakeCollector {
            label: "fourmeme".into(),
            stops: stops.clone(),
            bnb_usd: 600.0,
            last_msg: collector_last_msg.clone(),
            start_time: collector_start_time.clone(),
            pulled: collector_pulled,
            reconnect_calls: collector_reconnect.clone(),
            fail_stop: false,
            start_calls: collector_starts.clone(),
        }));
    }
    if with_writer {
        ports.event_writer = Some(Box::new(FakeEventWriter {
            log: stops.clone(),
            events: writer_events.clone(),
        }));
        ports.sender_resolver = Some(Box::new(FakeSenderResolver {
            log: stops.clone(),
        }));
    }
    (
        Handles {
            clock,
            scheduler,
            logger,
            fa,
            signals,
            trades,
            tokens,
            exps,
            packs,
            stops,
            events,
            alerts,
            writer_events,
            collector_starts,
            collector_last_msg,
            collector_reconnect,
        },
        ports,
    )
}

fn seed_exp(h: &Handles, config: Value, pack: Value) {
    let mut config = config;
    if let Some(obj) = config.as_object_mut() {
        if !obj.contains_key("strategyId") {
            if let Some(id) = pack.get("id").and_then(|v| v.as_str()) {
                obj.insert("strategyId".into(), Value::String(id.to_string()));
            }
        }
    }
    *h.packs.0.borrow_mut() = Some(pack);
    h.exps.0.borrow_mut().row = Some(experiment_row(config));
}

fn standard_pack() -> Value {
    pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    )
}

/// Full four.meme `token_create` info shape (collector-core §2.2).
fn fm_token_create(token: &str) -> Value {
    json!({
        "creator": "0xcreator",
        "token": token,
        "requestId": "req-1",
        "name": "Alpha",
        "symbol": "AAA",
        "totalSupply": 1e9,
        "blockNumber": 123,
        "blockTimeMs": 1_767_225_600_000_i64,
        "txHash": "0xtx"
    })
}

/// Full flap `token_create` info shape (no totalSupply).
fn flap_token_create(token: &str) -> Value {
    json!({
        "eventTsSec": 1_767_225_600.0,
        "creator": "0xcreator",
        "nonce": "7",
        "token": token,
        "name": "Alpha",
        "symbol": "AAA",
        "meta": "meta-uri",
        "taxToken": true,
        "blockNumber": 123,
        "blockTimeMs": 1_767_225_600_000_i64,
        "txHash": "0xtx"
    })
}

/// Full four.meme `graduation` info shape (`LiquidityAdded`).
fn fm_graduation(token: &str, quote: &str) -> Value {
    json!({
        "token": token,
        "offers": 1_234_567_890.0,
        "quote": quote,
        "fundsBnb": 15.5,
        "blockNumber": 456,
        "blockTimeMs": 1_767_225_601_000_i64,
        "txHash": "0xgrad"
    })
}

/// Full flap `graduation` info shape (`LaunchedToDEX`).
fn flap_graduation(token: &str) -> Value {
    json!({
        "token": token,
        "dexPool": "0xpool",
        "tokenAmount": 5_000_000_000.0,
        "fundsBnb": 3.0,
        "fundsQuote": null,
        "quoteToken": null,
        "blockNumber": 789,
        "blockTimeMs": 1_767_225_602_000_i64,
        "txHash": "0xgrad2"
    })
}

#[test]
fn fourmeme_wrapper_identity_balance_collectors_and_lifecycle() {
    let (h, ports) = make_parts(true, false);
    seed_exp(&h, json!({"tradeAmount": 0.1, "initial_capital": 500}), standard_pack());
    let mut eng =
        FourMemeWssTradingEngine::new(EngineMode::Virtual, ports).with_initial_balance(Some(55.5));
    assert_eq!(eng.inner.ws_section, "fourmemeWs");
    assert_eq!(eng.inner.name, "FourMeme WSS Trading Engine");
    assert_eq!(eng.inner.initial_balance, Some(55.5));
    assert_eq!(eng.collector_labels(), vec!["fourmeme".to_string()]);
    assert_eq!(eng.get_status(), EngineStatus::Stopped);
    eng.initialize(ExperimentInit::Id("exp-1")).unwrap();
    assert_eq!(eng.get_status(), EngineStatus::Stopped);
    assert_eq!(eng.inner.platforms, vec!["fourmeme".to_string()]);
    // constructor initialBalance || 100 overrides experiment initial_capital
    assert_eq!(eng.inner.initial_balance, Some(55.5));
    assert_eq!(h.collector_starts.get(), 0);
    eng.start().unwrap();
    assert_eq!(h.collector_starts.get(), 1);
    assert_eq!(eng.get_status(), EngineStatus::Running);
    assert_eq!(h.exps.0.borrow().status_updates[0].1["status"], "running");
    let stats = eng.get_stats();
    assert_eq!(stats["engine"]["mode"], "virtual");
    assert_eq!(stats["engine"]["isLive"], false);
    assert_eq!(eng.get_metrics()["engine"]["status"], "running");
    assert_eq!(
        eng.get_metrics()["engine"]["name"],
        "FourMeme WSS Trading Engine"
    );
    eng.stop();
    assert_eq!(eng.get_status(), EngineStatus::Stopped);
    assert!(h.logger.contains("引擎已停止"));
    assert_eq!(h.exps.0.borrow().status_updates[1].1["status"], "stopped");

    // default initialBalance = 100 (JS engineConfig.initialBalance || 100); 0 is falsy → 100
    for (requested, expected) in [(None, 100.0), (Some(0.0), 100.0), (Some(f64::NAN), 100.0)] {
        let (h2, ports2) = make_parts(false, false);
        seed_exp(
            &h2,
            json!({"tradeAmount": 0.1, "initial_capital": 500}),
            standard_pack(),
        );
        let mut e2 = FourMemeWssTradingEngine::new(EngineMode::Virtual, ports2)
            .with_initial_balance(requested);
        assert_eq!(e2.inner.initial_balance, Some(expected));
        e2.initialize(ExperimentInit::Id("exp-1")).unwrap();
        assert_eq!(e2.inner.initial_balance, Some(expected));
        assert_eq!(e2.inner.current_balance(), expected);
    }
}

#[test]
fn fourmeme_token_create_hook_enqueues_full_payload_and_persists_record() {
    let (h, ports) = make_parts(false, true);
    seed_exp(&h, json!({"tradeAmount": 0.1}), standard_pack());
    let mut eng = FourMemeWssTradingEngine::new(EngineMode::Virtual, ports);
    eng.initialize(ExperimentInit::Id("exp-1")).unwrap();
    let info = fm_token_create("0xaaa");
    eng.on_collector_token_create("fourmeme", &info);

    {
        let ev = h.writer_events.borrow();
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0].0, "token_create");
        assert_eq!(ev[0].1, "fourmeme");
        // enqueue passes the full collector info object verbatim (all keys incl. requestId)
        assert_eq!(ev[0].2, info);
        let keys: Vec<&String> = ev[0].2.as_object().unwrap().keys().collect();
        assert_eq!(
            keys,
            vec![
                "creator",
                "token",
                "requestId",
                "name",
                "symbol",
                "totalSupply",
                "blockNumber",
                "blockTimeMs",
                "txHash"
            ]
        );
    }
    {
        let saved = h.tokens.0.borrow().saved.clone();
        assert_eq!(saved.len(), 1);
        let row = &saved[0];
        assert_eq!(row["experiment_id"], "exp-1");
        assert_eq!(row["token_address"], "0xaaa");
        assert_eq!(row["token_symbol"], "AAA");
        assert_eq!(row["platform"], "fourmeme");
        assert_eq!(row["data_source"], "wss");
        assert_eq!(row["raw_api_data"]["source"], "wss_token_create");
        assert_eq!(row["raw_api_data"]["requestId"], "req-1");
        assert_eq!(row["raw_api_data"]["totalSupply"], 1e9);
        assert_eq!(row["raw_api_data"]["name"], "Alpha");
        assert_eq!(row["raw_api_data"]["creator"], "0xcreator");
        assert_eq!(row["raw_api_data"]["blockNumber"], 123);
        assert_eq!(row["raw_api_data"]["txHash"], "0xtx");
    }
    // duplicate token_create callback: token row save is deduped by seen_tokens
    eng.on_collector_token_create("fourmeme", &info);
    assert_eq!(h.tokens.0.borrow().saved.len(), 1);
}

#[test]
fn fourmeme_graduation_and_quote_set_hooks_pass_full_payload() {
    let (h, ports) = make_parts(false, true);
    seed_exp(&h, json!({"tradeAmount": 0.1}), standard_pack());
    let mut eng = FourMemeWssTradingEngine::new(EngineMode::Virtual, ports);
    eng.initialize(ExperimentInit::Id("exp-2")).unwrap();
    let info = fm_graduation("0xaaa", "0x0000000000000000000000000000000000000000");
    eng.on_collector_graduation("fourmeme", &info);
    {
        let ev = h.writer_events.borrow();
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0].0, "graduation");
        assert_eq!(ev[0].1, "fourmeme");
        assert_eq!(ev[0].2, info);
        let keys: Vec<&String> = ev[0].2.as_object().unwrap().keys().collect();
        assert_eq!(
            keys,
            vec![
                "token",
                "offers",
                "quote",
                "fundsBnb",
                "blockNumber",
                "blockTimeMs",
                "txHash"
            ]
        );
    }
    let grads = h.fa.borrow().graduations.clone();
    assert_eq!(grads.len(), 1);
    assert_eq!(grads[0].0.as_deref(), Some("0xaaa"));
    assert_eq!(grads[0].1, Some(15.5));
    // four.meme info has no quoteToken key → FA noteGraduation quote arg stays null
    assert_eq!(grads[0].2, None);
    assert!(h.signals.0.borrow().rows.is_empty());

    let payload = json!({"token": "0xbbb", "quoteToken": "0xusdt"});
    eng.on_collector_quote_set("fourmeme", &payload);
    let ev = h.writer_events.borrow();
    assert_eq!(ev.len(), 2);
    assert_eq!(ev[1].0, "token_quote_set");
    assert_eq!(ev[1].1, "fourmeme");
    assert_eq!(ev[1].2, payload);
}

#[test]
fn fourmeme_backfill_hook_enqueues_only() {
    let (h, ports) = make_parts(false, true);
    seed_exp(&h, json!({"tradeAmount": 0.1}), standard_pack());
    let mut eng = FourMemeWssTradingEngine::new(EngineMode::Virtual, ports);
    eng.initialize(ExperimentInit::Id("exp-1")).unwrap();
    let info = fm_token_create("0xbackfill");
    eng.on_backfill_token_create("fourmeme", &info);
    {
        let ev = h.writer_events.borrow();
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0].0, "token_create");
        assert_eq!(ev[0].1, "fourmeme");
        assert_eq!(ev[0].2, info);
    }
    // T426: no experiment_tokens row, no seen_tokens poison
    assert!(h.tokens.0.borrow().saved.is_empty());
    // a subsequent real token_create still persists
    eng.on_collector_token_create("fourmeme", &fm_token_create("0xbackfill"));
    assert_eq!(h.tokens.0.borrow().saved.len(), 1);
}

#[test]
fn flap_wrapper_identity_ws_section_and_platform_override() {
    let (h, ports) = make_parts(true, false);
    seed_exp(&h, json!({"tradeAmount": 0.1}), standard_pack());
    let mut eng =
        FlapWssTradingEngine::new(EngineMode::Virtual, ports).with_initial_balance(Some(42.0));
    assert_eq!(eng.inner.ws_section, "flapWs");
    assert_eq!(eng.inner.name, "Flap WSS Trading Engine");
    assert_eq!(eng.inner.initial_balance, Some(42.0));
    assert_eq!(eng.collector_labels(), vec!["fourmeme".to_string()]);
    eng.initialize(ExperimentInit::Id("exp-1")).unwrap();
    assert_eq!(eng.inner.platforms, vec!["flap".to_string()]);
    eng.start().unwrap();
    assert_eq!(eng.get_status(), EngineStatus::Running);
    assert_eq!(h.collector_starts.get(), 1);
    assert_eq!(eng.get_stats()["engine"]["mode"], "virtual");
    assert_eq!(eng.get_metrics()["engine"]["status"], "running");
    assert_eq!(
        eng.get_metrics()["engine"]["name"],
        "Flap WSS Trading Engine"
    );
    eng.stop();
    assert_eq!(eng.get_status(), EngineStatus::Stopped);

    // default initialBalance = 100 for Flap too
    let (h_def, ports_def) = make_parts(false, false);
    seed_exp(&h_def, json!({"tradeAmount": 0.1}), standard_pack());
    let mut ed = FlapWssTradingEngine::new(EngineMode::Virtual, ports_def);
    assert_eq!(ed.inner.initial_balance, Some(100.0));
    ed.initialize(ExperimentInit::Id("exp-1")).unwrap();
    assert_eq!(ed.inner.current_balance(), 100.0);

    // flapWs ws section is read (flap-specific snapshot interval override)
    let (h2, ports2) = make_parts(false, false);
    seed_exp(
        &h2,
        json!({"tradeAmount": 0.1, "flapWs": {"portfolioSnapshotIntervalMs": 1234}}),
        standard_pack(),
    );
    let mut eng2 = FlapWssTradingEngine::new(EngineMode::Virtual, ports2);
    eng2.initialize(ExperimentInit::Id("exp-1")).unwrap();
    eng2.start().unwrap();
    let due = h2
        .scheduler
        .0
        .borrow()
        .pending()
        .iter()
        .find(|t| t.token == "interval:portfolioSnapshot")
        .map(|t| t.due_ms - h2.clock.now());
    assert_eq!(due, Some(1234.0));
    eng2.stop();
}

#[test]
fn flap_hooks_enqueue_full_payloads_and_persist_flap_record() {
    let (h, ports) = make_parts(false, true);
    seed_exp(&h, json!({"tradeAmount": 0.1}), standard_pack());
    let mut eng = FlapWssTradingEngine::new(EngineMode::Virtual, ports);
    eng.initialize(ExperimentInit::Id("exp-1")).unwrap();
    let info = flap_token_create("0xaaa");
    eng.on_collector_token_create(&info);
    {
        let ev = h.writer_events.borrow();
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0].0, "token_create");
        assert_eq!(ev[0].1, "flap");
        assert_eq!(ev[0].2, info);
        let keys: Vec<&String> = ev[0].2.as_object().unwrap().keys().collect();
        assert_eq!(
            keys,
            vec![
                "eventTsSec",
                "creator",
                "nonce",
                "token",
                "name",
                "symbol",
                "meta",
                "taxToken",
                "blockNumber",
                "blockTimeMs",
                "txHash"
            ]
        );
        // no flap totalSupply key in the wss_events payload
        assert!(ev[0].2.get("totalSupply").is_none());
    }
    let saved = h.tokens.0.borrow().saved.clone();
    assert_eq!(saved.len(), 1);
    let row = &saved[0];
    assert_eq!(row["platform"], "flap");
    assert_eq!(row["experiment_id"], "exp-1");
    assert_eq!(row["raw_api_data"]["source"], "wss_token_create");
    assert_eq!(row["raw_api_data"]["totalSupply"], 1e9);
    assert_eq!(row["raw_api_data"]["nonce"], "7");
    assert_eq!(row["raw_api_data"]["eventTs"], 1_767_225_600.0);
    assert_eq!(row["raw_api_data"]["meta"], "meta-uri");
    assert_eq!(row["raw_api_data"]["taxToken"], true);
    assert!(row["raw_api_data"].get("requestId").is_none());

    // graduation hook: full flap payload
    let ginfo = flap_graduation("0xaaa");
    eng.on_collector_graduation(&ginfo);
    {
        let ev = h.writer_events.borrow();
        assert_eq!(ev.len(), 2);
        assert_eq!(ev[1].0, "graduation");
        assert_eq!(ev[1].1, "flap");
        assert_eq!(ev[1].2, ginfo);
        let keys: Vec<&String> = ev[1].2.as_object().unwrap().keys().collect();
        assert_eq!(
            keys,
            vec![
                "token",
                "dexPool",
                "tokenAmount",
                "fundsBnb",
                "fundsQuote",
                "quoteToken",
                "blockNumber",
                "blockTimeMs",
                "txHash"
            ]
        );
    }
    let grads = h.fa.borrow().graduations.clone();
    assert_eq!(grads.len(), 1);
    assert_eq!(grads[0].1, Some(3.0));
    assert_eq!(grads[0].2, None); // quoteToken null in flap BNB-pair graduation

    // quote set hook
    let payload = json!({
        "token": "0xaaa",
        "quoteToken": "0xusdt",
        "blockNumber": 790,
        "logIndex": 2,
        "blockTimeMs": 1_767_225_603_000_i64,
        "txHash": "0xqs"
    });
    eng.on_collector_quote_set(&payload);
    {
        let ev = h.writer_events.borrow();
        assert_eq!(ev.len(), 3);
        assert_eq!(ev[2].0, "token_quote_set");
        assert_eq!(ev[2].1, "flap");
        assert_eq!(ev[2].2, payload);
    }
    // backfill hook on flap
    let binfo = flap_token_create("0xbackfill");
    eng.on_backfill_token_create(&binfo);
    {
        let ev = h.writer_events.borrow();
        assert_eq!(ev.len(), 4);
        assert_eq!(ev[3].0, "token_create");
        assert_eq!(ev[3].1, "flap");
        assert_eq!(ev[3].2, binfo);
    }
    assert_eq!(h.tokens.0.borrow().saved.len(), 1);
    // dedupe on repeat token_create
    eng.on_collector_token_create(&info);
    assert_eq!(h.tokens.0.borrow().saved.len(), 1);
}

#[test]
fn m4_callbacks_bridge_forwards_full_value_info() {
    // FourMeme wrapper as M4 Callbacks: token_create/graduation/backfill wired; quote_set absent.
    let (h, ports) = make_parts(false, true);
    seed_exp(&h, json!({"tradeAmount": 0.1}), standard_pack());
    let mut eng = FourMemeWssTradingEngine::new(EngineMode::Virtual, ports);
    eng.initialize(ExperimentInit::Id("exp-1")).unwrap();
    assert!(eng.has_on_backfill_token_create());
    assert!(!eng.has_on_quote_set());
    let cb: &mut dyn Callbacks = &mut eng;
    cb.on_token_create(&fm_token_create("0xaaa"));
    cb.on_backfill_token_create(&fm_token_create("0xback"));
    cb.on_quote_set(&json!({"token": "0xignored"}));
    {
        let ev = h.writer_events.borrow();
        assert_eq!(ev.len(), 2);
        assert_eq!(ev[0].0, "token_create");
        assert_eq!(ev[0].2, fm_token_create("0xaaa"));
        assert_eq!(ev[1].2, fm_token_create("0xback"));
    }
    // create persisted only for 0xaaa; backfill 0xback not persisted
    let saved = h.tokens.0.borrow().saved.clone();
    assert_eq!(saved.len(), 1);
    assert_eq!(saved[0]["token_address"], "0xaaa");

    // Flap wrapper as M4 Callbacks: includes quote_set and backfill.
    let (h2, ports2) = make_parts(false, true);
    seed_exp(&h2, json!({"tradeAmount": 0.1}), standard_pack());
    let mut feng = FlapWssTradingEngine::new(EngineMode::Virtual, ports2);
    feng.initialize(ExperimentInit::Id("exp-1")).unwrap();
    assert!(feng.has_on_backfill_token_create());
    assert!(feng.has_on_quote_set());
    let fcb: &mut dyn Callbacks = &mut feng;
    fcb.on_token_create(&flap_token_create("0xflp"));
    fcb.on_quote_set(&json!({"token": "0xflp", "quoteToken": "0xusdt"}));
    fcb.on_backfill_token_create(&flap_token_create("0xflpback"));
    fcb.on_graduation(&flap_graduation("0xflp"));
    {
        let ev = h2.writer_events.borrow();
        assert_eq!(ev.len(), 4);
        assert_eq!(ev[0].0, "token_create");
        assert_eq!(ev[0].1, "flap");
        assert_eq!(ev[1].0, "token_quote_set");
        assert_eq!(ev[1].1, "flap");
        assert_eq!(ev[2].0, "token_create");
        assert_eq!(ev[2].2, flap_token_create("0xflpback"));
        assert_eq!(ev[3].0, "graduation");
        assert_eq!(ev[3].2, flap_graduation("0xflp"));
    }
    let saved2 = h2.tokens.0.borrow().saved.clone();
    assert_eq!(saved2.len(), 1);
    assert_eq!(saved2[0]["token_address"], "0xflp");
}

#[test]
fn flap_as_fourmeme_hooks_and_process_signal_delegation() {
    let (h, ports) = make_parts(false, true);
    seed_exp(&h, json!({"tradeAmount": 0.1}), standard_pack());
    let mut eng = FlapWssTradingEngine::new(EngineMode::Virtual, ports);
    eng.initialize(ExperimentInit::Id("exp-1")).unwrap();
    eng.as_fourmeme_hooks()
        .on_collector_token_create("anything", &flap_token_create("0xbbb"));
    {
        let saved = h.tokens.0.borrow().saved.clone();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0]["platform"], "flap");
        assert_eq!(saved[0]["token_address"], "0xbbb");
        let ev = h.writer_events.borrow();
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0].1, "flap");
        assert_eq!(ev[0].2, flap_token_create("0xbbb"));
    }

    // process_signal delegation: requires running engine; unknown action still
    // persists row and marks failed
    eng.start().unwrap();
    let mut sig = EngineSignal::new_buy(
        "AAA",
        "0xaaa",
        "bsc",
        1.0,
        "manual",
        None,
        None,
        None,
        json!({}),
        1_700_000_000_000.0,
    );
    sig.action = "bogus".into();
    let out = eng.process_signal(&sig, None).unwrap();
    assert!(!out.success);
    assert_eq!(out.message.as_deref(), Some("未知动作: bogus"));
    let signals = h.signals.0.borrow();
    assert_eq!(signals.rows.len(), 1);
    let (_, row) = signals.rows.iter().next().unwrap();
    assert_eq!(row["action"], "bogus");
    assert_eq!(row["metadata"]["execution_status"], "failed");
}
