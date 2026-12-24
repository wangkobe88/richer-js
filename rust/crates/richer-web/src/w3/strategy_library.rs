//! Strategy library service + DB queries (spec §5.1/§5.2), mirroring
//! `src/web/services/StrategyLibraryService.js` (baseline `093732b3`).
//!
//! Validation delegates to `richer-strategy` (`validate_pack`), never duplicated.

use std::collections::HashMap;

use serde_json::{Map, Value};

use richer_strategy::numeric::js_trim;
use richer_strategy::strategy::constants::FactorKeySets;
use richer_strategy::strategy::validate::validate_pack;
use richer_strategy::strategy::value::JsVal;

use crate::app::WebAppState;
use crate::js;
use crate::repo::{self, Query};
use crate::time_fmt::iso_now;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServiceError {
    pub status: Option<u16>,
    pub message: String,
}

impl ServiceError {
    pub fn plain(message: impl Into<String>) -> Self {
        Self {
            status: None,
            message: message.into(),
        }
    }

    pub fn with_status(status: u16, message: impl Into<String>) -> Self {
        Self {
            status: Some(status),
            message: message.into(),
        }
    }
}

const LIB_COLUMNS: &str = "id, name, description, definition, version, created_at, updated_at";

fn description_string(raw: Option<&JsVal>) -> Result<String, ServiceError> {
    match raw {
        Some(v) => v.js_or_empty_string_checked().map_err(ServiceError::plain),
        None => Ok(String::new()),
    }
}

fn validate_definition(definition: &JsVal) -> richer_strategy::strategy::ValidationOutcome {
    let key_sets = FactorKeySets::baseline();
    validate_pack(definition, &key_sets)
}

/// JS `JSON.stringify` semantics at the DB boundary: non-finite numbers become
/// `null`, `undefined` object entries are dropped; ordinary objects/arrays and
/// every user key are preserved verbatim.
fn definition_for_db(definition: &JsVal) -> Value {
    js::jsval_to_value(definition).unwrap_or(Value::Null)
}

fn rows_after_exec(resp: crate::db::DbResponse) -> Value {
    match resp.rows.into_iter().next() {
        Some(row) => row,
        None => Value::Null,
    }
}

/// `_usageCounts()`: scan `experiments.select('id, config')` counting
/// `config.strategyId` (non-empty string only).
fn usage_counts(state: &WebAppState) -> Result<HashMap<String, i64>, ServiceError> {
    let q = Query::select("experiments", "id, config");
    let resp = repo::exec(state.db.as_ref(), q)
        .map_err(|err| ServiceError::plain(format!("被引用统计查询失败: {}", err.message)))?;
    let mut counts: HashMap<String, i64> = HashMap::new();
    for row in &resp.rows {
        let config = js::prop(Some(row), "config");
        let sid = js::prop(config, "strategyId");
        if let Some(Value::String(s)) = sid {
            if !s.is_empty() {
                let entry = counts.entry(s.clone()).or_insert(0);
                *entry += 1;
            }
        }
    }
    Ok(counts)
}

/// `list()`: list rows ordered by created_at asc + buyLegCount/sellLegCount/
/// usageCount.
pub fn list(state: &WebAppState) -> Result<Value, ServiceError> {
    let q = Query::select("strategy_library", LIB_COLUMNS).order("created_at", true);
    let resp = repo::exec(state.db.as_ref(), q)
        .map_err(|err| ServiceError::plain(format!("策略库列表查询失败: {}", err.message)))?;
    let counts = usage_counts(state)?;
    let mut items: Vec<Value> = Vec::new();
    for row in resp.rows {
        let (buy_count, sell_count) = {
            let definition = js::prop(Some(&row), "definition");
            let buy = match js::prop(definition, "buyLegs") {
                Some(Value::Array(list)) => list.len() as i64,
                _ => 0,
            };
            let sell = match js::prop(definition, "sellLegs") {
                Some(Value::Array(list)) => list.len() as i64,
                _ => 0,
            };
            (buy, sell)
        };
        let row_id = js::prop(Some(&row), "id").and_then(|v| v.as_str()).map(str::to_string);
        let usage = match &row_id {
            Some(id) => *counts.get(id).unwrap_or(&0),
            None => 0,
        };
        let mut obj = match row {
            Value::Object(map) => map,
            _ => Map::new(),
        };
        obj.insert("buyLegCount".to_string(), Value::from(buy_count));
        obj.insert("sellLegCount".to_string(), Value::from(sell_count));
        obj.insert("usageCount".to_string(), Value::from(usage));
        items.push(Value::Object(obj));
    }
    Ok(Value::Array(items))
}

/// `getById(id)` — `.single()`; any error is thrown without `status` (GET route
/// maps it to 404; update maps it to 500).
pub fn get_by_id(state: &WebAppState, id: &str) -> Result<Value, ServiceError> {
    let q = Query::select("strategy_library", LIB_COLUMNS)
        .eq_str("id", id)
        .single();
    let resp = repo::exec(state.db.as_ref(), q)
        .map_err(|err| ServiceError::plain(format!("策略库条目查询失败: {}", err.message)))?;
    Ok(rows_after_exec(resp))
}

/// Plain-JSON entry (DB rows / pure fixtures): every object is preserved
/// verbatim (no marker interpretation) and converted to the JS value model.
pub fn create(
    state: &WebAppState,
    name_raw: &str,
    description_raw: Option<&Value>,
    definition: &Value,
) -> Result<Value, ServiceError> {
    let desc = description_raw.map(JsVal::from_json_value);
    let def_js = JsVal::from_json_value(definition);
    create_js(state, name_raw, desc.as_ref(), &def_js)
}

