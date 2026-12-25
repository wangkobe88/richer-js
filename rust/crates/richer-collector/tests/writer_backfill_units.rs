mod support;

use std::collections::VecDeque;

use richer_collector::config::EnvConfig;
use richer_collector::event_decode::parse_fm_token_create_info;
use richer_collector::sinks::*;
use richer_collector::token_create_backfill::*;
use richer_collector::types::*;
use richer_collector::wss_event_writer::*;
use serde_json::{json, Value};
use support::*;

fn info(token: &str, bt: Option<f64>) -> Value {
    let mut m = serde_json::Map::new();
    m.insert("token".into(), Value::String(token.into()));
    if let Some(t) = bt {
        m.insert("blockTimeMs".into(), json!(t));
    }
    m.insert("x".into(), json!(1));
    Value::Object(m)
}

#[test]
fn writer_a_bad_row_does_not_block_good_rows() {
    let logger = logger();
    let mut w = WssEventWriter::new(WssEventWriterConfig::default());
    let mut db = MockDb::new();
    let now = 1_700_000_000_000.0;
    w.start(logger.as_ref(), now);
    // Make "bad" row fail
    db.insert_handler = Some(Box::new(|row| {
        if row["token_address"].as_str() == Some("bad") {
            Err(DbError::new("bad row"))
        } else {
            Ok(())
        }
    }));
    w.enqueue("token_create", "fourmeme", &info("bad", Some(1000.0)), Some(&mut db), now, logger.as_ref());
    w.enqueue("token_create", "fourmeme", &info("good1", Some(2000.0)), Some(&mut db), now, logger.as_ref());
    assert_eq!(w.stats.events_written, 1);
    assert_eq!(w.queue.len(), 1);
    assert_eq!(w.stats.events_failed, 0);
    w.flush(&mut db, now, logger.as_ref());
    assert_eq!(w.stats.events_failed, 1);
    assert_eq!(w.queue.len(), 1);
    assert_eq!(w.queue[0].token_address.as_str(), Some("bad"));
    // heal db, flush succeeds
    db.insert_handler = None;
    w.flush(&mut db, now, logger.as_ref());
    assert_eq!(w.queue.len(), 0);
    assert_eq!(w.stats.events_written, 2);
}

#[test]
fn writer_b_enqueue_during_flush_not_lost() {
    let logger = logger();
    let mut w = WssEventWriter::new(WssEventWriterConfig::default());
    let now = 1_700_000_000_000.0;
    // Start before enqueue with DB failing -> queue everything
    let mut fail_db = MockDb::new();
    fail_db.insert_error = Some(DbError::new("down"));
    w.start(logger.as_ref(), now);
    w.enqueue("a", "fourmeme", &info("a", None), Some(&mut fail_db), now, logger.as_ref());
    w.enqueue("a", "fourmeme", &info("b", None), Some(&mut fail_db), now, logger.as_ref());
    assert_eq!(w.queue.len(), 2);
    let mut ok_db = MockDb::new();
    let inject_row = WssEventRow::build("token_create", "flap", &info("c", None));
    let mut injected = false;
    w.flush_with_inject(&mut ok_db, now, logger.as_ref(), &mut |_n| {
        if !injected {
            injected = true;
            Some(inject_row.clone())
        } else {
            None
        }
    });
    assert_eq!(w.queue.len(), 0);
    assert_eq!(w.stats.events_written, 3);
    assert_eq!(ok_db.inserts.len(), 3);
}

