//! M5 virtual execution + signal persistence pipeline
//! (abstract-engine-mechanisms.md §5.5–§5.7, §7.1–§7.2).

mod m5_orchestration_support;

use m5_orchestration_support::*;
use richer_engine::entities::TradeSignal;
use richer_engine::r#abstract::lifecycle::EngineMode;
use richer_engine::r#abstract::signals::{CardTrade, EngineSignal};
use serde_json::{json, Map, Value};

fn buy_signal(addr: &str, price: f64, cards: Option<Value>, manual: Option<f64>, now: f64) -> EngineSignal {
    let mut s = EngineSignal::new_buy(
        "TKN",
        addr,
        "bsc",
        price,
        "leg",
        Some("buy_0_1"),
        Some("leg"),
        cards,
        json!({"trendFactors": {"age": 1.0}}),
        now,
    );
    s.manual_amount_bnb = manual;
    s
}

#[test]
fn process_signal_buy_virtual_full_accounting() {
    let mut w = World::virtual_default();
    w.init_simple().unwrap();
    w.engine.start().unwrap();
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    let sig = buy_signal("0xaaa", 2.0, Some(json!(1)), None, w.clock.now());
    let out = w.engine.process_signal(&sig, None).unwrap();
    assert!(out.success);
    assert!(out.trade_id.is_some());
    assert_eq!(out.price_usd, Some(2.0));
    // PM: 0.1 BNB at price 2 → 0.05 tokens; cash = 100 - 0.1 - 0.0005
    let pf = w.engine.portfolio_manager.get_portfolio(&w.engine.portfolio_id).unwrap();
    let pos = pf.positions.get("0xaaa").unwrap();
    assert_eq!(pos.amount.to_number(), 0.05);
    assert_eq!(pos.average_price.to_number(), 2.0);
    assert!((pf.cash_balance.to_number() - 99.8995).abs() < 1e-9, "cash={}", pf.cash_balance.to_number());
    // Trade row persisted (output 0.05, input 0.1, unitPrice 2)
    let trades = w.trades.0.borrow();
    assert_eq!(trades.inserted.len(), 1);
    let tr = &trades.inserted[0];
    assert_eq!(tr["trade_direction"], "buy");
    assert_eq!(tr["input_amount"], "0.1");
    assert_eq!(tr["output_amount"], "0.05");
    assert_eq!(tr["unit_price"], "2");
    assert_eq!(tr["success"], true);
    assert_eq!(tr["is_virtual_trade"], true);
    assert!(tr["executed_at"].is_string());
    // Signal row: executed + terminal metadata
    let signals = w.signals.0.borrow();
    assert_eq!(signals.rows.len(), 1);
    let (sid, row) = signals.rows.iter().next().unwrap();
    assert_eq!(row["executed"], true);
    assert_eq!(row["action"], "buy");
    assert_eq!(row["signal_type"], "BUY");
    let meta = row["metadata"].as_object().unwrap();
    assert_eq!(meta["execution_status"], "executed");
    assert_eq!(meta["tradeResult"]["success"], true);
    assert_eq!(meta["tradeResult"]["tradeId"], out.trade_id.clone().unwrap());
    assert_eq!(meta["tradeResult"]["trade"]["tokenSymbol"], "TKN");
    assert!(meta["executed_at"].as_str().unwrap().ends_with('Z'));
    assert!(signals.status_updates.iter().any(|(id, _)| id == sid));
}

#[test]
fn process_signal_buy_insufficient_cash_fails_without_trade_row() {
    let mut w = World::virtual_default();
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({"tradeAmount": 200})).unwrap();
    w.engine.start().unwrap();
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    let sig = buy_signal("0xaaa", 2.0, Some(json!(1)), None, w.clock.now());
    let out = w
        .engine
        .execute_buy(&sig, None, &json!({"signalId": "s1"}))
        .unwrap();
    assert!(!out.success);
    assert_eq!(out.reason.as_deref(), Some("余额不足或计算金额为0"));
    assert!(w.logger.contains("余额不足: 需要 200，当前 100"));
    assert!(w.trades.0.borrow().inserted.is_empty());
}

