//! JS-semantics quirk tests for M3 `factor_checks`.
//!
//! Locks: missing vs null vs undefined, TypeError messages, non-finite
//! (`NaN` / `±Infinity`) handling, truthiness, option precedence, gate-row
//! triple invariants, pruneInactive, confirm-gate strip, and AF3 opts quirks.

use richer_analysis::factor_checks::act_judge::{
    judge_act_level_checked, judge_stall_burst_wave_checked,
};
use richer_analysis::factor_checks::arms::{
    eval_explicit_arm, eval_regular_arm, judge_famous_danger, last_min_buy_stats_all,
};
use richer_analysis::cheat_service::{CheatCheckService, ServiceDeps as CheatDeps};
use richer_analysis::factor_checks::eval::evaluate_factor_pre_buy;
use richer_analysis::factor_checks::gates::{
    filter_arms_by_class, gate_activated, build_factor_gates,
};
use richer_analysis::factor_checks::registry::{
    factor_gate_category_val, strip_confirm_gate_skip_arms,
};
use richer_analysis::factor_checks::responders::{judge_cheat_factor, judge_act_front_factor_full};
use richer_analysis::jsutil::{decode_fixture, prop};
use richer_strategy::JsVal;
use serde_json::{json, Value};

fn d(v: Value) -> JsVal {
    decode_fixture(&v).unwrap()
}

fn obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(entries)
}

fn arr(v: &JsVal) -> Vec<JsVal> {
    match v {
        JsVal::Array(a) => a.as_ref().clone(),
        _ => Vec::new(),
    }
}

fn eval_opts(snapshot: Value, opts: Value) -> Result<JsVal, richer_analysis::engine_contract::JsThrowError> {
    evaluate_factor_pre_buy(&d(snapshot), &d(opts))
}

#[test]
fn missing_null_undefined_and_type_errors() {
    // opts null is not defaulted (only undefined is): reading enableFamous throws.
    let e = eval_opts(json!({}), json!(null)).unwrap_err();
    assert_eq!(e.name, "TypeError");
    assert_eq!(
        e.message,
        "Cannot read properties of null (reading 'enableFamous')"
    );
    // undefined opts works (default {}).
    let r = eval_opts(json!({}), json!({"$jsUndefined": true})).unwrap();
    assert_eq!(prop(&r, "pass"), JsVal::Bool(true));
    assert_eq!(prop(&r, "version"), JsVal::str("FP183"));
    assert_eq!(arr(&prop(&r, "gates")).len(), 119);
    // snapshot null/undefined -> famous judge reads buyDerived -> TypeError.
    let e = eval_opts(json!(null), json!({})).unwrap_err();
    assert_eq!(e.message, "Cannot read properties of null (reading 'buyDerived')");
    let e = eval_opts(json!({"$jsUndefined": true}), json!({})).unwrap_err();
    assert_eq!(
        e.message,
        "Cannot read properties of undefined (reading 'buyDerived')"
    );
    let e = judge_famous_danger(&JsVal::Undefined).unwrap_err();
    assert_eq!(
        e.message,
        "Cannot read properties of undefined (reading 'buyDerived')"
    );

    // enableFamous false disables the famous branch (snapshot malformed still fine).
    let r = eval_opts(json!({}), json!({"enableFamous": false})).unwrap();
    assert_eq!(prop(&prop(&r, "famous"), "branch"), JsVal::str("disabled"));
    assert_eq!(prop(&prop(&r, "famous"), "hit"), JsVal::Number(0.0));
    // enableFamous 0 is not === false -> stays enabled (roster_missing).
    let r = eval_opts(json!({}), json!({"enableFamous": 0})).unwrap();
    assert_eq!(prop(&prop(&r, "famous"), "branch"), JsVal::str("roster_missing"));

    // armAllow non-array is ignored; empty array equals default.
    let r = eval_opts(json!({}), json!({"armAllow": "wash_wallet_cluster"})).unwrap();
    assert_eq!(prop(&r, "pass"), JsVal::Bool(true));
    let r = eval_opts(json!({}), json!({"armAllow": []})).unwrap();
    assert_eq!(prop(&r, "pass"), JsVal::Bool(true));

    // factorGateCategory non-string coercion (JS hasOwnProperty string key)
    assert_eq!(factor_gate_category_val(&JsVal::Number(123.0)), JsVal::Null);
    assert_eq!(
        factor_gate_category_val(&JsVal::str("wash_wallet")),
        JsVal::str("anti_cheat")
    );

    // responders errors
    let e = judge_cheat_factor(&JsVal::Null, &JsVal::Null).unwrap_err();
    assert_eq!(e.message, "Cannot read properties of null (reading 'ruleset')");
    let e = judge_act_level_checked(&JsVal::Null, &JsVal::Null).unwrap_err();
    assert_eq!(e.message, "Cannot read properties of null (reading 'sbwBurst')");
    let e = judge_stall_burst_wave_checked(&JsVal::Null, &JsVal::Null).unwrap_err();
    assert_eq!(e.message, "Cannot read properties of null (reading 'lines')");
}

