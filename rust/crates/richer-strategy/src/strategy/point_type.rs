//! Point-type registry runtime (PT333 baseline) + override/binding/premise helpers.
//! Mirrors `point-type-router.js` (L1565-1738) and `entry-premise.js`.

use std::sync::OnceLock;

use crate::condition_evaluator::ConditionEvaluator;
use crate::js_value::FactorKeySet;

use super::constants::POINT_TYPES_BASELINE_JSON;
use super::value::{JsVal, OrderedMap};

#[derive(Debug, Clone)]
pub struct PointTypeEntry {
    pub id: String,
    pub active: bool,
    pub label: String,
    pub condition: Option<String>,
    pub policy: JsVal,
    pub premise: Option<JsVal>,
}

fn parse_registry() -> Vec<PointTypeEntry> {
    let raw: JsVal = serde_json::from_str(POINT_TYPES_BASELINE_JSON)
        .expect("embedded point_types_v1.json must parse");
    let mut out = Vec::new();
    if let JsVal::Array(items) = raw {
        for item in items.iter() {
            let id = item.prop("id").as_str().map(|s| s.to_string()).unwrap_or_default();
            let active = matches!(item.prop("active"), JsVal::Bool(true));
            let label = item.prop("label").as_str().unwrap_or("").to_string();
            let condition = match item.prop("condition") {
                JsVal::String(s) => Some(s),
                _ => None,
            };
            let policy = match item.prop("policy") {
                JsVal::Object(_) => item.prop("policy"),
                _ => JsVal::object(),
            };
            let premise = match item.prop("premise") {
                JsVal::Null | JsVal::Undefined => None,
                v => Some(v),
            };
            out.push(PointTypeEntry {
                id,
                active,
                label,
                condition,
                policy,
                premise,
            });
        }
    }
    out
}

/// Embedded PT333 registry (29 entries, registry order, `normal` last).
pub fn point_types() -> &'static [PointTypeEntry] {
    static REGISTRY: OnceLock<Vec<PointTypeEntry>> = OnceLock::new();
    REGISTRY.get_or_init(parse_registry).as_slice()
}

pub fn point_type_ids() -> Vec<String> {
    point_types().iter().map(|t| t.id.clone()).collect()
}

/// `POINT_TYPES.filter(t => t.id !== 'normal').map(t => t.id)` — 28 ids (validateLegs message).
pub fn non_normal_point_type_ids() -> Vec<String> {
    point_types()
        .iter()
        .filter(|t| t.id != "normal")
        .map(|t| t.id.clone())
        .collect()
}

// ── validatePolicyDims for buy point types ───────────────────────────────────

pub const POINT_POLICY_VALUE_DOMAIN: &[(&str, &[&str])] = &[
    ("factorCheckArms", &["cheatOnly", "skip"]),
    ("actFront", &["pass"]),
    ("cheatCheck", &["g23", "g23NoSlowGrind", "g23NoE", "skip"]),
    ("buyPoint", &["stuffingOnly", "skip"]),
    ("tpaCheck", &["active"]),
];

