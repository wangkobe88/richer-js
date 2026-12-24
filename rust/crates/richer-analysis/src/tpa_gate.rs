//! TPA gate pure-function core (`src/market-analysis/tpa-gate.js`).

use richer_strategy::JsVal;
use serde_json::Value;

use crate::jsutil::*;
use crate::tpa_conviction::{
    evaluate_conviction_gate, ConvictionConfig, ConvictionLines, DEFAULT_CONVICTION_LINES,
    TPA_CONVICTION_MODEL,
};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TpaLines {
    pub score_thr: f64,
    pub ratio_thr: f64,
}

pub const DEFAULT_TPA_LINES: TpaLines = TpaLines {
    score_thr: 2.0,
    ratio_thr: 0.3,
};

/// `DEFAULT_LINES` as a JsVal object.
pub fn default_lines_jsval() -> JsVal {
    JsVal::object_pairs([
        ("scoreThr", JsVal::Number(DEFAULT_TPA_LINES.score_thr)),
        ("ratioThr", JsVal::Number(DEFAULT_TPA_LINES.ratio_thr)),
    ])
}

/// `DEFAULT_CONVICTION_LINES` as a JsVal object.
pub fn default_conviction_lines_jsval() -> JsVal {
    JsVal::object_pairs([
        ("zhuangStrengthThr", JsVal::Number(DEFAULT_CONVICTION_LINES.zhuang_strength_thr)),
        ("retailWillingnessThr", JsVal::Number(DEFAULT_CONVICTION_LINES.retail_willingness_thr)),
        ("convictionThr", JsVal::Number(DEFAULT_CONVICTION_LINES.conviction_thr)),
        ("zhuangDumpLine", JsVal::Number(DEFAULT_CONVICTION_LINES.zhuang_dump_line)),
    ])
}

/// `resolveTpaLines(cfg)`.
pub fn resolve_tpa_lines(cfg: &JsVal) -> Result<TpaLines, String> {
    let cfg_lines = prop(cfg, "lines");
    let src_owned;
    let src = if cfg_lines.js_truthy() {
        &cfg_lines
    } else {
        src_owned = JsVal::object();
        &src_owned
    };
    let st_raw = prop(src, "scoreThr");
    let rt_raw = prop(src, "ratioThr");
    let score_thr = if st_raw.is_nullish() {
        DEFAULT_TPA_LINES.score_thr
    } else {
        to_num(&st_raw)
    };
    let ratio_thr = if rt_raw.is_nullish() {
        DEFAULT_TPA_LINES.ratio_thr
    } else {
        to_num(&rt_raw)
    };
    if !score_thr.is_finite() {
        return Err(format!(
            "[TpaGate] tpaGate.lines.scoreThr 非法（={}，须有限数值）",
            str_of(&st_raw)
        ));
    }
    if !ratio_thr.is_finite() {
        return Err(format!(
            "[TpaGate] tpaGate.lines.ratioThr 非法（={}，须有限数值）",
            str_of(&rt_raw)
        ));
    }
    Ok(TpaLines {
        score_thr,
        ratio_thr,
    })
}

fn lines_jsval_from_struct(l: &TpaLines) -> JsVal {
    JsVal::object_pairs([
        ("scoreThr", JsVal::Number(l.score_thr)),
        ("ratioThr", JsVal::Number(l.ratio_thr)),
    ])
}

