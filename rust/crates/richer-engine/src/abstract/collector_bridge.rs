//! Engine-side collector host bridge (M5).
//!
//! Wires the M4 production collector runtime (`richer_collector::collector_host::
//! CollectorRuntime`) into `AbstractEngine` without breaking the crate layering
//! (collector still has zero dependency on engine):
//!
//! * **Shared FA** — `SharedFa` owns the single `richer_fa::FactorAggregator`
//!   behind an `Rc<RefCell<..>>`; the engine receives a `dyn EngineFa` adapter
//!   (`SharedEngineFa`) and each collector receives a `FactorSink` adapter
//!   (`BridgeFactorSink`) over the same instance. Two-phase feeding semantics
//!   (`process_tick(defer_wallet=true)` then `apply_wallet_tick`) and
//!   `factorsUpdated` events (drained by the engine) are preserved verbatim.
//! * **TokenPool + engine callbacks** — the engine owns `TokenPool` by value,
//!   and collector callbacks need `&mut AbstractEngine` (which cannot be
//!   borrowed while the collector is inside `collectors_rc`). The bridge
//!   records one shared ordered stream of [`HostCycleEvent`]s: host ops
//!   (token pool add/updatePrice + token_create/backfill/graduation/quote_set
//!   callbacks) interleaved with the FA `factorsUpdated` events emitted by
//!   that collector in exact arrival order (JS synchronous callback parity:
//!   `_emitTick` -> FA `factorsUpdated`, then later logs -> graduation etc.).
//!   `AbstractEngine::pump_collector_host` replays this stream in order, so a
//!   tick received before graduation is evaluated while the token is still
//!   held, and graduation runs after it — never the reverse (QA M5 B1).
//! * **Event writer / sender resolver** — `WssEventWriter` is shared through a
//!   single `collector_host::EventWriterHandle` (added to the collector host's
//!   `CollectorRuntime` and re-exposed as the engine's `EventWriterHandle`
//!   port). The shared `SenderResolver` lives inside `CollectorRuntime` and
//!   is exposed via a thin `SenderResolverHandle` adapter. The red-line stop
//!   order `eventWriter -> senderResolver -> collectors` is preserved by
//!   `AbstractEngine::stop` calling the port adapters in that exact order;
//!   `CollectorRuntime` was split into `stop_event_writer` /
//!   `stop_sender_resolver` / `stop_collectors` (with `stop()` delegating in
//!   that order) so the bridge uses the same steps.
//! * **Pump** — each per-platform bridge collector implements `pump()` (drives
//!   `CollectorRuntime::pump`: WS events → collector timers → shared resolver →
//!   event writer retry); both-platform wrappers share one runtime and only
//!   the primary wrapper pumps it each cycle (QA M5 N1). `AbstractEngine::
//!   pump_host_cycle` (called by `RealRunLoop` each iteration) pumps collectors
//!   once, applies the ordered host-event stream, pumps the external-market
//!   watcher (subscribed acks → notifications → `on_price` → engine
//!   `on_external_market_price`), then drains residual FA events. After `stop()`
//!   explicit pump calls are no-ops (QA M5 N4).
//!
//! Zero real network/DB here: all transports/sinks are injected via
//! `HostedCollectorConfig` (production wiring uses `richer-collector`
//! production factories; tests use loopback/fakes).

use std::cell::RefCell;
use std::collections::{HashSet, VecDeque};
use std::rc::Rc;

use indexmap::IndexSet;
use richer_collector::collector_host::{
    CollectorRuntime, EventWriterHandle as CoreEventWriterHandle, RuntimeDeps,
};
use richer_collector::config::{EnvConfig as CollectorEnvConfig, Platform};
use richer_collector::sender_resolver::SenderResolver;
use richer_collector::sinks::{
    Callbacks, ChainRpc, Clock as CollectorClock, DbClient, FactorSink, FaRegisterInfo, FaResult,
    FaTick, FaWalletTick, LatencySink, Logger as CollectorLogger, NoopHooks, Sleeper,
    TokenPoolAddInfo, TokenPoolSink, WsTransport,
};
use richer_collector::types::CollectorError;
use richer_core::fa_pure_monitors::BurstCooldownView;
use richer_core::fa_shared_constants::BurstCooldownConfig;
use richer_fa::market::MarketSnapshot;
use richer_fa::prefilter::AgeRange;
use richer_fa::types::{
    BuyState, EntryPremise, FactorMap, FactorsUpdatedEvent, FirstBlockExit, PostFillBuyStats,
    PostFillRtWaveStats, PostFillWashStats, PremiseArg, SlamHit, TokenInfo,
};
use serde_json::{json, Value};

use crate::r#abstract::hard_exit::HardExitView;
use crate::r#abstract::lifecycle::{AbstractEngine, EngineFa, FaTokenSnapshot, FaWalletState};
use crate::r#abstract::premise::PremiseState;
use crate::traits::{
    Collector, CollectorHostOp, EventWriterHandle, HostCycleEvent, SenderResolverHandle,
};

// ───────────────────────────── shared FA ─────────────────────────────

/// Shared `FactorAggregator` handle: one instance serves both the engine
/// (`EngineFa`) and the collector (`FactorSink`).
type EventsQueue = Rc<RefCell<VecDeque<HostCycleEvent>>>;

#[derive(Clone)]
pub struct SharedFa {
    inner: Rc<RefCell<richer_fa::FactorAggregator>>,
    clock: Rc<dyn CollectorClock>,
    logger: Rc<dyn CollectorLogger>,
    /// Shared ordered host-event stream (bridge host ops + FA `factorsUpdated`
    /// events captured at emission time). Owned here so every `factor_sink()`
    /// instance (including test/direct feeders) and the engine port observe
    /// the same ordered stream.
    events: EventsQueue,
    /// 每笔 tick 的轻量通知（token, block_number, timestamp_ms），独立于
    /// factorsUpdated（preFilter 跳过构建时也要推进代币生命周期分类）。
    lifecycle_ticks: Rc<RefCell<Vec<(String, i64, f64)>>>,
}

