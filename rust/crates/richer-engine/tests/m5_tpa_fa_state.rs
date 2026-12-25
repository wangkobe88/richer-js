//! EngineFa `wallet_state` extension: live FA state exposes TPA gate inputs
//! (`_walletNetTokens` / `_walletRoutedBuyBnb` / total buy-sell token).

use std::cell::Cell;
use std::rc::Rc;
use std::sync::{Arc, Mutex};

use richer_core::jsnum::JsValue;
use richer_core::timer::FakeScheduler;
use richer_engine::r#abstract::collector_bridge::SharedFa;
use richer_engine::r#abstract::lifecycle::{
    AbstractEngine, EngineFa, EngineMode, EnginePorts,
};
use richer_engine::traits::{Clock, IdGenerator, LogLevel, Logger, NoopSleeper};
use richer_fa::types::{FaTick, ProcessOptions, TokenInfo};
use richer_fa::{FaConfig, FactorAggregator, SharedFaState};
use richer_strategy::strategy::value::JsVal;

fn tick(wallet: &str, side: &str, tokens: f64, bnb: f64, ts: f64) -> FaTick {
    FaTick {
        token_address: "0xtok".to_string(),
        trade_type: Some(JsValue::Str(side.to_string())),
        trader_address: Some("0xtrader".to_string()),
        sender_address: Some(wallet.to_string()),
        price_bnb: 0.001,
        price_usd: Some(1.0),
        bnb_amount: bnb,
        token_amount: tokens,
        offers: None,
        funds_bnb: None,
        block_number: Some(100),
        timestamp: Some(ts),
        tx_hash: Some(format!("0x{}{}", side, ts)),
        log_index: Some(1),
        platform: Some("fourmeme".to_string()),
        quote_token: None,
        price_outlier: None,
        price_accepted: None,
        vt: None,
    }
}

#[test]
fn factor_aggregator_wallet_state_exposes_tpa_inputs() {
    let mut fa = FactorAggregator::new(
        FaConfig::default(),
        Arc::new(Mutex::new(SharedFaState::default())),
    );
    let info = TokenInfo {
        created_at_ms: Some(1_700_000_000_000.0),
        total_supply: Some(1_000_000.0),
        name: Some("Tok".into()),
        symbol: Some("TOK".into()),
        creator_address: Some("0xcreator".into()),
        create_tx_hash: None,
        platform: Some("fourmeme".into()),
        launch_price_bnb: Some(0.001),
        graduation_threshold_bnb: Some(20.0),
    };
    FactorAggregator::register_token(&mut fa, "0xtok", &info, 1_700_000_001_000.0);
    let opts = ProcessOptions {
        emit_factors: false,
        defer_wallet: false,
    };
    for t in [
        tick("0xaaaa", "buy", 100.0, 0.1, 1_700_000_002_000.0),
        tick("0xaaaa", "sell", 25.0, 0.03, 1_700_000_003_000.0),
        tick("0xbbbb", "buy", 50.0, 0.05, 1_700_000_004_000.0),
    ] {
        FactorAggregator::process_tick(&mut fa, &t, opts)
            .expect("process_tick")
            .expect("processed");
    }
    let ws = <FactorAggregator as EngineFa>::wallet_state(&fa, "0xtok").expect("wallet_state");
    assert_eq!(ws.total_buy_tokens, 150.0);
    assert_eq!(ws.total_sell_tokens, 25.0);
    assert_eq!(
        ws.wallet_net_tokens,
        vec![("0xaaaa".to_string(), 75.0), ("0xbbbb".to_string(), 50.0)]
    );
    assert!(ws.wallet_routed_buy_bnb.is_empty());
    assert!(
        <FactorAggregator as EngineFa>::wallet_state(&fa, "0xmissing").is_none(),
        "unknown token must return None"
    );
}

