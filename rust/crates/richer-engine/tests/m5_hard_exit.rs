//! M5 hard exits / stop-loss legs / strategy constructors / exit kind classifier.

use richer_core::fa_shared_constants::is_market_maker_buy_type;
use richer_engine::r#abstract::hard_exit::*;
use richer_fa::types::{
    EntryPremise, FirstBlockExit, JsOptF64, PostFillBuyStats, PostFillRtWaveStats,
    PostFillWashStats, SlamHit,
};
use richer_strategy::strategy::value::JsVal;
use serde_json::json;

#[derive(Default)]
struct FakeView {
    fb: Option<FirstBlockExit>,
    fb_cleared: bool,
    premise: Option<EntryPremise>,
    buy_stats: Option<PostFillBuyStats>,
    wash_stats: Option<PostFillWashStats>,
    rt_stats: Option<PostFillRtWaveStats>,
    slam: Option<SlamHit>,
    slam_calls: std::cell::RefCell<Vec<(String, f64)>>,
    rt_calls: std::cell::RefCell<Vec<(String, Option<f64>)>>,
}

impl HardExitView for FakeView {
    fn first_block_buyer_exit(&self, _token: &str) -> Option<FirstBlockExit> {
        self.fb.clone()
    }
    fn clear_first_block_buyer_exit(&mut self, _token: &str) {
        self.fb_cleared = true;
    }
    fn entry_premise(&self, _token: &str) -> Option<EntryPremise> {
        self.premise.clone()
    }
    fn post_fill_buy_stats(&self, _token: &str) -> Option<PostFillBuyStats> {
        self.buy_stats.clone()
    }
    fn post_fill_wash_stats(&self, _token: &str) -> Option<PostFillWashStats> {
        self.wash_stats.clone()
    }
    fn post_fill_rt_wave_stats(&self, token: &str, now_ms: Option<f64>) -> Option<PostFillRtWaveStats> {
        self.rt_calls.borrow_mut().push((token.to_string(), now_ms));
        self.rt_stats.clone()
    }
    fn slam_no_cover_exit(&self, token: &str, now_ms: f64) -> Option<SlamHit> {
        self.slam_calls.borrow_mut().push((token.to_string(), now_ms));
        self.slam.clone()
    }
}

fn jsv(v: serde_json::Value) -> JsVal {
    JsVal::from_json_value(&v)
}

fn premise(confirmed: bool) -> EntryPremise {
    EntryPremise {
        confirm_type_id: "market_maker_regular_pit".into(),
        since_ms: 1000.0,
        timeout_ms: 3000.0,
        confirm_gate: false,
        confirm_condition: None,
        failed: false,
        confirmed,
        confirmed_at_ms: None,
        checking: false,
    }
}

fn fb() -> FirstBlockExit {
    FirstBlockExit {
        at_ms: 123.0,
        wallet: richer_fa::types::FactorValue::StrOwned("0xw".into()),
    }
}

fn slam() -> SlamHit {
    SlamHit {
        hit_ms: 10.0,
        hit_bn: Some(1),
        hit_li: Some(2),
        price: 1.0,
        sell_bnb: 0.95,
        top_seller_bnb: 0.4,
        drop_pct: -17.0,
        vol_before: 5.0,
        cum_buy_bnb: 0.2,
        cover: 0.21,
        delay_ms: 2000.0,
        slam_block: Some(3),
    }
}

