//! Shared data shapes: tick rows, decoded trades, errors, JS value helpers.

use std::fmt;

use richer_core::jsnum::{self, JsValue};
use serde_json::{Map, Value};

pub const MAX_SAFE_INTEGER: f64 = 9007199254740991.0;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CollectorError {
    UnsupportedPlatform(String),
    Config(String),
    Abi(String),
    Other(String),
}

impl CollectorError {
    pub fn message(&self) -> String {
        match self {
            CollectorError::UnsupportedPlatform(p) => format!("Unsupported platform: {}", p),
            CollectorError::Config(m) => m.clone(),
            CollectorError::Abi(m) => m.clone(),
            CollectorError::Other(m) => m.clone(),
        }
    }
}

impl fmt::Display for CollectorError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message())
    }
}

impl std::error::Error for CollectorError {}

#[derive(Debug, Clone, PartialEq)]
pub struct TickRow {
    pub experiment_id: Option<String>,
    pub token_address: String,
    pub tx_hash: String,
    pub log_index: f64,
    pub trade_type: String,
    pub trader_address: String,
    pub sender_address: Option<String>,
    pub price_bnb: f64,
    pub price_usd: Option<f64>,
    pub bnb_amount: f64,
    pub token_amount: f64,
    pub price_outlier: bool,
    pub block_number: f64,
    pub block_time: String,
    pub received_at: String,
    pub platform: String,
    pub quote_token: Option<String>,
}

fn num_val(x: f64) -> Value {
    if x.is_finite() {
        if x == 0.0 {
            Value::from(0)
        } else if x.fract() == 0.0 && x.abs() <= MAX_SAFE_INTEGER {
            Value::from(x as i64)
        } else {
            Value::from(x)
        }
    } else {
        Value::Null
    }
}

impl TickRow {
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        match &self.experiment_id {
            Some(s) => {
                m.insert("experiment_id".to_string(), Value::String(s.clone()));
            }
            None => {
                m.insert("experiment_id".to_string(), Value::Null);
            }
        }
        m.insert(
            "token_address".to_string(),
            Value::String(self.token_address.clone()),
        );
        m.insert("tx_hash".to_string(), Value::String(self.tx_hash.clone()));
        m.insert("log_index".to_string(), num_val(self.log_index));
        m.insert(
            "trade_type".to_string(),
            Value::String(self.trade_type.clone()),
        );
        m.insert(
            "trader_address".to_string(),
            Value::String(self.trader_address.clone()),
        );
        match &self.sender_address {
            Some(s) => {
                m.insert("sender_address".to_string(), Value::String(s.clone()));
            }
            None => {
                m.insert("sender_address".to_string(), Value::Null);
            }
        }
        m.insert("price_bnb".to_string(), num_val(self.price_bnb));
        match self.price_usd {
            Some(p) => {
                m.insert("price_usd".to_string(), num_val(p));
            }
            None => {
                m.insert("price_usd".to_string(), Value::Null);
            }
        }
        m.insert("bnb_amount".to_string(), num_val(self.bnb_amount));
        m.insert("token_amount".to_string(), num_val(self.token_amount));
        m.insert("price_outlier".to_string(), Value::Bool(self.price_outlier));
        m.insert("block_number".to_string(), num_val(self.block_number));
        m.insert(
            "block_time".to_string(),
            Value::String(self.block_time.clone()),
        );
        m.insert(
            "received_at".to_string(),
            Value::String(self.received_at.clone()),
        );
        m.insert("platform".to_string(), Value::String(self.platform.clone()));
        match &self.quote_token {
            Some(q) => {
                m.insert("quote_token".to_string(), Value::String(q.clone()));
            }
            None => {
                m.insert("quote_token".to_string(), Value::Null);
            }
        }
        Value::Object(m)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct DecodedTick {
    pub token: String,
    pub trade_type: String,
    pub trader: String,
    pub price_bnb: f64,
    pub token_amount: f64,
    pub bnb_amount: f64,
    pub offers: Option<f64>,
    pub funds_bnb: Option<f64>,
    pub quote_token: Option<String>,
    pub block_number: f64,
    pub block_time_ms: f64,
    pub tx_hash: String,
    pub log_index: f64,
    pub ws_log_at: Option<f64>,
}

// ── JS value helpers ───────────────────────────────────────────────────

/// JS truthiness for parsed JSON values.
pub fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => {
            let x = n.as_f64().unwrap_or(f64::NAN);
            x != 0.0 && !x.is_nan()
        }
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(_)) => true,
        Some(Value::Object(m)) => {
            // Codec-marked JS primitives (fixtures): undefined/NaN/-0/0n are falsy.
            if m.len() == 1 {
                if m.get("$jsUndefined").is_some() {
                    return false;
                }
                if let Some(Value::String(x)) = m.get("$jsNumber") {
                    return x != "NaN" && x != "-0";
                }
                if let Some(Value::String(x)) = m.get("$jsBigInt") {
                    return x.trim_start_matches('-').trim_start_matches('0') != "";
                }
            }
            true
        }
    }
}

