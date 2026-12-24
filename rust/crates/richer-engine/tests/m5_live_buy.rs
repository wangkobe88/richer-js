//! M5 live buy execution (`_executeBuyLive`; traders-live §4.8.4/§4.8.7).

mod m5_orchestration_support;

use m5_orchestration_support::*;
use richer_engine::r#abstract::lifecycle::EngineMode;
use richer_engine::r#abstract::signals::EngineSignal;
use serde_json::{json, Map, Value};

fn live_world(extra: Value) -> World {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    let mut cfg = Map::new();
    cfg.insert("tradeAmount".into(), json!(0.1));
    if let Some(m) = extra.as_object() {
        for (k, v) in m {
            cfg.insert(k.clone(), v.clone());
        }
    }
    w.init(pack, Value::Object(cfg)).unwrap();
    w.alerts.borrow_mut().clear();
    w
}

fn buy_signal(addr: &str, price: f64, cards: Option<Value>, manual: Option<f64>, now: f64) -> EngineSignal {
    let mut s = EngineSignal::new_buy(
        "SYM",
        addr,
        "bsc",
        price,
        "leg",
        Some("buy_0_1"),
        Some("leg"),
        cards,
        json!({"trendFactors": {}}),
        now,
    );
    s.manual_amount_bnb = manual;
    s
}

#[test]
fn amount_zero_short_circuits_without_trader_call_or_streak() {
    let mut w = live_world(json!({"tradeAmount": -1}));
    let sig = buy_signal("0xaaa", 1.5, None, None, w.clock.now());
    let out = w
        .engine
        .execute_buy_live(&sig, Some("sig-1"), &json!({}))
        .unwrap();
    assert!(!out.success);
    assert_eq!(out.reason.as_deref(), Some("tradeAmount 未配置或为 0"));
    assert!(w.live.lock().unwrap().buy_calls("fourmeme").is_empty());
    assert!(w.engine.buy_fail_streak.is_empty());
    assert!(w.trades.0.borrow().inserted.is_empty());
}

#[test]
fn cards_quota_math_metadata_and_ledgers() {
    let mut w = live_world(json!({"positionManagement": {"perCardBNB": 0.05}}));
    w.engine
        .buy_amount_cfg
        .point_type_card_quota
        .insert("market_maker_regular_pit".into(), json!(0.5));
    let mut sig = buy_signal("0xaaa", 1.5, Some(json!(4)), None, w.clock.now());
    sig.metadata.insert(
        "pointType".into(),
        json!({"type": "market_maker_regular_pit"}),
    );
    let out = w
        .engine
        .execute_buy_live(&sig, Some("sig-cards"), &json!({"loopCount": 1}))
        .unwrap();
    assert!(out.success, "{out:?}");
    assert_eq!(out.price_usd, Some(0.3));
    assert_eq!(out.price_bnb, Some(0.001));
    // amount = 0.05 * 4 * 0.5 = 0.1 BNB
    let calls = w.live.lock().unwrap().buy_calls("fourmeme");
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].0, "0xaaa");
    assert_eq!(calls[0].1, "100000000000000000");
    assert_eq!(calls[0].2.slippage_tolerance, 5.0);
    assert_eq!(calls[0].2.max_gas_price, 10.0);
    assert_eq!(calls[0].2.min_out_ratio, 0.5);
    assert_eq!(calls[0].2.expected_token_out, Some(20.0));
    assert_eq!(w.engine.token_cards.get("0xaaa"), Some(&4));
    let rl = w.engine.round_ledger.get("0xaaa").unwrap();
    assert_eq!(rl.buy_usd, 30.0);
    let rows = w.trades.0.borrow();
    let row = &rows.inserted[0];
    assert_eq!(row["trade_direction"], "buy");
    assert_eq!(row["is_virtual_trade"], false);
    assert_eq!(row["success"], true);
    assert_eq!(row["input_amount"], "0.1");
    assert_eq!(row["output_amount"], "100");
    assert_eq!(row["unit_price"], "0.3");
    assert_eq!(row["signal_id"], "sig-cards");
    assert_eq!(row["metadata"]["loopCount"], 1);
    assert_eq!(row["metadata"]["pointType"], "market_maker_regular_pit");
    assert_eq!(
        row["metadata"]["pointTypeCardQuota"],
        json!({"type": "market_maker_regular_pit", "ratio": 0.5, "legCards": 4})
    );
    assert_eq!(row["metadata"]["amountInBnb"], "0.1");
    assert_eq!(row["metadata"]["bnbUsd"], 300.0);
    assert_eq!(
        row["metadata"]["cardTrade"],
        json!({"cards": 4, "before": 0, "after": 4})
    );
    assert_eq!(row["metadata"]["txHash"], "0xtx-buy");
    assert_eq!(row["metadata"]["protocol"], "FourMeme TokenManager2");
    assert_eq!(row["metadata"]["method"], "buyTokenAMAP");
    assert!(w.logger.contains("✅ live 买入成交 | SYM tx=0xtx-buy 得 100 @ 3.0000e-1 USD"));
}

