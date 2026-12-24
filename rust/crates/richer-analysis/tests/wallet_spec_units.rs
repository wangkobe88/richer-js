//! W0-W5 wallet-profile-scoring spec unit tests (direct assertions complementing
//! the JS-oracle fixture parity suite `wallet_profile_scoring_parity`).

use std::collections::HashSet;

use richer_analysis::jsutil::*;
use richer_analysis::tpa_io::{
    ClientProvider, TpaDeps, TickStore, TokenProfileRepo, WalletScorer,
};
use richer_analysis::tpa_service::TpaGateService;
use richer_analysis::wallet;
use richer_analysis::wallet::classifier::{
    classify_holder, classify_holder_detail, compute_zhuang_retail,
    compute_zhuang_retail_ratio, is_sniper_like, zhuang_subtype,
};
use richer_analysis::wallet::constants::{
    default_params, HIGH_FREQ_THRESHOLD as WALLET_HF, ZR_SNIPER_TOKENCOUNT_THR,
};
use richer_analysis::wallet::observable::{
    compute_good_action, compute_low_level_bad_action, compute_tiny_level_bad_action,
    merge_good_action, merge_low_level_bad_action,
};
use richer_analysis::wallet::profile_builder::{
    amount_bucket, build_profile_from_ticks, merge_offline_profile, min_ignore_null,
};
use richer_analysis::wallet::scorer::{
    aggregate_token_score, apply_low_float_penalty, score_profile, score_token_from_holders,
    strategy_names,
};
use richer_analysis::wallet::tpa_adapter::{RealWalletProfileBuilder, RealWalletScorer};
use richer_core::FixedClock;
use richer_strategy::JsVal;

const T0: f64 = 1_758_500_000_000.0;

fn obj(pairs: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(pairs)
}
fn num(x: f64) -> JsVal {
    JsVal::Number(x)
}
fn s(x: &str) -> JsVal {
    JsVal::str(x)
}
fn tick(tok: &str, bt: impl Into<JsVal>, side: &str, bnb: JsVal, block: JsVal) -> JsVal {
    obj(vec![
        ("token_address", s(tok)),
        ("trade_type", s(side)),
        ("bnb_amount", bnb),
        ("price_usd", num(0.0)),
        ("block_time", bt.into()),
        ("block_number", block),
    ])
}
fn tp_map(entries: Vec<(&str, JsVal)>) -> JsVal {
    let pairs: Vec<JsVal> = entries
        .into_iter()
        .map(|(k, v)| JsVal::array(vec![s(k), v]))
        .collect();
    obj(vec![("$jsMap", JsVal::array(pairs))])
}
fn prof(cat: &str, extra: Vec<(&str, JsVal)>) -> JsVal {
    let mut entries = vec![("category", s(cat))];
    entries.extend(extra);
    obj(entries)
}
fn base_profile(extra: Vec<(&str, JsVal)>) -> JsVal {
    let mut entries = vec![
        ("totalBnb", num(80.0)),
        ("avgBnb", num(4.0)),
        ("buyCount", num(10.0)),
        ("sellCount", num(10.0)),
        ("effectiveTradeCount", num(60.0)),
        ("largeTradeCount", num(10.0)),
    ];
    entries.extend(extra);
    obj(entries)
}
fn score_of(p: JsVal, opts: JsVal, bad: Option<&HashSet<String>>) -> JsVal {
    score_profile(&p, &opts, bad).expect("score_profile")
}
fn score_num(p: JsVal, opts: JsVal, bad: Option<&HashSet<String>>) -> f64 {
    to_num(&prop(&score_of(p, opts, bad), "score"))
}

#[test]
fn wallet_high_freq_threshold_exact() {
    assert_eq!(richer_core::wallet_profile::HIGH_FREQ_THRESHOLD, 200usize);
    assert_eq!(WALLET_HF, 200usize);
    assert_eq!(wallet::HIGH_FREQ_THRESHOLD, 200usize);
    // source lock: no duplicate numeric definition in richer-analysis/src
    let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut hits = 0usize;
    fn walk(dir: &std::path::Path, hits: &mut usize) {
        if let Ok(rd) = std::fs::read_dir(dir) {
            for e in rd.flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(&p, hits);
                } else if p.extension().and_then(|x| x.to_str()) == Some("rs") {
                    let txt = std::fs::read_to_string(&p).unwrap_or_default();
                    for line in txt.lines() {
                        let l = line.trim();
                        if l.contains("const HIGH_FREQ_THRESHOLD") && l.contains("200") {
                            *hits += 1;
                        }
                    }
                }
            }
        }
    }
    walk(&root, &mut hits);
    assert_eq!(hits, 0, "HIGH_FREQ_THRESHOLD literal must live only in richer-core");
}

#[test]
fn wallet_amount_bucket_boundaries_and_min_ignore_null() {
    assert_eq!(amount_bucket(0.0003), "dust");
    assert_eq!(amount_bucket(0.0004), "tiny");
    assert_eq!(amount_bucket(0.019), "tiny");
    assert_eq!(amount_bucket(0.02), "small");
    assert_eq!(amount_bucket(0.199), "small");
    assert_eq!(amount_bucket(0.2), "medium");
    assert_eq!(amount_bucket(0.799), "medium");
    assert_eq!(amount_bucket(0.8), "big");
    assert_eq!(amount_bucket(f64::NAN), "big");
    assert_eq!(amount_bucket(f64::INFINITY), "big");
    assert_eq!(amount_bucket(f64::NEG_INFINITY), "dust");
    assert_eq!(amount_bucket(-0.0), "dust");
    assert_eq!(min_ignore_null(&[JsVal::Null, JsVal::Undefined]), JsVal::Null);
    assert_eq!(to_num(&min_ignore_null(&[JsVal::Null, num(5.0), num(3.0)])), 3.0);
    assert!(to_num(&min_ignore_null(&[num(f64::NAN), num(T0)])).is_nan());
    assert_eq!(to_num(&min_ignore_null(&[num(T0), num(f64::NAN), num(T0 + 1.0)])), T0);
    assert_eq!(str_of(&min_ignore_null(&[s("10"), s("9")])), "10");
    // composite ToPrimitive string compare ([1,2] -> "1,2" < "2")
    let r = min_ignore_null(&[s("2"), JsVal::array(vec![num(1.0), num(2.0)])]);
    assert!(matches!(r, JsVal::Array(_)));
    let r2 = min_ignore_null(&[obj(vec![]), s("2")]);
    assert_eq!(str_of(&r2), "2");
}

#[test]
fn wallet_profile_builder_basic_hold_agg() {
    let empty = tp_map(vec![]);
    let opts = obj(vec![("asOfMs", JsVal::Null)]);
    let p = build_profile_from_ticks(&JsVal::array(vec![]), &empty, &opts).expect("build");
    assert_eq!(to_num(&prop(&p, "tickCount")), 0.0);
    assert!(matches!(prop(&p, "medianHoldSeconds"), JsVal::Null));
    assert!(matches!(prop(&p, "firstSeenMs"), JsVal::Null));
    assert!(matches!(prop(&p, "tier2Ratio"), JsVal::Null));
    assert_eq!(object_key_count(&p), 29);
    // AVG 6-tick example
    let avg_ticks = vec![
        tick("A", num(T0), "buy", num(0.1), num(1.0)),
        tick("A", num(T0 + 4999.0), "buy", num(0.1), num(1.0)),
        tick("A", num(T0 + 9999.0), "buy", num(0.1), num(1.0)),
        tick("A", num(T0 + 14999.0), "buy", num(0.1), num(1.0)),
        tick("A", num(T0 + 14999.0), "sell", num(0.1), num(1.0)),
        tick("A", num(T0 + 14999.0), "buy", num(0.1), num(1.0)),
    ];
    let p = build_profile_from_ticks(&JsVal::array(avg_ticks), &empty, &opts).expect("build");
    assert_eq!(to_num(&prop(&p, "aggregatedTradeCount")), 4.0);
    assert!((to_num(&prop(&p, "totalBnb")) - 0.6).abs() < 1e-12);
    assert!((to_num(&prop(&p, "avgBnb")) - 0.15).abs() < 1e-12);
    // even FIFO median [10,30] -> 30 / avg 20
    let even = vec![
        tick("A", num(T0), "buy", num(0.5), num(1.0)),
        tick("A", num(T0 + 10000.0), "sell", num(0.5), num(1.0)),
        tick("A", num(T0 + 20000.0), "buy", num(0.5), num(1.0)),
        tick("A", num(T0 + 50000.0), "sell", num(0.5), num(1.0)),
    ];
    let p = build_profile_from_ticks(&JsVal::array(even), &empty, &opts).expect("build");
    assert_eq!(to_num(&prop(&p, "avgHoldSeconds")), 20.0);
    assert_eq!(to_num(&prop(&p, "medianHoldSeconds")), 30.0);
}

fn object_key_count(v: &JsVal) -> usize {
    match v {
        JsVal::Object(es) => es.len(),
        _ => 0,
    }
}

