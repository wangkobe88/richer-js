//! `WalletAnalysisDataService` port (`src/web/services/WalletAnalysisDataService.js`)
//! plus the W8 injection surfaces (`Sleeper`, `TaskSpawner`).
//!
//! Pure service layer: DB via `WebDb`, AVE via `AveHttp`, clock, logger,
//! sleeper and task spawner are all injected (zero real network / zero sleep
//! in tests).

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::config::WebEnv;
use crate::db::{DbResponse, WebDb};
use crate::logger::Log;
use crate::repo::{self, Query};
use crate::services::ave_client::base::{js_rel_gte, or_value};
use crate::services::ave_client::{AveClient, AveHttp, DEFAULT_BASE_URL, DEFAULT_TIMEOUT_MS};
use crate::time_fmt::{iso_now, WebClock};
use crate::js;
use richer_strategy::strategy::value::JsVal;

/// Injected delay primitive (rate limiting). Production uses the system
/// sleeper; tests record delays and advance a step clock with zero wait.
pub trait Sleeper: Send + Sync {
    fn sleep_ms(&self, ms: u64);
}

#[derive(Debug, Default)]
pub struct SystemSleeper;

impl Sleeper for SystemSleeper {
    fn sleep_ms(&self, ms: u64) {
        if ms > 0 {
            std::thread::sleep(std::time::Duration::from_millis(ms));
        }
    }
}

#[derive(Debug, Default)]
pub struct NoopSleeper;

impl Sleeper for NoopSleeper {
    fn sleep_ms(&self, _ms: u64) {}
}

/// Background task executor for `generate-profiles`. Production spawns a
/// thread; fixtures/tests use [`ManualSpawner`] for deterministic control.
pub trait TaskSpawner: Send + Sync {
    fn spawn(&self, task: Box<dyn FnOnce() + Send + 'static>);
}

#[derive(Debug, Default)]
pub struct ThreadSpawner;

impl TaskSpawner for ThreadSpawner {
    fn spawn(&self, task: Box<dyn FnOnce() + Send + 'static>) {
        let _ = std::thread::Builder::new()
            .name("richer-wallet-profile".to_string())
            .spawn(task);
    }
}

/// Manual spawner: queues closures without executing them. Tests can inspect
/// or run queued tasks deterministically (no race).
#[derive(Default)]
pub struct ManualSpawner {
    queue: Mutex<Vec<Box<dyn FnOnce() + Send + 'static>>>,
}

impl ManualSpawner {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn pending(&self) -> usize {
        match self.queue.lock() {
            Ok(g) => g.len(),
            Err(p) => p.into_inner().len(),
        }
    }

    pub fn run_all(&self) {
        loop {
            let next = match self.queue.lock() {
                Ok(mut g) => g.pop(),
                Err(p) => p.into_inner().pop(),
            };
            match next {
                Some(task) => task(),
                None => break,
            }
        }
    }
}

impl TaskSpawner for ManualSpawner {
    fn spawn(&self, task: Box<dyn FnOnce() + Send + 'static>) {
        match self.queue.lock() {
            Ok(mut g) => g.push(task),
            Err(p) => p.into_inner().push(task),
        }
    }
}

/// `config.ave.apiUrl || 'https://prod.ave-api.com'` and
/// `config.ave.timeout || 30000`.
pub fn resolve_ave_config(default_config: &Value) -> (String, u64) {
    let ave = match default_config {
        Value::Object(map) => map.get("ave").cloned(),
        _ => None,
    };
    let (url, timeout) = match ave {
        Some(Value::Object(map)) => (map.get("apiUrl").cloned(), map.get("timeout").cloned()),
        _ => (None, None),
    };
    let base_url = match url {
        Some(v) if js::truthy(&v) => js::to_string_js(&v),
        _ => DEFAULT_BASE_URL.to_string(),
    };
    let timeout_ms = match timeout {
        Some(v) if js::truthy(&v) => {
            let n = js::js_number(Some(&v));
            if n.is_finite() && n >= 0.0 {
                n as u64
            } else {
                DEFAULT_TIMEOUT_MS
            }
        }
        _ => DEFAULT_TIMEOUT_MS,
    };
    (base_url, timeout_ms)
}

pub fn env_ave_key(env: &WebEnv) -> Option<String> {
    env.ave_api_key().map(str::to_string)
}

pub const ALGORITHM_CONFIG: [(&str, f64); 4] = [
    ("pureFakePumpThreshold", 0.8),
    ("minFakePumpCount", 3.0),
    ("mixedFakePumpThreshold", 0.4),
    ("singleAttemptThreshold", 1.0),
];

/// Spread two JS values like `{ ...ALGORITHM_CONFIG, ...algorithmConfig }`.
pub fn merged_algorithm_config(algorithm_config: Option<&JsVal>) -> JsVal {
    let mut entries: Vec<(String, JsVal)> = ALGORITHM_CONFIG
        .iter()
        .map(|(k, v)| ((*k).to_string(), JsVal::Number(*v)))
        .collect();
    let mut set = |k: String, v: JsVal| {
        if let Some(slot) = entries.iter_mut().find(|(ek, _)| *ek == k) {
            slot.1 = v;
        } else {
            entries.push((k, v));
        }
    };
    match algorithm_config {
        Some(JsVal::Object(items)) => {
            for (k, v) in items.iter() {
                set(k.clone(), v.clone());
            }
        }
        Some(JsVal::Array(items)) => {
            for (i, v) in items.iter().enumerate() {
                set(i.to_string(), v.clone());
            }
        }
        Some(JsVal::String(s)) => {
            for (i, ch) in s.chars().enumerate() {
                set(i.to_string(), JsVal::String(ch.to_string()));
            }
        }
        _ => {}
    }
    JsVal::Object(Arc::new(entries))
}

fn jv_get<'a>(obj: &'a JsVal, key: &str) -> Option<&'a JsVal> {
    match obj {
        JsVal::Object(entries) => entries
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v),
        _ => None,
    }
}

