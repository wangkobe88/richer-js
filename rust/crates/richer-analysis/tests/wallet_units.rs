//! O-2 wallet profile builder / observable / scorer / classifier unit tests
//! (zero DB/network; anchors transcribed from `_test_wallet_profile_builder.cjs` +
//! `_test_wallet_scorer.cjs`).

use std::collections::HashSet;

use richer_analysis::jsutil::{decode_fixture, jval, prop};
use richer_analysis::wallet::classifier::{
    classify_holder, classify_holder_detail, compute_zhuang_retail, compute_zhuang_retail_ratio,
    is_sniper_like, zhuang_subtype,
};
use richer_analysis::wallet::observable::{
    compute_good_action, compute_low_level_bad_action, compute_tiny_level_bad_action,
    merge_good_action, merge_low_level_bad_action,
};
use richer_analysis::wallet::profile_builder::{
    amount_bucket, build_profile_from_ticks, merge_offline_profile,
};
use richer_analysis::wallet::scorer::{
    aggregate_token_score, apply_low_float_penalty, score_profile, score_token_from_holders,
};
use richer_strategy::JsVal;
use serde_json::{json, Value};

fn j(v: Value) -> JsVal {
    decode_fixture(&v).expect("decode_fixture")
}

fn approx(v: &Value, want: f64) {
    let got = v.as_f64().unwrap_or_else(|| panic!("not number: {}", v));
    assert!((got - want).abs() <= 1e-9, "got {} want {}", got, want);
}

const T0: f64 = 1_758_500_000_000.0;

fn tk(tok: &str, bt_ms: f64, buy: bool, bnb: f64, block: Value) -> Value {
    json!({
        "token_address": tok,
        "trade_type": if buy { "buy" } else { "sell" },
        "bnb_amount": bnb,
        "price_usd": 0.5,
        "block_time": bt_ms,
        "block_number": block,
    })
}

fn tp_map(entries: &[(&str, Value)]) -> JsVal {
    let pairs: Vec<Value> = entries
        .iter()
        .map(|(k, v)| json!([k, v]))
        .collect();
    j(json!({"$jsMap": pairs}))
}

fn tp(cat: &str, opts: Value) -> Value {
    let mut v = json!({"category": cat});
    if let Some(o) = opts.as_object() {
        for (k, val) in o {
            v[k] = val.clone();
        }
    }
    v
}

#[test]
fn builder_amount_bucket_boundaries() {
    assert_eq!(amount_bucket(0.0003), "dust");
    assert_eq!(amount_bucket(0.0004), "tiny");
    assert_eq!(amount_bucket(0.019), "tiny");
    assert_eq!(amount_bucket(0.02), "small");
    assert_eq!(amount_bucket(0.199), "small");
    assert_eq!(amount_bucket(0.2), "medium");
    assert_eq!(amount_bucket(0.799), "medium");
    assert_eq!(amount_bucket(0.8), "big");
    assert_eq!(amount_bucket(f64::NAN), "big");
    assert_eq!(amount_bucket(f64::NEG_INFINITY), "dust");
    assert_eq!(amount_bucket(-0.0), "dust");
}

#[test]
fn builder_bad_buy_and_24h_window() {
    let ticks = json!([
        tk("TOK_W", T0 + 1000.0, true, 0.12, json!(10)),
        tk("TOK_W", T0 + 1500.0, true, 0.099, json!(11)),
        tk("TOK_W", T0 + 59900.0, true, 0.3, json!(12)),
        tk("TOK_W", T0 + 60000.0, true, 0.3, json!(12)),
        tk("TOK_W", T0 - 20000.0, true, 2.0, json!(9)),
        tk("TOK_G", T0 + 1000.0, true, 0.15, json!(10)),
        tk("TOK_N", T0 + 1000.0, true, 0.15, json!(10)),
        tk("TOK_W", T0 + 120000.0, true, 0.5, json!(13)),
    ]);
    let tps = tp_map(&[
        ("TOK_W", tp("wash", json!({"firstTickTime": T0}))),
        ("TOK_G", tp("quality", json!({"firstTickTime": T0}))),
        ("TOK_N", tp("high_mcap_wash", json!({"firstTickTime": T0}))),
    ]);
    let p = build_profile_from_ticks(&j(ticks), &tps, &j(json!({}))).expect("build");
    let o = jval(&p);
    assert_eq!(o["earlyLargeBuyCount"], json!(3));
    assert_eq!(o["badBuyCount"], json!(2));
    assert_eq!(o["badCount14d"], json!(2));
    approx(&o["badBuyRatio"], 2.0 / 3.0);
    assert_eq!(o["badSellCount"], json!(0));
    assert_eq!(o["crashLargeSellCount"], json!(0));

    // badAction24h window
    let as_of = T0 + 10.0 * 3600.0 * 1000.0;
    let tps1 = tp_map(&[("TOK_W", tp("wash", json!({"firstTickTime": T0})))]);
    let mk = |bt: f64| json!([tk("TOK_W", bt, true, 1.2, json!(10))]);
    let p = build_profile_from_ticks(
        &j(mk(T0 + 1000.0)),
        &tps1,
        &j(json!({"asOfMs": as_of})),
    )
    .expect("build");
    assert_eq!(jval(&p)["badAction"], json!(true));
    let p = build_profile_from_ticks(
        &j(mk(as_of - 30.0 * 3600.0 * 1000.0 + 1000.0)),
        &tps1,
        &j(json!({"asOfMs": as_of})),
    )
    .expect("build");
    assert_eq!(jval(&p)["badAction"], json!(false));
    let p = build_profile_from_ticks(&j(mk(T0 + 1000.0)), &tps1, &j(json!({"asOfMs": null})))
        .expect("build");
    let o = jval(&p);
    assert_eq!(o["badAction"], json!(false));
    assert_eq!(o["badBuyCount"], json!(1));
}

