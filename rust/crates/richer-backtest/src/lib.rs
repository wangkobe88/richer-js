//! richer-backtest — M2 pure modules: TickCache codec/store/state/sidecars,
//! BacktestWriteBuffer (+ disabled paths), ExperimentStatsService / round
//! attribution / hourly pure+orchestration, backtest-parallel-plan scheduling
//! and runner result parsing, engine tick-load seam.
//!
//! See `docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md`
//! (v2.1, authoritative). Zero DB / zero network bindings: all I/O is injected
//! via traits and temporary directories in tests.

pub mod backtest_exec;
pub mod backtest_runtime;
pub mod backtest_io;
pub mod config;
pub mod coverage;
pub mod data_sources;
pub mod determinism;
pub mod engine;
pub mod engine_load;
pub mod flap_precompute;
pub mod gate0;
pub mod gzip;
pub mod init;
pub mod js_json;
pub mod logging;
pub mod parallel_plan;
pub mod prebuy;
pub mod prod;
pub mod pure;
pub mod replay;
pub mod runtime;
pub mod sha;
pub mod stats;
pub mod task_result;
pub mod tick_cache;
pub mod tick_source;
pub mod time_iso;
pub mod write_buffer;
pub mod write_disabled;

pub const CRATE_NAME: &str = "richer-backtest";
pub const MIGRATION_STATUS: &str = "M2-batch2";
