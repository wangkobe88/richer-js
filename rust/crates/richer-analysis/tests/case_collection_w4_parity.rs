//! Cross-check `richer-analysis::case_collection` against the existing W4 JS
//! oracle fixtures (`rust/fixtures/web/w4/case_service_fake_db.json` +
//! `case_sync_serial.json`, 150 cases). The core is the shared implementation
//! extracted for M3-T9; running the W4 fixtures through it pins CRUD / tags /
//! list / syncStatus / sync executor semantics to the JS baseline.

use std::path::PathBuf;

use richer_analysis::case_collection::fake::{FakeCaseRepo, RepoCall};
use richer_analysis::case_collection::{
    build_token_meta_snapshot, normalize_tag, normalize_tags, normalize_token_address, CaseCollectionError,
    CaseCollectionLogger, CaseCollectionService, CASE_PLATFORMS, SYNC_EVENT_LIMIT,
    SYNC_MAX_ROWS_PER_RUN, SYNC_TICK_PAGE, TAG_ADDR_BATCH, TAG_MAX_LEN,
};
use richer_analysis::strategy_library::canonical_json;
use richer_core::FixedClock;
use richer_strategy::JsVal;
use serde_json::Value;

const CLOCK_MS: f64 = 1798156800000.0;

fn w4_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/web/w4")
}

fn canon(v: &JsVal) -> String {
    canonical_json(v)
}

fn check_eq(id: &str, label: &str, expected: &JsVal, actual: &JsVal, failures: &mut Vec<String>) {
    let e = canon(expected);
    let a = canon(actual);
    if e != a {
        failures.push(format!(
            "[{id}] {label} mismatch:\n  expected {}\n  actual   {}",
            truncate(&e, 1800),
            truncate(&a, 1800)
        ));
    }
}

fn truncate(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        let t: String = s.chars().take(n).collect();
        format!("{t}…")
    }
}

fn jval_of(v: Option<&Value>) -> JsVal {
    match v {
        None => JsVal::Undefined,
        Some(x) => JsVal::from_json_value(x),
    }
}

fn parse_error(v: &Value) -> richer_analysis::case_collection::RepoError {
    match v {
        Value::String(s) => richer_analysis::case_collection::RepoError::new(s.clone()),
        Value::Object(m) => richer_analysis::case_collection::RepoError {
            message: m
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            code: m.get("code").and_then(Value::as_str).map(str::to_string),
        },
        other => richer_analysis::case_collection::RepoError::new(other.to_string()),
    }
}

fn build_repo(case: &Value) -> Result<FakeCaseRepo, String> {
    let id = case.get("id").and_then(Value::as_str).unwrap_or("");
    let mut repo = FakeCaseRepo::new();
    if let Some(Value::Object(tables)) = case.get("state") {
        for (table, rows) in tables {
            let list = match rows {
                Value::Array(items) => items.iter().map(|r| JsVal::from_json_value(r)).collect(),
                Value::Null => Vec::new(),
                other => return Err(format!("state[{table}] 非数组: {other}")),
            };
            repo.tables.insert(table.clone(), list);
        }
    }
    if let Some(Value::Object(errors)) = case.get("errors") {
        for (key, val) in errors {
            let mapped = match key.as_str() {
                k if k.ends_with(".count_head") => {
                    format!("{}:select", k.trim_end_matches(".count_head"))
                }
                k => {
                    let (t, op) = k.rsplit_once('.').ok_or_else(|| format!("bad err key {k}"))?;
                    format!("{t}:{op}")
                }
            };
            match val {
                Value::Array(seq) => {
                    let specs = seq
                        .iter()
                        .map(|item| if item.is_null() { None } else { Some(parse_error(item)) })
                        .collect();
                    repo.set_error_seq(&mapped, specs);
                }
                other => repo.set_error(&mapped, parse_error(other)),
            }
        }
    }
    if let Some(Value::Object(responses)) = case.get("responses") {
        for (key, val) in responses {
            let (table, op) = key.rsplit_once('.').ok_or_else(|| format!("bad resp key {key}"))?;
            if op == "select" {
                let rows_val = val.get("rows").and_then(Value::as_array).cloned().unwrap_or_default();
                let rows: Vec<JsVal> = rows_val.iter().map(JsVal::from_json_value).collect();
                let count = val.get("count").and_then(Value::as_i64);
                repo.set_select_response(&format!("{table}:select"), rows, count);
            }
        }
    }
    if id == "w4-sync-guard-200k-rows" {
        repo.store_upserts = false;
        repo.record_payloads = false;
    }
    Ok(repo)
}