#[test]
fn wallet_profile_builder_bad_action_and_tier2() {
    let peak = T0 + 100000.0;
    let floor = T0 + 200000.0;
    let wprof = prof(
        "wash",
        vec![
            ("firstTickTime", num(T0)),
            (
                "flashCrashPeriod",
                obj(vec![("peakTime", num(peak)), ("floorTime", num(floor))]),
            ),
            ("violentCrashBlocks", JsVal::array(vec![num(555.0)])),
        ],
    );
    let tps = tp_map(vec![("W", wprof)]);
    let ticks = vec![
        tick("W", num(T0), "buy", num(0.1), num(1.0)),
        tick("W", num(T0 - 1.0), "buy", num(0.5), num(1.0)),
        tick("W", num(T0 + 60000.0), "buy", num(0.5), num(1.0)),
        tick("W", num(peak), "sell", num(0.02), num(555.0)),
        tick("W", num(floor), "sell", num(0.02), num(555.0)),
        tick("W", num(peak - 1.0), "sell", num(0.6), num(555.0)),
        tick("W", num(peak + 10.0), "sell", num(1.999), num(555.0)),
        tick("W", num(peak + 10.0), "sell", num(2.0), num(555.0)),
        tick("W", num(peak + 10.0), "sell", num(0.6), s("555")),
    ];
    let opts = obj(vec![("asOfMs", num(peak + 10.0))]);
    let p = build_profile_from_ticks(&JsVal::array(ticks), &tps, &opts).expect("build");
    assert_eq!(to_num(&prop(&p, "earlyLargeBuyCount")), 1.0);
    assert_eq!(to_num(&prop(&p, "badBuyCount")), 1.0);
    // within [peak, floor] (peak+10 < floor): peak, floor, 1.999, 2.0, 0.6(str blk) all wash
    assert_eq!(to_num(&prop(&p, "badSellCount")), 5.0);
    assert_eq!(to_num(&prop(&p, "crashLargeSellCount")), 5.0);
    // Tier2 counts 0.6@peak-1 + 1.999@peak+10 (outside period still counts; string block excluded; 2.0 excl)
    assert_eq!(to_num(&prop(&p, "tier2CrashBlockSellCount")), 2.0);
    assert_eq!(prop(&p, "badAction").js_truthy(), true);
    // firstTickTime=0 falsy -> no bad_buy
    let tps0 = tp_map(vec![("W", prof("wash", vec![("firstTickTime", num(0.0))]))]);
    let p0 = build_profile_from_ticks(
        &JsVal::array(vec![tick("W", num(T0), "buy", num(0.5), num(1.0))]),
        &tps0,
        &opts,
    )
    .expect("build");
    assert_eq!(to_num(&prop(&p0, "earlyLargeBuyCount")), 0.0);
}

#[test]
fn wallet_profile_builder_merge_sentinel_and_fields() {
    let off = obj(vec![("tickCount", num(1.0))]);
    let err = merge_offline_profile(&off, &JsVal::object()).unwrap_err();
    assert_eq!(
        err,
        "stale offline profile: missing aggregatedTradeCount (rerun build-wallet-profiles)"
    );
    let m = merge_offline_profile(&JsVal::object(), &JsVal::object()).expect("merge");
    assert_eq!(object_key_count(&m), 29);
    for k in [
        "rawTotal", "tokenCount", "effectiveTokenCount", "buckets", "dustRatio",
        "lowRatio", "lowTinyRatio", "avgHoldSeconds", "medianHoldSeconds",
    ] {
        assert!(matches!(prop(&m, k), JsVal::Undefined), "{} should be undefined", k);
    }
    assert!(matches!(prop(&m, "firstSeenMs"), JsVal::Null));
    assert!(matches!(prop(&m, "tier2Ratio"), JsVal::Null));
    // pure no-mutation (DIV-M3-WALLET-001): input missing tier2 stays missing
    let before = obj(vec![("tickCount", num(0.0))]);
    let before_json = before.to_fixture_json();
    let _ = merge_offline_profile(&before, &JsVal::object()).expect("merge");
    assert_eq!(before.to_fixture_json(), before_json);
    assert!(!has_prop(&before, "tier2CrashBlockSellCount"));
    // Value string concat (DIV-M3-WALLET-002)
    let o = obj(vec![
        ("tickCount", num(1.0)),
        ("totalBnb", s("2")),
        ("aggregatedTradeCount", num(1.0)),
        ("buyCount", num(1.0)),
        ("badAction", JsVal::Bool(false)),
    ]);
    let i = obj(vec![
        ("tickCount", num(1.0)),
        ("totalBnb", s("3")),
        ("aggregatedTradeCount", num(1.0)),
    ]);
    let m = merge_offline_profile(&o, &i).expect("merge");
    assert_eq!(str_of(&prop(&m, "totalBnb")), "23");
    assert_eq!(to_num(&prop(&m, "avgBnb")), 11.5);
    assert_eq!(to_num(&prop(&m, "tickCount")), 2.0);
}

#[test]
fn wallet_profile_builder_compaction_invariant() {
    let tps = tp_map(vec![
        (
            "A",
            prof(
                "wash",
                vec![
                    ("firstTickTime", num(T0)),
                    (
                        "flashCrashPeriod",
                        obj(vec![
                            ("peakTime", num(T0 + 100000.0)),
                            ("floorTime", num(T0 + 200000.0)),
                        ]),
                    ),
                    ("violentCrashBlocks", JsVal::array(vec![num(77.0)])),
                ],
            ),
        ),
        ("B", prof("quality", vec![("firstTickTime", num(T0))])),
    ]);
    let mut ticks = Vec::new();
    for i in 0..40 {
        ticks.push(tick(
            if i % 2 == 1 { "A" } else { "B" },
            num(T0 + (i as f64) * 2000.0),
            if i % 3 == 0 { "sell" } else { "buy" },
            num(if i % 5 == 0 { 0.6 } else { 0.05 }),
            num(i as f64),
        ));
    }
    ticks.push(tick("A", num(T0 + 100500.0), "sell", num(0.7), num(77.0)));
    let opts = obj(vec![("asOfMs", JsVal::Null)]);
    let full = build_profile_from_ticks(&JsVal::array(ticks.clone()), &tps, &opts).expect("full");
    let off =
        build_profile_from_ticks(&JsVal::array(ticks[..18].to_vec()), &tps, &opts).expect("off");
    let inc =
        build_profile_from_ticks(&JsVal::array(ticks[18..].to_vec()), &tps, &opts).expect("inc");
    let merged = merge_offline_profile(&off, &inc).expect("merge");
    assert_eq!(to_num(&prop(&full, "tickCount")), 41.0);
    assert_eq!(to_num(&prop(&full, "aggregatedTradeCount")), 29.0);
    assert_eq!(to_num(&prop(&merged, "aggregatedTradeCount")), 30.0);
    assert_eq!(to_num(&prop(&full, "badCount14d")), 3.0);
    assert_eq!(to_num(&prop(&merged, "badCount14d")), 3.0);
    assert_eq!(to_num(&prop(&merged, "tier2CrashBlockSellCount")), 1.0);
    // offline-exclusive fields (hold/buckets) preserved from offline segment
    assert_eq!(to_num(&prop(&merged, "medianHoldSeconds")), 20.0);
    assert_eq!(to_num(&prop(&merged, "avgHoldSeconds")), 20.0);
}

#[test]
fn wallet_profile_builder_nan_inf_negzero() {
    let empty = tp_map(vec![]);
    let opts = obj(vec![("asOfMs", JsVal::Null)]);
    let ticks = vec![
        tick("A", JsVal::Undefined, "buy", num(0.1), num(1.0)),
        tick("A", num(T0), "buy", num(0.1), num(1.0)),
    ];
    let p = build_profile_from_ticks(&JsVal::array(ticks), &empty, &opts).expect("build");
    assert!(to_num(&prop(&p, "firstSeenMs")).is_nan());
    let bad = vec![
        tick("A", s("bad"), "buy", num(0.5), num(1.0)),
        tick("A", s("bad"), "sell", num(0.5), num(1.0)),
    ];
    let p = build_profile_from_ticks(&JsVal::array(bad), &empty, &opts).expect("build");
    assert!(to_num(&prop(&p, "avgHoldSeconds")).is_nan());
    assert!(to_num(&prop(&p, "medianHoldSeconds")).is_nan());
    let null_bt = vec![tick("A", JsVal::Null, "buy", num(0.1), num(1.0))];
    let p = build_profile_from_ticks(&JsVal::array(null_bt), &empty, &opts).expect("build");
    assert_eq!(to_num(&prop(&p, "firstSeenMs")), 0.0);
}

