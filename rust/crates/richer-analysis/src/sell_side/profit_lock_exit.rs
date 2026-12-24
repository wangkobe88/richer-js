//! Profit-lock exit sell legs (`src/market-analysis/profit-lock-exit.js`, T360/T440).

use richer_strategy::JsVal;
use serde_json::{json, Value};

use crate::jsutil::{jval, num_str, prop, str_of};

pub const PROFIT_LOCK_HIGH_TIER_MIN_MCAP: f64 = 15.0;
pub const PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC: f64 = 90.0;
pub const PROFIT_LOCK_TIER_MCAP_KEY: &str = "mcapPeakBnb";
pub const PROFIT_LOCK_LEGACY_TIER_MCAP_KEY: &str = "marketCap";
pub const PROFIT_LOCK_DRAWDOWN_KEY: &str = "drawdownFromHighestSinceLastBuy";

#[derive(Debug, Clone, PartialEq)]
pub struct ProfitLockTier {
    pub id: &'static str,
    pub key: &'static str,
    pub min_mcap: Option<f64>,
    pub max_mcap: Option<f64>,
    pub drawdown_pct: f64,
    pub label: &'static str,
    pub name_label: &'static str,
}

pub const PROFIT_LOCK_MCAP_TIERS: [ProfitLockTier; 5] = [
    ProfitLockTier {
        id: "profitLockExitMega",
        key: "Mega",
        min_mcap: Some(40.0),
        max_mcap: None,
        drawdown_pct: -20.0,
        label: "极高市值≥40",
        name_label: "极高市值≥40",
    },
    ProfitLockTier {
        id: "profitLockExitUltra",
        key: "Ultra",
        min_mcap: Some(27.0),
        max_mcap: Some(40.0),
        drawdown_pct: -25.0,
        label: "超高市值27~40",
        name_label: "超高市值27~40",
    },
    ProfitLockTier {
        id: "profitLockExitHigh",
        key: "High",
        min_mcap: Some(15.0),
        max_mcap: Some(27.0),
        drawdown_pct: -30.0,
        label: "高市值15~27",
        name_label: "高市值15~27",
    },
    ProfitLockTier {
        id: "profitLockExitMid",
        key: "Mid",
        min_mcap: Some(10.0),
        max_mcap: Some(15.0),
        drawdown_pct: -40.0,
        label: "中高市值10~15",
        name_label: "中高市值10~15",
    },
    ProfitLockTier {
        id: "profitLockExitLow",
        key: "Low",
        min_mcap: None,
        max_mcap: Some(10.0),
        drawdown_pct: -45.0,
        label: "低市值<10",
        name_label: "低市值10以下",
    },
];

/// `tierClause(t)`.
pub fn tier_clause(t: &ProfitLockTier) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(min) = t.min_mcap {
        parts.push(format!("{} >= {}", PROFIT_LOCK_TIER_MCAP_KEY, num_str(min)));
    }
    if let Some(max) = t.max_mcap {
        parts.push(format!("{} < {}", PROFIT_LOCK_TIER_MCAP_KEY, num_str(max)));
    }
    parts.push(format!(
        "{} <= {}",
        PROFIT_LOCK_DRAWDOWN_KEY,
        num_str(t.drawdown_pct)
    ));
    parts.join(" AND ")
}

/// `buildProfitLockCondition(tiers = PROFIT_LOCK_MCAP_TIERS)`.
pub fn build_profit_lock_condition(tiers: &[ProfitLockTier]) -> String {
    let inner: Vec<String> = tiers
        .iter()
        .map(|t| format!("({})", tier_clause(t)))
        .collect();
    format!("({})", inner.join(" OR "))
}

/// `buildProfitLockCondition()` with default tiers.
pub fn build_profit_lock_condition_default() -> String {
    build_profit_lock_condition(&PROFIT_LOCK_MCAP_TIERS)
}

/// `isProfitLockExitCondition(condText)`.
pub fn is_profit_lock_exit_condition(cond_text: &str) -> bool {
    if !cond_text.contains(PROFIT_LOCK_DRAWDOWN_KEY) {
        return false;
    }
    if cond_text.contains(PROFIT_LOCK_TIER_MCAP_KEY) {
        return true;
    }
    cond_text.contains(PROFIT_LOCK_LEGACY_TIER_MCAP_KEY) && !cond_text.contains("boughtByPointType")
}

/// `profitLockTierBasis(condText)`.
pub fn profit_lock_tier_basis(cond_text: Option<&str>) -> &'static str {
    match cond_text {
        Some(s) if s.contains(PROFIT_LOCK_TIER_MCAP_KEY) => PROFIT_LOCK_TIER_MCAP_KEY,
        _ => PROFIT_LOCK_LEGACY_TIER_MCAP_KEY,
    }
}

fn description(i: usize, t: &ProfitLockTier) -> String {
    format!(
        "【T440 高点回撤锁利拆分腿 {}/5：{} 档】2026-12-21 用户裁定「『从最高点下跌止损臂』中的市值，依然改成买入后最高市值，而不是当前市值，也把这一个卖出臂，拆分成多个」——分档基准=买入后最高市值 mcapPeakBnb（FA 持仓期峰市值，T107 键），{} 档自峰回撤 drawdownFromHighestSinceLastBuy <= {}% → 确认窗 1500ms·3tick·上限 60s 后全清（全策略可用：不限定买入点类型；priority 0 / cards:'all'）。原 T360 五档 OR 单腿 profitLockExit 拆成五条互斥卖腿之一（逐帧等价）。门层分档豁免按 mcapPeakBnb：<15 低两档任何过滤门不拦（exempt=profit_lock）；≥15 高三档仅币龄 tokenAgeSec ≤90s 时豁免 famous/smart/machine 三在场门（late_pit 的 famous/smart 拦截保留）。条件引用 mcapPeakBnb + drawdownFromHighestSinceLastBuy → sell-gate-layer / classifyExitKind 按签名识别（归 mm_exit）。",
        i + 1,
        t.label,
        t.label,
        num_str(t.drawdown_pct)
    )
}

