//! M5 virtual restart recovery (`_loadHoldings` / `_restoreHeldTokenPoolState`;
//! abstract-engine-mechanisms.md §8.1, §8.3).

mod m5_orchestration_support;

use m5_orchestration_support::*;
use serde_json::{json, Value};

fn trade_row(
    id: &str,
    token: &str,
    direction: &str,
    qty: &str,
    price: &str,
    created_at: &str,
    metadata: Value,
) -> Value {
    json!({
        "id": id,
        "tokenAddress": token,
        "tradeDirection": direction,
        "outputAmount": if direction == "buy" { qty } else { "0" },
        "inputAmount": if direction == "sell" { qty } else { "0" },
        "unitPrice": price,
        "success": true,
        "createdAt": created_at,
        "metadata": metadata
    })
}

fn meta_row(token: &str, platform: Option<&str>) -> Value {
    let mut m = serde_json::Map::new();
    m.insert("token_address".into(), json!(token));
    m.insert("token_symbol".into(), json!("AAA"));
    m.insert("created_at".into(), json!("2026-01-01T00:00:00.000Z"));
    m.insert(
        "raw_api_data".into(),
        json!({
            "name": "Alpha",
            "totalSupply": 1e9,
            "creator": "0xrawcreator",
            "txHash": "0xcreatetx"
        }),
    );
    m.insert("creator_address".into(), json!("0xmeta_creator"));
    if let Some(p) = platform {
        m.insert("platform".into(), json!(p));
    }
    Value::Object(m)
}

fn world_with_trades(rows: Vec<Value>) -> World {
    let w = World::virtual_default();
    w.trades.0.borrow_mut().rows = rows;
    w
}

#[test]
fn load_holdings_replays_sorted_trades_with_fee_and_cards_and_restores_tokens() {
    let mut w = world_with_trades(vec![
        trade_row(
            "t2", "0xaaa", "sell", "4", "2", "2026-01-01T00:00:02.000Z",
            json!({"cardTrade": {"after": 2}}),
        ),
        trade_row(
            "t1", "0xaaa", "buy", "10", "1", "2026-01-01T00:00:01.000Z",
            json!({"pointType": {"type": "market_maker_regular_pit"}, "cardTrade": {"after": 3}}),
        ),
        // failed trade: skipped including card replay
        json!({
            "id": "t3", "tokenAddress": "0xaaa", "tradeDirection": "buy",
            "outputAmount": "10", "unitPrice": "1", "success": false,
            "createdAt": "2026-01-01T00:00:03.000Z",
            "metadata": {"cardTrade": {"after": 9}}
        }),
        // invalid price: cards replayed but PM skipped
        trade_row(
            "t4", "0xbbb", "buy", "5", "0", "2026-01-01T00:00:04.000Z",
            json!({"cardTrade": {"after": 1}}),
        ),
    ]);
    w.tokens.0.borrow_mut().meta = vec![meta_row("0xaaa", Some("fourmeme"))];
    w.init_simple().unwrap();

    // PM: 10 @1 buy (fee 0.001) → -10.01; sell 4 @2 (fee 0.001) → +7.992; remaining 6
    let pf = w.engine.portfolio_manager.get_portfolio(&w.engine.portfolio_id).unwrap();
    let pos = pf.positions.get("0xaaa").unwrap();
    assert_eq!(pos.amount.to_number(), 6.0);
    assert!((pf.cash_balance.to_number() - 97.982).abs() < 1e-9, "cash={}", pf.cash_balance.to_number());
    assert!(pf.positions.get("0xbbb").is_none());
    // card ledger replay (last successful after=2; failed t3 ignored; t4 after=1 on bbb)
    assert_eq!(w.engine.token_cards.get("0xaaa"), Some(&2));
    assert_eq!(w.engine.token_cards.get("0xbbb"), Some(&1));
    // FA register + token pool restore + anchor
    {
        let fa = w.fa.borrow();
        let (tok, info) = fa.registered.iter().find(|(t, _)| t == "0xaaa").unwrap();
        assert_eq!(tok, "0xaaa");
        assert_eq!(info.total_supply, Some(1e9));
        assert_eq!(info.symbol.as_deref(), Some("AAA"));
        assert_eq!(info.creator_address.as_deref(), Some("0xmeta_creator"));
        assert_eq!(info.create_tx_hash.as_deref(), Some("0xcreatetx"));
        assert_eq!(info.platform.as_deref(), Some("fourmeme"));
        assert_eq!(info.created_at_ms, Some(1_767_225_600_000.0));
        assert_eq!(info.name.as_deref(), Some("Alpha"));
    }
    let token = w.engine.get_token("0xaaa").unwrap();
    assert_eq!(token.status, "bought");
    assert_eq!(token.buy_price, Some(1.0));
    assert_eq!(token.buy_time, Some(1_767_225_601_000.0));
    let anchor = w.engine.restore_anchors.get("0xaaa").unwrap();
    assert_eq!(anchor.buy_price_usd, 1.0);
    assert_eq!(anchor.buy_time, 1_767_225_601_000.0);
    assert_eq!(anchor.point_type.as_deref(), Some("market_maker_regular_pit"));
    assert!(w.logger.contains("📦 持仓加载完成: 1 个代币, 余额 97.9820（FA 锚点待重启后首个 tick 落位: 1 个）"));
}