/// Output of `evaluateTpaGate` as `JsVal` (ordered keys, undefined preserved).
pub fn evaluate_tpa_gate_val(input: &JsVal) -> Result<JsVal, String> {
    let lines_raw = prop(input, "lines");
    let lines = if lines_raw.js_truthy() {
        lines_raw
    } else {
        default_lines_jsval()
    };
    let score = prop(input, "score");
    let ratio = prop(input, "ratio");
    let ratio_infinite = prop(input, "ratioInfinite");
    let gmgn_exempt = prop(input, "gmgnExempt");

    let mut legacy_hit = false;
    let mut legacy_code = JsVal::Null;
    if gmgn_exempt.js_truthy() {
        legacy_code = JsVal::str("gmgn_exempt");
    } else if !score.is_nullish() && {
        let thr = prop(&lines, "scoreThr");
        js_lte(&score, &thr)
    } {
        legacy_hit = true;
        legacy_code = JsVal::str("low_score");
    } else if !ratio_infinite.js_truthy() && !ratio.is_nullish() && {
        let thr = prop(&lines, "ratioThr");
        js_lte(&ratio, &thr)
    } {
        legacy_hit = true;
        legacy_code = JsVal::str("low_zhuang_ratio");
    }

    let conv_input_v = prop(input, "conviction");
    let conviction_input = or_null(conv_input_v);
    let conviction_enabled = conviction_input.js_truthy()
        && !matches!(prop(input, "convictionEnabled"), JsVal::Bool(false));
    let cl_raw = prop(input, "convictionLines");
    let conviction_lines = if cl_raw.js_truthy() {
        cl_raw
    } else {
        default_conviction_lines_jsval()
    };
    let mut hit = false;
    let code;
    if conviction_enabled {
        if gmgn_exempt.js_truthy() {
            code = JsVal::str("gmgn_exempt");
        } else {
            let dec = evaluate_conviction_gate(&conviction_input, &conviction_lines)?;
            let dec_val = decode_fixture(&dec)?;
            hit = matches!(prop(&dec_val, "hit"), JsVal::Bool(true));
            code = prop(&dec_val, "code");
        }
    } else {
        hit = legacy_hit;
        code = legacy_code.clone();
    }

    let z_raw = prop(input, "zhuang");
    let z = if z_raw.js_truthy() { z_raw } else { JsVal::object() };
    let c = conviction_input.clone();

    let prop_or_val = |v: &JsVal, k: &str, default: JsVal| -> JsVal {
        let x = prop(v, k);
        if x.is_nullish() { default } else { x }
    };
    let c_prop_nonnull = |k: &str| -> JsVal {
        if c.js_truthy() {
            let x = prop(&c, k);
            if x.is_nullish() { JsVal::Null } else { x }
        } else {
            JsVal::Null
        }
    };

    let out = JsVal::object_pairs([
        ("status", JsVal::str("assessed")),
        ("pass", JsVal::Bool(!hit)),
        ("hit", JsVal::Bool(hit)),
        ("code", code),
        (
            "model",
            JsVal::str(if conviction_enabled {
                TPA_CONVICTION_MODEL
            } else {
                "legacy"
            }),
        ),
        ("legacyHit", JsVal::Bool(legacy_hit)),
        ("legacyCode", legacy_code),
        ("conviction", if conviction_input.js_truthy() { c.clone() } else { JsVal::Null }),
        (
            "convictionLines",
            if conviction_enabled { conviction_lines } else { JsVal::Null },
        ),
        ("zhuangStrength", c_prop_nonnull("zhuangStrength")),
        ("retailWillingness", c_prop_nonnull("retailWillingness")),
        ("convictionScore", c_prop_nonnull("convictionScore")),
        ("walletHistory", or_null(prop(input, "walletHistory"))),
        ("score", if score.is_nullish() { JsVal::Null } else { score }),
        ("ratio", if ratio.is_nullish() { JsVal::Null } else { ratio }),
        ("ratioInfinite", JsVal::Bool(ratio_infinite.js_truthy())),
        (
            "walletHoldingPct",
            prop_or_val(input, "walletHoldingPct", JsVal::Null),
        ),
        ("zhuangScore", prop_or_val(&z, "zhuangScore", JsVal::Null)),
        ("retailScore", prop_or_val(&z, "retailScore", JsVal::Null)),
        ("newWalletScore", prop_or_val(&z, "newWalletScore", JsVal::Null)),
        ("neutralScore", prop_or_val(&z, "neutralScore", JsVal::Null)),
        ("minZR", prop_or_val(&z, "minZR", JsVal::Null)),
        ("gapZR", prop_or_val(&z, "gapZR", JsVal::Null)),
        ("zhuangPct", prop_or_val(&z, "zhuangPct", JsVal::Null)),
        ("newWalletPct", prop_or_val(&z, "newWalletPct", JsVal::Null)),
        ("retailPct", prop_or_val(&z, "retailPct", JsVal::Null)),
        ("neutralPct", prop_or_val(&z, "neutralPct", JsVal::Null)),
        (
            "zhuangHolderCount",
            prop_or_val(&z, "holderCount", JsVal::Number(0.0)),
        ),
        ("gmgnUserPct", prop_or_val(input, "gmgnUserPct", JsVal::Null)),
        (
            "gmgnExempt",
            JsVal::Number(if gmgn_exempt.js_truthy() { 1.0 } else { 0.0 }),
        ),
        (
            "holdersAnalyzed",
            prop_or_val(input, "holdersAnalyzed", JsVal::Number(0.0)),
        ),
        (
            "topHoldersSummary",
            {
                let v = prop(input, "topHoldersSummary");
                if v.js_truthy() { v } else { JsVal::array(vec![]) }
            },
        ),
        ("durationMs", prop_or_val(input, "durationMs", JsVal::Null)),
        ("asOfMs", prop_or_val(input, "asOfMs", JsVal::Null)),
        ("lines", lines),
    ]);
    Ok(out)
}

