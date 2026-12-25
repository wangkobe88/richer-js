//! M2-T3 zero-DB/network tests: strategy pack resolution/Gate0 via shared
//! richer-engine module, backtest strategy-array assembly, trigger keys /
//! preFilter / stalled=45 / TPA gate, load pipeline ordering + BlockClock
//! wiring + ensureTicksBlockTime + settle failure winner.

use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;

use richer_backtest::config::parse_backtest_config;
use richer_backtest::determinism::{Clock, ClockError, ClockSite};
use richer_backtest::engine_load::ReplayTick;
use richer_backtest::init::*;
use richer_backtest::data_sources::{GraduationTrace, SettleEvent, SettleScript};
use richer_backtest::js_json::{self, JsonValue};
use richer_backtest::logging::{LogLevel, RecordingLogger};
use richer_backtest::runtime::RecordingSleeper;
use richer_backtest::tick_cache::codec::{TickCacheError, TickRow};
use richer_backtest::tick_cache::sidecar::{GradRow, GraduationSource};
use richer_backtest::tick_source::{
    CountFetchPage, CountFetchQuery, KeysetQuery, ProbeQuery, TickQueryClient,
};
use richer_engine::r#abstract::strategy_pack::{
    assemble_backtest_strategy_array, UnifiedV2Mode,
};
use richer_engine::traits::{RepoResult, StrategyPackRepo};
use richer_strategy::strategy::value::JsVal;
use serde_json::{json, Value};

struct FixedClock(i64);
impl Clock for FixedClock {
    fn now_ms(&self, _site: ClockSite) -> Result<i64, ClockError> {
        Ok(self.0)
    }
}

struct FakePackRepo {
    row: Option<Value>,
    calls: RefCell<Vec<String>>,
}
impl StrategyPackRepo for FakePackRepo {
    fn find_by_id(&self, id: &str) -> RepoResult<Option<Value>> {
        self.calls.borrow_mut().push(id.to_string());
        Ok(self.row.clone())
    }
}

fn err_of<T>(r: Result<T, richer_backtest::engine::EngineError>) -> richer_backtest::engine::EngineError {
    match r {
        Ok(_) => panic!("expected error"),
        Err(e) => e,
    }
}

fn jsv(v: Value) -> JsVal {
    JsVal::from_json_value(&v)
}

fn pack_u3() -> Value {
    json!({
        "id": "p1", "name": "u3-pack", "version": 7,
        "definition": {
            "modules": {},
            "buyLegs": [
                {
                    "id": "raw-b0", "priority": 1, "buyPhase": "first",
                    "condition": "tokenAgeSec >= 15 AND tokenAgeSec <= 120",
                    "stalledScanAfterSec": 999,
                    "signalGate": null,
                    "cards": 4, "cooldownSec": 30
                }
            ],
            "sellLegs": [
                {
                    "id": "raw-s0", "priority": 2,
                    "condition": "profitPercent > 100",
                    "bypassDebounce": true,
                    "cumulativeLossLockPct": -25
                }
            ]
        }
    })
}

fn pack_u1(signal_gate_real_leg: bool) -> Value {
    let mut buy = json!({
        "id": "b", "priority": 1, "condition": "tokenAgeSec >= 5",
    });
    if signal_gate_real_leg {
        buy.as_object_mut().unwrap().insert(
            "signalGate".into(),
            json!({"maxTriggers": 2, "fpRetry": 1}),
        );
    }
    json!({
        "id": "p-u1", "name": "u1", "version": 3,
        "definition": {
            "modules": {"cheatCheck":"v2","actFrontGate":"v2","buyPointCheck":"v2","factorCheck":"v1"},
            "buyLegs": [buy],
            "sellLegs": [{"id":"s","priority":1,"condition":"profitPercent > 50","bypassDebounce":true}]
        }
    })
}