/// Config lookup for `{...ALGORITHM_CONFIG, ...algorithmConfig}`: an override
/// key wins even when its value is falsy (`0` / `null` / `false` / `""`);
/// only a missing key falls back to the default.
fn jv_get_default(obj: &JsVal, key: &str, default: f64) -> JsVal {
    jv_get(obj, key)
        .cloned()
        .unwrap_or(JsVal::Number(default))
}

fn js_add(a: &JsVal, b: &JsVal) -> JsVal {
    let pa = a.js_to_primitive_checked().unwrap_or(JsVal::Undefined);
    let pb = b.js_to_primitive_checked().unwrap_or(JsVal::Undefined);
    match (&pa, &pb) {
        (JsVal::String(_), _) | (_, JsVal::String(_)) => {
            JsVal::String(format!("{}{}", pa.js_to_string(), pb.js_to_string()))
        }
        _ => JsVal::Number(pa.js_to_number() + pb.js_to_number()),
    }
}

fn js_num_value_result(v: f64) -> Value {
    js::js_num_value(v)
}

fn jv_to_fixed_pct(ratio: f64) -> String {
    js::js_to_fixed(ratio * 100.0, 1)
}

/// `_calculateLabel(categories, config)` (WalletAnalysisDataService 616-675).
pub fn calculate_label(categories: &JsVal, config: &JsVal) -> Result<Value, String> {
    let read = |key: &str| -> Result<JsVal, String> {
        match categories {
            JsVal::Null => Err(format!(
                "Cannot read properties of null (reading '{key}')"
            )),
            JsVal::Undefined => Err(format!(
                "Cannot read properties of undefined (reading '{key}')"
            )),
            JsVal::Object(_) => Ok(jv_get(categories, key).cloned().unwrap_or(JsVal::Undefined)),
            JsVal::Array(_) | JsVal::String(_) | JsVal::Number(_) | JsVal::Bool(_) => {
                Ok(JsVal::Undefined)
            }
        }
    };
    let fake_pump_raw = read("fake_pump")?;
    let fake_pump_count = if fake_pump_raw.js_truthy() {
        fake_pump_raw
    } else {
        JsVal::Number(0.0)
    };
    let field_or_zero = |key: &str| -> Result<JsVal, String> {
        let raw = read(key)?;
        Ok(if raw.js_truthy() {
            raw
        } else {
            JsVal::Number(0.0)
        })
    };
    let mut other = field_or_zero("no_user")?;
    other = js_add(&other, &field_or_zero("low_quality")?);
    other = js_add(&other, &field_or_zero("mid_quality")?);
    other = js_add(&other, &field_or_zero("high_quality")?);
    let total_count = js_add(&fake_pump_count, &other);

    if total_count.js_strict_eq(&JsVal::Number(0.0)) {
        return Ok(label_result("good_holder", Value::from(0), "无参与记录"));
    }
    let fake_pump_ratio = fake_pump_count.js_to_number() / total_count.js_to_number();
    if fake_pump_count.js_strict_eq(&JsVal::Number(0.0)) {
        return Ok(label_result("good_holder", Value::from(1), "无流水盘参与"));
    }
    let pure_threshold = jv_get_default(config, "pureFakePumpThreshold", 0.8);
    if js_rel_gte(&JsVal::Number(fake_pump_ratio), &pure_threshold) {
        let reason = format!("纯流水盘占比{}%", jv_to_fixed_pct(fake_pump_ratio));
        return Ok(label_result(
            "pump_group",
            js_num_value_result(fake_pump_ratio),
            &reason,
        ));
    }
    let min_count = jv_get_default(config, "minFakePumpCount", 3.0);
    let mixed_threshold = jv_get_default(config, "mixedFakePumpThreshold", 0.4);
    if js_rel_gte(&fake_pump_count, &min_count)
        && js_rel_gte(&JsVal::Number(fake_pump_ratio), &mixed_threshold)
    {
        let reason = format!(
            "混合型重度流水盘 ({}次, {}%)",
            fake_pump_count.js_to_string(),
            jv_to_fixed_pct(fake_pump_ratio)
        );
        return Ok(label_result(
            "pump_group",
            js_num_value_result(fake_pump_ratio * 0.8),
            &reason,
        ));
    }
    let single = jv_get(config, "singleAttemptThreshold")
        .cloned()
        .unwrap_or(JsVal::Undefined);
    if fake_pump_count.js_strict_eq(&single) {
        return Ok(label_result(
            "good_holder",
            js_num_value_result(1.0 - fake_pump_ratio),
            "单次试探性参与",
        ));
    }
    let reason = format!(
        "混合型轻度流水盘 ({}次, {}%)",
        fake_pump_count.js_to_string(),
        jv_to_fixed_pct(fake_pump_ratio)
    );
    Ok(label_result("good_holder", Value::from(0.5), &reason))
}

fn label_result(label: &str, confidence: Value, reason: &str) -> Value {
    let mut map = Map::new();
    map.insert("label".to_string(), Value::String(label.to_string()));
    map.insert("confidence".to_string(), confidence);
    map.insert("reason".to_string(), Value::String(reason.to_string()));
    Value::Object(map)
}

struct Profile {
    wallet_address: String,
    total_participations: i64,
    early_trade_count: i64,
    categories: Vec<(String, i64)>,
    tokens_len: usize,
}

#[derive(Debug, Clone, Default)]
pub struct ProfileFilters {
    pub label: Option<Value>,
    pub dominant_category: Option<Value>,
    pub search: Option<Value>,
    pub page: Option<f64>,
    pub limit: Option<f64>,
}

#[derive(Clone)]
pub struct WalletAnalysisService {
    pub db: Arc<dyn WebDb>,
    pub env: WebEnv,
    pub clock: Arc<dyn WebClock>,
    pub logger: Arc<dyn Log>,
    pub ave_http: Arc<dyn AveHttp>,
    pub sleeper: Arc<dyn Sleeper>,
    pub default_config: Value,
    pub tasks: Arc<Mutex<HashMap<String, Value>>>,
    pub spawner: Arc<dyn TaskSpawner>,
}