#[test]
fn non_finite_number_quirks_no_finite_vs_finite_arms() {
    // Six no-finite arms accept Infinity (typeof number, no Number.isFinite guard).
    let inf = json!({"$jsNumber": "Infinity"});
    let nan = json!({"$jsNumber": "NaN"});
    let neg_inf = json!({"$jsNumber": "-Infinity"});

    let arm = |code: &str, tf: Value| eval_explicit_arm(code, &d(tf), &JsVal::object());
    // wash_wallet_cluster: ratio > 80 && wash >= 6
    let r = arm("wash_wallet_cluster", json!({"buyCountRatioPct": inf, "washWalletCount": 6}));
    assert_eq!(prop(&r, "hit"), JsVal::Bool(true));
    let r = arm("wash_wallet_cluster", json!({"buyCountRatioPct": nan, "washWalletCount": 6}));
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));
    let r = arm("wash_wallet_cluster", json!({"buyCountRatioPct": neg_inf, "washWalletCount": 6}));
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));

    // split_buy_mid: bnb >=0.3 && <1; Infinity/NaN -> false
    let r = arm("split_buy_mid", json!({"splitBuyBnb90": inf}));
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));
    let r = arm("split_buy_mid", json!({"splitBuyBnb90": nan}));
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));

    // gap_split_shape: no finite guard -> Infinity hits all thresholds
    let r = arm(
        "gap_split_shape",
        json!({"legMaxGapSec": inf, "legGapRatioPct": inf, "legPrePostBuyRatioPct": inf}),
    );
    assert_eq!(prop(&r, "hit"), JsVal::Bool(true));
    let r = arm(
        "gap_split_shape",
        json!({"legMaxGapSec": inf, "legGapRatioPct": nan, "legPrePostBuyRatioPct": inf}),
    );
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));

    // late_reheat: no finite guard -> Infinity hit; NaN no
    let r = arm("late_reheat", json!({"tokenAgeSec": inf, "actTotalBnb30s": inf}));
    assert_eq!(prop(&r, "hit"), JsVal::Bool(true));
    let r = arm("late_reheat", json!({"tokenAgeSec": inf, "actTotalBnb30s": nan}));
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));

    // holder_trend_loss: regular arm chain (no finite guard) -> -Infinity <= thresholds hits
    let tf = d(json!({"holderTrendSlope": neg_inf, "holderTrendGrowthRatio": neg_inf}));
    let r = eval_regular_arm("holder_trend_loss", &tf);
    assert_eq!(prop(&r, "hit"), JsVal::Bool(true));

    // launch_bundle_dom: no finite guard -> Infinity domPct hits; string fails typeof
    let snap_inf = d(json!({"buyDerived": {"launchSquad": {"domPct": inf}}}));
    let r = eval_explicit_arm("launch_bundle_dom", &JsVal::object(), &snap_inf);
    assert_eq!(prop(&r, "hit"), JsVal::Bool(true));
    let snap_str = d(json!({"buyDerived": {"launchSquad": {"domPct": "Infinity"}}}));
    let r = eval_explicit_arm("launch_bundle_dom", &JsVal::object(), &snap_str);
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));

    // finite-guarded arm: Infinity/string -> false, NaN -> false
    let r = arm("mm_giant_buy_block", json!({"maxBlockBuyBnb": inf}));
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));
    let r = arm("mm_giant_buy_block", json!({"maxBlockBuyBnb": "3.2"}));
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));
    let r = arm("mm_giant_buy_block", json!({"maxBlockBuyBnb": nan}));
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));
}

