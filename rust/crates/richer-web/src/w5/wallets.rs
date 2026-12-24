//! Wallet management routes + `WalletDataService` port (spec §7.1).
//!
//! JS baseline `src/web/services/WalletDataService.js` + `web-server.js:1359-1521,
//! 3170-3183`. Every service method catches errors and returns safe values
//! (`[]` / `null` / `false` / structured result); routes wrap unconditionally.

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::db::DbError;
use crate::http::{Request, Response};
use crate::js;
use crate::repo::{self, Query};
use crate::w2::{
    body_prop, destructure_guard, error_json, obj_req, ok_data, ok_true,
};
use crate::w5::{or_value, W5Error};
use richer_strategy::strategy::value::JsVal;

fn is_duplicate_error(err: &DbError) -> bool {
    let msg = err.message.as_str();
    msg.contains("unique constraint")
        || msg.contains("duplicate key")
        || err.code.as_deref() == Some("23505")
}

/// `WalletDataService.getWallets()` — `.select('*').order('id',{ascending:false})`;
/// errors swallowed → `[]`.
pub fn get_wallets(state: &WebAppState) -> Vec<Value> {
    let q = Query::select("wallets", "*").order("id", false);
    repo::rows(state.db.as_ref(), q).unwrap_or_default()
}

/// `getWalletByAddress(address, chain='bsc')`: ilike for EVM chains, eq for
/// solana/sol; `.eq('chain', chain).single()`; PGRST116 → null, any error → null.
pub fn get_wallet_by_address(state: &WebAppState, address: &str, chain: &str) -> Option<Value> {
    let mut q = Query::select("wallets", "*");
    if chain == "solana" || chain == "sol" {
        q = q.eq("address", Value::String(address.to_string()));
    } else {
        q = q.ilike("address", address);
    }
    let q = q.eq_str("chain", chain).single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(resp) => resp.rows.into_iter().next().filter(js::truthy),
        Err(_) => None,
    }
}

/// `getWalletByAddress` when the address value cannot be coerced to a string:
/// the JS fake client records the select query with the raw filter value and
/// throws during matching; getWalletByAddress catches → null.
fn get_wallet_by_address_raw(state: &WebAppState, filter_val: Value) -> Option<Value> {
    let mut q = Query::select("wallets", "*");
    q.call
        .filters
        .push(("ilike".to_string(), "address".to_string(), filter_val));
    let q = q.eq_str("chain", "bsc").single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(resp) => resp.rows.into_iter().next().filter(js::truthy),
        Err(_) => None,
    }
}

/// Wallet lookup with JS ToPrimitive semantics for body-sourced addresses.
fn lookup_wallet_address(state: &WebAppState, addr_jv: &JsVal) -> Option<Value> {
    match addr_jv.js_to_string_checked() {
        Ok(s) => get_wallet_by_address(state, &s, "bsc"),
        Err(_) => {
            let raw = js::jsval_to_value(addr_jv).unwrap_or(Value::Null);
            get_wallet_by_address_raw(state, raw)
        }
    }
}

/// `getWalletById(id)` — `.eq('id', id).single()`; errors → null.
#[allow(dead_code)]
pub fn get_wallet_by_id(state: &WebAppState, id: &str) -> Option<Value> {
    let q = Query::select("wallets", "*")
        .eq_str("id", id)
        .single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(resp) => resp.rows.into_iter().next().filter(js::truthy),
        Err(_) => None,
    }
}

pub enum CreateOutcome {
    Created(Value),
    AlreadyExists(Value),
    Failed(String),
}

impl CreateOutcome {
    pub fn to_json(&self) -> Value {
        match self {
            CreateOutcome::Created(data) => obj_req(vec![
                ("success", Value::Bool(true)),
                ("data", data.clone()),
            ]),
            CreateOutcome::AlreadyExists(data) => obj_req(vec![
                ("success", Value::Bool(false)),
                ("alreadyExists", Value::Bool(true)),
                ("data", data.clone()),
            ]),
            CreateOutcome::Failed(message) => obj_req(vec![
                ("success", Value::Bool(false)),
                ("error", Value::String(message.clone())),
            ]),
        }
    }
}