/// `assertPointTypesValid(factorKeys)`.
pub fn assert_point_types_valid(fa_keys: &FactorKeySet) -> Result<(), String> {
    let registry = point_types();
    assert_registry_premises_valid(registry)?;
    let evaluator = ConditionEvaluator::new();
    // JS `typeof type.active !== 'boolean'` check (structurally impossible on the
    // embedded baseline; re-read raw JSON so a hand-edited registry still fails loud).
    let raw: JsVal = serde_json::from_str(POINT_TYPES_BASELINE_JSON)
        .expect("embedded point_types_v1.json must parse");
    if let JsVal::Array(items) = raw {
        for item in items.iter() {
            if !matches!(item.prop("active"), JsVal::Bool(_)) {
                return Err(format!(
                    "[pointType] 类型 {} 缺 active 布尔字段（2026-11-25 起必填）",
                    item.prop("id").js_to_string()
                ));
            }
        }
    }
    for t in registry {
        // JS `if (type.condition == null) continue;` skips parse/premise/policy for normal.
        let Some(cond) = &t.condition else {
            continue;
        };
        let ast = evaluator
            .parse_condition(cond)
            .map_err(|e| e.message().to_string())?;
        let v = evaluator.validate_condition(&ast, fa_keys);
        if !v.valid {
            return Err(format!(
                "[pointType] 类型 {} condition 非法：{}",
                t.id,
                v.errors.join("；")
            ));
        }
        if let Some(p) = &t.premise {
            let cc = p.prop("confirmCondition");
            if matches!(cc, JsVal::String(_)) {
                let text = cc.as_str().unwrap_or("");
                let past = evaluator
                    .parse_condition(text)
                    .map_err(|e| e.message().to_string())?;
                let pv = evaluator.validate_condition(&past, fa_keys);
                if !pv.valid {
                    return Err(format!(
                        "[pointType] 类型 {} premise.confirmCondition 非法：{}",
                        t.id,
                        pv.errors.join("；")
                    ));
                }
            }
        }
        if let JsVal::Object(entries) = &t.policy {
            for (dim, value) in entries.iter() {
                if dim == "factorCheckArmExempt" || dim == "factorCheckArmActivate" {
                    let is_activate = dim == "factorCheckArmActivate";
                    let ok = match value {
                        JsVal::Array(items) => {
                            (is_activate || !items.is_empty())
                                && items.iter().all(|x| matches!(x, JsVal::String(s) if !s.is_empty()))
                        }
                        _ => false,
                    };
                    if !ok {
                        return Err(format!(
                            "[pointType] 类型 {} policy.{} {}",
                            t.id,
                            dim,
                            if is_activate {
                                "须为字符串数组（元素非空字符串；可为空数组=无显式激活臂）"
                            } else {
                                "须为非空字符串数组"
                            }
                        ));
                    }
                    continue;
                }
                let domain = match POINT_POLICY_VALUE_DOMAIN.iter().find(|(d, _)| d == dim) {
                    Some((_, dom)) => *dom,
                    None => {
                        return Err(format!(
                            "[pointType] 类型 {} policy 携带未知维度 {}",
                            t.id, dim
                        ));
                    }
                };
                let ok = matches!(value, JsVal::String(s) if domain.contains(&s.as_str()));
                if !ok {
                    return Err(format!(
                        "[pointType] 类型 {} policy.{} 非法值 \"{}\"（可用：{}）",
                        t.id,
                        dim,
                        value.js_to_string(),
                        domain.join("/")
                    ));
                }
            }
        }
    }
    if registry.last().map(|t| t.id.as_str()) != Some("normal") {
        return Err("[pointType] normal 兜底类型必须位于阶梯末位".to_string());
    }
    Ok(())
}

// ── T242 override / cardQuota / effective active / bindings ──────────────────

/// `resolvePointTypeCardQuota(cfgPointTypes)`.
pub fn resolve_point_type_card_quota(
    cfg_point_types: &JsVal,
) -> Result<Option<OrderedMap>, String> {
    if cfg_point_types.is_nullish() {
        return Ok(None);
    }
    if !cfg_point_types.is_object_like() || cfg_point_types.as_array().is_some() {
        return Err(
            "[pointType] 实验 config.pointTypes 须为对象 {active: {...}, cardQuota?: {类型 id: 比例}}"
                .to_string(),
        );
    }
    let quota = cfg_point_types.prop("cardQuota");
    if quota.is_nullish() {
        return Ok(None);
    }
    if !quota.is_object_like() || quota.as_array().is_some() {
        return Err(
            "[pointType] 实验 config.pointTypes.cardQuota 须为对象 {类型 id: 比例(0,1]}".to_string(),
        );
    }
    let ids = quota.keys();
    if ids.is_empty() {
        return Err(
            "[pointType] 实验 config.pointTypes.cardQuota 为空（无覆盖请删除该键）".to_string(),
        );
    }
    let known = point_type_ids();
    let mut out = OrderedMap::new();
    for id in ids {
        if !known.iter().any(|k| k == &id) {
            return Err(format!(
                "[pointType] 实验 config.pointTypes.cardQuota 未知类型 \"{}\"（可用：{}）",
                id,
                known.join("/")
            ));
        }
        let v = quota.prop(&id);
        let ok = matches!(v, JsVal::Number(n) if n.is_finite() && n > 0.0 && n <= 1.0);
        if !ok {
            return Err(format!(
                "[pointType] 实验 config.pointTypes.cardQuota.{} 须为 (0,1] 的数（1=全额，0.5=半额；不激活请用 active:false），实际 {}",
                id,
                v.js_json_stringify()
            ));
        }
        out.insert(id, v);
    }
    Ok(Some(out))
}

