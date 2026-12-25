//! M2-T5 buy path tests (real runtime linked into ReplayEngine; zero DB/network).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use richer_backtest::backtest_io::BufferedReplaySink;
use richer_backtest::backtest_runtime::{BacktestRuntime, RuntimeInit};
use richer_backtest::data_sources::TokenMetaMap;
use richer_backtest::determinism::{Clock, ClockError, ClockSite, IdGenerator, IdKind};
use richer_backtest::engine_load::ReplayTick;
use richer_backtest::js_json;
use richer_backtest::config::ParsedStopLoss;
use richer_backtest::logging::RecordingLogger;
use richer_backtest::replay::{PremiseVerdict, 
    FaRegisterInfo, FaStateView, LoopFa, LoopHooks, ReplayConfig, ReplayEngine,
};
use richer_backtest::runtime::NoopSleeper;
use richer_fa::prefilter::AgeRange;
use richer_fa::types::FactorMap;
use richer_strategy::strategy::StrategyEngine;
use richer_strategy::strategy::value::JsVal;
use serde_json::json;

struct AllClock(i64);
impl Clock for AllClock {
    fn now_ms(&self, _site: ClockSite) -> Result<i64, ClockError> {
        Ok(self.0)
    }
}

struct SeqIds(Mutex<HashMap<IdKind, u64>>);
impl SeqIds {
    fn new() -> Self {
        Self(Mutex::new(HashMap::new()))
    }
}
impl IdGenerator for SeqIds {
    fn next_id(&self, kind: IdKind) -> Result<String, ClockError> {
        let mut g = self.0.lock().unwrap();
        let n = g.entry(kind).or_insert(0);
        *n += 1;
        Ok(format!("{}-{}", kind.name(), *n))
    }
    fn next_u64(&self, kind: IdKind) -> Result<u64, ClockError> {
        let mut g = self.0.lock().unwrap();
        let n = g.entry(kind).or_insert(0);
        *n += 1;
        Ok(*n)
    }
}

struct SimpleFa {
    factors: FactorMap,
    states: HashMap<String, FaStateView>,
    prefilter_calls: Vec<Option<Vec<AgeRange>>>,
    marks: Vec<String>,
    premise: Option<richer_fa::types::EntryPremise>,
    burst_view: Option<richer_core::fa_pure_monitors::BurstCooldownView>,
}
impl SimpleFa {
    fn new() -> Self {
        let mut factors = FactorMap::new();
        factors.insert_number("currentPrice", 0.5);
        factors.insert_number("currentPriceBnb", 1.0);
        factors.insert_number("tradeCount", 1.0);
        factors.insert_number("tokenAgeSec", 30.0);
        factors.insert_number("profitPercent", 0.0);
        factors.insert_number("realHoldDuration", 0.0);
        Self {
            factors,
            states: HashMap::new(),
            prefilter_calls: Vec::new(),
            marks: Vec::new(),
            premise: None,
            burst_view: None,
        }
    }
}
impl LoopFa for SimpleFa {
    fn register_token(&mut self, token: &str, info: &FaRegisterInfo, now_ms: f64) {
        self.states.insert(
            token.to_string(),
            FaStateView {
                last_tick_at: Some(now_ms),
                last_substantial_tick_at: Some(now_ms),
                graduated: false,
                last_funds_bnb: 0.0,
                current_price_bnb: 1.0,
                tick_count: 1,
            },
        );
        self.marks.push(format!("register:{}:{}", token, info.symbol));
    }
    fn process_tick(&mut self, _tick: &ReplayTick) -> Result<(), String> {
        Ok(())
    }
    fn build_factor_map(&mut self, _token: &str, _now_ms: f64) -> Option<FactorMap> {
        Some(self.factors.clone())
    }
    fn should_skip_tick_build(&mut self, _token: &str, _now_ms: f64) -> bool {
        false
    }
    fn get_state(&self, token: &str) -> Option<FaStateView> {
        self.states.get(token).cloned()
    }
    fn note_graduation(&mut self, _token: &str, _f: Option<f64>, _q: Option<&str>) {}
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
    fn set_pre_filter(&mut self, ranges: Option<Vec<AgeRange>>) {
        self.prefilter_calls.push(ranges);
    }
    fn set_burst_crew_ring_enabled(&mut self, _on: bool) {}
    fn get_factor_keys(&mut self, _now_ms: f64) -> Vec<String> {
        self.factors.keys().map(|k| k.to_string()).collect()
    }
    fn mark_buy_fire(&mut self, token: &str, _p: f64) {
        self.marks.push(format!("buy_fire:{}", token));
    }
    fn clear_buy_fire(&mut self, token: &str) {
        self.marks.push(format!("clear_fire:{}", token));
    }
    fn set_buy_state_default(&mut self, token: &str, _b: f64, _u: f64, _t: f64, _s: f64, _n: f64) {
        self.marks.push(format!("buy_state:{}", token));
    }
    fn mark_bought_by_point_type(&mut self, token: &str, pt: Option<&str>) {
        self.marks.push(format!("bought_pt:{}:{:?}", token, pt));
    }
    fn mark_entry_activity(&mut self, token: &str, _t: f64) {
        self.marks.push(format!("entry_activity:{}", token));
    }
    fn clear_buy_state(&mut self, token: &str, _k: &str) {
        self.marks.push(format!("clear_buy_state:{}", token));
    }
    fn mark_last_exit_kind(&mut self, token: &str, kind: &str, _at: Option<f64>) {
        self.marks.push(format!("last_exit_kind:{}:{}", token, kind));
    }
    fn get_entry_premise(&self, _token: &str) -> Option<richer_fa::types::EntryPremise> {
        self.premise.clone()
    }
    fn set_entry_premise(&mut self, token: &str, arg: richer_fa::types::PremiseArg) -> bool {
        match arg {
            richer_fa::types::PremiseArg::Clear => {
                self.premise = None;
                self.marks.push(format!("premise_clear:{}", token));
                false
            }
            richer_fa::types::PremiseArg::Set(input) => {
                self.premise = Some(richer_fa::types::EntryPremise {
                    confirm_type_id: input.confirm_type_id.unwrap_or_default(),
                    since_ms: input.since_ms.unwrap_or(0.0),
                    timeout_ms: input.timeout_ms.unwrap_or(0.0),
                    confirm_gate: input.confirm_gate.unwrap_or(true),
                    confirm_condition: input.confirm_condition,
                    failed: false,
                    confirmed: false,
                    confirmed_at_ms: None,
                    checking: false,
                });
                self.marks.push(format!("premise_set:{}", token));
                true
            }
        }
    }
    fn mark_entry_premise_checking(&mut self, token: &str) -> bool {
        if let Some(p) = self.premise.as_mut() {
            if p.confirmed || p.failed {
                return false;
            }
            p.checking = true;
            self.marks.push(format!("premise_checking:{}", token));
            true
        } else {
            false
        }
    }
    fn release_entry_premise_checking(&mut self, token: &str) {
        if let Some(p) = self.premise.as_mut() {
            p.checking = false;
        }
        self.marks.push(format!("premise_release:{}", token));
    }
    fn confirm_entry_premise(&mut self, token: &str, at_ms: Option<f64>) -> bool {
        if let Some(p) = self.premise.as_mut() {
            p.confirmed = true;
            p.confirmed_at_ms = at_ms;
            p.checking = false;
            self.marks.push(format!("premise_confirmed:{}", token));
            true
        } else {
            false
        }
    }
    fn mark_entry_premise_failed(&mut self, token: &str) -> bool {
        if let Some(p) = self.premise.as_mut() {
            p.failed = true;
            p.checking = false;
            self.marks.push(format!("premise_failed:{}", token));
            true
        } else {
            false
        }
    }
    fn revert_entry_anchors(&mut self, token: &str) -> bool {
        self.marks.push(format!("premise_revert:{}", token));
        true
    }
    fn burst_cooldown_view(
        &self,
        _token: &str,
        _cfg: Option<&richer_core::fa_shared_constants::BurstCooldownConfig>,
    ) -> Option<richer_core::fa_pure_monitors::BurstCooldownView> {
        self.burst_view.clone()
    }
    fn clear_burst_cooldown(&mut self, token: &str) {
        self.marks.push(format!("burst_clear:{}", token));
        self.burst_view = None;
    }
}

