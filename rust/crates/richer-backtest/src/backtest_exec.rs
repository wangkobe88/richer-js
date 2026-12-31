//! M2-T7 execution ledger integration: `_calculateBuyAmount`, `_executeBuy`,
//! `_executeSell`, `executeTrade` over the shared `richer_engine::ledger::
//! PortfolioManager` + `Trade`/`TradeSignal` entities + `CardLedger`/`RoundLedger`.
//! Zero DB/network: rows route through `ReplaySink` (WriteBuffer seam).

use std::collections::HashMap;
use std::sync::Arc;

use richer_core::decimal::{Decimal, DECIMAL20};
use richer_core::jsnum;
use richer_engine::entities::Trade;
use richer_engine::ledger::{
    CardLedger, CardTrade, PortfolioManager, RoundLedger, buy_card_trade,
};
use serde_json::{json, Map, Value};

use crate::backtest_io::{decimal_from_f64, EngineIdsAdapter, SiteEngineClock};
pub use crate::backtest_io::decimal_from_f64 as dec_from_f64_pub;
use crate::determinism::{Clock, ClockSite, IdGenerator, IdKind};
use crate::replay::ReplaySink;

#[derive(Debug, Clone, PartialEq)]
pub struct PointTypeCardQuota {
    pub quota_type: Option<String>,
    pub ratio: f64,
    pub configured: bool,
}

