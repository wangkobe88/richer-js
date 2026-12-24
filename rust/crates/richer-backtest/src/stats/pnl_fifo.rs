//! Official experiment stats: FIFO per-token PnL (dust <= 1e-8), stats from
//! returns, deterministic getTrades pagination shape, stats log formatting.

use richer_core::jsnum::{self, JsValue};
use richer_core::Clock;

use crate::js_json::JsonValue;
use crate::stats::compare::{compare_trades, js_string_of};
use crate::stats::StatsError;
use crate::time_iso;

pub const DUST_THRESHOLD_OFFICIAL: f64 = 1e-8;

/// JS `Number(x || 0)` (spec §4.2.1 attribution; official uses parseFloat).
pub fn js_number_or_zero(v: Option<&JsonValue>) -> f64 {
    match v {
        Some(x) if x.truthy() => x.js_to_number(),
        _ => 0.0,
    }
}

/// JS `parseFloat(x || 0)`: truthy value stringified then parseFloat (so
/// `"0.5abc"` -> 0.5, `"abc"` -> NaN); falsy/missing -> 0.
pub fn js_parse_float_or_zero(v: Option<&JsonValue>) -> f64 {
    match v {
        Some(x) if x.truthy() => jsnum::parse_float(&x.js_to_string()),
        _ => 0.0,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct TokenPnL {
    pub return_rate: f64,
    pub total_spent: f64,
    pub total_received: f64,
    pub remaining_cost: f64,
}

/// JS `new Date(a.created_at || a.executed_at)` used for filter? no — see compare.
fn js_or3<'a>(
    a: Option<&'a JsonValue>,
    b: Option<&'a JsonValue>,
    c: Option<&'a JsonValue>,
) -> Option<&'a JsonValue> {
    match a {
        Some(v) if v.truthy() => Some(v),
        _ => match b {
            Some(v) if v.truthy() => Some(v),
            _ => c,
        },
    }
}

#[derive(Clone)]
struct BuyLot {
    amount: f64,
    cost: f64,
    #[allow(dead_code)]
    price: f64,
}

fn js_math_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a <= b {
        a
    } else {
        b
    }
}

/// `ExperimentStatsService.calculateTokenPnL(tokenAddress, tradesData)`.
pub fn calculate_token_pnl(token_address: &JsonValue, trades: &[JsonValue]) -> Option<TokenPnL> {
    calculate_token_pnl_opt(Some(token_address), trades)
}

