//! Regression tests for M2 first-batch QA blocking items B1–B9.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};

use richer_backtest::gzip;
use richer_backtest::js_json;
use richer_backtest::logging::{LogLevel, RecordingLogger};
use richer_backtest::runtime::RecordingSleeper;
use richer_backtest::task_result::{collect_task_result, TaskLogFile, TaskResultInput};
use richer_backtest::tick_cache::codec::{TickCacheError, TickRow};
use richer_backtest::tick_cache::state::{GetOrFetchArgs, TickCache, TickSource};

fn tmp_dir(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "richer-m2-qa-{}-{}-{}",
        name,
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

// ── B1 / B2: JSON parser robustness + lone surrogate accepted difference ──

#[test]
fn b1_json_parser_malformed_inputs_never_panic() {
    // Non-char-boundary after \u must be an Err, not a slice panic.
    assert!(js_json::parse_json("\"\\u你你\"").is_err());
    assert!(js_json::parse_json("\"\\ud800\\u你你\"").is_err());
    // '+' is not a hex digit (previously accepted as "ģ").
    assert!(js_json::parse_json("\"\\u+123\"").is_err());
    // Uppercase hex is valid; \u4e2d = 中.
    assert_eq!(
        js_json::parse_json("\"\\u4E2D\"").unwrap().as_str(),
        Some("中")
    );
    assert_eq!(
        js_json::parse_json("\"\\u4e2d\"").unwrap().as_str(),
        Some("中")
    );
    // Raw ASCII control characters are invalid JSON.
    assert!(js_json::parse_json("\"a\u{0001}b\"").is_err());
    // 100k nested '[' must return Err, not stack overflow/abort.
    let deep = "[".repeat(100_000);
    let err = js_json::parse_json(&deep).unwrap_err();
    assert!(err.contains("maximum nesting depth") || err.contains("Unexpected"), "{}", err);
    let deep_obj = "{\"a\":".repeat(10_000) + "1" + &"}".repeat(10_000);
    assert!(js_json::parse_json(&deep_obj).is_err());
    // Invalid escapes / truncated \u.
    for bad in [
        "\"\\u12\"",
        "\"\\u12G4\"",
        "\"\\u-123\"",
        "\"\\u 123\"",
        "\"\\u",
        "\"\\x41\"",
    ] {
        assert!(js_json::parse_json(bad).is_err(), "should reject {:?}", bad);
    }
}


#[test]
fn b1_json_parser_random_malformed_fuzz_no_panic() {
    // Deterministic fuzz over JSON-ish alphabet (quotes, backslashes, \u,
    // CJK/emoji, controls) — any malformed input must return Err, never panic.
    let alphabet: Vec<&str> = vec![
        "\"", "\\", "u", "d", "8", "0", "1", "a", "F", "+", "-", "{", "}", "[", "]", ",", ":",
        "你", "😀", "\\u", "\\ud800", "\\udc00", "\\u+123", "\\u12", "true", "1e", "null",
        "\\u001f", "\n", "\t", " ", "\r", "\\u4e2d", "\\u你", "0",
    ];
    let mut seed: u64 = 0x9e37_79b9_7f4a_7c15;
    let next = |s: &mut u64| -> usize {
        *s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((*s >> 33) & 0x7fff_ffff) as usize
    };
    for _ in 0..4000 {
        let len = next(&mut seed) % 24;
        let mut text = String::new();
        for _ in 0..len {
            text.push_str(alphabet[next(&mut seed) % alphabet.len()]);
        }
        let res = std::panic::catch_unwind(|| js_json::parse_json(&text));
        assert!(res.is_ok(), "parser panicked on {:?}", text);
    }
}

#[test]
fn b2_lone_surrogate_div_m2_001_explicit_accepted_difference() {
    // DIV-M2-001 (Lead accepted): Rust UTF-8 strings use U+FFFD instead of
    // preserving lone surrogates. Asserted explicitly so the accepted diff is
    // tracked (fixtures/oracle are not rewritten).
    let v = js_json::parse_json("\"\\ud800\"").unwrap();
    assert_eq!(
        v.as_str(),
        Some(js_json::DIV_M2_001_LONE_SURROGATE_REPLACEMENT.to_string().as_str())
    );
    assert_eq!(v.stringify(), "\"\u{FFFD}\"");
    let low = js_json::parse_json("\"\\udc00\"").unwrap();
    assert_eq!(low.as_str(), Some("\u{FFFD}"));
    // Valid surrogate pairs still combine into one scalar.
    let pair = js_json::parse_json("\"\\ud83d\\ude00\"").unwrap();
    assert_eq!(pair.as_str(), Some("😀"));
    // slice_utf16 split surrogate pair is also lossily replaced (same DIV-M2-001).
    assert_eq!(js_json::slice_utf16("😀", 1), "\u{FFFD}");
}

// ── B3: task_result real runner outPath/TAG ──

fn task_input(logs_dir: &str) -> TaskResultInput {
    TaskResultInput {
        task_id: "exp9".to_string(),
        scope: "exp:exp9".to_string(),
        frozen: false,
        code: Some(0),
        signal: None,
        timed_out: false,
        elapsed_ms: 1000.0,
        log_files: Vec::new(),
        logs_dir: logs_dir.to_string(),
        tag: "w48p".to_string(),
        out_path: None,
        timeout_s: 3600.0,
        expect_pack: "v185".to_string(),
        expect_pt: "PT333".to_string(),
        head: "abc1234".to_string(),
        now_ms: 1_798_101_460_316.0,
    }
}

#[test]
fn b3_task_result_real_runner_out_path_with_tag() {
    let mut inp = task_input("/tmp/wt/logs/");
    inp.log_files.clear();
    let out = collect_task_result(&inp);
    assert!(!out.ok);
    assert!(out.log_path.is_none());
    assert!(out.summary_line.is_none());
    assert_eq!(
        out.note_lines,
        vec!["[2026-12-24T08:37:40Z] FAIL exp9 找不到日志（out: /tmp/wt/logs/run-parallel-w48p-exp9.out）"]
    );
    assert!(out.done_text.contains("RC=0\n"));
    // Explicit out_path overrides tag formula.
    let mut inp2 = task_input("/tmp/wt/logs");
    inp2.out_path = Some("/tmp/wt/logs/custom-out.txt".to_string());
    let out2 = collect_task_result(&inp2);
    assert_eq!(
        out2.note_lines[0],
        "[2026-12-24T08:37:40Z] FAIL exp9 找不到日志（out: /tmp/wt/logs/custom-out.txt）"
    );
    // Exit-code / signal note uses path.relative(WT, outPath) = logs/run-parallel-<TAG>-<id>.out.
    let content = "[t] [INFO][x][exp9] ✅ 回放完成 | ok\n[t] [INFO][x][exp9] 📊 收益统计已写入: 1 票 | 胜率 100.0% | 净额 +0.1 BNB | 收益率 +1%\n[t] [INFO][x][exp9] 📦 策略包解析 | p v185\n[t] [INFO][x][exp9] 🧭 pointType 模块启用 | PT333\n";
    let mut inp3 = task_input("/tmp/wt/logs");
    inp3.log_files = vec![TaskLogFile {
        name: "experiment-exp9-2026-12-24.log".to_string(),
        content: content.to_string(),
        mtime_ms: 1.0,
    }];
    inp3.code = None;
    inp3.signal = None;
    inp3.timed_out = true;
    let out3 = collect_task_result(&inp3);
    assert!(!out3.ok);
    assert_eq!(out3.note_lines[0], "[2026-12-24T08:37:40Z] FAIL exp9 超时 3600s，已 kill");
    assert_eq!(
        out3.note_lines[1],
        "[2026-12-24T08:37:40Z] FAIL exp9 引擎退出码 signal:?（见 logs/run-parallel-w48p-exp9.out 尾部）"
    );
    assert!(out3.done_text.contains("RC=signal:?\n"));
    assert_eq!(out3.log_path.as_deref(), Some("/tmp/wt/logs/experiment-exp9-2026-12-24.log"));
}

// ── B4: TC-OQ-3 shared result reference ──

#[test]
fn b4_concurrent_dedup_shares_real_arc_and_rows_reference() {
    struct GateSource<'a> {
        rows: Vec<TickRow>,
        calls: &'a AtomicUsize,
        gate: &'a Mutex<bool>,
        cv: &'a Condvar,
    }
    impl<'a> TickSource for GateSource<'a> {
        fn fetch_rows(&mut self, _after: f64) -> Result<Vec<TickRow>, TickCacheError> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            let mut g = self.gate.lock().unwrap();
            while !*g {
                g = self.cv.wait(g).unwrap();
            }
            Ok(self.rows.clone())
        }
        fn probe_max_id(&mut self, _anchor: f64) -> Result<Option<f64>, TickCacheError> {
            Ok(Some(2.0))
        }
        fn anchor_exists(&mut self, _id: f64) -> Result<bool, TickCacheError> {
            Ok(true)
        }
    }
    let dir = tmp_dir("b4");
    let logger = RecordingLogger::new();
    let clock = richer_core::FixedClock::from_i64(1_798_101_460_316);
    let cache = TickCache::new(&dir, Some("bt".into()), None, &logger, &clock);
    let rows = vec![
        TickRow::from_raw(r#"{"id":1,"token_address":"0xA"}"#).unwrap(),
        TickRow::from_raw(r#"{"id":2,"token_address":"0xA"}"#).unwrap(),
    ];
    let gate = Mutex::new(false);
    let cv = Condvar::new();
    let calls = AtomicUsize::new(0);
    let (r1, r2) = std::thread::scope(|s| {
        let cache_ref = &cache;
        let calls_ref = &calls;
        let gate_ref = &gate;
        let cv_ref = &cv;
        let make_args = || GetOrFetchArgs {
            source_experiment_id: "scope",
            platform: "fourmeme",
            addresses: Some(&[]),
            columns_tag: None,
            force_refresh: false,
            frozen: false,
        };
        let a1 = make_args();
        let rows1 = rows.clone();
        let h1 = s.spawn(move || {
            let mut src = GateSource {
                rows: rows1,
                calls: calls_ref,
                gate: gate_ref,
                cv: cv_ref,
            };
            cache_ref.get_or_fetch(&a1, &mut src)
        });
        std::thread::sleep(std::time::Duration::from_millis(50));
        let a2 = make_args();
        let rows2 = rows.clone();
        let h2 = s.spawn(move || {
            let mut src = GateSource {
                rows: rows2,
                calls: calls_ref,
                gate: gate_ref,
                cv: cv_ref,
            };
            cache_ref.get_or_fetch(&a2, &mut src)
        });
        std::thread::sleep(std::time::Duration::from_millis(50));
        {
            let mut g = gate.lock().unwrap();
            *g = true;
            cv.notify_all();
        }
        (h1.join().unwrap().unwrap(), h2.join().unwrap().unwrap())
    });
    assert_eq!(calls.load(Ordering::SeqCst), 1, "waiter must reuse owner fetch");
    assert!(Arc::ptr_eq(&r1, &r2), "sameResultRef must be true (shared Arc)");
    assert!(std::ptr::eq(&r1.rows, &r2.rows), "sameRowsRef must be true");
    assert_eq!(r1.rows.len(), 2);
    let _ = std::fs::remove_dir_all(&dir);
}

// ── B6: malformed gzip trailing bytes ──

#[test]
fn b6_gzip_rejects_garbage_before_trailer_and_accepts_valid() {
    // Node sample of {"a":1}\n (stored/fixed) and our own encode path.
    let node_a1 = [
        0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x13, 0xab, 0x56, 0x4a, 0x54, 0xb2,
        0x32, 0xac, 0xe5, 0x02, 0x00, 0x46, 0xa3, 0xe8, 0x74, 0x08, 0x00, 0x00, 0x00,
    ];
    assert_eq!(gzip::gunzip(&node_a1).unwrap(), b"{\"a\":1}\n");
    for base in [node_a1.as_slice(), gzip::gzip(b"hello world hello world").as_slice()] {
        let trailer_start = base.len() - 8;
        for n in 1..=3usize {
            let mut bad = Vec::new();
            bad.extend_from_slice(&base[..trailer_start]);
            bad.extend(std::iter::repeat(0u8).take(n));
            bad.extend_from_slice(&base[trailer_start..]);
            assert!(
                gzip::gunzip(&bad).is_err(),
                "garbage {} byte(s) before trailer must be rejected",
                n
            );
        }
    }
    // Truncated trailer / CRC flip still rejected.
    assert!(gzip::gunzip(&node_a1[..node_a1.len() - 4]).is_err());
    let mut flipped = node_a1.to_vec();
    let i = flipped.len() - 5;
    flipped[i] ^= 0xFF;
    assert!(gzip::gunzip(&flipped).is_err());
}

// ── B7: hourly orchestration logger + status ──

struct QaHourlyBackend {
    meta: Option<serde_json::Value>,
    meta_error: Option<String>,
    token_page: Vec<serde_json::Value>,
    repeat_token_pages: usize,
    grad_error: Option<String>,
    grad_rows: Vec<serde_json::Value>,
}

impl QaHourlyBackend {
    fn new(meta: serde_json::Value) -> Self {
        Self {
            meta: Some(meta),
            meta_error: None,
            token_page: Vec::new(),
            repeat_token_pages: 0,
            grad_error: None,
            grad_rows: Vec::new(),
        }
    }
}

impl richer_backtest::stats::hourly_service::HourlyBackend for QaHourlyBackend {
    fn execute(
        &mut self,
        call: &richer_backtest::stats::hourly_service::HourlyCall,
        mode: richer_backtest::stats::hourly_service::QueryMode,
    ) -> richer_backtest::stats::hourly_service::HourlyQueryResult {
        use richer_backtest::stats::hourly_service::{HourlyQueryOp, HourlyQueryResult, QueryMode};
        if call.table == "experiments" {
            if mode == QueryMode::Single {
                if let Some(row) = self.meta.clone() {
                    return HourlyQueryResult {
                        data: Some(vec![row]),
                        count: None,
                        error: None,
                    };
                }
                return HourlyQueryResult {
                    data: None,
                    count: None,
                    error: Some(self.meta_error.clone().unwrap_or_else(|| "行不存在".into())),
                };
            }
        }
        if call.table == "experiment_tokens" {
            if self.repeat_token_pages > 0 {
                return HourlyQueryResult {
                    data: Some(self.token_page.clone()),
                    count: None,
                    error: None,
                };
            }
            return HourlyQueryResult {
                data: Some(self.token_page.clone()),
                count: None,
                error: None,
            };
        }
        if call.table == "wss_events" {
            if let Some(msg) = &self.grad_error {
                return HourlyQueryResult {
                    data: None,
                    count: None,
                    error: Some(msg.clone()),
                };
            }
            let mut s = f64::NAN;
            let mut e = f64::NAN;
            for op in &call.ops {
                if let HourlyQueryOp::Gte(_, v) = op {
                    s = richer_backtest::time_iso::js_date_parse_ms(v);
                }
                if let HourlyQueryOp::Lt(_, v) = op {
                    e = richer_backtest::time_iso::js_date_parse_ms(v);
                }
            }
            let rows: Vec<serde_json::Value> = self
                .grad_rows
                .iter()
                .filter(|r| {
                    let ms = r
                        .get("block_time")
                        .and_then(|v| v.as_str())
                        .map(richer_backtest::time_iso::js_date_parse_ms)
                        .unwrap_or(f64::NAN);
                    ms >= s && ms < e
                })
                .cloned()
                .collect();
            let n = rows.len() as f64;
            return HourlyQueryResult {
                data: Some(rows),
                count: Some(Some(n)),
                error: None,
            };
        }
        HourlyQueryResult {
            data: Some(vec![]),
            count: Some(Some(0.0)),
            error: None,
        }
    }
}

#[test]
fn b7_hourly_logs_and_status() {
    use richer_backtest::stats::hourly_service::{HourlyCtx, HourlyStatsService};

    // (4) metadata error -> status 404 + message
    let sleeper = RecordingSleeper::new();
    let ctx = HourlyCtx {
        now_ms: 1_798_101_460_316.0,
        sleeper: &sleeper,
    };
    let logger = RecordingLogger::new();
    let mut svc = HourlyStatsService::new(&logger);
    let mut backend = QaHourlyBackend {
        meta: None,
        meta_error: Some("db down".into()),
        token_page: vec![],
        repeat_token_pages: 0,
        grad_error: None,
        grad_rows: vec![],
    };
    let err = svc
        .get_hourly_stats(&mut backend, &ctx, "exp-1", false)
        .unwrap_err();
    assert_eq!(err.status(), Some(404));
    assert_eq!(err.message(), "实验不存在或查询失败: exp-1（db down）");

    // (1) dirty window WARN
    let logger = RecordingLogger::new();
    let mut svc = HourlyStatsService::new(&logger);
    let mut backend = QaHourlyBackend::new(serde_json::json!({
        "id": "exp-1", "experiment_name": "测试实验", "trading_mode": "virtual",
        "status": "completed", "started_at": null,
        "stopped_at": "2026-11-18T12:00:00Z", "created_at": "bad",
        "config": {"platform": "both"},
    }));
    let r = svc
        .get_hourly_stats(&mut backend, &ctx, "exp-1", false)
        .unwrap();
    assert_eq!(r["hours"].as_array().unwrap().len(), 0);
    let msgs = logger.messages();
    assert_eq!(msgs.len(), 1);
    assert_eq!(msgs[0].0, LogLevel::Warn);
    assert_eq!(
        msgs[0].1,
        "时间窗不可用（start=null end=2026-11-18T12:00:00.000Z），返回空序列"
    );

    // (2) 30-page truncation WARN
    let logger = RecordingLogger::new();
    let mut svc = HourlyStatsService::new(&logger);
    let mut page = Vec::new();
    for i in 0..1000 {
        page.push(serde_json::json!({
            "token_address": format!("0xp{}", i),
            "platform": "fourmeme",
            "discovered_at": "2026-11-18T01:10:00.000Z",
        }));
    }
    let mut backend = QaHourlyBackend {
        meta: Some(serde_json::json!({
            "id": "exp-1", "experiment_name": "测试实验", "trading_mode": "virtual",
            "status": "completed", "started_at": "2026-11-18T01:00:00Z",
            "stopped_at": "2026-11-18T02:00:00Z", "created_at": "2026-11-18T00:20:00Z",
            "config": {"platform": "fourmeme"},
        })),
        meta_error: None,
        token_page: page,
        repeat_token_pages: 30,
        grad_error: None,
        grad_rows: vec![],
    };
    let r = svc
        .get_hourly_stats(&mut backend, &ctx, "exp-1", false)
        .unwrap();
    assert_eq!(r["warnings"]["tokenRowsTruncated"], serde_json::json!(true));
    let msgs = logger.messages();
    assert!(
        msgs.iter()
            .any(|(lvl, m)| *lvl == LogLevel::Warn
                && m == "experiment_tokens 超过 30000 行保护上限，截断统计"),
        "{:?}",
        msgs
    );

    // (3) platform graduation failure ERROR
    let logger = RecordingLogger::new();
    let mut svc = HourlyStatsService::new(&logger);
    let mut backend = QaHourlyBackend::new(serde_json::json!({
        "id": "exp-1", "experiment_name": "测试实验", "trading_mode": "virtual",
        "status": "completed", "started_at": "2026-11-18T01:00:00Z",
        "stopped_at": "2026-11-18T02:00:00Z", "created_at": "2026-11-18T00:20:00Z",
        "config": {"platform": "fourmeme"},
    }));
    backend.grad_error = Some("grad boom".into());
    let r = svc
        .get_hourly_stats(&mut backend, &ctx, "exp-1", false)
        .unwrap();
    assert!(r["warnings"]["platformErrors"]["fourmeme"]
        .as_str()
        .unwrap()
        .contains("grad boom"));
    let msgs = logger.messages();
    assert!(
        msgs.iter().any(|(lvl, m)| *lvl == LogLevel::Error
            && m.starts_with("毕业事件拉取失败（platform=fourmeme）: ")),
        "{:?}",
        msgs
    );
    assert_eq!(sleeper.recorded(), vec![1000, 1000]);
}

// ── B8: engine_load constructor mutex frozen + forceRefresh ──

struct NeverCalledClient;
impl richer_backtest::tick_source::TickQueryClient for NeverCalledClient {
    fn head_id(&mut self, _c: Option<&str>) -> Result<Option<f64>, TickCacheError> {
        panic!("client must not be called before constructor mutex check")
    }
    fn probe_chunk(
        &mut self,
        _c: Option<&str>,
        _p: &str,
        _q: &richer_backtest::tick_source::ProbeQuery,
    ) -> Result<Vec<f64>, TickCacheError> {
        panic!("client must not be called")
    }
    fn anchor_exists(&mut self, _c: Option<&str>, _id: f64) -> Result<bool, TickCacheError> {
        panic!("client must not be called")
    }
    fn count_fetch_chunk(
        &mut self,
        _c: Option<&str>,
        _q: &richer_backtest::tick_source::CountFetchQuery,
    ) -> Result<richer_backtest::tick_source::CountFetchPage, TickCacheError> {
        panic!("client must not be called")
    }
    fn keyset_page(
        &mut self,
        _c: Option<&str>,
        _q: &richer_backtest::tick_source::KeysetQuery,
    ) -> Result<Vec<TickRow>, TickCacheError> {
        panic!("client must not be called")
    }
}

#[test]
fn b8_engine_load_frozen_force_refresh_constructor_mutex() {
    use richer_backtest::engine_load::{load_wss_ticks, EngineLoadConfig};
    let cfg = EngineLoadConfig {
        platforms: vec!["fourmeme".into()],
        addresses: vec!["0xAAA".into()],
        source_experiment_id: Some("exp-src".into()),
        tick_cache_scope_key: None,
        case_collection_id: None,
        token_address_filter: None,
        cache_enabled: true,
        force_refresh_cache: true,
        frozen_tick_cache: false,
        config_frozen_tick_cache: true,
        env_frozen: false,
        strip_sender_address: false,
        start_time_filter: None,
        end_time_filter: None,
        max_tick_rows: None,
        experiment_id: Some("bt".into()),
    };
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    let mut client = NeverCalledClient;
    let dir = tmp_dir("b8");
    let err = load_wss_ticks(
        &mut client,
        &cfg,
        &dir,
        &logger,
        &sleeper,
        1_798_101_460_316.0,
    )
    .unwrap_err();
    assert_eq!(
        err.0,
        "backtest.frozenTickCache 与 backtest.forceRefreshCache 互斥（冻结只读模式不能重建缓存）"
    );
    // cacheEnabled=false + frozen still checks cacheEnabled message first (JS order).
    let mut cfg2 = cfg.clone();
    cfg2.cache_enabled = false;
    let mut client2 = NeverCalledClient;
    let err2 = load_wss_ticks(
        &mut client2,
        &cfg2,
        &dir,
        &logger,
        &sleeper,
        1_798_101_460_316.0,
    )
    .unwrap_err();
    assert_eq!(
        err2.0,
        "backtest.frozenTickCache 与 backtest.cacheEnabled=false 互斥（冻结只读模式需要 tick 缓存）"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

// ── B9: streaming gzip / memory-bounded helpers ──

#[test]
fn b9_gzip_writer_uses_drain_threshold_and_streams_roundtrip() {
    struct CountingWriter {
        bytes: Vec<u8>,
        write_calls: usize,
    }
    impl std::io::Write for CountingWriter {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.write_calls += 1;
            self.bytes.extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut input = Vec::new();
    let pattern = b"{\"id\":1,\"token_address\":\"0xAAA\",\"payload\":\"abcdefghij\"}\n";
    while input.len() < 600 * 1024 {
        input.extend_from_slice(pattern);
    }
    let mut w = gzip::GzipWriter::with_drain_threshold(
        CountingWriter {
            bytes: Vec::new(),
            write_calls: 0,
        },
        256,
    );
    w.write_bytes(&input).unwrap();
    let flushes_before_finish = w.flush_count();
    assert!(
        flushes_before_finish >= 2,
        "DRAIN_THRESHOLD must flush staged chunks during writes (got {})",
        flushes_before_finish
    );
    let (cw, size) = w.finish().unwrap();
    assert_eq!(size as usize, cw.bytes.len());
    assert!(cw.write_calls >= 2);
    let out = gzip::gunzip(&cw.bytes).unwrap();
    assert_eq!(out, input);

    // Streaming reader with tiny output buffer yields byte-identical payload.
    let mut reader = gzip::GzipReader::new(std::io::Cursor::new(&cw.bytes)).unwrap();
    let mut got = Vec::new();
    let mut small = [0u8; 17];
    loop {
        let n = reader.read_chunk(&mut small).unwrap();
        if n == 0 {
            break;
        }
        got.extend_from_slice(&small[..n]);
    }
    assert_eq!(got, input);
}

#[test]
fn b9_gzip_lz77_window_ring_crosses_32k_history() {
    // 4x 8KB pseudo-random block -> matches at 8KB distance across >32KB output;
    // also exercises hash-chain ring wrap and output history ring wrap.
    let mut block = Vec::with_capacity(8192);
    let mut x: u32 = 0x1234_5678;
    for i in 0..8192 {
        x = x.wrapping_mul(1664525).wrapping_add(1013904223);
        block.push(((x >> 24) ^ (i as u32)) as u8);
    }
    let mut input = Vec::new();
    for _ in 0..4 {
        input.extend_from_slice(&block);
    }
    input.extend_from_slice(b"tail-literal-bytes");
    let gz = gzip::gzip(&input);
    assert!(!gz.is_empty());
    assert_eq!(gzip::gunzip(&gz).unwrap(), input);
    assert!(
        gz.len() < input.len(),
        "repetitive 32KB+ input should compress ({} vs {})",
        gz.len(),
        input.len()
    );
}

#[test]
fn b9_stream_read_chunked_long_line_and_max_rows_early_stop() {
    use richer_backtest::tick_cache::store::stream_read;
    let dir = tmp_dir("b9-stream");
    // Long row > 64KB chunk boundary + CRLF + empty lines.
    let long_tok = "x".repeat(150_000);
    let line1 = format!("{{\"id\":1,\"token_address\":\"{}\",\"s\":\"中文😀\"}}", long_tok);
    let line2 = "{\"id\":2,\"token_address\":\"0xB\"}".to_string();
    let line3_bad = "{\"id\":3,\"torn\":".to_string();
    let payload = format!("{}\r\n\n{}\n{}\n", line1, line2, line3_bad);
    let gz_path = dir.join("base.jsonl.gz");
    std::fs::write(&gz_path, gzip::gzip(payload.as_bytes())).unwrap();
    // No maxRows -> trailing malformed JSON line is an error (full validation).
    assert!(stream_read(&gz_path, false, None).is_err());
    // maxRows=2 stops before parsing line3.
    let rows = stream_read(&gz_path, false, Some(2.0)).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].raw, line1);
    assert_eq!(rows[1].raw, line2);
    assert_eq!(rows[0].id_number, 1.0);
    assert_eq!(rows[1].id_number, 2.0);
    // Plain delta file streaming with maxRows.
    let plain_path = dir.join("delta.jsonl");
    std::fs::write(&plain_path, format!("{}\n{}\n{}", line1, line2, line3_bad)).unwrap();
    let rows_p = stream_read(&plain_path, true, Some(2.0)).unwrap();
    assert_eq!(rows_p.len(), 2);
    assert_eq!(rows_p[0].raw, line1);
    assert!(stream_read(&plain_path, true, None).is_err());
    let _ = std::fs::remove_dir_all(&dir);
}
