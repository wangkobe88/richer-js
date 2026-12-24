//! `scripts/buy-point/mine-ladder.mjs` (BP3 ladder trigger mining): replay
//! `richer-fa` over per-token chain-ordered ticks and record each ladder leg's
//! first hit. Zero DB/network; pure in-memory.

use std::sync::{Arc, Mutex};

use richer_analysis::jsutil::{js_add, prop, to_num};
use richer_analysis::jstime::{date_parse_value, to_iso_string};
use richer_analysis::v8_sort::v8_sort_by;
use richer_fa::types::{FactorValue, FaTick, ProcessOptions, TimeMs, TokenInfo};
use richer_fa::{FaConfig, FactorAggregator, FactorMap, SharedFaState};
use richer_strategy::condition_evaluator::{ConditionEvaluator, ConditionInput};
use richer_strategy::{FactorResults, JsVal, JsValue};

pub const FACTOR_DIGEST_KEYS: [&str; 9] = [
    "tradeCount",
    "buyVolumeBnb",
    "holdersExDust",
    "recentBlockDropPct",
    "marketCap",
    "mcapFromPeakPct",
    "quietSpanMs",
    "quietSurgeBuyBnb",
    "quietSurgeSec",
];

fn obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(entries)
}

fn arr_of(v: &JsVal) -> &[JsVal] {
    match v {
        JsVal::Array(a) => a.as_slice(),
        _ => &[],
    }
}

fn num_or_zero(v: &JsVal) -> f64 {
    let n = to_num(v);
    if n.is_nan() || n == 0.0 {
        0.0
    } else {
        n
    }
}

fn str_opt(v: &JsVal) -> Option<String> {
    match v {
        JsVal::String(s) => Some(s.clone()),
        _ => None,
    }
}

fn num_to_i64(v: &JsVal) -> Option<i64> {
    match v {
        JsVal::Number(n) if n.is_finite() => Some(*n as i64),
        JsVal::String(s) => {
            let n = to_num(v);
            if n.is_finite() {
                Some(n as i64)
            } else {
                let _ = s;
                None
            }
        }
        _ => {
            let n = to_num(v);
            if matches!(v, JsVal::Undefined | JsVal::Null) {
                None
            } else if n.is_finite() {
                Some(n as i64)
            } else {
                None
            }
        }
    }
}

fn jsval_to_core_jv(v: &JsVal) -> richer_core::jsnum::JsValue {
    use richer_core::jsnum::JsValue as CV;
    match v {
        JsVal::Undefined => CV::Undefined,
        JsVal::Null => CV::Null,
        JsVal::Bool(b) => CV::Bool(*b),
        JsVal::Number(x) => CV::Number(*x),
        JsVal::String(s) => CV::Str(s.clone()),
        JsVal::Array(items) => CV::Array(items.iter().map(jsval_to_core_jv).collect()),
        JsVal::Object(entries) => CV::Object(
            entries
                .iter()
                .map(|(k, val)| (k.clone(), jsval_to_core_jv(val)))
                .collect(),
        ),
    }
}

/// `rowToTick(row)` (BacktestEngine :812 shape) → `FaTick`.
pub fn row_to_tick(row: &JsVal) -> FaTick {
    let trade_type = match prop(row, "trade_type") {
        JsVal::String(s) => Some(richer_core::jsnum::JsValue::Str(s)),
        other => Some(jsval_to_core_jv(&other)),
    };
    let price_outlier = {
        let v = prop(row, "price_outlier");
        Some(v.js_truthy())
    };
    FaTick {
        token_address: match prop(row, "token_address") {
            JsVal::String(s) => s,
            _ => String::new(),
        },
        trade_type,
        trader_address: str_opt(&prop(row, "trader_address")),
        sender_address: {
            let v = prop(row, "sender_address");
            if v.js_truthy() {
                str_opt(&v)
            } else {
                None
            }
        },
        price_bnb: to_num(&prop(row, "price_bnb")),
        price_usd: None,
        bnb_amount: num_or_zero(&prop(row, "bnb_amount")),
        token_amount: num_or_zero(&prop(row, "token_amount")),
        offers: None,
        funds_bnb: None,
        block_number: num_to_i64(&prop(row, "block_number")),
        timestamp: {
            let ts = date_parse_value(&prop(row, "block_time"));
            if ts.is_finite() {
                Some(ts as TimeMs)
            } else {
                Some(f64::NAN)
            }
        },
        tx_hash: str_opt(&prop(row, "tx_hash")),
        log_index: num_to_i64(&prop(row, "log_index")),
        platform: {
            let v = prop(row, "platform");
            if v.js_truthy() {
                str_opt(&v)
            } else {
                None
            }
        },
        quote_token: None,
        price_outlier,
        price_accepted: None,
        vt: None,
    }
}

