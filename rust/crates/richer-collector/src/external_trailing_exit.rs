//! External trailing exit pure function (port of
//! `src/trading-engine/core/external-trailing-exit.js`).
//!
//! Uses the default precision-20 `Decimal` (`richer_core::decimal::DECIMAL20`).

use richer_core::decimal::{Decimal, DecimalSpec, DECIMAL20};
use richer_core::jsnum;
use serde_json::{Map, Value};

pub const DEFAULT_DRAWDOWN_PCT: f64 = 25.0;

#[derive(Clone, Debug, PartialEq)]
pub enum PriceInput<'a> {
    Str(&'a str),
    Num(f64),
    Decimal(&'a Decimal),
    Undefined,
    Null,
    Bool(bool),
    Object,
}

impl<'a> PriceInput<'a> {
    pub fn display_js(&self) -> String {
        match self {
            PriceInput::Str(s) => (*s).to_string(),
            PriceInput::Num(x) => jsnum::number_to_string(*x),
            PriceInput::Decimal(d) => d.to_string(),
            PriceInput::Undefined => "undefined".to_string(),
            PriceInput::Null => "null".to_string(),
            PriceInput::Bool(b) => if *b { "true".to_string() } else { "false".to_string() },
            PriceInput::Object => "[object Object]".to_string(),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum DrawdownInput {
    Missing,
    Null,
    Undefined,
    Num(f64),
    Str(String),
    Bool(bool),
    Object,
}

impl DrawdownInput {
    pub fn display_js(&self) -> String {
        match self {
            DrawdownInput::Missing | DrawdownInput::Undefined => "undefined".to_string(),
            DrawdownInput::Null => "null".to_string(),
            DrawdownInput::Num(x) => jsnum::number_to_string(*x),
            DrawdownInput::Str(s) => s.clone(),
            DrawdownInput::Bool(b) => if *b { "true".to_string() } else { "false".to_string() },
            DrawdownInput::Object => "[object Object]".to_string(),
        }
    }

    fn is_nullish(&self) -> bool {
        matches!(self, DrawdownInput::Missing | DrawdownInput::Null | DrawdownInput::Undefined)
    }

    fn to_number_js(&self) -> f64 {
        match self {
            DrawdownInput::Missing | DrawdownInput::Null | DrawdownInput::Undefined => f64::NAN,
            DrawdownInput::Num(x) => *x,
            DrawdownInput::Str(s) => jsnum::string_to_number(s),
            DrawdownInput::Bool(b) => if *b { 1.0 } else { 0.0 },
            DrawdownInput::Object => f64::NAN,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct TrailingExitResult {
    pub state: Map<String, Value>,
    pub should_sell: bool,
    pub is_new_peak: bool,
    pub drawdown_pct: f64,
}

fn json_number(v: f64) -> Value {
    if v.is_finite() {
        if v.fract() == 0.0 && v.abs() <= 9_007_199_254_740_991.0 {
            Value::from(v as i64)
        } else {
            serde_json::Number::from_f64(v).map(Value::Number).unwrap_or(Value::Null)
        }
    } else {
        serde_json::to_value(jsnum::encode_number(v)).unwrap_or(Value::Null)
    }
}

fn state_peak_decimal(peak: &Value) -> Result<Option<Decimal>, String> {
    match peak {
        Value::Null => Ok(None),
        Value::String(s) => {
            if s.is_empty() {
                Ok(None)
            } else {
                Decimal::from_str_with(DECIMAL20, s)
                    .map(Some)
                    .map_err(|e| e.to_string())
            }
        }
        Value::Number(n) => {
            let f = n.as_f64().unwrap_or(f64::NAN);
            Ok(Some(Decimal::from_f64_with(DECIMAL20, f)))
        }
        Value::Object(m) => {
            if let Some(spec) = m.get("$jsDecimal") {
                if let Some(str_val) = spec.get("str").and_then(|x| x.as_str()) {
                    // JS `new Decimal(prevPeak)` constructs a default precision-20
                    // Decimal from the input value: it preserves every input digit
                    // but subsequent arithmetic uses precision 20 even if the
                    // fixture marker was recorded from a Decimal60 instance.
                    let _ = spec.get("precision");
                    return Decimal::from_str_with(DECIMAL20, str_val)
                        .map(Some)
                        .map_err(|e| e.to_string());
                }
            }
            Err("[DecimalError] Invalid argument: [object Object]".to_string())
        }
        Value::Bool(b) => Err(format!(
            "[DecimalError] Invalid argument: {}",
            if *b { "true" } else { "false" }
        )),
        Value::Array(_) => Err("[DecimalError] Invalid argument: ".to_string()),
    }
}

fn price_to_decimal<'a>(spec: DecimalSpec, price: &PriceInput<'a>) -> Result<Decimal, ()> {
    match price {
        PriceInput::Str(s) => Decimal::from_str_with(spec, s).map_err(|_| ()),
        PriceInput::Num(x) => Ok(Decimal::from_f64_with(spec, *x)),
        PriceInput::Decimal(d) => Ok(Decimal::from_decimal_with(spec, d)),
        PriceInput::Undefined | PriceInput::Null | PriceInput::Bool(_) | PriceInput::Object => {
            Err(())
        }
    }
}

/// Pure equivalent of `evaluateExternalTrailingExit(state, priceBnb, opts)`.
pub fn evaluate_external_trailing_exit(
    state: Option<&Map<String, Value>>,
    price: PriceInput<'_>,
    opts_drawdown: DrawdownInput,
    opts_now_ms: Option<Value>,
) -> Result<TrailingExitResult, String> {
    let drawdown_threshold = if opts_drawdown.is_nullish() {
        DEFAULT_DRAWDOWN_PCT
    } else {
        opts_drawdown.to_number_js()
    };
    if !drawdown_threshold.is_finite() || drawdown_threshold <= 0.0 || drawdown_threshold >= 100.0 {
        return Err(format!(
            "external trailing exit: drawdownPct 非法 ({})",
            opts_drawdown.display_js()
        ));
    }
    let price_val = match price_to_decimal(DECIMAL20, &price) {
        Ok(d) => d,
        Err(_) => {
            return Err(format!(
                "external trailing exit: priceBnb 非法 ({})",
                price.display_js()
            ))
        }
    };
    if !price_val.is_finite() || price_val.lte_f64(0.0) {
        return Err(format!(
            "external trailing exit: priceBnb 必须为正有限数 ({})",
            price.display_js()
        ));
    }
    let mut next: Map<String, Value> = match state {
        Some(s) => s.clone(),
        None => Map::new(),
    };
    let peak_raw = next.get("peakPriceBnb").cloned();
    let prev_peak = match &peak_raw {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        Some(v) => state_peak_decimal(v)?,
    };
    let now_ms_val = opts_now_ms.unwrap_or(Value::Null);
    if prev_peak.is_none() || price_val.gte(prev_peak.as_ref().unwrap_or(&price_val)) {
        let price_str = price_val.to_string();
        next.insert("peakPriceBnb".to_string(), Value::String(price_str.clone()));
        next.insert("peakAt".to_string(), now_ms_val.clone());
        next.insert("lastPriceBnb".to_string(), Value::String(price_str));
        next.insert("lastAt".to_string(), now_ms_val);
        next.insert("drawdownPct".to_string(), Value::from(0));
        return Ok(TrailingExitResult {
            state: next,
            should_sell: false,
            is_new_peak: true,
            drawdown_pct: 0.0,
        });
    }
    let prev = prev_peak.unwrap_or_else(|| Decimal::from_i64_with(DECIMAL20, 0));
    let drawdown = prev
        .minus(&price_val)
        .div(&prev)
        .times(&Decimal::from_i64_with(DECIMAL20, 100));
    let drawdown_num = drawdown.to_number();
    next.insert("peakPriceBnb".to_string(), Value::String(prev.to_string()));
    next.insert("lastPriceBnb".to_string(), Value::String(price_val.to_string()));
    next.insert("lastAt".to_string(), now_ms_val.clone());
    next.insert("drawdownPct".to_string(), json_number(drawdown_num));
    let should_sell = drawdown.gte_f64(drawdown_threshold);
    if should_sell {
        next.insert("triggeredAt".to_string(), now_ms_val);
    }
    Ok(TrailingExitResult {
        state: next,
        should_sell,
        is_new_peak: false,
        drawdown_pct: drawdown_num,
    })
}
