//! Wallet aggregation (`_applyWalletAggregation` / `applyWalletTick`) with
//! T4a/T4b/T4c slots preserved and T4d slots inserted in JS order.

use indexmap::IndexSet;
use richer_core::jsnum::{self, JsValue};
use serde_json::Value;

use crate::config::FactorParams;
use crate::shared::SharedFaState;
use crate::state::TokenState;
use crate::types::{
    FaTick, FactorMap, FirstBigBuyer, MachineFlowEv, ProcessOptions, SlowDevBuyEv, WalletEvent,
    WashDir,
};
use crate::util::{js_max_zero, js_or_zero, js_truthy_f64, js_truthy_str, value_to_number};
use crate::FactorAggregator;

pub(crate) const WASH_TICK_MIN_BNB: f64 = 0.02;

/// JS `tick.sender_address || tick.trader_address || null`.
pub fn tick_wallet_addr(tick: &FaTick) -> Option<String> {
    if let Some(s) = js_truthy_str(tick.sender_address.as_ref()) {
        return Some(s.to_string());
    }
    if let Some(s) = js_truthy_str(tick.trader_address.as_ref()) {
        return Some(s.to_string());
    }
    None
}

pub(crate) struct WalletVars {
    pub is_buy: bool,
    pub bnb_amount: f64,
    pub token_amount: f64,
    pub block_number: Option<i64>,
    pub deferred: bool,
    pub smart_bot_eligible: bool,
}

/// T4e `_buyBlockTrack` hook placeholder (owned by T4e; T4d invokes it inside
/// the `_evenBuyBuckets` block when `blockNumber != null`).
pub(crate) fn buy_block_track_hook(
    _state: &mut TokenState,
    _block_number: i64,
    _wallet_addr: &str,
    _bnb_amount: f64,
) {
}

pub(crate) fn even_bucket_key(bnb_amount: f64) -> String {
    let rounded = jsnum::round(bnb_amount * 1e4) / 1e4;
    match jsnum::to_fixed(rounded, Some(&JsValue::Number(4.0))) {
        Ok(s) => s,
        Err(_) => jsnum::number_to_string(rounded),
    }
}

fn set_max_last_at(slot: &mut Option<f64>, ts: f64) {
    match slot {
        None => *slot = Some(ts),
        Some(prev) => {
            if ts > *prev {
                *slot = Some(ts);
            }
        }
    }
}

fn roster_raw_has(roster: &Option<IndexSet<String>>, wallet: &str) -> bool {
    match roster {
        Some(s) => !s.is_empty() && s.contains(wallet),
        None => false,
    }
}

