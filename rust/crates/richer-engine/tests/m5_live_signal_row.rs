//! M5 live signal-row pending wait (LAT-11; traders-live §4.8.5/§4.8.8):
//! first INSERT failure → synchronous 150ms retry before trade row, final
//! failure logs SignalRowLost, metadata/status skip semantics, FK ordering.

mod m5_orchestration_support;

use m5_orchestration_support::*;
use richer_engine::entities::TradeSignal;
use richer_engine::r#abstract::lifecycle::EngineMode;
use richer_engine::r#abstract::signals::EngineSignal;
use serde_json::{json, Map, Value};

fn live_world() -> World {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    let mut cfg = Map::new();
    cfg.insert("tradeAmount".into(), json!(0.1));
    w.init(pack, Value::Object(cfg)).unwrap();
    w.engine.start().unwrap();
    w.alerts.borrow_mut().clear();
    w
}

fn buy_signal(addr: &str, price: f64, now: f64) -> EngineSignal {
    EngineSignal::new_buy(
        "SYM",
        addr,
        "bsc",
        price,
        "leg",
        Some("buy_0_1"),
        Some("leg"),
        None,
        json!({"trendFactors": {}}),
        now,
    )
}

fn install_fk(w: &World) {
    w.trades.0.borrow_mut().fk_signal_rows = Some(w.signals.0.clone());
}

#[test]
fn first_insert_failure_retry_succeeds_before_trade_and_no_signal_row_lost() {
    let mut w = live_world();
    install_fk(&w);
    w.signals.0.borrow_mut().fail_insert_remaining = 1;
    let t0 = w.clock.now();
    let sig = buy_signal("0xaaa", 1.5, t0);
    let out = w.engine.process_signal(&sig, None).unwrap();
    assert!(out.success, "{out:?}");
    // First attempt failed, retry ran synchronously after the injected 150ms wait.
    assert_eq!(w.sleeper.sleeps(), vec![150.0]);
    assert_eq!(w.clock.now(), t0 + 150.0);
    assert_eq!(w.engine.signals.pending_insert_count(), 0);
    assert_eq!(w.engine.signals.insert_lost_count, 0);
    assert!(!w.logger.contains("SignalRowLost"));
    assert!(!w.logger.contains("signal 行未落库"));
    assert!(w.logger.contains("信号行异步落库失败（150ms 后重试一次）: insert boom"));
    // signal row persisted on retry; trade row inserted afterwards (FK enforces order).
    let signals = w.signals.0.borrow();
    assert_eq!(signals.insert_calls.len(), 2);
    assert_eq!(signals.rows.len(), 1);
    let sid = signals.rows.keys().next().unwrap().clone();
    let row = signals.rows.get(&sid).unwrap();
    assert_eq!(row["metadata"]["execution_status"], "executed");
    assert_eq!(row["executed"], true);
    drop(signals);
    let trades = w.trades.0.borrow();
    assert_eq!(trades.inserted.len(), 1);
    assert_eq!(trades.inserted[0]["signal_id"], sid.as_str());
    assert_eq!(trades.inserted[0]["trade_direction"], "buy");
    assert_eq!(out.trade_id.as_deref(), trades.inserted[0]["id"].as_str());
    drop(trades);
    // The scheduled retry timer was cancelled: advancing 150ms must not retry again.
    w.advance_and_fire(150.0);
    assert_eq!(w.signals.0.borrow().insert_calls.len(), 2);
    assert_eq!(w.signals.0.borrow().rows.len(), 1);
    assert_eq!(w.trades.0.borrow().inserted.len(), 1);
}

#[test]
fn persistent_insert_failure_logs_signal_row_lost_and_trade_fk_lost_but_succeeds() {
    let mut w = live_world();
    install_fk(&w);
    w.signals.0.borrow_mut().fail_insert_remaining = 2;
    let sig = buy_signal("0xaaa", 1.5, w.clock.now());
    let out = w.engine.process_signal(&sig, None).unwrap();
    // Chain trade is still reported as success (DIV-M5-LIVE-003).
    assert!(out.success, "{out:?}");
    assert_eq!(w.sleeper.sleeps(), vec![150.0]);
    assert_eq!(w.engine.signals.pending_insert_count(), 0);
    assert_eq!(w.engine.signals.insert_lost_count, 1);
    assert_eq!(w.signals.0.borrow().insert_calls.len(), 2);
    assert!(w.signals.0.borrow().rows.is_empty());
    // FK failure on trades.signal_id → LIVE_TRADE_ROW_LOST trace, row absent.
    assert!(w.trades.0.borrow().inserted.is_empty());
    assert!(out.trade_id.is_none());
    assert!(w.logger.contains("SignalRowLost 信号行异步落库重试失败"));
    assert!(w.logger.contains(
        "signal 行未落库（trade 行 FK 将失败，交易按成功收口）| SYM signalId="
    ));
    assert!(w.logger.contains(
        "📛 [LIVE_TRADE_ROW_LOST][buy] 链上已成交但 trade 行落库失败（交易按成功收口，不回滚不重发）"
    ));
    assert!(w.logger.contains("trades_signal_id_fkey"));
    // Deferred/terminal status update is skipped (row never existed).
    assert!(w.signals.0.borrow().status_updates.is_empty());
    assert!(w.logger.contains("信号行未落库，终态更新跳过"));
    // No extra retry after the single retry budget.
    w.advance_and_fire(1000.0);
    assert_eq!(w.signals.0.borrow().insert_calls.len(), 2);
}

