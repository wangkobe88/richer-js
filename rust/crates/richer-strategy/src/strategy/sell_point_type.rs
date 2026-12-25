//! Sell point type registry helpers mirroring `sell-point-type-router.js`
//! (SPT8 baseline: resolve override / policy override / validatePolicyDims / effective active).

use std::sync::{Arc, OnceLock};

use crate::ast::Ast;
use crate::condition_evaluator::ConditionEvaluator;
use crate::fast_plan::{eval_plan_bool, Plan};
use crate::js_value::{FactorKeySet, FactorResults, JsValue};

use richer_core::fa_shared_constants::market_maker_buy_type_condition;

use super::constants::{SELL_POINT_TYPE_IDS, SELL_POINT_TYPE_VERSION};
use super::point_type::condition_refs;
use super::value::{JsVal, OrderedMap};

pub const STALL_QUIET_HOLD_MODES: &[&str] = &["filter", "extend"];

pub const SELL_POLICY_VALUE_DOMAIN: &[(&str, &[&str])] = &[
    ("famousHold", &["skip"]),
    ("smartHold", &["skip"]),
    ("machineHold", &["skip"]),
    ("recoveryHold", &["skip"]),
    ("stallQuietHold", &["skip"]),
    ("spikeExempt", &["skip"]),
];

pub const SELL_CHEAT_RULESET_IDS: &[&str] = &["g23", "g23NoSlowGrind", "g23NoE"];

/// Raw JS condition shape overrides for injected registries (test injection of
/// the JS "condition is a function" dynamic shapes: returns non-string / throws
/// / non-callable raw value / absent).
#[derive(Debug, Clone, PartialEq)]
pub enum SellConditionOverride {
    /// `condition = null` / `undefined` (absent → normal fallback when active).
    Absent,
    /// `condition = () => value` (returns arbitrary JS value).
    Returns(JsVal),
    /// `condition = () => { throw new Error(message) }`.
    Throws(String),
    /// `condition = <raw non-null non-callable value>` (e.g. `42`) → calling throws
    /// TypeError `type.condition is not a function`.
    NotCallable(JsVal),
}

#[derive(Debug, Clone)]
pub struct SellPointTypeEntry {
    pub id: &'static str,
    pub active: bool,
    pub label: &'static str,
    /// Expanded condition text (`null` for `normal`).
    pub condition: Option<String>,
    /// Raw JS condition shape override (`None` = use `condition`).
    pub condition_override: Option<SellConditionOverride>,
    pub policy: JsVal,
    pub note: &'static str,
    /// Raw JS `note` value override (`None` = use `note`).
    pub note_raw: Option<JsVal>,
    /// Raw JS `active` value for injected registries (`None` = use `active`).
    pub active_raw: Option<JsVal>,
}

impl SellPointTypeEntry {
    pub fn new(
        id: &'static str,
        active: bool,
        label: &'static str,
        condition: Option<String>,
        policy: JsVal,
        note: &'static str,
    ) -> Self {
        Self {
            id,
            active,
            label,
            condition,
            condition_override: None,
            policy,
            note,
            note_raw: None,
            active_raw: None,
        }
    }

    pub fn with_raw_active(mut self, raw: JsVal) -> Self {
        self.active_raw = Some(raw);
        self
    }

    pub fn with_condition_override(mut self, ov: SellConditionOverride) -> Self {
        self.condition_override = Some(ov);
        self
    }

    pub fn with_raw_note(mut self, raw: JsVal) -> Self {
        self.note_raw = Some(raw);
        self
    }
}

/// JS `type.active !== false` (registry default activation).
pub fn sell_point_type_active_default(t: &SellPointTypeEntry) -> bool {
    match &t.active_raw {
        Some(raw) => !matches!(raw, JsVal::Bool(false)),
        None => t.active,
    }
}

/// Effective condition state for classification/assertion/refs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SellConditionState<'a> {
    /// `condition == null` — normal fallback.
    Absent,
    /// Callable returning a string (condition text).
    Text(&'a str),
    /// Condition present but calling/text extraction throws (caught in
    /// classify → hit=false; propagates in assert).
    Error(&'a str),
}

/// Resolve the effective sell condition state.
pub fn sell_condition_state(entry: &SellPointTypeEntry) -> SellConditionState<'_> {
    match &entry.condition_override {
        Some(SellConditionOverride::Absent) => SellConditionState::Absent,
        Some(SellConditionOverride::Returns(JsVal::String(s))) => SellConditionState::Text(s),
        // typeof text !== 'string' → sellPointTypeConditionText returns null →
        // parseCondition(null) throws 条件表达式必须是字符串.
        Some(SellConditionOverride::Returns(_)) => {
            SellConditionState::Error("条件表达式必须是字符串")
        }
        Some(SellConditionOverride::Throws(msg)) => SellConditionState::Error(msg),
        Some(SellConditionOverride::NotCallable(_)) => {
            SellConditionState::Error("type.condition is not a function")
        }
        None => match &entry.condition {
            Some(s) => SellConditionState::Text(s),
            None => SellConditionState::Absent,
        },
    }
}

