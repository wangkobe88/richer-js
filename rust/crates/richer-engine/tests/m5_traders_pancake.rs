//! M5 PancakeSwapV2Trader tests (traders-live §4.6).

#[path = "m5_traders_common/mod.rs"]
mod common;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use common::*;
use richer_engine::r#abstract::live::adapters::{
    ChainRpc, ManualLiveClock, PureAddressCodec, RecordingLatencySink, RecordingLiveLogger,
    RpcError, TxLog, TxReceipt, TxResponse,
};
use richer_engine::traders::pancake_v2::{
    PancakeSwapV2Trader, Route, PANCAKE_V2_FACTORY, PANCAKE_V2_ROUTER, WBNB_ADDRESS,
};
use richer_engine::traders::uint::{format_ether, parse_ether, parse_units, U256};
use richer_engine::traders::util::{hex_encode_0x, selector_hex, to_checksum_address};
use richer_engine::traders::{AmountInput, TradeOptions, TraderDeps};
use serde_json::json;

const TOK: &str = "0x1111111111111111111111111111111111111111";
const WALLET: &str = "0x1111111111111111111111111111111111111111";
const PK: &str = "0x1111111111111111111111111111111111111111111111111111111111111111";
const ZERO: &str = "0x0000000000000000000000000000000000000000";
const SPCXB: &str = "0xbe9d156892e55e7154bcd3cb0fea677f9d3103e1";
const QQQB: &str = "0x205812cdbed920aff76c6580abd681a46d11efc7";
const TRANSFER_TOPIC: &str = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

struct H {
    trader: PancakeSwapV2Trader,
    rpc: Arc<FakeRpc>,
    clock: Arc<ManualLiveClock>,
    logger: Arc<RecordingLiveLogger>,
    factory: Arc<FakeWalletFactory>,
}

fn harness(cfg: serde_json::Value) -> H {
    let rpc = FakeRpc::new();
    let clock = Arc::new(ManualLiveClock::new(1_700_000_000_000.0));
    let factory = FakeWalletFactory::new(WALLET, 5);
    let logger = Arc::new(RecordingLiveLogger::new());
    let deps = TraderDeps::new(
        rpc.clone() as Arc<dyn ChainRpc>,
        clock.clone(),
        logger.clone(),
        Arc::new(RecordingLatencySink::new()),
        Arc::new(PureAddressCodec),
        factory.clone(),
    );
    let mut trader = PancakeSwapV2Trader::new(&cfg, deps);
    trader.set_wallet(PK).unwrap();
    H { trader, rpc, clock, logger, factory }
}

fn word_addr_lower(a: &str) -> [u8; 20] {
    let mut out = [0u8; 20];
    let b = richer_engine::traders::util::hex_decode(a).unwrap();
    for i in 0..20 {
        out[i] = b[i];
    }
    out
}

fn addr_from_word(word: &[u8]) -> String {
    let mut s = String::from("0x");
    for b in word.iter().skip(12).take(20) {
        s.push_str(&format!("{:02x}", b));
    }
    s
}

fn parse_path(data: &[u8]) -> Vec<String> {
    // static path call layout: selector, ... head words, offset, then at offset: len + addrs
    let mut out = Vec::new();
    if data.len() < 4 + 64 {
        return out;
    }
    // find array head: for our encoders offset is word at some head position; caller-specific
    // scan for a word that looks like offset >= 64 and points to len+addresses consistent with remaining length
    for h in 0..8usize {
        let pos = 4 + h * 32;
        if pos + 32 > data.len() {
            break;
        }
        let off_u = U256::from_be_bytes_32(&data[pos..pos + 32]).unwrap_or(U256::ZERO);
        if let Some(off) = off_u.as_u64() {
            let off = off as usize;
            let arr = 4 + off;
            if off >= (h * 32) && arr + 32 <= data.len() {
                let len_u = U256::from_be_bytes_32(&data[arr..arr + 32]).unwrap_or(U256::ZERO);
                if let Some(len) = len_u.as_u64() {
                    let len = len as usize;
                    if len >= 1 && len <= 4 && arr + 32 + len * 32 == data.len() {
                        for i in 0..len {
                            let w = arr + 32 + i * 32;
                            out.push(addr_from_word(&data[w..w + 32]));
                        }
                        return out;
                    }
                }
            }
        }
    }
    out
}

