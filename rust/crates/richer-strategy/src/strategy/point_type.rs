//! Point-type registry runtime (PT333 baseline) + override/binding/premise helpers.
//! Mirrors `point-type-router.js` (L1565-1738) and `entry-premise.js`.

use std::borrow::Cow;
use std::sync::{Arc, OnceLock};

use richer_core::wallet_profile::PREMISE_FAIL_FACTOR;

use crate::ast::Ast;
use crate::condition_evaluator::ConditionEvaluator;
use crate::fast_plan::{eval_plan_bool, Plan};
use crate::js_value::{FactorKeySet, FactorResults, JsValue};
use crate::numeric::js_number_to_string;

use super::constants::{POINT_TYPE_VERSION, POINT_TYPES_BASELINE_JSON};
use super::value::{JsVal, OrderedMap};

#[derive(Debug, Clone)]
pub struct PointTypeEntry {
    pub id: String,
    /// Canonical boolean active flag (registry default). When `active_raw` is
    /// `Some(_)`, that raw JS value is authoritative (test injection of a
    /// non-boolean `active` for `assertPointTypesValid` parity).
    pub active: bool,
    pub label: String,
    pub condition: Option<String>,
    /// 拆分后的 v2 点位判据（可引用 `tokenType == "类别"`；实验启用 tokenLifecycle 时生效）。
    pub condition_v2: Option<String>,
    /// Raw JS `condition` value override for injected registries (`None` = use `condition`).
    pub condition_raw: Option<JsVal>,
    pub policy: JsVal,
    pub premise: Option<JsVal>,
    /// Raw JS `active` value for injected registries (`None` = use `active`).
    pub active_raw: Option<JsVal>,
}

impl PointTypeEntry {
    pub fn new(
        id: impl Into<String>,
        active: bool,
        label: impl Into<String>,
        condition: Option<String>,
        policy: JsVal,
        premise: Option<JsVal>,
    ) -> Self {
        Self {
            id: id.into(),
            active,
            label: label.into(),
            condition,
            condition_v2: None,
            condition_raw: None,
            policy,
            premise,
            active_raw: None,
        }
    }

    /// Inject a raw JS `active` value (for negative/assert-parity tests).
    pub fn with_raw_active(mut self, raw: JsVal) -> Self {
        self.active_raw = Some(raw);
        self
    }

    /// Inject a raw JS `condition` value (non-string / null mutations).
    pub fn with_raw_condition(mut self, raw: JsVal) -> Self {
        self.condition_raw = Some(raw);
        self
    }
}

/// JS `type.active !== false` (registry default activation).
pub fn point_type_active_default(t: &PointTypeEntry) -> bool {
    match &t.active_raw {
        Some(raw) => !matches!(raw, JsVal::Bool(false)),
        None => t.active,
    }
}

/// Effective condition field state (`type.condition` JS semantics).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConditionState<'a> {
    /// `condition == null` (absent / null / undefined) — `normal` fallback.
    Absent,
    /// String condition text.
    Text(&'a str),
    /// Present but not a string (parseCondition throws `条件表达式必须是字符串`).
    Error(&'a str),
}

/// Resolve `type.condition` (raw override wins when present).
pub fn point_condition_state(entry: &PointTypeEntry) -> ConditionState<'_> {
    if let Some(raw) = &entry.condition_raw {
        return match raw {
            JsVal::String(s) => ConditionState::Text(s),
            JsVal::Null | JsVal::Undefined => ConditionState::Absent,
            _ => ConditionState::Error("条件表达式必须是字符串"),
        };
    }
    match &entry.condition {
        Some(s) => ConditionState::Text(s),
        None => ConditionState::Absent,
    }
}

