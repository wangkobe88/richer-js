//! M3 `exp-cleanup` + legacy four-step production PostgREST gateway loopback
//! E2E. Zero real DB / external network / real deletion: destructive paths run
//! only against an in-memory fake PostgREST server.
//!
//! Safety invariants locked here:
//! - dry-run performs GET/HEAD only (zero DELETE/POST/PATCH);
//! - `--commit` requires preconditions (ticks=0, all backtest/stopped, archive
//!   id set matches) before any DELETE;
//! - child rows are deleted before the experiment row, with exact select=id
//!   returning shape and `Prefer: return=representation`;
//! - archive md5 / readback files written; no secret leaks.

mod support;

use std::fs;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use richer_cli::exp_cleanup::{
    run_exp_cleanup, ExpCleanupEnv, FakeDerivedRunner, FakeProcProbe, FakeTarRunner,
};
use richer_cli::exp_cleanup_legacy::{
    run_exp_cleanup_archive, run_exp_cleanup_delete, run_exp_cleanup_list,
    run_exp_cleanup_readback,
};
use richer_cli::prod_gateways::ProdExpCleanupGateway;
use richer_core::{Clock, FixedClock};
use serde_json::{json, Value};
use support::{assert_service_auth, FakePostgrest, RecordedRequest, ServerResponse, TEST_SERVICE_KEY};

static TMP_SEQ: AtomicUsize = AtomicUsize::new(0);

fn tmp_dir(tag: &str) -> PathBuf {
    let seq = TMP_SEQ.fetch_add(1, Ordering::SeqCst);
    let p = std::env::temp_dir().join(format!(
        "richer-m3-cleanup-{}-{}-{}",
        tag,
        std::process::id(),
        seq
    ));
    fs::create_dir_all(&p).expect("create temp dir");
    p
}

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

fn count_header(n: i64) -> ServerResponse {
    let cr = if n > 0 {
        format!("0-{}/{}", n - 1, n)
    } else {
        "*/0".to_string()
    };
    head_ok().with_header("Content-Range", &cr)
}

fn in_values(q: &str) -> Vec<String> {
    q.strip_prefix("in.(")
        .and_then(|s| s.strip_suffix(')'))
        .map(|s| {
            s.split(',')
                .filter(|x| !x.is_empty())
                .map(|x| x.trim_matches('"').to_string())
                .collect()
        })
        .unwrap_or_default()
}

fn eq_value(q: &str) -> Option<String> {
    q.strip_prefix("eq.").map(|s| s.to_string())
}

fn project(row: &Value, cols: &str) -> Value {
    if cols == "*" {
        return row.clone();
    }
    let mut out = serde_json::Map::new();
    for raw in cols.split(',') {
        let c = raw.trim();
        if c.starts_with("config->") {
            // PostgREST JSON-path aliases; cleanup logic only needs the fields
            // below, but keep config for completeness.
            if let Some(v) = row.get("config") {
                out.insert("config".to_string(), v.clone());
            }
            continue;
        }
        if let Some(v) = row.get(c) {
            out.insert(c.to_string(), v.clone());
        }
    }
    Value::Object(out)
}

#[derive(Clone, Default)]
struct CleanupState {
    experiments: Vec<Value>,
    signals: Vec<Value>,
    trades: Vec<Value>,
    tokens: Vec<Value>,
}

impl CleanupState {
    fn table(&self, table: &str) -> &[Value] {
        match table {
            "experiments" => &self.experiments,
            "strategy_signals" => &self.signals,
            "trades" => &self.trades,
            "experiment_tokens" => &self.tokens,
            _ => &[],
        }
    }
    fn table_mut(&mut self, table: &str) -> Option<&mut Vec<Value>> {
        match table {
            "experiments" => Some(&mut self.experiments),
            "strategy_signals" => Some(&mut self.signals),
            "trades" => Some(&mut self.trades),
            "experiment_tokens" => Some(&mut self.tokens),
            _ => None,
        }
    }
}

fn exp_row(id: &str, name: &str, mode: &str, status: &str, created: &str, config: Value) -> Value {
    json!({
        "id": id,
        "experiment_name": name,
        "experiment_description": "",
        "status": status,
        "trading_mode": mode,
        "created_at": created,
        "config": config
    })
}

