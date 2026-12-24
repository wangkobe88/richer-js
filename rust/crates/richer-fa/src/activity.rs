//! T4b `_activityFactors`, `_tinyBuyCrowdFactors`, activity event ring write
//! (spec §5.1, §5.2, §5.10, §5.13).

use indexmap::{IndexMap, IndexSet};
use richer_core::jsnum::{self, JsValue};
use serde_json::{Map, Value};

use crate::config::FactorParams;
use crate::state::TokenState;
use crate::types::{BlockFlow, TimeMs, ACTIVITY_FACTOR_KEYS};
use crate::util::{
    js_math_max_values, prop_is_nullish, prop_js_key, prop_number, prop_strict_finite_opt,
    prop_truthy, round_fixed, JsKey,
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

fn need_any(keys: &[&str], needed: Option<&IndexSet<String>>) -> bool {
    match needed {
        None => true,
        Some(set) => keys.iter().any(|k| set.contains(*k)),
    }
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
        .any(|k| set.contains(*k)),
    };
    let need_split = match needed {
        None => true,
        Some(set) => ["splitBuyBnb90", "splitBuyWallets90", "splitBuySharePct90"]
            .iter()
            .any(|k| set.contains(*k)),
    };

    let mut buy_bnb = 0.0f64;
    let mut sell_bnb = 0.0f64;
    let mut trades = 0i64;
    let mut new_traders = 0i64;
    let mut traders: IndexSet<JsKey> = IndexSet::new();
    let mut buyers: IndexSet<JsKey> = IndexSet::new();
    let mut sellers: IndexSet<JsKey> = IndexSet::new();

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

    for e in &state._activity_events {
        let e_ts = prop_number(e, "ts");
        let e_bnb = prop_number(e, "bnb");
        let e_buy = prop_truthy(e, "buy");
        let eb = crate::util::prop_strict_finite_or_neg_inf(e, "bn");
        let el = crate::util::prop_strict_finite_or_neg_inf(e, "li");
        if e_ts > max_ts_seen
            || (e_ts == max_ts_seen
                && (eb > anchor_blk || (eb == anchor_blk && el >= anchor_log)))
        {
            max_ts_seen = e_ts;
            anchor_blk = eb;
            anchor_log = el;
            max_ts_buy = if e_buy { 1 } else { 0 };
            max_ts_buy_bnb = if e_buy {
                prop_strict_finite_opt(e, "bnb").filter(|x| *x > 0.0)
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
        let w = prop_js_key(e, "w");
        if w.is_null() {
            continue;
        }
        let first_seen = match &w {
            JsKey::Str(s) => state._wallet_first_seen_ts.get(s).copied(),
            _ => None,
        };
        let is_new = match first_seen {
            Some(fs) => fs >= cutoff,
            None => false,
        };
        if !traders.contains(&w) && is_new {
            new_traders += 1;
        }
        traders.insert(w.clone());
        if e_buy {
            buyers.insert(w);
        } else {
            sellers.insert(w);
        }
    }

    let mut split_buy_bnb90 = 0.0f64;
    let mut split_buy_wallets90 = 0i64;
    if need_split {
        let mut per_w: IndexMap<JsKey, (i64, f64)> = IndexMap::new();
        for e in &state._activity_events {
            let e_ts = prop_number(e, "ts");
            if e_ts < w90 || !prop_truthy(e, "buy") {
                continue;
            }
            let w = prop_js_key(e, "w");
            if w.is_null() {
                continue;
            }
            let entry = per_w.entry(w).or_insert((0, 0.0));
            entry.0 += 1;
            entry.1 += prop_number(e, "bnb");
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
    let lo = now_ms - TINY_BUY_CROWD_WIN_MS;
    let mut count = 0i64;
    let mut tiny = 0i64;
    for e in &state._activity_events {
        if !prop_truthy(e, "buy") {
            continue;
        }
        let ts = prop_number(e, "ts");
        if ts < lo {
            continue;
        }
        let b = prop_number(e, "bnb");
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
    let now = now_ms;
    let lo = now - 30000.0;
    let mut groups: IndexSet<String> = IndexSet::new();
    for e in &state._activity_events {
        if !prop_truthy(e, "buy") {
            continue;
        }
        let ts = prop_number(e, "ts");
        if ts < lo || ts > now {
            continue;
        }
        if prop_is_nullish(e, "bn") {
            continue;
        }
        let bn_str = match e.get("bn") {
            Some(v) => crate::util::js_to_string_value(v),
            None => "undefined".to_string(),
        };
        let bnb_num = prop_number(e, "bnb");
        let fixed = match jsnum::to_fixed(bnb_num, Some(&JsValue::Number(6.0))) {
            Ok(s) => s,
            Err(_) => "NaN".to_string(),
        };
        let mut key = bn_str;
        key.push('|');
        key.push_str(&fixed);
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