/// `evaluateTpaGate(input)` fixture-encoded output.
pub fn evaluate_tpa_gate(input: &JsVal) -> Result<Value, String> {
    Ok(jval(&evaluate_tpa_gate_val(input)?))
}

fn fmt_fixed(v: &JsVal, digits: u32) -> String {
    if v.is_nullish() {
        return "null".to_string();
    }
    let n = to_num(v);
    to_fixed_str(n, digits)
}

/// `buildTpaGateRow(activation, tpa)`.
pub fn build_tpa_gate_row_val(activation: &JsVal, tpa: &JsVal) -> Result<JsVal, String> {
    let activated = matches!(activation, JsVal::String(s) if s == "active");
    let tpa_truthy = tpa.js_truthy();
    let status = if tpa_truthy { prop(tpa, "status") } else { JsVal::Undefined };
    let assessed = matches!(&status, JsVal::String(s) if s == "assessed");
    let hit = assessed && prop(tpa, "hit").js_truthy();
    let is_conviction = tpa_truthy
        && matches!(prop(tpa, "model"), JsVal::String(s) if s == TPA_CONVICTION_MODEL);
    let lines_raw = if tpa_truthy { prop(tpa, "lines") } else { JsVal::Undefined };
    let lines = if lines_raw.js_truthy() {
        lines_raw
    } else {
        default_lines_jsval()
    };
    let conv_lines_raw = if tpa_truthy { prop(tpa, "convictionLines") } else { JsVal::Undefined };
    let conv_lines = if conv_lines_raw.js_truthy() {
        conv_lines_raw
    } else {
        default_conviction_lines_jsval()
    };
    let line = if is_conviction {
        format!(
            "庄强度 ≤ {} ∨ 散户意愿 ≤ {} ∨ 综合意愿 ≤ {} ∨ 最大持仓留存 < {}（庄已出货）",
            str_of(&prop(&conv_lines, "zhuangStrengthThr")),
            str_of(&prop(&conv_lines, "retailWillingnessThr")),
            str_of(&prop(&conv_lines, "convictionThr")),
            str_of(&prop(&conv_lines, "zhuangDumpLine")),
        )
    } else {
        format!(
            "score ≤ {} ∨ ratio ≤ {}",
            str_of(&prop(&lines, "scoreThr")),
            str_of(&prop(&lines, "ratioThr")),
        )
    };
    let mut value = JsVal::Null;
    let mut code = JsVal::Null;
    if assessed {
        let holders_analyzed = prop(tpa, "holdersAnalyzed");
        if is_conviction {
            let c_raw = prop(tpa, "conviction");
            let c = if c_raw.js_truthy() { c_raw } else { JsVal::object() };
            if matches!(prop(&c, "available"), JsVal::Bool(true)) {
                let zs = prop(tpa, "zhuangStrength");
                let rw = prop(tpa, "retailWillingness");
                let cs = prop(tpa, "convictionScore");
                let z_raw = prop(&c, "zhuang");
                let hf = if z_raw.js_truthy() { prop(&z_raw, "top1HoldFrac") } else { z_raw };
                value = JsVal::String(format!(
                    "庄强度 {} / 散户意愿 {} / 综合 {} / 最大持仓留存 {} / holders {}",
                    fmt_fixed(&zs, 1),
                    fmt_fixed(&rw, 1),
                    fmt_fixed(&cs, 1),
                    fmt_fixed(&hf, 2),
                    str_of(&holders_analyzed),
                ));
            } else {
                let reason_raw = prop(&c, "reason");
                let reason = if reason_raw.js_truthy() {
                    reason_raw.js_to_string()
                } else {
                    "unknown".to_string()
                };
                value = JsVal::String(format!(
                    "conviction 不可用({}，fail-open 放行) / holders {}",
                    reason,
                    str_of(&holders_analyzed),
                ));
            }
        } else {
            let score_v = prop(tpa, "score");
            let score_disp = if score_v.is_nullish() {
                "null".to_string()
            } else {
                match score_v {
                    JsVal::Number(n) => num_str(to_fixed_num(n, 2)),
                    _ => return Err("tpa.score.toFixed is not a function".to_string()),
                }
            };
            let ratio_v = prop(tpa, "ratio");
            let ratio_inf = prop(tpa, "ratioInfinite");
            let ratio_disp = if ratio_inf.js_truthy() {
                "∞".to_string()
            } else if ratio_v.is_nullish() {
                "null".to_string()
            } else {
                match ratio_v {
                    JsVal::Number(n) => num_str(to_fixed_num(n, 2)),
                    _ => return Err("tpa.ratio.toFixed is not a function".to_string()),
                }
            };
            value = JsVal::String(format!(
                "score {} / ratio {} / holders {}",
                score_disp,
                ratio_disp,
                str_of(&holders_analyzed),
            ));
        }
        code = prop(tpa, "code");
    } else if matches!(&status, JsVal::String(s) if s == "insufficient_data") {
        value = JsVal::str("数据不足（fail-open 放行）");
        code = JsVal::str("insufficient_data");
    } else if matches!(&status, JsVal::String(s) if s == "fail") {
        value = JsVal::str("计算失败（fail-open 放行）");
        code = JsVal::str("fail");
    }
    Ok(JsVal::object_pairs([
        ("category", JsVal::str("participation")),
        ("id", JsVal::str("tpa_position")),
        ("group", JsVal::str("tpa")),
        ("source", JsVal::str("gate")),
        ("label", JsVal::str("TPA·持仓因子门")),
        ("value", value),
        ("line", JsVal::String(line)),
        ("hit", JsVal::Bool(hit)),
        ("activated", JsVal::Bool(activated)),
        ("blocked", JsVal::Bool(hit && activated)),
        ("code", code),
    ]))
}