#[test]
fn strategy_bundle_u3_keys_prefilter_stalled45_and_burst() {
    let repo = FakePackRepo {
        row: Some(pack_u3()),
        calls: RefCell::new(Vec::new()),
    };
    let cfg = json!({"strategyId": "p1", "platform": "fourmeme"});
    let bundle = build_backtest_strategy_bundle(
        &jsv(cfg.clone()),
        "exp-1",
        "2026-12-01T00:00:00.000Z",
        &repo,
        None,
        &[],
        false,
        true,
        None,
    )
    .unwrap();
    assert_eq!(repo.calls.borrow().as_slice(), &["p1"]);
    assert_eq!(bundle.mode, UnifiedV2Mode::PureCondition);
    assert_eq!(bundle.strategy_count, 2);
    assert_eq!(bundle.cum_loss_lock_pct, Some(-25.0));
    assert_eq!(bundle.stalled_scan_after_sec, 45.0); // Q-STALL-SCAN: 999 not transmitted
    assert!(!bundle.stalled_sell_leg_scan_enabled); // no stall leg (idleSecSince... absent)
    assert!(bundle.legacy_pre_buy_used == false);
    assert_eq!(bundle.sg_excluded_ids, None);
    assert!(bundle.pre_filter_applied);
    assert_eq!(bundle.pre_filter_ranges.len(), 1);
    let r = &bundle.pre_filter_ranges[0];
    assert_eq!(r.min_age_minutes, 0.25);
    assert_eq!(r.max_age_minutes, 2.0);
    let tk = bundle.buy_trigger_keys.clone().unwrap();
    assert!(tk.contains(&"tokenAgeSec".to_string()));
    let cheap = bundle.trigger_cheap_keys.clone().unwrap();
    assert!(cheap.contains(&"tokenAgeSec".to_string()));
    assert_eq!(bundle.burst_cooldown, None);
    // strategyResolved carries resolvedAt + pack id/version
    let resolved = bundle.strategy_resolved.clone();
    assert_eq!(resolved.prop("id").as_str(), Some("p1"));
    assert_eq!(
        resolved.prop("resolvedAt").as_str(),
        Some("2026-12-01T00:00:00.000Z")
    );
    // explicit burstCooldown {} => five defaults
    let mut p = pack_u3();
    p["definition"]["burstCooldown"] = json!({});
    let repo2 = FakePackRepo { row: Some(p), calls: RefCell::new(Vec::new()) };
    let b2 = build_backtest_strategy_bundle(
        &jsv(cfg.clone()),
        "exp-1",
        "t",
        &repo2,
        None,
        &[],
        false,
        false,
        None,
    )
    .unwrap();
    let bc = b2.burst_cooldown.unwrap();
    assert_eq!(bc.check1_sec, 15.0);
    assert_eq!(bc.check1_min_absorb_bnb, 0.1);
    assert_eq!(bc.check2_confirm_sec, 8.0);
    assert_eq!(bc.check2_sec, 30.0);
    assert_eq!(bc.check2_min_absorb_bnb, 0.05);
    assert!(!b2.pre_filter_applied);
    assert!(!b2.fa_pre_filter);
}

