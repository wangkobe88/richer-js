//! M3 sell-side analysis pure unit tests (profit lock / exits / stall restart / participant profile).

use richer_analysis::jsutil::{decode_fixture, jval, obj_set};
use richer_analysis::sell_side::dip_bounce_exit::*;
use richer_analysis::sell_side::high_profit_no_backing_exit::*;
use richer_analysis::sell_side::participant_profile::*;
use richer_analysis::sell_side::premise_fail_exit::*;
use richer_analysis::sell_side::profit_lock_exit::*;
use richer_analysis::sell_side::stall_restart::*;
use richer_strategy::JsVal;
use serde_json::{json, Value};

fn j(v: Value) -> JsVal {
    decode_fixture(&v).expect("decode_fixture")
}

#[test]
fn sell_side_profit_lock() {
    assert_eq!(PROFIT_LOCK_MCAP_TIERS.len(), 5);
    assert_eq!(PROFIT_LOCK_HIGH_TIER_MIN_MCAP, 15.0);
    assert_eq!(PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC, 90.0);
    assert_eq!(PROFIT_LOCK_TIER_MCAP_KEY, "mcapPeakBnb");
    assert_eq!(PROFIT_LOCK_LEGACY_TIER_MCAP_KEY, "marketCap");
    assert_eq!(PROFIT_LOCK_DRAWDOWN_KEY, "drawdownFromHighestSinceLastBuy");
    let tiers: Vec<(&str, &str, &str, f64)> = PROFIT_LOCK_MCAP_TIERS
        .iter()
        .map(|t| (t.id, t.key, t.name_label, t.drawdown_pct))
        .collect();
    assert_eq!(
        tiers,
        vec![
            ("profitLockExitMega", "Mega", "极高市值≥40", -20.0),
            ("profitLockExitUltra", "Ultra", "超高市值27~40", -25.0),
            ("profitLockExitHigh", "High", "高市值15~27", -30.0),
            ("profitLockExitMid", "Mid", "中高市值10~15", -40.0),
            ("profitLockExitLow", "Low", "低市值10以下", -45.0),
        ]
    );
    assert_eq!(tier_clause(&PROFIT_LOCK_MCAP_TIERS[3]), "mcapPeakBnb >= 10 AND mcapPeakBnb < 15 AND drawdownFromHighestSinceLastBuy <= -40");
    assert_eq!(tier_clause(&PROFIT_LOCK_MCAP_TIERS[0]), "mcapPeakBnb >= 40 AND drawdownFromHighestSinceLastBuy <= -20");
    assert_eq!(tier_clause(&PROFIT_LOCK_MCAP_TIERS[4]), "mcapPeakBnb < 10 AND drawdownFromHighestSinceLastBuy <= -45");
    let cond = build_profit_lock_condition_default();
    assert!(cond.starts_with('(') && cond.ends_with(')'));
    assert_eq!(cond.matches("mcapPeakBnb").count(), 8);
    assert_eq!(cond, build_profit_lock_condition_value(None).unwrap());
    assert_eq!(build_profit_lock_condition_value(Some(&j(json!([])))).unwrap(), "()");
    assert!(is_profit_lock_exit_condition(&cond));
    assert_eq!(profit_lock_tier_basis(Some(&cond)), "mcapPeakBnb");
    let legacy = "(marketCap >= 15 AND drawdownFromHighestSinceLastBuy <= -30)";
    assert!(is_profit_lock_exit_condition(legacy));
    assert_eq!(profit_lock_tier_basis(Some(legacy)), "marketCap");
    // New and legacy signatures do not misidentify dip bounce / mm shape break.
    assert!(!is_profit_lock_exit_condition(DIP_BOUNCE_EXIT_CONDITION));
    assert!(!is_profit_lock_exit_condition("boughtByPointType == 'market_maker_regular_pit' AND mmShapeBrokenStrictSec >= 5"));
    assert!(!is_profit_lock_exit_condition("profitPercent <= -30"));

    // Value-level non-string receivers replicate JS TypeError text (QA §6.3).
    assert_eq!(
        is_profit_lock_exit_condition_value(&j(json!(5))).unwrap_err(),
        "condText.includes is not a function"
    );
    assert_eq!(
        build_profit_lock_condition_value(Some(&j(json!(5)))).unwrap_err(),
        "tiers.map is not a function"
    );
    assert_eq!(
        profit_lock_tier_basis_value(&j(json!(5))).unwrap_err(),
        "condText.includes is not a function"
    );
    let tiers_json = profit_lock_mcap_tiers_json();
    assert_eq!(tiers_json.as_array().unwrap().len(), 5);
    assert_eq!(tiers_json[4]["nameLabel"], json!("低市值10以下"));
    for i in 0..5 {
        let t = &tiers_json[i];
        for k in ["id", "key", "minMcap", "maxMcap", "drawdownPct", "label", "nameLabel"] {
            assert!(t.get(k).is_some(), "tier missing {}", k);
        }
    }
    let legs = profit_lock_sell_legs_json();
    assert_eq!(legs.as_array().unwrap().len(), 5);
    assert_eq!(legs[0]["id"], json!("profitLockExitMega"));
    assert_eq!(legs[0]["action"], json!("sell"));
    assert_eq!(legs[0]["cards"], json!("all"));
    assert_eq!(legs[0]["bypassDebounce"], json!(false));
    assert_eq!(legs[0]["sellDebounce"]["debounceMs"], json!(1500));
    assert_eq!(legs[0]["cooldownSec"], Value::Null);
    assert!(legs[0]["description"].as_str().unwrap().len() > 20);
    assert!(legs[4]["condition"].as_str().unwrap().contains("mcapPeakBnb < 10"));
}

