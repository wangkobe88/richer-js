//! Module-level (process-wide) state shared across FactorAggregator instances.
//! JS keeps fresh profiles, market feed, roster snapshots and override maps as
//! module globals; Rust models them explicitly via `SharedFaState`.

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;

/// Minimal placeholder for the market-regime singleton (T4g fills fields).
#[derive(Debug, Clone, Default)]
pub struct MarketRegimePlaceholder {
    pub snap_minute: Option<Value>,
    pub snap: Option<Value>,
}

#[derive(Debug, Clone, Default)]
pub struct SharedFaState {
    // ── fresh wallet profiles ──
    pub fresh_wallet_winrates: IndexMap<String, f64>,
    pub fresh_profiles_injected: bool,

    // ── market feed singleton ──
    pub market_feed_enabled: bool,
    pub market_regime: Option<MarketRegimePlaceholder>,

    // ── 11 roster slots (9 file loaders + 2 DB loaders) ──
    pub smart_bot_wallets: Option<IndexSet<String>>,
    pub smart_bot_load_promise: Option<Value>,
    pub sniper_wallets: Option<IndexSet<String>>,
    pub sniper_load_promise: Option<Value>,
    pub copy_wallets: Option<IndexSet<String>>,
    pub copy_load_promise: Option<Value>,
    pub gmgn_profiled_wallets: Option<IndexSet<String>>,
    pub gmgn_profiled_load_promise: Option<Value>,
    pub famous_copy_wallets: Option<IndexSet<String>>,
    pub famous_copy_load_promise: Option<Value>,
    pub notorious_wallets: Option<IndexSet<String>>,
    pub notorious_load_promise: Option<Value>,
    pub smart_money_wallets: Option<IndexSet<String>>,
    pub smart_money_load_promise: Option<Value>,
    pub famous_behavior_groups: Option<IndexMap<String, String>>,
    pub famous_behavior_load_promise: Option<Value>,
    pub machine_wallets: Option<IndexSet<String>>,
    pub machine_wallets_load_promise: Option<Value>,
    pub sybil_cluster_wallets: Option<IndexSet<String>>,
    pub sybil_cluster_load_promise: Option<Value>,
    pub cheat_crew_wallets: Option<IndexSet<String>>,
    pub cheat_crew_load_promise: Option<Value>,

    // ── injection override projections (T4h) ──
    pub narrative_factor_overrides: Option<IndexMap<String, Value>>,
    pub narrative_factor_config: NarrativeFactorConfig,
    pub account_health_overrides: Option<IndexMap<String, Value>>,
    pub gmgn_entry_overrides: Option<IndexMap<String, Value>>,
    pub cheat_factor_overrides: Option<IndexMap<String, Value>>,
    pub cheat_gate_price_anchor: Option<IndexMap<String, Value>>,
    pub factor_pre_buy_overrides: Option<IndexMap<String, Value>>,
}

#[derive(Debug, Clone)]
pub struct NarrativeFactorConfig {
    pub interval_ms: f64,
    pub max_analyses: f64,
    pub no_corpus_interval_ms: f64,
    pub no_corpus_max_analyses: f64,
}

impl Default for NarrativeFactorConfig {
    fn default() -> Self {
        Self {
            interval_ms: 10000.0,
            max_analyses: 3.0,
            no_corpus_interval_ms: 10000.0,
            no_corpus_max_analyses: 10.0,
        }
    }
}

impl SharedFaState {
    pub fn reset_for_test(&mut self) {
        *self = Self::default();
    }

    /// JS `setFreshWalletProfiles(winrates)`:
    /// clears, lowercases keys, `Number(w) || 0`, then unconditionally marks
    /// profiles as injected (even when null/empty).
    pub fn set_fresh_wallet_profiles_values(&mut self, winrates: Option<Vec<(String, f64)>>) {
        self.fresh_wallet_winrates.clear();
        if let Some(entries) = winrates {
            for (addr, w) in entries {
                let v = if w != 0.0 && !w.is_nan() { w } else { 0.0 };
                self.fresh_wallet_winrates
                    .insert(addr.to_lowercase(), v);
            }
        }
        self.fresh_profiles_injected = true;
    }

    /// JS `_isFreshWallet(w)`: raw wallet string (no lowercase) lookup against
    /// the lowercase-keyed map. Empty wallet returns false.
    pub fn is_fresh_wallet(&self, w: &str) -> bool {
        if !self.fresh_profiles_injected || w.is_empty() {
            return false;
        }
        match self.fresh_wallet_winrates.get(w) {
            None => true,
            Some(v) => *v == 0.0,
        }
    }

    pub fn set_market_feed_enabled(&mut self, on: bool) {
        self.market_feed_enabled = on;
        if on && self.market_regime.is_none() {
            self.market_regime = Some(MarketRegimePlaceholder::default());
        }
        if !on {
            self.market_regime = None;
        }
    }

    pub fn set_smart_bot_wallets_for_test(&mut self, wallets: Option<Vec<String>>) {
        self.smart_bot_wallets = wallets.map(|v| v.into_iter().collect());
    }

    pub fn set_sniper_wallets_for_test(&mut self, wallets: Option<Vec<String>>) {
        self.sniper_wallets = wallets.map(|v| v.into_iter().collect());
    }

    fn lowercase_set(wallets: Option<Vec<String>>) -> Option<IndexSet<String>> {
        wallets.map(|v| v.into_iter().map(|s| s.to_lowercase()).collect())
    }

    pub fn set_copy_wallets_for_test(&mut self, wallets: Option<Vec<String>>) {
        self.copy_wallets = Self::lowercase_set(wallets);
    }

    pub fn set_famous_copy_wallets_for_test(&mut self, wallets: Option<Vec<String>>) {
        self.famous_copy_wallets = Self::lowercase_set(wallets);
    }

    pub fn set_notorious_wallets_for_test(&mut self, wallets: Option<Vec<String>>) {
        self.notorious_wallets = Self::lowercase_set(wallets);
    }

    pub fn set_smart_money_wallets_for_test(&mut self, wallets: Option<Vec<String>>) {
        self.smart_money_wallets = Self::lowercase_set(wallets);
    }

    pub fn set_machine_wallets_for_test(&mut self, wallets: Option<Vec<String>>) {
        self.machine_wallets = Self::lowercase_set(wallets);
    }

    pub fn set_gmgn_profiled_wallets_for_test(&mut self, wallets: Option<Vec<String>>) {
        self.gmgn_profiled_wallets = Self::lowercase_set(wallets);
    }

    pub fn set_cheat_crew_wallets_for_test(&mut self, wallets: Option<Vec<String>>) {
        self.cheat_crew_wallets = Self::lowercase_set(wallets);
    }

    pub fn set_sybil_clusters_for_test(&mut self, wallets: Option<Vec<String>>) {
        self.sybil_cluster_wallets = Self::lowercase_set(wallets);
    }

    /// JS `setFamousBehaviorGroupsForTest(x)`: null clears; map lowercases keys;
    /// returns current value (JS void/undefined fixture encoding is separate).
    pub fn set_famous_behavior_groups_for_test(
        &mut self,
        groups: Option<Vec<(String, String)>>,
    ) -> Option<IndexMap<String, String>> {
        match groups {
            None => {
                self.famous_behavior_groups = None;
                None
            }
            Some(entries) => {
                let mut map = IndexMap::new();
                for (addr, group) in entries {
                    map.insert(addr.to_lowercase(), group);
                }
                self.famous_behavior_groups = Some(map.clone());
                Some(map)
            }
        }
    }
}
