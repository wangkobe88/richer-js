//! Focused M1-T4e unit tests: 81 keys / empty defaults / neededKeys & subset
//! projections / write-point quirks / cross-path semantics / error contracts.

use std::sync::{Arc, Mutex};

use indexmap::IndexSet;
use richer_core::jsnum::{self, JsValue};
use richer_fa::types::{
    BundleEvent, FactorValue, FaError, FaTick, LaunchFirstBuy, ProcessOptions, TokenInfo, T4E_KEYS,
};
use richer_fa::{
    FaConfig, FactorAggregator, FactorMap, SharedFaState,
};
use serde_json::{json, Value};

const T0: f64 = 1_700_000_000_000.0;

fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let ml = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&ml.to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let (mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh) =
            (h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]);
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


fn make_fa() -> FactorAggregator {
    FactorAggregator::new_simple(
        FaConfig::default(),
        Arc::new(Mutex::new(SharedFaState::default())),
    )
}

fn register(fa: &mut FactorAggregator, token: &str, supply: f64, platform: &str) {
    fa.register_token(
        token,
        &TokenInfo {
            created_at_ms: Some(T0),
            total_supply: Some(supply),
            platform: Some(platform.to_string()),
            ..Default::default()
        },
        T0,
    );
}

#[allow(clippy::too_many_arguments)]
fn tick(
    token: &str,
    trade: &str,
    wallet: Option<&str>,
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
        price_bnb: 1e-8,
        price_usd: Some(6e-6),
        bnb_amount: bnb,
        token_amount: tok,
        block_number: blk,
        timestamp: Some(ts),
        tx_hash: Some(format!("0x{}_{}", ts, li.unwrap_or(0))),
        log_index: li,
        ..Default::default()
    }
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

fn build(fa: &mut FactorAggregator, token: &str, now: f64) -> FactorMap {
    fa.build_factor_map(token, now).expect("factor map")
}

#[test]
fn t4e_keys_sha_and_empty_defaults() {
    assert_eq!(T4E_KEYS.len(), 81);
    let mut sorted = T4E_KEYS.to_vec();
    sorted.sort();
    assert_eq!(
        sha256_hex(sorted.join("\n").as_bytes()),
        "c70a58e144f003a044eb76be4a1358df3ef8e15a3bace6b33a02e00c996aed72"
    );

    let mut fa = make_fa();
    register(&mut fa, "0xt", 1e9, "fourmeme");
    let f = build(&mut fa, "0xt", T0 + 60000.0);
    let mut zero = 0;
    let mut null = 0;
    for k in T4E_KEYS.iter() {
        let v = f.get(k).unwrap_or_else(|| panic!("missing T4e key {}", k));
        if *k == "bundledEffBuyers300" {
            assert_eq!(v, &FactorValue::Number(1.0));
            continue;
        }
        match v {
            FactorValue::Number(x) if *x == 0.0 => zero += 1,
            FactorValue::Null => null += 1,
            other => panic!("unexpected default for {}: {:?}", k, other),
        }
    }
    assert_eq!(zero, 38);
    assert_eq!(null, 42);
    assert_eq!(num(&f, "bundledEffBuyers300"), 1.0);

    // getFactorKeys probe: T4a∪T4b∪T4c∪T4e = 281 keys (plus T4d 75 = 356 in current slice).
    let keys = fa.get_factor_keys(T0 + 60000.0);
    assert_eq!(keys.len(), 490);
    for k in T4E_KEYS.iter() {
        assert!(keys.contains(*k), "probe missing T4e key {}", k);
    }

    // Fractional now does not truncate.
    let ff = build(&mut fa, "0xt", T0 + 60000.5);
    for k in T4E_KEYS.iter() {
        assert_eq!(f.get(k).is_some(), ff.get(k).is_some(), "key {}", k);
    }
}

