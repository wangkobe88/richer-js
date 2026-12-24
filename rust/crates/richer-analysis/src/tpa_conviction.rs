//! TPA conviction-v1 kernel (`src/market-analysis/tpa-conviction.js`, TC1).

use indexmap::{IndexMap, IndexSet};
use richer_core::jsnum;
use richer_strategy::JsVal;
use serde_json::Value;

use crate::jstime::date_parse_value;
use crate::jsutil::*;

pub const TPA_CONVICTION_VERSION: &str = "TC1";
pub const TPA_CONVICTION_MODEL: &str = "conviction-v1";

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ConvictionLines {
    pub zhuang_strength_thr: f64,
    pub retail_willingness_thr: f64,
    pub conviction_thr: f64,
    pub zhuang_dump_line: f64,
}

pub const DEFAULT_CONVICTION_LINES: ConvictionLines = ConvictionLines {
    zhuang_strength_thr: 65.0,
    retail_willingness_thr: 60.0,
    conviction_thr: 60.0,
    zhuang_dump_line: 0.8,
};

pub const DEFAULT_EXCLUDE_CATEGORIES: [&str; 3] = ["wash", "high_mcap_wash", "pump_dump"];

#[derive(Debug, Clone, PartialEq)]
pub struct WalletHistoryConfig {
    pub enabled: bool,
    pub exclude_categories: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ConvictionConfig {
    pub enabled: bool,
    pub zhuang_top_n: f64,
    pub big_share_pct: f64,
    pub retail_count_ref: f64,
    pub top3_buy_bnb_ref: f64,
    pub recent_window_sec: f64,
    pub min_tick_bnb: f64,
    pub lines: ConvictionLines,
    pub wallet_history: WalletHistoryConfig,
}

impl Default for ConvictionConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            zhuang_top_n: 3.0,
            big_share_pct: 5.0,
            retail_count_ref: 15.0,
            top3_buy_bnb_ref: 2.0,
            recent_window_sec: 30.0,
            min_tick_bnb: 0.001,
            lines: DEFAULT_CONVICTION_LINES,
            wallet_history: WalletHistoryConfig {
                enabled: true,
                exclude_categories: DEFAULT_EXCLUDE_CATEGORIES
                    .iter()
                    .map(|s| (*s).to_string())
                    .collect(),
            },
        }
    }
}

fn assert_num(name: &str, v: f64, min: f64, max: f64, integer: bool) -> Result<f64, String> {
    let bad = !v.is_finite() || v < min || v > max || (integer && v.fract() != 0.0);
    if bad {
        let kind = if integer { "整数" } else { "有限数值" };
        let min_part = if min != f64::NEG_INFINITY {
            format!(" ≥{}", num_str(min))
        } else {
            String::new()
        };
        let max_part = if max != f64::INFINITY {
            format!(" ≤{}", num_str(max))
        } else {
            String::new()
        };
        return Err(format!(
            "[TpaConviction] {} 非法（={}，须{}{}{}）",
            name,
            num_str(v),
            kind,
            min_part,
            max_part
        ));
    }
    Ok(v)
}

fn resolve_lines(src: &JsVal) -> Result<ConvictionLines, String> {
    let s = if is_object_like(src) {
        src
    } else {
        &JsVal::object()
    };
    let pick = |k: &str, d: f64| -> f64 {
        let v = prop(s, k);
        if v.is_nullish() {
            d
        } else {
            to_num(&v)
        }
    };
    let zs = pick("zhuangStrengthThr", DEFAULT_CONVICTION_LINES.zhuang_strength_thr);
    let rw = pick("retailWillingnessThr", DEFAULT_CONVICTION_LINES.retail_willingness_thr);
    let ct = pick("convictionThr", DEFAULT_CONVICTION_LINES.conviction_thr);
    let zd = pick("zhuangDumpLine", DEFAULT_CONVICTION_LINES.zhuang_dump_line);
    Ok(ConvictionLines {
        zhuang_strength_thr: assert_num(
            "conviction.lines.zhuangStrengthThr",
            zs,
            0.0,
            100.0,
            false,
        )?,
        retail_willingness_thr: assert_num(
            "conviction.lines.retailWillingnessThr",
            rw,
            0.0,
            100.0,
            false,
        )?,
        conviction_thr: assert_num("conviction.lines.convictionThr", ct, 0.0, 100.0, false)?,
        zhuang_dump_line: assert_num(
            "conviction.lines.zhuangDumpLine",
            zd,
            0.000001,
            1.0,
            false,
        )?,
    })
}

