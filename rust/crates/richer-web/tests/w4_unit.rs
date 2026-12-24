//! W4 unit tests: pure validators, DB call shapes (headers/filters/order/
//! limits/count_head/upsert conflict options), sync worker serialization +
//! concurrency, lease/sweep, watermark resume, 200k guard, W2 shared detail,
//! route precedence, error mapping, undefined-vs-null, clock injection.

use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use richer_core::time::FixedClock;
use richer_web::app::{WebApp, WebAppState};
use richer_web::config::{KeySource, WebEnv};
use richer_web::db::{DbCall, DbError, DbResponse, FakeDb, WebDb};
use richer_web::fs::{RealFs, WebRoots};
use richer_web::http::Request;
use richer_web::logger::MemoryLogger;
use richer_web::time_fmt::WebClock;
use richer_web::w4::service::{
    self, build_token_meta_snapshot, normalize_tag, normalize_tags, normalize_token_address,
    validate_collection_input, CASE_PLATFORMS, LIST_PAGE_ROWS, LIST_TOKENS_LIMIT, SYNC_EVENT_LIMIT,
    SYNC_LEASE_MS, SYNC_MAX_ROWS_PER_RUN, SYNC_TICK_PAGE, TAG_ADDR_BATCH, TAG_MAX_LEN,
};
use richer_web::w4::sync::{self, CaseSyncRunner};

const NOW_MS: i64 = 1_798_156_800_000; // 2026-12-25T00:00:00.000Z
const NOW_ISO: &str = "2026-12-25T00:00:00.000Z";
const A1: &str = "0x0000000000000000000000000000000000000001";
const A2: &str = "0x0000000000000000000000000000000000000002";
const A3: &str = "0x0000000000000000000000000000000000000003";

fn env() -> WebEnv {
    WebEnv::from_pairs([
        ("SUPABASE_URL".to_string(), Some("http://127.0.0.1:9".to_string())),
        ("SUPABASE_SERVICE_KEY".to_string(), Some("svc-key".to_string())),
    ])
}

struct Built {
    app: WebApp,
    state: WebAppState,
    db: Arc<FakeDb>,
}

fn build(state: Value, errors: Value, responses: Option<Value>, now_ms: i64) -> Built {
    let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(now_ms));
    let db = Arc::new(
        FakeDb::from_fixture_full(Some(&state), Some(&errors), responses.as_ref()).expect("fake"),
    );
    let st = WebAppState::new(
        clock,
        env(),
        db.clone(),
        Arc::new(RealFs),
        Arc::new(MemoryLogger::new()),
        WebRoots::default_repo_root(),
    );
    Built {
        app: WebApp::new(st.clone()),
        state: st,
        db,
    }
}

fn build_with_db(_state: Value, db: Arc<dyn WebDb>, now_ms: i64) -> WebAppState {
    let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(now_ms));
    WebAppState::new(
        clock,
        env(),
        db,
        Arc::new(RealFs),
        Arc::new(MemoryLogger::new()),
        WebRoots::default_repo_root(),
    )
    .with_case_boot_at(NOW_ISO.to_string())
}

fn req(method: &str, target: &str, body: Option<Value>) -> Request {
    let mut r = Request::new(method, target);
    if let Some(b) = body {
        let bytes = serde_json::to_vec(&b).expect("json");
        r.set_header("content-type", "application/json");
        r.declared_len = Some(bytes.len());
        r.body = bytes;
    }
    r
}

fn raw_req(method: &str, target: &str, raw: &str) -> Request {
    let mut r = Request::new(method, target);
    r.set_header("content-type", "application/json");
    r.declared_len = Some(raw.len());
    r.body = raw.as_bytes().to_vec();
    r
}

fn body_json(resp: &richer_web::Response) -> Value {
    serde_json::from_slice(&resp.body).expect("json body")
}

fn body_text(resp: &richer_web::Response) -> String {
    String::from_utf8(resp.body.clone()).expect("utf8 body")
}

fn col(id: &str) -> Value {
    json!({
        "id": id, "name": format!("Name {id}"), "description": "d",
        "created_at": "2026-12-25T00:00:00.000Z", "updated_at": "2026-12-25T00:10:00.000Z"
    })
}

fn member(addr: &str, over: Value) -> Value {
    let mut row = json!({
        "id": "m1", "collection_id": "c1", "token_address": addr, "platform": "fourmeme",
        "note": "", "token_meta": {"payload": {}, "blockTimeIso": null, "sourceEventId": null, "platform": "fourmeme"},
        "sync_state": "pending", "sync_error": null, "sync_started_at": null,
        "tick_count": 0, "event_count": 0, "tick_watermark_id": 0, "event_watermark_id": 0,
        "last_synced_at": null, "added_at": "2026-12-25T00:00:01.000Z"
    });
    if let (Some(map), Value::Object(over_map)) = (row.as_object_mut(), over) {
        for (k, v) in over_map {
            map.insert(k, v);
        }
    }
    row
}

fn tick(id: i64, addr: &str, tx: &str) -> Value {
    json!({
        "id": id, "token_address": addr, "tx_hash": tx, "log_index": 0, "trade_type": "buy",
        "trader_address": "0xt", "sender_address": "0xs", "price_bnb": "0.001", "price_usd": "0.6",
        "bnb_amount": "0.01", "token_amount": "1000", "price_outlier": false,
        "block_number": 1000, "block_time": NOW_ISO, "received_at": NOW_ISO,
        "platform": "fourmeme", "quote_token": null
    })
}

fn create_event(id: i64, addr: &str) -> Value {
    json!({
        "id": id, "token_address": addr, "platform": "fourmeme", "kind": "token_create",
        "payload": {"name": "Token"}, "block_time": NOW_ISO
    })
}

#[test]
fn pure_validators_and_constants() {
    assert_eq!(SYNC_TICK_PAGE, 500);
    assert_eq!(SYNC_EVENT_LIMIT, 1000);
    assert_eq!(SYNC_MAX_ROWS_PER_RUN, 200000.0);
    assert_eq!(SYNC_LEASE_MS, 600000.0);
    assert_eq!(LIST_PAGE_ROWS, 1000);
    assert_eq!(LIST_TOKENS_LIMIT, 10000);
    assert_eq!(TAG_MAX_LEN, 40);
    assert_eq!(TAG_ADDR_BATCH, 50);
    assert_eq!(CASE_PLATFORMS, ["fourmeme", "flap", "gang"]);

    assert_eq!(
        normalize_token_address(Some(&json!("  0xABCDEF0123456789ABCDEF0123456789ABCDEF01  "))).unwrap(),
        "0xabcdef0123456789abcdef0123456789abcdef01"
    );
    assert_eq!(
        normalize_token_address(Some(&json!([A1]))).unwrap(),
        A1,
        "String(array) coercion"
    );
    let e = normalize_token_address(None).unwrap_err();
    assert_eq!(e.status, Some(400));
    assert_eq!(e.message, "tokenAddress 形状非法（须 0x + 40 位 hex）: undefined");
    let e = normalize_token_address(Some(&json!(0))).unwrap_err();
    assert_eq!(e.message, "tokenAddress 形状非法（须 0x + 40 位 hex）: 0");
    let e = normalize_token_address(Some(&json!({"a": 1}))).unwrap_err();
    assert!(e.message.ends_with(": [object Object]"));

    let (name, desc) = validate_collection_input(Some(&json!("  N  ")), Some(&json!(12))).unwrap();
    assert_eq!((name.as_str(), desc.as_str()), ("N", "12"));
    let (_, desc) = validate_collection_input(Some(&json!("N")), None).unwrap();
    assert_eq!(desc, "");
    let (_, desc) = validate_collection_input(Some(&json!("N")), Some(&Value::Null)).unwrap();
    assert_eq!(desc, "");
    assert_eq!(
        validate_collection_input(Some(&json!(12)), None).unwrap_err().message,
        "name 必填（非空字符串）"
    );
    assert_eq!(
        validate_collection_input(Some(&json!("   ")), None).unwrap_err().message,
        "name 必填（非空字符串）"
    );
    assert_eq!(
        validate_collection_input(Some(&json!("a".repeat(121))), None).unwrap_err().message,
        "name 过长（≤120 字符）"
    );
    assert!(validate_collection_input(Some(&json!("a".repeat(120))), None).is_ok());
    assert!(
        validate_collection_input(Some(&json!("😀".repeat(61))), None).is_err(),
        "UTF-16 length counts astral chars as 2"
    );

    assert_eq!(normalize_tag(Some(&json!("  hello  "))).unwrap(), "hello");
    assert_eq!(
        normalize_tag(Some(&json!(5))).unwrap_err().message,
        "tag 必填（字符串）"
    );
    assert_eq!(
        normalize_tag(Some(&json!("   "))).unwrap_err().message,
        "tag 必填（非空字符串）"
    );
    assert_eq!(
        normalize_tag(Some(&json!("a".repeat(41)))).unwrap_err().message,
        format!("tag 过长（≤40 字符）: {}…", "a".repeat(20))
    );
    assert_eq!(
        normalize_tag(Some(&json!("😀".repeat(21)))).unwrap_err().message,
        format!("tag 过长（≤40 字符）: {}…", "😀".repeat(10))
    );
    assert_eq!(
        normalize_tag(Some(&json!("a\u{0}b"))).unwrap_err().message,
        "tag 含控制字符（非法）"
    );
    assert_eq!(
        normalize_tag(Some(&json!("a\u{7f}b"))).unwrap_err().message,
        "tag 含控制字符（非法）"
    );
    assert_eq!(normalize_tags(Some(&json!([" a ", "b", "a"]))).unwrap(), vec!["a", "b"]);
    assert_eq!(normalize_tags(Some(&json!("a, b ,a"))).unwrap(), vec!["a", "b"]);
    assert!(normalize_tags(Some(&json!("   "))).unwrap().is_empty());
    assert!(normalize_tags(None).unwrap().is_empty());
    assert_eq!(
        normalize_tags(Some(&json!("a,,b"))).unwrap_err().message,
        "tag 必填（非空字符串）"
    );
    assert_eq!(
        normalize_tags(Some(&json!(["a", 1]))).unwrap_err().message,
        "tag 必填（字符串）"
    );

    let meta = build_token_meta_snapshot(&json!({
        "id": "12", "platform": "flap", "payload": {"x": 1}, "block_time": "2026-01-01T00:00:00Z"
    }));
    assert_eq!(meta["sourceEventId"], json!(12));
    assert_eq!(meta["platform"], json!("flap"));
    let meta = build_token_meta_snapshot(&json!({"id": "abc"}));
    assert_eq!(meta["sourceEventId"], Value::Null, "Number(NaN) JSON null");
    assert_eq!(meta["payload"], json!({}));
    assert_eq!(meta["platform"], json!("fourmeme"));
    let meta = build_token_meta_snapshot(&json!({"id": 0, "platform": "", "block_time": ""}));
    assert_eq!(meta["sourceEventId"], json!(0));
    assert_eq!(meta["blockTimeIso"], Value::Null);
}