impl WalletAnalysisService {
    pub fn from_state(state: &WebAppState) -> Self {
        Self {
            db: state.db.clone(),
            env: state.env.clone(),
            clock: state.clock.clone(),
            logger: state.logger.clone(),
            ave_http: state.ave_http.clone(),
            sleeper: state.sleeper.clone(),
            default_config: state.default_config.clone(),
            tasks: state.wallet_tasks.clone(),
            spawner: state.task_spawner.clone(),
        }
    }

    fn exec(&self, q: Query) -> Result<DbResponse, String> {
        repo::exec(self.db.as_ref(), q).map_err(|e| e.message)
    }

    fn now_iso(&self) -> Result<String, String> {
        iso_now(self.clock.as_ref()).map_err(|e| e.message().to_string())
    }

    fn ave_client(&self, api_key: Option<String>) -> AveClient {
        let (base_url, timeout_ms) = resolve_ave_config(&self.default_config);
        AveClient::new(self.ave_http.clone(), base_url, timeout_ms, api_key)
    }

    /// `getAvailableExperiments()`.
    pub fn get_available_experiments(&self) -> Result<Vec<Value>, String> {
        let q = Query::select(
            "experiments",
            "id, experiment_name, created_at, blockchain, status",
        )
        .order("created_at", false)
        .limit(100);
        let resp = self.exec(q)?;
        let mut out = Vec::with_capacity(resp.rows.len());
        for exp in resp.rows {
            let id = exp.get("id").cloned().unwrap_or(Value::Null);
            let count_q = Query::count_head_columns("experiment_tokens", "*")
                .eq("experiment_id", id);
            let count = match repo::exec(self.db.as_ref(), count_q) {
                Ok(r) => r.count.unwrap_or(0),
                Err(_) => 0,
            };
            let mut map = match exp {
                Value::Object(m) => m,
                _ => Map::new(),
            };
            map.insert("tokenCount".to_string(), Value::from(count));
            out.push(Value::Object(map));
        }
        Ok(out)
    }

    /// `getAllExperiments()` (paginated 100/request, `.range().order()` order).
    pub fn get_all_experiments(&self) -> Result<Vec<Value>, String> {
        let mut all = Vec::new();
        let mut page: i64 = 0;
        let page_size: i64 = 100;
        loop {
            let q = Query::select("experiments", "id, experiment_name")
                .range(page * page_size, (page + 1) * page_size - 1)
                .order("created_at", false);
            let resp = self.exec(q)?;
            if !resp.rows.is_empty() {
                let len = resp.rows.len();
                all.extend(resp.rows);
                if len as i64 == page_size {
                    page += 1;
                    continue;
                }
            }
            break;
        }
        Ok(all)
    }

    /// `_getExperimentTokens(experimentId)` (errors swallowed → `[]`; `57014`
    /// returns the partial rows gathered so far). `experimentId` is passed to
    /// the query as the raw JS value (`.eq('experiment_id', experimentId)`).
    pub fn get_experiment_tokens(&self, experiment_id: &str) -> Vec<Value> {
        self.get_experiment_tokens_typed(&Value::String(experiment_id.to_string()))
    }

    fn get_experiment_tokens_typed(&self, experiment_id: &Value) -> Vec<Value> {
        let label = js::to_string_js(experiment_id);
        let mut all_tokens: Vec<Value> = Vec::new();
        let mut page: i64 = 0;
        let page_size: i64 = 100;
        let mut has_more = true;
        let mut empty_count = 0usize;
        while has_more && empty_count < 3 {
            let q = Query::select(
                "experiment_tokens",
                "token_address, token_symbol, blockchain, human_judges",
            )
            .eq("experiment_id", experiment_id.clone())
            .not_is_null("human_judges")
            .range(page * page_size, (page + 1) * page_size - 1);
            match repo::exec(self.db.as_ref(), q) {
                Ok(resp) => {
                    if !resp.rows.is_empty() {
                        let len = resp.rows.len();
                        all_tokens.extend(resp.rows);
                        has_more = len as i64 == page_size;
                        page += 1;
                        empty_count = 0;
                    } else {
                        empty_count += 1;
                        has_more = false;
                    }
                }
                Err(err) => {
                    if err.code.as_deref() == Some("57014") {
                        self.logger.warn(
                            "WalletAnalysis",
                            &format!(
                                "实验 {label} 查询超时，已获取 {} 条",
                                all_tokens.len()
                            ),
                        );
                        break;
                    }
                    return Vec::new();
                }
            }
        }
        all_tokens
    }

    fn annotated_token_row(
        row: &Value,
        exp_id: Option<&Value>,
    ) -> Option<(String, Value)> {
        let judges = row.get("human_judges")?;
        if !js::truthy(judges) {
            return None;
        }
        let category = match judges {
            Value::Object(m) => m.get("category").cloned(),
            _ => None,
        };
        let category = category?;
        if !js::truthy(&category) {
            return None;
        }
        let address = row.get("token_address").cloned().unwrap_or(Value::Null);
        let chain_raw = row.get("blockchain").cloned().unwrap_or(Value::Null);
        let chain = if js::truthy(&chain_raw) {
            chain_raw
        } else {
            Value::String("bsc".to_string())
        };
        let key = format!(
            "{}_{}",
            js::to_string_js(&address),
            js::to_string_js(&chain)
        );
        let mut map = Map::new();
        map.insert("address".to_string(), address);
        map.insert(
            "symbol".to_string(),
            row.get("token_symbol").cloned().unwrap_or(Value::Null),
        );
        map.insert("chain".to_string(), chain);
        map.insert("category".to_string(), category);
        if let Some(note) = match judges {
            Value::Object(m) => m.get("note").cloned(),
            _ => None,
        } {
            map.insert("note".to_string(), note);
        }
        if let Some(id) = exp_id {
            map.insert("experimentId".to_string(), id.clone());
        }
        Some((key, Value::Object(map)))
    }