#[test]
fn wallet_low_level_bad_action_thresholds_and_quirks() {
    let tps = tp_map(vec![(
        "W",
        prof(
            "wash",
            vec![
                ("firstTickTime", num(T0)),
                (
                    "flashCrashPeriod",
                    obj(vec![
                        ("peakTime", num(T0 + 1000.0)),
                        ("floorTime", num(T0 + 2000.0)),
                    ]),
                ),
            ],
        ),
    )]);
    let ticks = vec![
        tick("W", num(T0), "buy", num(0.6), num(1.0)),
        tick("W", num(T0 + 1.0), "buy", num(1.0), num(1.0)),
        tick("W", num(T0 + 2.0), "buy", num(0.2), num(1.0)),
        tick("W", num(T0 + 1000.0), "sell", num(1.0), num(1.0)),
        tick("W", num(T0 + 1001.0), "sell", num(0.5), num(1.0)),
        tick("W", num(T0 + 1002.0), "sell", num(0.2), num(1.0)),
    ];
    let r = compute_low_level_bad_action(
        &JsVal::array(ticks.clone()),
        &tps,
        &JsVal::Undefined,
    )
    .expect("ll");
    assert_eq!(to_num(&prop(&prop(&prop(&r, "buy"), "0.6"), "early")), 2.0);
    assert_eq!(to_num(&prop(&prop(&prop(&r, "buy"), "0.6"), "bad")), 2.0);
    assert_eq!(to_num(&prop(&prop(&prop(&r, "sell"), "1"), "crash")), 1.0);
    assert_eq!(to_num(&prop(&prop(&prop(&r, "sell"), "1"), "bad")), 1.0);
    // duplicate thresholds double-count via shared key object
    let dup_cfg = obj(vec![
        ("enabled", JsVal::Bool(true)),
        (
            "buyBnbThresholds",
            JsVal::array(vec![num(0.6), num(0.6)]),
        ),
        ("sellBnbThresholds", JsVal::array(vec![])),
    ]);
    let r = compute_low_level_bad_action(
        &JsVal::array(vec![tick("W", num(T0), "buy", num(5.0), num(1.0))]),
        &tps,
        &dup_cfg,
    )
    .expect("ll");
    assert_eq!(to_num(&prop(&prop(&prop(&r, "buy"), "0.6"), "early")), 2.0);
    assert_eq!(to_num(&prop(&prop(&prop(&r, "buy"), "0.6"), "bad")), 2.0);
    // disabled / config null -> null
    let disabled = obj(vec![("enabled", JsVal::Bool(false))]);
    assert!(matches!(
        compute_low_level_bad_action(&JsVal::array(ticks.clone()), &tps, &disabled).unwrap(),
        JsVal::Null
    ));
    assert!(matches!(
        compute_low_level_bad_action(&JsVal::array(ticks.clone()), &tps, &JsVal::Null).unwrap(),
        JsVal::Null
    ));
    // tiny alias default
    let tl = compute_tiny_level_bad_action(&JsVal::array(ticks.clone()), &tps, &JsVal::Undefined)
        .expect("tl");
    assert_eq!(to_num(&prop(&prop(&prop(&tl, "buy"), "0.2"), "early")), 3.0);
    assert_eq!(to_num(&prop(&prop(&prop(&tl, "sell"), "0.2"), "crash")), 3.0);
    // merge asymmetric keys + single-side passthrough
    let a = obj(vec![
        (
            "buy",
            obj(vec![(
                "0.6",
                obj(vec![("early", num(1.0)), ("bad", num(1.0))]),
            )]),
        ),
        (
            "sell",
            obj(vec![(
                "1",
                obj(vec![("crash", num(2.0)), ("bad", num(1.0))]),
            )]),
        ),
    ]);
    let b = obj(vec![
        (
            "buy",
            obj(vec![(
                "0.6",
                obj(vec![("early", num(2.0)), ("bad", num(0.0))]),
            )]),
        ),
        (
            "sell",
            obj(vec![(
                "1",
                obj(vec![("crash", num(1.0)), ("bad", num(1.0))]),
            )]),
        ),
    ]);
    let m = merge_low_level_bad_action(&a, &b);
    let b06 = prop(&prop(&m, "buy"), "0.6");
    assert_eq!(to_num(&prop(&b06, "early")), 3.0);
    assert_eq!(to_num(&prop(&b06, "crash")), 0.0);
    let s1 = prop(&prop(&m, "sell"), "1");
    assert_eq!(to_num(&prop(&s1, "early")), 0.0);
    assert_eq!(to_num(&prop(&s1, "crash")), 3.0);
    assert!(matches!(merge_low_level_bad_action(&JsVal::Null, &JsVal::Null), JsVal::Null));
}

#[test]
fn wallet_good_action_and_merges() {
    let tps = tp_map(vec![
        ("W", prof("wash", vec![("firstTickTime", num(T0))])),
        ("N", prof("high_mcap_wash", vec![("firstTickTime", num(T0))])),
        ("G", prof("quality", vec![("firstTickTime", num(T0))])),
    ]);
    let ticks = vec![
        tick("W", num(T0), "buy", num(2.0), num(1.0)),
        tick("W", num(T0 + 1.0), "buy", num(4.0), num(1.0)),
        tick("N", num(T0), "buy", num(5.0), num(1.0)),
        tick("G", num(T0), "buy", num(2.0), num(1.0)),
        tick("G", num(T0 + 1.0), "buy", num(4.0), num(1.0)),
        tick("G", num(T0 + 2.0), "sell", num(9.0), num(1.0)),
        tick("G", num(T0 + 3.0), "buy", num(0.1), num(1.0)),
    ];
    let g = compute_good_action(&JsVal::array(ticks), &tps, &JsVal::Undefined).expect("good");
    let b2 = prop(&prop(&g, "buy"), "2");
    // N (high_mcap_wash) is neutral-skipped; W2/W4 + G2/G4 all >= 2
    assert_eq!(to_num(&prop(&b2, "early")), 4.0);
    assert_eq!(to_num(&prop(&b2, "good")), 2.0);
    assert_eq!(to_num(&prop(&b2, "goodBnb")), 6.0);
    assert_eq!(to_num(&prop(&b2, "allBnb")), 12.0);
    let b4 = prop(&prop(&g, "buy"), "4");
    assert_eq!(to_num(&prop(&b4, "early")), 2.0);
    assert_eq!(to_num(&prop(&b4, "good")), 1.0);
    assert_eq!(to_num(&prop(&b4, "goodBnb")), 4.0);
    assert_eq!(to_num(&prop(&b4, "allBnb")), 8.0);
    let ga = obj(vec![(
        "buy",
        obj(vec![(
            "2",
            obj(vec![
                ("early", num(2.0)),
                ("good", num(0.0)),
                ("goodBnb", num(0.0)),
                ("allBnb", num(6.0)),
            ]),
        )]),
    )]);
    let gb = obj(vec![(
        "buy",
        obj(vec![(
            "2",
            obj(vec![
                ("early", num(1.0)),
                ("good", num(1.0)),
                ("goodBnb", num(2.0)),
                ("allBnb", num(1.0)),
            ]),
        )]),
    )]);
    let mg = merge_good_action(&ga, &gb);
    let m2 = prop(&prop(&mg, "buy"), "2");
    assert_eq!(to_num(&prop(&m2, "early")), 3.0);
    assert_eq!(to_num(&prop(&m2, "good")), 1.0);
    assert_eq!(to_num(&prop(&m2, "allBnb")), 7.0);
    assert!(matches!(merge_good_action(&JsVal::Null, &JsVal::Null), JsVal::Null));
}

#[test]
fn wallet_scorer_default_params_exact() {
    let p = default_params();
    assert_eq!(object_key_count(&p), 39);
    assert_eq!(to_num(&prop(&p, "volFloor")), 0.4);
    assert_eq!(to_num(&prop(&p, "volCeil")), 80.0);
    assert_eq!(to_num(&prop(&p, "holdFlatScore")), 0.25);
    assert_eq!(to_num(&prop(&p, "maliciousFloorPure")), 0.24);
    assert_eq!(to_num(&prop(&prop(&p, "lowFloat"), "penaltyCeiling")), 2.0);
    assert_eq!(to_num(&prop(&prop(&p, "tinyLevel"), "candThreshold")), 10.0);
    assert!(matches!(prop(&p, "lltlExtended"), JsVal::Null));
    assert_eq!(strategy_names(), vec!["v1"]);
    let err = score_profile(&JsVal::object(), &obj(vec![("strategy", s("v9"))]), None).unwrap_err();
    assert_eq!(err, "[WalletScorer] unknown strategy: v9");
}

#[test]
fn wallet_scorer_malicious_ceiling_full_table() {
    let base = base_profile(vec![]);
    assert_eq!(score_num(base.clone(), obj(vec![]), None), 4.25);
    for (ratio, expected) in [
        (0.4499, 4.25),
        (0.45, 3.2),
        (0.5, 2.933),
        (0.6, 2.4),
        (0.65, 2.0),
        (0.7, 1.6),
        (0.765, 1.08),
        (0.8, 0.8),
        (0.9, 0.533),
        (0.95, 0.4),
        (1.0, 0.24),
        (1.1, 0.24),
    ] {
        let early: f64 = 10000.0;
        let bad = (ratio * early).round();
        let p = base_profile(vec![
            ("earlyLargeBuyCount", num(early)),
            ("badBuyCount", num(bad)),
        ]);
        let got = score_num(p, obj(vec![]), None);
        assert!(
            (got - expected).abs() < 1e-9,
            "ratio {} -> {} expected {}",
            ratio,
            got,
            expected
        );
    }
    // two-sided independent: badBuy 3/10 + badSell 10/10 -> eff 1.0 (not 13/20)
    let p = base_profile(vec![
        ("earlyLargeBuyCount", num(10.0)),
        ("badBuyCount", num(3.0)),
        ("crashLargeSellCount", num(10.0)),
        ("badSellCount", num(10.0)),
    ]);
    let r = score_of(p, obj(vec![]), None);
    assert_eq!(to_num(&prop(&r, "score")), 0.24);
    let mc = prop(&prop(&r, "breakdown"), "maliciousCap");
    assert_eq!(to_num(&prop(&mc, "effBadRatio")), 1.0);
    assert_eq!(str_of(&prop(&mc, "side")), "sell");
    assert_eq!(to_num(&prop(&mc, "totalCand")), 20.0);
    assert_eq!(to_num(&prop(&mc, "totalBad")), 13.0);
}

