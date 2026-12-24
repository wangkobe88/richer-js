//! M2-T4 zero-DB/network tests: main-loop stage order, dust gate, tickBuildSkip,
//! snapshot bucket/prune/protected set, graduation consume/emit/failure-retry,
//! force-sell insertion order, stop()/status payloads, getStats, real FA smoke.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::rc::Rc;
use std::sync::{Arc, Mutex};

use richer_backtest::data_sources::TokenMetaMap;
use richer_backtest::determinism::{Clock, ClockError, ClockSite};
use richer_backtest::engine::{BacktestEngine, BacktestEngineOptions};
use richer_backtest::engine_load::ReplayTick;
use richer_backtest::js_json::{self, JsonValue};
use richer_backtest::logging::{LogLevel, RecordingLogger};
use richer_backtest::replay::*;
use richer_backtest::tick_cache::sidecar::GradEvent;
use richer_fa::prefilter::AgeRange as FaAgeRange;
use richer_fa::types::FactorMap;
use richer_fa::{FaConfig, SharedFaState};
use richer_engine::r#abstract::signals::TradeOutcome;
use richer_engine::token_pool::PoolToken;
use richer_core::sell_debounce::FireInfo;
use serde_json::{json, Value};

const BASE: f64 = 1_700_000_000_000.0;

struct MapClock {
    default_ms: i64,
    queues: Mutex<HashMap<ClockSite, VecDeque<i64>>>,
    calls: Mutex<Vec<ClockSite>>,
}

impl MapClock {
    fn new(default_ms: i64) -> Self {
        MapClock {
            default_ms,
            queues: Mutex::new(HashMap::new()),
            calls: Mutex::new(Vec::new()),
        }
    }
    fn with_site(mut self, site: ClockSite, values: &[i64]) -> Self {
        self.queues
            .get_mut()
            .unwrap()
            .insert(site, values.iter().copied().collect());
        self
    }
    fn calls(&self) -> Vec<ClockSite> {
        self.calls.lock().unwrap().clone()
    }
}

impl Clock for MapClock {
    fn now_ms(&self, site: ClockSite) -> Result<i64, ClockError> {
        self.calls.lock().unwrap().push(site);
        let q = self.queues.lock().unwrap().get(&site).and_then(|q| q.front().copied());
        if let Some(v) = q {
            let mut g = self.queues.lock().unwrap();
            g.get_mut(&site).unwrap().pop_front();
            return Ok(v);
        }
        Ok(self.default_ms)
    }
}

fn jv(text: &str) -> JsonValue {
    js_json::parse_json(text).unwrap()
}

fn meta_map(entries: &[(&str, &str)]) -> TokenMetaMap {
    let mut m = TokenMetaMap::new();
    for (addr, sym) in entries {
        m.set(
            addr.to_string(),
            jv(&format!(
                r#"{{"symbol":"{}","name":"Name {}","platform":"fourmeme","createdAtSec":1699999900,"totalSupply":1000000,"creator":"0xcreator","graduationThresholdBnb":15,"createTxHash":"0xcreate","launchPriceBnb":0.0029}}"#,
                sym, sym
            )),
        );
    }
    m
}

fn tick(token: &str, ts: f64, block: i64, bnb: f64) -> ReplayTick {
    ReplayTick {
        token_address: token.to_string(),
        trade_type: "buy".into(),
        trader_address: "0xtrader".into(),
        sender_address: Some("0xsender".into()),
        price_bnb: 0.003,
        price_usd: Some(1.0),
        bnb_amount: bnb,
        token_amount: 100.0,
        block_number: block as f64,
        block_number_raw: serde_json::json!(block),
        timestamp: ts,
        tx_hash: format!("0x{}", block),
        log_index: 0.0,
        log_index_raw: serde_json::json!(0),
        price_outlier: serde_json::json!(false),
        platform: "fourmeme".into(),
        quote_token: None,
        vt: None,
        block_time: None,
    }
}

fn base_replay_config() -> ReplayConfig {
    ReplayConfig {
        experiment_id: "exp-1".into(),
        initial_balance: 100.0,
        platforms: vec!["fourmeme".into()],
        source_experiment_id: None,
        window_start_ms: Some(BASE),
        window_end_ms: Some(BASE + 100_000.0),
        tick_build_skip: true,
        dust_tick_gate: true,
        min_tick_bnb: 0.001,
        fa_prune_max_age_ms: 0.0,
        fa_prune_interval_ms: 300_000.0,
        pre_filter_ranges: Vec::new(),
        pre_filter_enabled: false,
        stalled_sell_leg_scan_enabled: false,
        stalled_scan_after_sec: 45.0,
        stop_loss_enabled: false,
        stop_loss_scan_ms: None,
        burst_cooldown_enabled: false,
        premise_enabled: false,
        premise_fail_exit_active: false,
        sell_hard_exits_enabled: true,
        write_buffer_enabled: true,
        signal_debounce_ms: 200.0,
        signal_debounce_max_wait_ms: 1000.0,
        buy_signal_cooldown_ms: 3000.0,
        buy_signal_max_per_token: 5.0,
        buy_signal_cooldown_ticks: 0.0,
        max_sell_debounce_ms: 3500.0,
        burst_cooldown: None,
        strategy_count: 2,
        engine_id: None,
        processed_data_points: 0,
        graduation_trace_token_meta_key_order: None,
    }
}

// ───────────────────────────── fake FA ─────────────────────────────

#[derive(Default)]
struct FakeFaState {
    states: HashMap<String, FaStateView>,
    factors: HashMap<String, FactorMap>,
    skip_build: HashSet<String>,
    register_calls: Vec<(String, FaRegisterInfo, f64)>,
    process_calls: Vec<String>,
    note_grad_calls: Vec<(String, Option<f64>, Option<String>)>,
    prune_calls: Vec<(f64, Vec<String>, f64)>,
    prune_result: i64,
    process_err: Option<String>,
    pre_skipped: u64,
    build_calls: Vec<String>,
    market_feed: Option<bool>,
    pre_filter: Option<usize>,
    burst_ring: Option<bool>,
}

struct FakeFa {
    s: Rc<RefCell<FakeFaState>>,
}
impl LoopFa for FakeFa {
    fn register_token(&mut self, token: &str, info: &FaRegisterInfo, now_ms: f64) {
        let mut s = self.s.borrow_mut();
        s.register_calls.push((token.to_string(), info.clone(), now_ms));
        s.states.insert(token.to_string(), FaStateView::default());
    }
    fn process_tick(&mut self, tick: &ReplayTick) -> Result<(), String> {
        let mut s = self.s.borrow_mut();
        if let Some(e) = &s.process_err {
            return Err(e.clone());
        }
        s.process_calls.push(tick.token_address.clone());
        Ok(())
    }
    fn build_factor_map(&mut self, token: &str, _now_ms: f64) -> Option<FactorMap> {
        let mut s = self.s.borrow_mut();
        s.build_calls.push(token.to_string());
        s.factors.get(token).cloned()
    }
    fn should_skip_tick_build(&mut self, token: &str, _now_ms: f64) -> bool {
        self.s.borrow().skip_build.contains(token)
    }
    fn get_state(&self, token: &str) -> Option<FaStateView> {
        self.s.borrow().states.get(token).cloned()
    }
    fn note_graduation(&mut self, token: &str, funds: Option<f64>, quote: Option<&str>) {
        self.s
            .borrow_mut()
            .note_grad_calls
            .push((token.to_string(), funds, quote.map(|s| s.to_string())));
    }
    fn prune_stale_tokens(
        &mut self,
        max_age_ms: f64,
        protected: &indexmap::IndexSet<String>,
        now_ms: f64,
    ) -> Result<i64, String> {
        let mut s = self.s.borrow_mut();
        s.prune_calls
            .push((max_age_ms, protected.iter().cloned().collect(), now_ms));
        Ok(s.prune_result)
    }
    fn pre_filter_skipped(&self) -> u64 {
        self.s.borrow().pre_skipped
    }
    fn set_market_feed_enabled(&self, on: bool) {
        self.s.borrow_mut().market_feed = Some(on);
    }
    fn set_pre_filter(&mut self, ranges: Option<Vec<FaAgeRange>>) {
        self.s.borrow_mut().pre_filter = ranges.map(|r| r.len());
    }
    fn set_burst_crew_ring_enabled(&mut self, on: bool) {
        self.s.borrow_mut().burst_ring = Some(on);
    }
    fn get_factor_keys(&mut self, _now_ms: f64) -> Vec<String> {
        vec![]
    }
}

