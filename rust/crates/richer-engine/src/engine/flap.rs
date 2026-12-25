//! `FlapWssTradingEngine` — flap.sh dedicated subclass (flapWs section,
//! platforms fixed `['flap']`; abstract-engine-mechanisms.md §2.3, Flap JS).
//!
//! FlapPortalTrader live wiring is an injected trait seam (traders-live).

use richer_core::timer::FiredTimer;
use richer_strategy::strategy::value::JsVal;
use serde_json::Value;

use crate::engine::fourmeme::{
    hook_backfill_token_create, hook_graduation, hook_quote_set, hook_token_create,
    js_initial_balance, FourMemeWssTradingEngine, DEFAULT_INITIAL_BALANCE,
};
use crate::r#abstract::lifecycle::{
    AbstractEngine, EngineError, EngineMode, EnginePorts, ExperimentInit,
};
use crate::r#abstract::signals::{EngineSignal, TradeOutcome};

pub struct FlapWssTradingEngine {
    pub inner: AbstractEngine,
}

impl FlapWssTradingEngine {
    pub fn new(mode: EngineMode, ports: EnginePorts) -> Self {
        let mut inner = AbstractEngine::new(mode, "flapWs", ports);
        inner.name = "Flap WSS Trading Engine".to_string();
        inner.platform_override = Some(vec!["flap".to_string()]);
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

    /// Collector token_create hook (platform fixed to `flap`): enqueue the full
    /// `info` object verbatim + `_handleNewToken`.
    pub fn on_collector_token_create(&mut self, info: &Value) {
        hook_token_create(&mut self.inner, "flap", info);
    }

    /// T426 backfill hook: enqueue `wss_events` row only.
    pub fn on_backfill_token_create(&mut self, info: &Value) {
        hook_backfill_token_create(&self.inner, "flap", info);
    }

    /// Collector graduation hook (platform fixed to `flap`; full info payload).
    pub fn on_collector_graduation(&mut self, info: &Value) {
        hook_graduation(&mut self.inner, "flap", info);
    }

    pub fn on_collector_quote_set(&mut self, info: &Value) {
        hook_quote_set(&self.inner, "flap", info);
    }

    pub fn collector_labels(&self) -> Vec<String> {
        self.inner
            .collectors_rc
            .borrow()
            .iter()
            .map(|c| c.platform_label().to_string())
            .collect()
    }

    /// Flap token info override (`innerPair` `_fl`, no name — legacy preBuy only;
    /// retained signature for parity tests).
    pub fn build_token_info(&self, token: &crate::token_pool::PoolToken) -> Value {
        let platform = if token.platform.is_empty() {
            "flap".to_string()
        } else {
            token.platform.clone()
        };
        serde_json::json!({
            "address": token.token,
            "symbol": token.symbol,
            "chain": token.chain,
            "platform": platform,
            "launchAt": if token.created_at != 0.0 { Value::from(token.created_at) } else { Value::Null },
            "innerPair": format!("{}_fl", token.token),
            "pairAddress": token.pair_address,
        })
    }

    /// Reuse the FourMeme hook implementations (identical `_handleNewToken` dispatch).
    pub fn as_fourmeme_hooks(&mut self) -> FourMemeHooks<'_> {
        FourMemeHooks { engine: self }
    }
}

pub struct FourMemeHooks<'a> {
    engine: &'a mut FlapWssTradingEngine,
}

impl<'a> FourMemeHooks<'a> {
    pub fn on_collector_token_create(&mut self, _platform: &str, info: &Value) {
        // Flap collector platform is fixed 'flap' (same enqueue + persist as FourMeme).
        hook_token_create(&mut self.engine.inner, "flap", info);
    }
    pub fn on_backfill_token_create(&mut self, _platform: &str, info: &Value) {
        hook_backfill_token_create(&self.engine.inner, "flap", info);
    }
    pub fn on_collector_graduation(&mut self, _platform: &str, info: &Value) {
        hook_graduation(&mut self.engine.inner, "flap", info);
    }
    pub fn on_collector_quote_set(&mut self, info: &Value) {
        hook_quote_set(&self.engine.inner, "flap", info);
    }
}

impl richer_collector::sinks::Callbacks for FlapWssTradingEngine {
    fn on_token_create(&mut self, info: &Value) {
        self.on_collector_token_create(info);
    }
    fn on_tick(&mut self, _info: &Value) {}
    fn on_graduation(&mut self, info: &Value) {
        self.on_collector_graduation(info);
    }
    fn on_quote_set(&mut self, info: &Value) {
        self.on_collector_quote_set(info);
    }
    fn on_backfill_token_create(&mut self, info: &Value) {
        hook_backfill_token_create(&self.inner, "flap", info);
    }
    fn has_on_quote_set(&self) -> bool {
        true
    }
    fn has_on_backfill_token_create(&self) -> bool {
        true
    }
}

/// Suppress unused-import warning for the shared wrapper type.
#[allow(dead_code)]
fn _same_as_fourmeme(_e: &FourMemeWssTradingEngine) {}
