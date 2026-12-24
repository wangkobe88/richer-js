//! M5 external market watcher wiring, degraded mode (DIV-M4-001/002),
//! trailing exit & graduated info (abstract-engine-mechanisms.md §6.8).

mod m5_orchestration_support;

use std::cell::RefCell;
use std::rc::Rc;

use m5_orchestration_support::*;
use richer_engine::r#abstract::lifecycle::{EngineMode, ExternalWatchInfo};
use richer_engine::traits::ExternalPriceEvent;
use serde_json::{json, Map, Value};

fn live_external_world(with_external: bool, external_cfg: Value, collector: bool) -> World {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        with_external,
        with_collector: collector,
        ..WorldOpts::default()
    });
    w.init(
        pure_pack(
            json!([{"condition": "tokenAgeSec >= 3"}]),
            json!([default_sell_leg()]),
        ),
        json!({"tradeAmount": 0.1, "fourmemeWs": {"externalMarket": external_cfg}}),
    )
    .unwrap();
    w
}

fn seed_live_holding(w: &mut World, addr: &str, symbol: &str, qty: f64, buy_price: f64) {
    w.seed_holding(addr, symbol, qty, buy_price);
    if let Some(t) = w.engine.token_pool.get_token_mut(addr, Some("bsc")) {
        t.platform = "fourmeme".into();
    }
    w.fa.snapshot(
        addr,
        richer_engine::r#abstract::lifecycle::FaTokenSnapshot {
            last_tick_at: Some(w.clock.now()),
            last_substantial_tick_at: Some(w.clock.now()),
            graduated: false,
            last_funds_bnb: 0.0,
            current_price_bnb: 0.001,
            platform: Some("fourmeme".into()),
            symbol: Some(symbol.into()),
            total_supply: 1e9,
            creator_address: Some("0xcreator".into()),
            quote_token: None,
            tick_count: 1,
        },
    );
    w.fa.factors(
        addr,
        &[
            ("profitPercent", FactorValueLike::Num(30.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
        ],
    );
}

fn evt_price(addr: &str, price: &str) -> ExternalPriceEvent {
    ExternalPriceEvent {
        token_address: addr.into(),
        price_bnb: price.into(),
        pair: Some("0xpair".into()),
        quote_token: Some("0xquote".into()),
        platform: Some("fourmeme".into()),
        event_ts_ms: None,
        kind: Some("swap".into()),
        tx_hash: Some("0xtx".into()),
        block_number: Some(10),
        log_index: Some(1),
    }
}

#[test]
fn external_config_invalid_drawdown_throws_exact_message() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        with_external: true,
        ..WorldOpts::default()
    });
    let err = w
        .init(
            pure_pack(
                json!([{"condition": "tokenAgeSec >= 3"}]),
                json!([default_sell_leg()]),
            ),
            json!({"fourmemeWs": {"externalMarket": {"enabled": true, "drawdownSellPct": 150}}}),
        )
        .unwrap_err();
    assert_eq!(err, "externalMarket.drawdownSellPct 非法: 150");

    for bad in [json!(0), json!(-5), json!("abc")] {
        let mut w = World::new(WorldOpts {
            mode: EngineMode::Live,
            with_external: true,
            ..WorldOpts::default()
        });
        let err = w
            .init(
                pure_pack(
                    json!([{"condition": "tokenAgeSec >= 3"}]),
                    json!([default_sell_leg()]),
                ),
                json!({"fourmemeWs": {"externalMarket": {"enabled": true, "drawdownSellPct": bad}}}),
            )
            .unwrap_err();
        assert!(err.starts_with("externalMarket.drawdownSellPct 非法: "), "{err}");
    }
}

#[test]
fn external_disabled_does_not_init_watcher_or_retry_interval() {
    let mut w = live_external_world(true, json!({"enabled": false}), false);
    assert!(!w.engine.external_market_enabled);
    assert!(!w.engine.external_market_degraded);
    assert_eq!(w.external.0.borrow().start_calls, 0);
    w.engine.start().unwrap();
    assert!(!w.engine.intervals.contains_key("externalMarketRetry"));
    assert!(w.alerts.borrow().is_empty());
}

