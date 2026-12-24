//! M5 traders foundation: assertMinOut, U256/formatUnits, Keccak/checksum,
//! ABI codec vectors, gas strategy, config, TraderFactory.

#[path = "m5_traders_common/mod.rs"]
mod common;

use common::*;
use std::cell::RefCell;
use richer_engine::r#abstract::live::adapters::{FeeData, RpcError};
use richer_engine::traits::LogLevel;
use richer_engine::traders::abi;
use richer_engine::traders::config::{
    default_config, deep_merge, validate_and_merge_config, validate_config, BaseSettings,
};
use richer_engine::traders::gas::{apply_gas_bid, resolve_gas_limit, resolve_gas_price, GasPriceParams};
use richer_engine::traders::pre_trade_check::{assert_min_out, AssertArg, QuoteOutRaw};
use richer_engine::traders::uint::{
    format_ether, format_units, parse_ether, parse_units, U256,
};
use richer_engine::traders::util::{
    function_selector, get_address, hex_encode_0x, is_hex_address, keccak256,
    selector_hex, to_checksum_address, validate_private_key_hex,
};
use richer_engine::traders::{
    create_trader, get_factory_info, get_supported_trader_types, validate_trader_config,
    TraderFactory,
};
use serde_json::json;

#[test]
fn assert_min_out_pass_boundary_and_burnie() {
    let ok = assert_min_out(
        &AssertArg::Str("100".into()),
        &AssertArg::Number(18.0),
        &QuoteOutRaw::U256(parse_ether("60").unwrap()),
        &AssertArg::Number(0.5),
        "",
    )
    .unwrap();
    assert_eq!(ok.ratio, "0.600000");
    assert_eq!(ok.quote_out_ui, "60.00000000");

    // Boundary: ratio == minOutRatio passes (strict < rejects)
    let boundary = assert_min_out(
        &AssertArg::Number(100.0),
        &AssertArg::Number(18.0),
        &QuoteOutRaw::U256(parse_ether("50").unwrap()),
        &AssertArg::Number(0.5),
        "",
    )
    .unwrap();
    assert_eq!(boundary.ratio, "0.500000");
    assert_eq!(boundary.quote_out_ui, "50.00000000");

    // 0.499 rejects
    let rej = assert_min_out(
        &AssertArg::Number(1000.0),
        &AssertArg::Number(18.0),
        &QuoteOutRaw::U256(parse_ether("499").unwrap()),
        &AssertArg::Number(0.5),
        "buyToken 0xabc",
    )
    .unwrap_err();
    assert_eq!(
        rej,
        "buyToken 0xabc: [预成交校验] 拒绝执行: 报价到手 499.00000000 < 预期 1000.00000000 × minOutRatio 0.5 (ratio=0.499000)"
    );

    // BURNIE: expected 98855 / quote 139.34e18 → ratio=0.001410
    let burnie = assert_min_out(
        &AssertArg::Str("98855".into()),
        &AssertArg::Number(18.0),
        &QuoteOutRaw::U256(parse_ether("139.34").unwrap()),
        &AssertArg::Number(0.5),
        "buyToken 0xburn",
    )
    .unwrap_err();
    assert!(burnie.contains("(ratio=0.001410)"), "{}", burnie);
    assert!(burnie.contains("报价到手 139.34000000"));
    assert!(burnie.contains("预期 98855.00000000"));
    assert!(burnie.starts_with("buyToken 0xburn: "));

    // 0 decimals
    let zero_dec = assert_min_out(
        &AssertArg::Number(7.0),
        &AssertArg::Number(0.0),
        &QuoteOutRaw::BigInt("10".into()),
        &AssertArg::Number(1.0),
        "",
    )
    .unwrap();
    assert_eq!(zero_dec.ratio, "1.428571");
    assert_eq!(zero_dec.quote_out_ui, "10.00000000");
    assert_eq!(AssertArg::Missing.js_display(), "undefined");
}

#[test]
fn assert_min_out_parameter_errors() {
    let q = QuoteOutRaw::U256(parse_ether("10").unwrap());
    let missing = assert_min_out(
        &AssertArg::Missing,
        &AssertArg::Number(18.0),
        &q,
        &AssertArg::Number(0.5),
        "",
    )
    .unwrap_err();
    assert_eq!(missing, "预期到手校验参数缺失(expectedOut)，拒绝执行");
    let null_missing = assert_min_out(
        &AssertArg::Null,
        &AssertArg::Number(18.0),
        &q,
        &AssertArg::Number(0.5),
        "ctx",
    )
    .unwrap_err();
    assert_eq!(null_missing, "ctx: 预期到手校验参数缺失(expectedOut)，拒绝执行");

    let bad_expected = assert_min_out(
        &AssertArg::Str("0".into()),
        &AssertArg::Number(18.0),
        &q,
        &AssertArg::Number(0.5),
        "",
    )
    .unwrap_err();
    assert_eq!(bad_expected, "预期到手校验参数非法(expectedOut=0)，拒绝执行");
    let neg = assert_min_out(
        &AssertArg::Str("-1".into()),
        &AssertArg::Number(18.0),
        &q,
        &AssertArg::Number(0.5),
        "",
    )
    .unwrap_err();
    assert!(neg.contains("expectedOut=-1"));

    for decimals in [AssertArg::Number(19.0), AssertArg::Number(-1.0), AssertArg::Number(1.5), AssertArg::Str("18".into())] {
        let e = assert_min_out(
            &AssertArg::Str("10".into()),
            &decimals,
            &q,
            &AssertArg::Number(0.5),
            "",
        )
        .unwrap_err();
        assert!(e.starts_with("预期到手校验参数非法(decimals="), "{}", e);
        assert!(e.ends_with(")，拒绝执行"));
    }
    for ratio in [AssertArg::Number(0.0), AssertArg::Number(-0.1), AssertArg::Number(1.5), AssertArg::Str("0.5".into())] {
        let e = assert_min_out(
            &AssertArg::Str("10".into()),
            &AssertArg::Number(18.0),
            &q,
            &ratio,
            "",
        )
        .unwrap_err();
        assert!(e.starts_with("预期到手校验参数非法(minOutRatio="), "{}", e);
    }
    let qz = assert_min_out(
        &AssertArg::Str("10".into()),
        &AssertArg::Number(18.0),
        &QuoteOutRaw::U256(U256::ZERO),
        &AssertArg::Number(0.5),
        "",
    )
    .unwrap_err();
    assert_eq!(qz, "报价到手量非法(quoteOutRaw=0)，拒绝执行");
}

