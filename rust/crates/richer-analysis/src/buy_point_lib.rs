//! Buy-point test-set pure lib (`scripts/buy-point/lib.mjs`, baseline
//! 093732b3): dedupe, as-of slicing, forward returns, episode PnL, trade
//! point mapping and cheat-grade filtering. Zero DB/network/clock.

use std::cmp::Ordering;

use richer_strategy::JsVal;

use crate::cheat_regression_lib::anchor_count_at;
use crate::engine_contract::JsThrowError;
use crate::jsutil::{prop, to_fixed_num, to_num};
use crate::jstime::{date_parse_value, to_iso_string};
use crate::v8_sort::v8_sort_by;

pub const FWD_HORIZONS_SEC: [f64; 3] = [60.0, 300.0, 900.0];

/// Re-export of the shared anchor counter (single source: cheat lib).
pub use crate::cheat_regression_lib::anchor_count_at as anchor_count_at_reexport;

fn obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(entries)
}

fn arr_of(v: &JsVal) -> &[JsVal] {
    match v {
        JsVal::Array(a) => a.as_slice(),
        _ => &[],
    }
}

fn js_num_cmp(diff: f64) -> Ordering {
    if diff.is_nan() {
        Ordering::Equal
    } else if diff < 0.0 {
        Ordering::Less
    } else if diff > 0.0 {
        Ordering::Greater
    } else {
        Ordering::Equal
    }
}

fn or_diff(parts: &[f64]) -> f64 {
    for &d in parts {
        if !d.is_nan() && d != 0.0 {
            return d;
        }
    }
    0.0
}

/// JS `String.prototype.localeCompare` for ASCII/identifier strings (UTF-16
/// code-unit order; matches the spec's codepoint tie-break note).
pub fn locale_compare(a: &str, b: &str) -> f64 {
    let ua: Vec<u16> = a.encode_utf16().collect();
    let ub: Vec<u16> = b.encode_utf16().collect();
    match ua.cmp(&ub) {
        Ordering::Less => -1.0,
        Ordering::Greater => 1.0,
        Ordering::Equal => 0.0,
    }
}

fn sig_created_ms(s: &JsVal) -> f64 {
    date_parse_value(&prop(s, "created_at"))
}

fn sig_cmp(a: &JsVal, b: &JsVal) -> Ordering {
    let d_time = sig_created_ms(a) - sig_created_ms(b);
    let d_id = locale_compare(
        &prop(a, "id").js_to_string(),
        &prop(b, "id").js_to_string(),
    );
    js_num_cmp(or_diff(&[d_time, d_id]))
}

/// `dedupeBuySignals(signals, windowSec = 60)`.
pub fn dedupe_buy_signals(signals: &JsVal, window_sec: f64) -> JsVal {
    let w = window_sec * 1000.0;
    let mut group_keys: Vec<String> = Vec::new();
    let mut groups: Vec<Vec<JsVal>> = Vec::new();
    for s in arr_of(signals) {
        let token_v = if s.js_truthy() {
            prop(s, "token_address")
        } else {
            JsVal::Undefined
        };
        let k = if token_v.js_truthy() {
            token_v.js_to_string().to_lowercase()
        } else {
            String::new()
        };
        if k.is_empty() {
            continue;
        }
        if let Some(pos) = group_keys.iter().position(|x| *x == k) {
            groups[pos].push(s.clone());
        } else {
            group_keys.push(k);
            groups.push(vec![s.clone()]);
        }
    }
    let mut kept: Vec<JsVal> = Vec::new();
    for mut group in groups {
        v8_sort_by(&mut group, |a, b| sig_cmp(a, b));
        let mut last_kept_ms: Option<f64> = None;
        for s in group {
            let t = sig_created_ms(&s);
            if !t.is_finite() {
                continue;
            }
            let keep = match last_kept_ms {
                None => true,
                Some(last) => t - last > w,
            };
            if keep {
                kept.push(s);
                last_kept_ms = Some(t);
            }
        }
    }
    v8_sort_by(&mut kept, |a, b| sig_cmp(a, b));
    JsVal::array(kept)
}

