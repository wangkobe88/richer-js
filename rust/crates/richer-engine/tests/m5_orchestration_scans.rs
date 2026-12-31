//! M5 scans & guards: WSS down guard, monitoring eviction, market regime
//! failure, new-token records (abstract-engine-mechanisms.md §8.5).

mod m5_orchestration_support;

use m5_orchestration_support::*;
use serde_json::{json, Value};

fn started_world(opts: WorldOpts, config: Value) -> World {
    let mut w = World::new(opts);
    w.init(
        pure_pack(
            json!([{"condition": "tokenAgeSec >= 3"}]),
            json!([default_sell_leg()]),
        ),
        config,
    )
    .unwrap();
    w.engine.start().unwrap();
    w
}

#[test]
fn wss_down_guard_self_heal_wss_down_and_recovery() {
    let mut w = started_world(
        WorldOpts {
            with_collector: true,
            ..WorldOpts::default()
        },
        json!({"tradeAmount": 0.1}),
    );
    let now = w.clock.now();
    // no last message and no startTime → no anchor → no flag, no reconnect
    w.collector_last_msg.set(None);
    w.collector_start_time.set(None);
    w.engine.check_wss_down_guard();
    assert!(!w.engine.wss_down_flagged);
    assert_eq!(w.collector_reconnect.get(), 0);
    // never-received collector: JS `last || c.stats?.startTime` anchors at startTime
    w.collector_last_msg.set(None);
    w.collector_start_time.set(Some(now - 300_000.0));
    w.engine.check_wss_down_guard();
    assert_eq!(w.collector_reconnect.get(), 1);
    assert!(!w.engine.wss_down_flagged);
    // still no messages at 900s from startTime → flag + wss_down status update
    w.collector_start_time.set(Some(now - 900_000.0));
    w.engine.check_wss_down_guard();
    assert_eq!(w.collector_reconnect.get(), 2);
    assert!(w.engine.wss_down_flagged);
    assert!(w.logger.contains("WSS 断流（无消息心跳）超过阈值"));
    let last = w.exps.0.borrow().status_updates.last().cloned().unwrap();
    assert_eq!(last.1["status"], "wss_down");
    // repeated check while flagged does not double-update
    let count = w.exps.0.borrow().status_updates.len();
    w.engine.check_wss_down_guard();
    assert_eq!(w.exps.0.borrow().status_updates.len(), count);
    // only startTime fresh does NOT clear flag: JS `else if (flagged && anyLast)`
    // requires at least one collector that has actually received a message.
    w.collector_start_time.set(Some(now - 1000.0));
    w.collector_last_msg.set(None);
    w.engine.check_wss_down_guard();
    assert!(w.engine.wss_down_flagged);
    assert_eq!(w.exps.0.borrow().status_updates.len(), count);
    // recovered: truthy fresh last message → flag cleared + running status
    w.collector_last_msg.set(Some(now - 1000.0));
    w.engine.check_wss_down_guard();
    assert!(!w.engine.wss_down_flagged);
    assert!(w.logger.contains("WSS 已恢复收数，实验状态回写 running"));
    let last = w.exps.0.borrow().status_updates.last().cloned().unwrap();
    assert_eq!(last.1["status"], "running");
    // stale last message → reconnect + down again
    let rec_before = w.collector_reconnect.get();
    w.collector_last_msg.set(Some(now - 900_000.0));
    w.engine.check_wss_down_guard();
    assert!(w.engine.wss_down_flagged);
    assert_eq!(w.collector_reconnect.get(), rec_before + 1);
    // non-running status → early return
    w.engine.status = richer_engine::r#abstract::lifecycle::EngineStatus::Stopped;
    let rec = w.collector_reconnect.get();
    w.engine.check_wss_down_guard();
    assert_eq!(w.collector_reconnect.get(), rec);
}

