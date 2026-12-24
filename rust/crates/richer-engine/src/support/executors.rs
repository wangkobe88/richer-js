//! ExecutorService + executors routes + manual-trades routes + live-wallets
//! contracts (traders-live §4.10.3, §4.8.9). HTTP route implementation belongs
//! to M6 `richer-web`; this module locks service/validation/error contracts.

use std::sync::Arc;

use serde_json::{json, Map, Value};

use crate::r#abstract::live::adapters::{ExecutorStore, LiveClock, ManualTradeStore, StoreError};
use crate::support::crypto::{is_evm_plain_private_key, CryptoUtils, RandomSource};
use crate::traits::EnvConfig;

pub const SAFE_COLUMNS: &str =
    "id, name, address, blockchain, reserve_native, created_at, updated_at";
pub const AMOUNT_BNB_HARD_CAP: f64 = 100.0;
pub const CARDS_HARD_CAP: i64 = 1000;

#[derive(Debug, Clone, PartialEq)]
pub struct ServiceError {
    pub status: Option<u16>,
    pub code: Option<String>,
    pub message: String,
    pub linked: Option<Value>,
}

impl ServiceError {
    pub fn new(message: impl Into<String>, status: Option<u16>) -> Self {
        Self {
            status,
            code: None,
            message: message.into(),
            linked: None,
        }
    }
    pub fn from_store(err: StoreError) -> Self {
        Self {
            status: None,
            code: err.code,
            message: err.message,
            linked: None,
        }
    }
}

impl std::fmt::Display for ServiceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for ServiceError {}

#[derive(Debug, Clone, PartialEq)]
pub struct RouteResponse {
    pub status: u16,
    pub body: Value,
}

impl RouteResponse {
    pub fn ok(body: Value) -> Self {
        Self { status: 200, body }
    }
    pub fn fail(status: u16, message: impl Into<String>) -> Self {
        Self {
            status,
            body: json!({"success": false, "error": message.into()}),
        }
    }
}

/// Secret column encryptor (`new CryptoUtils().encrypt(pk)` in JS).
pub trait SecretEncryptor: Send + Sync {
    fn encrypt(&self, plain: &str) -> Result<String, String>;
}

struct CryptoEncryptor {
    key: Option<String>,
    random: Option<Arc<dyn RandomSource>>,
}

impl SecretEncryptor for CryptoEncryptor {
    fn encrypt(&self, plain: &str) -> Result<String, String> {
        let cu = match self.key.as_ref() {
            Some(k) => CryptoUtils::with_key(k.clone(), self.random.clone()),
            None => CryptoUtils::without_key(self.random.clone()),
        };
        cu.encrypt(plain)
    }
}

pub fn crypto_secret_encryptor(
    key: Option<String>,
    random: Option<Arc<dyn RandomSource>>,
) -> Arc<dyn SecretEncryptor> {
    Arc::new(CryptoEncryptor { key, random })
}

/// Convenience: build encryptor from injected env + random source.
pub fn crypto_secret_encryptor_from_env(
    env: &dyn EnvConfig,
    random: Option<Arc<dyn RandomSource>>,
) -> Arc<dyn SecretEncryptor> {
    let key = env.get_env("ENCRYPTION_KEY").filter(|s| !s.is_empty());
    crypto_secret_encryptor(key, random)
}

pub struct ExecutorService {
    pub store: Arc<dyn ExecutorStore>,
    pub encryptor: Arc<dyn SecretEncryptor>,
    pub clock: Arc<dyn LiveClock>,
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

fn value_string(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        Some(Value::Bool(b)) => Some(b.to_string()),
        _ => None,
    }
}

impl ExecutorService {
    pub fn new(
        store: Arc<dyn ExecutorStore>,
        encryptor: Arc<dyn SecretEncryptor>,
        clock: Arc<dyn LiveClock>,
    ) -> Self {
        Self {
            store,
            encryptor,
            clock,
        }
    }

    pub fn list(&self) -> Result<Vec<Value>, ServiceError> {
        self.store
            .list_executors()
            .map_err(ServiceError::from_store)
    }