/// Parse the embedded point-type registry JSON text (fail-loud on malformed
/// JSON/shape; per-entry field values are kept raw so `assertPointTypesValid`
/// can report exact JS errors, e.g. non-boolean `active`).
pub fn parse_point_types_registry(text: &str) -> Result<Vec<PointTypeEntry>, String> {
    let raw: JsVal = serde_json::from_str::<JsVal>(text)
        .map_err(|e| format!("point_types_v1.json JSON 解析失败: {e}"))?;
    let JsVal::Array(items) = raw else {
        return Err("point_types_v1.json 顶层须为数组".to_string());
    };
    let mut out = Vec::with_capacity(items.len());
    for (idx, item) in items.iter().enumerate() {
        if !item.is_plain_object() {
            return Err(format!("point_types_v1.json 条目[{idx}] 须为对象"));
        }
        let id_val = item.prop("id");
        let Some(id) = id_val.as_str() else {
            return Err(format!("point_types_v1.json 条目[{idx}] id 须为字符串"));
        };
        let label_val = item.prop("label");
        let Some(label) = label_val.as_str() else {
            return Err(format!("point_types_v1.json 条目 {id} label 须为字符串"));
        };
        let active_val = item.prop("active");
        let active = matches!(&active_val, JsVal::Bool(true));
        let (condition, condition_raw) = match item.prop("condition") {
            JsVal::String(s) => (Some(s), None),
            JsVal::Null | JsVal::Undefined => (None, None),
            other => (None, Some(other)),
        };
        let condition_v2 = match item.prop("conditionV2") {
            JsVal::String(s) => Some(s),
            JsVal::Null | JsVal::Undefined => None,
            _ => {
                return Err(format!(
                    "point_types_v1.json 条目 {id} conditionV2 须为字符串或 null"
                ))
            }
        };
        let policy_val = item.prop("policy");
        let policy = match &policy_val {
            JsVal::Object(_) => policy_val,
            _ => return Err(format!("point_types_v1.json 条目 {id} policy 须为对象")),
        };
        let premise = match item.prop("premise") {
            JsVal::Null | JsVal::Undefined => None,
            v => Some(v),
        };
        out.push(PointTypeEntry {
            id: id.to_string(),
            active,
            label: label.to_string(),
            condition,
            condition_v2,
            condition_raw,
            policy,
            premise,
            active_raw: Some(active_val),
        });
    }
    Ok(out)
}

fn parse_registry() -> Vec<PointTypeEntry> {
    match parse_point_types_registry(POINT_TYPES_BASELINE_JSON) {
        Ok(v) => v,
        Err(msg) => {
            // Embedded const must be valid; fail loud instead of silently
            // returning an empty registry (production redline forbids panic/expect).
            eprintln!("[fatal] {msg}");
            std::process::abort();
        }
    }
}

/// Embedded PT333 registry (29 entries, registry order, `normal` last).
pub fn point_types() -> &'static [PointTypeEntry] {
    static REGISTRY: OnceLock<Vec<PointTypeEntry>> = OnceLock::new();
    REGISTRY.get_or_init(parse_registry).as_slice()
}

pub fn point_type_ids() -> Vec<String> {
    point_type_ids_for(point_types())
}

