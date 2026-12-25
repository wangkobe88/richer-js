//! M3 case-sync production PostgREST repo loopback E2E
//! (`ProdCaseCollectionRepo` + shared `richer-analysis::case_collection`
//! service). Zero real DB / external network.

mod support;

use std::rc::Rc;
use std::sync::{Arc, Mutex};

use richer_cli::case_sync::{run_with_env, CaseSyncEnv};
use richer_cli::prod_gateways::ProdCaseCollectionRepo;
use richer_core::{Clock, FixedClock};
use serde_json::{json, Value};
use support::{assert_service_auth, FakePostgrest, RecordedRequest, ServerResponse, TEST_SERVICE_KEY};

fn fixed_clock() -> Rc<dyn Clock> {
    Rc::new(FixedClock::new(1_767_225_600_000.0))
}

fn head_ok() -> ServerResponse {
    ServerResponse {
        status: 200,
        headers: Vec::new(),
        body: String::new(),
    }
}

fn json_body(req: &RecordedRequest) -> Value {
    serde_json::from_str(req.body.as_deref().unwrap_or("null")).expect("request body json")
}

fn assert_auth(reqs: &[RecordedRequest]) {
    for r in reqs {
        assert_service_auth(r, TEST_SERVICE_KEY);
        assert!(!r.body.as_deref().unwrap_or("").contains(TEST_SERVICE_KEY));
    }
}

#[derive(Default, Clone)]
struct SyncState {
    token: Value,
    events_total: i64,
    ticks_total: i64,
}

