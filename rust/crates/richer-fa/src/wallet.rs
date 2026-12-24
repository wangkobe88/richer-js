//! Wallet aggregation T4a subset (`_applyWalletAggregation` / `applyWalletTick`).

use crate::config::FactorParams;
use crate::shared::SharedFaState;
use crate::state::TokenState;
use crate::types::{FaTick, FactorMap, ProcessOptions, WashDir};
use crate::util::{js_max_zero, js_truthy_str};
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

/// T4a subset of JS `_applyWalletAggregation` (steps 7, 8, 13, 14, 16.3, 18).
/// All hook slots for later slices are intentionally omitted in the same order.
pub(crate) fn apply_wallet_aggregation(
    state: &mut TokenState,
    tick: &FaTick,
    vars: WalletVars,
    _fp: &FactorParams,
    shared: &SharedFaState,
) {
    let wallet_addr = tick_wallet_addr(tick);
    let _ = vars.block_number;
    let _ = vars.smart_bot_eligible;

    // Step 7: dev self-buy in creation tx.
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
        }

        // Step 14: K group (independent of tokenAmount).
        if vars.is_buy {
            state._buyer_addresses.insert(w.to_string());
            let next = state._buyer_volume.get(w).copied().unwrap_or(0.0) + vars.bnb_amount;
            state._buyer_volume.insert(w.to_string(), next);
        } else {
            state._seller_addresses.insert(w.to_string());
            let next = state._seller_volume.get(w).copied().unwrap_or(0.0) + vars.bnb_amount;
            state._seller_volume.insert(w.to_string(), next);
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

    // Step 18: circulating token scalar (JS L4141, T4a scalar write point).
    state._circ_tokens += if vars.is_buy {
        vars.token_amount
    } else {
        -vars.token_amount
    };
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
            Some(v) if v != 0 => v,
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
            ..
        } = self;
        let shared_guard = crate::lock_shared(shared);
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
        );

        let mut factors = None;
        if opts.emit_factors {
            let built = crate::factor_map::build_factor_map_inner(
                state,
                ts,
                fp,
                pre_filter,
                pre_filter_skipped,
                &shared_guard,
                lifetime_volumes,
                grad_funds_thresholds,
                *ignore_launch_price_bnb,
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
