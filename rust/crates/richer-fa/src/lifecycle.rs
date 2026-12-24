//! Lifecycle / query / build façade APIs (`registerToken`, `_perTokenLaunch`,
//! `setLaunchPriceBnb`, `noteGraduation`, `pruneStaleTokens`, `preFilter`,
//! `buildFactorMap`, `getFactorKeys`, snapshot encoding).

use indexmap::IndexSet;
use richer_core::jsnum;
use serde_json::{Map, Value};

use crate::encode::{encode_state_field, is_allowed_state_field};
use crate::factor_map::{build_factor_map_inner, merge_gradual_keys};
use crate::flap_p0::fit_flap_p0_with_cache;
use crate::prefilter::{in_any_range, AgeRange};
use crate::state::TokenState;
use crate::types::{
    FaError, FactorMap, FlapFitTick, TimeMs, TokenInfo, TradedBlockPrice,
};
use crate::util::{js_max2, js_truthy_f64, js_truthy_str};
use crate::FactorAggregator;

fn truthy_or_zero_f64(v: TimeMs) -> f64 {
    if js_truthy_f64(v) {
        v
    } else {
        0.0
    }
}

impl FactorAggregator {
    /// JS `registerToken(tokenAddress, info)`.
    pub fn register_token(&mut self, token_address: &str, info: &TokenInfo, now_ms: TimeMs) {
        if token_address.is_empty() {
            return;
        }
        if !self.states.contains_key(token_address) {
            let created = match info.created_at_ms {
                Some(v) if js_truthy_f64(v) => v,
                _ => now_ms,
            };
            self.states.insert(
                token_address.to_string(),
                TokenState::new(token_address.to_string(), created),
            );
        }
        // Cross-prune chain reattachment (JS L1600–1608).
        let saved_chain = self.traded_block_chains_by_token.get(token_address).cloned();
        if let Some(saved) = saved_chain {
            let count = self
                .traded_block_counts_by_token
                .get(token_address)
                .copied()
                .unwrap_or(0);
            if let Some(state) = self.states.get_mut(token_address) {
                state._traded_block_prices = saved;
                state._traded_block_count = count;
                state.traded_chain_attached = true;
            }
        } else {
            let (chain, count) = match self.states.get(token_address) {
                Some(s) => (s._traded_block_prices.clone(), s._traded_block_count),
                None => (Vec::new(), 0),
            };
            self.traded_block_chains_by_token
                .insert(token_address.to_string(), chain);
            self.traded_block_counts_by_token
                .insert(token_address.to_string(), count);
            if let Some(state) = self.states.get_mut(token_address) {
                state.traded_chain_attached = true;
            }
        }

        let state = match self.states.get_mut(token_address) {
            Some(s) => s,
            None => return,
        };
        state.registered = true;
        if let Some(c) = info.created_at_ms {
            if js_truthy_f64(c) && c < state.created_at_ms {
                state.created_at_ms = c;
            }
        }
        if let Some(ts) = info.total_supply {
            if ts > 0.0 {
                state.total_supply = ts;
            }
        }
        if let Some(v) = info.name.as_ref() {
            if !v.is_empty() {
                state.name = Some(v.clone());
            }
        }
        if let Some(v) = info.symbol.as_ref() {
            if !v.is_empty() {
                state.symbol = Some(v.clone());
            }
        }
        if let Some(v) = info.creator_address.as_ref() {
            if !v.is_empty() {
                state.creator_address = Some(v.clone());
            }
        }
        if let Some(v) = info.create_tx_hash.as_ref() {
            let has_create = js_truthy_str(state.create_tx_hash.as_ref()).is_some();
            if !v.is_empty() && !has_create {
                state.create_tx_hash = Some(v.clone());
            }
        }
        if let Some(v) = info.creator_address.as_ref() {
            if !v.is_empty() {
                state._dev_wallets.insert(v.to_lowercase());
            }
        }
        if let Some(v) = info.platform.as_ref() {
            if !v.is_empty() {
                state.platform = Some(v.clone());
            }
        }
        if let Some(p) = info.launch_price_bnb {
            if p > 0.0 && !(state.launch_price_bnb > 0.0) {
                state.launch_price_bnb = p;
            }
        }
        if state.graduation_threshold_bnb.is_none() {
            if let Some(g) = info.graduation_threshold_bnb {
                if g > 0.0 {
                    state.graduation_threshold_bnb = Some(g);
                }
            }
        }
        self.stats.tokens_registered += 1;
    }