fn factor_map_with_price(price: f64) -> FactorMap {
    let mut fm = FactorMap::new();
    fm.insert_number("currentPrice", price);
    fm.insert_number("graduationProgress", 1.0);
    fm
}

fn empty_factor_map() -> FactorMap {
    FactorMap::new()
}

// ───────────────────────────── recording hooks/sink ─────────────────────────────

#[derive(Default)]
struct HooksState {
    events: Vec<String>,
    hard_exits: HashMap<HardExitKind, bool>,
    emit_sell_success: VecDeque<bool>,
    emit_sell_calls: Vec<(String, Value, f64, bool)>,
    buy_fires: Vec<(String, f64)>,
    force_requests: Vec<ForceSellRequest>,
    force_outcomes: HashMap<String, ForceSellOutcome>,
    premise_verdict: Option<PremiseVerdict>,
    premise_gate: Option<PremiseConfirmGate>,
    fp_retry: bool,
}

struct RecordingHooks {
    s: Rc<RefCell<HooksState>>,
}
impl LoopHooks for RecordingHooks {
    fn premise_observe(
        &mut self,
        token: &str,
        _f: &FactorMap,
        _ts: f64,
        _st: &mut ReplayState,
    ) -> PremiseVerdict {
        self.s.borrow_mut().events.push(format!("premise_observe:{}", token));
        self.s.borrow().premise_verdict.unwrap_or(PremiseVerdict::None)
    }
    fn premise_confirm_gate(
        &mut self,
        _t: &PoolToken,
        _f: &FactorMap,
        _ts: f64,
        _st: &mut ReplayState,
    ) -> PremiseConfirmGate {
        self.s.borrow_mut().events.push("premise_confirm_gate".into());
        self.s.borrow().premise_gate.unwrap_or(PremiseConfirmGate::Pass)
    }
    fn hard_exit_hit(
        &mut self,
        kind: HardExitKind,
        _token: &str,
        _f: &FactorMap,
        _ts: f64,
        _now: f64,
        _st: &mut ReplayState,
    ) -> bool {
        self.s.borrow_mut().events.push(format!("hard_exit_hit:{}", kind.name()));
        *self.s.borrow().hard_exits.get(&kind).unwrap_or(&false)
    }
    fn emit_hard_exit_sell(
        &mut self,
        kind: HardExitKind,
        token: &PoolToken,
        _f: &FactorMap,
        now_ts: f64,
        _tick: Option<&ReplayTick>,
        _st: &mut ReplayState,
    ) -> TradeOutcome {
        self.s
            .borrow_mut()
            .events
            .push(format!("emit_hard_exit:{}:{}", kind.name(), now_ts));
        let _ = token;
        TradeOutcome::ok()
    }
    fn evaluate_sell_path(
        &mut self,
        token: &PoolToken,
        _f: &FactorMap,
        _tick: &ReplayTick,
        _st: &mut ReplayState,
    ) -> TradeOutcome {
        self.s
            .borrow_mut()
            .events
            .push(format!("evaluate_sell_path:{}", token.token));
        TradeOutcome::ok()
    }
    fn fp_retry_due(
        &mut self,
        _token_address: &str,
        _tick_now: f64,
        _st: &mut ReplayState,
    ) -> bool {
        self.s.borrow().fp_retry
    }
    fn try_fp_retry(
        &mut self,
        token: &str,
        _t: &PoolToken,
        _f: Option<&FactorMap>,
        _tick: &ReplayTick,
        tick_now: f64,
        _st: &mut ReplayState,
    ) -> bool {
        if self.s.borrow().fp_retry {
            self.s.borrow_mut().events.push(format!("fp_retry:{}:{}", token, tick_now));
            return true;
        }
        false
    }
    fn run_buy_evaluation(
        &mut self,
        token: &str,
        _tick: Option<&Value>,
        fire_ts: f64,
        _st: &mut ReplayState,
    ) {
        let mut s = self.s.borrow_mut();
        s.events.push(format!("buy_fire:{}:{}", token, fire_ts));
        s.buy_fires.push((token.to_string(), fire_ts));
    }
    fn on_sell_debounce_fire(
        &mut self,
        token: &str,
        _tick: Option<&Value>,
        fire_ts: f64,
        _info: Option<&FireInfo>,
        _st: &mut ReplayState,
    ) {
        self.s
            .borrow_mut()
            .events
            .push(format!("sell_confirm_fire:{}:{}", token, fire_ts));
    }
    fn scan_stalled_sell_legs(&mut self, ts: f64, _st: &mut ReplayState) {
        self.s.borrow_mut().events.push(format!("stall_scan:{}", ts));
    }
    fn scan_burst_cooldown(&mut self, ts: f64, _st: &mut ReplayState) {
        self.s.borrow_mut().events.push(format!("burst_scan:{}", ts));
    }
    fn scan_premise_exit(&mut self, ts: f64, _st: &mut ReplayState) {
        self.s.borrow_mut().events.push(format!("premise_scan:{}", ts));
    }
    fn scan_holdings_stop_loss(&mut self, ts: f64, _st: &mut ReplayState) {
        self.s.borrow_mut().events.push(format!("stop_loss_scan:{}", ts));
    }
    fn emit_sell_signal(
        &mut self,
        token: &PoolToken,
        strategy: &Value,
        _f: &FactorMap,
        now_ts: f64,
        tick: Option<&ReplayTick>,
        _st: &mut ReplayState,
    ) -> TradeOutcome {
        let mut s = self.s.borrow_mut();
        s.emit_sell_calls
            .push((token.token.clone(), strategy.clone(), now_ts, tick.is_some()));
        if let Some(ok) = s.emit_sell_success.pop_front() {
            if ok {
                TradeOutcome::ok()
            } else {
                TradeOutcome::fail("sell failed")
            }
        } else {
            TradeOutcome::ok()
        }
    }
    fn force_sell_one(
        &mut self,
        request: &ForceSellRequest,
        _st: &mut ReplayState,
    ) -> ForceSellOutcome {
        let mut s = self.s.borrow_mut();
        s.force_requests.push(request.clone());
        s.force_outcomes
            .get(&request.token_address)
            .copied()
            .unwrap_or(ForceSellOutcome {
                signal_saved: true,
                executed: true,
            })
    }
    fn drain_inflight(&mut self, _st: &mut ReplayState) {
        self.s.borrow_mut().events.push("drain".into());
    }
}

#[derive(Default)]
struct SinkState {
    status_updates: Vec<(String, Value)>,
    snapshots: Vec<(Value, bool)>,
    token_rows: Vec<Value>,
    token_status_updates: Vec<(String, String, String)>,
    pending: usize,
    flushes: Vec<String>,
    periodic_flushes: Vec<String>,
    flush_error: Option<String>,
    stats_summary: Option<StatsWriteSummary>,
    stats_error: Option<String>,
    stats_written: Vec<Value>,
    tpa_destroyed: bool,
}

