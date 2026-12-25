//! Production collector host/runtime assembly (M4 adapter layer).
//!
//! Wires the synchronous collector core state machines to the production
//! transports (safe-curl JSON-RPC + threaded WebSocket) and drives:
//! - transport event pump (`Collector::pump_ws`)
//! - collector timers (`Collector::pump_timers`)
//! - shared `SenderResolver` timer pump + resolved-row routing
//! - `WssEventWriter` retry pump/stop
//!
//! All sinks/transports remain injectable so tests can run zero-network with
//! fake transports or loopback servers. The core (`Collector`/`SenderResolver`/
//! `WssEventWriter`) is unchanged; this module only orchestrates.

use std::cell::RefCell;
use std::rc::Rc;

use serde_json::Value;

use crate::collector::{Collector, CollectorDeps};
use crate::config::{EnvConfig, Platform};
use crate::sender_resolver::{ResolvedRow, SenderResolver};
use crate::sinks::{
    Callbacks, ChainRpc, Clock, DbClient, DbError, FactorSink, LatencySink, Logger, SelectQuery,
    Sleeper, TickHooks, TokenPoolSink, UnavailableDb, WsTransport,
};
use crate::types::CollectorError;
use crate::wss_event_writer::{WssEventRow, WssEventWriter};

/// Shared `DbClient` handle (collector ticks + event writer + backfill can
/// share one underlying client through `Rc<RefCell<...>>`).
#[derive(Clone)]
pub struct SharedDbClient {
    inner: Rc<RefCell<Box<dyn DbClient>>>,
}

impl SharedDbClient {
    pub fn new(db: Box<dyn DbClient>) -> Self {
        Self {
            inner: Rc::new(RefCell::new(db)),
        }
    }
    pub fn handle(&self) -> Self {
        self.clone()
    }
}

impl DbClient for SharedDbClient {
    fn insert(&mut self, table: &str, rows: &[Value]) -> Result<(), DbError> {
        self.inner.borrow_mut().insert(table, rows)
    }
    fn upsert(
        &mut self,
        table: &str,
        rows: &[Value],
        on_conflict: &str,
        ignore_duplicates: bool,
    ) -> Result<(), DbError> {
        self.inner
            .borrow_mut()
            .upsert(table, rows, on_conflict, ignore_duplicates)
    }
    fn select(&mut self, query: &SelectQuery) -> Result<Vec<Value>, DbError> {
        self.inner.borrow_mut().select(query)
    }
    fn start_quote_map_stream(
        &mut self,
        workers: usize,
    ) -> Option<crate::quote_map::QuoteMapStreamHandle> {
        self.inner.borrow_mut().start_quote_map_stream(workers)
    }
}

/// Shared `WssEventWriter` handle for collector-host callbacks/host pump.
#[derive(Clone)]
pub struct EventWriterHandle {
    pub writer: Rc<RefCell<WssEventWriter>>,
    pub db: SharedDbClient,
    pub clock: Rc<dyn Clock>,
    pub logger: Rc<dyn Logger>,
}

impl EventWriterHandle {
    pub fn new(
        writer: WssEventWriter,
        db: SharedDbClient,
        clock: Rc<dyn Clock>,
        logger: Rc<dyn Logger>,
    ) -> Self {
        Self {
            writer: Rc::new(RefCell::new(writer)),
            db,
            clock,
            logger,
        }
    }

    /// JS `eventWriter.enqueue(kind, platform, info)` (immediate write, retry
    /// queue on failure).
    pub fn enqueue(&self, kind: &str, platform: &str, info: &Value) -> WssEventRow {
        let now = self.clock.now_ms();
        let mut db = self.db.clone();
        self.writer.borrow_mut().enqueue(
            kind,
            platform,
            info,
            Some(&mut db as &mut dyn DbClient),
            now,
            self.logger.as_ref(),
        )
    }
}

