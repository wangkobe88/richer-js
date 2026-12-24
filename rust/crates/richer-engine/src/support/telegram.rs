//! `TelegramNotifier` live alert/notification contract (traders-live §4.10.4).
//! Source path `src/services/TelegramNotifier.js`; pure contract with injected
//! HTTP (`TelegramHttp`), clock (`LiveClock`), env (`EnvConfig`), console sink.

use std::sync::Arc;

use serde_json::{json, Map, Value};

use crate::r#abstract::live::adapters::{
    ConsoleSink, EventStore, LiveClock, TelegramHttp, ThreeArgLogger, TokenDiscoveryStore,
};
use crate::traits::EnvConfig;

pub trait TelegramDb: TokenDiscoveryStore + EventStore {}
impl<T: TokenDiscoveryStore + EventStore> TelegramDb for T {}

pub type NarrativeProvider = Arc<dyn Fn(&str) -> Option<Value> + Send + Sync>;

#[derive(Clone)]
pub struct TelegramNotifier {
    pub bot_token: Option<String>,
    pub channel_id: Option<String>,
    pub enabled: bool,
    pub warned_no_creds: bool,
    pub api_url: String,
    pub gmgn_base_url: String,
    pub web_base_url: String,
    pub db_manager: Option<Arc<dyn TelegramDb>>,
    pub narrative_provider: Option<NarrativeProvider>,
    pub http: Arc<dyn TelegramHttp>,
    pub clock: Arc<dyn LiveClock>,
    pub console: Arc<dyn ConsoleSink>,
    /// Local UTC offset in minutes used by `format_date` (JS `Date` local
    /// fields). Injected by the host (e.g. `+480` for Asia/Shanghai); the
    /// pure slice never reads the OS timezone or wall clock.
    pub timezone_offset_minutes: i32,
}

fn config_str(config: &Value, key: &str) -> Option<String> {
    config
        .get(key)
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
}

impl TelegramNotifier {
    pub fn new(
        config: &Value,
        env: &dyn EnvConfig,
        http: Arc<dyn TelegramHttp>,
        clock: Arc<dyn LiveClock>,
        console: Arc<dyn ConsoleSink>,
    ) -> Self {
        let bot_token = config_str(config, "botToken")
            .or_else(|| env.get_env("TELEGRAM_BOT_TOKEN").filter(|s| !s.is_empty()));
        let channel_id = config_str(config, "channelId")
            .or_else(|| config_str(config, "chatId"))
            .or_else(|| env.get_env("TELEGRAM_CHAT_ID").filter(|s| !s.is_empty()));
        let config_enabled_strict = config.get("enabled").map(|v| v == &Value::Bool(true)).unwrap_or(false);
        let creds_ok = bot_token.is_some() && channel_id.is_some();
        let enabled = config_enabled_strict && creds_ok;
        let mut warned = false;
        if config_enabled_strict && !creds_ok {
            console.warn(
                "[TelegramNotifier] 已启用通知但缺少 TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID 环境变量——通知静默禁用",
            );
            warned = true;
        }
        let api_url = if !creds_ok {
            "https://api.telegram.org/bot<missing-credentials>".to_string()
        } else {
            format!("https://api.telegram.org/bot{}", bot_token.clone().unwrap_or_default())
        };
        let gmgn_base_url = "https://gmgn.ai".to_string();
        let web_base_url = config_str(config, "webBaseUrl")
            .unwrap_or_else(|| "http://localhost:3010".to_string());
        let timezone_offset_minutes = config
            .get("timezoneOffsetMinutes")
            .and_then(|v| v.as_f64())
            .filter(|v| v.is_finite() && v.fract() == 0.0)
            .map(|v| v as i32)
            .unwrap_or(0);
        Self {
            bot_token,
            channel_id,
            enabled,
            warned_no_creds: warned,
            api_url,
            gmgn_base_url,
            web_base_url,
            db_manager: None,
            narrative_provider: None,
            http,
            clock,
            console,
            timezone_offset_minutes,
        }
    }

    /// Host-injected local timezone offset (`minutes east of UTC`, CST=+480).
    pub fn set_timezone_offset_minutes(&mut self, minutes: i32) {
        self.timezone_offset_minutes = minutes;
    }

