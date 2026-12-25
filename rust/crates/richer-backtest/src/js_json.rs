//! JS-compatible JSON model + serializer (`JSON.stringify` / `JSON.parse`).
//!
//! Why not `serde_json::Value` round-trips: `serde_json` formats floats with its
//! own rules (`1.0` -> `1.0`, `1e20` -> `1e+20`, `0.000004401...` -> `4.401...e-6`),
//! which differ byte-for-byte from ECMAScript `Number::toString` (spec B1).
//! This module keeps object key insertion order and delegates every number to
//! `richer_core::jsnum` (`json_stringify_number`, `string_to_number`, ...).
//!
//! Raw cache lines are represented externally as `raw: String` (TickRow) so
//! reads never re-serialize existing payloads.

use richer_core::jsnum;
use richer_core::jsnum::JsValue;

#[derive(Debug, Clone, PartialEq)]
pub enum JsonValue {
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    Array(Vec<JsonValue>),
    Object(Vec<(String, JsonValue)>),
    /// Pre-serialized JSON text emitted verbatim.
    Raw(String),
}

impl JsonValue {
    pub fn object(entries: Vec<(String, JsonValue)>) -> Self {
        JsonValue::Object(entries)
    }

    pub fn string(s: impl Into<String>) -> Self {
        JsonValue::String(s.into())
    }

    pub fn get(&self, key: &str) -> Option<&JsonValue> {
        match self {
            JsonValue::Object(entries) => {
                // JS JSON.parse duplicate keys: last value wins, first position kept.
                entries
                    .iter()
                    .rev()
                    .find(|(k, _)| k == key)
                    .map(|(_, v)| v)
            }
            _ => None,
        }
    }

    pub fn has(&self, key: &str) -> bool {
        self.get(key).is_some()
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            JsonValue::String(s) => Some(s),
            _ => None,
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            JsonValue::Number(x) => Some(*x),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            JsonValue::Bool(b) => Some(*b),
            _ => None,
        }
    }

    pub fn is_null(&self) -> bool {
        matches!(self, JsonValue::Null)
    }

    /// JS `x != null` (only null/undefined are nullish; missing is handled by caller).
    pub fn is_not_null(&self) -> bool {
        !matches!(self, JsonValue::Null)
    }

    pub fn is_nullish(&self) -> bool {
        matches!(self, JsonValue::Null)
    }

    pub fn as_array(&self) -> Option<&[JsonValue]> {
        match self {
            JsonValue::Array(a) => Some(a),
            _ => None,
        }
    }

    pub fn as_object(&self) -> Option<&[(String, JsonValue)]> {
        match self {
            JsonValue::Object(o) => Some(o),
            _ => None,
        }
    }

    /// JS truthiness (`Boolean(x)`).
    pub fn truthy(&self) -> bool {
        jsnum::truthy(&self.to_js_value())
    }

    /// JS `String(x)` (template-literal interpolation / String()).
    pub fn js_to_string(&self) -> String {
        jsnum::to_string_value(&self.to_js_value())
    }

    /// JS `Number(x)`.
    pub fn js_to_number(&self) -> f64 {
        jsnum::to_number_value(&self.to_js_value())
    }

    pub fn to_js_value(&self) -> JsValue {
        match self {
            JsonValue::Null => JsValue::Null,
            JsonValue::Bool(b) => JsValue::Bool(*b),
            JsonValue::Number(x) => JsValue::Number(*x),
            JsonValue::String(s) => JsValue::Str(s.clone()),
            JsonValue::Array(a) => JsValue::Array(a.iter().map(|v| v.to_js_value()).collect()),
            JsonValue::Object(o) => JsValue::Object(
                o.iter()
                    .map(|(k, v)| (k.clone(), v.to_js_value()))
                    .collect(),
            ),
            JsonValue::Raw(raw) => parse_json(raw)
                .map(|v| v.to_js_value())
                .unwrap_or(JsValue::Undefined),
        }
    }

    /// Byte-exact `JSON.stringify(value)` text.
    pub fn stringify(&self) -> String {
        let mut out = String::new();
        self.write_to(&mut out);
        out
    }

    fn write_to(&self, out: &mut String) {
        match self {
            JsonValue::Null => out.push_str("null"),
            JsonValue::Bool(true) => out.push_str("true"),
            JsonValue::Bool(false) => out.push_str("false"),
            JsonValue::Number(x) => out.push_str(&jsnum::json_stringify_number(*x)),
            JsonValue::String(s) => write_json_string(s, out),
            JsonValue::Array(items) => {
                out.push('[');
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    item.write_to(out);
                }
                out.push(']');
            }
            JsonValue::Object(entries) => {
                out.push('{');
                let mut first = true;
                for (k, v) in entries {
                    if !first {
                        out.push(',');
                    }
                    first = false;
                    write_json_string(k, out);
                    out.push(':');
                    v.write_to(out);
                }
                out.push('}');
            }
            JsonValue::Raw(raw) => out.push_str(raw),
        }
    }
}

