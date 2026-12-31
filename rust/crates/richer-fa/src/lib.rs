//! richer-fa — M1-T4a core skeleton + basic factor keys (38 keys).
//!
//! Baseline: commit 093732b3 (`rust-migration-base-20261224`).
//! Spec: `docs/rust-migration/specs/richer-fa/M1-T4a-spec.md`.
//!
//! Dependencies: only `richer-core` (jsnum / launch_price) + serde/serde_json
//! + indexmap. Zero DB, zero network, no system clock reads.

pub mod activity;
pub mod block_tables;
pub mod block_window;
pub mod concentration;
pub mod cls_tracks;
pub mod config;
pub mod cur_block;
pub mod dip;
pub mod dump;
pub mod entry_small_sell;
pub mod encode;
pub mod epr;
pub mod factor_map;
pub mod famous;
pub mod flap_p0;
pub mod flow;
pub mod gaps;
pub mod holder_concentration;
pub mod holder_history;
pub mod injections;
pub mod keys;
pub mod holder_trend;
pub mod holder_trend_detector;
pub mod inflow;
pub mod launch;
pub mod lifecycle;
pub mod market;
pub mod mm_shape;
pub mod momentum;
pub mod organic;
pub mod post_peak;
pub mod price_back;
pub mod quiet_burst;
pub mod position;
pub mod prefilter;
pub mod process_tick;
pub mod rosters;
pub mod roundtrip;
pub mod rsi;
pub mod shared;
pub mod smart;
pub mod state;
pub mod subset;
pub mod swings;
pub mod tax_factors;
pub mod t4b_factors;
pub mod t4c_factors;
pub mod t4d_factors;
pub mod t4e_factors;
pub mod t4f_factors;
pub mod t4g_factors;
pub mod trend_cognition;
pub mod trend_detector;
pub mod types;
pub mod util;
pub mod wallet;
pub mod window_floor;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use indexmap::IndexMap;

pub use config::{FaConfig, FactorParams};
pub use holder_trend_detector::HolderTrendDetector;
pub use prefilter::AgeRange;
pub use shared::SharedFaState;
pub use state::TokenState;
pub use trend_detector::TrendDetector;
pub use types::{
    EventTick, FactorsUpdatedEvent, FactorMap, FactorValue, FaError, FaTick, FlapFitTick,
    LifetimeVolume, ProcessOptions, ProcessResult, Stats, TimeMs, TokenInfo, TradedBlockPrice,
    WashDir, GRADUAL_KEYS, T4A_KEYS, T4B_KEYS, T4C_KEYS, T4D_KEYS, T4E_KEYS, T4F_KEYS,
    T4F_KEY_HASH, T4G_KEYS, T4G_KEY_HASH, T4H_KEYS, T4H_KEY_HASH,
};
pub use shared::NarrativeFactorConfig;
pub use market::{MarketRec, MarketRegime, MarketSnapshot};
pub use mm_shape::{is_mm_shape_alive_loose, is_mm_shape_alive_strict};
pub use organic::{is_organic_shape_matched, ORGANIC_SHAPE_DEPENDENCY_KEYS};
pub use keys::{
    can_use_subset, ALL_FACTOR_KEYS_COUNT, ALL_FACTOR_KEYS_SHA256, ORGANIC_SHAPE_DEPENDENCY_KEYS_SHA256,
    SUBSET_FAST_KEYS, SUBSET_FAST_KEYS_SHA256, TRIGGER_CHEAP_KEYS, TRIGGER_CHEAP_KEYS_SHA256,
};
pub use post_peak::post_peak_liq_pct_of;
pub use tax_factors::{effective_fee_rate, fee_rates_from_snapshot, snapshot_from_tax_row, TAX_FACTOR_KEYS};

/// Logger sink for P0-cache warnings (JS `logger.warn`).
pub trait FaLogger {
    fn warn(&self, message: &str);
}

