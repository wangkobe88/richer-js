//! Unit tests for `cheat_shadow_judge` (all branches + trace key order).

use richer_analysis::cheat_shadow_judge::*;
use richer_analysis::jsutil::{decode_fixture, prop};
use richer_strategy::JsVal;
use serde_json::json;

fn d(v: serde_json::Value) -> JsVal {
    decode_fixture(&v).unwrap()
}

fn keys(v: &JsVal) -> Vec<String> {
    match v {
        JsVal::Object(es) => es.iter().map(|(k, _)| k.clone()).collect(),
        _ => Vec::new(),
    }
}

fn check(r: &JsVal, level: Option<f64>, bucket: Option<&str>, branch: &str) {
    match level {
        Some(x) => assert_eq!(prop(r, "level").js_to_number(), x),
        None => assert!(prop(r, "level").is_nullish()),
    }
    match bucket {
        Some(b) => assert_eq!(prop(r, "bucket").js_to_string(), b),
        None => assert!(prop(r, "bucket").is_nullish()),
    }
    assert_eq!(prop(r, "branch").js_to_string(), branch);
}

#[test]
fn shadow_wash_pair_branches() {
    // {} -> unrated (keys missing -> fin null)
    let r = judge_wash_pair_level(&JsVal::object());
    check(&r, None, None, "unrated");
    assert_eq!(
        keys(&prop(&r, "trace")),
        vec!["washPairCount", "washPairSellPct", "washPairBuyPct"]
    );

    // count 0 + null sellPct -> zero_pair (有证据零值)
    let r = judge_wash_pair_level(&d(json!({"washPairCount": 0})));
    check(&r, Some(0.0), Some("none"), "zero_pair");
    // NaN count/sell -> unrated unless raw count === 0
    let r = judge_wash_pair_level(&d(json!({"washPairCount": {"$jsNumber": "NaN"}, "washPairSellPct": 50})));
    check(&r, None, None, "unrated");
    // 0 / 0 -> collision (not zero_pair; both not null)
    let r = judge_wash_pair_level(&d(json!({"washPairCount": 0, "washPairSellPct": 0})));
    check(&r, Some(0.0), Some("none"), "collision");
    // count <= 2 OR sellPct < 10 -> collision
    let r = judge_wash_pair_level(&d(json!({"washPairCount": 2, "washPairSellPct": 90})));
    check(&r, Some(0.0), Some("none"), "collision");
    let r = judge_wash_pair_level(&d(json!({"washPairCount": 3, "washPairSellPct": 9.99})));
    check(&r, Some(0.0), Some("none"), "collision");
    // sporadic: count 3/4 sell>=10 unless strong/moderate conditions
    let r = judge_wash_pair_level(&d(json!({"washPairCount": 3, "washPairSellPct": 15, "washPairBuyPct": 7})));
    check(&r, Some(1.0), Some("weak"), "sporadic");
    assert_eq!(prop(&prop(&r, "trace"), "washPairBuyPct").js_to_number(), 7.0);
    let r = judge_wash_pair_level(&d(json!({"washPairCount": 4, "washPairSellPct": 60})));
    check(&r, Some(1.0), Some("weak"), "sporadic");
    // moderate: count>=5 && sellPct>=25
    let r = judge_wash_pair_level(&d(json!({"washPairCount": 5, "washPairSellPct": 30})));
    check(&r, Some(2.0), Some("moderate"), "evident");
    let r = judge_wash_pair_level(&d(json!({"washPairCount": 5, "washPairSellPct": 24.99})));
    check(&r, Some(1.0), Some("weak"), "sporadic");
    // strong: count>=5 && sellPct>=50
    let r = judge_wash_pair_level(&d(json!({"washPairCount": 10, "washPairSellPct": 95})));
    check(&r, Some(3.0), Some("strong"), "dominant");
    let r = judge_wash_pair_level(&d(json!({"washPairCount": 5, "washPairSellPct": 50})));
    check(&r, Some(3.0), Some("strong"), "dominant");
    // boundary count 4/sell 95 -> weak (count <5)
    let r = judge_wash_pair_level(&d(json!({"washPairCount": 4, "washPairSellPct": 95})));
    check(&r, Some(1.0), Some("weak"), "sporadic");
}