/// Effective note value when it is a string (JS `type.note`).
pub fn sell_point_type_note_str(entry: &SellPointTypeEntry) -> Option<&str> {
    match &entry.note_raw {
        Some(JsVal::String(s)) => Some(s),
        Some(_) => None,
        None => Some(entry.note),
    }
}

fn sell_point_type_note_valid(entry: &SellPointTypeEntry) -> bool {
    matches!(sell_point_type_note_str(entry), Some(s) if !s.is_empty())
}

pub fn sell_point_types() -> &'static [SellPointTypeEntry] {
    static REGISTRY: OnceLock<Vec<SellPointTypeEntry>> = OnceLock::new();
    REGISTRY.get_or_init(|| {
        let mm_buy_types = market_maker_buy_type_condition();
        let mm_buy_types = mm_buy_types.as_str();
        let no_presence = || {
            JsVal::object_pairs([
                ("famousHold", JsVal::str("skip")),
                ("smartHold", JsVal::str("skip")),
                ("machineHold", JsVal::str("skip")),
            ])
        };
        vec![
            SellPointTypeEntry {
                id: "market_maker_loss",
                active: true,
                label: "做市币止损",
                condition: Some(format!("({}) AND profitPercent <= -25", mm_buy_types)),
                policy: no_presence(),
                note: "买入点位类型=做市币（强势做市币 / 普通做市币 / 早买待确认）∧ 亏损比例 ≥25%——大户在场门（famous/聪明钱/机器）不拦（亏过 25% 大概率做市者已跑）",
                condition_override: None,
                note_raw: None,
                active_raw: Some(JsVal::Bool(true)),
            },
            SellPointTypeEntry {
                id: "mega_cap",
                active: true,
                label: "极高市值（价格已经足够高）",
                condition: Some(format!(
                    "({}) AND marketCap >= 40 AND tokenAgeAtMcap40Sec <= 180",
                    mm_buy_types
                )),
                policy: no_presence(),
                note: "≥ 40 BNB ≈ $29.8K",
                condition_override: None,
                note_raw: None,
                active_raw: Some(JsVal::Bool(true)),
            },
            SellPointTypeEntry {
                id: "ultra_cap",
                active: true,
                label: "超高市值（基本确认金狗）",
                condition: Some("marketCap >= 27".to_string()),
                policy: JsVal::object(),
                note: "27 ~ 40 BNB ≈ $20.1K ~ $29.8K",
                condition_override: None,
                note_raw: None,
                active_raw: Some(JsVal::Bool(true)),
            },
            SellPointTypeEntry {
                id: "high_cap",
                active: true,
                label: "高市值（已经大涨）",
                condition: Some("marketCap >= 13.4".to_string()),
                policy: JsVal::object(),
                note: "13.4 ~ 27 BNB ≈ $10K ~ $20.1K",
                condition_override: None,
                note_raw: None,
                active_raw: Some(JsVal::Bool(true)),
            },
            SellPointTypeEntry {
                id: "mid_cap",
                active: true,
                label: "中等市值（小涨幅）",
                condition: Some("marketCap >= 8.1".to_string()),
                policy: JsVal::object_pairs([
                    ("smartHold", JsVal::str("skip")),
                    ("machineHold", JsVal::str("skip")),
                ]),
                note: "8.1 ~ 13.4 BNB ≈ $6K ~ $10K",
                condition_override: None,
                note_raw: None,
                active_raw: Some(JsVal::Bool(true)),
            },
            SellPointTypeEntry {
                id: "low_cap",
                active: true,
                label: "低市值（尚未脱离地面）",
                condition: Some("marketCap >= 6".to_string()),
                policy: no_presence(),
                note: "6 ~ 8.1 BNB ≈ $4.5K ~ $6K",
                condition_override: None,
                note_raw: None,
                active_raw: Some(JsVal::Bool(true)),
            },
            SellPointTypeEntry {
                id: "normal",
                active: true,
                label: "地板市值（接近发行价）",
                condition: None,
                policy: no_presence(),
                note: "< 6 BNB ≈ $4.5K 以下（或市值不可得）",
                condition_override: None,
                note_raw: None,
                active_raw: Some(JsVal::Bool(true)),
            },
        ]
    })
    .as_slice()
}