#[test]
fn writer_c_watermark_throttle_recover_and_realert() {
    let logger = logger();
    let mut cfg = WssEventWriterConfig::default();
    cfg.event_alert_threshold_rows = 2.0;
    cfg.event_alert_re_alert_ms = 1000.0;
    let mut w = WssEventWriter::new(cfg);
    let mut db = MockDb::new();
    db.insert_error = Some(DbError::new("down"));
    let t0 = 1_700_000_000_000.0;
    w.start(logger.as_ref(), t0);
    for i in 0..3 {
        w.enqueue("k", "fourmeme", &info(&format!("t{}", i), None), Some(&mut db), t0, logger.as_ref());
    }
    // len=3 > 2 -> alert 1 at t0
    assert_eq!(w.stats.queue_alerts, 1);
    assert_eq!(w.stats.queue_peak, 3);
    // push more within re-alert window: no re-alert, peak updates though queuePeak is max always
    w.enqueue("k", "fourmeme", &info("t3", None), Some(&mut db), t0 + 500.0, logger.as_ref());
    assert_eq!(w.stats.queue_alerts, 1);
    assert_eq!(w.stats.queue_peak, 4);
    // after window re-alert
    w.enqueue("k", "fourmeme", &info("t4", None), Some(&mut db), t0 + 1500.0, logger.as_ref());
    assert_eq!(w.stats.queue_alerts, 2);
    // drop below threshold -> one recovery info
    db.insert_error = None;
    w.flush(&mut db, t0 + 1600.0, logger.as_ref());
    assert_eq!(w.queue.len(), 0);
    assert!(logger.messages().iter().any(|m| m.contains("重试队列回落")));
    // re-exceed later -> alert 3
    db.insert_error = Some(DbError::new("down"));
    for i in 0..3 {
        w.enqueue("k", "fourmeme", &info(&format!("x{}", i), None), Some(&mut db), t0 + 3000.0 + i as f64, logger.as_ref());
    }
    assert_eq!(w.stats.queue_alerts, 3);
}

#[test]
fn writer_d_stop_residual_kind_dedupe_and_idempotent() {
    let logger = logger();
    let mut cfg = WssEventWriterConfig::default();
    cfg.event_alert_threshold_rows = 2.0;
    let mut w = WssEventWriter::new(cfg);
    let mut db = MockDb::new();
    db.insert_error = Some(DbError::new("down"));
    let t0 = 1_700_000_000_000.0;
    w.start(logger.as_ref(), t0);
    w.enqueue("token_create", "fourmeme", &info("a", None), Some(&mut db), t0, logger.as_ref());
    w.enqueue("graduation", "flap", &info("b", None), Some(&mut db), t0, logger.as_ref());
    w.enqueue("token_create", "flap", &info("c", None), Some(&mut db), t0, logger.as_ref());
    w.stop(&mut db, t0 + 1.0, logger.as_ref());
    assert!(logger.contains("停机残余 3 条 event 未落库（kind=token_create,graduation）"));
    assert_eq!(w.queue.len(), 3);
    // idempotent stop
    w.stop(&mut db, t0 + 2.0, logger.as_ref());
    assert_eq!(w.stats.events_failed, 3);
    // getStats
    let s = w.get_stats();
    assert_eq!(s["eventsWritten"], 0);
    assert_eq!(s["eventsFailed"], 3);
    assert_eq!(s["queuePeak"], 3);
    assert_eq!(s["queueAlerts"], 1);
    assert_eq!(s["queueLength"], 3);
}

#[test]
fn writer_e_defaults_and_watermark_boundaries() {
    let c = WssEventWriterConfig::from_json(None);
    assert_eq!(c.event_retry_ms, 30000.0);
    assert_eq!(c.event_alert_threshold_rows, 1000.0);
    assert_eq!(c.event_alert_re_alert_ms, 600000.0);
    let c0 = WssEventWriterConfig::from_json(Some(&json!({"eventRetryMs": 0, "eventAlertThresholdRows": 0, "eventAlertReAlertMs": 0})));
    assert_eq!(c0.event_retry_ms, 30000.0); // || fallback
    assert_eq!(c0.event_alert_threshold_rows, 0.0); // ?? keeps 0
    assert_eq!(c0.event_alert_re_alert_ms, 0.0);
    let logger = logger();
    let mut w = WssEventWriter::new(c0);
    let mut db = MockDb::new();
    db.insert_error = Some(DbError::new("down"));
    let t0 = 1_700_000_000_000.0;
    w.start(logger.as_ref(), t0);
    w.enqueue("k", "fourmeme", &info("a", None), Some(&mut db), t0, logger.as_ref());
    assert_eq!(w.stats.queue_alerts, 1); // len 1 > 0
}

