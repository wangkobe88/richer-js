//! `Experiment` entity (`src/trading-engine/entities/Experiment.js`).

use std::collections::BTreeSet;

use crate::entities::{
    date_json_value, iso_checked, js_new_date_ms, js_or, js_to_string, js_truthy, prop,
};
use crate::traits::{Clock, IdGenerator};
use serde_json::{Map, Value};

#[derive(Debug, Clone, PartialEq)]
pub struct Experiment {
    pub id: String,
    pub experiment_name: Value,
    pub experiment_description: Value,
    pub status: String,
    pub config: Value,
    pub stats: Value,
    pub trading_mode: Value,
    pub strategy_type: String,
    pub blockchain: String,
    pub kline_type: String,
    /// epoch ms; `NaN` = Invalid Date.
    pub started_at_ms: f64,
    /// `Some(NaN)` = Invalid Date; `None` = null/undefined (see `undefined`).
    pub stopped_at_ms: Option<f64>,
    /// epoch ms; `NaN` = Invalid Date.
    pub created_at_ms: f64,
    pub updated_at_ms: f64,
    /// JS properties whose value is `undefined`.
    pub undefined: BTreeSet<String>,
}

fn date_or_now(v: Option<&Value>, _clock: &dyn Clock, fallback: f64) -> f64 {
    match v {
        Some(x) if js_truthy(x) => js_new_date_ms(x),
        _ => fallback,
    }
}

impl Experiment {
    pub fn from_js(data: &Value, ids: &dyn IdGenerator, clock: &dyn Clock) -> Self {
        let now = clock.now_ms();
        let mut undefined = BTreeSet::new();
        let id = match prop(data, "id") {
            Some(v) if js_truthy(v) => js_to_string(v),
            _ => ids.uuid_v4(),
        };
        let created_at_ms = date_or_now(prop(data, "createdAt"), clock, now);
        let updated_at_ms = date_or_now(prop(data, "updatedAt"), clock, created_at_ms);
        let started_at_ms = date_or_now(prop(data, "startedAt"), clock, now);
        let stopped_at_ms = match prop(data, "stoppedAt") {
            None => {
                undefined.insert("stoppedAt".to_string());
                None
            }
            Some(v) if js_truthy(v) => Some(js_new_date_ms(v)),
            Some(_) => None,
        };
        let name = match prop(data, "experimentName") {
            Some(v) => v.clone(),
            None => {
                undefined.insert("experimentName".to_string());
                Value::Null
            }
        };
        let desc = match prop(data, "experimentDescription") {
            Some(v) => v.clone(),
            None => {
                undefined.insert("experimentDescription".to_string());
                Value::Null
            }
        };
        let trading_mode = match prop(data, "tradingMode") {
            Some(v) => v.clone(),
            None => {
                undefined.insert("tradingMode".to_string());
                Value::Null
            }
        };
        Self {
            id,
            experiment_name: name,
            experiment_description: desc,
            status: match prop(data, "status") {
                Some(v) if js_truthy(v) => js_to_string(v),
                _ => "initializing".to_string(),
            },
            config: match prop(data, "config") {
                Some(v) if js_truthy(v) => v.clone(),
                _ => Value::Object(Map::new()),
            },
            // `experimentData.stats || null`
            stats: match prop(data, "stats") {
                Some(v) if js_truthy(v) => v.clone(),
                _ => Value::Null,
            },
            trading_mode,
            strategy_type: match prop(data, "strategyType") {
                Some(v) if js_truthy(v) => js_to_string(v),
                _ => "fourmeme_earlyreturn".to_string(),
            },
            blockchain: match prop(data, "blockchain") {
                Some(v) if js_truthy(v) => js_to_string(v),
                _ => "bsc".to_string(),
            },
            kline_type: match prop(data, "klineType") {
                Some(v) if js_truthy(v) => js_to_string(v),
                _ => "1m".to_string(),
            },
            started_at_ms,
            stopped_at_ms,
            created_at_ms,
            updated_at_ms,
            undefined,
        }
    }