#[test]
fn dust_padded_crowd_complement_and_quirk() {
    // 5 tiny buys (0.01 BNB) in the last 60s => all-window hit.
    let ticks: Vec<Value> = (1..=5)
        .map(|i| json!({"dt": i, "side": "BUY", "bnb": 0.01}))
        .collect();
    let snap = d(json!({"ticks": ticks}));
    // base no-hit (buyCount60s=4) => dust arm hits.
    let tf = d(json!({"buyCount60s": 4, "tinyBuySharePct60s": 75}));
    let r = eval_explicit_arm("dust_padded_crowd", &tf, &snap);
    assert_eq!(prop(&r, "hit"), JsVal::Bool(true));
    assert_eq!(prop(&r, "baseHit"), JsVal::Bool(false));
    assert_eq!(prop(&r, "allN"), JsVal::Number(5.0));
    assert_eq!(prop(&r, "tinyShareAllPct"), JsVal::Number(100.0));
    // base hit => dust arm is complement false.
    let tf = d(json!({"buyCount60s": 5, "tinyBuySharePct60s": 75}));
    let r = eval_explicit_arm("dust_padded_crowd", &tf, &snap);
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));
    assert_eq!(prop(&r, "baseHit"), JsVal::Bool(true));
    // capped is deliberately NOT checked by lastMinBuyStatsAll (Q14 quirk).
    let snap_capped = d(json!({
        "ticks": [
            {"dt": 1, "side": "BUY", "bnb": 0.01},
            {"dt": 2, "side": "BUY", "bnb": 0.01},
            {"dt": 3, "side": "BUY", "bnb": 0.01},
            {"dt": 4, "side": "BUY", "bnb": 0.01},
            {"dt": 5, "side": "BUY", "bnb": 0.01}
        ],
        "capped": true
    }));
    let tf = d(json!({"buyCount60s": 4, "tinyBuySharePct60s": 75}));
    let r = eval_explicit_arm("dust_padded_crowd", &tf, &snap_capped);
    assert_eq!(prop(&r, "hit"), JsVal::Bool(true));
    // no ticks -> lastMinBuyStatsAll null -> dust arm false
    assert_eq!(last_min_buy_stats_all(&JsVal::object()), JsVal::Null);
    let r = eval_explicit_arm("dust_padded_crowd", &tf, &JsVal::object());
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));
}

#[test]
fn mm_pure_pair_share_exemption_branches() {
    // Typical-mm exemption: all five clauses + share >= 92.
    let typical = json!({
        "bundle2WalletBnbSharePct": 92,
        "blockGapLe1Pct16": 90,
        "maxBlockBuyBnb": 0.55,
        "blockLiquidityCv": 0.65,
        "blockLiquidityMedBnb": 0.4,
        "bigBuyersCount": 4
    });
    let r = eval_explicit_arm("mm_pure_pair_share", &d(typical), &JsVal::object());
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));
    assert_eq!(prop(&r, "exempt"), JsVal::Bool(true));
    assert_eq!(prop(&r, "exemptBy"), JsVal::str("typical_mm"));

    // One clause out of range (maxBlockBuyBnb 0.81 > 0.8) -> no exemption -> hit.
    let mut bad = json!({
        "bundle2WalletBnbSharePct": 92,
        "blockGapLe1Pct16": 90,
        "maxBlockBuyBnb": 0.81,
        "blockLiquidityCv": 0.65,
        "blockLiquidityMedBnb": 0.4,
        "bigBuyersCount": 4
    });
    let r = eval_explicit_arm("mm_pure_pair_share", &d(bad.clone()), &JsVal::object());
    assert_eq!(prop(&r, "hit"), JsVal::Bool(true));
    assert_eq!(prop(&r, "exemptBy"), JsVal::Null);

    // Solo-sell exemption: solo>=0.8 && netLong>=62 && speed<=1000 && legSec>=2.
    bad = json!({
        "bundle2WalletBnbSharePct": 92,
        "singleSellerBlockSellBnb": 0.8,
        "tradesNetBuyRatioLongWin": 62,
        "riseSpeed": 1000,
        "riseLegSec": 2
    });
    let r = eval_explicit_arm("mm_pure_pair_share", &d(bad), &JsVal::object());
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));
    assert_eq!(prop(&r, "exemptBy"), JsVal::str("solo_sell"));
    // Share below threshold short-circuits to non-exempt (even if exempt keys match).
    let below = json!({
        "bundle2WalletBnbSharePct": 91.99,
        "blockGapLe1Pct16": 90,
        "maxBlockBuyBnb": 0.6,
        "blockLiquidityCv": 0.5,
        "blockLiquidityMedBnb": 0.5,
        "bigBuyersCount": 5
    });
    let r = eval_explicit_arm("mm_pure_pair_share", &d(below), &JsVal::object());
    assert_eq!(prop(&r, "hit"), JsVal::Bool(false));
    assert_eq!(prop(&r, "exempt"), JsVal::Bool(false));
    assert_eq!(prop(&r, "exemptBy"), JsVal::Null);
}

