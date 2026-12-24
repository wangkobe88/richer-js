//! Round-based PnL attribution (`scripts/tmp-round-pnl.cjs`): FIFO rounds
//! with dust threshold `<= 1e-11` (vs official 1e-8), reconcile EPS `1e-9`.

use std::cmp::Ordering;

use richer_core::jsnum::{self, JsValue};

use crate::js_json::{self, JsonValue};
use crate::stats::compare::compare_trades;
use crate::stats::pnl_fifo::{
    calculate_stats_from_returns, calculate_token_pnl_opt, js_number_or_zero,
    StatsFromReturns, TokenPnL,
};
use crate::stats::StatsError;
use crate::time_iso;

pub const EPS: f64 = 1e-9;
pub const ROUND_DUST_THRESHOLD: f64 = 1e-11;
pub const SIGNAL_MATCH_TOLERANCE_MS: f64 = 3000.0;

#[derive(Debug, Clone, PartialEq)]
pub struct BuyClass {
    pub type_: String,
    pub sym: Option<JsonValue>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RoundResult {
    pub type_: String,
    pub sym: Option<JsonValue>,
    pub cost: f64,
    pub received: f64,
    pub sold_cost: f64,
    pub remaining_cost: f64,
    pub pnl: f64,
    pub roi_pct: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RoundAttribution {
    pub rounds: Vec<RoundResult>,
    pub token_pnl: f64,
    pub spent: f64,
    pub received: f64,
    pub remaining_cost: f64,
}

#[derive(Clone)]
struct Lot {
    tokens: f64,
    cost: f64,
    round_idx: usize,
}

fn js_math_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a <= b {
        a
    } else {
        b
    }
}
fn js_math_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a >= b {
        a
    } else {
        b
    }
}

/// `attributeRounds(trades, classifyBuy)` — input copy sorted via the shared
/// three-level comparator; direction reads ONLY `trade_direction`.
pub fn attribute_rounds(
    trades: &[JsonValue],
    classify_buy: &mut dyn FnMut(&JsonValue) -> Option<BuyClass>,
) -> RoundAttribution {
    let mut sorted: Vec<&JsonValue> = trades.iter().collect();
    sorted.sort_by(|a, b| compare_trades(a, b));
    let mut queue: Vec<Lot> = Vec::new();
    let mut rounds: Vec<RoundResult> = Vec::new();
    let mut spent = 0.0f64;
    let mut received = 0.0f64;
    for t in sorted {
        let is_buy = matches!(t.get("trade_direction"), Some(JsonValue::String(s)) if s == "buy" || s == "BUY");
        if is_buy {
            let out = js_number_or_zero(t.get("output_amount"));
            let cost = js_number_or_zero(t.get("input_amount"));
            if !(out > 0.0) {
                continue;
            }
            let mut round = RoundResult {
                type_: "unknown".to_string(),
                sym: None,
                cost,
                received: 0.0,
                sold_cost: 0.0,
                remaining_cost: 0.0,
                pnl: 0.0,
                roi_pct: 0.0,
            };
            if let Some(c) = classify_buy(t) {
                round.type_ = c.type_;
                if let Some(s) = c.sym {
                    if s.truthy() {
                        round.sym = Some(s);
                    }
                }
            }
            let round_idx = rounds.len();
            rounds.push(round);
            queue.push(Lot {
                tokens: out,
                cost,
                round_idx,
            });
            spent += cost;
        } else {
            let amt = js_number_or_zero(t.get("input_amount"));
            let bnb = js_number_or_zero(t.get("output_amount"));
            let mut seg: Vec<(usize, f64)> = Vec::new();
            let mut need = amt;
            let mut i = 0usize;
            while i < queue.len() && need > 0.0 {
                let take = js_math_min(need, queue[i].tokens);
                if take > 0.0 {
                    seg.push((i, take));
                    need -= take;
                }
                i += 1;
            }
            let mut total = 0.0f64;
            for (_, take) in &seg {
                total += *take;
            }
            if total <= 0.0 {
                received += bnb;
                continue;
            }
            for (idx, take) in seg {
                let unit = queue[idx].cost / queue[idx].tokens;
                let tok_cost = unit * take;
                queue[idx].tokens -= take;
                queue[idx].cost -= tok_cost;
                let ri = queue[idx].round_idx;
                rounds[ri].received += bnb * (take / total);
                rounds[ri].sold_cost += tok_cost;
            }
            received += bnb;
            while !queue.is_empty() && queue[0].tokens <= ROUND_DUST_THRESHOLD {
                queue.remove(0);
            }
        }
    }
    for r in rounds.iter_mut() {
        r.remaining_cost = js_math_max(0.0, r.cost - r.sold_cost);
        r.pnl = r.received + r.remaining_cost - r.cost;
        r.roi_pct = if r.cost > 0.0 {
            (r.pnl / r.cost) * 100.0
        } else {
            0.0
        };
    }
    let mut remaining_cost = 0.0f64;
    for lot in &queue {
        remaining_cost += lot.cost;
    }
    RoundAttribution {
        rounds,
        token_pnl: received + remaining_cost - spent,
        spent,
        received,
        remaining_cost,
    }
}

