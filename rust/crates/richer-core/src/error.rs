use std::fmt;

/// Common error type for migration crates (explicit, no silent fallbacks).
///
/// `Js` / `JsTypeError` carry JS `Error` / `TypeError` messages **verbatim**: their
/// `Display` output is exactly the JS `.message` string (no prefix), so callers and
/// parity fixtures can compare error text byte-for-byte with the JS oracle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RicherError {
    Config(String),
    Parse(String),
    Io(String),
    Compare(String),
    NotImplemented(String),
    /// JS `new Error(message)` with verbatim message.
    Js(String),
    /// JS `TypeError(message)` with verbatim message.
    JsTypeError(String),
}

impl RicherError {
    /// Verbatim message (without the legacy variant prefixes).
    pub fn message(&self) -> String {
        match self {
            RicherError::Config(m)
            | RicherError::Parse(m)
            | RicherError::Io(m)
            | RicherError::Compare(m)
            | RicherError::NotImplemented(m)
            | RicherError::Js(m)
            | RicherError::JsTypeError(m) => m.clone(),
        }
    }

    /// JS error class name (`"Error"` / `"TypeError"`) for JS-originated errors.
    pub fn js_name(&self) -> &'static str {
        match self {
            RicherError::JsTypeError(_) => "TypeError",
            _ => "Error",
        }
    }
}

impl fmt::Display for RicherError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RicherError::Config(m) => write!(f, "config error: {m}"),
            RicherError::Parse(m) => write!(f, "parse error: {m}"),
            RicherError::Io(m) => write!(f, "io error: {m}"),
            RicherError::Compare(m) => write!(f, "compare error: {m}"),
            RicherError::NotImplemented(m) => write!(f, "not implemented: {m}"),
            RicherError::Js(m) | RicherError::JsTypeError(m) => write!(f, "{m}"),
        }
    }
}

impl std::error::Error for RicherError {}

pub type RicherResult<T> = Result<T, RicherError>;