#[test]
fn execute_buy_and_sell_full_close_updates_ledgers_and_status() {
    let mut w = World::virtual_default();
    w.init(pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    ), json!({"tradeAmount": 0.1, "positionManagement": {"perCardBNB": 0.05}}))
    .unwrap();
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    let sig = buy_signal("0xaaa", 2.0, Some(json!(2)), None, w.clock.now());
    let out = w.engine.execute_buy(&sig, None, &json!({"signalId": "s1"})).unwrap();
    assert!(out.success);
    // cards: 2 cards (perCard 0.05 × 2 = 0.1 amount) → ledger 2
    assert_eq!(w.engine.token_cards.get("0xaaa"), Some(&2));
    assert_eq!(w.engine.round_ledger.get("0xaaa").unwrap().buy_usd, 0.1);
    // mark token bought so buyTime is set for completed pair
    w.engine.token_pool.mark_as_bought(
        "0xaaa",
        Some("bsc"),
        &richer_engine::token_pool::BuyDecision {
            buy_price: Some(2.0),
            buy_time: Some(w.clock.now()),
        },
        &*w.engine.ports.clock,
    );
    // sell full at price 4.0
    let sell = EngineSignal::new_sell(
        "AAA", "0xaaa", "bsc", 4.0, "sell", Some("sell_0_0"), Some("sell"),
        Some(2.0), Some(100.0), Some(1.0), 1.0, None, Map::new(),
        json!({"trendFactors": {}}), w.clock.now(),
    );
    let sout = w.engine.execute_sell(&sell, None, &json!({"signalId": "s2"}), None).unwrap();
    assert!(sout.success);
    assert!((sout.qty_sold.unwrap() - 0.05).abs() < 1e-9);
    // position gone, cash increased by 0.05*4 - 0.5% fee = 0.2 - 0.001 = 0.199
    assert!(w.engine.get_holding("0xaaa").is_none());
    let cash = w.engine.current_balance();
    assert!((cash - (99.8995 + 0.199)).abs() < 1e-9, "cash={cash}");
    // completed pair: returnRate = (0.2-0.1)/0.1*100 = 100
    let pairs = w.engine.token_pool.get_completed_pairs("0xaaa", Some("bsc"));
    assert_eq!(pairs.len(), 1);
    assert!((pairs[0].return_rate.unwrap() - 100.0).abs() < 1e-9);
    assert!((pairs[0].pnl.unwrap() - 0.1).abs() < 1e-9);
    assert!(pairs[0].buy_time.is_some() && pairs[0].sell_time.is_some());
    // token marked sold; status writes bought? no, sold
    let tok = w.engine.get_token("0xaaa").unwrap();
    assert_eq!(tok.status, "sold");
    assert_eq!(
        w.tokens.0.borrow().status_writes.last().cloned(),
        Some(("0xaaa".to_string(), "sold".to_string()))
    );
    // FA clearBuyState + card ledger / round ledger cleared
    assert!(w.fa.borrow().cleared_buy_state.contains(&("0xaaa".into(), "default".into())));
    assert!(!w.engine.token_cards.contains_key("0xaaa"));
    assert!(!w.engine.round_ledger.contains_key("0xaaa"));
    assert!(w.logger.contains("已完成交易对（全清 1 腿归并） | AAA returnRate=100.00%"));
}