#[test]
fn evaluate_option_precedence_and_prune_invariants() {
    // Both arms hit; armAllow wins over armAdd.
    let tf = json!({"maxBlockBuyBnb": 3.2, "buyCountRatioPct": 90, "washWalletCount": 6});
    let opts = json!({
        "trendFactors": tf,
        "armAllow": ["mm_giant_buy_block"],
        "armAdd": ["wash_wallet_cluster"],
        "enableFamous": false
    });
    let r = eval_opts(json!({}), opts).unwrap();
    assert_eq!(prop(&r, "pass"), JsVal::Bool(false));
    assert_eq!(prop(&r, "reason"), JsVal::str("mm_giant_buy_block"));
    assert_eq!(
        arr(&prop(&r, "arms")),
        vec![JsVal::str("mm_giant_buy_block")]
    );
    // rawHits deduped in gate order; with prune (default false) all 119 gates present
    // and the hit wash gate also records its code in rawHits even though not allowed.
    let raw = arr(&prop(&r, "rawHits"));
    assert!(raw.iter().any(|x| x == &JsVal::str("mm_giant_buy_block")));
    assert_eq!(arr(&prop(&r, "gates")).len(), 119);

    // pruneInactiveArms leaves only activated rows and keeps reason/arms identical.
    let opts = json!({
        "trendFactors": tf,
        "armAllow": ["mm_giant_buy_block"],
        "pruneInactiveArms": true,
        "enableFamous": false
    });
    let pr = eval_opts(json!({}), opts).unwrap();
    assert_eq!(prop(&pr, "pass"), JsVal::Bool(false));
    assert_eq!(prop(&pr, "reason"), JsVal::str("mm_giant_buy_block"));
    let gates = arr(&prop(&pr, "gates"));
    assert!(!gates.is_empty() && gates.len() < 119);
    assert!(gates
        .iter()
        .all(|g| matches!(prop(g, "activated"), JsVal::Bool(true))));
    for g in &gates {
        assert!(matches!(prop(g, "source"), JsVal::String(_)));
        assert_eq!(prop(g, "group"), JsVal::str("fp"));
        assert_eq!(prop(g, "source"), JsVal::str("gate"));
        assert!(matches!(prop(g, "hit"), JsVal::Bool(true) | JsVal::Bool(false) | JsVal::Null));
        assert!(matches!(prop(g, "blocked"), JsVal::Bool(_)));
    }
    // Gate-row triple invariant: blocked => hit && activated; pass == no blocked.
    let r_all = {
        let opts = json!({"trendFactors": tf, "enableFamous": false});
        eval_opts(json!({}), opts).unwrap()
    };
    let gs = arr(&prop(&r_all, "gates"));
    assert_eq!(gs.len(), 119);
    for g in &gs {
        if matches!(prop(g, "blocked"), JsVal::Bool(true)) {
            assert_eq!(prop(g, "hit"), JsVal::Bool(true));
            assert_eq!(prop(g, "activated"), JsVal::Bool(true));
        }
    }
    let pass = matches!(prop(&r_all, "pass"), JsVal::Bool(true));
    assert_eq!(
        pass,
        !gs.iter()
            .any(|g| matches!(prop(g, "blocked"), JsVal::Bool(true)))
    );

    // armExempt removes from allow; empty effective arms => pass with reason null.
    let opts = json!({
        "trendFactors": tf,
        "armAllow": ["wash_wallet_cluster"],
        "armExempt": ["wash_wallet_cluster"],
        "enableFamous": false
    });
    let r = eval_opts(json!({}), opts).unwrap();
    assert_eq!(prop(&r, "pass"), JsVal::Bool(true));
    assert_eq!(prop(&r, "reason"), JsVal::Null);
    assert!(arr(&prop(&r, "arms")).is_empty());

    // add-only mode: wash hit but not added => still pass; added giant => blocked.
    let opts = json!({
        "trendFactors": tf,
        "armAdd": ["mm_giant_buy_block"],
        "pruneInactiveArms": true,
        "enableFamous": false
    });
    let r = eval_opts(json!({}), opts).unwrap();
    assert_eq!(prop(&r, "pass"), JsVal::Bool(false));
    assert_eq!(prop(&r, "reason"), JsVal::str("mm_giant_buy_block"));
    let gs = arr(&prop(&r, "gates"));
    // Regular gates (fam_holding, holder_trend_loss) stay activated; only added explicit arm.
    let ids: Vec<String> = gs
        .iter()
        .map(|g| prop(g, "id").js_to_string())
        .collect();
    assert_eq!(ids.len(), 3);
    assert!(ids.contains(&"fam_holding".to_string()));
    assert!(ids.contains(&"holder_trend_loss".to_string()));
    assert!(ids.contains(&"mm_giant_buy_block".to_string()));
    let giant = gs
        .iter()
        .find(|g| prop(g, "id") == JsVal::str("mm_giant_buy_block"))
        .unwrap();
    assert_eq!(prop(giant, "hit"), JsVal::Bool(true));
    assert_eq!(prop(giant, "activated"), JsVal::Bool(true));
    assert_eq!(prop(giant, "blocked"), JsVal::Bool(true));
    assert_eq!(prop(giant, "code"), JsVal::str("mm_giant_buy_block"));

    // armClass 'cheat': empty cheat set, only added explicit arms survive.
    let r = eval_opts(
        json!({}),
        json!({
            "trendFactors": tf,
            "armClass": "cheat",
            "armAdd": ["wash_wallet_cluster"],
            "enableFamous": false
        }),
    )
    .unwrap();
    assert_eq!(prop(&r, "armClass"), JsVal::str("cheat"));
    assert_eq!(prop(&r, "pass"), JsVal::Bool(false));
    assert_eq!(prop(&r, "reason"), JsVal::str("wash_wallet_cluster"));
    // garbage armClass behaves as null (no armClass key)
    let r = eval_opts(json!({}), json!({"armClass": "garbage", "enableFamous": false})).unwrap();
    assert_eq!(prop(&r, "armClass"), JsVal::Undefined);

    // filterArmsByClass direct: allow filters exempt; add drops unadded activation-only.
    let parts = d(json!({"arms": ["wash_wallet_cluster", "mm_giant_buy_block"], "famousReason": null}));
    let f = filter_arms_by_class(
        &parts,
        &JsVal::Null,
        &d(json!(["wash_wallet_cluster"])),
        &d(json!(["wash_wallet_cluster", "mm_giant_buy_block"])),
        &JsVal::Null,
    );
    assert_eq!(prop(&f, "arms"), d(json!(["mm_giant_buy_block"])));
    assert_eq!(prop(&f, "reason"), JsVal::str("mm_giant_buy_block"));
    let f = filter_arms_by_class(
        &parts,
        &JsVal::Null,
        &JsVal::array(vec![]),
        &JsVal::Null,
        &d(json!(["mm_giant_buy_block"])),
    );
    assert_eq!(prop(&f, "arms"), d(json!(["mm_giant_buy_block"])));
    assert_eq!(prop(&f, "reason"), JsVal::str("mm_giant_buy_block"));
    // famousReason survives when not exempt; exempt nulls it out.
    let parts_fam = d(json!({"arms": [], "famousReason": "fam_holding_thin"}));
    let f = filter_arms_by_class(
        &parts_fam,
        &JsVal::Null,
        &JsVal::array(vec![]),
        &JsVal::Null,
        &JsVal::Null,
    );
    assert_eq!(prop(&f, "reason"), JsVal::str("fam_holding_thin"));
    let f = filter_arms_by_class(
        &parts_fam,
        &JsVal::Null,
        &d(json!(["fam_holding_thin"])),
        &JsVal::Null,
        &JsVal::Null,
    );
    assert_eq!(prop(&f, "reason"), JsVal::Null);
    // allow=[] is truthy in JS -> allow branch yields empty arms/reason null.
    let f = filter_arms_by_class(
        &parts,
        &JsVal::Null,
        &JsVal::array(vec![]),
        &d(json!([])),
        &JsVal::Null,
    );
    assert_eq!(prop(&f, "arms"), JsVal::array(vec![]));
    assert_eq!(prop(&f, "reason"), JsVal::Null);
    // armClass='cheat' + allow non-empty: allow branch runs first (regular allowed survives).
    let f = filter_arms_by_class(
        &d(json!({"arms": ["holder_trend_loss"], "famousReason": null})),
        &JsVal::str("cheat"),
        &JsVal::array(vec![]),
        &d(json!(["holder_trend_loss"])),
        &JsVal::Null,
    );
    assert_eq!(prop(&f, "arms"), d(json!(["holder_trend_loss"])));
    assert_eq!(prop(&f, "reason"), JsVal::str("holder_trend_loss"));
}