impl SharedFa {
    pub fn new(
        fa: richer_fa::FactorAggregator,
        clock: Rc<dyn CollectorClock>,
        logger: Rc<dyn CollectorLogger>,
    ) -> Self {
        Self {
            inner: Rc::new(RefCell::new(fa)),
            clock,
            logger,
            events: Rc::new(RefCell::new(VecDeque::new())),
            lifecycle_ticks: Rc::new(RefCell::new(Vec::new())),
        }
    }

    pub fn engine_fa(&self) -> Box<dyn EngineFa> {
        Box::new(SharedEngineFa {
            inner: self.inner.clone(),
            events: self.events.clone(),
            lifecycle_ticks: self.lifecycle_ticks.clone(),
        })
    }

    pub fn factor_sink(&self) -> Box<dyn FactorSink> {
        Box::new(BridgeFactorSink {
            inner: self.inner.clone(),
            clock: self.clock.clone(),
            logger: self.logger.clone(),
            events: self.events.clone(),
            lifecycle_ticks: self.lifecycle_ticks.clone(),
        })
    }

    /// Shared ordered host-event stream handle (bridge ops + FA events).
    pub fn events_handle(&self) -> EventsQueue {
        self.events.clone()
    }

    /// Snapshot of the underlying `FactorAggregator::getStats()` payload.
    pub fn stats_json(&self) -> Value {
        self.inner.borrow().get_stats_json()
    }

    /// Test/diagnostic access to the shared aggregator.
    pub fn with_inner<R>(&self, f: impl FnOnce(&mut richer_fa::FactorAggregator) -> R) -> R {
        f(&mut self.inner.borrow_mut())
    }

    /// Shared handle to the one `FactorAggregator` instance (production roster
    /// loader updates the same instance the collector bridge feeds).
    pub fn inner_handle(&self) -> Rc<RefCell<richer_fa::FactorAggregator>> {
        self.inner.clone()
    }
}

pub struct SharedEngineFa {
    inner: Rc<RefCell<richer_fa::FactorAggregator>>,
    events: EventsQueue,
    lifecycle_ticks: Rc<RefCell<Vec<(String, i64, f64)>>>,
}

