//! M3 tpa-gate service/pure unit tests (zero DB/network; fake DB + injected clock).

mod support;

use std::cell::RefCell;
use std::rc::Rc;

use richer_analysis::jsutil::{decode_fixture, jval, prop};
use richer_analysis::tpa_gate::*;
use richer_analysis::tpa_io::*;
use richer_analysis::tpa_service::*;
use richer_strategy::JsVal;
use serde_json::{json, Value};
use support::fake_db::FakeDb;
use support::{SharedClock, SharedLogger, StubBuilder};
use richer_analysis::wallet::tpa_adapter::{RealWalletProfileBuilder, RealWalletScorer};

fn j(v: Value) -> JsVal {
    decode_fixture(&v).expect("decode_fixture")
}

fn make_svc(cfg: Value, clock: SharedClock, align: bool) -> (TpaGateService, SharedLogger, Rc<RefCell<Vec<support::BuilderCall>>>) {
    let logger = SharedLogger::new();
    let calls = Rc::new(RefCell::new(Vec::new()));
    let deps = TpaDeps {
        clock: Box::new(clock),
        logger: Box::new(logger.clone()),
        profile_builder: Box::new(StubBuilder { calls: calls.clone(), marker: false }),
        scorer: Box::new(RealWalletScorer::default()),
        align_classified_as_of: align,
        client_provider: Some(Box::new(richer_analysis::tpa_io::ZeroDbClientProvider)),
    };
    let svc = TpaGateService::new(&j(cfg), deps).expect("service new");
    (svc, logger, calls)
}

#[test]
fn tpa_gate_pure_core() {
    assert_eq!(resolve_tpa_lines(&j(json!({}))).unwrap(), DEFAULT_TPA_LINES);
    let l = resolve_tpa_lines(&j(json!({"lines": {"scoreThr": "3.5"}}))).unwrap();
    assert_eq!(l.score_thr, 3.5);
    assert_eq!(l.ratio_thr, 0.3);
    let err = resolve_tpa_lines(&j(json!({"lines": {"scoreThr": "x"}}))).unwrap_err();
    assert_eq!(err, "[TpaGate] tpaGate.lines.scoreThr 非法（=x，须有限数值）");

    // Legacy mode: score <= scoreThr hits; gmgnExempt overrides to pass (legacy_exempt).
    let base = |over: Value| {
        let mut inp = json!({
            "lines": {"scoreThr": 2, "ratioThr": 0.3},
            "score": 5, "ratio": 5, "ratioInfinite": false,
            "gmgnExempt": false, "holdersAnalyzed": 10,
            "topHoldersSummary": [], "zhuang": {},
            "conviction": null, "convictionLines": {"zhuangStrengthThr":65,"retailWillingnessThr":60,"convictionThr":60,"zhuangDumpLine":0.8}
        });
        if let Value::Object(m) = over {
            for (k, v) in m {
                inp[k] = v;
            }
        }
        inp
    };
    let out = evaluate_tpa_gate(&j(base(json!({"score": 2})))).unwrap();
    assert_eq!(out["status"], json!("assessed"));
    assert_eq!(out["hit"], json!(true));
    assert_eq!(out["code"], json!("low_score"));
    assert_eq!(out["model"], json!("legacy"));
    assert_eq!(out["gmgnExempt"], json!(0));

    let out = evaluate_tpa_gate(&j(base(json!({"score": 2.01})))).unwrap();
    assert_eq!(out["hit"], json!(false));
    assert_eq!(out["code"], Value::Null);

    let out = evaluate_tpa_gate(&j(base(json!({"ratio": 0.3})))).unwrap();
    assert_eq!(out["code"], json!("low_zhuang_ratio"));
    let out = evaluate_tpa_gate(&j(base(json!({"ratio": 0.1, "ratioInfinite": true})))).unwrap();
    assert_eq!(out["hit"], json!(false));

    let out = evaluate_tpa_gate(&j(base(json!({"score": 0.1, "gmgnExempt": 1})))).unwrap();
    assert_eq!(out["hit"], json!(false));
    assert_eq!(out["legacyHit"], json!(false));
    assert_eq!(out["legacyCode"], json!("gmgn_exempt"));
    assert_eq!(out["gmgnExempt"], json!(1));

    // Conviction mode: default model, conviction gate hit code; legacyHit retained for observation.
    let conv_input = base(json!({
        "score": 0.5,
        "conviction": {
            "available": true,
            "zhuang": {"top1HoldFrac": 1},
            "retail": {"willingness": 90},
            "zhuangStrength": 65, "retailWillingness": 90, "convictionScore": 90
        },
        "convictionLines": {"zhuangStrengthThr": 65, "retailWillingnessThr": 60, "convictionThr": 60, "zhuangDumpLine": 0.8}
    }));
    let out = evaluate_tpa_gate(&j(conv_input)).unwrap();
    assert_eq!(out["model"], json!("conviction-v1"));
    assert_eq!(out["hit"], json!(true));
    assert_eq!(out["code"], json!("weak_zhuang"));
    assert_eq!(out["legacyHit"], json!(true));
    assert_eq!(out["legacyCode"], json!("low_score"));

    // convictionEnabled false → legacy rollback even with conviction object present.
    let out = evaluate_tpa_gate(&j(base(json!({
        "score": 5,
        "conviction": {"available": true, "zhuang": {"top1HoldFrac": 0.1}, "retail": {"willingness": 0}, "zhuangStrength": 0, "convictionScore": 0},
        "convictionEnabled": false
    })))).unwrap();
    assert_eq!(out["model"], json!("legacy"));
    assert_eq!(out["hit"], json!(false));
    assert_eq!(out["convictionLines"], Value::Null);

    // Invalid convictionLines throws only when conviction enabled.
    let err = evaluate_tpa_gate(&j(base(json!({
        "conviction": {"available": true},
        "convictionLines": {"zhuangStrengthThr": "x"}
    }))))
    .unwrap_err();
    assert_eq!(err, "[TpaConviction] conviction.lines.zhuangStrengthThr 非法（=NaN，须有限数值 ≥0 ≤100）");
    let out = evaluate_tpa_gate(&j(base(json!({
        "conviction": {"available": true},
        "convictionEnabled": false,
        "convictionLines": {"zhuangStrengthThr": "x"}
    })))).unwrap();
    assert_eq!(out["model"], json!("legacy"));

    // buildTpaGateRow: 11 keys, five states, fmt functions.
    let row = build_tpa_gate_row(
        &j(json!("active")),
        &j(json!({
            "status": "assessed", "model": "conviction-v1", "hit": true, "code": "low_retail_willingness",
            "zhuangStrength": 69.7, "retailWillingness": 44.1, "convictionScore": 56.9, "holdersAnalyzed": 6,
            "conviction": {"available": true, "zhuang": {"top1HoldFrac": 1}, "retail": {"willingness": 44.1}},
            "lines": {"scoreThr": 2, "ratioThr": 0.3},
            "convictionLines": {"zhuangStrengthThr": 65, "retailWillingnessThr": 60, "convictionThr": 60, "zhuangDumpLine": 0.8}
        })),
    )
    .unwrap();
    assert_eq!(row.as_object().unwrap().len(), 11);
    assert_eq!(row["blocked"], json!(true));
    assert_eq!(row["value"], json!("庄强度 69.7 / 散户意愿 44.1 / 综合 56.9 / 最大持仓留存 1.00 / holders 6"));
    let row_skip = build_tpa_gate_row(&j(json!("skip")), &j(json!({"status":"assessed","hit":true,"model":"legacy","score":1,"ratio":0.1,"holdersAnalyzed":2}))).unwrap();
    assert_eq!(row_skip["blocked"], json!(false));
    assert_eq!(row_skip["activated"], json!(false));
    let row_ins = build_tpa_gate_row(&j(json!("active")), &j(json!({"status":"insufficient_data"}))).unwrap();
    assert_eq!(row_ins["value"], json!("数据不足（fail-open 放行）"));
    assert_eq!(row_ins["code"], json!("insufficient_data"));
    let row_null = build_tpa_gate_row(&j(json!("active")), &j(json!(null))).unwrap();
    assert_eq!(row_null["code"], Value::Null);
    // JS truthiness: `hit` is `!!(assessed && tpa.hit)` (hit:1 → true).
    let row_truthy = build_tpa_gate_row(
        &j(json!("active")),
        &j(json!({"status":"assessed","hit":1,"model":"legacy","score":1,"ratio":0.1,"holdersAnalyzed":2})),
    ).unwrap();
    assert_eq!(row_truthy["hit"], json!(true));
    assert_eq!(row_truthy["blocked"], json!(true));

    // Snapshot: null unless assessed; 34 keys when assessed.
    assert_eq!(build_tpa_factors_snapshot(&j(json!(null))), Value::Null);
    assert_eq!(build_tpa_factors_snapshot(&j(json!({"status":"fail"}))), Value::Null);
    let snap = build_tpa_factors_snapshot(&j(json!({
        "status": "assessed", "model": "conviction-v1", "score": 1.5, "ratio": 2.5, "ratioInfinite": false,
        "zhuangScore": 1, "retailScore": 2, "newWalletScore": 3, "neutralScore": 4, "minZR": 0.1, "gapZR": 0.2,
        "zhuangPct": 10, "newWalletPct": 20, "retailPct": 30, "neutralPct": 40, "zhuangHolderCount": 3,
        "walletHoldingPct": 5, "gmgnUserPct": 10, "gmgnExempt": 0, "durationMs": 12,
        "zhuangStrength": 70, "retailWillingness": 50, "convictionScore": 60,
        "conviction": {"available": true, "zhuang": {"top1HoldFrac": 0.9, "retention": 0.85, "top3BuyBnbSum": 1.2},
                       "retail": {"retention": 0.5, "holderCount": 3, "recentSellRatio": 0.25},
                       "walletHistory": {"available": true, "score": 2.5, "top3Score": 3.0, "holderCount": 4}},
        "walletHistory": {"available": true, "score": 2.5, "top3Score": 3.0, "holderCount": 4}
    })));
    let obj = snap.as_object().unwrap();
    assert_eq!(obj.len(), 34);
    assert_eq!(snap["TPAPre_tokenScore"], json!(1.5));
    assert_eq!(snap["TPAPre_convictionModel"], json!("conviction-v1"));
    assert_eq!(snap["TPAPre_zhuangStrength"], json!(70));
    assert_eq!(snap["TPAPre_top1HoldFrac"], json!(0.9));
    assert_eq!(snap["TPAPre_walletHistoryScore"], json!(2.5));
}

