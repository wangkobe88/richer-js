//! M2-T9 full IdKind/idScript scenario fixtures replay (zero DB/network).
//!
//! Fixtures live in `rust/fixtures/backtest/M2-T9-idscript/` and are recorded by
//! `scripts/rust-parity/record-backtest-idscript.cjs` from the real JS
//! BacktestEngine (+ real PortfolioManager/TokenPool/StrategyEngine/
//! BacktestWriteBuffer/ExperimentStatsService, stubbed DB + injected FA factor
//! map, frozen clock + deterministic ids).
//!
//! Each fixture replays through `ReplayEngine + BacktestRuntime` with
//! `ScriptedClock` / `ScriptedIdGenerator` built from the fixture
//! `clockScript` / `idScript`, and compares full row-level outputs:
//! strategy_signals inserts + updates, trades, portfolio_snapshots,
//! experiment_tokens inserts + status updates, experiments status/stats
//! writes, 9-key experiment stats, metrics.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use richer_backtest::backtest_io::BufferedReplaySink;
use richer_backtest::backtest_runtime::{BacktestRuntime, RuntimeInit};
use richer_backtest::config::ParsedStopLoss;
use richer_backtest::data_sources::TokenMetaMap;
use richer_backtest::determinism::{
    Clock, ClockSite, IdKind, ScriptedClock, ScriptedIdGenerator,
};
use richer_backtest::engine_load::ReplayTick;
use richer_backtest::js_json;
use richer_backtest::logging::RecordingLogger;
use richer_backtest::replay::{
    FaRegisterInfo, FaStateView, LoopFa, LoopHooks, ReplayConfig, ReplayEngine, ReplaySink,
    StatsWriteSummary,
};
use richer_backtest::runtime::NoopSleeper;
use richer_backtest::tick_cache::sidecar::GradEvent;
use richer_engine::r#abstract::strategy_pack::assemble_backtest_strategy_array;
use richer_fa::prefilter::AgeRange;
use richer_fa::types::{FactorMap, FactorValue};
use richer_strategy::strategy::value::{JsVal, OrderedMap};
use richer_strategy::strategy::StrategyEngine;
use serde_json::{json, Value};

fn fixtures_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/backtest/M2-T9-idscript")
}

fn load_fixture(name: &str) -> Value {
    let p = fixtures_dir().join(name);
    let text = std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("read {}: {}", p.display(), e));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("parse {}: {}", p.display(), e))
}

fn fixture_files() -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(fixtures_dir())
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|f| f.starts_with("bt-idscript-") && f.ends_with("-001.json") && f != "index.json")
        .collect();
    names.sort();
    names
}

// ───────────────────────────── strict comparator ─────────────────────────────

fn number_eq(a: f64, b: f64) -> bool {
    if a.is_nan() && b.is_nan() {
        return true;
    }
    if !a.is_finite() || !b.is_finite() {
        return a == b;
    }
    let a_int = a.fract() == 0.0 && a.abs() <= 9_007_199_254_740_991.0;
    let b_int = b.fract() == 0.0 && b.abs() <= 9_007_199_254_740_991.0;
    if a_int && b_int {
        return a == b;
    }
    a == b || (a - b).abs() <= 1e-9 || (a - b).abs() <= 1e-9 * a.abs().max(b.abs()).max(1.0)
}

fn value_eq(a: &Value, b: &Value, path: &str) {
    match (a, b) {
        (Value::Null, Value::Null) => {}
        (Value::Bool(x), Value::Bool(y)) => assert_eq!(x, y, "{path}: bool mismatch"),
        (Value::String(x), Value::String(y)) => assert_eq!(x, y, "{path}: string mismatch"),
        (Value::Number(x), Value::Number(y)) => {
            let xf = x.as_f64().unwrap_or(f64::NAN);
            let yf = y.as_f64().unwrap_or(f64::NAN);
            assert!(number_eq(xf, yf), "{path}: number mismatch actual={xf} expected={yf}");
        }
        (Value::Array(x), Value::Array(y)) => {
            assert_eq!(x.len(), y.len(), "{path}: array len actual={} expected={}", x.len(), y.len());
            for (i, (xi, yi)) in x.iter().zip(y.iter()).enumerate() {
                value_eq(xi, yi, &format!("{path}[{i}]"));
            }
        }
        (Value::Object(x), Value::Object(y)) => {
            let mut xk: Vec<&String> = x.keys().collect();
            let mut yk: Vec<&String> = y.keys().collect();
            xk.sort();
            yk.sort();
            assert_eq!(xk, yk, "{path}: object key set mismatch actual={xk:?} expected={yk:?}");
            for k in xk {
                value_eq(&x[k], &y[k], &format!("{path}.{k}"));
            }
        }
        _ => panic!("{path}: type mismatch actual={a} expected={b}"),
    }
}

// ───────────────────────────── script parsers ─────────────────────────────