    pub fn get_tracked_tokens(&self) -> Vec<String> {
        self.states.keys().cloned().collect()
    }

    pub fn get_token_state(&self, token: &str) -> Option<&TokenState> {
        self.states.get(token)
    }

    pub fn get_token_state_mut(&mut self, token: &str) -> Option<&mut TokenState> {
        self.states.get_mut(token)
    }

    /// JS `_perTokenLaunch(state)`.
    pub fn per_token_launch(&self, state: &TokenState) -> Option<f64> {
        if self.ignore_launch_price_bnb {
            return richer_core::launch_price::resolve_launch_price_bnb(
                state.platform.as_deref(),
                state.quote_token.as_deref(),
            );
        }
        if state.launch_price_bnb > 0.0 {
            return Some(state.launch_price_bnb);
        }
        richer_core::launch_price::resolve_launch_price_bnb(
            state.platform.as_deref(),
            state.quote_token.as_deref(),
        )
    }

    /// JS `_fitFlapP0(ticks)` (cache-backed).
    pub fn fit_flap_p0_ticks(&mut self, ticks: &[FlapFitTick]) -> Option<f64> {
        let FactorAggregator {
            flap_p0_cache_path,
            flap_p0_cache,
            logger,
            ..
        } = self;
        fit_flap_p0_with_cache(
            ticks,
            flap_p0_cache_path.as_deref(),
            flap_p0_cache,
            logger.as_deref(),
        )
    }

    /// JS `setLaunchPriceBnb(tokenAddress, p0Bnb)`.
    pub fn set_launch_price_bnb(&mut self, token_address: &str, p0_bnb: f64) {
        if token_address.is_empty() || !(p0_bnb > 0.0) {
            return;
        }
        if let Some(state) = self.states.get_mut(token_address) {
            if !(state.launch_price_bnb > 0.0) {
                state.launch_price_bnb = p0_bnb;
            }
        }
    }

    /// JS `noteGraduation({token, fundsBnb, quoteToken})`.
    pub fn note_graduation(
        &mut self,
        token: Option<&str>,
        funds_bnb: Option<f64>,
        quote_token: Option<&str>,
    ) {
        let token = match token {
            Some(t) if !t.is_empty() => t,
            _ => return,
        };
        let is_flap = match self.states.get_mut(token) {
            Some(state) => {
                state.graduated = true;
                state.platform.as_deref() == Some("flap")
            }
            None => return,
        };
        if !is_flap {
            return;
        }
        let funds = funds_bnb.unwrap_or(0.0);
        if !(funds > 0.0) {
            return;
        }
        let key = quote_token.and_then(|s| {
            if s.is_empty() {
                None
            } else {
                Some(s.to_lowercase())
            }
        });
        if !self.grad_funds_thresholds.contains_key(&key) {
            self.grad_funds_thresholds.insert(key, funds);
        }
    }

    /// JS `_graduationFundsThreshold(state)`.
    pub fn graduation_funds_threshold(&self, state: &TokenState) -> f64 {
        if state.platform.as_deref() == Some("gang") {
            return state.graduation_threshold_bnb.unwrap_or(15.0);
        }
        match self.grad_funds_thresholds.get(&state.quote_token) {
            Some(v) if *v > 0.0 => *v,
            _ => self.fp.graduation_funds_bnb,
        }
    }

    /// JS `_graduationFundsProgress(state)`.
    pub fn graduation_funds_progress(&self, state: &TokenState) -> Option<f64> {
        let threshold = self.graduation_funds_threshold(state);
        if threshold > 0.0 {
            Some(state.pool_inflow_bnb / threshold)
        } else {
            None
        }
    }

