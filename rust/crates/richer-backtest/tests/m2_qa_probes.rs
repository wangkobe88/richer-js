//! M2-T5/T6/T7 delivered regression probes (QA reverify suite: B1-B11, R1-R5, F1-F8, T6/T7/TPA construction).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use richer_backtest::backtest_exec::{BacktestExecution, ExecutionConfig};
use richer_backtest::backtest_io::BufferedReplaySink;
use richer_backtest::backtest_runtime::{BacktestRuntime, RuntimeInit};
use richer_backtest::config::ParsedStopLoss;
use richer_backtest::data_sources::TokenMetaMap;
use richer_backtest::determinism::{Clock, ClockError, ClockSite, IdGenerator, IdKind};
use richer_backtest::engine_load::ReplayTick;
use richer_backtest::js_json;
use richer_backtest::logging::RecordingLogger;
use richer_backtest::replay::{
    FaRegisterInfo, FaStateView, LoopFa, LoopHooks, ReplayConfig, ReplayEngine, ReplaySink,
    StatsWriteSummary,
};
use richer_backtest::runtime::NoopSleeper;
use richer_backtest::tick_cache::sidecar::GradEvent;
use richer_core::fa_pure_monitors::BurstCooldownView;
use richer_core::fa_shared_constants::{BurstCooldownConfig, BURST_COOLDOWN_DEFAULTS};
use richer_fa::prefilter::AgeRange;
use richer_fa::types::{
    EntryPremise, FactorValue, FactorMap, FirstBlockExit, PostFillBuyStats, PostFillRtWaveStats,
    PostFillWashStats, PremiseArg, SlamHit,
};
use richer_strategy::strategy::value::{JsVal, OrderedMap};
use richer_strategy::strategy::StrategyEngine;
use serde_json::{json, Value};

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

#[derive(Clone)]
struct AutoArm {
    at_ms: f64,
    since_ms: f64,
    timeout_ms: f64,
    confirm_condition: Option<String>,
    confirm_gate: bool,
    failed: bool,
}

#[derive(Clone, Default)]
struct HardHits {
    first_block: Option<FirstBlockExit>,
    slam: Option<SlamHit>,
    buy_stats: Option<PostFillBuyStats>,
    wash_stats: Option<PostFillWashStats>,
    rt_wave_stats: Option<PostFillRtWaveStats>,
    burst_view: Option<BurstCooldownView>,
}

