//! Entity mappings mirroring `src/trading-engine/entities/{Experiment,Trade,TradeSignal}.js`
//! (`toJSON` shapes + documented DB quirks B3 / OQ-13).

use serde_json::{Map, Value};

use crate::ids::IdGenerator;
use crate::js::{self, date_get_time, iso_or_null};
use richer_strategy::strategy::value::JsVal;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum JsDate {
    Undefined,
    Null,
    Valid(f64),
    Invalid,
}

impl JsDate {
    fn from_truthy_row(v: Option<&Value>) -> Self {
        match v {
            Some(x) if js::truthy(x) => {
                let ms = date_get_time(Some(x));
                if ms.is_nan() {
                    JsDate::Invalid
                } else {
                    JsDate::Valid(ms)
                }
            }
            _ => JsDate::Null,
        }
    }

    fn from_unconditional_row(v: Option<&Value>) -> Self {
        let ms = match v {
            None => f64::NAN,
            Some(Value::Null) => 0.0,
            Some(x) => date_get_time(Some(x)),
        };
        if ms.is_nan() {
            JsDate::Invalid
        } else {
            JsDate::Valid(ms)
        }
    }

    fn to_json(self) -> Option<Value> {
        match self {
            JsDate::Undefined => None,
            JsDate::Null => Some(Value::Null),
            JsDate::Invalid => Some(Value::Null),
            JsDate::Valid(ms) => Some(iso_or_null(ms)),
        }
    }

    fn get_time(self) -> f64 {
        match self {
            JsDate::Undefined | JsDate::Null => f64::NAN,
            JsDate::Invalid => f64::NAN,
            JsDate::Valid(ms) => ms,
        }
    }

    fn truthy(self) -> bool {
        !matches!(self, JsDate::Undefined | JsDate::Null)
    }
}

#[derive(Debug, Clone)]
pub struct Experiment {
    pub id: Value,
    pub experiment_name: Option<Value>,
    pub experiment_description: Option<Value>,
    pub status: Value,
    pub config: Value,
    pub stats: Value,
    pub trading_mode: Option<Value>,
    pub strategy_type: Value,
    pub blockchain: Value,
    pub kline_type: Value,
    pub started_at: JsDate,
    pub stopped_at: JsDate,
    pub created_at: JsDate,
    pub updated_at: JsDate,
}

fn falsy_to_default(v: Option<&Value>, default: Value) -> Value {
    match v {
        Some(x) if js::truthy(x) => x.clone(),
        _ => default,
    }
}

fn or_default(v: Option<&Value>, default: &str) -> Value {
    match v {
        Some(x) if js::truthy(x) => x.clone(),
        _ => Value::String(default.to_string()),
    }
}

/// Raw JS value-model inputs from `POST /api/experiments` for
/// `Experiment.fromConfig`: carries `±Infinity` natively so truthiness and
/// `String()` coercion match JS before values are serialized (`Infinity` → null)
/// at the response/DB boundary.
pub struct CreateFieldsJs<'a> {
    pub name: Option<&'a JsVal>,
    pub description: Option<&'a JsVal>,
    pub kline_type: Option<&'a JsVal>,
    pub trading_mode: Option<&'a JsVal>,
}

