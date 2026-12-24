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

pub struct FourMemeWssTradingEngine {
    pub inner: AbstractEngine,
}

impl FourMemeWssTradingEngine {
    pub fn new(mode: EngineMode, ports: EnginePorts) -> Self {
        let mut inner = AbstractEngine::new(mode, "fourmemeWs", ports);
        inner.name = "FourMeme WSS Trading Engine".to_string();
        Self { inner }
    }

    pub fn with_initial_balance(mut self, initial_balance: Option<f64>) -> Self {
        self.inner.initial_balance = initial_balance;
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

    /// Collector `onTokenCreate` hook: enqueue wss_events token_create row and
    /// persist experiment_tokens (`_handleNewToken`).
    pub fn on_collector_token_create(&mut self, platform: &str, info: &NewTokenInfo) {
        hook_token_create(&mut self.inner, platform, info);
    }

    /// Collector `onGraduation` hook: enqueue wss_events graduation row and run
    /// `_handleGraduation`.
    pub fn on_collector_graduation(&mut self, platform: &str, info: &GraduationInfo) {
        hook_graduation(&mut self.inner, platform, info);
    }

    pub fn on_collector_quote_set(&mut self, platform: &str, payload: &Value) {
        hook_quote_set(&self.inner, platform, payload);
    }

    /// Collector stop chain check helper (tests / adapters): invoke registered
    /// collectors' stop order is owned by `AbstractEngine::stop`.
    pub fn collector_labels(&self) -> Vec<String> {
        self.inner
            .ports
            .collectors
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
/// (persistence only) then run `_handleNewToken` (`handle_new_token`).
pub(crate) fn hook_token_create(
    engine: &mut AbstractEngine,
    platform: &str,
    info: &NewTokenInfo,
) {
    let mut payload = serde_json::Map::new();
    payload.insert("token".into(), Value::String(info.token.clone()));
    payload.insert(
        "symbol".into(),
        info.symbol
            .clone()
            .map(Value::String)
            .unwrap_or(Value::Null),
    );
    payload.insert(
        "name".into(),
        info.name.clone().map(Value::String).unwrap_or(Value::Null),
    );
    payload.insert("blockTimeMs".into(), serde_json::json!(info.block_time_ms));
    if let Some(tx) = &info.tx_hash {
        payload.insert("txHash".into(), Value::String(tx.clone()));
    }
    if let Some(c) = &info.creator {
        payload.insert("creator".into(), Value::String(c.clone()));
    }
    if let Some(bn) = info.block_number {
        payload.insert("blockNumber".into(), Value::from(bn));
    }
    if let Some(ts) = info.total_supply {
        payload.insert("totalSupply".into(), serde_json::json!(ts));
    }
    if let Some(w) = engine.ports.event_writer.as_ref() {
        w.enqueue("token_create", platform, &Value::Object(payload));
    }
    engine.handle_new_token(info, platform);
}

/// Shared collector graduation hook: enqueue `wss_events kind='graduation'`
/// then run `_handleGraduation` (`handle_graduation`).
pub(crate) fn hook_graduation(
    engine: &mut AbstractEngine,
    platform: &str,
    info: &GraduationInfo,
) {
    let mut payload = serde_json::Map::new();
    payload.insert("token".into(), Value::String(info.token.clone()));
    if let Some(f) = info.funds_bnb {
        payload.insert("fundsBnb".into(), serde_json::json!(f));
    }
    if let Some(q) = &info.quote_token {
        payload.insert("quoteToken".into(), Value::String(q.clone()));
    }
    if let Some(d) = &info.dex_pool {
        payload.insert("dexPool".into(), Value::String(d.clone()));
    }
    if let Some(q) = &info.quote {
        payload.insert("quote".into(), Value::String(q.clone()));
    }
    if let Some(w) = engine.ports.event_writer.as_ref() {
        w.enqueue("graduation", platform, &Value::Object(payload));
    }
    engine.handle_graduation(info);
}

/// Shared collector quote-set hook.
pub(crate) fn hook_quote_set(engine: &AbstractEngine, platform: &str, payload: &Value) {
    if let Some(w) = engine.ports.event_writer.as_ref() {
        w.enqueue("token_quote_set", platform, payload);
    }
}
