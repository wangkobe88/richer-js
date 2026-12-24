//! W4 Case collection service (`CaseCollectionService` port, spec §6.1/§6.2).
//!
//! JS baseline `src/web/services/CaseCollectionService.js` (commit `093732b3`).
//! Zero DB/network outside the injected `WebDb` / runtime; all queries preserve
//! the baseline call shapes (filters/order/limit/columns) verbatim.

use std::collections::HashMap;

use serde_json::{Map, Value};

use richer_strategy::numeric::js_trim;

use crate::app::WebAppState;
use crate::js;
use richer_strategy::strategy::value::JsVal;
use crate::repo::{self, Query};
use crate::time_fmt::iso_now;
use crate::w4::sync::{self, EnqueueResult};

pub const SYNC_TICK_PAGE: i64 = 500;
pub const SYNC_EVENT_LIMIT: i64 = 1000;
pub const SYNC_MAX_ROWS_PER_RUN: f64 = 200000.0;
pub const SYNC_LEASE_MS: f64 = 600000.0;
pub const LIST_PAGE_ROWS: i64 = 1000;
pub const LIST_TOKENS_LIMIT: i64 = 10000;
pub const TAG_MAX_LEN: usize = 40;
pub const TAG_ADDR_BATCH: usize = 50;
pub const CASE_PLATFORMS: [&str; 3] = ["fourmeme", "flap", "gang"];

const COLLECTION_COLUMNS: &str = "id, name, description, created_at, updated_at";
const MEMBER_COLUMNS: &str = "id, token_address, platform, note, token_meta, sync_state, sync_error, sync_started_at, tick_count, event_count, tick_watermark_id, event_watermark_id, last_synced_at, added_at";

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

fn db_error(prefix: &str, err: &crate::db::DbError) -> ServiceError {
    ServiceError::with_status(500, format!("{}: {}", prefix, err.message))
}

/// Input conversion for pure helpers: accepts plain JSON (`Value`, DB rows /
/// fixtures) and the JS value model (`JsVal`, parsed HTTP bodies — carries
/// `±Infinity` / `-0` natively without sentinel objects).
trait JsInput {
    fn to_js_val(&self) -> JsVal;
}

impl JsInput for Value {
    fn to_js_val(&self) -> JsVal {
        JsVal::from_json_value(self)
    }
}

impl JsInput for JsVal {
    fn to_js_val(&self) -> JsVal {
        self.clone()
    }
}

/// JS `String(value)` with `None` = `undefined`.
fn raw_string<T: JsInput + ?Sized>(v: Option<&T>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(x) => js::to_string_js_val(&x.to_js_val()),
    }
}

/// `String(v || '').trim()` with JS ToPrimitive TypeError propagation
/// (W3-B4 checked semantics; `ServiceError::plain` → route fallback 500).
fn or_default_trimmed<T: JsInput + ?Sized>(
    v: Option<&T>,
) -> Result<String, ServiceError> {
    let raw = match v {
        Some(x) => {
            let jv = x.to_js_val();
            if js::truthy_js(&jv) {
                jv.js_to_string_checked().map_err(ServiceError::plain)?
            } else {
                String::new()
            }
        }
        None => String::new(),
    };
    Ok(js_trim(&raw).to_string())
}

/// JS `String.prototype.slice(start, end)` over UTF-16 code units (lossy for
/// lone surrogates, which cannot be represented in Rust UTF-8 strings).
pub fn js_slice_utf16(s: &str, start: usize, end: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    let len = units.len();
    let start = start.min(len);
    let end = end.min(len);
    if start >= end {
        return String::new();
    }
    String::from_utf16_lossy(&units[start..end])
}

/// JS number → JSON value (`JSON.stringify` numeric semantics).
pub fn js_number_value(x: f64) -> Value {
    if !x.is_finite() {
        return Value::Null;
    }
    if x == 0.0 {
        return Value::from(0);
    }
    if x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_992.0 {
        return Value::from(x as i64);
    }
    Value::from(x)
}

fn js_number_or_zero(v: Option<&Value>) -> Value {
    let n = js::js_number(v);
    if n.is_nan() || n == 0.0 {
        Value::from(0)
    } else {
        js_number_value(n)
    }
}

fn js_number_or_zero_f64(v: Option<&Value>) -> f64 {
    let n = js::js_number(v);
    if n.is_nan() || n == 0.0 {
        0.0
    } else {
        n
    }
}

fn value_key(v: Option<&Value>) -> String {
    match v {
        None => "\u{0}undefined".to_string(),
        Some(x) => serde_json::to_string(x).unwrap_or_default(),
    }
}

/// `normalizeTokenAddress(addr)` — pure validator (spec §6.1).
fn normalize_token_address_inner<T: JsInput + ?Sized>(
    addr: Option<&T>,
) -> Result<String, ServiceError> {
    let raw_for_string = match addr {
        Some(v) => {
            let jv = v.to_js_val();
            if js::truthy_js(&jv) {
                jv.js_to_string_checked().map_err(ServiceError::plain)?
            } else {
                String::new()
            }
        }
        None => String::new(),
    };
    let v = js_trim(&raw_for_string).to_lowercase();
    let valid = v.len() == 42
        && v.starts_with("0x")
        && v[2..].chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase());
    if !valid {
        return Err(ServiceError::with_status(
            400,
            format!(
                "tokenAddress 形状非法（须 0x + 40 位 hex）: {}",
                raw_string(addr)
            ),
        ));
    }
    Ok(v)
}

pub fn normalize_token_address(addr: Option<&Value>) -> Result<String, ServiceError> {
    normalize_token_address_inner(addr)
}

pub fn normalize_token_address_js(addr: Option<&JsVal>) -> Result<String, ServiceError> {
    normalize_token_address_inner(addr)
}

/// `validateCollectionInput({name, description=''})` — pure validator.
fn validate_collection_input_inner<T: JsInput + ?Sized>(
    name: Option<&T>,
    description: Option<&T>,
) -> Result<(String, String), ServiceError> {
    let name_str = match name.map(|v| v.to_js_val()) {
        Some(JsVal::String(s)) if !s.is_empty() => s,
        _ => {
            return Err(ServiceError::with_status(
                400,
                "name 必填（非空字符串）",
            ))
        }
    };
    let trimmed = js_trim(&name_str);
    if trimmed.is_empty() {
        return Err(ServiceError::with_status(
            400,
            "name 必填（非空字符串）",
        ));
    }
    if js::js_length(trimmed) > 120 {
        return Err(ServiceError::with_status(400, "name 过长（≤120 字符）"));
    }
    let desc = or_default_trimmed(description)?;
    Ok((trimmed.to_string(), desc))
}

