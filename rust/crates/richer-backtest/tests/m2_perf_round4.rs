//! Round-4 perf semantics: async flap P0 fit parity/blocking/prune,
//! TokenMetaMap index order, order-preserving FA prune, eligibility view parity.

use std::sync::{Arc, Mutex};

use richer_backtest::data_sources::TokenMetaMap;
use richer_engine::r#abstract::lifecycle::{
    pool_token_eligibility_jsval, pool_token_to_jsval,
};
use richer_engine::token_pool::{
    CompletedPair, StrategyExecution, TokenPool, TokenPoolConfig,
};
use richer_fa::types::{FactorMap, FactorValue, FaTick, ProcessOptions, TokenInfo};
use richer_fa::{FactorAggregator, FaConfig, SharedFaState};
use richer_backtest::js_json::JsonValue;
use richer_strategy::strategy::{StrategyEngine, JsVal as StrategyJsVal};
use richer_strategy::{FactorResults, JsValue};
use serde_json::json;

fn make_fa(cfg: FaConfig) -> FactorAggregator {
    FactorAggregator::new(cfg, Arc::new(Mutex::new(SharedFaState::default())))
}

fn register_flap(fa: &mut FactorAggregator, token: &str) {
    fa.register_token(
        token,
        &TokenInfo {
            created_at_ms: Some(1_700_000_000_000.0),
            total_supply: Some(1_000_000_000.0),
            name: Some("Flap".into()),
            symbol: Some("FLP".into()),
            creator_address: Some("0xcreator".into()),
            create_tx_hash: Some("0xcreate".into()),
            platform: Some("flap".into()),
            launch_price_bnb: None,
            graduation_threshold_bnb: None,
        },
        1_700_000_000_000.0,
    );
}

fn assert_factor_map_bits_eq(a: &FactorMap, b: &FactorMap, label: &str) {
    assert_eq!(a.len(), b.len(), "{label}: len");
    for ((ka, va), (kb, vb)) in a.fields.iter().zip(b.fields.iter()) {
        assert_eq!(ka.as_ref(), kb.as_ref(), "{label}: key order");
        match (va, vb) {
            (FactorValue::Number(x), FactorValue::Number(y)) => {
                assert_eq!(x.to_bits(), y.to_bits(), "{label}: key {ka} value {x} vs {y}")
            }
            _ => assert_eq!(format!("{va:?}"), format!("{vb:?}"), "{label}: key {ka}"),
        }
    }
}

fn replay_flap_tick(token: &str, i: usize, price_scale: f64) -> richer_backtest::engine_load::ReplayTick {
    let ts = 1_700_000_000_000.0 + (i as f64) * 1000.0;
    let price = 5e-9 * (1.0 + (i as f64) * 0.01) * price_scale;
    richer_backtest::engine_load::ReplayTick {
        token_address: token.to_string(),
        trade_type: if i % 4 == 3 { "sell".into() } else { "buy".into() },
        trader_address: format!("0xwallet{}", i % 5),
        sender_address: Some(format!("0xwallet{}", i % 5)),
        price_bnb: price,
        price_usd: Some(2.0),
        bnb_amount: 0.1 + (i as f64) * 0.013,
        token_amount: 1_000_000.0 + (i as f64) * 12_345.0,
        block_number: (100 + i) as f64,
        block_number_raw: json!(100 + i as i64),
        timestamp: ts,
        tx_hash: format!("0x{:064x}", i + 1),
        log_index: (i as i64) as f64,
        log_index_raw: json!(i as i64),
        price_outlier: json!(false),
        platform: "flap".into(),
        quote_token: None,
        vt: None,
        block_time: None,
    }
}

fn fa_flap_tick_from_replay(r: &richer_backtest::engine_load::ReplayTick) -> FaTick {
    FaTick::from_json(&json!({
        "token_address": r.token_address,
        "trade_type": r.trade_type,
        "trader_address": r.trader_address,
        "sender_address": r.sender_address,
        "price_bnb": r.price_bnb,
        "price_usd": r.price_usd,
        "bnb_amount": r.bnb_amount,
        "token_amount": r.token_amount,
        "block_number": r.block_number,
        "timestamp": r.timestamp,
        "tx_hash": r.tx_hash,
        "log_index": r.log_index,
        "platform": r.platform,
        "quote_token": null,
        "price_outlier": false
    }))
}

