//! `scripts/migrate-sell-debounce-legs.cjs` pure functions (T263):
//! `DEFAULT_FILL`, `migrateSellLeg`, `migratePackSellLegs`. Reuses the
//! existing `normalize_sell_leg_debounce` rule/error texts (single truth).
//! Zero DB / network / clock.

use std::sync::Arc;

use super::normalize::normalize_sell_leg_debounce;
use super::value::JsVal;

pub const DEFAULT_DEBOUNCE_MS: f64 = 3500.0;
pub const DEFAULT_MIN_TICKS: f64 = 5.0;
pub const DEFAULT_MAX_WAIT_MS: f64 = 120000.0;

pub fn default_fill() -> JsVal {
    JsVal::object_pairs([
        ("debounceMs", JsVal::Number(DEFAULT_DEBOUNCE_MS)),
        ("minTicks", JsVal::Number(DEFAULT_MIN_TICKS)),
        ("maxWaitMs", JsVal::Number(DEFAULT_MAX_WAIT_MS)),
    ])
}

fn set_prop_ordered(v: &mut JsVal, key: &str, val: JsVal) {
    if let JsVal::Object(arc) = v {
        let entries = Arc::make_mut(arc);
        if let Some(pos) = entries.iter().position(|(k, _)| k == key) {
            entries[pos].1 = val;
        } else {
            entries.push((key.to_string(), val));
        }
    }
}

fn remove_prop(v: &mut JsVal, key: &str) {
    if let JsVal::Object(arc) = v {
        let entries = Arc::make_mut(arc);
        entries.retain(|(k, _)| k != key);
    }
}

fn fmt_sd(sd: &JsVal) -> String {
    let is_obj = matches!(sd, JsVal::Object(_) | JsVal::Array(_));
    let len = match sd {
        JsVal::Object(arc) => arc.len(),
        JsVal::Array(arc) => arc.len(),
        _ => 0,
    };
    if sd.js_truthy() && is_obj && len > 0 {
        sd.js_json_stringify()
    } else {
        "∅".to_string()
    }
}

fn is_sd_obj(sd: &JsVal) -> bool {
    !sd.is_nullish() && matches!(sd, JsVal::Object(_))
}

/// `migrateSellLeg(leg, fill)` → `{leg, action, from, to}`.
pub fn migrate_sell_leg(leg: &JsVal, fill: &JsVal) -> JsVal {
    let l = if matches!(leg, JsVal::Object(_)) {
        leg.clone()
    } else {
        JsVal::object()
    };
    if normalize_sell_leg_debounce(&l).error.is_none() {
        return JsVal::object_pairs([
            ("leg", l),
            ("action", JsVal::str("ok")),
            ("from", JsVal::str("")),
            ("to", JsVal::str("")),
        ]);
    }
    let bypass = matches!(l.prop("bypassDebounce"), JsVal::Bool(true));
    let sd = l.prop("sellDebounce");
    let sd_is_obj = is_sd_obj(&sd);
    let from = format!(
        "{} sellDebounce={}",
        if bypass { "旁路" } else { "非旁路" },
        fmt_sd(&sd)
    );
    if bypass && sd_is_obj {
        let keys = match &sd {
            JsVal::Object(a) => a.len(),
            _ => 0,
        };
        if keys > 0 {
            return JsVal::object_pairs([
                ("leg", l),
                ("action", JsVal::str("conflict")),
                ("from", JsVal::String(from)),
                ("to", JsVal::str("（旁路与确认窗并存，不自动改）")),
            ]);
        }
    }
    if !sd.is_nullish() {
        if !sd_is_obj {
            return JsVal::object_pairs([
                ("leg", l),
                ("action", JsVal::str("invalid")),
                ("from", JsVal::String(from)),
                ("to", JsVal::str("（sellDebounce 非对象，不自动改）")),
            ]);
        }
        let keys: Vec<String> = match &sd {
            JsVal::Object(a) => a.iter().map(|(k, _)| k.clone()).collect(),
            _ => Vec::new(),
        };
        if keys
            .iter()
            .any(|k| !matches!(k.as_str(), "debounceMs" | "minTicks" | "maxWaitMs"))
        {
            return JsVal::object_pairs([
                ("leg", l),
                ("action", JsVal::str("invalid")),
                ("from", JsVal::String(from)),
                ("to", JsVal::str("（sellDebounce 含未知键，不自动改）")),
            ]);
        }
        let tmp = JsVal::object_pairs([("sellDebounce", sd.clone())]);
        let seg = normalize_sell_leg_debounce(&tmp).error;
        if let Some(seg) = seg {
            if !seg.contains("三键须齐全") && !seg.contains("卖腿未配置去抖") {
                return JsVal::object_pairs([
                    ("leg", l),
                    ("action", JsVal::str("invalid")),
                    ("from", JsVal::String(from)),
                    ("to", JsVal::String(format!("（{}，不自动改）", seg))),
                ]);
            }
        }
        let deb_ms = sd.prop("debounceMs");
        if deb_ms.js_to_number() == 0.0 {
            let mut next = l.clone();
            remove_prop(&mut next, "sellDebounce");
            set_prop_ordered(&mut next, "bypassDebounce", JsVal::Bool(true));
            return JsVal::object_pairs([
                ("leg", next),
                ("action", JsVal::str("bypass0")),
                ("from", JsVal::String(from)),
                ("to", JsVal::str("bypassDebounce:true（旧口径 debounceMs:0=立即卖）")),
            ]);
        }
    }
    let mut next = l.clone();
    remove_prop(&mut next, "bypassDebounce");
    let pick = |key: &str, fill_key: &str| -> JsVal {
        if sd_is_obj {
            let v = sd.prop(key);
            if !v.is_nullish() {
                return JsVal::Number(v.js_to_number());
            }
        }
        fill.prop(fill_key)
    };
    let new_sd = JsVal::object_pairs([
        ("debounceMs", pick("debounceMs", "debounceMs")),
        ("minTicks", pick("minTicks", "minTicks")),
        ("maxWaitMs", pick("maxWaitMs", "maxWaitMs")),
    ]);
    let to = new_sd.js_json_stringify();
    set_prop_ordered(&mut next, "sellDebounce", new_sd);
    JsVal::object_pairs([
        ("leg", next),
        ("action", JsVal::str("fill")),
        ("from", JsVal::String(from)),
        ("to", JsVal::String(to)),
    ])
}

