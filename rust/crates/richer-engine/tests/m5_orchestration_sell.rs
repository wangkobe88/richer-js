//! M5 sell path: guards, filter gate, confirm window, cards, cooldown,
//! hard exits, stop-loss, scans, graduation (abstract-engine-mechanisms.md §6).

mod m5_orchestration_support;

use m5_orchestration_support::*;
use richer_engine::r#abstract::lifecycle::EngineMode;
use richer_fa::types::{FirstBlockExit, PostFillBuyStats, SlamHit};
use serde_json::{json, Value};

fn jf(v: Value) -> richer_strategy::strategy::value::JsVal {
    jsv(v)
}

fn base_factors(profit: f64, price: f64) -> Value {
    json!({
        "profitPercent": profit,
        "currentPrice": price,
        "currentPriceBnb": price / 600.0,
        "holdDuration": 10.0,
        "drawdownFromHighest": 1.0
    })
}

fn merge_obj(mut base: Value, extra: Value) -> Value {
    if let (Some(b), Some(e)) = (base.as_object_mut(), extra.as_object()) {
        for (k, v) in e {
            b.insert(k.clone(), v.clone());
        }
    }
    base
}

fn start_world(pack: Value, config: Value) -> World {
    let mut w = World::virtual_default();
    w.init(pack, config).unwrap();
    w.engine.start().unwrap();
    w
}

fn simple_started() -> World {
    start_world(
        pure_pack(
            json!([{"condition": "tokenAgeSec >= 3"}]),
            json!([default_sell_leg()]),
        ),
        json!({"tradeAmount": 0.1}),
    )
}

#[test]
fn evaluate_sell_path_guard_order() {
    let mut w = simple_started();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    let f = jf(base_factors(30.0, 2.6));
    // manual sell lock
    w.engine.manual_sell_locks.insert("0xaaa".into());
    assert_eq!(
        w.engine.evaluate_sell_path("0xaaa", &f, None).reason.as_deref(),
        Some("手动卖出锁定中（停止卖出）")
    );
    w.engine.manual_sell_locks.clear();
    // non-bought
    w.engine.get_token("0xaaa").map(|_| ());
    if let Some(t) = w.engine.token_pool.get_token_mut("0xaaa", Some("bsc")) {
        t.status = "monitoring".into();
    }
    assert_eq!(
        w.engine.evaluate_sell_path("0xaaa", &f, None).reason.as_deref(),
        Some("非持有状态")
    );
    if let Some(t) = w.engine.token_pool.get_token_mut("0xaaa", Some("bsc")) {
        t.status = "bought".into();
    }
    // selling
    w.engine.selling_tokens.insert("0xaaa".into());
    assert_eq!(
        w.engine.evaluate_sell_path("0xaaa", &f, None).reason.as_deref(),
        Some("卖出执行中")
    );
    w.engine.selling_tokens.clear();
    // no trigger
    let low = jf(base_factors(5.0, 2.6));
    assert_eq!(
        w.engine.evaluate_sell_path("0xaaa", &low, None).reason.as_deref(),
        Some("无触发卖出策略")
    );
}

#[test]
fn evaluate_sell_path_live_external_suppression_only_live() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    w.engine.start().unwrap();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w.engine.external_managed_tokens.insert("0xaaa".into());
    let f = jf(base_factors(30.0, 2.6));
    assert_eq!(
        w.engine.evaluate_sell_path("0xaaa", &f, None).reason.as_deref(),
        Some("外盘回撤策略接管中（原自动卖腿抑制）")
    );
}

#[test]
fn bypass_sell_emits_trade_and_side_effects() {
    let mut w = simple_started();
    w.clock.set(1_700_000_000_000.0);
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    // token buy time 1000ms before now for holdDuration
    if let Some(t) = w.engine.token_pool.get_token_mut("0xaaa", Some("bsc")) {
        t.buy_time = Some(w.clock.now() - 1000.0);
    }
    let f = jf(base_factors(30.0, 2.6));
    let out = w.engine.evaluate_sell_path("0xaaa", &f, None);
    assert!(out.success, "{out:?}");
    assert!(w.engine.get_holding("0xaaa").is_none());
    assert!((w.engine.cum_loss_totals.get("0xaaa").copied().unwrap() - 30.0).abs() < 1e-12);
    let exit = w.fa.borrow().last_exit_kind.get("0xaaa").cloned().unwrap();
    assert_eq!(exit.0, "other");
    // signal row metadata: bypass trace, no sellGateLayer (filter cfg absent)
    let rows = w.signals.0.borrow();
    let row = rows.rows.values().next().unwrap();
    let meta = row["metadata"].as_object().unwrap();
    assert_eq!(meta["sellDebounce"]["mode"], "bypass");
    assert!(meta.get("sellGateLayer").is_none());
    assert!(meta.get("sellPointType").is_none());
    assert!(meta.get("stallClose").is_none());
    assert_eq!(meta["price"], 2.6);
    assert_eq!(meta["strategyId"], "sell_0_0");
    assert_eq!(meta["strategyName"], "卖出策略 P0");
    assert!(w.logger.contains("触发卖出策略: 卖出策略 P0"));
    assert!(!w.engine.graduation_sold_tokens.contains("0xaaa"));
}