fn resolve_wallet_history_config(src: &JsVal) -> Result<WalletHistoryConfig, String> {
    let s = if is_object_like(src) {
        src
    } else {
        &JsVal::object()
    };
    let ex_raw = prop(s, "excludeCategories");
    let ex = if matches!(ex_raw, JsVal::Undefined) {
        JsVal::array(
            DEFAULT_EXCLUDE_CATEGORIES
                .iter()
                .map(|s| JsVal::String((*s).to_string()))
                .collect(),
        )
    } else {
        ex_raw
    };
    let mut cats = Vec::new();
    let mut valid = true;
    match &ex {
        JsVal::Array(items) => {
            for it in items.iter() {
                match it {
                    JsVal::String(s) if !s.is_empty() => cats.push(s.clone()),
                    _ => {
                        valid = false;
                        break;
                    }
                }
            }
        }
        _ => valid = false,
    }
    if !valid {
        return Err(format!(
            "[TpaConviction] conviction.walletHistory.excludeCategories 非法（={}，须字符串数组）",
            ex.js_json_stringify()
        ));
    }
    let enabled = !matches!(prop(s, "enabled"), JsVal::Bool(false));
    Ok(WalletHistoryConfig {
        enabled,
        exclude_categories: cats,
    })
}

/// `resolveConvictionConfig(cfg)`.
pub fn resolve_conviction_config(cfg: &JsVal) -> Result<ConvictionConfig, String> {
    let src_owned;
    let src = if is_object_like(cfg) {
        cfg
    } else {
        src_owned = JsVal::object();
        &src_owned
    };
    let d = ConvictionConfig::default();
    let num = |k: &str, def: f64| -> f64 {
        let v = prop(src, k);
        if v.is_nullish() {
            def
        } else {
            to_num(&v)
        }
    };
    let enabled = !matches!(prop(src, "enabled"), JsVal::Bool(false));
    let zhuang_top_n = assert_num("conviction.zhuangTopN", num("zhuangTopN", d.zhuang_top_n), 1.0, f64::INFINITY, true)?;
    let big_share_pct = assert_num("conviction.bigSharePct", num("bigSharePct", d.big_share_pct), 0.000001, 100.0, false)?;
    let retail_count_ref = assert_num("conviction.retailCountRef", num("retailCountRef", d.retail_count_ref), 1.0, f64::INFINITY, false)?;
    let top3_buy_bnb_ref = assert_num("conviction.top3BuyBnbRef", num("top3BuyBnbRef", d.top3_buy_bnb_ref), 0.000001, f64::INFINITY, false)?;
    let recent_window_sec = assert_num("conviction.recentWindowSec", num("recentWindowSec", d.recent_window_sec), 0.001, f64::INFINITY, false)?;
    let min_tick_bnb = assert_num("conviction.minTickBnb", num("minTickBnb", d.min_tick_bnb), 0.0, f64::INFINITY, false)?;
    let lines = resolve_lines(&prop(src, "lines"))?;
    let wallet_history = resolve_wallet_history_config(&prop(src, "walletHistory"))?;
    Ok(ConvictionConfig {
        enabled,
        zhuang_top_n,
        big_share_pct,
        retail_count_ref,
        top3_buy_bnb_ref,
        recent_window_sec,
        min_tick_bnb,
        lines,
        wallet_history,
    })
}

/// `_tickTs(t)`.
pub fn tick_ts(t: &JsVal) -> Option<f64> {
    let ts = prop(t, "timestamp");
    if let JsVal::Number(n) = ts {
        if n.is_finite() {
            return Some(n);
        }
    }
    let bt = prop(t, "block_time");
    if bt.is_nullish() {
        return None;
    }
    let ms = date_parse_value(&bt);
    if ms.is_finite() {
        Some(ms)
    } else {
        None
    }
}