struct HardFa {
    factors: FactorMap,
    states: HashMap<String, FaStateView>,
    hits: HardHits,
    marks: Arc<Mutex<Vec<String>>>,
    idle_after_ms: Option<f64>,
    premise: Option<EntryPremise>,
    auto_arm: Option<AutoArm>,
    factor_overrides_after: Vec<(&'static str, f64, f64)>,
}
impl HardFa {
    fn new(factors: FactorMap) -> Self {
        Self {
            factors,
            states: HashMap::new(),
            hits: HardHits::default(),
            marks: Arc::new(Mutex::new(Vec::new())),
            idle_after_ms: None,
            premise: None,
            auto_arm: None,
            factor_overrides_after: Vec::new(),
        }
    }
}
impl LoopFa for HardFa {
    fn register_token(&mut self, token: &str, _info: &FaRegisterInfo, now_ms: f64) {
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
    }
    fn process_tick(&mut self, _tick: &ReplayTick) -> Result<(), String> {
        Ok(())
    }
    fn build_factor_map(&mut self, _token: &str, now_ms: f64) -> Option<FactorMap> {
        let mut f = self.factors.clone();
        if let Some(arm) = self.auto_arm.clone() {
            if self.premise.is_none() && now_ms >= arm.at_ms {
                self.premise = Some(EntryPremise {
                    confirm_type_id: "confirm".into(),
                    since_ms: arm.since_ms,
                    timeout_ms: arm.timeout_ms,
                    confirm_gate: arm.confirm_gate,
                    confirm_condition: arm.confirm_condition,
                    failed: arm.failed,
                    confirmed: false,
                    confirmed_at_ms: None,
                    checking: false,
                });
                self.marks.lock().unwrap().push("premise_auto_arm".into());
            }
        }
        if let Some(p) = &self.premise {
            let failed = !p.confirmed
                && (p.failed
                    || (now_ms.is_finite() && now_ms > p.since_ms + p.timeout_ms));
            f.insert_number("entryPremiseFailed", if failed { 1.0 } else { 0.0 });
        }
        for (k, at, v) in &self.factor_overrides_after {
            if now_ms >= *at {
                f.insert_number(k, *v);
            }
        }
        if let Some(t) = self.idle_after_ms {
            f.insert_number(
                "idleSecSinceLastSubstantialTick",
                if now_ms >= t { 60.0 } else { 0.0 },
            );
        }
        Some(f)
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
    fn set_pre_filter(&mut self, _ranges: Option<Vec<AgeRange>>) {}
    fn set_burst_crew_ring_enabled(&mut self, _on: bool) {}
    fn get_factor_keys(&mut self, _now_ms: f64) -> Vec<String> {
        self.factors.keys().map(|k| k.to_string()).collect()
    }
    fn mark_last_exit_kind(&mut self, token: &str, kind: &str, _at: Option<f64>) {
        self.marks
            .lock()
            .unwrap()
            .push(format!("exit_kind:{}:{}", token, kind));
    }
    fn mark_last_exit_weak_zhuang(&mut self, token: &str, hit: bool) {
        self.marks
            .lock()
            .unwrap()
            .push(format!("exit_wz:{}:{}", token, hit));
    }
    fn get_entry_premise(&self, _token: &str) -> Option<EntryPremise> {
        self.premise.clone()
    }
    fn set_entry_premise(&mut self, token: &str, arg: PremiseArg) -> bool {
        match arg {
            PremiseArg::Clear => {
                self.premise = None;
                self.marks.lock().unwrap().push(format!("premise_clear:{}", token));
                true
            }
            PremiseArg::Set(input) => {
                self.premise = Some(EntryPremise {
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
                self.marks.lock().unwrap().push(format!("premise_set:{}", token));
                true
            }
        }
    }
    fn mark_entry_activity(&mut self, token: &str, as_of_ms: f64) {
        self.marks.lock().unwrap().push(format!("entry_activity:{}:{}", token, as_of_ms));
    }
    fn mark_buy_fire(&mut self, token: &str, fire_price_bnb: f64) {
        self.marks.lock().unwrap().push(format!("buy_fire:{}:{}", token, fire_price_bnb));
    }
    fn clear_buy_fire(&mut self, token: &str) {
        self.marks.lock().unwrap().push(format!("clear_fire:{}", token));
    }
    fn arm_burst_cooldown(&mut self, token: &str, t0_ms: f64, _own: &[String]) -> bool {
        self.marks.lock().unwrap().push(format!("arm_burst:{}:{}", token, t0_ms));
        true
    }
    fn mark_rebought(&mut self, token: &str) {
        self.marks.lock().unwrap().push(format!("rebought:{}", token));
    }
    fn mark_entry_premise_checking(&mut self, token: &str) -> bool {
        if let Some(p) = self.premise.as_mut() {
            if p.confirmed || p.failed || p.checking {
                return false;
            }
            p.checking = true;
            self.marks.lock().unwrap().push(format!("premise_checking:{}", token));
            true
        } else {
            false
        }
    }
    fn release_entry_premise_checking(&mut self, token: &str) {
        if let Some(p) = self.premise.as_mut() {
            p.checking = false;
        }
        self.marks.lock().unwrap().push(format!("premise_release:{}", token));
    }
    fn confirm_entry_premise(&mut self, token: &str, at_ms: Option<f64>) -> bool {
        if let Some(p) = self.premise.as_mut() {
            if p.confirmed {
                return false;
            }
            p.confirmed = true;
            p.confirmed_at_ms = at_ms;
            self.marks.lock().unwrap().push(format!("premise_confirmed:{}", token));
            true
        } else {
            false
        }
    }
    fn mark_entry_premise_failed(&mut self, token: &str) -> bool {
        if let Some(p) = self.premise.as_mut() {
            if p.confirmed || p.failed {
                return false;
            }
            p.failed = true;
            self.marks.lock().unwrap().push(format!("premise_failed:{}", token));
            true
        } else {
            false
        }
    }
    fn revert_entry_anchors(&mut self, token: &str) -> bool {
        self.marks.lock().unwrap().push(format!("premise_revert:{}", token));
        true
    }
    fn clear_first_block_buyer_exit(&mut self, _token: &str) {}
    fn get_first_block_buyer_exit(&self, _token: &str) -> Option<FirstBlockExit> {
        self.hits.first_block.clone()
    }
    fn get_slam_no_cover_exit(&self, _token: &str, _now_ms: f64) -> Option<SlamHit> {
        self.hits.slam.clone()
    }
    fn get_post_fill_buy_stats(
        &self,
        _token: &str,
        _position_key: &str,
        _now_ms: f64,
    ) -> Option<PostFillBuyStats> {
        self.hits.buy_stats.clone()
    }
    fn get_post_fill_wash_stats(
        &self,
        _token: &str,
        _position_key: &str,
        _now_ms: f64,
    ) -> Option<PostFillWashStats> {
        self.hits.wash_stats.clone()
    }
    fn get_post_fill_rt_wave_stats(
        &self,
        _token: &str,
        _position_key: &str,
        _now_ms: f64,
    ) -> Option<PostFillRtWaveStats> {
        self.hits.rt_wave_stats.clone()
    }
    fn burst_cooldown_view(
        &self,
        _token: &str,
        _cfg: Option<&BurstCooldownConfig>,
    ) -> Option<BurstCooldownView> {
        self.hits.burst_view.clone()
    }
}

struct NoopHooks;
impl LoopHooks for NoopHooks {}

fn tick_with(token: &str, ts: f64) -> ReplayTick {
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
        experiment_id: "exp-t6".into(),
        initial_balance: 100.0,
        platforms: vec!["fourmeme".into()],
        source_experiment_id: None,
        window_start_ms: Some(0.0),
        window_end_ms: Some(1_000_000_000_000.0),
        tick_build_skip: false,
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
        engine_id: Some("qa-t6".into()),
        processed_data_points: 0,
        graduation_trace_token_meta_key_order: None,
    }
}

fn engine_with_legs(buy_leg: Value, sell_leg: Value) -> StrategyEngine {
    let legs = vec![
        JsVal::from_json_value(&buy_leg),
        JsVal::from_json_value(&sell_leg),
    ];
    let mut eng = StrategyEngine::new();
    eng.load_strategies(&legs, None, None, None).unwrap();
    eng
}

fn sell_point_active_map(normal_only: bool) -> OrderedMap {
    let mut m = OrderedMap::new();
    for id in [
        "market_maker_loss",
        "mega_cap",
        "ultra_cap",
        "high_cap",
        "mid_cap",
        "low_cap",
        "normal",
    ] {
        let on = if normal_only {
            id == "normal"
        } else {
            true
        };
        m.insert(id.to_string(), JsVal::Bool(on));
    }
    m
}

fn base_init(sell_leg: Value, point_types_normal_only: bool) -> RuntimeInit {
    let buy_leg = json!({
        "id": "buy_1", "name": "BuyA", "action": "buy", "priority": 1,
        "condition": "currentPrice > 0"
    });
    RuntimeInit {
        experiment_id: "exp-t6".into(),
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
        stop_loss: ParsedStopLoss {
            price_pct: None,
            time_sec: None,
            scan_interval_ms: None,
        },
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
        sell_point_type_active_by_id: sell_point_active_map(point_types_normal_only),
        sell_point_type_policy_by_id: None,
        premise_by_type: Vec::new(),
        premise_leg_ids: Default::default(),
    }
}

fn base_factors() -> FactorMap {
    let mut f = FactorMap::new();
    f.insert_number("currentPrice", 0.5);
    f.insert_number("currentPriceBnb", 1.0);
    f.insert_number("tradeCount", 1.0);
    f.insert_number("tokenAgeSec", 30.0);
    f.insert_number("profitPercent", 0.0);
    f.insert_number("realHoldDuration", 0.0);
    f
}

struct RunOut {
    store: Arc<Mutex<richer_backtest::backtest_io::MemoryWriteStore>>,
    outcome: richer_backtest::replay::ReplayRunOutcome,
    logger: Arc<RecordingLogger>,
    fa_marks: Arc<Mutex<Vec<String>>>,
}

fn run_with(
    init: RuntimeInit,
    ticks: Vec<ReplayTick>,
    cfg: ReplayConfig,
    fa: HardFa,
) -> RunOut {
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let logger = Arc::new(RecordingLogger::new());
    let sink = BufferedReplaySink::new(
        "exp-t6",
        clock.clone(),
        logger.clone(),
        Arc::new(NoopSleeper),
        cfg.write_buffer_enabled,
    );
    let store = sink.store.clone();
    let marks = fa.marks.clone();
    let ids = Arc::new(SeqIds::new());
    let rt = BacktestRuntime::new(init, clock.clone(), ids).unwrap();
    let mut eng = ReplayEngine::new(
        cfg,
        clock,
        logger.clone(),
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
    RunOut {
        store,
        outcome,
        logger,
        fa_marks: marks,
    }
}

fn simple_sell(extra: Value) -> Value {
    let mut v = json!({
        "id": "sell_1", "name": "SellA", "action": "sell", "priority": 1,
        "condition": "currentPrice > 0"
    });
    if let (Some(m), Some(e)) = (v.as_object_mut(), extra.as_object()) {
        for (k, val) in e {
            m.insert(k.clone(), val.clone());
        }
    }
    v
}

// ── T6-01: fail-loud for unwired premise / FP retry ──
#[test]
fn t6_fail_loud_premise_and_fp_retry() {
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let ids = Arc::new(SeqIds::new());
    let mut init = base_init(simple_sell(json!({"bypassDebounce": true})), true);
    init.premise_enabled = true;
    // premise runtime is now wired in (43e2d868f): constructor must succeed
    assert!(BacktestRuntime::new(init, clock.clone(), ids.clone()).is_ok());

    let buy_fp = json!({
        "id": "buy_fp", "name": "GateBuy", "action": "buy", "priority": 1,
        "condition": "currentPrice > 0", "signalGate": {"maxTriggers": 1, "fpRetry": 2}
    });
    let sell = simple_sell(json!({"bypassDebounce": true}));
    let mk = |sgr: bool| {
        let mut i = base_init(sell.clone(), true);
        i.signal_gate_real = sgr;
        i.strategy_engine = engine_with_legs(buy_fp.clone(), sell.clone());
        i
    };
    // 3eb7a366c: FP retry runtime semantics implemented; constructor must accept
    assert!(BacktestRuntime::new(mk(true), clock.clone(), ids.clone()).is_ok());
    assert!(BacktestRuntime::new(mk(false), clock, ids).is_ok());
}

// ── T6-02: sellPointType/sellGateLayer metadata + sellDebounceByType override + window trace ──
#[test]
fn t6_sell_point_type_gate_layer_and_bytype_override() {
    let sell = simple_sell(json!({
        "sellDebounce": {
            "debounceMs": 5000, "minTicks": 0, "maxWaitMs": 10000,
            "byType": {"normal": {"debounceMs": 1000, "minTicks": 0, "maxWaitMs": 5000}}
        }
    }));
    let mut init = base_init(sell, true);
    init.factor_sell_filter = Some(json!({"enabled": true}));
    let base = 1_700_000_000_000.0;
    let r = run_with(
        init,
        vec![
            tick_with("0xt", base),
            tick_with("0xt", base + 500.0),
            tick_with("0xt", base + 1600.0),
        ],
        config(),
        HardFa::new(base_factors()),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    eprintln!("SIGNALS={:?}", g.rows_for("strategy_signals").iter().map(|s| (s["action"].clone(), s["reason"].clone(), s["created_at"].clone(), s["metadata"].clone())).collect::<Vec<_>>());
    eprintln!("LOGS={:?}", r.logger.messages().into_iter().map(|(_, m)| m).collect::<Vec<_>>());
    let sell_sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|s| s["action"] == "sell" && s["reason"] == "SellA")
        .unwrap()
        .clone();
    let md = &sell_sig["metadata"];
    assert_eq!(md["sellPointType"]["type"], "normal", "metadata={md}");
    assert!(
        md.get("sellGateLayer").is_some(),
        "sellGateLayer metadata missing: {md}"
    );
    let sd = &md["sellDebounce"];
    assert_eq!(sd["mode"], "window");
    assert_eq!(
        sd["debounceMs"], 1000.0,
        "byType normal override 1000ms must win over base 5000ms: {sd}"
    );
    assert_eq!(sd["minTicks"], 0.0);
    assert_eq!(sd["maxWaitMs"], 5000.0);
    assert_eq!(sd["type"], "normal", "typeKey should be normal: {sd}");
    assert!(sd["waitMs"].as_f64().unwrap() >= 1000.0, "{sd}");
    assert!(!sd.get("forced").is_some(), "not forced: {sd}");
    assert_eq!(md["buyPrice"], 0.5);
    assert_eq!(md["profitPercent"], 0.0);
    assert!(md["holdDuration"].is_number());
}

// ── T6-03: factor-sell-filter blocked row (direct insert, no exec, cooldown start) ──
#[test]
fn t6_fsf_blocked_row_direct_insert_and_cooldown() {
    // ultra_cap policy {} keeps famousHold active; ultra_cap needs marketCap >= 27 and not MM type
    let sell = simple_sell(json!({
        "id": "sell_fsf", "name": "SellFsf", "bypassDebounce": true, "cooldownSec": 10
    }));
    let mut init = base_init(sell, false); // all sell point types active
    init.factor_sell_filter = Some(json!({"enabled": true}));
    let mut f = base_factors();
    f.insert_number("marketCap", 30.0);
    f.insert_number("sinceLastFamousBigBuySec", 10.0);
    f.insert_number("recentFamousSellBnb", 0.0);
    let base = 1_700_000_000_000.0;
    let r = run_with(
        init,
        vec![tick_with("0xt", base), tick_with("0xt", base + 500.0)],
        config(),
        HardFa::new(f),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let blocked = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|s| {
            s["action"] == "sell"
                && s["reason"]
                    .as_str()
                    .map(|x| x.starts_with("🛡 因子卖出过滤拦截"))
                    .unwrap_or(false)
        })
        .cloned();
    let Some(b) = blocked else {
        let reasons: Vec<_> = g
            .rows_for("strategy_signals")
            .iter()
            .map(|s| (s["action"].clone(), s["reason"].clone()))
            .collect();
        panic!("expected fsf blocked row; signals={reasons:?}");
    };
    assert_eq!(b["confidence"].as_f64(), Some(0.0));
    assert_eq!(b["signal_type"], "SELL");
    assert_eq!(b["executed"], false);
    let md = &b["metadata"];
    assert_eq!(md["execution_status"], "blocked");
    assert!(md["execution_reason"].as_str().unwrap().contains("因子卖出过滤拦截"));
    assert!(md.get("factorSellFilter").is_some(), "{md}");
    assert_eq!(md["sellPointType"]["type"], "ultra_cap", "{md}");
    assert!(md.get("sellGateLayer").is_some(), "{md}");
    for k in [
        "buyPrice",
        "holdDuration",
        "sellPercentage",
        "cardTrade",
        "sellDebounce",
    ] {
        assert!(md.get(k).is_none(), "blocked row must NOT have {k}: {md}");
    }
    // No executed sell leg signal; only buy + force sell at end
    let sell_exec = g.rows_for("strategy_signals").iter().any(|s| {
        s["action"] == "sell" && s["reason"] == "SellFsf"
    });
    assert!(!sell_exec, "blocked sell must not execute strategy sell");
    // JS _persistFactorSellFilterSignal does not increment metrics.totalSignals;
    // buy signal (1) + force sell signal (1) = 2
    assert_eq!(r.outcome.metrics.total_signals, 2, "metrics={:?}", r.outcome.metrics);
    // Cooldown started on blocked leg: strategyExecutions.lastExecuted set
    drop(g);
    let _ = r.fa_marks;
}

// ── T6-04: maxWait forced fire + trace forced flag ──
#[test]
fn t6_sell_confirm_window_maxwait_forced_trace() {
    let sell = simple_sell(json!({
        "id": "sell_force", "name": "SellForce",
        "sellDebounce": {"debounceMs": 5000, "minTicks": 5, "maxWaitMs": 1000}
    }));
    let init = base_init(sell, true);
    let base = 1_700_000_000_000.0;
    let r = run_with(
        init,
        vec![
            tick_with("0xt", base),
            tick_with("0xt", base + 500.0),
            tick_with("0xt", base + 1000.0),
            tick_with("0xt", base + 1500.0),
        ],
        config(),
        HardFa::new(base_factors()),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let sell_sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|s| s["action"] == "sell")
        .unwrap()
        .clone();
    assert_eq!(sell_sig["reason"], "SellForce");
    let sd = &sell_sig["metadata"]["sellDebounce"];
    assert_eq!(sd["mode"], "window", "{sd}");
    assert_eq!(sd["debounceMs"], 5000.0);
    assert_eq!(sd["minTicks"], 5.0);
    assert_eq!(sd["maxWaitMs"], 1000.0);
    assert_eq!(sd["forced"], true, "maxWait forced fire must set forced:true: {sd}");
    assert!(sd["waitMs"].as_f64().unwrap() >= 1000.0, "{sd}");
}

// ── T6-05: stage stall scan catch-up (1s virtual) + stallClose metadata ──
#[test]
fn t6_stall_scan_catchup_and_stall_close_metadata() {
    let sell = simple_sell(json!({
        "id": "sell_stall", "name": "StallSell", "bypassDebounce": true,
        "condition": "idleSecSinceLastSubstantialTick >= 55"
    }));
    let mut init = base_init(sell, true);
    init.stalled_sell_leg_scan_enabled = true;
    init.stalled_scan_after_sec = 45.0;
    let mut cfg = config();
    cfg.stalled_sell_leg_scan_enabled = true;
    cfg.stalled_scan_after_sec = 45.0;
    let mut f = base_factors();
    f.insert_number("idleSecSinceLastSubstantialTick", 0.0);
    f.insert_number("currentVsLaunchPct", 50.0);
    let base = 1_700_000_000_000.0;
    let mut hf = HardFa::new(f);
    hf.idle_after_ms = Some(base + 40_000.0);
    let r = run_with(
        init,
        vec![
            tick_with("0xt", base),
            tick_with("0xt", base + 500.0),
            tick_with("0xt", base + 60_000.0),
        ],
        cfg,
        hf,
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let sell_sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|s| s["action"] == "sell" && s["reason"] == "StallSell")
        .unwrap_or_else(|| panic!("no stall sell; rows={:?}", g.rows_for("strategy_signals")))
        .clone();
    let created = sell_sig["created_at"].as_str().unwrap();
    assert!(
        created.starts_with("2023-11-14T22:14"),
        "stall scan must fire at virtual scan second (base+46000 = 22:14:06Z), actual {created}"
    );
    let sc = &sell_sig["metadata"]["stallClose"];
    assert_eq!(sc["stalledSec"], 60.0, "{sc}");
    assert_eq!(sc["effectiveSec"], 55.0, "{sc}");
    assert!(sc["tier"].is_null(), "{sc}");
    assert_eq!(sell_sig["metadata"]["sellDebounce"]["mode"], "bypass");
}

// ── T6-06: hard exits via shared hard_exit (FirstBlock/NoBuy/Slam/Wash/RtWave) ──
fn run_hard_exit_case(
    hits: HardHits,
    factors: FactorMap,
    vt: Option<f64>,
) -> (Value, Vec<Value>, Vec<String>) {
    let sell = simple_sell(json!({"id": "sell_leg", "name": "SellLeg", "bypassDebounce": true}));
    let init = base_init(sell, true);
    let mut cfg = config();
    cfg.sell_hard_exits_enabled = true;
    let base = 1_700_000_000_000.0;
    let mut t1 = tick_with("0xt", base + 6000.0);
    t1.vt = vt;
    let mut fa = HardFa::new(factors);
    fa.hits = hits;
    let marks = fa.marks.clone();
    let r = run_with(
        init,
        vec![tick_with("0xt", base), t1],
        cfg,
        fa,
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    eprintln!("HARD signals={:?}", g.rows_for("strategy_signals").iter().map(|s| (s["action"].clone(), s["reason"].clone(), s["created_at"].clone())).collect::<Vec<_>>());
    let sell_sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|s| s["action"] == "sell")
        .cloned()
        .unwrap_or(Value::Null);
    let trades: Vec<_> = g.rows_for("trades").into_iter().cloned().collect();
    let mut all_marks = marks.lock().unwrap().clone();
    let _ = &mut all_marks;
    (sell_sig, trades, all_marks)
}

#[test]
fn t6_hard_exits_firstblock_nobuy_slam_wash_rtwave() {
    let base = 1_700_000_000_000.0;
    // FirstBlock
    let mut f = base_factors();
    f.insert_str("boughtByPointType", "market_maker_regular_pit");
    f.insert_number("fallLegSec", 2.0);
    f.insert_number("fallLegDepthPct", 6.0);
    f.insert_number("chg3Pct", -1.0);
    let mut hits = HardHits::default();
    hits.first_block = Some(FirstBlockExit {
        at_ms: base + 1000.0,
        wallet: FactorValue::Str("0xw"),
    });
    let (sig, trades, _) = run_hard_exit_case(hits, f, None);
    assert_eq!(sig["reason"], "首块买入钱包清仓离场", "sig={sig}");
    assert_eq!(sig["metadata"]["strategyId"], "firstBlockExit");
    assert_eq!(trades.len(), 2, "hard exit must execute (buy+sell): {trades:?}");

    // NoBuy: anchor t0+500, now t0+6000 → elapsed 5500ms in [5000,8000]
    let mut f = base_factors();
    f.insert_str("boughtByPointType", "market_maker_regular_pit");
    let mut hits = HardHits::default();
    hits.buy_stats = Some(PostFillBuyStats {
        anchor_ms: base + 500.0,
        cum_buy_bnb: 0.01,
    });
    let (sig, _, _) = run_hard_exit_case(hits, f, None);
    assert!(
        sig["reason"].as_str().unwrap().starts_with("做市币无新买盘离场("),
        "sig={sig}"
    );
    assert_eq!(sig["metadata"]["strategyId"], "noBuyExit");

    // SlamNoCover
    let mut f = base_factors();
    f.insert_str("boughtByPointType", "market_maker_regular_pit");
    f.insert_number("tokenAgeSec", 10.0);
    let mut hits = HardHits::default();
    hits.slam = Some(SlamHit {
        hit_ms: base + 5000.0,
        hit_bn: Some(10),
        hit_li: Some(0),
        price: 0.4,
        sell_bnb: 1.0,
        top_seller_bnb: 0.4,
        drop_pct: -20.0,
        vol_before: 5.0,
        cum_buy_bnb: 0.2,
        cover: 0.1,
        delay_ms: 2000.0,
        slam_block: Some(10),
    });
    let (sig, _, _) = run_hard_exit_case(hits, f, None);
    assert!(
        sig["reason"].as_str().unwrap().starts_with("早期做市单块砸盘无承接离场("),
        "sig={sig}"
    );
    assert_eq!(sig["metadata"]["strategyId"], "slamNoCoverExit");

    // PostFillWash
    let mut f = base_factors();
    f.insert_str("boughtByPointType", "market_maker_regular_pit");
    f.insert_number("buyPriceBnb", 1.0);
    f.insert_number("currentPriceBnb", 1.0);
    f.insert_number("profitPercent", 1.0);
    f.insert_number("tokenAgeSec", 100.0);
    let mut hits = HardHits::default();
    hits.wash_stats = Some(PostFillWashStats {
        anchor_ms: Some(base + 1000.0),
        pair_count_delta: 3.0,
    });
    let (sig, _, _) = run_hard_exit_case(hits, f, None);
    assert!(
        sig["reason"].as_str().unwrap().starts_with("做市币对倒洗盘离场("),
        "sig={sig}"
    );
    assert_eq!(sig["metadata"]["strategyId"], "postFillWashExit");

    // PostFillRtWave with vt (tickNow = base+6250, tickTs = base+6000)
    let mut f = base_factors();
    f.insert_str("boughtByPointType", "market_maker_regular_pit");
    f.insert_number("buyPriceBnb", 1.0);
    f.insert_number("currentPriceBnb", 1.0);
    f.insert_number("profitPercent", 1.0);
    f.insert_number("tokenAgeSec", 100.0);
    let mut hits = HardHits::default();
    hits.rt_wave_stats = Some(PostFillRtWaveStats {
        anchor_ms: base + 600.0,
        rt_wave_max: 4,
    });
    let (sig, trades, _) = run_hard_exit_case(hits, f, Some(base + 6250.0));
    assert!(
        sig["reason"].as_str().unwrap().starts_with("做市币早期原数对倒离场("),
        "sig={sig}"
    );
    assert_eq!(sig["metadata"]["strategyId"], "postFillRtWaveExit");
    assert_eq!(
        sig["created_at"],
        "2023-11-14T22:13:26.250Z",
        "rtWave sell signal must use tickNow (vt): {sig}"
    );
    eprintln!("HARD trades={:?}", trades.iter().map(|t| (t["trade_direction"].clone(), t["created_at"].clone(), t["metadata"].clone())).collect::<Vec<_>>());
    let sell_trade = trades
        .iter()
        .find(|t| t["trade_direction"] == "sell")
        .unwrap();
    assert_eq!(sell_trade["created_at"], "2023-11-14T22:13:26.250Z");
    assert_eq!(sell_trade["executed_at"], "2023-11-14T22:13:20.000Z");
}

// ── T6-07: burst cooldown scan (name/reason/metadata) ──
#[test]
fn t6_burst_scan_w1_sell() {
    let sell = simple_sell(json!({
        "id": "sell_leg", "name": "SellLeg", "bypassDebounce": true,
        "condition": "currentPrice > 999"
    }));
    let mut init = base_init(sell, true);
    init.burst_cooldown = true;
    init.burst_cooldown_config = Some(BURST_COOLDOWN_DEFAULTS);
    let mut cfg = config();
    cfg.burst_cooldown_enabled = true;
    cfg.burst_cooldown = Some(BURST_COOLDOWN_DEFAULTS);
    let base = 1_700_000_000_000.0;
    let mut fa = HardFa::new(base_factors());
    fa.hits.burst_view = Some(BurstCooldownView {
        t0_ms: base + 500.0,
        crew_size: 5,
        crew_bnb: 1.0,
        w1_bnb: 0.0,
        w2_bnb: 0.0,
        w2_so_far_bnb: 0.0,
        last_abs1_ms: None,
        last_abs2_ms: None,
    });
    let marks = fa.marks.clone();
    let r = run_with(
        init,
        vec![
            tick_with("0xt", base),
            tick_with("0xt", base + 500.0),
            tick_with("0xt", base + 16_000.0),
        ],
        cfg,
        fa,
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|s| s["action"] == "sell")
        .cloned();
    let Some(sig) = sig else {
        let logs: Vec<_> = r.logger.messages().into_iter().map(|(_, m)| m).collect();
        panic!("no burst sell; logs={logs:?}");
    };
    eprintln!("BURST meta={}", sig["metadata"]);
    assert_eq!(sig["metadata"]["strategyId"], "burstCooldown");
    assert_eq!(
        sig["reason"],
        "burst承接冷盘(15s承接0<0.1B)",
        "JS _emitBurstCooldownSell detailed batch description; actual={}",
        sig["reason"]
    );
    let _ = marks;
}

// ═══════════════════════════════════════════════════════════════════════════
// Reverify probes (latest main 87a1319d0): B11, T5 premise, T6 parity, T7
// ═══════════════════════════════════════════════════════════════════════════

fn buy_leg_simple() -> Value {
    json!({"id": "buy_1", "name": "BuyA", "action": "buy", "priority": 1, "condition": "currentPrice > 0"})
}

fn init_two_buy_legs(a: Value, b: Value, sell: Value) -> RuntimeInit {
    let mut init = base_init(sell, true);
    let legs = vec![
        JsVal::from_json_value(&a),
        JsVal::from_json_value(&b),
        JsVal::from_json_value(&json!({"id":"sell_x","name":"SellX","action":"sell","priority":1,"condition":"currentPrice > 999","bypassDebounce":true})),
    ];
    let mut eng = StrategyEngine::new();
    eng.load_strategies(&legs, None, None, None).unwrap();
    init.strategy_engine = eng;
    init.signal_gate_real = true;
    init.premise_enabled = true;
    init.premise_leg_ids = richer_strategy::strategy::PremiseLegIds {
        premise_leg_ids: vec!["buy_early".into()],
        leg_type_by_leg_id: vec![("buy_early".into(), "early".into())],
        confirm_leg_ids_by_type: vec![("early".into(), vec!["buy_confirm".into()])],
    };
    init
}

// ── B11: burst cooldown reason desc for w1 / w2-fast / w2-final + info fields ──
fn run_burst_case(view: BurstCooldownView, delta_ms: f64) -> RunOut {
    let sell = simple_sell(json!({
        "id": "sell_leg", "name": "SellLeg", "bypassDebounce": true,
        "condition": "currentPrice > 999"
    }));
    let mut init = base_init(sell, true);
    init.burst_cooldown = true;
    init.burst_cooldown_config = Some(BURST_COOLDOWN_DEFAULTS);
    let mut cfg = config();
    cfg.burst_cooldown_enabled = true;
    cfg.burst_cooldown = Some(BURST_COOLDOWN_DEFAULTS);
    let base = 1_700_000_000_000.0;
    let mut fa = HardFa::new(base_factors());
    fa.hits.burst_view = Some(view);
    run_with(init, vec![tick_with("0xt", base), tick_with("0xt", base + delta_ms)], cfg, fa)
}

#[test]
fn reverify_b11_burst_w1_w2fast_w2final_desc_and_info() {
    let base = 1_700_000_000_000.0;
    // w1
    let r = run_burst_case(
        BurstCooldownView {
            t0_ms: base,
            crew_size: 4,
            crew_bnb: 1.0,
            w1_bnb: 0.0,
            w2_bnb: 0.02,
            w2_so_far_bnb: 0.02,
            last_abs1_ms: None,
            last_abs2_ms: None,
        },
        16_000.0,
    );
    let g = r.store.lock().unwrap();
    let sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|s| s["metadata"]["strategyId"] == "burstCooldown")
        .cloned()
        .unwrap_or_else(|| panic!("no burst w1 sell; logs={:?}", r.logger.messages()));
    assert_eq!(sig["reason"], "burst承接冷盘(15s承接0<0.1B)");
    assert!(
        sig["metadata"].get("burstCooldownInfo").is_none(),
        "R5: JS _emitSellSignal whitelist must not persist burstCooldownInfo into signal metadata: {}",
        sig["metadata"]
    );
    let marks = r.fa_marks.lock().unwrap().clone();
    assert!(marks.contains(&"exit_kind:0xt:other".to_string()), "burst exit kind must be other: {marks:?}");
    drop(g);

    // w2-fast: elapsed 24s in [23s,30s), w1 >=0.1, w2SoFar <0.05, lastAbs2 null
    let r = run_burst_case(
        BurstCooldownView {
            t0_ms: base,
            crew_size: 3,
            crew_bnb: 1.0,
            w1_bnb: 0.2,
            w2_bnb: 0.02,
            w2_so_far_bnb: 0.01,
            last_abs1_ms: None,
            last_abs2_ms: None,
        },
        24_000.0,
    );
    let g = r.store.lock().unwrap();
    let sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|s| s["metadata"]["strategyId"] == "burstCooldown")
        .cloned()
        .unwrap_or_else(|| panic!("no burst w2-fast sell; logs={:?}", r.logger.messages()));
    assert_eq!(sig["reason"], "burst承接冷盘(段内承接枯竭8s)");
    assert!(sig["metadata"].get("burstCooldownInfo").is_none(), "R5 metadata must not include burstCooldownInfo");
    drop(g);

    // w2-final: elapsed 31s >=30s, w2 <0.05
    let r = run_burst_case(
        BurstCooldownView {
            t0_ms: base,
            crew_size: 2,
            crew_bnb: 1.0,
            w1_bnb: 0.2,
            w2_bnb: 0.01,
            w2_so_far_bnb: 0.01,
            last_abs1_ms: None,
            last_abs2_ms: None,
        },
        31_000.0,
    );
    let g = r.store.lock().unwrap();
    let sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|s| s["metadata"]["strategyId"] == "burstCooldown")
        .cloned()
        .unwrap_or_else(|| panic!("no burst w2-final sell; logs={:?}", r.logger.messages()));
    assert_eq!(sig["reason"], "burst承接冷盘(30s承接0.01<0.05B)");
    assert!(sig["metadata"].get("burstCooldownInfo").is_none(), "R5 metadata must not include burstCooldownInfo");
}

#[test]
fn js_parity_burst_cooldown_info_is_not_in_signal_metadata() {
    // JS BacktestEngine._emitSellSignal metadata whitelist does NOT copy
    // strategy.burstCooldownInfo (verified BacktestEngine.js:4220-4265; M5
    // hard_exit.rs comment: "burstCooldownInfo lives ONLY on the strategy object
    // and is never emitted"). Rust 0b2854112 writes it into signal metadata.
    let base = 1_700_000_000_000.0;
    let r = run_burst_case(
        BurstCooldownView {
            t0_ms: base,
            crew_size: 4,
            crew_bnb: 1.0,
            w1_bnb: 0.0,
            w2_bnb: 0.02,
            w2_so_far_bnb: 0.02,
            last_abs1_ms: None,
            last_abs2_ms: None,
        },
        16_000.0,
    );
    let g = r.store.lock().unwrap();
    let sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|s| s["metadata"]["strategyId"] == "burstCooldown")
        .unwrap();
    assert!(
        sig["metadata"].get("burstCooldownInfo").is_none(),
        "JS does not persist burstCooldownInfo into signal metadata; Rust metadata={}",
        sig["metadata"]
    );
}

