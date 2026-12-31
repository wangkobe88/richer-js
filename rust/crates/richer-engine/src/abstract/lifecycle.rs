//! Engine lifecycle, injected ports and shared runtime state
//! (abstract-engine-mechanisms.md §2, §5.3, §5.6, §11).
//!
//! M5-T2/T3/T4/T5/T6 live here as one `AbstractEngine` state machine whose
//! methods are split across `abstract/{signals,buy_path,fp_retry,sell_path,
//! scans,intervals,virtual,recover,external}.rs`. Every external effect goes
//! through an injected port (`EnginePorts`); this crate never touches the wall
//! clock, the network, the filesystem or the DB directly.

use std::collections::{HashMap, HashSet};

use indexmap::{IndexMap, IndexSet};
use richer_core::buy_signal_throttle::BuySignalThrottle;
use richer_core::decimal::Decimal;
use richer_core::fa_shared_constants::{BurstCooldownConfig, BURST_COOLDOWN_DEFAULTS};
use std::cell::RefCell;
use std::rc::Rc;

use richer_core::sell_confirm_debouncer::{DebounceMode, SellConfirmDebouncer};
use richer_core::tick_debouncer::TickDebouncer;
use richer_core::timer::{TimerHandle, TimerKind, TimerScheduler};
use richer_fa::types::{BuyState, FactorMap, FactorValue, FactorsUpdatedEvent};
use richer_fa::FactorAggregator;
use richer_strategy::condition_evaluator::ConditionEvaluator;
use richer_strategy::js_value::FactorResults;
use richer_strategy::strategy::value::JsVal;
use richer_strategy::strategy::{
    get_available_factor_ids_from, NormalizedPremise, OrderedMap, PremiseLegIds,
    ResolvedStrategyPack, StrategyEngine,
};
use richer_strategy::strategy::token_lifecycle::{
    compile_token_lifecycle_config, validate_token_type_refs_against, LifecycleSegmentBuilder,
    TokenLifecycleConfig, TokenLifecycleTracker,
};
use richer_strategy::FactorKeySet;
use crate::r#abstract::strategy_pack::{
    assemble_buy_legs, assemble_sell_legs, build_strategy_config, resolve_strategy_pack_with_gate0,
};
use serde_json::{Map, Value};

use crate::config::{
    apply_ws_config, experiment_platforms, merged_ws_config, parse_card_config,
    parse_external_market_config, parse_initial_balance, parse_stop_loss_config,
    parse_trade_amount, retired_sell_debounce_keys, BuyAmountConfig, ExternalMarketConfig,
    StopLossConfig, WsEngineConfig,
};
use crate::entities::{Experiment, RoundSummary};
use crate::ledger::PortfolioManager;
use crate::r#abstract::gate_orchestrator::{GateServices, GateServicesFactory};
use crate::r#abstract::live::adapters::prod::GateModuleFlags;
use crate::r#abstract::hard_exit::{is_stall_sell_leg, HardExitView};
use crate::r#abstract::premise::{PremiseEvaluator, PremiseState};
use crate::r#abstract::sell_gate_wrapper::SellGateWrapper;
use crate::r#abstract::signals::SignalPipeline;
use crate::r#abstract::status::{
    build_experiment_status_patch, build_portfolio_snapshot_row, event_recording_config,
    stats_check_due, EventRecordingConfig,
};
use crate::r#abstract::strategy_pack::{Gate0ConfigInput, UnifiedV2Mode};
use crate::support::observation::{
    observation_enabled, observation_enabled_log, observation_init_error_log, ObservationConfig,
    ObservationSignalService,
};
use crate::token_pool::{PoolToken, TokenPool, TokenPoolConfig};
use crate::traits::*;

// ───────────────────────────── errors / enums ─────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineError(pub String);

impl EngineError {
    pub fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }
    pub fn message(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Display for EngineError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for EngineError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EngineMode {
    Virtual,
    Live,
}

impl EngineMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            EngineMode::Virtual => "virtual",
            EngineMode::Live => "live",
        }
    }
    pub fn is_live(&self) -> bool {
        matches!(self, EngineMode::Live)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EngineStatus {
    Initializing,
    Running,
    Stopped,
    Completed,
    Error,
    WssDown,
}

impl EngineStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            EngineStatus::Initializing => "initializing",
            EngineStatus::Running => "running",
            EngineStatus::Stopped => "stopped",
            EngineStatus::Completed => "completed",
            EngineStatus::Error => "error",
            EngineStatus::WssDown => "wss_down",
        }
    }
}

// ───────────────────────────── FA engine port ─────────────────────────────

/// Minimal read view of FA `TokenState` used by scans/guards.
#[derive(Debug, Clone, PartialEq)]
pub struct FaTokenSnapshot {
    pub last_tick_at: Option<f64>,
    pub last_substantial_tick_at: Option<f64>,
    pub graduated: bool,
    pub last_funds_bnb: f64,
    pub current_price_bnb: f64,
    pub platform: Option<String>,
    pub symbol: Option<String>,
    pub total_supply: f64,
    pub creator_address: Option<String>,
    pub quote_token: Option<String>,
    pub tick_count: i64,
}

/// TPA gate inputs read from raw FA token state (`_walletNetTokens` /
/// `_walletRoutedBuyBnb` / total buy-sell token). Production impls fill this;
/// scripted test fakes default to `None`.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct FaWalletState {
    pub total_buy_tokens: f64,
    pub total_sell_tokens: f64,
    pub wallet_net_tokens: Vec<(String, f64)>,
    pub wallet_routed_buy_bnb: Vec<(String, f64)>,
}

/// Engine-facing FA surface. Production impl wraps `rich_fa::FactorAggregator`
/// (below); tests inject a deterministic scripted FA.
pub trait EngineFa: PremiseState + HardExitView {
    fn build_factor_map(&mut self, token: &str, now_ms: f64) -> Option<FactorMap>;
    fn register_token(&mut self, token: &str, info: &richer_fa::types::TokenInfo, now_ms: f64);
    fn token_snapshot(&self, token: &str) -> Option<FaTokenSnapshot>;
    /// TPA gate FA-state extension (default `None` for scripted fakes).
    fn wallet_state(&self, _token: &str) -> Option<FaWalletState> {
        None
    }
    fn mark_buy_fire(&mut self, token: &str, fire_price_bnb: f64);
    fn clear_buy_fire(&mut self, token: &str);
    fn set_buy_state(&mut self, token: &str, buy_state: &BuyState, now_ms: f64);
    fn clear_buy_state(&mut self, token: &str, position_key: &str);
    fn mark_bought_by_point_type(&mut self, token: &str, point_type: Option<&str>);
    fn mark_entry_activity(&mut self, token: &str, as_of_ms: f64);
    fn mark_entry_weak_zhuang(&mut self, token: &str, is_weak: bool);
    fn mark_rebought(&mut self, token: &str);
    fn mark_last_exit_kind(&mut self, token: &str, kind: &str, at_ms: Option<f64>);
    fn mark_last_exit_weak_zhuang(&mut self, token: &str, hit: bool);
    fn arm_burst_cooldown(&mut self, token: &str, t0_ms: f64, own_wallets: &[String]) -> bool;
    fn burst_cooldown_view(
        &self,
        token: &str,
        cfg: Option<&BurstCooldownConfig>,
    ) -> Option<richer_core::fa_pure_monitors::BurstCooldownView>;
    fn clear_burst_cooldown(&mut self, token: &str);
    fn note_graduation(
        &mut self,
        token: Option<&str>,
        funds_bnb: Option<f64>,
        quote_token: Option<&str>,
    );
    fn prune_stale_tokens(
        &mut self,
        max_age_ms: f64,
        held: &IndexSet<String>,
        now_ms: f64,
    ) -> i64;
    fn set_burst_crew_ring_enabled(&mut self, on: bool);
    fn compute_market_snapshot(&self, now_ms: f64) -> Option<richer_fa::market::MarketSnapshot>;
    fn set_factor_pre_buy_factors(&mut self, token: &str, projection: &Value) -> bool;
    /// 代币税率因子 snapshot（`token_tax_profiles` 行派生；默认 no-op）。
    fn set_token_tax_factors(&mut self, token: &str, snapshot: &Value) -> bool {
        let _ = (token, snapshot);
        false
    }
    /// 取该票税率因子 snapshot（虚拟引擎扣费使用；缺省 None）。
    fn get_token_tax_factors(&self, _token: &str) -> Option<Value> {
        None
    }
    fn get_factor_keys(&mut self, now_ms: f64) -> Vec<String>;
    fn set_pre_filter(&mut self, ranges: Option<Vec<richer_fa::prefilter::AgeRange>>);
    fn set_fresh_wallet_profiles(&mut self, winrates: Option<Vec<(String, f64)>>);
    /// JS `FourMemeFactorAggregator.setMarketFeedEnabled(on)` (live/backtest
    /// engines opt in explicitly; default no-op for injected fakes).
    fn set_market_feed_enabled(&mut self, _on: bool) {}
    fn clear_cheat_factors(&mut self, token: &str) -> bool;
    fn clear_factor_pre_buy_factors(&mut self, token: &str) -> bool;
    fn drain_events(&mut self) -> Vec<FactorsUpdatedEvent>;
    /// Drain the collector bridge's ordered host-event stream (host ops
    /// interleaved with FA `factorsUpdated` events). Default empty for
    /// injected fakes / non-bridge FA ports.
    fn drain_host_events(&mut self) -> Vec<crate::traits::HostCycleEvent> {
        Vec::new()
    }
    /// 采集桥每笔 tick 的轻量通知 (token, block_number, timestamp_ms)，
    /// 供生命周期分类在 factorsUpdated 被 preFilter 跳过时仍能按块推进。
    fn drain_lifecycle_ticks(&mut self) -> Vec<(String, i64, f64)> {
        Vec::new()
    }
    /// `factorAggregator.getStats()` monitoring payload (optional).
    fn stats(&self) -> Option<Value> {
        None
    }
}

impl EngineFa for FactorAggregator {
    fn set_market_feed_enabled(&mut self, on: bool) {
        FactorAggregator::set_market_feed_enabled(&self.shared_handle(), on);
    }
    fn build_factor_map(&mut self, token: &str, now_ms: f64) -> Option<FactorMap> {
        FactorAggregator::build_factor_map(self, token, now_ms)
    }
    fn register_token(&mut self, token: &str, info: &richer_fa::types::TokenInfo, now_ms: f64) {
        FactorAggregator::register_token(self, token, info, now_ms)
    }
    fn token_snapshot(&self, token: &str) -> Option<FaTokenSnapshot> {
        let st = FactorAggregator::get_token_state(self, token)?;
        Some(FaTokenSnapshot {
            last_tick_at: st.last_tick_at,
            last_substantial_tick_at: st.last_substantial_tick_at,
            graduated: st.graduated,
            last_funds_bnb: st.last_funds_bnb,
            current_price_bnb: st.current_price_bnb,
            platform: st.platform.clone(),
            symbol: st.symbol.clone(),
            total_supply: st.total_supply,
            creator_address: st.creator_address.clone(),
            quote_token: st.quote_token.clone(),
            tick_count: st.tick_count,
        })
    }
    fn wallet_state(&self, token: &str) -> Option<FaWalletState> {
        let st = FactorAggregator::get_token_state(self, token)?;
        Some(FaWalletState {
            total_buy_tokens: st.total_buy_tokens,
            total_sell_tokens: st.total_sell_tokens,
            wallet_net_tokens: st
                ._wallet_net_tokens
                .iter()
                .map(|(k, v)| (k.clone(), *v))
                .collect(),
            wallet_routed_buy_bnb: st
                ._wallet_routed_buy_bnb
                .iter()
                .map(|(k, v)| (k.clone(), *v))
                .collect(),
        })
    }
    fn mark_buy_fire(&mut self, token: &str, fire_price_bnb: f64) {
        FactorAggregator::mark_buy_fire(self, token, fire_price_bnb)
    }
    fn clear_buy_fire(&mut self, token: &str) {
        FactorAggregator::clear_buy_fire(self, token)
    }
    fn set_buy_state(&mut self, token: &str, buy_state: &BuyState, now_ms: f64) {
        FactorAggregator::set_buy_state(self, token, buy_state, "default", now_ms)
    }
    fn clear_buy_state(&mut self, token: &str, position_key: &str) {
        FactorAggregator::clear_buy_state(self, token, position_key)
    }
    fn mark_bought_by_point_type(&mut self, token: &str, point_type: Option<&str>) {
        FactorAggregator::mark_bought_by_point_type(self, token, point_type)
    }
    fn mark_entry_activity(&mut self, token: &str, as_of_ms: f64) {
        FactorAggregator::mark_entry_activity(self, token, as_of_ms)
    }
    fn mark_entry_weak_zhuang(&mut self, token: &str, is_weak: bool) {
        FactorAggregator::mark_entry_weak_zhuang(self, token, is_weak)
    }
    fn mark_rebought(&mut self, token: &str) {
        FactorAggregator::mark_rebought(self, token)
    }
    fn mark_last_exit_kind(&mut self, token: &str, kind: &str, at_ms: Option<f64>) {
        FactorAggregator::mark_last_exit_kind(self, token, kind, at_ms)
    }
    fn mark_last_exit_weak_zhuang(&mut self, token: &str, hit: bool) {
        FactorAggregator::mark_last_exit_weak_zhuang(self, token, hit)
    }
    fn arm_burst_cooldown(&mut self, token: &str, t0_ms: f64, own_wallets: &[String]) -> bool {
        FactorAggregator::arm_burst_cooldown(self, token, t0_ms, own_wallets)
    }
    fn burst_cooldown_view(
        &self,
        token: &str,
        cfg: Option<&BurstCooldownConfig>,
    ) -> Option<richer_core::fa_pure_monitors::BurstCooldownView> {
        FactorAggregator::get_burst_cooldown_view(self, token, cfg)
    }
    fn clear_burst_cooldown(&mut self, token: &str) {
        FactorAggregator::clear_burst_cooldown(self, token)
    }
    fn note_graduation(
        &mut self,
        token: Option<&str>,
        funds_bnb: Option<f64>,
        quote_token: Option<&str>,
    ) {
        FactorAggregator::note_graduation(self, token, funds_bnb, quote_token)
    }
    fn prune_stale_tokens(
        &mut self,
        max_age_ms: f64,
        held: &IndexSet<String>,
        now_ms: f64,
    ) -> i64 {
        FactorAggregator::prune_stale_tokens(self, max_age_ms, held, now_ms)
    }
    fn set_burst_crew_ring_enabled(&mut self, on: bool) {
        FactorAggregator::set_burst_crew_ring_enabled(self, on)
    }
    fn compute_market_snapshot(&self, now_ms: f64) -> Option<richer_fa::market::MarketSnapshot> {
        FactorAggregator::compute_market_snapshot(self, now_ms)
    }
    fn set_factor_pre_buy_factors(&mut self, token: &str, projection: &Value) -> bool {
        FactorAggregator::set_factor_pre_buy_factors(self, Some(token), projection.clone())
    }
    fn set_token_tax_factors(&mut self, token: &str, snapshot: &Value) -> bool {
        FactorAggregator::set_token_tax_factors(self, Some(token), snapshot.clone())
    }
    fn get_token_tax_factors(&self, token: &str) -> Option<Value> {
        FactorAggregator::get_token_tax_factors(self, Some(token))
    }
    fn get_factor_keys(&mut self, now_ms: f64) -> Vec<String> {
        FactorAggregator::get_factor_keys(self, now_ms)
            .into_iter()
            .collect()
    }
    fn set_pre_filter(&mut self, ranges: Option<Vec<richer_fa::prefilter::AgeRange>>) {
        FactorAggregator::set_pre_filter(self, ranges)
    }
    fn set_fresh_wallet_profiles(&mut self, winrates: Option<Vec<(String, f64)>>) {
        FactorAggregator::set_fresh_wallet_profiles(self, winrates)
    }
    fn clear_cheat_factors(&mut self, token: &str) -> bool {
        FactorAggregator::clear_cheat_factors(self, Some(token))
    }
    fn clear_factor_pre_buy_factors(&mut self, token: &str) -> bool {
        FactorAggregator::clear_factor_pre_buy_factors(self, Some(token))
    }
    fn drain_events(&mut self) -> Vec<FactorsUpdatedEvent> {
        FactorAggregator::drain_events(self)
    }
}

// ───────────────────────────── ports ─────────────────────────────

pub trait StatsProvider {
    fn calculate_stats(&self, experiment_id: &str) -> Result<Value, String>;
}

