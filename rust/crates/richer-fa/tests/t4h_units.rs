#![recursion_limit = "256"]
//! M1-T4h unit tests: 67-key injection projections (narrative / issuer /
//! cheat / bpHolderConcentration / CD381 anchor / factorPreBuy), 4 snapshot
//! channel + config static APIs, malformed-input quirks and shared lifecycle.

use std::sync::{Arc, Mutex};

use indexmap::IndexSet;
use richer_core::jsnum;
use richer_core::launch_price::FOURMEME_LAUNCH_PRICE_BNB as FM;
use richer_fa::types::{
    FaTick, FactorValue, ProcessOptions, TokenInfo, T4H_KEY_HASH, T4H_KEYS,
};
use richer_fa::{FaConfig, FactorAggregator, FactorMap, NarrativeFactorConfig, SharedFaState};
use serde_json::{json, Value};

const T0: f64 = 1_700_000_000_000.0;

fn make_shared() -> Arc<Mutex<SharedFaState>> {
    Arc::new(Mutex::new(SharedFaState::default()))
}

fn make_fa_with(shared: &Arc<Mutex<SharedFaState>>) -> FactorAggregator {
    FactorAggregator::new_simple(FaConfig::default(), Arc::clone(shared))
}

fn make_fa() -> FactorAggregator {
    make_fa_with(&make_shared())
}

fn register(fa: &mut FactorAggregator, token: &str) {
    fa.register_token(
        token,
        &TokenInfo {
            created_at_ms: Some(T0),
            total_supply: Some(1e9),
            platform: Some("fourmeme".to_string()),
            ..Default::default()
        },
        T0,
    );
}

fn build(fa: &mut FactorAggregator, token: &str, now: f64) -> FactorMap {
    fa.build_factor_map(token, now).expect("factor map")
}

fn mk_tick(
    token: &str,
    price: f64,
    ts: f64,
    blk: i64,
    li: i64,
) -> FaTick {
    FaTick {
        token_address: token.to_string(),
        trade_type: Some(jsnum::JsValue::Str("buy".to_string())),
        trader_address: Some("0xt".to_string()),
        sender_address: Some("0xt".to_string()),
        price_bnb: price,
        price_usd: Some(price * 745.0),
        bnb_amount: 0.01,
        token_amount: 1e6,
        block_number: Some(blk),
        timestamp: Some(ts),
        tx_hash: Some(format!("0x{}_{}", token, ts)),
        log_index: Some(li),
        price_outlier: Some(false),
        ..Default::default()
    }
}

fn push_tick(fa: &mut FactorAggregator, token: &str, price: f64, ts: f64, blk: i64, li: i64) {
    let tick = mk_tick(token, price, ts, blk, li);
    fa.process_tick(&tick, ProcessOptions { emit_factors: false, defer_wallet: false })
        .expect("tick");
}

fn assert_null(f: &FactorMap, key: &str) {
    match f.get(key) {
        Some(FactorValue::Null) => {}
        other => panic!("expected {} null, got {:?}", key, other),
    }
}

fn assert_num(f: &FactorMap, key: &str, want: f64) {
    match f.get(key) {
        Some(FactorValue::Number(x)) => {
            assert!(
                (*x == want) || (x.is_nan() && want.is_nan()),
                "{}: got {} want {}",
                key,
                x,
                want
            );
        }
        other => panic!("expected {} number {}, got {:?}", key, want, other),
    }
}

fn assert_str(f: &FactorMap, key: &str, want: &str) {
    match f.get(key) {
        Some(FactorValue::StrOwned(s)) => assert_eq!(s, want, "{}", key),
        Some(FactorValue::Str(s)) => assert_eq!(*s, want, "{}", key),
        other => panic!("expected {} string {:?}, got {:?}", key, want, other),
    }
}

fn assert_bool(f: &FactorMap, key: &str, want: bool) {
    match f.get(key) {
        Some(FactorValue::Bool(b)) => assert_eq!(*b, want, "{}", key),
        other => panic!("expected {} bool {}, got {:?}", key, want, other),
    }
}

