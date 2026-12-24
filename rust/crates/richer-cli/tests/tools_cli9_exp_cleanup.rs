//! M3-T12 `exp-cleanup` coverage: pure JS-oracle fixture parity
//! (`exp_cleanup_pure.json`), unified tool orchestration via an in-memory fake
//! gateway (dry-run / safety red lines / archive md5 / derived export / retry /
//! readback exit codes), and the legacy four-step tools. Zero DB / network.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use richer_analysis::jsutil::{decode_fixture, jval, prop};
use richer_cli::exp_cleanup::{
    chunk_array, compile_regex, filter_engine_process_lines, is_transient_error, md5_hex,
    opts_to_jsval, parse_args, run_exp_cleanup, select_candidates, validate_ps_output,
    DerivedRunRequest, DerivedRunResult, DerivedRunner, DbErr, ExpCleanupEnv,
    ExpCleanupGateway, FakeProcProbe, ProcProbe, RealProcProbe, SelectOpts, TarRunner,
};
use richer_cli::exp_cleanup_legacy::{
    run_exp_cleanup_archive, run_exp_cleanup_delete, run_exp_cleanup_list,
    run_exp_cleanup_readback,
};
use richer_core::compare::{compare_json, CompareOptions};
use richer_core::{Clock, FixedClock};
use richer_strategy::JsVal;
use serde_json::Value;

fn tools_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/tools")
}

fn tmp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "richer-cleanup-{}-{}-{}",
        tag,
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    fs::create_dir_all(&p).unwrap();
    p
}

fn s(x: &str) -> JsVal {
    JsVal::str(x)
}
fn n(x: f64) -> JsVal {
    JsVal::Number(x)
}
fn b(x: bool) -> JsVal {
    JsVal::Bool(x)
}
fn obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(entries)
}

fn extract_strings_for_compare(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::String(s) => out.push(s.clone()),
        Value::Array(a) => a.iter().for_each(|x| extract_strings_for_compare(x, out)),
        Value::Object(map) => {
            for (k, x) in map {
                out.push(k.clone());
                extract_strings_for_compare(x, out);
            }
        }
        _ => {}
    }
}

// ───────────────────────────── pure fixture parity ─────────────────────────────

fn throw_value(name: &str, message: &str) -> Value {
    serde_json::json!({ "$jsThrow": { "name": name, "message": message } })
}

fn got_or_throw(r: Result<JsVal, String>) -> Value {
    match r {
        Ok(v) => jval(&v),
        Err(msg) => {
            let name = if msg.starts_with("Invalid regular expression") {
                "SyntaxError"
            } else {
                "Error"
            };
            throw_value(name, &msg)
        }
    }
}