/// `sliceAsOf(rowsAsc, n)` — throws JS `Error` on invalid `n` / short rows.
pub fn slice_as_of(rows_asc: &JsVal, n: &JsVal) -> Result<JsVal, JsThrowError> {
    let n_is_int = matches!(n, JsVal::Number(x) if x.is_finite() && x.fract() == 0.0);
    let n_num = to_num(n);
    if !n_is_int || n_num < 0.0 {
        return Err(JsThrowError::error(format!(
            "sliceAsOf: n 非法（{}）",
            n.js_to_string()
        )));
    }
    let rows: &[JsVal] = match rows_asc {
        JsVal::Array(a) => a.as_slice(),
        _ => {
            return Err(JsThrowError::error(format!(
                "sliceAsOf: 行数不足（{} < {}）——ticks 文件与 set 锚漂移",
                if rows_asc.js_truthy() {
                    prop(rows_asc, "length").js_to_string()
                } else {
                    "0".to_string()
                },
                n.js_to_string()
            )));
        }
    };
    let count = n_num as usize;
    if rows.len() < count {
        return Err(JsThrowError::error(format!(
            "sliceAsOf: 行数不足（{} < {}）——ticks 文件与 set 锚漂移",
            rows.len(),
            n.js_to_string()
        )));
    }
    Ok(JsVal::array(rows[..count].to_vec()))
}

fn reliable_price(r: &JsVal) -> Option<f64> {
    if !r.js_truthy() {
        return None;
    }
    if prop(r, "price_outlier").js_truthy() {
        return None;
    }
    let px = to_num(&prop(r, "price_bnb"));
    if px > 0.0 {
        Some(px)
    } else {
        None
    }
}

/// `computeForwardReturns(rowsAsc, anchorCount, {horizonsSec})`.
pub fn compute_forward_returns(
    rows_asc: &JsVal,
    anchor_count: &JsVal,
    horizons_sec: Option<&JsVal>,
) -> JsVal {
    let is_int = matches!(anchor_count, JsVal::Number(x) if x.is_finite() && x.fract() == 0.0);
    let ac_num = to_num(anchor_count);
    if !is_int || ac_num <= 0.0 {
        return JsVal::Null;
    }
    let rows = arr_of(rows_asc);
    let ac = ac_num as usize;
    let limit = ac.min(rows.len());
    let mut entry: Option<f64> = None;
    let mut ta = f64::NEG_INFINITY;
    for r in &rows[..limit] {
        let bt_v = if r.js_truthy() {
            prop(r, "block_time")
        } else {
            r.clone()
        };
        let bt = date_parse_value(&bt_v);
        if bt.is_finite() && bt > ta {
            ta = bt;
        }
        if let Some(p) = reliable_price(r) {
            entry = Some(p);
        }
    }
    let entry = match entry {
        Some(e) => e,
        None => return JsVal::Null,
    };
    if !ta.is_finite() {
        return JsVal::Null;
    }
    // JS preserves the raw `horizonsSec` array (e.g. string elements) in output
    // while arithmetic coerces each element via `H * 1000` / `tA + H`.
    let horizons_raw: Vec<JsVal> = match horizons_sec {
        Some(h) => match h {
            JsVal::Array(items) => items.to_vec(),
            _ => Vec::new(),
        },
        None => FWD_HORIZONS_SEC.iter().map(|&x| JsVal::Number(x)).collect(),
    };
    let mut by_entries: Vec<(String, JsVal)> = Vec::new();
    for h_item in &horizons_raw {
        let h = to_num(h_item);
        let mut win: Vec<f64> = Vec::new();
        for r in rows {
            let bt_v = if r.js_truthy() {
                prop(r, "block_time")
            } else {
                r.clone()
            };
            let bt = date_parse_value(&bt_v);
            if !bt.is_finite() || bt <= ta || bt > ta + h * 1000.0 {
                continue;
            }
            if let Some(p) = reliable_price(r) {
                win.push(p);
            }
        }
        let key = h_item.js_to_string();
        if win.len() < 2 {
            by_entries.push((key, JsVal::Null));
            continue;
        }
        let mut max = win[0];
        for &p in &win[1..] {
            if p > max {
                max = p;
            }
        }
        let last = win[win.len() - 1];
        let entry_obj = obj(vec![
            (
                "maxRisePct",
                JsVal::Number(to_fixed_num((max / entry - 1.0) * 100.0, 2)),
            ),
            (
                "lastPct",
                JsVal::Number(to_fixed_num((last / entry - 1.0) * 100.0, 2)),
            ),
            (
                "pullbackFromMaxPct",
                JsVal::Number(to_fixed_num((last / max - 1.0) * 100.0, 2)),
            ),
            ("ticks", JsVal::Number(win.len() as f64)),
        ]);
        by_entries.push((key, entry_obj));
    }
    let anchor_iso = match to_iso_string(ta) {
        Ok(s) => JsVal::String(s),
        Err(_) => return JsVal::Null,
    };
    obj(vec![
        ("entryPriceBnb", JsVal::Number(entry)),
        ("anchorTimeIso", anchor_iso),
        ("horizonsSec", JsVal::array(horizons_raw.clone())),
        ("byHorizon", JsVal::object_from(by_entries)),
    ])
}