#[test]
fn list_query_shapes_and_keyset_paging() {
    let b = build(json!({}), json!({}), None, NOW_MS);
    let resp = b.app.handle(req("GET", "/api/case-collections", None));
    assert_eq!(resp.status, 200);
    assert_eq!(body_json(&resp), json!({"success": true, "data": []}));
    let calls = b.db.calls();
    assert_eq!(calls.len(), 3);
    // 1) one-shot sweep update
    assert_eq!(calls[0].table, "case_collection_tokens");
    assert_eq!(calls[0].op, "update");
    assert_eq!(
        calls[0].filters,
        vec![
            ("eq".to_string(), "sync_state".to_string(), json!("syncing")),
            ("lt".to_string(), "sync_started_at".to_string(), json!(NOW_ISO)),
        ]
    );
    assert_eq!(calls[0].body.as_ref().unwrap()["sync_state"], "synced".replace("synced", "failed"));
    assert_eq!(calls[0].body.as_ref().unwrap()["sync_error"], "web-server 重启中断（可重试）");
    // 2) collections ordered desc
    assert_eq!(calls[1].table, "case_collections");
    assert_eq!(calls[1].columns.as_deref(), Some("id, name, description, created_at, updated_at"));
    assert_eq!(calls[1].filters, vec![("order".to_string(), "created_at".to_string(), json!("desc"))]);
    // 3) members keyset page 1
    assert_eq!(calls[2].table, "case_collection_tokens");
    assert_eq!(calls[2].columns.as_deref(), Some("id, collection_id, sync_state, tick_count, event_count"));
    assert_eq!(calls[2].count.as_deref(), Some("exact"));
    assert_eq!(calls[2].limit, Some(1000));
    assert_eq!(calls[2].filters, vec![("order".to_string(), "id".to_string(), json!("asc"))]);

    // Second list uses the same sweep state (one-shot across service instance).
    b.app.handle(req("GET", "/api/case-collections", None));
    let calls = b.db.calls();
    assert_eq!(calls.len(), 5, "no second sweep update");
    assert_eq!(calls[3].table, "case_collections");

    let state = json!({
        "case_collections": [col("c1")],
        "case_collection_tokens": (1..=1001).map(|i| json!({
            "id": i, "collection_id": "c1", "sync_state": "synced", "tick_count": 1, "event_count": 0
        })).collect::<Vec<_>>()
    });
    let b2 = build(state, json!({}), None, NOW_MS);
    let j = body_json(&b2.app.handle(req("GET", "/api/case-collections", None)));
    assert_eq!(j["data"][0]["tokenCount"], 1001);
    assert_eq!(j["data"][0]["tickTotal"], 1001);
    let pages: Vec<_> = b2
        .db
        .calls()
        .into_iter()
        .filter(|c| c.table == "case_collection_tokens" && c.op == "select")
        .collect();
    assert_eq!(pages.len(), 2);
    assert_eq!(pages[1].filters[0], ("order".to_string(), "id".to_string(), json!("asc")));
    assert_eq!(pages[1].filters[1], ("gt".to_string(), "id".to_string(), json!(1000)));
}

#[test]
fn guard_messages_and_fail_loud() {
    let state = json!({"case_collections": [col("c1")], "case_collection_tokens": [member(A1, json!({}))]});
    let b = build(
        state.clone(),
        json!({}),
        Some(json!({"case_collection_tokens.select": {"rows": [member(A1, json!({}))], "count": 5598}})),
        NOW_MS,
    );
    let r = b.app.handle(req("GET", "/api/case-collections", None));
    assert_eq!(r.status, 500);
    assert_eq!(
        body_json(&r)["error"],
        "集合成员聚合被截断：取回 1 行 < count 5598（翻页期间成员有变动，fail-loud 不出残缺汇总）"
    );
    let b = build(
        state.clone(),
        json!({}),
        Some(json!({"case_collection_tokens.select": {"rows": [member(A1, json!({}))], "count": 10001}})),
        NOW_MS,
    );
    let r = b.app.handle(req("GET", "/api/case-collections", None));
    assert_eq!(r.status, 500);
    assert_eq!(
        body_json(&r)["error"],
        "集合成员行数 10001 超拉取上限 10000（数据形状异常，fail-loud）"
    );
    // Event count guard in sync path.
    let b = build(
        json!({"case_collections": [col("c1")], "case_collection_tokens": [member(A1, json!({}))]}),
        json!({}),
        Some(json!({"wss_events.select": {"rows": [], "count": 1001}})),
        NOW_MS,
    );
    let r = service::enqueue_sync(&b.state, json!("c1"), json!(A1));
    assert!(r.queued);
    sync::wait_idle(&b.state.case_collections);
    let rows = b.db.state_snapshot().get("case_collection_tokens").cloned().unwrap_or_default();
    assert_eq!(rows[0]["sync_state"], "failed");
    assert_eq!(rows[0]["sync_error"], "事件行 1001 超上限 1000（数据形状异常，宁拒不漏）");
}

#[test]
fn create_update_errors_and_clock_injection() {
    // create insert payload + projected response key order
    let b = build(json!({}), json!({}), None, NOW_MS);
    let r = b.app.handle(req("POST", "/api/case-collections", Some(json!({"name": "  New ", "description": " d "}))));
    assert_eq!(r.status, 201);
    let j = body_json(&r);
    assert_eq!(
        j,
        json!({"success": true, "data": {
            "id": null, "name": "New", "description": "d", "created_at": null, "updated_at": null
        }})
    );
    let calls = b.db.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].op, "insert");
    assert_eq!(calls[0].columns.as_deref(), Some("id, name, description, created_at, updated_at"));
    assert_eq!(calls[0].single.as_deref(), Some("single"));
    assert_eq!(calls[0].body, Some(json!({"name": "New", "description": "d"})));

    // validation rejects before any DB access
    let b = build(json!({}), json!({}), None, NOW_MS);
    // JSON literal null hits W1 strict JSON body parsing (500) before routing.
    let r = b.app.handle(raw_req("POST", "/api/case-collections", "null"));
    assert_eq!(r.status, 500);
    assert_eq!(
        body_json(&r)["error"],
        "Unexpected token 'n', \"null\" is not valid JSON"
    );
    assert!(b.db.calls().is_empty());
    // Array body is valid JSON; destructuring yields missing name -> 400.
    let r = b.app.handle(raw_req("POST", "/api/case-collections", "[]"));
    assert_eq!(r.status, 400);
    assert_eq!(body_json(&r)["error"], "name 必填（非空字符串）");
    assert!(b.db.calls().is_empty());

    // update uses injected clock for updated_at
    let b = build_from_clock(json!({"case_collections": [col("c1")]}), NOW_MS + 1234);
    let r = b.app.handle(req("PUT", "/api/case-collections/c1", Some(json!({"name": "N2"}))));
    assert_eq!(r.status, 200);
    let calls = b.db.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].body.as_ref().unwrap()["updated_at"], "2026-12-25T00:00:01.234Z");

    // PGRST116 on update maps to 500 更新集合失败 (not 404)
    let b = build(json!({"case_collections": [col("c1")]}), json!({}), None, NOW_MS);
    let r = b.app.handle(req("PUT", "/api/case-collections/missing", Some(json!({"name": "X"}))));
    assert_eq!(r.status, 500);
    assert_eq!(
        body_json(&r)["error"],
        "更新集合失败: JSON object requested, multiple (or no) rows returned"
    );
    // 23505 -> 409
    let b = build(
        json!({}),
        json!({"case_collections.insert": {"message": "dup", "code": "23505"}}),
        None,
        NOW_MS,
    );
    let r = b.app.handle(req("POST", "/api/case-collections", Some(json!({"name": " N "}))));
    assert_eq!(r.status, 409);
    assert_eq!(body_json(&r)["error"], "集合名已存在: N");
}