#[test]
fn confirm_gate_skip_strip_and_gate_activation_semantics() {
    // Only clones/filters when a confirm-gate skip arm is present.
    let pol = d(json!({
        "factorCheckArms": "allow", "factorCheckArmActivate": ["mm_exact_roundtrip", "wash_wallet_cluster"]
    }));
    let stripped = strip_confirm_gate_skip_arms(&pol).expect("cloned");
    assert_eq!(
        prop(&stripped, "factorCheckArmActivate"),
        d(json!(["wash_wallet_cluster"]))
    );
    // original preserved untouched
    assert_eq!(
        prop(&pol, "factorCheckArmActivate"),
        d(json!(["mm_exact_roundtrip", "wash_wallet_cluster"]))
    );
    // same-ref (None) cases: falsy policy, missing key, non-array key, no skip arm
    assert!(strip_confirm_gate_skip_arms(&JsVal::Null).is_none());
    assert!(strip_confirm_gate_skip_arms(&JsVal::object()).is_none());
    assert!(strip_confirm_gate_skip_arms(&d(json!({"factorCheckArmActivate": "mm_exact_roundtrip"}))).is_none());
    assert!(strip_confirm_gate_skip_arms(&d(json!({"factorCheckArmActivate": []}))).is_none());
    // Empty after filtering still returns a new policy (was present skip arm).
    let only_skip = d(json!({"factorCheckArmActivate": ["mm_exact_roundtrip"]}));
    let stripped = strip_confirm_gate_skip_arms(&only_skip).expect("cloned");
    assert_eq!(prop(&stripped, "factorCheckArmActivate"), JsVal::array(vec![]));

    // gateActivated: regular arms always active; activation-only need allow/add;
    // allow wins over add; exempt does not activate by itself.
    let null = JsVal::Null;
    let allow = d(json!(["wash_wallet_cluster"]));
    let add = d(json!(["mm_exact_roundtrip"]));
    assert!(!gate_activated("wash_wallet", &null, &null, &null, &null));
    assert!(gate_activated("wash_wallet", &null, &null, &allow, &null));
    assert!(!gate_activated("mm_exact_roundtrip", &null, &null, &allow, &add));
    assert!(gate_activated("mm_exact_roundtrip", &null, &null, &null, &add));
    assert!(gate_activated("fam_holding", &null, &null, &null, &null));
    assert!(gate_activated("holder_trend_loss", &null, &null, &null, &null));

    // buildFactorGates has no 'trend' group rows and all 119 category-bearing rows.
    let rows = build_factor_gates(&d(json!({"gatePolicy": {"armClass": null, "exempt": null, "blocking": [], "reason": null, "allow": null, "addOnly": null}})));
    assert_eq!(rows.len(), 119);
    for r in &rows {
        assert_ne!(prop(r, "group"), JsVal::str("trend"));
        assert_eq!(prop(r, "group"), JsVal::str("fp"));
        assert_eq!(prop(r, "source"), JsVal::str("gate"));
        assert!(matches!(prop(r, "category"), JsVal::String(_)));
    }
}

