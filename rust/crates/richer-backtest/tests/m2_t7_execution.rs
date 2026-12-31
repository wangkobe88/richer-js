//! M2-T7 ledger / rows / WriteBuffer / stats seam tests (zero DB/network).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use richer_backtest::backtest_exec::{
    calculate_buy_amount, BacktestExecution, ExecutionConfig, PointTypeCardQuota, TradeResult,
};
use richer_backtest::backtest_io::{
    decimal_from_f64, BufferedReplaySink, MemoryWriteSink,
};
use richer_backtest::determinism::{Clock, ClockError, ClockSite, IdGenerator, IdKind};
use richer_backtest::logging::RecordingLogger;
use richer_backtest::replay::ReplaySink;
use richer_core::decimal::DECIMAL20;
use richer_core::jsnum::JsValue;
use serde_json::{json, Value};

struct SiteClock {
    values: Mutex<HashMap<ClockSite, Vec<i64>>>,
    wildcard: i64,
}
impl SiteClock {
    fn new() -> Self {
        let mut m = HashMap::new();
        m.insert(ClockSite::ObservationOnly, vec![0; 10000]);
        Self {
            values: Mutex::new(m),
            wildcard: 777_000,
        }
    }
    fn with(self, site: ClockSite, vals: &[i64]) -> Self {
        self.values
            .lock()
            .unwrap()
            .insert(site, vals.to_vec());
        self
    }
}
impl Clock for SiteClock {
    fn now_ms(&self, site: ClockSite) -> Result<i64, ClockError> {
        if let Some(q) = self.values.lock().unwrap().get_mut(&site) {
            if let Some(v) = q.first().copied() {
                q.remove(0);
                return Ok(v);
            }
        }
        if site == ClockSite::ObservationOnly {
            return Ok(self.wildcard);
        }
        Err(ClockError(format!("no script for {}", site.name())))
    }
}

struct SeqIds {
    counts: Mutex<HashMap<IdKind, u64>>,
}
impl SeqIds {
    fn new() -> Self {
        Self {
            counts: Mutex::new(HashMap::new()),
        }
    }
    fn next(&self, kind: IdKind) -> String {
        let mut g = self.counts.lock().unwrap();
        let n = g.entry(kind).or_insert(0);
        *n += 1;
        format!("{}-{}", kind.name(), *n)
    }
}
impl IdGenerator for SeqIds {
    fn next_id(&self, kind: IdKind) -> Result<String, ClockError> {
        Ok(self.next(kind))
    }
    fn next_u64(&self, kind: IdKind) -> Result<u64, ClockError> {
        let mut g = self.counts.lock().unwrap();
        let n = g.entry(kind).or_insert(0);
        *n += 1;
        Ok(*n)
    }
}

fn exec(clock: Arc<SiteClock>, cards: bool) -> BacktestExecution {
    let ids = Arc::new(SeqIds::new());
    BacktestExecution::new(
        ExecutionConfig {
            experiment_id: "exp-1".into(),
            initial_balance: decimal_from_f64(100.0),
            cards_enabled: cards,
            per_card_bnb: 0.05,
            trade_amount: 0.1,
        },
        clock,
        ids,
    )
    .unwrap()
}

fn sink() -> BufferedReplaySink {
    let clock = Arc::new(SiteClock::new().with(
        ClockSite::TokenStatusUpdatedAt,
        &[5_000, 5_000, 5_001, 5_002, 5_003, 5_004, 5_005, 5_006, 5_007, 5_008],
    ));
    BufferedReplaySink::new(
        "exp-1",
        clock,
        Arc::new(RecordingLogger::new()),
        Arc::new(richer_backtest::runtime::NoopSleeper),
        false,
    )
}