impl Default for PointTypeCardQuota {
    fn default() -> Self {
        Self {
            quota_type: None,
            ratio: 1.0,
            configured: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ExecutionConfig {
    pub experiment_id: String,
    pub initial_balance: Decimal,
    pub cards_enabled: bool,
    pub per_card_bnb: f64,
    pub trade_amount: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TradeResult {
    pub success: bool,
    pub reason: Option<String>,
    pub message: Option<String>,
    pub error: Option<String>,
    pub trade_id: Option<String>,
    pub trade_row: Option<Value>,
    pub trade_value: Option<Value>,
    pub card_trade: Option<CardTrade>,
    pub amount: Option<Decimal>,
    pub qty: Option<f64>,
    pub proceeds_usd: f64,
    pub fully_closed: bool,
    pub close_return: Option<(f64, f64)>,
    pub amount_in_bnb: Option<f64>,
    /// True when PortfolioManager.executeTrade was actually invoked (early
    /// amount/no-holding returns do not increment trade metrics).
    pub executed_attempt: bool,
    /// PM exception message (JS logs `PM 交易异常(回放) | symbol dir msg`).
    pub pm_error: Option<String>,
}

impl TradeResult {
    fn fail(reason: &str) -> Self {
        Self {
            success: false,
            reason: Some(reason.to_string()),
            message: None,
            error: None,
            trade_id: None,
            trade_row: None,
            trade_value: None,
            card_trade: None,
            amount: None,
            qty: None,
            proceeds_usd: 0.0,
            fully_closed: false,
            close_return: None,
            amount_in_bnb: None,
            executed_attempt: false,
            pm_error: None,
        }
    }

    pub fn to_signal_trade_result(&self) -> Value {
        let mut m = Map::new();
        m.insert("success".into(), Value::Bool(self.success));
        if let Some(r) = &self.reason {
            m.insert("reason".into(), Value::String(r.clone()));
        }
        if let Some(r) = &self.message {
            m.insert("message".into(), Value::String(r.clone()));
        }
        if let Some(r) = &self.error {
            m.insert("error".into(), Value::String(r.clone()));
        }
        if let Some(id) = &self.trade_id {
            m.insert("tradeId".into(), Value::String(id.clone()));
        }
        if let Some(t) = &self.trade_value {
            m.insert("trade".into(), t.clone());
        }
        Value::Object(m)
    }
}

fn truthy_amount_str(x: f64) -> Value {
    Value::String(jsnum::number_to_string(x))
}

fn price_to_string(price: f64) -> Value {
    Value::String(jsnum::number_to_string(price))
}

fn parse_metadata_timestamp(metadata: &Value) -> Option<f64> {
    match metadata.get("timestamp") {
        Some(v) if crate::write_disabled::js_truthy_pub(v) => match v {
            Value::String(s) => Some(crate::time_iso::js_date_parse_ms(s)),
            Value::Number(n) => n.as_f64(),
            other => Some(crate::time_iso::js_date_parse_ms(&other.to_string())),
        },
        _ => None,
    }
}

/// `_calculateBuyAmount(signal)` (spec §5.1.1).
pub fn calculate_buy_amount(
    balance: &Decimal,
    cards_enabled: bool,
    per_card_bnb: f64,
    trade_amount: f64,
    signal_cards: Option<&Value>,
    quota: &PointTypeCardQuota,
) -> Decimal {
    let zero = Decimal::zero(DECIMAL20);
    if cards_enabled {
        let cards_n = match signal_cards {
            Some(v) if !v.is_null() => match v {
                Value::Number(n) => n.as_f64().unwrap_or(1.0),
                _ => 1.0,
            },
            _ => 1.0,
        };
        let mut amt = decimal_from_f64(per_card_bnb).times(&decimal_from_f64(cards_n));
        if quota.ratio != 1.0 {
            amt = amt.times(&decimal_from_f64(quota.ratio));
        }
        return if balance.gte(&amt) { amt } else { zero };
    }
    let amt = if quota.ratio != 1.0 {
        decimal_from_f64(trade_amount).times(&decimal_from_f64(quota.ratio))
    } else {
        decimal_from_f64(trade_amount)
    };
    if balance.gte(&amt) {
        amt
    } else {
        zero
    }
}

pub struct BacktestExecution {
    pub config: ExecutionConfig,
    pub pm: PortfolioManager,
    pub portfolio_id: String,
    pub cards: CardLedger,
    pub round_ledger: RoundLedger,
    /// 代币级实际费率（lowercase addr → (buyRate, sellRate)）；空 = 全部沿用旧默认 0.005。
    pub token_tax_fees: HashMap<String, (f64, f64)>,
    pub clock: Arc<dyn Clock>,
    pub ids: Arc<dyn IdGenerator>,
    engine_clock: SiteEngineClock,
    ids_adapter: EngineIdsAdapter,
}

impl BacktestExecution {
    pub fn new(
        config: ExecutionConfig,
        clock: Arc<dyn Clock>,
        ids: Arc<dyn IdGenerator>,
    ) -> Result<Self, String> {
        let mut pm = PortfolioManager::new();
        let engine_clock = SiteEngineClock::new(clock.clone(), ClockSite::ObservationOnly);
        let ids_adapter = EngineIdsAdapter::new(ids.clone());
        let portfolio_id = pm.create_portfolio(
            &config.initial_balance,
            &json!({"blockchain": "bsc"}),
            &ids_adapter,
            &engine_clock,
        )?;
        Ok(Self {
            config,
            pm,
            portfolio_id,
            cards: CardLedger::new(),
            round_ledger: RoundLedger::new(),
            token_tax_fees: HashMap::new(),
            clock,
            ids,
            engine_clock,
            ids_adapter,
        })
    }

    pub fn set_token_tax_fees(&mut self, fees: HashMap<String, (f64, f64)>) {
        self.token_tax_fees = fees;
    }

    fn token_tax_fee_rate(&self, token_address: &str, is_buy: bool) -> Option<f64> {
        self.token_tax_fees
            .get(&token_address.to_lowercase())
            .map(|(b, s)| if is_buy { *b } else { *s })
    }

    pub fn current_balance(&self) -> Decimal {
        self.pm
            .get_portfolio(&self.portfolio_id)
            .map(|p| p.cash_balance.clone())
            .unwrap_or_else(|| Decimal::zero(DECIMAL20))
    }

    pub fn holding_amount(&self, token_address: &str) -> Decimal {
        let normalized = token_address.to_lowercase();
        self.pm
            .get_portfolio(&self.portfolio_id)
            .and_then(|p| p.positions.get(&normalized))
            .map(|pos| pos.amount.clone())
            .unwrap_or_else(|| Decimal::zero(DECIMAL20))
    }

    pub fn total_value(&self) -> Decimal {
        self.pm
            .get_portfolio(&self.portfolio_id)
            .map(|p| p.total_value.clone())
            .unwrap_or_else(|| Decimal::zero(DECIMAL20))
    }

    /// Allocation order: PM positions map insertion order (first open order).
    pub fn positions(&self) -> Vec<(String, Decimal, Decimal)> {
        let Some(p) = self.pm.get_portfolio(&self.portfolio_id) else {
            return Vec::new();
        };
        p.positions
            .iter()
            .map(|(k, pos)| (k.clone(), pos.amount.clone(), pos.average_price.clone()))
            .collect()
    }

    pub fn positions_len(&self) -> usize {
        self.pm
            .get_portfolio(&self.portfolio_id)
            .map(|p| p.positions.len())
            .unwrap_or(0)
    }

    /// Internal `executeTrade` (spec §5.1.3). Returns PM outcome + flushed trade row.
    #[allow(clippy::too_many_arguments)]
    pub fn execute_trade(
        &mut self,
        token_address: &str,
        symbol: &str,
        direction: &str,
        amount: &Decimal,
        price: f64,
        signal_id: Option<&str>,
        metadata: Value,
        sink: &mut dyn ReplaySink,
    ) -> TradeResult {
        let direction_lower = direction.to_lowercase();
        let is_buy = direction_lower == "buy";
        let token_amount = amount.to_number();
        let tax_fee_rate = self.token_tax_fee_rate(token_address, is_buy);
        let input_amount = if is_buy {
            token_amount * price
        } else {
            token_amount
        };
        let output_amount = if is_buy {
            token_amount
        } else {
            token_amount * price
        };
        let input_currency = if is_buy { "BNB" } else { symbol };
        let output_currency = if is_buy { symbol } else { "BNB" };

        let trade_id = self
            .ids
            .next_id(IdKind::Trade)
            .unwrap_or_else(|_| "trade".to_string());
        let created_at_ms = match parse_metadata_timestamp(&metadata) {
            Some(ms) => ms,
            None => self
                .clock
                .now_ms(ClockSite::TradeCreatedAtFallback)
                .map(|v| v as f64)
                .unwrap_or(0.0),
        };
        let mut trade = Trade::new_basic(
            trade_id,
            &self.config.experiment_id,
            signal_id.map(|s| s.to_string()),
            token_address,
            symbol,
            &direction_lower,
            "pending",
            false,
            true,
            input_currency,
            output_currency,
            &jsnum::number_to_string(input_amount),
            &jsnum::number_to_string(output_amount),
            &jsnum::number_to_string(price),
            None,
            metadata.clone(),
            created_at_ms,
            None,
        );
        trade.input_amount = truthy_amount_str(input_amount);
        trade.output_amount = truthy_amount_str(output_amount);
        trade.unit_price = price_to_string(price);
        trade.token_address = Value::String(token_address.to_string());
        trade.token_symbol = Value::String(symbol.to_string());

        // PM internal clock: ObservationOnly (allowUnused); internal ids through adapter.
        self.engine_clock.set_site(ClockSite::ObservationOnly);
        let pm_res = self.pm.execute_trade(
            &self.portfolio_id,
            token_address,
            &direction_lower,
            amount,
            &decimal_from_f64(price),
            tax_fee_rate,
            &self.engine_clock,
            &self.ids_adapter,
        );
        match pm_res {
            Err(err) => {
                trade.trade_status = Value::String("failed".into());
                trade.success = Value::Bool(false);
                trade.error_message = Value::String(err.clone());
                TradeResult {
                    success: false,
                    reason: Some(err.clone()),
                    message: Some(err.clone()),
                    error: Some(err.clone()),
                    trade_id: None,
                    trade_row: None,
                    trade_value: None,
                    card_trade: None,
                    amount: None,
                    qty: None,
                    proceeds_usd: 0.0,
                    fully_closed: false,
                    close_return: None,
                    amount_in_bnb: None,
                    executed_attempt: true,
                    pm_error: Some(err),
                }
            }
            Ok(outcome) => {
                // 有税率档案：成交记录金额改用 PM Decimal 实际结算额（买入成本含费 /
                // 卖出所得扣费），使 PnL 统计与现金账同步扣除。
                if tax_fee_rate.is_some() {
                    let total = outcome.trade.total_cost.value_of();
                    if is_buy {
                        trade.input_amount = Value::String(total);
                    } else {
                        trade.output_amount = Value::String(total);
                    }
                }
                let executed_ms = self
                    .clock
                    .now_ms(ClockSite::TradeExecutedAt)
                    .map(|v| v as f64)
                    .unwrap_or(0.0);
                trade.trade_status = Value::String("success".into());
                trade.success = Value::Bool(true);
                trade.executed_at_ms = Some(executed_ms);
                let row = match trade.to_database_format() {
                    Ok(r) => r,
                    Err(err) => {
                        return TradeResult {
                            success: false,
                            reason: Some(err.clone()),
                            message: Some(err.clone()),
                            error: Some(err),
                            trade_id: None,
                            trade_row: None,
                            trade_value: None,
                            card_trade: None,
                            amount: None,
                            qty: None,
                            proceeds_usd: 0.0,
                            fully_closed: false,
                            close_return: None,
                            amount_in_bnb: None,
                            executed_attempt: true,
                            pm_error: None,
                        }
                    }
                };
                sink.add_trade_insert(row.clone());
                TradeResult {
                    success: true,
                    reason: None,
                    message: None,
                    error: None,
                    trade_id: Some(trade.id.clone()),
                    trade_row: Some(row),
                    trade_value: Some(trade.to_json()),
                    card_trade: None,
                    amount: Some(amount.clone()),
                    qty: None,
                    proceeds_usd: 0.0,
                    fully_closed: false,
                    close_return: None,
                    amount_in_bnb: None,
                    executed_attempt: true,
                    pm_error: None,
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn execute_buy(
        &mut self,
        token_address: &str,
        symbol: &str,
        price: f64,
        signal_id: Option<&str>,
        signal_cards: Option<&Value>,
        quota: &PointTypeCardQuota,
        mut metadata: Value,
        timestamp: Option<f64>,
        sink: &mut dyn ReplaySink,
    ) -> TradeResult {
        let balance = self.current_balance();
        let amount = calculate_buy_amount(
            &balance,
            self.config.cards_enabled,
            self.config.per_card_bnb,
            self.config.trade_amount,
            signal_cards,
            quota,
        );
        if !amount.gt(&Decimal::zero(DECIMAL20)) {
            return TradeResult::fail("余额不足或计算金额为0");
        }
        let amount_in_bnb = amount.to_number();
        let card_trade = if self.config.cards_enabled {
            let before = self.cards.get(token_address);
            let mut ct = buy_card_trade(true, None, signal_cards, before);
            if let Some(c) = ct.as_mut() {
                // spec: cardsN = signal.cards != null ? signal.cards : 1
                c.before = before;
                c.after = before + c.cards;
            }
            ct
        } else {
            None
        };
        let token_amount_dec = if price > 0.0 {
            amount.div(&decimal_from_f64(price))
        } else {
            Decimal::zero(DECIMAL20)
        };
        let token_amount = token_amount_dec.to_number();
        if let Some(Value::Object(m)) = Some(&mut metadata) {
            if quota.configured {
                let leg_cards = match signal_cards {
                    Some(v) if !v.is_null() => v.clone(),
                    _ => json!(1),
                };
                m.insert(
                    "pointTypeCardQuota".into(),
                    json!({
                        "type": quota.quota_type,
                        "ratio": quota.ratio,
                        "legCards": leg_cards,
                    }),
                );
            }
            if let Some(ct) = card_trade.as_ref() {
                m.insert("cardTrade".into(), ct.to_json());
            }
        }
        let mut result = self.execute_trade(
            token_address,
            symbol,
            "buy",
            &decimal_from_f64(token_amount),
            price,
            signal_id,
            metadata,
            sink,
        );
        result.amount = Some(amount.clone());
        result.qty = Some(token_amount);
        result.amount_in_bnb = Some(amount_in_bnb);
        result.card_trade = card_trade;
        if result.success {
            if let Some(ct) = card_trade {
                self.cards.set(token_address, ct.after);
            }
            let buy_time = match timestamp {
                Some(ts) => ts,
                None => self
                    .clock
                    .now_ms(ClockSite::RoundLedgerBuyTimeFallback)
                    .map(|v| v as f64)
                    .unwrap_or(0.0),
            };
            let buy_cost_usd = match self.token_tax_fee_rate(token_address, true) {
                Some(rate) => amount_in_bnb * (1.0 + rate),
                None => amount_in_bnb,
            };
            self.round_ledger
                .set_buy(token_address, buy_cost_usd, buy_time);
        }
        result
    }

    /// `_executeSell` (spec §5.1.4). Caller builds metadata including
    /// `sellPercentage`, `buyPrice`, `profitPercent`, `holdDuration`, `cardTrade`.
    #[allow(clippy::too_many_arguments)]
    pub fn execute_sell(
        &mut self,
        token_address: &str,
        symbol: &str,
        price: f64,
        sell_percentage: f64,
        signal_id: Option<&str>,
        card_trade: Option<CardTrade>,
        metadata: Value,
        timestamp: Option<f64>,
        sink: &mut dyn ReplaySink,
    ) -> TradeResult {
        let holding = self.holding_amount(token_address);
        if !holding.gt(&Decimal::zero(DECIMAL20)) {
            return TradeResult::fail("无持仓");
        }
        let sell_pct = if sell_percentage.is_finite() && sell_percentage > 0.0 && sell_percentage <= 1.0 {
            sell_percentage
        } else {
            1.0
        };
        let amount_to_sell = holding.times(&decimal_from_f64(sell_pct));
        let qty_sold = amount_to_sell.to_number();
        let mut result = self.execute_trade(
            token_address,
            symbol,
            "sell",
            &amount_to_sell,
            price,
            signal_id,
            metadata,
            sink,
        );
        result.qty = Some(qty_sold);
        result.card_trade = card_trade;
        let gross_leg_proceeds_usd = if price > 0.0 {
            amount_to_sell.times(&decimal_from_f64(price)).to_number()
        } else {
            0.0
        };
        let leg_proceeds_usd = match self.token_tax_fee_rate(token_address, false) {
            Some(rate) => gross_leg_proceeds_usd * (1.0 - rate),
            None => gross_leg_proceeds_usd,
        };
        result.proceeds_usd = leg_proceeds_usd;
        if result.success {
            let fully_closed = self.holding_amount(token_address).lte(&Decimal::zero(DECIMAL20));
            result.fully_closed = fully_closed;
            self.cards
                .apply_sell_success(token_address, card_trade.as_ref(), fully_closed);
            let now_ms = match timestamp {
                Some(ts) => ts,
                None => self
                    .clock
                    .now_ms(ClockSite::RoundLedgerSellTimeFallback)
                    .map(|v| v as f64)
                    .unwrap_or(0.0),
            };
            if self.round_ledger.get(token_address).is_none() {
                let buy_time = self
                    .clock
                    .now_ms(ClockSite::RoundLedgerBuyTimeFallback)
                    .map(|v| v as f64)
                    .unwrap_or(now_ms);
                self.round_ledger.set_buy(token_address, 0.0, buy_time);
            }
            self.round_ledger
                .add_sell_leg(token_address, leg_proceeds_usd, now_ms);
            if fully_closed {
                result.close_return = self.round_ledger.close_full(token_address);
            }
        }
        result
    }
}

/// Build a minimal `trade_signal` row via entity (`TradeSignal::new_basic`).
#[allow(clippy::too_many_arguments)]
pub fn build_signal_row(
    ids: &dyn IdGenerator,
    experiment_id: &str,
    token_address: &str,
    token_symbol: &str,
    signal_type: &str,
    action: &str,
    confidence: f64,
    reason: &str,
    metadata: Value,
    created_at_ms: f64,
) -> Result<Value, String> {
    let id = ids
        .next_id(IdKind::Signal)
        .unwrap_or_else(|_| "signal".to_string());
    let signal = richer_engine::entities::TradeSignal::new_basic(
        id,
        experiment_id,
        token_address,
        token_symbol,
        "bsc",
        signal_type,
        action,
        json!(confidence),
        reason,
        metadata,
        created_at_ms,
    );
    signal.into_database_format()
}