/// Same as calculate_token_pnl with JS `undefined` address support (None
/// matches rows whose `token_address` property is missing).
pub fn calculate_token_pnl_opt(
    token_address: Option<&JsonValue>,
    trades: &[JsonValue],
) -> Option<TokenPnL> {
    let mut token_trades: Vec<&JsonValue> = trades
        .iter()
        .filter(|t| {
            let addr_ok = match (t.get("token_address"), token_address) {
                (Some(a), Some(target)) => crate::tick_cache::codec::js_strict_equal(a, target),
                (None, None) => true,
                _ => false,
            };
            let status_ok = matches!(t.get("status"), Some(JsonValue::String(s)) if s == "success")
                || matches!(t.get("trade_status"), Some(JsonValue::String(s)) if s == "success");
            addr_ok && status_ok
        })
        .collect();
    if token_trades.is_empty() {
        return None;
    }
    token_trades.sort_by(|a, b| compare_trades(a, b));
    let mut buy_queue: Vec<BuyLot> = Vec::new();
    let mut total_bnb_spent = 0.0f64;
    let mut total_bnb_received = 0.0f64;

    for trade in token_trades {
        let direction = js_or3(
            trade.get("trade_direction"),
            trade.get("direction"),
            trade.get("action"),
        );
        let is_buy = matches!(direction, Some(JsonValue::String(s)) if s == "buy" || s == "BUY");
        if is_buy {
            let input_amount = js_parse_float_or_zero(trade.get("input_amount"));
            let output_amount = js_parse_float_or_zero(trade.get("output_amount"));
            let unit_price = js_parse_float_or_zero(trade.get("unit_price"));
            if output_amount > 0.0 {
                buy_queue.push(BuyLot {
                    amount: output_amount,
                    cost: input_amount,
                    price: unit_price,
                });
                total_bnb_spent += input_amount;
            }
        } else {
            let input_amount = js_parse_float_or_zero(trade.get("input_amount"));
            let output_amount = js_parse_float_or_zero(trade.get("output_amount"));
            let mut remaining_to_sell = input_amount;
            let mut _cost_of_sold = 0.0f64;
            while remaining_to_sell > 0.0 && !buy_queue.is_empty() {
                let oldest = &mut buy_queue[0];
                let sell_amount = js_math_min(remaining_to_sell, oldest.amount);
                let unit_cost = oldest.cost / oldest.amount;
                _cost_of_sold += unit_cost * sell_amount;
                remaining_to_sell -= sell_amount;
                oldest.amount -= sell_amount;
                oldest.cost -= unit_cost * sell_amount;
                if oldest.amount <= DUST_THRESHOLD_OFFICIAL {
                    buy_queue.remove(0);
                }
            }
            total_bnb_received += output_amount;
        }
    }
    let mut remaining_cost = 0.0f64;
    for lot in &buy_queue {
        remaining_cost += lot.cost;
    }
    let total_cost = if total_bnb_spent == 0.0 || total_bnb_spent.is_nan() {
        1.0
    } else {
        total_bnb_spent
    };
    let total_value = total_bnb_received + remaining_cost;
    let return_rate = ((total_value - total_cost) / total_cost) * 100.0;
    Some(TokenPnL {
        return_rate,
        total_spent: total_bnb_spent,
        total_received: total_bnb_received,
        remaining_cost,
    })
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct StatsFromReturns {
    pub total_tokens: usize,
    pub profit_count: usize,
    pub loss_count: usize,
    pub win_rate: f64,
    pub total_return: f64,
    pub bnb_change: f64,
    pub total_spent: f64,
    pub total_received: f64,
}

/// `calculateStatsFromReturns(tokenReturns)`. Note quirk: stats.totalReceived
/// = Σ(realized + remainingCost) (includes unrealized cost; ST-OQ-1).
pub fn calculate_stats_from_returns(returns: &[TokenPnL]) -> StatsFromReturns {
    let total_tokens = returns.len();
    let profit_count = returns.iter().filter(|t| t.return_rate > 0.0).count();
    let loss_count = returns.iter().filter(|t| t.return_rate < 0.0).count();
    let win_rate = if total_tokens > 0 {
        (profit_count as f64) / (total_tokens as f64) * 100.0
    } else {
        0.0
    };
    let mut total_spent = 0.0f64;
    let mut total_received = 0.0f64;
    for t in returns {
        total_spent += t.total_spent;
        total_received += t.total_received + t.remaining_cost;
    }
    let total_return = if total_spent > 0.0 {
        ((total_received - total_spent) / total_spent) * 100.0
    } else {
        0.0
    };
    let bnb_change = total_received - total_spent;
    StatsFromReturns {
        total_tokens,
        profit_count,
        loss_count,
        win_rate,
        total_return,
        bnb_change,
        total_spent,
        total_received,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ExperimentStats {
    pub token_count: usize,
    pub profit_count: usize,
    pub loss_count: usize,
    pub win_rate: f64,
    pub total_return: f64,
    pub bnb_change: f64,
    pub total_spent: f64,
    pub total_received: f64,
    pub calculated_at: String,
}

impl ExperimentStats {
    pub fn to_json(&self) -> JsonValue {
        JsonValue::Object(vec![
            ("tokenCount".into(), JsonValue::Number(self.token_count as f64)),
            ("profitCount".into(), JsonValue::Number(self.profit_count as f64)),
            ("lossCount".into(), JsonValue::Number(self.loss_count as f64)),
            ("winRate".into(), JsonValue::Number(self.win_rate)),
            ("totalReturn".into(), JsonValue::Number(self.total_return)),
            ("bnbChange".into(), JsonValue::Number(self.bnb_change)),
            ("totalSpent".into(), JsonValue::Number(self.total_spent)),
            ("totalReceived".into(), JsonValue::Number(self.total_received)),
            ("calculatedAt".into(), JsonValue::String(self.calculated_at.clone())),
        ])
    }
}

fn empty_stats(calculated_at: String) -> ExperimentStats {
    ExperimentStats {
        token_count: 0,
        profit_count: 0,
        loss_count: 0,
        win_rate: 0.0,
        total_return: 0.0,
        bnb_change: 0.0,
        total_spent: 0.0,
        total_received: 0.0,
        calculated_at,
    }
}

// ── DB query seam + deterministic pagination (ST-OQ-4 default) ──

#[derive(Debug, Clone)]
pub struct TradesPageError {
    pub code: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone)]
pub struct TradesPage {
    pub data: Vec<JsonValue>,
    pub error: Option<TradesPageError>,
}

/// Repository seam. `select_page` MUST implement the strict deterministic order
/// `ORDER BY created_at ASC, id ASC` with `.range(offset, offset+999)` (spec
/// §4.0 #4); JS current query lacks the id tie (documented divergence).
pub trait TradesRepository {
    fn select_page(
        &mut self,
        experiment_id: &str,
        offset: usize,
        limit: usize,
        order_created_at_asc: bool,
        order_id_asc: bool,
    ) -> TradesPage;
}

pub const TRADES_PAGE_SIZE: usize = 1000;

/// `ExperimentStatsService.getTrades`: pages of 1000 until short page;
/// 42P01 / PGRST116 -> []; other error -> `查询交易数据失败: message`.
pub fn get_trades(
    repo: &mut dyn TradesRepository,
    experiment_id: &str,
) -> Result<Vec<JsonValue>, StatsError> {
    let mut offset = 0usize;
    let mut all_data: Vec<JsonValue> = Vec::new();
    loop {
        let page = repo.select_page(
            experiment_id,
            offset,
            TRADES_PAGE_SIZE,
            true,
            true,
        );
        if let Some(err) = page.error {
            let code = err.code.as_deref().unwrap_or("");
            if code == "42P01" || code == "PGRST116" {
                return Ok(Vec::new());
            }
            return Err(StatsError(format!("查询交易数据失败: {}", err.message)));
        }
        if !page.data.is_empty() {
            let has_more = page.data.len() == TRADES_PAGE_SIZE;
            all_data.extend(page.data);
            offset += TRADES_PAGE_SIZE;
            if !has_more {
                break;
            }
        } else {
            break;
        }
    }
    Ok(all_data)
}

/// Unique token_address values in first-appearance order (JS Set SameValueZero).
pub fn unique_token_addresses(trades: &[JsonValue]) -> Vec<Option<JsonValue>> {
    let mut out: Vec<Option<JsonValue>> = Vec::new();
    for t in trades {
        let addr = t.get("token_address").cloned();
        let exists = out.iter().any(|prev| same_value_zero_opt(prev, &addr));
        if !exists {
            out.push(addr);
        }
    }
    out
}

fn same_value_zero_opt(a: &Option<JsonValue>, b: &Option<JsonValue>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => same_value_zero(x, y),
        _ => false,
    }
}

fn same_value_zero(a: &JsonValue, b: &JsonValue) -> bool {
    match (a, b) {
        (JsonValue::Number(x), JsonValue::Number(y)) => {
            (x.is_nan() && y.is_nan()) || x == y
        }
        _ => crate::tick_cache::codec::js_strict_equal(a, b),
    }
}

/// Higher-level trades source trait (ST3): allows injecting an already-resolved
/// source/error without DB-query-shaped wrapping (mirrors JS `svc.getTrades`).
pub trait TradesSource {
    fn get_trades(&mut self, experiment_id: &str) -> Result<Vec<JsonValue>, StatsError>;
}

pub struct RepoTradesSource<'a> {
    pub repo: &'a mut dyn TradesRepository,
}

