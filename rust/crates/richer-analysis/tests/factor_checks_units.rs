//! Unit tests for M3 `factor_checks` (FP183 / CF1 / AF3 / BPF3 / GL2).
//!
//! Focus: single-owner invariants (registry counts/order, arm boundaries,
//! famous breaker, stats, AF3 rules, actFrontRoute, responders, gate-layer
//! decision core reusing `richer-strategy`, retained judges, service defaults).

use richer_analysis::buy_point::service::{BuyPointCheckService, ServiceDeps as BpDeps};
use richer_analysis::cheat_service::{CheatCheckService, ServiceDeps as CheatDeps};
use richer_analysis::factor_checks::act_front::{
    act_front_route, act_front_route_default, is_af_reject_path, is_af_skip_cheat_path,
    AF_REJECT_PATHS, AF_SKIP_CHEAT_PATHS,
};
use richer_analysis::factor_checks::act_judge::{
    judge_act_front_factor_full as aj_full, judge_act_level, judge_act_level_checked,
    judge_stall_burst_wave, judge_stall_burst_wave_checked, lines_jsval, lines_value,
    ACT_JUDGE_VERSION, LINES_ORDER,
};
use richer_analysis::factor_checks::arms::{
    judge_famous_danger, last_min_buy_stats_all, holder_shrink_stats, burst_context_background_cold,
    FAM_DUMPING_CHG30_PCT, FAM_THIN_FOLLOW_EXEMPT_MAX_BNB, FAM_THIN_FOLLOW_EXEMPT_MIN_BNB,
    FAM_THIN_TOTAL_BUY_BNB,
};
use richer_analysis::factor_checks::eval::evaluate_factor_pre_buy;
use richer_analysis::factor_checks::gate_layer::{
    gate_layer_bp_plan, gate_usage_val, resolve_activation_val, GATE_CHAIN, GATE_LAYER_VERSION,
    DEFAULT_BP_PASS_LEVELS,
};
use richer_analysis::factor_checks::gates::gate_activated;
use richer_analysis::factor_checks::registry::{
    arm_codes, categories_val, category_by_id_val, factor_gate_category, gate_codes, gate_ids,
    gate_template, is_activation_only, is_confirm_gate_skip, is_regular_arm, ACTIVATION_ONLY_ARM_CODES,
    CONFIRM_GATE_SKIP_ARM_CODES, FACTOR_PREBUY_VERSION, GATE_ARM_CODES, GATE_ROW_ORDER,
    ONLY_HITS_ORDER, REGULAR_ARM_CODES, strip_confirm_gate_skip_arms,
};
use richer_analysis::factor_checks::responders::{
    answer_buy_point_questions, build_factor_observation, cheat_factor_levels, factor_model,
    judge_act_front_factor, judge_cheat_factor, ACT_FRONT_FACTOR_VERSION, BUY_POINT_FACTOR_VERSION,
    BUY_POINT_QUESTION_IDS, BUY_POINT_QUESTIONS_VERSION, CHEAT_FACTOR_VERSION,
};
use richer_analysis::factor_checks::retained_judges::{
    judge_crash_form, judge_crash_numeric, judge_malicious_dump,
};
use richer_analysis::jsutil::{decode_fixture, prop};
use richer_strategy::JsVal;
use serde_json::{json, Value};

fn d(v: Value) -> JsVal {
    decode_fixture(&v).unwrap()
}

fn obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(entries)
}

fn keys(v: &JsVal) -> Vec<String> {
    match v {
        JsVal::Object(es) => es.iter().map(|(k, _)| k.clone()).collect(),
        _ => Vec::new(),
    }
}

fn arr(v: &JsVal) -> Vec<JsVal> {
    match v {
        JsVal::Array(a) => a.as_ref().clone(),
        _ => Vec::new(),
    }
}

fn eval_arm(code: &str, tf: Value) -> (bool, Option<String>, JsVal) {
    let opts = obj(vec![
        (
            "armAllow",
            JsVal::array(vec![JsVal::String(code.to_string())]),
        ),
        ("pruneInactiveArms", JsVal::Bool(true)),
        ("enableFamous", JsVal::Bool(false)),
        ("trendFactors", d(tf)),
    ]);
    let r = evaluate_factor_pre_buy(&d(json!({})), &opts).unwrap();
    let pass = matches!(prop(&r, "pass"), JsVal::Bool(true));
    let reason = match prop(&r, "reason") {
        JsVal::String(s) => Some(s),
        _ => None,
    };
    (pass, reason, r)
}

fn expect_arm(code: &str, tf: Value, hit: bool) {
    let (pass, reason, _) = eval_arm(code, tf.clone());
    if hit {
        assert!(!pass, "{} should hit for {}", code, tf);
        assert_eq!(reason.as_deref(), Some(code), "{} reason", code);
    } else {
        assert!(pass, "{} should pass for {}", code, tf);
        assert_eq!(reason, None, "{} pass reason", code);
    }
}

// ───────────────────────── registry / constants ─────────────────────────

#[test]
fn registry_counts_orders_and_single_source() {
    assert_eq!(FACTOR_PREBUY_VERSION, "FP183");
    assert_eq!(CHEAT_FACTOR_VERSION, "CF1");
    assert_eq!(ACT_FRONT_FACTOR_VERSION, "AF3");
    assert_eq!(BUY_POINT_FACTOR_VERSION, "BPF3");
    assert_eq!(ACT_JUDGE_VERSION, "AF3");
    assert_eq!(GATE_LAYER_VERSION, "GL2");
    assert_eq!(GATE_CHAIN, ["fp", "tpa", "af", "cheat", "bp"]);
    assert_eq!(DEFAULT_BP_PASS_LEVELS, ["good", "neutral"]);
    assert_eq!(AF_REJECT_PATHS.len(), 3);
    assert_eq!(AF_SKIP_CHEAT_PATHS.len(), 3);
    assert_eq!(BUY_POINT_QUESTIONS_VERSION, "BP69");
    assert_eq!(
        BUY_POINT_QUESTION_IDS,
        ["market_pattern", "entry_shape", "holder_concentration"]
    );

    assert_eq!(GATE_ARM_CODES.len(), 119);
    assert_eq!(gate_ids().count(), 119);
    assert_eq!(arm_codes().len(), 120);
    assert_eq!(ACTIVATION_ONLY_ARM_CODES.len(), 117);
    assert_eq!(ONLY_HITS_ORDER.len(), 117);
    assert_eq!(REGULAR_ARM_CODES.len(), 3);
    assert_eq!(CONFIRM_GATE_SKIP_ARM_CODES.len(), 12);
    assert_eq!(GATE_ROW_ORDER.len(), 119);
    // ONLY_HITS_ORDER is exactly the activation-only set, unique.
    let mut sorted: Vec<&str> = ONLY_HITS_ORDER.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    assert_eq!(sorted.len(), 117);
    let mut act_sorted: Vec<&str> = ACTIVATION_ONLY_ARM_CODES.to_vec();
    act_sorted.sort_unstable();
    assert_eq!(sorted, act_sorted);

    // Categories: 9 entries, 152-key map, every gate id in map + template.
    let cats = arr(&categories_val());
    assert_eq!(cats.len(), 9);
    let cat_map = category_by_id_val();
    assert_eq!(keys(&cat_map).len(), 152);
    for id in gate_ids() {
        let (gid, label, line, category) = gate_template(id).expect("template for every gate");
        assert_eq!(gid, id);
        assert!(!label.is_empty() && !line.is_empty() && !category.is_empty());
        assert_eq!(factor_gate_category(id), JsVal::str(category));
        assert!(keys(&cat_map).iter().any(|k| k == id), "category map missing {}", id);
    }
    assert_eq!(factor_gate_category("not_a_gate"), JsVal::Null);
    assert!(gate_template("not_a_gate").is_none());
    assert_eq!(gate_codes("wash_wallet"), Some(&["wash_wallet_cluster"][..]));
    assert!(is_activation_only("wash_wallet_cluster"));
    assert!(!is_activation_only("holder_trend_loss"));
    assert!(is_regular_arm("holder_trend_loss"));
    assert!(is_regular_arm("fam_holding_thin"));
    assert!(is_regular_arm("fam_holding_dumping"));
    assert!(is_confirm_gate_skip("mm_multi_wallet_bundle"));
    assert!(!is_confirm_gate_skip("wash_wallet_cluster"));

    // Gate activation: activation-only default false; allow/add activates; regular true.
    let null = JsVal::Null;
    assert!(!gate_activated("wash_wallet", &null, &null, &null, &null));
    assert!(gate_activated("holder_trend_loss", &null, &null, &null, &null));
    let allow = JsVal::array(vec![JsVal::str("wash_wallet_cluster")]);
    assert!(gate_activated("wash_wallet", &null, &null, &allow, &null));
    assert!(!gate_activated("split_buy", &null, &null, &allow, &null));
    let add = JsVal::array(vec![JsVal::str("split_buy_mid")]);
    assert!(gate_activated("split_buy", &null, &null, &null, &add));
    // allow + add: allow wins (add ignored)
    assert!(!gate_activated("split_buy", &null, &null, &allow, &add));
}