fn clock_from_script(script: &Value) -> Arc<ScriptedClock> {
    let mut clock = ScriptedClock::new();
    let mut obs = None;
    let mut sites: Vec<(ClockSite, Vec<i64>)> = Vec::new();
    let obj = script.as_object().expect("clockScript object");
    for (k, v) in obj {
        if k == "ObservationOnly" && v.as_str() == Some("*") {
            obs = Some(1_798_101_460_316_i64);
            continue;
        }
        let site = ClockSite::from_name(k).unwrap_or_else(|| panic!("unknown ClockSite {k}"));
        let vals: Vec<i64> = v
            .as_array()
            .unwrap_or_else(|| panic!("clockScript.{k} must be array"))
            .iter()
            .map(|x| {
                let iso = x.as_str().expect("iso string");
                let ms = richer_backtest::time_iso::js_date_value_ms(Some(&js_json::JsonValue::String(iso.to_string())));
                ms as i64
            })
            .collect();
        sites.push((site, vals));
    }
    if let Some(v) = obs {
        clock = clock.with_observation_wildcard(v);
    }
    for (site, vals) in sites {
        clock = clock.with_site(site, vals);
    }
    Arc::new(clock)
}

fn ids_from_script(script: &Value) -> Arc<ScriptedIdGenerator> {
    let mut ids = ScriptedIdGenerator::new();
    for (k, v) in script.as_object().expect("idScript object") {
        let kind = IdKind::from_name(k).unwrap_or_else(|| panic!("unknown IdKind {k}"));
        let vals: Vec<String> = v
            .as_array()
            .unwrap_or_else(|| panic!("idScript.{k} must be array"))
            .iter()
            .map(|x| x.as_str().expect("id string").to_string())
            .collect();
        ids = ids.with_ids(kind, vals);
    }
    Arc::new(ids)
}

fn tick_from_json(v: &Value) -> ReplayTick {
    ReplayTick {
        token_address: v["token_address"].as_str().unwrap_or("").to_string(),
        trade_type: v["trade_type"].as_str().unwrap_or("buy").to_string(),
        trader_address: v["trader_address"].as_str().unwrap_or("").to_string(),
        sender_address: v.get("sender_address").and_then(|x| x.as_str()).map(|s| s.to_string()),
        price_bnb: v["price_bnb"].as_f64().unwrap_or(0.0),
        price_usd: v.get("price_usd").and_then(|x| x.as_f64()),
        bnb_amount: v["bnb_amount"].as_f64().unwrap_or(0.0),
        token_amount: v["token_amount"].as_f64().unwrap_or(0.0),
        block_number: v["block_number"].as_f64().unwrap_or(f64::NAN),
        block_number_raw: v.get("block_number").cloned().unwrap_or(Value::Null),
        timestamp: v["timestamp"].as_f64().unwrap_or(0.0),
        tx_hash: v["tx_hash"].as_str().unwrap_or("").to_string(),
        log_index: v["log_index"].as_f64().unwrap_or(0.0),
        log_index_raw: v.get("log_index").cloned().unwrap_or(Value::Null),
        price_outlier: v.get("price_outlier").cloned().unwrap_or(Value::Bool(false)),
        platform: v["platform"].as_str().unwrap_or("fourmeme").to_string(),
        quote_token: v.get("quote_token").and_then(|x| x.as_str()).map(|s| s.to_string()),
        vt: None,
        block_time: None,
    }
}

fn ordered_map_from_json(v: &Value) -> OrderedMap {
    let obj = v.as_object().expect("object expected");
    let mut m = OrderedMap::new();
    for (k, val) in obj {
        m.insert(k.clone(), JsVal::from_json_value(val));
    }
    m
}

// ───────────────────────────── FA stub (timeline) ─────────────────────────────

fn factor_map_from_json(v: &Value) -> FactorMap {
    let mut fm = FactorMap::new();
    let obj = v.as_object().expect("factor object");
    for (k, val) in obj {
        let key: std::borrow::Cow<'static, str> = std::borrow::Cow::Owned(k.clone());
        let fv = match val {
            Value::Number(n) => FactorValue::Number(n.as_f64().unwrap_or(f64::NAN)),
            Value::String(s) => FactorValue::StrOwned(s.clone()),
            Value::Bool(b) => FactorValue::Bool(*b),
            Value::Null => FactorValue::Null,
            other => panic!("unsupported factor value: {other}"),
        };
        fm.fields.insert(key, fv);
    }
    fm
}

fn factors_at(spec: &Value, now_ms: f64) -> Option<FactorMap> {
    if let Some(timeline) = spec.get("timeline").and_then(|v| v.as_array()) {
        let mut picked: Option<&Value> = None;
        for seg in timeline {
            if let Some(from) = seg.get("fromMs").and_then(|v| v.as_f64()) {
                if now_ms >= from {
                    picked = seg.get("factors");
                }
            }
        }
        return picked.map(factor_map_from_json);
    }
    if spec.is_object() {
        Some(factor_map_from_json(spec))
    } else {
        None
    }
}