#[test]
fn stop_loss_price_first_strict_time_and_nan() {
    let f = jsv(json!({"profitPercent": -30.0, "realHoldDuration": 400.0}));
    let hit = stop_loss_hit(true, Some(-30.0), Some(300.0), &f).unwrap();
    assert_eq!(hit.kind, StopLossKind::Price); // price arm first on both-hit
    assert_eq!(hit.profit_percent, -30.0);
    assert_eq!(hit.hold_duration, None);

    // price not hit → time arm; hold strictly greater than timeStopSec
    let f = jsv(json!({"profitPercent": -5.0, "realHoldDuration": 300.001}));
    let hit = stop_loss_hit(true, Some(-30.0), Some(300.0), &f).unwrap();
    assert_eq!(hit.kind, StopLossKind::Time);
    assert_eq!(hit.hold_duration, Some(300.001));
    let f = jsv(json!({"profitPercent": -5.0, "realHoldDuration": 300.0}));
    assert!(stop_loss_hit(true, Some(-30.0), Some(300.0), &f).is_none());
    // profit <= 0 includes 0
    let f = jsv(json!({"profitPercent": 0.0, "realHoldDuration": 301.0}));
    assert_eq!(stop_loss_hit(true, None, Some(300.0), &f).unwrap().kind, StopLossKind::Time);
    let f = jsv(json!({"profitPercent": 0.0001, "realHoldDuration": 301.0}));
    assert!(stop_loss_hit(true, None, Some(300.0), &f).is_none());
    // price <= threshold inclusive
    let f = jsv(json!({"profitPercent": -30.0, "realHoldDuration": 1.0}));
    assert_eq!(stop_loss_hit(true, Some(-30.0), None, &f).unwrap().kind, StopLossKind::Price);
    let f = jsv(json!({"profitPercent": -29.9, "realHoldDuration": 1.0}));
    assert!(stop_loss_hit(true, Some(-30.0), None, &f).is_none());
    // NaN / missing / disabled never trigger
    let f = jsv(json!({"profitPercent": null, "realHoldDuration": 1000.0}));
    assert!(stop_loss_hit(true, Some(-30.0), Some(300.0), &f).is_none());
    let f = jsv(json!({"profitPercent": -10.0}));
    assert!(stop_loss_hit(true, None, Some(300.0), &f).is_none());
    let f = jsv(json!({"profitPercent": -50.0, "realHoldDuration": 5000.0}));
    assert!(stop_loss_hit(false, Some(-30.0), Some(300.0), &f).is_none());
}

#[test]
fn first_block_exit_type_gate_downtrend_and_stale_clear() {
    let mut view = FakeView { fb: Some(fb()), ..Default::default() };
    let f = jsv(json!({"boughtByPointType": "market_maker_regular_pit", "fallLegSec": 1.0, "fallLegDepthPct": 5.0, "chg3Pct": -0.01}));
    assert!(first_block_exit_hit(&mut view, "t", Some(&f), true).is_some());
    assert!(!view.fb_cleared);

    // wrong point type
    let mut view = FakeView { fb: Some(fb()), ..Default::default() };
    let f2 = jsv(json!({"boughtByPointType": "market_maker_regular_pit", "fallLegSec": 0.99, "fallLegDepthPct": 5.0, "chg3Pct": -0.1}));
    assert!(first_block_exit_hit(&mut view, "t", Some(&f2), true).is_none());
    assert!(view.fb_cleared);

    let mut view = FakeView { fb: Some(fb()), ..Default::default() };
    let f3 = jsv(json!({"boughtByPointType": "market_maker_regular_pit", "fallLegSec": 1.0, "fallLegDepthPct": 5.0, "chg3Pct": 0.0}));
    assert!(first_block_exit_hit(&mut view, "t", Some(&f3), true).is_none());
    assert!(view.fb_cleared);

    // T412 disabled → None without touching latch
    let mut view = FakeView { fb: Some(fb()), ..Default::default() };
    let f = jsv(json!({"boughtByPointType": "market_maker_regular_pit", "fallLegSec": 2.0, "fallLegDepthPct": 9.0, "chg3Pct": -1.0}));
    assert!(first_block_exit_hit(&mut view, "t", Some(&f), false).is_none());
    assert!(!view.fb_cleared);
}

#[test]
fn no_buy_exit_window_bounds_premise_and_cum_strict() {
    let f = jsv(json!({"boughtByPointType": "mm_early_confirm"}));
    let mut view = FakeView {
        buy_stats: Some(PostFillBuyStats { anchor_ms: 1000.0, cum_buy_bnb: 0.0199 }),
        ..Default::default()
    };
    // closed [5000, 8000]
    assert!(no_buy_exit_hit(&view, "t", Some(&f), 5999.0, true).is_none());
    let hit = no_buy_exit_hit(&view, "t", Some(&f), 6000.0, true).unwrap();
    assert_eq!(hit.elapsed_ms, 5000.0);
    assert_eq!(hit.cum_buy_bnb, 0.0199);
    assert!(no_buy_exit_hit(&view, "t", Some(&f), 9000.0, true).is_some());
    assert!(no_buy_exit_hit(&view, "t", Some(&f), 9000.001, true).is_none());

    // cum < 0.02 strict
    view.buy_stats = Some(PostFillBuyStats { anchor_ms: 1000.0, cum_buy_bnb: 0.02 });
    assert!(no_buy_exit_hit(&view, "t", Some(&f), 7000.0, true).is_none());

    // premise unconfirmed → skip
    view.buy_stats = Some(PostFillBuyStats { anchor_ms: 1000.0, cum_buy_bnb: 0.0 });
    view.premise = Some(premise(false));
    assert!(no_buy_exit_hit(&view, "t", Some(&f), 7000.0, true).is_none());
    view.premise = Some(premise(true));
    assert!(no_buy_exit_hit(&view, "t", Some(&f), 7000.0, true).is_some());

    // non-MM type / non-finite now / T412
    let f2 = jsv(json!({"boughtByPointType": "normal"}));
    assert!(no_buy_exit_hit(&view, "t", Some(&f2), 7000.0, true).is_none());
    let f = jsv(json!({"boughtByPointType": "mm_early_confirm"}));
    assert!(no_buy_exit_hit(&view, "t", Some(&f), f64::NAN, true).is_none());
    assert!(no_buy_exit_hit(&view, "t", Some(&f), 7000.0, false).is_none());
}

