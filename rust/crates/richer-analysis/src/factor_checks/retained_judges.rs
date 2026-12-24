//! Retained BP judges (`factor-pre-buy-check.js` FP47a/FP47b/FP48).
//!
//! Pure functions over `buyDerived` (no snapshot/wallet use), migrated for
//! pointType / historical arms / parameterised tests. NOT wired back into the
//! FP or BP gate chain (Lead ruling; authoritative migration owner is
//! `factor-checks.md` retained_judges). No DB / network / clock.

use richer_strategy::JsVal;

use crate::jsutil::prop;

// ── FP47a malicious_dump constants ──
pub const MD_MIN_SELL_BNB: f64 = 0.5;
pub const MD_MIN_DROP_PCT: f64 = -10.0;
pub const MD_MIN_SELLERS: f64 = 4.0;
pub const MD_MAX_FOLLOW_RATIO: f64 = 0.5;
pub const MD_WHALE_MIN_SELL_BNB: f64 = 1.0;
pub const MD_WHALE_MIN_TOP_SELLER_PCT: f64 = 30.0;
pub const MD_ANCHOR_MAX_SEC: f64 = 10.0;
pub const MD_ANCHOR_MAX_BUY_RATIO: f64 = 0.30;
pub const MD_TOTAL_VOLUME_EXEMPT_BNB: f64 = 20.0;

// ── FP47b crash numeric constants ──
pub const CRASH_CHG5_DEEP: f64 = -10.0;
pub const CRASH_CHG_SAME_DEPTH_GAP: f64 = 5.0;
pub const SWING_NEAR_SEC: f64 = 60.0;
pub const SWING_VS_HIGH_PCT: f64 = -25.0;
pub const SWING_RISE_MIN_SEC: f64 = 60.0;
pub const SWING_RISE_MIN_PCT: f64 = 20.0;
pub const DIP_WAVE_PCT: f64 = -15.0;
pub const DIP_UNRECOVERED_PCT: f64 = -20.0;
pub const DIP_MAX_SEC_AGO: f64 = 30.0;
pub const DIP5_MIN_PCT: f64 = -18.0;
pub const ARM_A_TAIL_SELL_BNB: f64 = 0.4;
pub const ARM_A_DUST_BUY_BNB: f64 = 0.1;
pub const ARM_A_MIN_BUY_N: f64 = 3.0;
pub const ARM_A_BIG_SINGLE: f64 = 0.19;
pub const ARM_A_NEAR_BUY_BNB: f64 = 0.5;

// ── FP48 crash form constants ──
pub const CRASHFORM_VS_ATH_MAX: f64 = -25.0;
pub const CRASHFORM_CHG30_MAX: f64 = -25.0;
pub const CRASHFORM_NEAR_DN5_MAX: f64 = -15.0;
pub const CRASHFORM_MIN_GAP_MAX: f64 = 2.0;
pub const CRASHFORM_CHG5_MAX: f64 = -1.5;
pub const CRASHFORM_TAIL_BUY_N_MAX: f64 = 0.0;

fn fin(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(n) if n.is_finite() => Some(*n),
        _ => None,
    }
}

fn opt_num(v: Option<f64>) -> JsVal {
    match v {
        Some(n) => JsVal::Number(n),
        None => JsVal::Null,
    }
}

/// JS `v && v[key]` (falsy `v` short-circuits to `v` itself).
fn and_prop(v: &JsVal, key: &str) -> JsVal {
    if v.js_truthy() {
        prop(v, key)
    } else {
        v.clone()
    }
}

/// `const act = (bd && bd.activity) || {};`
fn activity_of(bd: &JsVal) -> JsVal {
    let candidate = and_prop(bd, "activity");
    if candidate.js_truthy() {
        candidate
    } else {
        JsVal::object()
    }
}

fn truthy_or_null(v: JsVal) -> Option<JsVal> {
    if v.js_truthy() {
        Some(v)
    } else {
        None
    }
}