    pub fn get_by_id(&self, id: &str) -> Result<Option<Value>, ServiceError> {
        match self.store.get_executor(id) {
            Ok(v) => Ok(v),
            Err(e) if e.is_pgrst116() => Ok(None),
            Err(e) => Err(ServiceError::from_store(e)),
        }
    }

    pub fn create(&self, input: &Value) -> Result<Value, ServiceError> {
        let name = input.get("name");
        let address = input.get("address");
        let auth_token = input.get("auth_token");
        if !js_truthy(name) || !js_truthy(address) || !js_truthy(auth_token) {
            return Err(ServiceError::new("name, address, auth_token 为必填项", Some(400)));
        }
        let token_str = value_string(auth_token);
        let encrypted: Value = if is_evm_plain_private_key(token_str.as_deref()) {
            let s = token_str.unwrap_or_default();
            match self.encryptor.encrypt(&s) {
                Ok(e) => Value::String(e),
                Err(msg) => return Err(ServiceError::new(msg, None)),
            }
        } else {
            auth_token.cloned().unwrap_or(Value::Null)
        };
        let reserve = match input.get("reserve_native") {
            None | Some(Value::Null) => json!(0.01),
            Some(v) => v.clone(),
        };
        let row = json!({
            "name": name.cloned().unwrap_or(Value::Null),
            "address": address.cloned().unwrap_or(Value::Null),
            "auth_token": encrypted,
            "blockchain": "bsc",
            "reserve_native": reserve
        });
        match self.store.insert_executor(&row) {
            Ok(v) => Ok(v),
            Err(e) if e.is_23505() => {
                let addr_s = value_string(address).unwrap_or_default();
                Err(ServiceError::new(
                    format!("该地址已存在执行器: {}", addr_s),
                    Some(400),
                ))
            }
            Err(e) => Err(ServiceError::from_store(e)),
        }
    }

    pub fn update(&self, id: &str, updates: &Value) -> Result<Value, ServiceError> {
        let mut patch = Map::new();
        let obj = updates.as_object();
        let has_key = |k: &str| obj.map(|m| m.contains_key(k)).unwrap_or(false);
        if has_key("name") {
            if let Some(v) = updates.get("name") {
                patch.insert("name".to_string(), v.clone());
            }
        }
        if has_key("address") {
            if let Some(v) = updates.get("address") {
                patch.insert("address".to_string(), v.clone());
            }
        }
        if has_key("reserve_native") {
            if let Some(v) = updates.get("reserve_native") {
                patch.insert("reserve_native".to_string(), v.clone());
            }
        }
        if let Some(tok) = updates.get("auth_token").filter(|v| crate::entities::js_truthy(v)) {
            let token_str = value_string(Some(tok));
            let encrypted: Value = if is_evm_plain_private_key(token_str.as_deref()) {
                let s = token_str.unwrap_or_default();
                match self.encryptor.encrypt(&s) {
                    Ok(e) => Value::String(e),
                    Err(msg) => return Err(ServiceError::new(msg, None)),
                }
            } else {
                tok.clone()
            };
            patch.insert("auth_token".to_string(), encrypted);
        }
        if patch.is_empty() {
            return Err(ServiceError::new("无可更新字段", Some(400)));
        }
        patch.insert(
            "updated_at".to_string(),
            Value::String(self.clock.now_iso()),
        );
        let patch_val = Value::Object(patch);
        match self.store.update_executor(id, &patch_val) {
            Ok(v) => Ok(v),
            Err(e) if e.is_23505() => {
                let addr_s = value_string(updates.get("address")).unwrap_or_else(|| "undefined".to_string());
                Err(ServiceError::new(
                    format!("该地址已存在执行器: {}", addr_s),
                    Some(400),
                ))
            }
            Err(e) if e.is_pgrst116() => Err(ServiceError::new(
                format!("执行器不存在: {}", id),
                Some(404),
            )),
            Err(e) => Err(ServiceError::from_store(e)),
        }
    }