fn wallet_of(t: &JsVal) -> Option<String> {
    for k in ["wallet", "sender_address", "trader_address"] {
        let v = prop(t, k);
        if v.js_truthy() {
            return Some(match v {
                JsVal::String(s) => s,
                other => other.js_to_string(),
            });
        }
    }
    None
}

fn tick_price(t: &JsVal) -> f64 {
    let u = to_num(&prop(t, "price_usd"));
    if u.is_finite() && u > 0.0 {
        return u;
    }
    let b = to_num(&prop(t, "price_bnb"));
    if b.is_finite() && b > 0.0 {
        return b;
    }
    0.0
}

fn avg_opts(xs: &[Option<f64>]) -> Option<f64> {
    let mut sum = 0.0;
    let mut n = 0usize;
    for x in xs {
        if let Some(v) = x {
            if v.is_finite() {
                sum += *v;
                n += 1;
            }
        }
    }
    if n > 0 {
        Some(sum / n as f64)
    } else {
        None
    }
}

fn opt_num_value(x: Option<f64>) -> Value {
    match x {
        Some(v) => jnum(v),
        None => Value::Null,
    }
}

fn base_unavailable(reason: &str) -> Value {
    jobj(vec![
        ("model", Value::String(TPA_CONVICTION_MODEL.to_string())),
        ("version", Value::String(TPA_CONVICTION_VERSION.to_string())),
        ("available", Value::Bool(false)),
        ("reason", Value::String(reason.to_string())),
    ])
}

#[derive(Debug, Clone, Default)]
struct LedgerEntry {
    b_tok: f64,
    s_tok: f64,
    b_bnb: f64,
    s_bnb: f64,
    b_cnt: f64,
    s_cnt: f64,
}

