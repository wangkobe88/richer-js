//! Pump/dump zigzag counter (`countPumpDumps`).

use richer_strategy::JsVal;

use crate::jsutil::{prop, to_num};

use super::constants::{PUMP_DUMP_MIN_PCT, PUMP_DUMP_SIGMA_MULT};
use super::{js_log, js_max_vals, js_sqrt, jn};

pub(crate) fn count_pump_dumps_f64(
    prices: &[f64],
    min_pct_opt: Option<f64>,
    sigma_mult_opt: Option<f64>,
) -> Option<(f64, f64)> {
    let min_pct = match min_pct_opt {
        Some(v) if v.is_finite() && v > 0.0 => v,
        _ => PUMP_DUMP_MIN_PCT,
    };
    let sigma_mult = match sigma_mult_opt {
        Some(v) if v.is_finite() && v > 0.0 => v,
        _ => PUMP_DUMP_SIGMA_MULT,
    };
    if prices.len() < 3 {
        return None;
    }
    let mut lr: Vec<f64> = Vec::new();
    for i in 1..prices.len() {
        let a = prices[i - 1];
        let b = prices[i];
        if a > 0.0 && b > 0.0 {
            lr.push(js_log(b / a));
        }
    }
    if lr.len() < 2 {
        return None;
    }
    let mut mean = 0.0f64;
    for v in lr.iter() {
        mean += *v;
    }
    mean /= lr.len() as f64;
    let mut variance = 0.0f64;
    for v in lr.iter() {
        variance += (*v - mean) * (*v - mean);
    }
    variance /= lr.len() as f64;
    let sigma = js_sqrt(variance);
    let theta = js_max_vals(&[min_pct / 100.0, sigma_mult * sigma]);
    if !(theta > 0.0) || !theta.is_finite() {
        return None;
    }
    let mut ext = prices[0];
    let mut trend = 0i32;
    let mut pumps = 0.0f64;
    let mut dumps = 0.0f64;
    for i in 1..prices.len() {
        let p = prices[i];
        if trend == 0 {
            if p >= ext * (1.0 + theta) {
                trend = 1;
            } else if p <= ext * (1.0 - theta) {
                trend = -1;
            }
        } else if trend == 1 {
            if p > ext {
                ext = p;
            } else if p <= ext * (1.0 - theta) {
                pumps += 1.0;
                ext = p;
                trend = -1;
            }
        } else if p < ext {
            ext = p;
        } else if p >= ext * (1.0 + theta) {
            dumps += 1.0;
            ext = p;
            trend = 1;
        }
    }
    Some((pumps, dumps))
}

fn read_opt_num(opts: &JsVal, k: &str) -> Option<f64> {
    let v = prop(opts, k);
    match v {
        JsVal::Number(n) if n.is_finite() => Some(n),
        _ => None,
    }
}

pub fn count_pump_dumps(prices: &JsVal, opts: &JsVal) -> JsVal {
    let arr: Vec<f64> = match prices {
        JsVal::Array(a) => a.iter().map(to_num).collect(),
        _ => {
            return JsVal::Null;
        }
    };
    let min_pct = read_opt_num(opts, "minPct");
    let sigma_mult = read_opt_num(opts, "sigmaMult");
    match count_pump_dumps_f64(&arr, min_pct, sigma_mult) {
        Some((pumps, dumps)) => JsVal::object_from(vec![
            ("pumps".to_string(), jn(pumps)),
            ("dumps".to_string(), jn(dumps)),
            ("total".to_string(), jn(pumps + dumps)),
        ]),
        None => JsVal::Null,
    }
}