#[test]
fn writer_f_lifecycle_boundaries_q7() {
    let logger = logger();
    let mut w = WssEventWriter::new(WssEventWriterConfig::default());
    let mut db = MockDb::new();
    let t0 = 1_700_000_000_000.0;
    // start-before-enqueue: queued (no write attempted), then start + flush writes it
    w.enqueue("token_create", "fourmeme", &info("early", Some(5000.0)), Some(&mut db), t0, logger.as_ref());
    assert_eq!(w.queue.len(), 1);
    assert_eq!(db.inserts.len(), 0);
    assert!(logger.messages().iter().any(|m| m.contains("event 落库失败进重试队列")));
    w.start(logger.as_ref(), t0);
    w.pump_timers(t0 + 30000.0, &mut db, logger.as_ref());
    assert_eq!(w.queue.len(), 0);
    assert_eq!(db.inserts.len(), 1);
    // row shape
    let row = &db.inserts[0].1[0];
    assert_eq!(row["kind"], "token_create");
    assert_eq!(row["platform"], "fourmeme");
    assert_eq!(row["token_address"], "early");
    assert_eq!(row["block_time"], "1970-01-01T00:00:05.000Z");
    assert_eq!(row["payload"]["token"], "early");
    // stop-after-enqueue still attempts write
    w.stop(&mut db, t0 + 31000.0, logger.as_ref());
    w.enqueue("graduation", "flap", &info("after", None), Some(&mut db), t0 + 32000.0, logger.as_ref());
    assert_eq!(db.inserts.len(), 2);
    assert_eq!(w.stats.events_written, 2);
    // stop-after-enqueue failing goes to queue without auto flush
    db.insert_error = Some(DbError::new("down"));
    w.enqueue("graduation", "flap", &info("after2", None), Some(&mut db), t0 + 33000.0, logger.as_ref());
    assert_eq!(w.queue.len(), 1);
}

// ── Backfill flow tests ────────────────────────────────────────────────

fn fm_create_data(token: &str, symbol: &str) -> String {
    let creator = pad_addr("0x1111111111111111111111111111111111111111");
    let tok = pad_addr(token);
    let req = pad_u256("7");
    let total = pad_u256("1000000000000000000000000000");
    // dynamic strings: head has 8 words; two strings start after 8 words
    let name = symbol;
    // string1 offset 256 bytes (0x100), string2 after
    let s1_tail = abi_string_tail(name);
    let s1_bytes = s1_tail.len() / 2;
    let off2 = 8 * 32 + s1_bytes;
    let s2_tail = abi_string_tail(symbol);
    let mut data = String::new();
    data.push_str(&creator);
    data.push_str(&tok);
    data.push_str(&req);
    data.push_str(&pad_u256(&format!("{}", 8 * 32)));
    data.push_str(&pad_u256(&format!("{}", off2)));
    data.push_str(&total);
    data.push_str(&pad_u256("0"));
    data.push_str(&pad_u256("0"));
    data.push_str(&s1_tail);
    data.push_str(&s2_tail);
    format!("0x{}", data)
}

fn raw_log(token: &str, symbol: &str, bn: &str, li: &str, tx: &str) -> RawLog {
    RawLog {
        address: "0x5c952063c7fc8610ffdb798152d69f0b9550762b".into(),
        topics: vec![richer_collector::topic0::FM_TOKEN_CREATE_TOPIC0.to_string()],
        data: fm_create_data(token, symbol),
        block_number: Some(bn.into()),
        log_index: Some(li.into()),
        transaction_hash: tx.into(),
    }
}

fn fm_decode(log_like: &Value, block_time_ms: f64) -> Result<Option<Value>, String> {
    let data = log_like["data"].as_str().unwrap_or("0x");
    let bn = parse_int_hex(log_like.get("blockNumber"));
    let tx = log_like.get("transactionHash").and_then(|v| v.as_str());
    parse_fm_token_create_info(data, bn, block_time_ms, tx).map(Some)
}

