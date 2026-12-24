//! W3 routes: strategy library CRUD + validation + point-type / sell-point-type
//! / module-version registries (spec §5, JS baseline `093732b3`
//! `src/web/routes/strategy-library.routes.js` + `StrategyLibraryService.js`).
//!
//! Literal routes `/module-versions`, `/point-types`, `/sell-point-types` are
//! dispatched before `/:id` (same hard requirement as the JS router
//! registration order).

use serde_json::Value;

use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::js;
use crate::w2::{is_get, match_pattern, route_params, qv};

pub mod registries;
pub mod strategy_library;

pub use registries::{
    module_versions_json, point_types_json, sell_point_types_json,
};
pub use strategy_library::{
    create, get_by_id, get_usage, list, remove, update, ServiceError,
};

/// Literal GET routes that must match before `/:id` (spec §5.2).
pub const LITERAL_GET_ROUTES: [&str; 3] = ["module-versions", "point-types", "sell-point-types"];

/// Query `include` contains `"condition"` — JS `String(include || '').split(',').includes('condition')`.
pub fn include_condition(req: &Request) -> bool {
    let raw = match qv(req, "include") {
        None => String::new(),
        Some(v) if !js::truthy(&v) => String::new(),
        Some(v) => js::to_string_js(&v),
    };
    raw.split(',').any(|part| part == "condition")
}

fn fail(error: ServiceError, fallback_status: u16) -> Response {
    let status = match error.status {
        Some(code) if code != 0 => code,
        _ => fallback_status,
    };
    crate::w2::error_json(status, &error.message)
}

fn ok_data(status: u16, data: Value) -> Response {
    if status == 200 {
        crate::w2::ok_data(data)
    } else {
        let mut map = serde_json::Map::new();
        map.insert("success".to_string(), Value::Bool(true));
        map.insert("data".to_string(), data);
        crate::w2::json_response(status, &Value::Object(map))
    }
}

fn handle_list(state: &WebAppState) -> Response {
    match list(state) {
        Ok(data) => ok_data(200, data),
        Err(err) => fail(err, 500),
    }
}

fn handle_create(state: &WebAppState, req: &Request) -> Response {
    let name = match crate::w2::body_prop(req, "name") {
        Some(Value::String(s)) if !str_is_blank(&s) => s,
        _ => return crate::w2::error_json(400, "name 必填"),
    };
    let definition = match crate::w2::body_prop(req, "definition") {
        Some(v) => v,
        None => {
            return crate::w2::error_json(
                400,
                "definition 必填（策略包：buyLegs/sellLegs/burstCooldown/modules——断流卖出=T233 腿化卖腿）",
            )
        }
    };
    let description = crate::w2::body_prop(req, "description");
    match create(state, &name, description.as_ref(), &definition) {
        Ok(data) => ok_data(201, data),
        Err(err) => fail(err, 500),
    }
}

fn handle_get_by_id(state: &WebAppState, id: &str) -> Response {
    match get_by_id(state, id) {
        Ok(data) => ok_data(200, data),
        Err(err) => fail(err, 404),
    }
}

fn handle_update(state: &WebAppState, req: &Request, id: &str) -> Response {
    let name = match crate::w2::body_prop(req, "name") {
        Some(Value::String(s)) if !str_is_blank(&s) => s,
        _ => return crate::w2::error_json(400, "name 必填"),
    };
    let expected_version = match crate::w2::body_prop(req, "expectedVersion") {
        Some(Value::Number(n)) => match n.as_f64() {
            Some(x) if x.is_finite() && x.fract() == 0.0 => x,
            _ => return crate::w2::error_json(400, "expectedVersion 必填（乐观并发）"),
        },
        _ => return crate::w2::error_json(400, "expectedVersion 必填（乐观并发）"),
    };
    let definition = match crate::w2::body_prop(req, "definition") {
        Some(v) => v,
        None => {
            return crate::w2::error_json(
                400,
                "definition 必填（策略包：buyLegs/sellLegs/burstCooldown/modules——断流卖出=T233 腿化卖腿）",
            )
        }
    };
    let description = crate::w2::body_prop(req, "description");
    match update(
        state,
        id,
        &name,
        description.as_ref(),
        &definition,
        expected_version,
    ) {
        Ok(data) => ok_data(200, data),
        Err(err) => fail(err, 500),
    }
}

fn handle_delete(state: &WebAppState, id: &str) -> Response {
    match remove(state, id) {
        Ok(data) => ok_data(200, data),
        Err(err) => fail(err, 500),
    }
}

fn handle_usage(state: &WebAppState, id: &str) -> Response {
    match get_usage(state, id) {
        Ok(data) => ok_data(200, data),
        Err(err) => fail(err, 500),
    }
}

fn handle_module_versions() -> Response {
    ok_data(200, module_versions_json())
}

fn handle_point_types(req: &Request) -> Response {
    ok_data(200, point_types_json(include_condition(req)))
}

fn handle_sell_point_types(req: &Request) -> Response {
    match sell_point_types_json(include_condition(req)) {
        Ok(data) => ok_data(200, data),
        Err(message) => crate::w2::error_json(500, &message),
    }
}

pub fn str_is_blank(s: &str) -> bool {
    richer_strategy::numeric::js_trim(s).is_empty()
}

/// W3 route dispatch in baseline registration order. Returns `None` when no
/// W3 route matches (caller falls through to pages / 404).
pub fn dispatch(state: &WebAppState, req: &Request) -> Option<Response> {
    let path = req.path();

    if is_get(req) {
        if match_pattern(path, &["api", "strategy-library"]).is_some() {
            return Some(handle_list(state));
        }
        // Literal GET routes MUST be checked before `/:id`.
        if match_pattern(path, &["api", "strategy-library", "module-versions"]).is_some() {
            return Some(handle_module_versions());
        }
        if match_pattern(path, &["api", "strategy-library", "point-types"]).is_some() {
            return Some(handle_point_types(req));
        }
        if match_pattern(path, &["api", "strategy-library", "sell-point-types"]).is_some() {
            return Some(handle_sell_point_types(req));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "strategy-library", ":id"])) {
            return Some(handle_get_by_id(state, &p[0]));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "strategy-library", ":id", "usage"])) {
            return Some(handle_usage(state, &p[0]));
        }
    }

    if req.method_is("POST") {
        if match_pattern(path, &["api", "strategy-library"]).is_some() {
            return Some(handle_create(state, req));
        }
    }

    if req.method_is("PUT") {
        if let Some(p) = route_params!(match_pattern(path, &["api", "strategy-library", ":id"])) {
            return Some(handle_update(state, req, &p[0]));
        }
    }

    if req.method_is("DELETE") {
        if let Some(p) = route_params!(match_pattern(path, &["api", "strategy-library", ":id"])) {
            return Some(handle_delete(state, &p[0]));
        }
    }

    None
}