    pub fn remove(&self, id: &str) -> Result<bool, ServiceError> {
        let experiments = self
            .store
            .list_live_experiments()
            .map_err(ServiceError::from_store)?;
        let linked: Vec<Value> = experiments
            .iter()
            .filter(|e| {
                e.get("config")
                    .and_then(|c| c.get("wallet"))
                    .and_then(|w| w.get("executorId"))
                    .and_then(|v| v.as_str())
                    .map(|x| x == id)
                    .unwrap_or(false)
            })
            .cloned()
            .collect();
        if !linked.is_empty() {
            let names: Vec<String> = linked
                .iter()
                .map(|e| {
                    e.get("experiment_name")
                        .or_else(|| e.get("experimentName"))
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                        .map(|s| s.to_string())
                        .or_else(|| e.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()))
                        .unwrap_or_default()
                })
                .collect();
            let message = format!(
                "该执行器关联了 {} 个 live 实验，请先解除关联（实验: {}）",
                linked.len(),
                names.join(", ")
            );
            let linked_list: Vec<Value> = linked
                .iter()
                .map(|e| {
                    json!({
                        "id": e.get("id").cloned().unwrap_or(Value::Null),
                        "name": e.get("experiment_name").or_else(|| e.get("experimentName")).cloned().unwrap_or(Value::Null)
                    })
                })
                .collect();
            let mut err = ServiceError::new(message, Some(400));
            err.linked = Some(Value::Array(linked_list));
            return Err(err);
        }
        self.store
            .delete_executor(id)
            .map_err(ServiceError::from_store)?;
        Ok(true)
    }
}

// ───────────────────────────── executors routes ─────────────────────────────

fn addr_re(s: &str) -> bool {
    match s.strip_prefix("0x") {
        Some(body) => body.len() == 40 && body.chars().all(|c| c.is_ascii_hexdigit()),
        None => false,
    }
}

fn js_to_number(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => richer_core::jsnum::string_to_number(s),
        Some(Value::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Some(_) => f64::NAN,
    }
}

fn route_fail(err: &ServiceError) -> RouteResponse {
    let status = err.status.unwrap_or(500);
    let mut body = Map::new();
    body.insert("success".to_string(), Value::Bool(false));
    body.insert("error".to_string(), Value::String(err.message.clone()));
    if let Some(linked) = &err.linked {
        body.insert("linked".to_string(), linked.clone());
    }
    RouteResponse {
        status,
        body: Value::Object(body),
    }
}

pub struct ExecutorRoutes {
    pub service: ExecutorService,
}

