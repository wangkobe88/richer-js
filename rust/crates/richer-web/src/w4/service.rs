//! W4 Case collection service: thin web adapter over the shared
//! `richer-analysis::case_collection` core (M3-T9 / M6 W4 unification).
//!
//! Pure validators, CRUD/tags/list/syncStatus/sync-executor semantics and all
//! error texts live in the shared core; this module only maps the web's
//! `WebAppState` + JSON `Value`/`JsVal` surfaces onto the shared service
//! through `CaseCollectionRuntime::with_service`.
//!
//! JS baseline `src/web/services/CaseCollectionService.js` (commit `093732b3`):
//! zero DB/network outside the injected `WebDb`; query shapes remain byte-for-
//! byte identical to the recorded W4 fixtures.

use serde_json::Value;

use richer_analysis::case_collection as core;
use richer_strategy::JsVal;

use crate::app::WebAppState;
use crate::js;
use crate::w4::sync::EnqueueResult;

pub use richer_analysis::case_collection::{
    js_slice_utf16, CASE_PLATFORMS, LIST_PAGE_ROWS, LIST_TOKENS_LIMIT, SYNC_EVENT_LIMIT,
    SYNC_LEASE_MS, SYNC_MAX_ROWS_PER_RUN, SYNC_TICK_PAGE, TAG_ADDR_BATCH, TAG_MAX_LEN,
};

/// Service error: shared `CaseCollectionError` (same `status`/`message`
/// contract as the former W4-local `ServiceError`).
pub type ServiceError = core::CaseCollectionError;

fn opt_js(v: Option<&Value>) -> Option<JsVal> {
    v.map(JsVal::from_json_value)
}

fn js_to_val(v: JsVal) -> Value {
    js::jsval_to_value(&v).unwrap_or(Value::Null)
}

fn vec_to_val(rows: Vec<JsVal>) -> Vec<Value> {
    rows.into_iter().map(js_to_val).collect()
}

// ─────────────────────────── pure validators ───────────────────────────

pub fn normalize_token_address(addr: Option<&Value>) -> Result<String, ServiceError> {
    let jv = opt_js(addr);
    normalize_token_address_js(jv.as_ref())
}

pub fn normalize_token_address_js(addr: Option<&JsVal>) -> Result<String, ServiceError> {
    core::normalize_token_address(addr)
}

pub fn validate_collection_input(
    name: Option<&Value>,
    description: Option<&Value>,
) -> Result<(String, String), ServiceError> {
    let name_js = opt_js(name);
    let desc_js = opt_js(description);
    validate_collection_input_js(name_js.as_ref(), desc_js.as_ref())
}

pub fn validate_collection_input_js(
    name: Option<&JsVal>,
    description: Option<&JsVal>,
) -> Result<(String, String), ServiceError> {
    core::validate_collection_input(name, description)
}

pub fn normalize_tag(tag: Option<&Value>) -> Result<String, ServiceError> {
    let jv = opt_js(tag);
    normalize_tag_js(jv.as_ref())
}

pub fn normalize_tag_js(tag: Option<&JsVal>) -> Result<String, ServiceError> {
    core::normalize_tag(tag)
}

pub fn normalize_tags(tags: Option<&Value>) -> Result<Vec<String>, ServiceError> {
    let jv = opt_js(tags);
    normalize_tags_js(jv.as_ref())
}

pub fn normalize_tags_js(tags: Option<&JsVal>) -> Result<Vec<String>, ServiceError> {
    core::normalize_tags(tags)
}

/// `buildTokenMetaSnapshot(createRow)` — pure frozen snapshot.
pub fn build_token_meta_snapshot(create_row: &Value) -> Value {
    let jv = JsVal::from_json_value(create_row);
    js_to_val(core::build_token_meta_snapshot(&jv))
}

// ─────────────────────────── collections ───────────────────────────

/// `list()` — collections ordered `created_at desc` + keyset-paged member
/// aggregation (1000/page; exact count reconcile; fail-loud guards).
pub fn list(state: &WebAppState) -> Result<Value, ServiceError> {
    state
        .case_collections
        .with_service(|svc, repo, _logger| svc.list(repo))
        .map(|rows| Value::Array(vec_to_val(rows)))
}

fn create_js_impl(
    state: &WebAppState,
    name: Option<&JsVal>,
    description: Option<&JsVal>,
) -> Result<Value, ServiceError> {
    state
        .case_collections
        .with_service(|svc, repo, _logger| svc.create(repo, name, description))
        .map(js_to_val)
}

pub fn create(
    state: &WebAppState,
    name: Option<&Value>,
    description: Option<&Value>,
) -> Result<Value, ServiceError> {
    let name_js = opt_js(name);
    let desc_js = opt_js(description);
    create_js_impl(state, name_js.as_ref(), desc_js.as_ref())
}

