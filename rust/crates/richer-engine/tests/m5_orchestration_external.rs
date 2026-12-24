//! M5 external market watcher wiring, degraded mode (DIV-M4-001/002),
//! trailing exit & graduated info (abstract-engine-mechanisms.md §6.8).

mod m5_orchestration_support;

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
    // exactly 25% → shouldSell → trigger attempt (live execution seam pending → failure keeps managed)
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
    // not watching → rearm first, then shouldSell → trigger
    w.engine.retry_external_market_watcher();
    assert!(w.external.0.borrow().watching.contains("0xaaa"));
    assert!(w.logger.contains("外盘回撤触发卖出"));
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
