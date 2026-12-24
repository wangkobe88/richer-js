//! `writeBufferEnabled=false` observed semantics (W3 / spec §3.7 #7 / QA B6):
//! signal updates are silently dropped, TradeSignal/Trade direct saves,
//! ExperimentDataService saveToken/updateTokenStatus error swallowing, and
//! `_createPortfolioSnapshot` disabled vs buffered paths. Pure values + injected
//! sinks/logger; no DB/network/wall clock.

use serde_json::{json, Map, Value};

use richer_core::jsnum;

pub fn js_truthy_pub(v: &Value) -> bool { js_truthy(v) }

fn js_truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|x| x != 0.0 && !x.is_nan()).unwrap_or(false),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

fn truthy_field<'a>(obj: &'a Value, key: &str) -> Option<&'a Value> {
    obj.get(key).filter(|v| js_truthy(v))
}

fn to_iso_ms(ms: f64) -> String {
    crate::time_iso::to_iso_string(ms).unwrap_or_else(|_| "Invalid Date".to_string())
}

fn date_field_iso(v: Option<&Value>, fallback_ms: Option<f64>) -> String {
    match v {
        Some(x) if js_truthy(x) => {
            let ms = match x {
                Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
                Value::String(s) => crate::time_iso::js_date_parse_ms(s),
                other => {
                    let s = other.to_string();
                    crate::time_iso::js_date_parse_ms(&s)
                }
            };
            to_iso_ms(ms)
        }
        _ => to_iso_ms(fallback_ms.unwrap_or(f64::NAN)),
    }
}

fn number_to_string_val(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.as_f64().map(jsnum::number_to_string).unwrap_or_else(|| "NaN".to_string()),
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".to_string(),
        _ => v.to_string(),
    }
}

// ── 1) Engine signal update forwarding ──

#[derive(Debug, Clone, PartialEq)]
pub struct SignalUpdateCall {
    pub signal_id: String,
    pub update_data: Value,
}

pub fn buffer_signal_update(
    enabled: bool,
    calls: &mut Vec<SignalUpdateCall>,
    signal_id: &str,
    update_data: Value,
) {
    if signal_id.is_empty() || !enabled {
        return;
    }
    calls.push(SignalUpdateCall {
        signal_id: signal_id.to_string(),
        update_data,
    });
}

pub fn update_signal_status(
    enabled: bool,
    calls: &mut Vec<SignalUpdateCall>,
    signal_id: &str,
    status: &str,
    result: Option<&Value>,
) {
    let mut meta = Map::new();
    meta.insert("execution_status".into(), json!(status));
    if let Some(r) = result {
        if matches!(r, Value::Object(_)) {
            if let Some(m) = truthy_field(r, "message") {
                meta.insert("execution_reason".into(), m.clone());
            }
            if let Some(rr) = truthy_field(r, "reason") {
                meta.insert("execution_reason".into(), rr.clone());
            }
            if let Some(e) = truthy_field(r, "error") {
                meta.insert("execution_error".into(), e.clone());
            }
        }
    }
    let mut update = Map::new();
    update.insert("executed".into(), Value::Bool(status == "executed"));
    update.insert("metadata".into(), Value::Object(meta));
    buffer_signal_update(enabled, calls, signal_id, Value::Object(update));
}

pub fn update_signal_metadata(
    enabled: bool,
    calls: &mut Vec<SignalUpdateCall>,
    signal_id: &str,
    additional_metadata: Option<&Value>,
    direct_fields: Option<&Value>,
) {
    let Some(add) = additional_metadata else {
        return;
    };
    if !matches!(add, Value::Object(_)) {
        return;
    }
    let mut update = Map::new();
    update.insert("metadata".into(), add.clone());
    if let Some(Value::Object(df)) = direct_fields {
        if let Some(v) = df.get("gmgn_security_raw_data") {
            if !v.is_null() || df.get("gmgn_security_raw_data").is_some() {
                update.insert("gmgn_security_raw_data".into(), v.clone());
            }
        }
        if let Some(v) = df.get("gmgn_token_info_raw_data") {
            update.insert("gmgn_token_info_raw_data".into(), v.clone());
        }
    }
    buffer_signal_update(enabled, calls, signal_id, Value::Object(update));
}

// ── 2) TradeSignal / Trade direct save ──

pub trait EntityDbSink {
    /// `.from(table).insert([row]).select()` -> returns inserted row clone.
    fn insert_select(&mut self, table: &str, row: &Value) -> Result<Value, String>;
}

