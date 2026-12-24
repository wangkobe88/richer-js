//! Legacy factor sell filter (`src/trading-engine/core/factor-sell-filter.js`).

use richer_core::fa_shared_constants::is_market_maker_buy_type;
use richer_strategy::JsVal;
use serde_json::Value;

use crate::jsutil::*;

/// `STALL_SIGNATURE_FACTOR` from `stall-sell-leg.js` L27.
/// NOTE (spec N3): stall-sell-leg ownership is pending; single analysis-side source for now.
pub const STALL_SIGNATURE_FACTOR: &str = "idleSecSinceLastSubstantialTick";

pub const MM_LOSS_BROKEN_GAP64_PCT: f64 = 75.0;
pub const MM_LOSS_BROKEN_IDLE_SEC: f64 = 55.0;
pub const DOWNTREND_CONFIRM_SEC: f64 = 15.0;
pub const DOWNTREND_CONFIRM_DEPTH_PCT: f64 = 15.0;

pub const FAMOUS_DEFAULT_MIN_PROFIT_PCT: f64 = 50.0;
pub const FAMOUS_DEFAULT_ALMOST_LAUNCH_PCT: f64 = 10.0;
pub const FAMOUS_DEFAULT_CHEAP_EXIT_BUY_BNB: f64 = 0.2;
pub const FAMOUS_DEFAULT_MAX_SINCE_BUY_SEC: f64 = 180.0;
pub const FAMOUS_DEFAULT_SELL_RELEASE_BNB: f64 = 0.4;
pub const FAMOUS_DEFAULT_RELEASE_NO_BUY_SEC: f64 = 180.0;

pub const SMART_DEFAULT_MAX_SINCE_BUY_SEC: f64 = 180.0;
pub const SMART_DEFAULT_SELL_RELEASE_BNB: f64 = 0.4;
pub const SMART_DEFAULT_RELEASE_NO_BUY_SEC: f64 = 180.0;
pub const SMART_DEFAULT_UNWOUND_RELEASE_PCT: f64 = 20.0;

pub const MACHINE_DEFAULT_MIN_NET_BUY_BNB: f64 = 0.2;
pub const MACHINE_DEFAULT_MAX_CHG30_PCT: f64 = 0.0;

pub const RECOVERY_DEFAULT_MIN_PEAK_PROFIT_PCT: f64 = 80.0;
pub const RECOVERY_DEFAULT_MAX_LAUNCH_PCT: f64 = 40.0;
pub const RECOVERY_DEFAULT_MIN_CHG5_PCT: f64 = 0.0;

const FSF_KEYS: [&str; 6] = [
    "minProfitPct",
    "almostLaunchPct",
    "cheapExitBuyBnb",
    "maxSinceBuySec",
    "sellReleaseBnb",
    "releaseNoBuySec",
];
const SMART_KEYS: [&str; 4] = [
    "maxSinceBuySec",
    "sellReleaseBnb",
    "releaseNoBuySec",
    "unwoundReleasePct",
];
const MACHINE_KEYS: [&str; 2] = ["minNetBuyBnb", "maxChg30Pct"];
const RECOVERY_KEYS: [&str; 3] = ["minPeakProfitPct", "maxLaunchPct", "minChg5Pct"];

fn jnum_jsval(x: f64) -> JsVal {
    JsVal::Number(x)
}

fn strict_nonneg_finite(v: &JsVal) -> bool {
    matches!(v, JsVal::Number(n) if n.is_finite() && *n >= 0.0)
}

fn strict_finite(v: &JsVal) -> bool {
    matches!(v, JsVal::Number(n) if n.is_finite())
}

