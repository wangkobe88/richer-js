//! M2 WriteBuffer tests: opts coercion, transient classifier, metadata merge,
//! batch sizes, retry/downgrade, phase order, update pool concurrency, upsert.

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use richer_backtest::js_json::{self, JsonValue};
use richer_backtest::logging::{LogLevel, RecordingLogger};
use richer_backtest::runtime::RecordingSleeper;
use richer_backtest::write_buffer::{
    self, BacktestWriteBuffer, DbError, PostgrestClient, SupabaseWriteSink, TokenStatusUpdate,
    WriteBufferOptions, WriteBufferStats, WriteSink,
};
use richer_core::FixedClock;

fn jv(s: &str) -> JsonValue {
    js_json::parse_json(s).unwrap()
}

#[derive(Debug, Clone, PartialEq)]
enum Call {
    Insert(String, Vec<JsonValue>),
    UpdateSignal(JsonValue, JsonValue),
    UpdateTokenStatus(JsonValue, JsonValue, JsonValue, String),
    Upsert(String, Vec<JsonValue>, String),
}

struct TestSink {
    calls: Mutex<Vec<Call>>,
    fail: Mutex<Option<Box<dyn Fn(&Call) -> Option<DbError> + Send + Sync>>>,
    active: AtomicUsize,
    peak: AtomicUsize,
    delay_ms: AtomicU64,
}

impl TestSink {
    fn new() -> Self {
        Self {
            calls: Mutex::new(Vec::new()),
            fail: Mutex::new(None),
            active: AtomicUsize::new(0),
            peak: AtomicUsize::new(0),
            delay_ms: AtomicU64::new(0),
        }
    }
    fn with_fail(f: impl Fn(&Call) -> Option<DbError> + Send + Sync + 'static) -> Self {
        let s = Self::new();
        *s.fail.lock().unwrap() = Some(Box::new(f));
        s
    }
    fn calls(&self) -> Vec<Call> {
        self.calls.lock().unwrap().clone()
    }
    fn record(&self, c: Call) -> Result<(), DbError> {
        let a = self.active.fetch_add(1, Ordering::SeqCst) + 1;
        let mut p = self.peak.load(Ordering::SeqCst);
        while a > p {
            match self
                .peak
                .compare_exchange(p, a, Ordering::SeqCst, Ordering::SeqCst)
            {
                Ok(_) => break,
                Err(cur) => p = cur,
            }
        }
        self.calls.lock().unwrap().push(c.clone());
        let delay = self.delay_ms.load(Ordering::SeqCst);
        if delay > 0 {
            std::thread::sleep(Duration::from_millis(delay));
        }
        let res = {
            let g = self.fail.lock().unwrap();
            match g.as_ref().and_then(|f| f(&c)) {
                Some(e) => Err(e),
                None => Ok(()),
            }
        };
        self.active.fetch_sub(1, Ordering::SeqCst);
        res
    }
}

impl WriteSink for TestSink {
    fn insert(&self, table: &str, rows: &[JsonValue]) -> Result<(), DbError> {
        self.record(Call::Insert(table.to_string(), rows.to_vec()))
    }
    fn update_signal(&self, signal_id: &JsonValue, update_data: &JsonValue) -> Result<(), DbError> {
        self.record(Call::UpdateSignal(signal_id.clone(), update_data.clone()))
    }
    fn update_token_status(
        &self,
        experiment_id: &JsonValue,
        token_address: &JsonValue,
        status: &JsonValue,
        updated_at: &str,
    ) -> Result<(), DbError> {
        self.record(Call::UpdateTokenStatus(
            experiment_id.clone(),
            token_address.clone(),
            status.clone(),
            updated_at.to_string(),
        ))
    }
    fn upsert(&self, table: &str, rows: &[JsonValue], on_conflict: &str) -> Result<(), DbError> {
        self.record(Call::Upsert(
            table.to_string(),
            rows.to_vec(),
            on_conflict.to_string(),
        ))
    }
}

const EXP: &str = "exp-1";
const NOW_MS: i64 = 1_798_101_460_316; // 2026-12-24T08:37:40.316Z

fn base_opts() -> WriteBufferOptions {
    WriteBufferOptions {
        db_write_max_attempts: 4,
        db_write_retry_base_ms: 0.0,
        signal_update_concurrency: 8,
    }
}

#[test]
fn opts_number_coercion_table() {
    // maxAttempts
    let cases: Vec<(Option<JsonValue>, usize, f64, usize)> = vec![
        (Some(jv("\"3\"")), 3, 0.0, 8),
        (Some(jv("\"2\"")), 2, 0.0, 8),
        (Some(jv("true")), 1, 1.0, 1),
        (Some(jv("null")), 4, 0.0, 8),
        (Some(jv("false")), 4, 0.0, 8),
        (Some(jv("0")), 4, 0.0, 8),
        (Some(jv("-1")), 4, 500.0, 8),
        (Some(jv("1.5")), 4, 1.5, 8),
        (Some(jv("\"abc\"")), 4, 500.0, 8),
        (Some(jv("\"\"")), 4, 0.0, 8),
        (Some(jv("[]")), 4, 0.0, 8),
        (None, 4, 500.0, 8),
        (Some(jv("\"250\"")), 250, 250.0, 8),
        (Some(jv("\"4\"")), 4, 0.0, 4),
        (Some(jv("3.5")), 4, 3.5, 8),
    ];
    for (v, attempts, retry, conc_check) in cases {
        let o = WriteBufferOptions::resolve(v.as_ref(), v.as_ref(), v.as_ref());
        assert_eq!(o.db_write_max_attempts, attempts, "maxAttempts input {:?}", v);
        let _ = (retry, conc_check);
    }
    // exact retry base table per column inputs
    let rb_cases: Vec<(Option<JsonValue>, f64)> = vec![
        (Some(jv("\"250\"")), 250.0),
        (Some(jv("true")), 1.0),
        (Some(jv("null")), 0.0),
        (Some(jv("false")), 0.0),
        (Some(jv("0")), 0.0),
        (Some(jv("-1")), 500.0),
        (Some(jv("\"abc\"")), 500.0),
        (Some(jv("\"\"")), 0.0),
        (Some(jv("[]")), 0.0),
        (None, 500.0),
    ];
    for (v, expected) in rb_cases {
        let o = WriteBufferOptions::resolve(None, v.as_ref(), None);
        assert_eq!(o.db_write_retry_base_ms, expected, "retryBase input {:?}", v);
    }
    let conc_cases: Vec<(Option<JsonValue>, usize)> = vec![
        (Some(jv("\"4\"")), 4),
        (Some(jv("true")), 1),
        (Some(jv("null")), 8),
        (Some(jv("0")), 8),
        (Some(jv("3.5")), 8),
        (Some(jv("false")), 8),
        (Some(jv("\"\"")), 8),
        (Some(jv("[]")), 8),
        (None, 8),
    ];
    for (v, expected) in conc_cases {
        let o = WriteBufferOptions::resolve(None, None, v.as_ref());
        assert_eq!(o.signal_update_concurrency, expected, "conc input {:?}", v);
    }
}