pub fn validate_collection_input(
    name: Option<&Value>,
    description: Option<&Value>,
) -> Result<(String, String), ServiceError> {
    validate_collection_input_inner(name, description)
}

pub fn validate_collection_input_js(
    name: Option<&JsVal>,
    description: Option<&JsVal>,
) -> Result<(String, String), ServiceError> {
    validate_collection_input_inner(name, description)
}

/// `normalizeTag(tag)` — pure validator.
fn normalize_tag_inner<T: JsInput + ?Sized>(tag: Option<&T>) -> Result<String, ServiceError> {
    let raw = match tag.map(|v| v.to_js_val()) {
        Some(JsVal::String(s)) => s,
        _ => {
            return Err(ServiceError::with_status(400, "tag 必填（字符串）"));
        }
    };
    let v = js_trim(&raw);
    if v.is_empty() {
        return Err(ServiceError::with_status(
            400,
            "tag 必填（非空字符串）",
        ));
    }
    if js::js_length(v) > TAG_MAX_LEN {
        return Err(ServiceError::with_status(
            400,
            format!(
                "tag 过长（≤{} 字符）: {}…",
                TAG_MAX_LEN,
                js_slice_utf16(v, 0, 20)
            ),
        ));
    }
    if v.chars().any(|c| {
        let code = c as u32;
        code <= 0x1f || code == 0x7f
    }) {
        return Err(ServiceError::with_status(400, "tag 含控制字符（非法）"));
    }
    Ok(v.to_string())
}

pub fn normalize_tag(tag: Option<&Value>) -> Result<String, ServiceError> {
    normalize_tag_inner(tag)
}

pub fn normalize_tag_js(tag: Option<&JsVal>) -> Result<String, ServiceError> {
    normalize_tag_inner(tag)
}

/// `normalizeTags(tags)` — array or comma-separated string, order-preserving
/// dedupe; any invalid item rejects the whole input.
fn normalize_tags_inner<T: JsInput + ?Sized>(
    tags: Option<&T>,
) -> Result<Vec<String>, ServiceError> {
    let raw_items: Vec<JsVal> = match tags.map(|v| v.to_js_val()) {
        Some(JsVal::Array(items)) => items.as_ref().clone(),
        other => {
            let s = match other {
                Some(jv) if js::truthy_js(&jv) => {
                    jv.js_to_string_checked().map_err(ServiceError::plain)?
                }
                _ => String::new(),
            };
            if js_trim(&s).is_empty() {
                Vec::new()
            } else {
                s.split(',').map(|p| JsVal::String(p.to_string())).collect()
            }
        }
    };
    let mut out: Vec<String> = Vec::new();
    for item in raw_items {
        let v = normalize_tag_inner(Some(&item))?;
        if out.iter().any(|x| x == &v) {
            continue;
        }
        out.push(v);
    }
    Ok(out)
}

pub fn normalize_tags(tags: Option<&Value>) -> Result<Vec<String>, ServiceError> {
    normalize_tags_inner(tags)
}

pub fn normalize_tags_js(tags: Option<&JsVal>) -> Result<Vec<String>, ServiceError> {
    normalize_tags_inner(tags)
}

/// `buildTokenMetaSnapshot(createRow)` — pure frozen snapshot.
pub fn build_token_meta_snapshot(create_row: &Value) -> Value {
    let payload = match js::prop(Some(create_row), "payload") {
        Some(v) if js::truthy(v) => v.clone(),
        _ => Value::Object(Map::new()),
    };
    let block_time_iso = match js::prop(Some(create_row), "block_time") {
        Some(v) if js::truthy(v) => v.clone(),
        _ => Value::Null,
    };
    let id_prop = js::prop(Some(create_row), "id");
    let source_event_id = match id_prop {
        Some(Value::Null) | None => Value::Null,
        Some(v) => js_number_value(js::js_number(Some(v))),
    };
    let platform = match js::prop(Some(create_row), "platform") {
        Some(v) if js::truthy(v) => v.clone(),
        _ => Value::String("fourmeme".to_string()),
    };
    let mut map = Map::new();
    map.insert("payload".to_string(), payload);
    map.insert("blockTimeIso".to_string(), block_time_iso);
    map.insert("sourceEventId".to_string(), source_event_id);
    map.insert("platform".to_string(), platform);
    Value::Object(map)
}

fn ensure_sweep(state: &WebAppState) {
    state
        .case_collections
        .ensure_sweep(state.db.as_ref(), state.logger.as_ref());
}

fn clock_now_iso(state: &WebAppState) -> Result<String, ServiceError> {
    match iso_now(state.clock.as_ref()) {
        Ok(v) => Ok(v),
        Err(err) => Err(ServiceError::plain(err.message())),
    }
}