fn build_from_clock(state: Value, now_ms: i64) -> Built {
    let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(now_ms));
    let db = Arc::new(fake_db(state));
    let st = WebAppState::new(
        clock,
        env(),
        db.clone(),
        Arc::new(RealFs),
        Arc::new(MemoryLogger::new()),
        WebRoots::default_repo_root(),
    );
    Built {
        app: WebApp::new(st.clone()),
        state: st,
        db,
    }
}

fn fake_db(state: Value) -> FakeDb {
    FakeDb::from_fixture_full(Some(&state), Some(&json!({})), None).expect("fake")
}

struct BadClock;
impl WebClock for BadClock {
    fn now_ms(&self) -> f64 {
        f64::NAN
    }
}

#[test]
fn invalid_clock_update_and_sync_paths() {
    let db = Arc::new(fake_db(json!({"case_collections": [col("c1")]})));
    let st = WebAppState::new(
        Arc::new(BadClock),
        env(),
        db.clone(),
        Arc::new(RealFs),
        Arc::new(MemoryLogger::new()),
        WebRoots::default_repo_root(),
    )
    .with_case_boot_at(NOW_ISO.to_string());
    let app = WebApp::new(st);
    let r = app.handle(req("PUT", "/api/case-collections/c1", Some(json!({"name": "X"}))));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], "Invalid time value");

    // Sync: invalid clock throws before the syncing update (outside JS try) —
    // member row stays untouched, no failed update.
    let db = Arc::new(fake_db(json!({
        "case_collection_tokens": [member(A1, json!({"sync_state": "pending"}))]
    })));
    let logger = Arc::new(MemoryLogger::new());
    let runner = CaseSyncRunner::new(db.clone(), logger, Arc::new(BadClock));
    let err = runner.sync_token(&json!("c1"), A1).unwrap_err();
    assert_eq!(err, "Invalid time value");
    let calls = db.calls();
    assert_eq!(calls.len(), 1, "only member select; no syncing/failed update");
    assert_eq!(calls[0].op, "select");
}

#[test]
fn add_token_early_row_and_upsert_conflict_options() {
    let mut state = json!({
        "case_collections": [col("c1")],
        "wss_events": [
            create_event(12, A1),
            {"id": 11, "token_address": A1, "platform": "flap", "kind": "token_create",
             "payload": {"name": "Earlier"}, "block_time": "2026-12-24T23:00:00.000Z"},
        ],
        "wss_price_ticks": [tick(1, A1, "0x1")]
    });
    // Chosen token_create platform is flap (earliest) → tick query filters flap.
    state["wss_price_ticks"][0]["platform"] = json!("flap");
    let b = build(state, json!({}), None, NOW_MS);
    let r = b.app.handle(req(
        "POST",
        "/api/case-collections/c1/tokens",
        Some(json!({"tokenAddress": format!("  {}  ", A1.to_uppercase()), "note": " n ", "tags": [" a ", "b", "a"]})),
    ));
    assert_eq!(r.status, 201);
    let j = body_json(&r);
    assert_eq!(j["data"]["token_meta"]["sourceEventId"], json!(11));
    assert_eq!(j["data"]["platform"], json!("flap"));
    assert_eq!(j["data"]["note"], json!("n"));
    assert_eq!(j["data"]["sync_state"], Value::Null, "response captured before sync");
    sync::wait_idle(&b.state.case_collections);
    let calls = b.db.calls();
    let tag_upsert = calls
        .iter()
        .find(|c| c.table == "case_token_tags" && c.op == "upsert")
        .expect("tag upsert");
    assert_eq!(tag_upsert.on_conflict.as_deref(), Some("token_address,tag"));
    assert_eq!(tag_upsert.ignore_duplicates, Some(true));
    assert_eq!(
        tag_upsert.body,
        Some(json!([
            {"token_address": A1, "tag": "a"},
            {"token_address": A1, "tag": "b"}
        ]))
    );
    let tick_upsert = calls
        .iter()
        .find(|c| c.table == "case_ticks" && c.op == "upsert")
        .expect("case_ticks upsert");
    assert_eq!(tick_upsert.on_conflict.as_deref(), Some("collection_id,tx_hash,log_index"));
    assert_eq!(tick_upsert.ignore_duplicates, Some(true));
    let count_heads: Vec<_> = calls.iter().filter(|c| c.op == "count_head").collect();
    assert_eq!(count_heads.len(), 2);
    assert!(count_heads.iter().all(|c| c.columns.as_deref() == Some("id")));
    // Final DB row synced with mirrored events.
    let rows = b.db.state_snapshot().get("case_collection_tokens").cloned().unwrap_or_default();
    assert_eq!(rows[0]["sync_state"], "synced");
    assert_eq!(rows[0]["tick_count"], 1);
    assert_eq!(rows[0]["event_count"], 2);
    assert_eq!(rows[0]["event_watermark_id"], 12);

    // Duplicate add: 409, tags persisted, no insert, no sync.
    let b = build(
        json!({
            "case_collections": [col("c1")],
            "case_collection_tokens": [member(A1, json!({}))],
            "wss_events": [create_event(1, A1)],
        }),
        json!({}),
        None,
        NOW_MS,
    );
    let r = b.app.handle(req(
        "POST",
        "/api/case-collections/c1/tokens",
        Some(json!({"tokenAddress": A1, "tags": ["keep"]})),
    ));
    assert_eq!(r.status, 409);
    assert_eq!(body_json(&r)["error"], format!("该代币已在本集合中: {A1}"));
    let calls = b.db.calls();
    assert!(calls.iter().any(|c| c.table == "case_token_tags" && c.op == "upsert"));
    assert!(!calls.iter().any(|c| c.table == "case_collection_tokens" && c.op == "insert"));
    assert!(!calls.iter().any(|c| c.table == "case_ticks"));
}

#[test]
fn remove_cascade_and_not_experiment_delete_redline() {
    // Case collection delete is spec-allowed cascade (NOT DIV-M6-001 which is
    // experiment-only): members/ticks/events copies cascade; no 14-table probes.
    let state = json!({
        "case_collections": [col("c1"), col("c2")],
        "case_collection_tokens": [
            member(A1, json!({"tick_count": "5", "event_count": "2"})),
            member(A2, json!({"collection_id": "c2"})),
        ],
        "case_ticks": [
            {"collection_id": "c1", "token_address": A1, "tx_hash": "0x1", "log_index": 0},
            {"collection_id": "c2", "token_address": A2, "tx_hash": "0x2", "log_index": 0},
        ],
        "case_events": [
            {"collection_id": "c1", "token_address": A1, "kind": "token_create"},
            {"collection_id": "c2", "token_address": A2, "kind": "token_create"},
        ],
    });
    let b = build(state, json!({}), None, NOW_MS);
    let r = b.app.handle(req("DELETE", "/api/case-collections/c1", None));
    assert_eq!(r.status, 200);
    assert_eq!(
        body_json(&r)["data"],
        json!({"id": "c1", "removed": {"tokens": 1, "ticks": 5, "events": 2}})
    );
    let calls = b.db.calls();
    let deletes: Vec<_> = calls.iter().filter(|c| c.op == "delete").collect();
    assert_eq!(deletes.len(), 1);
    assert_eq!(deletes[0].table, "case_collections");
    assert!(!calls.iter().any(|c| c.op == "count_head"), "no experiment-delete probes");
    let snap = b.db.state_snapshot();
    assert_eq!(snap.get("case_collections").map(Vec::len), Some(1));
    assert_eq!(snap.get("case_collection_tokens").map(Vec::len), Some(1));
    assert_eq!(snap.get("case_ticks").map(Vec::len), Some(1));
    assert_eq!(snap.get("case_events").map(Vec::len), Some(1));

    // Remove single token cascades its copies and reports scale.
    let b = build(
        json!({
            "case_collection_tokens": [member(A1, json!({"tick_count": "3", "event_count": 4}))],
            "case_ticks": [{"collection_id": "c1", "token_address": A1, "tx_hash": "0x1", "log_index": 0}],
            "case_events": [{"collection_id": "c1", "token_address": A1, "kind": "token_create"}],
        }),
        json!({}),
        None,
        NOW_MS,
    );
    let r = b.app.handle(req("DELETE", &format!("/api/case-collections/c1/tokens/{A1}"), None));
    assert_eq!(r.status, 200);
    assert_eq!(
        body_json(&r)["data"],
        json!({"collectionId": "c1", "tokenAddress": A1, "removed": {"ticks": 3, "events": 4}})
    );
    let snap = b.db.state_snapshot();
    assert_eq!(snap.get("case_ticks").map(Vec::len), Some(0));
    assert_eq!(snap.get("case_events").map(Vec::len), Some(0));
}