#[test]
fn wallet_scorer_tier2_lowvol_lltl_and_lowfloat() {
    // tier2 anchors
    let mk = |ratio: f64, count: f64| {
        base_profile(vec![
            ("tier2Ratio", num(ratio)),
            ("tier2CrashBlockSellCount", num(count)),
        ])
    };
    assert!((score_num(mk(0.05, 0.0), obj(vec![]), None) - 3.91).abs() < 1e-9);
    assert!((score_num(mk(0.3, 0.0), obj(vec![]), None) - 2.338).abs() < 1e-9);
    assert!((score_num(mk(0.05, 20.0), obj(vec![]), None) - 3.206).abs() < 1e-9);
    assert!(to_num(&prop(&score_of(mk(f64::NAN, 3.0), obj(vec![]), None), "score")).is_nan() == false);
    let nan_ratio = prop(
        &prop(&prop(&score_of(mk(f64::NAN, 3.0), obj(vec![]), None), "breakdown"), "tier2Penalty"),
        "ratioFactor",
    );
    assert_eq!(to_num(&nan_ratio), 0.3);
    let nan_count = prop(
        &prop(&prop(&score_of(mk(0.5, f64::NAN), obj(vec![]), None), "breakdown"), "tier2Penalty"),
        "countFactor",
    );
    assert_eq!(to_num(&nan_count), 0.55);
    // lowVol anchors
    for (total, avg, expected) in [
        (0.0, 4.0, 1.6),
        (0.6, 4.0, 1.8),
        (1.2, 4.0, 2.0),
        (2.0, 4.0, 2.114),
        (-5.0, 0.0, 0.25),
        (-5.0, 4.0, 1.6),
    ] {
        let p = base_profile(vec![("totalBnb", num(total)), ("avgBnb", num(avg))]);
        let got = score_num(p, obj(vec![]), None);
        assert!((got - expected).abs() < 1e-9, "total {} avg {} -> {}", total, avg, got);
    }
    // lltlExtended activation + guard via params override (shallow merge)
    let tl_p = base_profile(vec![(
        "tinyLevelBadAction",
        obj(vec![(
            "buy",
            obj(vec![(
                "0.2",
                obj(vec![("early", num(12.0)), ("bad", num(9.0))]),
            )]),
        )]),
    )]);
    let opts = obj(vec![
        ("params", obj(vec![(
            "lltlExtended",
            obj(vec![
                ("effThreshold", num(0.6)),
                ("candThreshold", num(10.0)),
                ("ceiling", num(1.2)),
            ]),
        )])),
    ]);
    assert_eq!(score_num(tl_p.clone(), opts, None), 1.2);
    let ext = prop(
        &prop(&prop(&score_of(tl_p, obj(vec![]), None), "breakdown"), "lltlExtCap"),
        "ceiling",
    );
    assert!(matches!(ext, JsVal::Null));
    // lowFloat penalty
    let prev = obj(vec![
        ("totalScore", num(3.0)),
        ("penalized", JsVal::Bool(false)),
        ("penaltyReason", JsVal::Null),
    ]);
    let ctx = obj(vec![("walletHoldingPct", num(5.0))]);
    let r = apply_low_float_penalty(&prev, &ctx, &JsVal::Undefined).expect("lf");
    assert_eq!(to_num(&prop(&r, "totalScore")), 2.0);
    assert_eq!(prop(&r, "penalized").js_truthy(), true);
    assert_eq!(str_of(&prop(&r, "penaltyReason")), "low_float");
    let ctx12 = obj(vec![("walletHoldingPct", num(12.0))]);
    let r = apply_low_float_penalty(&prev, &ctx12, &JsVal::Undefined).expect("lf");
    assert_eq!(to_num(&prop(&r, "totalScore")), 3.0);
    assert_eq!(prop(&r, "penalized").js_truthy(), false);
    // prev totalScore null -> passthrough + lowFloat only
    let prev_null = obj(vec![("totalScore", JsVal::Null)]);
    let r = apply_low_float_penalty(&prev_null, &ctx, &JsVal::Undefined).expect("lf");
    assert!(matches!(prop(&r, "totalScore"), JsVal::Null));
    assert!(!has_prop(&r, "penalized"));
}

#[test]
fn wallet_scorer_human_cap_injected_snapshot() {
    let p = base_profile(vec![("address", s("0xAA"))]);
    let opts = obj(vec![]);
    // None snapshot -> loaded:false, no cap
    let r_none = score_of(p.clone(), opts.clone(), None);
    assert_eq!(to_num(&prop(&r_none, "score")), 4.25);
    assert!(!prop(&prop(&prop(&r_none, "breakdown"), "badActionByHumanCap"), "loaded").js_truthy());
    // Some(empty) -> loaded:true, no hit
    let empty: HashSet<String> = HashSet::new();
    let r_empty = score_of(p.clone(), opts.clone(), Some(&empty));
    assert_eq!(to_num(&prop(&r_empty, "score")), 4.25);
    assert!(prop(&prop(&prop(&r_empty, "breakdown"), "badActionByHumanCap"), "loaded").js_truthy());
    // Some({0xAA}) exact case hit -> cap 0.5
    let mut set = HashSet::new();
    set.insert("0xAA".to_string());
    let r_hit = score_of(p.clone(), opts.clone(), Some(&set));
    assert_eq!(to_num(&prop(&r_hit, "score")), 0.5);
    assert_eq!(
        prop(&prop(&prop(&r_hit, "breakdown"), "badActionByHumanCap"), "applied").js_truthy(),
        true
    );
    // lowercase address miss (case-sensitive)
    let lower = base_profile(vec![("address", s("0xaa"))]);
    assert_eq!(score_num(lower, opts.clone(), Some(&set)), 4.25);
    // sniper-like (tc >= 300, non-creator) -> sniperExempt, no cap
    let sniper = base_profile(vec![("address", s("0xAA")), ("tokenCount", num(300.0))]);
    let r_sniper = score_of(sniper, opts.clone(), Some(&set));
    assert_eq!(to_num(&prop(&r_sniper, "score")), 4.25);
    let cap = prop(&prop(&r_sniper, "breakdown"), "badActionByHumanCap");
    assert_eq!(prop(&cap, "sniperExempt").js_truthy(), true);
    assert_eq!(prop(&cap, "applied").js_truthy(), false);
    // creator cancels sniper exemption -> capped
    let creator = base_profile(vec![
        ("address", s("0xAA")),
        ("tokenCount", num(300.0)),
        ("isCreator", JsVal::Bool(true)),
    ]);
    assert_eq!(score_num(creator, opts, Some(&set)), 0.5);
    // classifyHolderDetail human override
    let neutral = obj(vec![
        ("tokenCount", num(50.0)),
        ("rawTotal", num(10.0)),
        ("address", s("0xAA")),
    ]);
    assert_eq!(classify_holder(&neutral, None).unwrap(), "neutral");
    assert_eq!(classify_holder(&neutral, Some(&set)).unwrap(), "zhuang");
    let sniper_like = obj(vec![
        ("tokenCount", num(300.0)),
        ("rawTotal", num(10.0)),
        ("lowTinyRatio", num(0.9)),
        ("address", s("0xAA")),
    ]);
    assert_eq!(classify_holder(&sniper_like, Some(&set)).unwrap(), "retail");
    let d = classify_holder_detail(&neutral, Some(&set)).expect("detail");
    assert_eq!(d.bucket, "zhuang");
    let sub = zhuang_subtype(&neutral, Some(&set)).unwrap();
    assert_eq!(prop(&sub, "dust").js_truthy(), false);
    assert_eq!(prop(&sub, "big").js_truthy(), false);
    assert_eq!(is_sniper_like(&sniper_like).expect("sniper"), true);
    assert_eq!(ZR_SNIPER_TOKENCOUNT_THR, 300.0);
}