struct NoopHooks;
impl LoopHooks for NoopHooks {}

fn tick(token: &str, ts: f64) -> ReplayTick {
    ReplayTick {
        token_address: token.to_string(),
        trade_type: "buy".into(),
        trader_address: "0xtrader".into(),
        sender_address: Some("0xsender".into()),
        price_bnb: 0.001,
        price_usd: Some(0.5),
        bnb_amount: 0.1,
        token_amount: 100.0,
        block_number: 10.0,
        block_number_raw: json!(10),
        timestamp: ts,
        tx_hash: format!("0x{:x}", ts as i64),
        log_index: 0.0,
        log_index_raw: json!(0),
        price_outlier: json!(false),
        platform: "fourmeme".into(),
        quote_token: None,
        vt: None,
        block_time: None,
    }
}

fn meta_map() -> TokenMetaMap {
    let mut m = TokenMetaMap::new();
    let row = json!({
        "createdAtSec": 1_700_000_000,
        "totalSupply": 1_000_000.0,
        "symbol": "TST",
        "creator": "0xcreator",
        "platform": "fourmeme",
    });
    m.set("0xt".to_string(), js_json::parse_json(&row.to_string()).unwrap());
    m
}

fn config() -> ReplayConfig {
    ReplayConfig {
        experiment_id: "exp-t5".into(),
        initial_balance: 100.0,
        platforms: vec!["fourmeme".into()],
        source_experiment_id: None,
        window_start_ms: Some(0.0),
        window_end_ms: Some(1_000_000.0),
        tick_build_skip: true,
        dust_tick_gate: false,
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
        engine_id: Some("bt-t5".into()),
        processed_data_points: 0,
        graduation_trace_token_meta_key_order: None,
    }
}

fn engine_with_legs(buy_leg: serde_json::Value, sell: serde_json::Value) -> StrategyEngine {
    let legs = vec![JsVal::from_json_value(&buy_leg), JsVal::from_json_value(&sell)];
    let mut eng = StrategyEngine::new();
    eng.load_strategies(&legs, None, None, None).unwrap();
    eng
}

fn base_init(buy_leg: serde_json::Value) -> RuntimeInit {
    base_init_legs(buy_leg, json!({
        "id": "sell_1", "name": "Sell", "action": "sell", "priority": 1,
        "condition": "profitPercent > 100", "bypassDebounce": true
    }))
}

fn base_init_legs(buy_leg: serde_json::Value, sell_leg: serde_json::Value) -> RuntimeInit {
    RuntimeInit {
        experiment_id: "exp-t5".into(),
        initial_balance: 100.0,
        trade_amount: 0.1,
        per_card_bnb: None,
        write_normal_signals: false,
        signal_gate_real: false,
        unified_gate_layer: false,
        pack_cheat_check: false,
        pack_act_front: false,
        pack_buy_point: false,
        pack_factor_check: false,
        pack_point_type: false,
        ws_cfg_raw: json!({}),
        tpa_gate: json!({}),
        tpa_load_active: false,
        factor_sell_filter: None,
        stop_loss: ParsedStopLoss { price_pct: None, time_sec: None, scan_interval_ms: None },
        sell_hard_exits_enabled: true,
        burst_cooldown: false,
        burst_cooldown_config: None,
        stalled_sell_leg_scan_enabled: false,
        stalled_scan_after_sec: 45.0,
        max_sell_debounce_ms: 3500.0,
        premise_enabled: false,
        premise_fail_exit_active: false,
        cum_loss_lock_pct: None,
        strategy_engine: engine_with_legs(buy_leg, sell_leg),
        buy_trigger_keys: None,
        trigger_cheap_keys: None,
        sg_excluded_ids: None,
        point_type_active_by_id: None,
        point_type_card_quota: None,
        sell_point_type_active_by_id: Default::default(),
        sell_point_type_policy_by_id: None,
        premise_by_type: Vec::new(),
        premise_leg_ids: Default::default(),
    }
}

fn run_engine(init: RuntimeInit, ticks: Vec<ReplayTick>) -> (Arc<Mutex<richer_backtest::backtest_io::MemoryWriteStore>>, richer_backtest::replay::ReplayRunOutcome) {
    run_engine_fa(init, ticks, SimpleFa::new())
}

fn run_engine_fa(init: RuntimeInit, ticks: Vec<ReplayTick>, fa: SimpleFa) -> (Arc<Mutex<richer_backtest::backtest_io::MemoryWriteStore>>, richer_backtest::replay::ReplayRunOutcome) {
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let ids = Arc::new(SeqIds::new());
    let logger = Arc::new(RecordingLogger::new());
    let sink = BufferedReplaySink::new(
        "exp-t5",
        clock.clone(),
        logger.clone(),
        Arc::new(NoopSleeper),
        true,
    );
    let store = sink.store.clone();
    let rt = BacktestRuntime::new(init, clock.clone(), ids.clone()).unwrap();
    let mut eng = ReplayEngine::new(
        config(),
        clock,
        logger,
        ticks,
        meta_map(),
        Vec::new(),
        Box::new(fa),
        Box::new(NoopHooks),
        Box::new(sink),
    )
    .unwrap();
    eng.set_runtime(Box::new(rt));
    let outcome = eng.run();
    (store, outcome)
}