// ───────────────────────── FP arm boundaries ─────────────────────────

#[test]
fn fp_explicit_arm_boundaries_thresholds() {
    // wash_wallet_cluster: ratio > 80 && wallets >= 6
    expect_arm("wash_wallet_cluster", json!({"buyCountRatioPct": 80, "washWalletCount": 6}), false);
    expect_arm("wash_wallet_cluster", json!({"buyCountRatioPct": 80.0001, "washWalletCount": 6}), true);
    expect_arm("wash_wallet_cluster", json!({"buyCountRatioPct": 81, "washWalletCount": 5}), false);
    expect_arm("wash_wallet_cluster", json!({"buyCountRatioPct": 81, "washWalletCount": 6}), true);

    // split_buy_mid: 0.3 <= bnb < 1
    expect_arm("split_buy_mid", json!({"splitBuyBnb90": 0.2999}), false);
    expect_arm("split_buy_mid", json!({"splitBuyBnb90": 0.3}), true);
    expect_arm("split_buy_mid", json!({"splitBuyBnb90": 0.9999}), true);
    expect_arm("split_buy_mid", json!({"splitBuyBnb90": 1}), false);

    // gap_split_shape: sec>=95 && ratio>=90 && prePost>400
    expect_arm(
        "gap_split_shape",
        json!({"legMaxGapSec": 95, "legGapRatioPct": 90, "legPrePostBuyRatioPct": 400}),
        false,
    );
    expect_arm(
        "gap_split_shape",
        json!({"legMaxGapSec": 95, "legGapRatioPct": 90, "legPrePostBuyRatioPct": 400.01}),
        true,
    );

    // late_reheat: age>=300 && act30>=0.3
    expect_arm("late_reheat", json!({"tokenAgeSec": 300, "actTotalBnb30s": 0.3}), true);
    expect_arm("late_reheat", json!({"tokenAgeSec": 299, "actTotalBnb30s": 0.3}), false);
    expect_arm("late_reheat", json!({"tokenAgeSec": 300, "actTotalBnb30s": 0.2999}), false);

    // crowd_buy_in >= 12
    expect_arm("crowd_buy_in", json!({"crowdWallets30s": 12}), true);
    expect_arm("crowd_buy_in", json!({"crowdWallets30s": 11.999}), false);

    // rise_leg_absent: rise==0 && fall>0
    expect_arm("rise_leg_absent", json!({"riseLegSec": 0, "fallLegSec": 0.1}), true);
    expect_arm("rise_leg_absent", json!({"riseLegSec": 0, "fallLegSec": 0}), false);
    expect_arm("rise_leg_absent", json!({"riseLegSec": 0.1, "fallLegSec": 0.1}), false);

    // rise_leg_too_short: rise < 30
    expect_arm("rise_leg_too_short", json!({"riseLegSec": 29.99}), true);
    expect_arm("rise_leg_too_short", json!({"riseLegSec": 30}), false);

    // rise_leg_start_high: startVsFirst > 30
    expect_arm("rise_leg_start_high", json!({"riseLegStartVsFirstPct": 30.01}), true);
    expect_arm("rise_leg_start_high", json!({"riseLegStartVsFirstPct": 30}), false);

    // spike_end_entry: tail share >= 50
    expect_arm("spike_end_entry", json!({"riseLegTailJumpSharePct": 50}), true);
    expect_arm("spike_end_entry", json!({"riseLegTailJumpSharePct": 49.99}), false);

    // tiny_buy_crowd: buyCount60s>=5 && tinyBuySharePct60s>=75
    expect_arm("tiny_buy_crowd", json!({"buyCount60s": 5, "tinyBuySharePct60s": 75}), true);
    expect_arm("tiny_buy_crowd", json!({"buyCount60s": 4, "tinyBuySharePct60s": 75}), false);
    expect_arm("tiny_buy_crowd", json!({"buyCount60s": 5, "tinyBuySharePct60s": 74.99}), false);

    // dev_unwound: sb>=7.5 && (hold>=sb*0.5 || hold<=1)
    expect_arm("dev_unwound", json!({"devSelfBuySupplyPct": 7.5, "devHoldSupplyPct": 3.75}), true);
    expect_arm("dev_unwound", json!({"devSelfBuySupplyPct": 7.5, "devHoldSupplyPct": 1}), true);
    expect_arm("dev_unwound", json!({"devSelfBuySupplyPct": 7.5, "devHoldSupplyPct": 1.01}), false);
    expect_arm("dev_unwound", json!({"devSelfBuySupplyPct": 7.5, "devHoldSupplyPct": 3.74}), false);
    expect_arm("dev_unwound", json!({"devSelfBuySupplyPct": 7.49, "devHoldSupplyPct": 4}), false);

    // mm_heavy_sell_pressure: blkNet < 0 && cv > 110
    expect_arm(
        "mm_heavy_sell_pressure",
        json!({"blkNetBuyRatioPct": -0.01, "currentVsLaunchPct": 110.01}),
        true,
    );
    expect_arm(
        "mm_heavy_sell_pressure",
        json!({"blkNetBuyRatioPct": 0, "currentVsLaunchPct": 111}),
        false,
    );
    expect_arm(
        "mm_heavy_sell_pressure",
        json!({"blkNetBuyRatioPct": -1, "currentVsLaunchPct": 110}),
        false,
    );

    // mm_notorious_holder: circ>=10 && supply>=10
    expect_arm("mm_notorious_holder", json!({"notoriousWalletCircPct": 10, "notoriousWalletSupplyPct": 10}), true);
    expect_arm("mm_notorious_holder", json!({"notoriousWalletCircPct": 9.99, "notoriousWalletSupplyPct": 10}), false);

    // mm_giant_buy_block: maxBlockBuyBnb >= 3.2 (finite guard; string rejected)
    expect_arm("mm_giant_buy_block", json!({"maxBlockBuyBnb": 3.2}), true);
    expect_arm("mm_giant_buy_block", json!({"maxBlockBuyBnb": 3.1999}), false);
    expect_arm("mm_giant_buy_block", json!({"maxBlockBuyBnb": "3.2"}), false);

    // mm_double_giant_block >= 2.6
    expect_arm("mm_double_giant_block", json!({"top2BlockBuyBnb": 2.6}), true);
    expect_arm("mm_double_giant_block", json!({"top2BlockBuyBnb": 2.5999}), false);

    // mm_thin_main_blocks: waves>=2 && minWallets>=8 && maxWallet<=0.17
    expect_arm(
        "mm_thin_main_blocks",
        json!({"launchBuyBundleWaves": 2, "launchBundleWaveMinWallets": 8, "launchBundleWaveMaxWalletBnb": 0.17}),
        true,
    );
    expect_arm(
        "mm_thin_main_blocks",
        json!({"launchBuyBundleWaves": 2, "launchBundleWaveMinWallets": 8, "launchBundleWaveMaxWalletBnb": 0.1701}),
        false,
    );

    // mm_tail_quiet: tailBuyBnb6s <= 0.99 && prevTickGapBlocks >= 5
    expect_arm("mm_tail_quiet", json!({"tailBuyBnb6s": 0.99, "prevTickGapBlocks": 5}), true);
    expect_arm("mm_tail_quiet", json!({"tailBuyBnb6s": 0.991, "prevTickGapBlocks": 5}), false);
    expect_arm("mm_tail_quiet", json!({"tailBuyBnb6s": 0.99, "prevTickGapBlocks": 4}), false);

    // mm_low_block_liquidity: med<=0.22 && !(bcr>=73.9 && big>=8)
    expect_arm("mm_low_block_liquidity", json!({"blockLiquidityMedBnb": 0.22}), true);
    expect_arm(
        "mm_low_block_liquidity",
        json!({"blockLiquidityMedBnb": 0.22, "buyCountRatioPct": 73.9, "bigBuyersCount": 8}),
        false,
    );
    expect_arm(
        "mm_low_block_liquidity",
        json!({"blockLiquidityMedBnb": 0.22, "buyCountRatioPct": 73.8, "bigBuyersCount": 8}),
        true,
    );

    // mm_micro_bundle_streak >= 3
    expect_arm("mm_micro_bundle_streak", json!({"microBundleBlockStreak": 3}), true);
    expect_arm("mm_micro_bundle_streak", json!({"microBundleBlockStreak": 2.99}), false);

    // mm_uniform_buy_amount: ratio<=2.2 && count>=10
    expect_arm("mm_uniform_buy_amount", json!({"buyAmountCoreRatio": 2.2, "buyAmountCoreCount": 10}), true);
    expect_arm("mm_uniform_buy_amount", json!({"buyAmountCoreRatio": 2.21, "buyAmountCoreCount": 10}), false);
    expect_arm("mm_uniform_buy_amount", json!({"buyAmountCoreRatio": 2.2, "buyAmountCoreCount": 9}), false);

    // mm_dev_partial_sell boundaries
    expect_arm("mm_dev_partial_sell", json!({"devSelfBuySupplyPct": 7.5, "devHoldSupplyPct": 6}), false);
    expect_arm("mm_dev_partial_sell", json!({"devSelfBuySupplyPct": 8, "devHoldSupplyPct": 6}), true);
    expect_arm("mm_dev_partial_sell", json!({"devSelfBuySupplyPct": 10, "devHoldSupplyPct": 7.5}), true);
    expect_arm("mm_dev_partial_sell", json!({"devSelfBuySupplyPct": 10, "devHoldSupplyPct": 5.0001}), false);
    // 5.625 = exactly 50% of 11.25 -> strict > excludes
    expect_arm("mm_dev_partial_sell", json!({"devSelfBuySupplyPct": 11.25, "devHoldSupplyPct": 5.625}), false);

    // mm_no_buyer_after_first_wave: a>=1.47 && b<0.21
    expect_arm(
        "mm_no_buyer_after_first_wave",
        json!({"launchFirstSecondBuyBnb": 1.47, "launchPostFirstSecondMaxWalletBuyBnb": 0.2099}),
        true,
    );
    expect_arm(
        "mm_no_buyer_after_first_wave",
        json!({"launchFirstSecondBuyBnb": 1.47, "launchPostFirstSecondMaxWalletBuyBnb": 0.21}),
        false,
    );

    // mm_recent_block_rise >= 40
    expect_arm("mm_recent_block_rise", json!({"recentMaxBlockRisePct": 40}), true);
    expect_arm("mm_recent_block_rise", json!({"recentMaxBlockRisePct": 39.99}), false);

    // mm_post_peak_dry < 16
    expect_arm("mm_post_peak_dry", json!({"postPeakLiqPct": 15.99}), true);
    expect_arm("mm_post_peak_dry", json!({"postPeakLiqPct": 16}), false);

    // mm_first_big_buy_blocks: min(n05,n08) < 5 -> either 4 hits, both 5 passes
    expect_arm("mm_first_big_buy_blocks", json!({"tradedBlkCountSinceFirstBigBuy05": 4}), true);
    expect_arm("mm_first_big_buy_blocks", json!({"tradedBlkCountSinceFirstBigBuy08": 4}), true);
    expect_arm(
        "mm_first_big_buy_blocks",
        json!({"tradedBlkCountSinceFirstBigBuy05": 5, "tradedBlkCountSinceFirstBigBuy08": 5}),
        false,
    );

    // mm_first_big_buy_stale > 20
    expect_arm("mm_first_big_buy_stale", json!({"tokenAgeSecSinceFirstBigBuy08": 20.01}), true);
    expect_arm("mm_first_big_buy_stale", json!({"tokenAgeSecSinceFirstBigBuy08": 20}), false);

    // mm_launch_break_big_age: minVsFirst<0 && age>11
    expect_arm(
        "mm_launch_break_big_age",
        json!({"minVsFirstPricePct": -0.01, "tokenAgeSecSinceFirstBigBuy08": 11.01}),
        true,
    );
    expect_arm(
        "mm_launch_break_big_age",
        json!({"minVsFirstPricePct": 0, "tokenAgeSecSinceFirstBigBuy08": 12}),
        false,
    );

    // mm_holder_recent4_no_growth <= 0
    expect_arm("mm_holder_recent4_no_growth", json!({"holderRecent4BlockNetChange": 0}), true);
    expect_arm("mm_holder_recent4_no_growth", json!({"holderRecent4BlockNetChange": 0.01}), false);

    // mm_holder_fast_drawdown_rebound exact lines
    let fd_hit = json!({
        "holderFastDrawdownHit": 1,
        "holderFastDrawdownAbs": 3,
        "holderFastDrawdownDropBlocks": 3,
        "holderFastDrawdownRecoveryBlocks": 4,
        "holderFastDrawdownRecoveryMs": 2000,
        "holderFastDrawdownReboundJump": 5
    });
    expect_arm("mm_holder_fast_drawdown_rebound", fd_hit, true);
    expect_arm(
        "mm_holder_fast_drawdown_rebound",
        json!({
            "holderFastDrawdownHit": 1,
            "holderFastDrawdownAbs": 3,
            "holderFastDrawdownDropBlocks": 3,
            "holderFastDrawdownRecoveryBlocks": 4,
            "holderFastDrawdownRecoveryMs": 2000,
            "holderFastDrawdownReboundJump": 4.99
        }),
        false,
    );
    expect_arm(
        "mm_holder_fast_drawdown_rebound",
        json!({
            "holderFastDrawdownHit": 0,
            "holderFastDrawdownAbs": 3,
            "holderFastDrawdownDropBlocks": 3,
            "holderFastDrawdownRecoveryBlocks": 4,
            "holderFastDrawdownRecoveryMs": 2000,
            "holderFastDrawdownReboundJump": 5
        }),
        false,
    );

    // mm_holder_recent4_weak: rise count < 2
    expect_arm("mm_holder_recent4_weak", json!({"holderTrendRecent4RiseCount": 1}), true);
    expect_arm("mm_holder_recent4_weak", json!({"holderTrendRecent4RiseCount": 2}), false);

    // mm_multi_wallet_bundle: share>=60 && med<0.14
    expect_arm(
        "mm_multi_wallet_bundle",
        json!({"bundle4WalletBuyerSharePct": 60, "bundle4WalletPerWalletMedianBnb": 0.1399}),
        true,
    );
    expect_arm(
        "mm_multi_wallet_bundle",
        json!({"bundle4WalletBuyerSharePct": 60, "bundle4WalletPerWalletMedianBnb": 0.14}),
        false,
    );

    // mm_exact_roundtrip: share>=85 && cross>=2
    expect_arm(
        "mm_exact_roundtrip",
        json!({"exactRoundTripSellSharePct": 85, "crossWalletExactSellCount": 2}),
        true,
    );
    expect_arm(
        "mm_exact_roundtrip",
        json!({"exactRoundTripSellSharePct": 85, "crossWalletExactSellCount": 1}),
        false,
    );

    // mm_big_block_buy >= 2.6
    expect_arm("mm_big_block_buy", json!({"maxBlockBuyBnb": 2.6}), true);
    expect_arm("mm_big_block_buy", json!({"maxBlockBuyBnb": 2.599}), false);

    // mm_pure_pair_share: share >= 92 unless exempt
    expect_arm("mm_pure_pair_share", json!({"bundle2WalletBnbSharePct": 92}), true);
    expect_arm("mm_pure_pair_share", json!({"bundle2WalletBnbSharePct": 91.99}), false);

    // mm_fast_block_pull >= 50
    expect_arm("mm_fast_block_pull", json!({"tradedBlkChg10Pct": 50}), true);
    expect_arm("mm_fast_block_pull", json!({"tradedBlkChg10Pct": 49.99}), false);

    // mm_pulse_leg >= 98
    expect_arm("mm_pulse_leg", json!({"riseConcentrationPct": 98}), true);
    expect_arm("mm_pulse_leg", json!({"riseConcentrationPct": 97.99}), false);

    // mm_burst_then_dry: mb>=1.41 && pl<15
    expect_arm("mm_burst_then_dry", json!({"maxBlockBuyBnb": 1.41, "postPeakLiqPct": 14.99}), true);
    expect_arm("mm_burst_then_dry", json!({"maxBlockBuyBnb": 1.41, "postPeakLiqPct": 15}), false);
    expect_arm("mm_burst_then_dry", json!({"maxBlockBuyBnb": 1.409, "postPeakLiqPct": 14.99}), false);

    // mm_holder_stall == 0
    expect_arm("mm_holder_stall", json!({"holderTrendMedianUp": 0}), true);
    expect_arm("mm_holder_stall", json!({"holderTrendMedianUp": 0.01}), false);

    // mm_top2_bundle_hold_low: <=12 && famous <1.0
    expect_arm(
        "mm_top2_bundle_hold_low",
        json!({"top2BundleClusterHoldCircPct": 12, "famousLifetimeBuyBnb": 0.99}),
        true,
    );
    expect_arm(
        "mm_top2_bundle_hold_low",
        json!({"top2BundleClusterHoldCircPct": 12, "famousLifetimeBuyBnb": 1.0}),
        false,
    );
    expect_arm(
        "mm_top2_bundle_hold_low",
        json!({"top2BundleClusterHoldCircPct": 12.01, "famousLifetimeBuyBnb": 0.99}),
        false,
    );

    // mm_machine_net_buy_heavy >= 0.45
    expect_arm("mm_machine_net_buy_heavy", json!({"machineNetBuy180": 0.45}), true);
    expect_arm("mm_machine_net_buy_heavy", json!({"machineNetBuy180": 0.449}), false);

    // mm_early_real_holders_thin <= 2
    expect_arm("mm_early_real_holders_thin", json!({"holdersExSybil": 2}), true);
    expect_arm("mm_early_real_holders_thin", json!({"holdersExSybil": 2.01}), false);

    // mm_early_high_ath >= 200
    expect_arm("mm_early_high_ath", json!({"athVsFloorPct": 200}), true);
    expect_arm("mm_early_high_ath", json!({"athVsFloorPct": 199.99}), false);

    // mm_early_low_exact_sell < 20
    expect_arm("mm_early_low_exact_sell", json!({"exactRoundTripSellSharePct": 19.99}), true);
    expect_arm("mm_early_low_exact_sell", json!({"exactRoundTripSellSharePct": 20}), false);

    // mm_early_same_wallet_roundtrip: share>=60 && count==0
    expect_arm(
        "mm_early_same_wallet_roundtrip",
        json!({"exactRoundTripSellSharePct": 60, "crossWalletExactSellCount": 0}),
        true,
    );
    expect_arm(
        "mm_early_same_wallet_roundtrip",
        json!({"exactRoundTripSellSharePct": 60, "crossWalletExactSellCount": 1}),
        false,
    );

    // mm_early_huge_block_buy: mb>=2.42 && !(med>=0.83 && cv<=0.72)
    expect_arm("mm_early_huge_block_buy", json!({"maxBlockBuyBnb": 2.42}), true);
    expect_arm(
        "mm_early_huge_block_buy",
        json!({"maxBlockBuyBnb": 2.5, "blockLiquidityMedBnb": 0.83, "blockLiquidityCv": 0.72}),
        false,
    );
    expect_arm(
        "mm_early_huge_block_buy",
        json!({"maxBlockBuyBnb": 2.5, "blockLiquidityMedBnb": 0.82}),
        true,
    );

    // mm_small_bundle_share_high: share>60 && !(single>=0.5 && top1<=20)
    expect_arm("mm_small_bundle_share_high", json!({"smallBundle5WalletBuyerSharePct": 60.01}), true);
    expect_arm("mm_small_bundle_share_high", json!({"smallBundle5WalletBuyerSharePct": 60}), false);
    expect_arm(
        "mm_small_bundle_share_high",
        json!({"smallBundle5WalletBuyerSharePct": 61, "maxSingleBuyTickBnb": 0.5, "top1HolderCircPct": 20}),
        false,
    );
    expect_arm(
        "mm_small_bundle_share_high",
        json!({"smallBundle5WalletBuyerSharePct": 61, "maxSingleBuyTickBnb": 0.49, "top1HolderCircPct": 20}),
        true,
    );

    // mm_post_peak_small_buy_dominant: pl<27 && sb>=20 && sc>=70
    expect_arm(
        "mm_post_peak_small_buy_dominant",
        json!({"postPeakLiqPct": 26.99, "postPeakSmallBuyShareBnbPct": 20, "postPeakSmallBuyShareCntPct": 70}),
        true,
    );
    expect_arm(
        "mm_post_peak_small_buy_dominant",
        json!({"postPeakLiqPct": 27, "postPeakSmallBuyShareBnbPct": 20, "postPeakSmallBuyShareCntPct": 70}),
        false,
    );

    // mm_reg_blk_net_buy_weak <= 45
    expect_arm("mm_reg_blk_net_buy_weak", json!({"blkNetBuyRatioPct": 45}), true);
    expect_arm("mm_reg_blk_net_buy_weak", json!({"blkNetBuyRatioPct": 45.01}), false);

    // mm_reg_act15s_overheated >= 8
    expect_arm("mm_reg_act15s_overheated", json!({"actTotalBnb15s": 8}), true);
    expect_arm("mm_reg_act15s_overheated", json!({"actTotalBnb15s": 7.99}), false);

    // mm_reg_post_gap_buy_thin: postGapBuy<0.595 && postGapSec>0
    expect_arm(
        "mm_reg_post_gap_buy_thin",
        json!({"legPostGapBuyBnb": 0.594, "legMaxGapSec": 0.01}),
        true,
    );
    expect_arm(
        "mm_reg_post_gap_buy_thin",
        json!({"legPostGapBuyBnb": 0.594, "legMaxGapSec": 0}),
        false,
    );
    expect_arm(
        "mm_reg_post_gap_buy_thin",
        json!({"legPostGapBuyBnb": 0.595, "legMaxGapSec": 0.01}),
        false,
    );

    // high_hold_peak_dry: pl<=8 && ath>=100 && relTrades<=15
    expect_arm(
        "high_hold_peak_dry",
        json!({"postPeakLiqPct": 8, "athVsLaunchPct": 100, "relTrades60s": 15}),
        true,
    );
    expect_arm(
        "high_hold_peak_dry",
        json!({"postPeakLiqPct": 8.01, "athVsLaunchPct": 100, "relTrades60s": 15}),
        false,
    );
}