#[test]
fn wallet_zhuang_retail_and_ratio_via_snapshot() {
    let holders = JsVal::array(vec![
        obj(vec![
            ("floatPct", num(40.0)),
            ("score", num(4.0)),
            ("tokenCount", num(50.0)),
            ("address", s("0xAA")),
        ]),
        obj(vec![
            ("floatPct", num(30.0)),
            ("score", num(2.0)),
            ("rawTotal", num(10.0)),
            ("tokenCount", num(10.0)),
            ("lowTinyRatio", num(0.6)),
        ]),
        obj(vec![
            ("floatPct", num(20.0)),
            ("score", num(1.0)),
            ("rawTotal", num(2.0)),
            ("tokenCount", num(2.0)),
        ]),
        obj(vec![("floatPct", num(10.0)), ("score", JsVal::Null)]),
    ]);
    let zr = compute_zhuang_retail(&holders, None).expect("zr");
    assert_eq!(to_num(&prop(&zr, "holderCount")), 3.0);
    assert_eq!(to_num(&prop(&zr, "ratio")), 3000.0);
    assert_eq!(to_num(&prop(&zr, "balance")), 0.0);
    assert_eq!(to_num(&prop(&zr, "neutralPct")), 44.44);
    assert_eq!(to_num(&prop(&zr, "zhuangDustPct")), 33.33);
    let mut set = HashSet::new();
    set.insert("0xAA".to_string());
    let zr_capped = compute_zhuang_retail(&holders, Some(&set)).expect("zr");
    assert!(to_num(&prop(&zr_capped, "zhuangPct")) > 0.0);
    // ratio edges
    assert!(matches!(compute_zhuang_retail_ratio(&JsVal::Null), JsVal::Null));
    assert!(matches!(compute_zhuang_retail_ratio(&JsVal::object()), JsVal::Null));
    let pure = obj(vec![
        ("holderCount", num(2.0)),
        ("retailPct", num(0.0)),
        ("zhuangPct", num(100.0)),
        ("newWalletPct", num(0.0)),
    ]);
    assert_eq!(to_num(&compute_zhuang_retail_ratio(&pure)), f64::INFINITY);
    let nan_retail = obj(vec![
        ("holderCount", num(1.0)),
        ("retailPct", num(f64::NAN)),
        ("zhuangPct", num(5.0)),
        ("newWalletPct", num(0.0)),
    ]);
    assert_eq!(to_num(&compute_zhuang_retail_ratio(&nan_retail)), f64::INFINITY);
    let strings = obj(vec![
        ("holderCount", num(1.0)),
        ("retailPct", s("10")),
        ("zhuangPct", s("5")),
        ("newWalletPct", s("5")),
    ]);
    assert_eq!(to_num(&compute_zhuang_retail_ratio(&strings)), 5.5);
}

#[test]
fn wallet_aggregate_low_float_and_creator_neutral() {
    let holders = JsVal::array(vec![
        obj(vec![("address", s("A")), ("floatPct", num(60.0)), ("score", num(4.0))]),
        obj(vec![("address", s("B")), ("floatPct", num(40.0)), ("score", num(1.0))]),
    ]);
    let hf = obj(vec![("walletHoldingPct", num(50.0))]);
    let ws = obj(vec![("topN", num(20.0)), ("topNMode", s("all"))]);
    let agg = aggregate_token_score(&holders, &hf, &ws, &JsVal::Undefined).expect("agg");
    assert_eq!(to_num(&prop(&agg, "totalScore")), 2.8);
    assert_eq!(to_num(&prop(&agg, "totalScoreAll")), 2.8);
    let top_ws = obj(vec![("topN", num(1.0)), ("topNMode", s("top"))]);
    let agg_top = aggregate_token_score(&holders, &hf, &top_ws, &JsVal::Undefined).expect("agg");
    assert_eq!(to_num(&prop(&agg_top, "totalScore")), 2.4);
    assert_eq!(to_num(&prop(&agg_top, "totalScoreAll")), 2.8);
    // lowFloat cap 5 < 12 -> 2.0
    let hf5 = obj(vec![("walletHoldingPct", num(5.0))]);
    let agg_lf = aggregate_token_score(&holders, &hf5, &ws, &JsVal::Undefined).expect("agg");
    assert_eq!(to_num(&prop(&agg_lf, "totalScore")), 2.0);
    assert_eq!(prop(&agg_lf, "penalized").js_truthy(), true);
    // walletScore null -> exact error
    let err = aggregate_token_score(&holders, &hf, &JsVal::Null, &JsVal::Undefined).unwrap_err();
    assert_eq!(err, "Cannot read properties of null (reading 'topN')");
    // scoreTokenFromHolders creator neutral 1.5 (incl. fallback raise)
    let mut profiles = vec![
        obj(vec![
            ("address", s("A")),
            ("totalBnb", num(80.0)),
            ("avgBnb", num(4.0)),
        ]),
        obj(vec![
            ("address", s("B")),
            ("totalBnb", num(0.0)),
            ("avgBnb", num(0.0)),
        ]),
        obj(vec![
            ("address", s("C")),
            ("totalBnb", num(0.0)),
            ("avgBnb", num(0.0)),
            ("isCreator", JsVal::Bool(true)),
            ("source", s("realtime")),
            ("tokenCount", num(1.0)),
        ]),
        obj(vec![
            ("address", s("E")),
            ("totalBnb", num(0.0)),
            ("avgBnb", num(0.0)),
            ("isCreator", JsVal::Bool(true)),
            ("source", s("offline")),
            ("tokenCount", num(1.0)),
        ]),
    ];
    let summary = score_token_from_holders(
        &mut profiles,
        &JsVal::object(),
        &obj(vec![("strategy", s("v1")), ("topN", num(20.0)), ("topNMode", s("all"))]),
        &JsVal::Undefined,
        None,
    )
    .expect("stfh");
    assert_eq!(object_key_count(&summary), 14);
    assert_eq!(to_num(&prop(&profiles[2], "score")), 1.5);
    assert_eq!(
        prop(&prop(&profiles[2], "scoreBreakdown"), "creatorNewNeutral").js_truthy(),
        true
    );
    assert_eq!(to_num(&prop(&profiles[3], "score")), 0.25);
    // walletScore null -> JS TypeError text
    let err = score_token_from_holders(
        &mut profiles,
        &JsVal::object(),
        &JsVal::Null,
        &JsVal::Undefined,
        None,
    )
    .unwrap_err();
    assert_eq!(err, "Cannot read properties of null (reading 'strategy')");
}

// ───────────────────────── W5 service seam units ─────────────────────────

struct FailClient;
impl ClientProvider for FailClient {
    fn get_client(&mut self) -> Result<(), String> {
        Err("client getter boom".to_string())
    }
}

#[derive(Default)]
struct TinyStore {
    fail_msg: Option<String>,
    ticks: Vec<JsVal>,
}
impl TickStore for TinyStore {
    fn select_latest_tick_id(&mut self) -> Result<Option<f64>, String> {
        if let Some(m) = &self.fail_msg {
            return Err(m.clone());
        }
        Ok(None)
    }
    fn select_ticks_before_id(&mut self, _l: f64, _n: usize) -> Result<Vec<JsVal>, String> {
        if let Some(m) = &self.fail_msg {
            return Err(m.clone());
        }
        Ok(Vec::new())
    }
    fn fetch_wallet_ticks(
        &mut self,
        _a: &str,
        _id: f64,
        _s: &str,
        _as: &str,
        _n: usize,
    ) -> Result<Vec<JsVal>, String> {
        if let Some(m) = &self.fail_msg {
            return Err(m.clone());
        }
        Ok(self.ticks.clone())
    }
    fn fetch_wallet_ticks_batch(
        &mut self,
        _a: &[String],
        _id: f64,
        _s: &str,
        _as: &str,
        _n: usize,
    ) -> Result<Vec<JsVal>, String> {
        if let Some(m) = &self.fail_msg {
            return Err(m.clone());
        }
        Ok(self.ticks.clone())
    }
}

#[derive(Default)]
struct TinyRepo {
    rows: Vec<JsVal>,
}
impl TokenProfileRepo for TinyRepo {
    fn query_token_profile_chunk(&self, _b: &[String]) -> Result<Vec<JsVal>, String> {
        Ok(self.rows.clone())
    }
}

fn deps_with_client(client: Option<Box<dyn ClientProvider>>, align: bool) -> TpaDeps {
    TpaDeps {
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(richer_analysis::tpa_io::NoopLogger),
        profile_builder: Box::new(RealWalletProfileBuilder),
        scorer: Box::new(RealWalletScorer::default()),
        align_classified_as_of: align,
        client_provider: client,
    }
}

