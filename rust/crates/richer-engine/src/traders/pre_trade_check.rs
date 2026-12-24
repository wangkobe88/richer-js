//! `preTradeCheck.assertMinOut` (traders-live.md §4.1) — pure L1 pre-trade
//! guard. Uses `richer-core::decimal` Decimal20 (decimal.js defaults).

use richer_core::decimal::Decimal;
use richer_core::js::js_number_to_string;

use crate::traders::uint::U256;

/// JS-like value for `assertMinOut` parameters (distinguishes missing/null).
#[derive(Clone, Debug, PartialEq)]
pub enum AssertArg {
    Missing,
    Null,
    Number(f64),
    Str(String),
    BigInt(String),
}

impl Default for AssertArg {
    fn default() -> Self {
        AssertArg::Missing
    }
}

impl AssertArg {
    pub fn num(v: f64) -> Self {
        AssertArg::Number(v)
    }
    pub fn opt_num(v: Option<f64>) -> Self {
        match v {
            Some(x) => AssertArg::Number(x),
            None => AssertArg::Missing,
        }
    }
    pub fn is_missing_or_null(&self) -> bool {
        matches!(self, AssertArg::Missing | AssertArg::Null)
    }
    /// JS template interpolation `${value}` (no quotes for strings).
    pub fn js_display(&self) -> String {
        match self {
            AssertArg::Missing => "undefined".to_string(),
            AssertArg::Null => "null".to_string(),
            AssertArg::Number(n) => js_number_to_string(*n),
            AssertArg::Str(s) => s.clone(),
            AssertArg::BigInt(s) => s.clone(),
        }
    }
    fn decimal_input(&self) -> String {
        match self {
            AssertArg::Missing => "undefined".to_string(),
            AssertArg::Null => "null".to_string(),
            AssertArg::Number(n) => js_number_to_string(*n),
            AssertArg::Str(s) => s.clone(),
            AssertArg::BigInt(s) => s.clone(),
        }
    }
}

/// Raw quote output (JS: `bigint` / string / object with `.toString()`).
#[derive(Clone, Debug, PartialEq)]
pub enum QuoteOutRaw {
    U256(U256),
    /// Decimal integer string (BigInt-like)
    BigInt(String),
    Str(String),
}

impl QuoteOutRaw {
    pub fn display(&self) -> String {
        match self {
            QuoteOutRaw::U256(v) => v.to_dec_string(),
            QuoteOutRaw::BigInt(s) => s.clone(),
            QuoteOutRaw::Str(s) => s.clone(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AssertMinOutOk {
    pub ratio: String,
    pub quote_out_ui: String,
}

fn dec20(s: &str) -> Option<Decimal> {
    Decimal::from_str_with(richer_core::decimal::DECIMAL20, s).ok()
}

/// `assertMinOut({expectedOut, decimals, quoteOutRaw, minOutRatio, context})`.
pub fn assert_min_out(
    expected_out: &AssertArg,
    decimals: &AssertArg,
    quote_out_raw: &QuoteOutRaw,
    min_out_ratio: &AssertArg,
    context: &str,
) -> Result<AssertMinOutOk, String> {
    let where_ = if context.is_empty() {
        String::new()
    } else {
        format!("{}: ", context)
    };

    if expected_out.is_missing_or_null() {
        return Err(format!(
            "{}预期到手校验参数缺失(expectedOut)，拒绝执行",
            where_
        ));
    }
    let expected_str = expected_out.decimal_input();
    let expected = match dec20(&expected_str) {
        Some(d) if d.is_finite() && d.gt(&Decimal::zero(richer_core::decimal::DECIMAL20)) => d,
        _ => {
            return Err(format!(
                "{}预期到手校验参数非法(expectedOut={})，拒绝执行",
                where_,
                expected_out.js_display()
            ))
        }
    };

    let decimals_ok = match decimals {
        AssertArg::Number(n) => n.is_finite() && *n == n.trunc() && *n >= 0.0 && *n <= 18.0,
        _ => false,
    };
    if !decimals_ok {
        return Err(format!(
            "{}预期到手校验参数非法(decimals={})，拒绝执行",
            where_,
            decimals.js_display()
        ));
    }
    let decimals_n = match decimals {
        AssertArg::Number(n) => *n as i32,
        _ => 0,
    };

    let ratio_valid = match min_out_ratio {
        AssertArg::Number(n) => n.is_finite() && *n > 0.0 && *n <= 1.0,
        _ => false,
    };
    if !ratio_valid {
        return Err(format!(
            "{}预期到手校验参数非法(minOutRatio={})，拒绝执行",
            where_,
            min_out_ratio.js_display()
        ));
    }
    let min_ratio_num = match min_out_ratio {
        AssertArg::Number(n) => *n,
        _ => 0.0,
    };
    let min_ratio_dec = Decimal::from_f64_with(richer_core::decimal::DECIMAL20, min_ratio_num);

    let quote_ps = quote_out_raw.display();
    let quote_raw = match dec20(&quote_ps) {
        Some(d) if d.is_finite() && d.gt(&Decimal::zero(richer_core::decimal::DECIMAL20)) => d,
        _ => {
            return Err(format!(
                "{}报价到手量非法(quoteOutRaw={})，拒绝执行",
                where_,
                quote_out_raw.display()
            ))
        }
    };

    let ten = Decimal::from_i64_with(richer_core::decimal::DECIMAL20, 10)
        .pow_int(decimals_n as i64);
    let quote_out_ui = quote_raw.div(&ten);
    let ratio = quote_out_ui.div(&expected);

    let zero = Decimal::zero(richer_core::decimal::DECIMAL20);
    if ratio.cmp(&zero) == Some(std::cmp::Ordering::Less) || ratio.lt(&min_ratio_dec) {
        let ratio_fixed = ratio.to_fixed(6);
        let quote_fixed = quote_out_ui.to_fixed(8);
        let expected_fixed = expected.to_fixed(8);
        return Err(format!(
            "{}[预成交校验] 拒绝执行: 报价到手 {} < 预期 {} × minOutRatio {} (ratio={})",
            where_,
            quote_fixed,
            expected_fixed,
            min_out_ratio.js_display(),
            ratio_fixed
        ));
    }

    Ok(AssertMinOutOk {
        ratio: ratio.to_fixed(6),
        quote_out_ui: quote_out_ui.to_fixed(8),
    })
}

/// Convenience wrapper for call sites that carry `Option<f64>` expectedOut.
pub fn assert_min_out_f64(
    expected_out: Option<f64>,
    decimals: f64,
    quote_out_raw: &QuoteOutRaw,
    min_out_ratio: f64,
    context: &str,
) -> Result<AssertMinOutOk, String> {
    assert_min_out(
        &AssertArg::opt_num(expected_out),
        &AssertArg::Number(decimals),
        quote_out_raw,
        &AssertArg::Number(min_out_ratio),
        context,
    )
}
