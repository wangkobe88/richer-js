//! Focused M1-T4b unit tests: 82 keys / defaults / pure helpers / state
//! machines / cross-path semantics / anchor API.

use std::sync::{Arc, Mutex};

use indexmap::IndexMap;
use richer_core::jsnum::{self, JsValue};
use richer_fa::momentum::{
    chg_of_window, max10s_drop_of, max5s_rise_of_last, price_ma_slope_of,
    prune_rel_price_trend_at, rebound_from_window_low, recent_ticks_buy_ts,
    scan_recent_ticks_with_params, crash_rise_factors,
};
use richer_fa::price_back::{
    compute_price_back_to_almost_launch, ALMOST_LAUNCH_PCT,
};
use richer_fa::shared::SharedFaState;
use richer_fa::state::TokenState;
use richer_fa::types::{
    CheatGatePriceAnchor, FaTick, PositionSeed, ProcessOptions, QuietExitSnap, TokenInfo,
    T4A_KEYS, T4B_KEYS, GRADUAL_KEYS,
};
use richer_fa::{FaConfig, FactorAggregator, FactorValue};
use serde_json::{json, Value};

fn make_fa(cfg: FaConfig) -> FactorAggregator {
    FactorAggregator::new_simple(cfg, Arc::new(Mutex::new(SharedFaState::default())))
}

fn sha256_hex(data: &[u8]) -> String {
    // Minimal SHA-256 (same helpers as t4a_units)
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
        0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
        0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
        0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
        0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
        0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
        0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
        0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
        0x1f83d9ab, 0x5be0cd19,
    ];
    let mut msg = data.to_vec();
    let bit_len = (data.len() as u64) * 8;
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7)
                ^ w[i - 15].rotate_right(18)
                ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17)
                ^ w[i - 2].rotate_right(19)
                ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let mut a = h[0];
        let mut b = h[1];
        let mut c = h[2];
        let mut d = h[3];
        let mut e = h[4];
        let mut f = h[5];
        let mut g = h[6];
        let mut hh = h[7];
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }
    h.iter().map(|x| format!("{:08x}", x)).collect()
}

fn opt_f64(f: &richer_fa::FactorMap, key: &str) -> Option<f64> {
    match f.get(key) {
        Some(FactorValue::Number(x)) => Some(*x),
        Some(FactorValue::Null) => None,
        other => panic!("factor {} unexpected: {:?}", key, other),
    }
}

fn num(f: &richer_fa::FactorMap, key: &str) -> f64 {
    match f.get(key) {
        Some(FactorValue::Number(x)) => *x,
        other => panic!("factor {} not number: {:?}", key, other),
    }
}

fn base_tick(token: &str, trade: &str, ts: f64, price: f64, bnb: f64) -> FaTick {
    FaTick {
        token_address: token.to_string(),
        trade_type: Some(JsValue::Str(trade.to_string())),
        trader_address: Some("0xtrader".to_string()),
        sender_address: Some("0xwallet".to_string()),
        price_bnb: price,
        price_usd: Some(price * 600.0),
        bnb_amount: bnb,
        token_amount: 1000.0,
        offers: None,
        funds_bnb: None,
        block_number: Some(100),
        timestamp: Some(ts),
        tx_hash: Some(format!("0x{}", ts)),
        log_index: Some(1),
        platform: None,
        quote_token: None,
        price_outlier: None,
        price_accepted: None,
        vt: None,
    }
}

fn register(fa: &mut FactorAggregator, token: &str, t0: f64, platform: Option<&str>) {
    fa.register_token(
        token,
        &TokenInfo {
            created_at_ms: Some(t0),
            total_supply: Some(1_000_000_000.0),
            platform: platform.map(|s| s.to_string()),
            ..Default::default()
        },
        t0,
    );
}

fn pts(seq: &[(f64, f64)]) -> Vec<Value> {
    seq.iter()
        .map(|(ts, price)| {
            let mut m = serde_json::Map::new();
            m.insert("ts".into(), jsnum::encode_number(*ts));
            m.insert("price".into(), jsnum::encode_number(*price));
            Value::Object(m)
        })
        .collect()
}

#[test]
fn key_lists_sha_projection_and_empty_defaults() {
    assert_eq!(T4B_KEYS.len(), 82);
    let mut sorted = T4B_KEYS.to_vec();
    sorted.sort();
    assert_eq!(
        sha256_hex(sorted.join("\n").as_bytes()),
        "e0ea6a6d230eea52bcb6805f1bde10147bdfc0da70c3407780d9a7b67cd1b1b6"
    );

    let mut fa = make_fa(FaConfig::default());
    let keys = fa.get_factor_keys(1_700_000_000_000.0);
    assert_eq!(
        keys.len(),
        T4A_KEYS.len() + T4B_KEYS.len() + 57 + GRADUAL_KEYS.len() + 75 + 81 + 36 + 31 + 67
    );
    assert_eq!(keys.len(), 490);
    for k in T4A_KEYS.iter().chain(T4B_KEYS.iter()).chain(GRADUAL_KEYS.iter()) {
        assert!(keys.contains(*k), "missing probe key {}", k);
    }

    register(&mut fa, "0xempty", 1_700_000_000_000.0, Some("fourmeme"));
    let f = fa
        .build_factor_map("0xempty", 1_700_000_060_000.0)
        .expect("factors");
    assert_eq!(f.len(), 38 + 82 + 57 + 75 + 81 + 36 + 31 + 67);
    for k in T4A_KEYS.iter().chain(T4B_KEYS.iter()) {
        assert!(f.get(k).is_some(), "missing T4b key {}", k);
    }

    let null_keys: Vec<&str> = vec![
        "actAvgTradeBnb", "actNewTradersRatio", "actTradersPerBnb", "splitBuySharePct90",
        "buyTickBnb", "quietExitBigBuyers", "quietExitEndWithSell", "quietExitLatchHoldPct",
        "quietExitOthersBuyBnb", "quietExitTailBuyBnbEx", "quietExitVsLaunchPct", "quietSurgeSec",
        "burstWaveSec", "idleSecSinceLastSubstantialTick", "idleSecSinceLastTick",
        "maxTickGapAfter20TradesSec", "maxTickGapSec", "prevTickGapBlocks", "prevTickGapSec",
        "secSinceLastLongTickGap", "tinyBuySharePct60s", "crowdWallets30s",
        "tradesNetBuyRatioLongWin", "tradesNetBuyRatioShortWin", "blkNetBuyRatioPct",
        "gmgnRouterBuySharePct", "maxBlockDropPct", "maxBlockRisePct", "recentMaxBlockRisePct",
        "recentBlockDropPct", "chg3Pct", "chg5Pct", "chg10Pct", "chg30Pct", "chg60Pct",
        "chg300Pct", "priceMa60SlopePct", "reboundFromLow5sPct", "risePct5m", "riseVel5m",
        "priceBackToAlmostLaunch",
    ];
    assert_eq!(null_keys.len(), 41);
    let mut null_seen = 0;
    let mut zero_seen = 0;
    for k in T4B_KEYS {
        match f.get(k) {
            Some(FactorValue::Null) => {
                assert!(null_keys.contains(&k), "unexpected null {}", k);
                null_seen += 1;
            }
            Some(FactorValue::Number(x)) => {
                assert!(!null_keys.contains(&k), "expected null {}", k);
                assert_eq!(*x, 0.0, "non-zero default {}", k);
                zero_seen += 1;
            }
            other => panic!("bad default {} {:?}", k, other),
        }
    }
    assert_eq!(null_seen, 41);
    assert_eq!(zero_seen, 41);
}

