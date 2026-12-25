//! QA T2-T4 blocking fixes regression (B1–B5 + N1/N2), zero DB/network.

use std::cell::RefCell;
use std::collections::HashMap;
use std::path::Path;
use std::rc::Rc;
use std::sync::Mutex;

use richer_backtest::config::parse_backtest_config;
use richer_backtest::data_sources::*;
use richer_backtest::determinism::{Clock, ClockError, ClockSite, IdGenerator, IdKind};
use richer_backtest::engine_load::{load_wss_ticks, EngineLoadConfig};
use richer_backtest::init::*;
use richer_backtest::js_json::{self, JsonValue};
use richer_backtest::logging::RecordingLogger;
use richer_backtest::runtime::RecordingSleeper;
use richer_backtest::tick_cache::codec::{TickCacheError, TickRow};
use richer_backtest::tick_cache::sidecar::{
    GraduationSource, GradRow, TokenCreateSource, WindowCreateTrace, WindowPage,
};
use richer_backtest::tick_source::{
    resolve_max_tick_rows, CountFetchPage, CountFetchQuery, KeysetQuery, ProbeQuery,
    TickQueryClient,
};
use richer_fa::prefilter::AgeRange as FaAgeRange;
use richer_strategy::strategy::value::JsVal;
use serde_json::{json, Value};

struct FixedClock(i64);
impl Clock for FixedClock {
    fn now_ms(&self, _s: ClockSite) -> Result<i64, ClockError> {
        Ok(self.0)
    }
}

struct SiteClock {
    sites: Mutex<Vec<ClockSite>>,
    ms: i64,
}
impl Clock for SiteClock {
    fn now_ms(&self, site: ClockSite) -> Result<i64, ClockError> {
        self.sites.lock().unwrap().push(site);
        Ok(self.ms)
    }
}

fn jv(text: &str) -> JsonValue {
    js_json::parse_json(text).unwrap()
}