pub fn sell_point_type_ids() -> Vec<String> {
    SELL_POINT_TYPE_IDS
        .iter()
        .map(|s| (*s).to_string())
        .collect()
}

/// `validatePolicyDims(dims, where)`.
pub fn validate_policy_dims(dims: &JsVal, where_: &str) -> Result<OrderedMap, String> {
    if !dims.js_truthy() || !dims.is_object_like() || dims.as_array().is_some() {
        return Err(format!(
            "[sellPointType] {} 须为对象 {{维度: 值}}，实际 {}",
            where_,
            dims.js_json_stringify()
        ));
    }
    let mut out = OrderedMap::new();
    for dim in dims.keys() {
        let v = dims.prop(&dim);
        if dim == "activityHold" {
            if matches!(&v, JsVal::String(s) if s == "skip") {
                out.insert(dim, JsVal::str("skip"));
                continue;
            }
            let ok = v.js_truthy()
                && v.is_object_like()
                && v.as_array().is_none()
                && v.keys()
                    .iter()
                    .all(|k| k == "minActBnb30s" || k == "maxLossPct")
                && {
                    let min = v.prop("minActBnb30s");
                    if matches!(min, JsVal::Undefined) {
                        true
                    } else {
                        matches!(min, JsVal::Number(n) if n.is_finite() && n > 0.0)
                    }
                }
                && {
                    let max = v.prop("maxLossPct");
                    if matches!(max, JsVal::Undefined) {
                        true
                    } else {
                        matches!(max, JsVal::Number(n) if n.is_finite() && n > 0.0 && n < 100.0)
                    }
                };
            if !ok {
                return Err(format!(
                    "[sellPointType] {}.activityHold 非法：须为 {{minActBnb30s>0?, maxLossPct>0且<100?}} 或 'skip'，实际 {}",
                    where_,
                    v.js_json_stringify()
                ));
            }
            let mut o = Vec::new();
            let min = v.prop("minActBnb30s");
            if !matches!(min, JsVal::Undefined) {
                o.push(("minActBnb30s".to_string(), min));
            }
            let max = v.prop("maxLossPct");
            if !matches!(max, JsVal::Undefined) {
                o.push(("maxLossPct".to_string(), max));
            }
            out.insert(dim, JsVal::object_from(o));
            continue;
        }
        if dim == "stallQuietHold" {
            if matches!(&v, JsVal::String(s) if s == "skip") {
                out.insert(dim, JsVal::str("skip"));
                continue;
            }
            if !v.js_truthy() || !v.is_object_like() || v.as_array().is_some() {
                return Err(format!(
                    "[sellPointType] {}.stallQuietHold 非法：须为 {{lowActBnb30s?, maxDrawdownPct?, mode?, extendIdleSec?}} 或 'skip'，实际 {}",
                    where_,
                    v.js_json_stringify()
                ));
            }
            let mut o = OrderedMap::new();
            for k in v.keys() {
                let val = v.prop(&k);
                let is_num = matches!(val, JsVal::Number(n) if n.is_finite());
                match k.as_str() {
                    "lowActBnb30s" | "maxDrawdownPct" => {
                        let ok = match val {
                            JsVal::Number(n) if n.is_finite() && n >= 0.0 => true,
                            _ => false,
                        };
                        if !ok {
                            return Err(format!(
                                "[sellPointType] {}.stallQuietHold.{} 非法值 {}（须有限数 ≥0）",
                                where_,
                                k,
                                val.js_json_stringify()
                            ));
                        }
                    }
                    "extendIdleSec" => {
                        let ok = match val {
                            JsVal::Number(n) if n.is_finite() && n > 0.0 => true,
                            _ => false,
                        };
                        if !ok {
                            return Err(format!(
                                "[sellPointType] {}.stallQuietHold.extendIdleSec 非法值 {}（须有限数 >0）",
                                where_,
                                val.js_json_stringify()
                            ));
                        }
                    }
                    "mode" => {
                        let ok = matches!(&val, JsVal::String(s) if STALL_QUIET_HOLD_MODES.contains(&s.as_str()));
                        if !ok {
                            return Err(format!(
                                "[sellPointType] {}.stallQuietHold.mode 非法值 \"{}\"（可用：{}）",
                                where_,
                                val.js_to_string(),
                                STALL_QUIET_HOLD_MODES.join("/")
                            ));
                        }
                    }
                    _ => {
                        return Err(format!(
                            "[sellPointType] {}.stallQuietHold 携带未知键 \"{}\"（仅支持 lowActBnb30s/maxDrawdownPct/mode/extendIdleSec）",
                            where_, k
                        ));
                    }
                }
                let _ = is_num;
                o.insert(k, val);
            }
            out.insert(dim, o.into_js_val());
            continue;
        }
        let domain = match SELL_POLICY_VALUE_DOMAIN.iter().find(|(d, _)| *d == dim) {
            Some((_, d)) => *d,
            None => {
                return Err(format!(
                    "[sellPointType] {} 携带未知维度 {}",
                    where_, dim
                ));
            }
        };
        let mut available: Vec<&str> = domain.to_vec();
        available.push("active");
        let ok = matches!(&v, JsVal::String(s) if available.contains(&s.as_str()));
        if !ok {
            return Err(format!(
                "[sellPointType] {}.{} 非法值 \"{}\"（可用：{}）",
                where_,
                dim,
                v.js_to_string(),
                available.join("/")
            ));
        }
        out.insert(dim, v);
    }
    Ok(out)
}