/// JS `JSON.stringify` string quoting (ES2019 well-formed JSON.stringify).
pub fn write_json_string(s: &str, out: &mut String) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{0008}' => out.push_str("\\b"),
            '\u{0009}' => out.push_str("\\t"),
            '\u{000A}' => out.push_str("\\n"),
            '\u{000C}' => out.push_str("\\f"),
            '\u{000D}' => out.push_str("\\r"),
            c if (c as u32) < 0x20 => {
                out.push_str("\\u");
                let v = c as u32;
                const HEX: &[u8; 16] = b"0123456789abcdef";
                out.push(HEX[((v >> 12) & 0xF) as usize] as char);
                out.push(HEX[((v >> 8) & 0xF) as usize] as char);
                out.push(HEX[((v >> 4) & 0xF) as usize] as char);
                out.push(HEX[(v & 0xF) as usize] as char);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

/// JS `JSON.stringify(s)` for a string value.
pub fn stringify_string(s: &str) -> String {
    let mut out = String::new();
    write_json_string(s, &mut out);
    out
}

/// Maximum JSON nesting depth. Explicit guard prevents stack overflow on
/// hostile input (`"[".repeat(100_000)` etc.); Node returns SyntaxError, we
/// return `Err` instead of aborting the process.
const MAX_JSON_DEPTH: usize = 512;

/// DIV-M2-001 (Lead accepted 2026-12-24): JS preserves lone surrogates in
/// strings (`"\ud800"`), while Rust `String` is valid UTF-8 and cannot
/// represent them. Unpaired surrogate escapes / split UTF-16 slices are
/// replaced lossily with U+FFFD (accepted difference, not an oracle rewrite;
/// normal cache/DB data contains no lone surrogates).
pub const DIV_M2_001_LONE_SURROGATE_REPLACEMENT: char = '\u{FFFD}';

/// Parse JSON text with ECMAScript number semantics and key insertion order.
/// Duplicate keys: value last-wins, key keeps first position (JS JSON.parse).
pub fn parse_json(text: &str) -> Result<JsonValue, String> {
    let mut p = Parser {
        bytes: text.as_bytes(),
        text,
        i: 0,
    };
    p.skip_ws();
    let v = p.parse_value(0)?;
    p.skip_ws();
    if p.i != p.bytes.len() {
        return Err(p.error());
    }
    Ok(v)
}

/// Strict 4-digit hex escape (uppercase/lowercase both valid; `+` rejected,
/// matching JS `JSON.parse`). Operates on raw bytes so malformed UTF-8 / CJK
/// bytes after `\u` never cause non-char-boundary slicing panics.
fn hex4(bytes: &[u8]) -> Option<u32> {
    if bytes.len() < 4 {
        return None;
    }
    let mut v = 0u32;
    for &b in &bytes[..4] {
        let d = match b {
            b'0'..=b'9' => (b - b'0') as u32,
            b'a'..=b'f' => (b - b'a' + 10) as u32,
            b'A'..=b'F' => (b - b'A' + 10) as u32,
            _ => return None,
        };
        v = (v << 4) | d;
    }
    Some(v)
}

struct Parser<'a> {
    bytes: &'a [u8],
    text: &'a str,
    i: usize,
}

impl<'a> Parser<'a> {
    fn error(&self) -> String {
        // `get` never panics on non-char-boundary offsets; malformed byte
        // sequences always surface as Err, never panic.
        let rest = self.text.get(self.i..).unwrap_or("");
        let shown: String = rest.chars().take(16).collect();
        format!("Unexpected token in JSON at position {}: {}", self.i, shown)
    }

    fn depth_error(&self) -> String {
        format!(
            "Unexpected token in JSON at position {}: maximum nesting depth exceeded ({})",
            self.i, MAX_JSON_DEPTH
        )
    }

