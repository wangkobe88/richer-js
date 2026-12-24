//! M3 tpa-conviction pure unit tests (zero DB / zero network / injected time).

use richer_analysis::jsutil::{decode_fixture, prop, to_num};
use richer_analysis::tpa_conviction::*;
use richer_strategy::JsVal;
use serde_json::{json, Value};

fn j(v: Value) -> JsVal {
    decode_fixture(&v).expect("decode_fixture")
}

fn approx(a: f64, b: f64) {
    assert!((a - b).abs() <= 1e-9 * a.abs().max(b.abs()).max(1.0), "got {} want {}", a, b);
}

#[test]
fn tpa_conviction_config_resolve() {
    let c = resolve_conviction_config(&j(json!({}))).unwrap();
    assert!(c.enabled);
    assert_eq!(c.zhuang_top_n, 3.0);
    assert_eq!(c.big_share_pct, 5.0);
    assert_eq!(c.retail_count_ref, 15.0);
    assert_eq!(c.top3_buy_bnb_ref, 2.0);
    assert_eq!(c.recent_window_sec, 30.0);
    assert_eq!(c.min_tick_bnb, 0.001);
    assert_eq!(c.lines, DEFAULT_CONVICTION_LINES);
    assert!(c.wallet_history.enabled);
    assert_eq!(c.wallet_history.exclude_categories, DEFAULT_EXCLUDE_CATEGORIES);

    // enabled !== false quirk: null / 0 keep enabled; explicit false disables.
    assert!(resolve_conviction_config(&j(json!({"enabled": null}))).unwrap().enabled);
    assert!(resolve_conviction_config(&j(json!({"enabled": 0}))).unwrap().enabled);
    let c2 = resolve_conviction_config(&j(json!({
        "enabled": false, "zhuangTopN": 5, "top3BuyBnbRef": 4,
        "lines": {"convictionThr": 70}
    })))
    .unwrap();
    assert!(!c2.enabled);
    assert_eq!(c2.zhuang_top_n, 5.0);
    assert_eq!(c2.top3_buy_bnb_ref, 4.0);
    assert_eq!(c2.lines.conviction_thr, 70.0);
    assert_eq!(c2.lines.zhuang_strength_thr, 65.0);

    let c3 = resolve_conviction_config(&j(json!({
        "walletHistory": {"enabled": null, "excludeCategories": ["x", "y"]}
    })))
    .unwrap();
    assert!(c3.wallet_history.enabled);
    assert_eq!(c3.wallet_history.exclude_categories, vec!["x", "y"]);

    let e = resolve_conviction_config(&j(json!({"zhuangTopN": 0}))).unwrap_err();
    assert_eq!(e, "[TpaConviction] conviction.zhuangTopN 非法（=0，须整数 ≥1）");
    let e = resolve_conviction_config(&j(json!({"bigSharePct": 101}))).unwrap_err();
    assert_eq!(e, "[TpaConviction] conviction.bigSharePct 非法（=101，须有限数值 ≥0.000001 ≤100）");
    let e = resolve_conviction_config(&j(json!({"lines": {"zhuangStrengthThr": "x"}}))).unwrap_err();
    assert_eq!(
        e,
        "[TpaConviction] conviction.lines.zhuangStrengthThr 非法（=NaN，须有限数值 ≥0 ≤100）"
    );
    let e = resolve_conviction_config(&j(json!({"walletHistory": {"excludeCategories": [null]}})))
        .unwrap_err();
    assert!(e.contains("excludeCategories"), "{}", e);
}