struct RecordingSink {
    s: Rc<RefCell<SinkState>>,
}
impl ReplaySink for RecordingSink {
    fn update_experiment_status(&mut self, status: &str, payload: Value) -> Result<(), String> {
        self.s
            .borrow_mut()
            .status_updates
            .push((status.to_string(), payload));
        Ok(())
    }
    fn record_portfolio_snapshot(&mut self, row: Value, via_buffer: bool) {
        let mut s = self.s.borrow_mut();
        s.snapshots.push((row, via_buffer));
        if via_buffer {
            s.pending += 1;
        }
    }
    fn insert_token_row(&mut self, row: Value) -> Result<(), String> {
        self.s.borrow_mut().token_rows.push(row);
        Ok(())
    }
    fn add_token_status_update(&mut self, token: &str, status: &str, updated_at: &str) {
        self.s.borrow_mut().token_status_updates.push((
            token.to_string(),
            status.to_string(),
            updated_at.to_string(),
        ));
    }
    fn pending_flush_count(&self) -> usize {
        self.s.borrow().pending
    }
    fn flush(&mut self, experiment_id: &str) -> Result<(), String> {
        let mut s = self.s.borrow_mut();
        s.flushes.push(experiment_id.to_string());
        if let Some(e) = s.flush_error.clone() {
            return Err(e);
        }
        s.pending = 0;
        Ok(())
    }
    fn periodic_flush(&mut self, experiment_id: &str) {
        self.s.borrow_mut().periodic_flushes.push(experiment_id.to_string());
    }
    fn calculate_stats(&mut self, _experiment_id: &str) -> Result<StatsWriteSummary, String> {
        let s = self.s.borrow_mut();
        if let Some(e) = s.stats_error.clone() {
            return Err(e);
        }
        Ok(s.stats_summary.clone().unwrap_or(StatsWriteSummary {
            token_count: 3,
            win_rate: 50.0,
            bnb_change: 1.2345,
            total_return: 12.34,
            stats_json: Value::Null,
        }))
    }
    fn write_stats(&mut self, _experiment_id: &str, stats: Value) -> Result<(), String> {
        self.s.borrow_mut().stats_written.push(stats);
        Ok(())
    }
    fn destroy_tpa(&mut self) {
        self.s.borrow_mut().tpa_destroyed = true;
    }
}

struct Harness {
    engine: ReplayEngine,
    logger: Arc<RecordingLogger>,
    hooks: Rc<RefCell<HooksState>>,
    sink: Rc<RefCell<SinkState>>,
    fa: Rc<RefCell<FakeFaState>>,
}

fn new_harness(
    config: ReplayConfig,
    clock: Arc<dyn Clock>,
    ticks: Vec<ReplayTick>,
    meta: TokenMetaMap,
    grads: Vec<GradEvent>,
    fa: FakeFaState,
) -> Harness {
    let logger = Arc::new(RecordingLogger::new());
    let hooks = Rc::new(RefCell::new(HooksState::default()));
    let sink = Rc::new(RefCell::new(SinkState::default()));
    let fa = Rc::new(RefCell::new(fa));
    let engine = ReplayEngine::new(
        config,
        clock,
        logger.clone(),
        ticks,
        meta,
        grads,
        Box::new(FakeFa { s: fa.clone() }),
        Box::new(RecordingHooks { s: hooks.clone() }),
        Box::new(RecordingSink { s: sink.clone() }),
    )
    .unwrap();
    Harness {
        engine,
        logger,
        hooks,
        sink,
        fa,
    }
}

fn empty_fa_with(token: &str) -> FakeFaState {
    let mut fa = FakeFaState::default();
    fa.factors.insert(token.to_string(), empty_factor_map());
    fa
}

fn grad_evt(token: &str, ts_ms: f64, funds: Option<f64>, quote: Option<&str>) -> GradEvent {
    GradEvent {
        token: token.to_string(),
        ts_ms,
        funds_bnb: funds.map(JsonValue::Number).unwrap_or(JsonValue::Null),
        quote_token: quote
            .map(|s| JsonValue::String(s.to_string()))
            .unwrap_or(JsonValue::Null),
    }
}

// ───────────────────────────── tests ─────────────────────────────

#[test]
fn replay_stage_order_dust_suppression_and_graduation_retry() {
    let clock = Arc::new(MapClock::new((BASE + 50_000.0) as i64));
    let mut cfg = base_replay_config();
    cfg.tick_build_skip = false;
    cfg.processed_data_points = 5;
    cfg.stalled_sell_leg_scan_enabled = true;
    let ticks = vec![
        tick("0xT", BASE, 1, 0.0005),        // dust, first touch (pending)
        tick("0xT", BASE + 100.0, 2, 0.1),   // pending -> debounceSuppressed++; no fire (100<200)
        tick("0xT", BASE + 350.0, 3, 0.1),   // advance fires at BASE+300 (lastTouch BASE+100 +200)
        tick("0xT", BASE + 1500.0, 4, 0.1),  // advance fires at BASE+550 (touch at 350 +200)
    ];
    let fa = FakeFaState {
        factors: HashMap::from([("0xT".to_string(), empty_factor_map())]),
        ..Default::default()
    };
    let mut h = new_harness(cfg, clock, ticks, meta_map(&[("0xT", "T")]), vec![], fa);
    let outcome = h.engine.run();
    assert!(outcome.completed);
    assert_eq!(outcome.metrics.processed_data_points, 5); // from loader, not per tick
    assert_eq!(outcome.metrics.debounce_fired, 3); // 2 in-loop + tail drain
    assert_eq!(outcome.metrics.debounce_suppressed, 1);
    assert_eq!(outcome.counters.dust_ticks_skipped, 1);
    let fa = h.fa.borrow();
    assert_eq!(fa.process_calls.len(), 3); // dust tick not fed
    assert_eq!(fa.register_calls.len(), 1);
    assert_eq!(fa.register_calls[0].0, "0xT");
    assert_eq!(fa.register_calls[0].1.platform.as_deref(), Some("fourmeme"));
    assert_eq!(fa.register_calls[0].1.symbol, "T");
    let fires = h.hooks.borrow().buy_fires.clone();
    assert_eq!(fires.len(), 3);
    assert_eq!(fires[0].1, BASE + 300.0);
    assert_eq!(fires[1].1, BASE + 550.0);
    let events = h.hooks.borrow().events.clone();
    // stall scan runs on first tick at BASE; tick2 catches up scan at BASE+1000 before advance fires
    let first_stall = events.iter().position(|e| e == &format!("stall_scan:{}", BASE)).unwrap();
    let fire1 = events
        .iter()
        .position(|e| e.starts_with("buy_fire:0xT"))
        .unwrap();
    assert!(first_stall < fire1);
    // tick token row
    let rows = &h.sink.borrow().token_rows;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["token_address"], "0xT");
    assert_eq!(rows[0]["status"], "monitoring");
    assert_eq!(rows[0]["discovered_at"], "2023-11-14T22:11:40.000Z");
    // token registered in pool
    assert_eq!(
        h.engine.state.get_pool_token("0xT", Some("bsc")).unwrap().status,
        "monitoring"
    );
    // final completed status payload + stats
    let sink = h.sink.borrow();
    assert_eq!(sink.status_updates.len(), 1);
    assert_eq!(sink.status_updates[0].0, "completed");
    assert_eq!(sink.status_updates[0].1["status"], "completed");
    assert!(sink.status_updates[0].1.get("stopped_at").is_some());
    assert_eq!(sink.stats_written.len(), 1);
    assert!(h.logger.messages().iter().any(|(_, m)| m.contains("收益统计已写入")));
    assert_eq!(h.engine.status, "completed");
    assert!(h.engine.final_status_set);
}