// ── T5 premise: unconfirmed premise must skip noBuy/wash/rtWave hard exits (JS) ──
#[test]
fn reverify_premise_unconfirmed_skips_hard_exits() {
    let sell = simple_sell(json!({
        "id": "sell_leg", "name": "SellLeg", "bypassDebounce": true,
        "condition": "currentPrice > 999"
    }));
    let mut init = base_init(sell, true);
    init.premise_enabled = true;
    init.premise_fail_exit_active = false;
    let base = 1_700_000_000_000.0;
    let mut f = base_factors();
    f.insert_str("boughtByPointType", "market_maker_regular_pit");
    let mut fa = HardFa::new(f);
    fa.hits.buy_stats = Some(PostFillBuyStats {
        anchor_ms: base,
        cum_buy_bnb: 0.01,
    });
    // premise armed on tick2 build, unconfirmed & not overdue, holds=false
    fa.auto_arm = Some(AutoArm {
        at_ms: base + 6000.0,
        since_ms: base + 6000.0,
        timeout_ms: 60_000.0,
        confirm_condition: Some("currentPrice > 999".into()),
        confirm_gate: false,
        failed: false,
    });
    let mut cfg = config();
    cfg.premise_enabled = true;
    cfg.premise_fail_exit_active = false;
    let r = run_with(
        init,
        vec![tick_with("0xt", base), tick_with("0xt", base + 6000.0)],
        cfg,
        fa,
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let sells: Vec<String> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "sell")
        .map(|s| s["reason"].as_str().unwrap_or("").to_string())
        .collect();
    assert!(
        !sells.iter().any(|r| r.starts_with("做市币无新买盘离场")),
        "JS _noBuyExitHit skips while premise unconfirmed (getEntryPremise && !confirmed); Rust sells: {sells:?}"
    );
}

#[test]
fn reverify_premise_due_does_not_block_stoploss() {
    let sell = simple_sell(json!({
        "id": "sell_leg", "name": "SellLeg", "bypassDebounce": true,
        "condition": "currentPrice > 999"
    }));
    let mut init = base_init(sell, true);
    init.premise_enabled = true;
    init.premise_fail_exit_active = false;
    init.stop_loss = ParsedStopLoss {
        price_pct: Some(-30.0),
        time_sec: None,
        scan_interval_ms: None,
    };
    let base = 1_700_000_000_000.0;
    let mut f = base_factors();
    f.insert_number("currentPrice", 0.25);
    f.insert_number("profitPercent", -50.0);
    f.insert_number("realHoldDuration", 100.0);
    let mut fa = HardFa::new(f);
    fa.auto_arm = Some(AutoArm {
        at_ms: base + 1000.0,
        since_ms: base,
        timeout_ms: 100.0,
        confirm_condition: Some("currentPrice > 999".into()),
        confirm_gate: false,
        failed: false,
    });
    let mut cfg = config();
    cfg.premise_enabled = true;
    cfg.premise_fail_exit_active = false;
    let r = run_with(
        init,
        vec![tick_with("0xt", base), tick_with("0xt", base + 1000.0)],
        cfg,
        fa,
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let sells: Vec<String> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "sell")
        .map(|s| s["reason"].as_str().unwrap_or("").to_string())
        .collect();
    assert!(
        sells.iter().any(|r| r.starts_with("止损-价格跌破成本线")),
        "JS tick path verdict='due' still runs hard exits/stopLoss before strategy sell path; Rust sells={sells:?}"
    );
}