#[test]
fn tpa_conviction_compute_scenario() {
    // Standard scenario from the spec: 3 holders, dust-gated ledger, closed asOf window.
    let input = j(json!({
        "tokenTicks": [
            {"trade_type":"buy","sender_address":"0xaa","trader_address":null,"bnb_amount":0.5,"token_amount":1000,"timestamp":1760000010000i64},
            {"trade_type":"sell","sender_address":"0xaa","trader_address":null,"bnb_amount":0.12,"token_amount":200,"timestamp":1760000030000i64},
            {"trade_type":"buy","sender_address":"0xbb","trader_address":null,"bnb_amount":0.3,"token_amount":600,"timestamp":1760000011000i64},
            {"trade_type":"buy","sender_address":"0xcc","trader_address":null,"bnb_amount":0.2,"token_amount":400,"timestamp":1760000012000i64},
            {"trade_type":"buy","sender_address":"0xdd","trader_address":null,"bnb_amount":0.15,"token_amount":300,"timestamp":1760000013000i64},
            {"trade_type":"sell","sender_address":"0xcc","trader_address":null,"bnb_amount":0.05,"token_amount":100,"timestamp":1760000020000i64},
            {"trade_type":"buy","sender_address":"0xee","trader_address":null,"bnb_amount":0.2,"token_amount":200,"timestamp":1760000035000i64},
            {"trade_type":"buy","sender_address":"0xff","trader_address":null,"bnb_amount":0.1,"token_amount":100,"timestamp":1760000039000i64},
            {"trade_type":"sell","sender_address":"0xbb","trader_address":null,"bnb_amount":0.1,"token_amount":200,"timestamp":1760000040000i64}
        ],
        "netTokens": {"$jsMap": [["0xaa",800],["0xbb",400],["0xcc",300],["0xdd",300],["0xee",200]]},
        "asOfMs": 1760000060000i64
    }));
    let out = compute_conviction(&input).unwrap();
    assert_eq!(out["available"], json!(true));
    assert_eq!(out["model"], json!("conviction-v1"));
    assert_eq!(out["version"], json!("TC1"));
    assert_eq!(out["tickCount"], json!(9));
    assert_eq!(out["holderCount"], json!(5));
    approx(out["zhuang"]["top1SharePct"].as_f64().unwrap(), 40.0);
    approx(out["zhuang"]["top3SharePct"].as_f64().unwrap(), 75.0);
    assert_eq!(out["zhuang"]["bigCount"], json!(5));
    approx(out["zhuang"]["top1HoldFrac"].as_f64().unwrap(), 0.8);
    approx(out["retail"]["buyBnb"].as_f64().unwrap(), 0.45);
    approx(out["retail"]["sellBnb"].as_f64().unwrap(), 0.0);
    assert!(out["zhuangStrength"].as_f64().unwrap() > 0.0);
    assert!(out["convictionScore"].as_f64().unwrap() > 0.0);

    // Net-Tokens container forms (Map / array pairs / plain object) agree.
    let net_arr = j(json!([["0xaa",800],["0xbb",400],["0xcc",300],["0xdd",300],["0xee",200]]));
    let net_obj = j(json!({"0xaa":800,"0xbb":400,"0xcc":300,"0xdd":300,"0xee":200}));
    for net in [&net_arr, &net_obj] {
        let mut inp = input.clone();
        richer_analysis::jsutil::obj_set(&mut inp, "netTokens", net.clone());
        let o = compute_conviction(&inp).unwrap();
        assert_eq!(o["convictionScore"], out["convictionScore"]);
    }
}

#[test]
fn tpa_conviction_dust_and_window() {
    // Dust boundary: bnb exactly minTickBnb counts; below is skipped; window start inclusive.
    let input = j(json!({
        "tokenTicks": [
            {"trade_type":"buy","sender_address":"0xaa","bnb_amount":0.001,"token_amount":100,"timestamp":1760000020000i64},
            {"trade_type":"buy","sender_address":"0xaa","bnb_amount":0.000999,"token_amount":100,"timestamp":1760000020000i64},
            {"trade_type":"buy","sender_address":"0xbb","bnb_amount":0.01,"token_amount":100,"timestamp":1760000050000i64}
        ],
        "netTokens": {"0xaa":100,"0xbb":100},
        "asOfMs": 1760000060000i64
    }));
    let out = compute_conviction(&input).unwrap();
    assert_eq!(out["tickCount"], json!(2));
    approx(out["retail"]["recentBuyBnb"].as_f64().unwrap(), 0.01);

    // Timestamp wins over block_time; invalid timestamp falls back to Date.parse(block_time).
    let input = j(json!({
        "tokenTicks": [
            {"trade_type":"buy","sender_address":"0xaa","bnb_amount":0.01,"token_amount":100,
             "timestamp": 1760000010000i64, "block_time": "2026-10-09T08:00:00.000Z"},
            {"trade_type":"buy","sender_address":"0xbb","bnb_amount":0.01,"token_amount":100,
             "timestamp": null, "block_time": "2025-10-09T08:53:50.000Z"},
            {"trade_type":"buy","sender_address":"0xcc","bnb_amount":0.01,"token_amount":100,
             "timestamp": null, "block_time": "not-a-date"}
        ],
        "netTokens": {"0xaa":100,"0xbb":100},
        "asOfMs": 1760000060000i64
    }));
    let out = compute_conviction(&input).unwrap();
    assert_eq!(out["tickCount"], json!(2));

    // Unavailable precedence: empty ticks over asOf over net.
    let out = compute_conviction(&j(json!({"tokenTicks": [], "netTokens": null, "asOfMs": null}))).unwrap();
    assert_eq!(out["available"], json!(false));
    assert_eq!(out["reason"], json!("no_token_ticks"));
    let out = compute_conviction(&j(json!({"tokenTicks": [{"trade_type":"buy","bnb_amount":1,"timestamp":1}], "asOfMs": null}))).unwrap();
    assert_eq!(out["reason"], json!("no_as_of_ms"));
    let out = compute_conviction(&j(json!({"tokenTicks": [{"trade_type":"buy","bnb_amount":1,"timestamp":1}], "netTokens": null, "asOfMs": 10}))).unwrap();
    assert_eq!(out["reason"], json!("no_net_tokens"));
}

