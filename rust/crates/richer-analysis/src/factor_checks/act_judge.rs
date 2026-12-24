//! AF3 activity judge (`src/market-analysis/act-judge.js`) — authoritative
//! rule table: `judgeStallBurstWave`, `judgeActLevel`, `LINES` (28 keys),
//! `ACT_JUDGE_VERSION = 'AF3'`, `judgeActFrontFactorFull` / four-key wrapper.
//!
//! Pure, zero DB/network/clock. `num(v)` is finite-only; missing/null/non-number
//! → `null` and the corresponding arm is skipped (fail-open direction).

use richer_strategy::JsVal;

use crate::engine_contract::JsThrowError;

pub const ACT_JUDGE_VERSION: &str = "AF3";

pub const NEAR_ALIVE_BPM_MIN: f64 = 1.0;
pub const THROUGHPUT_DEAD_BPM: f64 = 1.5;
pub const THROUGHPUT_HIGH_BPM: f64 = 10.0;
pub const TPM_HIGH: f64 = 70.0;
pub const TPM_ULTRA: f64 = 140.0;
pub const TPM_SPARSE: f64 = 10.0;
pub const ACTIVITY_LOW_TPM_REF: f64 = 15.0;
pub const BUY_MEDIAN_DUST_BNB: f64 = 0.001;
pub const BUY_MEDIAN_COMMON_BNB: f64 = 0.05;
pub const DRAWDOWN_FLAT_PCT: f64 = 5.0;
pub const IMBALANCE_N_RATIO: f64 = 5.0;
pub const IMBALANCE_BNB_RATIO: f64 = 3.0;
pub const EARLY_WIN_SEC: f64 = 60.0;
pub const EARLY_WIN_N: f64 = 30.0;
pub const IDLE_PCT_MAJOR: f64 = 60.0;
pub const IDLE_PCT_QUARTER: f64 = 25.0;
pub const MAX_GAP_LONG_SEC: f64 = 40.0;
pub const TAIL_DROP_RATIO: f64 = 3.0;
pub const SELL_DOMINANCE_RATIO: f64 = 3.0;
pub const PRE10_GAP_SEC: f64 = 15.0;
pub const PRE10_WALLETS_MAX: f64 = 2.0;
pub const TIME_STRUCT_RATIO: f64 = 0.6;
pub const SELL_WALLETS_COOP: f64 = 10.0;
pub const TAIL_BUY_DUST_BNB: f64 = 0.001;
pub const SELL_EVIDENCE_BNB: f64 = 0.001;
pub const BURST_WAVE_MIN_BNB: f64 = 0.29;
pub const BURST_WAVE_AVG_MIN_BNB: f64 = 0.03;
pub const BURST_WAVE_MAX_SEC_SINCE_END: f64 = 45.0;

/// `LINES` object key order exactly as JS literal (28 keys).
pub const LINES_ORDER: [&str; 28] = [
    "NEAR_ALIVE_BPM_MIN",
    "THROUGHPUT_DEAD_BPM",
    "THROUGHPUT_HIGH_BPM",
    "TPM_HIGH",
    "TPM_ULTRA",
    "TPM_SPARSE",
    "BUY_MEDIAN_DUST_BNB",
    "BUY_MEDIAN_COMMON_BNB",
    "DRAWDOWN_FLAT_PCT",
    "IMBALANCE_N_RATIO",
    "IMBALANCE_BNB_RATIO",
    "EARLY_WIN_SEC",
    "EARLY_WIN_N",
    "IDLE_PCT_MAJOR",
    "IDLE_PCT_QUARTER",
    "MAX_GAP_LONG_SEC",
    "TAIL_DROP_RATIO",
    "SELL_DOMINANCE_RATIO",
    "PRE10_GAP_SEC",
    "PRE10_WALLETS_MAX",
    "TIME_STRUCT_RATIO",
    "SELL_WALLETS_COOP",
    "TAIL_BUY_DUST_BNB",
    "SELL_EVIDENCE_BNB",
    "BURST_WAVE_MIN_BNB",
    "BURST_WAVE_AVG_MIN_BNB",
    "BURST_WAVE_MAX_SEC_SINCE_END",
    "ACTIVITY_LOW_TPM_REF",
];