#[test]
fn manual_amount_bnb_overrides_cards_and_skips_card_ledger() {
    let mut w = live_world(json!({"positionManagement": {"perCardBNB": 0.05}}));
    let sig = buy_signal("0xaaa", 1.5, Some(json!(4)), Some(0.3), w.clock.now());
    let out = w.engine.execute_buy_live(&sig, None, &json!({})).unwrap();
    assert!(out.success);
    let calls = w.live.lock().unwrap().buy_calls("fourmeme");
    assert_eq!(calls[0].1, "300000000000000000"); // 0.3 BNB
    assert_eq!(calls[0].2.expected_token_out, Some(60.0));
    assert!(w.engine.token_cards.get("0xaaa").is_none());
    let rows = w.trades.0.borrow();
    assert!(rows.inserted[0]["metadata"].get("cardTrade").is_none());
}


#[test]
fn max_position_tokens_only_gates_new_opens() {
    let mut w = live_world(json!({
        "fourmemeWs": {"live": {"maxPositionTokens": 1}}
    }));
    w.seed_holding("0xaaa", "AAA", 1.0, 1.0);
    let sig = buy_signal("0xbbb", 1.5, None, None, w.clock.now());
    let out = w.engine.execute_buy_live(&sig, None, &json!({})).unwrap();
    assert!(!out.success);
    assert_eq!(
        out.reason.as_deref(),
        Some("持仓数已达上限 1（当前 1），拒绝新开仓 | SYM")
    );
    assert!(w.live.lock().unwrap().buy_calls("fourmeme").is_empty());
    assert!(w.engine.buy_fail_streak.is_empty());

    // adding to an existing position is not blocked
    let sig2 = buy_signal("0xaaa", 1.5, None, None, w.clock.now());
    let out2 = w.engine.execute_buy_live(&sig2, None, &json!({})).unwrap();
    assert!(out2.success, "{out2:?}");
    assert_eq!(w.live.lock().unwrap().buy_calls("fourmeme").len(), 1);
}

#[test]
fn native_balance_gate_includes_reserve_and_does_not_count_streak() {
    let mut w = live_world(json!({
        "fourmemeWs": {"live": {"reserveNative": 0.02}}
    }));
    w.live_push_native_balance("fourmeme", Ok("0.11"));
    let sig = buy_signal("0xaaa", 1.5, None, None, w.clock.now());
    let out = w.engine.execute_buy_live(&sig, None, &json!({})).unwrap();
    assert!(!out.success);
    assert_eq!(
        out.reason.as_deref(),
        Some("链上余额不足: 实际 0.11, 需要 0.1+reserve 0.02")
    );
    assert!(w.live.lock().unwrap().buy_calls("fourmeme").is_empty());
    assert!(w.engine.buy_fail_streak.is_empty());
    assert_eq!(w.trades.0.borrow().inserted.len(), 0);
    // epoch increments after balance read
    assert_eq!(w.engine.native_balance_epoch, 1);
}

