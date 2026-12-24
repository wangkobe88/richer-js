//! Token holders snapshots + holder wallet classification + bulk add routes
//! (spec §7.2; JS `TokenHolderDataService.js` + `web-server.js:1672-1836`).

use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::js;
use crate::repo::{self, Query};
use crate::time_fmt::iso_from_ms;
use crate::w2::{body_prop, destructure_guard, error_json, obj_req, ok_data};
use crate::w4::service::js_slice_utf16;
use crate::w5::W5Error;
use richer_strategy::strategy::value::JsVal;

const SNAPSHOT_COLUMNS: &str =
    "id, token_address, experiment_id, holder_data, snapshot_id, checked_at, created_at";
const BLACKLISTED_CATEGORIES: [&str; 3] = ["dev", "pump_group", "negative_holder"];
const EXCLUDE_ADDRESSES: [&str; 2] = [
    "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
    "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0",
];

fn lowercase_wallet_field(v: Option<&Value>) -> Result<String, W5Error> {
    match v {
        Some(Value::String(s)) => Ok(s.to_lowercase()),
        Some(Value::Null) => Err(W5Error::plain(
            "Cannot read properties of null (reading 'toLowerCase')",
        )),
        None => Err(W5Error::plain(
            "Cannot read properties of undefined (reading 'toLowerCase')",
        )),
        Some(_) => Err(W5Error::plain(
            "wallet.address.toLowerCase is not a function",
        )),
    }
}

/// `holder.address?.toLowerCase()` — optional chaining: nullish → None,
/// string → lowercase, other → TypeError.
fn lowercase_holder_address(v: Option<&Value>) -> Result<Option<String>, W5Error> {
    match v {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.to_lowercase())),
        Some(_) => Err(W5Error::plain(
            "holder.address?.toLowerCase is not a function",
        )),
    }
}

/// Extract `snapshot.holder_data?.holders || []` as a JSON array.
fn snapshot_holders(snapshot: &Value, method: &str) -> Result<Vec<Value>, W5Error> {
    let holder_data = match snapshot {
        Value::Object(map) => map.get("holder_data"),
        _ => None,
    };
    let holders = match holder_data {
        Some(Value::Object(map)) => map.get("holders"),
        _ => None,
    };
    match holders {
        None => Ok(Vec::new()),
        Some(v) if !js::truthy(v) => Ok(Vec::new()),
        Some(Value::Array(items)) => Ok(items.clone()),
        Some(_) => Err(W5Error::plain(format!(
            "snapshot.holder_data.holders.{method} is not a function"
        ))),
    }
}

fn holder_prop<'a>(holder: &'a Value, key: &str) -> Option<&'a Value> {
    match holder {
        Value::Object(map) => map.get(key),
        _ => None,
    }
}

fn truthy_or_empty(v: Option<&Value>) -> Value {
    match v {
        Some(x) if js::truthy(x) => x.clone(),
        _ => Value::String(String::new()),
    }
}

fn truthy_or_null(v: Option<&Value>) -> Value {
    match v {
        Some(x) if js::truthy(x) => x.clone(),
        _ => Value::Null,
    }
}

fn is_blacklisted(category: Option<&Value>) -> bool {
    match category {
        Some(Value::String(s)) => BLACKLISTED_CATEGORIES.contains(&s.as_str()),
        _ => false,
    }
}

