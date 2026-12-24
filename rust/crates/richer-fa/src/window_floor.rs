//! Rolling time-window floor stats (`windowFloorStats` / `_dualWindowFloorStats`,
//! JS L417–517, T317). Pure functions over `_relPriceTrend` + last pruned point.

use richer_core::jsnum;
use serde_json::{Map, Value};

use crate::util::prop_number;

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
        let pt = &arr[i];
        let ts = prop_number(pt, "ts");
        if ts > now {
            continue;
        }
        if ts > cutoff {
            let p = prop_number(pt, "price");
            if p > 0.0 {
                rel_trades += 1;
                if p < min_price {
                    min_price = p;
                }
            }
        } else {
            let p = prop_number(pt, "price");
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
            let lp_ts = prop_number(lp, "ts");
            let lp_price = prop_number(lp, "price");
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
        return DualWindowFloorStats {
            min180: None,
            cnt180: 0,
            mean180: None,
            min300: None,
            cnt300: 0,
            cnt60: 0,
        };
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
    for i in (0..arr.len()).rev() {
        let pt = &arr[i];
        let ts = prop_number(pt, "ts");
        if ts > now {
            continue;
        }
        let p = prop_number(pt, "price");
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
    if let Some(lp) = last_pruned {
        let lp_price = prop_number(lp, "price");
        if lp_price > 0.0 {
            let lp_ts = prop_number(lp, "ts");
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