#[test]
fn tpa_conviction_wallet_history() {
    let tick = |addr: &str, bnb: f64, price: f64, ts: f64, ty: &str| {
        json!({"token_address": addr, "trade_type": ty, "price_bnb": price, "bnb_amount": bnb,
               "token_amount": 100, "sender_address": "0xww", "timestamp": ts})
    };
    let wallet_ticks = j(json!([
        tick("0xaaa", 0.1, 1.0, 1000.0, "buy"),
        tick("0xbbb", 0.1, 2.0, 1000.0, "buy"),
        tick("0xccc", 0.1, 5.0, 1000.0, "buy"),
        tick("0xddd", 0.1, 1.0, 1000.0, "buy"),
        tick("0xeee", 0.1, 1.0, 1000.0, "buy")
    ]));
    let mk = |price: f64| vec![j(json!({"trade_type":"buy","price_bnb":price,"timestamp":1500.0}))];
    let get_ticks = |tok: &str| -> Result<Option<Vec<JsVal>>, String> {
        Ok(Some(match tok {
            "0xaaa" => mk(3.0),
            "0xbbb" => mk(5.0),
            "0xccc" => mk(5.0),
            "0xddd" => mk(1.0),
            "0xeee" => mk(2.0),
            _ => mk(1.0),
        }))
    };
    let cats = j(json!({"0xbbb": "wash", "0xccc": "pump_dump"}));
    let get_cat = |tok: &str| -> Result<Option<String>, String> {
        let v = prop(&cats, tok);
        Ok(match v { JsVal::String(s) => Some(s), _ => None })
    };
    let cfg = j(json!({}));
    let out = compute_wallet_history_quality_with(
        &wallet_ticks,
        Some(&get_ticks),
        Some(&get_cat),
        &j(json!(2000.0)),
        Some(&j(json!(""))),
        &cfg,
    )
    .unwrap();
    // 0xaaa 3x=1.585, 0xbbb 5x excluded wash, 0xccc 5x excluded pump_dump, 0xddd 1x=0, 0xeee 2x=1
    assert_eq!(out["available"], json!(true));
    approx(out["score"].as_f64().unwrap(), 2.585);
    assert_eq!(out["counted"], json!(3));
    assert_eq!(out["excluded"], json!(2));

    // Disabled → unavailable disabled.
    let out = compute_wallet_history_quality_with(
        &wallet_ticks, Some(&get_ticks), Some(&get_cat), &j(json!(2000.0)), None,
        &j(json!({"walletHistory": {"enabled": false}})),
    )
    .unwrap();
    assert_eq!(out["available"], json!(false));
    assert_eq!(out["reason"], json!("disabled"));

    // Callback throw is contained per token (caught → token skipped, row stays available).
    let throw_ticks = |_t: &str| -> Result<Option<Vec<JsVal>>, String> { Err("boom".into()) };
    let out = compute_wallet_history_quality_with(
        &wallet_ticks, Some(&throw_ticks), Some(&get_cat), &j(json!(2000.0)), None, &cfg,
    )
    .unwrap();
    assert_eq!(out["available"], json!(true));
    assert_eq!(out["reason"], Value::Null);
    assert_eq!(out["score"], json!(0));
    let _ = &to_num;
}

