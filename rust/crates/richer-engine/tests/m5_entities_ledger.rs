//! M5 entities + PortfolioManager + card/round ledgers (zero DB/clock).

use std::cell::Cell;

use richer_core::decimal::{Decimal, DECIMAL20};
use richer_engine::entities::{Experiment, RoundSummary, Trade, TradeSignal};
use richer_engine::ledger::*;
use richer_engine::traits::{Clock, IdGenerator};
use serde_json::{json, Value};

struct FixedClock(f64);
impl Clock for FixedClock {
    fn now_ms(&self) -> f64 {
        self.0
    }
}

struct SeqIds {
    n: Cell<u64>,
}
impl SeqIds {
    fn new() -> Self {
        Self { n: Cell::new(1) }
    }
}
impl IdGenerator for SeqIds {
    fn uuid_v4(&self) -> String {
        let i = self.n.get();
        self.n.set(i + 1);
        format!("uuid-{}", i)
    }
    fn portfolio_id(&self, next_n: u64, now_ms: f64) -> String {
        format!("portfolio_{}_{}", next_n, now_ms)
    }
    fn trade_id(&self, now_ms: f64) -> String {
        format!("trade_{}_suffix", now_ms)
    }
    fn engine_id(&self, class: &str, now_ms: f64) -> String {
        format!("{}_{}", class, now_ms)
    }
}

fn dec(s: &str) -> Decimal {
    Decimal::from_str_default(s).unwrap()
}

#[test]
fn trade_entity_row_shape_truthy_zero_and_timestamps() {
    let ids = SeqIds::new();
    let clock = FixedClock(1_700_000_000_000.0);
    let data = json!({
        "experimentId": "exp-1",
        "tokenAddress": "0xt",
        "tokenSymbol": "TKN",
        "direction": "buy",
        "inputCurrency": "BNB",
        "outputCurrency": "TKN",
        "inputAmount": 0,
        "outputAmount": "0",
        "unitPrice": "",
        "metadata": {"timestamp": "2023-11-14T22:13:20.000Z"}
    });
    let mut trade = Trade::from_js(&data, &ids, &clock);
    assert_eq!(trade.id, "uuid-1");
    assert_eq!(trade.chain, json!("bsc"));
    assert_eq!(trade.trade_direction, json!("buy"));
    assert_eq!(trade.trade_status, json!("pending"));
    assert_eq!(trade.success, json!(false));
    assert_eq!(trade.is_virtual_trade, json!(true));
    assert_eq!(trade.created_at_ms, 1_700_000_000_000.0);
    assert_eq!(trade.executed_at_ms, None);
    let row = trade.to_database_format().unwrap();
    let keys: Vec<&String> = row.as_object().unwrap().keys().collect();
    assert_eq!(
        keys,
        vec![
            "id", "experiment_id", "signal_id", "token_address", "token_symbol", "token_id",
            "chain", "trade_direction", "trade_status", "input_currency", "output_currency",
            "input_amount", "output_amount", "unit_price", "success", "is_virtual_trade",
            "created_at", "executed_at", "metadata"
        ]
    );
    assert_eq!(row["input_amount"], Value::Null); // numeric 0 is falsy
    assert_eq!(row["output_amount"], json!("0")); // string "0" is truthy
    assert_eq!(row["unit_price"], Value::Null); // empty string
    assert_eq!(row["signal_id"], Value::Null);
    assert_eq!(row["created_at"], json!("2023-11-14T22:13:20.000Z"));
    assert_eq!(row["executed_at"], Value::Null);

    // markAsSuccess sets executedAt only once; markAsFailed
    trade.mark_as_success(&FixedClock(1_700_000_005_000.0));
    assert_eq!(trade.trade_status, json!("success"));
    assert_eq!(trade.success, json!(true));
    assert_eq!(trade.executed_at_ms, Some(1_700_000_005_000.0));
    trade.mark_as_success(&FixedClock(1_700_000_009_000.0));
    assert_eq!(trade.executed_at_ms, Some(1_700_000_005_000.0));
    trade.mark_as_failed("boom");
    assert_eq!(trade.trade_status, json!("failed"));
    assert_eq!(trade.success, json!(false));
    assert_eq!(trade.error_message, json!("boom"));

    // non-finite/absent createdAt → clock now
    let data = json!({"tradeDirection": "sell", "tradeStatus": "success", "success": null, "isVirtualTrade": false});
    let trade = Trade::from_js(&data, &ids, &FixedClock(42.0));
    assert_eq!(trade.id, "uuid-2");
    assert_eq!(trade.created_at_ms, 42.0);
    assert_eq!(trade.success, json!(false)); // null ?? false
    assert_eq!(trade.is_virtual_trade, json!(false));
    assert_eq!(trade.trade_direction, json!("sell"));
}

#[test]
fn trade_signal_entity_row_shape() {
    let ids = SeqIds::new();
    let clock = FixedClock(1000.0);
    let data = json!({
        "experimentId": "exp-1",
        "tokenAddress": "0xt",
        "tokenSymbol": "TKN",
        "signalType": "OBSERVE",
        "action": "",
        "confidence": null,
        "reason": "观察信号",
        "metadata": {"observation": {"index": 1}},
        "createdAt": "1970-01-01T00:00:05.000Z"
    });
    let mut sig = TradeSignal::from_js(&data, &ids, &clock).unwrap();
    assert_eq!(sig.id, "uuid-1");
    assert_eq!(sig.chain, json!("bsc"));
    assert_eq!(sig.action, json!("observe")); // action "" falsy → signalType.toLowerCase()
    assert_eq!(sig.confidence, Value::Null);
    assert_eq!(sig.executed, json!(false));
    assert_eq!(sig.created_at_ms, 5000.0);
    assert_eq!(sig.gmgn_security_raw_data, Value::Null);
    let row = sig.to_database_format().unwrap();
    let keys: Vec<&String> = row.as_object().unwrap().keys().collect();
    assert_eq!(
        keys,
        vec![
            "id", "experiment_id", "token_address", "token_symbol", "chain", "signal_type",
            "action", "confidence", "reason", "metadata", "gmgn_security_raw_data",
            "gmgn_token_info_raw_data", "executed", "created_at"
        ]
    );
    assert_eq!(row["created_at"], json!("1970-01-01T00:00:05.000Z"));
    assert_eq!(row["metadata"]["observation"]["index"], json!(1));

    sig.mark_as_executed(Some(&json!({"success": true, "trade": {"id": "t1"}})));
    assert_eq!(sig.executed, json!(true));
    assert_eq!(sig.metadata["tradeResult"]["success"], json!(true));
    assert_eq!(sig.metadata["tradeResult"]["trade"]["id"], json!("t1"));
    assert_eq!(sig.get_unique_key(), "exp-1_0xt_OBSERVE_5000");
}