#[test]
fn u3_pure_condition_buy_and_force_sell_full_flow() {
    let buy = json!({
        "id": "buy_1", "name": "BuyA", "action": "buy", "priority": 1, "condition": "currentPrice > 0"
    });
    let init = base_init(buy);
    let (store, outcome) = run_engine(init, vec![tick("0xt", 1_700_000_000_000.0)]);
    assert!(outcome.completed, "{:?}", outcome.error);
    assert_eq!(outcome.metrics.total_signals, 2, "buy + force sell signal rows");
    assert_eq!(outcome.metrics.executed_signals, 2);
    let g = store.lock().unwrap();
    let signals: Vec<_> = g.rows_for("strategy_signals");
    let trades: Vec<_> = g.rows_for("trades");
    assert_eq!(signals.len(), 2, "rows={:?}", g.inserts);
    assert_eq!(trades.len(), 2);
    let buy_sig = signals.iter().find(|r| r["action"] == "buy").unwrap();
    assert_eq!(buy_sig["signal_type"], "BUY");
    assert_eq!(buy_sig["confidence"].as_f64(), Some(80.0));
    assert_eq!(buy_sig["reason"], "BuyA");
    assert_eq!(buy_sig["metadata"]["price"].as_f64(), Some(0.5));
    assert_eq!(buy_sig["metadata"]["strategyId"], "buy_1");
    assert_eq!(buy_sig["metadata"]["strategyName"], "BuyA");
    assert!(buy_sig["metadata"]["trendFactors"].is_object());
    let buy_trade = trades.iter().find(|r| r["trade_direction"] == "buy").unwrap();
    assert_eq!(buy_trade["input_amount"], "0.1");
    assert_eq!(buy_trade["output_amount"], "0.2");
    assert_eq!(buy_trade["unit_price"], "0.5");
    assert_eq!(buy_trade["trade_status"], "success");
    assert_eq!(buy_trade["metadata"]["factors"]["trendFactors"]["currentPrice"].as_f64(), Some(0.5));
    // pure-condition default projection merged into pending insert metadata
    assert_eq!(
        buy_sig["metadata"]["preBuyCheckResult"]["reason"],
        "跳过购买前检查",
        "metadata={}",
        buy_sig["metadata"]
    );
    assert_eq!(buy_sig["metadata"]["preBuyCheckResult"]["canBuy"], true);
    assert_eq!(buy_sig["metadata"]["execution_status"], "executed");
    assert_eq!(buy_sig["metadata"]["narrativeCall"], serde_json::Value::Null);
    assert_eq!(buy_sig["metadata"]["gmgnCheck"], serde_json::Value::Null);
    // force sell signal metadata
    let force_sig = signals.iter().find(|r| r["action"] == "sell").unwrap();
    assert_eq!(force_sig["reason"], "回放结束强平");
    assert_eq!(force_sig["metadata"]["strategyId"], "force_sell");
    let sell_trade = trades.iter().find(|r| r["trade_direction"] == "sell").unwrap();
    assert_eq!(sell_trade["input_amount"], "0.2");
    assert_eq!(sell_trade["output_amount"], "0.1");
    let token_rows = g.rows_for("experiment_tokens");
    assert_eq!(token_rows.len(), 1);
}

#[test]
fn skip_normal_signal_write_default_records_trigger_without_insert() {
    let buy = json!({
        "id": "buy_gate", "name": "GateBuy", "action": "buy", "priority": 1,
        "condition": "currentPrice > 0", "signalGate": {"maxTriggers": 1}
    });
    let mut init = base_init(buy);
    init.signal_gate_real = true;
    init.pack_point_type = true;
    init.write_normal_signals = false;
    let (store, outcome) = run_engine(init, vec![tick("0xt", 1_700_000_000_000.0)]);
    assert!(outcome.completed, "{:?}", outcome.error);
    let g = store.lock().unwrap();
    assert!(g.rows_for("strategy_signals").is_empty(), "normal default must skip signal insert");
    assert!(g.rows_for("trades").is_empty(), "normal branch must not execute buy");
    assert_eq!(outcome.metrics.total_signals, 1, "totalSignals still increments");
}

#[test]
fn u1_unified_gate_services_constructed_and_invoked() {
    let buy = json!({
        "id": "buy_gate", "name": "GateBuy", "action": "buy", "priority": 1,
        "condition": "currentPrice > 0", "signalGate": {"maxTriggers": 1}
    });
    let mut init = base_init(buy);
    init.signal_gate_real = true;
    init.unified_gate_layer = true;
    init.pack_cheat_check = true;
    init.pack_act_front = true;
    init.pack_buy_point = true;
    init.pack_factor_check = true;
    init.pack_point_type = false;
    init.ws_cfg_raw = json!({
        "cheatCheck": {"enabled": true},
        "buyPointCheck": {"enabled": true, "minTicks": 1}
    });
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let ids = Arc::new(SeqIds::new());
    let rt = BacktestRuntime::new(init, clock.clone(), ids).unwrap();
    assert!(rt.has_gate_services(), "U1 + signalGateReal must construct unified v2 services");
    assert!(rt.has_tpa_service(), "U1 signalGateReal must construct real TpaGateService");
    // Run through engine with buffer enabled to inspect gate metadata updates.
    let logger = Arc::new(RecordingLogger::new());
    let sink = BufferedReplaySink::new(
        "exp-t5",
        clock.clone(),
        logger.clone(),
        Arc::new(NoopSleeper),
        true,
    );
    let store = sink.store.clone();
    let mut eng = ReplayEngine::new(
        ReplayConfig {
            write_buffer_enabled: true,
            ..config()
        },
        clock,
        logger,
        vec![tick("0xt", 1_700_000_000_000.0)],
        meta_map(),
        Vec::new(),
        Box::new(SimpleFa::new()),
        Box::new(NoopHooks),
        Box::new(sink),
    )
    .unwrap();
    eng.set_runtime(Box::new(rt));
    let outcome = eng.run();
    assert!(outcome.completed, "{:?}", outcome.error);
    let g = store.lock().unwrap();
    assert!(g.rows_for("strategy_signals").len() >= 1);
    // Gate layer metadata update merged into signal row metadata (gateLayer/factorCheck).
    let sig = g.rows_for("strategy_signals")[0];
    assert!(
        sig["metadata"].get("gateLayer").is_some() || sig["metadata"].get("factorCheck").is_some(),
        "signal metadata={}",
        sig["metadata"]
    );
}


