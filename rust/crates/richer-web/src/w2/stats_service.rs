//! `ExperimentStatsService` (FIFO round replay) web adapter slice.

use serde_json::Value;

use crate::app::WebAppState;
use crate::js;
use crate::repo::{self, Query};

struct TokenPnL {
    return_rate: f64,
    total_spent: f64,
    total_received: f64,
    remaining_cost: f64,
}

fn js_or<'a>(a: Option<&'a Value>, b: Option<&'a Value>) -> Option<&'a Value> {
    match a {
        Some(v) if js::truthy(v) => Some(v),
        _ => b,
    }
}

fn exec_date_ms(v: Option<&Value>) -> f64 {
    match js_or(v, None) {
        Some(x) => js::date_get_time(Some(x)),
        None => 0.0,
    }
}

fn compare_trades(a: &Value, b: &Value) -> std::cmp::Ordering {
    let a_created = js::date_get_time(js_or(a.get("created_at"), a.get("executed_at")));
    let b_created = js::date_get_time(js_or(b.get("created_at"), b.get("executed_at")));
    let d1 = a_created - b_created;
    if !(d1.is_nan() || d1 == 0.0) {
        return if d1 < 0.0 {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        };
    }
    let a_exec = exec_date_ms(a.get("executed_at"));
    let b_exec = exec_date_ms(b.get("executed_at"));
    let d2 = a_exec - b_exec;
    if !(d2.is_nan() || d2 == 0.0) {
        return if d2 < 0.0 {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        };
    }
    let a_id = js::to_string_opt(a.get("id"));
    let b_id = js::to_string_opt(b.get("id"));
    js::string_cmp_js(&a_id, &b_id)
}

fn parse_float_or_zero(v: Option<&Value>) -> f64 {
    match v {
        Some(x) if js::truthy(x) => js::js_parse_float(Some(x)),
        _ => 0.0,
    }
}

fn js_strict_eq_opt(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => match (x, y) {
            (Value::Null, Value::Null) => true,
            (Value::Bool(p), Value::Bool(q)) => p == q,
            (Value::Number(p), Value::Number(q)) => match (p.as_f64(), q.as_f64()) {
                (Some(u), Some(v)) => u == v,
                _ => p == q,
            },
            (Value::String(p), Value::String(q)) => p == q,
            _ => false,
        },
        _ => false,
    }
}

fn calculate_token_pnl(token_address: Option<&Value>, trades: &[Value]) -> Option<TokenPnL> {
    let mut token_trades: Vec<&Value> = trades
        .iter()
        .filter(|t| {
            let addr_ok = js_strict_eq_opt(t.get("token_address"), token_address);
            let status_ok = matches!(t.get("status"), Some(Value::String(s)) if s == "success")
                || matches!(t.get("trade_status"), Some(Value::String(s)) if s == "success");
            addr_ok && status_ok
        })
        .collect();
    if token_trades.is_empty() {
        return None;
    }
    token_trades.sort_by(|a, b| compare_trades(a, b));
    struct BuyLot {
        amount: f64,
        cost: f64,
        #[allow(dead_code)]
        price: f64,
    }
    let mut queue: Vec<BuyLot> = Vec::new();
    let mut total_spent = 0.0f64;
    let mut total_received = 0.0f64;
    for trade in token_trades {
        let direction = js_or(
            js_or(trade.get("trade_direction"), trade.get("direction")),
            trade.get("action"),
        );
        let is_buy = matches!(direction, Some(Value::String(s)) if s == "buy" || s == "BUY");
        if is_buy {
            let input_amount = parse_float_or_zero(trade.get("input_amount"));
            let output_amount = parse_float_or_zero(trade.get("output_amount"));
            let unit_price = parse_float_or_zero(trade.get("unit_price"));
            if output_amount > 0.0 {
                queue.push(BuyLot {
                    amount: output_amount,
                    cost: input_amount,
                    price: unit_price,
                });
                total_spent += input_amount;
            }
        } else {
            let input_amount = parse_float_or_zero(trade.get("input_amount"));
            let output_amount = parse_float_or_zero(trade.get("output_amount"));
            let mut remaining = input_amount;
            while remaining > 0.0 && !queue.is_empty() {
                let oldest = &mut queue[0];
                let sell_amount = if remaining.is_nan() || oldest.amount.is_nan() {
                    f64::NAN
                } else if remaining <= oldest.amount {
                    remaining
                } else {
                    oldest.amount
                };
                let unit_cost = oldest.cost / oldest.amount;
                remaining -= sell_amount;
                oldest.amount -= sell_amount;
                oldest.cost -= unit_cost * sell_amount;
                if oldest.amount <= 0.00000001 {
                    queue.remove(0);
                }
            }
            total_received += output_amount;
        }
    }
    let mut remaining_cost = 0.0f64;
    for lot in &queue {
        remaining_cost += lot.cost;
    }
    let total_cost = if total_spent == 0.0 || total_spent.is_nan() {
        1.0
    } else {
        total_spent
    };
    let total_value = total_received + remaining_cost;
    let return_rate = ((total_value - total_cost) / total_cost) * 100.0;
    Some(TokenPnL {
        return_rate,
        total_spent,
        total_received,
        remaining_cost,
    })
}