// ═══════════════════════════════════════════════════════════════════
// judgeMaliciousDump (FP47a)
// ═══════════════════════════════════════════════════════════════════

fn md_trace_base() -> Vec<(String, JsVal)> {
    vec![
        ("row".to_string(), JsVal::Null),
        ("sellBnb".to_string(), JsVal::Null),
        ("dropPct".to_string(), JsVal::Null),
        ("sellers".to_string(), JsVal::Null),
        ("followBuyRatio".to_string(), JsVal::Null),
        ("followBuyBnb".to_string(), JsVal::Null),
        ("secToAnchor".to_string(), JsVal::Null),
        ("topSellerPct".to_string(), JsVal::Null),
        ("followKind".to_string(), JsVal::Null),
    ]
}

fn md_result(hit: bool, branch: JsVal, exempt: JsVal, trace: Vec<(String, JsVal)>) -> JsVal {
    JsVal::object_pairs([
        ("hit", JsVal::Bool(hit)),
        ("branch", branch),
        ("exempt", exempt),
        ("trace", JsVal::object_from(trace)),
    ])
}

fn follow_kind_of(row: &JsVal) -> Option<&'static str> {
    let ratio = fin(&prop(row, "followBuyRatio"));
    if let Some(r) = ratio {
        return if r < MD_MAX_FOLLOW_RATIO {
            Some("ratio")
        } else {
            None
        };
    }
    let sec = fin(&prop(row, "secToAnchor"));
    if let Some(s) = sec {
        if s < MD_ANCHOR_MAX_SEC {
            let buy = fin(&prop(row, "followBuyBnb"));
            let sell = fin(&prop(row, "sellBnb"));
            let (Some(b), Some(sv)) = (buy, sell) else {
                return None;
            };
            if sv <= 0.0 {
                return None;
            }
            return if b / sv < MD_ANCHOR_MAX_BUY_RATIO {
                Some("anchor")
            } else {
                None
            };
        }
    }
    None
}

fn assess_dump(row: Option<&JsVal>) -> Option<(&'static str, &'static str)> {
    let row = row?;
    let sell = fin(&prop(row, "sellBnb"))?;
    let drop = fin(&prop(row, "dropPct"))?;
    let sellers = fin(&prop(row, "sellers"))?;
    let follow_kind = follow_kind_of(row)?;
    let legs =
        sell >= MD_MIN_SELL_BNB && drop <= MD_MIN_DROP_PCT && sellers >= MD_MIN_SELLERS;
    let top = fin(&prop(row, "topSellerPct"));
    let whale = sell >= MD_WHALE_MIN_SELL_BNB
        && top.map(|t| t >= MD_WHALE_MIN_TOP_SELLER_PCT).unwrap_or(false);
    if !legs && !whale {
        return None;
    }
    let kind = if whale && !legs {
        "whale"
    } else if whale {
        "legs_whale"
    } else {
        "legs"
    };
    Some((kind, follow_kind))
}

