//! M5 FlapPortalTrader tests (traders-live §4.5): tax guard quirk, keepBps,
//! minOut anchor, direct buy/sell, balance-settle gas quirk, PCS quote
//! conversion buy/sell (T425).

#[path = "m5_traders_common/mod.rs"]
mod common;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use common::*;
use richer_engine::r#abstract::live::adapters::{
    ChainRpc, ManualLiveClock, PureAddressCodec, RecordingLatencySink, RecordingLiveLogger,
    RpcError, TxReceipt, TxResponse,
};
use richer_engine::traders::flap::{
    evaluate_buy_tax, keep_bps, FlapPortalTrader, TaxTokenState, TaxVal, BNB_ADDRESS,
    DEFAULT_PORTAL_ADDRESS, PCS_V2_ROUTER, WBNB_ADDRESS,
};
use richer_engine::traders::pre_trade_check::AssertArg;
use richer_engine::traders::uint::{parse_ether, parse_units, U256};
use richer_engine::traders::util::{hex_encode_0x, selector_hex, to_checksum_address};
use richer_engine::traders::{AmountInput, TradeOptions, TraderDeps};
use serde_json::json;

const TOK: &str = "0x1111111111111111111111111111111111111111";
const LTC: &str = "0x3333333333333333333333333333333333333333";
const WALLET: &str = "0x1111111111111111111111111111111111111111";
const PK: &str = "0x1111111111111111111111111111111111111111111111111111111111111111";

struct H {
    trader: FlapPortalTrader,
    rpc: Arc<FakeRpc>,
    logger: Arc<RecordingLiveLogger>,
    latency: Arc<RecordingLatencySink>,
    factory: Arc<FakeWalletFactory>,
}

fn h_with(rpc: Arc<FakeRpc>, clock: Arc<ManualLiveClock>, factory: Arc<FakeWalletFactory>, cfg: serde_json::Value) -> Result<H, String> {
    let logger = Arc::new(RecordingLiveLogger::new());
    let latency = Arc::new(RecordingLatencySink::new());
    let deps = TraderDeps::new(
        rpc.clone() as Arc<dyn ChainRpc>,
        clock.clone(),
        logger.clone(),
        latency.clone(),
        Arc::new(PureAddressCodec),
        factory.clone(),
    );
    let mut trader = FlapPortalTrader::new(&cfg, deps)?;
    trader.set_wallet(PK)?;
    Ok(H { trader, rpc, logger, latency, factory })
}

fn harness() -> H {
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(1_700_000_000_000.0));
    let factory = FakeWalletFactory::new(WALLET, 5);
    h_with(rpc, clock, factory, json!({"network": {"rpcUrl": "http://rpc"}})).unwrap()
}

fn state_words(quote_token: &str, native_swap: bool, buy_tax: u64, sell_tax: u64) -> Vec<u8> {
    encode_words(&[
        word_u64(1),
        word_u64(2),
        word_u64(3),
        word_u64(4),
        word_u64(5),
        word_u64(6),
        word_u64(7),
        word_u64(8),
        word_u64(9),
        word_addr(quote_token),
        word_bool(native_swap),
        word_u64(0),
        word_u64(buy_tax),
        word_u64(sell_tax),
        word_addr(TOK),
        word_u64(100),
        word_u64(2),
        word_u64(3),
    ])
}

#[test]
fn flap_tax_guard_null_quirk_and_bounds() {
    // tokenState = null → Number(null)=0 → allowed
    let chk = evaluate_buy_tax(TOK, &TaxTokenState::Null, 300.0);
    assert!(chk.allowed);
    assert_eq!(chk.buy_tax_rate, Some(0.0));
    assert_eq!(chk.sell_tax_rate, Some(0.0));

    // {[12]: null, [13]: 0} → buyTaxRate undefined ?? null = null → 0; allowed
    let st = TaxTokenState::from_fields(None, None, Some(&json!(null)), Some(&json!(0)));
    let chk = evaluate_buy_tax(TOK, &st, 300.0);
    assert!(chk.allowed, "{:?}", chk);

    // {buyTaxRate: null} → null ?? undefined = undefined → NaN → reject
    let st = TaxTokenState::from_fields(Some(&json!(null)), None, None, None);
    let chk = evaluate_buy_tax(TOK, &st, 300.0);
    assert!(!chk.allowed);
    assert_eq!(
        chk.error.as_deref(),
        Some("税率字段缺失/非法（buyTax=undefined sellTax=undefined），拒绝买入: 0x1111111111111111111111111111111111111111")
    );

    // {buyTaxRate: null, 12: 5} → null ?? 5 = 5
    let st = TaxTokenState::from_fields(Some(&json!(null)), Some(&json!(null)), Some(&json!(5)), Some(&json!(7)));
    let chk = evaluate_buy_tax(TOK, &st, 300.0);
    assert!(chk.allowed);
    assert_eq!(chk.buy_tax_rate, Some(5.0));
    assert_eq!(chk.sell_tax_rate, Some(7.0));

    // boundary 300/300 allowed; 301 rejected either side
    let st = TaxTokenState::from_fields(Some(&json!(300)), Some(&json!(300)), None, None);
    assert!(evaluate_buy_tax(TOK, &st, 300.0).allowed);
    let st = TaxTokenState::from_fields(Some(&json!(301)), Some(&json!(300)), None, None);
    let chk = evaluate_buy_tax(TOK, &st, 300.0);
    assert!(!chk.allowed);
    assert_eq!(
        chk.error.as_deref(),
        Some("高税代币拒绝买入（buyTax=301bps sellTax=300bps > 上限 300bps）: 0x1111111111111111111111111111111111111111")
    );
    let st = TaxTokenState::from_fields(Some(&json!(0)), Some(&json!(301)), None, None);
    assert!(!evaluate_buy_tax(TOK, &st, 300.0).allowed);
    // maxTaxBps=0 only 0/0 allowed
    let st = TaxTokenState::from_fields(Some(&json!(0)), Some(&json!(0)), None, None);
    assert!(evaluate_buy_tax(TOK, &st, 0.0).allowed);
    let st = TaxTokenState::from_fields(Some(&json!(1)), Some(&json!(0)), None, None);
    let chk = evaluate_buy_tax(TOK, &st, 0.0);
    assert!(!chk.allowed);
    assert_eq!(chk.error.as_deref(), Some("高税代币拒绝买入（buyTax=1bps sellTax=0bps > 上限 0bps）: 0x1111111111111111111111111111111111111111"));
    // decoded V8 BigInt rates
    let st = TaxTokenState::object(
        TaxVal::BigInt(U256::from_u64(301)),
        TaxVal::BigInt(U256::ZERO),
        TaxVal::BigInt(U256::from_u64(301)),
        TaxVal::BigInt(U256::ZERO),
    );
    assert!(!evaluate_buy_tax(TOK, &st, 300.0).allowed);
}