/// `buildTpaGateRow(activation, tpa)` fixture output.
pub fn build_tpa_gate_row(activation: &JsVal, tpa: &JsVal) -> Result<Value, String> {
    Ok(jval(&build_tpa_gate_row_val(activation, tpa)?))
}

/// `buildTpaFactorsSnapshot(tpa)`.
pub fn build_tpa_factors_snapshot_val(tpa: &JsVal) -> JsVal {
    let tpa_truthy = tpa.js_truthy();
    let status = if tpa_truthy { prop(tpa, "status") } else { JsVal::Undefined };
    if !tpa_truthy || !matches!(&status, JsVal::String(s) if s == "assessed") {
        return JsVal::Null;
    }
    let score = prop(tpa, "score");
    let ratio = prop(tpa, "ratio");
    let ratio_inf = prop(tpa, "ratioInfinite");
    let zscore = prop(tpa, "zhuangScore");
    let rscore = prop(tpa, "retailScore");
    let nwscore = prop(tpa, "newWalletScore");
    let neutral_score = prop(tpa, "neutralScore");
    let min_zr = prop(tpa, "minZR");
    let gap_zr = prop(tpa, "gapZR");
    let zhuang_pct = prop(tpa, "zhuangPct");
    let nw_pct = prop(tpa, "newWalletPct");
    let retail_pct = prop(tpa, "retailPct");
    let neutral_pct = prop(tpa, "neutralPct");
    let zhuang_holder_count = prop(tpa, "zhuangHolderCount");
    let wallet_holding_pct = prop(tpa, "walletHoldingPct");
    let gmgn_user_pct = prop(tpa, "gmgnUserPct");
    let gmgn_exempt = prop(tpa, "gmgnExempt");
    let duration_ms = prop(tpa, "durationMs");
    let model_raw = prop(tpa, "model");
    let model = if model_raw.js_truthy() { model_raw } else { JsVal::str("legacy") };
    let opt_nonnull = |k: &str| -> JsVal {
        let v = prop(tpa, k);
        if v.is_nullish() { JsVal::Null } else { v }
    };
    let conv = prop(tpa, "conviction");
    let conv_truthy = conv.js_truthy();
    let z = if conv_truthy { prop(&conv, "zhuang") } else { JsVal::Undefined };
    let r = if conv_truthy { prop(&conv, "retail") } else { JsVal::Undefined };
    let z_truthy = z.js_truthy();
    let r_truthy = r.js_truthy();
    let pct_from = |parent_truthy: bool, parent: &JsVal, key: &str| -> JsVal {
        if !parent_truthy {
            return JsVal::Null;
        }
        let v = prop(parent, key);
        if v.is_nullish() {
            JsVal::Null
        } else {
            let n = to_num(&v);
            JsVal::Number(to_fixed_num(n * 100.0, 1))
        }
    };
    let raw_from = |parent_truthy: bool, parent: &JsVal, key: &str| -> JsVal {
        if !parent_truthy {
            return JsVal::Null;
        }
        let v = prop(parent, key);
        if v.is_nullish() {
            JsVal::Null
        } else {
            v
        }
    };
    let wh = prop(tpa, "walletHistory");
    let wh_avail = matches!(prop(&wh, "available"), JsVal::Bool(true));
    let wh_field = |k: &str| -> JsVal {
        if wh_avail {
            prop(&wh, k)
        } else {
            JsVal::Null
        }
    };
    JsVal::object_pairs([
        ("TPAPre_tokenScore", score),
        ("TPAPre_zhuangRetailRatio", ratio),
        ("TPAPre_zhuangRetailRatioInfinite", JsVal::Bool(ratio_inf.js_truthy())),
        ("TPAPre_zhuangScore", zscore),
        ("TPAPre_retailScore", rscore),
        ("TPAPre_newWalletScore", nwscore),
        ("TPAPre_neutralScore", neutral_score),
        ("TPAPre_minZR", min_zr),
        ("TPAPre_gapZR", gap_zr),
        ("TPAPre_zhuangPct", zhuang_pct),
        ("TPAPre_newWalletPct", nw_pct),
        ("TPAPre_retailPct", retail_pct),
        ("TPAPre_neutralPct", neutral_pct),
        ("TPAPre_zhuangHolderCount", zhuang_holder_count),
        ("TPAPre_walletHoldingPct", wallet_holding_pct),
        ("TPAPre_gmgnUserPct", gmgn_user_pct),
        ("TPAPre_gmgnExempt", gmgn_exempt),
        ("TPAPre_retention", JsVal::Null),
        ("TPAPre_asofRelFirst", JsVal::Null),
        ("TPAPre_analyzeDurationMs", duration_ms),
        ("TPAPre_convictionModel", model),
        ("TPAPre_zhuangStrength", opt_nonnull("zhuangStrength")),
        ("TPAPre_retailWillingness", opt_nonnull("retailWillingness")),
        ("TPAPre_convictionScore", opt_nonnull("convictionScore")),
        ("TPAPre_zhuangHoldRetentionPct", pct_from(z_truthy, &z, "retention")),
        ("TPAPre_zhuangCommitBnb", raw_from(z_truthy, &z, "top3BuyBnbSum")),
        ("TPAPre_top1HoldFrac", raw_from(z_truthy, &z, "top1HoldFrac")),
        ("TPAPre_retailHoldRetentionPct", pct_from(r_truthy, &r, "retention")),
        ("TPAPre_retailHolders", raw_from(r_truthy, &r, "holderCount")),
        ("TPAPre_retailSellRatioPct", pct_from(r_truthy, &r, "recentSellRatio")),
        ("TPAPre_walletHistoryScore", wh_field("score")),
        ("TPAPre_walletHistoryTop3Score", wh_field("top3Score")),
        ("TPAPre_walletHistoryHolders", wh_field("holdersWithHistory")),
        ("TPAAnalyzed", JsVal::Number(1.0)),
    ])
}