/// T4a/T4b/T4c/T4d subsets of JS `_applyWalletAggregation` in JS slot order.
#[allow(clippy::too_many_arguments)]
pub(crate) fn apply_wallet_aggregation(
    state: &mut TokenState,
    tick: &FaTick,
    vars: WalletVars,
    fp: &FactorParams,
    shared: &SharedFaState,
    ignore_launch_price_bnb: bool,
) {
    let wallet_addr = tick_wallet_addr(tick);
    let ts = tick.timestamp.unwrap_or(0.0);

    // Step 7: dev self-buy in creation tx (JS L3734–3737).
    if vars.is_buy {
        if let Some(create_hash) = state.create_tx_hash.as_deref() {
            if !create_hash.is_empty() && tick.tx_hash.as_deref() == Some(create_hash) {
                state._dev_self_buy_tokens += vars.token_amount;
                if let Some(w) = wallet_addr.as_deref() {
                    state._dev_wallets.insert(w.to_lowercase());
                }
            }
        }
    }

    // Step 8: total trades (always).
    state._total_trades += 1;

    // Step 9: `_slowDevBuyRing` push + amortized prune (T4d; JS L3744–3761).
    if vars.is_buy {
        if let Some(w) = wallet_addr.as_deref() {
            state._slow_dev_buy_ring.push(SlowDevBuyEv {
                ts,
                blk: vars.block_number,
                li: tick.log_index.map(|li| li as f64),
                w: w.to_string(),
                bnb: vars.bnb_amount,
            });
            let ring = &mut state._slow_dev_buy_ring;
            if ring.len() > 128 {
                let cut = ts - 2.0 * fp.slow_dev_avg_win_ms;
                let mut i = 0usize;
                while i < ring.len() && ring[i].ts < cut {
                    i += 1;
                }
                if i > 0 {
                    ring.drain(0..i);
                }
            }
        }
    }

    // Step 10: T4b `_walletEvents` push + 600s prune (JS L3766–3772; Lead signed T4b).
    if let Some(w) = wallet_addr.as_deref() {
        if vars.bnb_amount > 0.0 {
            state._wallet_events.push(WalletEvent {
                ts,
                w: Some(w.to_string()),
                buy: vars.is_buy,
                bnb: vars.bnb_amount,
            });
            let cut = ts - fp.quiet_exit_active_win_ms;
            let mut i = 0usize;
            while i < state._wallet_events.len() && state._wallet_events[i].ts < cut {
                i += 1;
            }
            if i > 0 {
                state._wallet_events.drain(0..i);
            }
        }
    }

    // Step 13: net token block (walletAddr && tokenAmount > 0).
    if let Some(w) = wallet_addr.as_deref() {
        if vars.token_amount > 0.0 {
            let delta = if vars.is_buy {
                vars.token_amount
            } else {
                -vars.token_amount
            };
            let prev = state._wallet_net_tokens.get(w).copied().unwrap_or(0.0);
            let cur = prev + delta;
            state._wallet_net_tokens.insert(w.to_string(), cur);

            // 13d: allHold / freshHold increments.
            let held_delta = js_max_zero(cur) - js_max_zero(prev);
            if state._all_hold_tokens.is_none() {
                state._all_hold_tokens = Some(Some(0.0));
            }
            if state._fresh_hold_tokens.is_none() {
                state._fresh_hold_tokens = Some(Some(0.0));
            }
            state._all_hold_tokens =
                Some(Some(state._all_hold_tokens.flatten().unwrap_or(0.0) + held_delta));
            if shared.is_fresh_wallet(w) {
                state._fresh_hold_tokens =
                    Some(Some(state._fresh_hold_tokens.flatten().unwrap_or(0.0) + held_delta));
            }

            // 13e: smart big-position peak (T4d; JS L3828–3833).
            if shared
                .smart_money_wallets
                .as_ref()
                .map_or(false, |s| !s.is_empty() && s.contains(&w.to_lowercase()))
            {
                let sp_seq = match vars.block_number {
                    Some(bn) => {
                        (bn as f64) * 1e7
                            + tick.log_index.map(|li| li as f64).unwrap_or(0.0)
                    }
                    None => {
                        state._smart_pos_arrival_seq = if state._smart_pos_arrival_seq == 0 {
                            1
                        } else {
                            state._smart_pos_arrival_seq + 1
                        };
                        state._smart_pos_arrival_seq as f64
                    }
                };
                crate::smart::note_smart_position(
                    state,
                    w,
                    vars.is_buy,
                    vars.bnb_amount,
                    vars.token_amount,
                    sp_seq,
                );
            }

            // 13f: famous behavior-group net position increment (T4d; JS L3837–3848).
            if let Some(groups) = shared
                .famous_behavior_groups
                .as_ref()
                .filter(|g| !g.is_empty())
            {
                let famous_ok = shared
                    .famous_copy_wallets
                    .as_ref()
                    .map_or(false, |s| !s.is_empty());
                if famous_ok {
                    let wlc = w.to_lowercase();
                    let famous_has = shared
                        .famous_copy_wallets
                        .as_ref()
                        .map_or(false, |s| s.contains(&wlc));
                    let g = if famous_has {
                        groups.get(&wlc).cloned()
                    } else {
                        None
                    };
                    if let Some(g) = g {
                        let b0 = if prev > 0.0 { prev } else { 0.0 };
                        let c0 = if cur > 0.0 { cur } else { 0.0 };
                        if c0 != b0 {
                            let map = state
                                ._famous_grp_pos_net
                                .get_or_insert_with(indexmap::IndexMap::new);
                            let old = map.get(&g).copied().map(js_or_zero).unwrap_or(0.0);
                            map.insert(g, old + c0 - b0);
                        }
                    }
                }
            }

            // 13g: holderCount / holderCountExDust boundary ±1.
            if prev <= 0.0 && cur > 0.0 {
                state.holder_count += 1;
            } else if prev > 0.0 && cur <= 0.0 {
                state.holder_count -= 1;
            }
            let d = state._holder_dust_tokens;
            if prev <= d && cur > d {
                state.holder_count_ex_dust += 1;
            } else if prev > d && cur <= d {
                state.holder_count_ex_dust -= 1;
            }

            // 13h: bigBuyersHeldDust boundary ±1 for cohort members (T4d).
            if state._big_buyer_cohort.contains(w) {
                if prev <= d && cur > d {
                    state.big_buyers_held_dust += 1;
                } else if prev > d && cur <= d {
                    state.big_buyers_held_dust -= 1;
                }
            }

            if vars.is_buy {
                // 13i: T4b first-big-buyer latch (write-once; T4d reads only).
                if state._first_big_buyer.is_none()
                    && vars.bnb_amount >= fp.first_big_buyer_min_bnb
                {
                    state._first_big_buyer = Some(FirstBigBuyer {
                        wallet: Some(w.to_string()),
                        tokens: vars.token_amount,
                    });
                }
                // 13j: routed buy bnb map (T4d; JS L3890–3894).
                if let Some(tr) = js_truthy_str(tick.trader_address.as_ref()) {
                    if richer_core::fa_shared_constants::is_aggregator_router_addr(tr) {
                        let prev_routed = state
                            ._wallet_routed_buy_bnb
                            .get(w)
                            .copied()
                            .map(js_or_zero)
                            .unwrap_or(0.0);
                        state
                            ._wallet_routed_buy_bnb
                            .insert(w.to_string(), prev_routed + vars.bnb_amount);
                    }
                }
            }
        }

        // Step 14: K group (independent of tokenAmount), incl. T4d gmgn/cohort.
        if vars.is_buy {
            state._buyer_addresses.insert(w.to_string());
            let prev_vol = state
                ._buyer_volume
                .get(w)
                .copied()
                .map(js_or_zero)
                .unwrap_or(0.0);
            state
                ._buyer_volume
                .insert(w.to_string(), prev_vol + vars.bnb_amount);
            if !state._gmgn_buyer_seen.contains(w) {
                state._gmgn_buyer_seen.insert(w.to_string());
                let profiled = shared
                    .gmgn_profiled_wallets
                    .as_ref()
                    .map_or(false, |s| s.contains(w));
                if profiled {
                    state._gmgn_buyer_profiled += 1;
                }
            }
            let cum_buy = state
                ._buyer_volume
                .get(w)
                .copied()
                .map(js_or_zero)
                .unwrap_or(0.0);
            if !state._big_buyer_cohort.contains(w)
                && cum_buy >= fp.big_buyer_cohort_min_bnb
            {
                state._big_buyer_cohort.insert(w.to_string());
                state.big_buyers_count += 1;
                let net = state
                    ._wallet_net_tokens
                    .get(w)
                    .copied()
                    .map(js_or_zero)
                    .unwrap_or(0.0);
                if net > state._holder_dust_tokens {
                    state.big_buyers_held_dust += 1;
                }
            }
        } else {
            state._seller_addresses.insert(w.to_string());
            let prev_vol = state
                ._seller_volume
                .get(w)
                .copied()
                .map(js_or_zero)
                .unwrap_or(0.0);
            state
                ._seller_volume
                .insert(w.to_string(), prev_vol + vars.bnb_amount);
        }
    }

    // Step 15: `_walletDump` + `_dumpTouch` (T4d; JS L3941–3957).
    if let Some(w) = wallet_addr.as_deref() {
        if vars.bnb_amount > 0.0 {
            crate::dump::dump_record_tick(
                state,
                w,
                vars.is_buy,
                vars.bnb_amount,
                ts,
                vars.block_number,
                tick.log_index,
            );
        }
    }

    // Step 16.1: smartBot backfill (defer only).
    if vars.smart_bot_eligible && vars.is_buy {
        if let Some(w) = wallet_addr.as_deref() {
            if roster_raw_has(&shared.smart_bot_wallets, w) {
                let prev = state
                    ._smart_bot_buy_bnb
                    .get(w)
                    .copied()
                    .map(js_or_zero)
                    .unwrap_or(0.0);
                state
                    ._smart_bot_buy_bnb
                    .insert(w.to_string(), prev + vars.bnb_amount);
            }
        }
    }

    // Step 16.2: famous near-launch buy backfill (raw gate).
    if vars.smart_bot_eligible && vars.is_buy {
        if let Some(w) = wallet_addr.as_deref() {
            if roster_raw_has(&shared.famous_copy_wallets, w) {
                crate::famous::count_famous_near_launch_buy(
                    state,
                    js_or_zero(tick.price_bnb),
                    vars.bnb_amount,
                    ignore_launch_price_bnb,
                );
            }
        }
    }

    // Step 16.3: deferred wash direction backfill.
    if vars.deferred && vars.bnb_amount >= WASH_TICK_MIN_BNB {
        if let Some(w) = wallet_addr.as_deref() {
            let entry = state
                ._wash_dirs
                .entry(w.to_string())
                .or_insert(WashDir::default());
            if vars.is_buy {
                entry.b = true;
            } else {
                entry.s = true;
            }
        }
    }

    // Step 16.4: famous flow + launch-zone flow backfill (raw; buy/sell).
    if vars.smart_bot_eligible {
        if let Some(w) = wallet_addr.as_deref() {
            if roster_raw_has(&shared.famous_copy_wallets, w) {
                crate::famous::note_famous_flow(state, vars.is_buy, vars.bnb_amount, ts, fp);
                crate::famous::note_famous_launch_zone_flow(
                    state,
                    js_or_zero(tick.price_bnb),
                    vars.is_buy,
                    vars.bnb_amount,
                    ignore_launch_price_bnb,
                );
            }
        }
    }

    // Step 16.5: famous any-buy lastAt backfill (no smartBotEligible gate).
    if vars.is_buy {
        if let Some(w) = wallet_addr.as_deref() {
            if roster_raw_has(&shared.famous_copy_wallets, w) {
                set_max_last_at(&mut state._famous_any_buy_last_at, ts);
            }
        }
    }

    // Step 16.6: smart flow backfill (raw; buy/sell).
    if vars.smart_bot_eligible {
        if let Some(w) = wallet_addr.as_deref() {
            if roster_raw_has(&shared.smart_money_wallets, w) {
                crate::famous::note_smart_flow(state, vars.is_buy, vars.bnb_amount, ts, fp);
            }
        }
    }

    // Step 16.7: famous/smart lifetime + early buy backfill.
    if vars.smart_bot_eligible && vars.is_buy {
        if let Some(w) = wallet_addr.as_deref() {
            crate::famous::note_famous_lifetime_buy(
                state,
                w,
                vars.bnb_amount,
                Some(ts),
                shared,
            );
            crate::famous::note_smart_lifetime_buy(state, w, vars.bnb_amount, shared);
            if ts - state.created_at_ms <= 10000.0 {
                state._early_buy_bnb = js_or_zero(state._early_buy_bnb) + vars.bnb_amount;
                if roster_raw_has(&shared.famous_copy_wallets, w) {
                    state._early_famous_buy_bnb =
                        js_or_zero(state._early_famous_buy_bnb) + vars.bnb_amount;
                }
            }
        }
    }

    // Step 16.8: smart any-buy lastAt backfill (no smartBotEligible gate).
    if vars.is_buy {
        if let Some(w) = wallet_addr.as_deref() {
            if roster_raw_has(&shared.smart_money_wallets, w) {
                set_max_last_at(&mut state._smart_any_buy_last_at, ts);
            }
        }
    }

    // Step 16.9: machine flow ring (raw gate; buy positive / sell negative).
    if vars.bnb_amount > 0.0 {
        if let Some(w) = wallet_addr.as_deref() {
            if roster_raw_has(&shared.machine_wallets, w) {
                state._machine_flow_ring.push(MachineFlowEv {
                    ts,
                    b: if vars.is_buy {
                        vars.bnb_amount
                    } else {
                        -vars.bnb_amount
                    },
                });
                let cutoff = ts - (fp.machine_flow_win_ms + fp.machine_flow_margin_ms);
                let mut i = 0usize;
                while i < state._machine_flow_ring.len()
                    && state._machine_flow_ring[i].ts < cutoff
                {
                    i += 1;
                }
                if i > 0 {
                    state._machine_flow_ring.drain(0..i);
                }
            }
        }
    }

    // Step 16.10: smart inflow backfill (raw inflow roster gate).
    if vars.smart_bot_eligible {
        if let Some(bn) = vars.block_number {
            let passes_amt = if vars.is_buy {
                vars.bnb_amount >= fp.inflow_min_first_bnb
            } else {
                vars.bnb_amount > 0.0
            };
            if passes_amt {
                if let Some(w) = wallet_addr.as_deref() {
                    if crate::inflow::is_inflow_wallet(w, shared) {
                        let wkey = crate::types::JsKey::Str(w.to_string());
                        let bnkey = crate::types::JsKey::Num(bn as f64);
                        crate::inflow::note_smart_inflow(
                            state,
                            &wkey,
                            js_or_zero(tick.price_bnb),
                            vars.bnb_amount,
                            js_or_zero(tick.token_amount),
                            ts,
                            Some(&bnkey),
                            vars.is_buy,
                            fp,
                        );
                    }
                }
            }
        }
    }

    // T4c holderTrend / holderHistory write points (JS L4066–4074): after
    // wallet backfills, before activity events; blockNumber null is skipped.
    if let Some(bn) = vars.block_number {
        let ts_opt = tick.timestamp;
        if vars.deferred {
            let ev_wallet = if vars.token_amount > 0.0 {
                wallet_addr.clone()
            } else {
                None
            };
            crate::holder_trend::record_holder_event(
                state,
                bn,
                ev_wallet,
                vars.is_buy,
                vars.token_amount,
            );
            crate::holder_history::record_holder_history_deferred(
                state,
                bn,
                ts_opt,
                wallet_addr.as_deref(),
                vars.is_buy,
                vars.token_amount,
            );
        } else {
            crate::holder_trend::push_holder_series_point(state, bn);
            crate::holder_history::record_holder_history_direct(state, bn, ts_opt);
        }
    }

    // T4b activity ring write points + T4d follow crowd (JS L4081–4128).
    crate::activity::write_activity_wallet_segment(
        state,
        tick,
        vars.is_buy,
        vars.bnb_amount,
        vars.block_number,
        ts,
        wallet_addr.as_deref(),
        fp,
        shared,
    );

    // Step 18: circulating token scalar (T4a) + block-buy tracking + T4d
    // `_evenBuyBuckets` write point (JS L4141 / L4142–4288 / L4258–4265).
    state._circ_tokens += if vars.is_buy {
        vars.token_amount
    } else {
        -vars.token_amount
    };
    if vars.is_buy {
        // T4d fixture integration: block-buy write points (`_blockBuyAgg`,
        // `_maxBlockBuyTokens/_maxBlockBuyBlk`, `_maxBuyBlockWallets`,
        // `_blockBuyWalletsAll`, `_blockBuyBnbAll`) are shared state read by
        // T4d factors (`maxBlockBuyCircPct`, sweep); kept in JS wallet-segment
        // order/conditions.
        if let Some(bn) = vars.block_number {
            apply_block_buy_write_points(
                state,
                bn,
                wallet_addr.as_deref(),
                vars.token_amount,
                vars.bnb_amount,
                ts,
            );
        }
        if let Some(w) = wallet_addr.as_deref() {
            if vars.bnb_amount >= fp.early_uniform_dust_bnb {
                let ek = even_bucket_key(vars.bnb_amount);
                state
                    ._even_buy_buckets
                    .entry(ek)
                    .or_insert_with(IndexSet::new)
                    .insert(w.to_string());
                if let Some(bn) = vars.block_number {
                    buy_block_track_hook(state, bn, w, vars.bnb_amount);
                }
            }
        }
    }
    state.prune_bundle_events_at(ts, fp);
}

