//! Participant GMGN profile aggregation (`src/market-analysis/participant-profile.js`, T193).

use richer_strategy::JsVal;
use serde_json::Value;

use crate::jsutil::*;

pub const PARTICIPANT_PROFILE_VERSION: &str = "PP1";
pub const BOT_TAGS: [&str; 3] = ["gmgn", "gmgn_go", "arbitrager"];
pub const SMALL_LOSER_MIN_USD: f64 = -2000.0;
pub const YOUNG_MAX_AGE_DAYS: f64 = 30.0;
pub const DEFAULTS_TOP_N: f64 = 10.0;
pub const DEFAULTS_MIN_BUY_BNB: f64 = 0.01;

fn iter_values(v: &JsVal, label: &str) -> Result<Vec<JsVal>, String> {
    if !v.js_truthy() {
        return Ok(Vec::new());
    }
    match v {
        JsVal::Array(items) => Ok(items.to_vec()),
        JsVal::String(s) => Ok(s.chars().map(|c| JsVal::String(c.to_string())).collect()),
        JsVal::Object(_) => {
            if let Some(pairs) = as_map_entries(v) {
                return Ok(pairs
                    .into_iter()
                    .map(|(k, val)| JsVal::array(vec![k, val]))
                    .collect());
            }
            if let Some(items) = as_set_items(v) {
                return Ok(items);
            }
            Err(format!("({} || []) is not iterable", label))
        }
        _ => Err(format!("({} || []) is not iterable", label)),
    }
}

fn iter_len(v: &JsVal) -> Option<f64> {
    if !v.js_truthy() {
        return Some(0.0);
    }
    match v {
        JsVal::Array(items) => Some(items.len() as f64),
        JsVal::String(s) => Some(s.encode_utf16().count() as f64),
        JsVal::Object(_) => as_map_entries(v)
            .map(|p| p.len() as f64)
            .or_else(|| as_set_items(v).map(|p| p.len() as f64)),
        _ => None,
    }
}

fn parse_opts<'a>(opts: &'a JsVal, field: &str) -> Result<Option<&'a JsVal>, String> {
    match opts {
        JsVal::Undefined => Ok(None),
        JsVal::Null => Err(format!(
            "Cannot read properties of null (reading '{}')",
            field
        )),
        _ => Ok(Some(opts)),
    }
}

/// `selectTopBuyers(tickRows, opts = {})`.
pub fn select_top_buyers(tick_rows: &JsVal, opts: &JsVal) -> Result<Vec<(String, f64)>, String> {
    let opts_ref = parse_opts(opts, "topN")?;
    let (top_n_raw, min_bnb_raw) = match opts_ref {
        Some(o) => (prop(o, "topN"), prop(o, "minBuyBnb")),
        None => (JsVal::Undefined, JsVal::Undefined),
    };
    let top_n = match top_n_raw {
        JsVal::Number(n) if n.is_finite() && n > 0.0 => floor(n),
        _ => DEFAULTS_TOP_N,
    };
    let min_bnb = match min_bnb_raw {
        JsVal::Number(n) if n.is_finite() && n >= 0.0 => n,
        _ => DEFAULTS_MIN_BUY_BNB,
    };
    let rows = iter_values(tick_rows, "tickRows")?;
    let mut agg: indexmap::IndexMap<String, f64> = indexmap::IndexMap::new();
    for r in rows.iter() {
        if !r.js_truthy() {
            continue;
        }
        if !matches!(prop(r, "trade_type"), JsVal::String(ref s) if s == "buy") {
            continue;
        }
        let mut w_val = prop(r, "sender_address");
        if !w_val.js_truthy() {
            w_val = prop(r, "trader_address");
        }
        if !w_val.js_truthy() {
            w_val = JsVal::str("");
        }
        let w = js_lowercase(&w_val.js_to_string());
        if w.is_empty() {
            continue;
        }
        let bnb = num_or_zero(&prop(r, "bnb_amount"));
        let prev = agg.get(&w).copied().unwrap_or(0.0);
        // JS `agg.get(w) || 0`: NaN / 0 / -0 -> 0 (Infinity preserved).
        let prev = if prev.is_nan() || prev == 0.0 { 0.0 } else { prev };
        agg.insert(w, prev + bnb);
    }
    let mut pairs: Vec<(String, f64)> = agg
        .into_iter()
        .filter(|(_, bnb)| *bnb >= min_bnb)
        .collect();
    crate::v8_sort::v8_sort_by(&mut pairs, |a, b| {
        let d = b.1 - a.1;
        if d.is_nan() || d == 0.0 {
            std::cmp::Ordering::Equal
        } else if d < 0.0 {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        }
    });
    let take = if top_n <= 0.0 {
        0usize
    } else if top_n >= pairs.len() as f64 {
        pairs.len()
    } else {
        top_n as usize
    };
    Ok(pairs
        .into_iter()
        .take(take)
        .map(|(wallet, bnb)| (wallet, to_fixed_num(bnb, 4)))
        .collect())
}

