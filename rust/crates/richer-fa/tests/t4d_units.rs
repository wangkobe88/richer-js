//! Focused M1-T4d unit tests: 75 keys / empty defaults / neededKeys shared
//! gates / roster loaders / dump / smart / famous / inflow / sweep / TimeMs
//! decimals / flexFallSwingPct strict-number fallback.

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::{Arc, Mutex};

use indexmap::{IndexMap, IndexSet};
use richer_core::jsnum;
use richer_fa::config::FactorParams;
use richer_fa::dump::{dump_better, dump_qual_of, dump_scan, dump_touch};
use richer_fa::famous::{
    count_famous_near_launch_buy, note_famous_flow, note_famous_lifetime_buy,
    note_follow_crowd, note_smart_flow, note_smart_lifetime_buy, smart_sell_window_bnb,
};
use richer_fa::inflow::{is_inflow_wallet, note_smart_inflow, smart_inflow_ready};
use richer_fa::rosters::{
    load_copy_wallet_roster, load_famous_behavior_groups, load_famous_copy_wallets,
    load_sybil_clusters, paginate_wallet_rows, parse_famous_behavior_section_full,
    wallet_rows_to_set, RosterDbError, RosterStub, WalletRosterDb, WalletRosterQuery,
    WalletRosterRow,
};
use richer_fa::smart::{note_smart_position, smart_big_pos_read, smart_pos_replay, smart_pos_step};
use richer_fa::concentration::{max_block_buy_circ_pct, sweep_block_stats, sybil_stats};
use richer_fa::state::TokenState;
use richer_fa::types::{
    DumpBest, DumpSell, FaTick, FactorValue, JsKey, ProcessOptions, SmartPosEv,
    SmartPosPeak, SmartPosState, TokenInfo, WalletDumpRec, GRADUAL_KEYS, T4A_KEYS, T4B_KEYS,
    T4C_KEYS, T4D_KEYS,
};
use richer_fa::shared::SharedFaState;
use richer_fa::trend_cognition::flex_fall_leg_factors;
use richer_fa::{FaConfig, FactorAggregator, FactorMap};
use serde_json::{json, Value};

fn make_fa(cfg: FaConfig) -> FactorAggregator {
    FactorAggregator::new_simple(cfg, Arc::new(Mutex::new(SharedFaState::default())))
}

fn register(fa: &mut FactorAggregator, token: &str, t0: f64) {
    fa.register_token(
        token,
        &TokenInfo {
            created_at_ms: Some(t0),
            total_supply: Some(1_000_000_000.0),
            platform: Some("fourmeme".to_string()),
            ..Default::default()
        },
        t0,
    );
}

