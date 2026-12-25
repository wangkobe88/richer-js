//! M2-T9 full ReplayEngine tick→snapshot replay per pointType (29) and arm (119).
//!
//! Fixtures live in `rust/fixtures/backtest/M2-T9-gate-replay/` and are
//! recorded by `scripts/rust-parity/record-backtest-gate-replay.cjs` from the
//! real JS BacktestEngine + real point-type-router / unified gate-layer /
//! BuyPointCheckService.prepareGateLayer (tick → buy-point snapshot) /
//! factor-pre-buy-check / factor-responders (FA factor map injected — same seam
//! as Rust LoopFa; NOT the real M1-T4 FA process).
//!
//! Each full-replay scenario runs through `ReplayEngine + BacktestRuntime` with
//! the unified factor gate layer enabled and compares final strategy_signals
//! rows (after ordered metadata/status updates), trades, metrics and
//! outcomeCompleted strictly. 10 dormant arms are policy-unreachable under the
//! current registry (honest non-full-replay entries with proof + existing arm
//! fixtures).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use richer_backtest::backtest_io::BufferedReplaySink;
use richer_backtest::backtest_runtime::{BacktestRuntime, RuntimeInit};
use richer_backtest::config::ParsedStopLoss;
use richer_backtest::data_sources::TokenMetaMap;
use richer_backtest::determinism::{Clock, ClockSite, IdKind, ScriptedClock, ScriptedIdGenerator};
use richer_backtest::engine_load::ReplayTick;
use richer_backtest::js_json;
use richer_backtest::logging::RecordingLogger;
use richer_backtest::replay::{
    FaRegisterInfo, FaStateView, LoopFa, LoopHooks, ReplayConfig, ReplayEngine,
};
use richer_backtest::runtime::NoopSleeper;
use richer_engine::r#abstract::strategy_pack::assemble_backtest_strategy_array;
use richer_fa::prefilter::AgeRange;
use richer_fa::types::{FactorMap, FactorValue};
use richer_strategy::strategy::value::{JsVal, OrderedMap};
use richer_strategy::strategy::StrategyEngine;
use serde_json::{json, Value};

fn fixtures_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/backtest/M2-T9-gate-replay")
}

fn load_fixture(name: &str) -> Value {
    let p = fixtures_dir().join(name);
    let text = std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("read {}: {}", p.display(), e));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("parse {}: {}", p.display(), e))
}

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

struct ScenarioFa {
    factors: FactorMap,
    states: HashMap<String, FaStateView>,
}