#[test]
fn flap_keep_bps_and_config_validation() {
    assert_eq!(keep_bps(&TradeOptions::default()).unwrap(), U256::from_u64(9900));
    assert_eq!(keep_bps(&TradeOptions { slippage_tolerance: Some(5.0), ..Default::default() }).unwrap(), U256::from_u64(9500));
    assert_eq!(keep_bps(&TradeOptions { slippage_tolerance: Some(20.0), ..Default::default() }).unwrap(), U256::from_u64(8000));
    assert_eq!(keep_bps(&TradeOptions { slippage_tolerance: Some(1.5), ..Default::default() }).unwrap(), U256::from_u64(9850));
    assert_eq!(
        keep_bps(&TradeOptions { slippage_tolerance: Some(0.0), ..Default::default() }).unwrap_err(),
        "slippageTolerance 非法: 0（须 ∈ (0,100)）"
    );
    assert_eq!(
        keep_bps(&TradeOptions { slippage_tolerance: Some(100.0), ..Default::default() }).unwrap_err(),
        "slippageTolerance 非法: 100（须 ∈ (0,100)）"
    );

    // maxTaxBps precedence / validation
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(0.0));
    let factory = FakeWalletFactory::new(WALLET, 5);
    let h = h_with(rpc.clone(), clock.clone(), factory.clone(), json!({"maxTaxBps": 50})).unwrap();
    assert_eq!(h.trader.max_tax_bps, 50.0);
    let h2 = h_with(FakeRpc::new(), clock.clone(), factory.clone(), json!({"trading": {"maxTaxBps": 100}})).unwrap();
    assert_eq!(h2.trader.max_tax_bps, 100.0);
    let h3 = h_with(FakeRpc::new(), clock.clone(), factory.clone(), json!({})).unwrap();
    assert_eq!(h3.trader.max_tax_bps, 300.0);
    let h4 = h_with(FakeRpc::new(), clock.clone(), factory.clone(), json!({"maxTaxBps": null, "trading": {"maxTaxBps": 10}})).unwrap();
    assert_eq!(h4.trader.max_tax_bps, 10.0);
    let err = h_with(FakeRpc::new(), clock.clone(), factory.clone(), json!({"maxTaxBps": "abc"})).err().unwrap();
    assert_eq!(err, "maxTaxBps 非法: abc（须为 ≥0 的 bps 数字）");

    // validate / prepare
    let h5 = h_with(FakeRpc::new(), clock.clone(), factory.clone(), json!({"network": {"rpcUrl": ""}})).unwrap();
    let v = h5.trader.validate();
    assert_eq!(v["valid"], false);
    assert_eq!(v["error"], "网络 RPC URL 未配置");

    let rpc6 = FakeRpc::new();
    rpc6.set_code(Box::new(|_| Ok("0x".into())));
    let err = h_with(rpc6, clock.clone(), factory.clone(), json!({"network": {"rpcUrl": "http://x"}})).err().unwrap();
    assert_eq!(err, format!("Flap Portal 合约不存在于地址: {}", DEFAULT_PORTAL_ADDRESS));
    let rpc7 = FakeRpc::new();
    rpc7.set_code(Box::new(|_| Ok("0x".into())));
    let logger7 = Arc::new(RecordingLiveLogger::new());
    let deps7 = TraderDeps::new(
        rpc7.clone() as Arc<dyn ChainRpc>,
        clock.clone(),
        logger7,
        Arc::new(RecordingLatencySink::new()),
        Arc::new(PureAddressCodec),
        factory.clone(),
    );
    let t7 = FlapPortalTrader::new(&json!({"network": {"rpcUrl": "http://x"}}), deps7).unwrap();
    let v = t7.validate();
    assert_eq!(v["valid"], false);
    assert_eq!(v["error"], format!("Portal 合约不存在: {}", DEFAULT_PORTAL_ADDRESS));

    // getInfo / shareSignerFrom prepare rebuild
    let h8 = harness();
    let gi = h8.trader.get_info();
    assert_eq!(gi["type"], "flap-portal");
    assert_eq!(gi["platform"], "flap");
    assert_eq!(gi["chain"], "bsc");
    assert_eq!(gi["portalAddress"], DEFAULT_PORTAL_ADDRESS);
    assert_eq!(gi["description"], "Flap.sh Portal swapExactInput - BSC 内盘直连交易");
    assert!(h8.trader.prepared);
}

fn set_direct_buy_mocks(h: &H, quote_out: U256, tax: u64, token_before: U256, token_after: U256, eth_gas_price_receipt: Option<u64>) {
    let _quote_sel = selector_hex("quoteExactInput((address,address,uint256))");
    let _state_sel = selector_hex("getTokenV8Safe(address)");
    let bal_calls = Arc::new(AtomicUsize::new(0));
    let bc = bal_calls.clone();
    let qo = quote_out;
    let tb = token_before;
    let ta = token_after;
    h.rpc.set_call(Box::new(move |_to, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => {
            let n = bc.fetch_add(1, Ordering::SeqCst);
            Ok(word_u256(if n == 0 { &tb } else { &ta }))
        }
        "0xdd62ed3e" => Ok(word_u256(&U256::max_value())),
        "0xfc847c2b" => Ok(word_u256(&qo)),
        "0x62fafcca" => Ok(state_words(TOK, true, tax, 0)),
        _ => Ok(vec![]),
    }));
    let hc = Arc::new(AtomicUsize::new(0));
    let hcc = hc.clone();
    h.rpc.set_broadcast(Box::new(move |_| {
        let n = hcc.fetch_add(1, Ordering::SeqCst);
        Ok(TxResponse { hash: format!("0xfbuy{}", n) })
    }));
    h.rpc.set_receipt(Box::new(move |h| {
        Ok(Some(TxReceipt {
            gas_price: eth_gas_price_receipt.map(U256::from_u64),
            ..receipt_ok(h, 333, 210_000, 1_000_000_000)
        }))
    }));
}

