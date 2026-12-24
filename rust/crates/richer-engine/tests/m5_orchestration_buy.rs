//! M5 buy path orchestration: unified v2 gate layer, T110, trigger
//! consumption/exhaustion, normal drop, FP retry, success side effects
//! (abstract-engine-mechanisms.md §4.1–§4.3, §5.1–§5.3).

mod m5_orchestration_support;

use m5_orchestration_support::*;
use richer_engine::r#abstract::buy_path::ResumeOpts;
use richer_engine::r#abstract::lifecycle::EngineMode;
use serde_json::{json, Value};

fn buy_leg(condition: &str, priority: i64, sg: Value) -> Value {
    json!({
        "priority": priority,
        "cards": 4,
        "condition": condition,
        "signalGate": sg
    })
}

fn default_sg() -> Value {
    json!({"maxTriggers": 2, "cheatRecheck": false, "bpPassLevels": ["good", "neutral"], "fpRetry": 1, "triggerCooldownSec": 0.5})
}

fn gate_pack(buy_legs: Value) -> Value {
    unified_pack(buy_legs, json!([default_sell_leg()]))
}

fn buy_factors(token_age: f64, price: f64) -> Value {
    json!({
        "tokenAgeSec": token_age,
        "currentPrice": price,
        "currentPriceBnb": price / 600.0,
        "tradeCount": 7.0
    })
}

fn started_gate_world(buy_legs: Value, extra_config: Value) -> World {
    let mut config = json!({
        "tradeAmount": 0.1,
        "positionManagement": {"perCardBNB": 0.025},
        "fourmemeWs": {"buySignalCooldownMs": 3000, "buySignalMaxPerToken": 2}
    });
    if let (Some(a), Some(b)) = (config.as_object_mut(), extra_config.as_object()) {
        for (k, v) in b {
            a.insert(k.clone(), v.clone());
        }
    }
    let mut w = World::virtual_default();
    w.init(gate_pack(buy_legs), config).unwrap();
    w.engine.start().unwrap();
    w
}

#[test]
fn unified_gate_pass_executes_buy_and_updates_fa_and_metadata() {
    let mut w = started_gate_world(
        json!([buy_leg("tokenAgeSec >= 3", 1, default_sg())]),
        json!({}),
    );
    assert!(w.engine.unified_gate_layer);
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    let factors = jsv(buy_factors(10.0, 2.0));
    let out = w
        .engine
        .evaluate_buy_path("0xaaa", &factors, None, ResumeOpts::new());
    assert!(out.success, "{out:?}");
    // gate service call order: prepare → fp → af → cheat → bp (tpa skip)
    assert_eq!(
        w.gate.0.borrow().calls,
        vec!["prepare", "fp", "af", "cheat", "bp"]
    );
    assert!(w.logger.contains("🧮 因子过滤门层"));
    // token bought + PM position 0.1/2 = 0.05 tokens, 4 cards
    let tok = w.engine.get_token("0xaaa").unwrap();
    assert_eq!(tok.status, "bought");
    assert_eq!(tok.buy_price, Some(2.0));
    let pos = w.engine.get_holding("0xaaa").unwrap();
    assert!((pos.amount.to_number() - 0.05).abs() < 1e-12);
    assert_eq!(w.engine.token_cards.get("0xaaa"), Some(&4));
    // FA side effects
    {
        let fa = w.fa.borrow();
        assert_eq!(fa.buy_fire, vec![("0xaaa".to_string(), 2.0 / 600.0)]);
        let bs = fa.buy_states.get("0xaaa").unwrap();
        assert_eq!(bs.buy_price_bnb, Some(2.0 / 600.0));
        assert_eq!(bs.buy_price_usd, Some(2.0));
        assert_eq!(bs.buy_signal_at, Some(w.clock.now()));
        assert_eq!(bs.buy_executed_price_bnb, None);
        assert_eq!(fa.bought_point_type.get("0xaaa"), Some(&None));
        assert_eq!(fa.entry_activity.get("0xaaa"), Some(&w.clock.now()));
        assert_eq!(fa.entry_weak.get("0xaaa"), Some(&false));
        assert!(fa.rebought.is_empty());
        assert!(fa.cleared_fire.contains(&"0xaaa".to_string()));
    }
    // trigger consumption + signal metadata
    assert_eq!(w.engine.sg_trigger_count("0xaaa", "buy_0_1"), 1);
    let rows = w.signals.0.borrow();
    let row = rows.rows.values().next().unwrap();
    assert_eq!(row["executed"], true);
    let meta = row["metadata"].as_object().unwrap();
    assert_eq!(meta["price"].as_f64(), Some(2.0));
    assert_eq!(meta["strategyId"], "buy_0_1");
    assert_eq!(meta["strategyName"], "买入策略 P1");
    assert_eq!(meta["signalGate"]["legId"], "buy_0_1");
    assert_eq!(meta["signalGate"]["triggerNo"].as_f64(), Some(1.0));
    assert_eq!(meta["signalGate"]["maxTriggers"].as_f64(), Some(2.0));
    assert_eq!(meta["signalGate"]["cheatRecheck"], false);
    assert_eq!(meta["signalGate"]["recheckCondition"], Value::Null);
    assert_eq!(meta["signalGate"]["bpPassLevels"], json!(["good", "neutral"]));
    assert!(meta["trendFactors"].is_object());
    // gate layer five sections present
    for k in ["factorCheck", "tpaGate", "actFrontGate", "cheatCheck", "buyPoint", "gateLayer"] {
        assert!(meta.contains_key(k), "missing {k}");
    }
    assert_eq!(meta["gateLayer"]["pass"], true);
    assert_eq!(meta["preBuyCheckResult"]["canBuy"], true);
    assert_eq!(meta["preBuyCheckResult"]["reason"], "跳过购买前检查");
    assert!(meta["preBuyCheckFactors"].is_object());
    assert!(meta["tokenCreateTime"].is_number());
    assert!(meta.get("burstCooldownArm").is_none());
    assert_eq!(row["signal_type"], "BUY");
    assert_eq!(row["action"], "buy");
    assert_eq!(row["confidence"].as_f64(), Some(80.0));
    drop(rows);
    // token status write
    assert_eq!(
        w.tokens.0.borrow().status_writes.last().cloned(),
        Some(("0xaaa".to_string(), "bought".to_string()))
    );
    assert!(w.logger.contains("✅ 买入成功 | AAA price=2.0000e+0 amount=0.1(4卡) 余额="));
}