/// `list()` — collections ordered `created_at desc` + keyset-paged member
/// aggregation (1000/page; exact count reconcile; fail-loud guards).
pub fn list(state: &WebAppState) -> Result<Value, ServiceError> {
    ensure_sweep(state);
    let q = Query::select("case_collections", COLLECTION_COLUMNS).order("created_at", false);
    let resp = repo::exec(state.db.as_ref(), q)
        .map_err(|err| db_error("读取集合列表失败", &err))?;
    let cols = resp.rows;
    let mut toks: Vec<Value> = Vec::new();
    let mut cursor: Option<Value> = None;
    let mut total: Option<i64> = None;
    loop {
        let mut q = Query::select_count(
            "case_collection_tokens",
            "id, collection_id, sync_state, tick_count, event_count",
        )
        .order("id", true);
        if let Some(c) = cursor.as_ref().filter(|v| js::truthy(v)) {
            q = q.gt("id", c.clone());
        }
        let page = repo::exec(state.db.as_ref(), q.limit(LIST_PAGE_ROWS))
            .map_err(|err| db_error("读取集合成员失败", &err))?;
        if total.is_none() {
            total = page.count;
        }
        let data = page.rows;
        toks.extend(data.iter().cloned());
        if data.is_empty() || data.len() < LIST_PAGE_ROWS as usize {
            break;
        }
        cursor = data
            .last()
            .and_then(|row| js::prop(Some(row), "id").cloned());
    }
    if let Some(t) = total {
        if t > LIST_TOKENS_LIMIT {
            return Err(ServiceError::with_status(
                500,
                format!(
                    "集合成员行数 {} 超拉取上限 {}（数据形状异常，fail-loud）",
                    t, LIST_TOKENS_LIMIT
                ),
            ));
        }
        if (toks.len() as i64) < t {
            return Err(ServiceError::with_status(
                500,
                format!(
                    "集合成员聚合被截断：取回 {} 行 < count {}（翻页期间成员有变动，fail-loud 不出残缺汇总）",
                    toks.len(),
                    t
                ),
            ));
        }
    }
    struct Agg {
        token_count: i64,
        synced: i64,
        failed: i64,
        pending: i64,
        syncing: i64,
        tick_total: f64,
        event_total: f64,
    }
    let mut order: Vec<String> = Vec::new();
    let mut agg: HashMap<String, Agg> = HashMap::new();
    for t in &toks {
        let key = value_key(js::prop(Some(t), "collection_id"));
        if !agg.contains_key(&key) {
            order.push(key.clone());
            agg.insert(
                key.clone(),
                Agg {
                    token_count: 0,
                    synced: 0,
                    failed: 0,
                    pending: 0,
                    syncing: 0,
                    tick_total: 0.0,
                    event_total: 0.0,
                },
            );
        }
        if let Some(a) = agg.get_mut(&key) {
            a.token_count += 1;
            let st = js::prop(Some(t), "sync_state");
            match st {
                Some(Value::String(s)) if s == "synced" => a.synced += 1,
                Some(Value::String(s)) if s == "failed" => a.failed += 1,
                Some(Value::String(s)) if s == "syncing" => a.syncing += 1,
                _ => a.pending += 1,
            }
            a.tick_total += js_number_or_zero_f64(js::prop(Some(t), "tick_count"));
            a.event_total += js_number_or_zero_f64(js::prop(Some(t), "event_count"));
        }
    }
    let zero_agg = |map: &mut Map<String, Value>| {
        map.insert("tokenCount".to_string(), Value::from(0));
        map.insert("synced".to_string(), Value::from(0));
        map.insert("failed".to_string(), Value::from(0));
        map.insert("pending".to_string(), Value::from(0));
        map.insert("syncing".to_string(), Value::from(0));
        map.insert("tickTotal".to_string(), Value::from(0));
        map.insert("eventTotal".to_string(), Value::from(0));
    };
    let mut out: Vec<Value> = Vec::new();
    for row in cols {
        let mut map = match row {
            Value::Object(m) => m,
            other => {
                let mut m = Map::new();
                m.insert(String::new(), other);
                m
            }
        };
        match agg.get(&value_key(js::prop(Some(&Value::Object(map.clone())), "id"))) {
            Some(a) => {
                map.insert("tokenCount".to_string(), Value::from(a.token_count));
                map.insert("synced".to_string(), Value::from(a.synced));
                map.insert("failed".to_string(), Value::from(a.failed));
                map.insert("pending".to_string(), Value::from(a.pending));
                map.insert("syncing".to_string(), Value::from(a.syncing));
                map.insert(
                    "tickTotal".to_string(),
                    js_number_value(a.tick_total),
                );
                map.insert(
                    "eventTotal".to_string(),
                    js_number_value(a.event_total),
                );
            }
            None => zero_agg(&mut map),
        }
        out.push(Value::Object(map));
    }
    Ok(Value::Array(out))
}

/// `create({name, description})`.
fn create_inner<T: JsInput + ?Sized>(
    state: &WebAppState,
    name: Option<&T>,
    description: Option<&T>,
) -> Result<Value, ServiceError> {
    let (name_trimmed, desc) = validate_collection_input_inner(name, description)?;
    let body = super::obj_req(vec![
        ("name", Value::String(name_trimmed.clone())),
        ("description", Value::String(desc)),
    ]);
    let q = Query::insert("case_collections", body)
        .select_after(COLLECTION_COLUMNS)
        .single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(mut resp) => Ok(resp.rows.pop().unwrap_or(Value::Null)),
        Err(err) => {
            if err.code.as_deref() == Some("23505") {
                return Err(ServiceError::with_status(
                    409,
                    format!("集合名已存在: {}", name_trimmed),
                ));
            }
            Err(db_error("创建集合失败", &err))
        }
    }
}

pub fn create(
    state: &WebAppState,
    name: Option<&Value>,
    description: Option<&Value>,
) -> Result<Value, ServiceError> {
    create_inner(state, name, description)
}

pub fn create_js(
    state: &WebAppState,
    name: Option<&JsVal>,
    description: Option<&JsVal>,
) -> Result<Value, ServiceError> {
    create_inner(state, name, description)
}

/// `update(id, {name, description})` (23505 → 409; PGRST116 → 500 quirk).
fn update_inner<T: JsInput + ?Sized>(
    state: &WebAppState,
    id: &str,
    name: Option<&T>,
    description: Option<&T>,
) -> Result<Value, ServiceError> {
    let (name_trimmed, desc) = validate_collection_input_inner(name, description)?;
    let now = clock_now_iso(state)?;
    let body = super::obj_req(vec![
        ("name", Value::String(name_trimmed.clone())),
        ("description", Value::String(desc)),
        ("updated_at", Value::String(now)),
    ]);
    let q = Query::update("case_collections", body)
        .eq_str("id", id)
        .select_after(COLLECTION_COLUMNS)
        .single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(mut resp) => {
            let data = resp.rows.pop();
            match data {
                Some(v) if js::truthy(&v) => Ok(v),
                _ => Err(ServiceError::with_status(
                    404,
                    format!("集合不存在: {}", id),
                )),
            }
        }
        Err(err) => {
            if err.code.as_deref() == Some("23505") {
                return Err(ServiceError::with_status(
                    409,
                    format!("集合名已存在: {}", name_trimmed),
                ));
            }
            Err(db_error("更新集合失败", &err))
        }
    }
}

pub fn update(
    state: &WebAppState,
    id: &str,
    name: Option<&Value>,
    description: Option<&Value>,
) -> Result<Value, ServiceError> {
    update_inner(state, id, name, description)
}

pub fn update_js(
    state: &WebAppState,
    id: &str,
    name: Option<&JsVal>,
    description: Option<&JsVal>,
) -> Result<Value, ServiceError> {
    update_inner(state, id, name, description)
}

/// `remove(id)` — reports pre-delete scale; DB FK cascades member/ticks/events.
pub fn remove(state: &WebAppState, id: &str) -> Result<Value, ServiceError> {
    ensure_sweep(state);
    let q = Query::select("case_collection_tokens", "tick_count, event_count")
        .eq_str("collection_id", id);
    let toks = repo::exec(state.db.as_ref(), q)
        .map_err(|err| db_error("查询集合规模失败", &err))?
        .rows;
    let mut ticks = 0.0;
    let mut events = 0.0;
    for t in &toks {
        ticks += js_number_or_zero_f64(js::prop(Some(t), "tick_count"));
        events += js_number_or_zero_f64(js::prop(Some(t), "event_count"));
    }
    let removed = super::obj_req(vec![
        ("tokens", Value::from(toks.len() as i64)),
        ("ticks", js_number_value(ticks)),
        ("events", js_number_value(events)),
    ]);
    let del_q = Query::delete("case_collections").eq_str("id", id);
    repo::exec(state.db.as_ref(), del_q)
        .map_err(|err| db_error("删除集合失败", &err))?;
    Ok(super::obj_req(vec![
        ("id", Value::String(id.to_string())),
        ("removed", removed),
    ]))
}

