//! Participant GMGN profile aggregation (T193, `src/market-analysis/participant-profile.js`,
//! PP1) — pure observation keys (never gating). Zero DB/network/clock.

use richer_core::jsnum;
use richer_strategy::JsVal;

use crate::jsutil::{prop, to_fixed_num};

pub const PARTICIPANT_PROFILE_VERSION: &str = "PP1";
pub const BOT_TAGS: [&str; 3] = ["gmgn", "gmgn_go", "arbitrager"];
pub const SMALL_LOSER_MIN_USD: f64 = -2000.0;
pub const YOUNG_MAX_AGE_DAYS: f64 = 30.0;
pub const DEFAULT_TOP_N: f64 = 10.0;
pub const DEFAULT_MIN_BUY_BNB: f64 = 0.01;

/// `selectTopBuyers(tickRows, opts = {})` → array of `{wallet, bnb}`.
pub fn select_top_buyers(
    tick_rows: &[JsVal],
    top_n: Option<f64>,
    min_buy_bnb: Option<f64>,
) -> JsVal {
    let top_n = match top_n {
        Some(v) if v.is_finite() && v > 0.0 => jsnum::floor(v),
        _ => DEFAULT_TOP_N,
    };
    let min_bnb = match min_buy_bnb {
        Some(v) if v.is_finite() && v >= 0.0 => v,
        _ => DEFAULT_MIN_BUY_BNB,
    };
    let mut agg: Vec<(String, f64)> = Vec::new();
    for r in tick_rows {
        if matches!(r, JsVal::Null | JsVal::Undefined) {
            continue;
        }
        if !matches!(prop(r, "trade_type"), JsVal::String(ref s) if s == "buy") {
            continue;
        }
        let sv = prop(r, "sender_address");
        let tv = prop(r, "trader_address");
        let chosen = if sv.js_truthy() {
            sv
        } else if tv.js_truthy() {
            tv
        } else {
            JsVal::str("")
        };
        let w = chosen.js_to_string().to_lowercase();
        if w.is_empty() {
            continue;
        }
        let raw = prop(r, "bnb_amount").js_to_number();
        let bnb = if raw.is_nan() { 0.0 } else { raw };
        if let Some(pos) = agg.iter().position(|(k, _)| k == &w) {
            agg[pos].1 += bnb;
        } else {
            agg.push((w, bnb));
        }
    }
    let mut filtered: Vec<(String, f64)> = agg.into_iter().filter(|(_, b)| *b >= min_bnb).collect();
    filtered.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let out: Vec<JsVal> = filtered
        .into_iter()
        .take(top_n.max(0.0) as usize)
        .map(|(wallet, bnb)| {
            JsVal::object_pairs([
                ("wallet", JsVal::str(wallet)),
                ("bnb", JsVal::Number(to_fixed_num(bnb, 4))),
            ])
        })
        .collect();
    JsVal::array(out)
}

/// Lower median (even length → `s[n/2 - 1]`); `None` for empty.
pub fn median(values: &[f64]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    let mut s: Vec<f64> = values.to_vec();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let idx = ((s.len() - 1) / 2) as usize;
    s.get(idx).copied()
}

fn num_or_null(v: &JsVal) -> Option<f64> {
    if matches!(v, JsVal::Null | JsVal::Undefined) {
        return None;
    }
    let n = v.js_to_number();
    if n.is_finite() {
        Some(n)
    } else {
        None
    }
}

fn opt_num_js(v: Option<f64>) -> JsVal {
    match v {
        Some(x) => JsVal::Number(x),
        None => JsVal::Null,
    }
}

fn pct(part: usize, total: usize) -> Option<f64> {
    if total > 0 {
        Some(to_fixed_num(part as f64 / total as f64 * 100.0, 1))
    } else {
        None
    }
}

