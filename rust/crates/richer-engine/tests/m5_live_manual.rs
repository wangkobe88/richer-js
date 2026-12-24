//! M5 manual trade queue (`manual_trade_requests`; traders-live §4.8.9).

mod m5_orchestration_support;

use m5_orchestration_support::*;
use richer_engine::r#abstract::lifecycle::EngineMode;
use richer_engine::support::executors::ManualTradeRoutes;
use richer_engine::traits::iso_from_ms;
use serde_json::{json, Value};
use std::sync::Arc;

fn now_iso(w: &World) -> String {
    iso_from_ms(w.clock.now())
}

fn req(
    id: &str,
    token: &str,
    direction: &str,
    amount_bnb: Option<f64>,
    sell_pct: Option<f64>,
    cards: Option<i64>,
    status: &str,
    requested_at: &str,
) -> Value {
    json!({
        "id": id,
        "experiment_id": "exp-1",
        "token_address": token,
        "direction": direction,
        "amount_bnb": amount_bnb.map(|v| json!(v)).unwrap_or(Value::Null),
        "sell_pct": sell_pct.map(|v| json!(v)).unwrap_or(Value::Null),
        "cards": cards.map(|v| json!(v)).unwrap_or(Value::Null),
        "status": status,
        "requested_at": requested_at
    })
}

fn snap(_addr: &str, symbol: &str, price_bnb: f64) -> richer_engine::r#abstract::lifecycle::FaTokenSnapshot {
    richer_engine::r#abstract::lifecycle::FaTokenSnapshot {
        last_tick_at: Some(1_700_000_000_000.0),
        last_substantial_tick_at: Some(1_700_000_000_000.0),
        graduated: false,
        last_funds_bnb: 0.0,
        current_price_bnb: price_bnb,
        platform: Some("fourmeme".into()),
        symbol: Some(symbol.into()),
        total_supply: 1e9,
        creator_address: None,
        quote_token: None,
        tick_count: 1,
    }
}

fn virtual_world(with_collector: bool, extra: Value) -> World {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Virtual,
        with_collector,
        ..WorldOpts::default()
    });
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    let mut cfg = serde_json::Map::new();
    cfg.insert("tradeAmount".into(), json!(0.1));
    if let Some(m) = extra.as_object() {
        for (k, v) in m {
            cfg.insert(k.clone(), v.clone());
        }
    }
    w.init(pack, Value::Object(cfg)).unwrap();
    w.engine.start().unwrap();
    w
}

fn live_world(extra: Value) -> World {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    let mut cfg = serde_json::Map::new();
    cfg.insert("tradeAmount".into(), json!(0.1));
    if let Some(m) = extra.as_object() {
        for (k, v) in m {
            cfg.insert(k.clone(), v.clone());
        }
    }
    w.init(pack, Value::Object(cfg)).unwrap();
    w.alerts.borrow_mut().clear();
    w.engine.start().unwrap();
    w
}

#[test]
fn consume_expires_stale_pending_and_crashed_executing_with_cas_and_logs() {
    let w0 = virtual_world(false, json!({}));
    let now = w0.clock.now();
    let stale = iso_from_ms(now - 700_000.0);
    let mut w = w0;
    w.manual.push_request(req("r1", "0xaaa", "buy", Some(0.1), None, None, "pending", &stale));
    w.manual.push_request(req("r2", "0xbbb", "sell", None, Some(1.0), None, "executing", &stale));
    // fresh executing → skipped (not expired, not pending)
    w.manual.push_request(req("r3", "0xccc", "buy", Some(0.1), None, None, "executing", &now_iso(&w)));
    // fresh pending → processed (no FA price → failed)
    w.manual.push_request(req("r4", "0xddd", "buy", Some(0.1), None, None, "pending", &now_iso(&w)));
    w.engine.consume_manual_trades().unwrap();

    let r1 = w.manual.request("r1").unwrap();
    assert_eq!(r1["status"], "expired");
    assert_eq!(r1["error"], "排队超时未执行（>10min）");
    assert_eq!(r1["executed_at"], now_iso(&w));
    let r2 = w.manual.request("r2").unwrap();
    assert_eq!(r2["status"], "failed");
    assert_eq!(r2["error"], "执行中断（引擎进程崩溃残留）");
    assert_eq!(w.manual.request("r3").unwrap()["status"], "executing");
    let r4 = w.manual.request("r4").unwrap();
    assert_eq!(r4["status"], "failed");
    assert_eq!(
        r4["error"],
        "FA 无该 token 价格状态（引擎未见过该票），手工买拒绝：L1 预成交锚缺失"
    );
    assert!(w.logger.contains("手工交易命令滞留清理 | buy 0xaaa → expired"));
    assert!(w.logger.contains("手工交易命令滞留清理 | sell 0xbbb → failed"));
    assert!(!w.logger.contains("滞留清理 | buy 0xccc"));
    assert!(w.logger.contains("❌ 手工买失败 | 0xddd FA 无该 token 价格状态（引擎未见过该票），手工买拒绝：L1 预成交锚缺失"));
    let calls = w.manual.0.lock().unwrap().claim_calls.clone();
    assert_eq!(calls, vec!["r4".to_string()]);
    // query shape recorded
    let list_calls = w.manual.0.lock().unwrap().list_calls.clone();
    assert_eq!(list_calls[0].0, "exp-1");
    assert_eq!(list_calls[0].1, vec!["pending".to_string(), "executing".to_string()]);
    assert_eq!(list_calls[0].2, 10);
}