#[test]
fn backfill_flow_skip_order_and_range_override() {
    use richer_collector::event_decode::parse_fm_token_create_info;
    let logger = logger();
    let mut rpc = MockRpc::new();
    let mut db = MockDb::new();
    let mut cb = RecordingCallbacks { enable_backfill: true, ..Default::default() };
    let cfg = normalize_token_create_backfill_config(None).unwrap();
    // dry run first
    {
        let mut dec = fm_decode;
        let opts = BackfillOpts {
            platform: "fourmeme".into(), module_name: "m".into(), addresses: vec!["a".into()],
            topic0: FM_TOPIC.into(), decode_log: &mut dec, callbacks: &mut cb, logger: logger.as_ref(),
            config: cfg.clone(), rpc: Some(&mut rpc), db: Some(&mut db), dry_run: true, range_override: None,
        };
        let r = backfill_missed_token_creates(opts).unwrap();
        assert_eq!(r["skipped"], "dry_run");
    }
    // disabled
    {
        let mut dec = fm_decode;
        let mut c2 = cfg.clone(); c2.enabled = false;
        let opts = BackfillOpts {
            platform: "fourmeme".into(), module_name: "m".into(), addresses: vec!["a".into()],
            topic0: FM_TOPIC.into(), decode_log: &mut dec, callbacks: &mut cb, logger: logger.as_ref(),
            config: c2, rpc: Some(&mut rpc), db: Some(&mut db), dry_run: false, range_override: None,
        };
        assert_eq!(backfill_missed_token_creates(opts).unwrap()["skipped"], "disabled");
    }
    // no_address
    {
        let mut dec = fm_decode;
        let opts = BackfillOpts {
            platform: "fourmeme".into(), module_name: "m".into(), addresses: vec![],
            topic0: FM_TOPIC.into(), decode_log: &mut dec, callbacks: &mut cb, logger: logger.as_ref(),
            config: cfg.clone(), rpc: Some(&mut rpc), db: Some(&mut db), dry_run: false, range_override: None,
        };
        assert_eq!(backfill_missed_token_creates(opts).unwrap()["skipped"], "no_address");
    }
    // no_callback
    {
        let mut dec = fm_decode;
        let mut cb2 = RecordingCallbacks::default();
        let opts = BackfillOpts {
            platform: "fourmeme".into(), module_name: "m".into(), addresses: vec!["a".into()],
            topic0: FM_TOPIC.into(), decode_log: &mut dec, callbacks: &mut cb2, logger: logger.as_ref(),
            config: cfg.clone(), rpc: Some(&mut rpc), db: Some(&mut db), dry_run: false, range_override: None,
        };
        assert_eq!(backfill_missed_token_creates(opts).unwrap()["skipped"], "no_callback");
    }
    // bad rangeOverride throws
    {
        let mut dec = fm_decode;
        let opts = BackfillOpts {
            platform: "fourmeme".into(), module_name: "m".into(), addresses: vec!["a".into()],
            topic0: FM_TOPIC.into(), decode_log: &mut dec, callbacks: &mut cb, logger: logger.as_ref(),
            config: cfg.clone(), rpc: Some(&mut rpc), db: Some(&mut db), dry_run: false,
            range_override: Some(json!({"fromBlock": 10, "toBlock": 5})),
        };
        let err = backfill_missed_token_creates(opts).unwrap_err();
        assert!(err.contains("rangeOverride 非法"));
    }
    // missing provider / db
    {
        let mut dec = fm_decode;
        let rpc_none: Option<&mut MockRpc> = None;
        let opts = BackfillOpts {
            platform: "fourmeme".into(), module_name: "m".into(), addresses: vec!["a".into()],
            topic0: FM_TOPIC.into(), decode_log: &mut dec, callbacks: &mut cb, logger: logger.as_ref(),
            config: cfg.clone(), rpc: rpc_none, db: Some(&mut db), dry_run: false, range_override: None,
        };
        assert_eq!(backfill_missed_token_creates(opts).unwrap_err(), "TokenCreate 回填缺少 provider");
    }
    {
        let mut dec = fm_decode;
        let db_none: Option<&mut MockDb> = None;
        let opts = BackfillOpts {
            platform: "fourmeme".into(), module_name: "m".into(), addresses: vec!["a".into()],
            topic0: FM_TOPIC.into(), decode_log: &mut dec, callbacks: &mut cb, logger: logger.as_ref(),
            config: cfg.clone(), rpc: Some(&mut rpc), db: db_none, dry_run: false, range_override: None,
        };
        assert_eq!(backfill_missed_token_creates(opts).unwrap_err(), "TokenCreate 回填缺少 supabase client");
    }
    let _ = parse_fm_token_create_info;
}
const FM_TOPIC: &str = "0x396d5e902b675b032348d3d2e9517ee8f0c4a926603fbc075d3d282ff00cad20";