/// Per-platform dependency factories for `CollectorRuntime`.
pub struct RuntimeDeps {
    pub platforms: Vec<Platform>,
    pub full_config: Value,
    pub env: EnvConfig,
    pub clock: Rc<dyn Clock>,
    pub logger: Rc<dyn Logger>,
    pub sleeper: Rc<dyn Sleeper>,
    pub ws_factory: Box<dyn FnMut(Platform) -> Box<dyn WsTransport>>,
    pub rpc_factory: Box<dyn FnMut(Platform) -> Box<dyn ChainRpc>>,
    pub db_factory: Box<dyn FnMut(Platform) -> Option<Box<dyn DbClient>>>,
    pub factor_factory: Box<dyn FnMut(Platform) -> Option<Box<dyn FactorSink>>>,
    pub token_pool_factory: Box<dyn FnMut(Platform) -> Option<Box<dyn TokenPoolSink>>>,
    pub callbacks_factory: Box<dyn FnMut(Platform) -> Box<dyn Callbacks>>,
    pub hooks_factory: Box<dyn FnMut(Platform) -> Box<dyn TickHooks>>,
    pub latency_factory: Box<dyn FnMut(Platform) -> Box<dyn LatencySink>>,
    pub resolver: Option<SenderResolver>,
    pub event_writer: Option<EventWriterHandle>,
}

/// Production collector runtime: N collectors (fourmeme/flap) sharing one
/// `SenderResolver` (if any) plus optional `WssEventWriter`.
pub struct CollectorRuntime {
    pub collectors: Vec<Collector>,
    pub resolver: Option<SenderResolver>,
    pub event_writer: Option<EventWriterHandle>,
    pub clock: Rc<dyn Clock>,
    pub logger: Rc<dyn Logger>,
    swallowed_resolved: Vec<ResolvedRow>,
    started: bool,
    /// Set once `stop_collectors` clears the collector list: a stopped
    /// runtime cannot be restarted in-place (collectors are gone; rebuild the
    /// runtime). `start()` fails loud instead of pretending to run (QA M5 N3).
    stopped_collectors: bool,
}

impl CollectorRuntime {
    pub fn build(mut deps: RuntimeDeps) -> Result<Self, CollectorError> {
        let mut collectors: Vec<Collector> = Vec::new();
        for platform in deps.platforms.iter().copied() {
            let ws = (deps.ws_factory)(platform);
            let rpc = (deps.rpc_factory)(platform);
            let db = (deps.db_factory)(platform);
            let factor = (deps.factor_factory)(platform);
            let token_pool = (deps.token_pool_factory)(platform);
            let callbacks = (deps.callbacks_factory)(platform);
            let hooks = (deps.hooks_factory)(platform);
            let latency = (deps.latency_factory)(platform);
            let cdeps = CollectorDeps {
                clock: deps.clock.clone(),
                logger: deps.logger.clone(),
                ws,
                rpc,
                db,
                factor,
                token_pool,
                callbacks,
                hooks,
                latency,
                sleeper: deps.sleeper.clone(),
            };
            let c = Collector::new(platform, &deps.full_config, &deps.env, cdeps)?;
            collectors.push(c);
        }
        let mut resolver = deps.resolver;
        if let Some(r) = resolver.as_mut() {
            if !r.has_provider_factory() {
                r.set_provider_factory(crate::rpc::http_provider_factory());
            }
        }
        Ok(Self {
            collectors,
            resolver,
            event_writer: deps.event_writer,
            clock: deps.clock,
            logger: deps.logger,
            swallowed_resolved: Vec::new(),
            started: false,
            stopped_collectors: false,
        })
    }

    /// Start writer + all collectors (`collector.start()` connects WSS and
    /// triggers subscription/backfill once acked). Returns the first error if
    /// any collector failed to start; on failure `started` stays false and any
    /// collector/writer started in this attempt is rolled back so a retry is
    /// clean (QA M5 N2). A runtime whose collectors were stopped/cleared can
    /// not be restarted in-place (fail-loud; QA M5 N3).
    pub fn start(&mut self) -> Result<(), CollectorError> {
        if self.stopped_collectors {
            return Err(CollectorError::Other(
                "collector runtime 已停止并清空 collectors，不支持同进程重启（请重建 CollectorRuntime）"
                    .to_string(),
            ));
        }
        let now = self.clock.now_ms();
        if let Some(handle) = &self.event_writer {
            handle
                .writer
                .borrow_mut()
                .start(handle.logger.as_ref(), now);
        }
        let mut first_err: Option<CollectorError> = None;
        let mut started_idx: Vec<usize> = Vec::new();
        for (idx, c) in self.collectors.iter_mut().enumerate() {
            match c.start() {
                Ok(()) => started_idx.push(idx),
                Err(e) => {
                    if first_err.is_none() {
                        first_err = Some(e);
                    }
                }
            }
        }
        if let Some(e) = first_err {
            for idx in started_idx {
                if let Some(c) = self.collectors.get_mut(idx) {
                    c.stop(None);
                }
            }
            self.stop_event_writer();
            self.started = false;
            return Err(e);
        }
        self.started = true;
        Ok(())
    }