fn normalize_smart_hold(raw: &JsVal) -> Result<JsVal, String> {
    if raw.is_nullish() {
        return Ok(JsVal::object_pairs([
            ("enabled", JsVal::Bool(true)),
            ("maxSinceBuySec", jnum_jsval(SMART_DEFAULT_MAX_SINCE_BUY_SEC)),
            ("sellReleaseBnb", jnum_jsval(SMART_DEFAULT_SELL_RELEASE_BNB)),
            ("releaseNoBuySec", jnum_jsval(SMART_DEFAULT_RELEASE_NO_BUY_SEC)),
            ("unwoundReleasePct", jnum_jsval(SMART_DEFAULT_UNWOUND_RELEASE_PCT)),
        ]));
    }
    if !is_object_like(raw) || matches!(raw, JsVal::Array(_)) {
        return Err(format!(
            "factorSellFilter.smartHold 必须是对象（enabled/maxSinceBuySec/sellReleaseBnb/releaseNoBuySec/unwoundReleasePct），实际 {}",
            raw.js_json_stringify()
        ));
    }
    let mut entries: Vec<(String, JsVal)> = vec![
        ("enabled".to_string(), JsVal::Bool(true)),
        ("maxSinceBuySec".to_string(), jnum_jsval(SMART_DEFAULT_MAX_SINCE_BUY_SEC)),
        ("sellReleaseBnb".to_string(), jnum_jsval(SMART_DEFAULT_SELL_RELEASE_BNB)),
        ("releaseNoBuySec".to_string(), jnum_jsval(SMART_DEFAULT_RELEASE_NO_BUY_SEC)),
        ("unwoundReleasePct".to_string(), jnum_jsval(SMART_DEFAULT_UNWOUND_RELEASE_PCT)),
    ];
    for (k, v) in raw.own_entries() {
        if k == "enabled" {
            match v {
                JsVal::Bool(_) => {
                    if let Some(p) = entries.iter().position(|(ek, _)| ek == "enabled") {
                        entries[p].1 = v;
                    }
                }
                _ => {
                    return Err(format!(
                        "factorSellFilter.smartHold.enabled 非法值 {}（须 bool）",
                        v.js_json_stringify()
                    ))
                }
            }
            continue;
        }
        if !SMART_KEYS.contains(&k.as_str()) {
            return Err(format!(
                "factorSellFilter.smartHold 未知键 \"{}\"（仅支持 enabled/{}）",
                k,
                SMART_KEYS.join("/")
            ));
        }
        if !strict_nonneg_finite(&v) {
            return Err(format!(
                "factorSellFilter.smartHold.{} 非法值 {}（须有限数 ≥0）",
                k,
                v.js_json_stringify()
            ));
        }
        if k == "unwoundReleasePct" {
            if let JsVal::Number(n) = v {
                if n > 100.0 {
                    return Err(format!(
                        "factorSellFilter.smartHold.unwoundReleasePct 非法值 {}（须 0~100；0=关）",
                        v.js_json_stringify()
                    ));
                }
            }
        }
        let p = entries.iter().position(|(ek, _)| *ek == k).unwrap_or(entries.len());
        if p < entries.len() {
            entries[p].1 = v;
        } else {
            entries.push((k, v));
        }
    }
    Ok(JsVal::object_from(entries))
}

fn normalize_machine_hold(raw: &JsVal) -> Result<JsVal, String> {
    if raw.is_nullish() {
        return Ok(JsVal::object_pairs([
            ("enabled", JsVal::Bool(false)),
            ("minNetBuyBnb", jnum_jsval(MACHINE_DEFAULT_MIN_NET_BUY_BNB)),
            ("maxChg30Pct", jnum_jsval(MACHINE_DEFAULT_MAX_CHG30_PCT)),
        ]));
    }
    if !is_object_like(raw) || matches!(raw, JsVal::Array(_)) {
        return Err(format!(
            "factorSellFilter.machineHold 必须是对象（enabled/minNetBuyBnb/maxChg30Pct），实际 {}",
            raw.js_json_stringify()
        ));
    }
    let mut entries: Vec<(String, JsVal)> = vec![
        ("enabled".to_string(), JsVal::Bool(true)),
        ("minNetBuyBnb".to_string(), jnum_jsval(MACHINE_DEFAULT_MIN_NET_BUY_BNB)),
        ("maxChg30Pct".to_string(), jnum_jsval(MACHINE_DEFAULT_MAX_CHG30_PCT)),
    ];
    for (k, v) in raw.own_entries() {
        if k == "enabled" {
            match v {
                JsVal::Bool(_) => {
                    if let Some(p) = entries.iter().position(|(ek, _)| ek == "enabled") {
                        entries[p].1 = v;
                    }
                }
                _ => {
                    return Err(format!(
                        "factorSellFilter.machineHold.enabled 非法值 {}（须 bool）",
                        v.js_json_stringify()
                    ))
                }
            }
            continue;
        }
        if !MACHINE_KEYS.contains(&k.as_str()) {
            return Err(format!(
                "factorSellFilter.machineHold 未知键 \"{}\"（仅支持 enabled/minNetBuyBnb/maxChg30Pct）",
                k
            ));
        }
        if !strict_finite(&v) {
            return Err(format!(
                "factorSellFilter.machineHold.{} 非法值 {}（须有限数）",
                k,
                v.js_json_stringify()
            ));
        }
        let p = entries.iter().position(|(ek, _)| *ek == k).unwrap_or(entries.len());
        if p < entries.len() {
            entries[p].1 = v;
        } else {
            entries.push((k, v));
        }
    }
    Ok(JsVal::object_from(entries))
}