#[test]
fn route_precedence_and_error_fallbacks() {
    let state = json!({
        "case_collections": [col("tags"), col("tokens"), col("c1")],
        "case_collection_tokens": [
            member(A1, json!({"collection_id": "tags"})),
            member(A2, json!({"collection_id": "tokens"})),
            member(A3, json!({"collection_id": "c1"})),
        ],
        "case_token_tags": [
            {"token_address": A1, "tag": "tags", "created_at": NOW_ISO},
            {"token_address": A2, "tag": "x", "created_at": NOW_ISO},
        ],
    });
    let b = build(state, json!({}), None, NOW_MS);
    // GET /tags/tags → findTokensByTag (registered before /:id/tags)
    let r = b.app.handle(req("GET", "/api/case-collections/tags/tags", None));
    assert_eq!(r.status, 200);
    assert_eq!(body_json(&r)["data"]["tag"], json!("tags"));
    assert_eq!(body_json(&r)["data"]["tokens"][0]["tokenAddress"], json!(A1));
    // GET /tokens/tags → /:id/tags with id "tokens"
    let r = b.app.handle(req("GET", "/api/case-collections/tokens/tags", None));
    assert_eq!(r.status, 200);
    assert_eq!(body_json(&r)["data"]["tags"][0], json!({"tag": "x", "count": 1}));
    assert_eq!(body_json(&r)["data"]["tokenTags"][A2], json!(["x"]));
    // GET /tokens/:addr/tags wraps raw (un-normalized) param tokenAddress.
    let r = b.app.handle(req(
        "GET",
        &format!("/api/case-collections/tokens/{}/tags", A2.to_uppercase()),
        None,
    ));
    assert_eq!(r.status, 200);
    assert_eq!(body_json(&r)["data"]["tokenAddress"], json!(A2.to_uppercase()));
    assert_eq!(body_json(&r)["data"]["tags"], json!(["x"]));
    // Trailing slash + case-insensitive literal path.
    let r = b.app.handle(req("GET", "/api/CASE-COLLECTIONS/c1/", None));
    assert_eq!(r.status, 200);
    assert_eq!(body_json(&r)["data"]["id"], json!("c1"));

    // Delete tag fallback 404 when service has no status (not applicable) and
    // service 404 / 400 / 500 keep their own status.
    let b = build(json!({}), json!({}), None, NOW_MS);
    let r = b.app.handle(req("DELETE", &format!("/api/case-collections/tokens/{A1}/tags/nope"), None));
    assert_eq!(r.status, 404);
    assert_eq!(body_json(&r)["error"], format!("标签不存在: {A1} / nope"));
    let r = b.app.handle(req("DELETE", "/api/case-collections/tokens/bad/tags/nope", None));
    assert_eq!(r.status, 400);
    let b = build(
        json!({"case_token_tags": [{"token_address": A1, "tag": "a", "created_at": NOW_ISO}]}),
        json!({"case_token_tags.delete": {"message": "boom", "code": "XX000"}}),
        None,
        NOW_MS,
    );
    let r = b.app.handle(req("DELETE", &format!("/api/case-collections/tokens/{A1}/tags/a"), None));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], "移除标签失败: boom");
    // GET detail: any DB error maps to 404 (baseline quirk).
    let b = build(
        json!({}),
        json!({"case_collections.select": {"message": "boom", "code": "XX000"}}),
        None,
        NOW_MS,
    );
    let r = b.app.handle(req("GET", "/api/case-collections/c1", None));
    assert_eq!(r.status, 404);
    assert_eq!(body_json(&r)["error"], "集合不存在: c1");
    // Missing route/method → 404 Not found with zero DB calls.
    for (m, p) in [
        ("PATCH", "/api/case-collections/c1"),
        ("POST", "/api/case-collections/tags"),
        ("PUT", "/api/case-collections/c1/tokens"),
        ("DELETE", &format!("/api/case-collections/tokens/{A1}").replace(A1, A1)),
        ("GET", "/api/case-collections/a/b/c"),
    ] {
        let b = build(json!({}), json!({}), None, NOW_MS);
        let r = b.app.handle(req(m, p, None));
        assert_eq!(r.status, 404, "{m} {p}");
        assert_eq!(body_json(&r), json!({"success": false, "error": "Not found"}));
        assert!(b.db.calls().is_empty(), "{m} {p} must not touch DB");
    }
}

#[test]
fn undefined_and_null_key_semantics() {
    // Route body guards (zero DB) and service normalization.
    let b = build(json!({}), json!({}), None, NOW_MS);
    let r = b.app.handle(req("POST", &format!("/api/case-collections/tokens/{A1}/tags"), Some(json!({"tag": null}))));
    assert_eq!(r.status, 400);
    assert_eq!(body_json(&r)["error"], "tag 必填");
    let r = b.app.handle(raw_req("POST", &format!("/api/case-collections/tokens/{A1}/tags"), "null"));
    assert_eq!(r.status, 500);
    assert_eq!(
        body_json(&r)["error"],
        "Unexpected token 'n', \"null\" is not valid JSON"
    );
    let r = b.app.handle(req("POST", &format!("/api/case-collections/tokens/{A1}/tags"), Some(json!({"tag": "   "}))));
    assert_eq!(r.status, 400);
    assert_eq!(body_json(&r)["error"], "tag 必填（非空字符串）");
    assert!(b.db.calls().is_empty());

    // Missing row properties stay omitted (`undefined`) while explicit nulls
    // stay null; computed Number fields become 0.
    struct SparseDb;
    impl WebDb for SparseDb {
        fn execute(&self, call: &DbCall) -> Result<DbResponse, DbError> {
            if call.table == "case_collection_tokens" && call.op == "select" {
                Ok(DbResponse {
                    rows: vec![json!({
                        "token_address": A1,
                        "sync_state": "synced"
                        // sync_error / last_synced_at / tick_count omitted
                    })],
                    count: None,
                })
            } else if call.table == "case_collection_tokens" && call.op == "update" {
                Ok(DbResponse { rows: vec![], count: None })
            } else {
                Err(DbError::new("unexpected"))
            }
        }
        fn key_source(&self) -> Option<KeySource> {
            Some(KeySource::ServiceKey)
        }
    }
    let st = build_with_db(json!({}), Arc::new(SparseDb), NOW_MS);
    let status = service::sync_status(&st, &json!("c1")).expect("status");
    let token = &status["tokens"][0];
    let obj = token.as_object().expect("token object");
    assert!(!obj.contains_key("syncError"), "missing sync_error omitted");
    assert!(!obj.contains_key("lastSyncedAt"), "missing last_synced_at omitted");
    assert_eq!(token["tickCount"], json!(0));
    assert_eq!(token["eventCount"], json!(0));
    assert_eq!(token["tickWatermarkId"], json!(0));
    assert_eq!(token["running"], json!(false));
}

// ── blocking DB wrapper for serial worker / running-state tests ──

struct GateState {
    active: usize,
    max_active: usize,
    blocked: bool,
    released: bool,
}

struct SlowDb {
    inner: FakeDb,
    block_token: String,
    gate: Mutex<GateState>,
    cv: Condvar,
}

impl SlowDb {
    fn new(state: Value, block_token: &str) -> Arc<Self> {
        let inner = FakeDb::from_fixture_full(Some(&state), Some(&json!({})), None).expect("fake");
        Arc::new(Self {
            inner,
            block_token: block_token.to_string(),
            gate: Mutex::new(GateState {
                active: 0,
                max_active: 0,
                blocked: false,
                released: false,
            }),
            cv: Condvar::new(),
        })
    }
    fn wait_blocked(&self) {
        let mut g = self.gate.lock().expect("gate");
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while !g.blocked {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                break;
            }
            let (guard, _) = self.cv.wait_timeout(g, remaining).expect("wait");
            g = guard;
        }
        assert!(g.blocked, "worker did not reach blocking DB call");
    }
    fn release(&self) {
        let mut g = self.gate.lock().expect("gate");
        g.released = true;
        self.cv.notify_all();
    }
    fn max_active(&self) -> usize {
        self.gate.lock().map(|g| g.max_active).unwrap_or(0)
    }
}

impl WebDb for SlowDb {
    fn execute(&self, call: &DbCall) -> Result<DbResponse, DbError> {
        let should_block = call.table == "case_collection_tokens"
            && call.op == "select"
            && call.single.as_deref() == Some("single")
            && call.filters.iter().any(|(op, col, val)| {
                op == "eq" && col == "token_address" && val == &json!(self.block_token)
            });
        {
            let mut g = self.gate.lock().expect("gate");
            g.active += 1;
            if g.active > g.max_active {
                g.max_active = g.active;
            }
            if should_block && !g.released {
                g.blocked = true;
                self.cv.notify_all();
                while !g.released {
                    let (guard, _) = self
                        .cv
                        .wait_timeout(g, Duration::from_secs(3))
                        .expect("wait timeout");
                    g = guard;
                }
            }
        }
        let res = self.inner.execute(call);
        if let Ok(mut g) = self.gate.lock() {
            g.active = g.active.saturating_sub(1);
        }
        res
    }
    fn key_source(&self) -> Option<KeySource> {
        Some(KeySource::ServiceKey)
    }
}

fn serial_state() -> Value {
    json!({
        "case_collections": [col("c1")],
        "case_collection_tokens": [
            member(A1, json!({"id": "m1", "added_at": "2026-12-25T00:00:01.000Z"})),
            member(A2, json!({"id": "m2", "added_at": "2026-12-25T00:00:02.000Z"})),
        ],
        "wss_price_ticks": [tick(1, A1, "0xa"), tick(2, A2, "0xb")]
    })
}