// ── Experiment-level attribution (CLI pure core) ──

#[derive(Debug, Clone, PartialEq, Default)]
pub struct TypeAgg {
    pub n: usize,
    pub w: usize,
    pub pnl: f64,
    pub cost: f64,
    pub rois: Vec<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AttributionExperiment {
    pub by_type: Vec<(String, TypeAgg)>,
    pub per_token: Vec<(JsonValue, f64)>,
    pub st: StatsFromReturns,
    pub unmatched: usize,
}

#[derive(Clone)]
struct SigEntry {
    ts: f64,
    type_: String,
    sym: Option<JsonValue>,
}

fn date_parse_value(v: Option<&JsonValue>) -> f64 {
    match v {
        None => f64::NAN,
        Some(JsonValue::String(s)) => time_iso::js_date_parse_ms(s),
        Some(x) => time_iso::js_date_parse_ms(&x.js_to_string()),
    }
}

fn engine_ok(t: &JsonValue) -> bool {
    matches!(t.get("status"), Some(JsonValue::String(s)) if s == "success")
        || matches!(t.get("trade_status"), Some(JsonValue::String(s)) if s == "success")
}

fn flag_ok(t: &JsonValue) -> bool {
    match t.get("success") {
        Some(JsonValue::Bool(true)) => true,
        Some(JsonValue::String(s)) if s == "true" => true,
        _ => false,
    }
}

fn same_value_zero_opt(a: &Option<JsonValue>, b: &Option<JsonValue>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(JsonValue::Number(x)), Some(JsonValue::Number(y))) => {
            (x.is_nan() && y.is_nan()) || x == y
        }
        (Some(x), Some(y)) => crate::tick_cache::codec::js_strict_equal(x, y),
        _ => false,
    }
}

fn addr_display(v: &Option<JsonValue>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(x) => x.js_to_string(),
    }
}

fn point_type_of_signal(s: &JsonValue) -> String {
    // (s.metadata && s.metadata.pointType && s.metadata.pointType.type) || 'unknown'
    let val = s
        .get("metadata")
        .filter(|m| m.truthy())
        .and_then(|m| m.get("pointType"))
        .filter(|p| p.truthy())
        .and_then(|p| p.get("type"));
    match val {
        Some(v) if v.truthy() => v.js_to_string(),
        _ => "unknown".to_string(),
    }
}