fn sha256_hex(data: &[u8]) -> String {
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

fn num(f: &FactorMap, key: &str) -> f64 {
    match f.get(key) {
        Some(FactorValue::Number(x)) => *x,
        other => panic!("{} expected number, got {:?}", key, other),
    }
}

#[test]
fn t4d_keys_hash_empty_defaults_and_probe() {
    assert_eq!(T4D_KEYS.len(), 75);
    let mut sorted = T4D_KEYS.to_vec();
    sorted.sort();
    assert_eq!(
        sha256_hex(sorted.join("\n").as_bytes()),
        "5d975f90de513a000ca92c94e39ace191b724db36e50a43264a7475356d462dc"
    );

    let mut fa = make_fa(FaConfig::default());
    let probe = fa.get_factor_keys(1_700_000_000_000.0);
    assert_eq!(probe.len(), 423);
    for k in T4A_KEYS
        .iter()
        .chain(T4B_KEYS.iter())
        .chain(T4C_KEYS.iter())
        .chain(T4D_KEYS.iter())
    {
        assert!(probe.contains(*k), "probe missing {}", k);
    }
    for k in GRADUAL_KEYS {
        assert!(probe.contains(k), "probe missing gradual {}", k);
    }

    register(&mut fa, "0xempty", 1_700_000_000_000.0);
    let f = fa
        .build_factor_map("0xempty", 1_700_000_060_000.0)
        .expect("empty state factors");
    assert_eq!(f.len(), 400);
    let zero_keys = [
        "top1HolderCircPct", "top1HolderSupplyPct", "top2HolderCircPct",
        "top2HolderSupplyPct", "top3HolderShare", "top5HolderShare",
        "maxBlockBuyCircPct", "maxBlockBuyWallets", "bigHolderPresent", "bigHolderShare",
        "bigHolderTotal", "counterpartyOverlapRate", "counterpartyOverlapVolume",
        "smartBotCount", "gmgnUserPct", "famousBuySharePct", "famousCopyWalletCircPct",
        "famousCopyWalletSupplyPct", "famousEarlyBuySharePct", "famousFollowSlotMaxWallets",
        "famousHoldSharePct", "famousLifetimeBuyBnb", "famousLifetimeBuyN",
        "famousParticipantWallets", "recentFamousSellBnb", "famousHolderBuyBnb",
        "famousHolderBuyN", "famousHolderHoldSharePct", "famousPartialBuyBnb",
        "famousPartialBuyN", "famousPartialHoldSharePct", "famousScalperBuyBnb",
        "famousScalperBuyN", "famousScalperHoldSharePct", "famousSwingBuyBnb",
        "famousSwingBuyN", "famousSwingHoldSharePct", "smartBigPosWallets",
        "smartCopyWalletCircPct", "smartLifetimeBuyN", "recentSmartSellBnb",
        "notoriousWalletCircPct", "notoriousWalletSupplyPct", "cheatCrewBuyBnb",
        "cheatCrewWallets", "sybilClusterHolderCircPct", "buyVolumeBnbExSybil",
        "devHoldSupplyPct", "devSelfBuySupplyPct", "dumpingBuyerMaxBuyBnb",
        "machineNetBuy180", "smartInflowReady", "gmgnEntryChecked", "bigBuyersCount",
        "bigBuyersHeldDust",
    ];
    let null_keys = [
        "postSweepMedBlockBuyBnb", "sniperHolderShare", "gmgnProfiledBuyerPct",
        "maxCopyWalletHolderCircPct", "famousSellPendingSec", "sinceLastFamousAnyBuySec",
        "sinceLastFamousBigBuySec", "famousHolderSinceBuySec", "famousPartialSinceBuySec",
        "famousScalperSinceBuySec", "famousSwingSinceBuySec", "smartBigPosRemainPct",
        "sinceLastSmartAnyBuySec", "sinceLastSmartBigBuySec", "dumpingBuyerLastSellSec",
        "firstBigBuyerHoldPct", "gmgnEntryPresent", "gmgnEntryRenownedWallets",
        "gmgnEntrySmartWallets", "gmgnEntryWhaleWallets",
    ];
    assert_eq!(zero_keys.len(), 55);
    assert_eq!(null_keys.len(), 20);
    let mut zero_seen = 0;
    let mut null_seen = 0;
    for k in T4D_KEYS {
        match f.get(k) {
            Some(FactorValue::Number(v)) => {
                assert_eq!(*v, 0.0, "unexpected nonzero default {}", k);
                assert!(zero_keys.contains(&k), "unexpected zero key {}", k);
                zero_seen += 1;
            }
            Some(FactorValue::Null) => {
                assert!(null_keys.contains(&k), "unexpected null key {}", k);
                null_seen += 1;
            }
            other => panic!("unexpected default for {}: {:?}", k, other),
        }
    }
    assert_eq!(zero_seen, 55);
    assert_eq!(null_seen, 20);
}

#[test]
fn flex_fall_swing_pct_strict_number_fallback() {
    let bad_inputs = [
        json!("12"),
        json!(true),
        json!([1]),
        Value::Null,
        json!(0),
        json!(-1),
        json!({"$jsNumber": "NaN"}),
        json!({"$jsNumber": "Infinity"}),
    ];
    for input in bad_inputs {
        let cfg = FaConfig::from_json(&json!({
            "fourmemeWs": { "factorParams": { "flexFallSwingPct": input } }
        }));
        assert_eq!(
            cfg.factor_params.flex_fall_swing_pct, 8.0,
            "non-number/invalid input {:?} must fall back to 8",
            input
        );
    }
    let cfg = FaConfig::from_json(&json!({
        "fourmemeWs": { "factorParams": { "flexFallSwingPct": 12 } }
    }));
    assert_eq!(cfg.factor_params.flex_fall_swing_pct, 12.0);
    let absent = FaConfig::from_json(&json!({ "fourmemeWs": { "factorParams": {} } }));
    assert_eq!(absent.factor_params.flex_fall_swing_pct, 8.0);

    // Behavioral check in trend_cognition: string "12" falls back to 8.
    let mut fa = make_fa(FaConfig::from_json(&json!({
        "fourmemeWs": { "factorParams": { "flexFallSwingPct": "12" } }
    })));
    register(&mut fa, "0xflex", 1_700_000_000_000.0);
    let trend = vec![
        json!({"ts": 1_700_000_000_000i64, "price": 5e-9, "blk": 99}),
        json!({"ts": 1_700_000_001_000i64, "price": 1e-8, "blk": 100}),
        json!({"ts": 1_700_000_002_000i64, "price": 2e-8, "blk": 102}),
        json!({"ts": 1_700_000_010_000i64, "price": 1e-8, "blk": 110}),
        json!({"ts": 1_700_000_014_000i64, "price": 9.8e-9, "blk": 114}),
    ];
    fa.patch_state_encoded(
        "0xflex",
        &[
            ("_relPriceTrend".to_string(), Value::Array(trend)),
            ("_relPriceTrendLastPruned".to_string(), Value::Null),
        ],
    )
    .expect("patch trend");
    let fp = FaConfig::from_json(&json!({
        "fourmemeWs": { "factorParams": { "flexFallSwingPct": "12" } }
    }))
    .factor_params;
    let state = fa.get_token_state("0xflex").expect("state");
    let out = flex_fall_leg_factors(state, 1_700_000_014_000.0, &fp);
    assert_eq!(out.fall_leg_sec_flex, Some(12.0));
    assert_eq!(out.fall_leg_depth_pct_flex, Some(51.0));
}

#[test]
fn t4d_needed_keys_shared_gates_and_gmgn_entry_undefined() {
    let mut fa = make_fa(FaConfig::default());
    register(&mut fa, "0xt", 1_700_000_000_000.0);
    fa.patch_state_encoded(
        "0xt",
        &[
            (
                "_walletNetTokens".to_string(),
                json!({"$jsMap": [["0xa", 10_000_000], ["0xb", -5_000_000]]}),
            ),
            ("_circTokens".to_string(), json!(5_000_000)),
        ],
    )
    .expect("patch wallet net");

    let full = fa
        .build_factor_map("0xt", 1_700_000_060_000.0)
        .expect("full");
    assert_eq!(num(&full, "top1HolderCircPct"), 100.0);
    assert_eq!(num(&full, "top1HolderSupplyPct"), 1.0);

    let age: IndexSet<String> = ["age".to_string()].into_iter().collect();
    let only_age = fa
        .build_factor_map_with_needed("0xt", 1_700_000_060_000.0, Some(&age))
        .expect("needed age");
    assert_eq!(num(&only_age, "top1HolderCircPct"), 0.0);
    assert_eq!(num(&only_age, "top1HolderSupplyPct"), 0.0);
    assert_eq!(only_age.len(), 378);

    let supply: IndexSet<String> = ["top1HolderSupplyPct".to_string()].into_iter().collect();
    let only_supply = fa
        .build_factor_map_with_needed("0xt", 1_700_000_060_000.0, Some(&supply))
        .expect("needed supply");
    assert_eq!(num(&only_supply, "top1HolderSupplyPct"), 1.0);
    // top1HolderSupplyPct is not in the circDen gate -> uncapped circDen=5M
    // -> top1HolderCircPct leaks as 200 (spec §5.5 B3).
    assert_eq!(num(&only_supply, "top1HolderCircPct"), 200.0);

    // gmgnEntry single-owner projection + {} snapshot -> Undefined counters.
    assert!(fa.set_gmgn_entry_factors(Some("0xt"), json!({})));
    fa.patch_state_encoded("0xt", &[("tokenAddress".to_string(), json!("0xt"))])
        .expect("patch addr");
    let f = fa
        .build_factor_map("0xt", 1_700_000_060_000.0)
        .expect("gmgn entry build");
    assert_eq!(num(&f, "gmgnEntryChecked"), 1.0);
    assert!(matches!(f.get("gmgnEntryPresent"), Some(FactorValue::Null)));
    assert!(matches!(f.get("gmgnEntrySmartWallets"), Some(FactorValue::Undefined)));
    assert!(matches!(f.get("gmgnEntryWhaleWallets"), Some(FactorValue::Undefined)));
    assert!(matches!(f.get("gmgnEntryRenownedWallets"), Some(FactorValue::Undefined)));
    assert!(fa.clear_gmgn_entry_factors(Some("0xt")));
    assert!(!fa.clear_gmgn_entry_factors(Some("0xt")));
    let cleared = fa
        .build_factor_map("0xt", 1_700_000_060_000.0)
        .expect("cleared build");
    assert_eq!(num(&cleared, "gmgnEntryChecked"), 0.0);
}

#[test]
fn t4d_time_ms_decimals_state_and_event() {
    let mut fa = make_fa(FaConfig::default());
    register(&mut fa, "0xts", 1_700_000_000_000.0);
    let tick_json = json!({
        "token_address": "0xts",
        "trade_type": "buy",
        "trader_address": "0xtrader",
        "sender_address": "0xbuyer",
        "price_bnb": 1e-6,
        "price_usd": 0.0006,
        "bnb_amount": 0.0123,
        "token_amount": 12345,
        "offers": 0,
        "funds_bnb": 0,
        "block_number": 7,
        "timestamp": 1700000000123.5,
        "tx_hash": "0xts_tx",
        "log_index": 2
    });
    let tick = FaTick::from_json(&tick_json);
    let res = fa
        .process_tick(
            &tick,
            ProcessOptions { emit_factors: true, defer_wallet: false },
        ).expect("tick")
        .expect("tick");
    assert!(res.factors.is_some());
    let events = fa.drain_events();
    assert_eq!(events.len(), 1);
    let ev_json = events[0].tick.to_json();
    assert_eq!(
        ev_json.get("timestamp").and_then(|v| v.as_f64()),
        Some(1_700_000_000_123.5)
    );
    let state = fa.get_token_state("0xts").expect("state");
    assert_eq!(state._slow_dev_buy_ring[0].ts, 1_700_000_000_123.5);
    assert_eq!(state._wallet_events[0].ts, 1_700_000_000_123.5);
    assert_eq!(
        state._wallet_first_seen_ts.get("0xbuyer").copied(),
        Some(1_700_000_000_123.5)
    );
    assert!(state._even_buy_buckets.contains_key("0.0123"));

    // Fractional dump timestamps + state snapshot encode (f64, no truncation).
    {
        let st = fa.get_token_state_mut("0xts").expect("state mut");
        st._wallet_dump.insert(
            "0xw2".to_string(),
            WalletDumpRec {
                mb: 1.5,
                ms: 3.0,
                s1: Some(DumpSell { seq: 4.0, ts: 1_700_000_000_456.25 }),
                s2: Some(DumpSell { seq: 5.0, ts: 1_700_000_000_456.75 }),
            },
        );
    }
    let snap = fa
        .snapshot_state_encoded("0xts", Some(&["_walletDump".to_string()]))
        .expect("snap");
    let entries = snap["_walletDump"]["$jsMap"].as_array().expect("dump map");
    let dump_entry = entries
        .iter()
        .find(|e| e[0] == json!("0xw2"))
        .map(|e| &e[1])
        .expect("0xw2 dump entry");
    assert_eq!(
        dump_entry["s1"]["ts"].as_f64(),
        Some(1_700_000_000_456.25)
    );
    assert_eq!(
        dump_entry["s2"]["ts"].as_f64(),
        Some(1_700_000_000_456.75)
    );

    // Patched decimal timestamps survive encode roundtrip.
    fa.patch_state_encoded(
        "0xts",
        &[(
            "_famousBigBuyLastAt".to_string(),
            json!(1_700_000_000_123.5),
        )],
    )
    .expect("patch decimal");
    let snap2 = fa
        .snapshot_state_encoded(
            "0xts",
            Some(&["_famousBigBuyLastAt".to_string()]),
        )
        .expect("snap2");
    assert_eq!(
        snap2["_famousBigBuyLastAt"].as_f64(),
        Some(1_700_000_000_123.5)
    );
}

#[test]
fn t4d_inflow_arena_shared_and_numeric_keys() {
    let mut fa = make_fa(FaConfig::default());
    register(&mut fa, "0xir", 1_700_000_000_000.0);
    let fp = FactorParams::default();
    {
        let st = fa.get_token_state_mut("0xir").expect("state mut");
        let bn = JsKey::Str("0xa".to_string());
        let w1 = JsKey::Num(1.0);
        let w2 = JsKey::Num(2.0);
        note_smart_inflow(
            st, &w1, 1e-9, 0.1, 100.0, 1_700_000_001_000.5, Some(&bn), true, &fp,
        );
        note_smart_inflow(
            st, &w2, 1e-9, 0.1, 100.0, 1_700_000_001_050.5, Some(&bn), true, &fp,
        );
        assert_eq!(st._inflow_entity_pool.len(), 1, "mirror merges into one shared entity");
        assert_eq!(st._inflow_entities.get(&w1), Some(&0usize));
        assert_eq!(st._inflow_entities.get(&w2), Some(&0usize));
        assert_eq!(st._inflow_entity_pool[0].amt, 0.2);
        assert_eq!(st._inflow_entity_pool[0].blk, bn);
        let w3 = JsKey::Str("0xw3".to_string());
        let bn2 = JsKey::Num(11.0);
        note_smart_inflow(
            st, &w3, 1.001e-9, 0.1, 100.0, 1_700_000_002_000.5, Some(&bn2), true, &fp,
        );
        let bn3 = JsKey::Num(12.0);
        let w4 = JsKey::Str("0xw4".to_string());
        note_smart_inflow(
            st, &w4, 1.002e-9, 0.1, 100.0, 1_700_000_003_000.5, Some(&bn3), true, &fp,
        );
        assert_eq!(st._inflow_event_at, Some(1_700_000_003_000.5));
        assert_eq!(smart_inflow_ready(st, 1_700_000_003_000.5 + 60_000.0, &fp), 1.0);
        assert_eq!(smart_inflow_ready(st, 1_700_000_003_000.5 + 60_000.1, &fp), 0.0);
        // Sell decrements shared entity via either member key.
        note_smart_inflow(
            st, &w2, 1e-9, 0.0, 40.0, 1_700_000_003_100.0, Some(&bn2), false, &fp,
        );
        assert_eq!(st._inflow_entity_pool[0].sold_tok, 40.0);
    }
    let snap = fa
        .snapshot_state_encoded("0xir", Some(&["_inflowEntities".to_string()]))
        .expect("snap");
    let entries = snap["_inflowEntities"]["$jsMap"].as_array().expect("map");
    assert_eq!(entries.len(), 4);
    // Numeric keys preserved, string blk preserved, fractional ts preserved;
    // shared fields duplicated per key in snapshot (JS object encoding).
    assert_eq!(entries[0][0], json!(1));
    assert_eq!(entries[1][0], json!(2));
    assert_eq!(entries[0][1]["blk"], json!("0xa"));
    assert_eq!(entries[0][1]["ts"].as_f64(), Some(1_700_000_001_000.5));
    assert_eq!(entries[1][1]["amt"], entries[0][1]["amt"]);
    assert_eq!(entries[0][1]["boughtTok"], entries[1][1]["boughtTok"]);
}

#[test]
fn t4d_dump_scan_touch_tiebreak_and_qual() {
    let mut state = TokenState::new("0xd".to_string(), 1_700_000_000_000.0);
    let rec = |mb: f64, s1: f64, s2: f64| WalletDumpRec {
        mb,
        ms: 0.0,
        s1: Some(DumpSell { seq: s1, ts: 1_700_000_000_100.5 }),
        s2: Some(DumpSell { seq: s2, ts: 1_700_000_000_200.5 }),
    };
    state._wallet_dump.insert("0xw2".to_string(), rec(4.0, 2.0, 1.0));
    state._wallet_dump.insert("0xw1".to_string(), rec(4.0, 2.0, 1.0));
    state._wallet_dump.insert("0xw3".to_string(), rec(0.0, 2.0, 1.0));
    let best = dump_scan(&state).expect("best");
    assert_eq!(best.wallet, "0xw1", "tie mb -> ascending wallet address");
    assert_eq!(best.mb, 4.0);
    assert_eq!(best.last_sell_ts, 1_700_000_000_100.5);
    // qual requires s1/s2 seq > ms.
    let mut bad_ms = rec(4.0, 2.0, 1.0);
    bad_ms.ms = 2.0;
    assert!(dump_qual_of(Some(&bad_ms)).is_none());
    assert!(dump_qual_of(None).is_none());
    // touch maintains best: insert a new better wallet then refresh.
    state._wallet_dump.insert("0xw9".to_string(), rec(5.0, 9.0, 9.0));
    dump_touch(&mut state, "0xw9");
    assert_eq!(state._dump_best.as_ref().map(|b| b.wallet.as_str()), Some("0xw9"));
    state._wallet_dump.insert("0xw9".to_string(), rec(0.0, 9.0, 9.0));
    dump_touch(&mut state, "0xw9");
    assert_eq!(state._dump_best.as_ref().map(|b| b.wallet.as_str()), Some("0xw1"));
    let q = dump_qual_of(state._wallet_dump.get("0xw1")).expect("q");
    assert!(dump_better(&q, "0xw0", Some(&best)));
    assert!(!dump_better(&q, "0xw1", Some(&best)));
    assert!(!dump_better(&q, "0xw2", Some(&best)));
    let b2 = DumpBest { wallet: "0xw1".to_string(), mb: 3.0, last_sell_ts: 0.0 };
    assert!(dump_better(&q, "0xw9", Some(&b2)));
}

#[test]
fn t4d_sweep_and_max_block_buy_circ() {
    let mut wb: IndexMap<i64, IndexSet<String>> = IndexMap::new();
    wb.insert(10, ["a", "b"].into_iter().map(String::from).collect());
    wb.insert(20, ["c", "d"].into_iter().map(String::from).collect());
    wb.insert(30, ["e", "f"].into_iter().map(String::from).collect());
    let bb: IndexMap<i64, f64> =
        [(10, 5.0), (20, 7.0), (30, 7.0)].into_iter().collect();
    let st = sweep_block_stats(&wb, &bb);
    assert_eq!(st.max_wallets, 2);
    assert_eq!(st.sweep_blk, Some(20), "tie wallets -> higher bnb, tie bnb -> lower block");
    assert_eq!(st.post_blk_n, 1);
    assert_eq!(st.med_post_buy_bnb, Some(7.0));

    let mut bb2: IndexMap<i64, f64> =
        [(1, 1.0), (2, 0.00015), (3, 0.12345)].into_iter().collect();
    let mut wb2: IndexMap<i64, IndexSet<String>> = IndexMap::new();
    wb2.insert(1, ["a", "b"].into_iter().map(String::from).collect());
    let st2 = sweep_block_stats(&wb2, &bb2);
    assert_eq!(st2.post_blk_n, 2);
    assert_eq!(st2.med_post_buy_bnb, Some(0.1235));
    bb2.insert(2, -0.5);
    let st3 = sweep_block_stats(&IndexMap::new(), &IndexMap::new());
    assert_eq!(st3.max_wallets, 0);
    assert_eq!(st3.sweep_blk, None);
    assert_eq!(st3.med_post_buy_bnb, None);

    let mut state = TokenState::new("0xp".to_string(), 1_700_000_000_000.0);
    state._wallet_net_tokens.insert("a".to_string(), 10_000_000.0);
    let set: IndexSet<String> = ["a"].into_iter().map(String::from).collect();
    state._max_buy_block_wallets = Some(Rc::new(RefCell::new(set)));
    assert_eq!(max_block_buy_circ_pct(&state, 100_000_000.0), 10.0);
    assert_eq!(max_block_buy_circ_pct(&state, 0.0), 0.0);
    // Empty wallet set quirk: max block with no wallet -> 0.
    state._max_buy_block_wallets = Some(Rc::new(RefCell::new(IndexSet::new())));
    assert_eq!(max_block_buy_circ_pct(&state, 100_000_000.0), 0.0);
    state._max_buy_block_wallets = None;
    assert_eq!(max_block_buy_circ_pct(&state, 100_000_000.0), 0.0);
    state._wallet_net_tokens.insert("a".to_string(), 87_654_322.0);
    state._max_buy_block_wallets = Some(Rc::new(RefCell::new(
        ["a"].into_iter().map(String::from).collect(),
    )));
    assert_eq!(max_block_buy_circ_pct(&state, 100_000_000.0), 87.7);

    // sybil shared stats active flag.
    let mut shared = SharedFaState::default();
    shared.set_sybil_clusters_for_test(Some(vec!["0xA".to_string()]));
    state._wallet_net_tokens.insert("0xA".to_string(), 1000.0);
    state._buyer_volume.insert("0xa".to_string(), 0.3);
    let off = sybil_stats(&state, &shared, false);
    assert!(!off.active);
    let on = sybil_stats(&state, &shared, true);
    assert!(on.active);
    assert_eq!(on.cluster_holder_n, 1);
    assert_eq!(on.cluster_buy_bnb, 0.3);
}

#[test]
fn t4d_smart_position_compaction_and_big_pos() {
    let mut state = TokenState::new("0xs".to_string(), 1_700_000_000_000.0);
    let fp = FactorParams::default();
    for i in 1..=400 {
        note_smart_position(
            &mut state,
            "0xSM",
            true,
            1.0,
            1.0,
            i as f64,
        );
    }
    let p = state._smart_pos_peak.get("0xsm").expect("lowercase key");
    assert_eq!(p.evs.len(), 142, "events compacted keeping 128 tail + post-compact arrivals");
    assert_eq!(p.base.net, 258.0);
    assert_eq!(p.cur.net, 400.0);
    assert_eq!(p.last_seq, 400.0);
    // Out-of-order seq triggers sort+replay; final result is order independent.
    let mut c = SmartPosState::default();
    let evs = vec![
        SmartPosEv { s: 2.0, d: -4.0, t: 0.0, b: 0.0 },
        SmartPosEv { s: 1.0, d: 10.0, t: 10.0, b: 1.0 },
    ];
    smart_pos_step(&mut c, &evs, 0, 2);
    assert_eq!(c.net, 6.0);
    assert_eq!(c.pk, 6.0);
    assert!((c.pc - 0.6).abs() < 1e-12);
    let mut peak = SmartPosPeak {
        base: SmartPosState::default(),
        cur: SmartPosState::default(),
        evs,
        last_seq: 2.0,
    };
    smart_pos_replay(&mut peak);
    assert_eq!(peak.cur.net, 6.0);
    assert!((peak.cur.pc - 0.6).abs() < 1e-12);

    // smartBigPos read gate + remain pct rounding.
    let mut shared = SharedFaState::default();
    shared.set_smart_money_wallets_for_test(Some(vec!["0xsm".to_string()]));
    state._smart_pos_peak.clear();
    state._smart_pos_peak.insert(
        "0xsm".to_string(),
        SmartPosPeak {
            base: SmartPosState::default(),
            cur: SmartPosState {
                net: 300.0,
                pk: 1000.0,
                pc: 0.1,
                bt: 1000.0,
                bb: 0.1,
            },
            evs: Vec::new(),
            last_seq: 1.0,
        },
    );
    let bp = smart_big_pos_read(&state, &fp, &shared);
    assert_eq!(bp.wallets, 1);
    assert_eq!(bp.remain_pct, Some(30.0));
    let inactive = smart_big_pos_read(&state, &fp, &SharedFaState::default());
    assert_eq!(inactive.wallets, 0);
    assert_eq!(inactive.remain_pct, None);
}

#[test]
fn t4d_famous_and_smart_flow_helpers() {
    let mut shared = SharedFaState::default();
    shared.set_famous_copy_wallets_for_test(Some(vec![
        "0xab".to_string(),
        "0xcd".to_string(),
    ]));
    shared.set_notorious_wallets_for_test(Some(vec!["0xcd".to_string()]));
    shared.set_famous_behavior_groups_for_test(Some(vec![
        ("0xab".to_string(), "swing".to_string()),
        ("0xcd".to_string(), "scalper".to_string()),
    ]));
    shared.set_smart_money_wallets_for_test(Some(vec!["0xsm".to_string()]));
    let fp = FactorParams::default();
    let mut state = TokenState::new("0xf".to_string(), 1_700_000_000_000.0);

    note_famous_lifetime_buy(
        &mut state,
        "0xAB",
        0.3,
        Some(1_700_000_000_123.5),
        &shared,
    );
    note_famous_lifetime_buy(&mut state, "0xAb", 0.4, None, &shared);
    assert!((state._famous_lifetime_buy_bnb - 0.7).abs() < 1e-12);
    assert!(state._famous_lifetime_buy_wallets.contains("0xab"));
    assert!(state._famous_buy_wallets_ex_notorious.contains("0xab"));
    let swing_wallets = state
        ._famous_grp_buy_wallets
        .as_ref()
        .and_then(|m| m.get("swing"))
        .expect("swing group");
    assert!(swing_wallets.contains("0xab"));
    assert!((state._famous_grp_buy_bnb.as_ref().unwrap()["swing"] - 0.7).abs() < 1e-12);
    assert_eq!(
        state._famous_grp_last_buy_at.as_ref().unwrap()["swing"],
        1_700_000_000_123.5
    );
    // notorious overlap is excluded from exNotorious but still counted in group/total.
    note_famous_lifetime_buy(&mut state, "0xcd", 0.2, Some(1_700_000_000_200.0), &shared);
    assert!(!state._famous_buy_wallets_ex_notorious.contains("0xcd"));
    assert!((state._famous_lifetime_buy_bnb - 0.9).abs() < 1e-12);
    assert_eq!(state._famous_lifetime_buy_wallets.len(), 2);

    note_famous_flow(&mut state, true, 0.09, 1_700_000_001_000.0, &fp);
    assert_eq!(state._famous_big_buy_last_at, Some(1_700_000_001_000.0));
    assert_eq!(state._famous_any_buy_last_at, Some(1_700_000_001_000.0));
    note_famous_flow(&mut state, false, 0.05, 1_700_000_001_500.5, &fp);
    assert_eq!(state._famous_sell_events.len(), 1);
    assert_eq!(state._famous_sell_events[0].ts, 1_700_000_001_500.5);

    // smart flows + sell window boundary.
    note_smart_lifetime_buy(&mut state, "0xSM", 0.05, &shared);
    assert!(state._smart_lifetime_buy_wallets.contains("0xsm"));
    note_smart_flow(&mut state, true, 0.02, 1_700_000_002_000.25, &fp);
    assert_eq!(state._smart_big_buy_last_at, Some(1_700_000_002_000.25));
    note_smart_flow(&mut state, false, 0.1, 1_700_000_002_500.25, &fp);
    assert_eq!(state._smart_sell_events.len(), 1);
    let win = fp.smart_sell_win_ms;
    assert_eq!(
        smart_sell_window_bnb(&state, 1_700_000_002_500.25 + win, &fp),
        0.0,
        "strict > cutoff at exact boundary"
    );
    assert_eq!(
        smart_sell_window_bnb(&state, 1_700_000_002_500.25 + win - 0.5, &fp),
        0.1
    );

    // follow crowd: 2s closed window; famous buys first then non-famous.
    note_follow_crowd(&mut state, Some("0xFOL"), true, 1_700_000_003_000.0, &shared);
    assert!(state._famous_follow_anchors.is_empty());
    note_follow_crowd(&mut state, Some("0xAB"), true, 1_700_000_003_100.0, &shared);
    note_follow_crowd(&mut state, Some("0xFOL"), true, 1_700_000_004_100.0, &shared);
    assert_eq!(state._famous_follow_anchors.len(), 1);
    assert_eq!(state._famous_follow_max_wallets, 0);
    // evicting/rolling anchor updates max wallets when anchor ages out.
    for i in 0..16 {
        note_follow_crowd(
            &mut state,
            Some("0xCD"),
            true,
            1_700_000_010_000.0 + i as f64 * 10_000.0,
            &shared,
        );
    }
    assert_eq!(state._famous_follow_max_wallets, 1);

    // raw inflow roster is case-sensitive; famous near-launch helper.
    assert!(!is_inflow_wallet("0xAB", &shared));
    assert!(is_inflow_wallet("0xab", &shared));
    state._rel_first_price_bnb = 1e-8;
    state._first_buy_price_bnb = 1e-8;
    state._min_rel_price_bnb = 1e-8;
    count_famous_near_launch_buy(&mut state, 1.2e-8, 0.1, false);
    assert_eq!(state._famous_near_launch_buys, 1);
}

#[test]
fn t4d_roster_loaders_errors_and_pagination_contract() {
    let mut shared = SharedFaState::default();
    shared.set_roster_dir("/__roster__");
    shared.set_roster_stub(
        "copy-wallet-roster.json",
        RosterStub::Text("{\"wallets\":\"nope\"}".to_string()),
    );
    let err = load_copy_wallet_roster(&mut shared).expect_err("schema error");
    assert_eq!(err.name, "Error");
    assert_eq!(
        err.message,
        "[FourMemeFA] loadCopyWalletRoster: 名单 schema 不符（/__roster__/copy-wallet-roster.json）"
    );
    shared.set_roster_stub(
        "copy-wallet-roster.json",
        RosterStub::Enoent,
    );
    let err = load_copy_wallet_roster(&mut shared).expect_err("enoent");
    assert_eq!(
        err.message,
        "ENOENT: no such file or directory, open '/__roster__/copy-wallet-roster.json'"
    );
    shared.set_roster_stub(
        "copy-wallet-roster.json",
        RosterStub::Text("{bad}".to_string()),
    );
    let err = load_copy_wallet_roster(&mut shared).expect_err("corrupt");
    assert_eq!(err.name, "SyntaxError");
    assert_eq!(
        err.message,
        "Expected property name or '}' in JSON at position 1 (line 1 column 2)"
    );

    // famousCopy ENOENT -> empty Set cached (truthy), subsequent corrupt ignored.
    let mut shared = SharedFaState::default();
    shared.set_roster_dir("/__roster__");
    shared.set_roster_stub("famous-copy-wallets.json", RosterStub::Enoent);
    let set = load_famous_copy_wallets(&mut shared).expect("enoent empty");
    assert!(set.is_empty());
    shared.set_roster_stub(
        "famous-copy-wallets.json",
        RosterStub::Text("{bad}".to_string()),
    );
    let cached = load_famous_copy_wallets(&mut shared).expect("cached empty");
    assert!(cached.is_empty());

    // sybil main ENOENT returns empty without reading manual.
    let mut shared = SharedFaState::default();
    shared.set_roster_dir("/__roster__");
    shared.set_roster_stub("sybil-clusters.json", RosterStub::Enoent);
    shared.set_roster_stub(
        "sybil-clusters-manual.json",
        RosterStub::Text("not json".to_string()),
    );
    let sybil = load_sybil_clusters(&mut shared).expect("main enoent");
    assert!(sybil.is_empty());

    // Famous behavior invalid group error + out-of-roster warning.
    let mut shared = SharedFaState::default();
    shared.set_roster_dir("/__roster__");
    shared.set_roster_stub(
        "famous-copy-wallets.json",
        RosterStub::Text(
            "{\"wallets\":[\"0xAb\",\"0xCd\"],\"behavior\":{\"0xAb\":\"swing\",\"0xCd\":\"Holder\"}}"
                .to_string(),
        ),
    );
    let err = load_famous_behavior_groups(&mut shared).expect_err("invalid group");
    assert_eq!(
        err.message,
        "[FourMemeFA] loadFamousBehaviorGroups: 钱包 0xCd 的分组 \"Holder\" 不在定义里（/__roster__/famous-copy-wallets.json；已定义：scalper/swing/holder/partial/unknown）"
    );
    let raw = jsnum::decode_value(&json!({"0xAb":"swing","0xCd":"partial"}));
    let fw: IndexSet<String> = ["0xab".to_string()].into_iter().collect();
    let parsed =
        parse_famous_behavior_section_full(Some(&raw), "/__roster__/famous-copy-wallets.json", Some(&fw))
            .expect("parsed");
    assert_eq!(parsed.map.len(), 1);
    assert_eq!(parsed.map.get("0xab").map(|s| s.as_str()), Some("swing"));
    assert_eq!(
        parsed.warns,
        vec!["famous 行为分组：behavior 段里的 0xcd 不在名单 wallets 里（忽略）".to_string()]
    );

    // DB pagination contract (pure helper; 1000-row pages).
    struct PageDb {
        pages: RefCell<Vec<Vec<WalletRosterRow>>>,
        seen: RefCell<Vec<WalletRosterQuery>>,
    }
    impl WalletRosterDb for PageDb {
        fn fetch_wallets_page(
            &self,
            query: &WalletRosterQuery,
        ) -> Result<Vec<WalletRosterRow>, RosterDbError> {
            self.seen.borrow_mut().push(query.clone());
            let mut pages = self.pages.borrow_mut();
            if pages.is_empty() {
                Ok(Vec::new())
            } else {
                Ok(pages.remove(0))
            }
        }
    }
    let page1: Vec<WalletRosterRow> = (1..=1000)
        .map(|i| WalletRosterRow {
            id: i,
            address: if i == 1 { "0xAb".to_string() } else { format!("0x{:040x}", i) },
        })
        .collect();
    let page2 = vec![WalletRosterRow { id: 1001, address: "0xCd".to_string() }];
    let db = PageDb {
        pages: RefCell::new(vec![page1, page2]),
        seen: RefCell::new(Vec::new()),
    };
    let rows = paginate_wallet_rows(&db, Some("smart_bot".to_string()), Some(50))
        .expect("pagination");
    assert_eq!(rows.len(), 1001);
    let seen = db.seen.borrow();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].after_id, 0);
    assert_eq!(seen[0].limit, 1000);
    assert_eq!(seen[0].chain, "bsc");
    assert_eq!(seen[0].category.as_deref(), Some("smart_bot"));
    assert_eq!(seen[0].min_token_count, Some(50));
    assert_eq!(seen[1].after_id, 1000);
    let set = wallet_rows_to_set(&rows);
    assert!(set.contains("0xAb"));
    assert!(set.contains("0xCd"));
    assert_eq!(set.len(), 1001);
    assert_eq!(
        richer_fa::rosters::load_smart_bot_missing_client_error().message,
        "[FourMemeFA] loadSmartBotWallets: 缺少 supabase client"
    );
    assert_eq!(
        richer_fa::rosters::load_sniper_missing_client_error().message,
        "[FourMemeFA] loadSniperWallets: 缺少 supabase client"
    );
}

#[test]
fn t4d_source_guard_no_forbidden_apis() {
    let files = [
        ("src/rosters.rs", include_str!("../src/rosters.rs")),
        ("src/dump.rs", include_str!("../src/dump.rs")),
        ("src/famous.rs", include_str!("../src/famous.rs")),
        ("src/smart.rs", include_str!("../src/smart.rs")),
        ("src/inflow.rs", include_str!("../src/inflow.rs")),
        ("src/concentration.rs", include_str!("../src/concentration.rs")),
        ("src/t4d_factors.rs", include_str!("../src/t4d_factors.rs")),
    ];
    let forbidden = [
        ".unwrap()",
        ".expect(",
        "panic!(",
        "unreachable!(",
        "todo!(",
        "unimplemented!(",
        "SystemTime",
        "std::time",
        ".round()",
    ];
    for (name, src) in files {
        for token in forbidden {
            assert!(
                !src.contains(token),
                "{} contains forbidden API {}",
                name,
                token
            );
        }
    }
}