#[test]
fn builder_bad_sell_and_tier2() {
    let peak = T0 + 100_000.0;
    let floor = T0 + 200_000.0;
    let ticks = json!([
        tk("TOK_S", peak, false, 0.02, json!(300)),
        tk("TOK_S", floor, false, 0.5, json!(301)),
        tk("TOK_S", peak - 1.0, false, 0.5, json!(299)),
        tk("TOK_S", floor + 1.0, false, 0.5, json!(302)),
        tk("TOK_S", peak + 500.0, false, 0.019, json!(303)),
        tk("TOK_S", peak + 600.0, false, 0.066, json!(304)),
        tk("TOK_G2", peak + 500.0, false, 0.5, json!(300)),
    ]);
    let tps = tp_map(&[
        ("TOK_S", tp("wash", json!({"flashCrashPeriod": {"peakTime": peak, "floorTime": floor}}))),
        ("TOK_G2", tp("quality", json!({"flashCrashPeriod": {"peakTime": peak, "floorTime": floor}}))),
    ]);
    let p = build_profile_from_ticks(&j(ticks), &tps, &j(json!({}))).expect("build");
    let o = jval(&p);
    assert_eq!(o["crashLargeSellCount"], json!(4));
    assert_eq!(o["badSellCount"], json!(3));
    approx(&o["badSellRatio"], 0.75);

    // Tier2
    let tt = json!([
        tk("TOK_T", peak + 100.0, false, 0.6, json!(555)),
        tk("TOK_T", peak + 200.0, false, 1.9, json!(555)),
        tk("TOK_T", peak + 300.0, false, 2.0, json!(555)),
        tk("TOK_T", peak + 400.0, false, 0.5, json!(555)),
        tk("TOK_T", peak + 500.0, false, 1.0, json!(556)),
        tk("TOK_T", peak + 600.0, true, 0.7, json!(555)),
        tk("TOK_T", peak + 700.0, false, 1.0, Value::Null),
    ]);
    let tps2 = tp_map(&[(
        "TOK_T",
        tp(
            "wash",
            json!({
                "flashCrashPeriod": {"peakTime": peak, "floorTime": floor},
                "violentCrashBlocks": [555]
            }),
        ),
    )]);
    let p = build_profile_from_ticks(&j(tt.clone()), &tps2, &j(json!({}))).expect("build");
    let o = jval(&p);
    assert_eq!(o["tier2CrashBlockSellCount"], json!(2));
    assert_eq!(o["effectiveTradeCount"], json!(7));
    approx(&o["tier2Ratio"], 2.0 / 7.0);
    assert_eq!(o["crashLargeSellCount"], json!(6));
    assert_eq!(o["badSellCount"], json!(6));
    assert_eq!(o["badSellRatio"], json!(1));

    // Missing flashCrashPeriod / non-wash → no Tier2
    let tps_no_fcp = tp_map(&[(
        "TOK_T",
        tp("wash", json!({"violentCrashBlocks": [555]})),
    )]);
    let p = build_profile_from_ticks(&j(tt.clone()), &tps_no_fcp, &j(json!({}))).expect("build");
    assert_eq!(jval(&p)["tier2CrashBlockSellCount"], json!(0));
    let tps_pd = tp_map(&[(
        "TOK_T",
        tp(
            "pump_dump",
            json!({
                "flashCrashPeriod": {"peakTime": peak, "floorTime": floor},
                "violentCrashBlocks": [555]
            }),
        ),
    )]);
    let p = build_profile_from_ticks(&j(tt), &tps_pd, &j(json!({}))).expect("build");
    assert_eq!(jval(&p)["tier2CrashBlockSellCount"], json!(0));
}