#[test]
fn tpa_wallet_history_aggregate() {
    let out = aggregate_wallet_history_quality(&j(json!([
        {"netTokens":100,"score":10,"counted":1},
        {"netTokens":100,"score":0,"counted":0},
        {"netTokens":100,"score":5,"counted":2},
        {"netTokens":100,"score":1,"counted":1}
    ])));
    assert_eq!(out["score"], json!(4));
    assert_eq!(out["top3Score"], json!(5));
    assert_eq!(out["holderCount"], json!(4));
    assert_eq!(out["holdersWithHistory"], json!(3));

    // top3 index quirk: index < 3 (pre-filter array index) includes zero-net slot.
    let out = aggregate_wallet_history_quality(&j(json!([
        {"netTokens":0,"score":10,"counted":1},
        {"netTokens":100,"score":5,"counted":1},
        {"netTokens":100,"score":1,"counted":1},
        {"netTokens":100,"score":9,"counted":1}
    ])));
    assert_eq!(out["score"], json!(5));
    assert_eq!(out["top3Score"], json!(3));

    let empty = aggregate_wallet_history_quality(&j(json!([])));
    assert_eq!(empty["holderCount"], json!(0));
    let nonarr = aggregate_wallet_history_quality(&j(json!("x")));
    assert_eq!(nonarr["holderCount"], json!(0));
}

#[test]
fn tpa_conviction_gate_order() {
    let lines = json!({"zhuangStrengthThr":65,"retailWillingnessThr":60,"convictionThr":60,"zhuangDumpLine":0.8});
    let base = json!({"available":true,"zhuang":{"top1HoldFrac":1},"retail":{"willingness":90},
                      "zhuangStrength":90,"retailWillingness":90,"convictionScore":90});
    let g = |conv: Value, l: Value| evaluate_conviction_gate(&j(conv), &j(l)).unwrap();
    let out = g(json!({"available":true,"zhuang":{"top1HoldFrac":0.1},"retail":{"willingness":10},
                       "zhuangStrength":10,"retailWillingness":10,"convictionScore":10}), lines.clone());
    assert_eq!(out["code"], json!("zhuang_dumped"));
    assert_eq!(out["hit"], json!(true));

    let out = g(json!({"available":true,"zhuang":{"top1HoldFrac":1},"retail":{"willingness":90},
                       "zhuangStrength":65,"retailWillingness":90,"convictionScore":90}), lines.clone());
    assert_eq!(out["code"], json!("weak_zhuang"));
    assert_eq!(out["metric"], json!("zhuangStrength"));
    assert_eq!(out["thr"], json!(65));

    let out = g(json!({"available":true,"zhuang":{"top1HoldFrac":1},"retail":{"willingness":60},
                       "zhuangStrength":90,"retailWillingness":60,"convictionScore":90}), lines.clone());
    assert_eq!(out["code"], json!("low_retail_willingness"));
    let out = g(json!({"available":true,"zhuang":{"top1HoldFrac":1},"retail":{"willingness":90},
                       "zhuangStrength":90,"retailWillingness":90,"convictionScore":60}), lines.clone());
    assert_eq!(out["code"], json!("low_conviction"));

    // NaN / ±Infinity strict number checks.
    let out = g(json!({"available":true,"zhuang":{"top1HoldFrac":1},"retail":{"willingness":90},
                       "zhuangStrength":90,"retailWillingness":90,"convictionScore":90}), lines.clone());
    assert_eq!(out["hit"], json!(false));
    assert_eq!(out["code"], Value::Null);
    let out = g(json!({"available":true,"zhuang":{"top1HoldFrac":null},"retail":{"willingness":90},
                       "zhuangStrength":{"$jsNumber":"NaN"},"retailWillingness":90,"convictionScore":90}), lines.clone());
    assert_eq!(out["hit"], json!(false));
    let out = g(json!({"available":false,"zhuang":{"top1HoldFrac":0.1},"retail":{"willingness":0},
                       "zhuangStrength":0,"retailWillingness":0,"convictionScore":0}), lines.clone());
    assert_eq!(out["hit"], json!(false));

    // Invalid lines throw even when unavailable.
    let err = evaluate_conviction_gate(&j(json!(null)), &j(json!({"zhuangStrengthThr":"x"}))).unwrap_err();
    assert_eq!(err, "[TpaConviction] conviction.lines.zhuangStrengthThr 非法（=NaN，须有限数值 ≥0 ≤100）");
    let _ = base;
}