fn make_router_handler(
    pairs: std::collections::HashMap<String, String>,
    amounts: std::collections::HashMap<Vec<String>, U256>,
) -> CallFn {
    use std::sync::Mutex;
    let pair_sel = selector_hex("getPair(address,address)");
    let amounts_sel = selector_hex("getAmountsOut(uint256,address[])");
    let pairs = Mutex::new(pairs);
    let amounts = Mutex::new(amounts);
    Box::new(move |_to, data| {
        let sel = sel_of(data);
        if sel == pair_sel {
            let a = addr_from_word(&data[4..36]);
            let b = addr_from_word(&data[36..68]);
            let key = format!("{}|{}", a, b);
            let key_rev = format!("{}|{}", b, a);
            let guard = pairs.lock().unwrap();
            let p = guard
                .get(&key)
                .or_else(|| guard.get(&key_rev))
                .cloned()
                .unwrap_or_else(|| ZERO.to_string());
            return Ok(word_addr(&p));
        }
        if sel == amounts_sel {
            let path = parse_path(data);
            let norm: Vec<String> = path.iter().map(|p| p.to_lowercase()).collect();
            let v = amounts
                .lock()
                .unwrap()
                .iter()
                .find(|(k, _)| k.iter().map(|x| x.to_lowercase()).collect::<Vec<_>>() == norm)
                .map(|(_, v)| *v)
                .unwrap_or(U256::ZERO);
            let mut out = encode_words(&[word_u64(32), word_u64(2)]);
            out.extend_from_slice(&word_u256(&U256::ONE));
            out.extend_from_slice(&word_u256(&v));
            return Ok(out);
        }
        if sel == "0x313ce567" {
            return Ok(word_u64(18));
        }
        Ok(vec![])
    })
}

fn pairs_with(entries: &[(&str, &str, &str)]) -> std::collections::HashMap<String, String> {
    let mut m = std::collections::HashMap::new();
    for (a, b, p) in entries {
        m.insert(format!("{}|{}", a.to_lowercase(), b.to_lowercase()), p.to_string());
        m.insert(format!("{}|{}", b.to_lowercase(), a.to_lowercase()), p.to_string());
    }
    m
}

#[test]
fn pcs_amm_helpers_and_build_sell_path() {
    let h = harness(json!({}));
    let one = parse_ether("1").unwrap();
    let ten = parse_ether("10").unwrap();
    assert_eq!(
        PancakeSwapV2Trader::calculate_amount_out(&one, &ten, &ten).unwrap(),
        U256::from_u64(906_610_893_880_149_131)
    );
    assert_eq!(
        PancakeSwapV2Trader::calculate_amount_in(&one, &ten, &ten).unwrap(),
        U256::from_u64(1_114_454_474_534_715_257)
    );
    assert_eq!(
        PancakeSwapV2Trader::build_sell_path(TOK, None),
        vec![TOK.to_string(), WBNB_ADDRESS.to_string()]
    );
    assert_eq!(
        PancakeSwapV2Trader::build_sell_path(TOK, Some(WBNB_ADDRESS)),
        vec![TOK.to_string(), WBNB_ADDRESS.to_string()]
    );
    assert_eq!(
        PancakeSwapV2Trader::build_sell_path(TOK, Some(SPCXB)),
        vec![TOK.to_string(), SPCXB.to_string(), WBNB_ADDRESS.to_string()]
    );
    let _ = (&h.trader, &WBNB_ADDRESS);
}

