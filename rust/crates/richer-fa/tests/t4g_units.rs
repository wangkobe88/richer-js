#![recursion_limit = "256"]
//! M1-T4g unit tests: 31 keys, dip/mmShape/organic/EPR/postPeak/market/cls,
//! TimeMs f64 semantics, slow-path group gating and 42-field state encode.

use std::sync::{Arc, Mutex};

use indexmap::IndexSet;
use richer_core::jsnum;
use richer_fa::cls_tracks;
use richer_fa::dip;
use richer_fa::epr;
use richer_fa::market;
use richer_fa::mm_shape;
use richer_fa::organic;
use richer_fa::post_peak;
use richer_fa::types::{
    FactorValue, FaTick, ProcessOptions, TokenInfo, T4G_KEY_HASH, T4G_KEYS,
};
use richer_fa::{FaConfig, FactorAggregator, FactorMap, FactorParams, SharedFaState};
use serde_json::{json, Value};

const T0: f64 = 1_700_000_000_000.0;
const TM: f64 = 1_758_900_000_000.0;
const MIN: f64 = 60_000.0;

fn make_fa() -> FactorAggregator {
    FactorAggregator::new_simple(
        FaConfig::default(),
        Arc::new(Mutex::new(SharedFaState::default())),
    )
}

fn make_fa_cfg(cfg: FaConfig) -> FactorAggregator {
    FactorAggregator::new_simple(cfg, Arc::new(Mutex::new(SharedFaState::default())))
}

fn register(fa: &mut FactorAggregator, token: &str, supply: f64) {
    fa.register_token(
        token,
        &TokenInfo {
            created_at_ms: Some(T0),
            total_supply: Some(supply),
            platform: Some("flap".to_string()),
            ..Default::default()
        },
        T0,
    );
}

fn register_at(fa: &mut FactorAggregator, token: &str, created: f64, supply: f64) {
    fa.register_token(
        token,
        &TokenInfo {
            created_at_ms: Some(created),
            total_supply: Some(supply),
            platform: Some("flap".to_string()),
            ..Default::default()
        },
        created,
    );
}