/// `aggregateParticipantProfile(topBuyers, profilesMap, { nowSec })`.
/// `profiles` is an ordered list of `(lowercase address, row)`.
pub fn aggregate_participant_profile(
    top_buyers: &[JsVal],
    profiles: &[(String, JsVal)],
    now_sec: Option<f64>,
) -> JsVal {
    struct Hit {
        token_num: Option<f64>,
        realized_profit: Option<f64>,
        winrate: Option<f64>,
        created_at_sec: Option<f64>,
        tags: Vec<String>,
    }
    let mut hit: Vec<Hit> = Vec::new();
    let mut wallets: Vec<JsVal> = Vec::new();
    for b in top_buyers {
        let wallet = prop(b, "wallet").js_to_string();
        let bnb = prop(b, "bnb");
        let row = profiles
            .iter()
            .find(|(k, _)| k == &wallet)
            .map(|(_, r)| r);
        let row = match row {
            Some(r) => r,
            None => {
                wallets.push(JsVal::object_pairs([
                    ("wallet", JsVal::str(wallet)),
                    ("buyBnb", bnb),
                    ("miss", JsVal::Bool(true)),
                ]));
                continue;
            }
        };
        let tags: Vec<String> = match prop(row, "tags") {
            JsVal::Array(a) => a.iter().map(|t| t.js_to_string()).collect(),
            _ => Vec::new(),
        };
        let token_num = num_or_null(&prop(row, "token_num"));
        let realized_profit = num_or_null(&prop(row, "realized_profit"));
        let winrate = num_or_null(&prop(row, "winrate"));
        let created_at_sec = num_or_null(&prop(row, "created_at_sec"));
        let info = JsVal::object_pairs([
            ("wallet", JsVal::str(wallet)),
            ("buyBnb", bnb),
            ("miss", JsVal::Bool(false)),
            (
                "tags",
                JsVal::array(tags.iter().map(|t| JsVal::str(t.clone())).collect()),
            ),
            ("tokenNum", opt_num_js(token_num)),
            ("realizedProfit", opt_num_js(realized_profit)),
            ("winrate", opt_num_js(winrate)),
            ("createdAtSec", opt_num_js(created_at_sec)),
        ]);
        wallets.push(info);
        hit.push(Hit {
            token_num,
            realized_profit,
            winrate,
            created_at_sec,
            tags,
        });
    }
    let tok_nums: Vec<f64> = hit.iter().filter_map(|h| h.token_num).collect();
    let rps: Vec<f64> = hit.iter().filter_map(|h| h.realized_profit).collect();
    let wrs: Vec<f64> = hit.iter().filter_map(|h| h.winrate).collect();
    let bot_hit = hit
        .iter()
        .filter(|h| h.tags.iter().any(|t| BOT_TAGS.iter().any(|b| b == t)))
        .count();
    let small_loser = rps
        .iter()
        .filter(|v| **v <= 0.0 && **v > SMALL_LOSER_MIN_USD)
        .count();
    let young_pct = match now_sec {
        Some(now) => {
            let with_age: Vec<&Hit> = hit
                .iter()
                .filter(|h| matches!(h.created_at_sec, Some(c) if c > 0.0))
                .collect();
            let young = with_age
                .iter()
                .filter(|h| match h.created_at_sec {
                    Some(c) => now - c <= YOUNG_MAX_AGE_DAYS * 86400.0,
                    None => false,
                })
                .count();
            let denom = hit
                .iter()
                .filter(|h| h.created_at_sec.is_some())
                .count();
            pct(young, denom)
        }
        None => None,
    };
    let median_tok = opt_num_js(median(&tok_nums));
    let median_rp = if rps.is_empty() {
        JsVal::Null
    } else {
        JsVal::Number(to_fixed_num(median(&rps).unwrap_or(0.0), 2))
    };
    JsVal::object_pairs([
        ("version", JsVal::str(PARTICIPANT_PROFILE_VERSION)),
        ("selected", JsVal::Number(top_buyers.len() as f64)),
        ("profiled", JsVal::Number(hit.len() as f64)),
        ("medianTokenNum", median_tok),
        ("medianRealizedProfit", median_rp),
        ("medianWinrate", opt_num_js(median(&wrs))),
        ("smallLoserPct", opt_num_js(pct(small_loser, rps.len()))),
        ("youngPct", opt_num_js(young_pct)),
        ("botTagPct", opt_num_js(pct(bot_hit, hit.len()))),
        ("wallets", JsVal::array(wallets)),
    ])
}