impl<'a> TradesSource for RepoTradesSource<'a> {
    fn get_trades(&mut self, experiment_id: &str) -> Result<Vec<JsonValue>, StatsError> {
        get_trades(self.repo, experiment_id)
    }
}

/// `calculateExperimentStats(experimentId)`.
pub fn calculate_experiment_stats(
    repo: &mut dyn TradesRepository,
    experiment_id: &str,
    clock: &dyn Clock,
) -> Result<ExperimentStats, StatsError> {
    let mut source = RepoTradesSource { repo };
    calculate_experiment_stats_with_source(&mut source, experiment_id, clock)
}

pub fn calculate_experiment_stats_with_source(
    source: &mut dyn TradesSource,
    experiment_id: &str,
    clock: &dyn Clock,
) -> Result<ExperimentStats, StatsError> {
    let trades_data = source.get_trades(experiment_id)?;
    let now_iso = || {
        time_iso::format_now_iso(clock.now_ms())
            .unwrap_or_else(|_| "1970-01-01T00:00:00.000Z".to_string())
    };
    if trades_data.is_empty() {
        return Ok(empty_stats(now_iso()));
    }
    let token_addresses = unique_token_addresses(&trades_data);
    let mut token_returns: Vec<TokenPnL> = Vec::new();
    for addr in &token_addresses {
        // JS calculateTokenPnL(undefined, ...) filters rows missing token_address.
        let pnl = calculate_token_pnl_opt(addr.as_ref(), &trades_data);
        if let Some(p) = pnl {
            token_returns.push(p);
        }
    }
    let stats = calculate_stats_from_returns(&token_returns);
    Ok(ExperimentStats {
        token_count: stats.total_tokens,
        profit_count: stats.profit_count,
        loss_count: stats.loss_count,
        win_rate: stats.win_rate,
        total_return: stats.total_return,
        bnb_change: stats.bnb_change,
        total_spent: stats.total_spent,
        total_received: stats.total_received,
        calculated_at: now_iso(),
    })
}