#[test]
fn flap_direct_buy_minout_anchor_tax_and_balance_diff() {
    let mut h = harness();
    let quote_out = parse_units("1000", 18).unwrap();
    let before = parse_units("500", 18).unwrap();
    let after = parse_units("1470", 18).unwrap();
    set_direct_buy_mocks(&h, quote_out, 100, before, after, None);
    let opts = TradeOptions {
        slippage_tolerance: Some(5.0),
        min_out_ratio: Some(0.5),
        expected_token_out: AssertArg::Number(1000.0),
        max_gas_price: Some(10.0),
        ..Default::default()
    };
    let res = h.trader.buy_token(TOK, &AmountInput::wei(parse_ether("0.1").unwrap()), &opts);
    assert!(res.success, "{:?}", res.error);
    assert_eq!(res.transaction_hash.as_deref(), Some("0xfbuy0"));
    assert_eq!(res.block_number, Some(333));
    assert_eq!(res.gas_used.as_deref(), Some("210000"));
    assert_eq!(res.gas_price.as_deref(), Some("0.2"));
    assert_eq!(res.amount_in.as_deref(), Some("0.1"));
    assert_eq!(res.actual_amount_out.as_deref(), Some("970.0"));
    assert_eq!(res.expected_amount.as_deref(), Some("1000.0"));
    assert_eq!(res.protocol.as_deref(), Some("Flap Portal"));
    assert_eq!(res.method.as_deref(), Some("swapExactInput"));

    let signed = h.factory.last_wallet().unwrap().signed();
    assert_eq!(signed.len(), 1);
    let tx = &signed[0];
    assert_eq!(tx.to, DEFAULT_PORTAL_ADDRESS);
    assert_eq!(tx.value, parse_ether("0.1").unwrap());
    assert_eq!(tx.gas_limit, U256::from_u64(1_500_000));
    assert_eq!(tx.gas_price, U256::from_u64(200_000_000));
    // minOut = 1000e18 * 9500/10000 = 950e18
    let expected_data = richer_engine::traders::abi::encode_swap_exact_input(
        BNB_ADDRESS,
        TOK,
        &parse_ether("0.1").unwrap(),
        &parse_units("950", 18).unwrap(),
        &[],
    )
    .unwrap();
    assert_eq!(hex_encode_0x(&tx.data), hex_encode_0x(&expected_data));
    assert!(tx.data.starts_with(&[0xef, 0x7e, 0xc2, 0xe7]));
    let msgs = h.logger.messages();
    assert!(msgs.contains(&format!("准备通过 Flap Portal 购买: {} 金额 0.1 BNB", TOK)));
    assert!(msgs.iter().any(|m| m == "[预成交校验通过] ratio=1.000000 报价到手=1000.00000000（minOutRatio=0.5）"), "{:?}", msgs);
    assert!(msgs.contains(&"执行 swapExactInput: BNB→token value=0.1 minOut=950.0".to_string()));
    assert!(msgs.iter().any(|m| m == "✅ 购买成功 | 区块 333 实得 970.0"), "{:?}", msgs);
    for mark in ["traderBuyStartAt", "preludeDoneAt", "estimateDoneAt", "signStartAt", "nonceReadyAt", "signedAt", "broadcastAt", "broadcastResponseAt", "receiptAt"] {
        assert!(h.latency.get(TOK, mark).is_some(), "missing {}", mark);
    }

    // Blue frog anchor: expected 498800 < quote 551500.82, slip 5 → minOut = 473860e18
    let mut h2 = harness();
    let quote = parse_units("551500.82", 18).unwrap();
    set_direct_buy_mocks(&h2, quote, 0, before, after, None);
    let opts = TradeOptions {
        slippage_tolerance: Some(5.0),
        expected_token_out: AssertArg::Number(498800.0),
        ..Default::default()
    };
    let res = h2.trader.buy_token(TOK, &AmountInput::wei(parse_ether("0.1").unwrap()), &opts);
    assert!(res.success, "{:?}", res.error);
    let tx = &h2.factory.last_wallet().unwrap().signed()[0];
    let expected_data = richer_engine::traders::abi::encode_swap_exact_input(
        BNB_ADDRESS,
        TOK,
        &parse_ether("0.1").unwrap(),
        &parse_units("473860", 18).unwrap(),
        &[],
    )
    .unwrap();
    assert_eq!(hex_encode_0x(&tx.data), hex_encode_0x(&expected_data));
    let msgs = h2.logger.messages();
    assert!(msgs.contains(&"minOut 锚取较低者（quote 滞后块虚高防 revert）: quote=551500.82 expected=498800.0".to_string()), "{:?}", msgs);

    // default slippage 1% (9900/10000) when expected == quote
    let mut h3 = harness();
    let quote_eq = parse_units("1000", 18).unwrap();
    set_direct_buy_mocks(&h3, quote_eq, 0, before, after, None);
    let res = h3.trader.buy_token(TOK, &AmountInput::wei(parse_ether("0.1").unwrap()), &TradeOptions {
        expected_token_out: AssertArg::Number(1000.0),
        ..Default::default()
    });
    assert!(res.success);
    let tx = &h3.factory.last_wallet().unwrap().signed()[0];
    let expected_data = richer_engine::traders::abi::encode_swap_exact_input(
        BNB_ADDRESS, TOK, &parse_ether("0.1").unwrap(), &parse_units("990", 18).unwrap(), &[],
    ).unwrap();
    assert_eq!(hex_encode_0x(&tx.data), hex_encode_0x(&expected_data));

    // expectedTokenOut=498800 / quote 551500.82 margin: ratio passes? 551500.82/498800=1.105 > 0.5 yes
}

#[test]
fn flap_buy_preflight_tax_and_errors() {
    // high tax → preflightReject, no broadcast
    let mut h = harness();
    let before = parse_units("500", 18).unwrap();
    set_direct_buy_mocks(&h, parse_units("1000", 18).unwrap(), 301, before, before, None);
    let res = h.trader.buy_token(TOK, &AmountInput::wei(parse_ether("0.1").unwrap()), &TradeOptions {
        expected_token_out: AssertArg::Number(1000.0),
        ..Default::default()
    });
    assert!(!res.success);
    assert!(res.preflight_reject);
    assert_eq!(res.error.as_deref(), Some("高税代币拒绝买入（buyTax=301bps sellTax=0bps > 上限 300bps）: 0x1111111111111111111111111111111111111111"));
    assert_eq!(h.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);
    assert!(h.logger.messages().iter().any(|m| m.starts_with("❌ 高税代币拒绝买入")));

    // getTokenV8Safe failure → preflightReject
    let mut h2 = harness();
    let quote_sel = selector_hex("quoteExactInput((address,address,uint256))");
    let state_sel = selector_hex("getTokenV8Safe(address)");
    h2.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u64(1)),
        "0xdd62ed3e" => Ok(word_u256(&U256::max_value())),
        "0xfc847c2b" => Ok(word_u256(&parse_units("1000", 18).unwrap())),
        "0x62fafcca" => Err(RpcError::new("portal down")),
        _ => Ok(vec![]),
    }));
    let res = h2.trader.buy_token(TOK, &AmountInput::wei(parse_ether("0.1").unwrap()), &TradeOptions {
        expected_token_out: AssertArg::Number(1000.0),
        ..Default::default()
    });
    assert!(!res.success);
    assert!(res.preflight_reject);
    assert_eq!(res.error.as_deref(), Some("税率查询失败（getTokenV8Safe），拒绝买入: 0x1111111111111111111111111111111111111111 portal down"));
    assert_eq!(h2.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);

    // quote error (not 0x6a855977) → failure, no broadcast
    let mut h3 = harness();
    let _quote_sel3 = quote_sel.clone();
    let _state_sel3 = state_sel.clone();
    h3.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u64(1)),
        "0xdd62ed3e" => Ok(word_u256(&U256::max_value())),
        s if s == "0xfc847c2b" => Err(RpcError::new("execution reverted: graduated")),
        s if s == "0x62fafcca" => Ok(state_words(TOK, true, 0, 0)),
        _ => Ok(vec![]),
    }));
    let res = h3.trader.buy_token(TOK, &AmountInput::wei(parse_ether("0.1").unwrap()), &TradeOptions {
        expected_token_out: AssertArg::Number(1000.0),
        ..Default::default()
    });
    assert!(!res.success);
    assert!(!res.preflight_reject);
    assert_eq!(res.error.as_deref(), Some("execution reverted: graduated"));
    assert_eq!(h3.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);
    assert!(h3.logger.messages().iter().any(|m| m == "❌ 购买失败: execution reverted: graduated"));

    // invalid decimal amount for strict BigInt → failure
    let mut h4 = harness();
    let res = h4.trader.buy_token(TOK, &AmountInput::num(0.004), &TradeOptions::default());
    assert!(!res.success);
    assert_eq!(res.error.as_deref(), Some("Cannot convert 0.004 to a BigInt"));
    assert_eq!(h4.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);

    // missing expectedTokenOut → assertMinOut error inside failure
    let mut h5 = harness();
    set_direct_buy_mocks(&h5, parse_units("1000", 18).unwrap(), 0, parse_units("1", 18).unwrap(), parse_units("2", 18).unwrap(), None);
    let res = h5.trader.buy_token(TOK, &AmountInput::wei(parse_ether("0.1").unwrap()), &TradeOptions::default());
    assert!(!res.success);
    assert!(res.error.as_deref().unwrap().contains("flap buyToken 0x1111111111111111111111111111111111111111: 预期到手校验参数缺失(expectedOut)，拒绝执行"));
    assert_eq!(h5.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);
}