fn assert_undef(f: &FactorMap, key: &str) {
    match f.get(key) {
        Some(FactorValue::Undefined) => {}
        other => panic!("expected {} undefined, got {:?}", key, other),
    }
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
fn t4h_key_list_and_hash() {
    assert_eq!(T4H_KEYS.len(), 67);
    let unique: IndexSet<&str> = T4H_KEYS.iter().copied().collect();
    assert_eq!(unique.len(), 67, "T4H_KEYS has duplicates");
    let mut sorted = T4H_KEYS.to_vec();
    sorted.sort();
    assert_eq!(
        sha256_hex(sorted.join("\n").as_bytes()),
        T4H_KEY_HASH
    );
    assert_eq!(
        T4H_KEY_HASH,
        "8246f95ea1b2cb47a359ec7d2eb49e2fb628fabf269287a53861ada01cbd8a00"
    );
    // Cross-slice ownership: no gmgnEntry* key; no priceBackToAlmostLaunch.
    for k in T4H_KEYS {
        assert!(!k.starts_with("gmgnEntry"), "{} belongs to T4d", k);
        assert_ne!(k, "priceBackToAlmostLaunch");
    }
}

#[test]
fn t4h_default_golden_and_own_properties() {
    let mut fa = make_fa();
    register(&mut fa, "0xdef");
    let f = build(&mut fa, "0xdef", T0 + 60000.0);
    let zeros = [
        "cheatBlocked",
        "cheatStrongbackerLike",
        "cheatUnhealthyGrades",
        "narrativeRetryDue",
        "narrativeRounds",
    ];
    for k in T4H_KEYS {
        assert!(f.get(k).is_some(), "missing own-property {}", k);
        if zeros.contains(&k) {
            assert_num(&f, k, 0.0);
        } else {
            assert_null(&f, k);
        }
    }
    assert_eq!(f.len(), 467);

    // With a tick but no injection: identical defaults.
    let mut fa2 = make_fa();
    register(&mut fa2, "0xdef2");
    push_tick(&mut fa2, "0xdef2", FM, T0 + 1000.0, 1, 0);
    let f2 = build(&mut fa2, "0xdef2", T0 + 2000.0);
    for k in T4H_KEYS {
        assert!(f2.get(k).is_some(), "missing own-property {} after tick", k);
        let a = f.get(k).unwrap().to_json();
        let b = f2.get(k).unwrap().to_json();
        assert_eq!(a, b, "default changed after tick for {}", k);
    }
}

#[test]
fn t4h_probe_get_factor_keys_490_sha() {
    let mut fa = make_fa();
    let keys = fa.get_factor_keys(T0);
    assert_eq!(keys.len(), 490, "probe full key count");
    let mut sorted: Vec<String> = keys.iter().cloned().collect();
    sorted.sort();
    assert_eq!(
        sha256_hex(sorted.join("\n").as_bytes()),
        "07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039"
    );
    for k in T4H_KEYS {
        assert!(keys.contains(k), "probe missing T4h key {}", k);
    }
}

#[test]
fn t4h_narrative_projection_and_retry_truth_table() {
    let shared = make_shared();
    let mut fa = make_fa_with(&shared);
    register(&mut fa, "0xdef");
    let now = T0 + 50000.0;

    // P2 full snapshot.
    assert!(fa.set_narrative_factors(
        Some("0xdef"),
        json!({
            "rating": 2, "rounds": 1, "completedAt": T0 + 1500.0,
            "accountOnly": false, "corpusEmpty": false, "inFlight": false,
            "category": "project", "superIp": 1, "recognizedEntitySlogan": 0
        })
    ));
    let f = build(&mut fa, "0xdef", T0 + 2000.0);
    assert_num(&f, "narrativeRating", 2.0);
    assert_num(&f, "narrativeRounds", 1.0);
    assert_str(&f, "narrativeCategory", "project");
    assert_num(&f, "narrativeSuperIp", 1.0);
    assert_num(&f, "narrativeSuperIpSlogan", 0.0);
    assert_num(&f, "narrativeRetryDue", 0.0);

    let check = |shared: &Arc<Mutex<SharedFaState>>, snap: Value, at: f64| -> FactorMap {
        let mut fa = make_fa_with(shared);
        register(&mut fa, "0xdef");
        assert!(fa.set_narrative_factors(Some("0xdef"), snap));
        build(&mut fa, "0xdef", at)
    };

    // retryDue truth table (fresh shared per case for isolation).
    let fresh = make_shared();
    let base = json!({"rating": 1, "rounds": 1, "completedAt": T0, "accountOnly": true, "inFlight": false});
    assert_num(&check(&fresh, base.clone(), now), "narrativeRetryDue", 1.0);
    let mut s = base.clone();
    s["inFlight"] = json!(true);
    assert_num(&check(&fresh, s, now), "narrativeRetryDue", 0.0);
    for inflight in [json!(null), json!(0), json!("false")] {
        let mut s = base.clone();
        s["inFlight"] = inflight;
        assert_num(&check(&fresh, s, now), "narrativeRetryDue", 1.0);
    }
    let mut s = base.clone();
    s["accountOnly"] = json!(false);
    assert_num(&check(&fresh, s, now), "narrativeRetryDue", 0.0);
    for rating in [json!(3), json!(9), json!("1"), json!(null), json!(true)] {
        let mut s = base.clone();
        s["rating"] = rating;
        assert_num(&check(&fresh, s.clone(), now), "narrativeRetryDue", 0.0);
    }
    // boundary 9999 / 10000.
    let mut s = base.clone();
    s["rounds"] = json!(2);
    assert_num(&check(&fresh, s.clone(), T0 + 9999.0), "narrativeRetryDue", 0.0);
    assert_num(&check(&fresh, s, T0 + 10000.0), "narrativeRetryDue", 1.0);

    // corpusEmpty arm (noCorpus 10s / max 10).
    let nc = json!({"rating": 1, "rounds": 9, "completedAt": T0, "accountOnly": false, "corpusEmpty": true, "inFlight": false});
    assert_num(&check(&fresh, nc.clone(), T0 + 9999.0), "narrativeRetryDue", 0.0);
    assert_num(&check(&fresh, nc.clone(), T0 + 10000.0), "narrativeRetryDue", 1.0);
    let mut nc10 = nc.clone();
    nc10["rounds"] = json!(10);
    assert_num(&check(&fresh, nc10, T0 + 10000.0), "narrativeRetryDue", 0.0);

    // both arms true -> accountOnly arm wins (max 3).
    let both = json!({"rating": 1, "rounds": 2, "completedAt": T0, "accountOnly": true, "corpusEmpty": true, "inFlight": false});
    assert_num(&check(&fresh, both.clone(), T0 + 10000.0), "narrativeRetryDue", 1.0);
    let mut both3 = both.clone();
    both3["rounds"] = json!(3);
    assert_num(&check(&fresh, both3, T0 + 10000.0), "narrativeRetryDue", 0.0);

    // completedAt non-finite / non-number / future.
    for completed in [
        json!(null),
        json!({"$jsNumber": "NaN"}),
        json!({"$jsNumber": "Infinity"}),
        json!("1700000000000"),
        json!(T0 + 100000.0),
    ] {
        let mut s = base.clone();
        s["completedAt"] = completed;
        assert_num(&check(&fresh, s, now), "narrativeRetryDue", 0.0);
    }

    // malformed rounds (P15): null/''/false -> retry 1; missing/undefined -> 0.
    let mut s = base.clone();
    s["rounds"] = json!(null);
    let f = check(&fresh, s, now);
    assert_num(&f, "narrativeRetryDue", 1.0);
    assert_num(&f, "narrativeRounds", 0.0);
    let mut s = base.clone();
    s.as_object_mut().unwrap().remove("rounds");
    let f = check(&fresh, s, now);
    assert_num(&f, "narrativeRetryDue", 0.0);
    assert_num(&f, "narrativeRounds", 0.0);
    let mut s = base.clone();
    s["rounds"] = json!({"$jsUndefined": true});
    let f = check(&fresh, s, now);
    assert_num(&f, "narrativeRetryDue", 0.0);
    assert_num(&f, "narrativeRounds", 0.0);
    let mut s = base.clone();
    s["rounds"] = json!("");
    let f = check(&fresh, s, now);
    assert_num(&f, "narrativeRetryDue", 1.0);
    assert_str(&f, "narrativeRounds", "");
    let mut s = base.clone();
    s["rounds"] = json!(false);
    let f = check(&fresh, s, now);
    assert_num(&f, "narrativeRetryDue", 1.0);
    assert_bool(&f, "narrativeRounds", false);
    let mut s = base.clone();
    s["rounds"] = json!({"$jsNumber": "-0"});
    let f = check(&fresh, s, now);
    assert_num(&f, "narrativeRetryDue", 1.0);
    match f.get("narrativeRounds") {
        Some(FactorValue::Number(x)) => assert!(*x == 0.0 && x.is_sign_negative()),
        other => panic!("expected -0, got {:?}", other),
    }
}

#[test]
fn t4h_narrative_config_validation_and_defaults() {
    let shared = make_shared();
    let fa = make_fa_with(&shared);
    let d = fa.narrative_factor_defaults();
    assert_eq!(d.interval_ms, 10000.0);
    assert_eq!(d.max_analyses, 3.0);
    assert_eq!(d.no_corpus_interval_ms, 10000.0);
    assert_eq!(d.no_corpus_max_analyses, 10.0);
    assert_eq!(
        d.to_value(),
        json!({
            "intervalMs": 10000, "maxAnalyses": 3,
            "noCorpusIntervalMs": 10000, "noCorpusMaxAnalyses": 10
        })
    );
    // Fresh copy semantics: mutating local copy does not affect defaults.
    let mut copy = fa.narrative_factor_defaults();
    copy.interval_ms = 1.0;
    assert_eq!(copy.interval_ms, 1.0);
    assert_eq!(fa.narrative_factor_defaults(), NarrativeFactorConfig::default());

    let mut fa2 = make_fa_with(&shared);
    register(&mut fa2, "0xcfg");
    let snap = json!({"rating": 1, "rounds": 1, "completedAt": T0, "accountOnly": true});

    // Locked config (backtest): Infinity interval / 0 max -> retryDue 0.
    fa2.set_narrative_factor_config(&json!({
        "intervalMs": {"$jsNumber": "Infinity"},
        "maxAnalyses": 0,
        "noCorpusIntervalMs": {"$jsNumber": "Infinity"},
        "noCorpusMaxAnalyses": 0
    }));
    let c = fa2.narrative_factor_config();
    assert_eq!(c.interval_ms, f64::INFINITY);
    assert_eq!(c.max_analyses, 0.0);
    assert_eq!(c.no_corpus_interval_ms, f64::INFINITY);
    assert_eq!(c.no_corpus_max_analyses, 0.0);
    fa2.set_narrative_factors(Some("0xcfg"), snap.clone());
    let f = build(&mut fa2, "0xcfg", T0 + 1e9);
    assert_num(&f, "narrativeRetryDue", 0.0);

    // Reset to defaults via fresh shared; partial injection keeps other keys.
    let shared2 = make_shared();
    let mut fa3 = make_fa_with(&shared2);
    register(&mut fa3, "0xc2");
    fa3.set_narrative_factor_config(&json!({"intervalMs": 5000}));
    let c = fa3.narrative_factor_config();
    assert_eq!(c.interval_ms, 5000.0);
    assert_eq!(c.max_analyses, 3.0);
    assert_eq!(c.no_corpus_interval_ms, 10000.0);
    assert_eq!(c.no_corpus_max_analyses, 10.0);
    fa3.set_narrative_factors(Some("0xc2"), snap.clone());
    assert_num(&build(&mut fa3, "0xc2", T0 + 4999.0), "narrativeRetryDue", 0.0);
    assert_num(&build(&mut fa3, "0xc2", T0 + 5000.0), "narrativeRetryDue", 1.0);

    // Invalid values are rejected per-key (current values unchanged).
    fa3.set_narrative_factor_config(&json!({
        "intervalMs": 0, "maxAnalyses": -1,
        "noCorpusIntervalMs": -5, "noCorpusMaxAnalyses": 1.5
    }));
    let c = fa3.narrative_factor_config();
    assert_eq!(c.interval_ms, 5000.0);
    assert_eq!(c.max_analyses, 3.0);
    assert_eq!(c.no_corpus_interval_ms, 10000.0);
    assert_eq!(c.no_corpus_max_analyses, 10.0);
    fa3.set_narrative_factor_config(&json!({
        "intervalMs": {"$jsNumber": "NaN"}, "maxAnalyses": 2.5
    }));
    assert_eq!(fa3.narrative_factor_config().interval_ms, 5000.0);
    assert_eq!(fa3.narrative_factor_config().max_analyses, 3.0);
    fa3.set_narrative_factor_config(&json!({"intervalMs": "x"}));
    assert_eq!(fa3.narrative_factor_config().interval_ms, 5000.0);

    // Positive fractional interval accepted; 0 / 1 boundary.
    fa3.set_narrative_factor_config(&json!({"intervalMs": 0.5}));
    assert_eq!(fa3.narrative_factor_config().interval_ms, 0.5);
    assert_num(&build(&mut fa3, "0xc2", T0), "narrativeRetryDue", 0.0);
    assert_num(&build(&mut fa3, "0xc2", T0 + 1.0), "narrativeRetryDue", 1.0);

    // Falsy cfg is a no-op.
    fa3.set_narrative_factor_config(&json!(null));
    fa3.set_narrative_factor_config(&json!(0));
    fa3.set_narrative_factor_config(&json!(false));
    fa3.set_narrative_factor_config(&json!(""));
    fa3.set_narrative_factor_config(&Value::Null);
    assert_eq!(fa3.narrative_factor_config().interval_ms, 0.5);

    // Config is module-level shared across instances.
    let fa4 = make_fa_with(&shared2);
    assert_eq!(fa4.narrative_factor_config().interval_ms, 0.5);
    assert_eq!(fa4.narrative_factor_config().interval_ms, 0.5);
}

#[test]
fn t4h_issuer_states_and_undefined() {
    let shared = make_shared();
    let mut fa = make_fa_with(&shared);
    register(&mut fa, "0xiss");
    let mut fa_other = make_fa_with(&shared);
    fa_other.register_token(
        "0xother",
        &TokenInfo {
            created_at_ms: Some(T0),
            total_supply: Some(1e9),
            platform: Some("fourmeme".to_string()),
            ..Default::default()
        },
        T0,
    );

    // No snapshot -> null.
    let f = build(&mut fa, "0xiss", T0 + 1000.0);
    assert_null(&f, "issuerAccountState");

    for (state, want) in [
        (json!("active"), json!("active")),
        (json!("deleted"), json!("deleted")),
        (json!("tweets_gone"), json!("tweets_gone")),
        (json!("unknown"), Value::Null),
        (json!(null), Value::Null),
        (json!(""), json!("")),
        (json!(123), json!(123)),
        (json!({"$jsUndefined": true}), json!({"$jsUndefined": true})),
    ] {
        assert!(fa.set_account_health_factors(Some("0xiss"), json!({"state": state.clone()})));
        let f = build(&mut fa, "0xiss", T0 + 1000.0);
        assert_eq!(
            f.get("issuerAccountState").unwrap().to_json(),
            want,
            "state {:?}",
            state
        );
    }

    // Getter retains unknown raw snapshot.
    fa.set_account_health_factors(Some("0xiss"), json!({"state": "unknown"}));
    assert_eq!(
        fa.get_account_health_factors(Some("0xiss")),
        Some(json!({"state": "unknown"}))
    );

    // Missing state -> own-property undefined.
    fa.set_account_health_factors(Some("0xiss"), json!({}));
    assert_undef(&build(&mut fa, "0xiss", T0 + 1000.0), "issuerAccountState");

    // Non-object truthy snapshot -> undefined.
    fa.set_account_health_factors(Some("0xiss"), json!("deleted"));
    assert_undef(&build(&mut fa, "0xiss", T0 + 1000.0), "issuerAccountState");

    // Falsy snapshot -> null.
    for snap in [json!(null), json!(false), json!(0), json!("")] {
        fa.set_account_health_factors(Some("0xiss"), snap.clone());
        assert_null(&build(&mut fa, "0xiss", T0 + 1000.0), "issuerAccountState");
        // getter truthy filter returns None.
        assert_eq!(fa.get_account_health_factors(Some("0xiss")), None);
    }

    // Isolated token unaffected.
    assert_null(&build(&mut fa_other, "0xother", T0 + 1000.0), "issuerAccountState");
}

#[test]
fn t4h_cheat_projection_full_and_retired_passthrough() {
    let shared = make_shared();
    let mut fa = make_fa_with(&shared);
    register(&mut fa, "0xfull");
    push_tick(&mut fa, "0xfull", FM, T0 + 1000.0, 1, 0);
    push_tick(&mut fa, "0xfull", FM * 1.6, T0 + 2000.0, 2, 1);

    let full = json!({
      "levels": {
        "equalAmountSplit": 2, "coordinatedSellBack": null, "creatorFrontRun": 1, "sellDispersion": 0,
        "stallBurstWave": 1, "amountTiering": null, "sameBlockBuyWave": 3, "insiderSupplySell": null,
        "slowGrindPump": 2, "washPair": 3, "activityLevel": 0, "bundledDominance": 2,
        "holdingsBalance": 3, "abnormalBehavior": 2, "burstSpikeConcentration": 3, "strongBackerPressure": 3
      },
      "anchors": {
        "sameBlockHoldPct": 66.1, "equalBandHoldPct": 57.2, "sameBlockHoldCircPct": 12, "equalBandHoldCircPct": 7,
        "buyerWalletCount": 12, "washPairCount": 10, "washPairSellPct": 95.1, "washPairBuyPct": 27.3,
        "top1HoldSupplyPct": 25.6, "top1HoldCircPct": 53.4, "top2HoldSupplyPct": 9.4,
        "top1Top2HoldSupplyPct": 35.0, "top1Top2FirstBuyGapSec": 1, "posHolderCount": 23,
        "top1Top2HoldCircPct": 76.1, "top3HoldCircPct": 78.5, "clusterHoldSupplyPct": 14.5,
        "t1PlusClusterSupplyPct": 40.1, "burstMaxGapSec": 65, "burstWaveBuyBnb": 1.02,
        "burstWaveWallets": 5, "noBuySellPct": 63.3, "insiderSellPct": 12.5, "insiderSellBuyPct": 2.5,
        "insiderSellWallets": 3, "noBuySellWalletsExCreator": 4, "noBuySellVolumePctExCreator": 33.3,
        "maxBlockBuyCount": 8, "maxBlockBuyPct": 58.8, "maxBlockPreGapSec": 412, "sameAmountWalletPct": 66.7,
        "creatorPeakHoldSupplyPct": 35.2, "spikeBuyPctInBurst": 99.3, "spikeHoldPctAll": 96.7,
        "anchorBuySellRatio": 4.74, "routerEntryBuyPct": 42.9, "exactEqualBlockBuyPct": 18.2
      },
      "grade": "unhealthy", "unhealthyGrades": 2, "blocked": false, "strongbackerLike": 1,
      "codeLevels": { "washPair": {"level": 3}, "insiderSupplySell": {"level": 1} }
    });
    assert!(fa.set_cheat_factors(Some("0xfull"), full));
    let f = build(&mut fa, "0xfull", T0 + 3000.0);
    assert_num(&f, "currentVsLaunchPct", 60.0);
    // grade 3
    assert_num(&f, "cheatGrade", 1.0);
    assert_num(&f, "cheatUnhealthyGrades", 2.0);
    assert_num(&f, "cheatBlocked", 0.0);
    assert_num(&f, "cheatWashPairCodeLevel", 3.0);
    assert_num(&f, "cheatInsiderSupplyCodeLevel", 1.0);
    // levels 16
    let levels = [
        ("cheatEqualAmountSplit", 2.0), ("cheatCoordinatedSellBack", f64::NAN),
        ("cheatCreatorFrontRun", 1.0), ("cheatSellDispersion", 0.0),
        ("cheatStallBurstWave", 1.0), ("cheatAmountTiering", f64::NAN),
        ("cheatSameBlockBuyWave", 3.0), ("cheatInsiderSupplySell", f64::NAN),
        ("cheatSlowGrindPump", 2.0), ("cheatWashPair", 3.0),
        ("cheatHoldingsBalance", 3.0), ("cheatBurstSpikeConcentration", 3.0),
        ("cheatStrongBackerPressure", 3.0), ("cheatActivityLevel", 0.0),
        ("cheatBundledDominance", 2.0), ("cheatAbnormalBehaviorRatio", 2.0),
    ];
    for (k, v) in levels {
        if v.is_nan() {
            assert_null(&f, k);
        } else {
            assert_num(&f, k, v);
        }
    }
    // anchors 34
    let anchors = [
        ("cheatSameBlockHoldPct", 66.1), ("cheatEqualBandHoldPct", 57.2),
        ("cheatSameBlockHoldCircPct", 12.0), ("cheatEqualBandHoldCircPct", 7.0),
        ("cheatBuyerWalletCount", 12.0), ("cheatWashPairCount", 10.0),
        ("cheatWashPairSellPct", 95.1), ("cheatWashPairBuyPct", 27.3),
        ("cheatTop1HoldSupplyPct", 25.6), ("cheatTop1HoldCircPct", 53.4),
        ("cheatTop2HoldSupplyPct", 9.4), ("cheatTop1Top2HoldSupplyPct", 35.0),
        ("cheatTop1Top2FirstBuyGapSec", 1.0), ("cheatClusterHoldSupplyPct", 14.5),
        ("cheatT1PlusClusterSupplyPct", 40.1), ("cheatBurstMaxGapSec", 65.0),
        ("cheatBurstWaveBuyBnb", 1.02), ("cheatBurstWaveWallets", 5.0),
        ("cheatNoBuySellPct", 63.3), ("cheatInsiderSellPct", 12.5),
        ("cheatInsiderSellBuyPct", 2.5), ("cheatInsiderSellWallets", 3.0),
        ("cheatNoBuySellWalletsExCreator", 4.0), ("cheatNoBuySellVolumePctExCreator", 33.3),
        ("cheatSpikeBuyPctInBurst", 99.3), ("cheatSpikeHoldPctAll", 96.7),
        ("cheatAnchorBuySellRatio", 4.74), ("cheatExactEqualBlockBuyPct", 18.2),
        ("cheatMaxBlockBuyCount", 8.0), ("cheatMaxBlockBuyPct", 58.8),
        ("cheatMaxBlockPreGapSec", 412.0), ("cheatSameAmountWalletPct", 66.7),
        ("cheatCreatorPeakHoldSupplyPct", 35.2), ("cheatRouterEntryBuyPct", 42.9),
    ];
    assert_eq!(anchors.len(), 34);
    for (k, v) in anchors {
        assert_num(&f, k, v);
    }
    assert_num(&f, "cheatStrongbackerLike", 1.0);
    assert_str(&f, "preCheatResult", "unhealthy");
    assert_num(&f, "bpHolderConcentration", 3.0);

    // Degenerate snapshots.
    let fresh = shared;
    let mk = |snap: Value| {
        let mut fa = make_fa_with(&fresh);
        register(&mut fa, "0xdeg");
        assert!(fa.set_cheat_factors(Some("0xdeg"), snap));
        build(&mut fa, "0xdeg", T0 + 1000.0)
    };
    let f = mk(json!({}));
    assert_null(&f, "cheatGrade");
    assert_num(&f, "cheatUnhealthyGrades", 0.0);
    assert_num(&f, "cheatBlocked", 0.0);
    assert_num(&f, "cheatStrongbackerLike", 0.0);
    assert_null(&f, "preCheatResult");
    assert_null(&f, "bpHolderConcentration");
    for k in ["cheatWashPairCodeLevel", "cheatEqualAmountSplit", "cheatTop1HoldCircPct"] {
        assert_null(&f, k);
    }
    assert_num(&mk(json!({"grade": "healthy"})), "cheatGrade", 0.0);
    let f = mk(json!({"grade": "bogus"}));
    assert_null(&f, "cheatGrade");
    assert_str(&f, "preCheatResult", "bogus");
    let f = mk(json!({"grade": "cheat", "blocked": true, "unhealthyGrades": 3, "strongbackerLike": 1}));
    assert_num(&f, "cheatGrade", 2.0);
    assert_num(&f, "cheatUnhealthyGrades", 3.0);
    assert_num(&f, "cheatBlocked", 1.0);
    assert_num(&f, "cheatStrongbackerLike", 1.0);
    let f = mk(json!({"blocked": 1}));
    assert_num(&f, "cheatBlocked", 0.0);
    let f = mk(json!({"strongbackerLike": true}));
    assert_num(&f, "cheatStrongbackerLike", 0.0);
    let f = mk(json!({"grade": "unhealthy", "unhealthyGrades": "2", "blocked": 1, "strongbackerLike": 2}));
    assert_num(&f, "cheatGrade", 1.0);
    assert_str(&f, "cheatUnhealthyGrades", "2");
    assert_num(&f, "cheatBlocked", 0.0);
    assert_num(&f, "cheatStrongbackerLike", 0.0);
    // preCheatResult truthiness edge cases.
    let f = mk(json!({"grade": ""}));
    assert_null(&f, "preCheatResult");
    let f = mk(json!({"grade": 0}));
    assert_null(&f, "preCheatResult");
    let f = mk(json!({"grade": true}));
    assert_null(&f, "cheatGrade");
    assert_bool(&f, "preCheatResult", true);
    // Canonical-only grade mapping (prototype quirks are jsOnly).
    for g in ["__proto__", "constructor", "toString"] {
        let f = mk(json!({"grade": g}));
        assert_null(&f, "cheatGrade");
        assert_str(&f, "preCheatResult", g);
    }

    // Levels/anchors null, empty, non-object truthy.
    let f = mk(json!({"levels": null, "anchors": null}));
    assert_null(&f, "cheatEqualAmountSplit");
    assert_null(&f, "cheatTop1HoldCircPct");
    assert_null(&f, "bpHolderConcentration");
    let f = mk(json!({"levels": {}, "anchors": {}}));
    assert_null(&f, "cheatEqualAmountSplit");
    assert_null(&f, "cheatTop1HoldCircPct");
    assert_null(&f, "bpHolderConcentration");
    let f = mk(json!({"levels": 1, "anchors": 5}));
    assert_null(&f, "cheatEqualAmountSplit");
    assert_null(&f, "cheatTop1HoldCircPct");
    assert_null(&f, "bpHolderConcentration");
    let f = mk(json!({"levels": {"washPair": "2", "equalAmountSplit": 0, "coordinatedSellBack": false}}));
    assert_str(&f, "cheatWashPair", "2");
    assert_num(&f, "cheatEqualAmountSplit", 0.0);
    assert_bool(&f, "cheatCoordinatedSellBack", false);
    let f = mk(json!({"levels": {"washPair": {"$jsNumber": "NaN"}, "slowGrindPump": {"$jsUndefined": true}}}));
    assert_num(&f, "cheatWashPair", f64::NAN);
    assert_null(&f, "cheatSlowGrindPump");

    // codeLevels variants.
    let f = mk(json!({"codeLevels": {"washPair": {"level": 0}, "insiderSupplySell": {"level": "2"}}}));
    assert_num(&f, "cheatWashPairCodeLevel", 0.0);
    assert_str(&f, "cheatInsiderSupplyCodeLevel", "2");
    let f = mk(json!({"codeLevels": {"washPair": {}, "insiderSupplySell": {"level": null}}}));
    assert_null(&f, "cheatWashPairCodeLevel");
    assert_null(&f, "cheatInsiderSupplyCodeLevel");
    let f = mk(json!({"codeLevels": {"washPair": 1}}));
    assert_null(&f, "cheatWashPairCodeLevel");
    assert_null(&f, "cheatInsiderSupplyCodeLevel");

    // Non-object truthy snapshot.
    let f = mk(json!("str"));
    assert_null(&f, "cheatGrade");
    assert_num(&f, "cheatUnhealthyGrades", 0.0);
    assert_num(&f, "cheatBlocked", 0.0);
    assert_num(&f, "cheatStrongbackerLike", 0.0);
    assert_null(&f, "preCheatResult");
    assert_null(&f, "cheatEqualAmountSplit");
    assert_null(&f, "bpHolderConcentration");
}

#[test]
fn t4h_bp_holder_concentration_end_to_end() {
    let shared = make_shared();
    let an_full = json!({
        "posHolderCount": 23, "top1HoldCircPct": 53.4,
        "top1Top2HoldCircPct": 76.1, "top3HoldCircPct": 78.5
    });
    let build_with_vs = |an: Value, vs: Option<f64>| -> FactorValue {
        let mut fa = make_fa_with(&shared);
        register(&mut fa, "0xbp");
        if let Some(pct) = vs {
            {
                let st = fa.get_token_state_mut("0xbp").unwrap();
                st.platform = Some("fourmeme".to_string());
                st._rel_price_bnb = FM * (1.0 + pct / 100.0);
                st._min_rel_price_bnb = FM;
                st._first_buy_price_bnb = FM;
                st._rel_first_price_bnb = FM;
            }
        }
        assert!(fa.set_cheat_factors(Some("0xbp"), json!({"anchors": an})));
        let f = build(&mut fa, "0xbp", T0 + 1000.0);
        f.get("bpHolderConcentration").unwrap().clone()
    };

    assert_eq!(build_with_vs(an_full.clone(), Some(60.0)), FactorValue::Number(3.0));
    assert_eq!(build_with_vs(an_full.clone(), Some(5.0)), FactorValue::Number(2.0));
    assert_eq!(build_with_vs(an_full.clone(), Some(0.0)), FactorValue::Number(2.0));
    assert_eq!(build_with_vs(an_full.clone(), Some(10.0)), FactorValue::Number(2.0));
    assert_eq!(build_with_vs(an_full.clone(), Some(10.5)), FactorValue::Number(3.0));
    assert_eq!(build_with_vs(an_full.clone(), None), FactorValue::Number(3.0));
    assert_eq!(
        build_with_vs(json!({}), Some(60.0)),
        FactorValue::Null
    );
    assert_eq!(
        build_with_vs(json!({"posHolderCount": 2, "top1HoldCircPct": 95, "buyerWalletCount": 12}), None),
        FactorValue::Number(3.0)
    );
    assert_eq!(
        build_with_vs(json!({"posHolderCount": 3, "top1HoldCircPct": 95, "buyerWalletCount": 5}), Some(60.0)),
        FactorValue::Number(2.0)
    );
    assert_eq!(
        build_with_vs(json!({"posHolderCount": 7, "top1HoldCircPct": 50, "sameBlockHoldCircPct": 55}), Some(60.0)),
        FactorValue::Number(3.0)
    );
    assert_eq!(
        build_with_vs(json!({"posHolderCount": 7, "top1HoldCircPct": 50}), Some(60.0)),
        FactorValue::Number(2.0)
    );
    assert_eq!(
        build_with_vs(json!({"posHolderCount": 20}), Some(60.0)),
        FactorValue::Null
    );
    assert_eq!(
        build_with_vs(json!({"posHolderCount": 23, "top1HoldCircPct": 15, "top1Top2HoldCircPct": 35}), Some(60.0)),
        FactorValue::Number(1.0)
    );
    assert_eq!(
        build_with_vs(json!({"posHolderCount": 23, "top1HoldCircPct": 10, "top1Top2HoldCircPct": 20}), Some(60.0)),
        FactorValue::Number(0.0)
    );
    // _an truthy non-object -> unrated null.
    assert_eq!(build_with_vs(json!(5), Some(60.0)), FactorValue::Null);
}

#[test]
fn t4h_anchor_full_build_trajectory_and_apis() {
    let shared = make_shared();
    let mut fa = make_fa_with(&shared);
    register(&mut fa, "0xrl2");
    push_tick(&mut fa, "0xrl2", FM, T0 + 1000.0, 1, 0);
    push_tick(&mut fa, "0xrl2", FM * 1.6, T0 + 2000.0, 2, 1);

    // 1. no anchor -> null.
    let f = build(&mut fa, "0xrl2", T0 + 2100.0);
    assert_num(&f, "currentVsLaunchPct", 60.0);
    assert_null(&f, "priceBackToAlmostLaunch");

    // 2. mark(60) -> 0 / min 60.
    assert!(fa.mark_cheat_gate_evaluated(Some("0xrl2"), 60.0));
    let f = build(&mut fa, "0xrl2", T0 + 2200.0);
    assert_num(&f, "priceBackToAlmostLaunch", 0.0);
    assert_eq!(
        fa.get_cheat_gate_price_anchor(Some("0xrl2")).unwrap().min_vs_launch,
        Some(60.0)
    );

    // 3. price +8 -> 1 / min 8.
    push_tick(&mut fa, "0xrl2", FM * 1.08, T0 + 3000.0, 3, 2);
    let f = build(&mut fa, "0xrl2", T0 + 3100.0);
    assert_num(&f, "priceBackToAlmostLaunch", 1.0);
    assert_eq!(
        fa.get_cheat_gate_price_anchor(Some("0xrl2")).unwrap().min_vs_launch,
        Some(8.0)
    );

    // 4. price back to +60 without re-anchor -> 1 / min stays 8.
    push_tick(&mut fa, "0xrl2", FM * 1.6, T0 + 4000.0, 4, 3);
    let f = build(&mut fa, "0xrl2", T0 + 4100.0);
    assert_num(&f, "priceBackToAlmostLaunch", 1.0);
    assert_eq!(
        fa.get_cheat_gate_price_anchor(Some("0xrl2")).unwrap().min_vs_launch,
        Some(8.0)
    );

    // 5. re-anchor mark(60) -> 0 / min 60.
    assert!(fa.mark_cheat_gate_evaluated(Some("0xrl2"), 60.0));
    let f = build(&mut fa, "0xrl2", T0 + 4200.0);
    assert_num(&f, "priceBackToAlmostLaunch", 0.0);
    assert_eq!(
        fa.get_cheat_gate_price_anchor(Some("0xrl2")).unwrap().min_vs_launch,
        Some(60.0)
    );

    // 6. mark(null) (non-finite) -> min null; first reliable price takes over -> 0/60.
    assert!(fa.mark_cheat_gate_evaluated(Some("0xrl2"), f64::NAN));
    let f = build(&mut fa, "0xrl2", T0 + 4300.0);
    assert_num(&f, "priceBackToAlmostLaunch", 0.0);
    assert_eq!(
        fa.get_cheat_gate_price_anchor(Some("0xrl2")).unwrap().min_vs_launch,
        Some(60.0)
    );

    // 7. clear -> null.
    assert!(fa.clear_cheat_gate_price_anchor(Some("0xrl2")));
    let f = build(&mut fa, "0xrl2", T0 + 4400.0);
    assert_null(&f, "priceBackToAlmostLaunch");
    assert!(fa.get_cheat_gate_price_anchor(Some("0xrl2")).is_none());
    assert!(!fa.clear_cheat_gate_price_anchor(Some("0xrl2")));

    // 8. new token no tick: mark(non-finite) -> null / min null.
    register(&mut fa, "0xnt");
    assert!(fa.mark_cheat_gate_evaluated(Some("0xnt"), f64::NAN));
    let f = build(&mut fa, "0xnt", T0 + 1000.0);
    assert_null(&f, "priceBackToAlmostLaunch");
    assert_eq!(
        fa.get_cheat_gate_price_anchor(Some("0xnt")).unwrap().min_vs_launch,
        None
    );
    // 9. no tick mark(60) -> 0 / min 60.
    assert!(fa.mark_cheat_gate_evaluated(Some("0xnt"), 60.0));
    let f = build(&mut fa, "0xnt", T0 + 1000.0);
    assert_num(&f, "priceBackToAlmostLaunch", 0.0);
    assert_eq!(
        fa.get_cheat_gate_price_anchor(Some("0xnt")).unwrap().min_vs_launch,
        Some(60.0)
    );

    // 10-12. boundary 10 / 10.000001 / -3 on current +60 token.
    for (mark, want) in [(10.0, 1.0), (10.000001, 0.0), (-3.0, 1.0)] {
        assert!(fa.mark_cheat_gate_evaluated(Some("0xrl2"), mark));
        let f = build(&mut fa, "0xrl2", T0 + 4500.0);
        assert_num(&f, "priceBackToAlmostLaunch", want);
        assert_eq!(
            fa.get_cheat_gate_price_anchor(Some("0xrl2"))
                .unwrap()
                .min_vs_launch,
            Some(mark)
        );
    }

    // 13. non-finite / non-number marks -> minVsLaunch null.
    for v in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert!(fa.mark_cheat_gate_evaluated(Some("0xrl2"), v));
        assert_eq!(
            fa.get_cheat_gate_price_anchor(Some("0xrl2"))
                .unwrap()
                .min_vs_launch,
            None
        );
    }

    // 14. -0 preserved.
    assert!(fa.mark_cheat_gate_evaluated(Some("0xrl2"), -0.0));
    let anchor = fa.get_cheat_gate_price_anchor(Some("0xrl2")).unwrap();
    match anchor.min_vs_launch {
        Some(x) => assert!(x == 0.0 && x.is_sign_negative()),
        None => panic!("expected -0"),
    }
    let f = build(&mut fa, "0xrl2", T0 + 4600.0);
    assert_num(&f, "priceBackToAlmostLaunch", 1.0);

    // 15. falsy tokens rejected; numeric token 123 stored as '123'.
    assert!(!fa.mark_cheat_gate_evaluated(Some(""), 5.0));
    assert!(!fa.mark_cheat_gate_evaluated(None, 5.0));
    assert!(fa.mark_cheat_gate_evaluated(Some("123"), 5.0));
    assert_eq!(
        fa.get_cheat_gate_price_anchor(Some("123")).unwrap().min_vs_launch,
        Some(5.0)
    );

    // 16. uppercase token raw lookup quirk.
    register(&mut fa, "0xAbC");
    push_tick(&mut fa, "0xAbC", FM, T0 + 1000.0, 1, 0);
    push_tick(&mut fa, "0xAbC", FM * 1.6, T0 + 2000.0, 2, 1);
    assert!(fa.mark_cheat_gate_evaluated(Some("0xAbC"), 60.0));
    assert_eq!(
        fa.get_cheat_gate_price_anchor(Some("0xAbC")).unwrap().min_vs_launch,
        Some(60.0)
    );
    assert_eq!(
        fa.get_cheat_gate_price_anchor(Some("0xabc")).unwrap().min_vs_launch,
        Some(60.0)
    );
    let f = build(&mut fa, "0xAbC", T0 + 2200.0);
    assert_num(&f, "currentVsLaunchPct", 60.0);
    assert_null(&f, "priceBackToAlmostLaunch");
}

