//! M1-T2 `StrategyEngine` / strategy-library spec tests (零 DB 零网络).
//! Oracle data in `tests/data/` was recorded from the frozen JS baseline `093732b3`.

use richer_strategy::js_value::{FactorKeySet, FactorResults};
use richer_strategy::{JsValue, KnownKeys};
use richer_strategy::strategy::*;
use richer_strategy::ConditionInput;

fn js(text: &str) -> JsVal {
    serde_json::from_str::<JsVal>(text).unwrap_or_else(|e| panic!("bad json {text}: {e}"))
}

fn obj(pairs: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_from(pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn leg_base() -> JsVal {
    obj(vec![
        ("id", JsVal::str("L")),
        ("name", JsVal::str("leg")),
        ("action", JsVal::str("buy")),
        ("priority", JsVal::Number(1.0)),
        ("condition", JsVal::str("x > 1")),
    ])
}

fn sell_base() -> JsVal {
    obj(vec![
        ("id", JsVal::str("S")),
        ("name", JsVal::str("sell")),
        ("action", JsVal::str("sell")),
        ("priority", JsVal::Number(1.0)),
        ("condition", JsVal::str("x > 1")),
        ("cards", JsVal::Number(1.0)),
        ("bypassDebounce", JsVal::Bool(true)),
    ])
}

fn set(mut base: JsVal, key: &str, val: JsVal) -> JsVal {
    if let JsVal::Object(entries) = &mut base {
        let entries = std::sync::Arc::make_mut(entries);
        if let Some(slot) = entries.iter_mut().find(|(k, _)| k == key) {
            slot.1 = val;
        } else {
            entries.push((key.to_string(), val));
        }
    }
    base
}

fn del(mut base: JsVal, key: &str) -> JsVal {
    if let JsVal::Object(entries) = &mut base {
        let entries = std::sync::Arc::make_mut(entries);
        entries.retain(|(k, _)| k != key);
    }
    base
}

fn fa_min() -> FactorKeySet {
    FactorKeySet::from_strings(
        [
            "x",
            "y",
            "buyVolumeBnb",
            "holderTrendGrowthRatio",
            "platform",
            "preCheatResult",
            "priceBackToAlmostLaunch",
            "cheatGrade",
            "profitPercent",
            "tradeCount",
        ]
        .iter()
        .copied(),
    )
}

fn pb_min() -> FactorKeySet {
    FactorKeySet::from_strings(
        ["narrativeRating", "platform", "earlyTradesRouterPct"]
            .iter()
            .copied(),
    )
}

fn gm_min() -> FactorKeySet {
    FactorKeySet::from_strings(
        ["gmgnRiskCovered", "gmgnBundlerWalletRatio"]
            .iter()
            .copied(),
    )
}

fn load_one(
    config: JsVal,
    fa: Option<&FactorKeySet>,
    pb: Option<&FactorKeySet>,
    gm: Option<&FactorKeySet>,
) -> Result<Strategy, StrategyError> {
    let mut engine = StrategyEngine::new();
    engine.load_strategies(&[config], fa, pb, gm)?;
    Ok(engine.strategies()[0].clone())
}

fn load_err(config: JsVal, fa: Option<&FactorKeySet>) -> String {
    let mut engine = StrategyEngine::new();
    match engine.load_strategies(&[config], fa, None, None) {
        Ok(_) => panic!("expected error, got Ok"),
        Err(e) => e.message().to_string(),
    }
}

fn load_err_all(
    config: JsVal,
    fa: Option<&FactorKeySet>,
    pb: Option<&FactorKeySet>,
    gm: Option<&FactorKeySet>,
) -> String {
    let mut engine = StrategyEngine::new();
    match engine.load_strategies(&[config], fa, pb, gm) {
        Ok(_) => panic!("expected error, got Ok"),
        Err(e) => e.message().to_string(),
    }
}

fn load_ok(config: JsVal, fa: Option<&FactorKeySet>) -> Strategy {
    load_one(config, fa, None, None).expect("expected Ok")
}


// ─────────────────────────────────────────────────────────────────────────────
// Main pack v185 oracle (JS baseline 093732b3)
// ─────────────────────────────────────────────────────────────────────────────

const MAIN_PACK_JSON: &str = include_str!("fixtures/main_pack_v185.json");
const MAIN_PACK_EXPECTED_JSON: &str = include_str!("fixtures/main_pack_expected.json");

fn main_pack() -> JsVal {
    serde_json::from_str(MAIN_PACK_JSON).unwrap()
}

fn build_live_array(buy: &[JsVal], sell: &[JsVal]) -> Vec<JsVal> {
    let mut out = Vec::new();
    for (idx, s) in buy.iter().enumerate() {
        let prio = s.prop("priority");
        let pdisp = if prio.js_truthy() { prio.js_to_string() } else { "0".into() };
        let bp = s.prop("buyPhase");
        let suffix = match bp.as_str() {
            Some("first") => "·首买",
            Some("repeat") => "·再买",
            _ => "",
        };
        out.push(obj(vec![
            ("id", JsVal::String(format!("buy_{}_{}", idx, pdisp))),
            ("name", JsVal::String(format!("买入策略 P{}{}", pdisp, suffix))),
            ("description", if s.prop("description").js_truthy() { s.prop("description") } else { JsVal::str("") }),
            ("action", JsVal::str("buy")),
            ("condition", s.prop("condition")),
            ("priority", if prio.js_truthy() { prio } else { JsVal::Number(0.0) }),
            ("maxExecutions", if s.prop("maxExecutions").js_truthy() { s.prop("maxExecutions") } else { JsVal::Null }),
            ("buyPhase", truthy_or_null(s.prop("buyPhase"))),
            ("preBuyCheckCondition", truthy_or_null(s.prop("preBuyCheckCondition"))),
            ("repeatBuyCheckCondition", truthy_or_null(s.prop("repeatBuyCheckCondition"))),
            ("gmgnCheckCondition", truthy_or_null(s.prop("gmgnCheckCondition"))),
            ("narrativeCallCondition", truthy_or_null(s.prop("narrativeCallCondition"))),
            ("narrativePrefetchCondition", truthy_or_null(s.prop("narrativePrefetchCondition"))),
            ("narrativeTriggerCondition", truthy_or_null(s.prop("narrativeTriggerCondition"))),
            ("cheatCheckCondition", truthy_or_null(s.prop("cheatCheckCondition"))),
            ("signalGate", truthy_or_null(s.prop("signalGate"))),
            ("cards", s.prop("cards")),
            ("cooldownSec", s.prop("cooldownSec")),
            ("groups", s.prop("groups")),
            ("cycle", s.prop("cycle")),
            ("enabled", JsVal::Bool(true)),
        ]));
    }
    for (idx, s) in sell.iter().enumerate() {
        let prio = s.prop("priority");
        let pdisp = if prio.js_truthy() { prio.js_to_string() } else { "0".into() };
        out.push(obj(vec![
            ("id", JsVal::String(format!("sell_{}_{}", idx, pdisp))),
            ("name", JsVal::String(format!("卖出策略 P{}", pdisp))),
            ("description", if s.prop("description").js_truthy() { s.prop("description") } else { JsVal::str("") }),
            ("action", JsVal::str("sell")),
            ("condition", s.prop("condition")),
            ("priority", if prio.js_truthy() { prio } else { JsVal::Number(0.0) }),
            ("maxExecutions", if s.prop("maxExecutions").js_truthy() { s.prop("maxExecutions") } else { JsVal::Null }),
            ("bypassDebounce", JsVal::Bool(s.prop("bypassDebounce").js_truthy())),
            ("lockTokenAfterSell", JsVal::Bool(s.prop("lockTokenAfterSell").js_truthy())),
            ("cumulativeLossLockPct", match s.prop("cumulativeLossLockPct") { v @ JsVal::Number(_) => v, _ => JsVal::Null }),
            ("sellDebounce", s.prop("sellDebounce")),
            ("sellPercentage", s.prop("sellPercentage")),
            ("cards", s.prop("cards")),
            ("cooldownSec", s.prop("cooldownSec")),
            ("sellKind", truthy_or_null(s.prop("sellKind"))),
            ("passGate", truthy_or_null(s.prop("passGate"))),
            ("groups", s.prop("groups")),
            ("cycle", s.prop("cycle")),
            ("enabled", JsVal::Bool(true)),
        ]));
    }
    out
}

fn truthy_or_null(v: JsVal) -> JsVal {
    if v.js_truthy() { v } else { JsVal::Null }
}

fn build_bt_array(buy: &[JsVal], sell: &[JsVal]) -> Vec<JsVal> {
    let mut out = Vec::new();
    for (kind, list) in [("buy", buy), ("sell", sell)] {
        for (idx, s) in list.iter().enumerate() {
            let prio = s.prop("priority");
            let pdisp = if prio.js_truthy() { prio.js_to_string() } else { "0".into() };
            let bp = s.prop("buyPhase");
            let suffix = if kind == "buy" {
                match bp.as_str() {
                    Some("first") => "·首买",
                    Some("repeat") => "·再买",
                    _ => "",
                }
            } else {
                ""
            };
            let default_name = format!(
                "{}策略 P{}{}",
                if kind == "buy" { "买入" } else { "卖出" },
                pdisp,
                suffix
            );
            let name = if s.prop("name").js_truthy() { s.prop("name") } else { JsVal::String(default_name) };
            out.push(obj(vec![
                ("id", JsVal::String(format!("{}_{}_{}", kind, idx, pdisp))),
                ("name", name),
                ("description", if s.prop("description").js_truthy() { s.prop("description") } else { JsVal::str("") }),
                ("action", JsVal::str(kind)),
                ("condition", s.prop("condition")),
                ("priority", if prio.js_truthy() { prio } else { JsVal::Number(0.0) }),
                ("maxExecutions", if s.prop("maxExecutions").js_truthy() { s.prop("maxExecutions") } else { JsVal::Null }),
                ("buyPhase", truthy_or_null(s.prop("buyPhase"))),
                ("preBuyCheckCondition", truthy_or_null(s.prop("preBuyCheckCondition"))),
                ("repeatBuyCheckCondition", truthy_or_null(s.prop("repeatBuyCheckCondition"))),
                ("gmgnCheckCondition", truthy_or_null(s.prop("gmgnCheckCondition"))),
                ("cheatCheckCondition", truthy_or_null(s.prop("cheatCheckCondition"))),
                ("signalGate", truthy_or_null(s.prop("signalGate"))),
                ("narrativeCallCondition", truthy_or_null(s.prop("narrativeCallCondition"))),
                ("narrativeTriggerCondition", truthy_or_null(s.prop("narrativeTriggerCondition"))),
                ("bypassDebounce", JsVal::Bool(s.prop("bypassDebounce").js_truthy())),
                ("lockTokenAfterSell", JsVal::Bool(s.prop("lockTokenAfterSell").js_truthy())),
                ("cumulativeLossLockPct", match s.prop("cumulativeLossLockPct") { v @ JsVal::Number(_) => v, _ => JsVal::Null }),
                ("sellDebounce", s.prop("sellDebounce")),
                ("sellPercentage", s.prop("sellPercentage")),
                ("cards", s.prop("cards")),
                ("cooldownSec", s.prop("cooldownSec")),
                ("sellKind", truthy_or_null(s.prop("sellKind"))),
                ("passGate", truthy_or_null(s.prop("passGate"))),
                ("groups", s.prop("groups")),
                ("cycle", s.prop("cycle")),
                ("enabled", JsVal::Bool(true)),
            ]));
        }
    }
    out
}

/// Package execution args into error var to inspect message.
macro_rules! assert_err {
    ($expr:expr, $expected:expr) => {{
        let got = $expr;
        assert_eq!(got, $expected, "error message mismatch");
    }};
}

#[test]
fn main_pack_v185_parity_live_and_backtest() {
    let expected: serde_json::Value = serde_json::from_str(MAIN_PACK_EXPECTED_JSON).unwrap();
    let pack = main_pack();
    let pack = del(pack, "__exports__");
    let buy_legs_v = pack.prop("buyLegs");
    let sell_legs_v = pack.prop("sellLegs");

    // active-by-id from default registry
    let active = effective_point_type_active(None);
    let buy_arr = buy_legs_v.as_array().unwrap();
    let filtered_buy: Vec<JsVal> = buy_arr
        .iter()
        .filter(|l| {
            let pt = l.prop("pointType");
            !(pt.js_truthy() && active_lookup(&active, &pt.js_to_string()) == Some(false))
        })
        .cloned()
        .collect();
    assert_eq!(filtered_buy.len(), 10);
    let sell_arr: Vec<JsVal> = sell_legs_v.as_array().unwrap().to_vec();

    let ks = FactorKeySets::baseline();
    let fa = &ks.fa;
    let pb = &ks.pre_buy;
    let gm = &ks.gmgn;

    let mut engine = StrategyEngine::new();
    engine
        .load_strategies(&build_live_array(&filtered_buy, &[]), Some(fa), Some(pb), Some(gm))
        .unwrap();
    let live_buy = serde_json::Value::Array(engine.strategies().iter().map(|s| s.to_fixture_json()).collect());
    assert_eq!(live_buy, expected["live_buy"], "live buy strategies mismatch");

    let mut engine = StrategyEngine::new();
    engine
        .load_strategies(&build_live_array(&[], &sell_arr), Some(fa), Some(pb), Some(gm))
        .unwrap();
    let live_sell = serde_json::Value::Array(engine.strategies().iter().map(|s| s.to_fixture_json()).collect());
    assert_eq!(live_sell, expected["live_sell"], "live sell strategies mismatch");

    // F24b order + cooldown array
    let ordered = engine.strategies();
    let ids: Vec<String> = ordered.iter().map(|s| s.id.js_to_string()).collect();
    assert_eq!(ids.join(","), "sell_0_0,sell_29_0,sell_30_0,sell_31_0,sell_32_0,sell_33_0,sell_34_0,sell_35_0,sell_38_0,sell_1_1,sell_2_1,sell_3_1,sell_4_1,sell_5_1,sell_6_1,sell_7_1,sell_8_1,sell_9_1,sell_10_1,sell_11_1,sell_16_1,sell_17_1,sell_18_1,sell_19_1,sell_20_1,sell_25_1,sell_26_1,sell_28_1,sell_36_1,sell_37_1,sell_12_2,sell_21_2,sell_22_2,sell_23_2,sell_24_2,sell_27_2,sell_39_2,sell_13_3,sell_14_5,sell_15_7");
    let cooldowns: Vec<String> = ordered
        .iter()
        .map(|s| match s.cooldown_sec {
            Some(n) => format!("{}", n as i64),
            None => "null".to_string(),
        })
        .collect();
    assert_eq!(
        cooldowns.join(","),
        "10,null,null,null,null,null,null,null,10,null,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,10,10,10,null,3600,3600,3600,3600,10,10,null,60,60"
    );

    let mut engine = StrategyEngine::new();
    engine
        .load_strategies(&build_bt_array(&filtered_buy, &[]), Some(fa), Some(pb), Some(gm))
        .unwrap();
    let bt_buy = serde_json::Value::Array(engine.strategies().iter().map(|s| s.to_fixture_json()).collect());
    assert_eq!(bt_buy, expected["bt_buy"], "backtest buy strategies mismatch");

    let mut engine = StrategyEngine::new();
    engine
        .load_strategies(&build_bt_array(&[], &sell_arr), Some(fa), Some(pb), Some(gm))
        .unwrap();
    let bt_sell = serde_json::Value::Array(engine.strategies().iter().map(|s| s.to_fixture_json()).collect());
    assert_eq!(bt_sell, expected["bt_sell"], "backtest sell strategies mismatch");

    // validatePack
    let vp = validate_pack(&pack, &ks);
    assert!(vp.valid, "main pack validate errors: {:?}", vp.errors);
    assert_eq!(serde_json::to_value(&vp).unwrap(), expected["validate_pack"]);
}


// ─────────────────────────────────────────────────────────────────────────────
// §1.5 Normalization truth tables
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn normalize_cards_truth_table() {
    assert_eq!(normalize_cards(&JsVal::str("8"), "buy"), Cards::Number(8.0));
    assert_eq!(normalize_cards(&JsVal::str("  8  "), "buy"), Cards::Number(8.0));
    assert_eq!(normalize_cards(&JsVal::Number(8.0), "buy"), Cards::Number(8.0));
    assert_eq!(normalize_cards(&JsVal::str(" ALL "), "sell"), Cards::All);
    assert_eq!(normalize_cards(&JsVal::str("all"), "sell"), Cards::All);
    assert_eq!(normalize_cards(&JsVal::str("all"), "buy"), Cards::Null);
    assert_eq!(normalize_cards(&JsVal::Number(4.0), "buy"), Cards::Number(4.0));
    assert_eq!(normalize_cards(&JsVal::str("4"), "buy"), Cards::Number(4.0));
    for raw in [
        JsVal::Number(2.5),
        JsVal::Number(0.0),
        JsVal::Number(-1.0),
        JsVal::str(""),
        JsVal::Null,
        JsVal::Bool(true),
        JsVal::array(vec![]),
    ] {
        assert_eq!(normalize_cards(&raw, "buy"), Cards::Null, "raw {raw:?}");
    }
    assert_eq!(normalize_cards(&JsVal::str("0x10"), "buy"), Cards::Number(16.0));
    assert_eq!(normalize_cards(&JsVal::str("1e2"), "buy"), Cards::Number(100.0));
    assert_eq!(normalize_cards(&JsVal::str("1.0"), "buy"), Cards::Number(1.0));
    assert_eq!(normalize_cards(&JsVal::str("Infinity"), "buy"), Cards::Null);
    assert_eq!(normalize_cards(&JsVal::str("  "), "buy"), Cards::Null);
    assert_eq!(normalize_cards(&JsVal::str("abc"), "buy"), Cards::Null);
    assert_eq!(normalize_cards(&JsVal::Number(f64::NAN), "buy"), Cards::Null);
    assert_eq!(normalize_cards(&JsVal::str("0x10"), "buy"), Cards::Number(16.0));
}

#[test]
fn normalize_sell_debounce_truth_table() {
    assert_eq!(
        serde_json::to_value(normalize_sell_debounce(&JsVal::Null)).unwrap(),
        serde_json::json!({"normalized": null, "error": null})
    );
    let r = normalize_sell_debounce(&JsVal::str("x"));
    assert_eq!(r.error.unwrap(), "sellDebounce 必须是对象（键：minTicks/debounceMs/maxWaitMs），实际 \"x\"");
    let r = normalize_sell_debounce(&js("[]"));
    assert_eq!(r.error.unwrap(), "sellDebounce 必须是对象（键：minTicks/debounceMs/maxWaitMs），实际 []");
    assert_eq!(
        normalize_sell_debounce(&js("{}")).error,
        None
    );
    assert!(normalize_sell_debounce(&js("{}")).normalized.is_none());
    assert_eq!(
        normalize_sell_debounce(&js(r#"{"foo":1}"#)).error.unwrap(),
        "sellDebounce 未知键 \"foo\"（仅支持 minTicks/debounceMs/maxWaitMs/byType）"
    );
    assert_eq!(
        normalize_sell_debounce(&js(r#"{"debounceMs":999999,"minTicks":1.5}"#)).error.unwrap(),
        "sellDebounce.debounceMs 非法值 999999（须数值 ∈ [0, 600000]）"
    );
    // unknown key is checked before null skip
    assert_eq!(
        normalize_sell_debounce(&js(r#"{"foo":null}"#)).error.unwrap(),
        "sellDebounce 未知键 \"foo\"（仅支持 minTicks/debounceMs/maxWaitMs/byType）"
    );
    // Number coercion quirks
    let r = normalize_sell_debounce(&js(r#"{"minTicks":true,"debounceMs":"","maxWaitMs":[5]}"#));
    let norm = r.normalized.unwrap();
    assert_eq!(norm.min_ticks, Some(1.0));
    assert_eq!(norm.debounce_ms, Some(0.0));
    assert_eq!(norm.max_wait_ms, Some(5.0));
    assert_eq!(norm.order, vec!["minTicks", "debounceMs", "maxWaitMs"]);
    // null value keys skipped
    let r = normalize_sell_debounce(&js(r#"{"minTicks":null,"debounceMs":3500}"#));
    let norm = r.normalized.unwrap();
    assert_eq!(norm.min_ticks, None);
    assert_eq!(norm.debounce_ms, Some(3500.0));
    // out-of-range and integer check
    assert_eq!(
        normalize_sell_debounce(&js(r#"{"minTicks":1.5}"#)).error.unwrap(),
        "sellDebounce.minTicks 非法值 1.5（须整数 ∈ [0, 1000]）"
    );
    assert_eq!(
        normalize_sell_debounce(&js(r#"{"debounceMs":"0x10"}"#)).normalized.unwrap().debounce_ms,
        Some(16.0)
    );
    assert_eq!(
        normalize_sell_debounce(&js(r#"{"byType":{}}"#)).normalized.is_none(),
        true
    );
    // byType errors propagate verbatim
    assert!(normalize_sell_debounce(&js(r#"{"byType":{"midcap":{}}}"#))
        .error
        .unwrap()
        .starts_with("sellDebounce.byType 未知卖出点位类型 \"midcap\""));
}

#[test]
fn normalize_sell_debounce_by_type_truth_table() {
    let wm = r#"{"debounceMs":8000,"minTicks":5,"maxWaitMs":60000}"#;
    for id in ["market_maker_loss", "mega_cap", "ultra_cap", "high_cap", "mid_cap", "low_cap", "normal"] {
        let raw = js(&format!(r#"{{"{id}":{wm}}}"#));
        let r = normalize_sell_debounce_by_type(&raw);
        assert!(r.error.is_none(), "id {id} should be accepted: {:?}", r.error);
        let bt = r.normalized.unwrap();
        let p = bt.get(id).unwrap();
        assert_eq!((p.debounce_ms, p.min_ticks, p.max_wait_ms), (8000.0, 5.0, 60000.0));
    }
    assert_eq!(
        normalize_sell_debounce_by_type(&js(r#"{"midcap":{},"x":1}"#)).error.unwrap(),
        "sellDebounce.byType 未知卖出点位类型 \"midcap\"（可用：market_maker_loss/mega_cap/ultra_cap/high_cap/mid_cap/low_cap/normal）"
    );
    assert_eq!(
        normalize_sell_debounce_by_type(&JsVal::str("x")).error.unwrap(),
        "sellDebounce.byType 必须是对象 {卖出点位类型 id: {debounceMs,minTicks,maxWaitMs}}，实际 \"x\""
    );
    assert_eq!(
        normalize_sell_debounce_by_type(&js(r#"{"mid_cap":8000}"#)).error.unwrap(),
        "sellDebounce.byType.mid_cap 必须是对象 {debounceMs,minTicks,maxWaitMs}，实际 8000"
    );
    assert_eq!(
        normalize_sell_debounce_by_type(&js(r#"{"mid_cap":{"debounceMs":8000,"minTicks":5}}"#)).error.unwrap(),
        "sellDebounce.byType.mid_cap 三键须齐全（覆盖条目是完整确认窗），缺：maxWaitMs"
    );
    assert_eq!(
        normalize_sell_debounce_by_type(&js(r#"{"mid_cap":{"debounceMs":0,"minTicks":1,"maxWaitMs":3000}}"#)).error.unwrap(),
        "sellDebounce.byType.mid_cap.debounceMs=0（确认窗冻结时间须 >0）"
    );
    assert_eq!(
        normalize_sell_debounce_by_type(&js(r#"{"mid_cap":{"debounceMs":"x","minTicks":1,"maxWaitMs":3000}}"#)).error.unwrap(),
        "sellDebounce.byType.mid_cap.debounceMs=x（确认窗冻结时间须 >0）"
    );
    // debounceMs check precedes unknown key
    assert_eq!(
        normalize_sell_debounce_by_type(&js(r#"{"mid_cap":{"debounceMs":0,"foo":1}}"#)).error.unwrap(),
        "sellDebounce.byType.mid_cap 三键须齐全（覆盖条目是完整确认窗），缺：minTicks/maxWaitMs"
    );
    assert_eq!(
        normalize_sell_debounce_by_type(&js(r#"{"mid_cap":{"debounceMs":8000,"minTicks":1,"maxWaitMs":3000,"foo":1}}"#)).error.unwrap(),
        "sellDebounce.byType.mid_cap 未知键 \"foo\"（仅支持 minTicks/debounceMs/maxWaitMs）"
    );
    assert_eq!(
        normalize_sell_debounce_by_type(&js(r#"{"mid_cap":{"debounceMs":8000,"minTicks":1001,"maxWaitMs":60000}}"#)).error.unwrap(),
        "sellDebounce.byType.mid_cap.minTicks 非法值 1001（须整数 ∈ [0, 1000]）"
    );
    assert_eq!(
        normalize_sell_debounce_by_type(&js(r#"{"mid_cap":{"debounceMs":8000,"minTicks":1.5,"maxWaitMs":60000}}"#)).error.unwrap(),
        "sellDebounce.byType.mid_cap.minTicks 非法值 1.5（须整数 ∈ [0, 1000]）"
    );
    assert!(normalize_sell_debounce_by_type(&js("{}")).normalized.is_none());
    assert!(normalize_sell_debounce_by_type(&js(r#"{"mid_cap":{}}"#)).normalized.is_none());
}

#[test]
fn normalize_sell_leg_debounce_truth_table() {
    let w = r#"{"minTicks":5,"maxWaitMs":120000,"debounceMs":3500}"#;
    let r = normalize_sell_leg_debounce(&js(r#"{"bypassDebounce":true}"#));
    assert!(r.bypass && r.params.is_none() && r.error.is_none() && !r.by_type_present);
    assert_eq!(
        serde_json::to_value(&r).unwrap(),
        serde_json::json!({"bypass": true, "params": null, "error": null})
    );
    let r = normalize_sell_leg_debounce(&js(&format!(r#"{{"sellDebounce":{w}}}"#)));
    assert!(!r.bypass && r.error.is_none() && r.by_type_present);
    assert_eq!(serde_json::to_value(&r).unwrap(), serde_json::json!({
        "bypass": false,
        "params": {"debounceMs": 3500, "minTicks": 5, "maxWaitMs": 120000},
        "byType": null,
        "error": null
    }));
    let r = normalize_sell_leg_debounce(&js(r#"{"sellDebounce":{"minTicks":"5","maxWaitMs":"120000","debounceMs":"3500"}}"#));
    assert_eq!(r.params.unwrap().debounce_ms, 3500.0);
    // errors
    assert_eq!(
        normalize_sell_leg_debounce(&JsVal::Null).error.unwrap(),
        "卖腿未配置去抖（T263：卖腿去抖是卖出策略的一部分，无引擎级缺省）——二选一：bypassDebounce:true（立即卖）或 sellDebounce:{debounceMs,minTicks,maxWaitMs}（确认窗）"
    );
    for raw in ["{}", r#"{"bypassDebounce":false}"#, r#"{"bypassDebounce":"true"}"#, r#"{"sellDebounce":null}"#, r#"{"sellDebounce":{}}"#] {
        assert!(
            normalize_sell_leg_debounce(&js(raw)).error.unwrap().starts_with("卖腿未配置去抖"),
            "raw {raw}"
        );
    }
    assert_eq!(
        normalize_sell_leg_debounce(&js(r#"{"sellDebounce":{"minTicks":8}}"#)).error.unwrap(),
        "sellDebounce 三键须齐全（debounceMs=冻结时间 / minTicks=证据 tick 数 / maxWaitMs=等待上限；T263 起不再回落引擎级缺省），缺：debounceMs/maxWaitMs"
    );
    assert_eq!(
        normalize_sell_leg_debounce(&js(r#"{"sellDebounce":{"minTicks":2,"debounceMs":2000}}"#)).error.unwrap(),
        "sellDebounce 三键须齐全（debounceMs=冻结时间 / minTicks=证据 tick 数 / maxWaitMs=等待上限；T263 起不再回落引擎级缺省），缺：maxWaitMs"
    );
    assert_eq!(
        normalize_sell_leg_debounce(&js(r#"{"sellDebounce":{"debounceMs":3500,"minTicks":null,"maxWaitMs":120000}}"#)).error.unwrap(),
        "sellDebounce 三键须齐全（debounceMs=冻结时间 / minTicks=证据 tick 数 / maxWaitMs=等待上限；T263 起不再回落引擎级缺省），缺：minTicks"
    );
    assert_eq!(
        normalize_sell_leg_debounce(&js(r#"{"sellDebounce":{"debounceMs":0,"minTicks":0,"maxWaitMs":0}}"#)).error.unwrap(),
        "sellDebounce.debounceMs=0（确认窗冻结时间须 >0；不冻结=立即卖请改用 bypassDebounce:true）"
    );
    assert_eq!(
        normalize_sell_leg_debounce(&js(&format!(r#"{{"bypassDebounce":true,"sellDebounce":{w}}}"#))).error.unwrap(),
        "卖腿同时携带 bypassDebounce:true 与 sellDebounce（互斥）：立即卖=只留 bypassDebounce；确认窗=去掉 bypassDebounce 并配齐 sellDebounce 三键"
    );
    // bypass + {} passes (empty segment = unconfigured)
    let r = normalize_sell_leg_debounce(&js(r#"{"bypassDebounce":true,"sellDebounce":{}}"#));
    assert!(r.bypass && r.error.is_none());
    // byType-only (no base keys) -> missing keys
    assert!(normalize_sell_leg_debounce(&js(r#"{"sellDebounce":{"byType":{"low_cap":{"debounceMs":1000,"minTicks":1,"maxWaitMs":60000}}}}"#)).error.unwrap().contains("缺：debounceMs/minTicks/maxWaitMs"));
    // bypass + byType -> mutual exclusion
    assert!(normalize_sell_leg_debounce(&js(r#"{"bypassDebounce":true,"sellDebounce":{"byType":{"low_cap":{"debounceMs":1000,"minTicks":1,"maxWaitMs":60000}}}}"#)).error.unwrap().contains("互斥"));
    // weird Number coercion: debounceMs:[] -> 0 -> rejected; debounceMs:true -> 1 accepted
    assert!(normalize_sell_leg_debounce(&js(r#"{"sellDebounce":{"debounceMs":[],"minTicks":0,"maxWaitMs":0}}"#)).error.unwrap().contains("debounceMs=0"));
    assert!(normalize_sell_leg_debounce(&js(r#"{"sellDebounce":{"debounceMs":true,"minTicks":0,"maxWaitMs":0}}"#)).error.is_none());
    // byType success
    let r = normalize_sell_leg_debounce(&js(r#"{"sellDebounce":{"debounceMs":2500,"minTicks":3,"maxWaitMs":60000,"byType":{"low_cap":{"debounceMs":"1000","minTicks":"1","maxWaitMs":"60000"},"mid_cap":{"debounceMs":8000,"minTicks":5,"maxWaitMs":60000}}}}"#));
    assert!(r.error.is_none());
    let bt = r.by_type.unwrap();
    assert_eq!(bt.entries.len(), 2);
    assert_eq!(bt.entries[0].0, "low_cap");
    assert_eq!(bt.entries[0].1.debounce_ms, 1000.0);
    assert_eq!(bt.entries[1].0, "mid_cap");
}

#[test]
fn normalize_signal_gate_truth_table() {
    assert_eq!(
        serde_json::to_value(normalize_signal_gate(&js("{}")).normalized.unwrap()).unwrap(),
        serde_json::json!({"maxTriggers":1,"cheatRecheck":false,"recheckCondition":null,"bpPassLevels":["good","neutral"],"triggerCooldownSec":3,"fpRetry":0})
    );
    assert_eq!(
        serde_json::to_value(normalize_signal_gate(&JsVal::Null)).unwrap(),
        serde_json::json!({"normalized": null, "error": null})
    );
    assert_eq!(
        normalize_signal_gate(&JsVal::str("x")).error.unwrap(),
        "signalGate 必须是对象（键：maxTriggers/cheatRecheck/bpPassLevels），实际 \"x\""
    );
    assert_eq!(
        normalize_signal_gate(&js(r#"{"foo":1}"#)).error.unwrap(),
        "signalGate 未知键 \"foo\"（仅支持 maxTriggers/cheatRecheck/recheckCondition/bpPassLevels/fpRetry/triggerCooldownSec）"
    );
    for (raw, needle) in [
        (r#"{"maxTriggers":0}"#, "signalGate.maxTriggers 非法值 0（须整数 ∈ [1, 100]）"),
        (r#"{"maxTriggers":1.5}"#, "signalGate.maxTriggers 非法值 1.5（须整数 ∈ [1, 100]）"),
        (r#"{"maxTriggers":101}"#, "signalGate.maxTriggers 非法值 101（须整数 ∈ [1, 100]）"),
        (r#"{"cheatRecheck":"yes"}"#, "signalGate.cheatRecheck 非法值 \"yes\"（须 bool）"),
        (r#"{"recheckCondition":5}"#, "signalGate.recheckCondition 非法值 5（须非空字符串因子表达式）"),
        (r#"{"recheckCondition":"  "}"#, "signalGate.recheckCondition 非法值 \"  \"（须非空字符串因子表达式）"),
        (r#"{"recheckCondition":""}"#, "signalGate.recheckCondition 非法值 \"\"（须非空字符串因子表达式）"),
        (r#"{"bpPassLevels":[]}"#, "signalGate.bpPassLevels 非法值 []（须 good/neutral/poor/insufficient 的非空子集）"),
        (r#"{"bpPassLevels":["excellent"]}"#, "signalGate.bpPassLevels 非法值 [\"excellent\"]（须 good/neutral/poor/insufficient 的非空子集）"),
        (r#"{"triggerCooldownSec":0}"#, "signalGate.triggerCooldownSec 非法值 0（须 (0, 3600] 数值，单位秒）"),
        (r#"{"triggerCooldownSec":-1}"#, "signalGate.triggerCooldownSec 非法值 -1（须 (0, 3600] 数值，单位秒）"),
        (r#"{"triggerCooldownSec":3601}"#, "signalGate.triggerCooldownSec 非法值 3601（须 (0, 3600] 数值，单位秒）"),
        (r#"{"fpRetry":-1}"#, "signalGate.fpRetry 非法值 -1（须整数 ∈ [0, 10]）"),
        (r#"{"fpRetry":11}"#, "signalGate.fpRetry 非法值 11（须整数 ∈ [0, 10]）"),
        (r#"{"fpRetry":1.5}"#, "signalGate.fpRetry 非法值 1.5（须整数 ∈ [0, 10]）"),
    ] {
        assert_eq!(normalize_signal_gate(&js(raw)).error.unwrap(), needle, "raw {raw}");
    }
    let r = normalize_signal_gate(&js(r#"{"bpPassLevels":"good"}"#)).normalized.unwrap();
    assert_eq!(r.bp_pass_levels, vec!["good"]);
    let r = normalize_signal_gate(&js(r#"{"maxTriggers":"3","cheatRecheck":true,"bpPassLevels":["poor","good","poor"],"triggerCooldownSec":"0.5","fpRetry":"2"}"#)).normalized.unwrap();
    assert_eq!(r.max_triggers, 3.0);
    assert!(r.cheat_recheck);
    assert_eq!(r.bp_pass_levels, vec!["poor", "good", "poor"]);
    assert_eq!(r.trigger_cooldown_sec, 0.5);
    assert_eq!(r.fp_retry, 2.0);
    // recheckCondition stored untrimmed
    let r = normalize_signal_gate(&js(r#"{"recheckCondition":"  x > 1  "}"#)).normalized.unwrap();
    assert_eq!(r.recheck_condition.unwrap(), "  x > 1  ");
    // too long
    let long = "x".repeat(501);
    let r = normalize_signal_gate(&obj(vec![("recheckCondition", JsVal::String(long))]));
    assert_eq!(r.error.unwrap(), "signalGate.recheckCondition 超长（501 > 500 字符）");
}

#[test]
fn normalize_sell_kind_truth_table() {
    let r = normalize_sell_kind(&JsVal::Null, "buy");
    assert!(r.normalized.is_none() && r.error.is_none());
    assert_eq!(
        normalize_sell_kind(&js(r#"{"sellKind":"proactive"}"#), "buy").error.unwrap(),
        "非卖腿携带 sellKind/passGate（卖出信号二分类）：该字段仅卖腿可配，拒绝启动"
    );
    assert_eq!(
        normalize_sell_kind(&js(r#"{"sellKind":""}"#), "buy").error,
        None
    );
    let r = normalize_sell_kind(&js(r#"{"sellKind":"detection","passGate":"weak_zhuang"}"#), "sell").normalized.unwrap();
    assert_eq!(r.sell_kind, SellKind::Detection);
    assert_eq!(r.pass_gate.unwrap(), "weak_zhuang");
    let r = normalize_sell_kind(&js("{}"), "sell").normalized.unwrap();
    assert_eq!(r.sell_kind, SellKind::Proactive);
    assert!(r.pass_gate.is_none());
    for (raw, expected) in [
        (r#"{"sellKind":"nope"}"#, "sellKind 非法值 \"nope\"（仅支持 'proactive' | 'detection'）"),
        (r#"{"sellKind":" "}"#, "sellKind 非法值 \" \"（仅支持 'proactive' | 'detection'）"),
        (r#"{"sellKind":5}"#, "sellKind 非法值 \"5\"（仅支持 'proactive' | 'detection'）"),
        (r#"{"sellKind":"detection"}"#, "检测腿（sellKind='detection'）必须指定 passGate（通过门 id）"),
        (r#"{"sellKind":"detection","passGate":"nope"}"#, "passGate 未知通过门 \"nope\"（可用：weak_zhuang）"),
        (r#"{"sellKind":"proactive","passGate":"weak_zhuang"}"#, "主动腿（sellKind='proactive'）不得携带 passGate（通过门仅检测腿可用）"),
        (r#"{"sellKind":"detection","passGate":""}"#, "检测腿（sellKind='detection'）必须指定 passGate（通过门 id）"),
    ] {
        assert_eq!(normalize_sell_kind(&js(raw), "sell").error.unwrap(), expected, "raw {raw}");
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// §2.1 loadStrategies validation (required fields, legacy, tri-set factors, rules)
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn load_strategies_required_field_fail_fast() {
    assert_err!(load_err(del(leg_base(), "id"), None), "策略[0]缺少id");
    assert_err!(load_err(set(leg_base(), "id", JsVal::str("")), None), "策略[0]缺少id");
    assert_err!(load_err(set(leg_base(), "id", JsVal::Number(0.0)), None), "策略[0]缺少id");
    assert_err!(load_err(del(leg_base(), "name"), None), "策略[0]缺少name");
    assert_err!(load_err(set(leg_base(), "name", JsVal::str("")), None), "策略[0]缺少name");
    assert_err!(load_err(del(leg_base(), "action"), None), "策略[0]缺少action");
    assert_err!(load_err(set(leg_base(), "condition", JsVal::str("")), None), "策略[0]缺少condition");
    assert_err!(load_err(set(leg_base(), "condition", JsVal::Null), None), "策略[0]缺少condition");
    assert_err!(load_err(del(leg_base(), "priority"), None), "策略[0]缺少priority");
    assert_err!(
        load_err(set(leg_base(), "action", JsVal::str("hold")), None),
        "策略[L]的action必须是 'buy' 或 'sell'"
    );
    // second leg error + partial state preserved
    let mut engine = StrategyEngine::new();
    let good = leg_base();
    let bad = set(leg_base(), "name", JsVal::str(""));
    let err = engine
        .load_strategies(&[good, bad], None, None, None)
        .unwrap_err();
    assert_eq!(err.message(), "策略[1]缺少name");
    assert_eq!(engine.get_strategy_count(), 1);
    // syntax error bubbles bare (no 策略 prefix)
    assert_err!(
        load_err(set(leg_base(), "condition", JsVal::str("x >= ")), None),
        "期望右操作数"
    );
    // priority null / string pass
    let s = load_ok(set(leg_base(), "priority", JsVal::Null), None);
    assert_eq!(s.priority, JsVal::Null);
    let s = load_ok(set(leg_base(), "priority", JsVal::str("5")), None);
    assert_eq!(s.priority, JsVal::str("5"));
    // enabled default true except literal false
    for v in [JsVal::Number(0.0), JsVal::Null, JsVal::str("")] {
        let s = load_ok(set(leg_base(), "enabled", v.clone()), None);
        assert_eq!(s.enabled, JsVal::Bool(true), "enabled {v:?}");
    }
    let s = load_ok(set(leg_base(), "enabled", JsVal::Bool(false)), None);
    assert_eq!(s.enabled, JsVal::Bool(false));
    // nullish config element -> TypeError at first property read
    let mut engine = StrategyEngine::new();
    let err = engine.load_strategies(&[JsVal::Null], None, None, None).unwrap_err();
    assert!(err.is_type_error);
    assert_eq!(err.message(), "Cannot read properties of null (reading 'id')");
}

#[test]
fn load_strategies_legacy_field_reject() {
    let legacy_msg = |names: &str, id: &str| {
        format!(
            "策略[{id}] 携带已删除机制的配置字段 {names}（groups/cycle=cycle 周期分桶路由 2026-10-15 删除；sellPercentage=比例卖出 2026-10-24 退役）——静默失效会让腿行为偏危险方向，拒绝启动；请删除该字段（sizing 改用 cards 卡牌张数，活跃度维度改用 act* 滑窗因子族）"
        )
    };
    assert_err!(
        load_err(set(leg_base(), "groups", JsVal::str("cycle==3")), None),
        legacy_msg("groups", "L")
    );
    assert_err!(
        load_err(set(leg_base(), "groups", JsVal::Number(0.0)), None),
        legacy_msg("groups", "L")
    );
    assert!(load_ok(set(leg_base(), "groups", JsVal::str("   ")), None).id == JsVal::str("L"));
    assert!(load_ok(set(leg_base(), "groups", JsVal::Null), None).id == JsVal::str("L"));
    for v in [JsVal::Number(3.0), JsVal::str(""), JsVal::Bool(false)] {
        assert_err!(
            load_err(set(leg_base(), "cycle", v), None),
            legacy_msg("cycle", "L")
        );
    }
    // sellPercentage sell-only
    assert_err!(
        load_err(set(sell_base(), "sellPercentage", JsVal::Number(0.5)), None),
        legacy_msg("sellPercentage", "S")
    );
    assert_err!(
        load_err(set(sell_base(), "sellPercentage", JsVal::Number(0.0)), None),
        legacy_msg("sellPercentage", "S")
    );
    let s = load_ok(set(leg_base(), "sellPercentage", JsVal::Number(0.5)), None);
    assert_eq!(s.to_fixture_json().get("sellPercentage"), None);
    // combined order groups/cycle/sellPercentage
    let cfg = set(
        set(set(sell_base(), "groups", JsVal::str("g")), "cycle", JsVal::Number(1.0)),
        "sellPercentage",
        JsVal::Number(0.1),
    );
    assert_err!(
        load_err(cfg, None),
        legacy_msg("groups/cycle/sellPercentage", "S")
    );
    // factorSellFilter retired on both sides
    for cfg in [
        set(leg_base(), "factorSellFilter", JsVal::Bool(false)),
        set(sell_base(), "factorSellFilter", JsVal::str("x")),
        set(leg_base(), "factorSellFilter", JsVal::Number(0.0)),
        set(leg_base(), "factorSellFilter", JsVal::str("")),
    ] {
        let id = cfg.prop("id").js_to_string();
        assert_err!(
            load_err(cfg, None),
            format!("策略[{id}] 携带已退役字段 factorSellFilter（T157b 全腿化：卖出过滤=实验级 fourmemeWs.factorSellFilter 配置全腿生效，管辖臂清单在模块 arms 内圈定，不逐腿标记），拒绝启动")
        );
    }
    assert!(load_one(set(leg_base(), "factorSellFilter", JsVal::Null), None, None, None).is_ok());
    assert!(load_one(del(leg_base(), "factorSellFilter"), None, None, None).is_ok());
}

#[test]
fn load_strategies_unknown_factor_tri_set() {
    let fa = fa_min();
    let pb = pb_min();
    let gm = gm_min();
    assert_err!(
        load_err(set(leg_base(), "condition", JsVal::str("holderTrendGrowth >= 55")), Some(&fa)),
        "策略[L] condition 引用未知因子: 未知因子: holderTrendGrowth——因子名写错会让子句静默失效（比较恒 false / IS NULL 恒 true），拒绝启动"
    );
    assert_err!(
        load_err(
            set(
                leg_base(),
                "condition",
                JsVal::str("buyVolumeBnb >= 1 AND (holderTrendGrowth >= 55 OR holderTrendGrowth IS NULL)")
            ),
            Some(&fa)
        ),
        "策略[L] condition 引用未知因子: 未知因子: holderTrendGrowth, 未知因子: holderTrendGrowth——因子名写错会让子句静默失效（比较恒 false / IS NULL 恒 true），拒绝启动"
    );
    assert_err!(
        load_err_all(
            set(leg_base(), "preBuyCheckCondition", JsVal::str("narrativeRatings == 2")),
            Some(&fa),
            Some(&pb),
            None
        ),
        "策略[L] preBuyCheckCondition 引用未知因子: 未知因子: narrativeRatings——因子名写错会让子句静默失效，拒绝启动"
    );
    assert_err!(
        load_err_all(
            set(leg_base(), "repeatBuyCheckCondition", JsVal::str("fooBar > 1")),
            Some(&fa),
            Some(&pb),
            None
        ),
        "策略[L] repeatBuyCheckCondition 引用未知因子: 未知因子: fooBar——因子名写错会让子句静默失效，拒绝启动"
    );
    assert_err!(
        load_err(
            set(leg_base(), "narrativeCallCondition", JsVal::str("tokenAgeSecs < 90")),
            Some(&fa)
        ),
        "策略[L] narrativeCallCondition 引用未知因子: 未知因子: tokenAgeSecs——因子名写错会让子句静默失效，拒绝启动"
    );
    assert_err!(
        load_err(
            set(leg_base(), "narrativePrefetchCondition", JsVal::str("nope > 1")),
            Some(&fa)
        ),
        "策略[L] narrativePrefetchCondition 引用未知因子: 未知因子: nope——因子名写错会让子句静默失效，拒绝启动"
    );
    assert_err!(
        load_err(
            set(leg_base(), "narrativeTriggerCondition", JsVal::str("notAFactor >= 1")),
            Some(&fa)
        ),
        "策略[L] narrativeTriggerCondition 引用未知因子: 未知因子: notAFactor——因子名写错会让子句静默失效，拒绝启动"
    );
    assert_err!(
        load_err(
            set(leg_base(), "cheatCheckCondition", JsVal::str("zzFakeCheatKey >= 1")),
            Some(&fa)
        ),
        "策略[L] cheatCheckCondition 引用未知因子: 未知因子: zzFakeCheatKey——因子名写错会让子句静默失效，拒绝启动"
    );
    assert_err!(
        load_err_all(
            set(leg_base(), "gmgnCheckCondition", JsVal::str("bundlerRatio <= 75")),
            Some(&fa),
            None,
            Some(&gm)
        ),
        "策略[L] gmgnCheckCondition 引用未知因子: 未知因子: bundlerRatio——因子名写错会让子句静默失效，拒绝启动"
    );
    assert_err!(
        load_err(
            set(leg_base(), "signalGate", js(r#"{"recheckCondition":"preCheatReslt == 1"}"#)),
            Some(&fa)
        ),
        "策略[L] signalGate.recheckCondition 引用未知因子: 未知因子: preCheatReslt——因子名写错会让重判条件静默恒假（永不重检），拒绝启动"
    );
    // skip paths (null sets)
    assert!(load_one(
        set(leg_base(), "preBuyCheckCondition", JsVal::str("narrativeRating == 2")),
        Some(&fa),
        None,
        None
    ).is_ok());
    assert!(load_one(set(leg_base(), "condition", JsVal::str("totallyUnknown > 1")), None, None, None).is_ok());
    // empty Set is truthy -> validates all
    let empty = FactorKeySet::new();
    assert_err!(
        load_err(set(leg_base(), "condition", JsVal::str("x > 1")), Some(&empty)),
        "策略[L] condition 引用未知因子: 未知因子: x——因子名写错会让子句静默失效（比较恒 false / IS NULL 恒 true），拒绝启动"
    );
    // cross-set rejection: FA-only key in preBuy field
    assert_err!(
        load_err_all(
            set(leg_base(), "preBuyCheckCondition", JsVal::str("tokenAgeSec < 90")),
            Some(&fa),
            Some(&pb),
            None
        ),
        "策略[L] preBuyCheckCondition 引用未知因子: 未知因子: tokenAgeSec——因子名写错会让子句静默失效，拒绝启动"
    );
    // string literal right operand skipped; platform accepted
    assert!(load_one(
        set(leg_base(), "condition", JsVal::str("platform != 'flap'")),
        Some(&fa),
        None,
        None
    ).is_ok());
    // IS NULL operand validated (hg55)
    assert_err!(
        load_err(
            set(leg_base(), "condition", JsVal::str("(holderTrendGrowth >= 55 OR holderTrendGrowth IS NULL)")),
            Some(&fa)
        ),
        "策略[L] condition 引用未知因子: 未知因子: holderTrendGrowth, 未知因子: holderTrendGrowth——因子名写错会让子句静默失效（比较恒 false / IS NULL 恒 true），拒绝启动"
    );
    // field order: unknown factor check before C84 mutual exclusion
    assert_err!(
        load_err(
            set(
                set(
                    set(leg_base(), "condition", JsVal::str("x > 1 AND y > 1")),
                    "narrativeTriggerCondition",
                    JsVal::str("x > 1")
                ),
                "narrativeCallCondition",
                JsVal::str("y > 1")
            ),
            Some(&fa)
        ),
        "策略[L] 同时携带 narrativeTriggerCondition 与 narrativeCallCondition（C84 互斥）：前者=触发轮后台分析+单一买条件新链，后者=fire 同步直调旧链，拒绝启动"
    );
    assert_err!(
        load_err(
            set(
                set(
                    set(leg_base(), "condition", JsVal::str("x > 1 AND y > 1")),
                    "narrativeTriggerCondition",
                    JsVal::str("zz > 1")
                ),
                "narrativeCallCondition",
                JsVal::str("y > 1")
            ),
            Some(&fa)
        ),
        "策略[L] narrativeTriggerCondition 引用未知因子: 未知因子: zz——因子名写错会让子句静默失效，拒绝启动"
    );
    // sell leg with signalGate.recheckCondition unknown key -> step 11 before "only buy"
    assert_err!(
        load_err(
            set(sell_base(), "signalGate", js(r#"{"recheckCondition":"preCheatReslt == 1"}"#)),
            Some(&fa)
        ),
        "策略[S] signalGate.recheckCondition 引用未知因子: 未知因子: preCheatReslt——因子名写错会让重判条件静默恒假（永不重检），拒绝启动"
    );
    // sell leg gmgn unknown -> step 13
    assert_err!(
        load_err_all(
            set(sell_base(), "gmgnCheckCondition", JsVal::str("zzFakeGmgnKey >= 1")),
            Some(&fa),
            None,
            Some(&gm)
        ),
        "策略[S] gmgnCheckCondition 引用未知因子: 未知因子: zzFakeGmgnKey——因子名写错会让子句静默失效，拒绝启动"
    );
}

#[test]
fn load_strategies_mutual_exclusion_and_side_rules() {
    let fa = fa_min();
    let long_legal = vec!["x > 1"; 60].join(" OR ");
    // SE-RULE-001 C84
    assert_err!(
        load_err(
            set(
                set(leg_base(), "narrativeTriggerCondition", JsVal::str("x > 1")),
                "narrativeCallCondition",
                JsVal::str("y > 1")
            ),
            None
        ),
        "策略[L] 同时携带 narrativeTriggerCondition 与 narrativeCallCondition（C84 互斥）：前者=触发轮后台分析+单一买条件新链，后者=fire 同步直调旧链，拒绝启动"
    );
    // buyPhase
    assert_err!(
        load_err(set(leg_base(), "buyPhase", JsVal::str("always")), None),
        "策略[L] buyPhase 非法值 \"always\"（T100）：仅支持 'first' | 'repeat'，拒绝启动"
    );
    assert_err!(
        load_err(set(sell_base(), "buyPhase", JsVal::str("first")), None),
        "策略[S] 非买腿携带 buyPhase（T100 首买/再买路由）：该字段仅买腿可配，拒绝启动"
    );
    assert!(load_ok(set(leg_base(), "buyPhase", JsVal::Null), None).buy_phase == JsVal::Null);
    assert!(load_ok(set(leg_base(), "buyPhase", JsVal::str("")), None).buy_phase == JsVal::Null);
    // cheatCheckCondition only-buy (String(v || ''))
    assert_err!(
        load_err(set(sell_base(), "cheatCheckCondition", JsVal::str("cheatGrade == 0")), None),
        "策略[S] 非买腿携带 cheatCheckCondition（买信号驱动作弊门条件）：该字段仅买腿可配，拒绝启动"
    );
    // non-string truthy on buy passes and is stored as-is
    let s = load_ok(set(leg_base(), "cheatCheckCondition", JsVal::Number(5.0)), None);
    assert_eq!(s.cheat_check_condition, JsVal::Number(5.0));
    assert_err!(
        load_err(set(sell_base(), "cheatCheckCondition", JsVal::Number(5.0)), None),
        "策略[S] 非买腿携带 cheatCheckCondition（买信号驱动作弊门条件）：该字段仅买腿可配，拒绝启动"
    );
    // signalGate rules
    assert_err!(
        load_err(set(leg_base(), "signalGate", JsVal::str("x")), None),
        "策略[L] signalGate 必须是对象（键：maxTriggers/cheatRecheck/bpPassLevels），实际 \"x\"（T117 信号源门链），拒绝启动"
    );
    assert_err!(
        load_err(set(leg_base(), "signalGate", js(r#"{"foo":1}"#)), None),
        "策略[L] signalGate 未知键 \"foo\"（仅支持 maxTriggers/cheatRecheck/recheckCondition/bpPassLevels/fpRetry/triggerCooldownSec）（T117 信号源门链），拒绝启动"
    );
    assert!(load_err(set(leg_base(), "signalGate", js(r#"{"maxTriggers":0}"#)), None)
        .starts_with("策略[L] signalGate.maxTriggers 非法值 0（须整数 ∈ [1, 100]）（T117 信号源门链），拒绝启动"));
    assert!(load_err(set(leg_base(), "signalGate", js(r#"{"cheatRecheck":"yes"}"#)), None)
        .starts_with("策略[L] signalGate.cheatRecheck 非法值 \"yes\"（须 bool）（T117 信号源门链），拒绝启动"));
    for raw in [r#"{"recheckCondition":5}"#, r#"{"recheckCondition":"  "}"#, r#"{"recheckCondition":""}"#] {
        assert!(load_err(set(leg_base(), "signalGate", js(raw)), None)
            .starts_with("策略[L] signalGate.recheckCondition 非法值 "));
    }
    // SE-RULE-011b/011c: 501 x's with fa=null vs fa=minimal
    let x501 = "x".repeat(501);
    assert_eq!(
        load_err(set(leg_base(), "signalGate", obj(vec![("recheckCondition", JsVal::String(x501.clone()))])), None),
        "策略[L] signalGate.recheckCondition 超长（501 > 500 字符）（T117 信号源门链），拒绝启动"
    );
    assert_eq!(
        load_err(set(leg_base(), "signalGate", obj(vec![("recheckCondition", JsVal::String(x501))])), Some(&fa)),
        "期望比较运算符"
    );
    // 011d: legal long expression with fa=minimal -> length error
    let len = long_legal.encode_utf16().count();
    assert!(len > 500);
    assert_eq!(
        load_err(
            set(leg_base(), "signalGate", obj(vec![("recheckCondition", JsVal::String(long_legal.clone()))])),
            Some(&fa)
        ),
        format!("策略[L] signalGate.recheckCondition 超长（{} > 500 字符）（T117 信号源门链），拒绝启动", len)
    );
    // 011e: fa=null syntax skipped; fa=minimal throws bare parse error
    let cfg_zz = set(leg_base(), "signalGate", js(r#"{"recheckCondition":"zz >"}"#));
    assert!(load_one(cfg_zz.clone(), None, None, None).is_ok());
    assert_eq!(load_err(cfg_zz, Some(&fa)), "期望右操作数");
    // 011f: untrimmed stored
    let s = load_ok(set(leg_base(), "signalGate", js(r#"{"recheckCondition":"  x > 1  "}"#)), Some(&fa));
    assert_eq!(s.signal_gate.unwrap().recheck_condition.unwrap(), "  x > 1  ");
    // bpPassLevels scalar wrapped
    let s = load_ok(set(leg_base(), "signalGate", js(r#"{"bpPassLevels":"good"}"#)), None);
    assert_eq!(s.signal_gate.unwrap().bp_pass_levels, vec!["good"]);
    // sell leg signalGate {}
    assert_err!(
        load_err(set(sell_base(), "signalGate", js("{}")), None),
        "策略[S] 非买腿携带 signalGate（T117 信号源门链）：该字段仅买腿可配，拒绝启动"
    );
    // seven-field conflicts in fixed order
    for field in [
        "narrativeTriggerCondition",
        "narrativeCallCondition",
        "narrativePrefetchCondition",
        "preBuyCheckCondition",
        "repeatBuyCheckCondition",
        "gmgnCheckCondition",
        "cheatCheckCondition",
    ] {
        let cfg = set(
            set(leg_base(), "signalGate", js("{}")),
            field,
            JsVal::str("x > 1"),
        );
        assert_eq!(
            load_err(cfg, None),
            format!("策略[L] signalGate 与 {} 互斥（T117）：signalGate 腿=纯盘面门链（触发→cheat 门→BP 门→执行），旧门字段属旧链路（fire 后中段消费），并存=两套门并发行为未定义，拒绝启动", field)
        );
    }
    let cfg = set(
        set(
            set(leg_base(), "signalGate", js("{}")),
            "cheatCheckCondition",
            JsVal::str("cheatGrade == 0"),
        ),
        "narrativeCallCondition",
        JsVal::str("x > 1"),
    );
    assert_eq!(
        load_err(cfg, None),
        "策略[L] signalGate 与 narrativeCallCondition/cheatCheckCondition 互斥（T117）：signalGate 腿=纯盘面门链（触发→cheat 门→BP 门→执行），旧门字段属旧链路（fire 后中段消费），并存=两套门并发行为未定义，拒绝启动"
    );
    // debounce rules
    assert_err!(
        load_err(del(del(sell_base(), "bypassDebounce"), "sellDebounce"), None),
        "策略[S] 卖腿未配置去抖（T263：卖腿去抖是卖出策略的一部分，无引擎级缺省）——二选一：bypassDebounce:true（立即卖）或 sellDebounce:{debounceMs,minTicks,maxWaitMs}（确认窗）（T109/T263 卖腿去抖），拒绝启动"
    );
    let nb = || del(sell_base(), "bypassDebounce");
    for (cfg, needle) in [
        (set(nb(), "sellDebounce", js("{}")), "卖腿未配置去抖"),
        (set(nb(), "sellDebounce", js(r#"{"minTicks":8}"#)), "缺：debounceMs/maxWaitMs"),
        (set(nb(), "sellDebounce", js(r#"{"debounceMs":2000,"minTicks":2}"#)), "缺：maxWaitMs"),
        (set(nb(), "sellDebounce", js(r#"{"debounceMs":3500,"minTicks":null,"maxWaitMs":120000}"#)), "缺：minTicks"),
        (set(nb(), "sellDebounce", js(r#"{"debounceMs":0,"minTicks":0,"maxWaitMs":0}"#)), "sellDebounce.debounceMs=0（确认窗冻结时间须 >0；不冻结=立即卖请改用 bypassDebounce:true）"),
        (set(sell_base(), "sellDebounce", js(r#"{"debounceMs":3500,"minTicks":5,"maxWaitMs":120000}"#)), "卖腿同时携带 bypassDebounce:true 与 sellDebounce（互斥）"),
        (set(nb(), "sellDebounce", js(r#"{"debounceMs":3500,"minTicks":5,"maxWaitMs":120000,"foo":1}"#)), "sellDebounce 未知键 \"foo\""),
        (set(nb(), "sellDebounce", js(r#"{"debounceMs":999999,"minTicks":5,"maxWaitMs":120000}"#)), "sellDebounce.debounceMs 非法值 999999"),
        (set(nb(), "sellDebounce", js(r#"{"debounceMs":3500,"minTicks":1.5,"maxWaitMs":120000}"#)), "sellDebounce.minTicks 非法值 1.5"),
        (set(nb(), "sellDebounce", js(r#"{"debounceMs":3500,"minTicks":5,"maxWaitMs":120000,"byType":{"midcap":{}}}"#)), "sellDebounce.byType 未知卖出点位类型 \"midcap\""),
        (set(nb(), "sellDebounce", js(r#"{"byType":{"low_cap":{"debounceMs":1000,"minTicks":1,"maxWaitMs":60000}}}"#)), "三键须齐全"),
    ] {
        let msg = load_err(cfg, None);
        assert!(msg.starts_with("策略[S] ") && msg.ends_with("（T109/T263 卖腿去抖），拒绝启动") && msg.contains(needle), "got: {msg}");
    }
    // bypass true + empty sellDebounce passes
    let s = load_ok(set(sell_base(), "sellDebounce", js("{}")), None);
    assert!(s.bypass_debounce && s.sell_debounce.is_none());
    // bypass false / 'true' no sellDebounce -> 未配置
    for cfg in [
        set(del(sell_base(), "bypassDebounce"), "bypassDebounce", JsVal::Bool(false)),
        set(del(sell_base(), "bypassDebounce"), "bypassDebounce", JsVal::str("true")),
    ] {
        assert!(load_err(cfg, None).contains("卖腿未配置去抖"));
    }
    // buy sellDebounce asymmetries
    assert_eq!(
        load_err(set(leg_base(), "sellDebounce", js(r#"{"minTicks":5}"#)), None),
        "策略[L] 非卖腿携带 sellDebounce（T109/T263 卖腿去抖）：该字段仅卖腿可配，拒绝启动"
    );
    assert_eq!(
        load_err(set(leg_base(), "sellDebounce", JsVal::str("minTicks=5")), None),
        "策略[L] sellDebounce 必须是对象（键：minTicks/debounceMs/maxWaitMs），实际 \"minTicks=5\"（T109 卖腿确认去抖段），拒绝启动"
    );
    assert_eq!(
        load_err(set(leg_base(), "sellDebounce", js(r#"{"debounceMs":3500,"minTicks":5,"maxWaitMs":120000}"#)), None),
        "策略[L] 非卖腿携带 sellDebounce（T109/T263 卖腿去抖）：该字段仅卖腿可配，拒绝启动"
    );
    for v in [JsVal::object(), JsVal::Null] {
        assert!(load_ok(set(leg_base(), "sellDebounce", v), None).sell_debounce.is_none());
    }
    // sellKind / passGate
    for (raw, needle) in [
        (r#"{"sellKind":"nope"}"#, "sellKind 非法值 \"nope\""),
        (r#"{"sellKind":" "}"#, "sellKind 非法值 \" \""),
        (r#"{"sellKind":5}"#, "sellKind 非法值 \"5\""),
        (r#"{"sellKind":"detection"}"#, "必须指定 passGate"),
        (r#"{"sellKind":"detection","passGate":"nope"}"#, "passGate 未知通过门 \"nope\"（可用：weak_zhuang）"),
        (r#"{"sellKind":"proactive","passGate":"weak_zhuang"}"#, "不得携带 passGate"),
    ] {
        let (k, v) = raw.trim_matches(|c| c == '{' || c == '}').split_once(':').unwrap_or((raw, ""));
        let _ = (k, v);
        let cfg = set(sell_base(), "sellKind", js(raw).prop("sellKind"));
        let cfg = if js(raw).has_own("passGate") { set(cfg, "passGate", js(raw).prop("passGate")) } else { cfg };
        let msg = load_err(cfg, None);
        assert!(msg.starts_with("策略[S] ") && msg.ends_with("（T29X 卖出信号二分类），拒绝启动") && msg.contains(needle), "raw {raw} got {msg}");
    }
    for (k, v) in [
        ("sellKind", JsVal::str("proactive")),
        ("sellKind", JsVal::str("detection")),
        ("passGate", JsVal::str("x")),
    ] {
        let msg = load_err(set(leg_base(), k, v), None);
        assert_eq!(msg, "策略[L] 非卖腿携带 sellKind/passGate（卖出信号二分类）：该字段仅卖腿可配，拒绝启动（T29X 卖出信号二分类），拒绝启动");
    }
    for (k, v) in [("sellKind", JsVal::str("")), ("passGate", JsVal::str(""))] {
        let s = load_ok(set(leg_base(), k, v), None);
        assert_eq!(s.sell_kind, SellKind::Proactive);
        assert!(s.pass_gate.is_none());
    }
}

#[test]
fn load_strategies_output_shape_and_defaults() {
    let s = load_ok(leg_base(), None);
    let json = s.to_fixture_json();
    let map = json.as_object().unwrap();
    assert_eq!(map.len(), STRATEGY_KEY_COUNT);
    for k in STRATEGY_KEYS {
        assert!(map.contains_key(*k), "missing key {k}");
    }
    let keys: Vec<&str> = map.keys().map(|s| s.as_str()).collect();
    assert_eq!(keys, STRATEGY_KEYS.to_vec()); // exact 28-key order
    assert_eq!(json["description"], "");
    assert_eq!(json["enabled"], true);
    assert_eq!(json["maxExecutions"], serde_json::Value::Null);
    assert_eq!(json["buyPhase"], serde_json::Value::Null);
    assert_eq!(json["bypassDebounce"], false);
    assert_eq!(json["sellDebounce"], serde_json::Value::Null);
    assert_eq!(json["sellDebounceByType"], serde_json::Value::Null);
    assert_eq!(json["lockTokenAfterSell"], false);
    assert_eq!(json["cumulativeLossLockPct"], serde_json::Value::Null);
    assert_eq!(json["cards"], serde_json::Value::Null);
    assert_eq!(json["cooldownSec"], serde_json::Value::Null);
    assert_eq!(json["stalledScanAfterSec"], serde_json::Value::Null);
    assert_eq!(json["sellKind"], "proactive");
    assert_eq!(json["passGate"], serde_json::Value::Null);
    assert_eq!(json["conditionText"], "x > 1");
    // buy leg bypassDebounce:true is ignored (outputs false) and sellDebounce:{} passes
    let s = load_ok(
        set(set(leg_base(), "bypassDebounce", JsVal::Bool(true)), "sellDebounce", js("{}")),
        None,
    );
    assert!(!s.bypass_debounce);
    assert!(s.sell_debounce.is_none());
    // sell leg with confirmation window + byType
    let cfg = set(
        del(sell_base(), "bypassDebounce"),
        "sellDebounce",
        js(r#"{"debounceMs":2500,"minTicks":3,"maxWaitMs":60000,"byType":{"low_cap":{"debounceMs":1000,"minTicks":1,"maxWaitMs":60000}}}"#),
    );
    let s = load_ok(cfg, None);
    assert!(!s.bypass_debounce);
    assert_eq!(s.sell_debounce.as_ref().unwrap().debounce_ms, 2500.0);
    assert_eq!(s.sell_debounce_by_type.as_ref().unwrap().entries[0].0, "low_cap");
    // signalGate default {} output keys and fixed order
    let s = load_ok(set(leg_base(), "signalGate", js("{}")), None);
    assert_eq!(
        serde_json::to_value(s.signal_gate.as_ref().unwrap()).unwrap(),
        serde_json::json!({"maxTriggers":1,"cheatRecheck":false,"recheckCondition":null,"bpPassLevels":["good","neutral"],"triggerCooldownSec":3,"fpRetry":0})
    );
    let tmp_json = s.to_fixture_json();
    let keys: Vec<&str> = tmp_json["signalGate"].as_object().unwrap().keys().map(|s| s.as_str()).collect();
    assert_eq!(keys, vec!["maxTriggers", "cheatRecheck", "recheckCondition", "bpPassLevels", "triggerCooldownSec", "fpRetry"]);
    // normalization quirks
    let cfg = obj(vec![
        ("id", JsVal::str("L")),
        ("name", JsVal::str("leg")),
        ("action", JsVal::str("buy")),
        ("priority", JsVal::Number(1.0)),
        ("condition", JsVal::str("x > 1")),
        ("cards", JsVal::str("0x10")),
        ("cooldownSec", JsVal::str("600")),
        ("stalledScanAfterSec", JsVal::str("45")),
        ("cumulativeLossLockPct", JsVal::Number(f64::NAN)),
        ("lockTokenAfterSell", JsVal::str("yes")),
    ]);
    let s = load_ok(cfg, None);
    assert_eq!(s.cards, Cards::Number(16.0));
    assert_eq!(s.cooldown_sec, Some(600.0));
    assert_eq!(s.stalled_scan_after_sec, Some(45.0));
    assert!(matches!(s.cumulative_loss_lock_pct, JsVal::Number(n) if n.is_nan()));
    assert!(s.lock_token_after_sell);
    // cooldown quirks
    for (v, exp) in [
        (JsVal::Number(30.5), Some(30.5)),
        (JsVal::Number(0.0), None),
        (JsVal::Number(-5.0), None),
        (JsVal::str("0"), None),
        (JsVal::str(""), None),
        (JsVal::Null, None),
    ] {
        let s = load_ok(set(leg_base(), "cooldownSec", v), None);
        assert_eq!(s.cooldown_sec, exp);
    }
    for (v, exp) in [(JsVal::Number(45.0), Some(45.0)), (JsVal::str("45"), Some(45.0)), (JsVal::Number(0.0), None), (JsVal::Number(-1.0), None), (JsVal::str("x"), None)] {
        let s = load_ok(set(leg_base(), "stalledScanAfterSec", v), None);
        assert_eq!(s.stalled_scan_after_sec, exp);
    }
    // Q5: non-string truthy condition fields accepted and preserved; non-string cheat only-buy still enforced
    let s = load_ok(set(leg_base(), "narrativeCallCondition", JsVal::Number(5.0)), None);
    assert_eq!(s.narrative_call_condition, JsVal::Number(5.0));
    // description truthy non-string preserved
    let s = load_ok(set(leg_base(), "description", JsVal::Number(5.0)), None);
    assert_eq!(s.description, JsVal::Number(5.0));
    // cards all on sell
    let s = load_ok(set(sell_base(), "cards", JsVal::str(" ALL ")), None);
    assert_eq!(s.cards, Cards::All);
}

// ─────────────────────────────────────────────────────────────────────────────
// §3 evaluate / mayTrigger / evaluateCondition / status
// ─────────────────────────────────────────────────────────────────────────────

fn load_many(configs: Vec<JsVal>) -> StrategyEngine {
    let mut engine = StrategyEngine::new();
    engine.load_strategies(&configs, None, None, None).unwrap();
    engine
}

fn simple_leg(id: &str, action: &str, priority: JsVal, condition: &str) -> JsVal {
    let mut cfg = obj(vec![
        ("id", JsVal::str(id)),
        ("name", JsVal::str(id)),
        ("action", JsVal::str(action)),
        ("priority", priority),
        ("condition", JsVal::str(condition)),
    ]);
    if action == "sell" {
        cfg = set(cfg, "cards", JsVal::Number(1.0));
        cfg = set(cfg, "bypassDebounce", JsVal::Bool(true));
    }
    cfg
}

fn sorted_ids(configs: Vec<JsVal>) -> Vec<String> {
    load_many(configs)
        .strategies()
        .iter()
        .map(|s| s.id.js_to_string())
        .collect()
}

#[test]
fn priority_sort_mixed_comparator() {
    let pri = |vals: Vec<JsVal>| -> Vec<String> {
        let configs: Vec<JsVal> = vals
            .into_iter()
            .enumerate()
            .map(|(i, p)| {
                let id = format!("c{}", i);
                simple_leg(&id, "buy", p, "x > 1")
            })
            .collect();
        sorted_ids(configs)
    };
    // SE-EVAL-003a
    assert_eq!(
        pri(vec![JsVal::str("abc"), JsVal::Number(1.0), JsVal::Number(0.0), JsVal::str("5")]),
        vec!["c0", "c2", "c1", "c3"]
    );
    // SE-EVAL-003b
    assert_eq!(
        pri(vec![JsVal::str("5"), JsVal::Number(3.0), JsVal::str("abc"), JsVal::Number(1.0)]),
        vec!["c3", "c1", "c0", "c2"]
    );
    // SE-EVAL-003c
    assert_eq!(
        pri(vec![JsVal::Number(3.0), JsVal::Number(f64::NAN), JsVal::Number(1.0)]),
        vec!["c0", "c1", "c2"]
    );
    // SE-EVAL-003d
    assert_eq!(
        pri(vec![JsVal::Null, JsVal::Number(2.0), JsVal::Number(f64::NAN), JsVal::Number(1.0)]),
        vec!["c0", "c1", "c2", "c3"]
    );
    // SE-EVAL-003e
    assert_eq!(
        pri(vec![
            JsVal::Bool(true),
            JsVal::str("0"),
            JsVal::Number(2.0),
            JsVal::str("abc"),
            JsVal::Number(-1.0)
        ]),
        vec!["c4", "c1", "c0", "c2", "c3"]
    );
    // SE-EVAL-003f
    assert_eq!(
        pri(vec![JsVal::Null, JsVal::str("5"), JsVal::Bool(true)]),
        vec!["c0", "c2", "c1"]
    );
    // stable ordering for equal numeric priorities
    assert_eq!(
        pri(vec![JsVal::Number(1.0), JsVal::Number(1.0), JsVal::Number(0.0)]),
        vec!["c2", "c0", "c1"]
    );
}

#[test]
fn evaluate_eligibility_and_selection() {
    let factors = FactorResults::from_object_pairs([("x", JsValue::Number(2.0))]);
    // same priority -> first
    let engine = load_many(vec![
        simple_leg("A", "buy", JsVal::Number(1.0), "x > 1"),
        simple_leg("B", "buy", JsVal::Number(1.0), "x > 0"),
    ]);
    assert_eq!(engine.evaluate(&factors, 0.0, None, None, None).unwrap().unwrap().id, JsVal::str("A"));
    // priority ordering
    let engine = load_many(vec![
        simple_leg("A", "buy", JsVal::Number(2.0), "x > 1"),
        simple_leg("B", "buy", JsVal::Number(1.0), "x > 1"),
    ]);
    assert_eq!(engine.evaluate(&factors, 0.0, None, None, None).unwrap().unwrap().id, JsVal::str("B"));
    // actionFilter
    let engine = load_many(vec![
        simple_leg("S", "sell", JsVal::Number(1.0), "x > 1"),
    ]);
    assert!(engine.evaluate(&factors, 0.0, None, Some("buy"), None).unwrap().is_none());
    assert!(engine.evaluate(&factors, 0.0, None, Some(""), None).unwrap().is_some());
    assert!(engine.evaluate(&factors, 0.0, None, None, None).unwrap().is_some());
    // excludeStrategyIds
    let engine = load_many(vec![
        simple_leg("A", "buy", JsVal::Number(1.0), "x > 1"),
        simple_leg("B", "buy", JsVal::Number(2.0), "x > 1"),
    ]);
    let opts = EvalOptions::with_exclude_ids(["A"]);
    assert_eq!(engine.evaluate(&factors, 0.0, None, None, Some(&opts)).unwrap().unwrap().id, JsVal::str("B"));
    let empty = EvalOptions::with_exclude_ids(Vec::<String>::new());
    assert_eq!(engine.evaluate(&factors, 0.0, None, None, Some(&empty)).unwrap().unwrap().id, JsVal::str("A"));
    // disabled
    let engine = load_many(vec![set(simple_leg("A", "buy", JsVal::Number(1.0), "x > 1"), "enabled", JsVal::Bool(false))]);
    assert!(engine.evaluate(&factors, 0.0, None, None, None).unwrap().is_none());
    // buyPhase
    let engine = load_many(vec![
        set(simple_leg("F", "buy", JsVal::Number(1.0), "x > 1"), "buyPhase", JsVal::str("first")),
        set(simple_leg("R", "buy", JsVal::Number(2.0), "x > 1"), "buyPhase", JsVal::str("repeat")),
    ]);
    let round0 = js(r#"{"completedPairs":[]}"#);
    let round1 = js(r#"{"completedPairs":[{}]}"#);
    assert_eq!(engine.evaluate(&factors, 0.0, None, None, None).unwrap().unwrap().id, JsVal::str("F"));
    assert_eq!(engine.evaluate(&factors, 0.0, Some(&round0), None, None).unwrap().unwrap().id, JsVal::str("F"));
    assert_eq!(engine.evaluate(&factors, 0.0, Some(&round1), None, None).unwrap().unwrap().id, JsVal::str("R"));
    // maxExecutions
    let engine = load_many(vec![set(simple_leg("A", "buy", JsVal::Number(1.0), "x > 1"), "maxExecutions", JsVal::Number(1.0))]);
    let count1 = js(r#"{"strategyExecutions":{"A":{"count":1}}}"#);
    let count0 = js(r#"{"strategyExecutions":{"A":{"count":0}}}"#);
    assert!(engine.evaluate(&factors, 0.0, Some(&count1), None, None).unwrap().is_none());
    assert!(engine.evaluate(&factors, 0.0, Some(&count0), None, None).unwrap().is_some());
    // cooldown boundary
    let engine = load_many(vec![set(simple_leg("A", "buy", JsVal::Number(1.0), "x > 1"), "cooldownSec", JsVal::Number(600.0))]);
    let last0 = js(r#"{"strategyExecutions":{"A":{"lastExecuted":0}}}"#);
    assert!(engine.evaluate(&factors, 599_000.0, Some(&last0), None, None).unwrap().is_none());
    assert!(engine.evaluate(&factors, 600_000.0, Some(&last0), None, None).unwrap().is_some());
    // null factorResults -> evaluate throws TypeError; evaluateCondition false
    let engine = load_many(vec![simple_leg("A", "buy", JsVal::Number(1.0), "x > 1")]);
    let err = engine
        .evaluate(&FactorResults::Null, 0.0, None, None, None)
        .unwrap_err();
    assert!(err.is_type_error());
    assert!(!engine.evaluate_condition(ConditionInput::Str("x > 1"), &FactorResults::Null));
}

#[test]
fn may_trigger_tri_and_fail_open() {
    let known = FactorKeySet::from_strings(["tokenAgeSec"]);
    let cheap = FactorResults::from_object_pairs([("tokenAgeSec", JsValue::Number(5.0))]);
    let engine = load_many(vec![
        simple_leg("s1", "buy", JsVal::Number(1.0), "missingExpensive >= 1"),
        simple_leg("s2", "buy", JsVal::Number(2.0), "tokenAgeSec >= 15"),
    ]);
    // s1 unknown key -> possible -> true
    assert!(engine.may_trigger(&cheap, 0.0, None, None, None, KnownKeys::Set(&known)));
    // exclude s1 -> s2 determinately false
    let opts = EvalOptions::with_exclude_ids(["s1"]);
    assert!(!engine.may_trigger(&cheap, 0.0, None, None, Some(&opts), KnownKeys::Set(&known)));
    // knownKeys null -> all keys read from factors
    let engine2 = load_many(vec![simple_leg("s2", "buy", JsVal::Number(1.0), "tokenAgeSec >= 15")]);
    assert!(!engine2.may_trigger(&cheap, 0.0, None, None, None, KnownKeys::All));
    // empty known set -> factor operands unknown; literal-only false determinately false
    let empty_known = FactorKeySet::new();
    let engine3 = load_many(vec![simple_leg("a", "buy", JsVal::Number(1.0), "a > 1")]);
    assert!(engine3.may_trigger(&cheap, 0.0, None, None, None, KnownKeys::Set(&empty_known)));
    let engine4 = load_many(vec![simple_leg("lit", "buy", JsVal::Number(1.0), "1 > 2")]);
    assert!(!engine4.may_trigger(&cheap, 0.0, None, None, None, KnownKeys::Set(&empty_known)));
    // error catch -> true (factorResults null)
    assert!(engine2.may_trigger(&FactorResults::Null, 0.0, None, None, None, KnownKeys::All));
    // eligibility shared with evaluate
    let engine5 = load_many(vec![set(simple_leg("F", "buy", JsVal::Number(1.0), "tokenAgeSec >= 1"), "buyPhase", JsVal::str("repeat"))]);
    let round0 = js(r#"{"completedPairs":[]}"#);
    assert!(!engine5.may_trigger(&cheap, 0.0, Some(&round0), None, None, KnownKeys::Set(&known)));
    let round1 = js(r#"{"completedPairs":[{}]}"#);
    assert!(engine5.may_trigger(&cheap, 0.0, Some(&round1), None, None, KnownKeys::Set(&known)));
    // maxExecutions / cooldown
    let engine6 = load_many(vec![set(simple_leg("A", "buy", JsVal::Number(1.0), "tokenAgeSec >= 1"), "maxExecutions", JsVal::Number(1.0))]);
    let count1 = js(r#"{"strategyExecutions":{"A":{"count":1}}}"#);
    assert!(!engine6.may_trigger(&cheap, 0.0, Some(&count1), None, None, KnownKeys::Set(&known)));
    let engine7 = load_many(vec![set(simple_leg("A", "buy", JsVal::Number(1.0), "tokenAgeSec >= 1"), "cooldownSec", JsVal::Number(10.0))]);
    let last0 = js(r#"{"strategyExecutions":{"A":{"lastExecuted":0}}}"#);
    assert!(!engine7.may_trigger(&cheap, 1000.0, Some(&last0), None, None, KnownKeys::Set(&known)));
    assert!(engine7.may_trigger(&cheap, 20000.0, Some(&last0), None, None, KnownKeys::Set(&known)));
}

#[test]
fn evaluate_condition_fail_closed() {
    let engine = StrategyEngine::new();
    let empty = FactorResults::empty_object();
    assert!(!engine.evaluate_condition(ConditionInput::Str("nope > 1"), &empty));
    assert!(!engine.evaluate_condition(ConditionInput::Str("a >= &&&"), &empty));
    let facts = FactorResults::from_object_pairs([("x", JsValue::Number(2.0)), ("platform", JsValue::String("flap".into()))]);
    assert!(engine.evaluate_condition(ConditionInput::Str("x > 1"), &facts));
    assert!(engine.evaluate_condition(ConditionInput::Str("(x >= 2 AND platform == 'flap') OR nope IS NULL"), &facts));
    // AST input accepted
    let engine2 = load_many(vec![simple_leg("A", "buy", JsVal::Number(1.0), "x > 1")]);
    let ast = engine2.strategies()[0].condition.clone();
    assert!(engine2.evaluate_condition(ConditionInput::Ast(ast.as_ref()), &facts));
}

#[test]
fn status_getters_and_mutation() {
    let engine = load_many(vec![
        simple_leg("A", "buy", JsVal::Number(1.0), "x > 1"),
        set(simple_leg("B", "sell", JsVal::Number(2.0), "x > 1"), "maxExecutions", JsVal::Number(1.0)),
    ]);
    assert!(engine.get_strategy(&JsVal::str("missing")).is_none());
    assert!(engine.get_strategy_status(&JsVal::str("missing")).is_none());
    assert_eq!(engine.get_strategy_count(), 2);
    assert_eq!(engine.get_all_strategies().len(), 2);
    let st = engine.get_strategy_status(&JsVal::str("A")).unwrap();
    assert_eq!(st.to_fixture_json(), serde_json::json!({
        "id": "A", "name": "A", "action": "buy", "priority": 1, "enabled": true
    }));
    let all = engine.get_all_strategies_status();
    assert_eq!(all.len(), 2);
    let summary = engine.get_status_summary().to_fixture_json();
    assert_eq!(summary["totalStrategies"], 2);
    assert_eq!(summary["enabledStrategies"], 2);
    assert_eq!(summary["strategies"][1]["maxExecutions"], 1);
    // setStrategyEnabled no boolean coercion
    let mut engine = engine;
    assert!(!engine.set_strategy_enabled_bool("missing", false));
    assert!(engine.set_strategy_enabled_bool("A", false));
    assert_eq!(engine.get_strategy_status(&JsVal::str("A")).unwrap().to_fixture_json()["enabled"], false);
    assert!(engine.set_strategy_enabled(&JsVal::str("A"), JsVal::str("false")));
    // truthy string -> enabled check treats it as truthy
    let factors = FactorResults::from_object_pairs([("x", JsValue::Number(2.0))]);
    assert!(engine.evaluate(&factors, 0.0, None, Some("buy"), None).unwrap().is_some());
    // duplicate ids degrade getAllStrategiesStatus to first match
    let engine = load_many(vec![
        simple_leg("D", "buy", JsVal::Number(1.0), "x > 1"),
        set(simple_leg("D", "buy", JsVal::Number(1.0), "x > 1"), "name", JsVal::str("second")),
    ]);
    let sts = engine.get_all_strategies_status();
    assert_eq!(sts[0].to_fixture_json()["name"], "D");
    assert_eq!(sts[1].to_fixture_json()["name"], "D");
}

// ─────────────────────────────────────────────────────────────────────────────
// §2.5.1 validateLegs / §2.5.2 validatePack / §2.5.4 validateExperimentPointTypes
// ─────────────────────────────────────────────────────────────────────────────

fn min_ks() -> FactorKeySets {
    FactorKeySets {
        fa: fa_min(),
        pre_buy: pb_min(),
        gmgn: gm_min(),
    }
}

fn vl(side: &str, legs: serde_json::Value) -> ValidationOutcome {
    let v: JsVal = serde_json::from_value(legs).unwrap();
    validate_legs(side, &v, &min_ks())
}

#[test]
fn validate_legs_collects_all_errors() {
    // SE-VL-001
    let r = vl("sell", serde_json::json!([{"condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true}]));
    assert!(r.valid, "{:?}", r.errors);
    // SE-VL-002
    let r = vl("hold", serde_json::json!([{"condition": "x > 1"}]));
    assert_eq!(r.errors, vec!["side 必须是 'buy' 或 'sell'，实际 \"hold\""]);
    // SE-VL-003
    assert_eq!(vl("buy", serde_json::json!([])).errors, vec!["腿集合必须是非空数组（空腿条目无意义）"]);
    assert_eq!(vl("buy", serde_json::json!(null)).errors, vec!["腿集合必须是非空数组（空腿条目无意义）"]);
    // SE-VL-004
    assert_eq!(vl("buy", serde_json::json!([null])).errors, vec!["腿[0]必须是对象"]);
    // condition non-string truthy also 缺少 condition
    let r = vl("buy", serde_json::json!([{"condition": 5}]));
    assert!(r.errors.contains(&"腿[0]缺少 condition".to_string()), "{:?}", r.errors);
    // SE-VL-005 aggregation
    let r = vl("sell", serde_json::json!([
        {"priority": 1, "cards": 1, "bypassDebounce": true},
        {"condition": "  ", "cards": 1, "bypassDebounce": true}
    ]));
    assert_eq!(r.errors.len(), 2);
    assert_eq!(r.errors[0], "腿[0]缺少 condition");
    // SE-VL-006 sell cards
    let r = vl("sell", serde_json::json!([{"condition": "profitPercent >= 20", "bypassDebounce": true}]));
    assert!(r.errors.iter().any(|e| e == "腿[0] 卖腿必须配置 cards（'all'=全清 或 ≥1 的整数张数；sellPercentage 已退役）"));
    for cards in [serde_json::json!(1.5), serde_json::json!(0), serde_json::json!("1"), serde_json::json!(true)] {
        let r = vl("sell", serde_json::json!([{"condition": "profitPercent >= 20", "cards": cards, "bypassDebounce": true}]));
        assert!(r.errors.iter().any(|e| e.contains("卖腿必须配置 cards")), "cards {cards}: {:?}", r.errors);
    }
    assert!(vl("sell", serde_json::json!([{"condition": "profitPercent >= 20", "cards": "all", "bypassDebounce": true}])).valid);
    assert!(vl("sell", serde_json::json!([{"condition": "profitPercent >= 20", "cards": 2, "bypassDebounce": true}])).valid);
    // SE-VL-007 sellPercentage
    let r = vl("sell", serde_json::json!([{"condition": "profitPercent >= 20", "cards": 1, "sellPercentage": 0.5}]));
    assert!(r.errors.contains(&"腿[0] 携带已退役字段 sellPercentage（2026-10-24：卡牌 cards 是唯一卖出 sizing）".to_string()));
    // E: side mismatch passes
    assert!(vl("buy", serde_json::json!([{"condition": "x > 1", "sellPercentage": 0.5, "bypassDebounce": true}])).valid);
    assert!(vl("sell", serde_json::json!([{"condition": "x > 1", "cards": 1, "bypassDebounce": true, "preBuyCheckCondition": "narrativeRating == 2"}])).valid);
    // groups/cycle accepted by validateLegs
    assert!(vl("sell", serde_json::json!([{"condition": "x > 1", "cards": 1, "bypassDebounce": true, "groups": "cycle==3", "cycle": 3}])).valid);
    // factorSellFilter rejected either side
    let r = vl("buy", serde_json::json!([{"condition": "x > 1", "factorSellFilter": false}]));
    assert_eq!(r.errors[0], "腿[0] 携带已退役字段 factorSellFilter（T157b 全腿化：卖出过滤=实验级 fourmemeWs.factorSellFilter 配置全腿生效，不逐腿标记）");
    // signalGate 4 message templates (B-T2-5)
    let r = vl("buy", serde_json::json!([{"condition": "tradeCount >= 8", "signalGate": {"recheckCondition": "zzFake >= 1"}}]));
    assert_eq!(r.errors, vec!["腿[0] signalGate.recheckCondition 未知因子: zzFake"]);
    let r = vl("buy", serde_json::json!([{"condition": "tradeCount >= 8", "signalGate": {"recheckCondition": "x >="}}]));
    assert_eq!(r.errors, vec!["腿[0] signalGate.recheckCondition 语法错误: 期望右操作数"]);
    let r = vl("sell", serde_json::json!([{"condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true, "signalGate": {}}]));
    assert_eq!(r.errors, vec!["腿[0] 非买腿携带 signalGate（T117 信号源门链：该字段仅买腿可配）"]);
    let r = vl("buy", serde_json::json!([{"condition": "tradeCount >= 8", "signalGate": "x"}]));
    assert_eq!(r.errors, vec!["腿[0] signalGate 必须是对象（键：maxTriggers/cheatRecheck/bpPassLevels），实际 \"x\"（T117 信号源门链）"]);
    // conflicts + recheck both collected (buy branch)
    let r = vl("buy", serde_json::json!([{"condition": "tradeCount >= 8", "signalGate": {"recheckCondition": "zzFake >= 1"}, "narrativeCallCondition": "x > 1"}]));
    assert_eq!(r.errors.len(), 2);
    assert!(r.errors[0].starts_with("腿[0] signalGate 与 narrativeCallCondition 互斥"));
    assert_eq!(r.errors[1], "腿[0] signalGate.recheckCondition 未知因子: zzFake");
    // sell leg with unknown recheck does NOT check recheck (else-if short circuit)
    let r = vl("sell", serde_json::json!([{"condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true, "signalGate": {"recheckCondition": "zzFake >= 1"}}]));
    assert_eq!(r.errors, vec!["腿[0] 非买腿携带 signalGate（T117 信号源门链：该字段仅买腿可配）"]);
    // sellLeg debounce errors aggregated
    let r = vl("sell", serde_json::json!([{"condition": "x > 1", "cards": 1}]));
    assert!(r.errors[0].contains("卖腿未配置去抖") && r.errors[0].ends_with("（T109/T263 卖腿去抖）"));
    // buy sellDebounce error
    let r = vl("buy", serde_json::json!([{"condition": "x > 1", "sellDebounce": {"minTicks": 5}}]));
    assert_eq!(r.errors, vec!["腿[0] 非卖腿携带 sellDebounce（T109/T263 卖腿去抖：该字段仅卖腿可配）"]);
    // cheatCheckCondition only buy
    let r = vl("sell", serde_json::json!([{"condition": "x > 1", "cards": 1, "bypassDebounce": true, "cheatCheckCondition": "cheatGrade == 0"}]));
    assert_eq!(r.errors, vec!["腿[0] 非买腿携带 cheatCheckCondition（CD158 买信号驱动作弊门：该字段仅买腿可配）"]);
    // condition fields order & messages with ; join
    let r = vl("buy", serde_json::json!([{
        "condition": "x > 1",
        "narrativeCallCondition": "zz1 > 1",
        "narrativePrefetchCondition": "zz2 > 1",
        "narrativeTriggerCondition": "zz3 > 1",
        "cheatCheckCondition": "zz4 > 1",
        "preBuyCheckCondition": "zz5 > 1",
        "repeatBuyCheckCondition": "zz6 > 1",
        "gmgnCheckCondition": "zz7 > 1"
    }]));
    assert!(r.errors[0].starts_with("腿[0] narrativeTriggerCondition 与 narrativeCallCondition 互斥（C84"));
    let fields: Vec<&str> = r.errors[1..].iter().map(|s| s.split_whitespace().nth(1).unwrap()).collect();
    assert_eq!(fields, vec!["narrativeCallCondition", "narrativePrefetchCondition", "narrativeTriggerCondition", "cheatCheckCondition", "preBuyCheckCondition", "repeatBuyCheckCondition", "gmgnCheckCondition"]);
    assert_eq!(r.errors[1], "腿[0] narrativeCallCondition 未知因子: zz1");
    // narrativeTriggerCondition alone is also validated
    let r = vl("buy", serde_json::json!([{"condition": "x > 1", "narrativeTriggerCondition": "zzTrigger > 1"}]));
    assert_eq!(r.errors, vec!["腿[0] narrativeTriggerCondition 未知因子: zzTrigger"]);
    // multi-error from multiple unknown factors joined by "; "
    let r = vl("buy", serde_json::json!([{"condition": "zz1 > 1 OR zz2 > 1"}]));
    assert_eq!(r.errors, vec!["腿[0] condition 未知因子: zz1; 未知因子: zz2"]);
}

#[test]
fn point_type_bindings_message_diff() {
    let ids28 = non_normal_point_type_ids();
    assert_eq!(ids28.len(), 28);
    assert!(!ids28.contains(&"normal".to_string()));
    let ids29 = point_type_ids();
    assert_eq!(ids29.len(), 29);
    assert_eq!(ids29.last().unwrap(), "normal");

    // validateLegs sell pointType
    let r = vl("sell", serde_json::json!([{"condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true, "pointType": "steady_trend_climb"}]));
    assert_eq!(r.errors, vec!["腿[0] 非买腿携带 pointType（T242 腿↔点位类型绑定：该字段仅买腿可配）"]);
    let expected_invalid = format!(
        "腿[0] pointType 绑定非法 \"nope\"（T242：须为注册表内非 normal 类型 id——{}）",
        ids28.join("/")
    );
    let r = vl("buy", serde_json::json!([{"condition": "x > 1", "pointType": "nope"}]));
    assert_eq!(r.errors, vec![expected_invalid.clone()]);
    assert!(!expected_invalid.contains("/normal）"));
    for pt in [serde_json::json!("normal"), serde_json::json!(16)] {
        let r = vl("buy", serde_json::json!([{"condition": "x > 1", "pointType": pt}]));
        assert!(r.errors[0].starts_with("腿[0] pointType 绑定非法 "));
    }
    // all 29 ids: normal rejects, non-normal accepts (active or inactive)
    for id in &ids29 {
        let r = vl("buy", serde_json::json!([{"condition": "x > 1", "pointType": id}]));
        if id == "normal" {
            assert!(!r.valid);
        } else {
            assert!(r.valid, "id {id} should be valid for validateLegs: {:?}", r.errors);
        }
    }
    // assertLegPointTypeBindings: 29-item list incl normal at end
    let legs: JsVal = serde_json::from_value(serde_json::json!([{"priority": 5, "pointType": "nope"}])).unwrap();
    let msg = assert_leg_point_type_bindings(&legs, true).unwrap_err();
    let expected29 = format!(
        "[pointType] 买腿[0]（P5）pointType 绑定非法 \"nope\"（须为注册表内非 normal 类型 id：{}）",
        ids29.join("/")
    );
    assert_eq!(msg, expected29);
    assert!(msg.ends_with("/normal）"));
    // priority null -> '-'
    let legs: JsVal = serde_json::from_value(serde_json::json!([{"pointType": "nope"}])).unwrap();
    assert!(assert_leg_point_type_bindings(&legs, true).unwrap_err().starts_with("[pointType] 买腿[0]（P-）"));
    // module disabled error
    let legs: JsVal = serde_json::from_value(serde_json::json!([{"priority": 16, "pointType": "famous_holder_cold_pit"}])).unwrap();
    assert_eq!(
        assert_leg_point_type_bindings(&legs, false).unwrap_err(),
        "[pointType] 买腿 P16 携带 pointType 绑定 famous_holder_cold_pit 但策略包未启用 modules.pointType——绑定无消费点（腿↔类型绑定依赖类型路由），拒启"
    );
    // all 29 ids accepted by assert bindings when module on
    for id in &ids29 {
        if id == "normal" { continue; }
        let legs: JsVal = serde_json::from_value(serde_json::json!([{"priority": 1, "pointType": id}])).unwrap();
        assert!(assert_leg_point_type_bindings(&legs, true).is_ok(), "id {id}");
    }
}

#[test]
fn validate_pack_rules() {
    let ks = min_ks();
    let v = |j: serde_json::Value| -> ValidationOutcome {
        let val: JsVal = serde_json::from_value(j).unwrap();
        validate_pack(&val, &ks)
    };
    let good_sell = serde_json::json!({"condition": "x > 1", "cards": 1, "bypassDebounce": true});
    let good_buy = serde_json::json!({"condition": "x > 1"});
    let good = serde_json::json!({"buyLegs": [good_buy], "sellLegs": [good_sell]});
    assert!(v(good.clone()).valid);
    assert_eq!(v(serde_json::json!(null)).errors, vec!["definition 须为对象（策略包：buyLegs/sellLegs/burstCooldown/modules）"]);
    assert_eq!(v(serde_json::json!([])).errors, vec!["definition 须为对象（策略包：buyLegs/sellLegs/burstCooldown/modules）"]);
    let r = v(serde_json::json!({"buyLegs": [good_buy], "sellLegs": [good_sell], "side": "buy"}));
    assert_eq!(r.errors, vec!["definition 携带未知顶层键 side（可用：buyLegs/sellLegs/burstCooldown/modules）"]);
    let mut empty_buy = good.clone();
    empty_buy["buyLegs"] = serde_json::json!([]);
    assert_eq!(v(empty_buy).errors, vec!["buyLegs 必须是非空数组"]);
    let mut no_sell = good.clone();
    no_sell.as_object_mut().unwrap().remove("sellLegs");
    assert_eq!(v(no_sell).errors, vec!["sellLegs 必须是非空数组"]);
    // retired sections
    let r = v(serde_json::json!({"buyLegs": [good_buy], "sellLegs": [good_sell], "stallClose": {"stallMs": 50000}}));
    assert_eq!(r.errors, vec![
        "definition 携带未知顶层键 stallClose（可用：buyLegs/sellLegs/burstCooldown/modules）",
        "stallClose: 已退役（T233 腿化——断流卖出改为 stall 签名卖腿〔condition 含 idleSecSinceLastSubstantialTick〕，请将包升级为 stall 卖腿形态）",
    ]);
    let r = v(serde_json::json!({"buyLegs": [good_buy], "sellLegs": [good_sell], "stallClose": "x"}));
    assert!(r.errors.iter().any(|e| e.starts_with("stallClose: 已退役")));
    let r = v(serde_json::json!({"buyLegs": [good_buy], "sellLegs": [good_sell], "gatePolicy": {}}));
    assert_eq!(r.errors, vec![
        "definition 携带未知顶层键 gatePolicy（可用：buyLegs/sellLegs/burstCooldown/modules）",
        "gatePolicy: 已退役（T216 迁 modules.pointType 类型路由——门控策略改由 point-type-router 注册表维护）",
    ]);
    // burstCooldown five exact messages
    assert_eq!(
        validate_burst_cooldown_section(&JsVal::str("x")).errors,
        vec!["burstCooldown 段形状非法（须为对象；{}=全默认启用）"]
    );
    assert_eq!(
        validate_burst_cooldown_section(&js("{}")).errors,
        Vec::<String>::new()
    );
    let bc = validate_burst_cooldown_section(&js(
        r#"{"check1Sec":0,"check1MinAbsorbBnb":-1,"check2ConfirmSec":0,"check2Sec":1,"check2MinAbsorbBnb":101}"#,
    ));
    assert_eq!(bc.errors, vec![
        "burstCooldown.check1Sec 须为整数 [1,600]（批1 检查点秒）",
        "burstCooldown.check1MinAbsorbBnb 须为数值 [0,100]（批1 承接冷盘线 BNB）",
        "burstCooldown.check2ConfirmSec 须为整数 [1,600]（批2 枯竭确认窗秒）",
        "burstCooldown.check2Sec 须为整数 [2,3600]（批2 兜底检查点秒）",
        "burstCooldown.check2MinAbsorbBnb 须为数值 [0,100]（批2 承接冷盘线 BNB）",
    ]);
    // c2=1 <= c1=0 is false (no extra error); true comparison case tested below
    assert_eq!(
        validate_burst_cooldown_section(&js(r#"{"check1Sec":15,"check2Sec":15}"#)).errors,
        vec!["burstCooldown.check2Sec(15) 必须大于 check1Sec(15)——批2 观察段为空则快线/兜底永不可达"]
    );
    // null does not default -> int error, comparison c2=30 <= null(0) false
    assert_eq!(
        validate_burst_cooldown_section(&js(r#"{"check1Sec":null}"#)).errors,
        vec!["burstCooldown.check1Sec 须为整数 [1,600]（批1 检查点秒）"]
    );
    // string numeric rejected
    assert_eq!(
        validate_burst_cooldown_section(&js(r#"{"check1Sec":"15"}"#)).errors,
        vec!["burstCooldown.check1Sec 须为整数 [1,600]（批1 检查点秒）"]
    );
    // modules
    let r = v(serde_json::json!({"buyLegs": [good_buy], "sellLegs": [good_sell], "modules": {"factorCheck": "v9"}}));
    assert_eq!(r.errors, vec!["modules.factorCheck: 策略包 modules.factorCheck 携带未知版本键 \"v9\"（可用：v1）"]);
    let r = v(serde_json::json!({"buyLegs": [good_buy], "sellLegs": [good_sell], "modules": {"nope": "v1"}}));
    assert_eq!(r.errors, vec![
        "modules.nope: 策略包 modules 携带未知模块名 \"nope\"（可用：factorCheck/cheatCheck/actFrontGate/buyPointCheck/pointType）",
        "modules 携带未知模块名 nope（可用：factorCheck/cheatCheck/actFrontGate/buyPointCheck/pointType）",
    ]);
    let r = v(serde_json::json!({"buyLegs": [good_buy], "sellLegs": [good_sell], "modules": []}));
    assert_eq!(r.errors, vec!["modules 段形状非法（须为对象：{模块名: 版本键}，键在场=模块启用）"]);
    // pointType binding requires modules.pointType
    let pt_buy = serde_json::json!({"condition": "x > 1", "pointType": "high_hold_retail"});
    let r = v(serde_json::json!({"buyLegs": [pt_buy], "sellLegs": [good_sell]}));
    assert_eq!(r.errors, vec!["买腿携带 pointType 绑定但 modules.pointType 未启用（T242：腿↔点位类型绑定依赖类型路由，无模块=绑定无消费点）"]);
    let r = v(serde_json::json!({"buyLegs": [pt_buy], "sellLegs": [good_sell], "modules": {"cheatCheck": "v1"}}));
    assert_eq!(r.errors, vec!["买腿携带 pointType 绑定但 modules.pointType 未启用（T242：腿↔点位类型绑定依赖类型路由，无模块=绑定无消费点）"]);
    assert!(v(serde_json::json!({"buyLegs": [pt_buy], "sellLegs": [good_sell], "modules": {"pointType": "v1"}})).valid);
    // modules.pointType null counts as not enabled
    assert!(!v(serde_json::json!({"buyLegs": [pt_buy], "sellLegs": [good_sell], "modules": {"pointType": null}})).valid);
    // invalid pointType id isn't caught by validatePack (validateLegs catches it)
    let bad_pt = serde_json::json!({"condition": "x > 1", "pointType": "nope"});
    let r = v(serde_json::json!({"buyLegs": [bad_pt], "sellLegs": [good_sell], "modules": {"pointType": "v1"}}));
    assert!(r.errors.iter().any(|e| e.starts_with("腿[0] pointType 绑定非法")));
}

#[test]
fn validate_experiment_point_types_rules() {
    let ks = min_ks();
    let _ = ks;
    let vp = |pt: Option<serde_json::Value>, pack: Option<serde_json::Value>| -> ValidationOutcome {
        let pt_v = pt.map(|x| serde_json::from_value::<JsVal>(x).unwrap()).unwrap_or(JsVal::Null);
        let pack_v = pack.map(|x| serde_json::from_value::<JsVal>(x).unwrap());
        validate_experiment_point_types(&pt_v, pack_v.as_ref())
    };
    let pack_on = Some(serde_json::json!({"modules": {"pointType": "v1"}}));
    // E1
    let r = vp(Some(serde_json::json!({"active": {"normal": true, "high_hold_retail": false}})), pack_on.clone());
    assert!(r.valid, "{:?}", r.errors);
    // E2 variants
    for pack in [
        Some(serde_json::json!({"modules": {}})),
        Some(serde_json::json!({})),
        None,
        Some(serde_json::json!({"modules": {"pointType": null}})),
    ] {
        let r = vp(Some(serde_json::json!({"active": {"normal": true}})), pack);
        assert_eq!(r.errors, vec!["引用策略包未启用 modules.pointType——点位类型激活覆盖无消费点（请换启用 pointType 的包，或不提交 pointTypes）"]);
    }
    // E3 / dirty shapes
    let dirty = vec![
        serde_json::json!([]),
        serde_json::json!({"active": {"normal": true}, "foo": 1}),
        serde_json::json!({"active": {"nope": false}}),
        serde_json::json!({"active": {"normal": "true"}}),
        serde_json::json!({"active": {"normal": false}}),
        serde_json::json!({"active": {}}),
        serde_json::json!({"active": {"normal": true}, "cardQuota": []}),
        serde_json::json!({"active": {"normal": true}, "cardQuota": {}}),
        serde_json::json!({"active": {"normal": true}, "cardQuota": {"nope": 0.5}}),
        serde_json::json!({"active": {"normal": true}, "cardQuota": {"normal": 0}}),
    ];
    for pt in dirty {
        let r = vp(Some(pt.clone()), pack_on.clone());
        assert!(!r.valid, "dirty {pt} should be invalid");
        assert!(r.errors[0].starts_with("[pointType] "), "dirty {pt}: {:?}", r.errors);
    }
    // specific messages
    let r = vp(Some(serde_json::json!({"active": {"normal": false}})), pack_on.clone());
    assert_eq!(r.errors, vec!["[pointType] normal 兜底类型不可停用——未命中任何类型的信号恒走 normal 全门语义，停用只会丢分类留痕（要停的是各类型时 normal 恒保留）"]);
    let r = vp(Some(serde_json::json!({"active": {"normal": true}, "foo": 1, "bar": 2})), pack_on.clone());
    assert_eq!(r.errors, vec!["[pointType] 实验 config.pointTypes 携带未知键 foo/bar（仅支持 active / cardQuota）"]);
    let r = vp(Some(serde_json::json!({"active": {"normal": true}, "cardQuota": {"nope": 0.5}})), pack_on.clone());
    assert!(r.errors[0].starts_with("[pointType] 实验 config.pointTypes.cardQuota 未知类型 \"nope\"（可用："));
    let r = vp(Some(serde_json::json!({"active": {"normal": true}, "cardQuota": {"normal": 0}})), pack_on.clone());
    assert!(r.errors[0].contains("cardQuota.normal 须为 (0,1] 的数"));
    // E4 two errors side by side
    let r = vp(Some(serde_json::json!({"active": {}})), Some(serde_json::json!({})));
    assert_eq!(r.errors.len(), 2);
    assert_eq!(r.errors[0], "[pointType] 实验 config.pointTypes.active 为空（无覆盖请删除该段）");
    assert!(r.errors[1].starts_with("引用策略包未启用 modules.pointType"));
    // E6 null/undefined pointTypes valid
    assert!(vp(None, pack_on.clone()).valid);
    // E7 modules other keys ignored by validateExperimentPointTypes
    let r = vp(
        Some(serde_json::json!({"active": {"normal": true}})),
        Some(serde_json::json!({"modules": {"pointType": "v1", "nope": "v1"}})),
    );
    assert!(r.valid);
    // cardQuota valid range includes 1
    let r = vp(
        Some(serde_json::json!({"active": {"normal": true}, "cardQuota": {"normal": 1, "high_hold_retail": 0.5}})),
        pack_on,
    );
    assert!(r.valid, "{:?}", r.errors);
}

#[test]
fn point_type_override_and_card_quota_details() {
    assert!(resolve_point_type_override(&JsVal::Null).unwrap().is_none());
    assert!(resolve_point_type_override(&JsVal::Undefined).unwrap().is_none());
    assert_eq!(
        resolve_point_type_override(&JsVal::str("x")).unwrap_err(),
        "[pointType] 实验 config.pointTypes 须为对象 {active: {类型 id: 布尔}, cardQuota?: {类型 id: 比例}}"
    );
    assert_eq!(
        resolve_point_type_override(&js(r#"{"active":{"normal":true},"x":1}"#)).unwrap_err(),
        "[pointType] 实验 config.pointTypes 携带未知键 x（仅支持 active / cardQuota）"
    );
    assert_eq!(
        resolve_point_type_override(&js(r#"{"active":[]}"#)).unwrap_err(),
        "[pointType] 实验 config.pointTypes.active 须为对象 {类型 id: 布尔}"
    );
    assert_eq!(
        resolve_point_type_override(&js(r#"{"active":{"normal":true},"cardQuota":[]}"#)).unwrap_err(),
        "[pointType] 实验 config.pointTypes.cardQuota 须为对象 {类型 id: 比例(0,1]}"
    );
    assert_eq!(
        resolve_point_type_override(&js(r#"{"active":{"normal":true},"cardQuota":{}}"#)).unwrap_err(),
        "[pointType] 实验 config.pointTypes.cardQuota 为空（无覆盖请删除该键）"
    );
    let ov = resolve_point_type_override(&js(r#"{"active":{"normal":true},"cardQuota":{"normal":0.5}}"#))
        .unwrap()
        .unwrap();
    assert!(ov.contains_key("normal"));
    assert!(!ov.contains_key("high_hold_retail"));
    let active = effective_point_type_active(Some(&ov));
    assert_eq!(active_lookup(&active, "normal"), Some(true));
    assert_eq!(active_lookup(&active, "market_maker_regular_pit"), Some(true)); // registry default
    assert_eq!(active_lookup(&active, "steady_trend_climb"), Some(false));
    let active_default = effective_point_type_active(None);
    assert_eq!(active_default.entries().len(), 29);
    assert_eq!(active_lookup(&active_default, "market_maker_regular_pit"), Some(true));
    assert_eq!(active_lookup(&active_default, "steady_trend_climb"), Some(false));
    // card quota public
    let q = resolve_point_type_card_quota(&js(r#"{"active":{"normal":true},"cardQuota":{"normal":1}}"#)).unwrap().unwrap();
    assert_eq!(q.get("normal"), Some(&JsVal::Number(1.0)));
    assert_eq!(
        resolve_point_type_card_quota(&JsVal::str("x")).unwrap_err(),
        "[pointType] 实验 config.pointTypes 须为对象 {active: {...}, cardQuota?: {类型 id: 比例}}"
    );
}

#[test]
fn sell_point_type_overrides_and_policy() {
    assert!(resolve_sell_point_type_override(&JsVal::Null).unwrap().is_none());
    assert_eq!(
        resolve_sell_point_type_override(&JsVal::str("x")).unwrap_err(),
        "[sellPointType] 实验 config.sellPointTypes 须为对象 {active: {类型 id: 布尔}, policy: {类型 id 或 *: {维度: 值}}}"
    );
    assert_eq!(
        resolve_sell_point_type_override(&js(r#"{}"#)).unwrap_err(),
        "[sellPointType] 实验 config.sellPointTypes 为空（无覆盖请删除该段）"
    );
    assert_eq!(
        resolve_sell_point_type_override(&js(r#"{"active":{}}"#)).unwrap_err(),
        "[sellPointType] 实验 config.sellPointTypes.active 为空（无覆盖请删除该段）"
    );
    assert!(resolve_sell_point_type_override(&js(r#"{"active":{},"policy":{"*":{"famousHold":"skip"}}}"#)).unwrap().is_none());
    assert!(resolve_sell_point_type_override(&js(r#"{"policy":{"*":{"famousHold":"skip"}}}"#)).unwrap().is_none());
    assert_eq!(
        resolve_sell_point_type_override(&js(r#"{"active":{"nope":true}}"#)).unwrap_err(),
        "[sellPointType] 实验 config.sellPointTypes.active 未知类型 \"nope\"（可用：market_maker_loss/mega_cap/ultra_cap/high_cap/mid_cap/low_cap/normal）"
    );
    assert_eq!(
        resolve_sell_point_type_override(&js(r#"{"active":{"normal":false}}"#)).unwrap_err(),
        "[sellPointType] normal 兜底类型不可停用——未命中任何类型的卖出信号恒走 normal，停用只会丢分类留痕（要停的是各类型时 normal 恒保留）"
    );
    assert_eq!(
        resolve_sell_point_type_override(&js(r#"{"active":{"normal":"true"}}"#)).unwrap_err(),
        "[sellPointType] 实验 config.sellPointTypes.active.normal 须为布尔，实际 \"true\""
    );
    let ov = resolve_sell_point_type_override(&js(r#"{"active":{"normal":true,"mid_cap":false}}"#)).unwrap().unwrap();
    let eff = effective_sell_point_type_active(Some(&ov));
    assert_eq!(eff.get("normal"), Some(&JsVal::Bool(true)));
    assert_eq!(eff.get("mid_cap"), Some(&JsVal::Bool(false)));
    assert_eq!(eff.get("ultra_cap"), Some(&JsVal::Bool(true)));
    // policy override
    assert!(resolve_sell_point_type_policy_override(&JsVal::Null).unwrap().is_none());
    assert_eq!(
        resolve_sell_point_type_policy_override(&JsVal::str("x")).unwrap_err(),
        "[sellPointType] 实验 config.sellPointTypes.policy 须为对象 {类型 id 或 *: {维度: 值}}"
    );
    assert_eq!(
        resolve_sell_point_type_policy_override(&js("{}")).unwrap_err(),
        "[sellPointType] 实验 config.sellPointTypes.policy 为空（无覆盖请删除该键）"
    );
    assert_eq!(
        resolve_sell_point_type_policy_override(&js(r#"{"nope":{}}"#)).unwrap_err(),
        "[sellPointType] 实验 config.sellPointTypes.policy 未知类型或通配 \"nope\"（可用：*/market_maker_loss/mega_cap/ultra_cap/high_cap/mid_cap/low_cap/normal）"
    );
    assert_eq!(
        resolve_sell_point_type_policy_override(&js(r#"{"*":{}}"#)).unwrap_err(),
        "[sellPointType] 实验 config.sellPointTypes.policy.* 为空对象（无覆盖请删除该键）"
    );
    let p = resolve_sell_point_type_policy_override(&js(r#"{"*":{"famousHold":"skip","stallQuietHold":{"lowActBnb30s":0.5,"mode":"extend"}},"mid_cap":{"activityHold":{"maxLossPct":10}}}"#)).unwrap().unwrap();
    assert_eq!(p.get("*").unwrap().prop("famousHold"), JsVal::str("skip"));
    assert_eq!(p.get("*").unwrap().prop("stallQuietHold").prop("mode"), JsVal::str("extend"));
    assert_eq!(p.get("mid_cap").unwrap().prop("activityHold").prop("maxLossPct"), JsVal::Number(10.0));
    // validatePolicyDims errors
    assert_eq!(
        validate_policy_dims(&JsVal::str("x"), "where").unwrap_err(),
        "[sellPointType] where 须为对象 {维度: 值}，实际 \"x\""
    );
    assert_eq!(
        validate_policy_dims(&js(r#"{"bogus":"skip"}"#), "where").unwrap_err(),
        "[sellPointType] where 携带未知维度 bogus"
    );
    assert_eq!(
        validate_policy_dims(&js(r#"{"famousHold":"nope"}"#), "where").unwrap_err(),
        "[sellPointType] where.famousHold 非法值 \"nope\"（可用：skip/active）"
    );
    assert!(validate_policy_dims(&js(r#"{"famousHold":"active","spikeExempt":"active"}"#), "where").is_ok());
    assert_eq!(
        validate_policy_dims(&js(r#"{"activityHold":{"minActBnb30s":0}}"#), "where").unwrap_err(),
        "[sellPointType] where.activityHold 非法：须为 {minActBnb30s>0?, maxLossPct>0且<100?} 或 'skip'，实际 {\"minActBnb30s\":0}"
    );
    assert_eq!(
        validate_policy_dims(&js(r#"{"stallQuietHold":{"mode":"nope"}}"#), "where").unwrap_err(),
        "[sellPointType] where.stallQuietHold.mode 非法值 \"nope\"（可用：filter/extend）"
    );
    assert_eq!(
        validate_policy_dims(&js(r#"{"stallQuietHold":{"zzz":1}}"#), "where").unwrap_err(),
        "[sellPointType] where.stallQuietHold 携带未知键 \"zzz\"（仅支持 lowActBnb30s/maxDrawdownPct/mode/extendIdleSec）"
    );
}

// ─────────────────────────────────────────────────────────────────────────────
// §2.5.3 _resolveStrategyPack / _buildStrategyConfig / writeback
// ─────────────────────────────────────────────────────────────────────────────

fn pack_buy(prio: f64, pt: Option<&str>) -> JsVal {
    let mut cfg = obj(vec![
        ("priority", JsVal::Number(prio)),
        ("cards", JsVal::Number(4.0)),
        ("condition", JsVal::str("tradeCount >= 6")),
    ]);
    if let Some(p) = pt {
        cfg = set(cfg, "pointType", JsVal::str(p));
    }
    cfg
}

fn pack_sell(prio: f64) -> JsVal {
    obj(vec![
        ("priority", JsVal::Number(prio)),
        ("cards", JsVal::str("all")),
        ("bypassDebounce", JsVal::Bool(true)),
        ("condition", JsVal::str("profitPercent <= -40")),
    ])
}

fn pack_def(buy: Vec<JsVal>, sell: Vec<JsVal>, modules: Option<JsVal>) -> JsVal {
    let mut pairs = vec![
        ("buyLegs", JsVal::array(buy)),
        ("sellLegs", JsVal::array(sell)),
    ];
    if let Some(m) = modules {
        pairs.push(("modules", m));
    }
    obj(pairs)
}

fn row(def: JsVal, name: &str, version: JsVal) -> PackRow {
    PackRow {
        id: JsVal::str("pack-id-1"),
        name: JsVal::str(name),
        version,
        definition: def,
    }
}

fn resolve_deps(pack_row: Option<PackRow>) -> PackResolveDeps {
    let mut d = PackResolveDeps::new(pack_row, "2026-01-01T00:00:00.000Z");
    d.fa_keys = FactorKeySets::baseline().fa;
    d
}

fn resolve_cfg(cfg: JsVal, deps: &PackResolveDeps) -> Result<ResolvedStrategyPack, StrategyError> {
    resolve_strategy_pack(&cfg, &JsVal::str("exp-t202"), deps)
}

#[test]
fn resolve_pack_and_build_strategy_config() {
    let cfg_sid = js(r#"{"strategyId":"pack-id-1"}"#);
    // SE-PK-001 legacy embedded legs
    let d = resolve_deps(None);
    let cfg = js(r#"{"strategiesConfig":{"buyStrategies":[{"priority":1}]}}"#);
    let err = resolve_cfg(cfg, &d).unwrap_err();
    assert_eq!(
        err.message(),
        "[T202] 实验 exp-t202 携带旧内嵌策略腿（strategiesConfig.buy/sellStrategies）——已不前向兼容。请在策略库建/选交易策略包，并把实验 config 换为顶层 strategyId（克隆脚本 clone-experiment.cjs --pack <包名> 可转换；存量实验行不迁移不删除）"
    );
    // has strategyId -> old embedded legs ignored
    let def = pack_def(vec![pack_buy(1.0, None)], vec![pack_sell(2.0)], None);
    let d2 = resolve_deps(Some(row(def.clone(), "ok", JsVal::Number(1.0))));
    let cfg = js(r#"{"strategyId":"pack-id-1","strategiesConfig":{"buyStrategies":[{"priority":1}]}}"#);
    assert!(resolve_cfg(cfg, &d2).is_ok());
    // SE-PK-002 no strategyId no legs -> early return
    let res = resolve_cfg(js("{}"), &d).unwrap();
    assert!(res.early_return);
    assert!(res.strategy_definition.is_none());
    assert!(res.point_type_active_by_id.is_none());
    assert_eq!(
        res.build_strategy_config().unwrap_err().message(),
        "实验 exp-t202 没有配置交易策略。请在实验配置中设置顶层 config.strategyId（策略库交易策略包）。"
    );
    assert_eq!(
        build_strategy_config_without_pack(&JsVal::str("exp-t202")).unwrap_err().message(),
        "实验 exp-t202 没有配置交易策略。请在实验配置中设置顶层 config.strategyId（策略库交易策略包）。"
    );
    // SE-PK-003 pack lookup failure
    let err = resolve_cfg(cfg_sid.clone(), &resolve_deps(None)).unwrap_err();
    assert_eq!(err.message(), "[T202] 策略包解析失败（strategyId=pack-id-1）: 未找到");
    let mut d3 = resolve_deps(None);
    d3.pack_error = Some("row not found".into());
    assert_eq!(
        resolve_cfg(cfg_sid.clone(), &d3).unwrap_err().message(),
        "[T202] 策略包解析失败（strategyId=pack-id-1）: row not found"
    );
    let mut d4 = resolve_deps(None);
    d4.pack_error = Some(String::new());
    assert!(resolve_cfg(cfg_sid.clone(), &d4).unwrap_err().message().ends_with(": 未找到"));
    // SE-PK-004 bad definition
    let bad_def = js(r#"{"buyLegs":[{"priority":1,"condition":"tradeCount >= 6"}]}"#);
    let d5 = resolve_deps(Some(row(bad_def, "坏包", JsVal::Number(3.0))));
    assert_eq!(
        resolve_cfg(cfg_sid.clone(), &d5).unwrap_err().message(),
        "[T202] 策略包 坏包 definition 非法（buyLegs/sellLegs 须为非空数组）"
    );
    // SE-PK-005 modules unknown version
    let def = pack_def(
        vec![pack_buy(1.0, None)],
        vec![pack_sell(2.0)],
        Some(js(r#"{"cheatCheck":"v7"}"#)),
    );
    let d6 = resolve_deps(Some(row(def, "坏模块包", JsVal::Number(1.0))));
    assert_eq!(
        resolve_cfg(cfg_sid.clone(), &d6).unwrap_err().message(),
        "策略包 modules.cheatCheck 携带未知版本键 \"v7\"（可用：v1/v2）"
    );
    // modules shape error
    let def = pack_def(vec![pack_buy(1.0, None)], vec![pack_sell(2.0)], Some(JsVal::array(vec![])));
    let d7 = resolve_deps(Some(row(def, "m", JsVal::Number(1.0))));
    assert_eq!(
        resolve_cfg(cfg_sid.clone(), &d7).unwrap_err().message(),
        "策略包 modules 段形状非法（须为对象）"
    );
    // empty modules → {}
    let def = pack_def(vec![pack_buy(1.0, None)], vec![pack_sell(2.0)], Some(js("{}")));
    let res = resolve_cfg(cfg_sid.clone(), &resolve_deps(Some(row(def, "m", JsVal::Number(1.0))))).unwrap();
    assert_eq!(res.strategy_resolved.unwrap().prop("modules"), JsVal::object());
    // SE-PK-006 T263 whole-pack
    let sell_bad = vec![
        js(r#"{"id":"stall","priority":0,"cards":"all","bypassDebounce":true,"condition":"profitPercent <= -40"}"#),
        js(r#"{"priority":2,"cards":"all","condition":"profitPercent <= -41"}"#),
        js(r#"{"id":"trendLostSell","priority":1,"cards":"all","condition":"profitPercent <= -42","sellDebounce":{"minTicks":8}}"#),
    ];
    let def = pack_def(vec![pack_buy(1.0, None)], sell_bad, None);
    let res = resolve_cfg(
        cfg_sid.clone(),
        &resolve_deps(Some(row(def, "旧口径包", JsVal::Number(2.0)))),
    )
    .unwrap_err();
    let expected_t263 = format!(
        "[T263] 策略包 旧口径包 v2 有 2/3 条卖腿未按新口径配置去抖（卖腿去抖是卖出策略的一部分，无引擎级缺省）——拒绝启动：\n  卖腿[1] 卖腿未配置去抖（T263：卖腿去抖是卖出策略的一部分，无引擎级缺省）——二选一：bypassDebounce:true（立即卖）或 sellDebounce:{{debounceMs,minTicks,maxWaitMs}}（确认窗）\n  卖腿[2](trendLostSell) sellDebounce 三键须齐全（debounceMs=冻结时间 / minTicks=证据 tick 数 / maxWaitMs=等待上限；T263 起不再回落引擎级缺省），缺：debounceMs/maxWaitMs\n（存量包可用 scripts/migrate-sell-debounce-legs.cjs 补齐，或在策略库页逐腿配置）"
    );
    assert_eq!(res.message(), expected_t263);
    // SE-PK-007 T29X
    let sell_kind_bad = vec![js(r#"{"id":"bad","priority":1,"cards":"all","bypassDebounce":true,"sellKind":"nope","condition":"profitPercent <= -42"}"#)];
    let def = pack_def(vec![pack_buy(1.0, None)], sell_kind_bad, None);
    let res = resolve_cfg(
        cfg_sid.clone(),
        &resolve_deps(Some(row(def, "坏分类", JsVal::Number(1.0)))),
    )
    .unwrap_err();
    assert_eq!(
        res.message(),
        "[T29X] 策略包 坏分类 v1 有 1 条卖腿卖出信号二分类配置非法——拒绝启动：\n  卖腿[0](bad) sellKind 非法值 \"nope\"（仅支持 'proactive' | 'detection'）"
    );
    // T233 stallClose
    let mut def = pack_def(vec![pack_buy(1.0, None)], vec![pack_sell(2.0)], None);
    def = set(def, "stallClose", js(r#"{"stallMs":50000}"#));
    let res = resolve_cfg(cfg_sid, &resolve_deps(Some(row(def, "v16-残留", JsVal::Number(16.0))))).unwrap_err();
    assert_eq!(
        res.message(),
        "[T233] 策略包 v16-残留 v16 携带已退役段 stallClose——断流卖出已腿化（stall 签名卖腿 condition 含 idleSecSinceLastSubstantialTick）。请将包升级为 stall 卖腿形态（deploy-trading-strategy.cjs 最新版产物）"
    );
}

#[test]
fn resolve_pack_point_types_card_quota_and_premise() {
    let cfg_sid = |extra: &str| -> JsVal {
        if extra.is_empty() {
            js(r#"{"strategyId":"pack-id-1"}"#)
        } else {
            js(&format!(r#"{{"strategyId":"pack-id-1",{extra}}}"#))
        }
    };
    let p1 = pack_buy(1.0, None);
    let p16 = pack_buy(16.0, Some("famous_holder_cold_pit"));
    let p19 = pack_buy(19.0, Some("steady_trend_climb"));
    let mk_def = |on: bool, buy: Vec<JsVal>| -> JsVal {
        let modules = if on {
            Some(js(r#"{"cheatCheck":"v1","pointType":"v1"}"#))
        } else {
            Some(js(r#"{"cheatCheck":"v1"}"#))
        };
        pack_def(buy, vec![pack_sell(2.0)], modules)
    };
    // E1 default registry
    let d = resolve_deps(Some(row(mk_def(true, vec![p1.clone(), p16.clone(), p19.clone()]), "pt-包", JsVal::Number(1.0))));
    let res = resolve_cfg(cfg_sid(""), &d).unwrap();
    assert_eq!(
        serde_json::to_value(res.point_type_disabled_legs.iter().map(|v| v.to_fixture_json()).collect::<Vec<_>>()).unwrap(),
        serde_json::json!([16, 19])
    );
    let audit = res.strategy_resolved.as_ref().unwrap().prop("pointTypes");
    assert_eq!(audit.prop("source"), JsVal::str("registry"));
    assert_eq!(audit.prop("inactive").as_array().unwrap()[0], JsVal::str("downtrend_recovery_reentry"));
    assert_eq!(audit.prop("active").as_array().unwrap().len(), 11);
    assert_eq!(audit.prop("inactive").as_array().unwrap().len(), 18);
    assert_eq!(audit.prop("cardQuota"), JsVal::Null);
    let built = res.build_strategy_config().unwrap();
    assert_eq!(built.prop("buyStrategies").as_array().unwrap().len(), 1);
    assert_eq!(built.prop("sellStrategies").as_array().unwrap().len(), 1);
    assert_eq!(res.strategy_definition.as_ref().unwrap().prop("buyLegs").as_array().unwrap().len(), 3);
    // E2 only normal
    let d = resolve_deps(Some(row(mk_def(true, vec![p1.clone(), p16.clone(), p19.clone()]), "pt-包", JsVal::Number(1.0))));
    let only_normal = {
        let active = effective_point_type_active(None);
        let entries: Vec<(String, JsVal)> = active
            .entries()
            .iter()
            .map(|(k, _)| (k.clone(), JsVal::Bool(k == "normal")))
            .collect();
        JsVal::object_pairs([("active", JsVal::object_from(entries))])
    };
    let cfg = obj(vec![
        ("strategyId", JsVal::str("pack-id-1")),
        ("pointTypes", only_normal.clone()),
    ]);
    let res = resolve_cfg(cfg, &d).unwrap();
    assert_eq!(
        serde_json::to_value(res.point_type_disabled_legs.iter().map(|v| v.to_fixture_json()).collect::<Vec<_>>()).unwrap(),
        serde_json::json!([16, 19])
    );
    let audit = res.strategy_resolved.as_ref().unwrap().prop("pointTypes");
    assert_eq!(audit.prop("source"), JsVal::str("experiment"));
    assert_eq!(audit.prop("active"), JsVal::array(vec![JsVal::str("normal")]));
    assert_eq!(audit.prop("inactive").as_array().unwrap().len(), 28);
    // E3 partial
    let partial_entries: Vec<(String, JsVal)> = effective_point_type_active(None)
        .entries()
        .iter()
        .map(|(k, _)| {
            let on = k == "normal" || k == "steady_trend_climb";
            (k.clone(), JsVal::Bool(on))
        })
        .collect();
    let cfg = obj(vec![
        ("strategyId", JsVal::str("pack-id-1")),
        ("pointTypes", JsVal::object_pairs([("active", JsVal::object_from(partial_entries))])),
    ]);
    let res = resolve_cfg(cfg, &d).unwrap();
    assert_eq!(
        serde_json::to_value(res.point_type_disabled_legs.iter().map(|v| v.to_fixture_json()).collect::<Vec<_>>()).unwrap(),
        serde_json::json!([16])
    );
    assert_eq!(res.build_strategy_config().unwrap().prop("buyStrategies").as_array().unwrap().len(), 2);
    // E4 failures
    // cfg.pointTypes present but modules.pointType off
    let d_no = resolve_deps(Some(row(mk_def(false, vec![p1.clone()]), "无pt", JsVal::Number(1.0))));
    let cfg = obj(vec![
        ("strategyId", JsVal::str("pack-id-1")),
        ("pointTypes", only_normal.clone()),
    ]);
    assert_eq!(
        resolve_cfg(cfg, &d_no).unwrap_err().message(),
        "[pointType] 实验 config.pointTypes 在场但策略包未启用 modules.pointType——点位类型激活覆盖无消费点，拒启（请换用启用 pointType 的策略包或删除该段）"
    );
    // unknown type
    let d_on = resolve_deps(Some(row(mk_def(true, vec![p1.clone(), p16.clone(), p19.clone()]), "pt-包", JsVal::Number(1.0))));
    let cfg = obj(vec![
        ("strategyId", JsVal::str("pack-id-1")),
        ("pointTypes", js(r#"{"active":{"nope":false}}"#)),
    ]);
    assert!(resolve_cfg(cfg, &d_on).unwrap_err().message().starts_with("[pointType] 实验 config.pointTypes.active 未知类型 \"nope\"（可用："));
    // normal false
    let cfg = obj(vec![
        ("strategyId", JsVal::str("pack-id-1")),
        ("pointTypes", js(r#"{"active":{"normal":false}}"#)),
    ]);
    assert_eq!(
        resolve_cfg(cfg, &d_on).unwrap_err().message(),
        "[pointType] normal 兜底类型不可停用——未命中任何类型的信号恒走 normal 全门语义，停用只会丢分类留痕（要停的是各类型时 normal 恒保留）"
    );
    // bad binding unknown
    let d_bad = resolve_deps(Some(row(mk_def(true, vec![p1.clone(), pack_buy(20.0, Some("nope"))]), "坏绑定", JsVal::Number(1.0))));
    assert!(resolve_cfg(cfg_sid(""), &d_bad).unwrap_err().message().starts_with("[pointType] 买腿[1]（P20）pointType 绑定非法 \"nope\"（须为注册表内非 normal 类型 id："));
    // binding without module
    let d_bind_no_mod = resolve_deps(Some(row(mk_def(false, vec![p1.clone(), p16.clone()]), "无模块", JsVal::Number(1.0))));
    assert_eq!(
        resolve_cfg(cfg_sid(""), &d_bind_no_mod).unwrap_err().message(),
        "[pointType] 买腿 P16 携带 pointType 绑定 famous_holder_cold_pit 但策略包未启用 modules.pointType——绑定无消费点（腿↔类型绑定依赖类型路由），拒启"
    );
    // all buy legs disabled by override
    let d_clear = resolve_deps(Some(row(mk_def(true, vec![p16.clone()]), "清除", JsVal::Number(1.0))));
    let cfg = obj(vec![
        ("strategyId", JsVal::str("pack-id-1")),
        ("pointTypes", only_normal.clone()),
    ]);
    assert_eq!(
        resolve_cfg(cfg, &d_clear).unwrap_err().message(),
        "[pointType] 实验 exp-t202 的点位类型激活覆盖使买腿清空（专属腿 P16 全部停用）——永不触发，拒启"
    );
    // cardQuota audit
    let active_only_normal = only_normal.clone();
    let mut active_entries = active_only_normal.prop("active");
    let _ = &mut active_entries;
    let cfg = obj(vec![
        ("strategyId", JsVal::str("pack-id-1")),
        (
            "pointTypes",
            JsVal::object_pairs([
                ("active", active_only_normal.prop("active")),
                ("cardQuota", js(r#"{"normal":0.5}"#)),
            ]),
        ),
    ]);
    let res = resolve_cfg(cfg, &d_on).unwrap();
    let audit = res.strategy_resolved.as_ref().unwrap().prop("pointTypes");
    assert_eq!(audit.prop("cardQuota"), js(r#"{"normal":0.5}"#));
    assert_eq!(res.point_type_card_quota.unwrap().get("normal"), Some(&JsVal::Number(0.5)));
    // no pointType module: premise not resolved but premiseFailExitActive still computed
    let premise_sell = js(r#"{"id":"premiseFail","priority":2,"cards":"all","bypassDebounce":true,"condition":"entryPremiseFailed == 1"}"#);
    let def = pack_def(vec![p1.clone()], vec![premise_sell], None);
    let res = resolve_cfg(cfg_sid(""), &resolve_deps(Some(row(def, "无pt前提", JsVal::Number(1.0))))).unwrap();
    assert!(res.premise_fail_exit_active);
    assert!(!res.premise_enabled);
    assert!(res.premise_by_type.is_empty());
    // pointType module on with mm_early_confirm bound leg -> premise enabled
    let p29 = pack_buy(29.0, Some("mm_early_confirm"));
    let def = pack_def(
        vec![p29, pack_buy(1.0, None)],
        vec![js(r#"{"id":"premiseFail","priority":2,"cards":"all","bypassDebounce":true,"condition":"entryPremiseFailed == 1"}"#)],
        Some(js(r#"{"pointType":"v1"}"#)),
    );
    let res = resolve_cfg(cfg_sid(""), &resolve_deps(Some(row(def, "有pt前提", JsVal::Number(1.0))))).unwrap();
    assert!(res.premise_enabled);
    assert_eq!(res.premise_by_type.len(), 1);
    assert_eq!(res.premise_by_type[0].0, "mm_early_confirm");
    assert_eq!(res.premise_by_type[0].1.confirm_type_id, "market_maker_regular_pit");
    assert!(!res.premise_by_type[0].1.confirm_gate);
    assert!(res.premise_leg_ids.premise_leg_ids.contains(&"buy_0_29".to_string()));
}

#[test]
fn strategy_resolved_writeback() {
    let cfg = js(r#"{"tradeAmount":0.2}"#);
    let resolved = js(r#"{"id":"x"}"#);
    // success -> merged config updated
    let out = apply_strategy_resolved_writeback(&cfg, &resolved, ConfigUpdateOutcome::Ok(js(r#"{"success":true}"#)));
    assert!(out.warning.is_none());
    assert_eq!(out.updated_config.unwrap().prop("strategyResolved"), resolved);
    let out = apply_strategy_resolved_writeback(&cfg, &resolved, ConfigUpdateOutcome::Ok(JsVal::Undefined));
    assert!(out.updated_config.is_some());
    let out = apply_strategy_resolved_writeback(&cfg, &resolved, ConfigUpdateOutcome::Ok(JsVal::Null));
    assert!(out.updated_config.is_some());
    // success:false -> not updated + warning
    let out = apply_strategy_resolved_writeback(
        &cfg,
        &resolved,
        ConfigUpdateOutcome::Ok(js(r#"{"success":false,"error":"stub-down"}"#)),
    );
    assert!(out.updated_config.is_none());
    assert_eq!(
        out.warning.unwrap(),
        "strategyResolved 审计写回失败（不影响启动）: stub-down"
    );
    let out = apply_strategy_resolved_writeback(&cfg, &resolved, ConfigUpdateOutcome::Ok(js(r#"{"success":false}"#)));
    assert_eq!(
        out.warning.unwrap(),
        "strategyResolved 审计写回失败（不影响启动）: 未知错误"
    );
    // thrown -> warning, not updated
    let out = apply_strategy_resolved_writeback(&cfg, &resolved, ConfigUpdateOutcome::Err("boom".into()));
    assert!(out.updated_config.is_none());
    assert_eq!(
        out.warning.unwrap(),
        "strategyResolved 审计写回异常（不影响启动）: boom"
    );
}

#[test]
fn main_pack_resolve_oracle() {
    let expected: serde_json::Value = serde_json::from_str(MAIN_PACK_EXPECTED_JSON).unwrap();
    let pack = main_pack();
    let def = pack;
    let d = resolve_deps(Some(PackRow {
        id: JsVal::str("pack-id-1"),
        name: JsVal::str("trading-standard-v1"),
        version: JsVal::Number(185.0),
        definition: def,
    }));
    let cfg = js(r#"{"strategyId":"pack-id-1"}"#);
    let res = resolve_cfg(cfg, &d).unwrap();
    let exp = &expected["resolve"];
    let disabled_json = serde_json::to_value(res.point_type_disabled_legs.iter().map(|v| v.to_fixture_json()).collect::<Vec<_>>()).unwrap();
    assert_eq!(disabled_json, exp["disabledLegs"]);
    let sr = res.strategy_resolved.clone().unwrap();
    assert_eq!(sr.prop("modules").to_fixture_json(), exp["modules"]);
    assert_eq!(sr.prop("pointTypes").to_fixture_json(), exp["pointTypes"]);
    assert_eq!(sr.prop("sellPointTypes").to_fixture_json(), exp["sellPointTypes"]);
    assert_eq!(sr.keys(), exp["strategy_resolved_keys"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect::<Vec<_>>());
    assert_eq!(sr.prop("legs").prop("buyLegs").as_array().unwrap().len(), exp["legs_buy_len"].as_u64().unwrap() as usize);
    assert_eq!(sr.prop("legs").prop("sellLegs").as_array().unwrap().len(), exp["legs_sell_len"].as_u64().unwrap() as usize);
    assert_eq!(res.strategy_definition.as_ref().unwrap().prop("buyLegs").as_array().unwrap().len(), exp["strategy_definition_buy_len"].as_u64().unwrap() as usize);
    assert_eq!(res.premise_enabled, exp["premiseEnabled"].as_bool().unwrap());
    assert_eq!(res.premise_fail_exit_active, exp["premiseFailExitActive"].as_bool().unwrap());
    assert_eq!(
        res.premise_by_type.iter().map(|(k, _)| k.clone()).collect::<Vec<_>>(),
        exp["premiseByTypeKeys"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect::<Vec<_>>()
    );
    let built = res.build_strategy_config().unwrap();
    assert_eq!(built.prop("buyStrategies").as_array().unwrap().len(), exp["built_buy_len"].as_u64().unwrap() as usize);
    assert_eq!(built.prop("sellStrategies").as_array().unwrap().len(), exp["built_sell_len"].as_u64().unwrap() as usize);
}

// ─────────────────────────────────────────────────────────────────────────────
// §2.2 Factor key sets / FactorBuilder getAvailableFactorIds
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn factor_key_sets_baseline() {
    let fa = get_available_factor_ids();
    assert_eq!(fa.len(), 490 + 5);
    assert_eq!(FA_BASELINE_FACTOR_IDS.len(), 490);
    for k in ["buyTaxBps", "sellTaxBps", "taxRoundTripBps", "isTaxToken", "protocolFeeBps"] {
        assert!(fa.contains_str(k), "tax key {k} missing");
    }
    assert_eq!(HARDCODED_AVAILABLE_FACTOR_IDS.len(), 59);
    for k in HARDCODED_AVAILABLE_FACTOR_IDS {
        assert!(fa.contains_str(k), "hardcoded key {k} missing from FA set");
    }
    assert!(!fa.contains_str("gmgnRiskCovered"));
    assert!(!fa.contains_str("earlyTradesRouterPct"));
    let pb = pre_buy_baseline_key_set();
    assert_eq!(pb.len(), 82);
    assert!(pb.contains_str("gmgnRiskCovered"));
    assert!(pb.contains_str("narrativeRating"));
    assert!(!pb.contains_str("tokenAgeSec"));
    let gm = gmgn_baseline_key_set();
    assert_eq!(gm.len(), 28);
    assert!(gm.contains_str("gmgnRiskCovered"));
    assert!(gm.contains_str("narrativeCategory"));
    assert!(gm.contains_str("gwpRefetchCount"));
    // every FA key accepted in condition
    let ks = FactorKeySets::baseline();
    for k in FA_BASELINE_FACTOR_IDS {
        let legs: JsVal = serde_json::from_value(serde_json::json!([{"condition": format!("{k} >= 1")}])).unwrap();
        let r = validate_legs("buy", &legs, &ks);
        assert!(r.valid, "FA key {k} rejected: {:?}", r.errors);
    }
    // every PreBuy key accepted in preBuyCheckCondition
    for k in PRE_BUY_CONDITION_FACTOR_KEYS {
        let legs: JsVal = serde_json::from_value(serde_json::json!([{"condition": "tradeCount >= 1", "preBuyCheckCondition": format!("{k} >= 1"), "repeatBuyCheckCondition": format!("{k} IS NULL OR {k} >= 1")}])).unwrap();
        let r = validate_legs("buy", &legs, &ks);
        assert!(r.valid, "PreBuy key {k} rejected: {:?}", r.errors);
    }
    // every GMGN key accepted in gmgnCheckCondition
    for k in GMGN_CONDITION_FACTOR_KEYS {
        let legs: JsVal = serde_json::from_value(serde_json::json!([{"condition": "tradeCount >= 1", "gmgnCheckCondition": format!("{k} >= 1")}])).unwrap();
        let r = validate_legs("buy", &legs, &ks);
        assert!(r.valid, "GMGN key {k} rejected: {:?}", r.errors);
    }
    // cross-set rejects
    let legs: JsVal = serde_json::from_value(serde_json::json!([{"condition": "gmgnRiskCovered == 1"}])).unwrap();
    assert!(!validate_legs("buy", &legs, &ks).valid);
    let legs: JsVal = serde_json::from_value(serde_json::json!([{"condition": "tradeCount >= 1", "preBuyCheckCondition": "tokenAgeSec < 90"}])).unwrap();
    assert!(!validate_legs("buy", &legs, &ks).valid);
    let legs: JsVal = serde_json::from_value(serde_json::json!([{"condition": "tradeCount >= 1", "gmgnCheckCondition": "gmgnRiskCovered == 1"}])).unwrap();
    assert!(validate_legs("buy", &legs, &ks).valid);
    let legs: JsVal = serde_json::from_value(serde_json::json!([{"condition": "tradeCount >= 1", "gmgnCheckCondition": "tokenAgeSec < 90"}])).unwrap();
    assert!(!validate_legs("buy", &legs, &ks).valid);
}

#[test]
fn non_finite_and_undefined_fixture_encoding() {
    let cfg = obj(vec![
        ("id", JsVal::str("L")),
        ("name", JsVal::str("leg")),
        ("action", JsVal::str("buy")),
        ("priority", JsVal::Number(f64::NAN)),
        ("condition", JsVal::str("x > 1")),
        ("cumulativeLossLockPct", JsVal::Number(f64::NEG_INFINITY)),
        ("maxExecutions", JsVal::Number(f64::INFINITY)),
    ]);
    let s = load_ok(cfg, None);
    let j = s.to_fixture_json();
    assert_eq!(j["priority"], serde_json::json!({"$jsNumber": "NaN"}));
    assert_eq!(j["cumulativeLossLockPct"], serde_json::json!({"$jsNumber": "-Infinity"}));
    assert_eq!(j["maxExecutions"], serde_json::json!({"$jsNumber": "Infinity"}));
    // JsVal fixture decode markers
    let decoded: JsVal = serde_json::from_str(r#"{"a":{"$jsNumber":"NaN"},"b":{"$jsUndefined":true}}"#).unwrap();
    assert!(matches!(decoded.prop("a"), JsVal::Number(n) if n.is_nan()));
    assert_eq!(decoded.prop("b"), JsVal::Undefined);
    // getStrategy missing is Option::None (JS undefined, not null) while status is None (JS null)
    let engine = StrategyEngine::new();
    assert!(engine.get_strategy(&JsVal::str("missing")).is_none());
    assert!(engine.get_strategy_status(&JsVal::str("missing")).is_none());
}

#[test]
fn from_config_null_throws_and_undefined_defaults() {
    // JS `new StrategyEngine()` / `new StrategyEngine(undefined)` uses default `{}` -> empty engine.
    assert!(StrategyEngine::from_config(&JsVal::Undefined).unwrap().strategies().is_empty());
    let empty_cfg = js("{}");
    assert!(StrategyEngine::from_config(&empty_cfg).unwrap().strategies().is_empty());
    // JS `new StrategyEngine(null)` reads `config.strategies` -> exact TypeError.
    let err = match StrategyEngine::from_config(&JsVal::Null) {
        Ok(_) => panic!("expected TypeError"),
        Err(e) => e,
    };
    assert!(err.is_type_error);
    assert_eq!(err.message(), "Cannot read properties of null (reading 'strategies')");
    // config.strategies falsy/nullish skips loading (JS `if (config.strategies)`).
    let cfg = js(r#"{"strategies":null}"#);
    assert!(StrategyEngine::from_config(&cfg).unwrap().strategies().is_empty());
    // loadStrategies(null / undefined) throws TypeError on `.length`.
    let mut engine = StrategyEngine::new();
    let err = engine.load_strategies_value(&JsVal::Null, None, None, None).unwrap_err();
    assert!(err.is_type_error);
    assert_eq!(err.message(), "Cannot read properties of null (reading 'length')");
    let err = engine.load_strategies_value(&JsVal::Undefined, None, None, None).unwrap_err();
    assert!(err.is_type_error);
    assert_eq!(err.message(), "Cannot read properties of undefined (reading 'length')");
    // array-like object with length 0 behaves as empty
    let cfg = js(r#"{"strategies":{"length":0}}"#);
    assert!(StrategyEngine::from_config(&cfg).unwrap().strategies().is_empty());
}

#[test]
fn js_strict_eq_aggregate_identity() {
    // Different empty aggregates are distinct references.
    let a1 = JsVal::array(vec![]);
    let a2 = JsVal::array(vec![]);
    assert!(!a1.js_strict_eq(&a2));
    assert!(a1.js_strict_eq(&a1.clone())); // clone shares identity
    let o1 = JsVal::object_from(vec![]);
    let o2 = JsVal::object_from(vec![]);
    assert!(!o1.js_strict_eq(&o2));
    assert!(o1.js_strict_eq(&o1.clone()));
    // Non-empty different references also unequal even with identical structure.
    let n1 = JsVal::array(vec![JsVal::Number(1.0)]);
    let n2 = JsVal::array(vec![JsVal::Number(1.0)]);
    assert!(!n1.js_strict_eq(&n2));
    assert!(n1.js_strict_eq(&n1.clone()));
    // Structural equality still holds for ordinary comparisons (fixtures/tests).
    assert_eq!(JsVal::array(vec![JsVal::Number(1.0)]), JsVal::array(vec![JsVal::Number(1.0)]));
    assert_eq!(JsVal::object_from(vec![("a".into(), JsVal::Bool(true))]), js(r#"{"a":true}"#));

    // Strategy whose id is an empty array reference: only the same reference matches.
    let id_ref = JsVal::array(vec![]);
    let cfg = set(simple_leg("A", "buy", JsVal::Number(1.0), "x > 1"), "id", id_ref.clone());
    let mut engine = load_many(vec![cfg]);
    assert!(engine.get_strategy(&JsVal::array(vec![])).is_none());
    assert!(engine.get_strategy_status(&JsVal::array(vec![])).is_none());
    assert!(engine.get_strategy(&JsVal::object_from(vec![])).is_none());
    assert!(engine.get_strategy(&id_ref).is_some());
    assert!(engine.set_strategy_enabled(&JsVal::array(vec![]), JsVal::Bool(false)) == false);
    assert!(engine.set_strategy_enabled(&id_ref.clone(), JsVal::Bool(false)));
    assert!(engine.set_strategy_enabled(&id_ref, JsVal::Bool(true)));
    // excludeStrategyIds uses strict equality too.
    let factors = FactorResults::from_object_pairs([("x", JsValue::Number(2.0))]);
    let opts_diff = EvalOptions { exclude_strategy_ids: Some(vec![JsVal::array(vec![])]) };
    assert!(engine.evaluate(&factors, 0.0, None, None, Some(&opts_diff)).unwrap().is_some());
    let opts_same = EvalOptions { exclude_strategy_ids: Some(vec![id_ref.clone()]) };
    assert!(engine.evaluate(&factors, 0.0, None, None, Some(&opts_same)).unwrap().is_none());
}

#[test]
fn number_to_string_tie_in_engine_error_message() {
    // B-2 T2 path: numeric id is rendered via JsVal::js_to_string (Number::toString).
    let cfg = js(
        r#"{"id":619768206561690.2,"name":"n","action":"hold","priority":1,"condition":"x > 1"}"#,
    );
    let err = load_err(cfg, None);
    assert_eq!(
        err,
        "策略[619768206561690.2]的action必须是 'buy' 或 'sell'"
    );
}

#[test]
fn json_key_order_preserved_and_used_in_error_messages() {
    // Non-canonical (non-sorted) key order must survive parsing into JsVal.
    let raw: JsVal = serde_json::from_str(r#"{"z":1,"a":2,"m":3}"#).unwrap();
    assert_eq!(raw.keys(), vec!["z", "a", "m"]);
    assert_eq!(raw.js_json_stringify(), r#"{"z":1,"a":2,"m":3}"#);
    // Direct serde_json::Value -> JsVal path also preserves order (preserve_order).
    let v: serde_json::Value = serde_json::from_str(r#"{"z":1,"a":2,"m":3}"#).unwrap();
    assert_eq!(JsVal::from_json_value(&v).keys(), vec!["z", "a", "m"]);
    // Error message embeds JSON.stringify(raw) in insertion order.
    let raw_non_object = js(r#"[{"z":1,"a":2,"m":3}]"#);
    let r = normalize_sell_debounce_by_type(&raw_non_object);
    let msg = r.error.unwrap();
    assert!(
        msg.contains(r#"[{"z":1,"a":2,"m":3}]"#),
        "message should keep insertion order: {msg}"
    );
    let ks = FactorKeySets::baseline();
    let legs = js(r#"[{"id":"L","action":"buy","priority":1,"condition":"tradeCount >= 1","buyPhase":{"z":1,"a":2}}]"#);
    let vr = validate_legs_value(&JsVal::str("buy"), &legs, &ks);
    assert!(!vr.valid);
    assert!(
        vr.errors.iter().any(|e| e.contains(r#"{"z":1,"a":2}"#)),
        "validate message should keep insertion order: {:?}",
        vr.errors
    );
    // High-precision JSON number parsing round-trips (float_roundtrip feature).
    let n: JsVal = serde_json::from_str("6.214220940698814e+302").unwrap();
    assert_eq!(n.as_f64(), Some(6.214220940698814e+302f64));
}

#[test]
fn point_type_and_sell_labels_present() {
    let pts = point_types();
    assert_eq!(pts.len(), 29);
    for t in pts {
        assert!(!t.label.is_empty(), "point type {} missing label", t.id);
    }
    assert_eq!(
        pts.iter().find(|t| t.id == "normal").unwrap().label,
        "未归入任何类型（丢弃不交易）"
    );
    let sells = sell_point_types();
    let expected = [
        ("market_maker_loss", "做市币止损"),
        ("mega_cap", "极高市值（价格已经足够高）"),
        ("ultra_cap", "超高市值（基本确认金狗）"),
        ("high_cap", "高市值（已经大涨）"),
        ("mid_cap", "中等市值（小涨幅）"),
        ("low_cap", "低市值（尚未脱离地面）"),
        ("normal", "地板市值（接近发行价）"),
    ];
    assert_eq!(sells.len(), expected.len());
    for (t, (id, label)) in sells.iter().zip(expected) {
        assert_eq!(t.id, id);
        assert_eq!(t.label, label);
    }
}

#[test]
fn evaluate_tri_ast_and_string_and_arc_agree() {
    let engine = StrategyEngine::new();
    let ev = engine.evaluator();
    let factors = FactorResults::from_object_pairs([
        ("x", JsValue::Number(2.0)),
        ("y", JsValue::Null),
    ]);
    let known = KnownKeys::All;
    let cond = "x > 1 AND (y IS NULL OR z > 3)";
    let ast = ev.parse_condition(cond).unwrap();
    let from_str = ev
        .evaluate_tri(ConditionInput::Str(cond), &factors, known)
        .unwrap();
    let from_ast = ev
        .evaluate_tri(ConditionInput::Ast(&ast), &factors, known)
        .unwrap();
    let from_arc = ev.evaluate_tri_arc(&ast, &factors, known).unwrap();
    assert_eq!(from_str, Some(true));
    assert_eq!(from_ast, from_str);
    assert_eq!(from_arc, from_str);
}
