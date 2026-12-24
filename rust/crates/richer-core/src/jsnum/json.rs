//! JSON number helpers (`JSON.stringify(number)` / `JSON.parse`).

use super::number_to_string::number_to_string;
use super::string_to_number::string_to_number;
use super::value::JsValue;
use super::JsSyntaxError;

pub fn json_stringify_number(x: f64) -> String {
    if !x.is_finite() {
        return "null".to_string();
    }
    // `number_to_string` already maps both ±0 to "0".
    number_to_string(x)
}

pub fn json_parse_value(s: &str) -> Result<JsValue, JsSyntaxError> {
    let mut p = Parser {
        s: s.as_bytes(),
        text: s,
        i: 0,
    };
    p.skip_ws();
    let v = p.parse_value()?;
    p.skip_ws();
    if p.i != p.s.len() {
        return Err(p.error());
    }
    Ok(v)
}

pub fn json_parse_number(s: &str) -> Result<f64, JsSyntaxError> {
    match json_parse_value(s)? {
        JsValue::Number(x) => Ok(x),
        _ => Err(JsSyntaxError {
            message: format!("\"{}\" is not valid JSON", s.trim()),
        }),
    }
}

struct Parser<'a> {
    s: &'a [u8],
    text: &'a str,
    i: usize,
}

impl<'a> Parser<'a> {
    fn error(&self) -> JsSyntaxError {
        let tok = self.text[self.i..].trim();
        let shown = if tok.is_empty() {
            self.text.trim()
        } else {
            tok
        };
        JsSyntaxError {
            message: format!("\"{}\" is not valid JSON", shown),
        }
    }

    fn skip_ws(&mut self) {
        while self.i < self.s.len() {
            match self.s[self.i] {
                b' ' | b'\t' | b'\n' | b'\r' => self.i += 1,
                _ => break,
            }
        }
    }

    fn parse_value(&mut self) -> Result<JsValue, JsSyntaxError> {
        self.skip_ws();
        if self.i >= self.s.len() {
            return Err(self.error());
        }
        match self.s[self.i] {
            b'{' => self.parse_object(),
            b'[' => self.parse_array(),
            b'"' => Ok(JsValue::Str(self.parse_string()?)),
            b't' => {
                if self.text[self.i..].starts_with("true") {
                    self.i += 4;
                    Ok(JsValue::Bool(true))
                } else {
                    Err(self.error())
                }
            }
            b'f' => {
                if self.text[self.i..].starts_with("false") {
                    self.i += 5;
                    Ok(JsValue::Bool(false))
                } else {
                    Err(self.error())
                }
            }
            b'n' => {
                if self.text[self.i..].starts_with("null") {
                    self.i += 4;
                    Ok(JsValue::Null)
                } else {
                    Err(self.error())
                }
            }
            b'-' | b'0'..=b'9' => self.parse_number(),
            _ => Err(self.error()),
        }
    }

    fn parse_number(&mut self) -> Result<JsValue, JsSyntaxError> {
        let start = self.i;
        if self.s[self.i] == b'-' {
            self.i += 1;
        }
        if self.i >= self.s.len() {
            return Err(self.error());
        }
        if self.s[self.i] == b'0' {
            self.i += 1;
        } else if self.s[self.i].is_ascii_digit() {
            while self.i < self.s.len() && self.s[self.i].is_ascii_digit() {
                self.i += 1;
            }
        } else {
            return Err(self.error());
        }
        if self.i < self.s.len() && self.s[self.i] == b'.' {
            self.i += 1;
            let ds = self.i;
            while self.i < self.s.len() && self.s[self.i].is_ascii_digit() {
                self.i += 1;
            }
            if self.i == ds {
                return Err(self.error());
            }
        }
        if self.i < self.s.len() && (self.s[self.i] == b'e' || self.s[self.i] == b'E') {
            self.i += 1;
            if self.i < self.s.len() && (self.s[self.i] == b'+' || self.s[self.i] == b'-') {
                self.i += 1;
            }
            let ds = self.i;
            while self.i < self.s.len() && self.s[self.i].is_ascii_digit() {
                self.i += 1;
            }
            if self.i == ds {
                return Err(self.error());
            }
        }
        let sub = &self.text[start..self.i];
        Ok(JsValue::Number(string_to_number(sub)))
    }