#[test]
fn await_signal_row_waits_150ms_cancels_timer_and_is_bounded_to_one_retry() {
    let mut w = live_world();
    w.signals.0.borrow_mut().fail_insert_remaining = 1;
    let ts = TradeSignal::new_basic(
        "sig-await".into(),
        "exp-1",
        "0xaaa",
        "SYM",
        "bsc",
        "BUY",
        "buy",
        json!(0.9),
        "leg",
        json!({"price": 1.5}),
        w.clock.now(),
    );
    let timers_before = w.scheduler.pending_count();
    let id = w.engine.enqueue_signal_insert(ts);
    assert_eq!(id, "sig-await");
    assert_eq!(w.engine.signals.pending_insert_count(), 1);
    assert_eq!(w.scheduler.pending_count(), timers_before + 1);
    let sig = buy_signal("0xaaa", 1.5, w.clock.now());
    let ready = w.engine.await_signal_row_ready_for_trade(&sig, Some(&id));
    assert!(ready);
    assert_eq!(w.sleeper.sleeps(), vec![150.0]);
    assert_eq!(w.engine.signals.pending_insert_count(), 0);
    assert!(w.signals.0.borrow().rows.contains_key(&id));
    assert!(!w.logger.contains("SignalRowLost"));
    // Scheduled 150ms retry timer was cancelled (not fired twice).
    assert_eq!(w.scheduler.pending_count(), timers_before);
    w.advance_and_fire(150.0);
    assert_eq!(w.signals.0.borrow().insert_calls.len(), 2);
    // Ready signal: no wait, no sleep, no log.
    let sig2 = buy_signal("0xbbb", 1.5, w.clock.now());
    assert!(w.engine.await_signal_row_ready_for_trade(&sig2, Some("sig-absent")));
    assert_eq!(w.sleeper.sleeps(), vec![150.0]);
}

#[test]
fn late_failed_retry_then_trade_save_logs_signal_row_lost_without_second_retry() {
    let mut w = live_world();
    install_fk(&w);
    w.signals.0.borrow_mut().fail_insert_remaining = 2;
    let ts = TradeSignal::new_basic(
        "sig-late".into(),
        "exp-1",
        "0xaaa",
        "SYM",
        "bsc",
        "BUY",
        "buy",
        json!(0.9),
        "leg",
        json!({}),
        w.clock.now(),
    );
    w.engine.enqueue_signal_insert(ts);
    // Timer fires the single retry which also fails; pending becomes failed.
    w.advance_and_fire(150.0);
    assert_eq!(w.engine.signals.pending_insert_count(), 0);
    assert_eq!(w.engine.signals.insert_lost_count, 1);
    assert!(w.logger.contains("SignalRowLost"));
    // A later trade save sees the final failure: logs SignalRowLost line, no retry.
    let sig = buy_signal("0xaaa", 1.5, w.clock.now());
    let ready = w.engine.await_signal_row_ready_for_trade(&sig, Some("sig-late"));
    assert!(!ready);
    assert!(w.logger.contains(
        "signal 行未落库（trade 行 FK 将失败，交易按成功收口）| SYM signalId=sig-late"
    ));
    assert_eq!(w.signals.0.borrow().insert_calls.len(), 2);
    // Trade row FK fails (LIVE_TRADE_ROW_LOST) and metadata/status writes skip.
    let outcome = w
        .engine
        .live_save_trade_row(
            &richer_engine::entities::Trade::new_basic(
                "t-late".into(),
                "exp-1",
                Some("sig-late".into()),
                "0xaaa",
                "SYM",
                "buy",
                "success",
                true,
                false,
                "BNB",
                "SYM",
                "0.1",
                "1",
                "1",
                None,
                json!({}),
                w.clock.now(),
                None,
            ),
            "buy",
            &sig,
            Some("0xtx"),
        );
    assert!(outcome.is_none());
    assert!(w.trades.0.borrow().inserted.is_empty());
    w.engine
        .queue_signal_metadata_write("sig-late", json!({"k": 1}));
    assert!(w.logger.contains("信号行未落库，跳过元数据更新"));
}

#[test]
fn trade_repo_insert_failure_records_live_trade_row_lost_and_keeps_success() {
    let mut w = live_world();
    w.trades.0.borrow_mut().fail_insert = Some("trade db down".into());
    let sig = buy_signal("0xaaa", 1.5, w.clock.now());
    let out = w.engine.process_signal(&sig, None).unwrap();
    assert!(out.success, "{out:?}");
    assert!(out.trade_id.is_none());
    assert!(w.trades.0.borrow().inserted.is_empty());
    assert!(w.logger.contains(
        "📛 [LIVE_TRADE_ROW_LOST][buy] 链上已成交但 trade 行落库失败（交易按成功收口，不回滚不重发）"
    ));
    assert!(w.logger.contains("异常: trade db down"));
    // Signal row still exists and reaches terminal status; trade was on-chain.
    let signaled = w.signals.0.borrow().rows.len();
    assert_eq!(signaled, 1);
    assert_eq!(w.live.lock().unwrap().buy_calls("fourmeme").len(), 1);
}
