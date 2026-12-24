//! Shared strategy-library repository trait + canonical comparison helpers
//! (`StrategyLibraryRepo`; PostgREST transport injected by the host).
//! Validation delegates to `richer_strategy::strategy::validate_pack` — this
//! module does not re-implement pack validation.

use richer_strategy::JsVal;

/// Repository contract mirroring `StrategyLibraryService` list/get/create/update
/// with optimistic concurrency (`expectedVersion`).
pub trait StrategyLibraryRepo {
    /// `svc.list()` rows: `{id, name, version, description?, definition, usageCount?}`.
    fn list(&mut self) -> Result<Vec<JsVal>, String>;
    /// `svc.getById(id)` row (full definition); `None` when missing.
    fn get_by_id(&mut self, id: &str) -> Result<Option<JsVal>, String>;
    /// Lookup by uuid or name (`limit(1)`); `None` when missing.
    fn get_by_key(&mut self, key: &str) -> Result<Option<JsVal>, String>;
    /// Create new pack; returns row with `id`/`version`.
    fn create(&mut self, payload: &JsVal) -> Result<JsVal, String>;
    /// Update with `expectedVersion`; returns row with new `version`.
    fn update(&mut self, id: &str, payload: &JsVal) -> Result<JsVal, String>;
}

/// Unavailable placeholder (fail-loud) for binaries without a DB transport.
pub struct UnavailableStrategyLibraryRepo;
impl StrategyLibraryRepo for UnavailableStrategyLibraryRepo {
    fn list(&mut self) -> Result<Vec<JsVal>, String> {
        Err("strategy_library: 真实 DB 网关未接线（需宿主注入 StrategyLibraryRepo）".into())
    }
    fn get_by_id(&mut self, _id: &str) -> Result<Option<JsVal>, String> {
        Err("strategy_library: 真实 DB 网关未接线".into())
    }
    fn get_by_key(&mut self, _key: &str) -> Result<Option<JsVal>, String> {
        Err("strategy_library: 真实 DB 网关未接线".into())
    }
    fn create(&mut self, _payload: &JsVal) -> Result<JsVal, String> {
        Err("strategy_library: 真实 DB 网关未接线".into())
    }
    fn update(&mut self, _id: &str, _payload: &JsVal) -> Result<JsVal, String> {
        Err("strategy_library: 真实 DB 网关未接线".into())
    }
}

/// Recursive key-sorted canonical JSON string (`JSON.stringify(sortKeys(v))`).
/// Arrays keep order; object keys sorted by UTF-16 code unit order; undefined
/// object values are omitted; NaN/±Infinity serialize as null (JS JSON).
pub fn canonical_json(v: &JsVal) -> String {
    match v {
        JsVal::Undefined => "null".to_string(),
        JsVal::Null => "null".to_string(),
        JsVal::Bool(true) => "true".to_string(),
        JsVal::Bool(false) => "false".to_string(),
        JsVal::Number(n) => {
            if n.is_finite() {
                richer_core::jsnum::number_to_string(*n)
            } else {
                "null".to_string()
            }
        }
        JsVal::String(s) => json_quote(s),
        JsVal::Array(items) => {
            let parts: Vec<String> = items.iter().map(canonical_json).collect();
            format!("[{}]", parts.join(","))
        }
        JsVal::Object(entries) => {
            let mut pairs: Vec<(&String, &JsVal)> = entries
                .iter()
                .filter(|(_, val)| !matches!(val, JsVal::Undefined))
                .map(|(k, val)| (k, val))
                .collect();
            pairs.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
            let parts: Vec<String> = pairs
                .iter()
                .map(|(k, val)| format!("{}:{}", json_quote(k), canonical_json(val)))
                .collect();
            format!("{{{}}}", parts.join(","))
        }
    }
}

fn json_quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Key-order-insensitive definition comparison used for SKIP decisions.
pub fn definitions_equal(a: &JsVal, b: &JsVal) -> bool {
    canonical_json(a) == canonical_json(b)
}