#[test]
fn transient_classifier_table() {
    let cases: Vec<(Option<DbError>, bool)> = vec![
        (None, false),
        (Some(DbError::message("fetch failed")), true),
        (Some(DbError::with_code("x", "23505")), false),
        (Some(DbError::full("timeout", Some("PGRST000"), None)), true),
        (Some(DbError::full("timeout", Some("PGRST500"), None)), true),
        (Some(DbError::with_code("x", "57014")), true),
        (Some(DbError::with_status("x", 429.0)), true),
        (Some(DbError::with_status("x", 500.0)), true),
        (Some(DbError::with_status("x", 400.0)), false),
        (Some(DbError::message("request aborted")), true),
        (Some(DbError::full("column does not exist", Some("42703"), None)), false),
        // 22/23 priority over timeout message
        (Some(DbError::full("timeout", Some("22001"), None)), false),
        (Some(DbError::full("fetch failed", Some("23503"), None)), false),
        (Some(DbError::with_status("x", 408.0)), true),
        (Some(DbError::with_status("x", 425.0)), true),
        (Some(DbError::with_status("x", 599.0)), true),
        (Some(DbError::with_status("x", 600.0)), false),
        (Some(DbError::message("请求超时")), true),
        (Some(DbError::message("超过 72 秒")), true),
        (Some(DbError::message("Timed Out")), true),
        (Some(DbError::message("socket hang up")), true),
        (Some(DbError::message("UND_ERR_SOCKET")), true),
        (Some(DbError::message("network blip")), true),
        (Some(DbError::message("other deterministic")), false),
    ];
    for (e, expected) in cases {
        assert_eq!(
            write_buffer::is_transient_db_error(e.as_ref()),
            expected,
            "err {:?}",
            e
        );
    }
}