impl EngineFa for SharedEngineFa {
    fn set_token_tax_factors(&mut self, token: &str, snapshot: &Value) -> bool {
        richer_fa::FactorAggregator::set_token_tax_factors(
            &mut self.inner.borrow_mut(),
            Some(token),
            snapshot.clone(),
        )
    }
    fn get_token_tax_factors(&self, token: &str) -> Option<Value> {
        richer_fa::FactorAggregator::get_token_tax_factors(&self.inner.borrow(), Some(token))
    }
    fn set_market_feed_enabled(&mut self, on: bool) {
        let g = self.inner.borrow();
        richer_fa::FactorAggregator::set_market_feed_enabled(&g.shared_handle(), on);
    }
    fn build_factor_map(&mut self, token: &str, now_ms: f64) -> Option<FactorMap> {
        richer_fa::FactorAggregator::build_factor_map(&mut self.inner.borrow_mut(), token, now_ms)
    }
    fn register_token(&mut self, token: &str, info: &TokenInfo, now_ms: f64) {
        richer_fa::FactorAggregator::register_token(&mut self.inner.borrow_mut(), token, info, now_ms)
    }
    fn token_snapshot(&self, token: &str) -> Option<FaTokenSnapshot> {
        let g = self.inner.borrow();
        let st = richer_fa::FactorAggregator::get_token_state(&g, token)?;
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
        let g = self.inner.borrow();
        let st = richer_fa::FactorAggregator::get_token_state(&g, token)?;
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
        richer_fa::FactorAggregator::mark_buy_fire(&mut self.inner.borrow_mut(), token, fire_price_bnb)
    }
    fn clear_buy_fire(&mut self, token: &str) {
        richer_fa::FactorAggregator::clear_buy_fire(&mut self.inner.borrow_mut(), token)
    }
    fn set_buy_state(&mut self, token: &str, buy_state: &BuyState, now_ms: f64) {
        richer_fa::FactorAggregator::set_buy_state(
            &mut self.inner.borrow_mut(),
            token,
            buy_state,
            "default",
            now_ms,
        )
    }
    fn clear_buy_state(&mut self, token: &str, position_key: &str) {
        richer_fa::FactorAggregator::clear_buy_state(
            &mut self.inner.borrow_mut(),
            token,
            position_key,
        )
    }
    fn mark_bought_by_point_type(&mut self, token: &str, point_type: Option<&str>) {
        richer_fa::FactorAggregator::mark_bought_by_point_type(
            &mut self.inner.borrow_mut(),
            token,
            point_type,
        )
    }
    fn mark_entry_activity(&mut self, token: &str, as_of_ms: f64) {
        richer_fa::FactorAggregator::mark_entry_activity(
            &mut self.inner.borrow_mut(),
            token,
            as_of_ms,
        )
    }
    fn mark_entry_weak_zhuang(&mut self, token: &str, is_weak: bool) {
        richer_fa::FactorAggregator::mark_entry_weak_zhuang(
            &mut self.inner.borrow_mut(),
            token,
            is_weak,
        )
    }
    fn mark_rebought(&mut self, token: &str) {
        richer_fa::FactorAggregator::mark_rebought(&mut self.inner.borrow_mut(), token)
    }
    fn mark_last_exit_kind(&mut self, token: &str, kind: &str, at_ms: Option<f64>) {
        richer_fa::FactorAggregator::mark_last_exit_kind(
            &mut self.inner.borrow_mut(),
            token,
            kind,
            at_ms,
        )
    }
    fn mark_last_exit_weak_zhuang(&mut self, token: &str, hit: bool) {
        richer_fa::FactorAggregator::mark_last_exit_weak_zhuang(
            &mut self.inner.borrow_mut(),
            token,
            hit,
        )
    }
    fn arm_burst_cooldown(&mut self, token: &str, t0_ms: f64, own_wallets: &[String]) -> bool {
        richer_fa::FactorAggregator::arm_burst_cooldown(
            &mut self.inner.borrow_mut(),
            token,
            t0_ms,
            own_wallets,
        )
    }
    fn burst_cooldown_view(
        &self,
        token: &str,
        cfg: Option<&BurstCooldownConfig>,
    ) -> Option<BurstCooldownView> {
        richer_fa::FactorAggregator::get_burst_cooldown_view(&self.inner.borrow(), token, cfg)
    }
    fn clear_burst_cooldown(&mut self, token: &str) {
        richer_fa::FactorAggregator::clear_burst_cooldown(&mut self.inner.borrow_mut(), token)
    }
    fn note_graduation(
        &mut self,
        token: Option<&str>,
        funds_bnb: Option<f64>,
        quote_token: Option<&str>,
    ) {
        richer_fa::FactorAggregator::note_graduation(
            &mut self.inner.borrow_mut(),
            token,
            funds_bnb,
            quote_token,
        )
    }
    fn prune_stale_tokens(
        &mut self,
        max_age_ms: f64,
        held: &IndexSet<String>,
        now_ms: f64,
    ) -> i64 {
        richer_fa::FactorAggregator::prune_stale_tokens(
            &mut self.inner.borrow_mut(),
            max_age_ms,
            held,
            now_ms,
        )
    }
    fn set_burst_crew_ring_enabled(&mut self, on: bool) {
        richer_fa::FactorAggregator::set_burst_crew_ring_enabled(
            &mut self.inner.borrow_mut(),
            on,
        )
    }
    fn compute_market_snapshot(&self, now_ms: f64) -> Option<MarketSnapshot> {
        richer_fa::FactorAggregator::compute_market_snapshot(&self.inner.borrow(), now_ms)
    }
    fn set_factor_pre_buy_factors(&mut self, token: &str, projection: &Value) -> bool {
        richer_fa::FactorAggregator::set_factor_pre_buy_factors(
            &mut self.inner.borrow_mut(),
            Some(token),
            projection.clone(),
        )
    }
    fn get_factor_keys(&mut self, now_ms: f64) -> Vec<String> {
        richer_fa::FactorAggregator::get_factor_keys(&mut self.inner.borrow_mut(), now_ms)
            .into_iter()
            .collect()
    }
    fn set_pre_filter(&mut self, ranges: Option<Vec<AgeRange>>) {
        richer_fa::FactorAggregator::set_pre_filter(&mut self.inner.borrow_mut(), ranges)
    }
    fn set_fresh_wallet_profiles(&mut self, winrates: Option<Vec<(String, f64)>>) {
        richer_fa::FactorAggregator::set_fresh_wallet_profiles(
            &mut self.inner.borrow_mut(),
            winrates,
        )
    }
    fn clear_cheat_factors(&mut self, token: &str) -> bool {
        richer_fa::FactorAggregator::clear_cheat_factors(&mut self.inner.borrow_mut(), Some(token))
    }
    fn clear_factor_pre_buy_factors(&mut self, token: &str) -> bool {
        richer_fa::FactorAggregator::clear_factor_pre_buy_factors(
            &mut self.inner.borrow_mut(),
            Some(token),
        )
    }
    fn drain_events(&mut self) -> Vec<FactorsUpdatedEvent> {
        richer_fa::FactorAggregator::drain_events(&mut self.inner.borrow_mut())
    }
    fn drain_host_events(&mut self) -> Vec<HostCycleEvent> {
        let mut q = self.events.borrow_mut();
        q.drain(..).collect()
    }
    fn drain_lifecycle_ticks(&mut self) -> Vec<(String, i64, f64)> {
        let mut q = self.lifecycle_ticks.borrow_mut();
        q.drain(..).collect()
    }
    fn stats(&self) -> Option<Value> {
        Some(self.inner.borrow().get_stats_json())
    }
}

impl PremiseState for SharedEngineFa {
    fn get_entry_premise(&self, token: &str) -> Option<EntryPremise> {
        PremiseState::get_entry_premise(&*self.inner.borrow(), token)
    }
    fn set_entry_premise(&mut self, token: &str, arg: PremiseArg) -> bool {
        PremiseState::set_entry_premise(&mut *self.inner.borrow_mut(), token, arg)
    }
    fn mark_entry_premise_checking(&mut self, token: &str) -> bool {
        PremiseState::mark_entry_premise_checking(&mut *self.inner.borrow_mut(), token)
    }
    fn release_entry_premise_checking(&mut self, token: &str) {
        PremiseState::release_entry_premise_checking(&mut *self.inner.borrow_mut(), token)
    }
    fn confirm_entry_premise(&mut self, token: &str, at_ms: Option<f64>) -> bool {
        PremiseState::confirm_entry_premise(&mut *self.inner.borrow_mut(), token, at_ms)
    }
    fn mark_entry_premise_failed(&mut self, token: &str) -> bool {
        PremiseState::mark_entry_premise_failed(&mut *self.inner.borrow_mut(), token)
    }
    fn revert_entry_anchors(&mut self, token: &str) -> bool {
        PremiseState::revert_entry_anchors(&mut *self.inner.borrow_mut(), token)
    }
}

impl HardExitView for SharedEngineFa {
    fn first_block_buyer_exit(&self, token: &str) -> Option<FirstBlockExit> {
        HardExitView::first_block_buyer_exit(&*self.inner.borrow(), token)
    }
    fn clear_first_block_buyer_exit(&mut self, token: &str) {
        HardExitView::clear_first_block_buyer_exit(&mut *self.inner.borrow_mut(), token)
    }
    fn entry_premise(&self, token: &str) -> Option<EntryPremise> {
        HardExitView::entry_premise(&*self.inner.borrow(), token)
    }
    fn post_fill_buy_stats(&self, token: &str) -> Option<PostFillBuyStats> {
        HardExitView::post_fill_buy_stats(&*self.inner.borrow(), token)
    }
    fn post_fill_wash_stats(&self, token: &str) -> Option<PostFillWashStats> {
        HardExitView::post_fill_wash_stats(&*self.inner.borrow(), token)
    }
    fn post_fill_rt_wave_stats(&self, token: &str, now_ms: Option<f64>) -> Option<PostFillRtWaveStats> {
        HardExitView::post_fill_rt_wave_stats(&*self.inner.borrow(), token, now_ms)
    }
    fn slam_no_cover_exit(&self, token: &str, now_ms: f64) -> Option<SlamHit> {
        HardExitView::slam_no_cover_exit(&*self.inner.borrow(), token, now_ms)
    }
}