/// `TokenHolderDataService.getTokenHolders(tokenAddress)`.
pub fn get_token_holders_data(
    state: &WebAppState,
    token_address: &str,
) -> Result<Value, W5Error> {
    // 1. snapshots
    let q = Query::select("token_holders", SNAPSHOT_COLUMNS)
        .eq_str("token_address", token_address)
        .order("checked_at", false);
    let snapshots = match repo::rows(state.db.as_ref(), q) {
        Ok(rows) => rows,
        Err(err) => {
            return Err(W5Error::plain(format!("查询快照失败: {}", err.message)));
        }
    };
    if snapshots.is_empty() {
        let stats = obj_req(vec![
            ("total_snapshots", Value::from(0)),
            ("total_holders", Value::from(0)),
            ("blacklisted_holders", Value::from(0)),
        ]);
        return Ok(obj_req(vec![
            ("token_address", Value::String(token_address.to_string())),
            ("creator_address", Value::Null),
            ("snapshots", Value::Array(Vec::new())),
            ("stats", stats),
        ]));
    }

    // 2. creator_address from experiment_tokens.raw_api_data (errors swallowed)
    let mut creator_address = Value::Null;
    let cq = Query::select("experiment_tokens", "raw_api_data")
        .eq_str("token_address", token_address)
        .limit(1)
        .maybe_single();
    let token_data = match repo::exec(state.db.as_ref(), cq) {
        Ok(resp) => resp.rows.into_iter().next(),
        Err(_) => None,
    };
    if let Some(row) = token_data {
        let raw = row.get("raw_api_data").cloned().unwrap_or(Value::Null);
        if js::truthy(&raw) {
            let api_data = match raw {
                Value::String(s) => serde_json::from_str::<Value>(&s).ok(),
                other => Some(other),
            };
            if let Some(Value::Object(map)) = api_data {
                creator_address = truthy_or_null(map.get("creator_address"));
            }
        }
    }

    // 3. experiment names (select 'id, name' — baseline quirk: experiments has no
    // `name` column → PostgREST error swallowed → experimentMap stays empty).
    let experiment_ids: Vec<Value> = snapshots
        .iter()
        .filter_map(|s| match s {
            Value::Object(map) => map.get("experiment_id").cloned(),
            _ => None,
        })
        .filter(js::truthy)
        .collect();
    let mut experiment_map: HashMap<String, Value> = HashMap::new();
    if !experiment_ids.is_empty() {
        let eq = Query::select("experiments", "id, name").in_list("id", experiment_ids);
        if let Ok(resp) = repo::exec(state.db.as_ref(), eq) {
            for exp in resp.rows {
                let id_val = match &exp {
                    Value::Object(map) => map.get("id"),
                    _ => None,
                };
                // `map[exp.id] = exp.name || exp.id.substring(0, 8)` — property
                // key coercion applies ToPrimitive; substring only evaluated when
                // exp.name is falsy (truthy name never touches a non-string id).
                let id_key = match id_val {
                    Some(v) => JsVal::from_json_value(v).js_to_string_checked(),
                    None => Ok("undefined".to_string()),
                }
                .map_err(W5Error::plain)?;
                let name_val = match exp.get("name").filter(|v| js::truthy(v)).cloned() {
                    Some(v) => v,
                    None => match id_val {
                        Some(Value::String(s)) => Value::String(js_slice_utf16(s, 0, 8)),
                        Some(Value::Null) => {
                            return Err(W5Error::plain(
                                "Cannot read properties of null (reading 'substring')",
                            ))
                        }
                        None => {
                            return Err(W5Error::plain(
                                "Cannot read properties of undefined (reading 'substring')",
                            ))
                        }
                        Some(_) => {
                            return Err(W5Error::plain(
                                "exp.id.substring is not a function",
                            ))
                        }
                    },
                };
                experiment_map.insert(id_key, name_val);
            }
        }
    }

    // 4. collect holder addresses (insertion order, JS Set semantics)
    let mut all_holder_addresses: Vec<Value> = Vec::new();
    for snapshot in &snapshots {
        for holder in snapshot_holders(snapshot, "forEach")? {
            if holder.is_null() {
                return Err(W5Error::plain(
                    "Cannot read properties of null (reading 'address')",
                ));
            }
            if let Some(addr) = holder_prop(&holder, "address") {
                if js::truthy(addr) && !all_holder_addresses.iter().any(|x| x == addr) {
                    all_holder_addresses.push(addr.clone());
                }
            }
        }
    }

    // 5. wallet category map
    let mut wallet_category_map: HashMap<String, (Option<Value>, Option<Value>)> = HashMap::new();
    if !all_holder_addresses.is_empty() {
        let wq = Query::select("wallets", "address, category, name")
            .in_list("address", all_holder_addresses);
        if let Ok(resp) = repo::exec(state.db.as_ref(), wq) {
            for wallet in resp.rows {
                let addr_val = match &wallet {
                    Value::Object(map) => map.get("address"),
                    _ => None,
                };
                let key = lowercase_wallet_field(addr_val)?;
                let category = wallet.get("category").cloned();
                let name = wallet.get("name").cloned();
                wallet_category_map.insert(key, (category, name));
            }
        }
    }

    // 6. assemble
    let mut total_holders = 0i64;
    let mut total_blacklisted = 0i64;
    let mut processed_snapshots: Vec<Value> = Vec::new();
    for snapshot in &snapshots {
        let raw_holders = snapshot_holders(snapshot, "map")?;
        let mut holders: Vec<Value> = Vec::new();
        for holder in &raw_holders {
            if holder.is_null() {
                return Err(W5Error::plain(
                    "Cannot read properties of null (reading 'address')",
                ));
            }
            let addr_prop = holder_prop(holder, "address");
            let lower = lowercase_holder_address(addr_prop)?;
            let wallet_info = lower.as_ref().and_then(|k| wallet_category_map.get(k));
            let wallet_category = wallet_info.and_then(|(c, _)| c.as_ref());
            let wallet_name = wallet_info.and_then(|(_, n)| n.as_ref());
            total_holders += 1;
            if is_blacklisted(wallet_category) {
                total_blacklisted += 1;
            }
            let address_out = {
                let a = truthy_or_empty(addr_prop);
                if js::truthy(&a) {
                    a
                } else {
                    let h = truthy_or_empty(holder_prop(holder, "holder"));
                    if js::truthy(&h) {
                        h
                    } else {
                        Value::String(String::new())
                    }
                }
            };
            holders.push(obj_req(vec![
                ("address", address_out),
                ("holder", truthy_or_empty(holder_prop(holder, "holder"))),
                (
                    "balance_ratio",
                    truthy_or_empty(holder_prop(holder, "balance_ratio")),
                ),
                (
                    "balance_usd",
                    truthy_or_empty(holder_prop(holder, "balance_usd")),
                ),
                (
                    "main_coin_balance",
                    truthy_or_empty(holder_prop(holder, "main_coin_balance")),
                ),
                ("category", truthy_or_null(wallet_category)),
                ("wallet_name", truthy_or_empty(wallet_name)),
            ]));
        }
        let blacklisted_count = holders
            .iter()
            .filter(|h| {
                let cat = h.get("category");
                matches!(cat, Some(Value::String(s)) if BLACKLISTED_CATEGORIES.contains(&s.as_str()))
            })
            .count() as i64;
        let exp_id = match snapshot {
            Value::Object(map) => map.get("experiment_id"),
            _ => None,
        };
        let experiment_name = if exp_id.map(js::truthy).unwrap_or(false) {
            let exp_id_val = exp_id.cloned().unwrap_or(Value::Null);
            let key = JsVal::from_json_value(&exp_id_val)
                .js_to_string_checked()
                .map_err(W5Error::plain)?;
            let mapped = experiment_map.get(&key).filter(|v| js::truthy(v)).cloned();
            match mapped {
                Some(v) => v,
                None => match &exp_id_val {
                    Value::String(s) => Value::String(js_slice_utf16(s, 0, 8)),
                    _ => {
                        return Err(W5Error::plain(
                            "snapshot.experiment_id.substring is not a function",
                        ))
                    }
                },
            }
        } else {
            Value::String("收集阶段".to_string())
        };
        let snap_id = snapshot.get("id").cloned();
        let snap_exp_id = snapshot.get("experiment_id").cloned();
        let checked_at = snapshot.get("checked_at").cloned();
        let created_at = snapshot.get("created_at").cloned();
        let snapshot_id = snapshot.get("snapshot_id").cloned();
        let mut out = Map::new();
        if let Some(v) = snap_id {
            out.insert("id".to_string(), v);
        }
        if let Some(v) = snap_exp_id {
            out.insert("experiment_id".to_string(), v);
        }
        out.insert("experiment_name".to_string(), experiment_name);
        if let Some(v) = checked_at {
            out.insert("checked_at".to_string(), v);
        }
        if let Some(v) = created_at {
            out.insert("created_at".to_string(), v);
        }
        if let Some(v) = snapshot_id {
            out.insert("snapshot_id".to_string(), v);
        }
        let holders_len = holders.len() as i64;
        out.insert("holders".to_string(), Value::Array(holders));
        out.insert("holders_count".to_string(), Value::from(holders_len));
        out.insert(
            "blacklisted_count".to_string(),
            Value::from(blacklisted_count),
        );
        processed_snapshots.push(Value::Object(out));
    }

    let stats = obj_req(vec![
        ("total_snapshots", Value::from(snapshots.len() as i64)),
        ("total_holders", Value::from(total_holders)),
        ("blacklisted_holders", Value::from(total_blacklisted)),
    ]);
    Ok(obj_req(vec![
        ("token_address", Value::String(token_address.to_string())),
        ("creator_address", creator_address),
        ("snapshots", Value::Array(processed_snapshots)),
        ("stats", stats),
    ]))
}