#[test]
fn wallet_tpa_batch_cache_and_unconditional_client() {
    let cfg = obj(vec![]);
    let mut svc = TpaGateService::new(&cfg, deps_with_client(Some(Box::new(FailClient)), false))
        .expect("svc");
    // Fresh cache entry for holder: batch must still invoke _getClient() (getter throws).
    svc.wallet_profile_cache.insert(
        "0xA".to_string(),
        (
            T0,
            obj(vec![("rawTotal", num(1.0)), ("tokenCount", num(1.0))]),
        ),
    );
    let err = svc
        .compute_wallet_profiles_batch_with_sources(
            &[("0xA".to_string(), num(10.0))],
            T0 + 100.0,
            None,
            None,
        )
        .unwrap_err();
    assert_eq!(err, "client getter boom");
    // Missing provider (None) is a wiring error → loud failure (QA N6).
    let mut svc_none = TpaGateService::new(&cfg, deps_with_client(None, false)).expect("svc");
    let err = svc_none
        .compute_wallet_profiles_batch_with_sources(
            &[("0xA".to_string(), num(10.0))],
            T0 + 100.0,
            None,
            None,
        )
        .unwrap_err();
    assert!(err.contains("client_provider is not configured"), "{}", err);
    // Explicit zero-DB provider + memory index + prefilled token cache: cache hit path zero DB.
    let mut svc2 = TpaGateService::new(
        &cfg,
        deps_with_client(
            Some(Box::new(richer_analysis::tpa_io::ZeroDbClientProvider)),
            false,
        ),
    )
    .expect("svc");
    svc2.wallet_ticks_preloaded = Some(Default::default());
    svc2.token_profile_cache = Default::default();
    svc2.wallet_profile_cache.insert(
        "0xA".to_string(),
        (
            T0,
            obj(vec![("rawTotal", num(1.0)), ("tokenCount", num(1.0))]),
        ),
    );
    let out = svc2
        .compute_wallet_profiles_batch_with_sources(
            &[("0xA".to_string(), num(10.0))],
            T0 + 100.0,
            None,
            None,
        )
        .expect("batch");
    assert_eq!(out.len(), 1);
    assert_eq!(str_of(&prop(&out[0], "address")), "0xA");
    assert_eq!(to_num(&prop(&out[0], "netTokens")), 10.0);
}

#[test]
fn wallet_tpa_collect_breakdown_cache_quirk() {
    let cfg = obj(vec![]);
    let mut svc = TpaGateService::new(&cfg, deps_with_client(Some(Box::new(richer_analysis::tpa_io::ZeroDbClientProvider)), false)).expect("svc");
    let tok = "0xT";
    let ticks = vec![obj(vec![
        ("id", num(1.0)),
        ("token_address", s(tok)),
        ("trade_type", s("buy")),
        ("bnb_amount", num(0.5)),
        ("price_usd", num(1.0)),
        ("block_number", num(1.0)),
        ("block_time", num(T0)),
    ])];
    let mut store = TinyStore {
        fail_msg: None,
        ticks,
    };
    let mut repo = TinyRepo {
        rows: vec![obj(vec![
            ("token_address", s(tok)),
            ("category", s("quality")),
            (
                "profile",
                obj(vec![("first_tick_time", num(T0 - 1000.0))]),
            ),
        ])],
    };
    // First call: collectBreakdown=true -> wrapper returned AND cached verbatim (quirk).
    let first = svc
        .compute_wallet_profile(&mut store, &mut repo, "0xA", T0 + 1000.0, true)
        .expect("first");
    assert!(has_prop(&first, "profile"));
    assert!(has_prop(&first, "breakdown"));
    assert!(has_prop(&first, "address"));
    let cached = svc.wallet_profile_cache.get("0xA").expect("cached");
    assert!(has_prop(&cached.1, "profile"), "cache stores wrapper");
    assert!(has_prop(&cached.1, "breakdown"));
    // Second call hits cache (store fails if touched) and returns wrapper + address.
    store.fail_msg = Some("DB_ACCESS: store touched".to_string());
    let second = svc
        .compute_wallet_profile(&mut store, &mut repo, "0xA", T0 + 1100.0, true)
        .expect("cached");
    assert!(has_prop(&second, "profile"));
    assert!(has_prop(&second, "breakdown"));
    assert_eq!(str_of(&prop(&second, "address")), "0xA");
    // fetchAndBuildProfile(false) returns packed 30-key profile (no wrapper)
    store.fail_msg = None;
    let packed = svc
        .fetch_and_build_profile(&mut store, &mut repo, "0xB", T0 + 2000.0, false)
        .expect("packed");
    assert!(!has_prop(&packed, "profile"));
    assert_eq!(object_key_count(&packed), 30);
    assert!(!has_prop(&packed, "lowLevelBadAction"));
}

#[test]
fn wallet_tpa_real_builder_align_and_bad_human_service() {
    let cfg = obj(vec![
        ("walletScore", obj(vec![("enabled", JsVal::Bool(true))])),
    ]);
    let mut svc = TpaGateService::new(&cfg, deps_with_client(Some(Box::new(richer_analysis::tpa_io::ZeroDbClientProvider)), true)).expect("svc");
    let tok = "0xT";
    svc.token_profile_cache.insert(
        tok.to_string(),
        obj(vec![
            ("category", s("wash")),
            ("flashCrashPeriod", JsVal::Null),
            ("violentCrashBlocks", JsVal::array(vec![])),
            ("firstTickTime", num(T0)),
            ("classifiedAtMs", num(T0 + 5000.0)),
            ("categoryVisibleAtMs", num(T0 + 5000.0)),
        ]),
    );
    let ticks = vec![obj(vec![
        ("token_address", s(tok)),
        ("trade_type", s("buy")),
        ("bnb_amount", num(0.5)),
        ("price_usd", num(1.0)),
        ("block_time", num(T0 + 1000.0)),
        ("block_number", num(1.0)),
    ])];
    let before = svc
        .build_profile_from_ticks(&ticks, T0 + 4000.0, true, None)
        .expect("before");
    let after = svc
        .build_profile_from_ticks(&ticks, T0 + 5000.0, true, None)
        .expect("after");
    assert_eq!(to_num(&prop(&before, "badBuyCount")), 0.0);
    assert_eq!(to_num(&prop(&after, "badBuyCount")), 1.0);
    // bad_human snapshot injection reaches RealWalletScorer (human cap 0.5)
    let mut profiles = vec![obj(vec![
        ("address", s("0xAA")),
        ("totalBnb", num(80.0)),
        ("avgBnb", num(4.0)),
        ("floatPct", num(100.0)),
    ])];
    let hf = obj(vec![("TPAPre_walletHoldingPct", num(50.0))]);
    let r0 = svc.compute_wallet_scores(&mut profiles, &hf).expect("scores");
    assert_eq!(to_num(&prop(&r0, "totalScore")), 4.25);
    let mut set = HashSet::new();
    set.insert("0xAA".to_string());
    svc.set_bad_human_snapshot(Some(set));
    let mut profiles2 = vec![obj(vec![
        ("address", s("0xAA")),
        ("totalBnb", num(80.0)),
        ("avgBnb", num(4.0)),
        ("floatPct", num(100.0)),
    ])];
    let r1 = svc.compute_wallet_scores(&mut profiles2, &hf).expect("scores");
    assert_eq!(to_num(&prop(&r1, "totalScore")), 0.5);
    // TPA deps trait snapshot setter works directly too
    let mut scorer = RealWalletScorer::default();
    let mut empty = HashSet::new();
    let mut wp = vec![obj(vec![("address", s("0xAA"))])];
    let _ = scorer.set_bad_human_snapshot(Some(empty.drain().collect()));
    let _ = scorer.compute_zhuang_retail(&wp).expect("zr");
    let _ = wp.pop();
}

#[test]
fn wallet_profile_builder_value_coercions_div002() {
    // totalBnb string -> exact `.toFixed is not a function` TypeError
    let p = base_profile(vec![("totalBnb", s("80")), ("avgBnb", num(4.0))]);
    let err = score_profile(&p, &obj(vec![]), None).unwrap_err();
    assert_eq!(err, "totalBnb.toFixed is not a function");
    let fb = obj(vec![("scoreFallback", JsVal::Bool(true))]);
    let err = score_profile(
        &fb,
        &obj(vec![("params", obj(vec![("fallbackScore", s("3"))]))]),
        None,
    )
    .unwrap_err();
    assert_eq!(err, "p.fallbackScore.toFixed is not a function");
    // partial tier2 shallow merge -> reading anchors[0]
    let tp = base_profile(vec![
        ("tier2Ratio", num(0.05)),
        ("tier2CrashBlockSellCount", num(0.0)),
    ]);
    let err = score_profile(
        &tp,
        &obj(vec![(
            "params",
            obj(vec![("tier2", obj(vec![("ratioThreshold", num(0.01))]))]),
        )]),
        None,
    )
    .unwrap_err();
    assert_eq!(err, "Cannot read properties of undefined (reading '0')");
    // fallbackScore numeric works, 5-key breakdown, approx hard true
    let r = score_profile(&fb, &JsVal::Undefined, None).expect("fallback");
    assert_eq!(to_num(&prop(&r, "score")), 3.2);
    assert_eq!(prop(&r, "approx").js_truthy(), true);
    assert_eq!(prop(&r, "fallback").js_truthy(), true);
    let bd = prop(&r, "breakdown");
    assert_eq!(object_key_count(&bd), 5);
    // holdFlatScore string: JS computes concat and throws on total.toFixed (DIV-002 Value)
    let hf_str = base_profile(vec![("medianHoldSeconds", num(10.0))]);
    let err = score_profile(
        &hf_str,
        &obj(vec![("params", obj(vec![("holdFlatScore", s("1"))]))]),
        None,
    )
    .unwrap_err();
    assert_eq!(err, "total.toFixed is not a function");
}

