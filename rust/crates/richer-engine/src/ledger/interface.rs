//! `IPortfolio` contract types (`src/portfolio/interfaces/IPortfolio.js`).
//!
//! Event names: `portfolio_created`, `tradeExecuted`, `tradeFailed`,
//! `snapshot_created`, `value_changed`.

pub const EVENT_PORTFOLIO_CREATED: &str = "portfolio_created";
pub const EVENT_TRADE_EXECUTED: &str = "tradeExecuted";
pub const EVENT_TRADE_FAILED: &str = "tradeFailed";
pub const EVENT_SNAPSHOT_CREATED: &str = "snapshot_created";
pub const EVENT_VALUE_CHANGED: &str = "value_changed";

/// Portfolio manager surface consumed by the engine (implemented by
/// `PortfolioManager`; `PortfolioManagerTrait` is kept simple for fakes).
pub trait IPortfolioManager {
    fn create_portfolio(
        &mut self,
        initial_cash: &richer_core::decimal::Decimal,
        config: &serde_json::Value,
    ) -> Result<String, String>;

    fn get_portfolio(&self, portfolio_id: &str) -> Option<&crate::ledger::Portfolio>;

    fn get_current_portfolio(&self) -> Option<&crate::ledger::Portfolio>;
}
