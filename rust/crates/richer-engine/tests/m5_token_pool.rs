//! M5 TokenPool contract (§9.1): key casing, buyTime, price tracking,
//! strategy executions/cooldowns, completed pairs, cleanup/stagnation, N5 key.

use std::collections::HashMap;

use richer_engine::token_pool::*;
use richer_engine::traits::FixedEngineClock;
use serde_json::json;

fn clock(ms: f64) -> FixedEngineClock {
    FixedEngineClock::new(ms)
}

fn token_data(token: &str) -> serde_json::Value {
    json!({
        "token": token,
        "symbol": "TKN",
        "name": "Token",
        "platform": "fourmeme",
        "data_source": "wss",
        "created_at": 1000,
        "current_price_usd": "0.5abc",
        "tx_volume_u_24h": "12.5",
        "holders": "8x",
        "tvl": "3",
        "fdv": "100",
        "market_cap": "50",
        "creator_address": "0xc"
    })
}

#[test]
fn add_token_parses_fields_and_key_parity() {
    let mut pool = TokenPool::default();
    let c = clock(10_000_000.0);
    assert!(pool.add_token(&token_data("0xAbC"), &c));
    assert!(!pool.add_token(&token_data("0xAbC"), &c)); // duplicate key
    // case-sensitive key: different case is a different entry
    assert!(pool.add_token(&token_data("0xabc"), &c));
    let t = pool.get_token("0xAbC", Some("bsc")).unwrap();
    assert_eq!(t.current_price, Some(0.5)); // parseFloat prefix
    assert_eq!(t.first_price, Some(0.5));
    assert_eq!(t.highest_price, Some(0.5));
    assert_eq!(t.highest_price_timestamp, 10_000_000.0);
    assert_eq!(t.tx_volume_u_24h, 12.5);
    assert_eq!(t.holders, 8.0); // parseInt prefix
    assert_eq!(t.tvl, 3.0);
    assert_eq!(t.market_cap, 50.0);
    assert_eq!(t.platform, "fourmeme");
    assert_eq!(t.data_source.as_deref(), Some("wss"));
    assert_eq!(t.status, "monitoring");
    assert_eq!(t.creator_address.as_deref(), Some("0xc"));
    assert_eq!(t.created_at, 1000.0);
    assert_eq!(t.added_at, 10_000_000.0);
    assert_eq!(t.chain, "bsc");
    assert!(pool.get_token("0xAbC", None).is_some());
    assert!(pool.get_token("0xAbC", Some("eth")).is_none());

    // invalid / zero current_price_usd → None; created_at fallback now/1000; platform default
    let mut pool = TokenPool::default();
    let c = clock(20_000_000.0);
    assert!(pool.add_token(&json!({"token": "0x1", "current_price_usd": "abc", "created_at": 0}), &c));
    let t = pool.get_token("0x1", None).unwrap();
    assert_eq!(t.current_price, None);
    assert_eq!(t.first_price, None);
    assert_eq!(t.created_at, 20_000.0);
    assert_eq!(t.platform, "fourmeme");
    assert_eq!(t.chain, "bsc");
    let key = TokenPool::token_key("0x1", Some(""));
    assert_eq!(key, "0x1-bsc");
    let key = TokenPool::token_key("0x1", Some("flap"));
    assert_eq!(key, "0x1-flap");
}