fn f64_to_i64_opt(v: f64) -> Option<i64> {
    if v.is_finite() {
        Some(v as i64)
    } else {
        None
    }
}

fn map_fa_tick(tick: &FaTick) -> richer_fa::types::FaTick {
    richer_fa::types::FaTick {
        token_address: tick.token_address.clone(),
        trade_type: Some(richer_core::jsnum::JsValue::Str(tick.trade_type.clone())),
        trader_address: Some(tick.trader_address.clone()),
        sender_address: tick.sender_address.clone(),
        price_bnb: tick.price_bnb,
        price_usd: tick.price_usd,
        bnb_amount: tick.bnb_amount,
        token_amount: tick.token_amount,
        offers: None,
        funds_bnb: None,
        block_number: f64_to_i64_opt(tick.block_number),
        timestamp: Some(tick.timestamp),
        tx_hash: Some(tick.tx_hash.clone()),
        log_index: f64_to_i64_opt(tick.log_index),
        platform: None,
        quote_token: tick.quote_token.clone(),
        price_outlier: None,
        price_accepted: None,
        vt: None,
    }
}

fn map_fa_wallet_tick(tick: &FaWalletTick, include_quote_token: bool) -> richer_fa::types::FaTick {
    richer_fa::types::FaTick {
        token_address: tick.token_address.clone(),
        trade_type: Some(richer_core::jsnum::JsValue::Str(tick.trade_type.clone())),
        trader_address: Some(tick.trader_address.clone()),
        sender_address: tick.sender_address.clone(),
        price_bnb: tick.price_bnb,
        price_usd: tick.price_usd,
        bnb_amount: tick.bnb_amount,
        token_amount: tick.token_amount,
        offers: None,
        funds_bnb: None,
        block_number: f64_to_i64_opt(tick.block_number),
        timestamp: Some(tick.timestamp),
        tx_hash: Some(tick.tx_hash.clone()),
        log_index: f64_to_i64_opt(tick.log_index),
        platform: None,
        quote_token: if include_quote_token {
            tick.quote_token.clone()
        } else {
            None
        },
        price_outlier: None,
        price_accepted: Some(tick.price_accepted),
        vt: None,
    }
}

pub struct BridgeFactorSink {
    inner: Rc<RefCell<richer_fa::FactorAggregator>>,
    clock: Rc<dyn CollectorClock>,
    logger: Rc<dyn CollectorLogger>,
    events: EventsQueue,
    lifecycle_ticks: Rc<RefCell<Vec<(String, i64, f64)>>>,
}

impl BridgeFactorSink {
    /// Append FA `factorsUpdated` events emitted by the just-finished FA call
    /// to the shared ordered stream at this exact point (arrival order
    /// relative to host ops; JS synchronous callback parity).
    fn push_events(&self, emitted: Vec<FactorsUpdatedEvent>) {
        if emitted.is_empty() {
            return;
        }
        let mut q = self.events.borrow_mut();
        for ev in emitted {
            q.push_back(HostCycleEvent::FactorsUpdated(ev));
        }
    }
}

impl FactorSink for BridgeFactorSink {
    fn set_token_tax_profile(&mut self, token: &str, snapshot: &Value) -> bool {
        richer_fa::FactorAggregator::set_token_tax_factors(
            &mut self.inner.borrow_mut(),
            Some(token),
            snapshot.clone(),
        )
    }

    fn register_token(&mut self, token: &str, info: &FaRegisterInfo) {
        let now = if info.created_at_ms.is_finite() && info.created_at_ms != 0.0 {
            info.created_at_ms
        } else {
            self.clock.now_ms()
        };
        let core_info = TokenInfo {
            created_at_ms: Some(info.created_at_ms),
            total_supply: Some(info.total_supply),
            name: Some(info.name.clone()),
            symbol: Some(info.symbol.clone()),
            creator_address: Some(info.creator_address.clone()),
            create_tx_hash: info.create_tx_hash.clone(),
            platform: Some(info.platform.clone()),
            launch_price_bnb: None,
            graduation_threshold_bnb: None,
        };
        richer_fa::FactorAggregator::register_token(&mut self.inner.borrow_mut(), token, &core_info, now);
    }

    fn process_tick(&mut self, tick: &FaTick, defer_wallet: bool) -> Option<FaResult> {
        let core_tick = map_fa_tick(tick);
        let opts = richer_fa::types::ProcessOptions {
            emit_factors: true,
            defer_wallet,
        };
        let (res, emitted) = {
            let mut fa = self.inner.borrow_mut();
            let res = richer_fa::FactorAggregator::process_tick(&mut fa, &core_tick, opts);
            let emitted = richer_fa::FactorAggregator::drain_events(&mut fa);
            (res, emitted)
        };
        if let Some(bn) = core_tick.block_number {
            self.lifecycle_ticks
                .borrow_mut()
                .push((core_tick.token_address.clone(), bn, core_tick.timestamp.unwrap_or(0.0)));
        }
        self.push_events(emitted);
        match res {
            Ok(Some(res)) => Some(FaResult {
                price_outlier: res.price_outlier,
                price_accepted: res.price_accepted,
            }),
            Ok(None) => None,
            Err(e) => {
                self.logger
                    .error(&format!("bridge FA process_tick 失败 token={}: {e}", tick.token_address));
                None
            }
        }
    }