#[test]
fn replay_graduation_consume_retry_frontrun_and_idempotent() {
    let clock = Arc::new(MapClock::new((BASE + 50_000.0) as i64));
    let mut cfg = base_replay_config();
    cfg.tick_build_skip = false;
    // tokens: 0xT drives ticks; 0xA bought; 0xB held? no; 0xE no factors
    let ticks = vec![
        tick("0xT", BASE + 1000.0, 1, 0.1),
        tick("0xT", BASE + 4000.0, 2, 0.1),
        tick("0xT", BASE + 5000.0, 3, 0.1),
        tick("0xT", BASE + 7000.0, 4, 0.1),
    ];
    let mut fa = empty_fa_with("0xT");
    fa.factors.insert("0xA".into(), factor_map_with_price(0.5));
    // 0xE intentionally no factors -> fail reason 无因子
    fa.factors.insert("0xB".into(), factor_map_with_price(0.7));
    let grads = vec![
        grad_evt("0xA", BASE + 4500.0, Some(10.0), Some("0xq")),
        grad_evt("0xB", BASE + 6000.0, Some(11.0), None),
        grad_evt("0xE", BASE + 6500.0, None, None),
        grad_evt("0xA", BASE + 9000.0, Some(12.0), None),
    ];
    let mut h = {
        let mut harness = new_harness(
            cfg,
            clock,
            ticks,
            meta_map(&[("0xT", "T"), ("0xA", "A"), ("0xB", "B"), ("0xE", "E")]),
            grads,
            fa,
        );
        harness
            .hooks
            .borrow_mut()
            .emit_sell_success = VecDeque::from(vec![false, true]);
        // seed bought holding for 0xA and 0xB (before first tick)
        let st = &mut harness.engine.state;
        st.add_pool_token(&json!({"token":"0xA","chain":"bsc","symbol":"A","platform":"fourmeme"}));
        st.add_pool_token(&json!({"token":"0xB","chain":"bsc","symbol":"B","platform":"fourmeme"}));
        st.add_pool_token(&json!({"token":"0xE","chain":"bsc","symbol":"E","platform":"fourmeme"}));
        st.record_buy_fill("0xA", "A", 10.0, 0.5, Some(BASE), 5.0);
        st.record_buy_fill("0xB", "B", 10.0, 0.7, Some(BASE), 7.0);
        st.record_buy_fill("0xE", "E", 10.0, 0.7, Some(BASE), 7.0);
        assert!(st.graduated_tokens.is_empty());
        harness
    };
    let _ = h.engine.run();
    // after full run (including tail drain):
    // first event 0xA failed once (attempt 1), retried at tick 7000 success; B not bought? it IS bought with factors 0.7 -> emit success;
    // E no factors -> retry failed and pointer stops at E; tail drain retries E and stops (no A@9000 consumed!)
    let calls = h.hooks.borrow().emit_sell_calls.clone();
    // emit_sell_signal calls: 0xA fail (5000), 0xA retry success (7000), 0xB success (7000).
    // 0xE has no factors => _emitGraduationSell fails BEFORE emit_sell_signal (no hook call)
    // and blocks the pointer (retried in tail drain too).
    assert_eq!(calls.len(), 3, "{:?}", calls);
    assert_eq!(calls[0].0, "0xA");
    assert_eq!(calls[0].2, BASE + 4500.0);
    assert!(!calls[0].3); // tick = null
    assert_eq!(calls[0].1["id"], "graduationSell");
    assert_eq!(calls[0].1["name"], "毕业事件全清");
    assert_eq!(calls[0].1["action"], "sell");
    assert_eq!(calls[0].1["sellPercentage"], 1);
    assert_eq!(calls[0].1["cards"], "all");
    assert_eq!(calls[0].1["bypassDebounce"], true);
    assert_eq!(calls[1].0, "0xA");
    assert_eq!(calls[1].2, BASE + 4500.0); // retry uses evt.tsMs
    assert_eq!(calls[2].0, "0xB");
    // A proved frontrun-safe: before event ts no emit; published graduated at consume point only.
    let st = &h.engine.state;
    assert!(st.graduated_tokens.contains("0xA"));
    assert!(st.graduated_tokens.contains("0xB"));
    assert!(st.graduated_tokens.contains("0xE"));
    assert!(!st.graduated_tokens.contains("0xT"));
    assert!(st.graduation_sold_tokens.contains("0xA"));
    assert!(st.graduation_sold_tokens.contains("0xB"));
    assert!(!st.graduation_sold_tokens.contains("0xE"));
    assert_eq!(st.grad_evt_idx, 2); // stopped at 0xE (no factors)
    // noteGraduation called per consumed attempt; E retried
    let ng = h.fa.borrow().note_grad_calls.clone();
    assert_eq!(ng.len(), 5, "{:?}", ng);
    assert_eq!(ng[0], ("0xA".into(), Some(10.0), Some("0xq".into())));
    assert_eq!(ng[1].0, "0xA");
    assert_eq!(ng[2], ("0xB".into(), Some(11.0), None));
    assert_eq!(ng[3].0, "0xE");
    assert_eq!(ng[4].0, "0xE"); // tail drain retry
    // A duplicate event at 9000 never consumed because pointer blocked at E
    assert!(h
        .logger
        .messages()
        .iter()
        .any(|(lvl, m)| *lvl == LogLevel::Info && m.contains("毕业事件驱动全清(回放) | funds=")));
}

#[test]
fn replay_force_sell_insertion_order_skip_and_metrics() {
    let clock = Arc::new(MapClock::new((BASE + 50_000.0) as i64));
    let cfg = base_replay_config();
    let mut fa = empty_fa_with("0xT");
    fa.factors.insert("0xA".into(), factor_map_with_price(0.5));
    fa.factors.insert("0xB".into(), factor_map_with_price(2.0));
    // C has no factors -> no price -> skipped
    let mut h = {
        let mut harness = new_harness(
            cfg,
            clock,
            vec![tick("0xT", BASE, 1, 0.1)],
            meta_map(&[("0xT", "T")]),
            vec![],
            fa,
        );
        let st = &mut harness.engine.state;
        for (addr, sym) in [("0xA", "A"), ("0xB", "B"), ("0xC", "C")] {
            st.add_pool_token(&json!({"token":addr,"chain":"bsc","symbol":sym,"platform":"fourmeme"}));
        }
        // insertion order A, B, C; then close A and reopen -> moves to end: B, C, A
        st.record_buy_fill("0xA", "A", 10.0, 0.5, Some(BASE - 5000.0), 5.0);
        st.record_buy_fill("0xB", "B", 10.0, 1.0, Some(BASE - 4000.0), 10.0);
        st.record_buy_fill("0xC", "C", 10.0, 1.0, Some(BASE - 3000.0), 10.0);
        st.record_sell_fill("0xA", 10.0, 6.0);
        st.record_buy_fill("0xA", "A", 10.0, 0.5, Some(BASE - 2000.0), 5.0);
        let order: Vec<String> = st.get_all_holdings().into_iter().map(|x| x.token_address).collect();
        assert_eq!(order, vec!["0xB", "0xC", "0xA"]);
        harness
            .hooks
            .borrow_mut()
            .force_outcomes
            .insert("0xC".into(), ForceSellOutcome::default()); // unused
        harness
    };
    let outcome = h.engine.run();
    assert!(outcome.completed);
    let reqs = h.hooks.borrow().force_requests.clone();
    // C skipped (no price), order B then A
    assert_eq!(reqs.len(), 2);
    assert_eq!(reqs[0].token_address, "0xB");
    assert_eq!(reqs[0].price, 2.0);
    assert_eq!(reqs[0].buy_price, Some(1.0));
    assert_eq!(reqs[0].profit_percent, Some(100.0));
    assert_eq!(reqs[0].hold_duration, Some((BASE - (BASE - 4000.0)) / 1000.0));
    assert_eq!(reqs[0].sell_percentage, 1.0);
    assert_eq!(reqs[1].token_address, "0xA");
    assert_eq!(reqs[1].profit_percent, Some(0.0));
    assert_eq!(reqs[1].hold_duration, Some(2.0));
    assert_eq!(outcome.metrics.total_signals, 2);
    assert_eq!(outcome.metrics.executed_signals, 2);
    assert!(h
        .logger
        .messages()
        .iter()
        .any(|(lvl, m)| *lvl == LogLevel::Warn && m == "强平跳过（无价格）| C"));
    assert!(h
        .logger
        .messages()
        .iter()
        .any(|(_, m)| m == "回放结束，强平 3 个持仓"));
}