pub fn trade_signal_db_row(input: &Value, now_ms: f64) -> Value {
    let get = |k: &str| input.get(k);
    let signal_type = get("signalType").cloned().unwrap_or(Value::Null);
    let action = match truthy_field(input, "action") {
        Some(v) => v.clone(),
        None => match &signal_type {
            Value::String(s) => Value::String(s.to_lowercase()),
            _ => Value::Null,
        },
    };
    let mut m = Map::new();
    m.insert(
        "id".into(),
        get("id").cloned().unwrap_or(Value::Null),
    );
    m.insert(
        "experiment_id".into(),
        get("experimentId").cloned().unwrap_or(Value::Null),
    );
    m.insert(
        "token_address".into(),
        get("tokenAddress").cloned().unwrap_or(Value::Null),
    );
    m.insert(
        "token_symbol".into(),
        get("tokenSymbol").cloned().unwrap_or(Value::Null),
    );
    m.insert(
        "chain".into(),
        truthy_field(input, "chain").cloned().unwrap_or_else(|| json!("bsc")),
    );
    m.insert("signal_type".into(), signal_type);
    m.insert("action".into(), action);
    m.insert("confidence".into(), get("confidence").cloned().unwrap_or(Value::Null));
    m.insert("reason".into(), get("reason").cloned().unwrap_or(Value::Null));
    m.insert(
        "metadata".into(),
        match get("metadata") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => json!({}),
        },
    );
    m.insert(
        "gmgn_security_raw_data".into(),
        truthy_field(input, "gmgn_security_raw_data").cloned().unwrap_or(Value::Null),
    );
    m.insert(
        "gmgn_token_info_raw_data".into(),
        truthy_field(input, "gmgn_token_info_raw_data").cloned().unwrap_or(Value::Null),
    );
    m.insert(
        "executed".into(),
        truthy_field(input, "executed").cloned().unwrap_or(Value::Bool(false)),
    );
    m.insert(
        "created_at".into(),
        Value::String(date_field_iso(get("createdAt"), Some(now_ms))),
    );
    Value::Object(m)
}

pub fn trade_db_row(input: &Value, now_ms: f64) -> Value {
    let get = |k: &str| input.get(k);
    let opt_amount = |k: &str| -> Value {
        match truthy_field(input, k) {
            Some(v) => Value::String(number_to_string_val(v)),
            None => Value::Null,
        }
    };
    let timestamp_source = truthy_field(input, "createdAt").cloned().or_else(|| {
        input
            .get("metadata")
            .and_then(|m| m.get("timestamp"))
            .filter(|v| js_truthy(v))
            .cloned()
    });
    let created = month_or_now(timestamp_source.as_ref(), now_ms);
    let executed_at = match truthy_field(input, "executedAt") {
        Some(v) => Value::String(date_field_iso(Some(v), None)),
        None => Value::Null,
    };
    let mut m = Map::new();
    m.insert("id".into(), get("id").cloned().unwrap_or(Value::Null));
    m.insert("experiment_id".into(), get("experimentId").cloned().unwrap_or(Value::Null));
    m.insert(
        "signal_id".into(),
        truthy_field(input, "signalId").cloned().unwrap_or(Value::Null),
    );
    m.insert("token_address".into(), get("tokenAddress").cloned().unwrap_or(Value::Null));
    m.insert("token_symbol".into(), get("tokenSymbol").cloned().unwrap_or(Value::Null));
    m.insert(
        "token_id".into(),
        truthy_field(input, "tokenId").cloned().unwrap_or(Value::Null),
    );
    m.insert(
        "chain".into(),
        truthy_field(input, "chain").cloned().unwrap_or_else(|| json!("bsc")),
    );
    let direction = truthy_field(input, "tradeDirection")
        .or_else(|| truthy_field(input, "direction"))
        .cloned()
        .unwrap_or(Value::Null);
    m.insert("trade_direction".into(), direction);
    let status = truthy_field(input, "tradeStatus")
        .or_else(|| truthy_field(input, "status"))
        .cloned()
        .unwrap_or_else(|| json!("pending"));
    m.insert("trade_status".into(), status);
    m.insert("input_currency".into(), get("inputCurrency").cloned().unwrap_or(Value::Null));
    m.insert("output_currency".into(), get("outputCurrency").cloned().unwrap_or(Value::Null));
    m.insert("input_amount".into(), opt_amount("inputAmount"));
    m.insert("output_amount".into(), opt_amount("outputAmount"));
    m.insert("unit_price".into(), opt_amount("unitPrice"));
    m.insert(
        "success".into(),
        input.get("success").cloned().unwrap_or(Value::Bool(false)),
    );
    m.insert(
        "is_virtual_trade".into(),
        input
            .get("isVirtualTrade")
            .filter(|v| !v.is_null())
            .cloned()
            .unwrap_or(Value::Bool(true)),
    );
    m.insert("created_at".into(), Value::String(created));
    m.insert("executed_at".into(), executed_at);
    m.insert(
        "metadata".into(),
        match get("metadata") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => json!({}),
        },
    );
    Value::Object(m)
}

