//! M3 `point-type-routing` JS↔Rust fixture parity (零 DB 零网络).
//!
//! Fixtures: `rust/fixtures/analysis/point-type/*.json` (recorded from JS baseline
//! `093732b3` by `scripts/rust-parity/record-m3-point-type-fixtures.cjs`).
//! Covered ops: suffix/classify/refs/snapshot/sell/override/policy-dims/assert/
//! registry-constants/premise/mm-types/gate activation pure functions.
//! Skipped ops (never silently): `jsOnly` cases (prototype chain DIV-M3-001,
//! reference identity) and `factor-pre-buy-check.js` arm-predicate probes which
//! belong to the `analysis.factor-gates` slice (`getGateArmCodes`,
//! `policyRefCounts`, `gateActivated`, `filterArmsByClass`,
//! `evaluateFactorPreBuyProbe`).
//!
//! Accepted divergence DIV-M3-002 (`divergence.json`): `effectivePolicyObject`
//! JS spread of a non-BMP string yields lone UTF-16 surrogate code-unit strings
//! (`{"0":"\ud83d","1":"\ude00"}` for `"😀"`), which Rust UTF-8 `String` cannot
//! represent; Rust uses U+FFFD lossy replacement. The fixture file
//! `classify_sell_override.json` contains those raw lone-surrogate escapes for
//! `epo_emoji_utf16` (invalid for strict JSON parsers). The loader does **not**
//! silently rewrite the whole oracle: it only extracts the recorded raw
//! surrogate expectation for that one op into sentinels so the rest of the file
//! parses unchanged, marks `epo_emoji_utf16` as accepted divergence (not
//! compared as pass), and explicitly asserts Rust returns the documented U+FFFD
//! pair while the raw fixture expectation is `\ud83d` / `\ude00`.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use richer_core::compare::{compare_json, CompareOptions};
use richer_core::fa_shared_constants as core_consts;
use richer_strategy::js_value::{FactorKeySet, FactorResults};
use richer_strategy::strategy::*;
use richer_strategy::JsVal;
use serde_json::{json, Map, Value};

fn fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../rust/fixtures/analysis/point-type")
}

struct LoadedFixture {
    def: Value,
    /// True iff raw `classify_sell_override.json` recorded the JS lone-surrogate
    /// expectation `epo_emoji_utf16 = {"0":"\ud83d","1":"\ude00"}`.
    raw_emoji_oracle: bool,
}

fn parse_fixture_json(text: &str, label: &str) -> Value {
    serde_json::from_str(text)
        .unwrap_or_else(|e| panic!("fixture JSON 解析失败 {label}: {e}"))
}

/// Load a fixture without any silent oracle rewriting. The only special case is
/// `classify_sell_override.json::expect.epo_emoji_utf16`, whose raw JS oracle
/// contains lone-surrogate escapes that strict JSON parsers reject; it is
/// extracted into sentinels (DIV-M3-002) and handled explicitly by the test.
fn load_fixture(file: &str) -> LoadedFixture {
    let p = fixture_dir().join(file);
    let mut text = fs::read_to_string(&p).unwrap_or_else(|e| panic!("缺 fixture {}: {e}", p.display()));
    let mut raw_emoji_oracle = false;
    if file == "classify_sell_override.json" {
        let marker = "\"epo_emoji_utf16\": {";
        let pos = text
            .find(marker)
            .unwrap_or_else(|| panic!("classify_sell_override.json 缺 {marker}"));
        let start = pos + marker.len();
        let end_rel = text[start..]
            .find('}')
            .unwrap_or_else(|| panic!("epo_emoji_utf16 值未闭合"));
        let end = start + end_rel;
        let slice = &text[start..end];
        let hi = "\\ud83d";
        let lo = "\\ude00";
        if slice.contains(hi) && slice.contains(lo) && slice.matches(hi).count() == 1 && slice.matches(lo).count() == 1 {
            raw_emoji_oracle = true;
            let replaced = slice
                .replace(hi, "__DIV_M3_002_HIGH__")
                .replace(lo, "__DIV_M3_002_LOW__");
            text = format!("{}{}{}", &text[..start], replaced, &text[end..]);
        } else {
            // Fixture metadata may later move this op out of the strict JSON set
            // (e.g. jsOnly + divergence DIV-M3-002); do not rewrite anything else.
            panic!("epo_emoji_utf16 期望形状变化（DIV-M3-002）：{slice}");
        }
    }
    let def = parse_fixture_json(&text, file);
    if raw_emoji_oracle {
        assert_eq!(
            def["expect"]["epo_emoji_utf16"],
            json!({"0": "__DIV_M3_002_HIGH__", "1": "__DIV_M3_002_LOW__"}),
            "DIV-M3-002 sentinel extraction must leave other ops untouched"
        );
    }
    LoadedFixture {
        def,
        raw_emoji_oracle,
    }
}

fn decode_val(v: &Value) -> JsVal {
    JsVal::from_fixture_json(v).unwrap_or_else(|e| panic!("无法解码 JsVal {v}: {e}"))
}

fn decode_factors(v: &Value) -> FactorResults {
    FactorResults::from_fixture_json(v).unwrap_or_else(|e| panic!("无法解码 factors {v}: {e}"))
}

fn js_nullish(v: &JsVal) -> bool {
    v.is_nullish()
}

fn map_from_jsval(v: &JsVal) -> Option<OrderedMap> {
    match v {
        JsVal::Null | JsVal::Undefined => None,
        JsVal::Object(entries) => {
            let mut m = OrderedMap::new();
            for (k, val) in entries.iter() {
                m.insert(k.clone(), val.clone());
            }
            Some(m)
        }
        _ => Some(OrderedMap::new()),
    }
}

fn active_from_op(op: &Value, def: &Value) -> Option<OrderedMap> {
    if let Some(r) = op.get("activeByIdRef").and_then(|v| v.as_str()) {
        let tables = def.get("activeTables")?.get(r)?;
        return map_from_jsval(&decode_val(tables));
    }
    if op.get("activeByIdProto").is_some() {
        // Object.create(proto): inherited keys are not own → hasOwnProperty miss →
        // registry defaults (own keys absent in all recorded ops).
        return Some(OrderedMap::new());
    }
    if let Some(v) = op.get("activeById") {
        return map_from_jsval(&decode_val(v));
    }
    None
}

fn opt_from_json(v: Option<&Value>) -> Option<OrderedMap> {
    match v {
        None => None,
        Some(val) => map_from_jsval(&decode_val(val)),
    }
}