#[test]
fn sell_filter_blocks_persists_blocked_row_and_dedupes() {
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    let config = json!({
        "tradeAmount": 0.1,
        "fourmemeWs": {
            "factorSellFilter": {
                "enabled": true,
                "smartHold": {"enabled": false},
                "machineHold": {"enabled": false},
                "recoveryHold": {"enabled": false}
            }
        }
    });
    let mut w = start_world(pack, config);
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    let blocked_factors = merge_obj(
        base_factors(60.0, 2.8),
        json!({
            "sinceLastFamousBigBuySec": 10.0,
            "recentFamousSellBnb": 0.0,
            "currentVsLaunchPct": 20.0,
            "marketCap": 10.0,
            "chg30Pct": 0.0
        }),
    );
    let out = w.engine.evaluate_sell_path("0xaaa", &jf(blocked_factors.clone()), None);
    assert!(!out.success);
    assert_eq!(out.reason.as_deref(), Some("因子卖出过滤拦截（famous_hold）"));
    assert!(w.logger.contains("因子卖出过滤拦截（famous_hold）"));
    // blocked sell signal row persisted
    let rows = w.signals.0.borrow();
    assert_eq!(rows.rows.len(), 1);
    let row = rows.rows.values().next().unwrap();
    assert_eq!(row["executed"], false);
    assert_eq!(row["action"], "sell");
    assert_eq!(row["confidence"], 0);
    let meta = row["metadata"].as_object().unwrap();
    assert_eq!(meta["execution_status"], "blocked");
    assert_eq!(meta["execution_reason"], "因子卖出过滤拦截（famous_hold）");
    assert_eq!(meta["factorSellFilter"]["profitPercent"], 60.0);
    assert_eq!(meta["sellPointType"]["type"], "mid_cap");
    assert!(meta["sellGateLayer"]["rows"].is_array());
    assert!(row["reason"].as_str().unwrap().starts_with("🛡 因子卖出过滤拦截"));
    drop(rows);
    // same rule: dedupe (no second row, no extra info log)
    let log_count_before = w.logger.messages().iter().filter(|m| m.contains("因子卖出过滤拦截（famous_hold）")).count();
    let out2 = w.engine.evaluate_sell_path("0xaaa", &jf(blocked_factors), None);
    assert!(!out2.success);
    assert_eq!(w.signals.0.borrow().rows.len(), 1);
    let log_count_after = w.logger.messages().iter().filter(|m| m.contains("因子卖出过滤拦截（famous_hold）")).count();
    assert_eq!(log_count_before, log_count_after);

    // allowed factors: recentFamousSellBnb >= 0.4 releases famous_hold → sell succeeds
    let allowed = merge_obj(
        base_factors(60.0, 2.8),
        json!({
            "sinceLastFamousBigBuySec": 10.0,
            "recentFamousSellBnb": 0.5,
            "currentVsLaunchPct": 20.0,
            "marketCap": 10.0
        }),
    );
    let out3 = w.engine.evaluate_sell_path("0xaaa", &jf(allowed), None);
    assert!(out3.success, "{out3:?}");
    // log seen cleared for token|leg on allow path
    assert!(w.engine.sell_gate_wrapper.log_seen().is_empty());
}

