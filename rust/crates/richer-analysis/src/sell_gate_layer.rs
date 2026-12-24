//! Sell gate layer decision core (`src/trading-engine/core/sell-gate-layer.js`, SG8).

use richer_core::fa_shared_constants::{
    is_entry_small_sell_bundle_exit_condition, is_market_maker_buy_type,
};
use richer_core::fa_pure_monitors::{
    is_mm_shape_exempt_buy_type_value, mm_loss_drawdown_condition_matches,
    mm_positive_type_condition_matches, MM_SHAPE_BROKEN_MIN_SEC,
};
use richer_strategy::JsVal;
use serde_json::Value;

use crate::factor_sell_filter::{
    judge_factor_sell_filter_opt, JudgeFactorSellFilterResult, DOWNTREND_CONFIRM_DEPTH_PCT,
    DOWNTREND_CONFIRM_SEC, MM_LOSS_BROKEN_GAP64_PCT, MM_LOSS_BROKEN_IDLE_SEC,
};
use crate::jsutil::*;
use crate::sell_point_classifier::classify_sell_point_type_core;
use crate::sell_side::dip_bounce_exit::DIP_BOUNCE_EXIT_BUY_TYPE;
use crate::sell_side::profit_lock_exit::{
    is_profit_lock_exit_condition, profit_lock_tier_basis, PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC,
    PROFIT_LOCK_HIGH_TIER_MIN_MCAP,
};

pub const SELL_GATE_LAYER_VERSION: &str = "SG8";
pub const SELL_GATE_CHAIN: [&str; 7] = [
    "weak_zhuang",
    "famous_hold",
    "smart_hold",
    "machine_hold",
    "recovery_hold",
    "stall_quiet_hold",
    "activity_hold",
];
pub const DOWNTREND_LEG_SIGNATURE_FACTOR: &str = "fallLegSec";
pub const PROFIT_LOCK_FAMOUS_SMART_ENFORCED_BUY_TYPES: [&str; 1] = ["market_maker_late_pit"];
pub const WEAK_ZHUANG_HEAT_MIN_ACT30_BNB: f64 = 0.19;

#[derive(Debug, Clone, Copy)]
pub struct SellGateDef {
    pub label: &'static str,
    pub policy_key: Option<&'static str>,
    pub kind: &'static str,
}

pub fn sell_gate_def(id: &str) -> Option<SellGateDef> {
    match id {
        "weak_zhuang" => Some(SellGateDef {
            label: "弱庄币且未变热（检测通过）",
            policy_key: None,
            kind: "pass",
        }),
        "famous_hold" => Some(SellGateDef {
            label: "famous 在场不卖",
            policy_key: Some("famousHold"),
            kind: "filter",
        }),
        "smart_hold" => Some(SellGateDef {
            label: "聪明钱在场不卖",
            policy_key: Some("smartHold"),
            kind: "filter",
        }),
        "machine_hold" => Some(SellGateDef {
            label: "机器回调吸筹不卖",
            policy_key: Some("machineHold"),
            kind: "filter",
        }),
        "recovery_hold" => Some(SellGateDef {
            label: "低位回涨（买点）不卖",
            policy_key: Some("recoveryHold"),
            kind: "filter",
        }),
        "stall_quiet_hold" => Some(SellGateDef {
            label: "低活跃度断流过滤（价格未跌先不卖）",
            policy_key: Some("stallQuietHold"),
            kind: "filter",
        }),
        "activity_hold" => Some(SellGateDef {
            label: "活跃度尚在不小亏离场",
            policy_key: Some("activityHold"),
            kind: "filter",
        }),
        _ => None,
    }
}

pub const SELL_GATE_EXEMPT_LABELS: [(&str, &str); 9] = [
    ("mm_loss_broken", "做市亏损形态失去（T246）"),
    ("downtrend_confirmed", "下跌趋势确认且亏损（T257b）"),
    ("famous_cheap_exit", "famous 低价建仓止盈（T219）"),
    ("spike_trim", "冲高落袋 1 卡腿（T269）"),
    ("smart_unwound", "聪明钱大持仓已基本卖出（T318）"),
    ("profit_lock", "高点回撤锁利腿（T360）"),
    ("dip_bounce_exit", "波段坑位反弹回撤止盈离场腿（T387）"),
    ("mm_shape_broken", "做市币形态连续破位（T390）"),
    ("small_sell_bundle_exit", "买入后小额捆绑砸盘确认离场腿（T443）"),
];

pub const SELL_GATE_OFFBY_LABELS: [(&str, &str); 4] = [
    ("policy_skip", "本类型未激活该门"),
    ("config_off", "实验级配置关闭"),
    ("not_detection_signal", "本信号非检测信号（通过门不参与）"),
    ("bound_to_other_pass_gate", "本信号绑定了其它通过门"),
];

fn spread_js(entries: &mut Vec<(String, JsVal)>, src: &JsVal) {
    match src {
        JsVal::Object(es) => {
            for (k, v) in es.iter() {
                if let Some(pos) = entries.iter().position(|(ek, _)| ek == k) {
                    entries[pos].1 = v.clone();
                } else {
                    entries.push((k.clone(), v.clone()));
                }
            }
        }
        JsVal::Array(items) => {
            for (i, v) in items.iter().enumerate() {
                let k = i.to_string();
                if let Some(pos) = entries.iter().position(|(ek, _)| *ek == k) {
                    entries[pos].1 = v.clone();
                } else {
                    entries.push((k, v.clone()));
                }
            }
        }
        JsVal::String(s) => {
            for (i, ch) in s.chars().enumerate() {
                let k = i.to_string();
                if let Some(pos) = entries.iter().position(|(ek, _)| *ek == k) {
                    entries[pos].1 = JsVal::String(ch.to_string());
                } else {
                    entries.push((k, JsVal::String(ch.to_string())));
                }
            }
        }
        _ => {}
    }
}

fn quiet_defaults() -> JsVal {
    let d = richer_core::fa_shared_constants::STALL_QUIET_HOLD_DEFAULTS;
    JsVal::object_pairs([
        ("lowActBnb30s", JsVal::Number(d.low_act_bnb30s)),
        ("maxDrawdownPct", JsVal::Number(d.max_drawdown_pct)),
        ("mode", JsVal::str(d.mode)),
        ("extendIdleSec", JsVal::Number(d.extend_idle_sec)),
    ])
}

fn activity_defaults() -> JsVal {
    let d = richer_core::fa_shared_constants::ACTIVITY_HOLD_DEFAULTS;
    JsVal::object_pairs([
        ("minActBnb30s", JsVal::Number(d.min_act_bnb30s)),
        ("maxLossPct", JsVal::Number(d.max_loss_pct)),
    ])
}

fn is_num_v(v: &JsVal) -> bool {
    matches!(v, JsVal::Number(n) if n.is_finite())
}

fn as_finite(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(n) if n.is_finite() => Some(*n),
        _ => None,
    }
}

/// `resolveSellGateActivation(policy)`.
#[derive(Debug, Clone, PartialEq)]
pub struct Activation {
    pub famous_hold: &'static str,
    pub smart_hold: &'static str,
    pub machine_hold: &'static str,
    pub recovery_hold: &'static str,
    pub stall_quiet_hold: &'static str,
    pub activity_hold: &'static str,
}

impl Activation {
    pub fn to_jsval(&self) -> JsVal {
        JsVal::object_pairs([
            ("famousHold", JsVal::str(self.famous_hold)),
            ("smartHold", JsVal::str(self.smart_hold)),
            ("machineHold", JsVal::str(self.machine_hold)),
            ("recoveryHold", JsVal::str(self.recovery_hold)),
            ("stallQuietHold", JsVal::str(self.stall_quiet_hold)),
            ("activityHold", JsVal::str(self.activity_hold)),
        ])
    }
    pub fn get(&self, key: &str) -> Option<&'static str> {
        match key {
            "famousHold" => Some(self.famous_hold),
            "smartHold" => Some(self.smart_hold),
            "machineHold" => Some(self.machine_hold),
            "recoveryHold" => Some(self.recovery_hold),
            "stallQuietHold" => Some(self.stall_quiet_hold),
            "activityHold" => Some(self.activity_hold),
            _ => None,
        }
    }
}