fn throw_value(msg: &str) -> Value {
    json!({ "$jsThrow": { "name": "Error", "message": msg } })
}

fn from_string_result(res: Result<Option<&str>, &str>) -> Value {
    match res {
        Ok(Some(s)) => json!(s),
        Ok(None) => Value::Null,
        Err(m) => throw_value(m),
    }
}

fn ordered_map_json(opt: Option<OrderedMap>) -> Value {
    match opt {
        Some(m) => m.to_js_val().to_fixture_json(),
        None => Value::Null,
    }
}

fn opt_str_json(opt: Option<&str>) -> Value {
    match opt {
        Some(s) => json!(s),
        None => Value::Null,
    }
}

// ── mutations ────────────────────────────────────────────────────────────────

fn get_point_entry_mut<'a>(
    entries: &'a mut [PointTypeEntry],
    m: &Value,
) -> &'a mut PointTypeEntry {
    if let Some(idx) = m.get("index").and_then(|v| v.as_u64()) {
        return &mut entries[idx as usize];
    }
    let id = m.get("id").and_then(|v| v.as_str()).unwrap_or("");
    entries
        .iter_mut()
        .find(|t| t.id == id)
        .unwrap_or_else(|| panic!("mutation 找不到 point id={id}"))
}

fn get_sell_entry_mut<'a>(
    entries: &'a mut [SellPointTypeEntry],
    m: &Value,
) -> &'a mut SellPointTypeEntry {
    if let Some(idx) = m.get("index").and_then(|v| v.as_u64()) {
        return &mut entries[idx as usize];
    }
    let id = m.get("id").and_then(|v| v.as_str()).unwrap_or("");
    entries
        .iter_mut()
        .find(|t| t.id == id)
        .unwrap_or_else(|| panic!("mutation 找不到 sell id={id}"))
}

fn reorder_normal_point(entries: &mut Vec<PointTypeEntry>, m: &Value) {
    let idx = entries.iter().position(|t| t.id == "normal").expect("normal missing");
    let n = entries.remove(idx);
    let pos = match m.get("position").and_then(|v| v.as_str()) {
        Some("middle") => entries.len() / 2,
        Some("secondLast") => entries.len().saturating_sub(1),
        _ => 0,
    };
    entries.insert(pos, n);
}

fn reorder_normal_sell(entries: &mut Vec<SellPointTypeEntry>, m: &Value) {
    let idx = entries.iter().position(|t| t.id == "normal").expect("normal missing");
    let n = entries.remove(idx);
    let pos = match m.get("position").and_then(|v| v.as_str()) {
        Some("middle") => entries.len() / 2,
        Some("secondLast") => entries.len().saturating_sub(1),
        _ => 0,
    };
    entries.insert(pos, n);
}

fn apply_point_mutations(entries: &mut Vec<PointTypeEntry>, mutations: &Value) {
    let list = mutations.as_array().cloned().unwrap_or_default();
    for m in list {
        let op = m.get("op").and_then(|v| v.as_str()).unwrap_or("");
        match op {
            "reorder_normal" => reorder_normal_point(entries, &m),
            "append_type" => {
                let raw = m.get("entry").cloned().unwrap_or(Value::Null);
                let id = raw.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let label = raw.get("label").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let active_raw = raw.get("active").map(decode_val);
                let active = matches!(active_raw, Some(JsVal::Bool(true)));
                let (condition, condition_raw) = match raw.get("condition") {
                    None => (None, None),
                    Some(v) => {
                        let jv = decode_val(v);
                        match &jv {
                            JsVal::String(s) => (Some(s.clone()), None),
                            _ => (None, Some(jv)),
                        }
                    }
                };
                let policy = raw.get("policy").map(decode_val).unwrap_or_else(JsVal::object);
                let premise = raw.get("premise").map(decode_val);
                entries.push(PointTypeEntry {
                    id,
                    active,
                    label,
                    condition,
                    condition_v2: None,
                    condition_raw,
                    policy,
                    premise,
                    active_raw,
                });
            }
            _ => {
                let e = get_point_entry_mut(entries, &m);
                match op {
                    "set_active" => {
                        e.active_raw = Some(decode_val(m.get("value").unwrap_or(&Value::Null)));
                    }
                    "set_condition" => {
                        let jv = decode_val(m.get("value").unwrap_or(&Value::Null));
                        match &jv {
                            JsVal::String(s) => {
                                e.condition = Some(s.clone());
                                e.condition_raw = None;
                            }
                            _ => {
                                e.condition_raw = Some(jv);
                            }
                        }
                    }
                    "set_policy" => {
                        e.policy = decode_val(m.get("value").unwrap_or(&Value::Null));
                    }
                    "set_premise" => {
                        e.premise = Some(decode_val(m.get("value").unwrap_or(&Value::Null)));
                    }
                    "delete_field" => match m.get("field").and_then(|v| v.as_str()) {
                        Some("active") => e.active_raw = Some(JsVal::Undefined),
                        Some("condition") => e.condition_raw = Some(JsVal::Undefined),
                        Some("premise") => e.premise = None,
                        Some("policy") => e.policy = JsVal::Undefined,
                        Some(other) => panic!("unexpected point delete_field {other}"),
                        None => panic!("delete_field missing field"),
                    },
                    other => panic!("unexpected point mutation op {other}"),
                }
            }
        }
    }
}

fn apply_sell_mutations(entries: &mut Vec<SellPointTypeEntry>, mutations: &Value) {
    let list = mutations.as_array().cloned().unwrap_or_default();
    for m in list {
        let op = m.get("op").and_then(|v| v.as_str()).unwrap_or("");
        match op {
            "reorder_normal" => reorder_normal_sell(entries, &m),
            "append_type" => panic!("sell append_type not expected in fixtures"),
            _ => {
                let e = get_sell_entry_mut(entries, &m);
                match op {
                    "set_active" => {
                        e.active_raw = Some(decode_val(m.get("value").unwrap_or(&Value::Null)));
                    }
                    "set_condition_text" => {
                        let text = m.get("value").and_then(|v| v.as_str()).unwrap_or("");
                        e.condition = Some(text.to_string());
                        e.condition_override = None;
                    }
                    "set_condition_raw" => {
                        let jv = decode_val(m.get("value").unwrap_or(&Value::Null));
                        e.condition_override = Some(match jv {
                            JsVal::Null | JsVal::Undefined => SellConditionOverride::Absent,
                            other => SellConditionOverride::NotCallable(other),
                        });
                    }
                    "set_note" => {
                        e.note_raw = Some(decode_val(m.get("value").unwrap_or(&Value::Null)));
                    }
                    "set_policy" => {
                        e.policy = decode_val(m.get("value").unwrap_or(&Value::Null));
                    }
                    other => panic!("unexpected sell mutation op {other}"),
                }
            }
        }
    }
}