#[test]
fn experiment_entity_db_shape_redaction_and_updates() {
    let ids = SeqIds::new();
    let clock = FixedClock(1000.0);
    let row = json!({
        "id": "exp-1",
        "experiment_name": "E",
        "experiment_description": "D",
        "status": "initializing",
        "config": {"wallet": {"address": "0xa", "privateKey": "secret"}, "x": 1},
        "stats": null,
        "trading_mode": "virtual",
        "strategy_type": "fourmeme_earlyreturn",
        "blockchain": "bsc",
        "kline_type": "1m",
        "started_at": null,
        "stopped_at": null,
        "created_at": "2023-11-14T22:13:20.000Z",
        "updated_at": null
    });
    let mut exp = Experiment::from_database_format(&row, &ids, &clock);
    assert_eq!(exp.id, "exp-1");
    assert_eq!(exp.strategy_type, "fourmeme_earlyreturn");
    // startedAt null → new Date() (clock)
    assert_eq!(exp.started_at_ms, 1000.0);
    assert_eq!(exp.stopped_at_ms, None);
    assert_eq!(exp.updated_at_ms, exp.created_at_ms);

    // toJSON redacts privateKey → hasPrivateKey true
    let j = exp.to_json(&clock);
    assert!(j["config"]["wallet"].get("privateKey").is_none());
    assert_eq!(j["config"]["wallet"]["hasPrivateKey"], json!(true));
    assert_eq!(j["config"]["x"], json!(1));
    assert_eq!(j["isRunning"], json!(false));

    exp.update_status("completed", &FixedClock(2000.0));
    assert_eq!(exp.status, "completed");
    assert_eq!(exp.stopped_at_ms, Some(2000.0));
    exp.update_status("running", &FixedClock(3000.0));
    assert_eq!(exp.status, "running");
    assert_eq!(exp.stopped_at_ms, Some(2000.0)); // unchanged by running
    exp.update_config(&json!({"y": 2}), &FixedClock(4000.0));
    assert_eq!(exp.config["y"], json!(2));
    assert_eq!(exp.updated_at_ms, 4000.0);
    exp.start(&FixedClock(5000.0));
    assert_eq!(exp.status, "running");
    assert_eq!(exp.started_at_ms, 5000.0);
    assert_eq!(exp.stopped_at_ms, None);
    exp.stop("stopped", &FixedClock(6000.0));
    assert_eq!(exp.stopped_at_ms, Some(6000.0));
    assert!(exp.is_completed());
    assert_eq!(exp.duration(&FixedClock(0.0)), 1000.0);

    let db = exp.to_database_format().unwrap();
    let keys: Vec<&String> = db.as_object().unwrap().keys().collect();
    assert_eq!(
        keys,
        vec![
            "id", "experiment_name", "experiment_description", "status", "config", "stats",
            "trading_mode", "strategy_type", "blockchain", "kline_type", "started_at",
            "stopped_at", "created_at", "updated_at"
        ]
    );
    assert_eq!(db["started_at"], json!("1970-01-01T00:00:05.000Z"));
    assert_eq!(db["stopped_at"], json!("1970-01-01T00:00:06.000Z"));
}

#[test]
fn round_summary_has_no_stats_properties() {
    let mut rs = RoundSummary::new("exp-1", "bsc");
    rs.start_round(2.0, 1000.0);
    rs.record_token_indicators(
        "0xa",
        "TOK",
        &json!({"type": "factor-based"}),
        &json!(0.5),
        &json!({}),
        1200.0,
    );
    rs.record_signal("0xa", &json!({"a": 1}));
    rs.record_signal_execution("0xa", &json!(true), None);
    let data = rs.get_round_data();
    assert_eq!(data["timestamp"], json!("1970-01-01T00:00:01.000Z"));
    assert_eq!(data["loopCount"], json!(2));
    assert_eq!(data["tokens"].as_array().unwrap().len(), 1);
    assert_eq!(data["tokens"][0]["signal"], json!({"a": 1}));
    assert_eq!(data["tokens"][0]["signalExecuted"], json!(true));
    assert_eq!(data["signalCount"], json!(1));
    // No totalSignals/buySignals/sellSignals/executedTrades fields (quirk parity)
    for k in ["totalSignals", "buySignals", "sellSignals", "executedTrades"] {
        assert!(data.get(k).is_none());
    }
}

#[test]
fn portfolio_manager_create_validate_events() {
    // validateConfig exact messages
    assert_eq!(PortfolioManager::validate_config(&json!(null)).unwrap_err(), "配置不能为空");
    assert_eq!(PortfolioManager::validate_config(&json!(0)).unwrap_err(), "配置不能为空");
    assert_eq!(PortfolioManager::validate_config(&json!("str")).unwrap_err(), "配置不能为空");
    assert_eq!(PortfolioManager::validate_config(&json!({})).unwrap_err(), "必须指定区块链");
    assert_eq!(PortfolioManager::validate_config(&json!([])).unwrap_err(), "必须指定区块链");
    assert!(PortfolioManager::validate_config(&json!({"blockchain": "bsc"})).is_ok());

    let mut pm = PortfolioManager::new();
    let ids = SeqIds::new();
    let clock = FixedClock(1000.0);
    let id = pm
        .create_portfolio(&dec("100"), &json!({"blockchain": "bsc"}), &ids, &clock)
        .unwrap();
    assert_eq!(id, "portfolio_1_1000");
    assert_eq!(pm.current_portfolio_id.as_deref(), Some(id.as_str()));
    let pf = pm.get_portfolio(&id).unwrap();
    assert_eq!(pf.cash_balance.value_of(), "100");
    assert_eq!(pf.total_value.value_of(), "100");
    assert_eq!(pf.stop_loss, json!(10));
    assert_eq!(pf.take_profit, json!(50));
    assert_eq!(pf.metadata["initialBalance"], json!("100"));
    assert_eq!(pf.metadata["createdAt"], json!(1000.0));
    // JSON projection lacks availableBalance/totalInvested/totalPnL/totalPnLPercentage
    let j = pf.to_json();
    for k in ["availableBalance", "totalInvested", "totalPnL", "totalPnLPercentage"] {
        assert!(j.get(k).is_none());
    }
    // JS: createSnapshot first → tracker snapshot_created forwarded, then portfolio_created
    assert_eq!(pm.events().len(), 2);
    assert_eq!(pm.events()[0].0, "snapshot_created");
    assert_eq!(pm.events()[1].0, "portfolio_created");
    // second id increments
    let id2 = pm
        .create_portfolio(&dec("50"), &json!({"blockchain": "bsc", "stopLoss": 5}), &ids, &clock)
        .unwrap();
    assert_eq!(id2, "portfolio_2_1000");
    assert_eq!(pm.get_portfolio(&id2).unwrap().stop_loss, json!(5));
    assert_eq!(pm.current_portfolio_id.as_deref(), Some(id.as_str()));
}