#[test]
fn native_balance_prefetch_hit_stale_and_epoch_mismatch() {
    // hit: prefetch consumes one getNativeBalance; execute does not fetch again
    let mut w = live_world(json!({}));
    let base = w.live.lock().unwrap().domains.get("fourmeme").unwrap().get_native_balance_calls;
    w.live_push_native_balance("fourmeme", Ok("0.9"));
    w.engine.start_native_balance_prefetch("0xaaa");
    assert_eq!(
        w.live.lock().unwrap().domains.get("fourmeme").unwrap().get_native_balance_calls,
        base + 1
    );
    let sig = buy_signal("0xaaa", 1.5, None, None, w.clock.now());
    let out = w.engine.execute_buy_live(&sig, None, &json!({})).unwrap();
    assert!(out.success, "{out:?}");
    assert_eq!(
        w.live.lock().unwrap().domains.get("fourmeme").unwrap().get_native_balance_calls,
        base + 1
    );
    assert!(w.engine.native_balance_prefetch.is_none());

    // stale (>5s)
    let mut w = live_world(json!({}));
    let base = w.live.lock().unwrap().domains.get("fourmeme").unwrap().get_native_balance_calls;
    w.live_push_native_balance("fourmeme", Ok("0.9"));
    w.live_push_native_balance("fourmeme", Ok("0.9"));
    w.engine.start_native_balance_prefetch("0xaaa");
    w.clock.advance(5001.0);
    let sig = buy_signal("0xaaa", 1.5, None, None, w.clock.now());
    assert!(w.engine.execute_buy_live(&sig, None, &json!({})).unwrap().success);
    assert_eq!(
        w.live.lock().unwrap().domains.get("fourmeme").unwrap().get_native_balance_calls,
        base + 2
    );

    // token mismatch consumes slot and re-fetches
    let mut w = live_world(json!({}));
    let base = w.live.lock().unwrap().domains.get("fourmeme").unwrap().get_native_balance_calls;
    w.live_push_native_balance("fourmeme", Ok("0.9"));
    w.live_push_native_balance("fourmeme", Ok("0.9"));
    w.engine.start_native_balance_prefetch("0xother");
    let sig = buy_signal("0xaaa", 1.5, None, None, w.clock.now());
    assert!(w.engine.execute_buy_live(&sig, None, &json!({})).unwrap().success);
    assert_eq!(
        w.live.lock().unwrap().domains.get("fourmeme").unwrap().get_native_balance_calls,
        base + 2
    );

    // epoch mismatch
    let mut w = live_world(json!({}));
    let base = w.live.lock().unwrap().domains.get("fourmeme").unwrap().get_native_balance_calls;
    w.live_push_native_balance("fourmeme", Ok("0.9"));
    w.live_push_native_balance("fourmeme", Ok("0.9"));
    w.engine.start_native_balance_prefetch("0xaaa");
    w.engine.native_balance_epoch += 1;
    let sig = buy_signal("0xaaa", 1.5, None, None, w.clock.now());
    assert!(w.engine.execute_buy_live(&sig, None, &json!({})).unwrap().success);
    assert_eq!(
        w.live.lock().unwrap().domains.get("fourmeme").unwrap().get_native_balance_calls,
        base + 2
    );
}

#[test]
fn expected_token_out_missing_when_bnb_usd_or_signal_price_absent() {
    let mut w = live_world(json!({}));
    {
        let mut o = w.oracle.borrow_mut();
        o.bnb_usd = Some(0.0);
        o.refresh = Some(0.0);
    }
    w.engine.last_known_bnb_usd = 0.0;
    let sig = buy_signal("0xaaa", 1.5, None, None, w.clock.now());
    let out = w.engine.execute_buy_live(&sig, None, &json!({})).unwrap();
    assert!(out.success);
    let calls = w.live.lock().unwrap().buy_calls("fourmeme");
    assert_eq!(calls[0].2.expected_token_out, None);
    // actual price falls back to signal.price when bnbUsd is 0
    assert_eq!(out.price_usd, Some(1.5));
}