fn buy_pure() -> serde_json::Value {
    json!({"id": "buy_1", "name": "BuyA", "action": "buy", "priority": 1, "condition": "currentPrice > 0"})
}

#[test]
fn t6_immediate_sell_bypass_metadata_and_execution() {
    let sell = json!({
        "id": "sell_1", "name": "SellA", "action": "sell", "priority": 1,
        "condition": "currentPrice > 0", "bypassDebounce": true
    });
    let init = base_init_legs(buy_pure(), sell);
    let base = 1_700_000_000_000.0;
    let (store, outcome) = run_engine(init, vec![tick("0xt", base), tick("0xt", base + 500.0)]);
    assert!(outcome.completed, "{:?}", outcome.error);
    assert_eq!(outcome.metrics.total_signals, 2);
    assert_eq!(outcome.metrics.executed_signals, 2);
    let g = store.lock().unwrap();
    let signals: Vec<_> = g.rows_for("strategy_signals");
    let trades: Vec<_> = g.rows_for("trades");
    assert_eq!(signals.len(), 2, "inserts={:?}", g.inserts);
    assert_eq!(trades.len(), 2);
    let sell_sig = signals.iter().find(|r| r["action"] == "sell").unwrap();
    assert_eq!(sell_sig["reason"], "SellA");
    assert_eq!(sell_sig["confidence"].as_f64(), Some(80.0));
    assert_eq!(sell_sig["metadata"]["buyPrice"].as_f64(), Some(0.5));
    assert_eq!(sell_sig["metadata"]["profitPercent"].as_f64(), Some(0.0));
    assert_eq!(sell_sig["metadata"]["sellDebounce"]["mode"], "bypass");
    assert_eq!(sell_sig["metadata"]["execution_status"], "executed");
    assert!(sell_sig["metadata"]["holdDuration"].is_number());
    assert!(sell_sig["metadata"]["trendFactors"].is_object());
    let sell_trade = trades.iter().find(|r| r["trade_direction"] == "sell").unwrap();
    assert_eq!(sell_trade["input_amount"], "0.2");
    assert_eq!(sell_trade["output_amount"], "0.1");
    assert_eq!(sell_trade["metadata"]["sellPercentage"].as_f64(), Some(1.0));
    assert_eq!(sell_trade["metadata"]["buyPrice"].as_f64(), Some(0.5));
}

#[test]
fn t6_sell_confirm_window_fires_after_debounce_and_traces() {
    let sell = json!({
        "id": "sell_w", "name": "SellW", "action": "sell", "priority": 1,
        "condition": "currentPrice > 0",
        "sellDebounce": {"debounceMs": 1000, "minTicks": 0, "maxWaitMs": 5000}
    });
    let init = base_init_legs(buy_pure(), sell);
    let base = 1_700_000_000_000.0;
    let (store, outcome) = run_engine(
        init,
        vec![
            tick("0xt", base),
            tick("0xt", base + 500.0),
            tick("0xt", base + 1600.0),
        ],
    );
    assert!(outcome.completed, "{:?}", outcome.error);
    let g = store.lock().unwrap();
    let signals: Vec<_> = g.rows_for("strategy_signals");
    assert_eq!(signals.len(), 2, "signals={:?}", signals);
    let sell_sig = signals.iter().find(|r| r["action"] == "sell").unwrap();
    assert_eq!(sell_sig["reason"], "SellW");
    let sd = &sell_sig["metadata"]["sellDebounce"];
    assert_eq!(sd["mode"], "window");
    assert_eq!(sd["debounceMs"].as_f64(), Some(1000.0));
    assert_eq!(sd["minTicks"].as_f64(), Some(0.0));
    assert_eq!(sd["maxWaitMs"].as_f64(), Some(5000.0));
    assert!(sd["waitMs"].as_f64().unwrap() >= 0.0);
    assert_eq!(g.rows_for("trades").len(), 2);
}

#[test]
fn t5_fp_retry_expired_and_condition_flip_skip() {
    use richer_backtest::replay::{LoopRuntime, ReplayCtx, ReplayState};
    use richer_core::buy_signal_throttle::BuySignalThrottle;
    use richer_core::sell_confirm_debouncer::{DebounceMode, SellConfirmDebouncer};
    let buy = json!({
        "id": "buy_fp", "name": "GateBuy", "action": "buy", "priority": 1,
        "condition": "currentPrice > 0", "signalGate": {"maxTriggers": 1, "fpRetry": 2}
    });
    let mut init = base_init(buy);
    init.signal_gate_real = true;
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let ids = Arc::new(SeqIds::new());
    let mut rt = BacktestRuntime::new(init, clock.clone(), ids).unwrap();
    assert!(rt.fp_retry_register("0xt", "buy_fp", "sig-fp", 2.0, 1000.0, "GateBuy"));

    let cfg = config();
    let meta = meta_map();
    let logger = RecordingLogger::new();
    let mut sk = BufferedReplaySink::new(
        "exp-t5",
        clock.clone(),
        Arc::new(RecordingLogger::new()),
        Arc::new(NoopSleeper),
        true,
    );
    let store = sk.store.clone();
    let mut throttle = BuySignalThrottle::new(Some(0.0), Some(0.0), Some(0.0));
    let mut debouncer = SellConfirmDebouncer::new(Some(0.0), 0.0, 0.0, DebounceMode::Virtual);
    let mut state = ReplayState::new(100.0, clock.clone());
    state.add_pool_token(&json!({"token":"0xt","chain":"bsc","symbol":"TST","platform":"fourmeme","created_at":1700000000}));
    let token = state.get_pool_token("0xt", Some("bsc")).unwrap().clone();
    let mut fa = SimpleFa::new();
    let mut ctx = ReplayCtx {
        fa: &mut fa,
        sink: &mut sk,
        clock: &*clock,
        config: &cfg,
        token_meta: &meta,
        logger: &logger,
        buy_signal_throttle: &mut throttle,
        sell_confirm_debouncer: &mut debouncer,
        ticks: &[],
        loop_count: 1,
    };
    // spacing 200ms: not due at 1050; due at 1200
    assert!(!rt.fp_retry_due("0xt", 1050.0, &mut ctx, &mut state));
    assert!(rt.fp_retry_due("0xt", 1200.0, &mut ctx, &mut state));
    // condition flips false (currentPrice<=0) -> skip without burning budget
    let mut fm = FactorMap::new();
    fm.insert_number("currentPrice", 0.0);
    let tick0 = tick("0xt", 1_200_000.0);
    let handled = rt.try_fp_retry("0xt", &token, Some(&fm), &tick0, 1200.0, &mut ctx, &mut state);
    assert!(handled);
    ctx.sink.flush("exp-t5").unwrap();
    // F4: skip tick writes NO fpRetry metadata (skeleton preserved; skips only
    // surfaced on later attempt/exhausted/expired update).
    let updates: Vec<_> = store.lock().unwrap().signal_updates.clone();
    assert!(updates.is_empty(), "unexpected updates: {:?}", updates);
    // pending retained after skip (skip does not burn budget)
    // expiry > 30s after registration (1000 + 30000 => 31001)
    assert!(rt.fp_retry_due("0xt", 31_001.0, &mut ctx, &mut state));
    let tick1 = tick("0xt", 31_001_000.0);
    rt.try_fp_retry("0xt", &token, Some(&fm), &tick1, 31_001.0, &mut ctx, &mut state);
    ctx.sink.flush("exp-t5").unwrap();
    let updates: Vec<_> = store.lock().unwrap().signal_updates.clone();
    let last = updates.last().unwrap();
    assert_eq!(last.1["metadata"]["fpRetry"]["expired"], true);
    assert_eq!(last.1["metadata"]["fpRetry"]["budget"].as_f64(), Some(2.0));
    assert!(!rt.fp_retry_due("0xt", 32_000.0, &mut ctx, &mut state));
    let _ = logger;
}