#[test]
fn flap_sell_direct_anchor_approve_and_gas_quirk() {
    // Direct sell with approve needed + L1 anchor + actual received 0.24
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(1_700_000_000_000.0));
    let factory = FakeWalletFactory::new(WALLET, 5);
    let mut h = h_with(rpc, clock, factory, json!({"network": {"rpcUrl": "http://rpc"}})).unwrap();
    let _quote_sel = selector_hex("quoteExactInput((address,address,uint256))");
    let try_allow_calls = Arc::new(AtomicUsize::new(0));
    let tac = try_allow_calls.clone();
    let tok_balance = parse_units("100", 18).unwrap();
    h.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u256(&tok_balance)),
        "0xdd62ed3e" => {
            let n = tac.fetch_add(1, Ordering::SeqCst);
            Ok(word_u64(if n == 0 { 0 } else { u64::MAX }))
        }
        "0xfc847c2b" => Ok(word_u256(&parse_ether("0.25").unwrap())),
        _ => Ok(vec![]),
    }));
    let hc = Arc::new(AtomicUsize::new(0));
    let hcc = hc.clone();
    h.rpc.set_broadcast(Box::new(move |_| {
        let n = hcc.fetch_add(1, Ordering::SeqCst);
        Ok(TxResponse { hash: if n == 0 { "0xfapp".into() } else { "0xfsell".into() } })
    }));
    let bnb_before = parse_ether("1").unwrap();
    let received = parse_ether("0.24").unwrap();
    let gas_used = 150_000u64;
    let gas_cost = U256::from_u64(1_000_000_000).checked_mul(&U256::from_u64(gas_used)).unwrap();
    let bnb_after = bnb_before.checked_add(&received).unwrap().checked_sub(&gas_cost).unwrap();
    let bn = Arc::new(AtomicUsize::new(0));
    let bnc = bn.clone();
    h.rpc.set_balance(Box::new(move |_| {
        let n = bnc.fetch_add(1, Ordering::SeqCst);
        Ok(if n == 0 { bnb_before } else { bnb_after })
    }));
    h.rpc.set_receipt(Box::new(move |hash| {
        Ok(Some(receipt_ok(hash, 55, if hash == "0xfapp" { 50_000 } else { gas_used }, 1_000_000_000)))
    }));
    let opts = TradeOptions {
        slippage_tolerance: Some(20.0),
        min_out_ratio: Some(0.5),
        expected_native_out: AssertArg::Number(0.2),
        max_gas_price: Some(10.0),
        ..Default::default()
    };
    let res = h.trader.sell_token(TOK, &AmountInput::wei(parse_units("100", 18).unwrap()), &opts);
    assert!(res.success, "{:?}", res.error);
    assert_eq!(res.transaction_hash.as_deref(), Some("0xfsell"));
    assert_eq!(res.amount_out.as_deref(), Some("100.0"));
    assert_eq!(res.actual_received.as_deref(), Some("0.24"));
    assert_eq!(res.gas_price.as_deref(), Some("1.0"));
    assert_eq!(res.method.as_deref(), Some("swapExactInput"));
    let signed = h.factory.last_wallet().unwrap().signed();
    assert_eq!(signed.len(), 2);
    let approve_expected = richer_engine::traders::abi::encode_approve(DEFAULT_PORTAL_ADDRESS, &U256::max_value()).unwrap();
    assert_eq!(hex_encode_0x(&signed[0].data), hex_encode_0x(&approve_expected));
    assert_eq!(signed[0].gas_limit, U256::from_u64(100_000));
    let sell_data = richer_engine::traders::abi::encode_swap_exact_input(
        TOK, BNB_ADDRESS, &parse_units("100", 18).unwrap(), &parse_units("0.2", 18).unwrap(), &[],
    ).unwrap();
    assert_eq!(hex_encode_0x(&signed[1].data), hex_encode_0x(&sell_data));
    assert_eq!(signed[1].to, DEFAULT_PORTAL_ADDRESS);
    assert_eq!(signed[1].gas_limit, U256::from_u64(1_500_000));
    let msgs = h.logger.messages();
    assert!(msgs.contains(&"授权 Portal 使用代币（MaxUint256 一次授权）...".to_string()));
    assert!(msgs.contains(&"✅ 授权完成".to_string()));
    assert!(msgs.iter().any(|m| m == "[预成交校验通过] ratio=1.250000 报价净得=0.25000000 BNB（minOutRatio=0.5）"), "{:?}", msgs);
    assert!(msgs.contains(&"执行 swapExactInput: token→BNB amount=100.0 minOut=0.2".to_string()));
    assert!(msgs.iter().any(|m| m == "✅ 卖出成功 | 区块 55 实收 0.24 BNB"), "{:?}", msgs);
    for mark in ["traderSellStartAt", "preludeDoneAt", "allowanceDoneAt", "estimateDoneAt", "signStartAt", "nonceReadyAt", "signedAt", "broadcastAt", "broadcastResponseAt", "receiptAt"] {
        assert!(h.latency.get(TOK, mark).is_some(), "missing {}", mark);
    }

    // quote failure with anchor → fail-closed, no broadcast
    let rpc2 = FakeRpc::new();
    let mut h2 = h_with(rpc2, Arc::new(ManualLiveClock::new(1_700_000_000_000.0)), FakeWalletFactory::new(WALLET, 5), json!({"network": {"rpcUrl": "http://rpc"}})).unwrap();
    let qs = selector_hex("quoteExactInput((address,address,uint256))");
    let tb = parse_units("10", 18).unwrap();
    h2.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u256(&tb)),
        "0xdd62ed3e" => Ok(word_u256(&U256::max_value())),
        "0xfc847c2b" => Err(RpcError::new("graduated")),
        _ => Ok(vec![]),
    }));
    let res = h2.trader.sell_token(TOK, &AmountInput::wei(parse_units("1", 18).unwrap()), &TradeOptions {
        expected_native_out: AssertArg::Number(0.1),
        ..Default::default()
    });
    assert!(!res.success);
    assert_eq!(res.error.as_deref(), Some("quoteExactInput 失败（fail-closed 拒绝裸奔卖出）: graduated"));
    assert_eq!(h2.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);

    // quote failure without anchor → continues with minOut=1
    let rpc3 = FakeRpc::new();
    let mut h3 = h_with(rpc3, Arc::new(ManualLiveClock::new(1_700_000_000_000.0)), FakeWalletFactory::new(WALLET, 5), json!({"network": {"rpcUrl": "http://rpc"}})).unwrap();
    let _qs3 = qs.clone();
    let tb3 = parse_units("10", 18).unwrap();
    h3.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u256(&tb3)),
        "0xdd62ed3e" => Ok(word_u256(&U256::max_value())),
        "0xfc847c2b" => Err(RpcError::new("no quote")),
        _ => Ok(vec![]),
    }));
    h3.rpc.set_broadcast(Box::new(|_| Ok(TxResponse { hash: "0xnq".into() })));
    h3.rpc.set_receipt(Box::new(|h| Ok(Some(receipt_ok(h, 1, 1000, 1_000_000_000)))));
    h3.rpc.set_balance(Box::new(|_| Ok(parse_ether("2").unwrap())));
    let res = h3.trader.sell_token(TOK, &AmountInput::wei(parse_units("1", 18).unwrap()), &TradeOptions::default());
    assert!(res.success, "{:?}", res.error);
    let data = richer_engine::traders::abi::encode_swap_exact_input(TOK, BNB_ADDRESS, &parse_units("1", 18).unwrap(), &U256::ONE, &[]).unwrap();
    assert_eq!(hex_encode_0x(&h3.factory.last_wallet().unwrap().signed()[0].data), hex_encode_0x(&data));

    // gasCost quirk: balance read returns before (budget exhausted) → actualReceived = gasCost
    let rpc4 = FakeRpc::new();
    let mut h4 = h_with(rpc4, Arc::new(ManualLiveClock::new(1_700_000_000_000.0)), FakeWalletFactory::new(WALLET, 5), json!({"network": {"rpcUrl": "http://rpc"}})).unwrap();
    h4.trader.base.balance_settle_retry_ms = Some(0.0);
    let _qs4 = qs.clone();
    let tb4 = parse_units("10", 18).unwrap();
    h4.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u256(&tb4)),
        "0xdd62ed3e" => Ok(word_u256(&U256::max_value())),
        "0xfc847c2b" => Ok(word_u256(&parse_ether("0.25").unwrap())),
        _ => Ok(vec![]),
    }));
    h4.rpc.set_broadcast(Box::new(|_| Ok(TxResponse { hash: "0xquirk".into() })));
    h4.rpc.set_receipt(Box::new(move |h| {
        Ok(Some(TxReceipt { gas_price: Some(U256::from_u64(1_000_000_000)), ..receipt_ok(h, 2, 150_000, 1) }))
    }));
    h4.rpc.set_balance(Box::new(|_| Ok(parse_ether("1").unwrap())));
    let res = h4.trader.sell_token(TOK, &AmountInput::wei(parse_units("1", 18).unwrap()), &TradeOptions::default());
    assert!(res.success, "{:?}", res.error);
    assert_eq!(res.actual_received.as_deref(), Some("0.00015")); // gasCost = 150000 gwei = 0.00015 BNB
    assert!(h4.logger.messages().iter().any(|m| m.contains("重读仍无效（after=1000000000000000000）")));

    // clamp + zero balance
    let rpc5 = FakeRpc::new();
    let mut h5 = h_with(rpc5, Arc::new(ManualLiveClock::new(0.0)), FakeWalletFactory::new(WALLET, 5), json!({"network": {"rpcUrl": "http://rpc"}})).unwrap();
    let _qs5 = qs.clone();
    h5.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u256(&parse_units("0.5", 18).unwrap())),
        "0xdd62ed3e" => Ok(word_u256(&U256::max_value())),
        "0xfc847c2b" => Ok(word_u256(&parse_ether("0.25").unwrap())),
        _ => Ok(vec![]),
    }));
    h5.rpc.set_broadcast(Box::new(|_| Ok(TxResponse { hash: "0xc".into() })));
    h5.rpc.set_receipt(Box::new(|h| Ok(Some(receipt_ok(h, 1, 1, 1)))));
    h5.rpc.set_balance(Box::new(|_| Ok(parse_ether("1").unwrap())));
    let res = h5.trader.sell_token(TOK, &AmountInput::wei(parse_units("1", 18).unwrap()), &TradeOptions::default());
    assert!(res.success);
    assert_eq!(res.amount_out.as_deref(), Some("0.5"));
    assert!(h5.logger.messages().iter().any(|m| m == "⚠️ 卖出数量超过余额，钳制为余额 | 请求 1.0 余额 0.5"));
    let rpc6 = FakeRpc::new();
    let mut h6 = h_with(rpc6, Arc::new(ManualLiveClock::new(0.0)), FakeWalletFactory::new(WALLET, 5), json!({"network": {"rpcUrl": "http://rpc"}})).unwrap();
    h6.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u64(0)),
        _ => Ok(vec![]),
    }));
    let res = h6.trader.sell_token(TOK, &AmountInput::wei(parse_units("1", 18).unwrap()), &TradeOptions::default());
    assert!(!res.success);
    assert_eq!(res.error.as_deref(), Some("卖出数量钳制后为 0（链上无余额）"));
}