#[test]
fn slam_no_cover_types_age_and_view_now() {
    let view = FakeView { slam: Some(slam()), ..Default::default() };
    let f = jsv(json!({"boughtByPointType": "market_maker_low_pit", "tokenAgeSec": 30.0}));
    let hit = slam_no_cover_exit_hit(&view, "t", Some(&f), 5000.0, true).unwrap();
    assert_eq!(hit.sell_bnb, 0.95);
    assert_eq!(view.slam_calls.borrow().as_slice(), &[("t".to_string(), 5000.0)]);

    let f = jsv(json!({"boughtByPointType": "market_maker_low_pit", "tokenAgeSec": 30.1}));
    assert!(slam_no_cover_exit_hit(&view, "t", Some(&f), 5000.0, true).is_none());
    let f = jsv(json!({"boughtByPointType": "normal", "tokenAgeSec": 10.0}));
    assert!(slam_no_cover_exit_hit(&view, "t", Some(&f), 5000.0, true).is_none());
    let f = jsv(json!({"boughtByPointType": "market_maker_low_pit", "tokenAgeSec": 10.0}));
    assert!(slam_no_cover_exit_hit(&view, "t", Some(&f), 5000.0, false).is_none());
    assert_eq!(SLAM_NO_COVER_TYPES.len(), 10);
    assert!(is_market_maker_buy_type("market_maker_late_pit"));
    assert!(!is_market_maker_buy_type("normal"));
}

#[test]
fn post_fill_wash_and_rt_wave_thresholds() {
    let f = jsv(json!({
        "boughtByPointType": "market_maker_regular_pit",
        "buyPriceBnb": 1e-8, "currentPriceBnb": 1e-8, "profitPercent": 4.99
    }));
    let mut view = FakeView {
        wash_stats: Some(PostFillWashStats { anchor_ms: Some(1000.0), pair_count_delta: 3.0 }),
        ..Default::default()
    };
    assert!(post_fill_wash_exit_hit(&view, "t", Some(&f), true).is_some());
    view.premise = Some(premise(false));
    assert!(post_fill_wash_exit_hit(&view, "t", Some(&f), true).is_none());
    view.premise = Some(premise(true));
    let f_profit = jsv(json!({
        "boughtByPointType": "mm_early_confirm",
        "buyPriceBnb": 1e-8, "currentPriceBnb": 1e-8, "profitPercent": 5.0
    }));
    assert!(post_fill_wash_exit_hit(&view, "t", Some(&f_profit), true).is_none());
    let f_bad_px = jsv(json!({
        "boughtByPointType": "mm_early_confirm",
        "buyPriceBnb": 0.0, "currentPriceBnb": 1e-8, "profitPercent": 1.0
    }));
    assert!(post_fill_wash_exit_hit(&view, "t", Some(&f_bad_px), true).is_none());
    view.wash_stats = Some(PostFillWashStats { anchor_ms: None, pair_count_delta: 2.9 });
    assert!(post_fill_wash_exit_hit(&view, "t", Some(&f), true).is_none());

    let mut view = FakeView {
        rt_stats: Some(PostFillRtWaveStats { anchor_ms: 1000.0, rt_wave_max: 4 }),
        ..Default::default()
    };
    let f = jsv(json!({
        "boughtByPointType": "mm_early_confirm",
        "buyPriceBnb": 1e-8, "currentPriceBnb": 1e-8, "profitPercent": -1.0
    }));
    assert!(post_fill_rt_wave_exit_hit(&view, "t", Some(&f), 5000.0, true).is_some());
    assert_eq!(view.rt_calls.borrow().as_slice(), &[("t".to_string(), Some(5000.0))]);
    view.rt_stats = Some(PostFillRtWaveStats { anchor_ms: 1000.0, rt_wave_max: 3 });
    assert!(post_fill_rt_wave_exit_hit(&view, "t", Some(&f), 5000.0, true).is_none());
    view.rt_stats = Some(PostFillRtWaveStats { anchor_ms: 1000.0, rt_wave_max: 9 });
    assert!(post_fill_rt_wave_exit_hit(&view, "t", Some(&f), f64::NAN, true).is_none());
    // non-finite now never consults the view
    let calls_before = view.rt_calls.borrow().len();
    assert!(post_fill_rt_wave_exit_hit(&view, "t", Some(&f), f64::INFINITY, true).is_none());
    assert_eq!(view.rt_calls.borrow().len(), calls_before);
}

