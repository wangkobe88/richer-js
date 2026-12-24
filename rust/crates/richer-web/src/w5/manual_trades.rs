//! Manual trade queue routes (spec §7.3 / M5 §4.8.9; JS
//! `src/web/routes/manual-trades.routes.js`). Web only writes command rows;
//! the experiment engine consumes them via 2s CAS polling.

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::js;
use crate::repo::{self, Query};
use crate::w2::ok_data;
use crate::w5::{body_prop_or_empty, number_opt_checked, or_empty_string_checked};
use richer_strategy::strategy::value::JsVal;

pub const AMOUNT_BNB_HARD_CAP: f64 = 100.0;
pub const CARDS_HARD_CAP: f64 = 1000.0;

fn is_evm_address_str(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() == 42
        && bytes[0] == b'0'
        && bytes[1] == b'x'
        && bytes[2..].iter().all(|b| b.is_ascii_hexdigit())
}

fn is_js_integer(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(x) if x.is_finite() && x.fract() == 0.0 => Some(*x),
        _ => None,
    }
}

pub fn create_manual_trade(state: &WebAppState, req: &Request, experiment_id: &str) -> Response {
    let token_raw = body_prop_or_empty(req, "tokenAddress");
    let token_str = match or_empty_string_checked(token_raw.as_ref()) {
        Ok(s) => s,
        Err(msg) => return crate::w2::error_json(500, &msg),
    };
    if !is_evm_address_str(&token_str) {
        return crate::w2::error_json(400, "tokenAddress 必须是 EVM 地址（0x + 40 hex）");
    }
    let direction = match body_prop_or_empty(req, "direction") {
        Some(JsVal::String(s)) if s == "buy" || s == "sell" => s,
        _ => {
            return crate::w2::error_json(400, "direction 必须是 'buy' 或 'sell'");
        }
    };

    // cards (undefined / null = absent)
    let cards_raw = body_prop_or_empty(req, "cards");
    let cards_present = matches!(&cards_raw, Some(v) if !matches!(v, JsVal::Null));
    let mut cards_val: Option<Value> = None;
    if let Some(v) = cards_raw.as_ref().filter(|_| cards_present) {
        let n = match is_js_integer(v) {
            Some(x) if x >= 1.0 && x <= CARDS_HARD_CAP => x,
            _ => {
                return crate::w2::error_json(
                    400,
                    "cards 必须是 [1, 1000] 整数（按卡张数）",
                );
            }
        };
        cards_val = Some(js::js_num_value(n));
    }

    let amount_raw = body_prop_or_empty(req, "amountBnb");
    let amount_present = matches!(&amount_raw, Some(v) if !matches!(v, JsVal::Null));
    let sell_raw = body_prop_or_empty(req, "sellPct");
    let sell_present = matches!(&sell_raw, Some(v) if !matches!(v, JsVal::Null));

    let mut amount_bnb_num: Option<Value> = None;
    let mut sell_pct_num: Option<Value> = Some(js::js_num_value(1.0));
    if direction == "buy" {
        if cards_present && amount_present {
            return crate::w2::error_json(
                400,
                "买入 amountBnb 与 cards 二选一（cards=按卡计价，amountBnb=显式金额）",
            );
        }
        if !cards_present {
            let n = match number_opt_checked(amount_raw.as_ref()) {
                Ok(n) => n,
                Err(msg) => return crate::w2::error_json(500, &msg),
            };
            if !(n > 0.0) {
                return crate::w2::error_json(
                    400,
                    "买入必填 amountBnb 或 cards（BNB 金额 >0 或按卡张数）",
                );
            }
            if n > AMOUNT_BNB_HARD_CAP {
                return crate::w2::error_json(
                    400,
                    "amountBnb 超过硬上限 100 BNB（手滑防线）",
                );
            }
            amount_bnb_num = Some(js::js_num_value(n));
        }
    } else if cards_present && sell_present {
        return crate::w2::error_json(
            400,
            "卖出 sellPct 与 cards 二选一（cards=按卡张数，sellPct=余仓比例）",
        );
    } else if sell_present {
        let n = match number_opt_checked(sell_raw.as_ref()) {
            Ok(n) => n,
            Err(msg) => return crate::w2::error_json(500, &msg),
        };
        if !(n > 0.0 && n <= 1.0) {
            return crate::w2::error_json(400, "sellPct 必须在 (0, 1]（余仓比例）");
        }
        sell_pct_num = Some(js::js_num_value(n));
    }
    // cards command: semantic carrier separation (other parameter column NULL).
    if cards_present {
        if direction == "buy" {
            amount_bnb_num = None;
        } else {
            sell_pct_num = None;
        }
    }

    // experiment lookup (experiment_name column, not name)
    let eq = Query::select("experiments", "id, experiment_name, trading_mode, status")
        .eq_str("id", experiment_id)
        .single();
    let exp = match repo::exec(state.db.as_ref(), eq) {
        Ok(resp) => resp
            .rows
            .into_iter()
            .next()
            .filter(js::truthy)
            .unwrap_or(Value::Null),
        Err(_) => Value::Null,
    };
    if !js::truthy(&exp) {
        return crate::w2::error_json(404, "实验不存在");
    }
    if matches!(exp.get("trading_mode"), Some(Value::String(s)) if s == "backtest") {
        let tm = js::to_string_opt(exp.get("trading_mode"));
        return crate::w2::error_json(
            400,
            &format!(
                "手工交易不支持 backtest 实验（当前 {tm}）——无实验进程消费者，命令将永久滞留"
            ),
        );
    }

    let token_addr_val = token_raw
        .as_ref()
        .and_then(js::jsval_to_value)
        .unwrap_or(Value::Null);
    let tok_q = Query::count_head_columns("experiment_tokens", "id")
        .eq_str("experiment_id", experiment_id)
        .eq("token_address", token_addr_val.clone());
    let token_count = match repo::exec(state.db.as_ref(), tok_q) {
        Ok(resp) => resp.count.unwrap_or(0),
        Err(err) => return crate::w2::error_json(500, &err.message),
    };
    if token_count == 0 {
        return crate::w2::error_json(
            400,
            "token 不在本实验代币池（引擎未发现过该票），拒绝落命令",
        );
    }

    let mut row = Map::new();
    row.insert(
        "experiment_id".to_string(),
        Value::String(experiment_id.to_string()),
    );
    row.insert("token_address".to_string(), token_addr_val);
    row.insert("direction".to_string(), Value::String(direction.clone()));
    row.insert(
        "amount_bnb".to_string(),
        if direction == "buy" {
            amount_bnb_num.unwrap_or(Value::Null)
        } else {
            Value::Null
        },
    );
    row.insert(
        "sell_pct".to_string(),
        if direction == "sell" {
            sell_pct_num.unwrap_or(Value::Null)
        } else {
            Value::Null
        },
    );
    row.insert(
        "cards".to_string(),
        cards_val.unwrap_or(Value::Null),
    );
    row.insert("status".to_string(), Value::String("pending".to_string()));

    let ins = Query::insert("manual_trade_requests", Value::Object(row))
        .select_after("id, status, requested_at, cards")
        .single();
    let inserted = match repo::exec(state.db.as_ref(), ins) {
        Ok(resp) => resp.rows.into_iter().next().unwrap_or(Value::Null),
        Err(err) => return crate::w2::error_json(500, &err.message),
    };
    let status_jv = match exp.get("status") {
        Some(v) => JsVal::from_json_value(v),
        None => JsVal::Undefined,
    };
    let warning = if matches!(&status_jv, JsVal::String(s) if s == "running") {
        Value::Null
    } else {
        let status = match status_jv.js_to_string_checked() {
            Ok(s) => s,
            Err(msg) => return crate::w2::error_json(500, &msg),
        };
        Value::String(format!(
            "实验当前状态 {status}（非 running）：命令将滞留 pending，实验启动后 10min 内消费或过期"
        ))
    };
    let body = crate::w2::obj_req(vec![
        ("success", Value::Bool(true)),
        ("data", inserted),
        ("warning", warning),
    ]);
    crate::w2::json_response(201, &body)
}

