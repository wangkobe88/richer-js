//! `PortfolioCalculator` — position / portfolio valuation helpers.

use richer_core::decimal::{Decimal, DECIMAL20};

pub struct PortfolioCalculator;

impl PortfolioCalculator {
    pub fn zero() -> Decimal {
        Decimal::zero(DECIMAL20)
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
}