pub fn lines_value(name: &str) -> Option<f64> {
    Some(match name {
        "NEAR_ALIVE_BPM_MIN" => NEAR_ALIVE_BPM_MIN,
        "THROUGHPUT_DEAD_BPM" => THROUGHPUT_DEAD_BPM,
        "THROUGHPUT_HIGH_BPM" => THROUGHPUT_HIGH_BPM,
        "TPM_HIGH" => TPM_HIGH,
        "TPM_ULTRA" => TPM_ULTRA,
        "TPM_SPARSE" => TPM_SPARSE,
        "BUY_MEDIAN_DUST_BNB" => BUY_MEDIAN_DUST_BNB,
        "BUY_MEDIAN_COMMON_BNB" => BUY_MEDIAN_COMMON_BNB,
        "DRAWDOWN_FLAT_PCT" => DRAWDOWN_FLAT_PCT,
        "IMBALANCE_N_RATIO" => IMBALANCE_N_RATIO,
        "IMBALANCE_BNB_RATIO" => IMBALANCE_BNB_RATIO,
        "EARLY_WIN_SEC" => EARLY_WIN_SEC,
        "EARLY_WIN_N" => EARLY_WIN_N,
        "IDLE_PCT_MAJOR" => IDLE_PCT_MAJOR,
        "IDLE_PCT_QUARTER" => IDLE_PCT_QUARTER,
        "MAX_GAP_LONG_SEC" => MAX_GAP_LONG_SEC,
        "TAIL_DROP_RATIO" => TAIL_DROP_RATIO,
        "SELL_DOMINANCE_RATIO" => SELL_DOMINANCE_RATIO,
        "PRE10_GAP_SEC" => PRE10_GAP_SEC,
        "PRE10_WALLETS_MAX" => PRE10_WALLETS_MAX,
        "TIME_STRUCT_RATIO" => TIME_STRUCT_RATIO,
        "SELL_WALLETS_COOP" => SELL_WALLETS_COOP,
        "TAIL_BUY_DUST_BNB" => TAIL_BUY_DUST_BNB,
        "SELL_EVIDENCE_BNB" => SELL_EVIDENCE_BNB,
        "BURST_WAVE_MIN_BNB" => BURST_WAVE_MIN_BNB,
        "BURST_WAVE_AVG_MIN_BNB" => BURST_WAVE_AVG_MIN_BNB,
        "BURST_WAVE_MAX_SEC_SINCE_END" => BURST_WAVE_MAX_SEC_SINCE_END,
        "ACTIVITY_LOW_TPM_REF" => ACTIVITY_LOW_TPM_REF,
        _ => return None,
    })
}

pub fn lines_jsval() -> JsVal {
    JsVal::object_from(
        LINES_ORDER
            .iter()
            .map(|k| ((*k).to_string(), JsVal::Number(lines_value(k).unwrap_or(f64::NAN))))
            .collect(),
    )
}

#[derive(Clone)]
struct Lines {
    near_alive_bpm_min: f64,
    throughput_dead_bpm: f64,
    throughput_high_bpm: f64,
    tpm_high: f64,
    tpm_ultra: f64,
    tpm_sparse: f64,
    buy_median_dust_bnb: f64,
    buy_median_common_bnb: f64,
    drawdown_flat_pct: f64,
    imbalance_n_ratio: f64,
    imbalance_bnb_ratio: f64,
    early_win_sec: f64,
    early_win_n: f64,
    idle_pct_major: f64,
    idle_pct_quarter: f64,
    max_gap_long_sec: f64,
    tail_drop_ratio: f64,
    sell_dominance_ratio: f64,
    pre10_gap_sec: f64,
    pre10_wallets_max: f64,
    time_struct_ratio: f64,
    sell_wallets_coop: f64,
    tail_buy_dust_bnb: f64,
    sell_evidence_bnb: f64,
    burst_wave_min_bnb: f64,
    burst_wave_avg_min_bnb: f64,
    burst_wave_max_sec_since_end: f64,
    activity_low_tpm_ref: f64,
}