#[test]
fn buy_partial_sell_full_close_probe_and_rows() {
    let clock = Arc::new(
        SiteClock::new()
            .with(ClockSite::TradeExecutedAt, &[1_000_000, 1_001_000, 1_002_000])
            .with(ClockSite::RoundLedgerBuyTimeFallback, &[2_000]),
    );
    let mut ex = exec(clock, false);
    let mut sk = sink();
    let meta = json!({
        "signalId": "sig1",
        "loopCount": 1,
        "timestamp": "1970-01-01T00:00:02.000Z",
        "factors": {"trendFactors": {"a": 1}},
    });
    let r: TradeResult = ex.execute_buy(
        "0xt",
        "T",
        0.5,
        Some("sig1"),
        None,
        &PointTypeCardQuota::default(),
        meta.clone(),
        Some(2000.0),
        &mut sk,
    );
    assert!(r.success, "{:?}", r);
    let row = sk.all_rows().into_iter().find(|(t, _)| t == "trades").unwrap().1;
    assert_eq!(row["input_amount"], "0.1");
    assert_eq!(row["output_amount"], "0.2");
    assert_eq!(row["unit_price"], "0.5");
    assert_eq!(row["created_at"], "1970-01-01T00:00:02.000Z");
    assert_eq!(row["executed_at"], "1970-01-01T00:16:40.000Z");
    assert_eq!(row["trade_direction"], "buy");
    assert_eq!(row["trade_status"], "success");
    assert_eq!(row["success"], true);
    assert_eq!(row["metadata"], meta);
    assert_eq!(ex.current_balance().value_of(), "99.8995");
    assert_eq!(ex.positions()[0].1.value_of(), "0.2");
    assert_eq!(ex.total_value().value_of(), "99.9995");

    // Partial sell 50% @ 0.25, metadata with sell fields.
    let meta2 = json!({
        "signalId": "sig2",
        "timestamp": "1970-01-01T00:00:07.000Z",
        "buyPrice": 0.5,
        "profitPercent": -50,
        "holdDuration": 5,
        "sellPercentage": 0.5,
    });
    let r2 = ex.execute_sell("0xt", "T", 0.25, 0.5, Some("sig2"), None, meta2, Some(7000.0), &mut sk);
    assert!(r2.success, "{:?}", r2);
    let rows: Vec<Value> = sk
        .all_rows()
        .into_iter()
        .filter(|(t, _)| t == "trades")
        .map(|(_, r)| r)
        .collect();
    let sell1 = &rows[1];
    assert_eq!(sell1["input_amount"], "0.1");
    assert_eq!(sell1["output_amount"], "0.025");
    assert_eq!(sell1["unit_price"], "0.25");
    assert_eq!(ex.current_balance().value_of(), "99.924375");
    assert_eq!(ex.positions()[0].1.value_of(), "0.1");
    assert_eq!(ex.total_value().value_of(), "99.974375");

    // Full close remainder at 0.25.
    let r3 = ex.execute_sell(
        "0xt",
        "T",
        0.25,
        1.0,
        Some("sig3"),
        None,
        json!({"signalId": "sig3", "timestamp": "1970-01-01T00:00:12.000Z", "sellPercentage": 1}),
        Some(12000.0),
        &mut sk,
    );
    assert!(r3.success, "{:?}", r3);
    assert!(r3.fully_closed);
    assert_eq!(r3.close_return, Some((-50.0, -0.05)));
    assert_eq!(ex.current_balance().value_of(), "99.94925");
    assert_eq!(ex.positions_len(), 0);
    assert_eq!(ex.total_value().value_of(), "99.94925");
}

#[test]
fn fee_boundary_failure_not_inserted() {
    let clock = Arc::new(SiteClock::new());
    let ids = Arc::new(SeqIds::new());
    let mut ex = BacktestExecution::new(
        ExecutionConfig {
            experiment_id: "exp-1".into(),
            initial_balance: decimal_from_f64(0.1),
            cards_enabled: false,
            per_card_bnb: 0.05,
            trade_amount: 0.1,
        },
        clock,
        ids,
    )
    .unwrap();
    let mut sk = sink();
    let r = ex.execute_buy(
        "0xt",
        "T",
        0.5,
        None,
        None,
        &PointTypeCardQuota::default(),
        json!({"timestamp": "1970-01-01T00:00:02.000Z"}),
        Some(2000.0),
        &mut sk,
    );
    assert!(!r.success);
    assert_eq!(
        r.reason.as_deref(),
        Some("Insufficient cash balance. Required: 0.1005, Available: 0.1")
    );
    assert!(sk.all_rows().is_empty());
}

