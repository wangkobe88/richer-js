//! Module-level (process-wide) state shared across FactorAggregator instances.
//! JS keeps fresh profiles, market feed, roster snapshots and override maps as
//! module globals; Rust models them explicitly via `SharedFaState`.

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;

use crate::market::MarketRegime;
use crate::rosters::{RosterLoader, RosterStub};
use crate::types::CheatGatePriceAnchor;

#[derive(Debug, Clone, Default)]
pub struct SharedFaState {
    // ── roster loader injection (zero DB/network; dir/overrides/stubs) ──
    pub roster_loader: RosterLoader,

    // ── fresh wallet profiles ──
    pub fresh_wallet_winrates: IndexMap<String, f64>,
    pub fresh_profiles_injected: bool,

    // ── market feed singleton ──
    pub market_feed_enabled: bool,
    pub market_regime: Option<MarketRegime>,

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
    pub cheat_gate_price_anchor: Option<IndexMap<String, CheatGatePriceAnchor>>,
    pub factor_pre_buy_overrides: Option<IndexMap<String, Value>>,
    /// 代币税率因子 snapshot（`richer_fa::tax_factors::snapshot_from_tax_row`）。
    pub token_tax_overrides: Option<IndexMap<String, Value>>,
}

#[derive(Debug, Clone, PartialEq)]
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

impl NarrativeFactorConfig {
    /// JS `{ ..._NARRATIVE_FACTOR_DEFAULTS }` shallow copy (key order preserved).
    pub fn to_value(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert(
            "intervalMs".to_string(),
            richer_core::jsnum::encode_number(self.interval_ms),
        );
        m.insert(
            "maxAnalyses".to_string(),
            richer_core::jsnum::encode_number(self.max_analyses),
        );
        m.insert(
            "noCorpusIntervalMs".to_string(),
            richer_core::jsnum::encode_number(self.no_corpus_interval_ms),
        );
        m.insert(
            "noCorpusMaxAnalyses".to_string(),
            richer_core::jsnum::encode_number(self.no_corpus_max_analyses),
        );
        Value::Object(m)
    }
}

/// JS `map && map.get(token) || null` over a lazily-created override map.
fn snapshot_lookup<'a>(
    map: &'a Option<IndexMap<String, Value>>,
    token_address: &str,
) -> Option<&'a Value> {
    let map = map.as_ref()?;
    let val = map.get(token_address)?;
    if crate::util::value_truthy(val) {
        Some(val)
    } else {
        None
    }
}

fn snapshot_set(
    map: &mut Option<IndexMap<String, Value>>,
    token_address: &str,
    snapshot: Value,
) -> bool {
    if token_address.is_empty() {
        return false;
    }
    map.get_or_insert_with(IndexMap::new)
        .insert(token_address.to_string(), snapshot);
    true
}

fn snapshot_clear(
    map: &mut Option<IndexMap<String, Value>>,
    token_address: &str,
) -> bool {
    match map.as_mut() {
        None => false,
        Some(m) => m.shift_remove(token_address).is_some(),
    }
}

impl SharedFaState {
    pub fn reset_for_test(&mut self) {
        *self = Self::default();
    }

    pub fn set_roster_dir(&mut self, dir: impl Into<String>) {
        self.roster_loader.dir = dir.into();
    }

    pub fn set_roster_override(&mut self, file: &str, path: String) {
        self.roster_loader
            .overrides
            .insert(file.to_string(), path);
    }

    pub fn clear_roster_overrides(&mut self) {
        self.roster_loader.overrides.clear();
    }

    pub fn set_roster_stub(&mut self, file: &str, stub: RosterStub) {
        self.roster_loader.stubs.insert(file.to_string(), stub);
    }

    pub fn clear_roster_stubs(&mut self) {
        self.roster_loader.stubs.clear();
    }