#[test]
fn act_judge_opts_truthiness_and_override_keys() {
    // opts.lines truthy object overrides named line only; unknown keys ignored.
    let sparse = json!({
        "spanSec": 120, "tickCount": 20, "ticksPerMin": 9, "idlePct": 30,
        "maxGapSec": 45, "buyMedianBnb": 0.02, "throughputBnbPerMin": 0.5,
        "maxDrawdownPct": 3, "buyN": 12, "sellN": 8, "totalBuyBnb": 0.5,
        "totalSellBnb": 0.2
    });
    let opts = obj(vec![
        ("sbwBurst", JsVal::Bool(false)),
        (
            "lines",
            obj(vec![
                ("TPM_SPARSE", JsVal::Number(0.0)),
                ("UNKNOWN", JsVal::Number(999.0)),
            ]),
        ),
    ]);
    let r = judge_act_level_checked(&d(sparse.clone()), &opts).unwrap();
    assert_eq!(prop(&r, "act"), JsVal::str("mid"));
    assert_eq!(prop(&r, "arm"), JsVal::str("whole_window"));
    // Only undefined opts uses default {}; null throws; truthy non-object opts
    // still reads properties via boxing semantics (JS): sbwBurst false, lines default.
    let r = judge_act_level_checked(&d(sparse.clone()), &JsVal::Bool(true)).unwrap();
    assert_eq!(prop(&r, "act"), JsVal::str("low"));
    // opts.lines is a string (truthy, non-object) -> Object.assign({}, LINES, 'x')
    // copies indices '0','1'... as unknown keys, leaving LINES intact.
    let opts = obj(vec![("lines", JsVal::str("ab"))]);
    let r = judge_act_level_checked(&d(sparse.clone()), &opts).unwrap();
    assert_eq!(prop(&r, "act"), JsVal::str("low"));
    // sbwBurst must be strictly true boolean (truthy 1 does not raise low).
    let opts = obj(vec![("sbwBurst", JsVal::Number(1.0))]);
    let r = judge_act_level_checked(&d(sparse.clone()), &opts).unwrap();
    assert_eq!(prop(&r, "act"), JsVal::str("low"));
    let opts = obj(vec![("sbwBurst", JsVal::Bool(true))]);
    let r = judge_act_level_checked(&d(sparse.clone()), &opts).unwrap();
    assert_eq!(prop(&r, "act"), JsVal::str("mid"));
    assert_eq!(prop(&r, "arm"), JsVal::str("burst_raised"));

    // judgeActFrontFactorFull ignores wash (null) and passes derived through.
    // snapshot defaults only when null/undefined/falsy; snapshot {} -> derived null.
    let r = judge_act_front_factor_full(&JsVal::object());
    assert_eq!(prop(&r, "act"), JsVal::Null);
    assert_eq!(prop(&r, "arm"), JsVal::Null);
    // derived falsy (null / 0 / '') -> null shape
    for derived in [json!(null), json!(0), json!("")] {
        let r = judge_act_front_factor_full(&d(json!({"derived": derived})));
        assert_eq!(prop(&r, "act"), JsVal::Null);
        assert_eq!(prop(&r, "model"), JsVal::str("factor@AF3"));
    }
}


