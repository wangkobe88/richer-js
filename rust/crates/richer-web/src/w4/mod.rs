//! W4 routes: Case collections CRUD / tags / sync / derived experiments
//! (spec §6, JS baseline `093732b3` `src/web/routes/case-collections.routes.js`
//! + `src/web/services/CaseCollectionService.js`).
//!
//! Fixed sub-paths (`/tags`, `/tags/:tag`, `/tokens/:tokenAddress/tags`, ...)
//! are dispatched before `/:id`, matching Express registration order.

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::js;
use crate::w2::{error_json, is_get, match_pattern, ok_data, route_params};
use richer_strategy::strategy::value::JsVal;

pub mod service;
pub mod sync;

use service::ServiceError;

/// Build a JSON object skipping JS-`undefined` (None) entries.
pub fn obj(pairs: Vec<(&str, Option<Value>)>) -> Value {
    let mut map = Map::new();
    for (k, v) in pairs {
        if let Some(val) = v {
            map.insert(k.to_string(), val);
        }
    }
    Value::Object(map)
}

pub fn obj_req(pairs: Vec<(&str, Value)>) -> Value {
    let mut map = Map::new();
    for (k, v) in pairs {
        map.insert(k.to_string(), v);
    }
    Value::Object(map)
}

fn fail(err: ServiceError, fallback_status: u16) -> Response {
    let status = match err.status {
        Some(code) if code != 0 => code,
        _ => fallback_status,
    };
    error_json(status, &err.message)
}

fn ok_data_status(status: u16, data: Value) -> Response {
    if status == 200 {
        ok_data(data)
    } else {
        let mut map = Map::new();
        map.insert("success".to_string(), Value::Bool(true));
        map.insert("data".to_string(), data);
        crate::w2::json_response(status, &Value::Object(map))
    }
}

fn body_prop(req: &Request, key: &str) -> Option<JsVal> {
    match &req.parsed_body {
        Some(JsVal::Object(entries)) => entries
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.clone()),
        _ => None,
    }
}

fn param_value(s: &str) -> Value {
    Value::String(s.to_string())
}

fn handle_list(state: &WebAppState) -> Response {
    match service::list(state) {
        Ok(data) => ok_data(data),
        Err(err) => fail(err, 500),
    }
}

fn handle_create(state: &WebAppState, req: &Request) -> Response {
    let name = body_prop(req, "name");
    let description = body_prop(req, "description").unwrap_or(JsVal::String(String::new()));
    match service::create_js(state, name.as_ref(), Some(&description)) {
        Ok(data) => ok_data_status(201, data),
        Err(err) => fail(err, 500),
    }
}

fn handle_update(state: &WebAppState, req: &Request, id: &str) -> Response {
    let name = body_prop(req, "name");
    let description = body_prop(req, "description").unwrap_or(JsVal::String(String::new()));
    match service::update_js(state, id, name.as_ref(), Some(&description)) {
        Ok(data) => ok_data(data),
        Err(err) => fail(err, 500),
    }
}

fn handle_remove(state: &WebAppState, id: &str) -> Response {
    match service::remove(state, id) {
        Ok(data) => ok_data(data),
        Err(err) => fail(err, 500),
    }
}

fn handle_get_detail(state: &WebAppState, id: &str) -> Response {
    match service::get_detail(state, &param_value(id)) {
        Ok(data) => ok_data(data),
        Err(err) => fail(err, 404),
    }
}

fn handle_list_tags(state: &WebAppState) -> Response {
    match service::list_tags(state) {
        Ok(data) => ok_data(data),
        Err(err) => fail(err, 500),
    }
}

fn handle_find_by_tag(state: &WebAppState, tag: &str) -> Response {
    let v = param_value(tag);
    match service::find_tokens_by_tag(state, Some(&v)) {
        Ok(data) => ok_data(data),
        Err(err) => fail(err, 500),
    }
}

fn handle_get_token_tags(state: &WebAppState, token_address: &str) -> Response {
    let v = param_value(token_address);
    match service::get_tags_for_token(state, Some(&v)) {
        Ok(tags) => ok_data(obj_req(vec![
            ("tokenAddress", Value::String(token_address.to_string())),
            ("tags", Value::Array(tags)),
        ])),
        Err(err) => fail(err, 500),
    }
}

fn handle_post_token_tag(state: &WebAppState, req: &Request, token_address: &str) -> Response {
    let tag = body_prop(req, "tag");
    let truthy = tag.as_ref().map(js::truthy_js).unwrap_or(false);
    if !truthy {
        return error_json(400, "tag 必填");
    }
    let addr_v = JsVal::String(token_address.to_string());
    match service::add_token_tag_js(state, Some(&addr_v), tag.as_ref()) {
        Ok(data) => ok_data(data),
        Err(err) => fail(err, 500),
    }
}

fn handle_delete_token_tag(state: &WebAppState, token_address: &str, tag: &str) -> Response {
    let addr_v = param_value(token_address);
    let tag_v = param_value(tag);
    match service::remove_token_tag(state, Some(&addr_v), Some(&tag_v)) {
        Ok(data) => ok_data(data),
        Err(err) => fail(err, 404),
    }
}

fn handle_collection_tags(state: &WebAppState, id: &str) -> Response {
    match service::get_collection_tags(state, &param_value(id)) {
        Ok(data) => ok_data(data),
        Err(err) => fail(err, 500),
    }
}