    /// `Experiment.fromDatabaseFormat(dbRow)`.
    pub fn from_database_format(row: &Value, ids: &dyn IdGenerator, clock: &dyn Clock) -> Self {
        let now = clock.now_ms();
        let mut undefined = BTreeSet::new();
        let id = match prop(row, "id") {
            Some(v) if js_truthy(v) => js_to_string(v),
            _ => ids.uuid_v4(),
        };
        let started_at_ms = match prop(row, "started_at") {
            Some(v) if js_truthy(v) => js_new_date_ms(v),
            _ => now, // dbRow.started_at null → constructor `null || new Date()`
        };
        let stopped_at_ms = match prop(row, "stopped_at") {
            Some(v) if js_truthy(v) => Some(js_new_date_ms(v)),
            _ => None,
        };
        let created_at_ms = match prop(row, "created_at") {
            Some(v) => js_new_date_ms(v),
            None => f64::NAN, // new Date(undefined)
        };
        let updated_at_ms = match prop(row, "updated_at") {
            Some(v) if js_truthy(v) => js_new_date_ms(v),
            _ => match prop(row, "created_at") {
                Some(v) => js_new_date_ms(v),
                None => f64::NAN,
            },
        };
        let raw = |col: &str, undef_name: &str, undef: &mut BTreeSet<String>| -> Value {
            match prop(row, col) {
                Some(v) => v.clone(),
                None => {
                    undef.insert(undef_name.to_string());
                    Value::Null
                }
            }
        };
        let name = raw("experiment_name", "experimentName", &mut undefined);
        let desc = raw("experiment_description", "experimentDescription", &mut undefined);
        let trading_mode = raw("trading_mode", "tradingMode", &mut undefined);
        Self {
            id,
            experiment_name: name,
            experiment_description: desc,
            status: match prop(row, "status") {
                Some(v) if js_truthy(v) => js_to_string(v),
                _ => "initializing".to_string(),
            },
            config: match prop(row, "config") {
                Some(v) if js_truthy(v) => v.clone(),
                _ => Value::Object(Map::new()),
            },
            stats: match prop(row, "stats") {
                Some(v) if js_truthy(v) => v.clone(),
                _ => Value::Null,
            },
            trading_mode,
            strategy_type: match prop(row, "strategy_type") {
                Some(v) if js_truthy(v) => js_to_string(v),
                _ => "fourmeme_earlyreturn".to_string(),
            },
            blockchain: match prop(row, "blockchain") {
                Some(v) if js_truthy(v) => js_to_string(v),
                _ => "bsc".to_string(),
            },
            kline_type: match prop(row, "kline_type") {
                Some(v) if js_truthy(v) => js_to_string(v),
                _ => "1m".to_string(),
            },
            started_at_ms,
            stopped_at_ms,
            created_at_ms,
            updated_at_ms,
            undefined,
        }
    }

    /// `toDatabaseFormat()` — invalid Date → RangeError Err.
    pub fn to_database_format(&self) -> Result<Value, String> {
        let mut m = Map::new();
        let mut put = |k: &str, v: Value| {
            m.insert(k.to_string(), v);
        };
        put("id", Value::String(self.id.clone()));
        if !self.undefined.contains("experimentName") {
            put("experiment_name", self.experiment_name.clone());
        }
        if !self.undefined.contains("experimentDescription") {
            put("experiment_description", self.experiment_description.clone());
        }
        put("status", Value::String(self.status.clone()));
        put("config", self.config.clone());
        put("stats", self.stats.clone());
        if !self.undefined.contains("tradingMode") {
            put("trading_mode", self.trading_mode.clone());
        }
        put("strategy_type", Value::String(self.strategy_type.clone()));
        put("blockchain", Value::String(self.blockchain.clone()));
        put("kline_type", Value::String(self.kline_type.clone()));
        put("started_at", Value::String(iso_checked(self.started_at_ms)?));
        put(
            "stopped_at",
            match self.stopped_at_ms {
                Some(ms) => Value::String(iso_checked(ms)?),
                None => Value::Null,
            },
        );
        put("created_at", Value::String(iso_checked(self.created_at_ms)?));
        put("updated_at", Value::String(iso_checked(self.updated_at_ms)?));
        Ok(Value::Object(m))
    }

    /// `updateStatus(newStatus)`: completed/stopped set stoppedAt to clock now.
    pub fn update_status(&mut self, new_status: &str, clock: &dyn Clock) {
        self.status = new_status.to_string();
        if matches!(new_status, "completed" | "stopped") {
            self.stopped_at_ms = Some(clock.now_ms());
            self.undefined.remove("stoppedAt");
        }
    }

    /// `updateConfig(updates)`: shallow spread + updatedAt = clock now.
    pub fn update_config(&mut self, updates: &Value, clock: &dyn Clock) {
        let mut merged = match &self.config {
            Value::Object(m) => m.clone(),
            _ => Map::new(),
        };
        if let Some(add) = updates.as_object() {
            for (k, v) in add {
                merged.insert(k.clone(), v.clone());
            }
        }
        self.config = Value::Object(merged);
        self.updated_at_ms = clock.now_ms();
    }

    pub fn start(&mut self, clock: &dyn Clock) {
        self.status = "running".to_string();
        self.started_at_ms = clock.now_ms();
        self.stopped_at_ms = None;
        self.undefined.remove("stoppedAt");
    }

    pub fn stop(&mut self, final_status: &str, clock: &dyn Clock) {
        self.status = final_status.to_string();
        self.stopped_at_ms = Some(clock.now_ms());
        self.undefined.remove("stoppedAt");
    }

    pub fn is_running(&self) -> bool {
        self.status == "running"
    }

    pub fn is_completed(&self) -> bool {
        matches!(self.status.as_str(), "completed" | "failed" | "stopped")
    }

    pub fn duration(&self, clock: &dyn Clock) -> f64 {
        let end = match self.stopped_at_ms {
            Some(ms) => ms,
            None => clock.now_ms(),
        };
        if self.started_at_ms.is_nan() || end.is_nan() {
            return f64::NAN;
        }
        end - self.started_at_ms
    }

