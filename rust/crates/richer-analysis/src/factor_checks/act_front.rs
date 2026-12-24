//! `actFrontRoute(act, burst, wash, coldStage = false, stallRestart = false)`
//! and the AF route path sets (single source shared by gate_layer / cheat service).

use richer_strategy::JsVal;

pub const AF_REJECT_PATHS: [&str; 3] = ["reject_low", "reject_ultra", "reject_wash"];
pub const AF_SKIP_CHEAT_PATHS: [&str; 3] = ["burst_exempt", "restart_exempt", "high_skip"];

fn is_str(v: &JsVal, s: &str) -> bool {
    matches!(v, JsVal::String(x) if x == s)
}

/// `actFrontRoute(act, burst, wash, coldStage = false, stallRestart = false)`.
///
/// Defaults only apply when the argument is `undefined`; falsy `null/0/''/NaN`
/// and truthy non-matching values follow JS truthiness exactly.
pub fn act_front_route(
    act: &JsVal,
    burst: &JsVal,
    wash: &JsVal,
    cold_stage: &JsVal,
    stall_restart: &JsVal,
) -> &'static str {
    let cold = cold_stage.js_truthy();
    let restart = stall_restart.js_truthy();
    if is_str(act, "low") || is_str(act, "ultra") {
        if burst.js_truthy() {
            return "burst_exempt";
        }
        if is_str(act, "low") && restart {
            return "restart_exempt";
        }
        if is_str(act, "low") && cold {
            return "mid_full";
        }
        return if is_str(act, "low") {
            "reject_low"
        } else {
            "reject_ultra"
        };
    }
    if is_str(act, "high") {
        return if is_str(wash, "strong") {
            "reject_wash"
        } else {
            "high_skip"
        };
    }
    "mid_full"
}

/// Convenience wrapper for 2 defaulted booleans (`undefined` defaults false).
pub fn act_front_route_default(act: &JsVal, burst: &JsVal, wash: &JsVal) -> &'static str {
    act_front_route(act, burst, wash, &JsVal::Undefined, &JsVal::Undefined)
}

pub fn is_af_reject_path(path: &JsVal) -> bool {
    matches!(path, JsVal::String(s) if AF_REJECT_PATHS.contains(&s.as_str()))
}

pub fn is_af_skip_cheat_path(path: &JsVal) -> bool {
    matches!(path, JsVal::String(s) if AF_SKIP_CHEAT_PATHS.contains(&s.as_str()))
}

pub fn af_reject_paths_jsval() -> JsVal {
    JsVal::array(AF_REJECT_PATHS.iter().map(|s| JsVal::str(*s)).collect())
}

pub fn af_skip_cheat_paths_jsval() -> JsVal {
    JsVal::array(AF_SKIP_CHEAT_PATHS.iter().map(|s| JsVal::str(*s)).collect())
}
