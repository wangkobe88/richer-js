//! Buy-point derived anchors (`src/market-analysis/buy-point-snapshot.js`).
//!
//! `computeBuyPointDerived` (76 keys) + `buildBuyPointSnapshot` (wraps
//! `cheat_snapshot::build_snapshot_from_rows`). Pure functions; zero DB/network/clock.
//! All JS quirks (NaN dt propagation, raw-vs-rounded compare, stable sorts,
//! missing-key vs null) are reproduced bit-for-bit.

use std::collections::{HashMap, HashSet, VecDeque};

use indexmap::IndexMap;
use richer_strategy::JsVal;

use crate::buy_point::primitives::{
    bp_in_win, bp_t_end_of, detect_swings, BP_BURST_SEC, BP_BURST_WAVE_WIN_SEC,
    BP_BURST_WHALE_BNB, BP_DUMP_FOLLOW_MIN_OBS_SEC, BP_DUMP_FOLLOW_SEC, BP_DUMP_MAX_SEC_TO_ANCHOR,
    BP_DUMP_MIN_DROP_PCT, BP_DUMP_MIN_SELL_BNB, BP_FAM_BURST_MIRROR_DUST_BNB,
    BP_FAM_BURST_STALL_SEC, BP_FAM_BURST_TAIL_GAP_SEC, BP_LAUNCH_COVER_TOL,
    BP_LAUNCH_DEFER_BIG_BUY_BNB, BP_LAUNCH_DEFER_EXEMPT_CLEARED_RATIO,
    BP_LAUNCH_DEFER_EXEMPT_FIRST_WAVE_SEC, BP_LAUNCH_DEFER_EXEMPT_HOLD_RATIO,
    BP_LAUNCH_DEFER_EXEMPT_WAVE_BNB, BP_LAUNCH_DEFER_MIN_TICK_BNB,
    BP_LAUNCH_DEFER_UNIFORM_DUST_BNB, BP_LAUNCH_SQUAD_BLOCK_WALLETS, BP_LAUNCH_SQUAD_DUST_BNB,
    BP_LAUNCH_SQUAD_WAVE_SEC, BP_LAUNCH_SQUAD_WIN_SEC, BP_NEAR_SPEED_SEC, BP_OPEN_BIG_BUY_BNB,
    BP_OPEN_SEG_SEC, BP_OVERSELL_BUY_RATIO, BP_OVERSELL_WALLET_MIN_BNB, BP_PHASE_BUY_DUST_BNB,
    BP_PHASE_SELL_DUST_BNB, BP_PRICE_BUCKETS, BP_RECENT_DIP_SEC, BP_STUFF_DUST_BNB,
    BP_SWING_THRESHOLD_PCT, BP_TAIL_SEC, BP_TOP_HOLDER_N, BP_TURNOVER_SELL_DUST_BNB, BP_WINDOWS,
};
use crate::cheat_snapshot::{is_router_wallet, resolve_famous_roster, resolve_wallet_set};
use crate::engine_contract::JsThrowError;
use crate::v8_sort::v8_sort_by;
use crate::jsutil::{
    js_add, js_gt, js_gte, js_lowercase, js_lt, js_lte, js_or_zero, js_to_fixed_expr,
    js_to_fixed_str_expr, num_or_zero, num_str, prop, round, to_fixed_num, to_fixed_str, to_num,
};

fn arr_of<'a>(v: &'a JsVal) -> &'a [JsVal] {
    match v {
        JsVal::Array(a) => a.as_slice(),
        _ => &[],
    }
}

fn nv(x: f64) -> JsVal {
    JsVal::Number(x)
}

fn ov(x: Option<f64>) -> JsVal {
    match x {
        Some(v) => JsVal::Number(v),
        None => JsVal::Null,
    }
}

fn jz() -> JsVal {
    JsVal::Number(0.0)
}

fn jn(x: f64) -> JsVal {
    JsVal::Number(x)
}

/// `js_or_zero` for a property of a tick/wallet.
fn p_or_zero_val(v: &JsVal, key: &str) -> JsVal {
    js_or_zero(&prop(v, key))
}

/// `+expr.toFixed(d)` at a JS call site (V8 TypeError on non-number receivers).
fn tf(v: &JsVal, d: u32, expr: &str) -> Result<f64, JsThrowError> {
    js_to_fixed_expr(v, d, expr)
}

/// JS `a + b` coerced to number via `Math.*`/arithmetic after addition.
fn add_to_num(a: &JsVal, b: &JsVal) -> f64 {
    to_num(&js_add(a, b))
}

fn prop_or_null(v: &JsVal, key: &str) -> JsVal {
    let x = prop(v, key);
    if x.is_nullish() {
        JsVal::Null
    } else {
        x
    }
}

/// `p(v, key)` coerced to number (`ToNumber`; undefined -> NaN, null -> 0).
fn pnum(v: &JsVal, key: &str) -> f64 {
    prop(v, key).js_to_number()
}

/// `t.xxx || 0` (falsy -> 0, including NaN).
fn or_zero(v: &JsVal) -> f64 {
    if v.js_truthy() {
        v.js_to_number()
    } else {
        0.0
    }
}

fn p_or_zero(v: &JsVal, key: &str) -> f64 {
    or_zero(&prop(v, key))
}

/// JS `Math.max(...xs)` — empty -> -Infinity; any NaN -> NaN; +0 wins over -0.
fn js_max_slice(xs: &[f64]) -> f64 {
    let mut acc = f64::NEG_INFINITY;
    for &x in xs {
        if x.is_nan() {
            return f64::NAN;
        }
        if x > acc || (x == 0.0 && acc == 0.0 && x.is_sign_positive()) {
            acc = x;
        }
    }
    acc
}

/// JS `Math.min(...xs)` — empty -> +Infinity; any NaN -> NaN; -0 wins over +0.
fn js_min_slice(xs: &[f64]) -> f64 {
    let mut acc = f64::INFINITY;
    for &x in xs {
        if x.is_nan() {
            return f64::NAN;
        }
        if x < acc || (x == 0.0 && acc == 0.0 && x.is_sign_negative()) {
            acc = x;
        }
    }
    acc
}

/// JS `Math.max(0, ...xs)`.
fn js_max_zero(xs: &[f64]) -> f64 {
    let mut all: Vec<f64> = Vec::with_capacity(xs.len() + 1);
    all.push(0.0);
    all.extend_from_slice(xs);
    js_max_slice(&all)
}

/// JS Map key Stringification distinguishing value types (SameValueZero numbers).
fn js_key(v: &JsVal) -> String {
    match v {
        JsVal::Undefined => "u".to_string(),
        JsVal::Null => "n".to_string(),
        JsVal::Bool(b) => format!("b:{}", b),
        JsVal::Number(n) => {
            if n.is_nan() {
                "d:NaN".to_string()
            } else if *n == 0.0 {
                "d:0".to_string()
            } else {
                format!("d:{}", num_str(*n))
            }
        }
        JsVal::String(s) => format!("s:{}", s),
        other => format!("o:{}", other.js_to_string()),
    }
}

fn dt_js(t: &JsVal) -> JsVal {
    prop(t, "dt")
}

fn dt_nullish(t: &JsVal) -> bool {
    dt_js(t).is_nullish()
}

fn dt_num(t: &JsVal) -> f64 {
    dt_js(t).js_to_number()
}

fn is_buy(t: &JsVal) -> bool {
    matches!(prop(t, "side"), JsVal::String(ref s) if s == "BUY")
}

fn wallet_truthy(t: &JsVal) -> bool {
    prop(t, "wallet").js_truthy()
}

fn block_js(t: &JsVal) -> JsVal {
    let b = prop(t, "block");
    if b.is_nullish() {
        JsVal::Null
    } else {
        b
    }
}

fn block_nullish(t: &JsVal) -> bool {
    prop(t, "block").is_nullish()
}

fn opt_from_opt(v: Option<f64>) -> JsVal {
    ov(v)
}

fn compare_desc_f64(a: f64, b: f64) -> std::cmp::Ordering {
    // JS `b - a` comparator: NaN treated as 0 (stable).
    match b.partial_cmp(&a) {
        Some(o) => o,
        None => std::cmp::Ordering::Equal,
    }
}

/// `Number(platform)` strict `=== 'fourmeme'|'flap'` resolution for launch constants.

/// `priceBnb` usable-price predicate used by `t.outlier || !t.priceBnb || t.priceBnb <= 0` skips.
fn price_usable(t: &JsVal) -> bool {
    let p = prop(t, "priceBnb");
    if !p.js_truthy() {
        return false;
    }
    !(p.js_to_number() <= 0.0)
}