#[test]
fn wss_down_guard_truthy_zero_and_nan_fall_back_to_start_time() {
    let mut w = started_world(
        WorldOpts {
            with_collector: true,
            ..WorldOpts::default()
        },
        json!({"tradeAmount": 0.1}),
    );
    let now = w.clock.now();
    // last=Some(0) is falsy in JS (`last || startTime`): must not be treated as epoch anchor
    w.collector_last_msg.set(Some(0.0));
    w.collector_start_time.set(Some(now - 1000.0));
    w.engine.check_wss_down_guard();
    assert_eq!(w.collector_reconnect.get(), 0);
    assert!(!w.engine.wss_down_flagged);
    // last=Some(0) with no startTime → no anchor at all
    w.collector_last_msg.set(Some(0.0));
    w.collector_start_time.set(None);
    w.engine.check_wss_down_guard();
    assert_eq!(w.collector_reconnect.get(), 0);
    assert!(!w.engine.wss_down_flagged);
    // last=NaN falsy → startTime anchors and triggers down
    w.collector_last_msg.set(Some(f64::NAN));
    w.collector_start_time.set(Some(now - 900_000.0));
    w.engine.check_wss_down_guard();
    assert_eq!(w.collector_reconnect.get(), 1);
    assert!(w.engine.wss_down_flagged);
    // last=Some(0) + stale startTime → still flags via startTime (anyLast stays false)
    let mut w2 = started_world(
        WorldOpts {
            with_collector: true,
            ..WorldOpts::default()
        },
        json!({"tradeAmount": 0.1}),
    );
    w2.collector_last_msg.set(Some(0.0));
    w2.collector_start_time.set(Some(now - 900_000.0));
    w2.engine.check_wss_down_guard();
    assert!(w2.engine.wss_down_flagged);
    let last = w2.exps.0.borrow().status_updates.last().cloned().unwrap();
    assert_eq!(last.1["status"], "wss_down");
}

#[test]
fn evict_stale_monitoring_tokens_protects_holdings_buying_selling_debounce_anchors() {
    let mut w = started_world(
        WorldOpts {
            with_collector: true,
            ..WorldOpts::default()
        },
        json!({"tradeAmount": 0.1, "fourmemeWs": {"tokenPoolEvictMinAgeMs": 60000}}),
    );
    let now = w.clock.now();
    let old_sec = (now / 1000.0) - 120.0;
    let fresh_sec = (now / 1000.0) - 10.0;
    let add = |w: &mut World, addr: &str, created: f64, status: &str| {
        w.engine.token_pool.add_token(
            &json!({
                "token": addr, "chain": "bsc", "symbol": addr,
                "platform": "fourmeme", "created_at": created, "status": status
            }),
            &*w.engine.ports.clock,
        );
    };
    add(&mut w, "0xold", old_sec, "monitoring");
    add(&mut w, "0xfresh", fresh_sec, "monitoring");
    add(&mut w, "0xheld", old_sec, "bought");
    add(&mut w, "0xbuying", old_sec, "monitoring");
    add(&mut w, "0xselling", old_sec, "monitoring");
    add(&mut w, "0xdebounced", old_sec, "monitoring");
    add(&mut w, "0xanchor", old_sec, "monitoring");
    add(&mut w, "0xsellpending", old_sec, "monitoring");
    w.engine.buying_tokens.insert("0xbuying".into());
    w.engine.selling_tokens.insert("0xselling".into());
    w.engine.restore_anchors.insert(
        "0xanchor".into(),
        richer_engine::r#abstract::lifecycle::RestoreAnchor {
            buy_price_usd: 1.0,
            buy_time: now,
            point_type: None,
        },
    );
    // seed debouncer pending entries via touch_real
    let ev = w.engine.buy_debouncer.touch_real(
        &mut *w.engine.ports.timer,
        "0xdebounced",
        Some(&json!({"tx_hash": "0x1", "log_index": 1})),
        now,
    );
    assert!(ev.is_empty());
    let leg_opts = richer_core::sell_confirm_debouncer::SellLegOpts::from_f64s(
        Some(3500.0),
        Some(5.0),
        Some(120000.0),
        None,
    );
    let ev2 = w.engine.sell_confirm_debouncer.touch_real(
        &mut *w.engine.ports.timer,
        "0xsellpending",
        Some(&json!({"tx_hash": "0x2", "log_index": 1})),
        Some(&leg_opts),
        now,
    );
    assert!(ev2.is_empty());
    let evicted = w.engine.evict_stale_monitoring_tokens();
    assert_eq!(evicted, 1);
    assert!(w.engine.get_token("0xold").is_none());
    assert!(w.engine.get_token("0xfresh").is_some());
    assert!(w.engine.get_token("0xheld").is_some());
    assert!(w.engine.get_token("0xbuying").is_some());
    assert!(w.engine.get_token("0xselling").is_some());
    assert!(w.engine.get_token("0xdebounced").is_some());
    assert!(w.engine.get_token("0xanchor").is_some());
    assert!(w.engine.get_token("0xsellpending").is_some());
    assert!(w.logger.contains("监控超时票淘汰"));
}