    fn parse_string(&mut self) -> Result<String, JsSyntaxError> {
        debug_assert_eq!(self.s[self.i], b'"');
        self.i += 1;
        let mut out = String::new();
        while self.i < self.s.len() {
            let b = self.s[self.i];
            if b == b'"' {
                self.i += 1;
                return Ok(out);
            }
            if b == b'\\' {
                self.i += 1;
                if self.i >= self.s.len() {
                    return Err(self.error());
                }
                let esc = self.s[self.i];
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
                        if self.i + 4 > self.s.len() {
                            return Err(self.error());
                        }
                        let hex = &self.text[self.i..self.i + 4];
                        let code = u32::from_str_radix(hex, 16).map_err(|_| self.error())?;
                        self.i += 4;
                        if (0xD800..=0xDBFF).contains(&code) {
                            // expect low surrogate
                            if self.i + 6 <= self.s.len()
                                && &self.text[self.i..self.i + 2] == "\\u"
                            {
                                let hex2 = &self.text[self.i + 2..self.i + 6];
                                if let Ok(lo) = u32::from_str_radix(hex2, 16) {
                                    if (0xDC00..=0xDFFF).contains(&lo) {
                                        self.i += 6;
                                        let cp = 0x10000 + ((code - 0xD800) << 10) + (lo - 0xDC00);
                                        if let Some(ch) = char::from_u32(cp) {
                                            out.push(ch);
                                        }
                                        continue;
                                    }
                                }
                            }
                            out.push('\u{FFFD}');
                        } else {
                            out.push(char::from_u32(code).unwrap_or('\u{FFFD}'));
                        }
                    }
                    _ => return Err(self.error()),
                }
            } else {
                // Copy a UTF-8 chunk up to the next quote/backslash.
                let start = self.i;
                while self.i < self.s.len()
                    && self.s[self.i] != b'"'
                    && self.s[self.i] != b'\\'
                {
                    self.i += 1;
                }
                out.push_str(&self.text[start..self.i]);
            }
        }
        Err(self.error())
    }

    fn parse_array(&mut self) -> Result<JsValue, JsSyntaxError> {
        self.i += 1;
        let mut items = Vec::new();
        self.skip_ws();
        if self.i < self.s.len() && self.s[self.i] == b']' {
            self.i += 1;
            return Ok(JsValue::Array(items));
        }
        loop {
            let v = self.parse_value()?;
            items.push(v);
            self.skip_ws();
            if self.i >= self.s.len() {
                return Err(self.error());
            }
            match self.s[self.i] {
                b',' => {
                    self.i += 1;
                }
                b']' => {
                    self.i += 1;
                    return Ok(JsValue::Array(items));
                }
                _ => return Err(self.error()),
            }
        }
    }

    fn parse_object(&mut self) -> Result<JsValue, JsSyntaxError> {
        self.i += 1;
        let mut entries = Vec::new();
        self.skip_ws();
        if self.i < self.s.len() && self.s[self.i] == b'}' {
            self.i += 1;
            return Ok(JsValue::Object(entries));
        }
        loop {
            self.skip_ws();
            if self.i >= self.s.len() || self.s[self.i] != b'"' {
                return Err(self.error());
            }
            let key = self.parse_string()?;
            self.skip_ws();
            if self.i >= self.s.len() || self.s[self.i] != b':' {
                return Err(self.error());
            }
            self.i += 1;
            let val = self.parse_value()?;
            entries.push((key, val));
            self.skip_ws();
            if self.i >= self.s.len() {
                return Err(self.error());
            }
            match self.s[self.i] {
                b',' => {
                    self.i += 1;
                }
                b'}' => {
                    self.i += 1;
                    return Ok(JsValue::Object(entries));
                }
                _ => return Err(self.error()),
            }
        }
    }
}
