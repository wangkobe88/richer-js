//! Rolling time-window floor stats (`windowFloorStats` / `_dualWindowFloorStats`,
//! JS L417–517, T317). Pure functions over `_relPriceTrend` + last pruned point.

use richer_core::jsnum;
use serde_json::{Map, Value};

use crate::util::value_to_number;

pub(crate) fn obj_ts_price(v: &Value) -> (f64, f64) {
    let mut ts = f64::NAN;
    let mut price = f64::NAN;
    if let Value::Object(m) = v {
        let mut got_ts = false;
        let mut got_price = false;
        for (k, val) in m {
            match k.as_str() {
                "ts" => {
                    ts = value_to_number(val);
                    got_ts = true;
                }
                "price" => {
                    price = value_to_number(val);
                    got_price = true;
                }
                _ => {}
            }
            if got_ts && got_price {
                break;
            }
        }
    }
    (ts, price)
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct WindowFloorStats {
    pub min_price: Option<f64>,
    pub rel_trades: i64,
}

impl WindowFloorStats {
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert(
            "minPrice".to_string(),
            match self.min_price {
                Some(x) => jsnum::encode_number(x),
                None => Value::Null,
            },
        );
        m.insert("relTrades".to_string(), Value::Number(self.rel_trades.into()));
        Value::Object(m)
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct DualWindowFloorStats {
    pub min180: Option<f64>,
    pub cnt180: i64,
    pub mean180: Option<f64>,
    pub min300: Option<f64>,
    pub cnt300: i64,
    pub cnt60: i64,
}

impl DualWindowFloorStats {
    pub fn to_json(&self) -> Value {
        let opt = |v: Option<f64>| match v {
            Some(x) => jsnum::encode_number(x),
            None => Value::Null,
        };
        let mut m = Map::new();
        m.insert("min180".to_string(), opt(self.min180));
        m.insert("cnt180".to_string(), Value::Number(self.cnt180.into()));
        m.insert("mean180".to_string(), opt(self.mean180));
        m.insert("min300".to_string(), opt(self.min300));
        m.insert("cnt300".to_string(), Value::Number(self.cnt300.into()));
        m.insert("cnt60".to_string(), Value::Number(self.cnt60.into()));
        Value::Object(m)
    }
}

/// `windowFloorStats(arr, lastPruned, now, winSec)`.
pub fn window_floor_stats(
    arr: &[Value],
    last_pruned: Option<&Value>,
    now: f64,
    win_sec: f64,
) -> WindowFloorStats {
    if !(now > 0.0) || !(win_sec > 0.0) {
        return WindowFloorStats {
            min_price: None,
            rel_trades: 0,
        };
    }
    let cutoff = now - win_sec * 1000.0;
    let mut min_price = f64::INFINITY;
    let mut rel_trades: i64 = 0;
    let mut has_anchor = false;
    for i in (0..arr.len()).rev() {
        let (ts, p) = obj_ts_price(&arr[i]);
        if ts > now {
            continue;
        }
        if ts > cutoff {
            if p > 0.0 {
                rel_trades += 1;
                if p < min_price {
                    min_price = p;
                }
            }
        } else {
            if p > 0.0 {
                if p < min_price {
                    min_price = p;
                }
                has_anchor = true;
                break;
            }
        }
    }
    if !has_anchor {
        if let Some(lp) = last_pruned {
            let (lp_ts, lp_price) = obj_ts_price(lp);
            if lp_ts <= cutoff && lp_price > 0.0 {
                if lp_price < min_price {
                    min_price = lp_price;
                }
                has_anchor = true;
            }
        }
    }
    WindowFloorStats {
        min_price: if has_anchor && min_price.is_finite() {
            Some(min_price)
        } else {
            None
        },
        rel_trades,
    }
}

/// `_dualWindowFloorStats(arr, lastPruned, now)`.
pub fn dual_window_floor_stats(
    arr: &[Value],
    last_pruned: Option<&Value>,
    now: f64,
) -> DualWindowFloorStats {
    if !(now > 0.0) {
        return DualWindowFloorStats::default();
    }
    let pairs: Vec<(f64, f64)> = arr.iter().map(obj_ts_price).collect();
    let lp = last_pruned.map(obj_ts_price);
    dual_window_floor_stats_core(&pairs, lp, now)
}

/// Core over pre-parsed `(ts, price)` pairs (shared `_relPriceTrend` cache).
pub(crate) fn dual_window_floor_stats_core(
    pairs: &[(f64, f64)],
    last_pruned_pair: Option<(f64, f64)>,
    now: f64,
) -> DualWindowFloorStats {
    if !(now > 0.0) {
        return DualWindowFloorStats::default();
    }
    let cut60 = now - 60000.0;
    let cut180 = now - 180000.0;
    let cut300 = now - 300000.0;
    let mut min180 = f64::INFINITY;
    let mut cnt180: i64 = 0;
    let mut has180 = false;
    let mut min300 = f64::INFINITY;
    let mut cnt300: i64 = 0;
    let mut has300 = false;
    let mut cnt60: i64 = 0;
    let mut sum180 = 0.0f64;
    for i in (0..pairs.len()).rev() {
        let (ts, p) = pairs[i];
        if ts > now {
            continue;
        }
        if !(p > 0.0) {
            continue;
        }
        if ts > cut60 {
            cnt60 += 1;
        }
        if ts > cut180 {
            cnt180 += 1;
            cnt300 += 1;
            sum180 += p;
            if p < min180 {
                min180 = p;
            }
            if p < min300 {
                min300 = p;
            }
        } else {
            if !has180 {
                if p < min180 {
                    min180 = p;
                }
                has180 = true;
            }
            if ts > cut300 {
                cnt300 += 1;
                if p < min300 {
                    min300 = p;
                }
            } else {
                if p < min300 {
                    min300 = p;
                }
                has300 = true;
                break;
            }
        }
    }
    if let Some((lp_ts, lp_price)) = last_pruned_pair {
        if lp_price > 0.0 {
            if !has180 && lp_ts <= cut180 {
                if lp_price < min180 {
                    min180 = lp_price;
                }
                has180 = true;
            }
            if !has300 && lp_ts <= cut300 {
                if lp_price < min300 {
                    min300 = lp_price;
                }
                has300 = true;
            }
        }
    }
    DualWindowFloorStats {
        min180: if has180 && min180.is_finite() {
            Some(min180)
        } else {
            None
        },
        cnt180,
        mean180: if cnt180 > 0 {
            Some(sum180 / cnt180 as f64)
        } else {
            None
        },
        min300: if has300 && min300.is_finite() {
            Some(min300)
        } else {
            None
        },
        cnt300,
        cnt60,
    }
}