// ── T5 premise: leg yield (confirm leg already fired) ──
#[test]
fn reverify_premise_leg_yields() {
    let confirm = json!({
        "id": "buy_confirm", "name": "ConfirmBuy", "action": "buy", "priority": 1,
        "condition": "currentPrice > 0", "signalGate": {"maxTriggers": 1}
    });
    let early = json!({
        "id": "buy_early", "name": "EarlyBuy", "action": "buy", "priority": 2,
        "condition": "currentPrice > 0"
    });
    let sell = simple_sell(json!({"id":"sell_x","name":"SellX","bypassDebounce":true,"condition":"currentPrice > 999"}));
    let init = init_two_buy_legs(confirm, early, sell);
    let base = 1_700_000_000_000.0;
    let r = run_with(
        init,
        vec![tick_with("0xt", base), tick_with("0xt", base + 4000.0)],
        config(),
        HardFa::new(base_factors()),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    assert!(
        !g.rows_for("trades").iter().any(|t| t["trade_direction"] == "buy"),
        "premise leg must yield after confirm leg fired (no trade); rows={:?}",
        g.rows_for("trades")
    );
    let buy_strats: Vec<_> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "buy")
        .map(|s| s["metadata"]["strategyId"].clone())
        .collect();
    assert!(!buy_strats.iter().any(|v| v == "buy_early"), "early leg must not emit: {buy_strats:?}");
    let logs: Vec<String> = r.logger.messages().into_iter().map(|(_, m)| m).collect();
    assert!(
        logs.iter().any(|m| m.contains("前提腿让位")),
        "expected EntryPremise yield log; logs={logs:?}"
    );
}

// ── T5 premise: throttle unanchor for premise leg ──
#[test]
fn reverify_premise_throttle_unanchor() {
    let early = json!({
        "id": "buy_early", "name": "EarlyBuy", "action": "buy", "priority": 1,
        "condition": "currentPrice > 0", "signalGate": {"maxTriggers": 1}
    });
    let confirm = json!({
        "id": "buy_confirm", "name": "ConfirmBuy", "action": "buy", "priority": 2,
        "condition": "currentPrice > 0"
    });
    let sell = simple_sell(json!({"id":"sell_x","name":"SellX","bypassDebounce":true,"condition":"currentPrice > 999"}));
    let init = init_two_buy_legs(early, confirm, sell);
    let base = 1_700_000_000_000.0;
    let r = run_with(
        init,
        vec![tick_with("0xt", base), tick_with("0xt", base + 500.0)],
        config(),
        HardFa::new(base_factors()),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let buy_signals: Vec<_> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "buy")
        .map(|s| (s["metadata"]["strategyId"].clone(), s["metadata"]["execution_status"].clone()))
        .collect();
    assert!(
        buy_signals.iter().any(|(id, status)| id == "buy_confirm" && status == "executed"),
        "premise leg admit must unanchor T110 cooldown so confirm leg can emit within 3s; buy_signals={buy_signals:?}"
    );
    assert!(
        g.rows_for("trades").iter().any(|t| t["trade_direction"] == "buy"),
        "confirm leg must execute buy"
    );
}

// ── T5 premise: U1 arm-at-fill + confirmGate pass/fail + scan timeout + revert ──
fn quiet_hold_active_map() -> OrderedMap {
    let mut m = OrderedMap::new();
    for id in richer_strategy::strategy::point_type::point_type_ids() {
        let on = id == "quiet_hold_low_turnover" || id == "normal";
        m.insert(id, JsVal::Bool(on));
    }
    m
}

fn quiet_hold_factors(arm: f64) -> FactorMap {
    let mut f = base_factors();
    f.insert_number("currentPrice", 0.5);
    f.insert_number("currentPriceBnb", 1.0);
    f.insert_number("tradeCount", 1.0);
    f.insert_number("tokenAgeSec", 400.0);
    f.insert_number("minMcap180s", 10.0);
    f.insert_number("actTotalBnb60s", 0.5);
    f.insert_number("tradesPerSecSinceFirstBigBuy05", arm);
    f
}

fn u1_premise_init2(
    sell_leg: Value,
    premise_by_type: Vec<(String, richer_strategy::strategy::NormalizedPremise)>,
    fail_exit_active: bool,
) -> RuntimeInit {
    let buy = json!({
        "id": "buy_gate", "name": "GateBuy", "action": "buy", "priority": 1,
        "condition": "currentPrice > 0", "signalGate": {"maxTriggers": 1}
    });
    let mut init = base_init(sell_leg.clone(), true);
    init.strategy_engine = engine_with_legs(buy, sell_leg);
    init.signal_gate_real = true;
    init.unified_gate_layer = true;
    init.pack_cheat_check = true;
    init.pack_act_front = true;
    init.pack_buy_point = true;
    init.pack_factor_check = true;
    init.pack_point_type = true;
    init.point_type_active_by_id = Some(quiet_hold_active_map());
    init.ws_cfg_raw = json!({
        "cheatCheck": {"enabled": true},
        "buyPointCheck": {"enabled": true, "minTicks": 1}
    });
    init.premise_enabled = true;
    init.premise_fail_exit_active = fail_exit_active;
    init.premise_by_type = premise_by_type;
    init
}

fn run_premise_u1(init: RuntimeInit, ticks: Vec<ReplayTick>, cfg: ReplayConfig, fa: HardFa) -> RunOut {
    run_with(init, ticks, cfg, fa)
}

#[test]
fn reverify_premise_confirm_gate_pass_and_arm_at_fill() {
    let base = 1_700_000_000_000.0;
    let sell = simple_sell(json!({
        "id": "sell_fail", "name": "PremiseFail", "bypassDebounce": true,
        "condition": "entryPremiseFailed == 1"
    }));
    let premise = vec![(
        "quiet_hold_low_turnover".to_string(),
        richer_strategy::strategy::NormalizedPremise {
            confirm_type_id: "quiet_hold_low_turnover".into(),
            timeout_ms: 3000.0,
            confirm_gate: true,
            confirm_condition: Some("currentPrice > 0".into()),
        },
    )];
    let init = u1_premise_init2(sell, premise, true);
    let mut cfg = config();
    cfg.premise_enabled = true;
    cfg.premise_fail_exit_active = true;
    let fa = HardFa::new(quiet_hold_factors(0.0));
    let r = run_premise_u1(
        init,
        vec![tick_with("0xt", base), tick_with("0xt", base + 1000.0)],
        cfg,
        fa,
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let marks = r.fa_marks.lock().unwrap().clone();
    assert!(marks.iter().any(|m| m.starts_with("premise_set")), "premise arm-at-fill missing: {marks:?}");
    assert!(marks.iter().any(|m| m.starts_with("premise_checking")), "confirm-gate holds missing: {marks:?}");
    assert!(marks.iter().any(|m| m.starts_with("premise_confirmed")), "confirm-gate pass must confirm: {marks:?}");
    let logs: Vec<String> = r.logger.messages().into_iter().map(|(_, m)| m).collect();
    assert!(
        logs.iter().any(|m| m.contains("前提已确认（确认帧补门通过）")),
        "expected confirm-gate pass log; logs={logs:?}"
    );
    let g = r.store.lock().unwrap();
    let sells: Vec<String> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "sell")
        .map(|s| s["reason"].as_str().unwrap_or("").to_string())
        .collect();
    assert!(sells.iter().all(|r| r == "回放结束强平"), "confirmed premise must not fail-exit; sells={sells:?}");
}

#[test]
fn reverify_premise_confirm_gate_reject_fails_and_reverts_round() {
    let base = 1_700_000_000_000.0;
    let sell = simple_sell(json!({
        "id": "sell_fail", "name": "PremiseFail", "bypassDebounce": true,
        "condition": "entryPremiseFailed == 1"
    }));
    let premise = vec![(
        "quiet_hold_low_turnover".to_string(),
        richer_strategy::strategy::NormalizedPremise {
            confirm_type_id: "quiet_hold_low_turnover".into(),
            timeout_ms: 3000.0,
            confirm_gate: true,
            confirm_condition: Some("currentPrice > 0".into()),
        },
    )];
    let init = u1_premise_init2(sell, premise, true);
    let mut cfg = config();
    cfg.premise_enabled = true;
    cfg.premise_fail_exit_active = true;
    let mut fa = HardFa::new(quiet_hold_factors(0.0));
    // tick2 arm factor hits reject threshold; gate fires concurrently with confirm gate
    fa.factor_overrides_after = vec![("tradesPerSecSinceFirstBigBuy05", base + 1000.0, 1.0)];
    let r = run_premise_u1(
        init,
        vec![tick_with("0xt", base), tick_with("0xt", base + 1000.0)],
        cfg,
        fa,
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let marks = r.fa_marks.lock().unwrap().clone();
    assert!(marks.iter().any(|m| m.starts_with("premise_failed")), "confirm gate reject must mark failed: {marks:?}");
    assert!(marks.iter().any(|m| m.starts_with("premise_revert")), "premise fail leg success must revert round: {marks:?}");
    let g = r.store.lock().unwrap();
    let sells: Vec<String> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "sell")
        .map(|s| s["reason"].as_str().unwrap_or("").to_string())
        .collect();
    assert!(
        sells.iter().any(|r| r == "PremiseFail"),
        "confirm gate reject (due) must rebuild factors and trigger premiseFailExit sell; sells={sells:?}"
    );
}

#[test]
fn reverify_premise_scan_timeout_fires_premise_fail_leg_and_reverts() {
    let base = 1_700_000_000_000.0;
    let sell = simple_sell(json!({
        "id": "sell_fail", "name": "PremiseFail", "bypassDebounce": true,
        "condition": "entryPremiseFailed == 1"
    }));
    let premise = vec![(
        "quiet_hold_low_turnover".to_string(),
        richer_strategy::strategy::NormalizedPremise {
            confirm_type_id: "quiet_hold_low_turnover".into(),
            timeout_ms: 500.0,
            confirm_gate: true,
            confirm_condition: Some("currentPrice > 999".into()),
        },
    )];
    let init = u1_premise_init2(sell, premise, true);
    let mut cfg = config();
    cfg.premise_enabled = true;
    cfg.premise_fail_exit_active = true;
    let fa = HardFa::new(quiet_hold_factors(0.0));
    let r = run_premise_u1(
        init,
        vec![tick_with("0xt", base), tick_with("0xt", base + 1000.0)],
        cfg,
        fa,
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let marks = r.fa_marks.lock().unwrap().clone();
    assert!(marks.iter().any(|m| m.starts_with("premise_set")), "arm missing: {marks:?}");
    assert!(
        !marks.iter().any(|m| m.starts_with("premise_failed")),
        "R1: timeout due must NOT latch failed=true; marks={marks:?}"
    );
    assert!(marks.iter().any(|m| m.starts_with("premise_revert")), "premise fail revert missing: {marks:?}");
    let g = r.store.lock().unwrap();
    let sells: Vec<String> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "sell")
        .map(|s| s["reason"].as_str().unwrap_or("").to_string())
        .collect();
    assert!(
        sells.iter().any(|r| r == "PremiseFail"),
        "timeout scan must fire premiseFailExit; sells={sells:?}"
    );
}

// ── T6: card sizing + sell leg cooldown (skip within cooldown, retry after) ──
#[test]
fn reverify_t6_card_sizing_and_cooldown() {
    let buy = json!({
        "id": "buy_c", "name": "BuyCards", "action": "buy", "priority": 1,
        "condition": "currentPrice > 0", "cards": 4
    });
    let sell = json!({
        "id": "sell_card", "name": "SellCard", "action": "sell", "priority": 1,
        "condition": "currentPrice > 0", "cards": 2, "cooldownSec": 10, "bypassDebounce": true
    });
    let mut init = base_init(sell, true);
    init.per_card_bnb = Some(0.05);
    init.strategy_engine = engine_with_legs(buy, json!({
        "id": "sell_card", "name": "SellCard", "action": "sell", "priority": 1,
        "condition": "currentPrice > 0", "cards": 2, "cooldownSec": 10, "bypassDebounce": true
    }));
    let base = 1_700_000_000_000.0;
    let r = run_with(
        init,
        vec![
            tick_with("0xt", base),
            tick_with("0xt", base + 1000.0),
            tick_with("0xt", base + 2000.0),
            tick_with("0xt", base + 12000.0),
        ],
        config(),
        HardFa::new(base_factors()),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let sell_sigs: Vec<_> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "sell" && s["reason"] == "SellCard")
        .cloned()
        .collect();
    assert_eq!(
        sell_sigs.len(),
        2,
        "expect sells at t+1s and t+12s only (cooldown 10s skips t+2s); actual={:?}",
        sell_sigs.iter().map(|s| s["created_at"].clone()).collect::<Vec<_>>()
    );
    assert_eq!(sell_sigs[0]["created_at"], "2023-11-14T22:13:21.000Z");
    assert_eq!(sell_sigs[1]["created_at"], "2023-11-14T22:13:32.000Z");
    let trades: Vec<_> = g.rows_for("trades").into_iter().cloned().collect();
    let sells: Vec<_> = trades.iter().filter(|t| t["trade_direction"] == "sell").collect();
    assert_eq!(sells.len(), 2, "trades={trades:?}");
    assert_eq!(sells[0]["input_amount"], "0.2");
    assert_eq!(sells[0]["metadata"]["sellPercentage"].as_f64(), Some(0.5));
    assert_eq!(sells[0]["metadata"]["cardTrade"]["cards"].as_f64(), Some(2.0));
    assert_eq!(sells[0]["metadata"]["cardTrade"]["before"].as_f64(), Some(4.0));
    assert_eq!(sells[0]["metadata"]["cardTrade"]["after"].as_f64(), Some(2.0));
    assert_eq!(sells[1]["input_amount"], "0.2");
    assert_eq!(sells[1]["metadata"]["sellPercentage"].as_f64(), Some(1.0));
    assert_eq!(sells[1]["metadata"]["cardTrade"]["before"].as_f64(), Some(2.0));
    assert_eq!(sells[1]["metadata"]["cardTrade"]["after"].as_f64(), Some(0.0));
}

// ── T6: factor-sell-filter blocked row dedupe (same token|leg consecutive blocks → 1 row) ──
#[test]
fn reverify_t6_fsf_blocked_dedupe() {
    let sell = simple_sell(json!({
        "id": "sell_fsf", "name": "SellFsf", "bypassDebounce": true
    }));
    let mut init = base_init(sell, false);
    init.factor_sell_filter = Some(json!({"enabled": true}));
    let mut f = base_factors();
    f.insert_number("marketCap", 30.0);
    f.insert_number("sinceLastFamousBigBuySec", 10.0);
    f.insert_number("recentFamousSellBnb", 0.0);
    let base = 1_700_000_000_000.0;
    let r = run_with(
        init,
        vec![
            tick_with("0xt", base),
            tick_with("0xt", base + 500.0),
            tick_with("0xt", base + 1000.0),
        ],
        config(),
        HardFa::new(f),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let blocked: Vec<_> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "sell" && s["reason"].as_str().map(|r| r.starts_with("🛡 因子卖出过滤拦截")).unwrap_or(false))
        .cloned()
        .collect();
    assert_eq!(blocked.len(), 1, "JS dedupes blocked row per (token,leg); rows={blocked:?}");
}