fn filter_op_name(op: &str) -> &str {
    op
}

fn call_to_w4(call: &RepoCall) -> JsVal {
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    match call {
        RepoCall::Select(spec) => {
            let op = if spec.head { "count_head" } else { "select" };
            entries.push(("table".into(), JsVal::str(spec.table.clone())));
            entries.push(("op".into(), JsVal::str(op)));
            entries.push(("columns".into(), JsVal::str(spec.columns.clone())));
            entries.push(("filters".into(), filters_to_json_impl(&spec.filters, spec.order.as_ref())));
            if spec.count_exact {
                entries.push(("count".into(), JsVal::str("exact")));
            }
            if let Some(limit) = spec.limit {
                entries.push(("limit".into(), JsVal::Number(limit as f64)));
            }
            match spec.mode {
                richer_analysis::case_collection::SelectMode::Single => {
                    entries.push(("single".into(), JsVal::str("single")));
                }
                richer_analysis::case_collection::SelectMode::MaybeSingle => {
                    entries.push(("single".into(), JsVal::str("maybeSingle")));
                }
                _ => {}
            }
            entries.push(("body".into(), JsVal::Null));
        }
        RepoCall::Insert(spec) => {
            entries.push(("table".into(), JsVal::str(spec.table.clone())));
            entries.push(("op".into(), JsVal::str("insert")));
            if let Some(cols) = &spec.returning {
                entries.push(("columns".into(), JsVal::str(cols.clone())));
            }
            entries.push(("filters".into(), JsVal::array(Vec::new())));
            if spec.mode == richer_analysis::case_collection::SelectMode::Single {
                entries.push(("single".into(), JsVal::str("single")));
            }
            let body = if spec.object_body {
                spec.rows.first().cloned().unwrap_or(JsVal::Null)
            } else {
                JsVal::array(spec.rows.clone())
            };
            entries.push(("body".into(), body));
        }
        RepoCall::Upsert(spec) => {
            entries.push(("table".into(), JsVal::str(spec.table.clone())));
            entries.push(("op".into(), JsVal::str("upsert")));
            entries.push(("filters".into(), JsVal::array(Vec::new())));
            let body = if spec.object_body {
                spec.rows.first().cloned().unwrap_or(JsVal::Null)
            } else {
                JsVal::array(spec.rows.clone())
            };
            entries.push(("body".into(), body));
        }
        RepoCall::Update(spec) => {
            entries.push(("table".into(), JsVal::str(spec.table.clone())));
            entries.push(("op".into(), JsVal::str("update")));
            if let Some(cols) = &spec.returning {
                entries.push(("columns".into(), JsVal::str(cols.clone())));
            }
            entries.push(("filters".into(), filters_to_json_impl(&spec.filters, None)));
            if spec.mode == richer_analysis::case_collection::SelectMode::Single {
                entries.push(("single".into(), JsVal::str("single")));
            }
            entries.push(("body".into(), spec.values.clone()));
        }
        RepoCall::Delete(table, filters) => {
            entries.push(("table".into(), JsVal::str(table.clone())));
            entries.push(("op".into(), JsVal::str("delete")));
            entries.push(("filters".into(), filters_to_json_impl(filters, None)));
            entries.push(("body".into(), JsVal::Null));
        }
    }
    JsVal::object_from(entries)
}