#[test]
fn mark_as_bought_respects_buy_time_and_update_price() {
    let mut pool = TokenPool::default();
    let mut c = FixedEngineClock::new(1_000_000.0);
    pool.add_token(&token_data("0xA"), &c);
    // buyTime injected (virtual clock style)
    pool.mark_as_bought("0xA", None, &BuyDecision { buy_price: Some(0.4), buy_time: Some(500.0) }, &c);
    {
        let t = pool.get_token("0xA", None).unwrap();
        assert_eq!(t.status, "bought");
        assert_eq!(t.buy_price, Some(0.4));
        assert_eq!(t.buy_time, Some(500.0)); // respected, not wall clock
        assert_eq!(t.current_price, Some(0.4));
        assert_eq!(t.highest_price_since_last_buy, Some(0.4));
        assert_eq!(t.highest_price_since_last_buy_timestamp, Some(1_000_000.0));
        assert_eq!(t.highest_holder_count_since_last_buy, Some(8.0));
    }
    // no buyTime → clock now
    pool.add_token(&token_data("0xB"), &c);
    c = FixedEngineClock::new(2_000_000.0);
    pool.mark_as_bought("0xB", None, &BuyDecision { buy_price: Some(0.3), buy_time: None }, &c);
    assert_eq!(pool.get_token("0xB", None).unwrap().buy_time, Some(2_000_000.0));

    // updatePrice: firstPrice only set if null; highest; history; holders post-buy
    let mut pool = TokenPool::default();
    let c = clock(10_000.0);
    pool.add_token(&json!({"token": "0xC", "current_price_usd": null}), &c);
    pool.update_price("0xC", None, 1.0, 100.0, &PriceExtra::default());
    {
        let t = pool.get_token("0xC", None).unwrap();
        assert_eq!(t.first_price, Some(1.0));
        assert_eq!(t.highest_price, Some(1.0));
        assert_eq!(t.highest_price_timestamp, 100.0);
        assert_eq!(t.price_history.len(), 1);
    }
    pool.update_price("0xC", None, 2.0, 200.0, &PriceExtra { holders: Some(10.0), market_cap: Some(99.0), ..Default::default() });
    {
        let t = pool.get_token("0xC", None).unwrap();
        assert_eq!(t.first_price, Some(1.0)); // unchanged
        assert_eq!(t.highest_price, Some(2.0));
        assert_eq!(t.highest_price_timestamp, 200.0);
        assert_eq!(t.market_cap, 99.0);
        assert_eq!(t.holders, 10.0);
        // not bought yet → highestHolderCountSinceLastBuy untouched
        assert_eq!(t.highest_holder_count_since_last_buy, None);
    }
    pool.mark_as_bought("0xC", None, &BuyDecision { buy_price: Some(2.0), buy_time: Some(300.0) }, &clock(300.0));
    pool.update_price("0xC", None, 1.5, 400.0, &PriceExtra { holders: Some(5.0), ..Default::default() });
    {
        let t = pool.get_token("0xC", None).unwrap();
        assert_eq!(t.highest_price, Some(2.0));
        assert_eq!(t.highest_price_timestamp, 200.0);
        // holders 5 < existing 10 → no update
        assert_eq!(t.highest_holder_count_since_last_buy, Some(10.0));
        assert_eq!(t.highest_holder_count_since_last_buy_timestamp, Some(300.0));
    }
    pool.update_price("0xC", None, 1.6, 500.0, &PriceExtra { holders: Some(12.0), ..Default::default() });
    let t = pool.get_token("0xC", None).unwrap();
    assert_eq!(t.highest_holder_count_since_last_buy, Some(12.0));
    assert_eq!(t.highest_holder_count_since_last_buy_timestamp, Some(500.0));

    // history capped at 100
    for i in 0..120 {
        pool.update_price("0xC", None, 1.0 + i as f64 * 0.001, 1000.0 + i as f64, &PriceExtra::default());
    }
    assert_eq!(pool.get_token("0xC", None).unwrap().price_history.len(), 100);
    assert_eq!(pool.get_price_history("0xC", None)[0].timestamp, 1020.0);
}