/// `attributeExperiment(db, svc, expId)` pure core given already-fetched
/// trades/signals (signals query: action='buy', executed=true, ordered by id).
pub fn attribute_experiment(
    experiment_id: &str,
    trades: &[JsonValue],
    signals: &[JsonValue],
) -> Result<AttributionExperiment, StatsError> {
    let mismatched = trades
        .iter()
        .filter(|t| engine_ok(t) != flag_ok(t))
        .count();
    if mismatched > 0 {
        return Err(StatsError(format!(
            "成交成功字段不一致：{} 行的 success 列 ≠ trade_status 列（请先核对数据）",
            mismatched
        )));
    }
    let ok_t: Vec<&JsonValue> = trades.iter().filter(|t| engine_ok(t)).collect();
    // Unique token_address set (SameValueZero; missing/undefined distinct from null).
    let mut tokens: Vec<Option<JsonValue>> = Vec::new();
    for t in &ok_t {
        let addr = t.get("token_address").cloned();
        if !tokens.iter().any(|p| same_value_zero_opt(p, &addr)) {
            tokens.push(addr);
        }
    }
    // Signals grouped by String(token_address) (JS CLI: String(s.token_address)).
    let mut sig_by_tok: Vec<(String, Vec<SigEntry>)> = Vec::new();
    for s in signals {
        let key = match s.get("token_address") {
            Some(v) => v.js_to_string(),
            None => "undefined".to_string(),
        };
        let entry = SigEntry {
            ts: date_parse_value(s.get("created_at")),
            type_: point_type_of_signal(s),
            sym: s.get("token_symbol").cloned(),
        };
        if let Some(slot) = sig_by_tok.iter_mut().find(|(k, _)| *k == key) {
            slot.1.push(entry);
        } else {
            sig_by_tok.push((key, vec![entry]));
        }
    }
    let mut by_type: Vec<(String, TypeAgg)> = Vec::new();
    let mut per_token: Vec<(JsonValue, f64)> = Vec::new();
    let mut unmatched = 0usize;
    for a in &tokens {
        let rows: Vec<JsonValue> = ok_t
            .iter()
            .filter(|t| {
                let ta = t.get("token_address").cloned();
                same_value_zero_opt(&ta, a)
            })
            .map(|t| (*t).clone())
            .collect();
        let a_key = addr_display(a);
        let mut pool: Vec<SigEntry> = sig_by_tok
            .iter()
            .find(|(k, _)| *k == a_key)
            .map(|(_, v)| v.clone())
            .unwrap_or_default();
        let mut classify = |buy: &JsonValue| -> Option<BuyClass> {
            let ts = date_parse_value(buy.get("created_at"));
            let mut best: Option<usize> = None;
            let mut best_d = SIGNAL_MATCH_TOLERANCE_MS;
            for (i, s) in pool.iter().enumerate() {
                let d = (s.ts - ts).abs();
                if d < best_d {
                    best_d = d;
                    best = Some(i);
                }
            }
            match best {
                None => {
                    unmatched += 1;
                    None
                }
                Some(i) => {
                    let s = pool.remove(i);
                    Some(BuyClass {
                        type_: s.type_,
                        sym: s.sym,
                    })
                }
            }
        };
        let mine = attribute_rounds(&rows, &mut classify);
        let official = calculate_token_pnl_opt(a.as_ref(), trades);
        let off_pnl = official
            .as_ref()
            .map(|o: &TokenPnL| o.total_received + o.remaining_cost - o.total_spent)
            .unwrap_or(0.0);
        if (mine.token_pnl - off_pnl).abs() > EPS {
            let exp_slice = js_json::slice_utf16(experiment_id, 8);
            return Err(StatsError(format!(
                "对账失败 {} 票 {}：回合口径 {} ≠ 引擎官方 {}",
                exp_slice,
                a_key,
                js_json::json_number_display(mine.token_pnl),
                js_json::json_number_display(off_pnl)
            )));
        }
        let addr_val = a.clone().unwrap_or(JsonValue::Null);
        per_token.push((addr_val, off_pnl));
        for r in &mine.rounds {
            let idx = by_type
                .iter()
                .position(|(k, _)| *k == r.type_)
                .unwrap_or_else(|| {
                    by_type.push((r.type_.clone(), TypeAgg::default()));
                    by_type.len() - 1
                });
            let agg = &mut by_type[idx].1;
            agg.n += 1;
            agg.cost += r.cost;
            agg.pnl += r.pnl;
            agg.rois.push(r.roi_pct);
            if r.pnl > EPS {
                agg.w += 1;
            }
        }
    }
    let mut rets: Vec<TokenPnL> = Vec::new();
    for a in &tokens {
        if let Some(p) = calculate_token_pnl_opt(a.as_ref(), trades) {
            rets.push(p);
        }
    }
    let st = calculate_stats_from_returns(&rets);
    Ok(AttributionExperiment {
        by_type,
        per_token,
        st,
        unmatched,
    })
}

// ── printTypeTable formatting ──

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn pad_end(s: &str, width: usize) -> String {
    let len = utf16_len(s);
    if len >= width {
        s.to_string()
    } else {
        format!("{}{}", s, " ".repeat(width - len))
    }
}

fn pad_start(s: &str, width: usize) -> String {
    let len = utf16_len(s);
    if len >= width {
        s.to_string()
    } else {
        format!("{}{}", " ".repeat(width - len), s)
    }
}

fn fixed(x: f64, digits: usize) -> String {
    jsnum::to_fixed(x, Some(&JsValue::Number(digits as f64)))
        .unwrap_or_else(|_| "NaN".to_string())
}

fn sgn(x: f64, digits: usize) -> String {
    let sign = if x >= 0.0 { "+" } else { "" };
    format!("{}{}", sign, fixed(x, digits))
}

fn js_sub_cmp(a: f64, b: f64) -> Ordering {
    let d = a - b;
    if d.is_nan() || d == 0.0 {
        Ordering::Equal
    } else if d < 0.0 {
        Ordering::Less
    } else {
        Ordering::Greater
    }
}

pub const TYPE_TABLE_HEADER: &str =
    "类型                          | 回合  胜率 | 净额(B)    | 成本(B)  | ROI(净额/成本) | 逐轮中位 | 逐轮均值";