#[test]
fn sell_side_dip_premise_hp() {
    assert_eq!(DIP_BOUNCE_EXIT_BUY_TYPE, "late_pit_shakeout_reclaim");
    assert_eq!(DIP_BOUNCE_EXIT_TRAIL_DRAWDOWN_PCT, -10.0);
    assert_eq!(DIP_BOUNCE_EXIT_MAX_HOLD_SEC, 1800.0);
    assert_eq!(
        DIP_BOUNCE_EXIT_CONDITION,
        "boughtByPointType == 'late_pit_shakeout_reclaim' AND (drawdownFromHighestSinceLastBuy <= -10 OR realHoldDuration >= 1800)"
    );
    let dip = dip_bounce_exit_sell_leg_json();
    assert_eq!(dip["id"], json!("dipBounceExit"));
    assert_eq!(dip["cards"], json!("all"));
    assert_eq!(dip["priority"], json!(0));
    assert_eq!(dip["bypassDebounce"], json!(true));
    assert_eq!(dip["cooldownSec"], Value::Null);
    assert_eq!(dip["condition"], json!(DIP_BOUNCE_EXIT_CONDITION));
    assert!(dip["description"].as_str().unwrap().contains("T387"));
    assert!(is_dip_bounce_exit_leg_condition(DIP_BOUNCE_EXIT_CONDITION));
    assert!(!is_dip_bounce_exit_leg_condition(PROFIT_LOCK_DRAWDOWN_KEY));

    assert_eq!(PREMISE_FAIL_FACTOR, "entryPremiseFailed");
    assert_eq!(PREMISE_FAIL_EXIT_CONDITION, "entryPremiseFailed == 1");
    let pre = premise_fail_exit_sell_leg_json();
    assert_eq!(pre["id"], json!("premiseFailExit"));
    assert_eq!(pre["cards"], json!("all"));
    assert_eq!(pre["bypassDebounce"], json!(true));
    assert_eq!(pre["cooldownSec"], Value::Null);
    assert_eq!(pre["condition"], json!("entryPremiseFailed == 1"));
    assert!(pre["description"].as_str().unwrap().contains("T367"));

    assert_eq!(HIGH_PROFIT_NO_BACKING_SIGNATURE_FACTOR, "famousLifetimeBuyBnb");
    assert_eq!(HIGH_PROFIT_NO_BACKING_MIN_PEAK_PROFIT_PCT, 180.0);
    assert_eq!(HIGH_PROFIT_NO_BACKING_MIN_TOKEN_AGE_SEC, 30.0);
    assert_eq!(HIGH_PROFIT_NO_BACKING_MAX_FAMOUS_LIFETIME_BUY_BNB, 0.47);
    assert_eq!(
        HIGH_PROFIT_NO_BACKING_EXIT_CONDITION,
        "peakProfitPct >= 180 AND tokenAgeSec >= 30 AND famousLifetimeBuyBnb < 0.47"
    );
    let hp = high_profit_no_backing_exit_sell_leg_json();
    assert_eq!(hp["id"], json!("highProfitNoBackingExit"));
    assert_eq!(hp["priority"], json!(2));
    assert_eq!(hp["cooldownSec"], json!(10));
    assert_eq!(hp["cards"], json!("all"));
    assert_eq!(hp["bypassDebounce"], json!(true));
    assert!(hp["description"].as_str().unwrap().contains("P-20261222-0406"));
    assert!(is_high_profit_no_backing_exit_condition(HIGH_PROFIT_NO_BACKING_EXIT_CONDITION));
    assert!(!is_high_profit_no_backing_exit_condition("profitPercent <= -30"));
    assert!(!is_high_profit_no_backing_exit_condition_value(&j(json!(null))));
    assert!(is_high_profit_no_backing_exit_condition_value(&j(json!(HIGH_PROFIT_NO_BACKING_EXIT_CONDITION))));
    let c = high_profit_no_backing_exit_json();
    assert_eq!(c["SIGNATURE_FACTOR"], json!("famousLifetimeBuyBnb"));
    assert_eq!(c["MAX_FAMOUS_LIFETIME_BUY_BNB"], json!(0.47));
}

