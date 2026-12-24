//! Observable features: low-level / tiny-level / good-action (+ merge helpers).

use indexmap::IndexMap;
use richer_strategy::JsVal;

use crate::jstime::date_ms_of;
use crate::jsutil::*;
use crate::wallet::constants::*;

fn prop_throw(v: &JsVal, key: &str) -> Result<JsVal, String> {
    match v {
        JsVal::Null => Err(format!("Cannot read properties of null (reading '{}')", key)),
        JsVal::Undefined => Err(format!(
            "Cannot read properties of undefined (reading '{}')",
            key
        )),
        _ => Ok(prop(v, key)),
    }
}

fn str_in(s: &JsVal, list: &[&str]) -> bool {
    match s {
        JsVal::String(x) => list.iter().any(|c| x == c),
        _ => false,
    }
}

fn read_ticks_truthy(ticks: &JsVal) -> Result<Vec<JsVal>, String> {
    if !ticks.js_truthy() {
        return Ok(Vec::new());
    }
    match ticks {
        JsVal::Array(a) => Ok(a.iter().cloned().collect()),
        JsVal::String(s) => Ok(s.chars().map(|c| JsVal::String(c.to_string())).collect()),
        _ => Err("ticks is not iterable".to_string()),
    }
}

fn threshold_list(v: &JsVal) -> Vec<(String, JsVal)> {
    match v {
        JsVal::Array(items) => items
            .iter()
            .map(|s| (s.js_to_string(), s.clone()))
            .collect(),
        _ => Vec::new(),
    }
}

fn map_key_eq(a: &JsVal, b: &JsVal) -> bool {
    match (a, b) {
        (JsVal::Number(x), JsVal::Number(y)) => (x.is_nan() && y.is_nan()) || x == y,
        (JsVal::String(x), JsVal::String(y)) => x == y,
        (JsVal::Bool(x), JsVal::Bool(y)) => x == y,
        (JsVal::Null, JsVal::Null) => true,
        (JsVal::Undefined, JsVal::Undefined) => true,
        _ => false,
    }
}

fn internal_map_key(v: &JsVal) -> String {
    match v {
        JsVal::String(s) => format!("s:{}", s),
        JsVal::Number(n) => format!("n:{}", num_str(*n)),
        JsVal::Bool(b) => format!("b:{}", b),
        JsVal::Null => "null".to_string(),
        JsVal::Undefined => "undefined".to_string(),
        JsVal::Array(_) | JsVal::Object(_) => format!("o:{}", v.js_to_string()),
    }
}

/// `tpMap` for observable functions: Map marker or plain object (JS `new Map(Object.entries(tpMap||{}))`).
fn to_entries(tp_map: &JsVal) -> Vec<(JsVal, JsVal)> {
    if !tp_map.js_truthy() {
        return Vec::new();
    }
    if let Some(pairs) = as_map_entries(tp_map) {
        return pairs;
    }
    match tp_map {
        JsVal::Object(entries) => entries
            .iter()
            .map(|(k, v)| (JsVal::String(k.clone()), v.clone()))
            .collect(),
        JsVal::Array(items) => items
            .iter()
            .enumerate()
            .map(|(i, v)| (JsVal::String(i.to_string()), v.clone()))
            .collect(),
        JsVal::String(s) => s
            .chars()
            .enumerate()
            .map(|(i, c)| (JsVal::String(i.to_string()), JsVal::String(c.to_string())))
            .collect(),
        _ => Vec::new(),
    }
}

#[derive(Default, Clone)]
struct SideCounts {
    early: f64,
    crash: f64,
    bad: f64,
}

#[derive(Default)]
struct ObsAgg {
    buys: Vec<(f64, f64)>,
    sells: Vec<(f64, f64)>,
}