#[test]
fn tpa_gate_merge_config() {
    let d = merge_config(&j(json!({})));
    assert_eq!(d["profileLookbackDays"], json!(14));
    assert_eq!(d["walletProfileCacheTtlMs"], json!(600000));
    assert_eq!(d["maxHoldersToAnalyze"], json!(20));
    assert_eq!(d["lines"]["scoreThr"], json!(2));
    assert_eq!(d["gmgnFilter"]["enabled"], json!(false));
    assert_eq!(d["gmgnFilter"]["exemptPct"], json!(60));
    assert_eq!(d["conviction"]["enabled"], json!(true));
    assert_eq!(d["conviction"]["zhuangTopN"], json!(3));
    assert_eq!(d["liveTicksPreloadMinutes"], json!(0));
    assert_eq!(d["liveTicksPreloadMaxMinutes"], json!(1440));
    assert_eq!(d["liveTicksRetainHours"], Value::Null);

    // walletScore null preserved; partial merges with default params.
    let m = merge_config(&j(json!({"walletScore": null})));
    assert_eq!(m["walletScore"], Value::Null);
    let m = merge_config(&j(json!({"walletScore": {"enabled": true, "params": {"largeTradeBnb": 2}}})));
    assert_eq!(m["walletScore"]["enabled"], json!(true));
    assert_eq!(m["walletScore"]["params"]["largeTradeBnb"], json!(2));

    // conviction partial merges; lines nested does NOT deep merge except top-level lines partial?
    let m = merge_config(&j(json!({"conviction": {"zhuangTopN": 5, "lines": {"convictionThr": 70}}, "lines": {"scoreThr": 4}})));
    assert_eq!(m["conviction"]["zhuangTopN"], json!(5));
    assert_eq!(m["conviction"]["lines"]["zhuangStrengthThr"], json!(65));
    assert_eq!(m["conviction"]["lines"]["convictionThr"], json!(70));
    assert_eq!(m["lines"]["scoreThr"], json!(4));
    assert_eq!(m["lines"].as_object().unwrap().len(), 1); // top-level lines replaced wholesale

    let m = merge_config(&j(json!({"conviction": null, "gmgnFilter": null})));
    assert_eq!(m["conviction"]["enabled"], json!(false));
    assert_eq!(m["conviction"]["zhuangTopN"], json!(3));
    assert_eq!(m["gmgnFilter"]["enabled"], json!(false));
    assert_eq!(m["gmgnFilter"]["exemptPct"], json!(60));

    let m = merge_config(&j(json!({"gmgnFilter": {"enabled": true}})));
    assert_eq!(m["gmgnFilter"]["enabled"], json!(true));
    assert_eq!(m["gmgnFilter"]["exemptPct"], json!(60));
    assert_eq!(merge_config(&j(json!("x")))["profileLookbackDays"], json!(14));
}