fn normalize_recovery_hold(raw: &JsVal) -> Result<JsVal, String> {
    if raw.is_nullish() {
        return Ok(JsVal::object_pairs([
            ("enabled", JsVal::Bool(true)),
            ("minPeakProfitPct", jnum_jsval(RECOVERY_DEFAULT_MIN_PEAK_PROFIT_PCT)),
            ("maxLaunchPct", jnum_jsval(RECOVERY_DEFAULT_MAX_LAUNCH_PCT)),
            ("minChg5Pct", jnum_jsval(RECOVERY_DEFAULT_MIN_CHG5_PCT)),
        ]));
    }
    if !is_object_like(raw) || matches!(raw, JsVal::Array(_)) {
        return Err(format!(
            "factorSellFilter.recoveryHold 必须是对象（enabled/minPeakProfitPct/maxLaunchPct/minChg5Pct），实际 {}",
            raw.js_json_stringify()
        ));
    }
    let mut entries: Vec<(String, JsVal)> = vec![
        ("enabled".to_string(), JsVal::Bool(true)),
        ("minPeakProfitPct".to_string(), jnum_jsval(RECOVERY_DEFAULT_MIN_PEAK_PROFIT_PCT)),
        ("maxLaunchPct".to_string(), jnum_jsval(RECOVERY_DEFAULT_MAX_LAUNCH_PCT)),
        ("minChg5Pct".to_string(), jnum_jsval(RECOVERY_DEFAULT_MIN_CHG5_PCT)),
    ];
    for (k, v) in raw.own_entries() {
        if k == "enabled" {
            match v {
                JsVal::Bool(_) => {
                    if let Some(p) = entries.iter().position(|(ek, _)| ek == "enabled") {
                        entries[p].1 = v;
                    }
                }
                _ => {
                    return Err(format!(
                        "factorSellFilter.recoveryHold.enabled 非法值 {}（须 bool）",
                        v.js_json_stringify()
                    ))
                }
            }
            continue;
        }
        if !RECOVERY_KEYS.contains(&k.as_str()) {
            return Err(format!(
                "factorSellFilter.recoveryHold 未知键 \"{}\"（仅支持 enabled/minPeakProfitPct/maxLaunchPct/minChg5Pct）",
                k
            ));
        }
        if !strict_finite(&v) {
            return Err(format!(
                "factorSellFilter.recoveryHold.{} 非法值 {}（须有限数）",
                k,
                v.js_json_stringify()
            ));
        }
        if k != "minChg5Pct" {
            if let JsVal::Number(n) = v {
                if n < 0.0 {
                    return Err(format!(
                        "factorSellFilter.recoveryHold.{} 非法值 {}（须 ≥0）",
                        k,
                        v.js_json_stringify()
                    ));
                }
            }
        }
        let p = entries.iter().position(|(ek, _)| *ek == k).unwrap_or(entries.len());
        if p < entries.len() {
            entries[p].1 = v;
        } else {
            entries.push((k, v));
        }
    }
    Ok(JsVal::object_from(entries))
}