#[test]
fn t110_throttle_cooldown_and_cap_block_without_signal() {
    let mut w = started_gate_world(
        json!([buy_leg("tokenAgeSec >= 3", 1, default_sg())]),
        json!({}),
    );
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    let f = jsv(buy_factors(10.0, 2.0));
    let out1 = w.engine.evaluate_buy_path("0xaaa", &f, None, ResumeOpts::new());
    assert!(out1.success);
    // reset status to monitoring to pass buy-path single-position checks
    if let Some(t) = w.engine.token_pool.get_token_mut("0xaaa", Some("bsc")) {
        t.status = "monitoring".into();
    }
    let signals_before = w.signals.0.borrow().rows.len();
    w.clock.advance(1000.0);
    let out2 = w.engine.evaluate_buy_path("0xaaa", &f, None, ResumeOpts::new());
    if out2.success || !out2.reason.as_deref().unwrap_or("").starts_with("买信号节流拦截") {
        eprintln!("OUT2={out2:?}");
    }
    assert!(!out2.success);
    assert!(out2
        .reason
        .as_deref()
        .unwrap()
        .starts_with("买信号节流拦截: 买信号冷却中（距上次发射 1000ms < 3000ms）"));
    assert_eq!(w.engine.metrics.buy_signal_throttled, 1);
    assert_eq!(w.signals.0.borrow().rows.len(), signals_before);
    // trigger count did not advance for throttled evaluation
    assert_eq!(w.engine.sg_trigger_count("0xaaa", "buy_0_1"), 1);

    // cap reached: maxTriggers 2, fire twice with cooldown 0
    let mut w2 = World::virtual_default();
    w2.init(
        gate_pack(json!([buy_leg("tokenAgeSec >= 3", 1, default_sg())])),
        json!({"tradeAmount": 0.1, "fourmemeWs": {"buySignalCooldownMs": 0, "buySignalMaxPerToken": 1, "buySignalCooldownTicks": 0}}),
    )
    .unwrap();
    w2.engine.start().unwrap();
    w2.seed_token("0xaaa", "AAA", "monitoring", None, None);
    let o1 = w2.engine.evaluate_buy_path("0xaaa", &f, None, ResumeOpts::new());
    assert!(o1.success);
    if let Some(t) = w2.engine.token_pool.get_token_mut("0xaaa", Some("bsc")) {
        t.status = "monitoring".into();
    }
    w2.clock.advance(500.0);
    let o2 = w2.engine.evaluate_buy_path("0xaaa", &f, None, ResumeOpts::new());
    assert!(!o2.success);
    assert_eq!(o2.reason.as_deref(), Some("买信号节流拦截: 买信号次数上限（已发 1/1）"));
}

#[test]
fn trigger_exhaustion_excludes_leg_and_next_leg_takes_over() {
    let legs = json!([
        buy_leg("tokenAgeSec >= 5", 1, json!({"maxTriggers": 1, "bpPassLevels": ["good", "neutral"]})),
        buy_leg("tokenAgeSec >= 3", 2, json!({"maxTriggers": 1, "bpPassLevels": ["good", "neutral"]}))
    ]);
    let mut w = started_gate_world(legs, json!({"fourmemeWs": {"buySignalCooldownMs": 0, "buySignalMaxPerToken": 5}}));
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    let f = jsv(buy_factors(10.0, 2.0));
    let o1 = w.engine.evaluate_buy_path("0xaaa", &f, None, ResumeOpts::new());
    assert!(o1.success);
    assert_eq!(w.engine.sg_trigger_count("0xaaa", "buy_0_1"), 1);
    if let Some(t) = w.engine.token_pool.get_token_mut("0xaaa", Some("bsc")) {
        t.status = "monitoring".into();
    }
    let o2 = w.engine.evaluate_buy_path("0xaaa", &f, None, ResumeOpts::new());
    assert!(o2.success, "{o2:?}");
    assert_eq!(w.engine.sg_trigger_count("0xaaa", "buy_1_2"), 1);
    assert_eq!(w.engine.sg_trigger_count("0xaaa", "buy_0_1"), 1);
    // second signal metadata legId = buy_1_2 triggerNo 1
    let rows = w.signals.0.borrow();
    let second = rows.rows.values().nth(1).unwrap();
    assert_eq!(second["metadata"]["signalGate"]["legId"], "buy_1_2");
    assert_eq!(second["metadata"]["signalGate"]["triggerNo"], 1);
}