/// `create({name, description, definition})` — validates pack BEFORE any DB
/// access; insert returns only `id, name, version`.
pub fn create_js(
    state: &WebAppState,
    name_raw: &str,
    description_raw: Option<&JsVal>,
    definition: &JsVal,
) -> Result<Value, ServiceError> {
    let check = validate_definition(definition);
    if let Some(t) = check.thrown {
        return Err(ServiceError::plain(t));
    }
    if !check.valid {
        return Err(ServiceError::with_status(400, check.errors.join("; ")));
    }
    let description = description_string(description_raw)?;
    let mut body = Map::new();
    body.insert(
        "name".to_string(),
        Value::String(js_trim(name_raw).to_string()),
    );
    body.insert("description".to_string(), Value::String(description));
    body.insert("definition".to_string(), definition_for_db(definition));
    let q = Query::insert("strategy_library", Value::Object(body))
        .select_after("id, name, version")
        .single();
    let resp = repo::exec(state.db.as_ref(), q).map_err(|err| {
        if err.code.as_deref() == Some("23505") {
            ServiceError::with_status(409, format!("条目名已存在: {}", name_raw))
        } else {
            ServiceError::plain(format!("策略库条目创建失败: {}", err.message))
        }
    })?;
    Ok(rows_after_exec(resp))
}

/// Plain-JSON entry (`update(id, {name, description, definition, expectedVersion})`).
pub fn update(
    state: &WebAppState,
    id: &str,
    name_raw: &str,
    description_raw: Option<&Value>,
    definition: &Value,
    expected_version: f64,
) -> Result<Value, ServiceError> {
    let desc = description_raw.map(JsVal::from_json_value);
    let def_js = JsVal::from_json_value(definition);
    update_js(state, id, name_raw, desc.as_ref(), &def_js, expected_version)
}

/// `update(id, {name, description, definition, expectedVersion})` — existence
/// check first, then pack validation, then `version = expectedVersion + 1` and
/// optimistic-concurrency filter. Version mismatch surfaces as 500 (baseline
/// quirk: PGRST116 is not mapped to 409).
pub fn update_js(
    state: &WebAppState,
    id: &str,
    name_raw: &str,
    description_raw: Option<&JsVal>,
    definition: &JsVal,
    expected_version: f64,
) -> Result<Value, ServiceError> {
    let _existing = get_by_id(state, id)?;
    let check = validate_definition(definition);
    if let Some(t) = check.thrown {
        return Err(ServiceError::plain(t));
    }
    if !check.valid {
        return Err(ServiceError::with_status(400, check.errors.join("; ")));
    }
    let description = description_string(description_raw)?;
    let updated_at = match iso_now(state.clock.as_ref()) {
        Ok(value) => value,
        Err(err) => return Err(ServiceError::plain(err.message())),
    };
    let mut body = Map::new();
    body.insert(
        "name".to_string(),
        Value::String(js_trim(name_raw).to_string()),
    );
    body.insert("description".to_string(), Value::String(description));
    body.insert("definition".to_string(), definition_for_db(definition));
    body.insert(
        "version".to_string(),
        js::js_num_value(expected_version + 1.0),
    );
    body.insert("updated_at".to_string(), Value::String(updated_at));
    let q = Query::update("strategy_library", Value::Object(body))
        .eq_str("id", id)
        .eq("version", js::js_num_value(expected_version))
        .select_after("id, name, version")
        .single();
    let resp = repo::exec(state.db.as_ref(), q).map_err(|err| {
        if err.code.as_deref() == Some("23505") {
            ServiceError::with_status(409, format!("条目名已存在: {}", name_raw))
        } else {
            ServiceError::plain(format!("策略库条目更新失败: {}", err.message))
        }
    })?;
    Ok(rows_after_exec(resp))
}

/// `remove(id)` — usage counts BEFORE delete; never checks existence; returns
/// pre-delete `{usageCount}`.
pub fn remove(state: &WebAppState, id: &str) -> Result<Value, ServiceError> {
    let counts = usage_counts(state)?;
    let q = Query::delete("strategy_library").eq_str("id", id);
    repo::exec(state.db.as_ref(), q)
        .map_err(|err| ServiceError::plain(format!("策略库条目删除失败: {}", err.message)))?;
    let usage = match counts.get(id) {
        Some(n) => *n,
        None => 0,
    };
    let mut out = Map::new();
    out.insert("usageCount".to_string(), Value::from(usage));
    Ok(Value::Object(out))
}

/// `getUsage(id)` — list of experiment ids whose `config.strategyId === id`
/// (strict equality; rows without `id` serialize as null).
pub fn get_usage(state: &WebAppState, id: &str) -> Result<Value, ServiceError> {
    let q = Query::select("experiments", "id, config");
    let resp = repo::exec(state.db.as_ref(), q)
        .map_err(|err| ServiceError::plain(format!("被引用明细查询失败: {}", err.message)))?;
    let mut experiment_ids: Vec<Value> = Vec::new();
    for row in &resp.rows {
        let config = js::prop(Some(row), "config");
        let sid = js::prop(config, "strategyId");
        if matches!(sid, Some(Value::String(s)) if s == id) {
            let row_id = match row.get("id") {
                Some(v) => v.clone(),
                None => Value::Null,
            };
            experiment_ids.push(row_id);
        }
    }
    let count = experiment_ids.len() as i64;
    let mut out = Map::new();
    out.insert("experimentIds".to_string(), Value::Array(experiment_ids));
    out.insert("usageCount".to_string(), Value::from(count));
    Ok(Value::Object(out))
}
