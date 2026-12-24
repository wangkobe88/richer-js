//! Stall-restart shape evaluation (`src/market-analysis/stall-restart.js`, T210).

use richer_core::fa_shared_constants::ACT_STAGE_HOT_MIN_ATH_VS_PCT;
use richer_strategy::JsVal;
use serde_json::Value;

use crate::jsutil::{jobj, jval, prop};

pub const SR_STALL_MIN_SEC: f64 = 60.0;
pub const SR_EXIT_MIN_BNB: f64 = 0.03;
pub const SR_EXIT_MAX_SEC: f64 = 2.0;
pub const SR_EARLY_WALLETS_MIN: f64 = 12.0;
pub const SR_HOLDER_DUST_BNB: f64 = 0.015;
pub const SR_HOLDERS_MIN: f64 = 6.0;
pub const SR_RETENTION_MIN: f64 = 0.55;
pub const SR_ATH_MAX_PCT: f64 = ACT_STAGE_HOT_MIN_ATH_VS_PCT;
pub const SR_VOL_MAX_BNB: f64 = 5.0;

pub const STALL_RESTART_LEG_KEYS: [(&str, &str); 11] = [
    ("stallSec", "burstLastGapSec"),
    ("exitSide", "stallRestartExitSide"),
    ("exitBnb", "stallRestartExitBnb"),
    ("exitToAnchorSec", "stallRestartExitToAnchorSec"),
    ("waveRows", "stallRestartWaveRows"),
    ("earlyWallets", "stallRestartEarlyWallets"),
    ("volPreBnb", "stallRestartVolPreBnb"),
    ("holders", "stallRestartHolders"),
    ("buyers", "stallRestartBuyers"),
    ("retention", "stallRestartRetention"),
    ("athVsLaunchPct", "athVsLaunchPct"),
];

fn is_num(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(n) if n.is_finite() => Some(*n),
        _ => None,
    }
}

/// `evaluateStallRestart(d)` returning legs as JsVals preserving `d &&` falsy semantics.
pub fn evaluate_stall_restart_val(d: &JsVal) -> (bool, Vec<(String, JsVal)>, Vec<String>) {
    let d_truthy = d.js_truthy();
    let mut legs: Vec<(String, JsVal)> = Vec::with_capacity(11);
    for (leg_key, src_key) in STALL_RESTART_LEG_KEYS.iter() {
        let v = if !d_truthy {
            d.clone()
        } else {
            prop(d, src_key)
        };
        legs.push(((*leg_key).to_string(), v));
    }
    let leg = |k: &str| -> JsVal {
        legs.iter()
            .find(|(kk, _)| kk == k)
            .map(|(_, v)| v.clone())
            .unwrap_or(JsVal::Undefined)
    };
    let mut fail: Vec<String> = Vec::new();
    let stall = leg("stallSec");
    match is_num(&stall) {
        Some(n) if n >= SR_STALL_MIN_SEC => {}
        _ => fail.push("stall".to_string()),
    }
    let exit_side = leg("exitSide");
    let exit_bnb = leg("exitBnb");
    let exit_buy_ok = matches!(&exit_side, JsVal::String(s) if s == "BUY")
        && matches!(is_num(&exit_bnb), Some(n) if n >= SR_EXIT_MIN_BNB);
    if !exit_buy_ok {
        fail.push("exitBuy".to_string());
    }
    let wave_rows = leg("waveRows");
    if !matches!(is_num(&wave_rows), Some(n) if n == 1.0) {
        fail.push("loneExit".to_string());
    }
    let eta = leg("exitToAnchorSec");
    let eta_ok = matches!(is_num(&eta), Some(n) if n >= 0.0 && n <= SR_EXIT_MAX_SEC);
    if !eta_ok {
        fail.push("exitNearAnchor".to_string());
    }
    let early = leg("earlyWallets");
    if !matches!(is_num(&early), Some(n) if n >= SR_EARLY_WALLETS_MIN) {
        fail.push("earlyWallets".to_string());
    }
    let holders = leg("holders");
    if !matches!(is_num(&holders), Some(n) if n >= SR_HOLDERS_MIN) {
        fail.push("holders".to_string());
    }
    let retention = leg("retention");
    if !matches!(is_num(&retention), Some(n) if n >= SR_RETENTION_MIN) {
        fail.push("retention".to_string());
    }
    let ath = leg("athVsLaunchPct");
    if !matches!(is_num(&ath), Some(n) if n < SR_ATH_MAX_PCT) {
        fail.push("coldStage".to_string());
    }
    let vol = leg("volPreBnb");
    if !matches!(is_num(&vol), Some(n) if n < SR_VOL_MAX_BNB) {
        fail.push("volume".to_string());
    }
    let hit = fail.is_empty();
    (hit, legs, fail)
}

/// `evaluateStallRestart(d)` fixture-encoded.
pub fn evaluate_stall_restart(d: &JsVal) -> Value {
    let (hit, legs, fail) = evaluate_stall_restart_val(d);
    let legs_obj = jval(&JsVal::object_from(legs));
    let fail_arr = Value::Array(fail.into_iter().map(Value::String).collect());
    jobj(vec![
        ("hit", Value::Bool(hit)),
        ("legs", legs_obj),
        ("fail", fail_arr),
    ])
}

/// Typed result for callers.
#[derive(Debug, Clone, PartialEq)]
pub struct StallRestartResult {
    pub hit: bool,
    pub legs: Vec<(String, JsVal)>,
    pub fail: Vec<String>,
}

impl StallRestartResult {
    pub fn legs_json(&self) -> Value {
        jval(&JsVal::object_from(self.legs.clone()))
    }
}

/// Typed evaluate returning `StallRestartResult`.
pub fn evaluate_stall_restart_typed(d: &JsVal) -> StallRestartResult {
    let (hit, legs, fail) = evaluate_stall_restart_val(d);
    StallRestartResult { hit, legs, fail }
}
