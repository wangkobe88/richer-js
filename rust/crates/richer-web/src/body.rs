//! Request body parsing middleware semantics:
//! - `express.json({ limit: '50mb' })` (strict mode, body-parser 2.2.2 errors)
//! - `express.urlencoded({ extended: true, limit: '50mb' })` (qs subset)
//!
//! Error messages follow Node v23 / V8 JSON.parse output and body-parser texts
//! because the Express error middleware exposes `err.message` verbatim.

use serde_json::{Map as JsonMap, Number, Value};

use crate::http::Request;
use richer_strategy::strategy::value::runtime_nonfinite_marker;

pub const DEFAULT_BODY_LIMIT_BYTES: usize = 50 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BodyError {
    pub message: String,
}

impl BodyError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum BodyKind {
    Json,
    UrlEncoded,
    Other,
}

fn content_type_parts(header: Option<&str>) -> (String, Option<String>) {
    let raw = match header {
        Some(v) => v,
        None => return (String::new(), None),
    };
    let mut parts = raw.split(';');
    let media = match parts.next() {
        Some(s) => s.trim().to_ascii_lowercase(),
        None => String::new(),
    };
    let mut charset = None;
    for part in parts {
        let trimmed = part.trim();
        if let Some(eq) = trimmed.find('=') {
            let k = trimmed[..eq].trim();
            if k.eq_ignore_ascii_case("charset") {
                let mut v = trimmed[eq + 1..].trim().to_string();
                if v.len() >= 2 && v.starts_with('"') && v.ends_with('"') {
                    v = v[1..v.len() - 1].to_string();
                }
                charset = Some(v.to_ascii_lowercase());
            }
        }
    }
    (media, charset)
}

fn body_kind(content_type: Option<&str>) -> BodyKind {
    let (media, _) = content_type_parts(content_type);
    // type-is with the default `application/json` matcher only matches the
    // exact media type (NOT `application/*+json` suffixes).
    if media == "application/json" {
        BodyKind::Json
    } else if media == "application/x-www-form-urlencoded" {
        BodyKind::UrlEncoded
    } else {
        BodyKind::Other
    }
}

fn charset_of(content_type: Option<&str>) -> String {
    let (_, charset) = content_type_parts(content_type);
    match charset {
        Some(c) if !c.is_empty() => c,
        _ => "utf-8".to_string(),
    }
}

fn validate_charset(kind: &BodyKind, content_type: Option<&str>) -> Result<String, BodyError> {
    let encoding = charset_of(content_type);
    // body-parser/json.js: charset.slice(0, 4) === 'utf-'
    // body-parser/urlencoded.js: charset === 'utf-8' || charset === 'iso-8859-1'
    let valid = match kind {
        BodyKind::Json => encoding.starts_with("utf-"),
        BodyKind::UrlEncoded => encoding == "utf-8" || encoding == "iso-8859-1",
        BodyKind::Other => true,
    };
    if !valid {
        return Err(BodyError::new(format!(
            "unsupported charset \"{}\"",
            encoding.to_ascii_uppercase()
        )));
    }
    Ok(encoding)
}

fn decode_utf16(bytes: &[u8], big_endian: bool) -> String {
    let mut units: Vec<u16> = Vec::with_capacity(bytes.len() / 2);
    let mut i = 0;
    while i + 1 < bytes.len() {
        let unit = if big_endian {
            u16::from_be_bytes([bytes[i], bytes[i + 1]])
        } else {
            u16::from_le_bytes([bytes[i], bytes[i + 1]])
        };
        units.push(unit);
        i += 2;
    }
    if units.first() == Some(&0xFEFF) {
        units.remove(0);
    }
    char::decode_utf16(units.into_iter())
        .map(|res| match res {
            Ok(ch) => ch,
            Err(_) => char::REPLACEMENT_CHARACTER,
        })
        .collect()
}