#[test]
fn flap_p0_precompute_cache_hits_exact_fingerprint_and_falls_back_on_mismatch() {
    let token = "0xflap3";
    let ticks: Vec<_> = (0..40).map(|i| replay_flap_tick(token, i, 1.0)).collect();
    let meta = TokenMetaMap::new();
    let params = richer_fa::FactorParams::default();
    let seed = richer_backtest::flap_precompute::precompute_flap_p0_cache(
        &ticks, &meta, &params, false, 2,
    );
    assert_eq!(seed.len(), 1, "one flap token with 35 reliable ticks");

    let mut sync_fa = make_fa(FaConfig::default());
    register_flap(&mut sync_fa, token);
    let mut seeded_fa = make_fa(FaConfig::default());
    seeded_fa.seed_flap_fit_cache(seed.clone());
    register_flap(&mut seeded_fa, token);
    for i in 0..40 {
        let t = fa_flap_tick_from_replay(&ticks[i]);
        let opts = ProcessOptions { emit_factors: false, defer_wallet: false };
        sync_fa.process_tick(&t, opts).unwrap();
        seeded_fa.process_tick(&t, opts).unwrap();
    }
    let sync_p0 = sync_fa.get_token_state(token).unwrap().launch_price_bnb;
    let seeded_p0 = seeded_fa.get_token_state(token).unwrap().launch_price_bnb;
    assert!(sync_p0 > 0.0);
    assert_eq!(sync_p0.to_bits(), seeded_p0.to_bits());
    let ts = 1_700_000_000_000.0 + 39_000.0;
    let sm = sync_fa.build_factor_map(token, ts).unwrap();
    let pm = seeded_fa.build_factor_map(token, ts).unwrap();
    assert_factor_map_bits_eq(&sm, &pm, "seeded");

    let mut changed: Vec<_> = (0..40).map(|i| replay_flap_tick(token, i, 1.0)).collect();
    changed[5].price_bnb *= 1.05;
    let mut changed_sync = make_fa(FaConfig::default());
    changed_sync.seed_flap_fit_cache(seed);
    register_flap(&mut changed_sync, token);
    let mut changed_plain = make_fa(FaConfig::default());
    register_flap(&mut changed_plain, token);
    for i in 0..40 {
        let t = fa_flap_tick_from_replay(&changed[i]);
        let opts = ProcessOptions { emit_factors: false, defer_wallet: false };
        changed_sync.process_tick(&t, opts).unwrap();
        changed_plain.process_tick(&t, opts).unwrap();
    }
    let cs = changed_sync.get_token_state(token).unwrap().launch_price_bnb;
    let cp = changed_plain.get_token_state(token).unwrap().launch_price_bnb;
    assert!(cp > 0.0);
    assert_eq!(cs.to_bits(), cp.to_bits());
    assert_ne!(cp.to_bits(), sync_p0.to_bits(), "changed inputs must not reuse stale seed");
}

#[test]
fn flap_p0_precompute_seed_is_actually_consumed_on_exact_fingerprint_hit() {
    // QA round4 N3: the numeric parity test cannot distinguish an exact
    // fingerprint hit from an always-miss fallback (both yield the same P0).
    // Mutate the seeded value by a sentinel factor: if the hit path is taken
    // the token's launch_price_bnb must equal the sentinel bit-for-bit, and it
    // must differ from the plain inline fit.
    let token = "0xflap_sentinel";
    let ticks: Vec<_> = (0..40).map(|i| replay_flap_tick(token, i, 1.0)).collect();
    let meta = TokenMetaMap::new();
    let params = richer_fa::FactorParams::default();
    let mut seed = richer_backtest::flap_precompute::precompute_flap_p0_cache(
        &ticks, &meta, &params, false, 2,
    );
    assert_eq!(seed.len(), 1, "one flap token with 35 reliable ticks");
    let plain_p0 = *seed.values().next().expect("seeded p0");
    assert!(plain_p0 > 0.0);
    let sentinel = plain_p0 * 1.5;
    for v in seed.values_mut() {
        *v = sentinel;
    }

    let run = |seeded: bool| -> f64 {
        let mut fa = make_fa(FaConfig::default());
        if seeded {
            fa.seed_flap_fit_cache(seed.clone());
        }
        register_flap(&mut fa, token);
        for i in 0..40 {
            let t = fa_flap_tick_from_replay(&ticks[i]);
            fa.process_tick(
                &t,
                ProcessOptions {
                    emit_factors: false,
                    defer_wallet: false,
                },
            )
            .unwrap();
        }
        fa.get_token_state(token).unwrap().launch_price_bnb
    };
    let hit_p0 = run(true);
    let miss_p0 = run(false);
    assert_eq!(
        hit_p0.to_bits(),
        sentinel.to_bits(),
        "exact fingerprint seed must be consumed from the precompute map"
    );
    assert_ne!(
        hit_p0.to_bits(),
        miss_p0.to_bits(),
        "sentinel hit must differ from the inline fit"
    );
    assert_eq!(miss_p0.to_bits(), plain_p0.to_bits());
}

