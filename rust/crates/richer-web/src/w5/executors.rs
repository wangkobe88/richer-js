//! Executor (trading wallet) CRUD routes + `ExecutorService` port
//! (spec §7.3 / M5 §4.10.3; JS `ExecutorService.js` + `executors.routes.js`).
//!
//! `SAFE_COLUMNS` never includes `auth_token`; plain EVM private keys are
//! detected by `0x` + length 66 (UTF-16) and encrypted through the injected
//! `CryptoService`.

use serde_json::{Map, Value};

use richer_strategy::numeric::js_trim;

use crate::app::WebAppState;
use crate::crypto::is_evm_plain_private_key;
use crate::http::{Request, Response};
use crate::js;
use crate::repo::{self, Query};
use crate::time_fmt::iso_now;
use crate::w2::{ok_data, ok_true};
use crate::w5::{
    body_prop_or_empty, fail, ok_status, or_empty_string_checked, W5Error,
};
use richer_strategy::strategy::value::JsVal;

pub const SAFE_COLUMNS: &str = "id, name, address, blockchain, reserve_native, created_at, updated_at";

fn is_evm_address_str(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() == 42
        && bytes[0] == b'0'
        && bytes[1] == b'x'
        && bytes[2..].iter().all(|b| b.is_ascii_hexdigit())
}

fn plain_encrypt(state: &WebAppState, token: &Value) -> Result<Value, W5Error> {
    match token {
        Value::String(s) if is_evm_plain_private_key(Some(s.as_str())) => {
            let cipher = state.crypto.encrypt(s).map_err(W5Error::plain)?;
            Ok(Value::String(cipher))
        }
        other => Ok(other.clone()),
    }
}

// ───────────────────────────── service ─────────────────────────────

pub fn list(state: &WebAppState) -> Result<Vec<Value>, W5Error> {
    let q = Query::select("executors", SAFE_COLUMNS).order("created_at", false);
    repo::rows(state.db.as_ref(), q).map_err(|err| W5Error::plain(err.message))
}

pub fn get_by_id(state: &WebAppState, id: &str) -> Result<Option<Value>, W5Error> {
    let q = Query::select("executors", SAFE_COLUMNS)
        .eq_str("id", id)
        .single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(resp) => Ok(resp.rows.into_iter().next()),
        Err(err) => {
            if err.code.as_deref() == Some("PGRST116") {
                Ok(None)
            } else {
                Err(W5Error::plain(err.message))
            }
        }
    }
}

pub fn create(
    state: &WebAppState,
    name: &str,
    address: &str,
    auth_token: &Value,
    reserve_native: Option<Value>,
) -> Result<Value, W5Error> {
    if name.is_empty() || address.is_empty() || !js::truthy(auth_token) {
        return Err(W5Error::with_status(
            400,
            "name, address, auth_token 为必填项",
        ));
    }
    let encrypted = plain_encrypt(state, auth_token)?;
    let mut row = Map::new();
    row.insert("name".to_string(), Value::String(name.to_string()));
    row.insert("address".to_string(), Value::String(address.to_string()));
    row.insert("auth_token".to_string(), encrypted);
    row.insert("blockchain".to_string(), Value::String("bsc".to_string()));
    let reserve = match reserve_native {
        Some(v) => v,
        None => js::js_num_value(0.01),
    };
    row.insert("reserve_native".to_string(), reserve);
    let q = Query::insert("executors", Value::Array(vec![Value::Object(row)]))
        .select_after(SAFE_COLUMNS)
        .single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(resp) => Ok(resp.rows.into_iter().next().unwrap_or(Value::Null)),
        Err(err) => {
            if err.code.as_deref() == Some("23505") {
                Err(W5Error::with_status(
                    400,
                    format!("该地址已存在执行器: {address}"),
                ))
            } else {
                Err(W5Error::plain(err.message))
            }
        }
    }
}

pub struct UpdateFields {
    pub name: Option<Value>,
    pub address: Option<Value>,
    pub auth_token: Option<JsVal>,
    pub reserve_native: Option<Value>,
}