fn decode_body_bytes(bytes: &[u8], charset: &str) -> String {
    match charset {
        "utf-16le" => decode_utf16(bytes, false),
        "utf-16be" => decode_utf16(bytes, true),
        "utf-16" => {
            if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
                decode_utf16(bytes, true)
            } else {
                decode_utf16(bytes, false)
            }
        }
        "iso-8859-1" => bytes.iter().map(|&b| b as char).collect(),
        _ => {
            let decoded = String::from_utf8_lossy(bytes);
            // iconv-lite strips a leading UTF-8 BOM by default (stripBOM: true).
            match decoded.strip_prefix('\u{FEFF}') {
                Some(rest) => rest.to_string(),
                None => decoded.into_owned(),
            }
        }
    }
}

/// Apply `express.json` + `express.urlencoded` middleware to a request.
pub fn parse_request_body(req: &mut Request, limit_bytes: usize) -> Result<(), BodyError> {
    let content_type = req.header("content-type").map(|s| s.to_string());
    let kind = body_kind(content_type.as_deref());
    if kind == BodyKind::Other {
        return Ok(());
    }
    let header_len = match req.header("content-length") {
        Some(raw) => match raw.trim().parse::<i64>() {
            Ok(v) if v >= 0 => Some(v as usize),
            _ => None,
        },
        None => None,
    };
    let has_body = req.declared_len.is_some()
        || header_len.is_some()
        || !req.body.is_empty()
        || req.body_overflow
        || req.header("transfer-encoding").is_some();
    if !has_body {
        return Ok(());
    }
    // body-parser validates charset before reading the stream / inflating.
    let charset = validate_charset(&kind, content_type.as_deref())?;

    let content_encoding = match req.header("content-encoding") {
        Some(raw) => {
            let trimmed = raw.trim().to_ascii_lowercase();
            if trimmed.is_empty() {
                "identity".to_string()
            } else {
                trimmed
            }
        }
        None => "identity".to_string(),
    };
    let mut decoded_owned: Option<Vec<u8>> = None;
    match content_encoding.as_str() {
        "identity" => {
            let declared = match req.declared_len {
                Some(n) => n.max(req.body.len()),
                None => match header_len {
                    Some(n) => n.max(req.body.len()),
                    None => req.body.len(),
                },
            };
            if req.body_overflow || declared > limit_bytes {
                return Err(BodyError::new("request entity too large"));
            }
            if req.body_size_mismatch {
                return Err(BodyError::new("request size did not match content length"));
            }
        }
        "gzip" | "deflate" => {
            if req.body_overflow {
                return Err(BodyError::new("request entity too large"));
            }
            let inflated = if content_encoding == "gzip" {
                crate::inflate::gunzip(&req.body, Some(limit_bytes))
            } else {
                crate::inflate::inflate_zlib(&req.body, Some(limit_bytes))
            };
            let bytes = match inflated {
                Ok(v) => v,
                Err(crate::inflate::InflateError::TooLarge) => {
                    return Err(BodyError::new("request entity too large"))
                }
                Err(crate::inflate::InflateError::Data(message)) => {
                    return Err(BodyError::new(message))
                }
            };
            if bytes.len() > limit_bytes {
                return Err(BodyError::new("request entity too large"));
            }
            decoded_owned = Some(bytes);
        }
        other => {
            return Err(BodyError::new(format!(
                "unsupported content encoding \"{other}\""
            )));
        }
    }

    let raw_bytes: &[u8] = match &decoded_owned {
        Some(v) => v.as_slice(),
        None => req.body.as_slice(),
    };
    let text = decode_body_bytes(raw_bytes, &charset);
    let parsed = match kind {
        BodyKind::Json => parse_json_strict(&text).map_err(BodyError::new)?,
        BodyKind::UrlEncoded => {
            // body-parser parameterLimit default = 1000 (count = '&' count + 1).
            let amp_count = text.bytes().filter(|&b| b == b'&').count();
            if amp_count >= 1000 {
                return Err(BodyError::new("too many parameters"));
            }
            parse_urlencoded(&text)
        }
        BodyKind::Other => return Ok(()),
    };
    req.parsed_body = Some(parsed);
    Ok(())
}