/// `resolvePointTypeOverride(cfgPointTypes)` — returns `Some(active override map)` or `None`.
pub fn resolve_point_type_override(cfg_point_types: &JsVal) -> Result<Option<OrderedMap>, String> {
    if cfg_point_types.is_nullish() {
        return Ok(None);
    }
    if !cfg_point_types.is_object_like() || cfg_point_types.as_array().is_some() {
        return Err(
            "[pointType] 实验 config.pointTypes 须为对象 {active: {类型 id: 布尔}, cardQuota?: {类型 id: 比例}}"
                .to_string(),
        );
    }
    let unknown: Vec<String> = cfg_point_types
        .keys()
        .into_iter()
        .filter(|k| k != "active" && k != "cardQuota")
        .collect();
    if !unknown.is_empty() {
        return Err(format!(
            "[pointType] 实验 config.pointTypes 携带未知键 {}（仅支持 active / cardQuota）",
            unknown.join("/")
        ));
    }
    let active = cfg_point_types.prop("active");
    if !active.js_truthy() || !active.is_object_like() || active.as_array().is_some() {
        return Err(
            "[pointType] 实验 config.pointTypes.active 须为对象 {类型 id: 布尔}".to_string(),
        );
    }
    let ids = active.keys();
    if ids.is_empty() {
        return Err(
            "[pointType] 实验 config.pointTypes.active 为空（无覆盖请删除该段）".to_string(),
        );
    }
    let known = point_type_ids();
    for id in &ids {
        if !known.iter().any(|k| k == id) {
            return Err(format!(
                "[pointType] 实验 config.pointTypes.active 未知类型 \"{}\"（可用：{}）",
                id,
                known.join("/")
            ));
        }
        let v = active.prop(id);
        if !matches!(v, JsVal::Bool(_)) {
            return Err(format!(
                "[pointType] 实验 config.pointTypes.active.{} 须为布尔，实际 {}",
                id,
                v.js_json_stringify()
            ));
        }
    }
    if matches!(active.prop("normal"), JsVal::Bool(false)) {
        return Err(
            "[pointType] normal 兜底类型不可停用——未命中任何类型的信号恒走 normal 全门语义，停用只会丢分类留痕（要停的是各类型时 normal 恒保留）"
                .to_string(),
        );
    }
    // 同段可选 cardQuota 一并校验
    resolve_point_type_card_quota(cfg_point_types)?;
    let mut out = OrderedMap::new();
    for id in ids {
        let v = active.prop(&id);
        out.insert(id, v);
    }
    Ok(Some(out))
}

/// `effectivePointTypeActive(override)` — full registry table in registry order.
pub fn effective_point_type_active(override_map: Option<&OrderedMap>) -> OrderedMap {
    let mut out = OrderedMap::new();
    for t in point_types() {
        let val = match override_map.and_then(|ov| ov.get(&t.id)) {
            Some(v) => matches!(v, JsVal::Bool(true)),
            None => t.active,
        };
        out.insert(t.id.clone(), JsVal::Bool(val));
    }
    out
}