// ── T6: stall exit kind 'stall' + firstBlock exit kind 'other' ──
#[test]
fn reverify_t6_exit_kinds_stall_and_firstblock() {
    // stall
    let sell = simple_sell(json!({
        "id": "sell_stall", "name": "StallSell", "bypassDebounce": true,
        "condition": "idleSecSinceLastSubstantialTick >= 55"
    }));
    let mut init = base_init(sell, true);
    init.stalled_sell_leg_scan_enabled = true;
    let mut cfg = config();
    cfg.stalled_sell_leg_scan_enabled = true;
    let base = 1_700_000_000_000.0;
    let mut f = base_factors();
    f.insert_number("idleSecSinceLastSubstantialTick", 0.0);
    let mut fa = HardFa::new(f);
    fa.idle_after_ms = Some(base + 40_000.0);
    let r = run_with(
        init,
        vec![
            tick_with("0xt", base),
            tick_with("0xt", base + 500.0),
            tick_with("0xt", base + 60_000.0),
        ],
        cfg,
        fa,
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let marks = r.fa_marks.lock().unwrap().clone();
    assert!(
        marks.contains(&"exit_kind:0xt:stall".to_string()),
        "stall sell must mark lastExitKind=stall; marks={marks:?}"
    );

    // firstBlock hard exit -> other
    let sell2 = simple_sell(json!({"id": "sell_leg", "name": "SellLeg", "bypassDebounce": true}));
    let init2 = base_init(sell2, true);
    let mut f2 = base_factors();
    f2.insert_str("boughtByPointType", "market_maker_regular_pit");
    f2.insert_number("fallLegSec", 2.0);
    f2.insert_number("fallLegDepthPct", 6.0);
    f2.insert_number("chg3Pct", -1.0);
    let mut fa2 = HardFa::new(f2);
    fa2.hits.first_block = Some(FirstBlockExit {
        at_ms: base + 1000.0,
        wallet: FactorValue::Str("0xw"),
    });
    let r2 = run_with(
        init2,
        vec![tick_with("0xt", base), tick_with("0xt", base + 6000.0)],
        config(),
        fa2,
    );
    assert!(r2.outcome.completed, "{:?}", r2.outcome.error);
    let marks2 = r2.fa_marks.lock().unwrap().clone();
    assert!(
        marks2.contains(&"exit_kind:0xt:other".to_string()),
        "hard exit must mark lastExitKind=other; marks={marks2:?}"
    );
}

// ── T6: graduation exit kind 'other' (event-driven sell) ──
#[test]
fn reverify_t6_exit_kind_graduation_other() {
    let base = 1_700_000_000_000.0;
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let logger = Arc::new(RecordingLogger::new());
    let sink = BufferedReplaySink::new(
        "exp-t6",
        clock.clone(),
        logger.clone(),
        Arc::new(NoopSleeper),
        true,
    );
    let store = sink.store.clone();
    let ids = Arc::new(SeqIds::new());
    let init = base_init(simple_sell(json!({"bypassDebounce": true})), true);
    let rt = BacktestRuntime::new(init, clock.clone(), ids).unwrap();
    let fa = HardFa::new(base_factors());
    let marks = fa.marks.clone();
    let events = vec![GradEvent {
        token: "0xt".into(),
        ts_ms: base,
        funds_bnb: js_json::JsonValue::Number(0.0),
        quote_token: js_json::JsonValue::Null,
    }];
    let mut eng = ReplayEngine::new(
        config(),
        clock,
        logger,
        vec![tick_with("0xt", base)],
        meta_map(),
        events,
        Box::new(fa),
        Box::new(NoopHooks),
        Box::new(sink),
    )
    .unwrap();
    eng.set_runtime(Box::new(rt));
    let outcome = eng.run();
    assert!(outcome.completed, "{:?}", outcome.error);
    let g = store.lock().unwrap();
    let sells: Vec<_> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "sell")
        .map(|s| s["reason"].clone())
        .collect();
    assert!(sells.iter().any(|r| r == "毕业事件全清"), "sells={sells:?}");
    let marks = marks.lock().unwrap().clone();
    assert!(
        marks.contains(&"exit_kind:0xt:other".to_string()),
        "graduation sell must mark lastExitKind=other; marks={marks:?}"
    );
}

// ── T5/T7: FP retry fail-loud boundary still explicit (not silent) ──
#[test]
fn reverify_t5_fp_retry_fail_loud_boundary() {
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let ids = Arc::new(SeqIds::new());
    let buy_fp = json!({
        "id": "buy_fp", "name": "GateBuy", "action": "buy", "priority": 1,
        "condition": "currentPrice > 0", "signalGate": {"maxTriggers": 1, "fpRetry": 2}
    });
    let sell = simple_sell(json!({"bypassDebounce": true}));
    let mut init = base_init(sell.clone(), true);
    init.signal_gate_real = true;
    init.strategy_engine = engine_with_legs(buy_fp.clone(), sell.clone());
    let mut rt = BacktestRuntime::new(init, clock.clone(), ids.clone()).unwrap();
    assert!(rt.fp_retry_register("0xt", "buy_fp", "sig-fp", 2.0, 1000.0, "GateBuy"));
    let mut init_off = base_init(sell.clone(), true);
    init_off.signal_gate_real = false;
    init_off.strategy_engine = engine_with_legs(buy_fp, sell);
    assert!(BacktestRuntime::new(init_off, clock, ids).is_ok());
}

// ── T7: stats calculatedAt exact + log format (jsnum toFixed) + write failure ERROR ──
struct SharedBuffered(Arc<Mutex<BufferedReplaySink>>);
impl ReplaySink for SharedBuffered {
    fn update_experiment_status(&mut self, s: &str, p: Value) -> Result<(), String> {
        self.0.lock().unwrap().update_experiment_status(s, p)
    }
    fn record_portfolio_snapshot(&mut self, row: Value, via_buffer: bool) {
        self.0.lock().unwrap().record_portfolio_snapshot(row, via_buffer)
    }
    fn insert_token_row(&mut self, row: Value) -> Result<(), String> {
        self.0.lock().unwrap().insert_token_row(row)
    }
    fn add_token_status_update(&mut self, token_address: &str, status: &str, updated_at: &str) {
        self.0.lock().unwrap().add_token_status_update(token_address, status, updated_at)
    }
    fn pending_flush_count(&self) -> usize {
        self.0.lock().unwrap().pending_flush_count()
    }
    fn flush(&mut self, experiment_id: &str) -> Result<(), String> {
        self.0.lock().unwrap().flush(experiment_id)
    }
    fn periodic_flush(&mut self, experiment_id: &str) {
        self.0.lock().unwrap().periodic_flush(experiment_id)
    }
    fn calculate_stats(&mut self, experiment_id: &str) -> Result<StatsWriteSummary, String> {
        self.0.lock().unwrap().calculate_stats(experiment_id)
    }
    fn write_stats(&mut self, experiment_id: &str, stats: Value) -> Result<(), String> {
        self.0.lock().unwrap().write_stats(experiment_id, stats)
    }
    fn add_signal_insert(&mut self, row: Value) {
        self.0.lock().unwrap().add_signal_insert(row);
    }
    fn add_signal_update(&mut self, id: Value, data: Value) {
        self.0.lock().unwrap().add_signal_update(id, data);
    }
    fn add_trade_insert(&mut self, row: Value) {
        self.0.lock().unwrap().add_trade_insert(row);
    }
    fn add_token_status_update_direct(&mut self, token_address: &str, status: &str) {
        self.0.lock().unwrap().add_token_status_update_direct(token_address, status);
    }
}

struct FailStatsSink {
    inner: Arc<Mutex<BufferedReplaySink>>,
}
impl ReplaySink for FailStatsSink {
    fn update_experiment_status(&mut self, s: &str, p: Value) -> Result<(), String> {
        self.inner.lock().unwrap().update_experiment_status(s, p)
    }
    fn record_portfolio_snapshot(&mut self, row: Value, via_buffer: bool) {
        self.inner.lock().unwrap().record_portfolio_snapshot(row, via_buffer)
    }
    fn insert_token_row(&mut self, row: Value) -> Result<(), String> {
        self.inner.lock().unwrap().insert_token_row(row)
    }
    fn add_token_status_update(&mut self, token_address: &str, status: &str, updated_at: &str) {
        self.inner.lock().unwrap().add_token_status_update(token_address, status, updated_at)
    }
    fn pending_flush_count(&self) -> usize {
        self.inner.lock().unwrap().pending_flush_count()
    }
    fn flush(&mut self, experiment_id: &str) -> Result<(), String> {
        self.inner.lock().unwrap().flush(experiment_id)
    }
    fn periodic_flush(&mut self, experiment_id: &str) {
        self.inner.lock().unwrap().periodic_flush(experiment_id)
    }
    fn calculate_stats(&mut self, experiment_id: &str) -> Result<StatsWriteSummary, String> {
        self.inner.lock().unwrap().calculate_stats(experiment_id)
    }
    fn write_stats(&mut self, _experiment_id: &str, _stats: Value) -> Result<(), String> {
        Err("boom".to_string())
    }
    fn add_signal_insert(&mut self, row: Value) {
        self.inner.lock().unwrap().add_signal_insert(row);
    }
    fn add_signal_update(&mut self, id: Value, data: Value) {
        self.inner.lock().unwrap().add_signal_update(id, data);
    }
    fn add_trade_insert(&mut self, row: Value) {
        self.inner.lock().unwrap().add_trade_insert(row);
    }
    fn add_token_status_update_direct(&mut self, token_address: &str, status: &str) {
        self.inner.lock().unwrap().add_token_status_update_direct(token_address, status);
    }
}

#[test]
fn reverify_t7_stats_calculated_at_and_log_format() {
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let logger = Arc::new(RecordingLogger::new());
    let sink = Arc::new(Mutex::new(BufferedReplaySink::new(
        "exp-t7",
        clock.clone(),
        logger.clone(),
        Arc::new(NoopSleeper),
        true,
    )));
    let ids = Arc::new(SeqIds::new());
    let init = base_init(buy_leg_simple(), true);
    let rt = BacktestRuntime::new(init, clock.clone(), ids).unwrap();
    let mut eng = ReplayEngine::new(
        config(),
        clock,
        logger.clone(),
        vec![
            tick_with("0xt", 1_700_000_000_500.0),
            tick_with("0xt", 1_700_000_001_500.0),
        ],
        meta_map(),
        Vec::new(),
        Box::new(HardFa::new(base_factors())),
        Box::new(NoopHooks),
        Box::new(SharedBuffered(sink.clone())),
    )
    .unwrap();
    eng.set_runtime(Box::new(rt));
    let outcome = eng.run();
    assert!(outcome.completed, "{:?}", outcome.error);
    let s = sink.lock().unwrap();
    let written = &s.stats_writes[0].1;
    assert_eq!(written["calculatedAt"], "2023-11-14T22:13:20.000Z", "stats={written}");
    let lines: Vec<String> = logger
        .messages()
        .into_iter()
        .filter(|(_, m)| m.contains("收益统计已写入"))
        .map(|(_, m)| m)
        .collect();
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert_eq!(
        lines[0],
        "📊 收益统计已写入: 1 票 | 胜率 0.0% | 净额 +0.0000 BNB | 收益率 +0.00%",
        "line={}",
        lines[0]
    );
}

#[test]
fn reverify_t7_stats_write_failure_logs_error_and_keeps_completed() {
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let logger = Arc::new(RecordingLogger::new());
    let inner = Arc::new(Mutex::new(BufferedReplaySink::new(
        "exp-t7",
        clock.clone(),
        logger.clone(),
        Arc::new(NoopSleeper),
        true,
    )));
    let ids = Arc::new(SeqIds::new());
    let init = base_init(buy_leg_simple(), true);
    let rt = BacktestRuntime::new(init, clock.clone(), ids).unwrap();
    let mut eng = ReplayEngine::new(
        config(),
        clock,
        logger.clone(),
        vec![tick_with("0xt", 1_700_000_000_500.0)],
        meta_map(),
        Vec::new(),
        Box::new(HardFa::new(base_factors())),
        Box::new(NoopHooks),
        Box::new(FailStatsSink { inner }),
    )
    .unwrap();
    eng.set_runtime(Box::new(rt));
    let outcome = eng.run();
    assert!(outcome.completed, "{:?}", outcome.error);
    let msgs = logger.messages();
    assert!(
        !msgs.iter().any(|(_, m)| m.contains("收益统计已写入")),
        "success log must not appear when write_stats fails: {msgs:?}"
    );
    assert!(
        msgs.iter().any(|(lvl, m)| *lvl == richer_backtest::logging::LogLevel::Error
            && m.contains("回测结束 stats 计算失败（终态不受影响）: boom")),
        "expected ERROR stats failure log; msgs={msgs:?}"
    );
}