#[test]
fn evict_disabled_when_null_or_non_positive() {
    let mut w = started_world(WorldOpts::default(), json!({"tradeAmount": 0.1}));
    let now = w.clock.now();
    w.engine.token_pool.add_token(
        &json!({"token": "0xold", "chain": "bsc", "created_at": now / 1000.0 - 9999.0, "status": "monitoring"}),
        &*w.engine.ports.clock,
    );
    assert_eq!(w.engine.evict_stale_monitoring_tokens(), 0);
    w.engine.ws.token_pool_evict_min_age_ms = Some(0.0);
    assert_eq!(w.engine.evict_stale_monitoring_tokens(), 0);
}

#[test]
fn market_regime_snapshot_repo_failure_increments_counter() {
    let mut w = started_world(WorldOpts::default(), json!({"tradeAmount": 0.1}));
    w.engine.ports.market_regime_repo = None;
    w.fa.borrow_mut().market_snapshot = Some(richer_fa::market::MarketSnapshot {
        minute_key: 28_333_333.0,
        fed_age_ms: 0.0,
        newborn1h: 0.0,
        cohort_n: 0.0,
        rocket_rate: None,
        young_mean_ret_pct: None,
        death_rate: None,
        flow_buy_bnb: 0.0,
        flow_sell_bnb: 0.0,
        flow_bs_ratio: None,
        total_bnb: 0.0,
        trade_count: 0.0,
        active_wallets: 0.0,
        active_buyers: 0.0,
        active_sellers: 0.0,
        avg_trade_bnb: None,
        bnb_per_wallet: None,
    });
    w.engine.capture_market_regime_snapshot();
    assert_eq!(w.engine.market_regime_write_fails, 1);
    assert!(w.logger.contains("快照落表失败（累计 1）"));
}

#[test]
fn scan_premise_exit_noop_when_fail_exit_inactive() {
    let mut w = started_world(WorldOpts::default(), json!({"tradeAmount": 0.1}));
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w.fa.premise(
        "0xaaa",
        richer_fa::types::EntryPremise {
            confirm_type_id: "market_maker_regular_pit".into(),
            since_ms: 0.0,
            timeout_ms: 1000.0,
            confirm_gate: false,
            confirm_condition: None,
            failed: true,
            confirmed: false,
            confirmed_at_ms: None,
            checking: false,
        },
    );
    assert!(!w.engine.premise_fail_exit_active);
    w.engine.scan_premise_exit(w.clock.now());
    assert!(w.engine.get_holding("0xaaa").is_some());
    assert!(w.logger.messages().iter().all(|m| !m.contains("前提失效")));
}