#[test]
fn uint_format_parse_and_wide_math() {
    assert_eq!(format_ether(&parse_ether("1.5").unwrap()), "1.5");
    assert_eq!(format_ether(&parse_ether("0.004").unwrap()), "0.004");
    assert_eq!(format_units(&U256::ZERO, 18), "0.0");
    assert_eq!(format_units(&U256::from_u64(1), 18), "0.000000000000000001");
    assert_eq!(format_units(&U256::from_u64(12), 1), "1.2");
    assert_eq!(format_units(&U256::from_u64(120), 1), "12.0");
    assert!(parse_units("1.005", 2).unwrap_err().starts_with("too many decimals for format"));
    assert_eq!(parse_units("1.000", 2).unwrap(), U256::from_u64(100));
    assert_eq!(parse_units("1.", 18).unwrap(), parse_ether("1").unwrap());
    assert_eq!(parse_units(".5", 2).unwrap(), U256::from_u64(50));
    assert_eq!(parse_units("0001.20", 2).unwrap(), U256::from_u64(120));
    assert!(parse_units("+1", 18).unwrap_err().contains("invalid FixedNumber string value"));
    assert!(parse_units(" 1 ", 18).unwrap_err().contains("invalid FixedNumber string value"));
    assert!(parse_units("-1", 18).is_err());
    assert_eq!(parse_units("-0", 18).unwrap(), U256::ZERO);
    assert_eq!(parse_units("-0.0", 2).unwrap(), U256::ZERO);
    assert!(parse_units("abc", 18).unwrap_err().contains("invalid FixedNumber string value"));
    // ethers rejects scientific notation
    assert!(parse_units("1e-7", 18).unwrap_err().contains("invalid FixedNumber"));
    assert!(parse_units("1e21", 18).is_err());
    // big integer truncation input string
    let big = U256::from_dec_str("987654321098765432109876543210").unwrap();
    let step = U256::from_u64(1_000_000_000_000);
    let rem = big.rem(&step).unwrap();
    let trunc = big.checked_sub(&rem).unwrap();
    assert_eq!(trunc.to_dec_string(), "987654321098765432000000000000");

    // PCS AMM probe values
    let one = parse_ether("1").unwrap();
    let ten = parse_ether("10").unwrap();
    let in_fee = one.checked_mul(&U256::from_u64(997)).unwrap();
    let denom = ten.checked_mul(&U256::from_u64(1000)).unwrap().checked_add(&in_fee).unwrap();
    let out = in_fee.mul_div_floor(&ten, &denom).unwrap();
    assert_eq!(out.to_dec_string(), "906610893880149131");

    let ro_minus = ten.checked_sub(&one).unwrap();
    let denom2 = ro_minus.checked_mul(&U256::from_u64(997)).unwrap();
    let num_factor = one.checked_mul(&U256::from_u64(1000)).unwrap();
    let amount_in = ten.mul_div_floor(&num_factor, &denom2).unwrap().checked_add(&U256::ONE).unwrap();
    assert_eq!(amount_in.to_dec_string(), "1114454474534715257");
}