#[test]
fn strategy_array_assembly_js_whitelist_and_key_order() {
    let cfg = jsv(json!({
        "buyStrategies": [{
            "name": "Custom Buy", "priority": 5, "buyPhase": "first", "condition": "a > 1",
            "bypassDebounce": true, "lockTokenAfterSell": true, "cumulativeLossLockPct": -3,
            "sellDebounce": {"debounceMs": 1000, "minTicks": 1, "maxWaitMs": 60000},
            "sellPercentage": 0.5, "cards": 4, "cooldownSec": 9,
            "sellKind": "detection", "passGate": "weak_zhuang", "groups": ["g"], "cycle": "c",
            "pointType": "p", "stalledScanAfterSec": 999,
            "narrativePrefetchCondition": null
        }],
        "sellStrategies": [{
            "priority": 0, "condition": "s > 1", "maxExecutions": 0,
            "cumulativeLossLockPct": "x", "bypassDebounce": false
        }]
    }));
    let arr = assemble_backtest_strategy_array(&cfg);
    assert_eq!(arr.len(), 2);
    let keys: Vec<String> = arr[0]
        .keys()
        .into_iter()
        .map(|s| s.to_string())
        .collect();
    assert_eq!(
        keys,
        vec![
            "id", "name", "description", "action", "condition", "priority", "maxExecutions",
            "buyPhase", "preBuyCheckCondition", "repeatBuyCheckCondition", "gmgnCheckCondition",
            "cheatCheckCondition", "signalGate", "narrativeCallCondition",
            "narrativeTriggerCondition", "bypassDebounce", "lockTokenAfterSell",
            "cumulativeLossLockPct", "sellDebounce", "sellPercentage", "cards", "cooldownSec",
            "sellKind", "passGate", "groups", "cycle", "enabled"
        ]
    );
    assert_eq!(arr[0].prop("id").as_str(), Some("buy_0_5"));
    assert_eq!(arr[0].prop("name").as_str(), Some("Custom Buy"));
    assert_eq!(arr[0].prop("bypassDebounce"), JsVal::Bool(true));
    assert_eq!(arr[0].prop("lockTokenAfterSell"), JsVal::Bool(true));
    assert_eq!(arr[0].prop("sellPercentage"), JsVal::Number(0.5));
    assert_eq!(arr[0].prop("stalledScanAfterSec"), JsVal::Undefined);
    assert_eq!(arr[0].prop("pointType"), JsVal::Undefined);
    assert_eq!(arr[0].prop("narrativePrefetchCondition"), JsVal::Undefined);
    assert_eq!(arr[1].prop("id").as_str(), Some("sell_0_0"));
    assert_eq!(arr[1].prop("name").as_str(), Some("卖出策略 P0"));
    assert_eq!(arr[1].prop("cumulativeLossLockPct"), JsVal::Null);
    assert_eq!(arr[1].prop("maxExecutions"), JsVal::Null);
    assert_eq!(arr[1].prop("buyPhase"), JsVal::Null);
    assert_eq!(arr[1].prop("action").as_str(), Some("sell"));
}

