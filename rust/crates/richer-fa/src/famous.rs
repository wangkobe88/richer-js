//! T4d famous-family write points and helpers (spec §4.2.10/§4.4).

use indexmap::{IndexMap, IndexSet};
use richer_core::jsnum::{parse_float, to_fixed, JsValue};
use richer_core::launch_price::floor_launch_price_bnb;

use crate::config::FactorParams;
use crate::shared::SharedFaState;
use crate::state::TokenState;
use crate::t4c_factors::per_token_launch;
use crate::types::{FollowAnchor, SellEvent, TimeMs};
use crate::util::{js_or, js_or_zero, prop_number, prop_truthy, round_fixed};

pub const FOLLOW_WIN_MS: f64 = 2000.0;
pub const FOLLOW_ANCHOR_MAX: usize = 16;

pub const FAMOUS_BEHAVIOR_GROUPS: [&str; 4] = ["scalper", "swing", "holder", "partial"];

fn fixed_parse(x: f64, digits: usize) -> f64 {
    match to_fixed(x, Some(&JsValue::Number(digits as f64))) {
        Ok(s) => parse_float(&s),
        Err(_) => f64::NAN,
    }
}

/// JS `_famousSellWindowBnb(state, now)`.
pub fn famous_sell_window_bnb(state: &TokenState, now: TimeMs, fp: &FactorParams) -> f64 {
    let cutoff = now - fp.famous_sell_win_ms;
    let mut s = 0.0f64;
    for e in &state._famous_sell_events {
        if e.ts > cutoff {
            s += e.bnb;
        }
    }
    s
}

/// JS `_noteFamousFlow(state, isBuy, bnbAmount, ts)`.
pub fn note_famous_flow(
    state: &mut TokenState,
    is_buy: bool,
    bnb_amount: f64,
    ts: TimeMs,
    fp: &FactorParams,
) {
    if is_buy {
        if let Some(pend) = state._famous_sell_pend_at {
            if ts >= pend {
                state._famous_sell_pend_at = None;
            }
        }
        if state._famous_any_buy_last_at.map_or(true, |t| ts > t) {
            state._famous_any_buy_last_at = Some(ts);
        }
        if !(bnb_amount >= fp.famous_big_buy_bnb) {
            return;
        }
        if state._famous_big_buy_last_at.map_or(true, |t| ts > t) {
            state._famous_big_buy_last_at = Some(ts);
        }
    } else {
        if state._famous_sell_pend_at.map_or(true, |t| ts > t) {
            state._famous_sell_pend_at = Some(ts);
        }
        if !(bnb_amount > 0.0) {
            return;
        }
        state._famous_sell_events.push(SellEvent {
            ts,
            bnb: bnb_amount,
        });
        let evs = &mut state._famous_sell_events;
        if evs.len() > 64 {
            let cutoff = ts - 5.0 * fp.famous_sell_win_ms;
            let mut i = 0usize;
            while i < evs.len() && evs[i].ts < cutoff {
                i += 1;
            }
            if i > 0 {
                evs.drain(0..i);
            }
        }
    }
}

/// JS `_noteSmartFlow(state, isBuy, bnbAmount, ts)`.
pub fn note_smart_flow(
    state: &mut TokenState,
    is_buy: bool,
    bnb_amount: f64,
    ts: TimeMs,
    fp: &FactorParams,
) {
    if is_buy {
        if state._smart_any_buy_last_at.map_or(true, |t| ts > t) {
            state._smart_any_buy_last_at = Some(ts);
        }
        if !(bnb_amount >= fp.smart_big_buy_bnb) {
            return;
        }
        if state._smart_big_buy_last_at.map_or(true, |t| ts > t) {
            state._smart_big_buy_last_at = Some(ts);
        }
    } else {
        if !(bnb_amount > 0.0) {
            return;
        }
        state._smart_sell_events.push(SellEvent {
            ts,
            bnb: bnb_amount,
        });
        let evs = &mut state._smart_sell_events;
        if evs.len() > 64 {
            let cutoff = ts - 5.0 * fp.smart_sell_win_ms;
            let mut i = 0usize;
            while i < evs.len() && evs[i].ts < cutoff {
                i += 1;
            }
            if i > 0 {
                evs.drain(0..i);
            }
        }
    }
}