/// `resolveSellPointTypeOverride(cfgSellPointTypes)`.
pub fn resolve_sell_point_type_override(
    cfg_sell: &JsVal,
) -> Result<Option<OrderedMap>, String> {
    if cfg_sell.is_nullish() {
        return Ok(None);
    }
    if !cfg_sell.is_object_like() || cfg_sell.as_array().is_some() {
        return Err(
            "[sellPointType] 实验 config.sellPointTypes 须为对象 {active: {类型 id: 布尔}, policy: {类型 id 或 *: {维度: 值}}}"
                .to_string(),
        );
    }
    let unknown: Vec<String> = cfg_sell
        .keys()
        .into_iter()
        .filter(|k| k != "active" && k != "policy")
        .collect();
    if !unknown.is_empty() {
        return Err(format!(
            "[sellPointType] 实验 config.sellPointTypes 携带未知键 {}（仅支持 active/policy）",
            unknown.join("/")
        ));
    }
    let has_policy = !cfg_sell.prop("policy").is_nullish();
    let active = cfg_sell.prop("active");
    if active.is_nullish() {
        if !has_policy {
            return Err(
                "[sellPointType] 实验 config.sellPointTypes 为空（无覆盖请删除该段）".to_string(),
            );
        }
        return Ok(None);
    }
    if !active.js_truthy() || !active.is_object_like() || active.as_array().is_some() {
        return Err(
            "[sellPointType] 实验 config.sellPointTypes.active 须为对象 {类型 id: 布尔}".to_string(),
        );
    }
    let ids = active.keys();
    if ids.is_empty() {
        if !has_policy {
            return Err(
                "[sellPointType] 实验 config.sellPointTypes.active 为空（无覆盖请删除该段）"
                    .to_string(),
            );
        }
        return Ok(None);
    }
    let known = sell_point_type_ids();
    for id in &ids {
        if !known.iter().any(|k| k == id) {
            return Err(format!(
                "[sellPointType] 实验 config.sellPointTypes.active 未知类型 \"{}\"（可用：{}）",
                id,
                known.join("/")
            ));
        }
        let v = active.prop(id);
        if !matches!(v, JsVal::Bool(_)) {
            return Err(format!(
                "[sellPointType] 实验 config.sellPointTypes.active.{} 须为布尔，实际 {}",
                id,
                v.js_json_stringify()
            ));
        }
    }
    if matches!(active.prop("normal"), JsVal::Bool(false)) {
        return Err(
            "[sellPointType] normal 兜底类型不可停用——未命中任何类型的卖出信号恒走 normal，停用只会丢分类留痕（要停的是各类型时 normal 恒保留）"
                .to_string(),
        );
    }
    let mut out = OrderedMap::new();
    for id in ids {
        let v = active.prop(&id);
        out.insert(id, v);
    }
    Ok(Some(out))
}

