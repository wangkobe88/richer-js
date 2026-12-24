//! Sell point type registry helpers mirroring `sell-point-type-router.js`
//! (SPT8 baseline: resolve override / policy override / validatePolicyDims / effective active).

use std::sync::OnceLock;

use super::constants::SELL_POINT_TYPE_IDS;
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

const MM_BUY_TYPES: &str = "boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'mm_early_organic_momentum' OR boughtByPointType == 'high_momentum_cool_turnover' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'mm_early_sellpoint_block' OR boughtByPointType == 'market_maker_late_pit' OR boughtByPointType == 'mm_early_sellpoint_famous' OR boughtByPointType == 'mm_early_sellpoint_peakcap' OR boughtByPointType == 'mm_early_sellpoint_effective_buy' OR boughtByPointType == 'mm_early_absorption_rebound' OR boughtByPointType == 'mm_early_sellpoint' OR boughtByPointType == 'mm_early_organic_absorption'";

pub struct SellPointTypeEntry {
    pub id: &'static str,
    pub active: bool,
    pub label: &'static str,
    pub condition: Option<String>,
    pub policy: JsVal,
    pub note: &'static str,
}

pub fn sell_point_types() -> &'static [SellPointTypeEntry] {
    static REGISTRY: OnceLock<Vec<SellPointTypeEntry>> = OnceLock::new();
    REGISTRY.get_or_init(|| {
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
                condition: Some(format!("({}) AND profitPercent <= -25", MM_BUY_TYPES)),
                policy: no_presence(),
                note: "买入点位类型=做市币（强势做市币 / 普通做市币 / 早买待确认）∧ 亏损比例 ≥25%——大户在场门（famous/聪明钱/机器）不拦（亏过 25% 大概率做市者已跑）",
            },
            SellPointTypeEntry {
                id: "mega_cap",
                active: true,
                label: "极高市值（价格已经足够高）",
                condition: Some(format!(
                    "({}) AND marketCap >= 40 AND tokenAgeAtMcap40Sec <= 180",
                    MM_BUY_TYPES
                )),
                policy: no_presence(),
                note: "≥ 40 BNB ≈ $29.8K",
            },
            SellPointTypeEntry {
                id: "ultra_cap",
                active: true,
                label: "超高市值（基本确认金狗）",
                condition: Some("marketCap >= 27".to_string()),
                policy: JsVal::object(),
                note: "27 ~ 40 BNB ≈ $20.1K ~ $29.8K",
            },
            SellPointTypeEntry {
                id: "high_cap",
                active: true,
                label: "高市值（已经大涨）",
                condition: Some("marketCap >= 13.4".to_string()),
                policy: JsVal::object(),
                note: "13.4 ~ 27 BNB ≈ $10K ~ $20.1K",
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
            },
            SellPointTypeEntry {
                id: "low_cap",
                active: true,
                label: "低市值（尚未脱离地面）",
                condition: Some("marketCap >= 6".to_string()),
                policy: no_presence(),
                note: "6 ~ 8.1 BNB ≈ $4.5K ~ $6K",
            },
            SellPointTypeEntry {
                id: "normal",
                active: true,
                label: "地板市值（接近发行价）",
                condition: None,
                policy: no_presence(),
                note: "< 6 BNB ≈ $4.5K 以下（或市值不可得）",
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
            None => t.active,
        };
        out.insert(t.id.to_string(), JsVal::Bool(val));
    }
    out
}

/// `effectiveSellPointTypePolicy(type, policyById)`.
pub fn effective_sell_point_type_policy(
    type_: &SellPointTypeEntry,
    policy_by_id: Option<&OrderedMap>,
) -> JsVal {
    let star = policy_by_id.and_then(|m| m.get("*"));
    let own = policy_by_id.and_then(|m| m.get(type_.id));
    if star.is_none() && own.is_none() {
        return type_.policy.clone();
    }
    let mut out = OrderedMap::new();
    if let JsVal::Object(entries) = &type_.policy {
        for (k, v) in entries.iter() {
            out.insert(k.clone(), v.clone());
        }
    }
    for layer in [star, own].into_iter().flatten() {
        if let JsVal::Object(entries) = layer {
            for (k, v) in entries.iter() {
                out.insert(k.clone(), v.clone());
            }
        }
    }
    out.into_js_val()
}
