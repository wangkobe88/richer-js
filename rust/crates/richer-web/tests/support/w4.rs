//! W4 `w4-service/v1` fixture runner: pure function cases + direct
//! `CaseCollectionService` scenarios against the in-memory `FakeDb`.

#![allow(dead_code)]

use std::path::Path;
use std::sync::Arc;

use serde_json::{json, Map, Value};

use richer_core::time::FixedClock;
use richer_web::app::WebAppState;
use richer_web::config::WebEnv;
use richer_web::db::FakeDb;
use richer_web::fs::{RealFs, WebRoots};
use richer_web::js;
use richer_web::logger::MemoryLogger;
use richer_web::time_fmt::{iso_from_ms, WebClock};
use richer_web::w4::service::{self, ServiceError};
use richer_web::w4::sync;

use super::{json_equal_ignore_object_order, CaseSpec};

pub fn strict_equal(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Object(ma), Value::Object(mb)) => {
            if ma.len() != mb.len() {
                return false;
            }
            let mut ia = ma.iter();
            let mut ib = mb.iter();
            loop {
                match (ia.next(), ib.next()) {
                    (None, None) => return true,
                    (Some((ka, va)), Some((kb, vb))) => {
                        if ka != kb || !strict_equal(va, vb) {
                            return false;
                        }
                    }
                    _ => return false,
                }
            }
        }
        (Value::Array(la), Value::Array(lb)) => {
            la.len() == lb.len() && la.iter().zip(lb.iter()).all(|(x, y)| strict_equal(x, y))
        }
        (Value::Number(na), Value::Number(nb)) => match (na.as_f64(), nb.as_f64()) {
            (Some(x), Some(y)) => x == y,
            _ => na == nb,
        },
        _ => a == b,
    }
}

fn value_has_key_order_mismatch(expected: &Value, actual: &Value, path: &str, out: &mut Vec<String>) {
    match (expected, actual) {
        (Value::Object(me), Value::Object(ma)) => {
            let ek: Vec<&String> = me.keys().collect();
            let ak: Vec<&String> = ma.keys().collect();
            if ek != ak {
                out.push(format!(
                    "{path}: key order/keys {ak:?} != expected {ek:?}"
                ));
            }
            for k in ek {
                if let (Some(ev), Some(av)) = (me.get(k), ma.get(k)) {
                    value_has_key_order_mismatch(ev, av, &format!("{path}.{k}"), out);
                }
            }
        }
        (Value::Array(le), Value::Array(la)) => {
            if le.len() != la.len() {
                out.push(format!(
                    "{path}: array length {} != expected {}",
                    la.len(),
                    le.len()
                ));
            } else {
                for (i, (ev, av)) in le.iter().zip(la.iter()).enumerate() {
                    value_has_key_order_mismatch(ev, av, &format!("{path}[{i}]"), out);
                }
            }
        }
        _ => {}
    }
}

fn describe_mismatch(expected: &Value, actual: &Value) -> String {
    let mut out = Vec::new();
    value_has_key_order_mismatch(expected, actual, "root", &mut out);
    if out.is_empty() {
        format!("got {actual} expected {expected}")
    } else {
        out.into_iter().take(4).collect::<Vec<_>>().join(" | ")
    }
}

fn arg<'a>(args: &'a Value, key: &str) -> Option<&'a Value> {
    match args {
        Value::Object(map) => map.get(key),
        _ => None,
    }
}

fn arg0(args: &Value) -> Option<&Value> {
    match args {
        Value::Array(items) => items.first(),
        _ => None,
    }
}

fn outcome_ok(data: Value) -> Value {
    let mut map = Map::new();
    map.insert("ok".to_string(), Value::Bool(true));
    map.insert("data".to_string(), data);
    Value::Object(map)
}

fn outcome_err(err: &ServiceError) -> Value {
    let mut map = Map::new();
    map.insert("ok".to_string(), Value::Bool(false));
    map.insert(
        "status".to_string(),
        match err.status {
            Some(s) => Value::from(s),
            None => Value::Null,
        },
    );
    map.insert("message".to_string(), Value::String(err.message.clone()));
    Value::Object(map)
}