pub fn create_js(
    state: &WebAppState,
    name: Option<&JsVal>,
    description: Option<&JsVal>,
) -> Result<Value, ServiceError> {
    create_js_impl(state, name, description)
}

fn update_js_impl(
    state: &WebAppState,
    id: &JsVal,
    name: Option<&JsVal>,
    description: Option<&JsVal>,
) -> Result<Value, ServiceError> {
    state
        .case_collections
        .with_service(|svc, repo, _logger| svc.update(repo, id, name, description))
        .map(js_to_val)
}

pub fn update(
    state: &WebAppState,
    id: &str,
    name: Option<&Value>,
    description: Option<&Value>,
) -> Result<Value, ServiceError> {
    let name_js = opt_js(name);
    let desc_js = opt_js(description);
    let id_js = JsVal::str(id.to_string());
    update_js_impl(state, &id_js, name_js.as_ref(), desc_js.as_ref())
}

pub fn update_js(
    state: &WebAppState,
    id: &str,
    name: Option<&JsVal>,
    description: Option<&JsVal>,
) -> Result<Value, ServiceError> {
    let id_js = JsVal::str(id.to_string());
    update_js_impl(state, &id_js, name, description)
}

/// `remove(id)` — reports pre-delete scale; DB FK cascades member/ticks/events.
pub fn remove(state: &WebAppState, id: &str) -> Result<Value, ServiceError> {
    let id_js = JsVal::str(id.to_string());
    state
        .case_collections
        .with_service(|svc, repo, _logger| svc.remove(repo, &id_js))
        .map(js_to_val)
}