/// `TokenHolderDataService.getTokenList(experimentId=null)` — 1000/page
/// offset loop; distinct token_address in first-seen order.
pub fn get_token_list(
    state: &WebAppState,
    experiment_id: Option<&Value>,
) -> Result<Vec<Value>, W5Error> {
    let page_size = 1000i64;
    let mut all_tokens: Vec<Value> = Vec::new();
    let mut offset = 0i64;
    let mut has_more = true;
    while has_more {
        let mut q = Query::select("token_holders", "token_address");
        if let Some(exp) = experiment_id {
            if js::truthy(exp) {
                q = q.eq("experiment_id", exp.clone());
            }
        }
        let q = q
            .order("checked_at", false)
            .range(offset, offset + page_size - 1);
        let resp = repo::exec(state.db.as_ref(), q)
            .map_err(|err| W5Error::plain(format!("查询代币列表失败: {}", err.message)))?;
        if !resp.rows.is_empty() {
            for row in &resp.rows {
                let tok = row.get("token_address").cloned().unwrap_or(Value::Null);
                if !all_tokens.iter().any(|x| x == &tok) {
                    all_tokens.push(tok);
                }
            }
            offset += page_size;
            has_more = resp.rows.len() as i64 == page_size;
        } else {
            has_more = false;
        }
    }
    Ok(all_tokens)
}