// ── op execution ─────────────────────────────────────────────────────────────

const POINT_EXPORT_KEYS: [&str; 32] = [
    "POINT_TYPE_VERSION",
    "EARLY_PULLBACK_HOLD_REFINED_CONDITION",
    "EPR_ABSORPTION_CONDITION",
    "MM_EARLY_ORGANIC_ABSORPTION_CONDITION",
    "MM_EARLY_SELLPOINT_BLOCK_CONDITION",
    "MM_EARLY_SELLPOINT_FAMOUS_CONDITION",
    "MM_EARLY_SELLPOINT_PEAKCAP_CONDITION",
    "MM_EARLY_SELLPOINT_EFFECTIVE_BUY_CONDITION",
    "MM_EARLY_ABSORPTION_REBOUND_CONDITION",
    "MM_EARLY_SELLPOINT_CONDITION",
    "EARLY_SELL_ABSORPTION_REBOUND_CONDITION",
    "QUIET_HOLD_LOW_TURNOVER_CONDITION",
    "MM_REGULAR_PIT_CONDITION",
    "MM_EARLY_CONFIRM_CONDITION",
    "MM_ORGANIC_MOMENTUM_BASE_CONDITION",
    "MM_EARLY_ORGANIC_MOMENTUM_CONDITION",
    "HIGH_MOMENTUM_COOL_TURNOVER_CONDITION",
    "LATE_PIT_SHAKEOUT_RECLAIM_CONDITION",
    "deriveEarlyConfirmCondition",
    "STEADY_TREND_CLIMB_CONDITION",
    "STEADY_TREND_CLIMB_POLICY",
    "STEADY_ONLY_ARM_ACTIVATE",
    "POINT_TYPES",
    "ACTIVITY_LINES",
    "BURST_LINES",
    "NOT_BURST_CONDITION",
    "classifyPointType",
    "assertPointTypesValid",
    "resolvePointTypeOverride",
    "resolvePointTypeCardQuota",
    "effectivePointTypeActive",
    "assertLegPointTypeBindings",
];

const SELL_EXPORT_KEYS: [&str; 19] = [
    "SELL_POINT_TYPE_VERSION",
    "MEGA_CAP_FIRST_REACH_MAX_AGE_SEC",
    "SELL_CAP_LINES",
    "SELL_CAP_USD_PER_BNB",
    "SELL_POLICY_VALUE_DOMAIN",
    "STALL_QUIET_HOLD_MODES",
    "STALL_QUIET_HOLD_DEFAULTS",
    "ACTIVITY_HOLD_DEFAULTS",
    "SELL_POINT_TYPES",
    "sellCapUsdNote",
    "sellPointTypeConditionText",
    "classifySellPointType",
    "assertSellPointTypesValid",
    "resolveSellPointTypeOverride",
    "resolveSellPointTypePolicyOverride",
    "effectiveSellPointTypeActive",
    "effectiveSellPointTypePolicy",
    "effectivePolicyObject",
    "validatePolicyDims",
];

const MM_EXPORT_KEYS: [&str; 5] = [
    "MARKET_MAKER_BUY_TYPES",
    "MARKET_MAKER_BUY_TYPE_SET",
    "isMarketMakerBuyType",
    "marketMakerBuyTypeCondition",
    "notMarketMakerBuyTypeCondition",
];

const CONDITION_CONSTANT_NAMES: [&str; 19] = [
    "EARLY_PULLBACK_HOLD_REFINED_CONDITION",
    "EPR_ABSORPTION_CONDITION",
    "MM_EARLY_ORGANIC_ABSORPTION_CONDITION",
    "MM_EARLY_SELLPOINT_BLOCK_CONDITION",
    "MM_EARLY_SELLPOINT_FAMOUS_CONDITION",
    "MM_EARLY_SELLPOINT_PEAKCAP_CONDITION",
    "MM_EARLY_SELLPOINT_EFFECTIVE_BUY_CONDITION",
    "MM_EARLY_ABSORPTION_REBOUND_CONDITION",
    "MM_EARLY_SELLPOINT_CONDITION",
    "EARLY_SELL_ABSORPTION_REBOUND_CONDITION",
    "QUIET_HOLD_LOW_TURNOVER_CONDITION",
    "MM_REGULAR_PIT_CONDITION",
    "MM_EARLY_CONFIRM_CONDITION",
    "MM_ORGANIC_MOMENTUM_BASE_CONDITION",
    "MM_EARLY_ORGANIC_MOMENTUM_CONDITION",
    "HIGH_MOMENTUM_COOL_TURNOVER_CONDITION",
    "LATE_PIT_SHAKEOUT_RECLAIM_CONDITION",
    "STEADY_TREND_CLIMB_CONDITION",
    "NOT_BURST_CONDITION",
];

fn point_entry_by_id(id: &str) -> &'static PointTypeEntry {
    point_types()
        .iter()
        .find(|t| t.id == id)
        .unwrap_or_else(|| panic!("unknown point id {id}"))
}

fn sell_entry_by_id(id: &str) -> &'static SellPointTypeEntry {
    sell_point_types()
        .iter()
        .find(|t| t.id == id)
        .unwrap_or_else(|| panic!("unknown sell id {id}"))
}