#[test]
fn handle_new_token_fourmeme_and_flap_records_and_dedupe() {
    let mut w = started_world(WorldOpts::default(), json!({"tradeAmount": 0.1}));
    let info = NewTokenInfo {
        token: "0xnew".into(),
        symbol: Some("NEW".into()),
        name: Some("New Token".into()),
        total_supply: Some(1e9),
        creator: Some("0xcreator".into()),
        request_id: Some("req-1".into()),
        block_number: Some(123),
        block_time_ms: 1_700_000_000_000.0,
        tx_hash: Some("0xtx".into()),
        ..NewTokenInfo::default()
    };
    w.engine.handle_new_token(&info, "fourmeme");
    assert_eq!(w.tokens.0.borrow().saved.len(), 1);
    let rec = w.tokens.0.borrow().saved[0].clone();
    assert_eq!(rec["experiment_id"], "exp-1");
    assert_eq!(rec["token_address"], "0xnew");
    assert_eq!(rec["token_symbol"], "NEW");
    assert_eq!(rec["blockchain"], "bsc");
    assert_eq!(rec["platform"], "fourmeme");
    assert_eq!(rec["data_source"], "wss");
    assert_eq!(rec["status"], "monitoring");
    assert_eq!(rec["creator_address"], "0xcreator");
    assert_eq!(rec["discovered_at"], "2023-11-14T22:13:20.000Z");
    assert_eq!(rec["raw_api_data"]["source"], "wss_token_create");
    assert_eq!(rec["raw_api_data"]["name"], "New Token");
    assert_eq!(rec["raw_api_data"]["symbol"], "NEW");
    assert_eq!(rec["raw_api_data"]["totalSupply"], 1e9);
    assert_eq!(rec["raw_api_data"]["requestId"], "req-1");
    assert_eq!(rec["raw_api_data"]["blockNumber"], 123);
    assert_eq!(rec["raw_api_data"]["txHash"], "0xtx");
    assert!(rec.get("narrative_material_id").is_none());
    // dedupe by token key
    w.engine.handle_new_token(&info, "fourmeme");
    assert_eq!(w.tokens.0.borrow().saved.len(), 1);

    // flap record: totalSupply 1e9 + nonce/eventTs/meta/taxToken + material id from meta URL
    let finfo = NewTokenInfo {
        token: "0xflap".into(),
        symbol: Some("FLP".into()),
        name: None,
        creator: Some("0xcreator2".into()),
        block_number: Some(456),
        block_time_ms: 1_700_000_001_000.0,
        tx_hash: Some("0xtx2".into()),
        nonce: Some(json!(7)),
        event_ts_sec: Some(1_700_000_001.0),
        meta: Some("https://ipfs.io/ipfs/QmTest".into()),
        tax_token: Some(json!({"buyTax": 0})),
        ..NewTokenInfo::default()
    };
    w.engine.handle_new_token(&finfo, "flap");
    let saved = w.tokens.0.borrow().saved.clone();
    assert_eq!(saved.len(), 2);
    let frec = &saved[1];
    assert_eq!(frec["platform"], "flap");
    assert_eq!(frec["raw_api_data"]["totalSupply"], 1e9);
    assert_eq!(frec["raw_api_data"]["nonce"], 7);
    assert_eq!(frec["raw_api_data"]["eventTs"], 1_700_000_001.0);
    assert_eq!(frec["raw_api_data"]["meta"], "https://ipfs.io/ipfs/QmTest");
    assert_eq!(frec["raw_api_data"]["taxToken"]["buyTax"], 0);
    assert_eq!(frec["narrative_material_id"], "web:ipfs.io/ipfs/QmTest");

    // gang rejected (not migrated)
    let ginfo = NewTokenInfo {
        token: "0xgang".into(),
        ..NewTokenInfo::default()
    };
    w.engine.handle_new_token(&ginfo, "gang");
    assert_eq!(w.tokens.0.borrow().saved.len(), 2);
    assert!(w.logger.contains("gang 平台不迁移"));
}

