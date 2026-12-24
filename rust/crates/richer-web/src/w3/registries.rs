//! W3 code-registry response builders:
//! `GET /api/strategy-library/module-versions`, `/point-types`,
//! `/sell-point-types` (spec §5.2).

use serde_json::{Map, Value};

use richer_analysis::sell_gate_layer::{
    sell_gate_def, SELL_GATE_CHAIN, SELL_GATE_EXEMPT_LABELS, SELL_GATE_OFFBY_LABELS,
};
use richer_core::fa_shared_constants::{SELL_CAP_LINES, SELL_CAP_USD_PER_BNB};
use richer_strategy::strategy::value::JsVal;
use richer_strategy::strategy::{
    module_variants, point_types, sell_point_type_condition_text_checked, sell_point_types,
    PointTypeEntry, SellPointTypeEntry, MODULE_NAMES, POINT_TYPE_VERSION,
    SELL_POINT_TYPE_VERSION,
};

use crate::js;

/// Convert a `JsVal` to response JSON (`JSON.stringify` semantics: `undefined`
/// object values are omitted, `undefined` array items become `null`, non-finite
/// numbers become `null`).
pub fn jsval_response_json(v: &JsVal) -> Option<Value> {
    match v {
        JsVal::Undefined => None,
        JsVal::Null => Some(Value::Null),
        JsVal::Bool(b) => Some(Value::Bool(*b)),
        JsVal::Number(n) => Some(js::js_num_value(*n)),
        JsVal::String(s) => Some(Value::String(s.clone())),
        JsVal::Array(items) => Some(Value::Array(
            items
                .iter()
                .map(|item| match jsval_response_json(item) {
                    Some(v) => v,
                    None => Value::Null,
                })
                .collect(),
        )),
        JsVal::Object(entries) => {
            let mut map = Map::new();
            for (k, val) in entries.iter() {
                if let Some(v) = jsval_response_json(val) {
                    map.insert(k.clone(), v);
                }
            }
            Some(Value::Object(map))
        }
    }
}

/// JS object spread `{...v}` → JSON object (undefined values dropped by
/// JSON.stringify; null/undefined spread as `{}`).
fn spread_object_json(v: &JsVal) -> Value {
    let mut map = Map::new();
    match v {
        JsVal::Object(entries) => {
            for (k, val) in entries.iter() {
                if let Some(j) = jsval_response_json(val) {
                    map.insert(k.clone(), j);
                }
            }
        }
        JsVal::Array(items) => {
            for (i, val) in items.iter().enumerate() {
                if let Some(j) = jsval_response_json(val) {
                    map.insert(i.to_string(), j);
                }
            }
        }
        JsVal::String(s) => {
            for (i, ch) in s.chars().enumerate() {
                map.insert(i.to_string(), Value::String(ch.to_string()));
            }
        }
        _ => {}
    }
    Value::Object(map)
}

/// JS `t.active === true` for registry entries (raw value wins when injected).
fn point_type_active_strict_true(t: &PointTypeEntry) -> bool {
    match &t.active_raw {
        Some(JsVal::Bool(true)) => true,
        Some(_) => false,
        None => t.active,
    }
}

fn sell_point_type_active_strict_true(t: &SellPointTypeEntry) -> bool {
    match &t.active_raw {
        Some(JsVal::Bool(true)) => true,
        Some(_) => false,
        None => t.active,
    }
}

/// JS `t.condition ?? null`.
fn point_type_condition_json(t: &PointTypeEntry) -> Value {
    match &t.condition_raw {
        Some(JsVal::Undefined) | Some(JsVal::Null) => Value::Null,
        Some(other) => match jsval_response_json(other) {
            Some(v) => v,
            None => Value::Null,
        },
        None => match &t.condition {
            Some(text) => Value::String(text.clone()),
            None => Value::Null,
        },
    }
}

/// `listModuleVersions()` → `{module: [version keys]}` in registry order.
pub fn module_versions_json() -> Value {
    let mut out = Map::new();
    for name in MODULE_NAMES {
        let variants = match module_variants(name) {
            Some(list) => list,
            None => &[],
        };
        out.insert(
            (*name).to_string(),
            Value::Array(
                variants
                    .iter()
                    .map(|v| Value::String((*v).to_string()))
                    .collect(),
            ),
        );
    }
    Value::Object(out)
}

