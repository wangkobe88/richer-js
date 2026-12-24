#![recursion_limit = "256"]
//! M1-T4i unit tests: key lists/sha, subset fast path parity, neededKeys
//! envelopes/gates/side effects, trigger facade, preFilter predicate and
//! emitFactors behaviour, hot-path/source guards.

use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use indexmap::IndexSet;
use richer_core::jsnum;
use richer_fa::prefilter::parse_age_ranges;
use richer_fa::types::{BuyState, HolderHistorySnap, HolderSeriesPoint, PriceSeriesPoint};
use richer_fa::{
    is_organic_shape_matched, AgeRange, FaConfig, FactorAggregator, FactorMap, FactorValue, FaTick,
    ProcessOptions, SharedFaState, TokenInfo,
    ALL_FACTOR_KEYS_COUNT, ALL_FACTOR_KEYS_SHA256, GRADUAL_KEYS, ORGANIC_SHAPE_DEPENDENCY_KEYS,
    ORGANIC_SHAPE_DEPENDENCY_KEYS_SHA256, SUBSET_FAST_KEYS, SUBSET_FAST_KEYS_SHA256,
    T4A_KEYS, T4B_KEYS, T4C_KEYS, T4D_KEYS, T4E_KEYS, T4F_KEYS, T4G_KEYS, T4H_KEYS,
    TRIGGER_CHEAP_KEYS, TRIGGER_CHEAP_KEYS_SHA256,
};
use serde_json::{json, Value};

const T0: f64 = 1_700_000_000_000.0;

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

fn make_fa() -> FactorAggregator {
    let shared = Arc::new(Mutex::new(SharedFaState::default()));
    FactorAggregator::new_simple(FaConfig::default(), shared)
}

fn register(fa: &mut FactorAggregator, token: &str, created: f64) {
    fa.register_token(
        token,
        &TokenInfo {
            created_at_ms: Some(created),
            total_supply: Some(1_000_000_000.0),
            platform: Some("fourmeme".to_string()),
            launch_price_bnb: Some(4.496173469e-9),
            ..Default::default()
        },
        created,
    );
}

fn object_is(a: &FactorValue, b: &FactorValue) -> bool {
    match (a, b) {
        (FactorValue::Number(x), FactorValue::Number(y)) => {
            x.to_bits() == y.to_bits() || (x.is_nan() && y.is_nan())
        }
        (FactorValue::Bool(x), FactorValue::Bool(y)) => x == y,
        (FactorValue::Str(x), FactorValue::Str(y)) => x == y,
        (FactorValue::StrOwned(x), FactorValue::StrOwned(y)) => x == y,
        (FactorValue::Str(x), FactorValue::StrOwned(y))
        | (FactorValue::StrOwned(y), FactorValue::Str(x)) => (*x) == y.as_str(),
        (FactorValue::Null, FactorValue::Null) => true,
        (FactorValue::Undefined, FactorValue::Undefined) => true,
        _ => false,
    }
}

fn assert_factor_is(label: &str, a: &FactorValue, b: &FactorValue) {
    assert!(
        object_is(a, b),
        "{} mismatch: js={:?} rust={:?}",
        label,
        a.to_json(),
        b.to_json()
    );
}

fn rich_tick(token: &str, is_buy: bool, wallet: &str, price: f64, bnb: f64, ts: f64, blk: i64, li: i64) -> FaTick {
    FaTick::from_json(&json!({
        "token_address": token,
        "trade_type": if is_buy { "buy" } else { "sell" },
        "trader_address": wallet,
        "sender_address": wallet,
        "price_bnb": price,
        "price_usd": price * 600.0,
        "bnb_amount": bnb,
        "token_amount": 100000.0 + (li as f64) * 1000.0,
        "offers": 0.0,
        "funds_bnb": 0.0,
        "block_number": blk,
        "timestamp": ts,
        "tx_hash": format!("0x{}{}", token.trim_start_matches("0x"), li),
        "log_index": li,
        "price_outlier": false
    }))
}

fn setup_shared_rosters(shared: &Arc<Mutex<SharedFaState>>) {
    let mut g = shared.lock().unwrap();
    let w = |i: usize| format!("0xa{:x}", i);
    g.set_fresh_wallet_profiles_values(Some(vec![(w(0), 0.8), (w(1), 0.0), (w(2), 0.0)]));
    g.set_sybil_clusters_for_test(Some(vec![w(2), w(3)]));
    g.set_smart_bot_wallets_for_test(Some(vec![w(0), w(1)]));
    g.set_sniper_wallets_for_test(Some(vec![w(2)]));
    g.set_copy_wallets_for_test(Some(vec![w(1), w(3)]));
    g.set_famous_copy_wallets_for_test(Some(vec![w(0), w(1), w(2), w(3)]));
    g.set_notorious_wallets_for_test(Some(vec![w(4)]));
    g.set_smart_money_wallets_for_test(Some(vec![w(0), w(5)]));
    g.set_machine_wallets_for_test(Some(vec![w(6)]));
    g.set_cheat_crew_wallets_for_test(Some(vec![w(5), w(6)]));
    g.set_famous_behavior_groups_for_test(Some(vec![
        (w(0), "scalper".to_string()),
        (w(1), "swing".to_string()),
        (w(2), "holder".to_string()),
        (w(3), "partial".to_string()),
    ]));
}

fn rich_fa() -> FactorAggregator {
    let shared = Arc::new(Mutex::new(SharedFaState::default()));
    setup_shared_rosters(&shared);
    let mut fa = FactorAggregator::new_simple(FaConfig::default(), shared);
    let token = "0xrich";
    register(&mut fa, token, T0);
    let wallets = ["0xa0", "0xa1", "0xa2", "0xa3", "0xa4", "0xa5", "0xa6"];
    let mut prev_price = 5e-9f64;
    for i in 0..120usize {
        let wallet = wallets[i % wallets.len()];
        let is_buy = !(i % 5 == 3 || i % 11 == 7);
        let base = 5e-9 * (1.0 + (((i * 7) % 31) as f64) * 0.01);
        // mild trend + determinism
        let price = prev_price * 0.95 + base * 0.05;
        prev_price = price;
        let bnb = 0.01 + ((i % 6) as f64) * 0.01;
        let blk = 100 + (i / 2) as i64;
        let ts = T0 + 1000.0 + (i as f64) * 1000.0;
        let tick = rich_tick(token, is_buy, wallet, price, bnb, ts, blk, i as i64);
        fa.process_tick(
            &tick,
            ProcessOptions {
                emit_factors: false,
                defer_wallet: false,
            },
        )
        .unwrap();
    }
    fa
}

fn keys_vec(keys: &[&str]) -> Vec<String> {
    keys.iter().map(|s| (*s).to_string()).collect()
}

fn all_rust_keys() -> Vec<String> {
    let mut fa = make_fa();
    let k = fa.get_factor_keys(T0);
    let mut v: Vec<String> = k.into_iter().collect();
    v.sort();
    v
}

fn map_keys_sorted(m: &FactorMap) -> Vec<String> {
    let mut v: Vec<String> = m.keys().map(|k| k.as_ref().to_string()).collect();
    v.sort();
    v
}