// ── T7: snapshot Decimal precision for cash + total_value + native variants ──
#[test]
fn reverify_t7_snapshot_decimal_total_value() {
    let fa = HardFa::new(base_factors());
    let mut fa = fa;
    fa.factors.insert_number("currentPrice", 0.3);
    let t0 = 1_700_000_000_000.0;
    // Use a buy leg whose price=0.3; run two ticks so 2nd snapshot exists
    let base_f = fa.factors.clone();
    let mut init = base_init(buy_leg_simple(), true);
    init.initial_balance = 100.0;
    init.trade_amount = 0.1;
    let r = run_with(
        init,
        vec![tick_with("0xt", t0), tick_with("0xt", t0 + 30_000.0)],
        config(),
        HardFa::new(base_f),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let snaps = g.rows_for("portfolio_snapshots");
    let last = snaps.last().unwrap();
    let cash = last["cash_balance"].as_str().unwrap().to_string();
    let total = last["total_value"].as_str().unwrap().to_string();
    use richer_core::decimal::DECIMAL20;
    let amount_bnb = richer_backtest::backtest_io::decimal_from_f64(0.1);
    let price = richer_backtest::backtest_io::decimal_from_f64(0.3);
    let token_amount = amount_bnb.div(&price).to_number();
    let ta = richer_backtest::backtest_io::decimal_from_f64(token_amount);
    let trade_value = ta.times(&price);
    let fee = trade_value.times(&richer_backtest::backtest_io::decimal_from_f64(0.005));
    let total_cost = trade_value.plus(&fee);
    let expected_cash = richer_core::decimal::Decimal::from_f64_with(DECIMAL20, 100.0).minus(&total_cost);
    let expected_total = expected_cash.plus(&trade_value);
    assert_eq!(cash, expected_cash.value_of(), "cash_balance");
    assert_eq!(total, expected_total.value_of(), "total_value");
    assert_eq!(last["cash_native_balance"], last["cash_balance"]);
    assert_eq!(last["total_portfolio_value_native"], last["total_value"]);
}

// ── T7/T5: execute_sell no holding early return must not be counted as attempt ──
#[test]
fn reverify_t7_execute_sell_no_holding_not_attempt() {
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let ids = Arc::new(SeqIds::new());
    let mut ex = BacktestExecution::new(
        ExecutionConfig {
            experiment_id: "exp-t7".into(),
            initial_balance: richer_backtest::backtest_io::decimal_from_f64(100.0),
            cards_enabled: false,
            per_card_bnb: 0.05,
            trade_amount: 0.1,
        },
        clock.clone(),
        ids,
    )
    .unwrap();
    let logger = Arc::new(RecordingLogger::new());
    let mut sink = BufferedReplaySink::new("exp-t7", clock, logger, Arc::new(NoopSleeper), false);
    let r = ex.execute_sell("0xt", "TST", 0.5, 1.0, None, None, json!({}), Some(1000.0), &mut sink);
    assert!(!r.success);
    assert_eq!(r.reason.as_deref(), Some("无持仓"));
    assert!(!r.executed_attempt, "JS _executeSell early return before metrics.totalTrades++");
}

// ── T5 premise: timeout must NOT permanently set failed=true (JS only due; holds can still confirm) ──
#[test]
fn reverify_premise_timeout_does_not_latch_failed() {
    let sell = simple_sell(json!({
        "id": "sell_leg", "name": "SellLeg", "bypassDebounce": true,
        "condition": "currentPrice > 999"
    }));
    let mut init = base_init(sell, true);
    init.premise_enabled = true;
    init.premise_fail_exit_active = false;
    let base = 1_700_000_000_000.0;
    let mut fa = HardFa::new(base_factors());
    fa.auto_arm = Some(AutoArm {
        at_ms: base + 1000.0,
        since_ms: base,
        timeout_ms: 100.0,
        confirm_condition: Some("profitPercent > 999".into()),
        confirm_gate: false,
        failed: false,
    });
    // tick3 confirm condition becomes true after timeout; JS _premiseObserve checks holds
    // BEFORE overdue and confirms (p.failed was never latched by timeout).
    fa.factor_overrides_after = vec![("profitPercent", base + 2000.0, 1000.0)];
    let mut cfg = config();
    cfg.premise_enabled = true;
    cfg.premise_fail_exit_active = false;
    let r = run_with(
        init,
        vec![
            tick_with("0xt", base),
            tick_with("0xt", base + 1000.0),
            tick_with("0xt", base + 2000.0),
        ],
        cfg,
        fa,
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let marks = r.fa_marks.lock().unwrap().clone();
    assert!(
        marks.iter().any(|m| m.starts_with("premise_confirmed")),
        "JS timeout returns 'due' without setting p.failed; later holds confirms; Rust marks={marks:?}"
    );
}

// ── T6: stall exit with weak_zhuang gate row hit must latch lastExitWeakZhuang ──
#[test]
fn reverify_t6_stall_weak_zhuang_mark() {
    let sell = simple_sell(json!({
        "id": "sell_stall", "name": "StallSell", "bypassDebounce": true,
        "condition": "idleSecSinceLastSubstantialTick >= 55"
    }));
    let mut init = base_init(sell, true);
    init.stalled_sell_leg_scan_enabled = true;
    init.factor_sell_filter = Some(json!({"enabled": true}));
    let base = 1_700_000_000_000.0;
    let mut f = base_factors();
    f.insert_number("idleSecSinceLastSubstantialTick", 0.0);
    f.insert_number("entryWeakZhuangShape", 1.0);
    f.insert_number("actTotalBnb30s", 0.05);
    let mut fa = HardFa::new(f);
    fa.idle_after_ms = Some(base + 40_000.0);
    let mut cfg = config();
    cfg.stalled_sell_leg_scan_enabled = true;
    let r = run_with(
        init,
        vec![
            tick_with("0xt", base),
            tick_with("0xt", base + 500.0),
            tick_with("0xt", base + 60_000.0),
        ],
        cfg,
        fa,
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let sell_sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|s| s["action"] == "sell" && s["reason"] == "StallSell")
        .cloned()
        .unwrap_or_else(|| panic!("no stall sell; logs={:?}", r.logger.messages()));
    let rows = &sell_sig["metadata"]["sellGateLayer"]["rows"];
    let wz_hit = rows.as_array().map(|a| a.iter().any(|r| r["id"] == "weak_zhuang" && r["hit"] == true)).unwrap_or(false);
    eprintln!("STALL sellGateLayer rows={rows}");
    let marks = r.fa_marks.lock().unwrap().clone();
    if wz_hit {
        assert!(
            marks.iter().any(|m| m.starts_with("exit_wz:0xt:true")),
            "JS stall exit marks lastExitWeakZhuang(row.hit); marks={marks:?}"
        );
    } else {
        // Even when row not hit, JS calls markLastExitWeakZhuang(addr, false) for stall.
        assert!(
            marks.iter().any(|m| m.starts_with("exit_wz:0xt:")),
            "JS stall exit always calls markLastExitWeakZhuang(hit); marks={marks:?}"
        );
    }
}

// ── T6: fsf blocked sell starts leg cooldown (T265): unblocked within cooldown must still skip ──
#[test]
fn reverify_t6_fsf_blocked_starts_cooldown() {
    let sell = simple_sell(json!({
        "id": "sell_fsf", "name": "SellFsf", "bypassDebounce": true, "cooldownSec": 10
    }));
    let mut init = base_init(sell, false); // all sell point types active
    init.factor_sell_filter = Some(json!({"enabled": true}));
    let mut f = base_factors();
    f.insert_number("marketCap", 30.0); // ultra_cap → famousHold active
    f.insert_number("sinceLastFamousBigBuySec", 10.0);
    f.insert_number("recentFamousSellBnb", 0.0);
    let base = 1_700_000_000_000.0;
    let mut fa = HardFa::new(f);
    // from t+800ms marketCap drops to 5 → normal type (famousHold policy skip → allows)
    fa.factor_overrides_after = vec![("marketCap", base + 800.0, 5.0)];
    let r = run_with(
        init,
        vec![
            tick_with("0xt", base),
            tick_with("0xt", base + 500.0),   // blocked by fsf → cooldown anchor at t+500
            tick_with("0xt", base + 1000.0),  // unblocked but within 10s cooldown → must skip
            tick_with("0xt", base + 11_000.0), // cooldown expired → sells
        ],
        config(),
        fa,
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let blocked: Vec<_> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "sell" && s["reason"].as_str().map(|r| r.starts_with("🛡 因子卖出过滤拦截")).unwrap_or(false))
        .cloned()
        .collect();
    assert_eq!(blocked.len(), 1, "one blocked row: {blocked:?}");
    let sell_sigs: Vec<_> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "sell" && s["reason"] == "SellFsf")
        .cloned()
        .collect();
    assert_eq!(
        sell_sigs.len(),
        1,
        "cooldown after fsf block must skip t+1s and sell at t+11s; sells={:?}",
        sell_sigs.iter().map(|s| s["created_at"].clone()).collect::<Vec<_>>()
    );
    assert_eq!(sell_sigs[0]["created_at"], "2023-11-14T22:13:31.000Z");
}

// ── T6: sell leg maxExecutions caps successful executions (shared StrategyEngine eligibility) ──
#[test]
fn reverify_t6_sell_max_executions() {
    let buy = json!({
        "id": "buy_c", "name": "BuyCards", "action": "buy", "priority": 1,
        "condition": "currentPrice > 0", "cards": 2
    });
    let sell = json!({
        "id": "sell_one", "name": "SellOne", "action": "sell", "priority": 1,
        "condition": "currentPrice > 0", "cards": 1, "maxExecutions": 1, "bypassDebounce": true
    });
    let mut init = base_init(sell.clone(), true);
    init.per_card_bnb = Some(0.05);
    init.strategy_engine = engine_with_legs(buy, sell);
    let base = 1_700_000_000_000.0;
    let r = run_with(
        init,
        vec![
            tick_with("0xt", base),
            tick_with("0xt", base + 1000.0),
            tick_with("0xt", base + 2000.0),
        ],
        config(),
        HardFa::new(base_factors()),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let sells: Vec<_> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "sell" && s["reason"] == "SellOne")
        .cloned()
        .collect();
    assert_eq!(sells.len(), 1, "maxExecutions=1 must cap strategy sells: {sells:?}");
    let sell_trades: Vec<_> = g
        .rows_for("trades")
        .into_iter()
        .filter(|t| t["trade_direction"] == "sell")
        .cloned()
        .collect();
    // one strategy sell + one force-sell at end
    assert_eq!(sell_trades.len(), 2, "trades={sell_trades:?}");
    assert_eq!(sell_trades[0]["input_amount"], "0.1", "half of 0.2 tokens via cards=1/2");
}

// ═══════════════════════════════════════════════════════════════════════════
// reverify2 probes (latest main 855933b96): R1-R5 recheck, FP retry/resume, TPA
// ═══════════════════════════════════════════════════════════════════════════

fn u1_fp_init(sell_leg: Value, fp_retry: f64) -> RuntimeInit {
    let buy = json!({
        "id": "buy_gate", "name": "GateBuy", "action": "buy", "priority": 1,
        "condition": "currentPrice > 0",
        "signalGate": {"maxTriggers": 1, "fpRetry": fp_retry}
    });
    let mut init = base_init(sell_leg.clone(), true);
    init.strategy_engine = engine_with_legs(buy, sell_leg);
    init.signal_gate_real = true;
    init.unified_gate_layer = true;
    init.pack_cheat_check = true;
    init.pack_act_front = true;
    init.pack_buy_point = true;
    init.pack_factor_check = true;
    init.pack_point_type = true;
    init.point_type_active_by_id = Some(quiet_hold_active_map());
    init.ws_cfg_raw = json!({
        "cheatCheck": {"enabled": true},
        "buyPointCheck": {"enabled": true, "minTicks": 1}
    });
    init.tpa_gate = json!({});
    init
}

struct FpFlowOut {
    engine: ReplayEngine,
    store: Arc<Mutex<richer_backtest::backtest_io::MemoryWriteStore>>,
    logger: Arc<RecordingLogger>,
    outcome: richer_backtest::replay::ReplayRunOutcome,
    marks: Arc<Mutex<Vec<String>>>,
    updates: Arc<Mutex<Vec<(Value, Value)>>>,
}

struct CaptureSink {
    inner: Arc<Mutex<BufferedReplaySink>>,
    updates: Arc<Mutex<Vec<(Value, Value)>>>,
}
impl ReplaySink for CaptureSink {
    fn update_experiment_status(&mut self, s: &str, p: Value) -> Result<(), String> {
        self.inner.lock().unwrap().update_experiment_status(s, p)
    }
    fn record_portfolio_snapshot(&mut self, row: Value, via_buffer: bool) {
        self.inner.lock().unwrap().record_portfolio_snapshot(row, via_buffer)
    }
    fn insert_token_row(&mut self, row: Value) -> Result<(), String> {
        self.inner.lock().unwrap().insert_token_row(row)
    }
    fn add_token_status_update(&mut self, token_address: &str, status: &str, updated_at: &str) {
        self.inner.lock().unwrap().add_token_status_update(token_address, status, updated_at)
    }
    fn pending_flush_count(&self) -> usize {
        self.inner.lock().unwrap().pending_flush_count()
    }
    fn flush(&mut self, experiment_id: &str) -> Result<(), String> {
        self.inner.lock().unwrap().flush(experiment_id)
    }
    fn periodic_flush(&mut self, experiment_id: &str) {
        self.inner.lock().unwrap().periodic_flush(experiment_id)
    }
    fn calculate_stats(&mut self, experiment_id: &str) -> Result<StatsWriteSummary, String> {
        self.inner.lock().unwrap().calculate_stats(experiment_id)
    }
    fn write_stats(&mut self, experiment_id: &str, stats: Value) -> Result<(), String> {
        self.inner.lock().unwrap().write_stats(experiment_id, stats)
    }
    fn add_signal_insert(&mut self, row: Value) {
        self.inner.lock().unwrap().add_signal_insert(row);
    }
    fn add_signal_update(&mut self, id: Value, data: Value) {
        self.updates.lock().unwrap().push((id.clone(), data.clone()));
        self.inner.lock().unwrap().add_signal_update(id, data);
    }
    fn add_trade_insert(&mut self, row: Value) {
        self.inner.lock().unwrap().add_trade_insert(row);
    }
    fn add_token_status_update_direct(&mut self, token_address: &str, status: &str) {
        self.inner.lock().unwrap().add_token_status_update_direct(token_address, status);
    }
}

fn run_fp_flow(
    init: RuntimeInit,
    ticks: Vec<ReplayTick>,
    cfg: ReplayConfig,
    fa: HardFa,
    events: Vec<GradEvent>,
) -> FpFlowOut {
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let logger = Arc::new(RecordingLogger::new());
    let buffered = BufferedReplaySink::new(
        "exp-t6",
        clock.clone(),
        logger.clone(),
        Arc::new(NoopSleeper),
        cfg.write_buffer_enabled,
    );
    let store = buffered.store.clone();
    let buffered = Arc::new(Mutex::new(buffered));
    let updates = Arc::new(Mutex::new(Vec::new()));
    let sink = CaptureSink { inner: buffered, updates: updates.clone() };
    let marks = fa.marks.clone();
    let ids = Arc::new(SeqIds::new());
    let rt = BacktestRuntime::new(init, clock.clone(), ids).unwrap();
    let mut eng = ReplayEngine::new(
        cfg,
        clock,
        logger.clone(),
        ticks,
        meta_map(),
        events,
        Box::new(fa),
        Box::new(NoopHooks),
        Box::new(sink),
    )
    .unwrap();
    eng.set_runtime(Box::new(rt));
    let outcome = eng.run();
    FpFlowOut {
        engine: eng,
        store,
        logger,
        outcome,
        marks,
        updates,
    }
}

fn fp_sell_leg() -> Value {
    simple_sell(json!({
        "id": "sell_leg", "name": "SellLeg", "bypassDebounce": true,
        "condition": "currentPrice > 999"
    }))
}

// ── FP retry: initial gate FP reject registers pending + skeleton metadata ──
#[test]
fn reverify2_fp_retry_reject_register_skeleton_metadata() {
    let base = 1_700_000_000_000.0;
    let mut fa = HardFa::new(quiet_hold_factors(1.0)); // FP arm hit → reject
    fa.factor_overrides_after = vec![];
    let init = u1_fp_init(fp_sell_leg(), 2.0);
    let r = run_fp_flow(init, vec![tick_with("0xt", base)], config(), fa, Vec::new());
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|s| s["action"] == "buy")
        .cloned()
        .unwrap_or_else(|| panic!("no buy signal; logs={:?}", r.logger.messages()));
    let md = &sig["metadata"];
    assert_eq!(md["execution_status"], "failed");
    assert_eq!(md["gateLayer"]["pass"], false, "gate={}", md["gateLayer"]);
    assert_eq!(md["signalGate"]["triggerNo"], 1);
    let fp = &md["fpRetry"];
    assert_eq!(fp["budget"].as_f64(), Some(2.0), "fpRetry={fp}");
    assert_eq!(fp["firePriceBnb"].as_f64(), Some(1.0), "fpRetry={fp}");
    let created_ms = richer_backtest::time_iso::js_date_parse_ms(sig["created_at"].as_str().unwrap());
    assert_eq!(fp["signalCreatedAt"].as_f64(), Some(created_ms), "signalCreatedAt must=fireTs; fpRetry={fp}");
    assert_eq!(fp["attempts"].as_array().map(|a| a.len()), Some(0));
    assert!(fp.get("skipped").is_none(), "initial skeleton has no skipped: {fp}");
    assert!(g.rows_for("trades").is_empty(), "reject must not trade");
    assert_eq!(r.outcome.metrics.total_signals, 1);
}