#[test]
fn strategy_bundle_u1_sg_exclusion_toggle_and_u2_failfast() {
    let cfg = json!({"strategyId": "p-u1", "platform": "fourmeme"});
    let repo = FakePackRepo { row: Some(pack_u1(true)), calls: RefCell::new(Vec::new()) };
    // signalGateReal=false => all signalGate legs excluded, no gate services
    let b_false = build_backtest_strategy_bundle(
        &jsv(cfg.clone()),
        "e",
        "t",
        &repo,
        None,
        &[],
        false,
        true,
        None,
    )
    .unwrap();
    assert_eq!(b_false.mode, UnifiedV2Mode::Unified);
    assert_eq!(b_false.sg_excluded_ids, Some(vec!["buy_0_1".to_string()]));
    // signalGateReal=true => no static exclusion (unified v2 only)
    let b_true = build_backtest_strategy_bundle(
        &jsv(cfg.clone()),
        "e",
        "t",
        &repo,
        None,
        &[],
        true,
        true,
        None,
    )
    .unwrap();
    assert_eq!(b_true.sg_excluded_ids, None);

    // U2: signalGate leg with empty modules => E2b fail-fast (Gate0 code preserved)
    let repo_u2 = FakePackRepo {
        row: Some(json!({
            "id":"p-u1","name":"u2","version":1,
            "definition":{
                "modules":{},
                "buyLegs":[{"id":"b","priority":1,"condition":"tokenAgeSec >= 5","signalGate":{"maxTriggers":1}}],
                "sellLegs":[{"id":"s","priority":1,"condition":"profitPercent > 1","bypassDebounce":true}]
            }
        })),
        calls: RefCell::new(Vec::new()),
    };
    let err = build_backtest_strategy_bundle(
        &jsv(cfg.clone()),
        "e",
        "t",
        &repo_u2,
        None,
        &[],
        false,
        true,
        None,
    )
    ;
    let err = err_of(err);
    assert_eq!(err.code(), "BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY");
    assert!(err.message().contains("策略包 modules.cheatCheck 缺席"));
    assert!(err.message().contains("策略包含 signalGate 买腿但 modules 未启用 unified v2 门层"));

    // config Gate0 failure happens BEFORE pack read (zero repo calls)
    let repo_cfg = FakePackRepo { row: Some(pack_u3()), calls: RefCell::new(Vec::new()) };
    let bad_cfg = json!({"strategyId": "p1", "preBuyCheck": {"x": 1}});
    let err = build_backtest_strategy_bundle(
        &jsv(bad_cfg),
        "e",
        "t",
        &repo_cfg,
        None,
        &[],
        false,
        true,
        None,
    )
    ;
    let err = err_of(err);
    assert_eq!(err.code(), "BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY");
    assert!(err.message().contains("实验配置 config.preBuyCheck 在场"));
    assert!(repo_cfg.calls.borrow().is_empty());

    // unknown factor fail-fast
    let repo_unk = FakePackRepo {
        row: Some(json!({
            "id":"p","name":"unk","version":1,
            "definition":{"modules":{},
                "buyLegs":[{"id":"b","priority":1,"condition":"bogusFactor >= 1"}],
                "sellLegs":[{"id":"s","priority":1,"condition":"profitPercent > 1","bypassDebounce":true}]}
        })),
        calls: RefCell::new(Vec::new()),
    };
    let err = build_backtest_strategy_bundle(
        &jsv(cfg.clone()),
        "e",
        "t",
        &repo_unk,
        None,
        &[],
        false,
        true,
        None,
    )
    ;
    let err = err_of(err);
    assert_eq!(err.code(), "BACKTEST_STRATEGY_PACK_INVALID");
    assert!(err.message().contains("bogusFactor"), "{}", err.message());
}

// ───────────────────────────── pipeline fakes ─────────────────────────────

struct FakeTickClient {
    rows: Vec<TickRow>,
    log: Rc<RefCell<Vec<String>>>,
    fail: bool,
}
impl TickQueryClient for FakeTickClient {
    fn head_id(&mut self, _: Option<&str>) -> Result<Option<f64>, TickCacheError> {
        self.log.borrow_mut().push("ticks.head".into());
        Ok(Some(10.0))
    }
    fn probe_chunk(&mut self, _: Option<&str>, _: &str, _: &ProbeQuery) -> Result<Vec<f64>, TickCacheError> {
        Ok(vec![])
    }
    fn anchor_exists(&mut self, _: Option<&str>, _: f64) -> Result<bool, TickCacheError> {
        Ok(true)
    }
    fn count_fetch_chunk(
        &mut self,
        _: Option<&str>,
        _: &CountFetchQuery,
    ) -> Result<CountFetchPage, TickCacheError> {
        self.log.borrow_mut().push("ticks.count".into());
        if self.fail {
            return Err(TickCacheError("tick fail".into()));
        }
        Ok(CountFetchPage {
            count: Some(self.rows.len() as f64),
            data: self.rows.clone(),
        })
    }
    fn keyset_page(&mut self, _: Option<&str>, _: &KeysetQuery) -> Result<Vec<TickRow>, TickCacheError> {
        Ok(vec![])
    }
}

struct FakeGradSource {
    log: Rc<RefCell<Vec<String>>>,
    rows: Vec<GradRow>,
    fail: bool,
}
impl GraduationSource for FakeGradSource {
    fn fetch_batch(
        &mut self,
        _: Option<&str>,
        _: &[String],
    ) -> Result<Vec<GradRow>, TickCacheError> {
        self.log.borrow_mut().push("grad.fetch".into());
        if self.fail {
            return Err(TickCacheError("grad fail".into()));
        }
        Ok(self.rows.clone())
    }
}

