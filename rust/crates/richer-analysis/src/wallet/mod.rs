//! O-2 wallet profile builder / observable features / wallet scorer modules.
//! Spec: `docs/rust-migration/specs/richer-analysis/wallet-profile-scoring.md` (r2).

pub mod bad_action_human;
pub mod classifier;
pub mod cli_pure;
pub mod constants;
pub mod observable;
pub mod profile_builder;
pub mod scorer;
pub mod tpa_adapter;

pub use constants::HIGH_FREQ_THRESHOLD;

use richer_strategy::JsVal;

use crate::jsutil::{as_map_entries, as_set_items};

/// JS `for (const x of iterable)` over JSON-like values (Value/typed bridge):
/// Array, String (Unicode code points), `$jsSet`, `$jsMap` (yields `[k, v]` entry
/// arrays). When `falsy_is_empty` is true this models `(x || [])` (falsy → empty);
/// otherwise falsy non-iterables throw with `err_msg` (exact V8 message).
pub fn js_iterable_items(
    v: &JsVal,
    falsy_is_empty: bool,
    err_msg: &str,
) -> Result<Vec<JsVal>, String> {
    if falsy_is_empty && !v.js_truthy() {
        return Ok(Vec::new());
    }
    match v {
        JsVal::Array(a) => Ok(a.iter().cloned().collect()),
        JsVal::String(s) => Ok(s
            .chars()
            .map(|c| JsVal::String(c.to_string()))
            .collect()),
        JsVal::Object(_) => {
            if let Some(items) = as_set_items(v) {
                return Ok(items);
            }
            if let Some(pairs) = as_map_entries(v) {
                return Ok(pairs
                    .into_iter()
                    .map(|(k, val)| JsVal::array(vec![k, val]))
                    .collect());
            }
            Err(err_msg.to_string())
        }
        _ => Err(err_msg.to_string()),
    }
}