#[test]
fn tpa_gate_service_memory() {
    let clock = SharedClock::new(&json!({"mode": "fixed", "value": 1000000}));
    let (mut svc, _logger, _calls) = make_svc(json!({"liveTicksRetainHours": 1}), clock.clone(), false);
    svc.init_wallet_ticks_buffer();
    let n = svc.set_wallet_ticks_index(&j(json!([
        {"token_address":"0xt1","sender_address":"0xw1","trader_address":null,"block_time":"2025-10-09T08:53:21.000Z","timestamp":3000000},
        {"token_address":"0xt1","sender_address":"0xw1","trader_address":null,"block_time":"2025-10-09T08:53:22.000Z","timestamp":5000000},
        {"token_address":"0xt2","sender_address":"0xw2","trader_address":null,"block_time":"2025-10-09T08:53:23.000Z","timestamp":3000000},
        {"token_address":"0xt2","sender_address":"0xw2","trader_address":null,"block_time":"2025-10-09T08:53:24.000Z","timestamp":5000000}
    ])));
    assert_eq!(n, 2);
    // trim at 6_000_000 with retain 1h → cutoff 2_400_000 removes one row per wallet (2 rows / 0 wallets).
    let tr = svc.trim_wallet_ticks_buffer(Some(7000000.0)).unwrap();
    assert_eq!(tr.rows, 2.0);
    assert_eq!(tr.wallets, 0.0);
    // Second trim idempotent.
    let tr2 = svc.trim_wallet_ticks_buffer(Some(7000000.0)).unwrap();
    assert_eq!(tr2.rows, 0.0);
    // Ingest into emptied post-trim buffer; token index also trimmed (both maps same rows).
    svc.destroy();
    assert_eq!(svc.trim_wallet_ticks_buffer(Some(7000000.0)), None); // not initialized after destroy

    // setWalletTicksIndex([]) clears; missing block_time warns.
    let (mut svc, logger2, _) = make_svc(json!({}), SharedClock::new(&json!({"mode":"fixed","value":1000000})), false);
    assert_eq!(svc.set_wallet_ticks_index(&j(json!(null))), 0);
    let n = svc.set_wallet_ticks_index(&j(json!([
        {"token_address":"0xt1","sender_address":"0xw1","timestamp":1000}
    ])));
    assert_eq!(n, 1);
    assert!(logger2.logs().iter().any(|l| l.as_str().unwrap_or("").contains("缺 block_time")));
    // Constructor validation messages.
    let logger = SharedLogger::new();
    let deps = || TpaDeps {
        clock: Box::new(SharedClock::new(&json!({"mode":"fixed","value":1000}))),
        logger: Box::new(logger.clone()),
        profile_builder: Box::new(StubBuilder { calls: Rc::new(RefCell::new(Vec::new())), marker: false }),
        scorer: Box::new(RealWalletScorer::default()),
        align_classified_as_of: false,
        client_provider: Some(Box::new(richer_analysis::tpa_io::ZeroDbClientProvider)),
    };
    let err = TpaGateService::new(&j(json!({"gmgnFilter": {"enabled": true, "exemptPct": 101}})), deps()).err().unwrap();
    assert!(err.contains("exemptPct"), "{}", err);
    let err = TpaGateService::new(&j(json!({"liveTicksRetainHours": 0})), deps()).err().unwrap();
    assert!(err.contains("liveTicksRetainHours"), "{}", err);
    let _ = logger;
}

