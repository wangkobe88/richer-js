//! `PortfolioCalculator` — full port of
//! `src/portfolio/calculators/PortfolioCalculator.js` (value, allocation,
//! performance, risk, trade metrics and price cache).

use std::cell::RefCell;

use indexmap::IndexMap;
use richer_core::decimal::{Decimal, DECIMAL20};
use serde_json::{Map, Value};

use crate::entities::{prop, js_to_string};
use crate::ledger::tracker::PortfolioSnapshot;
use crate::ledger::Position;

fn zero() -> Decimal {
    Decimal::zero(DECIMAL20)
}

fn one() -> Decimal {
    Decimal::from_i64_with(DECIMAL20, 1)
}

fn dec(s: &str) -> Decimal {
    Decimal::from_str_default(s).unwrap_or_else(|_| zero())
}

fn dec_str(d: &Decimal) -> Value {
    Value::String(d.value_of())
}

fn abs_dec(d: &Decimal) -> Decimal {
    if d.is_negative() {
        zero().minus(d)
    } else {
        d.clone()
    }
}

fn sqrt_dec(d: &Decimal) -> Decimal {
    if d.is_negative() || d.is_nan() {
        return Decimal::nan(DECIMAL20);
    }
    if d.is_zero() {
        return zero();
    }
    let approx = d.to_number().sqrt();
    if !approx.is_finite() {
        return Decimal::nan(DECIMAL20);
    }
    let mut x = Decimal::from_f64_with(DECIMAL20, approx);
    if x.is_zero() {
        x = one();
    }
    let two = Decimal::from_i64_with(DECIMAL20, 2);
    for _ in 0..40 {
        let next = x.plus(&d.div(&x)).div(&two);
        if next.eq(&x) {
            break;
        }
        x = next;
    }
    x
}

fn zero_perf_fields(out: &mut Map<String, Value>) {
    out.insert("totalReturn".into(), dec_str(&zero()));
    out.insert("totalReturnPercent".into(), dec_str(&zero()));
    out.insert("dailyReturn".into(), dec_str(&zero()));
    out.insert("weeklyReturn".into(), dec_str(&zero()));
    out.insert("monthlyReturn".into(), dec_str(&zero()));
    out.insert("yearlyReturn".into(), dec_str(&zero()));
    out.insert("volatility".into(), dec_str(&zero()));
    out.insert("maxDrawdown".into(), dec_str(&zero()));
    out.insert("sharpeRatio".into(), dec_str(&zero()));
    out.insert("sortinoRatio".into(), dec_str(&zero()));
    out.insert("winRate".into(), Value::from(0));
    out.insert("profitFactor".into(), dec_str(&zero()));
    out.insert("totalTrades".into(), Value::from(0));
    out.insert("winningTrades".into(), Value::from(0));
    out.insert("averageWin".into(), dec_str(&zero()));
    out.insert("averageLoss".into(), dec_str(&zero()));
    out.insert("consecutiveWins".into(), Value::from(0));
    out.insert("consecutiveLosses".into(), Value::from(0));
    out.insert("averageHoldingPeriod".into(), Value::from(0));
}

#[derive(Debug, Clone)]
struct CachedPrice {
    price: Decimal,
    timestamp_ms: f64,
    ttl_ms: f64,
}

#[derive(Debug)]
pub struct PortfolioCalculator {
    pub enable_price_history: bool,
    pub enable_performance_metrics: bool,
    pub price_update_interval: f64,
    pub max_history_days: f64,
    pub include_gas_fees: bool,
    pub include_slippage: bool,
    price_cache: RefCell<IndexMap<String, CachedPrice>>,
    price_history: RefCell<IndexMap<String, Vec<(f64, Decimal)>>>,
}

impl Default for PortfolioCalculator {
    fn default() -> Self {
        Self::new()
    }
}

impl PortfolioCalculator {
    pub fn new() -> Self {
        Self {
            enable_price_history: false,
            enable_performance_metrics: true,
            price_update_interval: 60000.0,
            max_history_days: 365.0,
            include_gas_fees: true,
            include_slippage: true,
            price_cache: RefCell::new(IndexMap::new()),
            price_history: RefCell::new(IndexMap::new()),
        }
    }