    /// JS `setGmgnEntryFactors(tokenAddress, snapshot)`: truthy token required;
    /// whole-package replacement; returns true when written.
    pub fn set_gmgn_entry_factors(&mut self, token_address: Option<&str>, snapshot: Value) -> bool {
        let token = match token_address {
            Some(t) if !t.is_empty() => t,
            _ => return false,
        };
        self.gmgn_entry_overrides
            .get_or_insert_with(IndexMap::new)
            .insert(token.to_string(), snapshot);
        true
    }

    /// JS `getGmgnEntryFactors(tokenAddress)`: truthy snapshot or null.
    pub fn get_gmgn_entry_factors(&self, token_address: Option<&str>) -> Option<Value> {
        let token = token_address.unwrap_or("");
        let map = self.gmgn_entry_overrides.as_ref()?;
        let val = map.get(token)?;
        if crate::util::value_truthy(val) {
            Some(val.clone())
        } else {
            None
        }
    }

    /// JS `clearGmgnEntryFactors(tokenAddress)`.
    pub fn clear_gmgn_entry_factors(&mut self, token_address: Option<&str>) -> bool {
        let token = token_address.unwrap_or("");
        match self.gmgn_entry_overrides.as_mut() {
            None => false,
            Some(map) => map.shift_remove(token).is_some(),
        }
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
            self.market_regime = Some(MarketRegime::new());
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

    /// Production DB-loader input (`loadSmartBotWallets`): raw addresses kept
    /// as returned by the `wallets` table (same case semantics as JS).
    pub fn set_smart_bot_wallets(&mut self, wallets: Vec<String>) {
        self.smart_bot_wallets = Some(wallets.into_iter().collect());
    }

    /// Production DB-loader input (`loadSniperWallets`): raw addresses.
    pub fn set_sniper_wallets(&mut self, wallets: Vec<String>) {
        self.sniper_wallets = Some(wallets.into_iter().collect());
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

    // ── T4h snapshot channels (4 channels × set/get/clear) ──

    pub fn set_token_tax_factors(&mut self, token_address: &str, snapshot: Value) -> bool {
        snapshot_set(&mut self.token_tax_overrides, token_address, snapshot)
    }

    pub fn get_token_tax_factors(&self, token_address: &str) -> Option<&Value> {
        snapshot_lookup(&self.token_tax_overrides, token_address)
    }

    pub fn clear_token_tax_factors(&mut self, token_address: &str) -> bool {
        snapshot_clear(&mut self.token_tax_overrides, token_address)
    }

    pub fn set_narrative_factors(&mut self, token_address: &str, snapshot: Value) -> bool {
        snapshot_set(&mut self.narrative_factor_overrides, token_address, snapshot)
    }

    pub fn get_narrative_factors(&self, token_address: &str) -> Option<&Value> {
        snapshot_lookup(&self.narrative_factor_overrides, token_address)
    }

    pub fn clear_narrative_factors(&mut self, token_address: &str) -> bool {
        snapshot_clear(&mut self.narrative_factor_overrides, token_address)
    }

    pub fn set_account_health_factors(&mut self, token_address: &str, snapshot: Value) -> bool {
        snapshot_set(&mut self.account_health_overrides, token_address, snapshot)
    }

    pub fn get_account_health_factors(&self, token_address: &str) -> Option<&Value> {
        snapshot_lookup(&self.account_health_overrides, token_address)
    }

    pub fn clear_account_health_factors(&mut self, token_address: &str) -> bool {
        snapshot_clear(&mut self.account_health_overrides, token_address)
    }

    pub fn set_cheat_factors(&mut self, token_address: &str, snapshot: Value) -> bool {
        snapshot_set(&mut self.cheat_factor_overrides, token_address, snapshot)
    }

    pub fn get_cheat_factors(&self, token_address: &str) -> Option<&Value> {
        snapshot_lookup(&self.cheat_factor_overrides, token_address)
    }

    pub fn clear_cheat_factors(&mut self, token_address: &str) -> bool {
        snapshot_clear(&mut self.cheat_factor_overrides, token_address)
    }

    pub fn set_factor_pre_buy_factors(&mut self, token_address: &str, snapshot: Value) -> bool {
        snapshot_set(&mut self.factor_pre_buy_overrides, token_address, snapshot)
    }

    pub fn get_factor_pre_buy_factors(&self, token_address: &str) -> Option<&Value> {
        snapshot_lookup(&self.factor_pre_buy_overrides, token_address)
    }

    pub fn clear_factor_pre_buy_factors(&mut self, token_address: &str) -> bool {
        snapshot_clear(&mut self.factor_pre_buy_overrides, token_address)
    }

    /// JS static `setNarrativeFactorConfig(cfg)`: falsy cfg -> no-op; each of
    /// the four keys is validated independently (partial update).
    pub fn set_narrative_factor_config(&mut self, cfg: &Value) {
        if !crate::util::value_truthy(cfg) {
            return;
        }
        let obj = match cfg {
            Value::Object(m) => m,
            _ => return,
        };
        if let Some(x) =
            crate::util::value_strict_number_opt(obj.get("intervalMs"))
        {
            if x == f64::INFINITY || x > 0.0 {
                self.narrative_factor_config.interval_ms = x;
            }
        }
        if let Some(x) =
            crate::util::value_strict_number_opt(obj.get("maxAnalyses"))
        {
            if x.is_finite() && x.fract() == 0.0 && x >= 0.0 {
                self.narrative_factor_config.max_analyses = x;
            }
        }
        if let Some(x) =
            crate::util::value_strict_number_opt(obj.get("noCorpusIntervalMs"))
        {
            if x == f64::INFINITY || x > 0.0 {
                self.narrative_factor_config.no_corpus_interval_ms = x;
            }
        }
        if let Some(x) =
            crate::util::value_strict_number_opt(obj.get("noCorpusMaxAnalyses"))
        {
            if x.is_finite() && x.fract() == 0.0 && x >= 0.0 {
                self.narrative_factor_config.no_corpus_max_analyses = x;
            }
        }
    }

    pub fn narrative_factor_config(&self) -> &NarrativeFactorConfig {
        &self.narrative_factor_config
    }

    /// JS static `getNarrativeFactorDefaults()`: fresh copy of the constants.
    pub fn narrative_factor_defaults() -> NarrativeFactorConfig {
        NarrativeFactorConfig::default()
    }

    /// JS `FourMemeFactorAggregator.markCheatGateEvaluated(tokenAddress, vsLaunchPct)`.
    pub fn mark_cheat_gate_evaluated(
        &mut self,
        token_address: Option<&str>,
        vs_launch_pct: f64,
    ) -> bool {
        let token = match token_address {
            Some(t) if !t.is_empty() => t,
            _ => return false,
        };
        let min_vs_launch = if vs_launch_pct.is_finite() {
            Some(vs_launch_pct)
        } else {
            None
        };
        let map = self
            .cheat_gate_price_anchor
            .get_or_insert_with(IndexMap::new);
        map.insert(
            token.to_lowercase(),
            CheatGatePriceAnchor { min_vs_launch },
        );
        true
    }

    /// JS `getCheatGatePriceAnchor(tokenAddress)`: lowercase lookup; `None`
    /// when the anchor map or key is absent.
    pub fn get_cheat_gate_price_anchor(
        &self,
        token_address: Option<&str>,
    ) -> Option<&CheatGatePriceAnchor> {
        let key = token_address.unwrap_or("").to_lowercase();
        self.cheat_gate_price_anchor.as_ref()?.get(&key)
    }

    /// JS `clearCheatGatePriceAnchor(tokenAddress)`.
    pub fn clear_cheat_gate_price_anchor(&mut self, token_address: Option<&str>) -> bool {
        let key = token_address.unwrap_or("").to_lowercase();
        match self.cheat_gate_price_anchor.as_mut() {
            None => false,
            Some(map) => map.shift_remove(&key).is_some(),
        }
    }
}