    fn skip_ws(&mut self) {
        while self.i < self.bytes.len() {
            match self.bytes[self.i] {
                b' ' | b'\t' | b'\n' | b'\r' => self.i += 1,
                _ => break,
            }
        }
    }

    fn parse_value(&mut self, depth: usize) -> Result<JsonValue, String> {
        if depth > MAX_JSON_DEPTH {
            return Err(self.depth_error());
        }
        self.skip_ws();
        if self.i >= self.bytes.len() {
            return Err(self.error());
        }
        match self.bytes[self.i] {
            b'{' => self.parse_object(depth + 1),
            b'[' => self.parse_array(depth + 1),
            b'"' => Ok(JsonValue::String(self.parse_string()?)),
            b't' => {
                if self.bytes[self.i..].starts_with(b"true") {
                    self.i += 4;
                    Ok(JsonValue::Bool(true))
                } else {
                    Err(self.error())
                }
            }
            b'f' => {
                if self.bytes[self.i..].starts_with(b"false") {
                    self.i += 5;
                    Ok(JsonValue::Bool(false))
                } else {
                    Err(self.error())
                }
            }
            b'n' => {
                if self.bytes[self.i..].starts_with(b"null") {
                    self.i += 4;
                    Ok(JsonValue::Null)
                } else {
                    Err(self.error())
                }
            }
            b'-' | b'0'..=b'9' => self.parse_number(),
            _ => Err(self.error()),
        }
    }

    fn parse_number(&mut self) -> Result<JsonValue, String> {
        let start = self.i;
        if self.bytes[self.i] == b'-' {
            self.i += 1;
        }
        if self.i >= self.bytes.len() {
            return Err(self.error());
        }
        if self.bytes[self.i] == b'0' {
            self.i += 1;
        } else if self.bytes[self.i].is_ascii_digit() {
            while self.i < self.bytes.len() && self.bytes[self.i].is_ascii_digit() {
                self.i += 1;
            }
        } else {
            return Err(self.error());
        }
        if self.i < self.bytes.len() && self.bytes[self.i] == b'.' {
            self.i += 1;
            let ds = self.i;
            while self.i < self.bytes.len() && self.bytes[self.i].is_ascii_digit() {
                self.i += 1;
            }
            if self.i == ds {
                return Err(self.error());
            }
        }
        if self.i < self.bytes.len() && (self.bytes[self.i] == b'e' || self.bytes[self.i] == b'E') {
            self.i += 1;
            if self.i < self.bytes.len()
                && (self.bytes[self.i] == b'+' || self.bytes[self.i] == b'-')
            {
                self.i += 1;
            }
            let ds = self.i;
            while self.i < self.bytes.len() && self.bytes[self.i].is_ascii_digit() {
                self.i += 1;
            }
            if self.i == ds {
                return Err(self.error());
            }
        }
        let sub = &self.text[start..self.i];
        Ok(JsonValue::Number(jsnum::string_to_number(sub)))
    }