#[test]
fn tpa_gate_evaluate_memory() {
    let clock = SharedClock::new(&json!({"mode": "fixed", "value": 1760000059000i64}));
    let (mut svc, _logger, _calls) = make_svc(json!({
        "profileLookbackDays": 14,
        "walletProfileCacheTtlMs": 600000,
        "maxHoldersToAnalyze": 20,
        "lines": {"scoreThr": 2, "ratioThr": 0.3},
        "conviction": {"enabled": false}
    }), clock.clone(), false);
    let profile = json!({
        "rawTotal": 5, "tokenCount": 5, "tickCount": 5, "totalBnb": 1, "buyCount": 5,
        "sellCount": 0, "badAction": false, "badBuyCount": 0, "badSellCount": 0, "badCount14d": 0
    });
    svc.wallet_profile_cache.insert(
        "0xaaaa111111111111111111111111111111111111".into(),
        (1760000059000.0, j(profile)),
    );
    svc.set_wallet_ticks_index(&j(json!([
        {"token_address":"0xt1","sender_address":"0xaaaa111111111111111111111111111111111111","trade_type":"buy","bnb_amount":0.1,"token_amount":100,"block_time":"2025-10-09T08:53:21.000Z","timestamp":1760000001000i64}
    ])));
    let fa = j(json!({
        "_walletNetTokens": {"$jsMap": [["0xaaaa111111111111111111111111111111111111", 1000]]},
        "_walletRoutedBuyBnb": [],
        "creatorAddress": null,
        "totalSupply": 10000,
        "totalBuyTokens": 1000,
        "totalSellTokens": 0
    }));
    let fa_view = FaStateView::from_jsval(&fa);
    let out = svc.evaluate_memory("0xt1", &fa_view, Some(1760000060000.0));
    assert_eq!(out["status"], json!("assessed"));
    assert_eq!(out["holdersAnalyzed"], json!(1));
    assert_eq!(out["topHoldersSummary"][0]["address"], json!("0xaaaa111111111111111111111111111111111111"));
    assert_eq!(out["topHoldersSummary"][0]["floatPct"], json!(100));
    assert_eq!(out["zhuangHolderCount"], json!(1));
    assert!(out["score"].as_f64().unwrap() > 0.0);
    assert_eq!(out["conviction"]["available"], json!(true));

    // Empty holders → insufficient_data fail-open.
    let empty_fa = FaStateView::from_jsval(&j(json!({"_walletNetTokens": [], "_walletRoutedBuyBnb": []})));
    let out = svc.evaluate_memory("0xt1", &empty_fa, None);
    assert_eq!(out["status"], json!("insufficient_data"));
    assert_eq!(out["reason"], json!("no_positive_holders"));

    // O-3: walletScore === null surfaces TypeError message as fail.
    let (mut svc2, _l2, _c2) = make_svc(json!({"walletScore": null}), SharedClock::new(&json!({"mode":"fixed","value":1000})), false);
    svc2.wallet_profile_cache.insert("0xw".into(), (1000.0, j(json!({"tokenCount": 1, "rawTotal": 1}))));
    let fa2 = FaStateView::from_jsval(&j(json!({"_walletNetTokens": {"$jsMap": [["0xw", 100]]}, "_walletRoutedBuyBnb": []})));
    let out = svc2.evaluate_memory("0xt", &fa2, Some(1000.0));
    assert_eq!(out["status"], json!("fail"));
    assert_eq!(out["reason"], json!("Cannot read properties of null (reading 'strategy')"));
}

#[test]
fn tpa_gate_pack_profile() {
    assert_eq!(richer_core::wallet_profile::HIGH_FREQ_THRESHOLD, 200usize);
    let built = j(json!({
        "rawTotal": 250, "tokenCount": 200, "tickCount": 33, "totalBnb": 4.5,
        "aggregatedTradeCount": 20, "avgBnb": 0.225, "buyCount": 17, "sellCount": 16,
        "largeTradeCount": 2, "effectiveTradeCount": 25, "effectiveTokenCount": 8,
        "buckets": {"total": 10, "dust": 3, "tiny": 2, "small": 1, "medium": 3, "big": 1},
        "dustRatio": 0.3, "lowRatio": 0.2, "lowTinyRatio": 0.1,
        "avgHoldSeconds": 123.4, "medianHoldSeconds": 99, "firstSeenMs": 1760000000000i64,
        "badAction": false, "badCount14d": 2, "badBuyCount": 1, "badSellCount": 1,
        "tier2CrashBlockSellCount": 1, "tier2CrashBlockSellBnb": 0.5,
        "earlyLargeBuyCount": 3, "crashLargeSellCount": 1
    }));
    let out = pack_profile_json(&built, Some(&j(json!("realtime")))).expect("pack");
    let obj = out.as_object().unwrap();
    // explicit runtime=null throws reading `source` (JS default param only for undefined).
    let err = TpaGateService::pack_profile_with_runtime(&built, &j(json!(null))).unwrap_err();
    assert_eq!(err, "Cannot read properties of null (reading 'source')");
    let undef = TpaGateService::pack_profile_with_runtime(&built, &j(json!({"$jsUndefined": true}))).unwrap();
    assert_eq!(jval(&undef)["source"], Value::Null);
    assert_eq!(obj.len(), 30);
    assert_eq!(out["tokenCount"], json!(200));
    assert_eq!(out["buckets"], Value::Null); // high-freq (>=200) zeroes buckets
    assert_eq!(out["dustRatio"], json!(0));
    assert_eq!(out["lowRatio"], json!(0));
    assert_eq!(out["lowTinyRatio"], json!(0));
    assert_eq!(out["source"], json!("realtime"));
    assert_eq!(out["dataThroughMs"], Value::Null);
    let mut built199 = built.clone();
    richer_analysis::jsutil::obj_set(&mut built199, "tokenCount", JsVal::Number(199.0));
    let out199 = pack_profile_json(&built199, None).expect("pack");
    assert_ne!(out199["buckets"], Value::Null);

    // normalizeTokenProfile
    assert_eq!(normalize_token_profile_json(&j(json!(null))), Value::Null);
    let norm_empty = normalize_token_profile_json(&j(json!({})));
    assert_eq!(norm_empty["category"], Value::Null);
    assert_eq!(norm_empty["violentCrashBlocks"], json!([]));
    let norm = normalize_token_profile_json(&j(json!({
        "category": "wash",
        "profile": {"flash_crash_period": {"peakTime": 1, "floorTime": 2}, "violent_crash_blocks": [10, 11]},
        "classified_at": "2026-12-24T00:00:03.000Z",
        "category_visible_at": "2026-12-24T00:00:04.000Z"
    })));
    assert_eq!(norm["category"], json!("wash"));
    assert_eq!(norm["violentCrashBlocks"], json!([10, 11]));
    assert_eq!(norm["classifiedAtMs"], json!(1798070403000i64));
    assert_eq!(norm["categoryVisibleAtMs"], json!(1798070404000i64));

    // _buildHoldingFactors
    let hold = build_holding_factors_json(&j(json!({"totalSupply": 3, "totalBuyTokens": 2})));
    assert_eq!(hold["TPAPre_walletHoldingPct"], json!(66.67));
    let hold0 = build_holding_factors_json(&j(json!({"totalSupply": 0, "totalBuyTokens": 100})));
    assert_eq!(hold0["TPAPre_walletHoldingPct"], Value::Null);

    // _gmgnShareStats
    let st = gmgn_share_stats_json(&j(json!({
        "_walletNetTokens": {"$jsMap": [["0xaa", 400], ["0xbb", 3600]]},
        "_walletRoutedBuyBnb": {"$jsMap": [["0xbb", 0.9]]}
    })));
    assert_eq!(st["nonGmgnCount"], json!(1));
    assert_eq!(st["gmgnUserPct"], json!(90));
    assert_eq!(gmgn_share_stats_json(&j(json!({"_walletNetTokens": {"$jsMap": []}}))), Value::Null);

    // _collectTopHolders (desc sort, positive only) and _isGmgnUser via stub
    let top = collect_top_holders_json(&j(json!({
        "_walletNetTokens": {"$jsMap": [["0xaa", 100], ["0xbb", 300], ["0xcc", -1], ["0xdd", 0]]}
    })), None, &j(json!(20)));
    assert_eq!(top[0]["address"], json!("0xbb"));
    assert_eq!(top[0]["net"], json!(300));
    assert_eq!(top[1]["address"], json!("0xaa"));
    assert_eq!(top.as_array().unwrap().len(), 2);

    // _computeFloatStats (sum only; JS concat quirk for strings tested via fixtures)
    let fs = compute_float_stats_json(&j(json!([{"net": 100}, {"net": 250.5}])));
    assert_eq!(fs, json!(350.5));
    assert_eq!(compute_float_stats_json(&j(json!([]))), json!(0));
}

