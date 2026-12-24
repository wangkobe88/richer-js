//! Sell point type classification adapter (`sell-point-type-router.js`).
//! Delegates to the single implementation in `richer-strategy`
//! (`classify_sell_point_type`, single registry); no local registry/formula.

use richer_strategy::strategy::value::OrderedMap;
use richer_strategy::{
    classify_sell_point_type as strategy_classify_sell_point_type, FactorResults,
    JsValue as SJsValue, SellPointTypeInfo,
};
use richer_strategy::JsVal;
use serde_json::Value;

use crate::jsutil::*;

fn to_strategy_js_value(v: &JsVal) -> SJsValue {
    match v {
        JsVal::Undefined => SJsValue::Undefined,
        JsVal::Null => SJsValue::Null,
        JsVal::Bool(b) => SJsValue::Bool(*b),
        JsVal::Number(n) => SJsValue::Number(*n),
        JsVal::String(s) => SJsValue::String(s.clone()),
        JsVal::Array(items) => SJsValue::Array(items.iter().map(to_strategy_js_value).collect()),
        JsVal::Object(entries) => {
            if entries.len() == 1 && entries[0].0 == "$jsMap" {
                if let Some(pairs) = as_map_entries(v) {
                    return SJsValue::Map(
                        pairs
                            .into_iter()
                            .map(|(k, val)| {
                                (to_strategy_js_value(&k), to_strategy_js_value(&val))
                            })
                            .collect(),
                    );
                }
            }
            if entries.len() == 1 && entries[0].0 == "$jsSet" {
                if let Some(items) = as_set_items(v) {
                    return SJsValue::Set(items.iter().map(to_strategy_js_value).collect());
                }
            }
            let mut m = std::collections::BTreeMap::new();
            for (k, val) in entries.iter() {
                m.insert(k.clone(), to_strategy_js_value(val));
            }
            SJsValue::Object(m)
        }
    }
}

fn from_strategy_js_value(v: &SJsValue) -> JsVal {
    match v {
        SJsValue::Undefined => JsVal::Undefined,
        SJsValue::Null => JsVal::Null,
        SJsValue::Bool(b) => JsVal::Bool(*b),
        SJsValue::Number(n) => JsVal::Number(*n),
        SJsValue::String(s) => JsVal::String(s.clone()),
        SJsValue::Array(items) => JsVal::array(items.iter().map(from_strategy_js_value).collect()),
        SJsValue::Object(map) => JsVal::object_from(
            map.iter()
                .map(|(k, v)| (k.clone(), from_strategy_js_value(v)))
                .collect(),
        ),
        SJsValue::Map(pairs) => JsVal::array(
            pairs
                .iter()
                .map(|(k, v)| {
                    JsVal::array(vec![from_strategy_js_value(k), from_strategy_js_value(v)])
                })
                .collect(),
        ),
        SJsValue::Set(items) => JsVal::array(items.iter().map(from_strategy_js_value).collect()),
    }
}

/// Convert a JS object-ish value into strategy's `OrderedMap` (own enumerable
/// properties: object entries, array indices). `None` when falsy.
pub fn to_ordered_map(v: &JsVal) -> Option<OrderedMap> {
    if !v.js_truthy() {
        return None;
    }
    let mut m = OrderedMap::new();
    match v {
        JsVal::Object(entries) => {
            for (k, val) in entries.iter() {
                m.insert(k.clone(), val.clone());
            }
        }
        JsVal::Array(items) => {
            for (i, val) in items.iter().enumerate() {
                m.insert(i.to_string(), val.clone());
            }
        }
        _ => {}
    }
    Some(m)
}

pub fn sell_point_type_info_to_jsval(info: &SellPointTypeInfo) -> JsVal {
    let snapshot_entries: Vec<(String, JsVal)> = info
        .snapshot
        .iter()
        .map(|(k, v)| (k.clone(), from_strategy_js_value(v)))
        .collect();
    JsVal::object_pairs([
        ("type", JsVal::str(info.type_id.clone())),
        ("label", JsVal::str(info.label.clone())),
        ("policy", info.policy.clone()),
        ("version", JsVal::str(info.version)),
        ("snapshot", JsVal::object_from(snapshot_entries)),
        ("note", JsVal::str(info.note.clone())),
    ])
}

/// `classifySellPointType(factorResults, opts)` core.
pub fn classify_sell_point_type_core(
    factor_results: &JsVal,
    active_by_id: &JsVal,
    policy_by_id: &JsVal,
) -> JsVal {
    let f_sjv = to_strategy_js_value(factor_results);
    let fr = FactorResults::from_js_value(&f_sjv);
    let active_om = to_ordered_map(active_by_id);
    let policy_om = to_ordered_map(policy_by_id);
    match strategy_classify_sell_point_type(&fr, active_om.as_ref(), policy_om.as_ref()) {
        Some(info) => sell_point_type_info_to_jsval(&info),
        None => JsVal::Null,
    }
}

/// Value-level `classifySellPointType(factorResults, opts = {})`.
pub fn classify_sell_point_type(factor_results: &JsVal, opts: &JsVal) -> Result<Value, String> {
    let (active_by_id, policy_by_id) = match opts {
        JsVal::Undefined => (JsVal::Null, JsVal::Null),
        JsVal::Null => {
            return Err("Cannot read properties of null (reading 'activeById')".to_string())
        }
        _ => {
            let a = prop(opts, "activeById");
            let a = if a.js_truthy() { a } else { JsVal::Null };
            let p = prop(opts, "policyById");
            let p = if p.js_truthy() { p } else { JsVal::Null };
            (a, p)
        }
    };
    let out = classify_sell_point_type_core(factor_results, &active_by_id, &policy_by_id);
    Ok(jval(&out))
}

pub fn sell_point_type_registry() -> &'static [richer_strategy::strategy::SellPointTypeEntry] {
    richer_strategy::strategy::sell_point_types()
}