#[test]
fn portfolio_manager_execute_trade_buy_sell_fees_errors() {
    let mut pm = PortfolioManager::new();
    let ids = SeqIds::new();
    let clock = FixedClock(1000.0);
    let id = pm
        .create_portfolio(&dec("100"), &json!({"blockchain": "bsc"}), &ids, &clock)
        .unwrap();

    // buy 10 tokens @ 2 = 20 value, fee 0.005 → totalCost 20.1
    let out = pm
        .execute_trade(&id, "0xAbC", "buy", &dec("10"), &dec("2"), None, &clock, &ids)
        .unwrap();
    assert_eq!(out.trade.id, "trade_1000_suffix");
    assert!(out.trade.to_json().is_object());
    let pf = pm.get_portfolio(&id).unwrap();
    assert_eq!(pf.cash_balance.value_of(), "79.9");
    assert_eq!(pf.total_value.value_of(), "99.9");
    let pos = pf.positions.get("0xabc").unwrap();
    assert_eq!(pos.amount.value_of(), "10");
    assert_eq!(pos.average_price.value_of(), "2");
    assert_eq!(pos.current_price.value_of(), "2");
    assert_eq!(pos.value.value_of(), "20");
    assert_eq!(pos.blockchain, "bnb"); // N6 quirk
    assert_eq!(pos.trades, 1.0);
    assert_eq!(pos.token_symbol, "0xabc..."); // fallback first 8 chars + "..."
    // sell partial 4 @ 3 = 12, fee 0.06 → receive 11.94
    let out = pm
        .execute_trade(&id, "0xABC", "sell", &dec("4"), &dec("3"), None, &clock, &ids)
        .unwrap();
    assert_eq!(out.trade.token_address, "0xabc");
    let pf = pm.get_portfolio(&id).unwrap();
    assert_eq!(pf.cash_balance.value_of(), "91.84");
    let pos = pf.positions.get("0xabc").unwrap();
    assert_eq!(pos.amount.value_of(), "6");
    assert_eq!(pos.average_price.value_of(), "2"); // unchanged
    assert_eq!(pos.current_price.value_of(), "2"); // unchanged by sell
    assert_eq!(pos.value.value_of(), "12");
    assert_eq!(pos.trades, 2.0);
    assert_eq!(pf.total_value.value_of(), "103.84");

    // insufficient token sell: exact message
    let err = pm
        .execute_trade(&id, "0xabc", "sell", &dec("7"), &dec("3"), None, &clock, &ids)
        .unwrap_err();
    assert_eq!(
        err,
        "Insufficient token balance. Required: 7, Available: 6"
    );
    // failed trade recorded in-memory and tradeFailed event emitted
    let pf = pm.get_portfolio(&id).unwrap();
    assert_eq!(pf.trades.len(), 3);
    assert_eq!(pf.trades[2].status, "failed");
    assert_eq!(pf.trades[2].error.as_deref(), Some("Insufficient token balance. Required: 7, Available: 6"));
    let events = pm.events();
    // failed trade: recordTrade (lastUpdated) then tradeFailed event, no snapshot
    assert_eq!(events.last().unwrap().0, "tradeFailed");

    // buy existing position: average price weighted
    let _ = pm
        .execute_trade(&id, "0xabc", "buy", &dec("4"), &dec("4"), None, &clock, &ids)
        .unwrap();
    let pf = pm.get_portfolio(&id).unwrap();
    let pos = pf.positions.get("0xabc").unwrap();
    // totalAmount 10, costPrev = 6*2 + 4*4 = 28 → avg 2.8
    assert_eq!(pos.amount.value_of(), "10");
    assert_eq!(pos.average_price.value_of(), "2.8");
    assert_eq!(pos.current_price.value_of(), "4");
    assert_eq!(pos.total_buy_amount.as_ref().unwrap().value_of(), "14");
    assert_eq!(pos.total_buy_value.as_ref().unwrap().value_of(), "36");

    // full sell deletes position (exact Decimal zero)
    let pf_amt = pf.positions.get("0xabc").unwrap().amount.value_of();
    let amount = Decimal::from_str_default(&pf_amt).unwrap();
    let _ = pm
        .execute_trade(&id, "0xabc", "sell", &amount, &dec("4"), Some(0.0), &clock, &ids)
        .unwrap();
    assert!(pm.get_portfolio(&id).unwrap().positions.get("0xabc").is_none());

    // insufficient cash buy
    let err = pm
        .execute_trade(&id, "0xnew", "buy", &dec("100000"), &dec("2"), None, &clock, &ids)
        .unwrap_err();
    assert!(err.starts_with("Insufficient cash balance. Required: 201000, Available: "), "{err}");
    // missing portfolio
    let err = pm
        .execute_trade("nope", "0xabc", "buy", &dec("1"), &dec("1"), None, &clock, &ids)
        .unwrap_err();
    assert_eq!(err, "Portfolio nope not found");
    // fee 0 default (live path passes Some(0.0)): buy 1@10 → cash -10
    let before = Decimal::from_str_default(&pm.get_portfolio(&id).unwrap().cash_balance.value_of()).unwrap();
    let _ = pm
        .execute_trade(&id, "0xfee0", "buy", &dec("1"), &dec("10"), Some(0.0), &clock, &ids)
        .unwrap();
    let after = Decimal::from_str_default(&pm.get_portfolio(&id).unwrap().cash_balance.value_of()).unwrap();
    assert_eq!(before.minus(&after).value_of(), "10");
}

#[test]
fn portfolio_set_initial_positions_update_price_events_and_symbol_lookup() {
    let mut pm = PortfolioManager::with_options(
        vec![json!({"address": "0xAbC", "symbol": "TOK"})],
        "bsc",
    );
    let ids = SeqIds::new();
    let clock = FixedClock(500.0);
    let id = pm
        .create_portfolio(&dec("10"), &json!({"blockchain": "bsc"}), &ids, &clock)
        .unwrap();
    pm.set_initial_positions(
        &id,
        &[InitialPosition {
            token_address: "0xAbC".into(),
            amount: dec("5"),
            price: dec("1"),
            pnl: Some(json!({"x": 1})),
        }],
        &clock,
    )
    .unwrap();
    let pf = pm.get_portfolio(&id).unwrap();
    let pos = pf.positions.get("0xabc").unwrap();
    assert_eq!(pos.token_symbol, "TOK");
    assert_eq!(pos.blockchain, "bnb");
    assert_eq!(pos.trades, 0.0);
    assert_eq!(pos.total_cost.as_ref().unwrap().value_of(), "5");
    assert_eq!(pf.total_value.value_of(), "15");

    let mut prices = indexmap::IndexMap::new();
    prices.insert("0xabc".to_string(), dec("2"));
    pm.update_positions_value(&id, Some(&prices));
    let pf = pm.get_portfolio(&id).unwrap();
    assert_eq!(pf.positions.get("0xabc").unwrap().current_price.value_of(), "2");
    assert_eq!(pf.positions.get("0xabc").unwrap().value.value_of(), "10");
    assert_eq!(pf.total_value.value_of(), "20");

    // snapshot events from tracker (create_portfolio = 1; get_snapshot = 2)
    assert_eq!(pm.tracker().get_snapshots(&id, None, None, None).len(), 1);
    let snap = pm.get_snapshot(&id, &ids, &FixedClock(900.0)).unwrap();
    assert_eq!(snap.total_value.value_of(), "20");
    assert_eq!(snap.timestamp_ms, 900.0);
    assert_eq!(snap.to_json()["cashBalance"], json!("10"));
    assert_eq!(pm.tracker().get_snapshots(&id, None, None, None).len(), 2);

    // token symbol fallback: 8 chars + "..." for untracked address
    assert_eq!(PortfolioManager::token_symbol_from(&[], "0xabcdef0123"), "0xabcdef...");
    assert_eq!(PortfolioManager::token_symbol_from(&[], "short"), "short...");
    // get_token_blockchain always 'bnb'
    assert_eq!(PortfolioManager::get_token_blockchain("0xabc"), "bnb");
    assert_eq!(PortfolioManager::get_token_blockchain("nothex"), "bnb");
    // missing portfolio on set_initial_positions
    let err = pm.set_initial_positions("missing", &[], &clock).unwrap_err();
    assert_eq!(err, "Portfolio missing not found");
}