/// `judgeMaliciousDump(bd)`.
pub fn judge_malicious_dump(bd: &JsVal) -> JsVal {
    if !bd.js_truthy() {
        return md_result(false, JsVal::Null, JsVal::Null, md_trace_base());
    }
    let d1 = truthy_or_null(prop(bd, "dumpBlock"));
    let d2 = truthy_or_null(prop(bd, "dump2Block"));
    let a1 = assess_dump(d1.as_ref());
    let a2 = assess_dump(d2.as_ref());
    if a1.is_none() && a2.is_none() {
        return md_result(false, JsVal::Null, JsVal::Null, md_trace_base());
    }
    let tv = fin(&prop(bd, "totalVolumeBnb"));
    let r1 = d1
        .as_ref()
        .and_then(|d| fin(&prop(d, "followBuyRatio")));
    let r2 = d2
        .as_ref()
        .and_then(|d| fin(&prop(d, "followBuyRatio")));
    let has_dump_row = d1.is_some() || d2.is_some();
    let obs_blocked = has_dump_row && r1.is_none() && r2.is_none();
    if let Some(tv_val) = tv {
        if tv_val >= MD_TOTAL_VOLUME_EXEMPT_BNB && !obs_blocked {
            let mut trace = md_trace_base();
            trace.push(("totalVolumeBnb".to_string(), JsVal::Number(tv_val)));
            return md_result(false, JsVal::Null, JsVal::str("dump_total_volume"), trace);
        }
    }
    let use_pair = a2.is_some();
    let row: &JsVal = if use_pair {
        match d2.as_ref() {
            Some(v) => v,
            None => return md_result(false, JsVal::Null, JsVal::Null, md_trace_base()),
        }
    } else {
        match d1.as_ref() {
            Some(v) => v,
            None => return md_result(false, JsVal::Null, JsVal::Null, md_trace_base()),
        }
    };
    let (kind, follow_kind) = match a2.or(a1) {
        Some(v) => v,
        None => return md_result(false, JsVal::Null, JsVal::Null, md_trace_base()),
    };
    let trace = vec![
        (
            "row".to_string(),
            JsVal::str(if use_pair { "pair" } else { "single" }),
        ),
        (
            "sellBnb".to_string(),
            opt_num(fin(&prop(row, "sellBnb"))),
        ),
        (
            "dropPct".to_string(),
            opt_num(fin(&prop(row, "dropPct"))),
        ),
        (
            "sellers".to_string(),
            opt_num(fin(&prop(row, "sellers"))),
        ),
        (
            "followBuyRatio".to_string(),
            opt_num(fin(&prop(row, "followBuyRatio"))),
        ),
        (
            "followBuyBnb".to_string(),
            opt_num(fin(&prop(row, "followBuyBnb"))),
        ),
        (
            "secToAnchor".to_string(),
            opt_num(fin(&prop(row, "secToAnchor"))),
        ),
        (
            "topSellerPct".to_string(),
            opt_num(fin(&prop(row, "topSellerPct"))),
        ),
        ("followKind".to_string(), JsVal::str(follow_kind)),
    ];
    let branch = format!(
        "{}_{}{}",
        if use_pair { "pair" } else { "single" },
        kind,
        if follow_kind == "anchor" {
            "_anchor"
        } else {
            ""
        }
    );
    md_result(true, JsVal::String(branch), JsVal::Null, trace)
}

// ═══════════════════════════════════════════════════════════════════
// judgeCrashNumeric (FP47b)
// ═══════════════════════════════════════════════════════════════════

struct CrashNumericTrace {
    chg5_pct: Option<f64>,
    chg10_pct: Option<f64>,
    sec_since_swing_high: Option<f64>,
    current_vs_swing_high_pct: Option<f64>,
    swing_rise_sec: Option<f64>,
    swing_rise_pct: Option<f64>,
    recent_dip5_pct: Option<f64>,
    recent_dip5_sec_ago: Option<f64>,
    recent_dip5_unrecovered_pct: Option<f64>,
    near_tail5_buy_n: Option<f64>,
    near_tail10_buy_bnb: Option<f64>,
    near_tail10_sell_bnb: Option<f64>,
    win120_buy_bnb: Option<f64>,
    win120_max_buy_bnb: Option<f64>,
    win120_sell_bnb: Option<f64>,
}