/// Injectable-registry form of `point_type_ids`.
pub fn point_type_ids_for(registry: &[PointTypeEntry]) -> Vec<String> {
    registry.iter().map(|t| t.id.clone()).collect()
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

/// `assertPointTypesValid(factorKeys)` — production wrapper over the embedded registry.
///
/// JS check order (Lead Q12/B3): `assertRegistryPremisesValid` first, then per type
/// (including `normal`) in registry order: `active` boolean → `condition` parse/validate →
/// `premise.confirmCondition` → `policy` dims; finally `normal` must be last.
pub fn assert_point_types_valid(fa_keys: &FactorKeySet) -> Result<(), String> {
    assert_point_types_valid_for(point_types(), fa_keys)
}

/// Injectable-registry form of `assertPointTypesValid`.
pub fn assert_point_types_valid_for(
    entries: &[PointTypeEntry],
    fa_keys: &FactorKeySet,
) -> Result<(), String> {
    assert_registry_premises_valid(entries)?;
    let evaluator = ConditionEvaluator::new();
    for t in entries {
        if let Some(raw) = &t.active_raw {
            if !matches!(raw, JsVal::Bool(_)) {
                return Err(format!(
                    "[pointType] 类型 {} 缺 active 布尔字段（2026-11-25 起必填）",
                    t.id
                ));
            }
        }
        // JS `if (type.condition == null) continue;` skips parse/premise/policy for normal.
        let cond: &str = match point_condition_state(t) {
            ConditionState::Absent => continue,
            ConditionState::Text(s) => s,
            ConditionState::Error(msg) => return Err(msg.to_string()),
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
        // v2 拆分判据允许 tokenType 字符串上下文（仅实验启用 tokenLifecycle 时求值）。
        if let Some(cond_v2) = &t.condition_v2 {
            let ast_v2 = evaluator
                .parse_condition(cond_v2)
                .map_err(|e| e.message().to_string())?;
            let mut v2_keys = fa_keys.clone();
            v2_keys.insert_str("tokenType");
            let vv = evaluator.validate_condition(&ast_v2, &v2_keys);
            if !vv.valid {
                return Err(format!(
                    "[pointType] 类型 {} conditionV2 非法：{}",
                    t.id,
                    vv.errors.join("；")
                ));
            }
        }
        if let Some(p) = &t.premise {
            let cc = p.prop("confirmCondition");
            if let JsVal::String(text) = &cc {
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
        if matches!(&t.policy, JsVal::Null | JsVal::Undefined) {
            return Err("Cannot convert undefined or null to object".to_string());
        }
        for dim in t.policy.keys() {
            let value = t.policy.prop(&dim);
            if dim == "factorCheckArmExempt" || dim == "factorCheckArmActivate" {
                let is_activate = dim == "factorCheckArmActivate";
                let ok = match &value {
                    JsVal::Array(items) => {
                        (is_activate || !items.is_empty())
                            && items
                                .iter()
                                .all(|x| matches!(x, JsVal::String(s) if !s.is_empty()))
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
            let domain = match POINT_POLICY_VALUE_DOMAIN.iter().find(|(d, _)| *d == dim) {
                Some((_, dom)) => *dom,
                None => {
                    return Err(format!(
                        "[pointType] 类型 {} policy 携带未知维度 {}",
                        t.id, dim
                    ));
                }
            };
            let ok = matches!(&value, JsVal::String(s) if domain.contains(&s.as_str()));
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
    if entries.last().map(|t| t.id.as_str()) != Some("normal") {
        return Err("[pointType] normal 兜底类型必须位于阶梯末位".to_string());
    }
    Ok(())
}

// ── T242 override / cardQuota / effective active / bindings ──────────────────

/// `resolvePointTypeCardQuota(cfgPointTypes)`.
pub fn resolve_point_type_card_quota(
    cfg_point_types: &JsVal,
) -> Result<Option<OrderedMap>, String> {
    let known = point_type_ids();
    resolve_point_type_card_quota_for(cfg_point_types, &known)
}

/// Injectable-registry form of `resolvePointTypeCardQuota` (`known` = registry ids).
pub fn resolve_point_type_card_quota_for(
    cfg_point_types: &JsVal,
    known: &[String],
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
    let known = point_type_ids();
    resolve_point_type_override_for(cfg_point_types, &known)
}

/// Injectable-registry form of `resolvePointTypeOverride` (`known` = registry ids).
pub fn resolve_point_type_override_for(
    cfg_point_types: &JsVal,
    known: &[String],
) -> Result<Option<OrderedMap>, String> {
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
    resolve_point_type_card_quota_for(cfg_point_types, known)?;
    let mut out = OrderedMap::new();
    for id in ids {
        let v = active.prop(&id);
        out.insert(id, v);
    }
    Ok(Some(out))
}

/// `effectivePointTypeActive(override)` — full registry table in registry order.
pub fn effective_point_type_active(override_map: Option<&OrderedMap>) -> OrderedMap {
    effective_point_type_active_for(point_types(), override_map)
}

/// Injectable-registry form of `effectivePointTypeActive`.
pub fn effective_point_type_active_for(
    registry: &[PointTypeEntry],
    override_map: Option<&OrderedMap>,
) -> OrderedMap {
    let mut out = OrderedMap::new();
    for t in registry {
        let val = match override_map.and_then(|ov| ov.get(&t.id)) {
            Some(v) => matches!(v, JsVal::Bool(true)),
            None => point_type_active_default(t),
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
    assert_leg_point_type_bindings_for(buy_legs, module_enabled, &known)
}

/// Injectable-registry form of `assertLegPointTypeBindings` (`known` = registry ids).
pub fn assert_leg_point_type_bindings_for(
    buy_legs: &JsVal,
    module_enabled: bool,
    known: &[String],
) -> Result<Vec<LegPointTypeBinding>, String> {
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
        let id = id_val.as_str().map(|s| s.to_string()).unwrap_or_default();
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
        None => point_type_active_default(type_),
    }
}

/// `normalizePremise(type, registry)`.
pub fn normalize_premise(
    type_: &PointTypeEntry,
    registry: &[PointTypeEntry],
) -> Result<Option<NormalizedPremise>, String> {
    let p = match &type_.premise {
        Some(p) if !p.is_nullish() => p,
        _ => return Ok(None),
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
    if !matches!(point_condition_state(type_), ConditionState::Text(c) if !c.is_empty()) {
        return Err(bad(
            "携带 premise 的类型自身须有判据（normal 兜底不可携带）".to_string(),
        ));
    }
    let confirm_type_val = p.prop("confirmType");
    let target = match &confirm_type_val {
        JsVal::String(s) => registry.iter().find(|t| &t.id == s),
        _ => None,
    };
    let target = match target {
        Some(t) => t,
        None => {
            return Err(bad(format!(
                "confirmType \"{}\" 不是注册表内的类型",
                confirm_type_val.js_to_string()
            )));
        }
    };
    if target.id == type_.id {
        return Err(bad(
            "confirmType 不能是类型自己（前提永远与触发同时成立 = 无意义）".to_string(),
        ));
    }
    if !matches!(point_condition_state(target), ConditionState::Text(c) if !c.is_empty()) {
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
    resolve_engine_premise_for(point_types(), active_by_id, buy_legs)
}

/// Injectable-registry form of `resolveEnginePremise`.
pub fn resolve_engine_premise_for(
    registry: &[PointTypeEntry],
    active_by_id: Option<&OrderedMap>,
    buy_legs: &JsVal,
) -> Result<(bool, Vec<(String, NormalizedPremise)>), String> {
    let mut all: Vec<(String, NormalizedPremise)> = Vec::new();
    for t in registry {
        let has_premise = matches!(&t.premise, Some(p) if !p.is_nullish());
        if !has_premise || !is_active_by(t, active_by_id) {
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
    text.contains(PREMISE_FAIL_FACTOR)
}

// ── Condition reference extraction (`_refsOf`) ──────────────────────────────

/// `_refsOf` identifier scan: `/[A-Za-z_][A-Za-z0-9_]*/g` minus
/// `AND/OR/IS/NOT/NULL`, first-occurrence dedup (quirk: tokens inside quoted
/// string literals are also collected — replicated verbatim).
pub fn condition_refs(text: &str) -> Vec<String> {
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut out: Vec<String> = Vec::new();
    let mut i = 0usize;
    while i < len {
        let b = bytes[i];
        if b.is_ascii_alphabetic() || b == b'_' {
            let start = i;
            i += 1;
            while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            let tok = &text[start..i];
            if !matches!(tok, "AND" | "OR" | "IS" | "NOT" | "NULL")
                && !out.iter().any(|x| x == tok)
            {
                out.push(tok.to_string());
            }
        } else {
            i += 1;
        }
    }
    out
}

/// `_refsOf(type)` for a point type entry.
pub fn point_type_refs(entry: &PointTypeEntry) -> Vec<String> {
    match point_condition_state(entry) {
        ConditionState::Text(text) => condition_refs(text),
        ConditionState::Absent | ConditionState::Error(_) => Vec::new(),
    }
}

/// Condition text of a point type entry (`condition ?? null`).
pub fn point_type_condition_text(entry: &PointTypeEntry) -> Option<&str> {
    match point_condition_state(entry) {
        ConditionState::Text(text) => Some(text),
        ConditionState::Absent | ConditionState::Error(_) => None,
    }
}

// ── Exported condition constants (derived from the single registry source) ──

fn registry_condition(id: &str) -> &'static str {
    point_types()
        .iter()
        .find(|t| t.id == id)
        .and_then(point_type_condition_text)
        .unwrap_or("")
}

pub fn early_pullback_hold_refined_condition() -> &'static str {
    registry_condition("early_pullback_hold_refined")
}
pub fn epr_absorption_condition() -> &'static str {
    registry_condition("epr_absorption")
}
pub fn mm_early_organic_absorption_condition() -> &'static str {
    registry_condition("mm_early_organic_absorption")
}
pub fn mm_early_sellpoint_block_condition() -> &'static str {
    registry_condition("mm_early_sellpoint_block")
}
pub fn mm_early_sellpoint_famous_condition() -> &'static str {
    registry_condition("mm_early_sellpoint_famous")
}
pub fn mm_early_sellpoint_peakcap_condition() -> &'static str {
    registry_condition("mm_early_sellpoint_peakcap")
}
pub fn mm_early_sellpoint_effective_buy_condition() -> &'static str {
    registry_condition("mm_early_sellpoint_effective_buy")
}
pub fn mm_early_absorption_rebound_condition() -> &'static str {
    registry_condition("mm_early_absorption_rebound")
}
pub fn mm_early_sellpoint_condition() -> &'static str {
    registry_condition("mm_early_sellpoint")
}
pub fn early_sell_absorption_rebound_condition() -> &'static str {
    registry_condition("early_sell_absorption_rebound")
}
pub fn quiet_hold_low_turnover_condition() -> &'static str {
    registry_condition("quiet_hold_low_turnover")
}
pub fn mm_regular_pit_condition() -> &'static str {
    registry_condition("market_maker_regular_pit")
}
pub fn mm_early_organic_momentum_condition() -> &'static str {
    registry_condition("mm_early_organic_momentum")
}
pub fn high_momentum_cool_turnover_condition() -> &'static str {
    registry_condition("high_momentum_cool_turnover")
}
pub fn late_pit_shakeout_reclaim_condition() -> &'static str {
    registry_condition("late_pit_shakeout_reclaim")
}
pub fn steady_trend_climb_condition() -> &'static str {
    registry_condition("steady_trend_climb")
}