#[test]
fn first_tick_places_restart_anchor_and_removes_anchor_entry() {
    let mut w = world_with_trades(vec![trade_row(
        "t1", "0xaaa", "buy", "10", "1", "2026-01-01T00:00:01.000Z",
        json!({"pointType": {"type": "market_maker_regular_pit"}}),
    )]);
    w.tokens.0.borrow_mut().meta = vec![meta_row("0xaaa", Some("fourmeme"))];
    w.init_simple().unwrap();
    w.engine.start().unwrap();
    w.fa.snapshot(
        "0xaaa",
        richer_engine::r#abstract::lifecycle::FaTokenSnapshot {
            last_tick_at: Some(w.clock.now()),
            last_substantial_tick_at: Some(w.clock.now()),
            graduated: false,
            last_funds_bnb: 0.0,
            current_price_bnb: 0.002,
            platform: Some("fourmeme".into()),
            symbol: Some("AAA".into()),
            total_supply: 1e9,
            creator_address: None,
            quote_token: None,
            tick_count: 1,
        },
    );
    let factors = jsv(json!({"profitPercent": 0.0, "currentPrice": 2.1, "tokenAgeSec": 10.0}));
    w.engine.on_factors_updated("0xaaa", &factors, None);
    assert!(!w.engine.restore_anchors.contains_key("0xaaa"));
    let fa = w.fa.borrow();
    let bs = fa.buy_states.get("0xaaa").unwrap();
    assert_eq!(bs.buy_price_bnb, Some(0.002));
    assert_eq!(bs.buy_price_usd, Some(1.0));
    assert_eq!(bs.buy_time, Some(1_767_225_601_000.0));
    assert_eq!(
        fa.bought_point_type.get("0xaaa").cloned().flatten().as_deref(),
        Some("market_maker_regular_pit")
    );
    assert!(w.logger.contains("重启持仓锚点落位"));
}

#[test]
fn precision_clamp_on_sell_overage_within_relative_tolerance() {
    let mut w = world_with_trades(vec![
        trade_row(
            "t1", "0xaaa", "buy", "1", "1", "2026-01-01T00:00:01.000Z", json!({}),
        ),
        trade_row(
            "t2", "0xaaa", "sell", "1.000000000000001", "2", "2026-01-01T00:00:02.000Z",
            json!({}),
        ),
    ]);
    w.init_simple().unwrap();
    // position fully closed after clamp, no skip error logged
    assert!(w.engine.get_holding("0xaaa").is_none());
    assert!(!w
        .logger
        .messages()
        .iter()
        .any(|m| m.contains("持仓重放单票失败")));
    let pf = w.engine.portfolio_manager.get_portfolio(&w.engine.portfolio_id).unwrap();
    assert!((pf.cash_balance.to_number() - (100.0 - 1.001 + 2.0 - 0.002)).abs() < 1e-9);
}