/// `migratePackSellLegs(sellLegs, fill)`.
pub fn migrate_pack_sell_legs(sell_legs: &JsVal, fill: &JsVal) -> JsVal {
    let legs: Vec<JsVal> = match sell_legs {
        JsVal::Array(a) => (**a).clone(),
        _ => Vec::new(),
    };
    let mut rows: Vec<JsVal> = Vec::new();
    let mut out: Vec<JsVal> = Vec::new();
    let mut counts = [0usize; 5]; // ok fill bypass0 conflict invalid
    let mut changed = false;
    for (i, leg) in legs.iter().enumerate() {
        let r = migrate_sell_leg(leg, fill);
        let action = r.prop("action").js_to_string();
        let idx = match action.as_str() {
            "ok" => 0,
            "fill" => 1,
            "bypass0" => 2,
            "conflict" => 3,
            "invalid" => 4,
            _ => 0,
        };
        counts[idx] += 1;
        if matches!(action.as_str(), "fill" | "bypass0") {
            changed = true;
        }
        out.push(r.prop("leg"));
        let id_v = if leg.js_truthy() {
            let v = leg.prop("id");
            if v.js_truthy() { v } else { JsVal::Null }
        } else {
            JsVal::Null
        };
        let prio_v = if leg.js_truthy() {
            leg.prop("priority")
        } else {
            leg.clone()
        };
        rows.push(JsVal::object_pairs([
            ("index", JsVal::Number(i as f64)),
            ("id", id_v),
            ("priority", prio_v),
            ("leg", JsVal::Undefined),
            ("action", JsVal::String(action)),
            ("from", r.prop("from")),
            ("to", r.prop("to")),
        ]));
    }
    let remaining_bad = out
        .iter()
        .filter(|l| normalize_sell_leg_debounce(l).error.is_some())
        .count();
    let out_val = JsVal::array(out.clone());
    JsVal::object_pairs([
        ("sellLegs", out_val),
        ("changed", JsVal::Bool(changed)),
        (
            "counts",
            JsVal::object_pairs([
                ("ok", JsVal::Number(counts[0] as f64)),
                ("fill", JsVal::Number(counts[1] as f64)),
                ("bypass0", JsVal::Number(counts[2] as f64)),
                ("conflict", JsVal::Number(counts[3] as f64)),
                ("invalid", JsVal::Number(counts[4] as f64)),
            ]),
        ),
        ("rows", JsVal::array(rows)),
        ("remainingBad", JsVal::Number(remaining_bad as f64)),
    ])
}

/// Silent `normalizeSellLegDebounce` error check (used by tests/CLI helpers).
pub fn leg_error(leg: &JsVal) -> Option<String> {
    normalize_sell_leg_debounce(leg).error
}