const MM_EARLY_ORGANIC_MOMENTUM_SUFFIX: &str =
    " AND gmgnRouterBuySharePct <= 60 AND riseSpeed >= 450";

/// `MM_ORGANIC_MOMENTUM_BASE_CONDITION` (shared base of entries 9/10).
pub fn mm_organic_momentum_base_condition() -> &'static str {
    static BASE: OnceLock<String> = OnceLock::new();
    BASE.get_or_init(|| {
        mm_early_organic_momentum_condition()
            .strip_suffix(MM_EARLY_ORGANIC_MOMENTUM_SUFFIX)
            .map_or_else(String::new, |s| s.to_string())
    })
    .as_str()
}

/// `deriveEarlyConfirmCondition(regularCondition = MM_REGULAR_PIT_CONDITION)`.
pub fn derive_early_confirm_condition(
    regular_condition: Option<&str>,
) -> Result<String, String> {
    let default_cond = mm_regular_pit_condition();
    let mut c = regular_condition.unwrap_or(default_cond).to_string();
    let frags = ["tradedBlkCount >= 8 AND ", " AND minMaxBlockSpan >= 8"];
    for frag in frags {
        let n = c.matches(frag).count();
        if n != 1 {
            return Err(format!(
                "[pointType] 早买确认判据派生：片段「{}」在普通做市币判据中应恰出现一次，实际 {}",
                frag, n
            ));
        }
        c = c.replacen(frag, "", 1);
    }
    let pairs = [
        ("actTotalBnb >= 2.5", "actTotalBnb >= 2.1"),
        ("tradesPerSecSinceLaunch >= 1.5", "tradesPerSecSinceLaunch >= 1.3"),
        ("blockGapLe1Pct16 >= 80", "blockGapLe1Pct16 >= 75"),
        ("currentVsLaunchPct >= 80", "currentVsLaunchPct >= 75"),
    ];
    for (from, to) in pairs {
        let n = c.matches(from).count();
        if n != 1 {
            return Err(format!(
                "[pointType] 早买确认判据派生：片段「{}」在普通做市币判据中应恰出现一次，实际 {}",
                from, n
            ));
        }
        c = c.replacen(from, to, 1);
    }
    Ok(c)
}