/// `printTypeTable(title, byType)` text (lines joined by `\n`; first line is
/// `\n<title>` matching console.log's leading newline).
pub fn format_type_table(title: &str, by_type: &[(String, TypeAgg)]) -> String {
    format_type_table_lines(title, by_type).join("\n")
}

/// Console.log argument lines corresponding to `printTypeTable(title, byType)`
/// (first argument includes the leading newline).
pub fn format_type_table_lines(title: &str, by_type: &[(String, TypeAgg)]) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    lines.push(format!("\n{}", title));
    lines.push(TYPE_TABLE_HEADER.to_string());
    let mut sorted: Vec<&(String, TypeAgg)> = by_type.iter().collect();
    sorted.sort_by(|x, y| js_sub_cmp(y.1.pnl, x.1.pnl));
    for (pt, s) in sorted {
        let mut rois = s.rois.clone();
        rois.sort_by(|x, y| js_sub_cmp(*x, *y));
        let med = if !rois.is_empty() {
            rois[rois.len() / 2]
        } else {
            f64::NAN
        };
        let mean = if !rois.is_empty() {
            let mut acc = 0.0f64;
            for r in &rois {
                acc += *r;
            }
            acc / rois.len() as f64
        } else {
            f64::NAN
        };
        let win_round = jsnum::round(s.w as f64 / js_math_max(1.0, s.n as f64) * 100.0);
        let roi = s.pnl / js_math_max(1e-9, s.cost) * 100.0;
        let med_str = format!(
            "{}{}",
            if med >= 0.0 { "+" } else { "" },
            pad_start(&fixed(med, 1), 6)
        );
        let mean_str = format!(
            "{}{}",
            if mean >= 0.0 { "+" } else { "" },
            pad_start(&fixed(mean, 2), 6)
        );
        lines.push(format!(
            "{} | {} {}% | {} | {} | {}% | {}% | {}%",
            pad_end(pt, 28),
            pad_start(&js_json::json_number_display(s.n as f64), 3),
            pad_start(&js_json::json_number_display(win_round), 3),
            pad_start(&sgn(s.pnl, 4), 10),
            pad_start(&fixed(s.cost, 2), 8),
            pad_start(&fixed(roi, 2), 13),
            med_str,
            mean_str
        ));
    }
    let mut n_total = 0usize;
    let mut w_total = 0usize;
    let mut p_total = 0.0f64;
    let mut c_total = 0.0f64;
    for (_, s) in by_type {
        n_total += s.n;
        w_total += s.w;
        p_total += s.pnl;
        c_total += s.cost;
    }
    let win_round = jsnum::round(w_total as f64 / js_math_max(1.0, n_total as f64) * 100.0);
    let roi = p_total / js_math_max(1e-9, c_total) * 100.0;
    lines.push(format!(
        "{} | {} {}% | {} | {} | {}% |",
        pad_end("合计（回合口径）", 26),
        pad_start(&js_json::json_number_display(n_total as f64), 3),
        pad_start(&js_json::json_number_display(win_round), 3),
        pad_start(&sgn(p_total, 4), 10),
        pad_start(&fixed(c_total, 2), 8),
        pad_start(&fixed(roi, 2), 13)
    ));
    lines
}

/// Per-experiment summary line printed by CLI.
pub fn format_experiment_summary_line(exp_id: &str, res: &AttributionExperiment) -> String {
    let fixed = |x: f64, d: usize| fixed(x, d);
    let st = &res.st;
    format!(
        "\n━━ {} ━━ 引擎官方：{} 票 胜 {}（{}%）净额 {} B 收益率 {}% ｜ 逐票对账全部通过 ｜ 买信号未匹配 {}",
        exp_id,
        st.total_tokens,
        st.profit_count,
        fixed(st.win_rate, 1),
        sgn(st.bnb_change, 4),
        fixed(st.total_return, 2),
        res.unmatched
    )
}

/// Merge byType maps across experiments (n/w/pnl/cost/rois accumulate).
pub fn merge_by_type(acc: &mut Vec<(String, TypeAgg)>, add: &[(String, TypeAgg)]) {
    for (pt, s) in add {
        if let Some(slot) = acc.iter_mut().find(|(k, _)| k == pt) {
            slot.1.n += s.n;
            slot.1.w += s.w;
            slot.1.pnl += s.pnl;
            slot.1.cost += s.cost;
            slot.1.rois.extend(s.rois.clone());
        } else {
            acc.push((pt.clone(), s.clone()));
        }
    }
}