/// `resolveSellPointTypePolicyOverride(cfgPolicy)`.
pub fn resolve_sell_point_type_policy_override(
    cfg_policy: &JsVal,
) -> Result<Option<OrderedMap>, String> {
    if cfg_policy.is_nullish() {
        return Ok(None);
    }
    if !cfg_policy.is_object_like() || cfg_policy.as_array().is_some() {
        return Err(
            "[sellPointType] 实验 config.sellPointTypes.policy 须为对象 {类型 id 或 *: {维度: 值}}"
                .to_string(),
        );
    }
    if cfg_policy.keys().is_empty() {
        return Err(
            "[sellPointType] 实验 config.sellPointTypes.policy 为空（无覆盖请删除该键）".to_string(),
        );
    }
    let known = sell_point_type_ids();
    let mut out = OrderedMap::new();
    for (id, dims) in cfg_policy.own_entries() {
        if id != "*" && !known.iter().any(|k| k == &id) {
            return Err(format!(
                "[sellPointType] 实验 config.sellPointTypes.policy 未知类型或通配 \"{}\"（可用：*/{}）",
                id,
                known.join("/")
            ));
        }
        let clean = validate_policy_dims(&dims, &format!("实验 config.sellPointTypes.policy.{}", id))?;
        if clean.entries().is_empty() {
            return Err(format!(
                "[sellPointType] 实验 config.sellPointTypes.policy.{} 为空对象（无覆盖请删除该键）",
                id
            ));
        }
        out.insert(id, clean.into_js_val());
    }
    Ok(Some(out))
}

/// `effectiveSellPointTypeActive(override)`.
pub fn effective_sell_point_type_active(override_map: Option<&OrderedMap>) -> OrderedMap {
    let mut out = OrderedMap::new();
    for t in sell_point_types() {
        let val = match override_map.and_then(|ov| ov.get(t.id)) {
            Some(v) => matches!(v, JsVal::Bool(true)),
            None => sell_point_type_active_default(t),
        };
        out.insert(t.id.to_string(), JsVal::Bool(val));
    }
    out
}

// ── JS object-spread helpers (exact `{...a, ...b}` semantics, B7) ───────────

fn upsert_entry(entries: &mut Vec<(String, JsVal)>, key: String, value: JsVal) {
    if let Some(slot) = entries.iter_mut().find(|(k, _)| *k == key) {
        slot.1 = value;
    } else {
        entries.push((key, value));
    }
}

fn js_array_index(key: &str) -> Option<u32> {
    if key.is_empty() || key.len() > 10 {
        return None;
    }
    if !key.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if key.len() > 1 && key.starts_with('0') {
        return None;
    }
    match key.parse::<u64>() {
        Ok(n) if n < 4_294_967_295 => Some(n as u32),
        _ => None,
    }
}

/// JS `Object.keys` enumeration order: array-index keys ascending, then other
/// string keys in insertion order.
fn normalize_prop_order(entries: Vec<(String, JsVal)>) -> Vec<(String, JsVal)> {
    let mut indices: Vec<(u32, String, JsVal)> = Vec::new();
    let mut others: Vec<(String, JsVal)> = Vec::new();
    for (k, v) in entries {
        match js_array_index(&k) {
            Some(i) => indices.push((i, k, v)),
            None => others.push((k, v)),
        }
    }
    indices.sort_by_key(|(i, _, _)| *i);
    let mut out: Vec<(String, JsVal)> = indices
        .into_iter()
        .map(|(_, k, v)| (k, v))
        .collect();
    out.extend(others);
    out
}

/// Spread own enumerable properties of `v` into `entries` (assignment to an
/// existing key updates in place, like JS object spread).
fn js_spread_into(entries: &mut Vec<(String, JsVal)>, v: &JsVal) {
    match v {
        JsVal::Undefined | JsVal::Null | JsVal::Bool(_) | JsVal::Number(_) => {}
        JsVal::String(s) => {
            for (i, unit) in s.encode_utf16().enumerate() {
                // DIV-M3-002 (accepted-lead): JS spread of a non-BMP string yields
                // lone UTF-16 surrogate strings per code unit; Rust UTF-8 String
                // cannot represent lone surrogates and uses U+FFFD lossy replacement.
                let ch = String::from_utf16_lossy(&[unit]);
                upsert_entry(entries, i.to_string(), JsVal::String(ch));
            }
        }
        JsVal::Array(items) => {
            for (i, item) in items.iter().enumerate() {
                upsert_entry(entries, i.to_string(), item.clone());
            }
        }
        JsVal::Object(obj) => {
            for (k, val) in obj.iter() {
                upsert_entry(entries, k.to_string(), val.clone());
            }
        }
    }
}

fn js_spread_object(parts: &[&JsVal]) -> JsVal {
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    for p in parts {
        js_spread_into(&mut entries, p);
    }
    JsVal::object_from(normalize_prop_order(entries))
}