#[test]
fn execute_sell_partial_keeps_position_and_updates_card_ledger() {
    let mut w = World::virtual_default();
    w.init(pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    ), json!({"tradeAmount": 0.2, "positionManagement": {"perCardBNB": 0.05}}))
    .unwrap();
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    let sig = buy_signal("0xaaa", 2.0, Some(json!(4)), None, w.clock.now());
    w.engine.execute_buy(&sig, None, &json!({})).unwrap();
    assert_eq!(w.engine.token_cards.get("0xaaa"), Some(&4));
    w.engine.token_pool.mark_as_bought(
        "0xaaa",
        Some("bsc"),
        &richer_engine::token_pool::BuyDecision { buy_price: Some(2.0), buy_time: Some(w.clock.now()) },
        &*w.engine.ports.clock,
    );
    let card_trade = CardTrade { cards: 1, before: 4, after: 3 };
    let sell = EngineSignal::new_sell(
        "AAA", "0xaaa", "bsc", 3.0, "sell", Some("sell_0_0"), Some("sell"),
        Some(2.0), Some(50.0), Some(91.0), 0.25, Some(card_trade),
        Map::new(), json!({"trendFactors": {}}), w.clock.now(),
    );
    let out = w.engine.execute_sell(&sell, None, &json!({}), None).unwrap();
    assert!(out.success);
    // remaining 0.0375 tokens (0.05 * 0.75)
    let holding = w.engine.get_holding("0xaaa").unwrap();
    assert!((holding.amount.to_number() - 0.075).abs() < 1e-12);
    assert_eq!(w.engine.token_cards.get("0xaaa"), Some(&3));
    let ledger = w.engine.round_ledger.get("0xaaa").unwrap();
    assert_eq!(ledger.leg_count, 1);
    assert!((ledger.sell_usd_gross - 0.075).abs() < 1e-9); // 0.025 tokens * 3.0
    assert_eq!(w.engine.get_token("0xaaa").unwrap().status, "bought");
    assert!(!w.tokens.0.borrow().status_writes.iter().any(|(_, s)| s == "sold"));
    assert!(w.logger.contains("部分卖出 25% | AAA 腿所得=0.075000 余仓=0.0750 余卡=3"));
}

#[test]
fn execute_buy_manual_amount_and_point_type_quota_math() {
    let mut w = World::virtual_default();
    let pack = json!({
        "id": "pack-pt",
        "name": "pt-pack",
        "version": 1,
        "definition": {
            "buyLegs": [{"condition": "tokenAgeSec >= 3"}],
            "sellLegs": [default_sell_leg()],
            "modules": {
                "cheatCheck": "v2", "actFrontGate": "v2", "buyPointCheck": "v2",
                "factorCheck": "v1", "pointType": "v1"
            }
        }
    });
    w.init(pack, json!({
        "tradeAmount": 0.1,
        "positionManagement": {"perCardBNB": 0.05},
        "pointTypes": {"active": {"normal": true}, "cardQuota": {"market_maker_regular_pit": 0.5}}
    }))
    .unwrap();
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    // cards=4 × perCard 0.05 × quota 0.5 = 0.1; card ledger still +4
    let sig = buy_signal("0xaaa", 2.0, Some(json!(4)), None, w.clock.now());
    // ensure pointType metadata present for quota
    let mut sig = sig;
    sig.metadata.insert("pointType".into(), json!({"type": "market_maker_regular_pit"}));
    let out = w.engine.execute_buy(&sig, Some("s1"), &json!({"signalId": "s1"})).unwrap();
    assert!(out.success);
    let pos = w.engine.get_holding("0xaaa").unwrap();
    assert!((pos.amount.to_number() - 0.05).abs() < 1e-12);
    assert_eq!(w.engine.token_cards.get("0xaaa"), Some(&4));
    let tr = w.trades.0.borrow().inserted.last().cloned().unwrap();
    let meta = tr["metadata"].as_object().unwrap();
    assert_eq!(meta["pointType"], "market_maker_regular_pit");
    assert_eq!(meta["pointTypeCardQuota"]["type"], "market_maker_regular_pit");
    assert_eq!(meta["pointTypeCardQuota"]["ratio"], 0.5);
    assert_eq!(meta["pointTypeCardQuota"]["legCards"], 4);
    assert_eq!(meta["cardTrade"]["after"], 4);

    // manual amount skips cards and quota: 0.3 BNB
    let manual = buy_signal("0xbbb", 2.0, Some(json!(9)), Some(0.3), w.clock.now());
    w.seed_token("0xbbb", "BBB", "monitoring", None, None);
    let out2 = w.engine.execute_buy(&manual, None, &json!({})).unwrap();
    assert!(out2.success);
    assert!(!w.engine.token_cards.contains_key("0xbbb"));
    let tr2 = w.trades.0.borrow().inserted.last().cloned().unwrap();
    assert_eq!(tr2["input_amount"], "0.3");
    assert!(tr2["metadata"].get("cardTrade").is_none());
}