/// `buildEpisodes(trades)`.
struct EpisodeAcc {
    trades: Vec<JsVal>,
    start_ts: f64,
    end_ts: f64,
}

impl EpisodeAcc {
    fn into_js(self, open: bool) -> JsVal {
        obj(vec![
            ("trades", JsVal::array(self.trades)),
            ("startTs", JsVal::Number(self.start_ts)),
            ("endTs", JsVal::Number(self.end_ts)),
            ("open", JsVal::Bool(open)),
        ])
    }
}

pub fn build_episodes(trades: &JsVal) -> JsVal {
    let mut eps: Vec<JsVal> = Vec::new();
    let mut cur: Option<EpisodeAcc> = None;
    let mut qty = 0.0f64;
    for t in arr_of(trades) {
        let exec_at = prop(t, "executed_at");
        let ts_v = if exec_at.js_truthy() {
            exec_at
        } else {
            prop(t, "created_at")
        };
        let ts = date_parse_value(&ts_v);
        let buy = matches!(prop(t, "trade_direction"), JsVal::String(s) if s == "buy");
        if cur.is_none() {
            cur = Some(EpisodeAcc {
                trades: Vec::new(),
                start_ts: ts,
                end_ts: ts,
            });
            qty = 0.0;
        }
        if let Some(acc) = cur.as_mut() {
            acc.trades.push(t.clone());
            acc.end_ts = ts;
        }
        let amt = if buy {
            to_num(&prop(t, "output_amount"))
        } else {
            -to_num(&prop(t, "input_amount"))
        };
        qty += amt;
        if qty <= 1e-9 {
            if let Some(acc) = cur.take() {
                eps.push(acc.into_js(false));
            }
        }
    }
    if let Some(acc) = cur {
        eps.push(acc.into_js(true));
    }
    JsVal::array(eps)
}

/// `episodePnlBnb(episode, {markPriceBnb = null})`.
pub fn episode_pnl_bnb(episode: &JsVal, mark_price_bnb: &JsVal) -> JsVal {
    if !episode.js_truthy() {
        return JsVal::Null;
    }
    let trades_v = prop(episode, "trades");
    let trades = match &trades_v {
        JsVal::Array(a) => a.as_slice(),
        _ => return JsVal::Null,
    };
    if trades.is_empty() {
        return JsVal::Null;
    }
    if !matches!(prop(&trades[0], "trade_direction"), JsVal::String(s) if s == "buy") {
        return JsVal::Null;
    }
    let mut qty = 0.0f64;
    let mut cost = 0.0f64;
    let mut proceeds = 0.0f64;
    for t in trades {
        let is_buy = matches!(prop(t, "trade_direction"), JsVal::String(s) if s == "buy");
        if is_buy {
            qty += to_num(&prop(t, "output_amount"));
            cost += to_num(&prop(t, "input_amount"));
        } else {
            qty -= to_num(&prop(t, "input_amount"));
            proceeds += to_num(&prop(t, "output_amount"));
        }
    }
    if !qty.is_finite() || qty < -1e-9 {
        return JsVal::Null;
    }
    let open = qty > 1e-9;
    let mut entries: Vec<(String, JsVal)> = vec![
        ("open".to_string(), JsVal::Bool(open)),
        (
            "openQtyToken".to_string(),
            JsVal::Number(if open { qty } else { 0.0 }),
        ),
        (
            "costBnb".to_string(),
            JsVal::Number(to_fixed_num(cost, 6)),
        ),
        (
            "proceedsBnb".to_string(),
            JsVal::Number(to_fixed_num(proceeds, 6)),
        ),
    ];
    let pnl = if open {
        let mark = to_num(mark_price_bnb);
        if mark.is_finite() && mark > 0.0 {
            JsVal::Number(to_fixed_num(proceeds - cost + qty * mark, 6))
        } else {
            JsVal::Null
        }
    } else {
        JsVal::Number(to_fixed_num(proceeds - cost, 6))
    };
    entries.push(("pnlBnb".to_string(), pnl));
    JsVal::object_from(entries)
}