// ───────────────────────────── routes ─────────────────────────────

pub fn get_token_holders(state: &WebAppState, token_address: &str) -> Response {
    if token_address.is_empty() {
        return error_json(400, "代币地址不能为空");
    }
    match get_token_holders_data(state, token_address) {
        Ok(data) => ok_data(data),
        Err(err) => crate::w5::fail(err, 500),
    }
}

pub fn list_token_holders(state: &WebAppState, req: &Request) -> Response {
    let experiment = crate::w2::qv(req, "experiment");
    let exp_ref = experiment
        .as_ref()
        .filter(|v| js::truthy(v));
    match get_token_list(state, exp_ref) {
        Ok(tokens) => ok_data(Value::Array(tokens)),
        Err(err) => crate::w5::fail(err, 500),
    }
}

fn js_prop<'a>(h: &'a JsVal, key: &str) -> Option<&'a JsVal> {
    match h {
        JsVal::Object(entries) => entries.iter().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

/// `h.address` read with JS property-access TypeError semantics.
fn holder_address_field(h: &JsVal) -> Result<Option<&JsVal>, W5Error> {
    match h {
        JsVal::Null => Err(W5Error::plain(
            "Cannot read properties of null (reading 'address')",
        )),
        JsVal::Undefined => Err(W5Error::plain(
            "Cannot read properties of undefined (reading 'address')",
        )),
        JsVal::Object(entries) => {
            Ok(entries.iter().find(|(k, _)| k == "address").map(|(_, v)| v))
        }
        _ => Ok(None),
    }
}

/// `h.address?.toLowerCase()` — optional chain: nullish → None; string →
/// lowercase; any other non-nullish primitive/object → TypeError.
fn lower_address_js(addr: Option<&JsVal>) -> Result<Option<String>, W5Error> {
    match addr {
        None | Some(JsVal::Null) | Some(JsVal::Undefined) => Ok(None),
        Some(JsVal::String(s)) => Ok(Some(s.to_lowercase())),
        Some(_) => Err(W5Error::plain(
            "h.address?.toLowerCase is not a function",
        )),
    }
}

/// `h.address && h.address.length > 0` with JS ToBoolean + relational semantics.
fn address_truthy_nonempty_js(addr: Option<&JsVal>) -> Result<bool, W5Error> {
    let addr = match addr {
        Some(v) if js::truthy_js(v) => v,
        _ => return Ok(false),
    };
    let len = match addr {
        JsVal::String(s) => JsVal::Number(s.encode_utf16().count() as f64),
        JsVal::Array(items) => JsVal::Number(items.len() as f64),
        JsVal::Object(entries) => entries
            .iter()
            .find(|(k, _)| k == "length")
            .map(|(_, v)| v.clone())
            .unwrap_or(JsVal::Undefined),
        _ => JsVal::Undefined,
    };
    richer_strategy::strategy::value::js_lt_checked(&JsVal::Number(0.0), &len)
        .map_err(W5Error::plain)
}

/// Evaluate `EXCLUDE_ADDRESSES.includes(h.address?.toLowerCase())`.
/// Returns `None` when excluded, else `Some(addr_field)` for reuse.
fn check_exclusion_js<'a>(h: &'a JsVal) -> Result<Option<Option<&'a JsVal>>, W5Error> {
    let addr = holder_address_field(h)?;
    let lower = lower_address_js(addr)?;
    if let Some(s) = lower {
        if EXCLUDE_ADDRESSES.contains(&s.as_str()) {
            return Ok(None);
        }
    }
    Ok(Some(addr))
}

