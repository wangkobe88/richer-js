//! Unit tests for `cheat_snapshot` JS quirks (baseMs=NaN, null-wallet sets,
//! zero gaps, avg denominator, sorting, router/wallet, pumps, roster, constants).

use richer_analysis::cheat_snapshot::*;
use richer_analysis::jsutil::{decode_fixture, jval, prop};
use richer_core::compare::{compare_json, CompareOptions};
use richer_strategy::JsVal;
use serde_json::{json, Value};

fn d(v: Value) -> JsVal {
    decode_fixture(&v).unwrap()
}

fn row(sec: f64, block: u64, log: u64, ty: &str, bnb: f64, trader: Value, sender: Value, price: f64) -> Value {
    json!({
        "block_time": format!("2026-10-30T00:00:{:06.3}Z", sec),
        "block_number": block,
        "log_index": log,
        "trade_type": ty,
        "bnb_amount": bnb,
        "price_bnb": price,
        "price_outlier": false,
        "trader_address": trader,
        "sender_address": sender,
        "token_amount": null,
        "quote_token": null,
    })
}

fn meta() -> Value {
    json!({
        "address": "0xdead", "symbol": "T", "name": "T", "platform": "flap",
        "quoteToken": null, "createdAt": "2026-10-30T00:00:00.000Z",
        "creatorAddress": null, "totalSupply": 1e9,
    })
}

fn snap(rows: Vec<Value>, meta_v: Value, opts: Value) -> JsVal {
    try_build_snapshot_from_rows(&d(Value::Array(rows)), &d(meta_v), &d(opts)).unwrap()
}

fn derived(rows: Vec<Value>, meta_v: Value, opts: Value) -> JsVal {
    prop(&snap(rows, meta_v, opts), "derived")
}

#[test]
fn snapshot_exports_21_constants_and_38_constant_table() {
    assert_eq!(EXPORTED_CONSTANT_NAMES.len(), 21);
    assert_eq!(EXPORTED_CONSTANT_NAMES[0], "EQUAL_AMOUNT_MIN_BNB");
    assert_eq!(EXPORTED_CONSTANT_NAMES[20], "ROUTER_ENTRY_MIN_BUYS");
    assert_eq!(ALL_CONSTANT_NAMES.len(), 38);
    let expected = [
        ("EQUAL_AMOUNT_ROUND", 10000.0),
        ("EQUAL_AMOUNT_MIN_BNB", 0.001),
        ("SAME_BLOCK_CLUSTER_MIN", 3.0),
        ("EXACT_EQUAL_BLOCK_MIN_WALLETS", 2.0),
        ("EQUAL_BAND_PCT", 0.02),
        ("CHURN_WINDOW_SEC", 60.0),
        ("ACTIVITY_LOW_TPM", 15.0),
        ("ACTIVITY_HIGH_TPM", 70.0),
        ("ACTIVITY_ULTRA_TPM", 140.0),
        ("ACTIVITY_DUST_AVG_BNB", 0.05),
        ("ACTIVITY_LONG_GAP_SEC", 120.0),
        ("ACTIVITY_IDLE_GAP_SEC", 20.0),
        ("ACTIVITY_BUCKET_SEC", 30.0),
        ("ACTIVITY_CV_MIN_BUCKETS", 3.0),
        ("ACTIVITY_UNEVEN_CV", 1.0),
        ("PUMP_DUMP_MIN_PCT", 5.0),
        ("PUMP_DUMP_SIGMA_MULT", 1.5),
        ("NEAR_SEG_SEC", 30.0),
        ("NEAR_PRE_BG_SEC", 120.0),
        ("NEAR_PRE_WALLET_DUST_BNB", 0.02),
        ("ROUTER_ENTRY_MIN_BUYS", 15.0),
        ("NEAR_DUMP_MIN_SELLERS", 4.0),
        ("NEAR_DUMP_MIN_SELL_BNB", 0.5),
        ("NEAR_DUMP_NEAR_SEC", 60.0),
        ("BURST_WAVE_SEC", 5.0),
        ("BURST_STALL_GAP_SEC", 30.0),
        ("BURST_SEG_SEARCH_SEC", 60.0),
        ("BURST_BUNDLE_WALLET_DUST_BNB", 0.03),
        ("BURST_SCAN_DUST_BNB", 0.03),
        ("BURST_WAVE_TAIL_GAP_SEC", 5.0),
        ("SPIKE_SEC", 3.0),
        ("SPIKE_CLUSTER_GAP_SEC", 60.0),
        ("POST_STALL_GAP_SEC", 300.0),
        ("PUMP_STABLE_R2", 0.95),
        ("PUMP_STABLE_MIN_POINTS", 4.0),
        ("FAMOUS_FOLLOW_WINDOW_SEC", 60.0),
        ("FAMOUS_DOM_HIGH_PCT", 50.0),
        ("FAMOUS_DOM_MID_PCT", 25.0),
    ];
    assert_eq!(ALL_CONSTANT_NAMES.len(), expected.len());
    for (i, (name, val)) in expected.iter().enumerate() {
        assert_eq!(ALL_CONSTANT_NAMES[i], *name);
        assert_eq!(constant_value(name), Some(*val), "constant {}", name);
    }
    assert_eq!(constant_value("NOPE"), None);
    assert_eq!(AGGREGATOR_ROUTER_ADDRS.len(), 9);
    assert_eq!(AGGREGATOR_ROUTER_ADDRS[0], GMGN_ROUTER_ADDR);
    // All constants are lowercase 42-char addresses
    for a in AGGREGATOR_ROUTER_ADDRS.iter() {
        assert_eq!(a.len(), 42);
        assert!(a.starts_with("0x"));
        assert_eq!(*a, a.to_lowercase());
    }
    // Default famous roster (embedded config file)
    let roster = load_famous_roster().expect("default roster");
    assert_eq!(roster.len(), 51);
    assert_eq!(roster, load_default_famous_roster().unwrap());
    assert!(roster.iter().all(|w| w == &w.to_lowercase()));
}