/// `createWallet({address, name?, category?, chain?})`.
fn create_wallet_inner(
    state: &WebAppState,
    address_jv: &JsVal,
    address: Value,
    name: Option<Value>,
    category: Option<Value>,
) -> CreateOutcome {
    let mut body = Map::new();
    body.insert("address".to_string(), address);
    body.insert("chain".to_string(), Value::String("bsc".to_string()));
    let name_val = match name {
        Some(v) if js::truthy(&v) => v,
        _ => Value::Null,
    };
    let category_val = match category {
        Some(v) if js::truthy(&v) => v,
        _ => Value::Null,
    };
    body.insert("name".to_string(), name_val);
    body.insert("category".to_string(), category_val);
    let q = Query::insert("wallets", Value::Object(body))
        .select_after("*")
        .single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(resp) => {
            let row = resp.rows.into_iter().next().unwrap_or(Value::Null);
            CreateOutcome::Created(row)
        }
        Err(err) => {
            if is_duplicate_error(&err) {
                let existing = lookup_wallet_address(state, address_jv);
                CreateOutcome::AlreadyExists(existing.unwrap_or(Value::Null))
            } else {
                CreateOutcome::Failed(err.message)
            }
        }
    }
}

pub fn create_wallet(
    state: &WebAppState,
    address: Value,
    name: Option<Value>,
    category: Option<Value>,
) -> CreateOutcome {
    let jv = JsVal::from_json_value(&address);
    create_wallet_inner(state, &jv, address, name, category)
}

/// `updateWallet(id, {name?, category?})` — errors → null.
pub fn update_wallet(
    state: &WebAppState,
    id: &str,
    name: Option<Value>,
    category: Option<Value>,
) -> Value {
    let mut patch = Map::new();
    if let Some(v) = name {
        patch.insert("name".to_string(), v);
    }
    if let Some(v) = category {
        patch.insert("category".to_string(), v);
    }
    let q = Query::update("wallets", Value::Object(patch))
        .eq_str("id", id)
        .select_after("*")
        .single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(resp) => resp.rows.into_iter().next().unwrap_or(Value::Null),
        Err(_) => Value::Null,
    }
}

/// `deleteWallet(id)` — errors swallowed → false; route ignores result.
pub fn delete_wallet(state: &WebAppState, id: &str) -> bool {
    let q = Query::delete("wallets").eq_str("id", id);
    repo::exec(state.db.as_ref(), q).is_ok()
}

/// `deleteWalletByAddress(address)` — `delete().ilike('address', address)`
/// (no chain filter); errors swallowed → false.
pub fn delete_wallet_by_address(state: &WebAppState, address: &str) -> bool {
    let q = Query::delete("wallets").ilike("address", address);
    repo::exec(state.db.as_ref(), q).is_ok()
}

/// `deleteWalletsByAddresses(addresses)` → `(deleted, notFound)`.
///
/// Per-address JS behaviors:
/// - checked `String(address)` throws (object with non-callable `toString`):
///   `getWalletByAddress` catches and returns null (fake client records the
///   select with the raw filter value before matching throws) → `notFound++`;
/// - lookup error/null → `notFound++`;
/// - delete error caught → neither counter increments.
pub fn delete_wallets_by_addresses(state: &WebAppState, addresses: &[JsVal]) -> (i64, i64) {
    let mut deleted = 0i64;
    let mut not_found = 0i64;
    for address in addresses {
        let addr_str = match address.js_to_string_checked() {
            Ok(s) => s,
            Err(_) => {
                let raw = js::jsval_to_value(address).unwrap_or(Value::Null);
                let _ = get_wallet_by_address_raw(state, raw);
                not_found += 1;
                continue;
            }
        };
        let existing = get_wallet_by_address(state, &addr_str, "bsc");
        if existing.is_none() {
            not_found += 1;
            continue;
        }
        let q = Query::delete("wallets").ilike("address", &addr_str);
        if repo::exec(state.db.as_ref(), q).is_ok() {
            deleted += 1;
        }
    }
    (deleted, not_found)
}