fn tick_with_trader(
    wallet: &str,
    trader: &str,
    side: &str,
    tokens: f64,
    bnb: f64,
    ts: f64,
) -> FaTick {
    let mut t = tick(wallet, side, tokens, bnb, ts);
    t.trader_address = Some(trader.to_string());
    t
}

struct FixedClock(f64);
impl Clock for FixedClock {
    fn now_ms(&self) -> f64 {
        self.0
    }
}

struct SeqIds(Cell<u64>);
impl SeqIds {
    fn new() -> Self {
        Self(Cell::new(1))
    }
}
impl IdGenerator for SeqIds {
    fn uuid_v4(&self) -> String {
        let n = self.0.get();
        self.0.set(n + 1);
        format!("uuid-{}", n)
    }
    fn portfolio_id(&self, next_n: u64, now_ms: f64) -> String {
        format!("portfolio_{}_{}", next_n, now_ms)
    }
    fn trade_id(&self, now_ms: f64) -> String {
        format!("trade_{}", now_ms)
    }
    fn engine_id(&self, class: &str, now_ms: f64) -> String {
        format!("{}_{}", class, now_ms)
    }
}

struct SilentLogger;
impl Logger for SilentLogger {
    fn log(&self, _level: LogLevel, _tag: &str, _msg: &str) {}
}

struct CollectorFixedClock(f64);
impl richer_collector::sinks::Clock for CollectorFixedClock {
    fn now_ms(&self) -> f64 {
        self.0
    }
}

fn js_map_pairs(v: &JsVal) -> Vec<(String, f64)> {
    match v {
        JsVal::Object(pairs) => pairs
            .iter()
            .map(|(k, val)| match val {
                JsVal::Number(n) => (k.clone(), *n),
                other => panic!("expected numeric map value for {}: {:?}", k, other),
            })
            .collect(),
        other => panic!("expected JsVal::Object for map, got {:?}", other),
    }
}