#[test]
fn sell_confirm_window_waits_for_ticks_and_fires_on_timeout() {
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([{
            "condition": "profitPercent >= 20",
            "cards": 1,
            "sellDebounce": {"debounceMs": 500, "minTicks": 1, "maxWaitMs": 2000}
        }]),
    );
    let mut w = start_world(pack, json!({"tradeAmount": 0.1}));
    w.clock.set(1_700_000_100_000.0);
    w.scheduler.advance_clock(w.clock.now());
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w.fa.factors(
        "0xaaa",
        &[
            ("profitPercent", FactorValueLike::Num(30.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
            ("currentPriceBnb", FactorValueLike::Num(0.0043)),
        ],
    );
    let f = jf(base_factors(30.0, 2.6));
    let tick1 = json!({"tx_hash": "0xtx1", "log_index": 1});
    let out = w.engine.evaluate_sell_path("0xaaa", &f, Some(&tick1));
    assert_eq!(out.reason.as_deref(), Some("卖出确认去抖中"));
    assert!(w.engine.get_holding("0xaaa").is_some());
    // advance 100ms, second tick → evidence count reaches 1
    w.clock.advance(100.0);
    w.scheduler.advance_clock(w.clock.now());
    let tick2 = json!({"tx_hash": "0xtx2", "log_index": 2});
    let out2 = w.engine.evaluate_sell_path("0xaaa", &f, Some(&tick2));
    assert_eq!(out2.reason.as_deref(), Some("卖出确认去抖中"));
    // advance to 500ms → debounce timer fires
    w.advance_and_fire(400.0);
    assert!(w.engine.get_holding("0xaaa").is_none(), "should have sold on fire");
    let rows = w.signals.0.borrow();
    let row = rows.rows.values().next().unwrap();
    let meta = row["metadata"].as_object().unwrap();
    assert_eq!(meta["sellDebounce"]["mode"], "window");
    assert_eq!(meta["sellDebounce"]["debounceMs"], 500);
    assert_eq!(meta["sellDebounce"]["minTicks"], 1);
    assert_eq!(meta["sellDebounce"]["waitMs"], 500);
    assert_eq!(meta["sellDebounce"]["ticks"], 1);
    assert!(meta["sellDebounce"].get("type").is_none());
    assert!(meta["sellDebounce"].get("forced").is_none());
}

#[test]
fn sell_confirm_reconfirm_false_no_sell_and_maxwait_forced_sells() {
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([{
            "condition": "profitPercent >= 20",
            "cards": 1,
            "sellDebounce": {"debounceMs": 500, "minTicks": 2, "maxWaitMs": 1000}
        }]),
    );
    let mut w = start_world(pack, json!({"tradeAmount": 0.1}));
    w.clock.set(1_700_000_200_000.0);
    w.scheduler.advance_clock(w.clock.now());
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    // FA factors at fire show condition recovered false → no sell
    w.fa.factors(
        "0xaaa",
        &[
            ("profitPercent", FactorValueLike::Num(5.0)),
            ("currentPrice", FactorValueLike::Num(2.1)),
        ],
    );
    let f = jf(base_factors(30.0, 2.6));
    let tick = json!({"tx_hash": "0xtx1", "log_index": 1});
    w.engine.evaluate_sell_path("0xaaa", &f, Some(&tick));
    w.advance_and_fire(500.0); // debounce timer fires but ticks 0 < minTicks 2 → not fire
    assert!(w.engine.get_holding("0xaaa").is_some());
    // maxWait timer at 1000ms fires forced; FA shows profit 5 < 20 → reconfirm fails
    w.advance_and_fire(500.0);
    assert!(w.engine.get_holding("0xaaa").is_some(), "reconfirm should reject");

    // now fresh token with condition true at maxWait → forced sell metadata forced:true
    w.seed_holding("0xbbb", "BBB", 1.0, 2.0);
    w.fa.factors(
        "0xbbb",
        &[
            ("profitPercent", FactorValueLike::Num(30.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
        ],
    );
    w.engine.evaluate_sell_path("0xbbb", &f, Some(&tick));
    w.advance_and_fire(1000.0);
    assert!(w.engine.get_holding("0xbbb").is_none());
    let rows = w.signals.0.borrow();
    let row = rows
        .rows
        .values()
        .find(|r| r["token_address"] == "0xbbb")
        .unwrap();
    let meta = row["metadata"].as_object().unwrap();
    assert_eq!(meta["sellDebounce"]["forced"], true);
    assert_eq!(meta["sellDebounce"]["waitMs"], 1000);
    assert_eq!(meta["sellDebounce"]["ticks"], 0);
}

#[test]
fn sell_debounce_by_type_override_selects_type_key() {
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([{
            "condition": "profitPercent >= 20",
            "cards": 1,
            "sellDebounce": {
                "debounceMs": 500, "minTicks": 0, "maxWaitMs": 2000,
                "byType": {"normal": {"debounceMs": 100, "minTicks": 0, "maxWaitMs": 1000}}
            }
        }]),
    );
    let mut w = start_world(pack, json!({"tradeAmount": 0.1}));
    w.clock.set(1_700_000_300_000.0);
    w.scheduler.advance_clock(w.clock.now());
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w.fa.factors(
        "0xaaa",
        &[
            ("profitPercent", FactorValueLike::Num(30.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
        ],
    );
    let f = jf(merge_obj(base_factors(30.0, 2.6), json!({"marketCap": 1.0})));
    w.engine.evaluate_sell_path("0xaaa", &f, Some(&json!({"tx_hash": "0xtx", "log_index": 0})));
    w.advance_and_fire(99.0);
    assert!(w.engine.get_holding("0xaaa").is_some());
    w.advance_and_fire(1.0);
    assert!(w.engine.get_holding("0xaaa").is_none());
    let rows = w.signals.0.borrow();
    let row = rows.rows.values().next().unwrap();
    let meta = row["metadata"].as_object().unwrap();
    assert_eq!(meta["sellDebounce"]["mode"], "window");
    assert_eq!(meta["sellDebounce"]["type"], "normal");
    assert_eq!(meta["sellDebounce"]["debounceMs"], 100);
    assert_eq!(meta["sellDebounce"]["waitMs"], 100);
}

#[test]
fn sell_leg_cooldown_after_filter_block_lets_next_leg_fire() {
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([
            {"condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true, "priority": 1, "cooldownSec": 5},
            {"condition": "chg5Pct >= 1 AND profitPercent >= 10", "cards": 1, "bypassDebounce": true, "priority": 2}
        ]),
    );
    let config = json!({
        "tradeAmount": 0.1,
        "sellPointTypes": {"policy": {"*": {"spikeExempt": "active"}}},
        "fourmemeWs": {
            "factorSellFilter": {
                "enabled": true,
                "smartHold": {"enabled": false},
                "machineHold": {"enabled": false},
                "recoveryHold": {"enabled": false}
            }
        }
    });
    let mut w = start_world(pack, config);
    w.clock.set(1_700_000_400_000.0);
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    let f = jf(merge_obj(
        base_factors(60.0, 2.8),
        json!({
            "sinceLastFamousBigBuySec": 10.0, "recentFamousSellBnb": 0.0,
            "currentVsLaunchPct": 20.0, "marketCap": 10.0, "chg5Pct": 2.0
        }),
    ));
    let out1 = w.engine.evaluate_sell_path("0xaaa", &f, None);
    assert_eq!(out1.reason.as_deref(), Some("因子卖出过滤拦截（famous_hold）"));
    // cooldown written for sell_0_1 (leg1) only, count unchanged (touch)
    let ex1 = w.engine.token_pool.get_strategy_execution("0xaaa", Some("bsc"), "sell_0_1").unwrap();
    assert_eq!(ex1.count, 0);
    assert_eq!(ex1.last_executed, Some(w.clock.now()));
    // second evaluation: leg1 skipped due cooldown → leg2 triggers & sells
    w.clock.advance(100.0);
    let out2 = w.engine.evaluate_sell_path("0xaaa", &f, None);
    assert!(out2.success, "{out2:?}");
    assert!(w.engine.get_holding("0xaaa").is_none());
    // leg2 recordStrategyExecution count = 1
    let ex2 = w.engine.token_pool.get_strategy_execution("0xaaa", Some("bsc"), "sell_1_2").unwrap();
    assert_eq!(ex2.count, 1);
}

#[test]
fn emit_sell_signal_guards_and_external_exception() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    w.engine.start().unwrap();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    let strat = jsv(json!({
        "id": "sell_0_1", "name": "leg", "cards": 1, "bypassDebounce": true,
        "action": "sell", "sellPercentage": 1
    }));
    let token = w.engine.get_token("0xaaa").unwrap().clone();
    let factors = jf(base_factors(30.0, 2.6));
    // selling token
    w.engine.selling_tokens.insert("0xaaa".into());
    assert_eq!(
        w.engine.emit_sell_signal(&token, &strat, &factors, None, None, None).reason.as_deref(),
        Some("卖出执行中")
    );
    w.engine.selling_tokens.clear();
    // manual sell lock
    w.engine.manual_sell_locks.insert("0xaaa".into());
    let out = w.engine.emit_sell_signal(&token, &strat, &factors, None, None, None);
    assert_eq!(out.reason.as_deref(), Some("手动卖出锁定中（停止卖出）"));
    assert!(w.logger.contains("停止卖出拦截"));
    w.engine.manual_sell_locks.clear();
    // external managed suppression for ordinary leg
    w.engine.external_managed_tokens.insert("0xaaa".into());
    assert_eq!(
        w.engine.emit_sell_signal(&token, &strat, &factors, None, None, None).reason.as_deref(),
        Some("外盘回撤策略接管中（原自动卖腿抑制）")
    );
    // externalTrailingExit leg is exempt from suppression gate, but live sell cooldown blocks
    w.engine.sell_cooldown_until.insert("0xaaa".into(), w.clock.now() + 1000.0);
    let ext = jsv(json!({"id": "externalTrailingExit", "name": "ext", "cards": "all", "action": "sell"}));
    assert_eq!(
        w.engine.emit_sell_signal(&token, &ext, &factors, None, None, None).reason.as_deref(),
        Some("卖出冷却中")
    );
    // no valid price path releases selling lock
    w.engine.sell_cooldown_until.clear();
    w.engine.external_managed_tokens.clear();
    let bad_f = jf(json!({"profitPercent": 0.0, "currentPrice": 0.0}));
    let out3 = w.engine.emit_sell_signal(&token, &strat, &bad_f, None, None, None);
    assert_eq!(out3.reason.as_deref(), Some("无有效价格"));
    assert!(!w.engine.selling_tokens.contains("0xaaa"));
}

#[test]
fn card_sizing_in_emit_sell_signal() {
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    let mut w = start_world(pack, json!({"tradeAmount": 0.05, "positionManagement": {"perCardBNB": 0.01}}));
    w.seed_holding("0xaaa", "AAA", 4.0, 2.0);
    w.engine.token_cards.insert("0xaaa".into(), 4);
    let strat = jsv(json!({
        "id": "sell_0_1", "name": "leg", "cards": 1, "bypassDebounce": true,
        "action": "sell", "sellPercentage": 1
    }));
    let token = w.engine.get_token("0xaaa").unwrap().clone();
    let factors = jf(base_factors(30.0, 2.6));
    let out = w.engine.emit_sell_signal(&token, &strat, &factors, None, None, None);
    assert!(out.success, "{out:?}");
    // sold 1 of 4 cards (25%) → 3 tokens remain
    let holding = w.engine.get_holding("0xaaa").unwrap();
    assert!((holding.amount.to_number() - 3.0).abs() < 1e-12);
    assert_eq!(w.engine.token_cards.get("0xaaa"), Some(&3));
    let trades = w.trades.0.borrow();
    let tmeta = trades.inserted.last().unwrap()["metadata"].as_object().unwrap();
    assert_eq!(tmeta["cardTrade"]["cards"], 1);
    assert_eq!(tmeta["cardTrade"]["before"], 4);
    assert_eq!(tmeta["cardTrade"]["after"], 3);
    assert_eq!(tmeta["sellPercentage"], 0.25);
}

#[test]
fn emit_sell_metadata_stall_close_and_emit_metadata() {
    let mut w = simple_started();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    let strat = jsv(json!({
        "id": "sell_0_1", "name": "stall", "cards": "all", "bypassDebounce": true,
        "action": "sell", "sellPercentage": 1,
        "conditionText": "idleSecSinceLastSubstantialTick >= 90 OR idleSecSinceLastSubstantialTick >= 55",
        "emitMetadata": {"externalMarket": {"foo": "bar"}}
    }));
    let token = w.engine.get_token("0xaaa").unwrap().clone();
    let factors = jf(merge_obj(
        base_factors(30.0, 2.6),
        json!({"idleSecSinceLastSubstantialTick": 60.0, "currentVsLaunchPct": 5.0}),
    ));
    let out = w.engine.emit_sell_signal(&token, &strat, &factors, None, None, None);
    assert!(out.success, "{out:?}");
    let rows = w.signals.0.borrow();
    let meta = rows.rows.values().next().unwrap()["metadata"].as_object().unwrap();
    assert_eq!(meta["stallClose"]["stalledSec"].as_f64(), Some(60.0));
    assert_eq!(meta["stallClose"]["tier"], "almost");
    assert_eq!(meta["stallClose"]["effectiveSec"].as_f64(), Some(90.0));
    assert_eq!(meta["externalMarket"]["foo"], "bar");
    // exit kind classification via conditionText = stall; weak_zhuang hit false (no sellGateLayer)
    assert_eq!(w.fa.borrow().last_exit_kind.get("0xaaa").unwrap().0, "stall");
    assert_eq!(w.fa.borrow().last_exit_wz.get("0xaaa"), Some(&false));
}

#[test]
fn stop_loss_rules_and_emit() {
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    let mut w = start_world(
        pack,
        json!({"tradeAmount": 0.1, "stopLoss": {"priceStopPercent": -30, "timeStopMinutes": 1}}),
    );
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    // price arm first on both-hit
    w.fa.factors(
        "0xaaa",
        &[
            ("profitPercent", FactorValueLike::Num(-35.0)),
            ("realHoldDuration", FactorValueLike::Num(400.0)),
            ("currentPrice", FactorValueLike::Num(1.3)),
        ],
    );
    w.engine.start().unwrap();
    w.engine.on_factors_updated(
        "0xaaa",
        &jf(merge_obj(
            base_factors(-35.0, 1.3),
            json!({"realHoldDuration": 400.0}),
        )),
        None,
    );
    assert!(w.logger.contains("止损-价格跌破成本线(-30%)"));
    assert_eq!(w.fa.borrow().last_exit_kind.get("0xaaa").unwrap().0, "other");

    // time arm strict > and profit <= 0; boundary equal does not trigger
    let mut w2 = start_world(
        pure_pack(
            json!([{"condition": "tokenAgeSec >= 3"}]),
            json!([default_sell_leg()]),
        ),
        json!({"stopLoss": {"timeStopMinutes": 1}}),
    );
    w2.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w2.engine.start().unwrap();
    let f = jf(merge_obj(base_factors(0.0, 2.0), json!({"realHoldDuration": 60.0})));
    w2.engine.on_factors_updated("0xaaa", &f, None);
    assert!(w2.engine.get_holding("0xaaa").is_some(), "boundary hold=60 not >");
    let f2 = jf(merge_obj(base_factors(0.0, 2.0), json!({"realHoldDuration": 60.1})));
    w2.engine.on_factors_updated("0xaaa", &f2, None);
    assert!(w2.engine.get_holding("0xaaa").is_none());
    assert!(w2.logger.contains("止损-持有超时仍亏损(1min)"));
}

#[test]
fn hard_exit_order_first_block_then_others() {
    let mut w = simple_started();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w.fa.borrow_mut().fb_exits.insert(
        "0xaaa".into(),
        FirstBlockExit {
            at_ms: 1.0,
            wallet: richer_fa::types::FactorValue::Str("0xwallet123456789".into()),
        },
    );
    let f = jf(merge_obj(
        base_factors(-40.0, 1.2),
        json!({
            "boughtByPointType": "market_maker_regular_pit",
            "fallLegSec": 2.0,
            "fallLegDepthPct": 6.0,
            "chg3Pct": -1.0
        }),
    ));
    w.engine.on_factors_updated("0xaaa", &f, None);
    assert!(w.engine.get_holding("0xaaa").is_none());
    assert!(w.logger.contains("首块买入钱包清仓离场"));
    assert!(w.logger.contains("钱包=0xwallet12"));
}

#[test]
fn first_block_stale_latch_cleared_and_disabled_switch() {
    let mut w = simple_started();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w.fa.borrow_mut().fb_exits.insert(
        "0xaaa".into(),
        FirstBlockExit {
            at_ms: 1.0,
            wallet: richer_fa::types::FactorValue::Str("0xw".into()),
        },
    );
    // MM type but no downtrend → clears stale latch, no sell
    let f = jf(merge_obj(
        base_factors(5.0, 2.1),
        json!({
            "boughtByPointType": "market_maker_regular_pit",
            "fallLegSec": 0.5,
            "fallLegDepthPct": 2.0,
            "chg3Pct": 0.5
        }),
    ));
    w.engine.on_factors_updated("0xaaa", &f, None);
    assert!(w.engine.get_holding("0xaaa").is_some());
    assert!(!w.fa.borrow().fb_exits.contains_key("0xaaa"));
    // non-MM type: latch untouched, no hit
    w.fa.borrow_mut().fb_exits.insert(
        "0xaaa".into(),
        FirstBlockExit { at_ms: 1.0, wallet: richer_fa::types::FactorValue::Str("0xw".into()) },
    );
    let f2 = jf(merge_obj(
        base_factors(5.0, 2.1),
        json!({"boughtByPointType": "famous", "fallLegSec": 2.0, "fallLegDepthPct": 6.0, "chg3Pct": -1.0}),
    ));
    w.engine.on_factors_updated("0xaaa", &f2, None);
    assert!(w.fa.borrow().fb_exits.contains_key("0xaaa"));
    // switch off: hard exits disabled → no hit
    w.engine.ws.sell_hard_exits_enabled = false;
    let f3 = jf(merge_obj(
        base_factors(5.0, 2.1),
        json!({"boughtByPointType": "market_maker_regular_pit", "fallLegSec": 2.0, "fallLegDepthPct": 6.0, "chg3Pct": -1.0}),
    ));
    w.engine.on_factors_updated("0xaaa", &f3, None);
    assert!(w.engine.get_holding("0xaaa").is_some());
}

#[test]
fn no_buy_slam_wash_rt_wave_hard_exits() {
    let mut w = simple_started();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    let now = w.clock.now();
    w.fa.borrow_mut().post_fill_buy.insert(
        "0xaaa".into(),
        PostFillBuyStats {
            anchor_ms: now - 6000.0,
            cum_buy_bnb: 0.01,
        },
    );
    let f = jf(merge_obj(
        base_factors(2.0, 2.1),
        json!({"boughtByPointType": "market_maker_regular_pit"}),
    ));
    w.engine.on_factors_updated("0xaaa", &f, None);
    assert!(w.engine.get_holding("0xaaa").is_none());
    assert!(w.logger.contains("做市币无新买盘离场(成交后 6.0s 累计外部买 0.010B)"));
    let exit = w.fa.borrow().last_exit_kind.get("0xaaa").cloned().unwrap();
    assert_eq!(exit.0, "mm_exit");

    // premise unconfirmed blocks noBuy / wash / rt
    let mut w2 = simple_started();
    w2.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w2.fa.premise(
        "0xaaa",
        richer_fa::types::EntryPremise {
            confirm_type_id: "market_maker_regular_pit".into(),
            since_ms: now,
            timeout_ms: 3000.0,
            confirm_gate: false,
            confirm_condition: None,
            failed: false,
            confirmed: false,
            confirmed_at_ms: None,
            checking: false,
        },
    );
    w2.fa.borrow_mut().post_fill_buy.insert(
        "0xaaa".into(),
        PostFillBuyStats { anchor_ms: now - 6000.0, cum_buy_bnb: 0.01 },
    );
    // premise observe with no holds & not overdue → Wait → continue hard exits
    // noBuy hit also checks premise-confirmed and skips → falls to sell path; use factor map none
    w2.engine.on_factors_updated("0xaaa", &f, None);
    assert!(w2.engine.get_holding("0xaaa").is_some(), "premise unconfirmed skips noBuy");

    // slam
    let mut w3 = simple_started();
    w3.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w3.fa.borrow_mut().slam_hits.insert(
        "0xaaa".into(),
        SlamHit {
            hit_ms: 1.0,
            hit_bn: Some(1),
            hit_li: Some(1),
            price: 1.0,
            sell_bnb: 0.9,
            top_seller_bnb: 0.3,
            drop_pct: -16.0,
            vol_before: 5.0,
            cum_buy_bnb: 0.2,
            cover: 0.2,
            delay_ms: 2000.0,
            slam_block: Some(1),
        },
    );
    let f3 = jf(merge_obj(
        base_factors(1.0, 2.0),
        json!({"boughtByPointType": "mm_early_confirm", "tokenAgeSec": 20.0}),
    ));
    w3.engine.on_factors_updated("0xaaa", &f3, None);
    assert!(w3.engine.get_holding("0xaaa").is_none());
    assert!(w3.logger.contains("早期做市单块砸盘无承接离场(砸0.90B/跌16.0%/承接20%)"));

    // post-fill wash
    let mut w4 = simple_started();
    w4.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w4.fa.borrow_mut().post_fill_wash.insert(
        "0xaaa".into(),
        richer_fa::types::PostFillWashStats { anchor_ms: Some(now), pair_count_delta: 3.0 },
    );
    let f4 = jf(merge_obj(
        base_factors(2.0, 2.1),
        json!({
            "boughtByPointType": "market_maker_regular_pit",
            "buyPriceBnb": 1.0, "currentPriceBnb": 1.02
        }),
    ));
    w4.engine.on_factors_updated("0xaaa", &f4, None);
    assert!(w4.engine.get_holding("0xaaa").is_none());
    assert!(w4.logger.contains("做市币对倒洗盘离场(成交后同额对倒 3 对)"));

    // rt wave
    let mut w5 = simple_started();
    w5.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w5.fa.borrow_mut().post_fill_rt.insert(
        "0xaaa".into(),
        richer_fa::types::PostFillRtWaveStats { rt_wave_max: 4, anchor_ms: now },
    );
    let f5 = jf(merge_obj(
        base_factors(2.0, 2.1),
        json!({
            "boughtByPointType": "market_maker_regular_pit",
            "buyPriceBnb": 1.0, "currentPriceBnb": 1.02
        }),
    ));
    w5.engine.on_factors_updated("0xaaa", &f5, None);
    assert!(w5.engine.get_holding("0xaaa").is_none());
    assert!(w5.logger.contains("做市币早期原数对倒离场(成交后同块原数对倒 4 笔)"));
}

#[test]
fn scan_holdings_graduation_before_stop_loss_and_stale_sell_leg() {
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    let mut w = start_world(
        pack,
        json!({"tradeAmount": 0.1, "stopLoss": {"priceStopPercent": -30}}),
    );
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    // graduated and profit -40: graduation must win
    let mut snap = w.fa.borrow().snapshots.get("0xaaa").cloned().unwrap();
    snap.graduated = true;
    snap.last_funds_bnb = 15.0;
    w.fa.snapshot("0xaaa", snap);
    w.fa.factors(
        "0xaaa",
        &[
            ("profitPercent", FactorValueLike::Num(-40.0)),
            ("currentPrice", FactorValueLike::Num(1.2)),
            ("graduationProgress", FactorValueLike::Num(1.0)),
        ],
    );
    w.engine.scan_holdings_stop_loss();
    assert!(w.engine.get_holding("0xaaa").is_none());
    assert!(w.engine.graduation_sold_tokens.contains("0xaaa"));
    assert!(w.logger.contains("毕业事件驱动全清 | funds=15 BNB"));

    // stale sell leg scan path: lastTickAt old → evaluate_sell_path triggers sell leg
    let mut w2 = start_world(
        pure_pack(
            json!([{"condition": "tokenAgeSec >= 3"}]),
            json!([default_sell_leg()]),
        ),
        json!({"tradeAmount": 0.1}),
    );
    w2.seed_holding("0xbbb", "BBB", 1.0, 2.0);
    let now = w.clock.now();
    let mut snap = w2.fa.borrow().snapshots.get("0xbbb").cloned().unwrap();
    snap.last_tick_at = Some(now - 61_000.0);
    w2.fa.snapshot("0xbbb", snap);
    w2.fa.factors(
        "0xbbb",
        &[
            ("profitPercent", FactorValueLike::Num(30.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
        ],
    );
    w2.engine.scan_holdings_stop_loss();
    assert!(w2.engine.get_holding("0xbbb").is_none());
    // fresh lastTickAt within 60s → not scanned on fallback
    let mut w3 = start_world(
        pure_pack(
            json!([{"condition": "tokenAgeSec >= 3"}]),
            json!([default_sell_leg()]),
        ),
        json!({"tradeAmount": 0.1}),
    );
    w3.seed_holding("0xccc", "CCC", 1.0, 2.0);
    w3.fa.factors(
        "0xccc",
        &[
            ("profitPercent", FactorValueLike::Num(30.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
        ],
    );
    w3.engine.scan_holdings_stop_loss();
    assert!(w3.engine.get_holding("0xccc").is_some());
}

#[test]
fn scan_stalled_sell_legs_uses_substantial_watermark_strict_greater() {
    let mut w = start_world(
        pure_pack(
            json!([{"condition": "tokenAgeSec >= 3"}]),
            json!([default_sell_leg()]),
        ),
        json!({"tradeAmount": 0.1}),
    );
    // Direct scan requires the stalled-leg driver to be enabled (payload has no stall leg
    // in this pack, so set the flag explicitly to exercise the watermark semantics).
    w.engine.stalled_sell_leg_scan_enabled = true;
    let now = w.clock.now();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    let mut snap = w.fa.borrow().snapshots.get("0xaaa").cloned().unwrap();
    snap.last_substantial_tick_at = Some(now - 44_000.0);
    snap.last_tick_at = Some(now - 100_000.0); // substantial takes precedence
    w.fa.snapshot("0xaaa", snap);
    w.fa.factors(
        "0xaaa",
        &[
            ("profitPercent", FactorValueLike::Num(30.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
        ],
    );
    w.engine.scan_stalled_sell_legs();
    assert!(w.engine.get_holding("0xaaa").is_some(), "44s <= 45s preScan");
    w.clock.advance(1001.0);
    w.engine.scan_stalled_sell_legs();
    assert!(w.engine.get_holding("0xaaa").is_none());
}

#[test]
fn scan_burst_cooldown_release_and_sell() {
    // burstCooldown config lives on strategy pack definition
    let def = json!({
        "buyLegs": [{"condition": "tokenAgeSec >= 3"}],
        "sellLegs": [default_sell_leg()],
        "burstCooldown": {"check1Sec": 15, "check1MinAbsorbBnb": 0.1, "check2ConfirmSec": 8, "check2Sec": 30, "check2MinAbsorbBnb": 0.05}
    });
    let pack = json!({"id": "pack-bc", "name": "bc", "version": 1, "definition": def});
    let mut w = World::virtual_default();
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    w.engine.start().unwrap();
    let now = w.clock.now();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w.fa.borrow_mut().burst_views.insert(
        "0xaaa".into(),
        richer_core::fa_pure_monitors::BurstCooldownView {
            t0_ms: now - 16_000.0,
            crew_size: 5,
            crew_bnb: 1.0,
            w1_bnb: 0.05,
            w2_bnb: 0.01,
            w2_so_far_bnb: 0.01,
            last_abs1_ms: None,
            last_abs2_ms: None,
        },
    );
    w.fa.factors(
        "0xaaa",
        &[
            ("profitPercent", FactorValueLike::Num(30.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
        ],
    );
    w.engine.scan_burst_cooldown();
    assert!(w.engine.get_holding("0xaaa").is_none());
    assert!(w.logger.contains("burst承接冷盘(15s承接0.05<0.1B)"));

    // release path clears burst cooldown without selling
    let mut w2 = World::virtual_default();
    let def2 = json!({
        "buyLegs": [{"condition": "tokenAgeSec >= 3"}],
        "sellLegs": [default_sell_leg()],
        "burstCooldown": {"check1Sec": 15, "check1MinAbsorbBnb": 0.1, "check2ConfirmSec": 8, "check2Sec": 30, "check2MinAbsorbBnb": 0.05}
    });
    let pack2 = json!({"id": "pack-bc", "name": "bc", "version": 1, "definition": def2});
    w2.init(pack2, json!({"tradeAmount": 0.1})).unwrap();
    w2.engine.start().unwrap();
    let now2 = w2.clock.now();
    w2.seed_holding("0xbbb", "BBB", 1.0, 2.0);
    w2.fa.borrow_mut().burst_views.insert(
        "0xbbb".into(),
        richer_core::fa_pure_monitors::BurstCooldownView {
            t0_ms: now2 - 31_000.0,
            crew_size: 5,
            crew_bnb: 1.0,
            w1_bnb: 0.5,
            w2_bnb: 0.2,
            w2_so_far_bnb: 0.2,
            last_abs1_ms: None,
            last_abs2_ms: None,
        },
    );
    w2.engine.scan_burst_cooldown();
    assert!(w2.engine.get_holding("0xbbb").is_some());
    assert!(w2.fa.borrow().cleared_burst.contains(&"0xbbb".to_string()));
}

#[test]
fn handle_graduation_idempotent_and_live_alert() {
    let mut w = simple_started();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w.fa.factors(
        "0xaaa",
        &[
            ("profitPercent", FactorValueLike::Num(30.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
            ("graduationProgress", FactorValueLike::Num(1.0)),
        ],
    );
    let info = GraduationInfo {
        token: "0xaaa".into(),
        funds_bnb: Some(15.0),
        quote_token: Some("0xquote".into()),
        dex_pool: Some("0xpool".into()),
        quote: None,
        platform: None,
        ..GraduationInfo::default()
    };
    w.engine.handle_graduation(&info);
    assert_eq!(w.fa.borrow().graduations.len(), 1);
    assert_eq!(w.fa.borrow().graduations[0].0.as_deref(), Some("0xaaa"));
    assert!(w.engine.get_holding("0xaaa").is_none());
    assert!(w.engine.graduation_sold_tokens.contains("0xaaa"));
    let trades_after = w.trades.0.borrow().inserted.len();
    // re-dispatch is idempotent
    w.engine.handle_graduation(&info);
    assert_eq!(w.trades.0.borrow().inserted.len(), trades_after);
    // non-bought token: noteGraduation still recorded, no sell
    let info2 = GraduationInfo {
        token: "0xbbb".into(),
        funds_bnb: Some(15.0),
        ..GraduationInfo::default()
    };
    w.engine.handle_graduation(&info2);
    assert_eq!(w.fa.borrow().graduations.len(), 3);
    assert!(w.trades.0.borrow().inserted.len() == trades_after);
}

#[test]
fn handle_graduation_live_alerts_and_arms_external_instead_of_sell() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        with_external: true,
        ..WorldOpts::default()
    });
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({"tradeAmount": 0.1, "fourmemeWs": {"externalMarket": {"enabled": true}}})).unwrap();
    w.engine.start().unwrap();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    let info = GraduationInfo {
        token: "0xaaa".into(),
        funds_bnb: Some(15.0),
        quote_token: Some("0xQuote".into()),
        dex_pool: Some("0xPool".into()),
        quote: None,
        platform: None,
        ..GraduationInfo::default()
    };
    w.engine.handle_graduation(&info);
    // live does not auto-sell; alerts and arms external watch
    assert!(w.engine.get_holding("0xaaa").is_some());
    assert_eq!(w.alerts.borrow().len(), 1);
    assert_eq!(w.alerts.borrow()[0].0, "🎓 持仓代币毕业（需人工处置）");
    assert!(w.engine.external_managed_tokens.contains("0xaaa"));
    assert!(w.external.0.borrow().watching.contains("0xaaa"));
}

#[test]
fn graduation_sell_failure_does_not_mark_idempotent_set() {
    let mut w = simple_started();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    w.trades.0.borrow_mut().fail_insert = Some("trade boom".into());
    w.fa.factors(
        "0xaaa",
        &[("profitPercent", FactorValueLike::Num(30.0)), ("currentPrice", FactorValueLike::Num(2.6))],
    );
    let out = w.engine.emit_graduation_sell("0xaaa", Some(15.0));
    assert!(!out.success);
    assert!(!w.engine.graduation_sold_tokens.contains("0xaaa"));
    // PM succeeded before trade save failed → position consumed; retry reports no holding
    w.trades.0.borrow_mut().fail_insert = None;
    let out2 = w.engine.emit_graduation_sell("0xaaa", Some(15.0));
    assert!(!out2.success);
    assert_eq!(out2.reason.as_deref(), Some("无持仓"));
    assert!(!w.engine.graduation_sold_tokens.contains("0xaaa"));
}
