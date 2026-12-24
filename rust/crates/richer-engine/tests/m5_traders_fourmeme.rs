//! M5 FourMemeDirectTrader tests (traders-live §4.4): normal buy/sell flows,
//! ABI calldata, 6-decimal truncation, L1 guard, DIV-M5-LIVE-001 single-send.

#[path = "m5_traders_common/mod.rs"]
mod common;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use common::*;
use richer_engine::r#abstract::live::adapters::{
    ChainRpc, LiveClock, ManualLiveClock, PureAddressCodec, RecordingLatencySink,
    RecordingLiveLogger, RpcError, TxReceipt, TxResponse,
};
use richer_engine::traders::fourmeme::{
    FourMemeDirectTrader, HELPER_ADDRESS, V1_PLATFORM_ADDRESS, V2_PLATFORM_ADDRESS,
};
use richer_engine::traders::pre_trade_check::AssertArg;
use richer_engine::traders::uint::{format_units, parse_ether, parse_units, U256};
use richer_engine::traders::util::{hex_encode_0x, selector_hex};
use richer_engine::traders::{AmountInput, TradeOptions, TraderDeps};
use richer_engine::traits::LogLevel;
use serde_json::json;

const TOK: &str = "0x1111111111111111111111111111111111111111";
const WALLET: &str = "0x1111111111111111111111111111111111111111";
const PK: &str = "0x1111111111111111111111111111111111111111111111111111111111111111";
const ZERO: &str = "0x0000000000000000000000000000000000000000";

struct Harness {
    trader: FourMemeDirectTrader,
    rpc: Arc<FakeRpc>,
    clock: Arc<ManualLiveClock>,
    logger: Arc<RecordingLiveLogger>,
    latency: Arc<RecordingLatencySink>,
    factory: Arc<FakeWalletFactory>,
}

fn harness_with(rpc: Arc<FakeRpc>, clock: Arc<ManualLiveClock>, factory: Arc<FakeWalletFactory>) -> Harness {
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
    let mut trader = FourMemeDirectTrader::new(&json!({"network": {"rpcUrl": "http://rpc"}}), deps);
    trader.set_wallet(PK).unwrap();
    logger.take_logs_dummy();
    Harness { trader, rpc, clock, logger, latency, factory }
}

fn harness() -> Harness {
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(1_700_000_000_000.0));
    let factory = FakeWalletFactory::new(WALLET, 5);
    harness_with(rpc, clock, factory)
}

trait DummyLogs {
    fn take_logs_dummy(&self);
}
impl DummyLogs for Arc<RecordingLiveLogger> {
    fn take_logs_dummy(&self) {}
}

fn encode_result_words(words: &[Vec<u8>]) -> Vec<u8> {
    encode_words(words)
}

fn encode_string_result(s: &str) -> Vec<u8> {
    let mut data = s.as_bytes().to_vec();
    let pad = (32 - (data.len() % 32)) % 32;
    for _ in 0..pad {
        data.push(0);
    }
    let mut out = encode_words(&[word_u64(32), word_u64(s.len() as u64)]);
    out.extend_from_slice(&data);
    out
}

fn try_buy_words(amount_out: U256, msg_value: U256) -> Vec<u8> {
    encode_result_words(&[
        word_addr(V2_PLATFORM_ADDRESS),
        word_addr(ZERO),
        word_u256(&amount_out),
        word_u256(&parse_ether("0.1").unwrap()),
        word_u256(&parse_ether("0.001").unwrap()),
        word_u256(&msg_value),
        word_u256(&msg_value),
        word_u256(&msg_value),
    ])
}

fn try_sell_words(funds: U256, fee: U256, tm: &str) -> Vec<u8> {
    encode_result_words(&[
        word_addr(tm),
        word_addr(ZERO),
        word_u256(&funds),
        word_u256(&fee),
    ])
}