#[test]
fn execute_sell_no_holding_and_token_balance_failure_semantics() {
    let mut w = World::virtual_default();
    w.init_simple().unwrap();
    w.engine.start().unwrap();
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    let sell = EngineSignal::new_sell(
        "AAA", "0xaaa", "bsc", 4.0, "sell", Some("sell_0_0"), Some("sell"),
        Some(2.0), Some(100.0), Some(1.0), 1.0, None, Map::new(),
        json!({"trendFactors": {}}), w.clock.now(),
    );
    let out = w.engine.execute_sell(&sell, None, &json!({}), None).unwrap();
    assert!(!out.success);
    assert_eq!(out.reason.as_deref(), Some("无持仓"));

    // PM insufficient token balance via execute_trade -> failure outcome, no trade row
    let req = richer_engine::r#abstract::r#virtual::TradeRequest {
        token_address: "0xaaa",
        symbol: "AAA",
        direction: "sell",
        amount: richer_core::decimal::Decimal::from_f64_with(
            richer_core::decimal::DECIMAL20,
            1.0,
        ),
        price: 2.0,
        signal_id: None,
        metadata: json!({}),
    };
    let out2 = w.engine.execute_trade(&req).unwrap();
    assert!(!out2.success);
    assert!(out2.message.as_deref().unwrap().contains("Insufficient token balance"));
    assert_eq!(out2.reason, out2.message);
    assert_eq!(out2.error, out2.message);
    assert!(w.trades.0.borrow().inserted.is_empty());
}

#[test]
fn trade_save_failure_bubbles_to_buy_failure() {
    let mut w = World::virtual_default();
    w.init_simple().unwrap();
    w.engine.start().unwrap();
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    w.trades.0.borrow_mut().fail_insert = Some("trade insert boom".into());
    let sig = buy_signal("0xaaa", 2.0, Some(json!(1)), None, w.clock.now());
    let out = w.engine.execute_buy(&sig, None, &json!({})).unwrap();
    assert!(!out.success);
    assert_eq!(out.reason.as_deref(), Some("trade insert boom"));
    assert_eq!(out.error.as_deref(), Some("trade insert boom"));
    assert!(w.logger.contains("异常 | trade insert boom"));
    // no trade row stored; portfolio mutation from PM remains
    assert!(w.trades.0.borrow().inserted.is_empty());
}

#[test]
fn signal_insert_async_retry_success_flushes_deferred_metadata() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    w.signals.0.borrow_mut().fail_insert_remaining = 1;
    let ts = TradeSignal::new_basic(
        "sig-live".into(), "exp-1", "0xaaa", "AAA", "bsc", "SELL", "sell",
        json!(0), "sell", json!({"price": 1.0}), w.clock.now(),
    );
    let id = w.engine.enqueue_signal_insert(ts);
    assert_eq!(id, "sig-live");
    assert_eq!(w.engine.signals.pending_insert_count(), 1);
    assert!(w.logger.contains("信号行异步落库失败（150ms 后重试一次）: insert boom"));
    // metadata + status written while insert pending → deferred
    w.engine.queue_signal_metadata_write("sig-live", json!({"pointType": {"type": "normal"}}));
    w.engine.update_signal_status(
        "sig-live", "failed", Some(&json!({"message": "failed", "reason": "failed"})), None,
    );
    assert!(w.signals.0.borrow().rows.is_empty());
    // 149ms: not yet due
    w.advance_and_fire(149.0);
    assert_eq!(w.engine.signals.pending_insert_count(), 1);
    assert!(w.signals.0.borrow().rows.is_empty());
    // +1ms: retry succeeds → deferred metadata flushed then status written
    w.advance_and_fire(1.0);
    assert_eq!(w.engine.signals.pending_insert_count(), 0);
    let rows = w.signals.0.borrow();
    let row = rows.rows.get("sig-live").unwrap();
    assert_eq!(row["executed"], false);
    assert_eq!(row["metadata"]["pointType"]["type"], "normal");
    assert_eq!(row["metadata"]["execution_status"], "failed");
    assert_eq!(row["metadata"]["execution_reason"], "failed");
}