fn factor_keys_from(op: &Value, def: &Value) -> FactorKeySet {
    let arr = op
        .get("factorKeys")
        .or_else(|| def.get("factorKeys"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    FactorKeySet::from_strings(arr.iter().filter_map(|v| v.as_str().map(|s| s.to_string())))
}

fn point_info_json(info: Option<PointTypeInfo>) -> Value {
    match info {
        Some(i) => i.to_fixture_json(),
        None => Value::Null,
    }
}

fn sell_info_json(info: Option<SellPointTypeInfo>) -> Value {
    match info {
        Some(i) => i.to_fixture_json(),
        None => Value::Null,
    }
}

fn build_registry_dump() -> Value {
    let mut entries = Vec::new();
    let mut entry_keys = Vec::new();
    let mut premise_present = Vec::new();
    for t in point_types() {
        let mut o = Map::new();
        o.insert("id".into(), json!(t.id));
        o.insert("active".into(), json!(point_type_active_default(t)));
        o.insert("label".into(), json!(t.label));
        let cond = match point_condition_state(t) {
            ConditionState::Absent => Value::Null,
            ConditionState::Text(s) => json!(s),
            ConditionState::Error(_) => Value::Null,
        };
        o.insert("condition".into(), cond);
        o.insert("policy".into(), t.policy.to_fixture_json());
        let mut keys = vec!["id", "active", "label", "condition", "policy"];
        let has_premise = matches!(&t.premise, Some(p) if !js_nullish(p));
        if let Some(p) = &t.premise {
            if !js_nullish(p) {
                o.insert("premise".into(), p.to_fixture_json());
                keys.push("premise");
            }
        }
        entry_keys.push(keys);
        premise_present.push(json!({"id": t.id, "premiseKeyPresent": has_premise}));
        entries.push(Value::Object(o));
    }
    json!({
        "version": POINT_TYPE_VERSION,
        "count": point_types().len(),
        "exportKeys": POINT_EXPORT_KEYS.to_vec(),
        "entries": entries,
        "entryKeys": entry_keys,
        "premiseKeyPresent": premise_present,
    })
}

fn build_point_constants() -> Value {
    let mut m = Map::new();
    m.insert("POINT_TYPE_VERSION".into(), json!(POINT_TYPE_VERSION));
    for name in CONDITION_CONSTANT_NAMES {
        let v = condition_constant(name)
            .unwrap_or_else(|| panic!("missing condition constant {name}"));
        m.insert(name.into(), json!(v));
    }
    m.insert(
        "STEADY_TREND_CLIMB_POLICY".into(),
        steady_trend_climb_policy().to_fixture_json(),
    );
    m.insert(
        "STEADY_ONLY_ARM_ACTIVATE".into(),
        steady_only_arm_activate_js().to_fixture_json(),
    );
    m.insert("ACTIVITY_LINES".into(), activity_lines_js().to_fixture_json());
    m.insert("BURST_LINES".into(), burst_lines_js().to_fixture_json());
    Value::Object(m)
}

fn build_sell_registry_dump() -> Value {
    let mut entries = Vec::new();
    for t in sell_point_types() {
        let state = sell_condition_state(t);
        let condition_text = match state {
            SellConditionState::Text(s) => json!(s),
            _ => Value::Null,
        };
        entries.push(json!({
            "id": t.id,
            "active": sell_point_type_active_default(t),
            "label": t.label,
            "conditionText": condition_text,
            "conditionIsFunction": !matches!(state, SellConditionState::Absent),
            "note": sell_point_type_note_str(t).unwrap_or(t.note),
            "policy": t.policy.to_fixture_json(),
            "keys": ["id", "active", "label", "condition", "note", "policy"],
        }));
    }
    json!({
        "version": SELL_POINT_TYPE_VERSION,
        "count": sell_point_types().len(),
        "exportKeys": SELL_EXPORT_KEYS.to_vec(),
        "entries": entries,
    })
}

fn build_sell_constants() -> Value {
    let mut domain = Map::new();
    for (dim, vals) in core_consts::SELL_POLICY_VALUE_DOMAIN {
        domain.insert(dim.to_string(), json!(vals));
    }
    json!({
        "SELL_POINT_TYPE_VERSION": core_consts::SELL_POINT_TYPE_VERSION,
        "MEGA_CAP_FIRST_REACH_MAX_AGE_SEC": core_consts::MEGA_CAP_FIRST_REACH_MAX_AGE_SEC,
        "SELL_CAP_LINES": serde_json::to_value(core_consts::SELL_CAP_LINES).unwrap(),
        "SELL_CAP_USD_PER_BNB": core_consts::SELL_CAP_USD_PER_BNB,
        "SELL_POLICY_VALUE_DOMAIN": Value::Object(domain),
        "STALL_QUIET_HOLD_MODES": core_consts::STALL_QUIET_HOLD_MODES.to_vec(),
        "STALL_QUIET_HOLD_DEFAULTS": serde_json::to_value(core_consts::STALL_QUIET_HOLD_DEFAULTS).unwrap(),
        "ACTIVITY_HOLD_DEFAULTS": serde_json::to_value(core_consts::ACTIVITY_HOLD_DEFAULTS).unwrap(),
    })
}

fn build_mm_info() -> Value {
    json!({
        "types": core_consts::MARKET_MAKER_BUY_TYPES.to_vec(),
        "setSize": core_consts::MARKET_MAKER_BUY_TYPES.len(),
        "setMembers": core_consts::MARKET_MAKER_BUY_TYPES.to_vec(),
        "condition": core_consts::market_maker_buy_type_condition(),
        "notCondition": core_consts::not_market_maker_buy_type_condition(),
        "exportKeys": MM_EXPORT_KEYS.to_vec(),
    })
}

/// Result of running one op: Ok(value) or Err(thrown message).
type OpResult = Result<Value, String>;

fn run_op(op: &Value, def: &Value) -> OpResult {
    let kind = op.get("op").and_then(|v| v.as_str()).unwrap_or("");
    match kind {
        "getRegistryDump" => Ok(build_registry_dump()),
        "getPointConstants" => Ok(build_point_constants()),
        "getSellRegistryDump" => Ok(build_sell_registry_dump()),
        "getSellConstants" => Ok(build_sell_constants()),
        "getMarketMakerInfo" => Ok(build_mm_info()),
        "isMarketMakerBuyType" => {
            let v = decode_val(op.get("value").unwrap_or(&Value::Null));
            let hit = match &v {
                JsVal::String(s) => core_consts::MARKET_MAKER_BUY_TYPES.contains(&s.as_str()),
                _ => false,
            };
            Ok(json!(hit))
        }
        "refsOf" => {
            let target = op.get("target").and_then(|v| v.as_str()).unwrap_or("point");
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let refs = if target == "sell" {
                sell_point_type_refs(sell_entry_by_id(id))
            } else {
                point_type_refs(point_entry_by_id(id))
            };
            Ok(json!(refs))
        }
        "sellConditionText" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let t = sell_entry_by_id(id);
            Ok(opt_str_json(sell_point_type_condition_text(t)))
        }
        "sellConditionTextRaw" => {
            let mode = op.get("mode").and_then(|v| v.as_str()).unwrap_or("");
            let owned: SellPointTypeEntry;
            let entry = match mode {
                "null" | "undefined" => None,
                "emptyObject" | "nullCondition" => {
                    owned = SellPointTypeEntry::new(
                        "x",
                        true,
                        "x",
                        None,
                        JsVal::object(),
                        "x",
                    );
                    Some(&owned)
                }
                "nonString" => {
                    owned = SellPointTypeEntry::new("x", true, "x", None, JsVal::object(), "x")
                        .with_condition_override(SellConditionOverride::Returns(JsVal::Number(42.0)));
                    Some(&owned)
                }
                "nullReturn" => {
                    owned = SellPointTypeEntry::new("x", true, "x", None, JsVal::object(), "x")
                        .with_condition_override(SellConditionOverride::Returns(JsVal::Null));
                    Some(&owned)
                }
                "undefinedReturn" => {
                    owned = SellPointTypeEntry::new("x", true, "x", None, JsVal::object(), "x")
                        .with_condition_override(SellConditionOverride::Returns(JsVal::Undefined));
                    Some(&owned)
                }
                "throwInCondition" => {
                    owned = SellPointTypeEntry::new("x", true, "x", None, JsVal::object(), "x")
                        .with_condition_override(SellConditionOverride::Throws(
                            "m3 condition boom".to_string(),
                        ));
                    Some(&owned)
                }
                other => panic!("unknown sellConditionTextRaw mode {other}"),
            };
            Ok(from_string_result(sell_point_type_condition_text_checked(entry)))
        }
        "sellCapUsdNote" => {
            let bnb = match decode_val(op.get("bnb").unwrap_or(&Value::Null)) {
                JsVal::Number(n) => n,
                _ => f64::NAN,
            };
            Ok(json!(core_consts::sell_cap_usd_note(bnb)))
        }
        "deriveEarlyConfirmCondition" => {
            let arg: Option<String> = match op.get("regularCondition") {
                None => None,
                Some(v) => match decode_val(v) {
                    JsVal::Undefined => None,
                    JsVal::String(s) => Some(s),
                    other => panic!("unexpected regularCondition {other:?}"),
                },
            };
            match derive_early_confirm_condition(arg.as_deref()) {
                Ok(s) => Ok(json!(s)),
                Err(m) => Err(m),
            }
        }
        "premiseNormalize" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let t = point_entry_by_id(id);
            match normalize_premise(t, point_types()) {
                Ok(None) => Ok(Value::Null),
                Ok(Some(np)) => {
                    let mut o = Map::new();
                    o.insert("confirmTypeId".into(), json!(np.confirm_type_id));
                    o.insert("timeoutMs".into(), json!(np.timeout_ms));
                    o.insert("confirmGate".into(), json!(np.confirm_gate));
                    if let Some(cc) = np.confirm_condition {
                        o.insert("confirmCondition".into(), json!(cc));
                    }
                    Ok(Value::Object(o))
                }
                Err(m) => Err(m),
            }
        }
        "classifyPointType" => {
            let factors = decode_factors(op.get("factors").unwrap_or(&Value::Null));
            let active = active_from_op(op, def);
            Ok(point_info_json(classify_point_type(&factors, active.as_ref())))
        }
        "classifySellPointType" => {
            let factors = decode_factors(op.get("factors").unwrap_or(&Value::Null));
            let (active, policy) = sell_opts_from(op, def);
            Ok(sell_info_json(classify_sell_point_type(
                &factors,
                active.as_ref(),
                policy.as_ref(),
            )))
        }
        "classifySellPointTypeProtoInherited" => {
            let factors = decode_factors(op.get("factors").unwrap_or(&Value::Null));
            let active = map_from_jsval(&decode_val(op.get("ownActiveById").unwrap_or(&Value::Null)))
                .or_else(|| Some(OrderedMap::new()));
            let policy = opt_from_json(op.get("policyById"));
            Ok(sell_info_json(classify_sell_point_type(
                &factors,
                active.as_ref(),
                policy.as_ref(),
            )))
        }
        "classifyPointTypeWithMutations" => {
            let factors = decode_factors(op.get("factors").unwrap_or(&Value::Null));
            let active = active_from_op(op, def);
            let mut entries = point_types().to_vec();
            apply_point_mutations(&mut entries, op.get("mutations").unwrap_or(&Value::Null));
            let runtime = PointTypeRuntime::from_entries(&entries);
            Ok(point_info_json(classify_point_type_with(
                &factors,
                active.as_ref(),
                &runtime,
            )))
        }
        "classifySellPointTypeWithMutations" => {
            let factors = decode_factors(op.get("factors").unwrap_or(&Value::Null));
            let (active, policy) = sell_opts_from(op, def);
            let mut entries = sell_point_types().to_vec();
            apply_sell_mutations(&mut entries, op.get("mutations").unwrap_or(&Value::Null));
            let runtime = SellPointTypeRuntime::from_entries(&entries);
            Ok(sell_info_json(classify_sell_point_type_with(
                &factors,
                active.as_ref(),
                policy.as_ref(),
                &runtime,
            )))
        }
        "assertPointTypesValid" => {
            let keys = factor_keys_from(op, def);
            match assert_point_types_valid(&keys) {
                Ok(()) => Ok(json!({"$jsUndefined": true})),
                Err(m) => Err(m),
            }
        }
        "assertSellPointTypesValid" => {
            let keys = factor_keys_from(op, def);
            match assert_sell_point_types_valid(&keys) {
                Ok(()) => Ok(json!({"$jsUndefined": true})),
                Err(m) => Err(m),
            }
        }
        "assertPointTypesValidWithMutations" => {
            let keys = factor_keys_from(op, def);
            let mut entries = point_types().to_vec();
            apply_point_mutations(&mut entries, op.get("mutations").unwrap_or(&Value::Null));
            match assert_point_types_valid_for(&entries, &keys) {
                Ok(()) => Ok(json!({"$jsUndefined": true})),
                Err(m) => Err(m),
            }
        }
        "assertSellPointTypesValidWithMutations" => {
            let keys = factor_keys_from(op, def);
            let mut entries = sell_point_types().to_vec();
            apply_sell_mutations(&mut entries, op.get("mutations").unwrap_or(&Value::Null));
            match assert_sell_point_types_valid_for(&entries, &keys) {
                Ok(()) => Ok(json!({"$jsUndefined": true})),
                Err(m) => Err(m),
            }
        }
        "assertLegPointTypeBindings" => {
            let legs = decode_val(op.get("buyLegs").unwrap_or(&Value::Null));
            let enabled = op.get("moduleEnabled").and_then(|v| v.as_bool()).unwrap_or(false);
            match assert_leg_point_type_bindings(&legs, enabled) {
                Ok(bindings) => {
                    let arr: Vec<Value> = bindings
                        .iter()
                        .map(|b| {
                            let mut o = Map::new();
                            o.insert("index".into(), json!(b.index));
                            o.insert("priority".into(), b.priority.to_fixture_json());
                            o.insert("pointType".into(), json!(b.point_type));
                            Value::Object(o)
                        })
                        .collect();
                    Ok(Value::Array(arr))
                }
                Err(m) => Err(m),
            }
        }
        "resolvePointTypeOverride" => {
            let cfg = decode_val(op.get("cfg").unwrap_or(&Value::Null));
            match resolve_point_type_override(&cfg) {
                Ok(v) => Ok(ordered_map_json(v)),
                Err(m) => Err(m),
            }
        }
        "resolvePointTypeCardQuota" => {
            let cfg = decode_val(op.get("cfg").unwrap_or(&Value::Null));
            match resolve_point_type_card_quota(&cfg) {
                Ok(v) => Ok(ordered_map_json(v)),
                Err(m) => Err(m),
            }
        }
        "effectivePointTypeActive" => {
            let ov = opt_from_json(op.get("override"));
            Ok(effective_point_type_active(ov.as_ref()).to_js_val().to_fixture_json())
        }
        "resolveSellPointTypeOverride" => {
            let cfg = decode_val(op.get("cfg").unwrap_or(&Value::Null));
            match resolve_sell_point_type_override(&cfg) {
                Ok(v) => Ok(ordered_map_json(v)),
                Err(m) => Err(m),
            }
        }
        "resolveSellPointTypePolicyOverride" => {
            let cfg = decode_val(op.get("cfgPolicy").unwrap_or(&Value::Null));
            match resolve_sell_point_type_policy_override(&cfg) {
                Ok(v) => Ok(ordered_map_json(v)),
                Err(m) => Err(m),
            }
        }
        "effectiveSellPointTypeActive" => {
            let ov = opt_from_json(op.get("override"));
            Ok(effective_sell_point_type_active(ov.as_ref()).to_js_val().to_fixture_json())
        }
        "effectiveSellPointTypePolicy" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let t = sell_entry_by_id(id);
            let policy = opt_from_json(op.get("policyById"));
            Ok(effective_sell_point_type_policy(t, policy.as_ref()).to_fixture_json())
        }
        "effectivePolicyObject" => {
            let policy = decode_val(op.get("policy").unwrap_or(&Value::Null));
            let dim = op.get("dim").and_then(|v| v.as_str()).unwrap_or("");
            let defaults = match op.get("defaults") {
                Some(v) => decode_val(v),
                None => JsVal::Undefined,
            };
            Ok(effective_policy_object(&policy, dim, &defaults).to_fixture_json())
        }
        "validatePolicyDims" => {
            let dims = decode_val(op.get("dims").unwrap_or(&Value::Null));
            let where_ = op
                .get("where")
                .and_then(|v| v.as_str())
                .unwrap_or("类型 test policy");
            match validate_policy_dims(&dims, where_) {
                Ok(m) => Ok(m.to_js_val().to_fixture_json()),
                Err(m) => Err(m),
            }
        }
        "resolveGateActivation" => {
            let policy = decode_val(op.get("policy").unwrap_or(&Value::Null));
            Ok(resolve_gate_activation(&policy).to_js_val().to_fixture_json())
        }
        "gateUsage" => {
            let act_v = decode_val(op.get("activation").unwrap_or(&Value::Null));
            let act = match &act_v {
                JsVal::Object(_) => Some(gate_activation_from_jsval(&act_v)),
                _ => None,
            };
            Ok(gate_usage_opt(act.as_ref()).to_js_val().to_fixture_json())
        }
        "gateProbe" => {
            let policy = if let Some(p) = op.get("policy") {
                decode_val(p)
            } else {
                let id = op.get("policyId").and_then(|v| v.as_str()).unwrap_or("");
                point_entry_by_id(id).policy.clone()
            };
            let activation = resolve_gate_activation(&policy);
            let usage = gate_usage(&activation);
            let regular_in_allow: Vec<Value> = activation
                .fp_active_arms
                .iter()
                .filter_map(|v| match v {
                    JsVal::String(s) if is_regular_arm_code(s) => Some(json!(s)),
                    _ => None,
                })
                .collect();
            let regular_needed = if !usage.fp {
                false
            } else {
                fp_regular_needed(&activation, true)
            };
            let mode = fp_mode(&activation).label();
            Ok(json!({
                "activation": activation.to_js_val().to_fixture_json(),
                "usage": usage.to_js_val().to_fixture_json(),
                "mode": mode,
                "regularArmsInAllow": regular_in_allow,
                "regularNeededPruneTrue": regular_needed,
            }))
        }
        other => Err(format!("__UNSUPPORTED__:{other}")),
    }
}