fn set_buy_mocks(h: &Harness, quote_out: U256, msg_value: U256, bal_before: U256, bal_after: U256) {
    let try_buy_sel = selector_hex("tryBuy(address,uint256,uint256)");
    let bal_calls = Arc::new(AtomicUsize::new(0));
    let bc = bal_calls.clone();
    let qo = quote_out;
    let mv = msg_value;
    let bb = bal_before;
    let ba = bal_after;
    h.rpc.set_call(Box::new(move |_to, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => {
            let n = bc.fetch_add(1, Ordering::SeqCst);
            Ok(word_u256(if n == 0 { &bb } else { &ba }))
        }
        "0xdd62ed3e" => Ok(word_u256(&U256::max_value())),
        s if s == try_buy_sel => Ok(try_buy_words(qo, mv)),
        other => panic!("unexpected call to {} data={}", _to, other),
    }));
    let hash_counter = Arc::new(AtomicUsize::new(0));
    let hc = hash_counter.clone();
    h.rpc.set_broadcast(Box::new(move |_| {
        let n = hc.fetch_add(1, Ordering::SeqCst);
        Ok(TxResponse { hash: format!("0xbuy{}", n) })
    }));
    h.rpc.set_receipt(Box::new(|h| {
        Ok(Some(TxReceipt { gas_price: None, ..receipt_ok(h, 123, 21_000, 1_000_000_000) }))
    }));
}

#[test]
fn fourmeme_buy_normal_path_calldata_and_balance_diff() {
    let mut h = harness();
    let quote_out = parse_units("1000", 18).unwrap();
    let msg_value = parse_ether("0.1").unwrap();
    let bal_before = parse_units("500", 18).unwrap();
    let bal_after = parse_units("1470", 18).unwrap(); // +970 (tax 30)
    set_buy_mocks(&h, quote_out, msg_value, bal_before, bal_after);

    let opts = TradeOptions {
        slippage_tolerance: Some(20.0),
        max_gas_price: Some(10.0),
        min_out_ratio: Some(0.5),
        expected_token_out: AssertArg::Number(1000.0),
        ..Default::default()
    };
    let res = h
        .trader
        .buy_token(TOK, &AmountInput::wei(parse_ether("0.1").unwrap()), &opts);
    assert!(res.success, "{:?}", res.error);
    assert_eq!(res.transaction_hash.as_deref(), Some("0xbuy0"));
    assert_eq!(res.block_number, Some(123));
    assert_eq!(res.gas_used.as_deref(), Some("21000"));
    assert_eq!(res.gas_price.as_deref(), Some("0.2"));
    assert_eq!(res.amount_in.as_deref(), Some("0.1"));
    assert_eq!(res.actual_amount_out.as_deref(), Some("970"));
    assert_eq!(res.expected_amount.as_deref(), Some("1000"));
    assert_eq!(res.protocol.as_deref(), Some("FourMeme TokenManager2"));
    assert_eq!(res.method.as_deref(), Some("buyTokenAMAP"));
    assert!(!res.preflight_reject);

    let wallet = h.factory.last_wallet().unwrap();
    let signed = wallet.signed();
    assert_eq!(signed.len(), 1);
    let tx = &signed[0];
    assert_eq!(tx.chain_id, 56);
    assert_eq!(tx.nonce, 5);
    assert_eq!(tx.to, V2_PLATFORM_ADDRESS);
    assert_eq!(tx.value, msg_value);
    assert_eq!(tx.gas_limit, U256::from_u64(600_000));
    assert_eq!(tx.gas_price, U256::from_u64(200_000_000));
    let expected_data = richer_engine::traders::abi::encode_buy_token_amap(
        TOK,
        &msg_value,
        &parse_units("800", 18).unwrap(),
    )
    .unwrap();
    assert_eq!(hex_encode_0x(&tx.data), hex_encode_0x(&expected_data));
    assert_eq!(h.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 1);
    // only buyTokenAMAP selector was encoded — no fallback selector
    assert!(tx.data.starts_with(&[0x87, 0xf2, 0x76, 0x55]));

    // logs
    let msgs = h.logger.messages();
    assert!(msgs.contains(&format!("准备通过 FourMeme TokenManager2 购买代币: {}", TOK)), "{:?}", msgs);
    assert!(msgs.contains(&"购买金额: 0.1 BNB".to_string()));
    assert!(msgs.iter().any(|m| m.starts_with("[预成交校验通过] ratio=1.000000 报价到手=1000.00000000（minOutRatio=0.5）")));
    assert!(msgs.iter().any(|m| m == &format!("使用 TokenManager2 合约: {}", V2_PLATFORM_ADDRESS)));
    assert!(msgs.contains(&"执行购买:".to_string()));
    assert!(msgs.contains(&"   预期获得: 1000 tokens".to_string()));
    assert!(msgs.contains(&"   最小获得: 800 tokens".to_string()));
    assert!(msgs.contains(&"   实际需发送: 0.1 BNB".to_string()));
    assert!(msgs.contains(&"交易已发送，哈希: 0xbuy0".to_string()));
    assert!(msgs.contains(&"等待交易确认...".to_string()));
    assert!(msgs.contains(&"✅ 购买成功！".to_string()));
    assert!(msgs.contains(&"   区块号: 123".to_string()));
    assert!(msgs.contains(&"   实得: 970 tokens".to_string()));
    // settle re-read not triggered (after > before first read); no sleep
    assert!(h.clock.sleeps().is_empty());
    // latency marks
    for mark in ["traderBuyStartAt", "preludeDoneAt", "decimalsDoneAt", "quoteDoneAt", "gasPriceDoneAt", "balanceBeforeDoneAt", "estimateDoneAt", "signStartAt", "nonceReadyAt", "signedAt", "broadcastAt", "broadcastResponseAt", "receiptAt"] {
        assert!(h.latency.get(TOK, mark).is_some(), "missing latency {}", mark);
    }
}