impl Experiment {
    /// `Experiment.fromDatabaseFormat(dbRow)`: DB `started_at` null/falsy falls
    /// back to `new Date()` in the constructor (now = injected clock).
    pub fn from_db_row(row: &Value, now_ms: f64) -> Self {
        let get = |k: &str| row.get(k);
        let config = falsy_to_default(get("config"), Value::Object(Map::new()));
        let stats = match get("stats") {
            Some(x) if js::truthy(x) => x.clone(),
            _ => Value::Null,
        };
        let status = or_default(get("status"), "initializing");
        let strategy_type = or_default(get("strategy_type"), "fourmeme_earlyreturn");
        let blockchain = or_default(get("blockchain"), "bsc");
        let kline_type = or_default(get("kline_type"), "1m");
        let created_at = JsDate::from_unconditional_row(get("created_at"));
        let updated_src = match get("updated_at") {
            Some(x) if js::truthy(x) => Some(x),
            _ => get("created_at"),
        };
        let updated_at = JsDate::from_unconditional_row(updated_src);
        let id = match get("id") {
            Some(x) if js::truthy(x) => x.clone(),
            _ => Value::Null,
        };
        Self {
            id,
            experiment_name: get("experiment_name").cloned(),
            experiment_description: get("experiment_description").cloned(),
            status,
            config,
            stats,
            trading_mode: get("trading_mode").cloned(),
            strategy_type,
            blockchain,
            kline_type,
            started_at: match get("started_at") {
                Some(x) if js::truthy(x) => JsDate::from_truthy_row(Some(x)),
                _ => JsDate::Valid(now_ms),
            },
            stopped_at: JsDate::from_truthy_row(get("stopped_at")),
            created_at,
            updated_at,
        }
    }

    /// `Experiment.fromConfig(config, tradingMode)` (returns `Err` with the
    /// V8 TypeError message when fallback naming hits a non-string tradingMode).
    pub fn from_config(config: &Value, trading_mode: Option<&Value>) -> Result<Self, String> {
        let config_name = js::prop(Some(config), "name");
        let experiment_name = if js::truthy_opt(config_name) {
            Some(config_name.cloned().unwrap_or(Value::Null))
        } else {
            let tm = match trading_mode {
                Some(Value::String(s)) => s,
                Some(Value::Null) => {
                    return Err(
                        "Cannot read properties of null (reading 'charAt')".to_string()
                    )
                }
                None => {
                    return Err(
                        "Cannot read properties of undefined (reading 'charAt')".to_string(),
                    )
                }
                Some(_) => return Err("tradingMode.charAt is not a function".to_string()),
            };
            let capitalized = if tm.is_empty() {
                String::new()
            } else {
                let mut it = tm.chars();
                match it.next() {
                    Some(ch) => ch.to_uppercase().collect::<String>() + it.as_str(),
                    None => String::new(),
                }
            };
            Some(Value::String(format!(
                "{capitalized} Trading Experiment"
            )))
        };
        let experiment_description = match js::prop(Some(config), "description") {
            Some(x) if js::truthy(x) => Some(x.clone()),
            _ => Some(Value::String(format!(
                "Fourmeme {} trading experiment",
                js::to_string_opt(trading_mode)
            ))),
        };
        let kline_type = or_default(
            js::prop(Some(config), "kline_type"),
            "1m",
        );
        // Constructor timestamps: startedAt = data.startedAt || new Date()
        let now = 0.0; // replaced by caller via `from_config_at`
        Ok(Self {
            id: Value::Null,
            experiment_name,
            experiment_description,
            status: Value::String("initializing".to_string()),
            config: config.clone(),
            stats: Value::Null,
            trading_mode: trading_mode.cloned(),
            strategy_type: Value::String("fourmeme_earlyreturn".to_string()),
            blockchain: or_default(js::prop(Some(config), "blockchain"), "bsc"),
            kline_type,
            started_at: JsDate::Valid(now),
            stopped_at: JsDate::Undefined,
            created_at: JsDate::Valid(now),
            updated_at: JsDate::Valid(now),
        })
    }

    pub fn from_config_at(
        config: &Value,
        trading_mode: Option<&Value>,
        now_ms: f64,
        id: String,
    ) -> Result<Self, String> {
        let mut exp = Self::from_config(config, trading_mode)?;
        exp.id = Value::String(id);
        exp.started_at = JsDate::Valid(now_ms);
        exp.created_at = JsDate::Valid(now_ms);
        exp.updated_at = JsDate::Valid(now_ms);
        Ok(exp)
    }