#[test]
fn ttl_boundary_is_strictly_greater_than_ten_minutes() {
    let w0 = virtual_world(false, json!({}));
    let now = w0.clock.now();
    let mut w = w0;
    let boundary = iso_from_ms(now - 600_000.0);
    let past = iso_from_ms(now - 600_001.0);
    // compensate sub-ms ISO truncation: 600_000 exactly is NOT expired
    w.manual.push_request(req("req-at", "0xaaa", "buy", Some(0.1), None, None, "pending", &boundary));
    w.manual.push_request(req("req-past", "0xaaa", "buy", Some(0.1), None, None, "pending", &past));
    w.engine.consume_manual_trades().unwrap();
    assert_eq!(w.manual.request("req-at").unwrap()["status"], "failed"); // processed (price miss), not expired
    assert_eq!(w.manual.request("req-past").unwrap()["status"], "expired");
    assert!(w
        .manual
        .0
        .lock()
        .unwrap()
        .claim_calls
        .contains(&"req-at".to_string()));
    assert!(!w
        .manual
        .0
        .lock()
        .unwrap()
        .claim_calls
        .contains(&"req-past".to_string()));
}

#[test]
fn process_mutual_exclusion_and_cas_claim_failure_leave_pending() {
    let mut w = virtual_world(true, json!({}));
    w.seed_token("0xaaa", "SYM", "monitoring", None, None);
    w.fa.factors("0xaaa", &[("currentPrice", FactorValueLike::Num(2.0))]);
    let now = now_iso(&w);
    // mutual exclusion: buying token
    w.manual.push_request(req("r-busy", "0xaaa", "buy", Some(0.1), None, None, "pending", &now));
    w.engine.buying_tokens.insert("0xaaa".into());
    w.engine.consume_manual_trades().unwrap();
    assert_eq!(w.manual.request("r-busy").unwrap()["status"], "pending");
    assert!(w.manual.0.lock().unwrap().claim_calls.is_empty());
    // selling token
    w.engine.buying_tokens.clear();
    w.engine.selling_tokens.insert("0xaaa".into());
    w.engine.consume_manual_trades().unwrap();
    assert_eq!(w.manual.request("r-busy").unwrap()["status"], "pending");
    assert!(w.manual.0.lock().unwrap().claim_calls.is_empty());
    // CAS claim lost (another process won)
    w.engine.selling_tokens.clear();
    w.manual.0.lock().unwrap().claim_result_override = Some(false);
    w.engine.consume_manual_trades().unwrap();
    assert_eq!(w.manual.request("r-busy").unwrap()["status"], "pending");
    assert!(w.manual.0.lock().unwrap().finalize_calls.is_empty());
    assert!(w.signals.0.borrow().rows.is_empty());
}

#[test]
fn process_claim_error_is_treated_as_not_claimed() {
    let mut w = virtual_world(true, json!({}));
    w.seed_token("0xaaa", "SYM", "monitoring", None, None);
    w.fa.factors("0xaaa", &[("currentPrice", FactorValueLike::Num(2.0))]);
    let now = now_iso(&w);
    w.manual.push_request(req("r-e", "0xaaa", "buy", Some(0.1), None, None, "pending", &now));
    w.manual.0.lock().unwrap().fail_claim = Some("claim db down".into());
    w.engine.consume_manual_trades().unwrap();
    assert_eq!(w.manual.request("r-e").unwrap()["status"], "pending");
    assert!(w.manual.0.lock().unwrap().finalize_calls.is_empty());
}