#[test]
fn flap_convert_buy_two_stage_t425_and_failure() {
    let mut h = harness();
    let _quote_sel = selector_hex("quoteExactInput((address,address,uint256))");
    let _state_sel = selector_hex("getTokenV8Safe(address)");
    let _amounts_sel = selector_hex("getAmountsOut(uint256,address[])");
    let token_before = U256::ZERO;
    let token_after = parse_units("500", 18).unwrap();
    let predicted_quote_out = parse_units("0.0416", 18).unwrap();
    let quote_received = parse_units("0.0416", 18).unwrap();
    let predicted_token_out = parse_units("480", 18).unwrap();
    let quote_calls = Arc::new(AtomicUsize::new(0));
    let qc = quote_calls.clone();
    let token_bal_calls = Arc::new(AtomicUsize::new(0));
    let tc = token_bal_calls.clone();
    let ltc_bal_calls = Arc::new(AtomicUsize::new(0));
    let lc = ltc_bal_calls.clone();
    let portal_addr = DEFAULT_PORTAL_ADDRESS.to_string();
    let ltc_addr = LTC.to_string();
    let tok_addr = TOK.to_string();
    h.rpc.set_call(Box::new(move |to, data| {
        let sel = sel_of(data);
        if sel == "0x313ce567" {
            return Ok(word_u64(18));
        }
        if sel == "0x70a08231" {
            if to.eq_ignore_ascii_case(&tok_addr) {
                let n = tc.fetch_add(1, Ordering::SeqCst);
                return Ok(word_u256(if n == 0 { &token_before } else { &token_after }));
            }
            if to.eq_ignore_ascii_case(&ltc_addr) {
                let n = lc.fetch_add(1, Ordering::SeqCst);
                return Ok(word_u256(if n == 0 { &U256::ZERO } else { &quote_received }));
            }
        }
        if sel == "0xdd62ed3e" {
            // quote token (LTC) → portal allowance 0 (approve needed); TOK → portal Max
            if to.eq_ignore_ascii_case(&ltc_addr) {
                return Ok(word_u64(0));
            }
            return Ok(word_u256(&U256::max_value()));
        }
        if sel == "0x62fafcca" {
            return Ok(state_words(&ltc_addr, false, 0, 0));
        }
        if sel == "0xd06ca61f" {
            // return [amountIn, predictedQuoteOut]
            let mut out = encode_words(&[word_u64(32), word_u64(2)]);
            out.extend_from_slice(&word_u256(&predicted_quote_out));
            out.extend_from_slice(&word_u256(&predicted_quote_out));
            return Ok(out);
        }
        if sel == "0xfc847c2b" {
            let n = qc.fetch_add(1, Ordering::SeqCst);
            if n == 0 {
                // BNB→token: NativeToQuoteSwapNotSupported (nested shape)
                return Err(RpcError {
                    message: "execution reverted".into(),
                    info_error_data: Some("0x6a855977".into()),
                    ..Default::default()
                });
            }
            return Ok(word_u256(&predicted_token_out));
        }
        let _ = &portal_addr;
        Ok(vec![])
    }));
    let hash_c = Arc::new(AtomicUsize::new(0));
    let hc = hash_c.clone();
    h.rpc.set_broadcast(Box::new(move |_| {
        let n = hc.fetch_add(1, Ordering::SeqCst);
        let h = match n { 0 => "0xapprove", 1 => "0xrouterBuy", _ => "0xportalBuy" };
        Ok(TxResponse { hash: h.into() })
    }));
    h.rpc.set_receipt(Box::new(|hash| {
        let (gas, gas_price) = match hash {
            "0xrouterBuy" => (200_000u64, 1_000_000_000u64),
            "0xportalBuy" => (120_000u64, 1_000_000_000u64),
            _ => (50_000u64, 1_000_000_000u64),
        };
        Ok(Some(receipt_ok(hash, 777, gas, gas_price)))
    }));
    let opts = TradeOptions {
        slippage_tolerance: Some(20.0),
        min_out_ratio: Some(0.5),
        expected_token_out: AssertArg::Number(480.0),
        max_gas_price: Some(10.0),
        ..Default::default()
    };
    let res = h.trader.buy_token(TOK, &AmountInput::wei(parse_ether("0.004").unwrap()), &opts);
    assert!(res.success, "{:?}", res.error);
    assert_eq!(res.transaction_hash.as_deref(), Some("0xportalBuy"));
    assert_eq!(res.block_number, Some(777));
    assert_eq!(res.gas_used.as_deref(), Some("320000"));
    assert_eq!(res.gas_price.as_deref(), Some("1.0"));
    assert_eq!(res.amount_in.as_deref(), Some("0.004"));
    assert_eq!(res.actual_amount_out.as_deref(), Some("500.0"));
    assert_eq!(res.expected_amount.as_deref(), Some("480.0"));
    assert_eq!(res.method.as_deref(), Some("swapExactInput(PCS quote conversion)"));
    assert_eq!(res.quote_token.as_deref(), Some(LTC));
    let th = res.tx_hashes.as_ref().unwrap();
    assert_eq!(th.get("pcsSwap").map(|s| s.as_str()), Some("0xrouterBuy"));
    assert_eq!(th.get("portalSwap").map(|s| s.as_str()), Some("0xportalBuy"));

    let signed = h.factory.last_wallet().unwrap().signed();
    assert_eq!(signed.len(), 3);
    // 1) approve quote→Portal MaxUint256
    let approve_q = richer_engine::traders::abi::encode_approve(DEFAULT_PORTAL_ADDRESS, &U256::max_value()).unwrap();
    assert_eq!(signed[0].to, LTC);
    assert_eq!(hex_encode_0x(&signed[0].data), hex_encode_0x(&approve_q));
    // 2) PCS BNB→quote: minOut = 0.0416 * 8000/10000 = 0.03328; path [WBNB, LTC]; deadline now+300
    let pcs_min = parse_units("0.03328", 18).unwrap();
    let deadline = U256::from_u64(1_700_000_300);
    let pcs_buy_data = richer_engine::traders::abi::encode_swap_exact_eth_for_tokens_supporting(
        &pcs_min,
        &[WBNB_ADDRESS.to_string(), LTC.to_string()],
        WALLET,
        &deadline,
    )
    .unwrap();
    assert_eq!(signed[1].to, PCS_V2_ROUTER);
    assert_eq!(signed[1].value, parse_ether("0.004").unwrap());
    assert_eq!(hex_encode_0x(&signed[1].data), hex_encode_0x(&pcs_buy_data));
    assert_eq!(signed[1].gas_limit, U256::from_u64(300_000));
    // 3) Portal quote→token: minOut 480*8000/10000=384, input 0.0416
    let portal_swap_data = richer_engine::traders::abi::encode_swap_exact_input(
        LTC,
        TOK,
        &quote_received,
        &parse_units("384", 18).unwrap(),
        &[],
    )
    .unwrap();
    assert_eq!(signed[2].to, DEFAULT_PORTAL_ADDRESS);
    assert_eq!(signed[2].value, U256::ZERO);
    assert_eq!(hex_encode_0x(&signed[2].data), hex_encode_0x(&portal_swap_data));
    assert_eq!(signed[2].gas_limit, U256::from_u64(1_500_000));

    let msgs = h.logger.messages();
    assert!(msgs.contains(&format!("非 BNB 计价盘（{}）nativeToQuoteSwap 未启用 → 走 PCS V2 换算: BNB→quote→token", LTC)));
    assert!(msgs.contains(&"授权 quote→Portal（MaxUint256 一次授权）: 0x33333333… → 0xe2cE6ab8…".to_string()));
    assert!(msgs.contains(&"✅ 授权完成（quote→Portal）".to_string()));
    assert!(msgs.contains(&"执行 PCS 换算: BNB→quote value=0.004 minOut=0.03328".to_string()));
    assert!(msgs.contains(&"执行 swapExactInput: quote→token input=0.0416 minOut=384.0".to_string()));
    assert!(msgs.iter().any(|m| m == "✅ 购买成功（quote 换算）| 区块 777 实得 500.0"), "{:?}", msgs);

    // Rebuild h2 with fresh counters for deterministic quote sequencing
    let mut h2 = harness();
    let qc2 = Arc::new(AtomicUsize::new(0));
    let qc2c = qc2.clone();
    let ltc2_calls = Arc::new(AtomicUsize::new(0));
    let ltc2c = ltc2_calls.clone();
    h2.rpc.set_call(Box::new(move |to, data| {
        let sel = sel_of(data);
        if sel == "0x313ce567" { return Ok(word_u64(18)); }
        if sel == "0x70a08231" {
            if to.eq_ignore_ascii_case(TOK) { return Ok(word_u64(0)); }
            if to.eq_ignore_ascii_case(LTC) {
                let n = ltc2c.fetch_add(1, Ordering::SeqCst);
                return Ok(word_u256(&if n == 0 { U256::ZERO } else { parse_units("0.0416", 18).unwrap() }));
            }
        }
        if sel == "0xdd62ed3e" { return Ok(word_u256(&U256::max_value())); }
        if sel == "0x62fafcca" { return Ok(state_words(LTC, false, 0, 0)); }
        if sel == "0xd06ca61f" {
            let mut out = encode_words(&[word_u64(32), word_u64(2)]);
            out.extend_from_slice(&word_u256(&U256::from_u64(1)));
            out.extend_from_slice(&word_u256(&parse_units("0.0416", 18).unwrap()));
            return Ok(out);
        }
        if sel == "0xfc847c2b" {
            let n = qc2c.fetch_add(1, Ordering::SeqCst);
            if n == 0 {
                return Err(RpcError { message: "reverted".into(), revert_data: Some("0x6a855977".into()), ..Default::default() });
            }
            if n == 1 {
                return Ok(word_u256(&predicted_token_out));
            }
            return Ok(word_u64(0)); // second quote (after PCS) = 0 → step2 failure
        }
        Ok(vec![])
    }));
    h2.rpc.set_broadcast(Box::new(|_| Ok(TxResponse { hash: "0xpcs".into() })));
    h2.rpc.set_receipt(Box::new(|h| Ok(Some(receipt_ok(h, 1, 200_000, 1_000_000_000)))));
    let res = h2.trader.buy_token(TOK, &AmountInput::wei(parse_ether("0.004").unwrap()), &opts);
    assert!(!res.success);
    let err = res.error.unwrap();
    assert!(err.starts_with("买入换算第 2 段失败（PCS 已换得 0.0416 0x3333333333333333333333333333333333333333 留存钱包）: Portal quote→token 报价为 0"), "{}", err);
    assert_eq!(h2.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 1); // only PCS swap (approve skipped Max)
}