/// `getDetail(id)` — collection row + ordered members (shared with W2 backtest
/// creation case channel). Query filter carries the JSON-boundary value (wire
/// semantics: non-finite → null, ordinary objects preserved), while the error
/// template `集合不存在: ${id}` uses checked ToString (JS ToPrimitive TypeError
/// propagates after the select).
pub fn get_detail_js(state: &WebAppState, id: &JsVal) -> Result<Value, ServiceError> {
    state
        .case_collections
        .with_service(|svc, repo, _logger| svc.get_detail(repo, id))
        .map(js_to_val)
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

// ─────────────────────────── members ───────────────────────────

pub fn add_token(
    state: &WebAppState,
    collection_id: &Value,
    token_address: Option<&Value>,
    note: Option<&Value>,
    tags: Option<&Value>,
) -> Result<Value, ServiceError> {
    let addr_js = opt_js(token_address);
    let note_js = opt_js(note);
    let tags_js = opt_js(tags);
    add_token_js(
        state,
        collection_id,
        addr_js.as_ref(),
        note_js.as_ref(),
        tags_js.as_ref(),
    )
}

pub fn add_token_js(
    state: &WebAppState,
    collection_id: &Value,
    token_address: Option<&JsVal>,
    note: Option<&JsVal>,
    tags: Option<&JsVal>,
) -> Result<Value, ServiceError> {
    let cid_js = JsVal::from_json_value(collection_id);
    state
        .case_collections
        .with_service(|svc, repo, _logger| {
            svc.add_token(repo, &cid_js, token_address, note, tags)
        })
        .map(js_to_val)
}

pub fn update_token_note(
    state: &WebAppState,
    collection_id: &Value,
    token_address: Option<&Value>,
    note: Option<&Value>,
) -> Result<Value, ServiceError> {
    let addr_js = opt_js(token_address);
    let note_js = opt_js(note);
    update_token_note_js(state, collection_id, addr_js.as_ref(), note_js.as_ref())
}

pub fn update_token_note_js(
    state: &WebAppState,
    collection_id: &Value,
    token_address: Option<&JsVal>,
    note: Option<&JsVal>,
) -> Result<Value, ServiceError> {
    let cid_js = JsVal::from_json_value(collection_id);
    state
        .case_collections
        .with_service(|svc, repo, _logger| {
            svc.update_token_note(repo, &cid_js, token_address, note)
        })
        .map(js_to_val)
}

/// `removeToken(id, addr)` — reports removed scale; FK cascades copies.
pub fn remove_token(
    state: &WebAppState,
    collection_id: &Value,
    token_address: Option<&Value>,
) -> Result<Value, ServiceError> {
    let cid_js = JsVal::from_json_value(collection_id);
    let addr_js = opt_js(token_address);
    state
        .case_collections
        .with_service(|svc, repo, _logger| {
            svc.remove_token(repo, &cid_js, addr_js.as_ref())
        })
        .map(js_to_val)
}

// ─────────────────────────── tags ───────────────────────────

/// `getTagsForToken(addr)` — `created_at asc` tag strings.
pub fn get_tags_for_token(
    state: &WebAppState,
    token_address: Option<&Value>,
) -> Result<Vec<Value>, ServiceError> {
    let addr_js = opt_js(token_address);
    state
        .case_collections
        .with_service(|svc, repo, _logger| {
            svc.get_tags_for_token(repo, addr_js.as_ref())
        })
        .map(vec_to_val)
}

pub fn add_token_tag(
    state: &WebAppState,
    token_address: Option<&Value>,
    tag: Option<&Value>,
) -> Result<Value, ServiceError> {
    let addr_js = opt_js(token_address);
    let tag_js = opt_js(tag);
    add_token_tag_js(state, addr_js.as_ref(), tag_js.as_ref())
}

pub fn add_token_tag_js(
    state: &WebAppState,
    token_address: Option<&JsVal>,
    tag: Option<&JsVal>,
) -> Result<Value, ServiceError> {
    state
        .case_collections
        .with_service(|svc, repo, _logger| {
            svc.add_token_tag(repo, token_address, tag)
        })
        .map(js_to_val)
}

/// `removeTokenTag(addr, tag)` — absent tag → 404 fail-loud.
pub fn remove_token_tag(
    state: &WebAppState,
    token_address: Option<&Value>,
    tag: Option<&Value>,
) -> Result<Value, ServiceError> {
    let addr_js = opt_js(token_address);
    let tag_js = opt_js(tag);
    state
        .case_collections
        .with_service(|svc, repo, _logger| {
            svc.remove_token_tag(repo, addr_js.as_ref(), tag_js.as_ref())
        })
        .map(js_to_val)
}

/// `listTags()` — global `[{tag, tokenCount}]` sorted count desc, tag asc.
pub fn list_tags(state: &WebAppState) -> Result<Value, ServiceError> {
    state
        .case_collections
        .with_service(|svc, repo, _logger| svc.list_tags(repo))
        .map(|rows| Value::Array(vec_to_val(rows)))
}

/// `findTokensByTag(tag)` — tagged tokens + collection memberships.
pub fn find_tokens_by_tag(
    state: &WebAppState,
    tag: Option<&Value>,
) -> Result<Value, ServiceError> {
    let tag_js = opt_js(tag);
    state
        .case_collections
        .with_service(|svc, repo, _logger| {
            svc.find_tokens_by_tag(repo, tag_js.as_ref())
        })
        .map(js_to_val)
}

/// `getCollectionTags(collectionId)` — `{tags, tokenTags}` for detail page.
pub fn get_collection_tags(
    state: &WebAppState,
    collection_id: &Value,
) -> Result<Value, ServiceError> {
    let cid_js = JsVal::from_json_value(collection_id);
    state
        .case_collections
        .with_service(|svc, repo, _logger| {
            svc.get_collection_tags(repo, &cid_js)
        })
        .map(js_to_val)
}

// ─────────────────────────── sync queue ───────────────────────────

/// `enqueueSync(collectionId, tokenAddress)` — synchronous enqueue result.
pub fn enqueue_sync(
    state: &WebAppState,
    collection_id: Value,
    token_address: Value,
) -> EnqueueResult {
    state
        .case_collections
        .enqueue_sync_value(&collection_id, &token_address)
}

/// Test/helper surface: enqueue a batch synchronously (mirrors a JS loop of
/// `enqueueSync` calls) returning results + `_running` snapshot.
pub fn enqueue_sync_many(
    state: &WebAppState,
    items: &[(Value, Value)],
) -> (Vec<EnqueueResult>, Vec<String>) {
    state.case_collections.enqueue_sync_many_values(items)
}

/// `enqueueSyncAll(id)` — enqueue pending/failed members (atomic loop).
pub fn enqueue_sync_all(
    state: &WebAppState,
    collection_id: &Value,
) -> Result<Value, ServiceError> {
    let cid_js = JsVal::from_json_value(collection_id);
    state
        .case_collections
        .with_service(|svc, repo, _logger| svc.enqueue_sync_all(repo, &cid_js))
        .map(js_to_val)
}

/// `syncStatus(id)` — DB truth + in-memory running set.
pub fn sync_status(
    state: &WebAppState,
    collection_id: &Value,
) -> Result<Value, ServiceError> {
    let cid_js = JsVal::from_json_value(collection_id);
    state
        .case_collections
        .with_service(|svc, repo, _logger| svc.sync_status(repo, &cid_js))
        .map(js_to_val)
}

/// `listDerivedExperiments(id)` — experiments whose
/// `config.backtest.caseCollectionId === id`, ordered newest first.
pub fn list_derived_experiments(
    state: &WebAppState,
    collection_id: &Value,
) -> Result<Value, ServiceError> {
    let cid_js = JsVal::from_json_value(collection_id);
    state
        .case_collections
        .with_service(|svc, repo, _logger| {
            svc.list_derived_experiments(repo, &cid_js)
        })
        .map(|rows| Value::Array(vec_to_val(rows)))
}