#[test]
fn t4h_factor_prebuy_undefined_and_independence() {
    let shared = make_shared();
    let mut fa = make_fa_with(&shared);
    register(&mut fa, "0xfp");
    let f = build(&mut fa, "0xfp", T0 + 1000.0);
    assert_null(&f, "factorPreBuyBlocked");
    assert_null(&f, "factorPreBuyReason");

    let cases = [
        (json!({"blocked": 1, "reason": "fam_holding_thin"}), json!(1), json!("fam_holding_thin")),
        (json!({"blocked": 0, "reason": null}), json!(0), Value::Null),
        (json!({"blocked": false, "reason": ""}), json!(false), json!("")),
        (json!({}), json!({"$jsUndefined": true}), json!({"$jsUndefined": true})),
        (json!({"reason": "x"}), json!({"$jsUndefined": true}), json!("x")),
        (json!({"blocked": 1}), json!(1), json!({"$jsUndefined": true})),
        (json!("truthy"), json!({"$jsUndefined": true}), json!({"$jsUndefined": true})),
    ];
    for (snap, blocked, reason) in cases {
        assert!(fa.set_factor_pre_buy_factors(Some("0xfp"), snap.clone()));
        let f = build(&mut fa, "0xfp", T0 + 1000.0);
        assert_eq!(
            f.get("factorPreBuyBlocked").unwrap().to_json(),
            blocked,
            "blocked for {:?}",
            snap
        );
        assert_eq!(
            f.get("factorPreBuyReason").unwrap().to_json(),
            reason,
            "reason for {:?}",
            snap
        );
    }

    // Independence from cheat channel.
    fa.set_cheat_factors(Some("0xfp"), json!({"grade": "cheat", "blocked": true}));
    fa.set_factor_pre_buy_factors(Some("0xfp"), json!({"blocked": 1, "reason": "r"}));
    let f = build(&mut fa, "0xfp", T0 + 1000.0);
    assert_num(&f, "cheatGrade", 2.0);
    assert_num(&f, "factorPreBuyBlocked", 1.0);
    assert_str(&f, "factorPreBuyReason", "r");
    assert!(fa.clear_cheat_factors(Some("0xfp")));
    let f = build(&mut fa, "0xfp", T0 + 1000.0);
    assert_num(&f, "cheatBlocked", 0.0);
    assert_num(&f, "factorPreBuyBlocked", 1.0);
    assert!(fa.clear_factor_pre_buy_factors(Some("0xfp")));
    let f = build(&mut fa, "0xfp", T0 + 1000.0);
    assert_null(&f, "factorPreBuyBlocked");
    assert_null(&f, "factorPreBuyReason");

    // Falsy snapshot -> getter None, build default null.
    for snap in [json!(null), json!(false), json!(0), json!("")] {
        assert!(fa.set_factor_pre_buy_factors(Some("0xfp"), snap));
        assert_eq!(fa.get_factor_pre_buy_factors(Some("0xfp")), None);
        let f = build(&mut fa, "0xfp", T0 + 1000.0);
        assert_null(&f, "factorPreBuyBlocked");
        assert_null(&f, "factorPreBuyReason");
    }
}

