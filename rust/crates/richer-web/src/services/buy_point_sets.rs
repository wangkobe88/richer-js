//! Pure helpers for `BuyPointSetService` (spec §8.4; JS baseline
//! `src/web/services/BuyPointSetService.js`): set-name guard, list entry
//! projection, token filter + companion signals merge.

use serde_json::{Map, Value};

use crate::js;

fn row_get<'a>(row: &'a Value, key: &str) -> Option<&'a Value> {
    match row {
        Value::Object(map) => map.get(key),
        _ => None,
    }
}

fn checked_prop<'a>(v: &'a Value, key: &str) -> Result<Option<&'a Value>, String> {
    match v {
        Value::Null => Err(format!(
            "Cannot read properties of null (reading '{key}')"
        )),
        Value::Object(map) => Ok(map.get(key)),
        _ => Ok(None),
    }
}

fn ascii_word_dot_dash(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-'
}

/// JS `/^[\w.-]+$/` (ASCII `\w`; `$` matches end-of-input only without `m`)
/// plus the explicit `includes('..')` path-traversal guard.
pub fn valid_set_name(name: &str) -> bool {
    if name.contains("..") {
        return false;
    }
    !name.is_empty() && name.chars().all(ascii_word_dot_dash)
}

/// `String(builtAt || '')` for sorting.
pub fn built_at_sort_key(built_at: Option<&Value>) -> String {
    match built_at {
        Some(v) if js::truthy(v) => js::to_string_js(v),
        _ => String::new(),
    }
}

/// One successful `listSets` entry. Returns the raw JS error message when
/// property access throws (only JSON `null` triggers TypeError here).
pub fn list_entry(name: &str, doc: &Value) -> Result<Value, String> {
    let built_at = match checked_prop(doc, "builtAt")? {
        Some(v) if js::truthy(v) => v.clone(),
        _ => Value::Null,
    };
    let points = match checked_prop(doc, "points")? {
        Some(Value::Array(items)) => Value::from(items.len() as i64),
        _ => Value::from(0),
    };
    let counts = checked_prop(doc, "counts")?;
    let tokens = match counts {
        Some(c) if js::truthy(c) => match row_get(c, "tokens") {
            Some(v) if js::truthy(v) => v.clone(),
            _ => Value::from(0),
        },
        _ => Value::from(0),
    };
    let sample_rule = checked_prop(doc, "sampleRule")?;
    let source = match sample_rule {
        Some(s) if js::truthy(s) => match row_get(s, "source") {
            Some(v) if js::truthy(v) => v.clone(),
            _ => Value::Null,
        },
        _ => Value::Null,
    };
    let mut out = Map::new();
    out.insert("name".to_string(), Value::String(name.to_string()));
    out.insert("builtAt".to_string(), built_at);
    out.insert("points".to_string(), points);
    out.insert("tokens".to_string(), tokens);
    out.insert("source".to_string(), source);
    Ok(Value::Object(out))
}

/// Error entry for one set whose JSON parse / entry projection failed.
pub fn list_error_entry(name: &str, message: &str) -> Value {
    let mut out = Map::new();
    out.insert("name".to_string(), Value::String(name.to_string()));
    out.insert("builtAt".to_string(), Value::Null);
    out.insert("points".to_string(), Value::from(0));
    out.insert("tokens".to_string(), Value::from(0));
    out.insert("source".to_string(), Value::Null);
    out.insert("error".to_string(), Value::String(format!("解析失败: {message}")));
    Value::Object(out)
}

/// `doc.points = (doc.points || []).filter(p => String(p.tokenAddress || '').toLowerCase() === k)`
/// where `k = String(tokenFilter).toLowerCase()`.
pub fn apply_token_filter(doc: &mut Value, token_filter: &str) -> Result<String, String> {
    let k = token_filter.to_lowercase();
    let existing = checked_prop(doc, "points")?.cloned();
    let filtered: Vec<Value> = match existing {
        Some(v) if js::truthy(&v) => match v {
            Value::Array(items) => {
                let mut out = Vec::new();
                for p in items {
                    if p.is_null() {
                        return Err(
                            "Cannot read properties of null (reading 'tokenAddress')".to_string()
                        );
                    }
                    let addr = match row_get(&p, "tokenAddress") {
                        Some(v) if js::truthy(v) => js::to_string_js(v).to_lowercase(),
                        _ => String::new(),
                    };
                    if addr == k {
                        out.push(p);
                    }
                }
                out
            }
            _ => {
                return Err("(intermediate value).filter is not a function".to_string());
            }
        },
        _ => Vec::new(),
    };
    if let Value::Object(map) = doc {
        map.insert("points".to_string(), Value::Array(filtered));
    }
    Ok(k)
}

/// `doc.signals = (sigDoc.marks && sigDoc.marks[k]) || []`.
pub fn apply_signals(doc: &mut Value, sig_doc: &Value, k: &str) -> Result<(), String> {
    let marks = checked_prop(sig_doc, "marks")?;
    let signals = match marks {
        Some(m) if js::truthy(m) => match m {
            Value::Object(map) => match map.get(k) {
                Some(v) if js::truthy(v) => v.clone(),
                _ => Value::Array(Vec::new()),
            },
            Value::Array(items) => {
                let idx = k.parse::<usize>().ok().and_then(|i| items.get(i));
                match idx {
                    Some(v) if js::truthy(v) => v.clone(),
                    _ => Value::Array(Vec::new()),
                }
            }
            _ => Value::Array(Vec::new()),
        },
        _ => Value::Array(Vec::new()),
    };
    if let Value::Object(map) = doc {
        map.insert("signals".to_string(), signals);
    }
    Ok(())
}