#[test]
fn keccak_selectors_and_address_checksum() {
    assert_eq!(
        hex_encode_0x(&keccak256(b"")),
        "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"
    );
    assert_eq!(selector_hex("buyTokenAMAP(address,uint256,uint256)"), "0x87f27655");
    assert_eq!(selector_hex("buyToken(address,uint256,uint256)"), "0xe671499b");
    assert_eq!(selector_hex("sellToken(uint256,address,uint256,uint256)"), "0x0da74935");
    assert_eq!(
        selector_hex("sellToken(uint256,address,address,uint256,uint256,uint256,address)"),
        "0xe63aaf36"
    );
    assert_eq!(selector_hex("approve(address,uint256)"), "0x095ea7b3");
    assert_eq!(selector_hex("quoteExactInput((address,address,uint256))"), "0xfc847c2b");
    assert_eq!(
        selector_hex("swapExactInput((address,address,uint256,uint256,bytes))"),
        "0xef7ec2e7"
    );
    assert_eq!(selector_hex("getTokenV8Safe(address)"), "0x62fafcca");
    assert_eq!(
        selector_hex("swapExactETHForTokensSupportingFeeOnTransferTokens(uint256,address[],address,uint256)"),
        "0xb6f9de95"
    );
    assert_eq!(
        selector_hex("swapExactTokensForETHSupportingFeeOnTransferTokens(uint256,uint256,address[],address,uint256)"),
        "0x791ac947"
    );
    assert_eq!(selector_hex("getAmountsOut(uint256,address[])"), "0xd06ca61f");
    assert_eq!(selector_hex("getPair(address,address)"), "0xe6a43905");
    assert_eq!(selector_hex("getReserves()"), "0x0902f1ac");
    assert_eq!(abi::selector_buy_token_amap(), function_selector("buyTokenAMAP(address,uint256,uint256)"));

    // EIP-55
    let lower = "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed";
    let upper = "0x5AAEB6053F3E94C9B9A09F33669435E7EF1BEAED";
    let sum = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
    assert_eq!(get_address(lower).unwrap(), sum);
    assert_eq!(get_address(upper).unwrap(), sum);
    assert_eq!(get_address(sum).unwrap(), sum);
    let bare = "5aaeb6053f3e94c9b9a09f33669435e7ef1beaed";
    assert_eq!(get_address(bare).unwrap(), sum);
    let bad_checksum_err = get_address("5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD").unwrap_err();
    assert!(bad_checksum_err.starts_with("bad address checksum"));
    assert!(bad_checksum_err.contains("value=\"0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD\""));
    assert!(get_address("0X5AAEB6053F3E94C9B9A09F33669435E7EF1BEAED")
        .unwrap_err()
        .starts_with("invalid address"));
    assert_eq!(to_checksum_address(lower), sum);
    assert_eq!(get_address("0x0000000000000000000000000000000000000000").unwrap(), "0x0000000000000000000000000000000000000000");
    assert_eq!(
        get_address("0xabc").unwrap_err(),
        "invalid address (argument=\"address\", value=\"0xabc\", code=INVALID_ARGUMENT, version=6.16.0)"
    );
    assert!(get_address("0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD").unwrap_err().starts_with("bad address checksum"));
    assert!(!is_hex_address("0x123"));
    assert!(validate_private_key_hex("0x1111111111111111111111111111111111111111111111111111111111111111").is_ok());
    assert!(validate_private_key_hex("0xzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz").is_err());
    assert!(validate_private_key_hex("0x1234").unwrap_err().contains("invalid private key"));
    assert_eq!(
        validate_private_key_hex("0x0000000000000000000000000000000000000000000000000000000000000000").unwrap_err(),
        "Expected valid bigint: 0 < bigint < curve.n"
    );
    assert_eq!(
        validate_private_key_hex("0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff").unwrap_err(),
        "Expected valid bigint: 0 < bigint < curve.n"
    );
}

#[test]
fn abi_calldata_matches_ethers_vectors() {
    let tok = "0x1111111111111111111111111111111111111111";
    let to = "0x2222222222222222222222222222222222222222";
    let wbnb = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
    let usdt = "0x55d398326f99059fF775485246999027B3197955";

    let buy_amap = abi::encode_buy_token_amap(tok, &U256::from_u64(1_000_000_000_000_000), &parse_units("123456", 18).unwrap()).unwrap();
    assert_eq!(
        hex_encode_0x(&buy_amap),
        "0x87f27655000000000000000000000000111111111111111111111111111111111111111100000000000000000000000000000000000000000000000000038d7ea4c68000000000000000000000000000000000000000000000001a24902bee1421000000"
    );
    assert_eq!(
        hex_encode_0x(&abi::encode_buy_token(tok, &U256::from_u64(123), &U256::from_u64(456)).unwrap()),
        "0xe671499b0000000000000000000000001111111111111111111111111111111111111111000000000000000000000000000000000000000000000000000000000000007b00000000000000000000000000000000000000000000000000000000000001c8"
    );
    assert_eq!(
        hex_encode_0x(&abi::encode_sell_token_4(
            &U256::ZERO,
            tok,
            &parse_units("123.456789123456", 18).unwrap(),
            &parse_units("0.05", 18).unwrap()
        ).unwrap()),
        "0x0da7493500000000000000000000000000000000000000000000000000000000000000000000000000000000000000001111111111111111111111111111111111111111000000000000000000000000000000000000000000000006b14e9f9b0de7600000000000000000000000000000000000000000000000000000b1a2bc2ec50000"
    );
    assert_eq!(
        hex_encode_0x(&abi::encode_sell_token_7(&U256::ZERO, tok, to, &U256::from_u64(100), &U256::from_u64(200), &U256::from_u64(300), to).unwrap()),
        "0xe63aaf36000000000000000000000000000000000000000000000000000000000000000000000000000000000000000011111111111111111111111111111111111111110000000000000000000000002222222222222222222222222222222222222222000000000000000000000000000000000000000000000000000000000000006400000000000000000000000000000000000000000000000000000000000000c8000000000000000000000000000000000000000000000000000000000000012c0000000000000000000000002222222222222222222222222222222222222222"
    );
    assert_eq!(
        hex_encode_0x(&abi::encode_approve(to, &U256::max_value()).unwrap()),
        "0x095ea7b30000000000000000000000002222222222222222222222222222222222222222ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"
    );
    assert_eq!(
        hex_encode_0x(&abi::encode_allowance(to, tok).unwrap()),
        "0xdd62ed3e00000000000000000000000022222222222222222222222222222222222222220000000000000000000000001111111111111111111111111111111111111111"
    );
    assert_eq!(
        hex_encode_0x(&abi::encode_quote_exact_input("0x0000000000000000000000000000000000000000", tok, &U256::from_u64(1000)).unwrap()),
        "0xfc847c2b0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000111111111111111111111111111111111111111100000000000000000000000000000000000000000000000000000000000003e8"
    );
    assert_eq!(
        hex_encode_0x(&abi::encode_swap_exact_input(
            "0x0000000000000000000000000000000000000000",
            tok,
            &U256::from_u64(1000),
            &U256::from_u64(900),
            &[]
        ).unwrap()),
        "0xef7ec2e700000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000111111111111111111111111111111111111111100000000000000000000000000000000000000000000000000000000000003e8000000000000000000000000000000000000000000000000000000000000038400000000000000000000000000000000000000000000000000000000000000a00000000000000000000000000000000000000000000000000000000000000000"
    );
    assert_eq!(
        hex_encode_0x(&abi::encode_get_token_v8_safe(tok).unwrap()),
        "0x62fafcca0000000000000000000000001111111111111111111111111111111111111111"
    );
    assert_eq!(
        hex_encode_0x(&abi::encode_swap_exact_eth_for_tokens_supporting(
            &U256::from_u64(100),
            &[wbnb.to_string(), usdt.to_string()],
            to,
            &U256::from_u64(1_700_000_000)
        ).unwrap()),
        "0xb6f9de95000000000000000000000000000000000000000000000000000000000000006400000000000000000000000000000000000000000000000000000000000000800000000000000000000000002222222222222222222222222222222222222222000000000000000000000000000000000000000000000000000000006553f1000000000000000000000000000000000000000000000000000000000000000002000000000000000000000000bb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c00000000000000000000000055d398326f99059ff775485246999027b3197955"
    );
    assert_eq!(
        hex_encode_0x(&abi::encode_swap_exact_tokens_for_eth_supporting(
            &U256::from_u64(100),
            &U256::from_u64(90),
            &[tok.to_string(), usdt.to_string(), wbnb.to_string()],
            to,
            &U256::from_u64(1_700_000_000)
        ).unwrap()),
        "0x791ac9470000000000000000000000000000000000000000000000000000000000000064000000000000000000000000000000000000000000000000000000000000005a00000000000000000000000000000000000000000000000000000000000000a00000000000000000000000002222222222222222222222222222222222222222000000000000000000000000000000000000000000000000000000006553f1000000000000000000000000000000000000000000000000000000000000000003000000000000000000000000111111111111111111111111111111111111111100000000000000000000000055d398326f99059ff775485246999027b3197955000000000000000000000000bb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c"
    );
    assert_eq!(
        hex_encode_0x(&abi::encode_get_amounts_out(&U256::from_u64(100), &[wbnb.to_string(), tok.to_string()]).unwrap()),
        "0xd06ca61f000000000000000000000000000000000000000000000000000000000000006400000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000002000000000000000000000000bb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c0000000000000000000000001111111111111111111111111111111111111111"
    );
    assert_eq!(
        hex_encode_0x(&abi::encode_get_pair(wbnb, tok).unwrap()),
        "0xe6a43905000000000000000000000000bb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c0000000000000000000000001111111111111111111111111111111111111111"
    );
    assert_eq!(hex_encode_0x(&abi::encode_get_reserves()), "0x0902f1ac");
    assert_eq!(hex_encode_0x(&abi::encode_decimals()), "0x313ce567");
}