#[test]
fn buy_blocked_tokens_and_no_price_and_no_trigger_paths() {
    let mut w = started_gate_world(
        json!([buy_leg("tokenAgeSec >= 3", 1, default_sg())]),
        json!({}),
    );
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    let f = jsv(buy_factors(10.0, 2.0));
    w.engine.buy_blocked_tokens.insert("0xaaa".into());
    let out = w.engine.evaluate_buy_path("0xaaa", &f, None, ResumeOpts::new());
    assert_eq!(out.reason.as_deref(), Some("买入熔断短路（连续链上买入失败已拉黑）"));
    assert_eq!(w.engine.buy_signal_throttle.size(), 0);
    w.engine.buy_blocked_tokens.clear();
    // no price: throttle consumed, no signal row, markBuyFire not called
    let f0 = jsv(buy_factors(10.0, 0.0));
    let out0 = w.engine.evaluate_buy_path("0xaaa", &f0, None, ResumeOpts::new());
    assert_eq!(out0.reason.as_deref(), Some("无有效价格（USD 换算未就绪）"));
    assert_eq!(w.engine.buy_signal_throttle.size(), 1);
    assert!(w.signals.0.borrow().rows.is_empty());
    assert!(w.fa.borrow().buy_fire.is_empty());
    assert!(w.gate.0.borrow().calls.is_empty());
    // no trigger
    let f_low = jsv(buy_factors(1.0, 2.0));
    let out_low = w.engine.evaluate_buy_path("0xaaa", &f_low, None, ResumeOpts::new());
    assert_eq!(out_low.reason.as_deref(), Some("无触发买入策略"));
}

#[test]
fn normal_point_type_drop_consumes_trigger_and_writes_blocked_metadata() {
    let pack = json!({
        "id": "pack-pt",
        "name": "pt",
        "version": 1,
        "definition": {
            "buyLegs": [buy_leg("tokenAgeSec >= 3", 1, default_sg())],
            "sellLegs": [default_sell_leg()],
            "modules": {
                "cheatCheck": "v2", "actFrontGate": "v2", "buyPointCheck": "v2",
                "factorCheck": "v1", "pointType": "v1"
            }
        }
    });
    let mut w = World::virtual_default();
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    w.engine.start().unwrap();
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    let factors = jsv(buy_factors(10.0, 2.0));
    let out = w.engine.evaluate_buy_path("0xaaa", &factors, None, ResumeOpts::new());
    assert!(!out.success);
    assert_eq!(out.reason.as_deref(), Some("未归入任何点位类型（丢弃不交易）"));
    assert_eq!(w.engine.sg_trigger_count("0xaaa", "buy_0_1"), 1);
    assert!(w.gate.0.borrow().calls.is_empty());
    assert!(w.trades.0.borrow().inserted.is_empty());
    let rows = w.signals.0.borrow();
    let row = rows.rows.values().next().unwrap();
    assert_eq!(row["executed"], false);
    let meta = row["metadata"].as_object().unwrap();
    assert_eq!(meta["pointType"]["type"], "normal");
    assert_eq!(meta["execution_status"], "blocked");
    assert_eq!(meta["execution_reason"], "未归入任何点位类型（丢弃不交易）");
    assert!(w.logger.contains("🚫 点位类型未捕捉，丢弃不交易"));
}

#[test]
fn manual_buy_lock_recheck_after_gate_fails_signal_and_logs() {
    let mut w = started_gate_world(
        json!([buy_leg("tokenAgeSec >= 3", 1, default_sg())]),
        json!({}),
    );
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    w.engine.manual_buy_locks.insert("0xaaa".into());
    let f = jsv(buy_factors(10.0, 2.0));
    let out = w.engine.evaluate_buy_path("0xaaa", &f, None, ResumeOpts::new());
    assert_eq!(out.reason.as_deref(), Some("手动买入锁定中（禁止买入）"));
    assert!(w.gate.0.borrow().calls.iter().any(|c| c == "fp"));
    let rows = w.signals.0.borrow();
    let row = rows.rows.values().next().unwrap();
    assert_eq!(row["executed"], false);
    assert_eq!(row["metadata"]["execution_status"], "failed");
    assert_eq!(
        row["metadata"]["execution_reason"],
        "手动买入锁定中（禁止买入）"
    );
    assert!(w.logger.contains("🚫 禁止买入拦截（检查窗内上锁，执行前收口）"));
    assert!(w.trades.0.borrow().inserted.is_empty());
}

#[test]
fn gate_fp_reject_registers_fp_retry_and_blocks_execution() {
    let mut w = started_gate_world(
        json!([buy_leg("tokenAgeSec >= 3", 1, default_sg())]),
        json!({}),
    );
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    w.gate.set_fp_responses(vec![json!({
        "status": "assessed", "pass": false, "reason": "retail_pvp", "version": "FP183",
        "pvp": null, "arms": [], "trace": null, "gates": [], "observe": null
    })]);
    let factors = jsv(buy_factors(10.0, 2.0));
    let out = w.engine.evaluate_buy_path("0xaaa", &factors, None, ResumeOpts::new());
    assert!(!out.success);
    assert_eq!(out.reason.as_deref(), Some("因子门拒买（retail_pvp）"));
    assert_eq!(w.engine.sg_trigger_count("0xaaa", "buy_0_1"), 1);
    // FA projection recorded blocked=1
    assert_eq!(w.fa.borrow().pre_buy_factors.len(), 1);
    assert_eq!(w.fa.borrow().pre_buy_factors[0].1["blocked"].as_f64(), Some(1.0));
    // gate metadata + failed status
    let rows = w.signals.0.borrow();
    let row = rows.rows.values().next().unwrap();
    assert_eq!(row["executed"], false);
    assert_eq!(row["metadata"]["execution_status"], "failed");
    assert_eq!(row["metadata"]["execution_reason"], "factor_gate_retail_pvp");
    assert_eq!(row["metadata"]["factorCheck"]["reason"], "retail_pvp");
    assert_eq!(row["metadata"]["gateLayer"]["pass"], false);
    // fpRetry registration metadata
    let fp = &row["metadata"]["fpRetry"];
    assert_eq!(fp["budget"].as_f64(), Some(1.0));
    assert_eq!(fp["signalCreatedAt"].as_f64(), Some(w.clock.now()));
    assert_eq!(fp["attempts"], json!([]));
    drop(rows);
    assert!(w.engine.fp_retry.pending_of("0xaaa").is_some());
    assert!(w.logger.contains("FpRetry 登记"));

    // FP retry eval tick: second fp response passes → resume executes buy
    w.gate.set_fp_responses(vec![json!({
        "status": "assessed", "pass": true, "version": "FP183",
        "pvp": null, "arms": [], "trace": null, "gates": [], "observe": null
    })]);
    let registered_at = w.clock.now();
    w.clock.advance(200.0);
    // on_factors_updated buy branch: token monitoring, no debounce; fp retry consumes tick
    w.engine.on_factors_updated("0xaaa", &factors, None);
    assert!(w.engine.fp_retry.pending_of("0xaaa").is_none());
    assert_eq!(w.engine.get_token("0xaaa").unwrap().status, "bought");
    assert_eq!(w.engine.sg_trigger_count("0xaaa", "buy_0_1"), 1);
    // original signal row reused & terminal executed
    let rows = w.signals.0.borrow();
    assert_eq!(rows.rows.len(), 1);
    let row = rows.rows.values().next().unwrap();
    assert_eq!(row["executed"], true);
    assert_eq!(row["metadata"]["fpRetry"]["attempts"][0]["verdict"], "pass");
    assert_eq!(row["metadata"]["fpRetry"]["attempts"][0]["n"].as_f64(), Some(1.0));
    assert_eq!(row["metadata"]["execution_status"], "executed");
    // entry activity anchor = original signal registration time (resume)
    assert_eq!(w.fa.borrow().entry_activity.get("0xaaa"), Some(&registered_at));
    assert_eq!(w.fa.borrow().buy_states.get("0xaaa").unwrap().buy_signal_at, Some(w.clock.now()));
}