#[allow(clippy::too_many_arguments)]
fn mk_tick(
    token: &str,
    trade: &str,
    wallet: Option<&str>,
    price_bnb: f64,
    bnb: f64,
    tok: f64,
    blk: Option<i64>,
    ts: f64,
    li: Option<i64>,
) -> FaTick {
    FaTick {
        token_address: token.to_string(),
        trade_type: Some(jsnum::JsValue::Str(trade.to_string())),
        trader_address: wallet.map(|s| s.to_string()),
        sender_address: wallet.map(|s| s.to_string()),
        price_bnb,
        price_usd: Some(price_bnb * 745.0),
        bnb_amount: bnb,
        token_amount: tok,
        block_number: blk,
        timestamp: Some(ts),
        tx_hash: Some(format!("0x{}_{}", token, ts)),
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

fn close(a: f64, b: f64) {
    assert!((a - b).abs() <= 1e-9, "{} != {}", a, b);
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


#[test]
fn t4g_keys_hash_and_empty_defaults() {
    assert_eq!(T4G_KEYS.len(), 31);
    let mut sorted = T4G_KEYS.to_vec();
    sorted.sort();
    assert_eq!(sha256_hex(sorted.join("\n").as_bytes()), T4G_KEY_HASH);

    let mut fa = make_fa();
    register(&mut fa, "0xt", 1e9);
    let f = build(&mut fa, "0xt", T0 + 60000.0);
    for k in T4G_KEYS {
        assert!(f.get(k).is_some(), "missing T4g key {}", k);
    }
    let zero_keys = [
        "dipActive",
        "dipTriggerDropPct",
        "dipReboundPct",
        "shakeoutReclaim",
        "mmShapeBrokenSec",
        "mmShapeBrokenStrictSec",
        "postPeakBuyBnb",
    ];
    let null_keys = [
        "dipPreHighMcap",
        "secSinceOrganicShape",
        "postPeakLiqPct",
        "postPeakLowAgeSec",
        "postPeakSmallBuyShareBnbPct",
        "postPeakSmallBuyShareCntPct",
        "reboundFromPostPeakLowPct",
        "maxDrawdownFromPeakPct",
        "upLegNetBnb",
        "waveBuyerStillLongPct",
        "marketActiveBuyers10m",
        "marketActiveSellers10m",
        "marketActiveWallets10m",
        "marketAvgTradeBnb10m",
        "marketBnbPerWallet10m",
        "marketBuyBnb10m",
        "marketDeathRate30m",
        "marketFlowBsRatio10m",
        "marketNewbornCount1h",
        "marketRocketRate30m",
        "marketSellBnb10m",
        "marketTotalBnb10m",
        "marketTradeCount10m",
        "marketYoungMeanRet30m",
    ];
    assert_eq!(zero_keys.len(), 7);
    assert_eq!(null_keys.len(), 24);
    for k in zero_keys {
        assert_eq!(num(&f, k), 0.0, "empty zero key {}", k);
    }
    for k in null_keys {
        assert_eq!(opt_num(&f, k), None, "empty null key {}", k);
    }
    // 31 keys exact (no extra T4g-owned keys)
    let present = T4G_KEYS.iter().filter(|k| f.get(k).is_some()).count();
    assert_eq!(present, 31);

    // probe contains all T4g keys; fractional now preserves key set.
    let probe = fa.get_factor_keys(T0 + 60000.0);
    for k in T4G_KEYS {
        assert!(probe.contains(k), "probe missing {}", k);
    }
    let ff = build(&mut fa, "0xt", T0 + 60000.5);
    for k in T4G_KEYS {
        assert!(ff.get(k).is_some(), "fractional now missing {}", k);
    }
}

#[test]
fn t4g_time_ms_and_rounding_quirks() {
    // JS toFixed binary quirks + negative zero preservation.
    assert_eq!(rich_fa_round(0.35, 1), 0.3);
    assert_eq!(rich_fa_round(0.25, 1), 0.3);
    assert_eq!(rich_fa_round(70.05, 1), 70.0);
    assert_eq!(rich_fa_round(0.349, 1), 0.3);
    let neg = rich_fa_round(0.004 - 0.00400006, 4);
    assert_eq!(neg, 0.0);
    assert!(neg.is_sign_negative(), "parseFloat((-0.00006).toFixed(4)) must be -0");
    let neg2 = rich_fa_round(-0.00001, 2);
    assert!(neg2 == 0.0 && neg2.is_sign_negative());

    // Non-integer ms preserved for secVol and cls.
    let mut fa = make_fa();
    register_at(&mut fa, "0xf", T0, 1e9);
    let t = mk_tick("0xf", "buy", Some("0xa"), 1e-8, 0.1, 10.0, Some(100), T0 + 500.7, Some(1));
    fa.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false })
        .expect("tick");
    let st = fa.get_token_state("0xf").unwrap();
    assert_eq!(st.first_tick_at, Some(T0 + 500.7));
    assert_eq!(st._cls_ticks.len(), 1);
    assert_eq!(st._cls_ticks[0].ts, T0 + 500.7);
    // now=NaN/Inf mmShape/organic/dip semantics.
    let f_nan = build(&mut fa, "0xf", f64::NAN);
    assert_eq!(num(&f_nan, "mmShapeBrokenSec"), 0.0);
    assert_eq!(opt_num(&f_nan, "secSinceOrganicShape"), None);
    let f_inf = build(&mut fa, "0xf", f64::INFINITY);
    assert_eq!(num(&f_inf, "mmShapeBrokenStrictSec"), 0.0);
}

fn rich_fa_round(x: f64, d: usize) -> f64 {
    richer_fa::util::round_fixed(x, d)
}

#[test]
fn t4g_dip_state_machine() {
    let mut fa = make_fa();
    register(&mut fa, "0xd", 1e9);
    for (i, (price, blk)) in [(1.1e-7, 100), (9.6e-8, 101), (9e-8, 102), (9.9e-8, 103)]
        .iter()
        .enumerate()
    {
        let t = mk_tick(
            "0xd",
            "buy",
            Some("0xa"),
            *price,
            0.1,
            10.0,
            Some(*blk),
            T0 + 1000.0 * i as f64,
            Some(1),
        );
        fa.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false })
            .expect("tick");
    }
    let f = build(&mut fa, "0xd", T0 + 1000.0);
    assert_eq!(num(&f, "dipActive"), 1.0);
    close(num(&f, "dipTriggerDropPct"), -12.73);
    close(num(&f, "dipPreHighMcap"), 1.1e-7 * 1e9);
    assert_eq!(num(&f, "shakeoutReclaim"), 0.0);
    let f2 = build(&mut fa, "0xd", T0 + 3000.0);
    close(num(&f2, "dipReboundPct"), 10.0);
    // exact 15s alive / +1 expired (read-only)
    let alive = build(&mut fa, "0xd", T0 + 1000.0 + 15000.0);
    assert_eq!(num(&alive, "dipActive"), 1.0);
    let exp = build(&mut fa, "0xd", T0 + 1000.0 + 15001.0);
    assert_eq!(num(&exp, "dipActive"), 0.0);
    assert_eq!(opt_num(&exp, "dipPreHighMcap"), None);
    let st = fa.get_token_state("0xd").unwrap();
    assert!(st._dip_state.is_some(), "read point must not clear state");
    // Non-finite now keeps event alive.
    let nan = build(&mut fa, "0xd", f64::NAN);
    assert_eq!(num(&nan, "dipActive"), 1.0);
    let inf = build(&mut fa, "0xd", f64::INFINITY);
    assert_eq!(num(&inf, "dipActive"), 1.0);

    // direct state machine: exact -12 line, cooldown strict >, shakeout hold.
    let mut fa = make_fa();
    register(&mut fa, "0xd2", 0.0);
    dip::update_dip_state(fa.get_token_state_mut("0xd2").unwrap(), T0, 100.0);
    dip::update_dip_state(fa.get_token_state_mut("0xd2").unwrap(), T0 + 1000.0, 88.0);
    let st = fa.get_token_state("0xd2").unwrap();
    let d = dip::dip_factors(st, T0 + 1000.0);
    assert_eq!(d.active, 1.0);
    close(d.trigger_drop_pct, -12.0);
    assert_eq!(d.pre_high_mcap, None);
    assert!(dip::dip_factors(st, T0 + 16000.0).active == 1.0);
    assert!(dip::dip_factors(st, T0 + 16001.0).active == 0.0);

    // cooldown exact 60000 does not trigger; 60001 triggers; shakeout reclaim 1 then replaced.
    let mut fa = make_fa();
    register(&mut fa, "0xd3", 1e9);
    {
        let s = fa.get_token_state_mut("0xd3").unwrap();
        dip::update_dip_state(s, T0, 100.0);
        dip::update_dip_state(s, T0 + 1000.0, 87.0);
        dip::update_dip_state(s, T0 + 61000.0, 100.0);
        let f = dip::dip_factors(s, T0 + 61000.0);
        assert_eq!(f.active, 0.0);
        assert_eq!(f.shakeout_reclaim, 1.0);
        dip::update_dip_state(s, T0 + 61001.0, 87.0);
        let f2 = dip::dip_factors(s, T0 + 61001.0);
        assert_eq!(f2.active, 1.0);
        assert_eq!(f2.shakeout_reclaim, 0.0);
    }
    // shakeout exact holdUntil and fallback / reclaim again.
    let mut fa = make_fa();
    register(&mut fa, "0xs", 1e9);
    {
        let s = fa.get_token_state_mut("0xs").unwrap();
        dip::update_dip_state(s, T0, 100.0);
        dip::update_dip_state(s, T0 + 1000.0, 80.0);
        dip::update_dip_state(s, T0 + 2000.0, 100.0);
        assert_eq!(dip::dip_factors(s, T0 + 2000.0).shakeout_reclaim, 1.0);
        assert_eq!(dip::dip_factors(s, T0 + 62000.0).shakeout_reclaim, 1.0);
        assert_eq!(dip::dip_factors(s, T0 + 62001.0).shakeout_reclaim, 0.0);
        dip::update_dip_state(s, T0 + 3000.0, 90.0);
        assert_eq!(dip::dip_factors(s, T0 + 3000.0).shakeout_reclaim, 0.0);
        dip::update_dip_state(s, T0 + 4000.0, 100.0);
        assert_eq!(dip::dip_factors(s, T0 + 4000.0).shakeout_reclaim, 1.0);
    }
    // 5min window strict > (300000 alive / 300001 clears), read-only check
    let mut fa = make_fa();
    register(&mut fa, "0xs5", 1e9);
    {
        let s = fa.get_token_state_mut("0xs5").unwrap();
        dip::update_dip_state(s, T0, 100.0);
        dip::update_dip_state(s, T0 + 1000.0, 80.0);
        dip::update_dip_state(s, T0 + 301000.0, 80.0);
        assert!(s._shakeout_state.is_some());
        dip::update_dip_state(s, T0 + 301001.0, 80.0);
        assert!(s._shakeout_state.is_none());
    }
    // 15s window boundary on deque + non-reliable ticks don't feed dip.
    let mut fa = make_fa();
    register(&mut fa, "0xw", 1e9);
    let t0 = mk_tick("0xw", "buy", Some("0xa"), 1e-8, 0.1, 10.0, Some(100), T0, Some(1));
    fa.process_tick(&t0, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let t1 = mk_tick("0xw", "buy", Some("0xa"), 8e-9, 0.1, 10.0, Some(101), T0 + 15000.0, Some(2));
    fa.process_tick(&t1, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    assert_eq!(num(&build(&mut fa, "0xw", T0 + 15000.0), "dipActive"), 1.0);
    let mut fa = make_fa();
    register(&mut fa, "0xw2", 1e9);
    let t0 = mk_tick("0xw2", "buy", Some("0xa"), 1e-8, 0.1, 10.0, Some(100), T0, Some(1));
    fa.process_tick(&t0, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let t1 = mk_tick("0xw2", "buy", Some("0xa"), 8e-9, 0.1, 10.0, Some(101), T0 + 15001.0, Some(2));
    fa.process_tick(&t1, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    assert_eq!(num(&build(&mut fa, "0xw2", T0 + 15001.0), "dipActive"), 0.0);
}

#[test]
fn t4g_mm_shape_predicates_and_state() {
    let alive = json!({
        "blockGapLe1Pct16": 80, "tradesPerSecSinceLaunch": 1.5, "actTotalBnb": 2.5,
        "bundle2WalletBnbSharePct": 60, "bundle2WalletBnbShareWinPct": 60,
        "currentVsLaunchPct": 80
    });
    let map = factor_map_from_json(&alive);
    assert_eq!(mm_shape::is_mm_shape_alive_loose(Some(&map)), Some(true));
    assert_eq!(mm_shape::is_mm_shape_alive_strict(Some(&map)), Some(true));
    assert_eq!(mm_shape::is_mm_shape_alive_loose(None), None);
    let empty = FactorMap::new();
    assert_eq!(mm_shape::is_mm_shape_alive_loose(Some(&empty)), None);
    // boundary lines
    let mut f = map.clone();
    f.insert_number("currentVsLaunchPct", 70.0);
    assert_eq!(mm_shape::is_mm_shape_alive_loose(Some(&f)), Some(true));
    f.insert_number("currentVsLaunchPct", 69.999);
    assert_eq!(mm_shape::is_mm_shape_alive_loose(Some(&f)), Some(false));
    f.insert_number("currentVsLaunchPct", 80.0);
    f.insert_number("actTotalBnb", 0.29);
    assert_eq!(mm_shape::is_mm_shape_alive_loose(Some(&f)), Some(true));
    f.insert_number("actTotalBnb", 0.28);
    assert_eq!(mm_shape::is_mm_shape_alive_loose(Some(&f)), Some(false));
    // non-number / non-finite / string => null
    let mut f = map.clone();
    f.fields.insert("actTotalBnb".into(), FactorValue::Number(f64::NAN));
    assert_eq!(mm_shape::is_mm_shape_alive_loose(Some(&f)), None);
    f.fields.insert("actTotalBnb".into(), FactorValue::Number(f64::INFINITY));
    assert_eq!(mm_shape::is_mm_shape_alive_loose(Some(&f)), None);
    f.fields.insert("actTotalBnb".into(), FactorValue::StrOwned("5".into()));
    assert_eq!(mm_shape::is_mm_shape_alive_loose(Some(&f)), None);
    f.fields.shift_remove("actTotalBnb");
    assert_eq!(mm_shape::is_mm_shape_alive_loose(Some(&f)), None);
    // strict lines
    let mut f = map.clone();
    f.insert_number("blockGapLe1Pct16", 75.0);
    f.insert_number("tradesPerSecSinceLaunch", 1.25);
    f.insert_number("actTotalBnb", 1.0);
    f.insert_number("bundle2WalletBnbSharePct", 50.0);
    f.insert_number("bundle2WalletBnbShareWinPct", 50.0);
    f.insert_number("currentVsLaunchPct", 75.0);
    assert_eq!(mm_shape::is_mm_shape_alive_strict(Some(&f)), Some(true));
    f.insert_number("blockGapLe1Pct16", 74.99);
    assert_eq!(mm_shape::is_mm_shape_alive_strict(Some(&f)), Some(false));

    // State machine
    let mut fa = make_fa();
    register(&mut fa, "0xm", 1e9);
    let st = fa.get_token_state_mut("0xm").unwrap();
    mm_shape::note_mm_shape_state(st, false, T0, Some(&map));
    assert_eq!(st._mm_shape_last_eval_ms, Some(T0));
    assert!(st._mm_shape_broken_since_ms.is_none());
    // broken latch + keep start while still broken
    let mut broken = map.clone();
    broken.insert_number("currentVsLaunchPct", 69.999);
    mm_shape::note_mm_shape_state(st, false, T0 + 2000.0, Some(&broken));
    assert_eq!(st._mm_shape_broken_since_ms, Some(T0 + 2000.0));
    mm_shape::note_mm_shape_state(st, false, T0 + 4000.0, Some(&broken));
    assert_eq!(st._mm_shape_broken_since_ms, Some(T0 + 2000.0));
    // recovery clears; insufficient evidence clears
    mm_shape::note_mm_shape_state(st, false, T0 + 5000.0, Some(&map));
    assert!(st._mm_shape_broken_since_ms.is_none());
    mm_shape::note_mm_shape_state(st, false, T0 + 6000.0, Some(&broken));
    assert_eq!(st._mm_shape_broken_since_ms, Some(T0 + 6000.0));
    let mut missing = map.clone();
    missing.fields.insert("actTotalBnb".into(), FactorValue::Number(f64::NAN));
    mm_shape::note_mm_shape_state(st, false, T0 + 6000.0, Some(&missing));
    assert!(st._mm_shape_broken_since_ms.is_none());
    // monotonic guard skips earlier now; same now re-evals (last wins)
    mm_shape::note_mm_shape_state(st, false, T0 + 7000.0, Some(&broken));
    assert_eq!(st._mm_shape_broken_since_ms, Some(T0 + 7000.0));
    mm_shape::note_mm_shape_state(st, false, T0 + 6500.0, Some(&map));
    assert_eq!(st._mm_shape_broken_since_ms, Some(T0 + 7000.0));
    assert_eq!(st._mm_shape_last_eval_ms, Some(T0 + 7000.0));
    mm_shape::note_mm_shape_state(st, false, T0 + 8000.0, Some(&map));
    assert!(st._mm_shape_broken_since_ms.is_none());
    mm_shape::note_mm_shape_state(st, false, T0 + 8000.0, Some(&broken));
    assert_eq!(st._mm_shape_broken_since_ms, Some(T0 + 8000.0));
    // non-finite now ignored
    mm_shape::note_mm_shape_state(st, false, f64::NAN, Some(&map));
    assert_eq!(st._mm_shape_broken_since_ms, Some(T0 + 8000.0));
    // brokenSec toFixed 1 quirks
    assert_eq!(mm_shape::mm_shape_broken_sec_at(st, false, T0 + 8000.0 + 349.0), 0.3);
    assert_eq!(mm_shape::mm_shape_broken_sec_at(st, false, T0 + 8000.0 + 350.0), 0.3);
    assert_eq!(mm_shape::mm_shape_broken_sec_at(st, false, T0 + 8000.0 + 250.0), 0.3);
    assert_eq!(mm_shape::mm_shape_broken_sec_at(st, false, T0 + 8000.0 + 70050.0), 70.0);
    assert_eq!(mm_shape::mm_shape_broken_sec_at(st, false, T0 + 7999.0), 0.0);
    assert_eq!(mm_shape::mm_shape_broken_sec_at(st, false, f64::NAN), 0.0);
    // strict fields independent
    mm_shape::note_mm_shape_state(st, true, T0, Some(&map));
    assert_eq!(st._mm_shape_strict_last_eval_ms, Some(T0));
    assert!(st._mm_shape_broken_since_ms.is_some(), "loose unaffected by strict");
}

#[test]
fn t4g_organic_predicate_and_latch() {
    let good = json!({
        "tokenAgeSec": 3, "actTotalBnb": 2.1, "tradesPerSecSinceLaunch": 1.5,
        "blockGapLe1Pct16": 80, "bundle2WalletBnbSharePct": 60,
        "firstBlockBuySupplyPct": 24.99, "launchBundleClusterSharePct": 40,
        "currentVsLaunchPct": 80, "tradedBlkCount": 5, "minMaxBlockSpan": 5,
        "gmgnRouterBuySharePct": 60, "riseSpeed": 450
    });
    let map = factor_map_from_json(&good);
    assert!(organic::is_organic_shape_matched(Some(&map)));
    assert!(!organic::is_organic_shape_matched(None));
    assert!(!organic::is_organic_shape_matched(Some(&FactorMap::new())));
    let cases: [(&str, f64, bool); 14] = [
        ("tokenAgeSec", 2.999, false),
        ("tokenAgeSec", 3.0, true),
        ("actTotalBnb", 2.09999, false),
        ("actTotalBnb", 2.1, true),
        ("tradesPerSecSinceLaunch", 1.4999, false),
        ("blockGapLe1Pct16", 79.99, false),
        ("bundle2WalletBnbSharePct", 59.99, false),
        ("firstBlockBuySupplyPct", 25.0, false),
        ("firstBlockBuySupplyPct", 24.999, true),
        ("launchBundleClusterSharePct", 40.01, false),
        ("currentVsLaunchPct", 300.01, false),
        ("currentVsLaunchPct", 300.0, true),
        ("tradedBlkCount", 70.01, false),
        ("minMaxBlockSpan", 4.0, false),
    ];
    for (k, v, exp) in cases {
        let mut f = map.clone();
        f.insert_number(k, v);
        assert_eq!(organic::is_organic_shape_matched(Some(&f)), exp, "{}={}", k, v);
    }
    for k in organic::ORGANIC_SHAPE_DEPENDENCY_KEYS {
        let mut f = map.clone();
        f.fields.insert(k.into(), FactorValue::Null);
        assert!(!organic::is_organic_shape_matched(Some(&f)), "null {}", k);
    }

    let mut fa = make_fa();
    register(&mut fa, "0xo", 1e9);
    let st = fa.get_token_state_mut("0xo").unwrap();
    assert_eq!(organic::note_organic_shape_state(st, T0, None), None);
    assert_eq!(st._organic_shape_last_eval_ms, Some(T0));
    assert_eq!(st._organic_shape_last_ms, None);
    assert_eq!(organic::note_organic_shape_state(st, T0, Some(&map)), Some(0.0));
    assert_eq!(st._organic_shape_last_ms, Some(T0));
    assert_eq!(
        organic::note_organic_shape_state(st, T0 + 29994.0, Some(&map)),
        Some(0.0)
    );
    assert_eq!(st._organic_shape_last_ms, Some(T0 + 29994.0));
    assert_eq!(
        organic::note_organic_shape_state(st, T0 + 30005.0, Some(&FactorMap::new())),
        Some(0.01)
    );
    // backdate reads old latch but does not advance lastEval
    let before_eval = st._organic_shape_last_eval_ms;
    assert_eq!(organic::note_organic_shape_state(st, T0 - 1.0, Some(&map)), None);
    assert_eq!(st._organic_shape_last_eval_ms, before_eval);
    assert_eq!(organic::note_organic_shape_state(st, f64::INFINITY, Some(&map)), None);
    assert_eq!(organic::note_organic_shape_state(st, f64::NAN, Some(&map)), None);
    // rounding Math.round: 1234ms -> 1.23; 5655 -> 5.66; 1005 -> 1
    let mut fa = make_fa();
    register(&mut fa, "0xr", 1e9);
    let st = fa.get_token_state_mut("0xr").unwrap();
    organic::note_organic_shape_state(st, T0, Some(&map));
    assert_eq!(
        organic::note_organic_shape_state(st, T0 + 1234.0, Some(&FactorMap::new())),
        Some(1.23)
    );
    assert_eq!(
        organic::note_organic_shape_state(st, T0 + 5655.0, Some(&FactorMap::new())),
        Some(5.66)
    );
    assert_eq!(
        organic::note_organic_shape_state(st, T0 + 1005.0, Some(&FactorMap::new())),
        Some(1.0)
    );
}

#[test]
fn t4g_epr_chain_tick_key_and_cmp() {
    let k = |bn: Option<f64>, li: Option<f64>, ts: f64, seq: i64| epr::EprChainKey { bn, li, ts, seq };
    let k1 = k(Some(10.0), Some(0.0), 100.0, 0);
    let k2 = k(Some(9.0), Some(0.0), 200.0, 0);
    let k3 = k(None, None, 150.0, 0);
    assert_eq!(epr::epr_key_cmp(Some(&k1), Some(&k2)), 1.0);
    assert_eq!(epr::epr_key_cmp(Some(&k2), Some(&k3)), 50.0);
    assert_eq!(epr::epr_key_cmp(None, Some(&k1)), -1.0);
    assert_eq!(epr::epr_key_cmp(Some(&k1), None), 1.0);
    assert_eq!(epr::epr_key_cmp(None, None), 0.0);
    let k4 = k(Some(1.0), Some(1.0), 100.0, 2);
    let k5 = k(Some(1.0), Some(1.0), 100.0, 1);
    assert_eq!(epr::epr_key_cmp(Some(&k4), Some(&k5)), 1.0);
    let mixed = k(None, Some(5.0), 100.0, 0);
    assert_eq!(epr::epr_key_cmp(Some(&mixed), Some(&k(Some(1.0), Some(1.0), 100.0, 0))), 0.0);

    let t = FaTick {
        tx_hash: Some("0xabc".into()),
        log_index: Some(3),
        block_number: Some(5),
        timestamp: Some(T0),
        ..Default::default()
    };
    assert_eq!(epr::epr_tick_key(&t), "t|0xabc|3");
    let t2 = FaTick { tx_hash: Some("0xabc".into()), log_index: None, block_number: Some(5), ..Default::default() };
    assert_eq!(epr::epr_tick_key(&t2), "t|0xabc|");
    let t3 = FaTick { tx_hash: Some("".into()), log_index: Some(3), block_number: Some(5), ..Default::default() };
    assert_eq!(epr::epr_tick_key(&t3), "b|5|3");
    let t4 = FaTick {
        tx_hash: None,
        log_index: None,
        block_number: None,
        timestamp: Some(1700000000000.0),
        trade_type: Some(jsnum::JsValue::Str("sell".into())),
        bnb_amount: 0.5,
        token_amount: 0.0,
        ..Default::default()
    };
    assert_eq!(epr::epr_tick_key(&t4), "f|||1700000000000|sell|0.5|0");
    let t5 = FaTick { tx_hash: None, log_index: Some(0), block_number: Some(0), ..Default::default() };
    assert_eq!(epr::epr_tick_key(&t5), "b|0|0");
}

#[test]
fn t4g_epr_sequence_pending_heap_and_neg_zero() {
    let mut fa = make_fa();
    register(&mut fa, "0xe", 1e9);
    let mk = |wallet: &str, trade: &str, price: f64, bnb: f64, tok: f64, blk: i64, ts: f64| {
        mk_tick("0xe", trade, Some(wallet), price, bnb, tok, Some(blk), ts, Some(0))
    };
    let t0 = mk("0xA", "buy", 1e-8, 0.1, 100.0, 100, T0);
    fa.process_tick(&t0, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let f = build(&mut fa, "0xe", T0);
    assert_eq!(opt_num(&f, "postPeakLowAgeSec"), Some(0.0));
    assert_eq!(opt_num(&f, "reboundFromPostPeakLowPct"), Some(0.0));
    assert_eq!(opt_num(&f, "maxDrawdownFromPeakPct"), Some(0.0));
    close(opt_num(&f, "upLegNetBnb").unwrap(), 0.1);
    close(opt_num(&f, "waveBuyerStillLongPct").unwrap(), 100.0);

    let t1 = mk("0xB", "buy", 8e-9, 0.2, 200.0, 101, T0 + 5000.0);
    fa.process_tick(&t1, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let f = build(&mut fa, "0xe", T0 + 5000.0);
    close(opt_num(&f, "maxDrawdownFromPeakPct").unwrap(), 20.0);
    close(opt_num(&f, "upLegNetBnb").unwrap(), 0.1);
    close(opt_num(&f, "waveBuyerStillLongPct").unwrap(), 100.0);
    let st = fa.get_token_state("0xe").unwrap();
    // lower reliable price pops the previous point from the increasing deque
    assert_eq!(st._epr_rel_deque.len(), 1);
    assert_eq!(st._epr_wave_buyer_count, 1);
    assert_eq!(st._epr_pending_heap.len(), 1);

    let t2 = mk("0xC", "buy", 1.2e-8, 0.3, 300.0, 102, T0 + 10000.0);
    fa.process_tick(&t2, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let f = build(&mut fa, "0xe", T0 + 10000.0);
    close(opt_num(&f, "upLegNetBnb").unwrap(), 0.5);
    close(opt_num(&f, "waveBuyerStillLongPct").unwrap(), 100.0);
    let st = fa.get_token_state("0xe").unwrap();
    assert_eq!(st._epr_rel_deque.len(), 2);
    assert_eq!(st._epr_wave_buyer_count, 3);
    assert_eq!(st._epr_wave_still_long_count, 3);

    let t3 = mk("0xA", "sell", 1e-8, 0.05, 100.0, 103, T0 + 11000.0);
    fa.process_tick(&t3, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let f = build(&mut fa, "0xe", T0 + 11000.0);
    close(opt_num(&f, "maxDrawdownFromPeakPct").unwrap(), 16.67);
    close(opt_num(&f, "waveBuyerStillLongPct").unwrap(), 66.7);

    // Defer out-of-order apply + pendingCount>0 -> null.
    let mut fa = make_fa();
    register(&mut fa, "0xed", 1e9);
    let d1 = mk_tick("0xed", "buy", Some("0xA"), 1e-8, 0.1, 100.0, Some(200), T0 + 1000.0, Some(0));
    let d2 = mk_tick("0xed", "buy", Some("0xB"), 1e-8, 0.1, 100.0, Some(201), T0 + 2000.0, Some(0));
    fa.process_tick(&d1, ProcessOptions { emit_factors: false, defer_wallet: true }).unwrap();
    fa.process_tick(&d2, ProcessOptions { emit_factors: false, defer_wallet: true }).unwrap();
    let st = fa.get_token_state("0xed").unwrap();
    assert_eq!(st._epr_pending_count, 2);
    let f = build(&mut fa, "0xed", T0 + 2000.0);
    assert_eq!(opt_num(&f, "waveBuyerStillLongPct"), None);
    close(opt_num(&f, "upLegNetBnb").unwrap(), 0.1);
    fa.apply_wallet_tick(&d2, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let st = fa.get_token_state("0xed").unwrap();
    assert_eq!(st._epr_pending_count, 1);
    assert_eq!(st._epr_wave_members.len(), 0);
    assert_eq!(opt_num(&build(&mut fa, "0xed", T0 + 2000.0), "waveBuyerStillLongPct"), None);
    fa.apply_wallet_tick(&d1, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let f = build(&mut fa, "0xed", T0 + 2000.0);
    close(opt_num(&f, "waveBuyerStillLongPct").unwrap(), 100.0);
    let st = fa.get_token_state("0xed").unwrap();
    assert_eq!(st._epr_pending_count, 0);
    assert!(st._epr_wave_members.contains("0xa"));
    assert!(!st._epr_wave_members.contains("0xb"));

    // Duplicate tickKey dedupe (2 price rows -> 1 pending; 2 applies -> only first hits)
    let mut fa = make_fa();
    register(&mut fa, "0xdupe", 1e9);
    let dup1 = FaTick { token_address: "0xdupe".into(), tx_hash: Some("0xdup".into()), log_index: Some(3), block_number: Some(800), timestamp: Some(T0), trade_type: Some(jsnum::JsValue::Str("buy".into())), sender_address: Some("0xA".into()), trader_address: Some("0xA".into()), price_bnb: 1e-8, bnb_amount: 0.1, token_amount: 100.0, ..Default::default() };
    let dup2 = FaTick { sender_address: Some("0xB".into()), trader_address: Some("0xB".into()), ..dup1.clone() };
    fa.process_tick(&dup1, ProcessOptions { emit_factors: false, defer_wallet: true }).unwrap();
    fa.process_tick(&dup2, ProcessOptions { emit_factors: false, defer_wallet: true }).unwrap();
    let st = fa.get_token_state("0xdupe").unwrap();
    assert_eq!(st._epr_pending_count, 1);
    assert_eq!(st._epr_row_seq, 2);
    fa.apply_wallet_tick(&dup1, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let st = fa.get_token_state("0xdupe").unwrap();
    assert_eq!(st._epr_pending_count, 0);
    assert_eq!(st._epr_wave_buyer_count, 1);
    fa.apply_wallet_tick(&dup1, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let st = fa.get_token_state("0xdupe").unwrap();
    assert_eq!(st._epr_wave_buyer_count, 1, "second apply does not double count");

    // Heap promotion + lazy skip + -0 upLegNetBnb
    let mut fa = make_fa();
    register(&mut fa, "0xhp", 1e9);
    let rows = vec![
        mk_tick("0xhp", "buy", Some("0xa"), 1e-8, 0.1, 100.0, Some(10), T0, Some(1)),
        mk_tick("0xhp", "buy", Some("0xb"), 2e-8, 0.1, 100.0, Some(11), T0 + 1000.0, Some(1)),
        mk_tick("0xhp", "buy", Some("0xc"), 1.5e-8, 0.1, 100.0, Some(12), T0 + 2000.0, Some(1)),
    ];
    for r in &rows {
        fa.process_tick(r, ProcessOptions { emit_factors: false, defer_wallet: true }).unwrap();
    }
    for r in [&rows[2], &rows[1], &rows[0]] {
        fa.apply_wallet_tick(r, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    }
    let st = fa.get_token_state("0xhp").unwrap();
    assert_eq!(st._epr_wave_buyer_count, 2);
    assert_eq!(st._epr_pending_heap.len(), 1);
    assert_eq!(st._epr_pending_heap[0].w, "0xc");
    let new_peak = mk_tick("0xhp", "buy", Some("0xd"), 3e-8, 0.2, 200.0, Some(13), T0 + 3000.0, Some(1));
    fa.process_tick(&new_peak, ProcessOptions { emit_factors: false, defer_wallet: true }).unwrap();
    fa.apply_wallet_tick(&new_peak, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let st = fa.get_token_state("0xhp").unwrap();
    assert_eq!(st._epr_wave_buyer_count, 4);
    assert_eq!(st._epr_pending_heap.len(), 0);

    let mut fa = make_fa();
    register(&mut fa, "0xneg", 1e9);
    let n0 = mk_tick("0xneg", "buy", Some("0xa"), 1e-8, 0.004, 1.0, Some(900), T0, Some(1));
    let n1 = mk_tick("0xneg", "sell", Some("0xa"), 2e-8, 0.00400006, 1.0, Some(901), T0 + 1000.0, Some(1));
    fa.process_tick(&n0, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    fa.process_tick(&n1, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let f = build(&mut fa, "0xneg", T0 + 1000.0);
    let up = opt_num(&f, "upLegNetBnb").unwrap();
    assert!(up == 0.0 && up.is_sign_negative(), "upLegNetBnb must be -0, got {:?}", up);
    let st = fa.get_token_state("0xneg").unwrap();
    assert!(st._epr_up_leg_net_bnb.unwrap().is_sign_negative());
}

#[test]
fn t4g_post_peak_accumulators_and_pure() {
    let v = |a: &[Option<f64>]| post_peak::post_peak_liq_pct_of(Some(a));
    let o = |xs: &[f64]| xs.iter().map(|x| Some(*x)).collect::<Vec<_>>();
    assert_eq!(v(&o(&[10.0, 4.0, 2.0, 2.0])), Some(20.0));
    assert_eq!(v(&o(&[10.0])), None);
    assert_eq!(v(&o(&[10.0, 0.0, 0.0])), None);
    assert_eq!(v(&o(&[])), None);
    assert_eq!(post_peak::post_peak_liq_pct_of(None), None);
    assert_eq!(v(&o(&[1.0, 2.0, 3.0, 4.0, 8.0, 0.0, 2.0, 6.0])), Some(50.0));
    assert_eq!(v(&o(&[5.0, 5.0, 1.0])), Some(60.0));
    assert_eq!(v(&o(&[3.0, 3.0])), Some(100.0));
    assert_eq!(
        v(&[Some(0.0), Some(10.0), None, Some(4.0), None, Some(2.0), Some(2.0)]),
        Some(20.0)
    );

    let mut fa = make_fa();
    register_at(&mut fa, "0xpp", T0, 1e9);
    // patch _relHighestPriceBnb = 1.0 (isolate T4c reset; prices below 1)
    fa.patch_state_encoded("0xpp", &[("_relHighestPriceBnb".to_string(), json!(1.0))]).unwrap();
    let sell = mk_tick("0xpp", "sell", Some("0xa"), 1e-8, 0.1, 10.0, Some(100), T0, Some(1));
    fa.process_tick(&sell, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    for (dt, bnb, trade, blk) in [
        (1000.0, 0.079, "buy", 101),
        (2000.0, 0.5, "sell", 102),
        (3000.0, 0.08, "buy", 103),
        (4000.0, 0.1, "buy", 104),
        (5000.0, 0.2, "buy", 1),
    ] {
        let t = mk_tick("0xpp", trade, Some("0xa"), 0.9e-8, bnb, 10.0, Some(blk), T0 + dt, Some(1));
        fa.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    }
    let f = build(&mut fa, "0xpp", T0 + 5000.0);
    close(num(&f, "postPeakBuyBnb"), 0.259);
    close(opt_num(&f, "postPeakSmallBuyShareBnbPct").unwrap(), 30.5);
    close(opt_num(&f, "postPeakSmallBuyShareCntPct").unwrap(), 66.67);
    close(opt_num(&f, "postPeakLiqPct").unwrap(), 20.0);
    let st = fa.get_token_state("0xpp").unwrap();
    assert_eq!(st._sec_vol.len(), 6);
    assert_eq!(st._sec_vol[5], Some(0.2));
    // 600s exact counts; 601s not written / not counted
    let t600 = mk_tick("0xpp", "buy", Some("0xa"), 0.9e-8, 0.5, 50.0, Some(200), T0 + 600000.0, Some(1));
    fa.process_tick(&t600, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let t601 = mk_tick("0xpp", "buy", Some("0xa"), 0.9e-8, 0.2, 20.0, Some(201), T0 + 601000.0, Some(1));
    fa.process_tick(&t601, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let f = build(&mut fa, "0xpp", T0 + 601000.0);
    // patched _relHighestPriceBnb=1.0 never reset (prices < 1): 0.259 + 0.5 = 0.759
    close(num(&f, "postPeakBuyBnb"), 0.759);
    let st = fa.get_token_state("0xpp").unwrap();
    assert_eq!(st._sec_vol.len(), 601);
    assert_eq!(st._sec_vol[6], None);
    assert_eq!(st._sec_vol[600], Some(0.5));
    // peak idx2=0.5, after [0.08,0.1,0.2,0.5] median 0.15 -> 30
    close(opt_num(&f, "postPeakLiqPct").unwrap(), 30.0);

    // asymmetric guards + zero cnt
    let mut fa = make_fa();
    register(&mut fa, "0xas", 1e9);
    fa.patch_state_encoded(
        "0xas",
        &[
            ("_postPeakBuyBnb".to_string(), json!(0)),
            ("_postPeakBuyCnt".to_string(), json!(1)),
            ("_postPeakSmallBuyBnb08".to_string(), json!(0)),
            ("_postPeakSmallBuyCnt10".to_string(), json!(0)),
        ],
    )
    .unwrap();
    let f = build(&mut fa, "0xas", T0 + 1000.0);
    assert_eq!(opt_num(&f, "postPeakSmallBuyShareBnbPct"), None);
    assert_eq!(opt_num(&f, "postPeakSmallBuyShareCntPct"), Some(0.0));

    // secVol negative/ >600 ignored; first tick sec 0.
    let mut fa = make_fa();
    register_at(&mut fa, "0xv", T0, 1e9);
    let early = mk_tick("0xv", "buy", Some("0xa"), 1e-8, 0.1, 10.0, Some(1), T0 + 10.0, Some(1));
    fa.process_tick(&early, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let negative = mk_tick("0xv", "buy", Some("0xa"), 1e-8, 0.2, 10.0, Some(1), T0 - 5000.0, Some(2));
    fa.process_tick(&negative, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let st = fa.get_token_state("0xv").unwrap();
    assert_eq!(st._sec_vol.len(), 1);
    assert_eq!(st._sec_vol[0], Some(0.1));
}

#[test]
fn t4g_market_regime_core_and_defer_memo() {
    let cfg = FaConfig {
        factor_params: FactorParams { market_min_cohort: 1.0, ..Default::default() },
        ..Default::default()
    };
    let shared = Arc::new(Mutex::new(SharedFaState::default()));
    let mut fa = FactorAggregator::new_simple(cfg.clone(), Arc::clone(&shared));
    register_at(&mut fa, "a", TM - 1000.0, 1e9);
    register_at(&mut fa, "b", TM - 1000.0, 1e9);
    // feed off first tick -> no registration
    let t_off = mk_tick("a", "buy", Some("Wa"), 1e-8, 0.3, 10.0, Some(10), TM + 1000.0, Some(1));
    fa.process_tick(&t_off, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    assert_eq!(fa.get_market_registry_size(), 0);
    assert!(fa.compute_market_snapshot(TM + 1001.0).is_none());

    // reset state token firstTickAt via new token set after enabling feed
    FactorAggregator::set_market_feed_enabled(&shared, true);
    assert_eq!(fa.get_market_registry_size(), 0);
    let nt = fa.compute_market_snapshot(TM).expect("no tick snapshot");
    assert_eq!(nt.trade_count, 0.0);
    assert_eq!(nt.active_wallets, 0.0);
    assert_eq!(nt.rocket_rate, None);

    // fresh feed for basic traffic
    FactorAggregator::set_market_feed_enabled(&shared, false);
    FactorAggregator::set_market_feed_enabled(&shared, true);
    let mut fa = FactorAggregator::new_simple(cfg.clone(), Arc::clone(&shared));
    register_at(&mut fa, "a", TM - 1000.0, 1e9);
    register_at(&mut fa, "b", TM - 1000.0, 1e9);
    let ticks = [
        mk_tick("a", "buy", Some("Wa"), 1e-8, 0.3, 10.0, Some(10), TM + 1000.0, Some(1)),
        mk_tick("a", "buy", Some("Wb"), 1.2e-8, 0.5, 10.0, Some(11), TM + 2000.0, Some(1)),
        mk_tick("a", "sell", Some("Wa"), 0.9e-8, 0.2, 10.0, Some(12), TM + 3000.0, Some(1)),
        mk_tick("b", "buy", Some("Wc"), 1e-8, 0.6, 10.0, Some(13), TM + 4000.0, Some(1)),
    ];
    for t in &ticks {
        fa.process_tick(t, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    }
    let snap = fa.compute_market_snapshot(TM + 5000.0).expect("snap");
    assert_eq!(snap.newborn1h, 2.0);
    assert_eq!(snap.cohort_n, 0.0);
    assert_eq!(snap.trade_count, 4.0);
    assert_eq!(snap.active_wallets, 3.0);
    assert_eq!(snap.active_buyers, 3.0);
    assert_eq!(snap.active_sellers, 1.0);
    close(snap.flow_buy_bnb, 1.4);
    close(snap.flow_sell_bnb, 0.2);
    close(snap.total_bnb, 1.6);
    assert_eq!(snap.flow_bs_ratio, None);
    assert_eq!(snap.fed_age_ms, 4000.0);
    let f = build(&mut fa, "a", TM + 5000.0);
    close(num(&f, "marketBuyBnb10m"), 1.4);
    assert_eq!(num(&f, "marketActiveWallets10m"), 3.0);
    // same-minute memo frozen after new tick
    let extra = mk_tick("a", "buy", Some("Wd"), 1e-8, 9.0, 10.0, Some(14), TM + 6000.0, Some(1));
    fa.process_tick(&extra, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let frozen = fa.compute_market_snapshot(TM + 7000.0).unwrap();
    assert_eq!(frozen.trade_count, 4.0);
    close(frozen.flow_buy_bnb, 1.4);
    let next = fa.compute_market_snapshot(TM + MIN + 1000.0).unwrap();
    assert_eq!(next.trade_count, 5.0);
    close(next.flow_buy_bnb, 10.4);
    assert_eq!(next.active_wallets, 4.0);

    // cross instance shares singleton + snapshot memo
    let mut fa2 = FactorAggregator::new_simple(cfg.clone(), Arc::clone(&shared));
    register_at(&mut fa2, "c", TM + MIN + 1000.0, 1e9);
    let tc = mk_tick("c", "buy", Some("We"), 1e-8, 0.5, 10.0, Some(20), TM + MIN + 2000.0, Some(1));
    fa2.process_tick(&tc, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let snap_other = fa2.compute_market_snapshot(TM + MIN + 3000.0).unwrap();
    close(snap_other.flow_buy_bnb, 10.4);
    assert_eq!(fa2.get_market_registry_size(), 3);

    // defer + memo quirk (same-minute wallet backfill frozen)
    FactorAggregator::set_market_feed_enabled(&shared, false);
    FactorAggregator::set_market_feed_enabled(&shared, true);
    let mut fa = FactorAggregator::new_simple(cfg, Arc::clone(&shared));
    register_at(&mut fa, "z", TM - 11.0 * MIN, 1e9);
    let tz = mk_tick("z", "buy", Some("0xwallet"), 1e-8, 0.3, 30.0, Some(115), TM + 1000.0, Some(1));
    fa.process_tick(&tz, ProcessOptions { emit_factors: true, defer_wallet: true }).unwrap();
    fa.apply_wallet_tick(&tz, ProcessOptions { emit_factors: true, defer_wallet: false }).unwrap();
    let f = build(&mut fa, "z", TM + 2000.0);
    assert_eq!(num(&f, "marketActiveWallets10m"), 0.0);
    close(num(&f, "marketBuyBnb10m"), 0.3);
    assert_eq!(num(&f, "marketTradeCount10m"), 1.0);
    let f_next = build(&mut fa, "z", TM + MIN + 1000.0);
    assert_eq!(num(&f_next, "marketActiveWallets10m"), 1.0);

    // direct wallet mask vs defer; flow ring late/old minute behavior via on_tick;
    // negative mk -> TypeError; mk=0 quirk.
    FactorAggregator::set_market_feed_enabled(&shared, false);
    FactorAggregator::set_market_feed_enabled(&shared, true);
    let mut guard = shared.lock().unwrap();
    let err = market::on_tick(&mut guard, "x", -1.0, true, 0.1, 1e-8, true, Some("w"))
        .expect_err("negative mk must TypeError");
    assert_eq!(err.name(), "TypeError");
    assert_eq!(err.message(), "Cannot read properties of undefined (reading 'k')");
    market::on_tick(&mut guard, "x", 1000.0, true, 0.1, 1e-8, true, Some("w")).unwrap();
    drop(guard);
    let mk0 = fa.compute_market_snapshot(1000.0).unwrap();
    assert_eq!(mk0.minute_key, 0.0);
    assert_eq!(mk0.total_bnb, 0.0);
    assert_eq!(mk0.trade_count, 0.0);
    assert_eq!(mk0.active_wallets, 0.0);

    // NaN/Inf now snapshots
    FactorAggregator::set_market_feed_enabled(&shared, false);
    FactorAggregator::set_market_feed_enabled(&shared, true);
    let sn = fa.compute_market_snapshot(f64::NAN).unwrap();
    assert!(sn.minute_key.is_nan());
    let si = fa.compute_market_snapshot(f64::INFINITY).unwrap();
    assert_eq!(si.minute_key, f64::INFINITY);
    let sz = fa.compute_market_snapshot(0.0).unwrap();
    assert_eq!(sz.minute_key, 0.0);
}

#[test]
fn t4g_cls_tracks_with_peak_chain() {
    let mut fa = make_fa();
    register_at(&mut fa, "0xcls", T0, 1e9);
    let mk = |ts: f64, price: f64, bnb: f64, blk: i64, usd: Option<f64>| {
        let mut t = mk_tick("0xcls", "buy", Some("w"), price, bnb, 10.0, Some(blk), ts, Some(1));
        t.price_usd = usd;
        t
    };
    fa.process_tick(&mk(T0, 1e-8, 0.05, 100, Some(1.0)), ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let st = fa.get_token_state("0xcls").unwrap();
    assert_eq!(st._rel_highest_price_bnb, 1e-8);
    assert_eq!(st._rel_highest_at, T0);
    assert_eq!(st._rel_highest_price_usd, 1.0);
    assert_eq!(st._last_big_tick_at, Some(T0));
    assert_eq!(st._cls_ticks.len(), 1);
    // non-peak tick does not backfill USD
    fa.process_tick(&mk(T0 + 1000.0, 0.8e-8, 0.04, 101, Some(0.8)), ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let st = fa.get_token_state("0xcls").unwrap();
    assert_eq!(st._rel_highest_price_usd, 1.0);
    assert_eq!(st._rel_highest_at, T0);
    // afterFirst9s exact 9000 + peak/runningMin/beforeMin
    fa.process_tick(&mk(T0 + 8999.0, 0.9e-8, 0.04, 102, Some(0.0)), ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    assert_eq!(fa.get_token_state("0xcls").unwrap()._after_first9s_reliable_count, 0);
    fa.process_tick(&mk(T0 + 9000.0, 0.7e-8, 0.04, 103, Some(0.7)), ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let st = fa.get_token_state("0xcls").unwrap();
    assert_eq!(st._after_first9s_reliable_count, 1);
    close(st._after_first9s_peak_price_bnb, 0.7e-8);
    close(st._running_min_after_first9s_bnb, 0.7e-8);
    close(st._before_first9s_peak_min_bnb, 0.7e-8);
    // peakCutoff = min(now-60s, _relHighestAt=T0): old ticks from peak retained
    fa.process_tick(&mk(T0 + 70000.0, 0.7e-8, 0.04, 104, Some(0.7)), ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let st = fa.get_token_state("0xcls").unwrap();
    assert_eq!(st._cls_ticks.len(), 5, "peakCutoff keeps all ticks since peak");
    assert_eq!(st._cls_ticks[0].ts, T0);
    // missing USD on new peak -> 0; subsequent non-peak no backfill
    fa.process_tick(&mk(T0 + 71000.0, 2e-8, 0.04, 105, None), ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let st = fa.get_token_state("0xcls").unwrap();
    assert_eq!(st._rel_highest_price_bnb, 2e-8);
    assert_eq!(st._rel_highest_price_usd, 0.0);
    fa.process_tick(&mk(T0 + 72000.0, 1.5e-8, 0.04, 106, Some(5.0)), ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    assert_eq!(fa.get_token_state("0xcls").unwrap()._rel_highest_price_usd, 0.0);

    // _lastBigTickAt direct assignment (no max) + 1500 cap + maintain=false
    let mut fa = make_fa();
    register(&mut fa, "0xcap", 1e9);
    let arr: Vec<ClsTickJson> = (0..1502)
        .map(|i| ClsTickJson {
            ts: T0 + 50000.0 + i as f64,
            is_buy: true,
            bnb_amount: 0.01,
            price_bnb: 1e-8,
            block_number: Some(i),
        })
        .collect();
    let arr_val: Vec<Value> = arr
        .iter()
        .map(|x| {
            json!({
                "ts": x.ts, "isBuy": x.is_buy, "bnbAmount": x.bnb_amount,
                "priceBnb": x.price_bnb, "priceUsd": null, "blockNumber": x.block_number,
                "priceReliable": true
            })
        })
        .collect();
    fa.patch_state_encoded(
        "0xcap",
        &[
            ("_clsTicks".to_string(), Value::Array(arr_val)),
            ("_relHighestAt".to_string(), json!(0)),
        ],
    )
    .unwrap();
    {
        let st = fa.get_token_state_mut("0xcap").unwrap();
        cls_tracks::prune_cls_ticks(st, T0 + 100000.0, &FactorParams::default());
        assert_eq!(st._cls_ticks.len(), 1500);
        assert_eq!(st._cls_ticks[0].ts, T0 + 50002.0);
    }
    // maintainClassifierTracks=false skips writes but leaves T4c peak chain intact
    let off = FaConfig { maintain_classifier_tracks: false, ..Default::default() };
    let mut fa = make_fa_cfg(off);
    register_at(&mut fa, "0xoff", T0, 1e9);
    let t = mk(T0, 1e-8, 0.05, 100, Some(1.0));
    let mut t = t;
    t.token_address = "0xoff".into();
    fa.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let st = fa.get_token_state("0xoff").unwrap();
    assert!(st._cls_ticks.is_empty());
    assert_eq!(st._last_big_tick_at, None);
    assert_eq!(st._rel_highest_price_usd, 0.0);
    assert_eq!(st._rel_highest_price_bnb, 1e-8);
    assert_eq!(st._rel_highest_at, T0);
}

struct ClsTickJson {
    ts: f64,
    is_buy: bool,
    bnb_amount: f64,
    price_bnb: f64,
    block_number: Option<i64>,
}

#[test]
fn t4g_state_encode_patch_42_fields() {
    let mut fa = make_fa();
    register(&mut fa, "0xst", 1e9);
    let fields = vec![
        "_secVol", "_dipHighDeque", "_dipState", "_dipLastTriggerTs", "_shakeoutState",
        "_mmShapeBrokenSinceMs", "_mmShapeLastEvalMs", "_mmShapeStrictBrokenSinceMs",
        "_mmShapeStrictLastEvalMs", "_organicShapeLastMs", "_organicShapeLastEvalMs",
        "_eprHasPeak", "_eprPeakPrice", "_eprPeakAt", "_eprPeakSeq", "_eprPeakKey",
        "_eprPostPeakLow", "_eprPostPeakLowAt", "_eprRowSeq", "_eprCumBuy", "_eprCumSell",
        "_eprRelDeque", "_eprUpLegNetBnb", "_eprPendingWallet", "_eprPendingCount",
        "_eprWalletNet", "_eprWalletFirstBuyKey", "_eprWaveMembers", "_eprWaveBuyerCount",
        "_eprWaveStillLongCount", "_eprPendingHeap", "_clsTicks", "_relHighestPriceUsd",
        "_afterFirst9sPeakPriceBnb", "_runningMinAfterFirst9sBnb",
        "_beforeFirst9sPeakMinBnb", "_afterFirst9sReliableCount", "_lastBigTickAt",
        "_postPeakBuyBnb", "_postPeakBuyCnt", "_postPeakSmallBuyBnb08", "_postPeakSmallBuyCnt10",
    ];
    assert_eq!(fields.len(), 42);
    let fields_vec: Vec<String> = fields.iter().map(|s| s.to_string()).collect();
    let snap = fa.snapshot_state_encoded("0xst", Some(&fields_vec)).unwrap();
    let obj = snap.as_object().unwrap();
    assert_eq!(obj.len(), 42);
    assert_eq!(obj["_secVol"], json!([]));
    assert_eq!(obj["_dipState"], json!(null));
    assert_eq!(obj["_eprPeakKey"], json!(null));
    assert_eq!(obj["_eprWaveMembers"], json!({ "$jsSet": [] }));
    assert_eq!(obj["_eprPendingWallet"], json!({ "$jsMap": [] }));
    assert_eq!(
        obj["_runningMinAfterFirst9sBnb"],
        json!({ "$jsNumber": "Infinity" })
    );

    // patch roundtrip with -0, Infinity, maps/sets order, sparse secVol, heap order
    let patch = json!({
        "_secVol": [0.1, null, 0.3],
        "_dipHighDeque": [{"ts": T0, "price": 1e-8}, {"ts": T0 + 1000.0, "price": 2e-8}],
        "_dipState": {"trigTs": T0, "preHighPrice": 1e-8, "dropPct": -12.5, "troughPrice": 8e-9, "reboundPct": 1.5},
        "_dipLastTriggerTs": T0,
        "_shakeoutState": {"trigTs": T0, "preHighPrice": 1e-8, "reclaimedAt": null, "holdUntil": null, "lastPrice": 8e-9},
        "_mmShapeBrokenSinceMs": T0,
        "_mmShapeLastEvalMs": T0 + 1000.0,
        "_mmShapeStrictBrokenSinceMs": null,
        "_mmShapeStrictLastEvalMs": null,
        "_organicShapeLastMs": null,
        "_organicShapeLastEvalMs": T0,
        "_eprHasPeak": true,
        "_eprPeakPrice": 1e-8,
        "_eprPeakAt": T0,
        "_eprPeakSeq": 0,
        "_eprPeakKey": {"bn": 10, "li": 0, "ts": T0, "seq": 0},
        "_eprPostPeakLow": 8e-9,
        "_eprPostPeakLowAt": T0 + 1000.0,
        "_eprRowSeq": 2,
        "_eprCumBuy": 0.3,
        "_eprCumSell": 0.05,
        "_eprRelDeque": [{"ts": T0, "price": 1e-8, "seq": 0, "cumBuyBefore": 0, "cumSellBefore": 0, "key": {"bn": 10, "li": 0, "ts": T0, "seq": 0}}],
        "_eprUpLegNetBnb": {"$jsNumber": "-0"},
        "_eprPendingWallet": {"$jsMap": [["t|0x1|1", 1]]},
        "_eprPendingCount": 1,
        "_eprWalletNet": {"$jsMap": [["0xa", 100.0], ["0xb", -5.0]]},
        "_eprWalletFirstBuyKey": {"$jsMap": [["0xa", {"bn": 10, "li": 0, "ts": T0, "seq": 0}]]},
        "_eprWaveMembers": {"$jsSet": ["0xa", "0xb"]},
        "_eprWaveBuyerCount": 2,
        "_eprWaveStillLongCount": 1,
        "_eprPendingHeap": [{"w": "0xc", "key": {"bn": 12, "li": 0, "ts": T0 + 2000.0, "seq": 1}}],
        "_clsTicks": [{"ts": T0, "isBuy": true, "bnbAmount": 0.05, "priceBnb": 1e-8, "priceUsd": 1e-3, "blockNumber": 100, "priceReliable": true}],
        "_relHighestPriceUsd": 1e-3,
        "_afterFirst9sPeakPriceBnb": 2e-8,
        "_runningMinAfterFirst9sBnb": 8e-9,
        "_beforeFirst9sPeakMinBnb": 8e-9,
        "_afterFirst9sReliableCount": 3,
        "_lastBigTickAt": T0,
        "_postPeakBuyBnb": 0.259,
        "_postPeakBuyCnt": 3,
        "_postPeakSmallBuyBnb08": 0.079,
        "_postPeakSmallBuyCnt10": 2
    });
    let entries: Vec<(String, Value)> = patch
        .as_object()
        .unwrap()
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    fa.patch_state_encoded("0xst", &entries).unwrap();
    let snap2 = fa.snapshot_state_encoded("0xst", Some(&fields_vec)).unwrap();
    let o2 = snap2.as_object().unwrap();
    assert_eq!(o2["_secVol"], json!([0.1, null, 0.3]));
    assert_eq!(o2["_eprUpLegNetBnb"], json!({ "$jsNumber": "-0" }));
    assert_eq!(o2["_eprWaveMembers"], json!({ "$jsSet": ["0xa", "0xb"] }));
    assert_eq!(o2["_eprWalletNet"], json!({ "$jsMap": [["0xa", 100], ["0xb", -5]] }));
    assert_eq!(o2["_eprPendingWallet"], json!({ "$jsMap": [["t|0x1|1", 1]] }));
    assert_eq!(o2["_clsTicks"][0]["priceUsd"], json!(1e-3));
    let st = fa.get_token_state("0xst").unwrap();
    assert!(st._epr_up_leg_net_bnb.unwrap().is_sign_negative());
}

#[test]
fn t4g_slow_path_group_semantics() {
    // dip active + requested one key -> 5 real values; unrequested -> defaults.
    let mut fa = make_fa();
    register(&mut fa, "0xsp", 1e3);
    dip::update_dip_state(fa.get_token_state_mut("0xsp").unwrap(), T0, 100.0);
    dip::update_dip_state(fa.get_token_state_mut("0xsp").unwrap(), T0 + 1000.0, 86.0);
    let mut set = IndexSet::new();
    set.insert("dipActive".to_string());
    let f = fa.build_factor_map_with_needed("0xsp", T0 + 2000.0, Some(&set)).unwrap();
    assert_eq!(num(&f, "dipActive"), 1.0);
    close(num(&f, "dipTriggerDropPct"), -14.0);
    close(opt_num(&f, "dipPreHighMcap").unwrap(), 100000.0);
    assert_eq!(num(&f, "dipReboundPct"), 0.0);
    assert_eq!(num(&f, "shakeoutReclaim"), 0.0);
    let mut other = IndexSet::new();
    other.insert("tokenAgeSec".to_string());
    let f2 = fa.build_factor_map_with_needed("0xsp", T0 + 2000.0, Some(&other)).unwrap();
    assert_eq!(num(&f2, "dipActive"), 0.0);
    assert_eq!(opt_num(&f2, "dipPreHighMcap"), None);
    assert_eq!(f2.get("secSinceOrganicShape"), None, "sec absent on slow path");

    // EPR group all-or-nothing
    let mut fa = make_fa();
    register(&mut fa, "0xep", 1e9);
    let p0 = mk_tick("0xep", "buy", Some("0xa"), 1e-8, 0.1, 100.0, Some(1), T0, Some(1));
    let p1 = mk_tick("0xep", "buy", Some("0xa"), 8e-9, 0.05, 50.0, Some(2), T0 + 5000.0, Some(1));
    fa.process_tick(&p0, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    fa.process_tick(&p1, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let mut eset = IndexSet::new();
    eset.insert("upLegNetBnb".to_string());
    let f = fa.build_factor_map_with_needed("0xep", T0 + 5000.0, Some(&eset)).unwrap();
    assert_eq!(opt_num(&f, "postPeakLowAgeSec"), Some(0.0));
    assert_eq!(opt_num(&f, "reboundFromPostPeakLowPct"), Some(0.0));
    close(opt_num(&f, "maxDrawdownFromPeakPct").unwrap(), 20.0);
    close(opt_num(&f, "upLegNetBnb").unwrap(), 0.1);
    close(opt_num(&f, "waveBuyerStillLongPct").unwrap(), 100.0);
    let f_none = fa.build_factor_map_with_needed("0xep", T0 + 5000.0, Some(&other)).unwrap();
    for k in ["postPeakLowAgeSec", "reboundFromPostPeakLowPct", "maxDrawdownFromPeakPct", "upLegNetBnb", "waveBuyerStillLongPct"] {
        assert_eq!(f_none.get(k), Some(&FactorValue::Null), "unrequested EPR {} null", k);
    }

    // market group all-or-nothing + memo side effect; feed enabled no tick
    let shared = Arc::new(Mutex::new(SharedFaState::default()));
    let mut fa = FactorAggregator::new_simple(
        FaConfig {
            factor_params: FactorParams { market_min_cohort: 1.0, ..Default::default() },
            ..Default::default()
        },
        Arc::clone(&shared),
    );
    register_at(&mut fa, "0xm", T0 - 60000.0, 1e9);
    FactorAggregator::set_market_feed_enabled(&shared, true);
    let t = mk_tick("0xm", "buy", Some("0xw"), 1e-8, 0.3, 10.0, Some(10), T0, Some(1));
    fa.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let mut mset = IndexSet::new();
    mset.insert("marketNewbornCount1h".to_string());
    let f = fa.build_factor_map_with_needed("0xm", T0 + 1000.0, Some(&mset)).unwrap();
    assert_eq!(num(&f, "marketNewbornCount1h"), 1.0);
    close(num(&f, "marketBuyBnb10m"), 0.3);
    assert_eq!(num(&f, "marketTradeCount10m"), 1.0);
    let f_none = fa.build_factor_map_with_needed("0xm", T0 + 1000.0, Some(&other)).unwrap();
    for k in market::MARKET_SNAPSHOT_FACTOR_KEYS {
        assert_eq!(f_none.get(k), Some(&FactorValue::Null), "unrequested market {} null", k);
    }

    // organic request unions 12 deps and emits sec; without request absent.
    let mut fa = make_fa();
    register(&mut fa, "0xorg", 2e9);
    let mut oset = IndexSet::new();
    oset.insert("secSinceOrganicShape".to_string());
    let f = fa.build_factor_map_with_needed("0xorg", T0 + 9000.0, Some(&oset)).unwrap();
    assert_eq!(opt_num(&f, "secSinceOrganicShape"), None);
    let st = fa.get_token_state("0xorg").unwrap();
    assert_eq!(st._organic_shape_last_eval_ms, Some(T0 + 9000.0));
    for k in organic::ORGANIC_SHAPE_DEPENDENCY_KEYS {
        assert!(f.get(k).is_some(), "organic dep {} should materialize", k);
    }
    let f_none = fa.build_factor_map_with_needed("0xorg", T0 + 10000.0, Some(&other)).unwrap();
    assert_eq!(f_none.get("secSinceOrganicShape"), None);

    // postPeakLiqPct single gate; postPeakBuy 3 unconditional; mmShape slow read-only
    let mut fa = make_fa();
    register(&mut fa, "0xsp2", 1e9);
    let f = fa.build_factor_map_with_needed("0xsp2", T0 + 1000.0, Some(&other)).unwrap();
    assert_eq!(f.get("postPeakLiqPct"), Some(&FactorValue::Null));
    assert_eq!(num(&f, "postPeakBuyBnb"), 0.0);
    assert_eq!(opt_num(&f, "postPeakSmallBuyShareBnbPct"), None);
    assert_eq!(num(&f, "mmShapeBrokenSec"), 0.0);
    assert_eq!(fa.get_token_state("0xsp2").unwrap()._mm_shape_last_eval_ms, None);
}

fn factor_map_from_json(v: &Value) -> FactorMap {
    let mut out = FactorMap::new();
    if let Some(obj) = v.as_object() {
        for (k, val) in obj {
            let fv = decode_factor_value(val);
            out.fields.insert(k.clone().into(), fv);
        }
    }
    out
}

fn decode_factor_value(v: &Value) -> FactorValue {
    match v {
        Value::Number(n) => FactorValue::Number(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => FactorValue::StrOwned(s.clone()),
        Value::Null => FactorValue::Null,
        Value::Object(m) if m.len() == 1 && m.contains_key("$jsNumber") => {
            let x = match m.get("$jsNumber").and_then(|x| x.as_str()) {
                Some("NaN") => f64::NAN,
                Some("Infinity") => f64::INFINITY,
                Some("-Infinity") => f64::NEG_INFINITY,
                Some("-0") => -0.0,
                Some(other) => jsnum::string_to_number(other),
                None => f64::NAN,
            };
            FactorValue::Number(x)
        }
        Value::Object(m) if m.len() == 1 && m.contains_key("$jsUndefined") => {
            FactorValue::Undefined
        }
        _ => FactorValue::Null,
    }
}

#[test]
fn t4g_epr_pure_pending_and_heap_edge() {
    // postPeakLowAgeSec clamp 0 and no-new-tick as-of
    let mut fa = make_fa();
    register(&mut fa, "0xpa", 1e9);
    let t0 = mk_tick("0xpa", "buy", Some("0xa"), 1e-8, 0.1, 100.0, Some(1), T0, Some(1));
    fa.process_tick(&t0, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let t1 = mk_tick("0xpa", "buy", Some("0xa"), 0.8e-8, 0.05, 50.0, Some(2), T0 + 2000.0, Some(1));
    fa.process_tick(&t1, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let st = fa.get_token_state("0xpa").unwrap();
    assert_eq!(epr::early_pullback_hold_factors(st, T0 + 2000.0).post_peak_low_age_sec, Some(0.0));
    assert_eq!(epr::early_pullback_hold_factors(st, T0 + 2750.0).post_peak_low_age_sec, Some(0.75));
    assert_eq!(epr::early_pullback_hold_factors(st, T0 + 1999.0).post_peak_low_age_sec, Some(0.0));
    let nan = epr::early_pullback_hold_factors(st, f64::NAN);
    assert!(nan.post_peak_low_age_sec.unwrap().is_nan());
    let inf = epr::early_pullback_hold_factors(st, f64::INFINITY);
    assert_eq!(inf.post_peak_low_age_sec, Some(f64::INFINITY));

    // 180s deque exact boundary + equal lowest keeps latest
    let mut fa = make_fa();
    register(&mut fa, "0x180", 1e9);
    for (dt, price, bnb, blk) in [(0.0, 1e-8, 0.1, 300), (180000.0, 0.9e-8, 0.2, 301), (180001.0, 1.1e-8, 0.3, 302)] {
        let t = mk_tick("0x180", "buy", Some("0xa"), price, bnb, 10.0, Some(blk), T0 + dt, Some(1));
        fa.process_tick(&t, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    }
    let st = fa.get_token_state("0x180").unwrap();
    // At ts T0+180000 deque kept T0 (diff exactly 180000 not <); at +180001 T0 popped.
    assert_eq!(st._epr_rel_deque.len(), 2);
    assert_eq!(st._epr_rel_deque[0].ts, T0 + 180000.0);
    assert_eq!(st._epr_rel_deque[1].ts, T0 + 180001.0);

    // outlier row walletNet excluded; row price_outlier:false engine-rejected row
    let mut fa = make_fa();
    register(&mut fa, "0xro", 1e9);
    let t0 = mk_tick("0xro", "buy", Some("0xa"), 1e-8, 0.1, 100.0, Some(1), T0, Some(1));
    fa.process_tick(&t0, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let mut out = mk_tick("0xro", "buy", Some("0xb"), 1e-8, 0.5, 500.0, Some(2), T0 + 1000.0, Some(1));
    out.price_outlier = Some(true);
    fa.process_tick(&out, ProcessOptions { emit_factors: false, defer_wallet: false }).unwrap();
    let st = fa.get_token_state("0xro").unwrap();
    assert!(!st._epr_wallet_net.contains_key("0xb"));
    assert_eq!(st._epr_row_seq, 1);
}