#[test]
fn fp_famous_danger_boundaries() {
    let mk = |group_buy: f64, group_sell: f64, total_buy: f64, follow: Option<f64>, chg30: Option<f64>| {
        let mut ft = vec![
            ("wallets", JsVal::array(vec![JsVal::Number(1.0)])),
            ("groupBuyBnb", JsVal::Number(group_buy)),
            ("groupSellBnb", JsVal::Number(group_sell)),
        ];
        if let Some(f) = follow {
            ft.push(("famousFollowBnb", JsVal::Number(f)));
        }
        let mut bd = vec![("famousTraces", obj(ft))];
        if let Some(c) = chg30 {
            bd.push(("chg30Pct", JsVal::Number(c)));
        }
        let cd = if total_buy > 0.0 {
            Some(obj(vec![("totalBuyBnb", JsVal::Number(total_buy))]))
        } else {
            None
        };
        let mut snap = vec![("buyDerived", obj(bd))];
        if let Some(c) = cd {
            snap.push(("cheatDerived", c));
        }
        obj(snap)
    };

    // thin: soldRatio < 0.70 and totalBuy < 2.0
    let r = judge_famous_danger(&mk(1.0, 0.69, 1.99, None, None)).unwrap();
    assert_eq!(prop(&r, "hit"), JsVal::Number(1.0));
    assert_eq!(prop(&r, "reason"), JsVal::str("fam_holding_thin"));
    assert_eq!(prop(&r, "branch"), JsVal::str("fam_holding_thin"));
    assert_eq!(FAM_THIN_TOTAL_BUY_BNB, 2.0);

    // follow exempt: [0.05, 0.2)
    let r = judge_famous_danger(&mk(1.0, 0.69, 1.99, Some(FAM_THIN_FOLLOW_EXEMPT_MIN_BNB), None)).unwrap();
    assert_eq!(prop(&r, "hit"), JsVal::Number(0.0));
    assert_eq!(prop(&r, "branch"), JsVal::str("fam_holding_thin_exempt_follow"));
    let r = judge_famous_danger(&mk(1.0, 0.69, 1.99, Some(FAM_THIN_FOLLOW_EXEMPT_MAX_BNB), None)).unwrap();
    assert_eq!(prop(&r, "hit"), JsVal::Number(1.0));
    assert_eq!(prop(&r, "reason"), JsVal::str("fam_holding_thin"));

    // soldRatio == 0.70 -> not thin, clear (dumping guard also requires soldRatio < 0.70)
    let r = judge_famous_danger(&mk(1.0, 0.70, 1.0, None, Some(FAM_DUMPING_CHG30_PCT - 0.01))).unwrap();
    assert_eq!(prop(&r, "hit"), JsVal::Number(0.0));
    assert_eq!(prop(&r, "branch"), JsVal::str("fam_clear"));
    // soldRatio < 0.70, totalBuy >= 2 (not thin) -> dumping uses strict chg30 < -15
    let r = judge_famous_danger(&mk(1.0, 0.69, 3.0, None, Some(FAM_DUMPING_CHG30_PCT - 0.01))).unwrap();
    assert_eq!(prop(&r, "hit"), JsVal::Number(1.0));
    assert_eq!(prop(&r, "reason"), JsVal::str("fam_holding_dumping"));
    let r = judge_famous_danger(&mk(1.0, 0.69, 3.0, None, Some(FAM_DUMPING_CHG30_PCT))).unwrap();
    assert_eq!(prop(&r, "hit"), JsVal::Number(0.0));
    assert_eq!(prop(&r, "branch"), JsVal::str("fam_clear"));

    // missing roster -> roster_missing; null snapshot -> TypeError
    let r = judge_famous_danger(&obj(vec![("buyDerived", JsVal::object())])).unwrap();
    assert_eq!(prop(&r, "branch"), JsVal::str("roster_missing"));
    let err = judge_famous_danger(&JsVal::Null).unwrap_err();
    assert_eq!(err.name, "TypeError");
    assert_eq!(
        err.message,
        "Cannot read properties of null (reading 'buyDerived')"
    );
}

