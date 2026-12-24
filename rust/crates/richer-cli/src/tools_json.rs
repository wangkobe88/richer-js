//! Ordered JSON helpers for M3 tool outputs: parse preserves JS key order and
//! numbers round-trip via `richer_core::jsnum` (matching `JSON.parse` /
//! `JSON.stringify(doc, null, 2)` byte-for-byte).

use richer_backtest::js_json::{parse_json, stringify_string, JsonValue};
use richer_core::jsnum;
use richer_strategy::JsVal;

fn jv_to_jsval(v: &JsonValue) -> JsVal {
    match v {
        JsonValue::Null => JsVal::Null,
        JsonValue::Bool(b) => JsVal::Bool(*b),
        JsonValue::Number(x) => JsVal::Number(*x),
        JsonValue::String(s) => JsVal::String(s.clone()),
        JsonValue::Array(items) => JsVal::array(items.iter().map(jv_to_jsval).collect()),
        JsonValue::Object(entries) => {
            JsVal::object_from(entries.iter().map(|(k, v)| (k.clone(), jv_to_jsval(v))).collect())
        }
        JsonValue::Raw(raw) => parse_jsval_lenient(raw),
    }
}

fn parse_jsval_lenient(raw: &str) -> JsVal {
    // Raw is only produced by cache-row sidecars; fall back to string text.
    JsVal::String(raw.to_string())
}

/// Parse JSON text into ordered `JsVal` (key insertion order preserved).
pub fn parse_ordered(text: &str) -> Result<JsVal, String> {
    let jv = parse_json(text)?;
    Ok(jv_to_jsval(&jv))
}

/// `JSON.stringify(v, null, 2)` (JS indent semantics: empty containers stay
/// inline; `undefined` object values are omitted, arrays become `null`).
pub fn pretty_stringify(v: &JsVal) -> String {
    pretty_stringify_indent(v, 2)
}

/// `JSON.stringify(v, null, indent)` with configurable indent width.
pub fn pretty_stringify_indent(v: &JsVal, indent: usize) -> String {
    let mut out = String::new();
    write_pretty_indent(v, 0, indent, &mut out);
    out
}

fn push_indent_n(out: &mut String, level: usize, width: usize) {
    for _ in 0..(level * width) {
        out.push(' ');
    }
}

fn write_pretty_indent(v: &JsVal, level: usize, width: usize, out: &mut String) {
    match v {
        JsVal::Null => out.push_str("null"),
        JsVal::Undefined => out.push_str("null"),
        JsVal::Bool(true) => out.push_str("true"),
        JsVal::Bool(false) => out.push_str("false"),
        JsVal::Number(x) => out.push_str(&jsnum::json_stringify_number(*x)),
        JsVal::String(s) => out.push_str(&stringify_string(s)),
        JsVal::Array(items) => {
            if items.is_empty() {
                out.push_str("[]");
                return;
            }
            out.push_str("[\n");
            for (i, it) in items.iter().enumerate() {
                if i > 0 {
                    out.push_str(",\n");
                }
                push_indent_n(out, level + 1, width);
                write_pretty_indent(it, level + 1, width, out);
            }
            out.push('\n');
            push_indent_n(out, level, width);
            out.push(']');
        }
        JsVal::Object(entries) => {
            let visible: Vec<&(String, JsVal)> = entries
                .iter()
                .filter(|(_, val)| !matches!(val, JsVal::Undefined))
                .collect();
            if visible.is_empty() {
                out.push_str("{}");
                return;
            }
            out.push_str("{\n");
            for (i, (k, val)) in visible.iter().enumerate() {
                if i > 0 {
                    out.push_str(",\n");
                }
                push_indent_n(out, level + 1, width);
                out.push_str(&stringify_string(k));
                out.push_str(": ");
                write_pretty_indent(val, level + 1, width, out);
            }
            out.push('\n');
            push_indent_n(out, level, width);
            out.push('}');
        }
    }
}

/// `JSON.stringify(v)` compact.
pub fn compact_stringify(v: &JsVal) -> String {
    match v {
        // JS `JSON.stringify(undefined)` returns undefined; template `${...}` renders "undefined".
        JsVal::Undefined => "undefined".to_string(),
        JsVal::Null => "null".to_string(),
        other => other.js_json_stringify(),
    }
}

