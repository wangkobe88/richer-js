//! M5 live sell execution (`_executeSell` / `_executeSellLive` /
//! `_closeDustPosition`; traders-live §4.8.6/§4.8.7).

mod m5_orchestration_support;

use m5_orchestration_support::*;
use richer_core::decimal::Decimal;
use richer_engine::r#abstract::lifecycle::EngineMode;
use richer_engine::r#abstract::signals::{CardTrade, EngineSignal};
use richer_engine::traits::SellTokenOptions;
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

fn sell_signal(addr: &str, price: f64, pct: f64, card_trade: Option<CardTrade>, now: f64) -> EngineSignal {
    EngineSignal::new_sell(
        "SYM",
        addr,
        "bsc",
        price,
        "sell",
        Some("sell_0_0"),
        Some("sell"),
        Some(1.0),
        Some(0.0),
        Some(1.0),
        pct,
        card_trade,
        Map::new(),
        json!({"trendFactors": {}}),
        now,
    )
}

fn dec(s: &str) -> Decimal {
    Decimal::from_str_default(s).unwrap()
}

#[test]
fn external_disposal_precedes_dust_and_does_not_count_streak() {
    let mut w = live_world(json!({
        "fourmemeWs": {"live": {"dustCloseValueBnb": 100}}
    }));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    w.chain_rpc.set_erc20("0xaaa", Ok(Some(0.0)));
    let sig = sell_signal("0xaaa", 300.0, 1.0, None, w.clock.now());
    let out = w.engine.execute_sell(&sig, Some("sig-1"), &json!({}), None).unwrap();
    assert!(!out.success);
    assert!(out.external_disposal);
    assert_eq!(
        out.reason.as_deref(),
        Some("链上余额为 0（可能已外部处置），账面 1")
    );
    assert!(w.engine.sell_fail_streak.is_empty());
    let until = *w.engine.sell_cooldown_until.get("0xaaa").unwrap();
    assert_eq!(until, w.clock.now() + 1_800_000.0);
    assert!(w.live.lock().unwrap().sell_calls("fourmeme").is_empty());
    assert!(w.trades.0.borrow().inserted.is_empty());
    assert!(w.logger.contains("⛓️ 链上余额为 0（外部处置，不计熔断连败）| SYM 账面 链上余额为 0（可能已外部处置），账面 1，长冷却 30min，请人工核查仓位"));
    let alerts = w.alerts.borrow();
    assert_eq!(alerts.len(), 1);
    assert_eq!(alerts[0].0, "⛓️ 外部处置仓位");
}