pub fn resolve_sell_gate_activation(policy: Option<&JsVal>) -> Activation {
    let empty;
    let p = match policy {
        Some(v) if v.js_truthy() => v,
        _ => {
            empty = JsVal::object();
            &empty
        }
    };
    let state = |k: &str| -> &'static str {
        if matches!(prop(p, k), JsVal::String(ref s) if s == "skip") {
            "skip"
        } else {
            "active"
        }
    };
    let obj_state = |k: &str| -> &'static str {
        let v = prop(p, k);
        if v.js_truthy() && !matches!(&v, JsVal::String(s) if s == "skip") {
            "active"
        } else {
            "skip"
        }
    };
    Activation {
        famous_hold: state("famousHold"),
        smart_hold: state("smartHold"),
        machine_hold: state("machineHold"),
        recovery_hold: state("recoveryHold"),
        stall_quiet_hold: obj_state("stallQuietHold"),
        activity_hold: obj_state("activityHold"),
    }
}

/// `evaluateSellGateArms(cfg, factors, leg, policy)` result.
#[derive(Debug, Clone)]
pub struct Arms {
    pub stall_leg: bool,
    pub downtrend_leg: bool,
    pub spike_leg: bool,
    pub spike_trim_exempt: bool,
    pub profit_lock_leg: bool,
    pub profit_lock_tier_mcap: JsVal,
    pub profit_lock_exempt: bool,
    pub profit_lock_fs_exempt: bool,
    pub profit_lock_low_tier_exempt: bool,
    pub profit_lock_high_tier_exempt: bool,
    pub dip_bounce_exit_leg: bool,
    pub entry_small_sell_bundle_exit_leg: bool,
    pub detection_leg: bool,
    pub pass_gate: JsVal,
    pub mm_loss_broken_exempt: bool,
    pub mm_shape_broken_long_exempt: bool,
    pub downtrend_confirmed_exempt: bool,
    pub famous_hit: bool,
    pub famous_exempt: JsVal,
    pub smart_hit: bool,
    pub smart_exempt: JsVal,
    pub smart_unwound: bool,
    pub smart_unwound_on: bool,
    pub machine_hit: bool,
    pub machine_exempt: JsVal,
    pub recovery_hit: bool,
    pub recovery_exempt: JsVal,
    pub stall_quiet_hit: bool,
    pub stall_quiet_params: JsVal,
    pub low_activity_at_entry: bool,
    pub price_not_dropped: bool,
    pub quiet_long_enough: bool,
    pub activity_hold_hit: bool,
    pub activity_hold_params: JsVal,
    pub activity_present: bool,
    pub at_small_loss: bool,
    pub weak_zhuang_hit: bool,
    pub weak_zhuang_detected: bool,
    pub weak_zhuang_not_hot: bool,
    pub weak_zhuang_heat_present: bool,
    pub ev: JsVal,
}

impl Arms {
    pub fn to_jsval(&self) -> JsVal {
        JsVal::object_pairs([
            ("stallLeg", JsVal::Bool(self.stall_leg)),
            ("downtrendLeg", JsVal::Bool(self.downtrend_leg)),
            ("spikeLeg", JsVal::Bool(self.spike_leg)),
            ("spikeTrimExempt", JsVal::Bool(self.spike_trim_exempt)),
            ("profitLockLeg", JsVal::Bool(self.profit_lock_leg)),
            ("profitLockTierMcap", self.profit_lock_tier_mcap.clone()),
            ("profitLockExempt", JsVal::Bool(self.profit_lock_exempt)),
            ("profitLockFsExempt", JsVal::Bool(self.profit_lock_fs_exempt)),
            (
                "profitLockLowTierExempt",
                JsVal::Bool(self.profit_lock_low_tier_exempt),
            ),
            (
                "profitLockHighTierExempt",
                JsVal::Bool(self.profit_lock_high_tier_exempt),
            ),
            (
                "dipBounceExitLeg",
                JsVal::Bool(self.dip_bounce_exit_leg),
            ),
            (
                "entrySmallSellBundleExitLeg",
                JsVal::Bool(self.entry_small_sell_bundle_exit_leg),
            ),
            ("detectionLeg", JsVal::Bool(self.detection_leg)),
            ("passGate", self.pass_gate.clone()),
            (
                "mmLossBrokenExempt",
                JsVal::Bool(self.mm_loss_broken_exempt),
            ),
            (
                "mmShapeBrokenLongExempt",
                JsVal::Bool(self.mm_shape_broken_long_exempt),
            ),
            (
                "downtrendConfirmedExempt",
                JsVal::Bool(self.downtrend_confirmed_exempt),
            ),
            (
                "famous",
                JsVal::object_pairs([
                    ("hit", JsVal::Bool(self.famous_hit)),
                    ("exempt", self.famous_exempt.clone()),
                ]),
            ),
            (
                "smart",
                JsVal::object_pairs([
                    ("hit", JsVal::Bool(self.smart_hit)),
                    ("exempt", self.smart_exempt.clone()),
                    ("unwound", JsVal::Bool(self.smart_unwound)),
                    ("unwoundOn", JsVal::Bool(self.smart_unwound_on)),
                ]),
            ),
            (
                "machine",
                JsVal::object_pairs([
                    ("hit", JsVal::Bool(self.machine_hit)),
                    ("exempt", self.machine_exempt.clone()),
                ]),
            ),
            (
                "recovery",
                JsVal::object_pairs([
                    ("hit", JsVal::Bool(self.recovery_hit)),
                    ("exempt", self.recovery_exempt.clone()),
                ]),
            ),
            (
                "stallQuiet",
                JsVal::object_pairs([
                    ("hit", JsVal::Bool(self.stall_quiet_hit)),
                    ("params", self.stall_quiet_params.clone()),
                    ("lowActivityAtEntry", JsVal::Bool(self.low_activity_at_entry)),
                    ("priceNotDropped", JsVal::Bool(self.price_not_dropped)),
                    ("quietLongEnough", JsVal::Bool(self.quiet_long_enough)),
                ]),
            ),
            (
                "activityHold",
                JsVal::object_pairs([
                    ("hit", JsVal::Bool(self.activity_hold_hit)),
                    ("params", self.activity_hold_params.clone()),
                    ("activityPresent", JsVal::Bool(self.activity_present)),
                    ("atSmallLoss", JsVal::Bool(self.at_small_loss)),
                ]),
            ),
            (
                "weakZhuang",
                JsVal::object_pairs([
                    ("hit", JsVal::Bool(self.weak_zhuang_hit)),
                    ("detected", JsVal::Bool(self.weak_zhuang_detected)),
                    ("notHot", JsVal::Bool(self.weak_zhuang_not_hot)),
                    ("heatPresent", JsVal::Bool(self.weak_zhuang_heat_present)),
                ]),
            ),
            ("ev", self.ev.clone()),
        ])
    }
}

