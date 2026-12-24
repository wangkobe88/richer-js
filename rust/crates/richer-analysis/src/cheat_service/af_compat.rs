//! AF3 default judge + `actFrontRoute` compatibility seam.
//!
//! NOTE: The authoritative AF3 rule table is owned by `factor-checks.md` §3.5
//! (`act_judge.rs`/`act_front.rs`). Until that module lands in this crate, this
//! file provides the exact AF3 semantics consumed by `CheatCheckService` default
//! factor judging (`judgeActFrontFactorFull` / `judgeActFrontFactor`) and route
//! selection; it is the single place to switch over to the owner module later.

use richer_strategy::JsVal;

pub const ACT_JUDGE_VERSION: &str = "AF3";
pub const BURST_WAVE_MIN_BNB: f64 = 0.29;
pub const BURST_WAVE_AVG_MIN_BNB: f64 = 0.03;
pub const BURST_WAVE_MAX_SEC_SINCE_END: f64 = 45.0;

fn num(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(n) if n.is_finite() => Some(*n),
        _ => None,
    }
}

fn nv(v: Option<f64>) -> JsVal {
    match v {
        Some(x) => JsVal::Number(x),
        None => JsVal::Null,
    }
}

fn is_str(v: &JsVal, s: &str) -> bool {
    matches!(v, JsVal::String(x) if x == s)
}

/// `actFrontRoute(act, burst, wash, coldStage = false, stallRestart = false)`.
pub fn act_front_route(
    act: &JsVal,
    burst: &JsVal,
    wash: &JsVal,
    cold_stage: &JsVal,
    stall_restart: &JsVal,
) -> &'static str {
    if is_str(act, "low") || is_str(act, "ultra") {
        if burst.js_truthy() {
            return "burst_exempt";
        }
        if is_str(act, "low") && stall_restart.js_truthy() {
            return "restart_exempt";
        }
        if is_str(act, "low") && cold_stage.js_truthy() {
            return "mid_full";
        }
        return if is_str(act, "low") {
            "reject_low"
        } else {
            "reject_ultra"
        };
    }
    if is_str(act, "high") {
        return if is_str(wash, "strong") {
            "reject_wash"
        } else {
            "high_skip"
        };
    }
    "mid_full"
}

/// `judgeStallBurstWave(derived)` → `"burst"` | `"none"`.
pub fn judge_stall_burst_wave(derived: &JsVal) -> &'static str {
    let get = |k: &str| num(&derived.prop(k));
    if get("burstLastGapSec").is_none() {
        return "none";
    }
    let wave_buy = match get("burstExitWaveBuyBnb") {
        Some(v) => v,
        None => return "none",
    };
    let wave_wallets = match get("burstExitWaveWallets") {
        Some(v) => v,
        None => return "none",
    };
    if wave_buy <= 0.0 || wave_wallets < 2.0 {
        return "none";
    }
    if wave_buy < BURST_WAVE_MIN_BNB {
        return "none";
    }
    if let Some(avg) = get("burstWaveWalletAvgBnb") {
        if avg < BURST_WAVE_AVG_MIN_BNB {
            return "none";
        }
    }
    if let Some(since) = get("burstSecSinceWaveEnd") {
        if since > BURST_WAVE_MAX_SEC_SINCE_END {
            return "none";
        }
    }
    if let Some(win_net) = get("burstWaveNetBnb") {
        if win_net < 0.0 {
            return "none";
        }
    }
    if let Some(wallet_net) = get("burstWaveWalletNetBnb") {
        if wallet_net < 0.0 {
            return "none";
        }
    }
    "burst"
}

fn act_order(act: &str) -> i32 {
    match act {
        "low" => 0,
        "mid" => 1,
        "high" => 2,
        "ultra" => 3,
        _ => -1,
    }
}

fn trace_val(derived: &JsVal, k: &str) -> JsVal {
    nv(num(&derived.prop(k)))
}

