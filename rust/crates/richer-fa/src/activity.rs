//! T4b `_activityFactors`, `_tinyBuyCrowdFactors`, activity event ring write
//! (spec §5.1, §5.2, §5.10, §5.13).

use indexmap::IndexMap;
use std::collections::{HashMap, HashSet};
use crate::keys::FnvBuildHasher;
use indexmap::IndexSet;
use richer_core::jsnum::{self, JsValue};
use serde_json::{Map, Value};

use crate::config::FactorParams;
use crate::state::TokenState;
use crate::types::{BlockFlow, TimeMs, ACTIVITY_FACTOR_KEYS};
use crate::util::{
    js_math_max_values, js_to_string_value, prop_is_nullish, round_fixed, value_is_js_undefined,
};

pub const ACT_DENSITY_MIN_BNB: f64 = 0.05;
pub const SPLIT_BUY_MIN_N: i64 = 3;
pub const TINY_BUY_CROWD_WIN_MS: f64 = 60000.0;
pub const TINY_BUY_CROWD_DUST_BNB: f64 = 0.0029;
pub const TINY_BUY_CROWD_TINY_BNB: f64 = 0.049;

#[derive(Debug, Clone)]
pub struct ActivityFactors {
    pub act_buy_bnb: f64,
    pub act_sell_bnb: f64,
    pub act_net_bnb: f64,
    pub act_total_bnb: f64,
    pub tail_buy_bnb4s: f64,
    pub tail_buy_bnb6s: f64,
    pub act_total_bnb15s: f64,
    pub act_total_bnb30s: f64,
    pub act_total_bnb60s: f64,
    pub act_total_bnb60_ex15: f64,
    pub act_total_bnb90s: f64,
    pub act_total_bnb90_ex60: f64,
    pub act_total_bnb60_ex15_buy: f64,
    pub act_total_bnb90_ex60_buy: f64,
    pub split_buy_bnb90: f64,
    pub split_buy_wallets90: i64,
    pub split_buy_share_pct90: Option<f64>,
    pub act_total_bnb300s: f64,
    pub anchor_tick_is_buy: i64,
    pub buy_tick_bnb: Option<f64>,
    pub anchor15s_max_buy_bnb: f64,
    pub act_trades: i64,
    pub act_traders: i64,
    pub act_buyers: i64,
    pub act_sellers: i64,
    pub act_new_traders: i64,
    pub act_traders_per_bnb: Option<f64>,
    pub act_new_traders_ratio: Option<f64>,
    pub act_avg_trade_bnb: Option<f64>,
    pub act_trades_per_sec: f64,
    pub act_trades_per_sec30s: f64,
}

impl ActivityFactors {
    /// JS `_ACTIVITY_FACTOR_EMPTY`.
    pub fn empty() -> Self {
        Self {
            act_buy_bnb: 0.0,
            act_sell_bnb: 0.0,
            act_net_bnb: 0.0,
            act_total_bnb: 0.0,
            tail_buy_bnb4s: 0.0,
            tail_buy_bnb6s: 0.0,
            act_total_bnb15s: 0.0,
            act_total_bnb30s: 0.0,
            act_total_bnb60s: 0.0,
            act_total_bnb60_ex15: 0.0,
            act_total_bnb90s: 0.0,
            act_total_bnb90_ex60: 0.0,
            act_total_bnb60_ex15_buy: 0.0,
            act_total_bnb90_ex60_buy: 0.0,
            split_buy_bnb90: 0.0,
            split_buy_wallets90: 0,
            split_buy_share_pct90: None,
            act_total_bnb300s: 0.0,
            anchor_tick_is_buy: 0,
            buy_tick_bnb: None,
            anchor15s_max_buy_bnb: 0.0,
            act_trades: 0,
            act_traders: 0,
            act_buyers: 0,
            act_sellers: 0,
            act_new_traders: 0,
            act_traders_per_bnb: None,
            act_new_traders_ratio: None,
            act_avg_trade_bnb: None,
            act_trades_per_sec: 0.0,
            act_trades_per_sec30s: 0.0,
        }
    }
}

fn need_any<S: crate::keys::KeyLookup>(keys: &[&str], needed: Option<&S>) -> bool {
    match needed {
        None => true,
        Some(set) => keys.iter().any(|k| set.has_key(k)),
    }
}

/// Borrowed/owned JS key identity for an activity event wallet value
/// (mirrors `prop_js_key`: string values borrow directly, exotic values own).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) enum WalletKey<'a> {
    Null,
    Undef,
    Str(&'a str),
    Owned(String),
}