#[test]
fn fp_retry_skip_when_condition_false_and_expire_after_horizon() {
    let mut w = started_gate_world(
        json!([buy_leg("tokenAgeSec >= 3", 1, default_sg())]),
        json!({}),
    );
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    w.gate.set_fp_responses(vec![json!({
        "status": "assessed", "pass": false, "reason": "retail_pvp", "version": "FP183",
        "pvp": null, "arms": [], "trace": null, "gates": [], "observe": null
    })]);
    let factors = jsv(buy_factors(10.0, 2.0));
    let out = w.engine.evaluate_buy_path("0xaaa", &factors, None, ResumeOpts::new());
    assert!(!out.success);
    // condition flips false → skip, no budget burn, pending kept
    let low_factors = jsv(buy_factors(1.0, 2.0));
    w.clock.advance(200.0);
    w.engine.on_factors_updated("0xaaa", &low_factors, None);
    let rows = w.signals.0.borrow();
    let row = rows.rows.values().next().unwrap();
    // skip does not rewrite metadata (written on next record/expire)
    assert!(row["metadata"]["fpRetry"].get("skipped").is_none());
    assert_eq!(row["metadata"]["fpRetry"]["attempts"], json!([]));
    assert!(w.engine.fp_retry.pending_of("0xaaa").is_some());
    // gate was not re-called (no queued responses consumed)
    assert_eq!(w.gate.0.borrow().fp_responses.len(), 0);
    drop(rows);
    // past horizon (30s strict >) → expired, pending cleared, metadata expired:true
    w.clock.advance(30_001.0);
    w.engine.on_factors_updated("0xaaa", &low_factors, None);
    assert!(w.engine.fp_retry.pending_of("0xaaa").is_none());
    let rows = w.signals.0.borrow();
    let row = rows.rows.values().next().unwrap();
    assert_eq!(row["metadata"]["fpRetry"]["expired"], true);
    assert_eq!(row["metadata"]["fpRetry"]["skipped"], 1);
    assert_eq!(w.gate.0.borrow().fp_responses.len(), 0);
}

#[test]
fn fp_retry_reject_exhausts_budget_and_marks_exhausted() {
    let mut w = started_gate_world(
        json!([buy_leg("tokenAgeSec >= 3", 1, default_sg())]),
        json!({}),
    );
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    let reject = json!({
        "status": "assessed", "pass": false, "reason": "retail_pvp", "version": "FP183",
        "pvp": null, "arms": [], "trace": null, "gates": [], "observe": null
    });
    w.gate.set_fp_responses(vec![reject.clone(), reject]);
    let factors = jsv(buy_factors(10.0, 2.0));
    let out = w.engine.evaluate_buy_path("0xaaa", &factors, None, ResumeOpts::new());
    assert!(!out.success);
    w.clock.advance(200.0);
    w.engine.on_factors_updated("0xaaa", &factors, None);
    assert!(w.engine.fp_retry.pending_of("0xaaa").is_none());
    let rows = w.signals.0.borrow();
    let row = rows.rows.values().next().unwrap();
    let fp = &row["metadata"]["fpRetry"];
    assert_eq!(fp["exhausted"], true);
    assert_eq!(fp["attempts"][0]["verdict"], "reject");
    assert_eq!(fp["attempts"][0]["reason"], "因子门拒买（retail_pvp）");
    assert_eq!(row["executed"], false);
}

