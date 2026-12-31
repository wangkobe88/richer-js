//! 代币税率因子（Rust-only 扩展，JS 封存后新增；不走历史 490 键对拍宇宙）。
//!
//! 数据来源：全局表 `token_tax_profiles`（`richer-cli token-tax-backfill` 链上
//! 只读 view 回填）。因子在 snapshot 注入 `SharedFaState.token_tax_overrides`
//! 后**按存在性条件发射**：profile 存在（`read_status='ok'`）→ 5 键数值因子；
//! profile 缺失/读失败 → 键不发射（ConditionEvaluator 视作 undefined/nullish：
//! 比较恒 false fail-closed、`IS NULL` 恒 true）。
//!
//! 5 键（单位统一 bps，100 = 1%）：
//! - `buyTaxBps`        买入税（链上 getTokenV8Safe.buyTaxRate / feeRateBuy×100 / feeRate）
//! - `sellTaxBps`       卖出税
//! - `taxRoundTripBps`  buyTaxBps + sellTaxBps（仅代币税往返；不含协议费）
//! - `isTaxToken`       1=有税 / 0=确认无税（数值因子，条件写 `isTaxToken == 1`）
//! - `protocolFeeBps`   内盘协议费（four.meme tradingFeeRate / flap 固定 100 bps）

use serde_json::{json, Map, Value};

use crate::shared::SharedFaState;
use crate::types::{FactorMap, FactorValue};

pub const TAX_FACTOR_KEYS: [&str; 5] = [
    "buyTaxBps",
    "sellTaxBps",
    "taxRoundTripBps",
    "isTaxToken",
    "protocolFeeBps",
];

fn opt_f64(v: Option<&Value>) -> Option<f64> {
    match v? {
        Value::Number(n) => n.as_f64().filter(|x| x.is_finite()),
        Value::String(s) => s.parse::<f64>().ok().filter(|x| x.is_finite()),
        _ => None,
    }
}

/// `token_tax_profiles` 行 → factor snapshot（`read_status != 'ok'` 或税率列缺失 → None）。
/// 失败/缺行绝不冒充 0 税。
pub fn snapshot_from_tax_row(row: &Value) -> Option<Value> {
    let status = row.get("read_status").and_then(|v| v.as_str()).unwrap_or("");
    if status != "ok" {
        return None;
    }
    let buy = opt_f64(row.get("buy_tax_bps"))?;
    let sell = opt_f64(row.get("sell_tax_bps"))?;
    if buy < 0.0 || sell < 0.0 {
        return None;
    }
    let is_tax = match row.get("is_tax_token") {
        Some(Value::Bool(b)) => *b,
        _ => buy > 0.0 || sell > 0.0,
    };
    let protocol = opt_f64(row.get("protocol_fee_bps"));
    let mut m = Map::new();
    m.insert("buyTaxBps".to_string(), json!(buy));
    m.insert("sellTaxBps".to_string(), json!(sell));
    m.insert("taxRoundTripBps".to_string(), json!(buy + sell));
    m.insert(
        "isTaxToken".to_string(),
        json!(if is_tax { 1.0 } else { 0.0 }),
    );
    match protocol {
        Some(p) => {
            m.insert("protocolFeeBps".to_string(), json!(p));
        }
        None => {
            m.insert("protocolFeeBps".to_string(), Value::Null);
        }
    }
    Some(Value::Object(m))
}

/// 单边实际费率（手续费+交易税，统一 bps/10000）：
/// `protocolFeeBps + (is_buy ? buyTaxBps : sellTaxBps)`。
/// snapshot 缺税率键 → None（调用方回退旧默认费率）；protocolFeeBps 缺失按 100 bps 兜底
/// （两家平台内盘协议费固定 1%）。
pub fn effective_fee_rate(snapshot: &Value, is_buy: bool) -> Option<f64> {
    let buy = opt_f64(snapshot.get("buyTaxBps"))?;
    let sell = opt_f64(snapshot.get("sellTaxBps"))?;
    let tax = if is_buy { buy } else { sell };
    let protocol = opt_f64(snapshot.get("protocolFeeBps")).unwrap_or(100.0);
    let total_bps = protocol + tax;
    if total_bps < 0.0 {
        return None;
    }
    Some(total_bps / 10_000.0)
}

/// 买卖双边费率 `(buyRate, sellRate)`（snapshot 字段缺失 → None）。
pub fn fee_rates_from_snapshot(snapshot: &Value) -> Option<(f64, f64)> {
    Some((
        effective_fee_rate(snapshot, true)?,
        effective_fee_rate(snapshot, false)?,
    ))
}

fn snapshot_lookup<'a>(shared: &'a SharedFaState, token: &str) -> Option<&'a Value> {
    if token.is_empty() {
        return None;
    }
    let map = shared.token_tax_overrides.as_ref()?;
    map.get(token)
}

/// 投影到 FactorMap（token 有 snapshot 才发射 5 键；否则不发射=undefined）。
pub(crate) fn project_tax_factors(factors: &mut FactorMap, token: &str, shared: &SharedFaState) {
    let Some(snap) = snapshot_lookup(shared, token) else {
        return;
    };
    for key in TAX_FACTOR_KEYS {
        let fv = match opt_f64(snap.get(key)) {
            Some(n) => FactorValue::Number(n),
            None => FactorValue::Null,
        };
        factors.fields.insert(key.to_string().into(), fv);
    }
}