#[test]
fn tpa_gate_limit_align() {
    // _alignClassifiedAsOf: visibleAt > asOf → null; equal keeps; fallback classifiedAtMs.
    let profiles = j(json!({"$jsMap": [
        ["0xt1", {"category": "wash", "categoryVisibleAtMs": 2000}],
        ["0xt2", {"category": "wash", "categoryVisibleAtMs": 1000}],
        ["0xt3", {"category": "wash", "classifiedAtMs": 1500}],
        ["0xt4", {"category": "wash", "classifiedAtMs": 500}],
        ["0xt5", {"category": "wash", "categoryVisibleAtMs": null, "classifiedAtMs": null}],
        ["0xt6", null]
    ]}));
    let out = align_token_profiles_json(&profiles, &j(json!(1000)));
    assert_eq!(out["0xt1"], Value::Null);
    assert_eq!(out["0xt2"]["category"], json!("wash"));
    assert_eq!(out["0xt3"], Value::Null);
    assert_eq!(out["0xt4"]["category"], json!("wash"));
    assert_eq!(out["0xt5"]["category"], json!("wash"));
    assert_eq!(out["0xt6"], Value::Null);

    // Wrapper _buildProfileFromTicks: align=false keeps future-visible profile; align=true nulls it.
    for (align, expect_null) in [(false, false), (true, true)] {
        let clock = SharedClock::new(&json!({"mode": "fixed", "value": 1000}));
        let (mut svc, _l, calls) = make_svc(json!({"profileLookbackDays": 14, "walletScore": {"enabled": true, "params": {"largeTradeBnb": 2}}}), clock, align);
        svc.token_profile_cache.insert(
            "0xt1".into(),
            j(json!({"category": "wash", "categoryVisibleAtMs": 2000})),
        );
        let ticks = j(json!([{"token_address": "0xt1"}, {"token_address": "0xt2"}]));
        let _ = svc.build_profile_from_ticks(&match &ticks { JsVal::Array(a) => a.as_slice(), _ => &[] }, 1000.0, true, None).unwrap();
        let c = calls.borrow();
        assert_eq!(c.len(), 1);
        let map = &c[0].token_profiles;
        assert_eq!(map.len(), 2);
        let p1 = map.iter().find(|(k, _)| k == "0xt1").map(|(_, v)| v.clone()).unwrap_or(JsVal::Null);
        if expect_null {
            assert_eq!(p1, JsVal::Null);
        } else {
            assert_eq!(prop(&p1, "category"), JsVal::str("wash"));
        }
        let p2 = map.iter().find(|(k, _)| k == "0xt2").map(|(_, v)| v.clone()).unwrap_or(JsVal::Null);
        assert_eq!(p2, JsVal::Null);
        assert_eq!(c[0].large_trade_bnb, 2.0);
        assert_eq!(c[0].as_of_ms, 1000.0);
    }
}

