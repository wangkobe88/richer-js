//! M2-T4 Backtest replay main loop skeleton: strict stage order (yield → stall
//! catch-up → debounce advance/drain → 30s snapshot/prune → register/re-anchor
//! → burst/premise scan → dust gate/processTick → build/skip → held/buy branch
//! → stop-loss scan → graduation consume → progress/flush), post-loop catch-up
//! / drain / graduation drain / force-sell / flush / status / stats, `stop()`,
//! `getStats`, metrics/counters, `_getAllHoldings` insertion order, and the
//! `_buildFaPruneProtectedSet` protected set.
//!
//! T5/T6 paths (buy evaluation, unified gate layer, sell leg evaluation, hard
//! exit predicates, stall/burst/premise scans, graduation signal emit, force
//! sell row write/execution) attach through the narrow `LoopHooks` trait; the
//! loop itself performs all scheduling/ordering, FA feeding, token registration,
//! graduation pointer/`_graduatedTokens` mutation, pruning, snapshots, status
//! writes, stop semantics and metrics accounting for real.

use std::collections::HashMap;
use std::sync::Arc;

use indexmap::{IndexMap, IndexSet};
use richer_core::block_clock::BlockClockStats;
use richer_core::buy_signal_throttle::BuySignalThrottle;
use richer_core::fa_shared_constants::BurstCooldownConfig;
use richer_core::js::JsNum;
use richer_core::jsnum;
use richer_core::replay_yield::ReplayYielder;
use richer_core::sell_confirm_debouncer::{DebounceMode, SellConfirmDebouncer};
use richer_core::sell_debounce::FireInfo;
use richer_core::tick_debouncer::TickDebouncer;
use richer_engine::r#abstract::signals::TradeOutcome;
use richer_engine::token_pool::{BuyDecision, PoolToken, TokenPool, TokenPoolConfig};
use richer_fa::prefilter::AgeRange as FaAgeRange;
use richer_fa::types::{FactorMap, FactorValue, TokenInfo};
use richer_fa::{FactorAggregator, FaConfig, SharedFaState};
use richer_engine::traits::Clock as EngineClock;
use serde_json::{json, Map, Value};

use crate::config::BacktestConfig;
use crate::data_sources::TokenMetaMap;
use crate::determinism::{Clock, ClockSite};
use crate::engine_load::ReplayTick;
use crate::init::BacktestStrategyBundle;
use crate::js_json::{self, JsonValue};
use crate::logging::{LogLevel, Logger};
use crate::tick_cache::sidecar::GradEvent;

// ───────────────────────────── metrics / counters ─────────────────────────────

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ReplayMetrics {
    pub total_trades: u64,
    pub successful_trades: u64,
    pub failed_trades: u64,
    pub total_signals: u64,
    pub executed_signals: u64,
    pub processed_data_points: u64,
    pub debounce_fired: u64,
    pub debounce_suppressed: u64,
}

impl ReplayMetrics {
    pub fn to_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("totalTrades".into(), json!(self.total_trades));
        m.insert("successfulTrades".into(), json!(self.successful_trades));
        m.insert("failedTrades".into(), json!(self.failed_trades));
        m.insert("totalSignals".into(), json!(self.total_signals));
        m.insert("executedSignals".into(), json!(self.executed_signals));
        m.insert(
            "processedDataPoints".into(),
            json!(self.processed_data_points),
        );
        m.insert("debounceFired".into(), json!(self.debounce_fired));
        m.insert("debounceSuppressed".into(), json!(self.debounce_suppressed));
        Value::Object(m)
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ReplayCounters {
    pub dust_ticks_skipped: u64,
    pub fa_pruned: u64,
    pub pre_filter_skipped: u64,
    pub block_clock: Option<BlockClockStats>,
}

// ───────────────────────────── FA seam + real adapter ─────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct FaRegisterInfo {
    pub created_at_ms: f64,
    pub total_supply: f64,
    pub symbol: String,
    pub name: Option<String>,
    pub creator_address: Option<String>,
    pub create_tx_hash: Option<String>,
    pub platform: Option<String>,
    pub graduation_threshold_bnb: Option<f64>,
    pub launch_price_bnb: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct FaStateView {
    pub last_tick_at: Option<f64>,
    pub last_substantial_tick_at: Option<f64>,
    pub graduated: bool,
    pub last_funds_bnb: f64,
    pub current_price_bnb: f64,
    pub tick_count: i64,
}

pub trait LoopFa {
    fn register_token(&mut self, token: &str, info: &FaRegisterInfo, now_ms: f64);
    fn process_tick(&mut self, tick: &ReplayTick) -> Result<(), String>;
    fn build_factor_map(&mut self, token: &str, now_ms: f64) -> Option<FactorMap>;
    fn build_trigger_factor_map(
        &mut self,
        token: &str,
        now_ms: f64,
        needed_keys: Option<&[String]>,
    ) -> Option<FactorMap> {
        let _ = needed_keys;
        self.build_factor_map(token, now_ms)
    }
    fn should_skip_tick_build(&mut self, token: &str, now_ms: f64) -> bool;
    fn get_state(&self, token: &str) -> Option<FaStateView>;
    fn note_graduation(&mut self, token: &str, funds_bnb: Option<f64>, quote_token: Option<&str>);
    fn prune_stale_tokens(
        &mut self,
        max_age_ms: f64,
        protected: &IndexSet<String>,
        now_ms: f64,
    ) -> Result<i64, String>;
    fn pre_filter_skipped(&self) -> u64;
    fn set_market_feed_enabled(&self, on: bool);
    fn set_pre_filter(&mut self, ranges: Option<Vec<FaAgeRange>>);
    fn set_burst_crew_ring_enabled(&mut self, on: bool);
    fn get_factor_keys(&mut self, now_ms: f64) -> Vec<String>;
    // ── T5/T6 FA mutation seams (defaults neutral for scripted T4 fakes) ──
    fn mark_buy_fire(&mut self, _token: &str, _fire_price_bnb: f64) {}
    fn clear_buy_fire(&mut self, _token: &str) {}
    fn set_buy_state_default(
        &mut self,
        _token: &str,
        _buy_price_bnb: f64,
        _buy_price_usd: f64,
        _buy_time_ms: f64,
        _buy_signal_at_ms: f64,
        _now_ms: f64,
    ) {
    }
    fn clear_buy_state(&mut self, _token: &str, _position_key: &str) {}
    fn mark_bought_by_point_type(&mut self, _token: &str, _point_type: Option<&str>) {}
    fn mark_entry_activity(&mut self, _token: &str, _as_of_ms: f64) {}
    fn mark_entry_weak_zhuang(&mut self, _token: &str, _is_weak: bool) {}
    fn mark_rebought(&mut self, _token: &str) {}
    fn mark_last_exit_kind(&mut self, _token: &str, _kind: &str, _at_ms: Option<f64>) {}
    fn mark_last_exit_weak_zhuang(&mut self, _token: &str, _hit: bool) {}
    fn arm_burst_cooldown(&mut self, _token: &str, _t0_ms: f64, _own_wallets: &[String]) -> bool {
        false
    }
    fn clear_burst_cooldown(&mut self, _token: &str) {}
    fn burst_cooldown_view(
        &self,
        _token: &str,
        _cfg: Option<&BurstCooldownConfig>,
    ) -> Option<richer_core::fa_pure_monitors::BurstCooldownView> {
        None
    }
    fn set_factor_pre_buy_factors(&mut self, _token: &str, _projection: &Value) -> bool {
        false
    }
    fn get_first_block_buyer_exit(&self, _token: &str) -> Option<richer_fa::types::FirstBlockExit> {
        None
    }
    fn clear_first_block_buyer_exit(&mut self, _token: &str) {}
    fn get_slam_no_cover_exit(&self, _token: &str, _now_ms: f64) -> Option<richer_fa::types::SlamHit> {
        None
    }
    fn get_post_fill_buy_stats(
        &self,
        _token: &str,
        _position_key: &str,
        _now_ms: f64,
    ) -> Option<richer_fa::types::PostFillBuyStats> {
        None
    }
    fn get_post_fill_wash_stats(
        &self,
        _token: &str,
        _position_key: &str,
        _now_ms: f64,
    ) -> Option<richer_fa::types::PostFillWashStats> {
        None
    }
    fn get_post_fill_rt_wave_stats(
        &self,
        _token: &str,
        _position_key: &str,
        _now_ms: f64,
    ) -> Option<richer_fa::types::PostFillRtWaveStats> {
        None
    }
    fn fa_state_jsval(&self, _token: &str) -> Option<richer_strategy::strategy::value::JsVal> {
        None
    }
    fn get_entry_premise(&self, _token: &str) -> Option<richer_fa::types::EntryPremise> {
        None
    }
    fn set_entry_premise(&mut self, _token: &str, _arg: richer_fa::types::PremiseArg) -> bool {
        false
    }
    fn mark_entry_premise_checking(&mut self, _token: &str) -> bool {
        false
    }
    fn release_entry_premise_checking(&mut self, _token: &str) {}
    fn confirm_entry_premise(&mut self, _token: &str, _at_ms: Option<f64>) -> bool {
        false
    }
    fn mark_entry_premise_failed(&mut self, _token: &str) -> bool {
        false
    }
    fn revert_entry_anchors(&mut self, _token: &str) -> bool {
        false
    }
}

/// Real FA adapter over `richer_fa::FactorAggregator`.
pub struct RichFa {
    inner: FactorAggregator,
}

impl crate::init::FaPreFilterPort for RichFa {
    fn set_pre_filter(&mut self, ranges: Option<Vec<FaAgeRange>>) {
        self.inner.set_pre_filter(ranges);
    }
}

impl RichFa {
    pub fn new(config: FaConfig, shared: Arc<std::sync::Mutex<SharedFaState>>) -> Self {
        RichFa {
            inner: FactorAggregator::new(config, shared),
        }
    }

    /// Build from backtest config + merged ws config (JS `new FourMemeFactorAggregator`).
    pub fn from_backtest(base: &BacktestConfig, ws_config: &crate::js_json::JsonValue) -> Self {
        let ws_serde: Value =
            serde_json::from_str(&ws_config.stringify()).unwrap_or_else(|_| json!({}));
        let cfg_val = json!({
            "fourmemeWs": ws_serde,
            "maintainClassifierTracks": false,
            "ignoreLaunchPriceBnb": base.ignore_launch_price_bnb,
        });
        let mut fa_cfg = FaConfig::from_json(&cfg_val);
        fa_cfg.maintain_classifier_tracks = false;
        fa_cfg.ignore_launch_price_bnb = base.ignore_launch_price_bnb;
        if let Some(n) = base.max_tracked_tokens.as_f64() {
            fa_cfg.max_tracked_tokens = n;
        }
        let shared = Arc::new(std::sync::Mutex::new(SharedFaState::default()));
        RichFa::new(fa_cfg, shared)
    }

    pub fn inner(&self) -> &FactorAggregator {
        &self.inner
    }
    pub fn inner_mut(&mut self) -> &mut FactorAggregator {
        &mut self.inner
    }
}

fn tick_to_fa_tick(t: &ReplayTick) -> richer_fa::types::FaTick {
    richer_fa::types::FaTick {
        token_address: t.token_address.clone(),
        trade_type: Some(richer_core::jsnum::JsValue::Str(t.trade_type.clone())),
        trader_address: Some(t.trader_address.clone()),
        sender_address: t.sender_address.clone(),
        price_bnb: t.price_bnb,
        price_usd: t.price_usd,
        bnb_amount: t.bnb_amount,
        token_amount: t.token_amount,
        offers: None,
        funds_bnb: None,
        block_number: if t.block_number.is_finite() {
            Some(t.block_number as i64)
        } else {
            None
        },
        timestamp: if t.timestamp.is_finite() {
            Some(t.timestamp)
        } else {
            Some(t.timestamp)
        },
        tx_hash: Some(t.tx_hash.clone()),
        log_index: if t.log_index.is_finite() {
            Some(t.log_index as i64)
        } else {
            None
        },
        platform: Some(t.platform.clone()),
        quote_token: t.quote_token.clone(),
        price_outlier: Some(crate::engine_load::tick_price_outlier_truthy(&t.price_outlier)),
        price_accepted: None,
        vt: t.vt,
    }
}

impl LoopFa for RichFa {
    fn register_token(&mut self, token: &str, info: &FaRegisterInfo, now_ms: f64) {
        let ti = TokenInfo {
            created_at_ms: Some(info.created_at_ms),
            total_supply: Some(info.total_supply),
            name: info.name.clone(),
            symbol: Some(info.symbol.clone()),
            creator_address: info.creator_address.clone(),
            create_tx_hash: info.create_tx_hash.clone(),
            platform: info.platform.clone(),
            launch_price_bnb: info.launch_price_bnb,
            graduation_threshold_bnb: info.graduation_threshold_bnb,
        };
        self.inner.register_token(token, &ti, now_ms);
    }

    fn process_tick(&mut self, tick: &ReplayTick) -> Result<(), String> {
        let fa_tick = tick_to_fa_tick(tick);
        self.inner
            .process_tick(
                &fa_tick,
                richer_fa::types::ProcessOptions {
                    emit_factors: false,
                    defer_wallet: false,
                },
            )
            .map(|_| ())
            .map_err(|e| format!("{:?}", e))
    }

    fn build_factor_map(&mut self, token: &str, now_ms: f64) -> Option<FactorMap> {
        self.inner.build_factor_map(token, now_ms)
    }

    fn build_trigger_factor_map(
        &mut self,
        token: &str,
        now_ms: f64,
        needed_keys: Option<&[String]>,
    ) -> Option<FactorMap> {
        self.inner
            .build_trigger_factor_map(token, now_ms, needed_keys)
            .ok()
            .flatten()
    }