    /// `Experiment.fromConfig(config, tradingMode)` driven by the raw JS value
    /// model (`JsVal`) so `1e400` (`Infinity`) truthiness / `String()` coercion
    /// match JS; stored/response values use JSON.stringify semantics (null).
    pub fn from_config_at_js(
        config: &Value,
        fields: &CreateFieldsJs<'_>,
        now_ms: f64,
        id: String,
    ) -> Result<Self, String> {
        let experiment_name = if fields.name.map(js::truthy_js).unwrap_or(false) {
            Some(
                fields
                    .name
                    .and_then(js::jsval_to_value)
                    .unwrap_or(Value::Null),
            )
        } else {
            let tm = match fields.trading_mode {
                Some(JsVal::String(s)) => s,
                Some(JsVal::Null) => {
                    return Err(
                        "Cannot read properties of null (reading 'charAt')".to_string()
                    )
                }
                None => {
                    return Err(
                        "Cannot read properties of undefined (reading 'charAt')".to_string(),
                    )
                }
                Some(_) => return Err("tradingMode.charAt is not a function".to_string()),
            };
            let capitalized = if tm.is_empty() {
                String::new()
            } else {
                let mut it = tm.chars();
                match it.next() {
                    Some(ch) => ch.to_uppercase().collect::<String>() + it.as_str(),
                    None => String::new(),
                }
            };
            Some(Value::String(format!(
                "{capitalized} Trading Experiment"
            )))
        };
        let experiment_description = match fields.description {
            Some(v) if js::truthy_js(v) => {
                Some(js::jsval_to_value(v).unwrap_or(Value::Null))
            }
            _ => {
                // JS template `${tradingMode}` invokes ToPrimitive (throws for
                // own non-callable `toString`, after `fromConfig` ran post-pack-select).
                let tm_str = js::to_string_opt_js_checked(fields.trading_mode)?;
                Some(Value::String(format!(
                    "Fourmeme {tm_str} trading experiment"
                )))
            }
        };
        let kline_type = match fields.kline_type {
            Some(v) if js::truthy_js(v) => js::jsval_to_value(v).unwrap_or(Value::Null),
            _ => Value::String("1m".to_string()),
        };
        Ok(Self {
            id: Value::String(id),
            experiment_name,
            experiment_description,
            status: Value::String("initializing".to_string()),
            config: config.clone(),
            stats: Value::Null,
            trading_mode: fields.trading_mode.and_then(js::jsval_to_value),
            strategy_type: Value::String("fourmeme_earlyreturn".to_string()),
            blockchain: or_default(js::prop(Some(config), "blockchain"), "bsc"),
            kline_type,
            started_at: JsDate::Valid(now_ms),
            stopped_at: JsDate::Undefined,
            created_at: JsDate::Valid(now_ms),
            updated_at: JsDate::Valid(now_ms),
        })
    }

    /// `validate()` → error list (empty = valid).
    pub fn validate(&self) -> Vec<String> {
        self.validate_with_js_truthiness(
            js::truthy_opt(self.experiment_name.as_ref()),
            js::truthy_opt(self.trading_mode.as_ref()),
            js::truthy(&self.kline_type),
        )
    }