fn filters_to_json_impl(
    filters: &richer_analysis::case_collection::QueryFilters,
    order: Option<&(String, bool)>,
) -> JsVal {
    use richer_analysis::case_collection::Filter;
    let mut out: Vec<JsVal> = Vec::new();
    for op in &filters.ops {
        let (name, col, val) = match op {
            Filter::Eq(c, v) => ("eq", c, v.clone()),
            Filter::Gt(c, v) => ("gt", c, v.clone()),
            Filter::Gte(c, v) => ("gte", c, v.clone()),
            Filter::Lt(c, v) => ("lt", c, v.clone()),
            Filter::Lte(c, v) => ("lte", c, v.clone()),
            Filter::In(c, vs) => ("in", c, JsVal::array(vs.clone())),
        };
        out.push(JsVal::array(vec![
            JsVal::str(filter_op_name(name)),
            JsVal::str(col.clone()),
            val,
        ]));
    }
    if let Some((col, asc)) = order {
        out.push(JsVal::array(vec![
            JsVal::str("order"),
            JsVal::str(col.clone()),
            JsVal::str(if *asc { "asc" } else { "desc" }),
        ]));
    }
    JsVal::array(out)
}

fn brief_call(call: &JsVal) -> JsVal {
    let mut out: Vec<(String, JsVal)> = Vec::new();
    for key in ["table", "op", "columns", "filters", "limit", "single"] {
        let v = call.prop(key);
        if !matches!(v, JsVal::Undefined) && !matches!(v, JsVal::Null) {
            out.push((key.to_string(), v));
        }
    }
    JsVal::object_from(out)
}

/// Move `order` filter entries to the end (relative position differs between
/// JS builder call order and our typed SelectSpec.order; semantic set is equal).
fn normalize_calls(v: &JsVal) -> JsVal {
    let items = match v.as_array() {
        Some(a) => a,
        None => return v.clone(),
    };
    let mut out: Vec<JsVal> = Vec::with_capacity(items.len());
    for call in items {
        let mut entries: Vec<(String, JsVal)> = Vec::new();
        for (k, val) in call.own_entries() {
            if k == "filters" {
                if let Some(filters) = val.as_array() {
                    let mut non_order = Vec::new();
                    let mut orders = Vec::new();
                    for f in filters {
                        let is_order = f
                            .as_array()
                            .and_then(|a| a.first())
                            .map(|x| x.as_str() == Some("order"))
                            .unwrap_or(false);
                        if is_order {
                            orders.push(f.clone());
                        } else {
                            non_order.push(f.clone());
                        }
                    }
                    non_order.extend(orders);
                    entries.push((k, JsVal::array(non_order)));
                    continue;
                }
            }
            entries.push((k, val));
        }
        out.push(JsVal::object_from(entries));
    }
    JsVal::array(out)
}

fn err_outcome(err: &CaseCollectionError) -> JsVal {
    let mut entries = vec![
        ("ok".to_string(), JsVal::Bool(false)),
        (
            "status".to_string(),
            match err.status {
                Some(s) => JsVal::Number(s as f64),
                None => JsVal::Null,
            },
        ),
        ("message".to_string(), JsVal::str(err.message.clone())),
    ];
    entries.shrink_to_fit();
    JsVal::object_from(entries)
}

fn ok_outcome(data: JsVal) -> JsVal {
    JsVal::object_pairs([
        ("ok", JsVal::Bool(true)),
        ("data", data),
    ])
}