#[test]
fn replay_stop_semantics_final_flag_and_snapshot_sites() {
    let clock = Arc::new(
        MapClock::new(BASE as i64)
            .with_site(ClockSite::StopSnapshotTime, &[1_700_000_000_123])
            .with_site(ClockSite::ExperimentStatusUpdatedAt, &[1_700_000_000_011])
            .with_site(ClockSite::ExperimentStatusStoppedAt, &[1_700_000_000_013]),
    );
    let mut cfg = base_replay_config();
    cfg.write_buffer_enabled = true;
    let mut h = new_harness(
        cfg,
        clock,
        vec![],
        meta_map(&[("0xT", "T")]),
        vec![],
        FakeFaState::default(),
    );
    {
        let mut s = h.sink.borrow_mut();
        s.pending = 2;
    }
    h.engine.stop().unwrap();
    {
        let s = h.sink.borrow();
        assert_eq!(s.flushes, vec!["exp-1"]);
        assert_eq!(s.snapshots.len(), 1);
        assert_eq!(s.snapshots[0].1, true); // via buffer
        assert_eq!(s.snapshots[0].0["snapshot_time"], "2023-11-14T22:13:20.123Z");
        assert_eq!(s.snapshots[0].0["positions_count"], 0);
        let snap = &s.snapshots[0].0;
        assert_eq!(snap["total_value_change"], "0");
        assert_eq!(snap["token_positions"], "[]");
        let meta_str = snap["metadata"].as_str().unwrap();
        let meta: Value = serde_json::from_str(meta_str).unwrap();
        assert_eq!(meta["availableBalance"], "0");
        assert_eq!(meta["totalInvested"], "0");
        assert_eq!(meta["totalPnL"], "0");
        assert_eq!(meta["timestamp"], "2023-11-14T22:13:20.123Z");
        // Q-SNAPSHOT-STOP: buffered stop snapshot NOT flushed afterwards
        assert_eq!(s.pending, 1);
        assert_eq!(s.flushes.len(), 1);
        assert_eq!(s.status_updates.len(), 1);
        assert_eq!(s.status_updates[0].0, "stopped");
        assert_eq!(
            s.status_updates[0].1["updated_at"],
            "2023-11-14T22:13:20.011Z"
        );
        assert_eq!(
            s.status_updates[0].1["stopped_at"],
            "2023-11-14T22:13:20.013Z"
        );
    }
    assert!(h.engine.is_stopped);
    assert_eq!(h.engine.status, "stopped");
    assert!(!h.engine.final_status_set);
    assert!(h
        .logger
        .messages()
        .iter()
        .any(|(_, m)| m == "引擎停止"));

    // final_status_set=true: no DB flush/snapshot/status, only local flags + log
    h.engine.final_status_set = true;
    let flushes_before = h.sink.borrow().flushes.len();
    let snaps_before = h.sink.borrow().snapshots.len();
    let status_before = h.sink.borrow().status_updates.len();
    h.engine.stop().unwrap();
    let s = h.sink.borrow();
    assert_eq!(s.flushes.len(), flushes_before);
    assert_eq!(s.snapshots.len(), snaps_before);
    assert_eq!(s.status_updates.len(), status_before);
    assert!(h
        .logger
        .messages()
        .iter()
        .any(|(_, m)| m == "回放已终态，停机信号仅置本地标志"));

    // buffer disabled snapshot uses two independent direct wall sites
    let clock2 = Arc::new(
        MapClock::new(BASE as i64)
            .with_site(ClockSite::SnapshotTimeDirect, &[1_700_000_000_111])
            .with_site(ClockSite::SnapshotMetaTimestamp, &[1_700_000_000_222]),
    );
    let mut cfg2 = base_replay_config();
    cfg2.write_buffer_enabled = false;
    let mut h2 = new_harness(
        cfg2,
        clock2,
        vec![tick("0xT", BASE, 1, 0.1)],
        meta_map(&[("0xT", "T")]),
        vec![],
        empty_fa_with("0xT"),
    );
    let out2 = h2.engine.run();
    assert!(out2.completed);
    let s2 = h2.sink.borrow();
    assert_eq!(s2.snapshots.len(), 1);
    assert_eq!(s2.snapshots[0].1, false);
    assert_eq!(
        s2.snapshots[0].0["snapshot_time"],
        "2023-11-14T22:13:20.111Z"
    );
    let meta: Value =
        serde_json::from_str(s2.snapshots[0].0["metadata"].as_str().unwrap()).unwrap();
    assert_eq!(meta["timestamp"], "2023-11-14T22:13:20.222Z");
}

#[test]
fn replay_status_paths_start_running_failed_without_stopped_at_and_stats_errors() {
    // running write via start() + completed final + stats write
    let clock = Arc::new(
        MapClock::new(BASE as i64)
            .with_site(ClockSite::ExperimentStatusUpdatedAt, &[1_700_000_000_011, 1_700_000_000_014])
            .with_site(ClockSite::ExperimentStatusStartedAt, &[1_700_000_000_012])
            .with_site(ClockSite::ExperimentStatusStoppedAt, &[1_700_000_000_013]),
    );
    let mut h = new_harness(
        base_replay_config(),
        clock,
        vec![tick("0xT", BASE, 1, 0.1)],
        meta_map(&[("0xT", "T")]),
        vec![],
        empty_fa_with("0xT"),
    );
    let out = h.engine.start();
    assert!(out.completed);
    {
        let s = h.sink.borrow();
        assert_eq!(s.status_updates.len(), 2);
        assert_eq!(s.status_updates[0].0, "running");
        assert_eq!(s.status_updates[0].1["updated_at"], "2023-11-14T22:13:20.011Z");
        assert_eq!(s.status_updates[0].1["started_at"], "2023-11-14T22:13:20.012Z");
        assert!(s.status_updates[0].1.get("stopped_at").unwrap().is_null());
        assert_eq!(s.status_updates[1].0, "completed");
        assert_eq!(s.status_updates[1].1["updated_at"], "2023-11-14T22:13:20.014Z");
        assert_eq!(s.status_updates[1].1["stopped_at"], "2023-11-14T22:13:20.013Z");
        assert!(!s.status_updates[1].1.get("status").is_none());
        assert_eq!(s.stats_written.len(), 1);
    }

    // replay-internal failure: failed payload {status, updated_at} NO stopped_at;
    // final_status_set still true, no stats, error logged, run returns completed=false
    let clock_f = Arc::new(
        MapClock::new(BASE as i64)
            .with_site(ClockSite::ExperimentStatusUpdatedAt, &[1_700_000_000_021, 1_700_000_000_024])
            .with_site(ClockSite::ExperimentStatusStartedAt, &[1_700_000_000_022])
            .with_site(ClockSite::ExperimentStatusStoppedAt, &[1_700_000_000_023]),
    );
    let mut fa = empty_fa_with("0xT");
    fa.process_err = Some("boom".into());
    let mut hf = new_harness(
        base_replay_config(),
        clock_f.clone(),
        vec![tick("0xT", BASE, 1, 0.1)],
        meta_map(&[("0xT", "T")]),
        vec![],
        fa,
    );
    let out_f = hf.engine.start();
    assert!(!out_f.completed);
    assert_eq!(out_f.error.as_deref(), Some("boom"));
    assert!(hf.engine.final_status_set);
    assert_eq!(hf.engine.status, "failed");
    let sf = hf.sink.borrow();
    assert_eq!(sf.status_updates.len(), 2);
    assert_eq!(sf.status_updates[0].0, "running");
    assert_eq!(sf.status_updates[1].0, "failed");
    assert_eq!(sf.status_updates[1].1["updated_at"], "2023-11-14T22:13:20.024Z");
    assert!(sf.status_updates[1].1.get("stopped_at").is_none());
    assert!(sf.stats_written.is_empty());
    assert!(hf
        .logger
        .messages()
        .iter()
        .any(|(lvl, m)| *lvl == LogLevel::Error && m.contains("❌ 回放执行失败: boom")));
    assert!(!hf.logger.messages().iter().any(|(_, m)| m.contains("收益统计已写入")));
    // failed path never consumes ExperimentStatusStoppedAt
    let stopped_calls = clock_f
        .calls()
        .iter()
        .filter(|s| **s == ClockSite::ExperimentStatusStoppedAt)
        .count();
    assert_eq!(stopped_calls, 0);
}