#[test]
fn token_meta_map_index_preserves_insertion_order_and_overwrite() {
    let jv = |s: &str| -> JsonValue { richer_backtest::js_json::parse_json(s).unwrap() };
    let mut m = TokenMetaMap::new();
    m.set("b".into(), jv("1"));
    m.set("a".into(), jv("2"));
    m.set("c".into(), jv("3"));
    m.set("b".into(), jv("9"));
    assert_eq!(m.keys(), vec!["b".to_string(), "a".to_string(), "c".to_string()]);
    assert_eq!(m.get("b").map(|v| v.stringify()), Some(jv("9").stringify()));
    assert_eq!(m.get("a").map(|v| v.stringify()), Some(jv("2").stringify()));
    assert_eq!(m.get("missing"), None);
    m.set_from_entries(&[(jv("\"d\""), jv("4")), (jv("\"a\""), jv("5"))]);
    assert_eq!(m.keys(), vec!["b", "a", "c", "d"]);
    assert_eq!(m.get("a").map(|v| v.stringify()), Some(jv("5").stringify()));
    assert_eq!(m.len(), 4);
}

#[test]
fn fa_prune_retains_insertion_order_and_matches_shift_remove_semantics() {
    let empty = indexmap::IndexSet::new();
    // Stage 1: stale non-held tokens removed in one pass, remaining order kept.
    let mut fa = make_fa(FaConfig::default());
    let base = 1_700_000_000_000.0;
    for (addr, ts) in [
        ("0xa", base + 9000.0),
        ("0xb", base + 1000.0),
        ("0xc", base + 9000.0),
        ("0xd", base + 1000.0),
        ("0xe", base + 9000.0),
    ] {
        register_flap(&mut fa, addr);
        let t = FaTick::from_json(&json!({
            "token_address": addr,
            "trade_type": "buy",
            "trader_address": "0xw",
            "sender_address": "0xw",
            "price_bnb": 5e-9,
            "bnb_amount": 0.1,
            "token_amount": 1000.0,
            "block_number": 1,
            "timestamp": ts,
            "tx_hash": "0xt",
            "log_index": 0,
            "platform": "flap"
        }));
        fa.process_tick(
            &t,
            ProcessOptions {
                emit_factors: false,
                defer_wallet: false,
            },
        )
        .unwrap();
    }
    let pruned = fa.prune_stale_tokens(5000.0, &empty, base + 10_000.0);
    assert_eq!(pruned, 2);
    assert_eq!(
        fa.get_tracked_tokens(),
        vec!["0xa".to_string(), "0xc".to_string(), "0xe".to_string()]
    );

    // Stage 2: max_tracked_tokens cap removes oldest last_alive values while
    // keeping remaining insertion order.
    let mut cfg = FaConfig::default();
    cfg.max_tracked_tokens = 2.0;
    let mut fa2 = make_fa(cfg);
    let base = 1_700_000_000_000.0;
    for (addr, ts) in [
        ("0xa", base + 5000.0),
        ("0xb", base + 1000.0),
        ("0xc", base + 4000.0),
        ("0xd", base + 9000.0),
        ("0xe", base + 3000.0),
    ] {
        register_flap(&mut fa2, addr);
        let t = FaTick::from_json(&json!({
            "token_address": addr,
            "trade_type": "buy",
            "trader_address": "0xw",
            "sender_address": "0xw",
            "price_bnb": 5e-9,
            "bnb_amount": 0.1,
            "token_amount": 1000.0,
            "block_number": 1,
            "timestamp": ts,
            "tx_hash": "0xt",
            "log_index": 0,
            "platform": "flap"
        }));
        fa2.process_tick(
            &t,
            ProcessOptions {
                emit_factors: false,
                defer_wallet: false,
            },
        )
        .unwrap();
    }
    let pruned2 = fa2.prune_stale_tokens(1_000_000.0, &empty, base + 10_000.0);
    assert_eq!(pruned2, 3);
    assert_eq!(
        fa2.get_tracked_tokens(),
        vec!["0xa".to_string(), "0xd".to_string()]
    );
}