/// pump_group ratio filter (spec §7.2 / JS `web-server.js:1699-1773`):
/// `balance_ratio` absent/null → `h.address && h.address.length > 0`;
/// number (±Infinity included) → value; string → strip first `%`, trim,
/// parseFloat||0 / 100; keep ratio > 0.0005.
fn pump_group_keep_js(h: &JsVal) -> Result<bool, W5Error> {
    if h.is_nullish() {
        return Err(W5Error::plain(
            "Cannot read properties of null (reading 'address')",
        ));
    }
    let addr = match check_exclusion_js(h)? {
        Some(a) => a,
        None => return Ok(false),
    };
    let balance_ratio = js_prop(h, "balance_ratio");
    match balance_ratio {
        None | Some(JsVal::Undefined) | Some(JsVal::Null) => {
            address_truthy_nonempty_js(addr)
        }
        Some(JsVal::Number(n)) => Ok(*n > 0.0005),
        Some(JsVal::String(s)) => {
            let cleaned = match s.find('%') {
                Some(idx) => format!("{}{}", &s[..idx], &s[idx + 1..]),
                None => s.clone(),
            };
            let trimmed = richer_strategy::numeric::js_trim(&cleaned);
            let parsed = richer_core::jsnum::parse_float(trimmed);
            let val = if parsed.is_nan() || parsed == 0.0 {
                0.0
            } else {
                parsed
            };
            Ok(val / 100.0 > 0.0005)
        }
        Some(_) => Ok(false),
    }
}

fn good_holder_keep_js(h: &JsVal) -> Result<bool, W5Error> {
    if h.is_nullish() {
        return Err(W5Error::plain(
            "Cannot read properties of null (reading 'address')",
        ));
    }
    let addr = match check_exclusion_js(h)? {
        Some(a) => a,
        None => return Ok(false),
    };
    address_truthy_nonempty_js(addr)
}

/// `new Date(value)` with JS ToPrimitive TypeError propagation.
fn date_get_time_checked(v: &JsVal) -> Result<f64, String> {
    fn clip(n: f64) -> f64 {
        if !n.is_finite() || n.abs() > 8_640_000_000_000_000.0 {
            f64::NAN
        } else {
            n.trunc()
        }
    }
    match v {
        JsVal::Undefined => Ok(f64::NAN),
        JsVal::Null => Ok(0.0),
        JsVal::Bool(b) => Ok(if *b { 1.0 } else { 0.0 }),
        JsVal::Number(n) => Ok(clip(*n)),
        JsVal::String(s) => Ok(js::date_parse_ms(s)),
        JsVal::Array(_) | JsVal::Object(_) => {
            let prim = richer_strategy::strategy::value::js_to_primitive_val(v)?;
            match prim {
                JsVal::String(s) => Ok(js::date_parse_ms(&s)),
                JsVal::Number(n) => Ok(clip(n)),
                JsVal::Bool(b) => Ok(if b { 1.0 } else { 0.0 }),
                JsVal::Null => Ok(0.0),
                _ => Ok(f64::NAN),
            }
        }
    }
}