#[test]
fn status_transitions_and_remove() {
    let mut pool = TokenPool::default();
    let c = clock(5000.0);
    pool.add_token(&token_data("0xA"), &c);
    pool.mark_as_sold("0xA", None, &clock(7000.0));
    let t = pool.get_token("0xA", None).unwrap();
    assert_eq!(t.status, "sold");
    assert_eq!(t.sold_at, Some(7000.0));
    pool.mark_as_exited("0xA", None);
    assert_eq!(pool.get_token("0xA", None).unwrap().status, "exited");
    pool.mark_token_status("0xA", None, "selling");
    assert_eq!(pool.get_token("0xA", None).unwrap().status, "selling");
    pool.update_current_price("0xA", None, 9.9);
    assert_eq!(pool.get_token("0xA", None).unwrap().current_price, Some(9.9));
    assert!(pool.remove_token("0xA", None).is_some());
    assert!(pool.get_token("0xA", None).is_none());
}

#[test]
fn strategy_executions_and_cooldown_touch() {
    let mut pool = TokenPool::default();
    let c = clock(1000.0);
    pool.add_token(&token_data("0xA"), &c);
    pool.init_strategy_executions("0xA", None, &["buy_0_1".into(), "sell_0_0".into()]);
    assert_eq!(pool.get_strategy_execution("0xA", None, "buy_0_1").unwrap().count, 0);
    assert!(pool.can_execute_strategy("0xA", None, "buy_0_1", Some(1.0)));
    assert!(pool.record_strategy_execution("0xA", None, "buy_0_1", None, &clock(2000.0)));
    let ex = pool.get_strategy_execution("0xA", None, "buy_0_1").unwrap();
    assert_eq!(ex.count, 1);
    assert_eq!(ex.last_executed, Some(2000.0));
    assert!(!pool.can_execute_strategy("0xA", None, "buy_0_1", Some(1.0)));
    assert!(pool.can_execute_strategy("0xA", None, "buy_0_1", Some(2.0)));
    assert!(pool.can_execute_strategy("0xA", None, "buy_0_1", None)); // no limit
    assert!(pool.can_execute_strategy("0xA", None, "never", Some(1.0)));

    // touchStrategyCooldown: updates lastExecuted only, count unchanged
    assert!(pool.touch_strategy_cooldown("0xA", None, "sell_0_0", Some(3333.0), &clock(0.0)));
    let ex = pool.get_strategy_execution("0xA", None, "sell_0_0").unwrap();
    assert_eq!(ex.count, 0);
    assert_eq!(ex.last_executed, Some(3333.0));
    // creates unseen entry
    assert!(pool.record_strategy_execution("0xA", None, "new_leg", Some(4000.0), &clock(0.0)));
    assert_eq!(pool.get_strategy_execution("0xA", None, "new_leg").unwrap().count, 1);
    assert_eq!(pool.get_all_strategy_executions("0xA", None).len(), 3);
    // unknown token returns false
    assert!(!pool.record_strategy_execution("0xZ", None, "x", None, &c));
    assert!(pool.get_strategy_execution("0xZ", None, "x").is_none());
}

#[test]
fn completed_pairs_rounds_and_remove_last_window() {
    let mut pool = TokenPool::default();
    pool.add_token(&token_data("0xA"), &clock(0.0));
    assert_eq!(pool.get_current_round("0xA", None), 0);
    assert_eq!(pool.get_last_pair_return_rate("0xA", None), None);
    pool.add_completed_pair("0xA", None, CompletedPair { buy_time: Some(100.0), sell_time: Some(200.0), return_rate: Some(12.5), pnl: Some(0.1) });
    assert_eq!(pool.get_current_round("0xA", None), 1);
    assert_eq!(pool.get_last_pair_return_rate("0xA", None), Some(12.5));

    // removeLast: only exact single pair and sellTime <= now && diff <= 300000
    assert!(!pool.remove_last_completed_pair("0xA", None, 199.0)); // sellTime > now
    assert!(!pool.remove_last_completed_pair("0xA", None, 300_201.0)); // diff > 300000
    assert!(!pool.remove_last_completed_pair("0xA", None, f64::NAN));
    assert_eq!(pool.get_current_round("0xA", None), 1);
    assert!(pool.remove_last_completed_pair("0xA", None, 300_200.0)); // boundary inclusive
    assert_eq!(pool.get_current_round("0xA", None), 0);

    // multiple pairs → never removes
    pool.add_completed_pair("0xA", None, CompletedPair { buy_time: Some(1.0), sell_time: Some(10.0), return_rate: Some(1.0), pnl: Some(0.0) });
    pool.add_completed_pair("0xA", None, CompletedPair { buy_time: Some(20.0), sell_time: Some(30.0), return_rate: Some(2.0), pnl: Some(0.0) });
    assert!(!pool.remove_last_completed_pair("0xA", None, 30.0));
    assert_eq!(pool.get_completed_pairs("0xA", None).len(), 2);
}