/// `computeConviction({tokenTicks, netTokens, asOfMs, config})`.
pub fn compute_conviction(input: &JsVal) -> Result<Value, String> {
    let token_ticks = prop(input, "tokenTicks");
    let net_tokens = prop(input, "netTokens");
    let as_of_ms = prop(input, "asOfMs");
    let config = prop(input, "config");
    let cfg = resolve_conviction_config(&config)?;

    let ticks = match &token_ticks {
        JsVal::Array(a) if !a.is_empty() => a.as_slice(),
        _ => return Ok(base_unavailable("no_token_ticks")),
    };
    let as_of = match as_of_ms {
        JsVal::Number(n) if n.is_finite() && n > 0.0 => n,
        _ => return Ok(base_unavailable("no_as_of_ms")),
    };

    // netTokens normalization: Map marker / Array of pairs / plain Object
    let mut net_map: Vec<(String, f64)> = Vec::new();
    let map_entries = as_map_entries(&net_tokens);
    if let Some(pairs) = map_entries {
        for (k, v) in pairs {
            let key = match k {
                JsVal::String(s) => s,
                other => other.js_to_string(),
            };
            net_map.push((key, to_num(&v)));
        }
    } else if let JsVal::Array(items) = &net_tokens {
        for it in items.iter() {
            let pair = match it {
                JsVal::Array(a) if a.len() >= 2 => a,
                _ => {
                    return Err(format!(
                        "Iterator value {} is not an entry object",
                        it.js_to_string()
                    ))
                }
            };
            let key = match &pair[0] {
                JsVal::String(s) => s.clone(),
                other => other.js_to_string(),
            };
            net_map.push((key, to_num(&pair[1])));
        }
    } else if let JsVal::Object(entries) = &net_tokens {
        for (k, v) in entries.iter() {
            net_map.push((k.clone(), to_num(v)));
        }
    } else {
        return Ok(base_unavailable("no_net_tokens"));
    }

    let window_ms = cfg.recent_window_sec * 1000.0;
    let window_start = as_of - window_ms;
    let mut ledger: IndexMap<String, LedgerEntry> = IndexMap::new();
    let mut recent_buyers: IndexSet<String> = IndexSet::new();
    let mut recent_buy_bnb = 0.0f64;
    let mut recent_sell_bnb = 0.0f64;
    let mut pre_ticks: i64 = 0;

    for t in ticks {
        if !t.js_truthy() {
            continue;
        }
        let ts = match tick_ts(t) {
            Some(v) => v,
            None => continue,
        };
        if ts > as_of {
            continue;
        }
        let bnb = num_or_zero(&prop(t, "bnb_amount"));
        if bnb < cfg.min_tick_bnb {
            continue;
        }
        let w = match wallet_of(t) {
            Some(w) if !w.is_empty() => w,
            _ => continue,
        };
        let tok = num_or_zero(&prop(t, "token_amount"));
        let e = ledger.entry(w.clone()).or_default();
        let trade_type = prop(t, "trade_type");
        if matches!(&trade_type, JsVal::String(s) if s == "buy") {
            e.b_tok += tok;
            e.b_bnb += bnb;
            e.b_cnt += 1.0;
            if ts >= window_start {
                recent_buy_bnb += bnb;
                recent_buyers.insert(w.clone());
            }
        } else if matches!(&trade_type, JsVal::String(s) if s == "sell") {
            e.s_tok += tok;
            e.s_bnb += bnb;
            e.s_cnt += 1.0;
            if ts >= window_start {
                recent_sell_bnb += bnb;
            }
        }
        pre_ticks += 1;
    }
    if pre_ticks == 0 {
        return Ok(base_unavailable("no_ticks_in_window"));
    }

    let mut holders: Vec<(String, f64)> = Vec::new();
    for (address, net) in net_map {
        if net.is_finite() && net > 0.0 {
            holders.push((address, net));
        }
    }
    if holders.is_empty() {
        return Ok(base_unavailable("no_positive_holders"));
    }
    holders.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let sum_net: f64 = holders.iter().fold(0.0, |s, h| s + h.1);

    let hold_frac_of = |address: &str| -> Option<f64> {
        let o = ledger.get(address)?;
        if !(o.b_tok > 0.0) {
            return None;
        }
        Some(clamp01((o.b_tok - o.s_tok) / o.b_tok))
    };
    let share_of = |h: &(String, f64)| -> f64 {
        if sum_net > 0.0 {
            h.1 / sum_net
        } else {
            0.0
        }
    };

    let top_n = if cfg.zhuang_top_n >= holders.len() as f64 {
        holders.len()
    } else {
        cfg.zhuang_top_n as usize
    };
    let top = &holders[..top_n];
    let mut top_set: IndexSet<String> = IndexSet::new();
    for h in top {
        top_set.insert(h.0.clone());
    }
    let big_threshold = cfg.big_share_pct / 100.0;
    let big: Vec<&(String, f64)> = holders.iter().filter(|h| share_of(h) >= big_threshold).collect();
    let top1_hold_frac = hold_frac_of(&holders[0].0);
    let top3_vals: Vec<Option<f64>> = top.iter().map(|h| hold_frac_of(&h.0)).collect();
    let top3_hold_frac_avg = avg_opts(&top3_vals);
    let big_vals: Vec<Option<f64>> = big.iter().map(|h| hold_frac_of(&h.0)).collect();
    let big_hold_frac_avg = avg_opts(&big_vals);
    let retention_opts = [
        top1_hold_frac,
        top3_hold_frac_avg,
        big_hold_frac_avg,
    ];
    let retention_vals: Vec<Option<f64>> = retention_opts
        .iter()
        .map(|x| match x {
            Some(v) if v.is_finite() => Some(*v),
            _ => None,
        })
        .collect();
    let retention = match avg_opts(&retention_vals) {
        Some(a) => clamp01(a),
        None => 1.0,
    };
    let mut top3_buy_bnb_sum = 0.0f64;
    for h in top {
        let v = match ledger.get(&h.0) {
            Some(o) => {
                if o.b_bnb == 0.0 || !o.b_bnb.is_finite() {
                    if o.b_bnb.is_infinite() { o.b_bnb } else { 0.0 }
                } else {
                    o.b_bnb
                }
            }
            None => 0.0,
        };
        top3_buy_bnb_sum += v;
    }
    let commitment = clamp01(top3_buy_bnb_sum / cfg.top3_buy_bnb_ref);
    let zhuang_strength = r1(100.0 * (0.5 * retention + 0.5 * commitment));

    let mut retail_buyers = 0.0f64;
    let mut retail_buyers_hold = 0.0f64;
    let mut retail_buy_tok = 0.0f64;
    let mut retail_net_tok = 0.0f64;
    let mut retail_buy_bnb = 0.0f64;
    let mut retail_sell_bnb = 0.0f64;
    for (w, o) in ledger.iter() {
        if top_set.contains(w) {
            continue;
        }
        if !(o.b_tok > 0.0) {
            continue;
        }
        retail_buyers += 1.0;
        let net = o.b_tok - o.s_tok;
        if net > 0.0 {
            retail_buyers_hold += 1.0;
        }
        retail_buy_tok += o.b_tok;
        retail_net_tok += net;
        retail_buy_bnb += o.b_bnb;
        retail_sell_bnb += o.s_bnb;
    }
    let retail_holders = holders.iter().filter(|h| !top_set.contains(&h.0)).count();
    let retail_retention = if retail_buy_tok > 0.0 {
        clamp01(retail_net_tok / retail_buy_tok)
    } else {
        0.0
    };
    let retail_breadth = min2(1.0, retail_holders as f64 / cfg.retail_count_ref);
    let buyer_hold_rate = if retail_buyers > 0.0 {
        retail_buyers_hold / retail_buyers
    } else {
        0.0
    };
    let recent_activity = recent_buy_bnb + recent_sell_bnb;
    let recent_sell_ratio = if recent_activity > 0.0 {
        recent_sell_bnb / recent_activity
    } else {
        0.0
    };
    let mut recent_buyers_still_hold = 0.0f64;
    for w in recent_buyers.iter() {
        if let Some(o) = ledger.get(w) {
            if o.b_tok - o.s_tok > 0.0 {
                recent_buyers_still_hold += 1.0;
            }
        }
    }
    let recent_hold_rate: Option<f64> = if !recent_buyers.is_empty() {
        Some(recent_buyers_still_hold / recent_buyers.len() as f64)
    } else {
        None
    };
    let retail_willingness = r1(
        100.0
            * (0.4 * retail_retention
                + 0.2 * retail_breadth
                + 0.2 * buyer_hold_rate
                + 0.2 * (1.0 - recent_sell_ratio)),
    );
    let conviction_score = r1(0.5 * zhuang_strength + 0.5 * retail_willingness);

    let top3_share: f64 = top.iter().fold(0.0, |s, h| s + share_of(h));
    let zhuang = jobj(vec![
        ("topN", jnum(cfg.zhuang_top_n)),
        ("top1SharePct", jnum(r2(100.0 * share_of(&holders[0])))),
        ("top3SharePct", jnum(r2(100.0 * top3_share))),
        ("bigCount", jnum(big.len() as f64)),
        (
            "top1HoldFrac",
            match top1_hold_frac {
                Some(v) => jnum(r4(v)),
                None => Value::Null,
            },
        ),
        (
            "top3HoldFracAvg",
            match top3_hold_frac_avg {
                Some(v) => jnum(r4(v)),
                None => Value::Null,
            },
        ),
        (
            "bigHoldFracAvg",
            match big_hold_frac_avg {
                Some(v) => jnum(r4(v)),
                None => Value::Null,
            },
        ),
        ("retention", jnum(r4(retention))),
        ("top3BuyBnbSum", jnum(r4(top3_buy_bnb_sum))),
        ("commitment", jnum(r4(commitment))),
        ("strength", jnum(zhuang_strength)),
    ]);
    let retail = jobj(vec![
        ("holderCount", jnum(retail_holders as f64)),
        ("buyerCount", jnum(retail_buyers)),
        ("buyersStillHold", jnum(retail_buyers_hold)),
        ("buyerHoldRate", jnum(r4(buyer_hold_rate))),
        ("buyBnb", jnum(r2(retail_buy_bnb))),
        ("sellBnb", jnum(r2(retail_sell_bnb))),
        ("retention", jnum(r4(retail_retention))),
        ("breadth", jnum(r4(retail_breadth))),
        ("recentWindowSec", jnum(cfg.recent_window_sec)),
        ("recentBuyBnb", jnum(r2(recent_buy_bnb))),
        ("recentSellBnb", jnum(r2(recent_sell_bnb))),
        ("recentSellRatio", jnum(r4(recent_sell_ratio))),
        ("recentBuyers", jnum(recent_buyers.len() as f64)),
        ("recentBuyersStillHold", jnum(recent_buyers_still_hold)),
        ("recentHoldRate", opt_num_value(recent_hold_rate.map(r4))),
        ("willingness", jnum(retail_willingness)),
    ]);
    Ok(jobj(vec![
        ("model", Value::String(TPA_CONVICTION_MODEL.to_string())),
        ("version", Value::String(TPA_CONVICTION_VERSION.to_string())),
        ("available", Value::Bool(true)),
        ("reason", Value::Null),
        ("tickCount", jnum(pre_ticks as f64)),
        ("holderCount", jnum(holders.len() as f64)),
        ("zhuang", zhuang),
        ("retail", retail),
        ("zhuangStrength", jnum(zhuang_strength)),
        ("retailWillingness", jnum(retail_willingness)),
        ("convictionScore", jnum(conviction_score)),
    ]))
}

