//! R2–R5 backtest runner: result parsing/protocol, gates, process orchestration
//! and `ENGINE` dispatch (tick-cache-writebuffer-stats.md §5).

pub mod adapters;
pub mod dispatch;
pub mod driver;
pub mod gate;
pub mod json_compat;
pub mod result;
pub mod serial;
pub mod traits;