#[test]
fn t4i_key_integrity_and_lists() {
    assert_eq!(SUBSET_FAST_KEYS.len(), 176);
    assert_eq!(TRIGGER_CHEAP_KEYS.len(), 108);
    assert_eq!(ORGANIC_SHAPE_DEPENDENCY_KEYS.len(), 12);
    assert_eq!(GRADUAL_KEYS.len(), 23);
    assert_eq!(ALL_FACTOR_KEYS_COUNT, 490);

    let sha_of = |arr: &[&str]| {
        let mut v: Vec<String> = arr.iter().map(|s| (*s).to_string()).collect();
        v.sort();
        sha256_hex(v.join("\n").as_bytes())
    };
    assert_eq!(sha_of(&SUBSET_FAST_KEYS), SUBSET_FAST_KEYS_SHA256);
    assert_eq!(sha_of(&TRIGGER_CHEAP_KEYS), TRIGGER_CHEAP_KEYS_SHA256);
    assert_eq!(
        sha_of(&ORGANIC_SHAPE_DEPENDENCY_KEYS),
        ORGANIC_SHAPE_DEPENDENCY_KEYS_SHA256
    );

    let fast: IndexSet<&str> = SUBSET_FAST_KEYS.iter().copied().collect();
    let cheap: IndexSet<&str> = TRIGGER_CHEAP_KEYS.iter().copied().collect();
    let organic: IndexSet<&str> = ORGANIC_SHAPE_DEPENDENCY_KEYS.iter().copied().collect();
    assert_eq!(fast.len(), SUBSET_FAST_KEYS.len());
    assert_eq!(cheap.len(), TRIGGER_CHEAP_KEYS.len());
    assert_eq!(organic.len(), ORGANIC_SHAPE_DEPENDENCY_KEYS.len());
    for k in &cheap {
        assert!(fast.contains(k), "cheap key {} not in fast", k);
    }
    for k in &organic {
        assert!(fast.contains(k), "organic key {} not in fast", k);
    }
    assert_eq!(cheap.union(&organic).count(), 110);
    assert_eq!(cheap.intersection(&organic).count(), 10);
    // cheap ∪ organic ⊆ fast, and fast = fast (union invariant)
    let mut union: IndexSet<&str> = fast.clone();
    for k in cheap.iter().chain(organic.iter()) {
        union.insert(k);
    }
    assert_eq!(union.len(), 176);

    // 9-slice union == 490, pairwise disjoint.
    let slices: [(&str, &[&str]); 8] = [
        ("T4a", &T4A_KEYS),
        ("T4b", &T4B_KEYS),
        ("T4c", &T4C_KEYS),
        ("T4d", &T4D_KEYS),
        ("T4e", &T4E_KEYS),
        ("T4f", &T4F_KEYS),
        ("T4g", &T4G_KEYS),
        ("T4h", &T4H_KEYS),
    ];
    let mut all: IndexSet<String> = IndexSet::new();
    for (i, (n1, a)) in slices.iter().enumerate() {
        for k in a.iter() {
            assert!(all.insert((*k).to_string()), "duplicate slice key {} ({})", k, n1);
        }
        for (n2, b) in slices.iter().skip(i + 1) {
            for k in a.iter() {
                assert!(!b.contains(k), "key {} shared by {} and {}", k, n1, n2);
            }
        }
    }
    assert_eq!(all.len(), 490);
    let mut all_sorted: Vec<String> = all.iter().cloned().collect();
    all_sorted.sort();
    assert_eq!(
        sha256_hex(all_sorted.join("\n").as_bytes()),
        ALL_FACTOR_KEYS_SHA256
    );

    let probe = all_rust_keys();
    assert_eq!(probe.len(), 490);
    assert_eq!(
        sha256_hex(probe.join("\n").as_bytes()),
        ALL_FACTOR_KEYS_SHA256
    );
    assert_eq!(probe, all_sorted);

    // Matrix single source of truth.
    let matrix_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../docs/rust-migration/pointtype-arm-matrix.json");
    let matrix_text = fs::read_to_string(&matrix_path)
        .unwrap_or_else(|e| panic!("read matrix {:?}: {}", matrix_path, e));
    let matrix: Value = serde_json::from_str(&matrix_text).expect("matrix json");
    let mkeys: Vec<String> = matrix["factorKeys"]["keys"]
        .as_array()
        .expect("factorKeys.keys array")
        .iter()
        .map(|x| x.as_str().expect("key string").to_string())
        .collect();
    let mut mkeys_sorted = mkeys.clone();
    mkeys_sorted.sort();
    assert_eq!(mkeys.len(), 490);
    assert_eq!(mkeys_sorted, probe);
}

#[test]
fn t4i_get_factor_keys_probe_and_prefilter() {
    let mut fa = make_fa();
    let stats_before = fa.get_stats_json();
    let keys = fa.get_factor_keys(T0);
    assert_eq!(keys.len(), 490);
    let mut sorted: Vec<String> = keys.iter().cloned().collect();
    sorted.sort();
    assert_eq!(
        sha256_hex(sorted.join("\n").as_bytes()),
        ALL_FACTOR_KEYS_SHA256
    );
    assert_eq!(fa.get_pre_filter_skipped(), 0);
    assert!(fa.get_tracked_tokens().is_empty());
    assert_eq!(fa.get_stats_json(), stats_before);
    for k in GRADUAL_KEYS {
        assert!(keys.contains(k), "probe missing gradual key {}", k);
    }

    fa.set_pre_filter(parse_age_ranges(Some(&json!([{"minAgeMinutes": 5, "maxAgeMinutes": 10}]))));
    let keys_out = fa.get_factor_keys(T0);
    assert_eq!(keys_out.len(), 23);
    let mut out_sorted: Vec<String> = keys_out.iter().cloned().collect();
    out_sorted.sort();
    let mut gradual_sorted: Vec<String> = GRADUAL_KEYS.iter().map(|s| (*s).to_string()).collect();
    gradual_sorted.sort();
    assert_eq!(out_sorted, gradual_sorted);
    assert_eq!(fa.get_pre_filter_skipped(), 1);
    assert!(fa.get_tracked_tokens().is_empty());
    assert_eq!(fa.get_stats_json(), stats_before);
    assert!(fa.get_token_state("__FACTOR_KEY_PROBE__").is_none());

    let mut fa2 = make_fa();
    fa2.set_pre_filter(parse_age_ranges(Some(&json!([{"minAgeMinutes": -1, "maxAgeMinutes": 10}]))));
    let keys_in = fa2.get_factor_keys(T0);
    assert_eq!(keys_in.len(), 490);
    assert_eq!(fa2.get_pre_filter_skipped(), 0);
}