/// `selectTopBuyers` Value output.
pub fn select_top_buyers_json(tick_rows: &JsVal, opts: &JsVal) -> Result<Value, String> {
    let top = select_top_buyers(tick_rows, opts)?;
    Ok(Value::Array(
        top.into_iter()
            .map(|(wallet, bnb)| jobj(vec![("wallet", Value::String(wallet)), ("bnb", jnum(bnb))]))
            .collect(),
    ))
}

fn median_f64(values: &[f64]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    let mut s: Vec<f64> = values.to_vec();
    s.sort_by(|a, b| {
        let d = a - b;
        if d.is_nan() || d == 0.0 {
            std::cmp::Ordering::Equal
        } else if d < 0.0 {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        }
    });
    let idx = floor((s.len() as f64 - 1.0) / 2.0);
    s.get(idx as usize).copied()
}

fn same_value_zero(a: &JsVal, b: &JsVal) -> bool {
    match (a, b) {
        (JsVal::Number(x), JsVal::Number(y)) => {
            (x.is_nan() && y.is_nan()) || (*x == *y)
        }
        _ => a.js_strict_eq(b),
    }
}

fn num_field(v: &JsVal) -> Option<f64> {
    if v.is_nullish() {
        return None;
    }
    let n = to_num(v);
    if n.is_finite() {
        Some(n)
    } else {
        None
    }
}

fn pct(part: usize, total: usize) -> Option<f64> {
    if total > 0 {
        Some(to_fixed_num(part as f64 / total as f64 * 100.0, 1))
    } else {
        None
    }
}

fn opt_val(v: Option<f64>) -> Value {
    match v {
        Some(x) => jnum(x),
        None => Value::Null,
    }
}