pub fn active_lookup(active_by_id: &OrderedMap, id: &str) -> Option<bool> {
    active_by_id.get(id).map(|v| matches!(v, JsVal::Bool(true)))
}

#[derive(Debug, Clone)]
pub struct LegPointTypeBinding {
    pub index: usize,
    pub priority: JsVal,
    pub point_type: String,
}

/// `assertLegPointTypeBindings(buyLegs, moduleEnabled)`.
/// Message id list is the full 29-item registry (including `normal`, last) — unlike
/// `validateLegs`'s 28-item list.
pub fn assert_leg_point_type_bindings(
    buy_legs: &JsVal,
    module_enabled: bool,
) -> Result<Vec<LegPointTypeBinding>, String> {
    let known = point_type_ids();
    let mut bindings = Vec::new();
    let legs: &[JsVal] = match buy_legs {
        JsVal::Array(items) => items.as_slice(),
        JsVal::Null | JsVal::Undefined => &[],
        _ => &[],
    };
    for (i, leg) in legs.iter().enumerate() {
        if !leg.js_truthy() {
            continue;
        }
        let id_val = leg.prop("pointType");
        if id_val.is_nullish() {
            continue;
        }
        let id_ok = match &id_val {
            JsVal::String(s) if s != "normal" && known.iter().any(|k| k == s) => true,
            _ => false,
        };
        if !id_ok {
            let prio = leg.prop("priority");
            let prio_display = if prio.is_nullish() {
                "-".to_string()
            } else {
                prio.js_to_string()
            };
            return Err(format!(
                "[pointType] 买腿[{}]（P{}）pointType 绑定非法 {}（须为注册表内非 normal 类型 id：{}）",
                i,
                prio_display,
                id_val.js_json_stringify(),
                known.join("/")
            ));
        }
        let id = id_val.as_str().unwrap().to_string();
        if !module_enabled {
            let prio = leg.prop("priority");
            return Err(format!(
                "[pointType] 买腿 P{} 携带 pointType 绑定 {} 但策略包未启用 modules.pointType——绑定无消费点（腿↔类型绑定依赖类型路由），拒启",
                prio.js_to_string(),
                id
            ));
        }
        bindings.push(LegPointTypeBinding {
            index: i,
            priority: leg.prop("priority"),
            point_type: id,
        });
    }
    Ok(bindings)
}

// ── Entry premise (entry-premise.js) ─────────────────────────────────────────

#[derive(Debug, Clone)]
pub struct NormalizedPremise {
    pub confirm_type_id: String,
    pub timeout_ms: f64,
    pub confirm_gate: bool,
    pub confirm_condition: Option<String>,
}

const PREMISE_KEYS: &[&str] = &["confirmType", "timeoutSec"];
const PREMISE_OPTIONAL_KEYS: &[&str] = &["confirmGate", "confirmCondition"];
pub const PREMISE_MAX_TIMEOUT_SEC: f64 = 60.0;

fn is_active_by(type_: &PointTypeEntry, active_by_id: Option<&OrderedMap>) -> bool {
    match active_by_id.and_then(|m| m.get(&type_.id)) {
        Some(v) => matches!(v, JsVal::Bool(true)),
        None => type_.active,
    }
}