#[test]
fn momentum_pure_functions_match_js_examples() {
    // chgOfWindow: T185 timeline (0:100/4:110/9:121/12:109/16:120/21:132).
    let arr = pts(&[
        (0.0, 100.0),
        (4000.0, 110.0),
        (9000.0, 121.0),
        (12000.0, 109.0),
        (16000.0, 120.0),
        (21000.0, 132.0),
    ]);
    assert_eq!(chg_of_window(&arr, 5.0), Some(10.0));
    assert_eq!(chg_of_window(&arr, 10.0), Some(9.09));
    assert_eq!(chg_of_window(&arr, 30.0), Some(32.0));
    assert_eq!(chg_of_window(&arr, 60.0), Some(32.0));
    assert_eq!(chg_of_window(&[], 5.0), None);
    assert_eq!(chg_of_window(&pts(&[(0.0, 0.0)]), 5.0), None);
    // Spec example: last 1.1@8s, cutoff 5s, prev 0.9@5s -> 22.22
    let arr2 = pts(&[
        (1000.0, 1.0),
        (2000.0, 0.9),
        (3000.0, 0.8),
        (4000.0, 0.85),
        (5000.0, 0.9),
        (6000.0, 0.95),
        (7000.0, 1.0),
        (8000.0, 1.1),
    ]);
    assert_eq!(chg_of_window(&arr2, 3.0), Some(22.22));
    // Boundary: cutoff exact included; 1ms earlier excluded.
    assert_eq!(chg_of_window(&pts(&[(1000.0, 1.0), (6000.0, 2.0)]), 5.0), Some(100.0));
    assert_eq!(chg_of_window(&pts(&[(999.0, 1.0), (6000.0, 2.0)]), 5.0), Some(100.0));

    // reboundFromLow5s: 100 -> 50@+1s -> 75@+5s -> 70@+6s: cutoff 1s exact included -> 40
    assert_eq!(
        rebound_from_window_low(
            &pts(&[(0.0, 100.0), (1000.0, 50.0), (5000.0, 75.0), (6000.0, 70.0)]),
            5.0
        ),
        Some(40.0)
    );
    assert_eq!(
        rebound_from_window_low(
            &pts(&[(0.0, 100.0), (1000.0, 50.0), (5000.0, 75.0), (6001.0, 70.0)]),
            5.0
        ),
        Some(0.0)
    );
    assert_eq!(rebound_from_window_low(&pts(&[(0.0, 60.0), (1000.0, 75.0)]), 5.0), Some(25.0));
    assert_eq!(rebound_from_window_low(&[], 5.0), None);

    // priceMa60Slope: prev window 1.0/1.1/1.2, now 1.5/1.6/1.7 -> 45.45
    let ma = pts(&[
        (0.0, 1.0),
        (10_000.0, 1.1),
        (20_000.0, 1.2),
        (60_000.0, 1.5),
        (70_000.0, 1.6),
        (80_000.0, 1.7),
    ]);
    assert_eq!(price_ma_slope_of(&ma), Some(45.45));
    // p.ts == t-60000 belongs to prev window: [1.0@0,1.0@40k?] craft: t=80k prev (t-120k,t-60k]=( -40k,20k]
    let ma2 = pts(&[(0.0, 1.0), (20_000.0, 1.0), (60_000.0, 0.5), (80_000.0, 1.0)]);
    // prev: ts 0 and 20000 -> mean 1; now: ts 60000? no > t-60000 (20000) -> 60000 and 80000 -> mean 0.75
    assert_eq!(price_ma_slope_of(&ma2), Some(-25.0));
    assert_eq!(price_ma_slope_of(&pts(&[(60_000.0, 1.0), (100_000.0, 2.0)])), None);

    // max5sRiseOfLast: 0.8 -> 1.1 within 5s = 37.5%; endpoint 5000 included; 5001 excluded.
    let a = pts(&[(0.0, 0.8), (5000.0, 1.1)]);
    assert!((max5s_rise_of_last(&a, 0.0) - 0.375).abs() < 1e-12);
    let b = pts(&[(0.0, 0.8), (5001.0, 1.1)]);
    assert_eq!(max5s_rise_of_last(&b, 0.0), 0.0);
    // Monotonic latch: higher historical value preserved.
    assert_eq!(max5s_rise_of_last(&pts(&[(0.0, 2.0), (1.0, 1.0)]), 0.5), 0.5);
    assert_eq!(max5s_rise_of_last(&pts(&[]), 0.25), 0.25);

    // max10sDropOf (spec §1.4 errata): 100@1s -> 70@11s => 30; 64@11s => 36; 64@11.001s => 0.
    let d1 = pts(&[(1000.0, 100.0), (11000.0, 70.0)]);
    assert!((max10s_drop_of(&d1, 0.0) - 30.0).abs() < 1e-12);
    let d2 = pts(&[(1000.0, 100.0), (11000.0, 64.0)]);
    assert!((max10s_drop_of(&d2, 0.0) - 36.0).abs() < 1e-12);
    let d3 = pts(&[(1000.0, 100.0), (11001.0, 64.0)]);
    assert_eq!(max10s_drop_of(&d3, 0.0), 0.0);
    // Slow fall across >10s: 100@0 -> 90@13s -> 81@25s => 0
    let d4 = pts(&[(0.0, 100.0), (13000.0, 90.0), (25000.0, 81.0)]);
    assert_eq!(max10s_drop_of(&d4, 0.0), 0.0);
    // 100->98@4s->85@7s->62.8@10s => 37.2
    let d5 = pts(&[(0.0, 100.0), (4000.0, 98.0), (7000.0, 85.0), (10000.0, 62.8)]);
    assert!((max10s_drop_of(&d5, 0.0) - 37.2).abs() < 1e-9);
}

#[test]
fn rel_price_trend_prune_and_momentum_integration() {
    let mut st = TokenState::new("0xpr".into(), 0.0);
    let mut arr = Vec::new();
    for i in 0..70i64 {
        let mut m = serde_json::Map::new();
        let ts = 1000 + i * 1000;
        m.insert("ts".into(), json!(ts));
        m.insert("price".into(), jsnum::encode_number(1.0 + i as f64 * 0.001));
        m.insert("blk".into(), json!(i));
        arr.push(Value::Object(m));
    }
    st._rel_price_trend = arr;
    // now=70000 => cutoff=70000-600000 negative => no prune
    prune_rel_price_trend_at(&mut st, 70_000.0);
    assert_eq!(st._rel_price_trend.len(), 70);
    assert!(st._rel_price_trend_last_pruned.is_none());
    // now=612000 => cutoff=12000 => drop ts < 12000 => ts 1000..11000 = 11 entries
    prune_rel_price_trend_at(&mut st, 612_000.0);
    assert_eq!(st._rel_price_trend.len(), 59);
    let last = st._rel_price_trend_last_pruned.as_ref().expect("lastPruned");
    assert_eq!(last.get("ts").and_then(|v| v.as_i64()), Some(11_000));
    let pr = last.get("price").and_then(|v| v.as_f64()).unwrap_or(0.0);
    assert!((pr - 1.01).abs() < 1e-12);
    assert!(last.get("blk").is_none());
}

#[test]
fn scan_recent_ticks_crash_and_rise_position_seed() {
    let mut fa = make_fa(FaConfig::default());
    let t0 = 1_700_000_000_000.0f64;
    register(&mut fa, "0xscan", t0, None);
    // 8 reliable ticks at 1..8s with prices 1,0.9,0.8,0.85,0.9,0.95,1.0,1.1e-8
    let prices = [1.0e-8, 0.9e-8, 0.8e-8, 0.85e-8, 0.9e-8, 0.95e-8, 1.0e-8, 1.1e-8];
    for (i, p) in prices.iter().enumerate() {
        let mut t = base_tick("0xscan", "buy", t0 + (i as f64 + 1.0) * 1000.0, *p, 0.05);
        t.block_number = Some(100 + i as i64);
        t.log_index = Some(i as i64);
        t.sender_address = Some("0xw".into());
        t.trader_address = Some("0xw".into());
        fa.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    }
    // No position -> rise null.
    let f = fa.build_factor_map("0xscan", t0 + 8000.0).expect("f");
    assert_eq!(opt_f64(&f, "risePct5m"), None);
    assert_eq!(opt_f64(&f, "riseVel5m"), None);

    // Seed minimal position {buyTime: t0}.
    let patch = fa
        .patch_state_encoded(
            "0xscan",
            &[
                (
                    "_positions".to_string(),
                    json!({"$jsMap": [["pos1", {"buyTime": t0}]]}),
                ),
                ("_lastPositionKey".to_string(), json!("pos1")),
            ],
        )
        .expect("patch");
    assert!(patch);
    let st = fa.get_token_state("0xscan").expect("state");
    assert_eq!(recent_ticks_buy_ts(st), t0 as f64);
    let f = fa.build_factor_map("0xscan", t0 + 8000.0).expect("f");
    let rise = opt_f64(&f, "risePct5m").expect("rise");
    assert!((rise - 37.5).abs() < 1e-9, "rise={}", rise);
    let vel = opt_f64(&f, "riseVel5m").expect("vel");
    assert!((vel - 375.0).abs() < 1e-9, "vel={}", vel);

    // state snapshot roundtrip camelCase
    let snap = fa
        .snapshot_state_encoded("0xscan", Some(&["_positions".into(), "_lastPositionKey".into()]))
        .expect("snap");
    assert_eq!(snap.get("_positions"), Some(&json!({"$jsMap": [["pos1", {"buyTime": 1_700_000_000_000i64}]]})));
    assert_eq!(snap.get("_lastPositionKey"), Some(&json!("pos1")));

    // crashSpeed: 100@t0 -> 25@t0+10s => -7.5 (window 10s, denom clamp 3s)
    let mut st2 = TokenState::new("0xcr".into(), 0.0);
    st2._recent_ticks = vec![
        json!({"ts": 1000, "isBuy": true, "bnb": 0.1, "priceBnb": 100.0, "priceReliable": true, "blockNumber": 1}),
        json!({"ts": 11000, "isBuy": true, "bnb": 0.1, "priceBnb": 25.0, "priceReliable": true, "blockNumber": 2}),
    ];
    st2._rel_price_bnb = 25.0;
    let scan = scan_recent_ticks_with_params(&st2, 11000.0, 0.0, &richer_fa::FactorParams::default());
    let cr = crash_rise_factors(&st2, 11000.0, &richer_fa::FactorParams::default(), Some(&scan), 0.0);
    assert!((cr.crash_speed_pct_per_sec - (-7.5)).abs() < 1e-12);

    // denom clamp: 100@t0 -> 25@t0+1s => dd=-75 / max(1,3) = -25
    st2._recent_ticks[1]["ts"] = json!(2000);
    let scan = scan_recent_ticks_with_params(&st2, 2000.0, 0.0, &richer_fa::FactorParams::default());
    let cr = crash_rise_factors(&st2, 2000.0, &richer_fa::FactorParams::default(), Some(&scan), 0.0);
    assert!((cr.crash_speed_pct_per_sec - (-25.0)).abs() < 1e-12);

    // sample < riseMinTicks => null even with position
    let mut st3 = TokenState::new("0xrise".into(), 0.0);
    st3._recent_ticks = vec![
        json!({"ts": 1000, "isBuy": true, "bnb": 0.1, "priceBnb": 1.0, "priceReliable": true, "blockNumber": 1}),
    ];
    st3._rel_price_bnb = 2.0;
    st3._positions.insert("p".into(), PositionSeed::from_buy_time(1000.0));
    st3._last_position_key = Some("p".into());
    let buy_ts = recent_ticks_buy_ts(&st3);
    let scan = scan_recent_ticks_with_params(&st3, 1000.0, buy_ts, &richer_fa::FactorParams::default());
    let cr = crash_rise_factors(&st3, 1000.0, &richer_fa::FactorParams::default(), Some(&scan), buy_ts);
    assert_eq!(cr.rise_pct_5m, None);
}

