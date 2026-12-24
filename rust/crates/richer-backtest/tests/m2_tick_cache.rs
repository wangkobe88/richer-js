//! M2 TickCache integration tests: synthetic byte-level flow, delta/compaction,
//! frozen fail-loud, sidecars, tick source query shapes, real sample decode.

use std::cell::RefCell;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use richer_backtest::gzip;
use richer_backtest::js_json::{self, JsonValue};
use richer_backtest::logging::RecordingLogger;
use richer_backtest::runtime::RecordingSleeper;
use richer_backtest::sha::sha256_hex;
use richer_backtest::tick_cache::codec::{
    self, TickCacheError, TickRow, TICK_SELECT_COLUMNS,
};
use richer_backtest::tick_cache::sidecar::{self, GradRow, WindowEventRow, WindowPage};
use richer_backtest::tick_cache::state::{
    CacheSource, GetOrFetchArgs, TickCache, TickSource,
};
use richer_backtest::tick_cache::store;
use richer_backtest::tick_source::{
    self, CountFetchPage, DbTickSource, ProbeQuery, TickQueryClient,
};
use richer_core::FixedClock;

static TMP_COUNTER: AtomicUsize = AtomicUsize::new(0);

fn tmp_dir(name: &str) -> PathBuf {
    let n = TMP_COUNTER.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!(
        "richer-backtest-test-{}-{}-{}",
        name,
        std::process::id(),
        n
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn row1() -> &'static str {
    r#"{"id":1,"token_address":"0xAAA","trade_type":"buy","trader_address":"0xT","sender_address":"0xS","price_bnb":"1.25e-8","price_usd":"7.5e-6","bnb_amount":"0.01","token_amount":"800000","block_number":1000001,"block_time":"2026-12-14T07:50:00+00:00","tx_hash":"0x0000000000000000000000000000000000000000000000000000000000000001","log_index":1,"price_outlier":false,"platform":"fourmeme","quote_token":null}"#
}
fn row2() -> &'static str {
    r#"{"id":2,"token_address":"0xAAA","trade_type":"buy","trader_address":"0xT","sender_address":"0xS","price_bnb":"1.25e-8","price_usd":"7.5e-6","bnb_amount":"0.01","token_amount":"800000","block_number":1000002,"block_time":"2026-12-14T07:50:00+00:00","tx_hash":"0x0000000000000000000000000000000000000000000000000000000000000002","log_index":2,"price_outlier":false,"platform":"fourmeme","quote_token":null}"#
}
fn row3() -> &'static str {
    r#"{"id":3,"token_address":"0xAAA","trade_type":"buy","trader_address":"0xT","sender_address":"0xS","price_bnb":"1.25e-8","price_usd":"7.5e-6","bnb_amount":"0.01","token_amount":"800000","block_number":1000003,"block_time":"2026-12-14T07:50:00+00:00","tx_hash":"0x0000000000000000000000000000000000000000000000000000000000000003","log_index":3,"price_outlier":false,"platform":"fourmeme","quote_token":null}"#
}
fn row4() -> &'static str {
    r#"{"id":4,"token_address":"0xAAA","trade_type":"buy","trader_address":"0xT","sender_address":"0xS","price_bnb":"1.25e-8","price_usd":"7.5e-6","bnb_amount":"0.01","token_amount":"800000","block_number":1000004,"block_time":"2026-12-14T07:50:00+00:00","tx_hash":"0x0000000000000000000000000000000000000000000000000000000000000004","log_index":4,"price_outlier":false,"platform":"fourmeme","quote_token":null}"#
}

fn row_n(id: i64) -> String {
    format!(
        r#"{{"id":{},"token_address":"0xAAA","trade_type":"buy","trader_address":"0xT","sender_address":"0xS","price_bnb":"1.25e-8","price_usd":"7.5e-6","bnb_amount":"0.01","token_amount":"800000","block_number":{},"block_time":"2026-12-14T07:50:00+00:00","tx_hash":"0x{:064x}","log_index":{},"price_outlier":false,"platform":"fourmeme","quote_token":null}}"#,
        id,
        1_000_000 + id,
        id,
        id
    )
}

#[derive(Default)]
struct SourceState {
    fetch_calls: Vec<f64>,
    probe_calls: Vec<f64>,
    anchor_calls: Vec<f64>,
    fetch_results: Vec<Result<Vec<TickRow>, String>>,
    probe_results: Vec<Result<Option<f64>, String>>,
    anchor_results: Vec<Result<bool, String>>,
}

struct MockSource {
    st: RefCell<SourceState>,
}

impl MockSource {
    fn new(st: SourceState) -> Self {
        Self { st: RefCell::new(st) }
    }
    fn fetch_calls(&self) -> Vec<f64> {
        self.st.borrow().fetch_calls.clone()
    }
    fn probe_calls(&self) -> Vec<f64> {
        self.st.borrow().probe_calls.clone()
    }
    fn anchor_calls(&self) -> Vec<f64> {
        self.st.borrow().anchor_calls.clone()
    }
}

impl TickSource for MockSource {
    fn fetch_rows(&mut self, after_id: f64) -> Result<Vec<TickRow>, TickCacheError> {
        let mut st = self.st.borrow_mut();
        st.fetch_calls.push(after_id);
        let r = if st.fetch_results.is_empty() {
            Err("no fetch result configured".to_string())
        } else {
            st.fetch_results.remove(0)
        };
        r.map_err(TickCacheError::new)
    }
    fn probe_max_id(&mut self, anchor: f64) -> Result<Option<f64>, TickCacheError> {
        let mut st = self.st.borrow_mut();
        st.probe_calls.push(anchor);
        let r = if st.probe_results.is_empty() {
            Err("no probe result configured".to_string())
        } else {
            st.probe_results.remove(0)
        };
        r.map_err(TickCacheError::new)
    }
    fn anchor_exists(&mut self, id: f64) -> Result<bool, TickCacheError> {
        let mut st = self.st.borrow_mut();
        st.anchor_calls.push(id);
        let r = if st.anchor_results.is_empty() {
            Err("no anchor result configured".to_string())
        } else {
            st.anchor_results.remove(0)
        };
        r.map_err(TickCacheError::new)
    }
}

fn rows_from(strs: &[String]) -> Vec<TickRow> {
    strs.iter()
        .map(|s| TickRow::from_raw(s.clone()).unwrap())
        .collect()
}

fn args<'a>(
    scope: &'a str,
    platform: &'a str,
    addresses: &'a [String],
    tags: Option<&'a str>,
) -> GetOrFetchArgs<'a> {
    GetOrFetchArgs {
        source_experiment_id: scope,
        platform,
        addresses: Some(addresses),
        columns_tag: tags,
        force_refresh: false,
        frozen: false,
    }
}

