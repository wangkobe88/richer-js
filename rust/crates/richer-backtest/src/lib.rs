//! richer-backtest — M2 pure modules: TickCache codec/store/state/sidecars,
//! BacktestWriteBuffer, ExperimentStatsService / round attribution / hourly
//! pure functions, and backtest-parallel-plan scheduling.
//!
//! See `docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md`
//! (v2, authoritative). Zero DB / zero network bindings: all I/O is injected via
//! traits and temporary directories in tests.

pub mod gzip;
pub mod js_json;
pub mod logging;
pub mod parallel_plan;
pub mod runtime;
pub mod sha;
pub mod stats;
pub mod tick_cache;
pub mod tick_source;
pub mod time_iso;
pub mod write_buffer;

pub const CRATE_NAME: &str = "richer-backtest";
pub const MIGRATION_STATUS: &str = "M2-batch1";
