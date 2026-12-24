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
pub use interface::IPortfolioManager;
pub use ledgers::{
    buy_card_trade, clamp_sell_to_held, clamp_sell_to_held_load_holdings, leg_proceeds_usd, sell_card_sizing, update_cum_loss_total,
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
            ("trades", Value::Array(self.trades.iter().map(|t| t.to_json()).collect())),
            ("stopLoss", self.stop_loss.clone()),
            ("takeProfit", self.take_profit.clone()),
            ("createdAt", Value::from(self.created_at_ms)),
            ("lastUpdated", Value::from(self.last_updated_ms)),
            ("status", Value::String(self.status.clone())),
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
    calculator: PortfolioCalculator,
    tracker: PortfolioTracker,
    events: Vec<(String, Value)>,
    seen_tracker_events: usize,
}

impl PortfolioManager {
    pub fn new() -> Self {
        Self {
            portfolios: IndexMap::new(),
            next_portfolio_id: 1,
            current_portfolio_id: None,
            target_tokens: Vec::new(),
            blockchain: "bsc".to_string(),
            calculator: PortfolioCalculator::new(),
            tracker: PortfolioTracker::for_portfolio_manager(),
            events: Vec::new(),
            seen_tracker_events: 0,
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

    pub fn calculator(&self) -> &PortfolioCalculator {
        &self.calculator
    }

    /// Forward new `PortfolioTracker` events (`snapshot_created`,
    /// `value_changed`, ...) to the PortfolioManager event log — mirrors the
    /// constructor listener forwarding in JS.
    fn forward_tracker_events(&mut self) {
        let tracker_events = self.tracker.events();
        if tracker_events.len() > self.seen_tracker_events {
            for ev in &tracker_events[self.seen_tracker_events..] {
                self.events.push(ev.clone());
            }
            self.seen_tracker_events = tracker_events.len();
        }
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
        let _ = self.create_snapshot(&portfolio_id, ids, clock);
        self.forward_tracker_events();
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
                pnl: pos
                    .pnl
                    .clone()
                    .filter(crate::entities::js_truthy)
                    .unwrap_or(Value::Null),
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
                // JS `if (priceData && priceData[address])` — falsy values
                // (0 / NaN) do not overwrite the position price.
                if let Some(p) = pd.get(address) {
                    if p.is_finite() && !p.is_zero() {
                        current_price = p.clone();
                        position.current_price = current_price.clone();
                    }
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
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> Result<PortfolioSnapshot, String> {
        let (positions, cash_balance, metadata) = match self.portfolios.get(portfolio_id) {
            Some(p) => (p.positions.clone(), p.cash_balance.clone(), p.metadata.clone()),
            None => return Err(format!("投资组合不存在: {}", portfolio_id)),
        };
        let snap = self.tracker.create_snapshot(
            portfolio_id,
            &positions,
            &cash_balance,
            &metadata,
            clock,
            ids,
        );
        self.forward_tracker_events();
        // JS createSnapshot reads portfolio.totalValue? Tracker recalculates
        // total value; PM keeps its own total_value in sync via updatePositionsValue.
        if let Some(pf) = self.portfolios.get_mut(portfolio_id) {
            pf.total_value = snap.total_value.clone();
        }
        Ok(snap)
    }

    /// `getSnapshot(portfolioId)`: missing portfolio returns `None`.
    pub fn get_snapshot(
        &mut self,
        portfolio_id: &str,
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> Option<PortfolioSnapshot> {
        if !self.portfolios.contains_key(portfolio_id) {
            return None;
        }
        self.update_positions_value(portfolio_id, None);
        self.create_snapshot(portfolio_id, ids, clock).ok()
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

    /// `recordTrade(trade)` — push to portfolio.trades with `timestamp ||
    /// Date.now()` and update `lastUpdated`.
    pub fn record_trade(&mut self, mut trade: PmTrade, clock: &dyn Clock) {
        let now = clock.now_ms();
        let fallback_ts = if trade.timestamp_ms == 0.0 || trade.timestamp_ms.is_nan() {
            now
        } else {
            trade.timestamp_ms
        };
        trade.timestamp_ms = fallback_ts;
        if let Some(pf) = self.portfolios.get_mut(&trade.portfolio_id) {
            pf.trades.push(trade);
            pf.last_updated_ms = now;
        }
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
            self.record_trade(trade.clone(), clock);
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
        self.record_trade(trade.clone(), clock);
        // JS: `emit('tradeExecuted', {..., portfolio: await this.getSnapshot(id)})`
        // then `return {..., portfolio: await this.getSnapshot(id)}` — two
        // independent `getSnapshot()` calls → two snapshots (each with
        // snapshot_created/value_changed forwarded).
        let event_snapshot = match self.get_snapshot(portfolio_id, ids, clock) {
            Some(s) => s,
            None => return Err(format!("Portfolio {} not found", portfolio_id)),
        };
        self.events.push((
            interface::EVENT_TRADE_EXECUTED.to_string(),
            serde_json::json!({
                "portfolioId": portfolio_id,
                "trade": trade.to_json(),
                "portfolio": event_snapshot.to_json(),
            }),
        ));
        let result_snapshot = match self.get_snapshot(portfolio_id, ids, clock) {
            Some(s) => s,
            None => return Err(format!("Portfolio {} not found", portfolio_id)),
        };
        Ok(ExecuteTradeOutcome {
            trade,
            portfolio: result_snapshot,
        })
    }

    // ───────────────────── B5 full PortfolioManager surface ─────────────────────

    /// `updatePosition(portfolioId, tokenAddress, amount, price, type)` —
    /// legacy 0.1% fee path (distinct from executeTrade's 0.5%).
    #[allow(clippy::too_many_arguments)]
    pub fn update_position(
        &mut self,
        portfolio_id: &str,
        token_address: &str,
        amount: &Decimal,
        price: &Decimal,
        trade_type: &str,
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> Result<(), String> {
        if !self.portfolios.contains_key(portfolio_id) {
            return Err(format!("投资组合不存在: {}", portfolio_id));
        }
        let now = clock.now_ms();
        let normalized = token_address.to_lowercase();
        let trade_amount = Decimal::from_decimal_with(DECIMAL20, amount);
        let trade_price = Decimal::from_decimal_with(DECIMAL20, price);
        let trade_value = trade_amount.times(&trade_price);
        let fee_rate = Decimal::from_f64_with(DECIMAL20, 0.001);
        let fee = trade_value.times(&fee_rate);
        let target_snapshot = self.target_tokens.clone();
        match trade_type {
            "buy" => {
                let pf = match self.portfolios.get_mut(portfolio_id) {
                    Some(p) => p,
                    None => return Err(format!("投资组合不存在: {}", portfolio_id)),
                };
                if pf.cash_balance.lt(&trade_value.plus(&fee)) {
                    return Err("现金余额不足".to_string());
                }
                pf.cash_balance = pf.cash_balance.minus(&trade_value.plus(&fee));
                if let Some(existing) = pf.positions.get_mut(&normalized) {
                    let total_amount = existing.amount.plus(&trade_amount);
                    let total_cost = existing
                        .amount
                        .times(&existing.average_price)
                        .plus(&trade_value);
                    let new_avg = total_cost.div(&total_amount);
                    existing.amount = total_amount;
                    existing.average_price = new_avg;
                    existing.last_updated_ms = now;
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
                            total_buy_amount: None,
                            total_buy_value: None,
                            initial_amount: None,
                            initial_value: None,
                            pnl: Value::Null,
                        },
                    );
                }
            }
            "hold" => {
                let pf = match self.portfolios.get_mut(portfolio_id) {
                    Some(p) => p,
                    None => return Err(format!("投资组合不存在: {}", portfolio_id)),
                };
                if let Some(existing) = pf.positions.get_mut(&normalized) {
                    existing.amount = trade_amount.clone();
                    existing.average_price = trade_price.clone();
                    existing.current_price = trade_price.clone();
                    existing.value = trade_value.clone();
                    existing.last_updated_ms = now;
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
                            trades: 0.0,
                            last_updated_ms: now,
                            total_cost: None,
                            total_buy_amount: Some(zero()),
                            total_buy_value: Some(zero()),
                            initial_amount: Some(trade_amount.clone()),
                            initial_value: Some(trade_value.clone()),
                            pnl: Value::Null,
                        },
                    );
                }
            }
            "sell" => {
                let pf = match self.portfolios.get_mut(portfolio_id) {
                    Some(p) => p,
                    None => return Err(format!("投资组合不存在: {}", portfolio_id)),
                };
                let insufficient = match pf.positions.get(&normalized) {
                    Some(p) => p.amount.lt(&trade_amount),
                    None => true,
                };
                if insufficient {
                    return Err("持仓数量不足".to_string());
                }
                pf.cash_balance = pf.cash_balance.plus(&trade_value.minus(&fee));
                let remaining = pf
                    .positions
                    .get(&normalized)
                    .map(|p| p.amount.minus(&trade_amount))
                    .unwrap_or_else(zero);
                if remaining.eq(&zero()) {
                    pf.positions.shift_remove(&normalized);
                } else if let Some(pos) = pf.positions.get_mut(&normalized) {
                    pos.amount = remaining;
                    pos.trades += 1.0;
                    pos.last_updated_ms = now;
                }
            }
            _ => {}
        }
        if let Some(pf) = self.portfolios.get_mut(portfolio_id) {
            pf.last_updated_ms = now;
        }
        let trade_id = ids.engine_id("trade", now);
        let trade_value_for_meta = trade_value.clone();
        let _ = self.create_snapshot(portfolio_id, ids, clock);
        let symbol = Self::token_symbol_from(&target_snapshot, token_address);
        let trade = serde_json::json!({
            "id": trade_id,
            "timestamp": now,
            "tokenAddress": normalized,
            "tokenSymbol": symbol,
            "blockchain": Self::get_token_blockchain(token_address),
            "type": trade_type,
            "amount": trade_amount.value_of(),
            "price": trade_price.value_of(),
            "value": trade_value_for_meta.value_of(),
            "fee": fee.value_of(),
            "slippage": "0",
            "metadata": {"portfolioId": portfolio_id},
        });
        self.events.push((
            interface::EVENT_POSITION_UPDATED.to_string(),
            serde_json::json!({
                "portfolioId": portfolio_id,
                "tokenAddress": normalized,
                "type": trade_type,
                "amount": trade_amount.value_of(),
                "price": trade_price.value_of(),
                "trade": trade,
            }),
        ));
        Ok(())
    }

    pub fn get_positions(&mut self, portfolio_id: &str) -> IndexMap<String, Position> {
        if !self.portfolios.contains_key(portfolio_id) {
            return IndexMap::new();
        }
        self.update_positions_value(portfolio_id, None);
        self.portfolios
            .get(portfolio_id)
            .map(|p| p.positions.clone())
            .unwrap_or_default()
    }

    pub fn get_asset_allocation(&mut self, portfolio_id: &str) -> Vec<Value> {
        if !self.portfolios.contains_key(portfolio_id) {
            return Vec::new();
        }
        self.update_positions_value(portfolio_id, None);
        let (positions, total, target) = {
            let pf = match self.portfolios.get(portfolio_id) {
                Some(p) => p,
                None => return Vec::new(),
            };
            let target = prop(&pf.config, "targetAllocation")
                .cloned()
                .unwrap_or_else(|| Value::Object(Map::new()));
            (pf.positions.clone(), pf.total_value.clone(), target)
        };
        self.calculator
            .calculate_asset_allocation(&positions, &total, &target)
    }

    pub fn calculate_portfolio_value(&mut self, portfolio_id: &str) -> Decimal {
        if !self.portfolios.contains_key(portfolio_id) {
            return zero();
        }
        self.update_positions_value(portfolio_id, None);
        self.portfolios
            .get(portfolio_id)
            .map(|p| p.total_value.clone())
            .unwrap_or_else(zero)
    }

    pub fn get_performance_metrics(
        &mut self,
        portfolio_id: &str,
        timeframe: Option<&str>,
        clock: &dyn Clock,
    ) -> Value {
        let trades_json: Vec<Value>;
        let snapshots: Vec<PortfolioSnapshot>;
        match self.portfolios.get(portfolio_id) {
            Some(pf) => {
                trades_json = pf.trades.iter().map(|t| t.to_json()).collect();
            }
            None => return self.calculator.get_default_metrics(),
        }
        snapshots = self.tracker.get_snapshots(portfolio_id, None, None, None);
        let tf = timeframe.map(|s| Value::String(s.to_string()));
        self.calculator
            .calculate_performance_metrics(&snapshots, &trades_json, tf.as_ref(), clock.now_ms())
    }

    pub fn get_risk_metrics(&mut self, portfolio_id: &str, clock: &dyn Clock) -> Value {
        if !self.portfolios.contains_key(portfolio_id) {
            return serde_json::json!({
                "valueAtRisk": "0",
                "expectedShortfall": "0",
                "beta": "0",
                "alpha": "0",
                "standardDeviation": "0",
                "correlationMatrix": {},
                "concentrationRisk": "0",
                "positionCount": 0,
                "maxPositionSize": "0",
                "diversificationScore": 0,
            });
        }
        self.update_positions_value(portfolio_id, None);
        let snapshots = self.tracker.get_snapshots(portfolio_id, None, None, None);
        let positions: Vec<Position> = self
            .portfolios
            .get(portfolio_id)
            .map(|p| p.positions.values().cloned().collect())
            .unwrap_or_default();
        let _ = clock;
        self.calculator.calculate_risk_metrics(&positions, &snapshots, &[])
    }

    pub fn analyze_rebalance_needs(&mut self, portfolio_id: &str) -> Vec<Value> {
        if !self.portfolios.contains_key(portfolio_id) {
            return Vec::new();
        }
        let allocation = self.get_asset_allocation(portfolio_id);
        let (total_value, threshold) = {
            let pf = match self.portfolios.get(portfolio_id) {
                Some(p) => p,
                None => return Vec::new(),
            };
            let t = prop(&pf.config, "rebalanceThreshold")
                .filter(|v| crate::entities::js_truthy(v))
                .map(|v| richer_core::js::js_number_parse(v))
                .unwrap_or(5.0);
            (pf.total_value.clone(), t)
        };
        let threshold_dec = Decimal::from_f64_with(DECIMAL20, threshold);
        let mut recommendations = Vec::new();
        for item in &allocation {
            let deviation = crate::ledger::calculator::dec_field(item, "deviation");
            let abs_dev = if deviation.is_negative() {
                zero().minus(&deviation)
            } else {
                deviation.clone()
            };
            if abs_dev.gt(&threshold_dec) {
                let cur_pct = crate::ledger::calculator::dec_field(item, "currentPercentage");
                let target_pct = crate::ledger::calculator::dec_field(item, "targetPercentage");
                let value = crate::ledger::calculator::dec_field(item, "value");
                let suggested_value = total_value
                    .times(&target_pct)
                    .div(&Decimal::from_i64_with(DECIMAL20, 100));
                // JS reads `item.currentPrice || 1`; calculateAssetAllocation
                // does not expose currentPrice → always 1.
                let current_amount = value.clone();
                let target_amount = suggested_value.clone();
                let suggested_amount = target_amount.minus(&current_amount);
                let action = prop(item, "action")
                    .and_then(|v| v.as_str())
                    .unwrap_or("hold")
                    .to_string();
                let token_address = prop(item, "tokenAddress")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let token_symbol = prop(item, "tokenSymbol")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let reason = format!(
                    "当前配置 {}% 与目标配置 {}% 偏差 {}%",
                    cur_pct.to_fixed(2),
                    target_pct.value_of(),
                    abs_dev.to_fixed(2)
                );
                recommendations.push(serde_json::json!({
                    "tokenAddress": token_address,
                    "tokenSymbol": token_symbol,
                    "action": action,
                    "currentPercentage": cur_pct.value_of(),
                    "targetPercentage": target_pct.value_of(),
                    "deviation": deviation.value_of(),
                    "suggestedAmount": suggested_amount.value_of(),
                    "suggestedValue": suggested_value.value_of(),
                    "priority": abs_dev.to_number(),
                    "reason": reason,
                }));
            }
        }
        recommendations.sort_by(|a, b| {
            let pa = prop(a, "priority").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let pb = prop(b, "priority").and_then(|v| v.as_f64()).unwrap_or(0.0);
            pb.partial_cmp(&pa).unwrap_or(std::cmp::Ordering::Equal)
        });
        recommendations
    }

    pub fn execute_rebalance(
        &mut self,
        portfolio_id: &str,
        recommendations: &[Value],
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> Vec<String> {
        let mut trade_ids = Vec::new();
        let now = clock.now_ms();
        for rec in recommendations {
            let suggested_amount = match prop(rec, "suggestedAmount") {
                Some(Value::String(s)) => Decimal::from_str_with(DECIMAL20, s).unwrap_or_else(|_| zero()),
                Some(Value::Number(n)) => Decimal::from_f64_with(DECIMAL20, n.as_f64().unwrap_or(0.0)),
                _ => zero(),
            };
            if suggested_amount.eq(&zero()) {
                continue;
            }
            let trade_id = ids.engine_id("rebalance", now);
            let action = prop(rec, "action").and_then(|v| v.as_str()).unwrap_or("hold").to_string();
            let token_address = prop(rec, "tokenAddress").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let suggested_value = match prop(rec, "suggestedValue") {
                Some(Value::String(s)) => Decimal::from_str_with(DECIMAL20, s).unwrap_or_else(|_| zero()),
                Some(Value::Number(n)) => Decimal::from_f64_with(DECIMAL20, n.as_f64().unwrap_or(0.0)),
                _ => zero(),
            };
            let fee = suggested_value.times(&Decimal::from_f64_with(DECIMAL20, 0.001));
            let amount_abs = if suggested_amount.is_negative() {
                zero().minus(&suggested_amount)
            } else {
                suggested_amount.clone()
            };
            if let Some(pf) = self.portfolios.get_mut(portfolio_id) {
                pf.trades.push(PmTrade {
                    id: trade_id.clone(),
                    portfolio_id: portfolio_id.to_string(),
                    token_address,
                    r#type: action,
                    amount: amount_abs,
                    price: Decimal::from_i64_with(DECIMAL20, 1),
                    trading_fee: 0.001,
                    fee_amount: fee,
                    total_cost: suggested_value,
                    timestamp_ms: now,
                    status: "executed".to_string(),
                    error: None,
                });
            }
            trade_ids.push(trade_id);
        }
        trade_ids
    }

    pub fn get_trade_history(
        &self,
        portfolio_id: &str,
        limit: Option<i64>,
        from: Option<f64>,
        to: Option<f64>,
    ) -> Vec<PmTrade> {
        let pf = match self.portfolios.get(portfolio_id) {
            Some(p) => p,
            None => return Vec::new(),
        };
        let mut trades: Vec<PmTrade> = pf.trades.clone();
        trades.sort_by(|a, b| {
            b.timestamp_ms
                .partial_cmp(&a.timestamp_ms)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        if let Some(f) = from {
            if f != 0.0 && !f.is_nan() {
                trades.retain(|t| t.timestamp_ms >= f);
            }
        }
        if let Some(to_ms) = to {
            if to_ms != 0.0 && !to_ms.is_nan() {
                trades.retain(|t| t.timestamp_ms <= to_ms);
            }
        }
        if let Some(l) = limit {
            if l != 0 {
                if l > 0 {
                    trades.truncate(l as usize);
                } else {
                    let cut = trades.len().saturating_sub((-l) as usize);
                    trades.truncate(cut);
                }
            }
        }
        trades
    }

    pub fn get_portfolio_stats(
        &mut self,
        portfolio_id: &str,
        clock: &dyn Clock,
    ) -> Option<Value> {
        if !self.portfolios.contains_key(portfolio_id) {
            return None;
        }
        self.update_positions_value(portfolio_id, None);
        let (mut positions, total_value) = {
            let pf = match self.portfolios.get(portfolio_id) {
                Some(p) => p,
                None => return None,
            };
            (pf.positions.values().cloned().collect::<Vec<_>>(), pf.total_value.clone())
        };
        positions.sort_by(|a, b| {
            b.value
                .to_number()
                .partial_cmp(&a.value.to_number())
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        let top: Vec<Value> = positions
            .iter()
            .take(10)
            .map(|p| {
                let allocation = if total_value.gt(&zero()) {
                    p.value
                        .div(&total_value)
                        .times(&Decimal::from_i64_with(DECIMAL20, 100))
                        .value_of()
                } else {
                    "0".to_string()
                };
                serde_json::json!({
                    "tokenAddress": p.token_address,
                    "tokenSymbol": p.token_symbol,
                    "value": p.value.value_of(),
                    "allocation": allocation,
                })
            })
            .collect();
        let performance = self.get_performance_metrics(portfolio_id, None, clock);
        let now = clock.now_ms();
        let daily = self.calculate_timeframe_change(portfolio_id, 1.0, now);
        let weekly = self.calculate_timeframe_change(portfolio_id, 7.0, now);
        let monthly = self.calculate_timeframe_change(portfolio_id, 30.0, now);
        let total_return = crate::ledger::calculator::dec_field(&performance, "totalReturn");
        let return_percent = crate::ledger::calculator::dec_field(&performance, "totalReturnPercent");
        Some(serde_json::json!({
            "totalValue": total_value.value_of(),
            "totalReturn": total_return.value_of(),
            "returnPercent": return_percent.value_of(),
            "dailyChange": daily.value_of(),
            "weeklyChange": weekly.value_of(),
            "monthlyChange": monthly.value_of(),
            "positionCount": positions.len(),
            "topPositions": top,
        }))
    }

    pub fn set_stop_loss(&mut self, portfolio_id: &str, stop_loss: Value, clock: &dyn Clock) {
        if let Some(pf) = self.portfolios.get_mut(portfolio_id) {
            pf.stop_loss = stop_loss;
            pf.last_updated_ms = clock.now_ms();
        }
    }

    pub fn set_take_profit(&mut self, portfolio_id: &str, take_profit: Value, clock: &dyn Clock) {
        if let Some(pf) = self.portfolios.get_mut(portfolio_id) {
            pf.take_profit = take_profit;
            pf.last_updated_ms = clock.now_ms();
        }
    }

    pub fn check_risk_limits(&mut self, portfolio_id: &str, clock: &dyn Clock) -> Value {
        if !self.portfolios.contains_key(portfolio_id) {
            return serde_json::json!({"withinLimits": false, "violations": []});
        }
        let (positions, total_value, config) = {
            let pf = match self.portfolios.get(portfolio_id) {
                Some(p) => p,
                None => return serde_json::json!({"withinLimits": false, "violations": []}),
            };
            (pf.positions.clone(), pf.total_value.clone(), pf.config.clone())
        };
        let max_position_size = prop(&config, "maxPositionSize")
            .filter(|v| crate::entities::js_truthy(v))
            .map(richer_core::js::js_number_parse)
            .unwrap_or(20.0);
        let max_position_dec = Decimal::from_f64_with(DECIMAL20, max_position_size);
        let mut violations: Vec<Value> = Vec::new();
        for (_, position) in &positions {
            let allocation = if total_value.gt(&zero()) {
                position
                    .value
                    .div(&total_value)
                    .times(&Decimal::from_i64_with(DECIMAL20, 100))
            } else {
                zero()
            };
            if allocation.gt(&max_position_dec) {
                let severity = if allocation.gt(&max_position_dec.times(&Decimal::from_f64_with(DECIMAL20, 1.5))) {
                    "high"
                } else {
                    "medium"
                };
                let msg = format!(
                    "代币 {} 持仓比例 {}% 超过限制 {}%",
                    position.token_symbol,
                    allocation.to_fixed(2),
                    richer_core::js::js_number_to_string(max_position_size)
                );
                violations.push(serde_json::json!({
                    "type": "position_size",
                    "message": msg,
                    "severity": severity,
                }));
            }
        }
        let performance = self.get_performance_metrics(portfolio_id, None, clock);
        let max_drawdown = crate::ledger::calculator::dec_field(&performance, "maxDrawdown");
        let max_drawdown_limit = prop(&config, "maxDrawdown")
            .filter(|v| crate::entities::js_truthy(v))
            .map(richer_core::js::js_number_parse)
            .unwrap_or(20.0);
        let limit_dec = Decimal::from_f64_with(DECIMAL20, max_drawdown_limit);
        if max_drawdown.gt(&limit_dec) {
            let severity = if max_drawdown.gt(&limit_dec.times(&Decimal::from_f64_with(DECIMAL20, 1.5))) {
                "high"
            } else {
                "medium"
            };
            let msg = format!(
                "最大回撤 {}% 超过限制 {}%",
                max_drawdown.to_fixed(2),
                richer_core::js::js_number_to_string(max_drawdown_limit)
            );
            violations.push(serde_json::json!({
                "type": "drawdown",
                "message": msg,
                "severity": severity,
            }));
        }
        serde_json::json!({
            "withinLimits": violations.is_empty(),
            "violations": violations,
        })
    }

    pub fn generate_report(
        &mut self,
        portfolio_id: &str,
        timeframe: Option<&str>,
        clock: &dyn Clock,
    ) -> Result<Value, String> {
        if !self.portfolios.contains_key(portfolio_id) {
            return Err(format!("投资组合不存在: {}", portfolio_id));
        }
        let stats = self
            .get_portfolio_stats(portfolio_id, clock)
            .unwrap_or_else(|| Value::Object(Map::new()));
        let tf = timeframe.unwrap_or("monthly");
        let performance = self.get_performance_metrics(portfolio_id, Some(tf), clock);
        let risk = self.get_risk_metrics(portfolio_id, clock);
        let (positions_src, total_value) = {
            let pf = match self.portfolios.get(portfolio_id) {
                Some(p) => p,
                None => return Err(format!("投资组合不存在: {}", portfolio_id)),
            };
            (pf.positions.values().cloned().collect::<Vec<_>>(), pf.total_value.clone())
        };
        let positions: Vec<Value> = positions_src
            .iter()
            .map(|p| {
                let allocation = if total_value.gt(&zero()) {
                    p.value
                        .div(&total_value)
                        .times(&Decimal::from_i64_with(DECIMAL20, 100))
                        .value_of()
                } else {
                    "0".to_string()
                };
                let return_percent = if p.average_price.gt(&zero()) {
                    p.current_price
                        .minus(&p.average_price)
                        .div(&p.average_price)
                        .times(&Decimal::from_i64_with(DECIMAL20, 100))
                        .value_of()
                } else {
                    "0".to_string()
                };
                serde_json::json!({
                    "tokenAddress": p.token_address,
                    "tokenSymbol": p.token_symbol,
                    "value": p.value.value_of(),
                    "allocation": allocation,
                    "pnl": Value::Null,
                    "returnPercent": return_percent,
                })
            })
            .collect();
        let recommendations = self.generate_recommendations(portfolio_id, clock);
        let concentration = crate::ledger::calculator::dec_field(&risk, "concentrationRisk");
        let max_pos = crate::ledger::calculator::dec_field(&risk, "maxPositionSize");
        let risk_level = if concentration.gt(&Decimal::from_f64_with(DECIMAL20, 0.5))
            || max_pos.gt(&Decimal::from_f64_with(DECIMAL20, 0.3))
        {
            "high"
        } else if concentration.gt(&Decimal::from_f64_with(DECIMAL20, 0.3))
            || max_pos.gt(&Decimal::from_f64_with(DECIMAL20, 0.2))
        {
            "medium"
        } else {
            "low"
        };
        Ok(serde_json::json!({
            "summary": {
                "portfolioId": portfolio_id,
                "totalValue": prop(&stats, "totalValue").cloned().unwrap_or(Value::Null),
                "totalReturn": prop(&stats, "totalReturn").cloned().unwrap_or(Value::Null),
                "returnPercent": prop(&stats, "returnPercent").cloned().unwrap_or(Value::Null),
                "riskLevel": risk_level,
            },
            "performance": performance,
            "risk": risk,
            "positions": positions,
            "recommendations": recommendations,
        }))
    }

    pub fn set_current_portfolio_checked(&mut self, portfolio_id: &str) -> Result<(), String> {
        if self.portfolios.contains_key(portfolio_id) {
            self.current_portfolio_id = Some(portfolio_id.to_string());
            Ok(())
        } else {
            Err(format!("投资组合不存在: {}", portfolio_id))
        }
    }

    pub fn get_portfolios(&mut self) -> Vec<Value> {
        let ids: Vec<String> = self.portfolios.keys().cloned().collect();
        let mut out = Vec::new();
        for id in ids {
            self.update_positions_value(&id, None);
            let pf = match self.portfolios.get(&id) {
                Some(p) => p,
                None => continue,
            };
            let initial = match prop(&pf.metadata, "initialBalance") {
                Some(Value::String(s)) => Decimal::from_str_with(DECIMAL20, s).unwrap_or_else(|_| zero()),
                Some(Value::Number(n)) => Decimal::from_f64_with(DECIMAL20, n.as_f64().unwrap_or(0.0)),
                _ => zero(),
            };
            let total_return = pf.total_value.minus(&initial);
            out.push(serde_json::json!({
                "id": id,
                "createdAt": pf.created_at_ms,
                "lastUpdated": pf.last_updated_ms,
                "currentValue": pf.total_value.value_of(),
                "totalReturn": total_return.value_of(),
                "status": pf.status,
            }));
        }
        out.sort_by(|a, b| {
            let la = prop(a, "lastUpdated").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let lb = prop(b, "lastUpdated").and_then(|v| v.as_f64()).unwrap_or(0.0);
            lb.partial_cmp(&la).unwrap_or(std::cmp::Ordering::Equal)
        });
        out
    }

    pub fn delete_portfolio(&mut self, portfolio_id: &str, now_ms: f64) -> bool {
        if !self.portfolios.contains_key(portfolio_id) {
            return false;
        }
        let _ = self.tracker.cleanup_snapshots(portfolio_id, 0.0, now_ms);
        self.forward_tracker_events();
        self.portfolios.shift_remove(portfolio_id);
        self.events.push((
            interface::EVENT_PORTFOLIO_DELETED.to_string(),
            serde_json::json!({"portfolioId": portfolio_id}),
        ));
        true
    }

    pub fn archive_portfolio(&mut self, portfolio_id: &str, clock: &dyn Clock) -> bool {
        let now = clock.now_ms();
        match self.portfolios.get_mut(portfolio_id) {
            Some(pf) => {
                pf.status = "archived".to_string();
                pf.last_updated_ms = now;
                self.events.push((
                    interface::EVENT_PORTFOLIO_ARCHIVED.to_string(),
                    serde_json::json!({"portfolioId": portfolio_id}),
                ));
                true
            }
            None => false,
        }
    }

    pub fn duplicate_portfolio(
        &mut self,
        portfolio_id: &str,
        new_config: Option<&Value>,
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> Result<String, String> {
        let (cash, config, total_value, positions) = match self.portfolios.get(portfolio_id) {
            Some(pf) => (
                pf.cash_balance.clone(),
                match new_config {
                    Some(c) => c.clone(),
                    None => pf.config.clone(),
                },
                pf.total_value.clone(),
                pf.positions.clone(),
            ),
            None => return Err(format!("投资组合不存在: {}", portfolio_id)),
        };
        let new_id = self.create_portfolio(&cash, &config, ids, clock)?;
        if total_value.gt(&zero()) {
            if let Some(new_pf) = self.portfolios.get_mut(&new_id) {
                let new_cash = new_pf.cash_balance.clone();
                for (address, position) in &positions {
                    let value_ratio = position.value.div(&total_value);
                    let new_value = new_cash.times(&value_ratio);
                    let new_amount = new_value.div(&position.current_price);
                    let mut np = position.clone();
                    np.amount = new_amount;
                    np.value = new_value;
                    np.trades = 0.0;
                    new_pf.positions.insert(address.clone(), np);
                }
            }
        }
        self.events.push((
            interface::EVENT_PORTFOLIO_DUPLICATED.to_string(),
            serde_json::json!({
                "portfolioId": portfolio_id,
                "newPortfolioId": new_id,
            }),
        ));
        Ok(new_id)
    }

    fn portfolio_export_value(&mut self, portfolio_id: &str, clock: &dyn Clock) -> Value {
        self.update_positions_value(portfolio_id, None);
        let pf = match self.portfolios.get(portfolio_id) {
            Some(p) => p,
            None => return Value::Null,
        };
        let portfolio = serde_json::json!({
            "id": pf.id,
            "config": pf.config,
            "metadata": pf.metadata,
            "cashBalance": pf.cash_balance.value_of(),
            "totalValue": pf.total_value.value_of(),
            "createdAt": pf.created_at_ms,
            "lastUpdated": pf.last_updated_ms,
        });
        let positions: Vec<Value> = pf
            .positions
            .values()
            .map(|p| {
                serde_json::json!({
                    "tokenAddress": p.token_address,
                    "tokenSymbol": p.token_symbol,
                    "blockchain": p.blockchain,
                    "amount": p.amount.value_of(),
                    "averagePrice": p.average_price.value_of(),
                    "currentPrice": p.current_price.value_of(),
                    "value": p.value.value_of(),
                    "realizedPnL": "0",
                    "totalPnL": "0",
                    "trades": p.trades,
                })
            })
            .collect();
        let trades: Vec<Value> = pf
            .trades
            .iter()
            .map(|t| {
                serde_json::json!({
                    "id": t.id,
                    "timestamp": t.timestamp_ms,
                    "tokenAddress": t.token_address,
                    "tokenSymbol": "",
                    "blockchain": "bnb",
                    "type": t.r#type,
                    "amount": t.amount.value_of(),
                    "price": t.price.value_of(),
                    "value": t.total_cost.value_of(),
                    "fee": t.fee_amount.value_of(),
                })
            })
            .collect();
        let snapshots: Vec<Value> = self
            .tracker
            .get_snapshots(portfolio_id, None, None, None)
            .iter()
            .map(|s| s.to_json())
            .collect();
        serde_json::json!({
            "portfolio": portfolio,
            "positions": positions,
            "trades": trades,
            "snapshots": snapshots,
            "exportedAt": clock.now_ms(),
        })
    }

    pub fn export_portfolio(&mut self, portfolio_id: &str, clock: &dyn Clock) -> Result<String, String> {
        if !self.portfolios.contains_key(portfolio_id) {
            return Err(format!("投资组合不存在: {}", portfolio_id));
        }
        let data = self.portfolio_export_value(portfolio_id, clock);
        serde_json::to_string_pretty(&data).map_err(|e| e.to_string())
    }

    fn import_portfolio_value(
        &mut self,
        import_data: &Value,
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> Result<String, String> {
        let p_data = prop(import_data, "portfolio")
            .ok_or_else(|| "导入投资组合数据格式错误".to_string())?;
        let now = clock.now_ms();
        let portfolio_id = self.generate_portfolio_id(ids, now);
        let dec_of = |v: Option<&Value>| -> Decimal {
            match v {
                Some(Value::String(s)) => Decimal::from_str_with(DECIMAL20, s).unwrap_or_else(|_| zero()),
                Some(Value::Number(n)) => Decimal::from_f64_with(DECIMAL20, n.as_f64().unwrap_or(0.0)),
                _ => zero(),
            }
        };
        let cash = dec_of(prop(p_data, "cashBalance"));
        let total = dec_of(prop(p_data, "totalValue"));
        let config = prop(p_data, "config").cloned().unwrap_or_else(|| Value::Object(Map::new()));
        let metadata = prop(p_data, "metadata").cloned().unwrap_or_else(|| Value::Object(Map::new()));
        let stop_loss = prop(&config, "stopLoss")
            .filter(|v| crate::entities::js_truthy(v))
            .cloned()
            .unwrap_or(Value::from(10));
        let take_profit = prop(&config, "takeProfit")
            .filter(|v| crate::entities::js_truthy(v))
            .cloned()
            .unwrap_or(Value::from(50));
        let created_at = prop(p_data, "createdAt")
            .and_then(|v| v.as_f64())
            .unwrap_or(now);
        let mut positions = IndexMap::new();
        if let Some(Value::Array(pos_list)) = prop(import_data, "positions") {
            for p in pos_list {
                let addr = prop(p, "tokenAddress")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                positions.insert(
                    addr.clone(),
                    Position {
                        token_address: addr.clone(),
                        token_symbol: prop(p, "tokenSymbol").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                        blockchain: prop(p, "blockchain").and_then(|v| v.as_str()).unwrap_or("bnb").to_string(),
                        amount: dec_of(prop(p, "amount")),
                        average_price: dec_of(prop(p, "averagePrice")),
                        current_price: dec_of(prop(p, "currentPrice")),
                        value: dec_of(prop(p, "value")),
                        win_rate: 0.0,
                        trades: prop(p, "trades").and_then(|v| v.as_f64()).unwrap_or(0.0),
                        last_updated_ms: now,
                        total_cost: None,
                        total_buy_amount: None,
                        total_buy_value: None,
                        initial_amount: None,
                        initial_value: None,
                        pnl: Value::Null,
                    },
                );
            }
        }
        let mut trades = Vec::new();
        if let Some(Value::Array(trade_list)) = prop(import_data, "trades") {
            for t in trade_list {
                let addr = prop(t, "tokenAddress").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let type_s = prop(t, "type").and_then(|v| v.as_str()).unwrap_or("buy").to_string();
                trades.push(PmTrade {
                    id: prop(t, "id").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                    portfolio_id: portfolio_id.clone(),
                    token_address: addr,
                    r#type: type_s,
                    amount: dec_of(prop(t, "amount")),
                    price: dec_of(prop(t, "price")),
                    trading_fee: 0.0,
                    fee_amount: dec_of(prop(t, "fee")),
                    total_cost: dec_of(prop(t, "value")),
                    timestamp_ms: prop(t, "timestamp").and_then(|v| v.as_f64()).unwrap_or(now),
                    status: "executed".to_string(),
                    error: None,
                });
            }
        }
        self.portfolios.insert(
            portfolio_id.clone(),
            Portfolio {
                id: portfolio_id.clone(),
                cash_balance: cash,
                total_value: total,
                positions,
                config,
                metadata,
                trades,
                stop_loss,
                take_profit,
                created_at_ms: created_at,
                last_updated_ms: now,
                status: "active".to_string(),
            },
        );
        if let Some(Value::Array(snaps)) = prop(import_data, "snapshots") {
            for _ in snaps {
                let _ = self.create_snapshot(&portfolio_id, ids, clock);
            }
        }
        self.events.push((
            interface::EVENT_PORTFOLIO_IMPORTED.to_string(),
            serde_json::json!({"portfolioId": portfolio_id}),
        ));
        Ok(portfolio_id)
    }

    pub fn import_portfolio(
        &mut self,
        data: &str,
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> Result<String, String> {
        let parsed: Value = serde_json::from_str(data).map_err(|_| "导入投资组合数据格式错误".to_string())?;
        self.import_portfolio_value(&parsed, ids, clock)
            .map_err(|_| "导入投资组合数据格式错误".to_string())
    }

    pub fn backup(&mut self, clock: &dyn Clock) -> String {
        let ids: Vec<String> = self.portfolios.keys().cloned().collect();
        let mut portfolios = Map::new();
        let mut snapshots = Map::new();
        for id in &ids {
            let data = self.portfolio_export_value(id, clock);
            let mut entry = Map::new();
            entry.insert("portfolio".into(), prop(&data, "portfolio").cloned().unwrap_or(Value::Null));
            entry.insert("positions".into(), prop(&data, "positions").cloned().unwrap_or(Value::Array(vec![])));
            entry.insert("trades".into(), prop(&data, "trades").cloned().unwrap_or(Value::Array(vec![])));
            portfolios.insert(id.clone(), Value::Object(entry));
            snapshots.insert(
                id.clone(),
                prop(&data, "snapshots").cloned().unwrap_or(Value::Array(vec![])),
            );
        }
        let out = serde_json::json!({
            "portfolios": Value::Object(portfolios),
            "snapshots": Value::Object(snapshots),
            "backupAt": clock.now_ms(),
        });
        serde_json::to_string_pretty(&out).unwrap_or_else(|_| "{}".to_string())
    }

    pub fn restore(
        &mut self,
        backup: &str,
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> Result<u64, String> {
        let parsed: Value = serde_json::from_str(backup).map_err(|_| "备份数据格式错误".to_string())?;
        let portfolios = match prop(&parsed, "portfolios") {
            Some(Value::Object(m)) => m.clone(),
            _ => return Ok(0),
        };
        let mut count = 0u64;
        for (_id, data) in portfolios {
            let json_str = serde_json::to_string(&data).unwrap_or_default();
            if self.import_portfolio(&json_str, ids, clock).is_ok() {
                count += 1;
            }
        }
        self.events.push((
            interface::EVENT_PORTFOLIOS_RESTORED.to_string(),
            serde_json::json!({"count": count}),
        ));
        Ok(count)
    }

    pub fn cleanup(&mut self, retention_days: f64, now_ms: f64) -> usize {
        let ids: Vec<String> = self.portfolios.keys().cloned().collect();
        let mut total = 0usize;
        for id in ids {
            total += self.tracker.cleanup_snapshots(&id, retention_days, now_ms);
        }
        self.forward_tracker_events();
        total
    }

    pub fn get_snapshots_in_timeframe(
        &self,
        portfolio_id: &str,
        days: f64,
        now_ms: f64,
    ) -> Vec<PortfolioSnapshot> {
        let end = now_ms;
        let start = end - days * 24.0 * 60.0 * 60.0 * 1000.0;
        self.tracker.get_snapshots_in_range(portfolio_id, start, end)
    }

    pub fn calculate_timeframe_change(
        &self,
        portfolio_id: &str,
        days: f64,
        now_ms: f64,
    ) -> Decimal {
        let snapshots = self.get_snapshots_in_timeframe(portfolio_id, days, now_ms);
        if snapshots.len() < 2 {
            return zero();
        }
        let first = &snapshots[0];
        let latest = &snapshots[snapshots.len() - 1];
        if first.total_value.gt(&zero()) {
            latest
                .total_value
                .minus(&first.total_value)
                .div(&first.total_value)
                .times(&Decimal::from_i64_with(DECIMAL20, 100))
        } else {
            zero()
        }
    }

    pub fn generate_recommendations(&mut self, portfolio_id: &str, clock: &dyn Clock) -> Vec<Value> {
        let mut recommendations = Vec::new();
        let rebalance = self.analyze_rebalance_needs(portfolio_id);
        if !rebalance.is_empty() {
            recommendations.push(serde_json::json!({
                "type": "rebalance",
                "message": format!("发现 {} 个持仓偏离目标配置，建议重新平衡", rebalance.len()),
                "priority": "medium",
            }));
        }
        let risk_check = self.check_risk_limits(portfolio_id, clock);
        let within = prop(&risk_check, "withinLimits")
            .map(crate::entities::js_truthy)
            .unwrap_or(false);
        if !within {
            let violations = prop(&risk_check, "violations")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let has_high = violations
                .iter()
                .any(|v| prop(v, "severity").and_then(|s| s.as_str()) == Some("high"));
            recommendations.push(serde_json::json!({
                "type": "risk_management",
                "message": format!("发现 {} 个风险限制违规", violations.len()),
                "priority": if has_high { "high" } else { "medium" },
            }));
        }
        recommendations
    }
}

impl IPortfolioManager for PortfolioManager {
    fn create_portfolio(
        &mut self,
        initial_cash: &Decimal,
        config: &Value,
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> Result<String, String> {
        PortfolioManager::create_portfolio(self, initial_cash, config, ids, clock)
    }
    fn set_initial_positions(
        &mut self,
        portfolio_id: &str,
        initial_positions: &[InitialPosition],
        clock: &dyn Clock,
    ) -> Result<(), String> {
        PortfolioManager::set_initial_positions(self, portfolio_id, initial_positions, clock)
    }
    fn get_snapshot(
        &mut self,
        portfolio_id: &str,
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> Option<PortfolioSnapshot> {
        PortfolioManager::get_snapshot(self, portfolio_id, ids, clock)
    }
    fn update_position(
        &mut self,
        portfolio_id: &str,
        token_address: &str,
        amount: &Decimal,
        price: &Decimal,
        r#type: &str,
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> Result<(), String> {
        PortfolioManager::update_position(self, portfolio_id, token_address, amount, price, r#type, ids, clock)
    }
    fn get_positions(&mut self, portfolio_id: &str) -> IndexMap<String, Position> {
        PortfolioManager::get_positions(self, portfolio_id)
    }
    fn get_asset_allocation(&mut self, portfolio_id: &str) -> Vec<Value> {
        PortfolioManager::get_asset_allocation(self, portfolio_id)
    }
    fn calculate_portfolio_value(&mut self, portfolio_id: &str) -> Decimal {
        PortfolioManager::calculate_portfolio_value(self, portfolio_id)
    }
    fn get_performance_metrics(
        &mut self,
        portfolio_id: &str,
        timeframe: Option<&str>,
        clock: &dyn Clock,
    ) -> Value {
        PortfolioManager::get_performance_metrics(self, portfolio_id, timeframe, clock)
    }
    fn get_risk_metrics(&mut self, portfolio_id: &str, clock: &dyn Clock) -> Value {
        PortfolioManager::get_risk_metrics(self, portfolio_id, clock)
    }
    fn analyze_rebalance_needs(&mut self, portfolio_id: &str) -> Vec<Value> {
        PortfolioManager::analyze_rebalance_needs(self, portfolio_id)
    }
    fn execute_rebalance(
        &mut self,
        portfolio_id: &str,
        recommendations: &[Value],
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> Vec<String> {
        PortfolioManager::execute_rebalance(self, portfolio_id, recommendations, ids, clock)
    }
    fn record_trade(&mut self, trade: PmTrade, clock: &dyn Clock) {
        PortfolioManager::record_trade(self, trade, clock)
    }
    fn get_trade_history(
        &self,
        portfolio_id: &str,
        limit: Option<i64>,
        from: Option<f64>,
        to: Option<f64>,
    ) -> Vec<PmTrade> {
        PortfolioManager::get_trade_history(self, portfolio_id, limit, from, to)
    }
    fn get_portfolio_stats(&mut self, portfolio_id: &str, clock: &dyn Clock) -> Option<Value> {
        PortfolioManager::get_portfolio_stats(self, portfolio_id, clock)
    }
    fn set_stop_loss(&mut self, portfolio_id: &str, stop_loss: Value, clock: &dyn Clock) {
        PortfolioManager::set_stop_loss(self, portfolio_id, stop_loss, clock)
    }
    fn set_take_profit(&mut self, portfolio_id: &str, take_profit: Value, clock: &dyn Clock) {
        PortfolioManager::set_take_profit(self, portfolio_id, take_profit, clock)
    }
    fn check_risk_limits(&mut self, portfolio_id: &str, clock: &dyn Clock) -> Value {
        PortfolioManager::check_risk_limits(self, portfolio_id, clock)
    }
    fn generate_report(&mut self, portfolio_id: &str, timeframe: Option<&str>, clock: &dyn Clock) -> Result<Value, String> {
        PortfolioManager::generate_report(self, portfolio_id, timeframe, clock)
    }
    fn get_portfolio(&self, portfolio_id: &str) -> Option<&Portfolio> {
        PortfolioManager::get_portfolio(self, portfolio_id)
    }
    fn get_current_portfolio(&self) -> Option<&Portfolio> {
        PortfolioManager::get_current_portfolio(self)
    }
    fn set_current_portfolio(&mut self, portfolio_id: &str) -> Result<(), String> {
        PortfolioManager::set_current_portfolio_checked(self, portfolio_id)
    }
    fn get_portfolios(&mut self) -> Vec<Value> {
        PortfolioManager::get_portfolios(self)
    }
    fn delete_portfolio(&mut self, portfolio_id: &str, now_ms: f64) -> bool {
        PortfolioManager::delete_portfolio(self, portfolio_id, now_ms)
    }
    fn archive_portfolio(&mut self, portfolio_id: &str, clock: &dyn Clock) -> bool {
        PortfolioManager::archive_portfolio(self, portfolio_id, clock)
    }
    fn duplicate_portfolio(
        &mut self,
        portfolio_id: &str,
        new_config: Option<&Value>,
        ids: &dyn IdGenerator,
        clock: &dyn Clock,
    ) -> Result<String, String> {
        PortfolioManager::duplicate_portfolio(self, portfolio_id, new_config, ids, clock)
    }
    fn export_portfolio(&mut self, portfolio_id: &str, clock: &dyn Clock) -> Result<String, String> {
        PortfolioManager::export_portfolio(self, portfolio_id, clock)
    }
    fn import_portfolio(&mut self, data: &str, ids: &dyn IdGenerator, clock: &dyn Clock) -> Result<String, String> {
        PortfolioManager::import_portfolio(self, data, ids, clock)
    }
    fn backup(&mut self, clock: &dyn Clock) -> String {
        PortfolioManager::backup(self, clock)
    }
    fn restore(&mut self, backup: &str, ids: &dyn IdGenerator, clock: &dyn Clock) -> Result<u64, String> {
        PortfolioManager::restore(self, backup, ids, clock)
    }
    fn cleanup(&mut self, retention_days: f64, now_ms: f64) -> usize {
        PortfolioManager::cleanup(self, retention_days, now_ms)
    }
    fn get_snapshots_in_timeframe(&self, portfolio_id: &str, days: f64, now_ms: f64) -> Vec<PortfolioSnapshot> {
        PortfolioManager::get_snapshots_in_timeframe(self, portfolio_id, days, now_ms)
    }
    fn calculate_timeframe_change(&self, portfolio_id: &str, days: f64, now_ms: f64) -> Decimal {
        PortfolioManager::calculate_timeframe_change(self, portfolio_id, days, now_ms)
    }
    fn generate_recommendations(&mut self, portfolio_id: &str, clock: &dyn Clock) -> Vec<Value> {
        PortfolioManager::generate_recommendations(self, portfolio_id, clock)
    }
}