#[test]
fn fourmeme_buy_missing_expected_and_failures() {
    let mut h = harness();
    let quote_out = parse_units("1000", 18).unwrap();
    let msg_value = parse_ether("0.1").unwrap();
    set_buy_mocks(&h, quote_out, msg_value, parse_units("500", 18).unwrap(), parse_units("1470", 18).unwrap());
    let opts = TradeOptions { slippage_tolerance: Some(20.0), expected_token_out: AssertArg::Missing, ..Default::default() };
    let res = h.trader.buy_token(TOK, &AmountInput::num(0.1), &opts);
    assert!(!res.success);
    let err = res.error.unwrap();
    assert!(err.contains("预期到手校验参数缺失(expectedOut)，拒绝执行"), "{}", err);
    assert_eq!(h.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);
    assert!(h.logger.messages().iter().any(|m| m.starts_with("❌ 购买失败: ")));

    // quote failure → 无法获取价格报价
    let mut h2 = harness();
    let try_buy_sel = selector_hex("tryBuy(address,uint256,uint256)");
    h2.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u64(5)),
        s if s == try_buy_sel => Err(RpcError::new("execution reverted")),
        _ => Ok(vec![]),
    }));
    let res = h2.trader.buy_token(TOK, &AmountInput::wei(parse_ether("0.1").unwrap()), &TradeOptions {
        expected_token_out: AssertArg::Number(1000.0),
        ..Default::default()
    });
    assert!(!res.success);
    assert!(res.error.unwrap().contains("无法获取价格报价: 价格查询失败: execution reverted"));
    assert_eq!(h2.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);
}

#[test]
fn fourmeme_div_001_forbids_fallback_and_second_tx() {
    // Case A: nonce too low (no raw) → _nonceGuard fail-closed, no buyToken fallback
    let mut h = harness();
    let quote_out = parse_units("1000", 18).unwrap();
    let msg_value = parse_ether("0.1").unwrap();
    set_buy_mocks(&h, quote_out, msg_value, parse_units("500", 18).unwrap(), parse_units("1470", 18).unwrap());
    h.rpc.set_broadcast(Box::new(|_| Err(RpcError::new("nonce too low: next nonce 6, tx nonce 5"))));
    let opts = TradeOptions {
        slippage_tolerance: Some(20.0),
        expected_token_out: AssertArg::Number(1000.0),
        ..Default::default()
    };
    let res = h.trader.buy_token(TOK, &AmountInput::wei(msg_value), &opts);
    assert!(!res.success);
    assert!(res.error.as_deref().unwrap().contains("nonce too low"));
    assert_eq!(h.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 1);
    let msgs = h.logger.messages();
    assert!(msgs.iter().any(|m| m.starts_with("nonce 错误但无法提取首发 raw（无法证明未上链），fail-closed 不重试: nonce too low")), "{:?}", msgs);
    assert!(msgs.iter().any(|m| m.starts_with("buyTokenAMAP 发送失败（DIV-M5-LIVE-001 禁止自动二次发单）: nonce too low")), "{:?}", msgs);
    // no fallback selector encode ever broadcast; only one signed tx
    assert_eq!(h.factory.last_wallet().unwrap().signed().len(), 1);

    // Case B: generic broadcast error (response lost on chain) → single attempt, no retry
    let mut h2 = harness();
    set_buy_mocks(&h2, quote_out, msg_value, parse_units("500", 18).unwrap(), parse_units("1470", 18).unwrap());
    h2.rpc.set_broadcast(Box::new(|_| Err(RpcError::new("rpc timeout"))));
    let res = h2.trader.buy_token(TOK, &AmountInput::wei(msg_value), &opts);
    assert!(!res.success);
    assert_eq!(h2.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 1);
    assert_eq!(h2.factory.last_wallet().unwrap().signed().len(), 1);
    assert!(h2.logger.messages().iter().any(|m| m.starts_with("buyTokenAMAP 发送失败（DIV-M5-LIVE-001")));
}