#[test]
fn t4i_subset_fast_path_parity_full_object_is() {
    let now = T0 + 1000.0 + 120.0 * 1000.0 + 5000.0;
    let token = "0xrich";
    let mut full_fa = rich_fa();
    let full = full_fa.build_factor_map(token, now).expect("full build");
    assert_eq!(full.len(), 490, "rich full build should reach 490 keys");
    assert!(full.contains_key("fdv"));
    assert!(full.contains_key("marketCap"));
    // fdv literal position is immediately after marketCap and equals it.
    let keys: Vec<&str> = full.keys().map(|k| k.as_ref()).collect();
    let idx_mc = keys.iter().position(|k| *k == "marketCap").unwrap();
    let idx_fdv = keys.iter().position(|k| *k == "fdv").unwrap();
    assert_eq!(idx_fdv, idx_mc + 1);
    assert_factor_is(
        "fdv==marketCap",
        full.get("fdv").unwrap(),
        full.get("marketCap").unwrap(),
    );

    // Single fast key subset parity (all 176 except organic latch key, which
    // is tested with a fresh instance to avoid latch pre-advance).
    let mut sub_fa = rich_fa();
    let mut tested = 0usize;
    for k in SUBSET_FAST_KEYS.iter().copied() {
        if k == "secSinceOrganicShape" {
            continue;
        }
        let req = vec![k.to_string()];
        let m = sub_fa
            .build_trigger_factor_map(token, now, Some(&req))
            .expect("trigger")
            .expect("subset map");
        assert_eq!(m.len(), 1, "single key {} produced {} keys", k, m.len());
        let expected = full.get(k).unwrap_or_else(|| panic!("full missing {}", k));
        assert_factor_is(
            &format!("single {}", k),
            expected,
            m.get(k).unwrap_or_else(|| panic!("subset missing {}", k)),
        );
        tested += 1;
    }
    assert_eq!(tested, 175);

    // organic key + 12 deps (fresh instance; compare to fresh full).
    let mut full_fa2 = rich_fa();
    let full2 = full_fa2.build_factor_map(token, now).unwrap();
    let mut sub_org_fa = rich_fa();
    let req = vec!["secSinceOrganicShape".to_string()];
    let org = sub_org_fa
        .build_trigger_factor_map(token, now, Some(&req))
        .unwrap()
        .unwrap();
    assert_eq!(org.len(), 13);
    for k in standard_organic_union() {
        assert!(org.contains_key(&k), "organic union missing {}", k);
        assert_factor_is(
            &format!("organic {}", k),
            full2.get(&k).unwrap(),
            org.get(&k).unwrap(),
        );
    }

    // All 176 fast keys.
    let mut sub_all_fa = rich_fa();
    let all_req = keys_vec(&SUBSET_FAST_KEYS);
    let all_map = sub_all_fa
        .build_trigger_factor_map(token, now, Some(&all_req))
        .unwrap()
        .unwrap();
    assert_eq!(all_map.len(), 176);
    assert_eq!(map_keys_sorted(&all_map), fast_sorted());
    for k in SUBSET_FAST_KEYS.iter().copied() {
        assert_factor_is(
            &format!("all-fast {}", k),
            full.get(k).unwrap(),
            all_map.get(k).unwrap(),
        );
    }

    // 108 cheap keys -> cheap ∪ organic deps (110 keys).
    let mut sub_cheap_fa = rich_fa();
    let cheap_req = keys_vec(&TRIGGER_CHEAP_KEYS);
    let cheap_map = sub_cheap_fa
        .build_trigger_factor_map(token, now, Some(&cheap_req))
        .unwrap()
        .unwrap();
    assert_eq!(cheap_map.len(), 110);
    let mut expected_cheap: IndexSet<String> = TRIGGER_CHEAP_KEYS
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    for k in ORGANIC_SHAPE_DEPENDENCY_KEYS {
        expected_cheap.insert(k.to_string());
    }
    let mut expected_sorted: Vec<String> = expected_cheap.into_iter().collect();
    expected_sorted.sort();
    assert_eq!(map_keys_sorted(&cheap_map), expected_sorted);
    for k in expected_sorted.iter() {
        assert_factor_is(
            &format!("cheap {}", k),
            full.get(k.as_str()).unwrap(),
            cheap_map.get(k.as_str()).unwrap(),
        );
    }

    // Empty needed set on unheld state -> empty subset map (not full base).
    let mut empty_fa = make_fa();
    register(&mut empty_fa, "0xempty", T0);
    let empty_req: Vec<String> = Vec::new();
    let m0 = empty_fa
        .build_trigger_factor_map("0xempty", T0 + 60000.0, Some(&empty_req))
        .unwrap()
        .expect("empty needed returns map");
    assert_eq!(m0.len(), 0);
}

fn standard_organic_union() -> Vec<String> {
    let mut v: Vec<String> = ORGANIC_SHAPE_DEPENDENCY_KEYS
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    v.push("secSinceOrganicShape".to_string());
    v.sort();
    v
}

fn fast_sorted() -> Vec<String> {
    let mut v = keys_vec(&SUBSET_FAST_KEYS);
    v.sort();
    v
}

#[test]
fn t4i_trigger_facade_and_subset_vs_full() {
    let mut fa = make_fa();
    register(&mut fa, "0xe", T0);
    let now = T0 + 60000.0;
    // unheld:
    assert_eq!(
        fa.build_trigger_factor_map("0xe", now, Some(&vec!["age".to_string()]))
            .unwrap()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        fa.build_trigger_factor_map("0xe", now, Some(&vec!["age".to_string(), "age".to_string()]))
            .unwrap()
            .unwrap()
            .len(),
        1
    );
    let mut age_only = fa
        .build_trigger_factor_map("0xe", now, Some(&vec!["age".to_string()]))
        .unwrap()
        .unwrap();
    assert_eq!(age_only.get("age").unwrap().as_f64(), Some(1.0));
    age_only.fields.clear();

    // unknown (non-fast) key -> full needed path -> base 445 keys.
    let unk_req = vec!["notAKey".to_string()];
    let unk = fa
        .build_trigger_factor_map("0xe", now, Some(&unk_req))
        .unwrap()
        .unwrap();
    assert_eq!(unk.len(), 445);

    // all 490 keys needed -> full path -> 467 keys on empty (value parity vs
    // fresh full build).
    let all_keys = all_rust_keys();
    let mut fa_all = make_fa();
    register(&mut fa_all, "0xall", T0);
    let all_map = fa_all
        .build_trigger_factor_map("0xall", now, Some(&all_keys))
        .unwrap()
        .unwrap();
    assert_eq!(all_map.len(), 467);
    let mut fa_full = make_fa();
    register(&mut fa_full, "0xall", T0);
    let full_map = fa_full.build_factor_map("0xall", now).unwrap();
    assert_eq!(map_keys_sorted(&all_map), map_keys_sorted(&full_map));
    for k in full_map.keys() {
        assert_factor_is(
            &format!("needed490 {}", k),
            full_map.get(k).unwrap(),
            all_map.get(k).unwrap(),
        );
    }

    // held -> full path with needed -> base 445.
    let mut held = make_fa();
    register(&mut held, "0xh", T0);
    held.set_buy_state(
        "0xh",
        &BuyState {
            buy_price_bnb: Some(1e-8),
            buy_price_usd: Some(6e-6),
            buy_time: Some(T0 + 1000.0),
            buy_signal_at: Some(T0 + 500.0),
            buy_executed_price_bnb: Some(1e-8),
        },
        "default",
        T0 + 1000.0,
    );
    let held_age = held
        .build_trigger_factor_map("0xh", now, Some(&vec!["age".to_string()]))
        .unwrap()
        .unwrap();
    assert_eq!(held_age.len(), 445);
    assert!(held_age.contains_key("age"));
}