fn run_pure_case(case: &Value) -> JsVal {
    let id = case.get("id").and_then(Value::as_str).unwrap_or("");
    let fn_name = case.get("fn").and_then(Value::as_str).unwrap_or("");
    let args: Vec<JsVal> = case
        .get("args")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(JsVal::from_json_value).collect())
        .unwrap_or_default();
    let arg = |i: usize| args.get(i).cloned().unwrap_or(JsVal::Undefined);
    let res: Result<JsVal, CaseCollectionError> = match fn_name {
        "constants" => Ok(JsVal::object_pairs([
            (
                "CASE_PLATFORMS",
                JsVal::array(CASE_PLATFORMS.iter().map(|s| JsVal::str(*s)).collect()),
            ),
            ("SYNC_TICK_PAGE", JsVal::Number(SYNC_TICK_PAGE as f64)),
            ("SYNC_EVENT_LIMIT", JsVal::Number(SYNC_EVENT_LIMIT as f64)),
            ("SYNC_MAX_ROWS_PER_RUN", JsVal::Number(SYNC_MAX_ROWS_PER_RUN)),
            ("TAG_MAX_LEN", JsVal::Number(TAG_MAX_LEN as f64)),
            ("TAG_ADDR_BATCH", JsVal::Number(TAG_ADDR_BATCH as f64)),
        ])),
        "normalizeTokenAddress" => normalize_token_address(Some(&arg(0))).map(JsVal::str),
        "validateCollectionInput" => {
            let a = arg(0);
            let name = a.prop("name");
            let desc = a.prop("description");
            richer_analysis::case_collection::validate_collection_input(Some(&name), Some(&desc))
                .map(|(n, d)| {
                    JsVal::object_pairs([("name", JsVal::str(n)), ("description", JsVal::str(d))])
                })
        }
        "normalizeTag" => normalize_tag(Some(&arg(0))).map(JsVal::str),
        "normalizeTags" => normalize_tags(Some(&arg(0)))
            .map(|v| JsVal::array(v.into_iter().map(JsVal::str).collect())),
        "buildTokenMetaSnapshot" => Ok(build_token_meta_snapshot(&arg(0))),
        other => panic!("[{id}] unknown pure fn {other}"),
    };
    match res {
        Ok(v) => JsVal::object_pairs([("ok", JsVal::Bool(true)), ("value", v)]),
        Err(e) => err_outcome(&e),
    }
}

struct CaptureLogger(Vec<String>);
impl CaseCollectionLogger for CaptureLogger {
    fn info(&mut self, message: &str) {
        self.0.push(format!("INFO {message}"));
    }
    fn warn(&mut self, message: &str) {
        self.0.push(format!("WARN {message}"));
    }
}