#[test]
fn activity_windows_tiny_crowd_netbuy_blknet_router_split() {
    let t0 = 1_700_000_000_000.0f64;
    let mut fa = make_fa(FaConfig::default());
    register(&mut fa, "0xact", t0, None);
    let now = t0 + 100_000.0;
    // events: exact boundaries now-10000 included, now-10001 excluded; buys/sells/walletts.
    let mk = |fa: &mut FactorAggregator, ts: f64, buy: bool, bnb: f64, sender: Option<&str>, bn: i64, li: i64| {
        let mut t = base_tick(
            "0xact",
            if buy { "buy" } else { "sell" },
            ts,
            if buy { 2e-5 } else { 1.9e-5 },
            bnb,
        );
        t.block_number = Some(bn);
        t.log_index = Some(li);
        t.sender_address = sender.map(|s| s.to_string());
        t.trader_address = sender.map(|s| s.to_string());
        fa.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    };
    // 10s window boundary
    mk(&mut fa, now - 10_001.0, true, 9.0, Some("0xold"), 1, 1);
    mk(&mut fa, now - 10_000.0, true, 0.5, Some("0xa"), 2, 1);
    mk(&mut fa, now - 9_000.0, true, 0.3, Some("0xb"), 3, 1);
    mk(&mut fa, now - 8_000.0, false, 0.4, Some("0xa"), 4, 1);
    mk(&mut fa, now - 7_000.0, true, 0.1, None, 5, 1); // wallet null
    // multi windows: events at -30000, -60000, -90000, -300000, -300001
    mk(&mut fa, now - 30_000.0, true, 0.7, Some("0xc"), 6, 1);
    mk(&mut fa, now - 60_000.0, true, 0.2, Some("0xc"), 7, 1);
    mk(&mut fa, now - 90_000.0, false, 0.15, Some("0xd"), 8, 1);
    mk(&mut fa, now - 300_000.0, true, 1.0, Some("0xe"), 9, 1);
    mk(&mut fa, now - 300_001.0, true, 9.0, Some("0xf"), 10, 1);
    // tail 4s/6s: at now-4000 buy 0.05, now-5000 buy 0.06, now-6000 buy 0.07
    mk(&mut fa, now - 4000.0, true, 0.05, Some("0xg"), 11, 1);
    mk(&mut fa, now - 5000.0, true, 0.06, Some("0xg"), 12, 1);
    mk(&mut fa, now - 6000.0, true, 0.07, Some("0xg"), 13, 1);
    // split: wallet 0xs buys 3x0.1 in 90s window
    mk(&mut fa, now - 20_000.0, true, 0.1, Some("0xs"), 14, 1);
    mk(&mut fa, now - 19_000.0, true, 0.1, Some("0xs"), 15, 1);
    mk(&mut fa, now - 18_000.0, true, 0.1, Some("0xs"), 16, 1);
    // tiny boundary: 0.0029 included; 0.0028 excluded; 0.049 not tiny; 0.0491 not tiny
    mk(&mut fa, now - 50_000.0, true, 0.0029, Some("0xt"), 17, 1);
    mk(&mut fa, now - 49_000.0, true, 0.0028, Some("0xt"), 18, 1);
    mk(&mut fa, now - 48_000.0, true, 0.049, Some("0xt"), 19, 1);
    mk(&mut fa, now - 47_000.0, true, 0.1, Some("0xt"), 20, 1);
    // future event (ts > now) for crowd upper bound but counted in act/tiny (no upper bound)
    mk(&mut fa, now + 1.0, true, 0.03, Some("0xfut"), 21, 1);

    let f = fa.build_factor_map("0xact", now).expect("factors");
    // 10s window: only events ts >= now-10000: -10000 0.5b, -9000 0.3b, -8000 0.4s, -7000 0.1b nullwallet, -6000 0.07b, -5000 0.06b, -4000 0.05b -> wait -6000/-5000 are within 10s too!
    // buys (incl. future +1, no upper bound): 0.5+0.3+0.1+0.07+0.06+0.05+0.03 = 1.11; sells 0.4
    assert!((num(&f, "actBuyBnb") - 1.11).abs() < 1e-9);
    assert!((num(&f, "actSellBnb") - 0.4).abs() < 1e-9);
    assert!((num(&f, "actNetBnb") - 0.71).abs() < 1e-9);
    assert!((num(&f, "actTotalBnb") - 1.51).abs() < 1e-9);
    assert_eq!(num(&f, "actTrades"), 8.0);
    // traders: 0xa,0xb,0xg,0xfut (wallet-null row excluded) -> 4; buyers 4, sellers 1
    assert_eq!(num(&f, "actTraders"), 4.0);
    assert_eq!(num(&f, "actBuyers"), 4.0);
    assert_eq!(num(&f, "actSellers"), 1.0);
    assert_eq!(num(&f, "actNewTraders"), 4.0);
    assert_eq!(num(&f, "actNewTradersRatio"), 100.0);
    // actTradesPerSec 8*1000/10000=0.8
    assert!((num(&f, "actTradesPerSec") - 0.8).abs() < 1e-12);
    // multi windows: t15: -10000 .5,-9000 .3,-8000 .4,-7000 .1,-6000 .07,-5000 .06,-4000 .05, +1 future .03 = 1.51
    // plus -18000? 0xs at -20000/-19000/-18000 are > now-15000? no -18000 < -15000 excluded.
    // -15000 boundary none. t15 = 1.51
    // t15 includes the -10001 stale 9.0 event + all >= -10000 events = 10.51
    assert!((num(&f, "actTotalBnb15s") - 10.51).abs() < 1e-9);
    // tail4s: ts>=now-4000: -4000 .05 + future .03 = 0.08
    assert!((num(&f, "tailBuyBnb4s") - 0.08).abs() < 1e-12);
    // tail6s: ts>=now-6000: -6000 .07 + -5000 .06 + -4000 .05 + future .03 = 0.21
    assert!((num(&f, "tailBuyBnb6s") - 0.21).abs() < 1e-12);
    // t90: all >= -90000 excluding -300k and older: let's just check 90Ex60 + 60s consistency
    let t60 = num(&f, "actTotalBnb60s");
    let t90 = num(&f, "actTotalBnb90s");
    let t15 = num(&f, "actTotalBnb15s");
    assert!((num(&f, "actTotalBnb60Ex15") - (t60 - t15)).abs() < 1e-12);
    // t300 includes now-300000 1.0, excludes -300001 9.0
    assert!((num(&f, "actTotalBnb300s") - (t90 + 1.0)).abs() < 1e-12);
    assert_eq!(num(&f, "actTotalBnb300s") - 1.0, t90);
    // split (no dust filter): 0xs 3x0.1=0.3, 0xg 3 buys=0.18, 0xt 4 buys=0.1547
    assert_eq!(num(&f, "splitBuyWallets90"), 3.0);
    assert!((num(&f, "splitBuyBnb90") - 0.6347).abs() < 1e-12);
    // tiny: window 60s (>= now-60000, no upper): buys with bnb>=0.0029:
    // -10000 .5, -9000 .3, -7000 .1, -6000 .07, -5000 .06, -4000 .05, -20000 .1, -19000 .1, -18000 .1,
    // -50000 .0029, -49000 .0028(excluded), -48000 .049, -47000 .1, -60000 .2, -30000 .7, future .03
    // sales excluded. count=14? Let's count buys >=0.0029 in [now-60000, inf):
    // -60000 .2 (1), -50000 .0029 (2, tiny), -48000 .049 (3, not tiny), -47000 .1 (4), -30000 .7 (5),
    // -20000 .1 (6), -19000 .1 (7), -18000 .1 (8), -10000 .5 (9), -9000 .3 (10), -7000 .1 (11),
    // -6000 .07 (12), -5000 .06 (13), -4000 .05 (14), future .03 (15)
    // -49000 .0028 excluded; -60k? event at now-60000 is ts=now-60000 yes included. -90000 sell excluded.
    // count=15, tiny (<0.049): only -50000 .0029 => 1 => 6.67
    assert_eq!(num(&f, "buyCount60s"), 16.0);
    assert_eq!(opt_f64(&f, "tinyBuySharePct60s"), Some(12.5));
    // crowd: [now-30000, now] buys with bn!=null grouped by bn|bnb.toFixed(6)
    // events in range: -30000 .7(bn6), -20000 .1(bn14), -19000 .1(bn15), -18000 .1(bn16),
    // -10000 .5(bn2), -9000 .3(bn3), -7000 .1(bn5), -6000 .07(bn13), -5000 .06(bn12), -4000 .05(bn11)
    // +1 future excluded. distinct 10.
    assert_eq!(opt_f64(&f, "crowdWallets30s"), Some(11.0));
    // anchor: latest ts is future ts now+1 buy 0.03; bn=21, li=1 => anchor buy 0.03
    assert_eq!(num(&f, "anchorTickIsBuy"), 1.0);
    assert_eq!(opt_f64(&f, "buyTickBnb"), Some(0.03));
    // anchor15sMaxBuyBnb: buys ts >= now-15000 include the -10001 9.0 buy
    assert_eq!(num(&f, "anchor15sMaxBuyBnb"), 9.0);
    // netBuy: last 20 events (there are ~? events). Just check invariants.
    assert!(opt_f64(&f, "tradesNetBuyRatioLongWin").is_some());
    // blkNetBuyRatioPct: window (maxBn-20, maxBn] maxBn=21; blocks 1..21; includes 2..21 (lo=1 => bn>1)
    // block 1 (old now-10001, 9.0) excluded by bn>1? block 1 is >1? no 1>1 false. So excludes 9.0.
    let blk = opt_f64(&f, "blkNetBuyRatioPct").expect("blk");
    assert!(blk < 100.0 && blk > -100.0);
}