#[test]
fn tpa_gate_db_contracts() {
    // preloadRecentWalletTicks: latest-id query then lt('id', last) DESC pagination; max id tick not in buffer (JS quirk).
    let clock = SharedClock::new(&json!({"mode": "fixed", "value": 1760001000000i64}));
    let (mut svc, _l, _c) = make_svc(json!({"liveTicksPreloadMinutes": 10}), clock, false);
    assert!(svc.preload_recent_wallet_ticks(&mut FakeDb::new(&json!({"tables": {"wss_price_ticks": {"rows": []}}}))).is_err());
    svc.init_wallet_ticks_buffer();
    let mut db = FakeDb::new(&json!({"tables": {"wss_price_ticks": {"rows": [
        {"id": 5, "trader_address": "0xw5", "sender_address": "0xw5", "token_address": "0x7777777777777777777777777777777777777777", "bnb_amount": 0.1, "price_usd": 0.5, "trade_type": "buy", "block_time": "2025-10-09T09:09:00.000Z", "block_number": 5},
        {"id": 4, "trader_address": "0xw4", "sender_address": "0xw4", "token_address": "0x7777777777777777777777777777777777777777", "bnb_amount": 0.1, "price_usd": 0.5, "trade_type": "buy", "block_time": "2025-10-09T09:05:00.000Z", "block_number": 4},
        {"id": 3, "trader_address": "0xw3", "sender_address": "0xw3", "token_address": "0x7777777777777777777777777777777777777777", "bnb_amount": 0.1, "price_usd": 0.5, "trade_type": "buy", "block_time": "2025-10-09T08:55:00.000Z", "block_number": 3}
    ]}}}));
    let out = svc.preload_recent_wallet_ticks(&mut db).unwrap().unwrap();
    assert_eq!(out["rows"], json!(1));
    assert_eq!(out["pages"], json!(1));
    assert_eq!(db.query_count(), 2);
    let st = db.stats(Some(4));
    assert_eq!(st["queries"][0]["select"], json!("id"));
    assert_eq!(st["queries"][0]["limit"], json!(1));
    assert_eq!(st["queries"][1]["ops"][0]["m"], json!("lt"));
    assert_eq!(st["queries"][1]["ops"][0]["col"], json!("id"));
    assert_eq!(st["queries"][1]["ops"][0]["val"], json!(5));
    assert_eq!(st["queries"][1]["order"]["ascending"], json!(false));

    // MAX_PAGES shrink: generated stream of 1500 rows pages 2 → max id excluded (1499 rows).
    let clock = SharedClock::new(&json!({"mode": "fixed", "value": 1760001000000i64}));
    let (mut svc, _l, _c) = make_svc(json!({"liveTicksPreloadMinutes": 10, "liveTicksPreloadMaxMinutes": 1440}), clock, false);
    svc.init_wallet_ticks_buffer();
    let mut db = FakeDb::new(&json!({"tables": {"wss_price_ticks": {"generate": {"kind": "descStream", "count": 1500, "startId": 5000, "pageSize": 1000, "blockTimeStartMs": 1760000999000i64, "blockTimeStepMs": 100}}}}));
    let out = svc.preload_recent_wallet_ticks(&mut db).unwrap().unwrap();
    assert_eq!(out["rows"], json!(1499));
    assert_eq!(out["pages"], json!(2));

    // Errors propagate verbatim.
    let clock = SharedClock::new(&json!({"mode": "fixed", "value": 1760001000000i64}));
    let (mut svc, _l, _c) = make_svc(json!({"liveTicksPreloadMinutes": 10}), clock, false);
    svc.init_wallet_ticks_buffer();
    let mut db = FakeDb::new(&json!({"tables": {"wss_price_ticks": {"rows": []}}, "errors": [{"queryIndex": 1, "message": "boom-head"}]}));
    assert_eq!(svc.preload_recent_wallet_ticks(&mut db).unwrap_err(), "boom-head");

    // token_profiles chunk / preload / prewarm contract (empty cache + failure → null not written).
    let clock = SharedClock::new(&json!({"mode": "fixed", "value": 1000}));
    let (mut svc, _l, _c) = make_svc(json!({"walletProfileCacheTtlMs": 600000}), clock, false);
    let mut db = FakeDb::new(&json!({"tables": {"token_profiles": {"rows": [
        {"token_address": "0xt1", "category": "wash", "classified_at": "2025-10-09T08:53:21.000Z"}
    ]}}}));
    let chunk = svc.query_token_profile_chunk(&["0xt1".into(), "0xt2".into()], &mut db);
    assert_eq!(chunk.map(|m| m.len()), Some(1));
    let mut db_err = FakeDb::new(&json!({"tables": {"token_profiles": {"rows": []}}, "errors": [{"table": "token_profiles", "message": "boom"}]}));
    assert!(svc.query_token_profile_chunk(&["0xt1".into()], &mut db_err).is_none());

    let clock = SharedClock::new(&json!({"mode": "fixed", "value": 1000}));
    let (mut svc, _l, _c) = make_svc(json!({"walletProfileCacheTtlMs": 600000}), clock, false);
    let mut db = FakeDb::new(&json!({"tables": {"token_profiles": {"rows": [
        {"token_address": "0xt1", "category": "wash", "classified_at": "2025-10-09T08:53:21.000Z"}
    ]}}}));
    let cached = svc.preload_token_profiles(&["0xt1".into(), "0xt2".into()], &mut db);
    assert_eq!(cached, 2);
    assert_eq!(svc.token_profile_cache.get("0xt1").and_then(|v| { let c = prop(v, "category"); if let JsVal::String(s) = c { Some(s) } else { None } }), Some("wash".to_string()));
    assert_eq!(svc.token_profile_cache.get("0xt2"), Some(&JsVal::Null));
    // fetch failure writes null.
    let mut db_err = FakeDb::new(&json!({"tables": {"token_profiles": {"rows": []}}, "errors": [{"table": "token_profiles", "message": "boom"}]}));
    let map = svc.fetch_token_profiles(&["0xt3".into()], &mut db_err);
    assert_eq!(map.len(), 1);
    assert_eq!(map.get("0xt3"), Some(&JsVal::Null));

    // fetchWalletTicks / batch error throw.
    let mut db_err = FakeDb::new(&json!({"tables": {"wss_price_ticks": {"rows": []}}, "errors": [{"message": "boom"}]}));
    let err = svc
        .fetch_wallet_ticks(&mut db_err, "0xw", "2025-01-01T00:00:00.000Z", "2025-01-02T00:00:00.000Z")
        .expect_err("fetch_wallet_ticks must throw on page.error");
    assert_eq!(err, "fetchWalletTicks 失败 0xw: boom");
}

#[test]
fn tpa_gate_clock() {
    let clock = SharedClock::new(&json!({"mode": "seq", "values": [1000, 1250, 1500]}));
    let (mut svc, logger, _c) = make_svc(json!({}), clock.clone(), false);
    // initWalletTicksBuffer uses clock.now() = 1000; preload uses next values.
    svc.init_wallet_ticks_buffer();
    let r = svc.evaluate_memory("0xt", &FaStateView::default(), None);
    assert_eq!(r["status"], json!("insufficient_data"));
    assert_eq!(r["durationMs"], json!(250)); // init consumed 1000; t0=1250; as_of fallback=1500; duration=1500-1250
    let _ = &logger;

    // evaluate asOf missing/invalid falls back to clock; duration from clock diff.
    let clock = SharedClock::new(&json!({"mode": "seq", "values": [1000, 1400]}));
    let (mut svc, _l, _c) = make_svc(json!({}), clock, false);
    let r = svc.evaluate_memory("0xt", &FaStateView::default(), Some(f64::NAN));
    assert_eq!(r["durationMs"], json!(400));

    // preloadRecentWalletTicks uses clock for now and sinceIso; fixed clock deterministic.
    let clock = SharedClock::new(&json!({"mode": "fixed", "value": 1760001000000i64}));
    let (mut svc, _l, _c) = make_svc(json!({"liveTicksPreloadMinutes": 10}), clock, false);
    svc.init_wallet_ticks_buffer();
    let mut db = FakeDb::new(&json!({"tables": {"wss_price_ticks": {"rows": []}}}));
    let out = svc.preload_recent_wallet_ticks(&mut db).unwrap().unwrap();
    assert_eq!(out["sinceIso"], json!("2025-10-09T09:00:00.000Z"));
}