#[test]
fn fp_retry_resume_reuses_passed_gate_result_without_second_pull() {
    let mut w = started_gate_world(
        json!([buy_leg("tokenAgeSec >= 3", 1, default_sg())]),
        json!({}),
    );
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    // first call rejected at fp
    w.gate.set_fp_responses(vec![json!({
        "status": "assessed", "pass": false, "reason": "retail_pvp", "version": "FP183",
        "pvp": null, "arms": [], "trace": null, "gates": [], "observe": null
    })]);
    let factors = jsv(buy_factors(10.0, 2.0));
    let _ = w.engine.evaluate_buy_path("0xaaa", &factors, None, ResumeOpts::new());
    let calls_after_first = w.gate.0.borrow().calls.clone();
    // retry passes
    w.gate.set_fp_responses(vec![json!({
        "status": "assessed", "pass": true, "version": "FP183",
        "pvp": null, "arms": [], "trace": null, "gates": [], "observe": null
    })]);
    w.clock.advance(200.0);
    w.engine.on_factors_updated("0xaaa", &factors, None);
    // only one retry evaluate (prepare+fp+af+cheat+bp) — no extra gate call on resume
    let calls = w.gate.0.borrow().calls.clone();
    assert_eq!(calls.len(), calls_after_first.len() + 5);
    assert_eq!(w.engine.get_token("0xaaa").unwrap().status, "bought");
}

#[test]
fn buy_success_graduation_race_emits_graduation_sell() {
    let mut w = started_gate_world(
        json!([buy_leg("tokenAgeSec >= 3", 1, default_sg())]),
        json!({}),
    );
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    let snap = richer_engine::r#abstract::lifecycle::FaTokenSnapshot {
        last_tick_at: Some(w.clock.now()),
        last_substantial_tick_at: Some(w.clock.now()),
        graduated: true,
        last_funds_bnb: 15.0,
        current_price_bnb: 0.0033,
        platform: Some("fourmeme".into()),
        symbol: Some("AAA".into()),
        total_supply: 1e9,
        creator_address: Some("0xcreator".into()),
        quote_token: None,
        tick_count: 1,
    };
    w.fa.snapshot("0xaaa", snap);
    w.fa.factors(
        "0xaaa",
        &[
            ("profitPercent", FactorValueLike::Num(30.0)),
            ("currentPrice", FactorValueLike::Num(2.6)),
            ("graduationProgress", FactorValueLike::Num(1.0)),
        ],
    );
    let factors = jsv(buy_factors(10.0, 2.0));
    let out = w.engine.evaluate_buy_path("0xaaa", &factors, None, ResumeOpts::new());
    assert!(out.success, "{out:?}");
    // two trades: buy then graduation sell
    assert_eq!(w.trades.0.borrow().inserted.len(), 2);
    assert_eq!(w.trades.0.borrow().inserted[0]["trade_direction"], "buy");
    assert_eq!(w.trades.0.borrow().inserted[1]["trade_direction"], "sell");
    assert!(w.engine.graduation_sold_tokens.contains("0xaaa"));
    assert!(w.logger.contains("毕业事件驱动全清"));
}

#[test]
fn buy_success_burst_arm_metadata_true_when_cheat_sbw_burst() {
    let mut w = started_gate_world(
        json!([buy_leg("tokenAgeSec >= 3", 1, default_sg())]),
        json!({}),
    );
    // pack with burstCooldown config
    let pack = json!({
        "id": "pack-bc",
        "name": "bc",
        "version": 1,
        "definition": {
            "buyLegs": [buy_leg("tokenAgeSec >= 3", 1, default_sg())],
            "sellLegs": [default_sell_leg()],
            "burstCooldown": {"check1Sec": 15, "check1MinAbsorbBnb": 0.1, "check2ConfirmSec": 8, "check2Sec": 30, "check2MinAbsorbBnb": 0.05},
            "modules": {"cheatCheck": "v2", "actFrontGate": "v2", "buyPointCheck": "v2", "factorCheck": "v1"}
        }
    });
    let mut w2 = World::virtual_default();
    w2.init(pack, json!({"tradeAmount": 0.1, "fourmemeWs": {"buySignalCooldownMs": 0}})).unwrap();
    w2.engine.start().unwrap();
    w2.gate.0.borrow_mut().cheat_response = Some(jsv(json!({
        "status": "analyzed", "grade": "healthy", "levels": {"stallBurstWave": 1}
    })));
    w2.seed_token("0xbbb", "BBB", "monitoring", None, None);
    let factors = jsv(buy_factors(10.0, 2.0));
    let out = w2.engine.evaluate_buy_path("0xbbb", &factors, None, ResumeOpts::new());
    assert!(out.success, "{out:?}");
    assert_eq!(w2.fa.borrow().burst_arm.len(), 1);
    assert_eq!(w2.fa.borrow().burst_arm[0].0, "0xbbb");
    let rows = w2.signals.0.borrow();
    let row = rows.rows.values().next().unwrap();
    assert_eq!(row["metadata"]["burstCooldownArm"]["armed"], true);
    let _ = &mut w;
}

#[test]
fn buy_success_burst_arm_false_logs_not_armed() {
    let pack = json!({
        "id": "pack-bc",
        "name": "bc",
        "version": 1,
        "definition": {
            "buyLegs": [buy_leg("tokenAgeSec >= 3", 1, default_sg())],
            "sellLegs": [default_sell_leg()],
            "burstCooldown": {"check1Sec": 15, "check1MinAbsorbBnb": 0.1, "check2ConfirmSec": 8, "check2Sec": 30, "check2MinAbsorbBnb": 0.05},
            "modules": {"cheatCheck": "v2", "actFrontGate": "v2", "buyPointCheck": "v2", "factorCheck": "v1"}
        }
    });
    let mut w = World::virtual_default();
    w.init(pack, json!({"tradeAmount": 0.1, "fourmemeWs": {"buySignalCooldownMs": 0}})).unwrap();
    w.engine.start().unwrap();
    w.seed_token("0xbbb", "BBB", "monitoring", None, None);
    let factors = jsv(buy_factors(10.0, 2.0));
    let out = w.engine.evaluate_buy_path("0xbbb", &factors, None, ResumeOpts::new());
    assert!(out.success, "{out:?}");
    assert!(w.fa.borrow().burst_arm.is_empty());
    assert!(w.logger.contains("sbw 未确认 burst → 不 arm 承接冷盘"));
    let rows = w.signals.0.borrow();
    let row = rows.rows.values().next().unwrap();
    assert_eq!(row["metadata"]["burstCooldownArm"]["armed"], false);
}