#[test]
fn hard_exit_strategy_shapes_and_metadata_quirks() {
    let s = first_block_exit_strategy();
    assert_eq!(s.id, "firstBlockExit");
    assert_eq!(s.name, "首块买入钱包清仓离场");
    assert_eq!(s.action, "sell");
    assert_eq!(s.sell_percentage, 1.0);
    assert_eq!(s.cards, JsVal::String("all".into()));
    assert!(s.bypass_debounce);
    assert_eq!(s.priority, 0.0);
    let j = s.to_jsval();
    assert_eq!(j.prop("cards").as_str(), Some("all"));
    assert_eq!(j.prop("maxExecutions"), JsVal::Null);

    let s = no_buy_exit_strategy(Some(&NoBuyExitHit { elapsed_ms: 5000.0, cum_buy_bnb: 0.005, anchor_ms: 0.0 }), None, None);
    assert_eq!(s.name, "做市币无新买盘离场(成交后 5.0s 累计外部买 0.005B)");
    let s = no_buy_exit_strategy(None, Some(f64::NAN), None);
    assert_eq!(s.name, "做市币无新买盘离场(成交后无新买盘)");
    let s = slam_no_cover_exit_strategy(Some(&slam()));
    assert_eq!(s.name, "早期做市单块砸盘无承接离场(砸0.95B/跌17.0%/承接21%)");
    let s = post_fill_wash_exit_strategy(Some(&PostFillWashExitHit { pair_count_delta: 3.0, anchor_ms: None }), None);
    assert_eq!(s.name, "做市币对倒洗盘离场(成交后同额对倒 3 对)");
    let s = post_fill_rt_wave_exit_strategy(Some(&PostFillRtWaveExitHit { rt_wave_max: 4.0, anchor_ms: 0.0 }), None);
    assert_eq!(s.name, "做市币早期原数对倒离场(成交后同块原数对倒 4 笔)");
    assert_eq!(stop_loss_price_strategy(-30.0).name, "止损-价格跌破成本线(-30%)");
    assert_eq!(stop_loss_time_strategy(5.0).name, "止损-持有超时仍亏损(5min)");
    assert_eq!(graduation_sell_strategy().id, "graduationSell");
    assert_eq!(cheat_exit_strategy("cheat").name, "作弊盘门全清(cheat)");

    let bc_info = jsv(json!({"batch": 1, "reason": "w1"}));
    let s = burst_cooldown_strategy("批1 承接不足", bc_info.clone());
    let j = s.to_jsval();
    assert_eq!(j.prop("id").as_str(), Some("burstCooldown"));
    assert_eq!(j.prop("burstCooldownInfo").prop("batch"), JsVal::Number(1.0));
    assert!(j.prop("emitMetadata") == JsVal::Undefined);
    // burstCooldownInfo never enters emitMetadata (which _emitSellSignal spreads into signal metadata)
    assert!(s.emit_metadata.is_none());

    let ext = external_trailing_exit_strategy(25.0, jsv(json!({"pair": "0xp"})));
    assert_eq!(ext.id, "externalTrailingExit");
    assert_eq!(ext.name, "外盘回撤止盈全清（峰值下跌25%）");
    let j = ext.to_jsval();
    let emit = j.prop("emitMetadata");
    assert!(emit.is_plain_object());
    assert_eq!(emit.prop("externalMarket").prop("pair").as_str(), Some("0xp"));
}