/// `evaluateSellGateArms(cfg, factors, leg, policy = null)`.
pub fn evaluate_sell_gate_arms(
    cfg: Option<&JsVal>,
    factors: Option<&JsVal>,
    leg: Option<&JsVal>,
    policy: Option<&JsVal>,
) -> Arms {
    let cfg_owned;
    let cfg = match cfg {
        Some(v) if v.js_truthy() => v,
        _ => {
            cfg_owned = JsVal::Null;
            &cfg_owned
        }
    };
    let f_owned;
    let f = match factors {
        Some(v) if v.js_truthy() => v,
        _ => {
            f_owned = JsVal::object();
            &f_owned
        }
    };
    let fh = prop(cfg, "famousHold");
    let sh = prop(cfg, "smartHold");
    let rh = prop(cfg, "recoveryHold");
    let mh = prop(cfg, "machineHold");
    let fh_t = fh.js_truthy();
    let sh_t = sh.js_truthy();
    let rh_t = rh.js_truthy();
    let mh_t = mh.js_truthy();

    let pp = prop(f, "profitPercent");
    let cur_vs = prop(f, "currentVsLaunchPct");
    let peak_pct = prop(f, "peakProfitPct");
    let chg5 = prop(f, "chg5Pct");
    let chg30 = prop(f, "chg30Pct");
    let since_last = prop(f, "sinceLastFamousBigBuySec");
    let recent_sell = prop(f, "recentFamousSellBnb");
    let famous_circ = prop(f, "famousCopyWalletCircPct");
    let since_any_buy = prop(f, "sinceLastFamousAnyBuySec");
    let near_buy = prop(f, "sinceEntryFamousNearLaunchBuyBnb");
    let smart_since_last = prop(f, "sinceLastSmartBigBuySec");
    let smart_recent_sell = prop(f, "recentSmartSellBnb");
    let smart_circ = prop(f, "smartCopyWalletCircPct");
    let smart_any_buy = prop(f, "sinceLastSmartAnyBuySec");
    let smart_remain = prop(f, "smartBigPosRemainPct");
    let mach_net = prop(f, "machineNetBuy180");
    let bought_ptype = prop(f, "boughtByPointType");
    let gap64 = prop(f, "blockGapLe1Pct64");
    let idle_sub = prop(f, crate::factor_sell_filter::STALL_SIGNATURE_FACTOR);
    let entry_act = prop(f, "entryActTotalBnb30s");
    let since_buy_dd = prop(f, "drawdownFromHighestSinceLastBuy");
    let act30 = prop(f, "actTotalBnb30s");
    let entry_weak_zhuang = prop(f, "entryWeakZhuangShape");
    let mcap_peak = prop(f, "mcapPeakBnb");
    let token_age_sec = prop(f, "tokenAgeSec");
    let mm_shape_broken_sec = prop(f, "mmShapeBrokenSec");

    let cond_text = leg_condition_text(leg);
    let cond = cond_text.as_deref();
    let stall_leg = matches!(cond, Some(t) if t.contains(crate::factor_sell_filter::STALL_SIGNATURE_FACTOR));
    let downtrend_leg = matches!(cond, Some(t) if t.contains(DOWNTREND_LEG_SIGNATURE_FACTOR));
    let use_flex_fall = matches!(cond, Some(t) if t.contains("fallLegSecFlex"));
    let fall_sec = if use_flex_fall {
        prop(f, "fallLegSecFlexAfterEntry")
    } else {
        prop(f, "fallLegSecAfterEntry")
    };
    let fall_depth = if use_flex_fall {
        prop(f, "fallLegDepthPctFlexAfterEntry")
    } else {
        prop(f, "fallLegDepthPctAfterEntry")
    };
    let leg_truthy = leg.map(|l| l.js_truthy()).unwrap_or(false);
    let detection_leg = leg_truthy
        && matches!(leg.map(|l| prop(l, "sellKind")), Some(JsVal::String(s)) if s == "detection");
    let pass_gate = if leg_truthy {
        let v = leg.map(|l| prop(l, "passGate")).unwrap_or(JsVal::Undefined);
        if v.js_truthy() { v } else { JsVal::Null }
    } else {
        JsVal::Null
    };
    let spike_leg = cond.map(spike_leg_signature).unwrap_or(false);
    let policy_truthy = policy.map(|p| p.js_truthy()).unwrap_or(false);
    let spike_trim_exempt = spike_leg
        && policy_truthy
        && matches!(policy.map(|p| prop(p, "spikeExempt")), Some(JsVal::String(s)) if s == "active");

    let profit_lock_leg = cond.map(is_profit_lock_exit_condition).unwrap_or(false);
    let profit_lock_tier_mcap = if profit_lock_leg {
        let basis = profit_lock_tier_basis(cond);
        if basis == "mcapPeakBnb" {
            mcap_peak.clone()
        } else {
            prop(f, "marketCap")
        }
    } else {
        JsVal::Null
    };
    let profit_lock_low_tier_exempt = profit_lock_leg
        && as_finite(&profit_lock_tier_mcap)
            .map(|v| v < PROFIT_LOCK_HIGH_TIER_MIN_MCAP)
            .unwrap_or(false);
    let profit_lock_age_within = as_finite(&token_age_sec)
        .map(|v| v <= PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC)
        .unwrap_or(false);
    let profit_lock_high_tier_exempt = profit_lock_leg
        && as_finite(&profit_lock_tier_mcap)
            .map(|v| v >= PROFIT_LOCK_HIGH_TIER_MIN_MCAP && profit_lock_age_within)
            .unwrap_or(false);
    let profit_lock_exempt = profit_lock_low_tier_exempt || profit_lock_high_tier_exempt;
    let bought_ptype_is_enforced = matches!(
        &bought_ptype,
        JsVal::String(s) if PROFIT_LOCK_FAMOUS_SMART_ENFORCED_BUY_TYPES.contains(&s.as_str())
    );
    let profit_lock_fs_exempt =
        profit_lock_low_tier_exempt || (profit_lock_high_tier_exempt && !bought_ptype_is_enforced);
    let dip_bounce_exit_leg = match cond {
        Some(t) => {
            t.contains(&format!(
                "boughtByPointType == '{}' AND",
                DIP_BOUNCE_EXIT_BUY_TYPE
            )) && t.contains("drawdownFromHighestSinceLastBuy")
        }
        None => false,
    };
    let entry_small_sell_bundle_exit_leg =
        matches!(cond, Some(t) if is_entry_small_sell_bundle_exit_condition(t));

    let mm_loss_broken_exempt = matches!(&bought_ptype, JsVal::String(s) if is_market_maker_buy_type(s))
        && matches!(&pp, JsVal::Number(n) if n.is_finite() && *n < 0.0)
        && (matches!(&gap64, JsVal::Number(n) if n.is_finite() && *n < MM_LOSS_BROKEN_GAP64_PCT)
            || matches!(&idle_sub, JsVal::Number(n) if n.is_finite() && *n >= MM_LOSS_BROKEN_IDLE_SEC));
    let mm_shape_bought_ok = match &bought_ptype {
        JsVal::String(s) => is_mm_shape_exempt_buy_type_value(&Value::String(s.clone())),
        _ => false,
    };
    let mm_shape_leg_ok = match cond {
        Some(t) if !t.is_empty() => {
            mm_positive_type_condition_matches(t) && mm_loss_drawdown_condition_matches(t)
        }
        _ => false,
    };
    let mm_shape_broken_long_exempt = mm_shape_bought_ok
        && as_finite(&mm_shape_broken_sec)
            .map(|v| v >= MM_SHAPE_BROKEN_MIN_SEC)
            .unwrap_or(false)
        && mm_shape_leg_ok;
    let downtrend_confirmed_exempt = matches!(&pp, JsVal::Number(n) if n.is_finite() && *n <= 0.0)
        && matches!(&fall_sec, JsVal::Number(n) if n.is_finite() && *n >= DOWNTREND_CONFIRM_SEC)
        && matches!(&fall_depth, JsVal::Number(n) if n.is_finite() && *n >= DOWNTREND_CONFIRM_DEPTH_PCT);

    // famous_hold
    let fh_prop = |k: &str| prop(&fh, k);
    let famous_cheap_exit = fh_t
        && js_gt(&fh_prop("cheapExitBuyBnb"), &JsVal::Number(0.0))
        && is_num_v(&near_buy)
        && js_gte(&near_buy, &fh_prop("cheapExitBuyBnb"))
        && is_num_v(&recent_sell)
        && js_gt(&recent_sell, &JsVal::Number(0.0));
    let famous_state_hit = fh_t
        && js_gt(&fh_prop("releaseNoBuySec"), &JsVal::Number(0.0))
        && matches!(&famous_circ, JsVal::Number(n) if n.is_finite() && *n > 0.0)
        && fresh_within(&since_any_buy, &fh_prop("releaseNoBuySec"));
    let famous_evidence = fh_t
        && (!released(&recent_sell, &fh_prop("sellReleaseBnb")) || famous_state_hit)
        && (fresh_within(&since_last, &fh_prop("maxSinceBuySec")) || famous_state_hit);
    let famous_exempt = if !famous_evidence {
        JsVal::Null
    } else if entry_small_sell_bundle_exit_leg {
        JsVal::str("small_sell_bundle_exit")
    } else if dip_bounce_exit_leg {
        JsVal::str("dip_bounce_exit")
    } else if profit_lock_fs_exempt {
        JsVal::str("profit_lock")
    } else if spike_trim_exempt {
        JsVal::str("spike_trim")
    } else if mm_loss_broken_exempt {
        JsVal::str("mm_loss_broken")
    } else if mm_shape_broken_long_exempt {
        JsVal::str("mm_shape_broken")
    } else if downtrend_confirmed_exempt {
        JsVal::str("downtrend_confirmed")
    } else if famous_cheap_exit {
        JsVal::str("famous_cheap_exit")
    } else {
        JsVal::Null
    };
    let famous_hit = famous_evidence
        && !entry_small_sell_bundle_exit_leg
        && !dip_bounce_exit_leg
        && !profit_lock_fs_exempt
        && !spike_trim_exempt
        && !mm_loss_broken_exempt
        && !mm_shape_broken_long_exempt
        && !downtrend_confirmed_exempt
        && !downtrend_leg
        && !famous_cheap_exit;

    // smart_hold
    let sh_prop = |k: &str| prop(&sh, k);
    let smart_state_hit = sh_t
        && js_gt(&sh_prop("releaseNoBuySec"), &JsVal::Number(0.0))
        && matches!(&smart_circ, JsVal::Number(n) if n.is_finite() && *n > 0.0)
        && fresh_within(&smart_any_buy, &sh_prop("releaseNoBuySec"));
    let smart_evidence_raw = sh_t
        && (!released(&smart_recent_sell, &sh_prop("sellReleaseBnb")) || smart_state_hit)
        && (fresh_within(&smart_since_last, &sh_prop("maxSinceBuySec")) || smart_state_hit);
    let smart_unwound_on = sh_t
        && matches!(&sh_prop("unwoundReleasePct"), JsVal::Number(n) if n.is_finite() && *n > 0.0);
    let smart_unwound = smart_unwound_on
        && matches!(&smart_remain, JsVal::Number(n) if n.is_finite())
        && js_lte(&smart_remain, &sh_prop("unwoundReleasePct"));
    let smart_evidence = smart_evidence_raw && !smart_unwound;
    let smart_exempt = if !smart_evidence_raw {
        JsVal::Null
    } else if entry_small_sell_bundle_exit_leg {
        JsVal::str("small_sell_bundle_exit")
    } else if dip_bounce_exit_leg {
        JsVal::str("dip_bounce_exit")
    } else if smart_unwound {
        JsVal::str("smart_unwound")
    } else if profit_lock_fs_exempt {
        JsVal::str("profit_lock")
    } else if spike_trim_exempt {
        JsVal::str("spike_trim")
    } else if mm_loss_broken_exempt {
        JsVal::str("mm_loss_broken")
    } else if downtrend_confirmed_exempt {
        JsVal::str("downtrend_confirmed")
    } else {
        JsVal::Null
    };
    let smart_hit = smart_evidence
        && !entry_small_sell_bundle_exit_leg
        && !dip_bounce_exit_leg
        && !profit_lock_fs_exempt
        && !spike_trim_exempt
        && !mm_loss_broken_exempt
        && !downtrend_confirmed_exempt
        && !downtrend_leg;

    // machine_hold
    let mh_prop = |k: &str| prop(&mh, k);
    let machine_evidence = mh_t
        && is_num_v(&mach_net)
        && js_gte(&mach_net, &mh_prop("minNetBuyBnb"))
        && is_num_v(&chg30)
        && js_lte(&chg30, &mh_prop("maxChg30Pct"));
    let machine_exempt = if !machine_evidence {
        JsVal::Null
    } else if entry_small_sell_bundle_exit_leg {
        JsVal::str("small_sell_bundle_exit")
    } else if dip_bounce_exit_leg {
        JsVal::str("dip_bounce_exit")
    } else if profit_lock_exempt {
        JsVal::str("profit_lock")
    } else if spike_trim_exempt {
        JsVal::str("spike_trim")
    } else {
        JsVal::Null
    };
    let machine_hit = machine_evidence
        && !entry_small_sell_bundle_exit_leg
        && !dip_bounce_exit_leg
        && !profit_lock_exempt
        && !spike_trim_exempt;

    // recovery_hold
    let rh_prop = |k: &str| prop(&rh, k);
    let recovery_evidence = rh_t
        && is_num_v(&peak_pct)
        && js_gte(&peak_pct, &rh_prop("minPeakProfitPct"))
        && is_num_v(&cur_vs)
        && js_lte(&cur_vs, &rh_prop("maxLaunchPct"))
        && is_num_v(&chg5)
        && js_gt(&chg5, &rh_prop("minChg5Pct"));
    let recovery_hit = recovery_evidence
        && !entry_small_sell_bundle_exit_leg
        && !dip_bounce_exit_leg
        && !stall_leg
        && !profit_lock_low_tier_exempt;
    let recovery_exempt = if !recovery_evidence || stall_leg {
        JsVal::Bool(false)
    } else if entry_small_sell_bundle_exit_leg {
        JsVal::str("small_sell_bundle_exit")
    } else if dip_bounce_exit_leg {
        JsVal::str("dip_bounce_exit")
    } else if profit_lock_low_tier_exempt {
        JsVal::str("profit_lock")
    } else {
        JsVal::Null
    };

    // stall_quiet_hold
    let quiet_dim = if policy_truthy {
        policy.map(|p| prop(p, "stallQuietHold")).unwrap_or(JsVal::Undefined)
    } else {
        JsVal::Undefined
    };
    let quiet_policy: JsVal = if quiet_dim.is_nullish() {
        JsVal::Null
    } else if matches!(&quiet_dim, JsVal::String(s) if s == "skip") {
        JsVal::str("skip")
    } else {
        let mut entries = match quiet_defaults() {
            JsVal::Object(e) => e.as_ref().clone(),
            _ => Vec::new(),
        };
        spread_js(&mut entries, &quiet_dim);
        JsVal::object_from(entries)
    };
    let quiet_params: JsVal = if quiet_policy.js_truthy()
        && !matches!(&quiet_policy, JsVal::String(s) if s == "skip")
    {
        quiet_policy.clone()
    } else {
        quiet_defaults()
    };
    let low_activity_at_entry = is_num_v(&entry_act)
        && js_lt(&entry_act, &prop(&quiet_params, "lowActBnb30s"));
    let negative_max_dd = JsVal::Number(-to_num(&prop(&quiet_params, "maxDrawdownPct")));
    let price_not_dropped = is_num_v(&since_buy_dd) && js_gt(&since_buy_dd, &negative_max_dd);
    let quiet_long_enough =
        is_num_v(&idle_sub) && js_gte(&idle_sub, &prop(&quiet_params, "extendIdleSec"));
    let quiet_mode_extend = matches!(prop(&quiet_params, "mode"), JsVal::String(ref s) if s == "extend");
    let stall_quiet_hit = stall_leg
        && low_activity_at_entry
        && price_not_dropped
        && !profit_lock_low_tier_exempt
        && (if quiet_mode_extend {
            !quiet_long_enough
        } else {
            true
        });

    // activity_hold
    let act_dim = if policy_truthy {
        policy.map(|p| prop(p, "activityHold")).unwrap_or(JsVal::Undefined)
    } else {
        JsVal::Undefined
    };
    let act_policy: JsVal = if act_dim.is_nullish() {
        JsVal::Null
    } else if matches!(&act_dim, JsVal::String(s) if s == "skip") {
        JsVal::str("skip")
    } else {
        let mut entries = match activity_defaults() {
            JsVal::Object(e) => e.as_ref().clone(),
            _ => Vec::new(),
        };
        spread_js(&mut entries, &act_dim);
        JsVal::object_from(entries)
    };
    let act_params: JsVal = if act_policy.js_truthy()
        && !matches!(&act_policy, JsVal::String(s) if s == "skip")
    {
        act_policy.clone()
    } else {
        activity_defaults()
    };
    let activity_present =
        is_num_v(&act30) && js_gte(&act30, &prop(&act_params, "minActBnb30s"));
    let neg_max_loss = JsVal::Number(-to_num(&prop(&act_params, "maxLossPct")));
    let at_small_loss = is_num_v(&pp)
        && js_lt(&pp, &JsVal::Number(0.0))
        && js_gt(&pp, &neg_max_loss);
    let activity_hold_hit =
        downtrend_leg && activity_present && at_small_loss && !profit_lock_low_tier_exempt;

    // weak_zhuang
    let weak_detected = matches!(entry_weak_zhuang, JsVal::Number(n) if n == 1.0);
    let weak_heat_present = is_num_v(&act30) && js_gte(&act30, &JsVal::Number(WEAK_ZHUANG_HEAT_MIN_ACT30_BNB));
    let weak_hit = weak_detected && !weak_heat_present;

    let ev = JsVal::object_pairs([
        ("pp", pp.clone()),
        ("curVs", cur_vs.clone()),
        ("peakPct", peak_pct.clone()),
        ("chg5", chg5.clone()),
        ("chg30", chg30.clone()),
        ("sinceLast", since_last.clone()),
        ("recentSell", recent_sell.clone()),
        ("famousCirc", famous_circ.clone()),
        ("sinceAnyBuy", since_any_buy.clone()),
        ("smartSinceLast", smart_since_last.clone()),
        ("smartRecentSell", smart_recent_sell.clone()),
        ("smartCirc", smart_circ.clone()),
        ("smartAnyBuy", smart_any_buy.clone()),
        ("smartRemain", smart_remain.clone()),
        ("machNet", mach_net.clone()),
        ("fallSec", fall_sec.clone()),
        ("fallDepth", fall_depth.clone()),
        ("entryAct", entry_act.clone()),
        ("sinceBuyDd", since_buy_dd.clone()),
        ("idleSub", idle_sub.clone()),
        ("act30", act30.clone()),
        ("entryWeakZhuang", entry_weak_zhuang.clone()),
        ("mcapPeak", mcap_peak.clone()),
        ("profitLockTierMcap", profit_lock_tier_mcap.clone()),
        ("tokenAgeSec", token_age_sec.clone()),
        ("boughtByPointType", bought_ptype.clone()),
        ("mmShapeBrokenSec", mm_shape_broken_sec.clone()),
    ]);

    Arms {
        stall_leg,
        downtrend_leg,
        spike_leg,
        spike_trim_exempt,
        profit_lock_leg,
        profit_lock_tier_mcap,
        profit_lock_exempt,
        profit_lock_fs_exempt,
        profit_lock_low_tier_exempt,
        profit_lock_high_tier_exempt,
        dip_bounce_exit_leg,
        entry_small_sell_bundle_exit_leg,
        detection_leg,
        pass_gate,
        mm_loss_broken_exempt,
        mm_shape_broken_long_exempt,
        downtrend_confirmed_exempt,
        famous_hit,
        famous_exempt,
        smart_hit,
        smart_exempt,
        smart_unwound,
        smart_unwound_on,
        machine_hit,
        machine_exempt,
        recovery_hit,
        recovery_exempt,
        stall_quiet_hit,
        stall_quiet_params: quiet_policy,
        low_activity_at_entry,
        price_not_dropped,
        quiet_long_enough,
        activity_hold_hit,
        activity_hold_params: act_policy,
        activity_present,
        at_small_loss,
        weak_zhuang_hit: weak_hit,
        weak_zhuang_detected: weak_detected,
        weak_zhuang_not_hot: !weak_heat_present,
        weak_zhuang_heat_present: weak_heat_present,
        ev,
    }
}