/// `buildTpaFactorsSnapshot(tpa)` fixture output.
pub fn build_tpa_factors_snapshot(tpa: &JsVal) -> Value {
    jval(&build_tpa_factors_snapshot_val(tpa))
}

// ───────────────────────── config ─────────────────────────

fn default_conviction_config() -> JsVal {
    let c = ConvictionConfig::default();
    JsVal::object_pairs([
        ("enabled", JsVal::Bool(c.enabled)),
        ("zhuangTopN", JsVal::Number(c.zhuang_top_n)),
        ("bigSharePct", JsVal::Number(c.big_share_pct)),
        ("retailCountRef", JsVal::Number(c.retail_count_ref)),
        ("top3BuyBnbRef", JsVal::Number(c.top3_buy_bnb_ref)),
        ("recentWindowSec", JsVal::Number(c.recent_window_sec)),
        ("minTickBnb", JsVal::Number(c.min_tick_bnb)),
        ("lines", default_conviction_lines_jsval()),
        (
            "walletHistory",
            JsVal::object_pairs([
                ("enabled", JsVal::Bool(c.wallet_history.enabled)),
                (
                    "excludeCategories",
                    JsVal::array(
                        c.wallet_history
                            .exclude_categories
                            .iter()
                            .map(|s| JsVal::String(s.clone()))
                            .collect(),
                    ),
                ),
            ]),
        ),
    ])
}

