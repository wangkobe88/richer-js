#![allow(dead_code)]
//! M3 buy-point-analysis unit tests (Node-measured examples / boundaries / quirks / errors).
//! Zero DB zero network: fake DB/pull/logger/clock stubs only.

use std::fs;
use std::path::PathBuf;

use richer_analysis::buy_point::gate_layer::*;
use richer_analysis::buy_point::mapper::{
    build_buy_point_observation, ACTIVITY_LEVELS, ASSESSMENT_LEVELS, CHIP_GATE_ENABLED,
    DIMENSION_IDS, DUMP_EXEMPT_TOTAL_VOLUME_BNB, ENTRY_GATE_POOR_BUCKETS, ENTRY_SHAPE_LEVELS,
    HOLDER_CONCENTRATION_LEVELS, MARKET_PATTERN_LEVELS, NORMAL_ENTRY_LAUNCH_PCT,
    PATTERN_GATE_POOR_BUCKETS, PRICE_LEVEL_LEVELS, PRICE_TREND_LEVELS, STUFFING_MAX_EQ_WALLETS,
};
use richer_analysis::buy_point::participant_profile::{
    aggregate_participant_profile, select_top_buyers, BOT_TAGS, PARTICIPANT_PROFILE_VERSION,
};
use richer_analysis::buy_point::primitives::*;
use richer_analysis::buy_point::responder::{
    answer_buy_point_questions, BUY_POINT_FACTOR_VERSION, BUY_POINT_QUESTIONS_VERSION,
};
use richer_analysis::buy_point::service::{
    defaults_jsval, BuyPointCheckService, DbClient, DeferredWriteJob, DeferredWriteOutcome,
    DeferredWriter, EvalBpHooks, FactorPreBuyJudge, LatencyTracer, PrepareOpts, PullTicks,
    QueuedDeferredWriter, ServiceDeps, WaitIdle,
};
use richer_analysis::buy_point::snapshot::build_buy_point_snapshot;
use richer_analysis::buy_point::BpError;
use richer_analysis::jsutil::*;
use richer_analysis::v8_sort::v8_sort_by;
use richer_analysis::tpa_io::Logger;
use richer_core::FixedClock;
use richer_strategy::strategy::point_types;
use richer_strategy::{resolve_gate_activation, JsVal};
use serde_json::json;

fn num(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(n) => Some(*n),
        _ => None,
    }
}

fn field(v: &JsVal, k: &str) -> JsVal {
    prop(v, k)
}

fn field_num(v: &JsVal, k: &str) -> Option<f64> {
    num(&prop(v, k))
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-9 || (a - b).abs() <= 1e-9 * a.abs().max(b.abs())
}

fn obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(entries)
}

fn row(
    bt: &str,
    bn: f64,
    li: f64,
    ty: &str,
    bnb: f64,
    tok: f64,
    px: f64,
    wallet: &str,
) -> JsVal {
    obj(vec![
        ("block_time", JsVal::str(bt)),
        ("block_number", JsVal::Number(bn)),
        ("log_index", JsVal::Number(li)),
        ("tx_hash", JsVal::str(format!("0x{:x}", bn as i64))),
        ("trade_type", JsVal::str(ty)),
        ("trader_address", JsVal::str(wallet)),
        ("sender_address", JsVal::str(wallet)),
        ("bnb_amount", JsVal::Number(bnb)),
        ("token_amount", JsVal::Number(tok)),
        ("price_bnb", JsVal::Number(px)),
        ("price_outlier", JsVal::Bool(false)),
        ("quote_token", JsVal::Null),
    ])
}

fn options_null_roster() -> JsVal {
    obj(vec![("famousRoster", JsVal::Null)])
}

fn rows_a_input() -> (JsVal, JsVal) {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/analysis/buy-point/snapshot_rows_a.json");
    let root: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
    let op = &root["fixtures"][0]["ops"][0];
    let input = decode_fixture(&op["input"]).unwrap();
    (prop(&input, "rows"), prop(&input, "tokenMeta"))
}

#[test]
fn primitives_node_examples_and_quirks() {
    assert_eq!(BP_WINDOWS, [30.0, 60.0, 120.0]);
    assert_eq!(BP_TOP_HOLDER_N, 5.0);
    assert_eq!(BP_BURST_SEC, 5.0);
    assert_eq!(BP_PRICE_BUCKETS, 20.0);
    assert_eq!(BP_SWING_THRESHOLD_PCT, 20.0);
    assert_eq!(BP_OPEN_SEG_SEC, 30.0);
    assert_eq!(BP_OPEN_BIG_BUY_BNB, 0.3);
    assert_eq!(BP_TAIL_SEC, 5.0);
    assert_eq!(BP_PHASE_BUY_DUST_BNB, 0.05);
    assert_eq!(BP_PHASE_SELL_DUST_BNB, 0.01);
    assert_eq!(BP_BURST_WAVE_WIN_SEC, 60.0);
    assert_eq!(BP_BURST_WHALE_BNB, 0.15);

    // bpTEndOf: NaN first non-null is sticky; finite first keeps finite.
    let nan = JsVal::Number(f64::NAN);
    let ticks_sticky = JsVal::array(vec![
        obj(vec![("dt", JsVal::Null)]),
        obj(vec![("dt", nan.clone())]),
        obj(vec![("dt", JsVal::Number(10.0))]),
        obj(vec![("dt", JsVal::Number(20.0))]),
    ]);
    let te = bp_t_end_of(&ticks_sticky);
    assert!(matches!(te, JsVal::Number(n) if n.is_nan()));
    let ticks_finite = JsVal::array(vec![
        obj(vec![("dt", JsVal::Number(5.0))]),
        obj(vec![("dt", nan.clone())]),
        obj(vec![("dt", JsVal::Number(20.0))]),
    ]);
    assert_eq!(bp_t_end_of(&ticks_finite), JsVal::Number(20.0));
    assert_eq!(
        bp_t_end_of(&JsVal::array(vec![obj(vec![("dt", JsVal::Null)]), obj(vec![])])),
        JsVal::Null
    );

    // bpInWin half-open (tEnd-W, tEnd]
    let t = |dt: JsVal| obj(vec![("dt", dt)]);
    assert!(!bp_in_win(&t(JsVal::Number(25.0)), &JsVal::Number(55.0), 30.0));
    assert!(bp_in_win(&t(JsVal::Number(26.0)), &JsVal::Number(55.0), 30.0));
    assert!(bp_in_win(&t(JsVal::Number(55.0)), &JsVal::Number(55.0), 30.0));
    assert!(!bp_in_win(&t(JsVal::Number(56.0)), &JsVal::Number(55.0), 30.0));
    assert!(!bp_in_win(&t(JsVal::Null), &JsVal::Number(55.0), 30.0));
    assert!(!bp_in_win(&t(nan.clone()), &JsVal::Number(55.0), 30.0));
    assert!(!bp_in_win(&t(JsVal::Number(10.0)), &nan, 30.0));
    assert!(!bp_in_win(&t(JsVal::Number(10.0)), &JsVal::Null, 30.0));

    // detectSwings spec probes (thr20 float -19.999... no confirm; thr15 peak priority)
    let mk = |dt: f64, px: f64| {
        obj(vec![
            ("dt", JsVal::Number(dt)),
            ("priceBnb", JsVal::Number(px)),
            ("price", JsVal::Number(px)),
        ])
    };
    let rel = JsVal::array(vec![mk(0.0, 1.0), mk(1.0, 1.25), mk(2.0, 0.75), mk(3.0, 1.0)]);
    let s20 = detect_swings(&rel, Some(20.0));
    let pts20 = prop(&s20, "points");
    assert_eq!(match &pts20 { JsVal::Array(a) => a.len(), _ => 0 }, 1);
    let p0 = match &pts20 { JsVal::Array(a) => a[0].clone(), _ => JsVal::Null };
    assert_eq!(field(&p0, "kind"), JsVal::str("low"));
    assert_eq!(field_num(&p0, "price"), Some(0.75));
    assert_eq!(field_num(&p0, "dt"), Some(2.0));
    let s15 = detect_swings(&rel, Some(15.0));
    let pts15 = prop(&s15, "points");
    let p15 = match &pts15 { JsVal::Array(a) => a[0].clone(), _ => JsVal::Null };
    assert_eq!(field(&p15, "kind"), JsVal::str("high"));
    assert_eq!(field_num(&p15, "price"), Some(1.25));
    let legs15 = prop(&s15, "legs");
    let l0 = match &legs15 { JsVal::Array(a) => a[0].clone(), _ => JsVal::Null };
    assert_eq!(field_num(&l0, "amplPct"), Some(-20.0));
    // omitted thrPct -> undefined comparisons all false (quirk)
    let s_none = detect_swings(&rel, None);
    assert_eq!(match prop(&s_none, "points") { JsVal::Array(a) => a.len(), _ => 0 }, 0);
    assert_eq!(field_num(&s_none, "lastDir"), Some(0.0));
    let ext = prop(&s_none, "ext");
    assert_eq!(field_num(&ext, "dt"), Some(2.0));
    // short input
    let short = detect_swings(&JsVal::array(vec![mk(0.0, 1.0)]), Some(20.0));
    assert_eq!(prop(&short, "ext"), JsVal::Null);
    assert_eq!(field_num(&short, "lastDir"), None); // null
    // exact IEEE operand order
    assert!((1.0_f64 / 1.25 - 1.0) * 100.0 > -20.0);
}