#[test]
fn external_watcher_start_failure_degrades_and_retry_rebuilds() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        with_external: true,
        ..WorldOpts::default()
    });
    w.external.0.borrow_mut().fail_start = true;
    w.init(
        pure_pack(
            json!([{"condition": "tokenAgeSec >= 3"}]),
            json!([default_sell_leg()]),
        ),
        json!({"fourmemeWs": {"externalMarket": {"enabled": true, "drawdownSellPct": 25, "retryIntervalMs": 2000}}}),
    )
    .unwrap();
    assert!(w.engine.external_market_degraded);
    assert!(!w.engine.external_market_enabled);
    assert_eq!(w.engine.external_market_retry_ms, 2000.0);
    assert!(w.logger.contains("外盘 watcher 初始化失败"));
    assert_eq!(w.alerts.borrow().len(), 1);
    assert_eq!(w.alerts.borrow()[0].0, "⚠️ 外盘行情 watcher 初始化失败");
    // start main loop still registers retry interval in degraded state (DIV-M4-001)
    w.engine.start().unwrap();
    assert!(w.engine.intervals.contains_key("externalMarketRetry"));
    // arm while degraded: managed suppression kept, returns false, no watch call
    assert!(!w.engine.arm_external_market_watch("0xaaa", Some("0xQ"), Some("0xP"), Some("fourmeme")));
    assert!(w.engine.external_managed_tokens.contains("0xaaa"));
    assert!(w.external.0.borrow().watch_calls.is_empty());
    // retry failure keeps degraded, increments counters, no duplicate alert
    w.engine.retry_external_market_watcher();
    assert!(w.engine.external_market_degraded);
    assert_eq!(w.engine.external_retry_attempts, 2);
    assert_eq!(w.engine.external_retry_failures, 2);
    assert_eq!(w.alerts.borrow().len(), 1);
    // rebuild succeeds → enabled, re-arms managed tokens
    w.external.0.borrow_mut().fail_start = false;
    w.engine.retry_external_market_watcher();
    assert!(!w.engine.external_market_degraded);
    assert!(w.engine.external_market_enabled);
    assert_eq!(w.external.0.borrow().start_calls, 3);
    assert!(w.external.0.borrow().watching.contains("0xaaa"));
    assert_eq!(w.external.0.borrow().watch_calls[0].0, "0xaaa");
    assert!(w.logger.contains("外盘 watcher 重建成功"));
}

#[test]
fn stop_clears_external_degraded_retry_state_and_keeps_watch_pending() {
    let mut w = live_external_world(false, json!({"enabled": true}), false);
    assert!(w.engine.external_market_degraded);
    assert!(w.engine.external_degraded_alerted);
    w.engine.start().unwrap();
    w.engine.retry_external_market_watcher();
    w.engine.retry_external_market_watcher();
    assert!(w.engine.external_market_degraded);
    assert_eq!(w.engine.external_retry_attempts, 3);
    assert_eq!(w.engine.external_retry_failures, 3);
    assert!(w.engine.external_last_error.is_some());
    w.engine.external_managed_tokens.insert("0xaaa".into());
    w.engine.external_watch_pending.insert("0xaaa".into());
    w.engine.external_watch_info.insert(
        "0xaaa".into(),
        ExternalWatchInfo {
            platform: Some("fourmeme".into()),
            quote_token: None,
            dex_pool: None,
        },
    );
    w.engine.external_trailing_states.insert("0xaaa".into(), Map::new());
    w.engine.external_alerted.insert("0xaaa".into(), "WATCH_FAILED".into());
    w.engine.stop();
    // DIV-M4-001: stop clears managed/trailing/watchInfo/alerted AND degraded/retry state.
    assert!(!w.engine.external_market_enabled);
    assert!(!w.engine.external_market_degraded);
    assert_eq!(w.engine.external_retry_attempts, 0);
    assert_eq!(w.engine.external_retry_failures, 0);
    assert!(w.engine.external_last_error.is_none());
    assert!(!w.engine.external_degraded_alerted);
    assert!(w.engine.external_managed_tokens.is_empty());
    assert!(w.engine.external_trailing_states.is_empty());
    assert!(w.engine.external_watch_info.is_empty());
    assert!(w.engine.external_alerted.is_empty());
    // `_externalWatchPending` is intentionally not cleared by stop.
    assert!(w.engine.external_watch_pending.contains("0xaaa"));
}

#[test]
fn external_watcher_absent_degrades_and_arm_still_suppresses() {
    let mut w = live_external_world(false, json!({"enabled": true}), false);
    assert!(w.engine.external_market_degraded);
    assert_eq!(w.alerts.borrow().len(), 1);
    assert!(!w.engine.arm_external_market_watch("0xaaa", Some("0xQ"), None, None));
    assert!(w.engine.external_managed_tokens.contains("0xaaa"));
    assert!(w.engine.external_watch_info.contains_key("0xaaa"));
    w.engine.retry_external_market_watcher();
    assert_eq!(w.engine.external_retry_attempts, 2);
    assert_eq!(w.engine.external_retry_failures, 2);
    assert!(w.engine.external_last_error.as_deref().unwrap().contains("未注入"));
}