struct TimelineFa {
    specs: HashMap<String, Value>,
    states: HashMap<String, FaStateView>,
}

impl TimelineFa {
    fn new(specs: &Value) -> Self {
        let mut map = HashMap::new();
        if let Some(obj) = specs.as_object() {
            for (k, v) in obj {
                map.insert(k.clone(), v.clone());
            }
        }
        Self { specs: map, states: HashMap::new() }
    }
}

impl LoopFa for TimelineFa {
    fn register_token(&mut self, token: &str, _info: &FaRegisterInfo, now_ms: f64) {
        self.states.insert(
            token.to_string(),
            FaStateView {
                last_tick_at: Some(now_ms),
                last_substantial_tick_at: Some(now_ms),
                graduated: false,
                last_funds_bnb: 0.0,
                current_price_bnb: 0.5,
                tick_count: 1,
            },
        );
    }
    fn process_tick(&mut self, tick: &ReplayTick) -> Result<(), String> {
        if let Some(s) = self.states.get_mut(&tick.token_address) {
            s.last_tick_at = Some(tick.timestamp);
            s.last_substantial_tick_at = Some(tick.timestamp);
            s.tick_count += 1;
        }
        Ok(())
    }
    fn build_factor_map(&mut self, token: &str, now_ms: f64) -> Option<FactorMap> {
        self.specs.get(token).and_then(|spec| factors_at(spec, now_ms))
    }
    fn should_skip_tick_build(&mut self, _token: &str, _now_ms: f64) -> bool {
        false
    }
    fn get_state(&self, token: &str) -> Option<FaStateView> {
        self.states.get(token).cloned()
    }
    fn note_graduation(&mut self, _token: &str, _funds: Option<f64>, _quote: Option<&str>) {}
    fn prune_stale_tokens(
        &mut self,
        _max_age_ms: f64,
        _protected: &indexmap::IndexSet<String>,
        _now_ms: f64,
    ) -> Result<i64, String> {
        Ok(0)
    }
    fn pre_filter_skipped(&self) -> u64 {
        0
    }
    fn set_market_feed_enabled(&self, _on: bool) {}
    fn set_pre_filter(&mut self, _ranges: Option<Vec<AgeRange>>) {}
    fn set_burst_crew_ring_enabled(&mut self, _on: bool) {}
    fn get_factor_keys(&mut self, _now_ms: f64) -> Vec<String> {
        self.specs.keys().cloned().collect()
    }
    fn mark_buy_fire(&mut self, _token: &str, _price: f64) {}
    fn clear_buy_fire(&mut self, _token: &str) {}
    fn set_buy_state_default(&mut self, _token: &str, _b: f64, _u: f64, _t: f64, _s: f64, _n: f64) {}
    fn mark_bought_by_point_type(&mut self, _token: &str, _pt: Option<&str>) {}
    fn mark_entry_activity(&mut self, _token: &str, _ts: f64) {}
    fn clear_buy_state(&mut self, _token: &str, _key: &str) {}
    fn mark_last_exit_kind(&mut self, _token: &str, _kind: &str, _at: Option<f64>) {}
    fn get_entry_premise(&self, _token: &str) -> Option<richer_fa::types::EntryPremise> {
        None
    }
    fn set_entry_premise(&mut self, _token: &str, _arg: richer_fa::types::PremiseArg) -> bool {
        false
    }
    fn mark_entry_premise_checking(&mut self, _token: &str) -> bool {
        false
    }
    fn release_entry_premise_checking(&mut self, _token: &str) {}
    fn confirm_entry_premise(&mut self, _token: &str, _at_ms: Option<f64>) -> bool {
        false
    }
    fn mark_entry_premise_failed(&mut self, _token: &str) -> bool {
        false
    }
    fn revert_entry_anchors(&mut self, _token: &str) -> bool {
        true
    }
    fn burst_cooldown_view(
        &self,
        _token: &str,
        _cfg: Option<&richer_core::fa_shared_constants::BurstCooldownConfig>,
    ) -> Option<richer_core::fa_pure_monitors::BurstCooldownView> {
        None
    }
    fn clear_burst_cooldown(&mut self, _token: &str) {}
}

struct NoopHooks;
impl LoopHooks for NoopHooks {}

// ───────────────────────────── sink wrapper (status/stats capture) ─────────────────────────────

#[derive(Clone, Default)]
struct Capture {
    experiments_writes: Arc<Mutex<Vec<Value>>>,
    stats_writes: Arc<Mutex<Vec<Value>>>,
}

struct RowSink {
    inner: BufferedReplaySink,
    capture: Capture,
}