struct PoolClock;
impl richer_engine::traits::Clock for PoolClock {
    fn now_ms(&self) -> f64 {
        1_700_000_000_000.0
    }
}

#[test]
fn eligibility_view_matches_full_token_data_for_strategy_eligibility() {
    let mut pool = TokenPool::new(TokenPoolConfig::default());
    assert!(pool.add_token(
        &json!({
            "token": "0xtok",
            "token_address": "0xtok",
            "chain": "bsc",
            "platform": "fourmeme",
            "symbol": "TOK",
            "name": "TOK",
            "created_at": 1.0,
            "current_price_usd": 0.1,
            "creator_address": "0xc"
        }),
        &PoolClock,
    ));
    let mut engine = StrategyEngine::new();
    let legs = vec![
        StrategyJsVal::from_json_value(&json!({
            "id": "F", "name": "F", "action": "buy", "priority": 1,
            "condition": "x > 1", "buyPhase": "first", "maxExecutions": 2, "cooldownSec": 60
        })),
        StrategyJsVal::from_json_value(&json!({
            "id": "R", "name": "R", "action": "buy", "priority": 2,
            "condition": "x > 1", "buyPhase": "repeat"
        })),
        StrategyJsVal::from_json_value(&json!({
            "id": "N", "name": "N", "action": "buy", "priority": 3,
            "condition": "x > 1"
        })),
    ];
    engine
        .load_strategies(&legs, None, None, None)
        .expect("load strategies");
    let factors = FactorResults::from_object_pairs([("x", JsValue::Number(2.0))]);
    let ts = 1_700_000_000_000.0;

    let check = |pool: &TokenPool, ts: f64, label: &str| {
        let token = pool.get_token("0xtok", Some("bsc")).expect("token");
        let full = pool_token_to_jsval(token);
        let mini = pool_token_eligibility_jsval(token);
        for s in engine.strategies() {
            assert_eq!(
                engine.is_strategy_eligible(s, Some(&full), ts, Some("buy"), None),
                engine.is_strategy_eligible(s, Some(&mini), ts, Some("buy"), None),
                "{label}: eligibility leg {}",
                s.id.js_to_string()
            );
        }
        let full_sel = engine
            .evaluate(&factors, ts, Some(&full), Some("buy"), None)
            .expect("evaluate full")
            .map(|s| s.id.js_to_string());
        let mini_sel = engine
            .evaluate(&factors, ts, Some(&mini), Some("buy"), None)
            .expect("evaluate mini")
            .map(|s| s.id.js_to_string());
        assert_eq!(full_sel, mini_sel, "{label}: selected strategy");
        full_sel
    };

    // No pairs/executions: first phase leg F wins.
    assert_eq!(check(&pool, ts, "empty").as_deref(), Some("F"));

    // One completed pair: F ineligible, repeat leg R wins.
    pool.get_token_mut("0xtok", Some("bsc"))
        .unwrap()
        .completed_pairs
        .push(CompletedPair {
            buy_time: Some(1.0),
            sell_time: Some(2.0),
            return_rate: Some(0.1),
            pnl: Some(0.1),
        });
    assert_eq!(check(&pool, ts, "pair").as_deref(), Some("R"));
    pool.get_token_mut("0xtok", Some("bsc"))
        .unwrap()
        .completed_pairs
        .clear();

    // maxExecutions reached: F excluded, N wins.
    pool.get_token_mut("0xtok", Some("bsc"))
        .unwrap()
        .strategy_executions
        .insert(
            "F".into(),
            StrategyExecution {
                count: 2,
                last_executed: None,
            },
        );
    assert_eq!(check(&pool, ts, "maxExec").as_deref(), Some("N"));
    // count 1 + recent lastExecuted -> cooldown excludes F.
    pool.get_token_mut("0xtok", Some("bsc"))
        .unwrap()
        .strategy_executions
        .insert(
            "F".into(),
            StrategyExecution {
                count: 1,
                last_executed: Some(ts - 1000.0),
            },
        );
    assert_eq!(check(&pool, ts, "cooldown").as_deref(), Some("N"));
    // after cooldown window -> F eligible again.
    assert_eq!(check(&pool, ts + 61_000.0, "cooldown-pass").as_deref(), Some("F"));
}