#[test]
fn arm_disarm_watch_idempotent_and_failure_alert_dedup() {
    let mut w = live_external_world(true, json!({"enabled": true}), false);
    assert!(w.engine.external_market_enabled);
    assert!(w.engine.arm_external_market_watch("0xaaa", Some("0xQ"), Some("0xD"), Some("fourmeme")));
    assert_eq!(w.external.0.borrow().watch_calls.len(), 1);
    assert_eq!(
        w.external.0.borrow().watch_calls[0],
        (
            "0xaaa".to_string(),
            Some("0xQ".to_string()),
            Some("0xD".to_string()),
            Some("fourmeme".to_string())
        )
    );
    assert!(w.engine.external_trailing_states.contains_key("0xaaa"));
    // second arm while watching → true, no extra watch call
    assert!(w.engine.arm_external_market_watch("0xaaa", Some("0xQ"), None, None));
    assert_eq!(w.external.0.borrow().watch_calls.len(), 1);
    // failure path: first fails → log + alert once; second fails → dedup alert
    w.external.0.borrow_mut().fail_watch = true;
    assert!(!w.engine.arm_external_market_watch("0xbbb", None, None, None));
    assert!(w.engine.external_managed_tokens.contains("0xbbb"));
    assert_eq!(w.alerts.borrow().len(), 1);
    assert_eq!(w.alerts.borrow()[0].0, "⚠️ 外盘订阅失败（人工处置）");
    assert!(w.logger.contains("外盘订阅失败"));
    assert!(!w.engine.arm_external_market_watch("0xbbb", None, None, None));
    assert_eq!(w.alerts.borrow().len(), 1);
    // disarm removes all containers and calls unwatch
    w.engine.disarm_external_market_watch("0xaaa");
    assert!(!w.engine.external_managed_tokens.contains("0xaaa"));
    assert!(!w.engine.external_trailing_states.contains_key("0xaaa"));
    assert!(!w.engine.external_watch_info.contains_key("0xaaa"));
    assert!(w.external.0.borrow().unwatch_calls.contains(&"0xaaa".to_string()));
    assert!(w.logger.contains("外盘行情接管已解除"));
}

#[test]
fn external_price_trailing_exit_exact_25pct_and_no_sell_below() {
    let mut w = live_external_world(true, json!({"enabled": true, "drawdownSellPct": 25}), true);
    w.engine.start().unwrap();
    seed_live_holding(&mut w, "0xaaa", "AAA", 1.0, 1.0);
    assert!(w.engine.arm_external_market_watch("0xaaa", Some("0xQ"), None, Some("fourmeme")));
    // first price 10 → new peak
    assert!(!w.engine.on_external_market_price(&evt_price("0xaaa", "10")));
    let st = w.engine.external_trailing_states.get("0xaaa").cloned().unwrap();
    assert_eq!(st["peakPriceBnb"], "10");
    assert_eq!(st["lastPriceBnb"], "10");
    // 7.5001 → 24.999% drawdown < 25 → no sell, state updated
    assert!(!w.engine.on_external_market_price(&evt_price("0xaaa", "7.5001")));
    let st = w.engine.external_trailing_states.get("0xaaa").cloned().unwrap();
    assert_eq!(st["lastPriceBnb"], "7.5001");
    assert!(w.logger.messages().iter().all(|m| !m.contains("外盘回撤触发卖出")));
    // exactly 25% → shouldSell → trigger attempt; sell failure keeps managed takeover
    w.live_push_sell_failure("fourmeme", "sell reverted");
    assert!(!w.engine.on_external_market_price(&evt_price("0xaaa", "7.5")));
    assert!(w.logger.contains("📉 外盘回撤触发卖出"));
    assert!(w.logger.contains("外盘回撤卖单未成功（保留接管态，按冷却重试）"));
    assert!(w.engine.external_managed_tokens.contains("0xaaa"));
    // unmanaged token price ignored
    assert!(!w.engine.on_external_market_price(&evt_price("0xother", "1")));
    // holding gone → disarm on price
    w.engine.portfolio_manager.portfolios.get_mut(&w.engine.portfolio_id).unwrap().positions.clear();
    assert!(!w.engine.on_external_market_price(&evt_price("0xaaa", "8")));
    assert!(!w.engine.external_managed_tokens.contains("0xaaa"));
    assert!(w.external.0.borrow().unwatch_calls.contains(&"0xaaa".to_string()));
}

#[test]
fn external_trailing_exit_success_sells_and_disarms() {
    let mut w = live_external_world(true, json!({"enabled": true, "drawdownSellPct": 25}), true);
    w.engine.start().unwrap();
    seed_live_holding(&mut w, "0xaaa", "AAA", 1.0, 1.0);
    assert!(w.engine.arm_external_market_watch("0xaaa", Some("0xQ"), None, Some("fourmeme")));
    assert!(!w.engine.on_external_market_price(&evt_price("0xaaa", "10")));
    // default fake sell succeeds: trailing exit closes position and disarms takeover
    assert!(w.engine.on_external_market_price(&evt_price("0xaaa", "7.5")));
    assert!(w.logger.contains("📉 外盘回撤触发卖出"));
    assert!(w.logger.contains("✅ live 卖出成交"));
    assert!(w.logger.contains("✅ 外盘回撤卖出成交/清仓"));
    assert!(!w.engine.external_managed_tokens.contains("0xaaa"));
    assert!(!w.engine.external_trailing_states.contains_key("0xaaa"));
    assert!(w.external.0.borrow().unwatch_calls.contains(&"0xaaa".to_string()));
    // full close accounting: sold row written, position removed, token marked sold
    assert_eq!(w.trades.0.borrow().inserted.len(), 1);
    let row = &w.trades.0.borrow().inserted[0];
    assert_eq!(row["trade_direction"], "sell");
    assert_eq!(row["success"], true);
    assert!(w.engine.get_holding("0xaaa").is_none());
    assert_eq!(
        w.tokens
            .0
            .borrow()
            .status_writes
            .iter()
            .filter(|(t, s)| t == "0xaaa" && s == "sold")
            .count(),
        1
    );
}

