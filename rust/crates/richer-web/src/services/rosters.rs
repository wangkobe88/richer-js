//! Pure roster payload parsing (spec §8.3; JS baseline
//! `src/web-server.js:2858-3002`): famous-copy-wallets (+ profiles),
//! smartmoney-accum, arb-bot tag aggregation over `gmgn_wallet_profiles`.

use serde_json::{Map, Value};

use crate::js;

use super::parse_json_js;

fn row_get<'a>(row: &'a Value, key: &str) -> Option<&'a Value> {
    match row {
        Value::Object(map) => map.get(key),
        _ => None,
    }
}

fn truthy_or_null(v: Option<&Value>) -> Value {
    match v {
        Some(x) if js::truthy(x) => x.clone(),
        _ => Value::Null,
    }
}

fn number_or_zero(v: Option<&Value>) -> f64 {
    let n = js::js_number(v);
    if n.is_nan() || n == 0.0 {
        0.0
    } else {
        n
    }
}

fn finite_or_null(v: Option<&Value>) -> Value {
    let n = js::js_number(v);
    if n.is_finite() {
        js::js_num_value(n)
    } else {
        Value::Null
    }
}

fn js_truthy_prop<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    if !js::truthy(v) {
        return None;
    }
    row_get(v, key)
}

/// `value && typeof value === 'object'` (JSON object or array; null excluded).
fn object_like(v: Option<&Value>) -> Option<&Value> {
    match v {
        Some(x) if js::truthy(x) && matches!(x, Value::Object(_) | Value::Array(_)) => Some(x),
        _ => None,
    }
}

fn js_object_entries(v: &Value) -> Vec<(String, Value)> {
    match v {
        Value::Object(map) => map.iter().map(|(k, val)| (k.clone(), val.clone())).collect(),
        Value::Array(items) => items
            .iter()
            .enumerate()
            .map(|(i, val)| (i.to_string(), val.clone()))
            .collect(),
        _ => Vec::new(),
    }
}

fn js_object_keys_len(v: &Value) -> usize {
    match v {
        Value::Object(map) => map.len(),
        Value::Array(items) => items.len(),
        _ => 0,
    }
}

/// JS checked property read (`value.prop` throws TypeError on null).
fn checked_prop<'a>(v: &'a Value, key: &str) -> Result<Option<&'a Value>, String> {
    match v {
        Value::Null => Err(format!(
            "Cannot read properties of null (reading '{key}')"
        )),
        Value::Object(map) => Ok(map.get(key)),
        _ => Ok(None),
    }
}

/// `parsedProfiles.profiles` truthy object/array check (JS `typeof === 'object' && value`).
fn extract_profiles(parsed_profiles: Option<&Value>) -> Value {
    let parsed = match parsed_profiles {
        Some(v) if js::truthy(v) => v,
        _ => return Value::Object(Map::new()),
    };
    match row_get(parsed, "profiles") {
        Some(v) if js::truthy(v) && matches!(v, Value::Object(_) | Value::Array(_)) => v.clone(),
        _ => Value::Object(Map::new()),
    }
}

/// Famous roster payload from already-parsed JSON values:
/// `{version, wallets, behavior, behaviorTaxonomy, profiles}`.
pub fn build_famous_roster(
    parsed: &Value,
    parsed_profiles: Option<&Value>,
) -> Result<Value, String> {
    let wallets_val = checked_prop(parsed, "wallets")?;
    let wallets: Vec<Value> = match wallets_val {
        Some(Value::Array(items)) => items
            .iter()
            .map(|w| Value::String(js::to_string_js(w).to_lowercase()))
            .collect(),
        _ => Vec::new(),
    };
    let profiles = extract_profiles(parsed_profiles);
    let version = match checked_prop(parsed, "version")? {
        Some(v) if js::truthy(v) => v.clone(),
        _ => Value::Null,
    };
    let behavior = match checked_prop(parsed, "behavior")? {
        Some(Value::Object(map)) => Value::Object(map.clone()),
        _ => Value::Object(Map::new()),
    };
    let behavior_taxonomy = match checked_prop(parsed, "behaviorTaxonomy")? {
        Some(Value::Object(map)) => Value::Object(map.clone()),
        _ => Value::Object(Map::new()),
    };
    let mut out = Map::new();
    out.insert("version".to_string(), version);
    out.insert("wallets".to_string(), Value::Array(wallets));
    out.insert("behavior".to_string(), behavior);
    out.insert("behaviorTaxonomy".to_string(), behavior_taxonomy);
    out.insert("profiles".to_string(), profiles);
    Ok(Value::Object(out))
}

/// Parse famous roster + optional profiles raw texts (fixture/unit helper).
pub fn parse_famous_roster(
    roster_text: &str,
    profiles_text: Option<&str>,
) -> Result<Value, String> {
    let parsed = parse_json_js(roster_text)?;
    let parsed_profiles = match profiles_text {
        Some(text) => Some(parse_json_js(text)?),
        None => None,
    };
    build_famous_roster(&parsed, parsed_profiles.as_ref())
}

