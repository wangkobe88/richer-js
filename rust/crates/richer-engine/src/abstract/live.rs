//! Live execution adapters boundary (abstract-engine-mechanisms.md §15.1;
//! traders-live.md §2.2, O-15 CLOSED).
//!
//! Pure traits + in-memory helpers. No network / DB / wall clock / async
//! runtime here; production adapters (tokio/reqwest/alloy/crypto/fs/DB) are
//! wired at the CLI/web boundary.

pub mod adapters;

use richer_core::decimal::{Decimal, DECIMAL20};

/// DIV-M5-LIVE-003 pure contract for `_liveRecordTrade`: never throws;
/// clamps sell overshoot within relative 1e-9; isolates `_reconcileLiveCash`
/// errors (log + alert) and still retries the portfolio execution.
///
/// Returns `Some(amount_booked)` when the booking (after optional clamp
/// retry) succeeded, `None` when the second attempt failed (trade row saving
/// is the caller's responsibility and must still proceed).
pub fn live_record_trade(
    direction: &str,
    token_address: &str,
    token_amount: &Decimal,
    _price_usd: f64,
    position_amount: &mut dyn FnMut() -> Option<Decimal>,
    execute_trade: &mut dyn FnMut(&Decimal) -> Result<(), String>,
    reconcile_cash: &mut dyn FnMut() -> Result<(), String>,
    alert: &mut dyn FnMut(&str, &str) -> Result<(), String>,
    log: &mut dyn FnMut(crate::traits::LogLevel, &str),
) -> Option<Decimal> {
    let mut amount = token_amount.clone();
    let first_err = match execute_trade(&amount) {
        Ok(()) => return Some(amount),
        Err(e) => e,
    };
    if direction == "sell" && first_err.contains("Insufficient token balance") {
        let held = position_amount().unwrap_or_else(|| Decimal::zero(DECIMAL20));
        let sell_dec = amount.clone();
        let zero = Decimal::zero(DECIMAL20);
        if held.gt(&zero) && sell_dec.gt(&held) {
            let rel = sell_dec.minus(&held).div(&held);
            if rel.lte_f64(1e-9) {
                log(
                    crate::traits::LogLevel::Warn,
                    &format!(
                        "卖出记账数量 {} 略超账面 {}（相对差≤1e-9），钳到账面持有量重试",
                        sell_dec, held
                    ),
                );
                amount = held;
            }
        }
    }
    log(
        crate::traits::LogLevel::Warn,
        &format!("记账失败（{}），对账修正 cash 后重试", first_err),
    );
    if let Err(reconcile_err) = reconcile_cash() {
        log(
            crate::traits::LogLevel::Error,
            &format!("对账失败（不影响链上成交事实）: {}", reconcile_err),
        );
        let _ = alert(
            "⚠️ live 记账/对账失败（链上已成交）",
            &format!("{} {} 链上已成交，对账失败: {}", direction, token_address, reconcile_err),
        );
    }
    match execute_trade(&amount) {
        Ok(()) => Some(amount),
        Err(second_err) => {
            log(
                crate::traits::LogLevel::Error,
                &format!(
                    "记账失败（链上已成交，持仓账目待 _syncHoldings 对账）: {}",
                    second_err
                ),
            );
            let _ = alert(
                "⚠️ live 记账失败（链上已成交）",
                &format!("{} {} 链上已成交，记账失败: {}", direction, token_address, second_err),
            );
            None
        }
    }
}