#[test]
fn snapshot_wallet_identity_and_router_checks() {
    // walletOf: sender || trader || null (empty string falls back)
    assert_eq!(wallet_of(&d(json!({"sender_address": "", "trader_address": "0xDef"}))).js_to_string(), "0xDef");
    assert_eq!(wallet_of(&d(json!({"sender_address": null, "trader_address": "0xDef"}))).js_to_string(), "0xDef");
    assert!(wallet_of(&d(json!({"sender_address": null, "trader_address": null}))).is_nullish());
    assert!(wallet_of(&d(json!({}))).is_nullish());
    // isRouterWallet case-insensitive; null / non-router false
    assert!(is_router_wallet(&JsVal::str("0x1DE460F363AF910F51726DEF188F9004276BF4BC")));
    assert!(is_router_wallet(&JsVal::str("0x9689992f5b5c09447f15906d8d11214944488341")));
    assert!(!is_router_wallet(&JsVal::Null));
    assert!(!is_router_wallet(&JsVal::str("0xaaaa")));
    assert!(!is_router_wallet(&JsVal::Number(0.0)));
}

#[test]
fn snapshot_base_ms_nan_quirk_propagates() {
    // First row block_time invalid + no createdAt -> baseMs=NaN, dt=[null,NaN,NaN]
    let rows = vec![
        json!({
            "block_time": "not-a-date", "block_number": 1, "log_index": 0,
            "trade_type": "buy", "bnb_amount": 0.1, "price_bnb": 1e-9,
            "price_outlier": false, "trader_address": "0xa", "sender_address": "0xa",
        }),
        json!({
            "block_time": "2026-10-30T00:00:01.000Z", "block_number": 2, "log_index": 0,
            "trade_type": "buy", "bnb_amount": 0.1, "price_bnb": 2e-9,
            "price_outlier": false, "trader_address": "0xb", "sender_address": "0xb",
        }),
        json!({
            "block_time": "2026-10-30T00:00:02.000Z", "block_number": 3, "log_index": 0,
            "trade_type": "sell", "bnb_amount": 0.1, "price_bnb": 3e-9,
            "price_outlier": false, "trader_address": "0xc", "sender_address": "0xc",
        }),
    ];
    let mut m = meta();
    m.as_object_mut().unwrap().remove("createdAt");
    let s = snap(rows, m, json!({}));
    assert_eq!(prop(&s, "dtBase").js_to_string(), "first_tick");
    let ticks = prop(&s, "ticks");
    let dts: Vec<JsVal> = match &ticks {
        JsVal::Array(a) => a.iter().map(|t| prop(t, "dt")).collect(),
        _ => Vec::new(),
    };
    assert!(matches!(dts[0], JsVal::Null));
    assert!(matches!(dts[1], JsVal::Number(n) if n.is_nan()));
    assert!(matches!(dts[2], JsVal::Number(n) if n.is_nan()));
    let dv = prop(&s, "derived");
    assert!(matches!(prop(&dv, "spanSec"), JsVal::Number(n) if n.is_nan()));
    assert_eq!(prop(&dv, "tickCount").js_to_number(), 2.0);
    assert!(matches!(prop(&dv, "ticksPerMin"), JsVal::Number(n) if n.is_nan()));
    assert_eq!(prop(&dv, "avgTradeBnb").js_to_number(), 0.1);
    assert!(matches!(prop(&dv, "maxGapSec"), JsVal::Null));
    assert!(matches!(prop(&dv, "idlePct"), JsVal::Number(n) if n.is_nan()));
    assert_eq!(prop(&dv, "activityLevel").js_to_string(), "mid");
    assert!(matches!(prop(&dv, "activityCv"), JsVal::Null));
    assert!(matches!(prop(&dv, "actWeightedThroughputBnbPerMin"), JsVal::Number(n) if n.is_nan()));
    assert!(matches!(prop(&dv, "throughputBnbPerMin"), JsVal::Number(n) if n.is_nan()));
    assert_eq!(prop(&dv, "maxDrawdownPct").js_to_number(), 0.0);
    let pa = prop(&dv, "priceArc");
    assert_eq!(prop(&pa, "first").js_to_number(), 1e-9);
    assert_eq!(prop(&pa, "ath").js_to_number(), 3e-9);
    assert!(matches!(prop(&pa, "athDt"), JsVal::Number(n) if n.is_nan()));
    assert_eq!(prop(&pa, "last").js_to_number(), 3e-9);
    assert!(matches!(prop(&dv, "pumpStablePoints"), JsVal::Null));
}