    fn should_skip_tick_build(&mut self, token: &str, now_ms: f64) -> bool {
        self.inner.should_skip_tick_build(token, now_ms)
    }

    fn get_state(&self, token: &str) -> Option<FaStateView> {
        self.inner.get_token_state(token).map(|s| FaStateView {
            last_tick_at: s.last_tick_at,
            last_substantial_tick_at: s.last_substantial_tick_at,
            graduated: s.graduated,
            last_funds_bnb: s.last_funds_bnb,
            current_price_bnb: s.current_price_bnb,
            tick_count: s.tick_count,
        })
    }

    fn note_graduation(&mut self, token: &str, funds_bnb: Option<f64>, quote_token: Option<&str>) {
        self.inner
            .note_graduation(Some(token), funds_bnb, quote_token);
    }

    fn prune_stale_tokens(
        &mut self,
        max_age_ms: f64,
        protected: &IndexSet<String>,
        now_ms: f64,
    ) -> Result<i64, String> {
        Ok(self.inner.prune_stale_tokens(max_age_ms, protected, now_ms))
    }

    fn pre_filter_skipped(&self) -> u64 {
        self.inner.get_pre_filter_skipped()
    }

    fn set_market_feed_enabled(&self, on: bool) {
        FactorAggregator::set_market_feed_enabled(&self.inner.shared_handle(), on);
    }

    fn set_pre_filter(&mut self, ranges: Option<Vec<FaAgeRange>>) {
        self.inner.set_pre_filter(ranges);
    }

    fn set_burst_crew_ring_enabled(&mut self, on: bool) {
        self.inner.set_burst_crew_ring_enabled(on);
    }

    fn get_factor_keys(&mut self, now_ms: f64) -> Vec<String> {
        self.inner.get_factor_keys(now_ms).into_iter().collect()
    }

    fn mark_buy_fire(&mut self, token: &str, fire_price_bnb: f64) {
        self.inner.mark_buy_fire(token, fire_price_bnb);
    }
    fn clear_buy_fire(&mut self, token: &str) {
        self.inner.clear_buy_fire(token);
    }
    fn set_buy_state_default(
        &mut self,
        token: &str,
        buy_price_bnb: f64,
        buy_price_usd: f64,
        buy_time_ms: f64,
        buy_signal_at_ms: f64,
        now_ms: f64,
    ) {
        let bs = richer_fa::types::BuyState {
            buy_price_bnb: Some(buy_price_bnb),
            buy_price_usd: Some(buy_price_usd),
            buy_time: Some(buy_time_ms),
            buy_signal_at: Some(buy_signal_at_ms),
            buy_executed_price_bnb: None,
        };
        self.inner.set_buy_state(token, &bs, "default", now_ms);
    }
    fn clear_buy_state(&mut self, token: &str, position_key: &str) {
        self.inner.clear_buy_state(token, position_key);
    }
    fn mark_bought_by_point_type(&mut self, token: &str, point_type: Option<&str>) {
        self.inner.mark_bought_by_point_type(token, point_type);
    }
    fn mark_entry_activity(&mut self, token: &str, as_of_ms: f64) {
        self.inner.mark_entry_activity(token, as_of_ms);
    }
    fn mark_entry_weak_zhuang(&mut self, token: &str, is_weak: bool) {
        self.inner.mark_entry_weak_zhuang(token, is_weak);
    }
    fn mark_rebought(&mut self, token: &str) {
        self.inner.mark_rebought(token);
    }
    fn mark_last_exit_kind(&mut self, token: &str, kind: &str, at_ms: Option<f64>) {
        self.inner.mark_last_exit_kind(token, kind, at_ms);
    }
    fn mark_last_exit_weak_zhuang(&mut self, token: &str, hit: bool) {
        self.inner.mark_last_exit_weak_zhuang(token, hit);
    }
    fn arm_burst_cooldown(&mut self, token: &str, t0_ms: f64, own_wallets: &[String]) -> bool {
        self.inner.arm_burst_cooldown(token, t0_ms, own_wallets)
    }
    fn clear_burst_cooldown(&mut self, token: &str) {
        self.inner.clear_burst_cooldown(token);
    }
    fn burst_cooldown_view(
        &self,
        token: &str,
        cfg: Option<&BurstCooldownConfig>,
    ) -> Option<richer_core::fa_pure_monitors::BurstCooldownView> {
        self.inner.get_burst_cooldown_view(token, cfg)
    }
    fn set_factor_pre_buy_factors(&mut self, token: &str, projection: &Value) -> bool {
        self.inner
            .set_factor_pre_buy_factors(Some(token), projection.clone())
    }
    fn get_first_block_buyer_exit(&self, token: &str) -> Option<richer_fa::types::FirstBlockExit> {
        self.inner.get_first_block_buyer_exit(token, None)
    }
    fn clear_first_block_buyer_exit(&mut self, token: &str) {
        self.inner.clear_first_block_buyer_exit(token, None);
    }
    fn get_slam_no_cover_exit(&self, token: &str, now_ms: f64) -> Option<richer_fa::types::SlamHit> {
        self.inner.get_slam_no_cover_exit(token, now_ms).ok().flatten()
    }
    fn get_post_fill_buy_stats(
        &self,
        token: &str,
        position_key: &str,
        now_ms: f64,
    ) -> Option<richer_fa::types::PostFillBuyStats> {
        let _ = (position_key, now_ms);
        self.inner.get_post_fill_buy_stats(token, None)
    }
    fn get_post_fill_wash_stats(
        &self,
        token: &str,
        position_key: &str,
        now_ms: f64,
    ) -> Option<richer_fa::types::PostFillWashStats> {
        let _ = (position_key, now_ms);
        self.inner.get_post_fill_wash_stats(token, None)
    }
    fn get_post_fill_rt_wave_stats(
        &self,
        token: &str,
        position_key: &str,
        now_ms: f64,
    ) -> Option<richer_fa::types::PostFillRtWaveStats> {
        let _ = position_key;
        self.inner
            .get_post_fill_rt_wave_stats(token, None, richer_fa::types::JsOptF64::Number(now_ms))
    }
    fn fa_state_jsval(&self, token: &str) -> Option<richer_strategy::strategy::value::JsVal> {
        let st = self.inner.get_token_state(token)?;
        use richer_strategy::strategy::value::JsVal;
        let map_jsval = |m: &IndexMap<String, f64>| -> JsVal {
            JsVal::object_from(
                m.iter()
                    .map(|(k, v)| (k.clone(), JsVal::Number(*v)))
                    .collect(),
            )
        };
        let pairs = vec![
            ("token".to_string(), JsVal::String(st.token_address.clone())),
            ("createdAtMs".to_string(), JsVal::Number(st.created_at_ms)),
            ("totalSupply".to_string(), JsVal::Number(st.total_supply)),
            (
                "platform".to_string(),
                st.platform.clone().map(JsVal::String).unwrap_or(JsVal::Null),
            ),
            (
                "creatorAddress".to_string(),
                st.creator_address
                    .clone()
                    .map(JsVal::String)
                    .unwrap_or(JsVal::Null),
            ),
            (
                "symbol".to_string(),
                st.symbol.clone().map(JsVal::String).unwrap_or(JsVal::Null),
            ),
            (
                "name".to_string(),
                st.name.clone().map(JsVal::String).unwrap_or(JsVal::Null),
            ),
            (
                "currentPriceBnb".to_string(),
                JsVal::Number(st.current_price_bnb),
            ),
            (
                "lastFundsBnb".to_string(),
                JsVal::Number(st.last_funds_bnb),
            ),
            ("graduated".to_string(), JsVal::Bool(st.graduated)),
            // TPA gate inputs (`tpa-gate.js` reads the raw FA token state):
            // `_walletNetTokens` / `_walletRoutedBuyBnb` / total buy-sell token.
            ("totalBuyTokens".to_string(), JsVal::Number(st.total_buy_tokens)),
            ("totalSellTokens".to_string(), JsVal::Number(st.total_sell_tokens)),
            (
                "_walletNetTokens".to_string(),
                map_jsval(&st._wallet_net_tokens),
            ),
            (
                "_walletRoutedBuyBnb".to_string(),
                map_jsval(&st._wallet_routed_buy_bnb),
            ),
        ];
        Some(JsVal::object_pairs(pairs))
    }
    fn get_entry_premise(&self, token: &str) -> Option<richer_fa::types::EntryPremise> {
        self.inner.get_entry_premise(token)
    }
    fn set_entry_premise(&mut self, token: &str, arg: richer_fa::types::PremiseArg) -> bool {
        self.inner.set_entry_premise(token, arg)
    }
    fn mark_entry_premise_checking(&mut self, token: &str) -> bool {
        self.inner.mark_entry_premise_checking(token)
    }
    fn release_entry_premise_checking(&mut self, token: &str) {
        self.inner.release_entry_premise_checking(token)
    }
    fn confirm_entry_premise(&mut self, token: &str, at_ms: Option<f64>) -> bool {
        self.inner.confirm_entry_premise(token, at_ms)
    }
    fn mark_entry_premise_failed(&mut self, token: &str) -> bool {
        self.inner.mark_entry_premise_failed(token)
    }
    fn revert_entry_anchors(&mut self, token: &str) -> bool {
        self.inner.revert_entry_anchors(token)
    }
}

// ───────────────────────────── state / portfolio view ─────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct Holding {
    pub token_address: String,
    pub token_symbol: String,
    pub amount: f64,
    pub entry_price: f64,
    pub buy_time: Option<f64>,
}

impl Holding {
    /// `holding?.averagePurchasePrice` is ALWAYS absent (Q-BUY-PRICE); callers
    /// must fall back to `token.buyPrice` (last buy price).
    pub fn average_purchase_price(&self) -> Option<f64> {
        None
    }
}

struct SiteClockAdapter<'a> {
    clock: &'a dyn Clock,
    site: ClockSite,
}

impl<'a> SiteClockAdapter<'a> {
    fn new(clock: &'a dyn Clock, site: ClockSite) -> Self {
        Self { clock, site }
    }
}

impl EngineClock for SiteClockAdapter<'_> {
    fn now_ms(&self) -> f64 {
        self.clock.now_ms(self.site).map(|v| v as f64).unwrap_or(0.0)
    }
}

pub struct ReplayState {
    pub metrics: ReplayMetrics,
    pub dust_ticks_skipped: u64,
    pub fa_pruned: u64,
    pub cash: f64,
    /// Exact Decimal strings from the live PortfolioManager (snapshot parity;
    /// String(Decimal) is not f64 arithmetic).
    pub cash_decimal: Option<String>,
    pub total_value_decimal: Option<String>,
    /// PortfolioManager positions Map insertion order (= `_getAllHoldings` order).
    pub holdings: IndexMap<String, Holding>,
    pub seen_tokens: IndexSet<String>,
    pub buying_tokens: IndexSet<String>,
    pub selling_tokens: IndexSet<String>,
    pub token_blacklist: IndexSet<String>,
    pub token_locks: IndexSet<String>,
    pub cum_loss_totals: HashMap<String, f64>,
    pub token_cards: HashMap<String, f64>,
    pub graduation_sold_tokens: IndexSet<String>,
    /// Filled ONLY at consumption point (prevents lookahead, Q-GRAD-MARK).
    pub graduated_tokens: IndexSet<String>,
    pub grad_evt_idx: usize,
    pub round_ledger_legs: HashMap<String, usize>,
    pub token_pool: TokenPool,
    clock: Arc<dyn Clock>,
}

impl ReplayState {
    pub fn new(initial_balance: f64, clock: Arc<dyn Clock>) -> Self {
        ReplayState {
            metrics: ReplayMetrics::default(),
            dust_ticks_skipped: 0,
            fa_pruned: 0,
            cash: initial_balance,
            cash_decimal: None,
            total_value_decimal: None,
            holdings: IndexMap::new(),
            seen_tokens: IndexSet::new(),
            buying_tokens: IndexSet::new(),
            selling_tokens: IndexSet::new(),
            token_blacklist: IndexSet::new(),
            token_locks: IndexSet::new(),
            cum_loss_totals: HashMap::new(),
            token_cards: HashMap::new(),
            graduation_sold_tokens: IndexSet::new(),
            graduated_tokens: IndexSet::new(),
            grad_evt_idx: 0,
            round_ledger_legs: HashMap::new(),
            token_pool: TokenPool::new(TokenPoolConfig::default()),
            clock,
        }
    }

    pub fn add_pool_token(&mut self, data: &Value) -> bool {
        let clk = SiteClockAdapter::new(&*self.clock, ClockSite::TokenPoolCreatedAtFallback);
        self.token_pool.add_token(data, &clk)
    }

    pub fn get_pool_token(&self, token_address: &str, chain: Option<&str>) -> Option<&PoolToken> {
        self.token_pool.get_token(token_address, chain)
    }

    pub fn mark_token_bought(
        &mut self,
        token_address: &str,
        chain: Option<&str>,
        buy_price: Option<f64>,
        buy_time: Option<f64>,
    ) {
        let clk = SiteClockAdapter::new(&*self.clock, ClockSite::TokenPoolBuyTimeFallback);
        self.token_pool.mark_as_bought(
            token_address,
            chain,
            &BuyDecision {
                buy_price,
                buy_time,
            },
            &clk,
        );
    }

    pub fn mark_token_sold(&mut self, token_address: &str, chain: Option<&str>) {
        let clk = SiteClockAdapter::new(&*self.clock, ClockSite::TokenPoolSoldAt);
        self.token_pool.mark_as_sold(token_address, chain, &clk);
    }

    /// `_getAllHoldings()`: PortfolioManager positions Map insertion order
    /// (first open position order; never sorted).
    pub fn get_all_holdings(&self) -> Vec<Holding> {
        self.holdings.values().cloned().collect()
    }

    pub fn get_holding(&self, addr: &str) -> Option<&Holding> {
        self.holdings.get(addr)
    }

