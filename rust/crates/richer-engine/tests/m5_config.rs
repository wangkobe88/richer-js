//! M5 config: `_applyWsConfig` defaults / shallow merge / platform routing /
//! experiment-config parsers / `_buyAmountFor` (zero DB/clock/network).

use richer_core::decimal::Decimal;
use richer_engine::config::*;
use serde_json::{json, Value};

fn repo_default_config() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../config/default.json");
    let text = std::fs::read_to_string(path).expect("read config/default.json");
    serde_json::from_str(&text).expect("parse default.json")
}

#[test]
fn apply_ws_config_code_defaults() {
    let cfg = apply_ws_config(&json!({}));
    assert_eq!(cfg.signal_debounce_ms, 1500.0);
    assert_eq!(cfg.signal_debounce_max_wait_ms, 5000.0);
    assert_eq!(cfg.prune_interval_ms, 300000.0);
    assert_eq!(cfg.prune_max_age_ms, 1800000.0);
    assert_eq!(cfg.token_pool_evict_min_age_ms, None);
    assert_eq!(cfg.portfolio_snapshot_interval_ms, 30000.0);
    assert_eq!(cfg.wss_down_threshold_ms, 900000.0);
    assert_eq!(cfg.wss_self_heal_ms, 300000.0);
    assert!(!cfg.signal_gate_per_tick_eval);
    assert!(cfg.sell_hard_exits_enabled);
    assert_eq!(cfg.reserve_native.value_of(), "0.01");
    assert_eq!(cfg.live_slippage_pct, 5.0);
    assert_eq!(cfg.live_max_gas_price_gwei, 10.0);
    assert_eq!(cfg.live_gas_bid_multiplier, 4.0);
    assert_eq!(cfg.live_gas_bid_min_gwei, 0.2);
    assert_eq!(cfg.live_max_tax_bps, 300.0);
    assert_eq!(cfg.live_holdings_sync_ms, 300000.0);
    assert_eq!(cfg.sell_failure_cooldown_ms, 60000.0);
    assert_eq!(cfg.live_min_out_ratio, 0.5);
    assert_eq!(cfg.live_max_position_tokens, 0.0);
    assert_eq!(cfg.sell_cb_failures, 5.0);
    assert_eq!(cfg.sell_cb_cooldown_ms, 1800000.0);
    assert_eq!(cfg.live_tx_wait_timeout_ms, 120000.0);
    assert!(cfg.live_tx_receipt_via_wss);
    assert_eq!(cfg.buy_cb_failures, 3.0);
    assert_eq!(cfg.dust_close_value_bnb, 0.0001);
    assert!(cfg.buy_signal_cooldown_ms.is_nan());
    assert_eq!(cfg.buy_signal_cooldown_ticks, 0.0);
}

#[test]
fn apply_ws_config_base_and_falsy_semantics() {
    let base = repo_default_config();
    let cfg = apply_ws_config(&base["fourmemeWs"]);
    // base/default.json actual values
    assert_eq!(cfg.signal_debounce_ms, 200.0);
    assert_eq!(cfg.signal_debounce_max_wait_ms, 1000.0);
    assert_eq!(cfg.live_slippage_pct, 20.0);
    assert_eq!(cfg.buy_signal_cooldown_ms, 3000.0);
    assert_eq!(cfg.buy_signal_max_per_token, 5.0);
    assert_eq!(cfg.buy_signal_cooldown_ticks, 0.0);
    assert!(!cfg.signal_gate_per_tick_eval);
    assert_eq!(cfg.external_market["enabled"], json!(true));
    assert_eq!(cfg.external_market["drawdownSellPct"], json!(25));

    // 0 / null semantics: `??` keeps 0, null falls back; `!== false` treats null as true.
    let cfg = apply_ws_config(&json!({
        "signalDebounceMs": 0,
        "signalDebounceMaxWaitMs": null,
        "signalGatePerTickEval": "true",
        "sellHardExitsEnabled": null,
        "tokenPoolEvictMinAgeMs": 0,
        "live": { "reserveNative": "0.25", "txReceiptViaWss": null, "slippageTolerance": 0 }
    }));
    assert_eq!(cfg.signal_debounce_ms, 0.0);
    assert_eq!(cfg.signal_debounce_max_wait_ms, 5000.0);
    assert!(!cfg.signal_gate_per_tick_eval);
    assert!(cfg.sell_hard_exits_enabled);
    assert_eq!(cfg.token_pool_evict_min_age_ms, Some(0.0));
    assert_eq!(cfg.reserve_native.value_of(), "0.25");
    assert!(cfg.live_tx_receipt_via_wss);
    assert_eq!(cfg.live_slippage_pct, 0.0);

    let cfg = apply_ws_config(&json!({ "sellHardExitsEnabled": false, "tokenPoolEvictMinAgeMs": null }));
    assert!(!cfg.sell_hard_exits_enabled);
    assert_eq!(cfg.token_pool_evict_min_age_ms, None);
    assert_eq!(default_reserve_native(), Decimal::from_str_default("0.01").unwrap());
}

