//! richer-engine — M5 trading engine core mechanisms
//! (`docs/rust-migration/specs/richer-engine/abstract-engine-mechanisms.md` r5).
//!
//! Currently landed (zero DB / network / wall clock in pure paths):
//! - `traits` — injected Clock/Id/Rng/Logger/Alerts/Events/Repos/Collector/Trader/ChainRpc/...
//! - `factor_adapter` — unique FA `FactorMap` → strategy `FactorResults` adapter
//! - `config` — `_applyWsConfig` defaults, ws shallow merge, platform & experiment-config parsers
//! - `abstract::*` — strategy_pack (Gate 0), gate_orchestrator, premise, hard_exit,
//!   sell_gate_wrapper, status; M5 orchestration landed: lifecycle, signals, buy_path,
//!   fp_retry, sell_path, scans, intervals, virtual, recover (virtual restart),
//!   external (watcher wiring / DIV-M4-001 degraded + factory / DIV-M4-002)
//! - `engine::{fourmeme,flap}` — FourMemeWssTradingEngine / FlapWssTradingEngine thin
//!   wrappers (ws section, platform override, collector hooks + M4 Callbacks bridge,
//!   processSignal; Gang intentionally not migrated)
//! - `token_pool`, `entities`, `ledger`, `lock`, `tx_seen`, `latency`, `material_id`
//!
//! - `traders` — ITrader/TraderFactory, BaseTrader, FastLegacyNonceManager,
//!   FourMemeDirectTrader, FlapPortalTrader, PancakeSwapV2Trader, assertMinOut,
//!   gas/receipt/approve/ABI (traders-live §3–§4.7)
//! - `support::{crypto,executors,telegram,event,observation}` (traders-live §4.10)
//! - `abstract::live` / `abstract::live::adapters` — injected live execution traits,
//!   wallet/trader initialization, per-platform trader routing, PCS V2 graduated
//!   routing, `_executeBuyLive`/`_executeSellLive`/`_closeDustPosition`/live record
//!   trade (DIV-M5-LIVE-003)/circuit breakers/sync/reconcile (traders-live §4.8)
//! - `abstract::manual` — manual_trade_requests 2s consumer (traders-live §4.8.9)
//! - `abstract::recover::*` — live holdings restore (`_loadHoldingsLive`)
//!
//! M5-T9 harness/oracle assets: `rust/fixtures/engine/**` (207 fixtures, JS-oracle
//! recorded via `scripts/rust-parity/record-m5-engine-fixtures.cjs`; coverage gate
//! `scripts/rust-parity/check-m5-coverage.cjs` 29/7/119/490 diff=0).
//! Production adapters landed under `abstract::live::adapters::prod` (all still
//! trait-injected so tests stay zero-network/zero-DB): safe `curl -K` 0600 HTTP
//! transport, PostgREST repositories, JSON-RPC `ChainRpc` + PCS V2 price oracle,
//! trader factory bridging `traders::*`, M3 gate services, OS clock/ids/env/fs/
//! lock/Telegram/sinks, plus a pure-Rust secp256k1 legacy-tx signer
//! (`traders::signer` + `prod::signer`; RFC6979/low-S/RLP/EIP-155, no external
//! crypto crate). The M4 production transports (ThreadedWsTransport /
//! CurlRpc / CollectorRuntime) live in `richer-collector` and are wired into
//! the engine via `abstract::collector_bridge` (shared FA, ordered host-event
//! stream) + `prod::external_market` (watcher pump); `ENGINE_COLLECTOR_BRIDGE_
//! UNAVAILABLE` / `WSS_TRANSPORT_UNAVAILABLE` remain only as historical/dry-run
//! placeholders. Known remaining gaps: TickHooks Noop, wait_token_idle
//! immediate, preflight CLI, 50ms polling timing unmeasured on 182.
//! TrendFactors/preBuy whitelist pending OQ-M5-16.

pub const CRATE_NAME: &str = "richer-engine";
pub const MIGRATION_STATUS: &str = "M5-core-in-progress";

pub mod r#abstract;
pub mod config;
pub mod engine;
pub mod entities;
pub mod factor_adapter;
pub mod js_format;
pub mod latency;
pub mod ledger;
pub mod lock;
pub mod material_id;
pub mod support;
pub mod token_pool;
pub mod traders;
pub mod traits;
pub mod tx_seen;