#[test]
fn fp_stats_helpers_boundaries() {
    // lastMinBuyStatsAll: no ticks -> null; window is (tEnd-60, tEnd]
    assert_eq!(last_min_buy_stats_all(&JsVal::object()), JsVal::Null);
    let snap = d(json!({
        "ticks": [
            {"dt": 40, "side": "BUY", "bnb": 0.01},
            {"dt": 50, "side": "BUY", "bnb": 0.05},
            {"dt": 100, "side": "BUY", "bnb": 0.06},
            {"dt": 100, "side": "SELL", "bnb": 0.5},
            {"dt": 101, "side": "BUY", "bnb": 0.01}
        ]
    }));
    let st = last_min_buy_stats_all(&snap);
    // tEnd=101 -> window (41,101]: dt=40 excluded, dt=50 & dt=100(buy) included, sell excluded
    assert_eq!(prop(&st, "n"), JsVal::Number(3.0));
    assert_eq!(prop(&st, "tinyN"), JsVal::Number(1.0)); // 0.01 tiny; 0.05 not tiny
    assert_eq!(prop(&st, "dustN"), JsVal::Number(0.0));

    // holderShrinkStats missing ticks/capped -> empty reason
    let st = holder_shrink_stats(&JsVal::object());
    assert_eq!(prop(&st, "reason"), JsVal::str("no_ticks"));
    let st = holder_shrink_stats(&d(json!({"ticks": [], "capped": true})));
    assert_eq!(prop(&st, "reason"), JsVal::str("capped"));

    // burstContextBackgroundCold: null throws; non-number -> false; thresholds strict
    let err = burst_context_background_cold(&JsVal::Null).unwrap_err();
    assert_eq!(err.name, "TypeError");
    assert_eq!(
        err.message,
        "Cannot read properties of null (reading 'burstPreSegBnbPerMin')"
    );
    assert!(!burst_context_background_cold(&d(json!({}))).unwrap());
    assert!(burst_context_background_cold(&d(json!({
        "burstPreSegBnbPerMin": 0.4999, "burstPreSegTicksPerMin": 5.999
    })))
    .unwrap());
    assert!(!burst_context_background_cold(&d(json!({
        "burstPreSegBnbPerMin": 0.5, "burstPreSegTicksPerMin": 6
    })))
    .unwrap());
}