#[test]
fn synthetic_miss_stale_frozen_byte_level() {
    let dir = tmp_dir("synthetic");
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(1_798_101_460_316); // 2026-12-24T08:37:40.316Z
    let cache = TickCache::new(&dir, Some("exp1".into()), Some(300_000), &logger, &clock);
    let addrs = vec!["0xAAA".to_string()];

    // MISS: fetchRows returns out of order [row2, row1]
    let src_state = SourceState {
        fetch_results: vec![Ok(rows_from(&[row2().into(), row1().into()]))],
        probe_results: vec![],
        anchor_results: vec![],
        ..Default::default()
    };
    let mut src = MockSource::new(src_state);
    let a = args("src1", "fourmeme", &addrs, None);
    let out = cache.get_or_fetch(&a, &mut src).unwrap();
    assert_eq!(out.source, CacheSource::Miss);
    let ids: Vec<f64> = out.rows.iter().map(|r| r.id_number).collect();
    assert_eq!(ids, vec![1.0, 2.0]);
    assert_eq!(src.fetch_calls(), vec![0.0]);

    let data_path = cache.data_path("src1", "fourmeme");
    let meta_path = cache.meta_path("src1", "fourmeme");
    let delta_path = cache.delta_path("src1", "fourmeme");
    let gz = fs::read(&data_path).unwrap();
    let payload = gzip::gunzip(&gz).unwrap();
    assert_eq!(payload.len(), 810);
    assert_eq!(
        sha256_hex(&payload),
        "4fcf04e723fbd02c1c08486a213d9ba2e5a4e204979e26457ff115c56bf9887c"
    );
    // raw row strings preserved exactly
    assert_eq!(&payload[..row1().len()], row1().as_bytes());
    let meta_txt = fs::read_to_string(&meta_path).unwrap();
    let meta = js_json::parse_json(&meta_txt).unwrap();
    assert_eq!(meta.get("gzipBytes").unwrap().as_f64(), Some(gz.len() as f64));
    assert_eq!(meta.get("maxId").unwrap().as_f64(), Some(2.0));
    assert_eq!(meta.get("rows").unwrap().as_f64(), Some(2.0));
    assert_eq!(meta.get("tokenCount").unwrap().as_f64(), Some(1.0));
    assert_eq!(meta.get("deltaRows").unwrap().as_f64(), Some(0.0));
    assert_eq!(
        meta.get("savedAt").unwrap().as_str(),
        Some("2026-12-24T08:37:40.316Z")
    );
    assert!(meta.get("deltaBytes").is_none());
    assert!(logger
        .messages()
        .iter()
        .any(|(_, m)| m.contains("miss → 全量拉取 2 行 / maxId=2")));

    let base_before = fs::read(&data_path).unwrap();

    // STALE: probe=4, fetchRows(2) -> [row4,row3]
    let src_state2 = SourceState {
        probe_results: vec![Ok(Some(4.0))],
        fetch_results: vec![Ok(rows_from(&[row4().into(), row3().into()]))],
        ..Default::default()
    };
    let mut src2 = MockSource::new(src_state2);
    let out2 = cache.get_or_fetch(&a, &mut src2).unwrap();
    assert_eq!(out2.source, CacheSource::Stale);
    let ids2: Vec<f64> = out2.rows.iter().map(|r| r.id_number).collect();
    assert_eq!(ids2, vec![1.0, 2.0, 3.0, 4.0]);
    assert_eq!(src2.probe_calls(), vec![2.0]);
    assert_eq!(src2.fetch_calls(), vec![2.0]);
    assert_eq!(fs::read(&data_path).unwrap(), base_before, "base 不重压");
    let delta_txt = fs::read_to_string(&delta_path).unwrap();
    assert_eq!(delta_txt.as_bytes().len(), 810);
    assert_eq!(
        sha256_hex(delta_txt.as_bytes()),
        "9ec5ffb8a7b7a7ccc00dc6c966c5d462233b4a6e514d62152240311ca7002486"
    );
    let meta2 = codec::read_meta_str(&fs::read_to_string(&meta_path).unwrap(), None).unwrap();
    assert_eq!(meta2.max_id, 4.0);
    assert_eq!(meta2.rows, 4.0);
    assert_eq!(meta2.base_max_id, 2.0);
    assert_eq!(meta2.base_rows, 2.0);
    assert_eq!(meta2.delta_rows, 2.0);
    assert_eq!(meta2.delta_bytes, Some(810.0));
    assert_eq!(meta2.gzip_bytes, Some(gz.len() as f64));
    assert!(logger
        .messages()
        .iter()
        .any(|(_, m)| m.contains("stale → cacheMax=2 → probeObserved=4")));

    // FROZEN: no probe/fetch/anchor
    let mut frozen_src = MockSource::new(SourceState::default());
    let mut a_frozen = args("src1", "fourmeme", &addrs, None);
    a_frozen.frozen = true;
    let out3 = cache.get_or_fetch(&a_frozen, &mut frozen_src).unwrap();
    assert_eq!(out3.source, CacheSource::Frozen);
    assert_eq!(
        out3.rows.iter().map(|r| r.id_number).collect::<Vec<_>>(),
        vec![1.0, 2.0, 3.0, 4.0]
    );
    assert!(frozen_src.fetch_calls().is_empty());
    assert!(frozen_src.probe_calls().is_empty());
    assert!(frozen_src.anchor_calls().is_empty());
    assert!(logger
        .messages()
        .iter()
        .any(|(_, m)| m.contains("frozen → 4 行 / maxId=4 / 0.0s（只读快照，零探针/零拉取，含 delta 2 行）")));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn fresh_empty_and_anchor_reshrink() {
    let dir = tmp_dir("fresh");
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(0);
    let cache = TickCache::new(&dir, None, None, &logger, &clock);
    let addrs = vec!["0xAAA".to_string()];
    let a = args("src1", "fourmeme", &addrs, None);

    // MISS with empty set -> meta maxId=0 rows=0, empty gzip
    let mut src = MockSource::new(SourceState {
        fetch_results: vec![Ok(vec![])],
        ..Default::default()
    });
    let out = cache.get_or_fetch(&a, &mut src).unwrap();
    assert_eq!(out.source, CacheSource::Miss);
    assert!(out.rows.is_empty());
    let gz = fs::read(cache.data_path("src1", "fourmeme")).unwrap();
    let payload = gzip::gunzip(&gz).unwrap();
    assert!(payload.is_empty());
    let meta = codec::read_meta_str(
        &fs::read_to_string(cache.meta_path("src1", "fourmeme")).unwrap(),
        None,
    )
    .unwrap();
    assert_eq!(meta.gzip_bytes, Some(gz.len() as f64));
    assert_eq!(meta.max_id, 0.0);
    assert_eq!(meta.rows, 0.0);

    // FRESH empty: probe null, no anchorExists call, no log
    let logs_before = logger.messages().len();
    let mut src2 = MockSource::new(SourceState {
        probe_results: vec![Ok(None)],
        ..Default::default()
    });
    let out2 = cache.get_or_fetch(&a, &mut src2).unwrap();
    assert_eq!(out2.source, CacheSource::Fresh);
    assert!(out2.rows.is_empty());
    assert_eq!(src2.probe_calls(), vec![0.0]);
    assert!(src2.anchor_calls().is_empty());
    assert_eq!(logger.messages().len(), logs_before);

    // Anchor reshrink: miss 60 rows, then probe null + anchor false -> drop + miss 30 rows
    let rows60: Vec<String> = (1..=60).map(row_n).collect();
    let mut src3 = MockSource::new(SourceState {
        fetch_results: vec![Ok(rows_from(&rows60))],
        ..Default::default()
    });
    let a60 = args("src2", "fourmeme", &addrs, None);
    let out3 = cache.get_or_fetch(&a60, &mut src3).unwrap();
    assert_eq!(out3.rows.len(), 60);
    let rows30: Vec<String> = (1..=30).map(row_n).collect();
    let mut src4 = MockSource::new(SourceState {
        probe_results: vec![Ok(None)],
        anchor_results: vec![Ok(false)],
        fetch_results: vec![Ok(rows_from(&rows30))],
        ..Default::default()
    });
    let out4 = cache.get_or_fetch(&a60, &mut src4).unwrap();
    assert_eq!(out4.source, CacheSource::Miss);
    assert_eq!(out4.rows.len(), 30);
    assert_eq!(src4.anchor_calls(), vec![60.0]);
    assert!(logger
        .messages()
        .iter()
        .any(|(_, m)| m.contains("锚行 id=60 不存在（表空/回缩/删行）")));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn bypass_and_corruption_paths() {
    let dir = tmp_dir("bypass");
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(0);
    let cache = TickCache::new(&dir, None, None, &logger, &clock);
    let addrs = vec!["0xAAA".to_string()];
    let a = args("src1", "fourmeme", &addrs, None);

    // seed cache with 2 rows
    let mut src = MockSource::new(SourceState {
        fetch_results: vec![Ok(rows_from(&[row1().into(), row2().into()]))],
        ..Default::default()
    });
    let _ = cache.get_or_fetch(&a, &mut src).unwrap();
    let data_before = fs::read(cache.data_path("src1", "fourmeme")).unwrap();
    let meta_before = fs::read(cache.meta_path("src1", "fourmeme")).unwrap();

    // probe throws -> bypass, cache untouched
    let mut src2 = MockSource::new(SourceState {
        probe_results: vec![Err("probe boom".into())],
        fetch_results: vec![Ok(rows_from(&[row1().into()]))],
        ..Default::default()
    });
    let out = cache.get_or_fetch(&a, &mut src2).unwrap();
    assert_eq!(out.source, CacheSource::Bypass);
    assert_eq!(src2.fetch_calls(), vec![0.0]);
    assert_eq!(
        fs::read(cache.data_path("src1", "fourmeme")).unwrap(),
        data_before
    );
    assert_eq!(
        fs::read(cache.meta_path("src1", "fourmeme")).unwrap(),
        meta_before
    );
    assert!(logger
        .messages()
        .iter()
        .any(|(_, m)| m.contains("锚定探针失败(probe boom) → 绕过缓存直拉（缓存原状）")));

    // anchorExists throws -> bypass
    let mut src3 = MockSource::new(SourceState {
        probe_results: vec![Ok(None)],
        anchor_results: vec![Err("anchor boom".into())],
        fetch_results: vec![Ok(vec![])],
        ..Default::default()
    });
    let out3 = cache.get_or_fetch(&a, &mut src3).unwrap();
    assert_eq!(out3.source, CacheSource::Bypass);
    assert!(logger
        .messages()
        .iter()
        .any(|(_, m)| m.contains("锚行核验失败(anchor boom)")));

    // corrupt base keeping same size -> FRESH read failure -> drop + MISS
    let mut corrupt = data_before.clone();
    corrupt[0] = 0;
    fs::write(cache.data_path("src1", "fourmeme"), &corrupt).unwrap();
    let mut src4 = MockSource::new(SourceState {
        probe_results: vec![Ok(None)],
        anchor_results: vec![Ok(true)],
        fetch_results: vec![Ok(rows_from(&[row1().into(), row2().into(), row3().into()]))],
        ..Default::default()
    });
    let out4 = cache.get_or_fetch(&a, &mut src4).unwrap();
    assert_eq!(out4.source, CacheSource::Miss);
    assert_eq!(out4.rows.len(), 3);
    assert!(logger
        .messages()
        .iter()
        .any(|(_, m)| m.contains("缓存读损坏(")));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn frozen_fail_loud_errors() {
    let dir = tmp_dir("frozen");
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(0);
    let cache = TickCache::new(&dir, None, None, &logger, &clock);
    let addrs = vec!["0xAAA".to_string()];
    let mut af = args("src1", "fourmeme", &addrs, None);
    af.frozen = true;

    // missing files
    let mut src = MockSource::new(SourceState::default());
    let err = cache.get_or_fetch(&af, &mut src).unwrap_err();
    assert!(err.0.contains("frozen tick cache 不可用（fourmeme: data=false, meta=false, sizeOk=false, deltaOk=true）"), "{}", err.0);
    assert!(!cache.dir_for("src1").exists(), "frozen must not create dir");

    // seed valid cache
    let a = args("src1", "fourmeme", &addrs, None);
    let mut seed = MockSource::new(SourceState {
        fetch_results: vec![Ok(rows_from(&[row1().into(), row2().into()]))],
        ..Default::default()
    });
    let _ = cache.get_or_fetch(&a, &mut seed).unwrap();
    let data_path = cache.data_path("src1", "fourmeme");
    let meta_path = cache.meta_path("src1", "fourmeme");
    let meta_orig = fs::read_to_string(&meta_path).unwrap();

    // size mismatch
    let mut bad_meta = js_json::parse_json(&meta_orig).unwrap();
    if let JsonValue::Object(entries) = &mut bad_meta {
        for (k, v) in entries.iter_mut() {
            if k == "gzipBytes" {
                *v = JsonValue::Number(999999.0);
            }
        }
    }
    fs::write(&meta_path, bad_meta.stringify()).unwrap();
    let err = cache.get_or_fetch(&af, &mut src).unwrap_err();
    assert!(err.0.contains("frozen tick cache 不可用（fourmeme: data=true, meta=true, sizeOk=false, deltaOk=true）"), "{}", err.0);
    // frozen did not delete
    assert!(data_path.exists() && meta_path.exists());

    // columnsTag mismatch
    fs::write(&meta_path, meta_orig.clone()).unwrap();
    let mut af_tag = args("src1", "fourmeme", &addrs, Some("other-tag"));
    af_tag.frozen = true;
    let err = cache.get_or_fetch(&af_tag, &mut src).unwrap_err();
    assert!(err.0.contains("frozen tick cache 不可用（fourmeme: data=true, meta=false, sizeOk=false, deltaOk=true）"), "{}", err.0);

    // missing delta declared by meta -> deltaOk false
    let mut delta_meta = js_json::parse_json(&meta_orig).unwrap();
    if let JsonValue::Object(entries) = &mut delta_meta {
        for (k, v) in entries.iter_mut() {
            if k == "rows" {
                *v = JsonValue::Number(1.0);
            }
            if k == "baseRows" {
                *v = JsonValue::Number(0.0);
            }
            if k == "baseMaxId" {
                *v = JsonValue::Number(0.0);
            }
            if k == "deltaRows" {
                *v = JsonValue::Number(1.0);
            }
        }
    }
    fs::write(&meta_path, delta_meta.stringify()).unwrap();
    let err = cache.get_or_fetch(&af, &mut src).unwrap_err();
    assert!(err.0.contains("frozen tick cache 不可用（fourmeme: data=true, meta=true, sizeOk=true, deltaOk=false）"), "{}", err.0);

    // base rows mismatch
    let mut bad_meta2 = js_json::parse_json(&meta_orig).unwrap();
    if let JsonValue::Object(entries) = &mut bad_meta2 {
        entries.push(("baseRows".into(), JsonValue::Number(1.0)));
        // keep rows consistent: rows=1, deltaRows=0
        for (k, v) in entries.iter_mut() {
            if k == "baseRows" || k == "rows" {
                *v = JsonValue::Number(1.0);
            }
            if k == "deltaRows" {
                *v = JsonValue::Number(0.0);
            }
        }
    }
    fs::write(&meta_path, bad_meta2.stringify()).unwrap();
    let err = cache.get_or_fetch(&af, &mut src).unwrap_err();
    assert!(err.0.contains("frozen tick cache base 行数不符（fourmeme: 实际 2 ≠ meta.baseRows 1）"), "{}", err.0);
    assert!(data_path.exists() && meta_path.exists());

    // bad gzip with valid size -> 读取失败
    fs::write(&meta_path, meta_orig.clone()).unwrap();
    let mut corrupt = fs::read(&data_path).unwrap();
    corrupt[0] = 0;
    fs::write(&data_path, &corrupt).unwrap();
    let err = cache.get_or_fetch(&af, &mut src).unwrap_err();
    assert!(err.0.contains("frozen tick cache 读取失败（fourmeme:"), "{}", err.0);
    assert!(data_path.exists() && meta_path.exists());

    // mutual exclusion
    let mut both = args("src1", "fourmeme", &addrs, None);
    both.frozen = true;
    both.force_refresh = true;
    let err = cache.get_or_fetch(&both, &mut src).unwrap_err();
    assert!(err
        .0
        .contains("BacktestTickCache.getOrFetch: frozen 与 forceRefresh 互斥"));
    assert!(src.fetch_calls().is_empty());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn delta_torn_tail_short_extra_and_compaction() {
    let dir = tmp_dir("delta");
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(0);
    let cache = TickCache::new(&dir, None, Some(2), &logger, &clock);
    let addrs = vec!["0xAAA".to_string()];
    let a = args("src1", "fourmeme", &addrs, None);

    // miss 2 rows
    let mut src = MockSource::new(SourceState {
        fetch_results: vec![Ok(rows_from(&[row1().into(), row2().into()]))],
        ..Default::default()
    });
    let _ = cache.get_or_fetch(&a, &mut src).unwrap();
    let delta_path = cache.delta_path("src1", "fourmeme");
    // stale inc 1 row (threshold 2 not reached): delta 1 row
    let mut src2 = MockSource::new(SourceState {
        probe_results: vec![Ok(Some(3.0))],
        fetch_results: vec![Ok(rows_from(&[row3().into()]))],
        ..Default::default()
    });
    let _ = cache.get_or_fetch(&a, &mut src2).unwrap();
    let meta = codec::read_meta_str(
        &fs::read_to_string(cache.meta_path("src1", "fourmeme")).unwrap(),
        None,
    )
    .unwrap();
    assert_eq!(meta.delta_rows, 1.0);
    // torn tail append (no newline), read maxRows=1 ignores it
    let mut torn = fs::read_to_string(&delta_path).unwrap();
    torn.push_str("{\"id\":999,\"torn\":truncated");
    fs::write(&delta_path, &torn).unwrap();
    let (base, delta) = store::read_base_and_delta(
        &cache.data_path("src1", "fourmeme"),
        &delta_path,
        meta.delta_rows,
    )
    .unwrap();
    assert_eq!(base.len(), 2);
    assert_eq!(delta.len(), 1);

    // delta short: shrink to 0 rows -> read error
    fs::write(&delta_path, "").unwrap();
    let err = store::read_base_and_delta(
        &cache.data_path("src1", "fourmeme"),
        &delta_path,
        meta.delta_rows,
    )
    .unwrap_err();
    assert!(err.0.contains("delta 行数不足（实际 0 < meta 1）"), "{}", err.0);

    // restore delta and stale inc 1 more -> deltaBatch 2 >= threshold 2 -> compact
    fs::write(&delta_path, format!("{}\n", row3())).unwrap();
    let mut src3 = MockSource::new(SourceState {
        probe_results: vec![Ok(Some(4.0))],
        fetch_results: vec![Ok(rows_from(&[row4().into()]))],
        ..Default::default()
    });
    let out = cache.get_or_fetch(&a, &mut src3).unwrap();
    assert_eq!(out.source, CacheSource::Stale);
    assert_eq!(
        out.rows.iter().map(|r| r.id_number).collect::<Vec<_>>(),
        vec![1.0, 2.0, 3.0, 4.0]
    );
    assert!(!delta_path.exists(), "delta removed after compaction");
    let meta2 = codec::read_meta_str(
        &fs::read_to_string(cache.meta_path("src1", "fourmeme")).unwrap(),
        None,
    )
    .unwrap();
    assert_eq!(meta2.base_rows, 4.0);
    assert_eq!(meta2.delta_rows, 0.0);
    assert_eq!(meta2.rows, 4.0);
    let payload = gzip::gunzip(&fs::read(cache.data_path("src1", "fourmeme")).unwrap()).unwrap();
    let expected: Vec<u8> = [row1(), row2(), row3(), row4()]
        .iter()
        .flat_map(|r| format!("{}\n", r).into_bytes())
        .collect();
    assert_eq!(payload, expected);
    assert!(logger
        .messages()
        .iter()
        .any(|(_, m)| m.contains("stale→compact（delta 2 行 ≥ 阈值 2）")));

    // delta write failure (delta path occupied by a directory) leaves meta intact
    let dir2 = tmp_dir("deltafail");
    let cache2 = TickCache::new(&dir2, None, Some(99), &logger, &clock);
    let mut seed = MockSource::new(SourceState {
        fetch_results: vec![Ok(rows_from(&[row1().into(), row2().into()]))],
        ..Default::default()
    });
    let _ = cache2.get_or_fetch(&a, &mut seed).unwrap();
    let delta2 = cache2.delta_path("src1", "fourmeme");
    fs::create_dir_all(&delta2).unwrap();
    let meta_before = fs::read(cache2.meta_path("src1", "fourmeme")).unwrap();
    let mut seed2 = MockSource::new(SourceState {
        probe_results: vec![Ok(Some(3.0))],
        fetch_results: vec![Ok(rows_from(&[row3().into()]))],
        ..Default::default()
    });
    let err = cache2.get_or_fetch(&a, &mut seed2).unwrap_err();
    assert!(!err.0.is_empty());
    assert_eq!(
        fs::read(cache2.meta_path("src1", "fourmeme")).unwrap(),
        meta_before
    );
    let _ = fs::remove_dir_all(&dir);
    let _ = fs::remove_dir_all(&dir2);
}

#[test]
fn legacy_v1_meta_and_force_refresh_and_cleanup() {
    let dir = tmp_dir("v1");
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(0);
    let cache = TickCache::new(&dir, None, None, &logger, &clock);
    let addrs = vec!["0xAAA".to_string()];
    let a = args("src1", "fourmeme", &addrs, None);
    let mut src = MockSource::new(SourceState {
        fetch_results: vec![Ok(rows_from(&[row1().into(), row2().into()]))],
        ..Default::default()
    });
    let _ = cache.get_or_fetch(&a, &mut src).unwrap();
    let meta_path = cache.meta_path("src1", "fourmeme");
    let meta_val = js_json::parse_json(&fs::read_to_string(&meta_path).unwrap()).unwrap();
    // strip v1 delta fields
    let mut v1_entries = Vec::new();
    if let JsonValue::Object(entries) = meta_val {
        for (k, v) in entries {
            if k != "baseMaxId" && k != "baseRows" && k != "deltaRows" {
                v1_entries.push((k, v));
            }
        }
    }
    fs::write(&meta_path, JsonValue::Object(v1_entries).stringify()).unwrap();
    let mut src2 = MockSource::new(SourceState {
        probe_results: vec![Ok(Some(3.0))],
        fetch_results: vec![Ok(rows_from(&[row3().into()]))],
        ..Default::default()
    });
    let out = cache.get_or_fetch(&a, &mut src2).unwrap();
    assert_eq!(out.source, CacheSource::Stale);
    assert_eq!(out.rows.len(), 3);
    let m = codec::read_meta_str(&fs::read_to_string(&meta_path).unwrap(), None).unwrap();
    assert_eq!(m.base_rows, 2.0);
    assert_eq!(m.delta_rows, 1.0);

    // force refresh: consistency passes then drop + miss
    let mut ar = args("src1", "fourmeme", &addrs, None);
    ar.force_refresh = true;
    let mut src3 = MockSource::new(SourceState {
        fetch_results: vec![Ok(rows_from(&[row1().into()]))],
        ..Default::default()
    });
    let out3 = cache.get_or_fetch(&ar, &mut src3).unwrap();
    assert_eq!(out3.source, CacheSource::Miss);
    assert!(src3.probe_calls().is_empty());

    // has/clear
    assert!(cache.has("src1", "fourmeme"));
    cache.clear("src1", Some("fourmeme"));
    assert!(!cache.has("src1", "fourmeme"));
    cache.clear("src1", None);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn gzip_node_samples_and_serialization_table() {
    // Node oracle gzip fixtures
    let empty = hex_to_bytes("1f8b080000000000001303000000000000000000");
    assert_eq!(gzip::gunzip(&empty).unwrap(), Vec::<u8>::new());
    let a1 = hex_to_bytes("1f8b0800000000000013ab564a54b232ace5020046a3e87408000000");
    assert_eq!(gzip::gunzip(&a1).unwrap(), b"{\"a\":1}\n");

    // JS JSON.stringify compatibility table
    let text = r#"{"a":1.0,"b":1e+21,"c":-0.0,"d":1e-7,"price_bnb":5.612148472697304e-9,"price_usd":0.0000044013061271390045,"big":1e20,"small":0.000001,"s":"a\"b\\c\n\t\r\b\f\u0001中文😀\u2028\u2029"}"#;
    let v = js_json::parse_json(text).unwrap();
    assert_eq!(
        v.stringify(),
        "{\"a\":1,\"b\":1e+21,\"c\":0,\"d\":1e-7,\"price_bnb\":5.612472697304e-9}"
            .replace("5.612472697304e-9", "5.612148472697304e-9")
            .replace("}", ",\"price_usd\":0.0000044013061271390045,\"big\":100000000000000000000,\"small\":0.000001,\"s\":\"a\\\"b\\\\c\\n\\t\\r\\b\\f\\u0001中文😀\u{2028}\u{2029}\"}")
    );

    // raw line pass-through is byte-exact even for non-canonical input formatting
    let weird = r#"{ "id" : 7, "x" : 1.0 }"#;
    let row = TickRow::from_raw(weird).unwrap();
    assert_eq!(row.raw, weird);
    assert_eq!(row.id_number, 7.0);
}

fn hex_to_bytes(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}


fn is_dataless_file(path: &std::path::Path) -> bool {
    #[cfg(target_os = "macos")]
    {
        use std::os::macos::fs::MetadataExt;
        const SF_DATALESS: u32 = 0x4000_0000;
        return std::fs::metadata(path)
            .map(|m| (m.st_flags() & SF_DATALESS) != 0)
            .unwrap_or(false);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        false
    }
}

#[test]
fn real_sample_cache_decode_if_present() {
    let manifest = env!("CARGO_MANIFEST_DIR");
    let root = PathBuf::from(manifest).join("../../..");
    let dir = root.join("data/tick-cache/backtest/case-b052ea7e-7659-4600-967a-a69faa899e63");
    let data = dir.join("flap.jsonl.gz");
    let meta = dir.join("flap.meta.json");
    if !data.exists() || !meta.exists() || is_dataless_file(&data) || is_dataless_file(&meta) {
        eprintln!("real sample not present; skipping");
        return;
    }
    let gz = fs::read(&data).unwrap();
    assert_eq!(gz.len(), 2_994_727);
    assert_eq!(
        sha256_hex(&gz),
        "c5c915e1c999a1595c84c442ba8717fe9d64f96f1236a3e6267b443d37ce1276"
    );
    let payload = gzip::gunzip(&gz).unwrap();
    assert_eq!(payload.len(), 16_264_477);
    assert_eq!(
        sha256_hex(&payload),
        "63ce944ff1e034d6c2146336ff0dc8f6e9ebaba42ea8be1991c9ff00a0e7caef"
    );
    let text = String::from_utf8(payload).unwrap();
    assert_eq!(text.matches('\n').count(), 26_992);
    let rows = store::stream_read(&data, false, None).unwrap();
    assert_eq!(rows.len(), 26_992);
    assert_eq!(rows[0].id_number, 1320765.0);
    assert!(rows[0].raw.starts_with("{\"id\":1320765,\"token_address\":\"0xb6a4"));
    // strictly increasing ids
    for w in rows.windows(2) {
        assert!(w[0].id_number < w[1].id_number);
    }
    let meta_txt = fs::read_to_string(&meta).unwrap();
    assert_eq!(
        sha256_hex(meta_txt.as_bytes()),
        "eb40b3f949ded9ad9a9b88344335a292a8ffe222d51d645d8540fea049b8d90a"
    );
    let m = codec::read_meta_str(&meta_txt, Some(TICK_SELECT_COLUMNS)).unwrap();
    assert_eq!(m.max_id, 1_391_194.0);
    assert_eq!(m.rows, 26_992.0);
    assert_eq!(m.gzip_bytes, Some(2_994_727.0));
    assert_eq!(&gz[0..10], &[0x1f, 0x8b, 0x08, 0, 0, 0, 0, 0, 0, 0x13]);
    assert_eq!(&gz[gz.len() - 8..gz.len() - 4], &[0x73, 0x40, 0xf3, 0x2b]);
    assert_eq!(&gz[gz.len() - 4..], &[0x1d, 0x2d, 0xf8, 0x00]);
}

// ── Sidecar tests ──

struct MockWindowSource {
    pages: HashMap<(String, i64, i64), Result<Vec<WindowPage>, String>>,
    calls: RefCell<Vec<(String, i64, i64)>>,
    fail_first_n: RefCell<usize>,
}

impl sidecar::TokenCreateSource for MockWindowSource {
    fn fetch_window(
        &mut self,
        platform: &str,
        start_ms: f64,
        end_ms: f64,
    ) -> Result<WindowPage, TickCacheError> {
        self.calls
            .borrow_mut()
            .push((platform.to_string(), start_ms as i64, end_ms as i64));
        if *self.fail_first_n.borrow() > 0 {
            *self.fail_first_n.borrow_mut() -= 1;
            return Err(TickCacheError::new("transient page error"));
        }
        match self.pages.remove(&(platform.to_string(), start_ms as i64, end_ms as i64)) {
            Some(Ok(mut pages)) => {
                if pages.is_empty() {
                    Err(TickCacheError::new("no page configured"))
                } else {
                    Ok(pages.remove(0))
                }
            }
            Some(Err(e)) => Err(TickCacheError::new(e)),
            None => Err(TickCacheError::new("no page configured")),
        }
    }
}

fn wev(addr: &str, plat: &str, symbol: &str, block_time: &str) -> WindowEventRow {
    WindowEventRow {
        token_address: JsonValue::String(addr.into()),
        platform: JsonValue::String(plat.into()),
        payload: JsonValue::Object(vec![
            ("symbol".into(), JsonValue::String(symbol.into())),
            ("name".into(), JsonValue::String(format!("{} name", symbol))),
            ("totalSupply".into(), JsonValue::Number(1000.0)),
            ("gradAmtBnb".into(), JsonValue::String("20".into())),
            ("txHash".into(), JsonValue::String("0xT".into())),
        ]),
        block_time: JsonValue::String(block_time.into()),
    }
}

#[test]
fn token_meta_sidecar_normal_derivation_and_frozen_validation() {
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    let platforms = vec!["fourmeme".to_string(), "flap".to_string()];
    let scope = "win-20261010t000000000z_20261012t000000000z";
    let s = 1_760_054_400_000.0;
    let e = 1_760_227_200_000.0;

    // failed first attempt -> retry sleep 1000ms
    let mut mock = MockWindowSource {
        pages: HashMap::new(),
        calls: RefCell::new(Vec::new()),
        fail_first_n: RefCell::new(1),
    };
    mock.pages.insert(
        ("fourmeme".to_string(), s as i64, e as i64),
        Ok(vec![WindowPage {
            count: Some(2.0),
            data: vec![
                wev("0xBBB", "fourmeme", "BBB", "2026-10-04T22:18:20+00:00"),
                wev("0xAAA", "fourmeme", "AAA", "2026-10-04T22:18:20+00:00"),
            ],
        }]),
    );
    mock.pages.insert(
        ("flap".to_string(), s as i64, e as i64),
        Ok(vec![WindowPage {
            count: Some(1.0),
            data: vec![wev("0xAAA", "flap", "FLAP", "2026-10-05T00:00:00+00:00")],
        }]),
    );
    let out = sidecar::build_token_meta_sidecar(
        &platforms,
        scope,
        Some(s),
        Some(e),
        &mut mock,
        &sleeper,
        &logger,
        Some("exp1"),
        "2026-12-24T00:00:00.000Z",
    )
    .unwrap();
    assert_eq!(sleeper.recorded(), vec![1000]);
    assert_eq!(out.platform_key, "flap+fourmeme");
    assert_eq!(out.platform_counts, vec![("fourmeme".into(), 2), ("flap".into(), 1)]);
    assert_eq!(out.entries.len(), 3);
    // Map first-insertion order on fourmeme: 0xBBB then 0xAAA; entries preserve that
    assert_eq!(out.entries[0].0, JsonValue::String("0xBBB".into()));
    assert_eq!(out.entries[1].0, JsonValue::String("0xAAA".into()));
    assert_eq!(out.entries[2].0, JsonValue::String("0xAAA".into()));
    // sidecar JSON key order + hash name
    assert_eq!(
        codec::token_meta_filename(scope, "flap+fourmeme"),
        "token-meta-86b9d44ec6a0ec86.json"
    );
    let json = out.json.stringify();
    assert!(json.starts_with(r#"{"version":1,"scopeKey":"win-20261010t000000000z_20261012t000000000z","platformKey":"flap+fourmeme","startMs":1760054400000,"endMs":1760227200000,"savedAt":"2026-12-24T00:00:00.000Z","platformCounts":{"fourmeme":2,"flap":1},"entries":["#));
    assert!(json.contains(r#"{"symbol":"BBB","name":"BBB name","platform":"fourmeme","createdAtSec":1791152300,"totalSupply":1000,"creator":null,"graduationThresholdBnb":20,"createTxHash":"0xT","launchPriceBnb":null}"#));

    // duplicate token same platform: earlier block_time replaces value in place (position preserved)
    let mut mock2 = MockWindowSource {
        pages: HashMap::new(),
        calls: RefCell::new(Vec::new()),
        fail_first_n: RefCell::new(0),
    };
    mock2.pages.insert(
        ("fourmeme".to_string(), 0, 1000),
        Ok(vec![WindowPage {
            count: Some(2.0),
            data: vec![
                wev("0xX", "fourmeme", "LATE", "2026-10-04T22:18:20+00:00"),
                wev("0xY", "fourmeme", "OTHER", "2026-10-04T22:18:20+00:00"),
            ],
        }]),
    );
    // second call (same window) returns earlier X in a separate test map queue would require multiple pages;
    // test absorb directly via build with count>1000 binary split not needed here.
    let out2 = sidecar::build_token_meta_sidecar(
        &["fourmeme".to_string()],
        "scope",
        Some(0.0),
        Some(1000.0),
        &mut mock2,
        &sleeper,
        &logger,
        None,
        "2026-12-24T00:00:00.000Z",
    )
    .unwrap();
    assert_eq!(out2.entries.len(), 2);

    // retry exhaustion + sleeps = 2
    let sleeper3 = RecordingSleeper::new();
    let mut mock3 = MockWindowSource {
        pages: HashMap::new(),
        calls: RefCell::new(Vec::new()),
        fail_first_n: RefCell::new(99),
    };
    let err = sidecar::build_token_meta_sidecar(
        &["fourmeme".to_string()],
        "scope",
        Some(0.0),
        Some(1000.0),
        &mut mock3,
        &sleeper3,
        &logger,
        None,
        "saved",
    )
    .unwrap_err();
    assert!(err.0.contains("读取窗口 token_create 事件失败（fourmeme 1970-01-01T00:00:00.000Z~1970-01-01T00:00:01.000Z，连续 3 次）: transient page error"), "{}", err.0);
    assert_eq!(mock3.calls.borrow().len(), 3);
    assert_eq!(sleeper3.recorded(), vec![1000, 1000]);

    // count null / mismatch / binary split
    let mut mock4 = MockWindowSource {
        pages: HashMap::new(),
        calls: RefCell::new(Vec::new()),
        fail_first_n: RefCell::new(0),
    };
    mock4.pages.insert(
        ("fourmeme".to_string(), 0, 1000),
        Ok(vec![WindowPage { count: None, data: vec![] }]),
    );
    let err = sidecar::build_token_meta_sidecar(
        &["fourmeme".to_string()],
        "scope",
        Some(0.0),
        Some(1000.0),
        &mut mock4,
        &sleeper,
        &logger,
        None,
        "saved",
    )
    .unwrap_err();
    assert!(err.0.contains("wss_events token_create count 形状异常（null）: platform=fourmeme"));

    let mut mock5 = MockWindowSource {
        pages: HashMap::new(),
        calls: RefCell::new(Vec::new()),
        fail_first_n: RefCell::new(0),
    };
    mock5.pages.insert(
        ("fourmeme".to_string(), 0, 1000),
        Ok(vec![WindowPage { count: Some(2.0), data: vec![] }]),
    );
    let err = sidecar::build_token_meta_sidecar(
        &["fourmeme".to_string()],
        "scope",
        Some(0.0),
        Some(1000.0),
        &mut mock5,
        &sleeper,
        &logger,
        None,
        "saved",
    )
    .unwrap_err();
    assert!(err.0.contains("窗口 token_create 对账失配（无序页 0 ≠ count 2）: platform=fourmeme 1970-01-01T00:00:00.000Z~1970-01-01T00:00:01.000Z"), "{}", err.0);

    let mut mock6 = MockWindowSource {
        pages: HashMap::new(),
        calls: RefCell::new(Vec::new()),
        fail_first_n: RefCell::new(0),
    };
    mock6.pages.insert(
        ("fourmeme".to_string(), 0, 1000),
        Ok(vec![WindowPage { count: Some(1001.0), data: vec![] }]),
    );
    // 1000ms span -> mid 500; children [0,500],[501,1000] each count 0
    mock6.pages.insert(
        ("fourmeme".to_string(), 0, 500),
        Ok(vec![WindowPage { count: Some(1.0), data: vec![wev("0xA", "fourmeme", "A", "1970-01-01T00:00:00Z")] }]),
    );
    mock6.pages.insert(
        ("fourmeme".to_string(), 501, 1000),
        Ok(vec![WindowPage { count: Some(0.0), data: vec![] }]),
    );
    let out6 = sidecar::build_token_meta_sidecar(
        &["fourmeme".to_string()],
        "scope",
        Some(0.0),
        Some(1000.0),
        &mut mock6,
        &sleeper,
        &logger,
        None,
        "saved",
    )
    .unwrap();
    assert_eq!(out6.entries.len(), 1);
    let calls = mock6.calls.borrow().clone();
    assert_eq!(calls.len(), 3);
    assert_eq!(calls[1], ("fourmeme".into(), 0, 500));
    assert_eq!(calls[2], ("fourmeme".into(), 501, 1000));

    // frozen validation
    let sidecar_val = out.json.clone();
    let f1 = sidecar::validate_token_meta_frozen(
        Some(sidecar_val.clone()),
        scope,
        &platforms,
        "flap+fourmeme",
        Some(s),
        Some(e),
        "token-meta-86b9d44ec6a0ec86.json",
        &logger,
        None,
    )
    .unwrap();
    assert_eq!(f1.entries.len(), 3);
    assert_eq!(f1.map.len(), 2); // fourmeme BBB + AAA (flap AAA updates same string key in place)

    // entry[0] non-string allowed (number/null), entry[1] array passes typeof object
    let custom = js_json::parse_json(r#"{"version":1,"scopeKey":"s","platformKey":"fourmeme","startMs":null,"endMs":null,"savedAt":"x","platformCounts":{"fourmeme":3},"entries":[[42,{"a":1}],[null,{}],["0xA",[1,2]]]}"#).unwrap();
    let fc = sidecar::validate_token_meta_frozen(
        Some(custom),
        "s",
        &["fourmeme".to_string()],
        "fourmeme",
        None,
        None,
        "token-meta-x.json",
        &logger,
        None,
    )
    .unwrap();
    assert_eq!(fc.entries.len(), 3);
    assert_eq!(fc.map.len(), 3);

    // invalid shapes
    let missing = sidecar::validate_token_meta_frozen(
        None,
        scope,
        &platforms,
        "flap+fourmeme",
        Some(s),
        Some(e),
        "f.json",
        &logger,
        None,
    )
    .unwrap_err();
    assert!(missing.0.contains("frozen 只读模式缺少窗口 token 元数据快照"));
    let bad_entry = js_json::parse_json(r#"{"version":1,"scopeKey":"s","platformKey":"fourmeme","startMs":null,"endMs":null,"platformCounts":{"fourmeme":1},"entries":[["a",null]]}"#).unwrap();
    let err = sidecar::validate_token_meta_frozen(
        Some(bad_entry),
        "s",
        &["fourmeme".to_string()],
        "fourmeme",
        None,
        None,
        "f.json",
        &logger,
        None,
    )
    .unwrap_err();
    assert!(err.0.contains("窗口 token 元数据快照条目形状不符"));
    let no_count = js_json::parse_json(r#"{"version":1,"scopeKey":"s","platformKey":"fourmeme","startMs":null,"endMs":null,"platformCounts":{},"entries":[]}"#).unwrap();
    let err = sidecar::validate_token_meta_frozen(
        Some(no_count),
        "s",
        &["fourmeme".to_string()],
        "fourmeme",
        None,
        None,
        "f.json",
        &logger,
        None,
    )
    .unwrap_err();
    assert!(err.0.contains("窗口 token 元数据快照缺平台计数 fourmeme"));
}

struct MockGradSource {
    calls: RefCell<Vec<(Option<String>, Vec<String>)>>,
    pages: RefCell<HashMap<String, Result<Vec<GradRow>, String>>>,
    fail_first_n: RefCell<usize>,
}

impl sidecar::GraduationSource for MockGradSource {
    fn fetch_batch(
        &mut self,
        case_collection_id: Option<&str>,
        batch: &[String],
    ) -> Result<Vec<GradRow>, TickCacheError> {
        self.calls.borrow_mut().push((
            case_collection_id.map(|s| s.to_string()),
            batch.to_vec(),
        ));
        if *self.fail_first_n.borrow() > 0 {
            *self.fail_first_n.borrow_mut() -= 1;
            return Err(TickCacheError::new("grad err"));
        }
        let key = batch.join(",");
        match self.pages.borrow_mut().remove(&key) {
            Some(Ok(v)) => Ok(v),
            Some(Err(e)) => Err(TickCacheError::new(e)),
            None => Ok(vec![]),
        }
    }
}

fn grow(token: &str, payload: &str, block_time: &str) -> GradRow {
    GradRow {
        token_address: JsonValue::String(token.into()),
        payload: js_json::parse_json(payload).unwrap(),
        block_time: JsonValue::String(block_time.into()),
    }
}

#[test]
fn graduation_sidecar_normal_and_frozen() {
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    let addrs = vec!["0xA".to_string(), "0xB".to_string()];
    let mut pages = HashMap::new();
    pages.insert(
        "0xA,0xB".to_string(),
        Ok(vec![
            // blockTimeMs preferred, fundsBnb 0 -> null
            grow("0xA", r#"{"blockTimeMs":2000,"fundsBnb":0,"quoteToken":null}"#, "2026-01-01T00:00:00Z"),
            // fallback block_time, negative funds kept, empty quote preserved
            grow("0xB", r#"{"fundsBnb":"-2","quoteToken":""}"#, "2026-01-01T00:00:03+00:00"),
            // no anchor -> skipped
            grow("0xA", "{}", ""),
            // outside window
            grow("0xA", r#"{"blockTimeMs":99999}"#, "2026-01-01T00:00:00Z"),
        ]),
    );
    let mut mock = MockGradSource {
        calls: RefCell::new(Vec::new()),
        pages: RefCell::new(pages),
        fail_first_n: RefCell::new(1), // retry once
    };
    // window [1000, 3000] closed
    // convert ms 2000 -> 1970-01-01T00:00:02Z; block_time fallback 1798761603000? use explicit
    // Use window around 2026: ts 2026-01-01T00:00:02Z = 1767225602000; 03 = 1767225603000
    let s = 1_767_225_602_000.0;
    let e = 1_767_225_603_000.0;
    // adjust payloads blockTimeMs around s
    let mut pages2 = HashMap::new();
    pages2.insert(
        "0xA,0xB".to_string(),
        Ok(vec![
            grow("0xA", &format!(r#"{{"blockTimeMs":{},"fundsBnb":0,"quoteToken":null}}"#, s as i64), "2026-01-01T00:00:00Z"),
            grow("0xB", r#"{"fundsBnb":"-2","quoteToken":""}"#, "2026-01-01T00:00:03+00:00"),
            grow("0xA", "{}", ""),
            grow("0xA", r#"{"blockTimeMs":99999}"#, "2026-01-01T00:00:00Z"),
        ]),
    );
    mock.pages = RefCell::new(pages2);
    let out = sidecar::build_graduation_sidecar(
        "scope1",
        &["fourmeme".to_string(), "flap".to_string()],
        Some(s),
        Some(e),
        &addrs,
        Some("case-123"),
        &mut mock,
        &sleeper,
        &logger,
        None,
        "2026-12-24T00:00:00.000Z",
    )
    .unwrap();
    assert_eq!(sleeper.recorded(), vec![1000]);
    assert_eq!(out.events.len(), 2);
    assert_eq!(out.events[0].token, "0xA");
    assert_eq!(out.events[0].ts_ms, s);
    assert!(out.events[0].funds_bnb.is_null());
    assert!(out.events[0].quote_token.is_null());
    assert_eq!(out.events[1].token, "0xB");
    assert_eq!(out.events[1].ts_ms, 1_767_225_603_000.0);
    assert_eq!(out.events[1].funds_bnb.as_f64(), Some(-2.0));
    assert_eq!(out.events[1].quote_token.as_str(), Some(""));
    assert_eq!(out.platform_key, "flap+fourmeme");
    assert_eq!(out.addr_digest, codec::addr_digest(&addrs));
    let n = sidecar::validate_graduation_frozen(
        Some(out.json.clone()),
        "DIFFERENT_SCOPE_OK_QUIRK",
        "flap+fourmeme",
        Some(s),
        Some(e),
        &out.addr_digest,
        addrs.len(),
        "graduation-x.json",
        &logger,
        None,
    )
    .unwrap();
    assert_eq!(n.len(), 2);
    assert_eq!(n[0].token, "0xA");
    assert!(logger
        .messages()
        .iter()
        .any(|(_, m)| m.contains("graduation 事件装载: 2 个（token 集合 2，窗口内）")));

    // batch 50: 51 addresses -> two calls; case id passed
    let many: Vec<String> = (0..51).map(|i| format!("0x{:040}", i)).collect();
    let mut mock2 = MockGradSource {
        calls: RefCell::new(Vec::new()),
        pages: RefCell::new(HashMap::new()),
        fail_first_n: RefCell::new(0),
    };
    let out2 = sidecar::build_graduation_sidecar(
        "scope",
        &[],
        Some(0.0),
        Some(10000.0),
        &many,
        Some("case-9"),
        &mut mock2,
        &sleeper,
        &logger,
        None,
        "saved",
    )
    .unwrap();
    let calls = mock2.calls.borrow().clone();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].0.as_deref(), Some("case-9"));
    assert_eq!(calls[0].1.len(), 50);
    assert_eq!(calls[1].1.len(), 1);
    assert_eq!(out2.events.len(), 0);

    // frozen missing/digest/shape/entry
    let missing = sidecar::validate_graduation_frozen(
        None,
        "scope",
        "fourmeme",
        None,
        None,
        "digest",
        0,
        "g.json",
        &logger,
        None,
    )
    .unwrap_err();
    assert!(missing.0.contains("frozen 只读模式缺少 graduation 事件快照"));
    let bad_digest = js_json::parse_json(r#"{"version":1,"platformKey":"fourmeme","startMs":null,"endMs":null,"addrDigest":"nope","events":[]}"#).unwrap();
    let err = sidecar::validate_graduation_frozen(
        Some(bad_digest),
        "scope",
        "fourmeme",
        None,
        None,
        "digest",
        0,
        "g.json",
        &logger,
        None,
    )
    .unwrap_err();
    assert!(err.0.contains("graduation 事件快照形状不符"));
    let bad_entry = js_json::parse_json(r#"{"version":1,"platformKey":"fourmeme","startMs":null,"endMs":null,"addrDigest":"d","events":[{"token":"x","tsMs":"1"}]}"#).unwrap();
    let err = sidecar::validate_graduation_frozen(
        Some(bad_entry),
        "scope",
        "fourmeme",
        None,
        None,
        "d",
        0,
        "g.json",
        &logger,
        None,
    )
    .unwrap_err();
    assert!(err.0.contains("graduation 事件快照条目形状不符"));

    // retry exhaustion error message (hardcoded wss_events even for case)
    let mut mock3 = MockGradSource {
        calls: RefCell::new(Vec::new()),
        pages: RefCell::new(HashMap::new()),
        fail_first_n: RefCell::new(99),
    };
    let sl3 = RecordingSleeper::new();
    let err = sidecar::build_graduation_sidecar(
        "scope",
        &[],
        None,
        None,
        &["0xA".to_string()],
        Some("case-x"),
        &mut mock3,
        &sl3,
        &logger,
        None,
        "saved",
    )
    .unwrap_err();
    assert!(err.0.contains("读取 wss_events graduation 失败（连续 3 次）: grad err"));
    assert_eq!(mock3.calls.borrow().len(), 3);
    assert_eq!(sl3.recorded(), vec![1000, 1000]);
}

// ── S4 tick source query shape tests ──

#[derive(Default)]
struct FakeQueryClient {
    head_results: Vec<Result<Option<f64>, String>>,
    probe_results: Vec<Result<Vec<f64>, String>>,
    anchor_results: Vec<Result<bool, String>>,
    count_results: Vec<Result<CountFetchPage, String>>,
    keyset_results: Vec<Result<Vec<TickRow>, String>>,
    head_calls: Vec<Option<String>>,
    probe_calls: Vec<(Option<String>, ProbeQuery)>,
    anchor_calls: Vec<(Option<String>, f64)>,
    count_calls: Vec<(Option<String>, tick_source::CountFetchQuery)>,
    keyset_calls: Vec<(Option<String>, tick_source::KeysetQuery)>,
}

impl TickQueryClient for FakeQueryClient {
    fn head_id(&mut self, case_collection_id: Option<&str>) -> Result<Option<f64>, TickCacheError> {
        self.head_calls.push(case_collection_id.map(|s| s.to_string()));
        if self.head_results.is_empty() {
            return Err(TickCacheError::new("no head"));
        }
        self.head_results.remove(0).map_err(TickCacheError::new)
    }
    fn probe_chunk(
        &mut self,
        case_collection_id: Option<&str>,
        _platform: &str,
        query: &ProbeQuery,
    ) -> Result<Vec<f64>, TickCacheError> {
        self.probe_calls
            .push((case_collection_id.map(|s| s.to_string()), query.clone()));
        if self.probe_results.is_empty() {
            return Err(TickCacheError::new("no probe"));
        }
        self.probe_results.remove(0).map_err(TickCacheError::new)
    }
    fn anchor_exists(&mut self, case_collection_id: Option<&str>, id: f64) -> Result<bool, TickCacheError> {
        self.anchor_calls
            .push((case_collection_id.map(|s| s.to_string()), id));
        if self.anchor_results.is_empty() {
            return Err(TickCacheError::new("no anchor"));
        }
        self.anchor_results.remove(0).map_err(TickCacheError::new)
    }
    fn count_fetch_chunk(
        &mut self,
        case_collection_id: Option<&str>,
        query: &tick_source::CountFetchQuery,
    ) -> Result<CountFetchPage, TickCacheError> {
        self.count_calls
            .push((case_collection_id.map(|s| s.to_string()), query.clone()));
        if self.count_results.is_empty() {
            return Err(TickCacheError::new("no count"));
        }
        self.count_results.remove(0).map_err(TickCacheError::new)
    }
    fn keyset_page(
        &mut self,
        case_collection_id: Option<&str>,
        query: &tick_source::KeysetQuery,
    ) -> Result<Vec<TickRow>, TickCacheError> {
        self.keyset_calls
            .push((case_collection_id.map(|s| s.to_string()), query.clone()));
        if self.keyset_results.is_empty() {
            return Err(TickCacheError::new("no keyset"));
        }
        self.keyset_results.remove(0).map_err(TickCacheError::new)
    }
}

#[test]
fn probe_shapes_retries_and_guards() {
    // probe queries: 51 tokens -> 2 chunks; unanchored has no gt, anchored has gt+limit1
    let tokens: Vec<String> = (0..51).map(|i| format!("0xT{}", i)).collect();
    let qs = tick_source::build_probe_queries(&tokens, "fourmeme", 0.0);
    assert_eq!(qs.len(), 2);
    assert!(qs[0].gt_id.is_none());
    assert_eq!(qs[0].limit, Some(1));
    let qs2 = tick_source::build_probe_queries(&tokens, "flap", 5.0);
    assert_eq!(qs2[0].gt_id, Some(5.0));
    assert_eq!(qs2[0].limit, Some(1));
    assert_eq!(qs2[0].tokens.len(), 50);
    assert_eq!(qs2[1].tokens.len(), 1);

    // count fetch closed interval shape
    let cq = tick_source::build_count_fetch_queries(&tokens[..1], "fourmeme", 0.0, 99.0);
    assert_eq!(cq[0].gt_id, 0.0);
    assert_eq!(cq[0].lte_id, 99.0);
    assert_eq!(cq[0].limit, 1000);
    assert!(cq[0].count_exact);
    let kq = tick_source::build_keyset_query("0xA", "flap", 10.0, 99.0);
    assert_eq!(kq.limit, 500);
    assert!(kq.order_id_asc);

    // retry semantics: probe always fails -> 3 calls + 2 sleeps + exact error
    let sleeper = RecordingSleeper::new();
    let mut client = FakeQueryClient {
        probe_results: vec![
            Err("e1".into()),
            Err("e2".into()),
            Err("e3".into()),
        ],
        ..Default::default()
    };
    client.probe_results.reserve(0);
    let max_rows = tick_source::resolve_max_tick_rows(None);
    assert_eq!(max_rows, 1_000_000.0);
    {
        let mut src = DbTickSource::new(
            &mut client,
            vec!["0xA".to_string()],
            "fourmeme",
            None,
            0,
            max_rows,
            &sleeper,
        );
        let err = src.probe_max_id(3.0).unwrap_err();
        assert!(err
            .0
            .contains("wss_price_ticks 增量探针失败（连续 3 次）: e3"), "{}", err.0);
    }
    assert_eq!(sleeper.recorded(), vec![1000, 1000]);
    assert_eq!(client.probe_calls.len(), 3);
    assert_eq!(client.probe_calls[0].1.gt_id, Some(3.0));
    assert_eq!(client.probe_calls[0].1.limit, Some(1));

    // probe max across chunks + empty tokens
    let sleeper2 = RecordingSleeper::new();
    let mut c2 = FakeQueryClient {
        probe_results: vec![Ok(vec![5.0]), Ok(vec![9.0])],
        ..Default::default()
    };
    {
        let mut src = DbTickSource::new(
            &mut c2,
            tokens.clone(),
            "fourmeme",
            Some("case-1".into()),
            0,
            1_000_000.0,
            &sleeper2,
        );
        assert_eq!(src.probe_max_id(0.0).unwrap(), Some(9.0));
    }
    assert_eq!(c2.probe_calls.len(), 2);
    assert_eq!(c2.probe_calls[0].0.as_deref(), Some("case-1"));
    assert!(c2.probe_calls[0].1.gt_id.is_none()); // anchor 0 -> unanchored shape
    let mut c_empty = FakeQueryClient::default();
    let sleeper3 = RecordingSleeper::new();
    {
        let mut src = DbTickSource::new(
            &mut c_empty,
            vec![],
            "fourmeme",
            None,
            0,
            1_000_000.0,
            &sleeper3,
        );
        assert_eq!(src.probe_max_id(0.0).unwrap(), None);
    }
    assert!(c_empty.probe_calls.is_empty());

    // anchor exists: single call, error wrap
    let mut c3 = FakeQueryClient {
        anchor_results: vec![Err("anchor fail".into())],
        ..Default::default()
    };
    {
        let mut src = DbTickSource::new(
            &mut c3,
            vec!["0xA".to_string()],
            "fourmeme",
            Some("case-1".into()),
            0,
            1_000_000.0,
            &sleeper3,
        );
        let err = src.anchor_exists(42.0).unwrap_err();
        assert!(err.0.contains("wss_price_ticks 锚行核验失败: anchor fail"));
    }
    assert_eq!(c3.anchor_calls.len(), 1);
    assert_eq!(c3.anchor_calls[0], (Some("case-1".into()), 42.0));

    // headAnchor empty -> 0; no count fetch when tokens empty
    let mut c4 = FakeQueryClient {
        head_results: vec![Ok(None)],
        ..Default::default()
    };
    {
        let mut src = DbTickSource::new(
            &mut c4,
            vec![],
            "fourmeme",
            None,
            0,
            1_000_000.0,
            &sleeper3,
        );
        assert_eq!(src.fetch_rows(0.0).unwrap().len(), 0);
    }
    assert_eq!(c4.head_calls.len(), 1);

    // fetch rows count<=1000 all accepted
    let mut c5 = FakeQueryClient {
        head_results: vec![Ok(Some(100.0))],
        count_results: vec![Ok(CountFetchPage {
            count: Some(2.0),
            data: rows_from(&[row1().into(), row2().into()]),
        })],
        ..Default::default()
    };
    {
        let mut src = DbTickSource::new(
            &mut c5,
            vec!["0xA".to_string()],
            "flap",
            Some("case-2".into()),
            0,
            1_000_000.0,
            &sleeper3,
        );
        let rows = src.fetch_rows(7.0).unwrap();
        assert_eq!(rows.len(), 2);
    }
    assert_eq!(c5.count_calls.len(), 1);
    assert_eq!(c5.count_calls[0].0.as_deref(), Some("case-2"));
    assert_eq!(c5.count_calls[0].1.gt_id, 7.0);
    assert_eq!(c5.count_calls[0].1.lte_id, 100.0);
    assert_eq!(c5.count_calls[0].1.platform, "flap");

    // single token count>1000 -> keyset; mismatch throw
    let mut c6 = FakeQueryClient {
        head_results: vec![Ok(Some(2000.0))],
        count_results: vec![Ok(CountFetchPage { count: Some(1200.0), data: vec![] })],
        keyset_results: vec![
            Ok(rows_from(&(1..=500).map(row_n).collect::<Vec<_>>())),
            Ok(rows_from(&(501..=1000).map(row_n).collect::<Vec<_>>())),
            Ok(rows_from(&(1001..=1200).map(row_n).collect::<Vec<_>>())),
        ],
        ..Default::default()
    };
    let max_rows_small = 1_000_000.0;
    {
        let mut src = DbTickSource::new(
            &mut c6,
            vec!["0xA".to_string()],
            "fourmeme",
            None,
            0,
            max_rows_small,
            &sleeper3,
        );
        let rows = src.fetch_rows(0.0).unwrap();
        assert_eq!(rows.len(), 1200);
    }
    assert_eq!(c6.keyset_calls.len(), 3);
    assert_eq!(c6.keyset_calls[0].1.gt_id, 0.0);
    assert_eq!(c6.keyset_calls[1].1.gt_id, 500.0);
    assert_eq!(c6.keyset_calls[2].1.gt_id, 1000.0);

    // keyset mismatch -> throw
    let mut c7 = FakeQueryClient {
        head_results: vec![Ok(Some(2000.0))],
        count_results: vec![Ok(CountFetchPage { count: Some(1200.0), data: vec![] })],
        keyset_results: vec![Ok(rows_from(&(1..=400).map(row_n).collect::<Vec<_>>()))],
        ..Default::default()
    };
    {
        let mut src = DbTickSource::new(
            &mut c7,
            vec!["0xA".to_string()],
            "fourmeme",
            None,
            0,
            1_000_000.0,
            &sleeper3,
        );
        let err = src.fetch_rows(0.0).unwrap_err();
        assert!(err.0.contains("wss_price_ticks 单 token 对账失配（keyset 拉到 400 ≠ count 1200）: 0xA"), "{}", err.0);
    }

    // maxTickRows guard fail-loud
    let mut c8 = FakeQueryClient {
        head_results: vec![Ok(Some(100.0))],
        count_results: vec![Ok(CountFetchPage {
            count: Some(1.0),
            data: rows_from(&[row1().into()]),
        })],
        ..Default::default()
    };
    {
        let mut src = DbTickSource::new(
            &mut c8,
            vec!["0xA".to_string()],
            "fourmeme",
            None,
            0,
            0.5,
            &sleeper3,
        );
        let err = src.fetch_rows(0.0).unwrap_err();
        assert!(err.0.contains("回放 tick 总量超出分页保护上限（0.5）"), "{}", err.0);
    }

    // multi-chunk mismatch splits recursively
    let mut c9 = FakeQueryClient {
        head_results: vec![Ok(Some(50.0))],
        count_results: vec![
            Ok(CountFetchPage { count: Some(3.0), data: vec![] }), // parent mismatch
            Ok(CountFetchPage { count: Some(1.0), data: rows_from(&[row_n(1).into()]) }),
            Ok(CountFetchPage { count: Some(2.0), data: rows_from(&[row_n(2).into(), row_n(3).into()]) }),
        ],
        ..Default::default()
    };
    {
        let mut src = DbTickSource::new(
            &mut c9,
            vec!["0xA".to_string(), "0xB".to_string(), "0xC".to_string()],
            "fourmeme",
            None,
            0,
            1_000_000.0,
            &sleeper3,
        );
        let rows = src.fetch_rows(0.0).unwrap();
        assert_eq!(rows.len(), 3);
    }
    assert_eq!(c9.count_calls.len(), 3);
    assert_eq!(c9.count_calls[1].1.tokens, vec!["0xA".to_string()]);
    assert_eq!(c9.count_calls[2].1.tokens, vec!["0xB".to_string(), "0xC".to_string()]);

    // count null error
    let mut c10 = FakeQueryClient {
        head_results: vec![Ok(Some(50.0))],
        count_results: vec![Ok(CountFetchPage { count: None, data: vec![] })],
        ..Default::default()
    };
    {
        let mut src = DbTickSource::new(
            &mut c10,
            vec!["0xA".to_string()],
            "flap",
            None,
            0,
            1_000_000.0,
            &sleeper3,
        );
        let err = src.fetch_rows(0.0).unwrap_err();
        assert!(err.0.contains("wss_price_ticks count 形状异常（null）: platform=flap"));
    }

    // maxTickRows resolution: 0/NaN fallback default; config value honored
    let cfg0 = js_json::parse_json(r#"{"backtest":{"maxTickRows":0}}"#).unwrap();
    assert_eq!(
        tick_source::resolve_max_tick_rows(cfg0.get("backtest").and_then(|b| b.get("maxTickRows"))),
        1_000_000.0
    );
    let cfg1 = js_json::parse_json(r#"{"backtest":{"maxTickRows":123}}"#).unwrap();
    assert_eq!(
        tick_source::resolve_max_tick_rows(cfg1.get("backtest").and_then(|b| b.get("maxTickRows"))),
        123.0
    );
}

#[test]
fn raw_value_no_reserialization_on_frozen_and_stale() {
    let dir = tmp_dir("raw");
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(0);
    let cache = TickCache::new(&dir, None, None, &logger, &clock);
    let addrs = vec!["0xAAA".to_string()];
    let a = args("src1", "fourmeme", &addrs, None);
    // deliberately non-canonical whitespace and 1.0 number in existing cache
    let weird = r#"{ "id" : 7, "a" : 1.0, "price" : 1e2 }"#;
    let mut src = MockSource::new(SourceState {
        fetch_results: vec![Ok(rows_from(&[weird.to_string()]))],
        ..Default::default()
    });
    let out = cache.get_or_fetch(&a, &mut src).unwrap();
    assert_eq!(out.rows[0].raw, weird, "write preserves exact row text");
    // FRESH returns exact raw text
    let mut src2 = MockSource::new(SourceState {
        probe_results: vec![Ok(None)],
        anchor_results: vec![Ok(true)],
        ..Default::default()
    });
    let out2 = cache.get_or_fetch(&a, &mut src2).unwrap();
    assert_eq!(out2.source, CacheSource::Fresh);
    assert_eq!(out2.rows[0].raw, weird);
    let _ = fs::remove_dir_all(&dir);
}

// ── Pending dedup (TC-OQ-3) concurrency test ──

struct BlockingSource {
    shared_calls: Arc<AtomicUsize>,
    entered: Arc<(Mutex<bool>, std::sync::Condvar)>,
    release: Arc<(Mutex<bool>, std::sync::Condvar)>,
    rows: Vec<&'static str>,
}

impl TickSource for BlockingSource {
    fn fetch_rows(&mut self, _after_id: f64) -> Result<Vec<TickRow>, TickCacheError> {
        self.shared_calls.fetch_add(1, Ordering::SeqCst);
        {
            let (m, cv) = &*self.entered;
            *m.lock().unwrap() = true;
            cv.notify_all();
        }
        {
            let (m, cv) = &*self.release;
            let mut g = m.lock().unwrap();
            while !*g {
                g = cv.wait(g).unwrap();
            }
        }
        Ok(rows_from(
            &self.rows.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
        ))
    }
    fn probe_max_id(&mut self, _anchor: f64) -> Result<Option<f64>, TickCacheError> {
        Ok(None)
    }
    fn anchor_exists(&mut self, _id: f64) -> Result<bool, TickCacheError> {
        Ok(true)
    }
}

#[test]
fn pending_dedup_same_key_shares_first_call_result() {
    let dir = tmp_dir("dedup");
    let logger = RecordingLogger::new();
    let clock = FixedClock::from_i64(0);
    let cache = TickCache::new(&dir, None, None, &logger, &clock);
    let addrs = vec!["0xAAA".to_string()];
    let a = args("src1", "fourmeme", &addrs, None);
    let shared = Arc::new(AtomicUsize::new(0));
    let entered = Arc::new((Mutex::new(false), std::sync::Condvar::new()));
    let release = Arc::new((Mutex::new(false), std::sync::Condvar::new()));
    std::thread::scope(|scope| {
        let shared_a = shared.clone();
        let entered_a = entered.clone();
        let release_a = release.clone();
        let handle_a = scope.spawn(|| {
            let mut src = BlockingSource {
                shared_calls: shared_a,
                entered: entered_a,
                release: release_a,
                rows: vec![row1(), row2()],
            };
            cache.get_or_fetch(&a, &mut src)
        });
        // wait until thread A is inside fetch_rows (pending entry registered)
        {
            let (m, cv) = &*entered;
            let mut g = m.lock().unwrap();
            while !*g {
                g = cv.wait(g).unwrap();
            }
        }
        let shared_b = shared.clone();
        let entered_b = entered.clone();
        let release_b = release.clone();
        let handle_b = scope.spawn(|| {
            let mut src = BlockingSource {
                shared_calls: shared_b,
                entered: entered_b,
                release: release_b,
                rows: vec![row3()],
            };
            cache.get_or_fetch(&a, &mut src)
        });
        // give B time to register as waiter; B's source must never be called
        std::thread::sleep(std::time::Duration::from_millis(50));
        {
            let (m, cv) = &*release;
            *m.lock().unwrap() = true;
            cv.notify_all();
        }
        let out_a = handle_a.join().unwrap().unwrap();
        let out_b = handle_b.join().unwrap().unwrap();
        assert_eq!(out_a.source, CacheSource::Miss);
        assert_eq!(out_b.source, CacheSource::Miss);
        assert_eq!(out_a.rows, out_b.rows);
        assert_eq!(out_a.rows.len(), 2);
        assert_eq!(shared.load(Ordering::SeqCst), 1, "fetchRows called once");
    });
    let _ = fs::remove_dir_all(&dir);
}