fn famous_defaults() -> Vec<(String, JsVal)> {
    vec![
        ("minProfitPct".to_string(), jnum_jsval(FAMOUS_DEFAULT_MIN_PROFIT_PCT)),
        ("almostLaunchPct".to_string(), jnum_jsval(FAMOUS_DEFAULT_ALMOST_LAUNCH_PCT)),
        ("cheapExitBuyBnb".to_string(), jnum_jsval(FAMOUS_DEFAULT_CHEAP_EXIT_BUY_BNB)),
        ("maxSinceBuySec".to_string(), jnum_jsval(FAMOUS_DEFAULT_MAX_SINCE_BUY_SEC)),
        ("sellReleaseBnb".to_string(), jnum_jsval(FAMOUS_DEFAULT_SELL_RELEASE_BNB)),
        ("releaseNoBuySec".to_string(), jnum_jsval(FAMOUS_DEFAULT_RELEASE_NO_BUY_SEC)),
    ]
}

/// `normalizeFactorSellFilterConfig(raw)`: `Ok(None)` = normalized null; `Err(msg)` = error object.
pub fn normalize_factor_sell_filter_config(raw: &JsVal) -> Result<Option<JsVal>, String> {
    if raw.is_nullish() {
        return Ok(None);
    }
    if !is_object_like(raw) || matches!(raw, JsVal::Array(_)) {
        return Err(format!(
            "factorSellFilter 必须是对象（键：enabled/famousHold/smartHold/recoveryHold/machineHold），实际 {}",
            raw.js_json_stringify()
        ));
    }
    for (k, _) in raw.own_entries() {
        if k != "enabled"
            && k != "famousHold"
            && k != "smartHold"
            && k != "recoveryHold"
            && k != "machineHold"
        {
            return Err(format!(
                "factorSellFilter 未知键 \"{}\"（仅支持 enabled/famousHold/smartHold/recoveryHold/machineHold）",
                k
            ));
        }
    }
    let enabled = prop(raw, "enabled");
    if matches!(enabled, JsVal::Undefined | JsVal::Null) {
        return Err("factorSellFilter.enabled 缺失（显式 true 开启；删整段=关）".to_string());
    }
    if !matches!(enabled, JsVal::Bool(_)) {
        return Err(format!(
            "factorSellFilter.enabled 非法值 {}（须 bool）",
            enabled.js_json_stringify()
        ));
    }
    if matches!(enabled, JsVal::Bool(false)) {
        return Ok(None);
    }
    let fh_raw = prop(raw, "famousHold");
    if fh_raw.is_nullish() {
        let sh0 = normalize_smart_hold(&prop(raw, "smartHold"))?;
        let rh0 = normalize_recovery_hold(&prop(raw, "recoveryHold"))?;
        let mh0 = normalize_machine_hold(&prop(raw, "machineHold"))?;
        return Ok(Some(JsVal::object_pairs([
            ("enabled", JsVal::Bool(true)),
            ("famousHold", JsVal::object_from(famous_defaults())),
            ("smartHold", sh0),
            ("recoveryHold", rh0),
            ("machineHold", mh0),
        ])));
    }
    if !is_object_like(&fh_raw) || matches!(fh_raw, JsVal::Array(_)) {
        return Err(format!(
            "factorSellFilter.famousHold 必须是对象（minProfitPct/almostLaunchPct/cheapExitBuyBnb/maxSinceBuySec/sellReleaseBnb/releaseNoBuySec），实际 {}",
            fh_raw.js_json_stringify()
        ));
    }
    if fh_raw.has_own("arms") {
        return Err("factorSellFilter.famousHold.arms 已退役（T157c 管辖门简化：所有卖出臂统一过门，管辖判定=profitPercent ≥ minProfitPct 本身，不再按腿条件文本圈定）——请删除 arms 键".to_string());
    }
    let mut out: Vec<(String, JsVal)> = famous_defaults();
    for (k, v) in fh_raw.own_entries() {
        if !FSF_KEYS.contains(&k.as_str()) {
            return Err(format!(
                "factorSellFilter.famousHold 未知键 \"{}\"（仅支持 minProfitPct/almostLaunchPct/cheapExitBuyBnb/maxSinceBuySec/sellReleaseBnb/releaseNoBuySec）",
                k
            ));
        }
        if !strict_nonneg_finite(&v) {
            return Err(format!(
                "factorSellFilter.famousHold.{} 非法值 {}（须有限数 ≥0）",
                k,
                v.js_json_stringify()
            ));
        }
        let p = out.iter().position(|(ek, _)| *ek == k).unwrap_or(out.len());
        if p < out.len() {
            out[p].1 = v;
        } else {
            out.push((k, v));
        }
    }
    let sh = normalize_smart_hold(&prop(raw, "smartHold"))?;
    let rh = normalize_recovery_hold(&prop(raw, "recoveryHold"))?;
    let mh = normalize_machine_hold(&prop(raw, "machineHold"))?;
    Ok(Some(JsVal::object_pairs([
        ("enabled", JsVal::Bool(true)),
        ("famousHold", JsVal::object_from(out)),
        ("smartHold", sh),
        ("recoveryHold", rh),
        ("machineHold", mh),
    ])))
}