#[test]
fn retained_judges_smoke_and_edges() {
    // malicious dump: falsy snapshot -> hit false, null branch/exempt
    let r = judge_malicious_dump(&JsVal::Null);
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));
    assert_eq!(prop(&r, "branch"), JsVal::Null);
    assert_eq!(prop(&r, "exempt"), JsVal::Null);
    // dump row missing followBuyRatio -> observed blocked despite totalVolume exemption
    let r = judge_malicious_dump(&d(json!({
        "dumpBlock": {"sellBnb": 1.0, "dropPct": 15.0, "sellers": 4},
        "totalVolumeBnb": 25.0
    })));
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));
    assert_eq!(prop(&r, "exempt"), JsVal::Null);

    // crash numeric: empty -> false/null branch; momentum crash branch
    let r = judge_crash_numeric(&JsVal::object());
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));
    assert_eq!(prop(&r, "branch"), JsVal::str("pass"));
    let r = judge_crash_numeric(&d(json!({"chg5Pct": -10.0, "chg10Pct": -9.0})));
    assert_eq!(prop(&r, "hit"), JsVal::Bool(true));
    assert_eq!(prop(&r, "branch"), JsVal::str("momentum"));

    // crash form: no snapshot -> no_snapshot; full anchors -> crash_form
    let r = judge_crash_form(&JsVal::Null);
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));
    assert_eq!(prop(&r, "branch"), JsVal::str("no_snapshot"));
    let r = judge_crash_form(&d(json!({
        "chg5Pct": -2.0,
        "chg30Pct": -26.0,
        "recentDip5Pct": -5.0,
        "activity": {"nearTail10BuyN": 0, "nearTail10SellBnb": 0.2}
    })));
    assert_eq!(prop(&r, "hit"), JsVal::Bool(true));
    assert_eq!(prop(&r, "branch"), JsVal::str("crash_form"));
}

// ───────────────────────── AF3 / actFrontRoute ─────────────────────────

#[test]
fn af3_lines_and_stall_burst_wave_boundaries() {
    assert_eq!(LINES_ORDER.len(), 28);
    let lines = lines_jsval();
    assert_eq!(keys(&lines).len(), 28);
    for k in LINES_ORDER {
        assert!(lines_value(k).is_some(), "missing line {}", k);
    }
    assert!(lines_value("NO_SUCH_LINE").is_none());

    assert_eq!(
        judge_stall_burst_wave_checked(&JsVal::object(), &JsVal::Undefined).unwrap(),
        "none"
    );
    let err = judge_stall_burst_wave_checked(&JsVal::Null, &JsVal::Undefined).unwrap_err();
    assert_eq!(err.name, "TypeError");
    assert_eq!(
        err.message,
        "Cannot read properties of null (reading 'burstLastGapSec')"
    );
    let err = judge_stall_burst_wave_checked(&JsVal::object(), &JsVal::Null).unwrap_err();
    assert_eq!(
        err.message,
        "Cannot read properties of null (reading 'lines')"
    );
    let err = judge_stall_burst_wave(&JsVal::Null).unwrap_err();
    assert_eq!(err.name, "TypeError");

    let base = |buy: f64, wallets: f64, avg: f64, since: f64, net: f64| {
        d(json!({
            "burstLastGapSec": 30,
            "burstExitWaveBuyBnb": buy,
            "burstExitWaveWallets": wallets,
            "burstWaveWalletAvgBnb": avg,
            "burstSecSinceWaveEnd": since,
            "burstWaveNetBnb": net,
            "burstWaveWalletNetBnb": 0,
        }))
    };
    assert_eq!(judge_stall_burst_wave(&base(0.29, 2.0, 0.03, 45.0, 0.0)).unwrap(), "burst");
    assert_eq!(judge_stall_burst_wave(&base(0.2899, 2.0, 0.03, 45.0, 0.0)).unwrap(), "none");
    assert_eq!(judge_stall_burst_wave(&base(0.29, 1.99, 0.03, 45.0, 0.0)).unwrap(), "none");
    assert_eq!(judge_stall_burst_wave(&base(0.29, 2.0, 0.0299, 45.0, 0.0)).unwrap(), "none");
    assert_eq!(judge_stall_burst_wave(&base(0.29, 2.0, 0.03, 45.01, 0.0)).unwrap(), "none");
    assert_eq!(judge_stall_burst_wave(&base(0.29, 2.0, 0.03, 45.0, -0.01)).unwrap(), "none");
    // opts.lines override
    let opts = obj(vec![(
        "lines",
        obj(vec![("BURST_WAVE_MIN_BNB", JsVal::Number(1.0))]),
    )]);
    assert_eq!(
        judge_stall_burst_wave_checked(&base(0.29, 2.0, 0.03, 45.0, 0.0), &opts).unwrap(),
        "none"
    );
}

