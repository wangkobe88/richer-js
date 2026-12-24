//! Pure tick-series reconstruction (spec §8.2; JS baseline
//! `src/web/services/holder-series.js` + `price-series.js`).
//!
//! `holder_series` replays wallet net positions in chain order
//! `(block_number, log_index)` with JS stable-sort tie semantics; `price_series`
//! is a straight projection in fetch order (no sorting). Both share
//! `downsample` (bucket-tail sampling + keep last point).

use serde_json::{Map, Value};

use crate::js;
use crate::jsjson;

pub const DEFAULT_MIN_TICK_BNB: f64 = 0.001;
pub const DEFAULT_MAX_POINTS: f64 = 2000.0;

#[derive(Debug, Clone, PartialEq)]
pub struct HolderSeriesResult {
    pub points: Vec<Value>,
    pub total_rows: usize,
    pub holders: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PriceSeriesResult {
    pub points: Vec<Value>,
    pub total_rows: usize,
}

fn row_get<'a>(row: &'a Value, key: &str) -> Option<&'a Value> {
    match row {
        Value::Object(map) => map.get(key),
        _ => None,
    }
}

/// JS `Number(x) || 0` (0 for NaN / ±0, otherwise the number).
fn number_or_zero(v: Option<&Value>) -> f64 {
    let n = js::js_number(v);
    if n.is_nan() || n == 0.0 {
        0.0
    } else {
        n
    }
}

/// Key preserving JS `Map` SameValueZero identity for JSON values.
fn js_map_key(v: &Value) -> String {
    if let Some(n) = richer_strategy::strategy::value::runtime_nonfinite_number(v) {
        return format!("n:{}", richer_core::jsnum::number_to_string(n));
    }
    match v {
        Value::String(s) => format!("s:{s}"),
        Value::Number(_) => format!("n:{}", js::to_string_js(v)),
        Value::Bool(b) => format!("b:{b}"),
        Value::Null => "z:null".to_string(),
        Value::Array(_) => format!("a:{}", jsjson::stringify(v)),
        Value::Object(_) => format!("o:{}", jsjson::stringify(v)),
    }
}

/// JS `_downsample(points, maxPoints)`: step-tail sampling, keep last point.
///
/// `!(maxPoints > 0) || len <= maxPoints` returns the input unchanged (so
/// `maxPoints = 0` / negative / NaN means "no limit", matching JS).
pub fn downsample<T: Clone>(points: &[T], max_points: f64) -> Vec<T> {
    let len = points.len();
    if !(max_points > 0.0) || (len as f64) <= max_points {
        return points.to_vec();
    }
    if len == 0 {
        return Vec::new();
    }
    let step = (len as f64 / max_points).ceil();
    let mut indices: Vec<usize> = Vec::new();
    if step.is_finite() {
        let mut i = step - 1.0;
        let len_f = len as f64;
        while i < len_f {
            if i >= 0.0 {
                let idx = i as usize;
                if idx < len {
                    indices.push(idx);
                }
            }
            i += step;
            if !i.is_finite() {
                break;
            }
        }
    }
    let last_idx = len - 1;
    if indices.last().copied() != Some(last_idx) {
        indices.push(last_idx);
    }
    indices.into_iter().map(|i| points[i].clone()).collect()
}

struct UsableTick {
    t: f64,
    is_buy: bool,
    token_amount: f64,
    wallet_key: String,
    block_number: f64,
    log_index: f64,
}