impl WalletKey<'_> {
    pub(crate) fn is_null(&self) -> bool {
        matches!(self, WalletKey::Null)
    }
}

fn wallet_key_from_opt(v: Option<&Value>) -> WalletKey<'_> {
    match v {
        None => WalletKey::Undef,
        Some(Value::Null) => WalletKey::Null,
        Some(Value::String(s)) => WalletKey::Str(s.as_str()),
        Some(x) if value_is_js_undefined(x) => WalletKey::Undef,
        Some(x) => WalletKey::Owned(js_to_string_value(x)),
    }
}

fn strict_finite_or_neg_inf(v: Option<&Value>) -> f64 {
    match v.and_then(|x| crate::util::value_strict_number_opt(Some(x))) {
        Some(n) if n.is_finite() => n,
        _ => f64::NEG_INFINITY,
    }
}

fn strict_finite_opt(v: Option<&Value>) -> Option<f64> {
    v.and_then(|x| crate::util::value_strict_number_opt(Some(x)))
        .filter(|n| n.is_finite())
}

/// Typed hot view of one `_activityEvents` row (parsed once per build).
/// The `bn` string used by crowd grouping is read lazily from
/// `state._activity_events` only for the events that actually need it.
#[derive(Debug, Clone)]
pub(crate) struct ActEv<'a> {
    pub ts: f64,
    pub bnb: f64,
    pub buy: bool,
    pub bn_finite: f64,
    pub li_finite: f64,
    pub bnb_finite_opt: Option<f64>,
    pub raw_idx: usize,
    pub w: WalletKey<'a>,
}

/// Keys whose computation reads event wallets (activity distinct sets + split).
pub(crate) fn activity_needs_wallet<S: crate::keys::KeyLookup>(
    needed: Option<&S>,
) -> bool {
    match needed {
        None => true,
        Some(set) => [
            "actTrades",
            "actTraders",
            "actBuyers",
            "actSellers",
            "actNewTraders",
            "actTradersPerBnb",
            "actNewTradersRatio",
            "actAvgTradeBnb",
            "actTradesPerSec",
            "actTradesPerSec30s",
            "splitBuyBnb90",
            "splitBuyWallets90",
            "splitBuySharePct90",
        ]
        .iter()
        .any(|k| set.has_key(k)),
    }
}

pub(crate) fn parse_activity_events<'a>(
    state: &'a TokenState,
    need_anchor: bool,
    need_wallet: bool,
) -> Vec<ActEv<'a>> {
    let mut out = Vec::with_capacity(state._activity_events.len());
    for (raw_idx, e) in state._activity_events.iter().enumerate() {
        let mut ts = f64::NAN;
        let mut bnb = f64::NAN;
        let mut buy = false;
        let mut bnb_val: Option<&Value> = None;
        let mut bn_val: Option<&Value> = None;
        let mut li_val: Option<&Value> = None;
        let mut w_val: Option<&Value> = None;
        if let Value::Object(m) = e {
            let mut got_ts = false;
            let mut got_bnb = false;
            let mut got_buy = false;
            let mut got_bn = !need_anchor;
            let mut got_li = !need_anchor;
            let mut got_w = !need_wallet;
            for (k, v) in m {
                match k.as_str() {
                    "ts" => {
                        ts = crate::util::value_to_number(v);
                        got_ts = true;
                    }
                    "bnb" => {
                        bnb = crate::util::value_to_number(v);
                        bnb_val = Some(v);
                        got_bnb = true;
                    }
                    "buy" => {
                        buy = crate::util::value_truthy(v);
                        got_buy = true;
                    }
                    "bn" => {
                        bn_val = Some(v);
                        got_bn = true;
                    }
                    "li" => {
                        li_val = Some(v);
                        got_li = true;
                    }
                    "w" => {
                        w_val = Some(v);
                        got_w = true;
                    }
                    _ => {}
                }
                if got_ts && got_bnb && got_buy && got_bn && got_li && got_w {
                    break;
                }
            }
        }
        let (bn_finite, li_finite, bnb_finite_opt) = if need_anchor {
            (
                strict_finite_or_neg_inf(bn_val),
                strict_finite_or_neg_inf(li_val),
                strict_finite_opt(bnb_val),
            )
        } else {
            (f64::NEG_INFINITY, f64::NEG_INFINITY, None)
        };
        let w = if need_wallet {
            wallet_key_from_opt(w_val)
        } else {
            WalletKey::Null
        };
        out.push(ActEv {
            ts,
            bnb,
            buy,
            bn_finite,
            li_finite,
            bnb_finite_opt,
            raw_idx,
            w,
        });
    }
    out
}