/// `FactorAggregator` instance (one per experiment/engine).
pub struct FactorAggregator {
    pub(crate) max_tracked_tokens: f64,
    pub(crate) fp: FactorParams,
    pub(crate) maintain_cls: bool,
    pub(crate) ignore_launch_price_bnb: bool,
    pub(crate) flap_p0_cache_path: Option<String>,
    pub(crate) flap_p0_cache: Option<IndexMap<String, f64>>,
    /// Optional speculative precomputed fit results keyed by
    /// `flap_p0_fingerprint_hex(first 35 fit ticks)`. Used only on an exact
    /// fingerprint match; misses fall through to the inline fit.
    pub(crate) flap_fit_seed: Option<HashMap<String, f64>>,
    pub(crate) states: IndexMap<String, TokenState>,
    pub(crate) traded_block_chains_by_token: IndexMap<String, Vec<TradedBlockPrice>>,
    pub(crate) traded_block_counts_by_token: IndexMap<String, i64>,
    pub(crate) lifetime_volumes: IndexMap<String, LifetimeVolume>,
    pub(crate) grad_funds_thresholds: IndexMap<Option<String>, f64>,
    pub(crate) pre_filter: Option<Vec<AgeRange>>,
    pub(crate) pre_filter_skipped: u64,
    pub(crate) substantial_tick_bnb: Option<f64>,
    pub(crate) bc_ring_enabled: bool,
    pub(crate) stats: Stats,
    pub(crate) shared: Arc<Mutex<SharedFaState>>,
    pub(crate) logger: Option<Box<dyn FaLogger>>,
    pub(crate) events: Vec<FactorsUpdatedEvent>,
    /// JS `this._trendDetector` (constructed with FA defaults §3.1).
    pub trend_detector: TrendDetector,
    /// JS `this._holderTrendDetector` (constructed with FA defaults §3.1).
    pub holder_trend_detector: HolderTrendDetector,
}

pub(crate) fn lock_shared(shared: &Arc<Mutex<SharedFaState>>) -> MutexGuard<'_, SharedFaState> {
    match shared.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    }
}

impl FactorAggregator {
    /// JS `new FourMemeFactorAggregator(config, logger)` with no logger sink.
    pub fn new(config: FaConfig, shared: Arc<Mutex<SharedFaState>>) -> Self {
        Self::with_logger(config, shared, None)
    }

    /// Constructor with an explicit logger sink (P0 cache warnings).
    pub fn with_logger(
        config: FaConfig,
        shared: Arc<Mutex<SharedFaState>>,
        logger: Option<Box<dyn FaLogger>>,
    ) -> Self {
        let fp = config.factor_params;
        let mut fa = Self {
            max_tracked_tokens: config.max_tracked_tokens,
            substantial_tick_bnb: None,
            fp,
            maintain_cls: config.maintain_classifier_tracks,
            ignore_launch_price_bnb: config.ignore_launch_price_bnb,
            flap_p0_cache_path: config.flap_p0_cache_path,
            flap_p0_cache: None,
            flap_fit_seed: None,
            states: IndexMap::new(),
            traded_block_chains_by_token: IndexMap::new(),
            traded_block_counts_by_token: IndexMap::new(),
            lifetime_volumes: IndexMap::new(),
            grad_funds_thresholds: IndexMap::new(),
            pre_filter: None,
            pre_filter_skipped: 0,
            bc_ring_enabled: false,
            stats: Stats::default(),
            shared,
            logger,
            events: Vec::new(),
            // FA constructor (JS L1557–1572) passes explicit defaults equal to
            // each detector's own default constructor config.
            trend_detector: TrendDetector::new(),
            holder_trend_detector: HolderTrendDetector::new(),
        };
        // Constructor's only setter call: setSubstantialTickBnb(_fp.substantialTickBnb).
        let v = fa.fp.substantial_tick_bnb;
        fa.set_substantial_tick_bnb(v);
        fa
    }

    pub fn new_simple(config: FaConfig, shared: Arc<Mutex<SharedFaState>>) -> Self {
        Self::new(config, shared)
    }

    pub fn shared_handle(&self) -> Arc<Mutex<SharedFaState>> {
        Arc::clone(&self.shared)
    }

    pub fn seed_flap_fit_cache(&mut self, entries: HashMap<String, f64>) {
        if !entries.is_empty() {
            self.flap_fit_seed = Some(entries);
        }
    }

    pub fn drain_events(&mut self) -> Vec<FactorsUpdatedEvent> {
        std::mem::take(&mut self.events)
    }

    pub fn factor_params(&self) -> &FactorParams {
        &self.fp
    }

    pub fn ignore_launch_price_bnb(&self) -> bool {
        self.ignore_launch_price_bnb
    }

    pub fn stats_ref(&self) -> &Stats {
        &self.stats
    }

    pub fn lifetime_volumes_ref(&self) -> &IndexMap<String, LifetimeVolume> {
        &self.lifetime_volumes
    }