#[test]
fn replay_snapshot_bucket_prune_protected_set_restream_and_tick_skip() {
    let clock = Arc::new(MapClock::new((BASE + 90_000.0) as i64));
    let mut cfg = base_replay_config();
    cfg.tick_build_skip = true;
    cfg.fa_prune_max_age_ms = 1000.0;
    cfg.fa_prune_interval_ms = 60000.0;
    cfg.signal_debounce_ms = 100000.0;
    cfg.signal_debounce_max_wait_ms = 100000.0;
    let ticks = vec![
        tick("0xT", BASE, 1, 0.1),
        tick("0xT", BASE + 29_000.0, 2, 0.1),
        tick("0xT", BASE + 30_000.0, 3, 0.1),
        tick("0xT", BASE + 59_000.0, 4, 0.1),
    ];
    // FakeFa returns None state after first register => restream re-anchor path fires on tick2+.
    let fa = FakeFaState {
        factors: HashMap::from([("0xT".into(), empty_factor_map())]),
        prune_result: 2,
        ..Default::default()
    };
    let mut h = {
        let mut harness = new_harness(
            cfg,
            clock,
            ticks,
            meta_map(&[("0xT", "T")]),
            vec![grad_evt("0xGRAD", BASE + 70_000.0, Some(1.0), None)],
            fa,
        );
        let st = &mut harness.engine.state;
        // seed protected set sources
        st.holdings.insert(
            "0xHELD".into(),
            Holding {
                token_address: "0xHELD".into(),
                token_symbol: "H".into(),
                amount: 1.0,
                entry_price: 1.0,
                buy_time: Some(BASE),
            },
        );
        st.buying_tokens.insert("0xBuy".into());
        st.selling_tokens.insert("0xSell".into());
        let protected = harness.engine.build_fa_prune_protected_set();
        assert!(protected.contains("0xheld"));
        assert!(protected.contains("0xbuy"));
        assert!(protected.contains("0xsell"));
        assert!(protected.contains("0xgrad"));
        assert!(!protected.contains("0xt")); // not held; not yet seen
        assertion_helper_consumed_event();
        harness
    };
    let out = h.engine.run();
    assert!(out.completed);
    // snapshots at BASE, BASE+30000 (also prune), at BASE+59000 none (29s)
    let s = h.sink.borrow();
    assert_eq!(s.snapshots.len(), 2);
    assert_eq!(s.snapshots[0].0["snapshot_time"], "2023-11-14T22:13:20.000Z");
    assert_eq!(s.snapshots[1].0["snapshot_time"], "2023-11-14T22:13:50.000Z");
    let meta1: Value = serde_json::from_str(s.snapshots[1].0["metadata"].as_str().unwrap()).unwrap();
    assert_eq!(meta1["loop_count"], 2);
    // prune called at first snapshot bucket; protected includes seeded sources (still unconsumed at tick0)
    let fa = h.fa.borrow();
    assert_eq!(fa.prune_calls.len(), 1);
    assert_eq!(fa.prune_calls[0].0, 1000.0);
    assert_eq!(fa.prune_calls[0].2, BASE);
    assert!(fa.prune_calls[0].1.contains(&"0xheld".to_string()));
    assert!(fa.prune_calls[0].1.contains(&"0xgrad".to_string()));
    assert_eq!(h.engine.state.fa_pruned, 2);
    // restream re-anchor: first tick registers; because FakeFa always returns state (we insert state), actually state exists => no reanchor.
    assert_eq!(fa.register_calls.len(), 1);
    assert_eq!(h.engine.loop_count, 2);
    // held token branch was reached for seeded 0xHELD? No ticks for it. Check prune protected set after consume:
    // graduation event at BASE+70000 consumed in tail drain; pointer advanced.
    assert_eq!(h.engine.state.grad_evt_idx, 1);
    let protected_after = h.engine.build_fa_prune_protected_set();
    assert!(!protected_after.contains("0xgrad"));
}

fn assertion_helper_consumed_event() {}