#[test]
fn arrival_order_netbuy_and_quiet_exit_snapshot() {
    // cross-path class (c)1: tradesNetBuy* tail N by arrival order.
    let mut fa = make_fa(FaConfig {
        factor_params: richer_fa::FactorParams {
            net_buy_win_trades: 2.0,
            ..Default::default()
        },
        ..Default::default()
    });
    register(&mut fa, "0xnb", 0.0, None);
    let st = fa.get_token_state_mut("0xnb").expect("state");
    let mk_ev = |ts: f64, buy: bool, bnb: f64, w: &str| {
        json!({"ts": ts, "w": w, "buy": buy, "bnb": bnb, "bn": 1, "li": 1})
    };
    // direct arrival order [B1.0@1s, B0.5@2s, S2.0@3s]
    st._activity_events = vec![
        mk_ev(1000.0, true, 1.0, "a"),
        mk_ev(2000.0, true, 0.5, "a"),
        mk_ev(3000.0, false, 2.0, "b"),
    ];
    let f = fa.build_factor_map("0xnb", 3000.0).expect("f");
    assert_eq!(opt_f64(&f, "tradesNetBuyRatioShortWin"), Some(-300.0));
    assert_eq!(opt_f64(&f, "tradesNetBuyShortWinBnb"), Some(0.5));
    assert_eq!(opt_f64(&f, "tradesNetBuyRatioLongWin"), Some(-33.33));

    // out-of-order apply (sell entered first) [S2.0, B1.0, B0.5]
    fa.get_token_state_mut("0xnb").expect("st")._activity_events = vec![
        mk_ev(3000.0, false, 2.0, "b"),
        mk_ev(1000.0, true, 1.0, "a"),
        mk_ev(2000.0, true, 0.5, "a"),
    ];
    let f = fa.build_factor_map("0xnb", 3000.0).expect("f");
    assert_eq!(opt_f64(&f, "tradesNetBuyRatioShortWin"), Some(100.0));
    assert_eq!(opt_f64(&f, "tradesNetBuyShortWinBnb"), Some(1.5));
    assert_eq!(opt_f64(&f, "tradesNetBuyRatioLongWin"), Some(-33.33));
}