#[test]
fn preflight_reject_does_not_count_breaker_and_failure_warns_every_time() {
    let mut w = live_world(json!({}));
    w.live_push_buy_failure("fourmeme", "tax too high", true);
    let sig = buy_signal("0xaaa", 1.5, None, None, w.clock.now());
    let out = w.engine.execute_buy_live(&sig, None, &json!({})).unwrap();
    assert!(!out.success);
    assert_eq!(out.reason.as_deref(), Some("tax too high"));
    assert!(w.engine.buy_fail_streak.is_empty());
    assert!(w.engine.buy_blocked_tokens.is_empty());
    assert!(w
        .logger
        .contains("preflight 拒单（不计熔断）| SYM | tax too high"));
    assert!(w
        .logger
        .contains("❌ live 买入失败 | SYM 0xaaa | tax too high"));
    assert!(w.alerts.borrow().is_empty());
}

#[test]
fn buy_failure_streak_trips_breaker_at_three_and_success_resets() {
    let mut w = live_world(json!({}));
    let sig = buy_signal("0xaaa", 1.5, None, None, w.clock.now());
    w.live_push_buy_failure("fourmeme", "first fail", false);
    w.live_push_buy_failure("fourmeme", "second fail", false);
    w.live_push_buy_failure("fourmeme", "third fail", false);
    assert!(!w.engine.execute_buy_live(&sig, None, &json!({})).unwrap().success);
    assert_eq!(w.engine.buy_fail_streak.get("0xaaa"), Some(&1));
    assert!(!w.engine.execute_buy_live(&sig, None, &json!({})).unwrap().success);
    assert_eq!(w.engine.buy_fail_streak.get("0xaaa"), Some(&2));
    assert!(!w.engine.execute_buy_live(&sig, None, &json!({})).unwrap().success);
    assert!(!w.engine.buy_fail_streak.contains_key("0xaaa"));
    assert!(w.engine.buy_blocked_tokens.contains("0xaaa"));
    assert!(w.logger.contains(
        "🛑 买入熔断 | SYM 连续买入失败 3 次（阈值 3），已拉黑至进程重启 | 最后失败: third fail"
    ));
    let alerts = w.alerts.borrow();
    assert_eq!(alerts.len(), 1);
    assert_eq!(alerts[0].0, "🛑 买入熔断");
    assert!(alerts[0].1.contains("token: 0xaaa"));
    drop(alerts);

    // 2 failures + 1 success resets the streak
    let mut w = live_world(json!({}));
    let sig = buy_signal("0xaaa", 1.5, None, None, w.clock.now());
    w.live_push_buy_failure("fourmeme", "f1", false);
    w.live_push_buy_failure("fourmeme", "f2", false);
    w.live_push_buy_ok("fourmeme", "100", "0xtx1");
    assert!(!w.engine.execute_buy_live(&sig, None, &json!({})).unwrap().success);
    assert!(!w.engine.execute_buy_live(&sig, None, &json!({})).unwrap().success);
    assert!(w.engine.execute_buy_live(&sig, None, &json!({})).unwrap().success);
    assert!(!w.engine.buy_fail_streak.contains_key("0xaaa"));
    assert!(!w.engine.buy_blocked_tokens.contains("0xaaa"));
    // subsequent failure starts from 1 again
    w.live_push_buy_failure("fourmeme", "f3", false);
    assert!(!w.engine.execute_buy_live(&sig, None, &json!({})).unwrap().success);
    assert_eq!(w.engine.buy_fail_streak.get("0xaaa"), Some(&1));
}