impl CrashNumericTrace {
    fn new() -> Self {
        Self {
            chg5_pct: None,
            chg10_pct: None,
            sec_since_swing_high: None,
            current_vs_swing_high_pct: None,
            swing_rise_sec: None,
            swing_rise_pct: None,
            recent_dip5_pct: None,
            recent_dip5_sec_ago: None,
            recent_dip5_unrecovered_pct: None,
            near_tail5_buy_n: None,
            near_tail10_buy_bnb: None,
            near_tail10_sell_bnb: None,
            win120_buy_bnb: None,
            win120_max_buy_bnb: None,
            win120_sell_bnb: None,
        }
    }
    fn to_js(&self) -> JsVal {
        JsVal::object_pairs([
            ("chg5Pct", opt_num(self.chg5_pct)),
            ("chg10Pct", opt_num(self.chg10_pct)),
            ("secSinceSwingHigh", opt_num(self.sec_since_swing_high)),
            (
                "currentVsSwingHighPct",
                opt_num(self.current_vs_swing_high_pct),
            ),
            ("swingRiseSec", opt_num(self.swing_rise_sec)),
            ("swingRisePct", opt_num(self.swing_rise_pct)),
            ("recentDip5Pct", opt_num(self.recent_dip5_pct)),
            ("recentDip5SecAgo", opt_num(self.recent_dip5_sec_ago)),
            (
                "recentDip5UnrecoveredPct",
                opt_num(self.recent_dip5_unrecovered_pct),
            ),
            ("nearTail5BuyN", opt_num(self.near_tail5_buy_n)),
            ("nearTail10BuyBnb", opt_num(self.near_tail10_buy_bnb)),
            ("nearTail10SellBnb", opt_num(self.near_tail10_sell_bnb)),
            ("win120BuyBnb", opt_num(self.win120_buy_bnb)),
            ("win120MaxBuyBnb", opt_num(self.win120_max_buy_bnb)),
            ("win120SellBnb", opt_num(self.win120_sell_bnb)),
        ])
    }
}

fn cn_result(hit: bool, branch: JsVal, trace: &CrashNumericTrace) -> JsVal {
    JsVal::object_pairs([
        ("hit", JsVal::Bool(hit)),
        ("branch", branch),
        ("trace", trace.to_js()),
    ])
}

