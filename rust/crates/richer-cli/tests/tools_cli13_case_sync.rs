//! M3-T9 `case-sync` CLI tests: JS-oracle fixture parity
//! (`rust/fixtures/analysis/tools/case_collection_sync_cli.json`, recorded from
//! the real `scripts/sync-case-collection.cjs` under sandbox) + argument edge
//! cases / partial-output exception / list guard / unavailable gateway.
//! Zero DB / zero network (in-memory FakeCaseRepo + fixed clock).

use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;

use richer_analysis::case_collection::fake::FakeCaseRepo;
use richer_analysis::case_collection::{
    CaseCollectionRepo, QueryFilters, RepoError, SelectResult, SelectSpec, UnavailableCaseCollectionRepo,
    UpdateSpec, UpsertSpec,
};
use richer_analysis::strategy_library::canonical_json;
use richer_cli::case_sync::{run_with_env, CaseSyncEnv};
use richer_core::FixedClock;
use richer_strategy::JsVal;
use serde_json::Value;

struct SharedRepo(Rc<RefCell<FakeCaseRepo>>);

impl CaseCollectionRepo for SharedRepo {
    fn select(&mut self, spec: &SelectSpec) -> Result<SelectResult, RepoError> {
        self.0.borrow_mut().select(spec)
    }
    fn insert(
        &mut self,
        spec: &richer_analysis::case_collection::InsertSpec,
    ) -> Result<SelectResult, RepoError> {
        self.0.borrow_mut().insert(spec)
    }
    fn upsert(&mut self, spec: &UpsertSpec) -> Result<(), RepoError> {
        self.0.borrow_mut().upsert(spec)
    }
    fn update(&mut self, spec: &UpdateSpec) -> Result<SelectResult, RepoError> {
        self.0.borrow_mut().update(spec)
    }
    fn delete(&mut self, table: &str, filters: &QueryFilters) -> Result<(), RepoError> {
        self.0.borrow_mut().delete(table, filters)
    }
}

fn run_case(
    args: &[String],
    repo: FakeCaseRepo,
    clock_ms: f64,
) -> (i32, String, String, Rc<RefCell<FakeCaseRepo>>) {
    let rc = Rc::new(RefCell::new(repo));
    let clock = Rc::new(FixedClock::new(clock_ms));
    let mut env = CaseSyncEnv::new(clock, Box::new(SharedRepo(rc.clone())));
    let code = run_with_env(args, &mut env);
    (code, env.stdout, env.stderr, rc)
}

fn state_jval(rc: &Rc<RefCell<FakeCaseRepo>>) -> JsVal {
    let repo = rc.borrow();
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    for (table, rows) in &repo.tables {
        entries.push((table.clone(), JsVal::array(rows.clone())));
    }
    JsVal::object_from(entries)
}

fn fixture_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/analysis/tools/case_collection_sync_cli.json")
}

#[test]
fn case_sync_cli_js_oracle_fixture_parity() {
    let text = std::fs::read_to_string(fixture_path()).expect("read case_collection_sync_cli.json");
    let doc: Value = serde_json::from_str(&text).expect("parse fixture");
    let clock = doc["clock"].as_f64().expect("clock");
    let cases = doc["cases"].as_array().expect("cases");
    assert!(!cases.is_empty());
    let mut failures: Vec<String> = Vec::new();
    for case in cases {
        let id = case["id"].as_str().unwrap_or("<no-id>");
        let args: Vec<String> = case["args"]
            .as_array()
            .expect("args")
            .iter()
            .map(|v| v.as_str().expect("arg string").to_string())
            .collect();
        let repo = FakeCaseRepo::from_fixture(case.get("tables"), case.get("errors"), Some(1000))
            .unwrap_or_else(|e| panic!("[{id}] fake repo: {e}"));
        let (code, stdout, stderr, rc) =
            run_case(&args, repo, case["clock"].as_f64().unwrap_or(clock));
        let expect = &case["expect"];
        let exp_code = expect["exitCode"].as_i64().unwrap_or(-999) as i32;
        if code != exp_code {
            failures.push(format!("[{id}] exitCode: expected {exp_code} got {code}"));
        }
        let exp_stdout = expect["stdout"].as_str().unwrap_or("");
        if stdout != exp_stdout {
            failures.push(format!(
                "[{id}] stdout mismatch:\n  expected {:?}\n  actual   {:?}",
                exp_stdout, stdout
            ));
        }
        let exp_stderr = expect["stderr"].as_str().unwrap_or("");
        if stderr != exp_stderr {
            failures.push(format!(
                "[{id}] stderr mismatch:\n  expected {:?}\n  actual   {:?}",
                exp_stderr, stderr
            ));
        }
        if let Some(exp_state) = expect.get("state") {
            let expected = JsVal::from_json_value(exp_state);
            let actual = state_jval(&rc);
            let e = canonical_json(&expected);
            let a = canonical_json(&actual);
            if e != a {
                failures.push(format!(
                    "[{id}] state mismatch:\n  expected {}\n  actual   {}",
                    trunc(&e, 1600),
                    trunc(&a, 1600)
                ));
            }
        }
    }
    assert!(
        failures.is_empty(),
        "case-sync CLI fixture parity failures ({}):\n{}",
        failures.len(),
        failures.join("\n\n")
    );
}