    pub fn grad_funds_thresholds_ref(&self) -> &IndexMap<Option<String>, f64> {
        &self.grad_funds_thresholds
    }

    /// JS `setSubstantialTickBnb(v)`: `Number.isFinite(v) && v > 0 ? v : null`.
    /// Non-number callers (typed boundary) pass `NaN`.
    pub fn set_substantial_tick_bnb(&mut self, value: f64) {
        self.substantial_tick_bnb = if value.is_finite() && value > 0.0 {
            Some(value)
        } else {
            None
        };
    }

    pub fn set_burst_crew_ring_enabled(&mut self, value: bool) {
        self.bc_ring_enabled = value;
    }

    pub fn set_market_feed_enabled(shared: &Arc<Mutex<SharedFaState>>, on: bool) {
        lock_shared(shared).set_market_feed_enabled(on);
    }

    pub fn is_market_feed_enabled(&self) -> bool {
        lock_shared(&self.shared).market_feed_enabled
    }

    /// JS static `getMarketRegistrySize()` bound to this instance's shared module state.
    pub fn get_market_registry_size(&self) -> usize {
        let guard = lock_shared(&self.shared);
        market::registry_size(&guard)
    }

    /// JS `computeMarketSnapshot(now)` / `_getMarketSnapshot(now)` (memo side effect).
    pub fn compute_market_snapshot(&self, now: TimeMs) -> Option<MarketSnapshot> {
        let mut guard = lock_shared(&self.shared);
        market::get_market_snapshot(&mut guard, now, &self.fp)
    }

    pub fn set_fresh_wallet_profiles(&self, winrates: Option<Vec<(String, f64)>>) {
        lock_shared(&self.shared).set_fresh_wallet_profiles_values(winrates);
    }

    pub fn set_sybil_clusters_for_test(&self, wallets: Option<Vec<String>>) {
        lock_shared(&self.shared).set_sybil_clusters_for_test(wallets);
    }

    pub fn set_smart_bot_wallets_for_test(&self, wallets: Option<Vec<String>>) {
        lock_shared(&self.shared).set_smart_bot_wallets_for_test(wallets);
    }

    pub fn set_sniper_wallets_for_test(&self, wallets: Option<Vec<String>>) {
        lock_shared(&self.shared).set_sniper_wallets_for_test(wallets);
    }

    /// Production DB roster injection (`loadSmartBotWallets` success path).
    pub fn set_smart_bot_wallets(&self, wallets: Vec<String>) {
        lock_shared(&self.shared).set_smart_bot_wallets(wallets);
    }

    /// Production DB roster injection (`loadSniperWallets` success path).
    pub fn set_sniper_wallets(&self, wallets: Vec<String>) {
        lock_shared(&self.shared).set_sniper_wallets(wallets);
    }

    pub fn set_copy_wallets_for_test(&self, wallets: Option<Vec<String>>) {
        lock_shared(&self.shared).set_copy_wallets_for_test(wallets);
    }

    pub fn set_famous_copy_wallets_for_test(&self, wallets: Option<Vec<String>>) {
        lock_shared(&self.shared).set_famous_copy_wallets_for_test(wallets);
    }

    pub fn set_notorious_wallets_for_test(&self, wallets: Option<Vec<String>>) {
        lock_shared(&self.shared).set_notorious_wallets_for_test(wallets);
    }

    pub fn set_smart_money_wallets_for_test(&self, wallets: Option<Vec<String>>) {
        lock_shared(&self.shared).set_smart_money_wallets_for_test(wallets);
    }

    pub fn set_machine_wallets_for_test(&self, wallets: Option<Vec<String>>) {
        lock_shared(&self.shared).set_machine_wallets_for_test(wallets);
    }

    pub fn set_gmgn_profiled_wallets_for_test(&self, wallets: Option<Vec<String>>) {
        lock_shared(&self.shared).set_gmgn_profiled_wallets_for_test(wallets);
    }

    pub fn set_cheat_crew_wallets_for_test(&self, wallets: Option<Vec<String>>) {
        lock_shared(&self.shared).set_cheat_crew_wallets_for_test(wallets);
    }

    pub fn set_famous_behavior_groups_for_test(
        &self,
        groups: Option<Vec<(String, String)>>,
    ) -> Option<IndexMap<String, String>> {
        lock_shared(&self.shared).set_famous_behavior_groups_for_test(groups)
    }

    // ── T4d roster loader wrappers (shared Arcmutex module state) ──