fn wh_base(reason: Option<&str>) -> Value {
    jobj(vec![
        ("available", Value::Bool(false)),
        (
            "reason",
            match reason {
                Some(r) => Value::String(r.to_string()),
                None => Value::Null,
            },
        ),
        ("score", jnum(0.0)),
        ("counted", jnum(0.0)),
        ("excluded", jnum(0.0)),
        ("hit2x", jnum(0.0)),
        ("tokens", jnum(0.0)),
        ("bestMultiple", jnum(1.0)),
    ])
}

/// `computeWalletHistoryQuality` core with injected accessors.
/// Accessor `Err` emulates a JS callback throw (caught → null).
pub fn compute_wallet_history_quality_with(
    wallet_ticks: &JsVal,
    get_token_ticks: Option<&dyn Fn(&str) -> Result<Option<Vec<JsVal>>, String>>,
    get_token_category: Option<&dyn Fn(&str) -> Result<Option<String>, String>>,
    as_of_ms: &JsVal,
    current_token_address: Option<&JsVal>,
    config: &JsVal,
) -> Result<Value, String> {
    let cfg = resolve_conviction_config(config)?.wallet_history;
    if !cfg.enabled {
        return Ok(wh_base(Some("disabled")));
    }
    let ticks = match wallet_ticks {
        JsVal::Array(a) if !a.is_empty() => a.as_slice(),
        _ => return Ok(wh_base(Some("no_wallet_ticks"))),
    };
    let as_of = match as_of_ms {
        JsVal::Number(n) if n.is_finite() && *n > 0.0 => *n,
        _ => return Ok(wh_base(Some("no_as_of_ms"))),
    };
    let get_ticks = match get_token_ticks {
        Some(f) => f,
        None => return Ok(wh_base(Some("no_token_ticks_accessor"))),
    };

    // first: token -> (ts, price) insertion-ordered
    let mut first: IndexMap<String, (f64, f64)> = IndexMap::new();
    for t in ticks {
        if !t.js_truthy() {
            continue;
        }
        if !matches!(prop(t, "trade_type"), JsVal::String(ref s) if s == "buy") {
            continue;
        }
        let ts = match tick_ts(t) {
            Some(v) => v,
            None => continue,
        };
        if ts > as_of {
            continue;
        }
        let tok_v = prop(t, "token_address");
        if !tok_v.js_truthy() {
            continue;
        }
        if let Some(cur) = current_token_address {
            if strict_eq(&tok_v, cur) {
                continue;
            }
        }
        let price = tick_price(t);
        if !(price > 0.0) {
            continue;
        }
        let tok = match tok_v {
            JsVal::String(s) => s,
            other => other.js_to_string(),
        };
        match first.get(&tok) {
            Some((prev_ts, _)) if !(ts < *prev_ts) => {}
            _ => {
                first.insert(tok, (ts, price));
            }
        }
    }

    let excl: std::collections::HashSet<String> = cfg.exclude_categories.iter().cloned().collect();
    let mut score = 0.0f64;
    let mut counted = 0f64;
    let mut excluded = 0f64;
    let mut hit2x = 0f64;
    let mut best = 1.0f64;
    for (tok, f) in first.iter() {
        let mut cat: Option<String> = None;
        if let Some(fc) = get_token_category {
            match fc(tok) {
                Ok(v) => cat = v,
                Err(_) => cat = None,
            }
        }
        if let Some(c) = &cat {
            if !c.is_empty() && excl.contains(c) {
                excluded += 1.0;
                continue;
            }
        }
        let series: Option<Vec<JsVal>> = match get_ticks(tok) {
            Ok(v) => v,
            Err(_) => None,
        };
        let series = match series {
            Some(v) if !v.is_empty() => v,
            _ => continue,
        };
        let mut max_p = 0.0f64;
        for st in series.iter() {
            if !st.js_truthy() {
                continue;
            }
            let ts = match tick_ts(st) {
                Some(v) => v,
                None => continue,
            };
            if ts < f.0 || ts > as_of {
                continue;
            }
            if matches!(prop(st, "price_outlier"), JsVal::Bool(true))
                || matches!(prop(st, "outlier"), JsVal::Bool(true))
            {
                continue;
            }
            let p = tick_price(st);
            if p > max_p {
                max_p = p;
            }
        }
        if !(max_p > 0.0) {
            continue;
        }
        let mult = max_p / f.1;
        counted += 1.0;
        if mult > 1.0 {
            score += jsnum::log2(mult);
        }
        if mult >= 2.0 {
            hit2x += 1.0;
        }
        if mult > best {
            best = mult;
        }
    }
    Ok(jobj(vec![
        ("available", Value::Bool(true)),
        ("reason", Value::Null),
        ("score", jnum(r3(score))),
        ("counted", jnum(counted)),
        ("excluded", jnum(excluded)),
        ("hit2x", jnum(hit2x)),
        ("tokens", jnum(first.len() as f64)),
        ("bestMultiple", jnum(r2(best))),
    ]))
}