    /// Pump transport events, timers, shared resolver, event writer.
    pub fn pump(&mut self) {
        // 1. WebSocket events (may submit resolver entries / run backfills).
        for c in self.collectors.iter_mut() {
            c.pump_ws(self.resolver.as_mut());
        }
        self.route_unmatched();
        // 2. Collector timers (tick flush / bnbUsd / heartbeat / ping / reconnect).
        for c in self.collectors.iter_mut() {
            c.pump_timers(self.resolver.as_mut());
        }
        self.route_unmatched();
        // 3. Shared resolver timers + resolved rows -> owning collector.
        let now = self.clock.now_ms();
        if let Some(r) = self.resolver.as_mut() {
            r.poll_async_provider_results();
            r.pump_timers(now);
            let rows = r.drain_resolved();
            if !rows.is_empty() {
                let unmatched =
                    Collector::route_resolved_rows_to_collectors(&mut self.collectors, rows);
                self.absorb_unmatched(unmatched);
                self.route_unmatched();
            }
        }
        // 4. Event writer retry timer.
        if let Some(handle) = &self.event_writer {
            let now = self.clock.now_ms();
            let mut db = handle.db.clone();
            handle.writer.borrow_mut().pump_timers(
                now,
                &mut db as &mut dyn DbClient,
                handle.logger.as_ref(),
            );
        }
    }

    fn absorb_unmatched(&mut self, rows: Vec<ResolvedRow>) {
        if !rows.is_empty() {
            self.swallowed_resolved.extend(rows);
        }
    }

    fn route_unmatched(&mut self) {
        for _ in 0..8 {
            let mut pending: Vec<ResolvedRow> = Vec::new();
            for c in self.collectors.iter_mut() {
                pending.extend(c.take_unmatched_resolved());
            }
            if pending.is_empty() {
                break;
            }
            let unmatched =
                Collector::route_resolved_rows_to_collectors(&mut self.collectors, pending);
            if unmatched.is_empty() {
                break;
            }
            // Unmatched rows are kept for diagnostics (never silently dropped).
            self.swallowed_resolved.extend(unmatched);
        }
    }

    pub fn take_unmatched_resolved(&mut self) -> Vec<ResolvedRow> {
        std::mem::take(&mut self.swallowed_resolved)
    }

    /// Stop step 1 (red-line order): eventWriter. Idempotent (`WssEventWriter::stop`
    /// guards `stopped`), flushes pending retry queue using the shared DB.
    pub fn stop_event_writer(&mut self) {
        let now = self.clock.now_ms();
        if let Some(handle) = &self.event_writer {
            let mut db = handle.db.clone();
            handle.writer.borrow_mut().stop(
                &mut db as &mut dyn DbClient,
                now,
                handle.logger.as_ref(),
            );
        }
    }

    /// Stop step 2 (red-line order): senderResolver. Stops the shared resolver,
    /// routes residual/in-flight resolved rows into their owning collectors
    /// (which feed FA wallet + tick buffer) and leaves the (stopped) resolver in
    /// place so step 3 `stop_collectors` can pass it to `Collector::stop`.
    pub fn stop_sender_resolver(&mut self) {
        if let Some(r) = self.resolver.as_mut() {
            r.stop();
            let rows = r.drain_resolved();
            if !rows.is_empty() {
                let unmatched =
                    Collector::route_resolved_rows_to_collectors(&mut self.collectors, rows);
                self.absorb_unmatched(unmatched);
                self.route_unmatched();
            }
        }
    }

    /// Stop step 3 (red-line order): collectors. Each collector flushes its tick
    /// buffer after draining residual resolver rows. Marks the runtime as
    /// stopped-once so an in-place `start()` fails loud afterwards (QA M5 N3).
    pub fn stop_collectors(&mut self) {
        if !self.collectors.is_empty() {
            self.stopped_collectors = true;
        }
        let mut resolver = self.resolver.take();
        if let Some(r) = resolver.as_mut() {
            for c in self.collectors.iter_mut() {
                c.stop(Some(r));
            }
        } else {
            for c in self.collectors.iter_mut() {
                c.stop(None);
            }
        }
        self.collectors.clear();
        self.resolver = None;
        self.started = false;
    }