#[test]
fn signal_insert_retry_failure_logs_signal_row_lost_and_skips_deferred() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    w.signals.0.borrow_mut().fail_insert_remaining = 2;
    let ts = TradeSignal::new_basic(
        "sig-lost".into(), "exp-1", "0xaaa", "AAA", "bsc", "SELL", "sell",
        json!(0), "sell", json!({}), w.clock.now(),
    );
    w.engine.enqueue_signal_insert(ts);
    w.engine.queue_signal_metadata_write("sig-lost", json!({"k": 1}));
    w.engine.update_signal_status("sig-lost", "failed", Some(&json!({"reason": "x"})), None);
    w.advance_and_fire(150.0);
    assert_eq!(w.engine.signals.insert_lost_count, 1);
    assert!(w.logger.contains("SignalRowLost"));
    assert!(w.logger.contains("信号行未落库，跳过元数据更新"));
    assert!(w.logger.contains("信号行未落库，终态更新跳过"));
    assert!(w.engine.signals.pending_insert_count() == 0);
    assert!(w.signals.0.borrow().rows.is_empty());
}

#[test]
fn metadata_update_success_commits_cache_and_failure_evicts_cache() {
    let mut w = World::virtual_default();
    w.init_simple().unwrap();
    w.engine.start().unwrap();
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    // create row through process_signal sell path? Direct enqueue in virtual mode
    let ts = TradeSignal::new_basic(
        "sig-1".into(), "exp-1", "0xaaa", "AAA", "bsc", "SELL", "sell",
        json!(80), "sell", json!({"a": 1}), w.clock.now(),
    );
    let (id, row) = w.engine.save_virtual_signal(&ts).unwrap();
    assert_eq!(id, "sig-1");
    assert!(row.is_some());
    w.engine.update_signal_metadata("sig-1", &json!({"b": 2}), None);
    assert_eq!(w.signals.0.borrow().rows["sig-1"]["metadata"]["b"], 2);
    assert_eq!(w.engine.signals.cache.get("sig-1").unwrap()["metadata"]["b"], 2);
    // failure: update_metadata error → cache evicted, error logged
    w.signals.0.borrow_mut().fail_update_metadata = true;
    w.engine.update_signal_metadata("sig-1", &json!({"c": 3}), None);
    assert!(w.logger.contains("更新信号元数据失败: update metadata boom"));
    assert!(w.engine.signals.cache.get("sig-1").is_none());
    // recovery: next update falls back to SELECT and succeeds
    w.signals.0.borrow_mut().fail_update_metadata = false;
    w.engine.update_signal_metadata("sig-1", &json!({"d": 4}), None);
    assert_eq!(w.signals.0.borrow().rows["sig-1"]["metadata"]["d"], 4);
    // invalid metadata object warns
    w.engine.update_signal_metadata("sig-1", &json!("nope"), None);
    assert!(w.logger.contains("无效的元数据对象"));
}

#[test]
fn status_update_select_failure_and_update_failure_paths() {
    let mut w = World::virtual_default();
    w.init_simple().unwrap();
    w.engine.start().unwrap();
    let ts = TradeSignal::new_basic(
        "sig-1".into(), "exp-1", "0xaaa", "AAA", "bsc", "SELL", "sell",
        json!(0), "sell", json!({}), w.clock.now(),
    );
    w.engine.save_virtual_signal(&ts).unwrap();
    // unknown signal id → SELECT metadata fails (NotFound) → log 获取信号数据失败
    w.engine.update_signal_status("sig-unknown", "failed", Some(&json!({"reason": "x"})), None);
    assert!(w.logger.contains("获取信号数据失败"));
    // cached row present → UPDATE fails → log 更新信号状态失败, no notification
    w.signals.0.borrow_mut().fail_update_status = true;
    w.engine.update_signal_status("sig-1", "failed", Some(&json!({"reason": "x"})), None);
    assert!(w.logger.contains("更新信号状态失败"));
    assert!(w.events.borrow().is_empty());
    // same for metadata SELECT failure on unknown id
    w.engine.update_signal_metadata("sig-unknown", &json!({"a": 1}), None);
    assert!(w.signals.0.borrow().select_metadata_calls.iter().any(|s| s == "sig-unknown"));
}