#[test]
fn card_ledger_sizing_and_replay() {
    // mechanism off → full sell, no cardTrade
    assert_eq!(sell_card_sizing(false, Some(&json!(2)), 3.0), (1.0, None));
    // strategy.cards null / tokenCards 0 → full sell
    assert_eq!(sell_card_sizing(true, Some(&Value::Null), 3.0), (1.0, None));
    assert_eq!(sell_card_sizing(true, Some(&json!(2)), 0.0), (1.0, None));
    // cards:2 of 3 → 2/3; after 1
    let (pct, ct) = sell_card_sizing(true, Some(&json!(2)), 3.0);
    assert_eq!(pct, 2.0 / 3.0);
    let ct = ct.unwrap();
    assert_eq!(ct, CardTrade { cards: 2.0, before: 3.0, after: 1.0 });
    // cards > tokenCards → all
    let (pct, ct) = sell_card_sizing(true, Some(&json!(5)), 3.0);
    assert_eq!(pct, 1.0);
    assert_eq!(ct.unwrap().cards, 3.0);
    // 'all'
    let (pct, ct) = sell_card_sizing(true, Some(&json!("all")), 4.0);
    assert_eq!(pct, 1.0);
    assert_eq!(ct.unwrap().after, 0.0);

    // buy_card_trade: disabled / manualAmountBnb not null → None
    assert!(buy_card_trade(false, None, None, 0.0).is_none());
    assert!(buy_card_trade(true, Some(&json!(0.3)), Some(&json!(2)), 0.0).is_none());
    assert_eq!(
        buy_card_trade(true, Some(&Value::Null), Some(&json!(2)), 1.0),
        Some(CardTrade { cards: 2.0, before: 1.0, after: 3.0 })
    );
    assert_eq!(
        buy_card_trade(true, None, None, 0.0),
        Some(CardTrade { cards: 1.0, before: 0.0, after: 1.0 })
    );

    let mut ledger = CardLedger::new();
    assert_eq!(ledger.get("0xA"), 0.0);
    ledger.set("0xA", 4.0);
    ledger.apply_sell_success("0xA", Some(&CardTrade { cards: 2.0, before: 4.0, after: 2.0 }), false);
    assert_eq!(ledger.get("0xA"), 2.0);
    ledger.apply_sell_success("0xA", Some(&CardTrade { cards: 2.0, before: 2.0, after: 0.0 }), true);
    assert_eq!(ledger.get("0xA"), 0.0);
    assert_eq!(ledger.len(), 0);
    // no cardTrade + fully closed deletes; partial preserves
    ledger.set("0xB", 2.0);
    ledger.apply_sell_success("0xB", None, false);
    assert_eq!(ledger.get("0xB"), 2.0);
    ledger.apply_sell_success("0xB", None, true);
    assert_eq!(ledger.get("0xB"), 0.0);
    // replay cardTrade.after (0 deletes; NaN/absent no-op)
    ledger.replay_after("0xC", Some(&json!({"after": 5})));
    assert_eq!(ledger.get("0xC"), 5.0);
    ledger.replay_after("0xC", Some(&json!({"after": 0})));
    assert_eq!(ledger.get("0xC"), 0.0);
    assert_eq!(ledger.len(), 0);
    ledger.replay_after("0xD", Some(&json!({"before": 1})));
    assert_eq!(ledger.len(), 0);
}

#[test]
fn round_ledger_leg_proceeds_decimal_and_clamp() {
    let mut rl = RoundLedger::new();
    rl.set_buy("0xA", 0.1, 1000.0);
    let e = rl.add_sell_leg("0xA", 0.1, 2000.0);
    assert_eq!(e.sell_usd_gross, 0.1);
    assert_eq!(e.leg_count, 1.0);
    let e = rl.add_sell_leg("0xA", 0.2, 3000.0);
    // Decimal addition avoids 0.1+0.2=0.30000000000000004
    assert_eq!(e.sell_usd_gross, 0.3);
    assert_eq!(e.leg_count, 2.0);
    let (rate, pnl) = rl.close_full("0xA").unwrap();
    // JS Number arithmetic: (0.3 - 0.1) / 0.1 * 100 = 199.99999999999997
    assert_eq!(rate, (0.3_f64 - 0.1) / 0.1 * 100.0);
    assert_eq!(pnl, 0.2);
    assert!(rl.get("0xA").is_none());
    assert!(rl.is_empty());
    // add_sell_leg on absent token creates entry with buyUsd 0, buyTime now
    let e = rl.add_sell_leg("0xB", 0.5, 7000.0);
    assert_eq!(e.buy_usd, 0.0);
    assert_eq!(e.buy_time, 7000.0);
    let (rate, _) = rl.close_full("0xB").unwrap();
    assert_eq!(rate, 0.0);

    // leg_proceeds_usd: bnbReceived>0 → Decimal(bnbReceived)*bnbUsd; else sellPrice*qty
    assert_eq!(leg_proceeds_usd(Some(0.1), 0.2, 999.0, 999.0), 0.02);
    assert_eq!(leg_proceeds_usd(Some(0.0), 300.0, 10.0, 0.5), 5.0);
    assert_eq!(leg_proceeds_usd(None, 300.0, 10.0, 0.5), 5.0);
    assert_eq!(leg_proceeds_usd(None, 300.0, 10.0, 0.0), 0.0);

    // clamp_sell_to_held: relative diff <= 1e-9 inclusive → clamp
    let held = dec("100");
    assert_eq!(clamp_sell_to_held(&held, &dec("100.0000001")).unwrap().value_of(), "100");
    assert!(clamp_sell_to_held(&held, &dec("100.0000002")).is_none());
    assert!(clamp_sell_to_held(&held, &dec("100")).is_none());
    assert!(clamp_sell_to_held(&dec("0"), &dec("1")).is_none());

    // update_cum_loss_total: profit finite * sell_pct; fallback compute when non-finite
    assert_eq!(update_cum_loss_total(0.0, Some(-10.0), 0.0, None, 0.5), -5.0);
    assert_eq!(update_cum_loss_total(-5.0, Some(-10.0), 0.0, None, 1.0), -15.0);
    // non-finite profit → compute (latest-buy)/buy*100 * pct
    assert_eq!(update_cum_loss_total(0.0, None, 0.9, Some(1.0), 1.0), (0.9_f64 - 1.0) / 1.0 * 100.0);
    assert_eq!(update_cum_loss_total(0.0, None, 0.0, Some(1.0), 1.0), 0.0);
    let _ = DECIMAL20;
}

// ───────────────────────────── B5 QA fixes ─────────────────────────────

struct MutClock(std::cell::Cell<f64>);
impl MutClock {
    fn new(v: f64) -> Self {
        Self(std::cell::Cell::new(v))
    }
    fn set(&self, v: f64) {
        self.0.set(v);
    }
}
impl Clock for MutClock {
    fn now_ms(&self) -> f64 {
        self.0.get()
    }
}