    /// `validate()` with explicit JS-side truthiness for the fields where a
    /// non-finite request number (`1e400` → `Infinity`) is truthy in JS but
    /// stored as JSON `null` in the value model.
    pub fn validate_with_js_truthiness(
        &self,
        experiment_name_truthy: bool,
        trading_mode_truthy: bool,
        kline_type_truthy: bool,
    ) -> Vec<String> {
        let mut errors = Vec::new();
        if !experiment_name_truthy {
            errors.push("experimentName is required".to_string());
        }
        if !trading_mode_truthy {
            errors.push("tradingMode is required".to_string());
        }
        if !js::truthy(&self.strategy_type) {
            errors.push("strategyType is required".to_string());
        }
        if !js::truthy(&self.blockchain) {
            errors.push("blockchain is required".to_string());
        }
        if !kline_type_truthy {
            errors.push("klineType is required".to_string());
        }
        let tm_ok = matches!(self.trading_mode.as_ref(), Some(Value::String(s))
            if s == "virtual" || s == "live" || s == "backtest");
        if !tm_ok {
            errors.push("tradingMode must be one of: virtual, live, backtest".to_string());
        }
        let status_ok = matches!(&self.status, Value::String(s)
            if s == "initializing" || s == "running" || s == "completed" || s == "failed" || s == "stopped");
        if !status_ok {
            errors.push(
                "status must be one of: initializing, running, completed, failed, stopped"
                    .to_string(),
            );
        }
        let kline_ok = matches!(&self.kline_type, Value::String(s) if matches!(s.as_str(), "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d"));
        if !kline_ok {
            errors.push(
                "klineType must be one of: 1m, 5m, 15m, 30m, 1h, 4h, 1d".to_string(),
            );
        }
        errors
    }

    /// `toDatabaseFormat()` for create (experiment timestamps ISO or null).
    pub fn to_database_format(&self) -> Value {
        let mut obj = Map::new();
        obj.insert("id".to_string(), self.id.clone());
        obj.insert(
            "experiment_name".to_string(),
            self.experiment_name.clone().unwrap_or(Value::Null),
        );
        if let Some(desc) = &self.experiment_description {
            obj.insert("experiment_description".to_string(), desc.clone());
        } else {
            obj.insert("experiment_description".to_string(), Value::Null);
        }
        obj.insert("status".to_string(), self.status.clone());
        obj.insert("config".to_string(), self.config.clone());
        obj.insert("stats".to_string(), self.stats.clone());
        obj.insert(
            "trading_mode".to_string(),
            self.trading_mode.clone().unwrap_or(Value::Null),
        );
        obj.insert("strategy_type".to_string(), self.strategy_type.clone());
        obj.insert("blockchain".to_string(), self.blockchain.clone());
        obj.insert("kline_type".to_string(), self.kline_type.clone());
        let iso_or_none = |d: JsDate| -> Value {
            match d {
                JsDate::Valid(ms) => iso_or_null(ms),
                _ => Value::Null,
            }
        };
        obj.insert("started_at".to_string(), iso_or_none(self.started_at));
        obj.insert("stopped_at".to_string(), iso_or_none(self.stopped_at));
        obj.insert("created_at".to_string(), iso_or_none(self.created_at));
        obj.insert("updated_at".to_string(), iso_or_none(self.updated_at));
        Value::Object(obj)
    }