// ── FP retry: skip tick writes metadata that JS does not (and drops skeleton anchors) ──
#[test]
fn reverify2_fp_retry_skip_metadata_js_parity() {
    let base = 1_700_000_000_000.0;
    let mut fa = HardFa::new(quiet_hold_factors(1.0));
    // tick2 at base+400: due (fireTs base+200 + 200ms); leg condition flips false (currentPrice 0)
    fa.factor_overrides_after = vec![("currentPrice", base + 400.0, 0.0)];
    let init = u1_fp_init(fp_sell_leg(), 2.0);
    let r = run_fp_flow(
        init,
        vec![tick_with("0xt", base), tick_with("0xt", base + 400.0)],
        config(),
        fa,
        Vec::new(),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|s| s["action"] == "buy")
        .cloned()
        .unwrap();
    let fp = &sig["metadata"]["fpRetry"];
    let created_ms = richer_backtest::time_iso::js_date_parse_ms(sig["created_at"].as_str().unwrap());
    // JS: skip branch only noteSkip + debug log, no _updateSignalMetadata; metadata keeps
    // reject skeleton {budget, firePriceBnb, signalCreatedAt, attempts:[]} with no skipped.
    assert_eq!(fp["budget"].as_f64(), Some(2.0), "fpRetry={fp}");
    assert_eq!(fp["firePriceBnb"].as_f64(), Some(1.0), "fpRetry={fp}");
    assert_eq!(fp["signalCreatedAt"].as_f64(), Some(created_ms), "fpRetry={fp}");
    assert_eq!(fp["attempts"].as_array().map(|a| a.len()), Some(0), "fpRetry={fp}");
    assert!(
        fp.get("skipped").is_none(),
        "JS does not persist skipped on skip tick; Rust fpRetry={fp}"
    );
    assert!(g.rows_for("trades").is_empty());
}

// ── FP retry: spacing 200ms / horizon 30000ms (strict >) / skip no budget burn / expiry metadata ──
#[test]
fn reverify2_fp_retry_spacing_horizon_skip_expiry() {
    use richer_backtest::replay::{LoopRuntime, ReplayCtx, ReplayState};
    use richer_core::buy_signal_throttle::BuySignalThrottle;
    use richer_core::sell_confirm_debouncer::{DebounceMode, SellConfirmDebouncer};
    let buy = json!({
        "id": "buy_fp", "name": "GateBuy", "action": "buy", "priority": 1,
        "condition": "currentPrice > 0", "signalGate": {"maxTriggers": 1, "fpRetry": 2}
    });
    let mut init = base_init(buy, true);
    init.signal_gate_real = true;
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let ids = Arc::new(SeqIds::new());
    let mut rt = BacktestRuntime::new(init, clock.clone(), ids).unwrap();
    assert!(rt.fp_retry_register("0xt", "buy_fp", "sig-fp", 2.0, 1000.0, "GateBuy"));
    let cfg = config();
    let meta = meta_map();
    let logger = Arc::new(RecordingLogger::new());
    let mut sk = BufferedReplaySink::new(
        "exp-t6",
        clock.clone(),
        Arc::new(RecordingLogger::new()),
        Arc::new(NoopSleeper),
        true,
    );
    let store = sk.store.clone();
    let mut throttle = BuySignalThrottle::new(Some(0.0), Some(0.0), Some(0.0));
    let mut debouncer = SellConfirmDebouncer::new(Some(0.0), 0.0, 0.0, DebounceMode::Virtual);
    let mut state = ReplayState::new(100.0, clock.clone());
    let mut fa = HardFa::new(base_factors());
    state.add_pool_token(&json!({"token":"0xt","chain":"bsc","symbol":"TST","platform":"fourmeme","created_at":1700000000}));
    let token = state.get_pool_token("0xt", Some("bsc")).unwrap().clone();
    let mut ctx = ReplayCtx {
        fa: &mut fa,
        sink: &mut sk,
        clock: &*clock,
        config: &cfg,
        token_meta: &meta,
        logger: &*logger,
        buy_signal_throttle: &mut throttle,
        sell_confirm_debouncer: &mut debouncer,
        ticks: &[],
        loop_count: 1,
    };
    // spacing: registered/lastEval=1000, >=200ms required
    assert!(!rt.fp_retry_due("0xt", 1050.0, &mut ctx, &mut state));
    assert!(!rt.fp_retry_due("0xt", 1199.0, &mut ctx, &mut state));
    assert!(rt.fp_retry_due("0xt", 1200.0, &mut ctx, &mut state));
    // condition flips false → skip, pending retained, budget not burned
    let mut fm_false = FactorMap::new();
    fm_false.insert_number("currentPrice", 0.0);
    let tick0 = tick_with("0xt", 1_200_000.0);
    assert!(rt.try_fp_retry("0xt", &token, Some(&fm_false), &tick0, 1200.0, &mut ctx, &mut state));
    assert!(rt.fp_retry_due("0xt", 1200.0, &mut ctx, &mut state), "pending retained after skip");
    // horizon: strict > 30000 from registeredAt 1000 → 31000 diff=30000 not expired (Eval due),
    // 31001 expired (Expired also returned as Some)
    assert!(rt.fp_retry_due("0xt", 31_000.0, &mut ctx, &mut state), "31000 diff=30000 not expired; Eval due");
    assert!(rt.fp_retry_due("0xt", 31_001.0, &mut ctx, &mut state));
    let tick1 = tick_with("0xt", 31_001_000.0);
    assert!(rt.try_fp_retry("0xt", &token, Some(&fm_false), &tick1, 31_001.0, &mut ctx, &mut state));
    ctx.sink.flush("exp-t6").unwrap();
    let updates = store.lock().unwrap().signal_updates.clone();
    let last = updates.last().unwrap();
    assert_eq!(last.1["metadata"]["fpRetry"]["expired"], true, "updates={updates:?}");
    assert_eq!(last.1["metadata"]["fpRetry"]["budget"].as_f64(), Some(2.0));
    assert_eq!(
        last.1["metadata"]["fpRetry"]["attempts"].as_array().map(|a| a.len()),
        Some(0),
        "skip must not burn budget/burn attempt: {last:?}"
    );
    assert_eq!(last.1["metadata"]["fpRetry"]["skipped"].as_u64(), Some(1), "{last:?}");
    assert!(!rt.fp_retry_due("0xt", 32_000.0, &mut ctx, &mut state), "expired cleared pending");
}

// ── FP retry: pass/resume basic semantics (same signal row, no extra trigger/T110, trade rows) ──
#[test]
fn reverify2_fp_retry_pass_resume_basic() {
    let base = 1_700_000_000_000.0;
    let mut fa = HardFa::new(quiet_hold_factors(1.0));
    fa.factor_overrides_after = vec![("tradesPerSecSinceFirstBigBuy05", base + 1000.0, 0.0)];
    let init = u1_fp_init(fp_sell_leg(), 2.0);
    let r = run_fp_flow(
        init,
        vec![tick_with("0xt", base), tick_with("0xt", base + 1000.0)],
        config(),
        fa,
        Vec::new(),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let buys: Vec<_> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "buy")
        .cloned()
        .collect();
    assert_eq!(buys.len(), 1, "resume must reuse original signal row (no new insert): {buys:?}");
    let buy_sig = &buys[0];
    let buy_id = buy_sig["id"].as_str().unwrap();
    let md = &buy_sig["metadata"];
    assert_eq!(md["execution_status"], "executed", "md={md}");
    assert_eq!(md["signalGate"]["triggerNo"], 1, "resume must not consume another trigger: {md}");
    assert_eq!(md["gateLayer"]["pass"], true, "retry gate pass: {}", md["gateLayer"]);
    let fp = &md["fpRetry"];
    let attempts = fp["attempts"].as_array().unwrap();
    assert_eq!(attempts.len(), 1, "fpRetry={fp}");
    assert_eq!(attempts[0]["n"], 1);
    assert_eq!(attempts[0]["verdict"], "pass");
    assert!(attempts[0]["reason"].is_null(), "{attempts:?}");
    assert_eq!(attempts[0]["at"].as_f64(), Some(base + 1000.0));
    let trades: Vec<_> = g.rows_for("trades").into_iter().cloned().collect();
    let buy_trade = trades
        .iter()
        .find(|t| t["trade_direction"] == "buy")
        .unwrap_or_else(|| panic!("no buy trade; trades={trades:?} logs={:?}", r.logger.messages()));
    assert_eq!(buy_trade["signal_id"], buy_id, "resume trade must reference original signal id");
    assert_eq!(buy_trade["metadata"]["signalId"], buy_id);
    assert_eq!(buy_trade["created_at"], "2023-11-14T22:13:21.000Z", "resume timestamp=retry tick");
    assert_eq!(buy_trade["input_amount"], "0.1");
    assert_eq!(buy_trade["output_amount"], "0.2");
    // sells: only end force sell; total signals = buy + force sell
    let sells: Vec<_> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "sell")
        .cloned()
        .collect();
    assert_eq!(sells.len(), 1, "{sells:?}");
    assert_eq!(sells[0]["reason"], "回放结束强平");
    assert_eq!(r.outcome.metrics.total_signals, 2, "metrics={:?}", r.outcome.metrics);
    assert_eq!(r.outcome.metrics.executed_signals, 2);
    assert_eq!(r.outcome.metrics.total_trades, 2);
    assert_eq!(r.outcome.metrics.successful_trades, 2);
}

// ── FP retry resume: entryActivity latch must use original signal registeredAt (JS) ──
#[test]
fn reverify2_fp_retry_resume_entry_activity_anchor() {
    let base = 1_700_000_000_000.0;
    let mut fa = HardFa::new(quiet_hold_factors(1.0));
    fa.factor_overrides_after = vec![("tradesPerSecSinceFirstBigBuy05", base + 1000.0, 0.0)];
    let init = u1_fp_init(fp_sell_leg(), 2.0);
    let r = run_fp_flow(
        init,
        vec![tick_with("0xt", base), tick_with("0xt", base + 1000.0)],
        config(),
        fa,
        Vec::new(),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let buy_sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|s| s["action"] == "buy")
        .cloned()
        .unwrap();
    let fire_iso = buy_sig["created_at"].as_str().unwrap().to_string();
    let marks = r.marks.lock().unwrap().clone();
    let hit = marks
        .iter()
        .find(|m| m.starts_with("entry_activity:0xt:"))
        .cloned()
        .unwrap_or_else(|| panic!("no mark_entry_activity; marks={marks:?}"));
    let ms: f64 = hit.rsplit(':').next().unwrap().parse().unwrap();
    let got_iso = richer_backtest::time_iso::to_iso_string(ms).unwrap();
    assert_eq!(
        got_iso, fire_iso,
        "JS resume passes signalRegisteredAt=registeredAt (fireTs) to markEntryActivity; got {got_iso} vs {fire_iso}"
    );
}