#[test]
fn t4i_needed_keys_envelopes_and_groups() {
    let now = T0 + 60000.0;
    let empty: IndexSet<String> = IndexSet::new();

    // Base 445 (full needed path with empty set) on empty registered state.
    let mut fa = make_fa();
    register(&mut fa, "0xbase", T0);
    let base = fa
        .build_factor_map_with_needed("0xbase", now, Some(&empty))
        .unwrap();
    assert_eq!(base.len(), 445);
    assert_eq!(base.get("trendDataPoints"), Some(&FactorValue::Number(0.0)));
    assert_eq!(base.get("marketTotalBnb10m"), Some(&FactorValue::Null));
    assert_eq!(base.get("actTotalBnb"), Some(&FactorValue::Number(0.0)));
    assert_eq!(base.get("washWalletCount"), Some(&FactorValue::Number(0.0)));
    assert_eq!(base.get("holdersExSybil"), Some(&FactorValue::Number(0.0)));
    assert_eq!(base.get("famousCopyWalletCircPct"), Some(&FactorValue::Number(0.0)));
    assert_eq!(base.get("secSinceOrganicShape"), None);
    assert_eq!(base.get("holderTrendDataPoints"), None);
    assert_eq!(base.get("holderTrendDataPointsExSniper"), None);
    assert_eq!(base.get("tokenAgeSecSinceFirstBigBuy05"), None);
    assert_eq!(base.get("holderRecent4BlockNetChange"), None);
    // 467 full empty minus base = 22 entries (2 holderTrend DP + 12 fbb + 7 hh + organic).
    let mut full_fa = make_fa();
    register(&mut full_fa, "0xbase", T0);
    let full_empty = full_fa.build_factor_map("0xbase", now).unwrap();
    assert_eq!(full_empty.len(), 467);
    let missing: IndexSet<String> = full_empty
        .keys()
        .filter(|k| !base.contains_key(k.as_ref()))
        .map(|k| k.as_ref().to_string())
        .collect();
    assert_eq!(missing.len(), 22, "missing from base: {:?}", missing);

    // trend group: any trend key -> whole group (7 at len2-3, 11 at len>=4).
    let mut fa = make_fa();
    register(&mut fa, "0xt", T0);
    {
        let st = fa.get_token_state_mut("0xt").unwrap();
        st._price_series = vec![
            PriceSeriesPoint { bucket: 0, price: 1.0 },
            PriceSeriesPoint { bucket: 1, price: 1.1 },
            PriceSeriesPoint { bucket: 2, price: 1.2 },
            PriceSeriesPoint { bucket: 3, price: 1.3 },
        ];
    }
    let req: IndexSet<String> = ["trendSlope".to_string()].into_iter().collect();
    let f = fa
        .build_factor_map_with_needed("0xt", now, Some(&req))
        .unwrap();
    assert_eq!(f.len(), 445 + 11);
    for k in ["trendTotalReturn", "trendRiseRatio", "trendCV", "trendRecentDownCount",
        "trendRecentDownRatio", "trendConsecutiveDowns", "trendDrawdownFromWindowHigh",
        "trendPriceUp", "trendMedianUp", "trendSlope", "trendStrengthScore"] {
        assert!(f.contains_key(k), "trend group missing {}", k);
    }
    // requesting trendDataPoints also triggers the whole group
    let mut fa = make_fa();
    register(&mut fa, "0xt", T0);
    fa.get_token_state_mut("0xt").unwrap()._price_series = vec![
        PriceSeriesPoint { bucket: 0, price: 1.0 },
        PriceSeriesPoint { bucket: 1, price: 1.1 },
        PriceSeriesPoint { bucket: 2, price: 1.2 },
        PriceSeriesPoint { bucket: 3, price: 1.3 },
    ];
    let req: IndexSet<String> = ["trendDataPoints".to_string()].into_iter().collect();
    let f = fa
        .build_factor_map_with_needed("0xt", now, Some(&req))
        .unwrap();
    assert_eq!(f.len(), 445 + 11);

    // holderTrend group: whole 14 keys when any holderTrend key requested.
    let mut fa = make_fa();
    register(&mut fa, "0xh", T0);
    {
        let st = fa.get_token_state_mut("0xh").unwrap();
        st._holder_series = (0..5)
            .map(|i| HolderSeriesPoint {
                block: i,
                count: 10 + i * 2,
            })
            .collect();
        st._holder_ex_sniper_start_block = Some(0);
    }
    let mut req = IndexSet::new();
    req.insert("holderTrendDataPoints".to_string());
    let f = fa
        .build_factor_map_with_needed("0xh", now, Some(&req))
        .unwrap();
    assert_eq!(f.len(), 445 + 14);
    for k in [
        "holderTrendDataPoints", "holderTrendGrowthRatio", "holderTrendRiseRatio",
        "holderTrendCV", "holderTrendRecentDecreaseCount", "holderTrendRecentDecreaseRatio",
        "holderTrendConsecutiveDecreases", "holderTrendHolderCountUp", "holderTrendMedianUp",
        "holderTrendSlope", "holderTrendStrengthScore", "holderTrendDataPointsExSniper",
        "holderTrendSlopeExSniper", "holderTrendRecent4RiseCount",
    ] {
        assert!(f.contains_key(k), "holderTrend group missing {}", k);
    }

    // firstBigBuy: per-key emission (only requested key).
    let mut fa = make_fa();
    register(&mut fa, "0xf", T0);
    fa.get_token_state_mut("0xf")
        .unwrap()
        ._block_buy_bnb_all
        .insert(100, 0.6);
    let mut req = IndexSet::new();
    req.insert("tokenAgeSecSinceFirstBigBuy05".to_string());
    let f = fa
        .build_factor_map_with_needed("0xf", now, Some(&req))
        .unwrap();
    assert_eq!(f.len(), 445 + 1);
    assert!(f.contains_key("tokenAgeSecSinceFirstBigBuy05"));
    assert!(!f.contains_key("tokenAgeSecSinceFirstBigBuy08"));

    // holderHistory: per-key emission.
    let mut fa = make_fa();
    register(&mut fa, "0xhh", T0);
    fa.get_token_state_mut("0xhh").unwrap()._holder_history_snapshots = vec![
        HolderHistorySnap { block: 1, count: 10, ts: Some(T0) },
        HolderHistorySnap { block: 2, count: 11, ts: Some(T0 + 1000.0) },
    ];
    let mut req = IndexSet::new();
    req.insert("holderRecent4BlockNetChange".to_string());
    let f = fa
        .build_factor_map_with_needed("0xhh", now, Some(&req))
        .unwrap();
    assert_eq!(f.len(), 445 + 1);
    assert!(f.contains_key("holderRecent4BlockNetChange"));

    // organic slow path: 445 + sec (deps already in base), latch advances,
    // mmShape not advanced.
    let mut fa = make_fa();
    register(&mut fa, "0xo", T0);
    let req: IndexSet<String> = ["secSinceOrganicShape".to_string(), "notAKey".to_string()]
        .into_iter()
        .collect();
    let f = fa
        .build_factor_map_with_needed("0xo", now, Some(&req))
        .unwrap();
    assert_eq!(f.len(), 445 + 1);
    assert!(f.contains_key("secSinceOrganicShape"));
    let st = fa.get_token_state("0xo").unwrap();
    assert_eq!(st._organic_shape_last_eval_ms, Some(now));
    assert_eq!(st._mm_shape_last_eval_ms, None);
    for k in ORGANIC_SHAPE_DEPENDENCY_KEYS {
        assert!(f.contains_key(k), "organic dep {} missing", k);
    }

    // non-fast key minVsFirstPricePct -> full path base 445.
    let mut fa = make_fa();
    register(&mut fa, "0xm", T0);
    let req: IndexSet<String> = ["minVsFirstPricePct".to_string()].into_iter().collect();
    let f = fa
        .build_factor_map_with_needed("0xm", now, Some(&req))
        .unwrap();
    assert_eq!(f.len(), 445);
    assert!(f.contains_key("minVsFirstPricePct"));
}