struct FakeTpaProfiles;
impl TpaProfileSource for FakeTpaProfiles {
    fn load_token_profiles(&mut self, tokens: &[String]) -> Result<Vec<Value>, String> {
        Ok(tokens.iter().map(|t| json!({"token_address": t})).collect())
    }
}

struct FakeTpaPort {
    log: Rc<RefCell<Vec<String>>>,
    saw_block_time: Rc<RefCell<usize>>,
    saw_patched_block_time: Rc<RefCell<Option<usize>>>,
}
impl TpaGatePort for FakeTpaPort {
    fn preload_token_profiles(
        &mut self,
        tokens: &[String],
        source: &mut dyn TpaProfileSource,
    ) -> Result<TpaPreloadOutcome, String> {
        self.log.borrow_mut().push("tpa.preload".into());
        let rows = source.load_token_profiles(tokens)?;
        Ok(TpaPreloadOutcome {
            token_count: tokens.len(),
            cache_count: rows.len(),
        })
    }
    fn set_wallet_ticks_index(
        &mut self,
        ticks: &[ReplayTick],
        patched_block_time: usize,
    ) -> Result<TpaWalletIndexOutcome, String> {
        self.log.borrow_mut().push("tpa.index".into());
        *self.saw_block_time.borrow_mut() =
            ticks.iter().filter(|t| t.block_time.is_some()).count();
        *self.saw_patched_block_time.borrow_mut() = Some(patched_block_time);
        Ok(TpaWalletIndexOutcome {
            tick_count: ticks.len(),
            log: format!(
                "TPA 门钱包索引注入: {} 笔（补 block_time {} 笔）",
                ticks.len(),
                patched_block_time
            ),
        })
    }
    fn destroy(&mut self) {}
}

fn tick_row(id: i64, token: &str, block: i64, bt: &str, price: f64) -> TickRow {
    TickRow::from_raw(&format!(
        r#"{{"id":{},"token_address":"{}","trade_type":"buy","trader_address":"0xt","sender_address":"0xs","price_bnb":{},"price_usd":null,"bnb_amount":0.1,"token_amount":10,"block_number":{},"log_index":0,"block_time":"{}","tx_hash":"0x{}","price_outlier":false,"platform":"fourmeme","quote_token":null}}"#,
        id, token, price, block, bt, id
    )).unwrap()
}

fn base_bt_cfg(extra_backtest: Value) -> richer_backtest::config::BacktestConfig {
    let mut bt = json!({
        "startTime": "2026-12-05T00:00:00Z",
        "endTime": "2026-12-07T00:00:00Z",
        "cacheEnabled": false,
        "blockClock": true
    });
    if let (Some(a), Some(b)) = (bt.as_object_mut(), extra_backtest.as_object()) {
        for (k, v) in b {
            a.insert(k.clone(), v.clone());
        }
    }
    let cfg = json!({
        "strategyId": "p",
        "platform": "fourmeme",
        "tradeAmount": 0.1,
        "backtest": bt
    });
    parse_backtest_config(&js_json::parse_json(&cfg.to_string()).unwrap(), None, false).unwrap()
}

fn tmp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "richer-m2t3-{}-{}-{}",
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