#[test]
fn pcs_route_resolution_authority_enumeration_errors_cache() {
    let pair_sp = "0x4444444444444444444444444444444444444444";
    let leg_sp = "0x5555555555555555555555555555555555555555";
    let pair_w = "0x2222222222222222222222222222222222222222";
    let pair_q = "0x6666666666666666666666666666666666666666";

    // a) authoritative quoteAddress SPCXB: 3-hop path, zero getAmountsOut trial
    let mut h = harness(json!({}));
    let pairs = pairs_with(&[(TOK, SPCXB, pair_sp), (WBNB_ADDRESS, SPCXB, leg_sp)]);
    let mut amounts = std::collections::HashMap::new();
    amounts.insert(vec![WBNB_ADDRESS.to_string(), TOK.to_string()], U256::from_u64(100));
    h.rpc.set_call(make_router_handler(pairs, amounts));
    let upper = "0xBE9D156892E55E7154BCD3CB0FEA677F9D3103E1";
    let route = h
        .trader
        .resolve_route(TOK, None, Some(upper), None)
        .unwrap();
    assert_eq!(route.pair, pair_sp);
    assert_eq!(route.quote, SPCXB);
    assert_eq!(
        route.buy_path,
        vec![
            WBNB_ADDRESS.to_string(),
            SPCXB.to_string(),
            TOK.to_string()
        ]
    );
    assert_eq!(
        route.sell_path,
        vec![
            TOK.to_string(),
            SPCXB.to_string(),
            WBNB_ADDRESS.to_string()
        ]
    );
    assert_eq!(
        h.rpc.count_calls_kind(|c| matches!(c, RpcCall::Call { data, .. } if sel_of(data) == "0xd06ca61f")),
        0
    );
    // cached: same preferred → zero getPair calls
    let before = h.rpc.calls().len();
    let route2 = h
        .trader
        .resolve_route(TOK, None, None, Some(upper))
        .unwrap();
    assert_eq!(route2, route);
    assert_eq!(h.rpc.calls().len(), before);

    // quoteAddress changes → cache invalidated
    let mut h2 = harness(json!({}));
    let pairs2 = pairs_with(&[(TOK, SPCXB, pair_sp), (WBNB_ADDRESS, SPCXB, leg_sp), (TOK, WBNB_ADDRESS, pair_w)]);
    let mut amounts2 = std::collections::HashMap::new();
    amounts2.insert(vec![WBNB_ADDRESS.to_string(), TOK.to_string()], U256::from_u64(100));
    amounts2.insert(
        vec![WBNB_ADDRESS.to_string(), SPCXB.to_string(), TOK.to_string()],
        U256::from_u64(9000),
    );
    h2.rpc.set_call(make_router_handler(pairs2.clone(), amounts2.clone()));
    let r_w = h2.trader.resolve_route(TOK, None, Some(WBNB_ADDRESS), None).unwrap();
    assert_eq!(r_w.quote, "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c");
    let r_sp = h2.trader.resolve_route(TOK, None, Some(SPCXB), None).unwrap();
    assert_eq!(r_sp.quote, SPCXB);

    // b) enumeration selects higher getAmountsOut output (probe = 0.01 BNB when amount None)
    let mut h3 = harness(json!({}));
    h3.rpc.set_call(make_router_handler(pairs2.clone(), amounts2.clone()));
    let r = h3.trader.resolve_route(TOK, None, None, None).unwrap();
    assert_eq!(r.quote, SPCXB);
    let amounts_call = h3
        .rpc
        .calls()
        .into_iter()
        .find_map(|c| match c {
            RpcCall::Call { data, .. } if sel_of(&data) == "0xd06ca61f" => Some(data),
            _ => None,
        })
        .unwrap();
    assert_eq!(U256::from_be_bytes_32(&amounts_call[4..36]).unwrap(), parse_ether("0.01").unwrap());

    // c) preferred quote with no pair falls back to enumeration → WBNB
    let mut h4 = harness(json!({}));
    let mut pairs3 = pairs_with(&[(TOK, WBNB_ADDRESS, pair_w)]);
    let mut amounts3 = std::collections::HashMap::new();
    amounts3.insert(vec![WBNB_ADDRESS.to_string(), TOK.to_string()], U256::from_u64(100));
    h4.rpc.set_call(make_router_handler(pairs3.clone(), amounts3.clone()));
    let r = h4.trader.resolve_route(TOK, Some(&parse_ether("1").unwrap()), Some(SPCXB), None).unwrap();
    assert_eq!(r.quote, "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c");
    // zero address preferred → treated as none
    let r = h4.trader.resolve_route(TOK, None, Some(ZERO), None).unwrap();
    assert_eq!(r.quote, "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c");

    // d) quote pool exists but no WBNB leg → error
    let mut h5 = harness(json!({}));
    let pairs5 = pairs_with(&[(TOK, QQQB, pair_q)]);
    h5.rpc.set_call(make_router_handler(pairs5, std::collections::HashMap::new()));
    assert_eq!(
        h5.trader.resolve_route(TOK, None, None, None).unwrap_err(),
        format!("代币 {} 的候选主池 quote 均无 WBNB 中转池，BNB 无法路由到达", TOK)
    );

    // e) no pools at all → error
    let mut h6 = harness(json!({}));
    h6.rpc.set_call(make_router_handler(std::collections::HashMap::new(), std::collections::HashMap::new()));
    assert_eq!(
        h6.trader.resolve_route(TOK, None, None, None).unwrap_err(),
        format!("未找到代币 {} 与任何候选 quote（WBNB/USDT/BTCB/CAKE 等）的 V2 交易对", TOK)
    );

    // f) all getAmountsOut trials fail → error + warn
    let mut h7 = harness(json!({}));
    let pairs7 = pairs_with(&[(TOK, WBNB_ADDRESS, pair_w)]);
    h7.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0xe6a43905" => {
            let a = addr_from_word(&data[4..36]);
            let b = addr_from_word(&data[36..68]);
            let key = format!("{}|{}", a.to_lowercase(), b.to_lowercase());
            let p = if key.contains("1111111111111111111111111111111111111111")
                && key.contains("bb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c")
            {
                pair_w
            } else {
                ZERO
            };
            Ok(word_addr(p))
        }
        "0xd06ca61f" => Err(RpcError::new("execution reverted: no pair")),
        _ => Ok(vec![]),
    }));
    let _ = pairs7;
    assert_eq!(
        h7.trader.resolve_route(TOK, None, None, None).unwrap_err(),
        format!("代币 {} 全部候选路径 getAmountsOut 均失败", TOK)
    );
    assert!(h7
        .logger
        .messages()
        .iter()
        .any(|m| m.starts_with("⚠️ 路径试算失败跳过（quote=0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c）")), "{:?}", h7.logger.messages());
}