/// `Number(x)` JS coercion for parsed JSON values (undefined = missing).
pub fn js_number_of(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(val) => {
            let decoded = jsnum::decode_value(val);
            jsnum::to_number_value(&decoded)
        }
    }
}

/// `String(x)` JS conversion for parsed JSON values.
pub fn js_string_of(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => jsnum::number_to_string(n.as_f64().unwrap_or(f64::NAN)),
        Some(Value::Object(m)) => {
            if m.len() == 1 {
                if m.get("$jsUndefined").is_some() {
                    return "undefined".to_string();
                }
                if let Some(Value::String(x)) = m.get("$jsNumber") {
                    return x.clone();
                }
                if let Some(Value::String(x)) = m.get("$jsBigInt") {
                    return x.clone();
                }
                if m.get("$jsThrow").is_some() {
                    let t = m.get("$jsThrow").and_then(|v| v.as_object());
                    let name = t.and_then(|o| o.get("name")).and_then(|v| v.as_str()).unwrap_or("Error");
                    let msg = t.and_then(|o| o.get("message")).and_then(|v| v.as_str()).unwrap_or("");
                    return format!("{}: {}", name, msg);
                }
            }
            serde_json::to_string(&Value::Object(m.clone())).unwrap_or_else(|_| "[object Object]".to_string())
        }
        Some(other) => serde_json::to_string(other).unwrap_or_else(|_| "null".to_string()),
    }
}

/// `Number(x).toString(16)` for integers (block numbers in RPC params).
pub fn js_number_to_hex(x: f64) -> String {
    if x.is_nan() {
        return "NaN".to_string();
    }
    if x == f64::INFINITY {
        return "Infinity".to_string();
    }
    if x == f64::NEG_INFINITY {
        return "-Infinity".to_string();
    }
    if x < 0.0 {
        return format!("-{}", js_number_to_hex(-x));
    }
    if x.fract() == 0.0 && x < 1.8446744073709552e19 {
        return format!("{:x}", x as u128);
    }
    // fractional hex (rare): integer part only + fraction digits
    let ip = x.floor();
    let ip_hex = if ip < 1.8446744073709552e19 {
        format!("{:x}", ip as u128)
    } else {
        "0".to_string()
    };
    let mut frac = x - ip;
    let mut s = ip_hex;
    if frac > 0.0 {
        s.push('.');
        for _ in 0..12 {
            frac *= 16.0;
            let d = frac.floor() as u32;
            s.push_str(&format!("{:x}", d.min(15)));
            frac -= frac.floor();
            if frac == 0.0 {
                break;
            }
        }
    }
    s
}

/// JS `parseInt(str, 16)` for string/number/hex JSON values.
pub fn parse_int_hex(v: Option<&Value>) -> f64 {
    let s = match v {
        None | Some(Value::Null) => return f64::NAN,
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => {
            // parseInt(Number) converts to string first
            jsnum::number_to_string(n.as_f64().unwrap_or(f64::NAN))
        }
        Some(Value::Bool(b)) => {
            if *b {
                "true".to_string()
            } else {
                "false".to_string()
            }
        }
        Some(_) => return f64::NAN,
    };
    parse_int_hex_str(&s)
}