/// `getDetail(id)` — collection row + ordered members (shared with W2 backtest
/// creation case channel). Query filter carries the JSON-boundary value (wire
/// semantics: non-finite → null, ordinary objects preserved), while the error
/// template `集合不存在: ${id}` uses checked ToString (JS ToPrimitive TypeError
/// propagates after the select).
pub fn get_detail_js(state: &WebAppState, id: &JsVal) -> Result<Value, ServiceError> {
    ensure_sweep(state);
    let id_value = js::jsval_to_value(id).unwrap_or(Value::Null);
    let col_q = Query::select("case_collections", COLLECTION_COLUMNS)
        .eq("id", id_value.clone())
        .single();
    let mut col = match repo::exec(state.db.as_ref(), col_q) {
        Ok(mut resp) => match resp.rows.pop() {
            Some(row) if js::truthy(&row) => row,
            _ => {
                let id_text = id.js_to_string_checked().map_err(ServiceError::plain)?;
                return Err(ServiceError::with_status(
                    404,
                    format!("集合不存在: {}", id_text),
                ));
            }
        },
        Err(_) => {
            let id_text = id.js_to_string_checked().map_err(ServiceError::plain)?;
            return Err(ServiceError::with_status(
                404,
                format!("集合不存在: {}", id_text),
            ));
        }
    };
    let tok_q = Query::select("case_collection_tokens", MEMBER_COLUMNS)
        .eq("collection_id", id_value)
        .order("added_at", true)
        .limit(LIST_TOKENS_LIMIT);
    let tokens = repo::exec(state.db.as_ref(), tok_q)
        .map_err(|err| db_error("读取集合成员失败", &err))?
        .rows;
    if let Some(map) = col.as_object_mut() {
        map.insert("tokens".to_string(), Value::Array(tokens));
    }
    Ok(col)
}

pub fn get_detail(state: &WebAppState, id: &Value) -> Result<Value, ServiceError> {
    let id_js = JsVal::from_json_value(id);
    get_detail_js(state, &id_js)
}

/// W2 compatibility wrapper (`w2::experiments` case channel): returns the
/// error message string, matching the old subset module signatures.
pub fn get_detail_compat(state: &WebAppState, id: &Value) -> Result<Value, String> {
    get_detail(state, id).map_err(|err| err.message)
}

/// W2 JsVal entry: preserves JS ToString TypeError propagation and JSON wire
/// value semantics for `caseCollectionId`.
pub fn get_detail_compat_js(state: &WebAppState, id: &JsVal) -> Result<Value, String> {
    get_detail_js(state, id).map_err(|err| err.message)
}

/// `addToken(collectionId, {tokenAddress, note='', tags=[]})`.
fn add_token_inner<T: JsInput + ?Sized>(
    state: &WebAppState,
    collection_id: &Value,
    token_address: Option<&T>,
    note: Option<&T>,
    tags: Option<&T>,
) -> Result<Value, ServiceError> {
    ensure_sweep(state);
    let addr = normalize_token_address_inner(token_address)?;
    let tag_list = normalize_tags_inner(tags)?;
    // collection existence (errors ignored → 404, baseline quirk)
    let col_q = Query::select("case_collections", "id, name")
        .eq("id", collection_id.clone())
        .single();
    let col_ok = match repo::exec(state.db.as_ref(), col_q) {
        Ok(mut resp) => match resp.rows.pop() {
            Some(row) if js::truthy(&row) => true,
            _ => false,
        },
        Err(_) => false,
    };
    if !col_ok {
        return Err(ServiceError::with_status(
            404,
            format!("集合不存在: {}", js::to_string_js(collection_id)),
        ));
    }
    // token_create event rows: unordered limit + count reconcile
    let ev_q = Query::select_count("wss_events", "id, token_address, platform, payload, block_time")
        .eq_str("kind", "token_create")
        .eq_str("token_address", &addr)
        .limit(SYNC_EVENT_LIMIT);
    let ev_resp = repo::exec(state.db.as_ref(), ev_q)
        .map_err(|err| db_error("查询 token_create 失败", &err))?;
    if let Some(count) = ev_resp.count {
        if count > SYNC_EVENT_LIMIT {
            return Err(ServiceError::with_status(
                500,
                format!(
                    "token_create 事件行 {} 超上限（数据形状异常，宁拒不漏）: {}",
                    count, addr
                ),
            ));
        }
    }
    let rows = ev_resp.rows;
    if rows.is_empty() {
        return Err(ServiceError::with_status(
            400,
            format!(
                "wss_events 无该代币 token_create 事件（地址错误或采集未覆盖）——宁拒不漏，不走 experiment_tokens 兜底: {}",
                addr
            ),
        ));
    }
    let mut chosen = rows[0].clone();
    let mut chosen_ms = js::date_get_time(js::prop(Some(&chosen), "block_time"));
    for row in &rows {
        let ms = js::date_get_time(js::prop(Some(row), "block_time"));
        if ms < chosen_ms {
            chosen = row.clone();
            chosen_ms = ms;
        }
    }
    let platform_matches = match js::prop(Some(&chosen), "platform") {
        Some(Value::String(s)) => CASE_PLATFORMS.contains(&s.as_str()),
        _ => false,
    };
    if !platform_matches {
        return Err(ServiceError::with_status(
            500,
            format!(
                "token_create 行 platform 异常: {}（{}）",
                raw_string(js::prop(Some(&chosen), "platform")),
                addr
            ),
        ));
    }
    // Tags first (idempotent upsert; independent from member insert outcome).
    if !tag_list.is_empty() {
        let tag_rows: Vec<Value> = tag_list
            .iter()
            .map(|tag| {
                super::obj_req(vec![
                    ("token_address", Value::String(addr.clone())),
                    ("tag", Value::String(tag.clone())),
                ])
            })
            .collect();
        let up_q = Query::upsert_conflict(
            "case_token_tags",
            Value::Array(tag_rows),
            "token_address,tag",
            true,
        );
        repo::exec(state.db.as_ref(), up_q)
            .map_err(|err| db_error("写入标签失败", &err))?;
    }
    // Duplicate member check (maybeSingle error ignored)
    let dup_q = Query::select("case_collection_tokens", "id")
        .eq("collection_id", collection_id.clone())
        .eq_str("token_address", &addr)
        .maybe_single();
    let dup = match repo::exec(state.db.as_ref(), dup_q) {
        Ok(mut resp) => match resp.rows.pop() {
            Some(row) if js::truthy(&row) => true,
            _ => false,
        },
        Err(_) => false,
    };
    if dup {
        return Err(ServiceError::with_status(
            409,
            format!("该代币已在本集合中: {}", addr),
        ));
    }
    let note_trimmed = or_default_trimmed(note)?;
    let insert_body = super::obj_req(vec![
        ("collection_id", collection_id.clone()),
        ("token_address", Value::String(addr.clone())),
        (
            "platform",
            js::prop(Some(&chosen), "platform")
                .cloned()
                .unwrap_or(Value::Null),
        ),
        ("note", Value::String(note_trimmed)),
        ("token_meta", build_token_meta_snapshot(&chosen)),
    ]);
    let ins_q = Query::insert("case_collection_tokens", insert_body)
        .select_after(MEMBER_COLUMNS)
        .single();
    let token = match repo::exec(state.db.as_ref(), ins_q) {
        Ok(mut resp) => resp.rows.pop().unwrap_or(Value::Null),
        Err(err) => return Err(db_error("添加代币失败", &err)),
    };
    // Auto background copy (fire-and-forget queue entry).
    let _ = sync::enqueue_one(
        &state.case_collections,
        collection_id.clone(),
        Value::String(addr),
    );
    Ok(token)
}