#[test]
fn famous_danger_negative_infinity_and_ieee_edges() {
    // JS judgeFamousDanger compares raw `typeof === 'number'` trace values:
    // only null-check, no Number.isFinite guard (spec §2.5.1 / §2.1.2 / §14).
    let snap = |total_buy: Value, chg30: Value, follow: Value| -> JsVal {
        let mut ft = vec![
            ("wallets", JsVal::array(vec![JsVal::str("0xf")])),
            ("groupBuyBnb", JsVal::Number(1.0)),
            ("groupSellBnb", JsVal::Number(0.5)),
        ];
        if !matches!(follow, Value::Null) {
            ft.push(("famousFollowBnb", d(follow.clone())));
        }
        let mut bd = vec![("famousTraces", obj(ft))];
        if !matches!(chg30, Value::Null) {
            bd.push(("chg30Pct", d(chg30.clone())));
        }
        let mut cd = Vec::new();
        if !matches!(total_buy, Value::Null) {
            cd.push(("totalBuyBnb", d(total_buy.clone())));
        }
        obj(vec![
            ("buyDerived", obj(bd)),
            ("cheatDerived", obj(cd)),
        ])
    };
    let neg_inf = json!({"$jsNumber": "-Infinity"});
    let nan = json!({"$jsNumber": "NaN"});
    let pos_inf = json!({"$jsNumber": "Infinity"});

    // dumping via chg30Pct = -Infinity (totalBuyBnb >= 2 so thin skipped)
    let r = judge_famous_danger(&snap(json!(3), neg_inf.clone(), json!(null))).unwrap();
    assert_eq!(prop(&r, "hit"), JsVal::Number(1.0));
    assert_eq!(prop(&r, "branch"), JsVal::str("fam_holding_dumping"));
    assert_eq!(prop(&r, "reason"), JsVal::str("fam_holding_dumping"));
    assert!(matches!(prop(&prop(&r, "trace"), "chg30Pct"), JsVal::Number(n) if n == f64::NEG_INFINITY));

    // thin via totalBuyBnb = -Infinity (famousFollowBnb missing -> null)
    let r = judge_famous_danger(&snap(neg_inf.clone(), json!(null), json!(null))).unwrap();
    assert_eq!(prop(&r, "hit"), JsVal::Number(1.0));
    assert_eq!(prop(&r, "branch"), JsVal::str("fam_holding_thin"));
    assert_eq!(prop(&r, "reason"), JsVal::str("fam_holding_thin"));
    let tr = prop(&r, "trace");
    assert_eq!(prop(&tr, "famousFollowBnb"), JsVal::Null);
    assert_eq!(prop(&tr, "followExempt"), JsVal::Bool(false));
    assert!(matches!(prop(&tr, "totalBuyBnb"), JsVal::Number(n) if n == f64::NEG_INFINITY));

    // thin wins over dumping when both are -Infinity (thin branch first)
    let r = judge_famous_danger(&snap(neg_inf.clone(), neg_inf.clone(), json!(null))).unwrap();
    assert_eq!(prop(&r, "branch"), JsVal::str("fam_holding_thin"));

    // +Infinity/NaN/string do not compare true for < 2 / < -15
    for (tb, c30) in [
        (pos_inf.clone(), json!(null)),
        (nan.clone(), json!(null)),
        (json!("1"), json!(null)),
        (json!(3), pos_inf.clone()),
        (json!(3), nan.clone()),
        (json!(3), json!("-20")),
    ] {
        let r = judge_famous_danger(&snap(tb, c30, json!(null))).unwrap();
        assert_eq!(prop(&r, "hit"), JsVal::Number(0.0));
        assert_eq!(prop(&r, "branch"), JsVal::str("fam_clear"));
    }
    // missing fields -> trace null, clear
    let r = judge_famous_danger(&snap(json!(null), json!(null), json!(null))).unwrap();
    assert_eq!(prop(&r, "branch"), JsVal::str("fam_clear"));

    // evaluateFactorPreBuy pass flip: totalBuyBnb=-Infinity must reject fam_holding_thin
    let ev_snap = d(json!({
        "buyDerived": {
            "famousTraces": {"wallets": ["0xf"], "groupBuyBnb": 1, "groupSellBnb": 0.5}
        },
        "cheatDerived": {"totalBuyBnb": neg_inf}
    }));
    let r = evaluate_factor_pre_buy(&ev_snap, &JsVal::Undefined).unwrap();
    assert_eq!(prop(&r, "pass"), JsVal::Bool(false));
    assert_eq!(prop(&r, "reason"), JsVal::str("fam_holding_thin"));
    assert_eq!(
        prop(&r, "arms"),
        JsVal::array(vec![JsVal::str("fam_holding_thin")])
    );
    let gates = arr(&prop(&r, "gates"));
    let fam = gates
        .iter()
        .find(|g| prop(g, "id") == JsVal::str("fam_holding"))
        .unwrap();
    assert_eq!(prop(fam, "hit"), JsVal::Bool(true));
    assert_eq!(prop(fam, "blocked"), JsVal::Bool(true));
    let dump_snap = d(json!({
        "buyDerived": {
            "famousTraces": {"wallets": ["0xf"], "groupBuyBnb": 1, "groupSellBnb": 0.5},
            "chg30Pct": {"$jsNumber": "-Infinity"}
        },
        "cheatDerived": {"totalBuyBnb": 3}
    }));
    let r = evaluate_factor_pre_buy(&dump_snap, &JsVal::Undefined).unwrap();
    assert_eq!(prop(&r, "pass"), JsVal::Bool(false));
    assert_eq!(prop(&r, "reason"), JsVal::str("fam_holding_dumping"));
}