fn build_trace(derived: &JsVal, extra: &[(String, JsVal)]) -> JsVal {
    let keys = [
        "spanSec",
        "tickCount",
        "ticksPerMin",
        "idlePct",
        "maxGapSec",
        "buyMedianBnb",
        "throughputBnbPerMin",
        "maxDrawdownPct",
        "buyN",
        "sellN",
        "totalBuyBnb",
        "totalSellBnb",
        "nearSegBnbPerMin",
        "nearSegBuyMedianBnb",
        "nearSegBuyBnb",
        "nearSegSellBnb",
        "nearTail10BnbPerMin",
        "nearPre20BnbPerMin",
        "nearTail5BuyN",
        "nearTail5BuyBnb",
        "nearTail10SellWallets",
        "nearTail10BuyN",
        "nearTail10BuyBnb",
        "nearPre10GapSec",
        "nearPre10Wallets",
        "actWeightedThroughputBnbPerMin",
    ];
    let mut entries: Vec<(String, JsVal)> = keys
        .iter()
        .map(|k| ((*k).to_string(), trace_val(derived, k)))
        .collect();
    for (k, v) in extra.iter() {
        entries.push((k.clone(), v.clone()));
    }
    JsVal::object_from(entries)
}

/// `judgeActLevel(derived, { sbwBurst })` → `{act, arm, trace}`.
pub fn judge_act_level(derived: &JsVal, sbw_burst: bool) -> JsVal {
    let g = |k: &str| num(&derived.prop(k));
    let span = g("spanSec");
    let tick_count = g("tickCount");
    if span.is_none() || tick_count.is_none() || tick_count.unwrap_or(0.0) < 1.0 {
        return JsVal::object_pairs([
            ("act", JsVal::Null),
            ("arm", JsVal::str("no_evidence")),
            (
                "trace",
                JsVal::object_pairs([
                    ("spanSec", nv(span)),
                    ("tickCount", nv(tick_count)),
                ]),
            ),
        ]);
    }
    let span = span.unwrap_or(0.0);
    let tick_count = tick_count.unwrap_or(0.0);

    // Step 1: coop_dump direct return (ultra)
    let sell_wallets = g("nearTail10SellWallets");
    let t10_buy_n = g("nearTail10BuyN");
    let t10_buy_bnb = g("nearTail10BuyBnb");
    if matches!(sell_wallets, Some(x) if x >= 10.0) {
        let dump_cond = match t10_buy_n {
            None => true,
            Some(n) => {
                n <= 1.0 || matches!(t10_buy_bnb, Some(b) if b < 0.001)
            }
        };
        if dump_cond {
            let extra = vec![
                ("sellWallets".to_string(), nv(sell_wallets)),
                ("tail10BuyN".to_string(), nv(t10_buy_n)),
                ("tail10BuyBnb".to_string(), nv(t10_buy_bnb)),
            ];
            return JsVal::object_pairs([
                ("act", JsVal::str("ultra")),
                ("arm", JsVal::str("coop_dump")),
                ("trace", build_trace(derived, &extra)),
            ]);
        }
    }

    // Step 2: common legs
    let t10_bpm = g("nearTail10BnbPerMin");
    let pre20_bpm = g("nearPre20BnbPerMin");
    let t5_n = g("nearTail5TickN");
    let t5_buy_n = g("nearTail5BuyN");
    let t5_buy_bnb = g("nearTail5BuyBnb");
    let not_dropped = match pre20_bpm {
        None => true,
        Some(p) if p == 0.0 => true,
        Some(p) => matches!(t10_bpm, Some(t) if t >= p / 3.0),
    };

    let mut act: Option<&'static str> = None;
    let mut arm: Option<&'static str> = None;

    // Step 3: decay arm else dense / dead branches
    let decay_hit = match (pre20_bpm, t10_bpm) {
        (Some(p), Some(t)) if p > 0.0 && t < p / 3.0 => {
            t5_n.is_none()
                || matches!(t5_n, Some(x) if x <= 1.0)
                || t5_buy_n.is_none()
                || matches!(t5_buy_n, Some(0.0))
        }
        _ => false,
    };
    if decay_hit {
        act = Some("mid");
        arm = Some("near_decay");
    } else {
        let has_near = g("nearSegTickN").is_some();
        let seg_bpm_raw = g("nearSegBnbPerMin");
        let seg_bpm = seg_bpm_raw.or(t10_bpm);
        let mut dense = matches!(seg_bpm, Some(v) if v >= 1.0)
            && not_dropped
            && matches!(t5_buy_n, Some(v) if v >= 1.0)
            && matches!(t5_buy_bnb, Some(v) if v >= 0.001);
        let mut dense_denied: Option<&'static str> = None;
        if dense {
            let seg_buy = g("nearSegBuyBnb");
            let seg_sell = g("nearSegSellBnb");
            if matches!(seg_sell, Some(s) if s >= 0.001)
                && (seg_buy.is_none()
                    || matches!(seg_sell, Some(s) if s >= seg_buy.unwrap_or(0.0) * 3.0))
            {
                dense = false;
                dense_denied = Some("color");
            }
            if dense {
                let gap = g("nearPre10GapSec");
                let bg_w = g("nearPre10Wallets");
                if matches!((gap, bg_w), (Some(gp), Some(w)) if gp >= 15.0 && w <= 2.0) {
                    dense = false;
                    dense_denied = Some("bg");
                }
            }
        }
        let dead_hit = || -> bool {
            let seg_buy_median = g("nearSegBuyMedianBnb");
            matches!(seg_buy_median, Some(m) if m < 0.001)
                || matches!(seg_bpm_raw, Some(b) if b < 1.5)
        };
        if dense {
            act = Some("high");
            arm = Some("near_alive");
        } else if has_near && dense_denied.is_none() {
            if dead_hit() {
                act = Some("low");
                arm = Some("near_dead");
            }
        } else if dense_denied == Some("bg") {
            act = Some("mid");
            arm = Some("near_alive_bg_denied");
        } else if dense_denied == Some("color") && has_near {
            if dead_hit() {
                act = Some("low");
                arm = Some("near_dead");
            }
        }
    }

    // Step 4: whole-window sparse dust leg (overrides step 3, not coop_dump)
    let tpm0 = g("ticksPerMin");
    let avg0 = g("avgTradeBnb");
    if matches!((tpm0, avg0), (Some(t), Some(a)) if t < 15.0 && a < 0.05) {
        act = Some("low");
        arm = Some("sparse_dust");
    }

    // Step 5: if act still null (whole window + near)
    if act.is_none() {
        let seg_tick_n = g("nearSegTickN");
        let seg_buy_n = g("nearSegBuyN");
        let seg_sell_n = g("nearSegSellN");
        let seg_bpm_raw3 = g("nearSegBnbPerMin");
        let near_two_way = matches!(seg_tick_n, Some(x) if x >= 12.0)
            && matches!(seg_buy_n, Some(x) if x >= 3.0)
            && matches!(seg_sell_n, Some(x) if x >= 3.0)
            && matches!(seg_bpm_raw3, Some(x) if x >= 1.0)
            && not_dropped;
        let tpm = g("ticksPerMin");
        let thr = g("throughputBnbPerMin");
        if matches!(tpm, Some(x) if x >= 140.0) && matches!(thr, Some(x) if x >= 10.0) {
            act = Some("ultra");
            arm = Some("whole_window_ultra");
        } else if near_two_way
            || (matches!(tpm, Some(x) if x >= 70.0) && matches!(thr, Some(x) if x >= 10.0))
        {
            act = Some("high");
            arm = Some(if near_two_way {
                "near_two_way"
            } else {
                "whole_window_high"
            });
        } else {
            act = Some("mid");
            arm = Some("whole_window");
        }
    }

    // Step 6: whole-window caps (only lower; near_alive exempt from non-force)
    let mut act_s = act.unwrap_or("mid");
    let mut arm_s = arm.unwrap_or("whole_window");
    let cap = |act: &mut &'static str,
               arm: &mut &'static str,
               level: &'static str,
               arm_name: &'static str,
               force: bool| {
        if !force && *arm == "near_alive" {
            return;
        }
        if act_order(act) > act_order(level) {
            *act = level;
            *arm = arm_name;
        }
    };
    let idle_pct = g("idlePct");
    if matches!(idle_pct, Some(x) if x >= 60.0) {
        cap(&mut act_s, &mut arm_s, "low", "idle_major", false);
    }
    let buy_median = g("buyMedianBnb");
    let thr2 = g("throughputBnbPerMin");
    if matches!(buy_median, Some(x) if x < 0.001) && matches!(thr2, Some(x) if x < 1.5) {
        cap(&mut act_s, &mut arm_s, "low", "dust_fake_active", false);
    }
    let buy_n = g("buyN");
    let sell_n = g("sellN");
    let buy_bnb = g("totalBuyBnb");
    let sell_bnb = g("totalSellBnb");
    let dd = g("maxDrawdownPct");
    let early_win = span < 60.0 && tick_count < 30.0;
    let one_way = matches!((buy_n, sell_n), (Some(bn), Some(sn))
        if bn >= 3.0 && sn >= 1.0 && bn >= sn * 5.0)
        && matches!((buy_bnb, sell_bnb), (Some(bb), Some(sb))
            if bb >= sb * 3.0)
        && matches!(dd, Some(d) if d < 5.0)
        && !early_win;
    if one_way {
        cap(&mut act_s, &mut arm_s, "low", "one_way_dead", true);
    }
    let tpm3 = g("ticksPerMin");
    let thr3 = g("throughputBnbPerMin");
    let buy_med3 = g("buyMedianBnb");
    let max_gap = g("maxGapSec");
    let sparse_four = matches!(tpm3, Some(x) if x < 10.0)
        && matches!(thr3, Some(x) if x < 1.5)
        && matches!(buy_med3, Some(x) if x < 0.05)
        && (matches!(idle_pct, Some(x) if x >= 25.0)
            || matches!(max_gap, Some(x) if x >= 40.0));
    if sparse_four {
        cap(&mut act_s, &mut arm_s, "low", "sparse_four_legs", true);
    }
    if !sbw_burst && act_s == "high" {
        let seg_bpm2 = g("nearSegBnbPerMin");
        let weighted = g("actWeightedThroughputBnbPerMin");
        if matches!(seg_bpm2, Some(x) if x > 0.0)
            && matches!(weighted, Some(w) if w < seg_bpm2.unwrap_or(0.0) * 0.6)
        {
            cap(&mut act_s, &mut arm_s, "mid", "time_structure", true);
        }
    }
    if sbw_burst && act_s == "low" {
        act_s = "mid";
        arm_s = "burst_raised";
    }

    JsVal::object_pairs([
        ("act", JsVal::str(act_s)),
        ("arm", JsVal::str(arm_s)),
        ("trace", build_trace(derived, &[])),
    ])
}