#[test]
fn merged_ws_config_is_shallow_and_live_section_replaces_base_wholesale() {
    let base = repo_default_config();
    let exp = json!({
        "fourmemeWs": {
            "signalDebounceMs": 300,
            "live": { "slippageTolerance": 12 }
        }
    });
    let merged = merged_ws_config(&base, "fourmemeWs", Some(&exp));
    assert_eq!(merged["signalDebounceMs"], json!(300));
    assert_eq!(merged["signalDebounceMaxWaitMs"], json!(1000));
    // `live` top-level key replaced wholesale → reserveNative missing → ?? 0.01
    assert_eq!(merged["live"]["slippageTolerance"], json!(12));
    assert!(merged["live"].get("reserveNative").is_none());
    let cfg = apply_ws_config(&merged);
    assert_eq!(cfg.live_slippage_pct, 12.0);
    assert_eq!(cfg.reserve_native.value_of(), "0.01");
    // original base untouched
    assert_eq!(base["fourmemeWs"]["live"]["slippageTolerance"], json!(20));
}

#[test]
fn platforms_and_retired_keys() {
    assert_eq!(experiment_platforms(&json!({ "platform": "both" })), vec!["fourmeme", "flap"]);
    assert_eq!(experiment_platforms(&json!({ "platform": "flap" })), vec!["flap"]);
    assert_eq!(experiment_platforms(&json!({ "platform": "gang" })), vec!["gang"]);
    assert_eq!(experiment_platforms(&json!({ "platform": "unknown" })), vec!["fourmeme"]);
    assert_eq!(experiment_platforms(&json!({})), vec!["fourmeme"]);

    let exp = json!({ "fourmemeWs": { "sellDebounceMs": 1000, "sellDebounceMinTicks": 2 } });
    let retired = retired_sell_debounce_keys(&exp, "fourmemeWs");
    assert_eq!(retired, vec!["sellDebounceMs", "sellDebounceMinTicks"]);
    assert!(retired_sell_debounce_keys(&exp, "flapWs").is_empty());
}

#[test]
fn experiment_config_parsers() {
    let exp = json!({
        "tradeAmount": 0.25,
        "positionManagement": { "perCardBNB": 0.05 },
        "pointTypes": { "cardQuota": { "high_hold_retail": 0.5 } },
        "stopLoss": { "timeStopMinutes": 3, "priceStopPercent": -30, "scanIntervalSec": 15 }
    });
    assert_eq!(parse_trade_amount(&exp), 0.25);
    assert_eq!(parse_trade_amount(&json!({ "tradeAmount": 0 })), 0.1);
    assert_eq!(parse_trade_amount(&json!({})), 0.1);

    let cards = parse_card_config(&exp);
    assert_eq!(cards.per_card_bnb, Some(0.05));
    assert!(cards.cards_enabled);
    let bad = parse_card_config(&json!({ "positionManagement": { "perCardBNB": 0 } }));
    assert_eq!(bad.per_card_bnb, None);
    assert!(!bad.cards_enabled);

    let sl = parse_stop_loss_config(&exp);
    assert_eq!(sl.time_stop_sec, Some(180.0));
    assert_eq!(sl.price_stop_pct, Some(-30.0));
    assert_eq!(sl.scan_interval_ms, Some(15000.0));
    assert!(sl.enabled);
    let sl_bad = parse_stop_loss_config(&json!({ "stopLoss": { "timeStopMinutes": -1, "priceStopPercent": 5 } }));
    assert!(!sl_bad.enabled);
    assert_eq!(sl_bad.time_stop_sec, None);
    assert_eq!(sl_bad.price_stop_pct, None);

    assert_eq!(parse_initial_balance(Some(50.0), &json!({ "initial_capital": 20 })), 50.0);
    assert_eq!(parse_initial_balance(None, &json!({ "initial_capital": 20 })), 20.0);
    assert_eq!(parse_initial_balance(None, &json!({})), 10.0);
    assert_eq!(parse_initial_balance(Some(0.0), &json!({ "initial_capital": 0 })), 10.0);
}