#[test]
fn t4h_shared_lifecycle_clear_matrix_prune_and_config() {
    let shared = make_shared();
    let mut fa1 = make_fa_with(&shared);
    let mut fa2 = make_fa_with(&shared);
    register(&mut fa1, "0xsh");
    register(&mut fa2, "0xsh");

    // Never initialized maps -> clear returns false for all four channels + anchor.
    assert!(!fa1.clear_narrative_factors(Some("0xsh")));
    assert!(!fa1.clear_account_health_factors(Some("0xsh")));
    assert!(!fa1.clear_cheat_factors(Some("0xsh")));
    assert!(!fa1.clear_factor_pre_buy_factors(Some("0xsh")));
    assert!(!fa1.clear_cheat_gate_price_anchor(Some("0xsh")));
    assert_eq!(fa1.get_narrative_factors(Some("0xsh")), None);
    assert_eq!(fa1.get_cheat_factors(Some("0xsh")), None);

    // Falsy token rejected by setters.
    assert!(!fa1.set_narrative_factors(Some(""), json!({"rating": 2})));
    assert!(!fa1.set_narrative_factors(None, json!({"rating": 2})));
    assert!(!fa1.set_account_health_factors(Some(""), json!({"state": "active"})));
    assert!(!fa1.set_cheat_factors(Some(""), json!({"grade": "healthy"})));
    assert!(!fa1.set_factor_pre_buy_factors(Some(""), json!({"blocked": 1})));

    // set stores falsy snapshot -> true; get -> null; clear -> true then false.
    assert!(fa1.set_narrative_factors(Some("0xsh"), json!(null)));
    assert_eq!(fa1.get_narrative_factors(Some("0xsh")), None);
    assert_eq!(build(&mut fa1, "0xsh", T0 + 1000.0).get("narrativeRating").unwrap().to_json(), Value::Null);
    assert!(fa1.clear_narrative_factors(Some("0xsh")));
    assert!(!fa1.clear_narrative_factors(Some("0xsh")));
    // Map exists now; clearing unknown token still false.
    assert!(!fa1.clear_narrative_factors(Some("0xunknown")));

    // Cross-instance visibility + whole-package replacement.
    assert!(fa1.set_cheat_factors(Some("0xsh"), json!({"grade": "cheat", "blocked": true})));
    let f2 = build(&mut fa2, "0xsh", T0 + 1000.0);
    assert_num(&f2, "cheatGrade", 2.0);
    assert_num(&f2, "cheatBlocked", 1.0);
    assert!(fa2.set_cheat_factors(Some("0xsh"), json!({"grade": "healthy"})));
    let f1 = build(&mut fa1, "0xsh", T0 + 1000.0);
    assert_num(&f1, "cheatGrade", 0.0);
    assert_num(&f1, "cheatUnhealthyGrades", 0.0);
    assert_num(&f1, "cheatBlocked", 0.0);
    assert!(fa1.clear_cheat_factors(Some("0xsh")));
    assert_null(&build(&mut fa1, "0xsh", T0 + 1000.0), "cheatGrade");

    // Getter truthy filtering: stored object returned through clone.
    assert!(fa1.set_account_health_factors(Some("0xsh"), json!({"state": "deleted"})));
    assert_eq!(
        fa1.get_account_health_factors(Some("0xsh")),
        Some(json!({"state": "deleted"}))
    );
    assert!(fa1.clear_account_health_factors(Some("0xsh")));

    // Config shared across instances.
    let fa3 = make_fa_with(&shared);
    fa1.set_narrative_factor_config(&json!({"maxAnalyses": 0}));
    assert_eq!(fa3.narrative_factor_config().max_analyses, 0.0);

    // Prune does not clear overrides/anchors; re-register regains them.
    let pshared = make_shared();
    let mut fa = make_fa_with(&pshared);
    register(&mut fa, "0xpr");
    assert!(fa.set_narrative_factors(Some("0xpr"), json!({"rating": 3, "rounds": 1})));
    assert!(fa.mark_cheat_gate_evaluated(Some("0xpr"), 60.0));
    let held = IndexSet::new();
    let pruned = fa.prune_stale_tokens(1000.0, &held, T0 + 5000.0);
    assert_eq!(pruned, 1);
    assert!(fa.build_factor_map("0xpr", T0 + 6000.0).is_none());
    register(&mut fa, "0xpr");
    let f = build(&mut fa, "0xpr", T0 + 6000.0);
    assert_num(&f, "narrativeRating", 3.0);
    assert_num(&f, "priceBackToAlmostLaunch", 0.0);
    assert_eq!(
        fa.get_cheat_gate_price_anchor(Some("0xpr")).unwrap().min_vs_launch,
        Some(60.0)
    );

    // Anchor and cheat channel are independent; clearCheat does not clear anchor.
    let mut fa = make_fa();
    register(&mut fa, "0xind");
    assert!(fa.set_cheat_factors(Some("0xind"), json!({"grade": "cheat", "blocked": true})));
    assert!(fa.mark_cheat_gate_evaluated(Some("0xind"), 60.0));
    assert!(fa.clear_cheat_factors(Some("0xind")));
    assert_eq!(
        fa.get_cheat_gate_price_anchor(Some("0xind")).unwrap().min_vs_launch,
        Some(60.0)
    );
    assert!(fa.set_cheat_factors(Some("0xind"), json!({"grade": "healthy"})));
    assert_eq!(
        fa.get_cheat_gate_price_anchor(Some("0xind")).unwrap().min_vs_launch,
        Some(60.0)
    );
}