fn make_sell_harness(quote_path: &[String], expected_out: U256, amount_out_min: U256, token_balance_str: &str) -> (H, Arc<AtomicUsize>) {
    let h = harness(json!({}));
    // balanceOf handled separately by amount
    let tok_bal = parse_units(token_balance_str, 18).unwrap();
    let amounts_sel = selector_hex("getAmountsOut(uint256,address[])");
    let _ = amounts_sel;
    let pair_w = "0x2222222222222222222222222222222222222222";
    let is_three_hop = quote_path.len() == 3;
    let quote_addr = if is_three_hop { quote_path[1].clone() } else { String::new() };
    let leg_pair = "0x5555555555555555555555555555555555555555";
    h.rpc.set_call(Box::new(move |_to, data| {
        let sel = sel_of(data);
        if sel == "0x313ce567" { return Ok(word_u64(18)); }
        if sel == "0x70a08231" { return Ok(word_u256(&tok_bal)); }
        if sel == "0xdd62ed3e" { return Ok(word_u256(&U256::max_value())); }
        if sel == "0xe6a43905" {
            let a = addr_from_word(&data[4..36]);
            let b = addr_from_word(&data[36..68]);
            let al = a.to_lowercase();
            let bl = b.to_lowercase();
            let key = format!("{}|{}", al, bl);
            let found = if key.contains("1111111111111111111111111111111111111111")
                && key.contains("bb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c")
            {
                pair_w
            } else if is_three_hop && key.contains(&quote_addr.to_lowercase()) {
                if key.contains("1111111111111111111111111111111111111111") {
                    "0x4444444444444444444444444444444444444444"
                } else {
                    leg_pair
                }
            } else {
                ZERO
            };
            return Ok(word_addr(found));
        }
        if sel == "0xd06ca61f" {
            let mut out = encode_words(&[word_u64(32), word_u64(2)]);
            out.extend_from_slice(&word_u256(&U256::ONE));
            out.extend_from_slice(&word_u256(&expected_out));
            return Ok(out);
        }
        if sel == "0x0902f1ac" {
            return Ok(encode_words(&[
                word_u256(&parse_ether("10").unwrap()),
                word_u256(&parse_units("1000", 18).unwrap()),
                word_u64(0),
            ]));
        }
        if sel == "0x0dfe1681" { return Ok(word_addr(WBNB_ADDRESS)); }
        if sel == "0xd21220a7" { return Ok(word_addr(TOK)); }
        Ok(vec![])
    }));
    let bcast_calls = Arc::new(AtomicUsize::new(0));
    let bc = bcast_calls.clone();
    h.rpc.set_broadcast(Box::new(move |raw| {
        bc.fetch_add(1, Ordering::SeqCst);
        Ok(TxResponse { hash: format!("0xsell{}", raw.len()) })
    }));
    h.rpc.set_wait(Box::new(|h, _, _| Ok(receipt_ok(h, 42, 100_000, 1_000_000_000))));
    let bnb_before = parse_ether("1").unwrap();
    let received = parse_ether("0.5").unwrap();
    let gas_cost = U256::from_u64(1_000_000_000).checked_mul(&U256::from_u64(100_000)).unwrap();
    let bnb_after = bnb_before.checked_add(&received).unwrap().checked_sub(&gas_cost).unwrap();
    let bn = Arc::new(AtomicUsize::new(0));
    let bnc = bn.clone();
    // set_wallet already consumed default balance; this counter is only for sell path
    h.rpc.set_balance(Box::new(move |_| {
        let n = bnc.fetch_add(1, Ordering::SeqCst);
        Ok(if n < 2 { bnb_before } else { bnb_after })
    }));
    let _ = amount_out_min;
    (h, bcast_calls)
}