fn sell_opts_from(op: &Value, def: &Value) -> (Option<OrderedMap>, Option<OrderedMap>) {
    if let Some(opts_v) = op.get("opts") {
        let opts = decode_val(opts_v);
        return match &opts {
            JsVal::Object(_) => {
                let active = map_from_jsval(&opts.prop("activeById"));
                let policy = match opts.prop("policyById") {
                    JsVal::Undefined => None,
                    v => map_from_jsval(&v),
                };
                (active, policy)
            }
            _ => (None, None),
        };
    }
    if op.get("oneArgOnly").and_then(|v| v.as_bool()) == Some(true) {
        return (None, None);
    }
    let active = active_from_op(op, def);
    let policy = match op.get("policyById") {
        None => None,
        Some(v) => map_from_jsval(&decode_val(v)),
    };
    (active, policy)
}

fn gate_activation_from_jsval(v: &JsVal) -> GateActivation {
    let fp_s = v.prop("fp");
    let str_of = |x: &JsVal, default: &str| match x {
        JsVal::String(s) => s.clone(),
        _ => default.to_string(),
    };
    let arr = |x: &JsVal| match x {
        JsVal::Array(items) => items.as_ref().clone(),
        _ => Vec::new(),
    };
    GateActivation {
        fp: str_of(&fp_s, "all"),
        fp_exempt: arr(&v.prop("fpExempt")),
        fp_active_arms: arr(&v.prop("fpActiveArms")),
        tpa: str_of(&v.prop("tpa"), "skip"),
        af: str_of(&v.prop("af"), "active"),
        cheat: str_of(&v.prop("cheat"), "active"),
        cheat_ruleset: str_of(&v.prop("cheatRuleset"), "g23"),
        bp: str_of(&v.prop("bp"), "full"),
    }
}