    pub fn zero() -> Decimal {
        zero()
    }

    pub fn position_value(amount: &Decimal, price: &Decimal) -> Decimal {
        amount.times(price)
    }

    pub fn total_value(cash: &Decimal, holdings: &[(Decimal, Decimal)]) -> Decimal {
        let mut total = cash.clone();
        for (amount, price) in holdings {
            total = total.plus(&Self::position_value(amount, price));
        }
        total
    }

    /// Unrealized PnL % vs average price (`(current - avg) / avg * 100`).
    pub fn pnl_percentage(average_price: &Decimal, current_price: &Decimal) -> Decimal {
        if !average_price.gt(&Self::zero()) {
            return Self::zero();
        }
        current_price
            .minus(average_price)
            .div(average_price)
            .times(&Decimal::from_i64_with(DECIMAL20, 100))
    }

    /// `calculatePositionValue(position, currentPrice)`: spreads the position,
    /// overwrites `currentPrice` / `value` / `lastUpdated`.
    pub fn calculate_position_value(
        &self,
        position: &Position,
        current_price: &Decimal,
        now_ms: f64,
    ) -> Position {
        let amount = Decimal::from_decimal_with(DECIMAL20, &position.amount);
        let price = Decimal::from_decimal_with(DECIMAL20, current_price);
        let current_value = amount.times(&price);
        let mut out = position.clone();
        out.current_price = price;
        out.value = current_value;
        out.last_updated_ms = now_ms;
        out
    }

    /// `calculateTotalPortfolioValue(positions, cashBalance)`.
    pub fn calculate_total_portfolio_value(
        &self,
        positions: &IndexMap<String, Position>,
        cash_balance: &Decimal,
    ) -> Decimal {
        let mut total = Decimal::from_decimal_with(DECIMAL20, cash_balance);
        for (_, position) in positions {
            total = total.plus(&position.value);
        }
        total
    }

    /// `calculateAssetAllocation(positions, totalValue, targetAllocation)`.
    pub fn calculate_asset_allocation(
        &self,
        positions: &IndexMap<String, Position>,
        total_value: &Decimal,
        target_allocation: &Value,
    ) -> Vec<Value> {
        let mut allocation: Vec<Value> = Vec::new();
        let five = Decimal::from_i64_with(DECIMAL20, 5);
        for (address, position) in positions {
            let position_value = Decimal::from_decimal_with(DECIMAL20, &position.value);
            let current_percentage = if total_value.gt(&zero()) {
                position_value.div(total_value).times(&Decimal::from_i64_with(DECIMAL20, 100))
            } else {
                zero()
            };
            let target_pct = match prop(target_allocation, address) {
                Some(v) => match v {
                    Value::String(s) => Decimal::from_str_with(DECIMAL20, s).unwrap_or_else(|_| zero()),
                    Value::Number(n) => Decimal::from_f64_with(DECIMAL20, n.as_f64().unwrap_or(0.0)),
                    other => {
                        if crate::entities::js_truthy(other) {
                            Decimal::from_str_with(DECIMAL20, &js_to_string(other))
                                .unwrap_or_else(|_| zero())
                        } else {
                            zero()
                        }
                    }
                },
                None => zero(),
            };
            let deviation = current_percentage.minus(&target_pct);
            let mut action = "hold";
            if abs_dec(&deviation).gt(&five) {
                action = if deviation.gt(&zero()) { "sell" } else { "buy" };
            }
            let mut m = Map::new();
            m.insert("tokenAddress".into(), Value::String(address.clone()));
            m.insert(
                "tokenSymbol".into(),
                Value::String(position.token_symbol.clone()),
            );
            m.insert("targetPercentage".into(), dec_str(&target_pct));
            m.insert("currentPercentage".into(), dec_str(&current_percentage));
            m.insert("value".into(), dec_str(&position_value));
            m.insert("deviation".into(), dec_str(&deviation));
            m.insert("action".into(), Value::String(action.into()));
            allocation.push(Value::Object(m));
        }
        allocation.sort_by(|a, b| {
            let da = abs_dec(&dec_field(a, "deviation"));
            let db = abs_dec(&dec_field(b, "deviation"));
            db.to_number().partial_cmp(&da.to_number()).unwrap_or(std::cmp::Ordering::Equal)
        });
        allocation
    }

