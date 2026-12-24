//! Pure validation APIs: `validateLegs`, `validatePack`, `validateBurstCooldownSection`,
//! `validateExperimentPointTypes` (mirrors `StrategyLibraryService.js`).

use serde::Serialize;

use crate::condition_evaluator::ConditionEvaluator;
use crate::numeric::js_trim;

use super::constants::FactorKeySets;
use super::module_registry::{assert_module_key, MODULE_NAMES};
use super::normalize::{
    normalize_sell_debounce, normalize_sell_kind, normalize_sell_leg_debounce,
    normalize_signal_gate,
};
use super::point_type::{
    non_normal_point_type_ids, resolve_point_type_override,
};
use super::value::{is_js_integer, js_lte_checked, JsVal};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ValidationOutcome {
    pub valid: bool,
    pub errors: Vec<String>,
    /// JS validator threw (e.g. ToPrimitive TypeError); no outcome is returned
    /// in JS, so HTTP callers map this to 500 with the exact message.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thrown: Option<String>,
}

impl ValidationOutcome {
    fn from_errors(errors: Vec<String>) -> Self {
        Self {
            valid: errors.is_empty(),
            errors,
            thrown: None,
        }
    }

    pub fn from_thrown(message: impl Into<String>) -> Self {
        let message = message.into();
        Self {
            valid: false,
            errors: vec![message.clone()],
            thrown: Some(message),
        }
    }

    pub fn is_thrown(&self) -> bool {
        self.thrown.is_some()
    }
}

const PACK_TOP_KEYS: &[&str] = &["buyLegs", "sellLegs", "burstCooldown", "modules"];

const RETIRED_STALL_CLOSE: &str = "已退役（T233 腿化——断流卖出改为 stall 签名卖腿〔condition 含 idleSecSinceLastSubstantialTick〕，请将包升级为 stall 卖腿形态）";
const RETIRED_GATE_POLICY: &str = "已退役（T216 迁 modules.pointType 类型路由——门控策略改由 point-type-router 注册表维护）";

const SG_CONFLICT_FIELDS: &[&str] = &[
    "narrativeTriggerCondition",
    "narrativeCallCondition",
    "narrativePrefetchCondition",
    "preBuyCheckCondition",
    "repeatBuyCheckCondition",
    "gmgnCheckCondition",
    "cheatCheckCondition",
];

const CONDITION_FIELDS: &[&str] = &[
    "condition",
    "narrativeCallCondition",
    "narrativePrefetchCondition",
    "narrativeTriggerCondition",
    "cheatCheckCondition",
    "preBuyCheckCondition",
    "repeatBuyCheckCondition",
    "gmgnCheckCondition",
];

fn str_nonempty_trimmed(v: &JsVal) -> bool {
    matches!(v, JsVal::String(s) if !js_trim(s).is_empty())
}