/// Compute `buyDerived` (76 keys, exact JS insertion order).
pub fn compute_buy_point_derived(
    snapshot: &JsVal,
    famous_roster_opt: &JsVal,
    arb_bot_wallets_opt: &JsVal,
) -> Result<JsVal, JsThrowError> {
    let ticks_val = prop(snapshot, "ticks");
    let ticks: Vec<JsVal> = match &ticks_val {
        JsVal::Array(a) => a.as_slice().to_vec(),
        _ => Vec::new(),
    };
    let ticks_js = JsVal::array(ticks.clone());
    let t_end_js = bp_t_end_of(&ticks_js);
    let t_end_opt: Option<f64> = match &t_end_js {
        JsVal::Number(n) => Some(*n),
        _ => None,
    };

    let mut dts: Vec<f64> = Vec::new();
    for t in ticks.iter() {
        let d = prop(t, "dt");
        match d {
            JsVal::Null | JsVal::Undefined => {}
            JsVal::Number(n) => dts.push(n),
            other => dts.push(other.js_to_number()),
        }
    }

    let derived_val = prop(snapshot, "derived");
    let cd: JsVal = if derived_val.js_truthy() {
        derived_val.clone()
    } else {
        JsVal::object()
    };
    let arc: Option<JsVal> = if derived_val.js_truthy() {
        let pa = prop(&derived_val, "priceArc");
        if pa.js_truthy() {
            Some(pa)
        } else {
            None
        }
    } else {
        None
    };

    // ── 3.2.1 时点位置族 ──
    let token_age_sec: Option<f64> = t_end_opt;
    let span_sec: Option<f64> = if dts.len() >= 2 {
        Some(js_max_slice(&dts) - js_min_slice(&dts))
    } else {
        None
    };
    let arc_ath: Option<f64> = arc.as_ref().map(|a| prop(a, "ath").js_to_number());
    let arc_last: Option<f64> = arc.as_ref().map(|a| prop(a, "last").js_to_number());
    let arc_ath_dt: Option<f64> = match arc.as_ref() {
        Some(a) => {
            let v = prop(a, "athDt");
            if v.is_nullish() {
                None
            } else {
                Some(v.js_to_number())
            }
        }
        None => None,
    };
    let current_vs_ath_pct: Option<f64> = match (arc_ath, arc_last) {
        (Some(ath), Some(last)) if ath > 0.0 => {
            Some(to_fixed_num(((last / ath) - 1.0) * 100.0, 2))
        }
        _ => None,
    };
    let sec_since_ath: Option<f64> =
        match (arc_ath_dt, t_end_opt) {
            (Some(ad), Some(te)) => Some(te - ad),
            _ => None,
        };
    let made_high120: Option<bool> = match (arc_ath_dt, t_end_opt) {
        (Some(ad), Some(te)) => Some(ad > te - 120.0 && ad <= te),
        _ => None,
    };

    // ── 3.2.2 价格族 ──
    let mut rel: Vec<&JsVal> = Vec::new();
    for t in ticks.iter() {
        if prop(t, "outlier").js_truthy() {
            continue;
        }
        let pb = prop(t, "priceBnb");
        if pb.is_nullish() {
            continue;
        }
        if !(pb.js_to_number() > 0.0) {
            continue;
        }
        if dt_nullish(t) {
            continue;
        }
        rel.push(t);
    }

    let chg_of = |w: f64| -> Option<f64> {
        if rel.len() < 2 {
            return None;
        }
        let last_price = prop(rel[rel.len() - 1], "priceBnb").js_to_number();
        let te = t_end_opt.unwrap_or(0.0);
        let mut prev: Option<f64> = None;
        for t in rel.iter() {
            if dt_num(t) <= te - w {
                prev = Some(prop(t, "priceBnb").js_to_number());
            }
        }
        let prev_val = match prev {
            Some(v) => v,
            None => prop(rel[0], "priceBnb").js_to_number(),
        };
        Some(to_fixed_num(((last_price / prev_val) - 1.0) * 100.0, 2))
    };
    let chg5_pct = chg_of(5.0);
    let chg10_pct = chg_of(10.0);
    let chg30_pct = chg_of(30.0);

    let mut max_chg5_pct: Option<f64> = None;
    if rel.len() >= 2 {
        let mut dq: VecDeque<usize> = VecDeque::new();
        for j in 0..rel.len() {
            let pj = prop(rel[j], "priceBnb").js_to_number();
            while let Some(&back) = dq.back() {
                if prop(rel[back], "priceBnb").js_to_number() >= pj {
                    dq.pop_back();
                } else {
                    break;
                }
            }
            dq.push_back(j);
            while let Some(&front) = dq.front() {
                if dt_num(rel[j]) - dt_num(rel[front]) > 5.0 {
                    dq.pop_front();
                } else {
                    break;
                }
            }
            if let Some(&front) = dq.front() {
                if front < j {
                    let chg =
                        (prop(rel[j], "priceBnb").js_to_number()
                            / prop(rel[front], "priceBnb").js_to_number()
                            - 1.0)
                            * 100.0;
                    match max_chg5_pct {
                        None => max_chg5_pct = Some(chg),
                        Some(cur) => {
                            if chg > cur {
                                max_chg5_pct = Some(chg);
                            }
                        }
                    }
                }
            }
        }
        if let Some(x) = max_chg5_pct {
            max_chg5_pct = Some(to_fixed_num(x, 2));
        }
    }

    let mut max_dn5_pct: Option<f64> = None;
    let mut near_max_up5_pct: Option<f64> = None;
    let mut near_max_dn5_pct: Option<f64> = None;
    let mut recent_dip5_pct: Option<f64> = None;
    let mut recent_dip5_sec_ago: Option<f64> = None;
    let mut recent_dip5_unrecovered_pct: Option<f64> = None;
    let mut recent_dip5_start_idx: Option<usize> = None;
    if rel.len() >= 2 {
        let mut dq_lo: VecDeque<usize> = VecDeque::new();
        let mut dq_hi: VecDeque<usize> = VecDeque::new();
        for j in 0..rel.len() {
            let pj = prop(rel[j], "priceBnb").js_to_number();
            while let Some(&back) = dq_lo.back() {
                if prop(rel[back], "priceBnb").js_to_number() >= pj {
                    dq_lo.pop_back();
                } else {
                    break;
                }
            }
            dq_lo.push_back(j);
            while let Some(&back) = dq_hi.back() {
                if prop(rel[back], "priceBnb").js_to_number() <= pj {
                    dq_hi.pop_back();
                } else {
                    break;
                }
            }
            dq_hi.push_back(j);
            while let Some(&front) = dq_lo.front() {
                if dt_num(rel[j]) - dt_num(rel[front]) > 5.0 {
                    dq_lo.pop_front();
                } else {
                    break;
                }
            }
            while let Some(&front) = dq_hi.front() {
                if dt_num(rel[j]) - dt_num(rel[front]) > 5.0 {
                    dq_hi.pop_front();
                } else {
                    break;
                }
            }
            if let Some(&front) = dq_hi.front() {
                if front < j {
                    let chg =
                        (prop(rel[j], "priceBnb").js_to_number()
                            / prop(rel[front], "priceBnb").js_to_number()
                            - 1.0)
                            * 100.0;
                    match max_dn5_pct {
                        None => max_dn5_pct = Some(chg),
                        Some(cur) => {
                            if chg < cur {
                                max_dn5_pct = Some(chg);
                            }
                        }
                    }
                }
            }
            let in_near = match t_end_opt {
                Some(te) => dt_num(rel[j]) >= te - BP_NEAR_SPEED_SEC,
                None => false,
            };
            if in_near {
                if let Some(&front) = dq_lo.front() {
                    if front < j {
                        let chg =
                            (prop(rel[j], "priceBnb").js_to_number()
                                / prop(rel[front], "priceBnb").js_to_number()
                                - 1.0)
                                * 100.0;
                        match near_max_up5_pct {
                            None => near_max_up5_pct = Some(chg),
                            Some(cur) => {
                                if chg > cur {
                                    near_max_up5_pct = Some(chg);
                                }
                            }
                        }
                    }
                }
                if let Some(&front) = dq_hi.front() {
                    if front < j {
                        let chg =
                            (prop(rel[j], "priceBnb").js_to_number()
                                / prop(rel[front], "priceBnb").js_to_number()
                                - 1.0)
                                * 100.0;
                        match near_max_dn5_pct {
                            None => near_max_dn5_pct = Some(chg),
                            Some(cur) => {
                                if chg < cur {
                                    near_max_dn5_pct = Some(chg);
                                }
                            }
                        }
                    }
                }
                let in_dip = match t_end_opt {
                    Some(te) => dt_num(rel[j]) >= te - BP_RECENT_DIP_SEC,
                    None => false,
                };
                if in_dip {
                    if let Some(&front) = dq_hi.front() {
                        if front < j {
                            let chg =
                                (prop(rel[j], "priceBnb").js_to_number()
                                    / prop(rel[front], "priceBnb").js_to_number()
                                    - 1.0)
                                    * 100.0;
                            let replace = match recent_dip5_pct {
                                None => true,
                                Some(cur) => chg < cur,
                            };
                            if replace {
                                recent_dip5_pct = Some(chg);
                                let te = t_end_opt.unwrap_or(0.0);
                                recent_dip5_sec_ago =
                                    Some(to_fixed_num(te - dt_num(rel[j]), 0));
                                recent_dip5_start_idx = Some(front);
                            }
                        }
                    }
                }
            }
        }
        if let Some(x) = max_dn5_pct {
            max_dn5_pct = Some(to_fixed_num(x, 2));
        }
        if let Some(x) = near_max_up5_pct {
            near_max_up5_pct = Some(to_fixed_num(x, 2));
        }
        if let Some(x) = near_max_dn5_pct {
            near_max_dn5_pct = Some(to_fixed_num(x, 2));
        }
        if let Some(x) = recent_dip5_pct {
            recent_dip5_pct = Some(to_fixed_num(x, 2));
            if let Some(start_idx) = recent_dip5_start_idx {
                let last_price = prop(rel[rel.len() - 1], "priceBnb").js_to_number();
                let start_price = prop(rel[start_idx], "priceBnb").js_to_number();
                recent_dip5_unrecovered_pct =
                    Some(to_fixed_num((last_price / start_price - 1.0) * 100.0, 2));
            }
        }
    }

    let mut price_buckets: Vec<JsVal> = Vec::new();
    if rel.len() >= 2 {
        let n = rel.len();
        let per = n as f64 / BP_PRICE_BUCKETS;
        let mut b = 0usize;
        while (b as f64) < BP_PRICE_BUCKETS {
            let start = crate::jsutil::floor(b as f64 * per);
            let end = crate::jsutil::floor((b as f64 + 1.0) * per);
            if end > start {
                let end_i = end as usize;
                let idx = if end_i < n { end_i } else { n } - 1;
                price_buckets.push(JsVal::object_pairs([
                    ("dt", prop(rel[idx], "dt")),
                    ("price", prop(rel[idx], "priceBnb")),
                ]));
            }
            b += 1;
        }
    }

    // ── 3.2.3 摆动结构族 ──
    struct SwingData {
        points: JsVal,
        legs: JsVal,
        last_dir: JsVal,
        high_count: f64,
        low_count: f64,
        sec_since_high: Option<f64>,
        sec_since_low: Option<f64>,
        vs_high_pct: Option<f64>,
        vs_low_pct: Option<f64>,
        rise_pct: Option<f64>,
        rise_sec: Option<f64>,
        max_ampl_pct: Option<f64>,
    }
    let swing: Option<SwingData> = if rel.len() >= 2 {
        let rel_js = JsVal::array(rel.iter().map(|t| (*t).clone()).collect());
        let s = detect_swings(&rel_js, Some(BP_SWING_THRESHOLD_PCT));
        let s_points_v = prop(&s, "points");
        let s_legs_v = prop(&s, "legs");
        let pts = arr_of(&s_points_v).to_vec();
        let legs = arr_of(&s_legs_v).to_vec();
        let last_price = prop(rel[rel.len() - 1], "priceBnb").js_to_number();

        let mut last_high_idx: Option<usize> = None;
        let mut last_low_idx: Option<usize> = None;
        for (i, p) in pts.iter().enumerate() {
            match prop(p, "kind") {
                JsVal::String(ref k) if k == "high" => last_high_idx = Some(i),
                JsVal::String(ref k) if k == "low" => last_low_idx = Some(i),
                _ => {}
            }
        }
        let last_high = last_high_idx.map(|i| pts[i].clone());
        let last_low = last_low_idx.map(|i| pts[i].clone());
        let high_idx: i32 = match last_high_idx {
            Some(i) => i as i32,
            None => -1,
        };
        let leg_from_pt: Option<JsVal> = if high_idx > 0 {
            Some(pts[(high_idx - 1) as usize].clone())
        } else {
            None
        };
        let leg_from_price: f64 = match &leg_from_pt {
            Some(p) => prop(p, "price").js_to_number(),
            None => prop(rel[0], "priceBnb").js_to_number(),
        };
        let leg_from_dt_raw: Option<f64> = match &leg_from_pt {
            Some(p) => {
                let d = prop(p, "dt");
                if matches!(d, JsVal::Null) {
                    None
                } else {
                    Some(d.js_to_number())
                }
            }
            None => {
                let d = prop(rel[0], "dt");
                if matches!(d, JsVal::Null) {
                    None
                } else {
                    Some(d.js_to_number())
                }
            }
        };
        let mut high_count = 0.0f64;
        let mut low_count = 0.0f64;
        for p in pts.iter() {
            match prop(p, "kind") {
                JsVal::String(ref k) if k == "high" => high_count += 1.0,
                JsVal::String(ref k) if k == "low" => low_count += 1.0,
                _ => {}
            }
        }
        let sec_since_high = match (&last_high, t_end_opt) {
            (Some(p), Some(te)) => Some(te - pnum(p, "dt")),
            _ => None,
        };
        let sec_since_low = match (&last_low, t_end_opt) {
            (Some(p), Some(te)) => Some(te - pnum(p, "dt")),
            _ => None,
        };
        let vs_high_pct = match &last_high {
            Some(p) => {
                let hp = pnum(p, "price");
                if hp > 0.0 {
                    Some(to_fixed_num(((last_price / hp) - 1.0) * 100.0, 2))
                } else {
                    None
                }
            }
            None => None,
        };
        let vs_low_pct = match &last_low {
            Some(p) => {
                let lp = pnum(p, "price");
                if lp > 0.0 {
                    Some(to_fixed_num(((last_price / lp) - 1.0) * 100.0, 2))
                } else {
                    None
                }
            }
            None => None,
        };
        let rise_pct = match &last_high {
            Some(p) => {
                let hp = pnum(p, "price");
                if hp > 0.0 && leg_from_price > 0.0 {
                    Some(to_fixed_num(((hp / leg_from_price) - 1.0) * 100.0, 2))
                } else {
                    None
                }
            }
            None => None,
        };
        let rise_sec = match (&last_high, leg_from_dt_raw) {
            (Some(p), Some(fd)) => Some(to_fixed_num(pnum(p, "dt") - fd, 1)),
            _ => None,
        };
        let mut max_ampl: Option<f64> = None;
        if !legs.is_empty() {
            let amps: Vec<f64> = legs.iter().map(|l| pnum(l, "amplPct").abs()).collect();
            max_ampl = Some(js_max_slice(&amps));
        }
        Some(SwingData {
            points: s_points_v,
            legs: s_legs_v,
            last_dir: prop(&s, "lastDir"),
            high_count,
            low_count,
            sec_since_high,
            sec_since_low,
            vs_high_pct,
            vs_low_pct,
            rise_pct,
            rise_sec,
            max_ampl_pct: max_ampl,
        })
    } else {
        None
    };

    // ── 3.2.4 win[W] + newBuyers ──
    struct WinStat {
        buy_bnb: JsVal,
        sell_bnb: JsVal,
        buy_n: f64,
        sell_n: f64,
        max_buy_bnb: JsVal,
        buyers: usize,
        sellers: usize,
        new_buyers: f64,
    }
    let mut win_stats: Vec<(f64, WinStat)> = Vec::new();
    for &w in BP_WINDOWS.iter() {
        let mut buy_bnb = jz();
        let mut sell_bnb = jz();
        let mut buy_n = 0.0f64;
        let mut sell_n = 0.0f64;
        let mut max_buy_bnb = jz();
        let mut buyers: HashSet<String> = HashSet::new();
        let mut sellers: HashSet<String> = HashSet::new();
        for t in ticks.iter() {
            if !bp_in_win(t, &t_end_js, w) {
                continue;
            }
            let bnb = p_or_zero_val(t, "bnb");
            let is_b = is_buy(t);
            if is_b {
                buy_bnb = js_add(&buy_bnb, &bnb);
                buy_n += 1.0;
                if js_gt(&bnb, &max_buy_bnb) {
                    max_buy_bnb = bnb;
                }
            } else {
                sell_bnb = js_add(&sell_bnb, &bnb);
                sell_n += 1.0;
            }
            let wv = prop(t, "wallet");
            if wv.js_truthy() && !is_router_wallet(&wv) {
                let k = js_key(&wv);
                if is_b {
                    buyers.insert(k);
                } else {
                    sellers.insert(k);
                }
            }
        }
        win_stats.push((
            w,
            WinStat {
                buy_bnb,
                sell_bnb,
                buy_n,
                sell_n,
                max_buy_bnb,
                buyers: buyers.len(),
                sellers: sellers.len(),
                new_buyers: 0.0,
            },
        ));
    }
    // firstBuyDtOf: first-seen non-router BUY wallet -> (raw dt first seen, possibly null/undefined)
    let mut first_buy_dt_of: IndexMap<String, JsVal> = IndexMap::new();
    for t in ticks.iter() {
        if !is_buy(t) || !wallet_truthy(t) {
            continue;
        }
        let wv = prop(t, "wallet");
        if is_router_wallet(&wv) {
            continue;
        }
        let k = js_key(&wv);
        if !first_buy_dt_of.contains_key(&k) {
            first_buy_dt_of.insert(k, prop(t, "dt"));
        }
    }
    for entry in win_stats.iter_mut() {
        let w = entry.0;
        let te = t_end_opt.unwrap_or(0.0);
        let mut n = 0.0f64;
        for (_k, dt_v) in first_buy_dt_of.iter() {
            if dt_v.is_nullish() {
                continue;
            }
            let dv = dt_v.js_to_number();
            if dv > te - w && dv <= te {
                n += 1.0;
            }
        }
        entry.1.new_buyers = n;
    }
    // Prepare formatted win entries first to read win60 rounded values.
    struct WinFormatted {
        w: f64,
        buy_bnb_r: f64,
        sell_bnb_r: f64,
        buy_n: f64,
        sell_n: f64,
        net_bnb_r: f64,
        buy_share_pct: Option<f64>,
        ticks_per_min: f64,
        buyers: f64,
        sellers: f64,
        max_buy_bnb_r: f64,
        new_buyers: f64,
    }
    let mut win_fmt: Vec<WinFormatted> = Vec::new();
    for (w, st) in win_stats.iter() {
        let buy_r = tf(&st.buy_bnb, 4, "buyBnb")?;
        let sell_r = tf(&st.sell_bnb, 4, "sellBnb")?;
        let net_r = to_fixed_num(to_num(&st.buy_bnb) - to_num(&st.sell_bnb), 4);
        let sum_bs = add_to_num(&st.buy_bnb, &st.sell_bnb);
        let share = if sum_bs > 0.0 {
            Some(to_fixed_num(
                (to_num(&st.buy_bnb) / sum_bs) * 100.0,
                1,
            ))
        } else {
            None
        };
        let tpm = to_fixed_num(((st.buy_n + st.sell_n) / *w) * 60.0, 2);
        let max_r = tf(&st.max_buy_bnb, 4, "maxBuyBnb")?;
        win_fmt.push(WinFormatted {
            w: *w,
            buy_bnb_r: buy_r,
            sell_bnb_r: sell_r,
            buy_n: st.buy_n,
            sell_n: st.sell_n,
            net_bnb_r: net_r,
            buy_share_pct: share,
            ticks_per_min: tpm,
            buyers: st.buyers as f64,
            sellers: st.sellers as f64,
            max_buy_bnb_r: max_r,
            new_buyers: st.new_buyers,
        });
    }
    let mut win_entries: Vec<(String, JsVal)> = Vec::new();
    for wf in win_fmt.iter() {
        let key = num_str(wf.w);
        win_entries.push((
            key,
            JsVal::object_pairs([
                ("buyBnb", nv(wf.buy_bnb_r)),
                ("sellBnb", nv(wf.sell_bnb_r)),
                ("buyN", nv(wf.buy_n)),
                ("sellN", nv(wf.sell_n)),
                ("netBnb", nv(wf.net_bnb_r)),
                ("buySharePct", ov(wf.buy_share_pct)),
                ("ticksPerMin", nv(wf.ticks_per_min)),
                ("buyers", nv(wf.buyers)),
                ("sellers", nv(wf.sellers)),
                ("maxBuyBnb", nv(wf.max_buy_bnb_r)),
                ("newBuyers", nv(wf.new_buyers)),
            ]),
        ));
    }
    let win_obj = JsVal::object_from(win_entries);
    let win60_buy_r = win_fmt
        .iter()
        .find(|x| x.w == 60.0)
        .map(|x| x.buy_bnb_r)
        .unwrap_or(0.0);
    let win60_sell_r = win_fmt
        .iter()
        .find(|x| x.w == 60.0)
        .map(|x| x.sell_bnb_r)
        .unwrap_or(0.0);

    // ── 3.2.5 totalVolume / top1 / rate / burst5 / bundled ──
    let mut total_volume_raw = jz();
    for t in ticks.iter() {
        total_volume_raw = js_add(&total_volume_raw, &p_or_zero_val(t, "bnb"));
    }
    let total_volume_bnb = tf(&total_volume_raw, 4, "totalVolumeBnb")?;

    let mut top1_buy_pct60: Option<f64> = None;
    let mut top1_sell_pct60: Option<f64> = None;
    let mut router_buy_pct60: Option<f64> = None;
    {
        let mut buy_by: IndexMap<String, JsVal> = IndexMap::new();
        let mut sell_by: IndexMap<String, JsVal> = IndexMap::new();
        let mut router_buy_bnb60 = jz();
        for t in ticks.iter() {
            if !bp_in_win(t, &t_end_js, 60.0) {
                continue;
            }
            let wv = prop(t, "wallet");
            let bnb = p_or_zero_val(t, "bnb");
            if is_buy(t) {
                if prop(t, "viaRouter").js_truthy() {
                    router_buy_bnb60 = js_add(&router_buy_bnb60, &bnb);
                }
                if wv.js_truthy() && !is_router_wallet(&wv) {
                    let k = js_key(&wv);
                    let e = js_or_zero(&buy_by.get(&k).cloned().unwrap_or_else(jz));
                    buy_by.insert(k, js_add(&e, &bnb));
                }
            } else if wv.js_truthy() && !is_router_wallet(&wv) {
                let k = js_key(&wv);
                let e = js_or_zero(&sell_by.get(&k).cloned().unwrap_or_else(jz));
                sell_by.insert(k, js_add(&e, &bnb));
            }
        }
        let max_of = |m: &IndexMap<String, JsVal>| -> Option<f64> {
            if m.is_empty() {
                None
            } else {
                let vals: Vec<f64> = m.values().map(to_num).collect();
                Some(js_max_slice(&vals))
            }
        };
        let mb = max_of(&buy_by);
        let ms = max_of(&sell_by);
        if win60_buy_r > 0.0 {
            if let Some(m) = mb {
                top1_buy_pct60 = Some(to_fixed_num((m / win60_buy_r) * 100.0, 1));
            }
            router_buy_pct60 = Some(to_fixed_num(
                (to_num(&router_buy_bnb60) / win60_buy_r) * 100.0,
                1,
            ));
        }
        if win60_sell_r > 0.0 {
            if let Some(m) = ms {
                top1_sell_pct60 = Some(to_fixed_num((m / win60_sell_r) * 100.0, 1));
            }
        }
    }

    // ── 节奏趋势：近 120s 对半两段 ──
    let mut half_tpm_early: Option<f64> = None;
    let mut half_tpm_late: Option<f64> = None;
    let mut rate_trend: Option<&'static str> = None;
    {
        let mut n_e = 0.0f64;
        let mut n_l = 0.0f64;
        let te = t_end_opt.unwrap_or(0.0);
        for t in ticks.iter() {
            if !bp_in_win(t, &t_end_js, 120.0) {
                continue;
            }
            if dt_num(t) > te - 60.0 {
                n_l += 1.0;
            } else {
                n_e += 1.0;
            }
        }
        if n_e > 0.0 || n_l > 0.0 {
            half_tpm_early = Some(n_e);
            half_tpm_late = Some(n_l);
            rate_trend = Some(if n_e == 0.0 {
                "up"
            } else {
                let r = n_l / n_e;
                if r > 1.2 {
                    "up"
                } else if r < 0.8 {
                    "down"
                } else {
                    "flat"
                }
            });
        }
    }

    let burst5_in120: Option<JsVal> = {
        let mut wave: Vec<&JsVal> = ticks
            .iter()
            .filter(|t| bp_in_win(t, &t_end_js, 120.0))
            .collect();
        v8_sort_by(&mut wave, |a, b| {
            let d = dt_num(a) - dt_num(b);
            if d.is_nan() || d == 0.0 {
                std::cmp::Ordering::Equal
            } else if d < 0.0 {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            }
        });
        if wave.len() >= 2 {
            let mut j = 0usize;
            let mut cur_n = 0.0f64;
            let mut cur_buy = jz();
            let mut best_n = 0.0f64;
            let mut best_buy = jz();
            let mut best_wallet_n = 0.0f64;
            let mut cur_wallets: HashMap<String, f64> = HashMap::new();
            for i in 0..wave.len() {
                let t = wave[i];
                cur_n += 1.0;
                if is_buy(t) {
                    cur_buy = js_add(&cur_buy, &p_or_zero_val(t, "bnb"));
                }
                let wv = prop(t, "wallet");
                if wv.js_truthy() {
                    let k = js_key(&wv);
                    let e = cur_wallets.get(&k).copied().unwrap_or(0.0);
                    cur_wallets.insert(k, e + 1.0);
                }
                while j < wave.len() && dt_num(t) - dt_num(wave[j]) > BP_BURST_SEC {
                    let u = wave[j];
                    cur_n -= 1.0;
                    if is_buy(u) {
                        cur_buy = jn(to_num(&cur_buy) - to_num(&p_or_zero_val(u, "bnb")));
                    }
                    let uv = prop(u, "wallet");
                    if uv.js_truthy() {
                        let k = js_key(&uv);
                        let n = cur_wallets.get(&k).copied().unwrap_or(1.0) - 1.0;
                        if n <= 0.0 {
                            cur_wallets.remove(&k);
                        } else {
                            cur_wallets.insert(k, n);
                        }
                    }
                    j += 1;
                }
                if cur_n > best_n {
                    best_n = cur_n;
                    best_buy = cur_buy.clone();
                    best_wallet_n = cur_wallets.len() as f64;
                }
            }
            Some(JsVal::object_pairs([
                ("n", nv(best_n)),
                ("buyBnb", nv(tf(&best_buy, 4, "bestBuy")?)),
                ("wallets", nv(best_wallet_n)),
            ]))
        } else {
            None
        }
    };

    let bundled_block: Option<JsVal> = {
        struct BundledEntry {
            block: JsVal,
            n: f64,
            buy_bnb: JsVal,
            wallets: HashSet<String>,
            dt: JsVal,
        }
        let mut bb: IndexMap<String, BundledEntry> = IndexMap::new();
        for t in ticks.iter() {
            if !is_buy(t) || block_nullish(t) {
                continue;
            }
            if !wallet_truthy(t) {
                continue;
            }
            let wv = prop(t, "wallet");
            if is_router_wallet(&wv) {
                continue;
            }
            let blk = prop(t, "block");
            let k = js_key(&blk);
            if !bb.contains_key(&k) {
                bb.insert(
                    k.clone(),
                    BundledEntry {
                        block: blk,
                        n: 0.0,
                        buy_bnb: jz(),
                        wallets: HashSet::new(),
                        dt: prop(t, "dt"),
                    },
                );
            }
            if let Some(e) = bb.get_mut(&k) {
                e.n += 1.0;
                e.buy_bnb = js_add(&e.buy_bnb, &p_or_zero_val(t, "bnb"));
                e.wallets.insert(js_key(&wv));
            }
        }
        let mut best: Option<&BundledEntry> = None;
        for e in bb.values() {
            let take = match best {
                None => true,
                Some(b) => js_gt(&e.buy_bnb, &b.buy_bnb),
            };
            if take {
                best = Some(e);
            }
        }
        match best {
            None => None,
            Some(b) => Some(JsVal::object_pairs([
                ("block", b.block.clone()),
                ("n", nv(b.n)),
                ("buyBnb", nv(tf(&b.buy_bnb, 4, "best.buyBnb")?)),
                ("wallets", nv(b.wallets.len() as f64)),
                ("dt", b.dt.clone()),
            ])),
        }
    };

    // ── 3.2.6 塞单簇 ──
    let mut exact_equal_block_max_wallets = 0.0f64;
    let mut exact_equal_block_clusters: Vec<JsVal> = Vec::new();
    {
        let mut blocks: IndexMap<String, Vec<&JsVal>> = IndexMap::new();
        for t in ticks.iter() {
            if !is_buy(t) || block_nullish(t) {
                continue;
            }
            let wv = prop(t, "wallet");
            if wv.is_nullish() {
                continue;
            }
            let blk = prop(t, "block");
            let k = js_key(&blk);
            blocks.entry(k).or_default().push(t);
        }
        struct Cluster {
            block: JsVal,
            amt: f64,
            wallets: f64,
            n: f64,
            sum_bnb: JsVal,
            first_dt: JsVal,
        }
        let mut clusters: Vec<Cluster> = Vec::new();
        for a in blocks.values() {
            let mut buckets: IndexMap<String, Vec<&JsVal>> = IndexMap::new();
            for t in a.iter() {
                let bnb = p_or_zero_val(t, "bnb");
                if js_lt(&bnb, &jn(BP_STUFF_DUST_BNB)) {
                    continue;
                }
                let k = to_fixed_str(to_num(&prop(t, "bnb")), 4);
                buckets.entry(k).or_default().push(t);
            }
            for (k, rows) in buckets.iter() {
                let mut ws: HashSet<String> = HashSet::new();
                for t in rows.iter() {
                    ws.insert(js_key(&prop(t, "wallet")));
                }
                if ws.len() < 2 {
                    continue;
                }
                let mut sum_bnb = jz();
                for t in rows.iter() {
                    sum_bnb = js_add(&sum_bnb, &p_or_zero_val(t, "bnb"));
                }
                let amt = JsVal::String(k.clone()).js_to_number();
                clusters.push(Cluster {
                    block: prop(rows[0], "block"),
                    amt,
                    wallets: ws.len() as f64,
                    n: rows.len() as f64,
                    sum_bnb,
                    first_dt: prop(rows[0], "dt"),
                });
            }
        }
        if !clusters.is_empty() {
            v8_sort_by(&mut clusters, |x, y| compare_desc_f64(to_num(&x.sum_bnb), to_num(&y.sum_bnb)));
            let mut mx = 0.0f64;
            for c in clusters.iter() {
                mx = js_max_slice(&[mx, c.wallets]);
            }
            exact_equal_block_max_wallets = mx;
            for c in clusters.iter().take(3) {
                exact_equal_block_clusters.push(JsVal::object_pairs([
                    ("block", c.block.clone()),
                    ("amt", nv(c.amt)),
                    ("wallets", nv(c.wallets)),
                    ("n", nv(c.n)),
                    ("sumBnb", c.sum_bnb.clone()),
                    ("firstDt", c.first_dt.clone()),
                ]));
            }
        }
    }

    // ── 3.2.7 恶意砸块 ──
    let dump_block: Option<JsVal>;
    let dump2_block: Option<JsVal>;
    {
        struct DumpBlockAgg {
            first_dt: JsVal,
            end_dt: JsVal,
            first_px: Option<f64>,
            last_px: Option<f64>,
            sells: IndexMap<String, JsVal>,
            sell_bnb: JsVal,
            block_val: JsVal,
        }
        let mut blocks: IndexMap<String, DumpBlockAgg> = IndexMap::new();
        for t in ticks.iter() {
            if block_nullish(t) {
                continue;
            }
            let blk = prop(t, "block");
            let k = js_key(&blk);
            if !blocks.contains_key(&k) {
                blocks.insert(
                    k.clone(),
                    DumpBlockAgg {
                        first_dt: prop(t, "dt"),
                        end_dt: prop(t, "dt"),
                        first_px: None,
                        last_px: None,
                        sells: IndexMap::new(),
                        sell_bnb: jz(),
                        block_val: blk,
                    },
                );
            }
            if let Some(e) = blocks.get_mut(&k) {
                match prop(t, "priceBnb") {
                    JsVal::Number(p) if p > 0.0 => {
                        if e.first_px.is_none() {
                            e.first_px = Some(p);
                        }
                        e.last_px = Some(p);
                    }
                    _ => {}
                }
                e.end_dt = prop(t, "dt");
                if !is_buy(t) {
                    let bnb = p_or_zero_val(t, "bnb");
                    e.sell_bnb = js_add(&e.sell_bnb, &bnb);
                    let wv = prop(t, "wallet");
                    if wv.js_truthy() && !is_router_wallet(&wv) {
                        let wk = js_key(&wv);
                        let cur = js_or_zero(&e.sells.get(&wk).cloned().unwrap_or_else(jz));
                        e.sells.insert(wk, js_add(&cur, &bnb));
                    }
                }
            }
        }
        let drop_of = |a: Option<f64>, b: Option<f64>| -> Option<f64> {
            match (a, b) {
                (Some(x), Some(y)) if !(x == 0.0 || x.is_nan()) && !(y == 0.0 || y.is_nan()) => {
                    Some(to_fixed_num((y / x - 1.0) * 100.0, 2))
                }
                _ => None,
            }
        };
        let mut block_wallet_sold: HashSet<String> = HashSet::new();
        for t in ticks.iter() {
            if is_buy(t) || block_nullish(t) {
                continue;
            }
            let wv = prop(t, "wallet");
            if wv.is_nullish() {
                continue;
            }
            let blk = prop(t, "block");
            let key = format!(
                "{}\u{0000}{}",
                blk.js_to_string(),
                wv.js_to_string()
            );
            block_wallet_sold.insert(key);
        }
        let follow_obs = |end_dt: &JsVal, sell_bnb: &JsVal| -> Result<
            (Option<f64>, Option<f64>, Option<f64>),
            JsThrowError,
        > {
            if t_end_opt.is_none() || end_dt.is_nullish() {
                return Ok((None, None, None));
            }
            let te = t_end_opt.unwrap_or(0.0);
            let end_num = end_dt.js_to_number();
            let mut buy = jz();
            for t in ticks.iter() {
                if !is_buy(t) || dt_nullish(t) {
                    continue;
                }
                let blk = prop(t, "block");
                let wv = prop(t, "wallet");
                if !blk.is_nullish() && !wv.is_nullish() {
                    let key = format!(
                        "{}\u{0000}{}",
                        blk.js_to_string(),
                        wv.js_to_string()
                    );
                    if block_wallet_sold.contains(&key) {
                        continue;
                    }
                }
                let dv = dt_num(t);
                if dv > end_num && dv <= end_num + BP_DUMP_FOLLOW_SEC {
                    buy = js_add(&buy, &p_or_zero_val(t, "bnb"));
                }
            }
            let ratio = if te - end_num >= BP_DUMP_FOLLOW_MIN_OBS_SEC
                && js_gt(sell_bnb, &jn(0.0))
            {
                Some(to_fixed_num(to_num(&buy) / to_num(sell_bnb), 3))
            } else {
                None
            };
            Ok((
                Some(tf(&buy, 4, "buy")?),
                ratio,
                Some(to_fixed_num(te - end_num, 1)),
            ))
        };
        let mk_dump = |block_val: JsVal,
                       block2: JsVal,
                       sell_bnb: &JsVal,
                       drop_pct: Option<f64>,
                       sells: &IndexMap<String, JsVal>,
                       first_dt: JsVal,
                       end_dt: JsVal|
         -> Result<JsVal, JsThrowError> {
            let (fo_buy, fo_ratio, fo_sec) = follow_obs(&end_dt, sell_bnb)?;
            let top_seller_pct = if js_gt(sell_bnb, &jn(0.0)) {
                let vals: Vec<f64> = sells.values().map(to_num).collect();
                let mx = js_max_zero(&vals);
                Some(to_fixed_num((mx / to_num(sell_bnb)) * 100.0, 1))
            } else {
                None
            };
            Ok(JsVal::object_pairs([
                ("block", block_val),
                ("block2", block2),
                ("sellBnb", nv(tf(sell_bnb, 4, "sellBnb")?)),
                ("dropPct", ov(drop_pct)),
                ("sellers", nv(sells.len() as f64)),
                ("topSellerPct", ov(top_seller_pct)),
                ("dt", first_dt),
                ("endDt", end_dt),
                ("followBuyRatio", ov(fo_ratio)),
                ("followBuyBnb", ov(fo_buy)),
                ("secToAnchor", ov(fo_sec)),
            ]))
        };
        let dump_stale = |end_dt: &JsVal| -> bool {
            if t_end_opt.is_none() || end_dt.is_nullish() {
                return false;
            }
            let te = t_end_opt.unwrap_or(0.0);
            let end_num = end_dt.js_to_number();
            (te - end_num) >= BP_DUMP_MAX_SEC_TO_ANCHOR
        };
        let mut best1: Option<JsVal> = None;
        let mut best1_bnb = jn(-1.0);
        for (k, e) in blocks.iter() {
            let d = drop_of(e.first_px, e.last_px);
            let d_ok = match d {
                Some(x) => !(x > -BP_DUMP_MIN_DROP_PCT),
                None => false,
            };
            if !d_ok {
                continue;
            }
            if js_lt(&e.sell_bnb, &jn(BP_DUMP_MIN_SELL_BNB)) {
                continue;
            }
            if dump_stale(&e.end_dt) {
                continue;
            }
            if js_gt(&e.sell_bnb, &best1_bnb) {
                best1_bnb = e.sell_bnb.clone();
                let _ = k;
                best1 = Some(mk_dump(
                    e.block_val.clone(),
                    JsVal::Null,
                    &e.sell_bnb,
                    d,
                    &e.sells,
                    e.first_dt.clone(),
                    e.end_dt.clone(),
                )?);
            }
        }
        let dump_block_v = best1;
        let mut best2: Option<JsVal> = None;
        let mut best2_bnb = jn(-1.0);
        for (_k, e1) in blocks.iter() {
            let next_block_val = match &e1.block_val {
                JsVal::Number(n) => JsVal::Number(n + 1.0),
                _ => {
                    let n = e1.block_val.js_to_number();
                    JsVal::Number(n + 1.0)
                }
            };
            let next_key = js_key(&next_block_val);
            let e2 = match blocks.get(&next_key) {
                Some(v) => v,
                None => continue,
            };
            let sell_bnb = js_add(&e1.sell_bnb, &e2.sell_bnb);
            let d = drop_of(e1.first_px, e2.last_px);
            let d_ok = match d {
                Some(x) => !(x > -BP_DUMP_MIN_DROP_PCT),
                None => false,
            };
            if !d_ok {
                continue;
            }
            if js_lt(&sell_bnb, &jn(BP_DUMP_MIN_SELL_BNB)) {
                continue;
            }
            if dump_stale(&e2.end_dt) {
                continue;
            }
            if js_gt(&sell_bnb, &best2_bnb) {
                best2_bnb = sell_bnb.clone();
                let mut merged: IndexMap<String, JsVal> = e1.sells.clone();
                for (w, v) in e2.sells.iter() {
                    let cur = js_or_zero(&merged.get(w).cloned().unwrap_or_else(jz));
                    merged.insert(w.clone(), js_add(&cur, v));
                }
                best2 = Some(mk_dump(
                    e1.block_val.clone(),
                    next_block_val,
                    &sell_bnb,
                    d,
                    &merged,
                    e1.first_dt.clone(),
                    e2.end_dt.clone(),
                )?);
            }
        }
        let dump2_block_v = best2;
        dump_block = dump_block_v;
        dump2_block = dump2_block_v;
    }

    // ── 3.2.8 phaseSplit ──
    let phase_split: Option<JsVal> = {
        let mut out: Option<JsVal> = None;
        if ticks.len() >= 4 {
            let mut first_sell_idx: Option<usize> = None;
            for (i, t) in ticks.iter().enumerate() {
                if !is_buy(t) && js_gte(&p_or_zero_val(t, "bnb"), &jn(BP_PHASE_SELL_DUST_BNB)) {
                    first_sell_idx = Some(i);
                    break;
                }
            }
            if let Some(fsi) = first_sell_idx {
                let first_sell = &ticks[fsi];
                let mut pre_buy_bnb = jz();
                let mut pre_buy_n = 0.0f64;
                let mut pre_dust_buy_n = 0.0f64;
                let mut pre_dust_sell_n = 0.0f64;
                let mut post_buy_bnb = jz();
                let mut post_buy_n = 0.0f64;
                let mut post_sell_bnb = jz();
                let mut post_sell_n = 0.0f64;
                for (i, t) in ticks.iter().enumerate() {
                    let bnb = p_or_zero_val(t, "bnb");
                    if is_buy(t) {
                        if js_gte(&bnb, &jn(BP_PHASE_BUY_DUST_BNB)) {
                            if i < fsi {
                                pre_buy_bnb = js_add(&pre_buy_bnb, &bnb);
                                pre_buy_n += 1.0;
                            } else {
                                post_buy_bnb = js_add(&post_buy_bnb, &bnb);
                                post_buy_n += 1.0;
                            }
                        } else if i < fsi {
                            pre_dust_buy_n += 1.0;
                        }
                    } else if i >= fsi {
                        post_sell_bnb = js_add(&post_sell_bnb, &bnb);
                        post_sell_n += 1.0;
                    } else {
                        pre_dust_sell_n += 1.0;
                    }
                }
                struct PbbEntry {
                    block: JsVal,
                    n: f64,
                    buy_bnb: JsVal,
                }
                let mut pbb: IndexMap<String, PbbEntry> = IndexMap::new();
                for t in ticks.iter().skip(fsi) {
                    if !is_buy(t) || block_nullish(t) {
                        continue;
                    }
                    if !wallet_truthy(t) {
                        continue;
                    }
                    let wv = prop(t, "wallet");
                    if is_router_wallet(&wv) {
                        continue;
                    }
                    let blk = prop(t, "block");
                    let k = js_key(&blk);
                    if !pbb.contains_key(&k) {
                        pbb.insert(
                            k.clone(),
                            PbbEntry {
                                block: blk,
                                n: 0.0,
                                buy_bnb: jz(),
                            },
                        );
                    }
                    if let Some(e) = pbb.get_mut(&k) {
                        e.n += 1.0;
                        e.buy_bnb = js_add(&e.buy_bnb, &p_or_zero_val(t, "bnb"));
                    }
                }
                let mut post_bundled: Option<JsVal> = None;
                let mut post_bundled_bnb_r: Option<f64> = None;
                for e in pbb.values() {
                    if e.n < 2.0 {
                        continue;
                    }
                    let take = match post_bundled_bnb_r {
                        None => true,
                        Some(cur) => js_gt(&e.buy_bnb, &jn(cur)),
                    };
                    if take {
                        let rounded = tf(&e.buy_bnb, 4, "e.buyBnb")?;
                        post_bundled_bnb_r = Some(rounded);
                        post_bundled = Some(JsVal::object_pairs([
                            ("block", e.block.clone()),
                            ("n", nv(e.n)),
                            ("buyBnb", nv(rounded)),
                        ]));
                    }
                }
                let total_sub_buy = js_add(&pre_buy_bnb, &post_buy_bnb);
                let sec_since_first_sell = match (t_end_js.clone(), prop(first_sell, "dt")) {
                    (JsVal::Number(te), d) if !d.is_nullish() => Some(te - d.js_to_number()),
                    _ => None,
                };
                let pre_buy_share_pct = if js_gt(&total_sub_buy, &jn(0.0)) {
                    Some(to_fixed_num(
                        (to_num(&pre_buy_bnb) / to_num(&total_sub_buy)) * 100.0,
                        1,
                    ))
                } else {
                    None
                };
                out = Some(JsVal::object_pairs([
                    ("firstSellDt", prop(first_sell, "dt")),
                    ("secSinceFirstSell", ov(sec_since_first_sell)),
                    ("preBuyBnb", nv(tf(&pre_buy_bnb, 4, "preBuyBnb")?)),
                    ("preBuyN", nv(pre_buy_n)),
                    ("preDustBuyN", nv(pre_dust_buy_n)),
                    ("preDustSellN", nv(pre_dust_sell_n)),
                    ("preBuySharePct", ov(pre_buy_share_pct)),
                    ("postBuyBnb", nv(tf(&post_buy_bnb, 4, "postBuyBnb")?)),
                    ("postBuyN", nv(post_buy_n)),
                    ("postSellBnb", nv(tf(&post_sell_bnb, 4, "postSellBnb")?)),
                    ("postSellN", nv(post_sell_n)),
                    (
                        "postBundledBlock",
                        match post_bundled {
                            Some(v) => v,
                            None => JsVal::Null,
                        },
                    ),
                ]));
            }
        }
        out
    };

    // ── 3.2.9 卖压族 ──
    fn add_tok_net(prev: &JsVal, t: &JsVal) -> JsVal {
        let base = if prev.js_truthy() { prev.clone() } else { jz() };
        let tok = p_or_zero_val(t, "tok");
        if is_buy(t) {
            js_add(&base, &tok)
        } else {
            js_add(&base, &jn(-to_num(&tok)))
        }
    }
    let tok_missing = ticks
        .iter()
        .any(|t| prop(t, "tok").is_nullish());
    let mut big_holder_sell_bnb60: Option<f64> = None;
    let mut exit_seller_count60: Option<f64> = None;
    let mut big_holder_seller_min_buy_ratio60: Option<f64> = None;
    if !tok_missing {
        let mut net_tok: IndexMap<String, JsVal> = IndexMap::new();
        for t in ticks.iter() {
            if !wallet_truthy(t) {
                continue;
            }
            let wv = prop(t, "wallet");
            if is_router_wallet(&wv) {
                continue;
            }
            let k = js_key(&wv);
            let prev = net_tok.get(&k).cloned().unwrap_or_else(jz);
            net_tok.insert(k, add_tok_net(&prev, t));
        }
        let mut pos_sorted: Vec<(String, JsVal)> = net_tok
            .iter()
            .filter(|(_, v)| js_gt(v, &jn(0.0)))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        v8_sort_by(&mut pos_sorted, |a, b| compare_desc_f64(to_num(&a.1), to_num(&b.1)));
        if !pos_sorted.is_empty() {
            let top_set: HashSet<String> = pos_sorted
                .iter()
                .take(BP_TOP_HOLDER_N as usize)
                .map(|(w, _)| w.clone())
                .collect();
            let mut s = jz();
            for t in ticks.iter() {
                if is_buy(t) || !bp_in_win(t, &t_end_js, 60.0) {
                    continue;
                }
                let wv = prop(t, "wallet");
                if wv.js_truthy() && top_set.contains(&js_key(&wv)) {
                    s = js_add(&s, &p_or_zero_val(t, "bnb"));
                }
            }
            big_holder_sell_bnb60 = Some(tf(&s, 4, "s")?);
            let mut wb: IndexMap<String, JsVal> = IndexMap::new();
            let mut ws: IndexMap<String, JsVal> = IndexMap::new();
            for t in ticks.iter() {
                if !bp_in_win(t, &t_end_js, 60.0) {
                    continue;
                }
                let wv = prop(t, "wallet");
                if !wv.js_truthy() {
                    continue;
                }
                let k = js_key(&wv);
                if !top_set.contains(&k) {
                    continue;
                }
                let map = if is_buy(t) { &mut wb } else { &mut ws };
                let cur = map.get(&k).cloned().unwrap_or_else(jz);
                let base = if cur.js_truthy() { cur } else { jz() };
                map.insert(k, js_add(&base, &p_or_zero_val(t, "bnb")));
            }
            let mut min_ratio: Option<f64> = None;
            for (w, sv) in ws.iter() {
                if js_lte(sv, &jn(BP_TURNOVER_SELL_DUST_BNB)) {
                    continue;
                }
                let bv = wb.get(w).cloned().unwrap_or_else(jz);
                let bv_n = if bv.js_truthy() { to_num(&bv) } else { 0.0 };
                let r = if js_gt(sv, &jn(0.0)) {
                    bv_n / to_num(sv)
                } else {
                    0.0
                };
                match min_ratio {
                    None => min_ratio = Some(r),
                    Some(cur) => {
                        if r < cur {
                            min_ratio = Some(r);
                        }
                    }
                }
            }
            big_holder_seller_min_buy_ratio60 = min_ratio.map(|r| to_fixed_num(r, 4));
        }
        let mut exited: HashSet<String> = HashSet::new();
        for t in ticks.iter() {
            if is_buy(t) || !bp_in_win(t, &t_end_js, 60.0) {
                continue;
            }
            if !wallet_truthy(t) {
                continue;
            }
            let wv = prop(t, "wallet");
            if is_router_wallet(&wv) {
                continue;
            }
            let k = js_key(&wv);
            let net = net_tok.get(&k).cloned().unwrap_or_else(jz);
            let net = if net.js_truthy() { net } else { jz() };
            if js_lte(&net, &jn(0.0)) {
                exited.insert(k);
            }
        }
        exit_seller_count60 = Some(exited.len() as f64);
    }

    // ── 3.2.10 市值位置族 ──
    let supply: Option<f64> = if prop(snapshot, "tokenMeta").js_truthy() {
        let ts = prop(&prop(snapshot, "tokenMeta"), "totalSupply");
        let n = ts.js_to_number();
        if n > 0.0 {
            Some(n)
        } else {
            None
        }
    } else {
        None
    };
    let mut mcap_bnb: Option<f64> = None;
    let mut mcap_peak_bnb: Option<f64> = None;
    let mut mcap_from_peak_pct: Option<f64> = None;
    if let (Some(ath), Some(last), Some(sup)) = (arc_ath, arc_last, supply) {
        if last > 0.0 && ath > 0.0 {
            mcap_bnb = Some(to_fixed_num(last * sup, 2));
            mcap_peak_bnb = Some(to_fixed_num(ath * sup, 2));
            mcap_from_peak_pct = Some(to_fixed_num((1.0 - last / ath) * 100.0, 2));
        }
    }

    // ── 3.2.11 holder 流向族 ──
    let mut holders_now: Option<f64> = None;
    let mut holders_delta60: Option<f64> = None;
    if !tok_missing {
        let holders_at = |until_dt: Option<f64>| -> f64 {
            let mut net: IndexMap<String, JsVal> = IndexMap::new();
            for t in ticks.iter() {
                if let Some(u) = until_dt {
                    if dt_nullish(t) {
                        continue;
                    }
                    if dt_num(t) > u {
                        continue;
                    }
                }
                if !wallet_truthy(t) {
                    continue;
                }
                let wv = prop(t, "wallet");
                if is_router_wallet(&wv) {
                    continue;
                }
                let k = js_key(&wv);
                let prev = net.get(&k).cloned().unwrap_or_else(jz);
                net.insert(k, add_tok_net(&prev, t));
            }
            let mut n = 0.0f64;
            for v in net.values() {
                if js_gt(v, &jn(0.0)) {
                    n += 1.0;
                }
            }
            n
        };
        let hn = holders_at(None);
        holders_now = Some(hn);
        if let Some(te) = t_end_opt {
            holders_delta60 = Some(hn - holders_at(Some(te - 60.0)));
        }
    }

    // ── 3.2.12 发行价位置族 ──
    let mut launch_price_bnb: Option<JsVal> = None;
    let mut current_vs_launch_pct: Option<f64> = None;
    let mut launch_covered: Option<bool> = None;
    let mut ath_vs_launch_pct: Option<f64> = None;
    let mut min_vs_launch_pct: Option<f64> = None;
    let mut cur_vs_min_gap_pct: Option<f64> = None;
    let mut launch_min_vs_floor_pct: Option<f64> = None;
    let mut famous_entry_launch_bnb: Option<JsVal> = None;
    if !rel.is_empty() {
        let first_dt: Option<f64> = if dts.is_empty() {
            None
        } else {
            Some(js_min_slice(&dts))
        };
        let lc = match (t_end_opt, first_dt) {
            (Some(_), Some(fd)) => Some(fd <= BP_LAUNCH_COVER_TOL),
            _ => Some(false),
        };
        launch_covered = lc;
        let quote_present = ticks.iter().any(|t| prop(t, "quote").js_truthy());
        let token_meta_v = prop(snapshot, "tokenMeta");
        let per_token_p0: Option<JsVal> = if token_meta_v.js_truthy() {
            let v = prop(&token_meta_v, "launchPriceBnb");
            if js_gt(&v, &jn(0.0)) {
                Some(v)
            } else {
                None
            }
        } else {
            None
        };
        let const_launch: JsVal = match per_token_p0 {
            Some(v) => v,
            None => {
                let platform = if token_meta_v.js_truthy() {
                    prop(&token_meta_v, "platform")
                } else {
                    JsVal::Null
                };
                let _ = quote_present;
                match platform {
                    JsVal::String(ref s) if s == "fourmeme" => {
                        jn(4496173469e-18)
                    }
                    JsVal::String(ref s) if s == "flap" => {
                        jn(6.14 / (107036752.0 + 1e9))
                    }
                    _ => JsVal::Null,
                }
            }
        };
        let rel0_price = prop(rel[0], "priceBnb");
        if lc == Some(true) && js_gt(&rel0_price, &jn(0.0)) {
            famous_entry_launch_bnb = Some(rel0_price.clone());
        } else if !matches!(const_launch, JsVal::Null) {
            famous_entry_launch_bnb = Some(const_launch.clone());
        }
        let floor_launch_js = |const_bnb: &JsVal, min_rel: &JsVal| -> JsVal {
            if matches!(const_bnb, JsVal::Null) || !js_gt(const_bnb, &jn(0.0)) {
                return JsVal::Null;
            }
            if !min_rel.is_nullish()
                && js_gt(min_rel, &jn(0.0))
                && js_lt(min_rel, const_bnb)
            {
                return min_rel.clone();
            }
            const_bnb.clone()
        };
        let mut launch_anchor: Option<JsVal> = None;
        if !matches!(const_launch, JsVal::Null) {
            let mut min_rel = jz();
            for t in rel.iter() {
                let p = prop(t, "priceBnb");
                if js_gt(&p, &jn(0.0)) && (matches!(min_rel, JsVal::Number(n) if n == 0.0) || js_lt(&p, &min_rel)) {
                    min_rel = p;
                }
            }
            launch_anchor = Some(floor_launch_js(&const_launch, &min_rel));
            let mut first_buy_rel = jz();
            for t in ticks.iter() {
                if is_buy(t) && !prop(t, "outlier").js_truthy() {
                    let p = prop(t, "priceBnb");
                    if js_gt(&p, &jn(0.0)) {
                        first_buy_rel = p;
                        break;
                    }
                }
            }
            let floor_anchor = floor_launch_js(&const_launch, &first_buy_rel);
            if js_gt(&floor_anchor, &jn(0.0)) && js_gt(&min_rel, &jn(0.0)) {
                launch_min_vs_floor_pct = Some(to_fixed_num(
                    100.0 * (to_num(&min_rel) / to_num(&floor_anchor) - 1.0),
                    2,
                ));
            }
        } else if lc == Some(true) && js_gt(&rel0_price, &jn(0.0)) {
            launch_anchor = Some(jn(tf(&rel0_price, 10, "rel[0].priceBnb")?));
        }
        if let Some(la) = launch_anchor {
            if let (Some(last), Some(_ath)) = (arc_last, arc_ath) {
                if last > 0.0 {
                    launch_price_bnb = Some(la.clone());
                    current_vs_launch_pct = Some(to_fixed_num(
                        ((last / to_num(&la)) - 1.0) * 100.0,
                        1,
                    ));
                    let ath = arc_ath.unwrap_or(0.0);
                    if ath > 0.0 {
                        ath_vs_launch_pct = Some(to_fixed_num(
                            ((ath / to_num(&la)) - 1.0) * 100.0,
                            1,
                        ));
                    }
                    let exit_threshold = to_num(&la) * 1.1;
                    let mut exit_idx: Option<usize> = None;
                    for (i, t) in rel.iter().enumerate() {
                        if js_gt(&prop(t, "priceBnb"), &jn(exit_threshold)) {
                            exit_idx = Some(i);
                            break;
                        }
                    }
                    if let Some(ei) = exit_idx {
                        if ei < rel.len() - 1 {
                            let mut min_rel = prop(rel[ei], "priceBnb");
                            for i in (ei + 1)..rel.len() {
                                let p = prop(rel[i], "priceBnb");
                                if js_lt(&p, &min_rel) {
                                    min_rel = p;
                                }
                            }
                            if js_gt(&min_rel, &jn(0.0)) {
                                min_vs_launch_pct = Some(to_fixed_num(
                                    ((to_num(&min_rel) / to_num(&la)) - 1.0) * 100.0,
                                    1,
                                ));
                            }
                        }
                    }
                    if let Some(mvs) = min_vs_launch_pct {
                        if let Some(cvs) = current_vs_launch_pct {
                            cur_vs_min_gap_pct = Some(to_fixed_num(cvs - mvs, 1));
                        }
                    }
                }
            }
        }
    }

    // ── 3.2.13 锚前尾段与活跃度 ──
    let mut near_tail5_tick_n: Option<f64> = None;
    let mut near_tail5_buy_n: Option<f64> = None;
    let mut near_tail5_buy_bnb: Option<f64> = None;
    let mut near_tail5_buy_share_pct: Option<f64> = None;
    let mut near_tail7_buy_n: Option<f64> = None;
    if !matches!(t_end_js, JsVal::Null) {
        let mut tn7 = 0.0f64;
        for t in ticks.iter() {
            if !bp_in_win(t, &t_end_js, 7.0) {
                continue;
            }
            if is_buy(t) {
                tn7 += 1.0;
            }
        }
        near_tail7_buy_n = Some(tn7);
        let mut tn5 = 0.0f64;
        let mut bn5 = 0.0f64;
        let mut bb5 = jz();
        for t in ticks.iter() {
            if !bp_in_win(t, &t_end_js, BP_TAIL_SEC) {
                continue;
            }
            tn5 += 1.0;
            if is_buy(t) {
                bn5 += 1.0;
                bb5 = js_add(&bb5, &p_or_zero_val(t, "bnb"));
            }
        }
        near_tail5_tick_n = Some(tn5);
        near_tail5_buy_n = Some(bn5);
        near_tail5_buy_bnb = Some(tf(&bb5, 4, "bb5")?);
        let mut win_buy_bnb = jz();
        for t in ticks.iter() {
            if is_buy(t) {
                win_buy_bnb = js_add(&win_buy_bnb, &p_or_zero_val(t, "bnb"));
            }
        }
        near_tail5_buy_share_pct = Some(if js_gt(&win_buy_bnb, &jn(0.0)) {
            to_fixed_num((to_num(&bb5) / to_num(&win_buy_bnb)) * 100.0, 1)
        } else {
            0.0
        });
    }
    let mut near_tail10_buy_n: Option<f64> = None;
    let mut near_tail10_buy_bnb: Option<f64> = None;
    let mut near_tail10_sell_bnb: Option<f64> = None;
    if !matches!(t_end_js, JsVal::Null) {
        let mut bn10 = 0.0f64;
        let mut bb10 = jz();
        let mut sb10 = jz();
        for t in ticks.iter() {
            if !bp_in_win(t, &t_end_js, 10.0) {
                continue;
            }
            if is_buy(t) {
                bn10 += 1.0;
                bb10 = js_add(&bb10, &p_or_zero_val(t, "bnb"));
            } else {
                sb10 = js_add(&sb10, &p_or_zero_val(t, "bnb"));
            }
        }
        near_tail10_buy_n = Some(bn10);
        near_tail10_buy_bnb = Some(tf(&bb10, 4, "bb10")?);
        near_tail10_sell_bnb = Some(tf(&sb10, 4, "sb10")?);
    }
    let activity = JsVal::object_pairs([
        ("spanSec", prop_or_null(&cd, "spanSec")),
        ("tickCount", prop_or_null(&cd, "tickCount")),
        ("idlePct", prop_or_null(&cd, "idlePct")),
        ("buyMedianBnb", prop_or_null(&cd, "buyMedianBnb")),
        ("throughputBnbPerMin", prop_or_null(&cd, "throughputBnbPerMin")),
        ("maxDrawdownPct", prop_or_null(&cd, "maxDrawdownPct")),
        ("nearSegTickN", prop_or_null(&cd, "nearSegTickN")),
        ("nearSegTicksPerMin", prop_or_null(&cd, "nearSegTicksPerMin")),
        ("nearSegBuyMedianBnb", prop_or_null(&cd, "nearSegBuyMedianBnb")),
        ("nearSegBnbPerMin", prop_or_null(&cd, "nearSegBnbPerMin")),
        ("nearSegMaxGapSec", prop_or_null(&cd, "nearSegMaxGapSec")),
        ("nearSegBuyN", prop_or_null(&cd, "nearSegBuyN")),
        ("nearSegSellN", prop_or_null(&cd, "nearSegSellN")),
        ("nearTail10TickN", prop_or_null(&cd, "nearTail10TickN")),
        ("nearTail10BnbPerMin", prop_or_null(&cd, "nearTail10BnbPerMin")),
        ("nearPre20BnbPerMin", prop_or_null(&cd, "nearPre20BnbPerMin")),
        ("nearTail10SellWallets", prop_or_null(&cd, "nearTail10SellWallets")),
        (
            "actWeightedThroughputBnbPerMin",
            prop_or_null(&cd, "actWeightedThroughputBnbPerMin"),
        ),
        ("nearPre10GapSec", prop_or_null(&cd, "nearPre10GapSec")),
        ("nearPre10Wallets", prop_or_null(&cd, "nearPre10Wallets")),
        ("nearTail5TickN", ov(near_tail5_tick_n)),
        ("nearTail5BuyN", ov(near_tail5_buy_n)),
        ("nearTail5BuyBnb", ov(near_tail5_buy_bnb)),
        ("nearTail5BuySharePct", ov(near_tail5_buy_share_pct)),
        ("nearTail7BuyN", ov(near_tail7_buy_n)),
        ("nearTail10BuyN", ov(near_tail10_buy_n)),
        ("nearTail10BuyBnb", ov(near_tail10_buy_bnb)),
        ("nearTail10SellBnb", ov(near_tail10_sell_bnb)),
    ]);

    // ── chip ──
    let hp_raw = prop(&cd, "holdingsProfile");
    let hp: Vec<JsVal> = match &hp_raw {
        JsVal::Array(a) => a.as_slice().to_vec(),
        _ => Vec::new(),
    };
    let wallets_val = prop(snapshot, "wallets");
    let wallets: Vec<JsVal> = match &wallets_val {
        JsVal::Array(a) => a.as_slice().to_vec(),
        _ => Vec::new(),
    };
    let mut buyers_total = 0.0f64;
    for e in wallets.iter() {
        if p_or_zero(e, "buyN") > 0.0 {
            buyers_total += 1.0;
        }
    }
    let top1_hold_circ_pct = if !hp.is_empty() {
        prop_or_null(&hp[0], "circPct")
    } else {
        JsVal::Null
    };
    let chip = JsVal::object_pairs([
        ("famousDominancePct", prop_or_null(&cd, "famousDominancePct")),
        (
            "famousFollowerTop3Pct",
            prop_or_null(&cd, "famousFollowerTop3Pct"),
        ),
        ("famousGroupBuyPct", prop_or_null(&cd, "famousGroupBuyPct")),
        ("posHolderCount", prop_or_null(&cd, "posHolderCount")),
        ("top1HoldCircPct", top1_hold_circ_pct),
        (
            "top1Top2HoldCircPct",
            prop_or_null(&cd, "top1Top2HoldCircPct"),
        ),
        ("top3HoldCircPct", prop_or_null(&cd, "top3HoldCircPct")),
        ("holderHHI", prop_or_null(&cd, "holderHHI")),
        ("holderHHIEntities", prop_or_null(&cd, "holderHHIEntities")),
        ("circSupplyPct", prop_or_null(&cd, "circSupplyPct")),
        ("sameBlockHoldPct", prop_or_null(&cd, "sameBlockHoldPct")),
        ("equalBandHoldPct", prop_or_null(&cd, "equalBandHoldPct")),
        ("buyersTotal", nv(buyers_total)),
    ]);

    // ── oversell ──
    let (oversell_bnb, overseller_n, anchor_wallet_n, oversell_sec_to_anchor): (
        Option<f64>,
        Option<f64>,
        Option<f64>,
        Option<f64>,
    ) = if wallets.is_empty() {
        (None, None, None, None)
    } else {
        let mut bnb = jz();
        let mut n = 0.0f64;
        let mut oversellers: Vec<JsVal> = Vec::new();
        for e in wallets.iter() {
            let sell_bnb = prop(e, "sellBnb");
            let buy_bnb = prop(e, "buyBnb");
            if js_gte(&sell_bnb, &jn(BP_OVERSELL_WALLET_MIN_BNB))
                && js_gt(&sell_bnb, &jn(to_num(&buy_bnb) * BP_OVERSELL_BUY_RATIO))
            {
                bnb = js_add(&bnb, &sell_bnb);
                n += 1.0;
                oversellers.push(prop(e, "w"));
            }
        }
        let mut sec: Option<f64> = None;
        if n > 0.0 && !ticks.is_empty() {
            let t_end_last = prop(&ticks[ticks.len() - 1], "dt");
            let mut last_sell = f64::NEG_INFINITY;
            for t in ticks.iter() {
                if !is_buy(t) && !matches!(dt_js(t), JsVal::Null) {
                    let tw = prop(t, "wallet");
                    let in_list = oversellers.iter().any(|w| w.js_strict_eq(&tw));
                    if in_list {
                        let dv = dt_num(t);
                        if dv > last_sell {
                            last_sell = dv;
                        }
                    }
                }
            }
            if !matches!(t_end_last, JsVal::Null) && last_sell != f64::NEG_INFINITY {
                let te = t_end_last.js_to_number();
                sec = Some(js_max_slice(&[0.0, round(te - last_sell)]));
            }
        }
        (
            Some(tf(&bnb, 4, "bnb")?),
            Some(n),
            Some(wallets.len() as f64),
            sec,
        )
    };

    // ── arbBot ──
    let arb_wallets: Option<Vec<String>> = resolve_wallet_set(arb_bot_wallets_opt);
    let (arb_bot_hold_circ_pct, arb_bot_holder_n): (Option<f64>, Option<f64>) = match &arb_wallets {
        None => (None, None),
        Some(set_wallets) => {
            if wallets.is_empty() {
                (None, None)
            } else {
                let mut pos_total = 0.0f64;
                let mut grp_net = 0.0f64;
                let mut grp_n = 0.0f64;
                for e in wallets.iter() {
                    let net = p_or_zero(e, "buyTok") - p_or_zero(e, "sellTok");
                    if net > 0.0 {
                        pos_total += net;
                    }
                    let wv = prop(e, "w");
                    let w_str = wv.js_to_string();
                    if set_wallets.iter().any(|x| *x == w_str) {
                        grp_net += net;
                        if net > 0.0 {
                            grp_n += 1.0;
                        }
                    }
                }
                if pos_total <= 0.0 {
                    (None, None)
                } else {
                    (
                        Some(to_fixed_num((grp_net / pos_total) * 100.0, 2)),
                        Some(grp_n),
                    )
                }
            }
        }
    };

    // ── openSeg ──
    let open_seg = {
        let first_dt_all: Option<f64> = if dts.is_empty() {
            None
        } else {
            Some(js_min_slice(&dts))
        };
        let skip = match first_dt_all {
            None => true,
            Some(fd) => fd > BP_LAUNCH_COVER_TOL,
        };
        if skip {
            JsVal::object_pairs([
                ("buyBnb", JsVal::Null),
                ("buyN", JsVal::Null),
                ("buySharePct", JsVal::Null),
                ("bigBuyN", JsVal::Null),
                ("bigBuyBnb", JsVal::Null),
                ("lateBuyBnb", JsVal::Null),
                ("lateTicksPerMin", JsVal::Null),
            ])
        } else {
            let mut open_buy_bnb = jz();
            let mut open_buy_n = 0.0f64;
            let mut big_buy_n = 0.0f64;
            let mut big_buy_bnb = jz();
            let mut total_buy_bnb = jz();
            let mut late_buy_bnb = jz();
            let mut late_n = 0.0f64;
            for t in ticks.iter() {
                if dt_nullish(t) {
                    continue;
                }
                let bnb = p_or_zero_val(t, "bnb");
                let is_b = is_buy(t);
                if is_b {
                    total_buy_bnb = js_add(&total_buy_bnb, &bnb);
                }
                if dt_num(t) < BP_OPEN_SEG_SEC {
                    if is_b {
                        open_buy_bnb = js_add(&open_buy_bnb, &bnb);
                        open_buy_n += 1.0;
                        if js_gte(&bnb, &jn(BP_OPEN_BIG_BUY_BNB)) {
                            big_buy_n += 1.0;
                            big_buy_bnb = js_add(&big_buy_bnb, &bnb);
                        }
                    }
                } else {
                    late_n += 1.0;
                    if is_b {
                        late_buy_bnb = js_add(&late_buy_bnb, &bnb);
                    }
                }
            }
            let has_late = matches!(span_sec, Some(s) if s > BP_OPEN_SEG_SEC);
            let buy_share = if js_gt(&total_buy_bnb, &jn(0.0)) {
                Some(to_fixed_num(
                    (to_num(&open_buy_bnb) / to_num(&total_buy_bnb)) * 100.0,
                    1,
                ))
            } else {
                None
            };
            let open_r = tf(&open_buy_bnb, 4, "openBuyBnb")?;
            let big_r = tf(&big_buy_bnb, 4, "bigBuyBnb")?;
            let late_buy = if has_late {
                Some(tf(&late_buy_bnb, 4, "lateBuyBnb")?)
            } else {
                None
            };
            let late_tpm = if has_late {
                match span_sec {
                    Some(s) => Some(to_fixed_num((late_n / (s - BP_OPEN_SEG_SEC)) * 60.0, 2)),
                    None => None,
                }
            } else {
                None
            };
            JsVal::object_pairs([
                ("buyBnb", nv(open_r)),
                ("buyN", nv(open_buy_n)),
                ("buySharePct", ov(buy_share)),
                ("bigBuyN", nv(big_buy_n)),
                ("bigBuyBnb", nv(big_r)),
                ("lateBuyBnb", ov(late_buy)),
                ("lateTicksPerMin", ov(late_tpm)),
            ])
        }
    };

    // ── firstBuy ──
    let (first_buy_bnb, first_buy_share_pct, first_buy_dt_sec, first_buy_wallet): (
        Option<f64>,
        Option<f64>,
        JsVal,
        JsVal,
    ) = {
        let mut fb_bnb: Option<f64> = None;
        let mut fb_wallet: JsVal = JsVal::Null;
        let mut fb_dt: JsVal = JsVal::Null;
        let mut total_buy_bnb2 = jz();
        for t in ticks.iter() {
            if !is_buy(t) {
                continue;
            }
            let bnb = p_or_zero_val(t, "bnb");
            total_buy_bnb2 = js_add(&total_buy_bnb2, &bnb);
            if fb_bnb.is_none() {
                fb_bnb = Some(tf(&bnb, 4, "bnb")?);
                let wv = prop(t, "wallet");
                fb_wallet = if wv.js_truthy() { wv } else { JsVal::Null };
                let d = prop(t, "dt");
                fb_dt = if d.is_nullish() { JsVal::Null } else { d };
            }
        }
        match fb_bnb {
            None => (None, None, JsVal::Null, JsVal::Null),
            Some(b) => {
                let share = if js_gt(&total_buy_bnb2, &jn(0.0)) {
                    Some(to_fixed_num(
                        (b / to_num(&total_buy_bnb2)) * 100.0,
                        1,
                    ))
                } else {
                    None
                };
                (Some(b), share, fb_dt, fb_wallet)
            }
        }
    };

    // ── famousTraces / famBurstWave / burstWaveQuality / launchSquad / launchDefer ──
    let roster_famous: Option<Vec<String>> = resolve_famous_roster(famous_roster_opt);
    let roster_has_lower = |w_lower: &str| -> bool {
        match &roster_famous {
            Some(v) => v.iter().any(|x| x == w_lower),
            None => false,
        }
    };
    let roster_has_raw = |w_raw: &JsVal| -> bool {
        match (&roster_famous, w_raw) {
            (Some(v), JsVal::String(s)) => v.iter().any(|x| x == s),
            _ => false,
        }
    };

    let famous_traces: JsVal = if roster_famous.is_none() {
        JsVal::Null
    } else {
        struct FamEntry {
            w: String,
            buy_bnb: JsVal,
            buy_n: f64,
            first_buy_dt: Option<f64>,
            first_buy_price_bnb: Option<JsVal>,
            last_sell_dt: Option<f64>,
            sell_bnb: JsVal,
            sell_n: f64,
            first_sell_dt: Option<f64>,
            net_bnb: JsVal,
        }
        let mut fam: IndexMap<String, FamEntry> = IndexMap::new();
        for t in ticks.iter() {
            let wv = prop(t, "wallet");
            if !wv.js_truthy() {
                continue;
            }
            let w_lower = js_lowercase(&wv.js_to_string());
            if !roster_has_lower(&w_lower) {
                continue;
            }
            if !fam.contains_key(&w_lower) {
                fam.insert(
                    w_lower.clone(),
                    FamEntry {
                        w: w_lower.clone(),
                        buy_bnb: jz(),
                        buy_n: 0.0,
                        first_buy_dt: None,
                        first_buy_price_bnb: None,
                        last_sell_dt: None,
                        sell_bnb: jz(),
                        sell_n: 0.0,
                        first_sell_dt: None,
                        net_bnb: jz(),
                    },
                );
            }
            let bnb = p_or_zero_val(t, "bnb");
            let d_raw = prop(t, "dt");
            let d_opt: Option<f64> = if d_raw.is_nullish() {
                None
            } else {
                Some(d_raw.js_to_number())
            };
            if let Some(e) = fam.get_mut(&w_lower) {
                if is_buy(t) {
                    e.buy_bnb = js_add(&e.buy_bnb, &bnb);
                    e.buy_n += 1.0;
                    e.net_bnb = js_add(&e.net_bnb, &bnb);
                    if let Some(dv) = d_opt {
                        let upd = match e.first_buy_dt {
                            None => true,
                            Some(cur) => dv < cur,
                        };
                        if upd {
                            e.first_buy_dt = Some(dv);
                            let pb = prop(t, "priceBnb");
                            let ok = !prop(t, "outlier").js_truthy()
                                && !pb.is_nullish()
                                && js_gt(&pb, &jn(0.0));
                            e.first_buy_price_bnb = if ok {
                                Some(pb)
                            } else {
                                None
                            };
                        }
                    }
                } else {
                    e.sell_bnb = js_add(&e.sell_bnb, &bnb);
                    e.sell_n += 1.0;
                    e.net_bnb = jn(to_num(&e.net_bnb) - to_num(&bnb));
                    if let Some(dv) = d_opt {
                        let upd_first = match e.first_sell_dt {
                            None => true,
                            Some(cur) => dv < cur,
                        };
                        if upd_first {
                            e.first_sell_dt = Some(dv);
                        }
                        let upd_last = match e.last_sell_dt {
                            None => true,
                            Some(cur) => dv > cur,
                        };
                        if upd_last {
                            e.last_sell_dt = Some(dv);
                        }
                    }
                }
            }
        }
        let mut fam_list: Vec<FamEntry> = fam.into_values().collect();
        v8_sort_by(&mut fam_list, |a, b| compare_desc_f64(to_num(&a.buy_bnb), to_num(&b.buy_bnb)));

        struct FamWalletOut {
            entry: FamEntry,
            buy_bnb_r: f64,
            sell_bnb_r: f64,
            net_bnb_r: f64,
            entry_vs_launch_pct: Option<f64>,
            hold_sec: Option<f64>,
            fast_flip: bool,
        }
        let mut wallet_outs: Vec<FamWalletOut> = Vec::new();
        for e in fam_list.into_iter() {
            let entry_vs_launch_pct = match (&e.first_buy_price_bnb, &famous_entry_launch_bnb) {
                (Some(p), Some(fl)) => Some(to_fixed_num(
                    ((to_num(p) / to_num(fl)) - 1.0) * 100.0,
                    1,
                )),
                _ => None,
            };
            let hold_sec = match (e.first_buy_dt, e.last_sell_dt) {
                (Some(fd), Some(ls)) => {
                    if ls > fd {
                        Some(ls - fd)
                    } else {
                        None
                    }
                }
                _ => None,
            };
            let net_r = tf(&e.net_bnb, 4, "e.netBnb")?;
            let buy_r = tf(&e.buy_bnb, 4, "e.buyBnb")?;
            let sell_r = tf(&e.sell_bnb, 4, "e.sellBnb")?;
            let fast_flip = match hold_sec {
                Some(h) => h <= 60.0 && net_r <= 0.005,
                None => false,
            };
            wallet_outs.push(FamWalletOut {
                entry: e,
                buy_bnb_r: buy_r,
                sell_bnb_r: sell_r,
                net_bnb_r: net_r,
                entry_vs_launch_pct,
                hold_sec,
                fast_flip,
            });
        }
        // Build wallet JSON in JS property order (spread e then overrides retain slots).
        let mut wallets_json: Vec<JsVal> = Vec::new();
        for w in wallet_outs.iter() {
            let e = &w.entry;
            let fb_price = match &e.first_buy_price_bnb {
                Some(v) => v.clone(),
                None => JsVal::Null,
            };
            wallets_json.push(JsVal::object_pairs([
                ("w", JsVal::str(e.w.clone())),
                ("buyBnb", nv(w.buy_bnb_r)),
                ("buyN", nv(e.buy_n)),
                ("firstBuyDt", ov(e.first_buy_dt)),
                ("firstBuyPriceBnb", fb_price),
                ("lastSellDt", ov(e.last_sell_dt)),
                ("sellBnb", nv(w.sell_bnb_r)),
                ("sellN", nv(e.sell_n)),
                ("firstSellDt", ov(e.first_sell_dt)),
                ("netBnb", nv(w.net_bnb_r)),
                ("entryVsLaunchPct", ov(w.entry_vs_launch_pct)),
                ("holdSec", ov(w.hold_sec)),
                ("fastFlip", JsVal::Bool(w.fast_flip)),
            ]));
        }
        let mut group_buy_raw = 0.0f64;
        let mut group_sell_raw = 0.0f64;
        for w in wallet_outs.iter() {
            group_buy_raw += w.buy_bnb_r;
            group_sell_raw += w.sell_bnb_r;
        }
        let group_buy_bnb = to_fixed_num(group_buy_raw, 4);
        let group_sell_bnb = to_fixed_num(group_sell_raw, 4);
        let mut first_buy_dts: Vec<f64> = Vec::new();
        for w in wallet_outs.iter() {
            if let Some(d) = w.entry.first_buy_dt {
                first_buy_dts.push(d);
            }
        }
        let group_first_buy_dt: Option<f64> = if first_buy_dts.is_empty() {
            None
        } else {
            Some(js_min_slice(&first_buy_dts))
        };
        let mut group_first_buy_rank: Option<f64> = None;
        if !wallet_outs.is_empty() {
            let mut rank = 0.0f64;
            for t in ticks.iter() {
                if !is_buy(t) {
                    continue;
                }
                rank += 1.0;
                let wv = prop(t, "wallet");
                if wv.js_truthy()
                    && roster_has_lower(&js_lowercase(&wv.js_to_string()))
                {
                    group_first_buy_rank = Some(rank);
                    break;
                }
            }
        }
        let famous_follow_bnb: Option<f64> = {
            let mut fam_first_block: Option<f64> = None;
            for t in ticks.iter() {
                if !is_buy(t) || block_nullish(t) {
                    continue;
                }
                let wv = prop(t, "wallet");
                if !wv.js_truthy() || !roster_has_lower(&js_lowercase(&wv.js_to_string())) {
                    continue;
                }
                let bv = prop(t, "block").js_to_number();
                let upd = match fam_first_block {
                    None => true,
                    Some(cur) => bv < cur,
                };
                if upd {
                    fam_first_block = Some(bv);
                }
            }
            match fam_first_block {
                None => None,
                Some(ffb) => {
                    let mut fb = jz();
                    for t in ticks.iter() {
                        if !is_buy(t) || block_nullish(t) {
                            continue;
                        }
                        let bv = prop(t, "block").js_to_number();
                        let d_blk = bv - ffb;
                        if d_blk < 0.0 || d_blk > 2.0 {
                            continue;
                        }
                        let wv = prop(t, "wallet");
                        if wv.js_truthy()
                            && roster_has_lower(&js_lowercase(&wv.js_to_string()))
                        {
                            continue;
                        }
                        fb = js_add(&fb, &p_or_zero_val(t, "bnb"));
                    }
                    Some(tf(&fb, 4, "fb")?)
                }
            }
        };
        let famous_cohort_max_wallets: f64 = {
            let mut buy_wallets_by_block: IndexMap<String, HashSet<String>> = IndexMap::new();
            for t in ticks.iter() {
                if !is_buy(t) || block_nullish(t) {
                    continue;
                }
                let wv = prop(t, "wallet");
                let w = if wv.js_truthy() {
                    js_lowercase(&wv.js_to_string())
                } else {
                    String::new()
                };
                if w.is_empty() {
                    continue;
                }
                let bk = js_key(&prop(t, "block"));
                buy_wallets_by_block.entry(bk).or_default().insert(w);
            }
            let mut mx = 0.0f64;
            for t in ticks.iter() {
                if !is_buy(t) || block_nullish(t) {
                    continue;
                }
                let wv = prop(t, "wallet");
                let w = if wv.js_truthy() {
                    js_lowercase(&wv.js_to_string())
                } else {
                    String::new()
                };
                if w.is_empty() || !roster_has_lower(&w) {
                    continue;
                }
                let bk = js_key(&prop(t, "block"));
                let mut cohort = 0.0f64;
                if let Some(set) = buy_wallets_by_block.get(&bk) {
                    for x in set.iter() {
                        if !roster_has_lower(x) {
                            cohort += 1.0;
                        }
                    }
                }
                if cohort > mx {
                    mx = cohort;
                }
            }
            mx
        };
        let last_rel_sell: Option<&JsVal>;
        {
            let mut best: Option<&JsVal> = None;
            for t in ticks.iter() {
                if is_buy(t) || !wallet_truthy(t) {
                    continue;
                }
                let wv = prop(t, "wallet");
                if !roster_has_lower(&js_lowercase(&wv.js_to_string())) {
                    continue;
                }
                if prop(t, "outlier").js_truthy() {
                    continue;
                }
                if !price_usable(t) {
                    continue;
                }
                if dt_nullish(t) {
                    continue;
                }
                let take = match best {
                    None => true,
                    Some(b) => dt_num(t) > dt_num(b),
                };
                if take {
                    best = Some(t);
                }
            }
            last_rel_sell = best;
        }
        let t_end_ft: JsVal = if ticks.is_empty() {
            JsVal::Null
        } else {
            prop(&ticks[ticks.len() - 1], "dt")
        };
        let mut entry_cost_sum = 0.0f64;
        let mut entry_amt_sum = jz();
        for t in ticks.iter() {
            if !is_buy(t) || !wallet_truthy(t) {
                continue;
            }
            let wv = prop(t, "wallet");
            if !roster_has_lower(&js_lowercase(&wv.js_to_string())) {
                continue;
            }
            if prop(t, "outlier").js_truthy() || !price_usable(t) {
                continue;
            }
            let pb = prop(t, "priceBnb");
            let bnb = p_or_zero_val(t, "bnb");
            entry_cost_sum += to_num(&bnb) * to_num(&pb);
            entry_amt_sum = js_add(&entry_amt_sum, &bnb);
        }
        let group_entry_avg_bnb: Option<f64> = if js_gt(&entry_amt_sum, &jn(0.0)) {
            Some(entry_cost_sum / to_num(&entry_amt_sum))
        } else {
            None
        };
        let post_entry_min_bnb: Option<JsVal> = match group_first_buy_dt {
            None => None,
            Some(gfd) => {
                let mut mn: Option<JsVal> = None;
                for t in ticks.iter() {
                    if prop(t, "outlier").js_truthy() || !price_usable(t) {
                        continue;
                    }
                    if dt_nullish(t) {
                        continue;
                    }
                    if dt_num(t) < gfd {
                        continue;
                    }
                    let p = prop(t, "priceBnb");
                    let upd = match &mn {
                        None => true,
                        Some(cur) => js_lt(&p, cur),
                    };
                    if upd {
                        mn = Some(p);
                    }
                }
                mn
            }
        };
        let post_sell_trough_pct: Option<f64> = match (
            last_rel_sell,
            prop(snapshot, "capped").js_truthy(),
        ) {
            (Some(lrs), false) => {
                let lrs_dt = dt_num(lrs);
                let mut fl = 0.0f64;
                let mut ci = 0.0f64;
                let mut trough: Option<f64> = None;
                let mut trough_circ = 0.0f64;
                for t in ticks.iter() {
                    let tk = num_or_zero(&prop(t, "tok"));
                    if is_buy(t) {
                        fl += tk;
                        ci += tk;
                    } else {
                        fl -= tk;
                    }
                    if !dt_nullish(t) && dt_num(t) >= lrs_dt && ci > 0.0 {
                        let upd = match trough {
                            None => true,
                            Some(cur) => fl < cur,
                        };
                        if upd {
                            trough = Some(fl);
                            trough_circ = ci;
                        }
                    }
                }
                match trough {
                    Some(tr) if trough_circ > 0.0 => {
                        Some(to_fixed_num((tr / trough_circ) * 100.0, 1))
                    }
                    _ => None,
                }
            }
            _ => None,
        };
        let wallets_len = wallet_outs.len() as f64;
        let mut low_entry_n = 0.0f64;
        let mut fast_flip_n = 0.0f64;
        let mut holding_n = 0.0f64;
        for w in wallet_outs.iter() {
            if let Some(ev) = w.entry_vs_launch_pct {
                if ev <= 15.0 && w.buy_bnb_r >= 0.05 {
                    low_entry_n += 1.0;
                }
            }
            if w.fast_flip {
                fast_flip_n += 1.0;
            }
            if w.net_bnb_r > 0.005 {
                holding_n += 1.0;
            }
        }
        let fast_flip_arm_ready =
            wallets_len > 0.0 && low_entry_n >= 1.0 && holding_n == 0.0 && fast_flip_n == wallets_len;

        let last_sell_dt_out = match last_rel_sell {
            Some(t) => prop(t, "dt"),
            None => JsVal::Null,
        };
        let last_sell_price_out = match last_rel_sell {
            Some(t) => prop(t, "priceBnb"),
            None => JsVal::Null,
        };
        let last_sell_vs_launch = match (last_rel_sell, &launch_price_bnb) {
            (Some(t), Some(lp)) if to_num(lp) > 0.0 => {
                Some(to_fixed_num(
                    ((to_num(&prop(t, "priceBnb")) / to_num(lp)) - 1.0) * 100.0,
                    1,
                ))
            }
            _ => None,
        };
        let last_sell_to_anchor_sec: Option<f64> = match (last_rel_sell, &t_end_ft) {
            (Some(t), v) if !v.is_nullish() => Some(v.js_to_number() - dt_num(t)),
            _ => None,
        };
        let cd_total_buy = pnum(&cd, "totalBuyBnb");
        let cd_total_sell = pnum(&cd, "totalSellBnb");
        let group_buy_pct = if cd_total_buy > 0.0 {
            Some(to_fixed_num((group_buy_bnb / cd_total_buy) * 100.0, 1))
        } else {
            None
        };
        let group_sell_pct = if cd_total_sell > 0.0 {
            Some(to_fixed_num((group_sell_bnb / cd_total_sell) * 100.0, 1))
        } else {
            None
        };
        let mut net_sum_raw = 0.0f64;
        let mut presence_raw = 0.0f64;
        let mut in_custody = 0.0f64;
        for w in wallet_outs.iter() {
            net_sum_raw += w.net_bnb_r;
            if w.net_bnb_r > 0.0 {
                presence_raw += w.net_bnb_r;
                in_custody += 1.0;
            }
        }
        JsVal::object_pairs([
            ("wallets", JsVal::array(wallets_json)),
            ("lastSellDt", last_sell_dt_out),
            ("lastSellPriceBnb", last_sell_price_out),
            ("lastSellVsLaunchPct", ov(last_sell_vs_launch)),
            ("lastSellToAnchorSec", ov(last_sell_to_anchor_sec)),
            ("groupBuyBnb", nv(group_buy_bnb)),
            ("groupBuyPct", ov(group_buy_pct)),
            ("famousFollowBnb", ov(famous_follow_bnb)),
            (
                "famousCohortMaxWallets",
                nv(famous_cohort_max_wallets),
            ),
            ("groupEntryAvgBnb", ov(group_entry_avg_bnb)),
            (
                "postEntryMinBnb",
                match post_entry_min_bnb {
                    Some(v) => v,
                    None => JsVal::Null,
                },
            ),
            ("postSellTroughPct", ov(post_sell_trough_pct)),
            ("groupSellBnb", nv(group_sell_bnb)),
            ("groupSellPct", ov(group_sell_pct)),
            ("groupFirstBuyDt", ov(group_first_buy_dt)),
            ("groupFirstBuyRank", ov(group_first_buy_rank)),
            ("netSumBnb", nv(to_fixed_num(net_sum_raw, 4))),
            ("presenceNetBnb", nv(to_fixed_num(presence_raw, 4))),
            ("inCustodyCount", nv(in_custody)),
            ("lowEntryN", nv(low_entry_n)),
            ("fastFlipN", nv(fast_flip_n)),
            ("holdingN", nv(holding_n)),
            ("fastFlipArmReady", JsVal::Bool(fast_flip_arm_ready)),
        ])
    };

    // famBurstWave
    let fam_burst_wave: JsVal = if roster_famous.is_none() {
        JsVal::Null
    } else {
        let mut exit_idx: Option<usize> = None;
        let mut stall_sec: Option<f64> = None;
        for i in 1..ticks.len() {
            if dt_nullish(&ticks[i - 1]) || dt_nullish(&ticks[i]) {
                continue;
            }
            let a = dt_num(&ticks[i - 1]);
            let b = dt_num(&ticks[i]);
            if b - a >= BP_FAM_BURST_STALL_SEC {
                exit_idx = Some(i);
                stall_sec = Some(b - a);
            }
        }
        match exit_idx {
            None => JsVal::Null,
            Some(ei) => {
                let mut wave_end = ticks.len();
                for i in (ei + 1)..ticks.len() {
                    if dt_nullish(&ticks[i - 1]) || dt_nullish(&ticks[i]) {
                        wave_end = i;
                        break;
                    }
                    let a = dt_num(&ticks[i - 1]);
                    let b = dt_num(&ticks[i]);
                    if b - a >= BP_FAM_BURST_TAIL_GAP_SEC {
                        wave_end = i;
                        break;
                    }
                }
                let wave: Vec<&JsVal> = ticks[ei..wave_end].iter().collect();
                let wave_buys: Vec<&JsVal> =
                    wave.iter().filter(|t| is_buy(t)).copied().collect();
                let mut wave_buy_bnb = jz();
                for t in wave_buys.iter() {
                    wave_buy_bnb = js_add(&wave_buy_bnb, &p_or_zero_val(t, "bnb"));
                }
                let mut by_key: IndexMap<String, Vec<&JsVal>> = IndexMap::new();
                for t in wave_buys.iter() {
                    let bnb_v = p_or_zero_val(t, "bnb");
                    if js_lt(&bnb_v, &jn(BP_FAM_BURST_MIRROR_DUST_BNB)) || block_nullish(t) {
                        continue;
                    }
                    let blk_s = prop(t, "block").js_to_string();
                    let bnb_s = js_to_fixed_str_expr(&bnb_v, 4, "(t.bnb || 0)")?;
                    let k = format!("{}|{}", blk_s, bnb_s);
                    by_key.entry(k).or_default().push(t);
                }
                let mut mirror_wallets: HashSet<String> = HashSet::new();
                let mut mirror_clusters = 0.0f64;
                for xs in by_key.values() {
                    if xs.len() >= 2 {
                        let has_fam = xs.iter().any(|t| {
                            let wv = prop(t, "wallet");
                            wv.js_truthy()
                                && roster_has_lower(&js_lowercase(&wv.js_to_string()))
                        });
                        if has_fam {
                            mirror_clusters += 1.0;
                            for t in xs.iter() {
                                let wv = prop(t, "wallet");
                                mirror_wallets
                                    .insert(js_lowercase(&wv.js_to_string()));
                            }
                        }
                    }
                }
                let mut fam_sys_bnb = jz();
                for t in wave_buys.iter() {
                    let wv = prop(t, "wallet");
                    let w = if wv.js_truthy() {
                        js_lowercase(&wv.js_to_string())
                    } else {
                        String::new()
                    };
                    if roster_has_lower(&w) || mirror_wallets.contains(&w) {
                        fam_sys_bnb = js_add(&fam_sys_bnb, &p_or_zero_val(t, "bnb"));
                    }
                }
                let wave_from_dt = prop(wave[0], "dt");
                let mut seen_first_buy: HashSet<String> = HashSet::new();
                let mut famous_first_in_wave = false;
                for t in ticks.iter() {
                    if !is_buy(t) || !wallet_truthy(t) {
                        continue;
                    }
                    let wv = prop(t, "wallet");
                    let w = js_lowercase(&wv.js_to_string());
                    if !roster_has_lower(&w) || seen_first_buy.contains(&w) {
                        continue;
                    }
                    seen_first_buy.insert(w);
                    if !dt_nullish(t) && dt_num(t) >= wave_from_dt.js_to_number() {
                        famous_first_in_wave = true;
                    }
                }
                let t_end_wave = prop(&ticks[ticks.len() - 1], "dt");
                let wave_last_dt = prop(wave[wave.len() - 1], "dt");
                let anchor_near = !t_end_wave.is_nullish()
                    && (t_end_wave.js_to_number() - wave_last_dt.js_to_number())
                        < BP_FAM_BURST_TAIL_GAP_SEC;
                let wave_buy_r = tf(&wave_buy_bnb, 4, "waveBuyBnb")?;
                let fam_sys_share = if js_gt(&wave_buy_bnb, &jn(0.0)) {
                    Some(to_fixed_num(
                        (to_num(&fam_sys_bnb) / to_num(&wave_buy_bnb)) * 100.0,
                        1,
                    ))
                } else {
                    None
                };
                JsVal::object_pairs([
                    (
                        "stallSec",
                        ov(stall_sec.map(|s| to_fixed_num(s, 1))),
                    ),
                    ("waveFromDt", wave_from_dt),
                    ("waveToDt", wave_last_dt),
                    ("waveRows", nv(wave.len() as f64)),
                    ("waveBuyN", nv(wave_buys.len() as f64)),
                    ("waveBuyBnb", nv(wave_buy_r)),
                    ("famSysSharePct", ov(fam_sys_share)),
                    ("famousFirstInWave", JsVal::Bool(famous_first_in_wave)),
                    ("mirrorClusters", nv(mirror_clusters)),
                    ("anchorNearWave", JsVal::Bool(anchor_near)),
                ])
            }
        }
    };

    // burstWaveQuality
    let burst_wave_quality: JsVal = {
        let mut exit_idx: Option<usize> = None;
        for i in 1..ticks.len() {
            if dt_nullish(&ticks[i - 1]) || dt_nullish(&ticks[i]) {
                continue;
            }
            let a = dt_num(&ticks[i - 1]);
            let b = dt_num(&ticks[i]);
            if b - a >= BP_FAM_BURST_STALL_SEC {
                exit_idx = Some(i);
            }
        }
        match exit_idx {
            None => JsVal::Null,
            Some(ei) => {
                let exit_dt = dt_num(&ticks[ei]);
                let win_end = exit_dt + BP_BURST_WAVE_WIN_SEC;
                let mut per_wallet: IndexMap<String, JsVal> = IndexMap::new();
                let mut wave_buy_bnb = jz();
                for t in ticks.iter() {
                    if dt_nullish(t) {
                        continue;
                    }
                    let dv = dt_num(t);
                    if dv < exit_dt || dv > win_end {
                        continue;
                    }
                    if !is_buy(t) {
                        continue;
                    }
                    let amt = p_or_zero_val(t, "bnb");
                    wave_buy_bnb = js_add(&wave_buy_bnb, &amt);
                    let wv = prop(t, "wallet");
                    if wv.js_truthy() {
                        let w = js_lowercase(&wv.js_to_string());
                        let cur = per_wallet.get(&w).cloned().unwrap_or_else(jz);
                        let base = if cur.js_truthy() { cur } else { jz() };
                        per_wallet.insert(w, js_add(&base, &amt));
                    }
                }
                let whale_wallets: f64;
                let whale_merged_groups: f64;
                {
                    let mut by_block: IndexMap<String, HashSet<String>> = IndexMap::new();
                    for t in ticks.iter() {
                        if dt_nullish(t) {
                            continue;
                        }
                        let dv = dt_num(t);
                        if dv < exit_dt || dv > win_end {
                            continue;
                        }
                        if !is_buy(t) || block_nullish(t) || !wallet_truthy(t) {
                            continue;
                        }
                        let wv = prop(t, "wallet");
                        let w = js_lowercase(&wv.js_to_string());
                        let bk = js_key(&prop(t, "block"));
                        by_block.entry(bk).or_default().insert(w);
                    }
                    let mut parent: IndexMap<String, String> = IndexMap::new();
                    for w in per_wallet.keys() {
                        parent.insert(w.clone(), w.clone());
                    }
                    fn find_root(parent: &mut IndexMap<String, String>, x: &str) -> String {
                        let mut r = x.to_string();
                        loop {
                            match parent.get(&r) {
                                Some(p) if p != &r => r = p.clone(),
                                _ => break,
                            }
                        }
                        let mut c = x.to_string();
                        loop {
                            match parent.get(&c) {
                                Some(p) if p != &c => {
                                    let n = p.clone();
                                    parent.insert(c.clone(), r.clone());
                                    c = n;
                                }
                                _ => break,
                            }
                        }
                        r
                    }
                    fn union_nodes(parent: &mut IndexMap<String, String>, a: &str, b: &str) {
                        let ra = find_root(parent, a);
                        let rb = find_root(parent, b);
                        if ra != rb {
                            parent.insert(ra, rb);
                        }
                    }
                    for s in by_block.values() {
                        let arr: Vec<&String> = s.iter().collect();
                        for i in 1..arr.len() {
                            union_nodes(&mut parent, arr[0], arr[i]);
                        }
                    }
                    let mut by_amt: IndexMap<String, Vec<String>> = IndexMap::new();
                    for (w, b) in per_wallet.iter() {
                        let k = js_to_fixed_str_expr(b, 4, "b")?;
                        by_amt.entry(k).or_default().push(w.clone());
                    }
                    for arr in by_amt.values() {
                        for i in 1..arr.len() {
                            union_nodes(&mut parent, &arr[0], &arr[i]);
                        }
                    }
                    let mut entity_bnb: IndexMap<String, JsVal> = IndexMap::new();
                    let mut entity_members: IndexMap<String, Vec<String>> = IndexMap::new();
                    for (w, b) in per_wallet.iter() {
                        let r = find_root(&mut parent, w);
                        let cur = entity_bnb.get(&r).cloned().unwrap_or_else(jz);
                        let base = if cur.js_truthy() { cur } else { jz() };
                        entity_bnb.insert(r.clone(), js_add(&base, b));
                        entity_members
                            .entry(r)
                            .or_default()
                            .push(w.clone());
                    }
                    let mut ww = 0.0f64;
                    let mut wmg = 0.0f64;
                    for (root, b) in entity_bnb.iter() {
                        if js_gte(b, &jn(BP_BURST_WHALE_BNB)) {
                            ww += 1.0;
                            let members = entity_members
                                .get(root)
                                .map(|v| v.len())
                                .unwrap_or(0);
                            if members >= 2 {
                                wmg += 1.0;
                            }
                        }
                    }
                    whale_wallets = ww;
                    whale_merged_groups = wmg;
                }
                let mut pre_wave_buy_bnb = jz();
                for t in ticks.iter() {
                    if dt_nullish(t) {
                        continue;
                    }
                    let dv = dt_num(t);
                    if dv >= exit_dt {
                        break;
                    }
                    if is_buy(t) {
                        pre_wave_buy_bnb = js_add(&pre_wave_buy_bnb, &p_or_zero_val(t, "bnb"));
                    }
                }
                let wave_r = tf(&wave_buy_bnb, 4, "waveBuyBnb")?;
                let pre_r = tf(&pre_wave_buy_bnb, 4, "preWaveBuyBnb")?;
                JsVal::object_pairs([
                    ("exitDt", nv(exit_dt)),
                    ("waveBuyBnb", nv(wave_r)),
                    ("waveWallets", nv(per_wallet.len() as f64)),
                    ("whaleWallets", nv(whale_wallets)),
                    ("whaleMergedGroups", nv(whale_merged_groups)),
                    ("preWaveBuyBnb", nv(pre_r)),
                ])
            }
        }
    };

    // launchSquad
    let launch_squad: Option<JsVal> = {
        let win_rows: Vec<&JsVal> = ticks
            .iter()
            .filter(|t| !dt_nullish(t) && dt_num(t) <= BP_LAUNCH_SQUAD_WIN_SEC)
            .collect();
        let first_dt: Option<f64> = if win_rows.is_empty() {
            None
        } else {
            Some(dt_num(win_rows[0]))
        };
        let eligible = match first_dt {
            Some(fd) => fd <= BP_LAUNCH_COVER_TOL,
            None => false,
        };
        if !eligible {
            None
        } else {
            let mut w_buy: IndexMap<String, JsVal> = IndexMap::new();
            let mut first_buy_blk: IndexMap<String, JsVal> = IndexMap::new();
            let mut blk_first_dt: IndexMap<String, f64> = IndexMap::new();
            let mut blk_buys: IndexMap<String, IndexMap<String, JsVal>> = IndexMap::new();
            let mut win_buy_bnb = jz();
            for t in win_rows.iter() {
                let blk = block_js(t);
                let blk_k = js_key(&blk);
                if !matches!(blk, JsVal::Null) && !blk_first_dt.contains_key(&blk_k) {
                    blk_first_dt.insert(blk_k.clone(), dt_num(t));
                }
                if !is_buy(t) {
                    continue;
                }
                win_buy_bnb = js_add(&win_buy_bnb, &p_or_zero_val(t, "bnb"));
                if !wallet_truthy(t) || matches!(blk, JsVal::Null) {
                    continue;
                }
                let wv = prop(t, "wallet");
                let wk = js_key(&wv);
                let cur = w_buy.get(&wk).cloned().unwrap_or_else(jz);
                let base = if cur.js_truthy() { cur } else { jz() };
                w_buy.insert(wk.clone(), js_add(&base, &p_or_zero_val(t, "bnb")));
                if !first_buy_blk.contains_key(&wk) {
                    first_buy_blk.insert(wk.clone(), blk.clone());
                }
                let m = blk_buys.entry(blk_k.clone()).or_default();
                let cur_b = m.get(&wk).cloned().unwrap_or_else(jz);
                let base_b = if cur_b.js_truthy() { cur_b } else { jz() };
                m.insert(wk.clone(), js_add(&base_b, &p_or_zero_val(t, "bnb")));
            }
            if js_gt(&win_buy_bnb, &jn(0.0)) {
                let dust = |w: &str| -> bool {
                    let v = w_buy.get(w).cloned().unwrap_or_else(jz);
                    let v = if v.js_truthy() { v } else { jz() };
                    js_gte(&v, &jn(BP_LAUNCH_SQUAD_DUST_BNB))
                };
                let fb_blk = block_js(win_rows[0]);
                let fb_ts: Option<f64> = if matches!(fb_blk, JsVal::Null) {
                    None
                } else {
                    blk_first_dt.get(&js_key(&fb_blk)).copied()
                };
                let mut wave_blocks: HashSet<String> = HashSet::new();
                if !matches!(fb_blk, JsVal::Null) {
                    wave_blocks.insert(js_key(&fb_blk));
                }
                if let Some(fb_ts_v) = fb_ts {
                    let fb_key = if matches!(fb_blk, JsVal::Null) {
                        String::new()
                    } else {
                        js_key(&fb_blk)
                    };
                    for (blk_k, ts) in blk_first_dt.iter() {
                        let same_block = !matches!(fb_blk, JsVal::Null) && *blk_k == fb_key;
                        if !same_block && ts - fb_ts_v <= BP_LAUNCH_SQUAD_WAVE_SEC {
                            wave_blocks.insert(blk_k.clone());
                        }
                    }
                }
                let mut wave_wallets = 0.0f64;
                for (wk, blk) in first_buy_blk.iter() {
                    if dust(wk) && wave_blocks.contains(&js_key(blk)) {
                        wave_wallets += 1.0;
                    }
                }
                let mut squad_block_bnb = jz();
                for m in blk_buys.values() {
                    let mut n = 0.0f64;
                    let mut bnb = jz();
                    for (wk, v) in m.iter() {
                        if dust(wk) {
                            n += 1.0;
                            bnb = js_add(&bnb, v);
                        }
                    }
                    if n >= BP_LAUNCH_SQUAD_BLOCK_WALLETS {
                        squad_block_bnb = js_add(&squad_block_bnb, &bnb);
                    }
                }
                Some(JsVal::object_pairs([
                    ("waveWallets", nv(wave_wallets)),
                    (
                        "domPct",
                        nv(to_fixed_num(
                            (100.0 * to_num(&squad_block_bnb)) / to_num(&win_buy_bnb),
                            1,
                        )),
                    ),
                ]))
            } else {
                None
            }
        }
    };

    // launchDefer
    let launch_defer: Option<JsVal> = {
        let win_rows: Vec<&JsVal> = ticks
            .iter()
            .filter(|t| !dt_nullish(t) && dt_num(t) <= BP_LAUNCH_SQUAD_WIN_SEC)
            .collect();
        let first_dt: Option<f64> = if win_rows.is_empty() {
            None
        } else {
            Some(dt_num(win_rows[0]))
        };
        let eligible = match first_dt {
            Some(fd) => fd <= BP_LAUNCH_COVER_TOL,
            None => false,
        };
        if !eligible {
            None
        } else {
            let fd_base = first_dt.unwrap_or(0.0);
            let mut w_cum: IndexMap<String, JsVal> = IndexMap::new();
            struct WFirst {
                blk: JsVal,
                bnb: JsVal,
            }
            let mut w_first: IndexMap<String, WFirst> = IndexMap::new();
            let mut w_sell: IndexMap<String, JsVal> = IndexMap::new();
            let mut w_first_dt: IndexMap<String, Option<f64>> = IndexMap::new();
            struct BlkBuy {
                bnb: JsVal,
                wallets: HashSet<String>,
                fam: bool,
            }
            let mut blk_buy: IndexMap<String, BlkBuy> = IndexMap::new();
            let mut first_trade_dt: Option<f64> = None;
            let mut exempt_win_buy_bnb = jz();
            for t in win_rows.iter() {
                let wv = prop(t, "wallet");
                let w_truthy = wv.js_truthy();
                let bnb = p_or_zero_val(t, "bnb");
                if w_truthy && !is_buy(t) {
                    let wk = js_key(&wv);
                    let cur = w_sell.get(&wk).cloned().unwrap_or_else(jz);
                    let base = if cur.js_truthy() { cur } else { jz() };
                    w_sell.insert(wk, js_add(&base, &bnb));
                }
                if !is_buy(t) || js_lt(&bnb, &jn(BP_LAUNCH_DEFER_MIN_TICK_BNB)) {
                    continue;
                }
                if w_truthy {
                    let wk = js_key(&wv);
                    let cur = w_cum.get(&wk).cloned().unwrap_or_else(jz);
                    let base = if cur.js_truthy() { cur } else { jz() };
                    w_cum.insert(wk.clone(), js_add(&base, &bnb));
                    if !w_first.contains_key(&wk) {
                        w_first.insert(
                            wk.clone(),
                            WFirst {
                                blk: block_js(t),
                                bnb: bnb.clone(),
                            },
                        );
                        let d = prop(t, "dt");
                        w_first_dt.insert(
                            wk.clone(),
                            if d.is_nullish() {
                                None
                            } else {
                                Some(d.js_to_number())
                            },
                        );
                    }
                    if !block_nullish(t) {
                        let blk = prop(t, "block");
                        let bk = js_key(&blk);
                        let entry = blk_buy.entry(bk).or_insert_with(|| BlkBuy {
                            bnb: jz(),
                            wallets: HashSet::new(),
                            fam: false,
                        });
                        entry.bnb = js_add(&entry.bnb, &bnb);
                        entry.wallets.insert(wk);
                        if roster_has_raw(&wv) {
                            entry.fam = true;
                        }
                    }
                }
                exempt_win_buy_bnb = js_add(&exempt_win_buy_bnb, &bnb);
                if first_trade_dt.is_none()
                    && !prop(t, "outlier").js_truthy()
                    && js_gt(&prop(t, "priceBnb"), &jn(0.0))
                {
                    first_trade_dt = Some(dt_num(t));
                }
            }
            let mut eq_groups: IndexMap<String, Vec<String>> = IndexMap::new();
            let mut grouped: HashSet<String> = HashSet::new();
            for (w, f) in w_first.iter() {
                if matches!(f.blk, JsVal::Null)
                    || js_lt(&f.bnb, &jn(BP_LAUNCH_DEFER_UNIFORM_DUST_BNB))
                {
                    continue;
                }
                let blk_str = f.blk.js_to_string();
                let rounded_key = round(to_num(&f.bnb) * 1e4) / 1e4;
                let k = format!("{}|{}", blk_str, num_str(rounded_key));
                eq_groups.entry(k).or_default().push(w.clone());
            }
            for arr in eq_groups.values() {
                if arr.len() >= 2 {
                    for w in arr.iter() {
                        grouped.insert(w.clone());
                    }
                }
            }
            let mut big_buy_bnb = jz();
            for (w, v) in w_cum.iter() {
                if !grouped.contains(w) && js_gte(v, &jn(BP_LAUNCH_DEFER_BIG_BUY_BNB)) {
                    big_buy_bnb = js_add(&big_buy_bnb, v);
                }
            }
            for arr in eq_groups.values() {
                if arr.len() < 2 {
                    continue;
                }
                let mut merged = jz();
                for w in arr.iter() {
                    let v = w_cum.get(w).cloned().unwrap_or_else(jz);
                    let base = if v.js_truthy() { v } else { jz() };
                    merged = js_add(&merged, &base);
                }
                if js_gte(&merged, &jn(BP_LAUNCH_DEFER_BIG_BUY_BNB)) {
                    big_buy_bnb = js_add(&big_buy_bnb, &merged);
                }
            }
            let exempt_early_cut = fd_base + BP_LAUNCH_DEFER_EXEMPT_FIRST_WAVE_SEC;
            let mut early_ws: Vec<String> = Vec::new();
            let mut later_ws: Vec<String> = Vec::new();
            for (w, v) in w_cum.iter() {
                if js_lt(v, &jn(BP_LAUNCH_DEFER_EXEMPT_WAVE_BNB)) {
                    continue;
                }
                let fd = match w_first_dt.get(w) {
                    Some(Some(v)) => *v,
                    _ => continue,
                };
                if fd <= exempt_early_cut {
                    early_ws.push(w.clone());
                } else {
                    later_ws.push(w.clone());
                }
            }
            let first_wave_cleared: JsVal = if early_ws.is_empty() {
                JsVal::Null
            } else {
                let all_cleared = early_ws.iter().all(|w| {
                    let wc = w_cum.get(w).cloned().unwrap_or_else(jz);
                    let wc = if wc.js_truthy() { to_num(&wc) } else { 0.0 };
                    let ws = w_sell.get(w).cloned().unwrap_or_else(jz);
                    let ws = if ws.js_truthy() { to_num(&ws) } else { 0.0 };
                    wc - ws <= wc * BP_LAUNCH_DEFER_EXEMPT_CLEARED_RATIO
                });
                JsVal::Bool(all_cleared)
            };
            let later_holders = later_ws
                .iter()
                .filter(|w| {
                    let wc = w_cum.get(*w).cloned().unwrap_or_else(jz);
                    let wc = if wc.js_truthy() { to_num(&wc) } else { 0.0 };
                    let ws = w_sell.get(*w).cloned().unwrap_or_else(jz);
                    let ws = if ws.js_truthy() { to_num(&ws) } else { 0.0 };
                    wc - ws >= wc * BP_LAUNCH_DEFER_EXEMPT_HOLD_RATIO
                })
                .count() as f64;
            let fam_block_pct: Option<f64> = if roster_famous.is_some()
                && js_gt(&exempt_win_buy_bnb, &jn(0.0))
            {
                let mut num = jz();
                for x in blk_buy.values() {
                    if x.fam && x.wallets.len() >= 2 {
                        num = js_add(&num, &x.bnb);
                    }
                }
                Some(to_fixed_num(
                    (100.0 * to_num(&num)) / to_num(&exempt_win_buy_bnb),
                    1,
                ))
            } else {
                None
            };
            let since_first_trade = match (first_trade_dt, t_end_opt) {
                (Some(ftd), Some(te)) => Some(to_fixed_num(te - ftd, 1)),
                _ => None,
            };
            Some(JsVal::object_pairs([
                ("bigBuyBnb", nv(tf(&big_buy_bnb, 4, "bigBuyBnb")?)),
                ("sinceFirstTradeSec", ov(since_first_trade)),
                ("minVsFloorPct", ov(launch_min_vs_floor_pct)),
                ("firstWaveCleared", first_wave_cleared),
                ("laterHolders", nv(later_holders)),
                ("famBlockPct", ov(fam_block_pct)),
            ]))
        }
    };

    // ── return 76 keys exact order ──
    let (swing_points, swing_legs, swing_high_count, swing_low_count, swing_last_dir,
         sec_since_swing_high, sec_since_swing_low, current_vs_swing_high, current_vs_swing_low,
         swing_rise_pct, swing_rise_sec, swing_max_ampl_pct) = match &swing {
        Some(s) => (
            s.points.clone(),
            s.legs.clone(),
            Some(s.high_count),
            Some(s.low_count),
            Some(s.last_dir.clone()),
            s.sec_since_high,
            s.sec_since_low,
            s.vs_high_pct,
            s.vs_low_pct,
            s.rise_pct,
            s.rise_sec,
            s.max_ampl_pct,
        ),
        None => (
            JsVal::Null,
            JsVal::Null,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
        ),
    };

    Ok(JsVal::object_pairs([
        ("tokenAgeSec", opt_from_opt(token_age_sec)),
        ("spanSec", opt_from_opt(span_sec)),
        ("currentVsAthPct", ov(current_vs_ath_pct)),
        ("secSinceAth", opt_from_opt(sec_since_ath)),
        ("madeHigh120", match made_high120 { Some(b) => JsVal::Bool(b), None => JsVal::Null }),
        ("chg5Pct", ov(chg5_pct)),
        ("chg10Pct", ov(chg10_pct)),
        ("chg30Pct", ov(chg30_pct)),
        ("maxChg5Pct", ov(max_chg5_pct)),
        ("maxDn5Pct", ov(max_dn5_pct)),
        ("nearMaxUp5Pct", ov(near_max_up5_pct)),
        ("nearMaxDn5Pct", ov(near_max_dn5_pct)),
        ("recentDip5Pct", ov(recent_dip5_pct)),
        ("recentDip5SecAgo", ov(recent_dip5_sec_ago)),
        ("recentDip5UnrecoveredPct", ov(recent_dip5_unrecovered_pct)),
        ("priceBuckets", JsVal::array(price_buckets)),
        ("swingPoints", swing_points),
        ("swingLegs", swing_legs),
        ("swingHighCount", ov(swing_high_count)),
        ("swingLowCount", ov(swing_low_count)),
        (
            "swingLastDir",
            match swing_last_dir {
                Some(v) => v,
                None => JsVal::Null,
            },
        ),
        ("secSinceSwingHigh", ov(sec_since_swing_high)),
        ("secSinceSwingLow", ov(sec_since_swing_low)),
        ("currentVsSwingHighPct", ov(current_vs_swing_high)),
        ("currentVsSwingLowPct", ov(current_vs_swing_low)),
        ("swingRisePct", ov(swing_rise_pct)),
        ("swingRiseSec", ov(swing_rise_sec)),
        ("swingMaxAmplPct", ov(swing_max_ampl_pct)),
        (
            "launchPriceBnb",
            match launch_price_bnb {
                Some(v) => v,
                None => JsVal::Null,
            },
        ),
        ("currentVsLaunchPct", ov(current_vs_launch_pct)),
        ("athVsLaunchPct", ov(ath_vs_launch_pct)),
        ("minVsLaunchPct", ov(min_vs_launch_pct)),
        ("curVsMinGapPct", ov(cur_vs_min_gap_pct)),
        (
            "launchCovered",
            match launch_covered {
                Some(b) => JsVal::Bool(b),
                None => JsVal::Null,
            },
        ),
        ("launchMinVsFloorPct", ov(launch_min_vs_floor_pct)),
        (
            "launchSquad",
            match launch_squad {
                Some(v) => v,
                None => JsVal::Null,
            },
        ),
        (
            "launchDefer",
            match launch_defer {
                Some(v) => v,
                None => JsVal::Null,
            },
        ),
        ("mcapBnb", ov(mcap_bnb)),
        ("mcapPeakBnb", ov(mcap_peak_bnb)),
        ("mcapFromPeakPct", ov(mcap_from_peak_pct)),
        ("holdersNow", ov(holders_now)),
        ("holdersDelta60", ov(holders_delta60)),
        ("win", win_obj),
        ("top1BuyPct60", ov(top1_buy_pct60)),
        ("top1SellPct60", ov(top1_sell_pct60)),
        ("routerBuyPct60", ov(router_buy_pct60)),
        ("halfTpmEarly", ov(half_tpm_early)),
        ("halfTpmLate", ov(half_tpm_late)),
        (
            "rateTrend",
            match rate_trend {
                Some(s) => JsVal::str(s),
                None => JsVal::Null,
            },
        ),
        (
            "burst5In120",
            match burst5_in120 {
                Some(v) => v,
                None => JsVal::Null,
            },
        ),
        (
            "bundledBlock",
            match bundled_block {
                Some(v) => v,
                None => JsVal::Null,
            },
        ),
        ("exactEqualBlockMaxWallets", nv(exact_equal_block_max_wallets)),
        (
            "exactEqualBlockClusters",
            JsVal::array(exact_equal_block_clusters),
        ),
        (
            "dumpBlock",
            match dump_block {
                Some(v) => v,
                None => JsVal::Null,
            },
        ),
        (
            "dump2Block",
            match dump2_block {
                Some(v) => v,
                None => JsVal::Null,
            },
        ),
        ("totalVolumeBnb", nv(total_volume_bnb)),
        ("bigHolderSellBnb60", ov(big_holder_sell_bnb60)),
        ("exitSellerCount60", opt_from_opt(exit_seller_count60)),
        (
            "bigHolderSellerMinBuyRatio60",
            ov(big_holder_seller_min_buy_ratio60),
        ),
        ("oversellBnb", ov(oversell_bnb)),
        ("oversellerN", opt_from_opt(overseller_n)),
        ("anchorWalletN", opt_from_opt(anchor_wallet_n)),
        ("oversellSecToAnchor", ov(oversell_sec_to_anchor)),
        ("arbBotHoldCircPct", ov(arb_bot_hold_circ_pct)),
        ("arbBotHolderN", opt_from_opt(arb_bot_holder_n)),
        ("activity", activity),
        ("chip", chip),
        ("openSeg", open_seg),
        ("firstBuyBnb", ov(first_buy_bnb)),
        ("firstBuySharePct", ov(first_buy_share_pct)),
        ("firstBuyDtSec", first_buy_dt_sec),
        ("firstBuyWallet", first_buy_wallet),
        (
            "phaseSplit",
            match phase_split {
                Some(v) => v,
                None => JsVal::Null,
            },
        ),
        ("famousTraces", famous_traces),
        ("burstWaveQuality", burst_wave_quality),
        ("famBurstWave", fam_burst_wave),
    ]))
}