fn handle_sync_status(state: &WebAppState, id: &str) -> Response {
    match service::sync_status(state, &param_value(id)) {
        Ok(data) => ok_data(data),
        Err(err) => fail(err, 500),
    }
}

fn handle_derived_experiments(state: &WebAppState, id: &str) -> Response {
    match service::list_derived_experiments(state, &param_value(id)) {
        Ok(data) => ok_data(data),
        Err(err) => fail(err, 500),
    }
}

fn handle_sync_all(state: &WebAppState, id: &str) -> Response {
    match service::enqueue_sync_all(state, &param_value(id)) {
        Ok(data) => ok_data(data),
        Err(err) => fail(err, 500),
    }
}

fn handle_add_token(state: &WebAppState, req: &Request, id: &str) -> Response {
    let token_address = body_prop(req, "tokenAddress");
    let truthy = token_address.as_ref().map(js::truthy_js).unwrap_or(false);
    if !truthy {
        return error_json(400, "tokenAddress 必填");
    }
    let note = body_prop(req, "note").unwrap_or(JsVal::String(String::new()));
    let tags = body_prop(req, "tags").unwrap_or_else(|| JsVal::array(Vec::new()));
    match service::add_token_js(
        state,
        &param_value(id),
        token_address.as_ref(),
        Some(&note),
        Some(&tags),
    ) {
        Ok(data) => ok_data_status(201, data),
        Err(err) => fail(err, 500),
    }
}

fn handle_update_note(
    state: &WebAppState,
    req: &Request,
    id: &str,
    token_address: &str,
) -> Response {
    let note = body_prop(req, "note").unwrap_or(JsVal::String(String::new()));
    let addr_v = JsVal::String(token_address.to_string());
    match service::update_token_note_js(state, &param_value(id), Some(&addr_v), Some(&note)) {
        Ok(data) => ok_data(data),
        Err(err) => fail(err, 500),
    }
}

fn handle_remove_token(state: &WebAppState, id: &str, token_address: &str) -> Response {
    let addr_v = param_value(token_address);
    match service::remove_token(state, &param_value(id), Some(&addr_v)) {
        Ok(data) => ok_data(data),
        Err(err) => fail(err, 500),
    }
}

fn handle_sync_token(state: &WebAppState, id: &str, token_address: &str) -> Response {
    let result = service::enqueue_sync(state, param_value(id), param_value(token_address));
    ok_data(result.to_json())
}

/// W4 route dispatch in baseline registration order. Returns `None` when no
/// W4 route matches (caller falls through to pages / 404).
pub fn dispatch(state: &WebAppState, req: &Request) -> Option<Response> {
    let path = req.path();

    if is_get(req) {
        if match_pattern(path, &["api", "case-collections"]).is_some() {
            return Some(handle_list(state));
        }
        if match_pattern(path, &["api", "case-collections", "tags"]).is_some() {
            return Some(handle_list_tags(state));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "case-collections", "tags", ":tag"])) {
            return Some(handle_find_by_tag(state, &p[0]));
        }
        if let Some(p) =
            route_params!(match_pattern(path, &["api", "case-collections", "tokens", ":tokenAddress", "tags"]))
        {
            return Some(handle_get_token_tags(state, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "case-collections", ":id", "tags"])) {
            return Some(handle_collection_tags(state, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "case-collections", ":id", "sync-status"])) {
            return Some(handle_sync_status(state, &p[0]));
        }
        if let Some(p) =
            route_params!(match_pattern(path, &["api", "case-collections", ":id", "derived-experiments"]))
        {
            return Some(handle_derived_experiments(state, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "case-collections", ":id"])) {
            return Some(handle_get_detail(state, &p[0]));
        }
    }

    if req.method_is("POST") {
        if let Some(p) =
            route_params!(match_pattern(path, &["api", "case-collections", "tokens", ":tokenAddress", "tags"]))
        {
            return Some(handle_post_token_tag(state, req, &p[0]));
        }
        if match_pattern(path, &["api", "case-collections"]).is_some() {
            return Some(handle_create(state, req));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "case-collections", ":id", "sync"])) {
            return Some(handle_sync_all(state, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "case-collections", ":id", "tokens"])) {
            return Some(handle_add_token(state, req, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(
            path,
            &["api", "case-collections", ":id", "tokens", ":tokenAddress", "sync"],
        )) {
            return Some(handle_sync_token(state, &p[0], &p[1]));
        }
    }

    if req.method_is("PUT") {
        if let Some(p) = route_params!(match_pattern(path, &["api", "case-collections", ":id"])) {
            return Some(handle_update(state, req, &p[0]));
        }
        if let Some(p) =
            route_params!(match_pattern(path, &["api", "case-collections", ":id", "tokens", ":tokenAddress"]))
        {
            return Some(handle_update_note(state, req, &p[0], &p[1]));
        }
    }

    if req.method_is("DELETE") {
        if let Some(p) = route_params!(match_pattern(
            path,
            &["api", "case-collections", "tokens", ":tokenAddress", "tags", ":tag"],
        )) {
            return Some(handle_delete_token_tag(state, &p[0], &p[1]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "case-collections", ":id"])) {
            return Some(handle_remove(state, &p[0]));
        }
        if let Some(p) =
            route_params!(match_pattern(path, &["api", "case-collections", ":id", "tokens", ":tokenAddress"]))
        {
            return Some(handle_remove_token(state, &p[0], &p[1]));
        }
    }

    None
}