#[test]
fn builder_hold_fifo_and_agg_gap() {
    // FIFO: H1 65s; H2 (<0.4 ignored); H3 sell before buy; H4 two 10s pairs.
    let ticks = json!([
        tk("TOK_H1", T0, true, 0.5, json!(1)),
        tk("TOK_H1", T0 + 65000.0, false, 0.5, json!(2)),
        tk("TOK_H2", T0, true, 0.3, json!(3)),
        tk("TOK_H2", T0 + 5000.0, false, 0.3, json!(4)),
        tk("TOK_H3", T0, false, 0.5, json!(5)),
        tk("TOK_H3", T0 + 10000.0, true, 0.5, json!(6)),
        tk("TOK_H4", T0, true, 0.5, json!(7)),
        tk("TOK_H4", T0 + 10000.0, false, 0.5, json!(8)),
        tk("TOK_H4", T0 + 20000.0, true, 0.5, json!(9)),
        tk("TOK_H4", T0 + 30000.0, false, 0.5, json!(10)),
    ]);
    let p = build_profile_from_ticks(&j(ticks), &j(Value::Null), &j(json!({}))).expect("build");
    let o = jval(&p);
    assert_eq!(o["avgHoldSeconds"], json!(28)); // (10+10+65)/3 -> round 28.33 = 28
    assert_eq!(o["medianHoldSeconds"], json!(10));

    // AVG_AGG_GAP: same-dir < 5000ms merges; 5000 boundary new intent.
    let m = |tok: &str, dt: f64, buy: bool| tk(tok, T0 + dt, buy, 0.1, json!(10));
    let ticks = json!([
        m("TOK_M", 0.0, true), m("TOK_M", 1000.0, true), m("TOK_M", 2000.0, true),
        m("TOK_M", 8000.0, true), m("TOK_M", 9000.0, false), m("TOK_M", 9500.0, true),
        m("TOK_N2", 1500.0, true),
    ]);
    let p = build_profile_from_ticks(&j(ticks), &j(Value::Null), &j(json!({}))).expect("build");
    let o = jval(&p);
    assert_eq!(o["aggregatedTradeCount"], json!(5)); // TOK_M 4 + TOK_N2 1
}

#[test]
fn builder_empty_and_merge_offline() {
    let p = build_profile_from_ticks(&j(json!([])), &j(Value::Null), &j(json!({}))).expect("build");
    let o = jval(&p);
    assert_eq!(o["tokenCount"], json!(0));
    assert_eq!(o["medianHoldSeconds"], Value::Null);
    assert_eq!(o["firstSeenMs"], Value::Null);
    assert_eq!(o["tier2Ratio"], Value::Null);

    // stale offline sentinel
    let err = merge_offline_profile(&j(json!({"tickCount": 5})), &j(json!({}))).unwrap_err();
    assert!(err.contains("stale offline profile"), "{}", err);
    // merge numeric scalars
    let m = merge_offline_profile(
        &j(json!({
            "tickCount": 2, "aggregatedTradeCount": 1, "totalBnb": 2,
            "badCount14d": 1, "largeTradeCount": 4, "earlyLargeBuyCount": 2,
            "badBuyCount": 1, "tokenCount": 3
        })),
        &j(json!({
            "tickCount": 3, "aggregatedTradeCount": 2, "totalBnb": 3,
            "badCount14d": 1, "largeTradeCount": 6, "earlyLargeBuyCount": 2,
            "badBuyCount": 1, "firstSeenMs": 100
        })),
    )
    .expect("merge");
    let o = jval(&m);
    assert_eq!(o["tickCount"], json!(5));
    assert_eq!(o["totalBnb"], json!(5));
    assert_eq!(o["avgBnb"], json!(5.0 / 3.0));
    assert_eq!(o["firstSeenMs"], json!(100));
    assert_eq!(o["tokenCount"], json!(3));
    assert_eq!(o["badBuyRatio"], json!(0.5));

    // B5: offline/inc missing fields keep JS own keys with value `undefined`
    // (29 keys; 9 undefined → encoded `$jsUndefined`), not omitted.
    let empty = merge_offline_profile(&j(json!({})), &j(json!({}))).expect("merge");
    let eo = jval(&empty);
    let obj = eo.as_object().expect("object");
    assert_eq!(obj.len(), 29, "JS mergeOfflineProfile(empty, empty) has 29 own keys");
    let undef_keys = [
        "rawTotal",
        "tokenCount",
        "effectiveTokenCount",
        "buckets",
        "dustRatio",
        "lowRatio",
        "lowTinyRatio",
        "avgHoldSeconds",
        "medianHoldSeconds",
    ];
    for k in undef_keys {
        assert_eq!(obj.get(k), Some(&json!({"$jsUndefined": true})), "{}", k);
    }
    assert_eq!(obj.get("firstSeenMs"), Some(&Value::Null));
    assert_eq!(obj.get("tier2Ratio"), Some(&Value::Null));
    assert_eq!(obj.get("avgBnb"), Some(&json!(0)));
    assert_eq!(obj.get("badAction"), Some(&json!(false)));

    // Partial offline: present key stays present, missing effectiveTokenCount remains undefined.
    let partial = merge_offline_profile(
        &j(json!({"tickCount": 0, "tokenCount": 7, "buckets": {"total": 7}})),
        &j(json!({})),
    )
    .expect("merge partial");
    let po = jval(&partial);
    assert_eq!(po["tokenCount"], json!(7));
    assert_eq!(po["rawTotal"], json!(7));
    assert_eq!(po["buckets"], json!({"total": 7}));
    assert_eq!(po["effectiveTokenCount"], json!({"$jsUndefined": true}));
    assert_eq!(po.as_object().map(|m| m.len()), Some(29));
}