/// Value-level result for fixtures: `{normalized}` or `{error}`.
pub fn normalize_factor_sell_filter_config_value(raw: &JsVal) -> Value {
    match normalize_factor_sell_filter_config(raw) {
        Ok(None) => jobj(vec![("normalized", Value::Null)]),
        Ok(Some(v)) => jobj(vec![("normalized", jval(&v))]),
        Err(e) => jobj(vec![("error", Value::String(e))]),
    }
}

#[derive(Debug, Clone)]
pub struct JudgeFactorSellFilterResult {
    pub blocked: bool,
    pub rule: Option<&'static str>,
    /// `JsVal::Null` or info object.
    pub info: JsVal,
}

impl JudgeFactorSellFilterResult {
    pub fn to_value(&self) -> Value {
        jobj(vec![
            ("blocked", Value::Bool(self.blocked)),
            (
                "rule",
                match self.rule {
                    Some(r) => Value::String(r.to_string()),
                    None => Value::Null,
                },
            ),
            ("info", jval(&self.info)),
        ])
    }
}

/// `judgeFactorSellFilter(config, factors, leg)`.
pub fn judge_factor_sell_filter(
    config: &JsVal,
    factors: &JsVal,
    leg: Option<&JsVal>,
) -> JudgeFactorSellFilterResult {
    let fh = prop(config, "famousHold");
    let sh = prop(config, "smartHold");
    let rh = prop(config, "recoveryHold");
    let mh = prop(config, "machineHold");
    if !fh.js_truthy() {
        return JudgeFactorSellFilterResult {
            blocked: false,
            rule: None,
            info: JsVal::Null,
        };
    }
    let f_truthy = factors.js_truthy();
    let fget = |k: &str| -> JsVal {
        if f_truthy {
            prop(factors, k)
        } else {
            JsVal::Undefined
        }
    };
    let pp = fget("profitPercent");
    let since_last = fget("sinceLastFamousBigBuySec");
    let recent_sell = fget("recentFamousSellBnb");
    let smart_since_last = fget("sinceLastSmartBigBuySec");
    let smart_recent_sell = fget("recentSmartSellBnb");
    let peak_pct = fget("peakProfitPct");
    let cur_vs_launch = fget("currentVsLaunchPct");
    let chg5 = fget("chg5Pct");
    let chg30 = fget("chg30Pct");
    let mach_net = fget("machineNetBuy180");
    let near_buy = fget("sinceEntryFamousNearLaunchBuyBnb");

    let cond_text = leg_condition_text(leg);
    let stall_arm_jurisdiction = matches!(&cond_text, Some(t) if t.contains(STALL_SIGNATURE_FACTOR));

    let sh_truthy = sh.js_truthy();
    let rh_truthy = rh.js_truthy();
    let mh_truthy = mh.js_truthy();
    let fh_prop = |k: &str| prop(&fh, k);
    let sh_prop = |k: &str| prop(&sh, k);
    let rh_prop = |k: &str| prop(&rh, k);
    let mh_prop = |k: &str| prop(&mh, k);
    let nn = |v: JsVal| if v.is_nullish() { JsVal::Null } else { v };
    let opt_section = |section_truthy: bool, v: JsVal| if section_truthy { v } else { JsVal::Null };

    let bought_ptype = fget("boughtByPointType");
    let gap64 = fget("blockGapLe1Pct64");
    let idle_sub = fget("idleSecSinceLastSubstantialTick");

    let mm_loss_broken_exempt = matches!(&bought_ptype, JsVal::String(s) if is_market_maker_buy_type(s))
        && matches!(&pp, JsVal::Number(n) if n.is_finite() && *n < 0.0)
        && (matches!(&gap64, JsVal::Number(n) if n.is_finite() && *n < MM_LOSS_BROKEN_GAP64_PCT)
            || matches!(&idle_sub, JsVal::Number(n) if n.is_finite() && *n >= MM_LOSS_BROKEN_IDLE_SEC));

    let fall_sec = fget("fallLegSecAfterEntry");
    let fall_depth = fget("fallLegDepthPctAfterEntry");
    let downtrend_leg_signature = matches!(&cond_text, Some(t) if t.contains("fallLegSec"));
    let downtrend_confirmed_exempt = matches!(&pp, JsVal::Number(n) if n.is_finite() && *n <= 0.0)
        && matches!(&fall_sec, JsVal::Number(n) if n.is_finite() && *n >= DOWNTREND_CONFIRM_SEC)
        && matches!(&fall_depth, JsVal::Number(n) if n.is_finite() && *n >= DOWNTREND_CONFIRM_DEPTH_PCT);
    let downtrend_jurisdiction = downtrend_leg_signature || downtrend_confirmed_exempt;

    let mut recovery_hit = false;
    if rh_truthy && rh_prop("enabled").js_truthy() && !stall_arm_jurisdiction {
        recovery_hit = matches!(&peak_pct, JsVal::Number(n) if n.is_finite())
            && js_gte(&peak_pct, &rh_prop("minPeakProfitPct"))
            && matches!(&cur_vs_launch, JsVal::Number(n) if n.is_finite())
            && js_lte(&cur_vs_launch, &rh_prop("maxLaunchPct"))
            && matches!(&chg5, JsVal::Number(n) if n.is_finite())
            && js_gt(&chg5, &rh_prop("minChg5Pct"));
    }

    let pp_governed = matches!(&pp, JsVal::Number(n) if n.is_finite())
        && js_gte(&pp, &fh_prop("minProfitPct"));
    let cur_vs_governed = matches!(&cur_vs_launch, JsVal::Number(n) if n.is_finite())
        && js_gte(&cur_vs_launch, &fh_prop("almostLaunchPct"));

    let mut info_entries: Vec<(String, JsVal)> = vec![
        ("profitPercent".to_string(), nn(pp.clone())),
        ("sinceLastFamousBigBuySec".to_string(), nn(since_last.clone())),
        ("recentFamousSellBnb".to_string(), nn(recent_sell.clone())),
        ("minProfitPct".to_string(), fh_prop("minProfitPct")),
        ("almostLaunchPct".to_string(), fh_prop("almostLaunchPct")),
        ("cheapExitBuyBnb".to_string(), fh_prop("cheapExitBuyBnb")),
        (
            "sinceEntryFamousNearLaunchBuyBnb".to_string(),
            nn(near_buy.clone()),
        ),
        ("maxSinceBuySec".to_string(), fh_prop("maxSinceBuySec")),
        ("sellReleaseBnb".to_string(), fh_prop("sellReleaseBnb")),
        (
            "sinceLastSmartBigBuySec".to_string(),
            nn(smart_since_last.clone()),
        ),
        ("recentSmartSellBnb".to_string(), nn(smart_recent_sell.clone())),
        (
            "smartHoldEnabled".to_string(),
            JsVal::Bool(sh_truthy && sh_prop("enabled").js_truthy()),
        ),
        (
            "smartMaxSinceBuySec".to_string(),
            opt_section(sh_truthy, sh_prop("maxSinceBuySec")),
        ),
        (
            "smartSellReleaseBnb".to_string(),
            opt_section(sh_truthy, sh_prop("sellReleaseBnb")),
        ),
        (
            "stallArmJurisdiction".to_string(),
            JsVal::Bool(stall_arm_jurisdiction),
        ),
        (
            "recoveryHoldEnabled".to_string(),
            JsVal::Bool(rh_truthy && rh_prop("enabled").js_truthy()),
        ),
        ("peakProfitPct".to_string(), nn(peak_pct.clone())),
        (
            "currentVsLaunchPct".to_string(),
            nn(cur_vs_launch.clone()),
        ),
        ("chg5Pct".to_string(), nn(chg5.clone())),
        (
            "recoveryMinPeakProfitPct".to_string(),
            opt_section(rh_truthy, rh_prop("minPeakProfitPct")),
        ),
        (
            "recoveryMaxLaunchPct".to_string(),
            opt_section(rh_truthy, rh_prop("maxLaunchPct")),
        ),
        (
            "recoveryMinChg5Pct".to_string(),
            opt_section(rh_truthy, rh_prop("minChg5Pct")),
        ),
        (
            "machineHoldEnabled".to_string(),
            JsVal::Bool(mh_truthy && mh_prop("enabled").js_truthy()),
        ),
        ("machineNetBuy180".to_string(), nn(mach_net.clone())),
        ("chg30Pct".to_string(), nn(chg30.clone())),
        (
            "machineMinNetBuyBnb".to_string(),
            opt_section(mh_truthy, mh_prop("minNetBuyBnb")),
        ),
        (
            "machineMaxChg30Pct".to_string(),
            opt_section(mh_truthy, mh_prop("maxChg30Pct")),
        ),
        ("boughtByPointType".to_string(), nn(bought_ptype.clone())),
        ("blockGapLe1Pct64".to_string(), nn(gap64.clone())),
        (
            "idleSecSinceLastSubstantialTick".to_string(),
            nn(idle_sub.clone()),
        ),
        (
            "mmLossBrokenExempt".to_string(),
            JsVal::Bool(mm_loss_broken_exempt),
        ),
        (
            "fallLegSec".to_string(),
            if f_truthy {
                nn(fget("fallLegSec"))
            } else {
                JsVal::Null
            },
        ),
        (
            "fallLegDepthPct".to_string(),
            if f_truthy {
                nn(fget("fallLegDepthPct"))
            } else {
                JsVal::Null
            },
        ),
        ("fallLegSecAfterEntry".to_string(), nn(fall_sec.clone())),
        (
            "fallLegDepthPctAfterEntry".to_string(),
            nn(fall_depth.clone()),
        ),
        (
            "downtrendJurisdiction".to_string(),
            JsVal::Bool(downtrend_jurisdiction),
        ),
        (
            "downtrendConfirmedExempt".to_string(),
            JsVal::Bool(downtrend_confirmed_exempt),
        ),
    ];

    if !pp_governed && !cur_vs_governed {
        return JudgeFactorSellFilterResult {
            blocked: recovery_hit,
            rule: if recovery_hit {
                Some("recovery_hold")
            } else {
                None
            },
            info: JsVal::object_from(info_entries),
        };
    }

    let famous_circ = fget("famousCopyWalletCircPct");
    let since_any_buy = fget("sinceLastFamousAnyBuySec");
    info_entries.push((
        "famousCopyWalletCircPct".to_string(),
        nn(famous_circ.clone()),
    ));
    info_entries.push((
        "sinceLastFamousAnyBuySec".to_string(),
        nn(since_any_buy.clone()),
    ));
    info_entries.push(("releaseNoBuySec".to_string(), fh_prop("releaseNoBuySec")));
    let smart_circ = fget("smartCopyWalletCircPct");
    let smart_any_buy = fget("sinceLastSmartAnyBuySec");
    info_entries.push((
        "smartCopyWalletCircPct".to_string(),
        nn(smart_circ.clone()),
    ));
    info_entries.push((
        "sinceLastSmartAnyBuySec".to_string(),
        nn(smart_any_buy.clone()),
    ));
    info_entries.push((
        "smartReleaseNoBuySec".to_string(),
        opt_section(sh_truthy, sh_prop("releaseNoBuySec")),
    ));

    let famous_cheap_exit = js_gt(&fh_prop("cheapExitBuyBnb"), &JsVal::Number(0.0))
        && matches!(&near_buy, JsVal::Number(n) if n.is_finite())
        && js_gte(&near_buy, &fh_prop("cheapExitBuyBnb"))
        && matches!(&recent_sell, JsVal::Number(n) if n.is_finite())
        && js_gt(&recent_sell, &JsVal::Number(0.0));
    let famous_state_hit = js_gt(&fh_prop("releaseNoBuySec"), &JsVal::Number(0.0))
        && matches!(&famous_circ, JsVal::Number(n) if n.is_finite() && *n > 0.0)
        && fresh_within(&since_any_buy, &fh_prop("releaseNoBuySec"));
    let famous_hit = !mm_loss_broken_exempt
        && !downtrend_jurisdiction
        && !famous_cheap_exit
        && (!released(&recent_sell, &fh_prop("sellReleaseBnb")) || famous_state_hit)
        && (fresh_within(&since_last, &fh_prop("maxSinceBuySec")) || famous_state_hit);

    let smart_enabled = sh_truthy && sh_prop("enabled").js_truthy();
    let smart_state_hit = smart_enabled
        && js_gt(&sh_prop("releaseNoBuySec"), &JsVal::Number(0.0))
        && matches!(&smart_circ, JsVal::Number(n) if n.is_finite() && *n > 0.0)
        && fresh_within(&smart_any_buy, &sh_prop("releaseNoBuySec"));
    let smart_hit = if smart_enabled {
        !mm_loss_broken_exempt
            && !downtrend_jurisdiction
            && (!released(&smart_recent_sell, &sh_prop("sellReleaseBnb")) || smart_state_hit)
            && (fresh_within(&smart_since_last, &sh_prop("maxSinceBuySec")) || smart_state_hit)
    } else {
        false
    };
    let machine_hit = if mh_truthy && mh_prop("enabled").js_truthy() {
        matches!(&mach_net, JsVal::Number(n) if n.is_finite())
            && js_gte(&mach_net, &mh_prop("minNetBuyBnb"))
            && matches!(&chg30, JsVal::Number(n) if n.is_finite())
            && js_lte(&chg30, &mh_prop("maxChg30Pct"))
    } else {
        false
    };

    let info = JsVal::object_from(info_entries);
    let rule = if famous_hit {
        Some("famous_hold")
    } else if smart_hit {
        Some("smart_hold")
    } else if machine_hit {
        Some("machine_hold")
    } else if recovery_hit {
        Some("recovery_hold")
    } else {
        None
    };
    JudgeFactorSellFilterResult {
        blocked: rule.is_some(),
        rule,
        info,
    }
}