#[test]
fn t6_stop_loss_hard_exit_blocks_strategy_sell() {
    let sell = json!({
        "id": "sell_1", "name": "SellA", "action": "sell", "priority": 1,
        "condition": "currentPrice > 100", "bypassDebounce": true
    });
    let mut init = base_init_legs(buy_pure(), sell);
    init.stop_loss = ParsedStopLoss { price_pct: Some(-30.0), time_sec: None, scan_interval_ms: None };
    let mut fa = SimpleFa::new();
    fa.factors.insert_number("profitPercent", -50.0);
    let base = 1_700_000_000_000.0;
    let (store, outcome) = run_engine_fa(
        init,
        vec![tick("0xt", base), tick("0xt", base + 500.0)],
        fa,
    );
    assert!(outcome.completed, "{:?}", outcome.error);
    let g = store.lock().unwrap();
    let signals: Vec<_> = g.rows_for("strategy_signals");
    let sell_sig = signals.iter().find(|r| r["action"] == "sell").unwrap();
    assert!(
        sell_sig["reason"].as_str().unwrap().starts_with("止损-价格跌破成本线"),
        "reason={}",
        sell_sig["reason"]
    );
    assert_eq!(sell_sig["metadata"]["strategyId"], "stopLossPrice");
    assert_eq!(g.rows_for("trades").len(), 2);
}


fn premise_init(confirm_gate: bool) -> RuntimeInit {
    let mut init = base_init(buy_pure());
    init.premise_enabled = true;
    init.premise_fail_exit_active = true;
    init.premise_by_type = vec![(
        "early".to_string(),
        richer_strategy::strategy::NormalizedPremise {
            confirm_type_id: "confirm".to_string(),
            timeout_ms: 1000.0,
            confirm_gate,
            confirm_condition: Some("currentPrice > 0".to_string()),
        },
    )];
    init
}

fn premise_fa(since: f64, timeout: f64) -> SimpleFa {
    let mut fa = SimpleFa::new();
    fa.premise = Some(richer_fa::types::EntryPremise {
        confirm_type_id: "confirm".into(),
        since_ms: since,
        timeout_ms: timeout,
        confirm_gate: false,
        confirm_condition: Some("currentPrice > 0".into()),
        failed: false,
        confirmed: false,
        confirmed_at_ms: None,
        checking: false,
    });
    fa
}

fn run_premise_observe(
    rt: &mut BacktestRuntime,
    fa: &mut SimpleFa,
    now_ts: f64,
) -> PremiseVerdict {
    use richer_backtest::replay::{LoopRuntime, ReplayCtx, ReplayState};
    use richer_core::buy_signal_throttle::BuySignalThrottle;
    use richer_core::sell_confirm_debouncer::{DebounceMode, SellConfirmDebouncer};
    let clock: Arc<dyn Clock> = Arc::new(AllClock(1_700_000_000_000));
    let cfg = config();
    let meta = meta_map();
    let logger = RecordingLogger::new();
    let mut sink = BufferedReplaySink::new(
        "exp-t5",
        clock.clone(),
        Arc::new(RecordingLogger::new()),
        Arc::new(NoopSleeper),
        false,
    );
    let mut throttle = BuySignalThrottle::new(Some(0.0), Some(0.0), Some(0.0));
    let mut debouncer = SellConfirmDebouncer::new(Some(0.0), 0.0, 0.0, DebounceMode::Virtual);
    let mut state = ReplayState::new(100.0, clock.clone());
    let factors = fa.factors.clone();
    let mut ctx = ReplayCtx {
        fa,
        sink: &mut sink,
        clock: &*clock,
        config: &cfg,
        token_meta: &meta,
        logger: &logger,
        buy_signal_throttle: &mut throttle,
        sell_confirm_debouncer: &mut debouncer,
        ticks: &[],
        loop_count: 1,
    };
    rt.premise_observe("0xt", &factors, now_ts, &mut ctx, &mut state)
}

#[test]
fn t5_premise_observe_confirm_and_timeout() {
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let ids = Arc::new(SeqIds::new());
    let init = premise_init(false);
    let mut rt = BacktestRuntime::new(init, clock, ids).unwrap();
    let mut fa = premise_fa(1000.0, 1000.0);
    let v = run_premise_observe(&mut rt, &mut fa, 1500.0);
    assert_eq!(v, PremiseVerdict::Confirmed);
    assert!(fa.premise.as_ref().unwrap().confirmed);
    assert!(fa.marks.iter().any(|m| m.contains("premise_confirmed")));

    let clock2 = Arc::new(AllClock(1_700_000_000_000));
    let ids2 = Arc::new(SeqIds::new());
    let init2 = premise_init(false);
    let mut rt2 = BacktestRuntime::new(init2, clock2, ids2).unwrap();
    let mut fa2 = premise_fa(1000.0, 1000.0);
    fa2.premise.as_mut().unwrap().confirm_condition = Some("currentPrice > 100".into());
    let v2 = run_premise_observe(&mut rt2, &mut fa2, 2001.0);
    assert_eq!(v2, PremiseVerdict::Due);
    // R1: timeout `due` does NOT latch failed=true; condition recovering can still confirm.
    assert!(!fa2.premise.as_ref().unwrap().failed);
    assert!(!fa2.premise.as_ref().unwrap().confirmed);
    fa2.premise.as_mut().unwrap().confirm_condition = Some("currentPrice > 0".into());
    let v3 = run_premise_observe(&mut rt2, &mut fa2, 2002.0);
    assert_eq!(v3, PremiseVerdict::Confirmed);
    assert!(fa2.premise.as_ref().unwrap().confirmed);
}

