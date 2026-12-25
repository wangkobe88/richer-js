//! `processTick` price/flow segment (T4a write points + reserved hook order).

use richer_core::jsnum::JsValue;

use crate::factor_map::build_factor_map_inner;
use crate::flap_p0::fit_flap_p0_with_cache;
use crate::types::{
    EventTick, FactorsUpdatedEvent, FlapFitTick, ProcessOptions, ProcessResult, TradedBlockPrice,
    WashDir,
};
use crate::{famous, inflow};
use crate::util::{js_max2, js_truthy_f64, js_truthy_str};
use crate::wallet::{apply_wallet_aggregation, tick_wallet_addr, WalletVars, WASH_TICK_MIN_BNB};
use crate::FactorAggregator;

const TRADED_BLOCK_KEEP: usize = 40;
const TRADED_BLOCK_PRUNE_AT: usize = 60;
const OUTLIER_RATIO: f64 = 1000.0;

/// `_acceptPrice(state, priceBnb)` — verbatim comparison network (spec §5.1).
#[allow(unused_assignments)]
pub(crate) fn accept_price(state: &mut crate::state::TokenState, price_bnb: f64) -> bool {
    let recent = &mut state._recent_prices;
    if recent.len() >= 3 {
        let mid;
        if recent.len() == 3 {
            let a = recent[0];
            let b = recent[1];
            let c = recent[2];
            mid = if a < b {
                if b < c { b } else if a < c { c } else { a }
            } else if a < c { a } else if b < c { c } else { b };
        } else if recent.len() == 4 {
            let mut a = recent[0];
            let mut b = recent[1];
            let mut c = recent[2];
            let mut d = recent[3];
            let mut t;
            if a > b { t = a; a = b; b = t; }
            if c > d { t = c; c = d; d = t; }
            if a > c { t = a; a = c; c = t; }
            if b > d { t = b; b = d; d = t; }
            if b > c { t = b; b = c; c = t; }
            mid = c;
        } else {
            let mut a = recent[0];
            let mut b = recent[1];
            let mut c = recent[2];
            let mut d = recent[3];
            let mut e = recent[4];
            let mut t;
            if a > b { t = a; a = b; b = t; }
            if d > e { t = d; d = e; e = t; }
            if c > e { t = c; c = e; e = t; }
            if c > d { t = c; c = d; d = t; }
            if a > d { t = a; a = d; d = t; }
            if a > c { t = a; a = c; c = t; }
            if b > e { t = b; b = e; e = t; }
            if b > d { t = b; b = d; d = t; }
            if b > c { t = b; b = c; c = t; }
            mid = c;
        }
        if mid > 0.0 && (price_bnb > mid * OUTLIER_RATIO || price_bnb < mid / OUTLIER_RATIO) {
            return false;
        }
    }
    recent.push(price_bnb);
    if recent.len() > 5 {
        recent.remove(0);
    }
    true
}