#[test]
fn observable_ll_tl_good_and_merges() {
    let ticks = json!([
        tk("TOK_W", T0 + 1000.0, true, 0.7, json!(10)),
        tk("TOK_W", T0 + 59900.0, true, 0.7, json!(11)),
        tk("TOK_S", T0 + 100500.0, false, 1.5, json!(12)),
    ]);
    let tps = j(json!({
        "TOK_W": {"category": "wash", "firstTickTime": T0},
        "TOK_S": {"category": "wash", "flashCrashPeriod": {"peakTime": T0 + 100000.0, "floorTime": T0 + 200000.0}}
    }));
    let ll = compute_low_level_bad_action(&j(ticks.clone()), &tps, &j(json!({"$jsUndefined": true})))
        .expect("ll");
    let o = jval(&ll);
    assert_eq!(o["buy"]["0.6"]["early"], json!(2));
    assert_eq!(o["buy"]["0.6"]["bad"], json!(2));
    assert_eq!(o["sell"]["1"]["crash"], json!(1));
    assert_eq!(o["sell"]["1"]["bad"], json!(1));

    let tl = compute_tiny_level_bad_action(&j(ticks.clone()), &tps, &j(json!({"$jsUndefined": true})))
        .expect("tl");
    let o = jval(&tl);
    assert_eq!(o["buy"]["0.2"]["early"], json!(2));
    assert_eq!(o["sell"]["0.2"]["crash"], json!(1));

    let good = compute_good_action(
        &j(json!([
            tk("TOK_W", T0 + 1000.0, true, 2.0, json!(1)),
            tk("TOK_W", T0 + 2000.0, true, 4.0, json!(2)),
        ])),
        &j(json!({"TOK_W": {"category": "wash", "firstTickTime": T0}})),
        &j(json!({"$jsUndefined": true})),
    )
    .expect("good");
    let o = jval(&good);
    assert_eq!(o["buy"]["2"]["early"], json!(2));
    assert_eq!(o["buy"]["2"]["allBnb"], json!(6));
    assert_eq!(o["buy"]["2"]["good"], json!(0));

    // merge both sides adds crash/early keys on both sides (quirk)
    let merged = merge_low_level_bad_action(
        &j(json!({"buy": {"0.6": {"early": 1, "bad": 1}}, "sell": {}})),
        &j(json!({"buy": {"0.6": {"early": 2, "bad": 0}}, "sell": {"1": {"crash": 1, "bad": 1}}})),
    );
    let o = jval(&merged);
    assert_eq!(o["buy"]["0.6"]["early"], json!(3));
    assert_eq!(o["buy"]["0.6"]["crash"], json!(0));
    assert_eq!(o["sell"]["1"]["early"], json!(0));
    assert_eq!(o["sell"]["1"]["crash"], json!(1));

    let gm = merge_good_action(
        &j(json!({"buy": {"2": {"early": 1, "good": 0, "goodBnb": 0, "allBnb": 2}}})),
        &j(json!({"buy": {"4": {"early": 1, "good": 1, "goodBnb": 4, "allBnb": 4}}})),
    );
    let o = jval(&gm);
    assert_eq!(o["buy"]["2"]["allBnb"], json!(2));
    assert_eq!(o["buy"]["4"]["good"], json!(1));
}