#[test]
fn shared_engine_fa_and_abstract_engine_fa_state_merge_tpa_inputs() {
    // QA N-3: exercise the real SharedEngineFa wrapper and the AbstractEngine
    // `fa_state_jsval` merge (via SharedFa::engine_fa), including GMGN router
    // routed-buy accounting and insertion order.
    let info = TokenInfo {
        created_at_ms: Some(1_700_000_000_000.0),
        total_supply: Some(10_000.0),
        name: Some("Tok".into()),
        symbol: Some("TOK".into()),
        creator_address: Some("0xcreator".into()),
        create_tx_hash: None,
        platform: Some("fourmeme".into()),
        launch_price_bnb: Some(0.001),
        graduation_threshold_bnb: Some(20.0),
    };
    let mut fa = FactorAggregator::new(
        FaConfig::default(),
        Arc::new(Mutex::new(SharedFaState::default())),
    );
    FactorAggregator::register_token(&mut fa, "0xtok", &info, 1_700_000_001_000.0);
    let shared = SharedFa::new(
        fa,
        Rc::new(CollectorFixedClock(1_700_000_001_000.0)),
        Rc::new(richer_collector::sinks::NullLogger),
    );

    // Freshly registered token: defaults are zero/empty through SharedEngineFa.
    let initial = shared
        .engine_fa()
        .wallet_state("0xtok")
        .expect("initial wallet_state");
    assert_eq!(initial.total_buy_tokens, 0.0);
    assert_eq!(initial.total_sell_tokens, 0.0);
    assert!(initial.wallet_net_tokens.is_empty());
    assert!(initial.wallet_routed_buy_bnb.is_empty());

    let router_lower = richer_core::fa_shared_constants::GMGN_ROUTER_ADDR;
    let router_upper =
        richer_core::fa_shared_constants::AGGREGATOR_ROUTER_ADDRS[1].to_ascii_uppercase();
    let opts = ProcessOptions {
        emit_factors: false,
        defer_wallet: false,
    };
    let ticks = [
        tick_with_trader("0xaaaa", "0xtrader", "buy", 1000.0, 0.5, 1_700_000_002_000.0),
        tick_with_trader("0xbbbb", router_lower, "buy", 600.0, 0.3, 1_700_000_003_000.0),
        tick_with_trader("0xcccc", &router_upper, "buy", 200.0, 0.1, 1_700_000_004_000.0),
        // Router sell: contributes to sell total/net tokens but not routed buys.
        tick_with_trader("0xaaaa", &router_upper, "sell", 250.0, 0.2, 1_700_000_005_000.0),
    ];
    shared.with_inner(|fa| {
        for t in &ticks {
            FactorAggregator::process_tick(fa, t, opts)
                .expect("process_tick")
                .expect("processed");
        }
    });

    let ws = shared
        .engine_fa()
        .wallet_state("0xtok")
        .expect("shared wallet_state");
    assert_eq!(ws.total_buy_tokens, 1800.0);
    assert_eq!(ws.total_sell_tokens, 250.0);
    assert_eq!(
        ws.wallet_net_tokens,
        vec![
            ("0xaaaa".to_string(), 750.0),
            ("0xbbbb".to_string(), 600.0),
            ("0xcccc".to_string(), 200.0),
        ]
    );
    assert_eq!(
        ws.wallet_routed_buy_bnb,
        vec![("0xbbbb".to_string(), 0.3), ("0xcccc".to_string(), 0.1)],
        "routed buys: lowercase + uppercase router buys accumulate per sender; sell ignored"
    );
    assert!(shared.engine_fa().wallet_state("0xmissing").is_none());

    let ports = EnginePorts::new(
        Box::new(FixedClock(1_700_000_006_000.0)),
        Box::new(SeqIds::new()),
        Box::new(SilentLogger),
        Box::new(FakeScheduler::new()),
        Box::new(NoopSleeper),
        shared.engine_fa(),
    );
    let engine = AbstractEngine::new(EngineMode::Virtual, "fourmemeWs", ports);
    let state = engine.fa_state_jsval("0xtok");
    let pairs = match &state {
        JsVal::Object(pairs) => pairs.as_ref(),
        other => panic!("expected JsVal::Object from fa_state_jsval, got {:?}", other),
    };
    let keys: Vec<&str> = pairs.iter().map(|(k, _)| k.as_str()).collect();
    assert_eq!(
        keys,
        vec![
            "platform",
            "totalSupply",
            "creatorAddress",
            "currentPriceBnb",
            "symbol",
            "totalBuyTokens",
            "totalSellTokens",
            "_walletNetTokens",
            "_walletRoutedBuyBnb",
        ],
        "fa_state_jsval key order must preserve original keys then TPA inputs"
    );
    let get = |key: &str| -> JsVal {
        pairs
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.clone())
            .unwrap_or(JsVal::Undefined)
    };
    assert_eq!(get("platform"), JsVal::String("fourmeme".to_string()));
    assert_eq!(get("totalSupply"), JsVal::Number(10_000.0));
    assert_eq!(get("creatorAddress"), JsVal::String("0xcreator".to_string()));
    assert_eq!(get("symbol"), JsVal::String("TOK".to_string()));
    assert_eq!(get("currentPriceBnb"), JsVal::Number(0.001));
    assert_eq!(get("totalBuyTokens"), JsVal::Number(1800.0));
    assert_eq!(get("totalSellTokens"), JsVal::Number(250.0));
    assert_eq!(
        js_map_pairs(&get("_walletNetTokens")),
        vec![
            ("0xaaaa".to_string(), 750.0),
            ("0xbbbb".to_string(), 600.0),
            ("0xcccc".to_string(), 200.0),
        ]
    );
    assert_eq!(
        js_map_pairs(&get("_walletRoutedBuyBnb")),
        vec![("0xbbbb".to_string(), 0.3), ("0xcccc".to_string(), 0.1)]
    );
    assert!(
        matches!(engine.fa_state_jsval("0xmissing"), JsVal::Undefined),
        "unknown token fa_state_jsval must stay JsVal::Undefined"
    );
}
