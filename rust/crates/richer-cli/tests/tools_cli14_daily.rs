//! M3-T13 daily tools tests: pure copy-scan ops JS oracle
//! (`copy_scan_pure.json`), scan-copy CLI oracle
//! (`scan_copy_trade_clusters_cli.json`), build-sybil-clusters CLI oracle
//! (`build_sybil_clusters_cli.json`), build-machine-wallets-roster CLI oracle
//! (`build_machine_wallets_roster_cli.json`), plus error/help edges.
//! Zero DB / zero network (fake gateways + fixed clock + temp roots).

use std::cell::RefCell;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use richer_analysis::copy_scan::{
    pass1, pass2, report, to_locale_string, ScanRow,
};
use richer_analysis::jsutil::{decode_fixture, jval, prop, to_num};
use richer_cli::daily_tools::{
    run_build_machine_wallets_roster, run_build_sybil_clusters, MachineRosterEnv,
    MachineRosterGateway, SybilEnv,
};
use richer_cli::scan_copy::{
    run_scan_copy_trade_clusters, CopyScanEnv, CopyScanGateway, USAGE,
};
use richer_core::compare::{compare_json, CompareOptions};
use richer_core::{Clock, FixedClock};
use richer_backtest::gzip::{gunzip, gzip};
use richer_strategy::JsVal;
use serde_json::Value;

const CLOCK_MS: f64 = 1767225600000.0;

fn tools_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/tools")
}

fn read_fixture(name: &str) -> Value {
    let text = fs::read_to_string(tools_dir().join(name)).expect("read fixture");
    serde_json::from_str(&text).expect("parse fixture")
}

fn tmp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "richer-daily-{}-{}-{}",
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

fn norm_root(text: &str, root: &Path) -> String {
    let r = root.to_string_lossy();
    text.replace(r.as_ref(), "__ROOT__")
}

fn js_str(v: &JsVal) -> String {
    match v {
        JsVal::String(s) => s.clone(),
        other => other.js_to_string(),
    }
}

fn js_bool(v: &JsVal) -> bool {
    v.js_truthy()
}

fn as_array(v: &JsVal) -> Vec<JsVal> {
    match v {
        JsVal::Array(a) => a.iter().cloned().collect(),
        _ => Vec::new(),
    }
}

fn row_from_input(r: &JsVal) -> ScanRow {
    ScanRow {
        w: js_str(&prop(r, "w")),
        t: js_str(&prop(r, "t")),
        buy: js_bool(&prop(r, "buy")),
        bnb: to_num(&prop(r, "bnb")),
        blk: prop(r, "blk"),
    }
}

// ─────────────────────── copy_scan_pure fixture parity ───────────────────────

#[test]
fn copy_scan_pure_fixture_parity() {
    let doc = read_fixture("copy_scan_pure.json");
    let ops = doc["ops"].as_array().unwrap();
    assert_eq!(ops.len(), 16);
    let cmp = CompareOptions { max_diffs: 10, ..CompareOptions::default() };
    for op in ops {
        let op_name = op["op"].as_str().unwrap();
        let expect_id = op["expectId"].as_str().unwrap();
        let input = decode_fixture(&op["input"]).unwrap();
        let expected = decode_fixture(&op["expect"]).unwrap();
        let got: JsVal = match op_name {
            "scan.pass1" => {
                let rows: Vec<ScanRow> = as_array(&prop(&input, "rows"))
                    .iter()
                    .map(row_from_input)
                    .collect();
                let min_tokens = to_num(&prop(&input, "minTokens"));
                let res = pass1(&rows, min_tokens);
                let log = format!(
                    "[Pass1] 钱包 {} → 活跃（>= {} token）{}",
                    res.wallet_count,
                    richer_analysis::jsutil::num_str(min_tokens),
                    res.active.len()
                );
                JsVal::object_pairs([
                    (
                        "active",
                        JsVal::array(res.active.iter().map(|w| JsVal::str(w.clone())).collect()),
                    ),
                    ("log", JsVal::str(log)),
                ])
            }
            "scan.pass2" => {
                let rows: Vec<ScanRow> = as_array(&prop(&input, "rows"))
                    .iter()
                    .map(row_from_input)
                    .collect();
                let active: Vec<String> = as_array(&prop(&input, "active"))
                    .iter()
                    .map(js_str)
                    .collect();
                let bw = to_num(&prop(&input, "blockWin"));
                let sw = to_num(&prop(&input, "sellWin"));
                let res = pass2(&rows, &active, bw, sw);
                let pairs: Vec<JsVal> = res
                    .pairs
                    .iter()
                    .map(|(k, st)| {
                        JsVal::array(vec![JsVal::str(k.clone()), st.to_jsval()])
                    })
                    .collect();
                let log = format!(
                    "[Pass2] token 首买索引 {}，配对评估 {} 次，pair 总数 {}",
                    res.token_index_count,
                    to_locale_string(res.pair_eval),
                    to_locale_string(res.pairs.len() as f64)
                );
                JsVal::object_pairs([
                    ("tokenIndexCount", JsVal::Number(res.token_index_count as f64)),
                    ("pairs", JsVal::array(pairs)),
                    ("log", JsVal::str(log)),
                ])
            }
            "scan.report" => {
                let wallets = as_array(&prop(&input, "wallets"));
                let fly: Vec<String> = as_array(&prop(&input, "flyBuyers"))
                    .iter()
                    .map(js_str)
                    .collect();
                let r = report(&wallets, &fly);
                JsVal::object_pairs([
                    ("anchorOk", JsVal::Bool(r.anchor_ok)),
                    ("flyBuyers", JsVal::Number(r.fly_buyers as f64)),
                    (
                        "flyHits",
                        JsVal::array(r.fly_hits.iter().map(|w| JsVal::str(w.clone())).collect()),
                    ),
                ])
            }
            other => panic!("unknown op {other}"),
        };
        let diffs = compare_json(&jval(&expected), &jval(&got), &cmp);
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
    }
}