#[test]
fn t4i_state_side_effects_full_vs_needed_vs_subset() {
    let now = T0 + 30000.0;
    // Full build (no opts) advances both mmShape and organic.
    let mut fa = make_fa();
    register(&mut fa, "0xs", T0);
    let _ = fa.build_factor_map("0xs", now).unwrap();
    {
        let st = fa.get_token_state("0xs").unwrap();
        assert_eq!(st._mm_shape_last_eval_ms, Some(now));
        assert_eq!(st._organic_shape_last_eval_ms, Some(now));
    }
    // Full needed with unknown key: no mmShape advance, no organic advance.
    let mut fa = make_fa();
    register(&mut fa, "0xs", T0);
    let req = vec!["notAKey".to_string()];
    let f = fa.build_trigger_factor_map("0xs", now, Some(&req)).unwrap().unwrap();
    assert_eq!(f.len(), 445);
    assert!(f.contains_key("mmShapeBrokenSec"));
    assert!(f.contains_key("mmShapeBrokenStrictSec"));
    {
        let st = fa.get_token_state("0xs").unwrap();
        assert_eq!(st._mm_shape_last_eval_ms, None);
        assert_eq!(st._mm_shape_strict_last_eval_ms, None);
        assert_eq!(st._organic_shape_last_eval_ms, None);
        assert_eq!(st._mm_shape_broken_since_ms, None);
    }
    // Organic requested on full needed path: organic advances, mmShape not.
    let mut fa = make_fa();
    register(&mut fa, "0xs", T0);
    let req = vec!["secSinceOrganicShape".to_string(), "notAKey".to_string()];
    let f = fa.build_trigger_factor_map("0xs", now, Some(&req)).unwrap().unwrap();
    assert_eq!(f.len(), 446);
    let st = fa.get_token_state("0xs").unwrap();
    assert_eq!(st._organic_shape_last_eval_ms, Some(now));
    assert_eq!(st._mm_shape_last_eval_ms, None);

    // Subset path (unheld, all fast): organic advances only when requested,
    // mmShape never advances, mmShape keys not emitted.
    let mut fa = make_fa();
    register(&mut fa, "0xs", T0);
    let req = vec!["age".to_string()];
    let f = fa.build_trigger_factor_map("0xs", now, Some(&req)).unwrap().unwrap();
    assert_eq!(f.len(), 1);
    {
        let st = fa.get_token_state("0xs").unwrap();
        assert_eq!(st._organic_shape_last_eval_ms, None);
        assert_eq!(st._mm_shape_last_eval_ms, None);
    }
    let mut fa = make_fa();
    register(&mut fa, "0xs", T0);
    let req = vec!["secSinceOrganicShape".to_string()];
    let f = fa.build_trigger_factor_map("0xs", now, Some(&req)).unwrap().unwrap();
    assert_eq!(f.len(), 13);
    let st = fa.get_token_state("0xs").unwrap();
    assert_eq!(st._organic_shape_last_eval_ms, Some(now));
    assert_eq!(st._organic_shape_last_ms, None);
    assert_eq!(st._mm_shape_last_eval_ms, None);

    // Subset anchor minVsLaunch update even when currentVsLaunchPct not requested.
    let mut fa = make_fa();
    register(&mut fa, "0xanc", T0);
    {
        let st = fa.get_token_state_mut("0xanc").unwrap();
        st.launch_price_bnb = 1e-8;
        st._rel_first_price_bnb = 1e-8;
        st._first_buy_price_bnb = 1e-8;
        st._min_rel_price_bnb = 0.0;
        st._rel_price_bnb = 2e-8;
    }
    assert!(fa.mark_cheat_gate_evaluated(Some("0xanc"), 150.0));
    let req = vec!["age".to_string()];
    let f = fa.build_trigger_factor_map("0xanc", now, Some(&req)).unwrap().unwrap();
    assert_eq!(f.len(), 1);
    assert!(!f.contains_key("currentVsLaunchPct"));
    assert_eq!(
        fa.get_cheat_gate_price_anchor(Some("0xanc"))
            .unwrap()
            .min_vs_launch,
        Some(100.0)
    );
    // Requesting currentVsLaunchPct emits the same value.
    let req = vec!["currentVsLaunchPct".to_string()];
    let f = fa.build_trigger_factor_map("0xanc", now, Some(&req)).unwrap().unwrap();
    assert_eq!(f.get("currentVsLaunchPct").unwrap().as_f64(), Some(100.0));
}

#[test]
fn t4i_prefilter_predicate_equivalence_and_edges() {
    // Boundary [2,10] and NaN/string bounds.
    let ranges = parse_age_ranges(Some(&json!([{"minAgeMinutes": 2, "maxAgeMinutes": 10}]))).unwrap();
    assert!(richer_fa::prefilter::in_any_range(2.0, &ranges));
    assert!(richer_fa::prefilter::in_any_range(10.0, &ranges));
    assert!(!richer_fa::prefilter::in_any_range(1.999, &ranges));
    assert!(!richer_fa::prefilter::in_any_range(10.001, &ranges));
    let nan_ranges =
        parse_age_ranges(Some(&json!([{"minAgeMinutes": {"$jsNumber": "NaN"}, "maxAgeMinutes": {"$jsNumber": "NaN"}}])))
            .unwrap();
    assert!(richer_fa::prefilter::in_any_range(5.0, &nan_ranges));
    // String bounds compare with ToNumber and preserve raw JSON in getter.
    let str_ranges = parse_age_ranges(Some(&json!([{"maxAgeMinutes": "10"}]))).unwrap();
    assert!(richer_fa::prefilter::in_any_range(5.0, &str_ranges));
    assert!(!richer_fa::prefilter::in_any_range(11.0, &str_ranges));
    assert_eq!(str_ranges[0].max_raw, Value::String("10".to_string()));
    assert_eq!(str_ranges[0].min_raw, jsnum::encode_number(f64::NEG_INFINITY));

    let mut fa = make_fa();
    register(&mut fa, "0xpf", T0);
    let set = |fa: &mut FactorAggregator, min: f64, max: f64| {
        fa.set_pre_filter(Some(vec![AgeRange::from_number_bounds(min, max)]));
    };
    set(&mut fa, 2.0, 10.0);
    for (age, expect_skip) in [(1.999, true), (2.0, false), (10.0, false), (10.001, true)] {
        let now = T0 + age * 60000.0;
        let before = fa.get_pre_filter_skipped();
        let skip = fa.should_skip_tick_build("0xpf", now);
        assert_eq!(skip, expect_skip, "shouldSkip age {}", age);
        assert_eq!(fa.get_pre_filter_skipped(), before + if expect_skip { 1 } else { 0 });
        let built = fa.build_factor_map("0xpf", now);
        assert_eq!(built.is_none(), expect_skip, "build None age {}", age);
        assert_eq!(fa.get_pre_filter_skipped(), before + if expect_skip { 2 } else { 0 });
    }

    // Unknown token: skip=false / build=None / trigger=None for any neededKeys;
    // skipped count unchanged.
    let before = fa.get_pre_filter_skipped();
    assert!(!fa.should_skip_tick_build("0xunknown", T0));
    assert!(fa.build_factor_map("0xunknown", T0).is_none());
    assert!(fa.build_trigger_factor_map("0xunknown", T0, None).unwrap().is_none());
    let empty_req: Vec<String> = Vec::new();
    assert!(fa.build_trigger_factor_map("0xunknown", T0, Some(&empty_req)).unwrap().is_none());
    let age_req = vec!["age".to_string()];
    assert!(fa.build_trigger_factor_map("0xunknown", T0, Some(&age_req)).unwrap().is_none());
    assert_eq!(fa.get_pre_filter_skipped(), before);

    // Subset out-of-window returns None with exactly +1; no double count.
    let mut fa = make_fa();
    register(&mut fa, "0xpf", T0);
    fa.set_pre_filter(Some(vec![AgeRange::from_number_bounds(5.0, 10.0)]));
    let now = T0; // age 0 out of window
    let r = fa
        .build_trigger_factor_map("0xpf", now, Some(&age_req))
        .unwrap();
    assert!(r.is_none());
    assert_eq!(fa.get_pre_filter_skipped(), 1);
    assert!(fa.build_factor_map("0xpf", now).is_none());
    assert_eq!(fa.get_pre_filter_skipped(), 2);
    assert!(fa.should_skip_tick_build("0xpf", now));
    assert_eq!(fa.get_pre_filter_skipped(), 3);

    // Held token: out-of-window preFilter does not skip.
    let mut fa = make_fa();
    register(&mut fa, "0xh", T0);
    fa.set_pre_filter(Some(vec![AgeRange::from_number_bounds(5.0, 10.0)]));
    fa.set_buy_state(
        "0xh",
        &BuyState {
            buy_price_bnb: Some(1e-8),
            buy_price_usd: None,
            buy_time: Some(T0),
            buy_signal_at: None,
            buy_executed_price_bnb: None,
        },
        "default",
        T0,
    );
    assert!(!fa.should_skip_tick_build("0xh", T0));
    assert!(fa.build_factor_map("0xh", T0).is_some());
    let held_age = fa
        .build_trigger_factor_map("0xh", T0, Some(&age_req))
        .unwrap()
        .unwrap();
    assert_eq!(held_age.len(), 445);
    assert_eq!(fa.get_pre_filter_skipped(), 0);

    // NaN bounds never skip; parse string ranges into comparison + raw.
    let mut fa = make_fa();
    register(&mut fa, "0xn", T0);
    fa.set_pre_filter(parse_age_ranges(Some(&json!([{"minAgeMinutes": {"$jsNumber": "NaN"}, "maxAgeMinutes": {"$jsNumber": "NaN"}}]))));
    assert!(!fa.should_skip_tick_build("0xn", T0 + 1000.0));
    assert!(fa.build_factor_map("0xn", T0 + 1000.0).is_some());

    // setPreFilter clears on null / [] and does not clear skip count.
    fa.set_pre_filter(parse_age_ranges(Some(&json!([{"minAgeMinutes": 100.0}]))));
    assert!(fa.should_skip_tick_build("0xn", T0 + 1000.0));
    let skipped = fa.get_pre_filter_skipped();
    fa.set_pre_filter(parse_age_ranges(None));
    assert!(fa.get_pre_filter().is_none());
    assert!(!fa.should_skip_tick_build("0xn", T0 + 1000.0));
    assert_eq!(fa.get_pre_filter_skipped(), skipped);
    fa.set_pre_filter(parse_age_ranges(Some(&json!([{"minAgeMinutes": 100.0}]))));
    fa.set_pre_filter(parse_age_ranges(Some(&json!([]))));
    assert!(fa.get_pre_filter().is_none());
    assert_eq!(fa.get_pre_filter_skipped(), skipped);
}