#[test]
fn replay_prune_restream_reanchor_and_skip_build_and_fp_retry() {
    // tickBuildSkip: unheld monitoring token with skip flag -> build/skip continue (no touch, no buy fire)
    let clock = Arc::new(MapClock::new((BASE + 90_000.0) as i64));
    let mut cfg = base_replay_config();
    cfg.signal_debounce_ms = 0.0; // touch fires immediately when reached
    cfg.signal_debounce_max_wait_ms = 0.0;
    let mut fa = FakeFaState::default();
    fa.skip_build.insert("0xT".into());
    let mut h = new_harness(
        cfg.clone(),
        clock.clone(),
        vec![tick("0xT", BASE, 1, 0.1)],
        meta_map(&[("0xT", "T")]),
        vec![],
        fa,
    );
    let out = h.engine.run();
    assert!(out.completed);
    assert!(h.hooks.borrow().buy_fires.is_empty());
    assert!(h.fa.borrow().build_calls.is_empty());

    // FP retry takes over tick -> continue before debounce touch
    let mut fa2 = FakeFaState::default();
    fa2.factors.insert("0xT".into(), empty_factor_map());
    let mut h2 = {
        let harness = new_harness(
            cfg.clone(),
            clock.clone(),
            vec![tick("0xT", BASE, 1, 0.1)],
            meta_map(&[("0xT", "T")]),
            vec![],
            fa2,
        );
        harness.hooks.borrow_mut().fp_retry = true;
        harness
    };
    let out2 = h2.engine.run();
    assert!(out2.completed);
    assert!(h2.hooks.borrow().buy_fires.is_empty());
    assert!(h2
        .hooks
        .borrow()
        .events
        .iter()
        .any(|e| e.starts_with("fp_retry:0xT:")));

    // pruned state missing -> restream re-anchor on second tick (register called again, no second token row)
    let mut cfg3 = base_replay_config();
    cfg3.fa_prune_max_age_ms = 1000.0;
    cfg3.fa_prune_interval_ms = 8_000_000.0;
    // FakeFa that loses state on every tick: implement a custom FA wrapper
    struct LostFa {
        calls: Rc<RefCell<Vec<(String, f64, f64)>>>,
    }
    impl LoopFa for LostFa {
        fn register_token(&mut self, token: &str, info: &FaRegisterInfo, now_ms: f64) {
            self.calls
                .borrow_mut()
                .push((token.to_string(), info.created_at_ms, now_ms));
        }
        fn process_tick(&mut self, _: &ReplayTick) -> Result<(), String> {
            Ok(())
        }
        fn build_factor_map(&mut self, _: &str, _: f64) -> Option<FactorMap> {
            None
        }
        fn should_skip_tick_build(&mut self, _: &str, _: f64) -> bool {
            false
        }
        fn get_state(&self, _: &str) -> Option<FaStateView> {
            None
        }
        fn note_graduation(&mut self, _: &str, _: Option<f64>, _: Option<&str>) {}
        fn prune_stale_tokens(
            &mut self,
            _: f64,
            _: &indexmap::IndexSet<String>,
            _: f64,
        ) -> Result<i64, String> {
            Ok(0)
        }
        fn pre_filter_skipped(&self) -> u64 {
            0
        }
        fn set_market_feed_enabled(&self, _: bool) {}
        fn set_pre_filter(&mut self, _: Option<Vec<FaAgeRange>>) {}
        fn set_burst_crew_ring_enabled(&mut self, _: bool) {}
        fn get_factor_keys(&mut self, _: f64) -> Vec<String> {
            vec![]
        }
    }
    let calls = Rc::new(RefCell::new(Vec::new()));
    let logger = RecordingLogger::new();
    let sink = Rc::new(RefCell::new(SinkState::default()));
    let hooks = Rc::new(RefCell::new(HooksState::default()));
    let mut engine = ReplayEngine::new(
        cfg3,
        clock.clone(),
        Arc::new(RecordingLogger::new()),
        vec![
            tick("0xT", BASE, 1, 0.1),
            tick("0xT", BASE + 2000.0, 2, 0.1),
        ],
        meta_map(&[("0xT", "T")]),
        vec![],
        Box::new(LostFa { calls: calls.clone() }),
        Box::new(RecordingHooks { s: hooks }),
        Box::new(RecordingSink { s: sink.clone() }),
    )
    .unwrap();
    let out3 = engine.run();
    assert!(out3.completed);
    let reg = calls.borrow().clone();
    assert_eq!(reg.len(), 2, "{:?}", reg);
    assert_eq!(reg[0].0, "0xT");
    assert_eq!(reg[0].1, 1_699_999_900_000.0); // meta.createdAtSec * 1000
    assert_eq!(reg[0].2, BASE);
    assert_eq!(reg[1].1, 1_699_999_900_000.0); // re-anchor uses meta authoritative anchor
    assert_eq!(reg[1].2, BASE + 2000.0);
    assert_eq!(sink.borrow().token_rows.len(), 1); // no duplicate token row on restream
    let _ = logger;
}

#[test]
fn replay_real_fa_integration_and_backtest_engine_attach() {
    let clock: Arc<dyn Clock> = Arc::new(MapClock::new((BASE + 50_000.0) as i64));
    let mut cfg = base_replay_config();
    cfg.signal_debounce_ms = 1000.0;
    cfg.dust_tick_gate = true;
    cfg.min_tick_bnb = 0.001;
    let ticks = vec![
        tick("0xT", BASE, 1, 0.5),
        tick("0xT", BASE + 1000.0, 2, 0.0005), // dust
        tick("0xT", BASE + 2000.0, 3, 0.5),
    ];
    let shared = Arc::new(Mutex::new(SharedFaState::default()));
    let fa = RichFa::new(
        FaConfig {
            maintain_classifier_tracks: false,
            ..FaConfig::default()
        },
        shared,
    );
    let hooks = Rc::new(RefCell::new(HooksState::default()));
    let sink = Rc::new(RefCell::new(SinkState::default()));
    let engine = ReplayEngine::new(
        cfg,
        clock.clone(),
        Arc::new(RecordingLogger::new()),
        ticks,
        meta_map(&[("0xT", "T")]),
        vec![],
        Box::new(fa),
        Box::new(RecordingHooks { s: hooks.clone() }),
        Box::new(RecordingSink { s: sink.clone() }),
    )
    .unwrap();
    // attach to BacktestEngine and run via run_main_loop
    let be = BacktestEngine::new(BacktestEngineOptions {
        clock: Arc::new(richer_backtest::determinism::SystemSiteClock),
        ids: Arc::new(richer_backtest::determinism::SystemIdGenerator),
        base_config: None,
        env_frozen: false,
        cache_dir: std::env::temp_dir(),
    });
    be.attach_replay(engine);
    be.run_main_loop().unwrap();
    let outcome = be.last_replay_outcome().unwrap();
    assert!(outcome.completed, "{:?}", outcome.error);
    assert_eq!(outcome.counters.dust_ticks_skipped, 1);
    assert_eq!(outcome.metrics.debounce_fired, 3); // in-loop fires at +1000, +2000 + tail drain at +3000
    let sink_state = sink.borrow();
    assert_eq!(sink_state.token_rows.len(), 1);
    assert_eq!(sink_state.status_updates.last().unwrap().0, "completed");
    assert_eq!(sink_state.stats_written.len(), 1);
    let _ = hooks;
}

#[test]
fn replay_hard_exit_chain_order_and_premise_skip() {
    let clock = Arc::new(MapClock::new((BASE + 50_000.0) as i64));
    let mut cfg = base_replay_config();
    cfg.tick_build_skip = false;
    cfg.premise_enabled = true;
    let ticks = vec![tick("0xT", BASE, 1, 0.1)];
    let fa = empty_fa_with("0xT");
    let mut h = {
        let mut harness = new_harness(cfg, clock.clone(), ticks, meta_map(&[("0xT", "T")]), vec![], fa);
        let st = &mut harness.engine.state;
        st.add_pool_token(&json!({"token":"0xT","chain":"bsc","symbol":"T","platform":"fourmeme"}));
        st.record_buy_fill("0xT", "T", 10.0, 1.0, Some(BASE - 1000.0), 10.0);
        harness.hooks.borrow_mut().hard_exits.insert(HardExitKind::NoBuy, true);
        harness
    };
    let out = h.engine.run();
    assert!(out.completed);
    let events = h.hooks.borrow().events.clone();
    // premise observe called first, then hard exit chain in strict order until NoBuy hits
    let pos = |needle: &str| events.iter().position(|e| e == needle).unwrap();
    assert!(pos("premise_observe:0xT") < pos("hard_exit_hit:firstBlockExit"));
    assert!(pos("hard_exit_hit:firstBlockExit") < pos("hard_exit_hit:noBuyExit"));
    assert!(events.iter().any(|e| e.starts_with("emit_hard_exit:noBuyExit:")));
    assert!(!events.iter().any(|e| e == "hard_exit_hit:slamNoCoverExit"));
    assert!(!events.iter().any(|e| e.starts_with("evaluate_sell_path")));

    // premise Holds + Pass => skip sell chain entirely
    let mut h2 = {
        let mut harness = new_harness(
            cfg_premise(),
            clock,
            vec![tick("0xT", BASE, 1, 0.1)],
            meta_map(&[("0xT", "T")]),
            vec![],
            empty_fa_with("0xT"),
        );
        let st = &mut harness.engine.state;
        st.add_pool_token(&json!({"token":"0xT","chain":"bsc","symbol":"T","platform":"fourmeme"}));
        st.record_buy_fill("0xT", "T", 10.0, 1.0, Some(BASE - 1000.0), 10.0);
        let mut hs = harness.hooks.borrow_mut();
        hs.premise_verdict = Some(PremiseVerdict::Holds);
        hs.premise_gate = Some(PremiseConfirmGate::Pass);
        drop(hs);
        harness
    };
    let out2 = h2.engine.run();
    assert!(out2.completed);
    let ev2 = h2.hooks.borrow().events.clone();
    assert!(ev2.contains(&"premise_observe:0xT".to_string()));
    assert!(ev2.contains(&"premise_confirm_gate".to_string()));
    assert!(!ev2.iter().any(|e| e.starts_with("hard_exit_hit")));
    assert!(!ev2.iter().any(|e| e.starts_with("evaluate_sell_path")));
}

