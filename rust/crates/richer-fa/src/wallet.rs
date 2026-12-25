//! Wallet aggregation (`_applyWalletAggregation` / `applyWalletTick`) with
//! T4a/T4b/T4c slots preserved and T4d slots inserted in JS order.

use indexmap::IndexSet;
use richer_core::jsnum::{self, JsValue};

use crate::config::FactorParams;
use crate::shared::SharedFaState;
use crate::state::TokenState;
use crate::types::{
    FaTick, FactorMap, FirstBigBuyer, MachineFlowEv, ProcessOptions, SlowDevBuyEv, WalletEvent,
    WashDir,
};
use crate::util::{js_max_zero, js_or_zero, js_truthy_f64, js_truthy_str};
use crate::FactorAggregator;

pub(crate) const WASH_TICK_MIN_BNB: f64 = 0.02;

/// JS `tick.sender_address || tick.trader_address || null`.
pub fn tick_wallet_addr(tick: &FaTick) -> Option<&str> {
    if let Some(s) = js_truthy_str(tick.sender_address.as_ref()) {
        return Some(s);
    }
    if let Some(s) = js_truthy_str(tick.trader_address.as_ref()) {
        return Some(s);
    }
    None
}

/// `roster.contains(wallet.toLowerCase())` without allocating when `wallet`
/// is already ASCII lowercase (the common case).
fn roster_contains_lower(roster: &Option<IndexSet<String>>, wallet: &str) -> bool {
    match roster {
        Some(s) if !s.is_empty() => {
            if wallet
                .bytes()
                .all(|b| b < 0x80 && !b.is_ascii_uppercase())
            {
                s.contains(wallet)
            } else {
                s.contains(&wallet.to_lowercase())
            }
        }
        _ => false,
    }
}