#[test]
fn t4h_malformed_inputs_and_undefined_encoding() {
    let shared = make_shared();
    let mut fa = make_fa_with(&shared);
    register(&mut fa, "0xmal");

    // Narrative: truthy non-object snapshot -> all defaults.
    assert!(fa.set_narrative_factors(Some("0xmal"), json!("str")));
    let f = build(&mut fa, "0xmal", T0 + 1000.0);
    assert_null(&f, "narrativeRating");
    assert_num(&f, "narrativeRounds", 0.0);
    assert_null(&f, "narrativeCategory");
    assert_null(&f, "narrativeSuperIp");
    assert_null(&f, "narrativeSuperIpSlogan");
    assert_num(&f, "narrativeRetryDue", 0.0);

    // Narrative fields pass through raw: NaN / bool / string.
    assert!(fa.set_narrative_factors(Some("0xmal"), json!({
        "rating": {"$jsNumber": "NaN"},
        "rounds": {"$jsNumber": "-0"},
        "superIp": true,
        "recognizedEntitySlogan": "1",
        "category": {"$jsUndefined": true}
    })));
    let f = build(&mut fa, "0xmal", T0 + 1000.0);
    assert_num(&f, "narrativeRating", f64::NAN);
    match f.get("narrativeRounds") {
        Some(FactorValue::Number(x)) => assert!(*x == 0.0 && x.is_sign_negative()),
        other => panic!("expected -0, got {:?}", other),
    }
    assert_bool(&f, "narrativeSuperIp", true);
    assert_str(&f, "narrativeSuperIpSlogan", "1");
    assert_null(&f, "narrativeCategory");

    // Encoding of undefined own-property: issuer/FP.
    assert!(fa.set_account_health_factors(Some("0xmal"), json!({})));
    assert!(fa.set_factor_pre_buy_factors(Some("0xmal"), json!({})));
    let f = build(&mut fa, "0xmal", T0 + 1000.0);
    assert_undef(&f, "issuerAccountState");
    assert_undef(&f, "factorPreBuyBlocked");
    assert_undef(&f, "factorPreBuyReason");
    assert_eq!(
        f.get("issuerAccountState").unwrap().to_json(),
        json!({"$jsUndefined": true})
    );

    // encoding of -0 / NaN via to_json.
    let shared2 = make_shared();
    let mut fa2 = make_fa_with(&shared2);
    register(&mut fa2, "0xenc");
    fa2.set_narrative_factors(Some("0xenc"), json!({"rating": {"$jsNumber": "NaN"}}));
    let f2 = build(&mut fa2, "0xenc", T0 + 1000.0);
    assert_eq!(
        f2.get("narrativeRating").unwrap().to_json(),
        json!({"$jsNumber": "NaN"})
    );
    assert_eq!(
        f2.to_json()
            .get("narrativeRating")
            .cloned()
            .unwrap(),
        json!({"$jsNumber": "NaN"})
    );
}