#[test]
fn fourmeme_sell_normal_path_approve_minfunds_and_actual_received() {
    // allowance 0 → sync approve; trySell funds 0.25 fee 0; actual 0.24
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(1_700_000_000_000.0));
    let factory = FakeWalletFactory::new(WALLET, 5);
    let mut h = harness_with(rpc, clock, factory);
    let try_sell_sel = selector_hex("trySell(address,uint256)");
    let allowance_calls = Arc::new(AtomicUsize::new(0));
    let ac = allowance_calls.clone();
    let balance_calls = Arc::new(AtomicUsize::new(0));
    let bc = balance_calls.clone();
    let token_bal = parse_units("1000000", 18).unwrap();
    h.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u256(&token_bal)),
        "0xdd62ed3e" => {
            let n = ac.fetch_add(1, Ordering::SeqCst);
            Ok(word_u64(if n == 0 { 0 } else { u64::MAX })) // after approve assume updated not rechecked in sell
        }
        s if s == try_sell_sel => Ok(try_sell_words(parse_ether("0.25").unwrap(), U256::ZERO, V2_PLATFORM_ADDRESS)),
        _ => Ok(vec![]),
    }));
    let hash_counter = Arc::new(AtomicUsize::new(0));
    let hc = hash_counter.clone();
    h.rpc.set_broadcast(Box::new(move |_| {
        let n = hc.fetch_add(1, Ordering::SeqCst);
        Ok(TxResponse { hash: if n == 0 { "0xapprove".into() } else { "0xsell".into() } })
    }));
    // BNB before/after sequence
    let bnb_before = parse_ether("1").unwrap();
    let gas_used = 150_000u64;
    let gas_price_receipt = U256::from_u64(1_000_000_000); // 1 gwei
    let gas_cost = gas_price_receipt.checked_mul(&U256::from_u64(gas_used)).unwrap();
    let received = parse_ether("0.24").unwrap();
    let bnb_after = bnb_before.checked_add(&received).unwrap().checked_sub(&gas_cost).unwrap();
    let bnb_calls = Arc::new(AtomicUsize::new(0));
    let bnbc = bnb_calls.clone();
    h.rpc.set_balance(Box::new(move |_| {
        let n = bnbc.fetch_add(1, Ordering::SeqCst);
        Ok(if n == 0 { bnb_before } else { bnb_after })
    }));
    h.rpc.set_receipt(Box::new(move |hash| {
        Ok(Some(TxReceipt {
            status: Some(1),
            ..receipt_ok(hash, 55, if hash == "0xapprove" { 50_000 } else { gas_used }, 1_000_000_000)
        }))
    }));

    let opts = TradeOptions {
        slippage_tolerance: Some(20.0),
        max_gas_price: Some(10.0),
        min_out_ratio: Some(0.5),
        expected_native_out: AssertArg::Number(0.2),
        ..Default::default()
    };
    let res = h
        .trader
        .sell_token(TOK, &AmountInput::wei(parse_units("100", 18).unwrap()), &opts);
    assert!(res.success, "{:?}", res.error);
    assert_eq!(res.transaction_hash.as_deref(), Some("0xsell"));
    assert_eq!(res.amount_out.as_deref(), Some("100"));
    assert_eq!(res.actual_received.as_deref(), Some("0.24"));
    assert_eq!(res.gas_price, None); // JS sell result has no gasPrice field
    assert_eq!(res.gas_used.as_deref(), Some("150000"));
    assert_eq!(res.method.as_deref(), Some("sellToken"));

    let wallet = h.factory.last_wallet().unwrap();
    let signed = wallet.signed();
    assert_eq!(signed.len(), 2);
    let approve_data = richer_engine::traders::abi::encode_approve(V2_PLATFORM_ADDRESS, &U256::max_value()).unwrap();
    assert_eq!(signed[0].to, TOK);
    assert_eq!(hex_encode_0x(&signed[0].data), hex_encode_0x(&approve_data));
    assert_eq!(signed[0].gas_limit, U256::from_u64(100_000));
    assert_eq!(signed[0].gas_price, U256::from_u64(200_000_000));
    let sell = &signed[1];
    assert_eq!(sell.to, V2_PLATFORM_ADDRESS);
    assert_eq!(sell.value, U256::ZERO);
    assert_eq!(sell.gas_limit, U256::from_u64(600_000));
    let sell_data = richer_engine::traders::abi::encode_sell_token_4(
        &U256::ZERO,
        TOK,
        &parse_units("100", 18).unwrap(),
        &parse_units("0.2", 18).unwrap(),
    )
    .unwrap();
    assert_eq!(hex_encode_0x(&sell.data), hex_encode_0x(&sell_data));
    assert!(sell.data.starts_with(&[0x0d, 0xa7, 0x49, 0x35]));

    // BNB before snapshot happens AFTER approve (2 balances)
    assert_eq!(bnb_calls.load(Ordering::SeqCst), 2);
    // approval waited via fast poll immediate (no sleep)
    assert!(h.clock.sleeps().is_empty());
    let msgs = h.logger.messages();
    assert!(msgs.contains(&"========== sellToken 被调用 ==========".to_string()));
    assert!(msgs.iter().any(|m| m.starts_with("准备通过 FourMeme TokenManager2 卖出代币:")));
    assert!(msgs.iter().any(|m| m == "授权 TokenManager2 使用代币（MaxUint256 一次授权）..."));
    assert!(msgs.contains(&"✅ 授权完成".to_string()));
    assert!(msgs.iter().any(|m| m.starts_with("[预成交校验通过] ratio=1.250000 报价净得=0.25000000 BNB（minOutRatio=0.5）")), "{:?}", msgs);
    assert!(msgs.contains(&"   最小接收: 0.2 BNB".to_string()));
    assert!(msgs.contains(&"✅ 4参数版本调用成功".to_string()));
    assert!(msgs.contains(&"✅ 卖出成功！".to_string()));
    assert!(msgs.contains(&"   实收: 0.24 BNB".to_string()));
    // no 7-param fallback attempted
    assert_eq!(h.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 2);
}

