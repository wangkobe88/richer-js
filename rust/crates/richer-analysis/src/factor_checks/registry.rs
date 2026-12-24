//! `factor-pre-buy-check.js` registry / constants / activation sets.
//!
//! All tables are generated from the authoritative JS-oracle fixtures
//! (`registry_constants.json` / `orders_and_hashes.json`) so key order and
//! string content are exact at baseline `093732b3`.

use richer_strategy::JsVal;

include!("registry_generated.rs");

pub use richer_strategy::strategy::constants::FACTOR_PREBUY_VERSION;

fn make_set(items: &[&'static str]) -> std::collections::HashSet<&'static str> {
    items.iter().copied().collect()
}

/// Activation-only arm-code set (117 codes).
pub fn activation_only_set() -> &'static std::collections::HashSet<&'static str> {
    static SET: std::sync::OnceLock<std::collections::HashSet<&'static str>> = std::sync::OnceLock::new();
    SET.get_or_init(|| make_set(ACTIVATION_ONLY_ARM_CODES))
}

/// Convenience alias used by gates.rs filters (same single source).
pub struct ActivationOnlySet;
impl ActivationOnlySet {
    pub fn contains(code: &str) -> bool {
        activation_only_set().contains(code)
    }
}

pub use ActivationOnlySet as ARM_ACTIVATION_ONLY_SET;

pub fn gate_ids() -> impl Iterator<Item = &'static str> {
    GATE_ARM_CODES.iter().map(|(id, _)| *id)
}

pub fn arm_codes() -> Vec<&'static str> {
    GATE_ARM_CODES
        .iter()
        .flat_map(|(_, codes)| codes.iter().copied())
        .collect()
}

pub fn gate_codes(gate_id: &str) -> Option<&'static [&'static str]> {
    GATE_ARM_CODES
        .iter()
        .find(|(id, _)| *id == gate_id)
        .map(|(_, codes)| *codes)
}

pub fn is_activation_only(code: &str) -> bool {
    ACTIVATION_ONLY_ARM_CODES.contains(&code)
}

pub fn is_confirm_gate_skip(code: &str) -> bool {
    CONFIRM_GATE_SKIP_ARM_CODES.contains(&code)
}

pub fn is_regular_arm(code: &str) -> bool {
    REGULAR_ARM_CODES.contains(&code)
}

pub fn is_famous_reason_code(code: &str) -> bool {
    code == "fam_holding_thin" || code == "fam_holding_dumping"
}

/// `GATE_ARM_CODES` serialized in registry order as a `JsVal` object.
pub fn gate_arm_codes_val() -> JsVal {
    JsVal::object_from(
        GATE_ARM_CODES
            .iter()
            .map(|(id, codes)| {
                (
                    (*id).to_string(),
                    JsVal::array(codes.iter().map(|c| JsVal::str(*c)).collect()),
                )
            })
            .collect(),
    )
}

pub fn categories_val() -> JsVal {
    JsVal::array(
        CATEGORIES
            .iter()
            .map(|(id, label, question)| {
                JsVal::object_pairs([
                    ("id", JsVal::str(*id)),
                    ("label", JsVal::str(*label)),
                    ("question", JsVal::str(*question)),
                ])
            })
            .collect(),
    )
}

pub fn category_by_id_val() -> JsVal {
    JsVal::object_from(
        CATEGORY_BY_ID
            .iter()
            .map(|(k, v)| ((*k).to_string(), JsVal::str(*v)))
            .collect(),
    )
}

/// `factorGateCategory(gateId)` — unregistered/unknown gate → `null`.
pub fn factor_gate_category(gate_id: &str) -> JsVal {
    match CATEGORY_BY_ID.iter().find(|(k, _)| *k == gate_id) {
        Some((_, v)) => JsVal::str(*v),
        None => JsVal::Null,
    }
}

/// `factorGateCategory` for non-string inputs (JS `hasOwnProperty` on a string
/// key coerces non-strings; fixtures only pass strings, but keep JS semantics).
pub fn factor_gate_category_val(gate_id: &JsVal) -> JsVal {
    match gate_id {
        JsVal::String(s) => factor_gate_category(s),
        other => {
            let key = other.js_to_string();
            factor_gate_category(&key)
        }
    }
}

/// Registry order (keys only).
pub fn registry_order() -> Vec<&'static str> {
    gate_ids().collect()
}

/// Gate row template static text by gate id.
pub fn gate_template(gate_id: &str) -> Option<(&'static str, &'static str, &'static str, &'static str)> {
    GATE_TEMPLATES
        .iter()
        .find(|(id, _, _, _)| *id == gate_id)
        .copied()
}

pub fn gate_row_order() -> Vec<&'static str> {
    GATE_ROW_ORDER.to_vec()
}

/// `stripConfirmGateSkipArms(policy)`.
///
/// Returns `None` when the original object is returned unchanged (`sameRef`
/// semantics for JS); otherwise `Some(new_policy)` (shallow copy with filtered
/// `factorCheckArmActivate`). Callers writing the fixture projection track the
/// reference identity via the `Option`.
pub fn strip_confirm_gate_skip_arms(policy: &JsVal) -> Option<JsVal> {
    if !policy.js_truthy() {
        return None;
    }
    let activate = policy.prop("factorCheckArmActivate");
    let items = match &activate {
        JsVal::Array(items) => items.as_ref().clone(),
        _ => return None,
    };
    let any_skip = items.iter().any(|c| match c {
        JsVal::String(s) => CONFIRM_GATE_SKIP_ARM_CODES.contains(&s.as_str()),
        _ => false,
    });
    if !any_skip {
        return None;
    }
    let filtered: Vec<JsVal> = items
        .into_iter()
        .filter(|c| match c {
            JsVal::String(s) => !CONFIRM_GATE_SKIP_ARM_CODES.contains(&s.as_str()),
            _ => true,
        })
        .collect();
    let mut entries = policy.own_entries();
    if let Some(pos) = entries.iter().position(|(k, _)| k == "factorCheckArmActivate") {
        entries[pos].1 = JsVal::array(filtered);
    } else {
        entries.push(("factorCheckArmActivate".to_string(), JsVal::array(filtered)));
    }
    Some(JsVal::object_from(entries))
}