fn fmt_val(v: &JsVal) -> String {
    if is_num_v(v) {
        num_str(round(to_num(v) * 1e4) / 1e4)
    } else {
        "—".to_string()
    }
}

fn ev_get(arms: &Arms, k: &str) -> JsVal {
    prop(&arms.ev, k)
}

/// `rowValue(id, cfg, arms)`.
pub fn row_value(id: &str, cfg: Option<&JsVal>, arms: &Arms) -> String {
    let cfg_val = cfg.unwrap_or(&JsVal::Null);
    let e_pp = ev_get(arms, "pp");
    let e_cur_vs = ev_get(arms, "curVs");
    let e_peak = ev_get(arms, "peakPct");
    let e_chg5 = ev_get(arms, "chg5");
    let e_chg30 = ev_get(arms, "chg30");
    let e_since_last = ev_get(arms, "sinceLast");
    let e_recent_sell = ev_get(arms, "recentSell");
    let e_famous_circ = ev_get(arms, "famousCirc");
    let e_since_any = ev_get(arms, "sinceAnyBuy");
    let e_smart_since = ev_get(arms, "smartSinceLast");
    let e_smart_sell = ev_get(arms, "smartRecentSell");
    let e_smart_circ = ev_get(arms, "smartCirc");
    let e_smart_any = ev_get(arms, "smartAnyBuy");
    let e_smart_remain = ev_get(arms, "smartRemain");
    let e_mach_net = ev_get(arms, "machNet");
    let e_entry_act = ev_get(arms, "entryAct");
    let e_since_dd = ev_get(arms, "sinceBuyDd");
    let e_idle = ev_get(arms, "idleSub");
    let e_act30 = ev_get(arms, "act30");
    let e_entry_wz = ev_get(arms, "entryWeakZhuang");
    let e_bought = ev_get(arms, "boughtByPointType");
    let e_mm_shape_broken = ev_get(arms, "mmShapeBrokenSec");
    match id {
        "famous_hold" => {
            let base = format!(
                "浮盈={}% · 现价较发行价={}% · 大买距今={}s · 60s卖出={}B · 持仓占比={}% · 任意买距今={}s",
                fmt_val(&e_pp),
                fmt_val(&e_cur_vs),
                fmt_val(&e_since_last),
                fmt_val(&e_recent_sell),
                fmt_val(&e_famous_circ),
                fmt_val(&e_since_any),
            );
            let exempt_type = match &e_bought {
                JsVal::String(s) => is_mm_shape_exempt_buy_type_value(&Value::String(s.clone())),
                _ => false,
            };
            if exempt_type && is_num_v(&e_mm_shape_broken) {
                format!("{} · 破位时长={}s", base, fmt_val(&e_mm_shape_broken))
            } else {
                base
            }
        }
        "smart_hold" => {
            let mut s = format!(
                "大买距今={}s · 60s卖出={}B · 持仓占比={}% · 任意买距今={}s",
                fmt_val(&e_smart_since),
                fmt_val(&e_smart_sell),
                fmt_val(&e_smart_circ),
                fmt_val(&e_smart_any),
            );
            let cfg_ok = cfg_val.js_truthy() && prop(cfg_val, "smartHold").js_truthy();
            if cfg_ok {
                let sh = prop(cfg_val, "smartHold");
                let unwound = prop(&sh, "unwoundReleasePct");
                if let JsVal::Number(n) = unwound {
                    if n.is_finite() && n > 0.0 {
                        s.push_str(&format!(
                            " · 大持仓剩余={}%{}",
                            fmt_val(&e_smart_remain),
                            if arms.smart_unwound {
                                "（已基本卖出→放行）"
                            } else {
                                ""
                            }
                        ));
                    }
                }
            }
            s
        }
        "machine_hold" => format!(
            "180s机器净买={}B · chg30={}%",
            fmt_val(&e_mach_net),
            fmt_val(&e_chg30)
        ),
        "activity_hold" => {
            if !arms.downtrend_leg {
                return "触发腿=非下跌止损腿".to_string();
            }
            format!(
                "近30s成交={}B · 活跃度={} · 浮盈={}%",
                fmt_val(&e_act30),
                if !is_num_v(&e_act30) {
                    "—".to_string()
                } else if arms.activity_present {
                    "尚在".to_string()
                } else {
                    "失去".to_string()
                },
                fmt_val(&e_pp)
            )
        }
        "stall_quiet_hold" => {
            if !arms.stall_leg {
                return "触发腿=非断流腿".to_string();
            }
            format!(
                "买点前30s成交={}B · 距买入后峰值={}% · 断流={}s",
                fmt_val(&e_entry_act),
                fmt_val(&e_since_dd),
                fmt_val(&e_idle)
            )
        }
        "weak_zhuang" => {
            let mark = match &e_entry_wz {
                JsVal::Number(n) if *n == 1.0 => "是",
                JsVal::Number(n) if *n == 0.0 => "否",
                _ => "—",
            };
            let heat = if !is_num_v(&e_act30) {
                "—".to_string()
            } else if arms.weak_zhuang_heat_present {
                "变热（持有）".to_string()
            } else {
                "未热（卖出）".to_string()
            };
            let core = format!(
                "弱庄标记={} · 近30s成交={}B · 热度={}",
                mark,
                fmt_val(&e_act30),
                heat
            );
            if !arms.detection_leg {
                format!("触发腿=非检测信号 · {}", core)
            } else if !strict_eq(&arms.pass_gate, &JsVal::str("weak_zhuang")) {
                format!("触发腿=绑定其它通过门 · {}", core)
            } else {
                core
            }
        }
        _ => format!(
            "峰值浮盈={}% · 现价较发行价={}% · chg5={}%",
            fmt_val(&e_peak),
            fmt_val(&e_cur_vs),
            fmt_val(&e_chg5)
        ),
    }
}

