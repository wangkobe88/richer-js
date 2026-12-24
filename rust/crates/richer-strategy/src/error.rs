//! Error type mirroring JS `Error` / `TypeError` thrown by `ConditionEvaluator`.
//!
//! Per the spec (OPEN-10), `Display`/`message` must be byte-for-byte identical to
//! the JS `error.message`. `name()` returns `"Error"` or `"TypeError"`.
//! Serialization follows the fixture encoding: `{"$jsThrow":{"name":..,"message":..}}`.

use std::fmt;

use serde::Serialize;

/// JS-thrown error (only the two classes `ConditionEvaluator` can throw).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConditionError {
    /// `new Error(message)` (`error.name === "Error"`).
    Error(String),
    /// `TypeError` (runtime property-access / non-callable `.has`).
    TypeError(String),
}

impl ConditionError {
    pub fn error(message: impl Into<String>) -> Self {
        Self::Error(message.into())
    }

    pub fn type_error(message: impl Into<String>) -> Self {
        Self::TypeError(message.into())
    }

    /// JS `error.name`.
    pub fn name(&self) -> &'static str {
        match self {
            Self::Error(_) => "Error",
            Self::TypeError(_) => "TypeError",
        }
    }

    /// JS `error.message` (exact string).
    pub fn message(&self) -> &str {
        match self {
            Self::Error(m) | Self::TypeError(m) => m.as_str(),
        }
    }

    pub fn is_type_error(&self) -> bool {
        matches!(self, Self::TypeError(_))
    }

    // ── Standard messages ────────────────────────────────────────────────
    pub fn expected_string() -> Self {
        Self::error("条件表达式必须是字符串")
    }

    pub fn expected_operand() -> Self {
        Self::error("期望操作数")
    }

    pub fn expected_is_not_null() -> Self {
        Self::error("IS NOT 后期望 NULL")
    }

    pub fn expected_is_null() -> Self {
        Self::error("IS 后期望 NULL")
    }

    pub fn expected_operator() -> Self {
        Self::error("期望比较运算符")
    }

    pub fn unclosed_string_literal() -> Self {
        Self::error("字符串字面量未闭合（缺右单引号）")
    }

    pub fn expected_right_operand() -> Self {
        Self::error("期望右操作数")
    }

    pub fn unmatched_paren() -> Self {
        Self::error("括号不匹配")
    }

    /// `<key>` rendered via JS `+` string concatenation (`ToPrimitive` string).
    pub fn unknown_factor(key: &str) -> String {
        format!("未知因子: {key}")
    }

    pub fn known_keys_has_not_function() -> Self {
        Self::type_error("knownKeys.has is not a function")
    }

    pub fn available_factor_ids_null() -> Self {
        Self::type_error("Cannot read properties of null (reading 'has')")
    }

    pub fn available_factor_ids_has_not_function() -> Self {
        Self::type_error("availableFactorIds.has is not a function")
    }

    /// Fixture encoding `{"$jsThrow":{"name":..,"message":..}}`.
    pub fn to_fixture_json(&self) -> serde_json::Value {
        serde_json::json!({
            "$jsThrow": {
                "name": self.name(),
                "message": self.message(),
            }
        })
    }
}

impl fmt::Display for ConditionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // Must equal JS Error.message exactly (see spec §1.5.1 / OPEN-10).
        f.write_str(self.message())
    }
}

impl std::error::Error for ConditionError {}

impl Serialize for ConditionError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        self.to_fixture_json().serialize(serializer)
    }
}