    /// Stop in red-line order: eventWriter -> senderResolver -> collectors.
    pub fn stop(&mut self) {
        self.stop_event_writer();
        self.stop_sender_resolver();
        self.stop_collectors();
    }

    pub fn is_started(&self) -> bool {
        self.started
    }

    pub fn get_last_message_at(&self) -> Option<f64> {
        self.collectors
            .iter()
            .filter_map(|c| c.get_last_message_at())
            .fold(None, |acc, v| match acc {
                Some(a) => Some(a.max(v)),
                None => Some(v),
            })
    }

    pub fn get_bnb_usd(&self) -> f64 {
        for c in &self.collectors {
            let v = c.get_bnb_usd();
            if v > 0.0 {
                return v;
            }
        }
        0.0
    }

    pub fn collector_for_platform(&self, platform: Platform) -> Option<&Collector> {
        self.collectors.iter().find(|c| c.platform == platform)
    }

    pub fn collector_for_platform_mut(&mut self, platform: Platform) -> Option<&mut Collector> {
        self.collectors.iter_mut().find(|c| c.platform == platform)
    }

    pub fn get_last_message_at_for(&self, platform: Platform) -> Option<f64> {
        self.collector_for_platform(platform)
            .and_then(|c| c.get_last_message_at())
    }

    pub fn get_bnb_usd_for(&self, platform: Platform) -> f64 {
        self.collector_for_platform(platform)
            .map(|c| c.get_bnb_usd())
            .unwrap_or(0.0)
    }

    pub fn get_stats_for(&self, platform: Platform) -> Option<Value> {
        self.collector_for_platform(platform).map(|c| c.get_stats())
    }

    pub fn get_start_time_for(&self, platform: Platform) -> Option<f64> {
        self.collector_for_platform(platform)
            .and_then(|c| c.stats.start_time)
    }

    /// Force reconnect only the collector for `platform` (engine WSS down guard
    /// operates per platform); pumps immediately so the reconnect is pushed out.
    pub fn force_reconnect_platform(&mut self, platform: Platform) {
        let mut need_pump = false;
        if let Some(r) = self.resolver.as_mut() {
            for c in self.collectors.iter_mut() {
                if c.platform == platform {
                    let _ = c.force_reconnect(Some(r));
                    need_pump = true;
                }
            }
        } else {
            for c in self.collectors.iter_mut() {
                if c.platform == platform {
                    let _ = c.force_reconnect(None);
                    need_pump = true;
                }
            }
        }
        if need_pump {
            for c in self.collectors.iter_mut() {
                if c.platform == platform {
                    c.pump_ws(self.resolver.as_mut());
                }
            }
        }
    }

    pub fn force_reconnect_all(&mut self) {
        if let Some(r) = self.resolver.as_mut() {
            for c in self.collectors.iter_mut() {
                let _ = c.force_reconnect(Some(r));
            }
        } else {
            for c in self.collectors.iter_mut() {
                let _ = c.force_reconnect(None);
            }
        }
        // Re-pump immediately so reconnect connections are pushed out.
        for c in self.collectors.iter_mut() {
            c.pump_ws(self.resolver.as_mut());
        }
    }
}

/// Production default factories (safe-curl JSON-RPC / threaded WSS / PostgREST
/// DB). Callers supply the sinks/callbacks (FA/TokenPool/engine hooks) and a
/// logger/clock/sleeper.
pub fn production_ws_factory() -> Box<dyn FnMut(Platform) -> Box<dyn WsTransport>> {
    Box::new(|_p: Platform| Box::new(crate::ws_transport::ThreadedWsTransport::new()))
}

pub fn production_rpc_factory(
    env: EnvConfig,
    full_config: Value,
) -> Box<dyn FnMut(Platform) -> Box<dyn ChainRpc>> {
    Box::new(move |p: Platform| {
        Box::new(crate::adapters::collector_rpc_for_platform(
            &env,
            p,
            &full_config,
        ))
    })
}

pub fn production_db_factory_from_env(
    env: EnvConfig,
) -> Box<dyn FnMut(Platform) -> Option<Box<dyn DbClient>>> {
    Box::new(move |_p: Platform| {
        Some(match crate::adapters::SupabaseDbClient::from_env(&env) {
            Ok(c) => Box::new(c) as Box<dyn DbClient>,
            Err(_) => Box::new(UnavailableDb),
        })
    })
}