#[test]
fn backfill_flow_full_watermark_chunk_retry_decode_dedupe() {
    let logger = logger();
    let mut rpc = MockRpc::new();
    let mut db = MockDb::new();
    let cfg = normalize_token_create_backfill_config(None).unwrap();
    // no watermark -> skipped
    {
        let mut dec = fm_decode;
        let mut cb = RecordingCallbacks { enable_backfill: true, ..Default::default() };
        let opts = BackfillOpts {
            platform: "fourmeme".into(), module_name: "m".into(), addresses: vec!["a".into()],
            topic0: FM_TOPIC.into(), decode_log: &mut dec, callbacks: &mut cb, logger: logger.as_ref(),
            config: cfg.clone(), rpc: Some(&mut rpc), db: Some(&mut db), dry_run: false, range_override: None,
        };
        assert_eq!(backfill_missed_token_creates(opts).unwrap()["skipped"], "no_watermark");
    }
    // watermark query: db returns one row blockNumber 1000; head=1100; plan with overlap 50 -> 950..1100/chunk 5000 -> one chunk
    db.select_queue.push_back(Ok(vec![json!({"payload": {"blockNumber": 1000}, "block_time": "2026-01-01T00:00:00Z"})]));
    rpc.block_number = Ok(1100);
    let tok1 = "0x00000000000000000000000000000000000000a1";
    let tok2 = "0x00000000000000000000000000000000000000a2";
    let tok3 = "0x00000000000000000000000000000000000000a3";
    // chunk: logs tok1 dup twice, tok2, tok3(bad data decode fail)
    let mut bad = raw_log(tok3, "T3", "0x3e8", "0x0", "0xtx3");
    bad.data = "0x1234".into();
    rpc.logs_by_range.insert((950, 1100), Ok(vec![
        raw_log(tok1, "T1", "0x3e8", "0x0", "0xtx1"),
        raw_log(tok1, "T1", "0x3e8", "0x1", "0xtx1b"),
        raw_log(tok2, "T2", "0x3e8", "0x2", "0xtx2"),
        bad,
    ]));
    rpc.block_ts.insert(1000, Ok(Some(1700000000.0)));
    // DB dedupe select returns existing tok2
    db.select_queue.push_back(Ok(vec![json!({"token_address": tok2})]));
    let mut cb = RecordingCallbacks { enable_backfill: true, ..Default::default() };
    let summary;
    {
        let mut dec = fm_decode;
        let rpc_ref = &mut rpc;
        let db_ref = &mut db;
        let opts = BackfillOpts {
            platform: "fourmeme".into(), module_name: "FourMemeAnkrWsCollector".into(),
            addresses: vec!["0x5c952063c7fc8610ffdb798152d69f0b9550762b".into()],
            topic0: FM_TOPIC.into(), decode_log: &mut dec, callbacks: &mut cb, logger: logger.as_ref(),
            config: cfg.clone(), rpc: Some(rpc_ref), db: Some(db_ref), dry_run: false, range_override: None,
        };
        summary = backfill_missed_token_creates(opts).unwrap();
    }
    assert_eq!(summary["fromBlock"], 950);
    assert_eq!(summary["toBlock"], 1100);
    assert_eq!(summary["truncated"], false);
    assert_eq!(summary["watermark"], 1000);
    assert_eq!(summary["logs"], 4);
    assert_eq!(summary["decoded"], 2); // tok1 (dedupe in-batch) + tok2; bad decode failed
    assert_eq!(summary["existing"], 1);
    assert_eq!(summary["inserted"], 1);
    assert_eq!(summary["decodeFailed"], 1);
    assert_eq!(cb.backfill.len(), 1);
    assert_eq!(cb.backfill[0]["token"], tok1);
    // info field checks
    assert_eq!(cb.backfill[0]["symbol"], "T1");
    assert_eq!(cb.backfill[0]["totalSupply"], 1e9f64);
    assert_eq!(cb.backfill[0]["blockTimeMs"], 1700000000000.0);
    assert_eq!(cb.backfill[0]["blockNumber"], 1000);
    assert!(logger.contains("TokenCreate 启动回填完成"));
}