fn month_or_now(v: Option<&Value>, now_ms: f64) -> String {
    match v {
        Some(x) if js_truthy(x) => date_field_iso(Some(x), None),
        _ => to_iso_ms(now_ms),
    }
}

pub fn save_trade_signal(sink: &mut dyn EntityDbSink, input: &Value, now_ms: f64) -> Result<String, String> {
    let row = trade_signal_db_row(input, now_ms);
    let inserted = sink
        .insert_select("strategy_signals", &row)
        .map_err(|m| format!("保存信号失败: {}", m))?;
    Ok(inserted
        .get("id")
        .map(|v| v.as_str().map(|s| s.to_string()).unwrap_or_else(|| number_to_string_val(v)))
        .unwrap_or_default())
}

pub fn save_trade(sink: &mut dyn EntityDbSink, input: &Value, now_ms: f64) -> Result<String, String> {
    let row = trade_db_row(input, now_ms);
    let inserted = sink
        .insert_select("trades", &row)
        .map_err(|m| format!("保存交易失败: {}", m))?;
    Ok(inserted
        .get("id")
        .map(|v| v.as_str().map(|s| s.to_string()).unwrap_or_else(|| number_to_string_val(v)))
        .unwrap_or_default())
}

// ── 3) ExperimentDataService saveToken / updateTokenStatus ──

pub trait DataServiceBackend {
    fn insert_token(&mut self, row: &Value) -> Result<(), Value>;
    fn update_token_status(
        &mut self,
        experiment_id: &str,
        token_address: &str,
        payload: &Value,
    ) -> Result<(), Value>;
    fn log(&mut self, level: &str, args: Vec<Value>);
}

pub fn save_token(
    backend: &mut dyn DataServiceBackend,
    experiment_id: &str,
    token: &Value,
    now_ms: f64,
    _token_has_raw_api_data: bool,
) -> bool {
    let get = |k: &str| token.get(k);
    let mut m = Map::new();
    m.insert("experiment_id".into(), json!(experiment_id));
    m.insert(
        "token_address".into(),
        get("token").cloned().unwrap_or(Value::Null),
    );
    m.insert(
        "token_symbol".into(),
        truthy_field(token, "symbol").cloned().unwrap_or_else(|| json!("")),
    );
    m.insert(
        "blockchain".into(),
        truthy_field(token, "chain").cloned().unwrap_or_else(|| json!("bsc")),
    );
    m.insert(
        "platform".into(),
        truthy_field(token, "platform").cloned().unwrap_or_else(|| json!("fourmeme")),
    );
    m.insert(
        "data_source".into(),
        truthy_field(token, "data_source").cloned().unwrap_or(Value::Null),
    );
    let discovered_ms = match get("created_at") {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0) * 1000.0,
        Some(Value::String(s)) => crate::time_iso::js_date_parse_ms(s) * 1000.0,
        _ => f64::NAN,
    };
    m.insert(
        "discovered_at".into(),
        Value::String(to_iso_ms(discovered_ms)),
    );
    m.insert(
        "status".into(),
        truthy_field(token, "status").cloned().unwrap_or_else(|| json!("monitoring")),
    );
    if let Some(v) = truthy_field(token, "raw_api_data") {
        m.insert("raw_api_data".into(), v.clone());
    }
    if let Some(v) = truthy_field(token, "contract_security_raw_data") {
        m.insert("contract_security_raw_data".into(), v.clone());
    }
    if let Some(v) = truthy_field(token, "creator_address") {
        m.insert("creator_address".into(), v.clone());
    }
    let _ = now_ms;
    let row = Value::Object(m);
    match backend.insert_token(&row) {
        Ok(()) => true,
        Err(err) => {
            if err.get("code").and_then(|v| v.as_str()) == Some("23505") {
                return true;
            }
            backend.log(
                "error",
                vec![
                    json!("DataService"),
                    json!("保存代币失败:"),
                    json!({"details": err}),
                ],
            );
            false
        }
    }
}