fn trunc(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(n).collect::<String>())
    }
}

#[test]
fn case_sync_cli_arg_edges_and_unavailable_gateway() {
    // `--collection` without a value → usage exit 1.
    let (code, stdout, stderr, _) = run_case(
        &["--collection".to_string()],
        FakeCaseRepo::new(),
        1767225600000.0,
    );
    assert_eq!(code, 1);
    assert_eq!(stdout, "");
    assert_eq!(
        stderr,
        "用法: node scripts/sync-case-collection.cjs --collection <名或uuid> [--token 0x…] | --list\n"
    );

    // `--collection --list`: value starts with `--` → null, but `--list` wins.
    let (code, stdout, stderr, _) = run_case(
        &["--collection".to_string(), "--list".to_string()],
        FakeCaseRepo::new(),
        1767225600000.0,
    );
    assert_eq!(code, 0);
    assert_eq!(stdout, "（无集合）\n");
    assert_eq!(stderr, "");

    // `--token` without `--collection` → usage.
    let (code, stdout, stderr, _) = run_case(
        &["--token".to_string(), "0x1".to_string()],
        FakeCaseRepo::new(),
        1767225600000.0,
    );
    assert_eq!(code, 1);
    assert_eq!(stdout, "");
    assert!(stderr.starts_with("用法: node scripts/sync-case-collection.cjs"));

    // Unavailable gateway placeholder fails loud on --list.
    let clock = Rc::new(FixedClock::new(1767225600000.0));
    let mut env = CaseSyncEnv::new(clock, Box::new(UnavailableCaseCollectionRepo));
    let code = run_with_env(&["--list".to_string()], &mut env);
    assert_eq!(code, 1);
    assert_eq!(env.stdout, "");
    assert_eq!(
        env.stderr,
        "同步失败: 读取集合列表失败: case_collection: 真实 DB 网关未接线（需宿主注入 CaseCollectionRepo）\n"
    );
}

#[test]
fn case_sync_cli_sync_status_exception_after_target_prints_partial_stdout() {
    let clock_ms = 1767225600000.0;
    let mut repo = FakeCaseRepo::new();
    let addr = "0x1111111111111111111111111111111111111111";
    let jv = |v: Value| JsVal::from_json_value(&v);
    repo.tables.insert(
        "case_collections".into(),
        vec![jv(serde_json::json!({
            "id": "c1", "name": "Alpha", "description": "",
            "created_at": "2026-01-01T00:00:00.000Z", "updated_at": "2026-01-01T00:00:00.000Z"
        }))],
    );
    repo.tables.insert(
        "case_collection_tokens".into(),
        vec![jv(serde_json::json!({
            "id": "m1", "collection_id": "c1", "token_address": addr,
            "platform": "fourmeme", "note": "", "token_meta": {},
            "sync_state": "pending", "sync_error": null, "sync_started_at": null,
            "tick_count": 0, "event_count": 0, "tick_watermark_id": 0,
            "event_watermark_id": 0, "last_synced_at": null,
            "added_at": "2026-01-01T00:00:00.000Z"
        }))],
    );
    // targets select (null), sync member select (null), syncStatus select (boom).
    repo.set_error_seq(
        "case_collection_tokens:select",
        vec![None, None, Some(RepoError::new("status-boom"))],
    );
    let (code, stdout, stderr, rc) = run_case(&["--collection".into(), "Alpha".into()], repo, clock_ms);
    assert_eq!(code, 1);
    let expected_stdout = format!(
        "▶ 集合「Alpha」待同步 1 票（串行执行，单票护栏 20 万行）\n\
         [1/1] {}（pending）… [CaseCollectionService] 同步完成: {}@c1 ticks=0 events=0（本次复制 0）\n\
         OK\n",
        addr, addr
    );
    assert_eq!(stdout, expected_stdout);
    assert_eq!(stderr, "同步失败: 读取同步状态失败: status-boom\n");
    // Member was updated to synced before syncStatus failed.
    let token = rc.borrow().table("case_collection_tokens")[0].clone();
    assert_eq!(token.prop("sync_state").js_to_string(), "synced");
}

#[test]
fn case_sync_cli_list_over_10000_fail_loud() {
    let mut repo = FakeCaseRepo::new();
    repo.tables.insert(
        "case_collections".into(),
        vec![JsVal::from_json_value(&serde_json::json!({
            "id": "c1", "name": "Alpha", "description": "",
            "created_at": "2026-01-01T00:00:00.000Z", "updated_at": "2026-01-01T00:00:00.000Z"
        }))],
    );
    repo.set_select_response(
        "case_collection_tokens:select",
        vec![JsVal::from_json_value(&serde_json::json!({
            "id": 1, "collection_id": "c1", "sync_state": "pending",
            "tick_count": 0, "event_count": 0
        }))],
        Some(10001),
    );
    let (code, stdout, stderr, _) = run_case(&["--list".into()], repo, 1767225600000.0);
    assert_eq!(code, 1);
    assert_eq!(stdout, "");
    assert_eq!(
        stderr,
        "同步失败: 集合成员行数 10001 超拉取上限 10000（数据形状异常，fail-loud）\n"
    );
}