    /// `Experiment.toJSON()`.
    pub fn to_json(&self, now_ms: f64) -> Value {
        let mut obj = Map::new();
        obj.insert("id".to_string(), self.id.clone());
        if let Some(v) = &self.experiment_name {
            obj.insert("experimentName".to_string(), v.clone());
        }
        if let Some(v) = &self.experiment_description {
            obj.insert("experimentDescription".to_string(), v.clone());
        }
        obj.insert("status".to_string(), self.status.clone());
        // Deep copy config + redact privateKey.
        let mut safe_config = self.config.clone();
        let should_redact = js::prop(Some(&safe_config), "wallet")
            .and_then(|w| js::prop(Some(w), "privateKey"))
            .map(js::truthy)
            .unwrap_or(false);
        if should_redact {
            if let Some(Value::Object(cmap)) = Some(&mut safe_config) {
                if let Some(Value::Object(wmap)) = cmap.get_mut("wallet") {
                    wmap.remove("privateKey");
                    wmap.insert("hasPrivateKey".to_string(), Value::Bool(true));
                }
            }
        }
        obj.insert("config".to_string(), safe_config);
        obj.insert("stats".to_string(), self.stats.clone());
        if let Some(v) = &self.trading_mode {
            obj.insert("tradingMode".to_string(), v.clone());
        }
        obj.insert("strategyType".to_string(), self.strategy_type.clone());
        obj.insert("blockchain".to_string(), self.blockchain.clone());
        obj.insert("klineType".to_string(), self.kline_type.clone());
        if let Some(v) = self.started_at.to_json() {
            obj.insert("startedAt".to_string(), v);
        }
        if let Some(v) = self.stopped_at.to_json() {
            obj.insert("stoppedAt".to_string(), v);
        }
        if let Some(v) = self.created_at.to_json() {
            obj.insert("createdAt".to_string(), v);
        }
        let duration = if !self.started_at.truthy() {
            0.0
        } else {
            let end = if self.stopped_at.truthy() {
                self.stopped_at.get_time()
            } else {
                now_ms
            };
            end - self.started_at.get_time()
        };
        obj.insert("duration".to_string(), js::js_num_value(duration));
        let is_running = matches!(&self.status, Value::String(s) if s == "running");
        let is_completed = matches!(&self.status, Value::String(s) if s == "completed" || s == "failed" || s == "stopped");
        obj.insert("isRunning".to_string(), Value::Bool(is_running));
        obj.insert("isCompleted".to_string(), Value::Bool(is_completed));
        Value::Object(obj)
    }
}

fn push_if_some(map: &mut Map<String, Value>, key: &str, v: Option<Value>) {
    if let Some(val) = v {
        map.insert(key.to_string(), val);
    }
}

/// `Trade.fromDatabaseFormat(row).toJSON()` — B3: `error_message / tx_hash /
/// gas_used / gas_price` are never present (DB reader drops the four columns).
pub fn trade_to_json(row: &Value, ids: &dyn IdGenerator) -> Value {
    let get = |k: &str| row.get(k);
    let id = match get("id") {
        Some(x) if js::truthy(x) => x.clone(),
        _ => Value::String(ids.uuid_v4()),
    };
    let signal_id = match get("signal_id") {
        Some(x) if js::truthy(x) => x.clone(),
        _ => Value::Null,
    };
    let token_id = match get("token_id") {
        Some(x) if js::truthy(x) => x.clone(),
        _ => Value::Null,
    };
    let chain = or_default(get("chain"), "bsc");
    let trade_direction = match get("trade_direction") {
        Some(x) if js::truthy(x) => Some(x.clone()),
        _ => None,
    };
    // JS `Trade.fromDatabaseFormat` reads only `trade_status` (constructor's
    // `tradeData.status` is always undefined); row `status` is never consulted.
    let trade_status = match get("trade_status") {
        Some(x) if js::truthy(x) => x.clone(),
        _ => Value::String("pending".to_string()),
    };
    let success = match get("success") {
        Some(Value::Null) | None => Value::Bool(false),
        Some(x) => x.clone(),
    };
    let is_virtual = match get("is_virtual_trade") {
        None => Value::Bool(true),
        Some(x) => x.clone(),
    };
    let metadata = match get("metadata") {
        Some(x) if js::truthy(x) => x.clone(),
        _ => Value::Object(Map::new()),
    };
    let created_ms = date_get_time(get("created_at"));
    let executed_at = match get("executed_at") {
        Some(x) if js::truthy(x) => Some(iso_or_null(date_get_time(Some(x)))),
        _ => Some(Value::Null),
    };
    let mut obj = Map::new();
    obj.insert("id".to_string(), id);
    push_if_some(&mut obj, "experiment_id", get("experiment_id").cloned());
    obj.insert("signal_id".to_string(), signal_id);
    push_if_some(&mut obj, "token_address", get("token_address").cloned());
    push_if_some(&mut obj, "token_symbol", get("token_symbol").cloned());
    obj.insert("token_id".to_string(), token_id);
    obj.insert("chain".to_string(), chain);
    push_if_some(&mut obj, "trade_direction", trade_direction.clone());
    obj.insert("trade_status".to_string(), trade_status.clone());
    obj.insert("status".to_string(), trade_status);
    if let Some(d) = trade_direction {
        obj.insert("direction".to_string(), d);
    }
    push_if_some(&mut obj, "input_currency", get("input_currency").cloned());
    push_if_some(&mut obj, "output_currency", get("output_currency").cloned());
    push_if_some(&mut obj, "input_amount", get("input_amount").cloned());
    push_if_some(&mut obj, "output_amount", get("output_amount").cloned());
    push_if_some(&mut obj, "unit_price", get("unit_price").cloned());
    obj.insert("success".to_string(), success);
    obj.insert("is_virtual_trade".to_string(), is_virtual);
    obj.insert("metadata".to_string(), metadata);
    obj.insert("created_at".to_string(), iso_or_null(created_ms));
    obj.insert(
        "executed_at".to_string(),
        executed_at.unwrap_or(Value::Null),
    );
    obj.insert("timestamp".to_string(), iso_or_null(created_ms));
    Value::Object(obj)
}