#[test]
fn handle_new_token_save_error_logged_and_not_retried() {
    let mut w = started_world(WorldOpts::default(), json!({"tradeAmount": 0.1}));
    w.engine.ports.token_repo = None;
    let info = NewTokenInfo {
        token: "0xnew".into(),
        block_time_ms: 1_700_000_000_000.0,
        ..NewTokenInfo::default()
    };
    w.engine.handle_new_token(&info, "fourmeme");
    assert!(w.logger.contains("新代币落库失败"));
    // seen dedupe prevents retry on duplicate event
    w.engine.ports.token_repo = Some(Box::new(w.tokens.clone()));
    w.engine.handle_new_token(&info, "fourmeme");
    assert!(w.tokens.0.borrow().saved.is_empty());
}

#[test]
fn scan_stalled_sell_legs_returns_early_when_disabled() {
    let mut w = started_world(WorldOpts::default(), json!({"tradeAmount": 0.1}));
    assert!(!w.engine.stalled_sell_leg_scan_enabled);
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w.fa.snapshot(
        "0xaaa",
        richer_engine::r#abstract::lifecycle::FaTokenSnapshot {
            last_tick_at: Some(w.clock.now() - 120_000.0),
            last_substantial_tick_at: Some(w.clock.now() - 120_000.0),
            graduated: false,
            last_funds_bnb: 0.0,
            current_price_bnb: 0.003,
            platform: Some("fourmeme".into()),
            symbol: Some("AAA".into()),
            total_supply: 1e9,
            creator_address: None,
            quote_token: None,
            tick_count: 5,
        },
    );
    w.fa.factors(
        "0xaaa",
        &[
            ("profitPercent", FactorValueLike::Num(30.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
            ("idleSecSinceLastSubstantialTick", FactorValueLike::Num(120.0)),
        ],
    );
    // Disabled (no stall leg in pack): direct call must not scan/sell.
    w.engine.scan_stalled_sell_legs();
    assert!(w.signals.0.borrow().insert_calls.is_empty());
    // Flipping the guard on lets the same call evaluate & emit the sell signal.
    w.engine.stalled_sell_leg_scan_enabled = true;
    w.engine.scan_stalled_sell_legs();
    assert!(!w.signals.0.borrow().insert_calls.is_empty());
}


#[test]
fn handle_new_token_injects_tax_factors_when_profile_ok() {
    let mut w = started_world(WorldOpts::default(), json!({"tradeAmount": 0.1}));
    w.tokens.0.borrow_mut().tax_by_token.insert(
        "0xnewtax".into(),
        json!({
            "token_address": "0xnewtax",
            "read_status": "ok",
            "buy_tax_bps": 300,
            "sell_tax_bps": 500,
            "is_tax_token": true,
            "protocol_fee_bps": 100,
        }),
    );
    let info = NewTokenInfo {
        token: "0xnewtax".into(),
        symbol: Some("TAX".into()),
        block_time_ms: 1_700_000_000_000.0,
        ..NewTokenInfo::default()
    };
    w.engine.handle_new_token(&info, "fourmeme");
    let injected = w.fa.borrow().token_tax_factors.clone();
    assert_eq!(injected.len(), 1);
    assert_eq!(injected[0].0, "0xnewtax");
    assert_eq!(injected[0].1["buyTaxBps"], 300.0);
    assert_eq!(injected[0].1["sellTaxBps"], 500.0);
    assert_eq!(injected[0].1["taxRoundTripBps"], 800.0);
    assert_eq!(injected[0].1["isTaxToken"], 1.0);

    // failed profile row -> no injection (fail-closed, not 0)
    w.tokens.0.borrow_mut().tax_by_token.insert(
        "0xfailtax".into(),
        json!({
            "token_address": "0xfailtax",
            "read_status": "failed",
            "buy_tax_bps": null,
            "sell_tax_bps": null,
            "is_tax_token": null,
            "protocol_fee_bps": 100,
        }),
    );
    let info2 = NewTokenInfo {
        token: "0xfailtax".into(),
        block_time_ms: 1_700_000_001_000.0,
        ..NewTokenInfo::default()
    };
    w.engine.handle_new_token(&info2, "fourmeme");
    assert_eq!(w.fa.borrow().token_tax_factors.len(), 1);
}