#[test]
fn t4i_emit_factors_and_apply_wallet_tick() {
    let mut fa = make_fa();
    register(&mut fa, "0xem", T0);
    let t1 = rich_tick("0xem", true, "0xa0", 1e-8, 0.1, T0 + 1000.0, 100, 0);
    let opts_off = ProcessOptions {
        emit_factors: false,
        defer_wallet: false,
    };
    let r = fa.process_tick(&t1, opts_off).unwrap().unwrap();
    assert!(r.factors.is_none());
    assert_eq!(fa.stats_ref().factors_emitted, 0);
    assert_eq!(fa.stats_ref().ticks_processed, 1);
    assert_eq!(fa.drain_events().len(), 0);

    let t2 = rich_tick("0xem", true, "0xa0", 1.1e-8, 0.2, T0 + 2000.0, 101, 1);
    let r2 = fa
        .process_tick(
            &t2,
            ProcessOptions {
                emit_factors: true,
                defer_wallet: true,
            },
        )
        .unwrap()
        .unwrap();
    assert!(r2.factors.is_some());
    assert_eq!(fa.stats_ref().factors_emitted, 1);
    let evs = fa.drain_events();
    assert_eq!(evs.len(), 1);
    assert_eq!(evs[0].tick.tx_hash.as_deref(), Some("0xem1"));

    // applyWalletTick emit false: no build, no event, counter increments.
    let w1 = rich_tick("0xem", true, "0xa0", 1.1e-8, 0.2, T0 + 2000.0, 101, 1);
    let aw_off = fa
        .apply_wallet_tick(
            &w1,
            ProcessOptions {
                emit_factors: false,
                defer_wallet: false,
            },
        )
        .unwrap();
    assert!(aw_off.is_none());
    assert_eq!(fa.stats_ref().factors_emitted, 1);
    assert_eq!(fa.drain_events().len(), 0);
    assert_eq!(fa.stats_ref().wallet_deferred_applied, Some(1));

    // applyWalletTick emit true: returns factors and emits one event.
    let aw_on = fa.apply_wallet_tick(&w1, ProcessOptions::js_default()).unwrap();
    assert!(aw_on.is_some());
    assert_eq!(fa.stats_ref().factors_emitted, 2);
    assert_eq!(fa.drain_events().len(), 1);
    assert_eq!(fa.stats_ref().wallet_deferred_applied, Some(2));

    // preFilter out-of-window + emit true: no build, no event, skip count +1.
    let mut fa = make_fa();
    register(&mut fa, "0xpf", T0);
    fa.set_pre_filter(Some(vec![AgeRange::from_number_bounds(5.0, 10.0)]));
    let tp = rich_tick("0xpf", true, "0xa0", 1e-8, 0.1, T0 + 1000.0, 200, 0);
    let rp = fa.process_tick(&tp, ProcessOptions::js_default()).unwrap().unwrap();
    assert!(rp.factors.is_none());
    assert_eq!(fa.stats_ref().factors_emitted, 0);
    assert_eq!(fa.drain_events().len(), 0);
    assert_eq!(fa.get_pre_filter_skipped(), 1);

    // emit false does not call build -> skipped unchanged.
    let mut fa = make_fa();
    register(&mut fa, "0xpf", T0);
    fa.set_pre_filter(Some(vec![AgeRange::from_number_bounds(5.0, 10.0)]));
    let _ = fa
        .process_tick(
            &tp,
            ProcessOptions {
                emit_factors: false,
                defer_wallet: false,
            },
        )
        .unwrap();
    assert_eq!(fa.get_pre_filter_skipped(), 0);
}

#[test]
fn t4i_organic_predicate_boundaries() {
    let good = |over: &str, val: f64| -> FactorMap {
        let mut f = FactorMap::new();
        let pairs = [
            ("tokenAgeSec", 3.0),
            ("actTotalBnb", 2.1),
            ("tradesPerSecSinceLaunch", 1.5),
            ("blockGapLe1Pct16", 80.0),
            ("bundle2WalletBnbSharePct", 60.0),
            ("firstBlockBuySupplyPct", 24.99),
            ("launchBundleClusterSharePct", 40.0),
            ("currentVsLaunchPct", 80.0),
            ("tradedBlkCount", 5.0),
            ("minMaxBlockSpan", 5.0),
            ("gmgnRouterBuySharePct", 60.0),
            ("riseSpeed", 450.0),
        ];
        for (k, v) in pairs {
            f.insert_number(k, if k == over { val } else { v });
        }
        f
    };
    assert!(is_organic_shape_matched(Some(&good("tokenAgeSec", 3.0))));
    assert!(!is_organic_shape_matched(Some(&good("tokenAgeSec", 2.999))));
    assert!(!is_organic_shape_matched(Some(&good("riseSpeed", 449.99))));
    assert!(is_organic_shape_matched(Some(&good("currentVsLaunchPct", 300.0))));
    assert!(!is_organic_shape_matched(Some(&good("currentVsLaunchPct", 300.001))));
    assert!(is_organic_shape_matched(Some(&good("firstBlockBuySupplyPct", 24.999))));
    assert!(!is_organic_shape_matched(Some(&good("firstBlockBuySupplyPct", 25.0))));
    assert!(is_organic_shape_matched(Some(&good("tradedBlkCount", 70.0))));
    assert!(!is_organic_shape_matched(Some(&good("tradedBlkCount", 70.001))));
    assert!(!is_organic_shape_matched(None));
    let mut f = good("tokenAgeSec", 3.0);
    f.fields.insert("riseSpeed".into(), FactorValue::Number(f64::NAN));
    assert!(!is_organic_shape_matched(Some(&f)));
    f.fields.insert("riseSpeed".into(), FactorValue::Str("450"));
    assert!(!is_organic_shape_matched(Some(&f)));
    f.fields.insert("riseSpeed".into(), FactorValue::Null);
    assert!(!is_organic_shape_matched(Some(&f)));
    f.fields.shift_remove("riseSpeed");
    assert!(!is_organic_shape_matched(Some(&f)));
}