#[test]
fn backfill_range_override_getlogs_retry_and_empty() {
    let logger = logger();
    let mut rpc = MockRpc::new();
    let mut db = MockDb::new();
    let cfg = normalize_token_create_backfill_config(None).unwrap();
    // getLogs fails 3x -> throw
    rpc.logs.push_back(Err("r1".into()));
    rpc.logs.push_back(Err("r2".into()));
    rpc.logs.push_back(Err("r3".into()));
    {
        let mut dec = fm_decode;
        let mut cb = RecordingCallbacks { enable_backfill: true, ..Default::default() };
        let opts = BackfillOpts {
            platform: "fourmeme".into(), module_name: "m".into(), addresses: vec!["a".into()],
            topic0: FM_TOPIC.into(), decode_log: &mut dec, callbacks: &mut cb, logger: logger.as_ref(),
            config: cfg.clone(), rpc: Some(&mut rpc), db: Some(&mut db), dry_run: false,
            range_override: Some(json!({"fromBlock": 1, "toBlock": 2})),
        };
        let err = backfill_missed_token_creates(opts).unwrap_err();
        assert!(err.starts_with("getLogs 1-2 失败: r3"), "{}", err);
    }
    // empty logs summary
    rpc.logs.push_back(Ok(vec![]));
    {
        let mut dec = fm_decode;
        let mut cb = RecordingCallbacks { enable_backfill: true, ..Default::default() };
        let opts = BackfillOpts {
            platform: "fourmeme".into(), module_name: "m".into(), addresses: vec!["a".into()],
            topic0: FM_TOPIC.into(), decode_log: &mut dec, callbacks: &mut cb, logger: logger.as_ref(),
            config: cfg.clone(), rpc: Some(&mut rpc), db: Some(&mut db), dry_run: false,
            range_override: Some(json!({"fromBlock": 1, "toBlock": 2})),
        };
        let s = backfill_missed_token_creates(opts).unwrap();
        assert_eq!(s["logs"], 0);
        assert_eq!(s["watermark"], Value::Null);
    }
    // getBlock failure -> throw
    rpc.logs_by_range.insert((1, 2), Ok(vec![raw_log("0x00000000000000000000000000000000000000a9", "A", "0x5", "0x0", "0xt")]));
    rpc.block_ts.insert(5, Ok(None));
    {
        let mut dec = fm_decode;
        let mut cb = RecordingCallbacks { enable_backfill: true, ..Default::default() };
        let opts = BackfillOpts {
            platform: "fourmeme".into(), module_name: "m".into(), addresses: vec!["a".into()],
            topic0: FM_TOPIC.into(), decode_log: &mut dec, callbacks: &mut cb, logger: logger.as_ref(),
            config: cfg.clone(), rpc: Some(&mut rpc), db: Some(&mut db), dry_run: false,
            range_override: Some(json!({"fromBlock": 1, "toBlock": 2})),
        };
        let err = backfill_missed_token_creates(opts).unwrap_err();
        assert_eq!(err, "getBlock 5 失败: empty");
    }
    // chunking: 5000 chunk over 1..6000 -> two ranges; second fails after retries -> whole throw
    let mut cfg2 = cfg.clone();
    cfg2.chunk_blocks = 5000.0;
    rpc.logs_by_range.clear();
    rpc.logs_by_range.insert((1, 5000), Ok(vec![]));
    rpc.logs_by_range.insert((5001, 6000), Err("boom".into()));
    {
        let mut dec = fm_decode;
        let mut cb = RecordingCallbacks { enable_backfill: true, ..Default::default() };
        let opts = BackfillOpts {
            platform: "fourmeme".into(), module_name: "m".into(), addresses: vec!["a".into()],
            topic0: FM_TOPIC.into(), decode_log: &mut dec, callbacks: &mut cb, logger: logger.as_ref(),
            config: cfg2, rpc: Some(&mut rpc), db: Some(&mut db), dry_run: false,
            range_override: Some(json!({"fromBlock": 1, "toBlock": 6000})),
        };
        let err = backfill_missed_token_creates(opts).unwrap_err();
        assert!(err.contains("getLogs 5001-6000 失败: boom"), "{}", err);
    }
    let _ = VecDeque::<u8>::new();
    let _ = EnvConfig::new();
}