fn run_pure(case: &Value) -> Value {
    let fn_name = case.get("fn").and_then(Value::as_str).unwrap_or("");
    let args = case.get("args").cloned().unwrap_or_else(|| json!([]));
    let res: Result<Value, ServiceError> = match fn_name {
        "constants" => Ok({
            let mut map = Map::new();
            map.insert(
                "CASE_PLATFORMS".to_string(),
                Value::Array(
                    service::CASE_PLATFORMS
                        .iter()
                        .map(|s| Value::String((*s).to_string()))
                        .collect(),
                ),
            );
            map.insert(
                "SYNC_TICK_PAGE".to_string(),
                Value::from(service::SYNC_TICK_PAGE),
            );
            map.insert(
                "SYNC_EVENT_LIMIT".to_string(),
                Value::from(service::SYNC_EVENT_LIMIT),
            );
            map.insert(
                "SYNC_MAX_ROWS_PER_RUN".to_string(),
                Value::from(service::SYNC_MAX_ROWS_PER_RUN),
            );
            map.insert(
                "TAG_MAX_LEN".to_string(),
                Value::from(service::TAG_MAX_LEN as i64),
            );
            map.insert(
                "TAG_ADDR_BATCH".to_string(),
                Value::from(service::TAG_ADDR_BATCH as i64),
            );
            Value::Object(map)
        }),
        "normalizeTokenAddress" => service::normalize_token_address(arg0(&args))
            .map(|v| Value::String(v)),
        "validateCollectionInput" => {
            let input = arg0(&args).cloned().unwrap_or_else(|| json!({}));
            service::validate_collection_input(arg(&input, "name"), arg(&input, "description"))
                .map(|(name, desc)| {
                    let mut map = Map::new();
                    map.insert("name".to_string(), Value::String(name));
                    map.insert("description".to_string(), Value::String(desc));
                    Value::Object(map)
                })
        }
        "normalizeTag" => service::normalize_tag(arg0(&args)).map(Value::String),
        "normalizeTags" => service::normalize_tags(arg0(&args))
            .map(|list| Value::Array(list.into_iter().map(Value::String).collect())),
        "buildTokenMetaSnapshot" => Ok(service::build_token_meta_snapshot(
            arg0(&args).unwrap_or(&Value::Null),
        )),
        other => Err(ServiceError::plain(format!("unknown pure fn {other}"))),
    };
    let mut map = Map::new();
    map.insert("id".to_string(), case.get("id").cloned().unwrap_or(Value::Null));
    match res {
        Ok(value) => {
            map.insert("ok".to_string(), Value::Bool(true));
            map.insert("value".to_string(), value);
        }
        Err(err) => {
            map.insert("ok".to_string(), Value::Bool(false));
            map.insert(
                "status".to_string(),
                match err.status {
                    Some(s) => Value::from(s),
                    None => Value::Null,
                },
            );
            map.insert("message".to_string(), Value::String(err.message));
        }
    }
    Value::Object(map)
}

fn build_state(case: &Value, db: Arc<FakeDb>) -> Result<WebAppState, String> {
    let clock_ms = case
        .get("clock_ms")
        .and_then(Value::as_i64)
        .unwrap_or(1_798_156_800_000);
    let env = WebEnv::from_pairs([
        ("SUPABASE_URL".to_string(), Some("http://127.0.0.1:9".to_string())),
        ("SUPABASE_SERVICE_KEY".to_string(), Some("svc-key".to_string())),
    ]);
    let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(clock_ms));
    let logger = Arc::new(MemoryLogger::new());
    let roots = WebRoots::default_repo_root();
    let mut state = WebAppState::new(
        clock,
        env,
        db,
        Arc::new(RealFs),
        logger,
        roots,
    );
    if let Some(boot_ms) = case.get("boot_at_ms").and_then(Value::as_i64) {
        let iso = iso_from_ms(boot_ms as f64)
            .unwrap_or_else(|_| "1970-01-01T00:00:00.000Z".to_string());
        state = state.with_case_boot_at(iso);
    }
    Ok(state)
}