impl ExecutorRoutes {
    pub fn get_list(&self) -> RouteResponse {
        match self.service.list() {
            Ok(items) => RouteResponse::ok(json!({"success": true, "data": items})),
            Err(e) => route_fail(&e),
        }
    }
    pub fn get_by_id(&self, id: &str) -> RouteResponse {
        match self.service.get_by_id(id) {
            Ok(Some(item)) => RouteResponse::ok(json!({"success": true, "data": item})),
            Ok(None) => RouteResponse::fail(404, "执行器不存在"),
            Err(e) => route_fail(&e),
        }
    }
    pub fn post(&self, body: &Value) -> RouteResponse {
        let name = body.get("name");
        if !js_truthy(name) || js_display(name).trim().is_empty() {
            return RouteResponse::fail(400, "name 必填");
        }
        let addr_s = value_string(body.get("address")).unwrap_or_default();
        if !addr_re(&addr_s) {
            return RouteResponse::fail(400, "address 必须是 EVM 地址（0x + 40 hex）");
        }
        match body.get("auth_token") {
            Some(Value::String(s)) if !s.is_empty() => {}
            _ => return RouteResponse::fail(400, "auth_token 必填（明文私钥或密文）"),
        }
        if let Some(rn) = body.get("reserve_native").filter(|v| !v.is_null()) {
            let n = js_to_number(Some(rn));
            if !(n >= 0.0) {
                return RouteResponse::fail(400, "reserve_native 必须为非负数（BNB）");
            }
        }
        let reserve = match body.get("reserve_native").filter(|v| !v.is_null()) {
            Some(v) => json!(js_to_number(Some(v))),
            None => Value::Null,
        };
        let input = json!({
            "name": js_display(name).trim().to_string(),
            "address": addr_s.trim().to_string(),
            "auth_token": body.get("auth_token").cloned().unwrap_or(Value::Null),
            "reserve_native": reserve
        });
        match self.service.create(&input) {
            Ok(item) => RouteResponse {
                status: 201,
                body: json!({"success": true, "data": item}),
            },
            Err(e) => route_fail(&e),
        }
    }
    pub fn put(&self, id: &str, body: &Value) -> RouteResponse {
        if let Some(addr_val) = body.get("address").filter(|v| !v.is_null()) {
            let s = js_display(Some(addr_val));
            if !addr_re(&s) {
                return RouteResponse::fail(400, "address 必须是 EVM 地址（0x + 40 hex）");
            }
        }
        if let Some(rn) = body.get("reserve_native").filter(|v| !v.is_null()) {
            let n = js_to_number(Some(rn));
            if !(n >= 0.0) {
                return RouteResponse::fail(400, "reserve_native 必须为非负数（BNB）");
            }
        }
        let mut upd = Map::new();
        if let Some(name) = body.get("name").filter(|v| !v.is_null()) {
            upd.insert(
                "name".to_string(),
                Value::String(js_display(Some(name)).trim().to_string()),
            );
        }
        if let Some(addr) = body.get("address").filter(|v| !v.is_null()) {
            upd.insert(
                "address".to_string(),
                Value::String(js_display(Some(addr)).trim().to_string()),
            );
        }
        if let Some(tok) = body.get("auth_token").filter(|v| crate::entities::js_truthy(v)) {
            upd.insert("auth_token".to_string(), tok.clone());
        }
        if let Some(rn) = body.get("reserve_native").filter(|v| !v.is_null()) {
            upd.insert("reserve_native".to_string(), json!(js_to_number(Some(rn))));
        }
        match self.service.update(id, &Value::Object(upd)) {
            Ok(item) => RouteResponse::ok(json!({"success": true, "data": item})),
            Err(e) => route_fail(&e),
        }
    }
    pub fn delete(&self, id: &str) -> RouteResponse {
        match self.service.remove(id) {
            Ok(_) => RouteResponse::ok(json!({"success": true})),
            Err(e) => route_fail(&e),
        }
    }
}