#[test]
fn backfill_backoff_sleeps_advance_injected_clock_and_workers_run_8() {
    let logger = logger();
    let cfg = normalize_token_create_backfill_config(None).unwrap();
    // getLogs two failures then empty result -> sleeps 250 + 500.
    {
        let mut rpc = MockRpc::new();
        rpc.logs.push_back(Err("r1".into()));
        rpc.logs.push_back(Err("r2".into()));
        rpc.logs.push_back(Ok(vec![]));
        let mut db = MockDb::new();
        let clock = SharedClock::new(1000.0);
        let sleeper = ClockAdvancingSleeper::new(clock.clone());
        let mut dec = fm_decode;
        let mut cb = RecordingCallbacks { enable_backfill: true, ..Default::default() };
        let opts = BackfillOpts {
            platform: "fourmeme".into(),
            module_name: "m".into(),
            addresses: vec!["a".into()],
            topic0: FM_TOPIC.into(),
            decode_log: &mut dec,
            callbacks: &mut cb,
            logger: logger.as_ref(),
            config: cfg.clone(),
            rpc: Some(&mut rpc),
            db: Some(&mut db),
            dry_run: false,
            range_override: Some(json!({"fromBlock": 1, "toBlock": 2})),
        };
        let s = backfill_missed_token_creates_with(opts, &sleeper, &clock).unwrap();
        assert_eq!(s["logs"], 0);
        assert_eq!(clock.now_ms(), 1750.0);
    }
    // 9 unique blocks with 8 workers: block 1 fails -> retries 200/400; block 9
    // starts as soon as a worker succeeds instead of waiting for the retry.
    {
        let mut rpc = MockRpc::new();
        let logs: Vec<RawLog> = (1u64..=9)
            .map(|i| {
                let tok = format!("0x{:040x}", i);
                let bn = format!("0x{:x}", i);
                let li = format!("0x{:x}", i - 1);
                raw_log(&tok, &format!("T{}", i), &bn, &li, &format!("0xt{}", i))
            })
            .collect();
        rpc.logs_by_range.insert((1, 20), Ok(logs));
        for b in 2u64..=9 {
            rpc.block_ts.insert(b, Ok(Some(1700000000.0 + b as f64)));
        }
        rpc.block_ts.insert(1, Err("down".into()));
        let mut db = MockDb::new();
        let clock = SharedClock::new(0.0);
        let sleeper = ClockAdvancingSleeper::new(clock.clone());
        let mut dec = fm_decode;
        let mut cb = RecordingCallbacks { enable_backfill: true, ..Default::default() };
        let opts = BackfillOpts {
            platform: "fourmeme".into(),
            module_name: "m".into(),
            addresses: vec!["a".into()],
            topic0: FM_TOPIC.into(),
            decode_log: &mut dec,
            callbacks: &mut cb,
            logger: logger.as_ref(),
            config: cfg.clone(),
            rpc: Some(&mut rpc),
            db: Some(&mut db),
            dry_run: false,
            range_override: Some(json!({"fromBlock": 1, "toBlock": 20})),
        };
        let err = backfill_missed_token_creates_with(opts, &sleeper, &clock).unwrap_err();
        assert_eq!(err, "getBlock 1 失败: down");
        assert_eq!(rpc.block_ts_calls, vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 1, 1]);
        assert_eq!(clock.now_ms(), 600.0);
    }
    // getBlock failure on a single block retries 200 + 400.
    {
        let mut rpc = MockRpc::new();
        rpc.logs_by_range.insert(
            (1, 2),
            Ok(vec![raw_log(
                "0x00000000000000000000000000000000000000a9",
                "A",
                "0x5",
                "0x0",
                "0xt",
            )]),
        );
        rpc.block_ts.insert(5, Err("boom".into()));
        let mut db = MockDb::new();
        let clock = SharedClock::new(0.0);
        let sleeper = ClockAdvancingSleeper::new(clock.clone());
        let mut dec = fm_decode;
        let mut cb = RecordingCallbacks { enable_backfill: true, ..Default::default() };
        let opts = BackfillOpts {
            platform: "fourmeme".into(),
            module_name: "m".into(),
            addresses: vec!["a".into()],
            topic0: FM_TOPIC.into(),
            decode_log: &mut dec,
            callbacks: &mut cb,
            logger: logger.as_ref(),
            config: cfg.clone(),
            rpc: Some(&mut rpc),
            db: Some(&mut db),
            dry_run: false,
            range_override: Some(json!({"fromBlock": 1, "toBlock": 2})),
        };
        let err = backfill_missed_token_creates_with(opts, &sleeper, &clock).unwrap_err();
        assert_eq!(err, "getBlock 5 失败: boom");
        assert_eq!(clock.now_ms(), 600.0);
    }
}

