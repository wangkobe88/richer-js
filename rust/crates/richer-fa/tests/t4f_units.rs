//! Focused M1-T4f unit tests: 36 keys / four-state PositionState / partial
//! seeds / TimeMs fractional / premise & latch APIs / hard-exit getters /
//! slam replay / burst API / processTick error propagation.

use std::sync::{Arc, Mutex};

use richer_core::jsnum::{self, JsValue};
use richer_fa::position::note_slam_event;
use richer_fa::types::{
    BuyState, EntryPremiseInput, FactorValue, FaError, FaTick, JsField, JsOptF64, PremiseArg,
    ProcessOptions, TokenInfo, T4A_KEYS, T4F_KEYS,
};
use richer_fa::{FaConfig, FactorAggregator, FactorMap, SharedFaState};
use serde_json::{json, Value};

const T0: f64 = 1_700_000_000_000.0;

fn make_fa() -> FactorAggregator {
    FactorAggregator::new_simple(
        FaConfig::default(),
        Arc::new(Mutex::new(SharedFaState::default())),
    )
}

fn register(fa: &mut FactorAggregator, token: &str, supply: f64) {
    fa.register_token(
        token,
        &TokenInfo {
            created_at_ms: Some(T0),
            total_supply: Some(supply),
            platform: Some("fourmeme".to_string()),
            ..Default::default()
        },
        T0,
    );
}

fn mk_tick(
    token: &str,
    trade: &str,
    wallet: Option<&str>,
    price_bnb: f64,
    price_usd: Option<f64>,
    bnb: f64,
    tok: f64,
    blk: Option<i64>,
    ts: f64,
    li: Option<i64>,
) -> FaTick {
    FaTick {
        token_address: token.to_string(),
        trade_type: Some(JsValue::Str(trade.to_string())),
        trader_address: wallet.map(|s| s.to_string()),
        sender_address: wallet.map(|s| s.to_string()),
        price_bnb,
        price_usd,
        bnb_amount: bnb,
        token_amount: tok,
        block_number: blk,
        timestamp: Some(ts),
        tx_hash: Some(format!("0x{}_{}", ts, li.unwrap_or(0))),
        log_index: li,
        ..Default::default()
    }
}

fn build(fa: &mut FactorAggregator, token: &str, now: f64) -> FactorMap {
    fa.build_factor_map(token, now).expect("factor map")
}

fn num(f: &FactorMap, key: &str) -> f64 {
    match f.get(key) {
        Some(FactorValue::Number(x)) => *x,
        other => panic!("factor {} not number: {:?}", key, other),
    }
}

fn opt_num(f: &FactorMap, key: &str) -> Option<f64> {
    match f.get(key) {
        Some(FactorValue::Number(x)) => Some(*x),
        Some(FactorValue::Null) => None,
        other => panic!("factor {} unexpected: {:?}", key, other),
    }
}

fn buy_state(price_bnb: f64, price_usd: Option<f64>, buy_time: Option<f64>, signal_at: Option<f64>) -> BuyState {
    BuyState {
        buy_price_bnb: Some(price_bnb),
        buy_price_usd: price_usd,
        buy_time,
        buy_signal_at: signal_at,
        buy_executed_price_bnb: None,
    }
}