fn default_wallet_score_config() -> JsVal {
    JsVal::object_pairs([
        ("enabled", JsVal::Bool(false)),
        ("strategy", JsVal::str("v1")),
        ("topN", JsVal::Number(20.0)),
        ("topNMode", JsVal::str("all")),
    ])
}

fn default_gmgn_filter_config() -> JsVal {
    JsVal::object_pairs([
        ("enabled", JsVal::Bool(false)),
        ("exemptPct", JsVal::Number(60.0)),
    ])
}

/// `DEFAULT_CONFIG` as a JsVal object.
pub fn default_config_jsval() -> JsVal {
    JsVal::object_pairs([
        ("profileLookbackDays", JsVal::Number(14.0)),
        ("walletProfileCacheTtlMs", JsVal::Number(600000.0)),
        ("maxHoldersToAnalyze", JsVal::Number(20.0)),
        ("lines", default_lines_jsval()),
        ("walletScore", default_wallet_score_config()),
        ("gmgnFilter", default_gmgn_filter_config()),
        ("conviction", default_conviction_config()),
        ("liveTicksPreloadMinutes", JsVal::Number(0.0)),
        ("liveTicksPreloadMaxMinutes", JsVal::Number(1440.0)),
        ("liveTicksRetainHours", JsVal::Null),
    ])
}