pub fn calculate_experiment_stats(
    state: &WebAppState,
    experiment_id: &str,
) -> Result<Value, String> {
    // ExperimentStatsService.getTrades: fixed 1000-row pages, created_at asc.
    let page_size = 1000i64;
    let mut offset = 0i64;
    let mut all_data: Vec<Value> = Vec::new();
    loop {
        let q = Query::select("trades", "*")
            .eq_str("experiment_id", experiment_id)
            .range(offset, offset + page_size - 1)
            .order("created_at", true);
        match repo::rows(state.db.as_ref(), q) {
            Ok(data) => {
                if data.is_empty() {
                    break;
                }
                let len = data.len();
                all_data.extend(data);
                offset += page_size;
                if (len as i64) != page_size {
                    break;
                }
            }
            Err(err) => {
                let code = err.code.as_deref().unwrap_or("");
                if code == "42P01" || code == "PGRST116" {
                    return Ok(empty_stats(state));
                }
                return Err(format!("查询交易数据失败: {}", err.message));
            }
        }
    }
    if all_data.is_empty() {
        return Ok(empty_stats(state));
    }
    let mut token_addresses: Vec<Option<Value>> = Vec::new();
    for t in &all_data {
        let addr = t.get("token_address").cloned();
        if !token_addresses
            .iter()
            .any(|prev| js_strict_eq_opt(prev.as_ref(), addr.as_ref()))
        {
            token_addresses.push(addr);
        }
    }
    let mut returns: Vec<TokenPnL> = Vec::new();
    for addr in &token_addresses {
        if let Some(pnl) = calculate_token_pnl(addr.as_ref(), &all_data) {
            returns.push(pnl);
        }
    }
    let total_tokens = returns.len();
    let profit_count = returns.iter().filter(|t| t.return_rate > 0.0).count();
    let loss_count = returns.iter().filter(|t| t.return_rate < 0.0).count();
    let win_rate = if total_tokens > 0 {
        profit_count as f64 / total_tokens as f64 * 100.0
    } else {
        0.0
    };
    let mut total_spent = 0.0f64;
    let mut total_received = 0.0f64;
    for t in &returns {
        total_spent += t.total_spent;
        total_received += t.total_received + t.remaining_cost;
    }
    let total_return = if total_spent > 0.0 {
        (total_received - total_spent) / total_spent * 100.0
    } else {
        0.0
    };
    let bnb_change = total_received - total_spent;
    let calculated_at = js::now_iso(state.clock.as_ref());
    let mut map = serde_json::Map::new();
    map.insert("tokenCount".to_string(), Value::from(total_tokens));
    map.insert("profitCount".to_string(), Value::from(profit_count));
    map.insert("lossCount".to_string(), Value::from(loss_count));
    map.insert("winRate".to_string(), js::js_num_value(win_rate));
    map.insert("totalReturn".to_string(), js::js_num_value(total_return));
    map.insert("bnbChange".to_string(), js::js_num_value(bnb_change));
    map.insert("totalSpent".to_string(), js::js_num_value(total_spent));
    map.insert(
        "totalReceived".to_string(),
        js::js_num_value(total_received),
    );
    map.insert("calculatedAt".to_string(), Value::String(calculated_at));
    Ok(Value::Object(map))
}

fn empty_stats(state: &WebAppState) -> Value {
    let calculated_at = js::now_iso(state.clock.as_ref());
    let mut map = serde_json::Map::new();
    map.insert("tokenCount".to_string(), Value::from(0));
    map.insert("profitCount".to_string(), Value::from(0));
    map.insert("lossCount".to_string(), Value::from(0));
    map.insert("winRate".to_string(), Value::from(0));
    map.insert("totalReturn".to_string(), Value::from(0));
    map.insert("bnbChange".to_string(), Value::from(0));
    map.insert("totalSpent".to_string(), Value::from(0));
    map.insert("totalReceived".to_string(), Value::from(0));
    map.insert("calculatedAt".to_string(), Value::String(calculated_at));
    Value::Object(map)
}