/// Tier object as JSON (keys `id,key,minMcap,maxMcap,drawdownPct,label,nameLabel`).
pub fn tier_to_json(t: &ProfitLockTier) -> Value {
    json!({
        "id": t.id,
        "key": t.key,
        "minMcap": t.min_mcap.map(|v| json_num(v)).unwrap_or(Value::Null),
        "maxMcap": t.max_mcap.map(|v| json_num(v)).unwrap_or(Value::Null),
        "drawdownPct": json_num(t.drawdown_pct),
        "label": t.label,
        "nameLabel": t.name_label,
    })
}

fn json_num(v: f64) -> Value {
    if v.fract() == 0.0 && v.abs() <= 9_007_199_254_740_991.0 {
        Value::Number(serde_json::Number::from(v as i64))
    } else {
        serde_json::Number::from_f64(v)
            .map(Value::Number)
            .unwrap_or(Value::Null)
    }
}

/// `PROFIT_LOCK_MCAP_TIERS` JSON.
pub fn profit_lock_mcap_tiers_json() -> Value {
    Value::Array(PROFIT_LOCK_MCAP_TIERS.iter().map(tier_to_json).collect())
}

/// One sell leg object as JSON.
pub fn sell_leg_to_json(t: &ProfitLockTier, index: usize) -> Value {
    json!({
        "id": t.id,
        "name": format!("高点回撤锁利-{}-即刻全清", t.name_label),
        "action": "sell",
        "cards": "all",
        "priority": 0,
        "condition": tier_clause(t),
        "bypassDebounce": false,
        "sellDebounce": {"debounceMs": 1500, "minTicks": 3, "maxWaitMs": 60000},
        "cooldownSec": null,
        "maxExecutions": null,
        "description": description(index, t),
    })
}

/// `PROFIT_LOCK_SELL_LEGS` JSON.
pub fn profit_lock_sell_legs_json() -> Value {
    Value::Array(
        PROFIT_LOCK_MCAP_TIERS
            .iter()
            .enumerate()
            .map(|(i, t)| sell_leg_to_json(t, i))
            .collect(),
    )
}

/// Value-level `isProfitLockExitCondition(condText)`: falsy → false; truthy non-string
/// throws in JS (`condText.includes is not a function`).
pub fn is_profit_lock_exit_condition_value(v: &JsVal) -> Result<bool, String> {
    if !v.js_truthy() {
        return Ok(false);
    }
    match v {
        JsVal::String(s) => Ok(is_profit_lock_exit_condition(s)),
        _ => Err(format!(
            "{} is not a function",
            v.js_to_string()
        ))
    }
}

/// Value-level `profitLockTierBasis(condText)`; returns the JsVal property string
/// `'mcapPeakBnb'` / `'marketCap'`.
pub fn profit_lock_tier_basis_value(v: &JsVal) -> JsVal {
    if !v.js_truthy() {
        return JsVal::str(PROFIT_LOCK_LEGACY_TIER_MCAP_KEY);
    }
    if let JsVal::String(s) = v {
        if s.contains(PROFIT_LOCK_TIER_MCAP_KEY) {
            return JsVal::str(PROFIT_LOCK_TIER_MCAP_KEY);
        }
        return JsVal::str(PROFIT_LOCK_LEGACY_TIER_MCAP_KEY);
    }
    // Non-string truthy receiver would throw in JS; typed callers use strings.
    JsVal::str(PROFIT_LOCK_LEGACY_TIER_MCAP_KEY)
}

/// Generic Value-level `buildProfitLockCondition(tiersArg)` where `tiersArg` is
/// `Undefined` (default param) or an array of tier objects.
pub fn build_profit_lock_condition_value(tiers: Option<&JsVal>) -> Result<String, String> {
    match tiers {
        None | Some(JsVal::Undefined) => Ok(build_profit_lock_condition_default()),
        Some(JsVal::Array(items)) => {
            let mut parts: Vec<String> = Vec::new();
            for t in items.iter() {
                let mut ps: Vec<String> = Vec::new();
                let min = prop(t, "minMcap");
                if !min.is_nullish() {
                    ps.push(format!(
                        "{} >= {}",
                        PROFIT_LOCK_TIER_MCAP_KEY,
                        str_of(&min)
                    ));
                }
                let max = prop(t, "maxMcap");
                if !max.is_nullish() {
                    ps.push(format!(
                        "{} < {}",
                        PROFIT_LOCK_TIER_MCAP_KEY,
                        str_of(&max)
                    ));
                }
                let dd = prop(t, "drawdownPct");
                ps.push(format!(
                    "{} <= {}",
                    PROFIT_LOCK_DRAWDOWN_KEY,
                    str_of(&dd)
                ));
                parts.push(format!("({})", ps.join(" AND ")));
            }
            Ok(format!("({})", parts.join(" OR ")))
        }
        Some(JsVal::Null) => Err("Cannot read properties of null (reading 'map')".to_string()),
        Some(other) => Err(format!(
            "tiers.map is not a function ({})",
            other.js_to_string()
        )),
    }
}

/// Typed wrapper for fixture: default tiers JSON.
pub fn tiers_value() -> Value {
    jval(&JsVal::object_from(Vec::new()))
}
