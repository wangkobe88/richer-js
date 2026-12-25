//! M5 orchestration lifecycle: initialize / start / stop / intervals / stop order
//! (abstract-engine-mechanisms.md §2, §5.6, §8.5).

mod m5_orchestration_support;

use m5_orchestration_support::*;
use richer_engine::r#abstract::gate_orchestrator::{GateServices, GateServicesFactory};
use richer_engine::r#abstract::lifecycle::EngineStatus;
use richer_engine::r#abstract::live::adapters::prod::GateModuleFlags;
use richer_strategy::JsVal;
use serde_json::{json, Value};

#[test]
fn initialize_resolves_pure_pack_and_components() {
    let mut w = World::virtual_default();
    w.init_simple().expect("init ok");
    assert!(w.engine.initialized);
    assert_eq!(w.engine.get_status(), EngineStatus::Stopped);
    assert!(w.engine.is_stopped);
    assert_eq!(w.engine.experiment_id, "exp-1");
    assert!(w.engine.portfolio_id.starts_with("portfolio_"));
    assert_eq!(w.engine.strategy_engine.get_strategy_count(), 2);
    assert!(!w.engine.unified_gate_layer);
    assert_eq!(w.engine.ws.signal_debounce_ms, 1500.0);
    assert_eq!(w.engine.trade_amount, 0.1);
    assert_eq!(w.engine.round_summary.as_ref().map(|r| r.experiment_id.as_str()), Some("exp-1"));
    // cash initialised from experiment.initial_capital=100
    assert_eq!(w.engine.current_balance(), 100.0);
    // ws sections loaded
    assert!(w.logger.contains("引擎初始化完成"));
}