#[test]
fn trader_exception_counts_buy_failure() {
    let mut w = live_world(json!({}));
    w.live_push_buy_err("fourmeme", "rpc exploded");
    let sig = buy_signal("0xaaa", 1.5, None, None, w.clock.now());
    let out = w.engine.execute_buy_live(&sig, None, &json!({})).unwrap();
    assert!(!out.success);
    assert_eq!(out.reason.as_deref(), Some("rpc exploded"));
    assert_eq!(out.error.as_deref(), Some("rpc exploded"));
    assert_eq!(w.engine.buy_fail_streak.get("0xaaa"), Some(&1));
    assert!(w.logger.contains("异常 | rpc exploded"));
}

#[test]
fn actual_fill_estimate_fallback_and_invalid_quantity_early_return() {
    let mut w = live_world(json!({}));
    let mut r = LiveTraderHub::buy_success("", "0xtx1");
    r.actual_amount_out = Some("not-a-number".into());
    w.live.lock().unwrap().push_buy("fourmeme", Ok(r));
    let sig = buy_signal("0xaaa", 1.5, None, None, w.clock.now());
    let out = w.engine.execute_buy_live(&sig, None, &json!({})).unwrap();
    assert!(out.success, "{out:?}");
    assert_eq!(out.price_usd, Some(1.5));
    assert_eq!(out.price_bnb, Some(0.005));
    assert!(w
        .logger
        .contains("实际成交数量未知（receipt 解析失败），按信号价估算 20"));
    assert_eq!(w.trades.0.borrow().inserted[0]["output_amount"], "20");
    assert_eq!(w.trades.0.borrow().inserted[0]["unit_price"], "1.5");

    // estimate also 0 → early return, no streak, no trade row
    let mut w = live_world(json!({}));
    let mut r = LiveTraderHub::buy_success("0", "0xtx1");
    r.actual_amount_out = Some("0".into());
    w.live.lock().unwrap().push_buy("fourmeme", Ok(r));
    let sig = buy_signal("0xaaa", 0.0, None, None, w.clock.now());
    {
        let mut o = w.oracle.borrow_mut();
        o.bnb_usd = Some(0.0);
        o.refresh = Some(0.0);
    }
    w.engine.last_known_bnb_usd = 0.0;
    let out = w.engine.execute_buy_live(&sig, None, &json!({})).unwrap();
    assert!(!out.success);
    assert_eq!(out.reason.as_deref(), Some("成交数量无效: 0"));
    assert!(w.engine.buy_fail_streak.is_empty());
    assert!(w.trades.0.borrow().inserted.is_empty());
}

#[test]
fn live_record_trade_reconcile_failure_is_isolated_div_003() {
    let mut w = live_world(json!({}));
    // make PM buy fail (insufficient cash) and reconcile RPC throw
    if let Some(pf) = w
        .engine
        .portfolio_manager
        .portfolios
        .get_mut(&w.engine.portfolio_id)
    {
        pf.cash_balance = richer_core::decimal::Decimal::from_str_default("0.0001").unwrap();
    }
    w.live_push_native_balance("fourmeme", Ok("1.0")); // balance gate passes
    w.live_push_native_balance("fourmeme", Err("rpc boom")); // reconcile throws
    w.live_push_buy_ok("fourmeme", "100", "0xtx-buy");
    let sig = buy_signal("0xaaa", 1.5, None, None, w.clock.now());
    let out = w.engine.execute_buy_live(&sig, Some("sig-div"), &json!({})).unwrap();
    // chain success is never rewritten to failure (DIV-M5-LIVE-003)
    assert!(out.success, "{out:?}");
    assert_eq!(out.tx_hash.as_deref(), Some("0xtx-buy"));
    assert_eq!(w.trades.0.borrow().inserted.len(), 1);
    assert!(w.engine.buy_fail_streak.is_empty());
    assert!(w.engine.buy_blocked_tokens.is_empty());
    assert_eq!(w.live.lock().unwrap().buy_calls("fourmeme").len(), 1); // no re-buy
    assert!(w.logger.contains(
        "记账失败（Insufficient cash balance. Required: 30, Available: 0.0001），对账修正 cash 后重试"
    ));
    assert!(w.logger.contains("对账失败（不影响链上成交事实）: rpc boom"));
    assert!(w.logger.contains(
        "记账失败（链上已成交，持仓账目待 _syncHoldings 对账）: Insufficient cash balance. Required: 30, Available: 0.0001"
    ));
    let alerts = w.alerts.borrow();
    assert_eq!(alerts.len(), 2);
    assert_eq!(alerts[0].0, "⚠️ live 记账/对账失败（链上已成交）");
    assert_eq!(alerts[1].0, "⚠️ live 记账失败（链上已成交）");
    assert!(alerts[1].1.contains("buy 0xaaa 链上已成交"));
    drop(alerts);
    // card/round ledger still updated after success despite booking failure
    assert!(w.engine.round_ledger.contains_key("0xaaa"));
}