fn run_service_case(case: &Value) -> Result<JsVal, String> {
    let repo = build_repo(case)?;
    let id = case.get("id").and_then(Value::as_str).unwrap_or("");
    let clock_ms = case
        .get("clock_ms")
        .and_then(Value::as_f64)
        .unwrap_or(CLOCK_MS);
    let clock = FixedClock::new(clock_ms);
    let mut svc = CaseCollectionService::new(&clock);
    let mut repo = repo;
    let mut logger = CaptureLogger(Vec::new());
    let steps: Vec<JsVal> = case
        .get("steps")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(JsVal::from_json_value).collect())
        .unwrap_or_default();
    let mut results: Vec<JsVal> = Vec::new();
    for step in &steps {
        let op = step.prop("op").js_to_string();
        let args = step.prop("args");
        let outcome = match op.as_str() {
            "list" => svc.list(&mut repo).map(JsVal::array).map_err(|e| e),
            "create" => {
                let input = args.prop("input");
                let name = input.prop("name");
                let desc = input.prop("description");
                svc.create(&mut repo, Some(&name), Some(&desc))
            }
            "update" => {
                let id_v = args.prop("id");
                let input = args.prop("input");
                let name = input.prop("name");
                let desc = input.prop("description");
                svc.update(&mut repo, &id_v, Some(&name), Some(&desc))
            }
            "remove" => {
                let id_v = args.prop("id");
                svc.remove(&mut repo, &id_v)
            }
            "getDetail" => {
                let id_v = args.prop("id");
                svc.get_detail(&mut repo, &id_v)
            }
            "addToken" => {
                let cid = args.prop("collectionId");
                let input = args.prop("input");
                let addr = input.prop("tokenAddress");
                let note = input.prop("note");
                let tags = input.prop("tags");
                svc.add_token(&mut repo, &cid, Some(&addr), Some(&note), Some(&tags))
            }
            "updateTokenNote" => {
                let cid = args.prop("collectionId");
                let addr = args.prop("tokenAddress");
                let note = args.prop("input").prop("note");
                svc.update_token_note(&mut repo, &cid, Some(&addr), Some(&note))
            }
            "removeToken" => {
                let cid = args.prop("collectionId");
                let addr = args.prop("tokenAddress");
                svc.remove_token(&mut repo, &cid, Some(&addr))
            }
            "getTagsForToken" => {
                let addr = args.prop("tokenAddress");
                svc.get_tags_for_token(&mut repo, Some(&addr))
                    .map(JsVal::array)
            }
            "addTokenTag" => {
                let addr = args.prop("tokenAddress");
                let tag = args.prop("input").prop("tag");
                svc.add_token_tag(&mut repo, Some(&addr), Some(&tag))
            }
            "removeTokenTag" => {
                let addr = args.prop("tokenAddress");
                let tag = args.prop("tag");
                svc.remove_token_tag(&mut repo, Some(&addr), Some(&tag))
            }
            "listTags" => svc.list_tags(&mut repo).map(JsVal::array),
            "findTokensByTag" => {
                let tag = args.prop("tag");
                svc.find_tokens_by_tag(&mut repo, Some(&tag))
            }
            "getCollectionTags" => {
                let id_v = args.prop("id");
                svc.get_collection_tags(&mut repo, &id_v)
            }
            "syncStatus" => {
                let id_v = args.prop("id");
                svc.sync_status(&mut repo, &id_v)
            }
            "listDerivedExperiments" => {
                let id_v = args.prop("id");
                svc.list_derived_experiments(&mut repo, &id_v)
                    .map(JsVal::array)
            }
            "enqueueSyncMany" => {
                let items = args.prop("items");
                let mut res: Vec<JsVal> = Vec::new();
                if let Some(list) = items.as_array() {
                    for pair in list {
                        let cid = pair.prop("0");
                        let addr = pair.prop("1");
                        let r = svc.enqueue_sync(cid, &addr.js_to_string());
                        res.push(r.to_json());
                    }
                }
                let running = svc
                    .running_snapshot()
                    .into_iter()
                    .map(JsVal::str)
                    .collect();
                Ok(JsVal::object_pairs([
                    ("results", JsVal::array(res)),
                    ("running", JsVal::array(running)),
                ]))
            }
            "awaitChain" => {
                svc.drain_queue(&mut repo, &mut logger);
                Ok(JsVal::object_pairs([(
                    "settled",
                    JsVal::Bool(true),
                )]))
            }
            "enqueueSyncAll" => {
                let id_v = args.prop("id");
                svc.enqueue_sync_all(&mut repo, &id_v)
            }
            other => return Err(format!("[{id}] unknown service op {other}")),
        };
        match outcome {
            Ok(data) => results.push(ok_outcome(data)),
            Err(err) => results.push(err_outcome(&err)),
        }
    }
    let mut out = vec![("results".to_string(), JsVal::array(results))];
    let capture_state = case
        .get("capture_state")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    if capture_state {
        let mut table_entries: Vec<(String, JsVal)> = Vec::new();
        for (table, rows) in &repo.tables {
            table_entries.push((table.clone(), JsVal::array(rows.clone())));
        }
        out.push(("final_state".to_string(), JsVal::object_from(table_entries)));
    }
    let calls: Vec<JsVal> = repo.calls.iter().map(call_to_w4).collect();
    if case.get("db_calls_mode").and_then(Value::as_str) == Some("summary") {
        out.push((
            "db_calls_count".to_string(),
            JsVal::Number(calls.len() as f64),
        ));
        let head: Vec<JsVal> = calls.iter().take(6).map(brief_call).collect();
        let tail: Vec<JsVal> = calls
            .iter()
            .rev()
            .take(6)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .map(brief_call)
            .collect();
        out.push(("db_calls_head".to_string(), JsVal::array(head)));
        out.push(("db_calls_tail".to_string(), JsVal::array(tail)));
    } else {
        out.push(("db_calls".to_string(), JsVal::array(calls)));
    }
    Ok(JsVal::object_from(out))
}