    pub fn set_roster_dir(&self, dir: impl Into<String>) {
        lock_shared(&self.shared).set_roster_dir(dir);
    }

    pub fn set_roster_override(&self, file: &str, path: String) {
        lock_shared(&self.shared).set_roster_override(file, path);
    }

    pub fn clear_roster_overrides(&self) {
        lock_shared(&self.shared).clear_roster_overrides();
    }

    pub fn set_roster_stub(&self, file: &str, stub: crate::rosters::RosterStub) {
        lock_shared(&self.shared).set_roster_stub(file, stub);
    }

    pub fn clear_roster_stubs(&self) {
        lock_shared(&self.shared).clear_roster_stubs();
    }

    pub fn load_copy_wallet_roster(
        &self,
    ) -> Result<indexmap::IndexSet<String>, crate::rosters::RosterError> {
        crate::rosters::load_copy_wallet_roster(&mut lock_shared(&self.shared))
    }

    pub fn load_famous_copy_wallets(
        &self,
    ) -> Result<indexmap::IndexSet<String>, crate::rosters::RosterError> {
        crate::rosters::load_famous_copy_wallets(&mut lock_shared(&self.shared))
    }

    pub fn load_famous_behavior_groups(
        &self,
    ) -> Result<indexmap::IndexMap<String, String>, crate::rosters::RosterError> {
        crate::rosters::load_famous_behavior_groups(&mut lock_shared(&self.shared))
    }

    /// Production wrapper exposing out-of-roster behavior warnings (JS
    /// `_parseFamousBehaviorSection` logs each warn via `_logWarn`).
    pub fn load_famous_behavior_groups_with_warnings(
        &self,
    ) -> Result<crate::rosters::ParsedBehaviorSection, crate::rosters::RosterError> {
        crate::rosters::load_famous_behavior_groups_with_warnings(&mut lock_shared(&self.shared))
    }

    pub fn load_notorious_wallets(
        &self,
    ) -> Result<indexmap::IndexSet<String>, crate::rosters::RosterError> {
        crate::rosters::load_notorious_wallets(&mut lock_shared(&self.shared))
    }

    pub fn load_smart_money_wallets(
        &self,
    ) -> Result<indexmap::IndexSet<String>, crate::rosters::RosterError> {
        crate::rosters::load_smart_money_wallets(&mut lock_shared(&self.shared))
    }

    pub fn load_machine_wallets(
        &self,
    ) -> Result<indexmap::IndexSet<String>, crate::rosters::RosterError> {
        crate::rosters::load_machine_wallets(&mut lock_shared(&self.shared))
    }

    pub fn load_gmgn_profiled_wallets(
        &self,
    ) -> Result<indexmap::IndexSet<String>, crate::rosters::RosterError> {
        crate::rosters::load_gmgn_profiled_wallets(&mut lock_shared(&self.shared))
    }

    pub fn load_sybil_clusters(
        &self,
    ) -> Result<indexmap::IndexSet<String>, crate::rosters::RosterError> {
        crate::rosters::load_sybil_clusters(&mut lock_shared(&self.shared))
    }

    pub fn load_cheat_crew_wallets(
        &self,
    ) -> Result<indexmap::IndexSet<String>, crate::rosters::RosterError> {
        crate::rosters::load_cheat_crew_wallets(&mut lock_shared(&self.shared))
    }

    // ── T4d gmgnEntry override API (single owner; spec §1.4 #4) ──

    // ── token tax factors (Rust-only extension; SharedFaState channel) ──

    pub fn set_token_tax_factors(&self, token: Option<&str>, snapshot: serde_json::Value) -> bool {
        lock_shared(&self.shared).set_token_tax_factors(token.unwrap_or(""), snapshot)
    }

    pub fn get_token_tax_factors(&self, token: Option<&str>) -> Option<serde_json::Value> {
        lock_shared(&self.shared)
            .get_token_tax_factors(token.unwrap_or(""))
            .cloned()
    }

    pub fn clear_token_tax_factors(&self, token: Option<&str>) -> bool {
        lock_shared(&self.shared).clear_token_tax_factors(token.unwrap_or(""))
    }

    pub fn set_gmgn_entry_factors(&self, token: Option<&str>, snapshot: serde_json::Value) -> bool {
        lock_shared(&self.shared).set_gmgn_entry_factors(token, snapshot)
    }

    pub fn get_gmgn_entry_factors(&self, token: Option<&str>) -> Option<serde_json::Value> {
        lock_shared(&self.shared).get_gmgn_entry_factors(token)
    }

