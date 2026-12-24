//! `IPortfolio` contract types (`src/portfolio/interfaces/IPortfolio.js`).
//!
//! Event names: `portfolio_created`, `tradeExecuted`, `tradeFailed`,
//! `snapshot_created`, `value_changed` (plus management events
//! `portfolio_deleted`, `portfolio_archived`, `portfolio_duplicated`,
//! `portfolio_imported`, `portfolios_restored`, `snapshot_deleted`,
//! `position_updated`).

pub const EVENT_PORTFOLIO_CREATED: &str = "portfolio_created";
pub const EVENT_TRADE_EXECUTED: &str = "tradeExecuted";
pub const EVENT_TRADE_FAILED: &str = "tradeFailed";
pub const EVENT_SNAPSHOT_CREATED: &str = "snapshot_created";
pub const EVENT_VALUE_CHANGED: &str = "value_changed";
pub const EVENT_SNAPSHOT_DELETED: &str = "snapshot_deleted";
pub const EVENT_PORTFOLIO_DELETED: &str = "portfolio_deleted";
pub const EVENT_PORTFOLIO_ARCHIVED: &str = "portfolio_archived";
pub const EVENT_PORTFOLIO_DUPLICATED: &str = "portfolio_duplicated";
pub const EVENT_PORTFOLIO_IMPORTED: &str = "portfolio_imported";
pub const EVENT_PORTFOLIOS_RESTORED: &str = "portfolios_restored";
pub const EVENT_POSITION_UPDATED: &str = "position_updated";

/// Full `IPortfolioManager` surface (JS async methods → synchronous Rust;
/// time/ids are injected explicitly for deterministic tests).
pub trait IPortfolioManager {
    fn create_portfolio(
        &mut self,
        initial_cash: &richer_core::decimal::Decimal,
        config: &serde_json::Value,
        ids: &dyn crate::traits::IdGenerator,
        clock: &dyn crate::traits::Clock,
    ) -> Result<String, String>;

    fn set_initial_positions(
        &mut self,
        portfolio_id: &str,
        initial_positions: &[crate::ledger::InitialPosition],
        clock: &dyn crate::traits::Clock,
    ) -> Result<(), String>;

    fn get_snapshot(
        &mut self,
        portfolio_id: &str,
        ids: &dyn crate::traits::IdGenerator,
        clock: &dyn crate::traits::Clock,
    ) -> Option<crate::ledger::PortfolioSnapshot>;

    fn update_position(
        &mut self,
        portfolio_id: &str,
        token_address: &str,
        amount: &richer_core::decimal::Decimal,
        price: &richer_core::decimal::Decimal,
        r#type: &str,
        ids: &dyn crate::traits::IdGenerator,
        clock: &dyn crate::traits::Clock,
    ) -> Result<(), String>;

    fn get_positions(&mut self, portfolio_id: &str) -> indexmap::IndexMap<String, crate::ledger::Position>;

    fn get_asset_allocation(&mut self, portfolio_id: &str) -> Vec<serde_json::Value>;

    fn calculate_portfolio_value(&mut self, portfolio_id: &str) -> richer_core::decimal::Decimal;

    fn get_performance_metrics(
        &mut self,
        portfolio_id: &str,
        timeframe: Option<&str>,
        clock: &dyn crate::traits::Clock,
    ) -> serde_json::Value;

    fn get_risk_metrics(
        &mut self,
        portfolio_id: &str,
        clock: &dyn crate::traits::Clock,
    ) -> serde_json::Value;

    fn analyze_rebalance_needs(&mut self, portfolio_id: &str) -> Vec<serde_json::Value>;

    fn execute_rebalance(
        &mut self,
        portfolio_id: &str,
        recommendations: &[serde_json::Value],
        ids: &dyn crate::traits::IdGenerator,
        clock: &dyn crate::traits::Clock,
    ) -> Vec<String>;

    fn record_trade(&mut self, trade: crate::ledger::PmTrade, clock: &dyn crate::traits::Clock);

    fn get_trade_history(
        &self,
        portfolio_id: &str,
        limit: Option<i64>,
        from: Option<f64>,
        to: Option<f64>,
    ) -> Vec<crate::ledger::PmTrade>;

    fn get_portfolio_stats(
        &mut self,
        portfolio_id: &str,
        clock: &dyn crate::traits::Clock,
    ) -> Option<serde_json::Value>;

    fn set_stop_loss(&mut self, portfolio_id: &str, stop_loss: serde_json::Value, clock: &dyn crate::traits::Clock);
    fn set_take_profit(&mut self, portfolio_id: &str, take_profit: serde_json::Value, clock: &dyn crate::traits::Clock);
    fn check_risk_limits(&mut self, portfolio_id: &str, clock: &dyn crate::traits::Clock) -> serde_json::Value;

    fn generate_report(
        &mut self,
        portfolio_id: &str,
        timeframe: Option<&str>,
        clock: &dyn crate::traits::Clock,
    ) -> Result<serde_json::Value, String>;

    fn get_portfolio(&self, portfolio_id: &str) -> Option<&crate::ledger::Portfolio>;
    fn get_current_portfolio(&self) -> Option<&crate::ledger::Portfolio>;
    fn set_current_portfolio(&mut self, portfolio_id: &str) -> Result<(), String>;
    fn get_portfolios(&mut self) -> Vec<serde_json::Value>;
    fn delete_portfolio(&mut self, portfolio_id: &str, now_ms: f64) -> bool;
    fn archive_portfolio(&mut self, portfolio_id: &str, clock: &dyn crate::traits::Clock) -> bool;

    fn duplicate_portfolio(
        &mut self,
        portfolio_id: &str,
        new_config: Option<&serde_json::Value>,
        ids: &dyn crate::traits::IdGenerator,
        clock: &dyn crate::traits::Clock,
    ) -> Result<String, String>;

    fn export_portfolio(&mut self, portfolio_id: &str, clock: &dyn crate::traits::Clock) -> Result<String, String>;

    fn import_portfolio(
        &mut self,
        data: &str,
        ids: &dyn crate::traits::IdGenerator,
        clock: &dyn crate::traits::Clock,
    ) -> Result<String, String>;

    fn backup(&mut self, clock: &dyn crate::traits::Clock) -> String;

    fn restore(
        &mut self,
        backup: &str,
        ids: &dyn crate::traits::IdGenerator,
        clock: &dyn crate::traits::Clock,
    ) -> Result<u64, String>;

    fn cleanup(&mut self, retention_days: f64, now_ms: f64) -> usize;
    fn get_snapshots_in_timeframe(
        &self,
        portfolio_id: &str,
        days: f64,
        now_ms: f64,
    ) -> Vec<crate::ledger::PortfolioSnapshot>;
    fn calculate_timeframe_change(&self, portfolio_id: &str, days: f64, now_ms: f64) -> richer_core::decimal::Decimal;
    fn generate_recommendations(&mut self, portfolio_id: &str, clock: &dyn crate::traits::Clock) -> Vec<serde_json::Value>;
}