impl LoopFa for ScenarioFa {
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
    fn build_factor_map(&mut self, token: &str, _now_ms: f64) -> Option<FactorMap> {
        if self.states.contains_key(token) {
            Some(self.factors.clone())
        } else {
            None
        }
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
        self.factors.fields.keys().map(|k| k.to_string()).collect()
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

fn build_strategy_engine(common: &Value) -> (StrategyEngine, usize) {
    let cfg = json!({
        "buyStrategies": common["buyLegs"],
        "sellStrategies": common["sellLegs"],
    });
    let jsv = JsVal::from_json_value(&cfg);
    let legs = assemble_backtest_strategy_array(&jsv);
    let count = legs.len();
    let mut engine = StrategyEngine::new();
    engine
        .load_strategies(&legs, None, None, None)
        .unwrap_or_else(|e| panic!("load_strategies: {}", e.message()));
    (engine, count)
}

fn apply_signal_updates(rows: &mut Vec<Value>, updates: &[(Value, Value)]) {
    for (id_val, payload) in updates {
        let id = id_val.as_str().unwrap_or("");
        if let Some(row) = rows.iter_mut().find(|r| r["id"].as_str() == Some(id)) {
            if let (Some(rm), Some(pm)) = (row.get_mut("metadata").and_then(|v| v.as_object_mut()), payload.get("metadata").and_then(|v| v.as_object())) {
                for (k, v) in pm {
                    rm.insert(k.clone(), v.clone());
                }
            }
            if let (Some(ro), Some(po)) = (row.as_object_mut(), payload.as_object()) {
                for (k, v) in po {
                    if k != "metadata" {
                        ro.insert(k.clone(), v.clone());
                    }
                }
            }
        }
    }
}

fn run_scenario(common: &Value, sc: &Value) -> Value {
    let experiment_id = sc["experimentId"].as_str().expect("scenario experimentId");
    let initial_balance = common["backtest"]["initialBalance"].as_f64().unwrap_or(0.001);
    let trade_amount = common["backtest"]["tradeAmount"].as_f64().unwrap_or(0.1);
    let ws_cfg = common["fourmemeWs"].clone();
    let write_buffer_enabled = common["backtest"]["writeBufferEnabled"].as_bool().unwrap_or(true);
    let write_normal_signals = common["backtest"]["writeNormalSignals"].as_bool().unwrap_or(true);
    let (strategy_engine, strategy_count) = build_strategy_engine(common);
    let point_type_active = Some(ordered_map_from_json(&sc["activeTable"]));
    let sell_active = ordered_map_from_json(&common["sellPointTypeActiveById"]);

    let init = RuntimeInit {
        experiment_id: experiment_id.to_string(),
        initial_balance,
        trade_amount,
        per_card_bnb: None,
        write_normal_signals,
        signal_gate_real: true,
        unified_gate_layer: true,
        pack_cheat_check: true,
        pack_act_front: true,
        pack_buy_point: true,
        pack_factor_check: true,
        pack_point_type: true,
        ws_cfg_raw: ws_cfg.clone(),
        tpa_gate: json!({}),
        tpa_load_active: false,
        factor_sell_filter: None,
        stop_loss: ParsedStopLoss { price_pct: None, time_sec: None, scan_interval_ms: None },
        sell_hard_exits_enabled: true,
        burst_cooldown: false,
        burst_cooldown_config: None,
        stalled_sell_leg_scan_enabled: false,
        stalled_scan_after_sec: 45.0,
        max_sell_debounce_ms: 0.0,
        premise_enabled: false,
        premise_fail_exit_active: false,
        cum_loss_lock_pct: None,
        strategy_engine,
        buy_trigger_keys: None,
        trigger_cheap_keys: None,
        sg_excluded_ids: None,
        point_type_active_by_id: point_type_active,
        point_type_card_quota: None,
        sell_point_type_active_by_id: sell_active,
        sell_point_type_policy_by_id: None,
        premise_by_type: Vec::new(),
        premise_leg_ids: Default::default(),
    };

    let clock = clock_from_script(&sc["clockScript"]);
    let ids = ids_from_script(&sc["idScript"]);
    let logger = Arc::new(RecordingLogger::new());
    let inner = BufferedReplaySink::new(
        experiment_id,
        clock.clone(),
        logger.clone(),
        Arc::new(NoopSleeper),
        write_buffer_enabled,
    );
    let store = inner.store.clone();

    let mut meta = TokenMetaMap::new();
    if let Some(obj) = common["tokenMeta"].as_object() {
        for (addr, m) in obj {
            meta.set(
                addr.clone(),
                js_json::parse_json(&m.to_string()).expect("token meta js json"),
            );
        }
    }
    let ticks: Vec<ReplayTick> = sc["ticks"]
        .as_array()
        .expect("ticks array")
        .iter()
        .map(tick_from_json)
        .collect();
    let engine_id = sc["engineId"].as_str().expect("scenario engineId");
    let boot_ms = clock
        .now_ms(ClockSite::EngineIdBootstrap)
        .unwrap_or_else(|e| panic!("{}: EngineIdBootstrap clock: {e}", sc["name"]));
    assert_eq!(format!("backtest_{}", boot_ms), engine_id, "{}: engine id", sc["name"]);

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
        stop_loss_enabled: false,
        stop_loss_scan_ms: None,
        burst_cooldown_enabled: false,
        premise_enabled: false,
        premise_fail_exit_active: false,
        sell_hard_exits_enabled: true,
        write_buffer_enabled,
        signal_debounce_ms: ws_cfg["signalDebounceMs"].as_f64().unwrap_or(300000.0),
        signal_debounce_max_wait_ms: ws_cfg["signalDebounceMaxWaitMs"].as_f64().unwrap_or(0.0),
        buy_signal_cooldown_ms: ws_cfg["buySignalCooldownMs"].as_f64().unwrap_or(3000.0),
        buy_signal_max_per_token: ws_cfg["buySignalMaxPerToken"].as_f64().unwrap_or(5.0),
        buy_signal_cooldown_ticks: 0.0,
        max_sell_debounce_ms: 0.0,
        burst_cooldown: None,
        strategy_count,
        engine_id: Some(engine_id.to_string()),
        processed_data_points: 0,
        graduation_trace_token_meta_key_order: None,
    };

    let rt = BacktestRuntime::new(init, clock.clone(), ids.clone())
        .unwrap_or_else(|e| panic!("{}: BacktestRuntime::new: {e}", sc["name"]));
    let addr = ticks.first().map(|t| t.token_address.clone()).unwrap_or_default();
    let fa = ScenarioFa {
        factors: factor_map_from_json(&sc["factors"]),
        states: HashMap::new(),
    };
    let _ = addr;
    let mut eng = ReplayEngine::new(
        replay_cfg,
        clock.clone(),
        logger.clone(),
        ticks,
        meta,
        Vec::new(),
        Box::new(fa),
        Box::new(NoopHooks),
        Box::new(inner),
    )
    .unwrap_or_else(|e| panic!("{}: ReplayEngine::new: {e}", sc["name"]));
    eng.set_runtime(Box::new(rt));
    let outcome = eng.start();
    assert!(outcome.completed, "{}: replay failed: {:?}", sc["name"], outcome.error);

    // consumption assertions (no key id/clock may be silently unconsumed/exhausted)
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
        ClockSite::TokenPoolCreatedAtFallback,
        ClockSite::TokenPoolBuyTimeFallback,
        ClockSite::TokenPoolPeakTimestamp,
        ClockSite::TokenPoolSoldAt,
        ClockSite::TokenPoolScanNow,
        ClockSite::TrackerSnapshotTime,
        ClockSite::TrackerSnapshotIdTime,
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
    if let Some(obj) = sc["idScript"].as_object() {
        for k in obj.keys() {
            let kind = IdKind::from_name(k).unwrap_or_else(|| panic!("unknown IdKind {k}"));
            assert_eq!(
                ids.remaining_ids(kind), 0,
                "{}: idScript.{k} unconsumed",
                sc["name"]
            );
        }
    }
    assert!(
        ids.exhausted_calls().is_empty(),
        "{}: id generator exhausted kinds: {:?}",
        sc["name"],
        ids.exhausted_calls()
    );
    ids.assert_consumed().unwrap_or_else(|e| panic!("{}: id consumption: {e}", sc["name"]));
    clock.assert_consumed(&allow_unconsumed)
        .unwrap_or_else(|e| panic!("{}: clock consumption: {e}", sc["name"]));
    assert!(
        clock.exhausted_calls().is_empty(),
        "{}: clock missing/exhausted sites: {:?}",
        sc["name"],
        clock.exhausted_calls()
    );

    let g = store.lock().unwrap();
    let mut signals: Vec<Value> = g.rows_for("strategy_signals").into_iter().cloned().collect();
    let trades: Vec<Value> = g.rows_for("trades").into_iter().cloned().collect();
    let updates: Vec<(Value, Value)> = g.signal_updates.clone();
    drop(g);
    apply_signal_updates(&mut signals, &updates);
    signals.sort_by(|a, b| {
        a["id"].as_str().unwrap_or("").cmp(b["id"].as_str().unwrap_or(""))
    });

    json!({
        "signals": signals,
        "trades": trades,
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
    })
}

fn compare_scenario(common: &Value, sc: &Value) -> Value {
    let actual = run_scenario(common, sc);
    let exp = &sc["expected"];
    for sec in ["signals", "trades", "metrics", "outcomeCompleted"] {
        value_eq(&actual[sec], &exp[sec], &format!("{}: {sec}", sc["name"]));
    }
    actual
}

#[test]
fn m2_t9_gate_replay_point_types_replay() {
    let fx = load_fixture("bt-t9r-pointtype-replay-001.json");
    let common = &fx["input"]["common"];
    let scenarios = fx["input"]["scenarios"].as_array().unwrap();
    assert_eq!(scenarios.len(), 29, "expected 29 pointType scenarios");
    let mut seen = HashSet::new();
    let mut covered = HashSet::new();
    for sc in scenarios {
        let target = sc["targetPointType"].as_str().unwrap();
        assert!(seen.insert(target.to_string()), "duplicate pointType scenario {target}");
        let cov = fx["coverage"]["pointTypes"].as_object().unwrap();
        assert!(cov.contains_key(target), "coverage missing pointType {target}");
        assert_eq!(sc["kind"], "pointType");
        let actual = compare_scenario(common, sc);
        let sig = &actual["signals"][0];
        assert_eq!(sig["metadata"]["pointType"]["type"].as_str(), Some(target), "{}: pointType output", sc["name"]);
        if target != "normal" {
            assert!(sig["metadata"].get("gateLayer").is_some(), "{}: gateLayer missing", sc["name"]);
        } else {
            assert!(sig["metadata"].get("gateLayer").is_none(), "normal early return has no gateLayer");
        }
        covered.insert(target.to_string());
    }
    assert_eq!(covered.len(), 29, "all 29 pointTypes covered");
}

#[test]
fn m2_t9_gate_replay_arms_replay() {
    let fx = load_fixture("bt-t9r-arm-replay-001.json");
    let common = &fx["input"]["common"];
    let scenarios = fx["input"]["scenarios"].as_array().unwrap();
    let matrix: Value = serde_json::from_str(
        &std::fs::read_to_string(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../docs/rust-migration/pointtype-arm-matrix.json"),
        )
        .unwrap(),
    )
    .unwrap();
    let all_codes: Vec<String> = matrix["gateArms"]["codes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_str().unwrap().to_string())
        .collect();
    assert_eq!(all_codes.len(), 119);
    assert_eq!(scenarios.len(), 119, "one scenario per gate arm");
    let mut seen = HashSet::new();
    let mut full = HashSet::new();
    let mut dormant = HashSet::new();
    for sc in scenarios {
        let code = sc["armCode"].as_str().unwrap();
        assert!(seen.insert(code.to_string()), "duplicate arm scenario {code}");
        let mode = sc["mode"].as_str().unwrap();
        if mode == "dormant-policy-unreachable" {
            dormant.insert(code.to_string());
            // Machine proof: every reason code is activation-only and no pointType
            // policy factorCheckArmActivate references it; existing arm fixture exists.
            let proof = &sc["proof"];
            assert_eq!(proof["activationOnly"], true, "{code}: activationOnly proof");
            assert_eq!(proof["activatingTypes"].as_array().unwrap().len(), 0, "{code}: activatingTypes empty");
            let reasons: Vec<&str> = proof["reasonCodes"].as_array().unwrap().iter().map(|x| x.as_str().unwrap()).collect();
            for r in &reasons {
                assert!(richer_analysis::factor_checks::registry::is_activation_only(r), "{code}: {r} must be activation-only");
            }
            for pt in matrix["pointTypes"].as_array().unwrap() {
                let list = pt["policy"]["factorCheckArmActivate"].as_array().cloned().unwrap_or_default();
                for a in list {
                    let a = a.as_str().unwrap_or("");
                    assert!(!reasons.contains(&a), "{code}: dormant but activated by {}", pt["id"]);
                }
            }
            let existing = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../fixtures/backtest/M2-T9")
                .join(format!("bt-arm-{code}-001.json"));
            assert!(existing.exists(), "{code}: existing arm-level fixture missing");
            continue;
        }
        assert_eq!(mode, "full-replay", "{code}: unknown mode");
        full.insert(code.to_string());
        let actual = compare_scenario(common, sc);
        let sig = &actual["signals"][0];
        let fc = sig["metadata"]["factorCheck"]["gates"]
            .as_array()
            .unwrap_or_else(|| panic!("{code}: factorCheck.gates missing"));
        let want_id = sc["hitRowId"].as_str().unwrap();
        let row = fc
            .iter()
            .find(|r| r["id"].as_str() == Some(want_id))
            .unwrap_or_else(|| panic!("{code}: arm row {want_id} missing"));
        assert_eq!(row["hit"], true, "{code}: row hit");
        assert_eq!(row["blocked"], true, "{code}: row blocked");
        assert_eq!(row["activated"], true, "{code}: row activated");
        let gl_rows = sig["metadata"]["gateLayer"]["summary"]["blocked"].as_u64().unwrap_or(0);
        assert!(gl_rows >= 1, "{code}: gateLayer must report blocked row");
    }
    assert_eq!(seen.len(), 119, "all 119 arms enumerated");
    assert_eq!(full.len(), 109, "109 full-replay arms");
    assert_eq!(dormant.len(), 10, "10 dormant arms");
    let dormant_list: Vec<String> = fx["input"]["dormantArms"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_str().unwrap().to_string())
        .collect();
    let mut dormant_sorted: Vec<String> = dormant.into_iter().collect();
    dormant_sorted.sort();
    assert_eq!(dormant_sorted, dormant_list, "dormant list must match proof entries");
    let cov = fx["coverage"]["gateArms"].as_object().unwrap();
    for c in &all_codes {
        assert!(cov.contains_key(c), "coverage missing arm {c}");
    }
}

#[test]
fn m2_t9_gate_replay_index_and_parent_registration() {
    let dir = fixtures_dir();
    let idx: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("index.json")).unwrap()).unwrap();
    assert_eq!(idx["slice"], "M2-T9-gate-replay");
    let entries = idx["fixtures"].as_array().unwrap();
    assert_eq!(entries.len(), 2);
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/backtest");
    let parent: Value = serde_json::from_str(&std::fs::read_to_string(root.join("fixture-index.json")).unwrap()).unwrap();
    let pfx = parent["fixtures"].as_array().unwrap();
    for e in entries {
        let id = e["id"].as_str().unwrap();
        let file = e["file"].as_str().unwrap();
        let bytes = std::fs::read(dir.join(file)).unwrap();
        assert_eq!(richer_backtest::sha::sha256_hex(&bytes), e["sha256"].as_str().unwrap(), "sha mismatch {id}");
        let fx: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(fx["fixtureId"], id);
        assert_eq!(fx["slice"], "M2-T9-gate-replay");
        assert_eq!(fx["expectMode"], "exact");
        assert!(fx["clockScript"].is_object());
        assert!(fx["idScript"].is_object());
        assert!(fx["input"].is_object());
        assert!(fx["expected"].is_object());
        let pe = pfx.iter().find(|p| p["id"].as_str() == Some(id))
            .unwrap_or_else(|| panic!("parent fixture-index missing {id}"));
        assert_eq!(pe["file"].as_str().unwrap(), format!("M2-T9-gate-replay/{file}"));
        assert_eq!(pe["sha256"].as_str().unwrap(), e["sha256"].as_str().unwrap());
        assert_eq!(pe["slice"], "M2-T9-gate-replay");
        assert_eq!(pe["expectMode"], "exact");
    }
}