#[test]
fn writer_f_stop_then_start_reopens_and_drains_retry_queue() {
    // QA M5 N3: stop() sets stopped=true; a same-process start() must re-open
    // the retry timer (clear stopped) so the queued rows drain instead of
    // staying stuck forever; a second stop stays idempotent.
    let logger = logger();
    let mut w = WssEventWriter::new(WssEventWriterConfig::default());
    let mut db = MockDb::new();
    db.insert_error = Some(DbError::new("down"));
    let t0 = 1_700_000_000_000.0;
    w.start(logger.as_ref(), t0);
    w.enqueue("token_create", "fourmeme", &info("a", None), Some(&mut db), t0, logger.as_ref());
    assert_eq!(w.queue.len(), 1);
    w.stop(&mut db, t0 + 1.0, logger.as_ref());
    assert!(w.stopped);
    assert_eq!(w.queue.len(), 1);
    // DB heals; re-open the writer in the same process.
    db.insert_error = None;
    w.start(logger.as_ref(), t0 + 2.0);
    assert!(!w.stopped, "start() must clear stopped");
    assert!(w.started);
    let retry = w.cfg.event_retry_ms;
    w.pump_timers(t0 + 2.0 + retry, &mut db, logger.as_ref());
    assert_eq!(w.queue.len(), 0, "re-opened writer must drain queued rows");
    assert_eq!(w.stats.events_written, 1);
    // stop is idempotent (second stop no-op, no extra failures/writes).
    w.stop(&mut db, t0 + 10.0, logger.as_ref());
    w.stop(&mut db, t0 + 11.0, logger.as_ref());
    assert_eq!(w.stats.events_written, 1);
    assert_eq!(w.queue.len(), 0);
}