#[test]
fn exp_cleanup_pure_fixture_parity() {
    let text = fs::read_to_string(tools_dir().join("exp_cleanup_pure.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    let ops = doc["ops"].as_array().unwrap();
    assert_eq!(ops.len(), 130);
    let opts_cmp = CompareOptions { max_diffs: 10, ..CompareOptions::default() };
    let mut checked = 0usize;
    for op in ops {
        let op_name = op["op"].as_str().unwrap();
        let expect_id = op["expectId"].as_str().unwrap();
        let input = decode_fixture(&op["input"]).unwrap();
        let expected = op["expect"].clone();
        let got: Value = match op_name {
            "ec.selectCandidates" => {
                let all = match prop(&input, "allRows") {
                    JsVal::Array(a) => (*a).clone(),
                    _ => Vec::new(),
                };
                let o = prop(&input, "opts");
                let before = prop(&o, "beforeCreatedAt");
                let before_opt = match before {
                    JsVal::Undefined | JsVal::Null => None,
                    other => Some(other),
                };
                let pattern = match prop(&o, "match") {
                    JsVal::String(x) => Some(x),
                    _ => None,
                };
                let keep = match prop(&o, "keep") {
                    JsVal::Array(a) => a
                        .iter()
                        .map(|x| x.js_to_string())
                        .collect::<Vec<String>>(),
                    _ => Vec::new(),
                };
                let res = select_candidates(
                    &all,
                    &SelectOpts { before_created_at: before_opt, pattern, keep },
                );
                let got_res = match res {
                    Ok(r) => Ok(obj(vec![
                        ("candidates", JsVal::array(r.candidates)),
                        ("keep", JsVal::array(r.keep)),
                        ("matchedButKept", JsVal::array(r.matched_but_kept)),
                    ])),
                    Err(e) => Err(e),
                };
                got_or_throw(got_res)
            }
            "ec.parseArgs" => {
                let argv: Vec<String> = match prop(&input, "argv") {
                    JsVal::Array(a) => a.iter().map(|x| x.js_to_string()).collect(),
                    _ => Vec::new(),
                };
                match parse_args(&argv) {
                    Ok(o) => jval(&opts_to_jsval(&o)),
                    Err(e) => throw_value("Error", &e),
                }
            }
            "ec.chunkArray" => {
                let arr = match prop(&input, "arr") {
                    JsVal::Array(a) => (*a).clone(),
                    _ => Vec::new(),
                };
                let size = prop(&input, "size").js_to_number();
                let chunks = chunk_array(&arr, size);
                let out: Vec<JsVal> = chunks.into_iter().map(JsVal::array).collect();
                jval(&JsVal::array(out))
            }
            "ec.isTransientError" => {
                let err_v = prop(&input, "err");
                jval(&b(is_transient_error(&err_v)))
            }
            "ec.md5Hex" => {
                let txt = prop(&input, "text").js_to_string();
                jval(&s(&md5_hex(txt.as_bytes())))
            }
            other => panic!("unknown op {other}"),
        };
        let diffs = compare_json(&expected, &got, &opts_cmp);
        if !diffs.is_empty() {
            let mut msg = format!("{expect_id} ({op_name}) diffs:");
            for d in diffs.iter().take(6) {
                msg.push_str(&format!(
                    "\n  path={} reason={} js={} rust={}",
                    d.path,
                    d.reason,
                    d.js.as_deref().unwrap_or("<missing>"),
                    d.rust.as_deref().unwrap_or("<missing>")
                ));
            }
            panic!("{msg}");
        }
        // extra guard: no absolute path leak in expected fixture values
        let mut strs = Vec::new();
        extract_strings_for_compare(&expected, &mut strs);
        for st in strs {
            assert!(
                !st.contains("/Users/") && !st.contains("/private/") && !st.contains("/home/"),
                "fixture leak {st}"
            );
        }
        checked += 1;
    }
    assert_eq!(checked, 130);
}

// ───────────────────────────── fake gateway ─────────────────────────────

#[derive(Default, Clone)]
struct FakeGw {
    experiments: Vec<JsVal>,
    tables: HashMap<String, Vec<JsVal>>,
    calls: Vec<String>,
    shared_calls: Rc<RefCell<Vec<String>>>,
    fail_method: HashMap<String, usize>,
    fail_msg: String,
    remain_override: Option<u64>,
    readback_fail_tables: HashSet<String>,
    after_delete: bool,
    delete_cascade: bool,
}

impl FakeGw {
    fn new() -> Self {
        FakeGw { delete_cascade: true, ..Default::default() }
    }
    fn push_exp(&mut self, row: &JsVal) {
        self.experiments.push(row.clone());
    }
    fn push_row(&mut self, table: &str, row: &JsVal) {
        self.tables.entry(table.to_string()).or_default().push(row.clone());
    }
    fn maybe_fail(&mut self, method: &str) -> Result<(), DbErr> {
        self.calls.push(method.to_string());
        self.shared_calls.borrow_mut().push(method.to_string());
        if let Some(cnt) = self.fail_method.get_mut(method) {
            if *cnt > 0 {
                *cnt -= 1;
                let msg = if self.fail_msg.is_empty() {
                    "fetch failed".to_string()
                } else {
                    self.fail_msg.clone()
                };
                return Err(DbErr::Response(msg));
            }
        }
        Ok(())
    }
    fn find_exp(&self, id: &str) -> Option<JsVal> {
        self.experiments
            .iter()
            .find(|r| matches!(prop(r, "id"), JsVal::String(ref x) if x == id))
            .cloned()
    }
    fn count_table_by_exp(&self, table: &str, ids: &[String]) -> u64 {
        self.tables
            .get(table)
            .map(|rows| {
                rows.iter()
                    .filter(|r| {
                        let eid = prop(r, "experiment_id").js_to_string();
                        ids.iter().any(|i| i == &eid)
                    })
                    .count() as u64
            })
            .unwrap_or(0)
    }
}

fn id_of(v: &JsVal) -> String {
    prop(v, "id").js_to_string()
}

impl ExpCleanupGateway for FakeGw {
    fn experiments_page(&mut self, offset: usize, limit: usize) -> Result<Vec<JsVal>, DbErr> {
        self.maybe_fail("experiments_page")?;
        let mut rows = self.experiments.clone();
        rows.sort_by(|a, b| id_of(a).cmp(&id_of(b)));
        let out = if offset >= rows.len() {
            Vec::new()
        } else {
            rows[offset..std::cmp::min(offset + limit, rows.len())].to_vec()
        };
        Ok(out)
    }
    fn experiment_by_id(&mut self, id: &str, _cols: &str) -> Result<Option<JsVal>, DbErr> {
        self.maybe_fail("experiment_by_id")?;
        Ok(self.find_exp(id))
    }
    fn experiments_by_ids(
        &mut self,
        ids: &[String],
        cols: &str,
    ) -> Result<Vec<JsVal>, DbErr> {
        self.maybe_fail("experiments_by_ids")?;
        let rows: Vec<JsVal> = self
            .experiments
            .iter()
            .filter(|r| ids.iter().any(|i| i == &id_of(r)))
            .cloned()
            .collect();
        if cols == "*" {
            return Ok(rows);
        }
        let wanted: Vec<&str> = cols.split(',').collect();
        Ok(rows
            .into_iter()
            .map(|r| {
                let mut out = Vec::new();
                for k in &wanted {
                    out.push((k.to_string(), prop(&r, k)));
                }
                JsVal::object_from(out)
            })
            .collect())
    }
    fn experiments_count(&mut self) -> Result<u64, DbErr> {
        self.maybe_fail("experiments_count")?;
        Ok(self.experiments.len() as u64)
    }
    fn trades_for_experiment(
        &mut self,
        exp_id: &str,
        limit: usize,
    ) -> Result<Vec<JsVal>, DbErr> {
        self.maybe_fail("trades_for_experiment")?;
        let ids = vec![exp_id.to_string()];
        let mut rows: Vec<JsVal> = self
            .tables
            .get("trades")
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|r| ids.iter().any(|i| &prop(r, "experiment_id").js_to_string() == i))
            .collect();
        rows.truncate(limit);
        Ok(rows)
    }
    fn count_eq_by_experiment(&mut self, table: &str, exp_id: &str) -> Result<u64, DbErr> {
        self.maybe_fail("count_eq_by_experiment")?;
        Ok(self.count_table_by_exp(table, &[exp_id.to_string()]))
    }
    fn count_in_by_experiment(
        &mut self,
        table: &str,
        exp_ids: &[String],
    ) -> Result<u64, DbErr> {
        self.maybe_fail("count_in_by_experiment")?;
        if self.after_delete && self.readback_fail_tables.contains(table) {
            return Err(DbErr::Response("readback boom".to_string()));
        }
        Ok(self.count_table_by_exp(table, exp_ids))
    }
    fn count_in_by_id(&mut self, table: &str, ids: &[String]) -> Result<u64, DbErr> {
        self.maybe_fail("count_in_by_id")?;
        if table == "experiments" {
            if let Some(n) = self.remain_override {
                return Ok(n);
            }
            return Ok(self
                .experiments
                .iter()
                .filter(|r| ids.iter().any(|i| i == &id_of(r)))
                .count() as u64);
        }
        Ok(self
            .tables
            .get(table)
            .map(|rows| {
                rows.iter()
                    .filter(|r| ids.iter().any(|i| i == &id_of(r)))
                    .count() as u64
            })
            .unwrap_or(0))
    }
    fn child_select_ids(
        &mut self,
        table: &str,
        exp_id: &str,
        limit: usize,
    ) -> Result<Vec<JsVal>, DbErr> {
        self.maybe_fail("child_select_ids")?;
        let rows = self.tables.get(table).cloned().unwrap_or_default();
        let out: Vec<JsVal> = rows
            .into_iter()
            .filter(|r| matches!(prop(r, "experiment_id"), JsVal::String(ref e) if e == exp_id))
            .take(limit)
            .map(|r| obj(vec![("id", prop(&r, "id"))]))
            .collect();
        Ok(out)
    }
    fn child_delete_ids(
        &mut self,
        table: &str,
        exp_id: &str,
        ids: &[String],
    ) -> Result<Vec<JsVal>, DbErr> {
        self.maybe_fail("child_delete_ids")?;
        let mut removed: Vec<JsVal> = Vec::new();
        if let Some(rows) = self.tables.get_mut(table) {
            let mut kept: Vec<JsVal> = Vec::new();
            for r in rows.drain(..) {
                let hit = matches!(prop(&r, "experiment_id"), JsVal::String(ref e) if e == exp_id)
                    && ids.iter().any(|i| i == &id_of(&r));
                if hit {
                    removed.push(obj(vec![("id", prop(&r, "id"))]));
                } else {
                    kept.push(r);
                }
            }
            *rows = kept;
        }
        Ok(removed)
    }
    fn experiment_delete(&mut self, id: &str) -> Result<Vec<JsVal>, DbErr> {
        self.maybe_fail("experiment_delete")?;
        let before = self.experiments.len();
        let mut removed = Vec::new();
        self.experiments.retain(|r| {
            if matches!(prop(r, "id"), JsVal::String(ref x) if x == id) {
                removed.push(obj(vec![("id", prop(r, "id"))]));
                false
            } else {
                true
            }
        });
        if self.delete_cascade && !removed.is_empty() {
            for rows in self.tables.values_mut() {
                rows.retain(|r| !matches!(prop(r, "experiment_id"), JsVal::String(ref e) if e == id));
            }
        }
        self.after_delete = true;
        if before > 0 && removed.is_empty() {
            // row did not exist — unchanged from JS semantics (returns [])
        }
        Ok(removed)
    }
    fn readback_experiments_page(
        &mut self,
        offset: usize,
        limit: usize,
    ) -> Result<(Vec<JsVal>, Option<u64>), DbErr> {
        self.maybe_fail("readback_experiments_page")?;
        let mut rows = self.experiments.clone();
        rows.sort_by(|a, b| id_of(a).cmp(&id_of(b)));
        let total = rows.len() as u64;
        let page = if offset >= rows.len() {
            Vec::new()
        } else {
            rows[offset..std::cmp::min(offset + limit, rows.len())].to_vec()
        };
        Ok((page, if offset == 0 { Some(total) } else { None }))
    }
}

struct TestTar {
    dir_writer: bool,
    calls: Vec<Vec<String>>,
}
impl TarRunner for TestTar {
    fn pack(&mut self, dir: &Path, files: &[String]) -> Result<(), String> {
        self.calls.push(files.to_vec());
        if self.dir_writer {
            fs::write(dir.join("derived-data.tar.gz"), b"FAKE-TAR-BYTES").map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

struct SeededDerived {
    results: HashMap<String, DerivedRunResult>,
    calls: Vec<(String, Vec<String>)>,
}
impl DerivedRunner for SeededDerived {
    fn run(&mut self, req: &DerivedRunRequest<'_>) -> DerivedRunResult {
        self.calls.push((req.script.to_string(), req.args.to_vec()));
        self.results.remove(req.script).unwrap_or(DerivedRunResult {
            code: 0,
            stdout: String::new(),
            stderr: String::new(),
        })
    }
}

fn fixed_clock() -> Rc<dyn Clock> {
    Rc::new(FixedClock::new(1767225600000.0))
}

fn base_env(root: &Path, gw: FakeGw) -> ExpCleanupEnv {
    ExpCleanupEnv::with_gateway(root.to_path_buf(), fixed_clock(), Box::new(gw))
}

fn exp_row(id: &str, name: &str, mode: &str, status: &str, created: &str) -> JsVal {
    obj(vec![
        ("id", s(id)),
        ("experiment_name", s(name)),
        ("experiment_description", JsVal::Null),
        ("status", s(status)),
        ("trading_mode", s(mode)),
        ("created_at", s(created)),
        ("config", obj(vec![("strategyId", s("pack-1"))])),
    ])
}

fn trade_row(id: &str, exp: &str, status: &str, dir: &str, in_c: &str, in_a: f64, out_c: &str, out_a: f64) -> JsVal {
    obj(vec![
        ("id", s(id)),
        ("experiment_id", s(exp)),
        ("trade_status", s(status)),
        ("trade_direction", s(dir)),
        ("input_currency", s(in_c)),
        ("input_amount", n(in_a)),
        ("output_currency", s(out_c)),
        ("output_amount", n(out_a)),
    ])
}

fn child_row(id: &str, exp: &str) -> JsVal {
    obj(vec![("id", s(id)), ("experiment_id", s(exp))])
}

// ───────────────────────────── unified tool tests ─────────────────────────────

#[test]
fn dry_run_default_lists_candidates_and_never_writes() {
    let root = tmp_dir("dry");
    let mut gw = FakeGw::new();
    gw.push_exp(&exp_row("e1", "t1-w0", "backtest", "stopped", "2026-12-20T01:00:00+00:00"));
    gw.push_exp(&exp_row("e2", "t1-w1", "backtest", "stopped", "2026-12-20T02:00:00+00:00"));
    gw.push_exp(&exp_row("e3", "t1-w2", "backtest", "stopped", "2026-12-20T03:00:00+00:00"));
    gw.push_exp(&exp_row("e4", "t1-w3", "backtest", "stopped", "2026-12-20T04:00:00+00:00"));
    gw.push_exp(&exp_row("e5", "t1-live", "live", "running", "2025-12-31T00:00:00+00:00"));
    gw.push_exp(&exp_row("e6", "t1-run", "backtest", "running", "2026-12-21T00:00:00+00:00"));
    gw.push_row("trades", &trade_row("tr1", "e1", "success", "buy", "BNB", 0.1, "AAA", 100.0));
    gw.push_row("trades", &trade_row("tr2", "e1", "success", "sell", "AAA", 100.0, "BNB", 0.12));
    gw.push_row("trades", &trade_row("tr3", "e1", "failed", "buy", "BNB", 0.5, "AAA", 0.0));
    gw.push_row("trades", &trade_row("tr4", "e2", "success", "buy", "BNB", 0.05, "BBB", 10.0));
    for i in 0..3 {
        gw.push_row("strategy_signals", &child_row(&format!("s{}", i), "e1"));
    }
    gw.push_row("strategy_signals", &child_row("s9", "e2"));
    let mut env = base_env(&root, gw);
    let args: Vec<String> = [
        "--before", "e3", "--match", "^T1",
    ]
    .iter()
    .map(|x| x.to_string())
    .collect();
    let code = run_exp_cleanup(&args, &mut env);
    assert_eq!(code, 0, "stderr={:?}", env.stderr);
    assert!(env.stderr.is_empty());
    let out = env.logs.join("\n");
    assert!(out.contains("边界：e3 = t1-w2（backtest/stopped，created 2026-12-20T03:00:00+00:00）"), "{out}");
    assert!(out.contains("候选 2 行｜实验行共 6｜保留 4 行｜非回测 0｜在运行 0｜wss_price_ticks 归属 0 行"), "{out}");
    assert!(out.contains("  e1｜backtest｜stopped  ｜2026-12-20T01:00｜成交   2 信号     3｜≈0.02 B｜t1-w0"), "{out}");
    assert!(out.contains("  e2｜backtest｜stopped  ｜2026-12-20T02:00｜成交   1 信号     1｜≈-0.05 B｜t1-w1"), "{out}");
    assert!(out.contains("DRY_RUN_OK 候选 2 行全部 backtest 且不在运行、ticks 归属 0；加 --commit 执行归档+删除"), "{out}");
    assert!(!out.contains("ARCHIVE_OK"));
    // no writes in dry-run
    assert!(!root.join("exp-bt-cleanup").exists());
}

#[test]
fn dry_run_keep_moves_candidate_out() {
    let root = tmp_dir("drykeep");
    let mut gw = FakeGw::new();
    gw.push_exp(&exp_row("e1", "t1-w0", "backtest", "stopped", "2026-12-20T01:00:00+00:00"));
    gw.push_exp(&exp_row("e2", "t1-w1", "backtest", "stopped", "2026-12-20T02:00:00+00:00"));
    gw.push_exp(&exp_row("e3", "t1-w2", "backtest", "stopped", "2026-12-20T03:00:00+00:00"));
    let mut env = base_env(&root, gw);
    let args: Vec<String> = ["--before", "e3", "--match", "^t1", "--keep", "e2"]
        .iter()
        .map(|x| x.to_string())
        .collect();
    let code = run_exp_cleanup(&args, &mut env);
    assert_eq!(code, 0, "stderr={:?}", env.stderr);
    let out = env.logs.join("\n");
    assert!(out.contains("候选 1 行｜实验行共 3｜保留 2 行"), "{out}");
    assert!(out.contains("  e1｜backtest"), "{out}");
    assert!(!out.contains("  e2｜backtest｜stopped  ｜2026-12-20T02:00｜成交"));
}

fn commit_args(archive: &Path) -> Vec<String> {
    vec![
        "--before".into(),
        "e2".into(),
        "--match".into(),
        "^t1".into(),
        "--commit".into(),
        "--archive-dir".into(),
        archive.to_string_lossy().to_string(),
        "--skip-derived".into(),
    ]
}

fn single_candidate_gw() -> FakeGw {
    let mut gw = FakeGw::new();
    gw.push_exp(&exp_row("e1", "t1-w0", "backtest", "stopped", "2026-12-20T01:00:00+00:00"));
    gw.push_exp(&exp_row("e2", "t1-w1", "backtest", "stopped", "2026-12-20T03:00:00+00:00"));
    gw.push_row("trades", &trade_row("tr1", "e1", "success", "buy", "BNB", 0.1, "AAA", 100.0));
    gw.push_row("trades", &trade_row("tr2", "e1", "success", "sell", "AAA", 100.0, "BNB", 0.12));
    gw.push_row("strategy_signals", &child_row("s1", "e1"));
    gw.push_row("strategy_signals", &child_row("s2", "e1"));
    gw.push_row("experiment_tokens", &child_row("tk1", "e1"));
    gw
}

#[test]
fn commit_archives_deletes_and_readbacks_ok() {
    let root = tmp_dir("commit");
    let arch = root.join("arch");
    let gw = single_candidate_gw();
    let mut env = base_env(&root, gw);
    let code = run_exp_cleanup(&commit_args(&arch), &mut env);
    assert_eq!(code, 0, "stderr={:?}\n{}", env.stderr, env.logs.join("\n"));
    assert!(env.stderr.is_empty(), "{:?}", env.stderr);
    let out = env.logs.join("\n");
    // archive file + md5
    let arch_file = arch.join("experiments-archive.json");
    let arch_bytes = fs::read(&arch_file).unwrap();
    let md5 = md5_hex(&arch_bytes);
    assert!(out.contains(&format!("ARCHIVE_OK 1 行 → {}｜md5 {}", arch_file.to_string_lossy(), md5)), "{out}");
    assert!(out.contains(&format!("归档在位 md5 {}", md5)), "{out}");
    assert!(out.contains("ASSERT_OK 待删 1 行（已删 0）"), "{out}");
    assert!(out.contains("  ✓ e1｜t1-w0"), "{out}");
    assert!(out.contains("READBACK 本次删除 1 行｜失败 0｜删除集（1）剩余实验行 0｜实验表 2 → 1"), "{out}");
    assert!(out.contains("READBACK_OK 删除集剩余 0｜11 张子表残留全 0｜悬空引用 0｜保留 1 行在位"), "{out}");
    // archive structure
    let doc: Value = serde_json::from_slice(&arch_bytes).unwrap();
    assert_eq!(doc["count"], 1);
    assert_eq!(doc["match"], "^t1");
    assert_eq!(doc["experiments"][0]["id"], "e1");
    assert_eq!(doc["experiments"][0]["config"]["strategyId"], "pack-1");
    // side files
    assert!(arch.join("cleanup.log").exists());
    let listed_path = arch.join("cleanup-list-step1.json");
    assert!(listed_path.exists());
    let listed: Value = serde_json::from_str(&fs::read_to_string(&listed_path).unwrap()).unwrap();
    assert_eq!(listed["candidates"][0]["id"], "e1");
    assert_eq!(listed["candidates"][0]["trades"], 2);
    assert_eq!(listed["candidates"][0]["signals"], 2);
    assert_eq!(listed["candidates"][0]["pnlApprox"], 0.02);
    let rb_path = arch.join("readback.json");
    assert!(rb_path.exists());
    let rb: Value = serde_json::from_str(&fs::read_to_string(&rb_path).unwrap()).unwrap();
    assert_eq!(rb["experiments"]["deletedSetRemaining"], 0);
    assert_eq!(rb["experiments"]["total"], 1);
    assert_eq!(rb["children"]["trades"]["rows"], 0);
    assert_eq!(rb["children"]["strategy_signals"]["rows"], 0);
    assert_eq!(rb["children"]["experiment_tokens"]["rows"], 0);
    assert_eq!(rb["byMode"]["backtest/stopped"], 1);
    // delete log exists
    let entries: Vec<_> = fs::read_dir(&arch)
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    assert!(entries.iter().any(|f| f.starts_with("delete-log-") && f.ends_with(".json")), "{entries:?}");
}

#[test]
fn commit_reuses_archive_via_list_and_is_idempotent() {
    let root = tmp_dir("reuse");
    let arch = root.join("arch");
    let gw = single_candidate_gw();
    let mut env = base_env(&root, gw);
    let code = run_exp_cleanup(&commit_args(&arch), &mut env);
    assert_eq!(code, 0, "{:?}", env.stderr);
    let list_path = arch.join("cleanup-list-step1.json");
    // Second run: --list reuses archive, nothing left to delete.
    let mut gw2 = FakeGw::new();
    gw2.push_exp(&exp_row("e2", "t1-w1", "backtest", "stopped", "2026-12-20T03:00:00+00:00"));
    let mut env2 = base_env(&root, gw2);
    let args: Vec<String> = vec![
        "--list".into(),
        list_path.to_string_lossy().to_string(),
        "--commit".into(),
        "--archive-dir".into(),
        arch.to_string_lossy().to_string(),
        "--skip-derived".into(),
    ];
    let code2 = run_exp_cleanup(&args, &mut env2);
    assert_eq!(code2, 0, "stderr={:?}\n{}", env2.stderr, env2.logs.join("\n"));
    let out = env2.logs.join("\n");
    assert!(out.contains("归档已在位，复用："), "{out}");
    assert!(out.contains("ASSERT_OK 待删 0 行（已删 1）"), "{out}");
    assert!(out.contains("READBACK_OK"), "{out}");
}

#[test]
fn commit_derived_export_writes_files_and_tar() {
    let root = tmp_dir("derived");
    let arch = root.join("arch");
    let gw = single_candidate_gw();
    let mut env = base_env(&root, gw);
    let mut derived = SeededDerived {
        results: HashMap::new(),
        calls: Vec::new(),
    };
    derived.results.insert(
        "tmp-round-pnl.cjs".to_string(),
        DerivedRunResult {
            code: 0,
            stdout: "━━ e1 ━━\nround ok\n".to_string(),
            stderr: String::new(),
        },
    );
    derived.results.insert(
        "tmp-noconv-tokens.cjs".to_string(),
        DerivedRunResult {
            code: 0,
            stdout: "noise\nTOKENS_RESULT={\"exp\":\"e1\"}\n".to_string(),
            stderr: "warn-x\n".to_string(),
        },
    );
    env.derived = Box::new(derived);
    env.tar = Box::new(TestTar { dir_writer: true, calls: Vec::new() });
    let args: Vec<String> = vec![
        "--before".into(),
        "e2".into(),
        "--match".into(),
        "^t1".into(),
        "--commit".into(),
        "--archive-dir".into(),
        arch.to_string_lossy().to_string(),
    ];
    let code = run_exp_cleanup(&args, &mut env);
    assert_eq!(code, 0, "stderr={:?}\n{}", env.stderr, env.logs.join("\n"));
    let out = env.logs.join("\n");
    assert!(out.contains("派生数据导出：共 1 行｜已完成 round-pnl 0 / tokens 0｜待跑 1（并发 6）"), "{out}");
    assert!(out.contains("派生数据导出完成：round-pnl 本轮成功 1 失败 0｜tokens 本轮成功 1 失败 0｜耗时 0.0s"), "{out}");
    let tar_md5 = md5_hex(b"FAKE-TAR-BYTES");
    assert!(out.contains(&format!("DERIVED_ARCHIVE_OK derived-data.tar.gz｜md5 {}", tar_md5)), "{out}");
    assert_eq!(
        fs::read_to_string(arch.join("round-pnl-by-type.txt")).unwrap(),
        "━━ e1 ━━\nround ok\n"
    );
    assert_eq!(
        fs::read_to_string(arch.join("tokens.jsonl")).unwrap(),
        "TOKENS_RESULT={\"exp\":\"e1\"}\n"
    );
    assert_eq!(fs::read_to_string(arch.join("noconv-stderr.txt")).unwrap(), "warn-x\n");
    assert_eq!(fs::read_to_string(arch.join("round-pnl-fail.txt")).unwrap(), "");
    assert_eq!(fs::read_to_string(arch.join("noconv-fail.txt")).unwrap(), "");
}

#[test]
fn transient_retries_with_backoff_and_non_transient_fails_fast() {
    let root = tmp_dir("retry");
    let mut gw = FakeGw::new();
    gw.push_exp(&exp_row("e1", "t1-w0", "backtest", "stopped", "2026-12-20T01:00:00+00:00"));
    gw.fail_method.insert("experiments_page".to_string(), 2);
    let mut env = base_env(&root, gw);
    let args: Vec<String> = vec!["--match".into(), "^t1".into()];
    let code = run_exp_cleanup(&args, &mut env);
    assert_eq!(code, 0, "stderr={:?}", env.stderr);
    assert_eq!(env.sleeps, vec![400u64, 800u64]);
    let out = env.logs.join("\n");
    assert!(out.contains("  ↻ 重试 experiments 分页（1/5）：experiments 分页: fetch failed｜400ms 后"), "{out}");
    assert!(out.contains("  ↻ 重试 experiments 分页（2/5）：experiments 分页: fetch failed｜800ms 后"), "{out}");
    assert!(out.contains("DRY_RUN_OK 候选 1 行"), "{out}");

    let root2 = tmp_dir("retry-nontransient");
    let mut gw2 = FakeGw::new();
    gw2.fail_method.insert("experiments_page".to_string(), 5);
    gw2.fail_msg = "Bad Request".to_string();
    let mut env2 = base_env(&root2, gw2);
    let code2 = run_exp_cleanup(&args, &mut env2);
    assert_eq!(code2, 1);
    assert!(env2.sleeps.is_empty());
    assert_eq!(env2.stderr, vec!["FATAL experiments 分页: Bad Request".to_string()]);
}

#[test]
fn safety_tick_rows_abort_before_commit() {
    let root = tmp_dir("ticks");
    let mut gw = single_candidate_gw();
    gw.push_row("wss_price_ticks", &child_row("t1", "e1"));
    let mut env = base_env(&root, gw);
    let args: Vec<String> = vec!["--match".into(), "^t1".into()];
    let code = run_exp_cleanup(&args, &mut env);
    assert_eq!(code, 1);
    assert_eq!(env.stderr.len(), 1);
    assert!(
        env.stderr[0].starts_with("FATAL wss_price_ticks 有 1 行归属这些实验——中止"),
        "{:?}",
        env.stderr
    );
    let out = env.logs.join("\n");
    assert!(out.contains("wss_price_ticks 归属 1 行"));
    assert!(!out.contains("DRY_RUN_OK"));
}

fn write_list(root: &Path, name: &str, candidates: Vec<JsVal>, keep: Vec<&str>) -> PathBuf {
    let path = root.join(name);
    let listed = obj(vec![
        ("candidates", JsVal::array(candidates)),
        ("keep", JsVal::array(keep.iter().map(|k| s(k)).collect())),
        ("match", s("^x")),
        ("total", n(1.0)),
    ]);
    fs::write(&path, richer_cli::tools_json::pretty_stringify_indent(&listed, 1)).unwrap();
    path
}

#[test]
fn safety_list_red_lines() {
    // running candidate
    let root = tmp_dir("listrun");
    let list = write_list(
        &root,
        "list.json",
        vec![exp_row("r1", "x1", "backtest", "running", "2026-12-20T00:00:00Z")],
        vec![],
    );
    let mut env = base_env(&root, FakeGw::new());
    let args: Vec<String> = vec!["--list".into(), list.to_string_lossy().to_string()];
    assert_eq!(run_exp_cleanup(&args, &mut env), 1);
    assert_eq!(env.stderr, vec!["FATAL 候选含在运行实验：r1 running".to_string()]);

    // non-backtest candidate
    let root = tmp_dir("listnonbt");
    let list = write_list(
        &root,
        "list.json",
        vec![exp_row("l1", "x1", "live", "stopped", "2026-12-20T00:00:00Z")],
        vec![],
    );
    let mut env = base_env(&root, FakeGw::new());
    let args: Vec<String> = vec!["--list".into(), list.to_string_lossy().to_string()];
    assert_eq!(run_exp_cleanup(&args, &mut env), 1);
    assert_eq!(env.stderr, vec!["FATAL 候选含非回测模式：l1 live".to_string()]);

    // keep intersects delete set
    let root = tmp_dir("listkeep");
    let list = write_list(
        &root,
        "list.json",
        vec![exp_row("k1", "x1", "backtest", "stopped", "2026-12-20T00:00:00Z")],
        vec!["k1"],
    );
    let mut env = base_env(&root, FakeGw::new());
    let args: Vec<String> = vec!["--list".into(), list.to_string_lossy().to_string()];
    assert_eq!(run_exp_cleanup(&args, &mut env), 1);
    assert_eq!(env.stderr, vec!["FATAL 删除集里出现保留行 k1".to_string()]);

    // missing candidates array
    let root = tmp_dir("listbad");
    let path = root.join("list.json");
    fs::write(&path, "{\"keep\":[]}").unwrap();
    let mut env = base_env(&root, FakeGw::new());
    let args: Vec<String> = vec!["--list".into(), path.to_string_lossy().to_string()];
    assert_eq!(run_exp_cleanup(&args, &mut env), 1);
    assert!(env.stderr[0].starts_with("FATAL 清单缺少 candidates："));
}

#[test]
fn safety_before_missing_and_process_running() {
    let root = tmp_dir("beforemiss");
    let mut env = base_env(&root, FakeGw::new());
    let args: Vec<String> = vec!["--before".into(), "nope".into()];
    assert_eq!(run_exp_cleanup(&args, &mut env), 1);
    assert_eq!(env.stderr, vec!["FATAL --before 目标实验不在库：nope".to_string()]);

    // process hit on --commit
    let root = tmp_dir("prochit");
    let arch = root.join("arch");
    let gw = single_candidate_gw();
    let mut env = base_env(&root, gw);
    env.proc_probe = Box::new(FakeProcProbe {
        out: "123 node src/run-engine.js e1\n456 node src/run-engine.js e9\n".to_string(),
        err: None,
    });
    let code = run_exp_cleanup(&commit_args(&arch), &mut env);
    assert_eq!(code, 1);
    assert!(env.stderr[0].starts_with("FATAL 有引擎进程在跑候选实验：123 node src/run-engine.js e1"), "{:?}", env.stderr);
    // e2 still exists in fake? process aborted before deletes.
    assert!(fs::read_to_string(arch.join("experiments-archive.json")).is_ok());
}

#[test]
fn commit_readback_child_error_exit_3() {
    let root = tmp_dir("rbfail");
    let arch = root.join("arch");
    let mut gw = single_candidate_gw();
    gw.readback_fail_tables.insert("trades".to_string());
    let mut env = base_env(&root, gw);
    let code = run_exp_cleanup(&commit_args(&arch), &mut env);
    assert_eq!(code, 3, "stderr={:?}\n{}", env.stderr, env.logs.join("\n"));
    let out = env.logs.join("\n");
    assert!(out.contains("READBACK_FAIL 残留=0 子表=trades 悬空=0 keepMissing=0"), "{out}");
    let rb: Value = serde_json::from_str(&fs::read_to_string(arch.join("readback.json")).unwrap()).unwrap();
    assert!(rb["children"]["trades"]["error"].as_str().unwrap().contains("readback boom"));
}

#[test]
fn commit_dangling_ref_exit_3() {
    let root = tmp_dir("dangling");
    let arch = root.join("arch");
    let mut gw = single_candidate_gw();
    // e2 config references deleted e1
    let mut e2 = prop(&gw.experiments[1], "config");
    richer_analysis::jsutil::obj_set(&mut e2, "backtest", obj(vec![("sourceExperimentId", s("e1"))]));
    let mut e2_row = gw.experiments[1].clone();
    richer_analysis::jsutil::obj_set(&mut e2_row, "config", e2);
    gw.experiments[1] = e2_row;
    let mut env = base_env(&root, gw);
    let code = run_exp_cleanup(&commit_args(&arch), &mut env);
    assert_eq!(code, 3, "{:?}\n{}", env.stderr, env.logs.join("\n"));
    let out = env.logs.join("\n");
    assert!(out.contains("READBACK_FAIL 残留=0 子表=0 悬空=1 keepMissing=0"), "{out}");
    let rb: Value = serde_json::from_str(&fs::read_to_string(arch.join("readback.json")).unwrap()).unwrap();
    assert_eq!(rb["danglingRefs"][0], "e2 t1-w1 → e1");
}

#[test]
fn commit_remain_nonzero_exit_4() {
    let root = tmp_dir("remain4");
    let arch = root.join("arch");
    let mut gw = single_candidate_gw();
    gw.remain_override = Some(1);
    let mut env = base_env(&root, gw);
    let code = run_exp_cleanup(&commit_args(&arch), &mut env);
    assert_eq!(code, 4, "stderr={:?}\n{}", env.stderr, env.logs.join("\n"));
    let out = env.logs.join("\n");
    assert!(out.contains("剩余实验行 1"), "{out}");
    assert!(out.contains("READBACK_OK"), "{out}");
}

#[test]
fn commit_delete_failure_logged_and_exit_3() {
    let root = tmp_dir("delfail");
    let arch = root.join("arch");
    let mut gw = single_candidate_gw();
    gw.fail_method.insert("experiment_delete".to_string(), 1);
    gw.fail_msg = "Bad Request".to_string();
    let mut env = base_env(&root, gw);
    let code = run_exp_cleanup(&commit_args(&arch), &mut env);
    assert_eq!(code, 3, "stderr={:?}\n{}", env.stderr, env.logs.join("\n"));
    let out = env.logs.join("\n");
    assert!(out.contains("  ✗ e1｜t1-w0｜experiments delete e1: Bad Request"), "{out}");
    assert!(out.contains("READBACK 本次删除 0 行｜失败 1："), "{out}");
}

#[test]
fn help_prints_usage_without_db() {
    let root = tmp_dir("help");
    let mut env = base_env(&root, FakeGw::new());
    let code = run_exp_cleanup(&["--help".into()], &mut env);
    assert_eq!(code, 0);
    assert!(env.logs[0].starts_with("用法：RJ_ROOT=<工作树> node scripts/exp-cleanup.cjs"));
    assert!(env.stderr.is_empty());
}

// ───────────────────────────── legacy four-step tests ─────────────────────────────

#[test]
fn legacy_list_with_keep_and_truncation_fields() {
    let root = tmp_dir("legacy");
    let out_json = root.join("list.json");
    let mut gw = FakeGw::new();
    gw.push_exp(&exp_row("e1", "t31-a", "backtest", "stopped", "2026-12-20T01:00:00+00:00"));
    gw.push_exp(&exp_row("e2", "t31-b", "backtest", "stopped", "2026-12-20T02:00:00+00:00"));
    gw.push_exp(&exp_row("e3", "keep-me", "backtest", "stopped", "2026-12-20T03:00:00+00:00"));
    gw.push_row("trades", &trade_row("tr1", "e1", "success", "buy", "BNB", 0.1, "AAA", 10.0));
    gw.push_row("strategy_signals", &child_row("s1", "e1"));
    gw.push_row("experiment_tokens", &child_row("t1", "e1"));
    let mut env = base_env(&root, gw);
    let list_args: Vec<String> = vec![
        "--match".into(),
        "^T31".into(),
        "--keep".into(),
        "e2".into(),
        "--out".into(),
        out_json.to_string_lossy().to_string(),
    ];
    let code = run_exp_cleanup_list(&list_args, &mut env);
    assert_eq!(code, 0, "stderr={:?}", env.stderr);
    let list_out: Value = serde_json::from_str(&fs::read_to_string(&out_json).unwrap()).unwrap();
    assert_eq!(list_out["candidates"].as_array().unwrap().len(), 1);
    assert_eq!(list_out["candidates"][0]["id"], "e1");
    assert_eq!(list_out["candidates"][0]["trades"], 1);
    assert_eq!(list_out["candidates"][0]["signals"], 1);
    assert_eq!(list_out["keptButMatched"][0]["id"], "e2");
    assert_eq!(list_out["keep"].as_array().unwrap().len(), 1);
    let text = env.logs.join("\n");
    assert!(text.contains("实验行共 3｜名字匹配 2 行｜候选（去掉保留行）1 行｜命中但保留 1 行"), "{text}");
    assert!(text.contains("  [保留] e2｜backtest｜stopped｜t31-b"), "{text}");
}

#[test]
fn legacy_archive_delete_readback_on_shared_fake() {
    let root = tmp_dir("legacy3");
    let arch = root.join("arch");
    let list_path = root.join("step1.json");
    let make_gw = || {
        let mut gw = FakeGw::new();
        gw.push_exp(&exp_row("e1", "t31-a", "backtest", "stopped", "2026-12-20T01:00:00+00:00"));
        gw.push_exp(&exp_row("e2", "keep-me", "backtest", "stopped", "2026-12-20T03:00:00+00:00"));
        gw.push_row("trades", &trade_row("tr1", "e1", "success", "buy", "BNB", 0.1, "AAA", 10.0));
        gw.push_row("strategy_signals", &child_row("s1", "e1"));
        gw.push_row("experiment_tokens", &child_row("t1", "e1"));
        gw
    };
    // Build list via list tool
    let mut env = base_env(&root, make_gw());
    let code = run_exp_cleanup_list(
        &[
            "--match".into(),
            "^t31".into(),
            "--out".into(),
            list_path.to_string_lossy().to_string(),
        ],
        &mut env,
    );
    assert_eq!(code, 0, "{:?}", env.stderr);
    // archive
    let mut env2 = base_env(&root, make_gw());
    let code = run_exp_cleanup_archive(
        &[
            list_path.to_string_lossy().to_string(),
            arch.to_string_lossy().to_string(),
        ],
        &mut env2,
    );
    assert_eq!(code, 0, "stderr={:?}", env2.stderr);
    assert!(env2.logs[0].starts_with("ARCHIVE_OK 1 行 → "), "{:?}", env2.logs);
    assert!(arch.join("cleanup-list-step1.json").exists());
    // delete
    let mut env3 = base_env(&root, make_gw());
    let code = run_exp_cleanup_delete(
        &[
            list_path.to_string_lossy().to_string(),
            arch.to_string_lossy().to_string(),
        ],
        &mut env3,
    );
    assert_eq!(code, 0, "stderr={:?}\n{}", env3.stderr, env3.logs.join("\n"));
    let out = env3.logs.join("\n");
    assert!(out.contains("ASSERT_OK 剩余候选 1 行"), "{out}");
    assert!(out.contains("子表 信号 1 / 成交 1 / token 1"), "{out}");
    assert!(out.contains("READBACK 本次删除 1 行｜失败 0｜删除集（1）剩余实验行 0｜实验表 2 → 1"), "{out}");
    // readback
    let mut env4 = base_env(&root, make_gw());
    // simulate deletion for readback fake: delete e1 row + children via gateway calls
    let mut gw_rb = make_gw();
    let _ = gw_rb.experiment_delete("e1");
    let mut env5 = base_env(&root, gw_rb);
    let _ = &mut env4;
    let code = run_exp_cleanup_readback(
        &[list_path.to_string_lossy().to_string()],
        &mut env5,
    );
    assert_eq!(code, 0, "stderr={:?}\n{}", env5.stderr, env5.logs.join("\n"));
    let rb_out = env5.logs.join("\n");
    assert!(rb_out.contains("\"deletedSetRemaining\": 0"), "{rb_out}");
    assert!(rb_out.contains("\"trades\": {"), "{rb_out}");
}

#[test]
fn legacy_abort_codes_and_readback_bad() {
    let root = tmp_dir("legacyabort");
    let arch = root.join("arch");
    // missing list path arg → readback exit 2
    let mut env = base_env(&root, FakeGw::new());
    assert_eq!(run_exp_cleanup_readback(&[], &mut env), 2);
    assert_eq!(env.stderr, vec!["缺清单路径".to_string()]);
    // missing archive args → delete exit 9 ABORT
    let mut env = base_env(&root, FakeGw::new());
    assert_eq!(run_exp_cleanup_delete(&[], &mut env), 9);
    assert!(env.stderr[0].starts_with("ABORT 用法："));
    // delete with ticks > 0 → ABORT exit 9
    let list = write_list(
        &root,
        "list.json",
        vec![exp_row("e1", "t31-a", "backtest", "stopped", "2026-12-20T01:00:00+00:00")],
        vec![],
    );
    let mut gw = FakeGw::new();
    gw.push_exp(&exp_row("e1", "t31-a", "backtest", "stopped", "2026-12-20T01:00:00+00:00"));
    gw.push_row("wss_price_ticks", &child_row("tk", "e1"));
    let mut env2 = base_env(&root, gw.clone());
    let a = run_exp_cleanup_archive(
        &[
            list.to_string_lossy().to_string(),
            arch.to_string_lossy().to_string(),
        ],
        &mut env2,
    );
    assert_eq!(a, 0, "stderr={:?}", env2.stderr);
    let mut env3 = base_env(&root, gw);
    let code = run_exp_cleanup_delete(
        &[
            list.to_string_lossy().to_string(),
            arch.to_string_lossy().to_string(),
        ],
        &mut env3,
    );
    assert_eq!(code, 9, "stderr={:?}", env3.stderr);
    assert_eq!(env3.stderr, vec!["ABORT wss_price_ticks 有 1 行归属这些实验——中止".to_string()]);

    // readback bad (deleted row still present) → exit 3
    let mut env4 = base_env(&root, FakeGw::new());
    // no experiments seeded → e1 missing from experiments table, but children 0 → OK exit 0
    let code = run_exp_cleanup_readback(&[list.to_string_lossy().to_string()], &mut env4);
    assert_eq!(code, 0, "stderr={:?}", env4.stderr);
    let mut gw5 = FakeGw::new();
    gw5.push_exp(&exp_row("e1", "t31-a", "backtest", "stopped", "2026-12-20T01:00:00+00:00"));
    let mut env5 = base_env(&root, gw5);
    let code = run_exp_cleanup_readback(&[list.to_string_lossy().to_string()], &mut env5);
    assert_eq!(code, 3, "stderr={:?}\n{}", env5.stderr, env5.logs.join("\n"));
}


// ───────────────────────────── QA B1–B3 regressions ─────────────────────────────

fn bt_row(id: &str, name: &str) -> JsVal {
    obj(vec![
        ("id", s(id)),
        ("experiment_name", s(name)),
        ("trading_mode", s("backtest")),
    ])
}

fn bt_rows(items: &[(&str, &str)]) -> Vec<JsVal> {
    items.iter().map(|(id, name)| bt_row(id, name)).collect()
}

fn cand_ids(rows: &[JsVal]) -> Vec<String> {
    rows.iter().map(|r| prop(r, "id").js_to_string()).collect()
}

fn select_with(rows: &[JsVal], pattern: &str) -> Result<Vec<JsVal>, String> {
    select_candidates(
        rows,
        &SelectOpts {
            before_created_at: None,
            pattern: Some(pattern.to_string()),
            keep: Vec::new(),
        },
    )
    .map(|r| r.candidates)
}

#[test]
fn regex_safe_subset_qa_counterexamples_and_fail_fast() {
    // B1 minimal counterexample: `^t31\b` on `t31b-backup` / `t31`.
    let rows = bt_rows(&[("a", "t31b-backup"), ("b", "t31")]);
    assert_eq!(cand_ids(&select_with(&rows, "^t31\\b").unwrap()), vec!["b"]);

    // \b / \B / \xHH / \uHHHH
    let leading = bt_rows(&[("a", "t1-w0"), ("b", "xt1"), ("c", "t1")]);
    assert_eq!(cand_ids(&select_with(&leading, "\\bt1").unwrap()), vec!["a", "c"]);
    let nonboundary = bt_rows(&[("a", "t11"), ("b", "t1-1")]);
    assert_eq!(cand_ids(&select_with(&nonboundary, "^t1\\B").unwrap()), vec!["a"]);
    let esc = bt_rows(&[("a", "t31-a"), ("b", "x74-b")]);
    assert_eq!(cand_ids(&select_with(&esc, "^\\x74").unwrap()), vec!["a"]);
    let esc_u = bt_rows(&[("a", "t31-a"), ("b", "u0074-b")]);
    assert_eq!(cand_ids(&select_with(&esc_u, "^\\u0074").unwrap()), vec!["a"]);

    // Invalid JS regex syntax → explicit fail-fast (no candidate selection)
    let e = select_with(&rows, "a{2,1}").unwrap_err();
    assert_eq!(
        e,
        "Invalid regular expression: /a{2,1}/i: numbers out of order in {} quantifier"
    );
    let e = select_with(&rows, "[z-a]").unwrap_err();
    assert_eq!(
        e,
        "Invalid regular expression: /[z-a]/i: Range out of order in character class"
    );
    let e = select_with(&rows, "a)").unwrap_err();
    assert_eq!(e, "Invalid regular expression: /a)/i: Unmatched ')'");
    assert_eq!(compile_regex("(", true).unwrap_err(), "Unterminated group");
    assert_eq!(
        compile_regex("{2}", true).unwrap_err(),
        "Nothing to repeat"
    );
    assert_eq!(
        compile_regex("{2,1}", true).unwrap_err(),
        "Nothing to repeat"
    );
    assert_eq!(
        select_with(&rows, "a{2,1}?").unwrap_err(),
        "Invalid regular expression: /a{2,1}?/i: numbers out of order in {} quantifier"
    );
    assert_eq!(compile_regex("\\", true).unwrap_err(), "\\ at end of pattern");

    // Unsupported JS constructs → explicit fail-fast (never silently literal)
    let e = select_with(&rows, "(?=t31)t31").unwrap_err();
    assert!(e.starts_with("Invalid regular expression: /(?=t31)t31/i: "), "{e}");
    assert!(e.contains("Unsupported regex construct") && e.contains("lookahead"), "{e}");
    let e = select_with(&rows, "(?!t31)t31").unwrap_err();
    assert!(e.contains("lookahead"), "{e}");
    let e = select_with(&rows, "(?<=t31)t31").unwrap_err();
    assert!(e.contains("lookbehind"), "{e}");
    let e = select_with(&rows, "(?<n>t31)").unwrap_err();
    assert!(e.contains("named group"), "{e}");
    let e = select_with(&rows, "t(3)\\1").unwrap_err();
    assert!(e.contains("Unsupported regex construct") && e.contains("backreference"), "{e}");
    let e = select_with(&rows, "\\1").unwrap_err();
    assert!(e.contains("backreference"), "{e}");
    let e = select_with(&rows, "\\k<n>").unwrap_err();
    assert!(e.contains("named backreference"), "{e}");
    let e = select_with(&rows, "\\p{L}").unwrap_err();
    assert!(e.contains("Unicode property"), "{e}");
    let e = select_with(&rows, "\\01").unwrap_err();
    assert!(e.contains("legacy octal"), "{e}");

    // `.` excludes JS line terminators (\n \r U+2028 U+2029)
    let dot = compile_regex(".", false).unwrap();
    for s in ["\n", "\r", "\u{2028}", "\u{2029}"] {
        assert!(!dot.test(s), ". must not match {s:?}");
    }
    assert!(dot.test("a"));
    assert!(dot.test(" "));
    let anchored = compile_regex("^a.b$", false).unwrap();
    assert!(!anchored.test("a\u{2028}b"));
    assert!(!anchored.test("a\u{2029}b"));
    assert!(!anchored.test("a\nb"));
    assert!(anchored.test("axb"));

    // Valid common patterns & JS ignore-case/class semantics
    let alt = compile_regex("^(?:t1|t2)-w[01]$", true).unwrap();
    assert!(alt.test("T2-W1"));
    assert!(!alt.test("t2-w2"));
    let digits = compile_regex("^\\d+$", false).unwrap();
    assert!(digits.test("0123"));
    assert!(!digits.test("12a"));
    let ws = compile_regex("^\\s+$", false).unwrap();
    assert!(ws.test("\t \u{feff}\u{2028}"));
    assert!(!ws.test("x"));
    let braced = compile_regex("^a{2,3}$", false).unwrap();
    assert!(braced.test("aa"));
    assert!(braced.test("aaa"));
    assert!(!braced.test("a"));
    assert!(!braced.test("aaaa"));
    let lazy = compile_regex("^a+?$", false).unwrap();
    assert!(lazy.test("aaa"));
    assert!(compile_regex("^\\.$", false).unwrap().test("."));
    assert!(!compile_regex("^\\.$", false).unwrap().test("x"));
    assert!(compile_regex("^\\x41$", true).unwrap().test("a"));
    assert!(compile_regex("^\\u0041$", false).unwrap().test("A"));
    assert!(compile_regex("^\\u{74}$", false).unwrap().test("u".repeat(74).as_str()));
    assert!(compile_regex("^[^x]$", false).unwrap().test("\n"));
    let empty_class = compile_regex("[]", false).unwrap();
    assert!(!empty_class.test("a"));
    let neg_empty = compile_regex("[^]", false).unwrap();
    assert!(neg_empty.test("\n"));
    assert!(compile_regex("\\B", false).unwrap().test(""));
    assert!(!compile_regex("\\b", false).unwrap().test(""));
    assert!(compile_regex("^[\\b]$", false).unwrap().test("\u{8}"));
    assert!(compile_regex("^\\cA$", false).unwrap().test("\u{1}"));
    assert!(compile_regex("^\\0$", false).unwrap().test("\0"));

    // JS ignore-case quirks
    assert!(compile_regex("^é$", true).unwrap().test("É"));
    assert!(compile_regex("^Å$", true).unwrap().test("å"));
    assert!(!compile_regex("^Å$", true).unwrap().test("\u{212b}"));
    let lower_range = compile_regex("^[a-z]$", true).unwrap();
    assert!(lower_range.test("K"));
    assert!(lower_range.test("k"));
    assert!(!lower_range.test("\u{212a}")); // Kelvin sign must not fold into ASCII
    assert!(!lower_range.test("É"));
    let odd_range = compile_regex("^[Z-a]$", true).unwrap();
    assert!(odd_range.test("z"));
    assert!(odd_range.test("A"));
    assert!(!odd_range.test("m"));
    // `[a-\d]` = 'a', '-', \d (range endpoint cannot be a class escape)
    let mixed = compile_regex("^[a-\\d]$", true).unwrap();
    assert!(mixed.test("-"));
    assert!(mixed.test("5"));
    assert!(mixed.test("a"));
    assert!(!mixed.test("b"));

    // QA reverify B1: class /i = ∃ member a: Canonicalize(a)==Canonicalize(input)
    // (JS non-u Canonicalize; no non-ASCII to_lowercase folding)
    let sigma_rows = bt_rows(&[("a", "σ"), ("b", "ς"), ("c", "Σ"), ("d", "τ")]);
    assert_eq!(cand_ids(&select_with(&sigma_rows, "^[σ]$").unwrap()), vec!["a", "b", "c"]);
    assert_eq!(cand_ids(&select_with(&sigma_rows, "^[ς]$").unwrap()), vec!["a", "b", "c"]);
    assert_eq!(cand_ids(&select_with(&sigma_rows, "^σ$").unwrap()), vec!["a", "b", "c"]);
    let range_rows = bt_rows(&[("a", "σ"), ("b", "ς"), ("c", "τ"), ("d", "ω"), ("e", "Ω"), ("f", "a")]);
    assert_eq!(
        cand_ids(&select_with(&range_rows, "^[σ-ω]$").unwrap()),
        vec!["a", "b", "c", "d", "e"]
    );
    let sharp_rows = bt_rows(&[("a", "ß"), ("b", "ẞ"), ("c", "ss")]);
    assert_eq!(cand_ids(&select_with(&sharp_rows, "^[ß]$").unwrap()), vec!["a"]);
    let dz_rows = bt_rows(&[("a", "ǅ"), ("b", "ǆ"), ("c", "Ǆ"), ("d", "Ǉ")]);
    assert_eq!(cand_ids(&select_with(&dz_rows, "^[ǅ]$").unwrap()), vec!["a", "b", "c"]);
    // negated class uses the same canonicalized set
    assert_eq!(
        cand_ids(&select_with(&sigma_rows, "^[^σ]$").unwrap()),
        vec!["d"]
    );
    assert!(compile_regex("^σ$", true).unwrap().test("ς"));
    assert!(compile_regex("^σ$", true).unwrap().test("Σ"));
    assert!(compile_regex("^[σ]$", true).unwrap().test("ς"));
    assert!(compile_regex("^[ς]$", true).unwrap().test("σ"));
    assert!(!compile_regex("^[ß]$", true).unwrap().test("ẞ"));
    assert!(!compile_regex("^[ẞ]$", true).unwrap().test("ß"));
    let dz = compile_regex("^[ǅ]$", true).unwrap();
    assert!(dz.test("ǅ") && dz.test("ǆ") && dz.test("Ǆ") && !dz.test("Ǉ"));
    // no-`i` path stays exact code-unit membership
    assert!(!compile_regex("^[σ]$", false).unwrap().test("ς"));
    assert!(compile_regex("^[σ]$", false).unwrap().test("σ"));

    // QA reverify2: Node v23.4.0 / V8 12.9 (Unicode 16.0) table is pinned;
    // rustc's newer Unicode table folded these 7 pairs (false positives).
    let u16_pairs: [(char, char); 7] = [
        ('\u{0277}', '\u{A7DD}'),
        ('\u{027C}', '\u{A7E2}'),
        ('\u{A7CE}', '\u{A7CF}'),
        ('\u{A7D2}', '\u{A7D3}'),
        ('\u{A7D4}', '\u{A7D5}'),
        ('\u{AB4B}', '\u{AB6C}'),
        ('\u{AB4C}', '\u{AB6D}'),
    ];
    for (a, b) in u16_pairs {
        let sa = a.to_string();
        let sb = b.to_string();
        let rows = vec![bt_row("a", &sa), bt_row("b", &sb)];
        for (pat, expect_id, other) in [
            (format!("^{a}$"), "a", &sb),
            (format!("^{b}$"), "b", &sa),
            (format!("^[{a}]$"), "a", &sb),
            (format!("^[{b}]$"), "b", &sa),
            (format!("^[{a}-{a}]$"), "a", &sb),
            (format!("^[{b}-{b}]$"), "b", &sa),
            (format!("^[^{a}]$"), "b", &sa),
        ] {
            assert_eq!(
                cand_ids(&select_with(&rows, &pat).unwrap()),
                vec![expect_id],
                "pattern {pat} on {:?}/{:?}",
                sa,
                sb
            );
            let re = compile_regex(&pat, true).unwrap();
            assert!(re.test(if expect_id == "a" { &sa } else { &sb }), "{pat}");
            assert!(!re.test(other), "{pat}");
        }
    }
    // Multi-code-point range: only U+0277..=U+027C members, never the A7xx side.
    let multi_rows = bt_rows(&[
        ("a", "\u{0277}"),
        ("b", "\u{026A}"),
        ("c", "\u{027C}"),
        ("d", "\u{A7DD}"),
        ("e", "\u{A7E2}"),
    ]);
    assert_eq!(
        cand_ids(&select_with(&multi_rows, "^[\u{0277}-\u{027C}]$").unwrap()),
        vec!["a", "c"]
    );
}

#[test]
fn legacy_list_and_readback_reuse_safe_regex_fail_fast() {
    // legacy list uses the same engine: ^t31\b excludes t31b-backup
    let root = tmp_dir("legacyregex");
    let out_json = root.join("list.json");
    let mut gw = FakeGw::new();
    gw.push_exp(&exp_row("e1", "t31b-backup", "backtest", "stopped", "2026-12-20T01:00:00+00:00"));
    gw.push_exp(&exp_row("e2", "t31", "backtest", "stopped", "2026-12-20T02:00:00+00:00"));
    let mut env = base_env(&root, gw);
    let code = run_exp_cleanup_list(
        &[
            "--match".into(),
            "^t31\\b".into(),
            "--out".into(),
            out_json.to_string_lossy().to_string(),
        ],
        &mut env,
    );
    assert_eq!(code, 0, "{:?}", env.stderr);
    let doc: Value = serde_json::from_str(&fs::read_to_string(&out_json).unwrap()).unwrap();
    let cands: Vec<&str> = doc["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert_eq!(cands, vec!["e2"]);

    // unsupported construct → FATAL exit 1 before any DB read
    let calls = Rc::new(RefCell::new(Vec::new()));
    let mut gw2 = FakeGw::new();
    gw2.push_exp(&exp_row("e1", "t31", "backtest", "stopped", "2026-12-20T01:00:00+00:00"));
    gw2.shared_calls = calls.clone();
    let mut env2 = base_env(&root, gw2);
    let code = run_exp_cleanup_list(
        &["--match".into(), "(?=t31)t31".into()],
        &mut env2,
    );
    assert_eq!(code, 1);
    assert!(env2.stderr[0].starts_with(
        "FATAL Invalid regular expression: /(?=t31)t31/i: Unsupported regex construct"
    ), "{:?}", env2.stderr);
    assert!(calls.borrow().is_empty(), "{:?}", *calls.borrow());

    // legacy readback: invalid regex in listed.match → fail-fast before DB read
    let list_path = root.join("rb-list.json");
    let listed = obj(vec![
        ("candidates", JsVal::array(vec![bt_row("e1", "t31")])),
        ("keep", JsVal::array(Vec::new())),
        ("match", s("a{2,1}")),
        ("total", n(1.0)),
    ]);
    fs::write(&list_path, richer_cli::tools_json::pretty_stringify_indent(&listed, 1)).unwrap();
    let calls_rb = Rc::new(RefCell::new(Vec::new()));
    let mut gw_rb = FakeGw::new();
    gw_rb.shared_calls = calls_rb.clone();
    let mut env_rb = base_env(&root, gw_rb);
    let code = run_exp_cleanup_readback(
        &[list_path.to_string_lossy().to_string()],
        &mut env_rb,
    );
    assert_eq!(code, 1);
    assert_eq!(
        env_rb.stderr,
        vec!["FATAL Invalid regular expression: /a{2,1}/i: numbers out of order in {} quantifier".to_string()]
    );
    assert!(calls_rb.borrow().is_empty(), "{:?}", *calls_rb.borrow());

    // legacy readback: unsupported lookahead also fail-fast
    let listed2 = obj(vec![
        ("candidates", JsVal::array(vec![bt_row("e1", "t31")])),
        ("keep", JsVal::array(Vec::new())),
        ("match", s("(?=t31)t31")),
        ("total", n(1.0)),
    ]);
    fs::write(&list_path, richer_cli::tools_json::pretty_stringify_indent(&listed2, 1)).unwrap();
    let mut env_rb2 = base_env(&root, FakeGw::new());
    let code = run_exp_cleanup_readback(
        &[list_path.to_string_lossy().to_string()],
        &mut env_rb2,
    );
    assert_eq!(code, 1);
    assert!(env_rb2.stderr[0].contains("Unsupported regex construct"), "{:?}", env_rb2.stderr);
}

#[test]
fn proc_probe_failure_aborts_before_leftrows_or_delete() {
    // unified --commit: probe failure after archive must abort before leftRows recheck / delete
    let root = tmp_dir("probeerr");
    let arch = root.join("arch");
    let calls = Rc::new(RefCell::new(Vec::new()));
    let mut gw = single_candidate_gw();
    gw.shared_calls = calls.clone();
    let mut env = base_env(&root, gw);
    env.proc_probe = Box::new(FakeProcProbe {
        out: "should-not-be-used".to_string(),
        err: Some("进程探针失败：模拟 ps 不可用".to_string()),
    });
    let code = run_exp_cleanup(&commit_args(&arch), &mut env);
    assert_eq!(code, 1);
    assert_eq!(env.stderr, vec!["FATAL 进程探针失败：模拟 ps 不可用".to_string()]);
    let seen = calls.borrow();
    assert!(
        !seen.iter().any(|m| matches!(
            m.as_str(),
            "child_select_ids" | "child_delete_ids" | "experiment_delete" | "readback_experiments_page"
        )),
        "{:?}",
        *seen
    );
    // archive fetch is the only experiments_by_ids call; leftRows recheck never ran
    assert_eq!(
        seen.iter().filter(|m| m.as_str() == "experiments_by_ids").count(),
        1,
        "{:?}",
        *seen
    );
    assert!(!env.logs.join("\n").contains("ASSERT_OK"));
    assert!(arch.join("experiments-archive.json").exists());
    assert!(!arch.join("readback.json").exists());
    drop(seen);

    // legacy delete: probe failure → FATAL exit 1, zero DB calls, archive intact
    let root2 = tmp_dir("probeerrlegacy");
    let arch2 = root2.join("arch");
    let list = write_list(
        &root2,
        "step1.json",
        vec![exp_row("e1", "t31-a", "backtest", "stopped", "2026-12-20T01:00:00+00:00")],
        vec![],
    );
    let mut gw_arch = FakeGw::new();
    gw_arch.push_exp(&exp_row("e1", "t31-a", "backtest", "stopped", "2026-12-20T01:00:00+00:00"));
    let mut env_arch = base_env(&root2, gw_arch);
    let a_code = run_exp_cleanup_archive(
        &[
            list.to_string_lossy().to_string(),
            arch2.to_string_lossy().to_string(),
        ],
        &mut env_arch,
    );
    assert_eq!(a_code, 0, "{:?}", env_arch.stderr);

    let calls2 = Rc::new(RefCell::new(Vec::new()));
    let mut gw2 = FakeGw::new();
    gw2.push_exp(&exp_row("e1", "t31-a", "backtest", "stopped", "2026-12-20T01:00:00+00:00"));
    gw2.shared_calls = calls2.clone();
    let mut env2 = base_env(&root2, gw2);
    env2.proc_probe = Box::new(FakeProcProbe {
        out: String::new(),
        err: Some("进程探针失败：模拟 ps 不可用".to_string()),
    });
    let d_code = run_exp_cleanup_delete(
        &[
            list.to_string_lossy().to_string(),
            arch2.to_string_lossy().to_string(),
        ],
        &mut env2,
    );
    assert_eq!(d_code, 1);
    assert_eq!(env2.stderr, vec!["FATAL 进程探针失败：模拟 ps 不可用".to_string()]);
    assert!(calls2.borrow().is_empty(), "{:?}", *calls2.borrow());
    assert!(arch2.join("experiments-archive.json").exists());
}

#[test]
fn real_proc_probe_filter_and_validation_fail_closed() {
    let filtered = filter_engine_process_lines(
        "  PID ARGS\n  1 node src/run-engine.js exp-1\n  2 node main.js\n  3 grep node main.js\n  4 python main.js\n  5 node /x/run-engine\n",
    );
    assert_eq!(
        filtered,
        "  1 node src/run-engine.js exp-1\n  2 node main.js\n  5 node /x/run-engine\n"
    );

    let e1 = validate_ps_output("ps", Some(2), Vec::new(), b"ps: bad option".to_vec()).unwrap_err();
    assert!(
        e1.contains("进程探针失败") && e1.contains("退出码 2") && e1.contains("ps: bad option"),
        "{e1}"
    );
    let e2 = validate_ps_output("ps", None, Vec::new(), Vec::new()).unwrap_err();
    assert!(e2.contains("signal"), "{e2}");
    let e3 = validate_ps_output("ps", Some(0), Vec::new(), b"warn".to_vec()).unwrap_err();
    assert!(e3.contains("stderr 非空"), "{e3}");
    let e4 = validate_ps_output("ps", Some(0), vec![0xff], Vec::new()).unwrap_err();
    assert!(e4.contains("非 UTF-8"), "{e4}");
    let ok = validate_ps_output(
        "ps",
        Some(0),
        b"1 node src/run-engine.js e1\n".to_vec(),
        Vec::new(),
    )
    .unwrap();
    assert_eq!(ok, "1 node src/run-engine.js e1\n");

    // injected real command failure: spawn error must be Err, never empty Ok
    let mut p = RealProcProbe::with_program("richer-ps-binary-definitely-missing-xyz");
    let e5 = p.list_engine_processes().unwrap_err();
    assert!(e5.contains("进程探针失败") && e5.contains("无法执行"), "{e5}");
}
