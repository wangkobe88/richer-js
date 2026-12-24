use std::fmt;

/// Common error type for migration crates (explicit, no silent fallbacks).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RicherError {
    Config(String),
    Parse(String),
    Io(String),
    Compare(String),
    NotImplemented(String),
}

impl fmt::Display for RicherError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RicherError::Config(m) => write!(f, "config error: {m}"),
            RicherError::Parse(m) => write!(f, "parse error: {m}"),
            RicherError::Io(m) => write!(f, "io error: {m}"),
            RicherError::Compare(m) => write!(f, "compare error: {m}"),
            RicherError::NotImplemented(m) => write!(f, "not implemented: {m}"),
        }
    }
}

impl std::error::Error for RicherError {}

pub type RicherResult<T> = Result<T, RicherError>;