#[test]
fn t5_b1_token_create_time_seconds_and_force_metadata() {
    let (store, outcome) = run_engine(base_init(buy_pure()), vec![tick("0xt", 1_700_000_000_000.0)]);
    assert!(outcome.completed, "{:?}", outcome.error);
    let g = store.lock().unwrap();
    let buy_sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|r| r["action"] == "buy")
        .unwrap();
    assert_eq!(buy_sig["metadata"]["tokenCreateTime"].as_f64(), Some(1_700_000_000.0));
    let force_trade = g
        .rows_for("trades")
        .into_iter()
        .find(|r| r["trade_direction"] == "sell")
        .unwrap();
    assert!(force_trade["metadata"].get("loopCount").is_none(), "{}", force_trade["metadata"]);
}

#[test]
fn t5_b4_zero_amount_no_metrics_or_error_log() {
    let mut init = base_init(buy_pure());
    init.initial_balance = 0.0;
    let base = 1_700_000_000_000.0;
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let ids = Arc::new(SeqIds::new());
    let logger = Arc::new(RecordingLogger::new());
    let sink = BufferedReplaySink::new(
        "exp-t5",
        clock.clone(),
        logger.clone(),
        Arc::new(NoopSleeper),
        true,
    );
    let store = sink.store.clone();
    let rt = BacktestRuntime::new(init, clock.clone(), ids.clone()).unwrap();
    let mut eng = ReplayEngine::new(
        ReplayConfig { experiment_id: "exp-t5".into(), write_buffer_enabled: true, ..config() },
        clock,
        logger.clone(),
        vec![tick("0xt", base), tick("0xt", base + 500.0)],
        meta_map(),
        Vec::new(),
        Box::new(SimpleFa::new()),
        Box::new(NoopHooks),
        Box::new(sink),
    )
    .unwrap();
    eng.set_runtime(Box::new(rt));
    let outcome = eng.run();
    assert!(outcome.completed, "{:?}", outcome.error);
    assert_eq!(outcome.metrics.total_trades, 0);
    assert_eq!(outcome.metrics.failed_trades, 0);
    let msgs: Vec<String> = logger.messages().into_iter().map(|(_, m)| m).collect();
    assert!(!msgs.iter().any(|m| m.contains("买入失败(回放)")), "{:?}", msgs);
    let g = store.lock().unwrap();
    let buy_sig = g.rows_for("strategy_signals")[0];
    assert_eq!(buy_sig["metadata"]["execution_status"], "failed");
    assert_eq!(buy_sig["metadata"]["tradeResult"]["success"], false);
    assert_eq!(buy_sig["metadata"]["tradeResult"]["reason"], "余额不足或计算金额为0");
    assert!(buy_sig["metadata"]["tradeResult"].get("message").is_none());
    assert!(buy_sig["metadata"].get("execution_reason").is_none());
    assert!(buy_sig["metadata"].get("execution_error").is_none());
}

#[test]
fn t6_time_stop_rounding_and_exit_kind_other() {
    let sell = json!({
        "id": "sell_1", "name": "SellA", "action": "sell", "priority": 1,
        "condition": "currentPrice > 100", "bypassDebounce": true
    });
    let mut init = base_init_legs(buy_pure(), sell);
    init.stop_loss = ParsedStopLoss { price_pct: None, time_sec: Some(90.0), scan_interval_ms: None };
    let mut fa = SimpleFa::new();
    fa.factors.insert_number("profitPercent", 0.0);
    fa.factors.insert_number("realHoldDuration", 100.0);
    let base = 1_700_000_000_000.0;
    let (store, outcome) = run_engine_fa(init, vec![tick("0xt", base), tick("0xt", base + 500.0)], fa);
    assert!(outcome.completed, "{:?}", outcome.error);
    let g = store.lock().unwrap();
    let sell_sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|r| r["action"] == "sell")
        .unwrap();
    assert_eq!(sell_sig["reason"], "止损-持有超时仍亏损(2min)");
}


#[test]
fn t6_b11_burst_cooldown_reason_desc_and_metadata() {
    let mut init = base_init(buy_pure());
    let cfg_bc = richer_core::fa_shared_constants::BURST_COOLDOWN_DEFAULTS;
    init.burst_cooldown = true;
    init.burst_cooldown_config = Some(cfg_bc);
    let base = 1_700_000_000_000.0;
    let mut fa = SimpleFa::new();
    fa.burst_view = Some(richer_core::fa_pure_monitors::BurstCooldownView {
        t0_ms: base,
        crew_size: 3,
        crew_bnb: 1.0,
        w1_bnb: 0.0,
        w2_bnb: 0.0,
        w2_so_far_bnb: 0.0,
        last_abs1_ms: None,
        last_abs2_ms: None,
    });
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let ids = Arc::new(SeqIds::new());
    let logger = Arc::new(RecordingLogger::new());
    let sink = BufferedReplaySink::new(
        "exp-t5",
        clock.clone(),
        logger.clone(),
        Arc::new(NoopSleeper),
        true,
    );
    let store = sink.store.clone();
    let rt = BacktestRuntime::new(init, clock.clone(), ids.clone()).unwrap();
    let mut eng = ReplayEngine::new(
        ReplayConfig {
            experiment_id: "exp-t5".into(),
            burst_cooldown_enabled: true,
            write_buffer_enabled: true,
            ..config()
        },
        clock,
        logger,
        vec![
            tick("0xt", base),
            tick("0xt", base + 500.0),
            tick("0xt", base + 16_000.0),
        ],
        meta_map(),
        Vec::new(),
        Box::new(fa),
        Box::new(NoopHooks),
        Box::new(sink),
    )
    .unwrap();
    eng.set_runtime(Box::new(rt));
    let outcome = eng.run();
    assert!(outcome.completed, "{:?}", outcome.error);
    let g = store.lock().unwrap();
    let sell_sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|r| r["action"] == "sell")
        .unwrap();
    assert_eq!(sell_sig["reason"], "burst承接冷盘(15s承接0<0.1B)");
    // R5: JS _emitSellSignal metadata whitelist does NOT include
    // burstCooldownInfo (it lives only on the strategy object).
    assert!(sell_sig["metadata"].get("burstCooldownInfo").is_none());
}