#[test]
fn query_error_propagates_and_interval_logs_consumption_error() {
    let mut w = virtual_world(false, json!({}));
    w.manual.0.lock().unwrap().fail_list = Some("db down".into());
    let err = w.engine.consume_manual_trades().unwrap_err();
    assert_eq!(err, "手工交易队列查询失败: db down");
    // interval callback logs 手工交易消费异常
    w.advance_and_fire(2000.0);
    assert!(w.logger.contains("手工交易消费异常: 手工交易队列查询失败: db down"));
}

#[test]
fn buy_gates_price_fallback_and_token_not_in_pool() {
    // no price → fail before signal row
    let mut w = virtual_world(true, json!({}));
    w.seed_token("0xaaa", "SYM", "monitoring", None, None);
    let now = now_iso(&w);
    w.manual.push_request(req("r1", "0xaaa", "buy", Some(0.1), None, None, "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    assert_eq!(
        w.manual.request("r1").unwrap()["error"],
        "FA 无该 token 价格状态（引擎未见过该票），手工买拒绝：L1 预成交锚缺失"
    );
    assert!(w.signals.0.borrow().rows.is_empty());

    // price from FA state fallback: currentPriceBnb 0.005 * bnbUsd 600 = 3.0
    let mut w = virtual_world(true, json!({}));
    w.seed_token("0xaaa", "SYM", "monitoring", None, None);
    w.fa.snapshot("0xaaa", snap("0xaaa", "SYM", 0.005));
    let now = now_iso(&w);
    w.manual.push_request(req("r2", "0xaaa", "buy", Some(0.1), None, None, "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    let row = w.manual.request("r2").unwrap();
    assert_eq!(row["status"], "success", "{row}");
    let sig = w.signals.0.borrow().rows.values().next().unwrap().clone();
    assert_eq!(sig["metadata"]["price"], 3.0);

    // token not in pool (but FA has price) → pool gate fail
    let mut w = virtual_world(true, json!({}));
    w.fa.factors("0xbbb", &[("currentPrice", FactorValueLike::Num(2.0))]);
    let now = now_iso(&w);
    w.manual.push_request(req("r3", "0xbbb", "buy", Some(0.1), None, None, "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    assert_eq!(
        w.manual.request("r3").unwrap()["error"],
        "token 不在本实验监控池，手工买拒绝（买后状态无法推进）"
    );
    assert!(w.signals.0.borrow().rows.is_empty());

    // factor price wins over state fallback
    let mut w = virtual_world(true, json!({}));
    w.seed_token("0xaaa", "SYM", "monitoring", None, None);
    w.fa.snapshot("0xaaa", snap("0xaaa", "SYM", 10.0));
    w.fa.factors("0xaaa", &[("currentPrice", FactorValueLike::Num(2.0))]);
    let now = now_iso(&w);
    w.manual.push_request(req("r4", "0xaaa", "buy", Some(0.1), None, None, "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    let sig = w.signals.0.borrow().rows.values().next().unwrap().clone();
    assert_eq!(sig["metadata"]["price"], 2.0);
}

#[test]
fn manual_buy_cards_path_success_chain_signal_trade_and_request_result() {
    let mut w = virtual_world(true, json!({"positionManagement": {"perCardBNB": 0.05}}));
    w.seed_token("0xaaa", "SYM", "monitoring", None, None);
    w.fa.snapshot("0xaaa", snap("0xaaa", "SYM", 0.005));
    w.fa.factors("0xaaa", &[("currentPrice", FactorValueLike::Num(2.0))]);
    let now = now_iso(&w);
    w.manual.push_request(req("req-cards", "0xaaa", "buy", None, None, Some(2), "pending", &now));
    w.engine.consume_manual_trades().unwrap();

    let row = w.manual.request("req-cards").unwrap();
    assert_eq!(row["status"], "success", "{row}");
    assert_eq!(row["executed_at"], now_iso(&w));
    assert!(row["result"]["tradeId"].is_string());
    assert_eq!(row["result"]["txHash"], Value::Null);
    assert_eq!(row["result"]["qtySold"], Value::Null);
    assert_eq!(row["result"]["bnbReceived"], Value::Null);
    assert_eq!(row["result"]["priceUsd"], Value::Null);

    // signal row shape
    let signals = w.signals.0.borrow();
    let sig_row = signals.rows.values().next().unwrap().clone();
    assert_eq!(sig_row["action"], "buy");
    assert_eq!(sig_row["signal_type"], "BUY");
    assert_eq!(sig_row["reason"], "手动买入 2卡");
    assert_eq!(sig_row["executed"], true);
    assert_eq!(sig_row["metadata"]["isManualTrade"], true);
    assert_eq!(sig_row["metadata"]["manualRequestId"], "req-cards");
    assert_eq!(sig_row["metadata"]["cards"], 2);
    assert_eq!(sig_row["metadata"]["price"], 2.0);
    assert_eq!(sig_row["metadata"]["strategyId"], Value::Null);
    assert_eq!(sig_row["metadata"]["strategyName"], "手工交易");
    assert_eq!(sig_row["metadata"]["execution_status"], "executed");
    drop(signals);

    // trade row + PM + card ledger + FA/state/tokenPool
    let trades = w.trades.0.borrow();
    assert_eq!(trades.inserted.len(), 1);
    assert_eq!(trades.inserted[0]["trade_direction"], "buy");
    drop(trades);
    assert_eq!(w.engine.token_cards.get("0xaaa"), Some(&2));
    assert_eq!(w.engine.get_token("0xaaa").unwrap().status, "bought");
    assert_eq!(w.engine.get_token("0xaaa").unwrap().buy_price, Some(2.0));
    let buy_state = w.fa.borrow().buy_states.get("0xaaa").cloned().unwrap();
    assert_eq!(buy_state.buy_price_usd, Some(2.0));
    assert_eq!(buy_state.buy_price_bnb, Some(0.005));
    assert!(w.fa.borrow().bought_point_type.get("0xaaa") == Some(&None));
    assert!(w
        .tokens
        .0
        .borrow()
        .status_writes
        .contains(&("0xaaa".to_string(), "bought".to_string())));
    assert!(w.engine.buying_tokens.is_empty());
    assert!(w.logger.contains("✅ 手工买成交 | SYM tx=undefined"));
}

#[test]
fn manual_buy_amount_bnb_path_and_cards_disabled_rejection() {
    let mut w = virtual_world(true, json!({"positionManagement": {"perCardBNB": 0.05}}));
    w.seed_token("0xaaa", "SYM", "monitoring", None, None);
    w.fa.factors("0xaaa", &[("currentPrice", FactorValueLike::Num(2.0))]);
    let now = now_iso(&w);
    w.manual.push_request(req("req-amt", "0xaaa", "buy", Some(0.2), None, None, "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    let row = w.manual.request("req-amt").unwrap();
    assert_eq!(row["status"], "success", "{row}");
    let signals = w.signals.0.borrow();
    let sig_row = signals.rows.values().next().unwrap().clone();
    assert_eq!(sig_row["reason"], "手动买入（显式金额）");
    assert_eq!(sig_row["metadata"]["cards"], Value::Null);
    assert_eq!(sig_row["confidence"], 0.9);
    drop(signals);
    assert!(w.engine.token_cards.get("0xaaa").is_none());
    // input amount 0.2 BNB not perCard
    let trades = w.trades.0.borrow();
    assert_eq!(trades.inserted[0]["input_amount"], "0.2");
    drop(trades);

    // cards rejected when card mechanism disabled
    let mut w = virtual_world(true, json!({}));
    w.seed_token("0xaaa", "SYM", "monitoring", None, None);
    w.fa.factors("0xaaa", &[("currentPrice", FactorValueLike::Num(2.0))]);
    let now = now_iso(&w);
    w.manual.push_request(req("req-nocards", "0xaaa", "buy", None, None, Some(1), "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    assert_eq!(
        w.manual.request("req-nocards").unwrap()["error"],
        "卡牌机制未启用（positionManagement.perCardBNB 缺失），cards 手工买拒绝"
    );
    assert!(w.signals.0.borrow().rows.is_empty());
}

#[test]
fn manual_sell_virtual_no_price_reject_and_success_shape() {
    // virtual no price → reject before signal save
    let mut w = virtual_world(true, json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    let mut s0 = w.fa.borrow().snapshots.get("0xaaa").cloned().unwrap();
    s0.current_price_bnb = 0.0;
    w.fa.snapshot("0xaaa", s0);
    let now = now_iso(&w);
    w.manual.push_request(req("rs0", "0xaaa", "sell", None, Some(1.0), None, "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    assert_eq!(
        w.manual.request("rs0").unwrap()["error"],
        "virtual 无有效价格（断流/FA 无状态），手工卖拒绝：0 价卖出记 0 所得=脏数据"
    );
    assert!(w.signals.0.borrow().rows.is_empty());

    // virtual normal sell at factor price
    let mut w = virtual_world(true, json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    w.fa.factors("0xaaa", &[("currentPrice", FactorValueLike::Num(3.0))]);
    let now = now_iso(&w);
    w.manual.push_request(req("rs1", "0xaaa", "sell", None, Some(1.0), None, "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    let row = w.manual.request("rs1").unwrap();
    assert_eq!(row["status"], "success", "{row}");
    assert_eq!(row["result"]["priceUsd"], Value::Null);
    assert_eq!(row["result"]["qtySold"], Value::Null);
    assert_eq!(row["result"]["bnbReceived"], Value::Null);
    let signals = w.signals.0.borrow();
    let sig_row = signals.rows.values().next().unwrap().clone();
    assert_eq!(sig_row["action"], "sell");
    assert_eq!(sig_row["signal_type"], "SELL");
    assert_eq!(sig_row["reason"], "手动卖出 100% 余仓");
    assert_eq!(sig_row["metadata"]["price"], 3.0);
    assert_eq!(sig_row["executed"], true);
    drop(signals);
    assert!(w.engine.get_holding("0xaaa").is_none());
    assert_eq!(w.trades.0.borrow().inserted.len(), 1);
    assert!(w.logger.contains("✅ 手工卖成交 | SYM tx=undefined"));
}

#[test]
fn manual_sell_cards_sizing_partial_and_full_close_card_trade() {
    // cards path: soldN=min(cards,tokenCards), partial ratio, cardTrade absolute
    let mut w = virtual_world(true, json!({"positionManagement": {"perCardBNB": 0.05}}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    w.engine.token_cards.insert("0xaaa".into(), 3);
    w.fa.factors("0xaaa", &[("currentPrice", FactorValueLike::Num(3.0))]);
    let now = now_iso(&w);
    w.manual.push_request(req("rc1", "0xaaa", "sell", None, None, Some(2), "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    let row = w.manual.request("rc1").unwrap();
    assert_eq!(row["status"], "success", "{row}");
    let signals = w.signals.0.borrow();
    let sig_row = signals.rows.values().next().unwrap().clone();
    assert_eq!(sig_row["reason"], "手动卖出 2卡（余卡 3）");
    assert_eq!(sig_row["metadata"]["execution_status"], "executed");
    drop(signals);
    assert_eq!(w.engine.token_cards.get("0xaaa"), Some(&1));
    let pos = w.engine.get_holding("0xaaa").unwrap();
    assert!((pos.amount.to_number() - 1.0 / 3.0).abs() < 1e-9);
    let trades = w.trades.0.borrow();
    assert_eq!(
        trades.inserted[0]["metadata"]["cardTrade"],
        json!({"cards": 2, "before": 3, "after": 1})
    );
    drop(trades);

    // zero card ledger → reject
    let mut w = virtual_world(true, json!({"positionManagement": {"perCardBNB": 0.05}}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    w.fa.factors("0xaaa", &[("currentPrice", FactorValueLike::Num(3.0))]);
    let now = now_iso(&w);
    w.manual.push_request(req("rc0", "0xaaa", "sell", None, None, Some(1), "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    assert_eq!(
        w.manual.request("rc0").unwrap()["error"],
        "卡账本为 0（无卡可卖），cards 手工卖拒绝"
    );

    // non-cards full sell with cards enabled → explicit cardTrade after=0
    let mut w = virtual_world(true, json!({"positionManagement": {"perCardBNB": 0.05}}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    w.engine.token_cards.insert("0xaaa".into(), 2);
    w.fa.factors("0xaaa", &[("currentPrice", FactorValueLike::Num(3.0))]);
    let now = now_iso(&w);
    w.manual.push_request(req("rc-full", "0xaaa", "sell", None, Some(1.0), None, "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    let trades = w.trades.0.borrow();
    assert_eq!(
        trades.inserted[0]["metadata"]["cardTrade"],
        json!({"cards": 2, "before": 2, "after": 0})
    );
    drop(trades);
    assert!(w.engine.token_cards.get("0xaaa").is_none());
    assert!(w.engine.get_holding("0xaaa").is_none());

    // non-cards partial sell with cards enabled → no cardTrade, cards untouched
    let mut w = virtual_world(true, json!({"positionManagement": {"perCardBNB": 0.05}}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    w.engine.token_cards.insert("0xaaa".into(), 2);
    w.fa.factors("0xaaa", &[("currentPrice", FactorValueLike::Num(3.0))]);
    let now = now_iso(&w);
    w.manual.push_request(req("rc-part", "0xaaa", "sell", None, Some(0.5), None, "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    let trades = w.trades.0.borrow();
    assert!(trades.inserted[0]["metadata"].get("cardTrade").is_none());
    drop(trades);
    assert_eq!(w.engine.token_cards.get("0xaaa"), Some(&2));

    // cards disabled → reject
    let mut w = virtual_world(true, json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    w.fa.factors("0xaaa", &[("currentPrice", FactorValueLike::Num(3.0))]);
    let now = now_iso(&w);
    w.manual.push_request(req("rc-dis", "0xaaa", "sell", None, None, Some(1), "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    assert_eq!(
        w.manual.request("rc-dis").unwrap()["error"],
        "卡牌机制未启用（positionManagement.perCardBNB 缺失），cards 手工卖拒绝"
    );
}

#[test]
fn manual_sell_live_allows_zero_price_and_routes_graduated_pcs() {
    // live zero price allowed (emergency exit), platform trader used
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    let mut s0 = w.fa.borrow().snapshots.get("0xaaa").cloned().unwrap();
    s0.current_price_bnb = 0.0;
    w.fa.snapshot("0xaaa", s0);
    let now = now_iso(&w);
    w.manual.push_request(req("rl1", "0xaaa", "sell", None, Some(1.0), None, "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    let row = w.manual.request("rl1").unwrap();
    assert_eq!(row["status"], "success", "{row}");
    assert_eq!(row["result"]["priceUsd"], 30.0); // 0.1 BNB * 300 / 1
    assert_eq!(row["result"]["bnbReceived"], 0.1);
    assert_eq!(row["result"]["qtySold"], 1.0);
    assert_eq!(w.live.lock().unwrap().sell_calls("fourmeme").len(), 1);
    let signals = w.signals.0.borrow();
    let sig_row = signals.rows.values().next().unwrap().clone();
    assert_eq!(sig_row["metadata"]["price"], 0);
    assert_eq!(sig_row["metadata"]["isManualTrade"], true);
    drop(signals);
    assert!(w.engine.get_holding("0xaaa").is_none());

    // live graduated → PCS routing (ManualTrade log + PCS sell call)
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    let mut s = w.fa.borrow().snapshots.get("0xaaa").cloned().unwrap();
    s.graduated = true;
    s.quote_token = Some("0xQuoteA".into());
    w.fa.snapshot("0xaaa", s);
    let now = now_iso(&w);
    w.manual.push_request(req("rl2", "0xaaa", "sell", None, Some(1.0), None, "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    let row = w.manual.request("rl2").unwrap();
    assert_eq!(row["status"], "success", "{row}");
    assert!(w.logger.contains("毕业票手工卖路由 PCS V2 外盘 | SYM"));
    // four-arg _executeSell with traderOverride: no automatic PCS route log path
    assert!(!w.logger.contains("毕业票自动卖路由 PCS V2 外盘"));
    let hub = w.live.lock().unwrap();
    assert!(hub.sell_calls("fourmeme").is_empty());
    assert_eq!(hub.sell_calls("pancakeswap-v2").len(), 1);
}

#[test]
fn locks_refresh_mirror_failure_keeps_old_and_manual_bypasses_locks() {
    let mut w = virtual_world(true, json!({}));
    w.seed_token("0xaaa", "SYM", "monitoring", None, None);
    w.fa.snapshot("0xaaa", snap("0xaaa", "SYM", 0.005));
    w.manual.set_locks("exp-1", "manual_sell_locked", &["0xlock"]);
    w.manual.set_locks("exp-1", "manual_buy_locked", &["0xaaa"]);
    // manual buy bypasses manual_buy_locked
    let now = now_iso(&w);
    w.manual.push_request(req("rb1", "0xaaa", "buy", Some(0.1), None, None, "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    assert_eq!(w.manual.request("rb1").unwrap()["status"], "success");
    assert!(w.engine.manual_buy_locks.contains("0xaaa"));
    assert!(w.engine.manual_sell_locks.contains("0xlock"));

    // refresh failures keep previous mirrors and log exact messages
    w.manual
        .0
        .lock()
        .unwrap()
        .fail_locks
        .insert("exp-1|manual_sell_locked".into(), "sell db".into());
    w.manual
        .0
        .lock()
        .unwrap()
        .fail_locks
        .insert("exp-1|manual_buy_locked".into(), "buy db".into());
    w.engine.consume_manual_trades().unwrap();
    assert_eq!(
        w.logger.messages().iter().filter(|m| m.as_str() == "停止卖出锁刷新失败（保留旧镜像继续消费）: 停止卖出锁查询失败: sell db").count(),
        1
    );
    assert_eq!(
        w.logger.messages().iter().filter(|m| m.as_str() == "禁止买入锁刷新失败（保留旧镜像继续消费）: 禁止买入锁查询失败: buy db").count(),
        1
    );
    assert!(w.engine.manual_sell_locks.contains("0xlock"));
    assert!(w.engine.manual_buy_locks.contains("0xaaa"));

    // manual sell bypasses manual_sell_locked
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    w.manual.set_locks("exp-1", "manual_sell_locked", &["0xaaa"]);
    let now = now_iso(&w);
    w.manual.push_request(req("rs-lock", "0xaaa", "sell", None, Some(1.0), None, "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    assert_eq!(w.manual.request("rs-lock").unwrap()["status"], "success");
    assert!(w.engine.manual_sell_locks.contains("0xaaa"));
}

#[test]
fn interval_fires_manual_trade_consumer_and_finalize_error_is_ignored_without_aborting_batch() {
    let mut w = virtual_world(true, json!({}));
    w.seed_token("0xaaa", "SYM", "monitoring", None, None);
    w.fa.factors("0xaaa", &[("currentPrice", FactorValueLike::Num(2.0))]);
    let now = now_iso(&w);
    w.manual.push_request(req("ri1", "0xaaa", "buy", Some(0.1), None, None, "pending", &now));
    w.advance_and_fire(2000.0);
    assert_eq!(w.manual.request("ri1").unwrap()["status"], "success");

    // JS `.update()` error is ignored (no throw): both pending rows are attempted
    // in the same batch, finalize errors are swallowed, no consumer exception log.
    let mut w = virtual_world(true, json!({}));
    w.seed_token("0xaaa", "SYM", "monitoring", None, None);
    w.fa.factors("0xaaa", &[("currentPrice", FactorValueLike::Num(2.0))]);
    let now = now_iso(&w);
    w.manual.push_request(req("ri2", "0xaaa", "buy", Some(0.1), None, None, "pending", &now));
    w.manual.push_request(req("ri3", "0xaaa", "buy", Some(0.2), None, None, "pending", &now));
    w.manual.0.lock().unwrap().fail_finalize = Some("finalize boom".into());
    w.engine.consume_manual_trades().unwrap();
    {
        let st = w.manual.0.lock().unwrap();
        let ids: Vec<&str> = st.finalize_calls.iter().map(|(id, _)| id.as_str()).collect();
        assert_eq!(ids, vec!["ri2", "ri3"]);
    }
    assert_eq!(w.manual.request("ri2").unwrap()["status"], "executing");
    assert_eq!(w.manual.request("ri3").unwrap()["status"], "executing");
    assert!(!w.logger.contains("手工交易消费异常"));

    let mut w = virtual_world(true, json!({}));
    w.seed_token("0xaaa", "SYM", "monitoring", None, None);
    w.fa.factors("0xaaa", &[("currentPrice", FactorValueLike::Num(2.0))]);
    let now = now_iso(&w);
    w.manual.push_request(req("ri4", "0xaaa", "buy", Some(0.1), None, None, "pending", &now));
    w.manual.0.lock().unwrap().fail_finalize = Some("finalize boom".into());
    w.advance_and_fire(2000.0);
    assert!(!w.logger.contains("手工交易消费异常"));
}

#[test]
fn save_manual_signal_failure_fails_command_and_releases_buying_token() {
    let mut w = virtual_world(true, json!({}));
    w.seed_token("0xaaa", "SYM", "monitoring", None, None);
    w.fa.factors("0xaaa", &[("currentPrice", FactorValueLike::Num(2.0))]);
    w.signals.0.borrow_mut().fail_insert_remaining = 1;
    let now = now_iso(&w);
    w.manual.push_request(req("rfail", "0xaaa", "buy", Some(0.1), None, None, "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    let row = w.manual.request("rfail").unwrap();
    assert_eq!(row["status"], "failed");
    assert_eq!(row["error"], "保存交易信号失败: insert boom");
    assert!(w.engine.buying_tokens.is_empty());
    assert!(w.trades.0.borrow().inserted.is_empty());
    assert!(w.logger.contains("❌ 手工买失败 | SYM 保存交易信号失败: insert boom"));
}

#[test]
fn w5_routes_inserted_request_is_consumed_by_engine_on_shared_store_contract() {
    let token = format!("0x{}", "a".repeat(40));
    let mut w = virtual_world(true, json!({}));
    w.seed_token(&token, "SYM", "monitoring", None, None);
    w.fa.factors(&token, &[("currentPrice", FactorValueLike::Num(2.0))]);
    {
        let mut st = w.manual.0.lock().unwrap();
        st.experiments.insert(
            "exp-1".into(),
            json!({"id": "exp-1", "experiment_name": "E", "trading_mode": "virtual", "status": "running"}),
        );
        st.tokens.insert("exp-1".into(), vec![token.clone()]);
    }
    let routes = ManualTradeRoutes::new(Arc::new(w.manual.clone()));
    let resp = routes.post_manual_trade(
        "exp-1",
        &json!({"tokenAddress": token, "direction": "buy", "amountBnb": 0.1}),
    );
    assert_eq!(resp.status, 201, "{:?}", resp.body);
    assert_eq!(resp.body["success"], true);
    assert_eq!(resp.body["warning"], Value::Null);
    let id = resp.body["data"]["id"].as_str().unwrap().to_string();
    assert_eq!(resp.body["data"]["status"], "pending");
    assert_eq!(resp.body["data"]["cards"], Value::Null);
    assert_eq!(resp.body["data"]["sell_pct"], Value::Null);
    // engine consumes the W5-written row through the same ManualTradeStore contract
    w.engine.consume_manual_trades().unwrap();
    let row = w.manual.request(&id).unwrap();
    assert_eq!(row["status"], "success", "{row}");
    assert_eq!(w.trades.0.borrow().inserted.len(), 1);
    assert_eq!(w.trades.0.borrow().inserted[0]["input_amount"], "0.1");
    let get = routes.get_manual_trades("exp-1");
    assert_eq!(get.status, 200);
    assert_eq!(get.body["data"][0]["id"], id.as_str());
    assert_eq!(get.body["data"][0]["status"], "success");
    assert_eq!(get.body["data"][0]["direction"], "buy");
    assert!(get.body["data"][0]["result"]["tradeId"].is_string());
    assert!(get.body["data"][0]["executed_at"].is_string());
}

#[test]
fn manual_trade_noop_when_engine_not_started_or_absent_store_is_loud() {
    // not started (_isStopped=true) → no-op guard
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Virtual,
        ..WorldOpts::default()
    });
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    let now = now_iso(&w);
    w.manual.push_request(req("rn1", "0xaaa", "buy", Some(0.1), None, None, "pending", &now));
    w.engine.consume_manual_trades().unwrap();
    assert_eq!(w.manual.request("rn1").unwrap()["status"], "pending");
    // running engine without injected store → loud fail (never silent no-op)
    w.engine.is_stopped = false;
    w.engine.ports.manual_store = None;
    assert_eq!(
        w.engine.consume_manual_trades().unwrap_err(),
        "手工交易消费失败: ManualTradeStore 未注入"
    );
    // live mode with no traders → no-op guard (before store check)
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    w.engine.is_stopped = false;
    assert!(w.engine.ports.manual_store.is_some());
    w.engine.consume_manual_trades().unwrap();
}

#[test]
fn requested_at_null_is_epoch_zero_and_expires_like_js_new_date_null() {
    let mut w = virtual_world(true, json!({}));
    w.seed_token("0xaaa", "SYM", "monitoring", None, None);
    w.fa.factors("0xaaa", &[("currentPrice", FactorValueLike::Num(2.0))]);
    let now = now_iso(&w);
    w.manual.push_request(req("rq-null", "0xaaa", "buy", Some(0.1), None, None, "pending", &now));
    {
        let mut st = w.manual.0.lock().unwrap();
        for r in st.requests.iter_mut() {
            if r.get("id").and_then(|v| v.as_str()) == Some("rq-null") {
                r.as_object_mut()
                    .unwrap()
                    .insert("requested_at".into(), Value::Null);
            }
        }
    }
    w.engine.consume_manual_trades().unwrap();
    let row = w.manual.request("rq-null").unwrap();
    assert_eq!(row["status"], "expired");
    assert_eq!(row["error"], "排队超时未执行（>10min）");
    assert!(w.manual.0.lock().unwrap().claim_calls.is_empty());
    assert!(w.signals.0.borrow().rows.is_empty());
    assert!(w.trades.0.borrow().inserted.is_empty());
}