#[test]
fn metadata_acc_merge_same_batch_and_cross_batch() {
    let sink = TestSink::new();
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(NOW_MS);
    let sleeper = RecordingSleeper::new();
    let buf = BacktestWriteBuffer::new(&sink, Some(&logger), &clock, &sleeper, base_opts());
    buf.add_signal_insert(jv(r#"{"id":"s1","metadata":{"price":100,"strategyId":"x"}}"#));
    buf.add_signal_update(
        jv("\"s1\""),
        jv(r#"{"metadata":{"a":1},"executed":false}"#),
    );
    buf.add_signal_update(jv("\"s1\""), jv(r#"{"metadata":{"a":2,"b":3}}"#));
    assert_eq!(buf.pending_count(), 2);
    let stats = buf.flush(EXP);
    assert_eq!(stats.signals_inserted, 1);
    assert_eq!(stats.signals_updated, 1);
    assert_eq!(stats.trades_inserted, 0);
    assert_eq!(stats.errors, Vec::<JsonValue>::new());
    let calls = sink.calls();
    assert_eq!(calls.len(), 2);
    match &calls[0] {
        Call::Insert(t, rows) => {
            assert_eq!(t, "strategy_signals");
            assert_eq!(rows.len(), 1);
            assert_eq!(
                rows[0].stringify(),
                r#"{"id":"s1","metadata":{"price":100,"strategyId":"x","a":2,"b":3}}"#
            );
        }
        other => panic!("expected insert, got {:?}", other),
    }
    match &calls[1] {
        Call::UpdateSignal(id, data) => {
            assert_eq!(id, &jv("\"s1\""));
            assert_eq!(
                data.stringify(),
                r#"{"metadata":{"price":100,"strategyId":"x","a":2,"b":3},"executed":false}"#
            );
        }
        other => panic!("expected update, got {:?}", other),
    }
    assert!(logger
        .messages()
        .iter()
        .any(|(l, m)| *l == LogLevel::Info
            && m == "flush 完成 | signals=1, trades=0, snapshots=0, signalUpdates=1, analyses=0, tokens=0, tokenStatus=0 | 用时 0ms"));
    assert_eq!(buf.pending_count(), 0);

    // cross-batch update retains initial keys
    buf.add_signal_update(jv("\"s1\""), jv(r#"{"metadata":{"c":4}}"#));
    let stats2 = buf.flush(EXP);
    assert_eq!(stats2.signals_updated, 1);
    let calls2 = sink.calls();
    match &calls2[2] {
        Call::UpdateSignal(_, data) => {
            assert_eq!(
                data.stringify(),
                r#"{"metadata":{"price":100,"strategyId":"x","a":2,"b":3,"c":4}}"#
            );
        }
        other => panic!("expected update, got {:?}", other),
    }

    // update without metadata leaves insert/acc untouched and merge keeps old metadata
    buf.add_signal_insert(jv(r#"{"id":"s2","metadata":{"k":1}}"#));
    buf.add_signal_update(jv("\"s2\""), jv(r#"{"executed":true}"#));
    let _ = buf.flush(EXP);
    let calls3 = sink.calls();
    match &calls3[4] {
        Call::UpdateSignal(_, data) => {
            assert_eq!(data.stringify(), r#"{"executed":true}"#);
        }
        other => panic!("expected update, got {:?}", other),
    }
}

#[test]
fn metadata_acc_preserves_base_only_keys_on_same_batch_merge() {
    // Regression lock for the metadata deep-merge fast path: when two
    // pending updates for the same signal both carry metadata, keys that
    // exist only in the earlier update must survive the later override,
    // in original JS spread key order.
    let sink = TestSink::new();
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(NOW_MS);
    let sleeper = RecordingSleeper::new();
    let buf = BacktestWriteBuffer::new(&sink, Some(&logger), &clock, &sleeper, base_opts());
    buf.add_signal_update(
        jv("\"s1\""),
        jv(r#"{"metadata":{"keep":9,"a":1},"executed":false}"#),
    );
    buf.add_signal_update(
        jv("\"s1\""),
        jv(r#"{"metadata":{"a":2,"b":3},"executed":true}"#),
    );
    let stats = buf.flush(EXP);
    assert_eq!(stats.signals_updated, 1);
    let calls = sink.calls();
    assert_eq!(calls.len(), 1);
    match &calls[0] {
        Call::UpdateSignal(id, data) => {
            assert_eq!(id, &jv("\"s1\""));
            assert_eq!(
                data.stringify(),
                r#"{"metadata":{"keep":9,"a":2,"b":3},"executed":true}"#
            );
        }
        other => panic!("expected update, got {:?}", other),
    }

    // Cross-batch merge must still see the accumulator seeded when the first
    // update arrived with no pending insert row (empty-accumulator fast path).
    buf.add_signal_update(jv("\"s1\""), jv(r#"{"metadata":{"c":4}}"#));
    let stats2 = buf.flush(EXP);
    assert_eq!(stats2.signals_updated, 1);
    let calls2 = sink.calls();
    assert_eq!(calls2.len(), 2);
    match &calls2[1] {
        Call::UpdateSignal(_, data) => {
            assert_eq!(
                data.stringify(),
                r#"{"metadata":{"keep":9,"a":2,"b":3,"c":4}}"#
            );
        }
        other => panic!("expected update, got {:?}", other),
    }
}

#[test]
fn swap_swap_later_and_empty_flush() {
    let sink = TestSink::new();
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(NOW_MS);
    let sleeper = RecordingSleeper::new();
    let buf = BacktestWriteBuffer::new(&sink, Some(&logger), &clock, &sleeper, base_opts());
    buf.add_signal_insert(jv(r#"{"id":"s1"}"#));
    let batch = buf.take_batch();
    // new add after swap lands in new pending arrays (next batch)
    buf.add_signal_insert(jv(r#"{"id":"s2"}"#));
    assert_eq!(buf.pending_count(), 1);
    let st1 = buf.flush_batch(&batch, EXP);
    assert_eq!(st1.signals_inserted, 1);
    assert_eq!(sink.calls().len(), 1);
    assert_eq!(buf.pending_count(), 1);
    let st2 = buf.flush(EXP);
    assert_eq!(st2.signals_inserted, 1);
    assert_eq!(sink.calls().len(), 2);
    match &sink.calls()[1] {
        Call::Insert(_, rows) => assert_eq!(rows[0].stringify(), r#"{"id":"s2"}"#),
        other => panic!("{:?}", other),
    }

    // empty flush: all-zero stats, zero calls, no log
    let logs_before = logger.messages().len();
    let st = buf.flush(EXP);
    assert_eq!(st.signals_inserted, 0);
    assert_eq!(st.duration_ms, 0.0);
    assert_eq!(st.to_json().stringify(), r#"{"signalsInserted":0,"tradesInserted":0,"snapshotsInserted":0,"signalsUpdated":0,"analysesUpserted":0,"tokensInserted":0,"tokenStatusUpdated":0,"durationMs":0,"errors":[]}"#);
    assert_eq!(logger.messages().len(), logs_before);
    assert_eq!(sink.calls().len(), 2);
}

#[test]
fn batch_split_sizes_and_phase_order() {
    let sink = TestSink::new();
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(NOW_MS);
    let sleeper = RecordingSleeper::new();
    let buf = BacktestWriteBuffer::new(&sink, Some(&logger), &clock, &sleeper, base_opts());
    for i in 0..250 {
        buf.add_signal_insert(jv(&format!(r#"{{"id":"s{}"}}"#, i)));
    }
    for i in 0..600 {
        buf.add_trade_insert(jv(&format!(r#"{{"id":"t{}"}}"#, i)));
        buf.add_snapshot_insert(jv(&format!(r#"{{"id":"p{}"}}"#, i)));
        buf.add_token_insert(jv(&format!(r#"{{"token_address":"0x{}"}}"#, i)));
    }
    let st = buf.flush(EXP);
    assert_eq!(st.signals_inserted, 250);
    assert_eq!(st.trades_inserted, 600);
    assert_eq!(st.snapshots_inserted, 600);
    assert_eq!(st.tokens_inserted, 600);
    let calls = sink.calls();
    // 3 signal batches + 2 trades + 2 snapshots + 2 tokens
    let mut signal_sizes = Vec::new();
    let mut trade_sizes = Vec::new();
    let mut first_trade_idx = None;
    for (i, c) in calls.iter().enumerate() {
        if let Call::Insert(t, rows) = c {
            if t == "strategy_signals" {
                signal_sizes.push(rows.len());
            }
            if t == "trades" {
                if first_trade_idx.is_none() {
                    first_trade_idx = Some(i);
                }
                trade_sizes.push(rows.len());
            }
        }
    }
    assert_eq!(signal_sizes, vec![100, 100, 50]);
    assert_eq!(trade_sizes, vec![500, 100]);
    assert!(first_trade_idx.unwrap() >= 3, "signals insert must precede trades");
    for (i, c) in calls.iter().enumerate() {
        assert!(i < 9, "9 insert calls total");
        let _ = c;
    }
}

#[test]
fn retry_success_warn_and_transient_exhausted_no_downgrade() {
    // 1) transient retry success: 3 failures then success; base 500 -> sleeps 500,1000,2000
    let calls_count = AtomicUsize::new(0);
    let sink = TestSink::with_fail(move |c| {
        if let Call::UpdateSignal(_, _) = c {
            let n = calls_count.fetch_add(1, Ordering::SeqCst);
            if n < 3 {
                return Some(DbError::message("fetch failed"));
            }
        }
        None
    });
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(NOW_MS);
    let sleeper = RecordingSleeper::new();
    let opts = WriteBufferOptions {
        db_write_max_attempts: 4,
        db_write_retry_base_ms: 500.0,
        signal_update_concurrency: 2,
    };
    let buf = BacktestWriteBuffer::new(&sink, Some(&logger), &clock, &sleeper, opts);
    buf.add_signal_update(jv("\"s1\""), jv(r#"{"executed":true}"#));
    let st = buf.flush(EXP);
    assert_eq!(st.signals_updated, 1);
    assert_eq!(sink.calls().len(), 4);
    assert_eq!(sleeper.recorded(), vec![500, 1000, 2000]);
    let msgs = logger.messages();
    let warns: Vec<_> = msgs
        .iter()
        .filter(|(l, m)| *l == LogLevel::Warn && m.contains("瞬断重试"))
        .collect();
    assert_eq!(warns.len(), 3);
    assert!(warns[0].1.contains("更新信号 strategy_signals 瞬断重试 1/4: fetch failed"));
    assert_eq!(
        msgs.iter().filter(|(l, _)| *l == LogLevel::Error).count(),
        0,
        "retry success must not log ERROR"
    );

    // 2) transient exhausted batch insert: no downgrade; maxAttempts=3 -> 3 calls, 1 ERROR + 2 WARN
    let sink2 = TestSink::with_fail(|_| Some(DbError::message("fetch failed")));
    let logger2 = RecordingLogger::new();
    let sleeper2 = RecordingSleeper::new();
    let opts2 = WriteBufferOptions {
        db_write_max_attempts: 3,
        db_write_retry_base_ms: 0.0,
        signal_update_concurrency: 8,
    };
    let buf2 = BacktestWriteBuffer::new(&sink2, Some(&logger2), &clock, &sleeper2, opts2);
    for i in 0..3 {
        buf2.add_trade_insert(jv(&format!(r#"{{"id":"t{}"}}"#, i)));
    }
    let st2 = buf2.flush(EXP);
    assert_eq!(st2.trades_inserted, 0);
    assert_eq!(sink2.calls().len(), 3, "no downgrade on transient error");
    let msgs2 = logger2.messages();
    let errs2: Vec<_> = msgs2.iter().filter(|(l, _)| *l == LogLevel::Error).collect();
    let warns2: Vec<_> = msgs2.iter().filter(|(l, _)| *l == LogLevel::Warn).collect();
    assert_eq!(errs2.len(), 1);
    assert_eq!(warns2.len(), 2);
    assert_eq!(
        errs2[0].1,
        "批量插入 trades 失败: fetch failed (batch 1，已尝试3次)"
    );
}

#[test]
fn deterministic_error_downgrades_and_reports_long_columns() {
    let long_reason = "x".repeat(110);
    let long_reason_clone = long_reason.clone();
    let sink = TestSink::with_fail(move |c| {
        if let Call::Insert(t, rows) = c {
            if t == "trades" {
                if rows.len() > 1 {
                    return Some(DbError::message(
                        "value too long for type character varying(50)",
                    ));
                }
                if rows.len() == 1 {
                    let id = rows[0].get("id").and_then(|v| v.as_str()).unwrap_or("");
                    if id == "bad" {
                        return Some(DbError::message(
                            "value too long for type character varying(50)",
                        ));
                    }
                    let _ = &long_reason_clone;
                }
            }
        }
        None
    });
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(NOW_MS);
    let sleeper = RecordingSleeper::new();
    let buf = BacktestWriteBuffer::new(&sink, Some(&logger), &clock, &sleeper, base_opts());
    buf.add_trade_insert(jv(&format!(
        r#"{{"id":"bad","reason":"{}"}}"#,
        long_reason
    )));
    buf.add_trade_insert(jv(r#"{"id":"good","reason":"ok"}"#));
    let st = buf.flush(EXP);
    assert_eq!(st.trades_inserted, 1);
    let calls = sink.calls();
    // 1 failed batch + 2 single inserts = 3 calls; successful writes = 2 (good single + prior batch fail)
    assert_eq!(calls.len(), 3);
    let errs: Vec<String> = logger
        .messages()
        .into_iter()
        .filter(|(l, _)| *l == LogLevel::Error)
        .map(|(_, m)| m)
        .collect();
    assert_eq!(errs.len(), 2);
    assert!(errs[0].contains("批量插入 trades 失败: value too long for type character varying(50) (batch 1)"));
    assert_eq!(
        errs[1],
        format!(
            "单条插入 trades 失败: value too long for type character varying(50), id=bad | 超 50 字符列: reason(110)"
        )
    );
}

#[test]
fn signal_update_pool_concurrency_and_errors() {
    let sink = TestSink::new();
    sink.delay_ms.store(20, Ordering::SeqCst);
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(NOW_MS);
    let sleeper = RecordingSleeper::new();
    let opts = WriteBufferOptions {
        db_write_max_attempts: 4,
        db_write_retry_base_ms: 0.0,
        signal_update_concurrency: 4,
    };
    let buf = BacktestWriteBuffer::new(&sink, Some(&logger), &clock, &sleeper, opts);
    for i in 0..40 {
        buf.add_signal_update(jv(&format!("\"s{}\"", i)), jv(&format!(r#"{{"executed":true,"i":{}}}"#, i)));
    }
    let st = buf.flush(EXP);
    assert_eq!(st.signals_updated, 40);
    assert_eq!(sink.calls().len(), 40);
    let peak = sink.peak.load(Ordering::SeqCst);
    assert!(peak > 1 && peak <= 4, "peak={}", peak);
    assert_eq!(sink.active.load(Ordering::SeqCst), 0);

    // one deterministic failure (42703) logs ERROR, good one updates
    let sink2 = TestSink::with_fail(|c| match c {
        Call::UpdateSignal(id, _) if id == &jv("\"bad\"") => {
            Some(DbError::with_code("column does not exist", "42703"))
        }
        _ => None,
    });
    let logger2 = RecordingLogger::new();
    let buf2 = BacktestWriteBuffer::new(&sink2, Some(&logger2), &clock, &sleeper, base_opts());
    buf2.add_signal_update(jv("\"bad\""), jv(r#"{"executed":true}"#));
    buf2.add_signal_update(jv("\"good\""), jv(r#"{"executed":true}"#));
    let st2 = buf2.flush(EXP);
    assert_eq!(st2.signals_updated, 1);
    assert_eq!(sink2.calls().len(), 2, "deterministic error not retried");
    let msgs2 = logger2.messages();
    let errs2: Vec<_> = msgs2.iter().filter(|(l, _)| *l == LogLevel::Error).collect();
    assert_eq!(errs2.len(), 1);
    assert_eq!(
        errs2[0].1,
        "更新信号失败: column does not exist, signalId=bad"
    );
    assert_eq!(msgs2.iter().filter(|(l, _)| *l == LogLevel::Warn).count(), 0);
}

#[test]
fn token_status_serial_order_and_updated_at_clock() {
    let fail_status = "sold"; // deterministic failure injected for this status
    let sink = TestSink::with_fail(move |c| match c {
        Call::UpdateTokenStatus(_, _, status, _)
            if status.as_str() == Some(fail_status) =>
        {
            Some(DbError::with_code("bad column", "42703"))
        }
        _ => None,
    });
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(NOW_MS);
    let sleeper = RecordingSleeper::new();
    let buf = BacktestWriteBuffer::new(&sink, Some(&logger), &clock, &sleeper, base_opts());
    for s in ["monitoring", "bought", "sold", "bought"] {
        buf.add_token_status_update(TokenStatusUpdate {
            experiment_id: jv("\"exp-1\""),
            token_address: jv("\"0xT\""),
            status: jv(&format!("\"{}\"", s)),
        });
    }
    let st = buf.flush(EXP);
    assert_eq!(st.token_status_updated, 3);
    let calls = sink.calls();
    assert_eq!(calls.len(), 4, "failure not retried; sequence preserved");
    let statuses: Vec<String> = calls
        .iter()
        .map(|c| match c {
            Call::UpdateTokenStatus(_, _, status, updated_at) => {
                assert_eq!(updated_at, "2026-12-24T08:37:40.316Z");
                status.as_str().unwrap().to_string()
            }
            other => panic!("{:?}", other),
        })
        .collect();
    assert_eq!(statuses, vec!["monitoring", "bought", "sold", "bought"]);
    let errs: Vec<_> = logger
        .messages()
        .into_iter()
        .filter(|(l, _)| *l == LogLevel::Error)
        .collect();
    assert_eq!(errs.len(), 1);
    assert_eq!(
        errs[0].1,
        "token status UPDATE 失败: 0xT → sold: bad column"
    );
}

#[test]
fn do_flush_phase_order_full() {
    let sink = TestSink::new();
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(NOW_MS);
    let sleeper = RecordingSleeper::new();
    let buf = BacktestWriteBuffer::new(&sink, Some(&logger), &clock, &sleeper, base_opts());
    buf.add_signal_insert(jv(r#"{"id":"s1"}"#));
    buf.add_signal_update(jv("\"s1\""), jv(r#"{"executed":true}"#));
    buf.add_trade_insert(jv(r#"{"id":"t1","signal_id":"s1"}"#));
    buf.add_snapshot_insert(jv(r#"{"id":"p1"}"#));
    buf.add_token_insert(jv(r#"{"token_address":"0xT"}"#));
    buf.add_token_status_update(TokenStatusUpdate {
        experiment_id: jv("\"exp-1\""),
        token_address: jv("\"0xT\""),
        status: jv("\"bought\""),
    });
    let st = buf.flush(EXP);
    assert_eq!(st.signals_inserted, 1);
    assert_eq!(st.trades_inserted, 1);
    assert_eq!(st.snapshots_inserted, 1);
    assert_eq!(st.tokens_inserted, 1);
    assert_eq!(st.signals_updated, 1);
    assert_eq!(st.token_status_updated, 1);
    let calls = sink.calls();
    assert_eq!(calls.len(), 6);
    assert!(matches!(&calls[0], Call::Insert(t, _) if t == "strategy_signals"));
    assert!(matches!(&calls[5], Call::UpdateTokenStatus(_, _, _, _)));
    let upd_idx = calls
        .iter()
        .position(|c| matches!(c, Call::UpdateSignal(_, _)))
        .unwrap();
    assert_eq!(upd_idx, 4);
}

#[test]
fn upsert_retry_downgrade_and_supabase_sink_adapter() {
    // batch upsert fails twice then succeeds on attempt 3 (sleeper 500,1000)
    let attempts = AtomicUsize::new(0);
    let sink = TestSink::with_fail(move |c| {
        if let Call::Upsert(_, rows, _) = c {
            if rows.len() > 1 {
                let n = attempts.fetch_add(1, Ordering::SeqCst);
                if n < 2 {
                    return Some(DbError::message("fetch failed"));
                }
            }
        }
        None
    });
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(NOW_MS);
    let sleeper = RecordingSleeper::new();
    let buf = BacktestWriteBuffer::new(&sink, Some(&logger), &clock, &sleeper, base_opts());
    let records = vec![jv(r#"{"token_address":"0xA"}"#), jv(r#"{"token_address":"0xB"}"#)];
    let n = buf.batch_upsert("token_position_analyses", &records, "token_address", EXP, None);
    assert_eq!(n, 2);
    assert_eq!(sleeper.recorded(), vec![500, 1000]);
    let errs: Vec<_> = logger
        .messages()
        .into_iter()
        .filter(|(l, _)| *l == LogLevel::Error)
        .collect();
    assert_eq!(errs.len(), 2);
    assert!(errs[0].1.contains("批量 upsert token_position_analyses 失败 (尝试 1/3)"));
    assert!(errs[1].1.contains("批量 upsert token_position_analyses 失败 (尝试 2/3)"));

    // SupabaseWriteSink adapter maps to Postgrest client seam
    struct FakePg {
        calls: Mutex<Vec<String>>,
    }
    impl PostgrestClient for FakePg {
        fn insert(&self, table: &str, rows: &[JsonValue]) -> Result<(), DbError> {
            self.calls
                .lock()
                .unwrap()
                .push(format!("insert {} {}", table, rows.len()));
            Ok(())
        }
        fn update_signal_eq_id(&self, table: &str, data: &JsonValue, id: &JsonValue) -> Result<(), DbError> {
            self.calls.lock().unwrap().push(format!(
                "update_signal {} {} {}",
                table,
                id.js_to_string(),
                data.stringify()
            ));
            Ok(())
        }
        fn update_token_status_eq(
            &self,
            table: &str,
            data: &JsonValue,
            experiment_id: &JsonValue,
            token_address: &JsonValue,
        ) -> Result<(), DbError> {
            self.calls.lock().unwrap().push(format!(
                "update_token {} {} {} {}",
                table,
                experiment_id.js_to_string(),
                token_address.js_to_string(),
                data.stringify()
            ));
            Ok(())
        }
        fn upsert(&self, table: &str, rows: &[JsonValue], on_conflict: &str) -> Result<(), DbError> {
            self.calls.lock().unwrap().push(format!(
                "upsert {} {} {}",
                table,
                rows.len(),
                on_conflict
            ));
            Ok(())
        }
    }
    let pg = FakePg {
        calls: Mutex::new(Vec::new()),
    };
    let adapter = SupabaseWriteSink { client: &pg };
    adapter.insert("trades", &[jv("{}")]).unwrap();
    adapter
        .update_signal(&jv("\"s1\""), &jv(r#"{"executed":true}"#))
        .unwrap();
    adapter
        .update_token_status(&jv("\"e\""), &jv("\"0xT\""), &jv("\"bought\""), "2026-01-01T00:00:00.000Z")
        .unwrap();
    adapter.upsert("u", &[jv("{}")], "k").unwrap();
    let pcalls = pg.calls.lock().unwrap().clone();
    assert_eq!(pcalls[0], "insert trades 1");
    assert!(pcalls[1].starts_with("update_signal strategy_signals s1 "));
    assert!(pcalls[2].contains(r#""updated_at":"2026-01-01T00:00:00.000Z""#));
    assert_eq!(pcalls[3], "upsert u 1 k");
}

// ── M2 perf round 2: concurrent phase-2 inserts / error isolation / flush gate ──

#[derive(Default)]
struct BarrierState {
    arrived: Vec<String>,
    timed_out: usize,
    active_phase2: usize,
    peak_phase2: usize,
}

struct BarrierSink {
    calls: Mutex<Vec<Call>>,
    barrier: Mutex<BarrierState>,
    cv: Condvar,
}

impl BarrierSink {
    fn new() -> Self {
        Self {
            calls: Mutex::new(Vec::new()),
            barrier: Mutex::new(BarrierState::default()),
            cv: Condvar::new(),
        }
    }
    fn record(&self, c: Call) -> Result<(), DbError> {
        let phase2_table = match &c {
            Call::Insert(t, _) if t != "strategy_signals" => Some(t.clone()),
            _ => None,
        };
        self.calls.lock().unwrap().push(c);
        if let Some(table) = phase2_table {
            {
                let mut b = self.barrier.lock().unwrap();
                b.active_phase2 += 1;
                if b.active_phase2 > b.peak_phase2 {
                    b.peak_phase2 = b.active_phase2;
                }
            }
            let mut needs_wait = false;
            {
                let mut b = self.barrier.lock().unwrap();
                if !b.arrived.iter().any(|t| t == &table) {
                    b.arrived.push(table.clone());
                    needs_wait = true;
                }
                if b.arrived.len() >= 3 {
                    self.cv.notify_all();
                }
            }
            if needs_wait {
                let deadline = Instant::now() + Duration::from_millis(1500);
                let mut b = self.barrier.lock().unwrap();
                while b.arrived.len() < 3 {
                    let now = Instant::now();
                    if now >= deadline {
                        b.timed_out += 1;
                        break;
                    }
                    let (g, _) = self.cv.wait_timeout(b, deadline - now).unwrap();
                    b = g;
                }
                if b.arrived.len() >= 3 {
                    self.cv.notify_all();
                }
            }
            // Keep all three concurrent calls in flight long enough that any
            // per-batch fan-out (instead of per-table worker) exceeds cap 3.
            std::thread::sleep(Duration::from_millis(25));
            let mut b = self.barrier.lock().unwrap();
            b.active_phase2 -= 1;
        }
        Ok(())
    }
}

impl WriteSink for BarrierSink {
    fn insert(&self, table: &str, rows: &[JsonValue]) -> Result<(), DbError> {
        self.record(Call::Insert(table.to_string(), rows.to_vec()))
    }
    fn update_signal(&self, signal_id: &JsonValue, update_data: &JsonValue) -> Result<(), DbError> {
        self.record(Call::UpdateSignal(signal_id.clone(), update_data.clone()))
    }
    fn update_token_status(
        &self,
        experiment_id: &JsonValue,
        token_address: &JsonValue,
        status: &JsonValue,
        updated_at: &str,
    ) -> Result<(), DbError> {
        self.record(Call::UpdateTokenStatus(
            experiment_id.clone(),
            token_address.clone(),
            status.clone(),
            updated_at.to_string(),
        ))
    }
    fn upsert(&self, table: &str, rows: &[JsonValue], on_conflict: &str) -> Result<(), DbError> {
        self.record(Call::Upsert(
            table.to_string(),
            rows.to_vec(),
            on_conflict.to_string(),
        ))
    }
}

fn flatten_inserts(calls: &[Call], table: &str) -> Vec<JsonValue> {
    let mut out = Vec::new();
    for c in calls {
        if let Call::Insert(t, rows) = c {
            if t == table {
                out.extend(rows.iter().cloned());
            }
        }
    }
    out
}

fn insert_batch_sizes(calls: &[Call], table: &str) -> Vec<usize> {
    calls
        .iter()
        .filter_map(|c| match c {
            Call::Insert(t, rows) if t == table => Some(rows.len()),
            _ => None,
        })
        .collect()
}

#[test]
fn phase2_tables_concurrent_barrier_order_and_content() {
    let sink = BarrierSink::new();
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(NOW_MS);
    let sleeper = RecordingSleeper::new();
    let buf = BacktestWriteBuffer::new(&sink, Some(&logger), &clock, &sleeper, base_opts());
    let signals: Vec<JsonValue> = (0..250)
        .map(|i| jv(&format!(r#"{{"id":"s{}"}}"#, i)))
        .collect();
    let trades: Vec<JsonValue> = (0..600)
        .map(|i| jv(&format!(r#"{{"id":"t{}"}}"#, i)))
        .collect();
    let snapshots: Vec<JsonValue> = (0..600)
        .map(|i| jv(&format!(r#"{{"id":"p{}"}}"#, i)))
        .collect();
    let tokens: Vec<JsonValue> = (0..600)
        .map(|i| jv(&format!(r#"{{"token_address":"0x{}"}}"#, i)))
        .collect();
    for r in &signals {
        buf.add_signal_insert(r.clone());
    }
    for r in &trades {
        buf.add_trade_insert(r.clone());
    }
    for r in &snapshots {
        buf.add_snapshot_insert(r.clone());
    }
    for r in &tokens {
        buf.add_token_insert(r.clone());
    }
    buf.add_signal_update(jv("\"s0\""), jv(r#"{"executed":true}"#));
    buf.add_token_status_update(TokenStatusUpdate {
        experiment_id: jv("\"exp-1\""),
        token_address: jv("\"0x0\""),
        status: jv("\"bought\""),
    });
    let st = buf.flush(EXP);
    assert_eq!(st.signals_inserted, 250);
    assert_eq!(st.trades_inserted, 600);
    assert_eq!(st.snapshots_inserted, 600);
    assert_eq!(st.tokens_inserted, 600);
    assert_eq!(st.signals_updated, 1);
    assert_eq!(st.token_status_updated, 1);
    assert!(st.errors.is_empty());

    let bs = sink.barrier.lock().unwrap();
    assert_eq!(bs.timed_out, 0, "phase-2 tables must reach barrier concurrently");
    assert_eq!(bs.peak_phase2, 3, "exactly one worker per non-empty table (cap 3)");
    drop(bs);

    let calls = sink.calls.lock().unwrap().clone();
    assert_eq!(insert_batch_sizes(&calls, "strategy_signals"), vec![100, 100, 50]);
    assert_eq!(insert_batch_sizes(&calls, "trades"), vec![500, 100]);
    assert_eq!(insert_batch_sizes(&calls, "portfolio_snapshots"), vec![500, 100]);
    assert_eq!(insert_batch_sizes(&calls, "experiment_tokens"), vec![500, 100]);
    assert_eq!(flatten_inserts(&calls, "strategy_signals"), signals);
    assert_eq!(flatten_inserts(&calls, "trades"), trades);
    assert_eq!(flatten_inserts(&calls, "portfolio_snapshots"), snapshots);
    assert_eq!(flatten_inserts(&calls, "experiment_tokens"), tokens);

    // Phase barriers: all phase-1 signal inserts before all phase-2 inserts
    // before signal updates before token-status updates.
    let sig_positions: Vec<usize> = calls
        .iter()
        .enumerate()
        .filter(|(_, c)| matches!(c, Call::Insert(t, _) if t == "strategy_signals"))
        .map(|(i, _)| i)
        .collect();
    let p2_positions: Vec<usize> = calls
        .iter()
        .enumerate()
        .filter(|(_, c)| matches!(c, Call::Insert(t, _) if t != "strategy_signals"))
        .map(|(i, _)| i)
        .collect();
    let upd_idx = calls
        .iter()
        .position(|c| matches!(c, Call::UpdateSignal(_, _)))
        .unwrap();
    let status_idx = calls
        .iter()
        .position(|c| matches!(c, Call::UpdateTokenStatus(_, _, _, _)))
        .unwrap();
    assert!(sig_positions.iter().max().unwrap() < p2_positions.iter().min().unwrap());
    assert!(p2_positions.iter().max().unwrap() < &upd_idx);
    assert!(upd_idx < status_idx);
}

#[test]
fn phase2_error_isolation_retry_downgrade_and_conflict_swallow() {
    // 1) deterministic error on trades: batch fails -> single-row downgrade
    //    locates bad row; snapshots/tokens run concurrently and succeed.
    let sink = TestSink::with_fail(|c| match c {
        Call::Insert(t, rows) if t == "trades" => {
            let is_bad = rows.len() > 1
                || rows
                    .first()
                    .and_then(|r| r.get("id"))
                    .and_then(|v| v.as_str())
                    == Some("bad");
            if is_bad {
                Some(DbError::message(
                    "value too long for type character varying(50)",
                ))
            } else {
                None
            }
        }
        _ => None,
    });
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(NOW_MS);
    let sleeper = RecordingSleeper::new();
    let buf = BacktestWriteBuffer::new(&sink, Some(&logger), &clock, &sleeper, base_opts());
    let trades = vec![jv(r#"{"id":"bad","reason":"x"}"#), jv(r#"{"id":"good"}"#)];
    let snapshots = vec![jv(r#"{"id":"p1"}"#), jv(r#"{"id":"p2"}"#), jv(r#"{"id":"p3"}"#)];
    let tokens = vec![jv(r#"{"token_address":"0xA"}"#), jv(r#"{"token_address":"0xB"}"#)];
    for r in &trades {
        buf.add_trade_insert(r.clone());
    }
    for r in &snapshots {
        buf.add_snapshot_insert(r.clone());
    }
    for r in &tokens {
        buf.add_token_insert(r.clone());
    }
    let st = buf.flush(EXP);
    assert_eq!(st.trades_inserted, 1);
    assert_eq!(st.snapshots_inserted, 3);
    assert_eq!(st.tokens_inserted, 2);
    assert!(st.errors.is_empty());
    let calls = sink.calls();
    let trade_calls: Vec<usize> = calls
        .iter()
        .filter_map(|c| match c {
            Call::Insert(t, rows) if t == "trades" => Some(rows.len()),
            _ => None,
        })
        .collect();
    assert_eq!(trade_calls, vec![2, 1, 1], "batch fail + two single-row downgrades");
    let trade_single_ids: Vec<String> = calls
        .iter()
        .filter_map(|c| match c {
            Call::Insert(t, rows) if t == "trades" && rows.len() == 1 => {
                rows[0].get("id").and_then(|v| v.as_str()).map(|s| s.to_string())
            }
            _ => None,
        })
        .collect();
    assert_eq!(trade_single_ids, vec!["bad".to_string(), "good".to_string()]);
    assert_eq!(flatten_inserts(&calls, "portfolio_snapshots"), snapshots);
    assert_eq!(flatten_inserts(&calls, "experiment_tokens"), tokens);
    let errs: Vec<String> = logger
        .messages()
        .into_iter()
        .filter(|(l, _)| *l == LogLevel::Error)
        .map(|(_, m)| m)
        .collect();
    assert_eq!(errs.len(), 2);
    assert!(errs[0].contains("批量插入 trades 失败"));
    assert!(errs[1].contains("单条插入 trades 失败"));
    assert_eq!(
        logger
            .messages()
            .into_iter()
            .filter(|(l, _)| *l == LogLevel::Warn)
            .count(),
        0
    );

    // 2) transient exhausted on snapshots: no downgrade; other tables succeed.
    let sink2 = TestSink::with_fail(|c| match c {
        Call::Insert(t, _) if t == "portfolio_snapshots" => {
            Some(DbError::message("fetch failed"))
        }
        _ => None,
    });
    let logger2 = RecordingLogger::new();
    let opts2 = WriteBufferOptions {
        db_write_max_attempts: 2,
        db_write_retry_base_ms: 0.0,
        signal_update_concurrency: 8,
    };
    let buf2 = BacktestWriteBuffer::new(&sink2, Some(&logger2), &clock, &sleeper, opts2);
    for r in &trades {
        buf2.add_trade_insert(r.clone());
    }
    for r in &snapshots {
        buf2.add_snapshot_insert(r.clone());
    }
    for r in &tokens {
        buf2.add_token_insert(r.clone());
    }
    let st2 = buf2.flush(EXP);
    assert_eq!(st2.trades_inserted, 2);
    assert_eq!(st2.snapshots_inserted, 0);
    assert_eq!(st2.tokens_inserted, 2);
    let calls2 = sink2.calls();
    assert_eq!(
        calls2
            .iter()
            .filter(|c| matches!(c, Call::Insert(t, _) if t == "portfolio_snapshots"))
            .count(),
        2,
        "transient batch failure retried, never downgraded"
    );
    let msgs2 = logger2.messages();
    assert_eq!(
        msgs2
            .iter()
            .filter(|(l, m)| *l == LogLevel::Warn && m.contains("瞬断重试 1/2"))
            .count(),
        1
    );
    let errs2: Vec<String> = msgs2
        .iter()
        .filter(|(l, _)| *l == LogLevel::Error)
        .map(|(_, m)| m.clone())
        .collect();
    assert_eq!(errs2.len(), 1);
    assert!(errs2[0].contains("批量插入 portfolio_snapshots 失败: fetch failed (batch 1，已尝试2次)"));

    // 3) deterministic 23505 (constraint) never retried; downgrade singles fail.
    let sink3 = TestSink::with_fail(|c| match c {
        Call::Insert(_, _) => Some(DbError::with_code(
            "duplicate key value violates unique constraint",
            "23505",
        )),
        _ => None,
    });
    let logger3 = RecordingLogger::new();
    let opts3 = WriteBufferOptions {
        db_write_max_attempts: 4,
        db_write_retry_base_ms: 500.0,
        signal_update_concurrency: 8,
    };
    let buf3 = BacktestWriteBuffer::new(&sink3, Some(&logger3), &clock, &sleeper, opts3);
    buf3.add_trade_insert(jv(r#"{"id":"t1"}"#));
    buf3.add_trade_insert(jv(r#"{"id":"t2"}"#));
    let st3 = buf3.flush(EXP);
    assert_eq!(st3.trades_inserted, 0);
    assert_eq!(sink3.calls().len(), 3, "batch + 2 single-row downgrades, no retry");
    assert_eq!(
        logger3
            .messages()
            .into_iter()
            .filter(|(l, _)| *l == LogLevel::Warn)
            .count(),
        0
    );
    assert_eq!(
        logger3
            .messages()
            .into_iter()
            .filter(|(l, _)| *l == LogLevel::Error)
            .count(),
        3
    );
    assert!(sleeper.recorded().is_empty(), "no retry sleep on deterministic error");
}

#[test]
fn concurrent_flush_gate_drains_all_rows_exactly_once() {
    let sink = TestSink::new();
    sink.delay_ms.store(2, Ordering::SeqCst);
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(NOW_MS);
    let sleeper = RecordingSleeper::new();
    let buf = BacktestWriteBuffer::new(&sink, Some(&logger), &clock, &sleeper, base_opts());
    for i in 0..40 {
        buf.add_trade_insert(jv(&format!(r#"{{"id":"t{}"}}"#, i)));
    }
    let stats: Vec<WriteBufferStats> = std::thread::scope(|scope| {
        let b = &buf;
        let handles: Vec<_> = (0..4).map(|_| scope.spawn(move || b.flush(EXP))).collect();
        // Producer keeps enqueueing while flushes are in flight (swap-then-write).
        for i in 0..20 {
            buf.add_token_insert(jv(&format!(r#"{{"token_address":"0x{}"}}"#, i)));
        }
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });
    let tail = buf.flush(EXP);
    assert_eq!(buf.pending_count(), 0);
    assert!(!buf.is_flushing());
    let trades_total: usize = stats.iter().map(|s| s.trades_inserted).sum::<usize>() + tail.trades_inserted;
    let tokens_total: usize = stats.iter().map(|s| s.tokens_inserted).sum::<usize>() + tail.tokens_inserted;
    assert_eq!(trades_total, 40, "every trade written exactly once");
    assert_eq!(tokens_total, 20, "every token written exactly once");
    let calls = sink.calls();
    let t_rows = flatten_inserts(&calls, "trades");
    let tok_rows = flatten_inserts(&calls, "experiment_tokens");
    assert_eq!(t_rows.len(), 40);
    assert_eq!(tok_rows.len(), 20);
    // No duplicate ids across concurrent flushes.
    let mut t_ids: Vec<String> = t_rows
        .iter()
        .map(|r| r.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string())
        .collect();
    t_ids.sort();
    t_ids.dedup();
    assert_eq!(t_ids.len(), 40);
    assert_eq!(sink.active.load(Ordering::SeqCst), 0);
}