#[test]
fn serial_worker_single_flight_and_dedupe() {
    let slow = SlowDb::new(serial_state(), A1);
    let st = build_with_db(serial_state(), slow.clone(), NOW_MS);
    let (results, running) = service::enqueue_sync_many(
        &st,
        &[
            (json!("c1"), json!(A1)),
            (json!("c1"), json!(A1)),
            (json!("c1"), json!(A2)),
        ],
    );
    assert!(results[0].queued);
    assert!(!results[1].queued);
    assert!(results[2].queued);
    assert_eq!(results[0].key, format!("c1::{A1}"));
    assert_eq!(running.len(), 2);
    slow.wait_blocked();
    // Duplicate enqueue while first job is running → queued:false.
    let dup = service::enqueue_sync(&st, json!("c1"), json!(A1));
    assert!(!dup.queued);
    assert_eq!(dup.key, format!("c1::{A1}"));
    let snap = st.case_collections.running_snapshot();
    assert_eq!(snap.len(), 2);
    slow.release();
    sync::wait_idle(&st.case_collections);
    assert_eq!(slow.max_active(), 1, "single worker: no concurrent sync DB calls");
    assert!(st.case_collections.running_snapshot().is_empty());
    let rows = slow.inner.state_snapshot().get("case_collection_tokens").cloned().unwrap_or_default();
    assert!(rows.iter().all(|r| r["sync_state"] == "synced"));
    let tick_selects: Vec<_> = slow
        .inner
        .calls()
        .into_iter()
        .filter(|c| c.table == "wss_price_ticks" && c.op == "select")
        .collect();
    assert_eq!(tick_selects.len(), 2);
    assert_eq!(
        tick_selects[0].filters[0],
        ("eq".to_string(), "token_address".to_string(), json!(A1))
    );
    assert_eq!(
        tick_selects[1].filters[0],
        ("eq".to_string(), "token_address".to_string(), json!(A2))
    );
}

#[test]
fn sync_status_running_flag_while_worker_blocked() {
    let slow = SlowDb::new(serial_state(), A1);
    let st = build_with_db(serial_state(), slow.clone(), NOW_MS);
    let res = service::enqueue_sync(&st, json!("c1"), json!(A1));
    assert!(res.queued);
    slow.wait_blocked();
    let status = service::sync_status(&st, &json!("c1")).expect("status");
    let tokens = status["tokens"].as_array().expect("tokens");
    let t1 = tokens
        .iter()
        .find(|t| t["tokenAddress"] == json!(A1))
        .expect("t1");
    assert_eq!(t1["running"], json!(true), "running set reflects queued job");
    slow.release();
    sync::wait_idle(&st.case_collections);
    let status = service::sync_status(&st, &json!("c1")).expect("status");
    assert_eq!(status["tokens"][0]["running"], json!(false));
    assert_eq!(status["summary"]["synced"], json!(1));
}

#[test]
fn lease_boundaries_and_watermark_resume() {
    // lease conflict at now-5min, future negative takeover, exactly 10min takeover,
    // unparsable sync_started_at (NaN leaseAge) takeover.
    for (started, expect_synced) in [
        (json!("2026-12-24T23:55:00.000Z"), false),
        (json!("2026-12-25T00:01:00.000Z"), true),
        (json!("2026-12-24T23:50:00.000Z"), true),
        (json!("not-a-date"), true),
        (Value::Null, true),
    ] {
        let b = build(
            json!({
                "case_collection_tokens": [member(A1, json!({
                    "sync_state": "syncing", "sync_started_at": started
                }))],
                "wss_price_ticks": [tick(1, A1, "0x1")]
            }),
            json!({}),
            None,
            NOW_MS,
        );
        let _ = service::enqueue_sync(&b.state, json!("c1"), json!(A1));
        sync::wait_idle(&b.state.case_collections);
        let rows = b.db.state_snapshot().get("case_collection_tokens").cloned().unwrap_or_default();
        assert_eq!(
            rows[0]["sync_state"] == json!("synced"),
            expect_synced,
            "started={started}"
        );
    }

    // Watermark resume: only id > watermark copied; events mirrored; counts exact.
    let b = build(
        json!({
            "case_collection_tokens": [member(A1, json!({
                "sync_state": "failed", "tick_watermark_id": 1, "event_watermark_id": 10
            }))],
            "wss_events": [
                create_event(9, A1),
                create_event(11, A1),
            ],
            "wss_price_ticks": [tick(1, A1, "0x1"), tick(2, A1, "0x2"), tick(3, A1, "0x3")],
        }),
        json!({}),
        None,
        NOW_MS,
    );
    let _ = service::enqueue_sync(&b.state, json!("c1"), json!(A1));
    sync::wait_idle(&b.state.case_collections);
    let snap = b.db.state_snapshot();
    let ticks = snap.get("case_ticks").cloned().unwrap_or_default();
    let events = snap.get("case_events").cloned().unwrap_or_default();
    assert_eq!(
        ticks.iter().map(|t| t["source_tick_id"].clone()).collect::<Vec<_>>(),
        vec![json!(2), json!(3)]
    );
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["source_event_id"], json!(11));
    let row = &snap["case_collection_tokens"][0];
    assert_eq!(row["sync_state"], json!("synced"));
    assert_eq!(row["tick_watermark_id"], json!(3));
    assert_eq!(row["event_watermark_id"], json!(11));
    assert_eq!(row["tick_count"], json!(2));
    assert_eq!(row["event_count"], json!(1));
    assert_eq!(row["last_synced_at"], json!(NOW_ISO));
    // Tick query shape: equality keyset (no order-by beyond id asc) 500/page.
    let tick_q = b
        .db
        .calls()
        .into_iter()
        .find(|c| c.table == "wss_price_ticks" && c.op == "select")
        .expect("ticks query");
    assert_eq!(tick_q.limit, Some(500));
    assert_eq!(tick_q.filters[0], ("eq".to_string(), "token_address".to_string(), json!(A1)));
    assert_eq!(tick_q.filters[1], ("eq".to_string(), "platform".to_string(), json!("fourmeme")));
    assert_eq!(tick_q.filters[2], ("gt".to_string(), "id".to_string(), json!(1)));
    assert_eq!(tick_q.filters[3], ("order".to_string(), "id".to_string(), json!("asc")));
}

#[test]
fn sweep_once_and_reusable_sync_runner() {
    let b = build(
        json!({
            "case_collections": [col("c1")],
            "case_collection_tokens": [
                member(A1, json!({"sync_state": "syncing", "sync_started_at": "2026-12-24T23:59:59.999Z"})),
                member(A2, json!({"id": "m2", "sync_state": "syncing", "sync_started_at": NOW_ISO})),
                member(A3, json!({"id": "m3", "sync_state": "synced"})),
            ],
        }),
        json!({}),
        None,
        NOW_MS,
    );
    // Sweep runs before list; bootAt = construction clock (NOW_MS).
    let _ = service::list(&b.state).expect("list");
    let rows = b.db.state_snapshot().get("case_collection_tokens").cloned().unwrap_or_default();
    assert_eq!(rows[0]["sync_state"], json!("failed"));
    assert_eq!(rows[0]["sync_error"], json!("web-server 重启中断（可重试）"));
    assert_eq!(rows[1]["sync_state"], json!("syncing"), "boot-equal not swept (strict lt)");
    assert_eq!(rows[2]["sync_state"], json!("synced"));

    // Reusable CaseSyncRunner (CLI surface): direct sync_token persists
    // failed state + swallows nothing; returns Err message.
    let db = Arc::new(
        FakeDb::from_fixture_full(
            Some(&json!({
                "case_collection_tokens": [member(A1, json!({"platform": "fourmeme"}))]
            })),
            Some(&json!({"wss_price_ticks.select": {"message": "boom", "code": "XX000"}})),
            None,
        )
        .expect("fake"),
    );
    let logger = Arc::new(MemoryLogger::new());
    let runner = CaseSyncRunner::new(
        db.clone(),
        logger.clone(),
        Arc::new(FixedClock::from_i64(NOW_MS)),
    );
    let err = runner.sync_token(&json!("c1"), A1).unwrap_err();
    assert_eq!(err, "ticks 拉取失败: boom");
    let rows = db.state_snapshot().get("case_collection_tokens").cloned().unwrap_or_default();
    assert_eq!(rows[0]["sync_state"], json!("failed"));
    assert_eq!(rows[0]["sync_error"], json!("ticks 拉取失败: boom"));
}


#[test]
fn sync_error_truncated_to_500_utf16_units() {
    let long = "错".repeat(600);
    let db = Arc::new(
        FakeDb::from_fixture_full(
            Some(&json!({"case_collection_tokens": [member(A1, json!({}))]})),
            Some(&json!({"wss_price_ticks.select": {"message": long, "code": "XX000"}})),
            None,
        )
        .expect("fake"),
    );
    let runner = CaseSyncRunner::new(
        db.clone(),
        Arc::new(MemoryLogger::new()),
        Arc::new(FixedClock::from_i64(NOW_MS)),
    );
    let err = runner.sync_token(&json!("c1"), A1).unwrap_err();
    assert_eq!(err.chars().count(), 600 + "ticks 拉取失败: ".chars().count());
    let rows = db.state_snapshot().get("case_collection_tokens").cloned().unwrap_or_default();
    let stored = rows[0]["sync_error"].as_str().unwrap_or("");
    assert_eq!(stored.encode_utf16().count(), 500);
    assert!(stored.starts_with("ticks 拉取失败: "));
}