#[test]
fn stall_restart_eval() {
    assert_eq!(SR_STALL_MIN_SEC, 60.0);
    assert_eq!(SR_EXIT_MIN_BNB, 0.03);
    assert_eq!(SR_EXIT_MAX_SEC, 2.0);
    assert_eq!(SR_EARLY_WALLETS_MIN, 12.0);
    assert_eq!(SR_HOLDER_DUST_BNB, 0.015);
    assert_eq!(SR_HOLDERS_MIN, 6.0);
    assert_eq!(SR_RETENTION_MIN, 0.55);
    assert_eq!(SR_ATH_MAX_PCT, 80.0);
    assert_eq!(SR_VOL_MAX_BNB, 5.0);
    assert_eq!(STALL_RESTART_LEG_KEYS.len(), 11);

    let full = json!({
        "burstLastGapSec": 60, "stallRestartExitSide": "BUY", "stallRestartExitBnb": 0.03,
        "stallRestartExitToAnchorSec": 2, "stallRestartWaveRows": 1, "stallRestartEarlyWallets": 12,
        "stallRestartVolPreBnb": 4.999, "stallRestartHolders": 6, "stallRestartBuyers": 15,
        "stallRestartRetention": 0.55, "athVsLaunchPct": 79.9
    });
    let out = evaluate_stall_restart(&j(full.clone()));
    assert_eq!(out["hit"], json!(true));
    assert_eq!(out["fail"], json!([]));
    assert_eq!(out["legs"].as_object().unwrap().len(), 11);
    assert_eq!(out["legs"]["stallSec"], json!(60));
    assert_eq!(out["legs"]["exitBnb"], json!(0.03));
    assert_eq!(out["legs"]["athVsLaunchPct"], json!(79.9));

    // Boundaries fail one-by-one with exact fail order.
    let mut bad = full.clone();
    bad["burstLastGapSec"] = json!(59);
    bad["stallRestartExitSide"] = json!("Sell");
    bad["stallRestartExitToAnchorSec"] = json!(3);
    bad["stallRestartWaveRows"] = json!(2);
    bad["stallRestartEarlyWallets"] = json!(11);
    bad["stallRestartHolders"] = json!(5);
    bad["stallRestartRetention"] = json!(0.549);
    bad["athVsLaunchPct"] = json!(80);
    bad["stallRestartVolPreBnb"] = json!(5);
    let out = evaluate_stall_restart(&j(bad));
    assert_eq!(out["hit"], json!(false));
    assert_eq!(out["fail"], json!(["stall", "exitBuy", "loneExit", "exitNearAnchor", "earlyWallets", "holders", "retention", "coldStage", "volume"]));

    // exitBnb below line alone fails exitBuy; lowercase "buy" fails.
    let mut bad = full.clone();
    bad["stallRestartExitBnb"] = json!(0.029);
    let out = evaluate_stall_restart(&j(bad));
    assert_eq!(out["fail"], json!(["exitBuy"]));
    let mut bad = full.clone();
    bad["stallRestartExitSide"] = json!("buy");
    assert_eq!(evaluate_stall_restart(&j(bad))["fail"], json!(["exitBuy"]));

    // Falsy d propagates `d && ...` → legs mirror d and all 9 checks fail.
    for (falsy, want_fails) in [(json!(0), 6usize), (json!(false), 9), (json!(""), 9), (json!(null), 9)] {
        let out = evaluate_stall_restart(&j(falsy.clone()));
        assert_eq!(out["hit"], json!(false));
        assert_eq!(out["legs"]["stallSec"], falsy);
        // Numeric 0 passes exitToAnchorSec / ath / volume; non-numeric falsy fails all 9.
        assert_eq!(out["fail"].as_array().unwrap().len(), want_fails);
    }
    let out = evaluate_stall_restart(&j(json!({"$jsUndefined": true})));
    assert_eq!(out["legs"]["stallSec"], json!({"$jsUndefined": true}));
    let out = evaluate_stall_restart(&j(json!({"$jsNumber": "NaN"})));
    assert_eq!(out["hit"], json!(false));
    assert_eq!(out["fail"].as_array().unwrap().len(), 9);
}