#[test]
fn load_pipeline_order_block_clock_index_tpa_and_failure_winner() {
    let dir = tmp_dir("pipe");
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    let clock = FixedClock(1_798_101_460_316);
    let addresses = vec!["0xAAA".to_string(), "0xBBB".to_string()];
    let log = Rc::new(RefCell::new(Vec::new()));
    let rows = vec![
        // out of chain order in DB response; loader sorts chain order
        tick_row(3, "0xBBB", 11, "2026-12-05T00:00:01.000Z", 3.0),
        tick_row(1, "0xAAA", 10, "2026-12-05T00:00:01.000Z", 1.0),
        tick_row(2, "0xAAA", 11, "2026-12-05T00:00:01.000Z", 2.0),
    ];
    let mut tick_client = FakeTickClient {
        rows,
        log: log.clone(),
        fail: false,
    };
    let mut grad = FakeGradSource {
        log: log.clone(),
        rows: vec![GradRow {
            token_address: JsonValue::String("0xAAA".into()),
            payload: js_json::parse_json(
                &json!({"blockTimeMs": 1_796_428_800_000.0, "fundsBnb": 15.0}).to_string(),
            ).unwrap(),
            block_time: JsonValue::String("2026-12-05T00:00:00.000Z".into()),
        }],
        fail: false,
    };
    let mut profiles = FakeTpaProfiles;
    let saw_bt = Rc::new(RefCell::new(0usize));
    let saw_patched = Rc::new(RefCell::new(None));
    let mut tpa_port = FakeTpaPort {
        log: log.clone(),
        saw_block_time: saw_bt.clone(),
        saw_patched_block_time: saw_patched.clone(),
    };
    let cfg = base_bt_cfg(json!({}));
    // settle order: graduation first, then tpa, then ticks
    let script = SettleScript {
        events: vec![
            SettleEvent { group_id: "loadPipeline:groupA".into(), task_id: "loadGraduationEvents".into(), outcome: "ok".into(), error: None, order: 0 },
            SettleEvent { group_id: "loadPipeline:groupA".into(), task_id: "preloadTpaTokenProfiles".into(), outcome: "ok".into(), error: None, order: 1 },
            SettleEvent { group_id: "loadPipeline:groupA".into(), task_id: "loadWssTicks".into(), outcome: "ok".into(), error: None, order: 2 },
        ],
    };
    let mut grad_trace = GraduationTrace::default();
    let mut tpa_trace = TpaLoadTrace::default();
    let mut input = LoadPipelineInput {
        config: &cfg,
        addresses: &addresses,
        token_meta_len: 2,
        cache_dir: &dir,
        experiment_id: Some("exp"),
        logger: &logger,
        sleeper: &sleeper,
        clock: &clock,
        tick_client: &mut tick_client,
        graduation_source: &mut grad,
        tpa_load_active: true,
        tpa_profiles: Some(&mut profiles),
        tpa_port: Some(&mut tpa_port),
        settle_script: Some(&script),
        graduation_trace: &mut grad_trace,
        tpa_trace: &mut tpa_trace,
    };
    let out = run_load_pipeline(&mut input).unwrap();
    assert_eq!(
        log.borrow().as_slice(),
        &["grad.fetch", "tpa.preload", "ticks.head", "ticks.count", "tpa.index"]
    );
    assert_eq!(out.ticks.len(), 3);
    // chain order: (10,AAA id1), (11,AAA id2), (11,BBB id3)
    assert_eq!(out.ticks[0].tx_hash, "0x1");
    assert_eq!(out.ticks[1].tx_hash, "0x2");
    assert_eq!(out.ticks[2].tx_hash, "0x3");
    // block clock annotated vt on all ticks; same second: block10=sec, block11=sec+450
    assert_eq!(out.ticks[0].vt, Some(1_796_428_801_000.0));
    assert_eq!(out.ticks[1].vt, Some(1_796_428_801_450.0));
    let bc = out.block_clock.unwrap();
    assert_eq!(bc.annotated, 3);
    assert_eq!(bc.blocks, 2);
    assert!(bc.override_given == false);
    // token tick index: first occurrence order AAA then BBB, lowercased key
    let idx_keys: Vec<String> = out.token_tick_index.iter().map(|(k, _)| k.clone()).collect();
    assert_eq!(idx_keys, vec!["0xaaa".to_string(), "0xbbb".to_string()]);
    assert_eq!(out.token_tick_index[0].1.len(), 2);
    assert!(out.token_tick_index[0].1[0].get("vt").is_some());
    // TPA: preload got addresses, wallet index after ensureTicksBlockTime
    assert_eq!(tpa_trace.preload_calls, vec![addresses.clone()]);
    assert_eq!(tpa_trace.preload_tokens, Some(2));
    assert_eq!(out.ensure_block_time_patched, 3);
    assert_eq!(*saw_bt.borrow(), 3);
    // N3: the port receives the patched count from ensure_ticks_block_time
    // (not a row count of already-present block_time).
    assert_eq!(*saw_patched.borrow(), Some(3));
    assert_eq!(tpa_trace.block_time_patched, Some(3));
    assert_eq!(out.processed_data_points, 3);
    assert_eq!(out.graduation_events.len(), 1);
    // logs
    let msgs: Vec<String> = logger.messages().into_iter().map(|(_, m)| m).collect();
    assert!(msgs.iter().any(|m| m == "📊 回放数据就绪: 3 笔 tick，2 个代币元数据"));
    assert!(msgs.iter().any(|m| m.starts_with("⏱ 亚秒块时钟标注完成: 3 tick / 2 块")));
    assert!(msgs.iter().any(|m| m == "TPA 门钱包索引注入: 3 笔（补 block_time 3 笔）"));

    // failure winner: script puts graduation first (errors), but JS Promise.all starts
    // ticks too (head + count attempts run before winner returned)
    let log2 = Rc::new(RefCell::new(Vec::new()));
    let mut tick_client2 = FakeTickClient { rows: vec![], log: log2.clone(), fail: true };
    let mut grad2 = FakeGradSource { log: log2.clone(), rows: vec![], fail: true };
    let mut grad_trace2 = GraduationTrace::default();
    let mut tpa_trace2 = TpaLoadTrace::default();
    let mut input2 = LoadPipelineInput {
        config: &cfg,
        addresses: &addresses,
        token_meta_len: 0,
        cache_dir: &dir,
        experiment_id: None,
        logger: &logger,
        sleeper: &sleeper,
        clock: &clock,
        tick_client: &mut tick_client2,
        graduation_source: &mut grad2,
        tpa_load_active: false,
        tpa_profiles: None,
        tpa_port: None,
        settle_script: Some(&SettleScript {
            events: vec![
                SettleEvent { group_id: "loadPipeline:groupA".into(), task_id: "loadGraduationEvents".into(), outcome: "err".into(), error: None, order: 0 },
                SettleEvent { group_id: "loadPipeline:groupA".into(), task_id: "loadWssTicks".into(), outcome: "err".into(), error: None, order: 1 },
            ],
        }),
        graduation_trace: &mut grad_trace2,
        tpa_trace: &mut tpa_trace2,
    };
    let err = run_load_pipeline(&mut input2).unwrap_err();
    assert!(err.0.starts_with("读取 wss_events graduation 失败（连续 3 次）: grad fail"));
    assert_eq!(
        log2.borrow().as_slice(),
        &[
            "grad.fetch", "grad.fetch", "grad.fetch",
            "ticks.head", "ticks.count", "ticks.count", "ticks.count"
        ]
    );

    // BlockClock cadence error: interval 450 with many same-second blocks (>1% clampDown)
    let log3 = Rc::new(RefCell::new(Vec::new()));
    let mut rows3 = Vec::new();
    for i in 1..=20 {
        rows3.push(tick_row(i as i64, "0xAAA", i, "2026-12-05T00:00:01.000Z", 1.0));
    }
    let mut tick_client3 = FakeTickClient { rows: rows3, log: log3.clone(), fail: false };
    // blockClock true, rows all same second with increasing block numbers -> clamp_down
    let cfg_bc = base_bt_cfg(json!({"blockIntervalMs": "100"}));
    let logger_bc = RecordingLogger::new();
    let mut grad3 = FakeGradSource { log: log3.clone(), rows: vec![], fail: false };
    let mut gt3 = GraduationTrace::default();
    let mut tt3 = TpaLoadTrace::default();
    let addresses_one = vec!["0xAAA".to_string()];
    let mut input3 = LoadPipelineInput {
        config: &cfg_bc,
        addresses: &addresses_one,
        token_meta_len: 1,
        cache_dir: &dir,
        experiment_id: Some("exp"),
        logger: &logger_bc,
        sleeper: &sleeper,
        clock: &clock,
        tick_client: &mut tick_client3,
        graduation_source: &mut grad3,
        tpa_load_active: false,
        tpa_profiles: None,
        tpa_port: None,
        settle_script: None,
        graduation_trace: &mut gt3,
        tpa_trace: &mut tt3,
    };
    let out3 = run_load_pipeline(&mut input3).unwrap();
    let bc3 = out3.block_clock.unwrap();
    assert_eq!(bc3.block_interval_ms, 100.0);
    assert!(bc3.override_given);
    assert!(bc3.cadence_ok == false);
    let msgs3: Vec<String> = logger_bc.messages().into_iter().map(|(_, m)| m).collect();
    assert!(msgs3.iter().any(|m| m.contains("块间隔 100ms=实验级覆盖")));
    assert!(msgs3.iter().any(|m| m.contains("⏱ 亚秒块时钟节拍校验失败")));
    let log_levels = logger_bc.messages();
    assert!(log_levels
        .iter()
        .any(|(lvl, m)| *lvl == LogLevel::Error && m.contains("节拍校验失败")));
    let _ = std::fs::remove_dir_all(&dir);
}