/// Ops owned by the `analysis.factor-gates` slice (factor-pre-buy-check arm
/// predicates / GATE_ARM_CODES) or JS-only dynamic shapes.
fn is_out_of_slice(kind: &str) -> Option<&'static str> {
    match kind {
        "evaluateFactorPreBuyProbe" => Some("analysis.factor-gates (factor-pre-buy-check arm predicates)"),
        "gateActivated" => Some("analysis.factor-gates (GATE_ARM_CODES / filterArmsByClass)"),
        "filterArmsByClass" => Some("analysis.factor-gates (ACTIVATION_ONLY_ARM_CODES)"),
        "getGateArmCodes" => Some("analysis.factor-gates (factor-pre-buy-check GATE_ARM_CODES)"),
        "policyRefCounts" => Some("analysis.factor-gates (GATE_ARM_CODES subcodes)"),
        "classifyPointTypeProtoInherited" => Some("DIV-M3-001 jsOnly (Object prototype chain)"),
        "classifyPointTypeObjectPrototypePollution" => Some("DIV-M3-001 jsOnly (Object.prototype pollution)"),
        "classifySellPointTypeObjectPrototypePollution" => Some("DIV-M3-001 jsOnly (Object.prototype pollution)"),
        "classifyPointTypeThrowingGetter" => Some("DIV-M3-001 jsOnly (Proxy/getter throw)"),
        "effectiveSellPointTypePolicyRefIdentity" => Some("jsOnly (JS reference identity ===)"),
        _ => None,
    }
}