pub fn list_manual_trades(state: &WebAppState, experiment_id: &str) -> Response {
    const COLS: &str = "id, token_address, direction, amount_bnb, sell_pct, cards, status, requested_by, requested_at, executed_at, result, error";
    let q = Query::select("manual_trade_requests", COLS)
        .eq_str("experiment_id", experiment_id)
        .order("requested_at", false)
        .limit(50);
    match repo::rows(state.db.as_ref(), q) {
        Ok(rows) => ok_data(Value::Array(rows)),
        Err(err) => crate::w2::error_json(500, &err.message),
    }
}

fn set_lock(state: &WebAppState, req: &Request, experiment_id: &str, buy: bool) -> Response {
    let token_raw = body_prop_or_empty(req, "tokenAddress");
    let token_str = match or_empty_string_checked(token_raw.as_ref()) {
        Ok(s) => s,
        Err(msg) => return crate::w2::error_json(500, &msg),
    };
    if !is_evm_address_str(&token_str) {
        return crate::w2::error_json(400, "tokenAddress 必须是 EVM 地址（0x + 40 hex）");
    }
    let locked = match body_prop_or_empty(req, "locked") {
        Some(JsVal::Bool(b)) => b,
        _ => {
            let msg = if buy {
                "locked 必须是 boolean（true=禁止买入 / false=恢复买入）"
            } else {
                "locked 必须是 boolean（true=停止卖出 / false=恢复卖出）"
            };
            return crate::w2::error_json(400, msg);
        }
    };
    let token_addr_val = token_raw
        .as_ref()
        .and_then(js::jsval_to_value)
        .unwrap_or(Value::Null);
    let tok_q = Query::count_head_columns("experiment_tokens", "id")
        .eq_str("experiment_id", experiment_id)
        .eq("token_address", token_addr_val.clone());
    let token_count = match repo::exec(state.db.as_ref(), tok_q) {
        Ok(resp) => resp.count.unwrap_or(0),
        Err(err) => return crate::w2::error_json(500, &err.message),
    };
    if token_count == 0 {
        return crate::w2::error_json(400, "token 不在本实验代币池，拒绝写锁");
    }
    let (patch_key, select_cols) = if buy {
        ("manual_buy_locked", "token_address, manual_buy_locked")
    } else {
        ("manual_sell_locked", "token_address, manual_sell_locked")
    };
    let mut patch = Map::new();
    patch.insert(patch_key.to_string(), Value::Bool(locked));
    let q = Query::update("experiment_tokens", Value::Object(patch))
        .eq_str("experiment_id", experiment_id)
        .eq("token_address", token_addr_val)
        .select_after(select_cols)
        .single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(resp) => ok_data(resp.rows.into_iter().next().unwrap_or(Value::Null)),
        Err(err) => crate::w2::error_json(500, &err.message),
    }
}

pub fn set_manual_sell_lock(state: &WebAppState, req: &Request, experiment_id: &str) -> Response {
    set_lock(state, req, experiment_id, false)
}

pub fn set_manual_buy_lock(state: &WebAppState, req: &Request, experiment_id: &str) -> Response {
    set_lock(state, req, experiment_id, true)
}