#[test]
fn w2_shared_detail_and_remote_path_queries() {
    // Shared implementation: w4::service::get_detail_compat returns same errors
    // W2's case channel consumed from the retired subset module.
    let b = build(json!({"case_collections": [col("c1")]}), json!({}), None, NOW_MS);
    let detail = service::get_detail_compat(&b.state, &json!("c1")).expect("detail");
    assert_eq!(detail["id"], json!("c1"));
    assert_eq!(detail["tokens"], json!([]));
    let err = service::get_detail_compat(&b.state, &json!("nope")).unwrap_err();
    assert_eq!(err, "集合不存在: nope");

    // Derived experiments JSON-path filter shape.
    let b = build(json!({"experiments": []}), json!({}), None, NOW_MS);
    let r = b.app.handle(req("GET", "/api/case-collections/c1/derived-experiments", None));
    assert_eq!(r.status, 200);
    let calls = b.db.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].filters[0], ("eq".to_string(), "config->backtest->>caseCollectionId".to_string(), json!("c1")));
    assert_eq!(calls[0].filters[1], ("order".to_string(), "created_at".to_string(), json!("desc")));
    assert_eq!(calls[0].limit, Some(200));
    assert_eq!(calls[0].columns.as_deref(), Some("id, experiment_name, status, trading_mode, created_at"));

    // Tags batching: >50 member addresses → two .in queries of ≤50.
    let addrs: Vec<String> = (1..=51).map(|i| format!("0x{:040x}", i)).collect();
    let members: Vec<Value> = addrs
        .iter()
        .map(|a| member(a, json!({})))
        .collect();
    let b = build(
        json!({"case_collection_tokens": members, "case_token_tags": []}),
        json!({}),
        None,
        NOW_MS,
    );
    let _ = service::get_collection_tags(&b.state, &json!("c1")).expect("tags");
    let tag_calls: Vec<_> = b
        .db
        .calls()
        .into_iter()
        .filter(|c| (c.table == "case_token_tags" && c.op == "select") || (c.table == "case_collection_tokens" && c.op == "select"))
        .collect();
    let batched: Vec<_> = tag_calls
        .iter()
        .filter(|c| c.table == "case_token_tags")
        .collect();
    assert_eq!(batched.len(), 2);
    for c in &batched {
        let list = c.filters[0].2.as_array().cloned().unwrap_or_default();
        assert!(list.len() <= TAG_ADDR_BATCH);
        assert_eq!(c.filters[0].1, "token_address");
    }
}

#[test]
fn response_error_envelope_and_201_shapes() {
    let b = build(
        json!({"case_collections": [col("c1")], "wss_events": [create_event(1, A1)]}),
        json!({}),
        None,
        NOW_MS,
    );
    let r = b.app.handle(req(
        "POST",
        "/api/case-collections/c1/tokens",
        Some(json!({"tokenAddress": A1, "tags": "a, b"})),
    ));
    assert_eq!(r.status, 201);
    let text = body_text(&r);
    assert!(text.starts_with("{\"success\":true,\"data\":{"));
    assert!(text.contains("\"token_address\":\"0x0000000000000000000000000000000000000001\""));
    // 404 fallback shape for GET detail; 500 fallback for DB errors.
    let b = build(json!({}), json!({}), None, NOW_MS);
    let r = b.app.handle(req("GET", "/api/case-collections/missing", None));
    assert_eq!(r.status, 404);
    assert_eq!(body_text(&r), "{\"success\":false,\"error\":\"集合不存在: missing\"}");
    let b = build(
        json!({}),
        json!({"case_collections.select": {"message": "boom", "code": "XX000"}}),
        None,
        NOW_MS,
    );
    let r = b.app.handle(req("GET", "/api/case-collections", None));
    assert_eq!(r.status, 500);
    // Header strictness for JSON responses.
    let ct = r.header("content-type").unwrap_or("");
    assert_eq!(ct, "application/json; charset=utf-8");
    let vary = r.header("vary").unwrap_or("");
    assert_eq!(vary, "Origin");
    assert_eq!(r.header("access-control-allow-credentials"), Some("true"));
}

#[test]
fn w4_db_http_build_request_wire_matches_supabase_js() {
    // W4-B1 regression: production PostgREST adapter must mirror supabase-js
    // wire for upsert conflict options (`on_conflict`, `Prefer: resolution`)
    // and array-body `columns=`. Expected strings were captured from
    // @supabase/postgrest-js@2.93.3 (`js_wire_w4.json`).
    use richer_web::config::DbConfig;
    use richer_web::db_http::{array_body_columns, build_request, PreparedRequest};
    use richer_web::repo::Query;

    let cfg = DbConfig {
        url: "http://127.0.0.1:9".to_string(),
        key: "svc-key".to_string(),
        key_source: KeySource::ServiceKey,
    };
    fn prefer_of(req: &PreparedRequest) -> String {
        req.headers
            .iter()
            .filter(|(k, _)| k.eq_ignore_ascii_case("prefer"))
            .map(|(_, v)| v.as_str())
            .collect::<Vec<_>>()
            .join(", ")
    }

    // 1) tags single-object upsert (addTokenTag): no columns=, ignore-duplicates.
    let single = Query::upsert_conflict(
        "case_token_tags",
        json!({"token_address": A1, "tag": "x"}),
        "token_address,tag",
        true,
    );
    let req = build_request(&cfg, &single.call);
    assert_eq!(req.method, "POST");
    assert_eq!(
        req.url,
        "http://127.0.0.1:9/rest/v1/case_token_tags?on_conflict=token_address%2Ctag"
    );
    assert_eq!(prefer_of(&req), "resolution=ignore-duplicates");
    assert_eq!(
        req.body.as_deref(),
        Some(format!("{{\"token_address\":\"{A1}\",\"tag\":\"x\"}}").as_str())
    );

    // 2) tags array upsert (addToken): columns in first-seen key order.
    let tags_arr = Query::upsert_conflict(
        "case_token_tags",
        json!([
            {"token_address": A1, "tag": "a"},
            {"token_address": A1, "tag": "b"}
        ]),
        "token_address,tag",
        true,
    );
    let req = build_request(&cfg, &tags_arr.call);
    assert_eq!(
        req.url,
        "http://127.0.0.1:9/rest/v1/case_token_tags?on_conflict=token_address%2Ctag&columns=%22token_address%22%2C%22tag%22"
    );
    assert_eq!(prefer_of(&req), "resolution=ignore-duplicates");
    assert_eq!(
        req.body.as_deref(),
        Some(
            format!(
                "[{{\"token_address\":\"{A1}\",\"tag\":\"a\"}},{{\"token_address\":\"{A1}\",\"tag\":\"b\"}}]"
            )
            .as_str()
        )
    );

    // 3) case_ticks array upsert (sync ticks step): full row key order.
    let tick_row = json!({
        "source_tick_id": 1,
        "collection_id": "c1",
        "token_address": A1,
        "tx_hash": "0x1",
        "log_index": 0,
        "trade_type": "buy",
        "trader_address": A2,
        "sender_address": A3,
        "price_bnb": "0.001",
        "price_usd": null,
        "bnb_amount": "0.01",
        "token_amount": "100",
        "price_outlier": false,
        "block_number": 100,
        "block_time": "2026-12-25T00:00:00.000Z",
        "received_at": "2026-12-25T00:00:00.100Z",
        "platform": "fourmeme",
        "quote_token": null
    });
    let ticks_arr = Query::upsert_conflict(
        "case_ticks",
        json!([tick_row.clone()]),
        "collection_id,tx_hash,log_index",
        true,
    );
    let req = build_request(&cfg, &ticks_arr.call);
    assert_eq!(req.method, "POST");
    assert_eq!(
        req.url,
        "http://127.0.0.1:9/rest/v1/case_ticks?on_conflict=collection_id%2Ctx_hash%2Clog_index&columns=%22source_tick_id%22%2C%22collection_id%22%2C%22token_address%22%2C%22tx_hash%22%2C%22log_index%22%2C%22trade_type%22%2C%22trader_address%22%2C%22sender_address%22%2C%22price_bnb%22%2C%22price_usd%22%2C%22bnb_amount%22%2C%22token_amount%22%2C%22price_outlier%22%2C%22block_number%22%2C%22block_time%22%2C%22received_at%22%2C%22platform%22%2C%22quote_token%22"
    );
    assert_eq!(prefer_of(&req), "resolution=ignore-duplicates");
    assert!(req
        .body
        .as_deref()
        .unwrap_or("")
        .starts_with("[{\"source_tick_id\":1,\"collection_id\":\"c1\",\"token_address\":"));

    // 4) case_events array insert: no on_conflict, no Prefer, columns= present.
    let events_arr = Query::insert(
        "case_events",
        json!([
            {"source_event_id": 1, "collection_id": "c1", "token_address": A1,
             "kind": "token_create", "platform": "fourmeme", "payload": {"name": "X"},
             "block_time": "2026-12-25T00:00:00.000Z"},
            {"source_event_id": 2, "collection_id": "c1", "token_address": A1,
             "kind": "graduation", "platform": "fourmeme", "payload": null,
             "block_time": "2026-12-25T00:01:00.000Z"}
        ]),
    );
    let req = build_request(&cfg, &events_arr.call);
    assert_eq!(req.method, "POST");
    assert_eq!(
        req.url,
        "http://127.0.0.1:9/rest/v1/case_events?columns=%22source_event_id%22%2C%22collection_id%22%2C%22token_address%22%2C%22kind%22%2C%22platform%22%2C%22payload%22%2C%22block_time%22"
    );
    assert_eq!(prefer_of(&req), "");
    assert!(req.body.as_deref().unwrap_or("").starts_with("[{\"source_event_id\":1,"));

    // 5) ignore_duplicates=false -> merge-duplicates (explicit on_conflict).
    let merge = Query::upsert_conflict(
        "case_token_tags",
        json!({"token_address": A1, "tag": "x"}),
        "token_address,tag",
        false,
    );
    let req = build_request(&cfg, &merge.call);
    assert_eq!(
        req.url,
        "http://127.0.0.1:9/rest/v1/case_token_tags?on_conflict=token_address%2Ctag"
    );
    assert_eq!(prefer_of(&req), "resolution=merge-duplicates");

    // 6) no on_conflict given -> default `id` (W2 experiments upsert baseline).
    let default_upsert = Query::upsert("experiments", json!({"id": "x", "a": 0.000001}))
        .select_after("*")
        .single();
    let req = build_request(&cfg, &default_upsert.call);
    assert_eq!(
        req.url,
        "http://127.0.0.1:9/rest/v1/experiments?on_conflict=id&select=*"
    );
    assert_eq!(
        prefer_of(&req),
        "resolution=merge-duplicates, return=representation"
    );
    // W3-B1: mutation body numbers use JS number-to-string (`0.000001`, not `1e-6`).
    assert_eq!(req.body.as_deref(), Some("{\"id\":\"x\",\"a\":0.000001}"));

    // 7) array-body columns helper semantics: union in first-seen order, dedupe,
    // unknown/non-object rows contribute nothing; non-array bodies emit none.
    assert_eq!(
        array_body_columns(Some(&json!([{"a": 1, "b": 2}, {"b": 3, "c": 4}]))),
        Some("\"a\",\"b\",\"c\"".to_string())
    );
    assert_eq!(array_body_columns(Some(&json!([{}, {"x": 1}]))), Some("\"x\"".to_string()));
    assert_eq!(array_body_columns(Some(&json!([{}, {}]))), None);
    assert_eq!(array_body_columns(Some(&json!([]))), None);
    assert_eq!(array_body_columns(Some(&json!({"a": 1}))), None);
    assert_eq!(array_body_columns(None), None);
}