fn bundle_for_buy_condition(condition: &str) -> BacktestStrategyBundle {
    struct FakeRepo {
        row: Value,
    }
    impl richer_engine::traits::StrategyPackRepo for FakeRepo {
        fn find_by_id(&self, id: &str) -> richer_engine::traits::RepoResult<Option<Value>> {
            Ok(if self.row.get("id").and_then(|v| v.as_str()) == Some(id) {
                Some(self.row.clone())
            } else {
                None
            })
        }
    }
    let repo = FakeRepo {
        row: json!({
            "id": "p-q", "name": "q", "version": 1,
            "definition": {
                "modules": {},
                "buyLegs": [{"id": "b", "priority": 1, "condition": condition}],
                "sellLegs": [{"id": "s", "priority": 1, "condition": "profitPercent > 100", "bypassDebounce": true}]
            }
        }),
    };
    let cfg = jv(r#"{"strategyId":"p-q","platform":"fourmeme"}"#);
    let cfg_js = JsVal::from_json_value(&cfg.stringify().parse::<Value>().unwrap());
    build_backtest_strategy_bundle(
        &cfg_js,
        "exp-q",
        "2026-12-01T00:00:00.000Z",
        &repo,
        None,
        &[],
        false,
        true,
        None,
    )
    .unwrap()
}

struct RecPort {
    calls: Vec<Option<Vec<FaAgeRange>>>,
}
impl FaPreFilterPort for RecPort {
    fn set_pre_filter(&mut self, ranges: Option<Vec<FaAgeRange>>) {
        self.calls.push(ranges);
    }
}

#[test]
fn b5_prefilter_null_and_some_injection() {
    let bundle = bundle_for_buy_condition("currentVsLaunchPct >= 20");
    let logger = RecordingLogger::new();
    let mut port = RecPort { calls: Vec::new() };
    assert_eq!(apply_fa_prefilter(&mut port, &bundle, &logger, Some("exp-q")), 0);
    assert_eq!(port.calls, vec![None]);

    let bundle = bundle_for_buy_condition("tokenAgeSec >= 15 AND tokenAgeSec <= 60");
    let mut port = RecPort { calls: Vec::new() };
    assert_eq!(apply_fa_prefilter(&mut port, &bundle, &logger, Some("exp-q")), 1);
    assert_eq!(port.calls.len(), 1);
    assert_eq!(port.calls[0].as_ref().map(|r| r.len()), Some(1));
}

fn tick_row(id: i64, token: &str, block: i64, bt: &str) -> TickRow {
    TickRow::from_raw(&format!(
        r#"{{"id":{},"token_address":"{}","trade_type":"buy","trader_address":"0xt","sender_address":"0xs","price_bnb":0.003,"price_usd":null,"bnb_amount":0.1,"token_amount":10,"block_number":{},"log_index":0,"block_time":"{}","tx_hash":"0x{}","price_outlier":false,"platform":"fourmeme","quote_token":null}}"#,
        id, token, block, bt, id
    ))
    .unwrap()
}

struct OneTickClient {
    rows: Vec<TickRow>,
    log: Rc<RefCell<Vec<String>>>,
}
impl TickQueryClient for OneTickClient {
    fn head_id(&mut self, _c: Option<&str>) -> Result<Option<f64>, TickCacheError> {
        self.log.borrow_mut().push("head".into());
        Ok(Some(10.0))
    }
    fn probe_chunk(&mut self, _: Option<&str>, _: &str, _: &ProbeQuery) -> Result<Vec<f64>, TickCacheError> {
        Ok(vec![])
    }
    fn anchor_exists(&mut self, _: Option<&str>, _: f64) -> Result<bool, TickCacheError> {
        Ok(true)
    }
    fn count_fetch_chunk(&mut self, _: Option<&str>, _: &CountFetchQuery) -> Result<CountFetchPage, TickCacheError> {
        self.log.borrow_mut().push("count".into());
        Ok(CountFetchPage { count: Some(self.rows.len() as f64), data: self.rows.clone() })
    }
    fn keyset_page(&mut self, _: Option<&str>, _: &KeysetQuery) -> Result<Vec<TickRow>, TickCacheError> {
        Ok(vec![])
    }
}

struct EmptyGradSource;
impl GraduationSource for EmptyGradSource {
    fn fetch_batch(&mut self, _: Option<&str>, _: &[String]) -> Result<Vec<GradRow>, TickCacheError> {
        Ok(vec![])
    }
}

struct LogFailGrad {
    log: Rc<RefCell<Vec<String>>>,
    fail: bool,
}
impl GraduationSource for LogFailGrad {
    fn fetch_batch(&mut self, _: Option<&str>, _: &[String]) -> Result<Vec<GradRow>, TickCacheError> {
        self.log.borrow_mut().push("grad.fetch".into());
        if self.fail {
            Err(TickCacheError("grad fail".into()))
        } else {
            Ok(vec![])
        }
    }
}

struct NoProfiles;
impl TpaProfileSource for NoProfiles {
    fn load_token_profiles(&mut self, tokens: &[String]) -> Result<Vec<Value>, String> {
        Ok(tokens.iter().map(|t| json!({"token_address": t})).collect())
    }
}

struct RecTpaPort {
    log: Rc<RefCell<Vec<String>>>,
    saw_bt: Rc<RefCell<usize>>,
}
impl TpaGatePort for RecTpaPort {
    fn preload_token_profiles(
        &mut self,
        tokens: &[String],
        source: &mut dyn TpaProfileSource,
    ) -> Result<TpaPreloadOutcome, String> {
        self.log.borrow_mut().push("tpa.preload".into());
        let rows = source.load_token_profiles(tokens)?;
        Ok(TpaPreloadOutcome { token_count: tokens.len(), cache_count: rows.len() })
    }
    fn set_wallet_ticks_index(&mut self, ticks: &[richer_backtest::engine_load::ReplayTick], _patched_block_time: usize) -> Result<TpaWalletIndexOutcome, String> {
        self.log.borrow_mut().push("tpa.index".into());
        *self.saw_bt.borrow_mut() = ticks.iter().filter(|t| t.block_time.is_some()).count();
        Ok(TpaWalletIndexOutcome { tick_count: ticks.len(), log: format!("TPA 钱包门索引注入: {} 笔", ticks.len()) })
    }
    fn destroy(&mut self) {}
}

#[test]
fn b4_token_tick_index_sees_patched_block_time_after_tpa() {
    let cfg = parse_backtest_config(
        &jv(r#"{"platform":"fourmeme","strategyId":"p","backtest":{"startTime":"2026-12-05T00:00:00Z","endTime":"2026-12-07T00:00:00Z","cacheEnabled":false,"blockClock":false}}"#),
        None,
        false,
    )
    .unwrap();
    let addresses = vec!["0xAAA".to_string()];
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    let clock = FixedClock(1_700_000_000_123);
    let log = Rc::new(RefCell::new(Vec::new()));
    let mut client = OneTickClient {
        rows: vec![tick_row(1, "0xAAA", 10, "2026-12-05T00:00:00.000Z")],
        log: log.clone(),
    };
    let mut grad = EmptyGradSource;
    let mut profiles = NoProfiles;
    let saw_bt = Rc::new(RefCell::new(0usize));
    let mut port = RecTpaPort { log: log.clone(), saw_bt: saw_bt.clone() };
    let mut gtrace = GraduationTrace::default();
    let mut ttrace = TpaLoadTrace::default();
    let mut input = LoadPipelineInput {
        config: &cfg,
        addresses: &addresses,
        token_meta_len: 1,
        cache_dir: Path::new("/tmp/unused"),
        experiment_id: Some("exp-q"),
        logger: &logger,
        sleeper: &sleeper,
        clock: &clock,
        tick_client: &mut client,
        graduation_source: &mut grad,
        tpa_load_active: true,
        tpa_profiles: Some(&mut profiles),
        tpa_port: Some(&mut port),
        settle_script: None,
        graduation_trace: &mut gtrace,
        tpa_trace: &mut ttrace,
    };
    let out = run_load_pipeline(&mut input).unwrap();
    assert!(out.ticks[0].block_time.is_some());
    assert_eq!(*saw_bt.borrow(), 1);
    assert_eq!(out.ensure_block_time_patched, 1);
    assert!(out.token_tick_index[0].1[0].get("block_time").is_some());
}

struct NestErrSource {
    calls: RefCell<Vec<(i64, i64)>>,
}
impl TokenCreateSource for NestErrSource {
    fn fetch_window(&mut self, _platform: &str, start_ms: f64, end_ms: f64) -> Result<WindowPage, TickCacheError> {
        let key = (start_ms as i64, end_ms as i64);
        self.calls.borrow_mut().push(key);
        match key {
            (1000, 4998) => Ok(WindowPage { count: Some(2001.0), data: vec![] }),
            (1000, 2999) => Ok(WindowPage { count: Some(1501.0), data: vec![] }),
            (3000, 4998) => Ok(WindowPage { count: Some(1501.0), data: vec![] }),
            (1000, 1999) => Err(TickCacheError("err-1000-1999".into())),
            (2000, 2999) => Err(TickCacheError("err-2000-2999".into())),
            (3000, 3999) => Err(TickCacheError("err-3000-3999".into())),
            (4000, 4998) => Err(TickCacheError("err-4000-4998".into())),
            _ => Ok(WindowPage { count: Some(0.0), data: vec![] }),
        }
    }
}

#[test]
fn b1_window_nested_failure_winner_completion_order() {
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    let clock = FixedClock(1_700_000_000_000);
    let platforms = vec!["fourmeme".to_string()];
    let completion = vec![
        "fourmeme:4000:4998".to_string(),
        "fourmeme:3000:3999".to_string(),
        "fourmeme:2000:2999".to_string(),
        "fourmeme:1000:1999".to_string(),
    ];
    let mut src = NestErrSource { calls: RefCell::new(Vec::new()) };
    let mut trace = WindowCreateTrace::default();
    let cfg = WindowMetaConfig {
        platforms: &platforms,
        scope_key: "win-nest",
        start_ms: 1000.0,
        end_ms: 4998.0,
        cache_dir: Path::new("/tmp/qa-unused"),
        can_use_sidecar: false,
        frozen: false,
        experiment_id: Some("exp-q"),
        clock: &clock,
        logger: &logger,
        sleeper: &sleeper,
        completion_order: Some(&completion),
    };
    let err = load_token_metadata_from_window(&mut src, &cfg, &mut trace).unwrap_err();
    assert!(err.0.contains("err-4000-4998"), "got {}", err.0);
}

#[test]
fn b2_promise_all_starts_all_and_pipeline_groupa_starts_body() {
    let script = SettleScript {
        events: vec![
            SettleEvent { group_id: "g".into(), task_id: "second".into(), outcome: "err".into(), error: Some("win".into()), order: 0 },
            SettleEvent { group_id: "g".into(), task_id: "first".into(), outcome: "ok".into(), error: None, order: 1 },
        ],
    };
    let ran = RefCell::new(Vec::new());
    let tasks: Vec<(String, Box<dyn FnMut() -> Result<i32, TickCacheError>>)> = vec![
        ("first".into(), Box::new(|| { ran.borrow_mut().push("first"); Ok(1) })),
        ("second".into(), Box::new(|| { ran.borrow_mut().push("second"); Err(TickCacheError("win".into())) })),
    ];
    let (res, winner) = run_promise_all("g", tasks, Some(&script));
    assert!(res.is_err());
    assert_eq!(winner.unwrap().winner_task_id, "second");
    assert!(ran.borrow().contains(&"first"));

    let cfg = parse_backtest_config(
        &jv(r#"{"platform":"fourmeme","strategyId":"p","backtest":{"startTime":"2026-12-05T00:00:00Z","endTime":"2026-12-07T00:00:00Z","cacheEnabled":false,"blockClock":false}}"#),
        None,
        false,
    )
    .unwrap();
    let addresses = vec!["0xAAA".to_string()];
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    let clock = FixedClock(1_700_000_000_123);
    let log = Rc::new(RefCell::new(Vec::new()));
    let mut client = OneTickClient {
        rows: vec![tick_row(1, "0xAAA", 10, "2026-12-05T00:00:00.000Z")],
        log: log.clone(),
    };
    let mut grad = LogFailGrad { log: log.clone(), fail: true };
    let script = SettleScript {
        events: vec![
            SettleEvent { group_id: "loadPipeline:groupA".into(), task_id: "loadGraduationEvents".into(), outcome: "err".into(), error: None, order: 0 },
            SettleEvent { group_id: "loadPipeline:groupA".into(), task_id: "loadWssTicks".into(), outcome: "ok".into(), error: None, order: 1 },
        ],
    };
    let mut gtrace = GraduationTrace::default();
    let mut ttrace = TpaLoadTrace::default();
    let mut input = LoadPipelineInput {
        config: &cfg,
        addresses: &addresses,
        token_meta_len: 1,
        cache_dir: Path::new("/tmp/qa-unused2"),
        experiment_id: Some("exp-q"),
        logger: &logger,
        sleeper: &sleeper,
        clock: &clock,
        tick_client: &mut client,
        graduation_source: &mut grad,
        tpa_load_active: false,
        tpa_profiles: None,
        tpa_port: None,
        settle_script: Some(&script),
        graduation_trace: &mut gtrace,
        tpa_trace: &mut ttrace,
    };
    let err = run_load_pipeline(&mut input).unwrap_err();
    assert!(err.0.contains("graduation"));
    assert!(log.borrow().iter().any(|x| x == "head"), "log={:?}", log.borrow());
}

struct BatchFailSource {
    calls: RefCell<Vec<Vec<String>>>,
}
impl GraduationSource for BatchFailSource {
    fn fetch_batch(&mut self, _: Option<&str>, batch: &[String]) -> Result<Vec<GradRow>, TickCacheError> {
        self.calls.borrow_mut().push(batch.to_vec());
        Err(TickCacheError("batch fail".into()))
    }
}

#[test]
fn b2_graduation_map_pool_dispatches_second_batch() {
    let addresses: Vec<String> = (0..60).map(|i| format!("0x{:04}", i)).collect();
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    let clock = FixedClock(1_700_000_000_000);
    let mut src = BatchFailSource { calls: RefCell::new(Vec::new()) };
    let cfg = GraduationLoadConfig {
        addresses: &addresses,
        platforms: &[],
        scope_key: None,
        tick_cache_available: false,
        frozen: false,
        start_ms: None,
        end_ms: None,
        case_collection_id: None,
        cache_dir: Path::new("."),
        experiment_id: Some("exp-q"),
        clock: &clock,
        logger: &logger,
        sleeper: &sleeper,
    };
    let err = load_graduation_events(&mut src, &cfg, &mut GraduationTrace::default()).unwrap_err();
    assert!(err.0.contains("graduation"));
    let calls = src.calls.borrow();
    assert!(calls.iter().any(|b| b.contains(&addresses[50])));
}

struct AlwaysErrWindowSource;
impl TokenCreateSource for AlwaysErrWindowSource {
    fn fetch_window(&mut self, _: &str, _: f64, _: f64) -> Result<WindowPage, TickCacheError> {
        Err(TickCacheError("boom".into()))
    }
}

#[test]
fn n2_sidecar_savedat_not_consumed_on_failed_fetch() {
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    let clock = SiteClock { sites: Mutex::new(Vec::new()), ms: 1_700_000_000_000 };
    let platforms = vec!["fourmeme".to_string()];
    let mut src = AlwaysErrWindowSource;
    let mut trace = WindowCreateTrace::default();
    let cfg = WindowMetaConfig {
        platforms: &platforms,
        scope_key: "win-savedat",
        start_ms: 1000.0,
        end_ms: 2000.0,
        cache_dir: Path::new("/tmp/qa-unused3"),
        can_use_sidecar: true,
        frozen: false,
        experiment_id: Some("exp-q"),
        clock: &clock,
        logger: &logger,
        sleeper: &sleeper,
        completion_order: None,
    };
    assert!(load_token_metadata_from_window(&mut src, &cfg, &mut trace).is_err());
    assert!(!clock.sites.lock().unwrap().contains(&ClockSite::SidecarTokenMetaSavedAt));
}

#[test]
fn b3_tick_object_js_shape_raw_fields() {
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    let row = TickRow::from_raw(
        r#"{"id":1,"token_address":"0xT","trade_type":"buy","trader_address":"0xt","sender_address":"0xs","price_bnb":"0.003","bnb_amount":"0.1","token_amount":"10","block_number":null,"block_time":"2026-12-05T00:00:00.000Z","tx_hash":"0x1","log_index":null,"price_outlier":"yes","platform":"fourmeme","quote_token":null}"#,
    )
    .unwrap();
    let log = Rc::new(RefCell::new(Vec::new()));
    let mut client = OneTickClient { rows: vec![row], log };
    let cfg = EngineLoadConfig {
        platforms: vec!["fourmeme".into()],
        addresses: vec!["0xT".into()],
        source_experiment_id: None,
        tick_cache_scope_key: Some("win-q".into()),
        case_collection_id: None,
        token_address_filter: None,
        cache_enabled: false,
        force_refresh_cache: false,
        frozen_tick_cache: false,
        config_frozen_tick_cache: false,
        env_frozen: false,
        strip_sender_address: false,
        start_time_filter: None,
        end_time_filter: None,
        max_tick_rows: None,
        experiment_id: Some("exp-q".into()),
    };
    let out = load_wss_ticks(
        &mut client,
        &cfg,
        Path::new("/tmp/qa-unused4"),
        &logger,
        &sleeper,
        1_700_000_000_000.0,
    )
    .unwrap();
    let t = &out.ticks[0];
    assert!(matches!(t.price_usd, Some(x) if x.is_nan()));
    assert_eq!(t.price_outlier, json!("yes"));
    assert_eq!(t.block_number_raw, Value::Null);
    assert_eq!(t.log_index_raw, Value::Null);
    assert!(t.block_number.is_nan());
    assert!(t.log_index.is_nan());
    let js = t.to_json();
    assert_eq!(js["block_number"], Value::Null);
    assert_eq!(js["log_index"], Value::Null);
    assert_eq!(js["price_outlier"], json!("yes"));
}

#[test]
fn n1_max_tick_rows_raw_preserved_through_load_config() {
    let cfg_arr = parse_backtest_config(
        &jv(r#"{"platform":"fourmeme","backtest":{"sourceExperimentId":"s1","maxTickRows":[]}}"#),
        None,
        false,
    )
    .unwrap();
    assert_eq!(cfg_arr.max_tick_rows, 0.0);
    let lc_arr = engine_load_config_from_backtest(&cfg_arr, vec![], Some("exp".into()));
    assert_eq!(resolve_max_tick_rows(lc_arr.max_tick_rows.as_ref()), 0.0);

    let cfg_str = parse_backtest_config(
        &jv(r#"{"platform":"fourmeme","backtest":{"sourceExperimentId":"s1","maxTickRows":"abc"}}"#),
        None,
        false,
    )
    .unwrap();
    let lc_str = engine_load_config_from_backtest(&cfg_str, vec![], Some("exp".into()));
    assert!(resolve_max_tick_rows(lc_str.max_tick_rows.as_ref()).is_nan());
    let _ = HashMap::<String, String>::new();
}

struct RowChunkClient {
    next_id: std::cell::Cell<i64>,
}
impl TickQueryClient for RowChunkClient {
    fn head_id(&mut self, _: Option<&str>) -> Result<Option<f64>, TickCacheError> {
        Ok(Some(1000.0))
    }
    fn probe_chunk(&mut self, _: Option<&str>, _: &str, _: &ProbeQuery) -> Result<Vec<f64>, TickCacheError> {
        Ok(vec![])
    }
    fn anchor_exists(&mut self, _: Option<&str>, _: f64) -> Result<bool, TickCacheError> {
        Ok(true)
    }
    fn count_fetch_chunk(&mut self, _: Option<&str>, _q: &CountFetchQuery) -> Result<CountFetchPage, TickCacheError> {
        let id = self.next_id.get();
        self.next_id.set(id + 1);
        Ok(CountFetchPage {
            count: Some(1.0),
            data: vec![tick_row(id, "0xt", id, "2026-12-05T00:00:00.000Z")],
        })
    }
    fn keyset_page(&mut self, _: Option<&str>, _: &KeysetQuery) -> Result<Vec<TickRow>, TickCacheError> {
        Ok(vec![])
    }
}

#[test]
fn b2_chunk_cumulative_max_tick_rows_guard() {
    use richer_backtest::tick_source::DbTickSource;
    let sleeper = RecordingSleeper::new();
    let tokens: Vec<String> = (0..251).map(|i| format!("0x{}", i)).collect();
    let mut client = RowChunkClient { next_id: std::cell::Cell::new(1) };
    let mut src = DbTickSource::new(&mut client, tokens.clone(), "fourmeme", None, 0, 2.0, &sleeper);
    let err = src.fetch_rows_with_head(0.0, 1000.0).unwrap_err();
    assert!(err.0.contains("分页保护上限"), "got {}", err.0);

    // boundary: exactly maxTickRows allowed, > rejected
    let mut c_ok = RowChunkClient { next_id: std::cell::Cell::new(1) };
    let mut ok = DbTickSource::new(&mut c_ok, tokens[..100].to_vec(), "fourmeme", None, 0, 2.0, &sleeper);
    assert_eq!(ok.fetch_rows_with_head(0.0, 1000.0).unwrap().len(), 2);
    let mut c_bad = RowChunkClient { next_id: std::cell::Cell::new(1) };
    let mut bad = DbTickSource::new(&mut c_bad, tokens[..150].to_vec(), "fourmeme", None, 0, 2.0, &sleeper);
    assert!(bad.fetch_rows_with_head(0.0, 1000.0).is_err());
}

#[test]
fn n1_engine_build_load_config_preserves_raw_max_tick_rows() {
    use richer_backtest::engine::{BacktestEngine, BacktestEngineOptions};
    struct DummyIds;
    impl IdGenerator for DummyIds {
        fn next_id(&self, kind: IdKind) -> Result<String, ClockError> {
            Ok(format!("{}", kind.name()))
        }
        fn next_u64(&self, _kind: IdKind) -> Result<u64, ClockError> {
            Ok(1)
        }
    }
    let engine = BacktestEngine::new(BacktestEngineOptions {
        clock: std::sync::Arc::new(FixedClock(1_700_000_000_000)),
        ids: std::sync::Arc::new(DummyIds),
        base_config: None,
        env_frozen: false,
        cache_dir: std::path::PathBuf::from("."),
    });
    for (raw, want_zero, want_nan) in [(json!([]), true, false), (json!("abc"), false, true)] {
        let cfg = parse_backtest_config(
            &jv(&json!({"platform":"fourmeme","backtest":{"sourceExperimentId":"s1","maxTickRows":raw}}).to_string()),
            None,
            false,
        )
        .unwrap();
        let lc = engine.build_load_config(&cfg, vec![], Some("exp".into()));
        let r = resolve_max_tick_rows(lc.max_tick_rows.as_ref());
        if want_zero { assert_eq!(r, 0.0); }
        if want_nan { assert!(r.is_nan()); }
    }
}