#[test]
fn pcs_sell_two_hop_units_minout_tax_and_error_conversion() {
    // single-hop WBNB route: 羊高 numbers with 20% slippage → 2060696219749325
    let expected_out = U256::from_u64(2_683_198_202_798_601);
    let amount_min = U256::from_u64(2_060_696_219_749_325);
    let (mut h, bcast) = make_sell_harness(&[TOK.to_string(), WBNB_ADDRESS.to_string()], expected_out, amount_min, "1000000");
    let amount = parse_units("335368.430480834", 18).unwrap();
    let res = h.trader.sell_token(
        TOK,
        &AmountInput::wei(amount),
        &TradeOptions { slippage: Some(0.2), ..Default::default() },
    );
    assert!(res.success, "{:?}", res.error);
    assert_eq!(res.tx_hash.as_deref().map(|s| s.starts_with("0xsell")), Some(true));
    assert_eq!(res.amount_out.as_deref(), Some("2683198202798601"));
    assert_eq!(res.amount_out_min.as_deref(), Some("2060696219749325"));
    assert_eq!(res.actual_received.as_deref(), Some("0.5"));
    assert_eq!(res.gas_used.as_deref(), Some("100000"));
    assert_eq!(bcast.load(Ordering::SeqCst), 1);
    let signed = h.factory.last_wallet().unwrap().signed();
    assert_eq!(signed.len(), 1);
    let tx = &signed[0];
    assert_eq!(tx.to, PANCAKE_V2_ROUTER);
    assert_eq!(tx.value, U256::ZERO);
    assert_eq!(tx.gas_limit, U256::from_u64(120_000)); // est 100000 * 120/100
    assert_eq!(tx.gas_price, U256::from_u64(50_000_000)); // getOptimalGasPrice raw feeData.gasPrice
    let path = vec![TOK.to_string(), WBNB_ADDRESS.to_string()];
    let expected_data = richer_engine::traders::abi::encode_swap_exact_tokens_for_eth_supporting(
        &amount,
        &amount_min,
        &path,
        WALLET,
        &U256::from_u64(1_700_000_301),
    )
    .unwrap();
    assert_eq!(hex_encode_0x(&tx.data), hex_encode_0x(&expected_data));
    assert!(tx.data.starts_with(&[0x79, 0x1a, 0xc9, 0x47]));

    // three-hop quote path [TOK, SPCXB, WBNB]
    let spcbx_lc = SPCXB.to_string();
    let (mut h2, b2) = make_sell_harness(
        &[TOK.to_string(), spcbx_lc.clone(), WBNB_ADDRESS.to_string()],
        U256::from_u64(2683198202798601),
        U256::from_u64(1),
        "1000000",
    );
    let res2 = h2.trader.sell_token(
        TOK,
        &AmountInput::wei(amount),
        &TradeOptions { slippage: Some(0.2), quote_token: Some(spcbx_lc.clone()), ..Default::default() },
    );
    assert!(res2.success, "{:?}", res2.error);
    assert_eq!(b2.load(Ordering::SeqCst), 1);
    let tx2 = &h2.factory.last_wallet().unwrap().signed()[0];
    let expected3 = richer_engine::traders::abi::encode_swap_exact_tokens_for_eth_supporting(
        &amount,
        &U256::from_u64(2_060_696_219_749_325),
        &[TOK.to_string(), spcbx_lc, WBNB_ADDRESS.to_string()],
        WALLET,
        &U256::from_u64(1_700_000_301),
    )
    .unwrap();
    assert_eq!(hex_encode_0x(&tx2.data), hex_encode_0x(&expected3));

    // decimals 9 → sell returns failure (does not throw), no broadcast
    let mut h3 = harness(json!({}));
    h3.rpc.set_call(Box::new(|_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(9)),
        _ => Ok(vec![]),
    }));
    let res3 = h3.trader.sell_token(
        TOK,
        &AmountInput::wei(parse_units("1", 18).unwrap()),
        &TradeOptions::default(),
    );
    assert!(!res3.success);
    assert_eq!(
        res3.error.as_deref(),
        Some("代币 decimals=9 ≠ 18（全链按 18 假设换算，拒绝交易防数量错乱）: 0x1111111111111111111111111111111111111111")
    );
    assert_eq!(h3.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);
    assert!(h3.logger.messages().iter().any(|m| m.starts_with("❌ 卖出失败: 代币 decimals=9")));
}