fn sec_of(cfg: &JsVal, k: &str) -> JsVal {
    if cfg.js_truthy() {
        let v = prop(cfg, k);
        if v.js_truthy() {
            v
        } else {
            JsVal::Null
        }
    } else {
        JsVal::Null
    }
}

/// `rowLine(id, cfg, arms)`.
pub fn row_line(id: &str, cfg: Option<&JsVal>, arms: &Arms) -> String {
    let cfg_val = cfg.unwrap_or(&JsVal::Null);
    let fh = sec_of(cfg_val, "famousHold");
    let sh = sec_of(cfg_val, "smartHold");
    let mh = sec_of(cfg_val, "machineHold");
    let rh = sec_of(cfg_val, "recoveryHold");
    match id {
        "famous_hold" => {
            if fh.js_truthy() {
                format!(
                    "{}s 内大买 ∧ 60s 卖出 <{}；或仍持仓 ∧ {}s 内任意新入场",
                    str_of(&prop(&fh, "maxSinceBuySec")),
                    str_of(&prop(&fh, "sellReleaseBnb")),
                    str_of(&prop(&fh, "releaseNoBuySec"))
                )
            } else {
                "famous 在场（配置段缺席）".to_string()
            }
        }
        "smart_hold" => {
            if sh.js_truthy() {
                let mut s = format!(
                    "{}s 内大买 ∧ 60s 卖出 <{}；或仍持仓 ∧ {}s 内任意新入场",
                    str_of(&prop(&sh, "maxSinceBuySec")),
                    str_of(&prop(&sh, "sellReleaseBnb")),
                    str_of(&prop(&sh, "releaseNoBuySec"))
                );
                let ur = prop(&sh, "unwoundReleasePct");
                if let JsVal::Number(n) = ur {
                    if n.is_finite() && n > 0.0 {
                        s.push_str(&format!(
                            "；大持仓剩余 ≤{}% 时放行（T318）",
                            num_str(n)
                        ));
                    }
                }
                s
            } else {
                "聪明钱在场（配置段缺席）".to_string()
            }
        }
        "machine_hold" => {
            if mh.js_truthy() {
                format!(
                    "180s 机器净买 ≥{} ∧ chg30 ≤{}",
                    str_of(&prop(&mh, "minNetBuyBnb")),
                    str_of(&prop(&mh, "maxChg30Pct"))
                )
            } else {
                "机器回调吸筹（配置段缺席）".to_string()
            }
        }
        "activity_hold" => {
            let a = arms.activity_hold_params.clone();
            if !a.js_truthy() || matches!(&a, JsVal::String(s) if s == "skip") {
                return "本类型未启用「活跃度尚在不小亏离场」（该门不激活）".to_string();
            }
            format!(
                "活跃度尚在（近 30s 成交 ≥{}B）且小亏（浮盈在 -{}%~0）→ 不接受下跌止损离场；活跃度失去或亏损超过 -{}% 才放行",
                str_of(&prop(&a, "minActBnb30s")),
                str_of(&prop(&a, "maxLossPct")),
                str_of(&prop(&a, "maxLossPct"))
            )
        }
        "stall_quiet_hold" => {
            let q = arms.stall_quiet_params.clone();
            if q.is_nullish() || matches!(&q, JsVal::String(s) if s == "skip") {
                return "本类型未启用低活跃度断流过滤（该门不激活）".to_string();
            }
            let tail = if matches!(prop(&q, "mode"), JsVal::String(ref s) if s == "extend") {
                format!(
                    "；断流 ≥{}s 才放行",
                    str_of(&prop(&q, "extendIdleSec"))
                )
            } else {
                "（价格跌了才放行）".to_string()
            };
            format!(
                "买入点位前 30s 成交 <{}B ∧ 断流时价格未跌（距买入后峰值回撤 ≤{}%）→ 过滤断流信号{}",
                str_of(&prop(&q, "lowActBnb30s")),
                str_of(&prop(&q, "maxDrawdownPct")),
                tail
            )
        }
        "weak_zhuang" => format!(
            "检测腿绑定本通过门 ∧ 买入点分类=疑似弱庄币 ∧ 触发时刻近 30s 成交 <{}B（未热）→ 检测通过=卖出；未检出 / 变热=拦截留痕持有",
            num_str(WEAK_ZHUANG_HEAT_MIN_ACT30_BNB)
        ),
        _ => {
            if rh.js_truthy() {
                format!(
                    "峰值浮盈 ≥{} ∧ 现价较发行价 ≤{} ∧ chg5 >{}",
                    str_of(&prop(&rh, "minPeakProfitPct")),
                    str_of(&prop(&rh, "maxLaunchPct")),
                    str_of(&prop(&rh, "minChg5Pct"))
                )
            } else {
                "低位回涨（配置段缺席）".to_string()
            }
        }
    }
}