fn agg_wallets(v: &Value) -> IndexSet<String> {
    match v.get("wallets") {
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(|x| x.as_str().map(|s| s.to_string()))
            .collect(),
        Some(Value::Object(m)) => match m.get("$jsSet") {
            Some(Value::Array(arr)) => arr
                .iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect(),
            _ => IndexSet::new(),
        },
        _ => IndexSet::new(),
    }
}

fn encode_agg_wallets(set: &IndexSet<String>) -> Value {
    let mut m = serde_json::Map::new();
    m.insert(
        "$jsSet".to_string(),
        Value::Array(set.iter().map(|s| Value::String(s.clone())).collect()),
    );
    Value::Object(m)
}

fn apply_block_buy_write_points(
    state: &mut TokenState,
    bn: i64,
    wallet_addr: Option<&str>,
    token_amount: f64,
    bnb_amount: f64,
    ts: f64,
) {
    let key_val = Value::Number(serde_json::Number::from(bn));
    let mut idx_opt: Option<usize> = None;
    for (i, (k, _)) in state._block_buy_agg.iter().enumerate() {
        match k {
            Value::Number(n) => {
                if n.as_i64() == Some(bn) || n.as_f64() == Some(bn as f64) {
                    idx_opt = Some(i);
                    break;
                }
            }
            Value::String(s) => {
                if s == &bn.to_string() {
                    idx_opt = Some(i);
                    break;
                }
            }
            _ => {}
        }
    }
    let idx = match idx_opt {
        Some(i) => i,
        None => {
            state._block_buy_agg.push((key_val, Value::Object(serde_json::Map::new())));
            state._block_buy_agg.len() - 1
        }
    };
    let t_val: Value;
    let mut b_val: f64;
    let mut bnb_b: f64;
    let mut wallets: IndexSet<String>;
    {
        let (_, agg) = &state._block_buy_agg[idx];
        let is_new = agg.as_object().map(|m| m.is_empty()).unwrap_or(false);
        if is_new {
            t_val = jsnum::encode_number(ts);
            b_val = 0.0;
            bnb_b = 0.0;
            wallets = IndexSet::new();
        } else {
            t_val = agg
                .get("t")
                .cloned()
                .unwrap_or_else(|| jsnum::encode_number(ts));
            b_val = agg.get("b").map(value_to_number).unwrap_or(0.0);
            bnb_b = agg.get("bnbB").map(value_to_number).unwrap_or(0.0);
            wallets = agg_wallets(agg);
        }
    }
    b_val += token_amount;
    bnb_b += bnb_amount;
    if let Some(w) = wallet_addr {
        wallets.insert(w.to_string());
    }
    {
        let mut m = serde_json::Map::new();
        m.insert("t".to_string(), t_val);
        m.insert("b".to_string(), jsnum::encode_number(b_val));
        m.insert("bnbB".to_string(), jsnum::encode_number(bnb_b));
        m.insert("wallets".to_string(), encode_agg_wallets(&wallets));
        state._block_buy_agg[idx].1 = Value::Object(m);
    }
    if b_val > state._max_block_buy_tokens {
        state._max_block_buy_tokens = b_val;
        state._max_block_buy_blk = Some(bn);
        state._max_buy_block_wallets = Some(std::rc::Rc::new(std::cell::RefCell::new(wallets)));
    } else if state._max_block_buy_blk == Some(bn) {
        if let Some(handle) = &state._max_buy_block_wallets {
            handle.borrow_mut().extend(wallets.iter().cloned());
        }
    }
    // `_blockBuyBnbAll` always records (even null-wallet buys); `_blockBuyWalletsAll`
    // only when a wallet is present (JS L4212–4221).
    let bnb_entry = state._block_buy_bnb_all.entry(bn).or_insert(0.0);
    *bnb_entry += bnb_amount;
    if let Some(w) = wallet_addr {
        state
            ._block_buy_wallets_all
            .entry(bn)
            .or_insert_with(IndexSet::new)
            .insert(w.to_string());
    }
}