#[test]
fn t4e_needed_keys_and_subset_projection() {
    let mut fa = make_fa();
    register(&mut fa, "0xnk", 1e9, "fourmeme");
    for (i, (w, bnb, blk)) in [
        ("w1", 0.1, 100),
        ("w2", 0.2, 100),
        ("w3", 0.3, 101),
    ]
    .iter()
    .enumerate()
    {
        fa.process_tick(
            &tick("0xnk", "buy", Some(w), *bnb, 1e7, Some(*blk), T0 + 1000.0 * (i as f64), Some((i + 1) as i64)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let age: IndexSet<String> = ["age".to_string()].into_iter().collect();
    let only_age = fa
        .build_factor_map_with_needed("0xnk", T0 + 9000.0, Some(&age))
        .expect("needed age");
    let present: Vec<&str> = T4E_KEYS
        .iter()
        .copied()
        .filter(|k| only_age.get(k).is_some())
        .collect();
    let absent: Vec<&str> = T4E_KEYS
        .iter()
        .filter(|k| only_age.get(k).is_none())
        .map(|k| *k)
        .collect();
    assert_eq!(present.len(), 69);
    assert_eq!(absent.len(), 12);
    for k in &absent {
        assert!(k.ends_with("05") || k.ends_with("08") || k.ends_with("05Sec") || k.ends_with("08Sec"));
    }
    // Block liquidity shared gate: requesting one computes both.
    let med: IndexSet<String> = ["blockLiquidityMedBnb".to_string()].into_iter().collect();
    let m = fa
        .build_factor_map_with_needed("0xnk", T0 + 9000.0, Some(&med))
        .expect("med");
    assert!(m.get("blockLiquidityMedBnb").is_some());
    assert!(m.get("blockLiquidityCv").is_some());
    let none: IndexSet<String> = ["age".to_string()].into_iter().collect();
    let m2 = fa
        .build_factor_map_with_needed("0xnk", T0 + 9000.0, Some(&none))
        .expect("age");
    assert!(matches!(m2.get("blockLiquidityMedBnb"), Some(FactorValue::Null)));
    assert!(matches!(m2.get("blockLiquidityCv"), Some(FactorValue::Null)));

    // Fast subset returns only requested keys.
    let req = vec![
        "blockLiquidityMedBnb".to_string(),
        "blockGapLe1Pct16".to_string(),
        "curBlockTotalBnb".to_string(),
    ];
    let sub = fa
        .build_trigger_factor_map("0xnk", T0 + 9000.0, Some(&req))
        .expect("subset")
        .expect("some");
    let keys: Vec<String> = sub.keys().map(|k| k.as_ref().to_string()).collect();
    assert_eq!(keys, req);
    let full = build(&mut fa, "0xnk", T0 + 9000.0);
    for k in &req {
        assert_eq!(
            jsnum::number_to_string(sub.get(k).unwrap().as_f64().unwrap()),
            jsnum::number_to_string(full.get(k).unwrap().as_f64().unwrap())
        );
    }
    // Missing token subset/needed -> null.
    assert!(fa
        .build_trigger_factor_map("0xmissing", T0, Some(&req))
        .expect("no token")
        .is_none());
    assert!(fa
        .build_factor_map_with_needed("0xmissing", T0, Some(&age))
        .is_none());
}

#[test]
fn t4e_bundle_cluster_math_and_quirks() {
    let mut fa = make_fa();
    register(&mut fa, "0xb", 1e9, "fourmeme");
    // Three buys: block 100 w1 0.3 (li1), w2 0.2 (li2), block 101 w3 0.1 (li3).
    for (w, bnb, blk, ts, li) in [
        ("0xw1", 0.3, 100, T0 + 1000.0, 1),
        ("0xw2", 0.2, 100, T0 + 1500.0, 2),
        ("0xw3", 0.1, 101, T0 + 2000.0, 3),
    ] {
        fa.process_tick(
            &tick("0xb", "buy", Some(w), bnb, 1e7, Some(blk), ts, Some(li)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let f = build(&mut fa, "0xb", T0 + 2500.0);
    assert_eq!(num(&f, "bundleClusterSize"), 2.0);
    assert_eq!(num(&f, "bundleClusterSharePct"), 83.3);
    assert_eq!(num(&f, "bundleClusterAmountRatio"), 0.3 / 0.2);
    assert_eq!(num(&f, "bundleClusterEvenGap"), 1.0);
    assert_eq!(num(&f, "bundleClusterSameTrader"), 50.0);
    // hold: max block 100 buyers w1+w2 hold 2e7; circ tokens 3e7 -> 66.7
    assert_eq!(num(&f, "bundleClusterHoldCircPct"), 66.7);
    assert_eq!(num(&f, "top2BundleClusterHoldCircPct"), 100.0);
    assert_eq!(num(&f, "top3BundleClusterHoldCircPct"), 100.0);

    // Call helper out projection (11 factors / 10 out) and cutoff exactness.
    let state = fa.get_token_state("0xb").expect("state");
    let fp = fa.factor_params().clone();
    let circ = richer_fa::t4e_factors::compute_circ_den(state);
    let mut out = richer_fa::t4e_factors::BundleClusterOut::default();
    let vals = richer_fa::t4e_factors::bundle_cluster_factors(
        state,
        T0 + 2000.0, // cutoff = T0+2000-10000
        &fp,
        circ,
        Some(&mut out),
    );
    assert_eq!(vals.bundle_cluster_size, 2);
    assert_eq!(out.blk, Some(100));
    assert_eq!(out.wallets, vec!["0xw1".to_string(), "0xw2".to_string()]);
    // Window boundary: event at exactly cutoff is kept; one ms earlier excluded.
    let mut st2 = state.clone();
    st2._bundle_events = vec![BundleEvent {
        ts: T0 + 1000.0 - 1.0,
        blk: Some(100),
        li: Some(1),
        w: "0xedge".to_string(),
        bnb: 0.5,
        trader: None,
        raw: None,
    }];
    let v2 = richer_fa::t4e_factors::bundle_cluster_factors(&st2, T0 + 11000.0, &fp, circ, None);
    assert_eq!(v2.bundle_cluster_size, 0);
    st2._bundle_events[0].ts = T0 + 1000.0;
    let v3 = richer_fa::t4e_factors::bundle_cluster_factors(&st2, T0 + 11000.0, &fp, circ, None);
    assert_eq!(v3.bundle_cluster_size, 1);
    // sameTrader all null -> 100; size 2 evenGap -> 1.
    let mut st3 = state.clone();
    st3._bundle_events = vec![
        BundleEvent { ts: T0 + 1000.0, blk: Some(1), li: Some(5), w: "a".into(), bnb: 0.1, trader: None, raw: None },
        BundleEvent { ts: T0 + 1000.0, blk: Some(1), li: Some(9), w: "b".into(), bnb: 0.1, trader: None, raw: None },
    ];
    st3._activity_events = vec![json!({"ts": T0 + 1000.0, "buy": true, "bnb": 0.2})];
    let v4 = richer_fa::t4e_factors::bundle_cluster_factors(&st3, T0 + 2000.0, &fp, circ, None);
    assert_eq!(v4.bundle_cluster_even_gap, 1);
    assert_eq!(v4.bundle_cluster_same_trader, 100.0);
    assert_eq!(v4.bundle_cluster_amount_ratio, 1.0);
    // blk null rows do not cluster.
    st3._bundle_events[0].blk = None;
    let v5 = richer_fa::t4e_factors::bundle_cluster_factors(&st3, T0 + 2000.0, &fp, circ, None);
    assert_eq!(v5.bundle_cluster_size, 1);
}

#[test]
fn t4e_even_cluster_reads_t4d_bucket() {
    let mut fa = make_fa();
    register(&mut fa, "0xe", 1e9, "fourmeme");
    fa.patch_state_encoded(
        "0xe",
        &[
            (
                "_evenBuyBuckets".to_string(),
                json!({"$jsMap": [["0.0500", {"$jsSet": ["0xwa", "0xwb", "0xwc"]}], ["0.0200", {"$jsSet": ["0xa","0xb"]}]]}),
            ),
            (
                "_walletNetTokens".to_string(),
                json!({"$jsMap": [["0xwa", 1e7], ["0xwb", 1e7], ["0xwc", 1e7]]}),
            ),
            ("_circTokens".to_string(), json!(1e9)),
        ],
    )
    .expect("patch");
    let f = build(&mut fa, "0xe", T0 + 2000.0);
    assert_eq!(num(&f, "evenClusterGroups"), 1.0);
    assert_eq!(num(&f, "evenClusterWallets"), 3.0);
    // 3e7 / 1e9 * 100 = 3
    assert_eq!(num(&f, "evenClusterHoldCircPct"), 3.0);
}

#[test]
fn t4e_bundled_avg_merge_and_dust() {
    let mut fa = make_fa();
    register(&mut fa, "0xba", 1e9, "fourmeme");
    for (w, bnb, blk, ts) in [
        ("0xw1", 0.05, 800, T0 + 1000.0),
        ("0xw2", 0.05, 800, T0 + 1100.0),
        ("0xw3", 0.05, 801, T0 + 2000.0),
        ("0xw1", 0.05, 802, T0 + 3000.0),
        ("0xw4", 0.0005, 802, T0 + 3100.0),
    ] {
        fa.process_tick(
            &tick("0xba", "buy", Some(w), bnb, 1e7, Some(blk), ts, Some(1)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let f = build(&mut fa, "0xba", T0 + 5000.0);
    assert_eq!(num(&f, "bundledAvgTradeBnb300"), 0.0668);
    assert_eq!(num(&f, "bundledEffBuyers300"), 3.0);
    // 0.001 boundary: 0.001 groups, 0.000999 doesn't; 2% relative merge.
    let mut fa2 = make_fa();
    register(&mut fa2, "0xth", 1e9, "fourmeme");
    for (w, bnb, blk) in [
        ("0xa", 0.001, 100),
        ("0xb", 0.001, 100),
        ("0xc", 0.000999, 100),
        ("0xd", 0.002, 101),
    ] {
        fa2.process_tick(
            &tick("0xth", "buy", Some(w), bnb, 1e7, Some(blk), T0 + 1000.0, Some(1)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let state = fa2.get_token_state("0xth").expect("state");
    let fp = fa2.factor_params().clone();
    let v = richer_fa::t4e_factors::bundled_avg_trade_factors(state, T0 + 5000.0, &fp);
    assert_eq!(v.n_buyers, 4);
    assert_eq!(v.bundle_entities, 1);
    assert_eq!(v.eff_buyers, 3);
    assert!((v.win_buy_bnb - 0.004999).abs() < 1e-12);
}

#[test]
fn t4e_launch_freeze_boundaries_and_quirks() {
    // launchBundleWinMs = 5000. Exactly window stays open; +1 closes and trigger row excluded.
    let mut cfg = FaConfig::default();
    cfg.factor_params.launch_bundle_win_ms = 5000.0;
    let mut fa = FactorAggregator::new_simple(cfg, Arc::new(Mutex::new(SharedFaState::default())));
    register(&mut fa, "0xl", 1e9, "fourmeme");
    fa.process_tick(
        &tick("0xl", "buy", Some("w1"), 0.02, 1e7, Some(100), T0 + 500.0, Some(1)),
        ProcessOptions::js_default(),
    ).expect("tick");
    // At exactly firstTickAt + 5000: still open.
    fa.process_tick(
        &tick("0xl", "buy", Some("w2"), 0.02, 1e7, Some(101), T0 + 5500.0, Some(2)),
        ProcessOptions::js_default(),
    ).expect("tick");
    let st = fa.get_token_state("0xl").expect("state");
    assert!(!st._launch_window_closed);
    // +1ms triggers freeze and trigger row itself is not included.
    fa.process_tick(
        &tick("0xl", "buy", Some("w3"), 0.02, 1e7, Some(102), T0 + 5501.0, Some(3)),
        ProcessOptions::js_default(),
    ).expect("tick");
    let st = fa.get_token_state("0xl").expect("state");
    assert!(st._launch_window_closed);
    assert!(st._launch_frozen.is_some());
    assert!(!st._launch_first_buys.contains_key("w3"));
    // _walletFirstBuyTs / _bundleEvents still advance after close.
    assert!(st._wallet_first_buy_ts.contains_key("w3"));
    assert_eq!(st._bundle_events.len(), 3);
    let f = build(&mut fa, "0xl", T0 + 7000.0);
    assert_eq!(num(&f, "launchBundleClusterSize"), 1.0);
    assert_eq!(num(&f, "launchFirstBlockWallets"), 1.0);

    // firstTickAt null -> ts - 0 > winMs immediate freeze (all zero maps).
    let mut fa2 = make_fa();
    register(&mut fa2, "0xz", 1e9, "fourmeme");
    fa2.patch_state_encoded(
        "0xz",
        &[
            ("firstTickAt".to_string(), Value::Null),
            (
                "_bundleBlocks".to_string(),
                json!({"$jsMap": [[100, {"firstTs": T0 + 900.0, "wallets": {"$jsSet": []}, "total": 0, "counted": false}]]}),
            ),
        ],
    )
    .expect("patch");
    fa2.apply_wallet_tick(
        &tick("0xz", "buy", Some("w1"), 0.1, 1e7, Some(100), T0 + 1000.0, Some(1)),
        ProcessOptions::js_default(),
    )
    .expect("apply");
    let st2 = fa2.get_token_state("0xz").expect("state");
    assert!(st2._launch_window_closed);
    assert_eq!(st2._launch_first_buys.len(), 0);
    let f2 = build(&mut fa2, "0xz", T0 + 2000.0);
    assert_eq!(num(&f2, "launchBundleClusterSize"), 0.0);
}

#[test]
fn t4e_launch_bigbuy_eq_waves_and_firstsecond() {
    let mut cfg = FaConfig::default();
    cfg.factor_params.launch_bundle_win_ms = 100000.0;
    let mut fa = FactorAggregator::new_simple(cfg, Arc::new(Mutex::new(SharedFaState::default())));
    register(&mut fa, "0xt172", 1e9, "fourmeme");
    for (w, bnb) in [("0xbig", 0.846), ("0xa", 0.1358), ("0xb", 0.1358)] {
        fa.process_tick(
            &tick("0xt172", "buy", Some(w), bnb, 1e7, Some(300), T0 + 1000.0, Some(1)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let f = build(&mut fa, "0xt172", T0 + 5000.0);
    assert_eq!(num(&f, "launchBigBuyBnb"), 1.1176);
    assert_eq!(num(&f, "launchEqualClusterWallets"), 0.0);
    assert_eq!(num(&f, "launchEqualClusterBnb"), 0.0);

    // Equal chain <3 -> 0; 3 equal -> wallets 3 / bnb sum.
    let mut fa2 = make_fa();
    register(&mut fa2, "0xeq", 1e9, "fourmeme");
    for (i, w) in ["a", "b", "c"].iter().enumerate() {
        fa2.process_tick(
            &tick("0xeq", "buy", Some(w), 0.01, 1e7, Some(100 + i as i64), T0 + 1000.0 + i as f64, Some(1)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let f2 = build(&mut fa2, "0xeq", T0 + 5000.0);
    assert_eq!(num(&f2, "launchEqualClusterWallets"), 3.0);
    assert_eq!(num(&f2, "launchEqualClusterBnb"), 0.03);

    // Wave window 2000 inclusive / 2001 exclusive; pure sell block still counts as wave block.
    let mut fa3 = make_fa();
    register(&mut fa3, "0xwv", 1e9, "fourmeme");
    // first block 100 at ts 1000 (w1); block 101 at ts 3000 (<=2000, w2); block 102 sell at ts 3001.
    fa3.process_tick(
        &tick("0xwv", "buy", Some("w1"), 0.02, 1e7, Some(100), T0 + 1000.0, Some(1)),
        ProcessOptions::js_default(),
    ).expect("tick");
    fa3.process_tick(
        &tick("0xwv", "buy", Some("w2"), 0.02, 1e7, Some(101), T0 + 3000.0, Some(2)),
        ProcessOptions::js_default(),
    ).expect("tick");
    fa3.process_tick(
        &tick("0xwv", "sell", Some("w9"), 0.02, 1e7, Some(102), T0 + 3001.0, Some(3)),
        ProcessOptions::js_default(),
    ).expect("tick");
    let f3 = build(&mut fa3, "0xwv", T0 + 4000.0);
    assert_eq!(num(&f3, "launchFirstBlockWallets"), 1.0);
    assert_eq!(num(&f3, "launchFirstWaveWallets"), 2.0);
    // first_second < 1000: block 100 (ts 1000) only; wallet w2 excluded from post max
    assert_eq!(num(&f3, "launchFirstSecondBuyBnb"), 0.02);
    assert_eq!(num(&f3, "launchPostFirstSecondMaxWalletBuyBnb"), 0.02);
}

#[test]
fn t4e_first_big_buy_since_values() {
    let mut fa = make_fa();
    register(&mut fa, "0xfbb", 1e9, "fourmeme");
    let seq = [
        (700, T0 + 1000.0, "w1", "buy", 0.2, 1e-8),
        (701, T0 + 4000.0, "w2", "buy", 0.6, 1e-8),
        (701, T0 + 4200.0, "w3", "buy", 0.1, 1e-8),
        (702, T0 + 5000.0, "w1", "buy", 0.9, 1.5e-8),
        (703, T0 + 6000.0, "w2", "sell", 0.1, 1.2e-8),
        (704, T0 + 7000.0, "w4", "buy", 0.15, 1.8e-8),
    ];
    for (blk, ts, w, trade, bnb, price) in seq {
        let mut t = tick("0xfbb", trade, Some(w), bnb, 1e7, Some(blk), ts, Some(1));
        t.price_bnb = price;
        fa.process_tick(&t, ProcessOptions::js_default()).expect("tick");
    }
    let f = build(&mut fa, "0xfbb", T0 + 11000.0);
    assert_eq!(num(&f, "tokenAgeSecSinceFirstBigBuy05"), 7.0);
    assert_eq!(num(&f, "tradedBlkCountSinceFirstBigBuy05"), 4.0);
    assert_eq!(num(&f, "tradesPerSecSinceFirstBigBuy05"), 0.714);
    assert_eq!(num(&f, "minMaxBlockSpanSinceFirstBigBuy05"), 4.0);
    assert_eq!(num(&f, "launchToFirstBigBuy05Sec"), 3.0);
    assert_eq!(num(&f, "buyVolumeBnbSinceFirstBigBuy05"), 1.75);
    assert_eq!(num(&f, "tokenAgeSecSinceFirstBigBuy08"), 6.0);
    assert_eq!(num(&f, "tradedBlkCountSinceFirstBigBuy08"), 3.0);
    assert_eq!(num(&f, "tradesPerSecSinceFirstBigBuy08"), 0.5);
    assert_eq!(num(&f, "minMaxBlockSpanSinceFirstBigBuy08"), 2.0);
    assert_eq!(num(&f, "launchToFirstBigBuy08Sec"), 4.0);
    assert_eq!(num(&f, "buyVolumeBnbSinceFirstBigBuy08"), 1.05);

    // No anchor -> all 12 null.
    let mut fa2 = make_fa();
    register(&mut fa2, "0xno", 1e9, "fourmeme");
    let f2 = build(&mut fa2, "0xno", T0 + 1000.0);
    for k in T4E_KEYS.iter().filter(|k| k.contains("SinceFirstBigBuy")) {
        assert!(matches!(f2.get(k), Some(FactorValue::Null)), "{}", k);
    }
}

#[test]
fn t4e_cur_block_rollover_streak_and_dump() {
    let mut fa = make_fa();
    register(&mut fa, "0xcb", 1e9, "fourmeme");
    // Block 100: buy 0.50004 + sell 0.49996 (sell share 49.996 -> rounds 50.00 => streak 1).
    // Block 101: buy 0.1 @2e-8.
    for (trade, w, bnb, blk, ts, li, price) in [
        ("buy", "w1", 0.50004, 100, T0 + 1000.0, 1, 1e-8),
        ("sell", "w2", 0.49996, 100, T0 + 1100.0, 2, 1e-8),
        ("buy", "w1", 0.1, 101, T0 + 2000.0, 3, 2e-8),
    ] {
        let mut t = tick("0xcb", trade, Some(w), bnb, 1e7, Some(blk), ts, Some(li));
        t.price_bnb = price;
        let _ = t;
        fa.process_tick(&t, ProcessOptions::js_default()).expect("tick");
    }
    let f = build(&mut fa, "0xcb", T0 + 2500.0);
    assert_eq!(num(&f, "prevBlockSellSharePct"), 50.0);
    assert_eq!(num(&f, "sellStreakBlocks"), 1.0);
    assert!(opt_num(&f, "prevBlockChgPct").is_none());
    assert_eq!(num(&f, "curBlockChgPct"), 100.0);
    // Late old block 99 ignored entirely.
    let mut old = tick("0xcb", "buy", Some("w1"), 5.0, 1e7, Some(99), T0 + 3000.0, Some(4));
    old.price_bnb = 5e-9;
    fa.process_tick(&old, ProcessOptions::js_default()).expect("tick");
    let f_after = build(&mut fa, "0xcb", T0 + 3500.0);
    assert_eq!(num(&f_after, "curBlockTotalBnb"), 0.1);
    assert_eq!(num(&f_after, "curBlockBuyBnb"), 0.1);
    assert_eq!(num(&f_after, "curBlockSellSharePct"), 0.0);
    assert!(opt_num(&f_after, "curBlockChgPct").is_some());
}

#[test]
fn t4e_entry_small_sell_write_state_and_dump() {
    // 10 fresh wallets sell 0.02 in block 400 -> exact dump=1, candidate; prior buys -> 0.
    let mut fa = make_fa();
    register(&mut fa, "0xes", 1e9, "fourmeme");
    fa.process_tick(
        &tick("0xes", "buy", Some("0xzbuy"), 0.05, 1e7, Some(399), T0 + 1000.0, Some(1)),
        ProcessOptions::js_default(),
    ).expect("tick");
    for i in 1..=10 {
        fa.process_tick(
            &tick("0xes", "sell", Some(&format!("0xs{}", i)), 0.02, 1e7, Some(400), T0 + 2000.0 + i as f64, Some(i + 1)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let f = build(&mut fa, "0xes", T0 + 3000.0);
    assert_eq!(num(&f, "curBlockSellBundleDump"), 1.0);
    let st = fa.get_token_state("0xes").expect("state");
    assert!(st._entry_small_sell_bundle_candidate_blocks.as_ref().unwrap().contains(&400));
    let e = st._entry_small_sell_blocks.as_ref().unwrap().get(&400).unwrap();
    assert_eq!(e.qual_count, 10);
    assert_eq!(e.ts, T0 + 2000.0 + 1.0);

    // loose05: 5 fresh wallets 0.02, no candidate needed -> dump=1.
    let mut fa2 = make_fa();
    register(&mut fa2, "0xlo", 1e9, "fourmeme");
    for i in 1..=5 {
        fa2.process_tick(
            &tick("0xlo", "sell", Some(&format!("ws{}", i)), 0.02, 1e7, Some(400), T0 + 2000.0 + i as f64, Some(i)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let state = fa2.get_token_state("0xlo").expect("state");
    assert_eq!(
        richer_fa::cur_block::cur_block_sell_bundle_dump(state),
        Some(1.0)
    );
    // med 0.06 > 0.055 -> 0.
    let mut fa3 = make_fa();
    register(&mut fa3, "0xhi", 1e9, "fourmeme");
    for i in 1..=5 {
        fa3.process_tick(
            &tick("0xhi", "sell", Some(&format!("ws{}", i)), 0.06, 1e7, Some(400), T0 + 2000.0 + i as f64, Some(i)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let state3 = fa3.get_token_state("0xhi").expect("state");
    assert_eq!(
        richer_fa::cur_block::cur_block_sell_bundle_dump(state3),
        Some(0.0)
    );
    // No cur block -> null.
    let mut fa4 = make_fa();
    register(&mut fa4, "0xemp", 1e9, "fourmeme");
    let state4 = fa4.get_token_state("0xemp").expect("state");
    assert_eq!(
        richer_fa::cur_block::cur_block_sell_bundle_dump(state4),
        None
    );
}

#[test]
fn t4e_sb_eq_bnb_pair_and_roundtrip_quirks() {
    // Block 200: sell 0.1 li1, buy 0.10000005 li2, buy 0.1 li3
    // Block 201: sell 0.2 li4, sell 0.2 li5, buy 0.2 li6
    // Block 202: buy 0.3 li7, sell 0.3 li8
    let mut fa = make_fa();
    register(&mut fa, "0xeq2", 1e9, "fourmeme");
    for (trade, w, bnb, blk, li) in [
        ("sell", "0xs1", 0.1, 200, 1),
        ("buy", "0xb1", 0.10000005, 200, 2),
        ("buy", "0xb2", 0.1, 200, 3),
        ("sell", "0xs2", 0.2, 201, 4),
        ("sell", "0xs3", 0.2, 201, 5),
        ("buy", "0xb3", 0.2, 201, 6),
        ("buy", "0xb4", 0.3, 202, 7),
        ("sell", "0xs4", 0.3, 202, 8),
    ] {
        fa.process_tick(
            &tick("0xeq2", trade, Some(w), bnb, 1e7, Some(blk), T0 + 1000.0 + li as f64 * 100.0, Some(li)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let f = build(&mut fa, "0xeq2", T0 + 4000.0);
    assert_eq!(num(&f, "sbEqBnbPairCount"), 2.0);
    assert_eq!(num(&f, "sbEqBnbPairSellSharePct"), 50.0);
    // Reverse arrival: buy li2 before sell li1 -> no pair (no backfill).
    let mut fa2 = make_fa();
    register(&mut fa2, "0xrev", 1e9, "fourmeme");
    for (trade, bnb, li) in [("buy", 0.2, 2), ("sell", 0.2, 1)] {
        fa2.process_tick(
            &tick("0xrev", trade, Some("0xw"), bnb, 1e7, Some(300), T0 + 1000.0, Some(li)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let f2 = build(&mut fa2, "0xrev", T0 + 2000.0);
    assert_eq!(num(&f2, "sbEqBnbPairCount"), 0.0);
    // KEEP 16 dense blocks -> retains 17 blocks (4..20).
    let mut fa3 = make_fa();
    register(&mut fa3, "0xkeep", 1e9, "fourmeme");
    for blk in 0..=20 {
        fa3.process_tick(
            &tick("0xkeep", "sell", Some("0xw"), 0.1, 1e7, Some(blk), T0 + 1000.0 + blk as f64, Some(1)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let st3 = fa3.get_token_state("0xkeep").expect("state");
    let keys: Vec<i64> = st3._sb_eq_bnb_block_sells.keys().copied().collect();
    assert_eq!(keys, (4..=20).collect::<Vec<i64>>());

    // Round-trip buckets / own & cross / block 0 / arrival ord / defer convergence.
    let mut fa4 = make_fa();
    register(&mut fa4, "0xrt", 1e9, "fourmeme");
    for (trade, w, tok, blk, ts, li) in [
        ("buy", "0xw1", 1000.0, Some(300), T0 + 1000.0, Some(1)),
        ("buy", "0xw2", 500.0, Some(300), T0 + 1000.0, Some(2)),
        ("sell", "0xw3", 1000.0, Some(300), T0 + 1100.0, Some(3)),
        ("sell", "0xw4", 500.0, Some(301), T0 + 1200.0, Some(4)),
        ("sell", "0xw1", 1000.0, Some(301), T0 + 1300.0, Some(5)),
        ("sell", "0xw2", 500.0, Some(302), T0 + 1400.0, Some(6)),
    ] {
        fa4.process_tick(
            &tick("0xrt", trade, Some(w), 0.1, tok, blk, ts, li),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let f4 = build(&mut fa4, "0xrt", T0 + 2000.0);
    assert_eq!(num(&f4, "exactRoundTripWalletSharePct"), 100.0);
    assert_eq!(num(&f4, "exactRoundTripSellSharePct"), 100.0);
    assert_eq!(num(&f4, "crossWalletExactSellCount"), 2.0);
    let st4 = fa4.get_token_state("0xrt").expect("state");
    assert!(st4._rt_amt_book.contains_key("1000.000000"));
    assert!(st4._rt_amt_book.contains_key("500.0000000"));
    // block 0 is a valid ord base (0*1e7+li).
    let mut fa5 = make_fa();
    register(&mut fa5, "0xrtb0", 1e9, "fourmeme");
    fa5.process_tick(
        &tick("0xrtb0", "buy", Some("w"), 0.1, 1000.0, Some(0), T0 + 1000.0, Some(2)),
        ProcessOptions::js_default(),
    ).expect("tick");
    fa5.process_tick(
        &tick("0xrtb0", "sell", Some("w"), 0.1, 1000.0, Some(0), T0 + 1100.0, Some(3)),
        ProcessOptions::js_default(),
    ).expect("tick");
    let f5 = build(&mut fa5, "0xrtb0", T0 + 2000.0);
    assert_eq!(num(&f5, "exactRoundTripSellSharePct"), 100.0);
    // no block -> arrival seq starts at 1.
    let mut fa6 = make_fa();
    register(&mut fa6, "0xrtnb", 1e9, "fourmeme");
    fa6.process_tick(
        &tick("0xrtnb", "buy", Some("w"), 0.1, 1000.0, None, T0 + 1000.0, Some(1)),
        ProcessOptions::js_default(),
    ).expect("tick");
    let st6 = fa6.get_token_state("0xrtnb").expect("state");
    assert_eq!(st6._rt_arrival_seq, Some(Some(1)));
    // tokenAmount 0 skipped (wallet still added as buyer, but no rt book entry).
    let mut fa7 = make_fa();
    register(&mut fa7, "0xskip", 1e9, "fourmeme");
    fa7.process_tick(
        &tick("0xskip", "buy", Some("w"), 0.1, 0.0, Some(100), T0 + 1000.0, Some(1)),
        ProcessOptions::js_default(),
    ).expect("tick");
    let st7 = fa7.get_token_state("0xskip").expect("state");
    assert!(st7._rt_amt_book.is_empty());
    assert!(st7._buyer_addresses.contains("w"));
}

#[test]
fn t4e_equal_bundle_block0_last_block_and_shuffle() {
    // 8 wallets same block 500 at 0.02; no settle until block changes; block 0 falsy skipped.
    let mut fa = make_fa();
    register(&mut fa, "0xeb", 1e9, "fourmeme");
    for i in 1..=8 {
        fa.process_tick(
            &tick("0xeb", "buy", Some(&format!("0xw{}", i)), 0.02, 1e7, Some(500), T0 + 1000.0 + i as f64, Some(i)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let st = fa.get_token_state("0xeb").expect("state");
    assert_eq!(st._max_equal_bundle_wallets, 0);
    assert_eq!(st._pending_bundle_block.as_ref().unwrap().block, 500);
    fa.process_tick(
        &tick("0xeb", "buy", Some("0xw9"), 0.05, 1e7, Some(501), T0 + 2000.0, Some(9)),
        ProcessOptions::js_default(),
    ).expect("tick");
    let st = fa.get_token_state("0xeb").expect("state");
    assert_eq!(st._max_equal_bundle_wallets, 8);
    // Block 0 falsy: skip entirely.
    let mut fa0 = make_fa();
    register(&mut fa0, "0xeb0", 1e9, "fourmeme");
    for i in 1..=8 {
        fa0.process_tick(
            &tick("0xeb0", "buy", Some(&format!("0xw{}", i)), 0.02, 1e7, Some(0), T0 + 1000.0, Some(i)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let st0 = fa0.get_token_state("0xeb0").expect("state");
    assert_eq!(st0._max_equal_bundle_wallets, 0);
    assert!(st0._pending_bundle_block.is_none());
    // Router address excluded (lowercase set check).
    let mut fa_r = make_fa();
    register(&mut fa_r, "0xebr", 1e9, "fourmeme");
    fa_r.process_tick(
        &tick(
            "0xebr",
            "buy",
            Some("0x1de460f363af910f51726def188f9004276bf4bc"),
            0.02,
            1e7,
            Some(500),
            T0 + 1000.0,
            Some(1),
        ),
        ProcessOptions::js_default(),
    ).expect("tick");
    let st_r = fa_r.get_token_state("0xebr").expect("state");
    assert!(st_r._pending_bundle_block.is_none());

    // Shuffled defer: apply block 501 first, then 500 -> split 500 into two halves? Reverse -> max 1.
    let mut fa_s = make_fa();
    register(&mut fa_s, "0xebs", 1e9, "fourmeme");
    let mut ticks = Vec::new();
    for i in 1..=8 {
        ticks.push(tick("0xebs", "buy", Some(&format!("0xw{}", i)), 0.02, 1e7, Some(500), T0 + 1000.0 + i as f64, Some(i)));
    }
    ticks.push(tick("0xebs", "buy", Some("0xw9"), 0.05, 1e7, Some(501), T0 + 2000.0, Some(9)));
    for t in &ticks {
        let mut d = t.clone();
        d.sender_address = None;
        d.trader_address = None;
        fa_s.process_tick(&d, ProcessOptions { emit_factors: false, defer_wallet: true }).expect("tick");
    }
    for t in ticks.iter().rev() {
        fa_s.apply_wallet_tick(t, ProcessOptions::js_default()).expect("apply");
    }
    let st_s = fa_s.get_token_state("0xebs").expect("state");
    assert_eq!(st_s._max_equal_bundle_wallets, 1);
}

#[test]
fn t4e_small_bundle_micro_and_core() {
    // avg exactly 0.2 is NOT qualified (< strict); 0.199 qualifies.
    let mut fa = make_fa();
    register(&mut fa, "0xsb", 1e9, "fourmeme");
    for i in 0..5 {
        fa.process_tick(
            &tick("0xsb", "buy", Some(&format!("w{}", i)), 0.2, 1e7, Some(10), T0 + 1000.0 + i as f64, Some(i + 1)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let st = fa.get_token_state("0xsb").expect("state");
    assert!(st._small_bundle5_block_qualified.as_ref().unwrap().is_empty());
    let mut fa2 = make_fa();
    register(&mut fa2, "0xsb2", 1e9, "fourmeme");
    for i in 0..5 {
        fa2.process_tick(
            &tick("0xsb2", "buy", Some(&format!("w{}", i)), 0.19, 1e7, Some(10), T0 + 1000.0 + i as f64, Some(i + 1)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let f2 = build(&mut fa2, "0xsb2", T0 + 2000.0);
    assert_eq!(num(&f2, "smallBundle5WalletBuyerSharePct"), 100.0);

    // micro blocks: 600/601/603/604 (6x0.05), 602 3 wallets -> count 4, streak 2.
    let mut fa3 = make_fa();
    register(&mut fa3, "0xmi", 1e9, "fourmeme");
    for (blk, n) in [(600, 6), (601, 6), (602, 3), (603, 6), (604, 6)] {
        for i in 0..n {
            fa3.process_tick(
                &tick("0xmi", "buy", Some(&format!("w{}_{}", blk, i)), 0.05, 1e7, Some(blk), T0 + 1000.0 + blk as f64 * 10.0 + i as f64, Some(1)),
                ProcessOptions::js_default(),
            ).expect("tick");
        }
    }
    let f3 = build(&mut fa3, "0xmi", T0 + 10000.0);
    assert_eq!(num(&f3, "microBundleBlockCount"), 4.0);
    assert_eq!(num(&f3, "microBundleBlockStreak"), 2.0);
    assert_eq!(num(&f3, "bundleBlockDensityPct"), 100.0);
    assert_eq!(num(&f3, "bundle2WalletBnbSharePct"), 100.0);

    // buyAmountCore: 10 buys (0.05..0.5) -> median 0.275 coreLo 0.1375 -> values >=0.1375: .15..0.5 => 8? verify.
    let mut fa4 = make_fa();
    register(&mut fa4, "0xco", 1e9, "fourmeme");
    for i in 1..=10 {
        let bnb = i as f64 * 0.05;
        fa4.process_tick(
            &tick("0xco", "buy", Some(&format!("w{}", i)), bnb, 1e7, Some(100 + i as i64), T0 + 1000.0 + i as f64, Some(1)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let f4 = build(&mut fa4, "0xco", T0 + 2000.0);
    // vals sorted 0.05..0.5, median = (0.25+0.30)/2 = 0.275, coreLo=0.1375, >=: 0.15..0.5 = 8
    assert_eq!(num(&f4, "buyAmountCoreCount"), 8.0);
    assert_eq!(num(&f4, "buyAmountCoreRatio"), 3.33);
}

#[test]
fn t4e_block_liq_single_seller_and_gap() {
    // P7-like: liquidity median/CV, singleSeller includes null-wallet sells, block density threshold 4.
    let mut fa = make_fa();
    register(&mut fa, "0xliq", 1e9, "fourmeme");
    let seq: Vec<(&str, Option<&str>, f64, i64, f64)> = vec![
        ("buy", Some("0xw1"), 0.2, 100, 1000.0),
        ("sell", Some("0xw2"), 0.2, 100, 1100.0),
        ("buy", Some("0xw1"), 0.50004, 101, 2000.0),
        ("sell", Some("0xw3"), 0.49996, 101, 2100.0),
        ("buy", Some("0xw1"), 0.8, 102, 3000.0),
        ("sell", Some("0xw4"), 0.3, 102, 3100.0),
        ("sell", Some("0xw5"), 0.1, 102, 3200.0),
        ("sell", None, 0.5, 103, 4000.0),
        ("sell", Some("0xw6"), 0.25, 103, 4100.0),
        ("buy", Some("0xw1"), 0.1, 104, 5000.0),
    ];
    for (i, (trade, w, bnb, blk, ts)) in seq.into_iter().enumerate() {
        fa.process_tick(
            &tick("0xliq", trade, w, bnb, 1e7, Some(blk), T0 + ts, Some(i as i64 + 1)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let f = build(&mut fa, "0xliq", T0 + 5500.0);
    assert_eq!(num(&f, "blockLiquidityMedBnb"), 0.75);
    assert_eq!(num(&f, "blockLiquidityCv"), 0.577);
    assert_eq!(num(&f, "singleSellerBlockSellBnb"), 1.45);
    assert!(opt_num(&f, "bundleBlockDensityPct").is_none());
    assert_eq!(num(&f, "bundle2WalletBnbSharePct"), 0.0);
    assert_eq!(num(&f, "maxBlockBuyBnb"), 0.8);
    assert_eq!(num(&f, "top2BlockBuyBnb"), 1.3);
    assert_eq!(num(&f, "prevBlockSellSharePct"), 100.0);
    assert_eq!(num(&f, "prevBlockChgPct"), 0.0);
    assert_eq!(num(&f, "sellStreakBlocks"), 1.0);
    assert_eq!(num(&f, "curBlockTotalBnb"), 0.1);

    // blockGapLe1 16/64 from T4b ring written by ticks.
    let mut fa2 = make_fa();
    register(&mut fa2, "0xgap", 1e9, "fourmeme");
    let mut blk = 100i64;
    let mut blocks = vec![blk];
    for _ in 0..11 {
        blk += 5;
        blocks.push(blk);
    }
    for _ in 0..6 {
        blk += 1;
        blocks.push(blk);
    }
    for (i, b) in blocks.iter().enumerate() {
        fa2.process_tick(
            &tick("0xgap", "buy", Some("0xw"), 0.05, 1e7, Some(*b), T0 + 1000.0 * i as f64 + 1000.0, Some(1)),
            ProcessOptions::js_default(),
        ).expect("tick");
    }
    let f2 = build(&mut fa2, "0xgap", T0 + 20000.0);
    assert_eq!(num(&f2, "blockGapLe1Pct16"), 37.5);
    assert_eq!(num(&f2, "blockGapLe1Pct64"), 35.29);
}

#[test]
fn t4e_entry_bundle_clusters_throw_and_prune() {
    let mut fa = make_fa();
    register(&mut fa, "0xebun", 1e9, "fourmeme");
    fa.patch_state_encoded(
        "0xebun",
        &[("_bundleCountingSince".to_string(), json!(T0 + 500.0))],
    )
    .expect("patch");
    // Block 100: 5 wallets 0.05 -> cluster when block 101 arrives; block 101 closes when 102 arrives.
    for (blk, wallets) in [(100, 5), (101, 5), (102, 1)] {
        for i in 0..wallets {
            fa.process_tick(
                &tick("0xebun", "buy", Some(&format!("w{}_{}", blk, i)), 0.05, 1e7, Some(blk), T0 + 1000.0 + blk as f64 * 100.0 + i as f64, Some(i + 1)),
                ProcessOptions::js_default(),
            ).expect("tick");
        }
    }
    let f = build(&mut fa, "0xebun", T0 + 2000.0);
    assert_eq!(num(&f, "entryBundleBuyClusters"), 2.0);
    assert_eq!(num(&f, "entryBundlePairGapSec"), 0.1);

    // Missing block table in wallet segment throws exact message.
    let mut fa2 = make_fa();
    register(&mut fa2, "0xerr", 1e9, "fourmeme");
    fa2.patch_state_encoded("0xerr", &[("_bundleBlocks".to_string(), json!({"$jsMap": []}))])
        .expect("patch");
    let err = fa2
        .apply_wallet_tick(
            &tick("0xerr", "buy", Some("w1"), 0.1, 1e7, Some(999), T0 + 1000.0, Some(1)),
            ProcessOptions { emit_factors: false, defer_wallet: true },
        )
        .expect_err("must throw");
    assert_eq!(
        err.message(),
        "[FA] 捆绑拉盘簇：钱包段先于价格段登记（token 0xerr 块 999 不在块表）——两阶段喂食契约被破坏"
    );
    // applyWalletTick without state.
    let err2 = fa2
        .apply_wallet_tick(
            &tick("0xmissing", "buy", Some("w1"), 0.1, 1e7, Some(100), T0 + 1000.0, Some(1)),
            ProcessOptions { emit_factors: false, defer_wallet: true },
        )
        .expect_err("must throw");
    assert_eq!(err2.name(), "Error");
    assert!(err2.message().starts_with("[FA] applyWalletTick: token 0xmissing 无 state"));

    // _pruneBundleEvents: blockBuyAgg prunes t < cutoff when size > 64.
    let mut fa3 = make_fa();
    register(&mut fa3, "0xpr", 1e9, "fourmeme");
    let mut entries = Vec::new();
    for i in 0..70i64 {
        let t = if i < 10 { T0 + 100.0 } else { T0 + 6000.0 };
        entries.push(json!([i, {"t": t, "b": 1, "bnbB": 0.01, "wallets": {"$jsSet": []}}]));
    }
    fa3.patch_state_encoded(
        "0xpr",
        &[("_blockBuyAgg".to_string(), json!({"$jsMap": entries}))],
    )
    .expect("patch agg");
    fa3.prune_bundle_events("0xpr", T0 + 25000.0);
    let st = fa3.get_token_state("0xpr").expect("state");
    assert_eq!(st._block_buy_agg.len(), 60);
    assert_eq!(st._block_buy_agg.keys().next().copied(), Some(10));
}

#[test]
fn t4e_cross_path_direct_ordered_and_unordered_quirks() {
    // Direct vs ordered defer equality for convergent keys.
    let make_ticks = || {
        vec![
            tick("0xcp", "buy", Some("0xw1"), 0.02, 1e7, Some(100), T0 + 1000.0, Some(1)),
            tick("0xcp", "buy", Some("0xw2"), 0.03, 1e7, Some(101), T0 + 1500.0, Some(2)),
            tick("0xcp", "sell", Some("0xw1"), 0.05, 1e7, Some(102), T0 + 2000.0, Some(3)),
            tick("0xcp", "buy", Some("0xw3"), 0.05, 1e7, Some(103), T0 + 6100.0, Some(4)),
        ]
    };
    let mut fa_direct = make_fa();
    register(&mut fa_direct, "0xcp", 1e9, "fourmeme");
    fa_direct.patch_state_encoded("0xcp", &[("_bundleCountingSince".to_string(), json!(T0 + 500.0))]).unwrap();
    for t in make_ticks() {
        fa_direct.process_tick(&t, ProcessOptions::js_default()).expect("tick");
    }
    let fd = build(&mut fa_direct, "0xcp", T0 + 7000.0);

    let mut fa_ordered = make_fa();
    register(&mut fa_ordered, "0xcp", 1e9, "fourmeme");
    fa_ordered.patch_state_encoded("0xcp", &[("_bundleCountingSince".to_string(), json!(T0 + 500.0))]).unwrap();
    let ts = make_ticks();
    for t in &ts {
        let mut d = t.clone();
        d.sender_address = None;
        d.trader_address = None;
        fa_ordered.process_tick(&d, ProcessOptions { emit_factors: false, defer_wallet: true }).expect("tick");
    }
    for t in &ts {
        fa_ordered.apply_wallet_tick(t, ProcessOptions { emit_factors: false, defer_wallet: true }).unwrap();
    }
    let fo = build(&mut fa_ordered, "0xcp", T0 + 7000.0);
    for k in [
        "curBlockTotalBnb",
        "prevBlockSellSharePct",
        "blockLiquidityMedBnb",
        "singleSellerBlockSellBnb",
        "maxBlockBuyBnb",
        "top2BlockBuyBnb",
        "entryBundleBuyClusters",
        "entryBundlePairGapSec",
        "bundleClusterHoldCircPct",
        "evenClusterGroups",
        "firstBlockBuyShare",
    ] {
        assert_eq!(
            jsnum::number_to_string(fd.get(k).unwrap().as_f64().unwrap_or(0.0)),
            jsnum::number_to_string(fo.get(k).unwrap().as_f64().unwrap_or(0.0)),
            "cross-path key {}",
            k
        );
    }

    // P24 bundleCluster unordered minimum counterexample: 4 ticks < 64 events.
    let mk = |w: &str, bnb: f64, blk: i64, ts: f64, li: i64| {
        tick("0xbg", "buy", Some(w), bnb, 1e7, Some(blk), ts, Some(li))
    };
    let ticks = vec![
        mk("w1", 0.1, 100, T0 + 1000.0, 1),
        mk("w1", 0.2, 110, T0 + 9000.0, 2),
        mk("w2", 0.1, 100, T0 + 1000.0, 3),
        mk("w2", 0.2, 110, T0 + 9000.0, 4),
    ];
    let mut direct = make_fa();
    register(&mut direct, "0xbg", 1e9, "fourmeme");
    for t in &ticks {
        direct.process_tick(t, ProcessOptions::js_default()).expect("tick");
    }
    let fdir = build(&mut direct, "0xbg", T0 + 12000.0);
    assert_eq!(num(&fdir, "bundleClusterSize"), 0.0);
    let mut rev = make_fa();
    register(&mut rev, "0xbg", 1e9, "fourmeme");
    for t in &ticks {
        let mut d = t.clone();
        d.sender_address = None;
        d.trader_address = None;
        rev.process_tick(&d, ProcessOptions { emit_factors: false, defer_wallet: true }).expect("tick");
    }
    for t in ticks.iter().rev() {
        rev.apply_wallet_tick(t, ProcessOptions { emit_factors: false, defer_wallet: true }).unwrap();
    }
    let frev = build(&mut rev, "0xbg", T0 + 12000.0);
    assert_eq!(num(&frev, "bundleClusterSize"), 2.0);
    assert_eq!(num(&frev, "bundleClusterSharePct"), 100.0);
    assert_eq!(num(&frev, "bundleClusterAmountRatio"), 1.0);
    assert_eq!(num(&frev, "bundleClusterEvenGap"), 1.0);
    assert_eq!(num(&frev, "bundleClusterSameTrader"), 50.0);
}

#[test]
fn t4e_pos_rt_wave_order_and_sentinel_preservation() {
    let pos_json = json!({
        "$jsMap": [["p1", {
            "buyTime": T0 + 1200.25,
            "buySignalAt": T0 + 1200.75,
            "buyPriceBnb": 1e-8,
            "highestPriceSinceBuyBnb": 1000000000,
            "highestPriceSinceBuyAt": 0,
            "mcap40TokenAgeSec": 0,
            "highestHoldersSinceBuy": 1000000000,
            "highestHoldersSinceBuyAt": 0,
            "peakProfitPct": 1000000000,
            "_pwRtWaveGroups": {"$jsMap": []},
            "_pwRtWaveMax": 0
        }]]
    });
    let mut fa = make_fa();
    register(&mut fa, "0xrtw", 1e9, "fourmeme");
    fa.patch_state_encoded(
        "0xrtw",
        &[
            ("_positions".to_string(), pos_json.clone()),
            ("_lastPositionKey".to_string(), json!("p1")),
        ],
    )
    .expect("patch");
    let mut buy = tick("0xrtw", "buy", Some("0xw1"), 0.1, 1000.0, Some(300), T0 + 1500.0, Some(1));
    buy.vt = None;
    fa.process_tick(&buy, ProcessOptions::js_default()).expect("tick");
    let mut sell = tick("0xrtw", "sell", Some("0xw1"), 0.1, 1000.0, Some(300), T0 + 2000.0, Some(2));
    sell.vt = Some(T0 + 2000.0);
    fa.process_tick(&sell, ProcessOptions::js_default()).expect("tick");
    let st = fa.get_token_state("0xrtw").expect("state");
    let p1 = st._positions.get("p1").expect("pos");
    let snap = p1.to_encoded();
    assert_eq!(snap.get("_pwRtWaveMax").and_then(|v| v.as_i64()), Some(1));
    // Inert sentinel 4 keys preserved verbatim.
    assert_eq!(snap.get("highestPriceSinceBuyBnb").and_then(|v| v.as_i64()), Some(1000000000));
    assert_eq!(snap.get("peakProfitPct").and_then(|v| v.as_i64()), Some(1000000000));
    assert_eq!(snap.get("mcap40TokenAgeSec").and_then(|v| v.as_i64()), Some(0));
    assert_eq!(snap.get("highestHoldersSinceBuy").and_then(|v| v.as_i64()), Some(1000000000));

    // Deferred out-of-order (sell then buy) -> wave not recorded, but exact share converges to 100.
    let mut fa2 = make_fa();
    register(&mut fa2, "0xrtw2", 1e9, "fourmeme");
    fa2.patch_state_encoded(
        "0xrtw2",
        &[
            ("_positions".to_string(), pos_json),
            ("_lastPositionKey".to_string(), json!("p1")),
        ],
    )
    .expect("patch");
    let mut b2 = tick("0xrtw2", "buy", Some("0xw1"), 0.1, 1000.0, Some(300), T0 + 1500.0, Some(1));
    b2.sender_address = None;
    b2.trader_address = None;
    let mut s2 = tick("0xrtw2", "sell", Some("0xw1"), 0.1, 1000.0, Some(300), T0 + 2000.0, Some(2));
    s2.vt = Some(T0 + 2000.0);
    s2.sender_address = None;
    s2.trader_address = None;
    fa2.process_tick(&b2, ProcessOptions { emit_factors: false, defer_wallet: true }).expect("tick");
    fa2.process_tick(&s2, ProcessOptions { emit_factors: false, defer_wallet: true }).expect("tick");
    let mut s_args = s2.clone();
    s_args.sender_address = Some("0xw1".to_string());
    s_args.trader_address = Some("0xw1".to_string());
    fa2.apply_wallet_tick(&s_args, ProcessOptions::js_default()).unwrap();
    let mut b_args = b2.clone();
    b_args.sender_address = Some("0xw1".to_string());
    b_args.trader_address = Some("0xw1".to_string());
    fa2.apply_wallet_tick(&b_args, ProcessOptions::js_default()).unwrap();
    let st2 = fa2.get_token_state("0xrtw2").expect("state");
    let p2 = st2._positions.get("p1").expect("pos");
    assert_eq!(p2.to_encoded().get("_pwRtWaveMax").and_then(|v| v.as_i64()), Some(0));
    let f2 = build(&mut fa2, "0xrtw2", T0 + 3000.0);
    assert_eq!(num(&f2, "exactRoundTripSellSharePct"), 100.0);
}

#[test]
fn t4e_max_buy_block_wallets_shared_handle_and_launch_cap() {
    let mut fa = make_fa();
    register(&mut fa, "0xsh", 1e9, "fourmeme");
    fa.process_tick(
        &tick("0xsh", "buy", Some("0xw1"), 0.1, 10.0, Some(10), T0 + 1000.0, Some(1)),
        ProcessOptions::js_default(),
    ).expect("tick");
    fa.process_tick(
        &tick("0xsh", "buy", Some("0xw2"), 0.1, 5.0, Some(10), T0 + 1100.0, Some(2)),
        ProcessOptions::js_default(),
    ).expect("tick");
    let st = fa.get_token_state("0xsh").expect("state");
    let max_set = st._max_buy_block_wallets.as_ref().expect("max set");
    let agg_set = &st._block_buy_agg.get(&10).expect("agg").wallets;
    assert!(std::rc::Rc::ptr_eq(max_set, agg_set));
    assert!(max_set.borrow().contains("0xw2"));
    // Prune removes agg entry; shared max handle remains independent/usable.
    let mut entries = Vec::new();
    for i in 0..70i64 {
        let t = if i < 10 { T0 + 100.0 } else { T0 + 6000.0 };
        entries.push(json!([i, {"t": t, "b": 1, "bnbB": 0.01, "wallets": {"$jsSet": []}}]));
    }
    fa.patch_state_encoded("0xsh", &[("_blockBuyAgg".to_string(), json!({"$jsMap": entries}))]).unwrap();
    fa.prune_bundle_events("0xsh", T0 + 25000.0);
    let st = fa.get_token_state("0xsh").expect("state");
    assert_eq!(st._block_buy_agg.len(), 60);
    // Old max handle survives prune independently (not shared with patched/new entries).
    let old_handle = st._max_buy_block_wallets.clone();
    assert!(old_handle.as_ref().unwrap().borrow().contains("0xw2"));
    for agg in st._block_buy_agg.values() {
        assert!(!std::rc::Rc::ptr_eq(old_handle.as_ref().unwrap(), &agg.wallets));
    }
    let mut fa_again = make_fa();
    register(&mut fa_again, "0xsh2", 1e9, "fourmeme");
    fa_again.process_tick(
        &tick("0xsh2", "buy", Some("w1"), 0.1, 1.0, Some(5), T0 + 1000.0, Some(1)),
        ProcessOptions::js_default(),
    ).expect("tick");
    let st2 = fa_again.get_token_state("0xsh2").expect("state");
    let h = st2._max_buy_block_wallets.as_ref().expect("max");
    assert!(std::rc::Rc::ptr_eq(h, &st2._block_buy_agg.get(&5).unwrap().wallets));
    if let Some(oh) = old_handle {
        assert!(!std::rc::Rc::ptr_eq(&oh, h));
    }

    // Launch 5000 cap: prefill 5000 first buys; new wallet not added, existing wallet updates.
    let mut fa3 = make_fa();
    register(&mut fa3, "0xcap", 1e9, "fourmeme");
    let mut entries = Vec::new();
    for i in 0..5000 {
        entries.push(json!([format!("w{}", i), {
            "ts": T0 + i as f64, "blk": 1, "li": 1,
            "w": format!("w{}", i), "bnb": 0.01, "trader": null
        }]));
    }
    fa3.patch_state_encoded(
        "0xcap",
        &[
            ("_launchFirstBuys".to_string(), json!({"$jsMap": entries})),
            ("firstTickAt".to_string(), json!(T0)),
        ],
    )
    .expect("patch");
    fa3.process_tick(
        &tick("0xcap", "buy", Some("newbie"), 0.02, 1e7, Some(2), T0 + 2000.0, Some(1)),
        ProcessOptions::js_default(),
    ).expect("tick");
    fa3.process_tick(
        &tick("0xcap", "buy", Some("w0"), 0.03, 1e7, Some(2), T0 + 10.0, Some(2)),
        ProcessOptions::js_default(),
    ).expect("tick");
    let st3 = fa3.get_token_state("0xcap").expect("state");
    assert_eq!(st3._launch_first_buys.len(), 5000);
    assert!(!st3._launch_first_buys.contains_key("newbie"));
    assert_eq!(st3._launch_first_buys.get("w0").unwrap().bnb, 0.03);
}

#[test]
fn t4e_emit_off_and_first_block_patch_read() {
    let mut fa = make_fa();
    register(&mut fa, "0xem", 1e9, "fourmeme");
    fa.process_tick(
        &tick("0xem", "buy", Some("w1"), 0.1, 1e7, Some(100), T0 + 1000.0, Some(1)),
        ProcessOptions { emit_factors: false, defer_wallet: false },
    ).expect("tick");
    assert!(fa.drain_events().is_empty());
    let st = fa.get_token_state("0xem").expect("state");
    assert!(st._bundle_events.len() == 1);
    assert_eq!(st._max_single_buy_tick_bnb, 0.1);
    assert!(st._sell_block_map.is_none());
    assert_eq!(st._buy_amounts_all, vec![0.1]);
    // firstBlockBuyMaxWalletBnb reads T4f field (patched).
    fa.patch_state_encoded(
        "0xem",
        &[
            (
                "_firstBlockBuyerBnb".to_string(),
                json!({"$jsMap": [["w1", 0.1], ["w2", 0.35], ["w3", 0.0]]}),
            ),
            ("_firstBlockLastRelPriceBnb".to_string(), json!(1e-8)),
            ("_firstBlockBuyTokens".to_string(), json!(0.6e9)),
            ("_firstBlockBuyBnbAmount".to_string(), json!(0.3)),
        ],
    )
    .expect("patch");
    let f = build(&mut fa, "0xem", T0 + 5000.0);
    assert_eq!(num(&f, "firstBlockBuyMaxWalletBnb"), 0.35);
    assert_eq!(num(&f, "firstBlockBuySupplyPct"), 60.0);
    assert_eq!(num(&f, "firstBlockBuyTotalBnb"), 0.3);
    // Negative-only map -> null.
    fa.patch_state_encoded(
        "0xem",
        &[("_firstBlockBuyerBnb".to_string(), json!({"$jsMap": [["w1", -1]]}))],
    )
    .expect("patch");
    let f2 = build(&mut fa, "0xem", T0 + 5000.0);
    assert!(opt_num(&f2, "firstBlockBuyMaxWalletBnb").is_none());
}

#[test]
fn t4e_harness_missing_errors_and_plumbing() {
    // Direct state structs compile/behave for typed launch firstBuy.
    let _ = LaunchFirstBuy {
        ts: 1.0,
        blk: None,
        li: None,
        w: "w".into(),
        bnb: 0.1,
        trader: None,
    };
    let mut fa = make_fa();
    register(&mut fa, "0xh", 1e9, "fourmeme");
    // processTick invalid inputs return null.
    let mut bad = tick("", "buy", Some("w"), 0.1, 1e7, Some(100), T0 + 1000.0, Some(1));
    assert!(fa.process_tick(&bad, ProcessOptions::js_default()).expect("tick").is_none());
    bad.token_address = "0xh".into();
    bad.timestamp = Some(0.0);
    assert!(fa.process_tick(&bad, ProcessOptions::js_default()).expect("tick").is_none());
    // applyWalletTick invalid token/timestamp return Ok(None).
    let mut bad2 = tick("", "buy", Some("w"), 0.1, 1e7, Some(100), T0 + 1000.0, Some(1));
    assert!(fa
        .apply_wallet_tick(&bad2, ProcessOptions::js_default())
        .unwrap()
        .is_none());
    bad2.token_address = "0xh".into();
    bad2.timestamp = Some(0.0);
    assert!(fa
        .apply_wallet_tick(&bad2, ProcessOptions::js_default())
        .unwrap()
        .is_none());
    // Error enum message shape.
    let e = FaError::BundleBlockMissing {
        token: "0xt".into(),
        block: 7,
    };
    assert_eq!(
        e.message(),
        "[FA] 捆绑拉盘簇：钱包段先于价格段登记（token 0xt 块 7 不在块表）——两阶段喂食契约被破坏"
    );
    let _ = json!({});
}