fn factor_value_to_jsval(v: Option<&FactorValue>) -> JsVal {
    match v {
        None => JsVal::Undefined,
        Some(FactorValue::Number(x)) => JsVal::Number(*x),
        Some(FactorValue::Bool(b)) => JsVal::Bool(*b),
        Some(FactorValue::Str(s)) => JsVal::String((*s).to_string()),
        Some(FactorValue::StrOwned(s)) => JsVal::String(s.clone()),
        Some(FactorValue::Null) => JsVal::Null,
        Some(FactorValue::Undefined) => JsVal::Undefined,
    }
}

fn factor_value_to_jsvalue(v: &FactorValue) -> JsValue {
    match v {
        FactorValue::Number(x) => JsValue::Number(*x),
        FactorValue::Bool(b) => JsValue::Bool(*b),
        FactorValue::Str(s) => JsValue::String((*s).to_string()),
        FactorValue::StrOwned(s) => JsValue::String(s.clone()),
        FactorValue::Null => JsValue::Null,
        FactorValue::Undefined => JsValue::Undefined,
    }
}

fn factor_map_to_results(fm: &FactorMap) -> FactorResults {
    let entries: Vec<(JsValue, JsValue)> = fm
        .fields
        .iter()
        .map(|(k, v)| (JsValue::String(k.to_string()), factor_value_to_jsvalue(v)))
        .collect();
    FactorResults::Map(entries)
}

fn js_num_cmp(diff: f64) -> std::cmp::Ordering {
    if diff.is_nan() {
        std::cmp::Ordering::Equal
    } else if diff < 0.0 {
        std::cmp::Ordering::Less
    } else if diff > 0.0 {
        std::cmp::Ordering::Greater
    } else {
        std::cmp::Ordering::Equal
    }
}

fn or_diff(parts: &[f64]) -> f64 {
    for &d in parts {
        if !d.is_nan() && d != 0.0 {
            return d;
        }
    }
    0.0
}

struct PendingLeg {
    leg_id: JsVal,
    priority: JsVal,
    condition: JsVal,
    ast: std::sync::Arc<richer_strategy::Ast>,
}