/// `normalizePremise(type, registry)`.
pub fn normalize_premise(
    type_: &PointTypeEntry,
    registry: &[PointTypeEntry],
) -> Result<Option<NormalizedPremise>, String> {
    let p = match &type_.premise {
        Some(p) => p,
        None => return Ok(None),
    };
    let bad = |why: String| format!("[pointType] 类型 {} premise 非法：{}", type_.id, why);
    if !p.is_plain_object() {
        return Err(bad("须为对象 {confirmType, timeoutSec}".to_string()));
    }
    let keys: Vec<String> = p.keys();
    let extra: Vec<&str> = keys
        .iter()
        .map(|s| s.as_str())
        .filter(|k| !PREMISE_KEYS.contains(k) && !PREMISE_OPTIONAL_KEYS.contains(k))
        .collect();
    let missing: Vec<&str> = PREMISE_KEYS
        .iter()
        .filter(|k| !keys.iter().any(|x| x == *k))
        .copied()
        .collect();
    if !extra.is_empty() || !missing.is_empty() {
        return Err(bad(format!(
            "键须恰为 {{{}}}（缺 {}；多 {}）",
            PREMISE_KEYS.join(", "),
            if missing.is_empty() { "无".to_string() } else { missing.join("/") },
            if extra.is_empty() { "无".to_string() } else { extra.join("/") },
        )));
    }
    if !matches!(&type_.condition, Some(c) if !c.is_empty()) {
        return Err(bad(
            "携带 premise 的类型自身须有判据（normal 兜底不可携带）".to_string(),
        ));
    }
    let confirm_type_val = p.prop("confirmType");
    let target = match &confirm_type_val {
        JsVal::String(s) => registry.iter().find(|t| &t.id == s),
        _ => None,
    };
    if target.is_none() {
        return Err(bad(format!(
            "confirmType \"{}\" 不是注册表内的类型",
            confirm_type_val.js_to_string()
        )));
    }
    let target = target.unwrap();
    if target.id == type_.id {
        return Err(bad(
            "confirmType 不能是类型自己（前提永远与触发同时成立 = 无意义）".to_string(),
        ));
    }
    if !matches!(&target.condition, Some(c) if !c.is_empty()) {
        return Err(bad(format!(
            "confirmType {} 没有判据（兜底类型不可作前提）",
            target.id
        )));
    }
    let timeout_sec = p.prop("timeoutSec");
    let timeout_num = match timeout_sec {
        JsVal::Number(n) if n.is_finite() && n > 0.0 => n,
        _ => return Err(bad("timeoutSec 须为正有限数（秒）".to_string())),
    };
    if timeout_num > PREMISE_MAX_TIMEOUT_SEC {
        return Err(bad(format!(
            "timeoutSec 不得大于 {}",
            PREMISE_MAX_TIMEOUT_SEC as i64
        )));
    }
    if keys.iter().any(|k| k == "confirmGate") && !matches!(p.prop("confirmGate"), JsVal::Bool(_))
    {
        return Err(bad("confirmGate 须为布尔（true=确认帧补门）".to_string()));
    }
    let mut confirm_condition = None;
    if keys.iter().any(|k| k == "confirmCondition") {
        let cc = p.prop("confirmCondition");
        let s = match &cc {
            JsVal::String(s) if !crate::numeric::js_trim(s).is_empty() => s.clone(),
            _ => return Err(bad("confirmCondition 须为非空字符串".to_string())),
        };
        let evaluator = ConditionEvaluator::new();
        if let Err(e) = evaluator.parse_condition(&s) {
            return Err(bad(format!("confirmCondition 语法非法：{}", e.message())));
        }
        confirm_condition = Some(s);
    }
    let confirm_gate = !matches!(p.prop("confirmGate"), JsVal::Bool(false));
    Ok(Some(NormalizedPremise {
        confirm_type_id: target.id.clone(),
        timeout_ms: timeout_num * 1000.0,
        confirm_gate,
        confirm_condition,
    }))
}

pub fn assert_registry_premises_valid(registry: &[PointTypeEntry]) -> Result<(), String> {
    for t in registry {
        normalize_premise(t, registry)?;
    }
    Ok(())
}