/// `computeLowLevelBadAction(ticks, tpMap, config = DEFAULT_CONFIG)`.
pub fn compute_low_level_bad_action(
    ticks: &JsVal,
    tp_map: &JsVal,
    config: &JsVal,
) -> Result<JsVal, String> {
    let default_cfg;
    let cfg = match config {
        JsVal::Undefined => {
            default_cfg = default_low_level_config();
            &default_cfg
        }
        other => other,
    };
    if !cfg.js_truthy() || matches!(prop(cfg, "enabled"), JsVal::Bool(false)) {
        return Ok(JsVal::Null);
    }
    let buy_thrs = threshold_list(&prop(cfg, "buyBnbThresholds"));
    let sell_thrs = threshold_list(&prop(cfg, "sellBnbThresholds"));
    let mut buy: IndexMap<String, SideCounts> = IndexMap::new();
    let mut sell: IndexMap<String, SideCounts> = IndexMap::new();
    for (k, _) in &buy_thrs {
        buy.insert(k.clone(), SideCounts::default());
    }
    for (k, _) in &sell_thrs {
        sell.insert(k.clone(), SideCounts::default());
    }
    if buy_thrs.is_empty() && sell_thrs.is_empty() {
        return Ok(observable_ll_json(&buy, &sell));
    }
    let rows = read_ticks_truthy(ticks)?;
    let mut by_token: IndexMap<String, (JsVal, ObsAgg)> = IndexMap::new();
    for t in rows.iter() {
        let tok = prop_throw(t, "token_address")?;
        if !tok.js_truthy() {
            continue;
        }
        let tok_key = internal_map_key(&tok);
        let entry = by_token
            .entry(tok_key)
            .or_insert_with(|| (tok.clone(), ObsAgg::default()));
        let e = &mut entry.1;
        let bt = date_ms_of(&prop(t, "block_time"));
        let bnb = num_or_zero(&prop(t, "bnb_amount"));
        let tt = prop(t, "trade_type");
        if matches!(&tt, JsVal::String(s) if s == "buy") {
            e.buys.push((bt, bnb));
        } else if matches!(&tt, JsVal::String(s) if s == "sell") {
            e.sells.push((bt, bnb));
        }
    }
    let entries = to_entries(tp_map);
    for (_, (tok, e)) in by_token.iter() {
        let prof = match entries.iter().find(|(k, _)| map_key_eq(k, tok)).map(|(_, v)| v) {
            Some(p) if p.js_truthy() => p,
            _ => continue,
        };
        let cat = prop(prof, "category");
        if str_in(&cat, &BAD_ACTION_NEUTRAL_CATEGORIES) {
            continue;
        }
        let ft = prop(prof, "firstTickTime");
        if ft.js_truthy() && !buy_thrs.is_empty() {
            let is_buy_cat = str_in(&cat, &BAD_BUY_CATEGORIES);
            let ft_num = to_num(&ft);
            for (bt, bnb) in &e.buys {
                let age = *bt - ft_num;
                if age >= 0.0 && age < BAD_BUY_EARLY_MS {
                    for (key, thr) in &buy_thrs {
                        if js_gte(&JsVal::Number(*bnb), thr) {
                            if let Some(c) = buy.get_mut(key) {
                                c.early += 1.0;
                                if is_buy_cat {
                                    c.bad += 1.0;
                                }
                            }
                        }
                    }
                }
            }
        }
        let fcp = prop(prof, "flashCrashPeriod");
        if fcp.js_truthy() && !sell_thrs.is_empty() {
            let is_sell_cat = str_in(&cat, &BAD_SELL_CATEGORIES);
            let peak = to_num(&prop(&fcp, "peakTime"));
            let floor = to_num(&prop(&fcp, "floorTime"));
            for (bt, bnb) in &e.sells {
                if *bt >= peak && *bt <= floor {
                    for (key, thr) in &sell_thrs {
                        if js_gte(&JsVal::Number(*bnb), thr) {
                            if let Some(c) = sell.get_mut(key) {
                                c.crash += 1.0;
                                if is_sell_cat {
                                    c.bad += 1.0;
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    Ok(observable_ll_json(&buy, &sell))
}

fn observable_ll_json(
    buy: &IndexMap<String, SideCounts>,
    sell: &IndexMap<String, SideCounts>,
) -> JsVal {
    let buy_entries: Vec<(String, JsVal)> = buy
        .iter()
        .map(|(k, c)| {
            (
                k.clone(),
                JsVal::object_pairs([
                    ("early", JsVal::Number(c.early)),
                    ("bad", JsVal::Number(c.bad)),
                ]),
            )
        })
        .collect();
    let sell_entries: Vec<(String, JsVal)> = sell
        .iter()
        .map(|(k, c)| {
            (
                k.clone(),
                JsVal::object_pairs([
                    ("crash", JsVal::Number(c.crash)),
                    ("bad", JsVal::Number(c.bad)),
                ]),
            )
        })
        .collect();
    JsVal::object_pairs([
        ("buy", JsVal::object_from(buy_entries)),
        ("sell", JsVal::object_from(sell_entries)),
    ])
}

/// `computeTinyLevelBadAction` (same implementation with tiny defaults).
pub fn compute_tiny_level_bad_action(
    ticks: &JsVal,
    tp_map: &JsVal,
    config: &JsVal,
) -> Result<JsVal, String> {
    let default_cfg;
    let cfg = match config {
        JsVal::Undefined => {
            default_cfg = default_tiny_level_config();
            &default_cfg
        }
        other => other,
    };
    compute_low_level_bad_action(ticks, tp_map, cfg)
}

fn truthy_or_zero(v: &JsVal) -> JsVal {
    if v.js_truthy() {
        v.clone()
    } else {
        JsVal::Number(0.0)
    }
}

fn object_keys(v: &JsVal) -> Vec<String> {
    match v {
        JsVal::Object(entries) => entries.iter().map(|(k, _)| k.clone()).collect(),
        JsVal::Array(items) => (0..items.len()).map(|i| i.to_string()).collect(),
        JsVal::String(s) => s
            .encode_utf16()
            .enumerate()
            .map(|(i, _)| i.to_string())
            .collect(),
        _ => Vec::new(),
    }
}

/// `mergeLowLevelBadAction(o, i)`.
pub fn merge_low_level_bad_action(o: &JsVal, i: &JsVal) -> JsVal {
    if !o.js_truthy() && !i.js_truthy() {
        return JsVal::Null;
    }
    if !o.js_truthy() {
        return i.clone();
    }
    if !i.js_truthy() {
        return o.clone();
    }
    let merge_side = |os: JsVal, is: JsVal| -> JsVal {
        let mut keys: Vec<String> = Vec::new();
        for k in object_keys(&os).into_iter().chain(object_keys(&is).into_iter()) {
            if !keys.contains(&k) {
                keys.push(k);
            }
        }
        let entries: Vec<(String, JsVal)> = keys
            .into_iter()
            .map(|k| {
                let a = or_empty(&prop(&os, &k));
                let b = or_empty(&prop(&is, &k));
                let early = js_add(&truthy_or_zero(&prop(&a, "early")), &truthy_or_zero(&prop(&b, "early")));
                let crash = js_add(&truthy_or_zero(&prop(&a, "crash")), &truthy_or_zero(&prop(&b, "crash")));
                let bad = js_add(&truthy_or_zero(&prop(&a, "bad")), &truthy_or_zero(&prop(&b, "bad")));
                (
                    k,
                    JsVal::object_pairs([("early", early), ("crash", crash), ("bad", bad)]),
                )
            })
            .collect();
        JsVal::object_from(entries)
    };
    let buy = merge_side(prop(o, "buy"), prop(i, "buy"));
    let sell = merge_side(prop(o, "sell"), prop(i, "sell"));
    JsVal::object_pairs([("buy", buy), ("sell", sell)])
}

fn or_empty(v: &JsVal) -> JsVal {
    if v.js_truthy() {
        v.clone()
    } else {
        JsVal::object()
    }
}

/// `mergeTinyLevelBadAction` === `mergeLowLevelBadAction` (same implementation).
pub fn merge_tiny_level_bad_action(o: &JsVal, i: &JsVal) -> JsVal {
    merge_low_level_bad_action(o, i)
}

#[derive(Default, Clone)]
struct GoodCounts {
    early: f64,
    good: f64,
    good_bnb: f64,
    all_bnb: f64,
}

/// `computeGoodAction(ticks, tpMap, config = DEFAULT_CONFIG)`.
pub fn compute_good_action(
    ticks: &JsVal,
    tp_map: &JsVal,
    config: &JsVal,
) -> Result<JsVal, String> {
    let default_cfg;
    let cfg = match config {
        JsVal::Undefined => {
            default_cfg = default_good_action_config();
            &default_cfg
        }
        other => other,
    };
    if !cfg.js_truthy() || matches!(prop(cfg, "enabled"), JsVal::Bool(false)) {
        return Ok(JsVal::Null);
    }
    let buy_thrs = threshold_list(&prop(cfg, "buyBnbThresholds"));
    let mut buy: IndexMap<String, GoodCounts> = IndexMap::new();
    for (k, _) in &buy_thrs {
        buy.insert(k.clone(), GoodCounts::default());
    }
    if buy_thrs.is_empty() {
        let entries: Vec<(String, JsVal)> = buy
            .iter()
            .map(|(k, _)| {
                (
                    k.clone(),
                    JsVal::object_pairs([
                        ("early", JsVal::Number(0.0)),
                        ("good", JsVal::Number(0.0)),
                        ("goodBnb", JsVal::Number(0.0)),
                        ("allBnb", JsVal::Number(0.0)),
                    ]),
                )
            })
            .collect();
        return Ok(JsVal::object_pairs([("buy", JsVal::object_from(entries))]));
    }
    let rows = read_ticks_truthy(ticks)?;
    // JS only keeps buy rows (and checks trade_type before token_address!)
    let mut by_token: IndexMap<String, (JsVal, Vec<(f64, f64)>)> = IndexMap::new();
    for t in rows.iter() {
        let tt = prop_throw(t, "trade_type")?;
        if !(matches!(&tt, JsVal::String(s) if s == "buy")) {
            continue;
        }
        let tok = prop_throw(t, "token_address")?;
        if !tok.js_truthy() {
            continue;
        }
        let key = internal_map_key(&tok);
        let bt = date_ms_of(&prop(t, "block_time"));
        let bnb = num_or_zero(&prop(t, "bnb_amount"));
        let entry = by_token
            .entry(key)
            .or_insert_with(|| (tok.clone(), Vec::new()));
        entry.1.push((bt, bnb));
    }
    let entries = to_entries(tp_map);
    for (_, (tok, buys)) in by_token.iter() {
        let prof = match entries.iter().find(|(k, _)| map_key_eq(k, tok)).map(|(_, v)| v) {
            Some(p) if p.js_truthy() => p,
            _ => continue,
        };
        let cat = prop(prof, "category");
        if str_in(&cat, &BAD_ACTION_NEUTRAL_CATEGORIES) {
            continue;
        }
        let ft = prop(prof, "firstTickTime");
        if !ft.js_truthy() {
            continue;
        }
        let is_good_cat = str_in(&cat, &GOOD_BUY_CATEGORIES);
        let ft_num = to_num(&ft);
        for (bt, bnb) in buys {
            let age = *bt - ft_num;
            if age >= 0.0 && age < BAD_BUY_EARLY_MS {
                for (key, thr) in &buy_thrs {
                    if js_gte(&JsVal::Number(*bnb), thr) {
                        if let Some(c) = buy.get_mut(key) {
                            c.early += 1.0;
                            c.all_bnb += *bnb;
                            if is_good_cat {
                                c.good += 1.0;
                                c.good_bnb += *bnb;
                            }
                        }
                    }
                }
            }
        }
    }
    let buy_entries: Vec<(String, JsVal)> = buy
        .iter()
        .map(|(k, c)| {
            (
                k.clone(),
                JsVal::object_pairs([
                    ("early", JsVal::Number(c.early)),
                    ("good", JsVal::Number(c.good)),
                    ("goodBnb", JsVal::Number(c.good_bnb)),
                    ("allBnb", JsVal::Number(c.all_bnb)),
                ]),
            )
        })
        .collect();
    Ok(JsVal::object_pairs([(
        "buy",
        JsVal::object_from(buy_entries),
    )]))
}

/// `mergeGoodAction(o, i)`.
pub fn merge_good_action(o: &JsVal, i: &JsVal) -> JsVal {
    if !o.js_truthy() && !i.js_truthy() {
        return JsVal::Null;
    }
    if !o.js_truthy() {
        return i.clone();
    }
    if !i.js_truthy() {
        return o.clone();
    }
    let ob = prop(o, "buy");
    let ib = prop(i, "buy");
    let mut keys: Vec<String> = Vec::new();
    for k in object_keys(&ob).into_iter().chain(object_keys(&ib).into_iter()) {
        if !keys.contains(&k) {
            keys.push(k);
        }
    }
    let entries: Vec<(String, JsVal)> = keys
        .into_iter()
        .map(|k| {
            let a = or_empty(&prop(&ob, &k));
            let b = or_empty(&prop(&ib, &k));
            let early = js_add(&truthy_or_zero(&prop(&a, "early")), &truthy_or_zero(&prop(&b, "early")));
            let good = js_add(&truthy_or_zero(&prop(&a, "good")), &truthy_or_zero(&prop(&b, "good")));
            let good_bnb = js_add(&truthy_or_zero(&prop(&a, "goodBnb")), &truthy_or_zero(&prop(&b, "goodBnb")));
            let all_bnb = js_add(&truthy_or_zero(&prop(&a, "allBnb")), &truthy_or_zero(&prop(&b, "allBnb")));
            (
                k,
                JsVal::object_pairs([
                    ("early", early),
                    ("good", good),
                    ("goodBnb", good_bnb),
                    ("allBnb", all_bnb),
                ]),
            )
        })
        .collect();
    JsVal::object_pairs([("buy", JsVal::object_from(entries))])
}