pub fn add_token(
    state: &WebAppState,
    collection_id: &Value,
    token_address: Option<&Value>,
    note: Option<&Value>,
    tags: Option<&Value>,
) -> Result<Value, ServiceError> {
    add_token_inner(state, collection_id, token_address, note, tags)
}

pub fn add_token_js(
    state: &WebAppState,
    collection_id: &Value,
    token_address: Option<&JsVal>,
    note: Option<&JsVal>,
    tags: Option<&JsVal>,
) -> Result<Value, ServiceError> {
    add_token_inner(state, collection_id, token_address, note, tags)
}

/// `updateTokenNote(id, addr, {note})` — DB error / no row both map to 404.
fn update_token_note_inner<T: JsInput + ?Sized>(
    state: &WebAppState,
    collection_id: &Value,
    token_address: Option<&T>,
    note: Option<&T>,
) -> Result<Value, ServiceError> {
    let addr = normalize_token_address_inner(token_address)?;
    let note_trimmed = or_default_trimmed(note)?;
    let body = super::obj_req(vec![("note", Value::String(note_trimmed))]);
    let q = Query::update("case_collection_tokens", body)
        .eq("collection_id", collection_id.clone())
        .eq_str("token_address", &addr)
        .select_after("id, token_address, platform, note, sync_state, tick_count")
        .single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(mut resp) => match resp.rows.pop() {
            Some(row) if js::truthy(&row) => Ok(row),
            _ => Err(ServiceError::with_status(
                404,
                format!("成员不存在: {}", addr),
            )),
        },
        Err(_) => Err(ServiceError::with_status(
            404,
            format!("成员不存在: {}", addr),
        )),
    }
}

pub fn update_token_note(
    state: &WebAppState,
    collection_id: &Value,
    token_address: Option<&Value>,
    note: Option<&Value>,
) -> Result<Value, ServiceError> {
    update_token_note_inner(state, collection_id, token_address, note)
}

pub fn update_token_note_js(
    state: &WebAppState,
    collection_id: &Value,
    token_address: Option<&JsVal>,
    note: Option<&JsVal>,
) -> Result<Value, ServiceError> {
    update_token_note_inner(state, collection_id, token_address, note)
}

/// `removeToken(id, addr)` — reports removed scale; FK cascades copies.
pub fn remove_token(
    state: &WebAppState,
    collection_id: &Value,
    token_address: Option<&Value>,
) -> Result<Value, ServiceError> {
    ensure_sweep(state);
    let addr = normalize_token_address(token_address)?;
    let row_q = Query::select("case_collection_tokens", "tick_count, event_count")
        .eq("collection_id", collection_id.clone())
        .eq_str("token_address", &addr)
        .maybe_single();
    let row = match repo::exec(state.db.as_ref(), row_q) {
        Ok(mut resp) => match resp.rows.pop() {
            Some(r) if js::truthy(&r) => Some(r),
            _ => None,
        },
        Err(_) => None,
    };
    let row = match row {
        Some(r) => r,
        None => {
            return Err(ServiceError::with_status(
                404,
                format!("成员不存在: {}", addr),
            ))
        }
    };
    let del_q = Query::delete("case_collection_tokens")
        .eq("collection_id", collection_id.clone())
        .eq_str("token_address", &addr);
    repo::exec(state.db.as_ref(), del_q)
        .map_err(|err| db_error("移除代币失败", &err))?;
    let removed = super::obj_req(vec![
        (
            "ticks",
            js_number_or_zero(js::prop(Some(&row), "tick_count")),
        ),
        (
            "events",
            js_number_or_zero(js::prop(Some(&row), "event_count")),
        ),
    ]);
    Ok(super::obj_req(vec![
        ("collectionId", collection_id.clone()),
        ("tokenAddress", Value::String(addr)),
        ("removed", removed),
    ]))
}

/// `_fetchTagRowsByAddresses(addresses)` — 50/address batch `.in` + guard.
fn fetch_tag_rows_by_addresses(
    state: &WebAppState,
    addresses: &[Value],
) -> Result<Vec<Value>, ServiceError> {
    let mut rows: Vec<Value> = Vec::new();
    let mut i = 0usize;
    while i < addresses.len() {
        let end = (i + TAG_ADDR_BATCH).min(addresses.len());
        let batch = addresses[i..end].to_vec();
        let q = Query::select_count("case_token_tags", "token_address, tag")
            .in_list("token_address", batch)
            .limit(LIST_TOKENS_LIMIT);
        let resp = repo::exec(state.db.as_ref(), q)
            .map_err(|err| db_error("读取标签失败", &err))?;
        if let Some(count) = resp.count {
            if count > LIST_TOKENS_LIMIT {
                return Err(ServiceError::with_status(
                    500,
                    format!(
                        "标签行数 {} 超拉取上限 {}（数据形状异常，fail-loud）",
                        count, LIST_TOKENS_LIMIT
                    ),
                ));
            }
        }
        rows.extend(resp.rows);
        i = end;
    }
    Ok(rows)
}

