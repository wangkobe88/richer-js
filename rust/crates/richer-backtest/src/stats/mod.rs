//! Official statistics / round attribution / hourly pure functions (ST1–ST3, HR1).

pub mod compare;
pub mod hourly_pure;
pub mod hourly_service;
pub mod pnl_fifo;
pub mod round_attribution;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatsError(pub String);

impl StatsError {
    pub fn new(msg: impl Into<String>) -> Self {
        StatsError(msg.into())
    }
}

impl std::fmt::Display for StatsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for StatsError {}