#[test]
fn calculate_buy_amount_probes_and_card_ledger() {
    let bal = |x: f64| decimal_from_f64(x);
    assert_eq!(
        calculate_buy_amount(&bal(100.0), true, 0.05, 0.1, Some(&json!(4)), &PointTypeCardQuota::default())
            .to_number(),
        0.2
    );
    let q = PointTypeCardQuota {
        quota_type: Some("t".into()),
        ratio: 0.5,
        configured: true,
    };
    assert_eq!(
        calculate_buy_amount(&bal(100.0), true, 0.05, 0.1, Some(&json!(4)), &q).to_number(),
        0.1
    );
    assert_eq!(
        calculate_buy_amount(&bal(0.199999), true, 0.05, 0.1, Some(&json!(4)), &PointTypeCardQuota::default())
            .to_number(),
        0.0
    );
    assert_eq!(
        calculate_buy_amount(&bal(0.0999), false, 0.05, 0.1, None, &PointTypeCardQuota::default())
            .to_number(),
        0.0
    );
    assert_eq!(
        calculate_buy_amount(&bal(0.05), false, 0.05, 0.1, None, &q).to_number(),
        0.05
    );
    assert_eq!(
        calculate_buy_amount(&bal(0.0499), false, 0.05, 0.1, None, &q).to_number(),
        0.0
    );

    // Cards path: cardTrade metadata + ledger updates.
    let clock = Arc::new(SiteClock::new().with(
        ClockSite::TradeExecutedAt,
        &[10_000, 11_000],
    ));
    let mut ex = exec(clock, true);
    let mut sk = sink();
    let q2 = PointTypeCardQuota {
        quota_type: Some("pt".into()),
        ratio: 0.5,
        configured: true,
    };
    let r = ex.execute_buy(
        "0xa",
        "A",
        0.5,
        Some("s1"),
        Some(&json!(4)),
        &q2,
        json!({"timestamp": "1970-01-01T00:00:02.000Z"}),
        Some(2000.0),
        &mut sk,
    );
    assert!(r.success, "{:?}", r);
    assert_eq!(ex.cards.get("0xa"), 4.0);
    let row = sk.all_rows()[0].1.clone();
    assert_eq!(row["input_amount"], "0.1"); // perCard .05*4*.5
    assert_eq!(row["metadata"]["pointTypeCardQuota"], json!({"type":"pt","ratio":0.5,"legCards":4}));
    assert_eq!(row["metadata"]["cardTrade"]["cards"].as_f64(), Some(4.0));
    assert_eq!(row["metadata"]["cardTrade"]["before"].as_f64(), Some(0.0));
    assert_eq!(row["metadata"]["cardTrade"]["after"].as_f64(), Some(4.0));
    let r2 = ex.execute_buy(
        "0xa",
        "A",
        0.5,
        Some("s2"),
        Some(&json!(2)),
        &PointTypeCardQuota::default(),
        json!({"timestamp": "1970-01-01T00:00:03.000Z"}),
        Some(3000.0),
        &mut sk,
    );
    assert!(r2.success);
    assert_eq!(ex.cards.get("0xa"), 6.0);
}

#[test]
fn q_wb_off_updates_lost_and_direct_writes() {
    let clock = Arc::new(SiteClock::new().with(
        ClockSite::TokenStatusUpdatedAt,
        &[42_000],
    ));
    let mut sk = BufferedReplaySink::new(
        "exp-1",
        clock,
        Arc::new(RecordingLogger::new()),
        Arc::new(richer_backtest::runtime::NoopSleeper),
        false,
    );
    sk.add_signal_insert(json!({"id": "s1"}));
    sk.add_signal_update(json!("s1"), json!({"executed": true}));
    sk.add_token_status_update("0xt", "bought", "ignored");
    sk.record_portfolio_snapshot(json!({"snapshot_time": "x"}), true);
    assert_eq!(sk.signal_updates().len(), 0);
    let rows = sk.all_rows();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].0, "strategy_signals");
    assert_eq!(rows[1].0, "portfolio_snapshots");
    let tsu = sk.token_status_updates();
    assert_eq!(tsu.len(), 1);
    assert_eq!(tsu[0].3, "1970-01-01T00:00:42.000Z");
}