    fn apply_wallet_tick(
        &mut self,
        tick: &FaWalletTick,
        include_quote_token: bool,
    ) -> Option<FaResult> {
        let core_tick = map_fa_wallet_tick(tick, include_quote_token);
        let opts = richer_fa::types::ProcessOptions {
            emit_factors: true,
            defer_wallet: false,
        };
        let (res, emitted) = {
            let mut fa = self.inner.borrow_mut();
            let res = richer_fa::FactorAggregator::apply_wallet_tick(&mut fa, &core_tick, opts);
            let emitted = richer_fa::FactorAggregator::drain_events(&mut fa);
            (res, emitted)
        };
        self.push_events(emitted);
        match res {
            Ok(_) => Some(FaResult {
                price_outlier: false,
                price_accepted: tick.price_accepted,
            }),
            Err(e) => {
                self.logger
                    .error(&format!("bridge FA apply_wallet_tick 失败 token={}: {e}", tick.token_address));
                None
            }
        }
    }

    fn set_launch_price_bnb(&mut self, token: &str, p0: f64) {
        richer_fa::FactorAggregator::set_launch_price_bnb(&mut self.inner.borrow_mut(), token, p0);
    }
}

// ───────────────────────────── host bridge ops ─────────────────────────────

type OpsQueue = EventsQueue;

fn push_op(events: &EventsQueue, op: CollectorHostOp) {
    events.borrow_mut().push_back(HostCycleEvent::Op(op));
}

struct BridgeTokenPoolSink {
    ops: OpsQueue,
    known: Rc<RefCell<HashSet<String>>>,
}

impl TokenPoolSink for BridgeTokenPoolSink {
    fn get_token(&mut self, token: &str, chain: &str) -> bool {
        let key = format!("{}-{}", token, chain);
        self.known.borrow().contains(&key)
    }
    fn add_token(&mut self, info: &TokenPoolAddInfo) -> bool {
        let key = format!("{}-{}", info.token, info.chain);
        if self.known.borrow().contains(&key) {
            return false;
        }
        self.known.borrow_mut().insert(key);
        push_op(
            &self.ops,
            CollectorHostOp::TokenPoolAdd {
                token: info.token.clone(),
                chain: info.chain.clone(),
                platform: info.platform.clone(),
                data_source: info.data_source.clone(),
                name: info.name.clone(),
                symbol: info.symbol.clone(),
                created_at: info.created_at,
                current_price_usd: info.current_price_usd,
                creator_address: info.creator_address.clone(),
            },
        );
        true
    }
    fn update_price(&mut self, token: &str, chain: &str, price_usd: f64, received_at_ms: f64) {
        if !self.get_token(token, chain) {
            return;
        }
        push_op(
            &self.ops,
            CollectorHostOp::TokenPoolUpdatePrice {
                token: token.to_string(),
                chain: chain.to_string(),
                price_usd,
                received_at_ms,
            },
        );
    }
}

struct BridgeCallbacks {
    platform: String,
    ops: OpsQueue,
}

impl Callbacks for BridgeCallbacks {
    fn on_token_create(&mut self, info: &Value) {
        push_op(
            &self.ops,
            CollectorHostOp::TokenCreate {
                platform: self.platform.clone(),
                info: info.clone(),
            },
        );
    }
    fn on_graduation(&mut self, info: &Value) {
        push_op(
            &self.ops,
            CollectorHostOp::Graduation {
                platform: self.platform.clone(),
                info: info.clone(),
            },
        );
    }
    fn on_quote_set(&mut self, info: &Value) {
        push_op(
            &self.ops,
            CollectorHostOp::QuoteSet {
                platform: self.platform.clone(),
                info: info.clone(),
            },
        );
    }
    fn on_backfill_token_create(&mut self, info: &Value) {
        push_op(
            &self.ops,
            CollectorHostOp::BackfillTokenCreate {
                platform: self.platform.clone(),
                info: info.clone(),
            },
        );
    }
    fn has_on_token_create(&self) -> bool {
        true
    }
    fn has_on_tick(&self) -> bool {
        false
    }
    fn has_on_graduation(&self) -> bool {
        true
    }
    fn has_on_quote_set(&self) -> bool {
        self.platform == "flap"
    }
    fn has_on_backfill_token_create(&self) -> bool {
        true
    }
}

// ───────────────────────────── engine ports adapters ─────────────────────────────

pub struct BridgeEventWriter {
    handle: CoreEventWriterHandle,
}

impl EventWriterHandle for BridgeEventWriter {
    fn enqueue(&self, kind: &str, platform: &str, payload: &Value) {
        let _ = self.handle.enqueue(kind, platform, payload);
    }
    fn stop(&mut self) -> Result<(), String> {
        let now = self.handle.clock.now_ms();
        let mut db = self.handle.db.clone();
        self.handle
            .writer
            .borrow_mut()
            .stop(&mut db as &mut dyn DbClient, now, self.handle.logger.as_ref());
        Ok(())
    }
    fn stats(&self) -> Option<Value> {
        Some(self.handle.writer.borrow().get_stats())
    }
}

struct BridgeShared {
    runtime: Rc<RefCell<CollectorRuntime>>,
    events: OpsQueue,
    known: Rc<RefCell<HashSet<String>>>,
    started: RefCell<bool>,
    /// First platform wrapper is the sole owner of `runtime.pump()` each
    /// host cycle (both-platform runtime is shared by two wrappers; QA M5 N1).
    primary_platform: Option<Platform>,
}

impl BridgeShared {
    fn start(&self) -> Result<(), String> {
        if *self.started.borrow() {
            return Ok(());
        }
        // Mark started only after the runtime start succeeded (QA M5 N2):
        // a failed start (e.g. missing ANKR_WS_URL) must stay fail-loud on
        // retry instead of returning silent Ok.
        let mut rt = self.runtime.borrow_mut();
        rt.start().map_err(|e| e.to_string())?;
        drop(rt);
        *self.started.borrow_mut() = true;
        Ok(())
    }
    fn pump(&self) {
        self.runtime.borrow_mut().pump();
    }
    fn stop_sender_resolver(&self) {
        self.runtime.borrow_mut().stop_sender_resolver();
    }
    fn stop_collectors(&self) {
        *self.started.borrow_mut() = false;
        self.runtime.borrow_mut().stop_collectors();
        self.events.borrow_mut().clear();
    }
}

