//! Buy-point snapshot primitives (`src/market-analysis/buy-point-snapshot.js` L32–182).
//!
//! Pure functions: exported constants, `bpTEndOf`, `bpInWin`, `detectSwings`.
//! Zero DB / zero network / no clock.

use richer_strategy::JsVal;

use crate::jsutil::prop;

/// Near-window widths (seconds): 30 / 60 / 120.
pub const BP_WINDOWS: [f64; 3] = [30.0, 60.0, 120.0];
/// Top-N positive-net token holders for the sell-pressure anchor.
pub const BP_TOP_HOLDER_N: f64 = 5.0;
/// T230/FP45 turnover self-proof dust line (BNB).
pub const BP_TURNOVER_SELL_DUST_BNB: f64 = 0.005;
/// Burst sliding-window width (seconds).
pub const BP_BURST_SEC: f64 = 5.0;
/// Price trajectory bucket count.
pub const BP_PRICE_BUCKETS: f64 = 20.0;
/// Launch coverage tolerance (seconds): earliest dt <= this means birth segment covered.
pub const BP_LAUNCH_COVER_TOL: f64 = 90.0;
/// T197/FP29 oversell wallet min sell BNB.
pub const BP_OVERSELL_WALLET_MIN_BNB: f64 = 0.3;
/// T197/FP29 oversell sell/buy ratio.
pub const BP_OVERSELL_BUY_RATIO: f64 = 1.5;
/// T180 launch-squad birth window (seconds).
pub const BP_LAUNCH_SQUAD_WIN_SEC: f64 = 90.0;
/// T180 launch-squad wallet dust line (BNB).
pub const BP_LAUNCH_SQUAD_DUST_BNB: f64 = 0.015;
/// T180 launch-squad first-wave span (seconds).
pub const BP_LAUNCH_SQUAD_WAVE_SEC: f64 = 2.0;
/// T180 launch-squad same-block dust wallet count line.
pub const BP_LAUNCH_SQUAD_BLOCK_WALLETS: f64 = 5.0;
/// T201 launch-defer dust tick line (BNB).
pub const BP_LAUNCH_DEFER_MIN_TICK_BNB: f64 = 0.001;
/// T201 launch-defer same-block uniform dust line (BNB).
pub const BP_LAUNCH_DEFER_UNIFORM_DUST_BNB: f64 = 0.01;
/// T201 launch-defer big-buy line (BNB).
pub const BP_LAUNCH_DEFER_BIG_BUY_BNB: f64 = 0.19;
/// FP42/JG-32f exempt first-wave window (seconds).
pub const BP_LAUNCH_DEFER_EXEMPT_FIRST_WAVE_SEC: f64 = 10.0;
/// FP42/JG-32f exempt first-wave min cumulative buy (BNB).
pub const BP_LAUNCH_DEFER_EXEMPT_WAVE_BNB: f64 = 0.1;
/// FP42/JG-32f first-wave cleared ratio.
pub const BP_LAUNCH_DEFER_EXEMPT_CLEARED_RATIO: f64 = 0.1;
/// FP42/JG-32f later-wave hold ratio.
pub const BP_LAUNCH_DEFER_EXEMPT_HOLD_RATIO: f64 = 0.5;
/// Swing confirmation threshold (%) — shared with FA zigzag core.
pub const BP_SWING_THRESHOLD_PCT: f64 = richer_core::fa_pure_monitors::BP_SWING_THRESHOLD_PCT;
/// Opening-segment width (seconds).
pub const BP_OPEN_SEG_SEC: f64 = 30.0;
/// Opening-segment big-buy line (BNB).
pub const BP_OPEN_BIG_BUY_BNB: f64 = 0.3;
/// Anchor-tail fixed sub-window (seconds).
pub const BP_TAIL_SEC: f64 = 5.0;
/// Entry-shape near segment width (seconds).
pub const BP_NEAR_SPEED_SEC: f64 = 120.0;
/// BP72 recent-dip domain width (seconds).
pub const BP_RECENT_DIP_SEC: f64 = 30.0;
/// BP77 equal-amount stuffing dust line (BNB).
pub const BP_STUFF_DUST_BNB: f64 = 0.001;
/// BP77 dump block prefilter min sell BNB.
pub const BP_DUMP_MIN_SELL_BNB: f64 = 0.3;
/// BP77 dump block prefilter min drop % (absolute).
pub const BP_DUMP_MIN_DROP_PCT: f64 = 8.0;
/// BP77 dump follow observation window (seconds).
pub const BP_DUMP_FOLLOW_SEC: f64 = 60.0;
/// BP77 dump follow minimum observation before ratio is valid (seconds).
pub const BP_DUMP_FOLLOW_MIN_OBS_SEC: f64 = 10.0;
/// BP88 dump boundary staleness (seconds).
pub const BP_DUMP_MAX_SEC_TO_ANCHOR: f64 = 120.0;
/// BP79 phase-split buy dust line (BNB).
pub const BP_PHASE_BUY_DUST_BNB: f64 = 0.05;
/// BP79 phase-split sell dust line (BNB).
pub const BP_PHASE_SELL_DUST_BNB: f64 = 0.01;
/// BP_FAM burst stall threshold (seconds).
pub const BP_FAM_BURST_STALL_SEC: f64 = 30.0;
/// BP_FAM burst tail gap threshold (seconds).
pub const BP_FAM_BURST_TAIL_GAP_SEC: f64 = 5.0;
/// BP_FAM burst mirror dust line (BNB).
pub const BP_FAM_BURST_MIRROR_DUST_BNB: f64 = 0.001;
/// T174 burst wave window (seconds).
pub const BP_BURST_WAVE_WIN_SEC: f64 = 60.0;
/// T174 burst whale line (BNB).
pub const BP_BURST_WHALE_BNB: f64 = 0.15;

