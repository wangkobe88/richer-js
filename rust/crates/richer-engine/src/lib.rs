//! richer-engine — M5 trading engine core mechanisms
//! (`docs/rust-migration/specs/richer-engine/abstract-engine-mechanisms.md` r5).
//!
//! Currently landed (zero DB / network / wall clock in pure paths):
//! - `traits` — injected Clock/Id/Rng/Logger/Alerts/Events/Repos/Collector/Trader/ChainRpc/...
//! - `factor_adapter` — unique FA `FactorMap` → strategy `FactorResults` adapter
//! - `config` — `_applyWsConfig` defaults, ws shallow merge, platform & experiment-config parsers
//! - `abstract::*` — strategy_pack (Gate 0), gate_orchestrator, premise, hard_exit,
//!   sell_gate_wrapper, status
//! - `token_pool`, `entities`, `ledger`, `lock`, `tx_seen`, `latency`, `material_id`
//!
//! - `traders` — ITrader/TraderFactory, BaseTrader, FastLegacyNonceManager,
//!   FourMemeDirectTrader, FlapPortalTrader, PancakeSwapV2Trader, assertMinOut,
//!   gas/receipt/approve/ABI (traders-live §3–§4.7)
//! - `support::{crypto,executors,telegram,event,observation}` (traders-live §4.10)
//! - `abstract::live::adapters` — injected live execution traits (O-15)
//!
//! Not yet landed (later M5 slices): engine lifecycle / buy_path / sell_path / signals
//! orchestration, scans/recovery/manual/live/external wiring.
//! Production adapters (tokio/reqwest/alloy/fs/DB) are intentionally outside this crate's
//! pure logic (O-15).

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
