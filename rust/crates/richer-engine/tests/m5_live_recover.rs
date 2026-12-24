//! M5 live restart recovery (`_loadHoldingsLive`, `_syncHoldings`,
//! `_reconcileLiveCash`, DIV-M4-001 hook; traders-live §4.8.3).

mod m5_orchestration_support;

use m5_orchestration_support::*;
use richer_engine::r#abstract::lifecycle::EngineMode;
use serde_json::{json, Map, Value};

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
    let mut m = Map::new();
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


#[test]
fn live_restore_replays_sorted_trades_with_weighted_book_cards_and_anchor() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    w.trades.0.borrow_mut().rows = vec![
        trade_row(
            "t2",
            "0xaaa",
            "sell",
            "4",
            "2",
            "2026-01-01T00:00:02.000Z",
            json!({"cardTrade": {"after": 2}}),
        ),
        trade_row(
            "t1",
            "0xaaa",
            "buy",
            "10",
            "1",
            "2026-01-01T00:00:01.000Z",
            json!({"pointType": "market_maker_regular_pit", "cardTrade": {"after": 3}}),
        ),
        trade_row(
            "t5",
            "0xaaa",
            "buy",
            "2",
            "4",
            "2026-01-01T00:00:05.000Z",
            json!({"pointType": "market_maker_regular_pit"}),
        ),
        // failed trade skipped including card replay
        json!({
            "id": "t3", "tokenAddress": "0xaaa", "tradeDirection": "buy",
            "outputAmount": "10", "unitPrice": "1", "success": false,
            "createdAt": "2026-01-01T00:00:03.000Z",
            "metadata": {"cardTrade": {"after": 9}}
        }),
        // invalid price: cards replayed but book skipped
        trade_row(
            "t4",
            "0xbbb",
            "buy",
            "5",
            "0",
            "2026-01-01T00:00:04.000Z",
            json!({"cardTrade": {"after": 1}}),
        ),
    ];
    w.tokens.0.borrow_mut().meta = vec![meta_row("0xaaa", Some("fourmeme"))];
    w.chain_rpc.set_erc20("0xaaa", Ok(Some(8.0)));
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();

    // book: qty 10 cost 10 → sell 4 (ratio 0.6) qty 6 cost 6 → buy 2@4 qty 8 cost 14 → avg 1.75
    let pf = w.engine.portfolio_manager.get_portfolio(&w.engine.portfolio_id).unwrap();
    let pos = pf.positions.get("0xaaa").unwrap();
    assert_eq!(pos.amount.to_number(), 8.0);
    assert_eq!(pos.average_price.to_number(), 1.75);
    assert!(pf.positions.get("0xbbb").is_none());
    // cash = (native 1.0 - reserve 0.01) * 300 = 297
    assert!((pf.cash_balance.to_number() - 297.0).abs() < 1e-9, "{}", pf.cash_balance.to_number());
    // card ledger replay
    assert_eq!(w.engine.token_cards.get("0xaaa"), Some(&2));
    assert_eq!(w.engine.token_cards.get("0xbbb"), Some(&1));
    // token pool + FA + anchors
    let token = w.engine.get_token("0xaaa").unwrap();
    assert_eq!(token.status, "bought");
    assert_eq!(token.buy_price, Some(1.75));
    assert_eq!(token.buy_time, Some(1_767_225_605_000.0));
    let anchor = w.engine.restore_anchors.get("0xaaa").unwrap();
    assert_eq!(anchor.buy_price_usd, 1.75);
    assert_eq!(anchor.buy_time, 1_767_225_605_000.0);
    assert_eq!(anchor.point_type.as_deref(), Some("market_maker_regular_pit"));
    {
        let fa = w.fa.borrow();
        let (tok, info) = fa.registered.iter().find(|(t, _)| t == "0xaaa").unwrap();
        assert_eq!(tok, "0xaaa");
        assert_eq!(info.total_supply, Some(1e9));
        assert_eq!(info.symbol.as_deref(), Some("AAA"));
        assert_eq!(info.creator_address.as_deref(), Some("0xmeta_creator"));
        assert_eq!(info.create_tx_hash.as_deref(), Some("0xcreatetx"));
        assert_eq!(info.platform.as_deref(), Some("fourmeme"));
    }
    assert!(w.logger.contains("📦 live 持仓恢复完成: 1 个代币, cash=297.00 USD 名义（BNB/USD≈300）"));
}

