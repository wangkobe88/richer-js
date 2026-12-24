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
    assert!(!trade.success);
    assert!(trade.is_virtual_trade);
    assert_eq!(trade.created_at_ms, 1_700_000_000_000.0);
    assert_eq!(trade.executed_at_ms, None);
    let row = trade.to_database_format();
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
    assert!(trade.success);
    assert_eq!(trade.executed_at_ms, Some(1_700_000_005_000.0));
    trade.mark_as_success(&FixedClock(1_700_000_009_000.0));
    assert_eq!(trade.executed_at_ms, Some(1_700_000_005_000.0));
    trade.mark_as_failed("boom");
    assert_eq!(trade.trade_status, json!("failed"));
    assert!(!trade.success);
    assert_eq!(trade.error_message, json!("boom"));

    // non-finite/absent createdAt → clock now
    let data = json!({"tradeDirection": "sell", "tradeStatus": "success", "success": null, "isVirtualTrade": false});
    let trade = Trade::from_js(&data, &ids, &FixedClock(42.0));
    assert_eq!(trade.id, "uuid-2");
    assert_eq!(trade.created_at_ms, 42.0);
    assert!(!trade.success); // null ?? false
    assert!(!trade.is_virtual_trade);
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
    let mut sig = TradeSignal::from_js(&data, &ids, &clock);
    assert_eq!(sig.id, "uuid-1");
    assert_eq!(sig.chain, json!("bsc"));
    assert_eq!(sig.action, json!("observe")); // action "" falsy → signalType.toLowerCase()
    assert_eq!(sig.confidence, Value::Null);
    assert!(!sig.executed);
    assert_eq!(sig.created_at_ms, 5000.0);
    assert_eq!(sig.gmgn_security_raw_data, Value::Null);
    let row = sig.to_database_format();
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
    assert!(sig.executed);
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

    let db = exp.to_database_format();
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
    rs.start_round(1000.0);
    rs.record_signal(&json!({"a": 1}));
    rs.record_signal_execution(&json!({"b": 2}));
    let data = rs.get_round_data();
    assert_eq!(data["startedAt"], json!(1000.0));
    assert_eq!(data["signals"].as_array().unwrap().len(), 1);
    assert_eq!(data["executions"].as_array().unwrap().len(), 1);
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
    assert_eq!(pm.events().len(), 1); // portfolio_created (+ tracker snapshot_created is separate)
    assert_eq!(pm.events()[0].0, "portfolio_created");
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
    assert_eq!(pm.tracker().get_snapshots(&id).len(), 1);
    let snap = pm.get_snapshot(&id, &FixedClock(900.0)).unwrap();
    assert_eq!(snap.total_value.value_of(), "20");
    assert_eq!(snap.timestamp_ms, 900.0);
    assert_eq!(snap.to_json()["cashBalance"], json!("10"));
    assert_eq!(pm.tracker().get_snapshots(&id).len(), 2);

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
