//! W2 kline + price refresh endpoints (`tick-kline-service` /
//! `price-refresh-service`).

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::js;
use crate::repo::{self, Query};

use super::entities::JsDate;
use super::experiment_data::{DataService, SignalsOptions, TokensOptions};
use super::experiments::load_experiment;

fn js_date_time(d: JsDate) -> f64 {
    match d {
        JsDate::Valid(ms) => ms,
        _ => f64::NAN,
    }
}

fn js_date_truthy(d: JsDate) -> bool {
    matches!(d, JsDate::Valid(_) | JsDate::Invalid)
}

pub fn get_kline(state: &WebAppState, req: &Request, id: &str) -> Response {
    let exp = match load_experiment(state, id) {
        Ok(Some(e)) => e,
        Ok(None) => return super::error_json(404, "实验不存在"),
        Err(err) => return super::error_json(500, &err.message),
    };
    let token_id = super::qv(req, "tokenId");
    let source = super::qv(req, "source").unwrap_or_else(|| Value::String("signals".to_string()));
    let mut target_address: Option<Value> = None;
    let mut target_symbol: Option<Value> = None;
    let svc = DataService::new(state);
    if token_id.as_ref().map(js::truthy).unwrap_or(false) {
        let tid = token_id.clone().unwrap_or(Value::Null);
        target_address = Some(tid.clone());
        let token_data = svc.get_token(id, &js::to_string_js(&tid));
        let sym = token_data
            .as_ref()
            .and_then(|t| t.get("token_symbol"))
            .filter(|v| js::truthy(v))
            .cloned()
            .unwrap_or_else(|| Value::String("Unknown".to_string()));
        target_symbol = Some(sym);
    } else {
        let tokens = svc.get_tokens(
            id,
            &TokensOptions {
                sort_by: Some("discovered_at".to_string()),
                sort_order: Some("asc".to_string()),
                limit: Some(1.0),
                ..Default::default()
            },
        );
        if tokens.is_empty() {
            let mut token_obj = Map::new();
            token_obj.insert("symbol".to_string(), Value::String("N/A".to_string()));
            token_obj.insert("address".to_string(), Value::Null);
            let time_range = super::obj_req(vec![
                ("start_date", Value::String("-".to_string())),
                ("end_date", Value::String("-".to_string())),
            ]);
            let body = super::obj_req(vec![
                ("success", Value::Bool(true)),
                ("kline_data", Value::Array(Vec::new())),
                ("signals", Value::Array(Vec::new())),
                ("trades_on_chart", Value::Array(Vec::new())),
                ("interval_minutes", Value::from(1)),
                ("token", Value::Object(token_obj)),
                ("time_range", time_range),
            ]);
            return super::json_response(200, &body);
        }
        let first = &tokens[0];
        if let Some(v) = first.get("token_address") {
            target_address = Some(v.clone());
        }
        if let Some(v) = first.get("token_symbol") {
            target_symbol = Some(v.clone());
        }
    }
    let blockchain = exp.blockchain.clone();
    let now_ms = state.clock.now_ms();
    let start_raw = super::qv(req, "startTime");
    let end_raw = super::qv(req, "endTime");
    let (start_ms, end_ms) = if start_raw.as_ref().map(js::truthy).unwrap_or(false)
        && end_raw.as_ref().map(js::truthy).unwrap_or(false)
    {
        (
            js::js_number(start_raw.as_ref()),
            js::js_number(end_raw.as_ref()),
        )
    } else if matches!(&exp.trading_mode, Some(Value::String(s)) if s == "backtest")
        && exp
            .config
            .get("backtest")
            .and_then(|b| b.get("startTime"))
            .map(js::truthy)
            .unwrap_or(false)
    {
        let bt = exp.config.get("backtest").cloned().unwrap_or(Value::Null);
        let s = js::date_get_time(js::prop(Some(&bt), "startTime"));
        let e = match js::prop(Some(&bt), "endTime") {
            Some(v) if js::truthy(v) => js::date_get_time(Some(v)),
            _ => now_ms,
        };
        (s, e)
    } else {
        let s = if js_date_truthy(exp.started_at) {
            js_date_time(exp.started_at)
        } else {
            js_date_time(exp.created_at)
        };
        let e = if js_date_truthy(exp.stopped_at) {
            js_date_time(exp.stopped_at)
        } else {
            now_ms
        };
        (s, e)
    };
    // getKline builds ISO strings before querying; invalid dates throw.
    let start_iso = match crate::time_fmt::iso_from_ms(start_ms) {
        Ok(s) => s,
        Err(_) => return super::error_json(500, "Invalid time value"),
    };
    let end_iso = match crate::time_fmt::iso_from_ms(end_ms) {
        Ok(s) => s,
        Err(_) => return super::error_json(500, "Invalid time value"),
    };

    // TickKlineService.getKline
    let mut ticks: Vec<Value> = Vec::new();
    let mut from = 0i64;
    let target_val = target_address.clone().unwrap_or(Value::Null);
    while ticks.len() < 50000 {
        let q = Query::select("wss_price_ticks", "price_usd, bnb_amount, block_time")
            .eq("token_address", target_val.clone())
            .eq("price_outlier", Value::Bool(false))
            .not_is_null("price_usd")
            .gte("block_time", Value::String(start_iso.clone()))
            .lte("block_time", Value::String(end_iso.clone()))
            .order("block_time", true)
            .range(from, from + 4999);
        let data = match repo::rows(state.db.as_ref(), q) {
            Ok(r) => r,
            Err(err) => {
                return super::error_json(
                    500,
                    &format!("查询 wss_price_ticks 失败: {}", err.message),
                );
            }
        };
        if data.is_empty() {
            break;
        }
        let len = data.len();
        ticks.extend(data);
        if len < 5000 {
            break;
        }
        from += 5000;
    }
    struct Bucket {
        start_ms: f64,
        open: f64,
        high: f64,
        low: f64,
        close: f64,
        volume: f64,
    }
    let mut buckets: Vec<Bucket> = Vec::new();
    for t in &ticks {
        let time_ms = js::date_get_time(t.get("block_time"));
        let bucket_start = (time_ms / 60000.0).floor() * 60000.0;
        let price = js::js_parse_float(t.get("price_usd"));
        if !price.is_finite() {
            continue;
        }
        let bnb = js::js_parse_float(t.get("bnb_amount"));
        let pos = buckets.iter().position(|b| {
            (b.start_ms == bucket_start) || (b.start_ms.is_nan() && bucket_start.is_nan())
        });
        match pos {
            None => {
                buckets.push(Bucket {
                    start_ms: bucket_start,
                    open: price,
                    high: price,
                    low: price,
                    close: price,
                    volume: if bnb.is_finite() { bnb } else { 0.0 },
                });
            }
            Some(i) => {
                let b = &mut buckets[i];
                if price > b.high {
                    b.high = price;
                }
                if price < b.low {
                    b.low = price;
                }
                b.close = price;
                if bnb.is_finite() {
                    b.volume += bnb;
                }
            }
        }
    }
    buckets.sort_by(|a, b| {
        let diff = a.start_ms - b.start_ms;
        if diff.is_nan() || diff == 0.0 {
            std::cmp::Ordering::Equal
        } else if diff < 0.0 {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        }
    });
    let mut kline_data: Vec<Value> = Vec::new();
    for b in &buckets {
        let datetime = match crate::time_fmt::iso_from_ms(b.start_ms) {
            Ok(s) => s,
            Err(_) => return super::error_json(500, "Invalid time value"),
        };
        let timestamp = (b.start_ms / 1000.0).floor();
        kline_data.push(super::obj_req(vec![
            ("timestamp", js::js_num_value(timestamp)),
            ("datetime", Value::String(datetime)),
            (
                "open_price",
                Value::String(richer_core::jsnum::number_to_string(b.open)),
            ),
            (
                "high_price",
                Value::String(richer_core::jsnum::number_to_string(b.high)),
            ),
            (
                "low_price",
                Value::String(richer_core::jsnum::number_to_string(b.low)),
            ),
            (
                "close_price",
                Value::String(richer_core::jsnum::number_to_string(b.close)),
            ),
            (
                "volume",
                Value::String(richer_core::jsnum::number_to_string(b.volume)),
            ),
        ]));
    }
    // signals only when source === 'signals'
    let signals_for_chart: Vec<Value> = if matches!(&source, Value::String(s) if s == "signals")
    {
        let rows = svc.fetch_signal_rows(
            id,
            &SignalsOptions {
                limit: 100.0,
                offset: 0.0,
                ..Default::default()
            },
        );
        let now_ms = state.clock.now_ms();
        rows.iter()
            .map(|r| super::entities::signal_to_json(r, state.ids.as_ref(), now_ms))
            .collect()
    } else {
        Vec::new()
    };
    let start_date = match js::iso_date_part(start_ms) {
        Some(s) => s,
        None => return super::error_json(500, "Invalid time value"),
    };
    let end_date = match js::iso_date_part(end_ms) {
        Some(s) => s,
        None => return super::error_json(500, "Invalid time value"),
    };
    let mut time_range = Map::new();
    time_range.insert("start_date".to_string(), Value::String(start_date));
    time_range.insert("end_date".to_string(), Value::String(end_date));
    time_range.insert(
        "start_timestamp".to_string(),
        js::js_num_value((start_ms / 1000.0).floor()),
    );
    time_range.insert(
        "end_timestamp".to_string(),
        js::js_num_value((end_ms / 1000.0).floor()),
    );
    if let (Some(first), Some(last)) = (kline_data.first(), kline_data.last()) {
        let f_ts = first.get("timestamp").and_then(Value::as_f64).unwrap_or(f64::NAN) * 1000.0;
        let l_ts = last.get("timestamp").and_then(Value::as_f64).unwrap_or(f64::NAN) * 1000.0;
        match (js::iso_date_part(f_ts), js::iso_date_part(l_ts)) {
            (Some(a), Some(b)) => {
                time_range.insert("data_start_date".to_string(), Value::String(a));
                time_range.insert("data_end_date".to_string(), Value::String(b));
            }
            _ => return super::error_json(500, "Invalid time value"),
        }
    }
    let mut token_obj = Map::new();
    if let Some(sym) = &target_symbol {
        token_obj.insert("symbol".to_string(), sym.clone());
    }
    if let Some(addr) = &target_address {
        token_obj.insert("address".to_string(), addr.clone());
    }
    token_obj.insert("blockchain".to_string(), blockchain);
    let body = super::obj_req(vec![
        ("success", Value::Bool(true)),
        ("kline_data", Value::Array(kline_data)),
        ("signals", Value::Array(signals_for_chart)),
        ("trades_on_chart", Value::Array(Vec::new())),
        ("interval_minutes", Value::from(1)),
        ("token", Value::Object(token_obj)),
        ("time_range", Value::Object(time_range)),
    ]);
    super::json_response(200, &body)
}