#[test]
fn t6_card_sizing_cooldown_partial_then_full() {
    let buy = json!({
        "id": "buy_1", "name": "BuyA", "action": "buy", "priority": 1,
        "condition": "currentPrice > 0", "cards": 4
    });
    let sell = json!({
        "id": "sell_cards", "name": "SellCards", "action": "sell", "priority": 1,
        "condition": "currentPrice > 0", "bypassDebounce": true,
        "cards": 2, "cooldownSec": 10
    });
    let mut init = base_init_legs(buy, sell);
    init.per_card_bnb = Some(0.05);
    let base = 1_700_000_000_000.0;
    let (store, outcome) = run_engine(
        init,
        vec![
            tick("0xt", base),
            tick("0xt", base + 500.0),   // buy fire, first sell (2/4 cards)
            tick("0xt", base + 2_500.0), // cooldown: sell leg skipped
            tick("0xt", base + 12_000.0),// cooldown over: full close remaining 2/2 cards
        ],
    );
    assert!(outcome.completed, "{:?}", outcome.error);
    let g = store.lock().unwrap();
    let sell_trades: Vec<_> = g
        .rows_for("trades")
        .into_iter()
        .filter(|r| r["trade_direction"] == "sell")
        .collect();
    // partial sell + full close remaining (no force sell because position closed)
    assert_eq!(sell_trades.len(), 2, "trades={:?}", g.rows_for("trades"));
    let ct1 = &sell_trades[0]["metadata"]["cardTrade"];
    assert_eq!(ct1["cards"].as_f64(), Some(2.0));
    assert_eq!(ct1["before"].as_f64(), Some(4.0));
    assert_eq!(ct1["after"].as_f64(), Some(2.0));
    assert_eq!(sell_trades[0]["metadata"]["sellPercentage"].as_f64(), Some(0.5));
    let ct2 = &sell_trades[1]["metadata"]["cardTrade"];
    assert_eq!(ct2["cards"].as_f64(), Some(2.0));
    assert_eq!(ct2["before"].as_f64(), Some(2.0));
    assert_eq!(ct2["after"].as_f64(), Some(0.0));
    assert_eq!(sell_trades[1]["metadata"]["sellPercentage"].as_f64(), Some(1.0));
    // only one sell signal per actual execution (cooldown tick suppressed)
    let sell_sigs: Vec<_> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|r| r["action"] == "sell")
        .collect();
    assert_eq!(sell_sigs.len(), 2);
}

// ───────────────────────────── N1/N3: RuntimeTpaPort preload + index log ─────────────────────────────

struct ChunkedTpaSource {
    fail_first: bool,
    calls: usize,
}

impl richer_backtest::init::TpaProfileSource for ChunkedTpaSource {
    fn load_token_profiles(
        &mut self,
        tokens: &[String],
    ) -> Result<Vec<serde_json::Value>, String> {
        self.calls += 1;
        if self.fail_first && self.calls == 1 {
            return Err("chunk boom".to_string());
        }
        Ok(tokens
            .iter()
            .map(|t| json!({"token_address": t, "category": "normal"}))
            .collect())
    }
}

#[test]
fn n1_tpa_preload_chunk_error_warns_and_continues_and_n3_log_uses_patched_count() {
    let buy = json!({
        "id": "buy_gate", "name": "GateBuy", "action": "buy", "priority": 1,
        "condition": "currentPrice > 0", "signalGate": {"maxTriggers": 1}
    });
    let mut init = base_init(buy);
    init.signal_gate_real = true;
    init.unified_gate_layer = true;
    init.pack_cheat_check = true;
    init.pack_act_front = true;
    init.pack_buy_point = true;
    init.pack_factor_check = true;
    init.pack_point_type = false;
    init.ws_cfg_raw = json!({
        "cheatCheck": {"enabled": true},
        "buyPointCheck": {"enabled": true, "minTicks": 1}
    });
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let ids = Arc::new(SeqIds::new());
    let mut rt = BacktestRuntime::new(init, clock, ids).unwrap();
    assert!(rt.has_tpa_service(), "TPA service required for port preload test");
    let logger = RecordingLogger::new();
    let mut port = richer_backtest::prod::RuntimeTpaPort {
        runtime: &mut rt,
        logger: &logger,
        experiment_id: Some("exp-t5"),
    };
    let tokens: Vec<String> = (0..150).map(|i| format!("0xt{:03}", i)).collect();
    let mut source = ChunkedTpaSource { fail_first: true, calls: 0 };
    let out = richer_backtest::init::TpaGatePort::preload_token_profiles(
        &mut port,
        &tokens,
        &mut source,
    )
    .expect("chunk failure must be warn fail-open, not Err");
    assert_eq!(source.calls, 2, "two 100-token chunks attempted");
    assert_eq!(out.token_count, 150);
    assert_eq!(out.cache_count, 50, "failed first chunk must not write cache; second chunk cached");
    let messages: Vec<String> = logger.messages().into_iter().map(|(_, m)| m).collect();
    assert!(
        messages
            .iter()
            .any(|m| m == "token_profiles 批量查询失败（100 token）: chunk boom"),
        "{:?}",
        messages
    );

    // N3: index log uses patched_block_time from ensure_ticks_block_time.
    let ticks = vec![tick("0xt001", 1.0), tick("0xt002", 2.0)];
    let out_idx = richer_backtest::init::TpaGatePort::set_wallet_ticks_index(
        &mut port,
        &ticks,
        1,
    )
    .unwrap();
    assert!(
        out_idx.log.contains("补 block_time 1 笔"),
        "log={}",
        out_idx.log
    );
}

// ───────────────────────────── QA N-2: multi-chunk cumulative cache ─────────────────────────────

struct PlannedTpaSource {
    fail_calls: Vec<usize>,
    calls: usize,
    chunk_sizes: Vec<usize>,
    tokens_seen: Vec<Vec<String>>,
}

impl PlannedTpaSource {
    fn new(fail_calls: &[usize]) -> Self {
        Self {
            fail_calls: fail_calls.to_vec(),
            calls: 0,
            chunk_sizes: Vec::new(),
            tokens_seen: Vec::new(),
        }
    }
}

impl richer_backtest::init::TpaProfileSource for PlannedTpaSource {
    fn load_token_profiles(
        &mut self,
        tokens: &[String],
    ) -> Result<Vec<serde_json::Value>, String> {
        self.calls += 1;
        self.chunk_sizes.push(tokens.len());
        self.tokens_seen.push(tokens.to_vec());
        if self.fail_calls.contains(&self.calls) {
            return Err(format!("chunk boom {}", self.calls));
        }
        Ok(tokens
            .iter()
            .map(|t| json!({"token_address": t, "category": "normal"}))
            .collect())
    }
}