pub struct EnginePorts {
    pub clock: Box<dyn Clock>,
    pub ids: Box<dyn IdGenerator>,
    pub logger: Box<dyn Logger>,
    pub timer: Box<dyn TimerScheduler>,
    pub sleeper: Box<dyn Sleeper>,
    pub fa: Box<dyn EngineFa>,
    pub strategy_pack_repo: Option<Box<dyn StrategyPackRepo>>,
    pub signal_repo: Option<Box<dyn SignalRepo>>,
    /// 生命周期分类段持久化（可选旁路；未注入时只内存分类不落表）。
    pub lifecycle_repo: Option<Box<dyn crate::traits::TokenLifecycleRepo>>,
    pub trade_repo: Option<Box<dyn TradeRepo>>,
    pub token_repo: Option<Box<dyn TokenRepo>>,
    pub experiment_repo: Option<Box<dyn ExperimentRepo>>,
    pub snapshot_repo: Option<Box<dyn SnapshotRepo>>,
    pub market_regime_repo: Option<Box<dyn MarketRegimeRepo>>,
    pub observation_repo: Option<Box<dyn ObservationRepo>>,
    pub wss_event_repo: Option<Box<dyn WssEventRepo>>,
    pub event_sink: Option<Box<dyn EventSink>>,
    pub alert_sink: Option<Box<dyn AlertSink>>,
    pub gate_services: Option<Box<dyn GateServices>>,
    /// Dynamic `GateServices` factory called after strategy pack resolution
    /// when `gate_services` is None (production wiring derives pack modules).
    pub gate_services_factory: Option<Box<dyn GateServicesFactory>>,
    pub external_watcher: Option<Box<dyn ExternalMarketWatcher>>,
    pub external_market_factory: Option<Box<dyn ExternalMarketFactory>>,
    pub collectors: Vec<Box<dyn Collector>>,
    pub sender_resolver: Option<Box<dyn SenderResolverHandle>>,
    pub event_writer: Option<Box<dyn EventWriterHandle>>,
    pub price_oracle: Option<Box<dyn PriceOracle>>,
    pub chain_rpc: Option<Box<dyn ChainRpc>>,
    pub fresh_wallet_loader: Option<Box<dyn FreshWalletProfilesLoader>>,
    pub fa_roster_loader: Option<Box<dyn FaRosterLoader>>,
    pub stats_provider: Option<Box<dyn StatsProvider>>,
    /// Live execution seams (traders-live §4.8 / §2.2, all trait injected).
    pub live_trader_factory: Option<Box<dyn TraderFactory>>,
    pub wallet_decryptor: Option<Box<dyn WalletDecryptor>>,
    pub env: Option<Box<dyn EnvConfig>>,
    pub executor_repo: Option<Box<dyn ExecutorRepo>>,
    pub manual_store: Option<Box<dyn crate::r#abstract::live::adapters::ManualTradeStore>>,
    pub base_root: Value,
}

impl EnginePorts {
    pub fn new(
        clock: Box<dyn Clock>,
        ids: Box<dyn IdGenerator>,
        logger: Box<dyn Logger>,
        timer: Box<dyn TimerScheduler>,
        sleeper: Box<dyn Sleeper>,
        fa: Box<dyn EngineFa>,
    ) -> Self {
        Self {
            clock,
            ids,
            logger,
            timer,
            sleeper,
            fa,
            strategy_pack_repo: None,
            signal_repo: None,
            lifecycle_repo: None,
            trade_repo: None,
            token_repo: None,
            experiment_repo: None,
            snapshot_repo: None,
            market_regime_repo: None,
            observation_repo: None,
            wss_event_repo: None,
            event_sink: None,
            alert_sink: None,
            gate_services: None,
            gate_services_factory: None,
            external_watcher: None,
            external_market_factory: None,
            collectors: Vec::new(),
            sender_resolver: None,
            event_writer: None,
            price_oracle: None,
            chain_rpc: None,
            fresh_wallet_loader: None,
            fa_roster_loader: None,
            stats_provider: None,
            live_trader_factory: None,
            wallet_decryptor: None,
            env: None,
            executor_repo: None,
            manual_store: None,
            base_root: Value::Object(Map::new()),
        }
    }
}