/// `validateLegs(side, legs)` — `side` may be any JS value for error fidelity.
pub fn validate_legs_value(side: &JsVal, legs: &JsVal, key_sets: &FactorKeySets) -> ValidationOutcome {
    let is_buy = matches!(side, JsVal::String(s) if s == "buy");
    let is_sell = matches!(side, JsVal::String(s) if s == "sell");
    if !is_buy && !is_sell {
        return ValidationOutcome::from_errors(vec![format!(
            "side 必须是 'buy' 或 'sell'，实际 {}",
            side.js_json_stringify()
        )]);
    }
    let side_str = if is_buy { "buy" } else { "sell" };
    let legs_arr: &[JsVal] = match legs {
        JsVal::Array(items) => items.as_slice(),
        _ => {
            return ValidationOutcome::from_errors(vec![
                "腿集合必须是非空数组（空腿条目无意义）".to_string(),
            ]);
        }
    };
    if legs_arr.is_empty() {
        return ValidationOutcome::from_errors(vec![
            "腿集合必须是非空数组（空腿条目无意义）".to_string(),
        ]);
    }
    let evaluator = ConditionEvaluator::new();
    let mut errors: Vec<String> = Vec::new();

    for (i, leg) in legs_arr.iter().enumerate() {
        // `!leg || typeof leg !== 'object'`
        if !leg.js_truthy() || !leg.is_object_like() {
            errors.push(format!("腿[{}]必须是对象", i));
            continue;
        }
        let condition = leg.prop("condition");
        if !str_nonempty_trimmed(&condition) {
            errors.push(format!("腿[{}]缺少 condition", i));
        }
        if side_str == "sell" {
            if !leg.prop("sellPercentage").is_nullish() {
                errors.push(format!(
                    "腿[{}] 携带已退役字段 sellPercentage（2026-10-24：卡牌 cards 是唯一卖出 sizing）",
                    i
                ));
            }
            let cards = leg.prop("cards");
            let cards_ok = matches!(&cards, JsVal::String(s) if s == "all")
                || (matches!(&cards, JsVal::Number(n) if is_js_integer(*n)) && cards.js_to_number() >= 1.0);
            if !cards_ok {
                errors.push(format!(
                    "腿[{}] 卖腿必须配置 cards（'all'=全清 或 ≥1 的整数张数；sellPercentage 已退役）",
                    i
                ));
            }
        }
        // C84 mutual exclusion
        let trig = leg.prop("narrativeTriggerCondition");
        let call = leg.prop("narrativeCallCondition");
        let trig_s = match trig.js_or_empty_string_checked() {
            Ok(s) => s,
            Err(e) => return ValidationOutcome::from_thrown(e),
        };
        if !js_trim(&trig_s).is_empty() {
            let call_s = match call.js_or_empty_string_checked() {
                Ok(s) => s,
                Err(e) => return ValidationOutcome::from_thrown(e),
            };
            if !js_trim(&call_s).is_empty() {
                errors.push(format!(
                    "腿[{}] narrativeTriggerCondition 与 narrativeCallCondition 互斥（C84：触发轮后台分析新链 vs fire 同步直调旧链）",
                    i
                ));
            }
        }
        // buyPhase
        let buy_phase = leg.prop("buyPhase");
        if !buy_phase.is_nullish() && !matches!(&buy_phase, JsVal::String(s) if s.is_empty()) {
            if side_str != "buy" {
                errors.push(format!(
                    "腿[{}] 非买腿携带 buyPhase（T100 首买/再买路由：该字段仅买腿可配）",
                    i
                ));
            } else if !matches!(&buy_phase, JsVal::String(s) if s == "first" || s == "repeat") {
                errors.push(format!(
                    "腿[{}] buyPhase 非法值 {}（T100：仅支持 'first' | 'repeat'）",
                    i,
                    buy_phase.js_json_stringify()
                ));
            }
        }
        // debounce
        if side_str == "sell" {
            let sld = normalize_sell_leg_debounce(leg);
            if let Some(t) = sld.thrown {
                return ValidationOutcome::from_thrown(t);
            }
            if let Some(e) = sld.error {
                errors.push(format!("腿[{}] {}（T109/T263 卖腿去抖）", i, e));
            }
        } else {
            let sd = normalize_sell_debounce(&leg.prop("sellDebounce"));
            if let Some(t) = sd.thrown {
                return ValidationOutcome::from_thrown(t);
            }
            if let Some(e) = sd.error {
                errors.push(format!("腿[{}] {}（T109 卖腿确认去抖段）", i, e));
            } else if sd.normalized.is_some() {
                errors.push(format!(
                    "腿[{}] 非卖腿携带 sellDebounce（T109/T263 卖腿去抖：该字段仅卖腿可配）",
                    i
                ));
            }
        }
        // factorSellFilter retired
        let fsf = leg.prop("factorSellFilter");
        if !matches!(fsf, JsVal::Undefined | JsVal::Null) {
            errors.push(format!(
                "腿[{}] 携带已退役字段 factorSellFilter（T157b 全腿化：卖出过滤=实验级 fourmemeWs.factorSellFilter 配置全腿生效，不逐腿标记）",
                i
            ));
        }
        // sellKind / passGate
        let sell_kind_norm = normalize_sell_kind(leg, side_str);
        if let Some(t) = sell_kind_norm.thrown {
            return ValidationOutcome::from_thrown(t);
        }
        if let Some(e) = sell_kind_norm.error {
            errors.push(format!("腿[{}] {}（T29X 卖出信号二分类）", i, e));
        }
        // cheatCheckCondition only-buy
        let cheat_s = match leg.prop("cheatCheckCondition").js_or_empty_string_checked() {
            Ok(s) => s,
            Err(e) => return ValidationOutcome::from_thrown(e),
        };
        if !js_trim(&cheat_s).is_empty() && side_str != "buy" {
            errors.push(format!(
                "腿[{}] 非买腿携带 cheatCheckCondition（CD158 买信号驱动作弊门：该字段仅买腿可配）",
                i
            ));
        }
        // pointType binding
        let pt = leg.prop("pointType");
        if !pt.is_nullish() {
            if side_str != "buy" {
                errors.push(format!(
                    "腿[{}] 非买腿携带 pointType（T242 腿↔点位类型绑定：该字段仅买腿可配）",
                    i
                ));
            } else {
                let ids = non_normal_point_type_ids();
                let ok = matches!(&pt, JsVal::String(s) if ids.iter().any(|x| x == s));
                if !ok {
                    errors.push(format!(
                        "腿[{}] pointType 绑定非法 {}（T242：须为注册表内非 normal 类型 id——{}）",
                        i,
                        pt.js_json_stringify(),
                        ids.join("/")
                    ));
                }
            }
        }
        // signalGate
        let sg = normalize_signal_gate(&leg.prop("signalGate"));
        if let Some(t) = sg.thrown {
            return ValidationOutcome::from_thrown(t);
        }
        if let Some(e) = sg.error {
            errors.push(format!("腿[{}] {}（T117 信号源门链）", i, e));
        } else if let Some(sg_norm) = sg.normalized {
            if side_str != "buy" {
                errors.push(format!(
                    "腿[{}] 非买腿携带 signalGate（T117 信号源门链：该字段仅买腿可配）",
                    i
                ));
            } else {
                let mut conflicts: Vec<&str> = Vec::new();
                for f in SG_CONFLICT_FIELDS {
                    let s = match leg.prop(f).js_or_empty_string_checked() {
                        Ok(s) => s,
                        Err(e) => return ValidationOutcome::from_thrown(e),
                    };
                    if !js_trim(&s).is_empty() {
                        conflicts.push(*f);
                    }
                }
                if !conflicts.is_empty() {
                    errors.push(format!(
                        "腿[{}] signalGate 与 {} 互斥（T117：纯盘面门链 vs 旧链路门字段，并存行为未定义）",
                        i,
                        conflicts.join("/")
                    ));
                }
                if let Some(rc) = &sg_norm.recheck_condition {
                    if !js_trim(rc).is_empty() {
                        match evaluator.parse_condition(rc) {
                            Err(e) => errors.push(format!(
                                "腿[{}] signalGate.recheckCondition 语法错误: {}",
                                i,
                                e.message()
                            )),
                            Ok(ast) => {
                                let v = evaluator.validate_condition(&ast, &key_sets.fa);
                                if !v.valid {
                                    errors.push(format!(
                                        "腿[{}] signalGate.recheckCondition {}",
                                        i,
                                        v.errors.join("; ")
                                    ));
                                }
                            }
                        }
                    }
                }
            }
        }
        // CONDITION_FIELDS loop
        for field in CONDITION_FIELDS {
            let raw = leg.prop(field);
            let s = match &raw {
                JsVal::String(s) if !js_trim(s).is_empty() => s.as_str(),
                _ => continue,
            };
            let keys = match *field {
                "condition"
                | "narrativeCallCondition"
                | "narrativePrefetchCondition"
                | "narrativeTriggerCondition"
                | "cheatCheckCondition" => &key_sets.fa,
                "preBuyCheckCondition" | "repeatBuyCheckCondition" => &key_sets.pre_buy,
                "gmgnCheckCondition" => &key_sets.gmgn,
                _ => &key_sets.fa,
            };
            match evaluator.parse_condition(s) {
                Err(e) => errors.push(format!(
                    "腿[{}] {} 语法错误: {}",
                    i,
                    field,
                    e.message()
                )),
                Ok(ast) => {
                    let v = evaluator.validate_condition(&ast, keys);
                    if !v.valid {
                        errors.push(format!(
                            "腿[{}] {} {}",
                            i,
                            field,
                            v.errors.join("; ")
                        ));
                    }
                }
            }
        }
    }
    ValidationOutcome::from_errors(errors)
}