#[test]
fn status_update_notification_filter_indices_and_sell_signals() {
    let mut w = World::virtual_default();
    w.init_simple().unwrap();
    w.engine.start().unwrap();
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    // three buy signals → indices {1,3} notify; second suppressed
    for _ in 0..3 {
        let sig = buy_signal("0xaaa", 2.0, Some(json!(1)), None, w.clock.now());
        let out = w.engine.process_signal(&sig, None).unwrap();
        assert!(out.success);
    }
    {
        let events = w.events.borrow();
        let buy_events: Vec<_> = events
            .iter()
            .filter(|(s, _)| s["action"] == "buy")
            .collect();
        assert_eq!(buy_events.len(), 2);
        assert_eq!(buy_events[0].1["id"], "exp-1");
        assert_eq!(buy_events[0].1["mode"], "virtual");
        assert_eq!(buy_events[0].1["blockchain"], "bsc");
        assert_eq!(buy_events[0].0["metadata"]["execution_status"], "executed");
    }
    // sell signal always notified (sellSignals='none' false default)
    w.seed_holding("0xbbb", "BBB", 1.0, 1.0);
    let sell = EngineSignal::new_sell(
        "BBB", "0xbbb", "bsc", 1.5, "sell", Some("sell_0_0"), Some("sell"),
        Some(1.0), Some(50.0), Some(1.0), 1.0, None, Map::new(),
        json!({"trendFactors": {}}), w.clock.now(),
    );
    let out = w.engine.process_signal(&sell, None).unwrap();
    assert!(out.success);
    let sell_events = w
        .events
        .borrow()
        .iter()
        .filter(|(s, _)| s["action"] == "sell")
        .count();
    assert_eq!(sell_events, 1);
}

#[test]
fn sell_signals_none_and_only_executed_filters() {
    let mut w = World::virtual_default();
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(
        pack,
        json!({"tradeAmount": 200}),
    )
    .unwrap();
    w.engine.event_recording_config = richer_engine::r#abstract::status::event_recording_config(Some(&json!({
        "strategiesConfig": {"eventRecording": {"sellSignals": "none", "onlyExecuted": true}}
    })));
    w.engine.start().unwrap();
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    // failed buy (insufficient) → onlyExecuted skips
    let sig = buy_signal("0xaaa", 0.0, Some(json!(1)), None, w.clock.now());
    w.engine.process_signal(&sig, None).unwrap();
    assert!(w.events.borrow().is_empty());
    // executed sell → sellSignals none skips
    w.seed_holding("0xbbb", "BBB", 1.0, 1.0);
    let sell = EngineSignal::new_sell(
        "BBB", "0xbbb", "bsc", 1.5, "sell", None, Some("sell"),
        Some(1.0), Some(50.0), Some(1.0), 1.0, None, Map::new(),
        json!({"trendFactors": {}}), w.clock.now(),
    );
    let out = w.engine.process_signal(&sell, None).unwrap();
    assert!(out.success);
    assert!(w.events.borrow().is_empty());
}

#[test]
fn process_signal_stopped_and_unknown_action() {
    let mut w = World::virtual_default();
    w.init_simple().unwrap();
    w.engine.start().unwrap();
    w.engine.is_stopped = true;
    let sig = buy_signal("0xaaa", 2.0, None, None, w.clock.now());
    let out = w.engine.process_signal(&sig, None).unwrap();
    assert!(!out.success);
    assert_eq!(out.message.as_deref(), Some("引擎已停止"));
    w.engine.is_stopped = false;
    let mut bad = sig.clone();
    bad.action = "hold".into();
    let out2 = w.engine.process_signal(&bad, None).unwrap();
    assert!(!out2.success);
    assert_eq!(out2.message.as_deref(), Some("未知动作: hold"));
}