/// `effectiveSellPointTypePolicy(type, policyById)`:
/// `{...type.policy, ...(star || {}), ...(own || {})}` (no override → registry
/// policy reference; object dimensions are replaced whole, not deep-merged).
pub fn effective_sell_point_type_policy(
    type_: &SellPointTypeEntry,
    policy_by_id: Option<&OrderedMap>,
) -> JsVal {
    let star_v = policy_by_id.and_then(|m| m.get("*"));
    let own_v = policy_by_id.and_then(|m| {
        if m.contains_key(type_.id) {
            m.get(type_.id)
        } else {
            None
        }
    });
    let star_truthy = star_v.map(|v| v.js_truthy()).unwrap_or(false);
    let own_truthy = own_v.map(|v| v.js_truthy()).unwrap_or(false);
    if !star_truthy && !own_truthy {
        return type_.policy.clone();
    }
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    js_spread_into(&mut entries, &type_.policy);
    if star_truthy {
        if let Some(sv) = star_v {
            js_spread_into(&mut entries, sv);
        }
    }
    if own_truthy {
        if let Some(ov) = own_v {
            js_spread_into(&mut entries, ov);
        }
    }
    JsVal::object_from(normalize_prop_order(entries))
}

/// `effectivePolicyObject(policy, dim, defaults)` (exported API, B7):
/// `undefined/null` → defaults clone (or `null` when defaults falsy);
/// `'skip'` → `'skip'`; otherwise `{...defaults, ...v}` / `{...v}` with exact
/// JS spread semantics (string code units, array indices, numbers/booleans no-op).
pub fn effective_policy_object(policy: &JsVal, dim: &str, defaults: &JsVal) -> JsVal {
    let v = if policy.js_truthy() {
        policy.prop(dim)
    } else {
        JsVal::Undefined
    };
    if v.is_nullish() {
        return if defaults.js_truthy() {
            js_spread_object(&[defaults])
        } else {
            JsVal::Null
        };
    }
    if matches!(&v, JsVal::String(s) if s == "skip") {
        return JsVal::str("skip");
    }
    if defaults.js_truthy() {
        js_spread_object(&[defaults, &v])
    } else {
        js_spread_object(&[&v])
    }
}

// ── Condition text / refs / runtime / classification ────────────────────────

/// `sellPointTypeConditionText(type)` — expanded condition text (`None` = null).
pub fn sell_point_type_condition_text(entry: &SellPointTypeEntry) -> Option<&str> {
    match sell_condition_state(entry) {
        SellConditionState::Text(text) => Some(text),
        SellConditionState::Absent | SellConditionState::Error(_) => None,
    }
}

/// `sellPointTypeConditionText(type)` with JS error/null propagation:
/// - `type == null/undefined` or `condition == null` → `Ok(None)`
/// - callable returning non-string → `Ok(None)`
/// - callable throwing / non-callable → `Err(message)`
pub fn sell_point_type_condition_text_checked(
    entry: Option<&SellPointTypeEntry>,
) -> Result<Option<&str>, &str> {
    let Some(entry) = entry else {
        return Ok(None);
    };
    match &entry.condition_override {
        Some(SellConditionOverride::Absent) => Ok(None),
        Some(SellConditionOverride::Returns(v)) => Ok(v.as_str()),
        Some(SellConditionOverride::Throws(msg)) => Err(msg.as_str()),
        Some(SellConditionOverride::NotCallable(_)) => Err("type.condition is not a function"),
        None => Ok(entry.condition.as_deref()),
    }
}

/// `_refsOf(type)` on the expanded condition text.
pub fn sell_point_type_refs(entry: &SellPointTypeEntry) -> Vec<String> {
    match sell_condition_state(entry) {
        SellConditionState::Text(text) => condition_refs(text),
        SellConditionState::Absent | SellConditionState::Error(_) => Vec::new(),
    }
}

/// `assertSellPointTypesValid(factorKeys)` — production wrapper.
pub fn assert_sell_point_types_valid(fa_keys: &FactorKeySet) -> Result<(), String> {
    assert_sell_point_types_valid_for(sell_point_types(), fa_keys)
}