#[test]
fn abi_decoders_token_state_trybuy_trysell_arrays() {
    let tok = "0x1111111111111111111111111111111111111111";
    let wbnb = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
    let to = "0x2222222222222222222222222222222222222222";

    let state_words = vec![
        word_u64(1),
        word_u64(2),
        word_u64(3),
        word_u64(4),
        word_u64(5),
        word_u64(6),
        word_u64(7),
        word_u64(8),
        word_u64(9),
        word_addr(tok),
        word_bool(true),
        word_u64(0),
        word_u64(301),
        word_u64(302),
        word_addr(to),
        word_u64(100),
        word_u64(2),
        word_u64(3),
    ];
    let state = abi::TokenV8State::decode(&encode_words(&state_words)).unwrap();
    assert_eq!(state.status, 1);
    assert_eq!(state.reserve, U256::from_u64(2));
    assert_eq!(state.quote_token_address, tok);
    assert_eq!(state.native_to_quote_swap_enabled, true);
    assert_eq!(state.buy_tax_rate, U256::from_u64(301));
    assert_eq!(state.sell_tax_rate, U256::from_u64(302));
    assert_eq!(state.pool, to);
    assert_eq!(state.progress, U256::from_u64(100));
    assert_eq!(state.lp_fee_profile, 2);
    assert_eq!(state.dex_id, 3);

    let try_buy = abi::TryBuyQuote::decode(&encode_words(&[
        word_addr(tok),
        word_addr(wbnb),
        word_u64(1000),
        word_u64(2000),
        word_u64(300),
        word_u64(400),
        word_u64(500),
        word_u64(600),
    ]))
    .unwrap();
    assert_eq!(try_buy.token_manager, tok);
    assert_eq!(try_buy.estimated_amount, U256::from_u64(1000));
    assert_eq!(try_buy.amount_msg_value, U256::from_u64(400));
    assert_eq!(try_buy.amount_funds, U256::from_u64(600));

    let try_sell = abi::TrySellQuote::decode(&encode_words(&[
        word_addr(tok),
        word_addr(wbnb),
        word_u64(2000),
        word_u64(150),
    ]))
    .unwrap();
    assert_eq!(try_sell.funds, U256::from_u64(2000));
    assert_eq!(try_sell.fee, U256::from_u64(150));

    // dynamic uint256[]: offset 0x20, len 3, elements
    let arr = abi::decode_u256_array(&encode_words(&[
        word_u64(32),
        word_u64(3),
        word_u64(100),
        word_u64(200),
        word_u64(300),
    ]))
    .unwrap();
    assert_eq!(arr, vec![U256::from_u64(100), U256::from_u64(200), U256::from_u64(300)]);

    let (r0, r1, ts) = abi::decode_three_u112(&encode_words(&[
        word_u64(111),
        word_u64(222),
        word_u64(333),
    ]))
    .unwrap();
    assert_eq!((r0.as_u64(), r1.as_u64(), ts), (Some(111), Some(222), 333));
}