#[test]
fn t4i_hot_path_and_source_guards() {
    let src_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src");
    let forbidden = [
        ".unwrap()",
        ".expect(",
        "panic!(",
        "unreachable!",
        "todo!(",
        "unimplemented!(",
        "SystemTime",
        "std::time",
        "Date.now",
        ".round()",
        "unsafe",
    ];
    let mut files = Vec::new();
    for entry in fs::read_dir(&src_dir).expect("read src") {
        let p = entry.expect("entry").path();
        if p.extension().map(|x| x == "rs").unwrap_or(false) {
            files.push(p);
        }
    }
    assert!(!files.is_empty());
    for p in files {
        let txt = fs::read_to_string(&p).expect("read src file");
        for f in forbidden {
            assert!(!txt.contains(f), "forbidden construct {:?} in {:?}", f, p);
        }
    }
    // subset/factor_map/full builder must not serialize or call each other.
    for name in ["subset.rs", "factor_map.rs", "keys.rs"] {
        let txt = fs::read_to_string(src_dir.join(name)).expect("read");
        assert!(!txt.contains("serde_json"), "serialization in {}", name);
        assert!(!txt.contains("std::time"), "clock in {}", name);
    }
    let subset = fs::read_to_string(src_dir.join("subset.rs")).expect("read subset");
    assert!(
        !subset.contains("build_factor_map_inner"),
        "subset path must not call full build"
    );
    assert!(
        !subset.contains("build_factor_map_with_needed"),
        "subset path must not call full build"
    );
    // Full build must not clone/filter a constructed full map (no extend(all)).
    let full_src = fs::read_to_string(src_dir.join("factor_map.rs")).expect("read full");
    assert!(!full_src.contains(".extend("), "no dynamic extend in full builder");
}

#[test]
fn t4i_round_fixed_fast_matches_to_fixed_reference() {
    let mut values = vec![
        0.0,
        -0.0,
        1.005,
        -1.005,
        2.675,
        9.995,
        0.0000004,
        -0.0000004,
        0.0000005,
        -0.0000005,
        123456789.987654321,
        -123456789.987654321,
        9_007_199_254_740_991.0,
        1e15 + 0.5,
        1e20,
        1e21,
        -1e21,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NAN,
        4.496173469e-9,
        5e-9,
    ];
    let mut u: u32 = 0x1234_5678;
    for i in 0..600 {
        u = u.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let a = (u as i32) as f64 / 1_000_000.0;
        let scale = match i % 5 {
            0 => 1.0,
            1 => 1e-4,
            2 => 1e4,
            3 => 1e8,
            _ => 1e-7,
        };
        values.push(a * scale);
        values.push(-a * scale);
    }
    for &digits in &[0usize, 1, 2, 3, 4, 6, 10, 15, 16, 20, 100, 101] {
        let d = jsnum::JsValue::Number(digits as f64);
        for &x in &values {
            let fast = richer_fa::util::round_fixed(x, digits);
            let expect = match jsnum::to_fixed(x, Some(&d)) {
                Ok(s) => jsnum::parse_float(&s),
                Err(_) => x,
            };
            let same = if fast.is_nan() && expect.is_nan() {
                true
            } else {
                fast.to_bits() == expect.to_bits()
            };
            assert!(
                same,
                "round_fixed mismatch x={:?} digits={}: fast={:?} ({:x}) ref={:?} ({:x})",
                x,
                digits,
                fast,
                fast.to_bits(),
                expect,
                expect.to_bits()
            );
        }
    }
}

fn setup_custom_fa(
    token: &str,
    now: f64,
    activity: Vec<Value>,
    rel_trend: Vec<Value>,
) -> FactorAggregator {
    let mut fa = make_fa();
    register(&mut fa, token, T0);
    let st = fa.get_token_state_mut(token).expect("state");
    st.total_supply = 1_000_000_000.0;
    st.last_implied_bnb_usd = 600.0;
    st.current_price_bnb = 4e-9;
    st.first_price_bnb = 4e-9;
    st._first_buy_price_bnb = 4e-9;
    st.highest_price_bnb = 5e-9;
    st._rel_price_bnb = 4e-9;
    st._rel_first_price_bnb = 3e-9;
    st._rel_highest_price_bnb = 5e-9;
    st._min_rel_price_bnb = 2e-9;
    st._price_series = vec![
        PriceSeriesPoint { bucket: 0, price: 3e-9 },
        PriceSeriesPoint { bucket: 10, price: 4e-9 },
    ];
    st._activity_events = activity;
    st._rel_price_trend = rel_trend;
    let _ = now;
    fa
}

#[test]
fn t4i_sparse_activity_and_chg_subset_match_full() {
    let now = T0 + 120_000.0;
    let activity = vec![
        json!({"ts": now - 100_000.0, "w": "0xa0", "buy": true, "bnb": 0.1, "bn": 5, "li": 1}),
        json!({"ts": now - 40_000.0, "w": "0xa1", "buy": true, "bnb": 0.2, "bn": 6, "li": 2}),
        json!({"ts": now - 20_000.0, "w": "0xa0", "buy": false, "bnb": 0.3, "bn": 7, "li": 3}),
        json!({"ts": now - 5_000.0, "w": "0xa2", "buy": true, "bnb": "0.4", "bn": 8, "li": 4}),
        json!({"ts": now + 1_000.0, "w": "0xa1", "buy": true, "bnb": 0.6, "bn": 10, "li": 1}),
    ];
    let rel = vec![
        json!({"ts": T0 + 60_000.0, "price": 2e-9, "blk": 1}),
        json!({"ts": T0 + 70_000.0, "price": 1e-9, "blk": 2}),
        json!({"ts": T0 + 65_000.0, "price": 3e-9, "blk": 3}),
        json!({"ts": T0 + 100_000.0, "price": 4e-9, "blk": 4}),
    ];
    let token = "0xtest_sparse";
    let mut fa = setup_custom_fa(token, now, activity, rel);
    let full = fa.build_factor_map(token, now).expect("full");
    let keys = [
        "age", "tokenAgeSec", "currentPriceBnb", "marketCap",
        "tradesPerSecSinceLaunch", "actTotalBnb30s", "chg5Pct", "max10sDropPct",
        "actTotalBnb", "actTotalBnb15s", "actTotalBnb60s", "actTotalBnb90s",
        "actTotalBnb300s", "actTotalBnb60Ex15", "buyTickBnb", "chg10Pct", "chg30Pct",
    ];
    let req: Vec<String> = keys.iter().map(|k| (*k).to_string()).collect();
    let sub = fa
        .build_trigger_factor_map(token, now, Some(&req))
        .expect("call")
        .expect("subset");
    for k in keys {
        let a = full.get(k).expect("full key");
        let b = sub.get(k).expect("subset key");
        assert_factor_is(k, a, b);
    }
    assert_eq!(sub.get("buyTickBnb"), full.get("buyTickBnb"));

    // chg fallback to first point when no ts <= cutoff; non-positive last -> null.
    let rel_fallback = vec![
        json!({"ts": T0 + 100_000.0, "price": 2e-9, "blk": 1}),
        json!({"ts": T0 + 101_000.0, "price": 1e-9, "blk": 2}),
    ];
    let now_fb = T0 + 102_000.0;
    let mut fa_fb = setup_custom_fa("0xfb", now_fb, vec![], rel_fallback);
    let full_fb = fa_fb.build_factor_map("0xfb", now_fb).expect("full fb");
    let req_fb = vec!["chg5Pct".to_string(), "chg10Pct".to_string()];
    let sub_fb = fa_fb
        .build_trigger_factor_map("0xfb", now_fb, Some(&req_fb))
        .expect("call")
        .expect("subset fb");
    for k in ["chg5Pct", "chg10Pct"] {
        assert_factor_is(k, full_fb.get(k).unwrap(), sub_fb.get(k).unwrap());
    }
    let rel_nonpos = vec![
        json!({"ts": T0 + 100_000.0, "price": 2e-9, "blk": 1}),
        json!({"ts": T0 + 101_000.0, "price": 0.0, "blk": 2}),
    ];
    let mut fa_np = setup_custom_fa("0xnp", now_fb, vec![], rel_nonpos);
    let full_np = fa_np.build_factor_map("0xnp", now_fb).expect("full np");
    let sub_np = fa_np
        .build_trigger_factor_map("0xnp", now_fb, Some(&req_fb))
        .expect("call")
        .expect("subset np");
    for k in ["chg5Pct", "chg10Pct"] {
        assert_factor_is(k, full_np.get(k).unwrap(), sub_np.get(k).unwrap());
    }

    // Tie at max ts uses bn/li sequential anchor rule; sell at unique max -> null.
    let activity_tie = vec![
        json!({"ts": now + 5_000.0, "w": "0xa0", "buy": true, "bnb": 0.2, "bn": 9, "li": 1}),
        json!({"ts": now + 5_000.0, "w": "0xa1", "buy": true, "bnb": 0.7, "bn": 9, "li": 2}),
        json!({"ts": now + 5_000.0, "w": "0xa2", "buy": false, "bnb": 0.8, "bn": 9, "li": 3}),
        json!({"ts": now + 5_000.0, "w": "0xa0", "buy": true, "bnb": 0.9, "bn": 5, "li": 9}),
    ];
    let mut fa_tie = setup_custom_fa("0xtie", now, activity_tie, vec![]);
    let full_tie = fa_tie.build_factor_map("0xtie", now).expect("full tie");
    let req_tie = vec!["buyTickBnb".to_string(), "actTotalBnb30s".to_string()];
    let sub_tie = fa_tie
        .build_trigger_factor_map("0xtie", now, Some(&req_tie))
        .expect("call")
        .expect("subset tie");
    assert_factor_is("tie buyTickBnb", full_tie.get("buyTickBnb").unwrap(), sub_tie.get("buyTickBnb").unwrap());

    let activity_sell = vec![
        json!({"ts": now - 1000.0, "w": "0xa0", "buy": true, "bnb": 0.1, "bn": 1, "li": 1}),
        json!({"ts": now + 1000.0, "w": "0xa1", "buy": false, "bnb": 0.2, "bn": 2, "li": 2}),
    ];
    let mut fa_sell = setup_custom_fa("0xsell", now, activity_sell, vec![]);
    let full_sell = fa_sell.build_factor_map("0xsell", now).expect("full sell");
    let req_sell = vec!["buyTickBnb".to_string()];
    let sub_sell = fa_sell
        .build_trigger_factor_map("0xsell", now, Some(&req_sell))
        .expect("call")
        .expect("subset sell");
    assert_factor_is("sell buyTickBnb", full_sell.get("buyTickBnb").unwrap(), sub_sell.get("buyTickBnb").unwrap());
    assert!(matches!(sub_sell.get("buyTickBnb"), Some(FactorValue::Null)));
}