#[test]
fn wallet_bad_action_human_loader_and_ttl_adapter() {
    use richer_analysis::wallet::bad_action_human::{BadActionHumanCache, WalletTagsSource};

    struct FakeTags {
        pages: Vec<Vec<JsVal>>,
        fail_times: usize,
        calls: usize,
        fail_msg: String,
    }
    impl WalletTagsSource for FakeTags {
        fn query_bad_action_by_human_page(
            &mut self,
            after_id: f64,
            limit: usize,
        ) -> Result<Vec<JsVal>, String> {
            self.calls += 1;
            if self.fail_times > 0 {
                self.fail_times -= 1;
                return Err(self.fail_msg.clone());
            }
            let mut out: Vec<JsVal> = Vec::new();
            for page in self.pages.iter() {
                for row in page.iter() {
                    if to_num(&prop(row, "id")) > after_id {
                        out.push(row.clone());
                    }
                }
            }
            out.truncate(limit);
            Ok(out)
        }
    }
    let mut state = BadActionHumanCache::new();
    // None source clears snapshot and returns Ok(None)
    state.set_bad_action_by_human_set(Some(HashSet::from(["0xA".to_string()])), 1000.0);
    let mut slept = Vec::new();
    let r = state
        .load_bad_action_by_human_set(None, 2000.0, &mut |ms| slept.push(ms))
        .expect("none");
    assert!(r.is_none());
    assert!(state.snapshot.is_none());

    // Retry 4 attempts (sleep 2000/4000/6000), then success over 2 pages (>=1000 row page)
    let mut page1: Vec<JsVal> = (0..1000)
        .map(|i| obj(vec![("id", num(i as f64 + 1.0)), ("address", s(&format!("0xA{}", i)))]))
        .collect();
    let page2 = vec![obj(vec![("id", num(1001.0)), ("address", s("0xB"))])];
    let mut src = FakeTags {
        pages: vec![page1.clone(), page2],
        fail_times: 3,
        calls: 0,
        fail_msg: "tags boom".to_string(),
    };
    let mut slept2 = Vec::new();
    let set = state
        .load_bad_action_by_human_set(Some(&mut src), 5000.0, &mut |ms| slept2.push(ms))
        .expect("load");
    assert_eq!(slept2, vec![2000.0, 4000.0, 6000.0]);
    assert_eq!(src.calls, 5); // 3 fails + page1 + page2
    let set = set.expect("set");
    assert_eq!(set.len(), 1001);
    assert!(set.contains("0xB"));
    assert_eq!(state.loaded_at_ms, 5000.0);
    // `maybeRefresh`: within TTL -> false, no call
    let mut src2 = FakeTags {
        pages: vec![vec![obj(vec![("id", num(2.0)), ("address", s("0xC"))])]],
        fail_times: 0,
        calls: 0,
        fail_msg: "x".to_string(),
    };
    assert!(!state.maybe_refresh_bad_action_by_human_set(Some(&mut src2), 50_000.0, 60_000.0, &mut |_| {}));
    assert_eq!(src2.calls, 0);
    // past TTL -> refresh true
    assert!(state.maybe_refresh_bad_action_by_human_set(Some(&mut src2), 65_000.0, 60_000.0, &mut |_| {}));
    assert_eq!(src2.calls, 1);
    assert_eq!(state.loaded_at_ms, 65_000.0);
    assert!(state.snapshot.as_ref().unwrap().contains("0xC"));
    // failure preserves old snapshot and advances loaded_at to now (backoff)
    let mut src_fail = FakeTags {
        pages: vec![],
        fail_times: 4,
        calls: 0,
        fail_msg: "fetch down".to_string(),
    };
    let mut sleeps = Vec::new();
    let ok = state.maybe_refresh_bad_action_by_human_set(
        Some(&mut src_fail),
        200_000.0,
        60_000.0,
        &mut |ms| sleeps.push(ms),
    );
    assert!(!ok);
    assert_eq!(sleeps, vec![2000.0, 4000.0, 6000.0]);
    assert!(state.snapshot.as_ref().unwrap().contains("0xC"));
    assert_eq!(state.loaded_at_ms, 200_000.0);
    assert!(!state.refresh_in_flight);
    page1.clear();
}


#[test]
fn wallet_qa_b1_zhuang_iterable_and_throws() {
    use richer_analysis::wallet::classifier::compute_zhuang_retail;
    // Falsy -> empty result (JS `(scoredHolders || [])`).
    for v in [
        JsVal::Null,
        JsVal::Undefined,
        num(0.0),
        JsVal::Bool(false),
        s(""),
        num(f64::NAN),
    ] {
        let zr = compute_zhuang_retail(&v, None).expect("falsy");
        assert_eq!(to_num(&prop(&zr, "holderCount")), 0.0);
        assert_eq!(to_num(&prop(&zr, "neutralPct")), 0.0);
    }
    // Truthy non-iterable -> exact TypeError (B1).
    for v in [
        JsVal::object(),
        num(42.0),
        JsVal::Bool(true),
    ] {
        let err = compute_zhuang_retail(&v, None).unwrap_err();
        assert_eq!(err, "(scoredHolders || []) is not iterable");
    }
    // Array / Set iterate; nullish entries skipped.
    let holder = obj(vec![
        ("floatPct", num(50.0)),
        ("score", num(4.0)),
        ("tokenCount", num(50.0)),
    ]);
    let arr = JsVal::array(vec![JsVal::Null, holder.clone()]);
    let zr_arr = compute_zhuang_retail(&arr, None).expect("array");
    assert_eq!(to_num(&prop(&zr_arr, "holderCount")), 1.0);
    assert_eq!(to_num(&prop(&zr_arr, "neutralPct")), 100.0);
    let set = JsVal::object_pairs([("$jsSet", JsVal::array(vec![holder.clone()]))]);
    let zr_set = compute_zhuang_retail(&set, None).expect("set");
    assert_eq!(to_num(&prop(&zr_set, "holderCount")), 1.0);
    assert_eq!(to_num(&prop(&zr_set, "neutralPct")), 100.0);
    assert_eq!(to_num(&prop(&zr_set, "neutralScore")), 4.0);
    let set_null = JsVal::object_pairs([(
        "$jsSet",
        JsVal::array(vec![JsVal::Null, holder]),
    )]);
    let zr_set_null = compute_zhuang_retail(&set_null, None).expect("set null");
    assert_eq!(to_num(&prop(&zr_set_null, "holderCount")), 1.0);
    // Map iterates entries -> arrays have no floatPct -> skipped (all-zero).
    let map = JsVal::object_pairs([(
        "$jsMap",
        JsVal::array(vec![JsVal::array(vec![s("k"), JsVal::object()])]),
    )]);
    let zr_map = compute_zhuang_retail(&map, None).expect("map");
    assert_eq!(to_num(&prop(&zr_map, "holderCount")), 0.0);
    // String iterates chars -> no floatPct -> skipped.
    let zr_str = compute_zhuang_retail(&s("ab"), None).expect("string");
    assert_eq!(to_num(&prop(&zr_str, "holderCount")), 0.0);
}

#[test]
fn wallet_qa_b2_tier2_same_value_zero() {
    let peak = T0;
    let floor = T0 + 2000.0;
    let mk_tp = |blocks: Vec<JsVal>| {
        tp_map(vec![(
            "A",
            prof(
                "wash",
                vec![
                    ("firstTickTime", num(T0)),
                    (
                        "flashCrashPeriod",
                        obj(vec![("peakTime", num(peak)), ("floorTime", num(floor))]),
                    ),
                    ("violentCrashBlocks", JsVal::array(blocks)),
                ],
            ),
        )])
    };
    let opts = obj(vec![("asOfMs", JsVal::Null)]);
    let sell = |block: JsVal| {
        JsVal::array(vec![tick("A", num(T0 + 1000.0), "sell", num(0.7), block)])
    };
    // NaN block matches NaN in Set (SameValueZero).
    let p = build_profile_from_ticks(&sell(num(f64::NAN)), &mk_tp(vec![num(f64::NAN)]), &opts)
        .expect("nan");
    assert_eq!(to_num(&prop(&p, "tier2CrashBlockSellCount")), 1.0);
    assert_eq!(to_num(&prop(&p, "tier2Ratio")), 1.0);
    // String block does NOT match NaN.
    let p = build_profile_from_ticks(&sell(s("NaN")), &mk_tp(vec![num(f64::NAN)]), &opts)
        .expect("str nan");
    assert_eq!(to_num(&prop(&p, "tier2CrashBlockSellCount")), 0.0);
    // -0 block matches +0 in Set; +0 matches 0 too.
    let p = build_profile_from_ticks(&sell(num(-0.0)), &mk_tp(vec![num(0.0)]), &opts)
        .expect("neg0");
    assert_eq!(to_num(&prop(&p, "tier2CrashBlockSellCount")), 1.0);
    // String '555' does NOT match number 555.
    let p = build_profile_from_ticks(&sell(num(555.0)), &mk_tp(vec![s("555")]), &opts)
        .expect("str555");
    assert_eq!(to_num(&prop(&p, "tier2CrashBlockSellCount")), 0.0);
}

