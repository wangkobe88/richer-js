//! `ExperimentEventService.createEvent` contract (traders-live §4.10.4).
//! Exactly 2 args, no default for `experimentInfo`, returns undefined (Rust
//! `()`), never throws (all errors swallowed + logged).

use std::sync::Arc;

use serde_json::{json, Map, Value};

use crate::r#abstract::live::adapters::EventStore;
use crate::traits::EnvConfig;

pub trait EventLogger: Send + Sync {
    fn error(&self, module: &str, message: &str, error: &str);
}

#[derive(Default)]
pub struct RecordingEventLogger {
    entries: std::sync::Mutex<Vec<(String, String, String)>>,
}

impl RecordingEventLogger {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn entries(&self) -> Vec<(String, String, String)> {
        self.entries.lock().map(|g| g.clone()).unwrap_or_default()
    }
}

impl EventLogger for RecordingEventLogger {
    fn error(&self, module: &str, message: &str, error: &str) {
        if let Ok(mut g) = self.entries.lock() {
            g.push((module.to_string(), message.to_string(), error.to_string()));
        }
    }
}

pub struct NoopEventLogger;
impl EventLogger for NoopEventLogger {
    fn error(&self, _module: &str, _message: &str, _error: &str) {}
}

pub struct ExperimentEventService {
    pub store: Option<Arc<dyn EventStore>>,
    pub web_base_url: String,
    pub gmgn_base_url: String,
    pub logger: Arc<dyn EventLogger>,
}

fn js_truthy(v: Option<&Value>) -> bool {
    v.map(crate::entities::js_truthy).unwrap_or(false)
}

fn js_display(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(v) => crate::entities::js_to_string(v),
    }
}

fn js_or_null(v: Option<&Value>) -> Value {
    match v {
        Some(x) if crate::entities::js_truthy(x) => x.clone(),
        _ => Value::Null,
    }
}

fn nullish(v: Option<&Value>) -> Option<&Value> {
    match v {
        None | Some(Value::Null) => None,
        Some(x) => Some(x),
    }
}