    /// `getAnnotatedTokens(experimentId=null)`.
    pub fn get_annotated_tokens(
        &self,
        experiment_id: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        let mut order: Vec<String> = Vec::new();
        let mut map: HashMap<String, Value> = HashMap::new();
        let mut insert = |key: String, value: Value| {
            if !map.contains_key(&key) {
                order.push(key.clone());
                map.insert(key, value);
            }
        };
        if let Some(exp_id) = experiment_id {
            let tokens = self.get_experiment_tokens(exp_id);
            for token in &tokens {
                // Single-experiment branch reads `token.experiment_id` (not
                // selected by `_getExperimentTokens` → undefined/omitted).
                if let Some((key, value)) = Self::annotated_token_row(token, None) {
                    insert(key, value);
                }
            }
        } else {
            let experiments = self.get_all_experiments()?;
            self.logger.info(
                "WalletAnalysis",
                &format!("获取 {} 个实验的标注代币...", experiments.len()),
            );
            let batch_size = 10usize;
            let mut i = 0usize;
            while i < experiments.len() {
                let batch_end = (i + batch_size).min(experiments.len());
                for exp in &experiments[i..batch_end] {
                    // JS `.eq('experiment_id', exp.id)` passes the raw value
                    // (missing → null-ish filter); response `experimentId`
                    // keeps the raw `exp.id` (undefined → property omitted).
                    let exp_id_value = exp.get("id").cloned().unwrap_or(Value::Null);
                    let tokens = self.get_experiment_tokens_typed(&exp_id_value);
                    for token in &tokens {
                        if let Some((key, value)) =
                            Self::annotated_token_row(token, exp.get("id"))
                        {
                            insert(key, value);
                        }
                    }
                    self.sleeper.sleep_ms(200);
                }
                if i + batch_size < experiments.len() {
                    self.sleeper.sleep_ms(100);
                }
                i += batch_size;
            }
        }
        let tokens: Vec<Value> = order
            .into_iter()
            .filter_map(|k| map.remove(&k))
            .collect();
        self.logger.info(
            "WalletAnalysis",
            &format!("找到 {} 个已标注代币", tokens.len()),
        );
        Ok(tokens)
    }

    /// `getEarlyTraders(tokenAddress, chain='bsc')` — walks AVE token detail +
    /// short-window swap pages, extracting lowercase trader addresses in first
    /// seen order. Any failure warns and returns an empty list (never throws).
    pub fn get_early_traders(&self, token_address: &str, chain: &str) -> Vec<String> {
        match self.try_get_early_traders(token_address, chain) {
            Ok(v) => v,
            Err(message) => {
                let prefix: String = token_address.chars().take(10).collect();
                self.logger.warn(
                    "WalletAnalysis",
                    &format!("获取代币 {prefix}... 早期交易者失败: {message}"),
                );
                Vec::new()
            }
        }
    }