#[test]
fn cleanup_inactive_tokens_rules() {
    let mut pool = TokenPool::default();
    let c0 = clock(0.0);
    pool.add_token(&json!({"token": "0xold"}), &c0);
    pool.add_token(&json!({"token": "0xnew"}), &clock(5.0 * 60_000.0));
    pool.add_token(&json!({"token": "0xbought"}), &c0);
    pool.mark_as_bought("0xbought", None, &BuyDecision { buy_price: Some(1.0), buy_time: Some(0.0) }, &c0);
    let c_now = clock(6.0 * 60_000.0);
    let mut factors = HashMap::new();
    factors.insert("0xold".to_string(), 4.9);
    factors.insert("0xnew".to_string(), 1.0); // present but too new
    factors.insert("0xbought".to_string(), 0.0);
    let removed = pool.cleanup_inactive_tokens(&factors, &c_now);
    assert_eq!(removed.len(), 1);
    assert_eq!(removed[0].address, "0xold");
    assert_eq!(removed[0].reason, "low_return_no_trade");
    assert_eq!(removed[0].pool_time_minutes, 6);
    assert_eq!(removed[0].early_return, 4.9);
    assert_eq!(pool.get_token("0xold", None).unwrap().status, "inactive");
    assert_eq!(pool.get_token("0xnew", None).unwrap().status, "monitoring");
    assert_eq!(pool.get_token("0xbought", None).unwrap().status, "bought");

    // earlyReturn >= 5 stays monitoring
    let mut pool = TokenPool::default();
    pool.add_token(&json!({"token": "0xt"}), &clock(0.0));
    let mut factors = HashMap::new();
    factors.insert("0xt".to_string(), 5.0);
    assert!(pool.cleanup_inactive_tokens(&factors, &clock(6.0 * 60_000.0)).is_empty());
    // missing from map stays
    assert!(pool.cleanup_inactive_tokens(&HashMap::new(), &clock(6.0 * 60_000.0)).is_empty());
}

#[test]
fn get_tokens_to_remove_statuses_and_cleanup() {
    let mut pool = TokenPool::default();
    let c0 = clock(0.0);
    pool.add_token(&json!({"token": "0xmon", "symbol": "MON", "created_at": 0}), &c0); // created 0 → age=now
    pool.add_token(&json!({"token": "0xbuy", "symbol": "BUY"}), &c0);
    pool.mark_as_bought("0xbuy", None, &BuyDecision { buy_price: Some(1.0), buy_time: Some(0.0) }, &c0);
    pool.add_token(&json!({"token": "0xexit", "symbol": "EXIT"}), &c0);
    pool.mark_as_exited("0xexit", None);
    pool.add_token(&json!({"token": "0xsold", "symbol": "SOLD"}), &c0);
    pool.mark_as_sold("0xsold", None, &clock(100_000.0));
    pool.add_token(&json!({"token": "0xinact", "symbol": "INACT"}), &c0);
    pool.mark_token_status("0xinact", None, "inactive");
    pool.add_token(&json!({"token": "0xsell", "symbol": "SELL"}), &c0);
    pool.mark_token_status("0xsell", None, "selling");

    // at 1000ms: monitoring content created at 0 → age 1000ms; sold elapsed 0
    let to_remove = pool.get_tokens_to_remove(&clock(1000.0));
    let symbols: Vec<String> = to_remove.iter().map(|t| t.symbol.clone().unwrap_or_default()).collect();
    assert_eq!(symbols, vec!["EXIT", "INACT"]); // exited + inactive only
    assert_eq!(to_remove[0].reason, "已退出交易");
    assert_eq!(to_remove[1].reason, "低收益无交易");

    // at 20min+1: sold removed (standard observation window); monitoring created_at 0 age > maxAge also
    let removed = pool.cleanup(&clock(1_300_001.0));
    assert!(removed.contains(&"0xsold-bsc".to_string()));
    assert!(removed.contains(&"0xmon-bsc".to_string()));
    assert!(removed.contains(&"0xexit-bsc".to_string()));
    assert!(removed.contains(&"0xinact-bsc".to_string()));
    // bought / selling are never removed
    assert!(pool.get_token("0xbuy", None).is_some());
    assert!(pool.get_token("0xsell", None).is_some());
}