fn spread_entries(entries: &mut Vec<(String, JsVal)>, src: &JsVal) {
    match src {
        JsVal::Object(es) => {
            for (k, v) in es.iter() {
                if let Some(pos) = entries.iter().position(|(ek, _)| ek == k) {
                    entries[pos].1 = v.clone();
                } else {
                    entries.push((k.clone(), v.clone()));
                }
            }
        }
        JsVal::Array(items) => {
            for (i, v) in items.iter().enumerate() {
                let k = i.to_string();
                if let Some(pos) = entries.iter().position(|(ek, _)| *ek == k) {
                    entries[pos].1 = v.clone();
                } else {
                    entries.push((k, v.clone()));
                }
            }
        }
        JsVal::String(s) => {
            for (i, ch) in s.chars().enumerate() {
                let k = i.to_string();
                if let Some(pos) = entries.iter().position(|(ek, _)| *ek == k) {
                    entries[pos].1 = JsVal::String(ch.to_string());
                } else {
                    entries.push((k, JsVal::String(ch.to_string())));
                }
            }
        }
        _ => {}
    }
}

fn obj_get<'a>(entries: &'a [(String, JsVal)], k: &str) -> Option<&'a JsVal> {
    entries.iter().find(|(ek, _)| ek == k).map(|(_, v)| v)
}

/// `mergeConfig(exp)`.
pub fn merge_config_val(exp: &JsVal) -> JsVal {
    let defaults = default_config_jsval();
    let default_entries = match &defaults {
        JsVal::Object(e) => e.as_ref().clone(),
        _ => Vec::new(),
    };
    if !exp.js_truthy() || !is_object_like(exp) {
        return JsVal::object_from(default_entries);
    }
    let mut entries = default_entries;
    spread_entries(&mut entries, exp);
    let exp_ws = obj_get(&entries, "walletScore").cloned().unwrap_or(JsVal::Undefined);
    // Note: `merged` already has exp.walletScore; adjust based on exp's own key.
    let exp_has_ws = match exp {
        JsVal::Object(es) => es.iter().any(|(k, _)| k == "walletScore"),
        JsVal::Array(_) => false,
        _ => false,
    };
    if exp_has_ws {
        if matches!(exp_ws, JsVal::Null) {
            let pos = entries.iter().position(|(k, _)| k == "walletScore").unwrap_or(entries.len());
            if pos < entries.len() {
                entries[pos].1 = JsVal::Null;
            } else {
                entries.push(("walletScore".to_string(), JsVal::Null));
            }
        } else if !matches!(exp_ws, JsVal::Undefined) {
            let mut ws_entries = match default_wallet_score_config() {
                JsVal::Object(e) => e.as_ref().clone(),
                _ => Vec::new(),
            };
            spread_entries(&mut ws_entries, &exp_ws);
            let params_raw = prop(&exp_ws, "params");
            let mut params_entries: Vec<(String, JsVal)> = Vec::new();
            if params_raw.js_truthy() || is_object_like(&params_raw) {
                spread_entries(&mut params_entries, &params_raw);
            }
            let params_val = JsVal::object_from(params_entries);
            let pos = ws_entries.iter().position(|(k, _)| k == "params");
            if let Some(p) = pos {
                ws_entries[p].1 = params_val;
            } else {
                ws_entries.push(("params".to_string(), params_val));
            }
            let pos = entries.iter().position(|(k, _)| k == "walletScore");
            let ws_val = JsVal::object_from(ws_entries);
            if let Some(p) = pos {
                entries[p].1 = ws_val;
            } else {
                entries.push(("walletScore".to_string(), ws_val));
            }
        }
    }
    let exp_has_gf = match exp {
        JsVal::Object(es) => es.iter().any(|(k, _)| k == "gmgnFilter"),
        _ => false,
    };
    let exp_gf_val = obj_get(&entries, "gmgnFilter").cloned().unwrap_or(JsVal::Undefined);
    if exp_has_gf && !matches!(exp_gf_val, JsVal::Undefined) {
        let gf_raw = exp_gf_val;
        let mut gf_entries = match default_gmgn_filter_config() {
            JsVal::Object(e) => e.as_ref().clone(),
            _ => Vec::new(),
        };
        spread_entries(&mut gf_entries, &gf_raw);
        let pos = entries.iter().position(|(k, _)| k == "gmgnFilter");
        let gf_val = JsVal::object_from(gf_entries);
        if let Some(p) = pos {
            entries[p].1 = gf_val;
        } else {
            entries.push(("gmgnFilter".to_string(), gf_val));
        }
    }
    let exp_has_cv = match exp {
        JsVal::Object(es) => es.iter().any(|(k, _)| k == "conviction"),
        _ => false,
    };
    let exp_cv_val = obj_get(&entries, "conviction").cloned().unwrap_or(JsVal::Undefined);
    if exp_has_cv && (matches!(exp_cv_val, JsVal::Null) || !matches!(exp_cv_val, JsVal::Undefined)) {
        let cv_raw = exp_cv_val;
        let mut cv_entries = match default_conviction_config() {
            JsVal::Object(e) => e.as_ref().clone(),
            _ => Vec::new(),
        };
        if matches!(cv_raw, JsVal::Null) {
            let pos = cv_entries.iter().position(|(k, _)| k == "enabled");
            let enabled_val = JsVal::Bool(false);
            if let Some(p) = pos {
                cv_entries[p].1 = enabled_val;
            } else {
                cv_entries.push(("enabled".to_string(), enabled_val));
            }
        } else if !matches!(cv_raw, JsVal::Undefined) {
            spread_entries(&mut cv_entries, &cv_raw);
            let mut lines_entries = match default_conviction_lines_jsval() {
                JsVal::Object(e) => e.as_ref().clone(),
                _ => Vec::new(),
            };
            let lines_raw = prop(&cv_raw, "lines");
            if lines_raw.js_truthy() {
                spread_entries(&mut lines_entries, &lines_raw);
            }
            let lines_val = JsVal::object_from(lines_entries);
            let pos = cv_entries.iter().position(|(k, _)| k == "lines");
            if let Some(p) = pos {
                cv_entries[p].1 = lines_val;
            } else {
                cv_entries.push(("lines".to_string(), lines_val));
            }
        }
        let pos = entries.iter().position(|(k, _)| k == "conviction");
        let cv_val = JsVal::object_from(cv_entries);
        if let Some(p) = pos {
            entries[p].1 = cv_val;
        } else {
            entries.push(("conviction".to_string(), cv_val));
        }
    }
    JsVal::object_from(entries)
}