#[test]
fn snapshot_rows_a_and_dt_nan_quirks() {
    let (rows, meta) = rows_a_input();
    let opts = options_null_roster();
    let snap = build_buy_point_snapshot(&rows, &meta, &opts).unwrap();
    let bd = field(&snap, "buyDerived");
    assert_eq!(field_num(&bd, "tokenAgeSec"), Some(215.0));
    assert_eq!(field_num(&bd, "spanSec"), Some(210.0));
    assert_eq!(field_num(&bd, "currentVsAthPct"), Some(-20.0));
    assert_eq!(field_num(&bd, "chg5Pct"), Some(6.67));
    assert_eq!(field_num(&bd, "chg10Pct"), Some(6.67));
    assert_eq!(field_num(&bd, "chg30Pct"), Some(14.29));
    assert_eq!(field_num(&bd, "maxChg5Pct"), None);
    assert_eq!(field_num(&bd, "maxDn5Pct"), Some(-2.5));
    assert_eq!(field_num(&bd, "launchPriceBnb"), Some(1e-9));
    assert_eq!(field_num(&bd, "currentVsLaunchPct"), Some(60.0));
    assert_eq!(field_num(&bd, "athVsLaunchPct"), Some(100.0));
    assert_eq!(field_num(&bd, "minVsLaunchPct"), Some(20.0));
    assert_eq!(field_num(&bd, "curVsMinGapPct"), Some(40.0));
    assert_eq!(field_num(&bd, "mcapBnb"), Some(1.6));
    assert_eq!(field_num(&bd, "holdersNow"), Some(7.0));
    assert_eq!(field_num(&bd, "holdersDelta60"), Some(-1.0));
    assert_eq!(field_num(&bd, "totalVolumeBnb"), Some(5.17));
    assert_eq!(field_num(&bd, "swingRisePct"), Some(100.0));
    assert_eq!(field_num(&bd, "swingMaxAmplPct"), Some(100.0));
    let ls = field(&bd, "launchSquad");
    assert_eq!(field_num(&ls, "waveWallets"), Some(1.0));
    assert_eq!(field_num(&ls, "domPct"), Some(0.0));
    let ld = field(&bd, "launchDefer");
    assert_eq!(field_num(&ld, "bigBuyBnb"), Some(2.8));
    assert_eq!(field_num(&ld, "sinceFirstTradeSec"), Some(210.0));
    let w30 = prop(&prop(&bd, "win"), "30");
    assert_eq!(field_num(&w30, "buyN"), Some(2.0));
    assert_eq!(field_num(&w30, "buyBnb"), Some(0.15));
    let w60 = prop(&prop(&bd, "win"), "60");
    assert_eq!(field_num(&w60, "buyBnb"), Some(0.27));
    assert_eq!(field_num(&w60, "sellBnb"), Some(0.4));
    assert_eq!(field_num(&w60, "buySharePct"), Some(40.3));
    let open = field(&bd, "openSeg");
    assert_eq!(field_num(&open, "bigBuyN"), Some(2.0));
    assert_eq!(field_num(&open, "lateTicksPerMin"), Some(5.33));
    let chip = field(&bd, "chip");
    assert_eq!(field_num(&chip, "buyersTotal"), Some(8.0));
    assert_eq!(field_num(&chip, "posHolderCount"), Some(7.0));
    let burst = field(&bd, "burst5In120");
    assert_eq!(field_num(&burst, "n"), Some(2.0));
    assert_eq!(field_num(&burst, "buyBnb"), Some(0.7));
    assert_eq!(field_num(&burst, "wallets"), Some(2.0));
    assert_eq!(field_num(&bd, "firstBuySharePct"), Some(11.2));
    assert_eq!(field_num(&bd, "firstBuyDtSec"), Some(5.0));
    assert_eq!(field(&bd, "firstBuyWallet"), JsVal::str("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
    assert_eq!(field(&bd, "famousTraces"), JsVal::Null);
    assert_eq!(field_num(&bd, "exactEqualBlockMaxWallets"), Some(0.0));
    assert_eq!(field_num(&bd, "exitSellerCount60"), Some(1.0));

    // P-NaN-2 canonical: first row bad block_time + two valid rows, no createdAt
    let mk_empty_row = |i: usize, ty: &str, bnb: f64, bt: &str, wallet: &str, px: f64| {
        obj(vec![
            ("trade_type", JsVal::str(ty)),
            ("bnb_amount", JsVal::Number(bnb)),
            ("block_time", JsVal::str(bt)),
            ("tx_hash", JsVal::str(format!("0x{}", i))),
            ("log_index", JsVal::Number(i as f64)),
            ("block_number", JsVal::Number((i + 1) as f64)),
            ("sender_address", JsVal::str(wallet)),
            ("price_bnb", JsVal::Number(px)),
            ("token_amount", JsVal::Number(1.0)),
        ])
    };
    let t1 = "2026-11-05T00:00:10.000Z";
    let t2 = "2026-11-05T00:00:20.000Z";
    let rows_b = JsVal::array(vec![
        mk_empty_row(0, "buy", 0.1, "bad", "0xaa", 1e-9),
        mk_empty_row(1, "buy", 0.2, t1, "0xbb", 1.1e-9),
        mk_empty_row(2, "buy", 0.3, t2, "0xcc", 1.2e-9),
    ]);
    let snap_b = build_buy_point_snapshot(&rows_b, &JsVal::object(), &options_null_roster()).unwrap();
    assert_eq!(field(&snap_b, "dtBase"), JsVal::str("first_tick"));
    let ticks = field(&snap_b, "ticks");
    let dts: Vec<JsVal> = match &ticks {
        JsVal::Array(a) => a.iter().map(|t| prop(t, "dt")).collect(),
        _ => Vec::new(),
    };
    assert_eq!(dts.len(), 3);
    assert_eq!(dts[0], JsVal::Null);
    assert!(matches!(dts[1], JsVal::Number(n) if n.is_nan()));
    assert!(matches!(dts[2], JsVal::Number(n) if n.is_nan()));
    let bd_b = field(&snap_b, "buyDerived");
    assert!(matches!(field(&bd_b, "tokenAgeSec"), JsVal::Number(n) if n.is_nan()));
    assert!(matches!(field(&bd_b, "spanSec"), JsVal::Number(n) if n.is_nan()));
    assert!(matches!(field(&bd_b, "secSinceAth"), JsVal::Number(n) if n.is_nan()));
    assert_eq!(field(&bd_b, "madeHigh120"), JsVal::Bool(false));
    assert_eq!(field_num(&bd_b, "currentVsAthPct"), Some(0.0));
    let buckets = field(&bd_b, "priceBuckets");
    assert_eq!(match &buckets { JsVal::Array(a) => a.len(), _ => 0 }, 2);
    if let JsVal::Array(a) = &buckets {
        assert!(matches!(prop(&a[0], "dt"), JsVal::Number(n) if n.is_nan()));
        assert_eq!(prop(&a[0], "price"), JsVal::Number(1.1e-9));
    }
    assert_eq!(field_num(&bd_b, "totalVolumeBnb"), Some(0.6));
    assert_eq!(field_num(&bd_b, "holdersNow"), Some(3.0));
    assert_eq!(field_num(&bd_b, "holdersDelta60"), Some(1.0));
    let open_b = field(&bd_b, "openSeg");
    assert_eq!(field_num(&open_b, "buyBnb"), Some(0.0));
    assert_eq!(field_num(&open_b, "buyN"), Some(0.0));
    assert_eq!(field_num(&open_b, "buySharePct"), Some(0.0));
    assert_eq!(field(&open_b, "lateBuyBnb"), JsVal::Null);
    assert_eq!(field(&open_b, "lateTicksPerMin"), JsVal::Null);
    assert_eq!(field_num(&bd_b, "firstBuyBnb"), Some(0.1));
    assert_eq!(field_num(&bd_b, "firstBuySharePct"), Some(16.7));
    assert_eq!(field(&bd_b, "firstBuyDtSec"), JsVal::Null);
    assert_eq!(field(&bd_b, "firstBuyWallet"), JsVal::str("0xaa"));
    assert_eq!(field_num(&bd_b, "swingHighCount"), Some(0.0));
    assert_eq!(field_num(&bd_b, "swingLowCount"), Some(0.0));
    assert_eq!(field_num(&bd_b, "swingLastDir"), Some(0.0));
    assert_eq!(field_num(&bd_b, "chg5Pct"), Some(9.09));
    assert_eq!(field(&bd_b, "launchCovered"), JsVal::Bool(false));
    assert_eq!(field(&bd_b, "launchPriceBnb"), JsVal::Null);
    assert_eq!(field(&bd_b, "launchSquad"), JsVal::Null);
    assert_eq!(field(&bd_b, "launchDefer"), JsVal::Null);
    let w120 = prop(&prop(&bd_b, "win"), "120");
    assert_eq!(field_num(&w120, "buyN"), Some(0.0));
    assert_eq!(field(&w120, "buySharePct"), JsVal::Null);
    let act = field(&bd_b, "activity");
    assert_eq!(field_num(&act, "nearTail5BuySharePct"), Some(0.0));
    assert_eq!(field_num(&act, "nearTail5BuyN"), Some(0.0));

    // P-NaN-1 single bad row: all dt null (never NaN)
    let rows_a = JsVal::array(vec![mk_empty_row(0, "buy", 0.1, "bad", "0xaa", 1e-9)]);
    let snap_a = build_buy_point_snapshot(&rows_a, &JsVal::object(), &options_null_roster()).unwrap();
    let bd_a = field(&snap_a, "buyDerived");
    assert_eq!(field(&bd_a, "tokenAgeSec"), JsVal::Null);
    assert_eq!(field(&bd_a, "spanSec"), JsVal::Null);
    assert_eq!(field(&bd_a, "secSinceAth"), JsVal::Null);
    assert_eq!(field(&bd_a, "madeHigh120"), JsVal::Null);
    let open_a = field(&bd_a, "openSeg");
    for k in ["buyBnb", "buyN", "buySharePct", "bigBuyN", "bigBuyBnb", "lateBuyBnb", "lateTicksPerMin"] {
        assert_eq!(field(&open_a, k), JsVal::Null, "openSeg.{k}");
    }
    assert_eq!(field_num(&bd_a, "firstBuyBnb"), Some(0.1));
    assert_eq!(field_num(&bd_a, "firstBuySharePct"), Some(100.0));
    assert_eq!(field(&bd_a, "firstBuyDtSec"), JsVal::Null);
    assert_eq!(field(&bd_a, "launchCovered"), JsVal::Null);
}

#[test]
fn mapper_gates_nonfinite_and_errors() {
    let prob = |b: &str, p: JsVal| {
        obj(vec![(
            "probabilities",
            obj(vec![(b, p)]),
        )])
    };
    let ans = |entries: Vec<(&str, JsVal)>| obj(entries);
    let obs = |a: &JsVal, anchors: &JsVal| build_buy_point_observation(a, Some(anchors), false).unwrap();

    // full neutral + gate order
    let a_full = ans(vec![
        ("price_trend", prob("fast_up", JsVal::Number(0.8))),
        ("holder_concentration", prob("none", JsVal::Number(0.7))),
        ("price_level", prob("near_launch", JsVal::Number(0.7))),
        ("market_pattern", prob("none", JsVal::Number(0.8))),
        ("entry_shape", prob("normal_dip", JsVal::Number(0.9))),
    ]);
    let empty_anchors = obj(vec![]);
    let o = obs(&a_full, &empty_anchors);
    assert_eq!(field_num(&field(&o, "assessment"), "prob"), None);
    assert_eq!(field(&field(&o, "assessment"), "rule"), JsVal::str("gates_passed"));
    // stuffing 8/7
    let o8 = obs(&a_full, &obj(vec![("exactEqualBlockMaxWallets", JsVal::Number(8.0))]));
    assert_eq!(field(&field(&o8, "assessment"), "bucket"), JsVal::str("poor"));
    assert_eq!(field(&field(&o8, "assessment"), "rule"), JsVal::str("stuffing_gate"));
    let o7 = obs(&a_full, &obj(vec![("exactEqualBlockMaxWallets", JsVal::Number(7.0))]));
    assert_eq!(field(&field(&o7, "assessment"), "rule"), JsVal::str("gates_passed"));
    // stuffing inf/nan filtered by finite guard
    for v in [f64::INFINITY, f64::NEG_INFINITY, f64::NAN] {
        let ox = obs(&a_full, &obj(vec![("exactEqualBlockMaxWallets", JsVal::Number(v))]));
        assert_eq!(field(&field(&ox, "assessment"), "rule"), JsVal::str("gates_passed"));
    }
    // pattern gate
    let a_pat = ans(vec![("market_pattern", prob("famous_monopoly", JsVal::Number(0.91)))]);
    let op = obs(&a_pat, &empty_anchors);
    assert_eq!(field(&field(&op, "assessment"), "bucket"), JsVal::str("poor"));
    assert_eq!(field_num(&field(&op, "assessment"), "prob"), Some(0.91));
    assert_eq!(field(&field(&op, "assessment"), "rule"), JsVal::str("pattern_gate"));
    // entry crash
    let a_crash = ans(vec![("entry_shape", prob("crash", JsVal::Number(0.92)))]);
    let oc = obs(&a_crash, &empty_anchors);
    assert_eq!(field(&field(&oc, "assessment"), "rule"), JsVal::str("entry_gate"));
    assert_eq!(field_num(&field(&oc, "assessment"), "prob"), Some(0.92));
    // malicious_dump exempt tv>=20
    let a_md = ans(vec![("entry_shape", prob("malicious_dump", JsVal::Number(0.86)))]);
    let om = obs(&a_md, &obj(vec![("totalVolumeBnb", JsVal::Number(50.0))]));
    assert_eq!(field(&field(&om, "assessment"), "bucket"), JsVal::str("neutral"));
    let ex = field(&field(&om, "assessment"), "exempt");
    assert_eq!(field(&ex, "code"), JsVal::str("dump_total_volume"));
    assert_eq!(field_num(&ex, "totalVolumeBnb"), Some(50.0));
    let om5 = obs(&a_md, &obj(vec![("totalVolumeBnb", JsVal::Number(5.17))]));
    assert_eq!(field(&field(&om5, "assessment"), "rule"), JsVal::str("entry_gate"));
    assert_eq!(field_num(&field(&om5, "assessment"), "prob"), Some(0.86));
    // obsBlocked: dump row present, both ratios null -> no exempt
    let obs_blocked = obj(vec![
        ("totalVolumeBnb", JsVal::Number(50.0)),
        (
            "dumpBlock",
            obj(vec![("followBuyRatio", JsVal::Null)]),
        ),
    ]);
    let ob = obs(&a_md, &obs_blocked);
    assert_eq!(field(&field(&ob, "assessment"), "rule"), JsVal::str("entry_gate"));
    let ratio_ok = obj(vec![
        ("totalVolumeBnb", JsVal::Number(50.0)),
        ("dumpBlock", obj(vec![("followBuyRatio", JsVal::Number(1.2))])),
    ]);
    let okm = obs(&a_md, &ratio_ok);
    assert_eq!(field(&field(&okm, "assessment"), "rule"), JsVal::str("gates_passed"));
    // crash no exempt
    let cr = obs(&a_crash, &obj(vec![("totalVolumeBnb", JsVal::Number(50.0))]));
    assert_eq!(field(&field(&cr, "assessment"), "rule"), JsVal::str("entry_gate"));

    // unknown bucket error exact message
    let bad = ans(vec![("market_pattern", prob("golden_point", JsVal::Number(0.9)))]);
    let err = build_buy_point_observation(&bad, Some(&empty_anchors), false).unwrap_err();
    assert_eq!(err.name, "Error");
    assert_eq!(err.message, "题 market_pattern 未知桶名 'golden_point'（题集/映射漂移——桶域须同步）");
    // empty probabilities TypeError
    let empty_probs = ans(vec![("market_pattern", obj(vec![("probabilities", obj(vec![]))]))]);
    let terr = build_buy_point_observation(&empty_probs, Some(&empty_anchors), false).unwrap_err();
    assert_eq!(terr.name, "TypeError");
    assert_eq!(terr.message, "Cannot read properties of null (reading 'bucket')");

    // chip gate true vs false
    let a_chip = ans(vec![
        ("market_pattern", prob("none", JsVal::Number(0.9))),
        ("entry_shape", prob("normal_dip", JsVal::Number(0.8))),
        ("holder_concentration", prob("strong", JsVal::Number(0.9))),
    ]);
    assert!(!CHIP_GATE_ENABLED);
    let c0 = build_buy_point_observation(&a_chip, Some(&empty_anchors), CHIP_GATE_ENABLED).unwrap();
    assert_eq!(field(&field(&c0, "assessment"), "rule"), JsVal::str("gates_passed"));
    let c1 = build_buy_point_observation(&a_chip, Some(&empty_anchors), true).unwrap();
    assert_eq!(field(&field(&c1, "assessment"), "rule"), JsVal::str("chip_gate"));
    assert_eq!(field_num(&field(&c1, "assessment"), "prob"), Some(0.9));
    // prefix gates take priority over chip
    let c_stuff = build_buy_point_observation(
        &a_chip,
        Some(&obj(vec![("exactEqualBlockMaxWallets", JsVal::Number(8.0))])),
        true,
    )
    .unwrap();
    assert_eq!(field(&field(&c_stuff, "assessment"), "rule"), JsVal::str("stuffing_gate"));

    // activity_level answer ignored (even unknown bucket)
    let a_act = ans(vec![
        ("activity_level", prob("totally_unknown", JsVal::Number(0.9))),
        ("market_pattern", prob("none", JsVal::Number(0.9))),
    ]);
    let oa = obs(&a_act, &empty_anchors);
    assert_eq!(field(&field(&oa, "assessment"), "rule"), JsVal::str("gates_passed"));

    // nested non-finite passthrough vs scalar finite filters
    let anchors_nf = obj(vec![
        ("totalVolumeBnb", JsVal::Number(f64::NAN)),
        ("exactEqualBlockMaxWallets", JsVal::Number(f64::INFINITY)),
        ("currentVsLaunchPct", JsVal::Number(f64::NAN)),
        ("burst5In120", obj(vec![
            ("n", JsVal::Number(f64::NAN)),
            ("buyBnb", JsVal::Number(f64::INFINITY)),
            ("wallets", JsVal::Number(f64::NAN)),
        ])),
        ("bundledBlock", obj(vec![
            ("n", JsVal::Number(f64::NAN)),
            ("buyBnb", JsVal::Number(f64::INFINITY)),
            ("wallets", JsVal::Number(f64::NAN)),
            ("dt", JsVal::Number(f64::INFINITY)),
        ])),
        ("dumpBlock", obj(vec![
            ("sellBnb", JsVal::Number(5.0)),
            ("dropPct", JsVal::Number(f64::NAN)),
            ("sellers", JsVal::Number(f64::NAN)),
            ("topSellerPct", JsVal::Number(f64::INFINITY)),
            ("followBuyRatio", JsVal::Number(f64::INFINITY)),
            ("followBuyBnb", JsVal::Number(f64::NEG_INFINITY)),
            ("secToAnchor", JsVal::Number(5.0)),
        ])),
        ("phaseSplit", obj(vec![
            ("secSinceFirstSell", JsVal::Number(f64::INFINITY)),
            ("preBuyBnb", JsVal::Number(f64::NAN)),
            ("preBuyN", JsVal::Number(f64::NAN)),
            ("preBuySharePct", JsVal::Number(f64::NAN)),
            ("postBundledBlock", obj(vec![
                ("n", JsVal::Number(f64::NAN)),
                ("buyBnb", JsVal::Number(f64::INFINITY)),
            ])),
        ])),
        ("win", obj(vec![(
            "30",
            obj(vec![
                ("buyBnb", JsVal::Number(f64::NAN)),
                ("buyN", JsVal::Number(f64::INFINITY)),
            ]),
        )])),
    ]);
    let onf = obs(&obj(vec![]), &anchors_nf);
    let an = field(&onf, "anchors");
    assert_eq!(field(&an, "totalVolumeBnb"), JsVal::Null);
    assert_eq!(field(&an, "exactEqualBlockMaxWallets"), JsVal::Null);
    assert_eq!(field(&an, "currentVsLaunchPct"), JsVal::Null);
    assert_eq!(field(&an, "win30BuyBnb"), JsVal::Null);
    assert_eq!(field(&an, "win30BuyN"), JsVal::Null);
    assert!(matches!(field(&an, "burst5N"), JsVal::Number(n) if n.is_nan()));
    assert_eq!(field(&an, "burst5BuyBnb"), JsVal::Number(f64::INFINITY));
    assert!(matches!(field(&an, "burst5Wallets"), JsVal::Number(n) if n.is_nan()));
    assert!(matches!(field(&an, "bundledBlockN"), JsVal::Number(n) if n.is_nan()));
    assert_eq!(field(&an, "bundledBlockBnb"), JsVal::Number(f64::INFINITY));
    assert_eq!(field(&an, "bundledBlockDt"), JsVal::Number(f64::INFINITY));
    assert_eq!(field(&an, "dumpBlockBnb"), JsVal::Number(5.0));
    assert!(matches!(field(&an, "dumpBlockDropPct"), JsVal::Number(n) if n.is_nan()));
    assert!(matches!(field(&an, "dumpBlockSellers"), JsVal::Number(n) if n.is_nan()));
    assert_eq!(field(&an, "dumpBlockTopSellerPct"), JsVal::Number(f64::INFINITY));
    assert_eq!(field(&an, "dumpBlockFollowBuyRatio"), JsVal::Number(f64::INFINITY));
    assert_eq!(field(&an, "dumpBlockFollowBuyBnb"), JsVal::Number(f64::NEG_INFINITY));
    assert_eq!(field(&an, "dumpBlockSecToAnchor"), JsVal::Number(5.0));
    assert_eq!(field(&an, "phaseSplitSecSinceFirstSell"), JsVal::Number(f64::INFINITY));
    assert!(matches!(field(&an, "phaseSplitPreBuyBnb"), JsVal::Number(n) if n.is_nan()));
    assert_eq!(field(&an, "phaseSplitPostBundledBnb"), JsVal::Number(f64::INFINITY));
    assert!(matches!(field(&an, "phaseSplitPostBundledN"), JsVal::Number(n) if n.is_nan()));

    // launchCovered truthy conversion (0->0, 1->1, ''->0, 'yes'->1, true->1, false->0, NaN->0, -1->1, null->null)
    let cases: [(JsVal, JsVal); 9] = [
        (JsVal::Number(0.0), JsVal::Number(0.0)),
        (JsVal::Number(1.0), JsVal::Number(1.0)),
        (JsVal::str(""), JsVal::Number(0.0)),
        (JsVal::str("yes"), JsVal::Number(1.0)),
        (JsVal::Bool(true), JsVal::Number(1.0)),
        (JsVal::Bool(false), JsVal::Number(0.0)),
        (JsVal::Number(f64::NAN), JsVal::Number(0.0)),
        (JsVal::Number(-1.0), JsVal::Number(1.0)),
        (JsVal::Null, JsVal::Null),
    ];
    for (inp, exp) in cases {
        let lc = obs(&obj(vec![]), &obj(vec![("launchCovered", inp.clone())]));
        assert_eq!(field(&field(&lc, "anchors"), "launchCovered"), exp, "launchCovered {inp:?}");
    }
    // _choice non-finite/string probabilities raw
    let p_nan = obj(vec![
        ("probabilities", obj(vec![
            ("none", JsVal::Number(f64::NAN)),
            ("one_wave_dump", JsVal::Number(0.5)),
        ])),
    ]);
    let a_nan = ans(vec![("market_pattern", p_nan)]);
    let on = obs(&a_nan, &empty_anchors);
    let dim = field(&field(&on, "dimensions"), "market_pattern");
    assert_eq!(field(&dim, "bucket"), JsVal::str("none"));
    assert!(matches!(field(&dim, "prob"), JsVal::Number(n) if n.is_nan()));
    let p_str = obj(vec![
        ("probabilities", obj(vec![
            ("none", JsVal::str("0.8")),
            ("one_wave_dump", JsVal::Number(0.2)),
        ])),
    ]);
    let a_str = ans(vec![("market_pattern", p_str)]);
    let os = obs(&a_str, &empty_anchors);
    let dims = field(&field(&os, "dimensions"), "market_pattern");
    assert_eq!(field(&dims, "prob"), JsVal::str("0.8"));

    // constants / key orders
    assert_eq!(DIMENSION_IDS, ["price_trend", "holder_concentration", "price_level", "market_pattern", "entry_shape"]);
    assert_eq!(PRICE_TREND_LEVELS.len(), 6);
    assert_eq!(ACTIVITY_LEVELS, ["low", "mid", "high", "ultra", "burst"]);
    assert_eq!(HOLDER_CONCENTRATION_LEVELS, ["none", "weak", "moderate", "strong"]);
    assert_eq!(PRICE_LEVEL_LEVELS.len(), 6);
    assert_eq!(MARKET_PATTERN_LEVELS, ["famous_monopoly", "one_wave_dump", "none"]);
    assert_eq!(PATTERN_GATE_POOR_BUCKETS, ["famous_monopoly", "one_wave_dump"]);
    assert_eq!(NORMAL_ENTRY_LAUNCH_PCT, 28.5);
    assert_eq!(STUFFING_MAX_EQ_WALLETS, 8.0);
    assert_eq!(DUMP_EXEMPT_TOTAL_VOLUME_BNB, 20.0);
    assert_eq!(ENTRY_SHAPE_LEVELS.len(), 5);
    assert_eq!(ENTRY_GATE_POOR_BUCKETS, ["crash", "malicious_dump"]);
    assert_eq!(ASSESSMENT_LEVELS, ["good", "neutral", "poor", "insufficient"]);
    assert_eq!(answer_buy_point_questions(&JsVal::Null), obj(vec![
        ("answers", JsVal::object()),
        ("model", JsVal::str("factor@BPF3")),
        ("usage", JsVal::Null),
    ]));
    assert_eq!(BUY_POINT_FACTOR_VERSION, "BPF3");
    assert_eq!(BUY_POINT_QUESTIONS_VERSION, "BP69");
    let keys = match &an { JsVal::Object(es) => es.len(), _ => 0 };
    assert_eq!(keys, 146, "anchors must have exactly 146 keys");
    // anchor order: first/last keys per oracle
    if let JsVal::Object(es) = &an {
        assert_eq!(es.first().map(|x| x.0.as_str()), Some("tokenAgeSec"));
        assert_eq!(es.last().map(|x| x.0.as_str()), Some("openLateTicksPerMin"));
    }
}

#[test]
fn participant_profile_examples_and_quirks() {
    assert_eq!(PARTICIPANT_PROFILE_VERSION, "PP1");
    assert_eq!(BOT_TAGS, ["gmgn", "gmgn_go", "arbitrager"]);
    let rows = JsVal::array(vec![
        obj(vec![("trade_type", JsVal::str("buy")), ("sender_address", JsVal::str("0xAA")), ("bnb_amount", JsVal::Number(0.1)), ("trader_address", JsVal::str("0xZZ"))]),
        obj(vec![("trade_type", JsVal::str("buy")), ("sender_address", JsVal::Null), ("trader_address", JsVal::str("0xbb")), ("bnb_amount", JsVal::Number(0.05))]),
        obj(vec![("trade_type", JsVal::str("sell")), ("sender_address", JsVal::str("0xcc")), ("bnb_amount", JsVal::Number(1.0))]),
        obj(vec![("trade_type", JsVal::str("buy")), ("sender_address", JsVal::str("0xdd")), ("bnb_amount", JsVal::Number(0.004))]),
    ]);
    let top = select_top_buyers(&rows, &JsVal::object()).unwrap();
    assert_eq!(top, vec![("0xaa".to_string(), 0.1), ("0xbb".to_string(), 0.05)]);

    let top_val = JsVal::array(vec![
        obj(vec![("wallet", JsVal::str("0xaa")), ("bnb", JsVal::Number(0.1))]),
        obj(vec![("wallet", JsVal::str("0xbb")), ("bnb", JsVal::Number(0.05))]),
    ]);
    let profiles = JsVal::object_pairs([(
        "$jsMap",
        JsVal::array(vec![
            JsVal::array(vec![
                JsVal::str("0xaa"),
                obj(vec![
                    ("tags", JsVal::array(vec![JsVal::str("gmgn"), JsVal::str("kol")])),
                    ("created_at_sec", JsVal::Number(1700000000.0)),
                    ("token_num", JsVal::Number(10.0)),
                    ("realized_profit", JsVal::Number(-500.0)),
                    ("winrate", JsVal::Number(0.4)),
                ]),
            ]),
            JsVal::array(vec![
                JsVal::str("0xbb"),
                obj(vec![
                    ("tags", JsVal::array(vec![JsVal::str("gmgn")])),
                    ("created_at_sec", JsVal::Number(1600000000.0)),
                    ("token_num", JsVal::Null),
                    ("realized_profit", JsVal::Null),
                    ("winrate", JsVal::Null),
                ]),
            ]),
        ]),
    )]);
    let opts = obj(vec![("nowSec", JsVal::Number(1800000000.0))]);
    let age = aggregate_participant_profile(&top_val, &profiles, &opts).unwrap();
    assert_eq!(age["version"], json!("PP1"));
    assert_eq!(age["selected"], json!(2));
    assert_eq!(age["profiled"], json!(2));
    assert_eq!(age["medianTokenNum"], json!(10));
    assert_eq!(age["medianRealizedProfit"], json!(-500));
    assert_eq!(age["medianWinrate"], json!(0.4));
    assert_eq!(age["smallLoserPct"], json!(100));
    assert_eq!(age["youngPct"], json!(0));
    assert_eq!(age["botTagPct"], json!(100));
    assert_eq!(age["wallets"][0]["miss"], json!(false));
    // miss branch
    let top_miss = JsVal::array(vec![obj(vec![("wallet", JsVal::str("0xzz")), ("bnb", JsVal::Number(0.1))])]);
    let empty_map = JsVal::object_pairs([("$jsMap", JsVal::array(vec![]))]);
    let miss = aggregate_participant_profile(&top_miss, &empty_map, &JsVal::object()).unwrap();
    assert_eq!(miss["profiled"], json!(0));
    assert_eq!(miss["wallets"][0], json!({"wallet": "0xzz", "buyBnb": 0.1, "miss": true}));
    // created_at_sec = 0 quirk: in denominator but not numerator
    let top0 = JsVal::array(vec![
        obj(vec![("wallet", JsVal::str("0xa")), ("bnb", JsVal::Number(0.1))]),
        obj(vec![("wallet", JsVal::str("0xb")), ("bnb", JsVal::Number(0.1))]),
    ]);
    let profiles0 = JsVal::object_pairs([(
        "$jsMap",
        JsVal::array(vec![
            JsVal::array(vec![JsVal::str("0xa"), obj(vec![("tags", JsVal::array(vec![])), ("created_at_sec", JsVal::Number(0.0))])]),
            JsVal::array(vec![JsVal::str("0xb"), obj(vec![("tags", JsVal::array(vec![])), ("created_at_sec", JsVal::Number(1800000000.0))])]),
        ]),
    )]);
    let age0 = aggregate_participant_profile(&top0, &profiles0, &obj(vec![("nowSec", JsVal::Number(1800000000.0))])).unwrap();
    assert_eq!(age0["youngPct"], json!(50));

    // `agg.get(w) || 0`: NaN from Infinity + (-Infinity) resets to 0 on next add
    let inf_rows = JsVal::array(vec![
        obj(vec![("trade_type", JsVal::str("buy")), ("sender_address", JsVal::str("0xaa")), ("bnb_amount", JsVal::Number(f64::INFINITY))]),
        obj(vec![("trade_type", JsVal::str("buy")), ("sender_address", JsVal::str("0xaa")), ("bnb_amount", JsVal::Number(f64::NEG_INFINITY))]),
        obj(vec![("trade_type", JsVal::str("buy")), ("sender_address", JsVal::str("0xaa")), ("bnb_amount", JsVal::Number(0.5))]),
    ]);
    let top_inf = select_top_buyers(&inf_rows, &JsVal::object()).unwrap();
    assert_eq!(top_inf, vec![("0xaa".to_string(), 0.5)]);
}

// ───────────────────────── service stubs ─────────────────────────

#[derive(Default)]
struct TestDb {
    pages: Vec<Vec<JsVal>>,
    page_err: Option<String>,
    insert_err: Option<String>,
    arb_calls: usize,
    profile_calls: usize,
    inserts: Vec<JsVal>,
    profile_rows: Vec<JsVal>,
    profile_err: Option<String>,
}

impl DbClient for TestDb {
    fn query_arb_bot_page(&mut self, _after: Option<&str>, _limit: usize) -> Result<Vec<JsVal>, String> {
        let idx = self.arb_calls;
        self.arb_calls += 1;
        if let Some(e) = &self.page_err {
            return Err(e.clone());
        }
        Ok(self.pages.get(idx).cloned().unwrap_or_default())
    }
    fn query_participant_profiles(&mut self, _batch: &[String]) -> Result<Vec<JsVal>, String> {
        self.profile_calls += 1;
        if let Some(e) = &self.profile_err {
            return Err(e.clone());
        }
        Ok(self.profile_rows.clone())
    }
    fn insert_buy_point_analysis(&mut self, row: &JsVal) -> Result<(), String> {
        self.inserts.push(row.clone());
        if let Some(e) = &self.insert_err {
            return Err(e.clone());
        }
        Ok(())
    }
}

struct TestLogger {
    logs: Vec<(String, String)>,
}
impl TestLogger {
    fn new() -> Self {
        Self { logs: Vec::new() }
    }
    fn messages(&self) -> Vec<String> {
        self.logs.iter().map(|(_, m)| m.clone()).collect()
    }
}
impl Logger for TestLogger {
    fn log(&mut self, level: &str, message: &str) {
        self.logs.push((level.to_string(), message.to_string()));
    }
}

struct TestPull {
    result: Result<JsVal, String>,
    calls: usize,
    last_anchor: Option<Option<f64>>,
}
impl PullTicks for TestPull {
    fn pull(&mut self, _token: &str, anchor_ms: Option<f64>) -> Result<JsVal, String> {
        self.calls += 1;
        self.last_anchor = Some(anchor_ms);
        self.result.clone()
    }
}

struct ImmediateWait;
impl WaitIdle for ImmediateWait {
    fn wait_idle(&mut self, _token: &str) -> bool {
        true
    }
}

fn rows_fixture(name: &str) -> JsVal {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/analysis/buy-point")
        .join(name);
    let root: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
    let op = &root["fixtures"][0]["ops"][0];
    decode_fixture(&op["input"]).unwrap()
}

fn make_service(cfg: JsVal, deps: ServiceDeps) -> BuyPointCheckService {
    BuyPointCheckService::new(&cfg, deps)
}

fn service_deps_with_arb(arb: Option<Vec<String>>) -> ServiceDeps {
    ServiceDeps {
        db: Box::new(TestDb::default()),
        clock: Box::new(FixedClock::new(1760000000000.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: arb,
        wait_idle: None,
        sleeper: Box::new(richer_analysis::buy_point::service::NoopSleeper),
        pull_ticks: None,
        factor_mode: false,
        prebuy_judge: None,
        ..ServiceDeps::default()
    }
}

#[test]
fn service_config_prepare_and_arbbot_contract() {
    assert_eq!(defaults_jsval().prop("timeoutMs"), JsVal::Number(30000.0));
    let bad_cfg = obj(vec![
        ("timeoutMs", JsVal::Number(0.0)),
        ("minTicks", JsVal::Number(0.0)),
        ("pullLimit", JsVal::Number(5.0)),
        ("headLimit", JsVal::Number(-1.0)),
        ("settleDelayMs", JsVal::Number(-2.0)),
        ("gate", obj(vec![("awaitMs", JsVal::Number(0.0))])),
    ]);
    let svc = make_service(bad_cfg, service_deps_with_arb(Some(vec![])));
    assert_eq!(svc.timeout_ms, 30000.0);
    assert_eq!(svc.min_ticks, 6.0);
    assert_eq!(svc.pull_limit, 3000.0);
    assert_eq!(svc.head_limit, 300.0);
    assert_eq!(svc.gate_await_ms, 15000.0);
    assert_eq!(svc.settle_delay_ms, 4000.0);
    let probe = svc.config_probe_value();
    assert_eq!(probe.prop("enabled"), JsVal::Bool(false));
    assert_eq!(probe.prop("factorEnabled"), JsVal::Bool(false));
    assert_eq!(probe.prop("_persist"), JsVal::Bool(true));
    assert_eq!(probe.prop("_auditShadow"), JsVal::Bool(true));
    // stats 28 keys exact order
    let stats = svc.stats.to_jsval();
    let keys: Vec<String> = match &stats {
        JsVal::Object(es) => es.iter().map(|(k, _)| k.clone()).collect(),
        _ => Vec::new(),
    };
    assert_eq!(keys.len(), 28);
    assert_eq!(keys[0], "analyzed");
    assert_eq!(keys[27], "insufficientHistory");

    // prepare invalid token
    let mut svc = make_service(
        obj(vec![("enabled", JsVal::Bool(true)), ("minTicks", JsVal::Number(6.0))]),
        service_deps_with_arb(Some(vec![])),
    );
    let r = svc.prepare_gate_layer(&JsVal::str(""), &JsVal::object(), &JsVal::object(), &PrepareOpts::empty());
    assert_eq!(r.prop("reason"), JsVal::str("invalid_token"));
    assert_eq!(svc.stats.gate_layer_prepared, 0);

    // pullTicks absent
    let mut svc = make_service(
        obj(vec![("enabled", JsVal::Bool(true))]),
        service_deps_with_arb(Some(vec![])),
    );
    let r = svc.prepare_gate_layer(&JsVal::str("0xab"), &JsVal::object(), &JsVal::object(), &PrepareOpts::empty());
    assert_eq!(r.prop("status"), JsVal::str("insufficient_history"));
    assert_eq!(r.prop("reason"), JsVal::str("pullTicks_absent"));
    assert_eq!(r.prop("anchorTickCount"), JsVal::Number(0.0));
    assert_eq!(svc.stats.insufficient_history, 1);
    assert_eq!(svc.stats.gate_layer_prepared, 1);

    // ring_miss modes and ring_partial anchor fallback
    for mem in [JsVal::Null, JsVal::Undefined, obj(vec![("rows", JsVal::array(vec![]))]), obj(vec![("rows", JsVal::Null)])] {
        let mut deps = service_deps_with_arb(Some(vec![]));
        deps.pull_ticks = Some(Box::new(TestPull { result: Ok(mem), calls: 0, last_anchor: None }));
        let mut svc = make_service(obj(vec![("enabled", JsVal::Bool(true))]), deps);
        let r = svc.prepare_gate_layer(&JsVal::str("0xab"), &JsVal::object(), &JsVal::object(), &PrepareOpts::empty());
        assert_eq!(r.prop("reason"), JsVal::str("ring_miss"));
    }
    let rows8 = match prop(&rows_fixture("service_prepare_gate_layer.json"), "pullSpec") {
        ps => prop(&ps, "rows"),
    };
    let partial_mem = obj(vec![
        ("rows", rows8.clone()),
        ("capped", JsVal::Bool(false)),
        ("partial", JsVal::Bool(true)),
    ]);
    let mut deps = service_deps_with_arb(Some(vec![]));
    deps.pull_ticks = Some(Box::new(TestPull { result: Ok(partial_mem), calls: 0, last_anchor: None }));
    let mut svc = make_service(obj(vec![("enabled", JsVal::Bool(true))]), deps);
    let r = svc.prepare_gate_layer(&JsVal::str("0xAB"), &JsVal::object(), &JsVal::object(), &PrepareOpts::empty());
    assert_eq!(r.prop("reason"), JsVal::str("ring_partial"));
    assert_eq!(r.prop("anchorTickCount"), JsVal::Number(rows8.as_array().map(|a| a.len() as f64).unwrap_or(0.0)));

    // insufficient ticks
    let rows3 = JsVal::array(match &rows8 {
        JsVal::Array(a) => a.iter().take(3).cloned().collect(),
        _ => Vec::new(),
    });
    let mem3 = obj(vec![("rows", rows3), ("anchorTickCount", JsVal::Number(3.0)), ("capped", JsVal::Bool(false))]);
    let mut deps = service_deps_with_arb(Some(vec![]));
    deps.pull_ticks = Some(Box::new(TestPull { result: Ok(mem3), calls: 0, last_anchor: None }));
    let mut svc = make_service(obj(vec![("enabled", JsVal::Bool(true))]), deps);
    let r = svc.prepare_gate_layer(&JsVal::str("0xab"), &JsVal::object(), &JsVal::object(), &PrepareOpts::empty());
    assert_eq!(r.prop("status"), JsVal::str("insufficient_ticks"));
    assert_eq!(r.prop("anchorTickCount"), JsVal::Number(3.0));
    assert_eq!(svc.stats.skipped_insufficient_ticks, 1);

    // anchorTickCount undefined quirk: passes minTicks (undefined < min false), snapshot falls back rows.length
    let mem_undef_atc = obj(vec![("rows", rows8.clone()), ("capped", JsVal::Bool(false))]);
    let mut deps = service_deps_with_arb(Some(vec![]));
    deps.pull_ticks = Some(Box::new(TestPull { result: Ok(mem_undef_atc), calls: 0, last_anchor: None }));
    let mut svc = make_service(
        obj(vec![("enabled", JsVal::Bool(true)), ("minTicks", JsVal::Number(100.0))]),
        deps,
    );
    let r = svc.prepare_gate_layer(
        &JsVal::str("0xabababababababababababababababababababab"),
        &obj(vec![("symbol", JsVal::str("BP24"))]),
        &JsVal::object(),
        &PrepareOpts::from_jsval(&obj(vec![("anchorMs", JsVal::Number(1760000000000.0))])),
    );
    assert_eq!(r.prop("ok"), JsVal::Bool(true));
    assert_eq!(prop(&r.prop("pull"), "anchorTickCount"), JsVal::Undefined);
    assert_eq!(prop(&prop(&r.prop("snapshot"), "anchor"), "tickCount"), JsVal::Number(8.0));

    // invalid createdAtMs -> error "Invalid time value"
    let mut deps = service_deps_with_arb(Some(vec![]));
    let mem = obj(vec![
        ("rows", rows8.clone()),
        ("anchorTickCount", JsVal::Number(8.0)),
        ("capped", JsVal::Bool(false)),
    ]);
    deps.pull_ticks = Some(Box::new(TestPull { result: Ok(mem), calls: 0, last_anchor: None }));
    let logger = TestLogger::new();
    let mut deps2 = deps;
    deps2.logger = Box::new(logger);
    let mut svc = make_service(obj(vec![("enabled", JsVal::Bool(true))]), deps2);
    let r = svc.prepare_gate_layer(
        &JsVal::str("0xab"),
        &obj(vec![("createdAtMs", JsVal::str("bad"))]),
        &JsVal::object(),
        &PrepareOpts::empty(),
    );
    assert_eq!(r.prop("status"), JsVal::str("error"));
    assert_eq!(r.prop("reason"), JsVal::str("Invalid time value"));
    assert_eq!(svc.stats.errors, 1);

    // arbBot preload: injected zero DB; failing DB logs warn + caches empty; success logs info once
    let mut injected_deps = ServiceDeps {
        db: Box::new(TestDb::default()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: Some(vec!["0xcc".into()]),
        ..ServiceDeps::default()
    };
    injected_deps.arb_bot_wallets = Some(vec!["0xcc".into()]);
    let mut svc = make_service(obj(vec![("enabled", JsVal::Bool(true))]), injected_deps);
    assert_eq!(svc.load_arb_bot_wallets().unwrap(), vec!["0xcc".to_string()]);
    assert_eq!(svc.load_arb_bot_wallets().unwrap(), vec!["0xcc".to_string()]);

    let mut fail_deps = ServiceDeps::default();
    fail_deps.arb_bot_wallets = None;
    fail_deps.logger = Box::new(TestLogger::new());
    let mut db = TestDb::default();
    db.page_err = Some("profiles down".into());
    fail_deps.db = Box::new(db);
    let mut svc = make_service(obj(vec![("enabled", JsVal::Bool(true))]), fail_deps);
    assert!(svc.load_arb_bot_wallets().unwrap().is_empty());
    assert_eq!(svc.stats.errors, 0);

    // preload pages (2 pages of 1000) / tag filtering case-sensitive
    let mut page1 = Vec::new();
    for i in 0..1000 {
        page1.push(obj(vec![
            ("address", JsVal::str(format!("0x{:040x}", i + 1))),
            ("tags", JsVal::array(vec![JsVal::str(if i == 0 { "arbitrager" } else { "kol" })])),
        ]));
    }
    let mut db2 = TestDb::default();
    db2.pages = vec![page1, vec![obj(vec![("address", JsVal::str("0xffff")), ("tags", JsVal::array(vec![JsVal::str("sandwich_bot")]))])]];
    let mut deps = ServiceDeps::default();
    deps.arb_bot_wallets = None;
    deps.db = Box::new(db2);
    let mut svc = make_service(obj(vec![("enabled", JsVal::Bool(true))]), deps);
    let set = svc.load_arb_bot_wallets().unwrap();
    assert_eq!(set.len(), 2);
    assert!(set.contains(&format!("0x{:040x}", 1)));
    assert!(set.contains(&"0xffff".to_string()));
}

fn snapshot_for_eval(rows: JsVal, meta: JsVal) -> JsVal {
    let opts = obj(vec![("famousRoster", JsVal::Null), ("arbBotWallets", JsVal::Null)]);
    build_buy_point_snapshot(&rows, &meta, &opts).unwrap()
}

fn eval_prebuilt(rows: JsVal) -> JsVal {
    let meta = obj(vec![
        ("symbol", JsVal::str("BP24")),
        ("name", JsVal::str("Canonical BP24")),
        ("platform", JsVal::str("flap")),
        ("createdAt", JsVal::str("2026-11-25T10:00:00.000Z")),
        ("creatorAddress", JsVal::str("0x1241241241241241241241241241241241241241")),
        ("totalSupply", JsVal::Number(1000000000.0)),
    ]);
    let snap = snapshot_for_eval(rows.clone(), meta.clone());
    let pull = obj(vec![
        ("rows", rows),
        ("anchorTickCount", JsVal::Number(8.0)),
        ("capped", JsVal::Bool(false)),
        ("partial", JsVal::Bool(false)),
        ("fromMem", JsVal::Bool(true)),
        ("watermark", obj(vec![("block", JsVal::Number(1007.0)), ("log", JsVal::Number(0.0)), ("key", JsVal::str("1007:0"))])),
        ("quoteToken", JsVal::Null),
    ]);
    obj(vec![
        ("token", JsVal::str("0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd")),
        ("meta", meta),
        ("pull", pull),
        ("snapshot", snap),
    ])
}

#[test]
fn service_evaluate_factor_bp_contract() {
    let rows8 = match prop(&rows_fixture("service_prepare_gate_layer.json"), "pullSpec") {
        ps => prop(&ps, "rows"),
    };
    let cfg = obj(vec![
        ("enabled", JsVal::Bool(true)),
        ("minTicks", JsVal::Number(2.0)),
        ("factorCheck", obj(vec![("enabled", JsVal::Bool(true))])),
    ]);

    // persist=false: zero write, persistSkipped stays 0, analyzed=1 factorAnswered=1
    let mut cfg_p_entries: Vec<(String, JsVal)> = match &cfg {
        JsVal::Object(es) => es.as_ref().clone(),
        _ => Vec::new(),
    };
    if let Some(e) = cfg_p_entries.iter_mut().find(|(k, _)| k == "persist") {
        e.1 = JsVal::Bool(false);
    } else {
        cfg_p_entries.push(("persist".to_string(), JsVal::Bool(false)));
    }
    let cfg_p = JsVal::object_from(cfg_p_entries);
    let deps = ServiceDeps {
        db: Box::new(TestDb::default()),
        clock: Box::new(FixedClock::new(1760000000000.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        ..ServiceDeps::default()
    };
    let mut svc = make_service(cfg_p, deps);
    let pre = eval_prebuilt(rows8.clone());
    let res = svc
        .evaluate_factor_bp(&pre, &JsVal::object(), &obj(vec![("writeRow", JsVal::Bool(true))]))
        .unwrap();
    assert_eq!(res.prop("status"), JsVal::str("assessed"));
    assert_eq!(res.prop("model"), JsVal::str("factor@BPF3"));
    assert_eq!(svc.stats.analyzed, 1);
    assert_eq!(svc.stats.factor_answered, 1);
    assert_eq!(svc.stats.persist_skipped, 0);
    assert_eq!(svc.stats.rows_written, 0);

    // writeRow=true persist=true inserts once; digest contains bp 18 keys + qualities null + answers_raw
    let db_cell = std::sync::Arc::new(std::sync::Mutex::new(TestDb::default()));
    struct Handle(std::sync::Arc<std::sync::Mutex<TestDb>>);
    impl DbClient for Handle {
        fn query_arb_bot_page(&mut self, a: Option<&str>, l: usize) -> Result<Vec<JsVal>, String> { self.0.lock().unwrap().query_arb_bot_page(a, l) }
        fn query_participant_profiles(&mut self, b: &[String]) -> Result<Vec<JsVal>, String> { self.0.lock().unwrap().query_participant_profiles(b) }
        fn insert_buy_point_analysis(&mut self, r: &JsVal) -> Result<(), String> { self.0.lock().unwrap().insert_buy_point_analysis(r) }
    }
    let deps2 = ServiceDeps {
        db: Box::new(Handle(db_cell.clone())),
        clock: Box::new(FixedClock::new(1760000000000.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        ..ServiceDeps::default()
    };
    let mut svc = make_service(cfg.clone(), deps2);
    let res = svc
        .evaluate_factor_bp(&pre, &obj(vec![("signalId", JsVal::str("sig1")), ("experimentId", JsVal::str("exp1"))]), &obj(vec![("writeRow", JsVal::Bool(true))]))
        .unwrap();
    assert_eq!(res.prop("status"), JsVal::str("assessed"));
    assert_eq!(svc.stats.rows_written, 1);
    assert_eq!(svc.stats.analyzed, 1);
    assert_eq!(svc.stats.factor_answered, 1);
    let rows_written = db_cell.lock().unwrap().inserts.clone();
    assert_eq!(rows_written.len(), 1);
    let row = &rows_written[0];
    assert_eq!(row.prop("token_address"), JsVal::str("0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd"));
    assert_eq!(row.prop("question_version"), JsVal::str("BPF3"));
    assert_eq!(row.prop("verdict"), JsVal::str("assessed"));
    assert_eq!(row.prop("jev_prompt"), JsVal::Null);
    assert_eq!(row.prop("fail_reason"), JsVal::Null);
    assert_eq!(row.prop("signal_id"), JsVal::str("sig1"));
    assert_eq!(row.prop("source_experiment_id"), JsVal::str("exp1"));
    let digest = row.prop("snapshot_digest");
    assert_eq!(digest.prop("qualities"), JsVal::Null);
    let bp_d = digest.prop("bp");
    let bp_keys: Vec<String> = match &bp_d { JsVal::Object(es) => es.iter().map(|(k, _)| k.clone()).collect(), _ => Vec::new() };
    assert_eq!(bp_keys.len(), 18);
    assert_eq!(bp_keys[0], "tokenAgeSec");
    assert_eq!(bp_keys[17], "holdersDelta60");
    let answers_raw = row.prop("answers_raw");
    assert_eq!(answers_raw.prop("model"), JsVal::str("factor@BPF3"));
    assert_eq!(answers_raw.prop("usage"), JsVal::Null);
    assert_eq!(match answers_raw.prop("answers") { JsVal::Object(e) => e.len(), _ => 0 }, 0);

    // writeFailed stats
    let mut deps_f = ServiceDeps {
        db: Box::new(TestDb::default()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        ..ServiceDeps::default()
    };
    struct FailInsert;
    impl DbClient for FailInsert {
        fn query_arb_bot_page(&mut self, _: Option<&str>, _: usize) -> Result<Vec<JsVal>, String> { Ok(vec![]) }
        fn query_participant_profiles(&mut self, _: &[String]) -> Result<Vec<JsVal>, String> { Ok(vec![]) }
        fn insert_buy_point_analysis(&mut self, _: &JsVal) -> Result<(), String> { Err("stub insert fail".into()) }
    }
    deps_f.db = Box::new(FailInsert);
    let mut svc = make_service(cfg.clone(), deps_f);
    let res = svc.evaluate_factor_bp(&pre, &JsVal::object(), &obj(vec![("writeRow", JsVal::Bool(true))])).unwrap();
    assert_eq!(res.prop("status"), JsVal::str("assessed"));
    assert_eq!(svc.stats.write_failed, 1);
    assert_eq!(svc.stats.rows_written, 0);
    assert_eq!(svc.stats.errors, 0);
    assert_eq!(svc.stats.persist_skipped, 0);

    // stuffingOnly truth table (service guard: typeof number, no finite filter)
    let cases: [(JsVal, &str, &str, Option<f64>, bool); 9] = [
        (JsVal::Number(f64::INFINITY), "poor", "stuffing_gate", Some(f64::INFINITY), true),
        (JsVal::Number(f64::NEG_INFINITY), "neutral", "policy_stuffing_only", Some(f64::NEG_INFINITY), true),
        (JsVal::Number(f64::NAN), "neutral", "policy_stuffing_only", Some(f64::NAN), true),
        (JsVal::Number(8.0), "poor", "stuffing_gate", Some(8.0), true),
        (JsVal::Number(7.0), "neutral", "policy_stuffing_only", Some(7.0), true),
        (JsVal::str("8"), "neutral", "policy_stuffing_only", None, false),
        (JsVal::Null, "neutral", "policy_stuffing_only", None, false),
        (JsVal::Undefined, "neutral", "policy_stuffing_only", None, false),
        (JsVal::Number(0.0), "neutral", "policy_stuffing_only", Some(0.0), true),
    ];
    for (val, bucket, rule, eq_exp, has_key) in cases {
        let mut deps_s = ServiceDeps {
            db: Box::new(TestDb::default()),
            clock: Box::new(FixedClock::new(0.0)),
            logger: Box::new(TestLogger::new()),
            arb_bot_wallets: Some(vec![]),
            factor_mode: true,
            ..ServiceDeps::default()
        };
        deps_s.arb_bot_wallets = Some(vec![]);
        let mut svc = make_service(cfg.clone(), deps_s);
        let snap = obj(vec![(
            "buyDerived",
            obj(vec![("exactEqualBlockMaxWallets", val)]),
        )]);
        let prebuilt = obj(vec![
            ("token", JsVal::str("0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd")),
            ("meta", obj(vec![("platform", JsVal::str("flap"))])),
            ("pull", obj(vec![("anchorTickCount", JsVal::Number(8.0)), ("capped", JsVal::Bool(false)), ("rows", JsVal::array(vec![]))])),
            ("snapshot", snap),
        ]);
        let res = svc.evaluate_factor_bp(&prebuilt, &JsVal::object(), &obj(vec![("stuffingOnly", JsVal::Bool(true))])).unwrap();
        assert_eq!(res.prop("status"), JsVal::str("assessed"));
        assert_eq!(prop(&res.prop("assessment"), "bucket"), JsVal::str(bucket));
        assert_eq!(prop(&res.prop("assessment"), "rule"), JsVal::str(rule));
        assert_eq!(res.prop("policy"), JsVal::str("stuffingOnly"));
        assert_eq!(res.prop("dimensions"), JsVal::Null);
        assert_eq!(res.prop("anchors"), JsVal::Null);
        assert_eq!(res.prop("model"), JsVal::Null);
        assert_eq!(res.prop("usage"), JsVal::Null);
        assert_eq!(svc.stats.analyzed, 1);
        assert_eq!(svc.stats.factor_answered, 0);
        let has_eq = match res.prop("stuffingEqWallets") {
            JsVal::Undefined => false,
            _ => true,
        };
        assert_eq!(has_eq, has_key, "stuffingEqWallets key for {rule}");
        if let Some(exp) = eq_exp {
            let got = res.prop("stuffingEqWallets");
            match got {
                JsVal::Number(n) if n.is_nan() && exp.is_nan() => {}
                JsVal::Number(n) => assert_eq!(n, exp),
                other => panic!("unexpected eqW: {other:?}"),
            }
        }
    }

    // mapper_error via hook
    let deps_m = ServiceDeps {
        db: Box::new(TestDb::default()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        ..ServiceDeps::default()
    };
    let mut svc = make_service(cfg.clone(), deps_m);
    let mut hook = |_a: &JsVal, _s: &JsVal| -> Result<JsVal, BpError> { Err(BpError::error("buyDerived boom")) };
    let mut hooks = EvalBpHooks {
        mapper: Some(&mut hook as &mut dyn FnMut(&JsVal, &JsVal) -> Result<JsVal, BpError>),
        prebuilt_meta_error: None,
        prebuilt_token_error: None,
    };
    let res = svc.evaluate_factor_bp_hooked(&pre, &JsVal::object(), &obj(vec![("writeRow", JsVal::Bool(true))]), &mut hooks).unwrap();
    assert_eq!(res.prop("status"), JsVal::str("fail"));
    assert_eq!(res.prop("reason"), JsVal::str("mapper_error"));
    assert_eq!(svc.stats.factor_answered, 1);
    assert_eq!(svc.stats.errors, 1);
    assert_eq!(svc.stats.analyzed, 0);
    assert_eq!(svc.stats.rows_written, 0);

    // chain_error: meta getter -> caught; token getter -> escapes (quirk); null prebuilt -> chain_error
    let deps_c = ServiceDeps {
        db: Box::new(TestDb::default()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        ..ServiceDeps::default()
    };
    let mut svc = make_service(cfg.clone(), deps_c);
    let mut hooks_meta = EvalBpHooks { mapper: None, prebuilt_meta_error: Some("chain boom"), prebuilt_token_error: None };
    let pre_m = obj(vec![("token", JsVal::str("0xtok"))]);
    let res = svc.evaluate_factor_bp_hooked(&pre_m, &JsVal::object(), &JsVal::object(), &mut hooks_meta).unwrap();
    assert_eq!(res.prop("reason"), JsVal::str("chain_error"));
    assert_eq!(svc.stats.errors, 1);

    let mut hooks_tok = EvalBpHooks { mapper: None, prebuilt_meta_error: None, prebuilt_token_error: Some("chain boom") };
    let err = svc.evaluate_factor_bp_hooked(&JsVal::object(), &JsVal::object(), &JsVal::object(), &mut hooks_tok).unwrap_err();
    assert_eq!(err.name, "Error");
    assert_eq!(err.message, "chain boom");
    assert_eq!(svc.stats.errors, 2);

    let mut hooks_none = EvalBpHooks::none();
    let res = svc.evaluate_factor_bp_hooked(&JsVal::Null, &JsVal::object(), &JsVal::object(), &mut hooks_none).unwrap();
    assert_eq!(res.prop("reason"), JsVal::str("chain_error"));
    assert_eq!(svc.stats.errors, 3);

    // non-ok prebuilt (missing snapshot) -> mapper_error (JS quirk)
    let d = ServiceDeps {
        db: Box::new(TestDb::default()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        ..ServiceDeps::default()
    };
    let mut svc = make_service(cfg.clone(), d);
    let non_ok = obj(vec![("ok", JsVal::Bool(false)), ("status", JsVal::str("insufficient_ticks")), ("anchorTickCount", JsVal::Number(3.0))]);
    let res = svc.evaluate_factor_bp(&non_ok, &JsVal::object(), &JsVal::object()).unwrap();
    assert_eq!(res.prop("status"), JsVal::str("fail"));
    assert_eq!(res.prop("reason"), JsVal::str("mapper_error"));
    assert_eq!(svc.stats.factor_answered, 1);
    assert_eq!(svc.stats.errors, 1);
    assert_eq!(svc.stats.analyzed, 0);
}

#[test]
fn service_participant_profile_hook() {
    let deps = ServiceDeps {
        db: Box::new(TestDb::default()),
        clock: Box::new(FixedClock::new(1760000000000.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: Some(vec![]),
        ..ServiceDeps::default()
    };
    let mut svc = make_service(obj(vec![("enabled", JsVal::Bool(true))]), deps);
    // empty top early-return shape (missing median/Pct/wallets keys)
    let empty = svc.participant_profile(&JsVal::array(vec![]));
    let keys: Vec<String> = match &empty { JsVal::Object(es) => es.iter().map(|(k, _)| k.clone()).collect(), _ => Vec::new() };
    assert_eq!(keys, vec!["version", "selected", "profiled"]);
    assert_eq!(empty.prop("version"), JsVal::str("PP1"));
    assert_eq!(empty.prop("selected"), JsVal::Number(0.0));
    assert_eq!(empty.prop("profiled"), JsVal::Number(0.0));
    assert_eq!(svc.stats.pp_aggregated, 0);
    assert_eq!(svc.stats.pp_errors, 0);

    // success path with fake profile rows
    struct PpDb;
    impl DbClient for PpDb {
        fn query_arb_bot_page(&mut self, _: Option<&str>, _: usize) -> Result<Vec<JsVal>, String> { Ok(vec![]) }
        fn query_participant_profiles(&mut self, batch: &[String]) -> Result<Vec<JsVal>, String> {
            Ok(batch
                .iter()
                .map(|w| {
                    obj(vec![
                        ("address", JsVal::String(w.clone())),
                        ("tags", JsVal::array(vec![JsVal::str("gmgn")])),
                        ("created_at_sec", JsVal::Number(1700000000.0)),
                        ("token_num", JsVal::Number(5.0)),
                        ("realized_profit", JsVal::Number(-10.0)),
                        ("winrate", JsVal::Number(0.5)),
                    ])
                })
                .collect())
        }
        fn insert_buy_point_analysis(&mut self, _: &JsVal) -> Result<(), String> { Ok(()) }
    }
    let deps2 = ServiceDeps {
        db: Box::new(PpDb),
        clock: Box::new(FixedClock::new(1760000000000.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: Some(vec![]),
        ..ServiceDeps::default()
    };
    let mut svc = make_service(obj(vec![("enabled", JsVal::Bool(true))]), deps2);
    let tick_rows = JsVal::array(vec![obj(vec![
        ("trade_type", JsVal::str("buy")),
        ("sender_address", JsVal::str("0xaa")),
        ("bnb_amount", JsVal::Number(0.1)),
    ])]);
    let seg = svc.participant_profile(&tick_rows);
    assert_eq!(seg.prop("version"), JsVal::str("PP1"));
    assert_eq!(seg.prop("selected"), JsVal::Number(1.0));
    assert_eq!(seg.prop("profiled"), JsVal::Number(1.0));
    assert_eq!(seg.prop("botTagPct"), JsVal::Number(100.0));
    assert_eq!(svc.stats.pp_aggregated, 1);

    // error path: fail-open segment {version, error}, stats ppErrors++
    struct PpErrDb;
    impl DbClient for PpErrDb {
        fn query_arb_bot_page(&mut self, _: Option<&str>, _: usize) -> Result<Vec<JsVal>, String> { Ok(vec![]) }
        fn query_participant_profiles(&mut self, _: &[String]) -> Result<Vec<JsVal>, String> { Err("profiles down".into()) }
        fn insert_buy_point_analysis(&mut self, _: &JsVal) -> Result<(), String> { Ok(()) }
    }
    let deps3 = ServiceDeps {
        db: Box::new(PpErrDb),
        clock: Box::new(FixedClock::new(1760000000000.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: Some(vec![]),
        ..ServiceDeps::default()
    };
    let mut svc = make_service(obj(vec![("enabled", JsVal::Bool(true))]), deps3);
    let err_seg = svc.participant_profile(&tick_rows);
    assert_eq!(err_seg.prop("version"), JsVal::str("PP1"));
    assert_eq!(err_seg.prop("error"), JsVal::str("profiles down"));
    assert_eq!(svc.stats.pp_errors, 1);
    assert_eq!(svc.stats.pp_aggregated, 0);
}

#[test]
fn gate_layer_bp_contract_and_invariants() {
    assert_eq!(GATE_LAYER_VERSION, "GL2");
    assert_eq!(DEFAULT_BP_PASS_LEVELS, ["good", "neutral"]);

    // resolve/usage
    let act = resolve_activation_val(&obj(vec![("buyPoint", JsVal::str("stuffingOnly"))]));
    assert_eq!(act.prop("bp"), JsVal::str("stuffingOnly"));
    assert_eq!(act.prop("fp"), JsVal::str("all"));
    let usage = gate_usage_val(&act);
    assert_eq!(usage.prop("bp"), JsVal::Bool(true));
    assert_eq!(usage.prop("tpa"), JsVal::Bool(false));
    let skip_act = resolve_activation_val(&obj(vec![("buyPoint", JsVal::str("skip"))]));
    assert_eq!(gate_usage_val(&skip_act).prop("bp"), JsVal::Bool(false));

    // plan: prep fail still fpPass/reached, writeBpRow false
    let base_prep_ok = obj(vec![
        ("ok", JsVal::Bool(true)),
        ("token", JsVal::str("0xtok")),
        ("snapshot", JsVal::object()),
        ("pull", obj(vec![("anchorTickCount", JsVal::Number(12.0)), ("capped", JsVal::Bool(false))])),
        ("meta", JsVal::object()),
    ]);
    let fp_ok = obj(vec![
        ("status", JsVal::str("assessed")),
        ("pass", JsVal::Bool(true)),
        ("gates", JsVal::array(vec![obj(vec![
            ("category", JsVal::str("organized")),
            ("id", JsVal::str("fam_holding")),
            ("group", JsVal::str("fp")),
            ("source", JsVal::str("gate")),
            ("label", JsVal::str("fam")),
            ("value", JsVal::str("x")),
            ("line", JsVal::str("l")),
            ("hit", JsVal::Bool(false)),
            ("activated", JsVal::Bool(true)),
            ("blocked", JsVal::Bool(false)),
            ("code", JsVal::Null),
        ])])),
        ("rawHits", JsVal::array(vec![])),
        ("observe", JsVal::Null),
    ]);
    let af_ok = obj(vec![
        ("status", JsVal::str("assessed")),
        ("act", JsVal::str("mid")),
        ("sbw", JsVal::str("none")),
        ("path", JsVal::str("mid_full")),
        ("arm", JsVal::str("near_alive")),
        ("version", JsVal::str("AF3")),
        ("model", JsVal::str("factor@AF3")),
        ("trace", JsVal::object()),
    ]);
    let cheat_ok = obj(vec![
        ("status", JsVal::str("analyzed")),
        ("grade", JsVal::str("healthy")),
        ("reasons", JsVal::array(vec![])),
        ("levels", obj(vec![("stallBurstWave", JsVal::Null)])),
        ("model", JsVal::str("factor@CF1")),
    ]);
    let bp_pass_obj = obj(vec![
        ("status", JsVal::str("assessed")),
        ("assessment", obj(vec![("bucket", JsVal::str("neutral")), ("prob", JsVal::Null), ("rule", JsVal::str("gates_passed"))])),
        ("dimensions", JsVal::object()),
        ("anchors", obj(vec![("exactEqualBlockMaxWallets", JsVal::Number(2.0))])),
        ("model", JsVal::str("factor@BPF3")),
        ("usage", JsVal::Null),
    ]);
    let activation = obj(vec![
        ("fp", JsVal::str("all")),
        ("fpExempt", JsVal::array(vec![])),
        ("fpActiveArms", JsVal::array(vec![])),
        ("tpa", JsVal::str("skip")),
        ("af", JsVal::str("active")),
        ("cheat", JsVal::str("active")),
        ("cheatRuleset", JsVal::str("g23")),
        ("bp", JsVal::str("full")),
    ]);
    let decide_input = obj(vec![
        ("activation", activation.clone()),
        ("prep", base_prep_ok.clone()),
        ("fp", fp_ok.clone()),
        ("af", af_ok.clone()),
        ("cheat", cheat_ok.clone()),
        ("bp", bp_pass_obj.clone()),
    ]);
    let d = decide_gate_layer(&decide_input).unwrap();
    assert_eq!(d.prop("pass"), JsVal::Bool(true));
    assert_eq!(d.prop("primary"), JsVal::Null);
    assert_eq!(d.prop("writeBpRow"), JsVal::Bool(true));
    let gates = prop(&prop(&d.prop("sections"), "factorCheck"), "gates");
    // row triple invariant: pass === no blocked rows
    let rows = match &gates { JsVal::Array(a) => a.as_ref().clone(), _ => Vec::new() };
    assert_eq!(rows.len(), 4);
    assert_eq!(rows[3].prop("id"), JsVal::str("stuffing_gate"));
    assert_eq!(rows[3].prop("value"), JsVal::str("同块等额买入最大簇 2 钱包"));
    assert!(!rows.iter().any(|r| matches!(r.prop("blocked"), JsVal::Bool(true))));

    // prep fail: BP row hit=false/blocked=false, decision fail-closed primary bp_gate_insufficient_ticks
    let prep_few = obj(vec![
        ("ok", JsVal::Bool(false)),
        ("status", JsVal::str("insufficient_ticks")),
        ("anchorTickCount", JsVal::Number(3.0)),
    ]);
    let d_fail = decide_gate_layer(&obj(vec![
        ("activation", activation.clone()),
        ("prep", prep_few.clone()),
        ("fp", JsVal::Null),
        ("af", JsVal::Null),
        ("cheat", cheat_ok.clone()),
        ("bp", JsVal::Null),
    ]))
    .unwrap();
    assert_eq!(d_fail.prop("pass"), JsVal::Bool(false));
    assert_eq!(prop(&d_fail.prop("primary"), "code"), JsVal::str("bp_gate_insufficient_ticks"));
    assert_eq!(d_fail.prop("writeBpRow"), JsVal::Bool(false));
    assert_eq!(
        prop(&prop(&d_fail.prop("sections"), "buyPoint"), "status"),
        JsVal::str("insufficient_ticks")
    );
    let gates_fail = prop(&prop(&d_fail.prop("sections"), "factorCheck"), "gates");
    let rows_fail = match &gates_fail { JsVal::Array(a) => a.as_ref().clone(), _ => Vec::new() };
    let stuffing_fail = rows_fail.iter().find(|r| r.prop("id") == JsVal::str("stuffing_gate")).unwrap();
    assert_eq!(stuffing_fail.prop("hit"), JsVal::Bool(false));
    assert_eq!(stuffing_fail.prop("blocked"), JsVal::Bool(false));
    assert_eq!(stuffing_fail.prop("value"), JsVal::str("数据不足（锚窗 3 ticks）"));

    // afReject requires status==='assessed' (non-assessed path must not reject)
    let af_bad_status = obj(vec![
        ("status", JsVal::str("fail")),
        ("path", JsVal::str("reject_low")),
        ("act", JsVal::str("low")),
        ("sbw", JsVal::str("none")),
    ]);
    let d_af = decide_gate_layer(&obj(vec![
        ("activation", activation.clone()),
        ("prep", base_prep_ok.clone()),
        ("fp", fp_ok.clone()),
        ("af", af_bad_status),
        ("cheat", cheat_ok.clone()),
        ("bp", bp_pass_obj.clone()),
    ]))
    .unwrap();
    assert_eq!(d_af.prop("pass"), JsVal::Bool(true));
    // proper reject_low status assessed rejects
    let af_rej = obj(vec![
        ("status", JsVal::str("assessed")),
        ("path", JsVal::str("reject_low")),
        ("act", JsVal::str("low")),
        ("sbw", JsVal::str("none")),
        ("arm", JsVal::str("x")),
        ("version", JsVal::str("AF3")),
        ("model", JsVal::str("factor@AF3")),
        ("trace", JsVal::object()),
    ]);
    let d_af_rej = decide_gate_layer(&obj(vec![
        ("activation", activation.clone()),
        ("prep", base_prep_ok.clone()),
        ("fp", fp_ok.clone()),
        ("af", af_rej),
        ("cheat", cheat_ok.clone()),
        ("bp", bp_pass_obj.clone()),
    ]))
    .unwrap();
    assert_eq!(d_af_rej.prop("pass"), JsVal::Bool(false));
    assert_eq!(prop(&d_af_rej.prop("primary"), "code"), JsVal::str("act_front_low"));
    // burst_exempt skips cheat, sets t189SbwBurst true and passes
    let af_skip = obj(vec![
        ("status", JsVal::str("assessed")),
        ("path", JsVal::str("burst_exempt")),
        ("act", JsVal::str("low")),
        ("sbw", JsVal::str("burst")),
        ("version", JsVal::str("AF3")),
        ("model", JsVal::str("factor@AF3")),
        ("trace", JsVal::object()),
    ]);
    let d_skip = decide_gate_layer(&obj(vec![
        ("activation", activation.clone()),
        ("prep", base_prep_ok.clone()),
        ("fp", fp_ok.clone()),
        ("af", af_skip),
        ("cheat", cheat_ok.clone()),
        ("bp", bp_pass_obj.clone()),
    ]))
    .unwrap();
    assert_eq!(d_skip.prop("pass"), JsVal::Bool(true));
    assert_eq!(d_skip.prop("skipCheat"), JsVal::Bool(true));
    assert_eq!(d_skip.prop("t189SbwBurst"), JsVal::Bool(true));
    assert_eq!(
        prop(&prop(&d_skip.prop("sections"), "cheatCheck"), "status"),
        JsVal::str("skipped_by_act_front")
    );

    // stuffingEqWallets: top-level number preferred over anchors; NaN is typeof number
    assert_eq!(stuffing_eq_wallets(&obj(vec![
        ("stuffingEqWallets", JsVal::Number(3.0)),
        ("anchors", obj(vec![("exactEqualBlockMaxWallets", JsVal::Number(9.0))])),
    ])), JsVal::Number(3.0));
    assert_eq!(stuffing_eq_wallets(&obj(vec![("anchors", obj(vec![("exactEqualBlockMaxWallets", JsVal::Number(9.0))]))])), JsVal::Number(9.0));
    assert_eq!(stuffing_eq_wallets(&obj(vec![("anchors", obj(vec![("exactEqualBlockMaxWallets", JsVal::str("9"))]))])), JsVal::Null);
    assert!(matches!(stuffing_eq_wallets(&obj(vec![
        ("stuffingEqWallets", JsVal::Number(f64::NAN)),
        ("anchors", obj(vec![("exactEqualBlockMaxWallets", JsVal::Number(9.0))])),
    ])), JsVal::Number(n) if n.is_nan()));

    // summarize / section
    let s = summarize_gate_layer(&gates, &JsVal::Null);
    assert_eq!(s.prop("total"), JsVal::Number(4.0));
    assert_eq!(s.prop("activated"), JsVal::Number(4.0));
    assert_eq!(s.prop("hit"), JsVal::Number(0.0));
    assert_eq!(s.prop("blocked"), JsVal::Number(0.0));
    assert_eq!(s.prop("valueGates"), JsVal::Number(0.0));
    let section = build_gate_layer_section(&obj(vec![
        ("activation", activation.clone()),
        ("prep", base_prep_ok.clone()),
        ("rows", gates.clone()),
        ("primary", JsVal::Null),
        ("pass", JsVal::Bool(true)),
        ("pointTypeInfo", obj(vec![
            ("type", JsVal::str("normal")),
            ("label", JsVal::str("正常")),
            ("version", JsVal::str("PT333")),
            ("policy", JsVal::object()),
        ])),
    ]));
    assert_eq!(section.prop("v"), JsVal::str("GL2"));
    assert_eq!(section.prop("pass"), JsVal::Bool(true));
    assert_eq!(prop(&section.prop("pointType"), "type"), JsVal::str("normal"));
    assert_eq!(prop(&section.prop("snapshot"), "anchorTickCount"), JsVal::Number(12.0));

    // registry policy distribution (29 entries; 25 stuffingOnly / 3 full / 1 skip)
    let reg = registry_policies();
    let arr = match &reg { JsVal::Array(a) => a.as_ref().clone(), _ => Vec::new() };
    assert_eq!(arr.len(), 29);
    let mut counts = std::collections::BTreeMap::new();
    for t in arr.iter() {
        let bp = match prop(&t, "activation").prop("bp") {
            JsVal::String(s) => s,
            _ => "?".to_string(),
        };
        *counts.entry(bp).or_insert(0) += 1;
    }
    assert_eq!(counts.get("stuffingOnly"), Some(&25));
    assert_eq!(counts.get("full"), Some(&3));
    assert_eq!(counts.get("skip"), Some(&1));
    // point_types registry itself matches (skip quiet_hold_low_turnover)
    let types = point_types();
    assert_eq!(types.len(), 29);
    let quiet = resolve_gate_activation(&types.iter().find(|t| t.id == "quiet_hold_low_turnover").unwrap().policy);
    assert_eq!(quiet.bp, "skip");
}

#[test]
fn production_redlines_and_export_metadata() {
    let src_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../src");
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../src");
    let mut files: Vec<PathBuf> = Vec::new();
    let bp_dir = root.join("crates/richer-analysis/src/buy_point");
    // actual repo path is rust/crates/richer-analysis/src
    let _ = src_dir;
    let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src");
    for name in [
        "primitives.rs", "snapshot.rs", "mapper.rs", "responder.rs", "judges.rs",
        "participant_profile.rs", "gate_layer.rs", "service.rs", "mod.rs",
    ] {
        files.push(base.join("buy_point").join(name));
    }
    for name in ["constants.rs", "mod.rs", "model.rs", "wallets.rs", "activity.rs"] {
        files.push(base.join("cheat_snapshot").join(name));
    }
    files.push(base.join("v8_sort.rs"));
    let forbidden = [
        "unwrap(", "expect(", "panic!", "unreachable!", "todo!", "unimplemented!",
        "unsafe", "SystemTime", "std::time", ".round()", "Date.now",
    ];
    for f in files {
        let text = fs::read_to_string(&f).unwrap_or_else(|e| panic!("read {:?}: {e}", f));
        for token in forbidden {
            assert!(
                !text.contains(token),
                "forbidden token {:?} found in {:?}",
                token,
                f
            );
        }
    }
    let _ = bp_dir;
    // service defaults / version export metadata
    let defs = defaults_jsval();
    let keys: Vec<String> = match &defs { JsVal::Object(es) => es.iter().map(|(k, _)| k.clone()).collect(), _ => Vec::new() };
    assert_eq!(keys, ["timeoutMs", "settleDelayMs", "minTicks", "failCooldownMs", "pullLimit", "headLimit", "gateAwaitMs", "settleFlushMs"]);
    assert!(!CHIP_GATE_ENABLED);
    assert_eq!(point_types().len(), 29);
}


// ───────────────────────── B2 deferred writes / N8 trace / B3 judge seam ─────────────────────────

struct SharedDbState {
    inserts: usize,
    insert_err: Option<String>,
    insert_rows: Vec<JsVal>,
}
#[derive(Clone)]
struct SharedDb(std::sync::Arc<std::sync::Mutex<SharedDbState>>);
impl SharedDb {
    fn new() -> Self {
        Self(std::sync::Arc::new(std::sync::Mutex::new(SharedDbState {
            inserts: 0,
            insert_err: None,
            insert_rows: Vec::new(),
        })))
    }
}
impl DbClient for SharedDb {
    fn query_arb_bot_page(&mut self, _: Option<&str>, _: usize) -> Result<Vec<JsVal>, String> {
        Ok(vec![])
    }
    fn query_participant_profiles(&mut self, _: &[String]) -> Result<Vec<JsVal>, String> {
        Ok(vec![])
    }
    fn insert_buy_point_analysis(&mut self, row: &JsVal) -> Result<(), String> {
        let mut st = self.0.lock().unwrap();
        st.inserts += 1;
        st.insert_rows.push(row.clone());
        if let Some(e) = &st.insert_err {
            Err(e.clone())
        } else {
            Ok(())
        }
    }
}

#[derive(Clone)]
struct SharedLogger(std::rc::Rc<std::cell::RefCell<Vec<(String, String)>>>);
impl SharedLogger {
    fn new() -> Self {
        Self(std::rc::Rc::new(std::cell::RefCell::new(Vec::new())))
    }
    fn logs(&self) -> Vec<(String, String)> {
        self.0.borrow().clone()
    }
}
impl Logger for SharedLogger {
    fn log(&mut self, level: &str, message: &str) {
        self.0
            .borrow_mut()
            .push((level.to_string(), message.to_string()));
    }
}

struct TraceRecorder(std::rc::Rc<std::cell::RefCell<Vec<(String, String, f64)>>>);
impl LatencyTracer for TraceRecorder {
    fn mark_active(&mut self, token: &str, name: &str, at_ms: f64) {
        self.0
            .borrow_mut()
            .push((token.to_string(), name.to_string(), at_ms));
    }
}

fn minimal_prebuilt_with_pull_rows(rows: JsVal) -> JsVal {
    obj(vec![
        ("token", JsVal::str("0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd")),
        ("meta", obj(vec![("platform", JsVal::str("flap"))])),
        (
            "pull",
            obj(vec![
                ("anchorTickCount", JsVal::Number(8.0)),
                ("capped", JsVal::Bool(false)),
                ("watermark", JsVal::Null),
                ("quoteToken", JsVal::Null),
                ("rows", rows),
            ]),
        ),
        ("snapshot", obj(vec![("buyDerived", JsVal::object())])),
    ])
}

fn deferred_cfg() -> JsVal {
    obj(vec![
        ("enabled", JsVal::Bool(true)),
        ("minTicks", JsVal::Number(2.0)),
        ("factorCheck", obj(vec![("enabled", JsVal::Bool(true))])),
    ])
}

fn deferred_pre() -> JsVal {
    eval_prebuilt(match prop(&rows_fixture("service_prepare_gate_layer.json"), "pullSpec") {
        ps => prop(&ps, "rows"),
    })
}

fn defer_opts() -> JsVal {
    obj(vec![
        ("writeRow", JsVal::Bool(true)),
        ("deferWriteRow", JsVal::Bool(true)),
    ])
}

#[test]
fn service_deferred_write_queue_semantics() {
    let cfg = deferred_cfg();
    let pre = deferred_pre();
    let d_opts = defer_opts();

    // explicit QueuedDeferredWriter: deterministic no-background queue semantics
    let db = SharedDb::new();
    let logger = SharedLogger::new();
    let deps = ServiceDeps {
        db: Box::new(db.clone()),
        clock: Box::new(FixedClock::new(1760000000000.0)),
        logger: Box::new(logger.clone()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        deferred_writer: Some(Box::new(QueuedDeferredWriter::default())),
        ..ServiceDeps::default()
    };
    let mut svc = make_service(cfg.clone(), deps);
    let res = svc.evaluate_factor_bp(&pre, &JsVal::object(), &d_opts).unwrap();
    assert_eq!(res.prop("status"), JsVal::str("assessed"));
    assert_eq!(svc.stats.analyzed, 1);
    assert_eq!(svc.stats.rows_written, 0);
    assert_eq!(svc.stats.write_failed, 0);
    assert_eq!(svc.pending_deferred_writes(), 1);
    assert_eq!(db.0.lock().unwrap().inserts, 0);
    assert_eq!(svc.poll_deferred_writes(), 0);
    assert_eq!(svc.stats.rows_written, 0);
    assert_eq!(svc.flush_deferred_writes(), 1);
    assert_eq!(svc.stats.rows_written, 1);
    assert_eq!(svc.stats.write_failed, 0);
    assert_eq!(svc.pending_deferred_writes(), 0);
    assert_eq!(db.0.lock().unwrap().inserts, 1);
    assert!(logger.logs().is_empty());
    assert_eq!(svc.flush_deferred_writes(), 0);
    assert_eq!(db.0.lock().unwrap().inserts, 1);

    // failure: writeFailed + error log (same observability as sync), no retry
    db.0.lock().unwrap().insert_err = Some("defer insert fail".into());
    let res = svc.evaluate_factor_bp(&pre, &JsVal::object(), &d_opts).unwrap();
    assert_eq!(res.prop("status"), JsVal::str("assessed"));
    assert_eq!(svc.pending_deferred_writes(), 1);
    assert_eq!(svc.stats.write_failed, 0);
    assert_eq!(svc.flush_deferred_writes(), 1);
    assert_eq!(svc.stats.write_failed, 1);
    assert_eq!(svc.stats.rows_written, 1);
    assert_eq!(db.0.lock().unwrap().inserts, 2);
    let logs = logger.logs();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].0, "error");
    assert_eq!(
        logs[0].1,
        "落库失败（行丢，loud 留痕） | 0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd defer insert fail"
    );
    assert_eq!(svc.flush_deferred_writes(), 0);
    assert_eq!(db.0.lock().unwrap().inserts, 2);
    assert_eq!(svc.stats.write_failed, 1);

    // persist=false / writeRow=false -> no submit, no write, no persistSkipped
    let db2 = SharedDb::new();
    let mut cfg_no_persist_entries: Vec<(String, JsVal)> = Vec::new();
    spread_js_obj(&mut cfg_no_persist_entries, &cfg);
    cfg_no_persist_entries.push(("persist".to_string(), JsVal::Bool(false)));
    let cfg_no_persist = JsVal::object_from(cfg_no_persist_entries);
    let deps2 = ServiceDeps {
        db: Box::new(db2.clone()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(SharedLogger::new()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        deferred_writer: Some(Box::new(QueuedDeferredWriter::default())),
        ..ServiceDeps::default()
    };
    let mut svc2 = make_service(cfg_no_persist, deps2);
    svc2.evaluate_factor_bp(&pre, &JsVal::object(), &d_opts).unwrap();
    assert_eq!(svc2.pending_deferred_writes(), 0);
    assert_eq!(svc2.stats.persist_skipped, 0);
    assert_eq!(db2.0.lock().unwrap().inserts, 0);

    let deps3 = ServiceDeps {
        db: Box::new(SharedDb::new()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(SharedLogger::new()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        deferred_writer: Some(Box::new(QueuedDeferredWriter::default())),
        ..ServiceDeps::default()
    };
    let mut svc3 = make_service(cfg.clone(), deps3);
    svc3.evaluate_factor_bp(&pre, &JsVal::object(), &obj(vec![("writeRow", JsVal::Bool(false)), ("deferWriteRow", JsVal::Bool(true))])).unwrap();
    assert_eq!(svc3.pending_deferred_writes(), 0);
    assert_eq!(svc3.stats.rows_written, 0);

    // row-build TypeError in deferred path: same sync writeFailed+error log as JS _writeRow try/catch
    let string_rows = JsVal::array(vec![obj(vec![
        ("trade_type", JsVal::str("sell")),
        ("bnb_amount", JsVal::str("0.1")),
        ("token_amount", JsVal::Number(1.0)),
        ("price_bnb", JsVal::Number(1e-9)),
    ])]);
    let pre_bad = minimal_prebuilt_with_pull_rows(string_rows);
    let db4 = SharedDb::new();
    let logger4 = SharedLogger::new();
    let deps4 = ServiceDeps {
        db: Box::new(db4.clone()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(logger4.clone()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        deferred_writer: Some(Box::new(QueuedDeferredWriter::default())),
        ..ServiceDeps::default()
    };
    let mut svc4 = make_service(cfg.clone(), deps4);
    let res = svc4.evaluate_factor_bp(&pre_bad, &JsVal::object(), &d_opts).unwrap();
    assert_eq!(res.prop("status"), JsVal::str("assessed"));
    assert_eq!(svc4.pending_deferred_writes(), 0);
    assert_eq!(svc4.stats.write_failed, 1);
    assert_eq!(svc4.stats.rows_written, 0);
    assert_eq!(db4.0.lock().unwrap().inserts, 0);
    let l4 = logger4.logs();
    assert_eq!(l4.len(), 1);
    assert_eq!(l4[0].0, "error");
    assert!(l4[0].1.contains("sellBnb.toFixed is not a function"), "{}", l4[0].1);
}

// Immediate-completion executor model: submit puts a finished outcome directly in
// the poll queue; drain only handles jobs still running (there are none) and must
// not re-execute/duplicate completed results.
struct ImmediateWriter {
    done: std::rc::Rc<std::cell::RefCell<Vec<DeferredWriteOutcome>>>,
    polls: std::rc::Rc<std::cell::Cell<usize>>,
    drains: std::rc::Rc<std::cell::Cell<usize>>,
    fail: bool,
}
impl DeferredWriter for ImmediateWriter {
    fn submit(&mut self, job: DeferredWriteJob) {
        let out = if self.fail {
            DeferredWriteOutcome::Failed {
                token: job.token,
                message: "immediate fail".to_string(),
            }
        } else {
            DeferredWriteOutcome::Written {
                prompt_key: job.prompt_key,
                is_first: job.is_first,
                has_raw: job.has_raw,
            }
        };
        self.done.borrow_mut().push(out);
    }
    fn poll(&mut self) -> Vec<DeferredWriteOutcome> {
        self.polls.set(self.polls.get() + 1);
        self.done.borrow_mut().drain(..).collect()
    }
    fn pending(&self) -> usize {
        self.done.borrow().len()
    }
    fn drain(
        &mut self,
        _insert: &mut dyn FnMut(&JsVal) -> Result<(), String>,
    ) -> Vec<DeferredWriteOutcome> {
        self.drains.set(self.drains.get() + 1);
        Vec::new()
    }
}

struct JournalWriterState {
    jobs: Vec<DeferredWriteJob>,
    outcomes: Vec<DeferredWriteOutcome>,
    submitted: usize,
}
#[derive(Clone)]
struct JournalWriter(std::rc::Rc<std::cell::RefCell<JournalWriterState>>);
impl JournalWriter {
    fn new() -> Self {
        Self(std::rc::Rc::new(std::cell::RefCell::new(JournalWriterState {
            jobs: Vec::new(),
            outcomes: Vec::new(),
            submitted: 0,
        })))
    }
    fn complete_ok(&self) {
        let mut st = self.0.borrow_mut();
        if let Some(job) = st.jobs.pop() {
            st.outcomes.push(DeferredWriteOutcome::Written {
                prompt_key: job.prompt_key,
                is_first: job.is_first,
                has_raw: job.has_raw,
            });
        }
    }
    fn complete_err(&self, msg: &str) {
        let mut st = self.0.borrow_mut();
        if let Some(job) = st.jobs.pop() {
            st.outcomes.push(DeferredWriteOutcome::Failed {
                token: job.token,
                message: msg.to_string(),
            });
        }
    }
    fn pending(&self) -> usize {
        let st = self.0.borrow();
        st.jobs.len() + st.outcomes.len()
    }
}
impl DeferredWriter for JournalWriter {
    fn submit(&mut self, job: DeferredWriteJob) {
        let mut st = self.0.borrow_mut();
        st.submitted += 1;
        st.jobs.push(job);
    }
    fn poll(&mut self) -> Vec<DeferredWriteOutcome> {
        self.0.borrow_mut().outcomes.drain(..).collect()
    }
    fn pending(&self) -> usize {
        JournalWriter::pending(self)
    }
    fn drain(&mut self, insert: &mut dyn FnMut(&JsVal) -> Result<(), String>) -> Vec<DeferredWriteOutcome> {
        let jobs: Vec<DeferredWriteJob> = self.0.borrow_mut().jobs.drain(..).collect();
        let mut out = Vec::new();
        for job in jobs {
            match insert(&job.row) {
                Ok(()) => out.push(DeferredWriteOutcome::Written {
                    prompt_key: job.prompt_key,
                    is_first: job.is_first,
                    has_raw: job.has_raw,
                }),
                Err(message) => out.push(DeferredWriteOutcome::Failed {
                    token: job.token,
                    message,
                }),
            }
        }
        out
    }
}

#[test]
fn service_deferred_completed_unpolled_flush_shutdown_drop() {
    let cfg = deferred_cfg();
    let pre = deferred_pre();
    let d_opts = defer_opts();

    // Immediate-completion success: flush must poll completed outcomes before drain
    let done = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let polls = std::rc::Rc::new(std::cell::Cell::new(0));
    let drains = std::rc::Rc::new(std::cell::Cell::new(0));
    let deps = ServiceDeps {
        db: Box::new(SharedDb::new()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(SharedLogger::new()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        deferred_writer: Some(Box::new(ImmediateWriter {
            done: done.clone(),
            polls: polls.clone(),
            drains: drains.clone(),
            fail: false,
        })),
        ..ServiceDeps::default()
    };
    let mut svc = make_service(cfg.clone(), deps);
    svc.evaluate_factor_bp(&pre, &JsVal::object(), &d_opts).unwrap();
    assert_eq!(svc.stats.rows_written, 0);
    assert_eq!(svc.stats.analyzed, 1);
    assert_eq!(svc.pending_deferred_writes(), 1);
    assert_eq!(done.borrow().len(), 1);
    // flush without prior poll: poll first (1 outcome), drain (0), poll (0)
    assert_eq!(svc.flush_deferred_writes(), 1);
    assert_eq!(svc.stats.rows_written, 1);
    assert_eq!(svc.stats.write_failed, 0);
    assert_eq!(svc.pending_deferred_writes(), 0);
    assert!(polls.get() >= 1);
    assert!(drains.get() >= 1);
    assert_eq!(done.borrow().len(), 0);
    // shutdown collects completed-unpolled too, and is idempotent
    svc.evaluate_factor_bp(&pre, &JsVal::object(), &d_opts).unwrap();
    assert_eq!(svc.stats.rows_written, 1);
    svc.shutdown();
    assert_eq!(svc.stats.rows_written, 2);
    assert_eq!(svc.pending_deferred_writes(), 0);
    svc.shutdown();
    assert_eq!(svc.stats.rows_written, 2);
    assert_eq!(svc.flush_deferred_writes(), 0);

    // Immediate-completion failure: flush applies writeFailed + error log
    let logger_f = SharedLogger::new();
    let done_f = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let deps_f = ServiceDeps {
        db: Box::new(SharedDb::new()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(logger_f.clone()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        deferred_writer: Some(Box::new(ImmediateWriter {
            done: done_f.clone(),
            polls: std::rc::Rc::new(std::cell::Cell::new(0)),
            drains: std::rc::Rc::new(std::cell::Cell::new(0)),
            fail: true,
        })),
        ..ServiceDeps::default()
    };
    let mut svc_f = make_service(cfg.clone(), deps_f);
    svc_f.evaluate_factor_bp(&pre, &JsVal::object(), &d_opts).unwrap();
    assert_eq!(svc_f.stats.write_failed, 0);
    assert!(logger_f.logs().is_empty());
    assert_eq!(svc_f.flush_deferred_writes(), 1);
    assert_eq!(svc_f.stats.write_failed, 1);
    assert_eq!(svc_f.stats.rows_written, 0);
    let lf = logger_f.logs();
    assert_eq!(lf.len(), 1);
    assert_eq!(lf[0].0, "error");
    assert_eq!(
        lf[0].1,
        "落库失败（行丢，loud 留痕） | 0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd immediate fail"
    );
    assert_eq!(svc_f.flush_deferred_writes(), 0);
    assert_eq!(logger_f.logs().len(), 1);

    // Drop with completed-but-unpolled failure: must apply outcome/log during Drop
    let logger_d = SharedLogger::new();
    let done_d = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let polls_d = std::rc::Rc::new(std::cell::Cell::new(0));
    let deps_d = ServiceDeps {
        db: Box::new(SharedDb::new()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(logger_d.clone()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        deferred_writer: Some(Box::new(ImmediateWriter {
            done: done_d.clone(),
            polls: polls_d.clone(),
            drains: std::rc::Rc::new(std::cell::Cell::new(0)),
            fail: true,
        })),
        ..ServiceDeps::default()
    };
    {
        let mut svc_d = make_service(cfg.clone(), deps_d);
        svc_d.evaluate_factor_bp(&pre, &JsVal::object(), &d_opts).unwrap();
        assert_eq!(done_d.borrow().len(), 1);
        assert!(logger_d.logs().is_empty());
    }
    let ld = logger_d.logs();
    assert_eq!(ld.len(), 1);
    assert_eq!(ld[0].0, "error");
    assert!(ld[0].1.contains("immediate fail"), "{}", ld[0].1);
    assert!(polls_d.get() >= 1);
    assert_eq!(done_d.borrow().len(), 0);

    // Delayed-completion writer: complete after evaluate, flush/Drop collect once
    let writer = JournalWriter::new();
    let logger_j = SharedLogger::new();
    let deps_j = ServiceDeps {
        db: Box::new(SharedDb::new()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(logger_j.clone()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        deferred_writer: Some(Box::new(writer.clone())),
        ..ServiceDeps::default()
    };
    let mut svc_j = make_service(cfg.clone(), deps_j);
    svc_j.evaluate_factor_bp(&pre, &JsVal::object(), &d_opts).unwrap();
    assert_eq!(writer.0.borrow().submitted, 1);
    assert_eq!(svc_j.stats.rows_written, 0);
    writer.complete_ok();
    // completed-unpolled then flush applies
    assert_eq!(svc_j.flush_deferred_writes(), 1);
    assert_eq!(svc_j.stats.rows_written, 1);
    assert_eq!(svc_j.pending_deferred_writes(), 0);
    // delayed failure then Drop applies error log
    svc_j.evaluate_factor_bp(&pre, &JsVal::object(), &d_opts).unwrap();
    writer.complete_err("async boom");
    drop(svc_j);
    let lj = logger_j.logs();
    assert_eq!(lj.len(), 1);
    assert_eq!(lj[0].0, "error");
    assert_eq!(
        lj[0].1,
        "落库失败（行丢，loud 留痕） | 0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd async boom"
    );
}

struct GateDbState {
    inserts: usize,
    entered_tx: Option<std::sync::mpsc::Sender<()>>,
    release_rx: Option<std::sync::mpsc::Receiver<()>>,
    done_tx: Option<std::sync::mpsc::Sender<()>>,
}
#[derive(Clone)]
struct GateDb(std::sync::Arc<std::sync::Mutex<GateDbState>>);
impl DbClient for GateDb {
    fn query_arb_bot_page(&mut self, _: Option<&str>, _: usize) -> Result<Vec<JsVal>, String> {
        Ok(vec![])
    }
    fn query_participant_profiles(&mut self, _: &[String]) -> Result<Vec<JsVal>, String> {
        Ok(vec![])
    }
    fn insert_buy_point_analysis(&mut self, _row: &JsVal) -> Result<(), String> {
        let (entered_tx, release_rx, done_tx) = {
            let mut st = self.0.lock().unwrap();
            st.inserts += 1;
            (st.entered_tx.take(), st.release_rx.take(), st.done_tx.take())
        };
        if let Some(tx) = entered_tx {
            let _ = tx.send(());
        }
        if let Some(rx) = release_rx {
            let _ = rx.recv();
        }
        if let Some(tx) = done_tx {
            let _ = tx.send(());
        }
        Ok(())
    }
}

#[test]
fn service_deferred_default_threaded_writer_background() {
    let cfg = deferred_cfg();
    let pre = deferred_pre();
    let d_opts = defer_opts();

    // 1) default writer runs a real background worker; evaluate returns while insert blocks
    let (entered_tx, entered_rx) = std::sync::mpsc::channel::<()>();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();
    let gate = GateDb(std::sync::Arc::new(std::sync::Mutex::new(GateDbState {
        inserts: 0,
        entered_tx: Some(entered_tx),
        release_rx: Some(release_rx),
        done_tx: Some(done_tx),
    })));
    let deps = ServiceDeps {
        db: Box::new(gate.clone()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(SharedLogger::new()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        ..ServiceDeps::default()
    };
    let mut svc = make_service(cfg.clone(), deps);
    svc.evaluate_factor_bp(&pre, &JsVal::object(), &d_opts).unwrap();
    assert_eq!(svc.stats.rows_written, 0);
    assert_eq!(svc.stats.analyzed, 1);
    assert_eq!(svc.pending_deferred_writes(), 1);
    // background worker started the insert (evaluate already returned even though blocked)
    entered_rx
        .recv_timeout(std::time::Duration::from_secs(2))
        .expect("background worker should start insert");
    let _ = release_tx.send(());
    done_rx
        .recv_timeout(std::time::Duration::from_secs(2))
        .expect("background insert should finish");
    // flush waits/syncs and collects the completed outcome
    assert_eq!(svc.flush_deferred_writes(), 1);
    assert_eq!(svc.stats.rows_written, 1);
    assert_eq!(svc.stats.write_failed, 0);
    assert_eq!(svc.pending_deferred_writes(), 0);
    assert_eq!(gate.0.lock().unwrap().inserts, 1);
    // idempotent shutdown/flush/drop
    svc.shutdown();
    svc.shutdown();
    assert_eq!(svc.stats.rows_written, 1);
    assert_eq!(svc.flush_deferred_writes(), 0);
    assert_eq!(gate.0.lock().unwrap().inserts, 1);
    drop(svc);

    // 2) default writer failure path: flush collects failed outcome + error log
    let db2 = SharedDb::new();
    db2.0.lock().unwrap().insert_err = Some("threaded insert fail".into());
    let logger2 = SharedLogger::new();
    let deps2 = ServiceDeps {
        db: Box::new(db2.clone()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(logger2.clone()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        ..ServiceDeps::default()
    };
    let mut svc2 = make_service(cfg.clone(), deps2);
    svc2.evaluate_factor_bp(&pre, &JsVal::object(), &d_opts).unwrap();
    assert_eq!(svc2.pending_deferred_writes(), 1);
    assert_eq!(svc2.flush_deferred_writes(), 1);
    assert_eq!(svc2.stats.write_failed, 1);
    assert_eq!(svc2.stats.rows_written, 0);
    assert_eq!(svc2.pending_deferred_writes(), 0);
    assert_eq!(db2.0.lock().unwrap().inserts, 1);
    let l2 = logger2.logs();
    assert_eq!(l2.len(), 1);
    assert_eq!(l2[0].0, "error");
    assert!(l2[0].1.contains("threaded insert fail"), "{}", l2[0].1);
    assert_eq!(svc2.flush_deferred_writes(), 0);
    drop(svc2);

    // 3) default writer Drop (no explicit poll/flush): flush+sync+collect applies log/stats and joins
    let db3 = SharedDb::new();
    db3.0.lock().unwrap().insert_err = Some("drop insert fail".into());
    let logger3 = SharedLogger::new();
    let deps3 = ServiceDeps {
        db: Box::new(db3.clone()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(logger3.clone()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        ..ServiceDeps::default()
    };
    {
        let mut svc3 = make_service(cfg.clone(), deps3);
        svc3.evaluate_factor_bp(&pre, &JsVal::object(), &d_opts).unwrap();
        assert!(logger3.logs().is_empty());
    }
    assert_eq!(db3.0.lock().unwrap().inserts, 1);
    let l3 = logger3.logs();
    assert_eq!(l3.len(), 1);
    assert_eq!(l3[0].0, "error");
    assert!(l3[0].1.contains("drop insert fail"), "{}", l3[0].1);

    // 4) default writer Drop success path writes row exactly once
    let db4 = SharedDb::new();
    let deps4 = ServiceDeps {
        db: Box::new(db4.clone()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(SharedLogger::new()),
        arb_bot_wallets: Some(vec![]),
        factor_mode: true,
        ..ServiceDeps::default()
    };
    {
        let mut svc4 = make_service(cfg.clone(), deps4);
        svc4.evaluate_factor_bp(&pre, &JsVal::object(), &d_opts).unwrap();
    }
    assert_eq!(db4.0.lock().unwrap().inserts, 1);
}

#[test]
fn service_factor_prebuy_db_capped_direct_15_25() {
    struct TickDb {
        rows: Vec<JsVal>,
        tail_calls: usize,
        head_calls: usize,
    }
    impl DbClient for TickDb {
        fn query_arb_bot_page(&mut self, _: Option<&str>, _: usize) -> Result<Vec<JsVal>, String> {
            Ok(vec![])
        }
        fn query_participant_profiles(&mut self, _: &[String]) -> Result<Vec<JsVal>, String> {
            Ok(vec![])
        }
        fn insert_buy_point_analysis(&mut self, _: &JsVal) -> Result<(), String> {
            Ok(())
        }
        fn query_ticks_tail(
            &mut self,
            _token: &str,
            _anchor_iso: Option<&str>,
            limit: f64,
        ) -> Result<Vec<JsVal>, String> {
            self.tail_calls += 1;
            let mut rows = self.rows.clone();
            v8_sort_by(&mut rows, |a, b| {
                cmp_desc_num(prop(a, "block_number"), prop(b, "block_number"))
                    .then_with(|| cmp_desc_num(prop(a, "log_index"), prop(b, "log_index")))
            });
            rows.truncate(limit as usize);
            Ok(rows)
        }
        fn query_ticks_head(
            &mut self,
            _token: &str,
            _anchor_iso: Option<&str>,
            limit: f64,
        ) -> Result<Vec<JsVal>, String> {
            self.head_calls += 1;
            let mut rows = self.rows.clone();
            v8_sort_by(&mut rows, |a, b| {
                cmp_asc_num(prop(a, "block_number"), prop(b, "block_number"))
                    .then_with(|| cmp_asc_num(prop(a, "log_index"), prop(b, "log_index")))
            });
            rows.truncate(limit as usize);
            Ok(rows)
        }
        fn query_token_create_event(&mut self, _token: &str) -> Result<Option<JsVal>, String> {
            Ok(None)
        }
    }
    fn num_val(v: JsVal) -> f64 {
        match v {
            JsVal::Number(n) => n,
            _ => f64::NAN,
        }
    }
    fn cmp_asc_num(a: JsVal, b: JsVal) -> std::cmp::Ordering {
        num_val(a)
            .partial_cmp(&num_val(b))
            .unwrap_or(std::cmp::Ordering::Equal)
    }
    fn cmp_desc_num(a: JsVal, b: JsVal) -> std::cmp::Ordering {
        cmp_asc_num(b, a)
    }
    struct CapJudge {
        snapshots: std::rc::Rc<std::cell::RefCell<Vec<JsVal>>>,
    }
    impl FactorPreBuyJudge for CapJudge {
        fn judge(&mut self, snap: &JsVal, _opts: &JsVal) -> Result<JsVal, String> {
            self.snapshots.borrow_mut().push(snap.clone());
            Ok(obj(vec![("pass", JsVal::Bool(true))]))
        }
    }
    fn tick(i: usize) -> JsVal {
        obj(vec![
            ("block_time", JsVal::String(format!("2026-11-25T10:{:02}:{:02}.000Z", i / 60, i % 60))),
            ("block_number", JsVal::Number(100.0 + i as f64)),
            ("log_index", JsVal::Number(0.0)),
            ("tx_hash", JsVal::String(format!("0x{}", i))),
            ("trade_type", JsVal::str(if i % 2 == 0 { "buy" } else { "sell" })),
            ("bnb_amount", JsVal::Number(0.05 + (i % 3) as f64 * 0.01)),
            ("token_amount", JsVal::Number(1e6)),
            ("price_bnb", JsVal::Number(1e-9)),
            ("price_outlier", JsVal::Bool(false)),
            ("trader_address", JsVal::str("0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")),
            ("sender_address", JsVal::str("0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")),
            ("quote_token", JsVal::Null),
            ("token_address", JsVal::str("0xabababababababababababababababababababab")),
        ])
    }
    for n in [25usize, 15usize] {
        let snapshots = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
        let cfg = obj(vec![
            ("factorCheck", obj(vec![("enabled", JsVal::Bool(true))])),
            ("minTicks", JsVal::Number(2.0)),
            ("pullLimit", JsVal::Number(10.0)),
            ("headLimit", JsVal::Number(10.0)),
        ]);
        let deps = ServiceDeps {
            db: Box::new(TickDb {
                rows: (0..n).map(tick).collect(),
                tail_calls: 0,
                head_calls: 0,
            }),
            clock: Box::new(FixedClock::new(0.0)),
            logger: Box::new(SharedLogger::new()),
            arb_bot_wallets: Some(vec![]),
            prebuy_judge: Some(Box::new(CapJudge {
                snapshots: snapshots.clone(),
            })),
            ..ServiceDeps::default()
        };
        let mut svc = make_service(cfg, deps);
        let r = svc
            .evaluate_factor_pre_buy(
                &JsVal::str("0xabababababababababababababababababababab"),
                &JsVal::object(),
                &JsVal::object(),
                &JsVal::object(),
            )
            .unwrap();
        assert_eq!(r.prop("status"), JsVal::str("assessed"));
        let snaps = snapshots.borrow();
        assert_eq!(snaps.len(), 1);
        let snap = &snaps[0];
        assert_eq!(prop(snap, "capped"), JsVal::Bool(true));
        assert_eq!(prop(&prop(snap, "anchor"), "tickCount"), JsVal::Number(10.0));
        let ticks = prop(snap, "ticks");
        let len = match &ticks {
            JsVal::Array(a) => a.len(),
            _ => 0,
        };
        assert_eq!(len, if n == 25 { 20 } else { 15 });
        // strict ascending unique block order (head-only + reversed tail, overlap deduped)
        let blocks: Vec<f64> = match &ticks {
            JsVal::Array(a) => a
                .iter()
                .map(|t| match prop(t, "block") {
                    JsVal::Number(x) => x,
                    _ => f64::NAN,
                })
                .collect(),
            _ => Vec::new(),
        };
        let expect: Vec<f64> = if n == 25 {
            (0..10).chain(15..25).map(|i| 100.0 + i as f64).collect()
        } else {
            (0..15).map(|i| 100.0 + i as f64).collect()
        };
        assert_eq!(blocks, expect);
    }
}

#[test]
fn snapshot_infinity_accumulator_nan_reset_quirk() {
    let mk = |dt: f64, bn: f64, side: &str, bnb: f64, w: &str| {
        obj(vec![
            ("block_time", JsVal::String(format!("2026-11-03T10:{:02}:{:02}Z", (dt / 60.0) as i64, (dt as i64) % 60))),
            ("block_number", JsVal::Number(bn)),
            ("log_index", JsVal::Number(0.0)),
            ("tx_hash", JsVal::String(format!("0x{}", bn as i64))),
            ("trade_type", JsVal::str(side)),
            ("bnb_amount", JsVal::Number(bnb)),
            ("token_amount", JsVal::Number(1000.0)),
            ("price_bnb", JsVal::Number(1e-9)),
            ("price_outlier", JsVal::Bool(false)),
            ("trader_address", JsVal::str(w)),
            ("sender_address", JsVal::str(w)),
            ("quote_token", JsVal::Null),
        ])
    };
    let rows = JsVal::array(vec![
        mk(10.0, 1.0, "buy", f64::INFINITY, "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"),
        mk(11.0, 2.0, "sell", f64::NEG_INFINITY, "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"),
        mk(12.0, 3.0, "buy", 0.05, "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"),
        mk(40.0, 4.0, "buy", 0.1, "0xcccccccccccccccccccccccccccccccccccccccc"),
    ]);
    let snap = build_buy_point_snapshot(&rows, &JsVal::object(), &JsVal::object()).unwrap();
    let cd = prop(&snap, "cheatDerived");
    assert_eq!(prop(&cd, "nearPre10Wallets"), JsVal::Number(1.0));
}

#[test]
fn service_prepare_latency_trace_and_arbbot_case_dedupe() {
    // N8: latencyTrace.markActive at settleStartAt / settleDoneAt / prepareDoneAt
    let trace = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let rows8 = match prop(&rows_fixture("service_prepare_gate_layer.json"), "pullSpec") {
        ps => prop(&ps, "rows"),
    };
    let mem = obj(vec![
        ("rows", rows8.clone()),
        ("anchorTickCount", JsVal::Number(8.0)),
        ("capped", JsVal::Bool(false)),
    ]);
    let mut deps = ServiceDeps {
        db: Box::new(TestDb::default()),
        clock: Box::new(FixedClock::new(123456.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: Some(vec![]),
        latency_tracer: Some(Box::new(TraceRecorder(trace.clone()))),
        ..ServiceDeps::default()
    };
    deps.pull_ticks = Some(Box::new(TestPull { result: Ok(mem.clone()), calls: 0, last_anchor: None }));
    let mut svc = make_service(obj(vec![("enabled", JsVal::Bool(true))]), deps);
    let r = svc.prepare_gate_layer(&JsVal::str("0xAB"), &JsVal::object(), &JsVal::object(), &PrepareOpts::empty());
    assert_eq!(r.prop("ok"), JsVal::Bool(true));
    let marks = trace.borrow().clone();
    assert_eq!(
        marks.iter().map(|(_, n, _)| n.as_str()).collect::<Vec<_>>(),
        vec!["settleStartAt", "settleDoneAt", "prepareDoneAt"]
    );
    assert!(marks.iter().all(|(t, _, at)| t == "0xab" && *at == 123456.0));

    // invalid token: no trace marks; pullTicks absent: start+done only (no prepareDoneAt)
    let trace2 = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let deps2 = ServiceDeps {
        db: Box::new(TestDb::default()),
        clock: Box::new(FixedClock::new(7.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: Some(vec![]),
        latency_tracer: Some(Box::new(TraceRecorder(trace2.clone()))),
        ..ServiceDeps::default()
    };
    let mut svc2 = make_service(obj(vec![("enabled", JsVal::Bool(true))]), deps2);
    svc2.prepare_gate_layer(&JsVal::str(""), &JsVal::object(), &JsVal::object(), &PrepareOpts::empty());
    assert!(trace2.borrow().is_empty());
    svc2.prepare_gate_layer(&JsVal::str("0xab"), &JsVal::object(), &JsVal::object(), &PrepareOpts::empty());
    assert_eq!(
        trace2.borrow().iter().map(|(_, n, _)| n.as_str()).collect::<Vec<_>>(),
        vec!["settleStartAt", "settleDoneAt"]
    );

    // N6: injected arbBot set preserves case and dedupes (JS Set semantics)
    let mut deps3 = ServiceDeps {
        db: Box::new(TestDb::default()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: Some(vec!["0xAA".to_string(), "0xAA".to_string()]),
        ..ServiceDeps::default()
    };
    deps3.pull_ticks = Some(Box::new(TestPull {
        result: Ok(obj(vec![
            (
                "rows",
                JsVal::array(vec![
                    obj(vec![
                        ("block_time", JsVal::str("2026-11-03T10:00:00Z")),
                        ("block_number", JsVal::Number(1.0)),
                        ("log_index", JsVal::Number(0.0)),
                        ("trade_type", JsVal::str("buy")),
                        ("bnb_amount", JsVal::Number(0.1)),
                        ("token_amount", JsVal::Number(100.0)),
                        ("price_bnb", JsVal::Number(1e-9)),
                        ("sender_address", JsVal::str("0xaa")),
                        ("trader_address", JsVal::str("0xaa")),
                    ]),
                    obj(vec![
                        ("block_time", JsVal::str("2026-11-03T10:00:10Z")),
                        ("block_number", JsVal::Number(2.0)),
                        ("log_index", JsVal::Number(0.0)),
                        ("trade_type", JsVal::str("buy")),
                        ("bnb_amount", JsVal::Number(0.2)),
                        ("token_amount", JsVal::Number(200.0)),
                        ("price_bnb", JsVal::Number(1e-9)),
                        ("sender_address", JsVal::str("0xaa")),
                        ("trader_address", JsVal::str("0xaa")),
                    ]),
                ]),
            ),
            ("anchorTickCount", JsVal::Number(2.0)),
            ("capped", JsVal::Bool(false)),
        ])),
        calls: 0,
        last_anchor: None,
    }));
    let mut svc3 = make_service(
        obj(vec![("enabled", JsVal::Bool(true)), ("minTicks", JsVal::Number(2.0))]),
        deps3,
    );
    let r3 = svc3.prepare_gate_layer(&JsVal::str("0xab"), &JsVal::object(), &JsVal::object(), &PrepareOpts::empty());
    assert_eq!(r3.prop("ok"), JsVal::Bool(true));
    let bd = prop(&r3.prop("snapshot"), "buyDerived");
    // injected "0xAA" (preserved case) does not match lowercase wallet "0xaa"
    assert_eq!(bd.prop("arbBotHolderN"), JsVal::Number(0.0));
    assert_eq!(bd.prop("arbBotHoldCircPct"), JsVal::Number(0.0));
    // load_arb_bot_wallets keeps injected order/case/Set dedupe
    assert_eq!(svc3.load_arb_bot_wallets().unwrap(), vec!["0xAA".to_string()]);
}

#[test]
fn service_factor_prebuy_judge_injection_contract() {
    // missing judge is a loud wiring error (not a fail-open {status:'error'} result)
    let cfg = obj(vec![("factorCheck", obj(vec![("enabled", JsVal::Bool(true))]))]);
    let deps = ServiceDeps {
        db: Box::new(TestDb::default()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: Some(vec![]),
        ..ServiceDeps::default()
    };
    let mut svc = make_service(cfg.clone(), deps);
    let err = svc
        .evaluate_factor_pre_buy(
            &JsVal::str("0xab"),
            &JsVal::object(),
            &JsVal::object(),
            &JsVal::object(),
        )
        .unwrap_err();
    assert_eq!(err.name, "Error");
    assert_eq!(err.message, "factor_prebuy_judge_unavailable");
    assert_eq!(svc.stats.factor_noted, 0);
    assert_eq!(svc.stats.factor_errors, 0);

    // disabled / invalid token still short-circuit before judge availability
    let deps_dis = ServiceDeps {
        db: Box::new(TestDb::default()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: Some(vec![]),
        ..ServiceDeps::default()
    };
    let mut svc_dis = make_service(JsVal::object(), deps_dis);
    let r = svc_dis
        .evaluate_factor_pre_buy(&JsVal::str("0xab"), &JsVal::object(), &JsVal::object(), &JsVal::object())
        .unwrap();
    assert_eq!(r.prop("status"), JsVal::str("disabled"));
    let deps_inv = ServiceDeps {
        db: Box::new(TestDb::default()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: Some(vec![]),
        ..ServiceDeps::default()
    };
    let mut svc_inv = make_service(cfg, deps_inv);
    let r = svc_inv
        .evaluate_factor_pre_buy(&JsVal::str(""), &JsVal::object(), &JsVal::object(), &JsVal::object())
        .unwrap();
    assert_eq!(r.prop("reason"), JsVal::str("invalid_token"));

    // injected judge receives filtered opts + truthy pass semantics
    struct CapJudge {
        seen: std::rc::Rc<std::cell::RefCell<Vec<JsVal>>>,
        verdict: JsVal,
    }
    impl FactorPreBuyJudge for CapJudge {
        fn judge(&mut self, _snap: &JsVal, opts: &JsVal) -> Result<JsVal, String> {
            self.seen.borrow_mut().push(opts.clone());
            Ok(self.verdict.clone())
        }
    }
    let seen = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let cfg2 = obj(vec![("factorCheck", obj(vec![("enabled", JsVal::Bool(true))]))]);
    let deps_j = ServiceDeps {
        db: Box::new(TestDb::default()),
        clock: Box::new(FixedClock::new(0.0)),
        logger: Box::new(TestLogger::new()),
        arb_bot_wallets: Some(vec![]),
        prebuy_judge: Some(Box::new(CapJudge {
            seen: seen.clone(),
            verdict: obj(vec![("pass", JsVal::Number(1.0)), ("reason", JsVal::str("ok"))]),
        })),
        ..ServiceDeps::default()
    };
    let mut svc_j = make_service(cfg2, deps_j);
    let prebuilt = obj(vec![
        ("ok", JsVal::Bool(true)),
        ("snapshot", obj(vec![("tokenMeta", JsVal::object())])),
    ]);
    let opts = obj(vec![
        ("prebuilt", prebuilt),
        ("armClass", JsVal::str("cheat")),
        ("armExempt", JsVal::array(vec![JsVal::str("a")])),
        ("armAllow", JsVal::array(vec![])),
        ("pruneInactiveArms", JsVal::Bool(true)),
        ("trendFactors", obj(vec![("x", JsVal::Number(1.0))])),
        ("extra", JsVal::Number(9.0)),
    ]);
    let r = svc_j
        .evaluate_factor_pre_buy(&JsVal::str("0xAB"), &JsVal::object(), &JsVal::object(), &opts)
        .unwrap();
    assert_eq!(r.prop("status"), JsVal::str("assessed"));
    assert_eq!(svc_j.stats.factor_blocked, 0);
    let got = seen.borrow()[0].clone();
    let keys: Vec<String> = match &got {
        JsVal::Object(es) => es.iter().map(|(k, _)| k.clone()).collect(),
        _ => Vec::new(),
    };
    assert_eq!(keys, vec!["armClass", "armExempt", "pruneInactiveArms", "trendFactors"]);
    assert_eq!(got.prop("armClass"), JsVal::str("cheat"));
    assert_eq!(got.prop("extra"), JsVal::Undefined);
}