#[test]
fn run_buy_evaluation_early_gates() {
    let mut w = started_gate_world(
        json!([buy_leg("tokenAgeSec >= 3", 1, default_sg())]),
        json!({}),
    );
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    w.fa.factors(
        "0xaaa",
        &[
            ("tokenAgeSec", FactorValueLike::Num(10.0)),
            ("currentPrice", FactorValueLike::Num(2.0)),
            ("currentPriceBnb", FactorValueLike::Num(0.0033)),
            ("tradeCount", FactorValueLike::Num(7.0)),
        ],
    );
    // token lock blocks
    w.engine.token_locks.insert("0xaaa".into());
    let out = w.engine.run_buy_evaluation("0xaaa", None);
    assert_eq!(out.reason.as_deref(), Some("token 已锁定禁止买入"));
    w.engine.token_locks.clear();
    // cum loss lock blocks
    w.engine.cumulative_loss_lock_pct = Some(-10.0);
    w.engine.cum_loss_totals.insert("0xaaa".into(), -10.0);
    let out = w.engine.run_buy_evaluation("0xaaa", None);
    assert_eq!(out.reason.as_deref(), Some("累计亏损闩锁禁止买入"));
    w.engine.cumulative_loss_lock_pct = None;
    // manual buy lock blocks silently at entry
    w.engine.manual_buy_locks.insert("0xaaa".into());
    let out = w.engine.run_buy_evaluation("0xaaa", None);
    assert_eq!(out.reason.as_deref(), Some("禁止买入锁定中"));
    assert!(w.signals.0.borrow().rows.is_empty());
    assert!(w.gate.0.borrow().calls.is_empty());
    w.engine.manual_buy_locks.clear();
    // happy path via FA build_factor_map + debounce fire
    let out = w.engine.run_buy_evaluation("0xaaa", None);
    assert!(out.success, "{out:?}");
    assert!(w.engine.metrics.last_buy_eval_at.is_some());
}

#[test]
fn on_factors_updated_buy_branch_schedules_debounce_and_fires_timer() {
    let mut w = World::virtual_default();
    w.init(
        gate_pack(json!([buy_leg("tokenAgeSec >= 3", 1, default_sg())])),
        json!({"tradeAmount": 0.1, "fourmemeWs": {"signalDebounceMs": 200, "signalDebounceMaxWaitMs": 1000, "buySignalCooldownMs": 0}}),
    )
    .unwrap();
    w.engine.start().unwrap();
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    w.fa.factors(
        "0xaaa",
        &[
            ("tokenAgeSec", FactorValueLike::Num(10.0)),
            ("currentPrice", FactorValueLike::Num(2.0)),
            ("currentPriceBnb", FactorValueLike::Num(0.0033)),
            ("tradeCount", FactorValueLike::Num(7.0)),
        ],
    );
    let factors = jsv(buy_factors(10.0, 2.0));
    let tick1 = json!({"tx_hash": "0xt1", "log_index": 1, "timestamp": w.clock.now()});
    w.engine.on_factors_updated("0xaaa", &factors, Some(&tick1));
    assert_eq!(w.engine.metrics.factors_updated_count, 1);
    assert_eq!(w.engine.metrics.last_factors_updated_at, Some(w.clock.now()));
    assert!(!w.gate.0.borrow().calls.iter().any(|c| c == "prepare"));
    assert_eq!(w.engine.buy_debouncer.size(), 1);
    // second touch within debounce: suppressed count++, timer reset
    w.clock.advance(100.0);
    w.scheduler.advance_clock(w.clock.now());
    w.engine.on_factors_updated("0xaaa", &factors, Some(&tick1));
    assert_eq!(w.engine.metrics.debounce_suppressed, 1);
    // advance to 200ms after last touch → fires buy evaluation
    w.advance_and_fire(200.0);
    assert!(w.engine.metrics.debounce_fired >= 1);
    assert_eq!(w.engine.get_token("0xaaa").unwrap().status, "bought");
    assert!(w.signals.0.borrow().rows.len() == 1);
}

#[test]
fn on_factors_updated_premise_and_sell_branch_skips_buy_when_bought() {
    let mut w = simple_buy_world_min();
    w.seed_holding("0xaaa", "AAA", 1.0, 2.0);
    let factors = jsv(json!({
        "profitPercent": 5.0,
        "currentPrice": 2.1,
        "tokenAgeSec": 10.0
    }));
    w.engine.on_factors_updated("0xaaa", &factors, None);
    // sell path evaluated (no trigger), no buy debounce scheduled
    assert_eq!(w.engine.buy_debouncer.size(), 0);
    assert_eq!(w.engine.metrics.factors_updated_count, 1);
}

fn simple_buy_world_min() -> World {
    let mut w = World::virtual_default();
    w.init(
        pure_pack(
            json!([{"condition": "tokenAgeSec >= 3"}]),
            json!([default_sell_leg()]),
        ),
        json!({"tradeAmount": 0.1}),
    )
    .unwrap();
    w.engine.start().unwrap();
    w
}