// ───────────────────────────── engine task / metrics ─────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub enum EngineTaskKind {
    SignalInsertRetry { signal_id: String },
    Interval { name: String, delay_ms: f64 },
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct EngineMetrics {
    pub factors_updated_count: u64,
    pub last_factors_updated_at: Option<f64>,
    pub debounce_suppressed: u64,
    pub debounce_fired: u64,
    pub last_buy_eval_at: Option<f64>,
    pub buy_signal_throttled: u64,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct RoundLedgerEntry {
    pub buy_usd: f64,
    pub sell_usd_gross: f64,
    pub buy_time: f64,
    pub leg_count: u64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RestoreAnchor {
    pub buy_price_usd: f64,
    pub buy_time: f64,
    pub point_type: Option<String>,
}

/// Point-type / sell-point-type runtime config resolved from the pack.
#[derive(Debug, Clone, Default)]
pub struct PointTypeRuntime {
    pub point_type_active_by_id: Option<OrderedMap>,
    pub point_type_disabled_legs: Vec<JsVal>,
    pub point_type_card_quota: Option<OrderedMap>,
    pub sell_point_type_active_by_id: Option<OrderedMap>,
    pub sell_point_type_policy_by_id: Option<OrderedMap>,
}

impl PointTypeRuntime {
    pub fn sell_active_jsval(&self) -> JsVal {
        match &self.sell_point_type_active_by_id {
            Some(m) => m.to_js_val(),
            None => JsVal::Null,
        }
    }
    pub fn sell_policy_jsval(&self) -> JsVal {
        match &self.sell_point_type_policy_by_id {
            Some(m) => m.to_js_val(),
            None => JsVal::Null,
        }
    }
}

// ───────────────────────────── engine state ─────────────────────────────

pub struct AbstractEngine {
    pub mode: EngineMode,
    pub ws_section: &'static str,
    pub status: EngineStatus,
    pub is_stopped: bool,
    /// Set by `stop()` (cleared by `start()`): once stopped, explicit host
    /// pump calls (`pump_host_cycle` / `pump_collector_host` /
    /// `pump_external_watcher`) deliver/apply nothing (QA M5 N4).
    pub bridge_pump_halted: bool,
    pub initialized: bool,
    pub experiment_id: String,
    pub portfolio_id: String,
    pub blockchain: String,
    pub name: String,
    /// Fixed at construction (JS `this._id`), never regenerated per getStats call.
    pub engine_id: String,
    /// Shared collector handles (moved out of `ports.collectors` at construction)
    /// so the gate-layer pull adapter can read per-token tick rings.
    pub collectors_rc: Rc<RefCell<Vec<Box<dyn Collector>>>>,
    /// Current token's platform while a gate-layer call is in flight.
    pub gate_pull_platform: Rc<RefCell<Option<String>>>,
    pub experiment: Option<Experiment>,
    pub experiment_row: Option<Value>,
    pub experiment_config: Value,
    pub ws_merged: Value,
    pub ws: WsEngineConfig,
    pub platforms: Vec<String>,
    pub ports: EnginePorts,
    pub token_pool: TokenPool,
    pub portfolio_manager: PortfolioManager,
    pub round_summary: Option<RoundSummary>,
    pub strategy_engine: StrategyEngine,
    pub strategy_definition: Option<JsVal>,
    pub strategy_resolved: Option<JsVal>,
    pub point_types: PointTypeRuntime,
    /// 代币生命周期分类：实验 config.tokenLifecycle 解析产物（无配置=关闭）。
    pub token_lifecycle_config: Option<TokenLifecycleConfig>,
    pub token_lifecycle_tracker: TokenLifecycleTracker,
    pub token_lifecycle_segments: LifecycleSegmentBuilder,
    /// token → (last_block, last_tick_ts_ms)
    pub token_lifecycle_last: HashMap<String, (i64, f64)>,
    pub token_lifecycle_run_id: Option<i64>,
    pub premise_enabled: bool,
    pub premise_by_type: Vec<(String, NormalizedPremise)>,
    pub premise_leg_ids: PremiseLegIds,
    pub premise_fail_exit_active: bool,
    pub premise_eval: PremiseEvaluator,
    pub unified_gate_layer: bool,
    pub act_front_gate_enabled: bool,
    pub factor_gate_enabled: bool,
    pub sell_gate_wrapper: SellGateWrapper,
    pub cumulative_loss_lock_pct: Option<f64>,
    pub trade_amount: f64,
    pub buy_amount_cfg: BuyAmountConfig,
    pub cards_enabled: bool,
    pub per_card_bnb: Option<f64>,
    pub stop_loss: StopLossConfig,
    pub sell_legs: Vec<JsVal>,
    pub sell_leg_scan_enabled: bool,
    pub stalled_sell_leg_scan_enabled: bool,
    pub stalled_scan_after_sec: f64,
    pub holdings_scan_ms: f64,
    pub sell_leg_stall_ms: f64,
    pub burst_cooldown: Option<BurstCooldownConfig>,
    pub external_market_cfg: ExternalMarketConfig,
    pub external_market_enabled: bool,
    pub external_market_degraded: bool,
    /// Explicit `externalMarket.enabled === false`: no watcher/no managed takeover.
    pub external_market_disabled: bool,
    pub external_market_retry_ms: f64,
    pub external_managed_tokens: IndexSet<String>,
    pub external_watch_info: IndexMap<String, ExternalWatchInfo>,
    pub external_trailing_states: IndexMap<String, Map<String, Value>>,
    /// Per-token alert dedupe kind (`err.code || 'WATCH_FAILED'`), JS Map<token,kind>.
    pub external_alerted: IndexMap<String, String>,
    pub external_watch_pending: IndexSet<String>,
    pub external_retry_attempts: u64,
    pub external_retry_failures: u64,
    pub external_last_error: Option<String>,
    pub external_degraded_alerted: bool,
    pub buying_tokens: IndexSet<String>,
    pub selling_tokens: IndexSet<String>,
    pub token_locks: IndexSet<String>,
    pub cum_loss_totals: IndexMap<String, f64>,
    pub manual_buy_locks: IndexSet<String>,
    pub manual_sell_locks: IndexSet<String>,
    pub buy_blocked_tokens: IndexSet<String>,
    pub graduation_sold_tokens: IndexSet<String>,
    pub sell_cooldown_until: IndexMap<String, f64>,
    pub sell_fail_streak: IndexMap<String, u64>,
    pub buy_fail_streak: IndexMap<String, u64>,
    pub token_cards: IndexMap<String, i64>,
    pub round_ledger: IndexMap<String, RoundLedgerEntry>,
    pub restore_anchors: IndexMap<String, RestoreAnchor>,
    pub seen_tokens: IndexSet<String>,
    pub signal_source_trigger_counts: HashMap<String, HashMap<String, u64>>,
    pub signal_source_last_trigger_at: HashMap<String, HashMap<String, f64>>,
    pub sg_per_tick_excluded_ids: Option<Option<Vec<String>>>,
    pub buy_signal_throttle: BuySignalThrottle,
    pub buy_debouncer: TickDebouncer,
    pub sell_confirm_debouncer: SellConfirmDebouncer,
    pub fp_retry: richer_core::fp_retry_tracker::FpRetryTracker,
    pub fp_retry_inflight: IndexSet<String>,
    pub signals: SignalPipeline,
    pub metrics: EngineMetrics,
    pub loop_count: i64,
    pub last_stats_time: Option<f64>,
    pub stats_enabled: bool,
    pub stats_interval: f64,
    pub intervals: IndexMap<String, TimerHandle>,
    pub engine_tasks: HashMap<TimerHandle, EngineTaskKind>,
    pub wss_down_flagged: bool,
    pub market_regime_write_fails: u64,
    pub observation_service: Option<ObservationSignalService>,
    pub last_known_bnb_usd: f64,
    pub initial_balance: Option<f64>,
    pub event_recording_config: EventRecordingConfig,
    pub engine_config: Value,
    pub own_wallets: Vec<String>,
    pub wallet_address: Option<String>,
    pub platform_override: Option<Vec<String>>,
    // ── live execution state (traders-live §4.8) ──
    /// Per-platform live traders (`_liveTraderMap`): fourmeme / flap (gang not migrated).
    pub live_traders: IndexMap<String, Box<dyn Trader>>,
    /// Platform key of `_trader` (first created trader).
    pub live_primary_platform: Option<String>,
    /// Lazy PCS V2 trader for graduated holdings (`_pcsTrader`).
    pub pcs_trader: Option<Box<dyn Trader>>,
    /// `'executor:<name>'` or `'config'` (`_walletSource`).
    pub wallet_source: Option<String>,
    /// `_reserveNative` (WsEngineConfig default 0.01; executor override when key absent).
    pub reserve_native: Decimal,
    /// NATIVE balance prefetch epoch (`_nativeBalanceEpoch`).
    pub native_balance_epoch: u64,
    /// LAT-6 native balance prefetch slot (`_nativeBalancePrefetch`).
    pub native_balance_prefetch: Option<crate::r#abstract::live::NativeBalancePrefetch>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ExternalWatchInfo {
    pub quote_token: Option<String>,
    pub dex_pool: Option<String>,
    pub platform: Option<String>,
}

impl AbstractEngine {
    pub fn new(mode: EngineMode, ws_section: &'static str, mut ports: EnginePorts) -> Self {
        let engine_id = ports.ids.engine_id("engine", ports.clock.now_ms());
        let engine_id = if engine_id.is_empty() { "engine".to_string() } else { engine_id };
        let collectors_rc = Rc::new(RefCell::new(std::mem::take(&mut ports.collectors)));
        Self {
            mode,
            ws_section,
            status: EngineStatus::Stopped,
            is_stopped: true,
            bridge_pump_halted: false,
            initialized: false,
            experiment_id: String::new(),
            portfolio_id: String::new(),
            blockchain: "bsc".to_string(),
            name: "Abstract Trading Engine".to_string(),
            engine_id,
            collectors_rc,
            gate_pull_platform: Rc::new(RefCell::new(None)),
            experiment: None,
            experiment_row: None,
            experiment_config: Value::Object(Map::new()),
            ws_merged: Value::Object(Map::new()),
            ws: WsEngineConfig::default(),
            platforms: vec!["fourmeme".to_string()],
            ports,
            token_pool: TokenPool::new(TokenPoolConfig::default()),
            portfolio_manager: PortfolioManager::new(),
            round_summary: None,
            strategy_engine: StrategyEngine::new(),
            strategy_definition: None,
            strategy_resolved: None,
            point_types: PointTypeRuntime::default(),
            token_lifecycle_config: None,
            token_lifecycle_tracker: TokenLifecycleTracker::default(),
            token_lifecycle_segments: LifecycleSegmentBuilder::default(),
            token_lifecycle_last: HashMap::new(),
            token_lifecycle_run_id: None,
            premise_enabled: false,
            premise_by_type: Vec::new(),
            premise_leg_ids: PremiseLegIds::default(),
            premise_fail_exit_active: false,
            premise_eval: PremiseEvaluator::new(),
            unified_gate_layer: false,
            act_front_gate_enabled: false,
            factor_gate_enabled: false,
            sell_gate_wrapper: SellGateWrapper::new(),
            cumulative_loss_lock_pct: None,
            trade_amount: 0.1,
            buy_amount_cfg: BuyAmountConfig {
                trade_amount: 0.1,
                per_card_bnb: None,
                cards_enabled: false,
                point_type_card_quota: Map::new(),
            },
            cards_enabled: false,
            per_card_bnb: None,
            stop_loss: parse_stop_loss_config(&Value::Object(Map::new())),
            sell_legs: Vec::new(),
            sell_leg_scan_enabled: false,
            stalled_sell_leg_scan_enabled: false,
            stalled_scan_after_sec: 45.0,
            holdings_scan_ms: 30000.0,
            sell_leg_stall_ms: 60000.0,
            burst_cooldown: None,
            external_market_cfg: ExternalMarketConfig {
                enabled: false,
                drawdown_sell_pct: 25.0,
                retry_interval_ms: 15000.0,
            },
            external_market_enabled: false,
            external_market_degraded: false,
            external_market_disabled: false,
            external_market_retry_ms: 15000.0,
            external_managed_tokens: IndexSet::new(),
            external_watch_info: IndexMap::new(),
            external_trailing_states: IndexMap::new(),
            external_alerted: IndexMap::new(),
            external_watch_pending: IndexSet::new(),
            external_retry_attempts: 0,
            external_retry_failures: 0,
            external_last_error: None,
            external_degraded_alerted: false,
            buying_tokens: IndexSet::new(),
            selling_tokens: IndexSet::new(),
            token_locks: IndexSet::new(),
            cum_loss_totals: IndexMap::new(),
            manual_buy_locks: IndexSet::new(),
            manual_sell_locks: IndexSet::new(),
            buy_blocked_tokens: IndexSet::new(),
            graduation_sold_tokens: IndexSet::new(),
            sell_cooldown_until: IndexMap::new(),
            sell_fail_streak: IndexMap::new(),
            buy_fail_streak: IndexMap::new(),
            token_cards: IndexMap::new(),
            round_ledger: IndexMap::new(),
            restore_anchors: IndexMap::new(),
            seen_tokens: IndexSet::new(),
            signal_source_trigger_counts: HashMap::new(),
            signal_source_last_trigger_at: HashMap::new(),
            sg_per_tick_excluded_ids: None,
            buy_signal_throttle: BuySignalThrottle::new(None, None, None),
            buy_debouncer: TickDebouncer::new(Some(1500.0), Some(5000.0), DebounceMode::Real),
            sell_confirm_debouncer: SellConfirmDebouncer::new(
                Some(0.0),
                0.0,
                120000.0,
                DebounceMode::Real,
            ),
            fp_retry: richer_core::fp_retry_tracker::FpRetryTracker::new(200.0, 30000.0),
            fp_retry_inflight: IndexSet::new(),
            signals: SignalPipeline::new(),
            metrics: EngineMetrics::default(),
            loop_count: 0,
            last_stats_time: None,
            stats_enabled: true,
            stats_interval: 1800000.0,
            intervals: IndexMap::new(),
            engine_tasks: HashMap::new(),
            wss_down_flagged: false,
            market_regime_write_fails: 0,
            observation_service: None,
            last_known_bnb_usd: 0.0,
            initial_balance: None,
            event_recording_config: EventRecordingConfig::default(),
            engine_config: Value::Object(Map::new()),
            own_wallets: Vec::new(),
            wallet_address: None,
            platform_override: None,
            live_traders: IndexMap::new(),
            live_primary_platform: None,
            pcs_trader: None,
            wallet_source: None,
            reserve_native: crate::config::default_reserve_native(),
            native_balance_epoch: 0,
            native_balance_prefetch: None,
        }
    }

    pub fn is_live(&self) -> bool {
        self.mode.is_live()
    }

    pub fn now_ms(&self) -> f64 {
        self.ports.clock.now_ms()
    }

    pub fn now_iso(&self) -> String {
        self.ports.clock.now_iso()
    }

    pub fn log_info(&self, tag: &str, msg: &str) {
        self.ports.logger.info(tag, msg);
    }
    pub fn log_warn(&self, tag: &str, msg: &str) {
        self.ports.logger.warn(tag, msg);
    }
    pub fn log_error(&self, tag: &str, msg: &str) {
        self.ports.logger.error(tag, msg);
    }
    pub fn log_debug(&self, tag: &str, msg: &str) {
        self.ports.logger.debug(tag, msg);
    }

    pub fn exp_tag(&self) -> String {
        format!("exp:{}", self.experiment_id)
    }

    // ── config helpers ──

    pub fn get_bnb_usd(&mut self) -> f64 {
        let mut value = 0.0f64;
        for c in self.collectors_rc.borrow().iter() {
            let v = c.get_bnb_usd();
            if v > 0.0 {
                value = v;
                break;
            }
        }
        if value > 0.0 {
            self.last_known_bnb_usd = value;
            return value;
        }
        if self.last_known_bnb_usd > 0.0 {
            return self.last_known_bnb_usd;
        }
        if let Some(oracle) = self.ports.price_oracle.as_ref() {
            if let Some(v) = oracle.bnb_usd() {
                if v > 0.0 {
                    self.last_known_bnb_usd = v;
                    return v;
                }
            }
        }
        0.0
    }

    pub fn own_wallet_addresses(&self) -> Vec<String> {
        if self.is_live() {
            self.wallet_address
                .as_ref()
                .map(|w| vec![w.clone()])
                .unwrap_or_default()
        } else {
            Vec::new()
        }
    }

    // ── token pool views ──

    pub fn get_token(&self, addr: &str) -> Option<&PoolToken> {
        self.token_pool.get_token(addr, Some("bsc"))
    }

    /// JS TokenPool token object view passed to strategy eligibility, gates and filters.
    pub fn token_jsval(token: &PoolToken) -> JsVal {
        let execs: Vec<(String, JsVal)> = token
            .strategy_executions
            .iter()
            .map(|(id, ex)| {
                (
                    id.clone(),
                    JsVal::object_pairs([
                        ("count", JsVal::Number(ex.count as f64)),
                        (
                            "lastExecuted",
                            ex.last_executed
                                .map(JsVal::Number)
                                .unwrap_or(JsVal::Undefined),
                        ),
                    ]),
                )
            })
            .collect();
        let m = token_core_jsval(token, Vec::new(), Vec::new());
        let mut entries = match m {
            JsVal::Object(entries) => entries.as_ref().clone(),
            _ => Vec::new(),
        };
        entries.push(("completedPairs".into(), JsVal::array(Vec::new())));
        entries.push(("strategyExecutions".into(), JsVal::object_from(execs)));
        JsVal::object_from(entries)
    }

    pub fn platform_for_token(&self, addr: &str) -> Option<String> {
        if let Some(t) = self.get_token(addr) {
            if !t.platform.is_empty() {
                return Some(t.platform.clone());
            }
        }
        self.ports
            .fa
            .token_snapshot(addr)
            .and_then(|s| s.platform)
            .filter(|p| !p.is_empty())
    }

    // ── status / metrics / snapshots ──

    pub fn get_status(&self) -> EngineStatus {
        self.status
    }

    pub fn get_metrics_value(&self) -> Value {
        let portfolio = self
            .portfolio_manager
            .get_portfolio(&self.portfolio_id)
            .map(|p| {
                let mut m = Map::new();
                m.insert("totalValue".into(), Value::String(p.total_value.value_of()));
                m.insert("positionCount".into(), Value::from(p.positions.len() as i64));
                Value::Object(m)
            })
            .unwrap_or(Value::Null);
        let mut engine = Map::new();
        engine.insert("id".into(), Value::String(self.engine_id.clone()));
        engine.insert("name".into(), Value::String(self.name.clone()));
        engine.insert("mode".into(), Value::String(self.mode.as_str().to_string()));
        engine.insert(
            "status".into(),
            Value::String(self.status.as_str().to_string()),
        );
        engine.insert("loopCount".into(), Value::from(self.loop_count));
        engine.insert("blockchain".into(), Value::String(self.blockchain.clone()));
        let mut root = Map::new();
        root.insert("engine".into(), Value::Object(engine));
        root.insert("portfolio".into(), portfolio);
        // JS `_roundSummary ? {totalSignals,buySignals,sellSignals,executedTrades} : null`
        // with all four undefined → JSON `{}` after initialize (round summary always built).
        root.insert(
            "summary".into(),
            if self.round_summary.is_some() {
                Value::Object(Map::new())
            } else {
                Value::Null
            },
        );
        Value::Object(root)
    }

    pub fn build_portfolio_summary(&self) -> Value {
        let pf = match self.portfolio_manager.get_portfolio(&self.portfolio_id) {
            Some(p) => p,
            None => return Value::Object(Map::new()),
        };
        let mut root = Map::new();
        root.insert("totalValue".into(), Value::String(pf.total_value.value_of()));
        root.insert(
            "cashBalance".into(),
            Value::String(pf.cash_balance.value_of()),
        );
        root.insert(
            "availableBalance".into(),
            Value::String(pf.cash_balance.value_of()),
        );
        root.insert("totalInvested".into(), Value::from(0));
        root.insert("totalPnL".into(), Value::from(0));
        root.insert("totalPnLPercentage".into(), Value::from(0));
        root.insert("positionCount".into(), Value::from(pf.positions.len() as i64));
        // JS PM position has no `symbol`/`averagePurchasePrice`/`pnlPercentage`
        // fields (`p.symbol` etc. undefined → omitted from JSON by JSON.stringify).
        let positions: Vec<Value> = pf
            .positions
            .values()
            .map(|p| {
                let mut m = Map::new();
                m.insert(
                    "tokenAddress".into(),
                    Value::String(p.token_address.clone()),
                );
                m.insert("amount".into(), Value::String(p.amount.value_of()));
                m.insert(
                    "currentPrice".into(),
                    Value::String(p.current_price.value_of()),
                );
                m.insert("value".into(), Value::String(p.value.value_of()));
                m.insert("pnl".into(), p.pnl.clone());
                Value::Object(m)
            })
            .collect();
        root.insert("positions".into(), Value::Array(positions));
        Value::Object(root)
    }

    pub fn current_balance(&mut self) -> f64 {
        if let Some(pf) = self.portfolio_manager.get_portfolio(&self.portfolio_id) {
            if pf.cash_balance.is_finite() {
                return pf.cash_balance.to_number();
            }
        }
        self.initial_balance.unwrap_or(0.0)
    }

    pub fn get_holding(&self, addr: &str) -> Option<crate::ledger::Position> {
        self.portfolio_manager
            .get_portfolio(&self.portfolio_id)
            .and_then(|pf| pf.positions.get(&addr.to_lowercase()).cloned())
    }

    pub fn get_all_holdings(&self) -> Vec<crate::ledger::Position> {
        self.portfolio_manager
            .get_portfolio(&self.portfolio_id)
            .map(|pf| pf.positions.values().cloned().collect())
            .unwrap_or_default()
    }

    // ── experiment status / DB writes ──

    pub fn update_experiment_status(&mut self, status: &str) {
        let patch = build_experiment_status_patch(status, &*self.ports.clock);
        let tag = self.exp_tag();
        match self.ports.experiment_repo.as_ref() {
            Some(repo) => {
                if let Err(e) = repo.update_status(&self.experiment_id, &patch) {
                    self.log_error(&tag, &format!("更新实验状态失败: {e}"));
                }
            }
            None => self.log_error(&tag, "更新实验状态失败: ExperimentRepo 未注入"),
        }
    }

    pub fn create_portfolio_snapshot(&mut self) {
        let tag = self.exp_tag();
        let portfolio = match self.portfolio_manager.get_portfolio(&self.portfolio_id) {
            Some(p) => p.to_json(),
            None => return,
        };
        let positions_count = self
            .portfolio_manager
            .get_portfolio(&self.portfolio_id)
            .map(|p| p.positions.len())
            .unwrap_or(0);
        let row = build_portfolio_snapshot_row(
            &self.experiment_id,
            &portfolio,
            positions_count,
            self.loop_count,
            &*self.ports.clock,
        );
        match self.ports.snapshot_repo.as_ref() {
            Some(repo) => match repo.insert_portfolio_snapshot(&row) {
                Ok(()) => self.log_info(&tag, "📸 投资组合快照已创建"),
                Err(e) => self.log_error(&tag, &format!("创建投资组合快照失败: {e}")),
            },
            None => self.log_error(&tag, "创建投资组合快照失败: SnapshotRepo 未注入"),
        }
    }

    pub fn calculate_and_save_stats(&mut self) -> Result<(), String> {
        if !self.stats_enabled {
            return Ok(());
        }
        let stats = match self.ports.stats_provider.as_ref() {
            Some(p) => p.calculate_stats(&self.experiment_id)?,
            None => return Err("统计服务未注入".to_string()),
        };
        let repo = self
            .ports
            .experiment_repo
            .as_ref()
            .ok_or_else(|| "ExperimentRepo 未注入".to_string())?;
        repo.update_stats(&self.experiment_id, &stats)
            .map_err(|e| format!("保存统计数据失败: {e}"))?;
        let tag = self.exp_tag();
        self.log_info(&tag, "统计已保存");
        Ok(())
    }

    pub fn check_and_calculate_stats(&mut self) {
        if !self.stats_enabled || !(self.stats_interval > 0.0) {
            return;
        }
        let now = self.now_ms();
        if stats_check_due(
            self.stats_enabled,
            self.stats_interval,
            self.last_stats_time,
            now,
        ) {
            if let Err(e) = self.calculate_and_save_stats() {
                let tag = self.exp_tag();
                self.log_error(&tag, &format!("计算统计数据失败: {e}"));
            }
            self.last_stats_time = Some(now);
        }
    }

    // ── timer helpers ──

    pub fn schedule_engine_timeout(
        &mut self,
        delay_ms: f64,
        token: &str,
        kind: TimerKind,
        task: EngineTaskKind,
    ) -> TimerHandle {
        let handle = self
            .ports
            .timer
            .set_timeout(delay_ms, token.to_string(), kind);
        self.engine_tasks.insert(handle, task);
        handle
    }

    pub fn clear_engine_timer(&mut self, handle: TimerHandle) {
        self.ports.timer.clear_timeout(handle);
        self.engine_tasks.remove(&handle);
    }

    // ── initialization ──

    fn resolve_strategy_pack(
        &mut self,
        experiment_cfg_json: &Value,
    ) -> Result<crate::r#abstract::strategy_pack::ResolvedPackWithMode, EngineError> {
        let cfg_js = JsVal::from_json_value(experiment_cfg_json);
        let exp_id_js = JsVal::String(self.experiment_id.clone());
        let resolved_at = self.now_iso();
        let input = Gate0ConfigInput::from_config(&cfg_js);
        let repo = self.ports.strategy_pack_repo.as_deref().ok_or_else(|| {
            EngineError::new("StrategyPackRepo 未注入（策略包解析需要策略库读取端口）")
        })?;
        resolve_strategy_pack_with_gate0(&cfg_js, &exp_id_js, &resolved_at, repo, &input)
            .map_err(|e| EngineError::new(e.message().to_string()))
    }

    /// `initialize(experimentOrId)` (§2.1).
    pub fn initialize(&mut self, experiment: ExperimentInit<'_>) -> Result<(), EngineError> {
        let row = match experiment {
            ExperimentInit::Id(id) => {
                let repo = self
                    .ports
                    .experiment_repo
                    .as_deref()
                    .ok_or_else(|| EngineError::new("实验加载失败: ExperimentRepo 未注入"))?;
                match repo.load(id) {
                    Ok(v) => v,
                    Err(RepoError::NotFound) => {
                        return Err(EngineError::new("实验加载失败: 未找到实验"))
                    }
                    Err(RepoError::Db(msg)) => {
                        return Err(EngineError::new(format!("实验加载失败: {msg}")))
                    }
                }
            }
            ExperimentInit::Row(v) => v.clone(),
        };
        let entity = Experiment::from_database_format(&row, &*self.ports.ids, &*self.ports.clock);
        self.experiment_id = entity.id.clone();
        self.portfolio_id = format!("portfolio_{}", self.experiment_id);
        self.experiment_config = entity.config.clone();
        self.experiment_row = Some(row.clone());
        self.experiment = Some(entity);
        self.blockchain = match self.experiment_config.get("blockchain").and_then(|v| v.as_str()) {
            Some(s) if !s.is_empty() => s.to_string(),
            _ => match row.get("blockchain").and_then(|v| v.as_str()) {
                Some(s) if !s.is_empty() => s.to_string(),
                _ => "bsc".to_string(),
            },
        };
        self.platforms = match &self.platform_override {
            Some(p) => p.clone(),
            None => experiment_platforms(&self.experiment_config)
                .into_iter()
                .map(|s| s.to_string())
                .collect(),
        };
        self.event_recording_config = event_recording_config(Some(&self.engine_config));
        let exp_cfg_snapshot = self.experiment_config.clone();
        let resolved = self.resolve_strategy_pack(&exp_cfg_snapshot)?;
        self.strategy_definition = resolved.definition.clone();
        self.unified_gate_layer = resolved.mode == UnifiedV2Mode::Unified;
        // Single source of truth for pack `modules` presence flags (`_packMod`):
        // `GateModuleFlags::from_pack_modules` is the same derivation used by
        // `ProdGateServicesFactory`, so lifecycle and production gate services
        // cannot drift (N3). `JsVal::Undefined` properties are omitted by
        // `jsval_to_json`, and explicit null stays null -> absent (matches JS
        // `_packMod = modules?.[m] != null`).
        let modules_json = self
            .strategy_definition
            .as_ref()
            .map(|d| jsval_to_json(&d.prop("modules")));
        let gate_module_flags = GateModuleFlags::from_pack_modules(modules_json.as_ref());
        self.act_front_gate_enabled = gate_module_flags.act_front_gate;
        self.factor_gate_enabled = gate_module_flags.factor_check;
        let pack = resolved.pack;
        self.strategy_resolved = pack.strategy_resolved.clone();
        self.point_types = PointTypeRuntime {
            point_type_active_by_id: pack.point_type_active_by_id.clone(),
            point_type_disabled_legs: pack.point_type_disabled_legs.clone(),
            point_type_card_quota: pack.point_type_card_quota.clone(),
            sell_point_type_active_by_id: Some(pack.sell_point_type_active_by_id.clone()),
            sell_point_type_policy_by_id: pack.sell_point_type_policy_by_id.clone(),
        };
        // 代币生命周期分类配置（实验级 config.tokenLifecycle；缺段=关闭）。
        // 已知因子键集来自基线可用因子集；未知因子/未定义 tokenType 引用启动 fail-fast。
        let lifecycle_raw = self
            .experiment_config
            .get("tokenLifecycle")
            .cloned()
            .unwrap_or(Value::Null);
        let known_keys: HashSet<String> = richer_strategy::FactorKeySets::baseline()
            .fa
            .iter()
            .filter_map(|v| match v {
                richer_strategy::js_value::JsValue::String(s) => Some(s.to_string()),
                _ => None,
            })
            .collect();
        let lc_cfg = compile_token_lifecycle_config(&lifecycle_raw, Some(&known_keys))
            .map_err(EngineError::new)?;
        if let Some(cfg) = lc_cfg.as_ref() {
            for (pt_id, expr) in point_type_entries_with_v2() {
                validate_token_type_refs_against(cfg, &pt_id, &expr)
                    .map_err(EngineError::new)?;
            }
        }
        self.token_lifecycle_config = lc_cfg;
        self.token_lifecycle_tracker = TokenLifecycleTracker::default();
        self.token_lifecycle_segments = LifecycleSegmentBuilder::default();
        self.token_lifecycle_last.clear();
        self.token_lifecycle_run_id = None;
        self.premise_enabled = pack.premise_enabled;
        self.premise_by_type = pack.premise_by_type.clone();
        self.premise_leg_ids = pack.premise_leg_ids.clone();
        self.premise_fail_exit_active = pack.premise_fail_exit_active;

        // `_initializeComponents()`
        let initial_balance = parse_initial_balance(self.initial_balance, &row);
        self.initial_balance = Some(initial_balance);
        let mut cfg_map = Map::new();
        cfg_map.insert("id".into(), Value::String(self.portfolio_id.clone()));
        cfg_map.insert("blockchain".into(), Value::String(self.blockchain.clone()));
        cfg_map.insert("initialCapital".into(), serde_json::json!(initial_balance));
        let initial_dec = richer_core::decimal::Decimal::from_f64_with(
            richer_core::decimal::DECIMAL20,
            initial_balance,
        );
        self.portfolio_id = self
            .portfolio_manager
            .create_portfolio(
                &initial_dec,
                &Value::Object(cfg_map),
                &*self.ports.ids,
                &*self.ports.clock,
            )
            .map_err(EngineError::new)?;
        self.round_summary = Some(RoundSummary::new(&self.experiment_id, &self.blockchain));
        self.init_stats_config();

        // `_initializeDataSources()`
        self.initialize_data_sources(&pack)?;

        self.build_dynamic_gate_services()?;
        self.install_gate_pull_ticks();
        self.status = EngineStatus::Stopped;
        self.is_stopped = true;
        self.initialized = true;
        let tag = self.exp_tag();
        self.log_info(&tag, "引擎初始化完成");
        Ok(())
    }

    /// Resolve dynamic `GateServices` from the resolved strategy pack modules
    /// (production wiring): called once after `initialize_data_sources`, before
    /// `install_gate_pull_ticks`. No-op when `gate_services` is already
    /// injected or no factory port is present.
    fn build_dynamic_gate_services(&mut self) -> Result<(), EngineError> {
        if self.ports.gate_services.is_some() {
            return Ok(());
        }
        let factory = match self.ports.gate_services_factory.take() {
            Some(f) => f,
            None => return Ok(()),
        };
        let modules = self
            .strategy_definition
            .as_ref()
            .map(|def| def.prop("modules"));
        let modules_opt = match &modules {
            Some(JsVal::Undefined) | Some(JsVal::Null) | None => None,
            Some(_) => modules.as_ref(),
        };
        let ws_merged = self.ws_merged.clone();
        let experiment_config = self.experiment_config.clone();
        let services = factory
            .create(&ws_merged, modules_opt, &experiment_config)
            .map_err(EngineError::new)?;
        self.ports.gate_services = Some(services);
        Ok(())
    }

    fn init_stats_config(&mut self) {
        let stats = self
            .experiment_config
            .get("strategiesConfig")
            .and_then(|s| s.get("stats"));
        match stats.and_then(|s| s.as_object()) {
            None => {
                self.stats_interval = 1800000.0;
                self.stats_enabled = true;
            }
            Some(obj) => {
                let interval = match obj.get("interval") {
                    Some(v) if !matches!(v, Value::Null | Value::Bool(false)) => {
                        let n = crate::config::to_js_number(v);
                        if n == 0.0 || n.is_nan() { 1800000.0 } else { n }
                    }
                    _ => 1800000.0,
                };
                self.stats_interval = interval;
                self.stats_enabled = !matches!(obj.get("enabled"), Some(Value::Bool(false)));
            }
        }
        let tag = self.exp_tag();
        self.log_info(&tag, "统计配置已初始化");
    }

    fn initialize_data_sources(
        &mut self,
        pack: &ResolvedStrategyPack,
    ) -> Result<(), EngineError> {
        let platform = self
            .experiment_config
            .get("platform")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if platform == "both" {
            self.name = "Dual WSS Trading Engine (fourmeme+flap)".to_string();
            let tag = self.exp_tag();
            self.log_info(&tag, "双平台模式已启用: fourmeme + flap");
        }
        self.ws_merged = merged_ws_config(
            &self.ports.base_root,
            self.ws_section,
            Some(&self.experiment_config),
        );
        self.ws = apply_ws_config(&self.ws_merged);
        self.reserve_native = self.ws.reserve_native.clone();
        for key in retired_sell_debounce_keys(&self.experiment_config, self.ws_section) {
            let tag = self.exp_tag();
            self.log_warn(&tag, &format!("ws 卖腿去抖键 `{key}` 已退役（忽略）"));
        }
        self.buy_debouncer = TickDebouncer::new(
            Some(self.ws.signal_debounce_ms),
            Some(self.ws.signal_debounce_max_wait_ms),
            DebounceMode::Real,
        );
        // Neutral placeholder params (§1.4): every sell leg passes腿级 three keys
        // on touch; bypass legs never touch the confirm debouncer.
        self.sell_confirm_debouncer = SellConfirmDebouncer::new(
            Some(0.0),
            0.0,
            120000.0,
            DebounceMode::Real,
        );
        let cooldown = if self.ws.buy_signal_cooldown_ms.is_finite() {
            Some(self.ws.buy_signal_cooldown_ms)
        } else {
            None
        };
        let max_per = if self.ws.buy_signal_max_per_token.is_finite() {
            Some(self.ws.buy_signal_max_per_token)
        } else {
            None
        };
        let cool_ticks = if self.ws.buy_signal_cooldown_ticks.is_finite() {
            Some(self.ws.buy_signal_cooldown_ticks)
        } else {
            None
        };
        self.buy_signal_throttle = BuySignalThrottle::new(cooldown, max_per, cool_ticks);

        let tag = self.exp_tag();
        let policy_by_id_js = self.point_types.sell_policy_jsval();
        let raw_cfg = self
            .ws_merged
            .get("factorSellFilter")
            .map(JsVal::from_json_value);
        let logs = self
            .sell_gate_wrapper
            .init(raw_cfg.as_ref(), &self.experiment_id, &policy_by_id_js)
            .map_err(|e| EngineError::new(e.message))?;
        for l in logs {
            self.log_info(&tag, &l);
        }

        // observationSignals (in scope, default off; failure disables only this service)
        self.observation_service = None;
        if observation_enabled(&self.ws_merged) {
            let result: Result<String, String> = (|| {
                let cfg = ObservationConfig::from_ws_merged(&self.ws_merged)?;
                let repo = self
                    .ports
                    .observation_repo
                    .as_deref()
                    .ok_or_else(|| "ObservationRepo 未注入".to_string())?;
                let mut svc = ObservationSignalService::new(&self.experiment_id, cfg);
                svc.init(repo)?;
                let log = observation_enabled_log(svc.cfg());
                self.observation_service = Some(svc);
                Ok(log)
            })();
            match result {
                Ok(log) => self.log_info(&tag, &log),
                Err(e) => {
                    let msg = observation_init_error_log(&e);
                    self.log_error(&tag, &msg);
                    self.observation_service = None;
                }
            }
        }

        self.token_pool = TokenPool::new(TokenPoolConfig::default());

        // fresh wallet profiles injection (required port; load failure throws)
        let loader = self.ports.fresh_wallet_loader.as_ref().ok_or_else(|| {
            EngineError::new(
                "新钱包画像集注入失败（freshWalletHoldPct 依赖）: FreshWalletProfilesLoader 未注入",
            )
        })?;
        match loader.load_fresh_wallet_winrates() {
            Ok(map) => {
                let pairs: Vec<(String, f64)> = map.into_iter().collect();
                self.ports.fa.set_fresh_wallet_profiles(Some(pairs));
            }
            Err(e) => {
                return Err(EngineError::new(format!(
                    "新钱包画像集注入失败（freshWalletHoldPct 依赖）: {e}"
                )));
            }
        }

        // JS live `_initializeDataSources` step 3.1: market feed opt-in then
        // 11 roster loads (smart_bot/sniper DB + static config/rosters files).
        // Rosters are fail-open (warn) and are a prerequisite for factor
        // parity: without them famous/smart/sybil/notorious/machine/
        // gmgnProfiled/cheatCrew/copy factors stay 0/null and holdersExSybil
        // is inflated (B-LIVE-1 shadow evidence).
        self.ports.fa.set_market_feed_enabled(true);
        if let Some(loader) = self.ports.fa_roster_loader.as_ref() {
            loader.load_rosters(
                "config/rosters",
                &self.ws_merged,
                Some(&self.experiment_id),
            );
        } else {
            let tag = self.exp_tag();
            self.log_warn(
                &tag,
                "FA 名单加载跳过: FaRosterLoader 未注入（famous/smart/sybil 等因子将恒 0/null）",
            );
        }

        if self.is_live() {
            self.init_external_market_watcher()?;
        }

        // strategy engine assembly
        let strategy_config =
            build_strategy_config(pack).map_err(|e| EngineError::new(e.message().to_string()))?;
        let buy_legs = assemble_buy_legs(&strategy_config);
        let sell_legs = assemble_sell_legs(&strategy_config);
        let now = self.now_ms();
        let fa_keys: FactorKeySet =
            FactorKeySet::from_strings(self.ports.fa.get_factor_keys(now).into_iter());
        let available = get_available_factor_ids_from(&fa_keys);
        let pre_buy = richer_strategy::strategy::pre_buy_baseline_key_set();
        let gmgn = richer_strategy::strategy::gmgn_baseline_key_set();
        let mut engine = StrategyEngine::new();
        let mut all_legs = buy_legs.clone();
        all_legs.extend(sell_legs.iter().cloned());
        engine
            .load_strategies(&all_legs, Some(&available), Some(&pre_buy), Some(&gmgn))
            .map_err(|e| EngineError::new(e.message().to_string()))?;
        self.strategy_engine = engine;
        self.cumulative_loss_lock_pct =
            crate::r#abstract::strategy_pack::cumulative_loss_lock_pct(&strategy_config);

        // FA preFilter (default on)
        if !matches!(self.ws_merged.get("faPreFilter"), Some(Value::Bool(false))) {
            let mut ranges = Vec::new();
            for leg in &buy_legs {
                if let Some(cond) = leg.prop("condition").as_str() {
                    if let Some(ar) = ConditionEvaluator::extract_buy_range_from_condition(
                        richer_strategy::condition_evaluator::ConditionInput::Str(cond),
                    ) {
                        ranges.push(richer_fa::prefilter::AgeRange::from_number_bounds(
                            ar.min_age_minutes.unwrap_or(f64::NEG_INFINITY),
                            ar.max_age_minutes.unwrap_or(f64::INFINITY),
                        ));
                    }
                }
            }
            if ranges.is_empty() {
                self.log_info(&tag, "FA preFilter 开启但无可提取 age 区间（不启用）");
            } else {
                let msg = format!("FA preFilter 已启用（{} 个 age 区间）", ranges.len());
                self.ports.fa.set_pre_filter(Some(ranges));
                self.log_info(&tag, &msg);
            }
        }

        self.buy_amount_cfg = BuyAmountConfig::from_experiment_config(&self.experiment_config);
        self.trade_amount = parse_trade_amount(&self.experiment_config);
        let card = parse_card_config(&self.experiment_config);
        self.per_card_bnb = card.per_card_bnb;
        self.cards_enabled = card.cards_enabled;
        self.stop_loss = parse_stop_loss_config(&self.experiment_config);

        let sell_jsv: Vec<JsVal> = self
            .strategy_engine
            .strategies()
            .iter()
            .filter(|s| s.is_sell())
            .map(|s| JsVal::from_json_value(&s.to_fixture_json()))
            .collect();
        let stall_legs: Vec<JsVal> = sell_jsv
            .iter()
            .filter(|l| is_stall_sell_leg(Some(l)))
            .cloned()
            .collect();
        self.sell_legs = sell_jsv;
        self.sell_leg_scan_enabled = !self.sell_legs.is_empty();

        // G4 startup summary (live cutover runbook assertions): strategy pack
        // resolution, card config, point-type activation, gate modules and
        // debounce parameters in one line. Roster counts are logged by the
        // roster loader lines separately (JS live parity).
        {
            let pack_id = self
                .experiment_config
                .get("strategyId")
                .and_then(|v| v.as_str())
                .unwrap_or("(none)");
            let (pack_name, pack_version, modules_str) = match self.strategy_resolved.as_ref() {
                Some(sr) => (
                    sr.prop("name").js_to_string(),
                    sr.prop("version").js_to_string(),
                    serde_json::to_string(&jsval_to_json(&sr.prop("modules")))
                        .unwrap_or_else(|_| "{}".to_string()),
                ),
                None => ("(none)".to_string(), "(none)".to_string(), "null".to_string()),
            };
            let (pt_active, pt_total) = match self.point_types.point_type_active_by_id.as_ref() {
                Some(m) => (
                    m.entries().iter().filter(|(_, v)| v.js_truthy()).count(),
                    m.entries().len(),
                ),
                None => (0, 0),
            };
            let sell_pt_active = self
                .point_types
                .sell_point_type_active_by_id
                .as_ref()
                .map(|m| m.entries().iter().filter(|(_, v)| v.js_truthy()).count())
                .unwrap_or(0);
            let per_card = match self.per_card_bnb {
                Some(v) if v.is_finite() => format!("{}", v),
                _ => "null".to_string(),
            };
            let summary = format!(
                "🚀 启动摘要 | 策略包={} v{} ({}) | 买腿={} 卖腿={} | 卡牌={} perCardBNB={} | 点位类型激活={}/{} 停用专属腿={} | 卖出点位类型激活={} | 前提确认={} | 平台={} | debounce={}ms/{}ms | modules={}",
                pack_name,
                pack_version,
                pack_id,
                buy_legs.len(),
                sell_legs.len(),
                self.cards_enabled,
                per_card,
                pt_active,
                pt_total,
                self.point_types.point_type_disabled_legs.len(),
                sell_pt_active,
                self.premise_enabled,
                self.platforms.join("+"),
                self.ws.signal_debounce_ms,
                self.ws.signal_debounce_max_wait_ms,
                modules_str,
            );
            self.log_info(&tag, &summary);
        }
        self.stalled_sell_leg_scan_enabled = !stall_legs.is_empty();
        let mut stalled_after = 45.0f64;
        for leg in &stall_legs {
            if let JsVal::Number(n) = leg.prop("stalledScanAfterSec") {
                if n.is_finite() && n > 0.0 {
                    stalled_after = n;
                    break;
                }
            }
        }
        self.stalled_scan_after_sec = stalled_after;
        let sell_scan_sec = self
            .experiment_config
            .get("sellScanIntervalSec")
            .map(crate::config::to_js_number)
            .filter(|n| n.is_finite() && *n > 0.0)
            .unwrap_or(30.0);
        self.holdings_scan_ms = self
            .stop_loss
            .scan_interval_ms
            .unwrap_or(sell_scan_sec * 1000.0);
        self.sell_leg_stall_ms = 60000.0;

        let bc_raw = self
            .strategy_definition
            .as_ref()
            .map(|d| d.prop("burstCooldown"));
        self.burst_cooldown = match bc_raw {
            Some(v) if v.js_truthy() => Some(parse_burst_cooldown_config(&v)),
            _ => None,
        };
        if self.burst_cooldown.is_some() {
            self.ports.fa.set_burst_crew_ring_enabled(true);
        }

        // 25-27 second-level drivers registered at initialize time (JS setInterval at init)
        if self.stalled_sell_leg_scan_enabled {
            self.register_interval("stalledSellLegs", 1000.0);
        }
        if self.burst_cooldown.is_some() {
            self.register_interval("burstCooldown", 1000.0);
        }
        if self.premise_enabled {
            self.register_interval("premiseExit", 1000.0);
        }
        // 29. live execution layer (must precede restart recovery)
        if self.is_live() {
            self.initialize_live_trader()?;
        }
        // 30. restart recovery
        if self.is_live() {
            self.load_holdings_live()?;
        } else {
            self.load_holdings_virtual();
        }
        Ok(())
    }

    // ── start / stop ──

    pub fn start(&mut self) -> Result<(), EngineError> {
        if !self.initialized {
            return Err(EngineError::new("引擎未初始化，请先调用 initialize()"));
        }
        if self.status == EngineStatus::Running {
            let tag = self.exp_tag();
            self.log_warn(&tag, "引擎已在运行中");
            return Ok(());
        }
        self.status = EngineStatus::Running;
        self.is_stopped = false;
        self.bridge_pump_halted = false;
        self.update_experiment_status("running");
        let tag = self.exp_tag();
        self.log_info(&tag, "引擎启动");
        // Seed bridge TokenPool mirror with tokens recovered before start
        // (restart holdings) so their ticks still emit updatePrice ops.
        self.seed_collector_token_pool_mirror();
        if let Err(e) = self.run_main_loop() {
            // Fail-loud startup: collector start failure must not leave the
            // engine silently "running" without collectors (QA M5 N2).
            self.is_stopped = true;
            self.bridge_pump_halted = true;
            self.status = EngineStatus::Stopped;
            return Err(e);
        }
        Ok(())
    }

    pub fn stop(&mut self) {
        if self.is_stopped {
            return;
        }
        self.bridge_pump_halted = true;
        self.flush_token_lifecycle_all();
        let tag = self.exp_tag();
        let handles: Vec<TimerHandle> = self.intervals.values().copied().collect();
        for h in handles {
            self.ports.timer.clear_timeout(h);
            self.engine_tasks.remove(&h);
        }
        self.intervals.clear();
        self.buy_debouncer
            .clear_all_with_scheduler(&mut *self.ports.timer);
        self.sell_confirm_debouncer
            .clear_all_with_scheduler(&mut *self.ports.timer);
        if let Some(w) = self.ports.event_writer.as_mut() {
            if let Err(e) = w.stop() {
                self.log_error(&tag, &format!("eventWriter 停止失败: {e}"));
            }
        }
        if let Some(r) = self.ports.sender_resolver.as_mut() {
            if let Err(e) = r.stop() {
                self.log_error(&tag, &format!("senderResolver 停止失败: {e}"));
            }
        }
        {
            let mut collectors = self.collectors_rc.borrow_mut();
            for c in collectors.iter_mut() {
                if let Err(e) = c.stop() {
                    let label = c.platform_label().to_string();
                    self.log_error(&tag, &format!("collector({label}) 停止失败: {e}"));
                }
            }
            collectors.clear();
        }
        if let Some(w) = self.ports.external_watcher.as_mut() {
            if let Err(e) = w.stop() {
                self.log_error(&tag, &format!("外盘 watcher 停止失败: {e}"));
            }
        }
        self.ports.external_watcher = None;
        self.external_market_enabled = false;
        self.external_market_disabled = false;
        self.external_managed_tokens.clear();
        self.external_trailing_states.clear();
        self.external_watch_info.clear();
        self.external_alerted.clear();
        // DIV-M4-001: stop clears degraded/retry state (pending set intentionally kept).
        self.external_market_degraded = false;
        self.external_retry_attempts = 0;
        self.external_retry_failures = 0;
        self.external_last_error = None;
        self.external_degraded_alerted = false;
        self.ports.fa.set_market_feed_enabled(false);
        self.buy_signal_throttle.clear();
        self.is_stopped = true;
        self.status = EngineStatus::Stopped;
        self.log_info(&tag, "引擎停止 totalTrades=undefined");
        self.create_portfolio_snapshot();
        self.update_experiment_status("stopped");
        let msg = format!(
            "🛑 引擎已停止: 实验 {} metrics=factorsUpdated:{} debounceFired:{}",
            self.experiment_id, self.metrics.factors_updated_count, self.metrics.debounce_fired
        );
        self.log_info(&tag, &msg);
    }

    pub fn get_stats(&mut self) -> Value {
        let mut engine = Map::new();
        engine.insert("id".into(), Value::String(self.engine_id.clone()));
        engine.insert("mode".into(), Value::String(self.mode.as_str().to_string()));
        engine.insert(
            "status".into(),
            Value::String(self.status.as_str().to_string()),
        );
        engine.insert("loopCount".into(), Value::from(self.loop_count));
        engine.insert("isLive".into(), Value::Bool(self.is_live()));
        engine.insert(
            "walletAddress".into(),
            if self.is_live() {
                self.wallet_address
                    .clone()
                    .map(Value::String)
                    .unwrap_or(Value::Null)
            } else {
                Value::Null
            },
        );
        let bnb_usd = self.get_bnb_usd();
        engine.insert(
            "bnbUsd".into(),
            if self.is_live() {
                serde_json::json!(bnb_usd)
            } else {
                Value::Null
            },
        );
        engine.insert(
            "sellCooldown".into(),
            if self.is_live() {
                Value::from(self.sell_cooldown_until.len() as i64)
            } else {
                Value::from(0)
            },
        );
        let mut metrics = Map::new();
        // JS metrics object key order; trade/signal counters are never
        // incremented by the JS engine → remain 0 (OQ-M5-6 quirk).
        metrics.insert("totalTrades".into(), Value::from(0));
        metrics.insert("successfulTrades".into(), Value::from(0));
        metrics.insert("failedTrades".into(), Value::from(0));
        metrics.insert("totalSignals".into(), Value::from(0));
        metrics.insert("executedSignals".into(), Value::from(0));
        metrics.insert(
            "factorsUpdatedCount".into(),
            Value::from(self.metrics.factors_updated_count),
        );
        metrics.insert(
            "lastFactorsUpdatedAt".into(),
            self.metrics
                .last_factors_updated_at
                .map(Value::from)
                .unwrap_or(Value::Null),
        );
        metrics.insert(
            "lastBuyEvalAt".into(),
            self.metrics.last_buy_eval_at.map(Value::from).unwrap_or(Value::Null),
        );
        metrics.insert(
            "debounceFired".into(),
            Value::from(self.metrics.debounce_fired),
        );
        metrics.insert(
            "debounceSuppressed".into(),
            Value::from(self.metrics.debounce_suppressed),
        );
        metrics.insert(
            "buySignalThrottled".into(),
            Value::from(self.metrics.buy_signal_throttled),
        );
        let collectors: Vec<Value> = {
            let collectors_list = self.collectors_rc.borrow();
            collectors_list
                .iter()
                .map(|c| {
                    let mut m = Map::new();
                    m.insert(
                        "platform".into(),
                        Value::String(c.platform_label().to_string()),
                    );
                    m.insert(
                        "lastMessageAt".into(),
                        c.get_last_message_at()
                            .map(Value::from)
                            .unwrap_or(Value::Null),
                    );
                    m.insert(
                        "stats".into(),
                        c.get_stats().unwrap_or(Value::Null),
                    );
                    Value::Object(m)
                })
                .collect()
        };
        let mut root = Map::new();
        root.insert("engine".into(), Value::Object(engine));
        root.insert("metrics".into(), Value::Object(metrics));
        root.insert("collectors".into(), Value::Array(collectors));
        root.insert(
            "senderResolver".into(),
            self.ports
                .sender_resolver
                .as_ref()
                .and_then(|r| r.stats())
                .unwrap_or(Value::Null),
        );
        root.insert(
            "eventWriter".into(),
            self.ports
                .event_writer
                .as_ref()
                .and_then(|w| w.stats())
                .unwrap_or(Value::Null),
        );
        root.insert(
            "factorAggregator".into(),
            self.ports.fa.stats().unwrap_or(Value::Null),
        );
        root.insert("tokenPool".into(), self.token_pool.get_stats().to_json());
        root.insert(
            "debouncePending".into(),
            Value::from(self.buy_debouncer.size() as i64),
        );
        let sell_debounce = {
            let mut m = Map::new();
            m.insert(
                "pending".into(),
                Value::from(self.sell_confirm_debouncer.size() as i64),
            );
            let st = self.sell_confirm_debouncer.stats();
            m.insert("fired".into(), Value::from(st.fired as i64));
            m.insert("suppressed".into(), Value::from(st.suppressed as i64));
            m.insert("forceFired".into(), Value::from(st.force_fired as i64));
            m.insert("deduped".into(), Value::from(st.deduped as i64));
            Value::Object(m)
        };
        root.insert("sellDebounce".into(), sell_debounce);
        root.insert("buying".into(), Value::from(self.buying_tokens.len() as i64));
        root.insert(
            "selling".into(),
            Value::from(self.selling_tokens.len() as i64),
        );
        root.insert(
            "tokenLocks".into(),
            Value::from(self.token_locks.len() as i64),
        );
        root.insert("wssDownFlagged".into(), Value::Bool(self.wss_down_flagged));
        let balance = self.current_balance();
        root.insert("balance".into(), serde_json::json!(balance));
        Value::Object(root)
    }
}

/// Initialization source: an experiment id or a preloaded experiment row.
pub enum ExperimentInit<'a> {
    Id(&'a str),
    Row(&'a Value),
}

fn parse_burst_cooldown_config(raw: &JsVal) -> BurstCooldownConfig {
    let defaults = BURST_COOLDOWN_DEFAULTS;
    let num = |key: &str, fallback: f64| -> f64 {
        match raw.prop(key) {
            JsVal::Number(n) => n,
            _ => fallback,
        }
    };
    BurstCooldownConfig {
        check1_sec: num("check1Sec", defaults.check1_sec),
        check1_min_absorb_bnb: num("check1MinAbsorbBnb", defaults.check1_min_absorb_bnb),
        check2_confirm_sec: num("check2ConfirmSec", defaults.check2_confirm_sec),
        check2_sec: num("check2Sec", defaults.check2_sec),
        check2_min_absorb_bnb: num("check2MinAbsorbBnb", defaults.check2_min_absorb_bnb),
    }
}

fn token_core_jsval(
    token: &PoolToken,
    extra_before: Vec<(String, JsVal)>,
    extra_after: Vec<(String, JsVal)>,
) -> JsVal {
    let mut entries: Vec<(String, JsVal)> = extra_before;
    entries.extend(vec![
        ("token".into(), JsVal::String(token.token.clone())),
        (
            "symbol".into(),
            token
                .symbol
                .clone()
                .map(JsVal::String)
                .unwrap_or(JsVal::Null),
        ),
        (
            "name".into(),
            token.name.clone().map(JsVal::String).unwrap_or(JsVal::Null),
        ),
        ("chain".into(), JsVal::String(token.chain.clone())),
        ("platform".into(), JsVal::String(token.platform.clone())),
        ("createdAt".into(), JsVal::Number(token.created_at)),
        (
            "creatorAddress".into(),
            token
                .creator_address
                .clone()
                .map(JsVal::String)
                .unwrap_or(JsVal::Null),
        ),
    ]);
    if let Some(bt) = token.buy_time {
        entries.push(("buyTime".into(), JsVal::Number(bt)));
    }
    if let Some(bp) = token.buy_price {
        entries.push(("buyPrice".into(), JsVal::Number(bp)));
    }
    entries.push(("status".into(), JsVal::String(token.status.clone())));
    entries.extend(extra_after);
    JsVal::object_from(entries)
}

// Shared helper exports used by sibling modules.

pub fn factor_map_to_jsval(map: &FactorMap) -> JsVal {
    // Direct one-pass FactorMap -> JsVal (identical to the historical
    // adapter_for_frame + factor_results_to_jsval composition: same key
    // order, same JsValue->JsVal value mapping, without the intermediate
    // FactorResults allocation).
    let mut entries: Vec<(String, JsVal)> = Vec::with_capacity(map.fields.len());
    for (key, value) in map.fields.iter() {
        let converted = match value {
            FactorValue::Number(n) => JsVal::Number(*n),
            FactorValue::Bool(b) => JsVal::Bool(*b),
            FactorValue::Str(s) => JsVal::String((*s).to_string()),
            FactorValue::StrOwned(s) => JsVal::String(s.clone()),
            FactorValue::Null => JsVal::Null,
            FactorValue::Undefined => JsVal::Undefined,
        };
        entries.push((key.as_ref().to_string(), converted));
    }
    JsVal::object_from(entries)
}

pub fn factor_results_to_jsval(results: &FactorResults) -> JsVal {
    match results {
        FactorResults::Object(obj) => JsVal::object_from(
            obj.iter()
                .map(|(k, v)| (k.as_ref().to_string(), JsVal::from_js_value(v)))
                .collect(),
        ),
        FactorResults::Map(entries) => JsVal::object_from(
            entries
                .iter()
                .map(|(k, v)| {
                    (
                        JsVal::from_js_value(k).js_to_string(),
                        JsVal::from_js_value(v),
                    )
                })
                .collect(),
        ),
        FactorResults::Null => JsVal::Null,
        FactorResults::Undefined => JsVal::Undefined,
        FactorResults::Other(v) => JsVal::from_js_value(v),
    }
}

/// Convert a JsVal into DB-safe JSON (JS `JSON.stringify` semantics for
/// objects/arrays: object properties with `undefined` are omitted, array
/// slots with `undefined` become `null`, non-finite numbers → null; `Null` is
/// preserved. Top-level `Undefined` maps to `Null` so DB payloads stay
/// JSON-safe).
pub fn jsval_to_json(v: &JsVal) -> Value {
    match v {
        JsVal::Undefined => Value::Null,
        JsVal::Null => Value::Null,
        JsVal::Bool(b) => Value::Bool(*b),
        JsVal::Number(n) => {
            if n.is_finite() {
                serde_json::Number::from_f64(*n)
                    .map(Value::Number)
                    .unwrap_or(Value::Null)
            } else {
                Value::Null
            }
        }
        JsVal::String(s) => Value::String(s.clone()),
        JsVal::Array(items) => Value::Array(items.iter().map(jsval_to_json).collect()),
        JsVal::Object(entries) => {
            let mut m = Map::new();
            for (k, v) in entries.iter() {
                if matches!(v, JsVal::Undefined) {
                    continue;
                }
                m.insert(k.clone(), jsval_to_json(v));
            }
            Value::Object(m)
        }
    }
}

/// Explicit snapshot template of JS `FactorBuilder.buildFactorValuesForTimeSeries`
/// (source order; 410 unique keys = 413 raw literal assignments minus 3 duplicate
/// targets; 47 direct + 356 `?? null` + 6 `?? 0` + 1 `?? 1`).
#[derive(Clone, Copy)]
enum TplFallback {
    Direct,
    Null,
    Zero,
    One,
}

const TEMPLATE_FACTOR_KEYS: &[(&str, &str, TplFallback)] = &[
    ("age", "age", TplFallback::Direct),
    ("tokenAgeSec", "tokenAgeSec", TplFallback::Null),
    ("sinceFirstTradeSec", "sinceFirstTradeSec", TplFallback::Null),
    ("currentPrice", "currentPrice", TplFallback::Direct),
    ("collectionPrice", "firstPrice", TplFallback::Direct),
    ("launchPrice", "firstPrice", TplFallback::Direct),
    ("firstPrice", "firstPrice", TplFallback::Direct),
    ("earlyReturn", "earlyReturn", TplFallback::Direct),
    ("riseSpeed", "riseSpeed", TplFallback::Direct),
    ("buyPrice", "buyPrice", TplFallback::Direct),
    ("holdDuration", "holdDuration", TplFallback::Direct),
    ("realHoldDuration", "realHoldDuration", TplFallback::Null),
    ("buySignalAt", "buySignalAt", TplFallback::Null),
    ("buyExecutedAt", "buyExecutedAt", TplFallback::Null),
    ("buyExecutedPriceBnb", "buyExecutedPriceBnb", TplFallback::Null),
    ("peakProfitPct", "peakProfitPct", TplFallback::Null),
    ("buyPriceBnb", "buyPriceBnb", TplFallback::Null),
    ("profitPercent", "profitPercent", TplFallback::Direct),
    ("highestPrice", "highestPrice", TplFallback::Direct),
    ("highestPriceTimestamp", "highestPriceTimestamp", TplFallback::Direct),
    ("drawdownFromHighest", "drawdownFromHighest", TplFallback::Direct),
    ("highestPriceSinceLastBuy", "highestPriceSinceLastBuy", TplFallback::Direct),
    ("drawdownFromHighestSinceLastBuy", "drawdownFromHighestSinceLastBuy", TplFallback::Direct),
    ("secSincePeak", "secSincePeak", TplFallback::Null),
    ("mcapPeakBnb", "mcapPeakBnb", TplFallback::Null),
    ("secSinceMcapPeak", "secSinceMcapPeak", TplFallback::Null),
    ("mcapRiseHalfSec", "mcapRiseHalfSec", TplFallback::Null),
    ("tokenAgeAtMcap40Sec", "tokenAgeAtMcap40Sec", TplFallback::Null),
    ("mcapFromPeakPct", "mcapFromPeakPct", TplFallback::Null),
    ("athVsLaunchPct", "athVsLaunchPct", TplFallback::Null),
    ("bigBuyersCount", "bigBuyersCount", TplFallback::Null),
    ("bigBuyersHeldDust", "bigBuyersHeldDust", TplFallback::Null),
    ("currentVsLaunchPct", "currentVsLaunchPct", TplFallback::Null),
    ("postPeakLowAgeSec", "postPeakLowAgeSec", TplFallback::Null),
    ("reboundFromPostPeakLowPct", "reboundFromPostPeakLowPct", TplFallback::Null),
    ("maxDrawdownFromPeakPct", "maxDrawdownFromPeakPct", TplFallback::Null),
    ("upLegNetBnb", "upLegNetBnb", TplFallback::Null),
    ("waveBuyerStillLongPct", "waveBuyerStillLongPct", TplFallback::Null),
    ("buyTickBnb", "buyTickBnb", TplFallback::Null),
    ("chg5Pct", "chg5Pct", TplFallback::Null),
    ("reboundFromLow5sPct", "reboundFromLow5sPct", TplFallback::Null),
    ("chg10Pct", "chg10Pct", TplFallback::Null),
    ("chg30Pct", "chg30Pct", TplFallback::Null),
    ("priceMa60SlopePct", "priceMa60SlopePct", TplFallback::Null),
    ("riseLegSec", "riseLegSec", TplFallback::Null),
    ("surgeStartSec", "surgeStartSec", TplFallback::Null),
    ("riseLegAmplPct", "riseLegAmplPct", TplFallback::Null),
    ("riseConcentrationPct", "riseConcentrationPct", TplFallback::Null),
    ("riseConcentrationEndPct", "riseConcentrationEndPct", TplFallback::Null),
    ("launchPullbackN", "launchPullbackN", TplFallback::Null),
    ("launchMaxPullbackPct", "launchMaxPullbackPct", TplFallback::Null),
    ("riseLegStartVsFirstPct", "riseLegStartVsFirstPct", TplFallback::Null),
    ("riseLegTailJumpSharePct", "riseLegTailJumpSharePct", TplFallback::Null),
    ("swingDirSwitchN", "swingDirSwitchN", TplFallback::Null),
    ("tradedBlkChg5Pct", "tradedBlkChg5Pct", TplFallback::Null),
    ("tradedBlkChg10Pct", "tradedBlkChg10Pct", TplFallback::Null),
    ("tradedBlkChg20Pct", "tradedBlkChg20Pct", TplFallback::Null),
    ("tradedBlkConcPct", "tradedBlkConcPct", TplFallback::Null),
    ("tradedBlkCount", "tradedBlkCount", TplFallback::Null),
    ("tokenAgeSecSinceFirstBigBuy05", "tokenAgeSecSinceFirstBigBuy05", TplFallback::Null),
    ("tradedBlkCountSinceFirstBigBuy05", "tradedBlkCountSinceFirstBigBuy05", TplFallback::Null),
    ("tradesPerSecSinceFirstBigBuy05", "tradesPerSecSinceFirstBigBuy05", TplFallback::Null),
    ("minMaxBlockSpanSinceFirstBigBuy05", "minMaxBlockSpanSinceFirstBigBuy05", TplFallback::Null),
    ("launchToFirstBigBuy05Sec", "launchToFirstBigBuy05Sec", TplFallback::Null),
    ("buyVolumeBnbSinceFirstBigBuy05", "buyVolumeBnbSinceFirstBigBuy05", TplFallback::Null),
    ("tokenAgeSecSinceFirstBigBuy08", "tokenAgeSecSinceFirstBigBuy08", TplFallback::Null),
    ("tradedBlkCountSinceFirstBigBuy08", "tradedBlkCountSinceFirstBigBuy08", TplFallback::Null),
    ("tradesPerSecSinceFirstBigBuy08", "tradesPerSecSinceFirstBigBuy08", TplFallback::Null),
    ("minMaxBlockSpanSinceFirstBigBuy08", "minMaxBlockSpanSinceFirstBigBuy08", TplFallback::Null),
    ("launchToFirstBigBuy08Sec", "launchToFirstBigBuy08Sec", TplFallback::Null),
    ("buyVolumeBnbSinceFirstBigBuy08", "buyVolumeBnbSinceFirstBigBuy08", TplFallback::Null),
    ("gmgnRouterBuySharePct", "gmgnRouterBuySharePct", TplFallback::Null),
    ("buyCountRatioPct", "buyCountRatioPct", TplFallback::Null),
    ("washWalletCount", "washWalletCount", TplFallback::Null),
    ("splitBuyBnb90", "splitBuyBnb90", TplFallback::Null),
    ("legMaxGapSec", "legMaxGapSec", TplFallback::Null),
    ("legGapRatioPct", "legGapRatioPct", TplFallback::Null),
    ("legPreGapBuyBnb", "legPreGapBuyBnb", TplFallback::Null),
    ("legPostGapBuyBnb", "legPostGapBuyBnb", TplFallback::Null),
    ("legPrePostBuyRatioPct", "legPrePostBuyRatioPct", TplFallback::Null),
    ("splitBuyWallets90", "splitBuyWallets90", TplFallback::Null),
    ("splitBuySharePct90", "splitBuySharePct90", TplFallback::Null),
    ("fallLegSec", "fallLegSec", TplFallback::Null),
    ("fallLegDepthPct", "fallLegDepthPct", TplFallback::Null),
    ("maxTickGapSec", "maxTickGapSec", TplFallback::Null),
    ("maxTickGapAfter20TradesSec", "maxTickGapAfter20TradesSec", TplFallback::Null),
    ("secSinceLastLongTickGap", "secSinceLastLongTickGap", TplFallback::Null),
    ("maxBlockRisePct", "maxBlockRisePct", TplFallback::Null),
    ("recentMaxBlockRisePct", "recentMaxBlockRisePct", TplFallback::Null),
    ("famousParticipantWallets", "famousParticipantWallets", TplFallback::Null),
    ("entryBundleBuyClusters", "entryBundleBuyClusters", TplFallback::Null),
    ("entryBundlePairGapSec", "entryBundlePairGapSec", TplFallback::Null),
    ("secSinceEntrySmallSellBundle", "secSinceEntrySmallSellBundle", TplFallback::Null),
    ("entrySmallSellBundleWallets", "entrySmallSellBundleWallets", TplFallback::Zero),
    ("crowdWallets30s", "crowdWallets30s", TplFallback::Null),
    ("buyCount60s", "buyCount60s", TplFallback::Null),
    ("tinyBuySharePct60s", "tinyBuySharePct60s", TplFallback::Null),
    ("fallLegSecAfterEntry", "fallLegSecAfterEntry", TplFallback::Null),
    ("fallLegDepthPctAfterEntry", "fallLegDepthPctAfterEntry", TplFallback::Null),
    ("fallLegSecFlex", "fallLegSecFlex", TplFallback::Null),
    ("fallLegDepthPctFlex", "fallLegDepthPctFlex", TplFallback::Null),
    ("fallLegSecFlexAfterEntry", "fallLegSecFlexAfterEntry", TplFallback::Null),
    ("fallLegDepthPctFlexAfterEntry", "fallLegDepthPctFlexAfterEntry", TplFallback::Null),
    ("maxBlockBuyBnb", "maxBlockBuyBnb", TplFallback::Null),
    ("dumpingBuyerMaxBuyBnb", "dumpingBuyerMaxBuyBnb", TplFallback::Null),
    ("dumpingBuyerLastSellSec", "dumpingBuyerLastSellSec", TplFallback::Null),
    ("fallLegMaxDrop3sPct", "fallLegMaxDrop3sPct", TplFallback::Null),
    ("actTradersPerBnb", "actTradersPerBnb", TplFallback::Null),
    ("actNewTradersRatio", "actNewTradersRatio", TplFallback::Null),
    ("actAvgTradeBnb", "actAvgTradeBnb", TplFallback::Null),
    ("launchConstVsPct", "launchConstVsPct", TplFallback::Null),
    ("launchMinVsFloorPct", "launchMinVsFloorPct", TplFallback::Null),
    ("minVsFirstPricePct", "minVsFirstPricePct", TplFallback::Null),
    ("currentVsFloorPct", "currentVsFloorPct", TplFallback::Null),
    ("launchBigBuyBnb", "launchBigBuyBnb", TplFallback::Null),
    ("preCheatResult", "preCheatResult", TplFallback::Null),
    ("priceBackToAlmostLaunch", "priceBackToAlmostLaunch", TplFallback::Null),
    ("peakMarketCapSinceLastBuy", "peakMarketCapSinceLastBuy", TplFallback::Null),
    ("entryMarketCap", "entryMarketCap", TplFallback::Null),
    ("sinceEntryFamousNearLaunchBuys", "sinceEntryFamousNearLaunchBuys", TplFallback::Null),
    ("sinceEntryFamousNearLaunchBuyBnb", "sinceEntryFamousNearLaunchBuyBnb", TplFallback::Null),
    ("sinceEntryFamousLaunchZoneBuyBnb", "sinceEntryFamousLaunchZoneBuyBnb", TplFallback::Null),
    ("sinceEntryFamousLaunchZoneSellBnb", "sinceEntryFamousLaunchZoneSellBnb", TplFallback::Null),
    ("sinceEntryFamousLaunchZoneNetBnb", "sinceEntryFamousLaunchZoneNetBnb", TplFallback::Null),
    ("sinceEntryEqualBundleWallets", "sinceEntryEqualBundleWallets", TplFallback::Null),
    ("sinceLastFamousBigBuySec", "sinceLastFamousBigBuySec", TplFallback::Null),
    ("recentFamousSellBnb", "recentFamousSellBnb", TplFallback::Null),
    ("famousCopyWalletCircPct", "famousCopyWalletCircPct", TplFallback::Null),
    ("famousSellPendingSec", "famousSellPendingSec", TplFallback::Null),
    ("sinceLastFamousAnyBuySec", "sinceLastFamousAnyBuySec", TplFallback::Null),
    ("sinceLastSmartBigBuySec", "sinceLastSmartBigBuySec", TplFallback::Null),
    ("recentSmartSellBnb", "recentSmartSellBnb", TplFallback::Null),
    ("smartCopyWalletCircPct", "smartCopyWalletCircPct", TplFallback::Null),
    ("sinceLastSmartAnyBuySec", "sinceLastSmartAnyBuySec", TplFallback::Null),
    ("smartBigPosRemainPct", "smartBigPosRemainPct", TplFallback::Null),
    ("smartBigPosWallets", "smartBigPosWallets", TplFallback::Null),
    ("famousScalperBuyN", "famousScalperBuyN", TplFallback::Null),
    ("famousScalperBuyBnb", "famousScalperBuyBnb", TplFallback::Null),
    ("famousScalperHoldSharePct", "famousScalperHoldSharePct", TplFallback::Null),
    ("famousScalperSinceBuySec", "famousScalperSinceBuySec", TplFallback::Null),
    ("famousSwingBuyN", "famousSwingBuyN", TplFallback::Null),
    ("famousSwingBuyBnb", "famousSwingBuyBnb", TplFallback::Null),
    ("famousSwingHoldSharePct", "famousSwingHoldSharePct", TplFallback::Null),
    ("famousSwingSinceBuySec", "famousSwingSinceBuySec", TplFallback::Null),
    ("famousHolderBuyN", "famousHolderBuyN", TplFallback::Null),
    ("famousHolderBuyBnb", "famousHolderBuyBnb", TplFallback::Null),
    ("famousHolderHoldSharePct", "famousHolderHoldSharePct", TplFallback::Null),
    ("famousHolderSinceBuySec", "famousHolderSinceBuySec", TplFallback::Null),
    ("famousPartialBuyN", "famousPartialBuyN", TplFallback::Null),
    ("famousPartialBuyBnb", "famousPartialBuyBnb", TplFallback::Null),
    ("famousPartialHoldSharePct", "famousPartialHoldSharePct", TplFallback::Null),
    ("famousPartialSinceBuySec", "famousPartialSinceBuySec", TplFallback::Null),
    ("machineNetBuy180", "machineNetBuy180", TplFallback::Null),
    ("idleSecSinceLastSubstantialTick", "idleSecSinceLastSubstantialTick", TplFallback::Null),
    ("highestHolderCountSinceLastBuy", "highestHolderCountSinceLastBuy", TplFallback::Direct),
    ("holderDrawdownFromHighestSinceLastBuy", "holderDrawdownFromHighestSinceLastBuy", TplFallback::Direct),
    ("txVolumeU24h", "txVolumeU24h", TplFallback::Direct),
    ("holders", "holders", TplFallback::Direct),
    ("holdersExDust", "holdersExDust", TplFallback::Null),
    ("gmgnUserPct", "gmgnUserPct", TplFallback::Null),
    ("buyVolumeBnb", "buyVolumeBnb", TplFallback::Null),
    ("buyWallets", "buyWallets", TplFallback::Null),
    ("buyVolumeBnbExSybil", "buyVolumeBnbExSybil", TplFallback::Null),
    ("holdersExSybil", "holdersExSybil", TplFallback::Null),
    ("tvl", "tvl", TplFallback::Direct),
    ("fdv", "fdv", TplFallback::Direct),
    ("marketCap", "marketCap", TplFallback::Direct),
    ("trendCV", "trendCV", TplFallback::Direct),
    ("trendPriceUp", "trendPriceUp", TplFallback::Direct),
    ("trendMedianUp", "trendMedianUp", TplFallback::Direct),
    ("trendStrengthScore", "trendStrengthScore", TplFallback::Direct),
    ("trendTotalReturn", "trendTotalReturn", TplFallback::Direct),
    ("trendRiseRatio", "trendRiseRatio", TplFallback::Direct),
    ("trendSlope", "trendSlope", TplFallback::Direct),
    ("trendDataPoints", "trendDataPoints", TplFallback::Direct),
    ("trendRecentDownCount", "trendRecentDownCount", TplFallback::Direct),
    ("trendRecentDownRatio", "trendRecentDownRatio", TplFallback::Direct),
    ("trendConsecutiveDowns", "trendConsecutiveDowns", TplFallback::Direct),
    ("trendDrawdownFromWindowHigh", "trendDrawdownFromWindowHigh", TplFallback::Direct),
    ("holderTrendCV", "holderTrendCV", TplFallback::Direct),
    ("holderTrendHolderCountUp", "holderTrendHolderCountUp", TplFallback::Direct),
    ("holderTrendMedianUp", "holderTrendMedianUp", TplFallback::Direct),
    ("holderTrendStrengthScore", "holderTrendStrengthScore", TplFallback::Direct),
    ("holderTrendGrowthRatio", "holderTrendGrowthRatio", TplFallback::Direct),
    ("holderTrendRiseRatio", "holderTrendRiseRatio", TplFallback::Direct),
    ("holderTrendRecent4RiseCount", "holderTrendRecent4RiseCount", TplFallback::Null),
    ("holderTrendSlope", "holderTrendSlope", TplFallback::Direct),
    ("holderTrendDataPoints", "holderTrendDataPoints", TplFallback::Direct),
    ("holderTrendRecentDecreaseCount", "holderTrendRecentDecreaseCount", TplFallback::Direct),
    ("holderTrendRecentDecreaseRatio", "holderTrendRecentDecreaseRatio", TplFallback::Direct),
    ("holderTrendConsecutiveDecreases", "holderTrendConsecutiveDecreases", TplFallback::Direct),
    ("holderTrendSlopeExSniper", "holderTrendSlopeExSniper", TplFallback::Direct),
    ("holderTrendDataPointsExSniper", "holderTrendDataPointsExSniper", TplFallback::Direct),
    ("holderRecent4BlockNetChange", "holderRecent4BlockNetChange", TplFallback::Null),
    ("holderFastDrawdownHit", "holderFastDrawdownHit", TplFallback::Null),
    ("holderFastDrawdownAbs", "holderFastDrawdownAbs", TplFallback::Null),
    ("holderFastDrawdownDropBlocks", "holderFastDrawdownDropBlocks", TplFallback::Null),
    ("holderFastDrawdownRecoveryBlocks", "holderFastDrawdownRecoveryBlocks", TplFallback::Null),
    ("holderFastDrawdownRecoveryMs", "holderFastDrawdownRecoveryMs", TplFallback::Null),
    ("holderFastDrawdownReboundJump", "holderFastDrawdownReboundJump", TplFallback::Null),
    ("tweetAuthorType", "tweetAuthorType", TplFallback::Zero),
    ("dataCollectionRound", "dataCollectionRound", TplFallback::One),
    ("counterpartyOverlapRate", "counterpartyOverlapRate", TplFallback::Null),
    ("counterpartyOverlapVolume", "counterpartyOverlapVolume", TplFallback::Null),
    ("top3HolderShare", "top3HolderShare", TplFallback::Null),
    ("top5HolderShare", "top5HolderShare", TplFallback::Null),
    ("bigHolderPresent", "bigHolderPresent", TplFallback::Null),
    ("bigHolderTotal", "bigHolderTotal", TplFallback::Null),
    ("bigHolderShare", "bigHolderShare", TplFallback::Null),
    ("maxBlockDropPct", "maxBlockDropPct", TplFallback::Null),
    ("recentBlockDropPct", "recentBlockDropPct", TplFallback::Null),
    ("rsi14Sec", "rsi14Sec", TplFallback::Null),
    ("crashSpeedPctPerSec", "crashSpeedPctPerSec", TplFallback::Null),
    ("idleSecSinceLastTick", "idleSecSinceLastTick", TplFallback::Null),
    ("firstBlockBuyShare", "firstBlockBuyShare", TplFallback::Null),
    ("firstBlockBuySupplyPct", "firstBlockBuySupplyPct", TplFallback::Null),
    ("bundle2WalletBnbShareWinPct", "bundle2WalletBnbShareWinPct", TplFallback::Null),
    ("bundle2WalletBnbShareWin32Pct", "bundle2WalletBnbShareWin32Pct", TplFallback::Null),
    ("firstBlockRiseFromLaunchPct", "firstBlockRiseFromLaunchPct", TplFallback::Null),
    ("firstBlockBuyAmountSharePct", "firstBlockBuyAmountSharePct", TplFallback::Null),
    ("firstBlockBuyTotalBnb", "firstBlockBuyTotalBnb", TplFallback::Null),
    ("firstBlockBuyMaxWalletBnb", "firstBlockBuyMaxWalletBnb", TplFallback::Null),
    ("smartBotCount", "smartBotCount", TplFallback::Null),
    ("sniperHolderShare", "sniperHolderShare", TplFallback::Null),
    ("graduationProgress", "graduationProgress", TplFallback::Null),
    ("rsi9Bar5mRt", "rsi9Bar5mRt", TplFallback::Null),
    ("risePct5m", "risePct5m", TplFallback::Null),
    ("riseVel5m", "riseVel5m", TplFallback::Null),
    ("actBuyBnb", "actBuyBnb", TplFallback::Null),
    ("actSellBnb", "actSellBnb", TplFallback::Null),
    ("actNetBnb", "actNetBnb", TplFallback::Null),
    ("actTotalBnb", "actTotalBnb", TplFallback::Null),
    ("actTotalBnb15s", "actTotalBnb15s", TplFallback::Null),
    ("actTotalBnb30s", "actTotalBnb30s", TplFallback::Null),
    ("actTotalBnb60s", "actTotalBnb60s", TplFallback::Null),
    ("actTotalBnb90s", "actTotalBnb90s", TplFallback::Null),
    ("actTotalBnb60Ex15", "actTotalBnb60Ex15", TplFallback::Null),
    ("actTotalBnb90Ex60", "actTotalBnb90Ex60", TplFallback::Null),
    ("actTotalBnb60Ex15Buy", "actTotalBnb60Ex15Buy", TplFallback::Null),
    ("actTotalBnb90Ex60Buy", "actTotalBnb90Ex60Buy", TplFallback::Null),
    ("actTotalBnb300s", "actTotalBnb300s", TplFallback::Null),
    ("anchorTickIsBuy", "anchorTickIsBuy", TplFallback::Null),
    ("anchor15sMaxBuyBnb", "anchor15sMaxBuyBnb", TplFallback::Null),
    ("actTrades", "actTrades", TplFallback::Null),
    ("actTradesPerSec", "actTradesPerSec", TplFallback::Null),
    ("actTradesPerSec30s", "actTradesPerSec30s", TplFallback::Null),
    ("tradedBlkWin30s", "tradedBlkWin30s", TplFallback::Null),
    ("tradedBlkWin60s", "tradedBlkWin60s", TplFallback::Null),
    ("actTraders", "actTraders", TplFallback::Null),
    ("actBuyers", "actBuyers", TplFallback::Null),
    ("actSellers", "actSellers", TplFallback::Null),
    ("actNewTraders", "actNewTraders", TplFallback::Null),
    ("sinceLaunchTrades", "sinceLaunchTrades", TplFallback::Null),
    ("bundledAvgTradeBnb300", "bundledAvgTradeBnb300", TplFallback::Null),
    ("bundledEffBuyers300", "bundledEffBuyers300", TplFallback::Null),
    ("tradesPerSecSinceLaunch", "tradesPerSecSinceLaunch", TplFallback::Null),
    ("blockGapLe1Pct64", "blockGapLe1Pct64", TplFallback::Null),
    ("chg60Pct", "chg60Pct", TplFallback::Null),
    ("chg300Pct", "chg300Pct", TplFallback::Null),
    ("dipActive", "dipActive", TplFallback::Null),
    ("dipTriggerDropPct", "dipTriggerDropPct", TplFallback::Null),
    ("dipPreHighMcap", "dipPreHighMcap", TplFallback::Null),
    ("dipReboundPct", "dipReboundPct", TplFallback::Null),
    ("shakeoutReclaim", "shakeoutReclaim", TplFallback::Null),
    ("mmShapeBrokenSec", "mmShapeBrokenSec", TplFallback::Null),
    ("mmShapeBrokenStrictSec", "mmShapeBrokenStrictSec", TplFallback::Null),
    ("chg3Pct", "chg3Pct", TplFallback::Null),
    ("gmgnProfiledBuyerPct", "gmgnProfiledBuyerPct", TplFallback::Null),
    ("boughtByPointType", "boughtByPointType", TplFallback::Null),
    ("entryActTotalBnb30s", "entryActTotalBnb30s", TplFallback::Null),
    ("entryWeakZhuangShape", "entryWeakZhuangShape", TplFallback::Null),
    ("lastExitKind", "lastExitKind", TplFallback::Null),
    ("secSinceLastExit", "secSinceLastExit", TplFallback::Null),
    ("rebought", "rebought", TplFallback::Null),
    ("lastExitWeakZhuang", "lastExitWeakZhuang", TplFallback::Null),
    ("quietSpanMs", "quietSpanMs", TplFallback::Null),
    ("quietSurgeBuyBnb", "quietSurgeBuyBnb", TplFallback::Null),
    ("quietSurgeSellBnb", "quietSurgeSellBnb", TplFallback::Null),
    ("quietSurgeSec", "quietSurgeSec", TplFallback::Null),
    ("burstStallMs", "burstStallMs", TplFallback::Null),
    ("burstWaveSec", "burstWaveSec", TplFallback::Null),
    ("burstWaveBuyBnb", "burstWaveBuyBnb", TplFallback::Null),
    ("burstWaveSellBnb", "burstWaveSellBnb", TplFallback::Null),
    ("burstWaveBuyN", "burstWaveBuyN", TplFallback::Null),
    ("quietExitVsLaunchPct", "quietExitVsLaunchPct", TplFallback::Null),
    ("firstBigBuyerHoldPct", "firstBigBuyerHoldPct", TplFallback::Null),
    ("quietExitBigBuyers", "quietExitBigBuyers", TplFallback::Null),
    ("quietExitOthersBuyBnb", "quietExitOthersBuyBnb", TplFallback::Null),
    ("quietExitTailBuyBnbEx", "quietExitTailBuyBnbEx", TplFallback::Null),
    ("quietExitEndWithSell", "quietExitEndWithSell", TplFallback::Null),
    ("quietExitLatchHoldPct", "quietExitLatchHoldPct", TplFallback::Null),
    ("tradesNetBuyRatioShortWin", "tradesNetBuyRatioShortWin", TplFallback::Null),
    ("tradesNetBuyShortWinBnb", "tradesNetBuyShortWinBnb", TplFallback::Null),
    ("tradesNetBuyRatioLongWin", "tradesNetBuyRatioLongWin", TplFallback::Null),
    ("bundleClusterSize", "bundleClusterSize", TplFallback::Null),
    ("bundleClusterSharePct", "bundleClusterSharePct", TplFallback::Null),
    ("bundleClusterAmountRatio", "bundleClusterAmountRatio", TplFallback::Null),
    ("bundleClusterEvenGap", "bundleClusterEvenGap", TplFallback::Null),
    ("bundleClusterSameTrader", "bundleClusterSameTrader", TplFallback::Null),
    ("maxBlockBuyCircPct", "maxBlockBuyCircPct", TplFallback::Null),
    ("bundleClusterHoldCircPct", "bundleClusterHoldCircPct", TplFallback::Null),
    ("top2BundleClusterHoldCircPct", "top2BundleClusterHoldCircPct", TplFallback::Null),
    ("top3BundleClusterHoldCircPct", "top3BundleClusterHoldCircPct", TplFallback::Null),
    ("evenClusterHoldCircPct", "evenClusterHoldCircPct", TplFallback::Null),
    ("evenClusterWallets", "evenClusterWallets", TplFallback::Null),
    ("evenClusterGroups", "evenClusterGroups", TplFallback::Null),
    ("launchBundleClusterSize", "launchBundleClusterSize", TplFallback::Null),
    ("launchBundleClusterSharePct", "launchBundleClusterSharePct", TplFallback::Null),
    ("launchEqualClusterWallets", "launchEqualClusterWallets", TplFallback::Null),
    ("launchEqualClusterBnb", "launchEqualClusterBnb", TplFallback::Null),
    ("launchFirstBlockWallets", "launchFirstBlockWallets", TplFallback::Null),
    ("launchFirstWaveWallets", "launchFirstWaveWallets", TplFallback::Null),
    ("launchSellBundleClusterSize", "launchSellBundleClusterSize", TplFallback::Null),
    ("launchBuyBundleWaves", "launchBuyBundleWaves", TplFallback::Null),
    ("launchBuyBundleDominancePct", "launchBuyBundleDominancePct", TplFallback::Null),
    ("launchBundleWaveMinWallets", "launchBundleWaveMinWallets", TplFallback::Null),
    ("launchBundleWaveMaxBnb", "launchBundleWaveMaxBnb", TplFallback::Null),
    ("launchBundleWaveMaxWalletBnb", "launchBundleWaveMaxWalletBnb", TplFallback::Null),
    ("launchFirstSecondBuyBnb", "launchFirstSecondBuyBnb", TplFallback::Null),
    ("launchPostFirstSecondMaxWalletBuyBnb", "launchPostFirstSecondMaxWalletBuyBnb", TplFallback::Null),
    ("tailBuyBnb4s", "tailBuyBnb4s", TplFallback::Null),
    ("tailBuyBnb6s", "tailBuyBnb6s", TplFallback::Null),
    ("prevTickGapBlocks", "prevTickGapBlocks", TplFallback::Null),
    ("prevTickGapSec", "prevTickGapSec", TplFallback::Null),
    ("cheatCrewBuyBnb", "cheatCrewBuyBnb", TplFallback::Null),
    ("cheatCrewWallets", "cheatCrewWallets", TplFallback::Null),
    ("top1HolderCircPct", "top1HolderCircPct", TplFallback::Null),
    ("top2HolderCircPct", "top2HolderCircPct", TplFallback::Null),
    ("top1HolderSupplyPct", "top1HolderSupplyPct", TplFallback::Null),
    ("top2HolderSupplyPct", "top2HolderSupplyPct", TplFallback::Null),
    ("devSelfBuySupplyPct", "devSelfBuySupplyPct", TplFallback::Null),
    ("devHoldSupplyPct", "devHoldSupplyPct", TplFallback::Null),
    ("maxCopyWalletHolderCircPct", "maxCopyWalletHolderCircPct", TplFallback::Null),
    ("famousCopyWalletSupplyPct", "famousCopyWalletSupplyPct", TplFallback::Null),
    ("famousFollowSlotMaxWallets", "famousFollowSlotMaxWallets", TplFallback::Null),
    ("notoriousWalletCircPct", "notoriousWalletCircPct", TplFallback::Null),
    ("notoriousWalletSupplyPct", "notoriousWalletSupplyPct", TplFallback::Null),
    ("sybilClusterHolderCircPct", "sybilClusterHolderCircPct", TplFallback::Null),
    ("platform", "platform", TplFallback::Null),
    ("tradesRouterPct", "tradesRouterPct", TplFallback::Null),
    ("narrativeRating", "narrativeRating", TplFallback::Null),
    ("narrativeRounds", "narrativeRounds", TplFallback::Null),
    ("narrativeRetryDue", "narrativeRetryDue", TplFallback::Null),
    ("issuerAccountState", "issuerAccountState", TplFallback::Null),
    ("gmgnEntryChecked", "gmgnEntryChecked", TplFallback::Zero),
    ("gmgnEntryPresent", "gmgnEntryPresent", TplFallback::Null),
    ("gmgnEntrySmartWallets", "gmgnEntrySmartWallets", TplFallback::Null),
    ("gmgnEntryWhaleWallets", "gmgnEntryWhaleWallets", TplFallback::Null),
    ("gmgnEntryRenownedWallets", "gmgnEntryRenownedWallets", TplFallback::Null),
    ("cheatGrade", "cheatGrade", TplFallback::Null),
    ("cheatUnhealthyGrades", "cheatUnhealthyGrades", TplFallback::Zero),
    ("cheatBlocked", "cheatBlocked", TplFallback::Zero),
    ("factorPreBuyBlocked", "factorPreBuyBlocked", TplFallback::Null),
    ("factorPreBuyReason", "factorPreBuyReason", TplFallback::Null),
    ("cheatEqualAmountSplit", "cheatEqualAmountSplit", TplFallback::Null),
    ("cheatCoordinatedSellBack", "cheatCoordinatedSellBack", TplFallback::Null),
    ("cheatCreatorFrontRun", "cheatCreatorFrontRun", TplFallback::Null),
    ("cheatSellDispersion", "cheatSellDispersion", TplFallback::Null),
    ("cheatStallBurstWave", "cheatStallBurstWave", TplFallback::Null),
    ("cheatAmountTiering", "cheatAmountTiering", TplFallback::Null),
    ("cheatSameBlockBuyWave", "cheatSameBlockBuyWave", TplFallback::Null),
    ("cheatInsiderSupplySell", "cheatInsiderSupplySell", TplFallback::Null),
    ("cheatSlowGrindPump", "cheatSlowGrindPump", TplFallback::Null),
    ("cheatWashPair", "cheatWashPair", TplFallback::Null),
    ("cheatHoldingsBalance", "cheatHoldingsBalance", TplFallback::Null),
    ("cheatBurstSpikeConcentration", "cheatBurstSpikeConcentration", TplFallback::Null),
    ("cheatSpikeBuyPctInBurst", "cheatSpikeBuyPctInBurst", TplFallback::Null),
    ("cheatSpikeHoldPctAll", "cheatSpikeHoldPctAll", TplFallback::Null),
    ("cheatStrongBackerPressure", "cheatStrongBackerPressure", TplFallback::Null),
    ("cheatAnchorBuySellRatio", "cheatAnchorBuySellRatio", TplFallback::Null),
    ("cheatStrongbackerLike", "cheatStrongbackerLike", TplFallback::Zero),
    ("cheatActivityLevel", "cheatActivityLevel", TplFallback::Null),
    ("cheatBundledDominance", "cheatBundledDominance", TplFallback::Null),
    ("cheatSameBlockHoldPct", "cheatSameBlockHoldPct", TplFallback::Null),
    ("cheatEqualBandHoldPct", "cheatEqualBandHoldPct", TplFallback::Null),
    ("cheatWashPairCount", "cheatWashPairCount", TplFallback::Null),
    ("cheatWashPairSellPct", "cheatWashPairSellPct", TplFallback::Null),
    ("cheatWashPairBuyPct", "cheatWashPairBuyPct", TplFallback::Null),
    ("cheatTop1HoldSupplyPct", "cheatTop1HoldSupplyPct", TplFallback::Null),
    ("cheatTop1HoldCircPct", "cheatTop1HoldCircPct", TplFallback::Null),
    ("cheatTop2HoldSupplyPct", "cheatTop2HoldSupplyPct", TplFallback::Null),
    ("cheatTop1Top2HoldSupplyPct", "cheatTop1Top2HoldSupplyPct", TplFallback::Null),
    ("cheatTop1Top2FirstBuyGapSec", "cheatTop1Top2FirstBuyGapSec", TplFallback::Null),
    ("cheatClusterHoldSupplyPct", "cheatClusterHoldSupplyPct", TplFallback::Null),
    ("cheatT1PlusClusterSupplyPct", "cheatT1PlusClusterSupplyPct", TplFallback::Null),
    ("cheatBurstMaxGapSec", "cheatBurstMaxGapSec", TplFallback::Null),
    ("cheatBurstWaveBuyBnb", "cheatBurstWaveBuyBnb", TplFallback::Null),
    ("cheatBurstWaveWallets", "cheatBurstWaveWallets", TplFallback::Null),
    ("cheatNoBuySellPct", "cheatNoBuySellPct", TplFallback::Null),
    ("cheatSameBlockHoldCircPct", "cheatSameBlockHoldCircPct", TplFallback::Null),
    ("cheatEqualBandHoldCircPct", "cheatEqualBandHoldCircPct", TplFallback::Null),
    ("cheatBuyerWalletCount", "cheatBuyerWalletCount", TplFallback::Null),
    ("bpHolderConcentration", "bpHolderConcentration", TplFallback::Null),
    ("cheatInsiderSellPct", "cheatInsiderSellPct", TplFallback::Null),
    ("cheatInsiderSellBuyPct", "cheatInsiderSellBuyPct", TplFallback::Null),
    ("cheatInsiderSellWallets", "cheatInsiderSellWallets", TplFallback::Null),
    ("cheatNoBuySellWalletsExCreator", "cheatNoBuySellWalletsExCreator", TplFallback::Null),
    ("cheatNoBuySellVolumePctExCreator", "cheatNoBuySellVolumePctExCreator", TplFallback::Null),
    ("cheatWashPairCodeLevel", "cheatWashPairCodeLevel", TplFallback::Null),
    ("cheatInsiderSupplyCodeLevel", "cheatInsiderSupplyCodeLevel", TplFallback::Null),
    ("cheatFamousDominancePct", "cheatFamousDominancePct", TplFallback::Null),
    ("cheatFamousDominance", "cheatFamousDominance", TplFallback::Null),
    ("cheatAbnormalBehaviorRatio", "cheatAbnormalBehaviorRatio", TplFallback::Null),
    ("cheatMaxBlockBuyCount", "cheatMaxBlockBuyCount", TplFallback::Null),
    ("cheatMaxBlockBuyPct", "cheatMaxBlockBuyPct", TplFallback::Null),
    ("cheatMaxBlockPreGapSec", "cheatMaxBlockPreGapSec", TplFallback::Null),
    ("cheatSameAmountWalletPct", "cheatSameAmountWalletPct", TplFallback::Null),
    ("cheatCreatorPeakHoldSupplyPct", "cheatCreatorPeakHoldSupplyPct", TplFallback::Null),
    ("cheatExactEqualBlockBuyPct", "cheatExactEqualBlockBuyPct", TplFallback::Null),
    ("cheatRouterEntryBuyPct", "cheatRouterEntryBuyPct", TplFallback::Null),
];

static EXPLICIT_FACTOR_KEYS: std::sync::OnceLock<std::collections::HashSet<&'static str>> =
    std::sync::OnceLock::new();

/// `buildFactorValuesForTimeSeries(factorResults)` — JS explicit snapshot template
/// (`?? null/0/1` defaults, direct keys omitted when missing/undefined, remaining
/// factor keys appended in insertion order; `undefined` properties omitted,
/// explicit nulls preserved).
pub fn build_factor_values_for_time_series(factors: &JsVal) -> Value {
    let JsVal::Object(entries) = factors else {
        return Value::Object(Map::new());
    };
    let mut by_key: std::collections::HashMap<&str, &JsVal> =
        std::collections::HashMap::with_capacity(entries.len());
    for (k, v) in entries.iter() {
        by_key.insert(k.as_str(), v);
    }
    let explicit = EXPLICIT_FACTOR_KEYS.get_or_init(|| {
        TEMPLATE_FACTOR_KEYS
            .iter()
            .map(|(target, _, _)| *target)
            .collect()
    });
    let mut out = Map::new();
    for (target, source, fallback) in TEMPLATE_FACTOR_KEYS.iter() {
        let src = by_key.get(source).copied();
        let non_null = match src {
            Some(v) if !matches!(v, JsVal::Null | JsVal::Undefined) => Some(v),
            _ => None,
        };
        let value = match fallback {
            TplFallback::Direct => match src {
                Some(v) if !matches!(v, JsVal::Undefined) => Some(jsval_to_json(v)),
                _ => None,
            },
            TplFallback::Null => Some(match non_null {
                Some(v) => jsval_to_json(v),
                None => Value::Null,
            }),
            TplFallback::Zero => Some(match non_null {
                Some(v) => jsval_to_json(v),
                None => Value::Number(0.into()),
            }),
            TplFallback::One => Some(match non_null {
                Some(v) => jsval_to_json(v),
                None => Value::Number(1.into()),
            }),
        };
        if let Some(v) = value {
            out.insert((*target).to_string(), v);
        }
    }
    for (k, v) in entries.iter() {
        if matches!(v, JsVal::Undefined) {
            continue;
        }
        if explicit.contains(k.as_str()) {
            continue;
        }
        out.insert(k.clone(), jsval_to_json(v));
    }
    Value::Object(out)
}

pub fn pool_token_to_json(token: &PoolToken) -> Value {
    token.to_json()
}

pub fn current_holdings_lower(engine: &AbstractEngine) -> IndexSet<String> {
    engine
        .get_all_holdings()
        .into_iter()
        .map(|h| h.token_address.to_lowercase())
        .collect()
}

/// Build a `BuyState` input for FA at fill.
pub fn make_buy_state(
    buy_price_bnb: Option<f64>,
    buy_price_usd: Option<f64>,
    buy_time_ms: Option<f64>,
    buy_signal_at_ms: Option<f64>,
    buy_executed_price_bnb: Option<f64>,
) -> BuyState {
    BuyState {
        buy_price_bnb,
        buy_price_usd,
        buy_time: buy_time_ms,
        buy_signal_at: buy_signal_at_ms,
        buy_executed_price_bnb,
    }
}

/// Minimal token view for `StrategyEngine::evaluate` / `mayTrigger` eligibility
/// (`_isStrategyEligible` reads only `completedPairs.length` and
/// `strategyExecutions[id].{count,lastExecuted}`). Building the full
/// `pool_token_to_jsval` (name/symbol/raw_api_data/completedPairs payloads)
/// for every cheap pre-screen fire is pure overhead; this projects exactly the
/// two keys the eligibility predicate reads.
pub fn pool_token_eligibility_jsval(token: &PoolToken) -> JsVal {
    let completed = JsVal::array(vec![JsVal::Null; token.completed_pairs.len()]);
    let execs: Vec<(String, JsVal)> = token
        .strategy_executions
        .iter()
        .map(|(id, ex)| {
            (
                id.clone(),
                JsVal::object_pairs([
                    ("count", JsVal::Number(ex.count as f64)),
                    (
                        "lastExecuted",
                        ex.last_executed
                            .map(JsVal::Number)
                            .unwrap_or(JsVal::Undefined),
                    ),
                ]),
            )
        })
        .collect();
    JsVal::object_pairs([
        ("completedPairs", completed),
        ("strategyExecutions", JsVal::object_from(execs)),
    ])
}

/// Minimal token view for the factor-sell-filter path: it only reads
/// `token` / `symbol` (`engine_factor_sell_filter_evaluate` + blocked signal
/// shape), while the full `pool_token_to_jsval` also projects raw_api_data,
/// all strategy executions and completed pairs.
pub fn pool_token_fsf_jsval(token: &PoolToken) -> JsVal {
    JsVal::object_pairs([
        ("token", JsVal::String(token.token.clone())),
        (
            "symbol",
            token
                .symbol
                .clone()
                .map(JsVal::String)
                .unwrap_or(JsVal::Null),
        ),
    ])
}

/// Expose `pool_token_to_jsval` (full token view used by sell/gate paths).
pub fn pool_token_to_jsval(token: &PoolToken) -> JsVal {
    let completed: Vec<JsVal> = token
        .completed_pairs
        .iter()
        .map(|p| JsVal::from_json_value(&p.to_json()))
        .collect();
    let execs: Vec<(String, JsVal)> = token
        .strategy_executions
        .iter()
        .map(|(id, ex)| {
            (
                id.clone(),
                JsVal::object_pairs([
                    ("count", JsVal::Number(ex.count as f64)),
                    (
                        "lastExecuted",
                        ex.last_executed
                            .map(JsVal::Number)
                            .unwrap_or(JsVal::Undefined),
                    ),
                ]),
            )
        })
        .collect();
    let core = token_core_jsval(
        token,
        Vec::new(),
        vec![
            ("completedPairs".into(), JsVal::array(completed)),
            ("strategyExecutions".into(), JsVal::object_from(execs)),
        ],
    );
    core
}

/// Map parser helper used by external market tests.
pub fn parse_external_cfg(ws: &Value) -> Result<ExternalMarketConfig, String> {
    parse_external_market_config(ws)
}

/// Unused HashSet import guard for trait object helpers.
pub fn set_is_string_set(_s: &HashSet<String>) {}

// ───────────────────────────── 代币生命周期分类（引擎侧） ─────────────────────────────

fn point_type_entries_with_v2() -> Vec<(String, String)> {
    richer_strategy::strategy::point_types()
        .iter()
        .filter_map(|t| {
            t.condition_v2
                .as_ref()
                .map(|c| (t.id.clone(), c.clone()))
        })
        .collect()
}

fn lifecycle_segment_row(run_id: i64, seg: &richer_strategy::strategy::token_lifecycle::LifecycleSegment) -> Value {
    let mut ev = Map::new();
    for (k, v) in &seg.evidence {
        ev.insert(k.clone(), v.clone());
    }
    serde_json::json!({
        "run_id": run_id,
        "token_address": seg.token_address,
        "token_type": seg.token_type,
        "label": seg.label,
        "family": seg.family,
        "start_block": seg.start_block,
        "start_time": crate::traits::iso_from_ms(seg.start_time as f64),
        "end_block": seg.end_block,
        "end_time": crate::traits::iso_from_ms(seg.end_time as f64),
        "rule": seg.rule,
        "evidence": Value::Object(ev),
    })
}

impl AbstractEngine {
    /// 当前 token 的生命周期分类元数据（信号 metadata.tokenLifecycle 用）。
    pub fn token_lifecycle_meta(&self, token: &str) -> Option<Value> {
        self.token_lifecycle_tracker.metadata_for(token)
    }

    /// 进入新区块时推进一次生命周期分类（同块/迟到旧块由 tracker 保持）。
    /// 进入区块 N 用截至 N-1 的因子快照：按上一 tick 时刻重建；首次观察（创建区块）
    /// 用当前 tick 时刻因子播种。`fallback` 在 FA 重建失败时兜底。
    pub fn observe_token_lifecycle_raw(
        &mut self,
        token: &str,
        block: i64,
        ts: f64,
        fallback: Option<&JsVal>,
    ) {
        let Some(cfg) = self.token_lifecycle_config.clone() else {
            return;
        };
        if block <= 0 {
            return;
        }
        let build = |fa: &mut Box<dyn EngineFa>, at_ts: f64| -> Option<FactorResults> {
            match fa.build_factor_map(token, at_ts) {
                Some(map) => {
                    let js = factor_map_to_jsval(&map);
                    Some(FactorResults::from_js_value(&js.to_js_value()))
                }
                None => fallback.map(|f| FactorResults::from_js_value(&f.to_js_value())),
            }
        };
        match self.token_lifecycle_last.get(token).copied() {
            None => {
                let Some(fr) = build(&mut self.ports.fa, ts) else {
                    return;
                };
                let st = self.token_lifecycle_tracker.observe(token, &cfg, block, &fr);
                self.token_lifecycle_segments
                    .observe(token, block, ts as i64, &st);
                self.token_lifecycle_last.insert(token.to_string(), (block, ts));
            }
            Some((last_block, last_ts)) => {
                if block <= last_block {
                    return;
                }
                let Some(fr) = build(&mut self.ports.fa, last_ts) else {
                    return;
                };
                let st = self.token_lifecycle_tracker.observe(token, &cfg, block, &fr);
                self.token_lifecycle_segments
                    .observe(token, block, ts as i64, &st);
                self.token_lifecycle_last.insert(token.to_string(), (block, ts));
            }
        }
        let completed = self.token_lifecycle_segments.take_completed();
        let open = self.token_lifecycle_segments.open_segment(token);
        let mut segs = completed;
        if let Some(o) = open {
            segs.push(o);
        }
        self.persist_lifecycle_segments(segs);
    }

    pub fn observe_token_lifecycle_for_tick(
        &mut self,
        token: &str,
        tick: Option<&Value>,
        factors: &JsVal,
    ) {
        if self.token_lifecycle_config.is_none() {
            return;
        }
        let Some(tick) = tick else { return };
        let block = match tick.get("block_number") {
            Some(Value::Number(n)) => n.as_i64(),
            Some(Value::String(s)) => s.parse::<i64>().ok(),
            _ => None,
        };
        let Some(block) = block else { return };
        let ts = tick
            .get("timestamp")
            .and_then(|v| v.as_f64())
            .filter(|v| v.is_finite())
            .unwrap_or(0.0);
        self.observe_token_lifecycle_raw(token, block, ts, Some(factors));
    }

    fn persist_lifecycle_segments(
        &mut self,
        segs: Vec<richer_strategy::strategy::token_lifecycle::LifecycleSegment>,
    ) {
        if segs.is_empty() {
            return;
        }
        let Some(cfg) = self.token_lifecycle_config.as_ref() else {
            return;
        };
        if self.ports.lifecycle_repo.is_none() {
            return;
        }
        if self.token_lifecycle_run_id.is_none() {
            let res = match self.ports.lifecycle_repo.as_deref() {
                Some(repo) => repo.ensure_lifecycle_run(
                    &self.experiment_id,
                    &cfg.version,
                    &cfg.definitions_json(),
                    "engine",
                ),
                None => return,
            };
            match res {
                Ok(id) => self.token_lifecycle_run_id = Some(id),
                Err(e) => {
                    let tag = self.exp_tag();
                    self.log_warn(
                        &tag,
                        &format!("生命周期分类 run 初始化失败（不阻断交易）: {e}"),
                    );
                    return;
                }
            }
        }
        let run_id = self.token_lifecycle_run_id.unwrap_or(-1);
        if run_id < 0 {
            return;
        }
        let rows: Vec<Value> = segs
            .iter()
            .map(|s| lifecycle_segment_row(run_id, s))
            .collect();
        let res = match self.ports.lifecycle_repo.as_deref() {
            Some(repo) => repo.upsert_lifecycle_segments(run_id, &rows),
            None => return,
        };
        if let Err(e) = res {
            let tag = self.exp_tag();
            self.log_warn(
                &tag,
                &format!("生命周期分类段落库失败（不阻断交易）: {e}"),
            );
        }
    }

    /// stop 收尾：把全部未闭合分类段落库（失败只告警）。
    pub fn flush_token_lifecycle_all(&mut self) {
        let segs = self.token_lifecycle_segments.close_all();
        self.persist_lifecycle_segments(segs);
    }
}