fn handle_cleanup_request(
    state: &Arc<Mutex<CleanupState>>,
    ticks_override: Option<i64>,
    req: &RecordedRequest,
) -> ServerResponse {
    let path = req.path.rsplit('/').next().unwrap_or("");
    let table = path;
    match table {
        "experiments" => match req.method.as_str() {
            "GET" => {
                let sel = req.query_get("select").unwrap_or("");
                let st = state.lock().unwrap_or_else(|p| p.into_inner()).clone();
                let mut rows: Vec<Value> = st.experiments.clone();
                if let Some(idq) = req.query_get("id") {
                    if idq.starts_with("in.(") {
                        let ids = in_values(idq);
                        rows.retain(|r| ids.iter().any(|id| r["id"] == id.as_str()));
                    } else if let Some(id) = eq_value(idq) {
                        rows.retain(|r| r["id"] == id.as_str());
                    } else {
                        return ServerResponse::json(400, r#"{"message":"tampered id filter"}"#);
                    }
                }
                rows.sort_by(|a, b| {
                    a["id"]
                        .as_str()
                        .unwrap_or("")
                        .cmp(b["id"].as_str().unwrap_or(""))
                });
                let total = rows.len() as i64;
                let off = req
                    .query_get("offset")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(0);
                let lim = req
                    .query_get("limit")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(rows.len());
                let page: Vec<Value> = rows
                    .into_iter()
                    .skip(off)
                    .take(lim)
                    .map(|r| project(&r, sel))
                    .collect();
                let mut resp = ServerResponse::rows(&page);
                if req.header("prefer") == Some("count=exact") {
                    resp = resp.with_header("Content-Range", &format!("0-{}/{}", page.len().saturating_sub(1), total));
                }
                resp
            }
            "HEAD" => {
                if req.query_get("select") != Some("id")
                    || req.header("prefer") != Some("count=exact")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered experiments head"}"#);
                }
                let st = state.lock().unwrap_or_else(|p| p.into_inner()).clone();
                let mut rows: Vec<Value> = st.experiments.clone();
                if let Some(idq) = req.query_get("id") {
                    let ids = if idq.starts_with("in.(") {
                        in_values(idq)
                    } else if let Some(id) = eq_value(idq) {
                        vec![id]
                    } else {
                        return ServerResponse::json(400, r#"{"message":"tampered id filter"}"#);
                    };
                    rows.retain(|r| ids.iter().any(|id| r["id"] == id.as_str()));
                }
                count_header(rows.len() as i64)
            }
            "DELETE" => {
                if req.query_get("select") != Some("id")
                    || req.header("prefer") != Some("return=representation")
                    || req.body.is_some()
                {
                    return ServerResponse::json(400, r#"{"message":"tampered experiments delete"}"#);
                }
                let id = match req.query_get("id").and_then(eq_value) {
                    Some(v) => v,
                    None => return ServerResponse::json(400, r#"{"message":"tampered delete id"}"#),
                };
                let mut st = state.lock().unwrap_or_else(|p| p.into_inner());
                let before = st.experiments.len();
                st.experiments.retain(|r| r["id"] != id.as_str());
                let deleted = if st.experiments.len() != before {
                    vec![json!({"id": id})]
                } else {
                    Vec::new()
                };
                ServerResponse::rows(&deleted)
            }
            _ => ServerResponse::json(405, r#"{"message":"method"}"#),
        },
        "trades" | "strategy_signals" | "experiment_tokens" => match req.method.as_str() {
            "GET" => {
                let sel = req.query_get("select").unwrap_or("");
                let st = state.lock().unwrap_or_else(|p| p.into_inner()).clone();
                let mut rows: Vec<Value> = st.table(table).to_vec();
                if let Some(eq) = req.query_get("experiment_id") {
                    let id = match eq_value(eq) {
                        Some(v) => v,
                        None => return ServerResponse::json(400, r#"{"message":"tampered exp filter"}"#),
                    };
                    rows.retain(|r| r["experiment_id"] == id.as_str());
                }
                let off = req
                    .query_get("offset")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(0);
                let lim = req
                    .query_get("limit")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(rows.len());
                let page: Vec<Value> = rows
                    .into_iter()
                    .skip(off)
                    .take(lim)
                    .map(|r| project(&r, sel))
                    .collect();
                ServerResponse::rows(&page)
            }
            "HEAD" => {
                if req.query_get("select") != Some("id")
                    || req.header("prefer") != Some("count=exact")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered child head"}"#);
                }
                let st = state.lock().unwrap_or_else(|p| p.into_inner()).clone();
                let mut rows: Vec<Value> = st.table(table).to_vec();
                if let Some(f) = req.query_get("experiment_id") {
                    if f.starts_with("in.(") {
                        let ids = in_values(f);
                        rows.retain(|r| ids.iter().any(|id| r["experiment_id"] == id.as_str()));
                    } else if let Some(id) = eq_value(f) {
                        rows.retain(|r| r["experiment_id"] == id.as_str());
                    } else {
                        return ServerResponse::json(400, r#"{"message":"tampered exp filter"}"#);
                    }
                } else {
                    return ServerResponse::json(400, r#"{"message":"missing exp filter"}"#);
                }
                count_header(rows.len() as i64)
            }
            "DELETE" => {
                if req.query_get("select") != Some("id")
                    || req.header("prefer") != Some("return=representation")
                    || req.body.is_some()
                {
                    return ServerResponse::json(400, r#"{"message":"tampered child delete"}"#);
                }
                let eid = match req.query_get("experiment_id").and_then(eq_value) {
                    Some(v) => v,
                    None => return ServerResponse::json(400, r#"{"message":"missing exp filter"}"#),
                };
                let ids_q = match req.query_get("id") {
                    Some(v) if v.starts_with("in.(") => v,
                    _ => return ServerResponse::json(400, r#"{"message":"tampered id in delete"}"#),
                };
                let ids = in_values(ids_q);
                let mut st = state.lock().unwrap_or_else(|p| p.into_inner());
                let mut deleted: Vec<Value> = Vec::new();
                if let Some(vec) = st.table_mut(table) {
                    vec.retain(|r| {
                        let hit = r["experiment_id"] == eid.as_str()
                            && ids.iter().any(|id| r["id"] == id.as_str());
                        if hit {
                            deleted.push(json!({"id": r["id"]}));
                            false
                        } else {
                            true
                        }
                    });
                }
                ServerResponse::rows(&deleted)
            }
            _ => ServerResponse::json(405, r#"{"message":"method"}"#),
        },
        _ => {
            // remaining readback child tables: HEAD count only
            if req.method == "HEAD" {
                if req.query_get("select") != Some("id")
                    || req.header("prefer") != Some("count=exact")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered readback head"}"#);
                }
                let n = if table == "wss_price_ticks" {
                    ticks_override.unwrap_or(0)
                } else {
                    0
                };
                count_header(n)
            } else {
                ServerResponse::json(400, r#"{"message":"unexpected table request"}"#)
            }
        }
    }
}

fn make_env(root: PathBuf, store: richer_cli::prod_gateways::ProdStore) -> ExpCleanupEnv {
    let mut env = ExpCleanupEnv::with_gateway(
        root,
        fixed_clock(),
        Box::new(ProdExpCleanupGateway::new(store)),
    );
    env.proc_probe = Box::new(FakeProcProbe {
        out: String::new(),
        err: None,
    });
    env.derived = Box::new(FakeDerivedRunner::default());
    env.tar = Box::new(FakeTarRunner::default());
    env
}

fn args(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

fn assert_methods(reqs: &[RecordedRequest], allowed: &[&str]) {
    for r in reqs {
        assert!(
            allowed.iter().any(|m| *m == r.method),
            "unexpected method {} {}",
            r.method,
            r.path
        );
        assert_service_auth(r, TEST_SERVICE_KEY);
        assert!(!r.body.as_deref().unwrap_or("").contains(TEST_SERVICE_KEY));
    }
}

fn mixed_state() -> Arc<Mutex<CleanupState>> {
    Arc::new(Mutex::new(CleanupState {
        experiments: vec![
            exp_row(
                "e1",
                "bt-one",
                "backtest",
                "stopped",
                "2026-01-01T00:00:00Z",
                json!({"pointTypes": {"active": {"normal": true}}, "strategyId": "p1"}),
            ),
            exp_row(
                "e2",
                "bt-two",
                "backtest",
                "stopped",
                "2026-01-02T00:00:00Z",
                json!({"strategyId": "p1"}),
            ),
            exp_row(
                "v1",
                "virt-keep",
                "virtual",
                "running",
                "2026-01-03T00:00:00Z",
                json!({}),
            ),
        ],
        signals: vec![],
        trades: vec![],
        tokens: vec![],
    }))
}

#[test]
fn exp_cleanup_dry_run_loopback_zero_mutations() {
    let state = mixed_state();
    let state_h = state.clone();
    let server = FakePostgrest::start(move |req| handle_cleanup_request(&state_h, None, req));
    let root = tmp_dir("dry");
    let arch = root.join("arch");
    let mut env = make_env(root.clone(), server.store());
    let code = run_exp_cleanup(
        &args(&[
            "--match",
            "^bt-",
            "--archive-dir",
            arch.to_str().unwrap(),
        ]),
        &mut env,
    );
    assert_eq!(code, 0, "logs={:?} stderr={:?}", env.logs, env.stderr);
    let joined = env.logs.join("\n");
    assert!(joined.contains("DRY_RUN_OK 候选 2 行全部 backtest 且不在运行、ticks 归属 0"), "{}", joined);
    assert!(!arch.exists(), "dry-run must not create archive dir");
    let reqs = server.requests();
    assert_methods(&reqs, &["GET", "HEAD"]);
    // No mutation methods whatsoever (including DELETE/POST/PATCH).
    assert!(!reqs.iter().any(|r| matches!(r.method.as_str(), "DELETE" | "POST" | "PATCH")));
    let list_req = reqs
        .iter()
        .find(|r| r.path == "/rest/v1/experiments")
        .expect("experiments page");
    assert_eq!(
        list_req.query_get("select"),
        Some("id,experiment_name,experiment_description,status,trading_mode,created_at,config->pointTypes->active,config->>strategyId")
    );
    assert_eq!(list_req.query_get("order"), Some("id.asc"));
    assert_eq!(list_req.query_get("offset"), Some("0"));
    assert_eq!(list_req.query_get("limit"), Some("1000"));
    let trade_req = reqs
        .iter()
        .find(|r| r.path == "/rest/v1/trades")
        .expect("trades query");
    assert_eq!(
        trade_req.query_get("select"),
        Some("id,trade_status,trade_direction,input_currency,input_amount,output_currency,output_amount")
    );
    assert_eq!(trade_req.query_get("limit"), Some("5000"));
    assert!(trade_req.query_get("experiment_id").unwrap().starts_with("eq."));
    let sig_head = reqs
        .iter()
        .find(|r| r.path == "/rest/v1/strategy_signals")
        .expect("signals count");
    assert_eq!(sig_head.method, "HEAD");
    assert_eq!(sig_head.query_get("select"), Some("id"));
    assert_eq!(sig_head.header("prefer"), Some("count=exact"));
    let ticks_head = reqs
        .iter()
        .find(|r| r.path == "/rest/v1/wss_price_ticks")
        .expect("ticks count");
    assert_eq!(ticks_head.method, "HEAD");
    assert_eq!(ticks_head.query_get("select"), Some("id"));
    assert_eq!(ticks_head.query_get("experiment_id"), Some("in.(e1,e2)"));
    // state untouched
    assert_eq!(state.lock().unwrap().experiments.len(), 3);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn exp_cleanup_commit_loopback_archive_child_delete_readback() {
    let state = Arc::new(Mutex::new(CleanupState {
        experiments: vec![
            exp_row(
                "e1",
                "bt-one",
                "backtest",
                "stopped",
                "2026-01-01T00:00:00Z",
                json!({"strategyId": "p1"}),
            ),
            exp_row(
                "v1",
                "virt-keep",
                "virtual",
                "stopped",
                "2026-01-03T00:00:00Z",
                json!({}),
            ),
        ],
        signals: vec![
            json!({"id": "s1", "experiment_id": "e1"}),
            json!({"id": "s2", "experiment_id": "e1"}),
        ],
        trades: vec![],
        tokens: vec![],
    }));
    let state_h = state.clone();
    let server = FakePostgrest::start(move |req| handle_cleanup_request(&state_h, None, req));
    let root = tmp_dir("commit");
    let arch = root.join("arch");
    let mut env = make_env(root.clone(), server.store());
    let code = run_exp_cleanup(
        &args(&[
            "--match",
            "^bt-",
            "--archive-dir",
            arch.to_str().unwrap(),
            "--commit",
            "--skip-derived",
        ]),
        &mut env,
    );
    assert_eq!(code, 0, "logs={:?} stderr={:?}", env.logs, env.stderr);
    let joined = env.logs.join("\n");
    assert!(joined.contains("ARCHIVE_OK 1 行"), "{}", joined);
    assert!(joined.contains("跳过派生数据导出（--skip-derived）"), "{}", joined);
    assert!(joined.contains("ASSERT_OK 待删 1 行"), "{}", joined);
    assert!(joined.contains("READBACK_OK 删除集剩余 0｜11 张子表残留全 0｜悬空引用 0｜保留 1 行在位"), "{}", joined);
    // files written
    assert!(arch.join("experiments-archive.json").exists());
    assert!(arch.join("cleanup-list-step1.json").exists());
    assert!(arch.join("cleanup.log").exists());
    assert!(arch.join("readback.json").exists());
    let archive: Value =
        serde_json::from_str(&fs::read_to_string(arch.join("experiments-archive.json")).unwrap()).unwrap();
    assert_eq!(archive["count"], 1);
    assert_eq!(archive["experiments"][0]["id"], "e1");
    assert!(archive["experiments"][0]["config"]["strategyId"] == "p1");
    let readback: Value =
        serde_json::from_str(&fs::read_to_string(arch.join("readback.json")).unwrap()).unwrap();
    assert_eq!(readback["experiments"]["total"], 1);
    assert_eq!(readback["experiments"]["returned"], 1);
    assert_eq!(readback["experiments"]["deletedSetRemaining"], 0);
    assert_eq!(readback["children"].as_object().unwrap().len(), 11);
    assert!(arch.join("delete-log-1767225600000.json").exists());
    // state mutated only after assertions
    let st = state.lock().unwrap();
    assert_eq!(st.experiments.len(), 1);
    assert_eq!(st.experiments[0]["id"], "v1");
    assert!(st.signals.is_empty());
    let reqs = server.requests();
    assert_methods(&reqs, &["GET", "HEAD", "DELETE"]);
    let archive_get = reqs
        .iter()
        .position(|r| {
            r.method == "GET"
                && r.path == "/rest/v1/experiments"
                && r.query_get("select") == Some("*")
                && r.query_get("id") == Some("in.(e1)")
        })
        .expect("archive GET");
    let first_delete = reqs
        .iter()
        .position(|r| r.method == "DELETE")
        .expect("a DELETE");
    assert!(archive_get < first_delete, "archive before any DELETE");
    let sig_del = reqs
        .iter()
        .position(|r| r.method == "DELETE" && r.path == "/rest/v1/strategy_signals")
        .expect("signal delete");
    let exp_del = reqs
        .iter()
        .position(|r| r.method == "DELETE" && r.path == "/rest/v1/experiments")
        .expect("experiment delete");
    assert!(sig_del < exp_del, "children deleted before experiment row");
    let sd = &reqs[sig_del];
    assert_eq!(sd.query_get("experiment_id"), Some("eq.e1"));
    assert_eq!(sd.query_get("id"), Some("in.(s1,s2)"));
    assert_eq!(sd.query_get("select"), Some("id"));
    assert_eq!(sd.header("prefer"), Some("return=representation"));
    let ed = &reqs[exp_del];
    assert_eq!(ed.query_get("id"), Some("eq.e1"));
    assert_eq!(ed.query_get("select"), Some("id"));
    assert_eq!(ed.header("prefer"), Some("return=representation"));
    // no PATCH/POST anywhere
    assert!(!reqs.iter().any(|r| matches!(r.method.as_str(), "PATCH" | "POST")));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn exp_cleanup_refusals_and_archive_mismatch_do_zero_deletes() {
    // 1) wss_price_ticks rows > 0 — aborts even with --commit, zero DELETE.
    let state = mixed_state();
    let state_h = state.clone();
    let server = FakePostgrest::start(move |req| handle_cleanup_request(&state_h, Some(3), req));
    let root = tmp_dir("ticks");
    let arch = root.join("arch");
    let mut env = make_env(root.clone(), server.store());
    let code = run_exp_cleanup(
        &args(&[
            "--match",
            "^bt-",
            "--archive-dir",
            arch.to_str().unwrap(),
            "--commit",
            "--skip-derived",
        ]),
        &mut env,
    );
    assert_eq!(code, 1, "logs={:?} stderr={:?}", env.logs, env.stderr);
    assert!(env.stderr.join("\n").contains("wss_price_ticks 有 3 行归属这些实验——中止"), "{:?}", env.stderr);
    assert!(!arch.exists(), "no archive dir on abort");
    let reqs = server.requests();
    assert_methods(&reqs, &["GET", "HEAD"]);
    assert!(!reqs.iter().any(|r| r.method == "DELETE"));

    // 2) non-backtest candidate (from --list) — abort before any DELETE.
    let state_nb = mixed_state();
    let state_h = state_nb.clone();
    let server_nb = FakePostgrest::start(move |req| handle_cleanup_request(&state_h, None, req));
    let root_nb = tmp_dir("nonbt");
    let arch_nb = root_nb.join("arch");
    let bad_list = root_nb.join("list.json");
    fs::write(
        &bad_list,
        json!({
            "match": ".",
            "keep": [],
            "candidates": [{
                "id": "v1",
                "experiment_name": "virt-keep",
                "status": "stopped",
                "trading_mode": "virtual",
                "created_at": "2026-01-03T00:00:00Z"
            }]
        })
        .to_string(),
    )
    .unwrap();
    let mut env_nb = make_env(root_nb.clone(), server_nb.store());
    let code_nb = run_exp_cleanup(
        &args(&[
            "--list",
            bad_list.to_str().unwrap(),
            "--archive-dir",
            arch_nb.to_str().unwrap(),
            "--commit",
            "--skip-derived",
        ]),
        &mut env_nb,
    );
    assert_eq!(code_nb, 1, "logs={:?} stderr={:?}", env_nb.logs, env_nb.stderr);
    assert!(env_nb.stderr.join("\n").contains("候选含非回测模式：v1 virtual"), "{:?}", env_nb.stderr);
    assert!(!server_nb.requests().iter().any(|r| r.method == "DELETE"));
    assert!(!arch_nb.exists());

    // 3) existing archive row set mismatch — abort before any DELETE.
    let state_am = mixed_state();
    let state_h = state_am.clone();
    let server_am = FakePostgrest::start(move |req| handle_cleanup_request(&state_h, None, req));
    let root_am = tmp_dir("archmismatch");
    let arch_am = root_am.join("arch");
    fs::create_dir_all(&arch_am).unwrap();
    fs::write(
        arch_am.join("experiments-archive.json"),
        json!({"at": "x", "match": "^bt-", "count": 1, "experiments": [{"id": "other"}]}).to_string(),
    )
    .unwrap();
    let mut env_am = make_env(root_am.clone(), server_am.store());
    let code_am = run_exp_cleanup(
        &args(&[
            "--match",
            "^bt-",
            "--archive-dir",
            arch_am.to_str().unwrap(),
            "--commit",
            "--skip-derived",
        ]),
        &mut env_am,
    );
    assert_eq!(code_am, 1, "logs={:?} stderr={:?}", env_am.logs, env_am.stderr);
    assert!(env_am.stderr.join("\n").contains("既有归档行集 ≠ 本次清单"), "{:?}", env_am.stderr);
    let reqs_am = server_am.requests();
    assert_methods(&reqs_am, &["GET", "HEAD"]);
    assert!(!reqs_am.iter().any(|r| r.method == "DELETE"));
    // state intact
    assert_eq!(state_am.lock().unwrap().experiments.len(), 3);
    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_dir_all(&root_nb);
    let _ = fs::remove_dir_all(&root_am);
}

#[test]
fn legacy_list_archive_delete_readback_loopback() {
    let state = Arc::new(Mutex::new(CleanupState {
        experiments: vec![
            exp_row(
                "e1",
                "bt-one",
                "backtest",
                "stopped",
                "2026-01-01T00:00:00Z",
                json!({"strategyId": "p1"}),
            ),
            exp_row(
                "v1",
                "virt-keep",
                "virtual",
                "stopped",
                "2026-01-03T00:00:00Z",
                json!({}),
            ),
        ],
        signals: vec![json!({"id": "s1", "experiment_id": "e1"})],
        trades: vec![],
        tokens: vec![],
    }));
    let state_h = state.clone();
    let server = FakePostgrest::start(move |req| handle_cleanup_request(&state_h, None, req));
    let root = tmp_dir("legacy");
    let list_file = root.join("step1.json");
    let arch_dir = root.join("arch");

    // 1) list (read-only).
    let mut env = make_env(root.clone(), server.store());
    let code = run_exp_cleanup_list(
        &args(&[
            "--match",
            "^bt-",
            "--out",
            list_file.to_str().unwrap(),
        ]),
        &mut env,
    );
    assert_eq!(code, 0, "logs={:?} stderr={:?}", env.logs, env.stderr);
    assert!(list_file.exists());
    let listed: Value = serde_json::from_str(&fs::read_to_string(&list_file).unwrap()).unwrap();
    assert_eq!(listed["candidates"][0]["id"], "e1");
    assert_eq!(listed["total"], 2);
    let reqs_list = server.requests();
    assert_methods(&reqs_list, &["GET", "HEAD"]);
    assert!(!reqs_list.iter().any(|r| r.method == "DELETE"));
    let page = &reqs_list[0];
    assert_eq!(page.path, "/rest/v1/experiments");
    assert_eq!(
        page.query_get("select"),
        Some("id,experiment_name,experiment_description,status,trading_mode,created_at,config->pointTypes->active,config->>strategyId")
    );
    assert_eq!(page.query_get("order"), Some("id.asc"));
    assert_eq!(page.query_get("offset"), Some("0"));
    assert_eq!(page.query_get("limit"), Some("1000"));
    // legacy ticks count chunk 50 / signals count present
    assert!(reqs_list.iter().any(|r| r.path == "/rest/v1/wss_price_ticks"
        && r.method == "HEAD"
        && r.query_get("experiment_id") == Some("in.(e1)")));
    assert!(reqs_list.iter().any(|r| r.path == "/rest/v1/strategy_signals"
        && r.method == "HEAD"
        && r.query_get("experiment_id") == Some("eq.e1")));

    // 2) archive (read-only export).
    let before_archive = server.requests().len();
    let mut env_a = make_env(root.clone(), server.store());
    let code = run_exp_cleanup_archive(
        &args(&[
            list_file.to_str().unwrap(),
            arch_dir.to_str().unwrap(),
        ]),
        &mut env_a,
    );
    assert_eq!(code, 0, "logs={:?} stderr={:?}", env_a.logs, env_a.stderr);
    assert!(env_a.logs.join("\n").contains("ARCHIVE_OK 1 行"));
    assert!(arch_dir.join("experiments-archive.json").exists());
    assert!(arch_dir.join("cleanup-list-step1.json").exists());
    let arch_reqs = &server.requests()[before_archive..];
    assert_methods(arch_reqs, &["GET"]);
    assert_eq!(arch_reqs[0].path, "/rest/v1/experiments");
    assert_eq!(arch_reqs[0].query_get("select"), Some("*"));
    assert_eq!(arch_reqs[0].query_get("id"), Some("in.(e1)"));

    // 3) delete (commit path; fake DB only).
    let before_delete = server.requests().len();
    let mut env_d = make_env(root.clone(), server.store());
    let code = run_exp_cleanup_delete(
        &args(&[
            list_file.to_str().unwrap(),
            arch_dir.to_str().unwrap(),
        ]),
        &mut env_d,
    );
    assert_eq!(code, 0, "logs={:?} stderr={:?}", env_d.logs, env_d.stderr);
    assert!(env_d.logs.join("\n").contains("ASSERT_OK 剩余候选 1 行"), "{:?}", env_d.logs);
    assert!(env_d.logs.iter().any(|l| l.contains("✓ e1｜bt-one")));
    {
        let st = state.lock().unwrap();
        assert_eq!(st.experiments.len(), 1);
        assert_eq!(st.experiments[0]["id"], "v1");
        assert!(st.signals.is_empty());
    }
    let del_reqs = &server.requests()[before_delete..];
    assert_methods(del_reqs, &["GET", "HEAD", "DELETE"]);
    let sig = del_reqs
        .iter()
        .position(|r| r.method == "DELETE" && r.path == "/rest/v1/strategy_signals")
        .expect("legacy signal delete");
    let exp = del_reqs
        .iter()
        .position(|r| r.method == "DELETE" && r.path == "/rest/v1/experiments")
        .expect("legacy experiment delete");
    assert!(sig < exp);
    assert_eq!(del_reqs[sig].query_get("select"), Some("id"));
    assert_eq!(del_reqs[sig].query_get("experiment_id"), Some("eq.e1"));
    assert_eq!(del_reqs[sig].query_get("id"), Some("in.(s1)"));
    assert_eq!(del_reqs[exp].query_get("id"), Some("eq.e1"));
    assert_eq!(del_reqs[exp].query_get("select"), Some("id"));
    assert_eq!(del_reqs[exp].header("prefer"), Some("return=representation"));

    // 4) independent readback (read-only).
    let before_rb = server.requests().len();
    let mut env_rb = make_env(root.clone(), server.store());
    let code = run_exp_cleanup_readback(
        &args(&[list_file.to_str().unwrap()]),
        &mut env_rb,
    );
    assert_eq!(code, 0, "logs={:?} stderr={:?}", env_rb.logs, env_rb.stderr);
    let rb_reqs = &server.requests()[before_rb..];
    assert_methods(rb_reqs, &["GET", "HEAD"]);
    assert_eq!(rb_reqs[0].path, "/rest/v1/experiments");
    assert_eq!(
        rb_reqs[0].query_get("select"),
        Some("id,experiment_name,status,trading_mode,config")
    );
    assert_eq!(rb_reqs[0].header("prefer"), Some("count=exact"));
    // 11 child-table counts with experiment_id in chunk of 10
    let child_heads: Vec<&RecordedRequest> = rb_reqs
        .iter()
        .filter(|r| r.method == "HEAD" && r.path != "/rest/v1/experiments")
        .collect();
    assert_eq!(child_heads.len(), 11);
    for r in child_heads {
        assert_eq!(r.query_get("select"), Some("id"));
        assert_eq!(r.query_get("experiment_id"), Some("in.(e1)"));
        assert_eq!(r.header("prefer"), Some("count=exact"));
    }
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn legacy_readback_dangling_ref_and_delete_archive_mismatch() {
    // Dangling ref: remaining experiment config mentions deleted e1 -> exit 3.
    let server = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/experiments" => {
            if req.method == "GET" && req.query_get("select") == Some("id,experiment_name,status,trading_mode,config") {
                return ServerResponse::rows(&[json!({
                    "id": "v1",
                    "experiment_name": "keep",
                    "status": "stopped",
                    "trading_mode": "virtual",
                    "config": {"sourceExperimentId": "e1"}
                })])
                .with_header("Content-Range", "0-0/1");
            }
            ServerResponse::json(400, r#"{"message":"tampered"}"#)
        }
        _ => {
            if req.method == "HEAD" {
                count_header(0)
            } else {
                ServerResponse::json(400, r#"{"message":"tampered"}"#)
            }
        }
    });
    let root = tmp_dir("rb-dangling");
    let list_file = root.join("list.json");
    fs::write(&list_file, json!({"match":"^bt-","keep":[],"candidates":[{"id":"e1"}]}).to_string()).unwrap();
    let mut env = make_env(root.clone(), server.store());
    let code = run_exp_cleanup_readback(&args(&[list_file.to_str().unwrap()]), &mut env);
    assert_eq!(code, 3, "logs={:?} stderr={:?}", env.logs, env.stderr);
    assert!(env.logs.join("\n").contains("\"v1 keep → e1\""), "{:?}", env.logs);

    // Legacy delete archive mismatch -> exit 9 ABORT, zero DELETE.
    let arch = root.join("arch-bad");
    fs::create_dir_all(&arch).unwrap();
    fs::write(
        arch.join("experiments-archive.json"),
        json!({"experiments": [{"id": "other"}]}).to_string(),
    )
    .unwrap();
    let server2 = FakePostgrest::start(|_| ServerResponse::json(500, r#"{"message":"should not be called"}"#));
    let mut env2 = make_env(root.clone(), server2.store());
    let code2 = run_exp_cleanup_delete(
        &args(&[list_file.to_str().unwrap(), arch.to_str().unwrap()]),
        &mut env2,
    );
    assert_eq!(code2, 9, "stderr={:?}", env2.stderr);
    assert!(env2.stderr.join("\n").contains("ABORT 归档行集 ≠ 清单"), "{:?}", env2.stderr);
    assert!(server2.requests().is_empty(), "archive mismatch must abort before DB access");
    let _ = fs::remove_dir_all(&root);
}