fn mk_profile(over: Value) -> JsVal {
    let mut base = json!({
        "rawTotal": 5, "tokenCount": 5,
        "buckets": {"total": 5, "dust": 0, "tiny": 0, "small": 0, "medium": 5, "big": 0},
        "dustRatio": 0, "lowRatio": 0, "lowTinyRatio": 0, "badAction": false,
        "totalBnb": 80, "tickCount": 5, "aggregatedTradeCount": 5, "avgBnb": 4,
        "buyCount": 5, "sellCount": 0, "largeTradeCount": 0, "effectiveTradeCount": 5,
        "tier2CrashBlockSellCount": 0, "tier2Ratio": 0, "badCount14d": 0, "badRatio": 0,
        "earlyLargeBuyCount": 0, "crashLargeSellCount": 0, "badBuyCount": 0, "badSellCount": 0,
        "badBuyRatio": 0, "badSellRatio": 0, "avgHoldSeconds": 0, "medianHoldSeconds": null,
        "firstSeenMs": null, "source": "realtime", "dataThroughMs": null
    });
    if let Some(o) = over.as_object() {
        for (k, v) in o {
            base[k] = v.clone();
        }
    }
    j(base)
}

fn score(over: Value) -> Value {
    let p = mk_profile(over);
    let r = score_profile(&p, &j(json!({"strategy": "v1"})), None).expect("score");
    jval(&r)
}

#[test]
fn scorer_curves_and_caps() {
    // Base profile full volume/avg + hold 0.25 = 4.25
    let r = score(json!({"totalBnb": 80, "avgBnb": 4}));
    assert_eq!(r["score"], json!(4.25));

    // fallback
    let r = score(json!({"scoreFallback": true}));
    assert_eq!(r["score"], json!(3.2));
    assert_eq!(r["breakdown"]["hold"]["score"], json!(0));
    assert_eq!(r["approx"], json!(true));

    // malicious anchors (badBuy/earlyLargeBuy)
    let cap_at = |bad: f64, early: f64| {
        score(json!({"badBuyCount": bad, "earlyLargeBuyCount": early}))
    };
    assert_eq!(cap_at(4.0, 10.0)["score"], json!(4.25));
    assert_eq!(cap_at(45.0, 100.0)["score"], json!(3.2));
    approx(&cap_at(5.0, 10.0)["score"], 2.933);
    assert_eq!(cap_at(6.0, 10.0)["breakdown"]["maliciousCap"]["reason"], json!("mid"));
    approx(&cap_at(9.0, 10.0)["score"], 0.533);
    approx(&cap_at(95.0, 100.0)["score"], 0.4);
    approx(&cap_at(10.0, 10.0)["score"], 0.24);
    // two-sided independent max
    let r = score(json!({
        "badBuyCount": 3, "earlyLargeBuyCount": 10,
        "badSellCount": 10, "crashLargeSellCount": 10
    }));
    assert_eq!(r["breakdown"]["maliciousCap"]["effBadRatio"], json!(1));
    approx(&r["score"], 0.24);
    assert_eq!(r["breakdown"]["maliciousCap"]["side"], json!("sell"));
    assert_eq!(r["breakdown"]["maliciousCap"]["totalCand"], json!(20));
    assert_eq!(r["breakdown"]["maliciousCap"]["totalBad"], json!(13));

    // incidental exempt
    let r = score(json!({
        "tokenCount": 400, "totalBnb": 50, "effectiveTradeCount": 60, "badCount14d": 1,
        "badBuyCount": 7, "earlyLargeBuyCount": 10
    }));
    assert_eq!(r["breakdown"]["maliciousCap"]["incidentalExempt"], json!(true));
    assert_eq!(r["breakdown"]["maliciousCap"]["reason"], json!("incidental_exempt"));
    approx(&r["score"], 4.073);

    // lowVol cap
    approx(&score(json!({"totalBnb": 2}))["score"], 2.114);
    approx(&score(json!({"totalBnb": 1.2}))["score"], 2.0);
    assert_eq!(score(json!({"totalBnb": 4}))["breakdown"]["lowVolumeCap"]["ceiling"], Value::Null);
    approx(
        &score(json!({"totalBnb": 2, "badBuyCount": 10, "earlyLargeBuyCount": 10}))["score"],
        0.24,
    );

    // Tier2
    approx(&score(json!({"tier2Ratio": 0.05, "tier2CrashBlockSellCount": 3}))["score"], 4.25 * 0.92);
    approx(&score(json!({"tier2Ratio": 0.3, "tier2CrashBlockSellCount": 3}))["score"], 2.338);
    assert_eq!(score(json!({"tier2Ratio": 0.049}))["score"], json!(4.25));
    approx(&score(json!({"tier2Ratio": 0.03, "tier2CrashBlockSellCount": 10}))["score"], 4.25 * 0.9);
    approx(&score(json!({"tier2Ratio": 0.05, "tier2CrashBlockSellCount": 20}))["score"], 3.206);

    // ll / tl caps
    let r = score(json!({"lowLevelBadAction": {"buy": {"0.6": {"early": 5, "bad": 5}}, "sell": {"1": {"crash": 0, "bad": 0}}}}));
    assert_eq!(r["score"], json!(0.4));
    let r = score(json!({"lowLevelBadAction": {"buy": {"0.6": {"early": 5, "bad": 4}}, "sell": {}}}));
    assert_eq!(r["score"], json!(4.25));
    let r = score(json!({"tinyLevelBadAction": {"buy": {"0.2": {"early": 15, "bad": 13}}, "sell": {}}}));
    approx(&r["score"], 1.1);
    let r = score(json!({"tinyLevelBadAction": {"buy": {"0.2": {"early": 9, "bad": 9}}, "sell": {}}}));
    assert_eq!(r["score"], json!(4.25));
}