    pub fn clear_gmgn_entry_factors(&self, token: Option<&str>) -> bool {
        lock_shared(&self.shared).clear_gmgn_entry_factors(token)
    }

    // ── T4h snapshot channel static-style API (4 channels × 3) ──

    pub fn set_narrative_factors(&self, token: Option<&str>, snapshot: serde_json::Value) -> bool {
        lock_shared(&self.shared).set_narrative_factors(token.unwrap_or(""), snapshot)
    }

    pub fn get_narrative_factors(&self, token: Option<&str>) -> Option<serde_json::Value> {
        lock_shared(&self.shared).get_narrative_factors(token.unwrap_or("")).cloned()
    }

    pub fn clear_narrative_factors(&self, token: Option<&str>) -> bool {
        lock_shared(&self.shared).clear_narrative_factors(token.unwrap_or(""))
    }

    pub fn set_account_health_factors(
        &self,
        token: Option<&str>,
        snapshot: serde_json::Value,
    ) -> bool {
        lock_shared(&self.shared).set_account_health_factors(token.unwrap_or(""), snapshot)
    }

    pub fn get_account_health_factors(&self, token: Option<&str>) -> Option<serde_json::Value> {
        lock_shared(&self.shared)
            .get_account_health_factors(token.unwrap_or(""))
            .cloned()
    }

    pub fn clear_account_health_factors(&self, token: Option<&str>) -> bool {
        lock_shared(&self.shared).clear_account_health_factors(token.unwrap_or(""))
    }

    pub fn set_cheat_factors(&self, token: Option<&str>, snapshot: serde_json::Value) -> bool {
        lock_shared(&self.shared).set_cheat_factors(token.unwrap_or(""), snapshot)
    }

    pub fn get_cheat_factors(&self, token: Option<&str>) -> Option<serde_json::Value> {
        lock_shared(&self.shared).get_cheat_factors(token.unwrap_or("")).cloned()
    }

    pub fn clear_cheat_factors(&self, token: Option<&str>) -> bool {
        lock_shared(&self.shared).clear_cheat_factors(token.unwrap_or(""))
    }

    pub fn set_factor_pre_buy_factors(
        &self,
        token: Option<&str>,
        snapshot: serde_json::Value,
    ) -> bool {
        lock_shared(&self.shared).set_factor_pre_buy_factors(token.unwrap_or(""), snapshot)
    }

    pub fn get_factor_pre_buy_factors(&self, token: Option<&str>) -> Option<serde_json::Value> {
        lock_shared(&self.shared)
            .get_factor_pre_buy_factors(token.unwrap_or(""))
            .cloned()
    }

    pub fn clear_factor_pre_buy_factors(&self, token: Option<&str>) -> bool {
        lock_shared(&self.shared).clear_factor_pre_buy_factors(token.unwrap_or(""))
    }

    pub fn set_narrative_factor_config(&self, cfg: &serde_json::Value) {
        lock_shared(&self.shared).set_narrative_factor_config(cfg);
    }

    pub fn narrative_factor_config(&self) -> NarrativeFactorConfig {
        lock_shared(&self.shared).narrative_factor_config().clone()
    }

    pub fn narrative_factor_defaults(&self) -> NarrativeFactorConfig {
        SharedFaState::narrative_factor_defaults()
    }

    /// JS static `markCheatGateEvaluated(tokenAddress, vsLaunchPct)` bound to
    /// this instance's module-level shared anchor map.
    pub fn mark_cheat_gate_evaluated(
        &self,
        token_address: Option<&str>,
        vs_launch_pct: f64,
    ) -> bool {
        lock_shared(&self.shared).mark_cheat_gate_evaluated(token_address, vs_launch_pct)
    }

    /// JS static `getCheatGatePriceAnchor(tokenAddress)`.
    pub fn get_cheat_gate_price_anchor(
        &self,
        token_address: Option<&str>,
    ) -> Option<crate::types::CheatGatePriceAnchor> {
        lock_shared(&self.shared)
            .get_cheat_gate_price_anchor(token_address)
            .cloned()
    }

    /// JS static `clearCheatGatePriceAnchor(tokenAddress)`.
    pub fn clear_cheat_gate_price_anchor(&self, token_address: Option<&str>) -> bool {
        lock_shared(&self.shared).clear_cheat_gate_price_anchor(token_address)
    }
}