#[test]
fn dust_gate_strict_less_boundary_disabled_and_missing_anchor() {
    // strict `<`: equal to line → NOT dust, normal sell
    let mut w = live_world(json!({"fourmemeWs": {"live": {"dustCloseValueBnb": 0.001}}}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    let sig = sell_signal("0xaaa", 0.3, 1.0, None, w.clock.now()); // expected = 0.001
    let out = w.engine.execute_sell(&sig, None, &json!({}), None).unwrap();
    assert!(out.success);
    assert!(!out.dust_close);
    assert_eq!(w.live.lock().unwrap().sell_calls("fourmeme").len(), 1);

    // below line → dust close (no on-chain sell, whole position booked to 0)
    let mut w = live_world(json!({"fourmemeWs": {"live": {"dustCloseValueBnb": 0.001}}}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    let sig = sell_signal("0xaaa", 0.2997, 1.0, None, w.clock.now()); // expected = 0.000999
    let out = w.engine.execute_sell(&sig, Some("sig-dust"), &json!({"k": 1}), None).unwrap();
    assert!(out.success, "{out:?}");
    assert!(out.dust_close);
    assert_eq!(out.price_usd, Some(0.2997));
    assert_eq!(out.bnb_received, Some(0.0));
    assert_eq!(out.qty_sold, Some(1.0));
    assert!(w.live.lock().unwrap().sell_calls("fourmeme").is_empty());
    assert!(w.engine.get_holding("0xaaa").is_none());
    let rows = w.trades.0.borrow();
    let row = &rows.inserted[0];
    assert_eq!(row["trade_direction"], "sell");
    assert_eq!(row["input_amount"], "1");
    assert_eq!(row["output_amount"], "0");
    assert_eq!(row["unit_price"], "0.2997");
    assert_eq!(row["metadata"]["dustClose"], true);
    assert_eq!(row["metadata"]["expectedNativeOut"], "0.000999");
    assert!(row["metadata"]["reason"]
        .as_str()
        .unwrap()
        .starts_with("粉尘残仓清理：预期卖出所得 0.000999 BNB < 清理价值线 0.001 BNB（不值 gas，就地清账）"));
    assert_eq!(row["signal_id"], "sig-dust");
    drop(rows);
    assert!(w.logger.contains("🧹 粉尘残仓清理 | SYM 账面 1 预期所得 0.000999 BNB < 0.001，不发链上卖单直接清仓 | 0xaaa"));
    let alerts = w.alerts.borrow();
    assert_eq!(alerts.len(), 1);
    assert_eq!(alerts[0].0, "🧹 粉尘残仓清理");

    // dustCloseValueBnb=0 disables the gate
    let mut w = live_world(json!({"fourmemeWs": {"live": {"dustCloseValueBnb": 0}}}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    let sig = sell_signal("0xaaa", 0.0001, 1.0, None, w.clock.now());
    let out = w.engine.execute_sell(&sig, None, &json!({}), None).unwrap();
    assert!(out.success);
    assert!(!out.dust_close);
    assert_eq!(w.live.lock().unwrap().sell_calls("fourmeme").len(), 1);

    // missing anchor (signal price 0 and bnbUsd 0) → fail-open normal sell
    let mut w = live_world(json!({"fourmemeWs": {"live": {"dustCloseValueBnb": 100}}}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    {
        let mut o = w.oracle.borrow_mut();
        o.bnb_usd = Some(0.0);
        o.refresh = Some(0.0);
    }
    w.engine.last_known_bnb_usd = 0.0;
    let sig = sell_signal("0xaaa", 0.0, 1.0, None, w.clock.now());
    let out = w.engine.execute_sell(&sig, None, &json!({}), None).unwrap();
    assert!(out.success);
    assert!(!out.dust_close);
    assert_eq!(w.live.lock().unwrap().sell_calls("fourmeme").len(), 1);

    // partial sell leg hitting dust clears the WHOLE position (booked holding amount)
    let mut w = live_world(json!({"fourmemeWs": {"live": {"dustCloseValueBnb": 0.001}}}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    let sig = sell_signal("0xaaa", 0.2997, 0.5, None, w.clock.now());
    let out = w.engine.execute_sell(&sig, Some("sig-pdust"), &json!({}), None).unwrap();
    assert!(out.success && out.dust_close);
    assert_eq!(out.qty_sold, Some(1.0));
    assert!(w.engine.get_holding("0xaaa").is_none());
    assert_eq!(w.trades.0.borrow().inserted[0]["input_amount"], "1");
}

#[test]
fn on_chain_balance_clamps_qty_and_wei() {
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    w.chain_rpc.set_erc20("0xaaa", Ok(Some(0.4)));
    let sig = sell_signal("0xaaa", 300.0, 1.0, None, w.clock.now());
    let out = w.engine.execute_sell(&sig, Some("sig-clamp"), &json!({}), None).unwrap();
    assert!(out.success, "{out:?}");
    assert_eq!(out.qty_sold, Some(0.4));
    let calls = w.live.lock().unwrap().sell_calls("fourmeme");
    assert_eq!(calls[0].1, "400000000000000022"); // JS 0.4.toFixed(18)
    assert!(w.logger.contains("账面 1 > 链上 0.4，按链上数量卖出 | SYM"));
    // full-close leg books the exact book amount (clears position)
    assert!(w.engine.get_holding("0xaaa").is_none());
    assert_eq!(w.trades.0.borrow().inserted[0]["input_amount"], "0.4");
    match &calls[0].2 {
        SellTokenOptions::Platform { expected_native_out, .. } => {
            assert_eq!(*expected_native_out, Some(0.4));
        }
        other => panic!("unexpected options: {other:?}"),
    }
    // chain balance query failure → warn and fall back to book amount
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    w.chain_rpc.set_erc20("0xaaa", Err("rpc balance boom".into()));
    let sig = sell_signal("0xaaa", 300.0, 1.0, None, w.clock.now());
    let out = w.engine.execute_sell(&sig, None, &json!({}), None).unwrap();
    assert!(out.success);
    assert_eq!(out.qty_sold, Some(1.0));
    assert!(w.logger.contains("链上余额查询失败 | 0xaaa rpc balance boom"));
}

#[test]
fn partial_sell_round_ledger_and_full_close_accounting_cards_round_token_status_disarm() {
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    w.engine.token_cards.insert("0xaaa".into(), 3);
    w.engine.external_managed_tokens.insert("0xaaa".into());
    // partial leg: sell 1/3 with cardTrade {1, before 3, after 2}
    let ct = CardTrade { cards: 1, before: 3, after: 2 };
    let sig = sell_signal("0xaaa", 300.0, 1.0 / 3.0, Some(ct), w.clock.now());
    w.live_push_sell_ok("fourmeme", "0.1", "0xtx-part");
    let out = w.engine.execute_sell(&sig, Some("sig-part"), &json!({}), None).unwrap();
    assert!(out.success, "{out:?}");
    assert_eq!(w.engine.token_cards.get("0xaaa"), Some(&2));
    let pos = w.engine.get_holding("0xaaa").unwrap();
    assert!((pos.amount.to_number() - (2.0 / 3.0)).abs() < 1e-9);
    let ledger = w.engine.round_ledger.get("0xaaa").unwrap();
    assert_eq!(ledger.leg_count, 1);
    // unit price = bnbReceived * bnbUsd / qtySold = 0.1*300/(1/3) = 90
    let rows = w.trades.0.borrow();
    assert_eq!(rows.inserted[0]["trade_direction"], "sell");
    assert_eq!(rows.inserted[0]["is_virtual_trade"], false);
    assert_eq!(rows.inserted[0]["output_amount"], "0.1");
    assert_eq!(rows.inserted[0]["metadata"]["txHash"], "0xtx-part");
    assert_eq!(rows.inserted[0]["metadata"]["bnbReceived"], "0.1");
    assert_eq!(rows.inserted[0]["metadata"]["sellPercentage"], 1.0 / 3.0);
    assert_eq!(
        rows.inserted[0]["metadata"]["cardTrade"],
        json!({"cards": 1, "before": 3, "after": 2})
    );
    drop(rows);
    assert!(w.logger.contains("部分卖出 33% | SYM"));
    assert!(!w.engine.token_pool.get_token("0xaaa", Some("bsc")).map(|t| t.status == "sold").unwrap_or(false));

    // full close (no cardTrade) → deletes cards, completed pair, sold status, clearBuyState, disarm
    w.clock.advance(1000.0);
    let sig2 = sell_signal("0xaaa", 300.0, 1.0, None, w.clock.now());
    w.live_push_sell_ok("fourmeme", "0.25", "0xtx-full");
    let out2 = w.engine.execute_sell(&sig2, Some("sig-full"), &json!({}), None).unwrap();
    assert!(out2.success, "{out2:?}");
    assert!(w.engine.get_holding("0xaaa").is_none());
    assert!(w.engine.token_cards.get("0xaaa").is_none());
    assert!(!w.engine.round_ledger.contains_key("0xaaa"));
    assert_eq!(
        w.engine.token_pool.get_token("0xaaa", Some("bsc")).unwrap().status,
        "sold"
    );
    assert!(w
        .engine
        .token_pool
        .get_token("0xaaa", Some("bsc"))
        .unwrap()
        .completed_pairs
        .len()
        == 1);
    assert!(w
        .tokens
        .0
        .borrow()
        .status_writes
        .contains(&("0xaaa".to_string(), "sold".to_string())));
    assert!(w
        .fa
        .borrow()
        .cleared_buy_state
        .contains(&("0xaaa".to_string(), "default".to_string())));
    assert!(!w.engine.external_managed_tokens.contains("0xaaa"));
    assert!(w.logger.contains("已完成交易对（全清 2 腿归并） | SYM"));
    assert!(w.logger.contains("外盘行情接管已解除"));
}

#[test]
fn sell_success_clears_cooldown_and_streak_and_invalid_pct_defaults_to_full() {
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    w.engine.sell_fail_streak.insert("0xaaa".into(), 3);
    w.engine.sell_cooldown_until.insert("0xaaa".into(), w.clock.now() + 5000.0);
    let sig = sell_signal("0xaaa", 300.0, 0.0, None, w.clock.now()); // invalid pct → 1
    let out = w.engine.execute_sell(&sig, None, &json!({}), None).unwrap();
    assert!(out.success, "{out:?}");
    assert_eq!(out.qty_sold, Some(1.0));
    assert!(w.engine.sell_fail_streak.is_empty());
    assert!(!w.engine.sell_cooldown_until.contains_key("0xaaa"));
    let calls = w.live.lock().unwrap().sell_calls("fourmeme");
    assert_eq!(calls[0].1, "1000000000000000000");
}

#[test]
fn trader_throw_becomes_failure_result_with_streak_and_breaker_cooldown() {
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    w.live_push_sell_err("fourmeme", "rpc revert");
    let sig = sell_signal("0xaaa", 300.0, 1.0, None, w.clock.now());
    let out = w.engine.execute_sell(&sig, Some("sig-f"), &json!({}), None).unwrap();
    assert!(!out.success);
    assert_eq!(out.reason.as_deref(), Some("rpc revert"));
    assert!(w.logger.contains("trader.sellToken 抛异常 | SYM rpc revert"));
    assert!(w.logger.contains("live 卖出失败（连败 1/5），冷却 60s | SYM rpc revert"));
    assert_eq!(w.engine.sell_fail_streak.get("0xaaa"), Some(&1));
    assert_eq!(
        *w.engine.sell_cooldown_until.get("0xaaa").unwrap(),
        w.clock.now() + 60_000.0
    );
    assert!(w.trades.0.borrow().inserted.is_empty());

    // failures 2..5: 5th trips breaker with 30min cooldown + alert
    for i in 2..=5 {
        w.live_push_sell_err("fourmeme", "rpc revert");
        let out = w.engine.execute_sell(&sig, None, &json!({}), None).unwrap();
        assert!(!out.success);
        assert_eq!(w.engine.sell_fail_streak.get("0xaaa"), Some(&i));
    }
    assert!(w.logger.contains("🛑 卖出熔断 | SYM 连续失败 5 次（阈值 5），长冷却 30min，请人工核查（rpc revert）"));
    assert_eq!(
        *w.engine.sell_cooldown_until.get("0xaaa").unwrap(),
        w.clock.now() + 1_800_000.0
    );
    let alerts = w.alerts.borrow();
    assert_eq!(alerts.len(), 1);
    assert_eq!(alerts[0].0, "🛑 卖出熔断");
    assert!(alerts[0].1.contains("连续卖出失败 5 次"));
    drop(alerts);

    // trader returns success=false → reason from error; also counts streak
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    w.live_push_sell_failure("fourmeme", "min output");
    let sig = sell_signal("0xaaa", 300.0, 1.0, None, w.clock.now());
    let out = w.engine.execute_sell(&sig, None, &json!({}), None).unwrap();
    assert!(!out.success);
    assert_eq!(out.reason.as_deref(), Some("min output"));
    assert_eq!(w.engine.sell_fail_streak.get("0xaaa"), Some(&1));
}

#[test]
fn sell_actual_received_fallback_estimate_and_gas_cost_quirk() {
    // actualReceived invalid/0 → estimated by signal price
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    let mut r = LiveTraderHub::sell_success("0", "0xtx-est");
    r.actual_received = Some("NaN".into());
    w.live.lock().unwrap().push_sell("fourmeme", Ok(r));
    let sig = sell_signal("0xaaa", 300.0, 1.0, None, w.clock.now());
    let out = w.engine.execute_sell(&sig, None, &json!({}), None).unwrap();
    assert!(out.success);
    // fallback = 1 * 300 / 300 = 1 BNB
    assert_eq!(out.bnb_received, Some(1.0));
    assert!(w.logger.contains("实收 BNB 解析失败，按信号价估算 1"));
    assert_eq!(w.trades.0.borrow().inserted[0]["output_amount"], "1");

    // B6 quirk: RPC lagging returns positive gasCost as actualReceived → no fallback
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    w.live_push_sell_ok("fourmeme", "0.001", "0xtx-gas");
    let sig = sell_signal("0xaaa", 300.0, 1.0, None, w.clock.now());
    let out = w.engine.execute_sell(&sig, None, &json!({}), None).unwrap();
    assert!(out.success);
    assert_eq!(out.bnb_received, Some(0.001));
    assert!(!w.logger.contains("实收 BNB 解析失败"));
}

#[test]
fn graduated_routes_pcs_with_quote_from_grad_info_and_db_backfill() {
    // FA graduated + quoteToken → short-circuit; options are PCS options
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    let mut snap = w.fa.borrow().snapshots.get("0xaaa").cloned().unwrap();
    snap.graduated = true;
    snap.quote_token = Some("0xQuoteA".into());
    w.fa.snapshot("0xaaa", snap);
    let sig = sell_signal("0xaaa", 300.0, 1.0, None, w.clock.now());
    let out = w.engine.execute_sell(&sig, None, &json!({}), None).unwrap();
    assert!(out.success, "{out:?}");
    {
        let hub = w.live.lock().unwrap();
        assert!(hub.sell_calls("fourmeme").is_empty());
        let pcs = hub.sell_calls("pancakeswap-v2");
        assert_eq!(pcs.len(), 1);
        assert_eq!(pcs[0].0, "0xaaa");
        assert_eq!(pcs[0].1, "1000000000000000000");
        assert_eq!(
            pcs[0].2,
            SellTokenOptions::Pcs {
                slippage: 0.05,
                quote_address: Some("0xquotea".into()),
                quote_token: Some("0xquotea".into()),
            }
        );
    }
    assert!(w.logger.contains("毕业票自动卖路由 PCS V2 外盘 | SYM 0xaaa"));
    assert!(w.logger.contains("📡 live 卖出 | SYM 1（滑点 5%，PCS 外盘）"));

    // FA graduated=true + no quote → DB backfill quoteToken from graduation payload
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    let mut snap = w.fa.borrow().snapshots.get("0xaaa").cloned().unwrap();
    snap.graduated = true;
    snap.quote_token = None;
    w.fa.snapshot("0xaaa", snap);
    w.wss_events.borrow_mut().insert(
        "0xaaa".into(),
        vec![
            json!({"kind": "graduation", "payload": {"quoteToken": "0xDBQ", "dexPool": "0xPOOL"}}),
            json!({"kind": "token_quote_set", "payload": {"quoteToken": "0xQ2"}}),
        ],
    );
    let sig = sell_signal("0xaaa", 300.0, 1.0, None, w.clock.now());
    let out = w.engine.execute_sell(&sig, None, &json!({}), None).unwrap();
    assert!(out.success, "{out:?}");
    assert_eq!(
        w.live.lock().unwrap().sell_calls("pancakeswap-v2")[0].2,
        SellTokenOptions::Pcs {
            slippage: 0.05,
            quote_address: Some("0xdbq".into()),
            quote_token: Some("0xdbq".into()),
        }
    );

    // FA graduated=false is untrusted → DB graduation row still routes PCS
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    w.wss_events.borrow_mut().insert(
        "0xaaa".into(),
        vec![json!({"kind": "graduation", "payload": {}}), json!({"kind": "token_quote_set", "payload": {"quoteToken": "0xQSET"}})],
    );
    let sig = sell_signal("0xaaa", 300.0, 1.0, None, w.clock.now());
    let out = w.engine.execute_sell(&sig, None, &json!({}), None).unwrap();
    assert!(out.success, "{out:?}");
    assert_eq!(
        w.live.lock().unwrap().sell_calls("pancakeswap-v2")[0].2,
        SellTokenOptions::Pcs {
            slippage: 0.05,
            quote_address: Some("0xqset".into()),
            quote_token: Some("0xqset".into()),
        }
    );
}

#[test]
fn sell_record_trade_clamp_and_div_003_second_failure_still_success() {
    // direct engine booking: within 1e-9 clamps; beyond 1e-9 does not
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 100.0, 1.0);
    let booked = w.engine.live_record_trade_engine(
        "sell",
        "0xaaa",
        &dec("100.0000001"),
        1.0,
    );
    assert_eq!(booked, Some(dec("100")));
    assert!(w.logger.contains("卖出记账数量 100.0000001 略超账面 100（相对差≤1e-9），钳到账面持有量重试"));

    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 100.0, 1.0);
    let booked = w
        .engine
        .live_record_trade_engine("sell", "0xaaa", &dec("100.5"), 1.0);
    assert_eq!(booked, None);
    assert!(w.logger.contains("记账失败（链上已成交，持仓账目待 _syncHoldings 对账）: Insufficient token balance. Required: 100.5, Available: 100"));
    let alerts = w.alerts.borrow();
    assert_eq!(alerts[0].0, "⚠️ live 记账失败（链上已成交）");
    drop(alerts);

    // executor-level DIV-003: direct _executeSellLive with holding > PM book →
    // booking fails twice but chain success still closes as success + trade row
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    let mut holding = w.engine.get_holding("0xaaa").unwrap();
    holding.amount = dec("2");
    // reconcile native fetch: init consumed one, sell reconcile consumes next
    w.live_push_native_balance("fourmeme", Ok("1.0"));
    let sig = sell_signal("0xaaa", 300.0, 1.0, None, w.clock.now());
    let out = w
        .engine
        .execute_sell_live(&sig, Some("sig-div"), &json!({}), &holding, 1.0, None)
        .unwrap();
    assert!(out.success, "{out:?}");
    assert_eq!(out.tx_hash.as_deref(), Some("0xtx-sell"));
    assert_eq!(w.trades.0.borrow().inserted.len(), 1);
    assert_eq!(w.live.lock().unwrap().sell_calls("fourmeme").len(), 1); // no re-sell
    assert!(w.logger.contains("记账失败（链上已成交，持仓账目待 _syncHoldings 对账）"));
    assert_eq!(w.alerts.borrow().len(), 1);
    // PM book still has the original position (booking failed, recovered on restart)
    assert_eq!(w.engine.get_holding("0xaaa").unwrap().amount.to_number(), 1.0);
}

#[test]
fn internal_parse_error_returns_fail_without_cooldown_or_streak() {
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1e21, 1.0);
    let sig = sell_signal("0xaaa", 300.0, 1.0, None, w.clock.now());
    let out = w.engine.execute_sell(&sig, None, &json!({}), None).unwrap();
    assert!(!out.success);
    assert!(w.engine.sell_fail_streak.is_empty());
    assert!(w.engine.sell_cooldown_until.is_empty());
    assert!(w.live.lock().unwrap().sell_calls("fourmeme").is_empty());
    assert!(w.trades.0.borrow().inserted.is_empty());
}

#[test]
fn no_holding_returns_no_position_failure() {
    let mut w = live_world(json!({}));
    let sig = sell_signal("0xaaa", 300.0, 1.0, None, w.clock.now());
    let out = w.engine.execute_sell(&sig, None, &json!({}), None).unwrap();
    assert!(!out.success);
    assert_eq!(out.reason.as_deref(), Some("无持仓"));
    assert!(w.live.lock().unwrap().sell_calls("fourmeme").is_empty());
}

#[test]
fn process_signal_live_sell_end_to_end() {
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    let sig = sell_signal("0xaaa", 300.0, 1.0, None, w.clock.now());
    w.engine.start().unwrap();
    let out = w.engine.process_signal(&sig, None).unwrap();
    assert!(out.success, "{out:?}");
    assert!(w.engine.get_holding("0xaaa").is_none());
    let signals = w.signals.0.borrow();
    let row = signals.rows.values().next().unwrap();
    assert_eq!(row["action"], "sell");
    assert_eq!(row["executed"], true);
    assert_eq!(row["metadata"]["execution_status"], "executed");
    drop(signals);
    assert_eq!(w.trades.0.borrow().inserted.len(), 1);
    assert_eq!(w.trades.0.borrow().inserted[0]["trade_direction"], "sell");
}

#[test]
fn live_sell_without_bnb_usd_uses_signal_price_and_platform_options() {
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    {
        let mut o = w.oracle.borrow_mut();
        o.bnb_usd = Some(0.0);
        o.refresh = Some(0.0);
    }
    w.engine.last_known_bnb_usd = 0.0;
    w.live_push_sell_ok("fourmeme", "0.05", "0xtx-nousd");
    let sig = sell_signal("0xaaa", 2.0, 1.0, None, w.clock.now());
    let out = w.engine.execute_sell(&sig, None, &json!({}), None).unwrap();
    assert!(out.success);
    // actualPriceUsd falls back to signal.price when bnbUsd is 0
    assert_eq!(out.price_usd, Some(2.0));
    let calls = w.live.lock().unwrap().sell_calls("fourmeme");
    match &calls[0].2 {
        SellTokenOptions::Platform {
            slippage_tolerance,
            max_gas_price,
            min_out_ratio,
            expected_native_out,
        } => {
            assert_eq!(*slippage_tolerance, 5.0);
            assert_eq!(*max_gas_price, 10.0);
            assert_eq!(*min_out_ratio, 0.5);
            assert_eq!(*expected_native_out, None);
        }
        other => panic!("unexpected options: {other:?}"),
    }
}

#[test]
fn sell_live_non_pcs_override_uses_platform_options_and_pcs_override_uses_pcs_options() {
    // non-PCS trader override (e.g. internal platform trader): JS `trader === _pcsTrader`
    // is false → Platform options carry slippage/maxGas/minOutRatio/expectedNativeOut.
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    let holding = w.engine.get_holding("0xaaa").unwrap();
    let sig = sell_signal("0xaaa", 300.0, 1.0, None, w.clock.now());
    let mut trader = FakeLiveTrader::new("fourmeme", w.live.clone());
    let out = w
        .engine
        .execute_sell_live(&sig, Some("sig-o"), &json!({}), &holding, 1.0, Some(&mut trader))
        .unwrap();
    assert!(out.success, "{out:?}");
    let calls = w.live.lock().unwrap().sell_calls("fourmeme");
    assert_eq!(calls.len(), 1);
    match &calls[0].2 {
        SellTokenOptions::Platform {
            slippage_tolerance,
            max_gas_price,
            min_out_ratio,
            expected_native_out,
        } => {
            assert_eq!(*slippage_tolerance, 5.0);
            assert_eq!(*max_gas_price, 10.0);
            assert_eq!(*min_out_ratio, 0.5);
            assert_eq!(*expected_native_out, Some(1.0));
        }
        other => panic!("non-PCS override must use Platform options, got {other:?}"),
    }
    assert!(w.logger.contains("📡 live 卖出 | SYM 1（滑点 5%）"));
    assert!(!w.logger.contains("PCS 外盘"));

    // PCS trader override: identity true → Pcs options with gradInfo quote; no auto route.
    let mut w = live_world(json!({}));
    w.seed_holding("0xaaa", "SYM", 1.0, 1.0);
    let mut snap = w.fa.borrow().snapshots.get("0xaaa").cloned().unwrap();
    snap.graduated = true;
    snap.quote_token = Some("0xQuoteB".into());
    w.fa.snapshot("0xaaa", snap);
    let holding = w.engine.get_holding("0xaaa").unwrap();
    let sig = sell_signal("0xaaa", 300.0, 1.0, None, w.clock.now());
    let mut pcs = FakeLiveTrader::new("pancakeswap-v2", w.live.clone());
    let out = w
        .engine
        .execute_sell_live(&sig, Some("sig-p"), &json!({}), &holding, 1.0, Some(&mut pcs))
        .unwrap();
    assert!(out.success, "{out:?}");
    {
        let hub = w.live.lock().unwrap();
        assert!(hub.sell_calls("fourmeme").is_empty());
        let calls = hub.sell_calls("pancakeswap-v2");
        assert_eq!(calls.len(), 1);
        assert_eq!(
            calls[0].2,
            SellTokenOptions::Pcs {
                slippage: 0.05,
                quote_address: Some("0xquoteb".into()),
                quote_token: Some("0xquoteb".into()),
            }
        );
    }
    assert!(!w.logger.contains("毕业票自动卖路由 PCS V2 外盘"));
    assert!(w.logger.contains("📡 live 卖出 | SYM 1（滑点 5%，PCS 外盘）"));
}

#[test]
fn emit_sell_signal_live_prefetches_pending_nonce_before_execution() {
    let mut w = live_world(json!({}));
    w.engine.start().unwrap();
    w.seed_holding("0xaaa", "SYM", 1.0, 2.0);
    let strat = jsv(json!({
        "id": "sell_0_1", "name": "leg", "cards": 1, "bypassDebounce": true,
        "action": "sell", "sellPercentage": 1
    }));
    let token = w.engine.get_token("0xaaa").unwrap().clone();
    let factors = jsv(json!({
        "profitPercent": 30.0,
        "currentPrice": 300.0,
        "currentPriceBnb": 0.5,
        "holdDuration": 10.0,
        "drawdownFromHighest": 1.0
    }));
    let before = w
        .live
        .lock()
        .unwrap()
        .domains
        .get("fourmeme")
        .map(|d| d.prefetch_calls)
        .unwrap_or(0);
    assert_eq!(before, 1);
    let out = w.engine.emit_sell_signal(&token, &strat, &factors, None, None, None);
    assert!(out.success, "{out:?}");
    let after = w
        .live
        .lock()
        .unwrap()
        .domains
        .get("fourmeme")
        .map(|d| d.prefetch_calls)
        .unwrap_or(0);
    assert_eq!(after, before + 1);
    assert_eq!(w.live.lock().unwrap().sell_calls("fourmeme").len(), 1);
}