#[test]
fn cheat_service_act_front_prebuilt_bad_pull_typeerrors() {
    use std::cell::RefCell;
    use std::rc::Rc;
    let mk = || {
        let logs: Rc<RefCell<Vec<(String, String)>>> = Rc::new(RefCell::new(Vec::new()));
        let logs2 = logs.clone();
        let mut deps = CheatDeps::default();
        deps.factor_mode = true;
        deps.now = Some(Box::new(|| 1700000000000.0));
        deps.logger = Some(Box::new(move |level: &str, msg: &str| {
            logs2.borrow_mut().push((level.to_string(), msg.to_string()));
        }));
        let svc = CheatCheckService::new(
            &d(json!({"enabled": true, "settleDelayMs": 0, "minTicks": 5})),
            deps,
        )
        .unwrap();
        (svc, logs)
    };

    // prebuilt={} -> pull undefined -> reading 'anchorTickCount' TypeError
    let (mut svc, logs) = mk();
    let r = svc.act_front_factor_from_prebuilt(&d(json!({})));
    assert_eq!(prop(&r, "status"), JsVal::str("fail"));
    assert_eq!(
        prop(&r, "reason"),
        JsVal::str("Cannot read properties of undefined (reading 'anchorTickCount')")
    );
    assert_eq!(svc.stats.errors, 1);
    assert_eq!(svc.stats.act_front_routed.fail_open, 1);
    let entries = logs.borrow().clone();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].0, "warn");
    assert!(entries[0]
        .1
        .contains("AF 因子链（统一门层）异常 | Cannot read properties of undefined (reading 'anchorTickCount')"));

    // prebuilt={pull:null} -> reading 'anchorTickCount' of null TypeError
    let (mut svc, logs) = mk();
    let r = svc.act_front_factor_from_prebuilt(&d(json!({"pull": null})));
    assert_eq!(prop(&r, "status"), JsVal::str("fail"));
    assert_eq!(
        prop(&r, "reason"),
        JsVal::str("Cannot read properties of null (reading 'anchorTickCount')")
    );
    assert_eq!(svc.stats.errors, 1);
    assert_eq!(svc.stats.act_front_routed.fail_open, 1);
    assert!(logs.borrow()[0]
        .1
        .contains("AF 因子链（统一门层）异常 | Cannot read properties of null (reading 'anchorTickCount')"));

    // Non-nullish primitive pull does NOT throw: undefined < minTicks false -> no_cheat_derived.
    for pull in [json!(5), json!("x"), json!(true)] {
        let (mut svc, logs) = mk();
        let r = svc.act_front_factor_from_prebuilt(&d(json!({"pull": pull})));
        assert_eq!(prop(&r, "status"), JsVal::str("fail"));
        assert_eq!(prop(&r, "reason"), JsVal::str("no_cheat_derived"));
        assert_eq!(svc.stats.errors, 0);
        assert_eq!(svc.stats.act_front_routed.fail_open, 1);
        assert!(logs.borrow().is_empty());
    }
    // Object pull: missing anchorTickCount -> undefined < minTicks false -> no_cheat_derived;
    // anchorTickCount below minTicks -> insufficient_ticks.
    let (mut svc, _) = mk();
    let r = svc.act_front_factor_from_prebuilt(&d(json!({"pull": {"anchorTickCount": 1}})));
    assert_eq!(prop(&r, "status"), JsVal::str("insufficient_ticks"));
    assert_eq!(prop(&r, "anchorTickCount"), JsVal::Number(1.0));
    assert_eq!(svc.stats.errors, 0);
    let (mut svc, _) = mk();
    let r = svc.act_front_factor_from_prebuilt(&d(json!({"pull": {"anchorTickCount": 10}})));
    assert_eq!(prop(&r, "reason"), JsVal::str("no_cheat_derived"));
    assert_eq!(svc.stats.errors, 0);
}