    pub fn current_balance(&self) -> f64 {
        self.cash
    }

    /// PM total value: cash + Σ position.amount × position.currentPrice (buy
    /// price — no mark-to-market, Q-PM-NO-MTM).
    pub fn total_value(&self) -> f64 {
        let mut total = self.cash;
        for h in self.holdings.values() {
            total += h.amount * h.entry_price;
        }
        total
    }

    /// Test/hook helper: open or add to a holding (insertion order = first fill).
    pub fn record_buy_fill(
        &mut self,
        token_address: &str,
        symbol: &str,
        amount: f64,
        price: f64,
        time: Option<f64>,
        cost_bnb: f64,
    ) {
        self.cash -= cost_bnb;
        if let Some(h) = self.holdings.get_mut(token_address) {
            h.amount += amount;
            h.entry_price = price;
        } else {
            self.holdings.insert(
                token_address.to_string(),
                Holding {
                    token_address: token_address.to_string(),
                    token_symbol: symbol.to_string(),
                    amount,
                    entry_price: price,
                    buy_time: time,
                },
            );
        }
        self.mark_token_bought(token_address, Some("bsc"), Some(price), time);
    }

    /// Test/hook helper: reduce/close a holding and add proceeds.
    pub fn record_sell_fill(&mut self, token_address: &str, amount: f64, proceeds: f64) {
        self.cash += proceeds;
        if let Some(h) = self.holdings.get_mut(token_address) {
            h.amount -= amount;
            if h.amount <= 0.0 {
                self.holdings.shift_remove(token_address);
            }
        }
    }
}

// ───────────────────────────── hooks / sink ─────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PremiseVerdict {
    None,
    Holds,
    Confirmed,
    Due,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PremiseConfirmGate {
    Pass,
    Due,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HardExitKind {
    FirstBlock,
    NoBuy,
    SlamNoCover,
    PostFillWash,
    PostFillRtWave,
    StopLoss,
}

impl HardExitKind {
    pub fn name(self) -> &'static str {
        match self {
            HardExitKind::FirstBlock => "firstBlockExit",
            HardExitKind::NoBuy => "noBuyExit",
            HardExitKind::SlamNoCover => "slamNoCoverExit",
            HardExitKind::PostFillWash => "postFillWashExit",
            HardExitKind::PostFillRtWave => "postFillRtWaveExit",
            HardExitKind::StopLoss => "stopLoss",
        }
    }
}

#[derive(Debug, Clone)]
pub struct ForceSellRequest {
    pub token_address: String,
    pub symbol: String,
    pub price: f64,
    pub buy_price: Option<f64>,
    pub profit_percent: Option<f64>,
    pub hold_duration: Option<f64>,
    pub sell_percentage: f64,
    pub last_ts: f64,
    pub factors: Option<FactorMap>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ForceSellOutcome {
    /// Signal row saved successfully (on failure `metrics.totalSignals` is not
    /// incremented and execution is skipped).
    pub signal_saved: bool,
    /// Sell execution succeeded (`metrics.executedSignals++`).
    pub executed: bool,
}

/// T5/T6 extension seams. Default implementations are neutral so T4 tests can
/// record only the stages they care about; production wiring implements them.
pub trait LoopHooks {
    fn premise_observe(
        &mut self,
        _token_address: &str,
        _factors: &FactorMap,
        _tick_ts: f64,
        _state: &mut ReplayState,
    ) -> PremiseVerdict {
        PremiseVerdict::None
    }

    fn premise_confirm_gate(
        &mut self,
        _token: &PoolToken,
        _factors: &FactorMap,
        _tick_ts: f64,
        _state: &mut ReplayState,
    ) -> PremiseConfirmGate {
        PremiseConfirmGate::Pass
    }

    /// Hard-exit predicate chain in strict order (firstBlock→noBuy→slam→
    /// postFillWash→postFillRtWave→stopLoss). `tick_now` is used by
    /// postFillRtWave; `tick_ts` otherwise.
    fn hard_exit_hit(
        &mut self,
        _kind: HardExitKind,
        _token_address: &str,
        _factors: &FactorMap,
        _tick_ts: f64,
        _tick_now: f64,
        _state: &mut ReplayState,
    ) -> bool {
        false
    }

    #[allow(clippy::too_many_arguments)]
    fn emit_hard_exit_sell(
        &mut self,
        _kind: HardExitKind,
        _token: &PoolToken,
        _factors: &FactorMap,
        _now_ts: f64,
        _tick: Option<&ReplayTick>,
        _state: &mut ReplayState,
    ) -> TradeOutcome {
        TradeOutcome::fail("硬出口卖路径未接线")
    }

    fn evaluate_sell_path(
        &mut self,
        _token: &PoolToken,
        _factors: &FactorMap,
        _tick: &ReplayTick,
        _state: &mut ReplayState,
    ) -> TradeOutcome {
        TradeOutcome::fail("卖出路径未接线")
    }

    fn fp_retry_due(
        &mut self,
        _token_address: &str,
        _tick_now: f64,
        _state: &mut ReplayState,
    ) -> bool {
        false
    }

    fn try_fp_retry(
        &mut self,
        _token_address: &str,
        _token: &PoolToken,
        _factors: Option<&FactorMap>,
        _tick: &ReplayTick,
        _tick_now: f64,
        _state: &mut ReplayState,
    ) -> bool {
        false
    }

    fn run_buy_evaluation(
        &mut self,
        _token_address: &str,
        _tick: Option<&Value>,
        _fire_ts: f64,
        _state: &mut ReplayState,
    ) {
    }

    fn on_sell_debounce_fire(
        &mut self,
        _token_address: &str,
        _tick: Option<&Value>,
        _fire_ts: f64,
        _info: Option<&FireInfo>,
        _state: &mut ReplayState,
    ) {
    }

    fn scan_stalled_sell_legs(&mut self, _tick_ts: f64, _state: &mut ReplayState) {}
    fn scan_burst_cooldown(&mut self, _now_ts: f64, _state: &mut ReplayState) {}
    fn scan_premise_exit(&mut self, _now_ts: f64, _state: &mut ReplayState) {}
    fn scan_holdings_stop_loss(&mut self, _now_ts: f64, _state: &mut ReplayState) {}

    fn emit_sell_signal(
        &mut self,
        _token: &PoolToken,
        _strategy: &Value,
        _factors: &FactorMap,
        _now_ts: f64,
        _tick: Option<&ReplayTick>,
        _state: &mut ReplayState,
    ) -> TradeOutcome {
        TradeOutcome::fail("卖出信号路径未接线")
    }

    fn force_sell_one(
        &mut self,
        _request: &ForceSellRequest,
        _state: &mut ReplayState,
    ) -> ForceSellOutcome {
        ForceSellOutcome::default()
    }

    fn drain_inflight(&mut self, _state: &mut ReplayState) {}
}

/// Runtime context passed to the production T5/T6/T7 runtime (disjoint borrows
/// of the engine's FA / sink / clock / config / tick index / shared debouncers).
pub struct ReplayCtx<'a> {
    pub fa: &'a mut dyn LoopFa,
    pub sink: &'a mut dyn ReplaySink,
    pub clock: &'a dyn Clock,
    pub config: &'a ReplayConfig,
    pub token_meta: &'a TokenMetaMap,
    pub logger: &'a dyn Logger,
    pub buy_signal_throttle: &'a mut BuySignalThrottle,
    pub sell_confirm_debouncer: &'a mut SellConfirmDebouncer,
    pub ticks: &'a [ReplayTick],
    pub loop_count: u64,
}