/// `getTagsForToken(addr)` — `created_at asc` tag strings.
pub fn get_tags_for_token(
    state: &WebAppState,
    token_address: Option<&Value>,
) -> Result<Vec<Value>, ServiceError> {
    let addr = normalize_token_address(token_address)?;
    let q = Query::select("case_token_tags", "token_address, tag, created_at")
        .eq_str("token_address", &addr)
        .order("created_at", true)
        .limit(LIST_TOKENS_LIMIT);
    let rows = repo::exec(state.db.as_ref(), q)
        .map_err(|err| db_error("读取代币标签失败", &err))?
        .rows;
    Ok(rows
        .iter()
        .map(|r| js::prop(Some(r), "tag").cloned().unwrap_or(Value::Null))
        .collect())
}

/// `addTokenTag(addr, {tag})` — idempotent upsert, returns latest tags.
fn add_token_tag_inner<T: JsInput + ?Sized>(
    state: &WebAppState,
    token_address: Option<&T>,
    tag: Option<&T>,
) -> Result<Value, ServiceError> {
    let addr = normalize_token_address_inner(token_address)?;
    let v = normalize_tag_inner(tag)?;
    let body = super::obj_req(vec![
        ("token_address", Value::String(addr.clone())),
        ("tag", Value::String(v)),
    ]);
    let q = Query::upsert_conflict("case_token_tags", body, "token_address,tag", true);
    repo::exec(state.db.as_ref(), q)
        .map_err(|err| db_error("添加标签失败", &err))?;
    let tags = get_tags_for_token(state, Some(&Value::String(addr.clone())))?;
    Ok(super::obj_req(vec![
        ("tokenAddress", Value::String(addr)),
        ("tags", Value::Array(tags)),
    ]))
}

pub fn add_token_tag(
    state: &WebAppState,
    token_address: Option<&Value>,
    tag: Option<&Value>,
) -> Result<Value, ServiceError> {
    add_token_tag_inner(state, token_address, tag)
}

pub fn add_token_tag_js(
    state: &WebAppState,
    token_address: Option<&JsVal>,
    tag: Option<&JsVal>,
) -> Result<Value, ServiceError> {
    add_token_tag_inner(state, token_address, tag)
}

/// `removeTokenTag(addr, tag)` — absent tag → 404 fail-loud.
pub fn remove_token_tag(
    state: &WebAppState,
    token_address: Option<&Value>,
    tag: Option<&Value>,
) -> Result<Value, ServiceError> {
    let addr = normalize_token_address(token_address)?;
    let v = normalize_tag(tag)?;
    let hit_q = Query::select("case_token_tags", "tag")
        .eq_str("token_address", &addr)
        .eq_str("tag", &v)
        .maybe_single();
    let hit = match repo::exec(state.db.as_ref(), hit_q) {
        Ok(mut resp) => match resp.rows.pop() {
            Some(r) if js::truthy(&r) => true,
            _ => false,
        },
        Err(_) => false,
    };
    if !hit {
        return Err(ServiceError::with_status(
            404,
            format!("标签不存在: {} / {}", addr, v),
        ));
    }
    let del_q = Query::delete("case_token_tags")
        .eq_str("token_address", &addr)
        .eq_str("tag", &v);
    repo::exec(state.db.as_ref(), del_q)
        .map_err(|err| db_error("移除标签失败", &err))?;
    let tags = get_tags_for_token(state, Some(&Value::String(addr.clone())))?;
    Ok(super::obj_req(vec![
        ("tokenAddress", Value::String(addr)),
        ("tags", Value::Array(tags)),
    ]))
}

/// DIV-M6-010 (Lead 2026-12-25 accepted): JS uses `tag.localeCompare`, which
/// depends on runtime default locale/ICU; Rust uses deterministic UTF-16
/// code-unit order (`js::string_cmp_js`; precedent DIV-M1-T3-001). Mixed
/// case/CJK/emoji tie ordering is locked by `w4_unit` tests.
fn locale_compare_tags(a: &Value, b: &Value) -> std::cmp::Ordering {
    js::string_cmp_js(&js::to_string_js(a), &js::to_string_js(b))
}

/// `listTags()` — global `[{tag, tokenCount}]` sorted count desc, tag asc.
pub fn list_tags(state: &WebAppState) -> Result<Value, ServiceError> {
    let q = Query::select_count("case_token_tags", "tag, token_address").limit(LIST_TOKENS_LIMIT);
    let resp = repo::exec(state.db.as_ref(), q)
        .map_err(|err| db_error("读取标签聚合失败", &err))?;
    if let Some(count) = resp.count {
        if count > LIST_TOKENS_LIMIT {
            return Err(ServiceError::with_status(
                500,
                format!(
                    "标签行数 {} 超拉取上限 {}（数据形状异常，fail-loud）",
                    count, LIST_TOKENS_LIMIT
                ),
            ));
        }
    }
    let mut order: Vec<String> = Vec::new();
    let mut entries: HashMap<String, (Value, Vec<String>)> = HashMap::new();
    for row in &resp.rows {
        let tag = js::prop(Some(row), "tag").cloned().unwrap_or(Value::Null);
        let key = value_key(Some(&tag));
        let addr_key = value_key(js::prop(Some(row), "token_address"));
        if !entries.contains_key(&key) {
            order.push(key.clone());
            entries.insert(key.clone(), (tag, Vec::new()));
        }
        if let Some((_, addrs)) = entries.get_mut(&key) {
            if !addrs.contains(&addr_key) {
                addrs.push(addr_key);
            }
        }
    }
    let mut items: Vec<(Value, i64)> = order
        .iter()
        .filter_map(|k| entries.get(k).map(|(tag, addrs)| (tag.clone(), addrs.len() as i64)))
        .collect();
    items.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| locale_compare_tags(&a.0, &b.0))
    });
    Ok(Value::Array(
        items
            .into_iter()
            .map(|(tag, count)| {
                super::obj_req(vec![
                    ("tag", tag),
                    ("tokenCount", Value::from(count)),
                ])
            })
            .collect(),
    ))
}