fn sync_handler(state: Arc<Mutex<SyncState>>, address: String) -> impl Fn(&RecordedRequest) -> ServerResponse + Send + Sync + 'static {
    move |req| match req.path.as_str() {
        "/rest/v1/case_collections" => {
            if req.method == "GET"
                && req.query_get("select") == Some("id,name")
                && req.query_get("name") == Some("eq.ColName")
                && req.header("accept") == Some("application/json")
                && req.query_get("limit").is_none()
            {
                return ServerResponse::rows(&[json!({"id": "col-1", "name": "ColName"})]);
            }
            ServerResponse::json(400, r#"{"message":"tampered collections query"}"#)
        }
        "/rest/v1/case_collection_tokens" => match req.method.as_str() {
            "GET" => {
                let st = state.lock().unwrap_or_else(|p| p.into_inner()).clone();
                let sel = req.query_get("select").unwrap_or("");
                if sel == "token_address,sync_state" {
                    if req.query_get("collection_id") != Some("eq.col-1")
                        || req.query_get("token_address") != Some(format!("eq.{}", address).as_str())
                        || req.header("accept") != Some("application/json")
                    {
                        return ServerResponse::json(400, r#"{"message":"tampered target query"}"#);
                    }
                    return ServerResponse::rows(&[json!({
                        "token_address": address,
                        "sync_state": st.token["sync_state"]
                    })]);
                }
                if sel == "id,platform,sync_state,sync_started_at,tick_watermark_id,event_watermark_id"
                {
                    if req.query_get("collection_id") != Some("eq.col-1")
                        || req.query_get("token_address") != Some(format!("eq.{}", address).as_str())
                        || req.header("accept") != Some("application/vnd.pgrst.object+json")
                    {
                        return ServerResponse::json(400, r#"{"message":"tampered member single query"}"#);
                    }
                    return ServerResponse::json(
                        200,
                        json!({
                            "id": st.token["id"],
                            "platform": st.token["platform"],
                            "sync_state": st.token["sync_state"],
                            "sync_started_at": st.token["sync_started_at"],
                            "tick_watermark_id": st.token["tick_watermark_id"],
                            "event_watermark_id": st.token["event_watermark_id"],
                        })
                        .to_string(),
                    );
                }
                if sel
                    == "token_address,sync_state,sync_error,tick_count,event_count,tick_watermark_id,event_watermark_id,last_synced_at"
                {
                    if req.query_get("collection_id") != Some("eq.col-1")
                        || req.query_get("order") != Some("added_at.asc")
                        || req.query_get("limit") != Some("10000")
                    {
                        return ServerResponse::json(400, r#"{"message":"tampered status query"}"#);
                    }
                    return ServerResponse::rows(&[json!({
                        "token_address": address,
                        "sync_state": st.token["sync_state"],
                        "sync_error": st.token["sync_error"],
                        "tick_count": st.token["tick_count"],
                        "event_count": st.token["event_count"],
                        "tick_watermark_id": st.token["tick_watermark_id"],
                        "event_watermark_id": st.token["event_watermark_id"],
                        "last_synced_at": st.token["last_synced_at"],
                    })]);
                }
                ServerResponse::json(400, r#"{"message":"unexpected tokens select"}"#)
            }
            "PATCH" => {
                if req.query_get("collection_id") == Some("eq.col-1")
                    && req.query_get("token_address") == Some(format!("eq.{}", address).as_str())
                {
                    let body = json_body(req);
                    let mut st = state.lock().unwrap_or_else(|p| p.into_inner());
                    if let (Some(tok), Some(patch)) = (st.token.as_object_mut(), body.as_object()) {
                        for (k, v) in patch {
                            tok.insert(k.clone(), v.clone());
                        }
                    }
                    return ServerResponse::json(200, "[]");
                }
                // sweep PATCH (sync_state eq syncing, sync_started_at lt bootAt)
                if req.query_get("sync_state") == Some("eq.syncing")
                    && req
                        .query_get("sync_started_at")
                        .map(|v| v.starts_with("lt."))
                        .unwrap_or(false)
                {
                    let body = json_body(req);
                    if body["sync_state"] != "failed"
                        || body["sync_error"] != "web-server 重启中断（可重试）"
                        || req.query_get("collection_id").is_some()
                    {
                        return ServerResponse::json(400, r#"{"message":"tampered sweep"}"#);
                    }
                    return ServerResponse::json(200, "[]");
                }
                ServerResponse::json(400, r#"{"message":"unexpected tokens patch"}"#)
            }
            _ => ServerResponse::json(405, r#"{"message":"method"}"#),
        },
        "/rest/v1/wss_events" => {
            let st = state.lock().unwrap_or_else(|p| p.into_inner()).clone();
            if req.method != "GET"
                || req.query_get("select") != Some("id,kind,platform,payload,block_time")
                || req.query_get("token_address") != Some(format!("eq.{}", address).as_str())
                || req.query_get("kind") != Some("in.(token_create,graduation,token_quote_set)")
                || req.query_get("limit") != Some("1000")
                || req.header("prefer") != Some("count=exact")
            {
                return ServerResponse::json(400, r#"{"message":"tampered events query"}"#);
            }
            let wm = req
                .query_get("id")
                .and_then(|v| v.strip_prefix("gt."))
                .and_then(|v| v.parse::<i64>().ok())
                .unwrap_or(-1);
            if wm == 0 && st.event_watermark() == 0 {
                return ServerResponse::rows(&[json!({
                    "id": 7,
                    "kind": "token_create",
                    "platform": "fourmeme",
                    "payload": {"foo": 1},
                    "block_time": "2026-01-01T00:00:00.000Z"
                })])
                .with_header("Content-Range", "0-0/1");
            }
            ServerResponse::rows(&[]).with_header("Content-Range", "*/0")
        }
        "/rest/v1/case_events" => match req.method.as_str() {
            "POST" => {
                let body = json_body(req);
                if req.query_get("on_conflict").is_some()
                    || req.query_get("select").is_some()
                    || req.query_get("columns") != Some(
                        "\"source_event_id\",\"collection_id\",\"token_address\",\"kind\",\"platform\",\"payload\",\"block_time\"",
                    )
                    || req.header("prefer").is_some()
                {
                    return ServerResponse::json(400, r#"{"message":"tampered case_events insert"}"#);
                }
                let arr = body.as_array().expect("case_events array body");
                if arr.len() != 1 {
                    return ServerResponse::json(400, r#"{"message":"bad case_events len"}"#);
                }
                let row = &arr[0];
                let keys: Vec<&str> = row.as_object().unwrap().keys().map(String::as_str).collect();
                assert_eq!(
                    keys,
                    vec![
                        "source_event_id",
                        "collection_id",
                        "token_address",
                        "kind",
                        "platform",
                        "payload",
                        "block_time"
                    ]
                );
                if row["source_event_id"] != 7 || row["collection_id"] != "col-1" || row["token_address"] != address {
                    return ServerResponse::json(400, r#"{"message":"bad case_events row"}"#);
                }
                let mut st = state.lock().unwrap_or_else(|p| p.into_inner());
                st.events_total = 1;
                ServerResponse::json(201, "")
            }
            "HEAD" => {
                let st = state.lock().unwrap_or_else(|p| p.into_inner()).clone();
                if req.query_get("select") != Some("id")
                    || req.query_get("collection_id") != Some("eq.col-1")
                    || req.query_get("token_address") != Some(format!("eq.{}", address).as_str())
                    || req.header("prefer") != Some("count=exact")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered events count"}"#);
                }
                let cr = if st.events_total > 0 {
                    format!("0-{}/{}", st.events_total - 1, st.events_total)
                } else {
                    "*/0".to_string()
                };
                head_ok().with_header("Content-Range", &cr)
            }
            _ => ServerResponse::json(405, r#"{"message":"method"}"#),
        },
        "/rest/v1/wss_price_ticks" => {
            let st = state.lock().unwrap_or_else(|p| p.into_inner()).clone();
            if req.method != "GET"
                || req.query_get("select")
                    != Some("id,token_address,tx_hash,log_index,trade_type,trader_address,sender_address,price_bnb,price_usd,bnb_amount,token_amount,price_outlier,block_number,block_time,received_at,platform,quote_token")
                || req.query_get("token_address") != Some(format!("eq.{}", address).as_str())
                || req.query_get("platform") != Some("eq.fourmeme")
                || req.query_get("order") != Some("id.asc")
                || req.query_get("limit") != Some("500")
            {
                return ServerResponse::json(400, r#"{"message":"tampered ticks query"}"#);
            }
            let wm = req
                .query_get("id")
                .and_then(|v| v.strip_prefix("gt."))
                .and_then(|v| v.parse::<i64>().ok())
                .unwrap_or(-1);
            if wm == 0 && st.tick_watermark() == 0 {
                let mut st2 = state.lock().unwrap_or_else(|p| p.into_inner());
                st2.ticks_total = 2;
                let mk = |id: i64, tx: &str| {
                    json!({
                        "id": id,
                        "token_address": address,
                        "tx_hash": tx,
                        "log_index": 0,
                        "trade_type": "buy",
                        "trader_address": "0xT",
                        "sender_address": "0xS",
                        "price_bnb": 0.1,
                        "price_usd": 0.2,
                        "bnb_amount": 0.05,
                        "token_amount": 1000,
                        "price_outlier": false,
                        "block_number": 100 + id,
                        "block_time": "2026-01-01T00:00:00.000Z",
                        "received_at": "2026-01-01T00:00:01.000Z",
                        "platform": "fourmeme",
                        "quote_token": null
                    })
                };
                return ServerResponse::rows(&[mk(1, "0xtx1"), mk(2, "0xtx2")]);
            }
            ServerResponse::rows(&[])
        }
        "/rest/v1/case_ticks" => match req.method.as_str() {
            "POST" => {
                let body = json_body(req);
                if req.query_get("on_conflict") != Some("collection_id,tx_hash,log_index")
                    || req.query_get("select").is_some()
                    || req.header("prefer") != Some("resolution=ignore-duplicates")
                    || req.query_get("columns") != Some(
                        "\"source_tick_id\",\"collection_id\",\"token_address\",\"tx_hash\",\"log_index\",\"trade_type\",\"trader_address\",\"sender_address\",\"price_bnb\",\"price_usd\",\"bnb_amount\",\"token_amount\",\"price_outlier\",\"block_number\",\"block_time\",\"received_at\",\"platform\",\"quote_token\"",
                    )
                {
                    return ServerResponse::json(400, r#"{"message":"tampered case_ticks upsert"}"#);
                }
                let arr = body.as_array().expect("case_ticks array body");
                if arr.len() != 2 {
                    return ServerResponse::json(400, r#"{"message":"bad case_ticks len"}"#);
                }
                let row = &arr[0];
                let keys: Vec<&str> = row.as_object().unwrap().keys().map(String::as_str).collect();
                assert_eq!(
                    keys,
                    vec![
                        "source_tick_id",
                        "collection_id",
                        "token_address",
                        "tx_hash",
                        "log_index",
                        "trade_type",
                        "trader_address",
                        "sender_address",
                        "price_bnb",
                        "price_usd",
                        "bnb_amount",
                        "token_amount",
                        "price_outlier",
                        "block_number",
                        "block_time",
                        "received_at",
                        "platform",
                        "quote_token"
                    ]
                );
                if row["source_tick_id"] != 1 || row["tx_hash"] != "0xtx1" || row["quote_token"] != Value::Null {
                    return ServerResponse::json(400, r#"{"message":"bad case_ticks row"}"#);
                }
                ServerResponse::json(201, "")
            }
            "HEAD" => {
                let st = state.lock().unwrap_or_else(|p| p.into_inner()).clone();
                if req.query_get("select") != Some("id")
                    || req.query_get("collection_id") != Some("eq.col-1")
                    || req.query_get("token_address") != Some(format!("eq.{}", address).as_str())
                    || req.header("prefer") != Some("count=exact")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered ticks count"}"#);
                }
                let cr = if st.ticks_total > 0 {
                    format!("0-1/{}", st.ticks_total)
                } else {
                    "*/0".to_string()
                };
                head_ok().with_header("Content-Range", &cr)
            }
            _ => ServerResponse::json(405, r#"{"message":"method"}"#),
        },
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    }
}

impl SyncState {
    fn token(addr: &str) -> Value {
        json!({
            "id": "row-1",
            "collection_id": "col-1",
            "token_address": addr,
            "platform": "fourmeme",
            "sync_state": "pending",
            "sync_error": null,
            "sync_started_at": null,
            "tick_count": 0,
            "event_count": 0,
            "tick_watermark_id": 0,
            "event_watermark_id": 0,
            "last_synced_at": null,
            "added_at": "2026-01-01T00:00:00.000Z"
        })
    }
    fn event_watermark(&self) -> i64 {
        self.token["event_watermark_id"].as_i64().unwrap_or(0)
    }
    fn tick_watermark(&self) -> i64 {
        self.token["tick_watermark_id"].as_i64().unwrap_or(0)
    }
}

fn run_case_sync(
    args: &[&str],
    store: richer_cli::prod_gateways::ProdStore,
    stdout: String,
    stderr: String,
) -> (i32, String, String) {
    let clock = fixed_clock();
    let mut env = CaseSyncEnv {
        clock,
        repo: Box::new(ProdCaseCollectionRepo::new(store)),
        stdout,
        stderr,
    };
    let argv: Vec<String> = args.iter().map(|s| s.to_string()).collect();
    let code = run_with_env(&argv, &mut env);
    (code, env.stdout, env.stderr)
}

#[test]
fn case_sync_list_loopback_wire_and_output() {
    let server = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/case_collection_tokens" => match req.method.as_str() {
            "PATCH" => {
                // ensure_sweep before list()
                if req.query_get("sync_state") != Some("eq.syncing")
                    || req.query_get("sync_started_at") != Some("lt.2026-01-01T00:00:00.000Z")
                    || req.query_get("select").is_some()
                    || req.header("prefer").is_some()
                {
                    return ServerResponse::json(400, r#"{"message":"tampered sweep"}"#);
                }
                let body = json_body(req);
                if body != json!({"sync_state": "failed", "sync_error": "web-server 重启中断（可重试）"}) {
                    return ServerResponse::json(400, r#"{"message":"tampered sweep body"}"#);
                }
                ServerResponse::json(200, "[]")
            }
            "GET" => {
                if req.query_get("select")
                    != Some("id,collection_id,sync_state,tick_count,event_count")
                    || req.query_get("order") != Some("id.asc")
                    || req.query_get("limit") != Some("1000")
                    || req.header("prefer") != Some("count=exact")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered members query"}"#);
                }
                ServerResponse::rows(&[
                    json!({
                        "id": 1,
                        "collection_id": "col-1",
                        "sync_state": "synced",
                        "tick_count": 5,
                        "event_count": 2
                    }),
                    json!({
                        "id": 2,
                        "collection_id": "col-2",
                        "sync_state": "pending",
                        "tick_count": 0,
                        "event_count": 0
                    }),
                ])
                .with_header("Content-Range", "0-1/2")
            }
            _ => ServerResponse::json(405, r#"{"message":"method"}"#),
        },
        "/rest/v1/case_collections" => {
            if req.method == "GET"
                && req.query_get("select") == Some("id,name,description,created_at,updated_at")
                && req.query_get("order") == Some("created_at.desc")
            {
                return ServerResponse::rows(&[
                    json!({"id": "col-1", "name": "ColA", "description": "", "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-01T00:00:00Z"}),
                    json!({"id": "col-2", "name": "ColB", "description": "", "created_at": "2026-01-02T00:00:00Z", "updated_at": "2026-01-02T00:00:00Z"}),
                ]);
            }
            ServerResponse::json(400, r#"{"message":"tampered collections"}"#)
        }
        _ => ServerResponse::json(404, r#"{"message":"nf"}"#),
    });
    let (code, stdout, stderr) = run_case_sync(
        &["--list"],
        server.store(),
        String::new(),
        String::new(),
    );
    assert_eq!(code, 0, "stdout={} stderr={}", stdout, stderr);
    assert_eq!(
        stdout,
        "ColA  [col-1]  1 票 / synced=1 pending=0 failed=0 syncing=0 / 5 ticks\nColB  [col-2]  1 票 / synced=0 pending=1 failed=0 syncing=0 / 0 ticks\n"
    );
    let reqs = server.requests();
    assert_eq!(reqs[0].method, "PATCH");
    assert_eq!(reqs[0].path, "/rest/v1/case_collection_tokens");
    assert_eq!(reqs[1].path, "/rest/v1/case_collections");
    assert_eq!(reqs[2].path, "/rest/v1/case_collection_tokens");
    assert_eq!(reqs[2].method, "GET");
    assert_auth(&reqs);
}

#[test]
fn case_sync_token_sync_loopback_idempotent_second_run() {
    let addr = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string();
    let state = Arc::new(Mutex::new(SyncState {
        token: SyncState::token(&addr),
        events_total: 0,
        ticks_total: 0,
    }));
    let server = FakePostgrest::start(sync_handler(state.clone(), addr.clone()));

    // First run: copies 1 event + 2 ticks, advances both watermarks, marks synced.
    let (code, stdout, stderr) = run_case_sync(
        &["--collection", "ColName", "--token", &addr],
        server.store(),
        String::new(),
        String::new(),
    );
    assert_eq!(code, 0, "stdout={} stderr={}", stdout, stderr);
    assert!(stdout.contains("▶ 集合「ColName」待同步 1 票（串行执行，单票护栏 20 万行）"), "{}", stdout);
    assert!(
        stdout.contains(&format!(
            "[1/1] {}（pending）… [CaseCollectionService] 同步完成: {}@col-1 ticks=2 events=1（本次复制 2）\nOK\n",
            addr, addr
        )),
        "{}",
        stdout
    );
    assert!(stdout.contains("汇总: total=1 synced=1 failed=0 pending=0"), "{}", stdout);
    assert!(!stderr.contains("同步租约冲突让位"));
    {
        let st = state.lock().unwrap_or_else(|p| p.into_inner());
        assert_eq!(st.token["sync_state"], "synced");
        assert_eq!(st.token["tick_watermark_id"], 2);
        assert_eq!(st.token["event_watermark_id"], 7);
        assert_eq!(st.token["tick_count"], 2);
        assert_eq!(st.token["event_count"], 1);
        assert_eq!(st.token["last_synced_at"], "2026-01-01T00:00:00.000Z");
        assert_eq!(st.token["sync_started_at"], Value::Null);
        assert_eq!(st.token["sync_error"], Value::Null);
    }
    let reqs_first = server.requests();
    let count_post = |reqs: &[RecordedRequest], path: &str| {
        reqs.iter().filter(|r| r.method == "POST" && r.path == path).count()
    };
    assert_eq!(count_post(&reqs_first, "/rest/v1/case_events"), 1);
    assert_eq!(count_post(&reqs_first, "/rest/v1/case_ticks"), 1);
    assert!(reqs_first.iter().all(|r| r.method != "DELETE"));
    // PATCH body timestamps come from the injected clock (FixedClock).
    let syncing_patch = reqs_first
        .iter()
        .find(|r| {
            r.method == "PATCH"
                && r.query_get("collection_id") == Some("eq.col-1")
                && json_body(r).get("sync_state").and_then(Value::as_str) == Some("syncing")
        })
        .expect("syncing patch");
    let sp = json_body(syncing_patch);
    assert_eq!(sp["sync_started_at"], "2026-01-01T00:00:00.000Z");
    assert_eq!(sp["sync_error"], Value::Null);
    assert_auth(&reqs_first);

    // Second run: watermarks advanced -> no event/ticks POST; marks synced again.
    let (code2, stdout2, stderr2) = run_case_sync(
        &["--collection", "ColName", "--token", &addr],
        server.store(),
        String::new(),
        String::new(),
    );
    assert_eq!(code2, 0, "stdout={} stderr={}", stdout2, stderr2);
    assert!(
        stdout2.contains(&format!(
            "[1/1] {}（synced）… [CaseCollectionService] 同步完成: {}@col-1 ticks=2 events=1（本次复制 0）\nOK\n",
            addr, addr
        )),
        "{}",
        stdout2
    );
    let reqs_all = server.requests();
    let reqs_second = &reqs_all[reqs_first.len()..];
    assert_eq!(count_post(reqs_second, "/rest/v1/case_events"), 0);
    assert_eq!(count_post(reqs_second, "/rest/v1/case_ticks"), 0);
    assert_eq!(count_post(reqs_second, "/rest/v1/case_events"), 0);
    assert!(reqs_second.iter().all(|r| r.method != "DELETE"));
    let second_posts = reqs_second.iter().filter(|r| r.method == "POST").count();
    assert_eq!(second_posts, 0, "idempotent resume posts nothing");
    // sync_status final GET shape
    let status_get = reqs_second
        .iter()
        .find(|r| {
            r.method == "GET"
                && r.path == "/rest/v1/case_collection_tokens"
                && r.query_get("order") == Some("added_at.asc")
        })
        .expect("status GET");
    assert_eq!(status_get.query_get("limit"), Some("10000"));
    assert_eq!(
        status_get.query_get("select"),
        Some("token_address,sync_state,sync_error,tick_count,event_count,tick_watermark_id,event_watermark_id,last_synced_at")
    );
    all_req_auth_tail(&reqs_all);
}

fn all_req_auth_tail(reqs: &[RecordedRequest]) {
    assert_auth(reqs);
}

#[test]
fn case_sync_event_reconcile_mismatch_fails_and_marks_failed() {
    let addr = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".to_string();
    let state = Arc::new(Mutex::new(SyncState {
        token: SyncState::token(&addr),
        events_total: 0,
        ticks_total: 0,
    }));
    let state_h = state.clone();
    let addr_h = addr.clone();
    let server = FakePostgrest::start(move |req| match req.path.as_str() {
        "/rest/v1/case_collections" => {
            ServerResponse::rows(&[json!({"id": "col-1", "name": "ColName"})])
        }
        "/rest/v1/case_collection_tokens" => match req.method.as_str() {
            "GET" => {
                let sel = req.query_get("select").unwrap_or("");
                if sel == "token_address,sync_state" {
                    return ServerResponse::rows(&[
                        json!({"token_address": addr_h, "sync_state": "pending"}),
                    ]);
                }
                if sel == "id,platform,sync_state,sync_started_at,tick_watermark_id,event_watermark_id" {
                    return ServerResponse::json(
                        200,
                        json!({
                            "id": "row-1",
                            "platform": "fourmeme",
                            "sync_state": "pending",
                            "sync_started_at": null,
                            "tick_watermark_id": 0,
                            "event_watermark_id": 0
                        })
                        .to_string(),
                    );
                }
                if sel == "token_address,sync_state,sync_error,tick_count,event_count,tick_watermark_id,event_watermark_id,last_synced_at" {
                    let st = state_h.lock().unwrap_or_else(|p| p.into_inner()).clone();
                    return ServerResponse::rows(&[json!({
                        "token_address": addr_h,
                        "sync_state": st.token["sync_state"],
                        "sync_error": st.token["sync_error"],
                        "tick_count": 0,
                        "event_count": 0,
                        "tick_watermark_id": 0,
                        "event_watermark_id": 0,
                        "last_synced_at": null
                    })]);
                }
                ServerResponse::json(400, r#"{"message":"unexpected GET"}"#)
            }
            "PATCH" => {
                if req.query_get("collection_id") == Some("eq.col-1") {
                    let body = json_body(req);
                    let mut st = state_h.lock().unwrap_or_else(|p| p.into_inner());
                    if let (Some(tok), Some(patch)) = (st.token.as_object_mut(), body.as_object()) {
                        for (k, v) in patch {
                            tok.insert(k.clone(), v.clone());
                        }
                    }
                }
                ServerResponse::json(200, "[]")
            }
            _ => ServerResponse::json(405, r#"{"message":"method"}"#),
        },
        "/rest/v1/wss_events" => {
            // 1 row returned but count says 2 -> reconciliation mismatch.
            ServerResponse::rows(&[json!({
                "id": 7,
                "kind": "token_create",
                "platform": "fourmeme",
                "payload": {},
                "block_time": "2026-01-01T00:00:00.000Z"
            })])
            .with_header("Content-Range", "0-0/2")
        }
        _ => ServerResponse::json(404, r#"{"message":"nf"}"#),
    });
    let (code, stdout, stderr) = run_case_sync(
        &["--collection", "ColName", "--token", &addr],
        server.store(),
        String::new(),
        String::new(),
    );
    assert_eq!(code, 2, "stdout={} stderr={}", stdout, stderr);
    assert!(
        stdout.contains("FAILED: 事件步对账失配（无序页 1 ≠ count 2）"),
        "{}",
        stdout
    );
    assert!(stderr.contains(&format!("  {}: 事件步对账失配（无序页 1 ≠ count 2）", addr)), "{}", stderr);
    assert!(stdout.contains("汇总: total=1 synced=0 failed=1 pending=0"), "{}", stdout);
    {
        let st = state.lock().unwrap_or_else(|p| p.into_inner());
        assert_eq!(st.token["sync_state"], "failed");
        assert_eq!(st.token["sync_error"], "事件步对账失配（无序页 1 ≠ count 2）");
    }
    let reqs = server.requests();
    assert!(reqs.iter().all(|r| !(r.method == "POST" && r.path == "/rest/v1/case_events")));
    assert!(reqs.iter().all(|r| r.method != "DELETE"));
    assert_auth(&reqs);
}

#[test]
fn case_sync_lease_yield_is_silent_ok() {
    let addr = "0xcccccccccccccccccccccccccccccccccccccccc".to_string();
    let server = FakePostgrest::start({
        let addr = addr.clone();
        move |req| match req.path.as_str() {
            "/rest/v1/case_collections" => {
                ServerResponse::rows(&[json!({"id": "col-1", "name": "ColName"})])
            }
            "/rest/v1/case_collection_tokens" => match req.method.as_str() {
                "GET" => {
                    let sel = req.query_get("select").unwrap_or("");
                    if sel == "token_address,sync_state" {
                        return ServerResponse::rows(&[
                            json!({"token_address": addr, "sync_state": "syncing"}),
                        ]);
                    }
                    if sel == "id,platform,sync_state,sync_started_at,tick_watermark_id,event_watermark_id" {
                        return ServerResponse::json(
                            200,
                            json!({
                                "id": "row-1",
                                "platform": "fourmeme",
                                "sync_state": "syncing",
                                "sync_started_at": "2026-01-01T00:00:00.000Z",
                                "tick_watermark_id": 0,
                                "event_watermark_id": 0
                            })
                            .to_string(),
                        );
                    }
                    return ServerResponse::rows(&[json!({
                        "token_address": addr,
                        "sync_state": "syncing",
                        "sync_error": null,
                        "tick_count": 0,
                        "event_count": 0,
                        "tick_watermark_id": 0,
                        "event_watermark_id": 0,
                        "last_synced_at": null
                    })]);
                }
                "PATCH" => ServerResponse::json(200, "[]"),
                _ => ServerResponse::json(405, r#"{"message":"method"}"#),
            },
            _ => ServerResponse::json(404, r#"{"message":"nf"}"#),
        }
    });
    let (code, stdout, stderr) = run_case_sync(
        &["--collection", "ColName", "--token", &addr],
        server.store(),
        String::new(),
        String::new(),
    );
    assert_eq!(code, 0, "stdout={} stderr={}", stdout, stderr);
    assert!(stdout.contains(&format!("[1/1] {}（syncing）… OK", addr)), "{}", stdout);
    assert!(stderr.contains("同步租约冲突让位"), "{}", stderr);
    assert!(stdout.contains("汇总: total=1 synced=0 failed=0 pending=0"), "{}", stdout);
    let reqs = server.requests();
    // No syncing/updating PATCH: only the restart sweep PATCH (if any) touches DB write.
    for r in &reqs {
        if r.method == "PATCH" {
            assert_eq!(r.query_get("collection_id"), None, "lease yield must not update member");
            assert_eq!(r.query_get("sync_state"), Some("eq.syncing"));
        }
    }
    assert!(!reqs.iter().any(|r| r.method == "POST"));
    assert_auth(&reqs);
}