pub fn parse_int_hex_str(input: &str) -> f64 {
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    while i < chars.len() && chars[i].is_whitespace() {
        i += 1;
    }
    let mut sign = 1.0f64;
    if i < chars.len() && (chars[i] == '-' || chars[i] == '+') {
        if chars[i] == '-' {
            sign = -1.0;
        }
        i += 1;
    }
    if i + 1 < chars.len() && chars[i] == '0' && (chars[i + 1] == 'x' || chars[i + 1] == 'X') {
        i += 2;
    }
    let mut acc = 0.0f64;
    let mut any = false;
    while i < chars.len() {
        if let Some(d) = chars[i].to_digit(16) {
            acc = acc * 16.0 + d as f64;
            any = true;
            i += 1;
        } else {
            break;
        }
    }
    if !any {
        f64::NAN
    } else {
        sign * acc
    }
}

pub fn parse_int_hex_i64(v: Option<&Value>) -> Option<i64> {
    let x = parse_int_hex(v);
    if x.is_finite() {
        Some(x as i64)
    } else {
        None
    }
}

/// Convert a JS string to a BigUint-like decimal string for wei values.
pub fn normalize_bigint_string(s: &str) -> String {
    let t = s.trim();
    if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        if let Some(b) = jsnum::bigint::BigUint::from_radix_digits(hex, 16) {
            return b.to_decimal_string();
        }
    }
    if let Some(b) = jsnum::bigint::BigUint::from_radix_digits(t, 10) {
        return b.to_decimal_string();
    }
    t.to_string()
}

/// `ethers.formatEther(weiBigInt)` decimal string (18 decimals, trimmed).
pub fn format_ether_str(wei: &str) -> String {
    let t = wei.trim();
    if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        if let Some(b) = jsnum::bigint::BigUint::from_radix_digits(hex, 16) {
            return format_units_decimal(&b.to_decimal_string(), 18);
        }
    }
    if let Some(b) = jsnum::bigint::BigUint::from_radix_digits(t, 10) {
        return format_units_decimal(&b.to_decimal_string(), 18);
    }
    if t.starts_with('-') {
        let inner = format_ether_str(&t[1..]);
        return format!("-{}", inner);
    }
    "0".to_string()
}

pub fn format_units_decimal(dec: &str, decimals: usize) -> String {
    let is_neg = dec.starts_with('-');
    let body = if is_neg { &dec[1..] } else { dec };
    let trimmed = body.trim_start_matches('0');
    let digits = if trimmed.is_empty() { "0" } else { trimmed };
    let out = if digits == "0" {
        "0".to_string()
    } else if decimals == 0 {
        digits.to_string()
    } else if digits.len() <= decimals {
        let zeros = "0".repeat(decimals - digits.len());
        let frac = format!("{}{}", zeros, digits);
        let frac = frac.trim_end_matches('0');
        if frac.is_empty() {
            "0".to_string()
        } else {
            format!("0.{}", frac)
        }
    } else {
        let split = digits.len() - decimals;
        let int_part = &digits[..split];
        let frac = digits[split..].trim_end_matches('0');
        if frac.is_empty() {
            int_part.to_string()
        } else {
            format!("{}.{}", int_part, frac)
        }
    };
    if is_neg && out != "0" {
        format!("-{}", out)
    } else {
        out
    }
}

/// `Number(ethers.formatEther(weiBigInt))`.
pub fn format_ether_f64(wei: &str) -> f64 {
    jsnum::string_to_number(&format_ether_str(wei))
}

/// `new Date(ms).toISOString()`.
pub fn iso_from_ms(ms: f64) -> String {
    if !ms.is_finite() {
        return "Invalid Date".to_string();
    }
    // TimeClip truncates toward zero; epoch ms values are positive here.
    let t = ms.trunc();
    let days = (t / 86_400_000.0).floor();
    let mut rem = t - days * 86_400_000.0;
    if rem < 0.0 {
        rem += 86_400_000.0;
    }
    let ms_in_day = rem as i64;
    let hour = ms_in_day / 3_600_000;
    let minute = (ms_in_day % 3_600_000) / 60_000;
    let second = (ms_in_day % 60_000) / 1000;
    let milli = ms_in_day % 1000;
    let (year, month, day) = civil_from_days(days as i64);
    if year < 0 {
        format!(
            "{:+07}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
            year, month, day, hour, minute, second, milli
        )
    } else {
        format!(
            "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
            year, month, day, hour, minute, second, milli
        )
    }
}