/// `resolveEnginePremise(registry, activeById, buyLegs)` -> `(enabled, byType ordered)`.
pub fn resolve_engine_premise(
    active_by_id: Option<&OrderedMap>,
    buy_legs: &JsVal,
) -> Result<(bool, Vec<(String, NormalizedPremise)>), String> {
    let registry = point_types();
    let mut all: Vec<(String, NormalizedPremise)> = Vec::new();
    for t in registry {
        if t.premise.is_none() || !is_active_by(t, active_by_id) {
            continue;
        }
        if let Some(p) = normalize_premise(t, registry)? {
            all.push((t.id.clone(), p));
        }
    }
    let legs: &[JsVal] = match buy_legs {
        JsVal::Array(items) => items.as_slice(),
        _ => &[],
    };
    let mut bound: Vec<(String, NormalizedPremise)> = Vec::new();
    for leg in legs {
        if !leg.js_truthy() {
            continue;
        }
        let pt = leg.prop("pointType");
        if !pt.js_truthy() {
            continue;
        }
        let pt_id = pt.js_to_string();
        if let Some((_, p)) = all.iter().find(|(id, _)| id == &pt_id) {
            if let Some(slot) = bound.iter_mut().find(|(id, _)| id == &pt_id) {
                slot.1 = p.clone();
            } else {
                bound.push((pt_id, p.clone()));
            }
        }
    }
    let enabled = !bound.is_empty();
    Ok((enabled, bound))
}

/// `resolvePremiseLegIds(buyLegs, activeById, premiseByType)`.
#[derive(Debug, Clone, Default)]
pub struct PremiseLegIds {
    pub premise_leg_ids: Vec<String>,
    pub leg_type_by_leg_id: Vec<(String, String)>,
    pub confirm_leg_ids_by_type: Vec<(String, Vec<String>)>,
}

pub fn resolve_premise_leg_ids(
    buy_legs: &JsVal,
    active_by_id: Option<&OrderedMap>,
    premise_by_type: &[(String, NormalizedPremise)],
) -> PremiseLegIds {
    let disabled = |leg: &JsVal| -> bool {
        if !leg.js_truthy() {
            return false;
        }
        let pt = leg.prop("pointType");
        if !pt.js_truthy() {
            return false;
        }
        let active = match active_by_id {
            Some(m) => m,
            None => return false,
        };
        let key = pt.js_to_string();
        if !active.contains_key(&key) {
            return false;
        }
        matches!(active.get(&key), Some(JsVal::Bool(false)))
    };
    let mut out = PremiseLegIds::default();
    for (type_id, _) in premise_by_type {
        out.confirm_leg_ids_by_type
            .push((type_id.clone(), Vec::new()));
    }
    let legs: &[JsVal] = match buy_legs {
        JsVal::Array(items) => items.as_slice(),
        _ => &[],
    };
    let filtered: Vec<&JsVal> = legs.iter().filter(|l| !disabled(l)).collect();
    for (idx, leg) in filtered.iter().enumerate() {
        let prio = leg.prop("priority");
        let prio_display = if prio.js_truthy() {
            prio.js_to_string()
        } else {
            "0".to_string()
        };
        let id = format!("buy_{}_{}", idx, prio_display);
        let pt = leg.prop("pointType");
        let pt_id = if pt.js_truthy() {
            Some(pt.js_to_string())
        } else {
            None
        };
        if let Some(pid) = &pt_id {
            if premise_by_type.iter().any(|(tid, _)| tid == pid) {
                out.premise_leg_ids.push(id.clone());
                out.leg_type_by_leg_id.push((id.clone(), pid.clone()));
            }
        }
        for (type_id, p) in premise_by_type {
            if pt_id.as_deref() == Some(p.confirm_type_id.as_str()) {
                if let Some((_, list)) = out
                    .confirm_leg_ids_by_type
                    .iter_mut()
                    .find(|(tid, _)| tid == type_id)
                {
                    list.push(id.clone());
                }
            }
        }
    }
    out
}

pub fn is_premise_fail_leg(leg: &JsVal) -> bool {
    if !leg.js_truthy() {
        return false;
    }
    let cond = leg.prop("condition");
    let text = match &cond {
        JsVal::String(s) => s.clone(),
        _ => match leg.prop("conditionText") {
            JsVal::String(s) => s,
            _ => String::new(),
        },
    };
    text.contains("entryPremiseFailed")
}