    /// `calculatePerformanceMetrics(snapshots, trades, timeframe)`.
    pub fn calculate_performance_metrics(
        &self,
        snapshots: &[PortfolioSnapshot],
        trades: &[Value],
        _timeframe: Option<&Value>,
        now_ms: f64,
    ) -> Value {
        if snapshots.len() < 2 {
            return self.get_default_metrics();
        }
        let mut sorted: Vec<&PortfolioSnapshot> = snapshots.iter().collect();
        sorted.sort_by(|a, b| {
            a.timestamp_ms
                .partial_cmp(&b.timestamp_ms)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        let initial = sorted[0];
        let current = sorted[sorted.len() - 1];
        let initial_value = initial.total_value.clone();
        let current_value = current.total_value.clone();
        let total_return = current_value.minus(&initial_value);
        let total_return_percent = if initial_value.gt(&zero()) {
            total_return
                .div(&initial_value)
                .times(&Decimal::from_i64_with(DECIMAL20, 100))
        } else {
            zero()
        };
        let daily_change = self.calculate_timeframe_change(snapshots, 1.0, now_ms);
        let weekly_change = self.calculate_timeframe_change(snapshots, 7.0, now_ms);
        let monthly_change = self.calculate_timeframe_change(snapshots, 30.0, now_ms);
        let daily_returns = self.calculate_daily_returns(snapshots);
        let volatility = self.calculate_volatility(&daily_returns);
        let max_drawdown = self.calculate_max_drawdown(snapshots);
        let sharpe_ratio =
            self.calculate_sharpe_ratio(&total_return_percent, &volatility, None);
        let sortino_ratio =
            self.calculate_sortino_ratio(&daily_returns, &total_return_percent, None);
        let trade_metrics = self.calculate_trade_metrics(trades);
        let elapsed_days = (current.timestamp_ms - initial.timestamp_ms) / (24.0 * 60.0 * 60.0 * 1000.0);
        let denom = if elapsed_days > 1.0 { elapsed_days } else { 1.0 };
        let yearly_return = total_return_percent
            .times(&Decimal::from_f64_with(
                DECIMAL20,
                365.0 / denom,
            ));
        let mut m = Map::new();
        m.insert("totalReturn".into(), dec_str(&total_return));
        m.insert("totalReturnPercent".into(), dec_str(&total_return_percent));
        m.insert("dailyReturn".into(), dec_str(&daily_change));
        m.insert("weeklyReturn".into(), dec_str(&weekly_change));
        m.insert("monthlyReturn".into(), dec_str(&monthly_change));
        m.insert("yearlyReturn".into(), dec_str(&yearly_return));
        m.insert("volatility".into(), dec_str(&volatility));
        m.insert("maxDrawdown".into(), dec_str(&max_drawdown));
        m.insert("sharpeRatio".into(), dec_str(&sharpe_ratio));
        m.insert("sortinoRatio".into(), dec_str(&sortino_ratio));
        if let Value::Object(tm) = trade_metrics {
            for (k, v) in tm {
                m.insert(k, v);
            }
        }
        Value::Object(m)
    }

    /// `calculateRiskMetrics(positions, snapshots, priceHistory)`.
    pub fn calculate_risk_metrics(
        &self,
        positions: &[Position],
        snapshots: &[PortfolioSnapshot],
        price_history: &[Value],
    ) -> Value {
        let position_values: Vec<Decimal> = positions
            .iter()
            .map(|p| Decimal::from_decimal_with(DECIMAL20, &p.value))
            .collect();
        let mut total_value = zero();
        for v in &position_values {
            total_value = total_value.plus(v);
        }
        let daily_returns = self.calculate_daily_returns(snapshots);
        let var95 = self.calculate_var(&daily_returns, 0.95);
        let expected_shortfall = self.calculate_expected_shortfall(&daily_returns, 0.95);
        let concentration_risk = self.calculate_concentration_risk(&position_values, &total_value);
        let correlation_matrix = self.calculate_correlation_matrix(price_history);
        let diversification_score =
            self.calculate_diversification_score(&position_values, &total_value);
        let std_dev = self.calculate_volatility(&daily_returns);
        let max_position_size = position_values
            .iter()
            .fold(zero(), |acc, v| if v.gt(&acc) { v.clone() } else { acc });
        let mut m = Map::new();
        m.insert("valueAtRisk".into(), dec_str(&var95));
        m.insert("expectedShortfall".into(), dec_str(&expected_shortfall));
        m.insert("beta".into(), dec_str(&zero()));
        m.insert("alpha".into(), dec_str(&zero()));
        m.insert("standardDeviation".into(), dec_str(&std_dev));
        m.insert("correlationMatrix".into(), correlation_matrix);
        m.insert("concentrationRisk".into(), dec_str(&concentration_risk));
        m.insert("positionCount".into(), Value::from(positions.len()));
        m.insert("maxPositionSize".into(), dec_str(&max_position_size));
        m.insert("diversificationScore".into(), Value::from(diversification_score));
        Value::Object(m)
    }

    /// `calculateTimeframeChange(snapshots, days)`.
    pub fn calculate_timeframe_change(
        &self,
        snapshots: &[PortfolioSnapshot],
        days: f64,
        now_ms: f64,
    ) -> Decimal {
        let target_time = now_ms - days * 24.0 * 60.0 * 60.0 * 1000.0;
        let mut target: Option<&PortfolioSnapshot> = None;
        let current = match snapshots.last() {
            Some(s) => s,
            None => return zero(),
        };
        for s in snapshots.iter().rev() {
            if s.timestamp_ms <= target_time {
                target = Some(s);
                break;
            }
        }
        let target = match target {
            Some(t) => t,
            None => return zero(),
        };
        let target_value = &target.total_value;
        if target_value.gt(&zero()) {
            current
                .total_value
                .minus(target_value)
                .div(target_value)
                .times(&Decimal::from_i64_with(DECIMAL20, 100))
        } else {
            zero()
        }
    }

    /// `calculateDailyReturns(snapshots)`.
    pub fn calculate_daily_returns(&self, snapshots: &[PortfolioSnapshot]) -> Vec<Decimal> {
        let mut out = Vec::new();
        for i in 1..snapshots.len() {
            let current_value = &snapshots[i].total_value;
            let previous_value = &snapshots[i - 1].total_value;
            if previous_value.gt(&zero()) {
                out.push(current_value.minus(previous_value).div(previous_value));
            }
        }
        out
    }

    /// `calculateVolatility(returns)`.
    pub fn calculate_volatility(&self, returns: &[Decimal]) -> Decimal {
        if returns.len() < 2 {
            return zero();
        }
        let n = Decimal::from_i64_with(DECIMAL20, returns.len() as i64);
        let mut sum = zero();
        for r in returns {
            sum = sum.plus(r);
        }
        let mean = sum.div(&n);
        let mut sq_sum = zero();
        for r in returns {
            let diff = r.minus(&mean);
            sq_sum = sq_sum.plus(&diff.pow_int(2));
        }
        let variance = sq_sum.div(&n);
        sqrt_dec(&variance)
    }

    /// `calculateMaxDrawdown(snapshots)` (percentage).
    pub fn calculate_max_drawdown(&self, snapshots: &[PortfolioSnapshot]) -> Decimal {
        if snapshots.len() < 2 {
            return zero();
        }
        let mut max_drawdown = zero();
        let mut peak = snapshots[0].total_value.clone();
        for s in &snapshots[1..] {
            let cur = &s.total_value;
            if cur.gt(&peak) {
                peak = cur.clone();
            } else if peak.gt(&zero()) {
                let dd = peak.minus(cur).div(&peak);
                if dd.gt(&max_drawdown) {
                    max_drawdown = dd;
                }
            }
        }
        max_drawdown.times(&Decimal::from_i64_with(DECIMAL20, 100))
    }

    /// `calculateSharpeRatio(returnPercent, volatility, riskFreeRate=0.02)`.
    pub fn calculate_sharpe_ratio(
        &self,
        return_percent: &Decimal,
        volatility: &Decimal,
        risk_free_rate: Option<f64>,
    ) -> Decimal {
        if volatility.eq(&zero()) {
            return zero();
        }
        let rf = risk_free_rate.unwrap_or(0.02);
        let excess = return_percent.minus(&Decimal::from_f64_with(DECIMAL20, rf * 100.0));
        excess.div(volatility)
    }

    /// `calculateSortinoRatio(returns, returnPercent, riskFreeRate=0.02)`.
    pub fn calculate_sortino_ratio(
        &self,
        returns: &[Decimal],
        return_percent: &Decimal,
        risk_free_rate: Option<f64>,
    ) -> Decimal {
        if returns.is_empty() {
            return zero();
        }
        let negative: Vec<&Decimal> = returns.iter().filter(|r| r.lt(&zero())).collect();
        if negative.is_empty() {
            return if return_percent.gt(&zero()) {
                Decimal::from_i64_with(DECIMAL20, 999)
            } else {
                zero()
            };
        }
        let n = Decimal::from_i64_with(DECIMAL20, returns.len() as i64);
        let mut sum = zero();
        for r in returns {
            sum = sum.plus(r);
        }
        let mean = sum.div(&n);
        let mut sq_sum = zero();
        for r in &negative {
            let diff = r.minus(&mean);
            sq_sum = sq_sum.plus(&diff.pow_int(2));
        }
        let down_var = sq_sum.div(&Decimal::from_i64_with(DECIMAL20, negative.len() as i64));
        let down_dev = sqrt_dec(&down_var);
        if down_dev.eq(&zero()) {
            return zero();
        }
        let rf = risk_free_rate.unwrap_or(0.02);
        let excess = return_percent.minus(&Decimal::from_f64_with(DECIMAL20, rf * 100.0));
        excess.div(&down_dev)
    }

    /// `calculateTradeMetrics(trades)` (uses `trade.pnl`, `buyTime`, `sellTime`).
    pub fn calculate_trade_metrics(&self, trades: &[Value]) -> Value {
        if trades.is_empty() {
            let mut m = Map::new();
            m.insert("winRate".into(), Value::from(0));
            m.insert("profitFactor".into(), dec_str(&zero()));
            m.insert("totalTrades".into(), Value::from(0));
            m.insert("winningTrades".into(), Value::from(0));
            m.insert("averageWin".into(), dec_str(&zero()));
            m.insert("averageLoss".into(), dec_str(&zero()));
            m.insert("consecutiveWins".into(), Value::from(0));
            m.insert("consecutiveLosses".into(), Value::from(0));
            m.insert("averageHoldingPeriod".into(), Value::from(0));
            return Value::Object(m);
        }
        let pnl_of = |t: &Value| -> Option<f64> {
            // `trade.pnl !== undefined` — absent property is not completed
            match prop(t, "pnl") {
                Some(Value::Number(n)) => n.as_f64(),
                Some(Value::String(s)) => s.parse::<f64>().ok(),
                Some(Value::Null) => Some(0.0),
                Some(Value::Bool(b)) => Some(if *b { 1.0 } else { 0.0 }),
                _ => None,
            }
        };
        let completed: Vec<&Value> = trades.iter().filter(|t| pnl_of(t).is_some()).collect();
        let winning: Vec<&Value> = completed
            .iter()
            .filter(|t| pnl_of(t).map(|p| p > 0.0).unwrap_or(false))
            .copied()
            .collect();
        let losing: Vec<&Value> = completed
            .iter()
            .filter(|t| pnl_of(t).map(|p| p < 0.0).unwrap_or(false))
            .copied()
            .collect();
        let win_rate = if completed.is_empty() {
            0.0
        } else {
            winning.len() as f64 / completed.len() as f64 * 100.0
        };
        let total_win: f64 = winning
            .iter()
            .map(|t| pnl_of(t).unwrap_or(0.0).abs())
            .sum();
        let total_loss: f64 = losing
            .iter()
            .map(|t| pnl_of(t).unwrap_or(0.0).abs())
            .sum();
        let profit_factor = if total_loss > 0.0 {
            total_win / total_loss
        } else if total_win > 0.0 {
            999.0
        } else {
            0.0
        };
        let average_win = if winning.is_empty() {
            0.0
        } else {
            total_win / winning.len() as f64
        };
        let average_loss = if losing.is_empty() {
            0.0
        } else {
            total_loss / losing.len() as f64
        };
        let mut consecutive_wins = 0u64;
        let mut consecutive_losses = 0u64;
        let mut current_wins = 0u64;
        let mut current_losses = 0u64;
        for t in &completed {
            let p = pnl_of(t).unwrap_or(0.0);
            if p > 0.0 {
                current_wins += 1;
                current_losses = 0;
                if current_wins > consecutive_wins {
                    consecutive_wins = current_wins;
                }
            } else if p < 0.0 {
                current_losses += 1;
                current_wins = 0;
                if current_losses > consecutive_losses {
                    consecutive_losses = current_losses;
                }
            }
        }
        let mut holding_periods: Vec<f64> = Vec::new();
        for t in &completed {
            let (bt, st) = (prop(t, "buyTime"), prop(t, "sellTime"));
            let bt_truthy = bt.map(crate::entities::js_truthy).unwrap_or(false);
            let st_truthy = st.map(crate::entities::js_truthy).unwrap_or(false);
            if let (true, true, Some(bt), Some(st)) = (bt_truthy, st_truthy, bt, st) {
                let b = value_to_f64(bt);
                let s = value_to_f64(st);
                holding_periods.push((s - b) / (24.0 * 60.0 * 60.0 * 1000.0));
            }
        }
        let avg_holding = if holding_periods.is_empty() {
            0.0
        } else {
            holding_periods.iter().sum::<f64>() / holding_periods.len() as f64
        };
        let mut m = Map::new();
        m.insert("winRate".into(), Value::from(win_rate));
        m.insert("profitFactor".into(), dec_str(&Decimal::from_f64_with(DECIMAL20, profit_factor)));
        m.insert("totalTrades".into(), Value::from(completed.len()));
        m.insert("winningTrades".into(), Value::from(winning.len()));
        m.insert("averageWin".into(), dec_str(&Decimal::from_f64_with(DECIMAL20, average_win)));
        m.insert("averageLoss".into(), dec_str(&Decimal::from_f64_with(DECIMAL20, average_loss)));
        m.insert("consecutiveWins".into(), Value::from(consecutive_wins));
        m.insert("consecutiveLosses".into(), Value::from(consecutive_losses));
        m.insert("averageHoldingPeriod".into(), Value::from(avg_holding));
        Value::Object(m)
    }

    /// `calculateVaR(returns, confidence)`.
    pub fn calculate_var(&self, returns: &[Decimal], confidence: f64) -> Decimal {
        if returns.is_empty() {
            return zero();
        }
        let mut sorted: Vec<Decimal> = returns.to_vec();
        sorted.sort_by(|a, b| {
            a.to_number()
                .partial_cmp(&b.to_number())
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        let idx = ((1.0 - confidence) * sorted.len() as f64).floor() as usize;
        sorted.get(idx).cloned().unwrap_or_else(zero)
    }

    /// `calculateExpectedShortfall(returns, confidence)`.
    pub fn calculate_expected_shortfall(&self, returns: &[Decimal], confidence: f64) -> Decimal {
        if returns.is_empty() {
            return zero();
        }
        let var = self.calculate_var(returns, confidence);
        let tail: Vec<&Decimal> = returns.iter().filter(|r| r.lt(&var)).collect();
        if tail.is_empty() {
            return var;
        }
        let mut sum = zero();
        for r in &tail {
            sum = sum.plus(r);
        }
        sum.div(&Decimal::from_i64_with(DECIMAL20, tail.len() as i64))
    }

    /// `calculateConcentrationRisk(positionValues, totalValue)` (HHI).
    pub fn calculate_concentration_risk(
        &self,
        position_values: &[Decimal],
        total_value: &Decimal,
    ) -> Decimal {
        if total_value.eq(&zero()) || position_values.is_empty() {
            return zero();
        }
        let mut hhi = zero();
        for v in position_values {
            let share = v.div(total_value);
            hhi = hhi.plus(&share.pow_int(2));
        }
        hhi
    }

    /// `calculateCorrelationMatrix(priceHistory)` (simplified empty object).
    pub fn calculate_correlation_matrix(&self, _price_history: &[Value]) -> Value {
        Value::Object(Map::new())
    }

    /// `calculateDiversificationScore(positionValues, totalValue)`.
    pub fn calculate_diversification_score(
        &self,
        position_values: &[Decimal],
        total_value: &Decimal,
    ) -> f64 {
        if total_value.eq(&zero()) || position_values.is_empty() {
            return 0.0;
        }
        let n = Decimal::from_i64_with(DECIMAL20, position_values.len() as i64);
        let equal_weight = total_value.div(&n);
        let mut dev_sum = zero();
        for v in position_values {
            dev_sum = dev_sum.plus(&abs_dec(&v.minus(&equal_weight)).div(&equal_weight));
        }
        let avg_dev = dev_sum.div(&n);
        let diversification_score = (100.0 - avg_dev.times(&Decimal::from_i64_with(DECIMAL20, 100)).to_number()).max(0.0);
        let count_bonus = (position_values.len() as f64 * 4.0).min(20.0);
        (diversification_score + count_bonus).min(100.0)
    }

    /// `getDefaultMetrics()`.
    pub fn get_default_metrics(&self) -> Value {
        let mut m = Map::new();
        zero_perf_fields(&mut m);
        Value::Object(m)
    }

    /// `clearCache()`.
    pub fn clear_cache(&self) {
        self.price_cache.borrow_mut().clear();
    }

    /// `updatePriceCache(tokenAddress, price, ttl=60000)`.
    pub fn update_price_cache(&self, token_address: &str, price: &Decimal, ttl_ms: Option<f64>, now_ms: f64) {
        let ttl = ttl_ms.unwrap_or(60000.0);
        self.price_cache.borrow_mut().insert(
            token_address.to_string(),
            CachedPrice {
                price: Decimal::from_decimal_with(DECIMAL20, price),
                timestamp_ms: now_ms,
                ttl_ms: ttl,
            },
        );
        if self.enable_price_history {
            self.price_history
                .borrow_mut()
                .entry(token_address.to_string())
                .or_default()
                .push((now_ms, Decimal::from_decimal_with(DECIMAL20, price)));
        }
    }

    /// `getPriceFromCache(tokenAddress)`.
    pub fn get_price_from_cache(&self, token_address: &str, now_ms: f64) -> Option<Decimal> {
        let mut cache = self.price_cache.borrow_mut();
        let cached = cache.get(token_address)?;
        let age = now_ms - cached.timestamp_ms;
        if age > cached.ttl_ms {
            cache.shift_remove(token_address);
            return None;
        }
        Some(cached.price.clone())
    }
}

fn value_to_f64(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(0.0),
        Value::String(s) => s.parse::<f64>().unwrap_or(0.0),
        Value::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        _ => 0.0,
    }
}

pub fn dec_field(v: &Value, key: &str) -> Decimal {
    match prop(v, key) {
        Some(Value::String(s)) => dec(s),
        Some(Value::Number(n)) => Decimal::from_f64_with(DECIMAL20, n.as_f64().unwrap_or(0.0)),
        _ => zero(),
    }
}