#[test]
fn retry_external_market_watcher_triggers_trailing_sell_and_rearms() {
    let mut w = live_external_world(true, json!({"enabled": true, "drawdownSellPct": 25}), true);
    w.engine.start().unwrap();
    seed_live_holding(&mut w, "0xaaa", "AAA", 1.0, 1.0);
    w.engine.external_managed_tokens.insert("0xaaa".into());
    w.engine.external_watch_info.insert(
        "0xaaa".into(),
        ExternalWatchInfo {
            quote_token: Some("0xQ".into()),
            dex_pool: None,
            platform: Some("fourmeme".into()),
        },
    );
    let mut st = Map::new();
    st.insert("peakPriceBnb".into(), Value::String("10".into()));
    st.insert("lastPriceBnb".into(), Value::String("7".into()));
    st.insert("drawdownPct".into(), json!(30));
    w.engine.external_trailing_states.insert("0xaaa".into(), st);
    // not watching → rearm first, then shouldSell → trigger (failure keeps managed)
    w.live_push_sell_failure("fourmeme", "sell reverted");
    w.engine.retry_external_market_watcher();
    assert!(w.external.0.borrow().watching.contains("0xaaa"));
    assert!(w.logger.contains("外盘回撤触发卖出"));
    assert!(w.engine.external_managed_tokens.contains("0xaaa"));
    // managed token without holding gets disarmed
    w.engine.external_managed_tokens.insert("0xbbb".into());
    w.engine.retry_external_market_watcher();
    assert!(!w.engine.external_managed_tokens.contains("0xbbb"));
}

#[test]
fn live_graduated_info_shapes_and_db_backfill() {
    let mut w = live_external_world(true, json!({"enabled": true}), false);
    let base_snap = |graduated: bool, quote: Option<&str>| {
        richer_engine::r#abstract::lifecycle::FaTokenSnapshot {
            last_tick_at: None,
            last_substantial_tick_at: None,
            graduated,
            last_funds_bnb: 0.0,
            current_price_bnb: 0.0,
            platform: Some("fourmeme".into()),
            symbol: Some("AAA".into()),
            total_supply: 1e9,
            creator_address: None,
            quote_token: quote.map(|s| s.to_string()),
            tick_count: 0,
        }
    };
    // FA graduated + quoteToken → short-circuit (dexPool null)
    w.fa.snapshot("0x1", base_snap(true, Some("0xQuoteA")));
    let gi = w.engine.live_graduated_info("0x1");
    assert!(gi.graduated);
    assert_eq!(gi.quote_token.as_deref(), Some("0xquotea"));
    assert_eq!(gi.dex_pool, None);
    // FA graduated + quote null + DB rows → quote/dex from DB, graduated stays true
    w.fa.snapshot("0x2", base_snap(true, None));
    w.wss_events.borrow_mut().insert(
        "0x2".into(),
        vec![json!({
            "kind": "graduation",
            "payload": {"quoteToken": "0xQuoteB", "dexPool": "0xPoolB"}
        })],
    );
    let gi = w.engine.live_graduated_info("0x2");
    assert!(gi.graduated);
    assert_eq!(gi.quote_token.as_deref(), Some("0xquoteb"));
    assert_eq!(gi.dex_pool.as_deref(), Some("0xpoolb"));
    // FA graduated + no DB rows → still graduated true
    w.fa.snapshot("0x3", base_snap(true, None));
    let gi = w.engine.live_graduated_info("0x3");
    assert!(gi.graduated);
    assert_eq!(gi.quote_token, None);
    // FA not graduated + DB graduation row → graduated true from DB
    w.fa.snapshot("0x4", base_snap(false, None));
    w.wss_events.borrow_mut().insert(
        "0x4".into(),
        vec![json!({
            "kind": "graduation",
            "payload": {"quote": "0xQuoteC", "dexPool": "0xPoolC"}
        })],
    );
    let gi = w.engine.live_graduated_info("0x4");
    assert!(gi.graduated);
    assert_eq!(gi.quote_token.as_deref(), Some("0xquotec"));
    assert_eq!(gi.dex_pool.as_deref(), Some("0xpoolc"));
    // FA graduated true + DB error → graduated true, nulls
    w.engine.ports.wss_event_repo = None;
    w.fa.snapshot("0x5", base_snap(true, None));
    let gi = w.engine.live_graduated_info("0x5");
    assert!(gi.graduated);
    assert_eq!(gi.quote_token, None);
    // FA not graduated + DB error → graduated false
    w.fa.snapshot("0x6", base_snap(false, None));
    let gi = w.engine.live_graduated_info("0x6");
    assert!(!gi.graduated);
    assert_eq!(gi.quote_token, None);
}