#[test]
fn scorer_human_and_lowfloat_and_errors() {
    let mut set = HashSet::new();
    set.insert("0xHUMAN_BAD".to_string());
    let p = mk_profile(json!({"address": "0xHUMAN_BAD", "tokenCount": 50, "totalBnb": 80, "avgBnb": 4}));
    let r = jval(&score_profile(&p, &j(json!({"strategy": "v1"})), Some(&set)).unwrap());
    assert_eq!(r["score"], json!(0.5));
    assert_eq!(r["breakdown"]["badActionByHumanCap"]["applied"], json!(true));
    let p = mk_profile(json!({"address": "0xHUMAN_BAD", "tokenCount": 300, "totalBnb": 80, "avgBnb": 4}));
    let r = jval(&score_profile(&p, &j(json!({"strategy": "v1"})), Some(&set)).unwrap());
    assert_eq!(r["breakdown"]["badActionByHumanCap"]["sniperExempt"], json!(true));
    assert_eq!(r["score"], json!(4.25));
    let p = mk_profile(json!({"address": "0xOTHER", "tokenCount": 50, "totalBnb": 80, "avgBnb": 4}));
    let r = jval(&score_profile(&p, &j(json!({"strategy": "v1"})), Some(&set)).unwrap());
    assert_eq!(r["score"], json!(4.25));
    assert_eq!(r["breakdown"]["badActionByHumanCap"]["loaded"], json!(true));

    // unknown strategy
    let err = score_profile(&mk_profile(json!({})), &j(json!({"strategy": "v9"})), None).unwrap_err();
    assert!(err.contains("unknown strategy: v9"), "{}", err);

    // low float
    let prev = j(json!({"totalScore": 3, "penalized": false, "penaltyReason": null}));
    let r = jval(&apply_low_float_penalty(&prev, &j(json!({"walletHoldingPct": 5})), &j(json!({"$jsUndefined": true}))).unwrap());
    assert_eq!(r["totalScore"], json!(2));
    assert_eq!(r["penalized"], json!(true));
    assert_eq!(r["penaltyReason"], json!("low_float"));
    let prev = j(json!({"totalScore": null}));
    let r = jval(&apply_low_float_penalty(&prev, &j(json!({"walletHoldingPct": 1})), &j(json!({"$jsUndefined": true}))).unwrap());
    assert_eq!(r["totalScore"], Value::Null);
    assert_eq!(r["lowFloat"]["hit"], json!(true));
}