// ---------------------------------------------------------------------------
// JSON parser with V8-compatible SyntaxError messages (body-parser strict mode)
// ---------------------------------------------------------------------------

/// `express.json` parse() semantics: empty body -> `{}`; strict mode requires
/// first non-whitespace char to be `{` or `[`; errors match V8 messages.
pub fn parse_json_strict(body: &str) -> Result<Value, String> {
    if body.is_empty() {
        return Ok(Value::Object(JsonMap::new()));
    }
    let first = first_non_ws(body);
    let first_char = first.map(|(_, ch)| ch);
    let allowed_start = matches!(first_char, Some('{') | Some('['));
    if !allowed_start {
        let first_char_idx = match first {
            Some((byte_idx, _)) => Some(body[..byte_idx].encode_utf16().count()),
            None => None,
        };
        return Err(strict_syntax_error(body, first_char_idx));
    }
    let mut parser = JsonParser {
        src: body,
        pos: 0,
    };
    parser.skip_ws();
    let value = parser.parse_value()?;
    parser.skip_ws();
    if parser.pos < parser.src.len() {
        return Err(parser.trailing_error(parser.pos));
    }
    Ok(value)
}

fn first_non_ws(body: &str) -> Option<(usize, char)> {
    for (idx, ch) in body.char_indices() {
        if !is_json_ws(ch) {
            return Some((idx, ch));
        }
    }
    None
}

fn is_json_ws(ch: char) -> bool {
    matches!(ch, ' ' | '\t' | '\n' | '\r')
}

/// body-parser `createStrictSyntaxError`: replace the suffix from the first
/// non-whitespace character with `#`, let the V8-style parser produce a
/// message, then substitute the original text back into `#` runs.
fn strict_syntax_error(body: &str, first_char_idx: Option<usize>) -> String {
    let units: Vec<u16> = body.encode_utf16().collect();
    let start_unit = match first_char_idx {
        Some(idx) if idx < units.len() => Some(idx),
        _ => None,
    };
    let (partial, start_unit) = match start_unit {
        Some(idx) => {
            let mut partial = String::from_utf16_lossy(&units[..idx]);
            for _ in idx..units.len() {
                partial.push('#');
            }
            (partial, Some(idx))
        }
        None => (String::new(), None),
    };
    let base_msg = match v8_message_only(&partial) {
        Ok(msg) => msg,
        Err(msg) => msg,
    };
    match start_unit {
        Some(start) => {
            let mut out = String::new();
            let msg_chars: Vec<char> = base_msg.chars().collect();
            let mut i = 0;
            while i < msg_chars.len() {
                if msg_chars[i] == '#' {
                    let mut j = i;
                    while j < msg_chars.len() && msg_chars[j] == '#' {
                        j += 1;
                    }
                    let run_len = j - i;
                    let end_unit = std::cmp::min(start + run_len, units.len());
                    let slice: &[u16] = match units.get(start..end_unit) {
                        Some(v) => v,
                        None => &[],
                    };
                    out.push_str(&String::from_utf16_lossy(slice));
                    i = j;
                } else {
                    out.push(msg_chars[i]);
                    i += 1;
                }
            }
            out
        }
        None => base_msg,
    }
}

fn v8_message_only(input: &str) -> Result<String, String> {
    let mut parser = JsonParser {
        src: input,
        pos: 0,
    };
    parser.skip_ws();
    let value = match parser.parse_value() {
        Ok(v) => v,
        Err(e) => return Err(e),
    };
    let _ = value;
    parser.skip_ws();
    if parser.pos < parser.src.len() {
        return Err(parser.trailing_error(parser.pos));
    }
    Ok(String::new())
}


/// JS numbers have no int/float distinction: `JSON.stringify(1.0)` is `"1"`.
/// Normalize integral f64 values in the exact-integer range to integer numbers.
fn normalize_js_number(n: Number) -> Number {
    if let Some(f) = n.as_f64() {
        if f.is_finite() && f.fract() == 0.0 && f.abs() <= 9_007_199_254_740_992.0 {
            return Number::from(f as i64);
        }
    }
    n
}

