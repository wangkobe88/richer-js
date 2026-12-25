//! `FourMemeWssTradingEngine` — thin engine-level wrapper over `AbstractEngine`
//! with fourmemeWs section, collector hook wiring, and the unified
//! `processSignal` (abstract-engine-mechanisms.md §2.3, §5.5, §8.5).
//!
//! Live trader initialization / real network adapters remain trait seams
//! (M5-T7); no wall clock / network / DB is touched directly.

use richer_core::timer::FiredTimer;
use richer_strategy::strategy::value::JsVal;
use serde_json::Value;

use crate::r#abstract::lifecycle::{
    jsval_to_json, AbstractEngine, EngineError, EngineMode, EnginePorts, ExperimentInit,
};
use crate::r#abstract::scans::{GraduationInfo, NewTokenInfo};
use crate::r#abstract::signals::{EngineSignal, TradeOutcome};
use crate::traits::Collector;

pub const DEFAULT_INITIAL_BALANCE: f64 = 100.0;

/// JS `engineConfig.initialBalance || 100` (0/NaN falsy → 100).
pub(crate) fn js_initial_balance(v: Option<f64>) -> Option<f64> {
    Some(match v {
        Some(n) if n != 0.0 && !n.is_nan() => n,
        _ => DEFAULT_INITIAL_BALANCE,
    })
}

pub struct FourMemeWssTradingEngine {
    pub inner: AbstractEngine,
}

impl FourMemeWssTradingEngine {
    pub fn new(mode: EngineMode, ports: EnginePorts) -> Self {
        let mut inner = AbstractEngine::new(mode, "fourmemeWs", ports);
        inner.name = "FourMeme WSS Trading Engine".to_string();
        inner.initial_balance = Some(DEFAULT_INITIAL_BALANCE);
        Self { inner }
    }

    pub fn with_initial_balance(mut self, initial_balance: Option<f64>) -> Self {
        self.inner.initial_balance = js_initial_balance(initial_balance);
        self
    }

    pub fn initialize(&mut self, experiment: ExperimentInit<'_>) -> Result<(), EngineError> {
        self.inner.initialize(experiment)
    }

    pub fn start(&mut self) -> Result<(), EngineError> {
        self.inner.start()
    }

    pub fn stop(&mut self) {
        self.inner.stop();
    }

    pub fn on_factors_updated(
        &mut self,
        token_address: &str,
        factors: &JsVal,
        tick: Option<&Value>,
    ) {
        self.inner.on_factors_updated(token_address, factors, tick);
    }

    /// Host pump cycle (collectors -> ordered host-event stream (ops + FA
    /// `factorsUpdated` interleaved in arrival order) -> external watcher ->
    /// residual FA events).
    pub fn pump_host(&mut self) {
        self.inner.pump_host_cycle();
    }

    pub fn drain_fa_events(&mut self) {
        let events = self.inner.ports.fa.drain_events();
        for ev in events {
            let factors = crate::r#abstract::lifecycle::factor_map_to_jsval(&ev.factors);
            let tick = ev.tick.to_json();
            self.inner
                .on_factors_updated(&ev.token_address, &factors, Some(&tick));
        }
    }

    pub fn on_engine_timer(&mut self, fired: &FiredTimer) {
        self.inner.on_engine_timer(fired);
    }

    pub fn process_signal(
        &mut self,
        signal: &EngineSignal,
        existing_signal_id: Option<&str>,
    ) -> Result<TradeOutcome, String> {
        self.inner.process_signal(signal, existing_signal_id)
    }

    pub fn get_stats(&mut self) -> Value {
        self.inner.get_stats()
    }

    pub fn get_metrics(&self) -> Value {
        self.inner.get_metrics_value()
    }