#[test]
fn b5_execute_trade_two_snapshots_events_forwarded_and_last_updated() {
    let mut pm = PortfolioManager::new();
    let ids = SeqIds::new();
    let clock = MutClock::new(1000.0);
    let id = pm
        .create_portfolio(&dec("100"), &json!({"blockchain": "bsc"}), &ids, &clock)
        .unwrap();
    assert_eq!(pm.tracker().get_snapshots(&id, None, None, None).len(), 1);
    // create: tracker snapshot_created forwarded before portfolio_created
    assert_eq!(pm.events()[0].0, "snapshot_created");
    assert_eq!(pm.events()[1].0, "portfolio_created");

    clock.set(2000.0);
    // fee 0.01 → 0.2% drop → value_changed (>0.1%) fires
    let out = pm
        .execute_trade(&id, "0xAbC", "buy", &dec("10"), &dec("2"), Some(0.01), &clock, &ids)
        .unwrap();
    assert_eq!(out.trade.timestamp_ms, 2000.0);
    assert_eq!(pm.get_portfolio(&id).unwrap().last_updated_ms, 2000.0);
    // two getSnapshot() calls → 2 new snapshots (total 3)
    let snaps = pm.tracker().get_snapshots(&id, None, None, None);
    assert_eq!(snaps.len(), 3);
    assert_eq!(out.portfolio.total_value.value_of(), "99.8");
    assert_eq!(out.portfolio.cash_balance.value_of(), "79.8");
    assert_ne!(snaps[1].id, snaps[2].id);
    assert_eq!(snaps[1].total_value_change.value_of(), "-0.2");
    assert_eq!(snaps[1].total_value_change_percent.value_of(), "-0.2");
    assert_eq!(snaps[2].total_value_change.value_of(), "0");
    // events: initial snapshot_created, portfolio_created, snapshot_created,
    // value_changed, tradeExecuted, snapshot_created
    let names: Vec<&str> = pm.events().iter().map(|(n, _)| n.as_str()).collect();
    assert_eq!(
        names,
        vec![
            "snapshot_created",
            "portfolio_created",
            "snapshot_created",
            "value_changed",
            "tradeExecuted",
            "snapshot_created",
        ]
    );
    // tradeExecuted event payload has the event snapshot
    let te = &pm.events()[4].1;
    assert_eq!(te["portfolio"]["cashBalance"], json!("79.8"));
    assert_eq!(te["portfolio"]["totalValue"], json!("99.8"));

    // failed trade: recordTrade updates lastUpdated but creates no snapshot
    clock.set(3000.0);
    let before_snaps = pm.tracker().get_snapshots(&id, None, None, None).len();
    let _ = pm
        .execute_trade(&id, "0xabc", "sell", &dec("999"), &dec("2"), None, &clock, &ids)
        .unwrap_err();
    assert_eq!(pm.get_portfolio(&id).unwrap().last_updated_ms, 3000.0);
    assert_eq!(pm.tracker().get_snapshots(&id, None, None, None).len(), before_snaps);
    let last_event = &pm.events().last().unwrap().0;
    assert_eq!(last_event, "tradeFailed");
}

#[test]
fn b5_tracker_backtest_timestamp_truthy_metadata_and_snapshot_shape() {
    let mut tracker = PortfolioTracker::for_portfolio_manager();
    let ids = SeqIds::new();
    let clock = FixedClock(3000.0);
    let mut positions = indexmap::IndexMap::new();
    positions.insert(
        "0xabc".to_string(),
        Position {
            token_address: "0xabc".into(),
            token_symbol: "TOK".into(),
            blockchain: "bnb".into(),
            amount: dec("5"),
            average_price: dec("1"),
            current_price: dec("2"),
            value: dec("5"),
            win_rate: 0.0,
            trades: 1.0,
            last_updated_ms: 100.0,
            total_cost: None,
            total_buy_amount: None,
            total_buy_value: None,
            initial_amount: None,
            initial_value: None,
            pnl: Value::Null,
        },
    );
    let s1 = tracker.create_snapshot(
        "p1",
        &positions,
        &dec("10"),
        &json!({"backtestTime": 555, "blockchain": "bsc", "walletAddress": "0xW"}),
        &clock,
        &ids,
    );
    assert_eq!(s1.timestamp_ms, 555.0);
    assert_eq!(s1.total_value.value_of(), "20");
    let j = s1.to_json();
    for k in [
        "id", "portfolioId", "timestamp", "totalValue", "totalValueChange",
        "totalValueChangePercent", "positions", "cashBalance", "blockchain",
        "performance", "metadata",
    ] {
        assert!(j.get(k).is_some(), "missing key {}", k);
    }
    assert!(j["positions"].is_array());
    assert_eq!(j["positions"][0]["currentPrice"], json!("2"));
    assert_eq!(j["positions"][0]["value"], json!("10"));
    assert_eq!(j["blockchain"], json!("bsc"));
    assert_eq!(j["metadata"]["walletAddress"], json!("0xW"));
    assert_eq!(j["metadata"]["blockchain"], json!("bsc"));
    assert_eq!(j["metadata"]["version"], json!("1.0.0"));
    assert_eq!(j["metadata"]["createdAt"], json!(555.0));
    assert_eq!(j["performance"]["winRate"], json!(0));

    // historicalTime fallback; backtestTime 0 is falsy
    let s2 = tracker.create_snapshot(
        "p1",
        &positions,
        &dec("10"),
        &json!({"backtestTime": 0, "historicalTime": 777}),
        &clock,
        &ids,
    );
    assert_eq!(s2.timestamp_ms, 777.0);
    assert_eq!(s2.total_value_change.value_of(), "0");
    // no historical → clock
    let s3 = tracker.create_snapshot("p1", &positions, &dec("10"), &json!({}), &clock, &ids);
    assert_eq!(s3.timestamp_ms, 3000.0);
    assert_eq!(s3.blockchain, "bnb");

    // maxSnapshots trim
    let mut small = PortfolioTracker::with_config(&json!({"maxSnapshots": 2, "persistenceEnabled": false}));
    for _ in 0..3 {
        small.create_snapshot("p", &positions, &dec("10"), &json!({}), &clock, &ids);
    }
    assert_eq!(small.get_snapshots("p", None, None, None).len(), 2);
    assert_eq!(small.get_snapshot_stats("p")["totalSnapshots"], json!(2));
    // filters / limit / sort
    assert_eq!(small.get_snapshots("p", Some(1), None, None).len(), 1);
    assert_eq!(small.get_snapshots("p", None, Some(3000.0), Some(3000.0)).len(), 2);
    let latest = small.get_latest_snapshot("p").unwrap();
    assert_eq!(latest.timestamp_ms, 3000.0);
}