#[test]
fn point_type_routing_fixtures_parity() {
    let files = [
        "registry_pt333.json",
        "classify_point_truth.json",
        "classify_point_activation.json",
        "classify_point_snapshot.json",
        "classify_prototype_js_only.json",
        "classify_point_ladder_order.json",
        "classify_bad_ast.json",
        "classify_sell_truth.json",
        "classify_sell_override.json",
        "policy_dims_validation.json",
        "assert_validation_errors.json",
        "armed_regular_arm_block.json",
        "gate_activation_matrix.json",
        "mm_types_condition.json",
        "sell_registry_conditions.json",
        "premise_derive.json",
    ];
    let mut total = 0usize;
    let mut compared = 0usize;
    let mut passed = 0usize;
    let mut skipped_js_only = 0usize;
    let mut accepted_divergence = 0usize;
    let mut skipped_other: BTreeMap<&'static str, usize> = BTreeMap::new();
    let mut diffs: Vec<String> = Vec::new();
    for file in files {
        let loaded = load_fixture(file);
        let def = &loaded.def;
        let ops = def["ops"].as_array().cloned().unwrap_or_default();
        let expect = def["expect"].as_object().cloned().unwrap_or_default();
        let js_only: Vec<String> = def
            .get("jsOnlyExpectIds")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        let mut file_compared = 0usize;
        let mut file_skipped = 0usize;
        for op in &ops {
            total += 1;
            let expect_id = op.get("expectId").and_then(|v| v.as_str()).unwrap_or("");
            let kind = op.get("op").and_then(|v| v.as_str()).unwrap_or("");
            let want = expect
                .get(expect_id)
                .unwrap_or_else(|| panic!("{file}: expect 缺 {expect_id}"));
            if expect_id == "epo_emoji_utf16" {
                // Accepted divergence DIV-M3-002: JS UTF-16 code-unit spread emits
                // lone surrogates; Rust UTF-8 String cannot represent them and uses
                // U+FFFD lossy replacement. Assert both sides explicitly (never
                // rewrite the oracle into U+FFFD and report it as a normal pass).
                assert!(
                    loaded.raw_emoji_oracle,
                    "DIV-M3-002: raw fixture must record JS lone surrogates \\ud83d / \\ude00"
                );
                assert_eq!(
                    want,
                    &json!({"0": "__DIV_M3_002_HIGH__", "1": "__DIV_M3_002_LOW__"}),
                    "DIV-M3-002: sentinel must replace only the lone-surrogate units"
                );
                let got = match run_op(op, def) {
                    Ok(v) => v,
                    Err(msg) => panic!("epo_emoji_utf16 unexpected throw: {msg}"),
                };
                assert_eq!(
                    got,
                    json!({"0": "\u{FFFD}", "1": "\u{FFFD}"}),
                    "DIV-M3-002: Rust uses U+FFFD for lone surrogate code units"
                );
                accepted_divergence += 1;
                file_skipped += 1;
                continue;
            }
            if js_only.iter().any(|s| s == expect_id) {
                skipped_js_only += 1;
                file_skipped += 1;
                continue;
            }
            if let Some(reason) = is_out_of_slice(kind) {
                *skipped_other.entry(reason).or_insert(0) += 1;
                file_skipped += 1;
                continue;
            }
            let got = match run_op(op, &def) {
                Ok(v) => v,
                Err(msg) if msg.starts_with("__UNSUPPORTED__:") => {
                    *skipped_other.entry("unknown").or_insert(0) += 1;
                    file_skipped += 1;
                    continue;
                }
                Err(msg) => throw_value(&msg),
            };
            compared += 1;
            file_compared += 1;
            let ds = compare_json(want, &got, &CompareOptions::default());
            if ds.is_empty() {
                passed += 1;
            } else {
                for d in ds.iter().take(5) {
                    diffs.push(format!(
                        "{file}::{expect_id} ({kind}) path={} want={:?} got={:?} ({})",
                        d.path, d.js, d.rust, d.reason
                    ));
                }
            }
        }
        println!(
            "[parity] {file}: ops={} compared={} skipped={}",
            ops.len(),
            file_compared,
            file_skipped
        );
    }
    println!(
        "[parity] TOTAL ops={total} compared={compared} passed={passed} skipped_jsOnly={skipped_js_only} acceptedDIV-M3-002={accepted_divergence} skipped_other={skipped_other:?}"
    );
    if !diffs.is_empty() {
        println!("[parity] DIFFS ({}):", diffs.len());
        for d in diffs.iter().take(80) {
            println!("  {d}");
        }
        panic!("fixture parity failed: {} diffs", diffs.len());
    }
    assert_eq!(compared, passed);
    assert_eq!(accepted_divergence, 1, "exactly one accepted DIV-M3-002 op");
    assert!(
        compared + skipped_js_only + accepted_divergence + skipped_other.values().sum::<usize>() == total,
        "all ops accounted for (none silently dropped/rewritten)"
    );
    assert!(
        !skipped_other.contains_key("unknown"),
        "unexpected unsupported op kinds: {skipped_other:?}"
    );
    assert!(
        compared >= 800,
        "expected broad parity coverage, only compared {compared}"
    );
}