#[test]
fn w4_db_http_curl_loopback_w4_mutations() {
    // W4-B1 loopback proof: real curl through PostgrestCurlDb sends the exact
    // URL/Prefer/body wire for W4 upsert/insert mutations (no external network).
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::Mutex;
    use std::thread;
    use std::time::Duration;

    use richer_web::config::DbConfig;
    use richer_web::db::WebDb;
    use richer_web::db_http::PostgrestCurlDb;
    use richer_web::repo::Query;

    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = listener.local_addr().expect("addr");
    let captured: Arc<Mutex<Vec<Vec<u8>>>> = Arc::new(Mutex::new(Vec::new()));
    let cap = captured.clone();
    let server = thread::spawn(move || {
        for _ in 0..4 {
            let (mut stream, _) = listener.accept().expect("accept");
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .expect("timeout");
            let mut buf: Vec<u8> = Vec::new();
            let mut tmp = [0u8; 4096];
            let mut header_end: Option<usize> = None;
            loop {
                let n = match stream.read(&mut tmp) {
                    Ok(n) => n,
                    Err(_) => break,
                };
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&tmp[..n]);
                if header_end.is_none() {
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = Some(pos + 4);
                    }
                }
                if let Some(he) = header_end {
                    let head = String::from_utf8_lossy(&buf[..he]).to_ascii_lowercase();
                    let cl = head
                        .lines()
                        .find_map(|l| {
                            l.strip_prefix("content-length:")
                                .and_then(|v| v.trim().parse::<usize>().ok())
                        })
                        .unwrap_or(0);
                    if buf.len() >= he + cl {
                        break;
                    }
                }
            }
            cap.lock().expect("lock").push(buf.clone());
            let _ = stream.write_all(
                b"HTTP/1.1 201 Created\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            );
            let _ = stream.flush();
        }
    });

    let db = PostgrestCurlDb::new(DbConfig {
        url: format!("http://{addr}"),
        key: "secret-svc".to_string(),
        key_source: KeySource::ServiceKey,
    });

    let tag_single = Query::upsert_conflict(
        "case_token_tags",
        json!({"token_address": A1, "tag": "x"}),
        "token_address,tag",
        true,
    );
    let tag_array = Query::upsert_conflict(
        "case_token_tags",
        json!([{"token_address": A1, "tag": "a"}, {"token_address": A1, "tag": "b"}]),
        "token_address,tag",
        true,
    );
    let ticks = Query::upsert_conflict(
        "case_ticks",
        json!([{"source_tick_id": 1, "collection_id": "c1", "token_address": A1,
                "tx_hash": "0x1", "log_index": 0}]),
        "collection_id,tx_hash,log_index",
        true,
    );
    let events = Query::insert(
        "case_events",
        json!([{"source_event_id": 1, "collection_id": "c1", "token_address": A1,
                "kind": "token_create", "platform": "fourmeme", "payload": {},
                "block_time": "2026-12-25T00:00:00.000Z"}]),
    );
    db.execute(&tag_single.call).expect("tag single via curl");
    db.execute(&tag_array.call).expect("tag array via curl");
    db.execute(&ticks.call).expect("ticks via curl");
    db.execute(&events.call).expect("events via curl");

    server.join().expect("server join");
    let captures = captured.lock().expect("lock");
    assert_eq!(captures.len(), 4);
    let raw0 = String::from_utf8_lossy(&captures[0]);
    assert!(
        raw0.starts_with(
            "POST /rest/v1/case_token_tags?on_conflict=token_address%2Ctag HTTP/1.1\r\n"
        ),
        "raw0={raw0}"
    );
    let lower0 = raw0.to_ascii_lowercase();
    assert!(lower0.contains("prefer: resolution=ignore-duplicates"), "raw0={raw0}");
    assert!(lower0.contains("content-profile: public"));
    assert!(raw0.ends_with(&format!("{{\"token_address\":\"{A1}\",\"tag\":\"x\"}}")));

    let raw1 = String::from_utf8_lossy(&captures[1]);
    assert!(
        raw1.starts_with(
            "POST /rest/v1/case_token_tags?on_conflict=token_address%2Ctag&columns=%22token_address%22%2C%22tag%22 HTTP/1.1\r\n"
        ),
        "raw1={raw1}"
    );
    assert!(raw1
        .to_ascii_lowercase()
        .contains("prefer: resolution=ignore-duplicates"));
    assert!(raw1.contains("{\"token_address\":"));

    let raw2 = String::from_utf8_lossy(&captures[2]);
    assert!(
        raw2.starts_with(
            "POST /rest/v1/case_ticks?on_conflict=collection_id%2Ctx_hash%2Clog_index&columns=%22source_tick_id%22%2C%22collection_id%22%2C%22token_address%22%2C%22tx_hash%22%2C%22log_index%22 HTTP/1.1\r\n"
        ),
        "raw2={raw2}"
    );
    assert!(raw2
        .to_ascii_lowercase()
        .contains("prefer: resolution=ignore-duplicates"));

    let raw3 = String::from_utf8_lossy(&captures[3]);
    assert!(
        raw3.starts_with(
            "POST /rest/v1/case_events?columns=%22source_event_id%22%2C%22collection_id%22%2C%22token_address%22%2C%22kind%22%2C%22platform%22%2C%22payload%22%2C%22block_time%22 HTTP/1.1\r\n"
        ),
        "raw3={raw3}"
    );
    assert!(!raw3.to_ascii_lowercase().contains("prefer:"));
}

