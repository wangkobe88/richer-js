//! `PortfolioManager` + Calculator + Tracker + IPortfolio
//! (abstract-engine-mechanisms.md §9.2; single implementation owned by
//! `richer-engine`; `richer-backtest` reuses).
//!
//! Quirks kept for parity:
//! - positions map keyed by lowercased address; Map insertion order preserved
//! - `get_token_blockchain` always returns `"bnb"` (N6)
//! - portfolio lacks `availableBalance/totalInvested/totalPnL/totalPnLPercentage`
//! - position lacks `symbol/averagePurchasePrice/pnl/pnlPercentage` (engine
//!   `holding?.averagePurchasePrice` is always undefined → falls back to
//!   `token.buyPrice`)
//! - price stops at `position.currentPrice` (no mark-to-market)
//! - `execute_trade` default fee 0.005; failed trade recorded in-memory then Err

pub mod calculator;
pub mod interface;
pub mod ledgers;
pub mod tracker;

pub use calculator::PortfolioCalculator;
pub use ledgers::{
    buy_card_trade, clamp_sell_to_held, leg_proceeds_usd, sell_card_sizing, update_cum_loss_total,
    CardLedger, CardTrade, RoundLedger, RoundLedgerEntry,
};
pub use tracker::{PortfolioSnapshot, PortfolioTracker};

use indexmap::IndexMap;
use richer_core::decimal::{Decimal, DECIMAL20};
use serde_json::{Map, Value};

use crate::entities::{ordered_map, prop};
use crate::traits::{Clock, IdGenerator};

fn zero() -> Decimal {
    Decimal::zero(DECIMAL20)
}

fn dec_from_f64(x: f64) -> Decimal {
    Decimal::from_f64_with(DECIMAL20, x)
}

#[derive(Debug, Clone, PartialEq)]
pub struct Position {
    pub token_address: String,
    pub token_symbol: String,
    /// N6 quirk: always `"bnb"`.
    pub blockchain: String,
    pub amount: Decimal,
    pub average_price: Decimal,
    pub current_price: Decimal,
    pub value: Decimal,
    pub win_rate: f64,
    pub trades: f64,
    pub last_updated_ms: f64,
    pub total_cost: Option<Decimal>,
    pub total_buy_amount: Option<Decimal>,
    pub total_buy_value: Option<Decimal>,
    pub initial_amount: Option<Decimal>,
    pub initial_value: Option<Decimal>,
    pub pnl: Value,
}

