//! M2-T2 zero-DB/network tests: token metadata three channels, window trace,
//! case quirks, graduation loader + sidecars, promise-winner, mapPool empty.

use std::cell::RefCell;
use std::collections::HashMap;
use std::path::PathBuf;

use richer_backtest::data_sources::*;
use richer_backtest::determinism::{Clock, ClockError, ClockSite};
use richer_backtest::js_json::{self, JsonValue};
use richer_backtest::logging::{LogLevel, RecordingLogger};
use richer_backtest::runtime::RecordingSleeper;
use richer_backtest::tick_cache::codec::{self, TickCacheError};
use richer_backtest::tick_cache::sidecar::{
    GradRow, GraduationSource, TokenCreateSource, WindowCreateTrace, WindowEventRow, WindowPage,
};
use richer_backtest::tick_cache::store;

struct FixedClock(i64);
impl Clock for FixedClock {
    fn now_ms(&self, _site: ClockSite) -> Result<i64, ClockError> {
        Ok(self.0)
    }
}

fn tmp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "richer-m2t2-{}-{}-{}",
        name,
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn jv(text: &str) -> JsonValue {
    js_json::parse_json(text).unwrap()
}

// ───────────────────────────── metadata fakes ─────────────────────────────

struct FakeMetaClient {
    source_pages: Vec<Vec<JsonValue>>,
    source_calls: RefCell<Vec<(String, usize, usize)>>,
    case: Option<JsonValue>,
    case_err: Option<String>,
    precheck: Vec<JsonValue>,
    count: Option<Option<f64>>,
    pages: Vec<Vec<JsonValue>>,
    page_calls: RefCell<Vec<(String, usize, usize)>>,
}

impl FakeMetaClient {
    fn new() -> Self {
        FakeMetaClient {
            source_pages: Vec::new(),
            source_calls: RefCell::new(Vec::new()),
            case: None,
            case_err: None,
            precheck: Vec::new(),
            count: Some(Some(0.0)),
            pages: Vec::new(),
            page_calls: RefCell::new(Vec::new()),
        }
    }
}

impl MetadataQueryClient for FakeMetaClient {
    fn source_experiment_tokens_page(
        &mut self,
        experiment_id: &str,
        from: usize,
        limit: usize,
    ) -> Result<Vec<JsonValue>, TickCacheError> {
        self.source_calls
            .borrow_mut()
            .push((experiment_id.to_string(), from, limit));
        let idx = from / limit;
        Ok(self.source_pages.get(idx).cloned().unwrap_or_default())
    }

    fn case_collection(&mut self, id: &str) -> Result<Option<JsonValue>, TickCacheError> {
        if let Some(e) = &self.case_err {
            return Err(TickCacheError(e.clone()));
        }
        let _ = id;
        Ok(self.case.clone())
    }

    fn case_member_precheck(
        &mut self,
        _collection_id: &str,
        limit: usize,
    ) -> Result<Vec<JsonValue>, TickCacheError> {
        Ok(self.precheck.iter().take(limit).cloned().collect())
    }

    fn case_member_count(&mut self, _collection_id: &str) -> Result<Option<f64>, TickCacheError> {
        Ok(self.count.unwrap_or(None))
    }

    fn case_member_page(
        &mut self,
        collection_id: &str,
        from: usize,
        limit: usize,
    ) -> Result<Vec<JsonValue>, TickCacheError> {
        self.page_calls
            .borrow_mut()
            .push((collection_id.to_string(), from, limit));
        let idx = from / limit;
        Ok(self.pages.get(idx).cloned().unwrap_or_default())
    }
}

fn source_row(addr: &str, created_at: &str, extra_raw: &str) -> JsonValue {
    jv(&format!(
        r#"{{"token_address":"{}","token_symbol":"SYM","created_at":{},"raw_api_data":{},"creator_address":"0xc","platform":"fourmeme","launch_price_bnb":0.000001}}"#,
        addr,
        if created_at.is_empty() { "null".into() } else { format!("\"{}\"", created_at) },
        extra_raw
    ))
}