struct JsonParser<'a> {
    src: &'a str,
    pos: usize,
}

impl<'a> JsonParser<'a> {
    fn bytes(&self) -> &'a [u8] {
        self.src.as_bytes()
    }

    fn peek(&self) -> Option<u8> {
        self.bytes().get(self.pos).copied()
    }

    fn skip_ws(&mut self) {
        while let Some(b) = self.peek() {
            if b == b' ' || b == b'\t' || b == b'\n' || b == b'\r' {
                self.pos += 1;
            } else {
                break;
            }
        }
    }

    fn char_at(&self, pos: usize) -> Option<char> {
        self.src.get(pos..).and_then(|s| s.chars().next())
    }

    fn units_before(&self, pos: usize) -> usize {
        match self.src.get(..pos) {
            Some(s) => s.chars().map(char::len_utf16).sum(),
            None => 0,
        }
    }

    fn position_error(&self, msg: &str, pos: usize) -> String {
        let prefix = match self.src.get(..pos) {
            Some(s) => s,
            None => "",
        };
        let units = self.units_before(pos);
        let mut line = 1usize;
        let mut col_units = 0usize;
        let mut units_counted = 0usize;
        for ch in prefix.chars() {
            let w = ch.len_utf16();
            units_counted += w;
            if ch == '\n' {
                line += 1;
                col_units = 0;
            } else {
                col_units += w;
            }
            let _ = units_counted;
        }
        let col = col_units + 1;
        let _ = units;
        format!("{msg} in JSON at position {units} (line {line} column {col})")
    }

    fn trailing_error(&self, pos: usize) -> String {
        let msg = "Unexpected non-whitespace character after JSON";
        let full = self.position_error(msg, pos);
        full.replace(
            "Unexpected non-whitespace character after JSON in JSON",
            "Unexpected non-whitespace character after JSON",
        )
    }

    fn token_error(&self, pos: usize) -> String {
        let ch = match self.char_at(pos) {
            Some(c) => c,
            None => return "Unexpected end of JSON input".to_string(),
        };
        let units: Vec<u16> = self.src.encode_utf16().collect();
        let unit_pos = match self.src.get(..pos) {
            Some(prefix) => prefix.encode_utf16().count(),
            None => 0,
        };
        let total = units.len();
        // V8 json-parser context rule:
        // - source length (UTF-16 units) <= 20 → whole source, no ellipses;
        // - otherwise window [pos-10, pos+10) clamped to source; prefix "..."
        //   whenever pos >= 10 (including the pos==10 boundary where the window
        //   still starts at 0), suffix "..." when the window ends before EOF.
        let (start, end, has_prefix, has_suffix) = if total <= 20 {
            (0usize, total, false, false)
        } else {
            let s = unit_pos.saturating_sub(10);
            let e = std::cmp::min(total, unit_pos + 10);
            (s, e, unit_pos >= 10, e < total)
        };
        let snippet = match units.get(start..end) {
            Some(slice) => String::from_utf16_lossy(slice),
            None => String::new(),
        };
        let prefix = if has_prefix { "..." } else { "" };
        let suffix = if has_suffix { "..." } else { "" };
        format!(
            "Unexpected token '{ch}', {prefix}\"{snippet}\"{suffix} is not valid JSON"
        )
    }

    fn parse_value(&mut self) -> Result<Value, String> {
        self.skip_ws();
        let b = match self.peek() {
            Some(b) => b,
            None => return Err("Unexpected end of JSON input".to_string()),
        };
        match b {
            b'{' => self.parse_object(),
            b'[' => self.parse_array(),
            b'"' => self.parse_string().map(Value::String),
            b'-' | b'0'..=b'9' => self.parse_number(),
            b't' => self.parse_literal("true", Value::Bool(true)),
            b'f' => self.parse_literal("false", Value::Bool(false)),
            b'n' => self.parse_literal("null", Value::Null),
            _ => Err(self.token_error(self.pos)),
        }
    }

    fn parse_literal(&mut self, word: &str, value: Value) -> Result<Value, String> {
        for expected in word.bytes() {
            match self.peek() {
                None => return Err("Unexpected end of JSON input".to_string()),
                Some(b) if b == expected => self.pos += 1,
                Some(b) if b == b'-' || b.is_ascii_digit() => {
                    return Err(self.position_error("Unexpected number", self.pos));
                }
                Some(b'"') => {
                    return Err(self.position_error("Unexpected string", self.pos));
                }
                Some(_) => return Err(self.token_error(self.pos)),
            }
        }
        Ok(value)
    }

    fn parse_number(&mut self) -> Result<Value, String> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
            match self.peek() {
                Some(b) if b.is_ascii_digit() => {}
                _ => {
                    return Err(self.position_error("No number after minus sign", self.pos));
                }
            }
        }
        match self.peek() {
            Some(b'0') => {
                self.pos += 1;
                if matches!(self.peek(), Some(b) if b.is_ascii_digit()) {
                    return Err(self.position_error("Unexpected number", self.pos));
                }
            }
            Some(b) if (b'1'..=b'9').contains(&b) => {
                self.pos += 1;
                while matches!(self.peek(), Some(d) if d.is_ascii_digit()) {
                    self.pos += 1;
                }
            }
            _ => {
                return Err(self.position_error("No number after minus sign", self.pos));
            }
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b) if b.is_ascii_digit()) {
                return Err(self.position_error("Unterminated fractional number", self.pos));
            }
            while matches!(self.peek(), Some(d) if d.is_ascii_digit()) {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e') | Some(b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+') | Some(b'-')) {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some(b) if b.is_ascii_digit()) {
                return Err(self.position_error("Exponent part is missing a number", self.pos));
            }
            while matches!(self.peek(), Some(d) if d.is_ascii_digit()) {
                self.pos += 1;
            }
        }
        let slice = match self.src.get(start..self.pos) {
            Some(s) => s,
            None => "",
        };
        if let Ok(Value::Number(n)) = serde_json::from_str::<Value>(slice) {
            return Ok(Value::Number(normalize_js_number(n)));
        }
        // Valid JSON number grammar but outside serde_json's finite f64 range:
        // JS JSON.parse yields ±Infinity (1e400 / -1e400 / 400-digit integers)
        // and 0 for underflow. Keep ±Infinity as a runtime marker until
        // validation/coercion (JSON.stringify maps it to null at output time).
        match slice.parse::<f64>() {
            Ok(f) if f.is_finite() => match Number::from_f64(f) {
                Some(n) => Ok(Value::Number(normalize_js_number(n))),
                None => Ok(Value::Null),
            },
            Ok(f) if f.is_infinite() => Ok(match runtime_nonfinite_marker(f) {
                Some(v) => v,
                None => Value::Null,
            }),
            _ => {
                let sign_neg = slice.starts_with('-');
                let inf = if sign_neg {
                    f64::NEG_INFINITY
                } else {
                    f64::INFINITY
                };
                Ok(match runtime_nonfinite_marker(inf) {
                    Some(v) => v,
                    None => Value::Null,
                })
            }
        }
    }

    fn parse_string(&mut self) -> Result<String, String> {
        // opening quote
        self.pos += 1;
        let mut out = String::new();
        loop {
            let b = match self.peek() {
                Some(b) => b,
                None => return Err(self.position_error("Unterminated string", self.pos)),
            };
            match b {
                b'"' => {
                    self.pos += 1;
                    return Ok(out);
                }
                b'\\' => {
                    self.pos += 1;
                    let esc = match self.peek() {
                        Some(e) => e,
                        None => return Err("Unexpected end of JSON input".to_string()),
                    };
                    match esc {
                        b'"' => {
                            out.push('"');
                            self.pos += 1;
                        }
                        b'\\' => {
                            out.push('\\');
                            self.pos += 1;
                        }
                        b'/' => {
                            out.push('/');
                            self.pos += 1;
                        }
                        b'b' => {
                            out.push('\u{0008}');
                            self.pos += 1;
                        }
                        b'f' => {
                            out.push('\u{000c}');
                            self.pos += 1;
                        }
                        b'n' => {
                            out.push('\n');
                            self.pos += 1;
                        }
                        b'r' => {
                            out.push('\r');
                            self.pos += 1;
                        }
                        b't' => {
                            out.push('\t');
                            self.pos += 1;
                        }
                        b'u' => {
                            self.pos += 1;
                            let code = self.parse_hex4()?;
                            if (0xD800..=0xDBFF).contains(&code) {
                                let after_hi = self.pos;
                                if self.peek() == Some(b'\\')
                                    && self.bytes().get(self.pos + 1).copied() == Some(b'u')
                                {
                                    self.pos += 2;
                                    let low = self.parse_hex4()?;
                                    if (0xDC00..=0xDFFF).contains(&low) {
                                        let combined = 0x10000
                                            + ((code as u32 - 0xD800) << 10)
                                            + (low as u32 - 0xDC00);
                                        match char::from_u32(combined) {
                                            Some(ch) => out.push(ch),
                                            None => out.push('\u{FFFD}'),
                                        }
                                        continue;
                                    }
                                }
                                self.pos = after_hi;
                                out.push('\u{FFFD}');
                            } else if (0xDC00..=0xDFFF).contains(&code) {
                                out.push('\u{FFFD}');
                            } else {
                                match char::from_u32(code as u32) {
                                    Some(ch) => out.push(ch),
                                    None => out.push('\u{FFFD}'),
                                }
                            }
                        }
                        _ => return Err(self.position_error("Bad escaped character", self.pos)),
                    }
                }
                0x00..=0x1f => {
                    return Err(self.position_error(
                        "Bad control character in string literal",
                        self.pos,
                    ));
                }
                _ => {
                    let ch = match self.char_at(self.pos) {
                        Some(c) => c,
                        None => return Err(self.position_error("Unterminated string", self.pos)),
                    };
                    out.push(ch);
                    self.pos += ch.len_utf8();
                }
            }
        }
    }

    fn parse_hex4(&mut self) -> Result<u16, String> {
        let mut val: u16 = 0;
        for _ in 0..4 {
            let b = match self.peek() {
                Some(b) => b,
                None => return Err(self.position_error("Bad Unicode escape", self.pos)),
            };
            let digit = match b {
                b'0'..=b'9' => (b - b'0') as u16,
                b'a'..=b'f' => (b - b'a' + 10) as u16,
                b'A'..=b'F' => (b - b'A' + 10) as u16,
                _ => return Err(self.position_error("Bad Unicode escape", self.pos)),
            };
            val = (val << 4) | digit;
            self.pos += 1;
        }
        Ok(val)
    }

    fn parse_object(&mut self) -> Result<Value, String> {
        self.pos += 1; // {
        self.skip_ws();
        let mut map = JsonMap::new();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(Value::Object(map));
        }
        let mut first = true;
        loop {
            self.skip_ws();
            if first {
                match self.peek() {
                    None => {
                        return Err(self
                            .position_error("Expected property name or '}'", self.pos))
                    }
                    Some(b'"') => {}
                    _ => {
                        return Err(self
                            .position_error("Expected property name or '}'", self.pos))
                    }
                }
            } else {
                match self.peek() {
                    Some(b'"') => {}
                    _ => {
                        return Err(self.position_error(
                            "Expected double-quoted property name",
                            self.pos,
                        ))
                    }
                }
            }
            first = false;
            let key = self.parse_string()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err(self.position_error("Expected ':' after property name", self.pos));
            }
            self.pos += 1;
            self.skip_ws();
            if self.peek().is_none() {
                return Err("Unexpected end of JSON input".to_string());
            }
            let value = self.parse_value()?;
            map.insert(key, value);
            self.skip_ws();
            match self.peek() {
                None => {
                    return Err(
                        self.position_error("Expected ',' or '}' after property value", self.pos)
                    )
                }
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(Value::Object(map));
                }
                Some(b',') => {
                    self.pos += 1;
                    continue;
                }
                Some(_) => {
                    return Err(
                        self.position_error("Expected ',' or '}' after property value", self.pos)
                    )
                }
            }
        }
    }

    fn parse_array(&mut self) -> Result<Value, String> {
        self.pos += 1; // [
        self.skip_ws();
        let mut items = Vec::new();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(Value::Array(items));
        }
        if self.peek().is_none() {
            return Err("Unexpected end of JSON input".to_string());
        }
        loop {
            self.skip_ws();
            if self.peek().is_none() {
                return Err("Unexpected end of JSON input".to_string());
            }
            let value = self.parse_value()?;
            items.push(value);
            self.skip_ws();
            match self.peek() {
                None => {
                    return Err(
                        self.position_error("Expected ',' or ']' after array element", self.pos)
                    )
                }
                Some(b']') => {
                    self.pos += 1;
                    return Ok(Value::Array(items));
                }
                Some(b',') => {
                    self.pos += 1;
                    continue;
                }
                Some(_) => {
                    return Err(
                        self.position_error("Expected ',' or ']' after array element", self.pos)
                    )
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// urlencoded (`qs` extended subset)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
enum KeySeg {
    Key(String),
    ArrayPush,
    Index(usize),
}

fn parse_key_segments(key: &str) -> Vec<KeySeg> {
    let first_bracket = match key.find('[') {
        Some(idx) => idx,
        None => return vec![KeySeg::Key(key.to_string())],
    };
    if first_bracket == 0 {
        return vec![KeySeg::Key(key.to_string())];
    }
    let base = &key[..first_bracket];
    if base.contains(']') {
        return vec![KeySeg::Key(key.to_string())];
    }
    let rest = &key[first_bracket..];
    let mut segs = vec![KeySeg::Key(base.to_string())];
    let mut i = 0;
    let bytes = rest.as_bytes();
    while i < bytes.len() {
        if bytes[i] != b'[' {
            return vec![KeySeg::Key(key.to_string())];
        }
        let close = match rest[i + 1..].find(']') {
            Some(off) => i + 1 + off,
            None => return vec![KeySeg::Key(key.to_string())],
        };
        let inner = &rest[i + 1..close];
        if inner.contains('[') {
            return vec![KeySeg::Key(key.to_string())];
        }
        if inner.is_empty() {
            segs.push(KeySeg::ArrayPush);
        } else if inner.bytes().all(|b| b.is_ascii_digit()) && inner.len() <= 6 {
            match inner.parse::<usize>() {
                Ok(n) if n <= 20 => segs.push(KeySeg::Index(n)),
                Ok(n) => segs.push(KeySeg::Key(n.to_string())),
                Err(_) => segs.push(KeySeg::Key(inner.to_string())),
            }
        } else {
            segs.push(KeySeg::Key(inner.to_string()));
        }
        i = close + 1;
    }
    segs
}

pub fn parse_urlencoded(body: &str) -> Value {
    let mut root = Value::Object(JsonMap::new());
    for pair in body.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k_raw, v_raw) = match pair.find('=') {
            Some(idx) => (&pair[..idx], &pair[idx + 1..]),
            None => (pair, ""),
        };
        let key = crate::http::percent_decode(k_raw, true);
        let val = crate::http::percent_decode(v_raw, true);
        let segs = parse_key_segments(&key);
        insert_segments(&mut root, &segs, val);
    }
    compact_arrays(&mut root);
    root
}

fn new_container(next: Option<&KeySeg>) -> Value {
    match next {
        Some(KeySeg::Key(_)) | None => Value::Object(JsonMap::new()),
        Some(KeySeg::ArrayPush) | Some(KeySeg::Index(_)) => Value::Array(Vec::new()),
    }
}

fn insert_segments(root: &mut Value, segs: &[KeySeg], value: String) {
    if segs.is_empty() {
        return;
    }
    match &segs[0] {
        KeySeg::Key(k) => {
            let obj = match root {
                Value::Object(map) => map,
                _ => {
                    *root = Value::Object(JsonMap::new());
                    match root {
                        Value::Object(map) => map,
                        _ => return,
                    }
                }
            };
            if segs.len() == 1 {
                merge_scalar(obj, k, Value::String(value));
                return;
            }
            let next_kind = &segs[1];
            match next_kind {
                KeySeg::Key(_) => {
                    let entry = obj
                        .entry(k.clone())
                        .or_insert_with(|| Value::Object(JsonMap::new()));
                    if !matches!(entry, Value::Object(_)) {
                        *entry = Value::Object(JsonMap::new());
                    }
                    insert_segments(entry, &segs[1..], value);
                }
                KeySeg::ArrayPush | KeySeg::Index(_) => {
                    let entry = obj
                        .entry(k.clone())
                        .or_insert_with(|| Value::Array(Vec::new()));
                    if !matches!(entry, Value::Array(_)) {
                        *entry = Value::Array(Vec::new());
                    }
                    insert_segments(entry, &segs[1..], value);
                }
            }
        }
        KeySeg::ArrayPush => {
            let arr = match root {
                Value::Array(list) => list,
                _ => {
                    *root = Value::Array(Vec::new());
                    match root {
                        Value::Array(list) => list,
                        _ => return,
                    }
                }
            };
            if segs.len() == 1 {
                arr.push(Value::String(value));
                return;
            }
            // qs merges a bracketed key into the last object element when one
            // exists (e.g. a[][b]=1&a[][b]=2 -> a:[{b:['1','2']}]).
            let merge_into_last = matches!(arr.last(), Some(Value::Object(_)))
                && matches!(segs[1], KeySeg::Key(_));
            if merge_into_last {
                if let Some(last) = arr.last_mut() {
                    insert_segments(last, &segs[1..], value);
                }
            } else {
                let mut child = new_container(segs.get(1));
                insert_segments(&mut child, &segs[1..], value);
                arr.push(child);
            }
        }
        KeySeg::Index(idx) => {
            let arr = match root {
                Value::Array(list) => list,
                _ => {
                    *root = Value::Array(Vec::new());
                    match root {
                        Value::Array(list) => list,
                        _ => return,
                    }
                }
            };
            while arr.len() <= *idx {
                arr.push(Value::Null);
            }
            let slot = &mut arr[*idx];
            if segs.len() == 1 {
                merge_scalar_array(slot, Value::String(value));
            } else {
                if matches!(slot, Value::Null) {
                    *slot = new_container(segs.get(1));
                }
                insert_segments(slot, &segs[1..], value);
            }
        }
    }
}

fn merge_scalar(obj: &mut JsonMap<String, Value>, key: &str, value: Value) {
    match obj.get_mut(key) {
        None => {
            obj.insert(key.to_string(), value);
        }
        Some(existing) => match existing {
            Value::Array(list) => list.push(value),
            _ => {
                let prev = existing.clone();
                *existing = Value::Array(vec![prev, value]);
            }
        },
    }
}

fn merge_scalar_array(slot: &mut Value, value: Value) {
    match slot {
        Value::Null => *slot = value,
        Value::Array(list) => list.push(value),
        _ => {
            let prev = slot.clone();
            *slot = Value::Array(vec![prev, value]);
        }
    }
}

fn compact_arrays(value: &mut Value) {
    match value {
        Value::Array(list) => {
            for item in list.iter_mut() {
                compact_arrays(item);
            }
            list.retain(|item| !item.is_null());
        }
        Value::Object(map) => {
            for item in map.values_mut() {
                compact_arrays(item);
            }
        }
        _ => {}
    }
}

/// Helper for tests/fixtures: encode query pairs like JS `encodeURIComponent`.
pub fn build_query_string(pairs: &[(String, String)]) -> String {
    let mut out = String::new();
    for (i, (k, v)) in pairs.iter().enumerate() {
        if i > 0 {
            out.push('&');
        }
        out.push_str(&crate::http::encode_uri_component(k));
        out.push('=');
        out.push_str(&crate::http::encode_uri_component(v));
    }
    out
}