pub struct BridgeSenderResolver {
    shared: Rc<BridgeShared>,
}

impl SenderResolverHandle for BridgeSenderResolver {
    fn wait_token_idle(&self, token_address: &str, _deadline_ms: f64) -> bool {
        let rt = self.shared.runtime.borrow();
        match rt.resolver.as_ref() {
            Some(r) => r.wait_token_idle_immediate(token_address),
            None => true,
        }
    }
    fn stop(&mut self) -> Result<(), String> {
        self.shared.stop_sender_resolver();
        Ok(())
    }
    fn stats(&self) -> Option<Value> {
        let rt = self.shared.runtime.borrow();
        rt.resolver.as_ref().map(|r| r.get_stats())
    }
}

struct BridgeCollector {
    platform: Platform,
    shared: Rc<BridgeShared>,
}

impl Collector for BridgeCollector {
    fn start(&mut self) -> Result<(), String> {
        self.shared.start()
    }
    fn stop(&mut self) -> Result<(), String> {
        self.shared.stop_collectors();
        Ok(())
    }
    fn pull_token_ticks(&self, token_address: &str) -> Option<crate::traits::PulledTicks> {
        let mut rt = self.shared.runtime.borrow_mut();
        let c = rt.collector_for_platform_mut(self.platform)?;
        let r = c.pull_token_ticks(token_address, 3000, 300)?;
        Some(crate::traits::PulledTicks {
            rows: r.rows.iter().map(|row| row.to_json()).collect(),
            anchor_tick_count: r.anchor_tick_count as u64,
            capped: r.capped,
            partial: r.partial,
        })
    }
    fn get_bnb_usd(&self) -> f64 {
        self.shared.runtime.borrow().get_bnb_usd_for(self.platform)
    }
    fn get_last_message_at(&self) -> Option<f64> {
        self.shared
            .runtime
            .borrow()
            .get_last_message_at_for(self.platform)
    }
    fn get_start_time(&self) -> Option<f64> {
        self.shared
            .runtime
            .borrow()
            .get_start_time_for(self.platform)
    }
    fn get_stats(&self) -> Option<Value> {
        self.shared.runtime.borrow().get_stats_for(self.platform)
    }
    fn force_reconnect(&mut self) -> Result<(), String> {
        self.shared
            .runtime
            .borrow_mut()
            .force_reconnect_platform(self.platform);
        Ok(())
    }
    fn platform_label(&self) -> &str {
        self.platform.as_str()
    }
    fn pump(&mut self) {
        if self.shared.primary_platform == Some(self.platform) {
            self.shared.pump();
        }
    }
    fn drain_host_events(&mut self) -> Vec<HostCycleEvent> {
        let mut q = self.shared.events.borrow_mut();
        q.drain(..).collect()
    }
    fn seed_known_tokens(&mut self, tokens: &[(String, String)]) {
        let mut known = self.shared.known.borrow_mut();
        for (token, chain) in tokens {
            known.insert(format!("{token}-{chain}"));
        }
    }
    fn forget_known_token(&mut self, token: &str, chain: &str) {
        self.shared.known.borrow_mut().remove(&format!("{token}-{chain}"));
    }
}

// ───────────────────────────── hosted runtime ─────────────────────────────

/// Injected dependencies for the production collector host bridge. Mirrors
/// `richer_collector::collector_host::RuntimeDeps` minus the sinks that the
/// bridge itself supplies (shared FA factor sink, token pool op sink,
/// callbacks, hooks).
pub struct HostedCollectorConfig {
    pub platforms: Vec<Platform>,
    pub full_config: Value,
    pub env: CollectorEnvConfig,
    pub clock: Rc<dyn CollectorClock>,
    pub logger: Rc<dyn CollectorLogger>,
    pub sleeper: Rc<dyn Sleeper>,
    pub ws_factory: Box<dyn FnMut(Platform) -> Box<dyn WsTransport>>,
    pub rpc_factory: Box<dyn FnMut(Platform) -> Box<dyn ChainRpc>>,
    pub db_factory: Box<dyn FnMut(Platform) -> Option<Box<dyn DbClient>>>,
    pub latency_factory: Box<dyn FnMut(Platform) -> Box<dyn LatencySink>>,
    pub resolver: Option<SenderResolver>,
    pub event_writer: Option<CoreEventWriterHandle>,
}

/// Bridge-owned collector host: wrappers implementing the engine `Collector`
/// trait over one shared `CollectorRuntime`.
pub struct HostedCollectorRuntime {
    shared: Rc<BridgeShared>,
    platforms: Vec<Platform>,
    event_writer: Option<CoreEventWriterHandle>,
    has_resolver: bool,
}