/// JS `_smartSellWindowBnb(state, now)`.
pub fn smart_sell_window_bnb(state: &TokenState, now: TimeMs, fp: &FactorParams) -> f64 {
    let cutoff = now - fp.smart_sell_win_ms;
    let mut s = 0.0f64;
    for e in &state._smart_sell_events {
        if e.ts > cutoff {
            s += e.bnb;
        }
    }
    s
}

/// JS `_countFamousNearLaunchBuy(state, priceBnb, bnbAmount = 0)`.
pub fn count_famous_near_launch_buy(
    state: &mut TokenState,
    price_bnb: f64,
    bnb_amount: f64,
    ignore_launch_price_bnb: bool,
) {
    if !(price_bnb > 0.0) {
        return;
    }
    let min_arg = js_or(state._min_rel_price_bnb, state._first_buy_price_bnb);
    let launch = match floor_launch_price_bnb(
        per_token_launch(state, ignore_launch_price_bnb),
        Some(min_arg),
    ) {
        Some(v) => v,
        None => state._rel_first_price_bnb,
    };
    if !(launch > 0.0) {
        return;
    }
    let cur_vs = fixed_parse(100.0 * (price_bnb / launch - 1.0), 2);
    if cur_vs > 10.0 && cur_vs <= 40.0 {
        state._famous_near_launch_buys += 1;
        state._famous_near_launch_buy_bnb =
            js_or_zero(state._famous_near_launch_buy_bnb) + js_or_zero(bnb_amount);
    }
}

/// JS `_noteFamousLaunchZoneFlow(state, priceBnb, isBuy, bnbAmount = 0)`.
pub fn note_famous_launch_zone_flow(
    state: &mut TokenState,
    price_bnb: f64,
    is_buy: bool,
    bnb_amount: f64,
    ignore_launch_price_bnb: bool,
) {
    if !(price_bnb > 0.0) || !(bnb_amount > 0.0) {
        return;
    }
    let min_arg = js_or(state._min_rel_price_bnb, state._first_buy_price_bnb);
    let launch = match floor_launch_price_bnb(
        per_token_launch(state, ignore_launch_price_bnb),
        Some(min_arg),
    ) {
        Some(v) => v,
        None => state._rel_first_price_bnb,
    };
    if !(launch > 0.0) {
        return;
    }
    let cur_vs = fixed_parse(100.0 * (price_bnb / launch - 1.0), 2);
    if !(cur_vs > 10.0 && cur_vs <= 60.0) {
        return;
    }
    if is_buy {
        state._famous_launch_zone_buy_bnb =
            js_or_zero(state._famous_launch_zone_buy_bnb) + bnb_amount;
    } else {
        state._famous_launch_zone_sell_bnb =
            js_or_zero(state._famous_launch_zone_sell_bnb) + bnb_amount;
    }
}