fn snapshot_date_str(state: &WebAppState, snapshot_date: Option<&JsVal>) -> Result<String, W5Error> {
    let ms = match snapshot_date {
        Some(v) if js::truthy_js(v) => date_get_time_checked(v).map_err(W5Error::plain)?,
        _ => state.clock.now_ms(),
    };
    let iso = iso_from_ms(ms).map_err(|e| W5Error::plain(e.message()))?;
    let date = iso.split('T').next().unwrap_or("");
    Ok(date.replace('-', ""))
}

fn add_holders(state: &WebAppState, req: &Request, is_pump: bool) -> Response {
    if let Some(resp) = destructure_guard(req, "holders") {
        return resp;
    }
    let holders: Vec<JsVal> = match body_prop(req, "holders") {
        Some(JsVal::Array(items)) => items.as_ref().clone(),
        _ => return error_json(400, "持有者数据格式错误"),
    };
    let mut target_addresses: Vec<Value> = Vec::new();
    for h in &holders {
        let keep = if is_pump {
            pump_group_keep_js(h)
        } else {
            good_holder_keep_js(h)
        };
        let keep = match keep {
            Ok(v) => v,
            Err(err) => return crate::w5::fail(err, 500),
        };
        if keep {
            let addr = match js_prop(h, "address") {
                Some(v) => js::jsval_to_value(v).unwrap_or(Value::Null),
                None => Value::Null,
            };
            target_addresses.push(addr);
        }
    }
    if target_addresses.is_empty() {
        let body = obj_req(vec![
            ("success", Value::Bool(true)),
            (
                "message",
                Value::String("没有符合条件的新钱包需要添加".to_string()),
            ),
            (
                "data",
                obj_req(vec![
                    ("success", Value::from(0)),
                    ("skipped", Value::from(0)),
                    ("wallets", Value::Array(Vec::new())),
                ]),
            ),
        ]);
        return crate::w2::json_response(200, &body);
    }
    let snapshot_date = body_prop(req, "snapshotDate");
    let date_str = match snapshot_date_str(state, snapshot_date.as_ref()) {
        Ok(s) => s,
        Err(err) => return crate::w5::fail(err, 500),
    };
    let wallet_name = if is_pump {
        format!("流水盘钱包群-{date_str}")
    } else {
        format!("好持有者-{date_str}")
    };
    let category = if is_pump { "pump_group" } else { "good_holder" };
    let wallets_to_create: Vec<Value> = target_addresses
        .iter()
        .map(|addr| {
            obj_req(vec![
                ("address", addr.clone()),
                ("name", Value::String(wallet_name.clone())),
                ("category", Value::String(category.to_string())),
            ])
        })
        .collect();
    let result = match crate::w5::wallets::bulk_create_wallets(state, &wallets_to_create) {
        Ok(r) => r,
        Err(err) => return crate::w5::fail(err, 500),
    };
    let message = if is_pump {
        format!(
            "成功添加 {} 个钱包，跳过 {} 个已存在的钱包",
            result.success, result.skipped
        )
    } else {
        format!(
            "成功添加 {} 个好持有者，跳过 {} 个已存在的钱包",
            result.success, result.skipped
        )
    };
    let data = obj_req(vec![
        ("success", Value::from(result.success)),
        ("skipped", Value::from(result.skipped)),
        ("skippedWallets", Value::Array(result.skipped_wallets)),
        ("walletName", Value::String(wallet_name)),
        ("wallets", Value::Array(result.details)),
    ]);
    let body = obj_req(vec![
        ("success", Value::Bool(true)),
        ("message", Value::String(message)),
        ("data", data),
    ]);
    crate::w2::json_response(200, &body)
}

pub fn add_pump_group(state: &WebAppState, req: &Request) -> Response {
    add_holders(state, req, true)
}

pub fn add_good_holders(state: &WebAppState, req: &Request) -> Response {
    add_holders(state, req, false)
}