/// Keys computable from raw bnb/ts/buy sums only (no wallet sets, split, or anchor).
pub(crate) const PURE_TOTAL_ACTIVITY_KEYS: [&str; 8] = [
    "actTotalBnb",
    "actTotalBnb15s",
    "actTotalBnb30s",
    "actTotalBnb60s",
    "actTotalBnb90s",
    "actTotalBnb300s",
    "actTotalBnb60Ex15",
    "actTotalBnb90Ex60",
];

/// Direct `buyTickBnb` computation without materializing the parsed event ring.
/// Fast path: scan timestamps only to find a unique finite maximum event, then
/// read that one event's buy/bnb. Ties / all-non-finite fall back to the exact
/// sequential anchor rule.
pub(crate) fn buy_tick_bnb_raw(state: &TokenState) -> Option<f64> {
    let mut max_ts = f64::NEG_INFINITY;
    let mut best_idx: Option<usize> = None;
    let mut tie = false;
    for (idx, e) in state._activity_events.iter().enumerate() {
        let mut ts = f64::NAN;
        if let Value::Object(m) = e {
            for (k, v) in m {
                if k.as_str() == "ts" {
                    ts = crate::util::value_to_number(v);
                    break;
                }
            }
        }
        if ts > max_ts {
            max_ts = ts;
            best_idx = Some(idx);
            tie = false;
        } else if ts == max_ts {
            tie = true;
        }
    }
    if !tie && max_ts > f64::NEG_INFINITY {
        if let Some(idx) = best_idx {
            if let Some(Value::Object(m)) = state._activity_events.get(idx) {
                let mut buy = false;
                let mut bnb_val: Option<&Value> = None;
                for (k, v) in m {
                    match k.as_str() {
                        "buy" => buy = crate::util::value_truthy(v),
                        "bnb" => bnb_val = Some(v),
                        _ => {}
                    }
                }
                return if buy {
                    strict_finite_opt(bnb_val).filter(|x| *x > 0.0)
                } else {
                    None
                };
            }
        }
    }
    // Exact sequential anchor fallback (ties at max ts or -Infinity anchors).
    let mut max_ts_seen = f64::NEG_INFINITY;
    let mut anchor_blk = f64::NEG_INFINITY;
    let mut anchor_log = f64::NEG_INFINITY;
    let mut max_ts_buy = false;
    let mut max_ts_buy_bnb: Option<f64> = None;
    for e in state._activity_events.iter() {
        let mut ts = f64::NAN;
        let mut buy = false;
        let mut bnb_val: Option<&Value> = None;
        let mut bn_val: Option<&Value> = None;
        let mut li_val: Option<&Value> = None;
        if let Value::Object(m) = e {
            for (k, v) in m {
                match k.as_str() {
                    "ts" => ts = crate::util::value_to_number(v),
                    "buy" => buy = crate::util::value_truthy(v),
                    "bnb" => bnb_val = Some(v),
                    "bn" => bn_val = Some(v),
                    "li" => li_val = Some(v),
                    _ => {}
                }
            }
        }
        let eb = strict_finite_or_neg_inf(bn_val);
        let el = strict_finite_or_neg_inf(li_val);
        if ts > max_ts_seen
            || (ts == max_ts_seen
                && (eb > anchor_blk || (eb == anchor_blk && el >= anchor_log)))
        {
            max_ts_seen = ts;
            anchor_blk = eb;
            anchor_log = el;
            max_ts_buy = buy;
            max_ts_buy_bnb = if buy {
                strict_finite_opt(bnb_val).filter(|x| *x > 0.0)
            } else {
                None
            };
        }
    }
    if max_ts_buy {
        max_ts_buy_bnb
    } else {
        None
    }
}