#[test]
fn sold_stagnation_early_removal_and_n5_config_key() {
    // stagnationCheck key honored; legacy `stagnation` key ignored (N5)
    let cfg_legacy = TokenPoolConfig::from_value(Some(&json!({"stagnation": {"minDurationMinutes": 1}})));
    assert_eq!(cfg_legacy.stagnation_check_enabled, true);
    assert_eq!(cfg_legacy.stagnation_min_duration_minutes, 5.0);

    let cfg = TokenPoolConfig::from_value(Some(&json!({
        "observationWindowMinutes": 10,
        "stagnationCheck": {"enabled": true, "minDurationMinutes": 1, "minDataPoints": 3, "priceChangeThreshold": 1.0}
    })));
    assert_eq!(cfg.observation_window_minutes, 10.0);
    assert_eq!(cfg.stagnation_min_duration_minutes, 1.0);
    assert_eq!(cfg.stagnation_min_data_points, 3.0);

    let mut pool = TokenPool::new(cfg);
    let c0 = clock(10_000.0);
    pool.add_token(&json!({"token": "0xS", "created_at": 0}), &c0);
    pool.mark_as_sold("0xS", None, &clock(10_000.0));
    // sold at 10000; post-sale prices at 10000..12000 within 1%
    for (i, p) in [10.0, 10.05, 10.08].iter().enumerate() {
        pool.update_price("0xS", None, *p, 10_000.0 + i as f64 * 1000.0, &PriceExtra::default());
    }
    // at 10min (stagnation minDuration 1min): stagnant → early removal
    let to_remove = pool.get_tokens_to_remove(&clock(70_000.0));
    assert_eq!(to_remove.len(), 1);
    assert!(to_remove[0].reason.starts_with("价格停滞提前结束(观察1.0分钟)"));
    // at 20min (before stagnation minDuration? no, elapsed 69min >1min, still stagnant) → still early.
    // Not enough points → no stagnation removal
    let cfg2 = TokenPoolConfig::from_value(Some(&json!({
        "observationWindowMinutes": 10,
        "stagnationCheck": {"minDurationMinutes": 1, "minDataPoints": 5}
    })));
    let mut pool = TokenPool::new(cfg2);
    pool.add_token(&json!({"token": "0xS", "created_at": 0}), &clock(0.0));
    pool.mark_as_sold("0xS", None, &clock(1000.0));
    pool.update_price("0xS", None, 10.0, 1000.0, &PriceExtra::default());
    pool.update_price("0xS", None, 10.0, 2000.0, &PriceExtra::default());
    // elapsed 60s, no window yet → nothing removed
    assert!(pool.get_tokens_to_remove(&clock(61_000.0)).is_empty());
    // standard observation window (10 min) → removed
    let r = pool.get_tokens_to_remove(&clock(1000.0 + 10.0 * 60_000.0));
    assert_eq!(r.len(), 1);
    assert!(r[0].reason.contains("交易后观察结束"));
}