fn execute_step(
    state: &WebAppState,
    step: &Value,
) -> Result<Value, ServiceError> {
    let op = step.get("op").and_then(Value::as_str).unwrap_or("");
    let args = step.get("args").cloned().unwrap_or_else(|| json!({}));
    match op {
        "list" => service::list(state),
        "create" => {
            let input = arg(&args, "input").cloned().unwrap_or_else(|| json!({}));
            service::create(state, arg(&input, "name"), arg(&input, "description"))
        }
        "update" => {
            let id = js::to_string_js(arg(&args, "id").unwrap_or(&Value::Null));
            let input = arg(&args, "input").cloned().unwrap_or_else(|| json!({}));
            service::update(state, &id, arg(&input, "name"), arg(&input, "description"))
        }
        "remove" => {
            let id = js::to_string_js(arg(&args, "id").unwrap_or(&Value::Null));
            service::remove(state, &id)
        }
        "getDetail" => {
            let id = arg(&args, "id").cloned().unwrap_or(Value::Null);
            service::get_detail(state, &id)
        }
        "addToken" => {
            let cid = arg(&args, "collectionId").cloned().unwrap_or(Value::Null);
            let input = arg(&args, "input").cloned().unwrap_or_else(|| json!({}));
            service::add_token(
                state,
                &cid,
                arg(&input, "tokenAddress"),
                arg(&input, "note"),
                arg(&input, "tags"),
            )
        }
        "updateTokenNote" => {
            let cid = arg(&args, "collectionId").cloned().unwrap_or(Value::Null);
            let input = arg(&args, "input").cloned().unwrap_or_else(|| json!({}));
            service::update_token_note(
                state,
                &cid,
                arg(&args, "tokenAddress"),
                arg(&input, "note"),
            )
        }
        "removeToken" => {
            let cid = arg(&args, "collectionId").cloned().unwrap_or(Value::Null);
            service::remove_token(state, &cid, arg(&args, "tokenAddress"))
        }
        "getTagsForToken" => {
            service::get_tags_for_token(state, arg(&args, "tokenAddress"))
                .map(Value::Array)
        }
        "addTokenTag" => {
            let input = arg(&args, "input").cloned().unwrap_or_else(|| json!({}));
            service::add_token_tag(state, arg(&args, "tokenAddress"), arg(&input, "tag"))
        }
        "removeTokenTag" => {
            service::remove_token_tag(state, arg(&args, "tokenAddress"), arg(&args, "tag"))
        }
        "listTags" => service::list_tags(state),
        "findTokensByTag" => service::find_tokens_by_tag(state, arg(&args, "tag")),
        "getCollectionTags" => {
            let id = arg(&args, "id").cloned().unwrap_or(Value::Null);
            service::get_collection_tags(state, &id)
        }
        "enqueueSync" => {
            let cid = arg(&args, "collectionId").cloned().unwrap_or(Value::Null);
            let token = arg(&args, "tokenAddress").cloned().unwrap_or(Value::Null);
            Ok(service::enqueue_sync(state, cid, token).to_json())
        }
        "enqueueSyncMany" => {
            let mut items: Vec<(Value, Value)> = Vec::new();
            if let Some(Value::Array(list)) = arg(&args, "items") {
                for pair in list {
                    let pair_items = pair.as_array().cloned().unwrap_or_default();
                    let cid = pair_items.first().cloned().unwrap_or(Value::Null);
                    let tok = pair_items.get(1).cloned().unwrap_or(Value::Null);
                    items.push((cid, tok));
                }
            }
            let (results, running) = service::enqueue_sync_many(state, &items);
            let mut map = Map::new();
            map.insert(
                "results".to_string(),
                Value::Array(results.iter().map(|r| r.to_json()).collect()),
            );
            map.insert(
                "running".to_string(),
                Value::Array(running.into_iter().map(Value::String).collect()),
            );
            Ok(Value::Object(map))
        }
        "runningSnapshot" => Ok(Value::Array(
            state
                .case_collections
                .running_snapshot()
                .into_iter()
                .map(Value::String)
                .collect(),
        )),
        "enqueueSyncAll" => {
            let id = arg(&args, "id").cloned().unwrap_or(Value::Null);
            service::enqueue_sync_all(state, &id)
        }
        "awaitChain" => {
            sync::wait_idle(&state.case_collections);
            Ok(json!({"settled": true}))
        }
        "syncStatus" => {
            let id = arg(&args, "id").cloned().unwrap_or(Value::Null);
            service::sync_status(state, &id)
        }
        "listDerivedExperiments" => {
            let id = arg(&args, "id").cloned().unwrap_or(Value::Null);
            service::list_derived_experiments(state, &id)
        }
        other => Err(ServiceError::plain(format!("unknown service op {other}"))),
    }
}

fn brief_call(call: &Value) -> Value {
    let mut map = Map::new();
    for (key, src) in [
        ("table", "table"),
        ("op", "op"),
        ("columns", "columns"),
        ("filters", "filters"),
        ("limit", "limit"),
        ("single", "single"),
    ] {
        if let Some(v) = call.get(src) {
            if !v.is_null() {
                map.insert(key.to_string(), v.clone());
            }
        }
    }
    Value::Object(map)
}

fn run_service_case(case: &Value) -> Result<Value, String> {
    let state_fixture = case.get("state").cloned().unwrap_or_else(|| json!({}));
    let errors = case.get("errors").cloned().unwrap_or_else(|| json!({}));
    let responses = case.get("responses").cloned();
    let db = Arc::new(
        FakeDb::from_fixture_full(Some(&state_fixture), Some(&errors), responses.as_ref())
            .map_err(|e| format!("fake db: {e}"))?,
    );
    let state = build_state(case, db.clone())?;
    let mut results: Vec<Value> = Vec::new();
    let steps = case
        .get("steps")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for step in &steps {
        match execute_step(&state, step) {
            Ok(data) => results.push(outcome_ok(data)),
            Err(err) => results.push(outcome_err(&err)),
        }
    }
    let mut out = Map::new();
    out.insert("results".to_string(), Value::Array(results));
    if case.get("capture_state").and_then(Value::as_bool) != Some(false) {
        let snapshot = db.state_snapshot();
        let mut map = Map::new();
        for (table, rows) in snapshot {
            map.insert(table, Value::Array(rows));
        }
        out.insert("final_state".to_string(), Value::Object(map));
    }
    let calls = db.calls_json();
    if case.get("db_calls_mode").and_then(Value::as_str) == Some("summary") {
        out.insert("db_calls_count".to_string(), Value::from(calls.len() as i64));
        out.insert(
            "db_calls_head".to_string(),
            Value::Array(calls.iter().take(6).map(brief_call).collect()),
        );
        out.insert(
            "db_calls_tail".to_string(),
            Value::Array(
                calls
                    .iter()
                    .rev()
                    .take(6)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .map(brief_call)
                    .collect(),
            ),
        );
    } else {
        out.insert("db_calls".to_string(), Value::Array(calls));
    }
    Ok(Value::Object(out))
}