fn refresh_result(
    state: &WebAppState,
    id: &str,
) -> Result<Value, String> {
    let start_time = state.clock.now_ms();
    let tokens_q = Query::select("experiment_tokens", "token_address")
        .eq_str("experiment_id", id);
    let tokens = match repo::rows(state.db.as_ref(), tokens_q) {
        Ok(rows) => rows,
        Err(err) => {
            let duration = state.clock.now_ms() - start_time;
            return Ok(super::obj_req(vec![
                ("success", Value::Bool(false)),
                ("updated", Value::from(0)),
                ("failed", Value::from(0)),
                ("duration", js::js_num_value(duration)),
                (
                    "error",
                    Value::String(format!("获取代币列表失败: {}", err.message)),
                ),
            ]));
        }
    };
    if tokens.is_empty() {
        let duration = state.clock.now_ms() - start_time;
        return Ok(super::obj_req(vec![
            ("success", Value::Bool(true)),
            ("updated", Value::from(0)),
            ("failed", Value::from(0)),
            ("duration", js::js_num_value(duration)),
            (
                "message",
                Value::String("没有需要更新的代币".to_string()),
            ),
        ]));
    }
    let addresses: Vec<Value> = tokens
        .iter()
        .map(|t| t.get("token_address").cloned().unwrap_or(Value::Null))
        .collect();
    // getLatestPrices: sequential emission matches workers' address order.
    let mut prices: Vec<(String, Value)> = Vec::new();
    for addr in &addresses {
        let q = Query::select("wss_price_ticks", "price_usd, block_time")
            .eq("token_address", addr.clone())
            .eq("price_outlier", Value::Bool(false))
            .not_is_null("price_usd")
            .order("block_time", false)
            .limit(1);
        let rows = match repo::rows(state.db.as_ref(), q) {
            Ok(r) => r,
            Err(_) => continue,
        };
        if let Some(first) = rows.first() {
            let price = js::js_parse_float(first.get("price_usd"));
            let data = super::obj_req(vec![
                ("price", js::js_num_value(price)),
                (
                    "blockTime",
                    first.get("block_time").cloned().unwrap_or(Value::Null),
                ),
            ]);
            let key = js::to_string_js(addr);
            match prices.iter().position(|(k, _)| *k == key) {
                Some(i) => prices[i].1 = data,
                None => prices.push((key, data)),
            }
        }
    }
    if prices.is_empty() {
        let duration = state.clock.now_ms() - start_time;
        return Ok(super::obj_req(vec![
            ("success", Value::Bool(true)),
            ("updated", Value::from(0)),
            ("failed", Value::from(0)),
            ("duration", js::js_num_value(duration)),
            (
                "message",
                Value::String("无 tick 数据（代币尚无成交记录）".to_string()),
            ),
        ]));
    }
    let mut updated = 0i64;
    let mut failed = 0i64;
    for (addr, price_data) in &prices {
        let current = js::js_parse_float(price_data.get("price"));
        if current.is_nan() {
            continue;
        }
        let now_iso = js::now_iso(state.clock.as_ref());
        let patch = super::obj_req(vec![
            ("current_price_usd", js::js_num_value(current)),
            ("price_updated_at", Value::String(now_iso)),
        ]);
        let q = Query::update("experiment_tokens", patch)
            .eq_str("experiment_id", id)
            .eq_str("token_address", addr);
        match repo::exec(state.db.as_ref(), q) {
            Ok(_) => updated += 1,
            Err(_) => failed += 1,
        }
    }
    let duration = state.clock.now_ms() - start_time;
    Ok(super::obj_req(vec![
        ("success", Value::Bool(true)),
        ("updated", Value::from(updated)),
        ("failed", Value::from(failed)),
        ("duration", js::js_num_value(duration)),
        (
            "message",
            Value::String(format!("成功更新 {updated} 个代币价格")),
        ),
    ]))
}

pub fn refresh_prices(state: &WebAppState, id: &str) -> Response {
    let result = match refresh_result(state, id) {
        Ok(v) => v,
        Err(msg) => return super::error_json(500, &msg),
    };
    let success = matches!(result.get("success"), Some(Value::Bool(true)));
    if success {
        super::json_response(200, &result)
    } else {
        let err = result
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("价格刷新失败")
            .to_string();
        super::error_json(500, &err)
    }
}