/// Injectable-registry `assertSellPointTypesValid` (per-type order:
/// active → note → policy → condition; then `normal` must be last).
pub fn assert_sell_point_types_valid_for(
    entries: &[SellPointTypeEntry],
    fa_keys: &FactorKeySet,
) -> Result<(), String> {
    let evaluator = ConditionEvaluator::new();
    for t in entries {
        if let Some(raw) = &t.active_raw {
            if !matches!(raw, JsVal::Bool(_)) {
                return Err(format!(
                    "[sellPointType] 类型 {} 缺 active 布尔字段",
                    t.id
                ));
            }
        }
        if !sell_point_type_note_valid(t) {
            return Err(format!(
                "[sellPointType] 类型 {} 缺 note（美元备注——用户裁定「备注中补充美元市值」）",
                t.id
            ));
        }
        validate_policy_dims(&t.policy, &format!("类型 {} policy", t.id))?;
        let cond: &str = match sell_condition_state(t) {
            SellConditionState::Absent => continue,
            SellConditionState::Text(s) => s,
            SellConditionState::Error(msg) => return Err(msg.to_string()),
        };
        let ast = evaluator
            .parse_condition(cond)
            .map_err(|e| e.message().to_string())?;
        let v = evaluator.validate_condition(&ast, fa_keys);
        if !v.valid {
            return Err(format!(
                "[sellPointType] 类型 {} condition 非法：{}",
                t.id,
                v.errors.join("；")
            ));
        }
    }
    if entries.last().map(|t| t.id) != Some("normal") {
        return Err("[sellPointType] normal 兜底类型必须位于阶梯末位".to_string());
    }
    Ok(())
}

/// Derived per-entry runtime data (no second registry).
#[derive(Debug)]
pub struct CompiledSellPointType {
    pub ast: Option<Arc<Ast>>,
    pub parse_error: Option<String>,
    pub refs: Vec<String>,
    plan: Option<Plan>,
}

/// Runtime view derived from `&[SellPointTypeEntry]` (production: `sell_point_types()`).
pub struct SellPointTypeRuntime<'a> {
    entries: &'a [SellPointTypeEntry],
    compiled: Vec<CompiledSellPointType>,
}

impl<'a> SellPointTypeRuntime<'a> {
    pub fn from_entries(entries: &'a [SellPointTypeEntry]) -> Self {
        let evaluator = ConditionEvaluator::new();
        let mut compiled = Vec::with_capacity(entries.len());
        for t in entries {
            match sell_condition_state(t) {
                SellConditionState::Absent => compiled.push(CompiledSellPointType {
                    ast: None,
                    parse_error: None,
                    refs: Vec::new(),
                    plan: None,
                }),
                SellConditionState::Error(msg) => compiled.push(CompiledSellPointType {
                    ast: None,
                    parse_error: Some(msg.to_string()),
                    refs: Vec::new(),
                    plan: None,
                }),
                SellConditionState::Text(text) => {
                    let refs = condition_refs(text);
                    match evaluator.parse_condition(text) {
                        Ok(ast) => {
                            let plan = Plan::compile(ast.as_ref());
                            compiled.push(CompiledSellPointType {
                                ast: Some(ast),
                                parse_error: None,
                                refs,
                                plan: Some(plan),
                            });
                        }
                        Err(e) => compiled.push(CompiledSellPointType {
                            ast: None,
                            parse_error: Some(e.message().to_string()),
                            refs,
                            plan: None,
                        }),
                    }
                }
            }
        }
        Self { entries, compiled }
    }

    pub fn entries(&self) -> &'a [SellPointTypeEntry] {
        self.entries
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn condition_text(&self, idx: usize) -> Option<&str> {
        self.entries
            .get(idx)
            .and_then(sell_point_type_condition_text)
    }

    pub fn refs(&self, idx: usize) -> &[String] {
        self.compiled
            .get(idx)
            .map(|c| c.refs.as_slice())
            .unwrap_or(&[])
    }

    pub fn parse_error(&self, idx: usize) -> Option<&str> {
        self.compiled
            .get(idx)
            .and_then(|c| c.parse_error.as_deref())
    }
}

pub fn sell_point_type_runtime() -> &'static SellPointTypeRuntime<'static> {
    static RUNTIME: OnceLock<SellPointTypeRuntime<'static>> = OnceLock::new();
    RUNTIME.get_or_init(|| SellPointTypeRuntime::from_entries(sell_point_types()))
}

/// Classification result (`classifySellPointType` return object, key order
/// `type,label,policy,version,snapshot,note`).
#[derive(Debug, Clone, PartialEq)]
pub struct SellPointTypeInfo {
    pub type_id: String,
    pub label: String,
    pub policy: JsVal,
    pub version: &'static str,
    pub snapshot: Vec<(String, JsValue)>,
    pub note: String,
}

impl SellPointTypeInfo {
    pub fn type_name(&self) -> &str {
        &self.type_id
    }