#[test]
fn on_factors_updated_observation_signal_insert_and_failure_warn() {
    let mut w = World::new(WorldOpts {
        with_observation_repo: true,
        ..WorldOpts::default()
    });
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(
        pack,
        json!({"fourmemeWs": {"observationSignals": {"enabled": true, "maxPerToken": 2}}}),
    )
    .unwrap();
    w.seed_token("0xobs", "OBS", "monitoring", None, None);
    let f = jsv(json!({"marketCap": 20000.0, "narrativeRating": 2.0}));
    w.engine.on_factors_updated("0xobs", &f, None);
    {
        let signals = w.signals.0.borrow();
        assert_eq!(signals.insert_calls.len(), 1);
        let row = &signals.insert_calls[0];
        assert_eq!(row["signal_type"], "OBSERVE");
        assert_eq!(row["action"], "hold");
        assert_eq!(row["token_address"], "0xobs");
        assert_eq!(row["metadata"]["observation"]["trigger"], "both");
        assert_eq!(row["metadata"]["observation"]["index"], 1);
        assert!(row["metadata"]["trendFactors"].is_object());
    }
    // second token: insert throws → observe state consumed but warning logged (no swallow)
    w.seed_token("0xobs2", "OB2", "monitoring", None, None);
    w.signals.0.borrow_mut().fail_insert_remaining = 1;
    w.engine
        .on_factors_updated("0xobs2", &jsv(json!({"marketCap": 20000.0})), None);
    assert!(w.logger.contains("观察信号落库失败"));
    {
        let signals = w.signals.0.borrow();
        // failed attempt still recorded in insert_calls, but no row persisted
        assert_eq!(signals.insert_calls.len(), 2);
        assert_eq!(signals.rows.len(), 1);
        assert!(signals.rows.contains_key("0xobs") || signals.rows.values().any(|r| r["token_address"] == "0xobs"));
    }
    let observe_states = w.engine.observation_service.as_ref().unwrap().states();
    assert_eq!(observe_states.get("0xobs2").map(|s| s.count), Some(1));
    // already bought token is skipped by observation service
    w.seed_token("0xobs3", "OB3", "bought", Some(1.0), Some(w.clock.now()));
    w.engine
        .on_factors_updated("0xobs3", &jsv(json!({"marketCap": 20000.0})), None);
    assert_eq!(w.signals.0.borrow().insert_calls.len(), 2);
}

#[test]
fn gate_layer_pull_ticks_wiring_selects_platform_collector_and_converts_shape() {
    use richer_analysis::buy_point::service::PullTicks;
    use richer_analysis::cheat_service::types::PullTicksSource;
    use richer_engine::r#abstract::gate_orchestrator::{GateLayerContext, GateServices};
    use richer_engine::traits::PulledTicks;
    use richer_strategy::strategy::value::JsVal;
    use std::cell::RefCell;
    use std::rc::Rc;

    type PullResult = Result<JsVal, String>;
    struct RecordingGateServices {
        bp_pull: Option<Box<dyn PullTicks>>,
        cheat_pull: Option<Box<dyn PullTicksSource>>,
        recorded: Rc<RefCell<Vec<(String, Option<f64>, PullResult, PullResult)>>>,
    }
    impl GateServices for RecordingGateServices {
        fn prepare_gate_layer(
            &mut self,
            token_address: &str,
            _meta: &JsVal,
            _context: &JsVal,
            opts: &JsVal,
        ) -> JsVal {
            let anchor = match opts.prop("anchorMs") {
                JsVal::Number(n) if n.is_finite() => Some(n),
                _ => None,
            };
            let bp = self
                .bp_pull
                .as_mut()
                .expect("bp pull wired")
                .pull(token_address, anchor);
            let cheat = self
                .cheat_pull
                .as_mut()
                .expect("cheat pull wired")
                .pull_ticks(token_address, anchor);
            self.recorded
                .borrow_mut()
                .push((token_address.to_string(), anchor, bp, cheat));
            JsVal::object_pairs([
                ("ok", JsVal::Bool(false)),
                ("status", JsVal::str("error")),
                ("reason", JsVal::str("probe")),
            ])
        }
        fn evaluate_factor_pre_buy(
            &mut self,
            _t: &str,
            _m: &JsVal,
            _c: &JsVal,
            _o: &JsVal,
        ) -> Result<JsVal, String> {
            Err("unused".into())
        }
        fn evaluate_act_front(&mut self, _t: &str, _m: &JsVal, _c: &JsVal, _o: &JsVal) -> JsVal {
            JsVal::object()
        }
        fn gate_buy_point(
            &mut self,
            _t: &str,
            _a: &JsVal,
            _b: &JsVal,
            _c: &JsVal,
        ) -> Result<JsVal, String> {
            Ok(JsVal::object())
        }
        fn tpa_evaluate(&mut self, _input: &JsVal) -> Result<JsVal, String> {
            Err("unused".into())
        }
        fn evaluate_factor_bp(
            &mut self,
            _p: &JsVal,
            _c: &JsVal,
            _o: &JsVal,
        ) -> Result<JsVal, String> {
            Err("unused".into())
        }
        fn has_tpa_service(&self) -> bool {
            false
        }
        fn set_pull_ticks(&mut self, pull: Option<Box<dyn PullTicks>>) {
            self.bp_pull = pull;
        }
        fn set_cheat_pull_ticks(&mut self, pull: Option<Box<dyn PullTicksSource>>) {
            self.cheat_pull = pull;
        }
    }

    let recorded = Rc::new(RefCell::new(Vec::new()));
    let mut w = World::new(WorldOpts {
        with_gate: false,
        with_collector: true,
        ..WorldOpts::default()
    });
    // Add a flap collector alongside the default fourmeme fake.
    let flap_pulled = Rc::new(RefCell::new(std::collections::HashMap::new()));
    flap_pulled.borrow_mut().insert(
        "0xflap".to_string(),
        PulledTicks {
            rows: vec![json!({"tx_hash": "0xtflap", "block_number": 9, "price_bnb": 0.5})],
            anchor_tick_count: 3,
            capped: true,
            partial: false,
        },
    );
    w.engine
        .collectors_rc
        .borrow_mut()
        .push(Box::new(FakeCollector {
            label: "flap".into(),
            stops: w.stops.clone(),
            bnb_usd: 600.0,
            last_msg: w.collector_last_msg.clone(),
            start_time: w.collector_start_time.clone(),
            pulled: flap_pulled,
            reconnect_calls: w.collector_reconnect.clone(),
            fail_stop: false,
            start_calls: w.collector_starts.clone(),
        }));
    // fourmeme ring has a different row; platform selection must pick flap.
    w.collector_pulled.borrow_mut().insert(
        "0xflap".to_string(),
        PulledTicks {
            rows: vec![json!({"tx_hash": "0xtfourmeme"})],
            anchor_tick_count: 99,
            capped: false,
            partial: false,
        },
    );
    w.engine.ports.gate_services = Some(Box::new(RecordingGateServices {
        bp_pull: None,
        cheat_pull: None,
        recorded: recorded.clone(),
    }));
    w.init_simple().unwrap();
    // install_gate_pull_ticks must have wired both BP and cheat pull sources
    w.seed_token("0xflap", "FLP", "monitoring", None, None);
    w.engine
        .token_pool
        .get_token_mut("0xflap", Some("bsc"))
        .unwrap()
        .platform = "flap".into();
    let token = w.engine.get_token("0xflap").cloned().unwrap();
    let mut ctx = GateLayerContext::new(jsv(json!({})), jsv(json!({})));
    ctx.anchor_ms = Some(12_345.0);
    let _ = w.engine.evaluate_gate_layer(
        "0xflap",
        &token,
        &jsv(json!({})),
        None,
        &jsv(json!({})),
        &jsv(json!({})),
        &ctx,
    );
    assert_eq!(recorded.borrow().len(), 1);
    let (tok, anchor, bp, cheat) = recorded.borrow()[0].clone();
    assert_eq!(tok, "0xflap");
    assert_eq!(anchor, Some(12_345.0));
    for res in [bp, cheat] {
        let v = res.expect("pull ok");
        let rows = match v.prop("rows") {
            JsVal::Array(items) => items,
            other => panic!("rows not array: {other:?}"),
        };
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].prop("tx_hash").js_to_string(), "0xtflap");
        assert_eq!(v.prop("anchorTickCount").js_to_number(), 3.0);
        assert!(v.prop("capped").js_truthy());
        assert!(!v.prop("partial").js_truthy());
    }
    // preferred platform cleared after call
    assert!(w.engine.gate_pull_platform.borrow().is_none());
    // ring miss → Null (not an error)
    w.seed_token("0xmiss", "MIS", "monitoring", None, None);
    let token2 = w.engine.get_token("0xmiss").cloned().unwrap();
    let _ = w.engine.evaluate_gate_layer(
        "0xmiss",
        &token2,
        &jsv(json!({})),
        None,
        &jsv(json!({})),
        &jsv(json!({})),
        &GateLayerContext::new(jsv(json!({})), jsv(json!({}))),
    );
    let (_, _, bp2, cheat2) = recorded.borrow()[1].clone();
    assert!(matches!(bp2, Ok(JsVal::Null)));
    assert!(matches!(cheat2, Ok(JsVal::Null)));
}