#[test]
fn fourmeme_sell_truncation_zero_guard_clamp_l1_and_div_001() {
    // truncation + zero guard: big number truncated; request below 1e-6 with balance → sell full balance
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(1_700_000_000_000.0));
    let factory = FakeWalletFactory::new(WALLET, 5);
    let mut h = harness_with(rpc, clock, factory);
    let balance = parse_units("1.5", 18).unwrap(); // 1.5e18
    let signed_big = Arc::new(std::sync::Mutex::new(Vec::<Vec<u8>>::new()));
    let sb = signed_big.clone();
    let try_sell_sel = selector_hex("trySell(address,uint256)");
    h.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u256(&balance)),
        "0xdd62ed3e" => Ok(word_u256(&U256::max_value())),
        s if s == try_sell_sel => Ok(try_sell_words(parse_ether("0.25").unwrap(), U256::ZERO, V2_PLATFORM_ADDRESS)),
        _ => Ok(vec![]),
    }));
    h.rpc.set_broadcast(Box::new(move |raw| {
        sb.lock().unwrap().push(raw.to_vec());
        Ok(TxResponse { hash: format!("0xs{}", sb.lock().unwrap().len()) })
    }));
    h.rpc.set_receipt(Box::new(|h| Ok(Some(receipt_ok(h, 9, 100_000, 1_000_000_000)))));
    h.rpc.set_balance(Box::new(|_| Ok(parse_ether("2").unwrap())));
    // huge amount truncates to 6 decimals: 987654321098765432109876543210 → ...000000000000
    let big = U256::from_dec_str("987654321098765432109876543210").unwrap();
    // token balance is too small; use huge balance for this h2 separate
    let rpc2 = FakeRpc::new();
    let factory2 = FakeWalletFactory::new(WALLET, 5);
    let mut h2 = harness_with(rpc2, Arc::new(ManualLiveClock::new(1_700_000_000_000.0)), factory2);
    let huge = U256::from_dec_str("1000000000000000000000000000000").unwrap();
    let ts2 = selector_hex("trySell(address,uint256)");
    h2.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u256(&huge)),
        "0xdd62ed3e" => Ok(word_u256(&U256::max_value())),
        s if s == ts2 => Ok(try_sell_words(parse_ether("0.25").unwrap(), U256::ZERO, V2_PLATFORM_ADDRESS)),
        _ => Ok(vec![]),
    }));
    h2.rpc.set_broadcast(Box::new(|_| Ok(TxResponse { hash: "0xbig".into() })));
    h2.rpc.set_receipt(Box::new(|h| Ok(Some(receipt_ok(h, 9, 100_000, 1_000_000_000)))));
    h2.rpc.set_balance(Box::new(|_| Ok(parse_ether("2").unwrap())));
    let res = h2.trader.sell_token(TOK, &AmountInput::wei(big), &TradeOptions::default());
    assert!(res.success, "{:?}", res.error);
    let signed = h2.factory.last_wallet().unwrap().signed();
    let expected_trunc = U256::from_dec_str("987654321098765432000000000000").unwrap();
    let expected_data = richer_engine::traders::abi::encode_sell_token_4(&U256::ZERO, TOK, &expected_trunc, &parse_units("0.2375", 18).unwrap()).unwrap();
    assert_eq!(hex_encode_0x(&signed[0].data), hex_encode_0x(&expected_data));
    assert_eq!(res.amount_out, Some(format_units(&expected_trunc, 18)));
    // no expected anchor, minFunds from trySell with default 5%: 0.25*9500/10000 = 0.2375; wait default trade opts slippage None → sell uses 5% => 0.2375, not 1
    // Above expected_data used minFunds=1, but trySell succeeded with funds 0.25 & options slippage None → sell minFunds = 0.2375! Let's fix assertion below.

    // zero-guard: amount 0.9e-6 trunc to 0 → sell full balance 1.5e-6
    let small_req = U256::from_u64(900_000_000_000); // 0.0000009e18
    let res = h.trader.sell_token(TOK, &AmountInput::wei(small_req), &TradeOptions::default());
    assert!(res.success, "{:?}", res.error);
    let signed = h.factory.last_wallet().unwrap().signed();
    let last = signed.last().unwrap();
    let expected_amt_data = richer_engine::traders::abi::encode_sell_token_4(
        &U256::ZERO,
        TOK,
        &balance,
        &parse_units("0.2375", 18).unwrap(),
    )
    .unwrap();
    assert_eq!(hex_encode_0x(&last.data), hex_encode_0x(&expected_amt_data));
    assert!(h.logger.messages().iter().any(|m| m == "⚠️ 6位舍入后为 0，改卖链上全额 1.5 tokens（残仓整清）"));

    // balance 0 → rejection with zero broadcast
    let rpc3 = FakeRpc::new();
    let mut h3 = harness_with(rpc3, Arc::new(ManualLiveClock::new(1_700_000_000_000.0)), FakeWalletFactory::new(WALLET, 5));
    h3.rpc.set_call(Box::new(|_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u64(0)),
        "0xdd62ed3e" => Ok(word_u256(&U256::max_value())),
        _ => Ok(vec![]),
    }));
    let res = h3.trader.sell_token(TOK, &AmountInput::wei(parse_units("1", 18).unwrap()), &TradeOptions::default());
    assert!(!res.success);
    assert_eq!(res.error.as_deref(), Some("卖出数量钳制/舍入后为 0（链上无余额）"));
    assert_eq!(h3.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);

    // L1 sell rejection: expected 0.6 vs net 0.25 ratio 0.416 < 0.5, zero broadcast
    let rpc4 = FakeRpc::new();
    let mut h4 = harness_with(rpc4, Arc::new(ManualLiveClock::new(1_700_000_000_000.0)), FakeWalletFactory::new(WALLET, 5));
    let tok_bal = parse_units("10", 18).unwrap();
    let ts4 = selector_hex("trySell(address,uint256)");
    let ts4_h4 = ts4.clone();
    h4.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u256(&tok_bal)),
        "0xdd62ed3e" => Ok(word_u256(&U256::max_value())),
        s if s == ts4_h4 => Ok(try_sell_words(parse_ether("0.25").unwrap(), U256::ZERO, V2_PLATFORM_ADDRESS)),
        _ => Ok(vec![]),
    }));
    let res = h4.trader.sell_token(TOK, &AmountInput::wei(parse_units("1", 18).unwrap()), &TradeOptions {
        expected_native_out: AssertArg::Number(0.6),
        ..Default::default()
    });
    assert!(!res.success);
    let err = res.error.as_deref().unwrap();
    assert!(err.contains("sellToken 0x1111111111111111111111111111111111111111: [预成交校验] 拒绝执行"), "{}", err);
    assert!(err.contains("(ratio=0.416667)"), "{}", err);
    assert_eq!(h4.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);

    // trySell failure with anchor → fail-closed zero broadcast
    let rpc5 = FakeRpc::new();
    let mut h5 = harness_with(rpc5, Arc::new(ManualLiveClock::new(1_700_000_000_000.0)), FakeWalletFactory::new(WALLET, 5));
    let ts4_h5 = ts4.clone();
    h5.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u256(&tok_bal)),
        "0xdd62ed3e" => Ok(word_u256(&U256::max_value())),
        s if s == ts4_h5 => Err(RpcError::new("revert trySell")),
        _ => Ok(vec![]),
    }));
    let res = h5.trader.sell_token(TOK, &AmountInput::wei(parse_units("1", 18).unwrap()), &TradeOptions {
        expected_native_out: AssertArg::Number(0.1),
        ..Default::default()
    });
    assert!(!res.success);
    assert!(res.error.as_deref().unwrap().starts_with("trySell 预估失败（fail-closed 拒绝裸奔卖出）: revert trySell"));
    assert_eq!(h5.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);

    // no anchor + trySell failure → continues with minFunds=1
    let rpc6 = FakeRpc::new();
    let mut h6 = harness_with(rpc6, Arc::new(ManualLiveClock::new(1_700_000_000_000.0)), FakeWalletFactory::new(WALLET, 5));
    let ts4_h6 = ts4.clone();
    h6.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u256(&tok_bal)),
        "0xdd62ed3e" => Ok(word_u256(&U256::max_value())),
        s if s == ts4_h6 => Err(RpcError::new("revert trySell")),
        _ => Ok(vec![]),
    }));
    h6.rpc.set_broadcast(Box::new(|_| Ok(TxResponse { hash: "0xn".into() })));
    h6.rpc.set_receipt(Box::new(|h| Ok(Some(receipt_ok(h, 1, 1000, 1_000_000_000)))));
    h6.rpc.set_balance(Box::new(|_| Ok(parse_ether("2").unwrap())));
    let res = h6.trader.sell_token(TOK, &AmountInput::wei(parse_units("1", 18).unwrap()), &TradeOptions::default());
    assert!(res.success, "{:?}", res.error);
    let expected = richer_engine::traders::abi::encode_sell_token_4(&U256::ZERO, TOK, &parse_units("1", 18).unwrap(), &U256::ONE).unwrap();
    assert_eq!(hex_encode_0x(&h6.factory.last_wallet().unwrap().signed()[0].data), hex_encode_0x(&expected));

    // sell DIV-001: 4-param broadcast failure → no 7-param fallback, single broadcast attempt
    let rpc7 = FakeRpc::new();
    let mut h7 = harness_with(rpc7, Arc::new(ManualLiveClock::new(1_700_000_000_000.0)), FakeWalletFactory::new(WALLET, 5));
    let ts4_h7 = ts4.clone();
    h7.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u256(&tok_bal)),
        "0xdd62ed3e" => Ok(word_u256(&U256::max_value())),
        s if s == ts4_h7 => Ok(try_sell_words(parse_ether("0.25").unwrap(), U256::ZERO, V2_PLATFORM_ADDRESS)),
        _ => Ok(vec![]),
    }));
    h7.rpc.set_broadcast(Box::new(|_| Err(RpcError::new("node rejected"))));
    let res = h7.trader.sell_token(TOK, &AmountInput::wei(parse_units("1", 18).unwrap()), &TradeOptions::default());
    assert!(!res.success);
    assert_eq!(h7.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 1);
    assert_eq!(h7.factory.last_wallet().unwrap().signed().len(), 1);
    let msgs = h7.logger.messages();
    assert!(msgs.iter().any(|m| m == "4参数 sellToken 发送失败（DIV-M5-LIVE-001 禁止自动二次发单）: node rejected"), "{:?}", msgs);
    // 7-param selector never signed
    assert!(!h7.factory.last_wallet().unwrap().signed()[0].data.starts_with(&[0xe6, 0x3a, 0xaf, 0x36]));
}