/// Production runtime seam for the real buy/sell/execution paths. T4 scripted
/// tests keep using `LoopHooks` when no runtime is attached.
pub trait LoopRuntime {
    /// Whether this runtime consumes the JSON tick attached to buy-debounce
    /// fire events (`run_buy_evaluation(..., tick, ...)`). Defaults to true
    /// (hooks/tests observe it); the production runtime ignores the value and
    /// can opt out to skip per-tick JSON serialization in the replay loop.
    fn needs_buy_tick_json(&self) -> bool {
        true
    }
    /// 代币生命周期分类：进入新区块前调用（用截至上一区块末的因子推进；默认 no-op）。
    fn pre_lifecycle_tick(
        &mut self,
        _token_address: &str,
        _block_number: i64,
        _tick_ts: f64,
        _ctx: &mut ReplayCtx,
        _state: &mut ReplayState,
    ) {
    }
    /// 代币生命周期分类：每笔 tick 后调用（首块播种；每 token 每新区块推进一次；默认 no-op）。
    fn observe_lifecycle_tick(
        &mut self,
        _token_address: &str,
        _block_number: i64,
        _tick_ts: f64,
        _ctx: &mut ReplayCtx,
        _state: &mut ReplayState,
    ) {
    }
    /// 回放收尾：把未闭合分类段落库（默认 no-op）。
    fn finalize_lifecycle(&mut self, _ctx: &mut ReplayCtx, _state: &mut ReplayState) {}
    fn run_buy_evaluation(
        &mut self,
        token_address: &str,
        tick: Option<&Value>,
        fire_ts: f64,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    );
    fn fp_retry_due(&mut self, token_address: &str, tick_now: f64, ctx: &mut ReplayCtx, state: &mut ReplayState) -> bool;
    fn try_fp_retry(
        &mut self,
        token_address: &str,
        token: &PoolToken,
        factors: Option<&FactorMap>,
        tick: &ReplayTick,
        tick_now: f64,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> bool;
    fn premise_observe(
        &mut self,
        token_address: &str,
        factors: &FactorMap,
        tick_ts: f64,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> PremiseVerdict;
    fn premise_confirm_gate(
        &mut self,
        token: &PoolToken,
        factors: &FactorMap,
        tick_ts: f64,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> PremiseConfirmGate;
    fn hard_exit_hit(
        &mut self,
        kind: HardExitKind,
        token_address: &str,
        factors: &FactorMap,
        tick_ts: f64,
        tick_now: f64,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> bool;

    /// Run the hard-exit predicate chain in strict order (firstBlock → noBuy →
    /// slamNoCover → postFillWash → postFillRtWave → stopLoss) and return the
    /// first hit. Default delegates to `hard_exit_hit`; runtimes may override
    /// to share per-tick conversion work across kinds (semantics identical).
    fn hard_exit_hit_chain(
        &mut self,
        token_address: &str,
        factors: &FactorMap,
        tick_ts: f64,
        tick_now: f64,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> Option<HardExitKind> {
        for kind in [
            HardExitKind::FirstBlock,
            HardExitKind::NoBuy,
            HardExitKind::SlamNoCover,
            HardExitKind::PostFillWash,
            HardExitKind::PostFillRtWave,
            HardExitKind::StopLoss,
        ] {
            if self.hard_exit_hit(kind, token_address, factors, tick_ts, tick_now, ctx, state) {
                return Some(kind);
            }
        }
        None
    }
    fn emit_hard_exit_sell(
        &mut self,
        kind: HardExitKind,
        token: &PoolToken,
        factors: &FactorMap,
        now_ts: f64,
        tick: Option<&ReplayTick>,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> TradeOutcome;
    fn evaluate_sell_path(
        &mut self,
        token: &PoolToken,
        factors: &FactorMap,
        tick: &ReplayTick,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> TradeOutcome;
    fn on_sell_debounce_fire(
        &mut self,
        token_address: &str,
        tick: Option<&Value>,
        fire_ts: f64,
        info: Option<&FireInfo>,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    );
    fn scan_stalled_sell_legs(&mut self, tick_ts: f64, ctx: &mut ReplayCtx, state: &mut ReplayState);
    fn scan_burst_cooldown(&mut self, now_ts: f64, ctx: &mut ReplayCtx, state: &mut ReplayState);
    fn scan_premise_exit(&mut self, now_ts: f64, ctx: &mut ReplayCtx, state: &mut ReplayState);
    fn scan_holdings_stop_loss(&mut self, now_ts: f64, ctx: &mut ReplayCtx, state: &mut ReplayState);
    fn emit_sell_signal(
        &mut self,
        token: &PoolToken,
        strategy: &Value,
        factors: &FactorMap,
        now_ts: f64,
        tick: Option<&ReplayTick>,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> TradeOutcome;
    fn force_sell_one(
        &mut self,
        request: &ForceSellRequest,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> ForceSellOutcome;
    fn drain_inflight(&mut self, state: &mut ReplayState);
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct StatsWriteSummary {
    pub token_count: u64,
    pub win_rate: f64,
    pub bnb_change: f64,
    pub total_return: f64,
    /// Full `ExperimentStats::to_json()` (9 keys incl. calculatedAt) when
    /// provided by the sink; Null => legacy 4-key fallback (scripted T4 sinks).
    pub stats_json: Value,
}

/// DB/write-buffer sink seam for T4 output writes (status/snapshot/token row/
/// flush/stats). Production implements over BacktestWriteBuffer + supabase.
pub trait ReplaySink {
    fn update_experiment_status(
        &mut self,
        status: &str,
        payload: Value,
    ) -> Result<(), String>;

    fn record_portfolio_snapshot(&mut self, row: Value, via_buffer: bool);

    fn insert_token_row(&mut self, row: Value) -> Result<(), String>;

    fn add_token_status_update(&mut self, token_address: &str, status: &str, updated_at: &str);

    fn pending_flush_count(&self) -> usize;

    fn flush(&mut self, experiment_id: &str) -> Result<(), String>;

    /// Segment-boundary fire-and-forget flush (every 5000 ticks).
    fn periodic_flush(&mut self, _experiment_id: &str) {}

    fn calculate_stats(&mut self, experiment_id: &str) -> Result<StatsWriteSummary, String>;

    fn write_stats(&mut self, experiment_id: &str, stats: Value) -> Result<(), String>;

    fn destroy_tpa(&mut self) {}

    // ── T5/T6/T7 row write seams (defaults no-op for T4 scripted sinks) ──
    fn add_signal_insert(&mut self, _row: Value) {}
    fn add_signal_update(&mut self, _signal_id: Value, _update_data: Value) {}
    /// Drain fire-and-forget direct writes (JS pending promises settle before
    /// process exit). Default: no-op for synchronous sinks/fixtures.
    fn drain_direct_writes(&mut self) {}
    /// Wait for any background segment-boundary flushes (default no-op).
    fn drain_background_flushes(&mut self) {}
    fn direct_signal_insert(&mut self, row: Value) {
        self.add_signal_insert(row);
    }
    fn add_trade_insert(&mut self, _row: Value) {}
    fn add_token_status_update_direct(&mut self, token_address: &str, status: &str) {
        self.add_token_status_update(token_address, status, "");
    }
    /// 代币生命周期分类 run：取或建 (experiment_id, classifier_version, source)。
    fn ensure_lifecycle_run(
        &mut self,
        _experiment_id: &str,
        _classifier_version: &str,
        _definitions: &Value,
        _source: &str,
    ) -> Result<i64, String> {
        Err("ReplaySink 不支持生命周期 run 落库".to_string())
    }
    /// 分类段幂等写入 (run_id, token_address, start_block)。
    fn upsert_lifecycle_segments(&mut self, _run_id: i64, _rows: &[Value]) -> Result<(), String> {
        Ok(())
    }
}

// ───────────────────────────── config ─────────────────────────────

#[derive(Debug, Clone)]
pub struct ReplayConfig {
    pub experiment_id: String,
    pub initial_balance: f64,
    pub platforms: Vec<String>,
    pub source_experiment_id: Option<String>,
    pub window_start_ms: Option<f64>,
    pub window_end_ms: Option<f64>,
    pub tick_build_skip: bool,
    pub dust_tick_gate: bool,
    pub min_tick_bnb: f64,
    pub fa_prune_max_age_ms: f64,
    pub fa_prune_interval_ms: f64,
    pub pre_filter_ranges: Vec<FaAgeRange>,
    pub pre_filter_enabled: bool,
    pub stalled_sell_leg_scan_enabled: bool,
    pub stalled_scan_after_sec: f64,
    pub stop_loss_enabled: bool,
    pub stop_loss_scan_ms: Option<f64>,
    pub burst_cooldown_enabled: bool,
    pub premise_enabled: bool,
    pub premise_fail_exit_active: bool,
    pub sell_hard_exits_enabled: bool,
    pub write_buffer_enabled: bool,
    pub signal_debounce_ms: f64,
    pub signal_debounce_max_wait_ms: f64,
    pub buy_signal_cooldown_ms: f64,
    pub buy_signal_max_per_token: f64,
    pub buy_signal_cooldown_ticks: f64,
    pub max_sell_debounce_ms: f64,
    pub burst_cooldown: Option<BurstCooldownConfig>,
    pub strategy_count: usize,
    pub engine_id: Option<String>,
    pub processed_data_points: u64,
    pub graduation_trace_token_meta_key_order: Option<Vec<String>>,
}

impl ReplayConfig {
    pub fn from_backtest(base: &BacktestConfig, bundle: &BacktestStrategyBundle) -> ReplayConfig {
        ReplayConfig {
            experiment_id: base.experiment_id.clone().unwrap_or_default(),
            initial_balance: {
                let n = base.initial_balance.js_to_number();
                if n.is_finite() { n } else { 100.0 }
            },
            platforms: base.platforms.clone(),
            source_experiment_id: base.source_experiment_id.clone(),
            window_start_ms: base.start_time_ms,
            window_end_ms: base.end_time_ms,
            tick_build_skip: base.tick_build_skip,
            dust_tick_gate: base.dust_tick_gate,
            min_tick_bnb: base.min_tick_bnb,
            fa_prune_max_age_ms: base.fa_prune_max_age_ms,
            fa_prune_interval_ms: base.fa_prune_interval_ms,
            pre_filter_ranges: bundle.pre_filter_ranges.clone(),
            pre_filter_enabled: base.fa_pre_filter,
            stalled_sell_leg_scan_enabled: bundle.stalled_sell_leg_scan_enabled,
            stalled_scan_after_sec: bundle.stalled_scan_after_sec,
            stop_loss_enabled: base.stop_loss.enabled(),
            stop_loss_scan_ms: base.stop_loss.scan_interval_ms,
            burst_cooldown_enabled: bundle.burst_cooldown.is_some(),
            premise_enabled: bundle.premise_enabled,
            premise_fail_exit_active: bundle.premise_fail_exit_active,
            sell_hard_exits_enabled: base.sell_hard_exits_enabled,
            write_buffer_enabled: base.write_buffer_enabled,
            signal_debounce_ms: base.signal_debounce_ms,
            signal_debounce_max_wait_ms: base.signal_debounce_max_wait_ms,
            buy_signal_cooldown_ms: base.buy_signal_cooldown_ms,
            buy_signal_max_per_token: base.buy_signal_max_per_token,
            buy_signal_cooldown_ticks: base.buy_signal_cooldown_ticks,
            max_sell_debounce_ms: bundle.max_sell_debounce_ms,
            burst_cooldown: bundle.burst_cooldown,
            strategy_count: bundle.strategy_count,
            engine_id: None,
            processed_data_points: 0,
            graduation_trace_token_meta_key_order: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ReplayRunOutcome {
    pub completed: bool,
    pub error: Option<String>,
    pub metrics: ReplayMetrics,
    pub counters: ReplayCounters,
    pub replay_yield: (u64, f64),
}

// ───────────────────────────── engine ─────────────────────────────

pub struct ReplayEngine {
    pub config: ReplayConfig,
    pub state: ReplayState,
    pub clock: Arc<dyn Clock>,
    pub ticks: Vec<ReplayTick>,
    pub token_meta: TokenMetaMap,
    pub graduation_events: Vec<GradEvent>,
    pub fa: Box<dyn LoopFa>,
    pub hooks: Box<dyn LoopHooks>,
    pub sink: Box<dyn ReplaySink>,
    pub runtime: Option<Box<dyn LoopRuntime>>,
    buy_debouncer: TickDebouncer,
    sell_confirm_debouncer: SellConfirmDebouncer,
    replay_yield: ReplayYielder,
    buy_signal_throttle: BuySignalThrottle,
    pub status: String,
    pub is_stopped: bool,
    pub final_status_set: bool,
    pub loop_count: usize,
    last_snapshot_ts: Option<f64>,
    last_fa_prune_ts: Option<f64>,
    last_stalled_scan_ts: Option<f64>,
    last_stop_loss_scan_ts: Option<f64>,
    last_burst_cd_scan_ts: Option<f64>,
    last_premise_scan_ts: Option<f64>,
    logger: Arc<dyn Logger>,
    total_ticks_for_stats: usize,
    last_metrics: Option<ReplayRunOutcome>,
}

impl ReplayEngine {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        config: ReplayConfig,
        clock: Arc<dyn Clock>,
        logger: Arc<dyn Logger>,
        ticks: Vec<ReplayTick>,
        token_meta: TokenMetaMap,
        graduation_events: Vec<GradEvent>,
        mut fa: Box<dyn LoopFa>,
        hooks: Box<dyn LoopHooks>,
        sink: Box<dyn ReplaySink>,
    ) -> Result<ReplayEngine, String> {
        let buy_debouncer = TickDebouncer::new(
            Some(config.signal_debounce_ms),
            Some(config.signal_debounce_max_wait_ms),
            DebounceMode::Virtual,
        );
        let sell_confirm_debouncer =
            SellConfirmDebouncer::new(Some(0.0), 0.0, 120000.0, DebounceMode::Virtual);
        let replay_yield = ReplayYielder::new(None).map_err(|e| e.to_string())?;
        // Construct throttle: JS passes raw values (undefined/NaN allowed); our
        // config parses defaults.
        let throttle = BuySignalThrottle::new(
            Some(config.buy_signal_cooldown_ms),
            Some(config.buy_signal_max_per_token),
            Some(config.buy_signal_cooldown_ticks),
        );
        if config.pre_filter_enabled {
            if config.pre_filter_ranges.is_empty() {
                fa.set_pre_filter(None);
            } else {
                fa.set_pre_filter(Some(config.pre_filter_ranges.clone()));
            }
        }
        if config.burst_cooldown.is_some() {
            fa.set_burst_crew_ring_enabled(true);
        }
        fa.set_market_feed_enabled(true);
        let mut state = ReplayState::new(config.initial_balance, clock.clone());
        state.metrics.processed_data_points = config.processed_data_points;
        let total_ticks = ticks.len();
        Ok(ReplayEngine {
            config,
            state,
            clock,
            ticks,
            token_meta,
            graduation_events,
            fa,
            hooks,
            sink,
            runtime: None,
            buy_debouncer,
            sell_confirm_debouncer,
            replay_yield,
            buy_signal_throttle: throttle,
            status: "stopped".to_string(),
            is_stopped: false,
            final_status_set: false,
            loop_count: 0,
            last_snapshot_ts: None,
            last_fa_prune_ts: None,
            last_stalled_scan_ts: None,
            last_stop_loss_scan_ts: None,
            last_burst_cd_scan_ts: None,
            last_premise_scan_ts: None,
            logger,
            total_ticks_for_stats: total_ticks,
            last_metrics: None,
        })
    }

    pub fn metrics(&self) -> &ReplayMetrics {
        &self.state.metrics
    }

    /// Attach the production T5/T6/T7 runtime (real buy/sell/execution paths).
    pub fn set_runtime(&mut self, runtime: Box<dyn LoopRuntime>) {
        self.runtime = Some(runtime);
    }

    /// `_getAllHoldings()`: PortfolioManager positions Map insertion order.
    pub fn get_all_holdings(&self) -> Vec<Holding> {
        self.state.get_all_holdings()
    }

    pub fn counters(&self) -> ReplayCounters {
        ReplayCounters {
            dust_ticks_skipped: self.state.dust_ticks_skipped,
            fa_pruned: self.state.fa_pruned,
            pre_filter_skipped: self.fa.pre_filter_skipped(),
            block_clock: None,
        }
    }

    /// `_buildFaPruneProtectedSet`: holdings (lowercase) ∪ buying ∪ selling ∪
    /// unconsumed graduation events (from `_gradEvtIdx`).
    pub fn build_fa_prune_protected_set(&self) -> IndexSet<String> {
        let mut set = IndexSet::new();
        for h in self.state.get_all_holdings() {
            set.insert(h.token_address.to_lowercase());
        }
        for a in &self.state.buying_tokens {
            set.insert(a.to_lowercase());
        }
        for a in &self.state.selling_tokens {
            set.insert(a.to_lowercase());
        }
        if self.state.grad_evt_idx < self.graduation_events.len() {
            for ev in &self.graduation_events[self.state.grad_evt_idx..] {
                set.insert(ev.token.to_lowercase());
            }
        }
        set
    }

    fn observation_now(&self, fallback_ms: f64) -> f64 {
        match self.clock.now_ms(ClockSite::ObservationOnly) {
            Ok(v) => v as f64,
            Err(_) => fallback_ms,
        }
    }

    fn tick_serde_value(t: &ReplayTick) -> Value {
        let mut v = t.to_json();
        if let (Some(obj), Some(vt)) = (v.as_object_mut(), t.vt) {
            let num = if vt.is_finite() {
                serde_json::Number::from_f64(vt)
                    .map(Value::Number)
                    .unwrap_or(Value::Null)
            } else {
                Value::Null
            };
            obj.insert("vt".to_string(), num);
        }
        if let (Some(obj), Some(bt)) = (v.as_object_mut(), &t.block_time) {
            obj.insert("block_time".to_string(), Value::String(bt.clone()));
        }
        v
    }

    fn dispatch_buy_fires(
        &mut self,
        fires: Vec<richer_core::tick_debouncer::TickFireEvent>,
        ticks: &[ReplayTick],
    ) {
        for ev in fires {
            let fire_ts = ev.fire_ts.to_number();
            self.state.metrics.debounce_fired += 1;
            if self.runtime.is_some() {
                {
                    let ctx = ReplayCtx {
                        fa: &mut *self.fa,
                        sink: &mut *self.sink,
                        clock: &*self.clock,
                        config: &self.config,
                        token_meta: &self.token_meta,
                        logger: &*self.logger,
                        buy_signal_throttle: &mut self.buy_signal_throttle,
                        sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
                        ticks,
                        loop_count: self.loop_count as u64,
                    };
                    let state = &mut self.state;
                    if let Some(rt) = self.runtime.as_mut() {
                        let mut ctx = ctx;
                        rt.run_buy_evaluation(&ev.token, ev.tick.as_ref(), fire_ts, &mut ctx, state);
                    }
                }
            } else {
                self.hooks
                    .run_buy_evaluation(&ev.token, ev.tick.as_ref(), fire_ts, &mut self.state);
            }
        }
    }

    fn lifecycle_pre_call(&mut self, token_address: &str, block_number: i64, ts: f64, ticks: &[ReplayTick]) {
        if self.runtime.is_none() {
            return;
        }
        let mut ctx = ReplayCtx {
            fa: &mut *self.fa,
            sink: &mut *self.sink,
            clock: &*self.clock,
            config: &self.config,
            token_meta: &self.token_meta,
            logger: &*self.logger,
            buy_signal_throttle: &mut self.buy_signal_throttle,
            sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
            ticks,
            loop_count: self.loop_count as u64,
        };
        let state = &mut self.state;
        if let Some(rt) = self.runtime.as_mut() {
            rt.pre_lifecycle_tick(token_address, block_number, ts, &mut ctx, state);
        }
    }

    fn lifecycle_observe_call(&mut self, token_address: &str, block_number: i64, ts: f64, ticks: &[ReplayTick]) {
        if self.runtime.is_none() {
            return;
        }
        let mut ctx = ReplayCtx {
            fa: &mut *self.fa,
            sink: &mut *self.sink,
            clock: &*self.clock,
            config: &self.config,
            token_meta: &self.token_meta,
            logger: &*self.logger,
            buy_signal_throttle: &mut self.buy_signal_throttle,
            sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
            ticks,
            loop_count: self.loop_count as u64,
        };
        let state = &mut self.state;
        if let Some(rt) = self.runtime.as_mut() {
            rt.observe_lifecycle_tick(token_address, block_number, ts, &mut ctx, state);
        }
    }

    fn lifecycle_finalize_call(&mut self, ticks: &[ReplayTick]) {
        if self.runtime.is_none() {
            return;
        }
        let mut ctx = ReplayCtx {
            fa: &mut *self.fa,
            sink: &mut *self.sink,
            clock: &*self.clock,
            config: &self.config,
            token_meta: &self.token_meta,
            logger: &*self.logger,
            buy_signal_throttle: &mut self.buy_signal_throttle,
            sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
            ticks,
            loop_count: self.loop_count as u64,
        };
        let state = &mut self.state;
        if let Some(rt) = self.runtime.as_mut() {
            rt.finalize_lifecycle(&mut ctx, state);
        }
    }

    fn dispatch_sell_fires(
        &mut self,
        fires: Vec<richer_core::sell_confirm_debouncer::SellConfirmFireEvent>,
        ticks: &[ReplayTick],
    ) {
        for ev in fires {
            let fire_ts = ev.fire_ts.to_number();
            if self.runtime.is_some() {
                let mut ctx = ReplayCtx {
                    fa: &mut *self.fa,
                    sink: &mut *self.sink,
                    clock: &*self.clock,
                    config: &self.config,
                    token_meta: &self.token_meta,
                    logger: &*self.logger,
                    buy_signal_throttle: &mut self.buy_signal_throttle,
                    sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
                    ticks,
                    loop_count: self.loop_count as u64,
                };
                let state = &mut self.state;
                if let Some(rt) = self.runtime.as_mut() {
                    rt.on_sell_debounce_fire(&ev.token, ev.tick.as_ref(), fire_ts, ev.info.as_ref(), &mut ctx, state);
                }
            } else {
                self.hooks.on_sell_debounce_fire(
                    &ev.token,
                    ev.tick.as_ref(),
                    fire_ts,
                    ev.info.as_ref(),
                    &mut self.state,
                );
            }
        }
    }

    fn premise_observe_call(
        &mut self,
        token_address: &str,
        factors: &FactorMap,
        tick_ts: f64,
        ticks: &[ReplayTick],
    ) -> PremiseVerdict {
        if self.runtime.is_some() {
            let mut ctx = ReplayCtx {
                fa: &mut *self.fa,
                sink: &mut *self.sink,
                clock: &*self.clock,
                config: &self.config,
                token_meta: &self.token_meta,
                logger: &*self.logger,
                buy_signal_throttle: &mut self.buy_signal_throttle,
                sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
                ticks,
                loop_count: self.loop_count as u64,
            };
            let state = &mut self.state;
            if let Some(rt) = self.runtime.as_mut() {
                return rt.premise_observe(token_address, factors, tick_ts, &mut ctx, state);
            }
        }
        self.hooks
            .premise_observe(token_address, factors, tick_ts, &mut self.state)
    }

    fn premise_confirm_gate_call(
        &mut self,
        token: &PoolToken,
        factors: &FactorMap,
        tick_ts: f64,
        ticks: &[ReplayTick],
    ) -> PremiseConfirmGate {
        if self.runtime.is_some() {
            let mut ctx = ReplayCtx {
                fa: &mut *self.fa,
                sink: &mut *self.sink,
                clock: &*self.clock,
                config: &self.config,
                token_meta: &self.token_meta,
                logger: &*self.logger,
                buy_signal_throttle: &mut self.buy_signal_throttle,
                sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
                ticks,
                loop_count: self.loop_count as u64,
            };
            let state = &mut self.state;
            if let Some(rt) = self.runtime.as_mut() {
                return rt.premise_confirm_gate(token, factors, tick_ts, &mut ctx, state);
            }
        }
        self.hooks
            .premise_confirm_gate(token, factors, tick_ts, &mut self.state)
    }

    fn hard_exit_hit_chain_call(
        &mut self,
        token_address: &str,
        factors: &FactorMap,
        tick_ts: f64,
        tick_now: f64,
        ticks: &[ReplayTick],
    ) -> Option<HardExitKind> {
        if self.runtime.is_some() {
            let mut ctx = ReplayCtx {
                fa: &mut *self.fa,
                sink: &mut *self.sink,
                clock: &*self.clock,
                config: &self.config,
                token_meta: &self.token_meta,
                logger: &*self.logger,
                buy_signal_throttle: &mut self.buy_signal_throttle,
                sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
                ticks,
                loop_count: self.loop_count as u64,
            };
            let state = &mut self.state;
            if let Some(rt) = self.runtime.as_mut() {
                return rt.hard_exit_hit_chain(
                    token_address,
                    factors,
                    tick_ts,
                    tick_now,
                    &mut ctx,
                    state,
                );
            }
        }
        for kind in [
            HardExitKind::FirstBlock,
            HardExitKind::NoBuy,
            HardExitKind::SlamNoCover,
            HardExitKind::PostFillWash,
            HardExitKind::PostFillRtWave,
            HardExitKind::StopLoss,
        ] {
            if self
                .hooks
                .hard_exit_hit(kind, token_address, factors, tick_ts, tick_now, &mut self.state)
            {
                return Some(kind);
            }
        }
        None
    }

    fn emit_hard_exit_sell_call(
        &mut self,
        kind: HardExitKind,
        token: &PoolToken,
        factors: &FactorMap,
        now_ts: f64,
        tick: Option<&ReplayTick>,
        ticks: &[ReplayTick],
    ) -> TradeOutcome {
        if self.runtime.is_some() {
            let mut ctx = ReplayCtx {
                fa: &mut *self.fa,
                sink: &mut *self.sink,
                clock: &*self.clock,
                config: &self.config,
                token_meta: &self.token_meta,
                logger: &*self.logger,
                buy_signal_throttle: &mut self.buy_signal_throttle,
                sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
                ticks,
                loop_count: self.loop_count as u64,
            };
            let state = &mut self.state;
            if let Some(rt) = self.runtime.as_mut() {
                return rt.emit_hard_exit_sell(kind, token, factors, now_ts, tick, &mut ctx, state);
            }
        }
        self.hooks
            .emit_hard_exit_sell(kind, token, factors, now_ts, tick, &mut self.state)
    }

    fn evaluate_sell_path_call(
        &mut self,
        token: &PoolToken,
        factors: &FactorMap,
        tick: &ReplayTick,
        ticks: &[ReplayTick],
    ) -> TradeOutcome {
        if self.runtime.is_some() {
            let mut ctx = ReplayCtx {
                fa: &mut *self.fa,
                sink: &mut *self.sink,
                clock: &*self.clock,
                config: &self.config,
                token_meta: &self.token_meta,
                logger: &*self.logger,
                buy_signal_throttle: &mut self.buy_signal_throttle,
                sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
                ticks,
                loop_count: self.loop_count as u64,
            };
            let state = &mut self.state;
            if let Some(rt) = self.runtime.as_mut() {
                return rt.evaluate_sell_path(token, factors, tick, &mut ctx, state);
            }
        }
        self.hooks
            .evaluate_sell_path(token, factors, tick, &mut self.state)
    }

    fn scan_stalled_call(&mut self, ts: f64, ticks: &[ReplayTick]) {
        if self.runtime.is_some() {
            let mut ctx = ReplayCtx {
                fa: &mut *self.fa,
                sink: &mut *self.sink,
                clock: &*self.clock,
                config: &self.config,
                token_meta: &self.token_meta,
                logger: &*self.logger,
                buy_signal_throttle: &mut self.buy_signal_throttle,
                sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
                ticks,
                loop_count: self.loop_count as u64,
            };
            let state = &mut self.state;
            if let Some(rt) = self.runtime.as_mut() {
                rt.scan_stalled_sell_legs(ts, &mut ctx, state);
            }
        } else {
            self.hooks.scan_stalled_sell_legs(ts, &mut self.state);
        }
    }

    fn scan_burst_call(&mut self, ts: f64, ticks: &[ReplayTick]) {
        if self.runtime.is_some() {
            let mut ctx = ReplayCtx {
                fa: &mut *self.fa,
                sink: &mut *self.sink,
                clock: &*self.clock,
                config: &self.config,
                token_meta: &self.token_meta,
                logger: &*self.logger,
                buy_signal_throttle: &mut self.buy_signal_throttle,
                sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
                ticks,
                loop_count: self.loop_count as u64,
            };
            let state = &mut self.state;
            if let Some(rt) = self.runtime.as_mut() {
                rt.scan_burst_cooldown(ts, &mut ctx, state);
            }
        } else {
            self.hooks.scan_burst_cooldown(ts, &mut self.state);
        }
    }

    fn scan_premise_call(&mut self, ts: f64, ticks: &[ReplayTick]) {
        if self.runtime.is_some() {
            let mut ctx = ReplayCtx {
                fa: &mut *self.fa,
                sink: &mut *self.sink,
                clock: &*self.clock,
                config: &self.config,
                token_meta: &self.token_meta,
                logger: &*self.logger,
                buy_signal_throttle: &mut self.buy_signal_throttle,
                sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
                ticks,
                loop_count: self.loop_count as u64,
            };
            let state = &mut self.state;
            if let Some(rt) = self.runtime.as_mut() {
                rt.scan_premise_exit(ts, &mut ctx, state);
            }
        } else {
            self.hooks.scan_premise_exit(ts, &mut self.state);
        }
    }

    fn scan_stop_loss_call(&mut self, ts: f64, ticks: &[ReplayTick]) {
        if self.runtime.is_some() {
            let mut ctx = ReplayCtx {
                fa: &mut *self.fa,
                sink: &mut *self.sink,
                clock: &*self.clock,
                config: &self.config,
                token_meta: &self.token_meta,
                logger: &*self.logger,
                buy_signal_throttle: &mut self.buy_signal_throttle,
                sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
                ticks,
                loop_count: self.loop_count as u64,
            };
            let state = &mut self.state;
            if let Some(rt) = self.runtime.as_mut() {
                rt.scan_holdings_stop_loss(ts, &mut ctx, state);
            }
        } else {
            self.hooks.scan_holdings_stop_loss(ts, &mut self.state);
        }
    }

    fn drain_inflight_call(&mut self, ticks: &[ReplayTick]) {
        if self.runtime.is_some() {
            let mut ctx = ReplayCtx {
                fa: &mut *self.fa,
                sink: &mut *self.sink,
                clock: &*self.clock,
                config: &self.config,
                token_meta: &self.token_meta,
                logger: &*self.logger,
                buy_signal_throttle: &mut self.buy_signal_throttle,
                sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
                ticks,
                loop_count: self.loop_count as u64,
            };
            let state = &mut self.state;
            if let Some(rt) = self.runtime.as_mut() {
                rt.drain_inflight(state);
                let _ = &mut ctx;
            }
        } else {
            self.hooks.drain_inflight(&mut self.state);
        }
    }

    fn fp_retry_due_call(&mut self, token_address: &str, tick_now: f64, ticks: &[ReplayTick]) -> bool {
        if self.runtime.is_some() {
            let mut ctx = ReplayCtx {
                fa: &mut *self.fa,
                sink: &mut *self.sink,
                clock: &*self.clock,
                config: &self.config,
                token_meta: &self.token_meta,
                logger: &*self.logger,
                buy_signal_throttle: &mut self.buy_signal_throttle,
                sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
                ticks,
                loop_count: self.loop_count as u64,
            };
            let state = &mut self.state;
            if let Some(rt) = self.runtime.as_mut() {
                return rt.fp_retry_due(token_address, tick_now, &mut ctx, state);
            }
        }
        self.hooks.fp_retry_due(token_address, tick_now, &mut self.state)
    }

    fn try_fp_retry_call(
        &mut self,
        token_address: &str,
        token: &PoolToken,
        factors: Option<&FactorMap>,
        tick: &ReplayTick,
        tick_now: f64,
        ticks: &[ReplayTick],
    ) -> bool {
        if self.runtime.is_some() {
            let mut ctx = ReplayCtx {
                fa: &mut *self.fa,
                sink: &mut *self.sink,
                clock: &*self.clock,
                config: &self.config,
                token_meta: &self.token_meta,
                logger: &*self.logger,
                buy_signal_throttle: &mut self.buy_signal_throttle,
                sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
                ticks,
                loop_count: self.loop_count as u64,
            };
            let state = &mut self.state;
            if let Some(rt) = self.runtime.as_mut() {
                return rt.try_fp_retry(token_address, token, factors, tick, tick_now, &mut ctx, state);
            }
        }
        self.hooks
            .try_fp_retry(token_address, token, factors, tick, tick_now, &mut self.state)
    }

    fn force_sell_one_call(
        &mut self,
        request: &ForceSellRequest,
        ticks: &[ReplayTick],
    ) -> ForceSellOutcome {
        if self.runtime.is_some() {
            let mut ctx = ReplayCtx {
                fa: &mut *self.fa,
                sink: &mut *self.sink,
                clock: &*self.clock,
                config: &self.config,
                token_meta: &self.token_meta,
                logger: &*self.logger,
                buy_signal_throttle: &mut self.buy_signal_throttle,
                sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
                ticks,
                loop_count: self.loop_count as u64,
            };
            let state = &mut self.state;
            if let Some(rt) = self.runtime.as_mut() {
                return rt.force_sell_one(request, &mut ctx, state);
            }
        }
        self.hooks.force_sell_one(request, &mut self.state)
    }

    fn emit_sell_signal_call(
        &mut self,
        token: &PoolToken,
        strategy: &Value,
        factors: &FactorMap,
        now_ts: f64,
        tick: Option<&ReplayTick>,
        ticks: &[ReplayTick],
    ) -> TradeOutcome {
        if self.runtime.is_some() {
            let mut ctx = ReplayCtx {
                fa: &mut *self.fa,
                sink: &mut *self.sink,
                clock: &*self.clock,
                config: &self.config,
                token_meta: &self.token_meta,
                logger: &*self.logger,
                buy_signal_throttle: &mut self.buy_signal_throttle,
                sell_confirm_debouncer: &mut self.sell_confirm_debouncer,
                ticks,
                loop_count: self.loop_count as u64,
            };
            let state = &mut self.state;
            if let Some(rt) = self.runtime.as_mut() {
                return rt.emit_sell_signal(token, strategy, factors, now_ts, tick, &mut ctx, state);
            }
        }
        self.hooks
            .emit_sell_signal(token, strategy, factors, now_ts, tick, &mut self.state)
    }

    fn update_experiment_status(&mut self, status: &str) {
        match self.build_status_payload(status) {
            Ok(payload) => {
                if let Err(e) = self.sink.update_experiment_status(status, payload) {
                    self.log(LogLevel::Error, "BacktestEngine", &format!("更新实验状态失败 | status={} error={}", status, e));
                }
            }
            Err(e) => {
                self.log(LogLevel::Error, "BacktestEngine", &format!("更新实验状态失败 | status={} error={}", status, e));
            }
        }
    }

    fn build_status_payload(&self, status: &str) -> Result<Value, String> {
        let updated_at = self
            .clock
            .now_iso(ClockSite::ExperimentStatusUpdatedAt)
            .map_err(|e| e.0)?;
        let mut m = Map::new();
        m.insert("status".into(), Value::String(status.to_string()));
        m.insert("updated_at".into(), Value::String(updated_at));
        if status == "running" {
            let started = self
                .clock
                .now_iso(ClockSite::ExperimentStatusStartedAt)
                .map_err(|e| e.0)?;
            m.insert("started_at".into(), Value::String(started));
            m.insert("stopped_at".into(), Value::Null);
        }
        if matches!(status, "stopped" | "completed" | "error") {
            let stopped = self
                .clock
                .now_iso(ClockSite::ExperimentStatusStoppedAt)
                .map_err(|e| e.0)?;
            m.insert("stopped_at".into(), Value::String(stopped));
        }
        Ok(Value::Object(m))
    }

    fn build_snapshot_row(
        &self,
        timestamp_for_virtual: Option<&str>,
    ) -> Result<Value, String> {
        let (snapshot_time, meta_timestamp) = match timestamp_for_virtual {
            Some(iso) => (iso.to_string(), iso.to_string()),
            None => {
                let st = self
                    .clock
                    .now_iso(ClockSite::SnapshotTimeDirect)
                    .map_err(|e| e.0)?;
                let mt = self
                    .clock
                    .now_iso(ClockSite::SnapshotMetaTimestamp)
                    .map_err(|e| e.0)?;
                (st, mt)
            }
        };
        let total_value = self.state.total_value();
        let cash = self.state.cash;
        let positions_count = self.state.holdings.len();
        let js_str = |x: f64| -> String {
            if x == 0.0 || x.is_nan() {
                "0".to_string()
            } else {
                jsnum::number_to_string(x)
            }
        };
        let meta = js_json::JsonValue::object(vec![
            ("loop_count".into(), js_json::JsonValue::Number(self.loop_count as f64)),
            ("availableBalance".into(), js_json::JsonValue::String("0".into())),
            ("totalInvested".into(), js_json::JsonValue::String("0".into())),
            ("totalPnL".into(), js_json::JsonValue::String("0".into())),
            ("timestamp".into(), js_json::JsonValue::String(meta_timestamp)),
        ]);
        let mut row = Map::new();
        row.insert("experiment_id".into(), Value::String(self.config.experiment_id.clone()));
        row.insert("snapshot_time".into(), Value::String(snapshot_time));
        let total_value_str = self
            .state
            .total_value_decimal
            .clone()
            .unwrap_or_else(|| js_str(total_value));
        let cash_str = self
            .state
            .cash_decimal
            .clone()
            .unwrap_or_else(|| js_str(cash));
        row.insert("total_value".into(), Value::String(total_value_str.clone()));
        row.insert("total_value_change".into(), Value::String("0".into()));
        row.insert("total_value_change_percent".into(), Value::String("0".into()));
        row.insert("cash_balance".into(), Value::String(cash_str.clone()));
        row.insert("cash_native_balance".into(), Value::String(cash_str));
        row.insert(
            "total_portfolio_value_native".into(),
            Value::String(total_value_str),
        );
        row.insert("token_positions".into(), Value::String("[]".into()));
        row.insert(
            "positions_count".into(),
            Value::Number(serde_json::Number::from(positions_count as u64)),
        );
        row.insert("metadata".into(), Value::String(meta.stringify()));
        Ok(Value::Object(row))
    }

    /// `_createPortfolioSnapshot(virtualTs)` semantics. With buffer enabled
    /// uses the virtual/stop timestamp; with buffer disabled JS delegates to
    /// super (two independent wall-clock reads).
    fn create_portfolio_snapshot(&mut self, mode: SnapshotMode) {
        if !self.config.write_buffer_enabled {
            // super._createPortfolioSnapshot(): direct wall sites; StopSnapshotTime
            // is still evaluated first by the override in JS.
            if matches!(mode, SnapshotMode::Stop) {
                let _ = self.clock.now_iso(ClockSite::StopSnapshotTime);
            }
            if let Ok(row) = self.build_snapshot_row(None) {
                self.sink.record_portfolio_snapshot(row, false);
            }
            return;
        }
        let ts_iso = match mode {
            SnapshotMode::Virtual(ts) => match crate::time_iso::to_iso_string(ts) {
                Ok(s) => Some(s),
                Err(_) => None,
            },
            SnapshotMode::Stop => self
                .clock
                .now_iso(ClockSite::StopSnapshotTime)
                .ok(),
        };
        let Some(ts_iso) = ts_iso else {
            return;
        };
        if let Ok(row) = self.build_snapshot_row(Some(&ts_iso)) {
            self.sink.record_portfolio_snapshot(row, true);
        }
    }

    fn register_token(&mut self, tick: &ReplayTick) {
        let token_address = tick.token_address.clone();
        self.state.seen_tokens.insert(token_address.clone());
        // Extract every meta-derived value while borrowing `self.token_meta`
        // immutably; the previous `meta.clone()` deep-cloned the full meta
        // JsonValue per token (15k tokens/window).
        let (
            created_at_sec,
            total_supply,
            grad,
            launch,
            symbol_meta,
            name_meta,
            creator_meta,
            create_tx_meta,
            platform_meta,
            creator_raw,
        ) = {
            let meta_ref = self.token_meta.get(&token_address);
            let created_at_sec = meta_ref
                .and_then(|m| m.get("createdAtSec"))
                .map(|v| v.js_to_number())
                .filter(|n| *n != 0.0 && !n.is_nan())
                .unwrap_or_else(|| (tick.timestamp / 1000.0).floor());
            let meta_str = |key: &str| -> Option<String> {
                meta_ref
                    .and_then(|m| m.get(key))
                    .filter(|v| v.truthy())
                    .map(|v| v.js_to_string())
            };
            let total_supply = meta_ref
                .and_then(|m| m.get("totalSupply"))
                .map(|v| v.js_to_number())
                .filter(|n| *n != 0.0 && !n.is_nan())
                .unwrap_or(0.0);
            let grad = meta_ref
                .and_then(|m| m.get("graduationThresholdBnb"))
                .and_then(|v| v.as_f64());
            let launch = meta_ref
                .and_then(|m| m.get("launchPriceBnb"))
                .and_then(|v| v.as_f64());
            let creator_raw = match meta_ref.and_then(|m| m.get("creator")) {
                Some(v) if v.truthy() => Some(Some(v.js_to_string())),
                Some(JsonValue::Null) => Some(None),
                _ => None,
            };
            (
                created_at_sec,
                total_supply,
                grad,
                launch,
                meta_str("symbol"),
                meta_str("name"),
                meta_str("creator"),
                meta_str("createTxHash"),
                meta_str("platform"),
                creator_raw,
            )
        };
        let info = FaRegisterInfo {
            created_at_ms: created_at_sec * 1000.0,
            total_supply,
            symbol: symbol_meta.clone().unwrap_or_default(),
            name: None,
            creator_address: creator_meta.clone(),
            create_tx_hash: create_tx_meta.clone(),
            platform: if tick.platform.is_empty() {
                None
            } else {
                Some(tick.platform.clone())
            },
            graduation_threshold_bnb: grad,
            launch_price_bnb: launch,
        };
        self.fa.register_token(&token_address, &info, tick.timestamp);
        let platform = platform_meta
            .or_else(|| {
                if tick.platform.is_empty() {
                    None
                } else {
                    Some(tick.platform.clone())
                }
            })
            .or_else(|| self.config.platforms.first().cloned())
            .unwrap_or_else(|| "fourmeme".to_string());
        let symbol = symbol_meta.unwrap_or_default();
        let pool_name = name_meta.or_else(|| Some(symbol.clone())).unwrap_or_default();
        let pool_data = json!({
            "token": token_address.clone(),
            "chain": "bsc",
            "platform": platform.clone(),
            "data_source": "wss",
            "name": pool_name,
            "symbol": symbol.clone(),
            "created_at": created_at_sec,
            "current_price_usd": Value::Null,
            "creator_address": creator_meta.clone(),
        });
        self.state.add_pool_token(&pool_data);
        // experiment_tokens INSERT (buffer or direct), exact row shape.
        let mut row = Map::new();
        row.insert("experiment_id".into(), Value::String(self.config.experiment_id.clone()));
        row.insert("token_address".into(), Value::String(token_address.clone()));
        row.insert("token_symbol".into(), Value::String(symbol));
        row.insert("blockchain".into(), Value::String("bsc".into()));
        row.insert("platform".into(), Value::String(platform.clone()));
        row.insert("data_source".into(), Value::String("wss".into()));
        let discovered_at = match crate::time_iso::to_iso_string(created_at_sec * 1000.0) {
            Ok(s) => s,
            Err(e) => {
                self.log(
                    LogLevel::Error,
                    "BacktestEngine",
                    &format!("回放代币落库失败 | {} {}", token_address, e),
                );
                return;
            }
        };
        row.insert("discovered_at".into(), Value::String(discovered_at));
        row.insert("status".into(), Value::String("monitoring".into()));
        let mut raw = Map::new();
        raw.insert("source".into(), Value::String("wss_tick_replay".into()));
        raw.insert(
            "totalSupply".into(),
            if total_supply == 0.0 {
                Value::Number(0.into())
            } else {
                serde_json::Number::from_f64(total_supply)
                    .map(Value::Number)
                    .unwrap_or(Value::Null)
            },
        );
        match creator_raw {
            Some(Some(c)) => {
                raw.insert("creator".into(), Value::String(c));
            }
            Some(None) => {
                raw.insert("creator".into(), Value::Null);
            }
            None => {}
        }
        row.insert("raw_api_data".into(), Value::Object(raw));
        if let Some(c) = creator_meta {
            row.insert("creator_address".into(), Value::String(c));
        }
        if let Err(e) = self.sink.insert_token_row(Value::Object(row)) {
            self.log(
                LogLevel::Error,
                "BacktestEngine",
                &format!("回放代币落库失败 | {} {}", token_address, e),
            );
        }
    }

    fn reanchor_after_prune(&mut self, tick: &ReplayTick) {
        let addr = &tick.token_address;
        let meta = self.token_meta.get(addr);
        let created_at_sec = meta
            .and_then(|m| m.get("createdAtSec"))
            .map(|v| v.js_to_number())
            .filter(|n| *n != 0.0 && !n.is_nan())
            .unwrap_or_else(|| (tick.timestamp / 1000.0).floor());
        let info = FaRegisterInfo {
            created_at_ms: created_at_sec * 1000.0,
            total_supply: meta
                .and_then(|m| m.get("totalSupply"))
                .map(|v| v.js_to_number())
                .filter(|n| *n != 0.0 && !n.is_nan())
                .unwrap_or(0.0),
            symbol: meta
                .and_then(|m| m.get("symbol"))
                .filter(|v| v.truthy())
                .map(|v| v.js_to_string())
                .unwrap_or_default(),
            name: None,
            creator_address: meta
                .and_then(|m| m.get("creator"))
                .filter(|v| v.truthy())
                .map(|v| v.js_to_string()),
            create_tx_hash: meta
                .and_then(|m| m.get("createTxHash"))
                .filter(|v| v.truthy())
                .map(|v| v.js_to_string()),
            platform: if tick.platform.is_empty() {
                None
            } else {
                Some(tick.platform.clone())
            },
            graduation_threshold_bnb: meta
                .and_then(|m| m.get("graduationThresholdBnb"))
                .and_then(|v| v.as_f64()),
            launch_price_bnb: meta
                .and_then(|m| m.get("launchPriceBnb"))
                .and_then(|v| v.as_f64()),
        };
        self.fa.register_token(addr, &info, tick.timestamp);
    }

    fn emit_graduation_sell(&mut self, token: &PoolToken, evt: &GradEvent, ticks: &[ReplayTick]) -> TradeOutcome {
        let addr = token.token.clone();
        if self.state.graduation_sold_tokens.contains(&addr) {
            return TradeOutcome::ok();
        }
        let factors = match self.fa.build_factor_map(&addr, evt.ts_ms) {
            Some(f) => f,
            None => return TradeOutcome::fail("无因子（价格史空）"),
        };
        let strategy = json!({
            "id": "graduationSell",
            "name": "毕业事件全清",
            "action": "sell",
            "sellPercentage": 1,
            "cards": "all",
            "bypassDebounce": true,
            "priority": 0,
            "lockTokenAfterSell": false,
            "maxExecutions": null,
            "cumulativeLossLockPct": null,
        });
        let sym = token.symbol.clone().unwrap_or_default();
        let short = if sym.is_empty() {
            addr.chars().take(10).collect::<String>()
        } else {
            sym
        };
        let progress = factors
            .get("graduationProgress")
            .map(|v| match v {
                FactorValue::Number(n) => jsnum::to_fixed(*n, Some(&jsnum::JsValue::Number(3.0)))
                    .unwrap_or_else(|_| "NaN".into()),
                _ => "undefined".into(),
            })
            .unwrap_or_else(|| "undefined".into());
        let funds_display = evt.funds_bnb.js_to_string();
        self.log(
            LogLevel::Info,
            "Graduation",
            &format!(
                "{} 毕业事件驱动全清(回放) | funds={} BNB 余仓按断流前最后可靠价落袋 graduationProgress={}",
                short, funds_display, progress
            ),
        );
        let result = self.emit_sell_signal_call(
            token,
            &strategy,
            &factors,
            evt.ts_ms,
            None,
            ticks,
        );
        if result.success {
            self.state.graduation_sold_tokens.insert(addr);
        }
        result
    }

    fn consume_graduation_events(&mut self, up_to_ts: f64, ticks: &[ReplayTick]) {
        while self.state.grad_evt_idx < self.graduation_events.len() {
            let evt = self.graduation_events[self.state.grad_evt_idx].clone();
            if evt.ts_ms > up_to_ts {
                break;
            }
            let funds = match &evt.funds_bnb {
                crate::js_json::JsonValue::Number(n) => Some(*n),
                _ => None,
            };
            let quote = match &evt.quote_token {
                crate::js_json::JsonValue::String(s) => Some(s.as_str()),
                _ => None,
            };
            self.fa.note_graduation(&evt.token, funds, quote);
            self.state.graduated_tokens.insert(evt.token.clone());
            let token_opt = self
                .state
                .get_pool_token(&evt.token, Some("bsc"))
                .cloned();
            if let Some(token) = token_opt {
                if token.status == "bought"
                    && !self.state.graduation_sold_tokens.contains(&evt.token)
                {
                    let result = self.emit_graduation_sell(&token, &evt, ticks);
                    if !result.success {
                        break; // failure: don't advance pointer; retry next tick
                    }
                }
            }
            self.state.grad_evt_idx += 1;
        }
    }

    fn force_sell_all_remaining(&mut self, last_ts: f64, ticks: &[ReplayTick]) {
        let holdings = self.state.get_all_holdings();
        if holdings.is_empty() {
            return;
        }
        self.log(
            LogLevel::Info,
            "BacktestEngine",
            &format!("回放结束，强平 {} 个持仓", holdings.len()),
        );
        for holding in holdings {
            let token_address = holding.token_address.clone();
            let token = self
                .state
                .get_pool_token(&token_address, Some("bsc"))
                .cloned();
            let factors = self.fa.build_factor_map(&token_address, last_ts);
            let price = factors
                .as_ref()
                .and_then(|f| f.get("currentPrice"))
                .and_then(|v| match v {
                    FactorValue::Number(n) => Some(*n),
                    _ => None,
                })
                .unwrap_or(0.0);
            if !(price > 0.0) {
                let sym = token
                    .as_ref()
                    .and_then(|t| t.symbol.clone())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| token_address.clone());
                self.log(
                    LogLevel::Warn,
                    "BacktestEngine",
                    &format!("强平跳过（无价格）| {}", sym),
                );
                continue;
            }
            let buy_price = holding
                .average_purchase_price()
                .or_else(|| token.as_ref().and_then(|t| t.buy_price));
            let profit_percent = match buy_price {
                Some(bp) if bp != 0.0 => Some((price - bp) / bp * 100.0),
                _ => None,
            };
            let symbol = token
                .as_ref()
                .and_then(|t| t.symbol.clone())
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    if holding.token_symbol.is_empty() {
                        None
                    } else {
                        Some(holding.token_symbol.clone())
                    }
                })
                .unwrap_or_default();
            let hold_duration = token
                .as_ref()
                .and_then(|t| t.buy_time)
                .filter(|bt| *bt != 0.0)
                .map(|bt| (last_ts - bt) / 1000.0);
            let req = ForceSellRequest {
                token_address,
                symbol,
                price,
                buy_price,
                profit_percent,
                hold_duration,
                sell_percentage: 1.0,
                last_ts,
                factors: factors.clone(),
            };
            let outcome = self.force_sell_one_call(&req, ticks);
            if !outcome.signal_saved {
                continue;
            }
            self.state.metrics.total_signals += 1;
            if outcome.executed {
                self.state.metrics.executed_signals += 1;
            }
        }
    }

    fn log(&self, level: LogLevel, tag: &str, msg: &str) {
        self.logger.log(
            level,
            Some(self.config.experiment_id.as_str()),
            tag,
            msg,
        );
    }

    /// JS `start()`: write `experiments` running status then run the main loop.
    pub fn start(&mut self) -> ReplayRunOutcome {
        self.status = "running".to_string();
        self.update_experiment_status("running");
        self.run()
    }

    /// Run the replay main loop (JS `_runMainLoop` semantics: catches internal
    /// errors, writes failed status, never panics; returns outcome).
    pub fn run(&mut self) -> ReplayRunOutcome {
        self.status = "running".to_string();
        let mut completed_successfully = false;
        let inner = self.run_inner(&mut completed_successfully);
        if let Err(msg) = &inner {
            self.log(
                LogLevel::Error,
                "BacktestEngine",
                &format!("❌ 回放执行失败: {}", msg),
            );
            self.log(LogLevel::Error, "BacktestEngine", "Stack trace");
        }
        // finally block
        self.fa.set_market_feed_enabled(false);
        self.sink.drain_background_flushes();
        self.sink.drain_direct_writes();
        self.sink.destroy_tpa();
        let final_status = if completed_successfully && inner.is_ok() {
            "completed"
        } else {
            "failed"
        };
        self.update_experiment_status(final_status);
        self.final_status_set = true;
        self.status = final_status.to_string();
        self.log(
            LogLevel::Info,
            "BacktestEngine",
            &format!("📊 实验终态: {}", final_status),
        );
        if final_status == "completed" && self.final_status_set {
            match self.sink.calculate_stats(&self.config.experiment_id) {
                Ok(summary) => {
                    let stats_val = if summary.stats_json.is_null() {
                        json!({
                            "tokenCount": summary.token_count,
                            "winRate": summary.win_rate,
                            "bnbChange": summary.bnb_change,
                            "totalReturn": summary.total_return,
                        })
                    } else {
                        summary.stats_json.clone()
                    };
                    match self.sink.write_stats(&self.config.experiment_id, stats_val) {
                        Ok(()) => {
                            let fixed = |x: f64, d: usize| -> String {
                                jsnum::to_fixed(x, Some(&jsnum::JsValue::Number(d as f64)))
                                    .unwrap_or_else(|_| "NaN".to_string())
                            };
                            let sign = |x: f64| if x >= 0.0 { "+" } else { "" };
                            self.log(
                                LogLevel::Info,
                                "BacktestEngine",
                                &format!(
                                    "📊 收益统计已写入: {} 票 | 胜率 {}% | 净额 {}{} BNB | 收益率 {}{}%",
                                    summary.token_count,
                                    fixed(summary.win_rate, 1),
                                    sign(summary.bnb_change),
                                    fixed(summary.bnb_change, 4),
                                    sign(summary.total_return),
                                    fixed(summary.total_return, 2)
                                ),
                            );
                        }
                        Err(e) => {
                            self.log(
                                LogLevel::Error,
                                "BacktestEngine",
                                &format!("回测结束 stats 计算失败（终态不受影响）: {}", e),
                            );
                        }
                    }
                }
                Err(e) => {
                    self.log(
                        LogLevel::Error,
                        "BacktestEngine",
                        &format!("回测结束 stats 计算失败（终态不受影响）: {}", e),
                    );
                }
            }
        }
        let ry = self.replay_yield.stats();
        let counters = ReplayCounters {
            dust_ticks_skipped: self.state.dust_ticks_skipped,
            fa_pruned: self.state.fa_pruned,
            pre_filter_skipped: self.fa.pre_filter_skipped(),
            block_clock: None,
        };
        let outcome = ReplayRunOutcome {
            completed: final_status == "completed",
            error: inner.err(),
            metrics: self.state.metrics.clone(),
            counters,
            replay_yield: (ry.yields, ry.max_gap_ms),
        };
        self.last_metrics = Some(outcome.clone());
        outcome
    }

    fn run_inner(&mut self, completed_successfully: &mut bool) -> Result<(), String> {
        self.log(
            LogLevel::Info,
            "BacktestEngine",
            &format!(
                "📊 开始回放：{} 笔 tick，{} 个策略",
                self.total_ticks_for_stats,
                self.config.strategy_count
            ),
        );
        let start_obs = self.observation_now(0.0);
        let ticks_snapshot = std::mem::take(&mut self.ticks);
        let needs_buy_tick_json = self
            .runtime
            .as_ref()
            .map(|r| r.needs_buy_tick_json())
            .unwrap_or(true);
        let mut processed: usize = 0;
        let result = (|| -> Result<(), String> {
            for i in 0..ticks_snapshot.len() {
                let tick = &ticks_snapshot[i];
                let tick_ts = tick.timestamp;
                let tick_now = tick.vt.unwrap_or(tick_ts);

                // ① replay yield (top of tick, before any continue)
                let obs = self.observation_now(tick_now);
                if let Some(p) = self.replay_yield.tick(obs) {
                    self.replay_yield.complete(p, obs);
                }

                // ② stall sell-leg 1s catch-up (before advance)
                if self.config.stalled_sell_leg_scan_enabled {
                    let mut scan_ts = self.last_stalled_scan_ts;
                    match scan_ts {
                        None => {
                            scan_ts = Some(tick_ts);
                            self.hooks
                                .scan_stalled_sell_legs(tick_ts, &mut self.state);
                        }
                        Some(mut ts) => {
                            while ts + 1000.0 <= tick_ts {
                                ts += 1000.0;
                                self.scan_stalled_call(ts, &ticks_snapshot);
                            }
                            scan_ts = Some(ts);
                        }
                    }
                    self.last_stalled_scan_ts = scan_ts;
                }

                // ③ virtual clock advance (buy uses tickNow; sell confirm uses tickTs)
                let buy_fires = self.buy_debouncer.advance(tick_now);
                let sell_fires = self.sell_confirm_debouncer.advance(tick_ts);
                self.dispatch_buy_fires(buy_fires, &ticks_snapshot);
                self.dispatch_sell_fires(sell_fires, &ticks_snapshot);
                self.drain_inflight_call(&ticks_snapshot);

                // ④ 30s snapshot bucket + FA prune
                if self.last_snapshot_ts.is_none()
                    || tick_ts - self.last_snapshot_ts.unwrap_or(0.0) >= 30_000.0
                {
                    self.last_snapshot_ts = Some(tick_ts);
                    self.loop_count += 1;
                    self.create_portfolio_snapshot(SnapshotMode::Virtual(tick_ts));
                    if self.config.fa_prune_max_age_ms > 0.0
                        && (self.last_fa_prune_ts.is_none()
                            || tick_ts - self.last_fa_prune_ts.unwrap_or(0.0)
                                >= self.config.fa_prune_interval_ms)
                    {
                        self.last_fa_prune_ts = Some(tick_ts);
                        let protected = self.build_fa_prune_protected_set();
                        let pruned_res = self.fa.prune_stale_tokens(
                            self.config.fa_prune_max_age_ms,
                            &protected,
                            tick_ts,
                        );
                        match pruned_res {
                            Ok(pruned) => {
                                if pruned > 0 {
                                    self.state.fa_pruned += pruned as u64;
                                }
                            }
                            Err(e) => {
                                self.log(LogLevel::Error, "Prune", &format!("FA 清理失败: {}", e));
                            }
                        }
                    }
                }

                // ⑤ first-seen registration / prune post-restream re-anchor
                if !self.state.seen_tokens.contains(&tick.token_address) {
                    self.register_token(&tick);
                } else if self.config.fa_prune_max_age_ms > 0.0
                    && self.fa.get_state(&tick.token_address).is_none()
                {
                    self.reanchor_after_prune(&tick);
                }

                // ⑥ burst cooldown scan (1s virtual throttle, before processTick)
                if self.config.burst_cooldown_enabled
                    && (self.last_burst_cd_scan_ts.is_none()
                        || tick_ts - self.last_burst_cd_scan_ts.unwrap_or(0.0) >= 1000.0)
                {
                    self.last_burst_cd_scan_ts = Some(tick_ts);
                    self.scan_burst_call(tick_ts, &ticks_snapshot);
                }

                // ⑦ premise deadline scan (1s virtual throttle)
                if self.config.premise_enabled
                    && (self.last_premise_scan_ts.is_none()
                        || tick_ts - self.last_premise_scan_ts.unwrap_or(0.0) >= 1000.0)
                {
                    self.last_premise_scan_ts = Some(tick_ts);
                    self.scan_premise_call(tick_ts, &ticks_snapshot);
                }

                // ⑧ FA factor increment (dust gate only wraps this line)
                if self.config.dust_tick_gate && tick.bnb_amount < self.config.min_tick_bnb {
                    self.state.dust_ticks_skipped += 1;
                } else {
                    if tick.block_number.is_finite() {
                        self.lifecycle_pre_call(
                            &tick.token_address,
                            tick.block_number as i64,
                            tick.timestamp,
                            &ticks_snapshot,
                        );
                    }
                    self.fa.process_tick(&tick)?;
                    if tick.block_number.is_finite() {
                        self.lifecycle_observe_call(
                            &tick.token_address,
                            tick.block_number as i64,
                            tick.timestamp,
                            &ticks_snapshot,
                        );
                    }
                }

                // ⑨ token pool lookup + build condition (borrow status; full
                // PoolToken clone only on branches that actually need &token)
                let held_tick = match self
                    .state
                    .get_pool_token(&tick.token_address, Some("bsc"))
                {
                    Some(t) => t.status == "bought",
                    None => continue,
                };
                let mut factors_opt: Option<FactorMap>;
                if held_tick || !self.config.tick_build_skip {
                    factors_opt = self.fa.build_factor_map(&tick.token_address, tick.timestamp);
                    if factors_opt.is_none() {
                        continue;
                    }
                } else if self
                    .fa
                    .should_skip_tick_build(&tick.token_address, tick.timestamp)
                {
                    continue;
                } else {
                    factors_opt = None;
                }

                // ⑩ branch routing
                if held_tick && !self.state.buying_tokens.contains(&tick.token_address) {
                    let Some(token) = self
                        .state
                        .get_pool_token(&tick.token_address, Some("bsc"))
                        .cloned()
                    else {
                        continue;
                    };
                    let mut factors = factors_opt.take();
                    let mut premise_skip_sell = false;
                    if self.config.premise_enabled {
                        if let Some(f) = factors.as_ref() {
                            let verdict = self.premise_observe_call(
                                &tick.token_address,
                                f,
                                tick_ts,
                                &ticks_snapshot,
                            );
                            match verdict {
                                PremiseVerdict::Holds => {
                                    let cg = self.premise_confirm_gate_call(
                                        &token,
                                        f,
                                        tick_ts,
                                        &ticks_snapshot,
                                    );
                                    match cg {
                                        PremiseConfirmGate::Due => {
                                            if let Some(nf) =
                                                self.fa.build_factor_map(&tick.token_address, tick_ts)
                                            {
                                                factors = Some(nf);
                                            }
                                        }
                                        PremiseConfirmGate::Pass => {
                                            premise_skip_sell = true;
                                        }
                                    }
                                }
                                PremiseVerdict::Confirmed => {
                                    if let Some(nf) =
                                        self.fa.build_factor_map(&tick.token_address, tick_ts)
                                    {
                                        factors = Some(nf);
                                    }
                                }
                                PremiseVerdict::Due => {
                                    if let Some(nf) =
                                        self.fa.build_factor_map(&tick.token_address, tick_ts)
                                    {
                                        factors = Some(nf);
                                    }
                                }
                                PremiseVerdict::None => {}
                            }
                        }
                    }
                    if !premise_skip_sell {
                        if let Some(factors) = factors.as_ref() {
                            let mut handled = false;
                            if let Some(kind) = self.hard_exit_hit_chain_call(
                                &tick.token_address,
                                factors,
                                tick_ts,
                                tick_now,
                                &ticks_snapshot,
                            ) {
                                let now_ts = match kind {
                                    HardExitKind::PostFillRtWave => tick_now,
                                    _ => tick_ts,
                                };
                                let _ = self.emit_hard_exit_sell_call(
                                    kind,
                                    &token,
                                    factors,
                                    now_ts,
                                    Some(&tick),
                                    &ticks_snapshot,
                                );
                                handled = true;
                            }
                            if !handled {
                                let _ = self.evaluate_sell_path_call(
                                    &token,
                                    factors,
                                    &tick,
                                    &ticks_snapshot,
                                );
                            }
                        }
                    }
                } else if !self.state.buying_tokens.contains(&tick.token_address) {
                    // FP retry pending tickCheck (takes over this tick, no debounce touch).
                    // JS only builds factors when pendingOf && tickCheck hit.
                    if self.fp_retry_due_call(&tick.token_address, tick_now, &ticks_snapshot) {
                        let extra = if factors_opt.is_none() {
                            self.fa.build_factor_map(&tick.token_address, tick_now)
                        } else {
                            None
                        };
                        let factors_for_retry = factors_opt.as_ref().or(extra.as_ref());
                        let mut retried = false;
                        if let Some(token) = self
                            .state
                            .get_pool_token(&tick.token_address, Some("bsc"))
                            .cloned()
                        {
                            retried = self.try_fp_retry_call(
                                &tick.token_address,
                                &token,
                                factors_for_retry,
                                &tick,
                                tick_now,
                                &ticks_snapshot,
                            );
                        }
                        if retried {
                            continue;
                        }
                    }
                    // pending check for debounceSuppressed metric
                    if self.buy_debouncer.is_pending(&tick.token_address) {
                        self.state.metrics.debounce_suppressed += 1;
                    }
                    let tick_val = if needs_buy_tick_json {
                        Some(Self::tick_serde_value(&tick))
                    } else {
                        None
                    };
                    let fires = self
                        .buy_debouncer
                        .touch_virtual(
                            &tick.token_address,
                            tick_val.as_ref(),
                            Some(&JsNum::number(tick_now)),
                        )
                        .map_err(|e| e.to_string())?;
                    self.dispatch_buy_fires(fires, &ticks_snapshot);
                    self.drain_inflight_call(&ticks_snapshot);
                }

                // ⑪ stop-loss holdings scan (virtual clock throttle)
                if self.config.stop_loss_enabled
                    && self.config.stop_loss_scan_ms.is_some()
                    && (self.last_stop_loss_scan_ts.is_none()
                        || tick_ts - self.last_stop_loss_scan_ts.unwrap_or(0.0)
                            >= self.config.stop_loss_scan_ms.unwrap_or(0.0))
                {
                    self.last_stop_loss_scan_ts = Some(tick_ts);
                    self.scan_stop_loss_call(tick_ts, &ticks_snapshot);
                }

                // ⑫ graduation event consumption (tail of tick)
                self.consume_graduation_events(tick_ts, &ticks_snapshot);

                // ⑬ processed++ / periodic progress + fire-and-forget flush
                processed += 1;
                if processed % 5000 == 0 {
                    let pct = processed as f64 / self.total_ticks_for_stats.max(1) as f64 * 100.0;
                    self.log(
                        LogLevel::Info,
                        "BacktestEngine",
                        &format!(
                            "回放进度: {}/{}（{:.1}%） 信号={} 交易={}",
                            processed,
                            self.total_ticks_for_stats,
                            pct,
                            self.state.metrics.total_signals,
                            self.state.metrics.total_trades
                        ),
                    );
                    if self.config.write_buffer_enabled && self.sink.pending_flush_count() > 0 {
                        self.sink.periodic_flush(&self.config.experiment_id);
                    }
                }
            }

            self.lifecycle_finalize_call(&ticks_snapshot);

            // ── post-loop finalization (inside try) ──
            let last_tick_ts = ticks_snapshot
                .last()
                .map(|t| t.timestamp)
                .filter(|ts| *ts != 0.0 && !ts.is_nan())
                .unwrap_or_else(|| {
                    self.clock
                        .now_ms(ClockSite::ForceSellLastTsFallback)
                        .map(|v| v as f64)
                        .unwrap_or(0.0)
                });

            // stall catch-up horizon
            if self.config.stalled_sell_leg_scan_enabled {
                if let Some(mut scan_ts) = self.last_stalled_scan_ts {
                    let horizon = (45.0 + 90.0 + 180.0) * 1000.0 + 5000.0;
                    let end_ts = last_tick_ts + horizon;
                    while scan_ts + 1000.0 <= end_ts {
                        scan_ts += 1000.0;
                        self.scan_stalled_call(scan_ts, &ticks_snapshot);
                    }
                    self.last_stalled_scan_ts = Some(scan_ts);
                }
            }
            // buy debounce burst tail (+10min)
            let buy_fires = self
                .buy_debouncer
                .advance(last_tick_ts + 10.0 * 60.0 * 1000.0);
            self.dispatch_buy_fires(buy_fires, &ticks_snapshot);
            // sell confirm window max freeze + 1
            let sell_fires = self
                .sell_confirm_debouncer
                .advance(last_tick_ts + self.config.max_sell_debounce_ms + 1.0);
            self.dispatch_sell_fires(sell_fires, &ticks_snapshot);
            self.drain_inflight_call(&ticks_snapshot);

            // graduation tail drain before force sell
            self.consume_graduation_events(f64::INFINITY, &ticks_snapshot);
            // force sell all remaining
            self.force_sell_all_remaining(last_tick_ts, &ticks_snapshot);

            if self.config.write_buffer_enabled && self.sink.pending_flush_count() > 0 {
                self.sink.flush(&self.config.experiment_id)?;
            }

            let duration = (self.observation_now(last_tick_ts) - start_obs).max(0.0);
            let ry = self.replay_yield.stats();
            let final_balance = self.state.total_value();
            let initial = self.config.initial_balance;
            let profit = final_balance - initial;
            let profit_pct_num = if initial != 0.0 {
                profit / initial * 100.0
            } else {
                f64::NAN
            };
            let profit_pct = format!("{:.2}", profit_pct_num);
            let pct_sign = if profit_pct_num > 0.0 { "+" } else { "" };
            let _ = duration;
            self.log(
                LogLevel::Info,
                "BacktestEngine",
                &format!(
                    "✅ 回放完成，耗时 {:.0}ms | 初始 {} → 最终 {:.4} BNB | 收益 {:.4} ({}{}%) | 信号 {}/{} | 交易 {}（成功 {} 失败 {}）| debounceFired={} | narrativeBlocked=0 | memCacheHit=0 | earlyReplayHit=0 | preFilterSkipped={} | faPruned={} | 事件循环让出={}次(最长占用{:.0}ms)",
                    duration,
                    initial,
                    final_balance,
                    profit,
                    pct_sign,
                    profit_pct,
                    self.state.metrics.total_signals,
                    self.state.metrics.executed_signals,
                    self.state.metrics.total_trades,
                    self.state.metrics.successful_trades,
                    self.state.metrics.failed_trades,
                    self.state.metrics.debounce_fired,
                    self.fa.pre_filter_skipped(),
                    self.state.fa_pruned,
                    ry.yields,
                    ry.max_gap_ms
                ),
            );
            *completed_successfully = true;
            Ok(())
        })();
        self.ticks = ticks_snapshot;
        result
    }

    /// `stop()` semantics (Q-STOP-SNAPSHOT / Q-STATUS):
    /// - final_status_set already true → only local flags + info log, no DB/snapshot/flush;
    /// - otherwise flush pending (fail-loud) → clear throttle → super.stop:
    ///   set stopped, log 引擎停止, snapshot with StopSnapshotTime (buffered
    ///   snapshot is NOT flushed after enqueue), update status `stopped`.
    pub fn stop(&mut self) -> Result<(), String> {
        if self.final_status_set {
            self.is_stopped = true;
            self.status = "stopped".to_string();
            self.log(
                LogLevel::Info,
                "BacktestEngine",
                "回放已终态，停机信号仅置本地标志",
            );
            return Ok(());
        }
        if self.config.write_buffer_enabled && self.sink.pending_flush_count() > 0 {
            self.sink.flush(&self.config.experiment_id)?;
        }
        self.sink.drain_background_flushes();
        self.buy_signal_throttle.clear();
        if self.is_stopped {
            return Ok(());
        }
        self.is_stopped = true;
        self.status = "stopped".to_string();
        self.log(LogLevel::Info, "BacktestEngine", "引擎停止");
        self.create_portfolio_snapshot(SnapshotMode::Stop);
        self.update_experiment_status("stopped");
        Ok(())
    }

    /// `getStats()` JS shape.
    pub fn get_stats(&self) -> Value {
        let window = if self.config.source_experiment_id.is_some() {
            Value::Null
        } else {
            let start = self
                .config
                .window_start_ms
                .and_then(|ms| crate::time_iso::to_iso_string(ms).ok())
                .map(Value::String)
                .unwrap_or(Value::Null);
            let end = self
                .config
                .window_end_ms
                .and_then(|ms| crate::time_iso::to_iso_string(ms).ok())
                .map(Value::String)
                .unwrap_or(Value::Null);
            let mut w = Map::new();
            w.insert("startTime".into(), start);
            w.insert("endTime".into(), end);
            Value::Object(w)
        };
        let mut engine = Map::new();
        engine.insert(
            "id".into(),
            Value::String(
                self.config
                    .engine_id
                    .clone()
                    .unwrap_or_else(|| self.config.experiment_id.clone()),
            ),
        );
        engine.insert("mode".into(), Value::String("backtest".into()));
        engine.insert("status".into(), Value::String(self.status.clone()));
        engine.insert("loopCount".into(), json!(self.loop_count));
        let mut replay = Map::new();
        replay.insert(
            "sourceExperimentId".into(),
            self.config
                .source_experiment_id
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        replay.insert("window".into(), window);
        replay.insert("totalTicks".into(), json!(self.total_ticks_for_stats));
        replay.insert("tokenCount".into(), json!(self.state.seen_tokens.len()));
        replay.insert(
            "debouncePending".into(),
            json!(self.buy_debouncer.size()),
        );
        replay.insert(
            "sellDebouncePending".into(),
            json!(self.sell_confirm_debouncer.size()),
        );
        let mut out = Map::new();
        out.insert("engine".into(), Value::Object(engine));
        out.insert("metrics".into(), self.state.metrics.to_value());
        out.insert("replay".into(), Value::Object(replay));
        out.insert(
            "tokenPool".into(),
            self.state.token_pool.get_stats().to_json(),
        );
        out.insert(
            "balance".into(),
            serde_json::Number::from_f64(self.state.current_balance())
                .map(Value::Number)
                .unwrap_or(Value::Null),
        );
        Value::Object(out)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum SnapshotMode {
    Virtual(f64),
    Stop,
}