#[test]
fn token_profile_repo_default_pool_is_bounded_parallel() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Barrier;

    struct PoolRepo {
        active: AtomicUsize,
        max_active: AtomicUsize,
        calls: AtomicUsize,
        barrier: Barrier,
        workers: usize,
    }
    impl TokenProfileRepo for PoolRepo {
        fn query_token_profile_chunk(&self, batch: &[String]) -> Result<Vec<JsVal>, String> {
            let n = self.calls.fetch_add(1, Ordering::SeqCst) + 1;
            let cur = self.active.fetch_add(1, Ordering::SeqCst) + 1;
            self.max_active.fetch_max(cur, Ordering::SeqCst);
            if n <= self.workers {
                self.barrier.wait();
            }
            self.active.fetch_sub(1, Ordering::SeqCst);
            Ok(vec![JsVal::object_pairs([
                ("token_address", JsVal::String(batch[0].clone())),
            ])])
        }
    }

    let repo = PoolRepo {
        active: AtomicUsize::new(0),
        max_active: AtomicUsize::new(0),
        calls: AtomicUsize::new(0),
        barrier: Barrier::new(8),
        workers: 8,
    };
    let batches: Vec<Vec<String>> = (0..12)
        .map(|i| vec![format!("0xtok{}", i)])
        .collect();
    let out = repo.query_token_profile_chunks(&batches, 8);
    assert_eq!(out.len(), 12);
    for (i, r) in out.iter().enumerate() {
        let rows = r.as_ref().expect("chunk ok");
        assert_eq!(prop(&rows[0], "token_address"), JsVal::String(format!("0xtok{}", i)));
    }
    assert_eq!(repo.max_active.load(Ordering::SeqCst), 8);

    // preload_token_profiles itself drives the bounded pool (250 tokens → 3 chunks → maxActive 3).
    let toks250: Vec<String> = (0..250).map(|i| format!("0xtok{:03}", i)).collect();
    let (mut svc, _l, _c) = make_svc(json!({}), SharedClock::new(&json!({"mode":"fixed","value":0})), false);
    let db_spec = json!({"tables": {"token_profiles": {"rows": [
        {"token_address": "0xtok000", "category": "wash", "profile": {}, "classified_at": null, "category_visible_at": null}
    ]}}});
    let mut db = FakeDb::new(&db_spec);
    assert_eq!(svc.preload_token_profiles(&toks250, &mut db), 250);
    assert_eq!(db.stats(Some(4))["maxActive"], json!(3));
    assert_eq!(db.query_count(), 3);
}

#[test]
fn tpa_gate_evaluate_real_builder_and_scorer_end_to_end() {
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct CountingBuilder {
        inner: RealWalletProfileBuilder,
        calls: std::sync::Arc<AtomicUsize>,
    }
    impl WalletProfileBuilder for CountingBuilder {
        fn build_profile_from_ticks(
            &mut self,
            ticks: &[JsVal],
            token_profiles: &[(String, JsVal)],
            large_trade_bnb: f64,
            as_of_ms: f64,
        ) -> Result<JsVal, String> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.inner
                .build_profile_from_ticks(ticks, token_profiles, large_trade_bnb, as_of_ms)
        }
    }

    let calls = std::sync::Arc::new(AtomicUsize::new(0));
    let logger = SharedLogger::new();
    let clock = SharedClock::new(&json!({"mode": "fixed", "value": 1760000060000i64}));
    let deps = TpaDeps {
        clock: Box::new(clock.clone()),
        logger: Box::new(logger.clone()),
        profile_builder: Box::new(CountingBuilder {
            inner: RealWalletProfileBuilder,
            calls: calls.clone(),
        }),
        scorer: Box::new(RealWalletScorer::default()),
        align_classified_as_of: false,
        client_provider: Some(Box::new(richer_analysis::tpa_io::ZeroDbClientProvider)),
    };
    let cfg = j(json!({
        "profileLookbackDays": 14,
        "walletProfileCacheTtlMs": 600000,
        "maxHoldersToAnalyze": 20,
        "lines": {"scoreThr": 2, "ratioThr": 0.3},
        "walletScore": {"enabled": true, "strategy": "v1", "topN": 20, "topNMode": "all"},
        "conviction": {"enabled": false}
    }));
    let mut svc = TpaGateService::new(&cfg, deps).expect("svc");
    // Normalized token profile (classification meta) preset in cache.
    svc.token_profile_cache.insert(
        "0xt1".into(),
        j(json!({
            "category": null,
            "flashCrashPeriod": null,
            "violentCrashBlocks": [],
            "firstTickTime": 1760000000000i64,
            "classifiedAtMs": null,
            "categoryVisibleAtMs": null
        })),
    );
    let holder = "0xaaaa111111111111111111111111111111111111";
    svc.set_wallet_ticks_index(&j(json!([
        {"token_address":"0xt1","sender_address":holder,"trade_type":"buy","bnb_amount":0.5,"price_usd":0.5,"token_amount":100,"block_time":"2025-10-09T08:53:21.000Z","block_number":1},
        {"token_address":"0xt1","sender_address":holder,"trade_type":"buy","bnb_amount":1.0,"price_usd":0.6,"token_amount":200,"block_time":"2025-10-09T08:53:31.000Z","block_number":2},
        {"token_address":"0xt1","sender_address":holder,"trade_type":"sell","bnb_amount":0.2,"price_usd":0.6,"token_amount":50,"block_time":"2025-10-09T08:53:41.000Z","block_number":3}
    ])));
    let fa = j(json!({
        "_walletNetTokens": {"$jsMap": [[holder, 1250]]},
        "_walletRoutedBuyBnb": [],
        "totalSupply": 10000,
        "totalBuyTokens": 250,
        "totalSellTokens": 0
    }));
    let fa_view = FaStateView::from_jsval(&fa);
    let out = svc.evaluate_memory("0xt1", &fa_view, Some(1760000060000.0));
    assert_eq!(out["status"], json!("assessed"), "{}", out);
    assert_eq!(out["holdersAnalyzed"], json!(1));
    assert_eq!(calls.load(Ordering::SeqCst), 1, "real builder must run for uncached holder");
    let s = out["topHoldersSummary"][0]["score"].as_f64().expect("score");
    assert!(s > 0.25, "real scorer writes back score, got {}", s);
    assert!(out["score"].as_f64().unwrap_or(0.0) > 0.0);
    // Profile cached (packed realtime; no raw tick fields).
    assert!(svc.wallet_profile_cache.contains_key(holder));
    // Second evaluate within TTL hits `_walletProfileCache` and does not call builder again.
    let out2 = svc.evaluate_memory("0xt1", &fa_view, Some(1760000060000.0));
    assert_eq!(out2["status"], json!("assessed"));
    assert_eq!(calls.load(Ordering::SeqCst), 1, "cache hit must skip builder");
}