impl crate::FactorAggregator {
    /// Two-stage feeding second half (`applyWalletTick`).
    pub fn apply_wallet_tick(
        &mut self,
        tick: &FaTick,
        opts: ProcessOptions,
    ) -> Result<Option<FactorMap>, crate::types::FaError> {
        let token_address = tick.token_address.clone();
        let ts = match tick.timestamp {
            Some(v) if js_truthy_f64(v) => v,
            _ => return Ok(None),
        };
        if token_address.is_empty() {
            return Ok(None);
        }
        if !self.states.contains_key(&token_address) {
            return Err(crate::types::FaError::WalletTickWithoutState {
                token: token_address,
            });
        }
        let FactorAggregator {
            states,
            stats,
            fp,
            pre_filter,
            pre_filter_skipped,
            shared,
            lifetime_volumes,
            grad_funds_thresholds,
            flap_p0_cache_path: _,
            flap_p0_cache: _,
            logger: _,
            events,
            ignore_launch_price_bnb,
            trend_detector,
            holder_trend_detector,
            ..
        } = self;
        let mut shared_guard = crate::lock_shared(shared);
        let state = match states.get_mut(&token_address) {
            Some(s) => s,
            None => {
                return Err(crate::types::FaError::WalletTickWithoutState {
                    token: token_address,
                })
            }
        };
        stats.wallet_deferred_applied = Some(stats.wallet_deferred_applied.unwrap_or(0) + 1);

        let is_buy = tick.is_buy();
        let bnb_amount = tick.bnb_amount;
        let token_amount = tick.token_amount;
        let block_number = tick.block_number;
        let price_bnb = tick.price_bnb;
        let smart_bot_eligible = matches!(tick.price_accepted, Some(true))
            && bnb_amount >= fp.min_price_update_bnb;

        apply_wallet_aggregation(
            state,
            tick,
            WalletVars {
                is_buy,
                bnb_amount,
                token_amount,
                block_number,
                deferred: true,
                smart_bot_eligible,
            },
            fp,
            &shared_guard,
            *ignore_launch_price_bnb,
        );

        let mut factors = None;
        if opts.emit_factors {
            let built = crate::factor_map::build_factor_map_inner(
                state,
                ts,
                fp,
                pre_filter,
                pre_filter_skipped,
                &mut *shared_guard,
                lifetime_volumes,
                grad_funds_thresholds,
                *ignore_launch_price_bnb,
                trend_detector,
                holder_trend_detector,
                None,
            );
            if let Some(fmap) = built {
                stats.factors_emitted += 1;
                events.push(crate::types::FactorsUpdatedEvent {
                    token_address: token_address.clone(),
                    factors: fmap.clone(),
                    tick: crate::types::EventTick {
                        token_address: token_address.clone(),
                        trade_type: tick.trade_type.clone(),
                        price_bnb,
                        price_usd: tick.event_price_usd(),
                        block_number,
                        timestamp: ts,
                        tx_hash: tick.event_tx_hash(),
                        log_index: tick.log_index,
                    },
                });
                factors = Some(fmap);
            }
        }
        Ok(factors)
    }
}