#[test]
fn b5_update_positions_value_zero_price_not_overwritten_and_pnl_truthy() {
    let mut pm = PortfolioManager::new();
    let ids = SeqIds::new();
    let clock = FixedClock(500.0);
    let id = pm
        .create_portfolio(&dec("10"), &json!({"blockchain": "bsc"}), &ids, &clock)
        .unwrap();
    pm.set_initial_positions(
        &id,
        &[
            InitialPosition { token_address: "0xA".into(), amount: dec("2"), price: dec("1"), pnl: Some(json!(0)) },
            InitialPosition { token_address: "0xB".into(), amount: dec("1"), price: dec("1"), pnl: Some(json!("")) },
            InitialPosition { token_address: "0xC".into(), amount: dec("1"), price: dec("1"), pnl: Some(json!(false)) },
            InitialPosition { token_address: "0xD".into(), amount: dec("1"), price: dec("1"), pnl: Some(json!({"v": 1})) },
        ],
        &clock,
    )
    .unwrap();
    let pf = pm.get_portfolio(&id).unwrap();
    assert_eq!(pf.positions["0xa"].pnl, Value::Null); // pnl || null
    assert_eq!(pf.positions["0xb"].pnl, Value::Null);
    assert_eq!(pf.positions["0xc"].pnl, Value::Null);
    assert_eq!(pf.positions["0xd"].pnl, json!({"v": 1}));
    // price 0 / NaN must not overwrite currentPrice
    let mut prices = indexmap::IndexMap::new();
    prices.insert("0xa".to_string(), dec("0"));
    pm.update_positions_value(&id, Some(&prices));
    assert_eq!(pm.get_portfolio(&id).unwrap().positions["0xa"].current_price.value_of(), "1");
    // positive price overwrites
    let mut prices = indexmap::IndexMap::new();
    prices.insert("0xa".to_string(), dec("3"));
    pm.update_positions_value(&id, Some(&prices));
    assert_eq!(pm.get_portfolio(&id).unwrap().positions["0xa"].current_price.value_of(), "3");
    // Portfolio::to_json includes trades and status
    let j = pm.get_portfolio(&id).unwrap().to_json();
    assert!(j.get("trades").unwrap().is_array());
    assert_eq!(j["status"], json!("active"));
}

#[test]
fn b5_calculator_and_tracker_full_surface() {
    let calc = PortfolioCalculator::new();
    // price cache ttl
    calc.update_price_cache("0xa", &dec("2.5"), Some(100.0), 1000.0);
    assert_eq!(calc.get_price_from_cache("0xa", 1050.0).unwrap().value_of(), "2.5");
    assert!(calc.get_price_from_cache("0xa", 1200.0).is_none());
    // asset allocation
    let mut positions = indexmap::IndexMap::new();
    positions.insert(
        "0xa".to_string(),
        Position {
            token_address: "0xa".into(),
            token_symbol: "A".into(),
            blockchain: "bnb".into(),
            amount: dec("8"),
            average_price: dec("1"),
            current_price: dec("1"),
            value: dec("8"),
            win_rate: 0.0,
            trades: 1.0,
            last_updated_ms: 0.0,
            total_cost: None,
            total_buy_amount: None,
            total_buy_value: None,
            initial_amount: None,
            initial_value: None,
            pnl: Value::Null,
        },
    );
    positions.insert(
        "0xb".to_string(),
        Position {
            token_address: "0xb".into(),
            token_symbol: "B".into(),
            blockchain: "bnb".into(),
            amount: dec("2"),
            average_price: dec("1"),
            current_price: dec("1"),
            value: dec("2"),
            win_rate: 0.0,
            trades: 1.0,
            last_updated_ms: 0.0,
            total_cost: None,
            total_buy_amount: None,
            total_buy_value: None,
            initial_amount: None,
            initial_value: None,
            pnl: Value::Null,
        },
    );
    let alloc = calc.calculate_asset_allocation(&positions, &dec("10"), &json!({"0xa": 50}));
    assert_eq!(alloc.len(), 2);
    assert_eq!(alloc[0]["tokenAddress"], json!("0xa"));
    assert_eq!(alloc[0]["currentPercentage"], json!("80"));
    assert_eq!(alloc[0]["deviation"], json!("30"));
    assert_eq!(alloc[0]["action"], json!("sell"));
    assert_eq!(alloc[1]["action"], json!("sell"));
    // risk metrics variance / concentration / diversification
    let risk = calc.calculate_risk_metrics(&positions.values().cloned().collect::<Vec<_>>(), &[], &[]);
    assert_eq!(risk["positionCount"], json!(2));
    assert_eq!(risk["maxPositionSize"], json!("8"));
    // HHI = 0.8^2 + 0.2^2 = 0.68
    assert_eq!(risk["concentrationRisk"], json!("0.68"));
    // sharpe / sortino basics
    assert_eq!(calc.calculate_sharpe_ratio(&dec("10"), &dec("0"), None).value_of(), "0");
    assert_eq!(calc.calculate_sharpe_ratio(&dec("12"), &dec("2"), None).value_of(), "5");
    assert_eq!(
        calc.calculate_sortino_ratio(&[dec("0.1")], &dec("5"), None).value_of(),
        "999"
    );
    // immutable tracker methods + cleanup
    let mut tracker = PortfolioTracker::new();
    let ids = SeqIds::new();
    let clock = FixedClock(1000.0);
    for _ in 0..3 {
        tracker.create_snapshot("p", &positions, &dec("0"), &json!({}), &clock, &ids);
    }
    let list = tracker.get_snapshots("p", None, None, None);
    assert_eq!(list.len(), 3);
    let first_id = list[0].id.clone();
    assert!(tracker.delete_snapshot("p", &first_id));
    assert_eq!(tracker.get_snapshots("p", None, None, None).len(), 2);
    // cleanup cutoff = now - 1 day; snapshots at 1000 are older than 2 days before 5000? no: cutoff 1000 - 0 = 1000; use now=200000000
    assert_eq!(tracker.cleanup_snapshots("p", 1.0, 1000.0 + 2.0 * 86_400_000.0), 2);
    assert!(tracker.get_snapshots_in_range("p", 0.0, 9999.0).is_empty());
    assert_eq!(tracker.events().iter().filter(|(n, _)| n == "snapshot_created").count(), 3);
}

#[test]
fn b5_pm_management_surface_smoke() {
    use richer_engine::ledger::IPortfolioManager;
    let mut pm = PortfolioManager::new();
    let ids = SeqIds::new();
    let clock = FixedClock(1000.0);
    let id = pm
        .create_portfolio(&dec("100"), &json!({"blockchain": "bsc", "targetAllocation": {"0xa": 50}}), &ids, &clock)
        .unwrap();
    let _ = pm
        .execute_trade(&id, "0xa", "buy", &dec("5"), &dec("10"), None, &clock, &ids)
        .unwrap();
    // trait object dispatch works
    let dyn_pm: &mut dyn IPortfolioManager = &mut pm;
    assert_eq!(dyn_pm.get_positions(&id).len(), 1);
    let alloc = dyn_pm.get_asset_allocation(&id);
    assert_eq!(alloc.len(), 1);
    let metrics = dyn_pm.get_performance_metrics(&id, Some("allTime"), &clock);
    assert!(metrics.get("totalReturn").is_some());
    let risk = dyn_pm.get_risk_metrics(&id, &clock);
    assert_eq!(risk["positionCount"], json!(1));
    let stats = dyn_pm.get_portfolio_stats(&id, &clock).unwrap();
    assert_eq!(stats["positionCount"], json!(1));
    let report = dyn_pm.generate_report(&id, Some("monthly"), &clock).unwrap();
    assert_eq!(report["summary"]["portfolioId"], json!(id));
    assert!(dyn_pm.check_risk_limits(&id, &clock).get("withinLimits").is_some());
    let exported = dyn_pm.export_portfolio(&id, &clock).unwrap();
    let imported_id = dyn_pm.import_portfolio(&exported, &ids, &clock).unwrap();
    assert_ne!(imported_id, id);
    let backup = dyn_pm.backup(&clock);
    let restored = dyn_pm.restore(&backup, &ids, &clock).unwrap();
    assert!(restored >= 1);
    assert!(dyn_pm.get_portfolios().len() >= 2);
    // duplicate + archive + delete
    let dup = dyn_pm.duplicate_portfolio(&id, None, &ids, &clock).unwrap();
    assert!(dyn_pm.archive_portfolio(&dup, &clock));
    assert_eq!(dyn_pm.get_portfolio(&dup).unwrap().status, "archived");
    assert!(dyn_pm.delete_portfolio(&dup, 1000.0));
    // rebalance
    let recs = vec![json!({
        "tokenAddress": "0xa", "tokenSymbol": "A", "action": "buy",
        "currentPercentage": "45.5", "targetPercentage": "50",
        "deviation": "-4.5", "suggestedAmount": "1", "suggestedValue": "10", "priority": 4.5,
    })];
    let trade_ids = dyn_pm.execute_rebalance(&id, &recs, &ids, &clock);
    assert_eq!(trade_ids.len(), 1);
    // updatePosition separate 0.1% fee path
    let before_cash = dyn_pm.get_portfolio(&id).unwrap().cash_balance.value_of();
    dyn_pm.update_position(&id, "0xb", &dec("5"), &dec("2"), "buy", &ids, &clock).unwrap();
    let after_cash = dyn_pm.get_portfolio(&id).unwrap().cash_balance.value_of();
    assert_ne!(before_cash, after_cash);
    // delete missing / set current missing
    assert!(!dyn_pm.delete_portfolio("missing", 1000.0));
    assert_eq!(
        dyn_pm.set_current_portfolio("missing").unwrap_err(),
        "投资组合不存在: missing"
    );
}