    /// `validate()`.
    pub fn validate(&self) -> Value {
        let mut errors: Vec<Value> = Vec::new();
        if !js_truthy(&self.experiment_name) || self.undefined.contains("experimentName") {
            errors.push(Value::String("experimentName is required".into()));
        }
        if !js_truthy(&self.trading_mode) || self.undefined.contains("tradingMode") {
            errors.push(Value::String("tradingMode is required".into()));
        }
        if self.strategy_type.is_empty() {
            errors.push(Value::String("strategyType is required".into()));
        }
        if self.blockchain.is_empty() {
            errors.push(Value::String("blockchain is required".into()));
        }
        if self.kline_type.is_empty() {
            errors.push(Value::String("klineType is required".into()));
        }
        let tm = if self.undefined.contains("tradingMode") {
            None
        } else {
            self.trading_mode.as_str()
        };
        if !matches!(tm, Some("virtual") | Some("live") | Some("backtest")) {
            errors.push(Value::String(
                "tradingMode must be one of: virtual, live, backtest".into(),
            ));
        }
        if !matches!(
            self.status.as_str(),
            "initializing" | "running" | "completed" | "failed" | "stopped"
        ) {
            errors.push(Value::String(
                "status must be one of: initializing, running, completed, failed, stopped".into(),
            ));
        }
        let valid_kline = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"];
        if !valid_kline.contains(&self.kline_type.as_str()) {
            errors.push(Value::String(format!(
                "klineType must be one of: {}",
                valid_kline.join(", ")
            )));
        }
        serde_json::json!({"valid": errors.is_empty(), "errors": errors})
    }

    /// `getSummary()`.
    pub fn get_summary(&self, clock: &dyn Clock) -> Value {
        let mut m = Map::new();
        m.insert("id".into(), Value::String(self.id.clone()));
        if !self.undefined.contains("experimentName") {
            m.insert("name".into(), self.experiment_name.clone());
        }
        m.insert("status".into(), Value::String(self.status.clone()));
        if !self.undefined.contains("tradingMode") {
            m.insert("tradingMode".into(), self.trading_mode.clone());
        }
        m.insert("strategyType".into(), Value::String(self.strategy_type.clone()));
        m.insert("blockchain".into(), Value::String(self.blockchain.clone()));
        m.insert("klineType".into(), Value::String(self.kline_type.clone()));
        m.insert("duration".into(), Value::from(self.duration(clock)));
        m.insert("startedAt".into(), date_json_value(self.started_at_ms));
        let stopped = if self.undefined.contains("stoppedAt") {
            None
        } else {
            Some(match self.stopped_at_ms {
                Some(ms) => date_json_value(ms),
                None => Value::Null,
            })
        };
        if let Some(v) = stopped {
            m.insert("stoppedAt".into(), v);
        }
        Value::Object(m)
    }

    /// `toJSON()` — Date fields serialize to ISO strings (invalid Date → null);
    /// undefined properties are omitted; `config.wallet.privateKey` redacted.
    pub fn to_json(&self, clock: &dyn Clock) -> Value {
        let mut config = self.config.clone();
        if let Some(cfg) = config.as_object_mut() {
            if let Some(wallet) = cfg.get_mut("wallet").and_then(|w| w.as_object_mut()) {
                let has_pk = wallet.get("privateKey").map(js_truthy).unwrap_or(false);
                if has_pk {
                    wallet.remove("privateKey");
                    wallet.insert("hasPrivateKey".to_string(), Value::Bool(true));
                }
            }
        }
        let mut m = Map::new();
        m.insert("id".into(), Value::String(self.id.clone()));
        if !self.undefined.contains("experimentName") {
            m.insert("experimentName".into(), self.experiment_name.clone());
        }
        if !self.undefined.contains("experimentDescription") {
            m.insert("experimentDescription".into(), self.experiment_description.clone());
        }
        m.insert("status".into(), Value::String(self.status.clone()));
        m.insert("config".into(), config);
        m.insert("stats".into(), self.stats.clone());
        if !self.undefined.contains("tradingMode") {
            m.insert("tradingMode".into(), self.trading_mode.clone());
        }
        m.insert("strategyType".into(), Value::String(self.strategy_type.clone()));
        m.insert("blockchain".into(), Value::String(self.blockchain.clone()));
        m.insert("klineType".into(), Value::String(self.kline_type.clone()));
        m.insert("startedAt".into(), date_json_value(self.started_at_ms));
        if !self.undefined.contains("stoppedAt") {
            m.insert(
                "stoppedAt".into(),
                match self.stopped_at_ms {
                    Some(ms) => date_json_value(ms),
                    None => Value::Null,
                },
            );
        }
        m.insert("createdAt".into(), date_json_value(self.created_at_ms));
        m.insert("duration".into(), Value::from(self.duration(clock)));
        m.insert("isRunning".into(), Value::Bool(self.is_running()));
        m.insert("isCompleted".into(), Value::Bool(self.is_completed()));
        Value::Object(m)
    }
}

#[allow(dead_code)]
fn _use_helpers(v: Option<&Value>) -> Value {
    js_or(v, Value::String("bsc".to_string()))
}