struct FakePreFilter {
    ranges: Vec<usize>,
}
impl FaPreFilterPort for FakePreFilter {
    fn set_pre_filter(&mut self, ranges: Option<Vec<richer_fa::prefilter::AgeRange>>) {
        self.ranges.push(ranges.map(|r| r.len()).unwrap_or(0));
    }
}

#[test]
fn fa_prefilter_application_logs_exact_messages() {
    let logger = RecordingLogger::new();
    let repo = FakePackRepo { row: Some(pack_u3()), calls: RefCell::new(Vec::new()) };
    let cfg = json!({"strategyId": "p1", "platform": "fourmeme"});
    let bundle = build_backtest_strategy_bundle(
        &jsv(cfg.clone()),
        "e",
        "t",
        &repo,
        None,
        &[],
        false,
        true,
        None,
    )
    .unwrap();
    let mut fa = FakePreFilter { ranges: Vec::new() };
    let n = apply_fa_prefilter(&mut fa, &bundle, &logger, Some("e"));
    assert_eq!(n, 1);
    assert_eq!(fa.ranges, vec![1]);
    let last = logger.messages().last().unwrap().1.clone();
    assert!(
        last.starts_with("FA preFilter 已启用（默认开，backtest.faPreFilter=false 可关）：1 个买腿区间并集 age∈[0.25,2)"),
        "{}",
        last
    );

    // no extractable range
    let repo_empty = FakePackRepo {
        row: Some(json!({
            "id":"p","name":"x","version":1,
            "definition":{"modules":{},
                "buyLegs":[{"id":"b","priority":1,"condition":"currentVsLaunchPct >= 20"}],
                "sellLegs":[{"id":"s","priority":1,"condition":"profitPercent > 1","bypassDebounce":true}]}
        })),
        calls: RefCell::new(Vec::new()),
    };
    let b2 = build_backtest_strategy_bundle(
        &jsv(json!({"strategyId":"p","platform":"fourmeme"})),
        "e",
        "t",
        &repo_empty,
        None,
        &[],
        false,
        true,
        None,
    )
    .unwrap();
    let mut fa2 = FakePreFilter { ranges: Vec::new() };
    let n2 = apply_fa_prefilter(&mut fa2, &b2, &logger, Some("e"));
    assert_eq!(n2, 0);
    assert!(logger
        .messages()
        .last()
        .unwrap()
        .1
        .contains("FA preFilter 开启但无可提取 age 区间的买腿"));
}
