//! Pure service helpers shared by the W6 chart / roster / buy-point-set routes.

pub mod ave_client;
pub mod buy_point_sets;
pub mod rosters;
pub mod series;
pub mod wallet_analysis;

use serde_json::Value;

/// JS `String.prototype.trim()` (Unicode whitespace + U+FEFF BOM).
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || c == '\u{FEFF}')
}

/// JS `JSON.parse` equivalent, mapping parse failures to V8 (Node 23.4)
/// wording for the common single-line cases recorded in W6 fixtures.
pub fn parse_json_js(input: &str) -> Result<Value, String> {
    match serde_json::from_str::<Value>(input) {
        Ok(value) => Ok(value),
        Err(err) => Err(v8_json_parse_error(input, &err)),
    }
}

/// Best-effort mirror of V8 `JSON.parse` SyntaxError messages.
///
/// `serde_json` reports 1-based (line, column); `line == 1` columns count
/// Unicode scalar values from 1. V8 reports "Unexpected token 'c', "<ctx>"
/// is not valid JSON" for invalid tokens and "Unexpected end of JSON input"
/// for empty input. Fixtures lock the two forms used by W6 (`not-json`,
/// empty, stray `}` in object).
fn v8_json_parse_error(input: &str, err: &serde_json::Error) -> String {
    if input.trim().is_empty() {
        return "Unexpected end of JSON input".to_string();
    }
    let msg = err.to_string();
    if err.line() == 1 && (msg.starts_with("expected value") || msg.starts_with("expected ident")) {
        let pos = err.column().saturating_sub(1);
        let chars: Vec<char> = input.chars().collect();
        if let Some(ch) = chars.get(pos) {
            let len = chars.len();
            let start = pos.saturating_sub(10);
            let end = (pos + 10).min(len);
            let mut ctx = String::new();
            if start > 0 {
                ctx.push_str("...");
            }
            for c in &chars[start..end] {
                ctx.push(*c);
            }
            if end < len {
                ctx.push_str("...");
            }
            return format!("Unexpected token '{ch}', \"{ctx}\" is not valid JSON");
        }
    }
    msg
}