    pub fn get_status(&self) -> crate::r#abstract::lifecycle::EngineStatus {
        self.inner.get_status()
    }

    /// Collector `onTokenCreate(info)` hook: enqueue the full `info` object
    /// verbatim as `wss_events kind='token_create'` then persist
    /// experiment_tokens (`_handleNewToken`).
    pub fn on_collector_token_create(&mut self, platform: &str, info: &Value) {
        hook_token_create(&mut self.inner, platform, info);
    }

    /// T426 `onBackfillTokenCreate(info)`: enqueue `wss_events` row only
    /// (no token pool / FA / experiment_tokens / ring seeding).
    pub fn on_backfill_token_create(&mut self, platform: &str, info: &Value) {
        hook_backfill_token_create(&self.inner, platform, info);
    }

    /// Collector `onGraduation(info)` hook: enqueue the full `info` object
    /// verbatim as `wss_events kind='graduation'` then run `_handleGraduation`.
    pub fn on_collector_graduation(&mut self, platform: &str, info: &Value) {
        hook_graduation(&mut self.inner, platform, info);
    }

    pub fn on_collector_quote_set(&mut self, platform: &str, info: &Value) {
        hook_quote_set(&self.inner, platform, info);
    }

    /// Collector stop chain check helper (tests / adapters): invoke registered
    /// collectors' stop order is owned by `AbstractEngine::stop`.
    pub fn collector_labels(&self) -> Vec<String> {
        self.inner
            .collectors_rc
            .borrow()
            .iter()
            .map(|c| c.platform_label().to_string())
            .collect()
    }

    pub fn jsval_to_value(v: &JsVal) -> Value {
        jsval_to_json(v)
    }
}

/// Trait-object guard: `Collector` is used by `AbstractEngine`; re-export the
/// bound so external factories import one path.
pub fn boxes_as_collector(c: Box<dyn Collector>) -> Box<dyn Collector> {
    c
}

/// Shared collector token_create hook: enqueue `wss_events kind='token_create'`
/// with the full collector `info` object verbatim (JS `_eventWriter.enqueue('token_create', platform, info)`)
/// then run `_handleNewToken` (`handle_new_token`).
pub(crate) fn hook_token_create(
    engine: &mut AbstractEngine,
    platform: &str,
    info: &Value,
) {
    if let Some(w) = engine.ports.event_writer.as_ref() {
        w.enqueue("token_create", platform, info);
    }
    let parsed = NewTokenInfo::from_collector_value(info);
    engine.handle_new_token(&parsed, platform);
}

/// T426 backfill hook: enqueue `wss_events kind='token_create'` only.
pub(crate) fn hook_backfill_token_create(
    engine: &AbstractEngine,
    platform: &str,
    info: &Value,
) {
    if let Some(w) = engine.ports.event_writer.as_ref() {
        w.enqueue("token_create", platform, info);
    }
}

/// Shared collector graduation hook: enqueue `wss_events kind='graduation'`
/// with the full collector `info` object verbatim, then run
/// `_handleGraduation` (`handle_graduation`).
pub(crate) fn hook_graduation(
    engine: &mut AbstractEngine,
    platform: &str,
    info: &Value,
) {
    if let Some(w) = engine.ports.event_writer.as_ref() {
        w.enqueue("graduation", platform, info);
    }
    let parsed = GraduationInfo::from_collector_value(info);
    engine.handle_graduation(&parsed);
}

/// Shared collector quote-set hook (payload passed verbatim).
pub(crate) fn hook_quote_set(engine: &AbstractEngine, platform: &str, info: &Value) {
    if let Some(w) = engine.ports.event_writer.as_ref() {
        w.enqueue("token_quote_set", platform, info);
    }
}

impl richer_collector::sinks::Callbacks for FourMemeWssTradingEngine {
    fn on_token_create(&mut self, info: &Value) {
        self.on_collector_token_create("fourmeme", info);
    }
    fn on_tick(&mut self, _info: &Value) {}
    fn on_graduation(&mut self, info: &Value) {
        self.on_collector_graduation("fourmeme", info);
    }
    fn on_quote_set(&mut self, _info: &Value) {}
    fn on_backfill_token_create(&mut self, info: &Value) {
        hook_backfill_token_create(&self.inner, "fourmeme", info);
    }
    fn has_on_quote_set(&self) -> bool {
        false
    }
    fn has_on_backfill_token_create(&self) -> bool {
        true
    }
}

// ───────────────────────────── both-platform per-collector callbacks (N2) ─────────────────────────────
//
// In `'both'` mode one engine hosts a fourmeme collector and a flap collector.
// Each collector needs its own `Callbacks` object that tags events with the
// collector's own platform (flap enables `on_quote_set`; fourmeme does not),
// otherwise flap events are mislabeled fourmeme and `token_quote_set` is lost.

