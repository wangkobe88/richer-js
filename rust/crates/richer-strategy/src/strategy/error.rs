//! Error type for StrategyEngine / validation APIs. `Display` matches JS `error.message`
//! byte-for-byte (fixtures compare exact error strings).

use std::fmt;

use crate::error::ConditionError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StrategyError {
    pub message: String,
    pub is_type_error: bool,
}

impl StrategyError {
    pub fn error(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            is_type_error: false,
        }
    }

    pub fn type_error(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            is_type_error: true,
        }
    }

    pub fn message(&self) -> &str {
        &self.message
    }

    pub fn name(&self) -> &'static str {
        if self.is_type_error {
            "TypeError"
        } else {
            "Error"
        }
    }

    pub fn to_fixture_json(&self) -> serde_json::Value {
        serde_json::json!({
            "$jsThrow": {
                "name": self.name(),
                "message": self.message,
            }
        })
    }
}

impl fmt::Display for StrategyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for StrategyError {}

impl From<ConditionError> for StrategyError {
    fn from(e: ConditionError) -> Self {
        Self {
            message: e.message().to_string(),
            is_type_error: e.is_type_error(),
        }
    }
}

impl From<StrategyError> for ConditionError {
    fn from(e: StrategyError) -> Self {
        if e.is_type_error {
            ConditionError::TypeError(e.message)
        } else {
            ConditionError::Error(e.message)
        }
    }
}