#[test]
fn single_token_failure_is_isolated_and_rest_restores() {
    let mut w = world_with_trades(vec![
        trade_row("t1", "0xaaa", "buy", "2", "1", "2026-01-01T00:00:01.000Z", json!({})),
        // oversell by 1 token (relative 50%) → not clamped, logged & skipped
        trade_row("t2", "0xaaa", "sell", "3", "2", "2026-01-01T00:00:02.000Z", json!({})),
        trade_row("t3", "0xbbb", "buy", "1", "1", "2026-01-01T00:00:03.000Z", json!({})),
    ]);
    w.tokens.0.borrow_mut().meta = vec![meta_row("0xaaa", Some("fourmeme")), meta_row("0xbbb", Some("fourmeme"))];
    w.init_simple().unwrap();
    assert!(w.logger.contains("⚠️ 持仓重放单票失败已跳过（其余票继续恢复）: 0xaaa sell Insufficient token balance"));
    // 0xaaa position remains 2 (sell skipped); 0xbbb 1 → both restored
    assert_eq!(w.engine.get_holding("0xaaa").unwrap().amount.to_number(), 2.0);
    assert_eq!(w.engine.get_holding("0xbbb").unwrap().amount.to_number(), 1.0);
    assert!(w.engine.restore_anchors.contains_key("0xaaa"));
    assert!(w.engine.restore_anchors.contains_key("0xbbb"));
}

#[test]
fn restore_meta_failure_logs_and_still_restores_with_defaults() {
    let mut w = world_with_trades(vec![trade_row(
        "t1", "0xaaa", "buy", "2", "1", "2026-01-01T00:00:01.000Z", json!({}),
    )]);
    w.engine.ports.token_repo = None;
    w.init_simple().unwrap();
    assert!(w.logger.contains("获取恢复代币元数据失败: TokenRepo 未注入"));
    assert!(w.engine.get_token("0xaaa").is_some());
    assert_eq!(w.engine.get_token("0xaaa").unwrap().status, "bought");
    assert!(w.engine.restore_anchors.contains_key("0xaaa"));
}

#[test]
fn restore_platform_single_platform_fallback_and_db_truth() {
    // single platform flap, meta missing platform → fallback flap
    let mut w = world_with_trades(vec![trade_row(
        "t1", "0xaaa", "buy", "2", "1", "2026-01-01T00:00:01.000Z", json!({}),
    )]);
    w.tokens.0.borrow_mut().meta = vec![meta_row("0xaaa", None)];
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({"tradeAmount": 0.1, "platform": "flap"})).unwrap();
    assert_eq!(w.engine.platforms, vec!["flap".to_string()]);
    assert_eq!(w.engine.get_token("0xaaa").unwrap().platform, "flap");
    // DB platform truth wins over single-platform fallback
    let mut w2 = world_with_trades(vec![trade_row(
        "t1", "0xbbb", "buy", "2", "1", "2026-01-01T00:00:01.000Z", json!({}),
    )]);
    w2.tokens.0.borrow_mut().meta = vec![meta_row("0xbbb", Some("fourmeme"))];
    let pack2 = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w2.init(pack2, json!({"tradeAmount": 0.1, "platform": "flap"})).unwrap();
    assert_eq!(w2.engine.get_token("0xbbb").unwrap().platform, "fourmeme");
}

#[test]
fn empty_trades_no_restore_and_no_pm_mutation() {
    let mut w = world_with_trades(vec![]);
    w.init_simple().unwrap();
    assert_eq!(w.engine.current_balance(), 100.0);
    assert!(w.engine.get_all_holdings().is_empty());
    assert!(w.fa.borrow().registered.is_empty());
    assert!(!w.logger.contains("持仓加载完成"));
}