#[test]
fn wallet_qa_b3_value_layer_string_concat() {
    // Low-level cap: JS `+` concatenates "5"+1="51", "5"+"0"="50" → 50/51 hits severe cap.
    let ll_p = base_profile(vec![(
        "lowLevelBadAction",
        obj(vec![
            (
                "buy",
                obj(vec![(
                    "0.6",
                    obj(vec![("early", s("5")), ("bad", s("5"))]),
                )]),
            ),
            (
                "sell",
                obj(vec![(
                    "1",
                    obj(vec![("crash", num(1.0)), ("bad", s("0"))]),
                )]),
            ),
        ]),
    )]);
    let r = score_of(ll_p.clone(), obj(vec![]), None);
    assert_eq!(to_num(&prop(&r, "score")), 0.4);
    let ll_cap = prop(&prop(&r, "breakdown"), "lowLevelCap");
    assert_eq!(prop(&ll_cap, "applied").js_truthy(), true);
    assert_eq!(to_num(&prop(&ll_cap, "llEff")), 0.9804);
    assert_eq!(str_of(&prop(&ll_cap, "llCand")), "51");
    assert_eq!(str_of(&prop(&ll_cap, "llBad")), "50");
    assert_eq!(str_of(&prop(&ll_cap, "llEarly")), "5");
    assert_eq!(to_num(&prop(&ll_cap, "llCrash")), 1.0);
    // Tiny-level cap: "15"+1="151", "15"+"0"="150" → interp ceiling 0.433.
    let tl_p = base_profile(vec![(
        "tinyLevelBadAction",
        obj(vec![
            (
                "buy",
                obj(vec![(
                    "0.2",
                    obj(vec![("early", s("15")), ("bad", s("15"))]),
                )]),
            ),
            (
                "sell",
                obj(vec![(
                    "0.2",
                    obj(vec![("crash", num(1.0)), ("bad", s("0"))]),
                )]),
            ),
        ]),
    )]);
    let r = score_of(tl_p, obj(vec![]), None);
    assert_eq!(to_num(&prop(&r, "score")), 0.433);
    let tl_cap = prop(&prop(&r, "breakdown"), "tinyLevelCap");
    assert_eq!(prop(&tl_cap, "applied").js_truthy(), true);
    assert_eq!(str_of(&prop(&tl_cap, "tlCand")), "151");
    assert_eq!(str_of(&prop(&tl_cap, "tlBad")), "150");
    // `_bucketTotal` concatenation: "2"+0+0+0+3="20003" → bigDom false → neutral.
    let d = classify_holder_detail(
        &obj(vec![
            ("tokenCount", num(50.0)),
            ("rawTotal", num(10.0)),
            (
                "buckets",
                obj(vec![
                    ("total", JsVal::Null),
                    ("big", num(3.0)),
                    ("dust", s("2")),
                ]),
            ),
        ]),
        None,
    )
    .expect("classify");
    assert_eq!(d.bucket, "neutral");
    assert!(!d.big_dom);
    // total "0" truthy → bucket_total returns "0" → big/0 = Infinity → zhuang.
    let d0 = classify_holder_detail(
        &obj(vec![
            ("tokenCount", num(50.0)),
            ("rawTotal", num(10.0)),
            (
                "buckets",
                obj(vec![("total", s("0")), ("big", num(3.0))]),
            ),
        ]),
        None,
    )
    .expect("classify0");
    assert_eq!(d0.bucket, "zhuang");
    assert!(d0.big_dom);
}

#[test]
fn wallet_qa_n1_n2_null_and_iterable_boundaries() {
    use richer_analysis::wallet::classifier::is_sniper_like;
    // pack_profile(null/undefined) -> exact TypeError (built read before runtime).
    let err = TpaGateService::pack_profile_with_runtime(&JsVal::Null, &JsVal::Null).unwrap_err();
    assert_eq!(err, "Cannot read properties of null (reading 'tokenCount')");
    let err =
        TpaGateService::pack_profile_with_runtime(&JsVal::Undefined, &obj(vec![])).unwrap_err();
    assert_eq!(
        err,
        "Cannot read properties of undefined (reading 'tokenCount')"
    );
    let err = TpaGateService::pack_profile_with_runtime(&obj(vec![]), &JsVal::Null).unwrap_err();
    assert_eq!(err, "Cannot read properties of null (reading 'source')");
    assert!(TpaGateService::pack_profile_with_runtime(&JsVal::Null, &JsVal::Undefined).is_err());
    // is_sniper_like(null/undefined) throws; primitives do not.
    assert_eq!(
        is_sniper_like(&JsVal::Null).unwrap_err(),
        "Cannot read properties of null (reading 'tokenCount')"
    );
    assert_eq!(
        is_sniper_like(&JsVal::Undefined).unwrap_err(),
        "Cannot read properties of undefined (reading 'tokenCount')"
    );
    assert_eq!(is_sniper_like(&num(42.0)).unwrap(), false);
    // buildProfileFromTicks ticks: Set/Map/string iterate; null/true/number throw.
    let one = tick("A", num(T0), "buy", num(0.5), num(1.0));
    let opts = obj(vec![("asOfMs", JsVal::Null)]);
    let empty_map = tp_map(vec![]);
    let set = JsVal::object_pairs([("$jsSet", JsVal::array(vec![one.clone()]))]);
    let p = build_profile_from_ticks(&set, &empty_map, &opts).expect("set ticks");
    assert_eq!(to_num(&prop(&p, "tickCount")), 1.0);
    let map = JsVal::object_pairs([(
        "$jsMap",
        JsVal::array(vec![JsVal::array(vec![s("A"), one])]),
    )]);
    let p = build_profile_from_ticks(&map, &empty_map, &opts).expect("map ticks");
    assert_eq!(to_num(&prop(&p, "tickCount")), 0.0);
    let p = build_profile_from_ticks(&s("ab"), &empty_map, &opts).expect("string ticks");
    assert_eq!(to_num(&prop(&p, "tickCount")), 0.0);
    for v in [JsVal::Null, JsVal::Bool(true), num(42.0)] {
        assert_eq!(
            build_profile_from_ticks(&v, &empty_map, &opts).unwrap_err(),
            "ticks is not iterable"
        );
    }
    // observable ticks: falsy -> empty; Set iterates; truthy non-iterable throws.
    let mut hf = HashSet::new();
    hf.insert("W".to_string());
    let tps = tp_map(vec![(
        "W",
        prof(
            "wash",
            vec![
                ("firstTickTime", num(T0)),
                (
                    "flashCrashPeriod",
                    obj(vec![
                        ("peakTime", num(T0 + 100000.0)),
                        ("floorTime", num(T0 + 200000.0)),
                    ]),
                ),
            ],
        ),
    )]);
    let ll_ticks = JsVal::object_pairs([(
        "$jsSet",
        JsVal::array(vec![
            tick("W", num(T0), "buy", num(0.6), num(1.0)),
            tick("W", num(T0 + 1.0), "buy", num(1.0), num(1.0)),
        ]),
    )]);
    let ll = compute_low_level_bad_action(&ll_ticks, &tps, &JsVal::Undefined).expect("ll set");
    let buy06 = prop(&prop(&ll, "buy"), "0.6");
    assert_eq!(to_num(&prop(&buy06, "early")), 2.0);
    assert_eq!(to_num(&prop(&buy06, "bad")), 2.0);
    assert_eq!(
        compute_low_level_bad_action(&num(42.0), &tps, &JsVal::Undefined).unwrap_err(),
        "(ticks || []) is not iterable"
    );
    let good = compute_good_action(&num(42.0), &tps, &JsVal::Undefined).unwrap_err();
    assert_eq!(good, "(ticks || []) is not iterable");
    let _ = hf;
}


#[test]
fn wallet_qa_n6_missing_repo_fails_loud_on_cache_miss() {
    use richer_analysis::tpa_io::ZeroDbClientProvider;
    let cfg = obj(vec![]);
    let mut svc = TpaGateService::new(
        &cfg,
        deps_with_client(Some(Box::new(ZeroDbClientProvider)), false),
    )
    .expect("svc");
    let ticks = vec![obj(vec![
        ("token_address", s("0xT")),
        ("trade_type", s("buy")),
        ("bnb_amount", num(0.5)),
        ("price_usd", num(1.0)),
        ("block_number", num(1.0)),
        ("block_time", num(T0)),
    ])];
    // Cache miss + repo=None → loud error (no silent null token_profiles).
    let err = svc
        .build_profile_from_ticks(&ticks, T0 + 1000.0, false, None)
        .unwrap_err();
    assert_eq!(err, "DB token_profiles repo unavailable (memory path)");
    // Cache hit + repo=None → memory path OK.
    svc.token_profile_cache.insert(
        "0xT".to_string(),
        obj(vec![
            ("category", s("quality")),
            ("firstTickTime", num(T0 - 1000.0)),
            ("flashCrashPeriod", JsVal::Null),
            ("violentCrashBlocks", JsVal::array(vec![])),
        ]),
    );
    let p = svc
        .build_profile_from_ticks(&ticks, T0 + 1000.0, false, None)
        .expect("cached");
    assert_eq!(prop(&p, "tokenCount").js_truthy(), true);
}
