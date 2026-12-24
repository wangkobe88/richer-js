//! Decimal re-export / helpers. All money rounding semantics must have explicit
//! parity tests against JS `decimal.js` before use (M1+).

use rust_decimal::Decimal;
use std::str::FromStr;

use crate::error::{RicherError, RicherResult};

pub use rust_decimal::prelude::ToPrimitive;

pub fn parse_decimal(s: &str) -> RicherResult<Decimal> {
    Decimal::from_str(s.trim()).map_err(|e| RicherError::Parse(format!("decimal {s:?}: {e}")))
}

pub fn decimal_to_f64(d: Decimal) -> f64 {
    d.to_f64().expect("decimal to f64")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_valid_and_invalid() {
        assert_eq!(parse_decimal("0.001").unwrap().to_string(), "0.001");
        assert!(parse_decimal("not-a-number").is_err());
    }

    #[test]
    fn f64_conversion() {
        let d = parse_decimal("100.8267").unwrap();
        assert!((decimal_to_f64(d) - 100.8267).abs() < 1e-12);
    }
}