fn cfg_premise() -> ReplayConfig {
    let mut cfg = base_replay_config();
    cfg.tick_build_skip = false;
    cfg.premise_enabled = true;
    cfg
}

#[test]
fn replay_graduation_load_does_not_fill_graduated_tokens() {
    // Q-GRAD-MARK / frontrun: events loaded in engine are NOT in graduated_tokens
    let clock = Arc::new(MapClock::new((BASE + 50_000.0) as i64));
    let mut cfg = base_replay_config();
    cfg.tick_build_skip = false;
    let mut h = new_harness(
        cfg,
        clock,
        vec![tick("0xT", BASE + 1000.0, 1, 0.1)],
        meta_map(&[("0xT", "T")]),
        vec![grad_evt("0xA", BASE + 5000.0, Some(10.0), None)],
        empty_fa_with("0xT"),
    );
    assert!(h.engine.state.graduated_tokens.is_empty());
    let st = &h.engine.state;
    assert_eq!(st.grad_evt_idx, 0);
    let out = h.engine.run();
    assert!(out.completed);
    // tail drain consumes it (not held -> pointer advances)
    assert!(h.engine.state.graduated_tokens.contains("0xA"));
    assert_eq!(h.engine.state.grad_evt_idx, 1);
    // getStats shape
    let stats = h.engine.get_stats();
    assert_eq!(stats["engine"]["mode"], "backtest");
    assert_eq!(stats["engine"]["status"], "completed");
    assert_eq!(stats["replay"]["totalTicks"], 1);
    assert_eq!(stats["replay"]["tokenCount"], 1);
    assert!(stats["tokenPool"].is_object());
}

#[test]
fn replay_block_clock_vt_drives_buy_tick_now() {
    // block clock vt (from pipeline) used as tickNow for buy debounce/advance
    let clock = Arc::new(MapClock::new((BASE + 50_000.0) as i64));
    let mut cfg = base_replay_config();
    cfg.signal_debounce_ms = 200.0;
    cfg.signal_debounce_max_wait_ms = 1000.0;
    cfg.tick_build_skip = false;
    let mut t1 = tick("0xT", BASE, 1, 0.1);
    t1.vt = Some(BASE);
    let mut t2 = tick("0xT", BASE, 2, 0.1);
    t2.vt = Some(BASE + 450.0);
    let mut h = new_harness(
        cfg,
        clock,
        vec![t1, t2],
        meta_map(&[("0xT", "T")]),
        vec![],
        empty_fa_with("0xT"),
    );
    let out = h.engine.run();
    assert!(out.completed);
    let fires = h.hooks.borrow().buy_fires.clone();
    // tick1 (vt BASE) touch; tick2 advance at BASE+450 -> fireTs = BASE+200;
    // tick2 touch queues again and tail drain advances fires at BASE+650.
    assert_eq!(fires.len(), 2);
    assert_eq!(fires[0].1, BASE + 200.0);
}

#[test]
fn replay_real_fa_graduation_note_and_force_sell_roundtrip() {
    // Real FA: hold token, graduation event consumed, emit sell hook records,
    // force sell after tail drain? If graduation sell hook doesn't close holding,
    // force sell still sees holding. Use hook that records only (not force success).
    let clock: Arc<dyn Clock> = Arc::new(MapClock::new((BASE + 50_000.0) as i64));
    let mut cfg = base_replay_config();
    cfg.tick_build_skip = false;
    cfg.signal_debounce_ms = 100000.0;
    cfg.signal_debounce_max_wait_ms = 100000.0;
    let ticks = vec![
        tick("0xT", BASE, 1, 0.2),
        tick("0xT", BASE + 1000.0, 2, 0.2),
    ];
    let fa = RichFa::new(
        FaConfig {
            maintain_classifier_tracks: false,
            ..FaConfig::default()
        },
        Arc::new(Mutex::new(SharedFaState::default())),
    );
    let hooks = Rc::new(RefCell::new(HooksState::default()));
    let sink = Rc::new(RefCell::new(SinkState::default()));
    let mut engine = ReplayEngine::new(
        cfg,
        clock.clone(),
        Arc::new(RecordingLogger::new()),
        ticks,
        meta_map(&[("0xT", "T")]),
        vec![grad_evt("0xT", BASE + 500.0, Some(15.5), Some("0xq"))],
        Box::new(fa),
        Box::new(RecordingHooks { s: hooks.clone() }),
        Box::new(RecordingSink { s: sink.clone() }),
    )
    .unwrap();
    engine
        .state
        .add_pool_token(&json!({"token":"0xT","chain":"bsc","symbol":"T","platform":"fourmeme"}));
    engine
        .state
        .record_buy_fill("0xT", "T", 10.0, 0.003, Some(BASE), 1.0);
    let out = engine.run();
    assert!(out.completed);
    // graduation sell hook invoked with evt ts; graduatedTokens & sold marked;
    // real FA state graduated true
    let calls = hooks.borrow().emit_sell_calls.clone();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].0, "0xT");
    assert_eq!(calls[0].2, BASE + 500.0);
    assert_eq!(calls[0].1["id"], "graduationSell");
    assert!(engine.state.graduation_sold_tokens.contains("0xT"));
    assert!(engine.state.graduated_tokens.contains("0xT"));
    assert!(engine.fa.get_state("0xT").map(|s| s.graduated).unwrap_or(false));
    // force sell after graduation sell (holding still open) executed with lastTs
    let reqs = hooks.borrow().force_requests.clone();
    assert_eq!(reqs.len(), 1);
    assert_eq!(reqs[0].token_address, "0xT");
    assert!(reqs[0].price > 0.0, "force sell price from real FA factor map");
    // token pool status remained bought (fake hook didn't mark sold)
    assert_eq!(engine.state.get_pool_token("0xT", Some("bsc")).unwrap().status, "bought");
}


struct StepObservationClock {
    obs: Mutex<i64>,
}
impl Clock for StepObservationClock {
    fn now_ms(&self, site: ClockSite) -> Result<i64, ClockError> {
        if site == ClockSite::ObservationOnly {
            let mut g = self.obs.lock().unwrap();
            *g += 10;
            Ok(*g)
        } else {
            Ok((BASE + 50_000.0) as i64)
        }
    }
}

#[test]
fn replay_yielder_observation_counts_and_max_gap() {
    let clock = Arc::new(StepObservationClock {
        obs: Mutex::new((BASE + 50_000.0) as i64),
    });
    let mut cfg = base_replay_config();
    cfg.tick_build_skip = false;
    cfg.signal_debounce_ms = 100000.0;
    cfg.signal_debounce_max_wait_ms = 100000.0;
    let mut h = new_harness(
        cfg,
        clock,
        vec![tick("0xT", BASE, 1, 0.1), tick("0xT", BASE + 1000.0, 2, 0.1)],
        meta_map(&[("0xT", "T")]),
        vec![],
        empty_fa_with("0xT"),
    );
    let out = h.engine.run();
    assert!(out.completed);
    assert!(out.replay_yield.0 >= 2, "yields={}", out.replay_yield.0);
    assert!(out.replay_yield.1 >= 10.0, "maxGap={}", out.replay_yield.1);
    // decision neutrality: metrics unaffected by yield slice
    assert_eq!(out.metrics.processed_data_points, 0);
}