    pub fn with_timezone_offset_minutes(mut self, minutes: i32) -> Self {
        self.timezone_offset_minutes = minutes;
        self
    }

    pub fn set_db_manager(&mut self, db: Arc<dyn TelegramDb>) {
        self.db_manager = Some(db);
    }

    pub fn set_narrative_provider(&mut self, provider: NarrativeProvider) {
        self.narrative_provider = Some(provider);
    }

    /// `sendMessage(message)`: disabled → Ok(null) zero HTTP; errors throw message.
    pub fn send_message(&self, message: &str) -> Result<Value, String> {
        if !self.enabled || self.bot_token.is_none() || self.channel_id.is_none() {
            return Ok(Value::Null);
        }
        let url = format!("{}/sendMessage", self.api_url);
        let payload = json!({
            "chat_id": self.channel_id.clone().unwrap_or_default(),
            "text": message,
            "parse_mode": "Markdown",
            "disable_web_page_preview": true
        });
        let response = self.http.post_json(&url, &payload)?;
        if !response.ok() {
            let err_data = serde_json::from_str::<Value>(&response.body).unwrap_or_else(|_| json!({}));
            let description = err_data
                .get("description")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| response.status_text.clone());
            return Err(format!(
                "Telegram API error: {} - {}",
                response.status, description
            ));
        }
        let data = serde_json::from_str::<Value>(&response.body).map_err(|e| e.to_string())?;
        let ok = data.get("ok").map(crate::entities::js_truthy).unwrap_or(false);
        if !ok {
            let desc = data
                .get("description")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("Unknown error");
            return Err(format!("Telegram API error: {}", desc));
        }
        Ok(data.get("result").cloned().unwrap_or(Value::Null))
    }

    /// `sendWithRetry(message, maxRetries=3)` — only 2 backoff sleeps: 2s, 4s.
    pub fn send_with_retry(&self, message: &str, max_retries: Option<usize>) -> Result<Value, String> {
        let max_retries = max_retries.unwrap_or(3);
        let mut last_error = String::from("undefined");
        for attempt in 1..=max_retries {
            match self.send_message(message) {
                Ok(v) => return Ok(v),
                Err(e) => {
                    last_error = e;
                    if attempt < max_retries {
                        let delay = (1u64 << attempt) as f64 * 1000.0;
                        self.clock.sleep_ms(delay);
                    }
                }
            }
        }
        Err(last_error)
    }

    pub fn build_gmgn_url(&self, token: &str, chain: Option<&str>) -> String {
        let chain_name = self.get_gmgn_chain_name(chain);
        format!("{}/{}/token/{}", self.gmgn_base_url, chain_name, token)
    }

    pub fn get_gmgn_chain_name(&self, chain: Option<&str>) -> String {
        let c = chain.unwrap_or("").to_lowercase();
        match c.as_str() {
            "bsc" | "binance-smart-chain" | "flap" | "gang" | "bankr" => "bsc".to_string(),
            "eth" | "ethereum" => "eth".to_string(),
            "solana" | "sol" => "sol".to_string(),
            "base" => "base".to_string(),
            _ => "bsc".to_string(),
        }
    }

    pub fn shorten_address(&self, address: &str) -> String {
        let chars: Vec<char> = address.chars().collect();
        if address.is_empty() || chars.len() < 16 {
            return address.to_string();
        }
        let first: String = chars.iter().take(6).collect();
        let last: String = chars.iter().skip(chars.len() - 4).collect();
        format!("{}...{}", first, last)
    }

    pub fn format_number(&self, num: f64, max_decimals: usize) -> String {
        if num.is_nan() {
            return "N/A".to_string();
        }
        if num == 0.0 {
            return "0".to_string();
        }
        let fixed = |x: f64, d: usize| -> String {
            richer_core::jsnum::to_fixed(x, Some(&richer_core::jsnum::JsValue::Number(d as f64)))
                .unwrap_or_else(|_| richer_core::js::js_number_to_string(x))
        };
        if num >= 1e9 {
            return format!("{}B", fixed(num / 1e9, max_decimals));
        }
        if num >= 1e6 {
            return format!("{}M", fixed(num / 1e6, max_decimals));
        }
        if num >= 1e3 {
            return format!("{}K", fixed(num / 1e3, max_decimals));
        }
        if num < 1e-6 {
            return richer_core::jsnum::to_exponential(
                num,
                Some(&richer_core::jsnum::JsValue::Number(2.0)),
            )
            .unwrap_or_else(|_| richer_core::js::js_number_to_string(num));
        }
        if num < 0.01 {
            return fixed(num, 8);
        }
        fixed(num, max_decimals)
    }

    pub fn format_percent(&self, value: f64) -> String {
        if value.is_nan() {
            return "N/A".to_string();
        }
        let sign = if value >= 0.0 { "+" } else { "" };
        let fixed = richer_core::jsnum::to_fixed(
            value,
            Some(&richer_core::jsnum::JsValue::Number(1.0)),
        )
        .unwrap_or_else(|_| richer_core::js::js_number_to_string(value));
        format!("{}{}%", sign, fixed)
    }

    /// `formatDate(date)` — `YYYY-MM-DD HH:mm:ss` in the host-injected local
    /// timezone (JS `Date.getFullYear/getMonth/getDate/getHours/...`), never
    /// UTC unless the injected offset is 0.
    pub fn format_date(&self, date_ms: f64) -> String {
        if date_ms.is_nan() {
            // JS `formatDate(NaN)` local Date fields stringify NaN.
            return "NaN-NaN-NaN NaN:NaN:NaN".to_string();
        }
        if !date_ms.is_finite() {
            return "Invalid Date".to_string();
        }
        let shifted = date_ms + self.timezone_offset_minutes as f64 * 60_000.0;
        let iso = crate::traits::iso_from_ms(shifted);
        // iso is "YYYY-MM-DDTHH:MM:SS.mmmZ"
        let date_part = iso.get(0..10).unwrap_or("1970-01-01");
        let time_part = iso.get(11..19).unwrap_or("00:00:00");
        format!("{} {}", date_part, time_part)
    }

    pub fn get_token_discovery_info(&self, token_address: &str, experiment_id: &str) -> Value {
        let db = match self.db_manager.as_ref() {
            Some(d) => d,
            None => return json!({}),
        };
        match db.get_token_discovery(token_address, experiment_id) {
            Ok(Some(data)) => {
                let discovered = data.get("discovered_at").cloned().unwrap_or(Value::Null);
                let launch = data
                    .get("raw_api_data")
                    .and_then(|r| r.get("launch_price"))
                    .filter(|v| crate::entities::js_truthy(v))
                    .cloned();
                let first_price = match data.get("firstPrice").filter(|v| crate::entities::js_truthy(v)) {
                    Some(v) => v.clone(),
                    None => launch.unwrap_or(Value::Null),
                };
                json!({"discoveredAt": discovered, "firstPrice": first_price})
            }
            Ok(None) => json!({}),
            Err(e) => {
                self.console
                    .error(&format!("获取代币发现信息失败: {}", e.message));
                json!({})
            }
        }
    }

    pub fn get_narrative_info(&self, token_address: &str) -> Option<Value> {
        match self.narrative_provider.as_ref() {
            Some(p) => p(token_address),
            None => None,
        }
    }

    pub fn get_buy_signal_index(&self, signal: &Value) -> Option<i64> {
        let db = self.db_manager.as_ref()?;
        let token = signal.get("token_address").and_then(|v| v.as_str())?;
        let exp = signal.get("experiment_id").and_then(|v| v.as_str())?;
        let created = signal
            .get("created_at")
            .map(crate::entities::js_to_string)
            .unwrap_or_else(|| "undefined".to_string());
        match db.count_buy_signals(token, exp, &created) {
            Ok(Some(c)) => Some(c),
            _ => None,
        }
    }

    pub fn send_signal_notification(&self, signal: &Value, experiment_info: &Value) {
        if !self.enabled {
            return;
        }
        let token_address = signal
            .get("token_address")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let experiment_id = signal
            .get("experiment_id")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let token_info = self.get_token_discovery_info(token_address, experiment_id);
        let action = signal.get("action").and_then(|v| v.as_str()).unwrap_or("");
        let message = if action == "buy" {
            let narrative = self.get_narrative_info(token_address);
            let idx = self.get_buy_signal_index(signal);
            self.format_buy_signal_message(signal, &token_info, narrative.as_ref(), experiment_info, idx)
        } else {
            self.format_sell_signal_message(signal, &token_info, experiment_info)
        };
        match self.send_with_retry(&message, None) {
            Ok(_) => {
                let symbol = signal.get("token_symbol").and_then(|v| v.as_str()).unwrap_or("");
                self.console
                    .log(&format!("📱 Telegram通知发送成功: {} {}", symbol, action));
            }
            Err(e) => {
                self.console
                    .error(&format!("📱 Telegram通知发送失败: {}", e));
            }
        }
    }

    pub fn format_buy_signal_message(
        &self,
        signal: &Value,
        _token_info: &Value,
        narrative_info: Option<&Value>,
        _experiment_info: &Value,
        buy_signal_index: Option<i64>,
    ) -> String {
        let metadata = signal.get("metadata").cloned().unwrap_or_else(|| json!({}));
        let tf = metadata.get("trendFactors").cloned().unwrap_or_else(|| json!({}));
        let executed = signal.get("executed") == Some(&Value::Bool(true));
        let execution_status = if executed { "✅已执行" } else { "🚫被拒绝" };
        let token_symbol = signal
            .get("token_symbol")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("UNKNOWN");
        let token_address = signal
            .get("token_address")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let short_address = self.shorten_address(token_address);
        let index_str = match buy_signal_index {
            Some(i) if i != 0 => format!("#{} ", i),
            _ => String::new(),
        };
        let chain = signal
            .get("chain")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("bsc")
            .to_uppercase();
        let mut message = format!(
            "――――――――――――――\n🟢 买入 {}【{}】 | *{}* | `{}` | {}\n\n",
            index_str, execution_status, token_symbol, short_address, chain
        );
        let mut price_parts: Vec<String> = Vec::new();
        let rf = metadata.get("regularFactors").cloned().unwrap_or_else(|| json!({}));
        let fdv = value_nullish(&rf, "fdv")
            .or_else(|| value_nullish(&tf, "fdv"));
        if let Some(v) = fdv {
            price_parts.push(format!("市值: `{}`", self.format_number(v, 1)));
        }
        if let Some(v) = value_nullish(&tf, "earlyReturn") {
            price_parts.push(format!("涨幅: `{}`", self.format_percent(v)));
        }
        if !price_parts.is_empty() {
            message.push_str(&format!("💵 {}\n", price_parts.join(" | ")));
        }

        match narrative_info {
            Some(n) => {
                let summary = n.get("summary").cloned().unwrap_or_else(|| json!({}));
                let rating_key = summary.get("rating").and_then(|v| v.as_str()).unwrap_or("");
                let (rating_label, rating_emoji) = match rating_key {
                    "high" => ("高质量", "🚀"),
                    "mid" => ("中等", "📊"),
                    "low" => ("低质量", "📉"),
                    "unrated" => ("未评级", "❓"),
                    _ => ("未知", "❓"),
                };
                let score_str = match summary.get("score").and_then(|v| v.as_f64()) {
                    Some(v) => format!(
                        " | 分数: `{}`",
                        richer_core::jsnum::to_fixed(v, Some(&richer_core::jsnum::JsValue::Number(1.0)))
                            .unwrap_or_else(|_| richer_core::js::js_number_to_string(v))
                    ),
                    None => String::new(),
                };
                message.push_str(&format!(
                    "\n{} *叙事评级: {}*{}\n",
                    rating_emoji, rating_label, score_str
                ));
                if let Some(reason) = summary.get("reason").and_then(|v| v.as_str()) {
                    if !reason.is_empty() {
                        let truncated = if reason.chars().count() > 300 {
                            format!("{}...", reason.chars().take(300).collect::<String>())
                        } else {
                            reason.to_string()
                        };
                        message.push_str(&format!("{}\n", truncated));
                    }
                }
                for (stage_name, label) in [
                    ("prestage", "预处理"),
                    ("event", "事件判定"),
                    ("eventScore", "事件评分"),
                    ("relation", "关联与代币"),
                ] {
                    let stage = match n.get(stage_name) {
                        Some(s) if crate::entities::js_truthy(s) => s,
                        _ => continue,
                    };
                    let pass_icon = match stage.get("pass") {
                        Some(Value::Bool(true)) => "✅",
                        Some(Value::Bool(false)) => "❌",
                        _ => "⚪",
                    };
                    let score_part = match stage.get("score").and_then(|v| v.as_f64()) {
                        Some(v) => format!(
                            " `{}`",
                            richer_core::jsnum::to_fixed(v, Some(&richer_core::jsnum::JsValue::Number(1.0)))
                                .unwrap_or_else(|_| richer_core::js::js_number_to_string(v))
                        ),
                        None => String::new(),
                    };
                    let cat_part = match stage.get("category").and_then(|v| v.as_str()) {
                        Some(c) if !c.is_empty() => format!(" [{}]", c),
                        _ => String::new(),
                    };
                    message.push_str(&format!(
                        "{} {}{}{}\n",
                        pass_icon, label, cat_part, score_part
                    ));
                    if let Some(reason) = stage.get("reason").and_then(|v| v.as_str()) {
                        if !reason.is_empty() {
                            let short = if reason.chars().count() > 120 {
                                format!("{}...", reason.chars().take(120).collect::<String>())
                            } else {
                                reason.to_string()
                            };
                            message.push_str(&format!("   {}\n", short));
                        }
                    }
                }
            }
            None => {
                message.push_str("\n❓ 无叙事分析数据\n");
            }
        }

        if !executed {
            let pr = metadata
                .get("preBuyCheckResult")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let execution_reason = metadata
                .get("execution_reason")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .or_else(|| signal.get("execution_reason").and_then(|v| v.as_str()).filter(|s| !s.is_empty()))
                .or_else(|| pr.get("reason").and_then(|v| v.as_str()).filter(|s| !s.is_empty()))
                .or_else(|| pr.get("checkReason").and_then(|v| v.as_str()).filter(|s| !s.is_empty()))
                .unwrap_or("未知原因");
            message.push_str(&format!("\n🚫 {}\n", execution_reason));
        }

        let gmgn_url = self.build_gmgn_url(token_address, signal.get("chain").and_then(|v| v.as_str()));
        let exp_id = signal
            .get("experiment_id")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                metadata
                    .get("experiment_id")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or("undefined");
        let signals_url = format!("{}/experiment/{}/signals", self.web_base_url, exp_id);
        message.push_str(&format!("\n🔗 [GMGN]({}) | [信号]({})", gmgn_url, signals_url));
        message
    }

    pub fn format_sell_signal_message(
        &self,
        signal: &Value,
        _token_info: &Value,
        _experiment_info: &Value,
    ) -> String {
        let metadata = signal.get("metadata").cloned().unwrap_or_else(|| json!({}));
        let executed = signal.get("executed") == Some(&Value::Bool(true));
        let execution_status = if executed { "✅已执行" } else { "🚫被拒绝" };
        let token_symbol = signal
            .get("token_symbol")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("UNKNOWN");
        let token_address = signal
            .get("token_address")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let short_address = self.shorten_address(token_address);
        let tf = metadata.get("trendFactors").cloned().unwrap_or_else(|| json!({}));
        let chain = signal
            .get("chain")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("bsc")
            .to_uppercase();
        let mut message = format!(
            "――――――――――――――\n🔴 卖出【{}】 | *{}* | `{}` | {}\n\n",
            execution_status, token_symbol, short_address, chain
        );
        let mut holding_parts: Vec<String> = Vec::new();
        let rf = metadata.get("regularFactors").cloned().unwrap_or_else(|| json!({}));
        let fdv = value_nullish(&rf, "fdv").or_else(|| value_nullish(&tf, "fdv"));
        if let Some(v) = fdv {
            holding_parts.push(format!("市值: `{}`", self.format_number(v, 1)));
        }
        if let Some(p) = metadata.get("profitPercent").and_then(|v| v.as_f64()) {
            let icon = if p >= 0.0 { "📈" } else { "📉" };
            holding_parts.push(format!("利润: {}`{}`", icon, self.format_percent(p)));
        }
        if let Some(d) = metadata.get("holdDuration").and_then(|v| v.as_f64()) {
            let mins = richer_core::jsnum::floor(d / 60000.0);
            let hours = richer_core::jsnum::floor(mins / 60.0);
            if hours > 0.0 {
                let rem = mins % 60.0;
                holding_parts.push(format!(
                    "持仓: `{}时{}分`",
                    richer_core::js::js_number_to_string(hours),
                    richer_core::js::js_number_to_string(rem)
                ));
            } else {
                holding_parts.push(format!(
                    "持仓: `{}分`",
                    richer_core::js::js_number_to_string(mins)
                ));
            }
        }
        if let Some(cards) = metadata.get("cards").filter(|v| crate::entities::js_truthy(v)) {
            let text = if cards == &Value::String("all".to_string()) {
                "全部".to_string()
            } else {
                format!("{}卡", crate::entities::js_to_string(cards))
            };
            holding_parts.push(format!("卖出: `{}`", text));
        }
        if !holding_parts.is_empty() {
            message.push_str(&format!("💰 {}\n", holding_parts.join(" | ")));
        }
        if !executed {
            let reason = metadata
                .get("execution_reason")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("未知原因");
            message.push_str(&format!("🚫 {}\n", reason));
        }
        let gmgn_url = self.build_gmgn_url(token_address, signal.get("chain").and_then(|v| v.as_str()));
        let exp_id = signal
            .get("experiment_id")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                metadata
                    .get("experiment_id")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or("undefined");
        let signals_url = format!("{}/experiment/{}/signals", self.web_base_url, exp_id);
        message.push_str(&format!("\n🔗 [GMGN]({}) | [信号]({})", gmgn_url, signals_url));
        message
    }

    pub fn format_stats_message(
        &self,
        experiment_id: &str,
        experiment_name: &str,
        stats: &Value,
        mode: &str,
    ) -> String {
        let mode_emoji = if mode == "live" {
            "🔴"
        } else if mode == "backtest" {
            "📊"
        } else {
            "🟢"
        };
        let mode_text = if mode == "live" {
            "实盘"
        } else if mode == "backtest" {
            "回测"
        } else {
            "虚拟"
        };
        let display_name = if experiment_name.is_empty() {
            let short: String = experiment_id.chars().take(8).collect();
            format!("实验 {}", short)
        } else {
            experiment_name.to_string()
        };
        let calculated_at = stats
            .get("calculatedAt")
            .cloned()
            .filter(|v| crate::entities::js_truthy(v))
            .unwrap_or_else(|| Value::String(self.clock.now_iso()));
        let calculated_ms = match &calculated_at {
            // JS `new Date(unparseableString)` is Invalid Date (NaN fields), not
            // "now"; numeric values are epoch ms.
            Value::String(s) => parse_iso_ms(s).unwrap_or(f64::NAN),
            Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
            _ => self.clock.now_ms(),
        };
        let numish = |key: &str| -> f64 {
            stats
                .get(key)
                .and_then(|v| v.as_f64())
                .filter(|v| !v.is_nan() && *v != 0.0)
                .unwrap_or(0.0)
        };
        let fixed = |x: f64, d: usize| {
            richer_core::jsnum::to_fixed(x, Some(&richer_core::jsnum::JsValue::Number(d as f64)))
                .unwrap_or_else(|_| richer_core::js::js_number_to_string(x))
        };
        // JS `stats.tokenCount || 0`: null / undefined / false / "" / 0 / NaN
        // all collapse to "0"; truthy values keep JS template stringification.
        let js_or_zero = |key: &str| -> String {
            match stats.get(key) {
                Some(v) if crate::entities::js_truthy(v) => crate::entities::js_to_string(v),
                _ => "0".to_string(),
            }
        };
        let token_count = js_or_zero("tokenCount");
        let profit_count = js_or_zero("profitCount");
        let loss_count = js_or_zero("lossCount");
        format!(
            "{} *实验统计报告*\n\n📊 *{}* ({})\n\n━━━━━━━━━━━━━━━\n\n💰 *收益统计:*\n  • 交易代币: `{}`个\n  • 盈利代币: `{}`个\n  • 亏损代币: `{}`个\n  • 胜率: `{}%`\n  • 总收益率: `{}%`\n\n💵 *资金变化:*\n  • BNB变化: `{}`\n  • 总花费: `{}`\n  • 总收入: `{}`\n\n🔗 *查看详情:*\n  [📋 实验页面]({}/experiment/{})\n\n🕐 计算时间: `{}`\n",
            mode_emoji,
            display_name,
            mode_text,
            token_count,
            profit_count,
            loss_count,
            fixed(numish("winRate"), 1),
            fixed(numish("totalReturn"), 2),
            fixed(numish("bnbChange"), 4),
            fixed(numish("totalSpent"), 4),
            fixed(numish("totalReceived"), 4),
            self.web_base_url,
            experiment_id,
            self.format_date(calculated_ms)
        )
    }

    pub fn send_stats_notification(
        &self,
        experiment_id: &str,
        experiment_name: &str,
        stats: &Value,
        mode: &str,
    ) {
        if !self.enabled {
            return;
        }
        let message = self.format_stats_message(experiment_id, experiment_name, stats, mode);
        match self.send_with_retry(&message, None) {
            Ok(_) => self
                .console
                .log(&format!("📱 统计通知发送成功: {}", experiment_name)),
            Err(e) => self
                .console
                .error(&format!("📱 统计通知发送失败: {}", e)),
        }
    }

    /// `testConnection()`: no `getMe`; sends fixed test message; true or throw.
    pub fn test_connection(&self) -> Result<bool, String> {
        let now = self.clock.now_ms();
        let test_message = format!(
            "🧪 *Telegram 连接测试*\n\n✅ Bot Token 配置正确\n✅ Channel ID 配置正确\n🕐 测试时间: {}\n\n如果看到此消息，说明通知系统工作正常！",
            self.format_date(now)
        );
        match self.send_message(&test_message) {
            Ok(_) => {
                self.console.log("📱 Telegram 连接测试成功");
                Ok(true)
            }
            Err(e) => {
                self.console
                    .error(&format!("📱 Telegram 连接测试失败: {}", e));
                Err(e)
            }
        }
    }
}