    pub fn to_js_val(&self) -> JsVal {
        let snap: Vec<(String, JsVal)> = self
            .snapshot
            .iter()
            .map(|(k, v)| (k.clone(), JsVal::from_js_value(v)))
            .collect();
        JsVal::object_pairs([
            ("type", JsVal::str(self.type_id.clone())),
            ("label", JsVal::str(self.label.clone())),
            ("policy", self.policy.clone()),
            ("version", JsVal::str(self.version)),
            ("snapshot", JsVal::object_from(snap)),
            ("note", JsVal::str(self.note.clone())),
        ])
    }

    pub fn to_fixture_json(&self) -> serde_json::Value {
        let mut snap = serde_json::Map::new();
        for (k, v) in &self.snapshot {
            snap.insert(k.clone(), v.to_fixture_json());
        }
        let mut out = serde_json::Map::new();
        out.insert("type".into(), serde_json::Value::String(self.type_id.clone()));
        out.insert("label".into(), serde_json::Value::String(self.label.clone()));
        out.insert("policy".into(), self.policy.to_fixture_json());
        out.insert(
            "version".into(),
            serde_json::Value::String(self.version.to_string()),
        );
        out.insert("snapshot".into(), serde_json::Value::Object(snap));
        out.insert("note".into(), serde_json::Value::String(self.note.clone()));
        serde_json::Value::Object(out)
    }
}

impl serde::Serialize for SellPointTypeInfo {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.to_fixture_json().serialize(serializer)
    }
}

fn factor_results_truthy(f: &FactorResults) -> bool {
    match f {
        FactorResults::Object(_) | FactorResults::Map(_) => true,
        FactorResults::Null | FactorResults::Undefined => false,
        FactorResults::Other(v) => crate::js_value::js_truthy(v),
    }
}

fn sell_snapshot_value<'a>(factors: &'a FactorResults, key: &str) -> Option<&'a JsValue> {
    match factors {
        FactorResults::Object(obj) => obj.get_str(key),
        FactorResults::Map(_) => None,
        FactorResults::Null | FactorResults::Undefined => None,
        FactorResults::Other(_) => None,
    }
}

/// `classifySellPointType(factorResults, opts = {})`.
pub fn classify_sell_point_type(
    factors: &FactorResults,
    active_by_id: Option<&OrderedMap>,
    policy_by_id: Option<&OrderedMap>,
) -> Option<SellPointTypeInfo> {
    classify_sell_point_type_with(
        factors,
        active_by_id,
        policy_by_id,
        sell_point_type_runtime(),
    )
}

/// Injectable-runtime `classifySellPointType`.
pub fn classify_sell_point_type_with(
    factors: &FactorResults,
    active_by_id: Option<&OrderedMap>,
    policy_by_id: Option<&OrderedMap>,
    runtime: &SellPointTypeRuntime<'_>,
) -> Option<SellPointTypeInfo> {
    // JS `const f = factorResults || {}` (null/undefined/false/0/''/NaN → empty object).
    let empty_holder;
    let f: &FactorResults = if factor_results_truthy(factors) {
        factors
    } else {
        empty_holder = FactorResults::empty_object();
        &empty_holder
    };
    for (idx, entry) in runtime.entries.iter().enumerate() {
        let active = match active_by_id.and_then(|m| m.get(entry.id)) {
            Some(v) => matches!(v, JsVal::Bool(true)),
            None => sell_point_type_active_default(entry),
        };
        if !active {
            continue;
        }
        let mut hit = true;
        let state = sell_condition_state(entry);
        if !matches!(state, SellConditionState::Absent) {
            hit = match runtime.compiled.get(idx) {
                Some(comp) => match (&comp.ast, &comp.plan) {
                    (Some(_), Some(plan)) => matches!(eval_plan_bool(plan, f), Ok(true)),
                    _ => false,
                },
                None => false,
            };
        }
        if hit {
            let mut snapshot = Vec::new();
            if let Some(comp) = runtime.compiled.get(idx) {
                for k in &comp.refs {
                    if let Some(v) = sell_snapshot_value(f, k) {
                        snapshot.push((k.clone(), v.clone()));
                    }
                }
            }
            let note = sell_point_type_note_str(entry)
                .map(|s| s.to_string())
                .unwrap_or_else(|| entry.note.to_string());
            return Some(SellPointTypeInfo {
                type_id: entry.id.to_string(),
                label: entry.label.to_string(),
                policy: effective_sell_point_type_policy(entry, policy_by_id),
                version: SELL_POINT_TYPE_VERSION,
                snapshot,
                note,
            });
        }
    }
    None
}