    /// JS `pruneStaleTokens(maxAgeMs, heldTokens, nowMs)`.
    pub fn prune_stale_tokens(
        &mut self,
        max_age_ms: f64,
        held_tokens: &IndexSet<String>,
        now_ms: TimeMs,
    ) -> i64 {
        let now = now_ms;
        let mut pruned = 0i64;

        let mut stage1_remove: Vec<String> = Vec::new();
        for (addr, state) in self.states.iter() {
            if state.position_count() > 0 {
                continue;
            }
            if held_tokens.contains(addr) {
                continue;
            }
            let last_tick = truthy_or_zero_f64(state.last_tick_at.unwrap_or(0.0));
            let created = truthy_or_zero_f64(state.created_at_ms);
            let last_alive = js_max2(last_tick, created);
            if now - last_alive > max_age_ms {
                stage1_remove.push(addr.clone());
            }
        }
        for addr in stage1_remove {
            if self.states.shift_remove(&addr).is_some() {
                pruned += 1;
            }
        }

        if (self.states.len() as f64) > self.max_tracked_tokens {
            let mut candidates: Vec<(String, f64)> = Vec::new();
            for (addr, state) in self.states.iter() {
                if state.position_count() > 0 || held_tokens.contains(addr) {
                    continue;
                }
                let last_tick = truthy_or_zero_f64(state.last_tick_at.unwrap_or(0.0));
                let created = truthy_or_zero_f64(state.created_at_ms);
                let last_alive = js_max2(last_tick, created);
                candidates.push((addr.clone(), last_alive));
            }
            candidates.sort_by(|a, b| match a.1.partial_cmp(&b.1) {
                Some(o) => o,
                None => std::cmp::Ordering::Equal,
            });
            let excess = self.states.len() as f64 - self.max_tracked_tokens;
            let limit = if excess < candidates.len() as f64 {
                excess
            } else {
                candidates.len() as f64
            };
            let mut i = 0usize;
            while (i as f64) < limit {
                let addr = candidates[i].0.clone();
                if self.states.shift_remove(&addr).is_some() {
                    pruned += 1;
                }
                i += 1;
            }
        }

        self.stats.pruned_tokens += pruned;
        pruned
    }

    pub fn set_pre_filter(&mut self, ranges: Option<Vec<AgeRange>>) {
        self.pre_filter = ranges.filter(|r| !r.is_empty());
    }

    pub fn get_pre_filter(&self) -> Option<&[AgeRange]> {
        self.pre_filter.as_deref()
    }

    pub fn get_pre_filter_skipped(&self) -> u64 {
        self.pre_filter_skipped
    }

    pub fn should_skip_tick_build(&mut self, token: &str, now_ms: TimeMs) -> bool {
        let ranges = match &self.pre_filter {
            Some(r) => r,
            None => return false,
        };
        let (age, positions) = match self.states.get(token) {
            None => return false,
            Some(state) => {
                let age = if state.created_at_ms != 0.0 {
                    (now_ms - state.created_at_ms) / 60000.0
                } else {
                    0.0
                };
                (age, state.position_count())
            }
        };
        if positions > 0 {
            return false;
        }
        if !in_any_range(age, ranges) {
            self.pre_filter_skipped += 1;
            return true;
        }
        false
    }

    pub fn build_factor_map(&mut self, token: &str, now_ms: TimeMs) -> Option<FactorMap> {
        self.build_factor_map_with_needed(token, now_ms, None)
    }

    /// Full-path build with an explicit `opts.neededKeys` gate set (JS
    /// `_buildFactorMap(state, now, {neededKeys})`). `None` = full path.
    pub fn build_factor_map_with_needed(
        &mut self,
        token: &str,
        now_ms: TimeMs,
        needed_keys: Option<&IndexSet<String>>,
    ) -> Option<FactorMap> {
        let FactorAggregator {
            states,
            fp,
            pre_filter,
            pre_filter_skipped,
            shared,
            lifetime_volumes,
            grad_funds_thresholds,
            ignore_launch_price_bnb,
            trend_detector,
            holder_trend_detector,
            ..
        } = self;
        let state = states.get_mut(token)?;
        let mut shared_guard = crate::lock_shared(shared);
        build_factor_map_inner(
            state,
            now_ms,
            fp,
            pre_filter,
            pre_filter_skipped,
            &mut *shared_guard,
            lifetime_volumes,
            grad_funds_thresholds,
            *ignore_launch_price_bnb,
            trend_detector,
            holder_trend_detector,
            needed_keys,
        )
    }