impl FactorAggregator {
    pub fn process_tick(
        &mut self,
        tick: &crate::types::FaTick,
        opts: ProcessOptions,
    ) -> Result<Option<ProcessResult>, crate::types::FaError> {
        let token_address = tick.token_address.clone();
        let ts = match tick.timestamp {
            Some(t) => t,
            None => return Ok(None),
        };
        if token_address.is_empty() || !js_truthy_f64(ts) {
            return Ok(None);
        }
        let emit_factors = opts.emit_factors;
        let defer_wallet = opts.defer_wallet;

        let FactorAggregator {
            states,
            stats,
            fp,
            pre_filter,
            pre_filter_skipped,
            shared,
            lifetime_volumes,
            grad_funds_thresholds,
            traded_block_chains_by_token,
            traded_block_counts_by_token,
            flap_p0_cache_path,
            flap_p0_cache,
            flap_fit_seed,
            logger,
            events,
            ignore_launch_price_bnb,
            substantial_tick_bnb,
            bc_ring_enabled,
            maintain_cls,
            trend_detector,
            holder_trend_detector,
            ..
        } = self;
        let mut shared_guard = crate::lock_shared(shared);

        stats.ticks_processed += 1;
        let wallet_addr = tick_wallet_addr(tick);

        if !states.contains_key(&token_address) {
            states.insert(
                token_address.clone(),
                crate::state::TokenState::new(token_address.clone(), ts),
            );
        }
        let state = match states.get_mut(&token_address) {
            Some(s) => s,
            None => return Ok(None),
        };
        state.tick_count += 1;
        if state.first_tick_at.is_none() {
            state.first_tick_at = Some(ts);
            crate::market::register_birth(
                &mut shared_guard,
                &token_address,
                state.created_at_ms,
                ts,
            );
        }
        if state.first_block_number.is_none() {
            if let Some(bn) = tick.block_number {
                state.first_block_number = Some(bn);
            }
        }

        let is_buy = tick.is_buy();
        let bnb_amount = tick.bnb_amount;
        let price_bnb = tick.price_bnb;
        let token_amount = tick.token_amount;
        let block_number = tick.block_number;

        // Step 9 (T4f, JS L2491-2497): `_nbCumBnb` accumulation (before T4e/T4b steps).
        crate::position::nb_cum_bnb_tick(state, is_buy, bnb_amount, ts);

        // Step 10 (T4e, JS L2500): same-block equal-BNB pair (before gap ring / chainLate).
        if bnb_amount > 0.0 {
            crate::roundtrip::note_same_block_eq_bnb_pair(
                state,
                tick,
                is_buy,
                bnb_amount,
                block_number,
            );
        }

        // Step 11: block gap ring / last block gap (T4b, JS L2505–2515).
        crate::gaps::block_gap_ring_update(state, block_number);

        // Step 12: implied BNB/USD + funds/offers (raw > 0 guards).
        if let Some(usd) = tick.price_usd {
            if usd > 0.0 && price_bnb > 0.0 {
                state.last_implied_bnb_usd = usd / price_bnb;
            }
        }
        if let Some(funds) = tick.funds_bnb {
            if funds > 0.0 {
                state.last_funds_bnb = funds;
            }
        }
        if let Some(offers) = tick.offers {
            if offers > 0.0 {
                state.last_offers = offers;
            }
        }

        // Step 13: platform / quote token fill + pool inflow.
        let state_platform_truthy = js_truthy_str(state.platform.as_ref()).is_some();
        let tick_platform_truthy = js_truthy_str(tick.platform.as_ref()).is_some();
        if !state_platform_truthy && tick_platform_truthy {
            state.platform = tick.platform.clone();
        }
        let state_quote_truthy = js_truthy_str(state.quote_token.as_ref()).is_some();
        if let Some(q) = js_truthy_str(tick.quote_token.as_ref()) {
            if !state_quote_truthy {
                state.quote_token = Some(q.to_lowercase());
            }
        }
        let state_platform = state.platform.as_deref();
        let tick_platform = tick.platform.as_deref();
        if state_platform == Some("flap") || tick_platform == Some("flap") {
            state.pool_inflow_bnb += if is_buy {
                bnb_amount * fp.graduation_buy_keep
            } else {
                -bnb_amount * fp.graduation_sell_take
            };
        } else if state_platform == Some("gang") || tick_platform == Some("gang") {
            state.pool_inflow_bnb += if is_buy {
                bnb_amount
            } else {
                -bnb_amount
            };
        }

        // Step 14: counts.
        state.trade_count += 1;
        if is_buy {
            state.buy_count += 1;
        } else {
            state.sell_count += 1;
        }

        // Step 15: wash directions (direct path only).
        if !defer_wallet && bnb_amount >= WASH_TICK_MIN_BNB {
            if let Some(w) = wallet_addr {
                let entry = state
                    ._wash_dirs
                    .entry(w.to_string())
                    .or_insert(WashDir::default());
                if is_buy {
                    entry.b = true;
                } else {
                    entry.s = true;
                }
            }
        }

        // Step 16: amount/token totals + instance-level lifetime volumes.
        state.total_buy_bnb += if is_buy { bnb_amount } else { 0.0 };
        state.total_sell_bnb += if is_buy { 0.0 } else { bnb_amount };
        if is_buy {
            state.total_buy_tokens += token_amount;
        } else {
            state.total_sell_tokens += token_amount;
        }
        {
            // JS reads/writes `_lifetimeVolumes` by `state.tokenAddress` (not the
            // processTick argument/map key); keep identical under tokenAddress patch.
            let lv = lifetime_volumes
                .entry(state.token_address.clone())
                .or_insert(crate::types::LifetimeVolume::default());
            if is_buy {
                lv.buy += bnb_amount;
            } else {
                lv.sell += bnb_amount;
            }
        }

        // T4g (JS L2568–2574): postPeakLiqPct per-second volume accumulator.
        crate::post_peak::accumulate_sec_vol(state, ts, bnb_amount);

        // Step 19: router buy accumulators (T4b, JS L2600–2609).
        if is_buy {
            if let Some(tr) = js_truthy_str(tick.trader_address.as_ref()) {
                if richer_core::fa_shared_constants::is_aggregator_router_addr(tr) {
                    state.total_router_buy_bnb += bnb_amount;
                    if richer_core::fa_shared_constants::is_gmgn_router_addr(tr) {
                        state.gmgn_router_buy_bnb += bnb_amount;
                    }
                }
            }
        }

        // Step 20: first-block pulse.
        if is_buy {
            if state._first_buy_at.is_none() {
                state._first_buy_at = Some(ts);
            }
            if let Some(fb_at) = state._first_buy_at {
                if ts - fb_at < fp.first_block_window_ms {
                    state._first_block_buy_bnb += bnb_amount;
                }
            }
        }

        // Step 21: first-block buy token/BNB accumulation.
        if is_buy && block_number.is_some() && block_number == state.first_block_number {
            state._first_block_buy_tokens += token_amount;
            state._first_block_buy_bnb_amount += bnb_amount;
        }

        // Step 22: unique traders (trader layer, raw case).
        if let Some(tr) = js_truthy_str(tick.trader_address.as_ref()) {
            state.unique_traders.insert(tr.to_string());
        }

        // T4d price-segment write point A (JS L2575–2594): full-area any-buy lastAt
        // (raw roster gates; no priceReliable/defer gate).
        if is_buy {
            if let Some(w) = wallet_addr {
                let is_famous_raw = shared_guard
                    .famous_copy_wallets
                    .as_ref()
                    .map_or(false, |s| !s.is_empty() && s.contains(w));
                if is_famous_raw
                    && state
                        ._famous_any_buy_last_at
                        .map_or(true, |t| ts > t)
                {
                    state._famous_any_buy_last_at = Some(ts);
                }
                let is_smart_raw = shared_guard
                    .smart_money_wallets
                    .as_ref()
                    .map_or(false, |s| !s.is_empty() && s.contains(w));
                if is_smart_raw
                    && state
                        ._smart_any_buy_last_at
                        .map_or(true, |t| ts > t)
                {
                    state._smart_any_buy_last_at = Some(ts);
                }
            }
        }

        // Step 23 (T4e, JS L2639): bundle pump block table (price segment).
        if is_buy {
            if let Some(bn) = block_number {
                crate::block_tables::bundle_track_block(state, bn, ts, fp);
            }
        }
        // Step 24 (T4e, JS L2641–2658): block liquidity / cur block / firstTs+count.
        crate::block_tables::block_liq_add(state, block_number, bnb_amount);
        crate::cur_block::update_cur_block_tick(state, block_number, is_buy, bnb_amount, ts);
        crate::block_tables::block_first_ts_and_count(state, block_number, ts);

        // Step 25: chain-late composite watermark.
        let log_idx = tick.log_index;
        let mut chain_late = false;
        if let (Some(bn), Some(li)) = (block_number, log_idx) {
            if let Some(last_block) = state._last_chain_block {
                let last_log = state._last_chain_log_idx.unwrap_or(0);
                if bn < last_block || (bn == last_block && li <= last_log) {
                    chain_late = true;
                    stats.chain_late_ticks = Some(stats.chain_late_ticks.unwrap_or(0) + 1);
                } else {
                    state._last_chain_block = Some(bn);
                    state._last_chain_log_idx = Some(li);
                }
            } else {
                state._last_chain_block = Some(bn);
                state._last_chain_log_idx = Some(li);
            }
        }

        // T4d price-segment write point B (JS L2680–2693): smart inflow state machine
        // (direct path only; before outlier; no priceReliable/minBnb gate).
        if !defer_wallet {
            if let Some(bn) = block_number {
                let passes_amt = if is_buy {
                    bnb_amount >= fp.inflow_min_first_bnb
                } else {
                    bnb_amount > 0.0
                };
                if passes_amt {
                    if let Some(w) = wallet_addr {
                        if inflow::is_inflow_wallet(w, &shared_guard) {
                            let wkey = crate::types::JsKey::Str(w.to_string());
                            let bnkey = crate::types::JsKey::Num(bn as f64);
                            inflow::note_smart_inflow(
                                state,
                                &wkey,
                                price_bnb,
                                bnb_amount,
                                token_amount,
                                ts,
                                Some(&bnkey),
                                is_buy,
                                fp,
                            );
                        }
                    }
                }
            }
        }

        // Step 27: outlier check (short-circuited exactly like JS).
        let price_outlier = if !chain_late && price_bnb > 0.0 {
            !accept_price(state, price_bnb)
        } else {
            false
        };
        // Step 28: reliable price.
        let price_reliable = !chain_late
            && price_bnb > 0.0
            && !price_outlier
            && bnb_amount >= fp.min_price_update_bnb;

        // Step 29 (T4e, JS L2698–2699): current block reliable close.
        if price_reliable {
            crate::cur_block::update_cur_block_reliable(
                state,
                block_number,
                price_bnb,
                log_idx,
            );
        }

        // Step 30 (T4g, JS L2695–2729): EPR data-plane/reliable classification +
        // price row (before wallet aggregation / pending registration).
        let epr_row_outlier = match tick.price_outlier {
            Some(true) => true,
            _ => price_outlier && tick.price_outlier != Some(false),
        };
        let epr_data_plane =
            !epr_row_outlier && price_bnb > 0.0 && bnb_amount >= crate::epr::EPR_DUST_BNB;
        let epr_reliable = price_reliable && !epr_row_outlier;
        let mut epr_row_seq: i64 = -1;
        if epr_data_plane {
            epr_row_seq = crate::epr::epr_on_price_row(
                state,
                tick,
                is_buy,
                bnb_amount,
                ts,
                price_bnb,
                epr_reliable,
            );
        }

        // Step 31: wallet aggregation (direct path only; defer handled later).
        if !defer_wallet {
            let res = apply_wallet_aggregation(
                state,
                tick,
                wallet_addr,
                WalletVars {
                    is_buy,
                    bnb_amount,
                    token_amount,
                    block_number,
                    deferred: false,
                    smart_bot_eligible: false,
                    bc_ring_enabled: *bc_ring_enabled,
                    epr_data_plane,
                    epr_row_seq,
                },
                fp,
                &shared_guard,
                *ignore_launch_price_bnb,
            );
            res?;
        } else if epr_data_plane {
            let key = crate::epr::epr_tick_key(tick);
            if !state._epr_pending_wallet.contains_key(&key) {
                state._epr_pending_wallet.insert(key, epr_row_seq);
                state._epr_pending_count += 1;
            }
        }

        // Step 32: price tracking (any accepted price).
        let mut price_accepted = false;
        if !chain_late && price_bnb > 0.0 && !price_outlier {
            price_accepted = true;
            stats.prices_accepted += 1;
            if !js_truthy_f64(state.first_price_bnb) {
                state.first_price_bnb = price_bnb;
            }
            state.current_price_bnb = price_bnb;
            state.last_price_at = Some(ts);
            if price_bnb > state.highest_price_bnb {
                state.highest_price_bnb = price_bnb;
                state.highest_price_at = Some(ts);
            }
            // T4f priceAccepted write point (JS L2748-2771): per-position peak /
            // mcap40 / highestHolders / pending peakAny (before T4c series push).
            crate::position::accepted_position_peaks(state, price_bnb, ts);
            // T4c priceAccepted write point: 10s price series bucket (JS L2772).
            crate::t4c_factors::push_price_series_point(state, ts);
        } else if price_outlier {
            stats.prices_rejected_outlier += 1;
        }

        // Step 33 (T4f, JS L2781-2783): early slam ring note (direct path only).
        if !defer_wallet {
            crate::position::note_slam_event(
                state,
                ts,
                block_number,
                log_idx,
                is_buy,
                bnb_amount,
                wallet_addr,
                if price_accepted { Some(price_bnb) } else { None },
            );
        }

        // Step 34: reliable-price block.
        let mut post_peak_reset = false;
        if price_reliable {
            state._rel_price_bnb = price_bnb;
            if let (Some(bn), Some(fb)) = (block_number, state.first_block_number) {
                if bn == fb {
                    state._first_block_last_rel_price_bnb = price_bnb;
                }
            }
            if state._rel_first_price_bnb == 0.0 {
                state._rel_first_price_bnb = price_bnb;
                if fp.holder_dust_bnb > 0.0 {
                    state._holder_dust_tokens = fp.holder_dust_bnb / price_bnb;
                    let d = state._holder_dust_tokens;
                    state.holder_count_ex_dust = state
                        ._wallet_net_tokens
                        .values()
                        .filter(|v| **v > d)
                        .count() as i64;
                }
            }
            if state._first_buy_price_bnb == 0.0 && is_buy {
                state._first_buy_price_bnb = price_bnb;
                state._first_trade_at_ms = ts;
            }
            if state._min_rel_price_bnb == 0.0 || price_bnb < state._min_rel_price_bnb {
                state._min_rel_price_bnb = price_bnb;
            }

            // flap lazy P0 fitting (first 35 reliable ticks with tokenAmount>0).
            if !*ignore_launch_price_bnb
                && state.platform.as_deref() == Some("flap")
                && !(state.launch_price_bnb > 0.0)
                && state._launch_fit_ticks.len() < 35
                && token_amount > 0.0
            {
                state._launch_fit_ticks.push(FlapFitTick::from_js_values(
                    tick.trade_type.clone().unwrap_or(JsValue::Undefined),
                    bnb_amount,
                    token_amount,
                    price_bnb,
                ));
                if state._launch_fit_ticks.len() >= 35 {
                    let mut offloaded = false;
                    if flap_p0_cache_path.is_none() {
                        if let Some(seed) = flap_fit_seed.as_ref() {
                            let fp = crate::flap_p0::flap_p0_fingerprint_hex(
                                &state._launch_fit_ticks,
                            );
                            if let Some(v) = seed.get(&fp).copied() {
                                if v > 0.0 {
                                    std::mem::take(&mut state._launch_fit_ticks);
                                    state.launch_price_bnb = v;
                                    offloaded = true;
                                }
                            }
                        }
                    }
                    if !offloaded {
                        let ticks = std::mem::take(&mut state._launch_fit_ticks);
                        let path = flap_p0_cache_path.as_ref().map(|s| s.as_str());
                        let p0 = fit_flap_p0_with_cache(
                            &ticks,
                            path,
                            flap_p0_cache,
                            logger.as_deref(),
                        );
                        if let Some(v) = p0 {
                            if v > 0.0 {
                                state.launch_price_bnb = v;
                            }
                        }
                    }
                }
            }

            // Step 34.1a: reliable-price trend push (T4b, JS L2861).
            crate::momentum::push_rel_price_trend(state, ts, price_bnb, block_number);
            // Step 34.1b: T4g _updateDipState (JS L2863; after push, before block chain).
            crate::dip::update_dip_state(state, ts, price_bnb);

            // Step 34.2: traded-block closing-price chain (T4a, unchanged).
            let last_same = state
                ._traded_block_prices
                .last()
                .map(|e| e.block_number == block_number)
                .unwrap_or(false);
            if last_same {
                if let Some(last) = state._traded_block_prices.last_mut() {
                    last.ts = ts;
                    last.price = price_bnb;
                }
            } else {
                state._traded_block_prices.push(TradedBlockPrice {
                    block_number,
                    ts,
                    price: price_bnb,
                });
                state._traded_block_count += 1;
                traded_block_counts_by_token
                    .insert(token_address.clone(), state._traded_block_count);
                if state._traded_block_prices.len() > TRADED_BLOCK_PRUNE_AT {
                    let cut = state._traded_block_prices.len() - TRADED_BLOCK_KEEP;
                    state._traded_block_prices.drain(0..cut);
                }
            }
            if state.traded_chain_attached {
                traded_block_chains_by_token
                    .insert(token_address.clone(), state._traded_block_prices.clone());
            }

            // Step 34.2b–d: max5s/max10s latches + relPriceTrend prune.
            state._max5s_rise_pct =
                crate::momentum::max5s_rise_of_last(&state._rel_price_trend, state._max5s_rise_pct);
            state._max10s_drop_pct =
                crate::momentum::max10s_drop_of(&state._rel_price_trend, state._max10s_drop_pct);
            crate::momentum::prune_rel_price_trend_at(state, ts);
            // Step 34.2e: T4c pullback callback family (JS L2894–2902; after prune).
            crate::trend_cognition::update_trend_pullback_callbacks(state, price_bnb);

            // T4d price-segment write points C–G (JS L2904–2965), inside priceReliable
            // and gated by `!deferWallet`.
            if !defer_wallet {
                // Common wallet checks + raw roster gates.
                let w_opt = wallet_addr;
                let famous_raw = w_opt.map_or(false, |w| {
                    shared_guard
                        .famous_copy_wallets
                        .as_ref()
                        .map_or(false, |s| !s.is_empty() && s.contains(w))
                });
                let smart_raw = w_opt.map_or(false, |w| {
                    shared_guard
                        .smart_money_wallets
                        .as_ref()
                        .map_or(false, |s| !s.is_empty() && s.contains(w))
                });
                // C: smartBot buy bnb accumulation (raw).
                if is_buy {
                    if let Some(w) = w_opt {
                        let hit = shared_guard
                            .smart_bot_wallets
                            .as_ref()
                            .map_or(false, |s| s.contains(w));
                        if hit {
                            let prev = state
                                ._smart_bot_buy_bnb
                                .get(w)
                                .copied()
                                .map(crate::util::js_or_zero)
                                .unwrap_or(0.0);
                            state
                                ._smart_bot_buy_bnb
                                .insert(w.to_string(), prev + bnb_amount);
                        }
                    }
                }
                // D: famous near-launch buy counter (raw, buy only).
                if is_buy && famous_raw {
                    famous::count_famous_near_launch_buy(
                        state,
                        price_bnb,
                        bnb_amount,
                        *ignore_launch_price_bnb,
                    );
                }
                // E: famous flow + launch-zone flow (raw; buy/sell).
                if famous_raw {
                    famous::note_famous_flow(state, is_buy, bnb_amount, ts, fp);
                    famous::note_famous_launch_zone_flow(
                        state,
                        price_bnb,
                        is_buy,
                        bnb_amount,
                        *ignore_launch_price_bnb,
                    );
                }
                // F: smart flow (raw; buy/sell).
                if smart_raw {
                    famous::note_smart_flow(state, is_buy, bnb_amount, ts, fp);
                }
                // G: lifetime buys + early buy bnb (any walletAddr, buy only).
                if is_buy {
                    if let Some(w) = w_opt {
                        famous::note_famous_lifetime_buy(
                            state,
                            w,
                            bnb_amount,
                            Some(ts),
                            &shared_guard,
                        );
                        famous::note_smart_lifetime_buy(state, w, bnb_amount, &shared_guard);
                        if ts - state.created_at_ms <= 10000.0 {
                            state._early_buy_bnb =
                                crate::util::js_or_zero(state._early_buy_bnb) + bnb_amount;
                            if famous_raw {
                                state._early_famous_buy_bnb =
                                    crate::util::js_or_zero(state._early_famous_buy_bnb)
                                        + bnb_amount;
                            }
                        }
                    }
                }
            }

            // Step 34.2cls (T4g, JS L2971–2984): classifier peak-USD snapshot +
            // afterFirst9s family (before RSI, using OLD _relHighestPriceBnb).
            crate::cls_tracks::note_rel_highest_price_usd(
                state,
                *maintain_cls,
                price_bnb,
                tick.price_usd,
            );
            crate::cls_tracks::note_after_first9s(state, *maintain_cls, ts, price_bnb, fp);

            // Step 34.2f/34.2g: T4c RSI second / 5m bar close buckets (JS L2988–3010).
            crate::rsi::update_rsi_buckets(state, ts, price_bnb, fp);

            // Step 34.2h: T4c reliable-price peak chain + _postPeak* reset (JS L3014–3023).
            post_peak_reset = crate::t4c_factors::update_rel_highest_peak(state, ts, price_bnb);

            // Step 34.7 (T4f, JS L3025-3027): pending fire reliable-price peak.
            crate::position::pending_fire_peak_rel(state, price_bnb);

            // Step 34.8: block closing-price / rise-drop chain (T4b, JS L3029–3087).
            crate::block_window::update_block_chain(state, ts, price_bnb, block_number);
        }

        // Step 35 (T4g, JS L3090–3098): post-peak buy liquidity accumulator
        // (outside priceReliable; T4c's post_peak_reset excludes the peak tick).
        crate::post_peak::accumulate_post_peak_buy(
            state,
            ts,
            is_buy,
            bnb_amount,
            chain_late,
            post_peak_reset,
        );

        // Step 36: recent-ticks sliding window push + prune (JS L3100–3102).
        {
            use richer_core::jsnum;
            use serde_json::{Map, Value};
            let mut tk = Map::new();
            tk.insert("ts".to_string(), jsnum::encode_number(ts));
            tk.insert("isBuy".to_string(), Value::Bool(is_buy));
            tk.insert("bnb".to_string(), jsnum::encode_number(bnb_amount));
            tk.insert("priceBnb".to_string(), jsnum::encode_number(price_bnb));
            tk.insert("priceReliable".to_string(), Value::Bool(price_reliable));
            tk.insert(
                "blockNumber".to_string(),
                match block_number {
                    Some(b) => Value::Number(b.into()),
                    None => Value::Null,
                },
            );
            state._recent_ticks.push(Value::Object(tk));
            state.prune_recent_ticks_at(ts);
        }

        // Step 37 (T4g, JS L3104–3117): classifier `_clsTicks` push + `_lastBigTickAt` + prune.
        crate::cls_tracks::note_cls_tick(
            state,
            *maintain_cls,
            tick,
            ts,
            is_buy,
            bnb_amount,
            price_bnb,
            block_number,
            price_reliable,
            fp,
        );

        // Step 38 (T4g, JS L3119–3124): market-regime accumulator (before quiet).
        crate::market::on_tick(
            &mut shared_guard,
            &token_address,
            ts,
            is_buy,
            bnb_amount,
            price_bnb,
            price_reliable,
            if defer_wallet { None } else { wallet_addr },
        )?;

        // Step 39: quiet state machine (T4b, JS L3126–3153).
        crate::quiet_burst::quiet_state_update(
            state,
            ts,
            price_bnb,
            price_reliable,
            is_buy,
            bnb_amount,
            fp,
        );

        // Step 40: burst wave state machine (T4b, JS L3155–3174).
        crate::quiet_burst::burst_state_update(state, ts, is_buy, bnb_amount);

        // Step 41: lastTickAt with Math.max anti-rollback + tick-gap stats.
        let prev_tick_at = state.last_tick_at;
        state.last_tick_at = match state.last_tick_at {
            None => Some(ts),
            Some(prev) => Some(js_max2(prev, ts)),
        };
        crate::gaps::update_tick_gaps(state, ts, prev_tick_at);

        // Step 42: substantial-tick watermark (JS L3206–3220).
        crate::gaps::update_substantial_watermark(
            state,
            ts,
            bnb_amount,
            *substantial_tick_bnb,
        );

        // Step 43: factor build/emit.
        let mut factors = None;
        if emit_factors {
            let built = build_factor_map_inner(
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
                events.push(FactorsUpdatedEvent {
                    token_address: token_address.clone(),
                    factors: fmap.clone(),
                    tick: EventTick {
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

        Ok(Some(ProcessResult {
            factors,
            price_accepted,
            price_outlier,
        }))
    }
}