#[test]
fn classifier_and_zhuang_retail() {
    assert_eq!(classify_holder(&j(json!({"rawTotal": 2, "tokenCount": 2, "lowTinyRatio": 0.9})), None).unwrap(), "new_wallet");
    assert_eq!(classify_holder(&j(json!({"rawTotal": 10, "tokenCount": 10, "lowTinyRatio": 0.6})), None).unwrap(), "zhuang");
    assert_eq!(classify_holder(&j(json!({"rawTotal": 10, "tokenCount": 10, "buckets": {"total": 10, "big": 4}})), None).unwrap(), "zhuang");
    assert_eq!(classify_holder(&j(json!({"rawTotal": 10, "tokenCount": 10, "earlyLargeBuyCount": 5, "buyCount": 10})), None).unwrap(), "zhuang");
    assert_eq!(classify_holder(&j(json!({"rawTotal": 10, "tokenCount": 10, "earlyLargeBuyCount": 10, "buyCount": 1000})), None).unwrap(), "zhuang");
    assert_eq!(classify_holder(&j(json!({"rawTotal": 10, "tokenCount": 10, "earlyLargeBuyCount": 9, "buyCount": 31})), None).unwrap(), "neutral");
    assert_eq!(classify_holder(&j(json!({"rawTotal": 500, "tokenCount": 500, "lowTinyRatio": 0.9})), None).unwrap(), "retail");
    assert_eq!(classify_holder(&j(json!({"rawTotal": 500, "tokenCount": 500, "lowTinyRatio": 0.9, "isCreator": true})), None).unwrap(), "zhuang");
    assert_eq!(classify_holder(&j(json!({"rawTotal": 150, "tokenCount": 150})), None).unwrap(), "retail");
    assert_eq!(classify_holder(&j(json!({"rawTotal": 50, "tokenCount": 50})), None).unwrap(), "neutral");
    assert!(is_sniper_like(&j(json!({"tokenCount": 300}))).expect("sniper"));
    assert!(!is_sniper_like(&j(json!({"tokenCount": 299}))).expect("sniper"));
    assert!(!is_sniper_like(&j(json!({"tokenCount": 500, "isCreator": true}))).expect("sniper"));
    let d = classify_holder_detail(&j(json!({"rawTotal": 10, "tokenCount": 10, "lowTinyRatio": 0.6, "earlyLargeBuyCount": 0, "buyCount": 10})), None).unwrap();
    let v = jval(&d.to_jsval());
    assert_eq!(v["bucket"], json!("zhuang"));
    assert_eq!(v["dims"]["lowTiny"], json!(true));
    assert_eq!(v["subtype"]["dust"], json!(true));
    let st = jval(&zhuang_subtype(&j(json!({"rawTotal": 10, "tokenCount": 10, "buckets": {"total": 10, "big": 5}})), None).unwrap());
    assert_eq!(st, json!({"dust": false, "big": true}));

    // computeZhuangRetail
    let zr = compute_zhuang_retail(
        &j(json!([
            {"floatPct": 40, "score": 4, "tokenCount": 50},
            {"floatPct": 30, "score": 2, "rawTotal": 10, "tokenCount": 10, "lowTinyRatio": 0.6},
            {"floatPct": 20, "score": 1, "rawTotal": 2, "tokenCount": 2},
            {"floatPct": 10, "score": null}
        ])),
        None,
    ).expect("zr");
    let z = jval(&zr);
    assert_eq!(z["holderCount"], json!(3));
    approx(&z["neutralPct"], 44.44);
    approx(&z["zhuangPct"], 33.33);
    approx(&z["newWalletPct"], 22.22);
    assert_eq!(z["retailPct"], json!(0));
    approx(&z["zhuangDustPct"], 33.33);
    assert_eq!(z["zhuangScore"], json!(2));
    assert_eq!(z["neutralScore"], json!(4));
    assert_eq!(z["newWalletScore"], json!(1));
    assert_eq!(z["retailScore"], Value::Null);
    assert_eq!(z["minZR"], Value::Null);
    assert_eq!(z["gapZR"], Value::Null);
    assert_eq!(z["ratio"], json!(3000));
    let ratio = compute_zhuang_retail_ratio(&zr);
    assert_eq!(ratio, JsVal::Number(f64::INFINITY));
    assert_eq!(compute_zhuang_retail_ratio(&j(json!(null))), JsVal::Null);
    assert_eq!(compute_zhuang_retail_ratio(&j(json!({"holderCount": 0}))), JsVal::Null);

    let zr2 = compute_zhuang_retail(
        &j(json!([
            {"floatPct": 50, "score": 3, "tokenCount": 300},
            {"floatPct": 30, "score": 2, "rawTotal": 10, "tokenCount": 10, "lowTinyRatio": 0.6},
            {"floatPct": 20, "score": 1, "rawTotal": 2, "tokenCount": 2}
        ])),
        None,
    ).expect("zr2");
    let z2 = jval(&zr2);
    let r2 = jval(&compute_zhuang_retail_ratio(&zr2));
    approx(&r2, 1.0);
    assert_eq!(z2["minZR"], json!(2));
    assert_eq!(z2["gapZR"], json!(-1));
}