// ───────────── terminal drain ordering in ReplayEngine::run finally ─────────────

mod terminal_drain {
    use std::sync::{Arc, Mutex};

    use richer_backtest::data_sources::TokenMetaMap;
    use richer_backtest::determinism::{Clock, ClockError, ClockSite};
    use richer_backtest::logging::RecordingLogger;
    use richer_backtest::engine_load::ReplayTick;
    use richer_backtest::replay::*;
    use richer_fa::prefilter::AgeRange as FaAgeRange;
    use richer_fa::types::FactorMap;
    use indexmap::IndexSet;
    use serde_json::Value;

    struct TestClock;
    impl Clock for TestClock {
        fn now_ms(&self, _site: ClockSite) -> Result<i64, ClockError> {
            Ok(1_700_000_000_000)
        }
    }

    struct StubFa;
    impl LoopFa for StubFa {
        fn register_token(&mut self, _token: &str, _info: &FaRegisterInfo, _now_ms: f64) {}
        fn process_tick(&mut self, _tick: &ReplayTick) -> Result<(), String> {
            Ok(())
        }
        fn build_factor_map(&mut self, _token: &str, _now_ms: f64) -> Option<FactorMap> {
            None
        }
        fn should_skip_tick_build(&mut self, _token: &str, _now_ms: f64) -> bool {
            true
        }
        fn get_state(&self, _token: &str) -> Option<FaStateView> {
            None
        }
        fn note_graduation(&mut self, _token: &str, _funds: Option<f64>, _quote: Option<&str>) {}
        fn prune_stale_tokens(
            &mut self,
            _max_age_ms: f64,
            _protected: &IndexSet<String>,
            _now_ms: f64,
        ) -> Result<i64, String> {
            Ok(0)
        }
        fn pre_filter_skipped(&self) -> u64 {
            0
        }
        fn set_market_feed_enabled(&self, _on: bool) {}
        fn set_pre_filter(&mut self, _ranges: Option<Vec<FaAgeRange>>) {}
        fn set_burst_crew_ring_enabled(&mut self, _on: bool) {}
        fn get_factor_keys(&mut self, _now_ms: f64) -> Vec<String> {
            Vec::new()
        }
    }

    struct NoHooks;
    impl LoopHooks for NoHooks {}

    struct OrderSink {
        events: Arc<Mutex<Vec<String>>>,
        fail_flush: bool,
        pending: usize,
    }

    impl OrderSink {
        fn push(&self, e: &str) {
            self.events.lock().unwrap().push(e.to_string());
        }
    }