#[test]
fn source_experiment_metadata_mapping_and_pagination_guard() {
    let mut client = FakeMetaClient::new();
    client.source_pages.push(vec![
        // 9 keys exact + createdAtSec epoch 0 truthy string edge
        source_row(
            "0xAAA",
            "1970-01-01T00:00:00.000Z",
            r#"{"name":"Aa","totalSupply":"500000","creator":"0xraw","gradAmtBnb":"20","txHash":"0xtx"}"#,
        ),
        source_row(
            "0xBBB",
            "",
            r#"{"name":"","totalSupply":0,"gradAmtBnb":0}"#,
        ),
    ]);
    let map = load_token_metadata_from_source_experiment(&mut client, "src1", false).unwrap();
    assert_eq!(client.source_calls.borrow()[0], ("src1".into(), 0, 500));
    assert_eq!(map.keys(), vec!["0xAAA".to_string(), "0xBBB".to_string()]);
    let a = map.get("0xAAA").unwrap();
    let key_names: Vec<&str> = match a {
        JsonValue::Object(es) => es.iter().map(|(k, _)| k.as_str()).collect(),
        _ => panic!("not object"),
    };
    assert_eq!(
        key_names,
        vec![
            "symbol", "name", "platform", "createdAtSec", "totalSupply", "creator",
            "graduationThresholdBnb", "createTxHash", "launchPriceBnb"
        ]
    );
    assert_eq!(a.get("symbol").unwrap().as_str(), Some("SYM"));
    assert_eq!(a.get("name").unwrap().as_str(), Some("Aa"));
    assert_eq!(a.get("createdAtSec").unwrap().as_f64(), Some(0.0));
    assert_eq!(a.get("totalSupply").unwrap().as_f64(), Some(500000.0));
    // creator_address wins over raw creator
    assert_eq!(a.get("creator").unwrap().as_str(), Some("0xc"));
    assert_eq!(a.get("graduationThresholdBnb").unwrap().as_f64(), Some(20.0));
    assert_eq!(a.get("createTxHash").unwrap().as_str(), Some("0xtx"));
    assert_eq!(a.get("launchPriceBnb").unwrap().as_f64(), Some(1e-6));
    let b = map.get("0xBBB").unwrap();
    assert!(b.get("createdAtSec").unwrap().is_null());
    assert_eq!(b.get("totalSupply").unwrap().as_f64(), Some(0.0));
    assert_eq!(b.get("creator").unwrap().as_str(), Some("0xc"));
    assert!(b.get("graduationThresholdBnb").unwrap().is_null());
    assert!(b.get("createTxHash").unwrap().is_null());

    // ignoreLaunchPriceBnb => launchPriceBnb null
    let mut client2 = FakeMetaClient::new();
    client2.source_pages.push(vec![source_row("0xAAA", "", r#"{"name":"Aa"}"#)]);
    let map2 = load_token_metadata_from_source_experiment(&mut client2, "s", true).unwrap();
    assert!(map2.get("0xAAA").unwrap().get("launchPriceBnb").unwrap().is_null());

    // pagination guard: 2000 full pages + short 2001st page is accepted (same key -> bounded memory)
    let row = source_row("0xSAME", "", r#"{"name":"x"}"#);
    let mut client3 = FakeMetaClient::new();
    for _ in 0..2000 {
        client3.source_pages.push(vec![row.clone(); 500]);
    }
    let mut last_page = vec![row.clone(); 499];
    last_page.push(row.clone());
    client3.source_pages.push(last_page);
    // 2001st page has 500 rows => from becomes 1000500 > 1_000_000 => throw
    let err = load_token_metadata_from_source_experiment(&mut client3, "s", false).unwrap_err();
    assert_eq!(err.0, "源实验代币数超出分页保护上限");

    // 2001st page short (499 rows) => break accepts
    let mut client4 = FakeMetaClient::new();
    for _ in 0..2000 {
        client4.source_pages.push(vec![row.clone(); 500]);
    }
    client4.source_pages.push(vec![row.clone(); 499]);
    let map4 = load_token_metadata_from_source_experiment(&mut client4, "s", false).unwrap();
    assert_eq!(map4.len(), 1);
    assert_eq!(client4.source_calls.borrow().len(), 2001);

    // DB error prefix
    struct ErrClient;
    impl MetadataQueryClient for ErrClient {
        fn source_experiment_tokens_page(&mut self, _: &str, _: usize, _: usize) -> Result<Vec<JsonValue>, TickCacheError> {
            Err(TickCacheError("boom".into()))
        }
        fn case_collection(&mut self, _: &str) -> Result<Option<JsonValue>, TickCacheError> { Ok(None) }
        fn case_member_precheck(&mut self, _: &str, _: usize) -> Result<Vec<JsonValue>, TickCacheError> { Ok(vec![]) }
        fn case_member_count(&mut self, _: &str) -> Result<Option<f64>, TickCacheError> { Ok(None) }
        fn case_member_page(&mut self, _: &str, _: usize, _: usize) -> Result<Vec<JsonValue>, TickCacheError> { Ok(vec![]) }
    }
    let err = load_token_metadata_from_source_experiment(&mut ErrClient, "s", false).unwrap_err();
    assert_eq!(err.0, "读取源实验代币元数据失败: boom");
}

fn member(addr: &str, platform: &str, sync_state: &str) -> JsonValue {
    jv(&format!(
        r#"{{"token_address":"{}","platform":"{}","sync_state":"{}"}}"#,
        addr, platform, sync_state
    ))
}

fn case_member_row(addr: &str, platform: &str, meta_json: &str) -> JsonValue {
    jv(&format!(
        r#"{{"token_address":"{}","platform":"{}","token_meta":{}}}"#,
        addr, platform, meta_json
    ))
}

#[test]
fn case_channel_validation_q_case_1_and_metadata_q_case_2_and_shape_defence() {
    let logger = RecordingLogger::new();
    let mut client = FakeMetaClient::new();
    client.case = Some(jv(r#"{"id":"c1","name":"My Set"}"#));
    // Q-CASE-1: 1200 members but precheck limit(1000) sees only first 1000
    // (platform union + sync check confined to that subset).
    for i in 0..1000 {
        client.precheck.push(member(&format!("0x{:040}", i), "fourmeme", "synced"));
    }
    client.precheck.push(member("0xlate", "flap", "pending"));
    let validation =
        validate_case_collection(&mut client, "c1", false, &logger, Some("exp")).unwrap();
    assert_eq!(validation.name, "My Set");
    assert_eq!(validation.precheck_member_count, 1000);
    assert_eq!(validation.platforms, vec!["fourmeme"]);
    assert_eq!(validation.not_synced_count, 0);
    let log = logger.messages().last().unwrap().1.clone();
    assert_eq!(
        log,
        "📊 Case 集合通道: My Set（1000 票，平台并集=fourmeme，未同步=0）"
    );

    // unsynced gate + sample + allowPartial
    let mut client2 = FakeMetaClient::new();
    client2.case = Some(jv(r#"{"id":"c1","name":"S"}"#));
    for i in 0..7 {
        client2
            .precheck
            .push(member(&format!("0x{}", i), "flap", "pending"));
    }
    let err = validate_case_collection(&mut client2, "c1", false, &logger, None).unwrap_err();
    assert_eq!(
        err.0,
        "Case 集合含 7 个未同步成员（0x0, 0x1, 0x2, 0x3, 0x4 …）——回测将缺该部分数据；确认接受请显式配 backtest.allowPartialCaseSync=true"
    );
    let logger2 = RecordingLogger::new();
    let v2 = validate_case_collection(&mut client2, "c1", true, &logger2, None).unwrap();
    assert_eq!(v2.not_synced_count, 7);
    assert!(logger2
        .messages()
        .last()
        .unwrap()
        .1
        .ends_with("未同步=7（allowPartialCaseSync 豁免））"));

    // missing collection / db error / empty
    let mut c3 = FakeMetaClient::new();
    let e = validate_case_collection(&mut c3, "c1", false, &logger, None).unwrap_err();
    assert_eq!(e.0, "Case 集合不存在: c1");
    c3.case_err = Some("db down".into());
    let e = validate_case_collection(&mut c3, "c1", false, &logger, None).unwrap_err();
    assert_eq!(e.0, "读取 Case 集合失败: db down");
    let mut c4 = FakeMetaClient::new();
    c4.case = Some(jv(r#"{"id":"c1","name":"Empty"}"#));
    let e = validate_case_collection(&mut c4, "c1", false, &logger, None).unwrap_err();
    assert_eq!(
        e.0,
        "Case 集合为空（集合是显式资产，空集=配置错误，区别于窗口通道空集合法形状）: Empty"
    );

    // Q-CASE-2: count=null silently yields empty tokenMeta (no throw, 0 pages)
    let mut c5 = FakeMetaClient::new();
    c5.count = Some(None);
    let map = load_token_metadata_from_case_set(&mut c5, "c1", "Set1", false, &logger, None).unwrap();
    assert!(map.is_empty());
    assert!(c5.page_calls.borrow().is_empty());
    assert_eq!(
        logger.messages().last().unwrap().1,
        "Case 集合通道 token 集: 0 票（Set1）"
    );

    // normal mapping + shape defence + ignoreLaunchPriceBnb payload copy
    let mut c6 = FakeMetaClient::new();
    c6.count = Some(Some(2.0));
    c6.pages.push(vec![
        case_member_row(
            "0xAAA",
            "fourmeme",
            r#"{"payload":{"name":"Aa","symbol":"A","totalSupply":100,"creator":"0xcr","gradAmtBnb":20,"txHash":"0xt","launchPriceBnb":0.000001},"blockTimeIso":"2026-11-14T00:00:00.000Z","platform":"fourmeme"}"#,
        ),
        case_member_row(
            "0xBBB",
            "flap",
            r#"{"payload":{"name":"Fb","symbol":"F"},"blockTimeIso":null,"platform":"flap"}"#,
        ),
    ]);
    let map6 =
        load_token_metadata_from_case_set(&mut c6, "c1", "Set1", true, &logger, None).unwrap();
    assert_eq!(map6.keys(), vec!["0xAAA".to_string(), "0xBBB".to_string()]);
    let a = map6.get("0xAAA").unwrap();
    assert_eq!(a.get("totalSupply").unwrap().as_f64(), Some(100.0));
    assert!(a.get("launchPriceBnb").unwrap().is_null());
    assert_eq!(a.get("createdAtSec").unwrap().as_f64(), Some(1794614400.0));
    let b = map6.get("0xBBB").unwrap();
    assert_eq!(b.get("platform").unwrap().as_str(), Some("flap"));
    // flap totalSupply constant
    assert_eq!(b.get("totalSupply").unwrap().as_f64(), Some(1e9));
    assert!(b.get("createdAtSec").unwrap().is_null());

    // old flat shape defence
    let mut c7 = FakeMetaClient::new();
    c7.count = Some(Some(1.0));
    c7.pages
        .push(vec![case_member_row("0xBAD", "fourmeme", r#"{"name":"x"}"#)]);
    let e = load_token_metadata_from_case_set(&mut c7, "c1", "Set1", false, &logger, None)
        .unwrap_err();
    assert!(e.0.starts_with("Case 集合成员 token_meta 非正式快照形状（缺 payload/blockTimeIso 键）: 0xBAD"));
    assert!(e.0.contains("migrate-jg6-token-meta.cjs"));

    // count > 5000 / reconciliation mismatch
    let mut c8 = FakeMetaClient::new();
    c8.count = Some(Some(5001.0));
    let e = load_token_metadata_from_case_set(&mut c8, "c1", "S", false, &logger, None).unwrap_err();
    assert_eq!(e.0, "Case 集合成员 5001 超总上限 5000（数据形状异常，宁拒不漏）");
    let mut c9 = FakeMetaClient::new();
    c9.count = Some(Some(2.0));
    c9.pages.push(vec![case_member_row(
        "0xAAA",
        "fourmeme",
        r#"{"payload":{"name":"Aa"},"blockTimeIso":null}"#,
    )]);
    let e = load_token_metadata_from_case_set(&mut c9, "c1", "S", false, &logger, None).unwrap_err();
    assert_eq!(e.0, "Case 集合成员对账失配（分页累计 1 ≠ count 2）");
}

// ───────────────────────────── window fakes ─────────────────────────────

struct FakeWindowSource {
    pages: HashMap<String, Result<WindowPage, TickCacheError>>,
    calls: RefCell<Vec<(String, f64, f64)>>,
}

impl FakeWindowSource {
    fn new() -> Self {
        FakeWindowSource {
            pages: HashMap::new(),
            calls: RefCell::new(Vec::new()),
        }
    }
}

impl TokenCreateSource for FakeWindowSource {
    fn fetch_window(
        &mut self,
        platform: &str,
        start_ms: f64,
        end_ms: f64,
    ) -> Result<WindowPage, TickCacheError> {
        self.calls
            .borrow_mut()
            .push((platform.to_string(), start_ms, end_ms));
        let key = format!("{}:{}:{}", platform, start_ms, end_ms);
        match self.pages.get(&key) {
            Some(Ok(p)) => Ok(p.clone()),
            Some(Err(e)) => Err(TickCacheError(e.0.clone())),
            None => Ok(WindowPage {
                count: Some(0.0),
                data: vec![],
            }),
        }
    }
}

fn win_row(addr: &str, symbol: &str, bt: &str) -> WindowEventRow {
    WindowEventRow {
        token_address: JsonValue::String(addr.into()),
        platform: JsonValue::String("fourmeme".into()),
        payload: jv(&format!(
            r#"{{"name":"{}","symbol":"{}","totalSupply":"500000","creator":"0xc"}}"#,
            symbol, symbol
        )),
        block_time: JsonValue::String(bt.into()),
    }
}

fn window_cfg<'a>(
    platforms: &'a [String],
    scope: &'a str,
    cache_dir: &'a std::path::Path,
    frozen: bool,
    clock: &'a FixedClock,
    logger: &'a RecordingLogger,
    sleeper: &'a RecordingSleeper,
    completion: Option<&'a [String]>,
) -> WindowMetaConfig<'a> {
    WindowMetaConfig {
        platforms,
        scope_key: scope,
        start_ms: 1000.0,
        end_ms: 5000.0,
        cache_dir,
        can_use_sidecar: true,
        frozen,
        experiment_id: Some("exp"),
        clock,
        logger,
        sleeper,
        completion_order: completion,
    }
}

#[test]
fn window_metadata_trace_sidecar_frozen_and_quirks() {
    let cache = tmp_dir("win");
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    let clock = FixedClock(1_798_101_460_316);
    let platforms = vec!["fourmeme".to_string()];
    let mut src = FakeWindowSource::new();
    // root [1000,5000] count 4 > 1000 -> split mid = 3000: left [1000,3000], right [3001,5000]
    src.pages.insert(
        "fourmeme:1000:5000".into(),
        Ok(WindowPage { count: Some(1500.0), data: vec![] }),
    );
    // left returns 1 row, right returns 2 rows (same address duplicate latest wins)
    src.pages.insert(
        "fourmeme:1000:3000".into(),
        Ok(WindowPage {
            count: Some(2.0),
            data: vec![
                win_row("0xAA", "L", "2026-01-01T00:00:01.000Z"),
                win_row("0xBB", "B", "2026-01-01T00:00:02.000Z"),
            ],
        }),
    );
    src.pages.insert(
        "fourmeme:3001:5000".into(),
        Ok(WindowPage {
            count: Some(2.0),
            data: vec![
                // same address with EARLIER block_time replaces earlier-absorbed value if absorbed first
                win_row("0xAA", "R_EARLY", "2026-01-01T00:00:00.500Z"),
                win_row("0xCC", "C", "2026-01-01T00:00:03.000Z"),
            ],
        }),
    );
    // completion order: right first, then left => entries order AA(R_EARLY), CC, BB
    let left_id = "fourmeme:1000:3000";
    let right_id = "fourmeme:3001:5000";
    let completion = vec![right_id.to_string(), left_id.to_string()];
    let mut trace = WindowCreateTrace::default();
    let cfg = window_cfg(
        &platforms,
        "win-1000-5000",
        &cache,
        false,
        &clock,
        &logger,
        &sleeper,
        Some(&completion),
    );
    let map = load_token_metadata_from_window(&mut src, &cfg, &mut trace).unwrap();
    assert_eq!(trace.completion_order, vec![right_id.to_string(), left_id.to_string()]);
    assert_eq!(trace.absorb_order, vec![right_id.to_string(), left_id.to_string()]);
    // Q-ABSORB-ORDER: entries follow completion order
    assert_eq!(
        map.keys(),
        vec!["0xAA".to_string(), "0xCC".to_string(), "0xBB".to_string()]
    );
    // right absorbed first; left same addr later with later time -> keep right's earlier row
    assert_eq!(
        map.get("0xAA").unwrap().get("symbol").unwrap().as_str(),
        Some("R_EARLY")
    );
    // sidecar written with savedAt from clock site
    let pk = codec::platform_key(&platforms);
    let file = codec::token_meta_filename("win-1000-5000", &pk);
    let side = store::read_meta_json(&cache, "win-1000-5000", &file)
        .unwrap()
        .unwrap();
    assert_eq!(
        side.get("savedAt").unwrap().as_str(),
        Some("2026-12-24T08:37:40.316Z")
    );
    assert_eq!(
        side.get("platformCounts").unwrap().get("fourmeme").unwrap().as_f64(),
        Some(3.0)
    );
    assert_eq!(side.get("entries").unwrap().as_array().unwrap().len(), 3);
    assert!(logger
        .messages()
        .iter()
        .any(|(lvl, m)| *lvl == LogLevel::Info && m == "时间范围通道 token 集 (fourmeme): 窗口 token_create 3 票"));

    // frozen read: zero source calls; same map; logs frozen hit
    let logger_f = RecordingLogger::new();
    let mut src_f = FakeWindowSource::new();
    let mut trace_f = WindowCreateTrace::default();
    let cfg_f = window_cfg(
        &platforms,
        "win-1000-5000",
        &cache,
        true,
        &clock,
        &logger_f,
        &sleeper,
        None,
    );
    let map_f = load_token_metadata_from_window(&mut src_f, &cfg_f, &mut trace_f).unwrap();
    assert_eq!(map_f, map);
    assert!(src_f.calls.borrow().is_empty());
    assert!(logger_f
        .messages()
        .iter()
        .any(|(_, m)| m.starts_with("🧊 token 元数据 frozen 快照命中: 3 票")));

    // frozen missing fails loud
    let cache_missing = tmp_dir("win-missing");
    let mut trace_m = WindowCreateTrace::default();
    let cfg_m = window_cfg(
        &platforms,
        "win-1000-5000",
        &cache_missing,
        true,
        &clock,
        &logger_f,
        &sleeper,
        None,
    );
    let e = load_token_metadata_from_window(&mut src_f, &cfg_m, &mut trace_m).unwrap_err();
    assert!(e.0.starts_with("frozen 只读模式缺少窗口 token 元数据快照"));

    // Q-CREATE-EQUAL: equal block_time keeps first absorbed row
    let cache_eq = tmp_dir("win-eq");
    let mut src_eq = FakeWindowSource::new();
    src_eq.pages.insert(
        "fourmeme:1000:5000".into(),
        Ok(WindowPage { count: Some(1001.0), data: vec![] }),
    );
    src_eq.pages.insert(
        "fourmeme:1000:3000".into(),
        Ok(WindowPage {
            count: Some(1.0),
            data: vec![win_row("0xAA", "FIRST", "2026-01-01T00:00:01.000Z")],
        }),
    );
    src_eq.pages.insert(
        "fourmeme:3001:5000".into(),
        Ok(WindowPage {
            count: Some(1.0),
            data: vec![win_row("0xAA", "SECOND", "2026-01-01T00:00:01.000Z")],
        }),
    );
    let mut trace_eq = WindowCreateTrace::default();
    let completion_eq = [left_id.to_string(), right_id.to_string()];
    let cfg_eq = window_cfg(
        &platforms,
        "win-eq",
        &cache_eq,
        false,
        &clock,
        &logger,
        &sleeper,
        Some(&completion_eq),
    );
    let map_eq = load_token_metadata_from_window(&mut src_eq, &cfg_eq, &mut trace_eq).unwrap();
    assert_eq!(
        map_eq.get("0xAA").unwrap().get("symbol").unwrap().as_str(),
        Some("FIRST")
    );

    // count null throws; mismatch throws; leaf <=1s throws; empty window warns
    let cache_err = tmp_dir("win-err");
    let mut src_err = FakeWindowSource::new();
    src_err.pages.insert(
        "fourmeme:1000:5000".into(),
        Ok(WindowPage { count: None, data: vec![] }),
    );
    let mut tr = WindowCreateTrace::default();
    let cfg_e = window_cfg(&platforms, "s", &cache_err, false, &clock, &logger, &sleeper, None);
    let e = load_token_metadata_from_window(&mut src_err, &cfg_e, &mut tr).unwrap_err();
    assert_eq!(e.0, "wss_events token_create count 形状异常（null）: platform=fourmeme");

    let mut src_mis = FakeWindowSource::new();
    src_mis.pages.insert(
        "fourmeme:1000:5000".into(),
        Ok(WindowPage { count: Some(2.0), data: vec![win_row("0xA", "A", "2026-01-01T00:00:01Z")] }),
    );
    let mut tr2 = WindowCreateTrace::default();
    let e = load_token_metadata_from_window(&mut src_mis, &cfg_e, &mut tr2).unwrap_err();
    assert!(e.0.starts_with("窗口 token_create 对账失配（无序页 1 ≠ count 2）"));

    let mut src_leaf = FakeWindowSource::new();
    src_leaf.pages.insert(
        "fourmeme:1000:1999".into(),
        Ok(WindowPage { count: Some(1500.0), data: vec![] }),
    );
    let mut tr3 = WindowCreateTrace::default();
    let cfg_leaf = WindowMetaConfig {
        start_ms: 1000.0,
        end_ms: 1999.0,
        ..cfg_e
    };
    let e = load_token_metadata_from_window(&mut src_leaf, &cfg_leaf, &mut tr3).unwrap_err();
    assert!(e.0.starts_with("窗口二分到 ≤1s 仍 1500 行 > 页上限"));

    let cache_empty = tmp_dir("win-empty");
    let logger_e = RecordingLogger::new();
    let mut src_empty = FakeWindowSource::new();
    let mut tr4 = WindowCreateTrace::default();
    let cfg_empty = window_cfg(
        &platforms,
        "win-empty",
        &cache_empty,
        false,
        &clock,
        &logger_e,
        &sleeper,
        None,
    );
    let map_empty = load_token_metadata_from_window(&mut src_empty, &cfg_empty, &mut tr4).unwrap();
    assert!(map_empty.is_empty());
    assert!(logger_e
        .messages()
        .iter()
        .any(|(lvl, m)| *lvl == LogLevel::Warn && m.starts_with("窗口内无 token_create 事件")));

    // sidecar write failure only warns (scope path is a file)
    let cache_bad = tmp_dir("win-bad");
    std::fs::write(cache_bad.join("win-bad"), b"x").unwrap();
    let logger_b = RecordingLogger::new();
    let mut src_b = FakeWindowSource::new();
    let mut tr5 = WindowCreateTrace::default();
    let cfg_b = window_cfg(
        &platforms,
        "win-bad",
        &cache_bad,
        false,
        &clock,
        &logger_b,
        &sleeper,
        None,
    );
    let _ = load_token_metadata_from_window(&mut src_b, &cfg_b, &mut tr5).unwrap();
    assert!(logger_b
        .messages()
        .iter()
        .any(|(lvl, m)| *lvl == LogLevel::Warn && m.starts_with("窗口 token 元数据 sidecar 写入失败")));
    let _ = std::fs::remove_dir_all(&cache);
    let _ = std::fs::remove_dir_all(&cache_missing);
    let _ = std::fs::remove_dir_all(&cache_eq);
    let _ = std::fs::remove_dir_all(&cache_err);
    let _ = std::fs::remove_dir_all(&cache_empty);
    let _ = std::fs::remove_dir_all(&cache_bad);
}

// ───────────────────────────── graduation loader ─────────────────────────────

struct FakeGradSource {
    rows: HashMap<String, Vec<GradRow>>,
    calls: RefCell<Vec<(Option<String>, Vec<String>)>>,
}

impl GraduationSource for FakeGradSource {
    fn fetch_batch(
        &mut self,
        case_collection_id: Option<&str>,
        batch: &[String],
    ) -> Result<Vec<GradRow>, TickCacheError> {
        self.calls.borrow_mut().push((
            case_collection_id.map(|s| s.to_string()),
            batch.to_vec(),
        ));
        let key = batch.join(",");
        Ok(self.rows.get(&key).cloned().unwrap_or_default())
    }
}

fn grow(addr: &str, payload: &str, bt: &str) -> GradRow {
    GradRow {
        token_address: JsonValue::String(addr.into()),
        payload: jv(payload),
        block_time: if bt.is_empty() {
            JsonValue::Null
        } else {
            JsonValue::String(bt.into())
        },
    }
}

#[test]
fn graduation_loader_sidecar_tie_trace_and_frozen() {
    let cache = tmp_dir("grad");
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    let clock = FixedClock(1_798_101_460_316);
    let addresses: Vec<String> = vec!["0xA".into(), "0xB".into()];
    let platforms = vec!["flap".to_string(), "fourmeme".to_string()];
    // Q-GRAD-TIE: same tsMs across two batches (batch index 0 then 1 => order preserved).
    let mut src = FakeGradSource {
        rows: HashMap::new(),
        calls: RefCell::new(Vec::new()),
    };
    src.rows.insert(
        "0xA,0xB".into(),
        vec![
            grow("0xA", r#"{"blockTimeMs":2000,"fundsBnb":0,"quoteToken":null}"#, "2026-01-01T00:00:00Z"),
            grow("0xB", r#"{"fundsBnb":1.5}"#, "2026-01-01T00:00:02.000Z"),
            grow("0xA", "{}", ""),
            grow("0xA", r#"{"blockTimeMs":99999}"#, "2026-01-01T00:00:00Z"),
        ],
    );
    let mut src2 = FakeGradSource {
        rows: HashMap::new(),
        calls: RefCell::new(Vec::new()),
    };
    src2.rows.insert(
        "0xA,0xB".into(),
        vec![
            grow("0xB", r#"{"blockTimeMs":2000,"fundsBnb":2}"#, "2026-01-01T00:00:00Z"),
            grow("0xA", r#"{"blockTimeMs":2000,"fundsBnb":3}"#, "2026-01-01T00:00:00Z"),
        ],
    );
    let mut trace = GraduationTrace::default();
    let cfg = GraduationLoadConfig {
        addresses: &addresses,
        platforms: &platforms,
        scope_key: Some("case-abc"),
        tick_cache_available: true,
        frozen: false,
        start_ms: Some(1000.0),
        end_ms: Some(2_000_000.0),
        case_collection_id: Some("c1"),
        cache_dir: &cache,
        experiment_id: Some("exp"),
        clock: &clock,
        logger: &logger,
        sleeper: &sleeper,
    };
    let events = load_graduation_events(&mut src2, &cfg, &mut trace).unwrap();
    // tie order = batch order then DB row order => B then A
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].token, "0xB");
    assert_eq!(events[1].token, "0xA");
    assert_eq!(events[0].ts_ms, 2000.0);
    assert_eq!(trace.sorted_events, events);
    assert_eq!(trace.batches.len(), 1);
    assert_eq!(trace.batches[0].addresses, vec!["0xA", "0xB"]);

    // normal filtering/mapping + sidecar
    let events2 = load_graduation_events(&mut src, &cfg, &mut GraduationTrace::default()).unwrap();
    // rows: A@2000 funds null; B@block_time 2026-01-01T00:00:02Z = 1767225602000; A missing anchor skipped; A@99999 filtered start=1000.. end=2_000_000 includes? 99999 < end -> included!
    // Wait window [1000, 2000000] includes 99999; use narrower window to filter out 99999 below.
    let _ = events2;
    let narrow_cfg = GraduationLoadConfig {
        start_ms: Some(1_767_225_600_000.0),
        end_ms: Some(1_767_225_602_000.0),
        ..cfg
    };
    let events3 =
        load_graduation_events(&mut src, &narrow_cfg, &mut GraduationTrace::default()).unwrap();
    // start=1767225600000 => A ts=2000 / 99999 filtered => only B survives
    assert_eq!(events3.len(), 1);
    assert_eq!(events3[0].token, "0xB");
    assert_eq!(events3[0].ts_ms, 1_767_225_602_000.0);
    // hmm ensure payload precedence with a wide window that includes both: blockTimeMs 10^13
    let mut src_prec = FakeGradSource {
        rows: HashMap::new(),
        calls: RefCell::new(Vec::new()),
    };
    src_prec.rows.insert(
        "0xA,0xB".into(),
        vec![grow(
            "0xA",
            r#"{"blockTimeMs":1767225600000,"fundsBnb":"0","quoteToken":""}"#,
            "2020-01-01T00:00:00.000Z",
        )],
    );
    let cfg_prec = GraduationLoadConfig {
        start_ms: Some(1000.0),
        end_ms: Some(1_767_225_600_001.0),
        ..cfg
    };
    let ev = load_graduation_events(&mut src_prec, &cfg_prec, &mut GraduationTrace::default()).unwrap();
    assert_eq!(ev.len(), 1);
    assert_eq!(ev[0].ts_ms, 1_767_225_600_000.0);
    assert!(ev[0].funds_bnb.is_null());
    assert_eq!(ev[0].quote_token.as_str(), Some(""));

    // frozen read zero DB; same sidecar
    // write sidecar first with wide cfg by calling loader (src_prec ignored rows?) do proper:
    let mut trace_s = GraduationTrace::default();
    let ev_s = load_graduation_events(&mut src2, &cfg, &mut trace_s).unwrap();
    let logger_f = RecordingLogger::new();
    let mut src_f = FakeGradSource {
        rows: HashMap::new(),
        calls: RefCell::new(Vec::new()),
    };
    let frozen_cfg = GraduationLoadConfig {
        frozen: true,
        logger: &logger_f,
        ..cfg
    };
    let ev_f = load_graduation_events(&mut src_f, &frozen_cfg, &mut GraduationTrace::default())
        .unwrap();
    assert_eq!(ev_f, ev_s);
    assert!(src_f.calls.borrow().is_empty());
    assert!(logger_f
        .messages()
        .iter()
        .any(|(_, m)| m.contains("graduation 事件装载: 2 个（token 集合 2，窗口内；frozen 快照，零 DB 查询）")));

    let e = load_graduation_events(
        &mut src_f,
        &GraduationLoadConfig {
            scope_key: Some("case-none"),
            ..frozen_cfg
        },
        &mut GraduationTrace::default(),
    )
    .unwrap_err();
    assert!(e.0.starts_with("frozen 只读模式缺少 graduation 事件快照"));

    // retry semantics: 1 failure -> sleep 1000 -> success
    struct FlakyGrad {
        calls: usize,
    }
    impl GraduationSource for FlakyGrad {
        fn fetch_batch(&mut self, _: Option<&str>, _: &[String]) -> Result<Vec<GradRow>, TickCacheError> {
            self.calls += 1;
            if self.calls == 1 {
                Err(TickCacheError("temp".into()))
            } else {
                Ok(vec![])
            }
        }
    }
    let sleeper2 = RecordingSleeper::new();
    let mut flaky = FlakyGrad { calls: 0 };
    let cfg2 = GraduationLoadConfig {
        sleeper: &sleeper2,
        frozen: false,
        scope_key: None,
        ..cfg
    };
    let _ = load_graduation_events(&mut flaky, &cfg2, &mut GraduationTrace::default()).unwrap();
    assert_eq!(sleeper2.recorded(), vec![1000]);

    let _ = std::fs::remove_dir_all(&cache);
}

// ───────────────────────────── filter / settle / mapPool ─────────────────────────────

#[test]
fn token_address_filter_and_effective_notes() {
    let logger = RecordingLogger::new();
    let mut meta = TokenMetaMap::new();
    for k in ["0xaaa", "0xbbb", "0xCCC", "0xddd"] {
        meta.set(
            k.to_string(),
            JsonValue::Object(vec![("symbol".into(), JsonValue::String(k.into()))]),
        );
    }
    apply_token_address_filter(
        &mut meta,
        Some(&["0xDDD".into(), "0xaaa".into(), "0xzzz".into(), "0xY".into()]),
        &logger,
        Some("exp"),
    );
    assert_eq!(meta.keys(), vec!["0xaaa".to_string(), "0xddd".to_string()]);
    let warn = logger.messages().last().unwrap().1.clone();
    assert_eq!(
        warn,
        "token 集限定 (backtest.tokenAddresses): token 集 4 票 → 2 票；⚠️ 2 个限定地址不在回测 token 集（将零 ticks 零信号）: 0xy, 0xzzz"
    );
    apply_token_address_filter(&mut meta, None, &logger, Some("exp"));
    assert_eq!(meta.len(), 2);
}

#[test]
fn settle_script_promise_failure_winner_and_mappool_empty() {
    let script = SettleScript {
        events: vec![
            SettleEvent {
                group_id: "loadPipeline:groupA".into(),
                task_id: "second".into(),
                outcome: "err".into(),
                error: Some("win".into()),
                order: 0,
            },
            SettleEvent {
                group_id: "loadPipeline:groupA".into(),
                task_id: "first".into(),
                outcome: "err".into(),
                error: Some("late".into()),
                order: 1,
            },
        ],
    };
    let ran = RefCell::new(Vec::new());
    let tasks: Vec<(String, Box<dyn FnMut() -> Result<i32, TickCacheError>>)> = vec![
        (
            "first".into(),
            Box::new(|| {
                ran.borrow_mut().push("first");
                Err(TickCacheError("late".into()))
            }),
        ),
        (
            "second".into(),
            Box::new(|| {
                ran.borrow_mut().push("second");
                Err(TickCacheError("win".into()))
            }),
        ),
        (
            "third".into(),
            Box::new(|| {
                ran.borrow_mut().push("third");
                Ok(3)
            }),
        ),
    ];
    let (res, winner) = run_promise_all("loadPipeline:groupA", tasks, Some(&script));
    let err = res.unwrap_err();
    assert_eq!(err.0, "win");
    let winner = winner.unwrap();
    assert_eq!(winner.winner_task_id, "second");
    assert_eq!(winner.error, "win");
    // JS Promise.all starts all mapped tasks; only the first-settling rejection wins.
    assert_eq!(ran.borrow().as_slice(), &["first", "second", "third"]);

    // success results in input order despite settle order
    let script2 = SettleScript {
        events: vec![
            SettleEvent { group_id: "g".into(), task_id: "b".into(), outcome: "ok".into(), error: None, order: 0 },
            SettleEvent { group_id: "g".into(), task_id: "a".into(), outcome: "ok".into(), error: None, order: 1 },
        ],
    };
    let tasks2: Vec<(String, Box<dyn FnMut() -> Result<i32, TickCacheError>>)> = vec![
        ("a".into(), Box::new(|| Ok(1))),
        ("b".into(), Box::new(|| Ok(2))),
    ];
    let (res2, winner2) = run_promise_all("g", tasks2, Some(&script2));
    assert_eq!(res2.unwrap(), vec![1, 2]);
    assert!(winner2.is_none());

    // Q-MAPPOOL-EMPTY
    let calls = RefCell::new(0);
    let out: Vec<i32> = map_pool(&[] as &[i32], 5, |_: usize, _: &i32| {
        *calls.borrow_mut() += 1;
        Ok(0)
    })
    .unwrap();
    assert!(out.is_empty());
    assert_eq!(*calls.borrow(), 0);
    let out2 = map_pool(&[1, 2, 3], 2, |i, x| Ok(i + *x)).unwrap();
    assert_eq!(out2, vec![1, 3, 5]);
}

#[test]
fn ensure_ticks_block_time_for_replay_tick() {
    use richer_backtest::engine_load::ReplayTick;
    let mut ticks = vec![
        ReplayTick {
            token_address: "0xT".into(),
            trade_type: "buy".into(),
            trader_address: "0xt".into(),
            sender_address: None,
            price_bnb: 1.0,
            price_usd: None,
            bnb_amount: 0.1,
            token_amount: 1.0,
            block_number: 1.0,
            block_number_raw: serde_json::json!(1),
            timestamp: 1_700_000_000_123.0,
            tx_hash: "0x1".into(),
            log_index: 0.0,
            log_index_raw: serde_json::json!(0),
            price_outlier: serde_json::json!(false),
            platform: "fourmeme".into(),
            quote_token: None,
            vt: None,
            block_time: None,
        },
        ReplayTick {
            block_time: Some("existing".into()),
            timestamp: 1_700_000_001_000.0,
            ..ticks_placeholder()
        },
    ];
    let n = ensure_ticks_block_time(&mut ticks).unwrap();
    assert_eq!(n, 1);
    assert_eq!(
        ticks[0].block_time.as_deref(),
        Some("2023-11-14T22:13:20.123Z")
    );
    assert_eq!(ticks[1].block_time.as_deref(), Some("existing"));
}

fn ticks_placeholder() -> richer_backtest::engine_load::ReplayTick {
    richer_backtest::engine_load::ReplayTick {
        token_address: "0xT".into(),
        trade_type: "buy".into(),
        trader_address: "0xt".into(),
        sender_address: None,
        price_bnb: 1.0,
        price_usd: None,
        bnb_amount: 0.1,
        token_amount: 1.0,
        block_number: 1.0,
        block_number_raw: serde_json::json!(1),
        timestamp: 0.0,
        tx_hash: "0x1".into(),
        log_index: 0.0,
        log_index_raw: serde_json::json!(0),
        price_outlier: serde_json::json!(false),
        platform: "fourmeme".into(),
        quote_token: None,
        vt: None,
        block_time: None,
    }
}