    pub fn build_trigger_factor_map(
        &mut self,
        token: &str,
        now_ms: TimeMs,
        needed_keys: Option<&[String]>,
    ) -> Result<Option<FactorMap>, FaError> {
        if !self.states.contains_key(token) {
            return Ok(None);
        }
        match needed_keys {
            None => Ok(self.build_factor_map(token, now_ms)),
            Some(keys) => {
                let key_set: IndexSet<String> = keys.iter().cloned().collect();
                // T4d §5.5 subset fast path: requested keys all inside the T4d
                // 23-key fast list and no open positions -> compute the full
                // path then project to the requested keys (values are identical
                // to full by spec). Any key outside the list falls back to the
                // slow `opts.neededKeys` full build (T4i completes the rest of
                // the JS fast list).
                let is_fast = key_set.iter().all(|k| {
                    crate::types::SUBSET_FAST_T4D_KEYS.contains(&k.as_str())
                        || crate::types::SUBSET_FAST_T4E_KEYS.contains(&k.as_str())
                        || crate::types::SUBSET_FAST_T4F_KEYS.contains(&k.as_str())
                        || crate::types::SUBSET_FAST_T4G_KEYS.contains(&k.as_str())
                        || k == "platform"
                });
                let no_positions = self
                    .states
                    .get(token)
                    .map(|s| s.position_count() == 0)
                    .unwrap_or(false);
                if no_positions && is_fast {
                    if self.should_skip_tick_build(token, now_ms) {
                        return Ok(None);
                    }
                    // T4g subset semantics: the JS `_buildSubsetFactorMap` path does
                    // NOT advance mmShape state, only advances organic when
                    // `secSinceOrganicShape` is requested, and only touches the
                    // market minute memo when a market key is requested. The
                    // current placeholder computes via the full build then projects,
                    // so snapshot/restore those side effects around it (T4i will
                    // replace this with a dedicated subset builder).
                    let want_organic = key_set.contains("secSinceOrganicShape");
                    let want_market = crate::market::MARKET_SNAPSHOT_FACTOR_KEYS
                        .iter()
                        .any(|k| key_set.contains(*k));
                    let saved_state = self.states.get(token).map(|st| {
                        (
                            st._mm_shape_broken_since_ms,
                            st._mm_shape_last_eval_ms,
                            st._mm_shape_strict_broken_since_ms,
                            st._mm_shape_strict_last_eval_ms,
                            st._organic_shape_last_ms,
                            st._organic_shape_last_eval_ms,
                        )
                    });
                    let saved_market = if want_market {
                        None
                    } else {
                        let mut guard = crate::lock_shared(&self.shared);
                        match guard.market_regime.as_mut() {
                            Some(m) => Some((m.snap_minute, m.snap.clone())),
                            None => None,
                        }
                    };
                    let full = match self.build_factor_map(token, now_ms) {
                        Some(f) => f,
                        None => {
                            if let Some((snap_minute, snap)) = saved_market {
                                let mut guard = crate::lock_shared(&self.shared);
                                if let Some(m) = guard.market_regime.as_mut() {
                                    m.snap_minute = snap_minute;
                                    m.snap = snap;
                                }
                            }
                            if let (Some(st), Some(saved)) =
                                (self.states.get_mut(token), saved_state)
                            {
                                st._mm_shape_broken_since_ms = saved.0;
                                st._mm_shape_last_eval_ms = saved.1;
                                st._mm_shape_strict_broken_since_ms = saved.2;
                                st._mm_shape_strict_last_eval_ms = saved.3;
                                if !want_organic {
                                    st._organic_shape_last_ms = saved.4;
                                    st._organic_shape_last_eval_ms = saved.5;
                                }
                            }
                            return Ok(None);
                        }
                    };
                    if let Some((snap_minute, snap)) = saved_market {
                        let mut guard = crate::lock_shared(&self.shared);
                        if let Some(m) = guard.market_regime.as_mut() {
                            m.snap_minute = snap_minute;
                            m.snap = snap;
                        }
                    }
                    if let (Some(st), Some(saved)) = (self.states.get_mut(token), saved_state) {
                        st._mm_shape_broken_since_ms = saved.0;
                        st._mm_shape_last_eval_ms = saved.1;
                        st._mm_shape_strict_broken_since_ms = saved.2;
                        st._mm_shape_strict_last_eval_ms = saved.3;
                        if !want_organic {
                            st._organic_shape_last_ms = saved.4;
                            st._organic_shape_last_eval_ms = saved.5;
                        }
                    }
                    let mut out = FactorMap::new();
                    for k in key_set.iter() {
                        if let Some(v) = full.get(k.as_str()) {
                            out.fields.insert(k.clone(), v.clone());
                        }
                    }
                    if want_organic {
                        for dep in crate::organic::ORGANIC_SHAPE_DEPENDENCY_KEYS {
                            if !out.fields.contains_key(dep) {
                                if let Some(v) = full.get(dep) {
                                    out.fields.insert(dep.to_string(), v.clone());
                                }
                            }
                        }
                    }
                    return Ok(Some(out));
                }
                Ok(self.build_factor_map_with_needed(token, now_ms, Some(&key_set)))
            }
        }
    }