    fn try_get_early_traders(
        &self,
        token_address: &str,
        chain: &str,
    ) -> Result<Vec<String>, String> {
        let api_key = match env_ave_key(&self.env) {
            Some(k) => k,
            None => {
                self.logger.warn(
                    "WalletAnalysis",
                    "AVE_API_KEY 未设置，无法获取早期交易者",
                );
                return Ok(Vec::new());
            }
        };
        let client = self.ave_client(Some(api_key));
        let token_id = format!("{token_address}-{chain}");
        let detail = client
            .get_token_detail(&JsVal::String(token_id))
            .map_err(|e| e.message)?;
        let token_obj = match detail.get("token") {
            Some(v) if js::truthy(v) => v.clone(),
            _ => return Ok(Vec::new()),
        };
        let launch_at_raw = token_obj.get("launch_at").cloned().unwrap_or(Value::Null);
        if !js::truthy(&launch_at_raw) {
            let prefix: String = token_address.chars().take(10).collect();
            self.logger.warn(
                "WalletAnalysis",
                &format!("代币 {prefix}... 没有 launch_at，跳过"),
            );
            return Ok(Vec::new());
        }
        let pairs = detail
            .get("pairs")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let token_main_pair = token_obj
            .get("main_pair")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let pair_zero = pairs
            .first()
            .and_then(|p| p.get("pair"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        // Platform lookup (DB errors swallowed).
        let db_q = Query::select("experiment_tokens", "platform")
            .eq_str("token_address", token_address)
            .eq_str("chain", chain)
            .limit(1)
            .maybe_single();
        let record_platform = match repo::exec(self.db.as_ref(), db_q) {
            Ok(resp) => resp
                .rows
                .into_iter()
                .next()
                .and_then(|row| row.get("platform").cloned())
                .filter(|v| js::truthy(v)),
            Err(_) => None,
        };
        let mut platform: Option<String> = record_platform.map(|v| js::to_string_js(&v));
        if platform.is_none() {
            if let Some(tp) = token_obj.get("platform") {
                if js::truthy(tp) {
                    platform = Some(js::to_string_js(tp));
                }
            }
        }
        if platform.is_none() {
            let main_pair = token_main_pair.clone().or_else(|| pair_zero.clone());
            if let Some(mp) = main_pair {
                if mp.ends_with("_fo") {
                    platform = Some("fourmeme".to_string());
                } else if mp.ends_with("_iportal") {
                    platform = Some("flap".to_string());
                }
            }
        }
        let platform = platform.unwrap_or_else(|| "fourmeme".to_string());
        let inner_pair = if platform == "fourmeme" {
            format!("{token_address}_fo")
        } else if platform == "flap" {
            format!("{token_address}_iportal")
        } else {
            match token_main_pair.or(pair_zero) {
                Some(mp) => mp,
                None => return Ok(Vec::new()),
            }
        };
        let pair_id = format!("{inner_pair}-{chain}");
        let launch_at = js::js_number(Some(&launch_at_raw));
        let from_time = JsVal::Number(launch_at);
        let mut current_to_time = JsVal::Number(launch_at + 180.0);

        let mut all_trades: Vec<Value> = Vec::new();
        for _ in 0..10 {
            let trades_val = client
                .get_swap_transactions(
                    &JsVal::String(pair_id.clone()),
                    Some(&JsVal::Number(300.0)),
                    Some(&from_time),
                    Some(&current_to_time),
                    Some(&JsVal::str("asc")),
                )
                .map_err(|e| e.message)?;
            let trades = trades_val.as_array().cloned().unwrap_or_default();
            if trades.is_empty() {
                break;
            }
            let len = trades.len();
            let last_time = trades
                .last()
                .and_then(|t| t.get("time").cloned())
                .unwrap_or(Value::Null);
            all_trades.extend(trades);
            if len < 300 {
                break;
            }
            current_to_time = JsVal::from_json_value(&last_time);
        }

        let mut seen: HashSet<String> = HashSet::new();
        let mut traders: Vec<String> = Vec::new();
        for tx in &all_trades {
            let from_address = tx
                .get("from_address")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| {
                    tx.get("wallet_address")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                });
            if let Some(addr) = from_address {
                let lower = addr.to_lowercase();
                if seen.insert(lower.clone()) {
                    traders.push(lower);
                }
            }
        }
        Ok(traders)
    }

    pub fn get_task_status(&self, task_id: &str) -> Value {
        match self.tasks.lock() {
            Ok(g) => g
                .get(task_id)
                .cloned()
                .unwrap_or_else(|| not_found_status()),
            Err(p) => p
                .into_inner()
                .get(task_id)
                .cloned()
                .unwrap_or_else(|| not_found_status()),
        }
    }

    fn set_task(&self, task_id: &str, status: Value) {
        match self.tasks.lock() {
            Ok(mut g) => {
                g.insert(task_id.to_string(), status);
            }
            Err(p) => {
                p.into_inner().insert(task_id.to_string(), status);
            }
        }
    }

    fn progress_status(
        progress: f64,
        message: &str,
        extra_stats: Option<Value>,
    ) -> Value {
        let mut m = Map::new();
        m.insert("status".to_string(), Value::String("running".to_string()));
        m.insert("progress".to_string(), js::js_num_value(progress));
        m.insert("message".to_string(), Value::String(message.to_string()));
        if let Some(stats) = extra_stats {
            m.insert("status".to_string(), Value::String("completed".to_string()));
            m.insert("stats".to_string(), stats);
        }
        Value::Object(m)
    }

    fn update_progress(
        &self,
        task_id: &str,
        on_progress: &mut Option<&mut dyn FnMut(&Value)>,
        status: Value,
    ) {
        self.set_task(task_id, status.clone());
        if let Some(cb) = on_progress.as_deref_mut() {
            cb(&status);
        }
    }

    /// `POST /api/wallet-analysis/generate-profiles`: synchronously applies
    /// the JS async prefix (initial 0 + progress 2) then schedules the rest on
    /// the injected spawner.
    pub fn start_generate_profiles(
        &self,
        task_id: String,
        mut on_progress: Option<Box<dyn FnMut(&Value) + Send>>,
    ) {
        let mut initial = Map::new();
        initial.insert("status".to_string(), Value::String("running".to_string()));
        initial.insert("progress".to_string(), Value::from(0));
        initial.insert("message".to_string(), Value::String("初始化...".to_string()));
        self.set_task(&task_id, Value::Object(initial));

        let step2 = Self::progress_status(2.0, "清空旧数据...", None);
        self.set_task(&task_id, step2.clone());
        if let Some(cb) = on_progress.as_deref_mut() {
            cb(&step2);
        }

        let svc = self.clone();
        let task_id_bg = task_id.clone();
        let spawner = self.spawner.clone();
        spawner.spawn(Box::new(move || {
            let mut owned = on_progress;
            let mut cb: Option<&mut dyn FnMut(&Value)> =
                owned.as_mut().map(|b| b.as_mut() as &mut dyn FnMut(&Value));
            let _ = svc.run_generate_profiles_after_start_with(&task_id_bg, &mut cb);
        }));
    }

    /// `generateProfiles(taskId, onProgress)` (synchronous call-through used
    /// by service fixtures/tests and background threads).
    pub fn generate_profiles(
        &self,
        task_id: &str,
        mut on_progress: Option<&mut dyn FnMut(&Value)>,
    ) -> Result<Value, String> {
        let mut initial = Map::new();
        initial.insert("status".to_string(), Value::String("running".to_string()));
        initial.insert("progress".to_string(), Value::from(0));
        initial.insert("message".to_string(), Value::String("初始化...".to_string()));
        self.set_task(task_id, Value::Object(initial));

        let step2 = Self::progress_status(2.0, "清空旧数据...", None);
        self.update_progress(task_id, &mut on_progress, step2);
        self.run_generate_profiles_after_start_with(task_id, &mut on_progress)
    }

    // The helper is only needed to avoid borrow friction above.
    fn run_generate_profiles_after_start_with(
        &self,
        task_id: &str,
        on_progress: &mut Option<&mut dyn FnMut(&Value)>,
    ) -> Result<Value, String> {
        match self.run_generate_profiles_after_start(task_id, on_progress) {
            Ok(v) => Ok(v),
            Err(message) => {
                let mut failed = Map::new();
                failed.insert("status".to_string(), Value::String("failed".to_string()));
                failed.insert("error".to_string(), Value::String(message.clone()));
                self.set_task(task_id, Value::Object(failed));
                Err(message)
            }
        }
    }

    fn run_generate_profiles_after_start(
        &self,
        task_id: &str,
        on_progress: &mut Option<&mut dyn FnMut(&Value)>,
    ) -> Result<Value, String> {
        // Clear old wallet_profiles; error only warns (ignored).
        let del = Query::delete("wallet_profiles").not_is_null("wallet_address");
        if let Err(err) = repo::exec(self.db.as_ref(), del) {
            self.logger.warn(
                "WalletAnalysis",
                &format!("清空 wallet_profiles 表失败: {}", err.message),
            );
        }

        let step5 = Self::progress_status(5.0, "获取标注代币...", None);
        self.update_progress(task_id, on_progress, step5);

        let tokens = self.get_annotated_tokens(None)?;
        if tokens.is_empty() {
            return Err("没有找到已标注的代币".to_string());
        }
        let step10 = Self::progress_status(
            10.0,
            &format!("找到 {} 个标注代币，开始分析...", tokens.len()),
            None,
        );
        self.update_progress(task_id, on_progress, step10);

        let mut order: Vec<String> = Vec::new();
        let mut profiles: HashMap<String, Profile> = HashMap::new();
        let total = tokens.len();
        let mut processed = 0usize;
        let mut last_progress_update = self.clock.now_ms();
        let batch_size = 5usize;
        let mut i = 0usize;
        while i < total {
            let batch_end = (i + batch_size).min(total);
            for j in i..batch_end {
                let token = &tokens[j];
                let address = token
                    .get("address")
                    .map(js::to_string_js)
                    .unwrap_or_else(|| "undefined".to_string());
                let chain = token
                    .get("chain")
                    .map(js::to_string_js)
                    .unwrap_or_else(|| "bsc".to_string());
                let category = token
                    .get("category")
                    .map(js::to_string_js)
                    .unwrap_or_else(|| "undefined".to_string());
                let traders = self.get_early_traders(&address, &chain);
                if j < batch_end - 1 {
                    self.sleeper.sleep_ms(500);
                }
                for wallet in traders {
                    if !profiles.contains_key(&wallet) {
                        order.push(wallet.clone());
                        profiles.insert(
                            wallet.clone(),
                            Profile {
                                wallet_address: wallet.clone(),
                                total_participations: 0,
                                early_trade_count: 0,
                                categories: Vec::new(),
                                tokens_len: 0,
                            },
                        );
                    }
                    if let Some(profile) = profiles.get_mut(&wallet) {
                        if let Some(slot) =
                            profile.categories.iter_mut().find(|(c, _)| *c == category)
                        {
                            slot.1 += 1;
                        } else {
                            profile.categories.push((category.clone(), 1));
                        }
                        profile.total_participations += 1;
                        profile.early_trade_count += 1;
                        if profile.tokens_len < 100 {
                            profile.tokens_len += 1;
                        }
                    }
                }
                processed += 1;
                let now = self.clock.now_ms();
                if now - last_progress_update > 1000.0 {
                    let progress =
                        (10.0 + ((processed as f64 / total as f64) * 75.0).floor()).min(85.0);
                    let status = Self::progress_status(
                        progress,
                        &format!("处理 {processed}/{total} 个代币..."),
                        None,
                    );
                    self.update_progress(task_id, on_progress, status);
                    last_progress_update = now;
                }
            }
            if i + batch_size < total {
                self.sleeper.sleep_ms(2000);
            }
            i += batch_size;
        }

        let step88 = Self::progress_status(88.0, "保存到数据库...", None);
        self.update_progress(task_id, on_progress, step88);

        let blockchain = tokens
            .first()
            .and_then(|t| t.get("chain"))
            .filter(|v| js::truthy(v))
            .map(js::to_string_js)
            .unwrap_or_else(|| "bsc".to_string());
        self.save_profiles(&order, &profiles, &blockchain)?;

        let total_wallets = order.len();
        let mut stats = Map::new();
        stats.insert(
            "totalWallets".to_string(),
            Value::from(total_wallets as i64),
        );
        stats.insert(
            "byDominantCategory".to_string(),
            Value::Object(Map::new()),
        );
        stats.insert("byLabel".to_string(), Value::Object(Map::new()));
        let stats = Value::Object(stats);

        let completed = Self::progress_status(100.0, "完成！", Some(stats.clone()));
        self.update_progress(task_id, on_progress, completed);

        let mut out = Map::new();
        out.insert("taskId".to_string(), Value::String(task_id.to_string()));
        out.insert("stats".to_string(), stats);
        out.insert("totalWallets".to_string(), Value::from(total_wallets as i64));
        Ok(Value::Object(out))
    }

    fn dominant_category(categories: &[(String, i64)]) -> Option<String> {
        let mut max_count = 0i64;
        let mut dominant: Option<String> = None;
        for (cat, count) in categories {
            if *count > max_count {
                max_count = *count;
                dominant = Some(cat.clone());
            }
        }
        dominant
    }

    fn save_profiles(
        &self,
        order: &[String],
        profiles: &HashMap<String, Profile>,
        blockchain: &str,
    ) -> Result<(), String> {
        let batch_size = 100usize;
        let mut i = 0usize;
        while i < order.len() {
            let batch_end = (i + batch_size).min(order.len());
            let mut rows: Vec<Value> = Vec::with_capacity(batch_end - i);
            for key in &order[i..batch_end] {
                let profile = match profiles.get(key) {
                    Some(p) => p,
                    None => continue,
                };
                let mut cats = Map::new();
                for (c, n) in &profile.categories {
                    cats.insert(c.clone(), Value::from(*n));
                }
                let dom = match Self::dominant_category(&profile.categories) {
                    Some(d) => Value::String(d),
                    None => Value::Null,
                };
                let updated_at = self.now_iso()?;
                let mut row = Map::new();
                row.insert(
                    "wallet_address".to_string(),
                    Value::String(profile.wallet_address.clone()),
                );
                row.insert(
                    "blockchain".to_string(),
                    Value::String(blockchain.to_string()),
                );
                row.insert(
                    "total_participations".to_string(),
                    Value::from(profile.total_participations),
                );
                row.insert(
                    "early_trade_count".to_string(),
                    Value::from(profile.early_trade_count),
                );
                row.insert("categories".to_string(), Value::Object(cats));
                row.insert("dominant_category".to_string(), dom);
                row.insert("updated_at".to_string(), Value::String(updated_at));
                rows.push(Value::Object(row));
            }
            let q = Query::upsert_conflict(
                "wallet_profiles",
                Value::Array(rows),
                "wallet_address,blockchain",
                false,
            );
            if let Err(err) = repo::exec(self.db.as_ref(), q) {
                self.logger.error(
                    "WalletAnalysis",
                    &format!("批量保存失败: {}", err.message),
                );
            }
            if i + batch_size < order.len() {
                self.sleeper.sleep_ms(100);
            }
            i += batch_size;
        }
        Ok(())
    }

    /// `generateLabels(algorithmConfig)`.
    pub fn generate_labels(&self, algorithm_config: Option<&JsVal>) -> Result<Value, String> {
        let config = merged_algorithm_config(algorithm_config);
        let q = Query::select("wallet_profiles", "*");
        let resp = self.exec(q)?;
        let mut pump_group = 0i64;
        let mut good_holder = 0i64;
        for profile in &resp.rows {
            let categories = profile
                .get("categories")
                .cloned()
                .map(|v| JsVal::from_json_value(&v))
                .unwrap_or(JsVal::Undefined);
            let label = calculate_label(&categories, &config)?;
            let label_name = label
                .get("label")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let updated_at = self.now_iso()?;
            let mut patch = Map::new();
            patch.insert(
                "label".to_string(),
                Value::String(label_name.clone()),
            );
            patch.insert(
                "label_confidence".to_string(),
                label.get("confidence").cloned().unwrap_or(Value::Null),
            );
            patch.insert(
                "label_reason".to_string(),
                label.get("reason").cloned().unwrap_or(Value::Null),
            );
            patch.insert("synced".to_string(), Value::Bool(false));
            patch.insert("updated_at".to_string(), Value::String(updated_at));
            let wallet_address = profile.get("wallet_address").cloned().unwrap_or(Value::Null);
            let blockchain = profile.get("blockchain").cloned().unwrap_or(Value::Null);
            let uq = Query::update("wallet_profiles", Value::Object(patch))
                .eq("wallet_address", wallet_address)
                .eq("blockchain", blockchain);
            // JS ignores update errors here (awaits without checking `error`).
            let _ = repo::exec(self.db.as_ref(), uq);
            if label_name == "pump_group" {
                pump_group += 1;
            } else {
                good_holder += 1;
            }
        }
        let mut stats = Map::new();
        stats.insert("pump_group".to_string(), Value::from(pump_group));
        stats.insert("good_holder".to_string(), Value::from(good_holder));
        stats.insert(
            "total".to_string(),
            Value::from(pump_group + good_holder),
        );
        let mut out = Map::new();
        out.insert("stats".to_string(), Value::Object(stats));
        Ok(Value::Object(out))
    }

    /// `syncToWallets(mode='upsert')`.
    pub fn sync_to_wallets(&self, mode: &JsVal) -> Result<Value, String> {
        let q = Query::select("wallet_profiles", "wallet_address, label, label_reason")
            .not_is_null("label");
        let resp = self.exec(q)?;
        let mut updated = 0i64;
        let mut inserted = 0i64;
        let mut skipped = 0i64;
        let mode_insert = matches!(mode, JsVal::String(s) if s == "insert");
        let mode_update = matches!(mode, JsVal::String(s) if s == "update");
        for profile in &resp.rows {
            let wallet_address = profile.get("wallet_address").cloned().unwrap_or(Value::Null);
            let label = profile.get("label").cloned().unwrap_or(Value::Null);
            let label_str = js::to_string_js(&label);
            if mode_insert {
                let existing_q = Query::select("wallets", "id")
                    .ilike("address", &js::to_string_js(&wallet_address))
                    .maybe_single();
                let existing = match repo::exec(self.db.as_ref(), existing_q) {
                    Ok(r) => r.rows.into_iter().next().filter(js::truthy),
                    Err(_) => None,
                };
                if existing.is_some() {
                    skipped += 1;
                    continue;
                }
                let mut body = Map::new();
                body.insert("address".to_string(), wallet_address.clone());
                body.insert("category".to_string(), label.clone());
                body.insert(
                    "name".to_string(),
                    Value::String(format!("{label_str}钱包")),
                );
                if repo::exec(self.db.as_ref(), Query::insert("wallets", Value::Object(body)))
                    .is_ok()
                {
                    inserted += 1;
                }
            } else if mode_update {
                let mut body = Map::new();
                body.insert("category".to_string(), label.clone());
                let uq = Query::update("wallets", Value::Object(body))
                    .ilike("address", &js::to_string_js(&wallet_address));
                if repo::exec(self.db.as_ref(), uq).is_ok() {
                    updated += 1;
                }
            } else {
                let existing_q = Query::select("wallets", "id")
                    .ilike("address", &js::to_string_js(&wallet_address))
                    .maybe_single();
                let existing = match repo::exec(self.db.as_ref(), existing_q) {
                    Ok(r) => r.rows.into_iter().next().filter(js::truthy),
                    Err(_) => None,
                };
                if let Some(row) = existing {
                    let id = row.get("id").cloned().unwrap_or(Value::Null);
                    let mut body = Map::new();
                    body.insert("category".to_string(), label.clone());
                    let uq = Query::update("wallets", Value::Object(body)).eq("id", id);
                    let _ = repo::exec(self.db.as_ref(), uq);
                    updated += 1;
                } else {
                    let mut body = Map::new();
                    body.insert("address".to_string(), wallet_address.clone());
                    body.insert("category".to_string(), label.clone());
                    body.insert(
                        "name".to_string(),
                        Value::String(format!("{label_str}钱包")),
                    );
                    let _ = repo::exec(
                        self.db.as_ref(),
                        Query::insert("wallets", Value::Object(body)),
                    );
                    inserted += 1;
                }
            }
        }
        let mut patch = Map::new();
        patch.insert("synced".to_string(), Value::Bool(true));
        let _ = repo::exec(
            self.db.as_ref(),
            Query::update("wallet_profiles", Value::Object(patch)).not_is_null("label"),
        );
        let mut out = Map::new();
        out.insert("updated".to_string(), Value::from(updated));
        out.insert("inserted".to_string(), Value::from(inserted));
        out.insert("skipped".to_string(), Value::from(skipped));
        Ok(Value::Object(out))
    }

    fn apply_profile_filters(mut q: Query, filters: &ProfileFilters) -> Query {
        if let Some(label) = &filters.label {
            if js::truthy(label) {
                q = q.eq("label", label.clone());
            }
        }
        if let Some(dominant) = &filters.dominant_category {
            if js::truthy(dominant) {
                q = q.eq("dominant_category", dominant.clone());
            }
        }
        if let Some(search) = &filters.search {
            if js::truthy(search) {
                q = q.ilike("wallet_address", &format!("%{}%", js::to_string_js(search)));
            }
        }
        q
    }

    /// `getProfiles(filters)`.
    pub fn get_profiles(&self, filters: &ProfileFilters) -> Result<Value, String> {
        let page = filters.page.filter(|n| *n != 0.0 && !n.is_nan()).unwrap_or(1.0);
        let limit = filters
            .limit
            .filter(|n| *n != 0.0 && !n.is_nan())
            .unwrap_or(50.0);
        let offset = (page - 1.0) * limit;
        let count_q = Self::apply_profile_filters(
            Query::count_head_columns("wallet_profiles", "*"),
            filters,
        );
        let total_count = match repo::exec(self.db.as_ref(), count_q) {
            Ok(r) => r.count,
            Err(_) => None,
        };
        let range_start = offset as i64;
        let range_end = (offset + limit - 1.0) as i64;
        let data_q = Self::apply_profile_filters(Query::select("wallet_profiles", "*"), filters)
            .order("total_participations", false)
            .range(range_start, range_end);
        let resp = self.exec(data_q)?;
        let mut out = Map::new();
        out.insert("profiles".to_string(), Value::Array(resp.rows));
        out.insert(
            "total".to_string(),
            Value::from(total_count.unwrap_or(0)),
        );
        out.insert("page".to_string(), js::js_num_value(page));
        out.insert("limit".to_string(), js::js_num_value(limit));
        Ok(Value::Object(out))
    }

    /// `getProfile(walletAddress, blockchain='bsc')` (any error → None).
    pub fn get_profile(&self, wallet_address: &str, blockchain: &Value) -> Option<Value> {
        let q = Query::select("wallet_profiles", "*")
            .eq_str("wallet_address", wallet_address)
            .eq("blockchain", blockchain.clone())
            .single();
        match repo::exec(self.db.as_ref(), q) {
            Ok(resp) => resp.rows.into_iter().next().filter(js::truthy),
            Err(_) => None,
        }
    }

    /// `getStats()`.
    pub fn get_stats(&self) -> Result<Value, String> {
        let count_q = Query::count_head_columns("wallet_profiles", "*");
        let total_profiles = match repo::exec(self.db.as_ref(), count_q) {
            Ok(r) => r.count.unwrap_or(0),
            Err(_) => 0,
        };
        let mut label_stats: Vec<(String, i64)> = Vec::new();
        let mut category_stats: Vec<(String, i64)> = Vec::new();
        let page_size: i64 = 1000;
        let mut offset: i64 = 0;
        loop {
            let q = Query::select("wallet_profiles", "label, dominant_category")
                .range(offset, offset + page_size - 1);
            let resp = self.exec(q)?;
            if resp.rows.is_empty() {
                break;
            }
            let len = resp.rows.len() as i64;
            for p in &resp.rows {
                if let Some(label) = p.get("label") {
                    if js::truthy(label) {
                        let key = js::to_string_js(label);
                        if let Some(slot) = label_stats.iter_mut().find(|(k, _)| *k == key) {
                            slot.1 += 1;
                        } else {
                            label_stats.push((key, 1));
                        }
                    }
                }
                if let Some(cat) = p.get("dominant_category") {
                    if js::truthy(cat) {
                        let key = js::to_string_js(cat);
                        if let Some(slot) = category_stats.iter_mut().find(|(k, _)| *k == key) {
                            slot.1 += 1;
                        } else {
                            category_stats.push((key, 1));
                        }
                    }
                }
            }
            if len == page_size {
                offset += page_size;
            } else {
                break;
            }
        }
        let last_q = Query::select("wallet_profiles", "updated_at")
            .order("updated_at", false)
            .limit(1)
            .maybe_single();
        let last_updated = match repo::exec(self.db.as_ref(), last_q) {
            Ok(resp) => resp
                .rows
                .into_iter()
                .next()
                .and_then(|row| row.get("updated_at").cloned())
                .map(|v| or_value(Some(&v), Value::Null))
                .unwrap_or(Value::Null),
            Err(_) => Value::Null,
        };
        let mut ls = Map::new();
        for (k, n) in label_stats {
            ls.insert(k, Value::from(n));
        }
        let mut cs = Map::new();
        for (k, n) in category_stats {
            cs.insert(k, Value::from(n));
        }
        let mut out = Map::new();
        out.insert("totalProfiles".to_string(), Value::from(total_profiles));
        out.insert("labelStats".to_string(), Value::Object(ls));
        out.insert("categoryStats".to_string(), Value::Object(cs));
        out.insert("lastUpdated".to_string(), last_updated);
        Ok(Value::Object(out))
    }
}

fn not_found_status() -> Value {
    let mut m = Map::new();
    m.insert("status".to_string(), Value::String("not_found".to_string()));
    Value::Object(m)
}