#[test]
fn t4h_neededkeys_full_path_and_prefilter() {
    let shared = make_shared();
    let mut fa = make_fa_with(&shared);
    register(&mut fa, "0xnk");
    assert!(fa.set_narrative_factors(Some("0xnk"), json!({"rating": 2, "rounds": 1})));
    assert!(fa.set_cheat_factors(Some("0xnk"), json!({"grade": "cheat", "blocked": true})));

    let full = build(&mut fa, "0xnk", T0 + 1000.0);
    let keys = vec!["cheatGrade".to_string()];
    let built = fa
        .build_trigger_factor_map("0xnk", T0 + 1000.0, Some(&keys))
        .expect("trigger")
        .expect("map");
    for k in T4H_KEYS {
        assert!(built.get(k).is_some(), "neededKeys full path missing {}", k);
        assert_eq!(
            built.get(k).unwrap().to_json(),
            full.get(k).unwrap().to_json(),
            "value mismatch {}",
            k
        );
    }

    // preFilter out-of-window -> None, no projection / no anchor advance.
    let mut fa2 = make_fa_with(&make_shared());
    register(&mut fa2, "0xpf");
    assert!(fa2.mark_cheat_gate_evaluated(Some("0xpf"), 60.0));
    fa2.set_pre_filter(Some(vec![richer_fa::AgeRange {
        min_age_minutes: 100.0,
        max_age_minutes: 200.0,
    }]));
    assert!(fa2.build_factor_map("0xpf", T0 + 1000.0).is_none());
    // anchor untouched by skipped build.
    assert_eq!(
        fa2.get_cheat_gate_price_anchor(Some("0xpf")).unwrap().min_vs_launch,
        Some(60.0)
    );
}