/// Build full buy-point snapshot with a typed JS throw (preserves error name
/// for parity harnesses and service catch layers).
pub fn build_buy_point_snapshot_checked(
    rows: &JsVal,
    token_meta: &JsVal,
    options: &JsVal,
) -> Result<JsVal, JsThrowError> {
    let base = crate::cheat_snapshot::try_build_snapshot_from_rows(rows, token_meta, options)?;
    let roster_opt = prop(options, "famousRoster");
    let arb_opt = prop(options, "arbBotWallets");
    let buy_derived = compute_buy_point_derived(&base, &roster_opt, &arb_opt)?;
    let sig_raw = prop(options, "signalInfo");
    let signal_info = if sig_raw.js_truthy() {
        sig_raw
    } else {
        JsVal::Null
    };
    let burst_raw = prop(options, "cheatBurst");
    let cheat_burst = if burst_raw.js_truthy() {
        burst_raw
    } else {
        JsVal::Null
    };
    Ok(JsVal::object_from(vec![
        ("tokenMeta".to_string(), prop(&base, "tokenMeta")),
        ("anchor".to_string(), prop(&base, "anchor")),
        ("capped".to_string(), prop(&base, "capped")),
        ("dtBase".to_string(), prop(&base, "dtBase")),
        ("ticks".to_string(), prop(&base, "ticks")),
        ("wallets".to_string(), prop(&base, "wallets")),
        ("cheatDerived".to_string(), prop(&base, "derived")),
        ("buyDerived".to_string(), buy_derived),
        ("signalInfo".to_string(), signal_info),
        ("cheatBurst".to_string(), cheat_burst),
    ]))
}

/// Build full buy-point snapshot: `cheat_snapshot::build_snapshot_from_rows` +
/// `buyDerived` + `signalInfo` / `cheatBurst`.
pub fn build_buy_point_snapshot(
    rows: &JsVal,
    token_meta: &JsVal,
    options: &JsVal,
) -> Result<JsVal, String> {
    match build_buy_point_snapshot_checked(rows, token_meta, options) {
        Ok(v) => Ok(v),
        Err(e) => {
            if e.name == "TypeError" {
                Err(format!("TypeError: {}", e.message))
            } else {
                Err(e.message)
            }
        }
    }
}