#[test]
fn restore_skips_chain_zero_warns_deviation_and_uses_chain_qty() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    w.trades.0.borrow_mut().rows = vec![
        trade_row("t1", "0xzero", "buy", "10", "1", "2026-01-01T00:00:01.000Z", json!({})),
        trade_row("t2", "0xdev", "buy", "10", "1", "2026-01-01T00:00:02.000Z", json!({})),
        trade_row("t3", "0xok", "buy", "10", "1", "2026-01-01T00:00:03.000Z", json!({})),
    ];
    w.tokens.0.borrow_mut().meta = vec![
        meta_row("0xzero", Some("fourmeme")),
        meta_row("0xdev", Some("fourmeme")),
        meta_row("0xok", Some("fourmeme")),
    ];
    w.chain_rpc.set_erc20("0xzero", Ok(Some(0.0)));
    w.chain_rpc.set_erc20("0xdev", Ok(Some(5.0)));
    w.chain_rpc.set_erc20("0xok", Ok(Some(9.95))); // diff 0.5% < 1%
    // ready probe, then native below reserve → cash clamps to 0
    w.live_push_native_balance("fourmeme", Ok("1.0"));
    w.live_push_native_balance("fourmeme", Ok("0.005"));
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();

    let pf = w.engine.portfolio_manager.get_portfolio(&w.engine.portfolio_id).unwrap();
    assert!(pf.positions.get("0xzero").is_none());
    assert_eq!(pf.positions.get("0xdev").unwrap().amount.to_number(), 5.0);
    assert_eq!(pf.positions.get("0xok").unwrap().amount.to_number(), 9.95);
    assert_eq!(pf.cash_balance.to_number(), 0.0);
    assert!(w.logger.contains("⚠️ 恢复跳过：链上余额为 0（已外部处置）| 0xzero 账面 10"));
    assert!(w.logger.contains("⚠️ 恢复数量偏差>1%：链上 5 vs 账面 10（以链上为准）| 0xdev"));
    assert!(!w.logger.contains("⚠️ 恢复数量偏差>1%：链上 9.95"));
    assert!(w.logger.contains("📦 live 持仓恢复完成: 2 个代币, cash=0.00 USD 名义（BNB/USD≈300）"));
}

#[test]
fn restore_empty_trades_still_logs_zero_and_reconciles_cash() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    // ready probe 1.0, reconcile native 2.5
    w.live_push_native_balance("fourmeme", Ok("1.0"));
    w.live_push_native_balance("fourmeme", Ok("2.5"));
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    let pf = w.engine.portfolio_manager.get_portfolio(&w.engine.portfolio_id).unwrap();
    assert!((pf.cash_balance.to_number() - 747.0).abs() < 1e-9, "{}", pf.cash_balance.to_number());
    assert!(w.logger.contains("📦 live 持仓恢复完成: 0 个代币, cash=747.00 USD 名义（BNB/USD≈300）"));
}

#[test]
fn reconcile_cash_skips_when_rate_zero_and_propagates_native_error_on_restore() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    {
        let mut o = w.oracle.borrow_mut();
        o.bnb_usd = Some(0.0);
        o.refresh = Some(0.0);
    }
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    let pf = w.engine.portfolio_manager.get_portfolio(&w.engine.portfolio_id).unwrap();
    assert_eq!(pf.cash_balance.to_number(), 100.0); // untouched when rate==0

    // native balance error during restore propagates out of initialize
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    w.live_push_native_balance("fourmeme", Ok("1.0")); // ready probe
    w.live_push_native_balance("fourmeme", Err("rpc down")); // reconcile
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    let err = w.init(pack, json!({"tradeAmount": 0.1})).unwrap_err();
    assert_eq!(err, "rpc down");
}

#[test]
fn restore_arms_graduated_holdings_even_in_degraded_external_state_div_001_and_002() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    w.trades.0.borrow_mut().rows = vec![trade_row(
        "t1",
        "0xaaa",
        "buy",
        "10",
        "1",
        "2026-01-01T00:00:01.000Z",
        json!({}),
    )];
    w.tokens.0.borrow_mut().meta = vec![meta_row("0xaaa", Some("fourmeme"))];
    w.chain_rpc.set_erc20("0xaaa", Ok(Some(10.0)));
    w.wss_events.borrow_mut().insert(
        "0xaaa".into(),
        vec![json!({
            "kind": "graduation",
            "payload": {"quoteToken": "0xQuoteLong", "dexPool": "0xPoolLong"}
        })],
    );
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    // no watcher injected → degraded; hook must still add managed/pending
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    assert!(w.engine.external_market_degraded);
    assert!(w.engine.external_managed_tokens.contains("0xaaa"));
    assert!(w.engine.external_watch_pending.contains("0xaaa"));
    let info = w.engine.external_watch_info.get("0xaaa").unwrap();
    assert_eq!(info.quote_token.as_deref(), Some("0xquotelong"));
    assert_eq!(info.dex_pool.as_deref(), Some("0xpoollong"));
    assert_eq!(info.platform.as_deref(), Some("fourmeme"));

    // with a ready watcher → arm passes dexPool/quoteToken/platform
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        with_external: true,
        ..WorldOpts::default()
    });
    w.trades.0.borrow_mut().rows = vec![trade_row(
        "t1",
        "0xbbb",
        "buy",
        "10",
        "1",
        "2026-01-01T00:00:01.000Z",
        json!({}),
    )];
    w.tokens.0.borrow_mut().meta = vec![meta_row("0xbbb", Some("flap"))];
    w.chain_rpc.set_erc20("0xbbb", Ok(Some(10.0)));
    w.wss_events.borrow_mut().insert(
        "0xbbb".into(),
        vec![json!({
            "kind": "graduation",
            "payload": {"quoteToken": "0xQuoteB", "dexPool": "0xPoolB"}
        })],
    );
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    assert!(!w.engine.external_market_degraded);
    assert!(w.engine.external_managed_tokens.contains("0xbbb"));
    let watch_calls = w.external.0.borrow().watch_calls.clone();
    assert_eq!(watch_calls.len(), 1);
    assert_eq!(
        watch_calls[0],
        (
            "0xbbb".to_string(),
            Some("0xquoteb".to_string()),
            Some("0xpoolb".to_string()),
            Some("flap".to_string())
        )
    );
    assert!(w.logger.contains("🎓 已毕业持仓外盘接管: 1 个"));
}