#[test]
fn register_graduated_holdings_arms_even_in_degraded_or_absent_watcher() {
    // watcher absent + external enabled → degraded; still marks managed (DIV-M4-001)
    let mut w = live_external_world(false, json!({"enabled": true}), false);
    seed_live_holding(&mut w, "0xaaa", "AAA", 1.0, 1.0);
    let mut snap = w.fa.borrow().snapshots.get("0xaaa").cloned().unwrap();
    snap.graduated = true;
    snap.quote_token = Some("0xQ".into());
    w.fa.snapshot("0xaaa", snap);
    w.engine.register_graduated_holdings_for_external_market();
    assert!(w.engine.external_managed_tokens.contains("0xaaa"));
    assert_eq!(
        w.engine
            .external_watch_info
            .get("0xaaa")
            .and_then(|i| i.quote_token.clone()),
        Some("0xq".to_string())
    );

    // watcher present: DB dexPool passed to watcher.watch
    let mut w2 = live_external_world(true, json!({"enabled": true}), false);
    seed_live_holding(&mut w2, "0xbbb", "BBB", 1.0, 1.0);
    let mut snap = w2.fa.borrow().snapshots.get("0xbbb").cloned().unwrap();
    snap.graduated = true;
    snap.quote_token = None;
    w2.fa.snapshot("0xbbb", snap);
    w2.wss_events.borrow_mut().insert(
        "0xbbb".into(),
        vec![json!({"kind": "graduation", "payload": {"quoteToken": "0xQ2", "dexPool": "0xPool2"}})],
    );
    w2.engine.register_graduated_holdings_for_external_market();
    assert_eq!(w2.external.0.borrow().watch_calls.len(), 1);
    assert_eq!(
        w2.external.0.borrow().watch_calls[0],
        (
            "0xbbb".to_string(),
            Some("0xq2".to_string()),
            Some("0xpool2".to_string()),
            Some("fourmeme".to_string())
        )
    );
}

// ───────────────────────────── B2/B3/B4 regression tests ─────────────────────────────

use richer_engine::traits::{ExternalMarketFactory, ExternalMarketWatcher, WatchInfo};
use std::collections::VecDeque;

struct TestExternalFactory {
    calls: Rc<RefCell<Vec<(String, Value)>>>,
    script: VecDeque<Result<Box<dyn ExternalMarketWatcher>, String>>,
}

impl TestExternalFactory {
    fn new(script: Vec<Result<Box<dyn ExternalMarketWatcher>, String>>) -> Self {
        Self {
            calls: Rc::new(RefCell::new(Vec::new())),
            script: script.into(),
        }
    }
    fn calls(&self) -> Rc<RefCell<Vec<(String, Value)>>> {
        self.calls.clone()
    }
}

impl ExternalMarketFactory for TestExternalFactory {
    fn create(
        &mut self,
        experiment_id: &str,
        external_market_cfg: &Value,
    ) -> Result<Box<dyn ExternalMarketWatcher>, String> {
        self.calls
            .borrow_mut()
            .push((experiment_id.to_string(), external_market_cfg.clone()));
        match self.script.pop_front() {
            Some(r) => r,
            None => Err("factory script exhausted".to_string()),
        }
    }
}

fn world_with_factory(
    factory: TestExternalFactory,
    external_cfg: Value,
) -> (World, Rc<RefCell<Vec<(String, Value)>>>) {
    let calls = factory.calls();
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        with_external: false,
        ..WorldOpts::default()
    });
    w.engine.ports.external_market_factory = Some(Box::new(factory));
    w.init(
        pure_pack(
            json!([{"condition": "tokenAgeSec >= 3"}]),
            json!([default_sell_leg()]),
        ),
        json!({"tradeAmount": 0.1, "fourmemeWs": {"externalMarket": external_cfg}}),
    )
    .unwrap();
    (w, calls)
}