/// `findTokensByTag(tag)` — tagged tokens + collection memberships.
pub fn find_tokens_by_tag(state: &WebAppState, tag: Option<&Value>) -> Result<Value, ServiceError> {
    let v = normalize_tag(tag)?;
    let q = Query::select_count("case_token_tags", "token_address, tag, created_at")
        .eq_str("tag", &v)
        .order("created_at", true)
        .limit(LIST_TOKENS_LIMIT);
    let resp = repo::exec(state.db.as_ref(), q)
        .map_err(|err| db_error("按标签查询失败", &err))?;
    if let Some(count) = resp.count {
        if count > LIST_TOKENS_LIMIT {
            return Err(ServiceError::with_status(
                500,
                format!(
                    "标签命中行数 {} 超拉取上限 {}（数据形状异常，fail-loud）",
                    count, LIST_TOKENS_LIMIT
                ),
            ));
        }
    }
    let tag_rows = resp.rows;
    let mut addresses: Vec<Value> = Vec::new();
    let mut seen_addr: Vec<String> = Vec::new();
    for r in &tag_rows {
        let addr = js::prop(Some(r), "token_address").cloned().unwrap_or(Value::Null);
        let key = value_key(Some(&addr));
        if !seen_addr.contains(&key) {
            seen_addr.push(key);
            addresses.push(addr);
        }
    }
    struct MemberEntry {
        collection_id: Option<Value>,
        collection_name: Value,
        sync_state: Option<Value>,
        note: Option<Value>,
    }
    let mut membership_order: Vec<String> = Vec::new();
    let mut memberships: HashMap<String, Vec<MemberEntry>> = HashMap::new();
    let mut i = 0usize;
    while i < addresses.len() {
        let end = (i + TAG_ADDR_BATCH).min(addresses.len());
        let batch = addresses[i..end].to_vec();
        let q = Query::select(
            "case_collection_tokens",
            "token_address, collection_id, sync_state, note",
        )
        .in_list("token_address", batch)
        .limit(LIST_TOKENS_LIMIT);
        let mems = repo::exec(state.db.as_ref(), q)
            .map_err(|err| db_error("查询成员归属失败", &err))?
            .rows;
        for m in &mems {
            let addr_val = js::prop(Some(m), "token_address").cloned().unwrap_or(Value::Null);
            let key = value_key(Some(&addr_val));
            if !memberships.contains_key(&key) {
                membership_order.push(key.clone());
                memberships.insert(key.clone(), Vec::new());
            }
            if let Some(list) = memberships.get_mut(&key) {
                list.push(MemberEntry {
                    collection_id: js::prop(Some(m), "collection_id").cloned(),
                    collection_name: Value::Null,
                    sync_state: js::prop(Some(m), "sync_state").cloned(),
                    note: js::prop(Some(m), "note").cloned(),
                });
            }
        }
        i = end;
    }
    let mut col_ids: Vec<Value> = Vec::new();
    let mut seen_col: Vec<String> = Vec::new();
    for key in &membership_order {
        if let Some(list) = memberships.get(key) {
            for m in list {
                if let Some(cid) = &m.collection_id {
                    let ck = value_key(Some(cid));
                    if !seen_col.contains(&ck) {
                        seen_col.push(ck);
                        col_ids.push(cid.clone());
                    }
                }
            }
        }
    }
    if !col_ids.is_empty() {
        let q = Query::select("case_collections", "id, name")
            .in_list("id", col_ids)
            .limit(LIST_TOKENS_LIMIT);
        let cols = repo::exec(state.db.as_ref(), q)
            .map_err(|err| db_error("查询集合名失败", &err))?
            .rows;
        let mut name_of: HashMap<String, Value> = HashMap::new();
        for c in &cols {
            if let Some(idv) = js::prop(Some(c), "id") {
                let name = js::prop(Some(c), "name").cloned().unwrap_or(Value::Null);
                name_of.insert(value_key(Some(idv)), name);
            }
        }
        for key in &membership_order {
            if let Some(list) = memberships.get_mut(key) {
                for m in list {
                    let found = m
                        .collection_id
                        .as_ref()
                        .and_then(|cid| name_of.get(&value_key(Some(cid))))
                        .cloned();
                    let val = match found {
                        Some(v) if js::truthy(&v) => v,
                        _ => Value::Null,
                    };
                    m.collection_name = val;
                }
            }
        }
    }
    let mut tokens: Vec<Value> = Vec::new();
    for r in &tag_rows {
        let addr = js::prop(Some(r), "token_address").cloned();
        let key = value_key(addr.as_ref());
        let mut map = Map::new();
        if let Some(a) = addr {
            map.insert("tokenAddress".to_string(), a);
        }
        if let Some(t) = js::prop(Some(r), "created_at").cloned() {
            map.insert("taggedAt".to_string(), t);
        }
        let cols: Vec<Value> = match memberships.get(&key) {
            Some(list) => list
                .iter()
                .map(|m| {
                    let mut obj = Map::new();
                    if let Some(cid) = &m.collection_id {
                        obj.insert("collectionId".to_string(), cid.clone());
                    }
                    obj.insert("collectionName".to_string(), m.collection_name.clone());
                    if let Some(ss) = &m.sync_state {
                        obj.insert("syncState".to_string(), ss.clone());
                    }
                    if let Some(n) = &m.note {
                        obj.insert("note".to_string(), n.clone());
                    }
                    Value::Object(obj)
                })
                .collect(),
            None => Vec::new(),
        };
        map.insert("collections".to_string(), Value::Array(cols));
        tokens.push(Value::Object(map));
    }
    Ok(super::obj_req(vec![
        ("tag", Value::String(v)),
        ("tokens", Value::Array(tokens)),
    ]))
}

/// `getCollectionTags(collectionId)` — `{tags, tokenTags}` for detail page.
pub fn get_collection_tags(
    state: &WebAppState,
    collection_id: &Value,
) -> Result<Value, ServiceError> {
    ensure_sweep(state);
    let q = Query::select("case_collection_tokens", "token_address")
        .eq("collection_id", collection_id.clone())
        .limit(LIST_TOKENS_LIMIT);
    let toks = repo::exec(state.db.as_ref(), q)
        .map_err(|err| db_error("读取集合成员失败", &err))?
        .rows;
    let addresses: Vec<Value> = toks
        .iter()
        .map(|t| js::prop(Some(t), "token_address").cloned().unwrap_or(Value::Null))
        .collect();
    let rows = fetch_tag_rows_by_addresses(state, &addresses)?;
    let mut token_tags_order: Vec<String> = Vec::new();
    let mut token_tags: HashMap<String, Vec<Value>> = HashMap::new();
    let mut count_order: Vec<String> = Vec::new();
    let mut count_of: HashMap<String, (Value, i64)> = HashMap::new();
    for r in &rows {
        let addr_val = js::prop(Some(r), "token_address").cloned().unwrap_or(Value::Null);
        let key = raw_string(Some(&addr_val));
        if !token_tags.contains_key(&key) {
            token_tags_order.push(key.clone());
            token_tags.insert(key.clone(), Vec::new());
        }
        let tag_val = js::prop(Some(r), "tag").cloned().unwrap_or(Value::Null);
        if let Some(list) = token_tags.get_mut(&key) {
            list.push(tag_val.clone());
        }
        let tkey = value_key(Some(&tag_val));
        if !count_of.contains_key(&tkey) {
            count_order.push(tkey.clone());
            count_of.insert(tkey.clone(), (tag_val, 0));
        }
        if let Some((_, c)) = count_of.get_mut(&tkey) {
            *c += 1;
        }
    }
    let mut tags: Vec<(Value, i64)> = count_order
        .iter()
        .filter_map(|k| count_of.get(k).map(|(t, c)| (t.clone(), *c)))
        .collect();
    tags.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| locale_compare_tags(&a.0, &b.0))
    });
    let tags_json: Vec<Value> = tags
        .into_iter()
        .map(|(tag, count)| {
            super::obj_req(vec![("tag", tag), ("count", Value::from(count))])
        })
        .collect();
    let mut tt_map = Map::new();
    for key in token_tags_order {
        if let Some(list) = token_tags.get(&key) {
            tt_map.insert(key, Value::Array(list.clone()));
        }
    }
    Ok(super::obj_req(vec![
        ("tags", Value::Array(tags_json)),
        ("tokenTags", Value::Object(tt_map)),
    ]))
}