#[test]
fn sync_holdings_alerts_zero_and_deviation_and_logs_reconcile_summary() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    w.seed_holding("0xaaa", "AAA", 1.0, 1.0);
    w.seed_holding("0xbbb", "BBB", 1.0, 1.0);
    w.seed_holding("0xccc", "CCC", 1.0, 1.0);
    w.chain_rpc.set_erc20("0xaaa", Ok(Some(0.0)));
    w.chain_rpc.set_erc20("0xbbb", Ok(Some(0.5)));
    w.chain_rpc.set_erc20("0xccc", Ok(Some(0.995)));
    w.chain_rpc.set_erc20("0xddd", Err("ignored".into()));
    w.engine.sync_holdings();
    assert!(w.logger.contains("⚠️ 链上余额为 0（可能已外部处置），账面 1——卖出触发将失败 | 0xaaa"));
    assert!(w.logger.contains("⚠️ 持仓偏差>1%：链上 0.5 vs 账面 1 | 0xbbb"));
    assert!(!w.logger.contains("0xccc"));
    // native 1.0, rate 300 → 1.0000 BNB ≈ 300.00 USD; cash after seed_holding 3@1 = 294
    assert!(w.logger.contains("对账 | 链上 1.0000 BNB ≈ 300.00 USD vs cash 294.00（持仓 3 个）"));
    // rpc error → warn? chain balance error for 0xbbb only if set; verify query failure skip
    w.chain_rpc.set_erc20("0xbbb", Err("balance boom".into()));
    w.engine.sync_holdings();
    assert!(w.logger.contains("链上余额查询失败 | 0xbbb balance boom"));
    // sync no-op in virtual mode
    let mut v = World::virtual_default();
    v.init_simple().unwrap();
    v.engine.sync_holdings();
    assert!(v.logger.messages().iter().all(|m| !m.contains("SyncHoldings") && !m.contains("对账 |")));
}

#[test]
fn live_sync_interval_registered_and_fires_on_timer() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({
        "tradeAmount": 0.1,
        "fourmemeWs": {"live": {"holdingsSyncMs": 5000}}
    }))
    .unwrap();
    w.engine.start().unwrap();
    assert_eq!(w.engine.intervals.contains_key("liveSync"), true);
    let delay = w
        .scheduler
        .0
        .borrow()
        .pending()
        .iter()
        .find(|t| t.token == "interval:liveSync")
        .map(|t| t.due_ms - w.clock.now())
        .unwrap_or(0.0);
    assert_eq!(delay, 5000.0);
    // advance 5000 → liveSync fires and logs reconcile summary
    w.advance_and_fire(5000.0);
    assert!(w.logger.contains("对账 | 链上 1.0000 BNB ≈ 300.00 USD"));
}

#[test]
fn live_load_holdings_without_trade_repo_fails_loud() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    w.engine.ports.trade_repo = None;
    let err = w.engine.load_holdings_live().unwrap_err();
    assert_eq!(err.message(), "live 持仓加载失败: TradeRepo 未注入");
    assert!(w.logger.contains("加载 live 持仓失败: TradeRepo 未注入"));
}

#[test]
fn reconcile_live_cash_without_trader_fails_loud_instead_of_silent_ok() {
    let mut w = World::new(WorldOpts {
        mode: EngineMode::Live,
        ..WorldOpts::default()
    });
    let pack = pure_pack(
        json!([{"condition": "tokenAgeSec >= 3"}]),
        json!([default_sell_leg()]),
    );
    w.init(pack, json!({"tradeAmount": 0.1})).unwrap();
    w.engine.live_traders.clear();
    w.engine.live_primary_platform = None;
    assert_eq!(
        w.engine.reconcile_live_cash().unwrap_err(),
        "live trader 未初始化"
    );
}