#[test]
fn tpa_gate_max_holders_slice_semantics() {
    // JS `slice(0, this._maxHolders)`: undefined → all; negative → from end; null/NaN → 0.
    let fa = FaStateView::from_jsval(&j(json!({
        "_walletNetTokens": {"$jsMap": [["0xa", 3], ["0xb", 2], ["0xc", 1]]},
        "_walletRoutedBuyBnb": []
    })));
    let cfg_undef = j(json!({"maxHoldersToAnalyze": {"$jsUndefined": true}}));
    let svc = TpaGateService::new(&cfg_undef, TpaDeps {
        clock: Box::new(SharedClock::new(&json!({"mode": "fixed", "value": 1000}))),
        logger: Box::new(SharedLogger::new()),
        profile_builder: Box::new(RealWalletProfileBuilder),
        scorer: Box::new(RealWalletScorer::default()),
        align_classified_as_of: false,
        client_provider: Some(Box::new(richer_analysis::tpa_io::ZeroDbClientProvider)),
    }).expect("svc");
    let top = svc.collect_top_holders(&fa);
    assert_eq!(top.len(), 3, "undefined maxHolders → all");
    let svc_neg = TpaGateService::new(&j(json!({"maxHoldersToAnalyze": -1})), TpaDeps::default()).expect("svc");
    let top = svc_neg.collect_top_holders(&fa);
    assert_eq!(top.len(), 2, "slice(0,-1) drops last");
    let svc_null = TpaGateService::new(&j(json!({"maxHoldersToAnalyze": null})), TpaDeps::default()).expect("svc");
    assert_eq!(svc_null.collect_top_holders(&fa).len(), 0, "null → 0");
}

#[test]
fn tpa_gate_evaluate_db_fallback_sources() {
    // evaluate_memory_with_sources: uncached holder + no preloaded tick index → DB TickStore +
    // TokenProfileRepo fallback (JS `_getClient()` DB branch).
    let holder = "0xaaaa111111111111111111111111111111111111";
    let mut db = FakeDb::new(&json!({"tables": {
        "wss_price_ticks": {"rows": [
            {"id": 1, "token_address": "0xt1", "sender_address": holder, "trader_address": null,
             "trade_type": "buy", "bnb_amount": 0.5, "price_usd": 0.5, "token_amount": 100,
             "block_time": "2025-10-09T08:53:21.000Z", "block_number": 1},
            {"id": 2, "token_address": "0xt1", "sender_address": holder, "trader_address": null,
             "trade_type": "buy", "bnb_amount": 1.0, "price_usd": 0.6, "token_amount": 200,
             "block_time": "2025-10-09T08:53:31.000Z", "block_number": 2}
        ]},
        "token_profiles": {"rows": [
            {"token_address": "0xt1", "category": null, "profile": {"first_tick_time": "2025-10-09T08:53:20.000Z"},
             "classified_at": null, "category_visible_at": null}
        ]}
    }}));
    let cfg = j(json!({
        "profileLookbackDays": 14,
        "walletProfileCacheTtlMs": 600000,
        "maxHoldersToAnalyze": 20,
        "lines": {"scoreThr": 2, "ratioThr": 0.3},
        "walletScore": {"enabled": true, "strategy": "v1", "topN": 20, "topNMode": "all"},
        "conviction": {"enabled": false}
    }));
    let deps = TpaDeps {
        clock: Box::new(SharedClock::new(&json!({"mode": "fixed", "value": 1760000060000i64}))),
        logger: Box::new(SharedLogger::new()),
        profile_builder: Box::new(RealWalletProfileBuilder),
        scorer: Box::new(RealWalletScorer::default()),
        align_classified_as_of: false,
        client_provider: Some(Box::new(richer_analysis::tpa_io::ZeroDbClientProvider)),
    };
    let mut svc = TpaGateService::new(&cfg, deps).expect("svc");
    let fa = j(json!({
        "_walletNetTokens": {"$jsMap": [[holder, 1000]]},
        "_walletRoutedBuyBnb": [],
        "totalSupply": 10000,
        "totalBuyTokens": 100,
        "totalSellTokens": 0
    }));
    let fa_view = FaStateView::from_jsval(&fa);
    let mut db_repo = FakeDb::new(&json!({"tables": {
        "token_profiles": {"rows": [
            {"token_address": "0xt1", "category": null, "profile": {"first_tick_time": "2025-10-09T08:53:20.000Z"},
             "classified_at": null, "category_visible_at": null}
        ]}
    }}));
    let out = svc.evaluate_memory_with_sources("0xt1", &fa_view, Some(1760000060000.0), Some(&mut db), Some(&mut db_repo));
    assert_eq!(out["status"], json!("assessed"), "{}", out);
    assert!(out["score"].as_f64().unwrap_or(0.0) > 0.0);
    assert!(svc.token_profile_cache.contains_key("0xt1"));
    assert!(svc.wallet_profile_cache.contains_key(holder));
}