#[test]
fn pcs_allowance_approve_gas_retry_and_limits() {
    // ensureAllowance: already enough (>= buffer) → sleep 1000, recheck, true
    let h = harness(json!({}));
    let allow = Arc::new(AtomicUsize::new(0));
    let ac = allow.clone();
    h.rpc.set_call(Box::new(move |_, data| {
        if sel_of(data) == "0xdd62ed3e" {
            ac.fetch_add(1, Ordering::SeqCst);
            return Ok(word_u256(&parse_units("2000", 18).unwrap()));
        }
        Ok(vec![])
    }));
    let mut h = h;
    let ok = h.trader.ensure_allowance(TOK, &parse_units("1000", 18).unwrap());
    assert!(ok);
    assert_eq!(h.clock.sleeps(), vec![1000.0]);
    assert_eq!(allow.load(Ordering::SeqCst), 2);
    assert_eq!(h.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 0);

    // ensureAllowance: mismatch after sleep → approve Max → sleeps 3000 + 2000 → true
    let mut h2 = harness(json!({}));
    let allow2 = Arc::new(AtomicUsize::new(0));
    let a2 = allow2.clone();
    h2.rpc.set_call(Box::new(move |_, data| {
        if sel_of(data) == "0xdd62ed3e" {
            let n = a2.fetch_add(1, Ordering::SeqCst);
            // calls: 0 current high, 1 final low (mismatch), 2+ post-approve enough
            let v = if n == 1 { parse_units("500", 18).unwrap() } else { parse_units("2000", 18).unwrap() };
            return Ok(word_u256(&v));
        }
        Ok(vec![])
    }));
    h2.rpc.set_estimate(Box::new(|_| Ok(U256::from_u64(100_000))));
    h2.rpc.set_broadcast(Box::new(|_| Ok(TxResponse { hash: "0xapprove".into() })));
    h2.rpc.set_wait(Box::new(|h, _, _| Ok(receipt_ok(h, 5, 50_000, 1_000_000_000))));
    let ok = h2.trader.ensure_allowance(TOK, &parse_units("1000", 18).unwrap());
    assert!(ok);
    assert_eq!(h2.clock.sleeps(), vec![1000.0, 3000.0, 2000.0]);
    assert_eq!(h2.rpc.count_calls_kind(|c| matches!(c, RpcCall::Broadcast(_))), 1);
    let signed = h2.factory.last_wallet().unwrap().signed();
    let approve_data = richer_engine::traders::abi::encode_approve(PANCAKE_V2_ROUTER, &U256::max_value()).unwrap();
    assert_eq!(signed[0].to, TOK);
    assert_eq!(hex_encode_0x(&signed[0].data), hex_encode_0x(&approve_data));
    assert_eq!(signed[0].gas_limit, U256::from_u64(120_000));
    assert!(h2.logger.messages().contains(&"✅ 代币授权成功: 0xapprove".to_string()));
    let _ = allow;

    // _safeEstimateGas: 3 attempts with 2s waits; auth error classification; revert classification; conservative default
    let mut h3 = harness(json!({}));
    let est_calls = Arc::new(AtomicUsize::new(0));
    let ec = est_calls.clone();
    h3.rpc.set_estimate(Box::new(move |_| {
        ec.fetch_add(1, Ordering::SeqCst);
        Err(RpcError::new("TransferHelper: TRANSFER_FROM_FAILED"))
    }));
    let err = h3.trader.safe_estimate_gas(Some(WALLET), TOK, &[], U256::ZERO).unwrap_err();
    assert_eq!(err, "Gas估算失败 - 授权问题: TransferHelper: TRANSFER_FROM_FAILED");
    assert_eq!(est_calls.load(Ordering::SeqCst), 3);
    assert_eq!(h3.clock.sleeps(), vec![2000.0, 2000.0]);

    let mut h4 = harness(json!({}));
    h4.rpc.set_estimate(Box::new(|_| Err(RpcError::new("execution reverted: invalid opcode"))));
    assert_eq!(
        h4.trader.safe_estimate_gas(Some(WALLET), TOK, &[], U256::ZERO).unwrap_err(),
        "Gas估算失败 - 交易执行错误: execution reverted: invalid opcode"
    );

    let mut h5 = harness(json!({"gasLimit": 420000}));
    h5.rpc.set_estimate(Box::new(|_| Err(RpcError::new("network blip"))));
    assert_eq!(
        h5.trader.safe_estimate_gas(Some(WALLET), TOK, &[], U256::ZERO).unwrap(),
        U256::from_u64(420_000)
    );
    assert!(h5.logger.messages().iter().any(|m| m.contains("使用保守Gas限制: 420000")));

    // getOptimalGasPrice fallback 5 gwei on feeData error
    let mut h6 = harness(json!({}));
    h6.rpc.set_fee_data(Err(RpcError::new("fee down")));
    assert_eq!(h6.trader.get_optimal_gas_price(), parse_units("5", 9).unwrap());
    assert!(h6.logger.messages().iter().any(|m| m == "获取 Gas 价格失败，使用默认值: fee down"));

    // approveToken no wallet → Err
    let rpc7 = FakeRpc::new();
    let logger7 = Arc::new(RecordingLiveLogger::new());
    let deps7 = TraderDeps::new(
        rpc7.clone() as Arc<dyn ChainRpc>,
        Arc::new(ManualLiveClock::new(0.0)),
        logger7,
        Arc::new(RecordingLatencySink::new()),
        Arc::new(PureAddressCodec),
        FakeWalletFactory::new(WALLET, 5),
    );
    let mut t7 = PancakeSwapV2Trader::new(&json!({}), deps7);
    assert_eq!(t7.approve_token(TOK, None).err().unwrap(), "钱包未设置");
    assert_eq!(t7.check_allowance(TOK).err().unwrap(), "钱包未设置");
    assert_eq!(t7.get_token_balance(TOK).err().unwrap(), "钱包未设置");

    // approveToken amount 0 → MaxUint256; wait failure status 0 → failure result
    let mut h8 = harness(json!({}));
    h8.rpc.set_estimate(Box::new(|_| Ok(U256::from_u64(100_000))));
    h8.rpc.set_broadcast(Box::new(|_| Ok(TxResponse { hash: "0xap0".into() })));
    h8.rpc.set_wait(Box::new(|h, _, _| Ok(receipt_ok(h, 5, 50_000, 1_000_000_000))));
    let r = h8.trader.approve_token(TOK, Some(U256::ZERO)).unwrap();
    assert!(r.success);
    assert_eq!(r.gas_used, Some(U256::from_u64(50_000)));
    let signed = h8.factory.last_wallet().unwrap().signed();
    let approve_max = richer_engine::traders::abi::encode_approve(PANCAKE_V2_ROUTER, &U256::max_value()).unwrap();
    assert_eq!(hex_encode_0x(&signed[0].data), hex_encode_0x(&approve_max));
}

