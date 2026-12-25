//! EngineFa `wallet_state` extension: live FA state exposes TPA gate inputs
//! (`_walletNetTokens` / `_walletRoutedBuyBnb` / total buy-sell token).

use std::sync::{Arc, Mutex};

use richer_core::jsnum::JsValue;
use richer_engine::r#abstract::lifecycle::EngineFa;
use richer_fa::types::{FaTick, ProcessOptions, TokenInfo};
use richer_fa::{FaConfig, FactorAggregator, SharedFaState};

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