/// `enqueueSync(collectionId, tokenAddress)` — synchronous enqueue result.
pub fn enqueue_sync(state: &WebAppState, collection_id: Value, token_address: Value) -> EnqueueResult {
    sync::enqueue_one(&state.case_collections, collection_id, token_address)
}

/// Test/helper surface: enqueue a batch synchronously (mirrors a JS loop of
/// `enqueueSync` calls) returning results + `_running` snapshot.
pub fn enqueue_sync_many(
    state: &WebAppState,
    items: &[(Value, Value)],
) -> (Vec<EnqueueResult>, Vec<String>) {
    sync::enqueue_batch(&state.case_collections, items)
}

/// `enqueueSyncAll(id)` — enqueue pending/failed members (atomic loop).
pub fn enqueue_sync_all(state: &WebAppState, collection_id: &Value) -> Result<Value, ServiceError> {
    ensure_sweep(state);
    let q = Query::select("case_collection_tokens", "token_address, sync_state")
        .eq("collection_id", collection_id.clone())
        .in_strs("sync_state", &["pending", "failed"]);
    let toks = repo::exec(state.db.as_ref(), q)
        .map_err(|err| db_error("读取待同步成员失败", &err))?
        .rows;
    let items: Vec<(Value, Value)> = toks
        .iter()
        .map(|t| {
            (
                collection_id.clone(),
                js::prop(Some(t), "token_address")
                    .cloned()
                    .unwrap_or(Value::Null),
            )
        })
        .collect();
    let (results, _) = sync::enqueue_batch(&state.case_collections, &items);
    let queued = results.iter().filter(|r| r.queued).count() as i64;
    Ok(super::obj_req(vec![
        ("queued", Value::from(queued)),
        ("total", Value::from(toks.len() as i64)),
    ]))
}

/// `syncStatus(id)` — DB truth + in-memory running set.
pub fn sync_status(state: &WebAppState, collection_id: &Value) -> Result<Value, ServiceError> {
    ensure_sweep(state);
    let q = Query::select(
        "case_collection_tokens",
        "token_address, sync_state, sync_error, tick_count, event_count, tick_watermark_id, event_watermark_id, last_synced_at",
    )
    .eq("collection_id", collection_id.clone())
    .order("added_at", true)
    .limit(LIST_TOKENS_LIMIT);
    let toks = repo::exec(state.db.as_ref(), q)
        .map_err(|err| db_error("读取同步状态失败", &err))?
        .rows;
    let mut summary = Map::new();
    for key in ["total", "synced", "failed", "pending", "syncing"] {
        summary.insert(key.to_string(), Value::from(0));
    }
    let mut tokens: Vec<Value> = Vec::new();
    for t in &toks {
        // summary.total += 1
        let total_now = js::js_number(summary.get("total"));
        let total_new = if total_now.is_nan() { 1.0 } else { total_now + 1.0 };
        summary.insert("total".to_string(), js_number_value(total_new));
        let state_key = raw_string(js::prop(Some(t), "sync_state"));
        let prev = js::js_number(summary.get(&state_key));
        let next = if prev.is_nan() { 1.0 } else { prev + 1.0 };
        summary.insert(state_key, js_number_value(next));
        let mut map = Map::new();
        if let Some(v) = js::prop(Some(t), "token_address") {
            map.insert("tokenAddress".to_string(), v.clone());
        }
        if let Some(v) = js::prop(Some(t), "sync_state") {
            map.insert("syncState".to_string(), v.clone());
        }
        if let Some(v) = js::prop(Some(t), "sync_error") {
            map.insert("syncError".to_string(), v.clone());
        }
        map.insert(
            "tickCount".to_string(),
            js_number_or_zero(js::prop(Some(t), "tick_count")),
        );
        map.insert(
            "eventCount".to_string(),
            js_number_or_zero(js::prop(Some(t), "event_count")),
        );
        map.insert(
            "tickWatermarkId".to_string(),
            js_number_or_zero(js::prop(Some(t), "tick_watermark_id")),
        );
        map.insert(
            "eventWatermarkId".to_string(),
            js_number_or_zero(js::prop(Some(t), "event_watermark_id")),
        );
        if let Some(v) = js::prop(Some(t), "last_synced_at") {
            map.insert("lastSyncedAt".to_string(), v.clone());
        }
        let token_key = js::to_string_opt(js::prop(Some(t), "token_address"));
        let running_key = format!("{}::{}", js::to_string_js(collection_id), token_key);
        map.insert(
            "running".to_string(),
            Value::Bool(state.case_collections.is_running(&running_key)),
        );
        tokens.push(Value::Object(map));
    }
    Ok(super::obj_req(vec![
        ("summary", Value::Object(summary)),
        ("tokens", Value::Array(tokens)),
    ]))
}

/// `listDerivedExperiments(id)` — experiments whose
/// `config.backtest.caseCollectionId === id`, ordered newest first.
pub fn list_derived_experiments(
    state: &WebAppState,
    collection_id: &Value,
) -> Result<Value, ServiceError> {
    let q = Query::select(
        "experiments",
        "id, experiment_name, status, trading_mode, created_at",
    )
    .eq("config->backtest->>caseCollectionId", collection_id.clone())
    .order("created_at", false)
    .limit(200);
    let rows = repo::exec(state.db.as_ref(), q)
        .map_err(|err| db_error("派生实验反查失败", &err))?
        .rows;
    Ok(Value::Array(rows))
}