impl Position {
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("tokenAddress".to_string(), Value::String(self.token_address.clone()));
        m.insert("tokenSymbol".to_string(), Value::String(self.token_symbol.clone()));
        m.insert("blockchain".to_string(), Value::String(self.blockchain.clone()));
        m.insert("amount".to_string(), Value::String(self.amount.value_of()));
        m.insert("averagePrice".to_string(), Value::String(self.average_price.value_of()));
        m.insert("currentPrice".to_string(), Value::String(self.current_price.value_of()));
        m.insert("value".to_string(), Value::String(self.value.value_of()));
        m.insert("winRate".to_string(), Value::from(self.win_rate));
        m.insert("trades".to_string(), Value::from(self.trades));
        m.insert("lastUpdated".to_string(), Value::from(self.last_updated_ms));
        if let Some(v) = &self.total_cost {
            m.insert("totalCost".to_string(), Value::String(v.value_of()));
        }
        if let Some(v) = &self.total_buy_amount {
            m.insert("totalBuyAmount".to_string(), Value::String(v.value_of()));
        }
        if let Some(v) = &self.total_buy_value {
            m.insert("totalBuyValue".to_string(), Value::String(v.value_of()));
        }
        if let Some(v) = &self.initial_amount {
            m.insert("initialAmount".to_string(), Value::String(v.value_of()));
        }
        if let Some(v) = &self.initial_value {
            m.insert("initialValue".to_string(), Value::String(v.value_of()));
        }
        m.insert("pnl".to_string(), self.pnl.clone());
        Value::Object(m)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct PmTrade {
    pub id: String,
    pub portfolio_id: String,
    pub token_address: String,
    pub r#type: String,
    pub amount: Decimal,
    pub price: Decimal,
    pub trading_fee: f64,
    pub fee_amount: Decimal,
    pub total_cost: Decimal,
    pub timestamp_ms: f64,
    pub status: String,
    pub error: Option<String>,
}

impl PmTrade {
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("id".to_string(), Value::String(self.id.clone()));
        m.insert("portfolioId".to_string(), Value::String(self.portfolio_id.clone()));
        m.insert("tokenAddress".to_string(), Value::String(self.token_address.clone()));
        m.insert("type".to_string(), Value::String(self.r#type.clone()));
        m.insert("amount".to_string(), Value::String(self.amount.value_of()));
        m.insert("price".to_string(), Value::String(self.price.value_of()));
        m.insert("tradingFee".to_string(), Value::from(self.trading_fee));
        m.insert("feeAmount".to_string(), Value::String(self.fee_amount.value_of()));
        m.insert("totalCost".to_string(), Value::String(self.total_cost.value_of()));
        m.insert("timestamp".to_string(), Value::from(self.timestamp_ms));
        m.insert("status".to_string(), Value::String(self.status.clone()));
        if let Some(e) = &self.error {
            m.insert("error".to_string(), Value::String(e.clone()));
        }
        Value::Object(m)
    }
}

#[derive(Debug, Clone)]
pub struct Portfolio {
    pub id: String,
    pub cash_balance: Decimal,
    pub total_value: Decimal,
    pub positions: IndexMap<String, Position>,
    pub config: Value,
    pub metadata: Value,
    pub trades: Vec<PmTrade>,
    pub stop_loss: Value,
    pub take_profit: Value,
    pub created_at_ms: f64,
    pub last_updated_ms: f64,
    pub status: String,
}

impl Portfolio {
    pub fn to_json(&self) -> Value {
        let mut positions = Map::new();
        for (k, p) in &self.positions {
            positions.insert(k.clone(), p.to_json());
        }
        Value::Object(ordered_map(vec![
            ("id", Value::String(self.id.clone())),
            ("cashBalance", Value::String(self.cash_balance.value_of())),
            ("totalValue", Value::String(self.total_value.value_of())),
            ("positions", Value::Object(positions)),
            ("config", self.config.clone()),
            ("metadata", self.metadata.clone()),
            ("stopLoss", self.stop_loss.clone()),
            ("takeProfit", self.take_profit.clone()),
            ("createdAt", Value::from(self.created_at_ms)),
            ("lastUpdated", Value::from(self.last_updated_ms)),
        ]))
    }
}

#[derive(Debug, Clone)]
pub struct InitialPosition {
    pub token_address: String,
    pub amount: Decimal,
    pub price: Decimal,
    pub pnl: Option<Value>,
}

#[derive(Debug, Clone)]
pub struct ExecuteTradeOutcome {
    pub trade: PmTrade,
    pub portfolio: PortfolioSnapshot,
}

#[derive(Debug, Default)]
pub struct PortfolioManager {
    pub portfolios: IndexMap<String, Portfolio>,
    pub next_portfolio_id: u64,
    pub current_portfolio_id: Option<String>,
    target_tokens: Vec<Value>,
    blockchain: String,
    tracker: PortfolioTracker,
    events: Vec<(String, Value)>,
}

impl PortfolioManager {
    pub fn new() -> Self {
        Self {
            portfolios: IndexMap::new(),
            next_portfolio_id: 1,
            current_portfolio_id: None,
            target_tokens: Vec::new(),
            blockchain: "bsc".to_string(),
            tracker: PortfolioTracker::new(),
            events: Vec::new(),
        }
    }

    pub fn with_options(target_tokens: Vec<Value>, blockchain: &str) -> Self {
        let mut pm = Self::new();
        pm.target_tokens = target_tokens;
        pm.blockchain = blockchain.to_string();
        pm
    }

    pub fn set_target_tokens(&mut self, target_tokens: Vec<Value>) {
        self.target_tokens = target_tokens;
    }

    pub fn events(&self) -> &[(String, Value)] {
        &self.events
    }

    pub fn tracker(&self) -> &PortfolioTracker {
        &self.tracker
    }

    /// `validateConfig(config)`.
    pub fn validate_config(config: &Value) -> Result<(), String> {
        let invalid_first = match config {
            Value::Null => true,
            Value::Bool(b) => !*b,
            Value::Number(n) => n.as_f64().map(|f| f == 0.0 || f.is_nan()).unwrap_or(true),
            Value::String(s) => s.is_empty(),
            Value::Array(_) | Value::Object(_) => false,
        };
        if invalid_first {
            return Err("配置不能为空".to_string());
        }
        // typeof config !== 'object'
        if !(config.is_object() || config.is_array()) {
            return Err("配置不能为空".to_string());
        }
        let bc = prop(config, "blockchain");
        if !bc.map(crate::entities::js_truthy).unwrap_or(false) {
            return Err("必须指定区块链".to_string());
        }
        Ok(())
    }