#[test]
fn process_signal_uninitialized_throws() {
    let mut w = World::virtual_default();
    let sig = buy_signal("0xaaa", 2.0, None, None, w.clock.now());
    let err = w.engine.process_signal(&sig, None).unwrap_err();
    assert_eq!(err, "引擎未初始化");
}

#[test]
fn execute_sell_zero_quantity_reported_as_no_holding() {
    let mut w = World::virtual_default();
    w.init_simple().unwrap();
    w.engine.start().unwrap();
    w.seed_token("0xaaa", "AAA", "bought", Some(2.0), Some(w.clock.now()));
    let sell = EngineSignal::new_sell(
        "AAA", "0xaaa", "bsc", 3.0, "sell", Some("sell_0_0"), Some("sell"),
        Some(2.0), Some(50.0), Some(1.0), 1.0, None, Map::new(),
        json!({"trendFactors": {}}), w.clock.now(),
    );
    let out = w.engine.execute_sell(&sell, None, &json!({}), None).unwrap();
    assert!(!out.success);
    assert_eq!(out.reason.as_deref(), Some("无持仓"));
}


#[test]
fn execute_buy_and_sell_deducts_protocol_fee_plus_token_tax() {
    let mut w = World::virtual_default();
    w.init(pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    ), json!({"tradeAmount": 0.1}))
    .unwrap();
    w.engine.start().unwrap();
    w.seed_token("0xfeecoin", "FEE", "monitoring", None, None);
    // 买入税 3% + 协议费 1% = 4%；卖出税 5% + 协议费 1% = 6%
    w.fa.borrow_mut().token_tax_factors.push((
        "0xfeecoin".into(),
        json!({
            "buyTaxBps": 300.0,
            "sellTaxBps": 500.0,
            "taxRoundTripBps": 800.0,
            "isTaxToken": 1.0,
            "protocolFeeBps": 100.0,
        }),
    ));
    let sig = buy_signal("0xfeecoin", 2.0, Some(json!(1)), None, w.clock.now());
    let out = w.engine.execute_buy(&sig, None, &json!({"signalId": "s1"})).unwrap();
    assert!(out.success);
    // 目标 0.1 BNB → 实际扣 0.1 * (1 + 0.04) = 0.104；现金 100 - 0.104
    let pf = w.engine.portfolio_manager.get_portfolio(&w.engine.portfolio_id).unwrap();
    assert!((pf.cash_balance.to_number() - 99.896).abs() < 1e-9, "cash={}", pf.cash_balance.to_number());
    {
        let trades = w.trades.0.borrow();
        let tr = &trades.inserted[0];
        assert_eq!(tr["input_amount"], "0.104");
        assert_eq!(tr["output_amount"], "0.05");
        assert_eq!(tr["unit_price"], "2");
    }
    assert!((w.engine.round_ledger.get("0xfeecoin").unwrap().buy_usd - 0.104).abs() < 1e-9);

    w.engine.token_pool.mark_as_bought(
        "0xfeecoin",
        Some("bsc"),
        &richer_engine::token_pool::BuyDecision {
            buy_price: Some(2.0),
            buy_time: Some(w.clock.now()),
        },
        &*w.engine.ports.clock,
    );
    let sell = EngineSignal::new_sell(
        "FEE", "0xfeecoin", "bsc", 4.0, "sell", Some("sell_0_0"), Some("sell"),
        Some(2.0), Some(100.0), Some(1.0), 1.0, None, Map::new(),
        json!({"trendFactors": {}}), w.clock.now(),
    );
    let sout = w.engine.execute_sell(&sell, None, &json!({"signalId": "s2"}), None).unwrap();
    assert!(sout.success);
    // 卖出 0.05 tokens @4 → 毛 0.2；扣 6% → 净 0.188；现金 99.896 + 0.188
    let cash = w.engine.current_balance();
    assert!((cash - (99.896 + 0.188)).abs() < 1e-9, "cash={cash}");
    let trades = w.trades.0.borrow();
    let tr = &trades.inserted[1];
    assert_eq!(tr["trade_direction"], "sell");
    assert_eq!(tr["input_amount"], "0.05");
    assert_eq!(tr["output_amount"], "0.188");
}