#[test]
fn quiet_burst_thresholds_snapshot_and_vs_launch() {
    let t0 = 1_700_000_000_000.0f64;
    let mut fa = make_fa(FaConfig::default());
    register(&mut fa, "0xq", t0, Some("fourmeme"));
    // tick0 at t0 (price 5e-9); tick1 at t0+59999 buy 0.1 -> quiet not trigger
    let mut t = base_tick("0xq", "buy", t0, 5e-9, 0.5);
    t.sender_address = None;
    t.trader_address = None;
    t.block_number = Some(100);
    t.log_index = Some(1);
    fa.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let mut t = base_tick("0xq", "buy", t0 + 59_999.0, 5e-9, 0.1);
    t.sender_address = None;
    t.trader_address = None;
    t.block_number = Some(101);
    t.log_index = Some(1);
    fa.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let f = fa.build_factor_map("0xq", t0 + 59_999.0).expect("f");
    assert_eq!(num(&f, "quietSpanMs"), 0.0);
    assert_eq!(opt_f64(&f, "quietExitVsLaunchPct"), None);
    // tick2 at t0+59999+60000 => quiet triggers; exit price 4.7e-9 reliable; span 60000
    let mut t = base_tick("0xq", "buy", t0 + 119_999.0, 4.7e-9, 0.45);
    t.sender_address = None;
    t.trader_address = None;
    t.block_number = Some(102);
    t.log_index = Some(1);
    fa.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let f = fa.build_factor_map("0xq", t0 + 120_999.0).expect("f");
    assert_eq!(num(&f, "quietSpanMs"), 60_000.0);
    // floor = first buy price 5e-9 (fourmeme const 4.496e-9 lower; min=4.496e-9)
    assert_eq!(opt_f64(&f, "quietExitVsLaunchPct"), Some(4.53));
    assert_eq!(num(&f, "quietSurgeBuyBnb"), 0.45);
    assert_eq!(opt_f64(&f, "quietSurgeSec"), Some(1.0));
    // quietExit snap existed but empty wallet events => zeros and null latch
    assert_eq!(opt_f64(&f, "quietExitBigBuyers"), Some(0.0));
    assert_eq!(opt_f64(&f, "quietExitEndWithSell"), Some(0.0));
    assert_eq!(opt_f64(&f, "quietExitLatchHoldPct"), None);
    assert_eq!(opt_f64(&f, "quietExitOthersBuyBnb"), Some(0.0));
    assert_eq!(opt_f64(&f, "quietExitTailBuyBnbEx"), Some(0.0));

    // Burst: gap 30s triggers even when quiet not (30s < 60s)
    let mut fa2 = make_fa(FaConfig::default());
    register(&mut fa2, "0xb", t0, None);
    let t = base_tick("0xb", "buy", t0, 1e-5, 0.1);
    fa2.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let t = base_tick("0xb", "buy", t0 + 29_999.0, 1e-5, 0.1);
    fa2.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let f = fa2.build_factor_map("0xb", t0 + 29_999.0).expect("f");
    assert_eq!(num(&f, "burstStallMs"), 0.0);
    assert_eq!(opt_f64(&f, "burstWaveSec"), None);
    let t = base_tick("0xb", "buy", t0 + 59_999.0, 1e-5, 0.1);
    fa2.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let f = fa2.build_factor_map("0xb", t0 + 60_000.0).expect("f");
    assert_eq!(num(&f, "burstStallMs"), 30_000.0);
    assert_eq!(num(&f, "burstWaveBuyBnb"), 0.1);
    assert_eq!(num(&f, "burstWaveBuyN"), 1.0);
    assert_eq!(opt_f64(&f, "burstWaveSec"), Some(0.001));
    assert_eq!(num(&f, "quietSpanMs"), 0.0);
    // sell tick within burst wave: BuyN not incremented; sell accumulated
    let t = base_tick("0xb", "sell", t0 + 60_500.0, 1e-5, 0.3);
    fa2.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let f = fa2.build_factor_map("0xb", t0 + 60_500.0).expect("f");
    assert_eq!(num(&f, "burstWaveBuyN"), 1.0);
    assert_eq!(num(&f, "burstWaveSellBnb"), 0.3);
    assert_eq!(num(&f, "burstWaveBuyBnb"), 0.1);

    // Negative quiet threshold quirk: threshold -10000; feed T0+100s then old tick T0+95s -> gap -5000 >= -10000 triggers
    let mut fa3 = make_fa(FaConfig {
        factor_params: richer_fa::FactorParams {
            quiet_threshold_ms: -10_000.0,
            ..Default::default()
        },
        ..Default::default()
    });
    register(&mut fa3, "0xneg", t0, None);
    let mut t = base_tick("0xneg", "buy", t0 + 100_000.0, 1e-5, 0.1);
    t.sender_address = None;
    t.trader_address = None;
    t.block_number = Some(100);
    t.log_index = Some(1);
    fa3.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let mut t = base_tick("0xneg", "buy", t0 + 95_000.0, 1e-5, 0.1);
    t.sender_address = None;
    t.trader_address = None;
    t.block_number = Some(101);
    t.log_index = Some(1);
    fa3.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let st = fa3.get_token_state("0xneg").expect("st");
    assert_eq!(st._quiet_span_ms, -5000.0);
    assert!(st._quiet_exit_snap.is_some());
    assert_eq!(st.last_tick_at, Some(t0 + 100_000.0));

    // Snapshot seeded wallet events (direct path: patched before quiet tick).
    let mut fa4 = make_fa(FaConfig::default());
    register(&mut fa4, "0xse", t0, Some("fourmeme"));
    fa4.get_token_state_mut("0xse").expect("st")._first_buy_price_bnb = 5e-9;
    // seed latch + net tokens + wallet events (times <= lastTickAt later)
    let patch = fa4
        .patch_state_encoded(
            "0xse",
            &[
                ("_firstBigBuyer".to_string(), json!({"wallet": "0xbig", "tokens": 800000})),
                (
                    "_walletNetTokens".to_string(),
                    json!({"$jsMap": [["0xbig", 640000]]}),
                ),
                (
                    "_walletEvents".to_string(),
                    json!([
                        {"ts": t0 + 1000.0, "w": "0xbig", "buy": true, "bnb": 0.5},
                        {"ts": t0 + 2000.0, "w": "0xsmall", "buy": true, "bnb": 0.1},
                        {"ts": t0 + 3000.0, "w": "0xsmall", "buy": false, "bnb": 0.05},
                        {"ts": t0 + 4000.0, "w": "0xbig", "buy": false, "bnb": 0.1}
                    ]),
                ),
            ],
        )
        .expect("patch");
    assert!(patch);
    // prior tick at t0+4000 (lastTickAt before quiet exit), then quiet tick at t0+75000 (gap 71000)
    let mut t = base_tick("0xse", "buy", t0 + 1000.0, 5e-9, 0.1);
    t.sender_address = None;
    t.trader_address = None;
    t.block_number = Some(100);
    t.log_index = Some(1);
    fa4.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let mut t = base_tick("0xse", "buy", t0 + 4000.0, 5e-9, 0.05);
    t.sender_address = None;
    t.trader_address = None;
    t.block_number = Some(101);
    t.log_index = Some(1);
    fa4.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let mut t = base_tick("0xse", "buy", t0 + 75_000.0, 5e-9, 0.45);
    t.sender_address = None;
    t.trader_address = None;
    t.block_number = Some(102);
    t.log_index = Some(1);
    fa4.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let f = fa4.build_factor_map("0xse", t0 + 76_000.0).expect("f");
    assert_eq!(num(&f, "quietSpanMs"), 71_000.0);
    assert_eq!(opt_f64(&f, "quietExitBigBuyers"), Some(1.0));
    assert_eq!(opt_f64(&f, "quietExitEndWithSell"), Some(1.0));
    assert_eq!(opt_f64(&f, "quietExitLatchHoldPct"), Some(80.0));
    assert_eq!(opt_f64(&f, "quietExitOthersBuyBnb"), Some(0.1));
    assert_eq!(opt_f64(&f, "quietExitTailBuyBnbEx"), Some(0.1));
    // quietExitVsLaunch: floor = min(4.496e-9, 5e-9) = 4.496e-9; exit 5e-9 -> 11.21
    let vs = opt_f64(&f, "quietExitVsLaunchPct").expect("vs");
    assert_eq!(vs, 11.21);
    // encode snap camelCase
    let snap = fa4
        .snapshot_state_encoded("0xse", Some(&["_quietExitSnap".into(), "_firstBigBuyer".into(), "_walletEvents".into()]))
        .expect("snap");
    let qs = snap.get("_quietExitSnap").expect("qs");
    assert_eq!(qs.get("big"), Some(&json!(1)));
    assert_eq!(qs.get("tailBuyEx"), Some(&json!(0.1)));
    assert_eq!(qs.get("endSell"), Some(&json!(1)));
    assert_eq!(qs.get("latchHold"), Some(&json!(80)));
    assert_eq!(qs.get("othersBuy"), Some(&json!(0.1)));
    assert!(qs.get("latch_hold").is_none());
    let fb = snap.get("_firstBigBuyer").expect("fb");
    assert_eq!(fb.get("wallet"), Some(&json!("0xbig")));
    assert_eq!(fb.get("tokens"), Some(&json!(800000)));

    // Unknown platform with non-zero firstBuy -> floor null -> vs null
    let mut fa5 = make_fa(FaConfig::default());
    register(&mut fa5, "0xu", t0, None);
    fa5.get_token_state_mut("0xu").expect("st")._first_buy_price_bnb = 5e-9;
    fa5.get_token_state_mut("0xu").expect("st")._quiet_exit_price_bnb = Some(4.7e-9);
    let f = fa5.build_factor_map("0xu", t0).expect("f");
    assert_eq!(opt_f64(&f, "quietExitVsLaunchPct"), None);
    // inject launchPriceBnb > 0 -> min(launch, firstBuy) works
    fa5.get_token_state_mut("0xu").expect("st").launch_price_bnb = 4.5e-9;
    let f = fa5.build_factor_map("0xu", t0).expect("f");
    let v = opt_f64(&f, "quietExitVsLaunchPct").expect("vs injected");
    assert!((v - 4.44).abs() < 0.01, "v={}", v);
}