#[test]
fn participant_profile_top() {
    let rows = j(json!([
        {"trade_type":"buy","bnb_amount":0.05,"sender_address":null,"trader_address":"0x1A"},
        {"trade_type":"buy","bnb_amount":0.05,"sender_address":"0x2b","trader_address":"0xz"},
        {"trade_type":"sell","bnb_amount":5,"sender_address":"0x3c"},
        {"trade_type":"buy","bnb_amount":0.06,"sender_address":"0x2b"},
        {"trade_type":"buy","bnb_amount":0.04,"sender_address":"0x2b"},
        {"trade_type":"buy","bnb_amount":0.004,"sender_address":"0xdd"}
    ]));
    let out = select_top_buyers_json(&rows, &j(json!({}))).unwrap();
    // sorted desc: 0x2b 0.15, 0x1a 0.05; dust 0xdd 0.004 < 0.01 dropped.
    assert_eq!(out, json!([
        {"wallet": "0x2b", "bnb": 0.15},
        {"wallet": "0x1a", "bnb": 0.05}
    ]));
    let out = select_top_buyers_json(&rows, &j(json!({"topN": 1}))).unwrap();
    assert_eq!(out, json!([{"wallet": "0x2b", "bnb": 0.15}]));
    let out = select_top_buyers_json(&rows, &j(json!({"minBuyBnb": 0}))).unwrap();
    assert_eq!(out.as_array().unwrap().len(), 3);
    assert_eq!(out[2]["wallet"], json!("0xdd"));
    // topN fallback on NaN / negative / 0; float floor.
    assert_eq!(select_top_buyers_json(&rows, &j(json!({"topN": "NaN"}))).unwrap().as_array().unwrap().len(), 2);
    assert_eq!(select_top_buyers_json(&rows, &j(json!({"topN": -1}))).unwrap().as_array().unwrap().len(), 2);
    assert_eq!(select_top_buyers_json(&rows, &j(json!({"topN": 1.9}))).unwrap(), json!([{"wallet": "0x2b", "bnb": 0.15}]));
    // toFixed(4) rounding.
    let out = select_top_buyers_json(&j(json!([
        {"trade_type":"buy","bnb_amount":0.123456,"sender_address":"0xa"}
    ])), &j(json!({}))).unwrap();
    assert_eq!(out[0]["bnb"], json!(0.1235));
    // Falsy non-iterable rows → empty; opts null throws.
    for falsy in [json!(null), json!(false), json!(0), json!("")] {
        assert_eq!(select_top_buyers_json(&j(falsy), &j(json!({}))).unwrap(), json!([]));
    }
    assert_eq!(
        select_top_buyers_json(&rows, &j(json!(null))).unwrap_err(),
        "Cannot read properties of null (reading 'topN')"
    );
    assert_eq!(
        select_top_buyers_json(&j(json!({})), &j(json!({}))).unwrap_err(),
        "(tickRows || []) is not iterable"
    );
}