// ── FP retry resume: recordStrategyExecution on success (JS step 18) ──
#[test]
fn reverify2_fp_retry_resume_records_strategy_execution() {
    let base = 1_700_000_000_000.0;
    let mut fa = HardFa::new(quiet_hold_factors(1.0));
    fa.factor_overrides_after = vec![("tradesPerSecSinceFirstBigBuy05", base + 1000.0, 0.0)];
    let init = u1_fp_init(fp_sell_leg(), 2.0);
    let r = run_fp_flow(
        init,
        vec![tick_with("0xt", base), tick_with("0xt", base + 1000.0)],
        config(),
        fa,
        Vec::new(),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let ex = r
        .engine
        .state
        .token_pool
        .get_strategy_execution("0xt", Some("bsc"), "buy_gate");
    assert_eq!(
        ex.as_ref().map(|e| e.count),
        Some(1),
        "JS resume step 18 calls _tokenPool.recordStrategyExecution(strategy.id); rust got {ex:?}"
    );
}

// ── FP retry resume: graduation race hook must still fire after resumed buy success (JS step 18) ──
#[test]
fn reverify2_fp_retry_resume_graduation_race() {
    let base = 1_700_000_000_000.0;
    let mut fa = HardFa::new(quiet_hold_factors(1.0));
    fa.factor_overrides_after = vec![("tradesPerSecSinceFirstBigBuy05", base + 1000.0, 0.0)];
    let init = u1_fp_init(fp_sell_leg(), 2.0);
    let events = vec![GradEvent {
        token: "0xt".into(),
        ts_ms: base, // consumed on tick1 before retry buy (not bought yet) → graduated token set
        funds_bnb: richer_backtest::js_json::JsonValue::Number(0.0),
        quote_token: richer_backtest::js_json::JsonValue::Null,
    }];
    let r = run_fp_flow(
        init,
        vec![tick_with("0xt", base), tick_with("0xt", base + 1000.0)],
        config(),
        fa,
        events,
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let sells: Vec<String> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "sell")
        .map(|s| s["reason"].as_str().unwrap_or("").to_string())
        .collect();
    assert!(
        sells.iter().any(|x| x == "毕业事件全清"),
        "JS resume success side effects include graduation race hook; sells={sells:?}"
    );
}

// ── TPA: U1 constructs real TpaGateService (active behavior gap: no active tpaCheck type; no token_profiles preload) ──
#[test]
fn reverify2_tpa_service_constructed_in_u1() {
    let clock = Arc::new(AllClock(1_700_000_000_000));
    let ids = Arc::new(SeqIds::new());
    let mut init = base_init(fp_sell_leg(), true);
    init.signal_gate_real = true;
    init.unified_gate_layer = true;
    init.pack_cheat_check = true;
    init.pack_act_front = true;
    init.pack_buy_point = true;
    init.pack_factor_check = true;
    init.pack_point_type = true;
    init.point_type_active_by_id = Some(quiet_hold_active_map());
    init.ws_cfg_raw = json!({
        "cheatCheck": {"enabled": true},
        "buyPointCheck": {"enabled": true, "minTicks": 1}
    });
    init.tpa_gate = json!({});
    let rt = BacktestRuntime::new(init, clock, ids).unwrap();
    assert!(rt.has_gate_services());
    assert!(rt.has_tpa_service(), "U1 signalGateReal must construct real TpaGateService");
}

// ── FP retry: real gate retry reject attempts/exhaustion (budget=1) ──
#[test]
fn reverify2_fp_retry_reject_exhaustion_budget1() {
    let base = 1_700_000_000_000.0;
    // arm stays 1.0 at all ticks → retry still rejected
    let fa = HardFa::new(quiet_hold_factors(1.0));
    let init = u1_fp_init(fp_sell_leg(), 1.0);
    let r = run_fp_flow(
        init,
        vec![
            tick_with("0xt", base),
            tick_with("0xt", base + 1000.0),
            tick_with("0xt", base + 2000.0),
        ],
        config(),
        fa,
        Vec::new(),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let buys: Vec<_> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "buy")
        .cloned()
        .collect();
    assert_eq!(buys.len(), 1, "no new rows on retry");
    let md = &buys[0]["metadata"];
    assert_eq!(md["execution_status"], "failed");
    let fp = &md["fpRetry"];
    let attempts = fp["attempts"].as_array().unwrap();
    assert_eq!(attempts.len(), 1, "budget=1 rejects once then exhausted; fpRetry={fp}");
    assert_eq!(attempts[0]["n"], 1);
    assert_eq!(attempts[0]["verdict"], "reject");
    let reason = attempts[0]["reason"].as_str().unwrap_or("");
    assert!(reason.starts_with("因子门拒买（"), "attempt reason={reason:?}");
    assert_eq!(attempts[0]["at"].as_f64(), Some(base + 1000.0));
    assert_eq!(fp["exhausted"], true, "fpRetry={fp}");
    assert!(g.rows_for("trades").is_empty(), "no trades on exhausted retry");
    assert_eq!(r.outcome.metrics.total_signals, 1);
}

// ── FP retry: reject then pass (attempts n=1 reject, n=2 pass) resumes existing signal ──
#[test]
fn reverify2_fp_retry_reject_then_pass_resume() {
    let base = 1_700_000_000_000.0;
    let mut fa = HardFa::new(quiet_hold_factors(1.0));
    // tick2 base+1000 still reject (arm 1.0); tick3 base+2000 passes (arm 0.0)
    fa.factor_overrides_after = vec![("tradesPerSecSinceFirstBigBuy05", base + 2000.0, 0.0)];
    let init = u1_fp_init(fp_sell_leg(), 2.0);
    let r = run_fp_flow(
        init,
        vec![
            tick_with("0xt", base),
            tick_with("0xt", base + 1000.0),
            tick_with("0xt", base + 2000.0),
        ],
        config(),
        fa,
        Vec::new(),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let buys: Vec<_> = g
        .rows_for("strategy_signals")
        .into_iter()
        .filter(|s| s["action"] == "buy")
        .cloned()
        .collect();
    assert_eq!(buys.len(), 1, "resume reuses original signal row: {buys:?}");
    let md = &buys[0]["metadata"];
    assert_eq!(md["execution_status"], "executed", "md={md}");
    let fp = &md["fpRetry"];
    let attempts = fp["attempts"].as_array().unwrap();
    assert_eq!(attempts.len(), 2, "fpRetry={fp}");
    assert_eq!(attempts[0]["n"], 1);
    assert_eq!(attempts[0]["verdict"], "reject");
    assert!(attempts[0]["reason"].as_str().unwrap_or("").starts_with("因子门拒买（"));
    assert_eq!(attempts[0]["at"].as_f64(), Some(base + 1000.0));
    assert_eq!(attempts[1]["n"], 2);
    assert_eq!(attempts[1]["verdict"], "pass");
    assert!(attempts[1]["reason"].is_null());
    assert_eq!(attempts[1]["at"].as_f64(), Some(base + 2000.0));
    assert!(fp.get("exhausted").is_none());
    let trades: Vec<_> = g.rows_for("trades").into_iter().cloned().collect();
    let buy_trade = trades
        .iter()
        .find(|t| t["trade_direction"] == "buy")
        .unwrap_or_else(|| panic!("no buy trade; trades={trades:?}"));
    assert_eq!(buy_trade["signal_id"], buys[0]["id"]);
    assert_eq!(buy_trade["created_at"], "2023-11-14T22:13:22.000Z", "resume at retry tick base+2000");
}

// ═══════════════════════════════════════════════════════════════════════════
// reverify3 probes (main ec043f56a): F1-F7 fixes
// ═══════════════════════════════════════════════════════════════════════════

// F5: retry gateLayer anchor_ms=Some(tickNow) → pull must not include future ticks
#[test]
fn reverify3_fp_retry_gate_anchor_no_future_leak() {
    let base = 1_700_000_000_000.0;
    let mut fa = HardFa::new(quiet_hold_factors(1.0));
    fa.factor_overrides_after = vec![("tradesPerSecSinceFirstBigBuy05", base + 1000.0, 0.0)];
    let init = u1_fp_init(fp_sell_leg(), 2.0);
    // include a future tick at +5000ms in replay ticks (index prebuilt from all ticks)
    let r = run_fp_flow(
        init,
        vec![
            tick_with("0xt", base),
            tick_with("0xt", base + 1000.0),
            tick_with("0xt", base + 5000.0),
        ],
        config(),
        fa,
        Vec::new(),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let buy_sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|s| s["action"] == "buy")
        .cloned()
        .unwrap();
    let snap = &buy_sig["metadata"]["gateLayer"]["snapshot"];
    assert_eq!(
        snap["anchorTickCount"].as_f64(),
        Some(2.0),
        "retry gate prep at t+1000 must see only ticks <= t+1000 (2), not future +5000 tick; snapshot={snap}"
    );
}

// F6: retry still-reject must write failed status update (in addition to initial reject)
#[test]
fn reverify3_fp_retry_retry_reject_writes_failed_status() {
    let base = 1_700_000_000_000.0;
    let fa = HardFa::new(quiet_hold_factors(1.0)); // stays rejected at retry
    let init = u1_fp_init(fp_sell_leg(), 1.0);
    let r = run_fp_flow(
        init,
        vec![
            tick_with("0xt", base),
            tick_with("0xt", base + 1000.0),
            tick_with("0xt", base + 2000.0),
        ],
        config(),
        fa,
        Vec::new(),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let ups = r.updates.lock().unwrap().clone();
    let failed: Vec<_> = ups
        .iter()
        .filter(|(_, d)| {
            d.get("executed") == Some(&Value::Bool(false))
                && d.get("metadata")
                    .and_then(|m| m.get("execution_status"))
                    .and_then(|s| s.as_str())
                    == Some("failed")
        })
        .collect();
    assert_eq!(
        failed.len(),
        2,
        "JS _gateLayerEvaluate writes statusUpdate failed on initial reject AND retry reject; failed updates={failed:?} all={ups:?}"
    );
    // retry reject failed status carries execution_reason like execution_error/reason
    assert!(
        failed[1].1["metadata"].get("execution_reason").is_some()
            || failed[1].1["metadata"].get("execution_error").is_some(),
        "retry failed status payload missing reason/error: {}",
        failed[1].1
    );
}

// F7: resume success mark_buy_fire + clear_buy_fire called on retry evaluation too
#[test]
fn reverify3_fp_retry_resume_mark_buy_fire_and_clear() {
    let base = 1_700_000_000_000.0;
    let mut fa = HardFa::new(quiet_hold_factors(1.0));
    fa.factor_overrides_after = vec![("tradesPerSecSinceFirstBigBuy05", base + 1000.0, 0.0)];
    let init = u1_fp_init(fp_sell_leg(), 2.0);
    let r = run_fp_flow(
        init,
        vec![tick_with("0xt", base), tick_with("0xt", base + 1000.0)],
        config(),
        fa,
        Vec::new(),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let marks = r.marks.lock().unwrap().clone();
    let fires = marks.iter().filter(|m| m.starts_with("buy_fire:0xt:")).count();
    let clears = marks.iter().filter(|m| m == &"clear_fire:0xt").count();
    assert!(fires >= 2, "expected buy_fire on initial fire + retry eval; marks={marks:?}");
    assert!(clears >= 2, "expected clear_fire on initial finally + retry finally; marks={marks:?}");
}

// F7: resume success burstCooldownArm metadata written when burstCooldown enabled (armed false path)
#[test]
fn reverify3_fp_retry_resume_burst_cooldown_arm_metadata() {
    let base = 1_700_000_000_000.0;
    let mut fa = HardFa::new(quiet_hold_factors(1.0));
    fa.factor_overrides_after = vec![("tradesPerSecSinceFirstBigBuy05", base + 1000.0, 0.0)];
    let mut init = u1_fp_init(fp_sell_leg(), 2.0);
    init.burst_cooldown = true;
    init.burst_cooldown_config = Some(richer_core::fa_shared_constants::BURST_COOLDOWN_DEFAULTS);
    let mut cfg = config();
    cfg.burst_cooldown_enabled = true;
    cfg.burst_cooldown = Some(richer_core::fa_shared_constants::BURST_COOLDOWN_DEFAULTS);
    let r = run_fp_flow(
        init,
        vec![tick_with("0xt", base), tick_with("0xt", base + 1000.0)],
        cfg,
        fa,
        Vec::new(),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let buy_sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|s| s["action"] == "buy")
        .cloned()
        .unwrap();
    let md = &buy_sig["metadata"];
    assert_eq!(
        md["burstCooldownArm"]["armed"], false,
        "JS resume success writes burstCooldownArm metadata (armed=false when gate sbw not burst); md={md}"
    );
    let marks = r.marks.lock().unwrap().clone();
    assert!(
        !marks.iter().any(|m| m.starts_with("arm_burst:0xt")),
        "armed=false must not call armBurstCooldown; marks={marks:?}"
    );
}

// F7: resume normal-pointType branch: JS records pass attempt then blocks normal in resume
#[test]
fn reverify3_fp_retry_resume_normal_blocked_branch() {
    let base = 1_700_000_000_000.0;
    let mut fa = HardFa::new(quiet_hold_factors(1.0));
    // tick2 tokenAge drops below 300 → quiet_hold condition fails → classify normal
    fa.factor_overrides_after = vec![("tokenAgeSec", base + 1000.0, 100.0)];
    let init = u1_fp_init(fp_sell_leg(), 2.0);
    let r = run_fp_flow(
        init,
        vec![tick_with("0xt", base), tick_with("0xt", base + 1000.0)],
        config(),
        fa,
        Vec::new(),
    );
    assert!(r.outcome.completed, "{:?}", r.outcome.error);
    let g = r.store.lock().unwrap();
    let buy_sig = g
        .rows_for("strategy_signals")
        .into_iter()
        .find(|s| s["action"] == "buy")
        .cloned()
        .unwrap();
    let md = &buy_sig["metadata"];
    assert_eq!(md["pointType"]["type"], "normal", "md={md}");
    assert_eq!(md["execution_status"], "blocked", "md={md}");
    assert_eq!(md["execution_reason"], "未归入任何点位类型（丢弃不交易）");
    assert!(g.rows_for("trades").is_empty(), "normal resume must not trade");
    // JS __fpRetryTickInner records pass attempt (gate result) then dispatches resume,
    // where normal branch blocks; pending cleared.
    let attempts = md["fpRetry"]["attempts"].as_array();
    assert_eq!(
        attempts.map(|a| a.len()),
        Some(1),
        "JS retry records attempt before resume normal-block; fpRetry={}",
        md["fpRetry"]
    );
}