/// `TradeSignal.fromDatabaseFormat(row).toJSON()`.
pub fn signal_to_json(row: &Value, ids: &dyn IdGenerator) -> Value {
    let get = |k: &str| row.get(k);
    let id = match get("id") {
        Some(x) if js::truthy(x) => x.clone(),
        _ => Value::String(ids.uuid_v4()),
    };
    let chain = or_default(get("chain"), "bsc");
    let signal_type = get("signal_type").cloned();
    let action = match get("action") {
        Some(x) if js::truthy(x) => Some(x.clone()),
        _ => match &signal_type {
            Some(Value::String(s)) => Some(Value::String(s.to_lowercase())),
            _ => None,
        },
    };
    let metadata = match get("metadata") {
        Some(x) if js::truthy(x) => x.clone(),
        _ => Value::Object(Map::new()),
    };
    let executed = match get("executed") {
        Some(x) if js::truthy(x) => x.clone(),
        _ => Value::Bool(false),
    };
    // JS `new Date(dbRow.created_at)`: null -> epoch 0, missing -> Invalid Date -> null.
    let created_ms = date_get_time(get("created_at"));
    let metadata_get = |k: &str| -> Option<&Value> { js::prop(Some(&metadata), k) };
    let exec_reason = match metadata_get("execution_reason") {
        Some(x) if js::truthy(x) => x.clone(),
        _ => Value::Null,
    };
    let exec_status = match metadata_get("execution_status") {
        Some(x) if js::truthy(x) => x.clone(),
        _ => Value::Null,
    };
    let exec_at = match metadata_get("executed_at") {
        Some(x) if js::truthy(x) => x.clone(),
        _ => Value::Null,
    };
    let mut obj = Map::new();
    obj.insert("id".to_string(), id);
    push_if_some(&mut obj, "experiment_id", get("experiment_id").cloned());
    push_if_some(&mut obj, "token_address", get("token_address").cloned());
    push_if_some(&mut obj, "token_symbol", get("token_symbol").cloned());
    obj.insert("chain".to_string(), chain);
    push_if_some(&mut obj, "signal_type", signal_type);
    push_if_some(&mut obj, "action", action);
    push_if_some(&mut obj, "confidence", get("confidence").cloned());
    push_if_some(&mut obj, "reason", get("reason").cloned());
    obj.insert("metadata".to_string(), metadata);
    obj.insert("executed".to_string(), executed);
    obj.insert("execution_reason".to_string(), exec_reason);
    obj.insert("execution_status".to_string(), exec_status);
    obj.insert("executed_at".to_string(), exec_at);
    let iso = iso_or_null(created_ms);
    obj.insert("created_at".to_string(), iso.clone());
    obj.insert("timestamp".to_string(), iso);
    Value::Object(obj)
}
