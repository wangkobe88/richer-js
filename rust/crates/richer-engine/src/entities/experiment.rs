//! `Experiment` entity (`src/trading-engine/entities/Experiment.js`).

use crate::entities::{js_or, js_truthy, ordered_map, parse_date_ms, prop, js_to_string};
use crate::traits::{iso_from_ms, Clock, IdGenerator};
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
    pub started_at_ms: f64,
    pub stopped_at_ms: Option<f64>,
    pub created_at_ms: f64,
    pub updated_at_ms: f64,
}

impl Experiment {
    pub fn from_js(data: &Value, ids: &dyn IdGenerator, clock: &dyn Clock) -> Self {
        let now = clock.now_ms();
        let id = match prop(data, "id") {
            Some(v) if js_truthy(v) => js_to_string(v),
            _ => ids.uuid_v4(),
        };
        let created_at_ms = match prop(data, "createdAt").and_then(parse_date_ms) {
            Some(ms) => ms,
            None => now,
        };
        let updated_at_ms = match prop(data, "updatedAt").and_then(parse_date_ms) {
            Some(ms) => ms,
            None => created_at_ms,
        };
        let started_at_ms = match prop(data, "startedAt") {
            Some(v) if js_truthy(v) => parse_date_ms(v).unwrap_or(now),
            _ => now,
        };
        let stopped_at_ms = match prop(data, "stoppedAt") {
            Some(v) if js_truthy(v) => parse_date_ms(v),
            _ => None,
        };
        Self {
            id,
            experiment_name: prop(data, "experimentName").cloned().unwrap_or(Value::Null),
            experiment_description: prop(data, "experimentDescription")
                .cloned()
                .unwrap_or(Value::Null),
            status: match prop(data, "status") {
                Some(v) if js_truthy(v) => js_to_string(v),
                _ => "initializing".to_string(),
            },
            config: match prop(data, "config") {
                Some(v) if js_truthy(v) => v.clone(),
                _ => Value::Object(Map::new()),
            },
            stats: prop(data, "stats").cloned().unwrap_or(Value::Null),
            trading_mode: prop(data, "tradingMode").cloned().unwrap_or(Value::Null),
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
        }
    }

    pub fn from_database_format(row: &Value, ids: &dyn IdGenerator, clock: &dyn Clock) -> Self {
        let data = serde_json::json!({
            "id": prop(row, "id").cloned().unwrap_or(Value::Null),
            "experimentName": prop(row, "experiment_name").cloned().unwrap_or(Value::Null),
            "experimentDescription": prop(row, "experiment_description").cloned().unwrap_or(Value::Null),
            "status": prop(row, "status").cloned().unwrap_or(Value::Null),
            "config": prop(row, "config").cloned().unwrap_or(Value::Null),
            "stats": prop(row, "stats").cloned().unwrap_or(Value::Null),
            "tradingMode": prop(row, "trading_mode").cloned().unwrap_or(Value::Null),
            "strategyType": prop(row, "strategy_type").cloned().unwrap_or(Value::Null),
            "blockchain": prop(row, "blockchain").cloned().unwrap_or(Value::Null),
            "klineType": prop(row, "kline_type").cloned().unwrap_or(Value::Null),
            "startedAt": prop(row, "started_at").cloned().unwrap_or(Value::Null),
            "stoppedAt": prop(row, "stopped_at").cloned().unwrap_or(Value::Null),
            "createdAt": prop(row, "created_at").cloned().unwrap_or(Value::Null),
            "updatedAt": prop(row, "updated_at").cloned().unwrap_or(Value::Null),
        });
        Self::from_js(&data, ids, clock)
    }