/// `aggregateParticipantProfile(topBuyers, profiles, opts = {})`.
pub fn aggregate_participant_profile(
    top_buyers: &JsVal,
    profiles: &JsVal,
    opts: &JsVal,
) -> Result<Value, String> {
    let opts_ref = parse_opts(opts, "nowSec")?;
    let now_sec: Option<f64> = match opts_ref {
        Some(o) => match prop(o, "nowSec") {
            JsVal::Number(n) if n.is_finite() => Some(n),
            _ => None,
        },
        None => None,
    };
    let map_entries: Option<Vec<(JsVal, JsVal)>> = as_map_entries(profiles);
    let top_len = iter_len(top_buyers);
    let buyers = iter_values(top_buyers, "topBuyers")?;

    struct Hit {
        wallet: JsVal,
        buy_bnb: JsVal,
        tags: Vec<String>,
        token_num: Option<f64>,
        realized_profit: Option<f64>,
        winrate: Option<f64>,
        created_at_sec: Option<f64>,
    }
    struct WalletEntry {
        wallet: JsVal,
        buy_bnb: JsVal,
        miss: bool,
        hit: Option<usize>,
    }
    let mut hit: Vec<Hit> = Vec::new();
    let mut wallets: Vec<WalletEntry> = Vec::new();
    for b in buyers.iter() {
        if b.is_nullish() {
            return Err(format!(
                "Cannot read properties of {} (reading 'wallet')",
                str_of(b)
            ));
        }
        let wallet = prop(b, "wallet");
        let buy_bnb = prop(b, "bnb");
        let entries_ref = match &map_entries {
            Some(p) => p,
            None => {
                if profiles.is_nullish() {
                    return Err(format!(
                        "Cannot read properties of {} (reading 'get')",
                        str_of(profiles)
                    ));
                }
                return Err("profiles.get is not a function".to_string());
            }
        };
        let row = entries_ref
            .iter()
            .find(|(k, _)| same_value_zero(k, &wallet))
            .map(|(_, v)| v.clone())
            .unwrap_or(JsVal::Undefined);
        if !row.js_truthy() {
            wallets.push(WalletEntry {
                wallet,
                buy_bnb,
                miss: true,
                hit: None,
            });
            continue;
        }
        let tags = match prop(&row, "tags") {
            JsVal::Array(items) => items.iter().map(|v| v.js_to_string()).collect::<Vec<String>>(),
            _ => Vec::new(),
        };
        let h = Hit {
            wallet: wallet.clone(),
            buy_bnb: buy_bnb.clone(),
            tags,
            token_num: num_field(&prop(&row, "token_num")),
            realized_profit: num_field(&prop(&row, "realized_profit")),
            winrate: num_field(&prop(&row, "winrate")),
            created_at_sec: num_field(&prop(&row, "created_at_sec")),
        };
        let idx = hit.len();
        hit.push(h);
        wallets.push(WalletEntry {
            wallet,
            buy_bnb,
            miss: false,
            hit: Some(idx),
        });
    }

    let tok_nums: Vec<f64> = hit.iter().filter_map(|h| h.token_num).collect();
    let rps: Vec<f64> = hit.iter().filter_map(|h| h.realized_profit).collect();
    let wrs: Vec<f64> = hit.iter().filter_map(|h| h.winrate).collect();
    let bot_hit = hit
        .iter()
        .filter(|h| h.tags.iter().any(|t| BOT_TAGS.contains(&t.as_str())))
        .count();
    let small_loser = rps
        .iter()
        .filter(|v| **v <= 0.0 && **v > SMALL_LOSER_MIN_USD)
        .count();
    let young_count: Option<usize> = match now_sec {
        Some(now) => {
            let with_age: Vec<&Hit> = hit
                .iter()
                .filter(|h| matches!(h.created_at_sec, Some(c) if c > 0.0))
                .collect();
            Some(
                with_age
                    .iter()
                    .filter(|h| {
                        let c = h.created_at_sec.unwrap_or(0.0);
                        now - c <= YOUNG_MAX_AGE_DAYS * 86400.0
                    })
                    .count(),
            )
        }
        None => None,
    };
    let young_denom = hit
        .iter()
        .filter(|h| h.created_at_sec.is_some())
        .count();
    let median_token = median_f64(&tok_nums);
    let median_rp = match median_f64(&rps) {
        Some(m) => Some(to_fixed_num(m, 2)),
        None => None,
    };
    let median_wr = median_f64(&wrs);

    let wallets_json = Value::Array(
        wallets
            .into_iter()
            .map(|w| {
                if w.miss {
                    jobj(vec![
                        ("wallet", jval(&w.wallet)),
                        ("buyBnb", jval(&w.buy_bnb)),
                        ("miss", Value::Bool(true)),
                    ])
                } else {
                    let h = &hit[w.hit.unwrap_or(0)];
                    jobj(vec![
                        ("wallet", jval(&h.wallet)),
                        ("buyBnb", jval(&h.buy_bnb)),
                        ("miss", Value::Bool(false)),
                        (
                            "tags",
                            Value::Array(h.tags.iter().cloned().map(Value::String).collect()),
                        ),
                        ("tokenNum", opt_val(h.token_num)),
                        ("realizedProfit", opt_val(h.realized_profit)),
                        ("winrate", opt_val(h.winrate)),
                        ("createdAtSec", opt_val(h.created_at_sec)),
                    ])
                }
            })
            .collect(),
    );

    Ok(jobj(vec![
        ("version", Value::String(PARTICIPANT_PROFILE_VERSION.to_string())),
        ("selected", opt_val(top_len)),
        ("profiled", jnum(hit.len() as f64)),
        ("medianTokenNum", opt_val(median_token)),
        ("medianRealizedProfit", opt_val(median_rp)),
        ("medianWinrate", opt_val(median_wr)),
        ("smallLoserPct", opt_val(pct(small_loser, rps.len()))),
        (
            "youngPct",
            opt_val(young_count.and_then(|yc| pct(yc, young_denom))),
        ),
        ("botTagPct", opt_val(pct(bot_hit, hit.len()))),
        ("wallets", wallets_json),
    ]))
}