#[test]
fn live_evaluate_buy_path_clears_native_balance_prefetch_on_rejection() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    w.init(
        gate_pack(json!([buy_leg("tokenAgeSec >= 3", 1, default_sg())])),
        json!({
            "tradeAmount": 0.1,
            "positionManagement": {"perCardBNB": 0.025},
            "fourmemeWs": {"buySignalCooldownMs": 3000, "buySignalMaxPerToken": 2}
        }),
    )
    .unwrap();
    w.engine.start().unwrap();
    w.seed_token("0xaaa", "AAA", "monitoring", None, None);
    w.gate.set_fp_responses(vec![json!({
        "status": "assessed", "pass": false, "reason": "retail_pvp", "version": "FP183",
        "pvp": null, "arms": [], "trace": null, "gates": [], "observe": null
    })]);
    let factors = jsv(buy_factors(10.0, 2.0));
    let out = w.engine.evaluate_buy_path("0xaaa", &factors, None, ResumeOpts::new());
    assert!(!out.success);
    assert_eq!(out.reason.as_deref(), Some("因子门拒买（retail_pvp）"));
    // Prefetch was started for this evaluation (init 1 + start prefetch 1 = 2) …
    let calls = w
        .live
        .lock()
        .unwrap()
        .domains
        .get("fourmeme")
        .map(|d| d.get_native_balance_calls)
        .unwrap_or(0);
    assert!(calls >= 2, "expected native balance prefetch call, got {calls}");
    // … and `finally` cleared the matching slot after the rejection.
    assert!(w.engine.native_balance_prefetch.is_none());

    // A mismatch token's slot is not cleared by another token's lifecycle.
    w.engine.native_balance_prefetch = Some(richer_engine::r#abstract::live::NativeBalancePrefetch {
        token_address: "0xkeep".into(),
        epoch: w.engine.native_balance_epoch,
        started_at: w.clock.now(),
        ok: true,
        value: Some("1".into()),
    });
    w.gate.set_fp_responses(vec![json!({
        "status": "assessed", "pass": false, "reason": "retail_pvp", "version": "FP183",
        "pvp": null, "arms": [], "trace": null, "gates": [], "observe": null
    })]);
    let _ = w.engine.evaluate_buy_path("0xbbb", &jsv(buy_factors(10.0, 2.0)), None, ResumeOpts::new());
    assert_eq!(
        w.engine.native_balance_prefetch.as_ref().map(|p| p.token_address.as_str()),
        Some("0xkeep")
    );
}