#[test]
fn shadow_insider_branches() {
    let r = judge_insider_level(&JsVal::object());
    check(&r, None, None, "unrated");
    assert_eq!(
        keys(&prop(&r, "trace")),
        vec![
            "insiderSellPct",
            "insiderSellBuyPct",
            "insiderSellWallets",
            "noBuySellWalletsExCreator",
            "noBuySellVolumePctExCreator"
        ]
    );
    // Missing any of sell/buy/wallets -> unrated
    let r = judge_insider_level(&d(json!({"insiderSellPct": 30, "insiderSellBuyPct": 30})));
    check(&r, None, None, "unrated");
    // wallets === 0 -> none/no_group
    let r = judge_insider_level(&d(json!({"insiderSellPct": 30, "insiderSellBuyPct": 30, "insiderSellWallets": 0})));
    check(&r, Some(0.0), Some("none"), "no_group");
    // solo exempt: 1 solo wallet, volume < 15
    let r = judge_insider_level(&d(json!({
        "insiderSellPct": 75, "insiderSellBuyPct": 20, "insiderSellWallets": 1,
        "noBuySellWalletsExCreator": 1, "noBuySellVolumePctExCreator": 14
    })));
    check(&r, Some(1.0), Some("weak"), "solo_exempt");
    let r = judge_insider_level(&d(json!({
        "insiderSellPct": 8, "insiderSellBuyPct": 20, "insiderSellWallets": 1,
        "noBuySellWalletsExCreator": 1, "noBuySellVolumePctExCreator": 14
    })));
    check(&r, Some(0.0), Some("none"), "solo_exempt_none");
    // volume exactly 15 -> not exempt; sell>=10 -> moderate
    let r = judge_insider_level(&d(json!({
        "insiderSellPct": 75, "insiderSellBuyPct": 20, "insiderSellWallets": 1,
        "noBuySellWalletsExCreator": 1, "noBuySellVolumePctExCreator": 15
    })));
    check(&r, Some(2.0), Some("moderate"), "evident");
    let r = judge_insider_level(&d(json!({
        "insiderSellPct": 75, "insiderSellBuyPct": 20, "insiderSellWallets": 1,
        "noBuySellWalletsExCreator": 1, "noBuySellVolumePctExCreator": 20
    })));
    check(&r, Some(2.0), Some("moderate"), "evident");
    // network strong: wallets>=2, sell>=25, buy>=25
    let r = judge_insider_level(&d(json!({"insiderSellPct": 30, "insiderSellBuyPct": 30, "insiderSellWallets": 3})));
    check(&r, Some(3.0), Some("strong"), "network_dominant");
    // buy 25 boundary strong; buy 24.9 -> moderate
    let r = judge_insider_level(&d(json!({"insiderSellPct": 25, "insiderSellBuyPct": 25, "insiderSellWallets": 2})));
    check(&r, Some(3.0), Some("strong"), "network_dominant");
    let r = judge_insider_level(&d(json!({"insiderSellPct": 25, "insiderSellBuyPct": 24.9, "insiderSellWallets": 2})));
    check(&r, Some(2.0), Some("moderate"), "evident");
    // single wallet sell 30 buy 30 -> moderate (network needs >=2)
    let r = judge_insider_level(&d(json!({"insiderSellPct": 30, "insiderSellBuyPct": 30, "insiderSellWallets": 1})));
    check(&r, Some(2.0), Some("moderate"), "evident");
    // sell <10 -> weak sporadic
    let r = judge_insider_level(&d(json!({"insiderSellPct": 9.9, "insiderSellBuyPct": 4, "insiderSellWallets": 2})));
    check(&r, Some(1.0), Some("weak"), "sporadic");
    // NaN fields -> unrated
    let r = judge_insider_level(&d(json!({
        "insiderSellPct": {"$jsNumber": "NaN"}, "insiderSellBuyPct": 30, "insiderSellWallets": 2
    })));
    check(&r, None, None, "unrated");
}

#[test]
fn shadow_code_levels_shape_and_constants() {
    let out = judge_code_levels(&d(json!({"washPairCount": 0})));
    assert_eq!(keys(&out), vec!["washPair", "insiderSupplySell"]);
    check(&prop(&out, "washPair"), Some(0.0), Some("none"), "zero_pair");
    check(&prop(&out, "insiderSupplySell"), None, None, "unrated");
    assert_eq!(LEVEL_BUCKETS, ["none", "weak", "moderate", "strong"]);
    assert_eq!(WASH_LEVEL_MIN_COUNT_WEAK, 3.0);
    assert_eq!(INSIDER_SOLO_VOLUME_PCT_EXEMPT, 15.0);
}