/// Convenience wrapper for string `side`.
pub fn validate_legs(side: &str, legs: &JsVal, key_sets: &FactorKeySets) -> ValidationOutcome {
    validate_legs_value(&JsVal::String(side.to_string()), legs, key_sets)
}

/// `validateBurstCooldownSection(bc)`.
pub fn validate_burst_cooldown_section(bc: &JsVal) -> ValidationOutcome {
    if !bc.is_object_like() || bc.as_array().is_some() {
        return ValidationOutcome::from_errors(vec![
            "burstCooldown 段形状非法（须为对象；{}=全默认启用）".to_string(),
        ]);
    }
    let mut errors = Vec::new();
    let check1_sec = bc.prop("check1Sec");
    let check2_sec = bc.prop("check2Sec");
    let c1 = if matches!(check1_sec, JsVal::Undefined) {
        JsVal::Number(15.0)
    } else {
        check1_sec.clone()
    };
    let c2 = if matches!(check2_sec, JsVal::Undefined) {
        JsVal::Number(30.0)
    } else {
        check2_sec.clone()
    };
    let int_in_range = |v: &JsVal, lo: f64, hi: f64| -> bool {
        matches!(v, JsVal::Number(n) if is_js_integer(*n) && *n >= lo && *n <= hi)
    };
    let num_in_range = |v: &JsVal, lo: f64, hi: f64| -> bool {
        matches!(v, JsVal::Number(n) if n.is_finite() && *n >= lo && *n <= hi)
    };
    if !matches!(check1_sec, JsVal::Undefined) && !int_in_range(&check1_sec, 1.0, 600.0) {
        errors.push("burstCooldown.check1Sec 须为整数 [1,600]（批1 检查点秒）".to_string());
    }
    let check1_min = bc.prop("check1MinAbsorbBnb");
    if !matches!(check1_min, JsVal::Undefined) && !num_in_range(&check1_min, 0.0, 100.0) {
        errors.push(
            "burstCooldown.check1MinAbsorbBnb 须为数值 [0,100]（批1 承接冷盘线 BNB）".to_string(),
        );
    }
    let check2_confirm = bc.prop("check2ConfirmSec");
    if !matches!(check2_confirm, JsVal::Undefined)
        && !int_in_range(&check2_confirm, 1.0, 600.0)
    {
        errors.push("burstCooldown.check2ConfirmSec 须为整数 [1,600]（批2 枯竭确认窗秒）".to_string());
    }
    if !matches!(check2_sec, JsVal::Undefined) && !int_in_range(&check2_sec, 2.0, 3600.0) {
        errors.push("burstCooldown.check2Sec 须为整数 [2,3600]（批2 兜底检查点秒）".to_string());
    }
    let check2_min = bc.prop("check2MinAbsorbBnb");
    if !matches!(check2_min, JsVal::Undefined) && !num_in_range(&check2_min, 0.0, 100.0) {
        errors.push(
            "burstCooldown.check2MinAbsorbBnb 须为数值 [0,100]（批2 承接冷盘线 BNB）".to_string(),
        );
    }
    let c2_le_c1 = match js_lte_checked(&c2, &c1) {
        Ok(v) => v,
        Err(e) => return ValidationOutcome::from_thrown(e),
    };
    if c2_le_c1 {
        let c2s = match c2.js_to_string_checked() {
            Ok(s) => s,
            Err(e) => return ValidationOutcome::from_thrown(e),
        };
        let c1s = match c1.js_to_string_checked() {
            Ok(s) => s,
            Err(e) => return ValidationOutcome::from_thrown(e),
        };
        errors.push(format!(
            "burstCooldown.check2Sec({}) 必须大于 check1Sec({})——批2 观察段为空则快线/兜底永不可达",
            c2s, c1s
        ));
    }
    ValidationOutcome::from_errors(errors)
}

