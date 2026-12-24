//! `scripts/deploy-factor-generation-pack.cjs` pure `deriveFactorPack`
//! (module version-key swap for Jev → factor generation A/B packs).
//! Reuses `module_registry::assert_module_key` / `FACTOR_GENERATION_KEY`.

use std::sync::Arc;

use super::module_registry::{assert_module_key, FACTOR_GENERATION_KEY};
use super::value::JsVal;

pub const FACTOR_MODULES: [&str; 3] = ["cheatCheck", "actFrontGate", "buyPointCheck"];
pub const DEFAULT_SRC: &str = "trading-standard-v1";
pub const DEFAULT_NAME: &str = "trading-standard-factor";
pub const DEFAULT_NAME_JEV: &str = "trading-standard-jev";

pub fn target_default_name(target: &str) -> Option<&'static str> {
    match target {
        "v1" => Some(DEFAULT_NAME_JEV),
        "v2" if target == FACTOR_GENERATION_KEY => Some(DEFAULT_NAME),
        _ => None,
    }
}

fn json_clone(v: &JsVal) -> JsVal {
    match v {
        JsVal::Undefined => JsVal::Null,
        JsVal::Null => JsVal::Null,
        JsVal::Bool(b) => JsVal::Bool(*b),
        JsVal::Number(n) => {
            if n.is_finite() {
                JsVal::Number(*n)
            } else {
                JsVal::Null
            }
        }
        JsVal::String(s) => JsVal::String(s.clone()),
        JsVal::Array(items) => JsVal::array(items.iter().map(json_clone).collect()),
        JsVal::Object(entries) => JsVal::object_from(
            entries
                .iter()
                .filter(|(_, val)| !matches!(val, JsVal::Undefined))
                .map(|(k, val)| (k.clone(), json_clone(val)))
                .collect(),
        ),
    }
}

fn set(v: &mut JsVal, k: &str, val: JsVal) {
    if let JsVal::Object(arc) = v {
        let entries = Arc::make_mut(arc);
        if let Some(pos) = entries.iter().position(|(key, _)| key == k) {
            entries[pos].1 = val;
        } else {
            entries.push((k.to_string(), val));
        }
    }
}

fn has(v: &JsVal, k: &str) -> bool {
    matches!(v, JsVal::Object(arc) if arc.iter().any(|(key, _)| key == k))
}

/// `deriveFactorPack(srcDef, onlyKeys, targetKey)` →
/// `{definition, swapped, kept, already}`.
pub fn derive_factor_pack(
    src_def: &JsVal,
    only_keys: Option<&[String]>,
    target_key: &str,
) -> Result<JsVal, String> {
    if !matches!(src_def, JsVal::Object(_)) {
        return Err("源包 definition 非对象".to_string());
    }
    if target_default_name(target_key).is_none() {
        return Err("--to 仅支持 v1（Jev 代）/ v2（因子代）".to_string());
    }
    let keys: Vec<String> = match only_keys {
        Some(k) if !k.is_empty() => k.to_vec(),
        _ => FACTOR_MODULES.iter().map(|s| s.to_string()).collect(),
    };
    for k in &keys {
        if !FACTOR_MODULES.contains(&k.as_str()) {
            return Err(format!(
                "--only 含无因子代的模块 \"{}\"（可换：{}）",
                k,
                FACTOR_MODULES.join("/")
            ));
        }
    }
    let src_mods = src_def.prop("modules");
    if !matches!(src_mods, JsVal::Undefined | JsVal::Null)
        && !matches!(src_mods, JsVal::Object(_))
    {
        return Err("源包 modules 段形状非法（须为对象）".to_string());
    }
    let mut definition = json_clone(src_def);
    let mut swapped: Vec<JsVal> = Vec::new();
    let mut kept: Vec<JsVal> = Vec::new();
    let mut already: Vec<JsVal> = Vec::new();
    let mut mods = match definition.prop("modules") {
        m @ JsVal::Object(_) => m,
        _ => JsVal::object(),
    };
    for k in FACTOR_MODULES {
        if !has(&mods, k) {
            continue;
        }
        let cur = mods.prop(k);
        assert_module_key(k, &cur)?;
        if !keys.iter().any(|x| x == k) {
            kept.push(JsVal::str(k));
        } else if matches!(&cur, JsVal::String(s) if s == target_key) {
            already.push(JsVal::str(k));
        } else {
            set(&mut mods, k, JsVal::str(target_key));
            swapped.push(JsVal::str(k));
        }
    }
    if matches!(&mods, JsVal::Object(a) if !a.is_empty()) {
        set(&mut definition, "modules", mods);
    }
    Ok(JsVal::object_pairs([
        ("definition", definition),
        ("swapped", JsVal::array(swapped)),
        ("kept", JsVal::array(kept)),
        ("already", JsVal::array(already)),
    ]))
}