#[test]
fn t4i_crowd_grouping_fast_matches_reference() {
    let now = T0 + 120_000.0;
    let events = vec![
        json!({"ts": now - 1000.0, "buy": true, "bnb": 0.1234567, "bn": 100}),
        json!({"ts": now - 2000.0, "buy": true, "bnb": 0.1234567, "bn": "100"}),
        json!({"ts": now - 3000.0, "buy": true, "bnb": 0.1234567, "bn": " 100"}),
        json!({"ts": now - 4000.0, "buy": true, "bnb": 0.0000004, "bn": 101}),
        json!({"ts": now - 5000.0, "buy": true, "bnb": -0.0000004, "bn": 102}),
        json!({"ts": now - 6000.0, "buy": true, "bnb": 0.1234567, "bn": 0}),
        json!({"ts": now - 7000.0, "buy": true, "bnb": 0.1234567, "bn": {"$jsNumber": "-0"}}),
        json!({"ts": now - 8000.0, "buy": true, "bnb": {"$jsNumber": "NaN"}, "bn": 103}),
        json!({"ts": now - 9000.0, "buy": true, "bnb": {"$jsNumber": "NaN"}, "bn": 104}),
        json!({"ts": now - 10000.0, "buy": true, "bnb": 0.1, "bn": null}),
        json!({"ts": now - 11000.0, "buy": true, "bnb": 0.1}),
        json!({"ts": now - 12000.0, "buy": false, "bnb": 0.1, "bn": 200}),
        json!({"ts": now - 31000.0, "buy": true, "bnb": 0.1, "bn": 201}),
        json!({"ts": now + 1.0, "buy": true, "bnb": 0.1, "bn": 202}),
    ];
    let token = "0xcrowd";
    let fa = setup_custom_fa(token, now, events.clone(), vec![]);
    let actual = {
        let st = fa.get_token_state(token).expect("state");
        richer_fa::activity::crowd_wallets_30s(st, now)
    };
    // Reference: literal JS `String(e.bn) + '|' + Number(e.bnb).toFixed(6)`.
    let mut groups = std::collections::HashSet::new();
    for e in &events {
        let buy = e.get("buy").and_then(|v| v.as_bool()).unwrap_or(false);
        let ts = jsnum::to_number_value(&jsnum::decode_value(e.get("ts").unwrap()));
        if !buy || ts < now - 30000.0 || ts > now {
            continue;
        }
        let bn = match e.get("bn") {
            None | Some(Value::Null) => continue,
            Some(v) if jsnum::decode_value(v).is_nullish() => continue,
            Some(v) => jsnum::to_string_value(&jsnum::decode_value(v)),
        };
        let bnb_v = e.get("bnb").cloned().unwrap_or(Value::Null);
        let bnb_num = jsnum::to_number_value(&jsnum::decode_value(&bnb_v));
        let fixed = match jsnum::to_fixed(bnb_num, Some(&jsnum::JsValue::Number(6.0))) {
            Ok(s) => s,
            Err(_) => "NaN".to_string(),
        };
        groups.insert(format!("{}|{}", bn, fixed));
    }
    let expect = if groups.is_empty() {
        None
    } else {
        Some(groups.len() as i64)
    };
    assert_eq!(actual, expect);
    assert_eq!(actual, Some(7));
}

#[test]
fn t4i_prefilter_nan_created_at_matches_build_and_skip() {
    // JS `state.createdAtMs ? ... : 0` treats NaN as falsy: age=0.
    // preFilter [2,10] => out-of-window => skip=true and build=None (+1 each).
    let mut fa = make_fa();
    register(&mut fa, "0xn", T0);
    fa.patch_state_encoded(
        "0xn",
        &[(
            "createdAtMs".to_string(),
            json!({"$jsNumber": "NaN"}),
        )],
    )
    .expect("patch");
    fa.set_pre_filter(Some(vec![AgeRange::from_number_bounds(2.0, 10.0)]));
    let now = T0 + 5000.0;
    for pass in 0..2 {
        let before = fa.get_pre_filter_skipped();
        let skip = fa.should_skip_tick_build("0xn", now);
        assert!(skip, "pass {} shouldSkip must be true for NaN createdAtMs", pass);
        assert_eq!(fa.get_pre_filter_skipped(), before + 1);
        let built = fa.build_factor_map("0xn", now);
        assert!(built.is_none(), "pass {} build must be None", pass);
        assert_eq!(fa.get_pre_filter_skipped(), before + 2);
        let req = vec!["age".to_string(), "actTotalBnb30s".to_string()];
        let sub = fa
            .build_trigger_factor_map("0xn", now, Some(&req))
            .expect("call");
        assert!(sub.is_none(), "pass {} subset must be None", pass);
        assert_eq!(fa.get_pre_filter_skipped(), before + 3);
    }

    // In-window comparison: age=0 falls in [-1,1] => skip=false / build=Some.
    let mut fa = make_fa();
    register(&mut fa, "0xni", T0);
    fa.patch_state_encoded(
        "0xni",
        &[("createdAtMs".to_string(), json!({"$jsNumber": "NaN"}))],
    )
    .expect("patch");
    fa.set_pre_filter(Some(vec![AgeRange::from_number_bounds(-1.0, 1.0)]));
    let before = fa.get_pre_filter_skipped();
    assert!(!fa.should_skip_tick_build("0xni", now));
    assert_eq!(fa.get_pre_filter_skipped(), before);
    let built = fa.build_factor_map("0xni", now);
    assert!(built.is_some());
    assert_eq!(fa.get_pre_filter_skipped(), before);
    assert_eq!(built.unwrap().get("age"), Some(&FactorValue::Number(0.0)));
}