#[test]
fn af3_judge_act_level_rules_and_edges() {
    // Evidence gate
    let r = judge_act_level_checked(&JsVal::object(), &JsVal::object()).unwrap();
    assert_eq!(prop(&r, "act"), JsVal::Null);
    assert_eq!(prop(&r, "arm"), JsVal::str("no_evidence"));
    assert_eq!(
        keys(&prop(&r, "trace")),
        vec!["spanSec".to_string(), "tickCount".to_string()]
    );
    // tickCount=0 -> no_evidence
    let r = judge_act_level_checked(&d(json!({"spanSec": 10, "tickCount": 0})), &JsVal::object()).unwrap();
    assert_eq!(prop(&r, "act"), JsVal::Null);

    // high dense -> high/near_alive; idle70 does not cap non-force near_alive
    let high = json!({
        "spanSec":120,"tickCount":60,"ticksPerMin":30,"idlePct":0,"maxGapSec":8,
        "buyMedianBnb":0.1,"throughputBnbPerMin":6,"maxDrawdownPct":10,"buyN":35,"sellN":25,
        "totalBuyBnb":3,"totalSellBnb":2.5,"nearSegTickN":8,"nearSegTicksPerMin":16,
        "nearSegBuyMedianBnb":0.1,"nearSegBnbPerMin":5,"nearSegMaxGapSec":6,"nearSegBuyN":5,
        "nearSegSellN":3,"nearSegBuyBnb":2.2,"nearSegSellBnb":1.5,"nearTail10TickN":4,
        "nearTail10BnbPerMin":5.3,"nearPre20BnbPerMin":6.1,"nearTail5TickN":2,
        "nearTail5BuyN":6,"nearTail5BuyBnb":0.6,"nearTail10SellWallets":3,
        "nearTail10BuyN":4,"nearTail10BuyBnb":0.5,"nearPre10GapSec":1,"nearPre10Wallets":6,
        "actWeightedThroughputBnbPerMin":4.5,"burstLastGapSec":null
    });
    let r = judge_act_level(&d(high.clone()), false).unwrap();
    assert_eq!(prop(&r, "act"), JsVal::str("high"));
    assert_eq!(prop(&r, "arm"), JsVal::str("near_alive"));
    let mut high_idle = high.clone();
    high_idle["idlePct"] = json!(70);
    let r = judge_act_level(&d(high_idle), false).unwrap();
    assert_eq!(prop(&r, "act"), JsVal::str("high"));
    assert_eq!(prop(&r, "arm"), JsVal::str("near_alive"));

    // time_structure force: nearSegBpm 5 and weighted 1 < 0.6*5 -> mid/time_structure
    let mut ts = high.clone();
    ts["actWeightedThroughputBnbPerMin"] = json!(1);
    let r = judge_act_level(&d(ts), false).unwrap();
    assert_eq!(prop(&r, "act"), JsVal::str("mid"));
    assert_eq!(prop(&r, "arm"), JsVal::str("time_structure"));

    // coop_dump direct return even with small avg trade / low tpm
    let ultra = json!({
        "spanSec":60,"tickCount":80,"ticksPerMin":80,"idlePct":50,"maxGapSec":8,
        "buyMedianBnb":0.05,"throughputBnbPerMin":7,"maxDrawdownPct":20,"buyN":1,"sellN":79,
        "totalBuyBnb":0.001,"totalSellBnb":6.2,"nearSegTickN":8,"nearSegTicksPerMin":16,
        "nearSegBuyMedianBnb":0.001,"nearSegBnbPerMin":6,"nearSegMaxGapSec":6,
        "nearSegBuyN":5,"nearSegSellN":3,"nearSegBuyBnb":0.001,"nearSegSellBnb":6,
        "nearTail10TickN":4,"nearTail10BnbPerMin":6,"nearPre20BnbPerMin":6,
        "nearTail5TickN":2,"nearTail5BuyN":0,"nearTail5BuyBnb":0,
        "nearTail10SellWallets":71,"nearTail10BuyN":1,"nearTail10BuyBnb":0.001,
        "nearPre10GapSec":1,"nearPre10Wallets":30,"actWeightedThroughputBnbPerMin":2.5,
        "burstLastGapSec":null
    });
    let r = judge_act_level(&d(ultra.clone()), false).unwrap();
    assert_eq!(prop(&r, "act"), JsVal::str("ultra"));
    assert_eq!(prop(&r, "arm"), JsVal::str("coop_dump"));
    let r = judge_act_level(&d(ultra.clone()), true).unwrap();
    assert_eq!(prop(&r, "act"), JsVal::str("ultra"));
    assert_eq!(prop(&r, "arm"), JsVal::str("coop_dump"));

    // sparse_four_legs -> low; sbwBurst=true raises low -> mid/burst_raised
    let sparse = json!({
        "spanSec":120,"tickCount":20,"ticksPerMin":9,"idlePct":30,"maxGapSec":45,
        "buyMedianBnb":0.02,"throughputBnbPerMin":0.5,"maxDrawdownPct":3,"buyN":12,"sellN":8,
        "totalBuyBnb":0.5,"totalSellBnb":0.2
    });
    let r = judge_act_level(&d(sparse.clone()), false).unwrap();
    assert_eq!(prop(&r, "act"), JsVal::str("low"));
    assert_eq!(prop(&r, "arm"), JsVal::str("sparse_four_legs"));
    let r = judge_act_level(&d(sparse.clone()), true).unwrap();
    assert_eq!(prop(&r, "act"), JsVal::str("mid"));
    assert_eq!(prop(&r, "arm"), JsVal::str("burst_raised"));

    // opts.lines override: TPM_SPARSE 0 disables sparse_four -> mid/whole_window
    let opts = obj(vec![
        ("sbwBurst", JsVal::Bool(false)),
        ("lines", obj(vec![("TPM_SPARSE", JsVal::Number(0.0))])),
    ]);
    let r = judge_act_level_checked(&d(sparse.clone()), &opts).unwrap();
    assert_eq!(prop(&r, "act"), JsVal::str("mid"));
    assert_eq!(prop(&r, "arm"), JsVal::str("whole_window"));
    // falsy opts.lines -> defaults (0/null/''/false)
    for falsy in [json!(0), json!(null), json!(""), json!(false)] {
        let opts = obj(vec![("lines", d(falsy))]);
        let r = judge_act_level_checked(&d(sparse.clone()), &opts).unwrap();
        assert_eq!(prop(&r, "act"), JsVal::str("low"));
    }

    // TypeError contract/order
    let err = judge_act_level_checked(&JsVal::Null, &JsVal::Null).unwrap_err();
    assert_eq!(
        err.message,
        "Cannot read properties of null (reading 'sbwBurst')"
    );
    let err = judge_act_level_checked(&JsVal::Null, &JsVal::object()).unwrap_err();
    assert_eq!(
        err.message,
        "Cannot read properties of null (reading 'spanSec')"
    );
    let r = judge_act_level_checked(&JsVal::Undefined, &JsVal::Undefined).unwrap();
    assert_eq!(prop(&r, "arm"), JsVal::str("no_evidence"));
}