impl ReplaySink for RowSink {
    fn update_experiment_status(&mut self, status: &str, payload: Value) -> Result<(), String> {
        if let Ok(mut g) = self.capture.experiments_writes.lock() {
            g.push(payload.clone());
        }
        self.inner.update_experiment_status(status, payload)
    }
    fn record_portfolio_snapshot(&mut self, row: Value, via_buffer: bool) {
        self.inner.record_portfolio_snapshot(row, via_buffer);
    }
    fn insert_token_row(&mut self, row: Value) -> Result<(), String> {
        self.inner.insert_token_row(row)
    }
    fn add_token_status_update(&mut self, token_address: &str, status: &str, updated_at: &str) {
        self.inner.add_token_status_update(token_address, status, updated_at);
    }
    fn pending_flush_count(&self) -> usize {
        self.inner.pending_flush_count()
    }
    fn flush(&mut self, experiment_id: &str) -> Result<(), String> {
        self.inner.flush(experiment_id)
    }
    fn periodic_flush(&mut self, experiment_id: &str) {
        self.inner.periodic_flush(experiment_id);
    }
    fn calculate_stats(&mut self, experiment_id: &str) -> Result<StatsWriteSummary, String> {
        self.inner.calculate_stats(experiment_id)
    }
    fn write_stats(&mut self, experiment_id: &str, stats: Value) -> Result<(), String> {
        if let Ok(mut g) = self.capture.stats_writes.lock() {
            g.push(json!({ "stats": stats.clone() }));
        }
        self.inner.write_stats(experiment_id, stats)
    }
    fn destroy_tpa(&mut self) {
        self.inner.destroy_tpa();
    }
    fn add_signal_insert(&mut self, row: Value) {
        self.inner.add_signal_insert(row);
    }
    fn add_signal_update(&mut self, signal_id: Value, update_data: Value) {
        self.inner.add_signal_update(signal_id, update_data);
    }
    fn direct_signal_insert(&mut self, row: Value) {
        self.inner.direct_signal_insert(row);
    }
    fn add_trade_insert(&mut self, row: Value) {
        self.inner.add_trade_insert(row);
    }
    fn add_token_status_update_direct(&mut self, token_address: &str, status: &str) {
        self.inner.add_token_status_update_direct(token_address, status);
    }
}

// ───────────────────────────── scenario builder ─────────────────────────────

fn stop_loss_from_input(input: &Value) -> ParsedStopLoss {
    let sl = input.get("stopLoss").cloned().unwrap_or(Value::Null);
    let price_pct = sl
        .get("priceStopPercent")
        .and_then(|v| v.as_f64())
        .filter(|v| *v < 0.0);
    let time_sec = sl
        .get("timeStopMinutes")
        .and_then(|v| v.as_f64())
        .filter(|v| *v > 0.0)
        .map(|m| m * 60.0);
    let scan_interval_ms = sl
        .get("scanIntervalSec")
        .and_then(|v| v.as_f64())
        .filter(|v| *v > 0.0)
        .map(|s| s * 1000.0);
    ParsedStopLoss { price_pct, time_sec, scan_interval_ms }
}