/// `mineLadderPoints({rowsAsc, meta, legs, factorParams})`.
/// `factor_params` is the raw JS `factorParams` object (JSON-value form, optional).
pub fn mine_ladder_points(
    rows_asc: &JsVal,
    meta: &JsVal,
    legs: &JsVal,
    factor_params: Option<&serde_json::Value>,
) -> Result<JsVal, String> {
    let rows = arr_of(rows_asc);
    let leg_items = arr_of(legs);
    if rows.is_empty() || leg_items.is_empty() {
        return Ok(JsVal::array(Vec::new()));
    }
    let first_token = prop(&rows[0], "token_address");
    if !first_token.js_truthy() {
        return Err(
            "mineLadderPoints: ticks 行缺 token_address 字段（拉取列漏列会让 processTick 全行静默跳过=因子恒零）——检查 TICK_COLS"
                .to_string(),
        );
    }
    let addr_v = {
        let a = prop(meta, "address");
        if a.js_truthy() {
            a
        } else {
            prop(&rows[0], "token_address")
        }
    };
    let addr = if addr_v.js_truthy() {
        addr_v.js_to_string().to_lowercase()
    } else {
        String::new()
    };

    let config_json = match factor_params {
        Some(fp) => serde_json::json!({"fourmemeWs": {"factorParams": fp}}),
        None => serde_json::json!({}),
    };
    let cfg = FaConfig::from_json(&config_json);
    let mut fa = FactorAggregator::new_simple(cfg, Arc::new(Mutex::new(SharedFaState::default())));
    let ev = ConditionEvaluator::new();
    let first_bt = date_parse_value(&prop(&rows[0], "block_time"));
    let created_raw = {
        let c = prop(meta, "createdAt");
        if c.js_truthy() {
            date_parse_value(&c)
        } else {
            first_bt
        }
    };
    let created_at_ms = if created_raw.is_finite() {
        created_raw
    } else {
        first_bt
    };
    let total_supply = num_or_zero(&prop(meta, "totalSupply"));
    let symbol = match prop(meta, "symbol") {
        JsVal::String(s) if !s.is_empty() => Some(s),
        other if other.js_truthy() => Some(other.js_to_string()),
        _ => None,
    };
    let creator = {
        let v = prop(meta, "creatorAddress");
        if v.js_truthy() {
            str_opt(&v)
        } else {
            None
        }
    };
    let platform = {
        let v = prop(meta, "platform");
        if v.js_truthy() {
            str_opt(&v)
        } else {
            None
        }
    };
    fa.register_token(
        &addr,
        &TokenInfo {
            created_at_ms: Some(created_at_ms),
            total_supply: Some(total_supply),
            name: None,
            symbol,
            creator_address: creator,
            create_tx_hash: None,
            platform,
            launch_price_bnb: None,
            graduation_threshold_bnb: None,
        },
        created_at_ms,
    );

    let mut pending: Vec<PendingLeg> = Vec::new();
    for leg in leg_items {
        let leg_id = prop(leg, "id");
        let cond_v = prop(leg, "condition");
        let cond_str = match &cond_v {
            JsVal::String(s) => s.clone(),
            _ => {
                return Err(format!(
                    "ladder 腿条件解析失败 {}: expected condition to be a string",
                    leg_id.js_to_string()
                ))
            }
        };
        let ast = match ev.parse_condition(&cond_str) {
            Ok(a) => a,
            Err(e) => {
                return Err(format!(
                    "ladder 腿条件解析失败 {}: {}",
                    leg_id.js_to_string(),
                    e.message()
                ))
            }
        };
        pending.push(PendingLeg {
            leg_id,
            priority: prop(leg, "priority"),
            condition: cond_v,
            ast,
        });
    }

    let mut hits: Vec<JsVal> = Vec::new();
    for (i, row) in rows.iter().enumerate() {
        if pending.is_empty() {
            break;
        }
        let ts = date_parse_value(&prop(row, "block_time"));
        if !ts.is_finite() {
            continue;
        }
        let tick = row_to_tick(row);
        if let Err(e) =
            fa.process_tick(&tick, ProcessOptions { emit_factors: false, defer_wallet: false })
        {
            return Err(e.message());
        }
        let factors = match fa.build_factor_map(&addr, ts) {
            Some(f) => f,
            None => continue,
        };
        let results = factor_map_to_results(&factors);
        let mut j = pending.len();
        while j > 0 {
            j -= 1;
            let pass = match ev.evaluate(ConditionInput::Ast(&pending[j].ast), &results) {
                Ok(true) => true,
                _ => false,
            };
            if !pass {
                continue;
            }
            let leg = pending.remove(j);
            let current_price = match factors.get("currentPriceBnb") {
                Some(FactorValue::Number(x)) => JsVal::Number(*x),
                Some(FactorValue::Null) | Some(FactorValue::Undefined) | None => JsVal::Null,
                Some(other) => factor_value_to_jsval(Some(other)),
            };
            let ts_iso = to_iso_string(ts).unwrap_or_default();
            let digest = obj(
                FACTOR_DIGEST_KEYS
                    .iter()
                    .map(|k| (*k, factor_value_to_jsval(factors.get(k))))
                    .collect(),
            );
            hits.push(obj(vec![
                ("legId", leg.leg_id),
                ("priority", leg.priority),
                ("condition", leg.condition),
                ("tsIso", JsVal::String(ts_iso)),
                ("rowBlockTime", prop(row, "block_time")),
                ("anchorTickCount", JsVal::Number((i + 1) as f64)),
                ("priceBnb", current_price),
                ("factors", digest),
            ]));
        }
    }
    v8_sort_by(&mut hits, |a, b| {
        let ta = date_parse_value(&prop(a, "tsIso"));
        let tb = date_parse_value(&prop(b, "tsIso"));
        let d_ts = ta - tb;
        let pa = to_num(&prop(a, "priority"));
        let pb = to_num(&prop(b, "priority"));
        let d_pr = pa - pb;
        js_num_cmp(or_diff(&[d_ts, d_pr]))
    });
    Ok(JsVal::array(hits))
}

#[allow(dead_code)]
fn _keep_js_add(a: &JsVal, b: &JsVal) -> JsVal {
    js_add(a, b)
}