    fn parse_string(&mut self) -> Result<String, String> {
        // assumes current byte is '"'
        self.i += 1;
        let mut out = String::new();
        while self.i < self.bytes.len() {
            let b = self.bytes[self.i];
            if b == b'"' {
                self.i += 1;
                return Ok(out);
            }
            if b == b'\\' {
                self.i += 1;
                if self.i >= self.bytes.len() {
                    return Err(self.error());
                }
                let esc = self.bytes[self.i];
                self.i += 1;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\u{0008}'),
                    b'f' => out.push('\u{000C}'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        let code = match hex4(&self.bytes[self.i..]) {
                            Some(v) => v,
                            None => return Err(self.error()),
                        };
                        self.i += 4;
                        if (0xD800..=0xDBFF).contains(&code) {
                            let mut combined = false;
                            if self.i + 6 <= self.bytes.len()
                                && &self.bytes[self.i..self.i + 2] == b"\\u"
                            {
                                if let Some(lo) = hex4(&self.bytes[self.i + 2..self.i + 6]) {
                                    if (0xDC00..=0xDFFF).contains(&lo) {
                                        self.i += 6;
                                        let cp =
                                            0x10000 + ((code - 0xD800) << 10) + (lo - 0xDC00);
                                        if let Some(ch) = char::from_u32(cp) {
                                            out.push(ch);
                                        }
                                        combined = true;
                                    }
                                }
                            }
                            if !combined {
                                // DIV-M2-001 accepted lossy replacement (see const doc).
                                out.push(DIV_M2_001_LONE_SURROGATE_REPLACEMENT);
                            }
                        } else if (0xDC00..=0xDFFF).contains(&code) {
                            out.push(DIV_M2_001_LONE_SURROGATE_REPLACEMENT);
                        } else {
                            out.push(
                                char::from_u32(code)
                                    .unwrap_or(DIV_M2_001_LONE_SURROGATE_REPLACEMENT),
                            );
                        }
                    }
                    _ => return Err(self.error()),
                }
            } else if b < 0x20 {
                return Err(self.error());
            } else {
                let start = self.i;
                while self.i < self.bytes.len()
                    && self.bytes[self.i] != b'"'
                    && self.bytes[self.i] != b'\\'
                    && self.bytes[self.i] >= 0x20
                {
                    self.i += 1;
                }
                out.push_str(&self.text[start..self.i]);
            }
        }
        Err(self.error())
    }

    fn parse_array(&mut self, depth: usize) -> Result<JsonValue, String> {
        self.i += 1;
        let mut items = Vec::new();
        self.skip_ws();
        if self.i < self.bytes.len() && self.bytes[self.i] == b']' {
            self.i += 1;
            return Ok(JsonValue::Array(items));
        }
        loop {
            let v = self.parse_value(depth)?;
            items.push(v);
            self.skip_ws();
            if self.i >= self.bytes.len() {
                return Err(self.error());
            }
            match self.bytes[self.i] {
                b',' => self.i += 1,
                b']' => {
                    self.i += 1;
                    return Ok(JsonValue::Array(items));
                }
                _ => return Err(self.error()),
            }
        }
    }

    fn parse_object(&mut self, depth: usize) -> Result<JsonValue, String> {
        self.i += 1;
        let mut entries: Vec<(String, JsonValue)> = Vec::new();
        self.skip_ws();
        if self.i < self.bytes.len() && self.bytes[self.i] == b'}' {
            self.i += 1;
            return Ok(JsonValue::Object(entries));
        }
        loop {
            self.skip_ws();
            if self.i >= self.bytes.len() || self.bytes[self.i] != b'"' {
                return Err(self.error());
            }
            let key = self.parse_string()?;
            self.skip_ws();
            if self.i >= self.bytes.len() || self.bytes[self.i] != b':' {
                return Err(self.error());
            }
            self.i += 1;
            let val = self.parse_value(depth)?;
            if let Some(slot) = entries.iter_mut().find(|(k, _)| *k == key) {
                slot.1 = val;
            } else {
                entries.push((key, val));
            }
            self.skip_ws();
            if self.i >= self.bytes.len() {
                return Err(self.error());
            }
            match self.bytes[self.i] {
                b',' => self.i += 1,
                b'}' => {
                    self.i += 1;
                    return Ok(JsonValue::Object(entries));
                }
                _ => return Err(self.error()),
            }
        }
    }
}

/// JS `String(number)` for error/log interpolation.
pub fn json_number_display(x: f64) -> String {
    jsnum::number_to_string(x)
}

/// JS `String.prototype.slice(0, n)` measured in UTF-16 code units. A split
/// surrogate pair is replaced lossily with U+FFFD (`from_utf16_lossy`), same
/// accepted DIV-M2-001 difference as lone surrogate escapes.
pub fn slice_utf16(s: &str, n: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    if units.len() <= n {
        return s.to_string();
    }
    String::from_utf16_lossy(&units[..n])
}

/// JS `Array.isArray(v)`.
pub fn is_array(v: &JsonValue) -> bool {
    matches!(v, JsonValue::Array(_))
}

/// JS `typeof v === 'object' && v !== null && !Array.isArray(v)` check used by
/// sidecar validators (`typeof entry[1] === 'object'` includes arrays in JS!).
pub fn is_object_including_array(v: &JsonValue) -> bool {
    matches!(v, JsonValue::Object(_) | JsonValue::Array(_))
}



/// Direct `serde_json::Value -> JsonValue` conversion (semantically identical
/// to `parse_json(&v.to_string())` for JSON-safe values, without the
/// stringify + reparse round-trip). Number semantics match JS `JSON.parse`
/// (f64; overflow integers round to nearest f64 exactly like `as_f64`).
pub fn from_serde_value(v: &serde_json::Value) -> JsonValue {
    match from_serde_value_inner(v, 0) {
        Some(out) => out,
        None => JsonValue::Null,
    }
}

