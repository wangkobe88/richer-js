//! BaseTrader gas price / gas limit resolution (traders-live §4.2.4).
//! Pure logic over injected `ChainRpc` + `LiveClock`-free (no clock needed).

use crate::r#abstract::live::adapters::{ChainRpc, RpcError, TxRequest};
use crate::traits::LogLevel;
use crate::traders::uint::{parse_units, U256};

fn parse_gwei(gwei: f64) -> Result<U256, String> {
    parse_units(&richer_core::js::js_number_to_string(gwei), 9)
}

/// `_applyGasBid(chainPrice, maxWei)`.
pub fn apply_gas_bid(
    chain_price: &U256,
    max_wei: &U256,
    gas_bid_multiplier: f64,
    gas_bid_min_gwei: f64,
) -> Result<U256, String> {
    let mult = gas_bid_multiplier;
    let min_g = gas_bid_min_gwei;
    let mult_enabled = mult.is_finite() && mult > 1.0;
    let min_enabled = min_g.is_finite() && min_g > 0.0;
    if !mult_enabled && !min_enabled {
        return Ok(*chain_price);
    }
    let mut bid = *chain_price;
    if mult_enabled {
        let mult_milli_f = richer_core::jsnum::round(mult * 1000.0);
        if !mult_milli_f.is_finite() || mult_milli_f < 0.0 {
            return Err("invalid gasBidMultiplier".to_string());
        }
        let mult_milli = U256::from_u64(mult_milli_f as u64);
        let thousand = U256::from_u64(1000);
        let scaled = chain_price
            .checked_mul(&mult_milli)
            .ok_or_else(|| "gas bid overflow".to_string())?;
        bid = scaled
            .div_rem(&thousand)
            .map(|(q, _)| q)
            .ok_or_else(|| "gas bid divide by zero".to_string())?;
    }
    if min_enabled {
        let min_wei = parse_gwei(min_g)?;
        if bid < min_wei {
            bid = min_wei;
        }
    }
    if bid > *max_wei {
        Ok(*max_wei)
    } else {
        Ok(bid)
    }
}

pub struct GasPriceParams {
    pub class_name: String,
    pub gas_strategy: String,
    pub gas_bid_multiplier: f64,
    pub gas_bid_min_gwei: f64,
    /// `tradingConfig.maxGasPrice`
    pub trading_max_gas_price: f64,
}

/// `_resolveGasPrice(maxGasPriceGwei)`.
pub fn resolve_gas_price(
    provider: &dyn ChainRpc,
    params: &GasPriceParams,
    max_gas_price_gwei: Option<f64>,
    emit: &mut dyn FnMut(LogLevel, &str),
) -> Result<U256, String> {
    let arg_num = match max_gas_price_gwei {
        Some(v) => v,
        None => f64::NAN,
    };
    let max_gwei = if arg_num.is_finite() && arg_num != 0.0 {
        arg_num
    } else {
        params.trading_max_gas_price
    };
    let max_wei = parse_gwei(max_gwei)?;
    if params.gas_strategy == "pinned" {
        return Ok(max_wei);
    }
    let mut chain_price: Option<U256> = None;
    match provider.get_fee_data() {
        Ok(fee) => chain_price = fee.gas_price,
        Err(err) => {
            emit(
                LogLevel::Warn,
                &format!(
                    "⚠️ {}: getFeeData 失败，gasPrice 回落上限 {} gwei: {}",
                    params.class_name,
                    richer_core::js::js_number_to_string(max_gwei),
                    err.message
                ),
            );
        }
    }
    let threshold = U256::from_u64(10_000_000); // 10^7 wei = 0.01 gwei
    let chain = match chain_price {
        Some(c) if c >= threshold => c,
        _ => return Ok(max_wei),
    };
    if chain > max_wei {
        return Ok(max_wei);
    }
    apply_gas_bid(
        &chain,
        &max_wei,
        params.gas_bid_multiplier,
        params.gas_bid_min_gwei,
    )
}

/// `_resolveGasLimit(txRequest, fallbackLimit, hardCapLimit)`.
pub fn resolve_gas_limit(
    provider: &dyn ChainRpc,
    from: &str,
    tx_to: &str,
    tx_data: &[u8],
    tx_value: &U256,
    fallback_limit: U256,
    hard_cap_limit: U256,
    gas_limit_strategy: &str,
    emit: &mut dyn FnMut(LogLevel, &str),
) -> U256 {
    if gas_limit_strategy == "fixed" {
        let resolved = if fallback_limit > hard_cap_limit {
            hard_cap_limit
        } else {
            fallback_limit
        };
        emit(
            LogLevel::Info,
            &format!(
                "⛽ gasLimit 固定档 {}（跳过 estimateGas；cap {}）",
                resolved, hard_cap_limit
            ),
        );
        return resolved;
    }
    let req = TxRequest {
        from: Some(from.to_string()),
        to: Some(tx_to.to_string()),
        data: tx_data.to_vec(),
        value: *tx_value,
        gas_limit: None,
        gas_price: None,
    };
    match provider.estimate_gas(&req) {
        Ok(est) => {
            let thirteen = U256::from_u64(13);
            let ten = U256::from_u64(10);
            let buffered = est
                .checked_mul(&thirteen)
                .and_then(|v| v.div_rem(&ten).map(|(q, _)| q))
                .unwrap_or(hard_cap_limit);
            let resolved = if buffered > hard_cap_limit {
                hard_cap_limit
            } else {
                buffered
            };
            emit(
                LogLevel::Info,
                &format!(
                    "⛽ gasLimit estimate={} ×1.3 → {}（cap {}）",
                    est, resolved, hard_cap_limit
                ),
            );
            resolved
        }
        Err(err) => {
            emit(
                LogLevel::Warn,
                &format!(
                    "⚠️ estimateGas 失败，gasLimit 回落固定值 {}: {}",
                    fallback_limit, err.message
                ),
            );
            fallback_limit
        }
    }
}

/// Convenience for tests: parse gwei string value.
pub fn gwei_to_wei(gwei: f64) -> Result<U256, String> {
    parse_gwei(gwei)
}

pub fn _rpc_err(msg: &str) -> RpcError {
    RpcError::new(msg)
}