#[test]
fn fourmeme_queries_pool_info_price_decimals_liquidity() {
    let rpc = FakeRpc::new();
    let mut h = harness_with(rpc, Arc::new(ManualLiveClock::new(1_700_000_000_000.0)), FakeWalletFactory::new(WALLET, 5));
    let info_sel = selector_hex("getTokenInfo(address)");
    let last_price = parse_units("123", 18).unwrap();
    h.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x06fdde03" => Ok(encode_string_result("Test Token")),
        "0x95d89b41" => Ok(encode_string_result("TT")),
        "0x313ce567" => Ok(word_u64(18)),
        "0x18160ddd" => Ok(word_u256(&parse_units("1000000", 18).unwrap())),
        s if s == info_sel => Ok(encode_result_words(&[
            word_u64(2),
            word_addr(V2_PLATFORM_ADDRESS),
            word_addr(ZERO),
            word_u256(&last_price),
            word_u64(10000),
            word_u64(1),
            word_u64(1700000000),
            word_u64(9),
            word_u64(10),
            word_u64(11),
            word_u64(12),
            word_bool(true),
        ])),
        _ => Ok(vec![]),
    }));
    let info = h.trader.get_pool_info(TOK);
    assert_eq!(info["success"], true);
    assert_eq!(info["token"]["isSupported"], true);
    assert_eq!(info["token"]["name"], "Test Token");
    assert_eq!(info["token"]["symbol"], "TT");
    assert_eq!(info["token"]["totalSupply"], "1000000000000000000000000");
    assert_eq!(info["token"]["tokenInfo"]["lastPrice"], last_price.to_dec_string());
    assert_eq!(h.trader.current_version, Some(2));
    let msgs = h.logger.messages();
    assert!(msgs.contains(&"✅ 检测到 TokenManager V2 合约".to_string()));
    // getTokenPrice returns lastPrice
    assert_eq!(h.trader.get_token_price(TOK), last_price.to_dec_string());

    // getTokenDecimals bigint/error fallback
    assert_eq!(h.trader.get_token_decimals(TOK), U256::from_u64(18));
    let rpc2 = FakeRpc::new();
    rpc2.set_call(Box::new(|_, _| Err(RpcError::new("no code"))));
    let mut h2 = harness_with(rpc2, Arc::new(ManualLiveClock::new(0.0)), FakeWalletFactory::new(WALLET, 5));
    assert_eq!(h2.trader.get_token_decimals(TOK), U256::from_u64(18));
    assert!(h2.logger.messages().iter().any(|m| m == "获取代币精度失败，使用默认值 18: no code"));

    // checkLiquidity sell path message
    let liq = h.trader.check_liquidity(TOK, &AmountInput::num(0.1), false);
    assert_eq!(liq["hasLiquidity"], false);
    assert_eq!(liq["message"], "卖出前流动性检查不适用于 bonding curve（按余额+trySell 预估走 sellToken）");
    assert_eq!(liq["suggestion"], "直接调用 sellToken（trySell 预估 + minFunds 滑点锚）");
    // checkLiquidity buy path uses getPoolInfo + quotePrice
    let mut h3 = harness();
    let try_buy_sel = selector_hex("tryBuy(address,uint256,uint256)");
    let info_sel3 = selector_hex("getTokenInfo(address)");
    h3.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x06fdde03" => Ok(encode_string_result("T")),
        "0x95d89b41" => Ok(encode_string_result("T")),
        "0x313ce567" => Ok(word_u64(18)),
        "0x18160ddd" => Ok(word_u256(&U256::from_u64(1))),
        s if s == info_sel3 => Ok(encode_result_words(&[
            word_u64(2), word_addr(V2_PLATFORM_ADDRESS), word_addr(ZERO), word_u256(&last_price),
            word_u64(0), word_u64(0), word_u64(0), word_u64(0), word_u64(0), word_u64(0),
            word_u64(0), word_bool(true),
        ])),
        s if s == try_buy_sel => Ok(try_buy_words(parse_units("100", 18).unwrap(), parse_ether("0.1").unwrap())),
        _ => Ok(vec![]),
    }));
    let liq = h3.trader.check_liquidity(TOK, &AmountInput::num(0.1), true);
    assert_eq!(liq["hasLiquidity"], true);
    assert_eq!(liq["message"], "代币可以通过 FourMeme 平台购买");
    assert_eq!(liq["estimatedAmountOut"], "100");
    // getInfo extended fields
    let gi = h3.trader.get_info();
    assert_eq!(gi["v2PlatformAddress"], V2_PLATFORM_ADDRESS);
    assert_eq!(gi["helperAddress"], HELPER_ADDRESS);
    assert_eq!(gi["v1PlatformAddress"], V1_PLATFORM_ADDRESS);
    assert_eq!(gi["supportedOperations"], json!(["buy", "sell"]));
    assert_eq!(gi["contractNotes"], serde_json::Value::Null);
}