#[test]
fn write_buffer_flush_order_and_stats_write() {
    let clock = Arc::new(
        SiteClock::new()
            .with(
                ClockSite::TokenStatusUpdatedAt,
                &[10_000, 20_000, 30_000, 40_000],
            )
            .with(ClockSite::StatsCalculatedAt, &[99_000]),
    );
    let logger = Arc::new(RecordingLogger::new());
    let mut sk = BufferedReplaySink::new(
        "exp-1",
        clock,
        logger.clone(),
        Arc::new(richer_backtest::runtime::NoopSleeper),
        true,
    );
    sk.add_signal_insert(json!({"id":"s1","experiment_id":"exp-1","metadata":{"a":1}}));
    sk.add_trade_insert(json!({
        "id":"t1","experiment_id":"exp-1","token_address":"0xt","created_at":"1970-01-01T00:00:02.000Z",
        "executed_at":"1970-01-01T00:00:02.000Z","trade_status":"success","success":true,
        "trade_direction":"buy","input_amount":"0.1","output_amount":"0.2","unit_price":"0.5"
    }));
    sk.add_trade_insert(json!({
        "id":"t2","experiment_id":"exp-1","token_address":"0xt","created_at":"1970-01-01T00:00:03.000Z",
        "executed_at":"1970-01-01T00:00:03.000Z","trade_status":"success","success":true,
        "trade_direction":"sell","input_amount":"0.2","output_amount":"0.15","unit_price":"0.75"
    }));
    sk.add_signal_update(json!("s1"), json!({"executed": true, "metadata":{"execution_status":"executed"}}));
    sk.add_token_status_update("0xt", "bought", "");
    assert!(sk.pending_flush_count() > 0);
    sk.flush("exp-1").unwrap();
    assert_eq!(sk.pending_flush_count(), 0);
    let rows = sk.all_rows();
    let tables: Vec<&str> = rows.iter().map(|(t, _)| t.as_str()).collect();
    assert_eq!(tables[0], "strategy_signals");
    assert_eq!(tables.iter().filter(|t| **t == "trades").count(), 2);
    assert_eq!(sk.signal_updates().len(), 1);
    assert_eq!(sk.token_status_updates().len(), 1);
    assert_eq!(sk.token_status_updates()[0].3, "1970-01-01T00:00:10.000Z");

    let summary = sk.calculate_stats("exp-1").unwrap();
    assert_eq!(summary.token_count, 1);
    assert!((summary.bnb_change - 0.05).abs() < 1e-9, "{:?}", summary);
    // B6: full 9-key ExperimentStats JSON incl. calculatedAt; success log is
    // emitted once by the engine after write_stats succeeds, not here.
    for k in [
        "tokenCount", "profitCount", "lossCount", "winRate", "totalReturn",
        "bnbChange", "totalSpent", "totalReceived", "calculatedAt",
    ] {
        assert!(summary.stats_json.get(k).is_some(), "missing {k}: {}", summary.stats_json);
    }
    assert_eq!(summary.stats_json["calculatedAt"], "1970-01-01T00:01:39.000Z");
    let msgs: Vec<String> = logger.messages().into_iter().map(|(_, m)| m).collect();
    assert!(!msgs.iter().any(|m| m.contains("收益统计已写入")), "{:?}", msgs);
    sk.write_stats("exp-1", summary.stats_json.clone()).unwrap();
    assert_eq!(sk.stats_writes.len(), 1);

    // MemoryWriteSink direct insert/update sanity.
    let mem = MemoryWriteSink::new();
    use richer_backtest::write_buffer::WriteSink;
    mem.insert("trades", &[richer_backtest::js_json::parse_json("{\"id\":\"x\"}").unwrap()]).unwrap();
    assert_eq!(mem.store().lock().unwrap().inserts.len(), 1);
    let _ = (JsValue::Null, DECIMAL20);
}


#[test]
fn token_tax_fees_deducted_on_buy_and_sell_rows_and_pnl() {
    let clock = Arc::new(
        SiteClock::new()
            .with(ClockSite::TradeExecutedAt, &[1_000_000, 1_001_000])
            .with(ClockSite::RoundLedgerBuyTimeFallback, &[2_000]),
    );
    let mut ex = exec(clock, false);
    let mut fees = HashMap::new();
    // 买入税 3% + 协议费 1% = 4%；卖出税 5% + 协议费 1% = 6%
    fees.insert("0xfeecoin".to_string(), (0.04, 0.06));
    ex.set_token_tax_fees(fees);
    let mut sk = sink();
    let r = ex.execute_buy(
        "0xfeecoin",
        "FEE",
        0.5,
        None,
        None,
        &PointTypeCardQuota::default(),
        json!({"timestamp": "1970-01-01T00:00:02.000Z"}),
        Some(2000.0),
        &mut sk,
    );
    assert!(r.success);
    let rows: Vec<Value> = sk
        .all_rows()
        .into_iter()
        .filter(|(t, _)| t == "trades")
        .map(|(_, r)| r)
        .collect();
    // 目标 0.1 BNB → 成交记录成本 0.104；0.2 tokens
    assert_eq!(rows[0]["input_amount"], "0.104");
    assert_eq!(rows[0]["output_amount"], "0.2");
    assert_eq!(ex.current_balance().value_of(), "99.896");
    assert!((ex.round_ledger.get("0xfeecoin").unwrap().buy_usd - 0.104).abs() < 1e-9);

    // 全卖 @0.25：毛 0.05；扣 6% → 净 0.047；round ledger 结算应含费
    let r2 = ex.execute_sell(
        "0xfeecoin",
        "FEE",
        0.25,
        1.0,
        None,
        None,
        json!({"timestamp": "1970-01-01T00:00:07.000Z", "sellPercentage": 1}),
        Some(7000.0),
        &mut sk,
    );
    assert!(r2.success);
    assert_eq!(ex.current_balance().value_of(), "99.943");
    let (ret, pnl) = r2.close_return.unwrap();
    // sell 0.047 vs buy cost 0.104 → pnl -0.057
    assert!((pnl - (-0.057)).abs() < 1e-9, "pnl={pnl}");
    assert!((ret - ((0.047 - 0.104) / 0.104 * 100.0)).abs() < 1e-6, "ret={ret}");
}