fn tpa_runtime_for_preload() -> (BacktestRuntime, RecordingLogger) {
    let buy = json!({
        "id": "buy_gate", "name": "GateBuy", "action": "buy", "priority": 1,
        "condition": "currentPrice > 0", "signalGate": {"maxTriggers": 1}
    });
    let mut init = base_init(buy);
    init.signal_gate_real = true;
    init.unified_gate_layer = true;
    init.pack_cheat_check = true;
    init.pack_act_front = true;
    init.pack_buy_point = true;
    init.pack_factor_check = true;
    init.pack_point_type = false;
    init.ws_cfg_raw = json!({
        "cheatCheck": {"enabled": true},
        "buyPointCheck": {"enabled": true, "minTicks": 1}
    });
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let ids = Arc::new(SeqIds::new());
    let rt = BacktestRuntime::new(init, clock, ids).unwrap();
    assert!(rt.has_tpa_service(), "TPA service required for port preload test");
    (rt, RecordingLogger::new())
}

fn log_messages(logger: &RecordingLogger) -> Vec<String> {
    logger.messages().into_iter().map(|(_, m)| m).collect()
}

#[test]
fn n2_tpa_preload_multi_success_chunks_cumulative_cache_and_logs() {
    let tokens250: Vec<String> = (0..250).map(|i| format!("0xt{:03}", i)).collect();

    // (a) 250 tokens / 3 chunks, all succeed: cache must be the cumulative
    // cache size (250), never the sum of per-chunk sizes (100+200+250=550).
    let (mut rt, logger) = tpa_runtime_for_preload();
    let mut port = richer_backtest::prod::RuntimeTpaPort {
        runtime: &mut rt,
        logger: &logger,
        experiment_id: Some("exp-n2-all-ok"),
    };
    let mut src = PlannedTpaSource::new(&[]);
    let out = richer_backtest::init::TpaGatePort::preload_token_profiles(
        &mut port,
        &tokens250,
        &mut src,
    )
    .expect("all-success preload");
    assert_eq!(src.calls, 3, "250 tokens => 100 + 100 + 50 chunks");
    assert_eq!(src.chunk_sizes, vec![100, 100, 50]);
    assert_eq!(out.token_count, 250);
    assert_eq!(
        out.cache_count, 250,
        "3 successful chunks must report cumulative cache 250 (not 100+200+250)"
    );
    let msgs = log_messages(&logger);
    assert_eq!(
        msgs.iter().filter(|m| m.contains("token_profiles 批量查询失败")).count(),
        0,
        "{:?}",
        msgs
    );
    assert_eq!(
        msgs.iter().filter(|m| m.as_str() == "TPA 门 token 分类预载: 250 token → cache 250").count(),
        1,
        "{:?}",
        msgs
    );
    assert_eq!(src.tokens_seen[0].first().map(String::as_str), Some("0xt000"));
    assert_eq!(src.tokens_seen[2].last().map(String::as_str), Some("0xt249"));

    // Re-running the same preload: already-cached tokens are skipped, cache
    // stays 250 (must not double count to 500).
    let mut repeat = PlannedTpaSource::new(&[]);
    let out_repeat = richer_backtest::init::TpaGatePort::preload_token_profiles(
        &mut port,
        &tokens250,
        &mut repeat,
    )
    .expect("repeat preload");
    assert_eq!(repeat.calls, 3);
    assert_eq!(out_repeat.cache_count, 250, "already-cached tokens must not be counted twice");
    let msgs = log_messages(&logger);
    assert_eq!(
        msgs.iter().filter(|m| m.as_str() == "TPA 门 token 分类预载: 250 token → cache 250").count(),
        2,
        "{:?}",
        msgs
    );

    // (b) 250 tokens / 3 chunks, middle chunk fails: first+third succeed => cache
    // 150 (not 100+150=250). Failed chunk is skipped with a warning.
    let (mut rt, logger) = tpa_runtime_for_preload();
    let mut port = richer_backtest::prod::RuntimeTpaPort {
        runtime: &mut rt,
        logger: &logger,
        experiment_id: Some("exp-n2-mid-fail"),
    };
    let mut src = PlannedTpaSource::new(&[2]);
    let out = richer_backtest::init::TpaGatePort::preload_token_profiles(
        &mut port,
        &tokens250,
        &mut src,
    )
    .expect("middle chunk failure must warn + skip, not Err");
    assert_eq!(src.calls, 3);
    assert_eq!(src.chunk_sizes, vec![100, 100, 50]);
    assert_eq!(out.token_count, 250);
    assert_eq!(
        out.cache_count, 150,
        "failed middle chunk skipped; 100 + 50 cached => cumulative 150 (not 250)"
    );
    let msgs = log_messages(&logger);
    assert_eq!(
        msgs.iter().filter(|m| m.as_str() == "token_profiles 批量查询失败（100 token）: chunk boom 2").count(),
        1,
        "{:?}",
        msgs
    );
    assert_eq!(
        msgs.iter().filter(|m| m.as_str() == "TPA 门 token 分类预载: 250 token → cache 150").count(),
        1,
        "{:?}",
        msgs
    );
    // Retry: previously cached first/third chunks are skipped; failed middle
    // chunk fails again => cache remains 150.
    let mut retry = PlannedTpaSource::new(&[2]);
    let out_retry = richer_backtest::init::TpaGatePort::preload_token_profiles(
        &mut port,
        &tokens250,
        &mut retry,
    )
    .expect("retry preload");
    assert_eq!(retry.calls, 3);
    assert_eq!(out_retry.cache_count, 150, "partial cache must not double count on retry");

    // (c) 150 tokens / 2 chunks all succeed: cumulative cache 150 (not 250).
    let tokens150: Vec<String> = (0..150).map(|i| format!("0xt{:03}", i)).collect();
    let (mut rt, logger) = tpa_runtime_for_preload();
    let mut port = richer_backtest::prod::RuntimeTpaPort {
        runtime: &mut rt,
        logger: &logger,
        experiment_id: Some("exp-n2-150"),
    };
    let mut src = PlannedTpaSource::new(&[]);
    let out = richer_backtest::init::TpaGatePort::preload_token_profiles(
        &mut port,
        &tokens150,
        &mut src,
    )
    .expect("150-token preload");
    assert_eq!(src.calls, 2);
    assert_eq!(src.chunk_sizes, vec![100, 50]);
    assert_eq!(out.cache_count, 150, "two successful chunks must report 150, not 100+150");
    let msgs = log_messages(&logger);
    assert_eq!(
        msgs.iter().filter(|m| m.as_str() == "TPA 门 token 分类预载: 150 token → cache 150").count(),
        1,
        "{:?}",
        msgs
    );
}