/// Routing-side 119-arm coverage: uses the fixture's recorded JS `GATE_ARM_CODES`
/// (owned by `factor-pre-buy-check.js` / `analysis.factor-gates`) as the arm-code
/// oracle and checks every one of the 29 point-type policies against it
/// (Activate/Exempt refs, inert names, dormant subcodes, REGULAR_ARM_CODES).
#[test]
fn gate_policy_arm_coverage_119() {
    let loaded = load_fixture("gate_activation_matrix.json");
    let expect = &loaded.def["expect"];
    let arm_codes = expect["gate_arm_codes"].as_object().expect("gate_arm_codes object");
    let codes_map = arm_codes["gateArmCodes"].as_object().expect("gateArmCodes");
    assert_eq!(codes_map.len(), 119, "GATE_ARM_CODES keys");
    let mut subcodes: Vec<String> = Vec::new();
    for arr in codes_map.values() {
        for c in arr.as_array().expect("subcode array") {
            let s = c.as_str().expect("subcode string");
            if !subcodes.iter().any(|x| x == s) {
                subcodes.push(s.to_string());
            }
        }
    }
    assert_eq!(subcodes.len(), 120, "unique subcodes");
    // REGULAR_ARM_CODES == 全部子码 − ACTIVATION_ONLY_ARM_CODES; complement is exactly 3
    let regular_expected: Vec<String> = arm_codes["regularArmCodes"]
        .as_array()
        .expect("regularArmCodes")
        .iter()
        .filter_map(|v| v.as_str().map(|s| s.to_string()))
        .collect();
    assert_eq!(REGULAR_ARM_CODES.to_vec(), regular_expected);
    let activation_only_count = subcodes
        .iter()
        .filter(|c| !is_regular_arm_code(c))
        .count();
    assert_eq!(activation_only_count, 117);
    assert_eq!(arm_codes["activationOnlyCount"].as_u64(), Some(117));

    let mut activate_refs: Vec<String> = Vec::new();
    let mut exempt_refs: Vec<String> = Vec::new();
    for t in point_types() {
        for (dim, sink) in [
            ("factorCheckArmActivate", &mut activate_refs),
            ("factorCheckArmExempt", &mut exempt_refs),
        ] {
            if let JsVal::Array(items) = t.policy.prop(dim) {
                for v in items.iter() {
                    if let JsVal::String(s) = v {
                        sink.push(s.clone());
                    }
                }
            }
        }
    }
    let uniq = |items: &[String]| -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for s in items {
            if !out.iter().any(|x| x == s) {
                out.push(s.clone());
            }
        }
        out
    };
    let act_uniq = uniq(&activate_refs);
    let ex_uniq = uniq(&exempt_refs);
    let mut union: Vec<String> = act_uniq.clone();
    for s in &ex_uniq {
        if !union.iter().any(|x| x == s) {
            union.push(s.clone());
        }
    }
    let refs_not_subcodes: Vec<String> = union
        .iter()
        .filter(|c| !subcodes.iter().any(|x| x == *c))
        .cloned()
        .collect();
    let dormant: Vec<String> = subcodes
        .iter()
        .filter(|c| !union.iter().any(|x| x == *c))
        .cloned()
        .collect();

    let want = &expect["gate_policy_ref_counts"];
    let actual = json!({
        "activateRefCount": activate_refs.len(),
        "activateUniqueNames": act_uniq,
        "exemptRefCount": exempt_refs.len(),
        "exemptUniqueNames": ex_uniq,
        "unionUniqueCount": union.len(),
        "refsNotInGateSubcodes": refs_not_subcodes,
        "dormantGateSubcodes": dormant,
    });
    let diffs = compare_json(want, &actual, &CompareOptions::default());
    assert!(diffs.is_empty(), "gate policy refs diffs: {diffs:?}\nactual={actual}");
    // 3 inert names + 10 dormant codes documented in spec §2.6.1 / §5.2
    assert_eq!(activate_refs.len(), 214);
    assert_eq!(exempt_refs.len(), 6);
    assert_eq!(union.len(), 113);
    assert_eq!(refs_not_subcodes.len(), 3);
    assert_eq!(dormant.len(), 10);
    let mut inert_sorted = INERT_POLICY_ARM_CODES.to_vec();
    inert_sorted.sort_unstable();
    let mut got_inert_sorted = refs_not_subcodes.clone();
    got_inert_sorted.sort_unstable();
    assert_eq!(got_inert_sorted, inert_sorted);
    assert_eq!(
        dormant,
        vec![
            "quiet_hold_mcap_low", "quiet_hold_top2_concentrated", "hhr_weak_rebound_low",
            "mm_late_shape_broken", "mm_pure_pair_share", "mm_famous_heavy",
            "high_hold_machine_net_buy", "mm_early_micro_bundle_single",
            "mm_early_first_block_share_high", "high_hold_block_liquidity_heavy"
        ]
    );
    // every subcode/policy reference is reachable through our pure activation model:
    // a synthetic armed policy with that code activates only that code.
    for code in &subcodes {
        if is_regular_arm_code(code) {
            continue;
        }
        let policy = js_like_policy_activate(code);
        let a = resolve_gate_activation(&policy);
        assert!(fp_arm_blocks_code(&a, code), "synthetic armed {code}");
        assert!(!fp_arm_blocks_code(&a, "holder_trend_loss"), "synthetic armed {code} regular");
    }
    for code in INERT_POLICY_ARM_CODES {
        let policy = js_like_policy_activate(code);
        let a = resolve_gate_activation(&policy);
        assert!(!fp_arm_blocks_code(&a, code), "inert {code} must not block");
    }
}

fn js_like_policy_activate(code: &str) -> JsVal {
    JsVal::object_pairs([
        ("factorCheckArms", JsVal::str("skip")),
        (
            "factorCheckArmActivate",
            JsVal::array(vec![JsVal::str(code)]),
        ),
    ])
}