pub(crate) struct WalletVars {
    pub is_buy: bool,
    pub bnb_amount: f64,
    pub token_amount: f64,
    pub block_number: Option<i64>,
    pub deferred: bool,
    pub smart_bot_eligible: bool,
    pub bc_ring_enabled: bool,
    pub epr_data_plane: bool,
    pub epr_row_seq: i64,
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
    wallet_addr: Option<&str>,
    vars: WalletVars,
    fp: &FactorParams,
    shared: &SharedFaState,
    ignore_launch_price_bnb: bool,
) -> Result<(), crate::types::FaError> {
    let ts = tick.timestamp.unwrap_or(0.0);

    // Slot 1 (T4g, JS L3680–3684): EPR wallet row runs at the very top of
    // `_applyWalletAggregation` (before all T4d/T4e/T4f wallet writes).
    if vars.epr_data_plane {
        crate::epr::epr_on_wallet_row(
            state,
            tick,
            vars.is_buy,
            vars.token_amount,
            vars.epr_row_seq,
        );
    }

    // Step 2 (T4e, JS L3687): max single buy tick BNB (before walletAddr gate).
    if vars.is_buy && vars.bnb_amount > state._max_single_buy_tick_bnb {
        state._max_single_buy_tick_bnb = vars.bnb_amount;
    }

    // Step 3 (T4e, JS L3691–3693): entry-small-sell bundle state.
    if let Some(w) = wallet_addr {
        if vars.bnb_amount > 0.0 {
            crate::entry_small_sell::track_entry_small_sell_bundle(
                state,
                w,
                vars.is_buy,
                vars.bnb_amount,
                vars.block_number,
                tick.timestamp,
            );
        }
    }

    // Slot 4 (T4f, JS L3696-3699): `_firstBlockBuyerBnb` accumulation (raw wallet).
    crate::position::wallet_first_block_buyer_bnb(
        state,
        vars.is_buy,
        vars.bnb_amount,
        vars.block_number,
        wallet_addr,
    );

    // Step 5 (T4e, JS L3705–3712): `_sellBlockMap` (no walletAddr gate on map/amount).
    if !vars.is_buy && vars.bnb_amount > 0.0 {
        if let Some(bn) = vars.block_number {
            let se = state
                ._sell_block_map
                .get_or_insert_with(indexmap::IndexMap::new)
                .entry(bn)
                .or_insert_with(crate::types::SellBlockEntry::default);
            se.bnb += vars.bnb_amount;
            if let Some(w) = wallet_addr {
                se.wallets.insert(w.to_lowercase());
            }
        }
    }

    // Step 6 (T4e, JS L3718–3724): bundle block wallet write + contract throw.
    crate::block_tables::bundle_wallet_write(
        state,
        &tick.token_address,
        vars.block_number,
        vars.is_buy,
        wallet_addr,
        vars.bnb_amount,
        fp,
    )?;

    // Step 7: dev self-buy in creation tx (JS L3734–3737).
    if vars.is_buy {
        if let Some(create_hash) = state.create_tx_hash.as_deref() {
            if !create_hash.is_empty() && tick.tx_hash.as_deref() == Some(create_hash) {
                state._dev_self_buy_tokens += vars.token_amount;
                if let Some(w) = wallet_addr {
                    state._dev_wallets.insert(w.to_lowercase());
                }
            }
        }
    }

    // Step 8: total trades (always).
    state._total_trades += 1;

    // Step 9: `_slowDevBuyRing` push + amortized prune (T4d; JS L3744–3761).
    if vars.is_buy {
        if let Some(w) = wallet_addr {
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
    if let Some(w) = wallet_addr {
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

    // Slot 11 (T4f, JS L3777-3781): `_bcRing` push (enabled only).
    crate::position::wallet_bc_ring_push(
        state,
        vars.bc_ring_enabled,
        ts,
        vars.is_buy,
        wallet_addr,
        vars.bnb_amount,
    );

    // Step 12 (T4e, JS L3786): equal-bundle window.
    crate::block_tables::track_equal_bundle_buy(
        state,
        vars.is_buy,
        vars.bnb_amount,
        vars.block_number,
        wallet_addr,
    );

    // Step 13: net token block (walletAddr && tokenAmount > 0).
    if let Some(w) = wallet_addr {
        if vars.token_amount > 0.0 {
            let delta = if vars.is_buy {
                vars.token_amount
            } else {
                -vars.token_amount
            };
            let prev = state._wallet_net_tokens.get(w).copied().unwrap_or(0.0);
            let cur = prev + delta;
            match state._wallet_net_tokens.get_mut(w) {
                Some(v) => *v = cur,
                None => {
                    state._wallet_net_tokens.insert(w.to_string(), cur);
                }
            }

            // 13c (T4e, JS L3795): round-trip / same-block equal-BNB pair tracking.
            crate::roundtrip::round_trip_note_tick(
                state,
                w,
                vars.is_buy,
                vars.token_amount,
                vars.block_number,
                tick,
            );

            // Slot 13 (T4f, JS L3798-3815): first-block buyer exit latch
            // (strictly after T4e `_roundTripNoteTick`).
            crate::position::wallet_fb_exit_check(
                state,
                w,
                vars.is_buy,
                tick.timestamp,
            );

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
            if roster_contains_lower(&shared.smart_money_wallets, w) {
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
                    let famous_has = roster_contains_lower(&shared.famous_copy_wallets, w);
                    let g = if famous_has {
                        if w.bytes().all(|b| b < 0x80 && !b.is_ascii_uppercase()) {
                            groups.get(w).cloned()
                        } else {
                            groups.get(&w.to_lowercase()).cloned()
                        }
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
                        let next_routed = prev_routed + vars.bnb_amount;
                        match state._wallet_routed_buy_bnb.get_mut(w) {
                            Some(v) => *v = next_routed,
                            None => {
                                state
                                    ._wallet_routed_buy_bnb
                                    .insert(w.to_string(), next_routed);
                            }
                        }
                    }
                }
            }
        }

        // Step 14: K group (independent of tokenAmount), incl. T4d gmgn/cohort.
        if vars.is_buy {
            if !state._buyer_addresses.contains(w) {
                state._buyer_addresses.insert(w.to_string());
            }
            let prev_vol = state
                ._buyer_volume
                .get(w)
                .copied()
                .map(js_or_zero)
                .unwrap_or(0.0);
            let next_vol = prev_vol + vars.bnb_amount;
            match state._buyer_volume.get_mut(w) {
                Some(v) => *v = next_vol,
                None => {
                    state._buyer_volume.insert(w.to_string(), next_vol);
                }
            }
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
            if !state._seller_addresses.contains(w) {
                state._seller_addresses.insert(w.to_string());
            }
            let prev_vol = state
                ._seller_volume
                .get(w)
                .copied()
                .map(js_or_zero)
                .unwrap_or(0.0);
            let next_vol = prev_vol + vars.bnb_amount;
            match state._seller_volume.get_mut(w) {
                Some(v) => *v = next_vol,
                None => {
                    state._seller_volume.insert(w.to_string(), next_vol);
                }
            }
        }
    }

    // Step 15: `_walletDump` + `_dumpTouch` (T4d; JS L3941–3957).
    if let Some(w) = wallet_addr {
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
        if let Some(w) = wallet_addr {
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
        if let Some(w) = wallet_addr {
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
        if let Some(w) = wallet_addr {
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
        if let Some(w) = wallet_addr {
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
        if let Some(w) = wallet_addr {
            if roster_raw_has(&shared.famous_copy_wallets, w) {
                set_max_last_at(&mut state._famous_any_buy_last_at, ts);
            }
        }
    }

    // Step 16.6: smart flow backfill (raw; buy/sell).
    if vars.smart_bot_eligible {
        if let Some(w) = wallet_addr {
            if roster_raw_has(&shared.smart_money_wallets, w) {
                crate::famous::note_smart_flow(state, vars.is_buy, vars.bnb_amount, ts, fp);
            }
        }
    }

    // Step 16.7: famous/smart lifetime + early buy backfill.
    if vars.smart_bot_eligible && vars.is_buy {
        if let Some(w) = wallet_addr {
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
        if let Some(w) = wallet_addr {
            if roster_raw_has(&shared.smart_money_wallets, w) {
                set_max_last_at(&mut state._smart_any_buy_last_at, ts);
            }
        }
    }

    // Step 16.9: machine flow ring (raw gate; buy positive / sell negative).
    if vars.bnb_amount > 0.0 {
        if let Some(w) = wallet_addr {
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
                if let Some(w) = wallet_addr {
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
                wallet_addr.map(|w| w.to_string())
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
                wallet_addr,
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
        wallet_addr,
        fp,
        shared,
    );

    // Step 18a (T4e, JS L4133): launch window advance BEFORE circTokens / launch writes.
    crate::launch::launch_window_advance(state, ts, fp);

    // Step 18b–c: circulating token scalar (T4a) + buy block tables + T4d
    // `_evenBuyBuckets` write point + T4e `_buyBlockTrack` + launch wallet writes.
    state._circ_tokens += if vars.is_buy {
        vars.token_amount
    } else {
        -vars.token_amount
    };
    if vars.is_buy {
        // JS L4144: `_buyAmountsAll` (no block/wallet/dust gate).
        if vars.bnb_amount > 0.0 {
            state._buy_amounts_all.push(vars.bnb_amount);
        }
        // JS L4145–4247: block buy tables (`_blockBuyAgg`, `_blockBuyBnbAll`,
        // `_maxBlockBuy*`, `_blockBuyWalletsAll`, `_multiWalletBlockBuyers`,
        // `_blockBuyWalletBnbAll`, `_trackSmallBundle5Block`).
        if let Some(bn) = vars.block_number {
            crate::block_tables::apply_block_buy_tables(
                state,
                bn,
                wallet_addr,
                vars.token_amount,
                vars.bnb_amount,
                ts,
            );
        }
        if let Some(w) = wallet_addr {
            // JS L4258–4275: `_evenBuyBuckets` (T4d write point) + `_buyBlockTrack`.
            if vars.bnb_amount >= fp.early_uniform_dust_bnb {
                let ek = even_bucket_key(vars.bnb_amount);
                let bucket = state
                    ._even_buy_buckets
                    .entry(ek)
                    .or_insert_with(IndexSet::new);
                if !bucket.contains(w) {
                    bucket.insert(w.to_string());
                }
                if let Some(bn) = vars.block_number {
                    crate::block_tables::buy_block_track(state, bn, w, vars.bnb_amount);
                }
            }
            // JS L4278–4325: launch wallet segment.
            let trader = tick
                .trader_address
                .as_ref()
                .filter(|s| !s.is_empty())
                .cloned();
            crate::launch::launch_buy_wallet_segment(
                state,
                w,
                vars.block_number,
                ts,
                tick.log_index,
                trader,
                vars.bnb_amount,
            );
        }
    }
    // JS L4331–4359: launch tail denominators / sell cluster / blk first ts.
    crate::launch::launch_tail_writes(
        state,
        vars.is_buy,
        wallet_addr,
        vars.block_number,
        ts,
        vars.bnb_amount,
    );
    // JS L4360: `_pruneBundleEvents`.
    state.prune_bundle_events_at(ts, fp);
    Ok(())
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
            bc_ring_enabled,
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

        // T4g (JS L4394–4395): market wallet-participation backfill (only wallet
        // mask; flow/count were already accumulated in the price segment).
        let mkt_wallet = tick_wallet_addr(tick);
        crate::market::on_wallet_tick(
            &mut shared_guard,
            ts,
            is_buy,
            mkt_wallet,
        )?;

        // T4g (JS L4397–4408): EPR pending wallet dequeue by tick key.
        let epr_key = crate::epr::epr_tick_key(tick);
        let (epr_data_plane, epr_row_seq) = match state._epr_pending_wallet.get(&epr_key).copied() {
            Some(seq) => {
                state._epr_pending_wallet.shift_remove(&epr_key);
                if state._epr_pending_count > 0 {
                    state._epr_pending_count -= 1;
                }
                (true, seq)
            }
            None => (false, -1),
        };

        apply_wallet_aggregation(
            state,
            tick,
            mkt_wallet,
            WalletVars {
                is_buy,
                bnb_amount,
                token_amount,
                block_number,
                deferred: true,
                smart_bot_eligible,
                bc_ring_enabled: *bc_ring_enabled,
                epr_data_plane,
                epr_row_seq,
            },
            fp,
            &shared_guard,
            *ignore_launch_price_bnb,
        )
        .map_err(|e| match e {
            crate::types::FaError::BundleBlockMissing { token, block } => {
                crate::types::FaError::BundleBlockMissing { token, block }
            }
            other => other,
        })?;

        // T4f (JS L4414-4416): defer-path early slam note after wallet aggregation.
        {
            let slam_wallet = tick_wallet_addr(tick);
            let price_acc = if matches!(tick.price_accepted, Some(true)) && price_bnb > 0.0 {
                Some(price_bnb)
            } else {
                None
            };
            crate::position::note_slam_event(
                state,
                tick.timestamp.unwrap_or(f64::NAN),
                block_number,
                tick.log_index,
                is_buy,
                bnb_amount,
                slam_wallet,
                price_acc,
            );
        }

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