#[derive(Debug, Default)]
pub struct BulkCreateResult {
    pub success: i64,
    pub skipped: i64,
    pub errors: i64,
    pub details: Vec<Value>,
    pub skipped_wallets: Vec<Value>,
}

/// `bulkCreateWallets(wallets)` — per-row insert + `.select()`; duplicate
/// errors counted as skipped (`{address, existingCategory:'duplicate'}`).
pub fn bulk_create_wallets(state: &WebAppState, wallets: &[Value]) -> Result<BulkCreateResult, W5Error> {
    let mut results = BulkCreateResult::default();
    for w in wallets {
        // `const addr = w.address?.toLowerCase();` (outside try in JS → TypeError
        // propagates to the route catch).
        let address_val = match w {
            Value::Object(map) => map.get("address"),
            _ => None,
        };
        let addr = match address_val {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => Some(s.to_lowercase()),
            Some(_) => {
                return Err(W5Error::plain(
                    "w.address.toLowerCase is not a function",
                ));
            }
        };
        let addr = match addr {
            Some(a) if !a.is_empty() => a,
            _ => continue,
        };
        let _ = addr;
        let q = Query::insert("wallets", w.clone()).select_after("*");
        match repo::exec(state.db.as_ref(), q) {
            Ok(resp) => {
                if let Some(first) = resp.rows.into_iter().next() {
                    results.success += 1;
                    results.details.push(first);
                }
            }
            Err(err) => {
                if is_duplicate_error(&err) {
                    results.skipped += 1;
                    let mut entry = Map::new();
                    if let Some(a) = address_val {
                        entry.insert("address".to_string(), a.clone());
                    }
                    entry.insert(
                        "existingCategory".to_string(),
                        Value::String("duplicate".to_string()),
                    );
                    results.skipped_wallets.push(Value::Object(entry));
                } else {
                    results.errors += 1;
                }
            }
        }
    }
    Ok(results)
}

// ───────────────────────────── routes ─────────────────────────────

pub fn list_wallets(state: &WebAppState) -> Response {
    let rows = get_wallets(state);
    ok_data(Value::Array(rows))
}

pub fn create_wallet_route(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = destructure_guard(req, "address") {
        return resp;
    }
    let address = body_prop(req, "address");
    if !address.as_ref().map(js::truthy_js).unwrap_or(false) {
        return error_json(400, "钱包地址不能为空");
    }
    let address_jv = address.unwrap_or(JsVal::Null);
    let address_val = js::jsval_to_value(&address_jv).unwrap_or(Value::Null);
    let outcome = create_wallet_inner(
        state,
        &address_jv,
        address_val,
        body_prop(req, "name").and_then(|v| js::jsval_to_value(&v)),
        body_prop(req, "category").and_then(|v| js::jsval_to_value(&v)),
    );
    ok_data(outcome.to_json())
}

pub fn update_wallet_route(state: &WebAppState, req: &Request, id: &str) -> Response {
    if let Some(resp) = destructure_guard(req, "name") {
        return resp;
    }
    let row = update_wallet(
        state,
        id,
        body_prop(req, "name").and_then(|v| js::jsval_to_value(&v)),
        body_prop(req, "category").and_then(|v| js::jsval_to_value(&v)),
    );
    ok_data(row)
}