#[test]
fn act_front_route_decision_table_and_truthiness() {
    assert_eq!(
        AF_REJECT_PATHS,
        ["reject_low", "reject_ultra", "reject_wash"]
    );
    assert_eq!(
        AF_SKIP_CHEAT_PATHS,
        ["burst_exempt", "restart_exempt", "high_skip"]
    );
    assert!(is_af_reject_path(&JsVal::str("reject_low")));
    assert!(!is_af_reject_path(&JsVal::str("burst_exempt")));
    assert!(is_af_skip_cheat_path(&JsVal::str("high_skip")));
    assert!(!is_af_skip_cheat_path(&JsVal::str("reject_wash")));

    let s = |x: &str| JsVal::str(x);
    let f = JsVal::Bool(false);
    let t = JsVal::Bool(true);
    assert_eq!(act_front_route(&s("low"), &f, &s("none"), &f, &f), "reject_low");
    assert_eq!(act_front_route(&s("low"), &t, &s("none"), &f, &f), "burst_exempt");
    assert_eq!(act_front_route(&s("ultra"), &f, &s("none"), &f, &f), "reject_ultra");
    assert_eq!(act_front_route(&s("ultra"), &t, &s("strong"), &f, &f), "burst_exempt");
    assert_eq!(act_front_route(&s("high"), &f, &s("strong"), &f, &f), "reject_wash");
    assert_eq!(act_front_route(&s("high"), &f, &s("none"), &f, &f), "high_skip");
    assert_eq!(act_front_route(&s("high"), &t, &s("moderate"), &f, &f), "high_skip");
    assert_eq!(act_front_route(&s("high"), &f, &JsVal::Null, &f, &f), "high_skip");
    assert_eq!(act_front_route(&s("mid"), &t, &s("strong"), &f, &f), "mid_full");
    assert_eq!(act_front_route(&s("low"), &f, &s("strong"), &t, &f), "mid_full");
    assert_eq!(act_front_route(&s("low"), &f, &s("strong"), &f, &t), "restart_exempt");
    assert_eq!(
        act_front_route(&s("ultra"), &f, &JsVal::Null, &t, &t),
        "reject_ultra"
    );
    assert_eq!(act_front_route(&JsVal::Null, &f, &s("strong"), &f, &f), "mid_full");
    assert_eq!(act_front_route(&s("LOW"), &f, &s("strong"), &f, &f), "mid_full");
    // truthiness: 0 false / '0' true
    assert_eq!(act_front_route(&s("low"), &JsVal::Number(0.0), &s("none"), &f, &f), "reject_low");
    assert_eq!(act_front_route(&s("low"), &s("0"), &s("none"), &f, &f), "burst_exempt");
    assert_eq!(act_front_route_default(&s("low"), &f, &s("none")), "reject_low");
    assert_eq!(act_front_route_default(&s("mid"), &f, &s("none")), "mid_full");

    // 64 combo sweep: all 7 return values covered, no fail_open.
    let mut seen: Vec<&str> = Vec::new();
    for act in ["low", "ultra", "high", "mid"] {
        for burst in [false, true] {
            for wash in ["strong", "other"] {
                for cold in [false, true] {
                    for restart in [false, true] {
                        let p = act_front_route(
                            &s(act),
                            &JsVal::Bool(burst),
                            &s(wash),
                            &JsVal::Bool(cold),
                            &JsVal::Bool(restart),
                        );
                        assert_ne!(p, "fail_open");
                        if !seen.contains(&p) {
                            seen.push(p);
                        }
                    }
                }
            }
        }
    }
    seen.sort_unstable();
    assert_eq!(
        seen,
        vec![
            "burst_exempt",
            "high_skip",
            "mid_full",
            "reject_low",
            "reject_ultra",
            "reject_wash",
            "restart_exempt",
        ]
    );
}

// ───────────────────────── responders ─────────────────────────

#[test]
fn responders_versions_and_shapes() {
    assert_eq!(factor_model("X"), "factor@X");
    assert_eq!(cheat_factor_levels(&JsVal::Null), JsVal::object());

    let obs = build_factor_observation(
        &d(json!({"equal_amount_split": "strong", "wash_pair": "weak", "activity_level": "low"})),
        &d(json!({"anchorsA": 1})),
    );
    assert_eq!(prop(&prop(&obs, "phenomena"), "equal_amount_split"), JsVal::str("strong"));
    assert_eq!(prop(&prop(&obs, "phenomena"), "coordinated_sell_back"), JsVal::Null);
    assert_eq!(prop(&prop(&obs, "extLevels"), "slow_grind_pump"), JsVal::Null);
    assert_eq!(prop(&prop(&obs, "extLevels"), "wash_pair"), JsVal::str("weak"));
    assert_eq!(
        prop(&prop(&obs, "activityLevel"), "bucket"),
        JsVal::str("low")
    );
    assert_eq!(prop(&prop(&obs, "activityLevel"), "prob"), JsVal::Null);
    assert_eq!(prop(&obs, "bundledDominance"), JsVal::Null);
    assert_eq!(prop(&prop(&obs, "anchors"), "anchorsA"), JsVal::Number(1.0));
    // default args -> empty powers + null activity + {} anchors
    let obs0 = build_factor_observation(&JsVal::Undefined, &JsVal::Undefined);
    assert_eq!(prop(&obs0, "activityLevel"), JsVal::Null);
    assert_eq!(prop(&obs0, "anchors"), JsVal::object());

    let judged = judge_cheat_factor(&JsVal::Null, &JsVal::Undefined).unwrap();
    assert_eq!(prop(&judged, "status"), JsVal::str("analyzed"));
    assert_eq!(prop(&judged, "grade"), JsVal::str("healthy"));
    assert_eq!(prop(&judged, "model"), JsVal::str("factor@CF1"));
    assert_eq!(keys(&judged), vec![
        "status", "grade", "reasons", "levels", "buckets", "anchors", "model"
    ]);
    let judged = judge_cheat_factor(&JsVal::Null, &d(json!({"ruleset": "g23NoE"}))).unwrap();
    assert_eq!(prop(&judged, "rawGrade"), JsVal::str("healthy"));
    assert_eq!(prop(&judged, "ruleset"), JsVal::str("g23NoE"));
    let judged = judge_cheat_factor(&JsVal::Null, &d(json!({"ruleset": "bogus"}))).unwrap();
    assert_eq!(prop(&judged, "rawGrade"), JsVal::Undefined);
    assert_eq!(prop(&judged, "ruleset"), JsVal::Undefined);
    let err = judge_cheat_factor(&JsVal::Null, &JsVal::Null).unwrap_err();
    assert_eq!(err.name, "TypeError");
    assert_eq!(
        err.message,
        "Cannot read properties of null (reading 'ruleset')"
    );

    let bp = answer_buy_point_questions(&JsVal::Null);
    assert_eq!(prop(&bp, "answers"), JsVal::object());
    assert_eq!(prop(&bp, "model"), JsVal::str("factor@BPF3"));
    assert_eq!(prop(&bp, "usage"), JsVal::Null);
}

#[test]
fn responders_act_front_wrappers() {
    let full = aj_full(&JsVal::Null);
    assert_eq!(
        keys(&full),
        vec!["act", "sbw", "wash", "arm", "trace", "model"]
    );
    assert_eq!(prop(&full, "act"), JsVal::Null);
    assert_eq!(prop(&full, "model"), JsVal::str("factor@AF3"));

    let high = d(json!({
        "derived": {
            "spanSec":120,"tickCount":60,"ticksPerMin":30,"idlePct":0,"maxGapSec":8,
            "buyMedianBnb":0.1,"throughputBnbPerMin":6,"maxDrawdownPct":10,"buyN":35,"sellN":25,
            "totalBuyBnb":3,"totalSellBnb":2.5,"nearSegTickN":8,"nearSegTicksPerMin":16,
            "nearSegBuyMedianBnb":0.1,"nearSegBnbPerMin":5,"nearSegMaxGapSec":6,"nearSegBuyN":5,
            "nearSegSellN":3,"nearSegBuyBnb":2.2,"nearSegSellBnb":1.5,"nearTail10TickN":4,
            "nearTail10BnbPerMin":5.3,"nearPre20BnbPerMin":6.1,"nearTail5TickN":2,
            "nearTail5BuyN":6,"nearTail5BuyBnb":0.6,"nearTail10SellWallets":3,
            "nearTail10BuyN":4,"nearTail10BuyBnb":0.5,"nearPre10GapSec":1,"nearPre10Wallets":6,
            "actWeightedThroughputBnbPerMin":4.5,"burstLastGapSec":null
        }
    }));
    let full = aj_full(&high);
    assert_eq!(prop(&full, "act"), JsVal::str("high"));
    assert_eq!(prop(&full, "sbw"), JsVal::str("none"));
    assert_eq!(prop(&full, "wash"), JsVal::Null);
    assert_eq!(prop(&full, "arm"), JsVal::str("near_alive"));
    assert_eq!(prop(&full, "model"), JsVal::str("factor@AF3"));
    let four = judge_act_front_factor(&high);
    assert_eq!(keys(&four), vec!["act", "sbw", "wash", "model"]);
    assert_eq!(prop(&four, "act"), JsVal::str("high"));
}

// ───────────────────────── gate layer core ─────────────────────────