#[test]
fn buy_amount_for_cards_quota_and_manual_amount() {
    let exp = json!({
        "tradeAmount": 0.1,
        "positionManagement": { "perCardBNB": 0.05 },
        "pointTypes": { "cardQuota": { "t1": 0.5 } }
    });
    let cfg = BuyAmountConfig::from_experiment_config(&exp);
    // manualAmountBnb highest priority (bypasses cards/quota/tradeAmount)
    assert_eq!(buy_amount_for(&cfg, &json!({ "manualAmountBnb": 0.3, "cards": 4 })), 0.3);
    // manualAmountBnb 0 is falsy → falls through
    let sig = json!({ "signal": {}, "cards": 4, "metadata": { "pointType": { "type": "t1" } } });
    assert_eq!(buy_amount_for(&cfg, &sig), 0.05 * 4.0 * 0.5);
    let sig_no_quota = json!({ "cards": 2, "metadata": { "pointType": { "type": "other" } } });
    assert_eq!(buy_amount_for(&cfg, &sig_no_quota), 0.05 * 2.0);
    let sig_default_cards = json!({ "metadata": { "pointType": { "type": "other" } } });
    assert_eq!(buy_amount_for(&cfg, &sig_default_cards), 0.05);

    // cards disabled → tradeAmount * ratio
    let exp_no_cards = json!({ "tradeAmount": 0.1, "pointTypes": { "cardQuota": { "t1": 0.5 } } });
    let cfg2 = BuyAmountConfig::from_experiment_config(&exp_no_cards);
    assert_eq!(
        buy_amount_for(&cfg2, &json!({ "cards": 4, "metadata": { "pointType": { "type": "t1" } } })),
        0.05
    );
    assert_eq!(buy_amount_for(&cfg2, &json!({ "cards": 4 })), 0.1);

    // virtual cash gate
    assert_eq!(calculate_buy_amount_number(&cfg2, &json!({}), 0.1), 0.1);
    assert_eq!(calculate_buy_amount_number(&cfg2, &json!({}), 0.05), 0.0);
    assert_eq!(calculate_buy_amount_number(&cfg2, &json!({}), 0.0999999), 0.0);
    assert!(matches!(
        calculate_buy_amount(&cfg2, &json!({}), 0.05),
        BuyAmountResult::Insufficient { .. }
    ));
}

#[test]
fn external_market_config_defaults_and_validation() {
    let base = repo_default_config();
    let merged = merged_ws_config(&base, "fourmemeWs", None);
    let cfg = parse_external_market_config(&merged).unwrap();
    assert!(cfg.enabled);
    assert_eq!(cfg.drawdown_sell_pct, 25.0);
    assert_eq!(cfg.retry_interval_ms, 15000.0);

    // OQ-M5-12: `0` / `'false'` / absent still enabled; only === false disables
    let cfg = parse_external_market_config(&json!({ "externalMarket": { "enabled": 0, "drawdownSellPct": null } })).unwrap();
    assert!(cfg.enabled);
    assert_eq!(cfg.drawdown_sell_pct, 25.0);
    let cfg = parse_external_market_config(&json!({ "externalMarket": { "enabled": false, "retryIntervalMs": 500 } })).unwrap();
    assert!(!cfg.enabled);
    assert_eq!(cfg.retry_interval_ms, 15000.0);

    // invalid drawdownSellPct throws exact message
    for (v, expected) in [
        (json!(0), "externalMarket.drawdownSellPct 非法: 0"),
        (json!(100), "externalMarket.drawdownSellPct 非法: 100"),
        (json!(-5), "externalMarket.drawdownSellPct 非法: -5"),
        (json!("abc"), "externalMarket.drawdownSellPct 非法: abc"),
    ] {
        let err = parse_external_market_config(&json!({ "externalMarket": { "drawdownSellPct": v } })).unwrap_err();
        assert_eq!(err, expected);
    }
}

#[test]
fn token_create_time_sec_matches_js_floor() {
    assert_eq!(token_create_time_sec(&json!({ "createdAt": 1700000000 })), Some(1700000000));
    assert_eq!(token_create_time_sec(&json!({ "createdAt": 0 })), None);
    assert_eq!(token_create_time_sec(&json!({ "createdAt": null })), None);
    assert_eq!(token_create_time_sec(&json!({})), None);
    assert_eq!(token_create_time_sec(&json!({ "createdAt": 1700000000.9 })), Some(1700000000));
}

#[test]
fn nonblocking_strict_number_config_edges() {
    let cfg = BuyAmountConfig {
        cards_enabled: true,
        per_card_bnb: Some(0.05),
        trade_amount: 1.0,
        point_type_card_quota: serde_json::Map::new(),
    };
    // manualAmountBnb number-only (Number.isFinite)
    assert_eq!(buy_amount_for(&cfg, &json!({"manualAmountBnb": "0.3", "cards": 4})), 0.2);
    assert_eq!(buy_amount_for(&cfg, &json!({"manualAmountBnb": true, "cards": 4})), 0.2);
    assert_eq!(buy_amount_for(&cfg, &json!({"manualAmountBnb": 0.3, "cards": 4})), 0.3);
    // retryIntervalMs number-only
    let ext = parse_external_market_config(&json!({"externalMarket": {"retryIntervalMs": "5000"}})).unwrap();
    assert_eq!(ext.retry_interval_ms, 15000.0);
    let ext = parse_external_market_config(&json!({"externalMarket": {"retryIntervalMs": 5000}})).unwrap();
    assert_eq!(ext.retry_interval_ms, 5000.0);
    // drawdownSellPct Number([25]) = 25 (JS Number coercion)
    let ext = parse_external_market_config(&json!({"externalMarket": {"drawdownSellPct": [25]}})).unwrap();
    assert_eq!(ext.drawdown_sell_pct, 25.0);
}