/// Module export names in JS order (`Object.keys(buyPointSnapshot)`).
pub const SNAPSHOT_EXPORT_NAMES: [&str; 17] = [
    "buildBuyPointSnapshot",
    "computeBuyPointDerived",
    "bpTEndOf",
    "bpInWin",
    "BP_WINDOWS",
    "BP_TOP_HOLDER_N",
    "BP_BURST_SEC",
    "BP_PRICE_BUCKETS",
    "BP_SWING_THRESHOLD_PCT",
    "BP_OPEN_SEG_SEC",
    "BP_OPEN_BIG_BUY_BNB",
    "BP_TAIL_SEC",
    "BP_PHASE_BUY_DUST_BNB",
    "BP_PHASE_SELL_DUST_BNB",
    "BP_BURST_WAVE_WIN_SEC",
    "BP_BURST_WHALE_BNB",
    "detectSwings",
];

fn items(v: &JsVal) -> &[JsVal] {
    match v {
        JsVal::Array(a) => a.as_slice(),
        _ => &[],
    }
}

/// `t.dt` numeric conversion while preserving JS nullish-vs-NaN distinctions.
fn dt_raw(t: &JsVal) -> JsVal {
    prop(t, "dt")
}

/// `bpTEndOf(ticks)`: anchor end = max dt; `null` when no non-nullish dt.
///
/// Strict JS quirk: only null/undefined are skipped; the first non-nullish NaN
/// dt sets `tEnd = NaN` and later finite values cannot replace it (`NaN > NaN`
/// and `finite > NaN` are both false).
pub fn bp_t_end_of(ticks: &JsVal) -> JsVal {
    let mut has: bool = false;
    let mut t_end: f64 = 0.0;
    for t in items(ticks) {
        let d = dt_raw(t);
        let dv = match &d {
            JsVal::Null | JsVal::Undefined => continue,
            JsVal::Number(n) => *n,
            other => other.js_to_number(),
        };
        if !has || dv > t_end {
            has = true;
            t_end = dv;
        }
    }
    if has {
        JsVal::Number(t_end)
    } else {
        JsVal::Null
    }
}