pub fn update(
    state: &WebAppState,
    id: &str,
    updates: UpdateFields,
) -> Result<Value, W5Error> {
    let mut patch = Map::new();
    if let Some(v) = updates.name.clone() {
        patch.insert("name".to_string(), v);
    }
    if let Some(v) = updates.address.clone() {
        patch.insert("address".to_string(), v);
    }
    if let Some(v) = updates.reserve_native.clone() {
        patch.insert("reserve_native".to_string(), v);
    }
    if let Some(token) = updates.auth_token.clone() {
        if js::truthy_js(&token) {
            let token_val = js::jsval_to_value(&token).unwrap_or(Value::Null);
            let encrypted = plain_encrypt(state, &token_val)?;
            patch.insert("auth_token".to_string(), encrypted);
        }
    }
    if patch.is_empty() {
        return Err(W5Error::with_status(400, "无可更新字段"));
    }
    let updated_at = iso_now(state.clock.as_ref()).map_err(|e| W5Error::plain(e.message()))?;
    patch.insert("updated_at".to_string(), Value::String(updated_at));
    let q = Query::update("executors", Value::Object(patch))
        .eq_str("id", id)
        .select_after(SAFE_COLUMNS)
        .single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(resp) => Ok(resp.rows.into_iter().next().unwrap_or(Value::Null)),
        Err(err) => {
            if err.code.as_deref() == Some("23505") {
                let addr_disp = match &updates.address {
                    Some(Value::String(s)) => s.clone(),
                    Some(Value::Null) => "null".to_string(),
                    Some(_) => js::to_string_opt(updates.address.as_ref()),
                    None => "undefined".to_string(),
                };
                Err(W5Error::with_status(
                    400,
                    format!("该地址已存在执行器: {addr_disp}"),
                ))
            } else if err.code.as_deref() == Some("PGRST116") {
                Err(W5Error::with_status(404, format!("执行器不存在: {id}")))
            } else {
                Err(W5Error::plain(err.message))
            }
        }
    }
}

fn strict_executor_id_matches(row: &Value, id: &str) -> bool {
    let config = match row {
        Value::Object(map) => map.get("config"),
        _ => None,
    };
    let wallet = match config {
        Some(Value::Object(map)) => map.get("wallet"),
        _ => None,
    };
    let executor_id = match wallet {
        Some(Value::Object(map)) => map.get("executorId"),
        _ => None,
    };
    matches!(executor_id, Some(Value::String(s)) if s == id)
}

pub fn remove(state: &WebAppState, id: &str) -> Result<(), W5Error> {
    let q = Query::select("experiments", "id, experiment_name, config").eq_str("trading_mode", "live");
    let experiments = repo::rows(state.db.as_ref(), q).map_err(|err| W5Error::plain(err.message))?;
    let linked: Vec<&Value> = experiments
        .iter()
        .filter(|e| strict_executor_id_matches(e, id))
        .collect();
    if !linked.is_empty() {
        let names: Vec<String> = linked
            .iter()
            .map(|e| {
                let exp_name = e.get("experiment_name");
                if exp_name.map(js::truthy).unwrap_or(false) {
                    js::to_string_opt(exp_name)
                } else {
                    let row_id = e.get("id");
                    if row_id.map(js::truthy).unwrap_or(false) {
                        js::to_string_opt(row_id)
                    } else {
                        String::new()
                    }
                }
            })
            .collect();
        let linked_json: Vec<Value> = linked
            .iter()
            .map(|e| {
                let mut m = Map::new();
                if let Some(v) = e.get("id") {
                    m.insert("id".to_string(), v.clone());
                }
                if let Some(v) = e.get("experiment_name") {
                    m.insert("name".to_string(), v.clone());
                }
                Value::Object(m)
            })
            .collect();
        return Err(W5Error::with_linked(
            400,
            format!(
                "该执行器关联了 {} 个 live 实验，请先解除关联（实验: {}）",
                linked.len(),
                names.join(", ")
            ),
            Value::Array(linked_json),
        ));
    }
    let dq = Query::delete("executors").eq_str("id", id);
    repo::exec(state.db.as_ref(), dq).map_err(|err| W5Error::plain(err.message))?;
    Ok(())
}

// ───────────────────────────── routes ─────────────────────────────

pub fn list_executors(state: &WebAppState) -> Response {
    match list(state) {
        Ok(items) => ok_data(Value::Array(items)),
        Err(err) => fail(err, 500),
    }
}