#[test]
fn m2_t9_gate_replay_tamper_negative_controls() {
    let pt_fx = load_fixture("bt-t9r-pointtype-replay-001.json");
    let pt_common = pt_fx["input"]["common"].clone();
    let pt_scs = pt_fx["input"]["scenarios"].as_array().unwrap();
    let pt_sc = pt_scs.iter().find(|s| s["targetPointType"] == "market_maker_regular_pit").unwrap();

    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let actual = run_scenario(&pt_common, pt_sc);
        value_eq(&actual["signals"][0]["metadata"]["pointType"]["type"], &json!("normal"), "pt classification tamper");
    }));
    assert!(res.is_err(), "pointType classification output tamper must fail");

    // gateLayer row/output tamper (pass flag / summary)
    let mut pt_sc_tamper = pt_sc.clone();
    pt_sc_tamper["expected"]["signals"][0]["metadata"]["gateLayer"]["pass"] =
        json!(!pt_sc["expected"]["signals"][0]["metadata"]["gateLayer"]["pass"].as_bool().unwrap());
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        compare_scenario(&pt_common, &pt_sc_tamper);
    }));
    assert!(res.is_err(), "gateLayer pass tamper must fail");

    // factorCheck gate row tamper
    let mut pt_sc_row = pt_sc.clone();
    let rows = pt_sc_row["expected"]["signals"][0]["metadata"]["factorCheck"]["gates"].as_array_mut().unwrap();
    if let Some(r) = rows.first_mut() {
        r["blocked"] = json!(if r["blocked"].as_bool() == Some(true) { false } else { true });
    }
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        compare_scenario(&pt_common, &pt_sc_row);
    }));
    assert!(res.is_err(), "factorCheck gate row tamper must fail");

    // arm output tamper
    let arm_fx = load_fixture("bt-t9r-arm-replay-001.json");
    let arm_common = arm_fx["input"]["common"].clone();
    let arm_scs = arm_fx["input"]["scenarios"].as_array().unwrap();
    let arm_sc = arm_scs.iter().find(|s| s["armCode"] == "confirm_age_stale").unwrap();
    let mut arm_sc_tamper = arm_sc.clone();
    arm_sc_tamper["expected"]["signals"][0]["metadata"]["factorCheck"]["gates"][0]["id"] =
        json!("tampered_arm_output");
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        compare_scenario(&arm_common, &arm_sc_tamper);
    }));
    assert!(res.is_err(), "arm output tamper must fail");
}