#[test]
fn gas_price_and_limit_strategies() {
    let chain = parse_units("0.05", 9).unwrap();
    let max = parse_units("10", 9).unwrap();
    assert_eq!(apply_gas_bid(&chain, &max, 4.0, 0.2).unwrap(), parse_units("0.2", 9).unwrap());
    let c01 = parse_units("0.1", 9).unwrap();
    assert_eq!(apply_gas_bid(&c01, &max, 4.0, 0.2).unwrap(), parse_units("0.4", 9).unwrap());
    let c3 = parse_units("3", 9).unwrap();
    assert_eq!(apply_gas_bid(&c3, &max, 4.0, 0.2).unwrap(), max);
    assert_eq!(apply_gas_bid(&chain, &max, 0.0, 0.0).unwrap(), chain);
    assert_eq!(apply_gas_bid(&chain, &max, 1.0, 0.0).unwrap(), chain);
    // multiplier only
    assert_eq!(apply_gas_bid(&c01, &max, 2.0, 0.0).unwrap(), parse_units("0.2", 9).unwrap());
    // min only
    assert_eq!(apply_gas_bid(&chain, &max, 0.0, 0.3).unwrap(), parse_units("0.3", 9).unwrap());

    let rpc = FakeRpc::new();
    let logs: RefCell<Vec<(LogLevel, String)>> = RefCell::new(Vec::new());
    let params = GasPriceParams {
        class_name: "FourMemeDirectTrader".into(),
        gas_strategy: "dynamic".into(),
        gas_bid_multiplier: 4.0,
        gas_bid_min_gwei: 0.2,
        trading_max_gas_price: 10.0,
    };
    let mut emit = |lvl: LogLevel, msg: &str| logs.borrow_mut().push((lvl, msg.to_string()));
    assert_eq!(resolve_gas_price(rpc.as_ref(), &params, None, &mut emit).unwrap(), parse_units("0.2", 9).unwrap());

    // pinned
    let mut pinned = params.clone_pinned();
    pinned.gas_strategy = "pinned".into();
    assert_eq!(resolve_gas_price(rpc.as_ref(), &pinned, Some(5.0), &mut emit).unwrap(), parse_units("5", 9).unwrap());

    // fee error → fallback max + warning
    rpc.set_fee_data(Err(RpcError::new("boom")));
    logs.borrow_mut().clear();
    assert_eq!(resolve_gas_price(rpc.as_ref(), &params, Some(3.0), &mut emit).unwrap(), parse_units("3", 9).unwrap());
    assert!(logs.borrow().iter().any(|(l, m)| *l == LogLevel::Warn && m.contains("getFeeData 失败，gasPrice 回落上限 3 gwei: boom")));

    // fee < 0.01 gwei → max
    rpc.set_fee_data(Ok(FeeData {
        gas_price: Some(U256::from_u64(9_999_999)),
        ..Default::default()
    }));
    assert_eq!(resolve_gas_price(rpc.as_ref(), &params, None, &mut emit).unwrap(), max);
    // fee > max → max
    rpc.set_fee_data(Ok(FeeData {
        gas_price: Some(parse_units("100", 9).unwrap()),
        ..Default::default()
    }));
    assert_eq!(resolve_gas_price(rpc.as_ref(), &params, None, &mut emit).unwrap(), max);
    // fee 0 → max
    rpc.set_fee_data(Ok(FeeData {
        gas_price: None,
        ..Default::default()
    }));
    assert_eq!(resolve_gas_price(rpc.as_ref(), &params, None, &mut emit).unwrap(), max);

    // gas limit
    logs.borrow_mut().clear();
    let fixed = resolve_gas_limit(
        rpc.as_ref(),
        "0xfrom",
        "0xto",
        &[],
        &U256::ZERO,
        U256::from_u64(600_000),
        U256::from_u64(900_000),
        "fixed",
        &mut emit,
    );
    assert_eq!(fixed, U256::from_u64(600_000));
    assert!(logs.borrow().iter().any(|(_, m)| m == "⛽ gasLimit 固定档 600000（跳过 estimateGas；cap 900000）"));
    let fixed_capped = resolve_gas_limit(
        rpc.as_ref(),
        "0xfrom",
        "0xto",
        &[],
        &U256::ZERO,
        U256::from_u64(1_000_000),
        U256::from_u64(900_000),
        "fixed",
        &mut emit,
    );
    assert_eq!(fixed_capped, U256::from_u64(900_000));

    rpc.set_estimate(Box::new(|_| Ok(U256::from_u64(200_000))));
    let est = resolve_gas_limit(
        rpc.as_ref(),
        "0xfrom",
        "0xto",
        &[],
        &U256::ZERO,
        U256::from_u64(600_000),
        U256::from_u64(900_000),
        "estimate",
        &mut emit,
    );
    assert_eq!(est, U256::from_u64(260_000));

    rpc.set_estimate(Box::new(|_| Ok(U256::from_u64(1_000_000))));
    let est_cap = resolve_gas_limit(
        rpc.as_ref(),
        "0xfrom",
        "0xto",
        &[],
        &U256::ZERO,
        U256::from_u64(600_000),
        U256::from_u64(900_000),
        "estimate",
        &mut emit,
    );
    assert_eq!(est_cap, U256::from_u64(900_000));

    rpc.set_estimate(Box::new(|_| Err(RpcError::new("estimate boom"))));
    logs.borrow_mut().clear();
    let est_fail = resolve_gas_limit(
        rpc.as_ref(),
        "0xfrom",
        "0xto",
        &[],
        &U256::ZERO,
        U256::from_u64(1_000_000),
        U256::from_u64(900_000),
        "estimate",
        &mut emit,
    );
    assert_eq!(est_fail, U256::from_u64(1_000_000)); // fallback NOT capped
    assert!(logs.borrow().iter().any(|(l, m)| *l == LogLevel::Warn && m.contains("estimateGas 失败，gasLimit 回落固定值 1000000: estimate boom")));
}

