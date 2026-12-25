//! Production external-market watcher adapter (M5 engine bridge).
//!
//! Connects the M4 production watcher (`richer_collector::external_market::prod::
//! build_production_watcher` + `WatcherClientHandle`) to the engine
//! `ExternalMarketWatcher`/`ExternalMarketFactory` traits:
//! - `watch_with_error` maps collector `WatchError` codes (alert dedupe);
//! - `pump()` drives `WatcherClientHandle::pump(clock.now_ms())`, feeds drained
//!   notifications into `ExternalMarketWatcher::on_client_notification`, feeds
//!   subscription acks into `handle_subscribed` (reconnect re-anchor), and logs
//!   client errors;
//! - `drain_price_events()` returns the queued `on_price` events mapped to
//!   engine `ExternalPriceEvent`s; `AbstractEngine::pump_host_cycle` dispatches
//!   them to `on_external_market_price` (trailing-exit evaluation).
//!
//! The watcher client owns one ANKR WSS socket per watched token (pool-specific
//! `logs` subscription); the factory never subscribes to global factory/router
//! pools. Zero real network in tests: loopback ws/http endpoints are injected
//! via `WatcherConfig` / env.

use std::cell::RefCell;
use std::collections::VecDeque;
use std::rc::Rc;

use richer_collector::config::EnvConfig as CollectorEnvConfig;
use richer_collector::external_market::external_market_watcher::{
    ExternalMarketWatcher as CollectorWatcher, PriceEvent, WatcherConfig, WatcherLogger,
};
use richer_collector::external_market::prod::{build_production_watcher, WatcherClientHandle};
use serde_json::Value;

use crate::r#abstract::live::adapters::prod::system::StdEnvConfig;
use crate::traits::{
    ExternalMarketFactory, ExternalMarketWatcher, ExternalPriceEvent, LogLevel, Logger, WatchError,
    WatchInfo,
};

/// Adapter from the engine `Clock` trait to `richer_core::time::Clock` required
/// by the production watcher/client (keeps one shared clock across engine,
/// collector host and watcher).
#[derive(Clone)]
pub struct WatcherClockFromEngine {
    clock: Rc<dyn crate::traits::Clock>,
}

impl WatcherClockFromEngine {
    pub fn new(clock: Rc<dyn crate::traits::Clock>) -> Self {
        Self { clock }
    }
}

impl richer_core::time::Clock for WatcherClockFromEngine {
    fn now_ms(&self) -> richer_core::time::TimeMs {
        self.clock.now_ms()
    }
}

pub struct EngineWatcherLogger {
    logger: Rc<dyn Logger>,
}

impl EngineWatcherLogger {
    pub fn new(logger: Rc<dyn Logger>) -> Self {
        Self { logger }
    }
}

impl WatcherLogger for EngineWatcherLogger {
    fn log(&mut self, level: &str, _experiment_id: &str, module: &str, message: &str) {
        let lvl = match level {
            "error" => LogLevel::Error,
            "warn" => LogLevel::Warn,
            "debug" => LogLevel::Debug,
            _ => LogLevel::Info,
        };
        self.logger.log(lvl, module, message);
    }
}

fn map_price_event(evt: PriceEvent) -> ExternalPriceEvent {
    ExternalPriceEvent {
        token_address: evt.token_address,
        price_bnb: evt.price_bnb.value_of(),
        pair: if evt.pair.is_empty() {
            None
        } else {
            Some(evt.pair)
        },
        quote_token: if evt.quote_token.is_empty() {
            None
        } else {
            Some(evt.quote_token)
        },
        platform: evt.platform,
        event_ts_ms: Some(evt.event_ts_ms),
        kind: Some(evt.kind.to_string()),
        tx_hash: if evt.tx_hash.is_empty() {
            None
        } else {
            Some(evt.tx_hash)
        },
        block_number: Some(evt.block_number),
        log_index: Some(evt.log_index),
    }
}

/// Production `ExternalMarketWatcher` implementation for the engine.
pub struct EngineProdExternalMarketWatcher {
    inner: CollectorWatcher,
    handle: WatcherClientHandle,
    clock: Rc<dyn richer_core::time::Clock>,
    queue: Rc<RefCell<VecDeque<ExternalPriceEvent>>>,
    logger: Rc<dyn Logger>,
}

impl EngineProdExternalMarketWatcher {
    pub fn build(
        experiment_id: &str,
        cfg: WatcherConfig,
        env: &CollectorEnvConfig,
        clock: Rc<dyn richer_core::time::Clock>,
        logger: Rc<dyn Logger>,
    ) -> Result<Self, String> {
        let queue: Rc<RefCell<VecDeque<ExternalPriceEvent>>> =
            Rc::new(RefCell::new(VecDeque::new()));
        let queue_for_cb = queue.clone();
        let on_price = Box::new(move |evt: PriceEvent| {
            queue_for_cb.borrow_mut().push_back(map_price_event(evt));
        });
        let watcher_logger = Box::new(EngineWatcherLogger::new(logger.clone()));
        let (inner, handle) = build_production_watcher(
            cfg,
            env,
            experiment_id.to_string(),
            clock.clone(),
            watcher_logger,
            on_price,
        )?;
        Ok(Self {
            inner,
            handle,
            clock,
            queue,
            logger,
        })
    }

    /// Test/diagnostic access to the underlying collector watcher state.
    pub fn collector_watcher(&self) -> &CollectorWatcher {
        &self.inner
    }