fn max_sell_debounce_ms(input: &Value) -> f64 {
    let mut max = 0.0_f64;
    let legs = input["strategiesConfig"]["sellStrategies"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    for leg in legs {
        if leg.get("bypassDebounce").and_then(|v| v.as_bool()) == Some(true) {
            continue;
        }
        if let Some(sd) = leg.get("sellDebounce") {
            if let Some(v) = sd.get("debounceMs").and_then(|x| x.as_f64()) {
                if v > max {
                    max = v;
                }
            }
            if let Some(by_type) = sd.get("byType").and_then(|x| x.as_object()) {
                for (_, p) in by_type {
                    if let Some(v) = p.get("debounceMs").and_then(|x| x.as_f64()) {
                        if v > max {
                            max = v;
                        }
                    }
                }
            }
        }
    }
    max
}

fn run_fixture(fx: &Value) -> Value {
    let input = &fx["input"];
    let expected = &fx["expected"];
    let experiment_id = input["experimentId"].as_str().expect("experimentId");
    let initial_balance = input["initialBalance"].as_f64().unwrap_or(100.0);
    let trade_amount = input["tradeAmount"].as_f64().unwrap_or(0.1);
    let per_card_bnb = input["positionManagement"]
        .get("perCardBNB")
        .and_then(|v| v.as_f64())
        .filter(|v| *v > 0.0);
    let stop_loss = stop_loss_from_input(input);
    let stop_loss_enabled = stop_loss.price_pct.is_some() || stop_loss.time_sec.is_some();
    let max_sd = max_sell_debounce_ms(input);
    let ws_cfg = input["fourmemeWs"].clone();
    let signal_debounce_ms = ws_cfg["signalDebounceMs"].as_f64().unwrap_or(200.0);
    let signal_debounce_max_wait_ms = ws_cfg["signalDebounceMaxWaitMs"].as_f64().unwrap_or(1000.0);
    let buy_signal_cooldown_ms = ws_cfg["buySignalCooldownMs"].as_f64().unwrap_or(3000.0);
    let buy_signal_max_per_token = ws_cfg["buySignalMaxPerToken"].as_f64().unwrap_or(5.0);
    let sell_hard_exits_enabled = ws_cfg
        .get("sellHardExitsEnabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let write_buffer_enabled = input["backtest"]
        .get("writeBufferEnabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let factor_sell_filter = ws_cfg
        .get("factorSellFilter")
        .filter(|v| !v.is_null())
        .cloned();

    let strategies_config_js = JsVal::from_json_value(&input["strategiesConfig"]);
    let legs = assemble_backtest_strategy_array(&strategies_config_js);
    let strategy_count = legs.len();
    let mut strategy_engine = StrategyEngine::new();
    strategy_engine
        .load_strategies(&legs, None, None, None)
        .unwrap_or_else(|e| panic!("{}: load_strategies: {}", fx["fixtureId"], e.message()));

    let sell_active = ordered_map_from_json(&input["sellPointTypeActiveById"]);
    let sell_policy = input
        .get("sellPointTypePolicyById")
        .filter(|v| v.is_object())
        .map(ordered_map_from_json);

    let init = RuntimeInit {
        experiment_id: experiment_id.to_string(),
        initial_balance,
        trade_amount,
        per_card_bnb,
        write_normal_signals: false,
        signal_gate_real: false,
        unified_gate_layer: false,
        pack_cheat_check: false,
        pack_act_front: false,
        pack_buy_point: false,
        pack_factor_check: false,
        pack_point_type: false,
        ws_cfg_raw: ws_cfg.clone(),
        tpa_gate: json!({}),
        tpa_load_active: false,
        factor_sell_filter,
        stop_loss: stop_loss.clone(),
        sell_hard_exits_enabled,
        burst_cooldown: false,
        burst_cooldown_config: None,
        stalled_sell_leg_scan_enabled: false,
        stalled_scan_after_sec: 45.0,
        max_sell_debounce_ms: max_sd,
        premise_enabled: false,
        premise_fail_exit_active: false,
        cum_loss_lock_pct: None,
        strategy_engine,
        buy_trigger_keys: None,
        trigger_cheap_keys: None,
        sg_excluded_ids: None,
        point_type_active_by_id: None,
        point_type_card_quota: None,
        sell_point_type_active_by_id: sell_active,
        sell_point_type_policy_by_id: sell_policy,
        premise_by_type: Vec::new(),
        premise_leg_ids: Default::default(),
    };

    let clock = clock_from_script(&fx["clockScript"]);
    let ids = ids_from_script(&fx["idScript"]);
    let logger = Arc::new(RecordingLogger::new());
    let inner = BufferedReplaySink::new(
        experiment_id,
        clock.clone(),
        logger.clone(),
        Arc::new(NoopSleeper),
        write_buffer_enabled,
    );
    let store = inner.store.clone();
    let capture = Capture::default();
    let sink = RowSink { inner, capture: capture.clone() };

    let mut meta = TokenMetaMap::new();
    if let Some(obj) = input["tokenMeta"].as_object() {
        for (addr, m) in obj {
            meta.set(
                addr.clone(),
                js_json::parse_json(&m.to_string()).expect("token meta js json"),
            );
        }
    }
    let ticks: Vec<ReplayTick> = input["ticks"]
        .as_array()
        .expect("ticks array")
        .iter()
        .map(tick_from_json)
        .collect();
    let mut grad_events = Vec::new();
    if let Some(arr) = input["graduationEvents"].as_array() {
        for e in arr {
            grad_events.push(GradEvent {
                token: e["token"].as_str().unwrap_or("").to_string(),
                ts_ms: e["tsMs"].as_f64().unwrap_or(0.0),
                funds_bnb: e
                    .get("fundsBnb")
                    .map(|v| js_json::parse_json(&v.to_string()).unwrap_or(js_json::JsonValue::Null))
                    .unwrap_or(js_json::JsonValue::Null),
                quote_token: e
                    .get("quoteToken")
                    .map(|v| js_json::parse_json(&v.to_string()).unwrap_or(js_json::JsonValue::Null))
                    .unwrap_or(js_json::JsonValue::Null),
            });
        }
    }

    let engine_id = input["engineId"]
        .as_str()
        .expect("input.engineId");
    let boot_ms = clock
        .now_ms(ClockSite::EngineIdBootstrap)
        .unwrap_or_else(|e| panic!("{}: EngineIdBootstrap clock: {e}", fx["fixtureId"]));
    assert_eq!(
        format!("backtest_{}", boot_ms),
        engine_id,
        "{}: engine id from EngineIdBootstrap clock must equal JS engine._id",
        fx["fixtureId"]
    );

    let replay_cfg = ReplayConfig {
        experiment_id: experiment_id.to_string(),
        initial_balance,
        platforms: vec!["fourmeme".into()],
        source_experiment_id: Some("src-1".into()),
        window_start_ms: Some(0.0),
        window_end_ms: Some(1_000_000_000_000.0),
        tick_build_skip: true,
        dust_tick_gate: false,
        min_tick_bnb: 0.001,
        fa_prune_max_age_ms: 1_800_000.0,
        fa_prune_interval_ms: 300_000.0,
        pre_filter_ranges: Vec::new(),
        pre_filter_enabled: false,
        stalled_sell_leg_scan_enabled: false,
        stalled_scan_after_sec: 45.0,
        stop_loss_enabled,
        stop_loss_scan_ms: stop_loss.scan_interval_ms,
        burst_cooldown_enabled: false,
        premise_enabled: false,
        premise_fail_exit_active: false,
        sell_hard_exits_enabled,
        write_buffer_enabled,
        signal_debounce_ms,
        signal_debounce_max_wait_ms,
        buy_signal_cooldown_ms,
        buy_signal_max_per_token,
        buy_signal_cooldown_ticks: 0.0,
        max_sell_debounce_ms: max_sd,
        burst_cooldown: None,
        strategy_count,
        engine_id: Some(engine_id.to_string()),
        processed_data_points: 0,
        graduation_trace_token_meta_key_order: None,
    };

    let rt = BacktestRuntime::new(init, clock.clone(), ids.clone())
        .unwrap_or_else(|e| panic!("{}: BacktestRuntime::new: {e}", fx["fixtureId"]));
    let fa = TimelineFa::new(&input["factors"]);
    let mut eng = ReplayEngine::new(
        replay_cfg,
        clock.clone(),
        logger.clone(),
        ticks,
        meta,
        grad_events,
        Box::new(fa),
        Box::new(NoopHooks),
        Box::new(sink),
    )
    .unwrap_or_else(|e| panic!("{}: ReplayEngine::new: {e}", fx["fixtureId"]));
    eng.set_runtime(Box::new(rt));
    let outcome = eng.start();
    assert!(outcome.completed, "{}: replay failed: {:?}", fx["fixtureId"], outcome.error);
    assert!(expected["outcomeCompleted"].as_bool().unwrap_or(false), "{}: expected outcomeCompleted", fx["fixtureId"]);

    // ── clock/id script consumption assertions ──
    // Key output clock sites must be fully consumed. The allow-list below is
    // limited to sites whose Rust replay path intentionally uses a different
    // clock wiring (PM/tracker use ObservationOnly wildcard inside BacktestRuntime;
    // TokenPool fallback counters are site-adapted by replay and may call fewer
    // times than JS's duplicate Date.now reads within one method).
    let allow_unconsumed = [
        ClockSite::ObservationOnly,
        ClockSite::PortfolioId,
        ClockSite::PmInitNow,
        ClockSite::PmTradeTimestamp,
        ClockSite::PmInternalTradeSuffix,
        ClockSite::PmInternalRebalanceSuffix,
        ClockSite::PmRecordTradeFallback,
        ClockSite::PmPortfolioLastUpdated,
        ClockSite::PmPositionLastUpdated,
        ClockSite::PmInternalNow,
        ClockSite::TrackerSnapshotTime,
        ClockSite::TrackerSnapshotIdTime,
        ClockSite::TokenPoolCreatedAtFallback,
        ClockSite::TokenPoolBuyTimeFallback,
        ClockSite::TokenPoolPeakTimestamp,
        ClockSite::TokenPoolSoldAt,
        ClockSite::TokenPoolScanNow,
        ClockSite::SellFilterSignalCreatedAtFallback,
        ClockSite::SnapshotTimeDirect,
        ClockSite::SnapshotMetaTimestamp,
        ClockSite::StopSnapshotTime,
        ClockSite::TradeCreatedAtFallback,
        ClockSite::SignalCreatedAtFallback,
        ClockSite::RoundLedgerBuyTimeFallback,
        ClockSite::RoundLedgerSellTimeFallback,
        ClockSite::ForceSellLastTsFallback,
        ClockSite::RoundSummaryNow,
    ];
    clock
        .assert_consumed(&allow_unconsumed)
        .unwrap_or_else(|e| panic!("{}: clock consumption: {e}", fx["fixtureId"]));
    assert!(
        clock.exhausted_calls().is_empty(),
        "{}: clock requested unscripted/exhausted sites: {:?}",
        fx["fixtureId"],
        clock.exhausted_calls()
    );
    // Every scripted IdKind must be consumed exactly (no allow-unconsumed ids).
    let id_script = fx["idScript"].as_object().expect("idScript object");
    for (k, v) in id_script {
        let kind = IdKind::from_name(k).unwrap_or_else(|| panic!("unknown IdKind {k}"));
        let want = v.as_array().expect("idScript kind array").len();
        let rem = ids.remaining_ids(kind);
        assert_eq!(
            rem, 0,
            "{}: idScript.{k} has {rem} unconsumed id(s) (scripted {want})",
            fx["fixtureId"]
        );
    }
    assert!(
        ids.exhausted_calls().is_empty(),
        "{}: id generator exhausted/missing kinds: {:?}",
        fx["fixtureId"],
        ids.exhausted_calls()
    );
    ids.assert_consumed()
        .unwrap_or_else(|e| panic!("{}: id consumption: {e}", fx["fixtureId"]));
    // Row ids must be exactly the scripted Signal/Trade ids in order.
    {
        fn str_list(v: &Value) -> Vec<String> {
            v.as_array()
                .map(|a| a.iter().map(|x| x.as_str().unwrap_or("").to_string()).collect())
                .unwrap_or_default()
        }
        let want_sig = str_list(&fx["idScript"]["Signal"]);
        let want_trade = str_list(&fx["idScript"]["Trade"]);
        let exp_sig: Vec<String> = fx["expected"]["signals"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["id"].as_str().unwrap_or("").to_string())
            .collect();
        let exp_trade: Vec<String> = fx["expected"]["trades"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["id"].as_str().unwrap_or("").to_string())
            .collect();
        assert_eq!(want_sig, exp_sig, "{}: Signal idScript vs signal rows", fx["fixtureId"]);
        assert_eq!(want_trade, exp_trade, "{}: Trade idScript vs trade rows", fx["fixtureId"]);
    }

    // ── canonical actual sections ──
    let g = store.lock().unwrap();
    let signals: Vec<Value> = g.rows_for("strategy_signals").into_iter().cloned().collect();
    let trades: Vec<Value> = g.rows_for("trades").into_iter().cloned().collect();
    let snapshots: Vec<Value> = g.rows_for("portfolio_snapshots").into_iter().cloned().collect();
    let token_rows: Vec<Value> = g.rows_for("experiment_tokens").into_iter().cloned().collect();
    let mut updates: Vec<Value> = g
        .signal_updates
        .iter()
        .map(|(id, payload)| json!({ "id": id, "payload": payload }))
        .collect();
    updates.sort_by(|a, b| {
        a["id"].as_str().unwrap_or("").cmp(b["id"].as_str().unwrap_or(""))
    });
    let token_status: Vec<Value> = g
        .token_status_updates
        .iter()
        .map(|(exp, addr, status, updated_at)| {
            json!({
                "experimentId": exp,
                "tokenAddress": addr,
                "status": status,
                "updatedAt": updated_at,
            })
        })
        .collect();
    drop(g);

    let mut exp_writes: Vec<Value> = capture
        .experiments_writes
        .lock()
        .unwrap()
        .iter()
        .cloned()
        .collect();
    let stats_writes: Vec<Value> = capture.stats_writes.lock().unwrap().iter().cloned().collect();
    let experiment_stats = stats_writes
        .first()
        .and_then(|w| w.get("stats"))
        .cloned()
        .unwrap_or(Value::Null);
    for w in &stats_writes {
        exp_writes.push(w.clone());
    }

    let actual = json!({
        "signals": signals,
        "signalUpdates": updates,
        "trades": trades,
        "snapshots": snapshots,
        "tokenRows": token_rows,
        "tokenStatusUpdates": token_status,
        "experimentsWrites": exp_writes,
        "experimentStats": experiment_stats,
        "metrics": {
            "totalTrades": outcome.metrics.total_trades,
            "successfulTrades": outcome.metrics.successful_trades,
            "failedTrades": outcome.metrics.failed_trades,
            "totalSignals": outcome.metrics.total_signals,
            "executedSignals": outcome.metrics.executed_signals,
            "processedDataPoints": outcome.metrics.processed_data_points,
            "debounceFired": outcome.metrics.debounce_fired,
            "debounceSuppressed": outcome.metrics.debounce_suppressed,
        },
        "outcomeCompleted": outcome.completed,
    });
    actual
}

#[test]
fn m2_t9_idscript_fixtures_replay() {
    let files = fixture_files();
    assert_eq!(files.len(), 4, "expected 4 M2-T9 idScript fixtures, got {files:?}");
    let mut covered_kinds = std::collections::BTreeSet::new();
    for f in &files {
        let fx = load_fixture(f);
        let fid = fx["fixtureId"].as_str().unwrap();
        assert_eq!(fid, f.trim_end_matches(".json"));
        let actual = run_fixture(&fx);
        let expected = &fx["expected"];
        for sec in [
            "signals", "signalUpdates", "trades", "snapshots", "tokenRows",
            "tokenStatusUpdates", "experimentsWrites", "experimentStats", "metrics",
            "outcomeCompleted",
        ] {
            value_eq(&actual[sec], &expected[sec], &format!("{fid}: {sec}"));
        }
        for k in fx["idScript"].as_object().unwrap().keys() {
            covered_kinds.insert(k.clone());
        }
    }
    for k in ["Signal", "Trade", "PortfolioSeq", "SnapshotSuffix"] {
        assert!(covered_kinds.contains(k), "IdKind {k} must be covered by idScript fixtures");
    }
    // At least one fixture with executed trades must cover InternalTrade.
    assert!(covered_kinds.contains("InternalTrade"), "IdKind InternalTrade must be covered");
}

#[test]
fn m2_t9_idscript_tamper_negative_controls() {
    fn rejects_via_replay(fx: &Value, label: &str) {
        let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let actual = run_fixture(fx);
            let expected = &fx["expected"];
            for sec in [
                "signals", "signalUpdates", "trades", "snapshots", "tokenRows",
                "tokenStatusUpdates", "experimentsWrites", "experimentStats", "metrics",
                "outcomeCompleted",
            ] {
                value_eq(&actual[sec], &expected[sec], &format!("{label}: {sec}"));
            }
        }));
        assert!(res.is_err(), "{label}: replay must reject tampered fixture");
    }
    let base = load_fixture("bt-idscript-buy-sell-001.json");
    // Tamper 1: expected signal id (idScript-derived row id) changed.
    let mut t1 = base.clone();
    t1["expected"]["signals"][0]["id"] = json!("00000000-0000-4000-8000-999999999999");
    rejects_via_replay(&t1, "expected signal id tamper");
    // Tamper 2: idScript Signal value changed -> actual rows keep scripted value,
    // expected row still holds the original id -> mismatch / consumption must fail.
    let mut t2 = base.clone();
    t2["idScript"]["Signal"][0] = json!("00000000-0000-4000-8000-0000000000ff");
    rejects_via_replay(&t2, "idScript Signal value tamper");
    // Tamper 3: remove one scripted Signal id -> generator exhausts and rows drift.
    let mut t3 = base.clone();
    t3["idScript"]["Signal"] = json!(["00000000-0000-4000-8000-000000000001"]);
    rejects_via_replay(&t3, "idScript Signal count tamper");
    // Tamper 4: expected trade amount changed (row-exact comparison control).
    let mut t4 = base.clone();
    t4["expected"]["trades"][0]["input_amount"] = json!("9.99");
    rejects_via_replay(&t4, "expected trade amount tamper");
}