pub fn update_token_status(
    backend: &mut dyn DataServiceBackend,
    experiment_id: &str,
    token_address: &str,
    status: &str,
    now_ms: f64,
) -> bool {
    let payload = json!({
        "status": status,
        "updated_at": to_iso_ms(now_ms),
    });
    match backend.update_token_status(experiment_id, token_address, &payload) {
        Ok(()) => true,
        Err(err) => {
            backend.log(
                "error",
                vec![
                    json!("DataService"),
                    json!("更新代币状态失败:"),
                    json!({"details": err}),
                ],
            );
            false
        }
    }
}

// ── 4) _createPortfolioSnapshot enabled/disabled ──

#[derive(Debug, Clone, Copy)]
pub struct SnapshotPortfolio {
    pub total_value: f64,
    pub cash_balance: f64,
    pub available_balance: f64,
    pub total_invested: f64,
    pub total_pnl: f64,
    pub positions_count: f64,
}

pub trait SnapshotBuffer {
    fn add_snapshot_insert(&mut self, row: &Value);
}

pub trait PortfolioDbSink {
    fn insert_snapshot(&mut self, row: &Value) -> Result<(), String>;
}

pub trait EngineLogSink {
    fn log(&mut self, level: &str, message: &str, payload: &Value);
}

fn or_zero_str(x: f64) -> String {
    jsnum::number_to_string(if x == 0.0 { 0.0 } else { x })
}

pub fn create_portfolio_snapshot(
    buffer_enabled: bool,
    buffer: Option<&mut dyn SnapshotBuffer>,
    db: &mut dyn PortfolioDbSink,
    logger: &mut dyn EngineLogSink,
    experiment_id: &str,
    loop_count: f64,
    portfolio: Option<&SnapshotPortfolio>,
    virtual_ts: Option<f64>,
    now_ms: f64,
) {
    let Some(p) = portfolio else {
        return;
    };
    let snapshot_ms = if buffer_enabled && buffer.is_some() {
        virtual_ts.unwrap_or(now_ms)
    } else {
        now_ms
    };
    let snapshot_time = to_iso_ms(snapshot_ms);
    let meta = crate::js_json::JsonValue::Object(vec![
        ("loop_count".into(), crate::js_json::JsonValue::Number(loop_count)),
        (
            "availableBalance".into(),
            crate::js_json::JsonValue::String(or_zero_str(p.available_balance)),
        ),
        (
            "totalInvested".into(),
            crate::js_json::JsonValue::String(or_zero_str(p.total_invested)),
        ),
        (
            "totalPnL".into(),
            crate::js_json::JsonValue::String(or_zero_str(p.total_pnl)),
        ),
        (
            "timestamp".into(),
            crate::js_json::JsonValue::String(snapshot_time.clone()),
        ),
    ]);
    let mut m = Map::new();
    m.insert("experiment_id".into(), json!(experiment_id));
    m.insert("snapshot_time".into(), json!(snapshot_time));
    m.insert("total_value".into(), json!(or_zero_str(p.total_value)));
    m.insert("total_value_change".into(), json!("0"));
    m.insert("total_value_change_percent".into(), json!("0"));
    m.insert("cash_balance".into(), json!(or_zero_str(p.cash_balance)));
    m.insert("cash_native_balance".into(), json!(or_zero_str(p.cash_balance)));
    m.insert(
        "total_portfolio_value_native".into(),
        json!(or_zero_str(p.total_value)),
    );
    m.insert("token_positions".into(), json!("[]"));
    m.insert(
        "positions_count".into(),
        serde_json::Number::from_f64(p.positions_count)
            .map(Value::Number)
            .unwrap_or(Value::Null),
    );
    m.insert(
        "metadata".into(),
        Value::String(meta.stringify()),
    );
    let row = Value::Object(m);
    if buffer_enabled {
        if let Some(b) = buffer {
            b.add_snapshot_insert(&row);
            return;
        }
    }
    match db.insert_snapshot(&row) {
        Err(msg) => logger.log(
            "error",
            "创建投资组合快照失败",
            &json!({"error": msg}),
        ),
        Ok(()) => logger.log(
            "info",
            "投资组合快照已创建",
            &json!({"totalValue": p.total_value, "totalPnL": p.total_pnl}),
        ),
    }
}
