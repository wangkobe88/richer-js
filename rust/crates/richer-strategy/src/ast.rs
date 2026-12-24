//! AST types matching the 5 node shapes produced by `ConditionEvaluator`'s parser.
//!
//! Parsed nodes always hold `JsValue::String` fields. Hand-constructed ASTs
//! (JSON / arbitrary JS values) may hold any `JsValue`, and unknown / malformed
//! nodes are preserved as [`Ast::Invalid`] (they behave as falsy/`default:false`
//! in every method, matching JS).

use std::collections::BTreeMap;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::js_value::JsValue;

/// `{ type: 'COMPARISON', operator, left, right[, rightString] }`
#[derive(Debug, Clone, PartialEq)]
pub struct ComparisonNode {
    pub operator: JsValue,
    pub left: JsValue,
    pub right: JsValue,
    /// `None` == JS property absent; `Some(v)` == property present with value `v`.
    /// Only `Some(JsValue::Bool(true))` satisfies `node.rightString === true`.
    pub right_string: Option<JsValue>,
}

impl ComparisonNode {
    pub fn right_is_string_literal(&self) -> bool {
        matches!(self.right_string, Some(JsValue::Bool(true)))
    }
}

/// One AST node (or an unrepresentable/raw JS node).
#[derive(Debug, Clone, PartialEq)]
pub enum Ast {
    And { left: Box<Ast>, right: Box<Ast> },
    Or { left: Box<Ast>, right: Box<Ast> },
    IsNull { operand: JsValue },
    IsNotNull { operand: JsValue },
    Comparison(ComparisonNode),
    /// Raw JS value that is not one of the 5 recognized node shapes (null,
    /// undefined, primitives, unknown `type`, missing object, ...). Evaluates to
    /// `false`; ignored by validate / collect / extract / leaf-extraction.
    Invalid(JsValue),
}

impl Ast {
    /// Convert an arbitrary JS value (typically decoded JSON / `JsValue::Object`)
    /// into an AST node with JS property-access semantics.
    pub fn from_js_value(value: &JsValue) -> Ast {
        let map: &BTreeMap<String, JsValue> = match value {
            JsValue::Object(map) => map,
            _ => return Ast::Invalid(value.clone()),
        };
        let type_value = map.get("type");
        let type_str = match type_value {
            Some(JsValue::String(s)) => s.as_str(),
            _ => return Ast::Invalid(value.clone()),
        };
        let field_ast = |key: &str| -> Ast {
            match map.get(key) {
                Some(v) => Ast::from_js_value(v),
                None => Ast::Invalid(JsValue::Undefined),
            }
        };
        let field_value = |key: &str| -> JsValue {
            map.get(key).cloned().unwrap_or(JsValue::Undefined)
        };
        match type_str {
            "AND" => Ast::And {
                left: Box::new(field_ast("left")),
                right: Box::new(field_ast("right")),
            },
            "OR" => Ast::Or {
                left: Box::new(field_ast("left")),
                right: Box::new(field_ast("right")),
            },
            "IS_NULL" => Ast::IsNull {
                operand: field_value("operand"),
            },
            "IS_NOT_NULL" => Ast::IsNotNull {
                operand: field_value("operand"),
            },
            "COMPARISON" => Ast::Comparison(ComparisonNode {
                operator: field_value("operator"),
                left: field_value("left"),
                right: field_value("right"),
                right_string: map.get("rightString").cloned(),
            }),
            _ => Ast::Invalid(value.clone()),
        }
    }

    /// Serialize to the exact JS AST JSON shape:
    /// - AND/OR: `{type,left,right}`
    /// - IS_NULL/IS_NOT_NULL: `{type,operand}`
    /// - COMPARISON: `{type,operator,left,right}` (+ `rightString` only when present)
    pub fn to_json_value(&self) -> serde_json::Value {
        let mut map = serde_json::Map::new();
        match self {
            Ast::And { left, right } => {
                map.insert("type".into(), serde_json::Value::String("AND".into()));
                map.insert("left".into(), left.to_json_value());
                map.insert("right".into(), right.to_json_value());
            }
            Ast::Or { left, right } => {
                map.insert("type".into(), serde_json::Value::String("OR".into()));
                map.insert("left".into(), left.to_json_value());
                map.insert("right".into(), right.to_json_value());
            }
            Ast::IsNull { operand } => {
                map.insert("type".into(), serde_json::Value::String("IS_NULL".into()));
                map.insert("operand".into(), operand.to_fixture_json());
            }
            Ast::IsNotNull { operand } => {
                map.insert(
                    "type".into(),
                    serde_json::Value::String("IS_NOT_NULL".into()),
                );
                map.insert("operand".into(), operand.to_fixture_json());
            }
            Ast::Comparison(c) => {
                map.insert(
                    "type".into(),
                    serde_json::Value::String("COMPARISON".into()),
                );
                map.insert("operator".into(), c.operator.to_fixture_json());
                map.insert("left".into(), c.left.to_fixture_json());
                map.insert("right".into(), c.right.to_fixture_json());
                if let Some(rs) = &c.right_string {
                    map.insert("rightString".into(), rs.to_fixture_json());
                }
            }
            Ast::Invalid(v) => return v.to_fixture_json(),
        }
        serde_json::Value::Object(map)
    }
}

impl Serialize for Ast {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        self.to_json_value().serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for Ast {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let value = JsValue::deserialize(deserializer)?;
        Ok(Ast::from_js_value(&value))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parse_ast_roundtrip_shapes() {
        let comparison = Ast::Comparison(ComparisonNode {
            operator: JsValue::String(">".into()),
            left: JsValue::String("age".into()),
            right: JsValue::String("1".into()),
            right_string: None,
        });
        assert_eq!(
            comparison.to_json_value(),
            json!({"type": "COMPARISON", "operator": ">", "left": "age", "right": "1"})
        );
        let s = Ast::Comparison(ComparisonNode {
            operator: JsValue::String("==".into()),
            left: JsValue::String("platform".into()),
            right: JsValue::String("flap".into()),
            right_string: Some(JsValue::Bool(true)),
        });
        assert_eq!(
            s.to_json_value(),
            json!({"type": "COMPARISON", "operator": "==", "left": "platform", "right": "flap", "rightString": true})
        );
    }

    #[test]
    fn from_js_value_handles_malformed_nodes() {
        assert_eq!(
            Ast::from_js_value(&JsValue::Null),
            Ast::Invalid(JsValue::Null)
        );
        assert_eq!(
            Ast::from_js_value(&JsValue::Number(123.0)),
            Ast::Invalid(JsValue::Number(123.0))
        );
        assert_eq!(
            Ast::from_js_value(&JsValue::from_pairs([("type", "NOPE")])),
            Ast::Invalid(JsValue::from_pairs([("type", "NOPE")]))
        );
        let missing = Ast::from_js_value(&JsValue::from_pairs([("type", "IS_NULL")]));
        assert_eq!(
            missing,
            Ast::IsNull {
                operand: JsValue::Undefined
            }
        );
        let and_missing = Ast::from_js_value(&JsValue::from_pairs([("type", "AND")]));
        match and_missing {
            Ast::And { left, right } => {
                assert_eq!(*left, Ast::Invalid(JsValue::Undefined));
                assert_eq!(*right, Ast::Invalid(JsValue::Undefined));
            }
            other => panic!("unexpected {other:?}"),
        }
    }
}