/// Callback target receiving the concrete collector platform with every event.
pub trait CallbackSink {
    fn on_token_create(&mut self, platform: &str, info: &Value);
    fn on_tick(&mut self, _platform: &str, _info: &Value) {}
    fn on_graduation(&mut self, platform: &str, info: &Value);
    fn on_quote_set(&mut self, platform: &str, info: &Value);
    fn on_backfill_token_create(&mut self, platform: &str, info: &Value);
    fn has_on_quote_set(&self, platform: &str) -> bool {
        platform == "flap"
    }
    fn has_on_backfill_token_create(&self, _platform: &str) -> bool {
        true
    }
}

impl CallbackSink for AbstractEngine {
    fn on_token_create(&mut self, platform: &str, info: &Value) {
        hook_token_create(self, platform, info);
    }
    fn on_graduation(&mut self, platform: &str, info: &Value) {
        hook_graduation(self, platform, info);
    }
    fn on_quote_set(&mut self, platform: &str, info: &Value) {
        hook_quote_set(self, platform, info);
    }
    fn on_backfill_token_create(&mut self, platform: &str, info: &Value) {
        hook_backfill_token_create(self, platform, info);
    }
}

impl CallbackSink for std::rc::Rc<std::cell::RefCell<AbstractEngine>> {
    fn on_token_create(&mut self, platform: &str, info: &Value) {
        hook_token_create(&mut self.borrow_mut(), platform, info);
    }
    fn on_graduation(&mut self, platform: &str, info: &Value) {
        hook_graduation(&mut self.borrow_mut(), platform, info);
    }
    fn on_quote_set(&mut self, platform: &str, info: &Value) {
        hook_quote_set(&self.borrow(), platform, info);
    }
    fn on_backfill_token_create(&mut self, platform: &str, info: &Value) {
        hook_backfill_token_create(&self.borrow(), platform, info);
    }
}

/// Per-collector callback adapter carrying the collector's platform.
/// Implements `richer_collector::sinks::Callbacks` (owns no engine borrow).
pub struct PlatformCallbacks {
    platform: String,
    sink: Box<dyn CallbackSink>,
}

impl PlatformCallbacks {
    pub fn new(platform: impl Into<String>, sink: Box<dyn CallbackSink>) -> Self {
        Self {
            platform: platform.into(),
            sink,
        }
    }
    pub fn platform(&self) -> &str {
        &self.platform
    }
}

impl richer_collector::sinks::Callbacks for PlatformCallbacks {
    fn on_token_create(&mut self, info: &Value) {
        let platform = self.platform.clone();
        self.sink.on_token_create(&platform, info);
    }
    fn on_tick(&mut self, info: &Value) {
        let platform = self.platform.clone();
        self.sink.on_tick(&platform, info);
    }
    fn on_graduation(&mut self, info: &Value) {
        let platform = self.platform.clone();
        self.sink.on_graduation(&platform, info);
    }
    fn on_quote_set(&mut self, info: &Value) {
        let platform = self.platform.clone();
        self.sink.on_quote_set(&platform, info);
    }
    fn on_backfill_token_create(&mut self, info: &Value) {
        let platform = self.platform.clone();
        self.sink.on_backfill_token_create(&platform, info);
    }
    fn has_on_quote_set(&self) -> bool {
        self.sink.has_on_quote_set(&self.platform)
    }
    fn has_on_backfill_token_create(&self) -> bool {
        self.sink.has_on_backfill_token_create(&self.platform)
    }
}

/// Build the two per-collector adapters for a `'both'` experiment (fourmeme +
/// flap) sharing one engine handle. `on_quote_set` is enabled only for flap.
pub fn both_platform_callbacks(
    engine: std::rc::Rc<std::cell::RefCell<AbstractEngine>>,
) -> Vec<(&'static str, PlatformCallbacks)> {
    vec![
        (
            "fourmeme",
            PlatformCallbacks::new("fourmeme", Box::new(engine.clone())),
        ),
        ("flap", PlatformCallbacks::new("flap", Box::new(engine))),
    ]
}