    pub fn generate_portfolio_id(&mut self, ids: &dyn IdGenerator, now_ms: f64) -> String {
        let n = self.next_portfolio_id;
        self.next_portfolio_id += 1;
        ids.portfolio_id(n, now_ms)
    }

    /// `createPortfolio(initialCash, config)`.
    pub fn create_portfolio(
        &mut self,
        initial_cash: &Decimal,
        config: &Value,
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> Result<String, String> {
        Self::validate_config(config)?;
        let now = clock.now_ms();
        let portfolio_id = self.generate_portfolio_id(ids, now);
        let initial = Decimal::from_decimal_with(DECIMAL20, initial_cash);
        let config_obj = match config {
            Value::Object(m) => m.clone(),
            _ => Map::new(),
        };
        let mut metadata = config_obj.clone();
        metadata.insert("createdAt".to_string(), Value::from(now));
        metadata.insert("updatedAt".to_string(), Value::from(now));
        metadata.insert(
            "initialBalance".to_string(),
            Value::String(initial.value_of()),
        );
        let stop_loss = prop(config, "stopLoss")
            .filter(|v| crate::entities::js_truthy(v))
            .cloned()
            .unwrap_or(Value::from(10));
        let take_profit = prop(config, "takeProfit")
            .filter(|v| crate::entities::js_truthy(v))
            .cloned()
            .unwrap_or(Value::from(50));
        let portfolio = Portfolio {
            id: portfolio_id.clone(),
            cash_balance: initial.clone(),
            total_value: initial.clone(),
            positions: IndexMap::new(),
            config: Value::Object(config_obj),
            metadata: Value::Object(metadata),
            trades: Vec::new(),
            stop_loss,
            take_profit,
            created_at_ms: now,
            last_updated_ms: now,
            status: "active".to_string(),
        };
        self.portfolios.insert(portfolio_id.clone(), portfolio);
        let _ = self.create_snapshot(&portfolio_id, clock);
        if self.current_portfolio_id.is_none() {
            self.current_portfolio_id = Some(portfolio_id.clone());
        }
        self.events.push((
            interface::EVENT_PORTFOLIO_CREATED.to_string(),
            serde_json::json!({
                "portfolioId": portfolio_id,
                "initialCash": initial.value_of(),
                "config": config.clone(),
            }),
        ));
        Ok(portfolio_id)
    }

    /// `setInitialPositions(portfolioId, positions)`.
    pub fn set_initial_positions(
        &mut self,
        portfolio_id: &str,
        positions: &[InitialPosition],
        clock: &dyn Clock,
    ) -> Result<(), String> {
        if !self.portfolios.contains_key(portfolio_id) {
            return Err(format!("Portfolio {} not found", portfolio_id));
        }
        if positions.is_empty() {
            return Ok(());
        }
        let now = clock.now_ms();
        let target_snapshot = self.target_tokens.clone();
        let mut updates = Vec::new();
        for pos in positions {
            let normalized = pos.token_address.to_lowercase();
            let token_amount = Decimal::from_decimal_with(DECIMAL20, &pos.amount);
            let token_price = Decimal::from_decimal_with(DECIMAL20, &pos.price);
            let token_value = token_amount.times(&token_price);
            let symbol = Self::token_symbol_from(&target_snapshot, &pos.token_address);
            let position = Position {
                token_address: normalized.clone(),
                token_symbol: symbol,
                blockchain: Self::get_token_blockchain(&pos.token_address),
                amount: token_amount.clone(),
                average_price: token_price.clone(),
                current_price: token_price,
                value: token_value.clone(),
                win_rate: 0.0,
                trades: 0.0,
                last_updated_ms: now,
                total_cost: Some(token_value.clone()),
                total_buy_amount: Some(token_amount),
                total_buy_value: Some(token_value),
                initial_amount: None,
                initial_value: None,
                pnl: pos.pnl.clone().unwrap_or(Value::Null),
            };
            updates.push((normalized, position));
        }
        if let Some(pf) = self.portfolios.get_mut(portfolio_id) {
            for (k, v) in updates {
                pf.positions.insert(k, v);
            }
        }
        self.update_positions_value(portfolio_id, None);
        Ok(())
    }

    /// `updatePositionsValue(portfolioId, priceData)`.
    pub fn update_positions_value(
        &mut self,
        portfolio_id: &str,
        price_data: Option<&IndexMap<String, Decimal>>,
    ) {
        let pf = match self.portfolios.get_mut(portfolio_id) {
            Some(p) => p,
            None => return,
        };
        let mut total_value = pf.cash_balance.clone();
        for (address, position) in pf.positions.iter_mut() {
            let mut current_price = position.current_price.clone();
            if let Some(pd) = price_data {
                if let Some(p) = pd.get(address).or_else(|| pd.get(&address.to_lowercase())) {
                    current_price = p.clone();
                    position.current_price = current_price.clone();
                }
            }
            let current_value = position.amount.times(&current_price);
            position.value = current_value.clone();
            total_value = total_value.plus(&current_value);
        }
        pf.total_value = total_value;
    }

    pub fn create_snapshot(
        &mut self,
        portfolio_id: &str,
        clock: &dyn Clock,
    ) -> Result<PortfolioSnapshot, String> {
        let pf = match self.portfolios.get(portfolio_id) {
            Some(p) => p,
            None => return Err(format!("投资组合不存在: {}", portfolio_id)),
        };
        let mut positions: IndexMap<String, (Decimal, Decimal)> = IndexMap::new();
        for (k, p) in &pf.positions {
            positions.insert(k.clone(), (p.amount.clone(), p.current_price.clone()));
        }
        let snap = self.tracker.create_snapshot(
            portfolio_id,
            &positions,
            &pf.cash_balance,
            &pf.total_value,
            &pf.metadata,
            clock,
        );
        Ok(snap)
    }

    pub fn get_snapshot(
        &mut self,
        portfolio_id: &str,
        clock: &dyn Clock,
    ) -> Result<PortfolioSnapshot, String> {
        self.update_positions_value(portfolio_id, None);
        self.create_snapshot(portfolio_id, clock)
    }

    pub fn get_portfolio(&self, portfolio_id: &str) -> Option<&Portfolio> {
        self.portfolios.get(portfolio_id)
    }

    pub fn get_current_portfolio(&self) -> Option<&Portfolio> {
        let id = self.current_portfolio_id.as_ref()?;
        self.portfolios.get(id)
    }

    pub fn set_current_portfolio(&mut self, portfolio_id: &str) -> bool {
        if self.portfolios.contains_key(portfolio_id) {
            self.current_portfolio_id = Some(portfolio_id.to_string());
            true
        } else {
            false
        }
    }

    /// `getTokenSymbol(tokenAddress)`.
    pub fn token_symbol_from(target_tokens: &[Value], token_address: &str) -> String {
        let normalized_input = token_address.to_lowercase();
        for t in target_tokens {
            let addr = match prop(t, "address").and_then(|v| v.as_str()) {
                Some(a) => a,
                None => continue,
            };
            if addr.to_lowercase() == normalized_input {
                if let Some(sym) = prop(t, "symbol").filter(|v| crate::entities::js_truthy(v)) {
                    return crate::entities::js_to_string(sym);
                }
            }
        }
        let prefix: String = token_address.chars().take(8).collect();
        format!("{}...", prefix)
    }

    /// N6 quirk: always `"bnb"` regardless of address prefix.
    pub fn get_token_blockchain(_token_address: &str) -> String {
        "bnb".to_string()
    }

    /// `executeTrade(portfolioId, tokenAddress, type, amount, price, tradingFee=0.005)`.
    /// Errors use the exact JS message strings; a failed trade is recorded in
    /// `portfolio.trades` with `status:'failed', error` and the `tradeFailed`
    /// event emitted before returning `Err`.
    #[allow(clippy::too_many_arguments)]
    pub fn execute_trade(
        &mut self,
        portfolio_id: &str,
        token_address: &str,
        trade_type: &str,
        amount: &Decimal,
        price: &Decimal,
        trading_fee: Option<f64>,
        clock: &dyn Clock,
        ids: &dyn IdGenerator,
    ) -> Result<ExecuteTradeOutcome, String> {
        if !self.portfolios.contains_key(portfolio_id) {
            return Err(format!("Portfolio {} not found", portfolio_id));
        }
        let fee = trading_fee.unwrap_or(0.005);
        let normalized = token_address.to_lowercase();
        let trade_amount = Decimal::from_decimal_with(DECIMAL20, amount);
        let trade_price = Decimal::from_decimal_with(DECIMAL20, price);
        let trade_value = trade_amount.times(&trade_price);
        let fee_amount = trade_value.times(&dec_from_f64(fee));
        let total_cost = if trade_type == "buy" {
            trade_value.plus(&fee_amount)
        } else {
            trade_value.minus(&fee_amount)
        };
        let now = clock.now_ms();
        let mut trade = PmTrade {
            id: ids.trade_id(now),
            portfolio_id: portfolio_id.to_string(),
            token_address: normalized.clone(),
            r#type: trade_type.to_string(),
            amount: trade_amount.clone(),
            price: trade_price.clone(),
            trading_fee: fee,
            fee_amount,
            total_cost: total_cost.clone(),
            timestamp_ms: now,
            status: "executed".to_string(),
            error: None,
        };
        let outcome = (|| -> Result<(), String> {
            let target_snapshot = self.target_tokens.clone();
            let pf = match self.portfolios.get_mut(portfolio_id) {
                Some(p) => p,
                None => return Err(format!("Portfolio {} not found", portfolio_id)),
            };
            if trade_type == "buy" {
                if pf.cash_balance.lt(&total_cost) {
                    return Err(format!(
                        "Insufficient cash balance. Required: {}, Available: {}",
                        total_cost.value_of(),
                        pf.cash_balance.value_of()
                    ));
                }
                pf.cash_balance = pf.cash_balance.minus(&total_cost);
                if let Some(existing) = pf.positions.get_mut(&normalized) {
                    let total_amount = existing.amount.plus(&trade_amount);
                    let total_cost_prev = existing
                        .amount
                        .times(&existing.average_price)
                        .plus(&trade_value);
                    let new_average_price = total_cost_prev.div(&total_amount);
                    existing.amount = total_amount;
                    existing.average_price = new_average_price;
                    existing.current_price = trade_price.clone();
                    existing.last_updated_ms = now;
                    existing.total_buy_value = Some(match &existing.total_buy_value {
                        Some(v) => v.plus(&trade_value),
                        None => trade_value.clone(),
                    });
                    existing.total_buy_amount = Some(match &existing.total_buy_amount {
                        Some(v) => v.plus(&trade_amount),
                        None => trade_amount.clone(),
                    });
                } else {
                    let symbol = Self::token_symbol_from(&target_snapshot, &normalized);
                    pf.positions.insert(
                        normalized.clone(),
                        Position {
                            token_address: normalized.clone(),
                            token_symbol: symbol,
                            blockchain: Self::get_token_blockchain(&normalized),
                            amount: trade_amount.clone(),
                            average_price: trade_price.clone(),
                            current_price: trade_price.clone(),
                            value: trade_value.clone(),
                            win_rate: 0.0,
                            trades: 1.0,
                            last_updated_ms: now,
                            total_cost: None,
                            total_buy_amount: Some(trade_amount.clone()),
                            total_buy_value: Some(trade_value.clone()),
                            initial_amount: Some(zero()),
                            initial_value: Some(zero()),
                            pnl: Value::Null,
                        },
                    );
                }
            } else {
                let current_amount = pf
                    .positions
                    .get(&normalized)
                    .map(|p| p.amount.clone())
                    .unwrap_or_else(zero);
                if current_amount.lt(&trade_amount) {
                    return Err(format!(
                        "Insufficient token balance. Required: {}, Available: {}",
                        trade_amount.value_of(),
                        current_amount.value_of()
                    ));
                }
                pf.cash_balance = pf.cash_balance.plus(&total_cost);
                let remaining = current_amount.minus(&trade_amount);
                if remaining.eq(&zero()) {
                    pf.positions.shift_remove(&normalized);
                } else if let Some(pos) = pf.positions.get_mut(&normalized) {
                    pos.amount = remaining;
                    pos.trades += 1.0;
                    pos.last_updated_ms = now;
                }
            }
            Ok(())
        })();

        if let Err(err) = outcome {
            trade.status = "failed".to_string();
            trade.error = Some(err.clone());
            if let Some(pf) = self.portfolios.get_mut(portfolio_id) {
                pf.trades.push(trade.clone());
            }
            self.events.push((
                interface::EVENT_TRADE_FAILED.to_string(),
                serde_json::json!({
                    "portfolioId": portfolio_id,
                    "trade": trade.to_json(),
                    "error": err,
                }),
            ));
            return Err(err);
        }

        self.update_positions_value(portfolio_id, None);
        if let Some(pf) = self.portfolios.get_mut(portfolio_id) {
            pf.trades.push(trade.clone());
        }
        let snap = self.create_snapshot(portfolio_id, clock)?;
        self.events.push((
            interface::EVENT_TRADE_EXECUTED.to_string(),
            serde_json::json!({
                "portfolioId": portfolio_id,
                "trade": trade.to_json(),
                "portfolio": snap.to_json(),
            }),
        ));
        Ok(ExecuteTradeOutcome {
            trade,
            portfolio: snap,
        })
    }
}