// ───────────────────────────── B6 QA fixes ─────────────────────────────

#[test]
fn b6_experiment_dates_iso_stats_truthy_undefined() {
    let ids = SeqIds::new();
    let clock = FixedClock(1000.0);
    let exp = Experiment::from_js(&json!({"experimentName": "E"}), &ids, &clock);
    let j = exp.to_json(&clock);
    assert_eq!(j["startedAt"], json!("1970-01-01T00:00:01.000Z"));
    assert_eq!(j["createdAt"], json!("1970-01-01T00:00:01.000Z"));
    assert!(j.get("stoppedAt").is_none()); // undefined omitted
    assert!(j.get("tradingMode").is_none());
    assert!(j.get("experimentDescription").is_none());
    assert_eq!(j["stats"], Value::Null);

    // stats || null: 0/false/"" → null, truthy preserved
    let exp = Experiment::from_js(&json!({"experimentName": "E", "stats": 0}), &ids, &clock);
    assert_eq!(exp.to_json(&clock)["stats"], Value::Null);
    let exp = Experiment::from_js(&json!({"experimentName": "E", "stats": false}), &ids, &clock);
    assert_eq!(exp.to_json(&clock)["stats"], Value::Null);
    let exp = Experiment::from_js(&json!({"experimentName": "E", "stats": ""}), &ids, &clock);
    assert_eq!(exp.to_json(&clock)["stats"], Value::Null);
    let exp = Experiment::from_js(&json!({"experimentName": "E", "stats": {"a": 1}}), &ids, &clock);
    assert_eq!(exp.to_json(&clock)["stats"], json!({"a": 1}));

    // fromDatabaseFormat created_at null → epoch 0; stopped_at null → null
    let exp = Experiment::from_database_format(
        &json!({"id": "e", "experiment_name": "E", "created_at": null, "updated_at": null}),
        &ids,
        &FixedClock(777.0),
    );
    assert_eq!(exp.created_at_ms, 0.0);
    let j = exp.to_json(&FixedClock(777.0));
    assert_eq!(j["createdAt"], json!("1970-01-01T00:00:00.000Z"));
    assert_eq!(j["stoppedAt"], Value::Null);
    assert_eq!(j["startedAt"], json!("1970-01-01T00:00:00.777Z"));
    // undefined tradingMode/experimentDescription omitted from DB row too
    let db = exp.to_database_format().unwrap();
    assert!(db.get("trading_mode").is_none());
    assert!(db.get("experiment_description").is_none());
    assert_eq!(db["stopped_at"], Value::Null);
    // invalid date → RangeError on to_database_format
    let exp_bad = Experiment::from_js(&json!({"experimentName": "E", "createdAt": "bad"}), &ids, &clock);
    assert!(exp_bad.to_database_format().unwrap_err().contains("RangeError"));
    // validate
    let v = exp.validate();
    assert_eq!(v["valid"], json!(false));
    assert!(v["errors"].as_array().unwrap().iter().any(|e| e == "tradingMode is required"));
}

#[test]
fn b6_trade_truthy_undefined_dates() {
    let ids = SeqIds::new();
    let clock = FixedClock(1000.0);
    // success ?? false preserves raw 0/1/"yes"; isVirtualTrade preserves null/0/""
    let t = Trade::from_js(&json!({"success": 1, "isVirtualTrade": null}), &ids, &clock);
    assert_eq!(t.success, json!(1));
    assert_eq!(t.is_virtual_trade, Value::Null);
    let t = Trade::from_js(&json!({"success": "yes", "isVirtualTrade": 0}), &ids, &clock);
    assert_eq!(t.success, json!("yes"));
    assert_eq!(t.is_virtual_trade, json!(0));
    // metadata truthy non-object preserved
    let t = Trade::from_js(&json!({"metadata": [1, 2]}), &ids, &clock);
    assert_eq!(t.metadata, json!([1, 2]));
    // missing raw fields are undefined → omitted keys in to_database_format
    let t = Trade::from_js(&json!({"id": "t1"}), &ids, &clock);
    let row = t.to_database_format().unwrap();
    for k in ["experiment_id", "token_address", "token_symbol", "trade_direction", "input_currency", "output_currency"] {
        assert!(row.get(k).is_none(), "expected {} omitted", k);
    }
    assert_eq!(row["signal_id"], Value::Null);
    assert_eq!(row["token_id"], Value::Null);
    assert_eq!(row["created_at"], json!("1970-01-01T00:00:01.000Z"));
    // explicit null is kept (not undefined)
    let t = Trade::from_js(&json!({"id": "t1", "experimentId": null}), &ids, &clock);
    assert_eq!(t.to_database_format().unwrap()["experiment_id"], Value::Null);

    // fromDatabaseFormat created_at null → epoch 0; missing signal_type-like keys omitted
    let t = Trade::from_database_format(&json!({"id": "t2", "created_at": null}), &ids, &clock);
    assert_eq!(t.created_at_ms, 0.0);
    let row = t.to_database_format().unwrap();
    assert_eq!(row["created_at"], json!("1970-01-01T00:00:00.000Z"));
    assert!(row.get("experiment_id").is_none());
    assert_eq!(row["success"], json!(false));
    assert_eq!(row["is_virtual_trade"], json!(true));
    // invalid created_at / executed_at → RangeError
    let t = Trade::from_database_format(&json!({"id": "t3", "created_at": "bad"}), &ids, &clock);
    assert!(t.to_database_format().unwrap_err().contains("RangeError"));
    let t = Trade::from_database_format(
        &json!({"id": "t4", "created_at": "2020-01-01T00:00:00Z", "executed_at": "bad"}),
        &ids,
        &clock,
    );
    assert!(t.to_database_format().unwrap_err().contains("RangeError"));

    // toJSON includes aliases + date strings, validate errors
    let t = Trade::from_js(
        &json!({"id": "t5", "experimentId": "e", "tokenAddress": "a", "tokenSymbol": "s",
                "direction": "buy", "inputCurrency": "BNB", "outputCurrency": "s",
                "inputAmount": 1, "createdAt": "2020-01-01T00:00:00Z"}),
        &ids,
        &clock,
    );
    let j = t.to_json();
    assert_eq!(j["status"], json!("pending"));
    assert_eq!(j["direction"], json!("buy"));
    assert_eq!(j["timestamp"], json!("2020-01-01T00:00:00.000Z"));
    assert_eq!(t.validate()["valid"], json!(true));
}