#[test]
fn initialize_unknown_experiment_id_reports_exact_error() {
    let mut w = World::virtual_default();
    w.engine.ports.strategy_pack_repo = Some(Box::new(FakePackRepo(std::rc::Rc::new(
        std::cell::RefCell::new(None),
    ))));
    let err = w
        .engine
        .initialize(richer_engine::r#abstract::lifecycle::ExperimentInit::Id("missing"))
        .unwrap_err();
    assert_eq!(err.message(), "实验加载失败: 未找到实验");
}

#[test]
fn initialize_gate0_fail_fast_on_legacy_config() {
    let mut w = World::virtual_default();
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    let err = w
        .init(pack, json!({"preBuyCheck": {"foo": 1}}))
        .unwrap_err();
    assert!(err.contains("BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY"));
    assert!(err.contains("config.preBuyCheck 在场"));
    assert!(w.exps.0.borrow().status_updates.is_empty());
}

#[test]
fn start_returns_immediately_registers_intervals_and_updates_status() {
    let mut w = World::new(WorldOpts {
        with_collector: true,
        ..WorldOpts::default()
    });
    w.init_simple().unwrap();
    w.engine.start().unwrap();
    assert_eq!(w.engine.get_status(), EngineStatus::Running);
    assert!(!w.engine.is_stopped);
    assert_eq!(w.collector_starts.get(), 1);
    let names: Vec<&str> = w.engine.intervals.keys().map(|s| s.as_str()).collect();
    for expected in [
        "portfolioSnapshot",
        "stats",
        "wssDownGuard",
        "prune",
        "marketRegime",
        "stopLossScan",
    ] {
        assert!(names.contains(&expected), "missing interval {expected}");
    }
    {
        let exps = w.exps.0.borrow();
        assert_eq!(exps.status_updates.len(), 1);
        let (id, patch) = &exps.status_updates[0];
        assert_eq!(id, "exp-1");
        assert_eq!(patch["status"], "running");
        assert_eq!(patch["stopped_at"], serde_json::Value::Null);
        assert!(patch["started_at"].as_str().unwrap().ends_with('Z'));
        assert!(patch["updated_at"].as_str().unwrap().ends_with('Z'));
    }
    // starting again warns and does not duplicate updates
    w.engine.start().unwrap();
    assert_eq!(w.exps.0.borrow().status_updates.len(), 1);
    assert!(w.logger.contains("引擎已在运行中"));
}

#[test]
fn start_before_initialize_throws() {
    let mut w = World::virtual_default();
    let err = w.engine.start().unwrap_err();
    assert_eq!(err.message(), "引擎未初始化，请先调用 initialize()");
}

#[test]
fn interval_timers_drive_snapshot_stats_regime_and_loop_count() {
    let mut w = World::virtual_default();
    w.init_simple().unwrap();
    w.engine.start().unwrap();
    // portfolio snapshot every 30s
    w.advance_and_fire(30_000.0);
    assert_eq!(w.engine.loop_count, 1);
    assert_eq!(w.snapshots.borrow().len(), 1);
    let snap = w.snapshots.borrow()[0].clone();
    assert_eq!(snap["experiment_id"], "exp-1");
    assert_eq!(snap["positions_count"], 0);
    assert_eq!(snap["metadata"].as_str().unwrap().contains("\"loop_count\":1"), true);
    // market regime snapshot every 60s when FA provides one
    let snap_mkt = richer_fa::market::MarketSnapshot {
        minute_key: 28_333_333.0,
        fed_age_ms: 100.0,
        newborn1h: 5.0,
        cohort_n: 10.0,
        rocket_rate: Some(0.1),
        young_mean_ret_pct: Some(2.5),
        death_rate: Some(0.2),
        flow_buy_bnb: 3.0,
        flow_sell_bnb: 1.0,
        flow_bs_ratio: Some(3.0),
        total_bnb: 4.0,
        trade_count: 20.0,
        active_wallets: 8.0,
        active_buyers: 5.0,
        active_sellers: 3.0,
        avg_trade_bnb: Some(0.2),
        bnb_per_wallet: Some(0.5),
    };
    w.fa.borrow_mut().market_snapshot = Some(snap_mkt);
    w.advance_and_fire(30_000.0);
    assert_eq!(w.regimes.borrow().len(), 1);
    let reg = w.regimes.borrow()[0].clone();
    assert_eq!(reg["source"], "exp-1");
    assert_eq!(reg["newborn_count_1h"], 5.0);
    assert_eq!(reg["flow_buy_bnb"], 3.0);
}

#[test]
fn stats_interval_writes_experiment_stats_and_handles_failure() {
    let mut w = World::virtual_default();
    w.init_simple().unwrap();
    w.engine.start().unwrap();
    w.advance_and_fire(1_800_000.0);
    assert_eq!(w.stats.0.borrow().calls.len(), 1);
    assert_eq!(w.exps.0.borrow().stats_updates.len(), 1);
    // failure path logs "计算统计数据失败"
    w.stats.0.borrow_mut().fail = Some("stats boom".into());
    w.advance_and_fire(1_800_000.0);
    assert!(w.logger.contains("计算统计数据失败: stats boom"));
}

#[test]
fn stop_order_eventwriter_senderresolver_collectors_and_status_patch() {
    let mut w = World::new(WorldOpts {
        with_collector: true,
        with_writer: true,
        ..WorldOpts::default()
    });
    w.init_simple().unwrap();
    w.engine.start().unwrap();
    let before_snaps = w.snapshots.borrow().len();
    w.engine.stop();
    assert!(w.engine.is_stopped);
    assert_eq!(w.engine.get_status(), EngineStatus::Stopped);
    let log = w.stops.0.borrow().clone();
    let ew = log.iter().position(|s| s == "stop:eventWriter").unwrap();
    let sr = log.iter().position(|s| s == "stop:senderResolver").unwrap();
    let co = log.iter().position(|s| s == "stop:collector:fourmeme").unwrap();
    assert!(ew < sr && sr < co, "stop order wrong: {log:?}");
    // intervals cleared and removed from task map
    assert!(w.engine.intervals.is_empty());
    assert!(w.engine.engine_tasks.is_empty());
    // final snapshot created + stopped status patch
    assert_eq!(w.snapshots.borrow().len(), before_snaps + 1);
    let last = w.exps.0.borrow().status_updates.last().cloned().unwrap();
    assert_eq!(last.1["status"], "stopped");
    assert!(last.1["stopped_at"].as_str().unwrap().ends_with('Z'));
    // second stop no-op
    let count = w.exps.0.borrow().status_updates.len();
    w.engine.stop();
    assert_eq!(w.exps.0.borrow().status_updates.len(), count);
}

#[test]
fn stop_clears_throttle_and_debouncer_timers() {
    let mut w = World::virtual_default();
    w.init_simple().unwrap();
    w.engine.start().unwrap();
    let mut throttle = richer_core::buy_signal_throttle::BuySignalThrottle::new(
        Some(3000.0),
        Some(5.0),
        Some(0.0),
    );
    let _ = throttle.admit("0xa", 1000.0, None);
    w.engine.buy_signal_throttle = throttle;
    assert_eq!(w.engine.buy_signal_throttle.size(), 1);
    w.engine.stop();
    assert_eq!(w.engine.buy_signal_throttle.size(), 0);
}

#[test]
fn metrics_and_stats_payload_shapes() {
    let mut w = World::new(WorldOpts {
        with_collector: true,
        ..WorldOpts::default()
    });
    w.init_simple().unwrap();
    w.engine.metrics.factors_updated_count = 7;
    w.collector_start_time.set(Some(1_699_999_000_000.0));
    w.collector_last_msg.set(Some(1_699_999_999_000.0));
    let metrics = w.engine.get_metrics_value();
    assert_eq!(metrics["engine"]["status"], "stopped");
    assert_eq!(metrics["engine"]["mode"], "virtual");
    assert_eq!(metrics["engine"]["loopCount"], 0);
    assert_eq!(metrics["engine"]["id"], w.engine.engine_id);
    assert!(metrics["portfolio"]["totalValue"].is_string());
    // JS `_roundSummary` exists after initialize → four undefined fields → JSON {}
    assert_eq!(metrics["summary"], json!({}));

    let stats = w.engine.get_stats();
    assert_eq!(stats["engine"]["isLive"], false);
    assert_eq!(stats["engine"]["id"], w.engine.engine_id);
    assert_eq!(stats["metrics"]["factorsUpdatedCount"], 7);
    for k in [
        "totalTrades",
        "successfulTrades",
        "failedTrades",
        "totalSignals",
        "executedSignals",
        "debounceFired",
        "debounceSuppressed",
        "buySignalThrottled",
    ] {
        assert_eq!(stats["metrics"][k], 0, "metrics.{k}");
    }
    assert!(stats["metrics"]["lastFactorsUpdatedAt"].is_null());
    assert!(stats["metrics"]["lastBuyEvalAt"].is_null());
    assert_eq!(stats["collectors"][0]["platform"], "fourmeme");
    assert_eq!(
        stats["collectors"][0]["lastMessageAt"].as_f64(),
        Some(1_699_999_999_000.0)
    );
    assert_eq!(
        stats["collectors"][0]["stats"]["startTime"].as_f64(),
        Some(1_699_999_000_000.0)
    );
    assert_eq!(
        stats["collectors"][0]["stats"]["lastMessageAt"].as_f64(),
        Some(1_699_999_999_000.0)
    );
    assert_eq!(stats["factorAggregator"]["tokens"], 0);
    assert_eq!(stats["tokenPool"]["total"], 0);
    assert!(stats["senderResolver"].is_null());
    assert!(stats["eventWriter"].is_null());
    assert_eq!(stats["buying"], 0);
    assert_eq!(stats["selling"], 0);
    assert_eq!(stats["debouncePending"], 0);
    // engine id is stable across calls (JS this._id, not Date.now per call)
    w.clock.advance(5000.0);
    assert_eq!(w.engine.get_stats()["engine"]["id"], w.engine.engine_id);
    assert_eq!(w.engine.get_metrics_value()["engine"]["id"], w.engine.engine_id);

    // writer/resolver injected → stats sections become objects (not hardcoded null)
    let mut w2 = World::new(WorldOpts {
        with_collector: true,
        with_writer: true,
        ..WorldOpts::default()
    });
    w2.init_simple().unwrap();
    let stats2 = w2.engine.get_stats();
    assert_eq!(stats2["eventWriter"]["enqueued"], 0);
    assert_eq!(stats2["senderResolver"]["pending"], 0);
    // pre-init metrics/summary shape
    let w3 = World::virtual_default();
    assert!(w3.engine.get_metrics_value()["summary"].is_null());
    assert_eq!(w3.engine.build_portfolio_summary(), json!({}));
}

#[test]
fn fresh_wallet_loader_required_and_failure_throws() {
    // missing loader port → loud initialize failure (no silent fail-open)
    let mut w = World::virtual_default();
    w.engine.ports.fresh_wallet_loader = None;
    let err = w.init_simple().unwrap_err();
    assert!(err.contains("新钱包画像集注入失败（freshWalletHoldPct 依赖）"), "{err}");
    assert!(err.contains("FreshWalletProfilesLoader 未注入"), "{err}");
    assert!(!w.engine.initialized);

    // loader error → exact message prefix propagates, engine not initialized
    let mut w2 = World::virtual_default();
    w2.engine.ports.fresh_wallet_loader = Some(Box::new(FakeFreshWalletLoader {
        result: Err("fresh boom".into()),
    }));
    let err2 = w2.init_simple().unwrap_err();
    assert_eq!(
        err2,
        "新钱包画像集注入失败（freshWalletHoldPct 依赖）: fresh boom"
    );
    assert!(!w2.engine.initialized);

    // success → profiles injected into FA (snapshot content preserved)
    struct Loader;
    impl richer_engine::traits::FreshWalletProfilesLoader for Loader {
        fn load_fresh_wallet_winrates(
            &self,
        ) -> Result<std::collections::BTreeMap<String, f64>, String> {
            let mut m = std::collections::BTreeMap::new();
            m.insert("0xw".to_string(), 12.5);
            Ok(m)
        }
    }
    let mut w3 = World::virtual_default();
    w3.engine.ports.fresh_wallet_loader = Some(Box::new(Loader));
    w3.init_simple().unwrap();
    assert_eq!(
        w3.fa.borrow().fresh_profiles,
        Some(vec![("0xw".to_string(), 12.5)])
    );
}

#[test]
fn observation_signals_enabled_initializes_and_invalid_config_disables_only_observation() {
    let mut w = World::new(WorldOpts {
        with_observation_repo: true,
        ..WorldOpts::default()
    });
    w.observations.borrow_mut().push(json!({
        "token_address": "0xobs",
        "signal_type": "OBSERVE",
        "created_at": "2026-01-01T00:00:01.000Z"
    }));
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(
        pack.clone(),
        json!({"fourmemeWs": {"observationSignals": {"enabled": true, "maxPerToken": 2}}}),
    )
    .unwrap();
    let svc = w.engine.observation_service.as_ref().expect("obs service");
    assert_eq!(svc.cfg().max_per_token, 2);
    assert_eq!(svc.states().len(), 1);

    let mut w2 = World::new(WorldOpts {
        with_observation_repo: true,
        ..WorldOpts::default()
    });
    w2.init(
        pack,
        json!({"fourmemeWs": {"observationSignals": {"enabled": true, "maxPerToken": 99}}}),
    )
    .unwrap();
    assert!(w2.engine.observation_service.is_none());
    assert!(w2.logger.contains("观察信号机制启用失败，本次不启用"));
    assert!(w2.engine.initialized);
}

#[test]
fn retired_sell_debounce_keys_warn_and_debouncer_real_constructor() {
    let mut w = World::virtual_default();
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(
        pack,
        json!({"fourmemeWs": {"signalDebounceMs": 200, "signalDebounceMaxWaitMs": 1000, "sellDebounceMs": 1234}}),
    )
    .unwrap();
    assert_eq!(w.engine.ws.signal_debounce_ms, 200.0);
    assert_eq!(w.engine.ws.signal_debounce_max_wait_ms, 1000.0);
    assert!(w.logger.contains("已退役"));
}

#[test]
fn sell_confirm_debouncer_uses_neutral_placeholder_params() {
    use richer_core::sell_confirm_debouncer::SellLegOpts;
    let mut w = World::virtual_default();
    w.init_simple().unwrap();
    let now = w.clock.now();
    // Neutral ctor params 0/0/120000: touch without leg-level opts fires immediately
    // (every real sell-leg touch passes its own three keys; bypass legs never touch).
    let fired = w.engine.sell_confirm_debouncer.touch_real(
        &mut *w.engine.ports.timer,
        "0xaaa",
        Some(&json!({"tx_hash": "0x1", "log_index": 1})),
        None,
        now,
    );
    assert_eq!(fired.len(), 1);
    assert_eq!(w.engine.sell_confirm_debouncer.size(), 0);
    // With leg-level opts the confirm window opens and records its snapshot.
    let opts = SellLegOpts::from_f64s(Some(3500.0), Some(5.0), Some(120000.0), None);
    let fired2 = w.engine.sell_confirm_debouncer.touch_real(
        &mut *w.engine.ports.timer,
        "0xbbb",
        Some(&json!({"tx_hash": "0x2", "log_index": 1})),
        Some(&opts),
        now,
    );
    assert!(fired2.is_empty());
    assert_eq!(w.engine.sell_confirm_debouncer.size(), 1);
    let snap = w.engine.sell_confirm_debouncer.pending_snapshot();
    assert_eq!(snap[0].1.debounce_ms.to_number(), 3500.0);
    assert_eq!(snap[0].1.min_ticks.to_number(), 5.0);
    assert_eq!(snap[0].1.max_wait_ms.to_number(), 120000.0);
}

#[test]
fn portfolio_summary_shape_matches_js_undefined_omission() {
    let mut w = World::virtual_default();
    w.init_simple().unwrap();
    let empty = w.engine.build_portfolio_summary();
    assert!(empty.is_object());
    assert_eq!(empty["positions"], json!([]));
    assert_eq!(empty["cashBalance"], "100");
    assert_eq!(empty["availableBalance"], "100");

    w.seed_holding("0xaaa", "AAA", 2.0, 5.0);
    let s = w.engine.build_portfolio_summary();
    let pos = &s["positions"][0];
    assert_eq!(pos["tokenAddress"], "0xaaa");
    assert_eq!(pos["amount"], "2");
    assert_eq!(pos["currentPrice"], "5");
    assert_eq!(pos["value"], "10");
    assert!(pos.get("pnl").is_some());
    // JS PM Position has no symbol/averagePurchasePrice/pnlPercentage → omitted
    assert!(pos.get("symbol").is_none());
    assert!(pos.get("averagePurchasePrice").is_none());
    assert!(pos.get("pnlPercentage").is_none());
}


#[test]
fn dynamic_gate_services_factory_receives_resolved_pack_modules() {
    struct CaptureFactory {
        seen: std::rc::Rc<std::cell::RefCell<Option<Value>>>,
        ws_seen: std::rc::Rc<std::cell::RefCell<Option<Value>>>,
    }
    impl GateServicesFactory for CaptureFactory {
        fn create(
            &self,
            ws_merged: &Value,
            modules: Option<&JsVal>,
            _experiment_config: &Value,
        ) -> Result<Box<dyn GateServices>, String> {
            let modules_v = match modules {
                Some(m) => serde_json::from_str(&m.js_json_stringify())
                    .map_err(|e| format!("parse modules: {e}"))?,
                None => Value::Null,
            };
            *self.seen.borrow_mut() = Some(modules_v);
            *self.ws_seen.borrow_mut() = Some(ws_merged.clone());
            Ok(Box::new(FakeGateServices::all_pass()))
        }
    }
    let mut w = World::virtual_default();
    w.engine.ports.gate_services = None;
    let seen = std::rc::Rc::new(std::cell::RefCell::new(None));
    let ws_seen = std::rc::Rc::new(std::cell::RefCell::new(None));
    w.engine.ports.gate_services_factory = Some(Box::new(CaptureFactory {
        seen: seen.clone(),
        ws_seen: ws_seen.clone(),
    }));
    let pack = unified_pack(
        json!([{
            "priority": 1,
            "cards": 4,
            "condition": "tokenAgeSec >= 3",
            "signalGate": {"maxTriggers": 2, "bpPassLevels": ["good", "neutral"]}
        }]),
        json!([default_sell_leg()]),
    );
    w.init(
        pack,
        json!({"tradeAmount": 0.1, "positionManagement": {"perCardBNB": 0.025}}),
    )
    .unwrap();
    let modules = seen.borrow().clone().expect("factory called");
    assert_eq!(modules["cheatCheck"], "v2");
    assert_eq!(modules["actFrontGate"], "v2");
    assert_eq!(modules["buyPointCheck"], "v2");
    assert_eq!(modules["factorCheck"], "v1");
    // N3 anti-drift: lifecycle flags share the same GateModuleFlags derivation
    // as ProdGateServicesFactory (no second `_packMod` interpretation).
    let flags = GateModuleFlags::from_pack_modules(Some(&modules));
    assert_eq!(w.engine.act_front_gate_enabled, flags.act_front_gate);
    assert_eq!(w.engine.factor_gate_enabled, flags.factor_check);
    assert!(flags.act_front_gate && flags.factor_check);
    assert!(w.engine.ports.gate_services.is_some());
    assert!(w.engine.ports.gate_services_factory.is_none());
    assert!(ws_seen.borrow().is_some());

    // When gate_services is injected directly, the factory is not called.
    let mut w2 = World::virtual_default();
    let seen2 = std::rc::Rc::new(std::cell::RefCell::new(None));
    w2.engine.ports.gate_services_factory = Some(Box::new(CaptureFactory {
        seen: seen2.clone(),
        ws_seen: std::rc::Rc::new(std::cell::RefCell::new(None)),
    }));
    w2.init_simple().unwrap();
    assert!(seen2.borrow().is_none());
    assert!(w2.engine.ports.gate_services.is_some());
    // Pure pack (no modules) => both lifecycle flags false, matching flags(None).
    let pure_flags = GateModuleFlags::from_pack_modules(None);
    assert_eq!(w2.engine.act_front_gate_enabled, pure_flags.act_front_gate);
    assert_eq!(w2.engine.factor_gate_enabled, pure_flags.factor_check);
    assert!(!w2.engine.act_front_gate_enabled && !w2.engine.factor_gate_enabled);
}

#[test]
fn fa_roster_loader_port_invoked_and_market_feed_enabled_at_init() {
    use std::cell::RefCell;
    use std::rc::Rc;

    #[derive(Default)]
    struct Rec {
        calls: Vec<(String, serde_json::Value, Option<String>)>,
    }
    struct Loader(Rc<RefCell<Rec>>);
    impl richer_engine::traits::FaRosterLoader for Loader {
        fn load_rosters(
            &self,
            roster_dir: &str,
            ws_config: &serde_json::Value,
            experiment_id: Option<&str>,
        ) {
            self.0.borrow_mut().calls.push((
                roster_dir.to_string(),
                ws_config.clone(),
                experiment_id.map(|s| s.to_string()),
            ));
        }
    }

    let mut w = World::virtual_default();
    let rec = Rc::new(RefCell::new(Rec::default()));
    w.engine.ports.fa_roster_loader = Some(Box::new(Loader(rec.clone())));
    w.init_simple().unwrap();

    let calls = rec.borrow().calls.clone();
    assert_eq!(calls.len(), 1, "roster loader invoked once at init");
    assert_eq!(calls[0].0, "config/rosters");
    assert_eq!(calls[0].2.as_deref(), Some("exp-1"));
    assert!(
        calls[0].1.is_object(),
        "merged ws section passed (factorParams.smartBotCategory source)"
    );
    assert!(
        w.fa.borrow().market_feed_enabled,
        "market feed opt-in enabled at init (JS setMarketFeedEnabled(true))"
    );

    w.engine.start().unwrap();
    w.engine.stop();
    assert!(
        !w.fa.borrow().market_feed_enabled,
        "market feed disabled on stop (JS setMarketFeedEnabled(false))"
    );
}