    pub fn to_database_format(&self) -> Value {
        Value::Object(ordered_map(vec![
            ("id", Value::String(self.id.clone())),
            ("experiment_name", self.experiment_name.clone()),
            ("experiment_description", self.experiment_description.clone()),
            ("status", Value::String(self.status.clone())),
            ("config", self.config.clone()),
            ("stats", self.stats.clone()),
            ("trading_mode", self.trading_mode.clone()),
            ("strategy_type", Value::String(self.strategy_type.clone())),
            ("blockchain", Value::String(self.blockchain.clone())),
            ("kline_type", Value::String(self.kline_type.clone())),
            (
                "started_at",
                match self.started_at_ms {
                    ms if ms.is_finite() => Value::String(iso_from_ms(ms)),
                    _ => Value::Null,
                },
            ),
            (
                "stopped_at",
                match self.stopped_at_ms {
                    Some(ms) => Value::String(iso_from_ms(ms)),
                    None => Value::Null,
                },
            ),
            ("created_at", Value::String(iso_from_ms(self.created_at_ms))),
            ("updated_at", Value::String(iso_from_ms(self.updated_at_ms))),
        ]))
    }

    /// `updateStatus(newStatus)`: completed/stopped set stoppedAt to clock now.
    pub fn update_status(&mut self, new_status: &str, clock: &dyn Clock) {
        self.status = new_status.to_string();
        if matches!(new_status, "completed" | "stopped") {
            self.stopped_at_ms = Some(clock.now_ms());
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
    }

    pub fn stop(&mut self, final_status: &str, clock: &dyn Clock) {
        self.status = final_status.to_string();
        self.stopped_at_ms = Some(clock.now_ms());
    }

    pub fn is_running(&self) -> bool {
        self.status == "running"
    }

    pub fn is_completed(&self) -> bool {
        matches!(self.status.as_str(), "completed" | "failed" | "stopped")
    }

    pub fn duration(&self, clock: &dyn Clock) -> f64 {
        if !self.started_at_ms.is_finite() {
            return 0.0;
        }
        let end = match self.stopped_at_ms {
            Some(ms) => ms,
            None => clock.now_ms(),
        };
        end - self.started_at_ms
    }

    /// `toJSON()` — redacts `config.wallet.privateKey` → `hasPrivateKey: true`.
    pub fn to_json(&self, clock: &dyn Clock) -> Value {
        let mut config = self.config.clone();
        if let Some(cfg) = config.as_object_mut() {
            if let Some(wallet) = cfg.get_mut("wallet").and_then(|w| w.as_object_mut()) {
                let has_pk = wallet
                    .get("privateKey")
                    .map(js_truthy)
                    .unwrap_or(false);
                if has_pk {
                    wallet.remove("privateKey");
                    wallet.insert("hasPrivateKey".to_string(), Value::Bool(true));
                }
            }
        }
        let mut out = ordered_map(vec![
            ("id", Value::String(self.id.clone())),
            ("experimentName", self.experiment_name.clone()),
            ("experimentDescription", self.experiment_description.clone()),
            ("status", Value::String(self.status.clone())),
            ("config", config),
            ("stats", self.stats.clone()),
            ("tradingMode", self.trading_mode.clone()),
            ("strategyType", Value::String(self.strategy_type.clone())),
            ("blockchain", Value::String(self.blockchain.clone())),
            ("klineType", Value::String(self.kline_type.clone())),
        ]);
        out.insert("startedAt".to_string(), Value::from(self.started_at_ms));
        out.insert(
            "stoppedAt".to_string(),
            match self.stopped_at_ms {
                Some(ms) => Value::from(ms),
                None => Value::Null,
            },
        );
        out.insert(
            "createdAt".to_string(),
            Value::from(self.created_at_ms),
        );
        out.insert(
            "duration".to_string(),
            Value::from(self.duration(clock)),
        );
        out.insert("isRunning".to_string(), Value::Bool(self.is_running()));
        out.insert("isCompleted".to_string(), Value::Bool(self.is_completed()));
        Value::Object(out)
    }
}

#[allow(dead_code)]
fn _use_helpers(v: Option<&Value>) -> Value {
    js_or(v, Value::String("bsc".to_string()))
}

#[allow(dead_code)]
fn _unused(_m: &Map<String, Value>) {}
