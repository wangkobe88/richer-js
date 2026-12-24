//! Mirror of `src/market-analysis/module-registry.js` (version-key registry).

use super::value::{JsVal, OrderedMap};
use super::constants::{
    ACT_FRONT_FACTOR_VERSION, ACT_FRONT_QUESTIONS_VERSION, BUY_POINT_FACTOR_VERSION,
    BUY_POINT_QUESTIONS_VERSION, CHEAT_FACTOR_VERSION, CHEAT_QUESTIONS_VERSION,
    FACTOR_PREBUY_VERSION, POINT_TYPE_VERSION,
};

pub const MODULE_NAMES: &[&str] = &[
    "factorCheck",
    "cheatCheck",
    "actFrontGate",
    "buyPointCheck",
    "pointType",
];

pub const FACTOR_GENERATION_KEY: &str = "v2";

pub fn is_factor_generation(key: &str) -> bool {
    key == FACTOR_GENERATION_KEY
}

/// Variants per module in registry order.
pub fn module_variants(name: &str) -> Option<&'static [&'static str]> {
    match name {
        "factorCheck" => Some(&["v1"]),
        "cheatCheck" => Some(&["v1", "v2"]),
        "actFrontGate" => Some(&["v1", "v2"]),
        "buyPointCheck" => Some(&["v1", "v2"]),
        "pointType" => Some(&["v1"]),
        _ => None,
    }
}

/// Provider mapping `(module, version key)` to concrete code version constant.
/// Defaults to the baseline constants; tests / M3 can inject their own mapping.
#[derive(Debug, Clone)]
pub struct ModuleVersionProvider {
    overrides: Vec<(String, String, String)>,
}

impl Default for ModuleVersionProvider {
    fn default() -> Self {
        Self::baseline()
    }
}

impl ModuleVersionProvider {
    pub fn baseline() -> Self {
        Self {
            overrides: Vec::new(),
        }
    }

    pub fn with_override(
        mut self,
        module: impl Into<String>,
        key: impl Into<String>,
        version: impl Into<String>,
    ) -> Self {
        self.overrides
            .push((module.into(), key.into(), version.into()));
        self
    }

    pub fn resolve_default(&self, name: &str, key: &str) -> Option<String> {
        if let Some((_, _, v)) = self
            .overrides
            .iter()
            .find(|(m, k, _)| m == name && k == key)
        {
            return Some(v.clone());
        }
        match (name, key) {
            ("factorCheck", "v1") => Some(FACTOR_PREBUY_VERSION.to_string()),
            ("cheatCheck", "v1") => Some(CHEAT_QUESTIONS_VERSION.to_string()),
            ("cheatCheck", "v2") => Some(CHEAT_FACTOR_VERSION.to_string()),
            ("actFrontGate", "v1") => Some(ACT_FRONT_QUESTIONS_VERSION.to_string()),
            ("actFrontGate", "v2") => Some(ACT_FRONT_FACTOR_VERSION.to_string()),
            ("buyPointCheck", "v1") => Some(BUY_POINT_QUESTIONS_VERSION.to_string()),
            ("buyPointCheck", "v2") => Some(BUY_POINT_FACTOR_VERSION.to_string()),
            ("pointType", "v1") => Some(POINT_TYPE_VERSION.to_string()),
            _ => None,
        }
    }
}

/// `assertModuleKey(name, key)` — returns `Err(error.message)`.
pub fn assert_module_key(name: &str, key: &JsVal) -> Result<(), String> {
    let variants = match module_variants(name) {
        Some(v) => v,
        None => {
            return Err(format!(
                "策略包 modules 携带未知模块名 {}（可用：{}）",
                JsVal::String(name.to_string()).js_json_stringify(),
                MODULE_NAMES.join("/")
            ));
        }
    };
    let key_str = match key {
        JsVal::String(s) if variants.contains(&s.as_str()) => s.as_str(),
        _ => {
            return Err(format!(
                "策略包 modules.{} 携带未知版本键 {}（可用：{}）",
                name,
                key.js_json_stringify(),
                variants.join("/")
            ));
        }
    };
    let _ = key_str;
    Ok(())
}

/// `resolveModules(modules)` — returns ordered `{module: version}`.
pub fn resolve_modules(
    modules: &JsVal,
    provider: &ModuleVersionProvider,
) -> Result<OrderedMap, String> {
    if modules.is_nullish() {
        return Ok(OrderedMap::new());
    }
    if !modules.is_object_like() || modules.as_array().is_some() {
        return Err("策略包 modules 段形状非法（须为对象）".to_string());
    }
    let mut out = OrderedMap::new();
    for (name, key) in modules.own_entries() {
        assert_module_key(&name, &key)?;
        let version = provider
            .resolve_default(&name, key.as_str().unwrap_or_default())
            .ok_or_else(|| format!("策略包 modules 内部版本映射缺失: {name}"))?;
        out.insert(name, JsVal::String(version));
    }
    Ok(out)
}

/// `listModuleVersions()` — ordered `{module: [versions...]}`.
pub fn list_module_versions() -> OrderedMap {
    let mut out = OrderedMap::new();
    for name in MODULE_NAMES {
        let variants = module_variants(name).unwrap_or(&[]);
        out.insert(
            (*name).to_string(),
            JsVal::array(
                variants
                    .iter()
                    .map(|v| JsVal::String((*v).to_string()))
                    .collect(),
            ),
        );
    }
    out
}