fn from_serde_value_inner(v: &serde_json::Value, depth: usize) -> Option<JsonValue> {
    if depth > MAX_JSON_DEPTH {
        return None;
    }
    match v {
        serde_json::Value::Null => Some(JsonValue::Null),
        serde_json::Value::Bool(b) => Some(JsonValue::Bool(*b)),
        serde_json::Value::Number(n) => Some(JsonValue::Number(n.as_f64()?)),
        serde_json::Value::String(s) => Some(JsonValue::String(s.clone())),
        serde_json::Value::Array(items) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                out.push(from_serde_value_inner(item, depth + 1)?);
            }
            Some(JsonValue::Array(out))
        }
        serde_json::Value::Object(map) => {
            let mut out = Vec::with_capacity(map.len());
            for (k, val) in map {
                out.push((k.clone(), from_serde_value_inner(val, depth + 1)?));
            }
            Some(JsonValue::Object(out))
        }
    }
}

/// `serde_json::Number` from a JS number exactly matching the legacy
/// `JSON.stringify` -> `serde_json::from_str` round-trip (integer vs f64
/// storage rules included so downstream serialization bytes match).
fn json_number_to_serde(x: f64) -> serde_json::Value {
    if !x.is_finite() {
        return serde_json::Value::Null;
    }
    if x == 0.0 {
        // JSON.stringify(-0) === "0" -> serde_json parses integer 0.
        return serde_json::Value::Number(serde_json::Number::from(0));
    }
    let abs = x.abs();
    // Safe integers format as exact integer digits in JS and parse into
    // serde_json's integer storage (u64/i64) — handled without formatting.
    if x.fract() == 0.0 && abs <= 9_007_199_254_740_991.0 {
        if x > 0.0 {
            return serde_json::Value::Number(serde_json::Number::from(x as u64));
        }
        return serde_json::Value::Number(serde_json::Number::from(x as i64));
    }
    // Larger integral magnitudes below 1e21 print as plain integer digits in
    // JS using the shortest decimal representation; that text can differ from
    // the exact binary integer (e.g. 2^63 -> 9223372036854776000) and may land
    // in serde's integer or float storage depending on u64/i64 range. Keep the
    // exact legacy stringify -> parse decision for this narrow band.
    if x.fract() == 0.0 && abs < 1e21 {
        let s = jsnum::number_to_string(x);
        return serde_json::from_str::<serde_json::Value>(&s).unwrap_or(serde_json::Value::Null);
    }
    match serde_json::Number::from_f64(x) {
        Some(n) => serde_json::Value::Number(n),
        None => serde_json::Value::Null,
    }
}

/// Direct `JsonValue -> serde_json::Value` conversion (semantically identical
/// to `serde_json::from_str(&v.stringify())`, without the stringify + reparse
/// round-trip). Numbers follow JS `JSON.stringify` -> `serde_json::from_str`
/// storage rules (integer u64/i64 where the JS text has no fraction/exponent,
/// f64 otherwise; non-finite -> null; +/-0 -> integer 0).
pub fn to_serde_value(v: &JsonValue) -> serde_json::Value {
    match to_serde_value_inner(v, 0) {
        Some(out) => out,
        None => serde_json::Value::Null,
    }
}

fn to_serde_value_inner(v: &JsonValue, depth: usize) -> Option<serde_json::Value> {
    match v {
        JsonValue::Null => Some(serde_json::Value::Null),
        JsonValue::Bool(b) => Some(serde_json::Value::Bool(*b)),
        JsonValue::Number(x) => Some(json_number_to_serde(*x)),
        JsonValue::String(s) => Some(serde_json::Value::String(s.clone())),
        JsonValue::Array(items) => {
            if depth >= 128 {
                return None;
            }
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                out.push(to_serde_value_inner(item, depth + 1)?);
            }
            Some(serde_json::Value::Array(out))
        }
        JsonValue::Object(entries) => {
            if depth >= 128 {
                return None;
            }
            let mut out = serde_json::Map::new();
            for (k, val) in entries {
                out.insert(k.clone(), to_serde_value_inner(val, depth + 1)?);
            }
            Some(serde_json::Value::Object(out))
        }
        JsonValue::Raw(raw) => serde_json::from_str(raw).ok(),
    }
}