/// `MM_EARLY_CONFIRM_CONDITION` (derived from `MM_REGULAR_PIT_CONDITION`).
pub fn mm_early_confirm_condition() -> &'static str {
    static DERIVED: OnceLock<String> = OnceLock::new();
    DERIVED
        .get_or_init(|| {
            derive_early_confirm_condition(None).unwrap_or_else(|_| String::new())
        })
        .as_str()
}

/// `STEADY_TREND_CLIMB_POLICY` — registry entry 6 policy (single source).
pub fn steady_trend_climb_policy() -> JsVal {
    point_types()
        .iter()
        .find(|t| t.id == "steady_trend_climb")
        .map(|t| t.policy.clone())
        .unwrap_or_else(JsVal::object)
}

/// `STEADY_ONLY_ARM_ACTIVATE`.
pub const STEADY_ONLY_ARM_ACTIVATE: [&str; 1] = ["market_newborn_hot"];

/// `STEADY_ONLY_ARM_ACTIVATE` as a JS array value.
pub fn steady_only_arm_activate_js() -> JsVal {
    JsVal::array(
        STEADY_ONLY_ARM_ACTIVATE
            .iter()
            .map(|s| JsVal::str(*s))
            .collect(),
    )
}

/// `ACTIVITY_LINES = { midBnb: 0.49, midTraders: 2 }`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ActivityLines {
    pub mid_bnb: f64,
    pub mid_traders: f64,
}
pub const ACTIVITY_LINES: ActivityLines = ActivityLines {
    mid_bnb: 0.49,
    mid_traders: 2.0,
};
pub fn activity_lines_js() -> JsVal {
    JsVal::object_pairs([
        ("midBnb", JsVal::Number(ACTIVITY_LINES.mid_bnb)),
        ("midTraders", JsVal::Number(ACTIVITY_LINES.mid_traders)),
    ])
}