pub fn batch_delete_wallets(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = destructure_guard(req, "addresses") {
        return resp;
    }
    let addresses = match body_prop(req, "addresses") {
        Some(JsVal::Array(items)) if !items.is_empty() => items.as_ref().clone(),
        _ => return error_json(400, "钱包地址列表不能为空"),
    };
    let (deleted, not_found) = delete_wallets_by_addresses(state, &addresses);
    let message = if not_found > 0 {
        format!("已删除 {deleted} 个钱包，{not_found} 个未找到")
    } else {
        format!("已删除 {deleted} 个钱包")
    };
    let body = obj_req(vec![
        ("success", Value::Bool(true)),
        ("message", Value::String(message)),
        (
            "data",
            obj_req(vec![
                ("deleted", Value::from(deleted)),
                ("notFound", Value::from(not_found)),
            ]),
        ),
    ]);
    crate::w2::json_response(200, &body)
}

pub fn delete_wallet_by_address_route(state: &WebAppState, address: &str) -> Response {
    if address.is_empty() {
        return error_json(400, "钱包地址不能为空");
    }
    let existing = get_wallet_by_address(state, address, "bsc");
    if existing.is_none() {
        return error_json(404, "钱包不存在");
    }
    let _ = delete_wallet_by_address(state, address);
    let body = obj_req(vec![
        ("success", Value::Bool(true)),
        ("message", Value::String("钱包已从黑名单中删除".to_string())),
    ]);
    crate::w2::json_response(200, &body)
}

pub fn delete_wallet_by_id_route(state: &WebAppState, id: &str) -> Response {
    let _ = delete_wallet(state, id);
    ok_true()
}

pub fn add_single_wallet(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = destructure_guard(req, "address") {
        return resp;
    }
    let address = body_prop(req, "address");
    if !address.as_ref().map(js::truthy_js).unwrap_or(false) {
        return error_json(400, "钱包地址不能为空");
    }
    let address_jv = address.unwrap_or(JsVal::Null);
    let addr_val = js::jsval_to_value(&address_jv).unwrap_or(Value::Null);
    if let Some(existing) = lookup_wallet_address(state, &address_jv) {
        let body = obj_req(vec![
            ("success", Value::Bool(true)),
            ("message", Value::String("钱包已存在".to_string())),
            ("data", existing),
            ("alreadyExists", Value::Bool(true)),
        ]);
        return crate::w2::json_response(200, &body);
    }
    let name = or_value(
        body_prop(req, "name").as_ref(),
        Value::String("流水盘钱包".to_string()),
    );
    let category = or_value(
        body_prop(req, "category").as_ref(),
        Value::String("pump_group".to_string()),
    );
    let result = create_wallet_inner(state, &address_jv, addr_val, Some(name), Some(category));
    match result {
        CreateOutcome::Created(data) => {
            let body = obj_req(vec![
                ("success", Value::Bool(true)),
                ("message", Value::String("钱包已添加".to_string())),
                ("data", data),
            ]);
            crate::w2::json_response(200, &body)
        }
        CreateOutcome::AlreadyExists(data) => {
            let body = obj_req(vec![
                ("success", Value::Bool(true)),
                ("message", Value::String("钱包已存在".to_string())),
                ("data", data),
                ("alreadyExists", Value::Bool(true)),
            ]);
            crate::w2::json_response(200, &body)
        }
        CreateOutcome::Failed(message) => {
            let msg = if message.is_empty() {
                "创建钱包失败".to_string()
            } else {
                message
            };
            error_json(500, &msg)
        }
    }
}

/// `GET /api/wallets/:address` (web-server.js:3170-3183) — exact match select
/// `address, name, category, chain` `.eq('address').limit(1)`.
pub fn get_wallet_detail(state: &WebAppState, address: &str) -> Response {
    let q = Query::select("wallets", "address, name, category, chain")
        .eq_str("address", address)
        .limit(1);
    match repo::exec(state.db.as_ref(), q) {
        Ok(resp) => {
            let data = resp
                .rows
                .into_iter()
                .next()
                .filter(js::truthy)
                .unwrap_or(Value::Null);
            ok_data(data)
        }
        Err(err) => error_json(500, &err.message),
    }
}