/// `validatePack(definition)`.
pub fn validate_pack(definition: &JsVal, key_sets: &FactorKeySets) -> ValidationOutcome {
    if !definition.is_plain_object() {
        return ValidationOutcome::from_errors(vec![
            "definition 须为对象（策略包：buyLegs/sellLegs/burstCooldown/modules）".to_string(),
        ]);
    }
    let mut errors = Vec::new();
    let unknown_keys: Vec<String> = definition
        .keys()
        .into_iter()
        .filter(|k| !PACK_TOP_KEYS.contains(&k.as_str()))
        .collect();
    if !unknown_keys.is_empty() {
        errors.push(format!(
            "definition 携带未知顶层键 {}（可用：{}）",
            unknown_keys.join("/"),
            PACK_TOP_KEYS.join("/")
        ));
    }
    let buy_legs = definition.prop("buyLegs");
    let buy_is_array = buy_legs.as_array().is_some();
    if !buy_is_array || buy_legs.as_array().map(|a| a.is_empty()).unwrap_or(true) {
        errors.push("buyLegs 必须是非空数组".to_string());
    } else {
        let out = validate_legs("buy", &buy_legs, key_sets);
        if let Some(t) = out.thrown {
            return ValidationOutcome::from_thrown(t);
        }
        errors.extend(out.errors);
    }
    let sell_legs = definition.prop("sellLegs");
    let sell_is_array = sell_legs.as_array().is_some();
    if !sell_is_array || sell_legs.as_array().map(|a| a.is_empty()).unwrap_or(true) {
        errors.push("sellLegs 必须是非空数组".to_string());
    } else {
        let out = validate_legs("sell", &sell_legs, key_sets);
        if let Some(t) = out.thrown {
            return ValidationOutcome::from_thrown(t);
        }
        errors.extend(out.errors);
    }
    let stall_close = definition.prop("stallClose");
    if !matches!(stall_close, JsVal::Undefined | JsVal::Null) {
        errors.push(format!("stallClose: {}", RETIRED_STALL_CLOSE));
    }
    let burst = definition.prop("burstCooldown");
    if !matches!(burst, JsVal::Undefined | JsVal::Null) {
        let out = validate_burst_cooldown_section(&burst);
        if let Some(t) = out.thrown {
            return ValidationOutcome::from_thrown(t);
        }
        errors.extend(out.errors);
    }
    let gate_policy = definition.prop("gatePolicy");
    if !matches!(gate_policy, JsVal::Undefined | JsVal::Null) {
        errors.push(format!("gatePolicy: {}", RETIRED_GATE_POLICY));
    }
    let modules = definition.prop("modules");
    if !matches!(modules, JsVal::Undefined | JsVal::Null) {
        if !modules.is_object_like() || modules.as_array().is_some() {
            errors.push("modules 段形状非法（须为对象：{模块名: 版本键}，键在场=模块启用）".to_string());
        } else {
            for (name, key) in modules.own_entries() {
                if let Err(msg) = assert_module_key(&name, &key) {
                    errors.push(format!("modules.{}: {}", name, msg));
                }
            }
            let unknown_mods: Vec<String> = modules
                .keys()
                .into_iter()
                .filter(|k| !MODULE_NAMES.contains(&k.as_str()))
                .collect();
            if !unknown_mods.is_empty() {
                errors.push(format!(
                    "modules 携带未知模块名 {}（可用：{}）",
                    unknown_mods.join("/"),
                    MODULE_NAMES.join("/")
                ));
            }
        }
    }
    // T242 pointType binding requires modules.pointType
    let pt_module_on = modules.is_plain_object() && !modules.prop("pointType").is_nullish();
    if !pt_module_on {
        if let Some(legs) = buy_legs.as_array() {
            if legs.iter().any(|l| {
                l.js_truthy()
                    && l.is_object_like()
                    && !l.prop("pointType").is_nullish()
            }) {
                errors.push(
                    "买腿携带 pointType 绑定但 modules.pointType 未启用（T242：腿↔点位类型绑定依赖类型路由，无模块=绑定无消费点）"
                        .to_string(),
                );
            }
        }
    }
    ValidationOutcome::from_errors(errors)
}

/// `validateExperimentPointTypes(pointTypes, packDefinition)`.
pub fn validate_experiment_point_types(
    point_types: &JsVal,
    pack_definition: Option<&JsVal>,
) -> ValidationOutcome {
    let mut errors = Vec::new();
    if let Err(msg) = resolve_point_type_override(point_types) {
        errors.push(msg);
    }
    let mods = match pack_definition {
        Some(pd) if pd.js_truthy() => pd.prop("modules"),
        _ => JsVal::Undefined,
    };
    let mods_ok = mods.is_plain_object()
        && !mods.as_array().is_some()
        && !mods.prop("pointType").is_nullish();
    if !mods_ok {
        errors.push(
            "引用策略包未启用 modules.pointType——点位类型激活覆盖无消费点（请换启用 pointType 的包，或不提交 pointTypes）"
                .to_string(),
        );
    }
    ValidationOutcome::from_errors(errors)
}

// Keep normalize_sell_kind link alive for callers importing from validate.
pub use super::normalize::normalize_sell_kind as _normalize_sell_kind;