#[test]
fn m2_t9_idscript_index_and_parent_registration() {
    let dir = fixtures_dir();
    let idx: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("index.json")).unwrap()).unwrap();
    assert_eq!(idx["slice"], "M2-T9-idscript");
    let entries = idx["fixtures"].as_array().unwrap();
    assert_eq!(entries.len(), 4);
    let mut names = Vec::new();
    for e in entries {
        let id = e["id"].as_str().unwrap();
        names.push(id.to_string());
        let file = e["file"].as_str().unwrap();
        let bytes = std::fs::read(dir.join(file)).unwrap();
        let sha = richer_backtest::sha::sha256_hex(&bytes);
        assert_eq!(sha, e["sha256"].as_str().unwrap(), "sha mismatch {id}");
        let fx: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(fx["fixtureId"], id);
        assert_eq!(fx["slice"], "M2-T9-idscript");
        assert_eq!(fx["expectMode"], "exact");
        assert!(fx["clockScript"].is_object());
        assert!(fx["idScript"].is_object());
        assert!(fx["input"].is_object());
        assert!(fx["expected"].is_object());
    }
    let mut sorted = names.clone();
    sorted.sort();
    assert_eq!(names, sorted, "index entries sorted by id");
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/backtest");
    let parent: Value = serde_json::from_str(&std::fs::read_to_string(root.join("fixture-index.json")).unwrap()).unwrap();
    let pfx = parent["fixtures"].as_array().unwrap();
    for e in entries {
        let id = e["id"].as_str().unwrap();
        let pe = pfx
            .iter()
            .find(|p| p["id"].as_str() == Some(id))
            .unwrap_or_else(|| panic!("parent fixture-index missing {id}"));
        assert_eq!(pe["file"].as_str().unwrap(), format!("M2-T9-idscript/{id}.json"));
        assert_eq!(pe["sha256"].as_str().unwrap(), e["sha256"].as_str().unwrap(), "parent sha mismatch {id}");
        assert_eq!(pe["slice"], "M2-T9-idscript");
        assert_eq!(pe["expectMode"], "exact");
    }
}

#[test]
fn m2_t9_idscript_engine_ids_adapter_class_mapping() {
    use richer_backtest::backtest_io::EngineIdsAdapter;
    use richer_engine::traits::IdGenerator as EngineIds;
    let ids = Arc::new(
        ScriptedIdGenerator::new()
            .with_ids(IdKind::InternalTrade, vec!["trade_1798101460316_aaaaaaaaa".into()])
            .with_ids(IdKind::InternalRebalance, vec!["rebalance_1798101460316_bbbbbbbbb".into()])
            .with_ids(IdKind::EngineFallback, vec!["engine_1798101460316_ccccccccc".into()]),
    );
    let adapter = EngineIdsAdapter::new(ids.clone());
    // PM.updatePosition/rebalance class sites map to their own full-id IdKinds.
    assert_eq!(adapter.engine_id("trade", 0.0), "trade_1798101460316_aaaaaaaaa");
    assert_eq!(adapter.engine_id("rebalance", 0.0), "rebalance_1798101460316_bbbbbbbbb");
    assert_eq!(adapter.engine_id("engine", 0.0), "engine_1798101460316_ccccccccc");
    ids.assert_consumed().unwrap();
    assert!(ids.exhausted_calls().is_empty());
}