#[test]
fn snapshot_null_wallet_clusters_count_as_one_null_member() {
    let rows = vec![
        row(0.0, 5, 0, "buy", 0.2, Value::Null, Value::Null, 1e-9),
        row(1.0, 5, 1, "buy", 0.2, Value::Null, Value::Null, 1e-9),
        row(2.0, 5, 2, "buy", 0.2, Value::Null, Value::Null, 1e-9),
    ];
    let dv = derived(rows, meta(), json!({}));
    assert_eq!(prop(&dv, "walletCount").js_to_number(), 0.0);
    let sc = prop(&dv, "sameBlockClusters");
    match sc {
        JsVal::Array(a) => {
            assert_eq!(a.len(), 1);
            let c = &a[0];
            assert_eq!(prop(c, "block").js_to_number(), 5.0);
            assert_eq!(prop(c, "n").js_to_number(), 3.0);
            assert_eq!(prop(c, "wallets").js_to_number(), 1.0);
            assert_eq!(prop(c, "sumBnb").js_to_number(), 0.6000000000000001);
            assert_eq!(prop(c, "firstDt").js_to_number(), 0.0);
        }
        _ => panic!("sameBlockClusters"),
    }
    // equalClusters: null wallet still counts as 1
    let rows = vec![
        row(0.0, 6, 0, "buy", 0.05, Value::Null, Value::Null, 1e-9),
        row(1.0, 6, 1, "buy", 0.05, Value::Null, Value::Null, 1e-9),
        row(2.0, 6, 2, "buy", 0.05, Value::Null, Value::Null, 1e-9),
    ];
    let dv = derived(rows, meta(), json!({}));
    match prop(&dv, "equalClusters") {
        JsVal::Array(a) => {
            assert_eq!(a.len(), 1);
            assert_eq!(prop(&a[0], "amt").js_to_number(), 0.05);
            assert_eq!(prop(&a[0], "n").js_to_number(), 3.0);
            assert_eq!(prop(&a[0], "wallets").js_to_number(), 1.0);
        }
        _ => panic!("equalClusters"),
    }
}