#[test]
fn b6_trade_signal_executed_action_typeerror_and_mark_executed() {
    let ids = SeqIds::new();
    let clock = FixedClock(1000.0);
    // executed || false preserves raw truthy
    let sig = TradeSignal::from_js(&json!({"signalType": "BUY", "executed": 1}), &ids, &clock).unwrap();
    assert_eq!(sig.executed, json!(1));
    let sig = TradeSignal::from_js(&json!({"signalType": "BUY", "executed": "x"}), &ids, &clock).unwrap();
    assert_eq!(sig.executed, json!("x"));

    // non-string signalType with falsy action → TypeError
    let err = TradeSignal::from_js(&json!({"signalType": 123}), &ids, &clock).unwrap_err();
    assert_eq!(err, "TypeError: signalData.signalType?.toLowerCase is not a function");
    // null signalType → action undefined (omitted)
    let sig = TradeSignal::from_js(&json!({"signalType": null}), &ids, &clock).unwrap();
    assert!(sig.to_database_format().unwrap().get("action").is_none());
    // non-string signalType ignored when action truthy
    let sig = TradeSignal::from_js(&json!({"signalType": 123, "action": "hold"}), &ids, &clock).unwrap();
    assert_eq!(sig.action, json!("hold"));

    // metadata truthy non-object preserved
    let sig = TradeSignal::from_js(&json!({"signalType": "BUY", "metadata": [1]}), &ids, &clock).unwrap();
    assert_eq!(sig.metadata, json!([1]));

    // markAsExecuted: Some(null) is falsy → no metadata write
    let mut sig = TradeSignal::from_js(
        &json!({"experimentId": "e", "tokenAddress": "a", "tokenSymbol": "s", "signalType": "BUY"}),
        &ids,
        &clock,
    )
    .unwrap();
    sig.mark_as_executed(Some(&Value::Null));
    assert_eq!(sig.executed, json!(true));
    assert!(sig.metadata.get("tradeResult").is_none());
    // trade:0 → null (|| null)
    sig.mark_as_executed(Some(&json!({"success": true, "trade": 0})));
    assert_eq!(sig.metadata["tradeResult"], json!({"success": true, "trade": null}));
    // trade truthy preserved
    sig.mark_as_executed(Some(&json!({"success": 1, "trade": {"id": "t1"}})));
    assert_eq!(sig.metadata["tradeResult"], json!({"success": 1, "trade": {"id": "t1"}}));

    // fromDatabaseFormat created_at null → epoch 0; missing keys omitted
    let sig = TradeSignal::from_database_format(
        &json!({"id": "s", "created_at": null, "signal_type": "SELL"}),
        &ids,
        &clock,
    )
    .unwrap();
    assert_eq!(sig.created_at_ms, 0.0);
    assert_eq!(sig.action, json!("sell"));
    let row = sig.to_database_format().unwrap();
    assert_eq!(row["created_at"], json!("1970-01-01T00:00:00.000Z"));
    assert!(row.get("experiment_id").is_none());
    assert!(row.get("token_address").is_none());
    // invalid date → RangeError
    let sig = TradeSignal::from_js(&json!({"signalType": "BUY", "createdAt": "bad"}), &ids, &clock).unwrap();
    assert!(sig.to_database_format().unwrap_err().contains("RangeError"));
}

#[test]
fn b6_round_summary_initial_shape_methods() {
    let mut rs = RoundSummary::new("exp-1", "bsc");
    // initial roundData exact keys/order
    let keys: Vec<&String> = rs.round_data.keys().collect();
    assert_eq!(keys, vec!["timestamp", "loopCount", "tokens", "portfolio", "signals", "collectorStats"]);
    let init = rs.get_round_data();
    let ikeys: Vec<&String> = init.as_object().unwrap().keys().collect();
    assert_eq!(ikeys, vec!["timestamp", "loopCount", "tokens", "portfolio", "signalCount", "collectorStats"]);
    assert_eq!(init["timestamp"], Value::Null);
    assert_eq!(init["loopCount"], json!(0));
    assert_eq!(init["tokens"], json!([]));
    assert_eq!(init["portfolio"], Value::Null);
    assert_eq!(init["signalCount"], json!(0));
    assert_eq!(init["collectorStats"], Value::Null);

    rs.start_round(3.0, 1000.0);
    rs.record_collector_stats(&json!({"poolSize": 5}));
    rs.record_token_indicators(
        "0xa",
        "TOK",
        &json!({"type": "factor-based"}),
        &json!(0.5),
        &json!({"createdAt": 100, "firstPrice": 0.1}),
        2000.0,
    );
    rs.record_signal("0xa", &json!({"direction": "buy"}));
    rs.record_signal_execution("0xa", &json!(false), Some(&json!("rejected")));
    rs.record_position("0xa", &json!({"amount": 10}));
    rs.record_portfolio(&json!({"totalValue": 99}));
    let data = rs.get_round_data();
    let tok = &data["tokens"][0];
    let tkeys: Vec<&String> = tok.as_object().unwrap().keys().collect();
    assert_eq!(
        tkeys,
        vec![
            "address", "symbol", "platform", "indicators", "currentPrice", "firstPrice",
            "signal", "signalExecuted", "executionReason", "position", "createdAt",
            "addedAt", "status"
        ]
    );
    assert_eq!(tok["platform"], json!("fourmeme"));
    assert_eq!(tok["addedAt"], json!(2000.0));
    assert_eq!(tok["status"], json!("monitoring"));
    assert_eq!(tok["signal"], json!({"direction": "buy"}));
    assert_eq!(tok["signalExecuted"], json!(false));
    assert_eq!(tok["executionReason"], json!("rejected"));
    assert_eq!(tok["position"], json!({"amount": 10}));
    assert_eq!(data["loopCount"], json!(3));
    assert_eq!(data["signalCount"], json!(1));
    assert_eq!(data["portfolio"], json!({"totalValue": 99}));
    // record_token_indicators defaults: tokenInfo missing → platform fourmeme, firstPrice null, addedAt now, status monitoring
    rs.record_token_indicators("0xb", "B", &json!({}), &json!(1), &json!({}), 3000.0);
    let data = rs.get_round_data();
    let tok_b = &data["tokens"][1];
    assert_eq!(tok_b["platform"], json!("fourmeme"));
    assert_eq!(tok_b["firstPrice"], Value::Null);
    assert_eq!(tok_b["createdAt"], Value::Null);
    assert_eq!(tok_b["addedAt"], json!(3000.0));
    assert!(!rs.format_for_log().is_empty());
}