#[test]
fn pcs_buy_path_verify_transfer_and_prevalidation() {
    // no wallet / decimals gate throw
    let rpc0 = FakeRpc::new();
    let logger0 = Arc::new(RecordingLiveLogger::new());
    let deps0 = TraderDeps::new(
        rpc0.clone() as Arc<dyn ChainRpc>,
        Arc::new(ManualLiveClock::new(0.0)),
        logger0,
        Arc::new(RecordingLatencySink::new()),
        Arc::new(PureAddressCodec),
        FakeWalletFactory::new(WALLET, 5),
    );
    let mut t0 = PancakeSwapV2Trader::new(&json!({}), deps0);
    assert_eq!(
        t0.try_buy_token(TOK, &AmountInput::num(0.1), &TradeOptions::default()).err().unwrap(),
        "钱包未设置"
    );

    let mut h = harness(json!({}));
    let tok_bal = parse_units("1000", 18).unwrap();
    let pair_w = "0x2222222222222222222222222222222222222222";
    h.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(9)),
        _ => Ok(vec![]),
    }));
    assert!(h.trader.try_buy_token(TOK, &AmountInput::num(0.1), &TradeOptions::default()).is_err());

    // normal buy: reserves token0=WBNB (10 BNB), token1=TOK (1000)
    let mut h2 = harness(json!({}));
    let pair2 = "0x2222222222222222222222222222222222222222";
    h2.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0xe6a43905" => {
            let a = addr_from_word(&data[4..36]).to_lowercase();
            let b = addr_from_word(&data[36..68]).to_lowercase();
            let w = "bb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c";
            let t = "1111111111111111111111111111111111111111";
            Ok(word_addr(if (a.contains(w) && b.contains(t)) || (b.contains(w) && a.contains(t)) { pair2 } else { ZERO }))
        }
        "0x0902f1ac" => Ok(encode_words(&[
            word_u256(&parse_ether("10").unwrap()),
            word_u256(&parse_units("1000", 18).unwrap()),
            word_u64(0),
        ])),
        "0x0dfe1681" => Ok(word_addr(WBNB_ADDRESS)),
        "0xd21220a7" => Ok(word_addr(TOK)),
        _ => Ok(vec![]),
    }));
    h2.rpc.set_estimate(Box::new(|_| Ok(U256::from_u64(100_000))));
    h2.rpc.set_broadcast(Box::new(|_| Ok(TxResponse { hash: "0xbuy".into() })));
    let receipt = TxReceipt {
        hash: "0xbuy".into(),
        block_number: 7,
        gas_used: U256::from_u64(100_000),
        gas_price: Some(U256::from_u64(1_000_000_000)),
        status: Some(1),
        logs: vec![TxLog {
            address: TOK.to_string(),
            topics: vec![
                TRANSFER_TOPIC.to_string(),
                format!("0x{:064x}", 0),
                hex_encode_0x(&word_addr(WALLET)),
            ],
            data: word_u256(&parse_units("500", 18).unwrap()),
        }],
    };
    let receipt_for_log = receipt.clone();
    h2.rpc.set_wait(Box::new(move |_, _, _| Ok(receipt_for_log.clone())));
    let res = h2.trader.try_buy_token(
        TOK,
        &AmountInput::num(0.1),
        &TradeOptions { slippage: Some(0.01), ..Default::default() },
    ).unwrap();
    assert!(res.success, "{:?}", res.error);
    assert_eq!(res.tx_hash.as_deref(), Some("0xbuy"));
    assert_eq!(res.token_received, Some(true));
    let out = PancakeSwapV2Trader::calculate_amount_out(
        &parse_ether("0.1").unwrap(),
        &parse_ether("10").unwrap(),
        &parse_units("1000", 18).unwrap(),
    ).unwrap();
    assert_eq!(res.amount_out, Some(out.to_dec_string()));
    let min_bps = U256::from_u64(9900);
    let expected_min = out.mul_div_floor(&min_bps, &U256::from_u64(10000)).unwrap();
    assert_eq!(res.amount_out_min, Some(expected_min.to_dec_string()));
    assert_eq!(res.gas_used.as_deref(), Some("100000"));
    let signed = h2.factory.last_wallet().unwrap().signed();
    assert_eq!(signed.len(), 1);
    let tx = &signed[0];
    assert_eq!(tx.to, PANCAKE_V2_ROUTER);
    assert_eq!(tx.value, parse_ether("0.1").unwrap());
    assert_eq!(tx.gas_limit, U256::from_u64(120_000));
    let exp_data = richer_engine::traders::abi::encode_swap_exact_eth_for_tokens(
        &expected_min,
        &[WBNB_ADDRESS.to_string(), TOK.to_string()],
        WALLET,
        &U256::from_u64(1_700_000_300),
    ).unwrap();
    assert_eq!(hex_encode_0x(&tx.data), hex_encode_0x(&exp_data));
    assert!(h2.logger.messages().iter().any(|m| m == "✅ 确认收到代币: 500"));

    // verifyTokenTransfer false paths
    let mut r_ok = receipt.clone();
    r_ok.logs[0].address = "0x2222222222222222222222222222222222222222".into();
    assert!(!h2.trader.verify_token_transfer(&r_ok, TOK));
    assert!(h2.logger.messages().contains(&"⚠️ 未检测到代币转账记录".to_string()));

    // preTransactionValidation: allowance too low → error; enough → Ok with callStatic skip warning
    let mut h3 = harness(json!({}));
    h3.rpc.set_call(Box::new(|_, data| match sel_of(data).as_str() {
        "0xdd62ed3e" => Ok(word_u64(5)),
        _ => Ok(vec![]),
    }));
    assert_eq!(
        h3.trader.pre_transaction_validation(TOK, &U256::from_u64(10), PANCAKE_V2_ROUTER).unwrap_err(),
        "交易前授权验证失败: 需要 10, 当前 5"
    );
    assert!(h3.logger.messages().iter().any(|m| m == "❌ 交易前验证失败: 交易前授权验证失败: 需要 10, 当前 5"));
    let mut h4 = harness(json!({}));
    let tok_bal4 = parse_units("1000", 18).unwrap();
    let pair4 = "0x2222222222222222222222222222222222222222";
    h4.rpc.set_call(Box::new(move |_, data| match sel_of(data).as_str() {
        "0x313ce567" => Ok(word_u64(18)),
        "0x70a08231" => Ok(word_u256(&tok_bal4)),
        "0xdd62ed3e" => Ok(word_u256(&U256::max_value())),
        "0xe6a43905" => {
            let a = addr_from_word(&data[4..36]).to_lowercase();
            let b = addr_from_word(&data[36..68]).to_lowercase();
            let w = "bb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c";
            let t = "1111111111111111111111111111111111111111";
            Ok(word_addr(if (a.contains(w) && b.contains(t)) || (b.contains(w) && a.contains(t)) { pair4 } else { ZERO }))
        }
        "0x0902f1ac" => Ok(encode_words(&[
            word_u256(&parse_ether("1000").unwrap()),
            word_u256(&parse_units("1000", 18).unwrap()),
            word_u64(0),
        ])),
        "0x0dfe1681" => Ok(word_addr(WBNB_ADDRESS)),
        "0xd21220a7" => Ok(word_addr(TOK)),
        "0xd06ca61f" => {
            let mut out = encode_words(&[word_u64(32), word_u64(2)]);
            out.extend_from_slice(&word_u64(1));
            out.extend_from_slice(&word_u256(&parse_ether("0.5").unwrap()));
            Ok(out)
        }
        _ => Ok(vec![]),
    }));
    assert!(h4.trader.pre_transaction_validation(TOK, &U256::from_u64(10), PANCAKE_V2_ROUTER).is_ok());
    assert!(h4.logger.messages().contains(&"⚠️ 合约实例没有callStatic方法，跳过模拟验证".to_string()));

    // checkLiquidity: isBuy token reserve 10%; sell uses WBNB reserve
    let liq = h4.trader.check_liquidity(TOK, "1", true);
    assert_eq!(liq, serde_json::Value::Bool(true)); // 1 token < 100 token threshold
    let liq_sell = h4.trader.check_liquidity(TOK, "100", false);
    assert_eq!(liq_sell, serde_json::Value::Bool(false)); // reserve wbnb 1000, threshold 100, trade 100 not <
    // getTokenPrice uses calculateAmountIn on one token
    let price = h4.trader.get_token_price(TOK);
    let one = parse_units("1", 18).unwrap();
    let expect = PancakeSwapV2Trader::calculate_amount_in(
        &one,
        &parse_units("1000", 18).unwrap(),
        &parse_ether("1000").unwrap(),
    ).unwrap();
    assert_eq!(price, format_ether(&expect));
    // getTokenBalance formats with decimals
    assert_eq!(h4.trader.get_token_balance(TOK).unwrap(), "1000");
    // getBNBBalance double-wrap error parity
    h4.rpc.set_balance(Box::new(|_| Err(RpcError::new("rpc boom"))));
    assert_eq!(
        h4.trader.get_bnb_balance().unwrap_err(),
        "Failed to get BNB balance: Failed to get BNB balance: rpc boom"
    );
    // getPoolInfo shape
    let pool = h4.trader.get_pool_info(TOK).unwrap();
    assert_eq!(pool["fee"], "3000");
    assert_eq!(pool["isActive"], true);
    assert_eq!(pool["totalLiquidity"], 2000.0);
    // getInfo
    let gi = h4.trader.get_info();
    assert_eq!(gi["type"], "PancakeSwap V2");
    assert_eq!(gi["description"], "Constant product AMM with simple liquidity pools");
    assert_eq!(gi["contracts"]["router"], PANCAKE_V2_ROUTER);
    assert_eq!(gi["contracts"]["factory"], PANCAKE_V2_FACTORY);
    let _ = to_checksum_address;
    let _ = tok_bal;
    let _ = pair_w;
    let _ = Route { pair: "".into(), quote: "".into(), buy_path: vec![], sell_path: vec![] };
}