#[test]
fn graduation_degraded_marks_managed_suppresses_inner_sell_legs_and_platform_fallback() {
    // live external enabled, watcher absent → degraded (watcher None)
    let mut w = live_external_world(false, json!({"enabled": true}), false);
    assert!(w.engine.external_market_degraded);
    seed_live_holding(&mut w, "0xaaa", "AAA", 1.0, 1.0);
    // empty token platform + four.meme info.quote present → armPlatform fallback 'fourmeme'
    w.engine.token_pool.get_token_mut("0xaaa", Some("bsc")).unwrap().platform = String::new();
    let info = GraduationInfo::from_collector_value(&json!({
        "token": "0xaaa",
        "offers": 1e9,
        "quote": "0x0000000000000000000000000000000000000000",
        "fundsBnb": 5,
        "blockNumber": 10,
        "blockTimeMs": 1_700_000_000_000_i64,
        "txHash": "0xgrad"
    }));
    w.engine.handle_graduation(&info);
    // E5: degraded hooks still register managed takeover (not gated on watcher presence)
    assert!(w.engine.external_managed_tokens.contains("0xaaa"));
    assert!(w.engine.external_watch_pending.contains("0xaaa"));
    let wi = w.engine.external_watch_info.get("0xaaa").unwrap();
    assert_eq!(wi.platform.as_deref(), Some("fourmeme"));
    assert_eq!(
        wi.quote_token.as_deref(),
        Some("0x0000000000000000000000000000000000000000")
    );
    assert_eq!(wi.dex_pool, None);
    // old inner sell legs are suppressed while degraded: evaluate_sell_path returns blocked
    w.fa.factors(
        "0xaaa",
        &[
            ("profitPercent", FactorValueLike::Num(30.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
        ],
    );
    let factors = jsv(json!({"profitPercent": 30.0, "currentPrice": 2.6}));
    let out = w.engine.evaluate_sell_path("0xaaa", &factors, None);
    assert!(!out.success);
    assert_eq!(
        out.reason.as_deref(),
        Some("外盘回撤策略接管中（原自动卖腿抑制）")
    );
    assert!(w.signals.0.borrow().rows.is_empty());

    // flap graduation degraded: dexPool/quoteToken null preserved, platform from token
    let mut w2 = live_external_world(false, json!({"enabled": true}), false);
    seed_live_holding(&mut w2, "0xbbb", "BBB", 1.0, 1.0);
    w2.engine.token_pool.get_token_mut("0xbbb", Some("bsc")).unwrap().platform = "flap".into();
    let g = GraduationInfo::from_collector_value(&json!({
        "token": "0xbbb",
        "dexPool": "0xpool",
        "tokenAmount": 5e9,
        "fundsBnb": 3,
        "fundsQuote": null,
        "quoteToken": null,
        "blockNumber": 11,
        "blockTimeMs": 1_700_000_001_000_i64,
        "txHash": "0xg2"
    }));
    w2.engine.handle_graduation(&g);
    let wi2 = w2.engine.external_watch_info.get("0xbbb").unwrap();
    assert_eq!(wi2.platform.as_deref(), Some("flap"));
    assert_eq!(wi2.quote_token, None);
    assert_eq!(wi2.dex_pool.as_deref(), Some("0xpool"));
    assert!(w2.engine.external_managed_tokens.contains("0xbbb"));
    assert!(w2.engine.external_watch_pending.contains("0xbbb"));

    // token platform empty + flap info (no quote key) → armPlatform null
    let mut w3 = live_external_world(true, json!({"enabled": true}), false);
    seed_live_holding(&mut w3, "0xccc", "CCC", 1.0, 1.0);
    w3.engine.token_pool.get_token_mut("0xccc", Some("bsc")).unwrap().platform = String::new();
    let g3 = GraduationInfo::from_collector_value(&json!({
        "token": "0xccc",
        "dexPool": "0xpoolc",
        "tokenAmount": 1e9,
        "fundsBnb": 2,
        "fundsQuote": null,
        "quoteToken": null,
        "blockNumber": 12,
        "blockTimeMs": 1_700_000_002_000_i64,
        "txHash": "0xg3"
    }));
    w3.engine.handle_graduation(&g3);
    let call = w3.external.0.borrow().watch_calls.last().cloned().unwrap();
    assert_eq!(call.0, "0xccc");
    assert_eq!(call.1, None);
    assert_eq!(call.2.as_deref(), Some("0xpoolc"));
    assert_eq!(call.3, None);
}

#[test]
fn factory_rebuilds_watcher_after_construction_failure_and_arms_managed() {
    let created = FakeExternalWatcher::new();
    let factory = TestExternalFactory::new(vec![
        Err("ctor boom".into()),
        Err("ctor boom 2".into()),
        Ok(Box::new(created.clone())),
    ]);
    let (mut w, calls) = world_with_factory(
        factory,
        json!({"enabled": true, "drawdownSellPct": 25, "retryIntervalMs": 2000}),
    );
    assert_eq!(calls.borrow().len(), 1);
    assert_eq!(calls.borrow()[0].0, "exp-1");
    assert_eq!(calls.borrow()[0].1["enabled"], true);
    assert_eq!(calls.borrow()[0].1["retryIntervalMs"], 2000);
    assert!(w.engine.external_market_degraded);
    assert!(!w.engine.external_market_enabled);
    assert!(w.engine.ports.external_watcher.is_none());
    assert_eq!(w.engine.external_retry_attempts, 1);
    assert_eq!(w.engine.external_retry_failures, 1);
    assert_eq!(
        w.engine.external_last_error.as_deref(),
        Some("ctor boom")
    );
    assert!(w.logger.contains("外盘 watcher 初始化失败"));
    assert_eq!(w.alerts.borrow().len(), 1);
    // degraded graduation: registers managed/pending while watcher still unavailable
    w.engine.start().unwrap();
    assert!(w.engine.intervals.contains_key("externalMarketRetry"));
    seed_live_holding(&mut w, "0xaaa", "AAA", 1.0, 1.0);
    let info = GraduationInfo::from_collector_value(&fm_grad_json("0xaaa"));
    w.engine.handle_graduation(&info);
    assert!(w.engine.external_managed_tokens.contains("0xaaa"));
    assert!(w.engine.external_watch_pending.contains("0xaaa"));

    // retry #1: factory still fails → stays degraded, counters increment, no dup alert
    w.engine.retry_external_market_watcher();
    assert_eq!(calls.borrow().len(), 2);
    assert!(w.engine.external_market_degraded);
    assert!(w.engine.ports.external_watcher.is_none());
    assert_eq!(w.engine.external_retry_attempts, 2);
    assert_eq!(w.engine.external_retry_failures, 2);
    assert_eq!(
        w.engine.external_last_error.as_deref(),
        Some("ctor boom 2")
    );
    assert!(w.logger.contains("外盘 watcher 重建失败: ctor boom 2"));
    assert!(w.engine.external_managed_tokens.contains("0xaaa"));
    assert!(w.engine.external_watch_pending.contains("0xaaa"));
    assert_eq!(w.alerts.borrow().len(), 2); // init failure + graduation alert only

    // retry #2: factory succeeds → watcher start succeeds, degraded cleared, managed armed
    w.engine.retry_external_market_watcher();
    assert_eq!(calls.borrow().len(), 3);
    assert!(!w.engine.external_market_degraded);
    assert!(w.engine.external_market_enabled);
    assert!(w.engine.ports.external_watcher.is_some());
    assert_eq!(w.engine.external_retry_attempts, 0);
    assert_eq!(w.engine.external_retry_failures, 0);
    assert_eq!(w.engine.external_last_error, None);
    assert_eq!(w.alerts.borrow().len(), 2); // no new alert on successful rebuild/arm
    assert!(w.logger.contains("外盘 watcher 重建成功（解除降级态）"));
    assert_eq!(created.0.borrow().start_calls, 1);
    assert!(created.0.borrow().watching.contains("0xaaa"));
    assert_eq!(created.0.borrow().watch_calls.len(), 1);
    assert_eq!(created.0.borrow().watch_calls[0].0, "0xaaa");
    assert!(created.0.borrow().watch_calls[0].2.is_none());
    assert_eq!(created.0.borrow().watch_calls[0].3.as_deref(), Some("fourmeme"));
    assert!(!w.engine.external_watch_pending.contains("0xaaa"));
    assert!(w.engine.external_managed_tokens.contains("0xaaa"));
}

fn fm_grad_json(token: &str) -> Value {
    json!({
        "token": token,
        "offers": 1e9,
        "quote": "0x0000000000000000000000000000000000000000",
        "fundsBnb": 5,
        "blockNumber": 10,
        "blockTimeMs": 1_700_000_000_000_i64,
        "txHash": "0xgrad"
    })
}

#[test]
fn factory_constructs_watcher_directly_at_init() {
    let created = FakeExternalWatcher::new();
    let factory = TestExternalFactory::new(vec![Ok(Box::new(created.clone()))]);
    let (w, calls) = world_with_factory(factory, json!({"enabled": true}));
    assert_eq!(calls.borrow().len(), 1);
    assert!(!w.engine.external_market_degraded);
    assert!(w.engine.external_market_enabled);
    assert!(w.engine.ports.external_watcher.is_some());
    assert_eq!(created.0.borrow().start_calls, 1);
    assert!(w.logger.contains("🌐 外盘订阅=on"));
}

#[test]
fn arm_failure_alert_is_per_token_with_error_code_and_exact_template() {
    let mut w = live_external_world(true, json!({"enabled": true}), false);
    seed_live_holding(&mut w, "0xaaa", "AAA", 1.0, 1.0);
    seed_live_holding(&mut w, "0xbbb", "BBB", 1.0, 1.0);
    {
        let mut st = w.external.0.borrow_mut();
        st.fail_watch = true;
        st.watch_error_code = Some("V3_UNSUPPORTED".into());
    }
    assert!(!w.engine.arm_external_market_watch("0xaaa", Some("0xQ"), None, Some("flap")));
    assert_eq!(w.alerts.borrow().len(), 1);
    assert_eq!(w.alerts.borrow()[0].0, "⚠️ 外盘订阅失败（人工处置）");
    assert_eq!(
        w.alerts.borrow()[0].1,
        "AAA 已毕业出外盘，但外盘行情订阅失败: watch boom。已停止该票原内盘卖腿（不再按陈旧内盘价盲卖），请人工核查/处置: 0xaaa"
    );
    assert_eq!(
        w.engine.external_alerted.get("0xaaa").map(String::as_str),
        Some("V3_UNSUPPORTED")
    );
    assert!(w.logger.contains("外盘订阅失败 | AAA 0xaaa: watch boom"));
    // same token + same code → deduped
    assert!(!w.engine.arm_external_market_watch("0xaaa", Some("0xQ"), None, Some("flap")));
    assert_eq!(w.alerts.borrow().len(), 1);
    // same token + different code → new alert (per (token,kind))
    w.external.0.borrow_mut().watch_error_code = Some("POOL_NOT_FOUND".into());
    assert!(!w.engine.arm_external_market_watch("0xaaa", Some("0xQ"), None, Some("flap")));
    assert_eq!(w.alerts.borrow().len(), 2);
    assert_eq!(
        w.engine.external_alerted.get("0xaaa").map(String::as_str),
        Some("POOL_NOT_FOUND")
    );
    // second token with same code → not swallowed by first token's dedupe
    w.external.0.borrow_mut().watch_error_code = Some("V3_UNSUPPORTED".into());
    assert!(!w.engine.arm_external_market_watch("0xbbb", None, None, None));
    assert_eq!(w.alerts.borrow().len(), 3);
    assert!(w.alerts.borrow()[2].1.starts_with("BBB 已毕业出外盘，但外盘行情订阅失败: watch boom。"));
    assert_eq!(
        w.engine.external_alerted.get("0xbbb").map(String::as_str),
        Some("V3_UNSUPPORTED")
    );
    // disarm removes per-token alert state → same failure alerts again
    w.engine.disarm_external_market_watch("0xaaa");
    assert!(!w.engine.external_alerted.contains_key("0xaaa"));
    assert!(!w.engine.arm_external_market_watch("0xaaa", Some("0xQ"), None, Some("flap")));
    assert_eq!(w.alerts.borrow().len(), 4);

    // missing err.code → kind fallback 'WATCH_FAILED' and dedupe on that
    w.external.0.borrow_mut().watch_error_code = None;
    assert!(!w.engine.arm_external_market_watch("0xddd", None, None, None));
    assert_eq!(
        w.engine.external_alerted.get("0xddd").map(String::as_str),
        Some("WATCH_FAILED")
    );
    let n = w.alerts.borrow().len();
    assert!(!w.engine.arm_external_market_watch("0xddd", None, None, None));
    assert_eq!(w.alerts.borrow().len(), n);
    // symbol-less token: alert prefix is full token, log short is slice(0,10)
    let long = "0x1234567890abcdef";
    assert!(!w.engine.arm_external_market_watch(long, None, None, None));
    let last = w.alerts.borrow().last().cloned().unwrap();
    assert!(last.1.starts_with("0x1234567890abcdef 已毕业出外盘"));
    assert!(w.logger.contains("外盘订阅失败 | 0x12345678 0x1234567890abcdef: watch boom"));
}

#[test]
fn arm_success_sets_platform_fallback_and_clears_pending_and_alerted() {
    let mut w = live_external_world(true, json!({"enabled": true}), false);
    // watcher returns platform None → state platform falls back to arm argument
    w.external.0.borrow_mut().watch_info = Some(WatchInfo {
        pair: Some("0xpairs".into()),
        quote: Some("0xquote".into()),
        platform: None,
    });
    // seed a stale alert state to prove success clears token alert dedupe + pending
    w.engine
        .external_alerted
        .insert("0xaaa".into(), "V3_UNSUPPORTED".into());
    w.engine.external_watch_pending.insert("0xaaa".into());
    assert!(w.engine.arm_external_market_watch("0xaaa", Some("0xQ"), Some("0xD"), Some("fourmeme")));
    let st = w.engine.external_trailing_states.get("0xaaa").unwrap();
    assert_eq!(st["pair"], "0xpairs");
    assert_eq!(st["quoteToken"], "0xquote");
    assert_eq!(st["platform"], "fourmeme");
    assert!(!w.engine.external_alerted.contains_key("0xaaa"));
    assert!(!w.engine.external_watch_pending.contains("0xaaa"));
    assert!(w.logger.contains("🎓 外盘行情已接管 | 0xaaa pair=0xpairs quote=0xquote"));

    // watcher-provided platform wins over arm argument
    w.external.0.borrow_mut().watch_info = Some(WatchInfo {
        pair: Some("0xpairf".into()),
        quote: Some("0xquotef".into()),
        platform: Some("flap".into()),
    });
    assert!(w.engine.arm_external_market_watch("0xbbb", None, None, Some("fourmeme")));
    let st2 = w.engine.external_trailing_states.get("0xbbb").unwrap();
    assert_eq!(st2["platform"], "flap");
}

#[test]
fn explicit_disabled_does_not_add_managed_even_on_arm_or_graduation() {
    let mut w = live_external_world(false, json!({"enabled": false}), false);
    assert!(w.engine.external_market_disabled);
    assert!(!w.engine.external_market_degraded);
    assert!(!w.engine.arm_external_market_watch("0xaaa", Some("0xQ"), None, Some("fourmeme")));
    assert!(w.engine.external_managed_tokens.is_empty());
    assert!(w.engine.external_watch_info.is_empty());
    assert!(w.engine.external_trailing_states.is_empty());
    assert!(w.engine.external_watch_pending.is_empty());
    // graduation on live with disabled external must not arm/managed
    seed_live_holding(&mut w, "0xbbb", "BBB", 1.0, 1.0);
    let info = GraduationInfo::from_collector_value(&fm_grad_json("0xbbb"));
    w.engine.handle_graduation(&info);
    assert!(w.engine.external_managed_tokens.is_empty());
    assert_eq!(w.alerts.borrow().len(), 1); // graduation alert only
    assert_eq!(w.alerts.borrow()[0].0, "🎓 持仓代币毕业（需人工处置）");
}
