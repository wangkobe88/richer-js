//! Strict JS↔Rust parity comparison on JSON values.
//!
//! Contract (docs/rust-migration/README.md):
//! - bool / string / null / array order / object structure: exact
//! - numbers: integers (no fractional part, within i64/u64 range) exact;
//!   any float compared with abs/rel tolerance (default 1e-9)
//! - missing vs null are DIFFERENT (explicit null is contract)
//! - object key order is ignored; output is canonicalized (sorted keys)
//! - returns the first N diffs with JSON pointer-like paths for localisation

use serde_json::Value;

#[derive(Debug, Clone, Copy)]
pub struct CompareOptions {
    pub float_abs_tol: f64,
    pub float_rel_tol: f64,
    pub max_diffs: usize,
}

impl Default for CompareOptions {
    fn default() -> Self {
        Self {
            float_abs_tol: 1e-9,
            float_rel_tol: 1e-9,
            max_diffs: 20,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Diff {
    pub path: String,
    pub js: Option<String>,
    pub rust: Option<String>,
    pub reason: &'static str,
}

/// Canonicalize object keys for stable serialization/order-insensitive hashing.
pub fn canonicalize(v: &Value) -> Value {
    match v {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let mut out = serde_json::Map::new();
            for k in keys {
                out.insert(k.clone(), canonicalize(&map[k]));
            }
            Value::Object(out)
        }
        Value::Array(a) => Value::Array(a.iter().map(canonicalize).collect()),
        other => other.clone(),
    }
}

fn is_integral_number(v: &Value) -> bool {
    match v {
        Value::Number(n) => {
            if n.is_i64() || n.is_u64() {
                true
            } else if let Some(f) = n.as_f64() {
                f.is_finite() && f.fract() == 0.0 && f.abs() <= 9_007_199_254_740_991.0
            } else {
                false
            }
        }
        _ => false,
    }
}

fn numbers_equal(a: &Value, b: &Value, opts: &CompareOptions) -> bool {
    let (aa, bb) = (a.as_f64().unwrap(), b.as_f64().unwrap());
    if is_integral_number(a) && is_integral_number(b) {
        return aa == bb;
    }
    if aa == bb {
        return true;
    }
    let diff = (aa - bb).abs();
    let scale = aa.abs().max(bb.abs()).max(1.0);
    diff <= opts.float_abs_tol || diff <= opts.float_rel_tol * scale
}

fn short_json(v: &Value) -> String {
    let s = v.to_string();
    if s.len() > 120 {
        format!("{}…({} bytes)", &s[..120], s.len())
    } else {
        s
    }
}

fn walk(path: &str, a: &Value, b: &Value, opts: &CompareOptions, out: &mut Vec<Diff>) {
    if out.len() >= opts.max_diffs {
        return;
    }
    match (a, b) {
        (Value::Null, Value::Null) => {}
        (Value::Bool(x), Value::Bool(y)) if x == y => {}
        (Value::String(x), Value::String(y)) if x == y => {}
        (Value::Number(_), Value::Number(_)) if numbers_equal(a, b, opts) => {}
        (Value::Array(xs), Value::Array(ys)) => {
            if xs.len() != ys.len() {
                out.push(Diff {
                    path: path.to_string(),
                    js: Some(format!("array len {}", xs.len())),
                    rust: Some(format!("array len {}", ys.len())),
                    reason: "array-length",
                });
                return;
            }
            for (i, (x, y)) in xs.iter().zip(ys.iter()).enumerate() {
                walk(&format!("{path}[{i}]"), x, y, opts, out);
                if out.len() >= opts.max_diffs {
                    return;
                }
            }
        }
        (Value::Object(xm), Value::Object(ym)) => {
            let mut keys: Vec<&String> = xm.keys().chain(ym.keys()).collect();
            keys.sort();
            keys.dedup();
            for k in keys {
                let p = format!("{path}.{k}");
                match (xm.get(k), ym.get(k)) {
                    (Some(x), Some(y)) => walk(&p, x, y, opts, out),
                    (Some(x), None) => out.push(Diff {
                        path: p,
                        js: Some(short_json(x)),
                        rust: None,
                        reason: "missing-in-rust",
                    }),
                    (None, Some(y)) => out.push(Diff {
                        path: p,
                        js: None,
                        rust: Some(short_json(y)),
                        reason: "extra-in-rust",
                    }),
                    (None, None) => unreachable!(),
                }
                if out.len() >= opts.max_diffs {
                    return;
                }
            }
        }
        _ => out.push(Diff {
            path: path.to_string(),
            js: Some(short_json(a)),
            rust: Some(short_json(b)),
            reason: if matches!((a, b), (Value::Number(_), Value::Number(_))) {
                "number-diff"
            } else if std::mem::discriminant(a) != std::mem::discriminant(b) {
                "type-mismatch"
            } else {
                "value-diff"
            },
        }),
    }
}

/// Returns up to `max_diffs` differences; empty vector = parity PASS.
pub fn compare_json(js: &Value, rust: &Value, opts: &CompareOptions) -> Vec<Diff> {
    let mut out = Vec::new();
    walk("$", js, rust, opts, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn exact_pass_key_order_insensitive() {
        let a = json!({"b": 1, "a": [true, "x", null]});
        let b = json!({"a": [true, "x", null], "b": 1});
        assert!(compare_json(&a, &b, &CompareOptions::default()).is_empty());
    }

    #[test]
    fn int_vs_float_string_mismatch_fails() {
        let mut o = CompareOptions::default();
        o.float_abs_tol = 0.0;
        o.float_rel_tol = 0.0;
        let diffs = compare_json(&json!({"x": 1}), &json!({"x": "1"}), &o);
        assert_eq!(diffs.len(), 1);
        assert_eq!(diffs[0].reason, "type-mismatch");
        assert_eq!(diffs[0].path, "$.x");
    }

    #[test]
    fn missing_vs_null_is_diff() {
        let diffs = compare_json(&json!({"x": null}), &json!({}), &CompareOptions::default());
        assert_eq!(diffs.len(), 1);
        assert_eq!(diffs[0].reason, "missing-in-rust");
    }

    #[test]
    fn float_tolerance_abs_and_rel() {
        let o = CompareOptions::default();
        assert!(compare_json(&json!({"v": 1.0}), &json!({"v": 1.0 + 1e-10}), &o).is_empty());
        assert!(!compare_json(&json!({"v": 1.0}), &json!({"v": 1.0 + 1e-6}), &o).is_empty());
        // rel tol allows larger abs diff at large scale (1e9 * 1e-9 = 1.0)
        assert!(compare_json(&json!({"v": 1e9}), &json!({"v": 1e9 + 0.5}), &o).is_empty());
    }

    #[test]
    fn array_order_is_strict() {
        let diffs = compare_json(&json!([1, 2]), &json!([2, 1]), &CompareOptions::default());
        assert!(!diffs.is_empty());
        assert_eq!(diffs[0].path, "$[0]");
    }

    #[test]
    fn canonicalize_sorts_keys() {
        let v = json!({"b": 1, "a": {"y": 2, "x": 3}});
        assert_eq!(canonicalize(&v).to_string(), r#"{"a":{"x":3,"y":2},"b":1}"#);
    }
}