impl ExperimentEventService {
    pub fn new(
        store: Option<Arc<dyn EventStore>>,
        env: &dyn EnvConfig,
        logger: Arc<dyn EventLogger>,
    ) -> Self {
        let web_base_url = env
            .get_env("WEB_BASE_URL")
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "http://localhost:3010".to_string());
        Self {
            store,
            web_base_url,
            gmgn_base_url: "https://gmgn.ai".to_string(),
            logger,
        }
    }

    /// `createEvent(signal, experimentInfo)` — returns `()` (JS undefined).
    pub fn create_event(&self, signal: &Value, experiment_info: &Value) {
        if !experiment_info.is_object() {
            let msg = if experiment_info.is_null() {
                "Cannot read properties of null (reading 'id')"
            } else {
                "experimentInfo 无效"
            };
            self.logger.error("EventService", "创建事件异常", msg);
            return;
        }
        let metadata = match signal.get("metadata") {
            Some(v) if crate::entities::js_truthy(v) => v.clone(),
            _ => json!({}),
        };
        let tf = match metadata.get("trendFactors") {
            Some(v) if crate::entities::js_truthy(v) => v.clone(),
            _ => json!({}),
        };
        let rf = match metadata.get("regularFactors") {
            Some(v) if crate::entities::js_truthy(v) => v.clone(),
            _ => json!({}),
        };
        let action = match signal.get("action") {
            Some(v) if crate::entities::js_truthy(v) => crate::entities::js_to_string(v),
            _ => "unknown".to_string(),
        };
        let executed = signal.get("executed") == Some(&Value::Bool(true));

        let (summary, details) = if action == "buy" {
            let buy_signal_index = self.get_buy_signal_index(signal);
            self.build_buy_event_data(
                signal,
                &metadata,
                &tf,
                &rf,
                buy_signal_index,
                experiment_info,
            )
        } else {
            self.build_sell_event_data(signal, &metadata, &tf, &rf, experiment_info)
        };

        let mut row = Map::new();
        row.insert(
            "experiment_id".to_string(),
            experiment_info.get("id").cloned().unwrap_or(Value::Null),
        );
        row.insert(
            "experiment_name".to_string(),
            js_or_null(experiment_info.get("name")),
        );
        row.insert(
            "experiment_mode".to_string(),
            js_or_null(experiment_info.get("mode")),
        );
        row.insert(
            "token_address".to_string(),
            signal.get("token_address").cloned().unwrap_or(Value::Null),
        );
        row.insert(
            "token_symbol".to_string(),
            js_or_null(signal.get("token_symbol")),
        );
        row.insert("action".to_string(), Value::String(action.clone()));
        row.insert("executed".to_string(), Value::Bool(executed));
        // chain: signal.chain || (blockchain !== 'all' ? blockchain : 'bsc') || 'bsc'
        let chain: Value = if js_truthy(signal.get("chain")) {
            signal.get("chain").cloned().unwrap_or(Value::Null)
        } else {
            let bc = experiment_info.get("blockchain");
            let candidate: Value = match bc {
                Some(v) if v != &Value::String("all".to_string()) => v.clone(),
                _ => Value::String("bsc".to_string()),
            };
            if crate::entities::js_truthy(&candidate) {
                candidate
            } else {
                Value::String("bsc".to_string())
            }
        };
        row.insert("chain".to_string(), chain);
        row.insert("summary".to_string(), Value::Object(summary));
        row.insert("details".to_string(), Value::Object(details));

        let row_val = Value::Object(row);
        if let Some(store) = self.store.as_ref() {
            if let Err(e) = store.insert_experiment_event(&row_val) {
                self.logger
                    .error("EventService", "写入事件失败", &e.message);
            }
        }
    }

    pub fn build_buy_event_data(
        &self,
        signal: &Value,
        metadata: &Value,
        tf: &Value,
        rf: &Value,
        buy_signal_index: Option<i64>,
        experiment_info: &Value,
    ) -> (Map<String, Value>, Map<String, Value>) {
        let fdv = nullish(rf.get("fdv")).or_else(|| nullish(tf.get("fdv")));
        let mut summary = Map::new();
        if let Some(idx) = buy_signal_index {
            summary.insert("signalIndex".to_string(), json!(idx));
        }
        if let Some(v) = fdv {
            summary.insert("marketCap".to_string(), v.clone());
        }
        if let Some(v) = nullish(tf.get("earlyReturn")) {
            summary.insert("earlyReturn".to_string(), v.clone());
        }
        let mut details = Map::new();
        let executed = signal.get("executed") == Some(&Value::Bool(true));
        if !executed {
            let pr = match metadata.get("preBuyCheckResult") {
                Some(v) if crate::entities::js_truthy(v) => v.clone(),
                _ => json!({}),
            };
            let reason = [
                metadata.get("execution_reason"),
                signal.get("execution_reason"),
                pr.get("reason"),
                pr.get("checkReason"),
            ]
            .iter()
            .find_map(|v| v.filter(|x| crate::entities::js_truthy(x)).cloned());
            if let Some(r) = reason {
                details.insert("executionReason".to_string(), r);
            }
        }
        details.insert(
            "gmgnUrl".to_string(),
            Value::String(self.build_gmgn_url(
                &js_display(signal.get("token_address")),
                signal.get("chain").and_then(|v| v.as_str()),
            )),
        );
        let exp_id = [
            signal.get("experiment_id"),
            metadata.get("experiment_id"),
            experiment_info.get("id"),
        ]
        .iter()
        .find_map(|v| v.filter(|x| crate::entities::js_truthy(x)).cloned());
        details.insert(
            "signalsUrl".to_string(),
            Value::String(format!(
                "{}/experiment/{}/signals#token={}",
                self.web_base_url,
                js_display(exp_id.as_ref()),
                js_display(signal.get("token_address"))
            )),
        );
        (summary, details)
    }

    pub fn build_sell_event_data(
        &self,
        signal: &Value,
        metadata: &Value,
        tf: &Value,
        rf: &Value,
        experiment_info: &Value,
    ) -> (Map<String, Value>, Map<String, Value>) {
        let fdv = nullish(rf.get("fdv")).or_else(|| nullish(tf.get("fdv")));
        let mut summary = Map::new();
        if let Some(v) = fdv {
            summary.insert("marketCap".to_string(), v.clone());
        }
        for key in ["profitPercent", "earlyReturn", "holdDuration"] {
            if let Some(v) = nullish(tf.get(key)) {
                summary.insert(key.to_string(), v.clone());
            }
        }
        if let Some(cards) = metadata.get("cards").filter(|v| crate::entities::js_truthy(v)) {
            let val = if cards == &Value::String("all".to_string()) {
                Value::String("all".to_string())
            } else {
                cards.clone()
            };
            summary.insert("cards".to_string(), val);
        }
        let mut details = Map::new();
        if let Some(v) = nullish(tf.get("buyPrice")) {
            details.insert("buyPrice".to_string(), v.clone());
        }
        if let Some(v) = nullish(tf.get("currentPrice")) {
            details.insert("sellPrice".to_string(), v.clone());
        }
        if let Some(v) = nullish(tf.get("highestPrice")) {
            details.insert("highestPrice".to_string(), v.clone());
        }
        if let Some(v) = nullish(tf.get("drawdownFromHighest")) {
            details.insert("drawdownFromHighest".to_string(), v.clone());
        }
        let executed = signal.get("executed") == Some(&Value::Bool(true));
        if !executed {
            if let Some(v) = metadata
                .get("execution_reason")
                .filter(|x| crate::entities::js_truthy(x))
            {
                details.insert("executionReason".to_string(), v.clone());
            }
        }
        details.insert(
            "gmgnUrl".to_string(),
            Value::String(self.build_gmgn_url(
                &js_display(signal.get("token_address")),
                signal.get("chain").and_then(|v| v.as_str()),
            )),
        );
        let exp_id = [
            signal.get("experiment_id"),
            metadata.get("experiment_id"),
            experiment_info.get("id"),
        ]
        .iter()
        .find_map(|v| v.filter(|x| crate::entities::js_truthy(x)).cloned());
        details.insert(
            "signalsUrl".to_string(),
            Value::String(format!(
                "{}/experiment/{}/signals#token={}",
                self.web_base_url,
                js_display(exp_id.as_ref()),
                js_display(signal.get("token_address"))
            )),
        );
        (summary, details)
    }

    pub fn get_buy_signal_index(&self, signal: &Value) -> Option<i64> {
        let store = self.store.as_ref()?;
        let token = js_display(signal.get("token_address"));
        let exp = js_display(signal.get("experiment_id"));
        let created = js_display(signal.get("created_at"));
        match store.count_buy_signals(&token, &exp, &created) {
            Ok(Some(c)) => Some(c),
            _ => None,
        }
    }

    pub fn build_gmgn_url(&self, token: &str, chain: Option<&str>) -> String {
        let c = chain.unwrap_or("bsc");
        let lowered = if c.is_empty() { "bsc" } else { c };
        let chain_name = match lowered.to_lowercase().as_str() {
            "bsc" | "binance-smart-chain" | "flap" | "gang" | "bankr" => "bsc",
            "eth" | "ethereum" => "eth",
            "solana" | "sol" => "sol",
            "base" => "base",
            _ => "bsc",
        };
        format!("{}/{}/token/{}", self.gmgn_base_url, chain_name, token)
    }
}