impl Default for Lines {
    fn default() -> Self {
        Self {
            near_alive_bpm_min: NEAR_ALIVE_BPM_MIN,
            throughput_dead_bpm: THROUGHPUT_DEAD_BPM,
            throughput_high_bpm: THROUGHPUT_HIGH_BPM,
            tpm_high: TPM_HIGH,
            tpm_ultra: TPM_ULTRA,
            tpm_sparse: TPM_SPARSE,
            buy_median_dust_bnb: BUY_MEDIAN_DUST_BNB,
            buy_median_common_bnb: BUY_MEDIAN_COMMON_BNB,
            drawdown_flat_pct: DRAWDOWN_FLAT_PCT,
            imbalance_n_ratio: IMBALANCE_N_RATIO,
            imbalance_bnb_ratio: IMBALANCE_BNB_RATIO,
            early_win_sec: EARLY_WIN_SEC,
            early_win_n: EARLY_WIN_N,
            idle_pct_major: IDLE_PCT_MAJOR,
            idle_pct_quarter: IDLE_PCT_QUARTER,
            max_gap_long_sec: MAX_GAP_LONG_SEC,
            tail_drop_ratio: TAIL_DROP_RATIO,
            sell_dominance_ratio: SELL_DOMINANCE_RATIO,
            pre10_gap_sec: PRE10_GAP_SEC,
            pre10_wallets_max: PRE10_WALLETS_MAX,
            time_struct_ratio: TIME_STRUCT_RATIO,
            sell_wallets_coop: SELL_WALLETS_COOP,
            tail_buy_dust_bnb: TAIL_BUY_DUST_BNB,
            sell_evidence_bnb: SELL_EVIDENCE_BNB,
            burst_wave_min_bnb: BURST_WAVE_MIN_BNB,
            burst_wave_avg_min_bnb: BURST_WAVE_AVG_MIN_BNB,
            burst_wave_max_sec_since_end: BURST_WAVE_MAX_SEC_SINCE_END,
            activity_low_tpm_ref: ACTIVITY_LOW_TPM_REF,
        }
    }
}

fn lines_from_opts(opts: &JsVal) -> Result<Lines, JsThrowError> {
    if matches!(opts, JsVal::Null | JsVal::Undefined) {
        if matches!(opts, JsVal::Undefined) {
            return Ok(Lines::default());
        }
        return Err(JsThrowError::type_error(
            "Cannot read properties of null (reading 'lines')".to_string(),
        ));
    }
    let lines = opts.prop("lines");
    if !lines.js_truthy() {
        return Ok(Lines::default());
    }
    let mut c = Lines::default();
    if let JsVal::Object(entries) = &lines {
        for (k, v) in entries.iter() {
            let val = v.js_to_number();
            match k.as_str() {
                "NEAR_ALIVE_BPM_MIN" => c.near_alive_bpm_min = val,
                "THROUGHPUT_DEAD_BPM" => c.throughput_dead_bpm = val,
                "THROUGHPUT_HIGH_BPM" => c.throughput_high_bpm = val,
                "TPM_HIGH" => c.tpm_high = val,
                "TPM_ULTRA" => c.tpm_ultra = val,
                "TPM_SPARSE" => c.tpm_sparse = val,
                "BUY_MEDIAN_DUST_BNB" => c.buy_median_dust_bnb = val,
                "BUY_MEDIAN_COMMON_BNB" => c.buy_median_common_bnb = val,
                "DRAWDOWN_FLAT_PCT" => c.drawdown_flat_pct = val,
                "IMBALANCE_N_RATIO" => c.imbalance_n_ratio = val,
                "IMBALANCE_BNB_RATIO" => c.imbalance_bnb_ratio = val,
                "EARLY_WIN_SEC" => c.early_win_sec = val,
                "EARLY_WIN_N" => c.early_win_n = val,
                "IDLE_PCT_MAJOR" => c.idle_pct_major = val,
                "IDLE_PCT_QUARTER" => c.idle_pct_quarter = val,
                "MAX_GAP_LONG_SEC" => c.max_gap_long_sec = val,
                "TAIL_DROP_RATIO" => c.tail_drop_ratio = val,
                "SELL_DOMINANCE_RATIO" => c.sell_dominance_ratio = val,
                "PRE10_GAP_SEC" => c.pre10_gap_sec = val,
                "PRE10_WALLETS_MAX" => c.pre10_wallets_max = val,
                "TIME_STRUCT_RATIO" => c.time_struct_ratio = val,
                "SELL_WALLETS_COOP" => c.sell_wallets_coop = val,
                "TAIL_BUY_DUST_BNB" => c.tail_buy_dust_bnb = val,
                "SELL_EVIDENCE_BNB" => c.sell_evidence_bnb = val,
                "BURST_WAVE_MIN_BNB" => c.burst_wave_min_bnb = val,
                "BURST_WAVE_AVG_MIN_BNB" => c.burst_wave_avg_min_bnb = val,
                "BURST_WAVE_MAX_SEC_SINCE_END" => c.burst_wave_max_sec_since_end = val,
                "ACTIVITY_LOW_TPM_REF" => c.activity_low_tpm_ref = val,
                _ => {}
            }
        }
    }
    Ok(c)
}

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