// ─────────────────────── scan-copy CLI oracle ───────────────────────

#[derive(Clone, Debug)]
struct ScanCall {
    after_id: f64,
    since_iso: Option<String>,
    limit: usize,
}

struct FakeScanGw {
    rows: Vec<JsVal>,
    query_errors: HashMap<usize, String>,
    always_error: Option<String>,
    calls: Rc<RefCell<Vec<ScanCall>>>,
    call_idx: usize,
}

fn cmp_js(a: &JsVal, b: &JsVal) -> i32 {
    if let (JsVal::Number(x), JsVal::Number(y)) = (a, b) {
        return if x < y { -1 } else if x > y { 1 } else { 0 };
    }
    let sa = a.js_to_string();
    let sb = b.js_to_string();
    if sa < sb { -1 } else if sa > sb { 1 } else { 0 }
}

impl CopyScanGateway for FakeScanGw {
    fn fetch_ticks_page(
        &mut self,
        after_id: f64,
        since_iso: Option<&str>,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        self.calls.borrow_mut().push(ScanCall {
            after_id,
            since_iso: since_iso.map(|s| s.to_string()),
            limit,
        });
        let idx = self.call_idx;
        self.call_idx += 1;
        if let Some(e) = &self.always_error {
            return Err(e.clone());
        }
        if let Some(e) = self.query_errors.get(&idx) {
            return Err(e.clone());
        }
        let mut rows: Vec<JsVal> = self
            .rows
            .iter()
            .filter(|r| {
                let id = prop(r, "id");
                if !matches!(id, JsVal::Null | JsVal::Undefined) && cmp_js(&id, &JsVal::Number(after_id)) <= 0 {
                    return false;
                }
                if let Some(s) = since_iso {
                    let bt = prop(r, "block_time");
                    if matches!(bt, JsVal::Null | JsVal::Undefined) {
                        return false;
                    }
                    if cmp_js(&bt, &JsVal::str(s)) < 0 {
                        return false;
                    }
                }
                true
            })
            .cloned()
            .collect();
        rows.sort_by(|a, b| {
            let c = cmp_js(&prop(a, "id"), &prop(b, "id"));
            c.cmp(&0)
        });
        rows.truncate(limit);
        Ok(rows)
    }
}

fn seed_files(root: &Path, files: &Value, for_scan: bool) {
    if let Some(obj) = files.as_object() {
        for (rel, entry) in obj {
            let p = root.join(rel);
            if let Some(parent) = p.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            let enc = entry["encoding"].as_str().unwrap_or("utf8");
            let data = entry["data"].as_str().unwrap_or("");
            match enc {
                "cache-text" => fs::write(&p, gzip(data.as_bytes())).unwrap(),
                "base64" => {
                    let bytes = base64_decode(data);
                    fs::write(&p, bytes).unwrap();
                }
                _ => fs::write(&p, data.as_bytes()).unwrap(),
            }
            let _ = for_scan;
        }
    }
}