/// One `BURST_LINES` entry (`{key, op, line}`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BurstLine {
    pub key: &'static str,
    pub op: &'static str,
    pub line: f64,
}
pub const BURST_LINES: [BurstLine; 5] = [
    BurstLine { key: "burstStallMs", op: ">=", line: 30000.0 },
    BurstLine { key: "burstWaveSec", op: "<=", line: 30.0 },
    BurstLine { key: "burstWaveBuyBnb", op: ">=", line: 0.29 },
    BurstLine { key: "burstWaveBuyN", op: ">=", line: 3.0 },
    BurstLine { key: "burstWaveSellBnb", op: "<", line: 0.049 },
];
pub fn burst_lines_js() -> JsVal {
    JsVal::array(
        BURST_LINES
            .iter()
            .map(|l| {
                JsVal::object_pairs([
                    ("key", JsVal::str(l.key)),
                    ("op", JsVal::str(l.op)),
                    ("line", JsVal::Number(l.line)),
                ])
            })
            .collect(),
    )
}

/// `NOT_BURST_CONDITION` generated from `BURST_LINES` (complement + IS NULL arms).
pub fn not_burst_condition() -> &'static str {
    static COND: OnceLock<String> = OnceLock::new();
    COND.get_or_init(|| {
        BURST_LINES
            .iter()
            .map(|l| {
                let neg = match l.op {
                    ">=" => "<",
                    "<=" => ">",
                    "<" => ">=",
                    ">" => "<=",
                    other => other,
                };
                format!(
                    "{} {} {} OR {} IS NULL",
                    l.key,
                    neg,
                    js_number_to_string(l.line),
                    l.key
                )
            })
            .collect::<Vec<_>>()
            .join(" OR ")
    })
    .as_str()
}

/// Export-name lookup for the point-type condition constants (fixture harness helper).
pub fn condition_constant(name: &str) -> Option<&'static str> {
    match name {
        "EARLY_PULLBACK_HOLD_REFINED_CONDITION" => Some(early_pullback_hold_refined_condition()),
        "EPR_ABSORPTION_CONDITION" => Some(epr_absorption_condition()),
        "MM_EARLY_ORGANIC_ABSORPTION_CONDITION" => Some(mm_early_organic_absorption_condition()),
        "MM_EARLY_SELLPOINT_BLOCK_CONDITION" => Some(mm_early_sellpoint_block_condition()),
        "MM_EARLY_SELLPOINT_FAMOUS_CONDITION" => Some(mm_early_sellpoint_famous_condition()),
        "MM_EARLY_SELLPOINT_PEAKCAP_CONDITION" => Some(mm_early_sellpoint_peakcap_condition()),
        "MM_EARLY_SELLPOINT_EFFECTIVE_BUY_CONDITION" => {
            Some(mm_early_sellpoint_effective_buy_condition())
        }
        "MM_EARLY_ABSORPTION_REBOUND_CONDITION" => Some(mm_early_absorption_rebound_condition()),
        "MM_EARLY_SELLPOINT_CONDITION" => Some(mm_early_sellpoint_condition()),
        "EARLY_SELL_ABSORPTION_REBOUND_CONDITION" => {
            Some(early_sell_absorption_rebound_condition())
        }
        "QUIET_HOLD_LOW_TURNOVER_CONDITION" => Some(quiet_hold_low_turnover_condition()),
        "MM_REGULAR_PIT_CONDITION" => Some(mm_regular_pit_condition()),
        "MM_EARLY_CONFIRM_CONDITION" => Some(mm_early_confirm_condition()),
        "MM_ORGANIC_MOMENTUM_BASE_CONDITION" => Some(mm_organic_momentum_base_condition()),
        "MM_EARLY_ORGANIC_MOMENTUM_CONDITION" => Some(mm_early_organic_momentum_condition()),
        "HIGH_MOMENTUM_COOL_TURNOVER_CONDITION" => Some(high_momentum_cool_turnover_condition()),
        "LATE_PIT_SHAKEOUT_RECLAIM_CONDITION" => Some(late_pit_shakeout_reclaim_condition()),
        "STEADY_TREND_CLIMB_CONDITION" => Some(steady_trend_climb_condition()),
        "NOT_BURST_CONDITION" => Some(not_burst_condition()),
        _ => None,
    }
}

// ── Compiled runtime + classification ───────────────────────────────────────

/// Derived per-entry runtime data (borrows the registry slice; no second registry).
#[derive(Debug)]
pub struct CompiledPointType {
    pub ast: Option<Arc<Ast>>,
    pub parse_error: Option<String>,
    pub refs: Vec<String>,
    plan: Option<Plan>,
    /// 拆分后的 v2 判据（引用 tokenType；仅实验启用 tokenLifecycle 时使用）。
    pub ast_v2: Option<Arc<Ast>>,
    pub parse_error_v2: Option<String>,
    pub refs_v2: Vec<String>,
    plan_v2: Option<Plan>,
}