impl HostedCollectorRuntime {
    pub fn build(
        config: HostedCollectorConfig,
        shared_fa: &SharedFa,
    ) -> Result<Self, CollectorError> {
        let ops: OpsQueue = shared_fa.events_handle();
        let known: Rc<RefCell<HashSet<String>>> = Rc::new(RefCell::new(HashSet::new()));
        let platforms = config.platforms.clone();
        let primary_platform = platforms.first().copied();
        let event_writer = config.event_writer.clone();
        let has_resolver = config.resolver.is_some();

        let fa_source = shared_fa.clone();
        let ops_pool = ops.clone();
        let ops_cb = ops.clone();
        let known_for_pool = known.clone();
        let runtime = CollectorRuntime::build(RuntimeDeps {
            platforms: config.platforms,
            full_config: config.full_config,
            env: config.env,
            clock: config.clock,
            logger: config.logger,
            sleeper: config.sleeper,
            ws_factory: config.ws_factory,
            rpc_factory: config.rpc_factory,
            db_factory: config.db_factory,
            factor_factory: Box::new(move |_p| Some(fa_source.factor_sink())),
            token_pool_factory: Box::new(move |_p| {
                Some(Box::new(BridgeTokenPoolSink {
                    ops: ops_pool.clone(),
                    known: known_for_pool.clone(),
                }) as Box<dyn TokenPoolSink>)
            }),
            callbacks_factory: Box::new(move |p: Platform| {
                Box::new(BridgeCallbacks {
                    platform: p.as_str().to_string(),
                    ops: ops_cb.clone(),
                }) as Box<dyn Callbacks>
            }),
            hooks_factory: Box::new(|_p| Box::new(NoopHooks)),
            latency_factory: config.latency_factory,
            resolver: config.resolver,
            event_writer: config.event_writer,
        })?;
        let shared = Rc::new(BridgeShared {
            runtime: Rc::new(RefCell::new(runtime)),
            events: ops,
            known,
            started: RefCell::new(false),
            primary_platform,
        });
        Ok(Self {
            shared,
            platforms,
            event_writer,
            has_resolver,
        })
    }

    pub fn collectors(&self) -> Vec<Box<dyn Collector>> {
        self.platforms
            .iter()
            .copied()
            .map(|platform| {
                Box::new(BridgeCollector {
                    platform,
                    shared: self.shared.clone(),
                }) as Box<dyn Collector>
            })
            .collect()
    }

    pub fn event_writer_port(&self) -> Option<Box<dyn EventWriterHandle>> {
        self.event_writer
            .clone()
            .map(|handle| Box::new(BridgeEventWriter { handle }) as Box<dyn EventWriterHandle>)
    }

    pub fn sender_resolver_port(&self) -> Option<Box<dyn SenderResolverHandle>> {
        if self.has_resolver {
            Some(Box::new(BridgeSenderResolver {
                shared: self.shared.clone(),
            }) as Box<dyn SenderResolverHandle>)
        } else {
            None
        }
    }

    /// Pending ordered host-bridge events (ops + FA `factorsUpdated`) count.
    pub fn ops_len(&self) -> usize {
        self.shared.events.borrow().len()
    }
}

// ───────────────────────────── engine pump / op application ─────────────────────────────

impl AbstractEngine {
    /// Apply one ordered collector-host bridge op (token pool mutation or
    /// engine callback).
    fn apply_collector_host_op(&mut self, op: CollectorHostOp) {
        match op {
            CollectorHostOp::TokenPoolAdd {
                token,
                chain,
                platform,
                data_source,
                name,
                symbol,
                created_at,
                current_price_usd,
                creator_address,
            } => {
                let value = json!({
                    "token": token,
                    "chain": chain,
                    "platform": platform,
                    "data_source": data_source,
                    "name": name,
                    "symbol": symbol,
                    "created_at": created_at,
                    "current_price_usd": current_price_usd,
                    "creator_address": creator_address,
                });
                let clock: &dyn crate::traits::Clock = &*self.ports.clock;
                let _ = self.token_pool.add_token(&value, clock);
            }
            CollectorHostOp::TokenPoolUpdatePrice {
                token,
                chain,
                price_usd,
                received_at_ms,
            } => {
                let extra = crate::token_pool::PriceExtra::default();
                self.token_pool.update_price(
                    &token,
                    Some(&chain),
                    price_usd,
                    received_at_ms,
                    &extra,
                );
            }
            CollectorHostOp::TokenCreate { platform, info } => {
                crate::engine::fourmeme::hook_token_create(self, &platform, &info);
            }
            CollectorHostOp::BackfillTokenCreate { platform, info } => {
                crate::engine::fourmeme::hook_backfill_token_create(self, &platform, &info);
            }
            CollectorHostOp::Graduation { platform, info } => {
                crate::engine::fourmeme::hook_graduation(self, &platform, &info);
            }
            CollectorHostOp::QuoteSet { platform, info } => {
                crate::engine::fourmeme::hook_quote_set(self, &platform, &info);
            }
        }
    }

    /// Drain and apply ordered collector-host bridge ops (token pool mutations
    /// + engine callbacks) in the given order.
    pub fn apply_collector_host_ops(&mut self, ops: Vec<CollectorHostOp>) {
        for op in ops {
            self.apply_collector_host_op(op);
        }
    }

    /// Apply the ordered host-bridge event stream (host ops interleaved with
    /// FA `factorsUpdated` events) exactly in collector arrival order. This is
    /// the JS synchronous callback ordering (`tick` -> factorsUpdated ->
    /// engine evaluation, later `graduation` -> graduation sell) — a stale FA
    /// event can never be evaluated after a later graduation op.
    fn apply_host_cycle_events(&mut self, events: Vec<HostCycleEvent>) {
        for ev in events {
            match ev {
                HostCycleEvent::Op(op) => self.apply_collector_host_op(op),
                HostCycleEvent::FactorsUpdated(ev) => {
                    let factors = crate::r#abstract::lifecycle::factor_map_to_jsval(&ev.factors);
                    let tick = ev.tick.to_json();
                    self.on_factors_updated(&ev.token_address, &factors, Some(&tick));
                }
            }
        }
    }