/// `📊 收益统计已写入: ...` log line (uses jsnum::to_fixed semantics).
pub fn format_stats_written_line(stats: &ExperimentStats) -> String {
    let fixed = |x: f64, d: usize| -> String {
        jsnum::to_fixed(x, Some(&JsValue::Number(d as f64)))
            .unwrap_or_else(|_| "NaN".to_string())
    };
    let sign = |x: f64| if x >= 0.0 { "+" } else { "" };
    format!(
        "📊 收益统计已写入: {} 票 | 胜率 {}% | 净额 {}{} BNB | 收益率 {}{}%",
        stats.token_count,
        fixed(stats.win_rate, 1),
        sign(stats.bnb_change),
        fixed(stats.bnb_change, 4),
        sign(stats.total_return),
        fixed(stats.total_return, 2),
    )
}

/// `回测结束 stats 计算失败（终态不受影响）: message` (ERROR level).
pub fn format_stats_failure_line(message: &str) -> String {
    format!("回测结束 stats 计算失败（终态不受影响）: {}", message)
}

/// `console.error(\`计算实验统计数据失败 ${experimentId}:\`, error)` stderr text.
pub fn format_calculate_failure_message(experiment_id: &str) -> String {
    let _ = js_string_of(Some(&JsonValue::String(experiment_id.to_string())));
    format!("计算实验统计数据失败 {}:", experiment_id)
}

/// Full console.error line: `计算实验统计数据失败 <id>: Error: <message>`.
pub fn format_calculate_console_error(experiment_id: &str, error_name: &str, message: &str) -> String {
    format!("计算实验统计数据失败 {}: {}: {}", experiment_id, error_name, message)
}