/// Runtime view derived from `&[PointTypeEntry]` (production: `point_types()`)
/// or from an owned registry (`from_owned`, test/experiment parameterization).
pub struct PointTypeRuntime<'a> {
    entries: Cow<'a, [PointTypeEntry]>,
    compiled: Vec<CompiledPointType>,
}

impl<'a> PointTypeRuntime<'a> {
    /// Parse every condition once (errors captured, never panic) + precompute refs.
    pub fn from_entries(entries: &'a [PointTypeEntry]) -> Self {
        let compiled = Self::compile(entries);
        Self {
            entries: Cow::Borrowed(entries),
            compiled,
        }
    }

    /// Owned-registry constructor (`'static` runtime usable from struct fields).
    pub fn from_owned(entries: Vec<PointTypeEntry>) -> PointTypeRuntime<'static> {
        let compiled = Self::compile(entries.as_slice());
        PointTypeRuntime {
            entries: Cow::Owned(entries),
            compiled,
        }
    }

    fn compile(entries: &[PointTypeEntry]) -> Vec<CompiledPointType> {
        let evaluator = ConditionEvaluator::new();
        let mut compiled = Vec::with_capacity(entries.len());
        for t in entries {
            let (ast_v2, parse_error_v2, refs_v2, plan_v2) = match &t.condition_v2 {
                None => (None, None, Vec::new(), None),
                Some(text) => {
                    let refs = condition_refs(text);
                    match evaluator.parse_condition(text) {
                        Ok(ast) => {
                            let plan = Plan::compile(ast.as_ref());
                            (Some(ast), None, refs, Some(plan))
                        }
                        Err(e) => (None, Some(e.message().to_string()), refs, None),
                    }
                }
            };
            match point_condition_state(t) {
                ConditionState::Absent => compiled.push(CompiledPointType {
                    ast: None,
                    parse_error: None,
                    refs: Vec::new(),
                    plan: None,
                    ast_v2,
                    parse_error_v2,
                    refs_v2,
                    plan_v2,
                }),
                ConditionState::Error(msg) => compiled.push(CompiledPointType {
                    ast: None,
                    parse_error: Some(msg.to_string()),
                    refs: Vec::new(),
                    plan: None,
                    ast_v2,
                    parse_error_v2,
                    refs_v2,
                    plan_v2,
                }),
                ConditionState::Text(text) => {
                    let refs = condition_refs(text);
                    match evaluator.parse_condition(text) {
                        Ok(ast) => {
                            let plan = Plan::compile(ast.as_ref());
                            compiled.push(CompiledPointType {
                                ast: Some(ast),
                                parse_error: None,
                                refs,
                                plan: Some(plan),
                                ast_v2,
                                parse_error_v2,
                                refs_v2,
                                plan_v2,
                            });
                        }
                        Err(e) => compiled.push(CompiledPointType {
                            ast: None,
                            parse_error: Some(e.message().to_string()),
                            refs,
                            plan: None,
                            ast_v2,
                            parse_error_v2,
                            refs_v2,
                            plan_v2,
                        }),
                    }
                }
            }
        }
        compiled
    }

    pub fn entries(&self) -> &[PointTypeEntry] {
        self.entries.as_ref()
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
            .and_then(point_type_condition_text)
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

/// Production static runtime (derived once from `point_types()`; no extra JSON).
pub fn point_type_runtime() -> &'static PointTypeRuntime<'static> {
    static RUNTIME: OnceLock<PointTypeRuntime<'static>> = OnceLock::new();
    RUNTIME.get_or_init(|| PointTypeRuntime::from_entries(point_types()))
}

/// Classification result (`classifyPointType` return object, key order fixed in JS
/// as `type,label,policy,version,snapshot`).
#[derive(Debug, Clone, PartialEq)]
pub struct PointTypeInfo {
    pub type_id: String,
    pub label: String,
    pub policy: JsVal,
    pub version: &'static str,
    pub snapshot: Vec<(String, JsValue)>,
}

impl PointTypeInfo {
    pub fn type_name(&self) -> &str {
        &self.type_id
    }

    /// JS object shape (ordered; snapshot values via plain JsValue mapping).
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
        ])
    }

    /// Fixture JSON encoding (snapshot values preserve `$jsNumber`/`$jsUndefined`).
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
        serde_json::Value::Object(out)
    }
}

impl serde::Serialize for PointTypeInfo {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.to_fixture_json().serialize(serializer)
    }
}