#[test]
fn snapshot_zero_gap_avg_denominator_and_dt_rounding() {
    // Same-second two ticks: span 0, ticksPerMin 120, maxGapSec null, idlePct 0
    let rows = vec![
        row(0.0, 10, 0, "buy", 0.1, json!("0xa"), json!("0xa"), 1e-9),
        row(0.0, 11, 0, "sell", 0.1, json!("0xb"), json!("0xb"), 1e-9),
    ];
    let dv = derived(rows, meta(), json!({}));
    assert_eq!(prop(&dv, "spanSec").js_to_number(), 0.0);
    assert_eq!(prop(&dv, "tickCount").js_to_number(), 2.0);
    assert_eq!(prop(&dv, "ticksPerMin").js_to_number(), 120.0);
    assert!(matches!(prop(&dv, "maxGapSec"), JsVal::Null));
    assert_eq!(prop(&dv, "idlePct").js_to_number(), 0.0);

    // avgTradeBnb denominator is ticks.length (includes dt=null rows)
    let rows = vec![
        row(0.0, 10, 0, "buy", 0.1, json!("0xa"), json!("0xa"), 1e-9),
        json!({
            "block_time": "not-a-date", "block_number": 11, "log_index": 0,
            "trade_type": "buy", "bnb_amount": 0.1, "price_bnb": 1e-9,
            "price_outlier": false, "trader_address": "0xb", "sender_address": "0xb",
        }),
        row(2.0, 12, 0, "buy", 0.1, json!("0xc"), json!("0xc"), 1e-9),
    ];
    let dv = derived(rows, meta(), json!({}));
    assert_eq!(prop(&dv, "tickCount").js_to_number(), 2.0);
    assert_eq!(prop(&dv, "avgTradeBnb").js_to_number(), 0.1);
    assert_eq!(prop(&dv, "buyN").js_to_number(), 3.0);

    // dt rounding: 1.5s -> 2 (Math.round)
    let rows = vec![
        row(0.0, 10, 0, "buy", 0.1, json!("0xa"), json!("0xa"), 1e-9),
        json!({
            "block_time": "2026-10-30T00:00:01.500Z", "block_number": 11, "log_index": 0,
            "trade_type": "buy", "bnb_amount": 0.1, "price_bnb": 1e-9,
            "price_outlier": false, "trader_address": "0xb", "sender_address": "0xb",
        }),
    ];
    let s = snap(rows, meta(), json!({}));
    let ticks = prop(&s, "ticks");
    match ticks {
        JsVal::Array(a) => {
            assert_eq!(prop(&a[0], "dt").js_to_number(), 0.0);
            assert_eq!(prop(&a[1], "dt").js_to_number(), 2.0);
            let keys: Vec<String> = match &a[0] {
                JsVal::Object(es) => es.iter().map(|(k, _)| k.clone()).collect(),
                _ => Vec::new(),
            };
            assert_eq!(
                keys,
                vec![
                    "i", "dt", "side", "bnb", "tok", "priceBnb", "wallet", "tr", "se",
                    "block", "txHash", "viaRouter", "outlier", "quote", "senderMissing"
                ]
            );
        }
        _ => panic!("ticks"),
    }
}