#[test]
fn flap_convert_sell_two_stage_t425_and_failure() {
    let mut h = harness();
    let _quote_sel = selector_hex("quoteExactInput((address,address,uint256))");
    let _state_sel = selector_hex("getTokenV8Safe(address)");
    let _amounts_sel = selector_hex("getAmountsOut(uint256,address[])");
    let tok_balance = parse_units("100", 18).unwrap();
    let quote_out_quote = parse_units("0.0416", 18).unwrap();
    // Portal token→quote: quoteOutQuote = 0.0416; quote received after = 0.0415
    let quote_received = parse_units("0.0415", 18).unwrap();
    let pcs_bnb_out = parse_units("0.00388", 18).unwrap();
    let allow_calls = Arc::new(AtomicUsize::new(0));
    let ac = allow_calls.clone();
    let ltc_allow = Arc::new(AtomicUsize::new(0));
    let lac = ltc_allow.clone();
    let ltc_bal = Arc::new(AtomicUsize::new(0));
    let lbc = ltc_bal.clone();
    let amounts_calls = Arc::new(AtomicUsize::new(0));
    let amc = amounts_calls.clone();
    let ltc_addr = LTC.to_string();
    let tok_addr = TOK.to_string();
    h.rpc.set_call(Box::new(move |to, data| {
        let sel = sel_of(data);
        if sel == "0x313ce567" { return Ok(word_u64(18)); }
        if sel == "0x70a08231" {
            if to.eq_ignore_ascii_case(&tok_addr) { return Ok(word_u256(&tok_balance)); }
            if to.eq_ignore_ascii_case(&ltc_addr) {
                let n = lbc.fetch_add(1, Ordering::SeqCst);
                return Ok(word_u256(if n == 0 { &U256::ZERO } else { &quote_received }));
            }
        }
        if sel == "0xdd62ed3e" {
            let n = ac.fetch_add(1, Ordering::SeqCst);
            let _ = n;
            if to.eq_ignore_ascii_case(&ltc_addr) {
                lac.fetch_add(1, Ordering::SeqCst);
                return Ok(word_u64(0)); // quote→PCS router needs approve
            }
            return Ok(word_u256(&U256::max_value())); // token→portal Max
        }
        if sel == "0x62fafcca" { return Ok(state_words(&ltc_addr, false, 0, 0)); }
        if sel == "0xd06ca61f" {
            let n = amc.fetch_add(1, Ordering::SeqCst);
            let v = if n == 0 { pcs_bnb_out } else { pcs_bnb_out };
            let mut out = encode_words(&[word_u64(32), word_u64(2)]);
            out.extend_from_slice(&word_u256(&U256::from_u64(1)));
            out.extend_from_slice(&word_u256(&v));
            return Ok(out);
        }
        if sel == "0xfc847c2b" {
            // sell path quotes: direct BNB output (last word zero) → revert 0x6a855977;
            // quote domain (LTC output) → quote_out_quote
            let output_word = data.get(4 + 32..4 + 64).unwrap_or(&[]);
            let is_bnb = output_word.iter().all(|b| *b == 0);
            if is_bnb {
                return Err(RpcError { message: "reverted".into(), data: Some("0x6a855977".into()), ..Default::default() });
            }
            return Ok(word_u256(&quote_out_quote));
        }
        Ok(vec![])
    }));
    let hc = Arc::new(AtomicUsize::new(0));
    let hcc = hc.clone();
    h.rpc.set_broadcast(Box::new(move |_| {
        let n = hcc.fetch_add(1, Ordering::SeqCst);
        let h = match n { 0 => "0xappq", 1 => "0xportalSell", _ => "0xpcsSell" };
        Ok(TxResponse { hash: h.into() })
    }));
    h.rpc.set_receipt(Box::new(|hash| {
        let gas = if hash == "0xportalSell" { 100_000 } else if hash == "0xpcsSell" { 100_000 } else { 50_000 };
        Ok(Some(receipt_ok(hash, 888, gas, 1_000_000_000)))
    }));
    let bnb_before = parse_ether("1").unwrap();
    let gas_two = U256::from_u64(1_000_000_000).checked_mul(&U256::from_u64(200_000)).unwrap();
    let received_bnb = parse_ether("0.003").unwrap();
    let bnb_after = bnb_before.checked_add(&received_bnb).unwrap().checked_sub(&gas_two).unwrap();
    let bn = Arc::new(AtomicUsize::new(0));
    let bnc = bn.clone();
    h.rpc.set_balance(Box::new(move |_| {
        let n = bnc.fetch_add(1, Ordering::SeqCst);
        Ok(if n < 2 { bnb_before } else { bnb_after })
    }));
    let opts = TradeOptions {
        slippage_tolerance: Some(20.0),
        min_out_ratio: Some(0.5),
        expected_native_out: AssertArg::Number(0.003),
        max_gas_price: Some(10.0),
        ..Default::default()
    };
    let res = h.trader.sell_token(TOK, &AmountInput::wei(parse_units("100", 18).unwrap()), &opts);
    assert!(res.success, "{:?}", res.error);
    assert_eq!(res.transaction_hash.as_deref(), Some("0xpcsSell"));
    assert_eq!(res.block_number, Some(888));
    assert_eq!(res.gas_used.as_deref(), Some("200000"));
    assert_eq!(res.actual_received.as_deref(), Some("0.003"));
    assert_eq!(res.method.as_deref(), Some("swapExactInput(PCS quote conversion)"));
    assert_eq!(res.quote_token.as_deref(), Some(LTC));
    let th = res.tx_hashes.as_ref().unwrap();
    assert_eq!(th.get("portalSell").map(|s| s.as_str()), Some("0xportalSell"));
    assert_eq!(th.get("pcsSwap").map(|s| s.as_str()), Some("0xpcsSell"));

    let signed = h.factory.last_wallet().unwrap().signed();
    assert_eq!(signed.len(), 3);
    // 1) approve quote→PCS Router
    let approve_q = richer_engine::traders::abi::encode_approve(PCS_V2_ROUTER, &U256::max_value()).unwrap();
    assert_eq!(signed[0].to, LTC);
    assert_eq!(hex_encode_0x(&signed[0].data), hex_encode_0x(&approve_q));
    // 2) Portal token→quote: minOut = 0.0416*8000/10000=0.03328
    let portal_sell = richer_engine::traders::abi::encode_swap_exact_input(
        TOK,
        LTC,
        &parse_units("100", 18).unwrap(),
        &parse_units("0.03328", 18).unwrap(),
        &[],
    )
    .unwrap();
    assert_eq!(signed[1].to, DEFAULT_PORTAL_ADDRESS);
    assert_eq!(hex_encode_0x(&signed[1].data), hex_encode_0x(&portal_sell));
    // 3) PCS quote→BNB: minOut = 0.00388*8000/10000 = 0.003104; path [LTC, WBNB]
    let pcs_sell = richer_engine::traders::abi::encode_swap_exact_tokens_for_eth_supporting(
        &quote_received,
        &parse_units("0.003104", 18).unwrap(),
        &[LTC.to_string(), WBNB_ADDRESS.to_string()],
        WALLET,
        &U256::from_u64(1_700_000_300),
    )
    .unwrap();
    assert_eq!(signed[2].to, PCS_V2_ROUTER);
    assert_eq!(hex_encode_0x(&signed[2].data), hex_encode_0x(&pcs_sell));
    assert_eq!(signed[2].gas_limit, U256::from_u64(300_000));

    let msgs = h.logger.messages();
    assert!(msgs.contains(&format!("非 BNB 计价盘（{}）nativeToQuoteSwap 未启用 → 走 quote 域卖出 + PCS 换算: token→quote→BNB", LTC)));
    assert!(msgs.contains(&"授权 quote→PCS（MaxUint256 一次授权）: 0x33333333… → 0x10ED43C7…".to_string()));
    assert!(msgs.contains(&"执行 swapExactInput: token→quote amount=100.0 minOut=0.03328".to_string()));
    assert!(msgs.contains(&"执行 PCS 换算: quote→BNB amount=0.0415 minOut=0.003104".to_string()));
    assert!(msgs.iter().any(|m| m == "✅ 卖出成功（quote 换算）| 区块 888 实收 0.003 BNB"), "{:?}", msgs);

    // Step-2 failure: PCS getAmountsOut second call returns 0
    let mut h2 = harness();
    let amounts_calls2 = Arc::new(AtomicUsize::new(0));
    let amc2 = amounts_calls2.clone();
    let ltc2_bal = Arc::new(AtomicUsize::new(0));
    let ltc2b = ltc2_bal.clone();
    h2.rpc.set_call(Box::new(move |to, data| {
        let sel = sel_of(data);
        if sel == "0x313ce567" { return Ok(word_u64(18)); }
        if sel == "0x70a08231" {
            if to.eq_ignore_ascii_case(TOK) { return Ok(word_u256(&tok_balance)); }
            let n = ltc2b.fetch_add(1, Ordering::SeqCst);
            return Ok(word_u256(&if n == 0 { U256::ZERO } else { parse_units("0.0415", 18).unwrap() }));
        }
        if sel == "0xdd62ed3e" { return Ok(word_u256(&U256::max_value())); }
        if sel == "0x62fafcca" { return Ok(state_words(LTC, false, 0, 0)); }
        if sel == "0xd06ca61f" {
            let n = amc2.fetch_add(1, Ordering::SeqCst);
            let v = if n == 0 { pcs_bnb_out } else { U256::ZERO };
            let mut out = encode_words(&[word_u64(32), word_u64(2)]);
            out.extend_from_slice(&word_u256(&U256::from_u64(1)));
            out.extend_from_slice(&word_u256(&v));
            return Ok(out);
        }
        if sel == "0xfc847c2b" {
            let output_word = data.get(4 + 32..4 + 64).unwrap_or(&[]);
            if output_word.iter().all(|b| *b == 0) {
                return Err(RpcError { message: "reverted".into(), data: Some("0x6a855977".into()), ..Default::default() });
            }
            return Ok(word_u256(&quote_out_quote));
        }
        Ok(vec![])
    }));
    h2.rpc.set_broadcast(Box::new(|_| Ok(TxResponse { hash: "0xp".into() })));
    h2.rpc.set_receipt(Box::new(|h| Ok(Some(receipt_ok(h, 1, 100_000, 1_000_000_000)))));
    h2.rpc.set_balance(Box::new(|_| Ok(parse_ether("1").unwrap())));
    let res = h2.trader.sell_token(TOK, &AmountInput::wei(parse_units("100", 18).unwrap()), &TradeOptions {
        expected_native_out: AssertArg::Number(0.003),
        ..Default::default()
    });
    assert!(!res.success);
    let err = res.error.unwrap();
    assert!(err.starts_with("卖出换算第 2 段失败（Portal 已卖出，钱包留存 0.0415 0x3333333333333333333333333333333333333333 未换回 BNB）: PCS 路由无有效报价"), "{}", err);
    assert_eq!(h2.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 1); // only portal sell tx
}