#[test]
fn gate_layer_resolution_usage_plan() {
    let act = resolve_activation_val(&d(json!({"buyPoint": "stuffingOnly"})));
    assert_eq!(prop(&act, "bp"), JsVal::str("stuffingOnly"));
    assert_eq!(prop(&act, "fp"), JsVal::str("all"));
    let usage = gate_usage_val(&act);
    assert_eq!(prop(&usage, "fp"), JsVal::Bool(true));
    assert_eq!(prop(&usage, "tpa"), JsVal::Bool(false));
    assert_eq!(prop(&usage, "af"), JsVal::Bool(true));
    assert_eq!(prop(&usage, "cheat"), JsVal::Bool(true));
    assert_eq!(prop(&usage, "bp"), JsVal::Bool(true));

    let skip = resolve_activation_val(&d(json!({
        "factorCheckArms": "skip", "tpaCheck": "skip", "actFront": "pass",
        "cheatCheck": "skip", "buyPoint": "skip"
    })));
    let usage = gate_usage_val(&skip);
    assert_eq!(prop(&usage, "fp"), JsVal::Bool(false));
    assert_eq!(prop(&usage, "af"), JsVal::Bool(false));
    assert_eq!(prop(&usage, "bp"), JsVal::Bool(false));

    // activation-only arms skip + fpActiveArms non-empty -> fp is used (armed)
    let armed = resolve_activation_val(&d(json!({
        "factorCheckArms": "skip", "factorCheckArmActivate": ["wash_wallet_cluster"],
        "tpaCheck": "skip", "actFront": "pass", "cheatCheck": "skip", "buyPoint": "skip"
    })));
    assert_eq!(
        prop(&armed, "fpActiveArms"),
        JsVal::array(vec![JsVal::str("wash_wallet_cluster")])
    );
    assert_eq!(prop(&gate_usage_val(&armed), "fp"), JsVal::Bool(true));

    // stripConfirmGateSkipArms: only clones/filters when a skip arm is present.
    let pol = d(json!({
        "factorCheckArmActivate": ["wash_wallet_cluster", "mm_multi_wallet_bundle"]
    }));
    let stripped = strip_confirm_gate_skip_arms(&pol).expect("cloned policy");
    assert_eq!(
        prop(&stripped, "factorCheckArmActivate"),
        JsVal::array(vec![JsVal::str("wash_wallet_cluster")])
    );
    assert!(strip_confirm_gate_skip_arms(&d(json!({
        "factorCheckArmActivate": ["wash_wallet_cluster"]
    })))
    .is_none());
    assert!(strip_confirm_gate_skip_arms(&JsVal::Null).is_none());

    // gateLayerBpPlan: skip cheat path -> reached true, writeBpRow depends on prep+full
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
    let plan = gate_layer_bp_plan(&obj(vec![
        ("activation", activation.clone()),
        ("prep", d(json!({"ok": true}))),
        (
            "fp",
            d(json!({"status": "assessed", "pass": true})),
        ),
        ("af", d(json!({"status": "assessed", "path": "burst_exempt"}))),
        ("cheat", d(json!({"grade": "cheat"}))),
    ]));
    assert_eq!(prop(&plan, "reached"), JsVal::Bool(true));
    assert_eq!(prop(&plan, "skipCheat"), JsVal::Bool(true));
    assert_eq!(prop(&plan, "writeBpRow"), JsVal::Bool(true));

    // prep not ok -> writeBpRow false even if reached true
    let plan = gate_layer_bp_plan(&obj(vec![
        ("activation", activation),
        ("prep", d(json!({"ok": false}))),
        ("fp", d(json!({"status": "assessed", "pass": true}))),
        ("af", d(json!({"status": "assessed", "path": "high_skip"}))),
        ("cheat", d(json!({"grade": "healthy"}))),
    ]));
    assert_eq!(prop(&plan, "reached"), JsVal::Bool(true));
    assert_eq!(prop(&plan, "writeBpRow"), JsVal::Bool(false));
}

// ───────────────────────── service defaults ─────────────────────────

#[test]
fn services_default_factor_mode_false() {
    let cheat = CheatCheckService::new(
        &d(json!({"enabled": true})),
        CheatDeps::default(),
    )
    .unwrap();
    assert!(!cheat.factor_mode());
    assert_eq!(cheat.version_js(), JsVal::Null);
    assert!(cheat.enabled());

    let deps = BpDeps::default();
    let bp = BuyPointCheckService::new(&d(json!({"enabled": true})), deps);
    assert!(!bp.factor_mode());
    assert_eq!(bp.version(), JsVal::Null);
    assert!(bp.enabled());

    // cross-spec ownership: module registry constants come from richer-strategy.
    use richer_strategy::strategy::module_registry as mr;
    assert_eq!(
        mr::MODULE_NAMES,
        &[
            "factorCheck",
            "cheatCheck",
            "actFrontGate",
            "buyPointCheck",
            "pointType"
        ]
    );
    assert_eq!(mr::FACTOR_GENERATION_KEY, "v2");
}


#[test]
fn version_constants_reexport_richer_strategy_owner() {
    use richer_strategy::strategy::constants as owner;
    // Values are the owner's constants (single source).
    assert_eq!(FACTOR_PREBUY_VERSION, owner::FACTOR_PREBUY_VERSION);
    assert_eq!(CHEAT_FACTOR_VERSION, owner::CHEAT_FACTOR_VERSION);
    assert_eq!(ACT_FRONT_FACTOR_VERSION, owner::ACT_FRONT_FACTOR_VERSION);
    assert_eq!(BUY_POINT_FACTOR_VERSION, owner::BUY_POINT_FACTOR_VERSION);
    assert_eq!(BUY_POINT_QUESTIONS_VERSION, owner::BUY_POINT_QUESTIONS_VERSION);
    assert_eq!(
        richer_analysis::factor_checks::ACT_FRONT_QUESTIONS_VERSION,
        owner::ACT_FRONT_QUESTIONS_VERSION
    );
    assert_eq!(
        richer_analysis::factor_checks::CHEAT_QUESTIONS_VERSION,
        owner::CHEAT_QUESTIONS_VERSION
    );
    assert_eq!(
        richer_analysis::factor_checks::POINT_TYPE_VERSION,
        owner::POINT_TYPE_VERSION
    );

    // Source lock: no duplicate literal definitions in analysis; modules must
    // re-export from `richer_strategy::strategy::constants`.
    let registry_src = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/factor_checks/registry.rs"
    ));
    assert!(!registry_src.contains("pub const FACTOR_PREBUY_VERSION"));
    assert!(registry_src.contains("richer_strategy::strategy::constants::FACTOR_PREBUY_VERSION"));
    let responders_src = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/factor_checks/responders.rs"
    ));
    for name in [
        "CHEAT_FACTOR_VERSION",
        "ACT_FRONT_FACTOR_VERSION",
        "BUY_POINT_FACTOR_VERSION",
        "BUY_POINT_QUESTIONS_VERSION",
    ] {
        assert!(
            !responders_src.contains(&format!("pub const {}:", name)),
            "local duplicate const {}",
            name
        );
    }
    assert!(responders_src.contains("richer_strategy::strategy::constants"));
    let cheat_types_src = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/cheat_service/types.rs"
    ));
    assert!(!cheat_types_src.contains("pub const CHEAT_FACTOR_VERSION"));
    assert!(!cheat_types_src.contains("pub const ACT_FRONT_FACTOR_VERSION"));
    assert!(cheat_types_src.contains("richer_strategy::strategy::constants"));
    // B5: factorModel owner is factor_checks::responders; no local duplicate.
    assert!(!cheat_types_src.contains("pub fn factor_model"));
    assert!(!cheat_types_src.contains("format!(\"factor@{}"));
    assert!(cheat_types_src.contains("crate::factor_checks::responders::factor_model"));
    // version_js / version_key_str both derive from the CF1 constant owner.
    assert!(cheat_types_src.contains("JsVal::str(CHEAT_FACTOR_VERSION)"));
    assert!(cheat_types_src.contains("CHEAT_FACTOR_VERSION.to_string()"));
    let cheat_service_mod_src = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/cheat_service/mod.rs"
    ));
    assert!(cheat_service_mod_src.contains("pub use types::*"));
    assert_eq!(richer_analysis::cheat_service::factor_model("X"), factor_model("X"));
    assert_eq!(richer_analysis::cheat_service::factor_model("X"), "factor@X");
    let eval_src = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/factor_checks/eval.rs"
    ));
    assert!(!eval_src.contains("\"FP183\""));
    assert!(eval_src.contains("FACTOR_PREBUY_VERSION"));
}