#[test]
fn snapshot_exact_equal_block_to_fixed4_and_wash_pair_greedy() {
    // 0.06154 -> "0.0615", 0.06155 -> "0.0616" => no cluster
    let rows = vec![
        row(0.0, 20, 0, "buy", 0.06154, json!("0xa"), json!("0xa"), 1e-9),
        row(1.0, 20, 1, "buy", 0.06155, json!("0xb"), json!("0xb"), 1e-9),
    ];
    let dv = derived(rows, meta(), json!({}));
    assert_eq!(prop(&dv, "exactEqualBlockClusterCount").js_to_number(), 0.0);
    assert!(matches!(prop(&dv, "exactEqualBlockBuyPct"), JsVal::Null));
    match prop(&dv, "exactEqualBlockClusters") {
        JsVal::Array(a) => assert!(a.is_empty()),
        _ => panic!(),
    }
    // Equal amounts same block >=2 wallets form cluster: 0.06154 x2
    let rows = vec![
        row(0.0, 20, 0, "buy", 0.06154, json!("0xa"), json!("0xa"), 1e-9),
        row(1.0, 20, 1, "buy", 0.06154, json!("0xb"), json!("0xb"), 1e-9),
    ];
    let dv = derived(rows, meta(), json!({}));
    assert_eq!(prop(&dv, "exactEqualBlockClusterCount").js_to_number(), 1.0);
    assert_eq!(prop(&dv, "exactEqualBlockMaxWallets").js_to_number(), 2.0);
    let cl = prop(&dv, "exactEqualBlockClusters");
    match cl {
        JsVal::Array(a) => {
            assert_eq!(prop(&a[0], "amt").js_to_number(), 0.0615);
            assert_eq!(prop(&a[0], "wallets").js_to_number(), 2.0);
            assert_eq!(prop(&a[0], "n").js_to_number(), 2.0);
        }
        _ => panic!(),
    }

    // washPair: same-block log-band greedy first-sell match; each sell once
    let rows = vec![
        row(0.0, 30, 0, "sell", 1.0, json!("0xa"), json!("0xa"), 1e-9),
        row(1.0, 30, 1, "buy", 1.02, json!("0xb"), json!("0xb"), 1e-9),
        row(2.0, 30, 2, "buy", 1.02, json!("0xc"), json!("0xc"), 1e-9),
        row(3.0, 31, 0, "sell", 1.0, json!("0xa"), json!("0xa"), 1e-9),
        row(4.0, 31, 1, "buy", 1.03, json!("0xb"), json!("0xb"), 1e-9),
    ];
    let dv = derived(rows, meta(), json!({}));
    assert_eq!(prop(&dv, "washPairCount").js_to_number(), 1.0);
    // totalSell=2.0, totalBuy=3.07; pairBnb=1.02 (un-rounded)
    assert_eq!(prop(&dv, "washPairSellPct").js_to_number(), 51.0);
    assert!((prop(&dv, "washPairBuyPct").js_to_number() - (1.02 / 3.07 * 100.0)).abs() < 1e-12);
}