fn throw_read(recv: &JsVal, key: &str) -> JsThrowError {
    let label = match recv {
        JsVal::Null => "null",
        JsVal::Undefined => "undefined",
        _ => "",
    };
    JsThrowError::type_error(format!(
        "Cannot read properties of {} (reading '{}')",
        label, key
    ))
}

fn derived_or_default(derived: &JsVal, key: &str) -> Result<JsVal, JsThrowError> {
    if matches!(derived, JsVal::Undefined) {
        Ok(JsVal::object())
    } else if matches!(derived, JsVal::Null) {
        Err(throw_read(derived, key))
    } else {
        Ok(derived.clone())
    }
}

/// `judgeStallBurstWave(derived = {}, opts = {})`.
pub fn judge_stall_burst_wave_checked(
    derived: &JsVal,
    opts: &JsVal,
) -> Result<&'static str, JsThrowError> {
    // JS evaluates `opts.lines` before reading derived fields.
    let c = lines_from_opts(opts)?;
    let derived = derived_or_default(derived, "burstLastGapSec")?;
    Ok(judge_stall_burst_wave_core(&derived, &c))
}

fn judge_stall_burst_wave_core(derived: &JsVal, c: &Lines) -> &'static str {
    let g = |k: &str| num(&derived.prop(k));
    if g("burstLastGapSec").is_none() {
        return "none";
    }
    let wave_buy = match g("burstExitWaveBuyBnb") {
        Some(v) => v,
        None => return "none",
    };
    let wave_wallets = match g("burstExitWaveWallets") {
        Some(v) => v,
        None => return "none",
    };
    if wave_buy <= 0.0 || wave_wallets < 2.0 {
        return "none";
    }
    if wave_buy < c.burst_wave_min_bnb {
        return "none";
    }
    if let Some(avg) = g("burstWaveWalletAvgBnb") {
        if avg < c.burst_wave_avg_min_bnb {
            return "none";
        }
    }
    if let Some(since) = g("burstSecSinceWaveEnd") {
        if since > c.burst_wave_max_sec_since_end {
            return "none";
        }
    }
    if let Some(win_net) = g("burstWaveNetBnb") {
        if win_net < 0.0 {
            return "none";
        }
    }
    if let Some(wallet_net) = g("burstWaveWalletNetBnb") {
        if wallet_net < 0.0 {
            return "none";
        }
    }
    "burst"
}

/// `judgeStallBurstWave(derived = {}, opts = {})` with default opts.
pub fn judge_stall_burst_wave(derived: &JsVal) -> Result<&'static str, JsThrowError> {
    judge_stall_burst_wave_checked(derived, &JsVal::Undefined)
}