/// Value-level adapter: `tokenTicks` map and `tokenCategories` map (presence of
/// `tokenTicks` key/models the accessor). Used by fixtures/tests.
pub fn compute_wallet_history_quality(input: &JsVal) -> Result<Value, String> {
    let wallet_ticks = prop(input, "walletTicks");
    let as_of_ms = prop(input, "asOfMs");
    let current = prop(input, "currentTokenAddress");
    let config = prop(input, "config");
    let tt_raw = prop(input, "tokenTicks");
    let has_tt = !tt_raw.is_nullish();
    let token_ticks_map: IndexMap<String, Option<Vec<JsVal>>> = {
        let mut m = IndexMap::new();
        if let Some(pairs) = as_map_entries(&tt_raw) {
            for (k, v) in pairs {
                let key = if let JsVal::String(s) = k { s } else { k.js_to_string() };
                match v {
                    JsVal::Array(a) => {
                        m.insert(key, Some(a.to_vec()));
                    }
                    _ => {
                        m.insert(key, None);
                    }
                }
            }
        } else if let JsVal::Object(entries) = &tt_raw {
            for (k, v) in entries.iter() {
                match v {
                    JsVal::Array(a) => {
                        m.insert(k.clone(), Some(a.to_vec()));
                    }
                    _ => {
                        m.insert(k.clone(), None);
                    }
                }
            }
        }
        m
    };
    let cat_map: IndexMap<String, String> = {
        let mut m = IndexMap::new();
        let cr = prop(input, "tokenCategories");
        if let Some(pairs) = as_map_entries(&cr) {
            for (k, v) in pairs {
                let key = if let JsVal::String(s) = k { s } else { k.js_to_string() };
                if let JsVal::String(c) = v {
                    m.insert(key, c);
                }
            }
        } else if let JsVal::Object(entries) = &cr {
            for (k, v) in entries.iter() {
                if let JsVal::String(c) = v {
                    m.insert(k.clone(), c.clone());
                }
            }
        }
        m
    };
    let ticks_fn = |tok: &str| -> Result<Option<Vec<JsVal>>, String> {
        Ok(token_ticks_map.get(tok).cloned().flatten())
    };
    let cat_fn = |tok: &str| -> Result<Option<String>, String> { Ok(cat_map.get(tok).cloned()) };
    let cur_opt = if current.is_nullish() { None } else { Some(&current) };
    if !has_tt {
        return compute_wallet_history_quality_with(
            &wallet_ticks,
            None,
            Some(&cat_fn),
            &as_of_ms,
            cur_opt,
            &config,
        );
    }
    compute_wallet_history_quality_with(
        &wallet_ticks,
        Some(&ticks_fn),
        Some(&cat_fn),
        &as_of_ms,
        cur_opt,
        &config,
    )
}