    /// Pump collector host: collectors advance (`pump()` once per shared
    /// runtime), then the ordered host-bridge event stream (ops interleaved
    /// with FA `factorsUpdated`, exact arrival order) is applied. Does not
    /// pump the external watcher; residual FA events from non-bridge FA ports
    /// are drained by `pump_host_cycle`.
    pub fn pump_collector_host(&mut self) {
        if self.bridge_pump_halted {
            return;
        }
        {
            let mut collectors = self.collectors_rc.borrow_mut();
            for c in collectors.iter_mut() {
                c.pump();
            }
        }
        // 代币生命周期分类：先按到达序消费每笔 tick 通知（不等 factorsUpdated，
        // preFilter 跳过的老票也能按块推进）；随后再消费合并的 host 事件流。
        let lc_ticks = self.ports.fa.drain_lifecycle_ticks();
        for (token, block, ts) in lc_ticks {
            self.observe_token_lifecycle_raw(&token, block, ts, None);
        }
        // Production bridge events (ops + FA factorsUpdated interleaved in
        // collector arrival order). Another collector wrapper shares the same
        // queue, so this drains it exactly once.
        let mut events: Vec<HostCycleEvent> = self.ports.fa.drain_host_events();
        {
            let mut collectors = self.collectors_rc.borrow_mut();
            for c in collectors.iter_mut() {
                let drained = c.drain_host_events();
                if !drained.is_empty() {
                    events.extend(drained);
                }
            }
        }
        if !events.is_empty() {
            self.apply_host_cycle_events(events);
        }
    }

    /// Seed every bridge collector's TokenPool mirror with tokens already
    /// known to the engine (restart-recovered holdings).
    pub fn seed_collector_token_pool_mirror(&mut self) {
        let tokens: Vec<(String, String)> = self
            .token_pool
            .get_all_tokens()
            .iter()
            .map(|t| (t.token.clone(), t.chain.clone()))
            .collect();
        if tokens.is_empty() {
            return;
        }
        let mut collectors = self.collectors_rc.borrow_mut();
        for c in collectors.iter_mut() {
            c.seed_known_tokens(&tokens);
        }
    }

    /// Notify every bridge collector's TokenPool mirror that one token was
    /// evicted from the engine pool (keeps mirror bounded and synced).
    pub fn forget_collector_token_pool_token(&mut self, token: &str, chain: &str) {
        let mut collectors = self.collectors_rc.borrow_mut();
        for c in collectors.iter_mut() {
            c.forget_known_token(token, chain);
        }
    }

    /// Pump the external-market watcher (notifications -> on_price -> engine
    /// price events) and dispatch trailing-exit evaluation.
    pub fn pump_external_watcher(&mut self) {
        if self.bridge_pump_halted {
            return;
        }
        let events = match self.ports.external_watcher.as_mut() {
            Some(w) => {
                w.pump();
                w.drain_price_events()
            }
            None => Vec::new(),
        };
        for evt in events {
            let _ = self.on_external_market_price(&evt);
        }
    }

    /// One full host pump cycle (production real loop): collectors + ordered
    /// host-event stream (ops + FA `factorsUpdated`) → external watcher pump
    /// → residual FA `factorsUpdated` drain (fake/direct FA ports). After
    /// `stop()` this is a no-op (nothing delivered/applied).
    pub fn pump_host_cycle(&mut self) {
        if self.bridge_pump_halted {
            return;
        }
        self.pump_collector_host();
        self.pump_external_watcher();
        let events: Vec<FactorsUpdatedEvent> = self.ports.fa.drain_events();
        for ev in events {
            let factors = crate::r#abstract::lifecycle::factor_map_to_jsval(&ev.factors);
            let tick = ev.tick.to_json();
            self.on_factors_updated(&ev.token_address, &factors, Some(&tick));
        }
    }
}

// ───────────────────────────── clock / logger adapters ─────────────────────────────

/// Engine clock port backed by a shared `Rc<dyn Clock>` (lets the collector host
/// and engine read the exact same clock in production and deterministic tests).
pub struct EngineClockPort {
    clock: Rc<dyn crate::traits::Clock>,
}
impl EngineClockPort {
    pub fn new(clock: Rc<dyn crate::traits::Clock>) -> Self {
        Self { clock }
    }
}
impl crate::traits::Clock for EngineClockPort {
    fn now_ms(&self) -> crate::traits::TimeMs {
        self.clock.now_ms()
    }
}

/// Collector `Clock` implementation delegating to an engine `Clock`.
pub struct CollectorClockFromEngine {
    clock: Rc<dyn crate::traits::Clock>,
}
impl CollectorClockFromEngine {
    pub fn new(clock: Rc<dyn crate::traits::Clock>) -> Self {
        Self { clock }
    }
}
impl CollectorClock for CollectorClockFromEngine {
    fn now_ms(&self) -> f64 {
        self.clock.now_ms()
    }
}

/// Engine `Clock` implementation delegating to a collector `Clock`.
pub struct EngineClockFromCollector {
    clock: Rc<dyn CollectorClock>,
}
impl EngineClockFromCollector {
    pub fn new(clock: Rc<dyn CollectorClock>) -> Self {
        Self { clock }
    }
}
impl crate::traits::Clock for EngineClockFromCollector {
    fn now_ms(&self) -> crate::traits::TimeMs {
        self.clock.now_ms()
    }
}

/// Engine logger port backed by a shared `Rc<dyn Logger>`.
pub struct EngineLoggerPort {
    logger: Rc<dyn crate::traits::Logger>,
}
impl EngineLoggerPort {
    pub fn new(logger: Rc<dyn crate::traits::Logger>) -> Self {
        Self { logger }
    }
}
impl crate::traits::Logger for EngineLoggerPort {
    fn log(&self, level: crate::traits::LogLevel, tag: &str, msg: &str) {
        self.logger.log(level, tag, msg);
    }
}

/// Collector `Logger` implementation delegating to an engine `Logger`
/// (`info/warn/error/debug` mapped to engine log levels).
pub struct CollectorLoggerFromEngine {
    logger: Rc<dyn crate::traits::Logger>,
}
impl CollectorLoggerFromEngine {
    pub fn new(logger: Rc<dyn crate::traits::Logger>) -> Self {
        Self { logger }
    }
}
impl CollectorLogger for CollectorLoggerFromEngine {
    fn info(&self, msg: &str) {
        self.logger.info("Collector", msg);
    }
    fn warn(&self, msg: &str) {
        self.logger.warn("Collector", msg);
    }
    fn error(&self, msg: &str) {
        self.logger.error("Collector", msg);
    }
    fn debug(&self, msg: &str) {
        self.logger.debug("Collector", msg);
    }
}