/// `GET /api/live-wallets` core (dedupe by lower address, newest first).
pub fn live_wallets(store: &dyn ExecutorStore) -> Result<Vec<Value>, StoreError> {
    let experiments = store.list_live_experiments_for_wallets(200)?;
    let mut seen: Vec<String> = Vec::new();
    let mut wallets: Vec<Value> = Vec::new();
    for exp in experiments {
        let wallet = exp.get("config").and_then(|c| c.get("wallet"));
        let address = wallet
            .and_then(|w| w.get("address"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty());
        let address = match address {
            Some(a) => a.to_string(),
            None => continue,
        };
        let has_executor = wallet
            .and_then(|w| w.get("executorId"))
            .map(crate::entities::js_truthy)
            .unwrap_or(false);
        if has_executor {
            continue;
        }
        let lower = address.to_lowercase();
        if seen.iter().any(|s| s == &lower) {
            continue;
        }
        seen.push(lower);
        let exp_id = exp.get("id").cloned().unwrap_or(Value::Null);
        let exp_name = exp
            .get("experimentName")
            .or_else(|| exp.get("experiment_name"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .or_else(|| {
                exp.get("config")
                    .and_then(|c| c.get("name"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| exp_id.as_str().unwrap_or("").to_string());
        let has_pk = wallet
            .and_then(|w| w.get("privateKey"))
            .map(crate::entities::js_truthy)
            .unwrap_or(false);
        wallets.push(json!({
            "experimentId": exp_id,
            "experimentName": exp_name,
            "address": address,
            "source": if has_pk { "eoa" } else { "baw" }
        }));
    }
    Ok(wallets)
}

pub fn live_wallets_response(store: &dyn ExecutorStore) -> RouteResponse {
    match live_wallets(store) {
        Ok(data) => RouteResponse::ok(json!({"success": true, "data": data})),
        Err(e) => RouteResponse::fail(500, e.message),
    }
}

// ───────────────────────────── manual-trades routes ─────────────────────────────

pub struct ManualTradeRoutes {
    pub store: Arc<dyn ManualTradeStore>,
}

impl ManualTradeRoutes {
    pub fn new(store: Arc<dyn ManualTradeStore>) -> Self {
        Self { store }
    }

    pub fn post_manual_trade(&self, experiment_id: &str, body: &Value) -> RouteResponse {
        let token_address = body
            .get("tokenAddress")
            .map(|v| js_display(Some(v)))
            .unwrap_or_else(|| "undefined".to_string());
        if !addr_re(&token_address) {
            return RouteResponse::fail(400, "tokenAddress 必须是 EVM 地址（0x + 40 hex）");
        }
        let direction = body.get("direction").and_then(|v| v.as_str()).unwrap_or("");
        if direction != "buy" && direction != "sell" {
            return RouteResponse::fail(400, "direction 必须是 'buy' 或 'sell'");
        }
        let cards_val = body.get("cards");
        let cards_present = match cards_val {
            None => false,
            Some(Value::Null) => false,
            Some(_) => true,
        };
        let mut cards_num: Option<i64> = None;
        if cards_present {
            let valid_int = match cards_val {
                Some(Value::Number(n)) => n
                    .as_f64()
                    .map(|f| f.is_finite() && f.fract() == 0.0)
                    .unwrap_or(false),
                _ => false,
            };
            let c_val = js_to_number(cards_val);
            if !valid_int || c_val < 1.0 || c_val > CARDS_HARD_CAP as f64 {
                return RouteResponse::fail(
                    400,
                    format!(
                        "cards 必须是 [1, {}] 整数（按卡张数）",
                        CARDS_HARD_CAP
                    ),
                );
            }
            cards_num = Some(c_val as i64);
        }
        let amount_val = body.get("amountBnb");
        let amount_present = match amount_val {
            None | Some(Value::Null) => false,
            Some(_) => true,
        };
        let sell_pct_val = body.get("sellPct");
        let sell_pct_present = match sell_pct_val {
            None | Some(Value::Null) => false,
            Some(_) => true,
        };
        let mut amount_bnb_num: Option<f64> = None;
        let mut sell_pct_num: Option<f64> = Some(1.0);
        if direction == "buy" {
            if cards_num.is_some() && amount_present {
                return RouteResponse::fail(
                    400,
                    "买入 amountBnb 与 cards 二选一（cards=按卡计价，amountBnb=显式金额）",
                );
            }
            if cards_num.is_none() {
                let n = js_to_number(amount_val);
                if !(n > 0.0) {
                    return RouteResponse::fail(
                        400,
                        "买入必填 amountBnb 或 cards（BNB 金额 >0 或按卡张数）",
                    );
                }
                if n > AMOUNT_BNB_HARD_CAP {
                    return RouteResponse::fail(
                        400,
                        "amountBnb 超过硬上限 100 BNB（手滑防线）",
                    );
                }
                amount_bnb_num = Some(n);
            }
        } else if cards_num.is_some() && sell_pct_present {
            return RouteResponse::fail(
                400,
                "卖出 sellPct 与 cards 二选一（cards=按卡张数，sellPct=余仓比例）",
            );
        } else if sell_pct_present {
            let n = js_to_number(sell_pct_val);
            if !(n > 0.0 && n <= 1.0) {
                return RouteResponse::fail(400, "sellPct 必须在 (0, 1]（余仓比例）");
            }
            sell_pct_num = Some(n);
        }
        if cards_num.is_some() {
            if direction == "buy" {
                amount_bnb_num = None;
            } else {
                sell_pct_num = None;
            }
        }

        let exp = match self.store.get_experiment(experiment_id) {
            Ok(Some(e)) => e,
            Ok(None) => return RouteResponse::fail(404, "实验不存在"),
            Err(_) => return RouteResponse::fail(404, "实验不存在"),
        };
        if exp.get("trading_mode").and_then(|v| v.as_str()) == Some("backtest") {
            return RouteResponse::fail(
                400,
                "手工交易不支持 backtest 实验（当前 backtest）——无实验进程消费者，命令将永久滞留",
            );
        }
        let count = match self
            .store
            .count_experiment_tokens(experiment_id, &token_address)
        {
            Ok(c) => c,
            Err(e) => return RouteResponse::fail(500, e.message),
        };
        if count == 0 {
            return RouteResponse::fail(
                400,
                "token 不在本实验代币池（引擎未发现过该票），拒绝落命令",
            );
        }
        let row = json!({
            "experiment_id": experiment_id,
            "token_address": token_address,
            "direction": direction,
            "amount_bnb": if direction == "buy" { amount_bnb_num.map(|v| json!(v)).unwrap_or(Value::Null) } else { Value::Null },
            "sell_pct": if direction == "sell" { sell_pct_num.map(|v| json!(v)).unwrap_or(Value::Null) } else { Value::Null },
            "cards": cards_num.map(|v| json!(v)).unwrap_or(Value::Null),
            "status": "pending"
        });
        let inserted = match self.store.insert_manual_request(&row) {
            Ok(v) => v,
            Err(e) => return RouteResponse::fail(500, e.message),
        };
        let exp_status = exp.get("status");
        let warning = if exp_status.and_then(|v| v.as_str()) == Some("running") {
            Value::Null
        } else {
            Value::String(format!(
                "实验当前状态 {}（非 running）：命令将滞留 pending，实验启动后 10min 内消费或过期",
                js_display(exp_status)
            ))
        };
        RouteResponse {
            status: 201,
            body: json!({"success": true, "data": inserted, "warning": warning}),
        }
    }

    pub fn get_manual_trades(&self, experiment_id: &str) -> RouteResponse {
        match self.store.list_recent_manual_requests(experiment_id, 50) {
            Ok(data) => RouteResponse::ok(json!({"success": true, "data": data})),
            Err(e) => RouteResponse::fail(500, e.message),
        }
    }

    fn put_lock(&self, experiment_id: &str, body: &Value, kind: &str) -> RouteResponse {
        let token_address = body
            .get("tokenAddress")
            .map(|v| js_display(Some(v)))
            .unwrap_or_else(|| "undefined".to_string());
        if !addr_re(&token_address) {
            return RouteResponse::fail(400, "tokenAddress 必须是 EVM 地址（0x + 40 hex）");
        }
        let locked_val = body.get("locked");
        let locked = match locked_val {
            Some(Value::Bool(b)) => *b,
            _ => {
                let msg = if kind == "sell" {
                    "locked 必须是 boolean（true=停止卖出 / false=恢复卖出）"
                } else {
                    "locked 必须是 boolean（true=禁止买入 / false=恢复买入）"
                };
                return RouteResponse::fail(400, msg);
            }
        };
        let count = match self
            .store
            .count_experiment_tokens(experiment_id, &token_address)
        {
            Ok(c) => c,
            Err(e) => return RouteResponse::fail(500, e.message),
        };
        if count == 0 {
            return RouteResponse::fail(
                400,
                "token 不在本实验代币池，拒绝写锁",
            );
        }
        let column = if kind == "sell" {
            "manual_sell_locked"
        } else {
            "manual_buy_locked"
        };
        match self
            .store
            .update_manual_lock(experiment_id, &token_address, column, locked)
        {
            Ok(Some(updated)) => RouteResponse::ok(json!({"success": true, "data": updated})),
            Ok(None) => RouteResponse::fail(500, "update returned no row"),
            Err(e) => RouteResponse::fail(500, e.message),
        }
    }

    pub fn put_manual_sell_lock(&self, experiment_id: &str, body: &Value) -> RouteResponse {
        self.put_lock(experiment_id, body, "sell")
    }
    pub fn put_manual_buy_lock(&self, experiment_id: &str, body: &Value) -> RouteResponse {
        self.put_lock(experiment_id, body, "buy")
    }
}

/// Stringify an executor row's SAFE column set (tests assert auth_token never
/// appears in responses).
pub fn safe_row_keys() -> Vec<&'static str> {
    SAFE_COLUMNS.split(", ").map(|s| s.trim()).collect()
}
