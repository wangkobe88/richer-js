//! M5 engine wrappers: FourMemeWssTradingEngine / FlapWssTradingEngine thin
//! orchestration layer (ws section, platform override, collector hooks,
//! processSignal delegation) — abstract-engine-mechanisms.md §2.3, §5.5, §8.5.

mod m5_orchestration_support;

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use m5_orchestration_support::*;
use richer_engine::engine::flap::FlapWssTradingEngine;
use richer_engine::engine::fourmeme::FourMemeWssTradingEngine;
use richer_engine::r#abstract::lifecycle::{
    EngineMode, EnginePorts, EngineStatus, ExperimentInit,
};
use richer_engine::r#abstract::signals::EngineSignal;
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
    let collector_reconnect = Rc::new(std::cell::Cell::new(0));

    let mut ports = EnginePorts::new(
        Box::new(clock.clone()),
        Box::new(SeqIds::new()),
        Box::new(logger.clone()),
        Box::new(SharedTimer(scheduler.clone())),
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
    if with_collector {
        ports.collectors.push(Box::new(FakeCollector {
            label: "fourmeme".into(),
            stops: stops.clone(),
            bnb_usd: 600.0,
            last_msg: collector_last_msg.clone(),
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

fn token_info(token: &str) -> NewTokenInfo {
    NewTokenInfo {
        token: token.to_string(),
        symbol: Some("AAA".into()),
        name: Some("Alpha".into()),
        total_supply: Some(1e9),
        creator: Some("0xcreator".into()),
        request_id: Some("req-1".into()),
        block_number: Some(123),
        block_time_ms: 1_767_225_600_000.0,
        tx_hash: Some("0xtx".into()),
        nonce: Some(json!("7")),
        event_ts_sec: Some(1_767_225_600.0),
        meta: Some("meta-uri".into()),
        tax_token: Some(json!({"buy": 1})),
    }
}

fn graduation_info(token: &str) -> GraduationInfo {
    GraduationInfo {
        token: token.to_string(),
        funds_bnb: Some(15.5),
        quote_token: Some("0xquote".into()),
        dex_pool: Some("0xpool".into()),
        quote: Some("0xquote2".into()),
        platform: Some("fourmeme".into()),
    }
}

#[test]
fn fourmeme_wrapper_identity_balance_collectors_and_lifecycle() {
    let (h, ports) = make_parts(true, false);
    seed_exp(&h, json!({"tradeAmount": 0.1}), standard_pack());
    let mut eng = FourMemeWssTradingEngine::new(EngineMode::Virtual, ports).with_initial_balance(Some(55.5));
    assert_eq!(eng.inner.ws_section, "fourmemeWs");
    assert_eq!(eng.inner.name, "FourMeme WSS Trading Engine");
    assert_eq!(eng.inner.initial_balance, Some(55.5));
    assert_eq!(eng.collector_labels(), vec!["fourmeme".to_string()]);
    assert_eq!(eng.get_status(), EngineStatus::Stopped); // default pre-init value
    eng.initialize(ExperimentInit::Id("exp-1")).unwrap();
    assert_eq!(eng.get_status(), EngineStatus::Stopped);
    assert_eq!(eng.inner.platforms, vec!["fourmeme".to_string()]);
    // collector start is delayed until start()
    assert_eq!(h.collector_starts.get(), 0);
    eng.start().unwrap();
    assert_eq!(h.collector_starts.get(), 1);
    assert_eq!(eng.get_status(), EngineStatus::Running);
    assert_eq!(h.exps.0.borrow().status_updates[0].1["status"], "running");
    let stats = eng.get_stats();
    assert_eq!(stats["engine"]["mode"], "virtual");
    assert_eq!(stats["engine"]["isLive"], false);
    assert_eq!(eng.get_metrics()["engine"]["status"], "running");
    assert_eq!(eng.get_metrics()["engine"]["name"], "FourMeme WSS Trading Engine");
    eng.stop();
    assert_eq!(eng.get_status(), EngineStatus::Stopped);
    assert!(h.logger.contains("引擎已停止"));
    assert_eq!(h.exps.0.borrow().status_updates[1].1["status"], "stopped");
}

#[test]
fn fourmeme_collector_token_create_enqueues_and_persists_with_dedupe() {
    let (h, ports) = make_parts(false, true);
    seed_exp(&h, json!({"tradeAmount": 0.1}), standard_pack());
    let mut eng = FourMemeWssTradingEngine::new(EngineMode::Virtual, ports);
    eng.initialize(ExperimentInit::Id("exp-1")).unwrap();
    eng.on_collector_token_create("fourmeme", &token_info("0xaaa"));

    {
        let ev = h.writer_events.borrow();
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0].0, "token_create");
        assert_eq!(ev[0].1, "fourmeme");
        assert_eq!(ev[0].2["token"], "0xaaa");
        assert_eq!(ev[0].2["symbol"], "AAA");
        assert_eq!(ev[0].2["name"], "Alpha");
        assert_eq!(ev[0].2["blockTimeMs"], 1_767_225_600_000.0);
        assert_eq!(ev[0].2["txHash"], "0xtx");
        assert_eq!(ev[0].2["creator"], "0xcreator");
        assert_eq!(ev[0].2["blockNumber"], 123);
        assert_eq!(ev[0].2["totalSupply"], 1e9);
        // requestId is not in the wss_events payload (persisted token row only)
        assert!(ev[0].2.get("requestId").is_none());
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
    }
    // duplicate token_create callback: token row save is deduped by seen_tokens
    eng.on_collector_token_create("fourmeme", &token_info("0xaaa"));
    assert_eq!(h.tokens.0.borrow().saved.len(), 1);
}

#[test]
fn fourmeme_collector_graduation_and_quote_set_hooks() {
    let (h, ports) = make_parts(false, true);
    seed_exp(&h, json!({"tradeAmount": 0.1}), standard_pack());
    let mut eng = FourMemeWssTradingEngine::new(EngineMode::Virtual, ports);
    eng.initialize(ExperimentInit::Id("exp-1")).unwrap();
    eng.on_collector_graduation("fourmeme", &graduation_info("0xaaa"));
    {
        let ev = h.writer_events.borrow();
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0].0, "graduation");
        assert_eq!(ev[0].1, "fourmeme");
        assert_eq!(ev[0].2["token"], "0xaaa");
        assert_eq!(ev[0].2["fundsBnb"], 15.5);
        assert_eq!(ev[0].2["quoteToken"], "0xquote");
        assert_eq!(ev[0].2["dexPool"], "0xpool");
        assert_eq!(ev[0].2["quote"], "0xquote2");
    }
    let grads = h.fa.borrow().graduations.clone();
    assert_eq!(grads.len(), 1);
    assert_eq!(grads[0].0.as_deref(), Some("0xaaa"));
    assert_eq!(grads[0].1, Some(15.5));
    assert_eq!(grads[0].2.as_deref(), Some("0xquote"));
    // no holding → no graduation sell signal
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
fn flap_wrapper_identity_ws_section_and_platform_override() {
    let (h, ports) = make_parts(true, false);
    // experiment config has no platform; Flap subclass pins ['flap']
    seed_exp(&h, json!({"tradeAmount": 0.1}), standard_pack());
    let mut eng = FlapWssTradingEngine::new(EngineMode::Virtual, ports).with_initial_balance(Some(42.0));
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
    assert_eq!(eng.get_metrics()["engine"]["name"], "Flap WSS Trading Engine");
    eng.stop();
    assert_eq!(eng.get_status(), EngineStatus::Stopped);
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
fn flap_hooks_enqueue_and_persist_with_flap_platform() {
    let (h, ports) = make_parts(false, true);
    seed_exp(&h, json!({"tradeAmount": 0.1}), standard_pack());
    let mut eng = FlapWssTradingEngine::new(EngineMode::Virtual, ports);
    eng.initialize(ExperimentInit::Id("exp-1")).unwrap();
    eng.on_collector_token_create(&token_info("0xaaa"));
    {
        let ev = h.writer_events.borrow();
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0].0, "token_create");
        assert_eq!(ev[0].1, "flap");
        assert_eq!(ev[0].2["token"], "0xaaa");
    }
    let saved = h.tokens.0.borrow().saved.clone();
    assert_eq!(saved.len(), 1);
    let row = &saved[0];
    assert_eq!(row["platform"], "flap");
    assert_eq!(row["experiment_id"], "exp-1");
    // flap raw_api_data branch: totalSupply fixed 1e9 + nonce/eventTs/meta/taxToken
    assert_eq!(row["raw_api_data"]["source"], "wss_token_create");
    assert_eq!(row["raw_api_data"]["totalSupply"], 1e9);
    assert_eq!(row["raw_api_data"]["nonce"], "7");
    assert_eq!(row["raw_api_data"]["eventTs"], 1_767_225_600.0);
    assert_eq!(row["raw_api_data"]["meta"], "meta-uri");
    assert_eq!(row["raw_api_data"]["taxToken"]["buy"], 1);
    assert!(row["raw_api_data"].get("requestId").is_none());

    // graduation hook
    eng.on_collector_graduation(&graduation_info("0xaaa"));
    {
        let ev = h.writer_events.borrow();
        assert_eq!(ev.len(), 2);
        assert_eq!(ev[1].0, "graduation");
        assert_eq!(ev[1].1, "flap");
        assert_eq!(ev[1].2["token"], "0xaaa");
    }
    assert_eq!(h.fa.borrow().graduations.len(), 1);
    // quote set hook
    let payload = json!({"token": "0xaaa", "quoteToken": "0xusdt"});
    eng.on_collector_quote_set(&payload);
    {
        let ev = h.writer_events.borrow();
        assert_eq!(ev.len(), 3);
        assert_eq!(ev[2].0, "token_quote_set");
        assert_eq!(ev[2].1, "flap");
        assert_eq!(ev[2].2, payload);
    }
    // dedupe on repeat token_create
    eng.on_collector_token_create(&token_info("0xaaa"));
    assert_eq!(h.tokens.0.borrow().saved.len(), 1);
}

#[test]
fn flap_as_fourmeme_hooks_and_process_signal_delegation() {
    let (h, ports) = make_parts(false, true);
    seed_exp(&h, json!({"tradeAmount": 0.1}), standard_pack());
    let mut eng = FlapWssTradingEngine::new(EngineMode::Virtual, ports);
    eng.initialize(ExperimentInit::Id("exp-1")).unwrap();
    eng.as_fourmeme_hooks()
        .on_collector_token_create("anything", &token_info("0xbbb"));
    {
        let saved = h.tokens.0.borrow().saved.clone();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0]["platform"], "flap");
        assert_eq!(saved[0]["token_address"], "0xbbb");
        let ev = h.writer_events.borrow();
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0].1, "flap");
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

// Keep handles fields referenced for future extension.
#[allow(dead_code)]
fn _unused(h: &Handles) -> (f64, f64, usize) {
    (
        h.clock.now(),
        h.trades.0.borrow().rows.len() as f64,
        h.stops.0.borrow().len(),
    )
}