/// Convenience wrapper accepting `Option<&JsVal>` config (null → early-return).
pub fn judge_factor_sell_filter_opt(
    config: Option<&JsVal>,
    factors: &JsVal,
    leg: Option<&JsVal>,
) -> JudgeFactorSellFilterResult {
    match config {
        Some(c) => judge_factor_sell_filter(c, factors, leg),
        None => judge_factor_sell_filter(&JsVal::Null, factors, leg),
    }
}

/// `_initFactorSellFilter(rawCfg)` pure state transition (engine wrapper, O-13).
/// `assert_sell_point_types` emulates `assertSellPointTypesValid(...)` (always Ok
/// in the pure boundary; callers inject the real validation).
pub fn init_factor_sell_filter(
    raw_cfg: Option<&JsVal>,
    assert_sell_point_types: impl FnOnce() -> Result<(), String>,
) -> Result<Option<JsVal>, String> {
    // rawCfg == null -> early return cfg=null
    let raw = match raw_cfg {
        None => return Ok(None),
        Some(JsVal::Null) | Some(JsVal::Undefined) => return Ok(None),
        Some(v) => v,
    };
    let normalized = match normalize_factor_sell_filter_config(raw) {
        Ok(v) => v,
        Err(e) => return Err(format!("factorSellFilter 配置非法：{}，拒绝启动", e)),
    };
    // `this._factorSellFilterCfg = r.normalized;`
    assert_sell_point_types()?;
    // `const sh = r.normalized.smartHold;` -> TypeError when normalized === null
    let cfg = match normalized {
        Some(v) => v,
        None => {
            return Err(
                "TypeError: Cannot read properties of null (reading 'smartHold')".to_string(),
            )
        }
    };
    Ok(Some(cfg))
}

/// Re-export typed defaults for consumers/tests.
pub fn normalized_default_config_jsval() -> JsVal {
    normalize_factor_sell_filter_config(&JsVal::object_pairs([
        ("enabled", JsVal::Bool(true)),
    ]))
    .ok()
    .flatten()
    .unwrap_or(JsVal::Null)
}