/// `buildHolderSeries(rows, {minTickBnb, maxPoints})`.
///
/// `None` opts fall back to JS defaults (`minTickBnb = 0.001`,
/// `maxPoints = 2000`); `Some(x)` mirrors an explicit `opts.x = x`.
pub fn holder_series(
    rows: &[Value],
    min_tick_bnb: Option<f64>,
    max_points: Option<f64>,
) -> HolderSeriesResult {
    let min_tick_bnb = min_tick_bnb.unwrap_or(DEFAULT_MIN_TICK_BNB);
    let max_points = max_points.unwrap_or(DEFAULT_MAX_POINTS);

    let mut usable: Vec<UsableTick> = Vec::new();
    for row in rows {
        let bnb = number_or_zero(row_get(row, "bnb_amount"));
        if !(bnb >= min_tick_bnb) {
            continue;
        }
        let wallet = match row_get(row, "sender_address") {
            Some(v) if js::truthy(v) => Some(v),
            _ => match row_get(row, "trader_address") {
                Some(v) if js::truthy(v) => Some(v),
                _ => None,
            },
        };
        let wallet = match wallet {
            Some(w) => w,
            None => continue,
        };
        let token_amount = number_or_zero(row_get(row, "token_amount"));
        if !(token_amount > 0.0) {
            continue;
        }
        let t = js::date_get_time(row_get(row, "block_time"));
        if !t.is_finite() {
            continue;
        }
        let is_buy = matches!(row_get(row, "trade_type"), Some(Value::String(s)) if s == "buy");
        let block_number = match row_get(row, "block_number") {
            None | Some(Value::Null) => -1.0,
            Some(v) => js::js_number(Some(v)),
        };
        let log_index = match row_get(row, "log_index") {
            None | Some(Value::Null) => -1.0,
            Some(v) => js::js_number(Some(v)),
        };
        usable.push(UsableTick {
            t,
            is_buy,
            token_amount,
            wallet_key: js_map_key(wallet),
            block_number,
            log_index,
        });
    }

    // JS stable sort: (a.blockNumber - b.blockNumber) || (a.logIndex - b.logIndex)
    usable.sort_by(|a, b| {
        let d1 = a.block_number - b.block_number;
        let d = if d1.is_nan() || d1 == 0.0 {
            a.log_index - b.log_index
        } else {
            d1
        };
        if d.is_nan() || d == 0.0 {
            std::cmp::Ordering::Equal
        } else if d < 0.0 {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        }
    });

    let mut net: std::collections::HashMap<String, f64> = std::collections::HashMap::new();
    let mut holders: i64 = 0;
    let mut points: Vec<Value> = Vec::with_capacity(usable.len());
    for u in &usable {
        let delta = if u.is_buy {
            u.token_amount
        } else {
            -u.token_amount
        };
        // JS `prev = net.get(w) || 0` (NaN / ±0 are falsy).
        let prev = match net.get(&u.wallet_key) {
            Some(v) if !v.is_nan() && *v != 0.0 => *v,
            _ => 0.0,
        };
        let cur = prev + delta;
        net.insert(u.wallet_key.clone(), cur);
        if prev <= 0.0 && cur > 0.0 {
            holders += 1;
        } else if prev > 0.0 && cur <= 0.0 {
            holders -= 1;
        }
        points.push(holder_point(u.t, holders));
    }

    let points = downsample(&points, max_points);
    HolderSeriesResult {
        points,
        total_rows: rows.len(),
        holders,
    }
}

fn holder_point(t: f64, holders: i64) -> Value {
    let mut map = Map::new();
    map.insert("t".to_string(), js::js_num_value(t));
    map.insert("holders".to_string(), Value::from(holders));
    Value::Object(map)
}

fn price_point(t: f64, p: f64) -> Value {
    let mut map = Map::new();
    map.insert("t".to_string(), js::js_num_value(t));
    map.insert("p".to_string(), js::js_num_value(p));
    Value::Object(map)
}

/// `buildPriceSeries(rows, {maxPoints})` — no sorting (fetch order is the
/// contract); skips null / undefined / `''` raw prices explicitly (so
/// `Number(null) = 0` cannot fake a zero observation) and non-finite prices.
pub fn price_series(rows: &[Value], max_points: Option<f64>) -> PriceSeriesResult {
    let max_points = max_points.unwrap_or(DEFAULT_MAX_POINTS);
    let mut pts: Vec<Value> = Vec::new();
    for row in rows {
        let raw = row_get(row, "price_usd");
        match raw {
            None | Some(Value::Null) => continue,
            Some(Value::String(s)) if s.is_empty() => continue,
            _ => {}
        }
        let p = js::js_number(raw);
        if !p.is_finite() {
            continue;
        }
        let t = js::date_get_time(row_get(row, "block_time"));
        if !t.is_finite() {
            continue;
        }
        pts.push(price_point(t, p));
    }
    let points = downsample(&pts, max_points);
    PriceSeriesResult {
        points,
        total_rows: rows.len(),
    }
}