/// Smart-money roster payload from already-parsed JSON:
/// `{wallets, profiles, meta}` in JSON document key order (wallets / profiles
/// order = `sources.smartmoney` insertion order).
pub fn build_smart_money(parsed: &Value) -> Value {
    let empty_obj = Value::Object(Map::new());
    let sources: Value = match js_truthy_prop(parsed, "sources").and_then(|v| object_like(Some(v))) {
        Some(v) => v.clone(),
        None => empty_obj,
    };
    let smart_src: Value = match js_truthy_prop(&sources, "smartmoney")
        .and_then(|v| object_like(Some(v)))
    {
        Some(v) => v.clone(),
        None => Value::Object(Map::new()),
    };
    let kol_src: Value = match js_truthy_prop(&sources, "kol").and_then(|v| object_like(Some(v))) {
        Some(v) => v.clone(),
        None => Value::Object(Map::new()),
    };

    let mut wallets: Vec<Value> = Vec::new();
    let mut profiles: Map<String, Value> = Map::new();
    for (addr, info) in js_object_entries(&smart_src) {
        let w = addr.to_lowercase();
        wallets.push(Value::String(w.clone()));
        let twitter = truthy_or_null(js_truthy_prop(&info, "twitter"));
        let name = truthy_or_null(js_truthy_prop(&info, "name"));
        let tags = match js_truthy_prop(&info, "tags") {
            Some(Value::Array(items)) => Value::Array(items.clone()),
            _ => Value::Array(Vec::new()),
        };
        let hits = if js::truthy(&info) {
            number_or_zero(row_get(&info, "hits"))
        } else {
            0.0
        };
        let usd = if js::truthy(&info) {
            number_or_zero(row_get(&info, "usd"))
        } else {
            0.0
        };
        let last_seen = truthy_or_null(js_truthy_prop(&info, "lastSeen"));
        let mut p = Map::new();
        p.insert("twitterUsername".to_string(), twitter);
        p.insert("name".to_string(), name);
        p.insert("tags".to_string(), tags);
        p.insert("hits".to_string(), js::js_num_value(hits));
        p.insert("usd".to_string(), js::js_num_value(usd));
        p.insert("lastSeen".to_string(), last_seen);
        profiles.insert(w, Value::Object(p));
    }

    let snapshots = if js::truthy(parsed) {
        number_or_zero(row_get(parsed, "snapshots"))
    } else {
        0.0
    };
    let started_at = if js::truthy(parsed) {
        truthy_or_null(row_get(parsed, "startedAt"))
    } else {
        Value::Null
    };
    let mut meta = Map::new();
    meta.insert("snapshots".to_string(), js::js_num_value(snapshots));
    meta.insert("startedAt".to_string(), started_at);
    meta.insert(
        "smartmoney".to_string(),
        Value::from(js_object_keys_len(&smart_src) as i64),
    );
    meta.insert(
        "kol".to_string(),
        Value::from(js_object_keys_len(&kol_src) as i64),
    );

    let mut out = Map::new();
    out.insert("wallets".to_string(), Value::Array(wallets));
    out.insert("profiles".to_string(), Value::Object(profiles));
    out.insert("meta".to_string(), Value::Object(meta));
    Value::Object(out)
}

pub const ARB_BOT_TAGS: [&str; 3] = ["arbitrager", "sandwich_bot", "wash_trader"];

fn is_arb_bot_tag(v: &Value) -> bool {
    match v {
        Value::String(s) => ARB_BOT_TAGS.iter().any(|t| *t == s.as_str()),
        _ => false,
    }
}

/// Fold one `gmgn_wallet_profiles` row into `(wallets, profiles)` when its
/// `tags` array intersects `ARB_BOT_TAGS`. Order: wallets push per matching
/// row; profiles keyed by lowercased address (first insertion wins position).
pub fn apply_arb_bot_row(
    wallets: &mut Vec<Value>,
    profiles: &mut Map<String, Value>,
    row: &Value,
) {
    let tags = match row_get(row, "tags") {
        Some(Value::Array(items)) => items,
        _ => return,
    };
    if !tags.iter().any(is_arb_bot_tag) {
        return;
    }
    let w = match row_get(row, "address") {
        Some(v) if js::truthy(v) => js::to_string_js(v).to_lowercase(),
        _ => String::new(),
    };
    if w.is_empty() {
        return;
    }
    wallets.push(Value::String(w.clone()));
    let matched: Vec<Value> = tags.iter().filter(|t| is_arb_bot_tag(t)).cloned().collect();
    let mut p = Map::new();
    p.insert("tags".to_string(), Value::Array(matched));
    p.insert(
        "buyCount".to_string(),
        js::js_num_value(number_or_zero(row_get(row, "buy_count"))),
    );
    p.insert(
        "sellCount".to_string(),
        js::js_num_value(number_or_zero(row_get(row, "sell_count"))),
    );
    p.insert(
        "tokenNum".to_string(),
        js::js_num_value(number_or_zero(row_get(row, "token_num"))),
    );
    p.insert("winrate".to_string(), finite_or_null(row_get(row, "winrate")));
    p.insert(
        "realizedProfitUsd".to_string(),
        finite_or_null(row_get(row, "realized_profit")),
    );
    profiles.insert(w, Value::Object(p));
}

/// `{wallets, profiles, meta: {source, tags}}` arb-bot roster payload.
pub fn arb_bot_payload(wallets: &[Value], profiles: &Map<String, Value>) -> Value {
    let mut meta = Map::new();
    meta.insert(
        "source".to_string(),
        Value::String("gmgn_wallet_profiles".to_string()),
    );
    meta.insert(
        "tags".to_string(),
        Value::Array(
            ARB_BOT_TAGS
                .iter()
                .map(|t| Value::String((*t).to_string()))
                .collect(),
        ),
    );
    let mut out = Map::new();
    out.insert("wallets".to_string(), Value::Array(wallets.to_vec()));
    out.insert("profiles".to_string(), Value::Object(profiles.clone()));
    out.insert("meta".to_string(), Value::Object(meta));
    Value::Object(out)
}