trait GasParamsExt {
    fn clone_pinned(&self) -> GasPriceParams;
}
impl GasParamsExt for GasPriceParams {
    fn clone_pinned(&self) -> GasPriceParams {
        GasPriceParams {
            class_name: self.class_name.clone(),
            gas_strategy: self.gas_strategy.clone(),
            gas_bid_multiplier: self.gas_bid_multiplier,
            gas_bid_min_gwei: self.gas_bid_min_gwei,
            trading_max_gas_price: self.trading_max_gas_price,
        }
    }
}

#[test]
fn config_deep_merge_and_validation() {
    let def = default_config();
    assert_eq!(def["network"]["chainId"], 56);
    assert_eq!(def["trading"]["maxGasPrice"], 10);
    assert_eq!(def["minAmount"], "0.001");
    assert_eq!(def["enabled"], false);
    // arrays/null overwrite; nested merges
    let merged = deep_merge(&json!({"a": {"x": 1, "y": 2}, "arr": [1], "n": {"z": 1}}), &json!({"a": {"y": 3}, "arr": [9, 8], "n": null}));
    assert_eq!(merged["a"]["x"], 1);
    assert_eq!(merged["a"]["y"], 3);
    assert_eq!(merged["arr"], json!([9, 8]));
    assert_eq!(merged["n"], serde_json::Value::Null);

    let m = validate_and_merge_config(&json!({"trading": {"maxGasPrice": 5}}));
    assert_eq!(m["trading"]["maxGasPrice"], 5);
    assert_eq!(m["trading"]["maxGasLimit"], 500000);
    let settings = BaseSettings::from_merged(&m);
    assert_eq!(settings.gas_strategy, "dynamic");
    assert_eq!(settings.gas_limit_strategy, "fixed");
    assert_eq!(settings.gas_bid_multiplier, 4.0);
    assert_eq!(settings.gas_bid_min_gwei, 0.2);
    let s0 = BaseSettings::from_merged(&json!({"trading": {"gasBidMultiplier": 0, "gasBidMinGwei": 0}}));
    assert_eq!(s0.gas_bid_multiplier, 0.0);
    assert_eq!(s0.gas_bid_min_gwei, 0.0);

    assert!(validate_config(&json!({"network": {}, "trading": {}, "minAmount": "0.001", "maxAmount": "0.1"})).valid);
    let bad = validate_config(&json!({"trading": {"maxGasPrice": 0, "maxGasLimit": 0}, "minAmount": "0", "maxAmount": "0"}));
    assert!(!bad.valid);
    assert!(bad.errors.contains(&"Network configuration is required".to_string()));
    assert!(bad.errors.contains(&"Max gas price must be greater than 0".to_string()));
    assert!(bad.errors.contains(&"Max gas limit must be greater than 0".to_string()));
    assert!(bad.errors.contains(&"Min amount must be greater than 0".to_string()));
    assert!(bad.errors.contains(&"Max amount must be greater than min amount".to_string()));
}