/// `aggregateWalletHistoryQuality(items)`.
pub fn aggregate_wallet_history_quality(items: &JsVal) -> Value {
    let arr: &[JsVal] = match items {
        JsVal::Array(a) => a.as_slice(),
        _ => &[],
    };
    let mut sum_net = 0.0f64;
    let mut ws = 0.0f64;
    let mut sum3 = 0.0f64;
    let mut ws3 = 0.0f64;
    let mut with_hist = 0f64;
    for (i, item) in arr.iter().enumerate() {
        let empty = JsVal::object();
        let it = if item.js_truthy() { item } else { &empty };
        let net = num_or_zero(&prop(it, "netTokens"));
        if !(net > 0.0) {
            continue;
        }
        let sc = num_or_zero(&prop(it, "score"));
        let counted = num_or_zero(&prop(it, "counted"));
        if counted > 0.0 {
            with_hist += 1.0;
        }
        sum_net += net;
        ws += sc * net;
        if i < 3 {
            sum3 += net;
            ws3 += sc * net;
        }
    }
    jobj(vec![
        (
            "score",
            if sum_net > 0.0 { jnum(r3(ws / sum_net)) } else { jnum(0.0) },
        ),
        (
            "top3Score",
            if sum3 > 0.0 {
                jnum(r3(ws3 / sum3))
            } else {
                Value::Null
            },
        ),
        ("holderCount", jnum(arr.len() as f64)),
        ("holdersWithHistory", jnum(with_hist)),
    ])
}