    impl ReplaySink for OrderSink {
        fn update_experiment_status(&mut self, status: &str, _payload: Value) -> Result<(), String> {
            self.push(&format!("status:{status}"));
            Ok(())
        }
        fn record_portfolio_snapshot(&mut self, _row: Value, _via_buffer: bool) {}
        fn insert_token_row(&mut self, _row: Value) -> Result<(), String> {
            Ok(())
        }
        fn add_token_status_update(&mut self, _t: &str, _s: &str, _u: &str) {}
        fn pending_flush_count(&self) -> usize {
            self.pending
        }
        fn flush(&mut self, _experiment_id: &str) -> Result<(), String> {
            self.push("flush");
            if self.fail_flush {
                Err("boom".into())
            } else {
                self.pending = 0;
                Ok(())
            }
        }
        fn calculate_stats(&mut self, _experiment_id: &str) -> Result<StatsWriteSummary, String> {
            self.push("stats");
            Ok(StatsWriteSummary::default())
        }
        fn write_stats(&mut self, _experiment_id: &str, _stats: Value) -> Result<(), String> {
            self.push("write_stats");
            Ok(())
        }
        fn destroy_tpa(&mut self) {
            self.push("destroy_tpa");
        }
        fn drain_direct_writes(&mut self) {
            self.push("drain_direct");
        }
        fn drain_background_flushes(&mut self) {
            self.push("drain_bg");
        }
    }

    fn config(write_buffer_enabled: bool) -> ReplayConfig {
        ReplayConfig {
            experiment_id: "exp-1".into(),
            initial_balance: 100.0,
            platforms: vec!["fourmeme".into()],
            source_experiment_id: None,
            window_start_ms: Some(1_700_000_000_000.0),
            window_end_ms: Some(1_700_000_100_000.0),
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
            sell_hard_exits_enabled: false,
            write_buffer_enabled,
            signal_debounce_ms: 200.0,
            signal_debounce_max_wait_ms: 1000.0,
            buy_signal_cooldown_ms: 3000.0,
            buy_signal_max_per_token: 5.0,
            buy_signal_cooldown_ticks: 0.0,
            max_sell_debounce_ms: 3500.0,
            burst_cooldown: None,
            strategy_count: 0,
            engine_id: None,
            processed_data_points: 0,
            graduation_trace_token_meta_key_order: None,
        }
    }

    fn run_once(
        write_buffer_enabled: bool,
        fail_flush: bool,
        pending: usize,
    ) -> (ReplayRunOutcome, Vec<String>) {
        let events = Arc::new(Mutex::new(Vec::new()));
        let logger = Arc::new(RecordingLogger::new());
        let sink = OrderSink {
            events: events.clone(),
            fail_flush,
            pending,
        };
        let mut engine = ReplayEngine::new(
            config(write_buffer_enabled),
            Arc::new(TestClock),
            logger,
            Vec::new(),
            TokenMetaMap::new(),
            Vec::new(),
            Box::new(StubFa),
            Box::new(NoHooks),
            Box::new(sink),
        )
        .expect("engine");
        let outcome = engine.start();
        let log = events.lock().unwrap().clone();
        (outcome, log)
    }

    #[test]
    fn replay_run_drains_background_then_direct_before_final_status() {
        let (outcome, log) = run_once(false, false, 0);
        assert!(outcome.completed, "outcome={outcome:?}");
        assert_eq!(
            log,
            vec![
                "status:running",
                "drain_bg",
                "drain_direct",
                "destroy_tpa",
                "status:completed",
                "stats",
                "write_stats"
            ]
        );

        // Failure path: final flush error still drains background + direct
        // writes before the terminal failed status.
        let (outcome2, log2) = run_once(true, true, 1);
        assert!(!outcome2.completed, "outcome={outcome2:?}");
        assert_eq!(
            log2,
            vec![
                "status:running",
                "flush",
                "drain_bg",
                "drain_direct",
                "destroy_tpa",
                "status:failed"
            ]
        );
    }

    #[test]
    fn stop_drains_background_flushes_before_stopped_status() {
        let events = Arc::new(Mutex::new(Vec::new()));
        let logger = Arc::new(RecordingLogger::new());
        let sink = OrderSink {
            events: events.clone(),
            fail_flush: false,
            pending: 0,
        };
        let mut engine = ReplayEngine::new(
            config(true),
            Arc::new(TestClock),
            logger,
            Vec::new(),
            TokenMetaMap::new(),
            Vec::new(),
            Box::new(StubFa),
            Box::new(NoHooks),
            Box::new(sink),
        )
        .expect("engine");
        engine.stop().expect("stop");
        assert_eq!(
            events.lock().unwrap().clone(),
            vec!["drain_bg", "status:stopped"]
        );
    }
}