#[test]
fn flap_helpers_price_liquidity_and_quote_error_shapes() {
    // nested revert data candidates (4 shapes + message)
    let e1 = RpcError { data: Some("0x6a855977".into()), ..Default::default() };
    assert!(e1.is_native_to_quote_swap_not_supported());
    let e2 = RpcError { inner_error_data: Some("abc 0x6A855977".into()), ..Default::default() };
    assert!(e2.is_native_to_quote_swap_not_supported());
    let e3 = RpcError { info_error_data: Some("0x6a855977".into()), ..Default::default() };
    assert!(e3.is_native_to_quote_swap_not_supported());
    let e4 = RpcError { revert_data: Some("0x6a855977".into()), ..Default::default() };
    assert!(e4.is_native_to_quote_swap_not_supported());
    let e5 = RpcError::new("execution reverted: 0x6a855977");
    assert!(e5.is_native_to_quote_swap_not_supported());
    assert!(!RpcError::new("execution reverted").is_native_to_quote_swap_not_supported());

    // checkLiquidity + getTokenPrice
    let rpc = FakeRpc::new();
    let h = h_with(rpc, Arc::new(ManualLiveClock::new(0.0)), FakeWalletFactory::new(WALLET, 5), json!({"network": {"rpcUrl": "http://rpc"}})).unwrap();
    let qs = selector_hex("quoteExactInput((address,address,uint256))");
    let calls = Arc::new(AtomicUsize::new(0));
    let cc = calls.clone();
    h.rpc.set_call(Box::new(move |_, data| {
        if sel_of(data) == qs {
            let n = cc.fetch_add(1, Ordering::SeqCst);
            return Ok(word_u256(&if n == 0 { parse_units("500", 18).unwrap() } else { parse_units("0.5", 18).unwrap() }));
        }
        Ok(vec![])
    }));
    let liq = h.trader.check_liquidity(TOK, &AmountInput::num(0.1), false);
    assert_eq!(liq["hasLiquidity"], true);
    assert_eq!(liq["message"], "Flap Portal 内盘报价可用");
    assert_eq!(liq["estimatedAmountOut"], "500.0");
    // getTokenPrice: formatEther(BigInt(1e18) / quoteOut(0.5e18)) = formatEther(2n)
    let price = h.trader.get_token_price(TOK);
    assert_eq!(price, "0.000000000000000002");
    let _ = to_checksum_address;
}


#[test]
fn flap_get_info_default_and_explicit_empty_description() {
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(0.0));
    let h_default = h_with(
        rpc.clone(),
        clock.clone(),
        FakeWalletFactory::new(WALLET, 5),
        json!({}),
    )
    .unwrap();
    assert_eq!(
        h_default.trader.get_info()["description"],
        "Flap.sh Portal swapExactInput - BSC 内盘直连交易"
    );
    let h_empty = h_with(
        rpc,
        clock,
        FakeWalletFactory::new(WALLET, 5),
        json!({"description": ""}),
    )
    .unwrap();
    assert_eq!(
        h_empty.trader.get_info()["description"],
        "Flap.sh Portal 内盘直连交易器（swapExactInput）"
    );
}