#[test]
fn w4_tag_sort_mixed_utf16_code_units_div_m6_010() {
    // DIV-M6-010 (Lead 2026-12-25 accepted): JS `tag.localeCompare` depends on
    // the runtime default locale/ICU; accepted Rust behavior is deterministic
    // UTF-16 code-unit order (`js::string_cmp_js`, precedent DIV-M1-T3-001).
    // This locks the mixed case/CJK/emoji tie ordering for `listTags` and
    // `getCollectionTags` (both share `locale_compare_tags`).
    let labels = ["a", "B", "A", "b", "中", "Z", "😀", "10"];
    let expected = ["10", "A", "B", "Z", "a", "b", "中", "😀"];
    let mut direct: Vec<&str> = labels.to_vec();
    direct.sort_by(|a, b| richer_web::js::string_cmp_js(a, b));
    assert_eq!(direct, expected);

    let token_addrs: Vec<String> = (1..=8)
        .map(|i| format!("0x{:040x}", i))
        .collect();
    let rows: Vec<Value> = labels
        .iter()
        .zip(token_addrs.iter())
        .map(|(tag, addr)| json!({"tag": tag, "token_address": addr}))
        .collect();
    let b = build(json!({"case_token_tags": rows}), json!({}), None, NOW_MS);
    let out = service::list_tags(&b.state).expect("list_tags");
    let tags: Vec<&str> = out
        .as_array()
        .expect("tags array")
        .iter()
        .map(|x| x["tag"].as_str().expect("tag"))
        .collect();
    assert_eq!(tags, expected);

    let tag_rows: Vec<Value> = labels
        .iter()
        .map(|tag| json!({"token_address": A1, "tag": tag}))
        .collect();
    let b = build(
        json!({
            "case_collection_tokens": [member(A1, json!({}))],
            "case_token_tags": tag_rows,
        }),
        json!({}),
        None,
        NOW_MS,
    );
    let out = service::get_collection_tags(&b.state, &json!("c1")).expect("collection tags");
    let tags: Vec<&str> = out["tags"]
        .as_array()
        .expect("collection tags array")
        .iter()
        .map(|x| x["tag"].as_str().expect("tag"))
        .collect();
    assert_eq!(tags, expected);
    // tokenTags keeps the tag rows' DB return order (unsorted).
    assert_eq!(
        out["tokenTags"][A1].as_array().map(Vec::len),
        Some(labels.len())
    );
}

#[test]
fn w4_b4_to_primitive_errors_500_zero_writes() {
    // W3-B4 shared ToPrimitive TypeError on W4 input coercion paths: JS
    // `String(obj)` with an own non-callable `toString` throws TypeError →
    // route fallback 500 same message, following JS call order (pre-DB or
    // after prior reads) with no collection/member/tag write.
    const MSG: &str = "Cannot convert object to primitive value";

    // Pure helpers propagate checked TypeError (status None → route 500).
    let e = validate_collection_input(Some(&json!("N")), Some(&json!({"toString": 1}))).unwrap_err();
    assert_eq!(e.status, None);
    assert_eq!(e.message, MSG);
    // JS validates name before coercing description.
    let e = validate_collection_input(Some(&json!(12)), Some(&json!({"toString": 1}))).unwrap_err();
    assert_eq!(e.status, Some(400));
    assert_eq!(e.message, "name 必填（非空字符串）");
    let e = normalize_token_address(Some(&json!({"toString": 1}))).unwrap_err();
    assert_eq!(e.status, None);
    assert_eq!(e.message, MSG);
    let e = normalize_tags(Some(&json!({"toString": 1}))).unwrap_err();
    assert_eq!(e.status, None);
    assert_eq!(e.message, MSG);
    // Array items are typeof-checked before trim → 400, no ToPrimitive.
    let e = normalize_tags(Some(&json!(["ok", {"toString": 1}]))).unwrap_err();
    assert_eq!(e.status, Some(400));
    assert_eq!(e.message, "tag 必填（字符串）");

    // create description {"toString":1}: validate throws before _client() → zero DB.
    let b = build(json!({}), json!({}), None, NOW_MS);
    let r = b.app.handle(req(
        "POST",
        "/api/case-collections",
        Some(json!({"name": "N", "description": {"toString": 1}})),
    ));
    assert_eq!(r.status, 500);
    assert_eq!(
        body_text(&r),
        format!("{{\"success\":false,\"error\":\"{MSG}\"}}")
    );
    assert!(b.db.calls().is_empty());

    // update description {"toString":1}: validate before clock/DB → zero DB.
    let b = build(json!({"case_collections": [col("c1")]}), json!({}), None, NOW_MS);
    let r = b.app.handle(req(
        "PUT",
        "/api/case-collections/c1",
        Some(json!({"name": "N", "description": {"toString": 1}})),
    ));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], MSG);
    assert!(b.db.calls().is_empty());

    // Control: {"valueOf":1} falls back to inherited Object.prototype.toString.
    let b = build(json!({}), json!({}), None, NOW_MS);
    let r = b.app.handle(req(
        "POST",
        "/api/case-collections",
        Some(json!({"name": "N", "description": {"valueOf": 1}})),
    ));
    assert_eq!(r.status, 201);
    assert_eq!(body_json(&r)["data"]["description"], "[object Object]");
    assert_eq!(
        b.db.calls()[0].body.as_ref().expect("insert body")["description"],
        "[object Object]"
    );

    // addToken note {"toString":1}: sweep already consumed by prior request in
    // JS; then collection select → wss_events select → dup select → insert body
    // `String(note || '').trim()` throws before the member insert.
    let token_state = json!({
        "case_collections": [col("c1")],
        "wss_events": [create_event(12, A1)],
    });
    let b = build(token_state.clone(), json!({}), None, NOW_MS);
    let _ = b.app.handle(req("GET", "/api/case-collections", None));
    let warm = b.db.calls().len();
    let r = b.app.handle(req(
        "POST",
        "/api/case-collections/c1/tokens",
        Some(json!({"tokenAddress": A1, "note": {"toString": 1}})),
    ));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], MSG);
    let calls = b.db.calls()[warm..].to_vec();
    assert_eq!(
        calls
            .iter()
            .map(|c| (c.table.as_str(), c.op.as_str()))
            .collect::<Vec<_>>(),
        vec![
            ("case_collections", "select"),
            ("wss_events", "select"),
            ("case_collection_tokens", "select"),
        ],
        "no insert/tag upsert after note coercion failure"
    );
    assert_eq!(
        b.db.state_snapshot()
            .get("case_collection_tokens")
            .cloned()
            .unwrap_or_default(),
        Vec::<Value>::new()
    );

    // addToken tokenAddress {"toString":1}: String(addr || '') throws before
    // any collection/event read (after one-shot sweep).
    let b = build(json!({"case_collections": [col("c1")]}), json!({}), None, NOW_MS);
    let _ = b.app.handle(req("GET", "/api/case-collections", None));
    let warm = b.db.calls().len();
    let r = b.app.handle(req(
        "POST",
        "/api/case-collections/c1/tokens",
        Some(json!({"tokenAddress": {"toString": 1}})),
    ));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], MSG);
    assert_eq!(b.db.calls().len(), warm, "no DB call after address coercion failure");

    // addToken tags {"toString":1}: non-array String(tags || '') throws after
    // address validation, before collection/event reads; zero writes.
    let b = build(json!({"case_collections": [col("c1")]}), json!({}), None, NOW_MS);
    let _ = b.app.handle(req("GET", "/api/case-collections", None));
    let warm = b.db.calls().len();
    let r = b.app.handle(req(
        "POST",
        "/api/case-collections/c1/tokens",
        Some(json!({"tokenAddress": A1, "tags": {"toString": 1}})),
    ));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], MSG);
    assert_eq!(b.db.calls().len(), warm, "no DB call after tags coercion failure");

    // addToken tags ["ok", {"toString":1}]: normalizeTag rejects non-string
    // item as 400 (not TypeError), before any DB query.
    let b = build(json!({"case_collections": [col("c1")]}), json!({}), None, NOW_MS);
    let _ = b.app.handle(req("GET", "/api/case-collections", None));
    let warm = b.db.calls().len();
    let r = b.app.handle(req(
        "POST",
        "/api/case-collections/c1/tokens",
        Some(json!({"tokenAddress": A1, "tags": ["ok", {"toString": 1}]})),
    ));
    assert_eq!(r.status, 400);
    assert_eq!(body_json(&r)["error"], "tag 必填（字符串）");
    assert_eq!(b.db.calls().len(), warm);

    // updateTokenNote note {"toString":1}: String(note || '') is evaluated
    // while building the update body before any DB query → zero DB, no update.
    let b = build(
        json!({"case_collection_tokens": [member(A1, json!({}))]}),
        json!({}),
        None,
        NOW_MS,
    );
    let r = b.app.handle(req(
        "PUT",
        &format!("/api/case-collections/c1/tokens/{A1}"),
        Some(json!({"note": {"toString": 1}})),
    ));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], MSG);
    assert!(b.db.calls().is_empty());
    let rows = b
        .db
        .state_snapshot()
        .get("case_collection_tokens")
        .cloned()
        .unwrap_or_default();
    assert_eq!(rows[0]["note"], "");
}

#[test]
fn b5_w4_value_entry_keeps_marker_shaped_objects() {
    let inf_obj = json!({"$jsNonFiniteNumber": "Infinity"});
    let undef_obj = json!({"$jsUndefined": true});
    let (name, desc) =
        validate_collection_input(Some(&json!("N")), Some(&inf_obj)).expect("valid");
    assert_eq!(name, "N");
    assert_eq!(desc, "[object Object]");
    let (_, desc_u) =
        validate_collection_input(Some(&json!("N")), Some(&undef_obj)).expect("valid");
    assert_eq!(desc_u, "[object Object]");
    let err = normalize_token_address(Some(&inf_obj)).expect_err("invalid");
    assert_eq!(
        err.message,
        "tokenAddress 形状非法（须 0x + 40 位 hex）: [object Object]"
    );
    let err_u = normalize_token_address(Some(&undef_obj)).expect_err("invalid");
    assert_eq!(
        err_u.message,
        "tokenAddress 形状非法（须 0x + 40 位 hex）: [object Object]"
    );
    let err_tags = normalize_tags(Some(&json!(["a", inf_obj]))).expect_err("invalid");
    assert_eq!(err_tags.message, "tag 必填（字符串）");
}