fn collect_scan_files(root: &Path) -> HashMap<String, (String, String)> {
    let mut out = HashMap::new();
    for rel_dir in ["data/offline-cache", "config/rosters"] {
        let dir = root.join(rel_dir);
        if !dir.exists() {
            continue;
        }
        collect_dir(root, &dir, &mut out);
    }
    out
}

fn collect_dir(root: &Path, dir: &Path, out: &mut HashMap<String, (String, String)>) {
    for ent in fs::read_dir(dir).unwrap() {
        let ent = ent.unwrap();
        let p = ent.path();
        if p.is_dir() {
            collect_dir(root, &p, out);
        } else {
            let rel = p.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
            let bytes = fs::read(&p).unwrap();
            if rel.ends_with(".gz") || (bytes.len() >= 2 && bytes[0] == 0x1f && bytes[1] == 0x8b) {
                if let Ok(raw) = gunzip(&bytes) {
                    out.insert(
                        rel,
                        ("gzip-payload".to_string(), String::from_utf8_lossy(&raw).to_string()),
                    );
                    continue;
                }
            }
            out.insert(
                rel,
                ("utf8".to_string(), String::from_utf8_lossy(&bytes).to_string()),
            );
        }
    }
}

fn base64_decode(s: &str) -> Vec<u8> {
    let mut out = Vec::new();
    let bytes = s.as_bytes();
    let val = |c: u8| -> Option<u8> {
        match c {
            b'A'..=b'Z' => Some(c - b'A'),
            b'a'..=b'z' => Some(c - b'a' + 26),
            b'0'..=b'9' => Some(c - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    };
    let mut i = 0usize;
    while i + 3 < bytes.len() {
        let a = val(bytes[i]).unwrap_or(0) as u32;
        let b = val(bytes[i + 1]).unwrap_or(0) as u32;
        let c = val(bytes[i + 2]).unwrap_or(0) as u32;
        let d = val(bytes[i + 3]).unwrap_or(0) as u32;
        out.push(((a << 2) | (b >> 4)) as u8);
        if bytes[i + 2] != b'=' {
            out.push(((b << 4) | (c >> 2)) as u8);
        }
        if bytes[i + 3] != b'=' {
            out.push(((c << 6) | d) as u8);
        }
        i += 4;
    }
    out
}

fn expected_files(files: &Value) -> HashMap<String, (String, String)> {
    let mut out = HashMap::new();
    if let Some(obj) = files.as_object() {
        for (rel, entry) in obj {
            out.insert(
                rel.clone(),
                (
                    entry["encoding"].as_str().unwrap_or("utf8").to_string(),
                    entry["data"].as_str().unwrap_or("").to_string(),
                ),
            );
        }
    }
    out
}

#[test]
fn scan_copy_cli_js_oracle_fixture_parity() {
    let doc = read_fixture("scan_copy_trade_clusters_cli.json");
    let cases = doc["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 15);
    let mut failures: Vec<String> = Vec::new();
    for case in cases {
        let id = case["id"].as_str().unwrap();
        let args: Vec<String> = case["args"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        let root = tmp_dir("scan");
        if let Some(files) = case.get("files") {
            seed_files(&root, files, true);
        }
        let rows: Vec<JsVal> = case["tables"]
            .get("wss_price_ticks")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().map(JsVal::from_json_value).collect())
            .unwrap_or_default();
        let mut query_errors = HashMap::new();
        if let Some(qe) = case.get("queryErrors").and_then(|v| v.as_object()) {
            for (k, v) in qe {
                query_errors.insert(k.parse::<usize>().unwrap_or(usize::MAX), v.as_str().unwrap_or("").to_string());
            }
        }
        let always_error = case
            .get("alwaysError")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let calls = Rc::new(RefCell::new(Vec::new()));
        let gw = FakeScanGw {
            rows,
            query_errors,
            always_error,
            calls: calls.clone(),
            call_idx: 0,
        };
        let clock: Rc<dyn Clock> = Rc::new(FixedClock::new(CLOCK_MS));
        let mut env = CopyScanEnv::with_gateway(root.clone(), clock, Box::new(gw));
        let code = run_scan_copy_trade_clusters(&args, &mut env);
        let expect = &case["expect"];
        let exp_code = expect["exitCode"].as_i64().unwrap_or(-999) as i32;
        let stdout = norm_root(&env.stdout, &root);
        let stderr = norm_root(&env.stderr, &root);
        let exp_stdout = expect["stdout"].as_str().unwrap_or("");
        let exp_stderr = expect["stderr"].as_str().unwrap_or("");
        if code != exp_code {
            failures.push(format!("[{id}] exit code expected {exp_code} got {code} stderr={stderr:?}"));
        }
        if stdout != exp_stdout {
            failures.push(format!(
                "[{id}] stdout mismatch\n  exp: {:?}\n  act: {:?}",
                trunc(exp_stdout, 800),
                trunc(&stdout, 800)
            ));
        }
        if stderr != exp_stderr {
            failures.push(format!(
                "[{id}] stderr mismatch\n  exp: {:?}\n  act: {:?}",
                exp_stderr, stderr
            ));
        }
        let exp_files = expected_files(&expect["files"]);
        let act_files = collect_scan_files(&root);
        if exp_files != act_files {
            failures.push(format!(
                "[{id}] files mismatch: exp keys {:?} act keys {:?}",
                sorted_keys(&exp_files),
                sorted_keys(&act_files)
            ));
            for (k, (enc, data)) in &exp_files {
                match act_files.get(k) {
                    None => failures.push(format!("  missing file {k}")),
                    Some((aenc, adata)) => {
                        if aenc != enc || adata != data {
                            failures.push(format!(
                                "  file {k}: exp {enc}/{} act {aenc}/{}",
                                trunc(data, 300),
                                trunc(adata, 300)
                            ));
                        }
                    }
                }
            }
        }
        let cs = calls.borrow();
        if id.starts_with("sc_fresh_") && id != "sc_bad_days" {
            if cs.is_empty() {
                failures.push(format!("[{id}] expected DB gateway calls"));
            } else {
                if cs[0].limit != 1000 {
                    failures.push(format!("[{id}] first page limit {} != 1000", cs[0].limit));
                }
                if cs[0].since_iso.is_none() {
                    failures.push(format!("[{id}] probe query missing since_iso filter"));
                }
                if cs[0].after_id != 0.0 {
                    failures.push(format!("[{id}] probe query after_id {} != 0", cs[0].after_id));
                }
                if id == "sc_fresh_time_fallback" || id == "sc_db_error" {
                    if cs.len() < 2 || cs[1].since_iso.is_some() {
                        failures.push(format!("[{id}] fallback call should drop since_iso"));
                    }
                } else if cs.len() >= 2 && cs[1].since_iso.is_none() {
                    failures.push(format!("[{id}] main query unexpectedly dropped since_iso"));
                }
            }
        }
        if id == "sc_bad_days" || id.starts_with("sc_from_cache_") {
            if !cs.is_empty() {
                failures.push(format!("[{id}] should not call DB gateway ({} calls)", cs.len()));
            }
        }
        let _ = fs::remove_dir_all(&root);
    }
    assert!(failures.is_empty(), "scan-copy CLI parity failures:\n{}", failures.join("\n\n"));
}

fn sorted_keys(m: &HashMap<String, (String, String)>) -> Vec<String> {
    let mut k: Vec<String> = m.keys().cloned().collect();
    k.sort();
    k
}

fn trunc(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(n).collect::<String>())
    }
}

#[test]
fn scan_copy_cli_help_and_unavailable_gateway() {
    let root = tmp_dir("scanhelp");
    let clock: Rc<dyn Clock> = Rc::new(FixedClock::new(CLOCK_MS));
    let mut env = CopyScanEnv::with_gateway(
        root.clone(),
        clock.clone(),
        Box::new(richer_cli::scan_copy::UnavailableCopyScanGateway),
    );
    let code = run_scan_copy_trade_clusters(&["--help".to_string()], &mut env);
    assert_eq!(code, 0);
    assert!(env.stdout.contains(USAGE), "{}", env.stdout);
    assert_eq!(env.stderr, "");
    // Fresh path with unavailable gateway: shape probe fallback log then FATAL.
    let mut env2 = CopyScanEnv::with_gateway(
        root.clone(),
        clock,
        Box::new(richer_cli::scan_copy::UnavailableCopyScanGateway),
    );
    let code2 = run_scan_copy_trade_clusters(&[], &mut env2);
    assert_eq!(code2, 1);
    assert!(env2.stdout.contains("[形状] gte(block_time) 形状不可用"), "{}", env2.stdout);
    assert!(env2.stderr.contains("FATAL: Error: scan-copy-trade-clusters: 真实 DB 网关未接线"), "{}", env2.stderr);
    let _ = fs::remove_dir_all(&root);
}

// ─────────────────────── sybil CLI oracle ───────────────────────

fn logs_text(lines: &[String]) -> String {
    if lines.is_empty() {
        String::new()
    } else {
        lines.join("\n") + "\n"
    }
}

#[test]
fn build_sybil_clusters_cli_js_oracle_fixture_parity() {
    let doc = read_fixture("build_sybil_clusters_cli.json");
    let cases = doc["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 10);
    let mut failures = Vec::new();
    for case in cases {
        let id = case["id"].as_str().unwrap();
        let args: Vec<String> = case["args"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        let root = tmp_dir("sybil");
        fs::create_dir_all(root.join("config/rosters")).unwrap();
        fs::create_dir_all(root.join("data/offline-cache")).unwrap();
        if let Some(files) = case.get("files") {
            seed_files(&root, files, false);
        }
        let clock: Rc<dyn Clock> = Rc::new(FixedClock::new(CLOCK_MS));
        let mut env = SybilEnv::new(root.clone(), clock);
        let code = run_build_sybil_clusters(&args, &mut env);
        let expect = &case["expect"];
        let exp_code = expect["exitCode"].as_i64().unwrap_or(-999) as i32;
        let stdout = norm_root(&logs_text(&env.logs), &root);
        let stderr = norm_root(&logs_text(&env.stderr), &root);
        let exp_stdout = expect["stdout"].as_str().unwrap_or("");
        let exp_stderr = expect["stderr"].as_str().unwrap_or("");
        if code != exp_code {
            failures.push(format!("[{id}] exit expected {exp_code} got {code} stderr={stderr:?}"));
        }
        if stdout != exp_stdout {
            failures.push(format!(
                "[{id}] stdout mismatch\n  exp: {:?}\n  act: {:?}",
                trunc(exp_stdout, 800),
                trunc(&stdout, 800)
            ));
        }
        if stderr != exp_stderr {
            failures.push(format!(
                "[{id}] stderr mismatch\n  exp: {:?}\n  act: {:?}",
                exp_stderr, stderr
            ));
        }
        let exp_files = expected_files(&expect["files"]);
        let mut act_files: HashMap<String, (String, String)> = HashMap::new();
        let roster = root.join("config/rosters/sybil-clusters.json");
        if roster.exists() {
            act_files.insert(
                "config/rosters/sybil-clusters.json".to_string(),
                ("utf8".to_string(), fs::read_to_string(&roster).unwrap()),
            );
        }
        if exp_files != act_files {
            failures.push(format!(
                "[{id}] files mismatch exp {:?} act {:?}",
                sorted_keys(&exp_files),
                sorted_keys(&act_files)
            ));
            for (k, (_, expd)) in &exp_files {
                if let Some((_, actd)) = act_files.get(k) {
                    if actd != expd {
                        failures.push(format!(
                            "  file {k} differs: exp {} act {}",
                            trunc(expd, 300),
                            trunc(actd, 300)
                        ));
                    }
                }
            }
        }
        let _ = fs::remove_dir_all(&root);
    }
    assert!(failures.is_empty(), "sybil CLI parity failures:\n{}", failures.join("\n\n"));
}

#[test]
fn sybil_commit_missing_parent_dir_fails_like_js() {
    let root = tmp_dir("sybilnodir");
    let cache_dir = root.join("data/offline-cache");
    fs::create_dir_all(&cache_dir).unwrap();
    let payload = r#"{"meta":{"days":14},"pairs":[{"k":"a|b","co":100,"sellSync":100,"even":100}]}"#;
    fs::write(cache_dir.join("copy-trade-pairs.json.gz"), gzip(payload.as_bytes())).unwrap();
    let clock: Rc<dyn Clock> = Rc::new(FixedClock::new(CLOCK_MS));
    let mut env = SybilEnv::new(root.clone(), clock);
    let code = run_build_sybil_clusters(&["--commit".to_string()], &mut env);
    assert_eq!(code, 1);
    assert!(!root.join("config/rosters/sybil-clusters.json").exists());
    let _ = fs::remove_dir_all(&root);
}

// ─────────────────────── machine roster CLI oracle ───────────────────────

struct FakeMachineGw {
    rows: Vec<JsVal>,
    pages: usize,
}

impl MachineRosterGateway for FakeMachineGw {
    fn profiles_page(
        &mut self,
        after: Option<&str>,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        self.pages += 1;
        let mut rows: Vec<JsVal> = self
            .rows
            .iter()
            .filter(|r| match after {
                Some(a) => {
                    let addr = prop(r, "address").js_to_string();
                    addr.as_str() > a
                }
                None => true,
            })
            .cloned()
            .collect();
        rows.sort_by(|a, b| {
            prop(a, "address")
                .js_to_string()
                .cmp(&prop(b, "address").js_to_string())
        });
        rows.truncate(limit);
        Ok(rows)
    }
}

#[test]
fn build_machine_wallets_roster_cli_js_oracle_fixture_parity() {
    let doc = read_fixture("build_machine_wallets_roster_cli.json");
    let cases = doc["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 7);
    let mut failures = Vec::new();
    for case in cases {
        let id = case["id"].as_str().unwrap();
        let args: Vec<String> = case["args"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        let root = tmp_dir("machine");
        fs::create_dir_all(root.join("config/rosters")).unwrap();
        if let Some(files) = case.get("files") {
            seed_files(&root, files, false);
        }
        let rows: Vec<JsVal> = case["tables"]
            .get("gmgn_wallet_profiles")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().map(JsVal::from_json_value).collect())
            .unwrap_or_default();
        let gw = FakeMachineGw { rows, pages: 0 };
        let clock: Rc<dyn Clock> = Rc::new(FixedClock::new(CLOCK_MS));
        let mut env = MachineRosterEnv::with_gateway(root.clone(), clock, Box::new(gw));
        let code = run_build_machine_wallets_roster(&args, &mut env);
        let expect = &case["expect"];
        let exp_code = expect["exitCode"].as_i64().unwrap_or(-999) as i32;
        let stdout = norm_root(&logs_text(&env.logs), &root);
        let stderr = norm_root(&logs_text(&env.stderr), &root);
        let exp_stdout = expect["stdout"].as_str().unwrap_or("");
        let exp_stderr = expect["stderr"].as_str().unwrap_or("");
        if code != exp_code {
            failures.push(format!("[{id}] exit expected {exp_code} got {code} stderr={stderr:?}"));
        }
        if stdout != exp_stdout {
            failures.push(format!(
                "[{id}] stdout mismatch\n  exp: {:?}\n  act: {:?}",
                trunc(exp_stdout, 800),
                trunc(&stdout, 800)
            ));
        }
        if stderr != exp_stderr {
            failures.push(format!(
                "[{id}] stderr mismatch\n  exp: {:?}\n  act: {:?}",
                exp_stderr, stderr
            ));
        }
        let exp_files = expected_files(&expect["files"]);
        let mut act_files: HashMap<String, (String, String)> = HashMap::new();
        let roster = root.join("config/rosters/machine-wallets.json");
        if roster.exists() {
            act_files.insert(
                "config/rosters/machine-wallets.json".to_string(),
                ("utf8".to_string(), fs::read_to_string(&roster).unwrap()),
            );
        }
        if exp_files != act_files {
            failures.push(format!(
                "[{id}] files mismatch exp {:?} act {:?}",
                sorted_keys(&exp_files),
                sorted_keys(&act_files)
            ));
            for (k, (_, expd)) in &exp_files {
                if let Some((_, actd)) = act_files.get(k) {
                    if actd != expd {
                        failures.push(format!(
                            "  file {k} differs: exp {} act {}",
                            trunc(expd, 300),
                            trunc(actd, 300)
                        ));
                    }
                }
            }
        }
        let _ = fs::remove_dir_all(&root);
    }
    assert!(failures.is_empty(), "machine CLI parity failures:\n{}", failures.join("\n\n"));
}

#[test]
fn machine_write_missing_parent_dir_fails_like_js() {
    let root = tmp_dir("machinenodir");
    let w1 = "0x1111111111111111111111111111111111111111";
    let gw = FakeMachineGw {
        rows: vec![JsVal::object_pairs([
            ("address", JsVal::str(w1)),
            ("tags", JsVal::array(vec![JsVal::str("arbitrager")])),
        ])],
        pages: 0,
    };
    let clock: Rc<dyn Clock> = Rc::new(FixedClock::new(CLOCK_MS));
    let mut env = MachineRosterEnv::with_gateway(root.clone(), clock, Box::new(gw));
    let code = run_build_machine_wallets_roster(&["--write".to_string()], &mut env);
    assert_eq!(code, 1);
    assert!(!root.join("config/rosters/machine-wallets.json").exists());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn machine_invalid_addr_and_db_error() {
    let root = tmp_dir("machineerr");
    fs::create_dir_all(root.join("config/rosters")).unwrap();
    let gw = FakeMachineGw {
        rows: vec![JsVal::object_pairs([
            ("address", JsVal::str("0xNOTANADDRESS")),
            ("tags", JsVal::array(vec![JsVal::str("arbitrager")])),
        ])],
        pages: 0,
    };
    let clock: Rc<dyn Clock> = Rc::new(FixedClock::new(CLOCK_MS));
    let mut env = MachineRosterEnv::with_gateway(root.clone(), clock, Box::new(gw));
    let code = run_build_machine_wallets_roster(&[], &mut env);
    assert_eq!(code, 1);
    assert!(env.stderr[0].starts_with("FATAL 名单含非法地址 1 个:"), "{:?}", env.stderr);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn scan_copy_cli_pagination_and_exact_page_quirk() {
    let mk_rows = |n: usize| -> Vec<JsVal> {
        (1..=n)
            .map(|i| {
                let addr = format!("0x{:040x}", i);
                JsVal::object_pairs([
                    ("id", JsVal::Number(i as f64)),
                    ("token_address", JsVal::str("0xtok")),
                    ("trade_type", JsVal::str("buy")),
                    ("trader_address", JsVal::str(addr.clone())),
                    ("sender_address", JsVal::str(addr)),
                    ("bnb_amount", JsVal::str("1.0")),
                    ("block_number", JsVal::Number(100.0)),
                    ("block_time", JsVal::str("2025-12-20T12:00:00.000Z")),
                ])
            })
            .collect()
    };
    // 1001 rows → page1 (1000) + page2 (1); 3 calls incl probe.
    let root = tmp_dir("scanpage");
    let calls = Rc::new(RefCell::new(Vec::new()));
    let gw = FakeScanGw {
        rows: mk_rows(1001),
        query_errors: HashMap::new(),
        always_error: None,
        calls: calls.clone(),
        call_idx: 0,
    };
    let clock: Rc<dyn Clock> = Rc::new(FixedClock::new(CLOCK_MS));
    let mut env = CopyScanEnv::with_gateway(root.clone(), clock.clone(), Box::new(gw));
    let code = run_scan_copy_trade_clusters(&[], &mut env);
    assert_eq!(code, 0, "stderr={}", env.stderr);
    assert!(env.stdout.contains("[拉取] 完成：DB 1001 行 → 内存 1001 行"), "{}", env.stdout);
    let cs = calls.borrow();
    assert_eq!(cs.len(), 3, "probe + page1 + page2");
    assert_eq!(cs[0].after_id, 0.0);
    assert_eq!(cs[1].after_id, 0.0);
    assert_eq!(cs[2].after_id, 1000.0);
    assert!(cs[1].since_iso.is_some() && cs[2].since_iso.is_some());
    let _ = fs::remove_dir_all(&root);

    // Exactly 1000 rows → JS fetchAll requests an empty page then crashes on
    // `data[data.length-1].id` (TypeError → FATAL exit 1). Lock the quirk.
    let root2 = tmp_dir("scanpage1000");
    let calls2 = Rc::new(RefCell::new(Vec::new()));
    let gw2 = FakeScanGw {
        rows: mk_rows(1000),
        query_errors: HashMap::new(),
        always_error: None,
        calls: calls2.clone(),
        call_idx: 0,
    };
    let mut env2 = CopyScanEnv::with_gateway(root2.clone(), clock, Box::new(gw2));
    let code2 = run_scan_copy_trade_clusters(&[], &mut env2);
    assert_eq!(code2, 1);
    assert!(env2.stderr.contains("FATAL: TypeError: Cannot read properties of undefined (reading 'id')"), "{}", env2.stderr);
    assert_eq!(calls2.borrow().len(), 3);
    let _ = fs::remove_dir_all(&root2);
}