#[test]
fn w4_case_service_pure_parity() {
    let path = w4_dir().join("case_service_fake_db.json");
    let text = std::fs::read_to_string(&path).expect("read case_service_fake_db.json");
    let doc: Value = serde_json::from_str(&text).expect("parse");
    let cases = doc["cases"].as_array().expect("cases");
    let mut failures: Vec<String> = Vec::new();
    let mut count = 0usize;
    for case in cases {
        if case.get("kind").and_then(Value::as_str) != Some("pure") {
            continue;
        }
        count += 1;
        let id = case["id"].as_str().unwrap_or("");
        let actual = run_pure_case(case);
        let expected = jval_of(case.get("expect"));
        check_eq(id, "pure", &expected, &actual, &mut failures);
    }
    assert_eq!(count, 57, "expected 57 pure cases");
    assert!(
        failures.is_empty(),
        "W4 pure parity failures ({}):\n{}",
        failures.len(),
        failures.join("\n\n")
    );
}

#[test]
fn w4_case_service_fixtures_parity() {
    let mut failures: Vec<String> = Vec::new();
    let mut total = 0usize;
    for name in ["case_service_fake_db.json", "case_sync_serial.json"] {
        let path = w4_dir().join(name);
        let text = std::fs::read_to_string(&path).expect("read fixture");
        let doc: Value = serde_json::from_str(&text).expect("parse");
        let cases = doc["cases"].as_array().expect("cases");
        for case in cases {
            if case.get("kind").and_then(Value::as_str) != Some("service") {
                continue;
            }
            total += 1;
            let id = case["id"].as_str().unwrap_or("");
            let actual = match run_service_case(case) {
                Ok(v) => v,
                Err(msg) => {
                    failures.push(msg);
                    continue;
                }
            };
            let expect = &case["expect"];
            check_eq(id, "results", &jval_of(expect.get("results")), &actual.prop("results"), &mut failures);
            if expect.get("final_state").is_some() {
                check_eq(
                    id,
                    "final_state",
                    &jval_of(expect.get("final_state")),
                    &actual.prop("final_state"),
                    &mut failures,
                );
            }
            if expect.get("db_calls").is_some() {
                let e = normalize_calls(&jval_of(expect.get("db_calls")));
                let a = normalize_calls(&actual.prop("db_calls"));
                check_eq(id, "db_calls", &e, &a, &mut failures);
            }
            if expect.get("db_calls_count").is_some() {
                check_eq(
                    id,
                    "db_calls_count",
                    &jval_of(expect.get("db_calls_count")),
                    &actual.prop("db_calls_count"),
                    &mut failures,
                );
                let norm_brief = |v: JsVal| -> JsVal {
                    let arr = v.as_array().map(|a| a.iter().map(|c| {
                        let mut entries = Vec::new();
                        for (k, val) in c.own_entries() {
                            if k == "filters" {
                                let nf = normalize_calls(&JsVal::array(vec![JsVal::object_pairs([("filters", val)])]));
                                entries.push((k, nf.prop("0").prop("filters")));
                            } else {
                                entries.push((k, val));
                            }
                        }
                        JsVal::object_from(entries)
                    }).collect::<Vec<_>>()).unwrap_or_default();
                    JsVal::array(arr)
                };
                check_eq(
                    id,
                    "db_calls_head",
                    &norm_brief(jval_of(expect.get("db_calls_head"))),
                    &norm_brief(actual.prop("db_calls_head")),
                    &mut failures,
                );
                check_eq(
                    id,
                    "db_calls_tail",
                    &norm_brief(jval_of(expect.get("db_calls_tail"))),
                    &norm_brief(actual.prop("db_calls_tail")),
                    &mut failures,
                );
            }
        }
    }
    assert_eq!(total, 93, "expected 93 service cases");
    assert!(
        failures.is_empty(),
        "W4 service parity failures ({}):\n{}",
        failures.len(),
        failures.join("\n\n")
    );
}