    pub fn collector_watcher_mut(&mut self) -> &mut CollectorWatcher {
        &mut self.inner
    }

    pub fn client_handle(&self) -> &WatcherClientHandle {
        &self.handle
    }
}

impl ExternalMarketWatcher for EngineProdExternalMarketWatcher {
    fn start(&mut self) -> Result<(), String> {
        self.inner.start();
        Ok(())
    }

    fn stop(&mut self) -> Result<(), String> {
        self.inner.stop();
        Ok(())
    }

    fn is_watching(&self, token_address: &str) -> bool {
        self.inner.is_watching(token_address)
    }

    fn watch(
        &mut self,
        token: &str,
        quote_token: Option<&str>,
        dex_pool: Option<&str>,
        platform: Option<&str>,
    ) -> Result<WatchInfo, String> {
        self.watch_with_error(token, quote_token, dex_pool, platform)
            .map_err(|e| e.message)
    }

    fn watch_with_error(
        &mut self,
        token: &str,
        quote_token: Option<&str>,
        dex_pool: Option<&str>,
        platform: Option<&str>,
    ) -> Result<WatchInfo, WatchError> {
        let args = richer_collector::external_market::external_market_watcher::WatcherWatchArgs {
            token: Some(token.to_string()),
            quote_token: quote_token.map(|s| s.to_string()),
            dex_pool: dex_pool.map(|s| s.to_string()),
            platform: platform.map(|s| s.to_string()),
        };
        match self.inner.watch(&args) {
            Ok(w) => Ok(WatchInfo {
                pair: if w.pair.is_empty() { None } else { Some(w.pair) },
                quote: if w.quote.is_empty() { None } else { Some(w.quote) },
                platform: w.platform,
            }),
            Err(e) => Err(WatchError {
                code: e.code,
                message: e.message,
            }),
        }
    }

    fn unwatch(&mut self, token_address: &str) {
        let _ = self.inner.unwatch(token_address);
    }

    fn pump(&mut self) {
        let now = self.clock.now_ms();
        let notifications = self.handle.pump(now);
        // JS order: a subscription ack (`subscribed` event) is dispatched
        // before notifications in the same pump, so a re-anchor completes
        // before price logs are processed (QA M5 N6).
        let subscribed = self.handle.drain_subscribed();
        for name in subscribed {
            self.inner.handle_subscribed(&name);
        }
        for (name, log) in notifications {
            if let Some(index) = self.inner.on_client_notification(&name, &log) {
                // Production wiring never enables `deferred_quote_rate`
                // (default false); surface a loud warning instead of silently
                // dropping a suspended notification if a future host enables it.
                self.logger.warn(
                    "ExternalMarket",
                    &format!(
                        "watcher deferred quote-rate 回调未接线（index={index}），通知挂起"
                    ),
                );
            }
        }
        let errors = self.handle.drain_errors();
        for e in errors {
            // Wire the structured client close/error hooks (JS `wsClient.on('close'|'error')`).
            if e.starts_with("socket ") && e.contains(": close code=") {
                self.inner.on_client_close(Some(&e));
            } else {
                self.inner.on_client_error(&e);
            }
        }
    }

    fn drain_price_events(&mut self) -> Vec<ExternalPriceEvent> {
        let mut q = self.queue.borrow_mut();
        std::mem::take(&mut *q).into_iter().collect()
    }
}

/// Production `ExternalMarketFactory`: constructs fresh production watchers
/// (used at init and by the DIV-M4-001 degraded retry loop).
pub struct ProdExternalMarketFactory {
    pub env: CollectorEnvConfig,
    pub clock: Rc<dyn richer_core::time::Clock>,
    pub logger: Rc<dyn Logger>,
}

impl ProdExternalMarketFactory {
    pub fn new(
        env: CollectorEnvConfig,
        clock: Rc<dyn richer_core::time::Clock>,
        logger: Rc<dyn Logger>,
    ) -> Self {
        Self { env, clock, logger }
    }

    /// Build from an engine `Clock` (production CLI wiring).
    pub fn from_engine_clock(
        env: CollectorEnvConfig,
        clock: Rc<dyn crate::traits::Clock>,
        logger: Rc<dyn Logger>,
    ) -> Self {
        Self::new(env, Rc::new(WatcherClockFromEngine::new(clock)), logger)
    }
}

impl ExternalMarketFactory for ProdExternalMarketFactory {
    fn create(
        &mut self,
        experiment_id: &str,
        external_market_cfg: &Value,
    ) -> Result<Box<dyn ExternalMarketWatcher>, String> {
        let cfg = WatcherConfig::from_json(external_market_cfg);
        let watcher = EngineProdExternalMarketWatcher::build(
            experiment_id,
            cfg,
            &self.env,
            self.clock.clone(),
            self.logger.clone(),
        )?;
        Ok(Box::new(watcher))
    }
}

/// Build a `WatcherConfig` mirroring engine `ws_merged.externalMarket` and
/// resolve endpoint URLs from env (used by the production factory path and by
/// tests that assemble the adapter directly).
pub fn watcher_config_from_external_market(cfg: &Value) -> WatcherConfig {
    WatcherConfig::from_json(cfg)
}

/// Convert engine `StdEnvConfig` into the collector env map. Kept here so the
/// CLI production wiring and tests share one conversion point.
pub fn collector_env_from_std(env: &StdEnvConfig) -> CollectorEnvConfig {
    env.to_collector_env()
}