/// Sparse activity path for subsets requesting only pure window totals
/// (`PURE_TOTAL_ACTIVITY_KEYS`) and/or `buyTickBnb`. Single raw pass for sums
/// plus a unique-max-ts fast path for the anchor; ties use the exact anchor rule.
pub(crate) fn activity_sparse_raw(
    state: &TokenState,
    now_ms: TimeMs,
    fp: &FactorParams,
    needed: &[&str],
) -> ActivityFactors {
    let now = now_ms;
    let need_cutoff = needed.iter().any(|k| *k == "actTotalBnb");
    let need_buy_tick = needed.iter().any(|k| *k == "buyTickBnb");
    let need_pure = needed
        .iter()
        .any(|k| PURE_TOTAL_ACTIVITY_KEYS.contains(k));
    let need_bnb = need_pure;
    let need_buy = need_cutoff;
    let cutoff = now - fp.activity_win_ms;
    let w15 = now - 15000.0;
    let w30 = now - 30000.0;
    let w60 = now - 60000.0;
    let w90 = now - 90000.0;
    let w300 = now - 300000.0;
    let mut buy_bnb = 0.0f64;
    let mut sell_bnb = 0.0f64;
    let mut t15 = 0.0f64;
    let mut t30 = 0.0f64;
    let mut t60 = 0.0f64;
    let mut t90 = 0.0f64;
    let mut t300 = 0.0f64;
    let mut max_ts = f64::NEG_INFINITY;
    let mut best_idx: Option<usize> = None;
    let mut tie = false;
    for (idx, e) in state._activity_events.iter().enumerate() {
        let mut e_ts = f64::NAN;
        let mut e_bnb = f64::NAN;
        let mut e_buy = false;
        if let Value::Object(m) = e {
            let mut got_ts = false;
            let mut got_bnb = !need_bnb;
            let mut got_buy = !need_buy;
            for (k, v) in m {
                match k.as_str() {
                    "ts" => {
                        e_ts = crate::util::value_to_number(v);
                        got_ts = true;
                    }
                    "bnb" if need_bnb => {
                        e_bnb = crate::util::value_to_number(v);
                        got_bnb = true;
                    }
                    "buy" if need_buy => {
                        e_buy = crate::util::value_truthy(v);
                        got_buy = true;
                    }
                    _ => {}
                }
                if got_ts && got_bnb && got_buy {
                    break;
                }
            }
        }
        if e_ts >= w300 {
            t300 += e_bnb;
            if e_ts >= w90 {
                t90 += e_bnb;
                if e_ts >= w60 {
                    t60 += e_bnb;
                    if e_ts >= w30 {
                        t30 += e_bnb;
                        if e_ts >= w15 {
                            t15 += e_bnb;
                        }
                    }
                }
            }
        }
        if need_cutoff && e_ts >= cutoff {
            if e_buy {
                buy_bnb += e_bnb;
            } else {
                sell_bnb += e_bnb;
            }
        }
        if need_buy_tick {
            if e_ts > max_ts {
                max_ts = e_ts;
                best_idx = Some(idx);
                tie = false;
            } else if e_ts == max_ts {
                tie = true;
            }
        }
    }
    let total10 = buy_bnb + sell_bnb;
    let mut out = ActivityFactors::empty();
    for k in needed.iter() {
        match *k {
            "actTotalBnb" => out.act_total_bnb = total10,
            "actTotalBnb15s" => out.act_total_bnb15s = t15,
            "actTotalBnb30s" => out.act_total_bnb30s = t30,
            "actTotalBnb60s" => out.act_total_bnb60s = t60,
            "actTotalBnb90s" => out.act_total_bnb90s = t90,
            "actTotalBnb300s" => out.act_total_bnb300s = t300,
            "actTotalBnb60Ex15" => out.act_total_bnb60_ex15 = t60 - t15,
            "actTotalBnb90Ex60" => out.act_total_bnb90_ex60 = t90 - t60,
            _ => {}
        }
    }
    if need_buy_tick {
        let mut v: Option<f64> = None;
        if !tie && max_ts > f64::NEG_INFINITY {
            if let Some(idx) = best_idx {
                if let Some(Value::Object(m)) = state._activity_events.get(idx) {
                    let mut buy = false;
                    let mut bnb_val: Option<&Value> = None;
                    for (k, val) in m {
                        match k.as_str() {
                            "buy" => buy = crate::util::value_truthy(val),
                            "bnb" => bnb_val = Some(val),
                            _ => {}
                        }
                    }
                    if buy {
                        v = strict_finite_opt(bnb_val).filter(|x| *x > 0.0);
                    }
                }
            }
        } else {
            v = buy_tick_bnb_raw(state);
        }
        out.buy_tick_bnb = v;
    }
    out
}

/// `_activityFactors(state, now, neededKeys = null)` (JS L7244–7413).
pub fn activity_factors(
    state: &TokenState,
    now_ms: TimeMs,
    fp: &FactorParams,
    needed: Option<&IndexSet<String>>,
) -> ActivityFactors {
    if !need_any(&ACTIVITY_FACTOR_KEYS, needed) {
        return ActivityFactors::empty();
    }
    let events = parse_activity_events(state, true, activity_needs_wallet(needed));
    activity_factors_view(state, &events, now_ms, fp, needed)
}