/// JS `_noteFamousLifetimeBuy(state, walletAddr, bnbAmount, ts)` (ts optional;
/// legacy 3-arg calls omit ts and skip `_famousGrpLastBuyAt`).
pub fn note_famous_lifetime_buy(
    state: &mut TokenState,
    wallet_addr: &str,
    bnb_amount: f64,
    ts: Option<TimeMs>,
    shared: &SharedFaState,
) {
    let list = match &shared.famous_copy_wallets {
        Some(s) if !s.is_empty() => s,
        _ => return,
    };
    if !(bnb_amount > 0.0) {
        return;
    }
    let w = wallet_addr.to_lowercase();
    if !list.contains(&w) {
        return;
    }
    state._famous_lifetime_buy_bnb = js_or_zero(state._famous_lifetime_buy_bnb) + bnb_amount;
    state._famous_lifetime_buy_wallets.insert(w.clone());
    let add_ex = match &shared.notorious_wallets {
        None => true,
        Some(n) => !n.contains(&w),
    };
    if add_ex {
        state._famous_buy_wallets_ex_notorious.insert(w.clone());
    }
    let groups = match &shared.famous_behavior_groups {
        Some(g) if !g.is_empty() => g,
        _ => return,
    };
    let g = match groups.get(&w) {
        Some(g) => g.clone(),
        None => return,
    };
    if state._famous_grp_buy_wallets.is_none() {
        state._famous_grp_buy_wallets = Some(IndexMap::new());
        state._famous_grp_buy_bnb = Some(IndexMap::new());
        state._famous_grp_last_buy_at = Some(IndexMap::new());
    }
    state
        ._famous_grp_buy_wallets
        .get_or_insert_with(IndexMap::new)
        .entry(g.clone())
        .or_insert_with(IndexSet::new)
        .insert(w);
    let buy_bnb = state
        ._famous_grp_buy_bnb
        .get_or_insert_with(IndexMap::new);
    let prev_bnb = buy_bnb.get(&g).copied().unwrap_or(0.0);
    buy_bnb.insert(g.clone(), js_or_zero(prev_bnb) + bnb_amount);
    if let Some(ts_val) = ts {
        let last_map = state
            ._famous_grp_last_buy_at
            .get_or_insert_with(IndexMap::new);
        match last_map.get(&g).copied() {
            None => {
                last_map.insert(g, ts_val);
            }
            Some(prev) => {
                if ts_val > prev {
                    last_map.insert(g, ts_val);
                }
            }
        }
    }
}

/// JS `_noteSmartLifetimeBuy(state, walletAddr, bnbAmount)`.
pub fn note_smart_lifetime_buy(
    state: &mut TokenState,
    wallet_addr: &str,
    bnb_amount: f64,
    shared: &SharedFaState,
) {
    let list = match &shared.smart_money_wallets {
        Some(s) if !s.is_empty() => s,
        _ => return,
    };
    if !(bnb_amount > 0.0) {
        return;
    }
    let w = wallet_addr.to_lowercase();
    if !list.contains(&w) {
        return;
    }
    state._smart_lifetime_buy_wallets.insert(w);
}

/// JS `_noteFollowCrowd(state, walletAddr, isBuy, ts)`.
pub fn note_follow_crowd(
    state: &mut TokenState,
    wallet_addr: Option<&str>,
    is_buy: bool,
    ts: TimeMs,
    shared: &SharedFaState,
) {
    let wallet = match wallet_addr {
        Some(w) if !w.is_empty() => w,
        _ => return,
    };
    if !is_buy {
        return;
    }
    let list = match &shared.famous_copy_wallets {
        Some(s) if !s.is_empty() => s,
        _ => return,
    };
    let w = wallet.to_lowercase();
    if list.contains(&w) {
        if state._famous_follow_anchors.len() >= FOLLOW_ANCHOR_MAX {
            let evicted = state._famous_follow_anchors.remove(0);
            let sz = evicted.set.len() as i64;
            if sz > state._famous_follow_max_wallets {
                state._famous_follow_max_wallets = sz;
            }
        }
        let mut set: IndexSet<String> = IndexSet::new();
        for e in &state._activity_events {
            if !prop_truthy(e, "buy") {
                continue;
            }
            let ew = match e.get("w") {
                Some(serde_json::Value::String(s)) if !s.is_empty() => s,
                _ => continue,
            };
            let ew_lower = ew.to_lowercase();
            if list.contains(&ew_lower) {
                continue;
            }
            let e_ts = prop_number(e, "ts");
            if e_ts >= ts && e_ts - ts <= FOLLOW_WIN_MS {
                set.insert(ew_lower);
            }
        }
        state._famous_follow_anchors.push(FollowAnchor { ts, set });
    } else {
        for a in state._famous_follow_anchors.iter_mut() {
            if ts >= a.ts && ts - a.ts <= FOLLOW_WIN_MS {
                a.set.insert(w.clone());
            }
        }
    }
}

/// Small helper used by t4d factors for rounding via JS toFixed/parseFloat.
pub fn round_fixed_parse(x: f64, digits: usize) -> f64 {
    fixed_parse(x, digits)
}

pub fn round_number_fixed(x: f64, digits: usize) -> f64 {
    round_fixed(x, digits)
}