/// `quoteTokenOf(rowsAsc)` — last truthy `quote_token` (null otherwise).
pub fn quote_token_of(rows_asc: &JsVal) -> JsVal {
    let mut q = JsVal::Null;
    for r in arr_of(rows_asc) {
        let v = if r.js_truthy() {
            prop(r, "quote_token")
        } else {
            r.clone()
        };
        if v.js_truthy() {
            q = v;
        }
    }
    q
}

/// `buildTradePoints(rows, expId)`.
pub fn build_trade_points(rows: &JsVal, exp_id: &JsVal) -> JsVal {
    let mut pts: Vec<JsVal> = Vec::new();
    for r in arr_of(rows) {
        let in_cur = if r.js_truthy() {
            prop(r, "input_currency")
        } else {
            JsVal::Undefined
        };
        let cur = if in_cur.js_truthy() {
            in_cur.js_to_string().to_uppercase()
        } else {
            String::new()
        };
        let input_bnb = to_num(&prop(r, "input_amount"));
        let out_tok = to_num(&prop(r, "output_amount"));
        let price_bnb = if cur.contains("BNB")
            && input_bnb.is_finite()
            && out_tok.is_finite()
            && input_bnb > 0.0
            && out_tok > 0.0
        {
            JsVal::Number(to_fixed_num(input_bnb / out_tok, 12))
        } else {
            JsVal::Null
        };
        let token_symbol_v = prop(r, "token_symbol");
        let token_symbol = if token_symbol_v.js_truthy() {
            token_symbol_v
        } else {
            JsVal::Null
        };
        let exec_at = prop(r, "executed_at");
        let created_at = if exec_at.js_truthy() {
            exec_at
        } else {
            prop(r, "created_at")
        };
        let signal_id_v = prop(r, "signal_id");
        let signal_id = if signal_id_v.js_truthy() {
            signal_id_v
        } else {
            JsVal::Null
        };
        let id = prop(r, "id");
        pts.push(obj(vec![
            ("id", id.clone()),
            ("token_address", prop(r, "token_address")),
            ("token_symbol", token_symbol),
            ("created_at", created_at),
            ("experiment_id", exp_id.clone()),
            ("signalId", signal_id),
            ("tradeId", id),
            ("priceBnb", price_bnb.clone()),
            (
                "signalInfo",
                obj(vec![
                    ("price", price_bnb),
                    ("strategyName", JsVal::Null),
                ]),
            ),
        ]));
    }
    JsVal::array(pts)
}

fn map_get_grade(grade_map: &JsVal, key: &str) -> JsVal {
    if let Some(entries) = crate::jsutil::as_map_entries(grade_map) {
        for (k, v) in entries {
            if k.js_to_string() == key {
                return v;
            }
        }
        return JsVal::Undefined;
    }
    if let JsVal::Object(entries) = grade_map {
        if let Some((_, v)) = entries.iter().find(|(k, _)| k == key) {
            return v.clone();
        }
    }
    JsVal::Undefined
}

/// `filterByCheatGrades(points, gradeMap)` → `{ kept, excluded }`.
pub fn filter_by_cheat_grades(points: &JsVal, grade_map: &JsVal) -> JsVal {
    let mut kept: Vec<JsVal> = Vec::new();
    let mut excluded: Vec<JsVal> = Vec::new();
    for p in arr_of(points) {
        let tok_v = if p.js_truthy() {
            prop(p, "token_address")
        } else {
            JsVal::Undefined
        };
        let key = if tok_v.js_truthy() {
            tok_v.js_to_string().to_lowercase()
        } else {
            String::new()
        };
        let gv = map_get_grade(grade_map, &key);
        let g = if gv.js_truthy() { gv } else { JsVal::Null };
        let is_bad = matches!(&g, JsVal::String(s) if s == "cheat" || s == "unhealthy");
        if is_bad {
            // JS: String(p.token_address).toLowerCase() (undefined → "undefined", "" → "").
            let tok_lower = tok_v.js_to_string().to_lowercase();
            excluded.push(obj(vec![
                ("token", JsVal::String(tok_lower)),
                ("grade", g),
            ]));
        } else {
            kept.push(p.clone());
        }
    }
    obj(vec![
        ("kept", JsVal::array(kept)),
        ("excluded", JsVal::array(excluded)),
    ])
}

/// Escaped alias to keep the shared anchor counter reachable from this module.
pub fn shared_anchor_count_at(rows_asc: &JsVal, iso_time: &JsVal) -> f64 {
    anchor_count_at(rows_asc, iso_time)
}