#[test]
fn stats_and_monitoring_tokens() {
    let mut pool = TokenPool::default();
    let c = clock(0.0);
    for name in ["a", "b", "c", "d", "e", "f"] {
        pool.add_token(&json!({"token": name}), &c);
    }
    pool.mark_as_bought("a", None, &BuyDecision { buy_price: Some(1.0), buy_time: Some(0.0) }, &c);
    pool.mark_as_sold("b", None, &c);
    pool.mark_as_exited("c", None);
    pool.mark_token_status("d", None, "selling");
    pool.mark_token_status("e", None, "inactive");
    let stats = pool.get_stats();
    assert_eq!(stats.total, 6);
    assert_eq!(stats.monitoring, 1);
    assert_eq!(stats.bought, 1);
    assert_eq!(stats.sold, 1);
    assert_eq!(stats.selling, 1);
    assert_eq!(stats.exited, 1);
    let monitoring = pool.get_monitoring_tokens();
    // monitoring/bought/sold only, insertion order
    assert_eq!(monitoring.len(), 3);
    assert_eq!(monitoring[0].token, "a");
    assert_eq!(monitoring[1].token, "b");
    assert_eq!(monitoring[2].token, "f");
    assert_eq!(pool.get_all_tokens().len(), 6);
    assert_eq!(pool.get_tokens_by_status("inactive").len(), 1);
}

#[test]
fn b4_fixed1_uses_js_tofixed_rounding() {
    let cfg = TokenPoolConfig::from_value(Some(&json!({"observationWindowMinutes": 2})));
    let mut pool = TokenPool::new(cfg);
    pool.add_token(&json!({"token": "0xT", "created_at": 0}), &clock(0.0));
    // age = 2.25 min > 2 min window; (2.25).toFixed(1) = "2.3" (Rust {:.1} gave "2.2")
    let removed = pool.get_tokens_to_remove(&clock(135_000.0));
    assert_eq!(removed.len(), 1);
    assert_eq!(removed[0].reason, "监控超时(2.3分钟)");
    // sold stagnation string boundary: 2.25 min elapsed
    let cfg = TokenPoolConfig::from_value(Some(&json!({
        "observationWindowMinutes": 1,
        "stagnationCheck": {"minDurationMinutes": 2}
    })));
    let mut pool = TokenPool::new(cfg);
    pool.add_token(&json!({"token": "0xS", "created_at": 0}), &clock(0.0));
    pool.mark_as_sold("0xS", None, &clock(1000.0));
    let r = pool.get_tokens_to_remove(&clock(136_000.0));
    assert_eq!(r.len(), 1);
    assert_eq!(r[0].reason, "交易后观察结束(2.3分钟)");
}

#[test]
fn nonblocking_pool_json_keys_and_raw_chain() {
    let mut pool = TokenPool::default();
    let c = clock(10_000.0);
    assert!(pool.add_token(&json!({"token": "0x1"}), &c));
    let t = pool.get_token("0x1", None).unwrap();
    let j = t.to_json();
    assert!(j.get("chain").is_none()); // undefined omitted
    assert_eq!(j["klineData"], json!([]));
    assert_eq!(j["buyDecision"], serde_json::Value::Null);
    pool.mark_as_bought("0x1", None, &BuyDecision { buy_price: Some(0.4), buy_time: Some(500.0) }, &c);
    let j = pool.get_token("0x1", None).unwrap().to_json();
    assert_eq!(j["buyDecision"], json!({"buyPrice": 0.4, "buyTime": 500.0}));
    // non-string truthy chain → `${token}-${chain}` key
    let mut pool = TokenPool::default();
    assert!(pool.add_token(&json!({"token": "0x2", "chain": 56}), &c));
    assert!(pool.get_token("0x2", Some("56")).is_some());
    let j = pool.get_token("0x2", Some("56")).unwrap().to_json();
    assert_eq!(j["chain"], json!(56));
}