fn snapshot_derived(snapshot: &JsVal) -> Option<JsVal> {
    if !snapshot.js_truthy() {
        return None;
    }
    let d = snapshot.prop("derived");
    if d.js_truthy() {
        Some(d)
    } else {
        None
    }
}

/// `judgeActFrontFactorFull(snapshot)` (default AF3 judge).
pub fn judge_act_front_factor_full(snapshot: &JsVal) -> JsVal {
    let derived = match snapshot_derived(snapshot) {
        Some(d) => d,
        None => {
            return JsVal::object_pairs([
                ("act", JsVal::Null),
                ("sbw", JsVal::Null),
                ("wash", JsVal::Null),
                ("arm", JsVal::Null),
                ("trace", JsVal::Null),
                ("model", JsVal::str("factor@AF3")),
            ]);
        }
    };
    let sbw = judge_stall_burst_wave(&derived);
    let level = judge_act_level(&derived, sbw == "burst");
    let act = level.prop("act");
    let arm = level.prop("arm");
    let trace = level.prop("trace");
    JsVal::object_pairs([
        ("act", act),
        ("sbw", JsVal::str(sbw)),
        ("wash", JsVal::Null),
        (
            "arm",
            if arm.is_nullish() { JsVal::Null } else { arm },
        ),
        (
            "trace",
            if trace.is_nullish() { JsVal::Null } else { trace },
        ),
        ("model", JsVal::str("factor@AF3")),
    ])
}

/// `judgeActFrontFactor(snapshot)` (four-key default).
pub fn judge_act_front_factor(snapshot: &JsVal) -> JsVal {
    let derived = match snapshot_derived(snapshot) {
        Some(d) => d,
        None => {
            return JsVal::object_pairs([
                ("act", JsVal::Null),
                ("sbw", JsVal::Null),
                ("wash", JsVal::Null),
                ("model", JsVal::str("factor@AF3")),
            ]);
        }
    };
    let sbw = judge_stall_burst_wave(&derived);
    let level = judge_act_level(&derived, sbw == "burst");
    JsVal::object_pairs([
        ("act", level.prop("act")),
        ("sbw", JsVal::str(sbw)),
        ("wash", JsVal::Null),
        ("model", JsVal::str("factor@AF3")),
    ])
}