    /// JS `getFactorKeys()`: probe empty state through full build (including
    /// preFilter skip side effect), then merge the explicit 23 gradual keys.
    pub fn get_factor_keys(&mut self, now_ms: TimeMs) -> IndexSet<String> {
        let FactorAggregator {
            fp,
            pre_filter,
            pre_filter_skipped,
            shared,
            lifetime_volumes,
            grad_funds_thresholds,
            ignore_launch_price_bnb,
            trend_detector,
            holder_trend_detector,
            ..
        } = self;
        let mut probe = TokenState::new("__FACTOR_KEY_PROBE__".to_string(), now_ms);
        let mut shared_guard = crate::lock_shared(shared);
        let factors = build_factor_map_inner(
            &mut probe,
            now_ms,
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
        merge_gradual_keys(factors.as_ref())
    }

    pub fn get_stats_json(&self) -> Value {
        self.stats.to_json(self.states.len())
    }

    /// Harness `getInstanceState` snapshot structure (encoded JSON).
    pub fn instance_snapshot_encoded(&self) -> Value {
        let mut out = Map::new();
        out.insert("stats".to_string(), self.get_stats_json());
        out.insert(
            "trackedTokens".to_string(),
            Value::Array(
                self.states
                    .keys()
                    .map(|k| Value::String(k.clone()))
                    .collect(),
            ),
        );
        out.insert(
            "preFilter".to_string(),
            match &self.pre_filter {
                None => Value::Null,
                Some(ranges) => Value::Array(
                    ranges
                        .iter()
                        .map(|r| {
                            let mut m = Map::new();
                            m.insert(
                                "minAgeMinutes".to_string(),
                                jsnum::encode_number(r.min_age_minutes),
                            );
                            m.insert(
                                "maxAgeMinutes".to_string(),
                                jsnum::encode_number(r.max_age_minutes),
                            );
                            Value::Object(m)
                        })
                        .collect(),
                ),
            },
        );
        out.insert(
            "preFilterSkipped".to_string(),
            Value::Number(self.pre_filter_skipped.into()),
        );
        let mut lv_map = Vec::new();
        for (k, v) in &self.lifetime_volumes {
            let mut obj = Map::new();
            obj.insert("buy".to_string(), jsnum::encode_number(v.buy));
            obj.insert("sell".to_string(), jsnum::encode_number(v.sell));
            lv_map.push(Value::Array(vec![
                Value::String(k.clone()),
                Value::Object(obj),
            ]));
        }
        out.insert(
            "lifetimeVolumes".to_string(),
            wrap_js_map(lv_map),
        );
        let mut chains = Vec::new();
        for (k, arr) in &self.traded_block_chains_by_token {
            chains.push(Value::Array(vec![
                Value::String(k.clone()),
                encode_traded_blocks(arr),
            ]));
        }
        out.insert(
            "tradedBlockChainsByToken".to_string(),
            wrap_js_map(chains),
        );
        let mut counts = Vec::new();
        for (k, v) in &self.traded_block_counts_by_token {
            counts.push(Value::Array(vec![
                Value::String(k.clone()),
                Value::Number((*v).into()),
            ]));
        }
        out.insert("tradedBlockCountsByToken".to_string(), wrap_js_map(counts));
        let mut gft = Vec::new();
        for (k, v) in &self.grad_funds_thresholds {
            let key = match k {
                Some(s) => Value::String(s.clone()),
                None => Value::Null,
            };
            gft.push(Value::Array(vec![key, jsnum::encode_number(*v)]));
        }
        out.insert("gradFundsThresholds".to_string(), Value::Array(gft));
        out.insert(
            "flapP0Cache".to_string(),
            match &self.flap_p0_cache {
                None => Value::Null,
                Some(map) => {
                    let entries = map
                        .iter()
                        .map(|(k, v)| {
                            Value::Array(vec![
                                Value::String(k.clone()),
                                jsnum::encode_number(*v),
                            ])
                        })
                        .collect();
                    wrap_js_map(entries)
                }
            },
        );
        out.insert(
            "bcRingEnabled".to_string(),
            Value::Bool(self.bc_ring_enabled),
        );
        out.insert(
            "substantialTickBnb".to_string(),
            match self.substantial_tick_bnb {
                Some(v) => jsnum::encode_number(v),
                None => Value::Null,
            },
        );
        out.insert(
            "maxTrackedTokens".to_string(),
            jsnum::encode_number(self.max_tracked_tokens),
        );
        Value::Object(out)
    }

    /// Harness `getTokenState` snapshot (encoded JSON object). Fields must be
    /// validated by the caller against the whitelist.
    pub fn snapshot_state_encoded(
        &self,
        token: &str,
        fields: Option<&[String]>,
    ) -> Option<Value> {
        let state = self.states.get(token)?;
        let field_names: Vec<String> = match fields {
            Some(fs) => fs.to_vec(),
            None => crate::encode::DEFAULT_STATE_FIELDS
                .iter()
                .map(|s| (*s).to_string())
                .collect(),
        };
        let mut out = Map::new();
        for f in field_names {
            if let Some(v) = encode_state_field(state, &f) {
                out.insert(f, v);
            } else if is_allowed_state_field(&f) {
                // Known whitelist field with no encoder: should not happen;
                // surface as null rather than silently missing.
                out.insert(f, Value::Null);
            }
        }
        Some(Value::Object(out))
    }

    /// Harness `patchTokenState` (whitelist-checked, JS `state[k] = v`).
    pub fn patch_state_encoded(
        &mut self,
        token: &str,
        fields: &[(String, Value)],
    ) -> Result<bool, String> {
        let state = match self.states.get_mut(token) {
            Some(s) => s,
            None => return Ok(false),
        };
        for (k, v) in fields {
            crate::encode::patch_state_field(state, k, v)?;
        }
        Ok(true)
    }

    pub fn prune_recent_ticks(&mut self, token: &str, now_ms: TimeMs) {
        if let Some(state) = self.states.get_mut(token) {
            state.prune_recent_ticks_at(now_ms);
        }
    }

    pub fn prune_rel_price_trend(&mut self, token: &str, now_ms: TimeMs) {
        if let Some(state) = self.states.get_mut(token) {
            crate::momentum::prune_rel_price_trend_at(state, now_ms);
        }
    }

    pub fn prune_activity_events(&mut self, token: &str, now_ms: TimeMs) {
        let fp = self.fp.clone();
        if let Some(state) = self.states.get_mut(token) {
            state.prune_activity_events_at(now_ms, &fp);
        }
    }

    pub fn prune_bundle_events(&mut self, token: &str, now_ms: TimeMs) {
        let fp = self.fp.clone();
        if let Some(state) = self.states.get_mut(token) {
            state.prune_bundle_events_at(now_ms, &fp);
        }
    }

    // ── T4c harness-facing helpers (direct JS method equivalents) ──

    fn factor_map_to_json(map: &indexmap::IndexMap<String, crate::types::FactorValue>) -> Value {
        let mut out = Map::new();
        for (k, v) in map {
            out.insert(k.clone(), crate::trend_cognition::factor_value_to_json(v));
        }
        Value::Object(out)
    }

    /// `getDetectors` op: both detector instances' raw JS config values.
    pub fn get_detectors_encoded(&self) -> Value {
        let mut out = Map::new();
        out.insert(
            "_trendDetector".to_string(),
            jsnum::encode_value(&self.trend_detector.to_js_value()),
        );
        out.insert(
            "_holderTrendDetector".to_string(),
            jsnum::encode_value(&self.holder_trend_detector.to_js_value()),
        );
        Value::Object(out)
    }

    /// `_flexFallLegFactors(state, now)` direct op.
    pub fn call_flex_fall_leg_factors_encoded(
        &self,
        token: &str,
        now_ms: TimeMs,
    ) -> Option<Value> {
        let state = self.states.get(token)?;
        let res = crate::trend_cognition::flex_fall_leg_factors(state, now_ms, &self.fp);
        Some(res.to_json())
    }

    /// `_trendCognitionFactors(state, now, neededKeys)` direct op.
    pub fn call_trend_cognition_factors_encoded(
        &self,
        token: &str,
        now_ms: TimeMs,
        needed: Option<&IndexSet<String>>,
    ) -> Option<Value> {
        let state = self.states.get(token)?;
        let res = crate::trend_cognition::trend_cognition_factors(state, now_ms, needed);
        Some(res.to_json())
    }

    /// `_holderHistoryFactors(state)` direct op (may rebuild deferred snapshots).
    pub fn call_holder_history_factors_encoded(
        &mut self,
        token: &str,
        needed: Option<&IndexSet<String>>,
    ) -> Option<Value> {
        let state = self.states.get_mut(token)?;
        let res = crate::holder_history::holder_history_factors(state, needed);
        Some(Self::factor_map_to_json(&res))
    }

    /// `_blockRiseLegFactors(state)` direct op.
    pub fn call_block_rise_leg_factors_encoded(&self, token: &str) -> Option<Value> {
        let state = self.states.get(token)?;
        Some(crate::trend_cognition::block_rise_leg_factors(state).to_json())
    }

    /// `_tradedBlockChgFactors(state)` direct op.
    pub fn call_traded_block_chg_factors_encoded(&self, token: &str) -> Option<Value> {
        let state = self.states.get(token)?;
        Some(crate::trend_cognition::traded_block_chg_factors(state).to_json())
    }

    /// `_holderTrendDetector`/`_trendDetector` direct method invocation JSON
    /// helper is done by tests through the public detector objects; expose
    /// `_rsi` as a static pure function through this crate.
    pub fn call_rsi(closes: &[f64], period: f64) -> Option<f64> {
        crate::rsi::rsi(closes, period)
    }
}

fn wrap_js_map(entries: Vec<Value>) -> Value {
    let mut m = Map::new();
    m.insert("$jsMap".to_string(), Value::Array(entries));
    Value::Object(m)
}

fn encode_traded_blocks(arr: &[TradedBlockPrice]) -> Value {
    Value::Array(
        arr.iter()
            .map(|e| {
                let mut m = Map::new();
                m.insert(
                    "blockNumber".to_string(),
                    match e.block_number {
                        Some(x) => Value::Number(x.into()),
                        None => Value::Null,
                    },
                );
                m.insert("ts".to_string(), jsnum::encode_number(e.ts));
                m.insert("price".to_string(), jsnum::encode_number(e.price));
                Value::Object(m)
            })
            .collect(),
    )
}