pub fn get_executor(state: &WebAppState, id: &str) -> Response {
    match get_by_id(state, id) {
        Ok(Some(item)) => ok_data(item),
        Ok(None) => crate::w2::error_json(404, "执行器不存在"),
        Err(err) => fail(err, 500),
    }
}

/// JS `reserve_native != null && !(Number(reserve_native) >= 0)` validation.
/// Checked ToPrimitive → 500 `Cannot convert object to primitive value`;
/// negative/NaN → 400 `reserve_native 必须为非负数（BNB）`.
fn reserve_field(v: &JsVal) -> Result<Value, W5Error> {
    let n = v.js_to_number_checked().map_err(W5Error::plain)?;
    if !(n >= 0.0) {
        return Err(W5Error::with_status(
            400,
            "reserve_native 必须为非负数（BNB）",
        ));
    }
    Ok(js::js_num_value(n))
}

pub fn create_executor(state: &WebAppState, req: &Request) -> Response {
    let name_raw = body_prop_or_empty(req, "name");
    let name = match &name_raw {
        Some(v) if js::truthy_js(v) => {
            let s = match v.js_to_string_checked() {
                Ok(s) => s,
                Err(msg) => return crate::w2::error_json(500, &msg),
            };
            let trimmed = js_trim(&s).to_string();
            if trimmed.is_empty() {
                return crate::w2::error_json(400, "name 必填");
            }
            trimmed
        }
        _ => return crate::w2::error_json(400, "name 必填"),
    };
    let address_raw = body_prop_or_empty(req, "address");
    let address_str = match or_empty_string_checked(address_raw.as_ref()) {
        Ok(s) => s,
        Err(msg) => return crate::w2::error_json(500, &msg),
    };
    if !is_evm_address_str(&address_str) {
        return crate::w2::error_json(400, "address 必须是 EVM 地址（0x + 40 hex）");
    }
    let auth_token = match body_prop_or_empty(req, "auth_token") {
        Some(JsVal::String(s)) if !s.is_empty() => Value::String(s),
        _ => {
            return crate::w2::error_json(400, "auth_token 必填（明文私钥或密文）");
        }
    };
    let reserve_raw = body_prop_or_empty(req, "reserve_native");
    let reserve = match &reserve_raw {
        Some(v) if !v.is_nullish() => match reserve_field(v) {
            Ok(val) => Some(val),
            Err(err) => return fail(err, 500),
        },
        _ => None,
    };
    let address_trimmed = js_trim(&address_str).to_string();
    match create(state, &name, &address_trimmed, &auth_token, reserve) {
        Ok(item) => ok_status(201, item),
        Err(err) => fail(err, 500),
    }
}

pub fn update_executor(state: &WebAppState, req: &Request, id: &str) -> Response {
    let address_raw = body_prop_or_empty(req, "address");
    let address = match &address_raw {
        Some(v) if !v.is_nullish() => {
            let s = match v.js_to_string_checked() {
                Ok(s) => s,
                Err(msg) => return crate::w2::error_json(500, &msg),
            };
            if !is_evm_address_str(&s) {
                return crate::w2::error_json(400, "address 必须是 EVM 地址（0x + 40 hex）");
            }
            Some(Value::String(js_trim(&s).to_string()))
        }
        _ => None,
    };
    let reserve_raw = body_prop_or_empty(req, "reserve_native");
    let reserve = match &reserve_raw {
        Some(v) if !v.is_nullish() => match reserve_field(v) {
            Ok(val) => Some(val),
            Err(err) => return fail(err, 500),
        },
        _ => None,
    };
    let name = match body_prop_or_empty(req, "name") {
        Some(v) if !v.is_nullish() => {
            let s = match v.js_to_string_checked() {
                Ok(s) => s,
                Err(msg) => return crate::w2::error_json(500, &msg),
            };
            Some(Value::String(js_trim(&s).to_string()))
        }
        _ => None,
    };
    let auth_token = body_prop_or_empty(req, "auth_token").filter(js::truthy_js);
    let updates = UpdateFields {
        name,
        address,
        auth_token,
        reserve_native: reserve,
    };
    match update(state, id, updates) {
        Ok(item) => ok_data(item),
        Err(err) => fail(err, 500),
    }
}

pub fn delete_executor(state: &WebAppState, id: &str) -> Response {
    match remove(state, id) {
        Ok(()) => ok_true(),
        Err(err) => fail(err, 500),
    }
}