#[test]
fn classify_exit_kind_branch_order() {
    let mk = |cond: &str| jsv(json!({"id": "x", "condition": cond}));
    assert_eq!(classify_exit_kind(&mk("idleSecSinceLastSubstantialTick >= 55")), "stall");
    // mm shape break: fallLegSec + mm forward prefix, NO fallLegDepthPct → mm_exit
    assert_eq!(
        classify_exit_kind(&mk("boughtByPointType == 'market_maker_regular_pit' AND fallLegSecAfterEntry >= 10")),
        "mm_exit"
    );
    // downtrend: has fallLegDepthPct
    assert_eq!(
        classify_exit_kind(&mk("fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15")),
        "downtrend"
    );
    // weak_zhuang via condition substring or strategy fields
    assert_eq!(classify_exit_kind(&mk("entryWeakZhuangShape == 1")), "weak_zhuang");
    let det = jsv(json!({"id": "d", "condition": "x > 1", "sellKind": "detection", "passGate": "weak_zhuang"}));
    assert_eq!(classify_exit_kind(&det), "weak_zhuang");
    // profit lock signature
    assert_eq!(
        classify_exit_kind(&mk("mcapPeakBnb >= 15 AND drawdownFromHighestSinceLastBuy <= -30")),
        "mm_exit"
    );
    // plain MM forward prefix
    assert_eq!(
        classify_exit_kind(&mk("boughtByPointType == 'mm_early_confirm' AND currentVsLaunchPct < 70")),
        "mm_exit"
    );
    // noBuyExit id
    let no_buy = jsv(json!({"id": "noBuyExit", "name": "做市币无新买盘离场"}));
    assert_eq!(classify_exit_kind(&no_buy), "mm_exit");
    // no condition / engine hard exits / strategies → other
    assert_eq!(classify_exit_kind(&first_block_exit_strategy().to_jsval()), "other");
    assert_eq!(classify_exit_kind(&graduation_sell_strategy().to_jsval()), "other");
    let stop = jsv(json!({"id": "stopLossPrice", "name": "止损-价格跌破成本线(-30%)"}));
    assert_eq!(classify_exit_kind(&stop), "other");
    // promotion: stall signature wins over anything else
    assert_eq!(
        classify_exit_kind(&mk("idleSecSinceLastSubstantialTick >= 55 AND fallLegSec >= 1")),
        "stall"
    );
}

#[test]
fn premise_fail_and_stall_leg_signatures() {
    assert!(is_premise_fail_leg(&jsv(json!({"condition": "entryPremiseFailed == 1"}))));
    assert!(!is_premise_fail_leg(&jsv(json!({"condition": "profitPercent >= 20"}))));
    assert!(is_stall_sell_leg(Some(&jsv(json!({"condition": "idleSecSinceLastSubstantialTick >= 55"})))));
    assert!(!is_stall_sell_leg(Some(&jsv(json!({"condition": "profitPercent >= 20"})))));
    let _ = JsOptF64::Null;
}

#[test]
fn b4_strategy_names_use_js_tofixed_and_nan_cum_zero() {
    let h = no_buy_exit_strategy(
        Some(&NoBuyExitHit { elapsed_ms: 2250.0, cum_buy_bnb: 0.01, anchor_ms: 0.0 }),
        None,
        None,
    );
    assert_eq!(h.name, "做市币无新买盘离场(成交后 2.3s 累计外部买 0.010B)");
    // NaN cumBuyBnb → JS Number(NaN || 0).toFixed(3) = "0.000"
    let h = no_buy_exit_strategy(
        Some(&NoBuyExitHit { elapsed_ms: 2250.0, cum_buy_bnb: f64::NAN, anchor_ms: 0.0 }),
        None,
        None,
    );
    assert_eq!(h.name, "做市币无新买盘离场(成交后 2.3s 累计外部买 0.000B)");
    // non-finite elapsed → fallback text (even when stats supplied)
    let h = no_buy_exit_strategy(
        Some(&NoBuyExitHit { elapsed_ms: f64::NAN, cum_buy_bnb: 0.01, anchor_ms: 0.0 }),
        Some(5000.0),
        Some(0.0),
    );
    assert_eq!(h.name, "做市币无新买盘离场(成交后无新买盘)");
    // stats path uses same toFixed / ||0 semantics
    let h = no_buy_exit_strategy(None, Some(5500.0), Some(f64::NAN));
    assert_eq!(h.name, "做市币无新买盘离场(成交后 5.5s 累计外部买 0.000B)");

    let mut hit = slam();
    hit.sell_bnb = 0.125;
    hit.drop_pct = -15.25;
    hit.cover = 0.125;
    let s = slam_no_cover_exit_strategy(Some(&hit));
    assert_eq!(s.name, "早期做市单块砸盘无承接离场(砸0.13B/跌15.3%/承接13%)");

    // FA constants reused from richer-fa (no double literal drift)
    assert_eq!(SLAM_NO_COVER_MAX_TOKEN_AGE_SEC, richer_fa::position::SLAM_MAX_TOKEN_AGE_SEC);
    assert_eq!(POST_FILL_RT_WAVE_WINDOW_MS, richer_fa::roundtrip::POST_FILL_RT_WAVE_WINDOW_MS);
}