fn snapshot_value<'a>(factors: &'a FactorResults, key: &str) -> Option<&'a JsValue> {
    match factors {
        FactorResults::Object(obj) => obj.get_str(key),
        // JS `'key' in map` checks object properties, not Map entries → snapshot empty.
        FactorResults::Map(_) => None,
        FactorResults::Null | FactorResults::Undefined => None,
        // Reference keys are identifiers; `in` on arrays/strings/other primitives
        // yields no identifier own-properties (prototype chain = DIV-M3-001).
        FactorResults::Other(_) => None,
    }
}

fn build_snapshot(refs: &[String], factors: &FactorResults) -> Vec<(String, JsValue)> {
    let mut out = Vec::new();
    for k in refs {
        if let Some(v) = snapshot_value(factors, k) {
            out.push((k.clone(), v.clone()));
        }
    }
    out
}

/// `classifyPointType(factorResults, activeById = null)`.
pub fn classify_point_type(
    factors: &FactorResults,
    active_by_id: Option<&OrderedMap>,
) -> Option<PointTypeInfo> {
    classify_point_type_with(factors, active_by_id, point_type_runtime())
}

/// Injectable-runtime `classifyPointType`.
pub fn classify_point_type_with(
    factors: &FactorResults,
    active_by_id: Option<&OrderedMap>,
    runtime: &PointTypeRuntime<'_>,
) -> Option<PointTypeInfo> {
    classify_point_type_with_token_type(factors, active_by_id, runtime, None)
}

/// 点位分类（带生命周期分类器产出的 `tokenType` 字符串上下文）：
/// 实验启用 tokenLifecycle 且条目有拆分判据 `conditionV2` 时走 v2（`tokenType == "类别"` + 点位条件），
/// 否则回退 v1 `condition`（未配置生命周期的实验行为 bit 不变）。
pub fn classify_point_type_with_token_type(
    factors: &FactorResults,
    active_by_id: Option<&OrderedMap>,
    runtime: &PointTypeRuntime<'_>,
    token_type: Option<&str>,
) -> Option<PointTypeInfo> {
    let augmented = token_type.map(|tt| factors.with_token_type(tt));
    for (idx, entry) in runtime.entries.iter().enumerate() {
        let active = match active_by_id.and_then(|m| m.get(&entry.id)) {
            Some(v) => matches!(v, JsVal::Bool(true)),
            None => point_type_active_default(entry),
        };
        if !active {
            continue;
        }
        if matches!(point_condition_state(entry), ConditionState::Absent) {
            return Some(PointTypeInfo {
                type_id: entry.id.clone(),
                label: entry.label.clone(),
                policy: entry.policy.clone(),
                version: POINT_TYPE_VERSION,
                snapshot: Vec::new(),
            });
        }
        let Some(comp) = runtime.compiled.get(idx) else {
            continue;
        };
        let use_v2 = augmented.is_some() && entry.condition_v2.is_some();
        if use_v2 {
            let eval_factors = augmented.as_ref().unwrap();
            let (plan, refs) = match (&comp.ast_v2, &comp.plan_v2) {
                (Some(_), Some(plan)) => (plan, &comp.refs_v2),
                _ => continue,
            };
            if matches!(eval_plan_bool(plan, eval_factors), Ok(true)) {
                let snapshot = build_snapshot(refs, eval_factors);
                return Some(PointTypeInfo {
                    type_id: entry.id.clone(),
                    label: entry.label.clone(),
                    policy: entry.policy.clone(),
                    version: POINT_TYPE_VERSION,
                    snapshot,
                });
            }
            continue;
        }
        let hit = match (&comp.ast, &comp.plan) {
            (Some(_), Some(plan)) => matches!(eval_plan_bool(plan, factors), Ok(true)),
            _ => false,
        };
        if hit {
            let snapshot = build_snapshot(&comp.refs, factors);
            return Some(PointTypeInfo {
                type_id: entry.id.clone(),
                label: entry.label.clone(),
                policy: entry.policy.clone(),
                version: POINT_TYPE_VERSION,
                snapshot,
            });
        }
    }
    None
}

/// 提取全部条目 `conditionV2` 里 `tokenType` 引用的类别 id（启动校验用）。
pub fn point_type_token_type_refs(entries: &[PointTypeEntry]) -> Vec<(String, Vec<String>)> {
    let mut out = Vec::new();
    for e in entries {
        if let Some(expr) = &e.condition_v2 {
            let ids = super::token_lifecycle::extract_token_type_ids(expr);
            if !ids.is_empty() {
                out.push((e.id.clone(), ids));
            }
        }
    }
    out
}