/// `bpInWin(t, tEnd, W)`: half-open window `(tEnd - W, tEnd]`.
/// NaN `dt`/`tEnd` comparisons are always false (not included in window).
pub fn bp_in_win(t: &JsVal, t_end: &JsVal, w: f64) -> bool {
    if matches!(t_end, JsVal::Null) {
        return false;
    }
    let te = match t_end {
        JsVal::Number(n) => *n,
        other => other.js_to_number(),
    };
    let d = dt_raw(t);
    let dt = match d {
        JsVal::Null | JsVal::Undefined => return false,
        JsVal::Number(n) => n,
        other => other.js_to_number(),
    };
    dt > te - w && dt <= te
}

fn price_bnb(t: &JsVal) -> f64 {
    prop(t, "priceBnb").js_to_number()
}

fn point_obj(dt: JsVal, price: JsVal, kind: &str) -> JsVal {
    JsVal::object_pairs([
        ("dt", dt),
        ("price", price),
        ("kind", JsVal::str(kind)),
    ])
}

fn empty_swings() -> JsVal {
    JsVal::object_pairs([
        ("points", JsVal::array(Vec::new())),
        ("legs", JsVal::array(Vec::new())),
        ("lastDir", JsVal::Null),
        ("ext", JsVal::Null),
    ])
}

/// Zigzag swing detection (`detectSwings(rel, thrPct)`), delegating to the shared
/// `richer_core::fa_pure_monitors::detect_swings_core` (same core as FA zigzag).
///
/// `rel` elements carry `priceBnb`/`dt`; points are `{dt, price, kind}`,
/// `legs` are `{fromDt, toDt, amplPct}`; `ext` is the current extreme tick
/// (original element clone). JS `thrPct` has no default parameter: omitted
/// (`None`) means `undefined` -> every threshold comparison is false (`NaN`).
pub fn detect_swings(rel: &JsVal, thr_pct: Option<f64>) -> JsVal {
    let arr = items(rel);
    if arr.len() < 2 {
        return empty_swings();
    }
    let thr = thr_pct.unwrap_or(f64::NAN);
    let mut pts: Vec<(f64, f64)> = Vec::with_capacity(arr.len());
    for t in arr.iter() {
        let dt = dt_raw(t).js_to_number();
        let price = price_bnb(t);
        pts.push((dt, price));
    }
    let core = richer_core::fa_pure_monitors::detect_swings_core(&pts, thr);
    let mut points: Vec<JsVal> = Vec::with_capacity(core.points.len());
    for p in core.points.iter() {
        let kind = match p.kind {
            richer_core::fa_pure_monitors::SwingKind::High => "high",
            richer_core::fa_pure_monitors::SwingKind::Low => "low",
        };
        points.push(point_obj(JsVal::Number(p.dt), JsVal::Number(p.price), kind));
    }
    let mut legs: Vec<JsVal> = Vec::with_capacity(core.legs.len());
    for l in core.legs.iter() {
        legs.push(JsVal::object_pairs([
            ("fromDt", JsVal::Number(l.from_dt)),
            ("toDt", JsVal::Number(l.to_dt)),
            ("amplPct", JsVal::Number(l.ampl_pct)),
        ]));
    }
    let ext = match core.ext_index {
        Some(idx) => arr.get(idx).cloned().unwrap_or(JsVal::Null),
        None => JsVal::Null,
    };
    let last_dir = match core.last_dir {
        Some(d) => JsVal::Number(d as f64),
        None => JsVal::Null,
    };
    JsVal::object_pairs([
        ("points", JsVal::array(points)),
        ("legs", JsVal::array(legs)),
        ("lastDir", last_dir),
        ("ext", ext),
    ])
}