#[test]
fn t4f_keys_hash_empty_defaults_and_probe() {
    assert_eq!(T4F_KEYS.len(), 36);
    let mut sorted = T4F_KEYS.to_vec();
    sorted.sort();
    // sha256(sorted(keys).join("\n")) from spec §0.1 (computed via JS oracle).
    assert_eq!(
        sorted,
        vec![
            "boughtByPointType", "buyExecutedAt", "buyExecutedPriceBnb", "buyPrice",
            "buyPriceBnb", "buySignalAt", "drawdownFromHighestSinceLastBuy",
            "entryActTotalBnb30s", "entryMarketCap", "entryPremiseFailed",
            "entrySmallSellBundleWallets", "entryWeakZhuangShape", "highestHolderCountSinceLastBuy",
            "highestPriceSinceLastBuy", "holdDuration", "holderDrawdownFromHighestSinceLastBuy",
            "lastExitKind", "lastExitWeakZhuang", "mcapPeakBnb", "mcapRiseHalfSec",
            "peakMarketCapSinceLastBuy", "peakProfitPct", "profitPercent", "realHoldDuration",
            "rebought", "secSinceEntrySmallSellBundle", "secSinceLastExit", "secSinceMcapPeak",
            "secSincePeak", "sinceEntryEqualBundleWallets", "sinceEntryFamousLaunchZoneBuyBnb",
            "sinceEntryFamousLaunchZoneNetBnb", "sinceEntryFamousLaunchZoneSellBnb",
            "sinceEntryFamousNearLaunchBuyBnb", "sinceEntryFamousNearLaunchBuys",
            "tokenAgeAtMcap40Sec",
        ]
    );
    assert!(T4F_KEYS.iter().all(|k| !T4A_KEYS.contains(k)));

    let mut fa = make_fa();
    let probe = fa.get_factor_keys(T0);
    assert_eq!(probe.len(), 38 + 82 + 57 + 23 + 75 + 81 + 36 + 31 + 67);
    for k in T4F_KEYS.iter() {
        assert!(probe.contains(*k), "probe missing T4f key {}", k);
    }

    register(&mut fa, "0xt", 1e9);
    fa.process_tick(
        &mk_tick("0xt", "buy", Some("0xw"), 1e-8, Some(7.45e-6), 0.1, 1e5, Some(1), T0 + 1000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    let f = build(&mut fa, "0xt", T0 + 2000.0);
    let mut zero = 0;
    let mut null = 0;
    for k in T4F_KEYS.iter() {
        let v = f.get(k).unwrap_or_else(|| panic!("missing T4f key {}", k));
        match v {
            FactorValue::Number(x) if *x == 0.0 => zero += 1,
            FactorValue::Null => null += 1,
            other => panic!("unexpected default for {}: {:?}", k, other),
        }
    }
    assert_eq!(zero, 7);
    assert_eq!(null, 29);
}

#[test]
fn t4f_basic_position_and_rise() {
    let mut fa = make_fa();
    register(&mut fa, "0xt", 1e9);
    fa.process_tick(
        &mk_tick("0xt", "buy", Some("w"), 1e-8, Some(7.45e-6), 0.1, 1e5, Some(1), T0 + 1000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    let mut bs = buy_state(1e-8, Some(7.45e-6), Some(T0 + 2000.0), Some(T0 + 1000.0));
    bs.buy_executed_price_bnb = Some(1.1e-8);
    fa.set_buy_state("0xt", &bs, "default", T0 + 2000.0);
    let f = build(&mut fa, "0xt", T0 + 62000.0);
    assert_eq!(num(&f, "buyPrice"), 7.45e-6);
    assert_eq!(num(&f, "buyPriceBnb"), 1e-8);
    assert_eq!(num(&f, "buySignalAt"), T0 + 1000.0);
    assert_eq!(num(&f, "buyExecutedAt"), T0 + 2000.0);
    assert_eq!(num(&f, "buyExecutedPriceBnb"), 1.1e-8);
    assert_eq!(num(&f, "holdDuration"), 61.0);
    assert_eq!(num(&f, "realHoldDuration"), 60.0);
    assert_eq!(num(&f, "profitPercent"), 0.0);
    assert_eq!(num(&f, "highestPriceSinceLastBuy"), 7.45e-6);
    assert_eq!(num(&f, "drawdownFromHighestSinceLastBuy"), 0.0);
    assert_eq!(num(&f, "peakMarketCapSinceLastBuy"), 10.0);
    assert_eq!(num(&f, "entryMarketCap"), 10.0);
    assert_eq!(num(&f, "highestHolderCountSinceLastBuy"), 1.0);
    assert_eq!(num(&f, "holderDrawdownFromHighestSinceLastBuy"), 0.0);
    assert_eq!(num(&f, "peakProfitPct"), 0.0);
    assert_eq!(num(&f, "secSincePeak"), 60.0);
    assert_eq!(num(&f, "mcapPeakBnb"), 10.0);
    assert_eq!(num(&f, "secSinceMcapPeak"), 60.0);
    assert_eq!(num(&f, "mcapRiseHalfSec"), 0.0);
    assert_eq!(opt_num(&f, "tokenAgeAtMcap40Sec"), None);
    assert_eq!(opt_num(&f, "sinceEntryEqualBundleWallets"), Some(0.0));
    assert_eq!(opt_num(&f, "sinceEntryFamousLaunchZoneBuyBnb"), Some(0.0));
    assert_eq!(opt_num(&f, "sinceEntryFamousLaunchZoneNetBnb"), Some(0.0));
    assert_eq!(opt_num(&f, "sinceEntryFamousLaunchZoneSellBnb"), Some(0.0));
    assert_eq!(opt_num(&f, "sinceEntryFamousNearLaunchBuyBnb"), Some(0.0));
    assert_eq!(opt_num(&f, "sinceEntryFamousNearLaunchBuys"), Some(0.0));
    assert_eq!(opt_num(&f, "secSinceEntrySmallSellBundle"), None);
    assert_eq!(opt_num(&f, "entrySmallSellBundleWallets"), Some(0.0));
    assert!(matches!(f.get("entryActTotalBnb30s"), Some(FactorValue::Null)));
    assert!(matches!(f.get("entryWeakZhuangShape"), Some(FactorValue::Null)));
    assert_eq!(num(&f, "entryPremiseFailed"), 0.0);
    assert!(matches!(f.get("boughtByPointType"), Some(FactorValue::Null)));
    assert!(matches!(f.get("lastExitKind"), Some(FactorValue::Null)));
    assert!(matches!(f.get("secSinceLastExit"), Some(FactorValue::Null)));
    assert!(matches!(f.get("lastExitWeakZhuang"), Some(FactorValue::Null)));
    assert!(matches!(f.get("rebought"), Some(FactorValue::Null)));

    // Subsequent reliable price 1.5e-8 @ T0+30000, build T0+40000.
    fa.process_tick(
        &mk_tick("0xt", "buy", Some("w2"), 1.5e-8, Some(1.5e-8 * 745.0), 0.05, 1e4, Some(30), T0 + 30000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    let f2 = build(&mut fa, "0xt", T0 + 40000.0);
    assert_eq!(num(&f2, "profitPercent"), 49.999999999999986);
    assert_eq!(num(&f2, "peakProfitPct"), 49.999999999999986);
    assert_eq!(num(&f2, "drawdownFromHighestSinceLastBuy"), 0.0);
    assert_eq!(num(&f2, "secSincePeak"), 10.0);
    assert_eq!(num(&f2, "secSinceMcapPeak"), 10.0);
    assert_eq!(num(&f2, "mcapRiseHalfSec"), 14.0);
    assert_eq!(num(&f2, "mcapPeakBnb"), 14.999999999999998);
    assert_eq!(num(&f2, "peakMarketCapSinceLastBuy"), 14.999999999999998);
    assert_eq!(num(&f2, "highestPriceSinceLastBuy"), 0.000011174999999999999);
}

#[test]
fn t4f_fire_backfill_0xc7fe_shape() {
    let mut fa = make_fa();
    register(&mut fa, "0xt", 1e9);
    // Establish currentPriceBnb ~100 so markBuyFire peakAnyBnb starts 100.
    fa.process_tick(
        &mk_tick("0xt", "buy", Some("w0"), 100.0, Some(100.0), 0.1, 100.0, Some(1), T0 + 1000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    fa.mark_buy_fire("0xt", 100.0);
    fa.process_tick(
        &mk_tick("0xt", "buy", Some("w1"), 123.6, Some(123.6), 0.05, 10.0, Some(2), T0 + 5000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    fa.process_tick(
        &mk_tick("0xt", "buy", Some("w2"), 83.9, Some(83.9), 0.05, 10.0, Some(3), T0 + 12000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    let mut bs = buy_state(100.0, None, Some(T0 + 12000.0), Some(T0));
    bs.buy_executed_price_bnb = None;
    fa.set_buy_state("0xt", &bs, "default", T0 + 12000.0);
    let f = build(&mut fa, "0xt", T0 + 15000.0);
    assert_eq!(num(&f, "peakProfitPct"), 23.599999999999998);
    assert_eq!(num(&f, "drawdownFromHighestSinceLastBuy"), -32.119741100323616);
    assert_eq!(num(&f, "profitPercent"), -16.099999999999994);
    assert_eq!(num(&f, "highestPriceSinceLastBuy"), 123.6);
    assert_eq!(num(&f, "peakMarketCapSinceLastBuy"), 123600000000.0);
    assert_eq!(num(&f, "mcapPeakBnb"), 123600000000.0);
    assert_eq!(num(&f, "secSincePeak"), 10.0);
    assert_eq!(num(&f, "mcapRiseHalfSec"), 0.0);
    assert_eq!(num(&f, "tokenAgeAtMcap40Sec"), 5.0);
    assert!(fa.get_token_state("0xt").expect("st")._pending_buy_fire.is_none());
}

#[test]
fn t4f_mcap40_two_scenarios() {
    // Scenario A: entry already >= 40 BNB -> latch at setBuyState time.
    let mut fa = make_fa();
    register(&mut fa, "0xa", 1e9);
    let bs = buy_state(5e-8, None, Some(T0 + 5000.0), None);
    fa.set_buy_state("0xa", &bs, "default", T0 + 5000.0);
    let f = build(&mut fa, "0xa", T0 + 5000.0);
    assert_eq!(num(&f, "tokenAgeAtMcap40Sec"), 5.0);
    fa.process_tick(
        &mk_tick("0xa", "buy", Some("w"), 2e-8, None, 0.05, 1.0, Some(1), T0 + 10000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    fa.process_tick(
        &mk_tick("0xa", "buy", Some("w"), 4e-8, None, 0.05, 1.0, Some(2), T0 + 61000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    let f = build(&mut fa, "0xa", T0 + 61000.0);
    assert_eq!(num(&f, "tokenAgeAtMcap40Sec"), 5.0);

    // Scenario B: entry 10 BNB -> null -> 20 BNB null -> 40 BNB -> 61.
    let mut fa = make_fa();
    register(&mut fa, "0xb", 1e9);
    let bs = buy_state(1e-8, None, Some(T0 + 1000.0), None);
    fa.set_buy_state("0xb", &bs, "default", T0 + 1000.0);
    let f = build(&mut fa, "0xb", T0 + 1000.0);
    assert!(matches!(f.get("tokenAgeAtMcap40Sec"), Some(FactorValue::Null)));
    fa.process_tick(
        &mk_tick("0xb", "buy", Some("w"), 2e-8, None, 0.05, 1.0, Some(1), T0 + 10000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    let f = build(&mut fa, "0xb", T0 + 10000.0);
    assert!(matches!(f.get("tokenAgeAtMcap40Sec"), Some(FactorValue::Null)));
    fa.process_tick(
        &mk_tick("0xb", "buy", Some("w"), 4e-8, None, 0.05, 1.0, Some(2), T0 + 61000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    let f = build(&mut fa, "0xb", T0 + 61000.0);
    assert_eq!(num(&f, "tokenAgeAtMcap40Sec"), 61.0);
}

#[test]
fn t4f_holders_peak_and_drawdown() {
    let mut fa = make_fa();
    register(&mut fa, "0xh", 1e9);
    fa.process_tick(
        &mk_tick("0xh", "buy", Some("w1"), 1e-8, None, 0.1, 1000.0, Some(1), T0 + 1000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    let bs = buy_state(1e-8, None, Some(T0 + 1000.0), None);
    fa.set_buy_state("0xh", &bs, "default", T0 + 1000.0);
    // two new wallet buys -> holders=3
    fa.process_tick(
        &mk_tick("0xh", "buy", Some("w2"), 1e-8, None, 0.1, 1000.0, Some(2), T0 + 2000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    fa.process_tick(
        &mk_tick("0xh", "buy", Some("w3"), 1e-8, None, 0.1, 1000.0, Some(3), T0 + 2500.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    let f = build(&mut fa, "0xh", T0 + 3000.0);
    assert_eq!(num(&f, "highestHolderCountSinceLastBuy"), 3.0);
    assert_eq!(num(&f, "holderDrawdownFromHighestSinceLastBuy"), 0.0);
    // two wallets sell all -> holders=1
    fa.process_tick(
        &mk_tick("0xh", "sell", Some("w2"), 1e-8, None, 0.1, 1000.0, Some(4), T0 + 4000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    fa.process_tick(
        &mk_tick("0xh", "sell", Some("w3"), 1e-8, None, 0.1, 1000.0, Some(5), T0 + 4500.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    let f = build(&mut fa, "0xh", T0 + 5000.0);
    assert_eq!(num(&f, "highestHolderCountSinceLastBuy"), 3.0);
    assert_eq!(
        num(&f, "holderDrawdownFromHighestSinceLastBuy"),
        -66.66666666666666
    );
}

#[test]
fn t4f_partial_seed_four_state() {
    let mut fa = make_fa();
    register(&mut fa, "0xp", 1e9);
    // T4c minimal seed {buyTime, buySignalAt, buyPriceBnb}
    fa.patch_state_encoded(
        "0xp",
        &[
            (
                "_positions".to_string(),
                json!({"$jsMap": [["default", {
                    "buyTime": T0 + 1200.0,
                    "buySignalAt": T0 + 1200.0,
                    "buyPriceBnb": 1e-8
                }]]}),
            ),
            ("_lastPositionKey".to_string(), json!("default")),
        ],
    )
    .expect("patch");
    let st = fa.get_token_state("0xp").expect("st");
    let snap = st
        ._positions
        .get("default")
        .expect("pos")
        .to_encoded();
    assert_eq!(snap.as_object().map(|m| m.len()), Some(3));
    assert_eq!(snap.get("buyTime"), Some(&jsnum::encode_number(T0 + 1200.0)));
    let f = build(&mut fa, "0xp", T0 + 62000.0);
    assert_eq!(num(&f, "buyPrice"), 1e-8);
    assert_eq!(num(&f, "holdDuration"), 60.8);
    assert_eq!(num(&f, "realHoldDuration"), 60.8);
    assert_eq!(num(&f, "profitPercent"), 0.0);
    // highestPriceSinceLastBuy = NaN (undefined * implied)
    match f.get("highestPriceSinceLastBuy") {
        Some(FactorValue::Number(x)) => assert!(x.is_nan()),
        other => panic!("expected NaN, got {:?}", other),
    }
    assert!(matches!(f.get("drawdownFromHighestSinceLastBuy"), Some(FactorValue::Null)));
    assert!(matches!(f.get("highestHolderCountSinceLastBuy"), Some(FactorValue::Undefined)));
    assert_eq!(num(&f, "peakProfitPct"), 0.0);
    // getHolderFactors 30 keys
    let hf = fa.get_holder_factors("0xp", "default", T0 + 62000.0).expect("hf");
    assert_eq!(hf.fields.len(), 30);
    assert_eq!(hf.get("buyPrice"), Some(&FactorValue::Number(1e-8)));
    assert_eq!(hf.get("buyPriceBnb"), Some(&FactorValue::Number(1e-8)));
    assert!(matches!(hf.get("highestPriceSinceLastBuyBnb"), Some(FactorValue::Undefined)));
    assert!(matches!(hf.get("highestHolderCountSinceLastBuy"), Some(FactorValue::Undefined)));
    assert_eq!(fa.get_open_positions("0xp", T0 + 62000.0).len(), 1);
    assert_eq!(
        fa.get_open_positions("0xp", T0 + 62000.0)[0]
            .to_json()
            .as_object()
            .map(|m| m.len()),
        Some(31)
    );

    // Explicit Null slot + >=40 BNB tick
    let mut fa2 = make_fa();
    register(&mut fa2, "0xq", 1e9);
    fa2.patch_state_encoded(
        "0xq",
        &[
            (
                "_positions".to_string(),
                json!({"$jsMap": [["default", {
                    "buyTime": T0 + 1200.0,
                    "buySignalAt": T0 + 1200.0,
                    "buyPriceBnb": 1e-8,
                    "highestPriceSinceBuyBnb": null
                }]]}),
            ),
            ("_lastPositionKey".to_string(), json!("default")),
        ],
    )
    .expect("patch");
    fa2.process_tick(
        &mk_tick("0xq", "buy", Some("w"), 5e-8, None, 0.05, 1.0, Some(1), T0 + 2200.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    let pos = fa2
        .get_token_state("0xq")
        .expect("st")
        ._positions
        .get("default")
        .expect("pos")
        .clone();
    let enc = pos.to_encoded();
    assert_eq!(enc.as_object().map(|m| m.len()), Some(6));
    assert_eq!(enc.get("highestPriceSinceBuyBnb"), Some(&jsnum::encode_number(5e-8)));
    assert_eq!(
        enc.get("highestPriceSinceBuyAt"),
        Some(&jsnum::encode_number(T0 + 2200.0))
    );
    assert_eq!(enc.get("mcap40TokenAgeSec"), Some(&jsnum::encode_number(2.2)));

    // Missing/Undefined slots: price tick does not add keys.
    let mut fa3 = make_fa();
    register(&mut fa3, "0xr", 1e9);
    fa3.patch_state_encoded(
        "0xr",
        &[
            (
                "_positions".to_string(),
                json!({"$jsMap": [["default", {
                    "buyTime": T0 + 1200.0,
                    "buySignalAt": T0 + 1200.0,
                    "buyPriceBnb": 1e-8,
                    "highestPriceSinceBuyBnb": {"$jsUndefined": true}
                }]]}),
            ),
            ("_lastPositionKey".to_string(), json!("default")),
        ],
    )
    .expect("patch");
    fa3.process_tick(
        &mk_tick("0xr", "buy", Some("w"), 5e-8, None, 0.05, 1.0, Some(1), T0 + 2200.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    let enc3 = fa3
        .get_token_state("0xr")
        .expect("st")
        ._positions
        .get("default")
        .expect("pos")
        .to_encoded();
    assert_eq!(enc3.as_object().map(|m| m.len()), Some(4));
    assert!(matches!(
        fa3.get_token_state("0xr").unwrap()._positions.get("default").unwrap().highest_price_since_buy_bnb,
        JsField::Undefined
    ));

    // clearFirstBlockBuyerExit on partial pos adds two present null keys.
    fa2.clear_first_block_buyer_exit("0xq", None);
    let enc2 = fa2
        .get_token_state("0xq")
        .unwrap()
        ._positions
        .get("default")
        .unwrap()
        .to_encoded();
    assert_eq!(enc2.get("_fbExitAt"), Some(&Value::Null));
    assert_eq!(enc2.get("_fbExitWallet"), Some(&Value::Null));
}

#[test]
fn t4f_set_clear_multi_position() {
    let mut fa = make_fa();
    register(&mut fa, "0xm", 1e9);
    fa.set_buy_state("0xm", &buy_state(1e-8, Some(2e-6), Some(T0 + 1000.0), None), "p1", T0 + 1000.0);
    fa.set_buy_state("0xm", &buy_state(2e-8, None, Some(T0 + 2000.0), None), "p2", T0 + 2000.0);
    let f = build(&mut fa, "0xm", T0 + 3000.0);
    assert_eq!(num(&f, "buyPriceBnb"), 2e-8);
    assert_eq!(fa.get_token_state("0xm").unwrap()._last_position_key.as_deref(), Some("p2"));
    assert_eq!(fa.get_open_positions("0xm", T0 + 3000.0).len(), 2);
    // clear p2 -> falls back to p1 (last inserted remaining)
    fa.clear_buy_state("0xm", "p2");
    let f = build(&mut fa, "0xm", T0 + 3000.0);
    assert_eq!(num(&f, "buyPriceBnb"), 1e-8);
    assert_eq!(fa.get_token_state("0xm").unwrap()._last_position_key.as_deref(), Some("p1"));
    assert_eq!(fa.get_open_positions("0xm", T0 + 3000.0).len(), 1);
    // unknown key with non-empty map doesn't change last
    fa.clear_buy_state("0xm", "unknown");
    assert_eq!(fa.get_token_state("0xm").unwrap()._last_position_key.as_deref(), Some("p1"));
    // arm + premise get cleared when last position removed
    fa.arm_burst_cooldown("0xm", T0 + 1000.0, &["0xOwn".to_string()]);
    fa.set_entry_premise(
        "0xm",
        PremiseArg::Set(EntryPremiseInput {
            confirm_type_id: Some("mm".to_string()),
            since_ms: Some(T0 + 1000.0),
            timeout_ms: Some(3000.0),
            ..Default::default()
        }),
    );
    fa.clear_buy_state("0xm", "p1");
    assert!(fa.get_token_state("0xm").unwrap()._positions.is_empty());
    assert_eq!(fa.get_token_state("0xm").unwrap()._bc_arm, Some(None));
    assert!(fa.get_entry_premise("0xm").is_none());
    assert!(fa.get_holder_factors("0xm", "p1", T0).is_none());
    assert!(fa.get_open_positions("0xm", T0).is_empty());
}

#[test]
fn t4f_premise_state_machine_and_factor() {
    let mut fa = make_fa();
    register(&mut fa, "0xep", 1e9);
    assert!(!fa.set_entry_premise("unknown", PremiseArg::Clear));
    let ok = fa.set_entry_premise(
        "0xep",
        PremiseArg::Set(EntryPremiseInput {
            confirm_type_id: Some("mm".to_string()),
            since_ms: Some(T0 + 1500.0),
            timeout_ms: Some(3000.0),
            confirm_gate: None,
            confirm_condition: None,
            confirm_condition_invalid: false,
        }),
    );
    assert!(ok);
    let ep = fa.get_entry_premise("0xep").expect("premise");
    assert_eq!(ep.confirm_type_id, "mm");
    assert!(ep.confirm_gate);
    assert!(!ep.failed && !ep.confirmed && !ep.checking);
    assert_eq!(ep.confirmed_at_ms, None);

    // Invalid shapes reject without modifying existing
    for bad in [
        EntryPremiseInput { confirm_type_id: None, ..Default::default() },
        EntryPremiseInput { confirm_type_id: Some("".into()), since_ms: Some(T0), timeout_ms: Some(1.0), ..Default::default() },
        EntryPremiseInput { confirm_type_id: Some("mm".into()), since_ms: Some(f64::NAN), timeout_ms: Some(1.0), ..Default::default() },
        EntryPremiseInput { confirm_type_id: Some("mm".into()), since_ms: Some(T0), timeout_ms: Some(0.0), ..Default::default() },
        EntryPremiseInput { confirm_type_id: Some("mm".into()), since_ms: Some(T0), timeout_ms: Some(-1.0), ..Default::default() },
        EntryPremiseInput { confirm_type_id: Some("mm".into()), since_ms: Some(T0), timeout_ms: Some(1.0), confirm_condition: Some("   ".into()), ..Default::default() },
        EntryPremiseInput { confirm_type_id: Some("mm".into()), since_ms: Some(T0), timeout_ms: Some(1.0), confirm_condition_invalid: true, ..Default::default() },
    ] {
        assert!(!fa.set_entry_premise("0xep", PremiseArg::Set(bad)));
    }
    assert_eq!(fa.get_entry_premise("0xep").expect("p").since_ms, T0 + 1500.0);

    // entryPremiseFailed strict > boundary
    let f = build(&mut fa, "0xep", T0 + 4500.0);
    assert_eq!(num(&f, "entryPremiseFailed"), 0.0);
    let f = build(&mut fa, "0xep", T0 + 4501.0);
    assert_eq!(num(&f, "entryPremiseFailed"), 1.0);
    // failed=true immediately
    assert!(fa.mark_entry_premise_failed("0xep"));
    assert!(!fa.mark_entry_premise_failed("0xep"));
    let f = build(&mut fa, "0xep", T0 + 2000.0);
    assert_eq!(num(&f, "entryPremiseFailed"), 1.0);
    // checking doesn't check failed
    assert!(fa.mark_entry_premise_checking("0xep"));
    assert!(!fa.mark_entry_premise_checking("0xep"));
    fa.release_entry_premise_checking("0xep");
    // confirm overrides failed
    assert!(fa.confirm_entry_premise("0xep", Some(T0 + 1800.0)));
    assert!(!fa.confirm_entry_premise("0xep", Some(T0 + 1900.0)));
    assert_eq!(fa.get_entry_premise("0xep").unwrap().confirmed_at_ms, Some(T0 + 1800.0));
    let f = build(&mut fa, "0xep", T0 + 9999.0);
    assert_eq!(num(&f, "entryPremiseFailed"), 0.0);
    // copy isolation
    let mut copy = fa.get_entry_premise("0xep").unwrap();
    copy.confirmed = false;
    copy.confirm_type_id = "__mutated__".into();
    assert!(fa.get_entry_premise("0xep").unwrap().confirmed);
    assert_eq!(fa.get_entry_premise("0xep").unwrap().confirm_type_id, "mm");
    // clear
    assert!(fa.set_entry_premise("0xep", PremiseArg::Clear));
    assert_eq!(num(&build(&mut fa, "0xep", T0 + 5000.0), "entryPremiseFailed"), 0.0);
    // NaN now: timeout branch false
    fa.set_entry_premise(
        "0xep",
        PremiseArg::Set(EntryPremiseInput {
            confirm_type_id: Some("mm".into()),
            since_ms: Some(T0),
            timeout_ms: Some(3.0),
            ..Default::default()
        }),
    );
    let f = build(&mut fa, "0xep", f64::NAN);
    assert_eq!(num(&f, "entryPremiseFailed"), 0.0);
    // confirm with NaN atMs -> confirmedAtMs null
    fa.set_entry_premise("0xep", PremiseArg::Clear);
    fa.set_entry_premise(
        "0xep",
        PremiseArg::Set(EntryPremiseInput {
            confirm_type_id: Some("mm".into()),
            since_ms: Some(T0),
            timeout_ms: Some(3.0),
            ..Default::default()
        }),
    );
    assert!(fa.confirm_entry_premise("0xep", Some(f64::NAN)));
    assert_eq!(fa.get_entry_premise("0xep").unwrap().confirmed_at_ms, None);
}

#[test]
fn t4f_entry_latch_apis_and_revert() {
    let mut fa = make_fa();
    register(&mut fa, "0xl", 1e9);
    // markBoughtByPointType write-once / empty / whitespace
    fa.mark_bought_by_point_type("0xl", Some(""));
    assert!(fa.get_token_state("0xl").unwrap()._bought_by_point_type.is_none());
    fa.mark_bought_by_point_type("0xl", None);
    assert!(fa.get_token_state("0xl").unwrap()._bought_by_point_type.is_none());
    fa.mark_bought_by_point_type("0xl", Some(" "));
    assert_eq!(
        fa.get_token_state("0xl").unwrap()._bought_by_point_type.as_deref(),
        Some(" ")
    );
    let mut fa2 = make_fa();
    register(&mut fa2, "0xl2", 1e9);
    fa2.mark_bought_by_point_type("0xl2", Some("mm_early_confirm"));
    fa2.mark_bought_by_point_type("0xl2", Some("other"));
    assert_eq!(
        fa2.get_token_state("0xl2").unwrap()._bought_by_point_type.as_deref(),
        Some("mm_early_confirm")
    );

    // markEntryActivity double-closed window
    let mut fa3 = make_fa();
    register(&mut fa3, "0xact", 1e9);
    fa3.get_token_state_mut("0xact").unwrap()._activity_events = vec![
        json!({"ts": T0 + 10000.0, "bnb": 1.0}),
        json!({"ts": T0 + 15000.0, "bnb": 2.0}),
        json!({"ts": T0 + 45000.0, "bnb": 4.0}),
        json!({"ts": T0 + 45001.0, "bnb": 8.0}),
    ];
    fa3.mark_entry_activity("0xact", T0 + 45000.0);
    assert_eq!(
        fa3.get_token_state("0xact").unwrap()._entry_act_total_bnb30s,
        Some(6.0)
    );
    fa3.mark_entry_activity("0xact", T0 + 1000.0);
    assert_eq!(
        fa3.get_token_state("0xact").unwrap()._entry_act_total_bnb30s,
        Some(6.0)
    );
    // empty events latch 0; non-finite no-op
    fa3.get_token_state_mut("0xact").unwrap()._entry_act_total_bnb30s = None;
    fa3.get_token_state_mut("0xact").unwrap()._activity_events.clear();
    fa3.mark_entry_activity("0xact", f64::NAN);
    assert_eq!(fa3.get_token_state("0xact").unwrap()._entry_act_total_bnb30s, None);
    fa3.mark_entry_activity("0xact", T0 + 20000.0);
    assert_eq!(
        fa3.get_token_state("0xact").unwrap()._entry_act_total_bnb30s,
        Some(0.0)
    );

    // entryWeakZhuang latch
    let mut fa4 = make_fa();
    register(&mut fa4, "0xw", 1e9);
    fa4.mark_entry_weak_zhuang("0xw", false);
    fa4.mark_entry_weak_zhuang("0xw", true);
    assert_eq!(
        fa4.get_token_state("0xw").unwrap()._entry_weak_zhuang_shape,
        Some(0)
    );

    // markLastExitKind whitelist & overwrite; atMs non-finite keeps old
    let mut fa5 = make_fa();
    register(&mut fa5, "0xe", 1e9);
    fa5.mark_last_exit_kind("0xe", "bad", Some(T0 + 1.0));
    assert!(fa5.get_token_state("0xe").unwrap()._last_exit_kind.is_none());
    fa5.mark_last_exit_kind("0xe", "stall", Some(T0 + 1000.0));
    assert_eq!(fa5.get_token_state("0xe").unwrap()._last_exit_kind.as_deref(), Some("stall"));
    assert_eq!(fa5.get_token_state("0xe").unwrap()._last_exit_at, Some(T0 + 1000.0));
    fa5.mark_last_exit_kind("0xe", "downtrend", Some(f64::NAN));
    assert_eq!(fa5.get_token_state("0xe").unwrap()._last_exit_kind.as_deref(), Some("downtrend"));
    assert_eq!(fa5.get_token_state("0xe").unwrap()._last_exit_at, Some(T0 + 1000.0));
    // secSinceLastExit rounding
    let f = build(&mut fa5, "0xe", T0 + 2234.0);
    assert_eq!(num(&f, "secSinceLastExit"), 1.23);
    let f = build(&mut fa5, "0xe", T0 + 500.0);
    assert_eq!(num(&f, "secSinceLastExit"), 0.0);
    let f = build(&mut fa5, "0xe", f64::NAN);
    assert!(matches!(f.get("secSinceLastExit"), Some(FactorValue::Null)));

    // lastExitWeakZhuang & rebought write-once
    fa5.mark_last_exit_weak_zhuang("0xe", true);
    fa5.mark_last_exit_weak_zhuang("0xe", false);
    assert_eq!(fa5.get_token_state("0xe").unwrap()._last_exit_weak_zhuang, Some(0));
    fa5.mark_rebought("0xe");
    fa5.mark_rebought("0xe");
    assert_eq!(fa5.get_token_state("0xe").unwrap()._rebought, Some(1));

    // revertEntryAnchors clears exactly 7 fields and returns bool
    let mut fa6 = make_fa();
    register(&mut fa6, "0xrv", 1e9);
    {
        let st = fa6.get_token_state_mut("0xrv").unwrap();
        st._bundle_counting_since = Some(T0);
        st._entry_bundle_buy_clusters = 2;
        st._entry_bundle_pair_min_gap_sec = Some(1.0);
        st._bundle_cluster_ts = Some(json!([T0]));
        st._bought_by_point_type = Some("mm".into());
        st._entry_act_total_bnb30s = Some(0.5);
        st._entry_weak_zhuang_shape = Some(1);
        st._last_exit_kind = Some("other".into());
        st._rebought = Some(1);
        st._last_exit_weak_zhuang = Some(1);
        st._max_equal_bundle_wallets = 4;
    }
    assert!(fa6.revert_entry_anchors("0xrv"));
    assert!(!fa6.revert_entry_anchors("unknown"));
    let st = fa6.get_token_state("0xrv").unwrap();
    assert!(st._bundle_counting_since.is_none());
    assert_eq!(st._entry_bundle_buy_clusters, 0);
    assert!(st._entry_bundle_pair_min_gap_sec.is_none());
    assert!(st._bundle_cluster_ts.is_none());
    assert!(st._bought_by_point_type.is_none());
    assert!(st._entry_act_total_bnb30s.is_none());
    assert!(st._entry_weak_zhuang_shape.is_none());
    assert_eq!(st._max_equal_bundle_wallets, 4);
    assert_eq!(st._last_exit_kind.as_deref(), Some("other"));
    assert_eq!(st._rebought, Some(1));
    assert_eq!(st._last_exit_weak_zhuang, Some(1));
}

#[test]
fn t4f_mark_buy_fire_semantics() {
    let mut fa = make_fa();
    register(&mut fa, "0xf", 1e9);
    fa.process_tick(
        &mk_tick("0xf", "buy", Some("w"), 1e-8, None, 0.05, 1.0, Some(1), T0 + 1000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("tick")
    .expect("tick");
    fa.mark_buy_fire("0xf", f64::NAN);
    let pend = fa.get_token_state("0xf").unwrap()._pending_buy_fire.clone().unwrap();
    assert_eq!(pend.peak_any_bnb, 1e-8);
    assert_eq!(pend.peak_any_at, None);
    assert_eq!(pend.peak_rel_bnb, 0.0);
    fa.mark_buy_fire("0xf", f64::INFINITY);
    let pend = fa.get_token_state("0xf").unwrap()._pending_buy_fire.clone().unwrap();
    assert_eq!(pend.peak_any_bnb, f64::INFINITY);
    fa.clear_buy_fire("0xf");
    assert!(fa.get_token_state("0xf").unwrap()._pending_buy_fire.is_none());
    fa.clear_buy_fire("0xf");
    fa.clear_buy_fire("unknown");
}

#[test]
fn t4f_first_block_exit_flow() {
    let mut fa = make_fa();
    register(&mut fa, "0xfb", 1e9);
    // First block buy 0.15 by wDev and 0.05 by wOther
    let mut t1 = mk_tick("0xfb", "buy", Some("wDev"), 1e-8, None, 0.15, 1000.0, Some(100), T0 + 1000.0, Some(1));
    let mut t2 = mk_tick("0xfb", "buy", Some("wOther"), 1e-8, None, 0.05, 500.0, Some(100), T0 + 1001.0, Some(2));
    t1.price_accepted = Some(true);
    t2.price_accepted = Some(true);
    fa.process_tick(&t1, ProcessOptions::js_default()).expect("t").expect("t");
    fa.process_tick(&t2, ProcessOptions::js_default()).expect("t").expect("t");
    let bs = buy_state(1e-8, None, Some(T0 + 1000.0), Some(T0 + 1000.0));
    fa.set_buy_state("0xfb", &bs, "default", T0 + 1000.0);
    // wOther 0.05 < 0.1 not in watch; wDev 0.15 in watch (net>0)
    let pos = fa.get_token_state("0xfb").unwrap()._positions.get("default").unwrap().clone();
    let watch: Vec<String> = match &pos._fb_exit_watch {
        JsField::Value(s) => s.iter().cloned().collect(),
        _ => panic!("watch missing"),
    };
    assert_eq!(watch, vec!["wDev".to_string()]);
    // wDev sells all within 3000ms -> latch
    let mut sell = mk_tick("0xfb", "sell", Some("wDev"), 1e-8, None, 0.15, 1000.0, Some(101), T0 + 4000.0, Some(1));
    sell.price_accepted = Some(true);
    fa.process_tick(&sell, ProcessOptions::js_default()).expect("t").expect("t");
    let fb = fa.get_first_block_buyer_exit("0xfb", None).expect("exit");
    assert_eq!(fb.at_ms, T0 + 4000.0);
    assert_eq!(fb.wallet, FactorValue::StrOwned("wDev".to_string()));
    // clear resets and can re-latch
    fa.clear_first_block_buyer_exit("0xfb", None);
    assert!(fa.get_first_block_buyer_exit("0xfb", None).is_none());
    // dt=3001 not latch
    fa.set_buy_state("0xfb", &bs, "default", T0 + 1000.0);
    let mut sell2 = mk_tick("0xfb", "sell", Some("wDev"), 1e-8, None, 0.15, 1000.0, Some(102), T0 + 4001.0, Some(1));
    sell2.price_accepted = Some(true);
    fa.process_tick(&sell2, ProcessOptions::js_default()).expect("t").expect("t");
    assert!(fa.get_first_block_buyer_exit("0xfb", None).is_none());
}

#[test]
fn t4f_slam_replay_and_null_bn_error() {
    // Replay A3 shape via direct note_slam_event.
    let mut st = richer_fa::TokenState::new("0xs".to_string(), T0);
    st.total_supply = 1e9;
    st.first_tick_at = Some(T0);
    note_slam_event(&mut st, T0 + 1000.0, Some(100), Some(1), true, 0.5, Some("w1"), Some(1e-8));
    note_slam_event(&mut st, T0 + 1001.0, Some(101), Some(1), true, 0.5, Some("w2"), Some(1e-8));
    note_slam_event(&mut st, T0 + 1002.0, Some(102), Some(1), true, 1.0, Some("w3"), Some(1e-8));
    note_slam_event(&mut st, T0 + 3000.0, Some(110), Some(1), true, 0.1, Some("w4"), Some(1e-8));
    note_slam_event(&mut st, T0 + 5000.0, Some(111), Some(5), false, 0.9, Some("ws"), Some(8e-9));
    note_slam_event(&mut st, T0 + 6999.0, Some(112), Some(7), true, 0.3, Some("wb"), Some(8.6e-9));
    note_slam_event(&mut st, T0 + 7000.0, Some(113), Some(7), true, 0.1, Some("wb2"), Some(8.6e-9));
    // entry at T0+4000 -> pre events count into volBefore
    let mut pos = richer_fa::types::PositionState::default();
    pos.buy_signal_at = JsField::Value(T0 + 4000.0);
    pos.buy_time = JsField::Value(T0 + 4000.0);
    st._positions.insert("default".to_string(), pos);
    st._last_position_key = Some("default".to_string());
    let hit = richer_fa::position::get_slam_no_cover_exit_impl(&st, T0 + 999999.0)
        .expect("ok")
        .expect("hit");
    assert_eq!(hit.hit_ms, T0 + 7000.0);
    assert_eq!(hit.hit_bn, Some(113));
    assert_eq!(hit.hit_li, Some(7));
    assert_eq!(hit.price, 8.6e-9);
    assert_eq!(hit.sell_bnb, 0.9);
    assert_eq!(hit.top_seller_bnb, 0.9);
    assert_eq!(hit.drop_pct, -19.999999999999996);
    assert_eq!(hit.vol_before, 2.1);
    assert_eq!(hit.cum_buy_bnb, 0.4);
    assert_eq!(hit.cover, 0.4444444444444445);
    assert_eq!(hit.delay_ms, 2000.0);
    assert_eq!(hit.slam_block, Some(111));

    // No position still hits (strict JS parity)
    st._positions.clear();
    st._last_position_key = None;
    let hit2 = richer_fa::position::get_slam_no_cover_exit_impl(&st, T0 + 7000.0)
        .expect("ok")
        .expect("hit");
    assert_eq!(hit2.hit_ms, T0 + 7000.0);

    // Ring <2 -> None
    st._slam_ring = Some(vec![]);
    assert!(richer_fa::position::get_slam_no_cover_exit_impl(&st, T0).unwrap().is_none());

    // Null-bn first processed event -> JsTypeError verbatim message
    let mut st2 = richer_fa::TokenState::new("0xsn".to_string(), T0);
    st2.first_tick_at = Some(T0);
    note_slam_event(&mut st2, T0 + 1000.0, None, Some(1), false, 0.9, Some("ws"), Some(8e-9));
    note_slam_event(&mut st2, T0 + 1100.0, Some(2), Some(1), true, 0.1, Some("wb"), Some(8e-9));
    let err = richer_fa::position::get_slam_no_cover_exit_impl(&st2, T0 + 5000.0).unwrap_err();
    assert_eq!(err.name(), "TypeError");
    assert_eq!(err.message(), "Cannot read properties of null (reading 'sellBnb')");
}

#[test]
fn t4f_post_fill_wash_and_rt_wave_api() {
    let mut fa = make_fa();
    register(&mut fa, "0xpf", 1e9);
    fa.set_buy_state("0xpf", &buy_state(1e-8, None, Some(T0 + 1000.0), None), "default", T0 + 1000.0);
    let bs = fa.get_post_fill_buy_stats("0xpf", None).expect("stats");
    assert_eq!(bs.anchor_ms, T0 + 1000.0);
    assert_eq!(bs.cum_buy_bnb, 0.0);
    // same-second buy not counted; next-second buy counted
    fa.process_tick(
        &mk_tick("0xpf", "buy", Some("wx"), 1e-8, None, 0.1188, 1.0, Some(10), T0 + 1500.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("t")
    .expect("t");
    let bs = fa.get_post_fill_buy_stats("0xpf", None).expect("stats");
    assert_eq!(bs.cum_buy_bnb, 0.0);
    fa.process_tick(
        &mk_tick("0xpf", "buy", Some("wx"), 1e-8, None, 0.2, 1.0, Some(11), T0 + 2000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("t")
    .expect("t");
    let bs = fa.get_post_fill_buy_stats("0xpf", None).expect("stats");
    assert_eq!(bs.cum_buy_bnb, 0.2);
    // sell not counted
    fa.process_tick(
        &mk_tick("0xpf", "sell", Some("wx"), 1e-8, None, 0.5, 1.0, Some(12), T0 + 3000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("t")
    .expect("t");
    assert_eq!(fa.get_post_fill_buy_stats("0xpf", None).unwrap().cum_buy_bnb, 0.2);

    // wash stats: delta = max(0, pairCount - anchor)
    {
        let st = fa.get_token_state_mut("0xpf").unwrap();
        st._sb_eq_bnb_pair_count = 5;
    }
    let w = fa.get_post_fill_wash_stats("0xpf", None).expect("wash");
    assert_eq!(w.anchor_ms, Some(T0 + 1000.0));
    assert_eq!(w.pair_count_delta, 5.0);
    {
        let st = fa.get_token_state_mut("0xpf").unwrap();
        st._sb_eq_bnb_pair_count = 2;
    }
    assert_eq!(fa.get_post_fill_wash_stats("0xpf", None).unwrap().pair_count_delta, 2.0);
    // clamp at 0 when current pair count below anchor snapshot
    {
        let st = fa.get_token_state_mut("0xpf").unwrap();
        let pos = st._positions.get_mut("default").unwrap();
        pos._pw_pair_count_at_fill = JsField::Value(10.0);
    }
    assert_eq!(fa.get_post_fill_wash_stats("0xpf", None).unwrap().pair_count_delta, 0.0);

    // rt wave stats tri-state
    {
        let st = fa.get_token_state_mut("0xpf").unwrap();
        let pos = st._positions.get_mut("default").unwrap();
        pos._pw_rt_wave_max = JsField::Value(7);
    }
    let v = fa.get_post_fill_rt_wave_stats("0xpf", None, JsOptF64::Undefined).unwrap();
    assert_eq!(v.rt_wave_max, 7);
    assert!(fa.get_post_fill_rt_wave_stats("0xpf", None, JsOptF64::Null).is_none());
    assert!(fa
        .get_post_fill_rt_wave_stats("0xpf", None, JsOptF64::Number(f64::NAN))
        .is_none());
    let v = fa
        .get_post_fill_rt_wave_stats("0xpf", None, JsOptF64::Number(T0 + 11000.0))
        .unwrap();
    assert_eq!(v.rt_wave_max, 7);
    let v = fa
        .get_post_fill_rt_wave_stats("0xpf", None, JsOptF64::Number(T0 + 11001.0))
        .unwrap();
    assert_eq!(v.rt_wave_max, 0);
    // fallback positionKey default/last
    assert!(fa.get_post_fill_buy_stats("0xpf", Some("missing")).is_some());
}

#[test]
fn t4f_entry_small_sell_bundle_reader() {
    let mut fa = make_fa();
    register(&mut fa, "0xesb", 1e9);
    fa.set_buy_state("0xesb", &buy_state(1e-8, None, Some(T0 + 1000.0), Some(T0 + 1000.0)), "default", T0 + 1000.0);
    let mut blocks = serde_json::Map::new();
    let mut per_w = serde_json::Map::new();
    for i in 0..10 {
        per_w.insert(format!("w{}", i), json!(0.06));
    }
    let mut first_buy = serde_json::Map::new();
    // one prior buyer (fb earlier than bn 200)
    first_buy.insert("w0".to_string(), json!(150));
    // w1..w9 later buys (fb > 200)
    for i in 1..10 {
        first_buy.insert(format!("w{}", i), json!(300));
    }
    blocks.insert(
        "200".to_string(),
        json!({"bn": 200, "ts": T0 + 21000.0, "perW": {"$jsMap": per_w.clone()}, "qualCount": 10}),
    );
    let _ = blocks;
    // patch via encode state helper using $jsMap
    let per_w_pairs: Vec<Value> = per_w.iter().map(|(k, v)| json!([k, v])).collect();
    let fb_pairs: Vec<Value> = first_buy.iter().map(|(k, v)| json!([k, v])).collect();
    let blocks_patch = json!({"$jsMap": [["200", {
        "bn": 200,
        "ts": T0 + 21000.0,
        "perW": {"$jsMap": per_w_pairs},
        "qualCount": 10
    }]]});
    fa.patch_state_encoded(
        "0xesb",
        &[
            ("_entrySmallSellBlocks".to_string(), blocks_patch),
            (
                "_entrySmallSellBundleCandidateBlocks".to_string(),
                json!({"$jsSet": [200]}),
            ),
            (
                "_walletFirstBuyBlock".to_string(),
                json!({"$jsMap": fb_pairs}),
            ),
        ],
    )
    .expect("patch");
    // now = event ts -> sec 0, wallets 10
    let f = build(&mut fa, "0xesb", T0 + 21000.0);
    assert_eq!(num(&f, "secSinceEntrySmallSellBundle"), 0.0);
    assert_eq!(num(&f, "entrySmallSellBundleWallets"), 10.0);
    // rounding examples: dt=5ms -> 0.01, dt=15ms -> 0.01, 30.01s -> 30.01, 30.015s -> 30.02
    assert_eq!(num(&build(&mut fa, "0xesb", T0 + 21005.0), "secSinceEntrySmallSellBundle"), 0.01);
    assert_eq!(num(&build(&mut fa, "0xesb", T0 + 21015.0), "secSinceEntrySmallSellBundle"), 0.01);
    assert_eq!(num(&build(&mut fa, "0xesb", T0 + 51010.0), "secSinceEntrySmallSellBundle"), 30.01);
    assert_eq!(num(&build(&mut fa, "0xesb", T0 + 51015.0), "secSinceEntrySmallSellBundle"), 30.02);
    // before event ts -> skipped
    let f = build(&mut fa, "0xesb", T0 + 20000.0);
    assert!(matches!(f.get("secSinceEntrySmallSellBundle"), Some(FactorValue::Null)));
    assert_eq!(num(&f, "entrySmallSellBundleWallets"), 0.0);
}

#[test]
fn t4f_burst_cooldown_api() {
    let mut fa = make_fa();
    register(&mut fa, "0xbc", 1e9);
    assert!(fa.get_burst_cooldown_view("0xbc", None).is_none());
    assert!(fa.arm_burst_cooldown("0xbc", T0, &["0xABC".to_string(), "".to_string()]));
    assert!(!fa.arm_burst_cooldown("0xbc", f64::NAN, &[]));
    let arm = fa.get_token_state("0xbc").unwrap()._bc_arm.clone().unwrap().unwrap();
    assert_eq!(arm.own_wallets.iter().cloned().collect::<Vec<_>>(), vec!["0xabc".to_string()]);
    let v = fa.get_burst_cooldown_view("0xbc", None).expect("view");
    assert_eq!(v.t0_ms, T0);
    assert_eq!(v.crew_size, 0);
    assert_eq!(v.crew_bnb, 0.0);
    assert_eq!(v.last_abs1_ms, None);
    fa.clear_burst_cooldown("0xbc");
    assert!(fa.get_burst_cooldown_view("0xbc", None).is_none());
    assert_eq!(fa.get_token_state("0xbc").unwrap()._bc_arm, Some(None));
    // ring records when enabled
    fa.set_burst_crew_ring_enabled(true);
    fa.process_tick(
        &mk_tick("0xbc", "buy", Some("0xW"), 1e-8, None, 0.2, 1.0, Some(10), T0 + 1000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("t")
    .expect("t");
    let st = fa.get_token_state("0xbc").unwrap();
    let ring = st._bc_ring.as_ref().unwrap().as_ref().unwrap();
    assert_eq!(ring.len(), 1);
    assert_eq!(ring[0].side, JsField::Value("buy".to_string()));
    assert_eq!(ring[0].w, JsField::Value("0xW".to_string()));
    assert_eq!(ring[0].bnb, JsField::Value(0.2));
}

#[test]
fn t4f_fractional_time_preserved() {
    let mut fa = make_fa();
    register(&mut fa, "0xft", 1e9);
    fa.set_buy_state(
        "0xft",
        &buy_state(1e-8, None, Some(T0 + 1000.5), Some(T0 + 1000.5)),
        "default",
        T0 + 1000.5,
    );
    fa.process_tick(
        &mk_tick("0xft", "buy", Some("w"), 1e-8, None, 0.05, 1.0, Some(1), T0 + 2000.5, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("t")
    .expect("t");
    let st = fa.get_token_state("0xft").unwrap();
    let pos = st._positions.get("default").unwrap();
    assert_eq!(pos.buy_time, JsField::Value(T0 + 1000.5));
    assert_eq!(pos._nb_anchor_ms, JsField::Value(T0 + 1000.5));
    assert_eq!(st._slam_ring.as_ref().unwrap()[0].ts, T0 + 2000.5);
    // _nbAnchorMs 1000.5 => floor(sec)=T0+1000, next sec T0+2000 counts
    fa.process_tick(
        &mk_tick("0xft", "buy", Some("wx"), 1e-8, None, 0.3, 1.0, Some(2), T0 + 2000.5, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("t")
    .expect("t");
    let bs = fa.get_post_fill_buy_stats("0xft", None).unwrap();
    assert_eq!(bs.anchor_ms, T0 + 1000.5);
    assert_eq!(bs.cum_buy_bnb, 0.35);
    // markLastExitKind fractional -> secSinceLastExit toFixed(2)
    fa.mark_last_exit_kind("0xft", "stall", Some(T0 + 1000.5));
    let f = build(&mut fa, "0xft", T0 + 3234.5);
    assert_eq!(num(&f, "secSinceLastExit"), 2.23);
    let hf = fa.get_holder_factors("0xft", "default", T0 + 62000.5).unwrap();
    assert_eq!(hf.get("holdDuration"), Some(&FactorValue::Number(61.0)));
}

#[test]
fn t4f_process_tick_propagates_bundle_block_missing() {
    let mut fa = make_fa();
    register(&mut fa, "0xerr", 1e9);
    // 256 buy blocks fill the bundle block table (keep=256); an old block 500
    // direct tick is inserted then immediately pruned (smallest key) before the
    // wallet segment -> Err(BundleBlockMissing).
    for i in 0..256 {
        fa.process_tick(
            &mk_tick(
                "0xerr",
                "buy",
                Some("w1"),
                1e-8,
                None,
                0.01,
                1.0,
                Some(1000 + i),
                T0 + 1000.0 + i as f64,
                Some(1),
            ),
            ProcessOptions::js_default(),
        )
        .expect("t")
        .expect("t");
    }
    let res = fa.process_tick(
        &mk_tick("0xerr", "buy", Some("w2"), 1e-8, None, 0.1, 1.0, Some(500), T0 + 20000.0, Some(1)),
        ProcessOptions::js_default(),
    );
    match res {
        Err(FaError::BundleBlockMissing { token, block }) => {
            assert_eq!(token, "0xerr");
            assert_eq!(block, 500);
            assert_eq!(
                FaError::BundleBlockMissing { token, block }.message(),
                "[FA] 捆绑拉盘簇：钱包段先于价格段登记（token 0xerr 块 500 不在块表）——两阶段喂食契约被破坏"
            );
        }
        other => panic!("expected BundleBlockMissing, got {:?}", other),
    }
}