/// Run a `w4-service/v1` fixture document; returns (cases_passed, failures).
pub fn run_service_doc(path: &Path) -> (usize, Vec<String>) {
    let text = std::fs::read_to_string(path)
        .unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
    let doc: Value = serde_json::from_str(&text)
        .unwrap_or_else(|e| panic!("parse {}: {e}", path.display()));
    assert_eq!(
        doc.get("schema").and_then(Value::as_str),
        Some("w4-service/v1"),
        "schema {}",
        path.display()
    );
    assert_eq!(doc.get("slice").and_then(Value::as_str), Some("w4"));
    let cases = doc
        .get("cases")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut passed = 0usize;
    let mut failures = Vec::new();
    for case in &cases {
        let id = case.get("id").and_then(Value::as_str).unwrap_or("<no-id>");
        let kind = case.get("kind").and_then(Value::as_str).unwrap_or("");
        let expect = case.get("expect").cloned().unwrap_or(Value::Null);
        if kind == "pure" {
            let actual = run_pure(case);
            let mut expected_full = Map::new();
            expected_full.insert(
                "id".to_string(),
                case.get("id").cloned().unwrap_or(Value::Null),
            );
            if let Value::Object(emap) = &expect {
                for (k, v) in emap {
                    expected_full.insert(k.clone(), v.clone());
                }
            }
            let expected = Value::Object(expected_full);
            if strict_equal(&actual, &expected) {
                passed += 1;
            } else {
                failures.push(format!(
                    "[{id}] pure mismatch: {}",
                    describe_mismatch(&expected, &actual)
                ));
            }
            continue;
        }
        let actual = match run_service_case(case) {
            Ok(v) => v,
            Err(msg) => {
                failures.push(format!("[{id}] harness error: {msg}"));
                continue;
            }
        };
        let mut case_ok = true;
        let mut msgs: Vec<String> = Vec::new();
        let exp_results = expect.get("results").cloned().unwrap_or(Value::Null);
        let act_results = actual.get("results").cloned().unwrap_or(Value::Null);
        if !strict_equal(&exp_results, &act_results) {
            case_ok = false;
            msgs.push(format!(
                "results: {}",
                describe_mismatch(&exp_results, &act_results)
            ));
        }
        if let Some(exp_state) = expect.get("final_state") {
            let act_state = actual.get("final_state").cloned().unwrap_or(Value::Null);
            if !json_equal_ignore_object_order(exp_state, &act_state) {
                case_ok = false;
                msgs.push(format!(
                    "final_state: got {act_state} expected {exp_state}"
                ));
            }
        }
        if let Some(exp_calls) = expect.get("db_calls") {
            let act_calls = actual.get("db_calls").cloned().unwrap_or(Value::Null);
            if !strict_equal(exp_calls, &act_calls) {
                case_ok = false;
                msgs.push(format!(
                    "db_calls: {}",
                    describe_mismatch(exp_calls, &act_calls)
                ));
            }
        }
        if let Some(exp_count) = expect.get("db_calls_count") {
            let act_count = actual.get("db_calls_count").cloned().unwrap_or(Value::Null);
            if !strict_equal(exp_count, &act_count) {
                case_ok = false;
                msgs.push(format!("db_calls_count: got {act_count} expected {exp_count}"));
            }
            for key in ["db_calls_head", "db_calls_tail"] {
                let e = expect.get(key).cloned().unwrap_or(Value::Null);
                let a = actual.get(key).cloned().unwrap_or(Value::Null);
                if !strict_equal(&e, &a) {
                    case_ok = false;
                    msgs.push(format!("{key}: {}", describe_mismatch(&e, &a)));
                }
            }
        }
        if case_ok {
            passed += 1;
        } else {
            failures.push(format!("[{id}] {}", msgs.join(" || ")));
        }
    }
    (passed, failures)
}

/// Run an HTTP fixture case (used for extra W4 parity assertions).
pub fn assert_http_case(case: &CaseSpec) -> Result<(), String> {
    super::assert_case(case)
}
