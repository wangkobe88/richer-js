//! FA swing adapter (`_detectSwingsOnArr` / `_trendSwingsOf`, JS L671–708).
//!
//! Algorithm core is `richer_core::fa_pure_monitors::detect_swings_core` (no
//! re-implementation); this module only maps `{ts, price}` points in/out.
//! `ext` is rebound via core `ext_index` and normalized to `{dt, priceBnb}`.

use richer_core::fa_pure_monitors::{detect_swings_core, SwingKind};
use serde_json::Value;

use crate::util::prop_number;

pub const TREND_SWING_PCT: f64 = 5.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FaSwingPoint {
    pub dt: f64,
    pub price: f64,
    pub kind: SwingKind,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FaSwingLeg {
    pub from_dt: f64,
    pub to_dt: f64,
    pub ampl_pct: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FaSwings {
    pub points: Vec<FaSwingPoint>,
    pub legs: Vec<FaSwingLeg>,
    /// `None` only when input length < 2 (JS `null`).
    pub last_dir: Option<i32>,
    /// FA shape `{dt, priceBnb}` (two keys only), rebound by `ext_index`.
    pub ext: Option<(f64, f64)>,
}

impl FaSwings {
    fn empty() -> Self {
        Self {
            points: Vec::new(),
            legs: Vec::new(),
            last_dir: None,
            ext: None,
        }
    }

    /// Fixture/JS-shape encoding: points `{dt, price, kind}`, legs
    /// `{fromDt, toDt, amplPct}`, `lastDir` number/null, `ext` `{dt, priceBnb}`/null.
    pub fn to_json(&self) -> Value {
        use richer_core::jsnum;
        use serde_json::Map;
        let points: Vec<Value> = self
            .points
            .iter()
            .map(|p| {
                let mut m = Map::new();
                m.insert("dt".to_string(), jsnum::encode_number(p.dt));
                m.insert("price".to_string(), jsnum::encode_number(p.price));
                m.insert(
                    "kind".to_string(),
                    Value::String(
                        match p.kind {
                            SwingKind::High => "high",
                            SwingKind::Low => "low",
                        }
                        .to_string(),
                    ),
                );
                Value::Object(m)
            })
            .collect();
        let legs: Vec<Value> = self
            .legs
            .iter()
            .map(|l| {
                let mut m = Map::new();
                m.insert("fromDt".to_string(), jsnum::encode_number(l.from_dt));
                m.insert("toDt".to_string(), jsnum::encode_number(l.to_dt));
                m.insert("amplPct".to_string(), jsnum::encode_number(l.ampl_pct));
                Value::Object(m)
            })
            .collect();
        let mut out = Map::new();
        out.insert("points".to_string(), Value::Array(points));
        out.insert("legs".to_string(), Value::Array(legs));
        out.insert(
            "lastDir".to_string(),
            match self.last_dir {
                Some(d) => jsnum::encode_number(d as f64),
                None => Value::Null,
            },
        );
        out.insert(
            "ext".to_string(),
            match self.ext {
                Some((dt, price)) => {
                    let mut m = Map::new();
                    m.insert("dt".to_string(), jsnum::encode_number(dt));
                    m.insert("priceBnb".to_string(), jsnum::encode_number(price));
                    Value::Object(m)
                }
                None => Value::Null,
            },
        );
        Value::Object(out)
    }
}

/// Core adapter over `(ts, price)` pairs; preserves JS `arr.length < 2` empty shape.
pub fn detect_swings_on_pairs(points: &[(f64, f64)], thr_pct: f64) -> FaSwings {
    if points.len() < 2 {
        return FaSwings::empty();
    }
    let core = detect_swings_core(points, thr_pct);
    let out_points: Vec<FaSwingPoint> = core
        .points
        .iter()
        .map(|p| FaSwingPoint {
            dt: p.dt,
            price: p.price,
            kind: p.kind,
        })
        .collect();
    let out_legs: Vec<FaSwingLeg> = core
        .legs
        .iter()
        .map(|l| FaSwingLeg {
            from_dt: l.from_dt,
            to_dt: l.to_dt,
            ampl_pct: l.ampl_pct,
        })
        .collect();
    let ext = core
        .ext_index
        .and_then(|idx| points.get(idx).copied());
    FaSwings {
        points: out_points,
        legs: out_legs,
        last_dir: core.last_dir,
        ext,
    }
}

/// `_detectSwingsOnArr(arr, thrPct)` over fixture/state `{ts, price}` objects.
pub fn detect_swings_on_arr(arr: &[Value], thr_pct: f64) -> FaSwings {
    if arr.len() < 2 {
        return FaSwings::empty();
    }
    let pairs: Vec<(f64, f64)> = arr
        .iter()
        .map(|p| (prop_number(p, "ts"), prop_number(p, "price")))
        .collect();
    detect_swings_on_pairs(&pairs, thr_pct)
}

/// `_trendSwingsOf(arr) = _detectSwingsOnArr(arr, TREND_SWING_PCT)`.
pub fn trend_swings_of(arr: &[Value]) -> FaSwings {
    detect_swings_on_arr(arr, TREND_SWING_PCT)
}