/// `GET /api/strategy-library/point-types` `data` object.
pub fn point_types_json(with_condition: bool) -> Value {
    let mut types: Vec<Value> = Vec::new();
    for t in point_types() {
        let mut item = Map::new();
        item.insert("id".to_string(), Value::String(t.id.clone()));
        item.insert("label".to_string(), Value::String(t.label.clone()));
        item.insert(
            "active".to_string(),
            Value::Bool(point_type_active_strict_true(t)),
        );
        if with_condition {
            item.insert("condition".to_string(), point_type_condition_json(t));
        }
        types.push(Value::Object(item));
    }
    let mut data = Map::new();
    data.insert(
        "version".to_string(),
        Value::String(POINT_TYPE_VERSION.to_string()),
    );
    data.insert("types".to_string(), Value::Array(types));
    Value::Object(data)
}

fn labels_json(labels: &[(&str, &str)]) -> Value {
    let mut map = Map::new();
    for (k, v) in labels {
        map.insert((*k).to_string(), Value::String((*v).to_string()));
    }
    Value::Object(map)
}

/// `GET /api/strategy-library/sell-point-types` `data` object. Returns `Err`
/// when a registry condition accessor throws (route maps to 500).
pub fn sell_point_types_json(with_condition: bool) -> Result<Value, String> {
    let mut types: Vec<Value> = Vec::new();
    for t in sell_point_types() {
        let mut item = Map::new();
        item.insert("id".to_string(), Value::String(t.id.to_string()));
        item.insert("label".to_string(), Value::String(t.label.to_string()));
        item.insert(
            "active".to_string(),
            Value::Bool(sell_point_type_active_strict_true(t)),
        );
        item.insert("policy".to_string(), spread_object_json(&t.policy));
        match &t.note_raw {
            Some(JsVal::Undefined) => {}
            Some(raw) => {
                if let Some(v) = jsval_response_json(raw) {
                    item.insert("note".to_string(), v);
                }
            }
            None => {
                item.insert("note".to_string(), Value::String(t.note.to_string()));
            }
        }
        if with_condition {
            match sell_point_type_condition_text_checked(Some(t)) {
                Ok(Some(text)) => {
                    item.insert("condition".to_string(), Value::String(text.to_string()));
                }
                Ok(None) => {
                    item.insert("condition".to_string(), Value::Null);
                }
                Err(msg) => return Err(msg.to_string()),
            }
        }
        types.push(Value::Object(item));
    }

    let mut gates: Vec<Value> = Vec::new();
    for id in SELL_GATE_CHAIN {
        let def = match sell_gate_def(id) {
            Some(def) => def,
            None => {
                return Err(format!(
                    "Cannot read properties of undefined (reading 'label')"
                ))
            }
        };
        let mut gate = Map::new();
        gate.insert("id".to_string(), Value::String(id.to_string()));
        gate.insert("label".to_string(), Value::String(def.label.to_string()));
        gate.insert(
            "policyKey".to_string(),
            match def.policy_key {
                Some(key) => Value::String(key.to_string()),
                None => Value::Null,
            },
        );
        let kind = if def.kind.is_empty() {
            "filter"
        } else {
            def.kind
        };
        gate.insert("kind".to_string(), Value::String(kind.to_string()));
        gates.push(Value::Object(gate));
    }

    let mut lines = Map::new();
    lines.insert(
        "megaCapBnb".to_string(),
        js::js_num_value(SELL_CAP_LINES.mega_cap_bnb),
    );
    lines.insert(
        "ultraCapBnb".to_string(),
        js::js_num_value(SELL_CAP_LINES.ultra_cap_bnb),
    );
    lines.insert(
        "highCapBnb".to_string(),
        js::js_num_value(SELL_CAP_LINES.high_cap_bnb),
    );
    lines.insert(
        "midCapBnb".to_string(),
        js::js_num_value(SELL_CAP_LINES.mid_cap_bnb),
    );
    lines.insert(
        "lowCapBnb".to_string(),
        js::js_num_value(SELL_CAP_LINES.low_cap_bnb),
    );
    lines.insert(
        "usdPerBnb".to_string(),
        js::js_num_value(SELL_CAP_USD_PER_BNB),
    );

    let mut labels = Map::new();
    labels.insert(
        "exempt".to_string(),
        labels_json(&SELL_GATE_EXEMPT_LABELS),
    );
    labels.insert("offBy".to_string(), labels_json(&SELL_GATE_OFFBY_LABELS));

    let mut data = Map::new();
    data.insert(
        "version".to_string(),
        Value::String(SELL_POINT_TYPE_VERSION.to_string()),
    );
    data.insert("types".to_string(), Value::Array(types));
    data.insert("gates".to_string(), Value::Array(gates));
    data.insert("lines".to_string(), Value::Object(lines));
    data.insert("labels".to_string(), Value::Object(labels));
    Ok(Value::Object(data))
}