fn gate_no_hit() -> Value {
    jobj(vec![
        ("hit", Value::Bool(false)),
        ("code", Value::Null),
        ("metric", Value::Null),
        ("value", Value::Null),
        ("thr", Value::Null),
    ])
}

fn gate_hit(code: &str, metric: &str, value: f64, thr: f64) -> Value {
    jobj(vec![
        ("hit", Value::Bool(true)),
        ("code", Value::String(code.to_string())),
        ("metric", Value::String(metric.to_string())),
        ("value", jnum(value)),
        ("thr", jnum(thr)),
    ])
}

/// `evaluateConvictionGate(conviction, lines)`.
pub fn evaluate_conviction_gate(conviction: &JsVal, lines: &JsVal) -> Result<Value, String> {
    let ln = resolve_lines(lines)?;
    if !conviction.js_truthy() || !matches!(prop(conviction, "available"), JsVal::Bool(true)) {
        return Ok(gate_no_hit());
    }
    let empty = JsVal::object();
    let z_raw = prop(conviction, "zhuang");
    let z = if z_raw.js_truthy() { z_raw } else { empty.clone() };
    let r_raw = prop(conviction, "retail");
    let r = if r_raw.js_truthy() { r_raw } else { empty };
    let hf = prop(&z, "top1HoldFrac");
    if let JsVal::Number(hf_n) = hf {
        if hf_n.is_finite() && hf_n < ln.zhuang_dump_line {
            return Ok(gate_hit("zhuang_dumped", "top1HoldFrac", hf_n, ln.zhuang_dump_line));
        }
    }
    let zs = prop(conviction, "zhuangStrength");
    if let JsVal::Number(n) = zs {
        if n <= ln.zhuang_strength_thr {
            return Ok(gate_hit("weak_zhuang", "zhuangStrength", n, ln.zhuang_strength_thr));
        }
    }
    let w = prop(&r, "willingness");
    if let JsVal::Number(n) = w {
        if n <= ln.retail_willingness_thr {
            return Ok(gate_hit(
                "low_retail_willingness",
                "retailWillingness",
                n,
                ln.retail_willingness_thr,
            ));
        }
    }
    let cs = prop(conviction, "convictionScore");
    if let JsVal::Number(n) = cs {
        if n <= ln.conviction_thr {
            return Ok(gate_hit("low_conviction", "convictionScore", n, ln.conviction_thr));
        }
    }
    Ok(gate_no_hit())
}