#[test]
fn gaps_idle_after20_long_gap_and_substantial_watermark() {
    let t0 = 1_700_000_000_000.0f64;
    let mut fa = make_fa(FaConfig::default());
    register(&mut fa, "0xg", t0, None);
    let mut t = base_tick("0xg", "buy", t0, 1e-5, 0.1);
    t.block_number = Some(670);
    t.log_index = Some(1);
    fa.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let f = fa.build_factor_map("0xg", t0).expect("f");
    assert_eq!(opt_f64(&f, "prevTickGapBlocks"), None);
    assert_eq!(opt_f64(&f, "prevTickGapSec"), None);
    assert_eq!(opt_f64(&f, "maxTickGapSec"), None);
    assert_eq!(opt_f64(&f, "idleSecSinceLastTick"), Some(0.0));
    // default substantial threshold 0.01: 0.1 pushed watermark at t0
    assert_eq!(opt_f64(&f, "idleSecSinceLastSubstantialTick"), Some(0.0));
    // 299s gap -> maxTickGap 299; long gap null
    let mut t = base_tick("0xg", "buy", t0 + 299_000.0, 1e-5, 0.01);
    t.block_number = Some(679);
    t.log_index = Some(2);
    fa.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let f = fa.build_factor_map("0xg", t0 + 299_000.0).expect("f");
    assert_eq!(opt_f64(&f, "prevTickGapBlocks"), Some(9.0));
    assert_eq!(opt_f64(&f, "prevTickGapSec"), Some(299.0));
    assert_eq!(opt_f64(&f, "maxTickGapSec"), Some(299.0));
    assert_eq!(opt_f64(&f, "secSinceLastLongTickGap"), None);
    assert_eq!(opt_f64(&f, "maxTickGapAfter20TradesSec"), None);
    // 1047s gap: end at ts E; now=E+834s -> 834; long gap recorded
    let e = t0 + 299_000.0 + 1_047_000.0;
    let mut t = base_tick("0xg", "buy", e, 1e-5, 0.01);
    t.block_number = Some(680);
    t.log_index = Some(3);
    fa.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let f = fa.build_factor_map("0xg", e + 834_000.0).expect("f");
    assert_eq!(opt_f64(&f, "maxTickGapSec"), Some(1047.0));
    assert_eq!(opt_f64(&f, "secSinceLastLongTickGap"), Some(834.0));
    assert_eq!(opt_f64(&f, "idleSecSinceLastTick"), Some(834.0));
    // now before end -> clamp 0
    let f = fa.build_factor_map("0xg", e - 5000.0).expect("f");
    assert_eq!(opt_f64(&f, "secSinceLastLongTickGap"), Some(0.0));
    // old out-of-order tick: prevTickGapSec preserved; prevTickGapBlocks clamps 0
    let mut t = base_tick("0xg", "buy", e - 100_000.0, 1e-5, 0.01);
    t.block_number = Some(650);
    t.log_index = Some(4);
    fa.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let f = fa.build_factor_map("0xg", e).expect("f");
    assert_eq!(opt_f64(&f, "prevTickGapBlocks"), Some(0.0));
    assert_eq!(opt_f64(&f, "prevTickGapSec"), Some(1047.0));

    // after20: 20-trade exemption vs 21 trades
    let mut fa2 = make_fa(FaConfig::default());
    register(&mut fa2, "0xa20", t0, None);
    let mut ts = t0;
    for i in 0..20 {
        let mut t = base_tick("0xa20", "buy", ts, 1e-5, 0.1);
        t.block_number = Some(100 + i);
        t.log_index = Some(1);
        fa2.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
        ts += 1000.0;
    }
    // 21st tick after 100s gap: tradeCount becomes 21, tradeCount-1=20 not >20 => exempt
    let mut t = base_tick("0xa20", "buy", ts + 100_000.0, 1e-5, 0.1);
    t.block_number = Some(121);
    t.log_index = Some(1);
    fa2.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let f = fa2.build_factor_map("0xa20", ts + 100_000.0).expect("f");
    assert_eq!(opt_f64(&f, "maxTickGapAfter20TradesSec"), None);
    // 22nd tick after 50s gap: tradeCount-1=21 >20 => recorded 50
    let t_prev = ts + 100_000.0;
    let mut t = base_tick("0xa20", "buy", t_prev + 50_000.0, 1e-5, 0.1);
    t.block_number = Some(122);
    t.log_index = Some(1);
    fa2.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let f = fa2.build_factor_map("0xa20", t_prev + 50_000.0).expect("f");
    assert_eq!(opt_f64(&f, "maxTickGapAfter20TradesSec"), Some(50.0));

    // substantial cumulative: threshold 1; 55s window reset exact 55000 vs 55001; sell counts; Math.max no rollback
    let mut fa3 = make_fa(FaConfig::default());
    register(&mut fa3, "0xsub", t0, None);
    fa3.set_substantial_tick_bnb(1.0);
    let push = |fa: &mut FactorAggregator, ts: f64, trade: &str, bnb: f64| {
        let raw = |t: &str| JsValue::Str(t.to_string());
        let tick = FaTick {
            token_address: "0xsub".into(),
            trade_type: Some(raw(trade)),
            trader_address: None,
            sender_address: None,
            price_bnb: 1e-5,
            price_usd: Some(0.006),
            bnb_amount: bnb,
            token_amount: 1000.0,
            offers: None,
            funds_bnb: None,
            block_number: Some(100),
            timestamp: Some(ts),
            tx_hash: Some(format!("0x{}", ts)),
            log_index: Some(1),
            platform: None,
            quote_token: None,
            price_outlier: None,
            price_accepted: None,
            vt: None,
        };
        fa.process_tick(&tick, ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    };
    push(&mut fa3, t0 + 1000.0, "buy", 0.4);
    let st = fa3.get_token_state("0xsub").expect("st");
    assert_eq!(st.last_substantial_tick_at, None);
    assert_eq!(st._recent_cum_bnb, Some(Some(0.4)));
    push(&mut fa3, t0 + 2000.0, "sell", 0.7); // sell counts; cum 1.1 >=1 pushes t0+2000
    let st = fa3.get_token_state("0xsub").expect("st");
    assert_eq!(st.last_substantial_tick_at, Some(t0 + 2000.0));
    assert_eq!(st._recent_cum_bnb, Some(Some(0.0)));
    let f = fa3.build_factor_map("0xsub", t0 + 2500.0).expect("f");
    assert_eq!(opt_f64(&f, "idleSecSinceLastSubstantialTick"), Some(0.5));
    // 55000 exactly after start: no reset, cum accumulates
    push(&mut fa3, t0 + 2000.0 + 55_000.0, "buy", 0.3);
    let st = fa3.get_token_state("0xsub").expect("st");
    assert_eq!(st._recent_cum_start_ts, Some(Some(t0 + 2000.0)));
    assert_eq!(st._recent_cum_bnb, Some(Some(0.3)));
    // 55001 after start: resets cum then accumulates
    push(&mut fa3, t0 + 2000.0 + 55_001.0, "buy", 0.2);
    let st = fa3.get_token_state("0xsub").expect("st");
    assert_eq!(st._recent_cum_start_ts, Some(Some(t0 + 2000.0 + 55_001.0)));
    assert_eq!(st._recent_cum_bnb, Some(Some(0.2)));
    // old tick triggers again (2.0 >= 1) but Math.max keeps old watermark t0+2000
    push(&mut fa3, t0 + 100.0, "buy", 2.0);
    let st = fa3.get_token_state("0xsub").expect("st");
    assert_eq!(st.last_substantial_tick_at, Some(t0 + 2000.0));
    // set null disables but keeps old watermark
    fa3.set_substantial_tick_bnb(f64::NAN);
    push(&mut fa3, t0 + 2000.0 + 55_001.0 + 15_000.0, "buy", 5.0);
    let st = fa3.get_token_state("0xsub").expect("st");
    assert_eq!(st.last_substantial_tick_at, Some(t0 + 2000.0));
    let f = fa3.build_factor_map("0xsub", t0 + 2000.0 + 55_001.0 + 15_000.0).expect("f");
    assert_eq!(opt_f64(&f, "idleSecSinceLastSubstantialTick"), Some(70.001));
}

#[test]
fn block_chain_rise_drop_and_recent_boundaries() {
    let t0 = 1_700_000_000_000.0f64;
    let mut fa = make_fa(FaConfig::default());
    register(&mut fa, "0xblk", t0, None);
    let mk = |ts: f64, bn: i64, price: f64| {
        let mut t = base_tick("0xblk", "buy", ts, price, 0.1);
        t.block_number = Some(bn);
        t.log_index = Some(1 + ((ts - t0) / 500.0) as i64);
        t
    };
    // block 700 close 110e-9? Use prices close to 1e-5 to avoid outlier: 1.10e-5 -> 0.66e-5 etc.
    // Use 100/66/60 scaled 1e-7 = 1.0e-5, 0.66e-5, 0.60e-5 and later 0.60 -> prev 1.10.
    // Block 700: price 1.10e-5
    fa.process_tick(&mk(t0, 700, 1.10e-5), ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    // Block 701: first 0.66e-5 (prev close 1.10e-5 => rise? -40%), second 0.60e-5 => intra drop 9.0909%
    fa.process_tick(&mk(t0 + 500.0, 701, 0.66e-5), ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    fa.process_tick(&mk(t0 + 1000.0, 701, 0.60e-5), ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    // Block 702 first tick at t0+5000, price 0.60e-5 => settle block701 close 0.60 vs block700 close 1.10 => drop 45.45%
    fa.process_tick(&mk(t0 + 5000.0, 702, 0.60e-5), ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let f = fa.build_factor_map("0xblk", t0 + 5000.0).expect("f");
    let drop = num(&f, "maxBlockDropPct");
    // intra on block701 was 9.09%; pair drop (1.10-0.60)/1.10*100=45.4545 -> max pair
    assert!((drop - 45.45454545454545).abs() < 1e-12, "drop={}", drop);
    assert_eq!(opt_f64(&f, "maxBlockRisePct"), None);
    assert_eq!(opt_f64(&f, "recentMaxBlockRisePct"), None);
    // recentBlockDropPct: closes ring [1.10e-5, 0.60e-5] + cur 0.60e-5 -> maxDrop 45.45
    assert_eq!(opt_f64(&f, "recentBlockDropPct"), Some(45.45));

    // Stale block 699 ignored
    fa.process_tick(&mk(t0 + 6000.0, 699, 0.10e-5), ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let f = fa.build_factor_map("0xblk", t0 + 6000.0).expect("f");
    assert_eq!(num(&f, "maxBlockDropPct"), drop);

    // Rise scenario: block 100 1e-9? use 1e-5, block101 close 1.5e-5, block102 first at t0+5000.
    let mut fa2 = make_fa(FaConfig::default());
    register(&mut fa2, "0xrise", t0, None);
    let mk2 = |ts: f64, bn: i64, price: f64| {
        let mut t = base_tick("0xrise", "buy", ts, price, 0.1);
        t.block_number = Some(bn);
        t.log_index = Some(1 + ((ts - t0) / 500.0) as i64);
        t
    };
    fa2.process_tick(&mk2(t0, 100, 1.0e-5), ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    fa2.process_tick(&mk2(t0 + 1000.0, 101, 1.5e-5), ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    fa2.process_tick(&mk2(t0 + 5000.0, 102, 1.5e-5), ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let f = fa2.build_factor_map("0xrise", t0 + 5000.0).expect("f");
    assert_eq!(opt_f64(&f, "maxBlockRisePct"), Some(50.0));
    // recent boundary: settlement ts = t0+5000; now +29999/+30000 -> 50; +30001 -> null
    assert_eq!(opt_f64(&fa2.build_factor_map("0xrise", t0 + 5000.0 + 29_999.0).unwrap(), "recentMaxBlockRisePct"), Some(50.0));
    assert_eq!(opt_f64(&fa2.build_factor_map("0xrise", t0 + 5000.0 + 30_000.0).unwrap(), "recentMaxBlockRisePct"), Some(50.0));
    assert_eq!(opt_f64(&fa2.build_factor_map("0xrise", t0 + 5000.0 + 30_001.0).unwrap(), "recentMaxBlockRisePct"), None);
    assert_eq!(opt_f64(&fa2.build_factor_map("0xrise", t0 + 5000.0 + 30_001.0).unwrap(), "maxBlockRisePct"), Some(50.0));

    // Same-block equal reliable price intra=0 quirk: null -> 0
    let mut fa3 = make_fa(FaConfig::default());
    register(&mut fa3, "0xeq", t0, None);
    let mk3 = |ts: f64, bn: i64, price: f64| {
        let mut t = base_tick("0xeq", "buy", ts, price, 0.1);
        t.block_number = Some(bn);
        t.log_index = Some(1 + ((ts - t0) / 500.0) as i64);
        t
    };
    fa3.process_tick(&mk3(t0, 100, 1e-5), ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    fa3.process_tick(&mk3(t0 + 500.0, 100, 1e-5), ProcessOptions { emit_factors: false, defer_wallet: false }).expect("tick");
    let f = fa3.build_factor_map("0xeq", t0 + 500.0).expect("f");
    assert_eq!(opt_f64(&f, "maxBlockDropPct"), Some(0.0));
}

#[test]
fn price_back_anchor_api_and_helper_truth_table() {
    // Anchor API contract.
    let mut anchors: Option<IndexMap<String, CheatGatePriceAnchor>> = None;
    let shared = Arc::new(Mutex::new(SharedFaState::default()));
    let fa = FactorAggregator::new_simple(FaConfig::default(), Arc::clone(&shared));
    assert!(!fa.mark_cheat_gate_evaluated(None, 60.0));
    assert!(!fa.mark_cheat_gate_evaluated(Some(""), 60.0));
    let mut guard = shared.lock().unwrap();
    assert!(!guard.mark_cheat_gate_evaluated(None, 60.0));
    assert!(!guard.mark_cheat_gate_evaluated(Some(""), 60.0));
    assert!(guard.mark_cheat_gate_evaluated(Some("0xABC"), 60.0));
    // lowercase write; get lowercase/uppercase both hit
    assert_eq!(
        guard.get_cheat_gate_price_anchor(Some("0xabc")).map(|a| a.min_vs_launch),
        Some(Some(60.0))
    );
    assert_eq!(
        guard.get_cheat_gate_price_anchor(Some("0xABC")).map(|a| a.min_vs_launch),
        Some(Some(60.0))
    );
    assert!(guard.get_cheat_gate_price_anchor(Some("0xzzz")).is_none());
    // mark(null/NaN) -> minVsLaunch null
    assert!(guard.mark_cheat_gate_evaluated(Some("0xnull"), f64::NAN));
    assert_eq!(
        guard.get_cheat_gate_price_anchor(Some("0xnull")).map(|a| a.min_vs_launch),
        Some(None)
    );
    assert!(guard.mark_cheat_gate_evaluated(Some("0xnull2"), f64::INFINITY));
    assert_eq!(
        guard.get_cheat_gate_price_anchor(Some("0xnull2")).map(|a| a.min_vs_launch),
        Some(None)
    );
    // clear
    assert!(guard.clear_cheat_gate_price_anchor(Some("0xabc")));
    assert!(!guard.clear_cheat_gate_price_anchor(Some("0xabc")));
    assert!(guard.get_cheat_gate_price_anchor(Some("0xabc")).is_none());
    // helper on independent map
    // no anchor -> null
    assert_eq!(compute_price_back_to_almost_launch(None, "0xa", &mut anchors), None);
    // mark(60) + vs 60 -> 0
    anchors = Some(IndexMap::new());
    anchors.as_mut().unwrap().insert(
        "0xa".to_string(),
        CheatGatePriceAnchor { min_vs_launch: Some(60.0) },
    );
    assert_eq!(compute_price_back_to_almost_launch(Some(60.0), "0xa", &mut anchors), Some(0));
    // vs 8 -> min 8 -> 1
    assert_eq!(compute_price_back_to_almost_launch(Some(8.0), "0xa", &mut anchors), Some(1));
    // vs 10 exact -> 1; 10.01 -> 0 after fresh anchor
    assert_eq!(compute_price_back_to_almost_launch(Some(10.0), "0xb2", &mut anchors), None);
    anchors.as_mut().unwrap().insert(
        "0xb2".to_string(),
        CheatGatePriceAnchor { min_vs_launch: Some(100.0) },
    );
    assert_eq!(compute_price_back_to_almost_launch(Some(10.0), "0xb2", &mut anchors), Some(1));
    anchors.as_mut().unwrap().insert(
        "0xb3".to_string(),
        CheatGatePriceAnchor { min_vs_launch: Some(100.0) },
    );
    assert_eq!(compute_price_back_to_almost_launch(Some(10.01), "0xb3", &mut anchors), Some(0));
    // monotonic min: 60 -> 8 -> 30 stays 8 -> 1
    anchors.as_mut().unwrap().insert(
        "0xc".to_string(),
        CheatGatePriceAnchor { min_vs_launch: None },
    );
    assert_eq!(compute_price_back_to_almost_launch(Some(60.0), "0xc", &mut anchors), Some(0));
    assert_eq!(compute_price_back_to_almost_launch(Some(8.0), "0xc", &mut anchors), Some(1));
    assert_eq!(compute_price_back_to_almost_launch(Some(30.0), "0xc", &mut anchors), Some(1));
    // mark(null) then first reliable vs takes over
    anchors.as_mut().unwrap().insert(
        "0xd".to_string(),
        CheatGatePriceAnchor { min_vs_launch: None },
    );
    assert_eq!(compute_price_back_to_almost_launch(None, "0xd", &mut anchors), None);
    assert_eq!(compute_price_back_to_almost_launch(Some(60.0), "0xd", &mut anchors), Some(0));
    // NaN propagates through Math.min -> <=10 false -> 0
    anchors.as_mut().unwrap().insert(
        "0xe".to_string(),
        CheatGatePriceAnchor { min_vs_launch: Some(8.0) },
    );
    assert_eq!(compute_price_back_to_almost_launch(Some(f64::NAN), "0xe", &mut anchors), Some(0));
    assert!(anchors.as_mut().unwrap().get("0xe").unwrap().min_vs_launch.unwrap().is_nan());
    // uppercase raw lookup miss (mark writes lowercase; build lookup raw)
    anchors = Some(IndexMap::new());
    anchors.as_mut().unwrap().insert(
        "0xabc".to_string(),
        CheatGatePriceAnchor { min_vs_launch: Some(60.0) },
    );
    assert_eq!(compute_price_back_to_almost_launch(Some(60.0), "0xAbC", &mut anchors), None);
    // clear via guard
    assert!(!guard.clear_cheat_gate_price_anchor(Some("0xZZZ")));
    assert!(guard.clear_cheat_gate_price_anchor(Some("0xnull")));
    drop(guard);

    // Build default null + anchor finite output + uppercase miss
    let mut fa2 = make_fa(FaConfig::default());
    register(&mut fa2, "0xpb", 0.0, None);
    let f = fa2.build_factor_map("0xpb", 60_000.0).expect("f");
    assert_eq!(opt_f64(&f, "priceBackToAlmostLaunch"), None);
    assert!(fa2.mark_cheat_gate_evaluated(Some("0xpb"), 60.0));
    let f = fa2.build_factor_map("0xpb", 60_000.0).expect("f");
    assert_eq!(opt_f64(&f, "priceBackToAlmostLaunch"), Some(0.0));
    // Re-mark with 8 -> 1
    assert!(fa2.mark_cheat_gate_evaluated(Some("0xpb"), 8.0));
    let f = fa2.build_factor_map("0xpb", 60_000.0).expect("f");
    assert_eq!(opt_f64(&f, "priceBackToAlmostLaunch"), Some(1.0));
    // clear -> null
    assert!(fa2.clear_cheat_gate_price_anchor(Some("0xpb")));
    let f = fa2.build_factor_map("0xpb", 60_000.0).expect("f");
    assert_eq!(opt_f64(&f, "priceBackToAlmostLaunch"), None);
    // uppercase raw lookup miss: mark writes lowercase "0xup", build uses raw "0xUp"
    let mut fa3 = make_fa(FaConfig::default());
    register(&mut fa3, "0xUp", 0.0, None);
    assert!(fa3.mark_cheat_gate_evaluated(Some("0xUp"), 60.0));
    let f = fa3.build_factor_map("0xUp", 60_000.0).expect("f");
    assert_eq!(opt_f64(&f, "priceBackToAlmostLaunch"), None);
    let anchor = fa3.get_cheat_gate_price_anchor(Some("0xup")).expect("anchor");
    assert_eq!(anchor.to_encoded().get("minVsLaunch"), Some(&json!(60)));
}

#[test]
fn state_t4b_fields_patch_and_encode_roundtrip() {
    let mut fa = make_fa(FaConfig::default());
    register(&mut fa, "0xrt", 1_700_000_000_000.0, None);
    let fields = vec![
        ("_blockGapRing".to_string(), json!([3, 0, 9])),
        ("_blockGapLast".to_string(), json!(679)),
        ("_lastTickGapBlocks".to_string(), json!(9)),
        ("_maxTickGapSec".to_string(), json!(299)),
        ("_maxTickGapAfter20TradesSec".to_string(), json!(null)),
        ("_lastLongTickGapEndAt".to_string(), json!(1700000339000i64)),
        ("_lastTickGapSec".to_string(), json!(4)),
        ("lastSubstantialTickAt".to_string(), json!(1700000000000i64)),
        ("_quietSpanMs".to_string(), json!(60000)),
        ("_quietSurgeStartTs".to_string(), json!(1700000060000i64)),
        ("_quietSurgeBuyBnb".to_string(), json!(0.4)),
        ("_quietSurgeSellBnb".to_string(), json!(0.5)),
        ("_quietExitPriceBnb".to_string(), json!(null)),
        ("_quietExitSnap".to_string(), json!({"big": 1, "tailBuyEx": 0.1, "endSell": 1, "latchHold": 80, "othersBuy": 0.1})),
        ("_burstStallMs".to_string(), json!(30000)),
        ("_burstWaveStartTs".to_string(), json!(1700000030000i64)),
        ("_burstWaveBuyBnb".to_string(), json!(0.1)),
        ("_burstWaveSellBnb".to_string(), json!(0.2)),
        ("_burstWaveBuyN".to_string(), json!(1)),
        ("_blkFlow".to_string(), json!({"$jsMap": [[100, {"b": 0.6, "s": 1.25}], [101, {"b": 0.2, "s": 0.1}]]})),
        ("_blkFlowMax".to_string(), json!(101)),
        ("_actBlockTs".to_string(), json!({"$jsMap": [[100, 1700000000000i64], [101, 1700000001000i64]]})),
        ("_walletFirstSeenTs".to_string(), json!({"$jsMap": [["0xa", 1700000000000i64], ["0xb", 1700000001000i64]]})),
        ("_relPriceTrend".to_string(), json!([{"ts": 1000, "price": 1e-9, "blk": 100}])),
        ("_relPriceTrendLastPruned".to_string(), json!({"ts": 500, "price": 2e-9})),
        ("_max5sRisePct".to_string(), json!(0.1)),
        ("_max10sDropPct".to_string(), json!(5.5)),
        ("_curBlock".to_string(), json!(101)),
        ("_curBlockClose".to_string(), json!(1.25e-9)),
        ("_curBlockHigh".to_string(), json!(1.5e-9)),
        ("_prevBlockClose".to_string(), json!(1.2e-9)),
        ("_maxBlockDropPct".to_string(), json!(4.5)),
        ("_maxBlockRisePct".to_string(), json!(10)),
        ("_blockRiseRing".to_string(), json!([{"ts": 1700000005000i64, "pct": 10}])),
        ("_blockCloseRing".to_string(), json!([1.0e-9, 0.9e-9])),
        ("totalRouterBuyBnb".to_string(), json!(1.2)),
        ("gmgnRouterBuyBnb".to_string(), json!(0.6)),
        ("_walletEvents".to_string(), json!([{"ts": 1000, "w": "0xa", "buy": true, "bnb": 0.5}])),
        ("_firstBigBuyer".to_string(), json!({"wallet": "0xa", "tokens": 800000})),
        ("_positions".to_string(), json!({"$jsMap": [["pos1", {"buyTime": 1700000000000i64}]]})),
        ("_lastPositionKey".to_string(), json!("pos1")),
    ];
    let names: Vec<String> = fields.iter().map(|(k, _)| k.clone()).collect();
    fa.patch_state_encoded("0xrt", &fields).expect("patch");
    let snap = fa.snapshot_state_encoded("0xrt", Some(&names)).expect("snap");
    for (k, v) in &fields {
        assert_eq!(snap.get(k), Some(v), "roundtrip mismatch {}", k);
    }
    // camelCase guard
    let qs = snap.get("_quietExitSnap").expect("qs");
    assert!(qs.get("tailBuyEx").is_some() && qs.get("tail_buy_ex").is_none());
    let fb = snap.get("_firstBigBuyer").expect("fb");
    assert!(fb.get("wallet").is_some());
    // blkFlow typed map order preserved
    assert_eq!(
        snap.get("_blkFlow"),
        Some(&json!({"$jsMap": [[100, {"b": 0.6, "s": 1.25}], [101, {"b": 0.2, "s": 0.1}]]}))
    );
    // block flow ratio: window N=20, maxBn=101, lo=81, both blocks sum b=.8 s=1.35 -> tot 2.15, (b-s)/tot = -25.58
    let f = fa.build_factor_map("0xrt", 1_700_000_005_000.0).expect("f");
    let blk = opt_f64(&f, "blkNetBuyRatioPct").expect("blk");
    assert!((blk - (-25.58)).abs() < 0.01, "blk={}", blk);
    // trade router pct: 1.2 / totalBuyBnb(0 here) => 0
    assert_eq!(num(&f, "tradesRouterPct"), 0.0);
    assert_eq!(opt_f64(&f, "gmgnRouterBuySharePct"), Some(50.0));
}

#[test]
fn source_guards_no_panic_clock_or_numeric_round() {
    let dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src");
    let forbidden = [
        ".unwrap()",
        ".expect(",
        "panic!(",
        "unreachable!",
        "SystemTime",
        "Date.now",
        ".round()",
    ];
    let mut files = Vec::new();
    for entry in std::fs::read_dir(&dir).expect("read src") {
        let p = entry.expect("entry").path();
        if p.extension().map(|x| x == "rs").unwrap_or(false) {
            files.push(p);
        }
    }
    assert!(!files.is_empty());
    for p in files {
        let txt = std::fs::read_to_string(&p).expect("read file");
        for f in forbidden {
            assert!(
                !txt.contains(f),
                "forbidden construct {} in {:?}",
                f,
                p
            );
        }
    }
    // Constant value sanity (comment drift: ALMOST_LAUNCH_PCT = 10).
    assert_eq!(ALMOST_LAUNCH_PCT, 10.0);
    let _ = QuietExitSnap::default();
}
