//! Conversion between the fixture `$js*` encodings (serde_json::Value) and
//! [`JsValue`], plus JS-number value encoding helpers.

use serde_json::{Map, Number, Value};

use super::string_to_number::string_to_number;
use super::value::JsValue;

pub fn decode_value(v: &Value) -> JsValue {
    match v {
        Value::Null => JsValue::Null,
        Value::Bool(b) => JsValue::Bool(*b),
        Value::Number(n) => JsValue::Number(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => JsValue::Str(s.clone()),
        Value::Array(a) => JsValue::Array(a.iter().map(decode_value).collect()),
        Value::Object(m) => {
            if m.len() == 1 {
                if let Some(Value::String(s)) = m.get("$jsNumber") {
                    let x = match s.as_str() {
                        "NaN" => f64::NAN,
                        "Infinity" => f64::INFINITY,
                        "-Infinity" => f64::NEG_INFINITY,
                        "-0" => -0.0,
                        other => string_to_number(other),
                    };
                    return JsValue::Number(x);
                }
                if let Some(Value::Bool(true)) = m.get("$jsUndefined") {
                    return JsValue::Undefined;
                }
                if let Some(Value::String(s)) = m.get("$jsBigInt") {
                    return JsValue::BigInt(s.clone());
                }
            }
            JsValue::Object(
                m.iter()
                    .map(|(k, val)| (k.clone(), decode_value(val)))
                    .collect(),
            )
        }
    }
}

pub fn encode_number(x: f64) -> Value {
    if x.is_nan() {
        return number_marker("NaN");
    }
    if x == f64::INFINITY {
        return number_marker("Infinity");
    }
    if x == f64::NEG_INFINITY {
        return number_marker("-Infinity");
    }
    if x == 0.0 {
        if x.is_sign_negative() {
            return number_marker("-0");
        }
        return Value::Number(Number::from(0));
    }
    if x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_991.0 {
        return Value::Number(Number::from(x as i64));
    }
    match Number::from_f64(x) {
        Some(n) => Value::Number(n),
        None => number_marker("NaN"),
    }
}

pub fn number_marker(s: &str) -> Value {
    let mut m = Map::new();
    m.insert("$jsNumber".to_string(), Value::String(s.to_string()));
    Value::Object(m)
}

pub fn encode_value(v: &JsValue) -> Value {
    match v {
        JsValue::Undefined => {
            let mut m = Map::new();
            m.insert("$jsUndefined".to_string(), Value::Bool(true));
            Value::Object(m)
        }
        JsValue::Null => Value::Null,
        JsValue::Bool(b) => Value::Bool(*b),
        JsValue::Number(x) => encode_number(*x),
        JsValue::Str(s) => Value::String(s.clone()),
        JsValue::BigInt(s) => {
            let mut m = Map::new();
            m.insert("$jsBigInt".to_string(), Value::String(s.clone()));
            Value::Object(m)
        }
        JsValue::Array(a) => Value::Array(a.iter().map(encode_value).collect()),
        JsValue::Object(entries) => {
            let mut m = Map::new();
            for (k, val) in entries {
                m.insert(k.clone(), encode_value(val));
            }
            Value::Object(m)
        }
    }
}

pub fn bits_be(x: f64) -> String {
    format!("{:016x}", x.to_bits())
}