const TRACE_KEYS: [&str; 26] = [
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

fn build_trace(derived: &JsVal, extra: &[(&str, JsVal)]) -> JsVal {
    let mut entries: Vec<(String, JsVal)> = TRACE_KEYS
        .iter()
        .map(|k| ((*k).to_string(), nv(num(&derived.prop(k)))))
        .collect();
    for (k, v) in extra {
        entries.push(((*k).to_string(), v.clone()));
    }
    JsVal::object_from(entries)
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

/// `judgeActLevel(derived = {}, opts = {})`.
pub fn judge_act_level_checked(derived: &JsVal, opts: &JsVal) -> Result<JsVal, JsThrowError> {
    // JS reads `opts.sbwBurst` then `opts.lines` before touching derived.
    if matches!(opts, JsVal::Null) {
        return Err(throw_read(opts, "sbwBurst"));
    }
    let sbw_burst = if matches!(opts, JsVal::Undefined) {
        false
    } else {
        matches!(opts.prop("sbwBurst"), JsVal::Bool(true))
    };
    let c = lines_from_opts(opts)?;
    let derived = derived_or_default(derived, "spanSec")?;
    Ok(judge_act_level_core(&derived, &c, sbw_burst))
}

fn judge_act_level_core(derived: &JsVal, c: &Lines, sbw_burst: bool) -> JsVal {
    let g = |k: &str| num(&derived.prop(k));

    let span_sec = g("spanSec");
    let tick_count = g("tickCount");
    if span_sec.is_none() || tick_count.is_none() || tick_count.unwrap_or(0.0) < 1.0 {
        return JsVal::object_pairs([
            ("act", JsVal::Null),
            ("arm", JsVal::str("no_evidence")),
            (
                "trace",
                JsVal::object_pairs([
                    ("spanSec", nv(span_sec)),
                    ("tickCount", nv(tick_count)),
                ]),
            ),
        ]);
    }
    let span = span_sec.unwrap_or(0.0);
    let tick_n = tick_count.unwrap_or(0.0);

    // Step 1: coop_dump → ultra (direct return)
    let sell_wallets = g("nearTail10SellWallets");
    let t10_buy_n = g("nearTail10BuyN");
    let t10_buy_bnb = g("nearTail10BuyBnb");
    if matches!(sell_wallets, Some(x) if x >= c.sell_wallets_coop) {
        let dump_cond = match t10_buy_n {
            None => true,
            Some(n) => {
                n <= 1.0 || matches!(t10_buy_bnb, Some(b) if b < c.tail_buy_dust_bnb)
            }
        };
        if dump_cond {
            let trace = build_trace(
                &derived,
                &[
                    ("sellWallets", nv(sell_wallets)),
                    ("tail10BuyN", nv(t10_buy_n)),
                    ("tail10BuyBnb", nv(t10_buy_bnb)),
                ],
            );
            return JsVal::object_pairs([
                ("act", JsVal::str("ultra")),
                ("arm", JsVal::str("coop_dump")),
                ("trace", trace),
            ]);
        }
    }

    let has_near = g("nearSegTickN").is_some();
    let t10_bpm = g("nearTail10BnbPerMin");
    let pre20_bpm = g("nearPre20BnbPerMin");
    let t5_n = g("nearTail5TickN");
    let t5_buy_n = g("nearTail5BuyN");
    let t5_buy_bnb = g("nearTail5BuyBnb");
    let not_dropped = match pre20_bpm {
        None => true,
        Some(p) if p == 0.0 => true,
        Some(p) => matches!(t10_bpm, Some(t) if t >= p / c.tail_drop_ratio),
    };

    let mut act: Option<&'static str> = None;
    let mut arm: Option<&'static str> = None;

    // Step 3: decay else dense / dead
    let decay = match (pre20_bpm, t10_bpm) {
        (Some(p), Some(t)) if p > 0.0 && t < p / c.tail_drop_ratio => {
            t5_n.is_none()
                || matches!(t5_n, Some(x) if x <= 1.0)
                || t5_buy_n.is_none()
                || matches!(t5_buy_n, Some(x) if x == 0.0)
        }
        _ => false,
    };
    if decay {
        act = Some("mid");
        arm = Some("near_decay");
    } else {
        let seg_bpm_raw = g("nearSegBnbPerMin");
        let seg_bpm = seg_bpm_raw.or(t10_bpm);
        let mut dense = matches!(seg_bpm, Some(v) if v >= c.near_alive_bpm_min)
            && not_dropped
            && matches!(t5_buy_n, Some(v) if v >= 1.0)
            && matches!(t5_buy_bnb, Some(v) if v >= c.tail_buy_dust_bnb);
        let mut dense_denied: Option<&'static str> = None;
        if dense {
            let seg_buy = g("nearSegBuyBnb");
            let seg_sell = g("nearSegSellBnb");
            if matches!(seg_sell, Some(s) if s >= c.sell_evidence_bnb)
                && (seg_buy.is_none()
                    || matches!(seg_sell, Some(s) if s >= seg_buy.unwrap_or(0.0) * c.sell_dominance_ratio))
            {
                dense = false;
                dense_denied = Some("color");
            }
            if dense {
                let gap = g("nearPre10GapSec");
                let bg_w = g("nearPre10Wallets");
                if matches!((gap, bg_w), (Some(gp), Some(w)) if gp >= c.pre10_gap_sec && w <= c.pre10_wallets_max) {
                    dense = false;
                    dense_denied = Some("bg");
                }
            }
        }
        let dead_hit = || -> bool {
            let seg_buy_median = g("nearSegBuyMedianBnb");
            matches!(seg_buy_median, Some(m) if m < c.buy_median_dust_bnb)
                || matches!(seg_bpm_raw, Some(b) if b < c.throughput_dead_bpm)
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

    // Step 4: whole-window sparse-dust leg (overrides step 3, not coop_dump)
    let tpm0 = g("ticksPerMin");
    let avg0 = g("avgTradeBnb");
    if matches!((tpm0, avg0), (Some(t), Some(a)) if t < c.activity_low_tpm_ref && a < c.buy_median_common_bnb) {
        act = Some("low");
        arm = Some("sparse_dust");
    }

    // Step 5: if act still null
    if act.is_none() {
        let seg_tick_n = g("nearSegTickN");
        let seg_buy_n = g("nearSegBuyN");
        let seg_sell_n = g("nearSegSellN");
        let seg_bpm_raw3 = g("nearSegBnbPerMin");
        let near_two_way = matches!(seg_tick_n, Some(x) if x >= 12.0)
            && matches!(seg_buy_n, Some(x) if x >= 3.0)
            && matches!(seg_sell_n, Some(x) if x >= 3.0)
            && matches!(seg_bpm_raw3, Some(x) if x >= c.near_alive_bpm_min)
            && not_dropped;
        let tpm = g("ticksPerMin");
        let thr = g("throughputBnbPerMin");
        if matches!(tpm, Some(x) if x >= c.tpm_ultra)
            && matches!(thr, Some(x) if x >= c.throughput_high_bpm)
        {
            act = Some("ultra");
            arm = Some("whole_window_ultra");
        } else if near_two_way
            || (matches!(tpm, Some(x) if x >= c.tpm_high)
                && matches!(thr, Some(x) if x >= c.throughput_high_bpm))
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
    let mut act_s: &'static str = act.unwrap_or("mid");
    let mut arm_s: &'static str = arm.unwrap_or("whole_window");
    fn cap(
        act: &mut &'static str,
        arm: &mut &'static str,
        level: &'static str,
        arm_name: &'static str,
        force: bool,
    ) {
        if !force && *arm == "near_alive" {
            return;
        }
        if act_order(act) > act_order(level) {
            *act = level;
            *arm = arm_name;
        }
    }
    let idle_pct = g("idlePct");
    if matches!(idle_pct, Some(x) if x >= c.idle_pct_major) {
        cap(&mut act_s, &mut arm_s, "low", "idle_major", false);
    }
    let buy_median = g("buyMedianBnb");
    let thr2 = g("throughputBnbPerMin");
    if matches!(buy_median, Some(x) if x < c.buy_median_dust_bnb)
        && matches!(thr2, Some(x) if x < c.throughput_dead_bpm)
    {
        cap(&mut act_s, &mut arm_s, "low", "dust_fake_active", false);
    }
    let buy_n = g("buyN");
    let sell_n = g("sellN");
    let buy_bnb = g("totalBuyBnb");
    let sell_bnb = g("totalSellBnb");
    let dd = g("maxDrawdownPct");
    let early_win = span < c.early_win_sec && tick_n < c.early_win_n;
    let one_way = matches!((buy_n, sell_n), (Some(bn), Some(sn))
        if bn >= 3.0 && sn >= 1.0 && bn >= sn * c.imbalance_n_ratio)
        && matches!((buy_bnb, sell_bnb), (Some(bb), Some(sb))
            if bb >= sb * c.imbalance_bnb_ratio)
        && matches!(dd, Some(d) if d < c.drawdown_flat_pct)
        && !early_win;
    if one_way {
        cap(&mut act_s, &mut arm_s, "low", "one_way_dead", true);
    }
    let tpm3 = g("ticksPerMin");
    let thr3 = g("throughputBnbPerMin");
    let buy_med3 = g("buyMedianBnb");
    let max_gap = g("maxGapSec");
    let sparse_four = matches!(tpm3, Some(x) if x < c.tpm_sparse)
        && matches!(thr3, Some(x) if x < c.throughput_dead_bpm)
        && matches!(buy_med3, Some(x) if x < c.buy_median_common_bnb)
        && (matches!(idle_pct, Some(x) if x >= c.idle_pct_quarter)
            || matches!(max_gap, Some(x) if x >= c.max_gap_long_sec));
    if sparse_four {
        cap(&mut act_s, &mut arm_s, "low", "sparse_four_legs", true);
    }
    if !sbw_burst && act_s == "high" {
        let seg_bpm2 = g("nearSegBnbPerMin");
        let weighted = g("actWeightedThroughputBnbPerMin");
        if matches!(seg_bpm2, Some(x) if x > 0.0)
            && matches!(weighted, Some(w) if w < seg_bpm2.unwrap_or(0.0) * c.time_struct_ratio)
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
        ("trace", build_trace(&derived, &[])),
    ])
}

/// Existing helper signature: `sbwBurst` as bool.
pub fn judge_act_level(derived: &JsVal, sbw_burst: bool) -> Result<JsVal, JsThrowError> {
    let opts = JsVal::object_pairs([("sbwBurst", JsVal::Bool(sbw_burst))]);
    judge_act_level_checked(derived, &opts)
}

fn snapshot_derived(snapshot: &JsVal) -> JsVal {
    if !snapshot.js_truthy() {
        return JsVal::Null;
    }
    let d = snapshot.prop("derived");
    if d.js_truthy() {
        d
    } else {
        JsVal::Null
    }
}

/// `judgeActFrontFactorFull(snapshot = null)`.
pub fn judge_act_front_factor_full(snapshot: &JsVal) -> JsVal {
    let derived = snapshot_derived(snapshot);
    if !derived.js_truthy() {
        return JsVal::object_pairs([
            ("act", JsVal::Null),
            ("sbw", JsVal::Null),
            ("wash", JsVal::Null),
            ("arm", JsVal::Null),
            ("trace", JsVal::Null),
            ("model", JsVal::str("factor@AF3")),
        ]);
    }
    let lines = Lines::default();
    let sbw = judge_stall_burst_wave_core(&derived, &lines);
    let level = judge_act_level_core(&derived, &lines, sbw == "burst");
    let act = level.prop("act");
    let arm = level.prop("arm");
    let trace = level.prop("trace");
    JsVal::object_pairs([
        ("act", act),
        ("sbw", JsVal::str(sbw)),
        ("wash", JsVal::Null),
        ("arm", if arm.is_nullish() { JsVal::Null } else { arm }),
        ("trace", if trace.is_nullish() { JsVal::Null } else { trace }),
        ("model", JsVal::str("factor@AF3")),
    ])
}

/// `judgeActFrontFactor(snapshot = null)` (four-key shape).
pub fn judge_act_front_factor(snapshot: &JsVal) -> JsVal {
    let full = judge_act_front_factor_full(snapshot);
    JsVal::object_pairs([
        ("act", full.prop("act")),
        ("sbw", full.prop("sbw")),
        ("wash", full.prop("wash")),
        ("model", full.prop("model")),
    ])
}