/// Howard Hinnant's civil_from_days (days since 1970-01-01).
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    (y, m, d)
}

/// JS `Math.max(a, b)` for two f64 (NaN propagates).
pub fn js_max2(a: f64, b: f64) -> f64 {
    jsnum::max(&[jsnum::JsValue::Number(a), jsnum::JsValue::Number(b)])
        .unwrap_or(f64::NAN)
}

/// JS `toString()` of a number (used in tick keys and messages).
pub fn js_num_to_string(x: f64) -> String {
    jsnum::number_to_string(x)
}

/// BigInt rounding helper decimal string (used by dust threshold).
pub fn bigint_from_rounded(x: f64) -> String {
    let r = jsnum::round(x);
    if !r.is_finite() {
        return "NaN".to_string();
    }
    if r.fract() != 0.0 {
        return jsnum::number_to_string(r.trunc());
    }
    let s = jsnum::number_to_string(r);
    if let Some(pos) = s.find(['e', 'E']) {
        // Expand scientific notation for integers.
        let mantissa = &s[..pos];
        let exp: i32 = s[pos + 1..].parse().unwrap_or(0);
        let neg = mantissa.starts_with('-');
        let m = mantissa.trim_start_matches('-');
        let (int_part, frac_part) = match m.find('.') {
            Some(p) => (&m[..p], &m[p + 1..]),
            None => (m, ""),
        };
        let digits = format!("{}{}", int_part, frac_part);
        let point = int_part.len() as i32 + exp;
        let body = if point <= 0 {
            format!("0.{}{}", "0".repeat((-point) as usize), digits)
        } else if point as usize >= digits.len() {
            format!("{}{}", digits, "0".repeat(point as usize - digits.len()))
        } else {
            let p = point as usize;
            format!("{}.{}", &digits[..p], &digits[p..])
        };
        let body = body.trim_end_matches('0').trim_end_matches('.');
        return if neg {
            format!("-{}", body)
        } else {
            body.to_string()
        };
    }
    s
}

/// Build a JSON object from ordered (key, Value) pairs.
pub fn obj_json(pairs: Vec<(&str, Value)>) -> Value {
    let mut m = Map::new();
    for (k, v) in pairs {
        m.insert(k.to_string(), v);
    }
    Value::Object(m)
}

/// Convert Option<f64> to JSON number/null.
pub fn opt_f64_json(v: Option<f64>) -> Value {
    match v {
        Some(x) if x.is_finite() => num_val(x),
        _ => Value::Null,
    }
}

pub fn f64_json(v: f64) -> Value {
    num_val(v)
}

pub fn opt_str_json(v: &Option<String>) -> Value {
    match v {
        Some(s) => Value::String(s.clone()),
        None => Value::Null,
    }
}

/// Convert a JsValue to JSON (fixtures).
pub fn jsvalue_to_json(v: &JsValue) -> Value {
    match v {
        JsValue::Undefined => Value::Null,
        JsValue::Null => Value::Null,
        JsValue::Bool(b) => Value::Bool(*b),
        JsValue::Number(x) => {
            if x.is_nan() {
                serde_json::json!({"$jsNumber": "NaN"})
            } else if *x == f64::INFINITY {
                serde_json::json!({"$jsNumber": "Infinity"})
            } else if *x == f64::NEG_INFINITY {
                serde_json::json!({"$jsNumber": "-Infinity"})
            } else {
                Value::from(*x)
            }
        }
        JsValue::Str(s) => Value::String(s.clone()),
        JsValue::BigInt(s) => serde_json::json!({"$bigint": s}),
        JsValue::Array(a) => Value::Array(a.iter().map(jsvalue_to_json).collect()),
        JsValue::Object(o) => {
            let mut m = Map::new();
            for (k, val) in o {
                m.insert(k.clone(), jsvalue_to_json(val));
            }
            Value::Object(m)
        }
    }
}