fn gate_def_for_row(id: &str) -> SellGateDef {
    sell_gate_def(id).unwrap_or(SellGateDef {
        label: "",
        policy_key: None,
        kind: "filter",
    })
}

fn trigger_rule_of(id: &str, arms: &Arms) -> Option<&'static str> {
    const T443: &str = "T443 买入后小额捆绑砸盘确认离场腿：不受本门管";
    const T257: &str = "T257 下跌趋势确认腿：不受本门管";
    const T233: &str = "T233 断流腿：不受本门管";
    match id {
        "famous_hold" | "smart_hold" => {
            if arms.entry_small_sell_bundle_exit_leg {
                Some(T443)
            } else if arms.downtrend_leg {
                Some(T257)
            } else {
                None
            }
        }
        "machine_hold" => {
            if arms.entry_small_sell_bundle_exit_leg {
                Some(T443)
            } else {
                None
            }
        }
        "recovery_hold" => {
            if arms.entry_small_sell_bundle_exit_leg {
                Some(T443)
            } else if arms.stall_leg {
                Some(T233)
            } else {
                None
            }
        }
        _ => None,
    }
}

#[derive(Debug, Clone)]
pub struct SellGateRow {
    pub id: &'static str,
    pub label: &'static str,
    pub kind: &'static str,
    pub value: String,
    pub line: String,
    pub hit: bool,
    pub activated: bool,
    pub blocked: bool,
    pub off_by: Vec<&'static str>,
    pub exempt: JsVal,
    pub trigger_rule: Option<&'static str>,
    pub code: Option<&'static str>,
}