pub(crate) fn activity_factors_view<S: crate::keys::KeyLookup>(
    state: &TokenState,
    events: &[ActEv<'_>],
    now_ms: TimeMs,
    fp: &FactorParams,
    needed: Option<&S>,
) -> ActivityFactors {
    if !need_any(&ACTIVITY_FACTOR_KEYS, needed) {
        return ActivityFactors::empty();
    }
    let now = now_ms;
    let cutoff = now - fp.activity_win_ms;
    let need_set = match needed {
        None => true,
        Some(set) => [
            "actTrades",
            "actTraders",
            "actBuyers",
            "actSellers",
            "actNewTraders",
            "actTradersPerBnb",
            "actNewTradersRatio",
            "actAvgTradeBnb",
            "actTradesPerSec",
            "actTradesPerSec30s",
        ]
        .iter()
        .any(|k| set.has_key(k)),
    };
    let need_split = match needed {
        None => true,
        Some(set) => ["splitBuyBnb90", "splitBuyWallets90", "splitBuySharePct90"]
            .iter()
            .any(|k| set.has_key(k)),
    };

    let mut buy_bnb = 0.0f64;
    let mut sell_bnb = 0.0f64;
    let mut trades = 0i64;
    let mut new_traders = 0i64;
    let mut traders: HashSet<WalletKey<'_>, FnvBuildHasher> =
        HashSet::with_hasher(FnvBuildHasher::default());
    let mut buyers: HashSet<WalletKey<'_>, FnvBuildHasher> =
        HashSet::with_hasher(FnvBuildHasher::default());
    let mut sellers: HashSet<WalletKey<'_>, FnvBuildHasher> =
        HashSet::with_hasher(FnvBuildHasher::default());

    let mut t15 = 0.0f64;
    let mut t30 = 0.0f64;
    let mut t60 = 0.0f64;
    let mut t90 = 0.0f64;
    let mut t300 = 0.0f64;
    let mut t30_trades = 0i64;
    let mut t15_buy = 0.0f64;
    let mut t60_buy = 0.0f64;
    let mut t90_buy = 0.0f64;
    let w15 = now - 15000.0;
    let w30 = now - 30000.0;
    let w60 = now - 60000.0;
    let w90 = now - 90000.0;
    let w300 = now - 300000.0;
    let mut tail_buy4s = 0.0f64;
    let mut tail_buy6s = 0.0f64;
    let w4 = now - 4000.0;
    let w6 = now - 6000.0;

    let mut t15_max_buy = 0.0f64;
    let mut max_ts_buy = 0i64;
    let mut max_ts_seen = f64::NEG_INFINITY;
    let mut anchor_blk = f64::NEG_INFINITY;
    let mut anchor_log = f64::NEG_INFINITY;
    let mut max_ts_buy_bnb: Option<f64> = None;

    for e in events {
        let e_ts = e.ts;
        let e_bnb = e.bnb;
        let e_buy = e.buy;
        let eb = e.bn_finite;
        let el = e.li_finite;
        if e_ts > max_ts_seen
            || (e_ts == max_ts_seen
                && (eb > anchor_blk || (eb == anchor_blk && el >= anchor_log)))
        {
            max_ts_seen = e_ts;
            anchor_blk = eb;
            anchor_log = el;
            max_ts_buy = if e_buy { 1 } else { 0 };
            max_ts_buy_bnb = if e_buy {
                e.bnb_finite_opt.filter(|x| *x > 0.0)
            } else {
                None
            };
        }
        if e_buy && e_ts >= w15 && e_bnb > t15_max_buy {
            t15_max_buy = e_bnb;
        }
        if e_buy {
            if e_ts >= w4 {
                tail_buy4s += e_bnb;
            }
            if e_ts >= w6 {
                tail_buy6s += e_bnb;
            }
        }
        if e_ts >= w300 {
            t300 += e_bnb;
            if e_ts >= w90 {
                t90 += e_bnb;
                if e_buy {
                    t90_buy += e_bnb;
                }
                if e_ts >= w60 {
                    t60 += e_bnb;
                    if e_buy {
                        t60_buy += e_bnb;
                    }
                    if e_ts >= w30 {
                        t30 += e_bnb;
                        t30_trades += 1;
                        if e_ts >= w15 {
                            t15 += e_bnb;
                            if e_buy {
                                t15_buy += e_bnb;
                            }
                        }
                    }
                }
            }
        }
        if e_ts < cutoff {
            continue;
        }
        if e_buy {
            buy_bnb += e_bnb;
        } else {
            sell_bnb += e_bnb;
        }
        if !need_set {
            continue;
        }
        trades += 1;
        let raw_w = &e.w;
        if raw_w.is_null() {
            continue;
        }
        let is_new = match raw_w {
            WalletKey::Str(s) => match state._wallet_first_seen_ts.get(*s).copied() {
                Some(fs) => fs >= cutoff,
                None => false,
            },
            _ => false,
        };
        let newly_seen = traders.insert(raw_w.clone());
        if newly_seen && is_new {
            new_traders += 1;
        }
        if e_buy {
            buyers.insert(raw_w.clone());
        } else {
            sellers.insert(raw_w.clone());
        }
    }

    let mut split_buy_bnb90 = 0.0f64;
    let mut split_buy_wallets90 = 0i64;
    if need_split {
        let mut per_w: HashMap<WalletKey<'_>, (i64, f64), FnvBuildHasher> =
            HashMap::with_hasher(FnvBuildHasher::default());
        for e in events {
            if e.ts < w90 || !e.buy {
                continue;
            }
            let raw_w = &e.w;
            if raw_w.is_null() {
                continue;
            }
            let entry = per_w.entry(raw_w.clone()).or_insert((0, 0.0));
            entry.0 += 1;
            entry.1 += e.bnb;
        }
        for (_, (n, bnb)) in per_w.iter() {
            if *n >= SPLIT_BUY_MIN_N {
                split_buy_wallets90 += 1;
                split_buy_bnb90 += *bnb;
            }
        }
    }
    let split_buy_share_pct90 = if need_split && t90_buy > 0.0 {
        Some(round_fixed(split_buy_bnb90 / t90_buy * 100.0, 2))
    } else {
        None
    };

    let total10 = buy_bnb + sell_bnb;
    ActivityFactors {
        act_buy_bnb: buy_bnb,
        act_sell_bnb: sell_bnb,
        act_net_bnb: buy_bnb - sell_bnb,
        act_total_bnb: total10,
        tail_buy_bnb4s: round_fixed(tail_buy4s, 4),
        tail_buy_bnb6s: round_fixed(tail_buy6s, 4),
        act_total_bnb15s: t15,
        act_total_bnb30s: t30,
        act_total_bnb60s: t60,
        act_total_bnb60_ex15: t60 - t15,
        act_total_bnb90s: t90,
        act_total_bnb90_ex60: t90 - t60,
        act_total_bnb60_ex15_buy: t60_buy - t15_buy,
        act_total_bnb90_ex60_buy: t90_buy - t60_buy,
        split_buy_bnb90: round_fixed(split_buy_bnb90, 4),
        split_buy_wallets90,
        split_buy_share_pct90,
        act_total_bnb300s: t300,
        anchor_tick_is_buy: max_ts_buy,
        buy_tick_bnb: if max_ts_buy == 1 {
            max_ts_buy_bnb
        } else {
            None
        },
        anchor15s_max_buy_bnb: t15_max_buy,
        act_trades: if need_set { trades } else { 0 },
        act_traders: if need_set { traders.len() as i64 } else { 0 },
        act_buyers: if need_set { buyers.len() as i64 } else { 0 },
        act_sellers: if need_set { sellers.len() as i64 } else { 0 },
        act_new_traders: if need_set { new_traders } else { 0 },
        act_traders_per_bnb: if need_set && total10 >= ACT_DENSITY_MIN_BNB {
            Some(round_fixed(traders.len() as f64 / total10, 2))
        } else {
            None
        },
        act_new_traders_ratio: if need_set && !traders.is_empty() {
            Some(round_fixed(
                new_traders as f64 / traders.len() as f64 * 100.0,
                2,
            ))
        } else {
            None
        },
        act_avg_trade_bnb: if need_set && trades > 0 {
            Some(round_fixed(total10 / trades as f64, 4))
        } else {
            None
        },
        act_trades_per_sec: if need_set && fp.activity_win_ms > 0.0 {
            round_fixed(trades as f64 * 1000.0 / fp.activity_win_ms, 4)
        } else {
            0.0
        },
        act_trades_per_sec30s: if need_set {
            round_fixed(t30_trades as f64 * 1000.0 / 30000.0, 4)
        } else {
            0.0
        },
    }
}

#[derive(Debug, Clone)]
pub struct TinyBuyCrowd {
    pub count: i64,
    pub tiny_share_pct: Option<f64>,
}

/// `_tinyBuyCrowdFactors(state, now)` (JS L6279–6295).
pub fn tiny_buy_crowd_factors(state: &TokenState, now_ms: TimeMs) -> TinyBuyCrowd {
    let events = parse_activity_events(state, false, false);
    tiny_buy_crowd_view(&events, now_ms)
}

pub(crate) fn tiny_buy_crowd_view(events: &[ActEv<'_>], now_ms: TimeMs) -> TinyBuyCrowd {
    let lo = now_ms - TINY_BUY_CROWD_WIN_MS;
    let mut count = 0i64;
    let mut tiny = 0i64;
    for e in events {
        if !e.buy {
            continue;
        }
        if e.ts < lo {
            continue;
        }
        let b = e.bnb;
        if !(b >= TINY_BUY_CROWD_DUST_BNB) {
            continue;
        }
        count += 1;
        if b < TINY_BUY_CROWD_TINY_BNB {
            tiny += 1;
        }
    }
    TinyBuyCrowd {
        count,
        tiny_share_pct: if count > 0 {
            Some(round_fixed(tiny as f64 / count as f64 * 100.0, 2))
        } else {
            None
        },
    }
}

/// `crowdWallets30s` inline IIFE (JS L11121–11131): `[now-30000, now]` groups
/// keyed by `String(e.bn) + '|' + Number(e.bnb).toFixed(6)`.
pub fn crowd_wallets_30s(state: &TokenState, now_ms: TimeMs) -> Option<i64> {
    let events = parse_activity_events(state, false, false);
    crowd_wallets_30s_view(state, &events, now_ms)
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum CrowdBnKey {
    Num(u64),
    Text(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum CrowdFixedKey {
    Num(u64),
    Text(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct CrowdKey {
    bn: CrowdBnKey,
    fixed: CrowdFixedKey,
}

fn canon_num_bits(f: f64) -> u64 {
    if f == 0.0 {
        0
    } else {
        f.to_bits()
    }
}

fn canonical_num_text(s: &str) -> Option<u64> {
    let f = jsnum::string_to_number(s);
    if !f.is_finite() {
        return None;
    }
    if jsnum::number_to_string(f) == s {
        Some(canon_num_bits(f))
    } else {
        None
    }
}

fn crowd_bn_key(raw: &Value) -> CrowdBnKey {
    match raw.get("bn") {
        Some(Value::Number(n)) => match n.as_f64() {
            Some(f) if f.is_finite() => CrowdBnKey::Num(canon_num_bits(f)),
            Some(f) => CrowdBnKey::Text(jsnum::number_to_string(f)),
            None => CrowdBnKey::Text(String::new()),
        },
        Some(Value::String(s)) => match canonical_num_text(s) {
            Some(bits) => CrowdBnKey::Num(bits),
            None => CrowdBnKey::Text(s.clone()),
        },
        Some(Value::Bool(b)) => CrowdBnKey::Text(if *b { "true" } else { "false" }.to_string()),
        Some(v) => {
            let s = js_to_string_value(v);
            match canonical_num_text(&s) {
                Some(bits) => CrowdBnKey::Num(bits),
                None => CrowdBnKey::Text(s),
            }
        }
        None => CrowdBnKey::Text("undefined".to_string()),
    }
}

fn crowd_fixed_key(x: f64) -> CrowdFixedKey {
    if x.is_nan() {
        return CrowdFixedKey::Num(0x7ff8000000000000u64);
    }
    if !x.is_finite() {
        return CrowdFixedKey::Num(x.to_bits());
    }
    if x.abs() < 1e21 {
        if let Some(r) = crate::util::fast_round_fixed(x, 6) {
            if r.abs() <= 1e8 {
                return CrowdFixedKey::Num(r.to_bits());
            }
        }
    }
    match jsnum::to_fixed(x, Some(&JsValue::Number(6.0))) {
        Ok(s) => CrowdFixedKey::Text(s),
        Err(_) => CrowdFixedKey::Text("NaN".to_string()),
    }
}

pub(crate) fn crowd_wallets_30s_view(
    state: &TokenState,
    events: &[ActEv<'_>],
    now_ms: TimeMs,
) -> Option<i64> {
    let now = now_ms;
    let lo = now - 30000.0;
    let mut groups: HashSet<CrowdKey, FnvBuildHasher> =
        HashSet::with_hasher(FnvBuildHasher::default());
    for e in events {
        if !e.buy {
            continue;
        }
        if e.ts < lo || e.ts > now {
            continue;
        }
        let raw = &state._activity_events[e.raw_idx];
        if prop_is_nullish(raw, "bn") {
            continue;
        }
        // JS key: `String(e.bn) + '|' + Number(e.bnb).toFixed(6)`.
        let key = CrowdKey {
            bn: crowd_bn_key(raw),
            fixed: crowd_fixed_key(e.bnb),
        };
        groups.insert(key);
    }
    if groups.is_empty() {
        None
    } else {
        Some(groups.len() as i64)
    }
}

/// Wallet-segment activity write points (JS L4081–4128; spec §5.10).
/// Called exactly once per tick from `_applyWalletAggregation`.
pub(crate) fn write_activity_wallet_segment(
    state: &mut TokenState,
    tick: &crate::types::FaTick,
    is_buy: bool,
    bnb_amount: f64,
    block_number: Option<i64>,
    ts: TimeMs,
    wallet_addr: Option<&str>,
    fp: &FactorParams,
    shared: &crate::shared::SharedFaState,
) {
    // _activityEvents.push({ts, w: walletAddr, buy: isBuy, bnb: bnbAmount, bn, li})
    let mut ev = Map::new();
    ev.insert("ts".to_string(), jsnum::encode_number(ts));
    ev.insert(
        "w".to_string(),
        match wallet_addr {
            Some(w) => Value::String(w.to_string()),
            None => Value::Null,
        },
    );
    ev.insert("buy".to_string(), Value::Bool(is_buy));
    ev.insert("bnb".to_string(), jsnum::encode_number(bnb_amount));
    ev.insert(
        "bn".to_string(),
        match tick.block_number {
            Some(b) => Value::Number(b.into()),
            None => Value::Null,
        },
    );
    ev.insert(
        "li".to_string(),
        match tick.log_index {
            Some(l) => Value::Number(l.into()),
            None => Value::Null,
        },
    );
    state._activity_events.push(Value::Object(ev));

    // _blkFlow: blockNumber !== null && Number.isFinite(Number(blockNumber)).
    if let Some(bn) = block_number {
        let bf = state._blk_flow.entry(bn).or_insert(BlockFlow::default());
        if is_buy {
            bf.b += bnb_amount;
        } else {
            bf.s += bnb_amount;
        }
        if bn > state._blk_flow_max {
            state._blk_flow_max = bn;
        }
        if state._blk_flow.len() > 96 {
            let lim = state._blk_flow_max - 64;
            state._blk_flow.retain(|k, _| *k > lim);
        }
    }

    // _actBlockTs: tick.block_number != null -> Number(tick.block_number) finite.
    if let Some(bn) = tick.block_number {
        let map = state._act_block_ts.get_or_insert_with(IndexMap::new);
        let prev = map.get(&bn).copied();
        if prev.map_or(true, |p| ts > p) {
            map.insert(bn, ts);
        }
        if map.len() > 64 {
            let last_tick = state.last_tick_at.unwrap_or(0.0);
            let base = js_math_max_values(&[ts, last_tick]);
            let cut = base - 60000.0;
            map.retain(|_, v| *v >= cut);
        }
    }

    // _walletFirstSeenTs min update.
    if let Some(w) = wallet_addr {
        let _ = w;
    }
    if let Some(w) = wallet_addr {
        let prev = state._wallet_first_seen_ts.get(w).copied();
        if prev.map_or(true, |p| ts < p) {
            state._wallet_first_seen_ts.insert(w.to_string(), ts);
        }
    }

    // T4d `_noteFollowCrowd` (JS L4127): after activity push, before prune.
    crate::famous::note_follow_crowd(state, wallet_addr, is_buy, ts, shared);

    // _pruneActivityEvents(state, tick.timestamp)
    state.prune_activity_events_at(ts, fp);
}

/// `_tradedBlkWin(state, now, windowMs)` (JS L3371–3378).
pub fn traded_blk_win(state: &TokenState, now_ms: TimeMs, window_ms: f64) -> i64 {
    let map = match &state._act_block_ts {
        Some(m) if !m.is_empty() => m,
        _ => return 0,
    };
    let cutoff = now_ms - window_ms;
    let mut n = 0i64;
    for v in map.values() {
        if *v >= cutoff {
            n += 1;
        }
    }
    n
}