#[test]
fn snapshot_pump_dumps_table_and_router_entry_boundaries() {
    let run = |prices: Vec<f64>, opts: Value| -> Value {
        let arr = JsVal::array(prices.into_iter().map(JsVal::Number).collect());
        jval(&count_pump_dumps(&arr, &d(opts)))
    };
    let cmp = |expected: Value, got: Value| {
        let diffs = compare_json(&expected, &got, &CompareOptions::default());
        assert!(diffs.is_empty(), "expected {} got {}", expected, got);
    };
    cmp(json!({"pumps": 0, "dumps": 0, "total": 0}), run(vec![100.0, 105.0, 100.5, 101.0, 100.2], json!({})));
    cmp(
        json!({"pumps": 1, "dumps": 0, "total": 1}),
        run(vec![100.0; 10].into_iter().chain([110.0, 100.0, 110.0, 100.0]).collect(), json!({})),
    );
    cmp(Value::Null, run(vec![100.0], json!({})));
    cmp(Value::Null, run(vec![100.0, 101.0], json!({})));
    cmp(json!({"pumps": 0, "dumps": 0, "total": 0}), run(vec![100.0, 100.0, 100.0], json!({})));
    cmp(
        json!({"pumps": 1, "dumps": 0, "total": 1}),
        run(vec![100.0, 103.0, 100.5, 104.0, 100.2], json!({"minPct": 2, "sigmaMult": 0.5})),
    );

    // routerEntry boundary: 15 buys (3 via router B) -> 20.0; 14 buys -> null
    let mut rows: Vec<Value> = Vec::new();
    for i in 0..15u64 {
        let (tr, se) = if i < 3 {
            (json!("0x9689992f5b5c09447f15906d8d11214944488341"), Value::Null)
        } else {
            (json!("0xaaaa000000000000000000000000000000000001"), json!("0xaaaa000000000000000000000000000000000001"))
        };
        rows.push(row(10.0 + i as f64, 100 + i, 1, "buy", 0.1, tr, se, 1e-9));
    }
    let d15 = derived(rows.clone(), meta(), json!({}));
    assert_eq!(prop(&d15, "buyN").js_to_number(), 15.0);
    assert_eq!(prop(&d15, "routerBuyN").js_to_number(), 3.0);
    assert_eq!(prop(&d15, "routerEntryBuyPct").js_to_number(), 20.0);
    let d14 = derived(rows[1..].to_vec(), meta(), json!({}));
    assert_eq!(prop(&d14, "buyN").js_to_number(), 14.0);
    assert!(matches!(prop(&d14, "routerEntryBuyPct"), JsVal::Null));

    // router pseudo-wallet excluded from wallets but included in funding totals
    let rows = vec![
        row(10.0, 100, 1, "buy", 0.2, json!("0x1de460f363af910f51726def188f9004276bf4bc"), Value::Null, 1e-9),
        row(11.0, 101, 1, "buy", 0.3, json!("0xbbbb000000000000000000000000000000000002"), json!("0xbbbb000000000000000000000000000000000002"), 1e-9),
    ];
    let dv = derived(rows, meta(), json!({}));
    assert_eq!(prop(&dv, "totalBuyBnb").js_to_number(), 0.5);
    assert_eq!(prop(&dv, "walletCount").js_to_number(), 1.0);
    assert_eq!(prop(&dv, "routerBuyN").js_to_number(), 1.0);
    assert_eq!(prop(&dv, "unresolvedSenderTickCount").js_to_number(), 1.0);
    assert!((prop(&dv, "routerPct").js_to_number() - 40.0).abs() < 1e-12);
    assert!((prop(&dv, "top1BuyPct").js_to_number() - 60.0).abs() < 1e-12);
}

#[test]
fn snapshot_famous_roster_injection_null_and_hit() {
    let w = "0xaaaa000000000000000000000000000000000001";
    let rows = vec![row(0.0, 1, 0, "buy", 0.5, json!(w), json!(w), 1e-9)];
    let hit = derived(rows.clone(), meta(), json!({"famousRoster": [w]}));
    assert_eq!(prop(&hit, "famousHoldPct").js_to_number(), 100.0);
    assert_eq!(prop(&hit, "famousTop1Pct").js_to_number(), 100.0);
    assert_eq!(prop(&hit, "famousFollowerPct").js_to_number(), 0.0);
    assert_eq!(prop(&hit, "famousDominancePct").js_to_number(), 100.0);
    assert_eq!(prop(&hit, "famousDominanceLevel").js_to_string(), "high");
    assert_eq!(prop(&hit, "famousGroupBuyPct").js_to_number(), 100.0);
    assert!(matches!(prop(&hit, "famousFollowerTop3Pct"), JsVal::Null));
    let null_roster = derived(rows, meta(), json!({"famousRoster": null}));
    for k in [
        "famousHoldPct", "famousTop1Pct", "famousFollowerPct", "famousDominancePct",
        "famousDominanceLevel", "famousFollowerTop3Pct", "famousGroupBuyPct",
    ] {
        assert!(matches!(prop(&null_roster, k), JsVal::Null), "key {}", k);
    }
    // no hit in roster -> all null
    let miss = derived(
        vec![row(0.0, 1, 0, "buy", 0.5, json!("0xbbbb000000000000000000000000000000000002"), json!("0xbbbb000000000000000000000000000000000002"), 1e-9)],
        meta(),
        json!({"famousRoster": [w]}),
    );
    assert!(matches!(prop(&miss, "famousGroupBuyPct"), JsVal::Null));
}