/// `mergeConfig(exp)` fixture output.
pub fn merge_config(exp: &JsVal) -> Value {
    jval(&merge_config_val(exp))
}

/// Typed helper: `resolveTpaLines` re-export in typed form.
pub fn lines_struct_from_jsval(v: &JsVal) -> Result<TpaLines, String> {
    resolve_tpa_lines(&JsVal::object_from(vec![("lines".to_string(), v.clone())]))
}

/// Typed `DEFAULT_LINES` as JsVal.
pub fn tpa_lines_to_jsval(l: &TpaLines) -> JsVal {
    lines_jsval_from_struct(l)
}

/// Typed `evaluateTpaGate` from a strongly-typed input (no fixture encodings).
pub fn evaluate_tpa_gate_typed(input: Option<&JsVal>, score: Option<f64>, ratio: Option<f64>) -> Result<Value, String> {
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    if let Some(l) = input {
        if let JsVal::Object(es) = l {
            entries.extend(es.iter().cloned());
        }
    }
    if !entries.iter().any(|(k, _)| k == "lines") {
        entries.push(("lines".to_string(), default_lines_jsval()));
    }
    entries.push(("score".to_string(), match score { Some(v) => JsVal::Number(v), None => JsVal::Null }));
    entries.push(("ratio".to_string(), match ratio { Some(v) => JsVal::Number(v), None => JsVal::Null }));
    evaluate_tpa_gate(&JsVal::object_from(entries))
}

/// Typed helper: build conviction lines from struct defaults.
pub fn default_lines() -> TpaLines {
    DEFAULT_TPA_LINES
}

/// Re-export default conviction lines struct.
pub fn default_conviction_lines() -> ConvictionLines {
    DEFAULT_CONVICTION_LINES
}