#[test]
fn scorer_aggregate_and_end_to_end() {
    let holders = j(json!([
        {"address": "0xA", "floatPct": 60, "score": 4},
        {"address": "0xB", "floatPct": 40, "score": 1},
        {"address": "0xC", "floatPct": 0, "score": 5}
    ]));
    let agg = jval(
        &aggregate_token_score(
            &holders,
            &j(json!({})),
            &j(json!({"topN": 20, "topNMode": "all"})),
            &j(json!({})),
        )
        .unwrap(),
    );
    approx(&agg["totalScore"], 2.8);
    assert_eq!(agg["penalized"], json!(false));
    // top1 mode must pick the highest floatPct holder (descending sort)
    let agg = jval(
        &aggregate_token_score(
            &holders,
            &j(json!({})),
            &j(json!({"topN": 1, "topNMode": "top"})),
            &j(json!({})),
        )
        .unwrap(),
    );
    approx(&agg["totalScore"], 2.4);
    approx(&agg["totalScoreAll"], 2.8);
    assert_eq!(agg["topN"][0]["address"], json!("0xA"));

    let agg = jval(
        &aggregate_token_score(
            &holders,
            &j(json!({"walletHoldingPct": 5})),
            &j(json!({"topNMode": "all"})),
            &j(json!({})),
        )
        .unwrap(),
    );
    approx(&agg["totalScore"], 2.0);
    assert_eq!(agg["penalized"], json!(true));
    assert_eq!(agg["penaltyReason"], json!("low_float"));

    // scoreTokenFromHolders end-to-end + creator neutral boost
    let mut profiles = vec![
        mk_profile(json!({"address": "0xA", "tokenCount": 50, "totalBnb": 80, "avgBnb": 4})),
        mk_profile(json!({"address": "0xB", "tokenCount": 5, "totalBnb": 0, "avgBnb": 0})),
        mk_profile(json!({"address": "0xC", "isCreator": true, "source": "realtime", "tokenCount": 1, "rawTotal": 1, "totalBnb": 0, "avgBnb": 0})),
        mk_profile(json!({"address": "0xD", "source": "realtime", "tokenCount": 5, "rawTotal": 5, "totalBnb": 0, "avgBnb": 0})),
        mk_profile(json!({"address": "0xE", "isCreator": true, "source": "offline", "tokenCount": 1, "rawTotal": 1, "totalBnb": 0, "avgBnb": 0})),
    ];
    let ws = score_token_from_holders(
        &mut profiles,
        &j(json!({"walletHoldingPct": 50})),
        &j(json!({"strategy": "v1", "topN": 20, "topNMode": "all"})),
        &j(json!({})),
        None,
    )
    .expect("score tokens");
    approx(&jval(&profiles[0])["score"], 4.25);
    approx(&jval(&profiles[1])["score"], 0.25);
    assert_eq!(jval(&profiles[2])["score"], json!(1.5));
    let b2 = jval(&prop(&profiles[2], "scoreBreakdown"));
    assert_eq!(b2["creatorNewNeutral"], json!(true));
    approx(&jval(&profiles[3])["score"], 0.25);
    approx(&jval(&profiles[4])["score"], 0.25);
    let w = jval(&ws);
    assert_eq!(w["holderCount"], json!(5));
    assert_eq!(w["scoredHolderCount"], json!(5));
    assert_eq!(w["scorerVersion"], json!("v1"));
    assert_eq!(w["topNMode"], json!("all"));
}

#[test]
fn jstime_timeclip_and_date_ms() {
    use richer_analysis::jstime::{date_ms_of, date_parse_ms};
    let dm = |v: JsVal| date_ms_of(&v);
    let z = dm(j(json!(-0.5)));
    assert_eq!(z, 0.0);
    assert!(z.is_sign_positive(), "JS TimeClip(-0.5) must be +0 (not -0)");
    let z2 = dm(j(json!(-0.0)));
    assert!(z2.is_sign_positive(), "TimeClip(-0) → +0");
    // V8 Date.parse day overflow (MakeDay): DD 01-31 accepted then normalized.
    assert_eq!(date_parse_ms("2025-02-29"), 1_740_787_200_000.0);
    assert_eq!(date_parse_ms("2025-04-31"), 1_746_057_600_000.0);
    assert_eq!(date_parse_ms("2025-02-30T00:00:00Z"), 1_740_873_600_000.0);
    assert_eq!(date_parse_ms("2025-12-31T24:00:00Z"), 1_767_225_600_000.0);
    assert!(date_parse_ms("2025-02-32").is_nan());
    assert!(date_parse_ms("2025-01-00").is_nan());
    assert!(date_parse_ms("2025-13-01").is_nan());
    assert_eq!(dm(j(json!(1.9))), 1.0);
    assert_eq!(dm(j(json!(-1.9))), -1.0);
    assert_eq!(dm(j(json!(8640000000000000i64))), 8640000000000000.0);
    assert!(dm(j(json!({"$jsNumber": "NaN"}))).is_nan());
    assert!(dm(j(json!({"$jsNumber": "Infinity"}))).is_nan());
    assert!(dm(j(json!(100000000000000000000.0))).is_nan());
    assert_eq!(dm(j(json!(null))), 0.0);
    assert_eq!(dm(j(json!(true))), 1.0);
    assert_eq!(dm(j(json!("2025-10-09T08:53:20.000Z"))), 1760000000000.0);
    assert!(dm(j(json!("1758500000001"))).is_nan());
}