#[test]
fn live_record_trade_reconcile_retries_and_succeeds_when_cash_fixed() {
    let mut w = live_world(json!({}));
    if let Some(pf) = w
        .engine
        .portfolio_manager
        .portfolios
        .get_mut(&w.engine.portfolio_id)
    {
        pf.cash_balance = richer_core::decimal::Decimal::from_str_default("0.0001").unwrap();
    }
    w.live_push_native_balance("fourmeme", Ok("1.0")); // gate
    w.live_push_native_balance("fourmeme", Ok("1.0")); // reconcile native
    w.live_push_buy_ok("fourmeme", "100", "0xtx-buy");
    let sig = buy_signal("0xaaa", 1.5, None, None, w.clock.now());
    let out = w.engine.execute_buy_live(&sig, None, &json!({})).unwrap();
    assert!(out.success);
    assert!(w.logger.contains("记账失败（Insufficient cash balance. Required: 30, Available: 0.0001），对账修正 cash 后重试"));
    assert!(!w.logger.contains("记账失败（链上已成交"));
    assert!(w.alerts.borrow().is_empty());
    // second PM booking succeeded → position opened
    assert!(w.engine.get_holding("0xaaa").is_some());
    // reconcile set cash = (1.0 - 0.01) * 300 = 297, then buy 0.15 → 296.85
    let pf = w.engine.portfolio_manager.get_portfolio(&w.engine.portfolio_id).unwrap();
    assert!((pf.cash_balance.to_number() - 267.0).abs() < 1e-9, "{}", pf.cash_balance.to_number());
}

#[test]
fn process_signal_live_buy_enqueues_signal_saves_trade_and_updates_status() {
    let mut w = live_world(json!({}));
    w.seed_token("0xaaa", "SYM", "monitoring", None, None);
    w.fa.snapshot(
        "0xaaa",
        richer_engine::r#abstract::lifecycle::FaTokenSnapshot {
            last_tick_at: Some(w.clock.now()),
            last_substantial_tick_at: Some(w.clock.now()),
            graduated: false,
            last_funds_bnb: 0.0,
            current_price_bnb: 0.005,
            platform: Some("fourmeme".into()),
            symbol: Some("SYM".into()),
            total_supply: 1e9,
            creator_address: None,
            quote_token: None,
            tick_count: 1,
        },
    );
    let sig = buy_signal("0xaaa", 1.5, None, None, w.clock.now());
    w.engine.start().unwrap();
    let out = w.engine.process_signal(&sig, None).unwrap();
    assert!(out.success, "{out:?}");
    let signals = w.signals.0.borrow();
    let row = signals.rows.values().next().unwrap();
    assert_eq!(row["action"], "buy");
    assert_eq!(row["executed"], true);
    assert_eq!(row["metadata"]["execution_status"], "executed");
    assert_eq!(row["metadata"]["tradeResult"]["trade"]["tradeDirection"], "buy");
    drop(signals);
    let trades = w.trades.0.borrow();
    assert_eq!(trades.inserted.len(), 1);
    assert!(trades.inserted[0]["signal_id"].as_str().map(|s| !s.is_empty()).unwrap_or(false));
    assert_eq!(trades.inserted[0]["created_at"], richer_engine::traits::iso_from_ms(w.clock.now()));
}