/// `judgeCrashNumeric(bd)`.
pub fn judge_crash_numeric(bd: &JsVal) -> JsVal {
    let mut trace = CrashNumericTrace::new();
    if !bd.js_truthy() {
        return cn_result(false, JsVal::Null, &trace);
    }
    let act = activity_of(bd);
    let chg5 = fin(&prop(bd, "chg5Pct"));
    let chg10 = fin(&prop(bd, "chg10Pct"));
    let unrecovered = fin(&prop(bd, "recentDip5UnrecoveredPct"));
    let tail_buy_bnb = fin(&prop(&act, "nearTail10BuyBnb"));
    let tail_sell_bnb = fin(&prop(&act, "nearTail10SellBnb"));
    let tail_buy_n = fin(&prop(&act, "nearTail10BuyN"));
    let tail5_buy_n = fin(&prop(&act, "nearTail5BuyN"));
    trace.chg5_pct = chg5;
    trace.chg10_pct = chg10;
    trace.recent_dip5_unrecovered_pct = unrecovered;
    trace.near_tail5_buy_n = tail5_buy_n;
    trace.near_tail10_buy_bnb = tail_buy_bnb;
    trace.near_tail10_sell_bnb = tail_sell_bnb;

    // ① rebound kit -> pass
    if let (Some(c5), Some(ur)) = (chg5, unrecovered) {
        if c5 > 0.0 && ur > DIP_UNRECOVERED_PCT {
            return cn_result(false, JsVal::str("rebound_kit"), &trace);
        }
    }
    let momentum_crash = match (chg5, chg10) {
        (Some(c5), Some(c10)) => {
            c5 <= CRASH_CHG5_DEEP && (c5 - c10).abs() <= CRASH_CHG_SAME_DEPTH_GAP
        }
        _ => false,
    };
    let rise_sec = fin(&prop(bd, "swingRiseSec"));
    let rise_pct = fin(&prop(bd, "swingRisePct"));
    let rise_leg = match (rise_sec, rise_pct) {
        (Some(rs), Some(rp)) => rs >= SWING_RISE_MIN_SEC && rp >= SWING_RISE_MIN_PCT,
        _ => false,
    };
    let sec_since_swing_high = fin(&prop(bd, "secSinceSwingHigh"));
    let current_vs_swing_high_pct = fin(&prop(bd, "currentVsSwingHighPct"));
    let swing_crash = rise_leg
        && sec_since_swing_high
            .map(|v| v <= SWING_NEAR_SEC)
            .unwrap_or(false)
        && current_vs_swing_high_pct
            .map(|v| v <= SWING_VS_HIGH_PCT)
            .unwrap_or(false);
    let dip_pct = fin(&prop(bd, "recentDip5Pct"));
    let dip_sec_ago = fin(&prop(bd, "recentDip5SecAgo"));
    let wave_aftermath = rise_leg
        && dip_pct.map(|v| v <= DIP_WAVE_PCT).unwrap_or(false)
        && dip_sec_ago.map(|v| v <= DIP_MAX_SEC_AGO).unwrap_or(false)
        && unrecovered
            .map(|v| v <= DIP_UNRECOVERED_PCT)
            .unwrap_or(false);
    trace.sec_since_swing_high = sec_since_swing_high;
    trace.current_vs_swing_high_pct = current_vs_swing_high_pct;
    trace.swing_rise_sec = rise_sec;
    trace.swing_rise_pct = rise_pct;
    trace.recent_dip5_pct = dip_pct;
    trace.recent_dip5_sec_ago = dip_sec_ago;
    if momentum_crash || swing_crash || wave_aftermath {
        let branch = if momentum_crash {
            "momentum"
        } else if swing_crash {
            "swing"
        } else {
            "wave_aftermath"
        };
        return cn_result(true, JsVal::str(branch), &trace);
    }
    let dip_deep = dip_pct
        .map(|v| v <= DIP5_MIN_PCT)
        .unwrap_or(false)
        && dip_sec_ago
            .map(|v| v <= DIP_MAX_SEC_AGO)
            .unwrap_or(false);
    let tail_buy_present = tail_buy_n
        .map(|v| v >= ARM_A_MIN_BUY_N)
        .unwrap_or(false)
        && tail_buy_bnb
            .map(|v| v >= ARM_A_DUST_BUY_BNB)
            .unwrap_or(false);
    if dip_deep {
        if tail_buy_present {
            return cn_result(false, JsVal::str("arm_b_buyforce"), &trace);
        }
        if unrecovered
            .map(|v| v <= DIP_UNRECOVERED_PCT)
            .unwrap_or(false)
        {
            return cn_result(true, JsVal::str("arm_b"), &trace);
        }
        return cn_result(false, JsVal::str("arm_b_pass"), &trace);
    }
    if let Some(c5) = chg5 {
        if c5 < 0.0 {
            let win = and_prop(bd, "win");
            let w120_raw = and_prop(&win, "120");
            let w120 = if w120_raw.js_truthy() {
                w120_raw
            } else {
                JsVal::object()
            };
            let w120_buy = fin(&prop(&w120, "buyBnb"));
            let w120_max = fin(&prop(&w120, "maxBuyBnb"));
            let w120_sell = fin(&prop(&w120, "sellBnb"));
            trace.win120_buy_bnb = w120_buy;
            trace.win120_max_buy_bnb = w120_max;
            trace.win120_sell_bnb = w120_sell;
            let near_swap = w120_buy
                .map(|v| v >= ARM_A_NEAR_BUY_BNB)
                .unwrap_or(false)
                && w120_max
                    .map(|v| v >= ARM_A_BIG_SINGLE)
                    .unwrap_or(false);
            if !near_swap {
                let tail_buy_dead = tail_buy_bnb
                    .map(|v| v < ARM_A_DUST_BUY_BNB)
                    .unwrap_or(false);
                let tail5_dead = matches!(tail5_buy_n, Some(v) if v == 0.0);
                let tail_sell_strong = tail_sell_bnb
                    .map(|v| v >= ARM_A_TAIL_SELL_BNB)
                    .unwrap_or(false);
                let tail_arm = (tail_buy_dead || tail5_dead) && tail_sell_strong;
                let near_buy_dead = match (w120_buy, w120_sell) {
                    (Some(b), Some(s)) => {
                        (b == 0.0
                            || w120_max
                                .map(|m| m < ARM_A_BIG_SINGLE)
                                .unwrap_or(false))
                            && s >= ARM_A_TAIL_SELL_BNB
                    }
                    _ => false,
                };
                if tail_arm || near_buy_dead {
                    return cn_result(true, JsVal::str("arm_a"), &trace);
                }
            }
        }
    }
    cn_result(false, JsVal::str("pass"), &trace)
}