impl SellGateRow {
    pub fn to_jsval(&self) -> JsVal {
        JsVal::object_pairs([
            ("id", JsVal::str(self.id)),
            ("label", JsVal::str(self.label)),
            ("group", JsVal::str("sell")),
            ("source", JsVal::str("gate")),
            ("kind", JsVal::str(self.kind)),
            ("value", JsVal::String(self.value.clone())),
            ("line", JsVal::String(self.line.clone())),
            ("hit", JsVal::Bool(self.hit)),
            ("activated", JsVal::Bool(self.activated)),
            ("blocked", JsVal::Bool(self.blocked)),
            (
                "offBy",
                JsVal::array(self.off_by.iter().map(|s| JsVal::str(*s)).collect()),
            ),
            ("exempt", self.exempt.clone()),
            (
                "triggerRule",
                match self.trigger_rule {
                    Some(s) => JsVal::str(s),
                    None => JsVal::Null,
                },
            ),
            (
                "code",
                match self.code {
                    Some(s) => JsVal::str(s),
                    None => JsVal::Null,
                },
            ),
        ])
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SellGateSummary {
    pub total: usize,
    pub activated: usize,
    pub hit: usize,
    pub exempt: usize,
    pub blocked: usize,
}

impl SellGateSummary {
    pub fn to_jsval(&self) -> JsVal {
        JsVal::object_pairs([
            ("total", JsVal::Number(self.total as f64)),
            ("activated", JsVal::Number(self.activated as f64)),
            ("hit", JsVal::Number(self.hit as f64)),
            ("exempt", JsVal::Number(self.exempt as f64)),
            ("blocked", JsVal::Number(self.blocked as f64)),
        ])
    }
}

#[derive(Debug, Clone)]
pub struct SellGateDecision {
    pub pass: bool,
    pub rule: Option<&'static str>,
    pub primary: Option<(&'static str, &'static str)>,
    pub activation: Activation,
    pub rows: Vec<SellGateRow>,
    pub summary: SellGateSummary,
}

impl SellGateDecision {
    pub fn to_jsval(&self) -> JsVal {
        JsVal::object_pairs([
            ("pass", JsVal::Bool(self.pass)),
            (
                "rule",
                match self.rule {
                    Some(s) => JsVal::str(s),
                    None => JsVal::Null,
                },
            ),
            (
                "primary",
                match self.primary {
                    Some((gate, code)) => JsVal::object_pairs([
                        ("gate", JsVal::str(gate)),
                        ("code", JsVal::str(code)),
                    ]),
                    None => JsVal::Null,
                },
            ),
            ("activation", self.activation.to_jsval()),
            (
                "rows",
                JsVal::array(self.rows.iter().map(|r| r.to_jsval()).collect()),
            ),
            ("summary", self.summary.to_jsval()),
        ])
    }
}

/// `decideSellGateLayer({cfg, factors, leg, policy})`.
pub fn decide_sell_gate_layer(
    cfg: Option<&JsVal>,
    factors: Option<&JsVal>,
    leg: Option<&JsVal>,
    policy: Option<&JsVal>,
) -> SellGateDecision {
    let cfg_val = cfg.unwrap_or(&JsVal::Null);
    let activation = resolve_sell_gate_activation(policy);
    let arms = evaluate_sell_gate_arms(cfg, factors, leg, policy);
    let has_cfg = cfg_val.js_truthy() && prop(cfg_val, "famousHold").js_truthy();
    let policy_on = |gate_id: &str| -> bool {
        match gate_def_for_row(gate_id).policy_key {
            Some(k) => activation.get(k) == Some("active"),
            None => false,
        }
    };
    let section_enabled = |k: &str| -> bool {
        if !cfg_val.js_truthy() {
            return false;
        }
        let sec = prop(cfg_val, k);
        sec.js_truthy() && prop(&sec, "enabled").js_truthy()
    };
    let mut off_by: Vec<(&'static str, Vec<&'static str>)> = Vec::new();
    // weak_zhuang
    let wz_off = if !arms.detection_leg {
        vec!["not_detection_signal"]
    } else if !strict_eq(&arms.pass_gate, &JsVal::str("weak_zhuang")) {
        vec!["bound_to_other_pass_gate"]
    } else {
        Vec::new()
    };
    off_by.push(("weak_zhuang", wz_off));
    off_by.push((
        "famous_hold",
        if !policy_on("famous_hold") {
            vec!["policy_skip"]
        } else {
            Vec::new()
        },
    ));
    let mut sh_off: Vec<&'static str> = Vec::new();
    if !policy_on("smart_hold") {
        sh_off.push("policy_skip");
    }
    if !section_enabled("smartHold") {
        sh_off.push("config_off");
    }
    off_by.push(("smart_hold", sh_off));
    let mut mh_off: Vec<&'static str> = Vec::new();
    if !policy_on("machine_hold") {
        mh_off.push("policy_skip");
    }
    if !section_enabled("machineHold") {
        mh_off.push("config_off");
    }
    off_by.push(("machine_hold", mh_off));
    let mut rh_off: Vec<&'static str> = Vec::new();
    if !policy_on("recovery_hold") {
        rh_off.push("policy_skip");
    }
    if !section_enabled("recoveryHold") {
        rh_off.push("config_off");
    }
    off_by.push(("recovery_hold", rh_off));
    off_by.push((
        "stall_quiet_hold",
        if !policy_on("stall_quiet_hold") {
            vec!["policy_skip"]
        } else {
            Vec::new()
        },
    ));
    off_by.push((
        "activity_hold",
        if !policy_on("activity_hold") {
            vec!["policy_skip"]
        } else {
            Vec::new()
        },
    ));
    if !has_cfg {
        for (id, v) in off_by.iter_mut() {
            if gate_def_for_row(id).kind == "pass" {
                continue;
            }
            *v = vec!["config_off"];
        }
    }
    let off_by_snapshot: Vec<(&'static str, Vec<&'static str>)> = off_by.clone();
    let off_by_map = |id: &str| -> Vec<&'static str> {
        off_by_snapshot
            .iter()
            .find(|(k, _)| *k == id)
            .map(|(_, v)| v.clone())
            .unwrap_or_default()
    };
    let activated_map: Vec<(&'static str, bool)> = SELL_GATE_CHAIN
        .iter()
        .map(|id| (*id, off_by_map(id).is_empty()))
        .collect();
    let activated_of = |id: &str| -> bool {
        activated_map
            .iter()
            .find(|(k, _)| *k == id)
            .map(|(_, v)| *v)
            .unwrap_or(false)
    };
    let hits = |id: &str| -> bool {
        match id {
            "weak_zhuang" => arms.weak_zhuang_hit,
            "famous_hold" => arms.famous_hit,
            "smart_hold" => arms.smart_hit,
            "machine_hold" => arms.machine_hit,
            "recovery_hold" => arms.recovery_hit,
            "stall_quiet_hold" => arms.stall_quiet_hit,
            "activity_hold" => arms.activity_hold_hit,
            _ => false,
        }
    };
    let mut rows: Vec<SellGateRow> = Vec::with_capacity(7);
    for id in SELL_GATE_CHAIN.iter() {
        let gate = gate_def_for_row(id);
        let is_pass = gate.kind == "pass";
        let hit = hits(id);
        let act = activated_of(id);
        let blocked = if is_pass {
            act && !hit
        } else {
            has_cfg && act && hit
        };
        let hit_out = if is_pass {
            hit
        } else if has_cfg {
            hit
        } else {
            false
        };
        let exempt = match *id {
            "famous_hold" => arms.famous_exempt.clone(),
            "smart_hold" => arms.smart_exempt.clone(),
            "machine_hold" => arms.machine_exempt.clone(),
            "recovery_hold" => arms.recovery_exempt.clone(),
            _ => JsVal::Null,
        };
        rows.push(SellGateRow {
            id,
            label: gate.label,
            kind: gate.kind,
            value: row_value(id, Some(cfg_val), &arms),
            line: row_line(id, Some(cfg_val), &arms),
            hit: hit_out,
            activated: act,
            blocked,
            off_by: off_by_map(id),
            exempt,
            trigger_rule: trigger_rule_of(id, &arms),
            code: if blocked { Some(id) } else { None },
        });
    }
    let primary_row = rows.iter().find(|r| r.blocked);
    let primary = primary_row.map(|r| (r.id, r.id));
    let rule = primary_row.map(|r| r.id);
    let summary = SellGateSummary {
        total: rows.len(),
        activated: rows.iter().filter(|r| r.activated).count(),
        hit: rows.iter().filter(|r| r.hit).count(),
        exempt: rows.iter().filter(|r| r.exempt.js_truthy()).count(),
        blocked: rows.iter().filter(|r| r.blocked).count(),
    };
    SellGateDecision {
        pass: primary_row.is_none(),
        rule,
        primary,
        activation,
        rows,
        summary,
    }
}

/// `summarizeSellGateLayer(rows)` (Value-level / arbitrary rows).
pub fn summarize_sell_gate_layer_value(rows: &JsVal) -> JsVal {
    let list: &[JsVal] = match rows {
        JsVal::Array(a) => a.as_slice(),
        _ => &[],
    };
    let is_true = |v: JsVal| matches!(v, JsVal::Bool(true));
    let total = list.len();
    let activated = list.iter().filter(|r| is_true(prop(r, "activated"))).count();
    let hit = list.iter().filter(|r| is_true(prop(r, "hit"))).count();
    let exempt = list.iter().filter(|r| prop(r, "exempt").js_truthy()).count();
    let blocked = list.iter().filter(|r| is_true(prop(r, "blocked"))).count();
    JsVal::object_pairs([
        ("total", JsVal::Number(total as f64)),
        ("activated", JsVal::Number(activated as f64)),
        ("hit", JsVal::Number(hit as f64)),
        ("exempt", JsVal::Number(exempt as f64)),
        ("blocked", JsVal::Number(blocked as f64)),
    ])
}

/// `buildSellGateLayerSection(dec, pointType)` from a JS-value decision object.
pub fn build_sell_gate_layer_section_from_jsval(dec: &JsVal, point_type: &JsVal) -> JsVal {
    let spt = if point_type.js_truthy() {
        JsVal::object_pairs([
            ("type", prop(point_type, "type")),
            ("label", prop(point_type, "label")),
            ("version", prop(point_type, "version")),
        ])
    } else {
        JsVal::Null
    };
    JsVal::object_pairs([
        ("v", JsVal::str(SELL_GATE_LAYER_VERSION)),
        ("pass", JsVal::Bool(matches!(prop(dec, "pass"), JsVal::Bool(true)))),
        ("sellPointType", spt),
        ("activation", prop(dec, "activation")),
        ("summary", prop(dec, "summary")),
        ("primary", prop(dec, "primary")),
        ("rows", prop(dec, "rows")),
    ])
}

/// `buildSellGateLayerSection(dec, pointType)`.
pub fn build_sell_gate_layer_section_val(dec: &SellGateDecision, point_type: &JsVal) -> JsVal {
    let spt = if point_type.js_truthy() {
        JsVal::object_pairs([
            ("type", prop(point_type, "type")),
            ("label", prop(point_type, "label")),
            ("version", prop(point_type, "version")),
        ])
    } else {
        JsVal::Null
    };
    JsVal::object_pairs([
        ("v", JsVal::str(SELL_GATE_LAYER_VERSION)),
        ("pass", JsVal::Bool(dec.pass)),
        ("sellPointType", spt),
        ("activation", dec.activation.to_jsval()),
        ("summary", dec.summary.to_jsval()),
        (
            "primary",
            match dec.primary {
                Some((gate, code)) => JsVal::object_pairs([
                    ("gate", JsVal::str(gate)),
                    ("code", JsVal::str(code)),
                ]),
                None => JsVal::Null,
            },
        ),
        (
            "rows",
            JsVal::array(dec.rows.iter().map(|r| r.to_jsval()).collect()),
        ),
    ])
}

/// Result of `judgeSellGateLayer` (5 keys always present).
#[derive(Debug, Clone)]
pub struct JudgeSellGateLayerResult {
    pub blocked: bool,
    pub rule: Option<&'static str>,
    pub info: JsVal,
    pub point_type: JsVal,
    pub gate_layer: JsVal,
}

impl JudgeSellGateLayerResult {
    pub fn to_jsval(&self) -> JsVal {
        JsVal::object_pairs([
            ("blocked", JsVal::Bool(self.blocked)),
            (
                "rule",
                match self.rule {
                    Some(r) => JsVal::str(r),
                    None => JsVal::Null,
                },
            ),
            ("info", self.info.clone()),
            ("pointType", self.point_type.clone()),
            ("gateLayer", self.gate_layer.clone()),
        ])
    }
    pub fn to_value(&self) -> Value {
        jval(&self.to_jsval())
    }
}

/// `judgeSellGateLayer(cfg, factors, leg, activeById = null, policyById = null)`.
pub fn judge_sell_gate_layer(
    cfg: Option<&JsVal>,
    factors: Option<&JsVal>,
    leg: Option<&JsVal>,
    active_by_id: Option<&JsVal>,
    policy_by_id: Option<&JsVal>,
) -> JudgeSellGateLayerResult {
    let null_v = JsVal::Null;
    let factors_v = factors.unwrap_or(&null_v);
    let legacy: JudgeFactorSellFilterResult =
        judge_factor_sell_filter_opt(cfg, factors_v, leg);
    let cfg_v = cfg.unwrap_or(&null_v);
    let fh_truthy = cfg_v.js_truthy() && prop(cfg_v, "famousHold").js_truthy();
    let has_detection_leg = leg
        .map(|l| l.js_truthy() && matches!(prop(l, "sellKind"), JsVal::String(ref s) if s == "detection"))
        .unwrap_or(false);
    if !fh_truthy && !has_detection_leg {
        return JudgeSellGateLayerResult {
            blocked: false,
            rule: None,
            info: legacy.info,
            point_type: JsVal::Null,
            gate_layer: JsVal::Null,
        };
    }
    let point_type = if fh_truthy {
        classify_sell_point_type_core(
            factors_v,
            active_by_id.unwrap_or(&null_v),
            policy_by_id.unwrap_or(&null_v),
        )
    } else {
        JsVal::Null
    };
    let policy_val = if point_type.js_truthy() {
        prop(&point_type, "policy")
    } else {
        JsVal::Null
    };
    let dec = decide_sell_gate_layer(cfg, factors, leg, Some(&policy_val));
    let section = build_sell_gate_layer_section_val(&dec, &point_type);
    JudgeSellGateLayerResult {
        blocked: !dec.pass,
        rule: dec.rule,
        info: legacy.info,
        point_type,
        gate_layer: section,
    }
}

// ───────────────────────── Value-level entry points ─────────────────────────

pub fn resolve_sell_gate_activation_value(policy: &JsVal) -> Value {
    jval(&resolve_sell_gate_activation(Some(policy)).to_jsval())
}

pub fn evaluate_sell_gate_arms_value(
    cfg: &JsVal,
    factors: &JsVal,
    leg: &JsVal,
    policy: &JsVal,
) -> Value {
    let arms = evaluate_sell_gate_arms(Some(cfg), Some(factors), Some(leg), Some(policy));
    jval(&arms.to_jsval())
}

pub fn decide_sell_gate_layer_value(input: &JsVal) -> Value {
    let cfg = prop(input, "cfg");
    let factors = prop(input, "factors");
    let leg = prop(input, "leg");
    let policy = prop(input, "policy");
    let dec = decide_sell_gate_layer(Some(&cfg), Some(&factors), Some(&leg), Some(&policy));
    jval(&dec.to_jsval())
}

pub fn judge_sell_gate_layer_value(
    cfg: &JsVal,
    factors: &JsVal,
    leg: &JsVal,
    active_by_id: &JsVal,
    policy_by_id: &JsVal,
) -> Value {
    let res = judge_sell_gate_layer(
        Some(cfg),
        Some(factors),
        Some(leg),
        Some(active_by_id),
        Some(policy_by_id),
    );
    res.to_value()
}

/// Pure wrapper-layer early-return contract (engine `_factorSellFilterEvaluate`):
/// no config and non-detection leg → 3 keys `{blocked:false, rule:null, info:null}`.
pub fn factor_sell_filter_evaluate_early_value(cfg_present: bool, leg: &JsVal) -> Value {
    let detection = leg.js_truthy()
        && matches!(prop(leg, "sellKind"), JsVal::String(ref s) if s == "detection");
    if !cfg_present && !detection {
        jobj(vec![
            ("blocked", Value::Bool(false)),
            ("rule", Value::Null),
            ("info", Value::Null),
        ])
    } else {
        Value::Null
    }
}

/// Pure metadata constructor for `_persistFactorSellFilterSignal` (M5 seam; no I/O).
pub fn persist_blocked_signal_shape(
    experiment_id: &JsVal,
    token: &JsVal,
    strategy: &JsVal,
    factors: &JsVal,
    res: &JsVal,
    now_ts: &JsVal,
    stall_ctx: &JsVal,
) -> Value {
    let rule = str_of(&prop(res, "rule"));
    let reason = format!("因子卖出过滤拦截（{}）", rule);
    let mut md: Vec<(String, Value)> = vec![
        ("execution_status".to_string(), Value::String("blocked".into())),
        ("execution_reason".to_string(), Value::String(reason.clone())),
        ("factorSellFilter".to_string(), jval(&prop(res, "info"))),
        (
            "strategyId".to_string(),
            {
                let v = prop(strategy, "id");
                if v.js_truthy() { jval(&v) } else { Value::Null }
            },
        ),
        (
            "strategyName".to_string(),
            {
                let v = prop(strategy, "name");
                if v.js_truthy() { jval(&v) } else { Value::Null }
            },
        ),
        (
            "price".to_string(),
            {
                let v = prop(factors, "currentPrice");
                if v.is_nullish() { Value::Null } else { jval(&v) }
            },
        ),
        (
            "currentPrice".to_string(),
            {
                let v = prop(factors, "currentPrice");
                if v.is_nullish() { Value::Null } else { jval(&v) }
            },
        ),
        (
            "profitPercent".to_string(),
            {
                let v = prop(factors, "profitPercent");
                if v.is_nullish() { Value::Null } else { jval(&v) }
            },
        ),
    ];
    if stall_ctx.js_truthy() {
        md.push(("stallClose".to_string(), jval(stall_ctx)));
    }
    if prop(res, "pointType").js_truthy() {
        md.push(("sellPointType".to_string(), jval(&prop(res, "pointType"))));
    }
    if prop(res, "gateLayer").js_truthy() {
        md.push(("sellGateLayer".to_string(), jval(&prop(res, "gateLayer"))));
    }
    let token_address_raw = prop(token, "token");
    let token_symbol_raw = prop(token, "symbol");
    let signal = jobj(vec![
        ("experimentId", jval(experiment_id)),
        ("tokenAddress", jval(&token_address_raw)),
        (
            "tokenSymbol",
            if token_symbol_raw.js_truthy() {
                jval(&token_symbol_raw)
            } else {
                Value::Null
            },
        ),
        ("chain", Value::String("bsc".into())),
        ("signalType", Value::String("SELL".into())),
        ("action", Value::String("sell".into())),
        ("confidence", jnum(0.0)),
        ("reason", Value::String(format!("🛡 {}", reason))),
        ("metadata", Value::Object(md.into_iter().collect())),
        ("executed", Value::Bool(false)),
        (
            "createdAt",
            {
                let ts = match now_ts {
                    JsVal::Number(n) if n.is_finite() => *n,
                    _ => 0.0,
                };
                jnum(ts)
            },
        ),
    ]);
    signal
}