#[test]
fn trader_factory_registry_and_config_contract() {
    let types = get_supported_trader_types();
    assert_eq!(types, vec!["fourmeme", "pancakeswap-v2", "flap"]);
    let info = get_factory_info();
    assert_eq!(info["totalRegistered"], 3);
    assert_eq!(info["version"], "1.0.0 (简化版)");
    let names: Vec<String> = info["registeredTraders"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["type"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(names, vec!["fourmeme", "pancakeswap-v2", "flap"]);
    assert!(!serde_json::to_string(&info).unwrap().contains("gang"));

    let mut f = TraderFactory::new_empty();
    assert_eq!(
        f.create_trader("GANG", None, default_deps().3).err().unwrap(),
        "不支持的交易器类型: GANG. 支持的类型: "
    );
    let mut f = TraderFactory::new_default();
    let err = f.create_trader("gang", None, default_deps().3).err().unwrap();
    assert_eq!(err, "不支持的交易器类型: gang. 支持的类型: fourmeme, pancakeswap-v2, flap");
    assert_eq!(f.get_amm_config("nope").unwrap_err(), "Unsupported AMM type: nope");
    let cfg = f.get_amm_config("FOURMEME").unwrap();
    assert_eq!(cfg["name"], "FourMeme Direct Trader");
    assert_eq!(cfg["priority"], 10);
    // Flap constructor maxTaxBps validation wrapped by factory
    let err = f
        .create_trader("flap", Some(&json!({"maxTaxBps": -1})), default_deps().3)
        .err()
        .unwrap();
    assert_eq!(err, "创建交易器失败: maxTaxBps 非法: -1（须为 ≥0 的 bps 数字）");

    // Global free function happy path
    let deps = default_deps().3;
    let trader = create_trader("fourmeme", None, deps).unwrap();
    assert_eq!(trader.kind(), "fourmeme");

    let v = validate_trader_config("fourmeme", &json!({"network": {"rpcUrl": "x"}}));
    assert_eq!(v["valid"], true);
    assert_eq!(v["warnings"][0], "enabled 未设置，将使用默认值 true");
    let v2 = validate_trader_config("x", &json!({"enabled": true, "trading": {"defaultSlippage": 2}}));
    assert_eq!(v2["valid"], false);
    assert_eq!(v2["errors"][0], "必须提供 network、chain 或 blockchain 配置");
    assert_eq!(v2["errors"][1], "defaultSlippage 必须在 0-1 之间");
}


#[test]
fn uint_ethers_v6_format_units_oracle() {
    // Independent oracle: ethers 6.16.0 formatUnits on node.
    assert_eq!(format_units(&U256::ZERO, 0), "0");
    assert_eq!(format_units(&U256::ZERO, 1), "0.0");
    assert_eq!(format_units(&U256::ZERO, 18), "0.0");
    assert_eq!(format_units(&U256::ZERO, 20), "0.0");
    assert_eq!(format_units(&U256::from_u64(120), 1), "12.0");
    assert_eq!(format_units(&U256::from_u64(100), 2), "1.0");
    assert_eq!(format_units(&parse_ether("1").unwrap(), 18), "1.0");
    assert_eq!(
        format_units(&parse_units("0.00015", 18).unwrap(), 18),
        "0.00015"
    );
    assert_eq!(
        format_units(&parse_units("1.000000000000000001", 18).unwrap(), 18),
        "1.000000000000000001"
    );
    assert_eq!(
        format_units(&parse_units("0.00000000000000001", 18).unwrap(), 20),
        "0.0000000000000000001"
    );
    assert_eq!(U256::from_u64(1).to_hex_minimal(), "0x1");
    assert_eq!(U256::from_u64(0x123).to_hex_minimal(), "0x123");
    assert_eq!(U256::ZERO.to_hex_minimal(), "0x0");
    assert_eq!(format_ether(&U256::ZERO), "0.0");
    assert_eq!(format_ether(&parse_ether("1").unwrap()), "1.0");
    assert_eq!(format_ether(&parse_ether("1.23").unwrap()), "1.23");
    assert_eq!(
        format_ether(&parse_units("0.00015", 18).unwrap()),
        "0.00015"
    );
}

#[test]
fn uint_wide_mul_overflow_and_512_div_vectors() {
    // MAX * MAX must return None (no debug panic / release wrap).
    let max = U256::max_value();
    assert_eq!(max.checked_mul(&max), None);
    assert_eq!(max.mul_wide(&max), [1, 0, 0, 0, 0xfffffffffffffffe, u64::MAX, u64::MAX, u64::MAX]);
    let half = U256::from_hex_str("7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff").unwrap();
    assert_eq!(half.checked_mul(&half), None);
    assert_eq!(max.checked_mul(&U256::ONE), Some(max));
    assert_eq!(max.checked_mul(&U256::from_u64(2)), None);

    // MAX / (2^255 + 1) = (1, 2^255 - 2)
    let d = U256::from_hex_str("8000000000000000000000000000000000000000000000000000000000000001").unwrap();
    let (q, r) = max.div_rem(&d).unwrap();
    assert_eq!(q, U256::ONE);
    assert_eq!(
        r.to_dec_string(),
        "57896044618658097711785492504343953926634992332820282019728792003956564819966"
    );
    assert_eq!(max.mul_div_floor(&U256::ONE, &d), Some(U256::ONE));

    // 2^200 * 2^200 / (2^255 + 1) = 0x1ffffffffffffffffffffffffffffffffffff
    let a = U256::from_hex_str(
        "100000000000000000000000000000000000000000000000000",
    )
    .unwrap();
    let expected_q = U256::from_hex_str("1ffffffffffffffffffffffffffffffffffff").unwrap();
    assert_eq!(a.mul_div_floor(&a, &d), Some(expected_q));
    assert_eq!(
        a.checked_mul(&a),
        None,
        "2^400 overflows 256 bits but mul_div_floor keeps 512-bit intermediate"
    );

    // BigInt oracle division vectors (n / d -> q, r in hex).
    let vectors: [(&str, &str, &str, &str); 6] = [
        ("289e98ffc7919286680f900", "1", "289e98ffc7919286680f900", "0"),
        (
            "e038584af63ac8332714b6e6bbaa6fe49a464f",
            "e03859",
            "ffffff314d6686b37a465db69829e8f1",
            "339286",
        ),
        (
            "4d5b260b157ebfad3f33e7a4f3827f8d855afac8ae76200f620e32",
            "4d5b260b157ebfad3f33e7",
            "1000000000000000000000221e291bf18",
            "2b5602e009268055e4d78a",
        ),
        (
            "b36951db34093dfc083ac6ae03d878cc9849aa6b64cde574041a5dd66bc8ce19",
            "b36951db34093dfc083ac6ae03d878cd",
            "ffffffffffffffffffffffffffffffff",
            "4bb2fc4698d723700c5524846fa146e6",
        ),
        (
            "b56e162ac79693d97497805aef4839f5d4ef4dbf1abc19704ba6c11ce87f22b4",
            "b56e162ac79693d97497805aef4839f5",
            "100000000000000000000000000000001",
            "1f81379453258596d70f40c1f936e8bf",
        ),
        (
            "3dc5357a28fd7a2d1a30848b6a920d8bc3a5a2e06ef17b7dfb5c7edb8abbe6f3",
            "3dc5357a28fd7a2d1a30848b6a920d8b",
            "100000000000000000000000000000003",
            "a560271f3f90cf6accaf1394b05be52",
        ),
    ];
    for (n, dv, qh, rh) in vectors {
        let n = U256::from_hex_str(n).unwrap();
        let dv = U256::from_hex_str(dv).unwrap();
        let (q, r) = n.div_rem(&dv).unwrap();
        assert_eq!(q, U256::from_hex_str(qh).unwrap(), "q for {:?}", n.to_hex_minimal());
        assert_eq!(r, U256::from_hex_str(rh).unwrap(), "r for {:?}", n.to_hex_minimal());
    }
    // 256x256 product matches BigInt mul_div_floor with d=1 only when fitting;
    // check exact product limbs via 512 division by 1 is not exposed, but
    // checked_mul round-trip validates mul_wide for large values.
    let x = U256::from_hex_str("f123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef").unwrap();
    let y = U256::from_hex_str("00000000000000000000000000000001ffffffffffffffffffffffffffffffff").unwrap();
    let w = x.mul_wide(&y);
    // Reconstruct low 256 bits using mod 2^256 and verify through div_rem identity:
    // (x*y) / d where d = 2^256-1 yields relation with high limbs.
    let lo = U256([w[0], w[1], w[2], w[3]]);
    let hi = U256([w[4], w[5], w[6], w[7]]);
    // low 256 bits must equal (x * y) mod 2^256; check x*y = hi*2^256 + lo via
    // modular identity: (hi*2^256 + lo) mod (2^256-1) = (hi+lo) mod (2^256-1).
    let modulus = U256::from_hex_str("ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff").unwrap();
    let sum = hi.checked_add(&lo).unwrap();
    let (_, lhs_mod) = sum.div_rem(&modulus).unwrap();
    // BigInt oracle: floor(x*y / (2^256-1)) and x*y mod (2^256-1).
    let prod_q = x.mul_div_floor(&y, &modulus).unwrap();
    assert_eq!(
        prod_q,
        U256::from_hex_str("1e2468acf13579bde02468acf13579bdd").unwrap()
    );
    assert_eq!(
        lhs_mod,
        U256::from_hex_str("1123456789abcdef0123456789abcdf0e123456789abcdef0123456789abcdee")
            .unwrap()
    );
}

#[test]
fn uint_mul_div_floor_bigint_fuzz_vectors() {
    // 24/48/64/255-bit operands, high divisors near 2^255, and quotient
    // overflow cases (None), generated with Node BigInt.
    let vectors: [(&str, &str, &str, Option<&str>); 12] = [
        ("9dd7caeb20085968", "4e5109a62499b6ff1e", "80000000000000000000000000000000000000000000277566b0593276e814a6", Some("0")),
        ("139408dd838e6906633685", "9dd7cae2f4a98b742e3883f", "272884d162b61e03bdc1f023a", Some("4eeafd7da0cf13d6c612")),
        ("277566b22c134b86a5672efa06b", "139408dcbbf7a453907cfb2bd0a21", "2775f2bac802167d758f59b9d381ab", Some("1393c3629d0dd18e25fbdd253a")),
        ("4e5109a62499b6b14f47ea524aed7604", "277566b0593276cf61e7c49a1687c85f3e", "8000000000000000000000000000139408dd838e6915f72dcc8b559dc95633de", Some("18")),
        ("9dd7cae2f4a98be9f96fb6ce50bb4defefb30", "4e5109a2c56c3c492ac4138b8efe1b34c53a281", "277566b22c134ba1d026e9b0a7d78b7896f30237", Some("139487e38fa0fd03e6db1cb374ef2935ecf26")),
        ("139408dcbbf7a4400467b398fbbdb43e287685a0bbd", "9dd7caeb20085968016a5a0dad7f518ff863dcfd7ad7", "272884d3124cdb7f8f000ebfbabfaf7edc7834b24898a", Some("4eeafd7b2c1e7c59bc3f573038690e6afc9188a25a")),
        ("277566b0593276e814a601a594a8354831d024b9419f9a10", "139408dd838e690663368500067752c81871ae99258295bb59", "80000000000009dd7cae2f4a98b742e3883f01bc40d9df42b6b17ae13a2c33d2", Some("6090fb888d0ff4cb096e53d546c1ab4f8")),
        ("4e5109a2c56c3c077b83e04740073e2206526e2fb0c791223c03f", "277566b22c134b86a5672efa06b039e336bff2cb4b28e687bc23e50", "272811b977ef48a720f9f657a144073c38aae4684ad0681116020f1", Some("4eebb55ac8da92dcec339134c7ebe863cf7ac317e3b57fe567113")),
        ("9dd7caeb200859f5d63d66e74e0631d767ef71e12823a89552d0700351", "4e5109a62499b6b14f47ea524aed385509a21faab5836b19cd24f5059304", "277566b0593276cf61e7c49a1687ef2a58b0419c150c0cfc8ca0f1d8f7f7", Some("139487e6528aa0584cfae7191d4e94b8bfef82ad569f60540d998a65f60")),
        ("139408dd838e6915f72dcc8b559ddac23b0390c7d15843f78381b671adddf734", "dd7cae2f4a98be9f96fb6ce50bbd0382551696d6eac704ea587b23e01087fe02", "909a2c56c3c492ac4138b8efe5565cc98a32d35d5881d37e86d82681a751437d", Some("1dfced09d3f33b5acc5c3d2ccc351a3eb270f3f02b42edc71ee6de0fca9da95e")),
        ("6b22c134ba1d026e9b0a7d7ac0df04109512d04fe0e4580bf43e03e126f70583", "cbbf7a4400467b398fbbda7aa20aa2dc3174cac44d0139df13ca6c8be45b7ee1", "802165a005a96836b5ff3160ca21848ba55080daf3ec62f7761d5db5d403f", None),
        ("99b6ff1e001d7f757f10acb15603ac2e686599757517fdf037a3f7a71e847001", "76e814a601a594a8123d57605afe51c7d784775e1916716913ab083a48922eb9", "cc66d0a000cee82b821587d0688b2ea076a0f7d76cfa5046c9805291d0b6", None),
    ];
    for (a, b, d, expect) in vectors {
        let a = U256::from_hex_str(a).unwrap();
        let b = U256::from_hex_str(b).unwrap();
        let d = U256::from_hex_str(d).unwrap();
        let got = a.mul_div_floor(&b, &d);
        match expect {
            Some(q) => assert_eq!(got, Some(U256::from_hex_str(q).unwrap())),
            None => assert_eq!(got, None),
        }
    }
}