// ═══════════════════════════════════════════════════════════════════
// judgeCrashForm (FP48)
// ═══════════════════════════════════════════════════════════════════

/// `judgeCrashForm(bd)`.
pub fn judge_crash_form(bd: &JsVal) -> JsVal {
    let act = activity_of(bd);
    let chg5 = fin(&and_prop(bd, "chg5Pct"));
    let chg30 = fin(&and_prop(bd, "chg30Pct"));
    let vs_ath = fin(&and_prop(bd, "currentVsAthPct"));
    let near_dn5 = fin(&and_prop(bd, "nearMaxDn5Pct"));
    let min_gap = fin(&and_prop(bd, "curVsMinGapPct"));
    let dip5 = fin(&and_prop(bd, "recentDip5Pct"));
    let tail_buy_n = fin(&prop(&act, "nearTail10BuyN"));
    let tail_sell_bnb = fin(&prop(&act, "nearTail10SellBnb"));
    let trace = JsVal::object_pairs([
        ("chg5Pct", opt_num(chg5)),
        ("chg30Pct", opt_num(chg30)),
        ("currentVsAthPct", opt_num(vs_ath)),
        ("nearMaxDn5Pct", opt_num(near_dn5)),
        ("curVsMinGapPct", opt_num(min_gap)),
        ("recentDip5Pct", opt_num(dip5)),
        ("nearTail10BuyN", opt_num(tail_buy_n)),
        ("nearTail10SellBnb", opt_num(tail_sell_bnb)),
    ]);
    let mk = |hit: bool, branch: &str| {
        JsVal::object_pairs([
            ("hit", JsVal::Bool(hit)),
            ("branch", JsVal::str(branch)),
            ("trace", trace.clone()),
        ])
    };
    if !bd.js_truthy() {
        return mk(false, "no_snapshot");
    }
    let (Some(c5), Some(d5), Some(tbn), Some(tsb)) = (chg5, dip5, tail_buy_n, tail_sell_bnb)
    else {
        return mk(false, "anchors_missing");
    };
    let hint = vs_ath.map(|v| v <= CRASHFORM_VS_ATH_MAX).unwrap_or(false)
        || chg30.map(|v| v <= CRASHFORM_CHG30_MAX).unwrap_or(false)
        || near_dn5
            .map(|v| v <= CRASHFORM_NEAR_DN5_MAX)
            .unwrap_or(false)
        || min_gap
            .map(|v| v <= CRASHFORM_MIN_GAP_MAX)
            .unwrap_or(false);
    if !hint {
        return mk(false, "no_hint");
    }
    if c5 > CRASHFORM_CHG5_MAX {
        return mk(false, "rebounding");
    }
    if tbn > CRASHFORM_TAIL_BUY_N_MAX {
        return mk(false, "turnover_present");
    }
    if !(tsb > 0.0) {
        return mk(false, "no_sell");
    }
    let _ = d5;
    mk(true, "crash_form")
}
