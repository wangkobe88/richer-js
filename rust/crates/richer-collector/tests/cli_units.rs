mod support;

use richer_collector::cli::*;
use richer_collector::config::EnvConfig;
use richer_collector::sinks::{ClockAdvancingSleeper, RawLog, SharedClock};
use richer_collector::topic0::*;
use serde_json::json;
use support::*;

fn args(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

#[test]
fn cli_arg_validation() {
    let a = parse_args(&args(&["--from-block", "10", "--to-block", "20"])).unwrap();
    assert_eq!(a.from_block, 10);
    assert_eq!(a.to_block, 20);
    assert_eq!(a.platforms.len(), 2);
    assert!(!a.dry);
    // JS argVal only supports `--flag value` (space-separated); `--flag=value` is not recognized.
    assert!(parse_args(&args(&["--from-block=1", "--to-block=2"])).is_err());
    let b = parse_args(&args(&["--from-block", "1", "--to-block", "2", "--platforms", "flap", "--dry"])).unwrap();
    assert_eq!(b.platforms.len(), 1);
    assert_eq!(b.platforms[0].as_str(), "flap");
    assert!(b.dry);
    // JS Number()-based validation accepts integer-like strings ("1.0", "0x10"), rejects 1.5/-1
    let c = parse_args(&args(&["--from-block", "1.0", "--to-block", "0x10"])).unwrap();
    assert_eq!(c.from_block, 1);
    assert_eq!(c.to_block, 16);
    assert!(parse_args(&args(&["--from-block", "1.5", "--to-block", "2"])).is_err());
    // Unknown extra flags are ignored by JS argVal; empty --platforms falls back to default both
    let d = parse_args(&args(&["--from-block", "1", "--to-block", "2", "--bogus"])).unwrap();
    assert_eq!(d.platforms.len(), 2);
    let e = parse_args(&args(&["--from-block", "1", "--to-block", "2", "--platforms", ""])).unwrap();
    assert_eq!(e.platforms.len(), 2);
    // field order: comma-only list yields no platforms (JS filter(Boolean))
    let f = parse_args(&args(&["--from-block", "1", "--to-block", "2", "--platforms", ","])).unwrap();
    assert!(f.platforms.is_empty());
    assert!(parse_args(&args(&[])).is_err());
    assert!(parse_args(&args(&["--from-block", "10"])).unwrap_err().contains("to-block"));
    assert!(parse_args(&args(&["--from-block", "x", "--to-block", "2"])).is_err());
    assert!(parse_args(&args(&["--from-block", "-1", "--to-block", "2"])).is_err());
    assert!(parse_args(&args(&["--from-block", "5", "--to-block", "2"])).is_err());
    assert!(parse_args(&args(&["--from-block", "1", "--to-block", "2", "--platforms", "gang"])).unwrap_err().contains("未知平台"));
}

fn fm_log(tok: &str, symbol: &str, bn: &str, tx: &str) -> RawLog {
    RawLog {
        address: "0x5c952063c7fc8610ffdb798152d69f0b9550762b".into(),
        topics: vec![FM_TOKEN_CREATE_TOPIC0.into()],
        data: fm_create_data(tok, symbol, "1000000000000000000000000000"),
        block_number: Some(bn.into()),
        log_index: Some("0x0".into()),
        transaction_hash: tx.into(),
    }
}

fn fl_log(tok: &str, symbol: &str, bn: &str, tx: &str) -> RawLog {
    RawLog {
        address: "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0".into(),
        topics: vec![FL_TOKEN_CREATED_TOPIC0.into()],
        data: fl_create_data(tok, symbol, "1700000000", "9"),
        block_number: Some(bn.into()),
        log_index: Some("0x1".into()),
        transaction_hash: tx.into(),
    }
}

#[test]
fn cli_dry_write_and_readback_batches() {
    let tokfm = "0x00000000000000000000000000000000000000a1";
    let tokfl = "0x00000000000000000000000000000000000000a2";
    let logger = logger();
    let mut rpc = MockRpc::new();
    rpc.logs_by_range.insert((1, 2), Ok(vec![fm_log(tokfm, "FA", "0x1", "0xta")]));
    // FL: same range but MockRpc logs_by_range keyed only by range; second platform gets same key!
    // Use sequential `logs` queue instead for granularity: clear map.
    rpc.logs_by_range.clear();
    rpc.logs.push_back(Ok(vec![fm_log(tokfm, "FA", "0x1", "0xta")]));
    rpc.logs.push_back(Ok(vec![fl_log(tokfl, "FB", "0x1", "0xtb")]));
    rpc.block_ts.insert(1, Ok(Some(1700000000.0)));
    let mut db = MockDb::new();
    let args_a = parse_args(&args(&["--from-block", "1", "--to-block", "2", "--dry"])).unwrap();
    let mut rpc_dry = MockRpc::new();
    rpc_dry.logs_by_range.clear();
    rpc_dry.logs.push_back(Ok(vec![fm_log(tokfm, "FA", "0x1", "0xta")]));
    rpc_dry.logs.push_back(Ok(vec![fl_log(tokfl, "FB", "0x1", "0xtb")]));
    rpc_dry.block_ts.insert(1, Ok(Some(1700000000.0)));
    let out = run_backfill_cli(&args_a, &mut rpc_dry, &mut db, &EnvConfig::new(), logger.as_ref()).unwrap();
    assert!(out.dry);
    assert_eq!(out.head, 0);
    assert_eq!(out.rows.len(), 2);
    assert_eq!(out.wrote, 0);
    assert_eq!(out.readback, 0);
    assert_eq!(db.inserts.len(), 0);
    let row0 = &out.rows[0];
    assert_eq!(row0["kind"], "token_create");
    assert_eq!(row0["platform"], "fourmeme");
    assert_eq!(row0["token_address"], tokfm);
    assert_eq!(row0["block_time"], "2023-11-14T22:13:20.000Z");
    assert_eq!(row0["payload"]["symbol"], "FA");
    assert_eq!(out.rows[1]["platform"], "flap");
    assert_eq!(out.rows[1]["token_address"], tokfl);
    assert_eq!(out.rows[1]["payload"]["taxToken"], false);

    // non-dry: writes batch insert + readback select with 50-address chunks
    let args_b = parse_args(&args(&["--from-block", "1", "--to-block", "2"])).unwrap();
    let mut db_b = MockDb::new();
    db_b.select_queue.push_back(Ok(vec![])); // FM dedupe query
    db_b.select_queue.push_back(Ok(vec![])); // FL dedupe query
    db_b.select_queue.push_back(Ok(vec![json!({"token_address": tokfm}), json!({"token_address": tokfl})]));
    let out_b = run_backfill_cli(&args_b, &mut rpc, &mut db_b, &EnvConfig::new(), logger.as_ref()).unwrap();
    assert!(!out_b.dry);
    assert_eq!(out_b.rows.len(), 2);
    assert_eq!(out_b.wrote, 2);
    assert_eq!(out_b.readback, 2);
    assert_eq!(db_b.inserts.len(), 1);
    assert_eq!(db_b.inserts[0].0, "wss_events");
    assert_eq!(db_b.inserts[0].1.len(), 2);
    assert_eq!(db_b.selects.len(), 3); // 2 dedupe + 1 readback (both addresses in one 50 batch)
    assert_eq!(db_b.selects[2].table, "wss_events");
    assert!(db_b.selects[2].filters.iter().any(|f| matches!(f, richer_collector::sinks::DbFilter::In(c, v) if c == "token_address" && v.len() == 2)));

    // >100 rows writes in 100-row batches and readback in 50 batches
    let mut logs_fm = Vec::new();
    for i in 0..150u32 {
        let tok = format!("0x{:040x}", i + 1);
        logs_fm.push(fm_log(&tok, "X", "0x1", &format!("0xt{}", i)));
    }
    let mut rpc_big = MockRpc::new();
    rpc_big.logs_by_range.clear();
    rpc_big.logs.push_back(Ok(logs_fm));
    rpc_big.block_ts.insert(1, Ok(Some(1700000000.0)));
    let mut db_big = MockDb::new();
    for i in 0..150 {
        if i % 50 == 0 {
            db_big.select_queue.push_back(Ok(vec![json!({"token_address": format!("0x{:040x}", i + 1)})]));
        }
    }
    // dedupe select for decoded token list is per 50 -> 3 selects; readback per 50 -> 3 selects: total 6 queue entries
    let mut db_big2 = MockDb::new();
    for _ in 0..3 {
        db_big2.select_queue.push_back(Ok(vec![]));
    }
    for _ in 0..3 {
        db_big2.select_queue.push_back(Ok(vec![json!({"token_address": "0x1"})]));
    }
    let args_big = parse_args(&args(&["--from-block", "1", "--to-block", "2", "--platforms", "fourmeme"])).unwrap();
    let out_big = run_backfill_cli(&args_big, &mut rpc_big, &mut db_big2, &EnvConfig::new(), logger.as_ref()).unwrap();
    assert_eq!(out_big.rows.len(), 150);
    assert_eq!(out_big.wrote, 150);
    assert_eq!(db_big2.inserts.len(), 2);
    assert_eq!(db_big2.inserts[0].1.len(), 100);
    assert_eq!(db_big2.inserts[1].1.len(), 50);
    assert_eq!(out_big.readback, 3);
    assert_eq!(db_big2.selects.len(), 6);
    let _ = db_big;
}

#[test]
fn cli_capture_dry_write_errors_match_production_contract() {
    let tok = "0x00000000000000000000000000000000000000c1";
    let clock = SharedClock::new(0.0);
    let sleeper = ClockAdvancingSleeper::new(clock.clone());
    let mk_rpc = || {
        let mut rpc = MockRpc::new();
        rpc.block_number = Ok(77);
        rpc.logs.push_back(Ok(vec![fm_log(tok, "CAP", "0x5", "0xcapt1")]));
        rpc.block_ts.insert(5, Ok(Some(1700000000.0)));
        rpc
    };
    // --dry: stdout contract + no DB writes.
    {
        let mut rpc = mk_rpc();
        let mut db = MockDb::new();
        let cap = run_backfill_cli_capture(
            &args(&[
                "--from-block",
                "1",
                "--to-block",
                "10",
                "--platforms",
                "fourmeme",
                "--dry",
            ]),
            &mut rpc,
            &mut db,
            &EnvConfig::new(),
            &sleeper,
            &clock,
        );
        assert_eq!(cap.exit_code, 0);
        assert!(cap.error.is_none());
        assert_eq!(cap.stdout_lines[0], "块区间 1→10（当前 head=77，dry=true，platforms=fourmeme）");
        assert!(cap.stdout_lines.iter().any(|l| l.starts_with("fourmeme: {")));
        assert!(cap.stdout_lines.iter().any(|l| l.starts_with("  + fourmeme 2023-11-14T22:13:20.000Z ")));
        assert!(cap.stdout_lines.iter().any(|l| l == "[dry] 将补录 1 条，未写库"));
        assert!(cap.stderr_lines.is_empty());
        assert!(db.inserts.is_empty());
    }
    // Write failure -> exit 1, JS stack contract.
    {
        let mut rpc = mk_rpc();
        let mut db = MockDb::new();
        db.select_queue.push_back(Ok(vec![])); // dedupe lookup
        db.insert_error = Some(richer_collector::sinks::DbError::new("write down"));
        let cap = run_backfill_cli_capture(
            &args(&[
                "--from-block",
                "1",
                "--to-block",
                "10",
                "--platforms",
                "fourmeme",
            ]),
            &mut rpc,
            &mut db,
            &EnvConfig::new(),
            &sleeper,
            &clock,
        );
        assert_eq!(cap.exit_code, 1);
        assert_eq!(cap.error.as_deref(), Some("wss_events 写入失败: write down"));
        let tail = cap.stderr_lines.last().cloned().unwrap_or_default();
        assert!(tail.starts_with("FATAL Error: wss_events 写入失败: write down"));
        assert!(tail.contains("scripts/backfill-token-creates.cjs:122:26"));
    }
    // Readback failure -> exit 1 with readback stack frame.
    {
        let mut rpc = mk_rpc();
        let mut db = MockDb::new();
        db.select_queue.push_back(Ok(vec![])); // dedupe lookup
        db.select_queue
            .push_back(Err(richer_collector::sinks::DbError::new("readback down")));
        let cap = run_backfill_cli_capture(
            &args(&[
                "--from-block",
                "1",
                "--to-block",
                "10",
                "--platforms",
                "fourmeme",
            ]),
            &mut rpc,
            &mut db,
            &EnvConfig::new(),
            &sleeper,
            &clock,
        );
        assert_eq!(cap.exit_code, 1);
        assert_eq!(cap.error.as_deref(), Some("回读失败: readback down"));
        let tail = cap.stderr_lines.last().cloned().unwrap_or_default();
        assert!(tail.starts_with("FATAL Error: 回读失败: readback down"));
        assert!(tail.contains("scripts/backfill-token-creates.cjs:130:26"));
    }
    // Argument parse failure -> exit 1 plain usage on stderr.
    {
        let mut rpc = MockRpc::new();
        let mut db = MockDb::new();
        let cap = run_backfill_cli_capture(
            &args(&["--from-block", "x", "--to-block", "2"]),
            &mut rpc,
            &mut db,
            &EnvConfig::new(),
            &sleeper,
            &clock,
        );
        assert_eq!(cap.exit_code, 1);
        assert!(cap.stderr_lines[0].contains("--from-block/--to-block 非法"));
        assert!(cap.stdout_lines.is_empty());
    }
}