#[test]
fn participant_profile_aggregate() {
    assert_eq!(PARTICIPANT_PROFILE_VERSION, "PP1");
    assert_eq!(BOT_TAGS, ["gmgn", "gmgn_go", "arbitrager"]);
    assert_eq!(SMALL_LOSER_MIN_USD, -2000.0);
    assert_eq!(DEFAULTS_TOP_N, 10.0);
    assert_eq!(DEFAULTS_MIN_BUY_BNB, 0.01);

    let top = j(json!([
        {"wallet": "0x1", "bnb": 0.15},
        {"wallet": "0x2", "bnb": 0.1},
        {"wallet": "0x3", "bnb": 0.05}
    ]));
    let now = 1_000_000_000.0f64;
    let profiles = j(json!({"$jsMap": [
        ["0x1", {"tags": ["gmgn", "x"], "token_num": 5, "realized_profit": -100, "winrate": 30, "created_at_sec": now - 10.0*86400.0}],
        ["0x2", {"tags": [], "token_num": null, "realized_profit": -3000, "winrate": 50, "created_at_sec": null}]
        // 0x3 miss
    ]}));
    let out = aggregate_participant_profile(&top, &profiles, &j(json!({"nowSec": now}))).unwrap();
    assert_eq!(out["version"], json!("PP1"));
    assert_eq!(out["selected"], json!(3));
    assert_eq!(out["profiled"], json!(2));
    assert_eq!(out["medianTokenNum"], json!(5));
    assert_eq!(out["medianRealizedProfit"], json!(-3000)); // lower median of [-3000, -100]
    assert_eq!(out["medianWinrate"], json!(30)); // lower median of [30,50]
    assert_eq!(out["smallLoserPct"], json!(50)); // -100 only (-3000 not > -2000)
    assert_eq!(out["youngPct"], json!(100)); // 1/1 created_at_sec present
    assert_eq!(out["botTagPct"], json!(50)); // 1/2 hit has gmgn tag
    let wallets = out["wallets"].as_array().unwrap();
    assert_eq!(wallets.len(), 3);
    assert_eq!(wallets[0]["miss"], json!(false));
    assert_eq!(wallets[0]["tags"], json!(["gmgn", "x"]));
    assert_eq!(wallets[0]["tokenNum"], json!(5));
    assert_eq!(wallets[1]["realizedProfit"], json!(-3000));
    assert_eq!(wallets[1]["createdAtSec"], Value::Null);
    assert_eq!(wallets[2], json!({"wallet": "0x3", "buyBnb": 0.05, "miss": true}));

    // No opts / nowSec absent → youngPct null (young not evaluated).
    let out = aggregate_participant_profile(&top, &profiles, &j(json!({}))).unwrap();
    assert_eq!(out["youngPct"], Value::Null);
    // Empty input with null profiles succeeds (profiles accessed lazily per buyer).
    let out = aggregate_participant_profile(&j(json!([])), &j(json!(null)), &j(json!({}))).unwrap();
    assert_eq!(out["selected"], json!(0));
    assert_eq!(out["profiled"], json!(0));
    assert_eq!(out["wallets"], json!([]));
    assert_eq!(out["medianTokenNum"], Value::Null);
    // opts null throws.
    assert_eq!(
        aggregate_participant_profile(&top, &profiles, &j(json!(null))).unwrap_err(),
        "Cannot read properties of null (reading 'nowSec')"
    );
    // profiles missing (null) with nonempty topBuyers throws on .get.
    assert_eq!(
        aggregate_participant_profile(&top, &j(json!(null)), &j(json!({}))).unwrap_err(),
        "Cannot read properties of null (reading 'get')"
    );
    let _ = (&jval, &obj_set);
}