fn value_nullish(v: &Value, key: &str) -> Option<f64> {
    match v.get(key) {
        Some(Value::Number(n)) => n.as_f64().filter(|x| !x.is_nan()),
        _ => None,
    }
}

fn parse_iso_ms(s: &str) -> Option<f64> {
    // Minimal ISO-8601 UTC parser for YYYY-MM-DDTHH:MM:SS(.mmm)Z
    if s.len() < 20 || !s.ends_with('Z') {
        return None;
    }
    let year: i64 = s.get(0..4)?.parse().ok()?;
    let month: i64 = s.get(5..7)?.parse().ok()?;
    let day: i64 = s.get(8..10)?.parse().ok()?;
    let hour: i64 = s.get(11..13)?.parse().ok()?;
    let minute: i64 = s.get(14..16)?.parse().ok()?;
    let second: i64 = s.get(17..19)?.parse().ok()?;
    let ms: i64 = if s.len() > 20 {
        s.get(20..23).and_then(|x| x.parse().ok()).unwrap_or(0)
    } else {
        0
    };
    let days = days_from_civil(year, month, day);
    Some((days * 86_400_000 + hour * 3_600_000 + minute * 60_000 + second * 1000 + ms) as f64)
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// `_notifyLiveAlert(title, message)` engine helper: always logs error line
/// first; then best-effort Telegram send with warning on failure.
pub fn notify_live_alert(
    logger: &dyn ThreeArgLogger,
    experiment_id: &str,
    notifier: Option<&TelegramNotifier>,
    title: &str,
    message: &str,
) {
    logger.error(
        experiment_id,
        "LiveAlert",
        &format!("{} | {}", title, message),
    );
    if let Some(n) = notifier {
        let text = format!("⚠️ [{}] {}\n{}", experiment_id, title, message);
        if let Err(e) = n.send_message(&text) {
            logger.warn(
                experiment_id,
                "LiveAlert",
                &format!("Telegram 推送失败: {}", e),
            );
        }
    }
}

pub fn empty_telegram_config() -> Value {
    let mut m = Map::new();
    m.insert("enabled".to_string(), Value::Bool(false));
    Value::Object(m)
}
