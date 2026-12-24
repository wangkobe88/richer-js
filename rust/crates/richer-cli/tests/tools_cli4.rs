//! M3 analysis-tools: JS-oracle CLI parity (golden-dog-miss + daily_parse) and
//! QA B1/B2/N4–N8 regression tests. Zero DB / zero network.

use std::fs;
use std::path::PathBuf;
use std::cell::RefCell;
use std::rc::Rc;

use richer_analysis::jsutil::{decode_fixture, prop, to_num};
use richer_cli::daily_parse::{
    parse_sybil_build_run, parse_sybil_scan_run, parse_token_profile_run,
    parse_wallet_profiles_run,
};
use richer_cli::golden_dog_miss::{run_with_env as gd_run, GoldenDogEnv, GoldenDogGateway};
use richer_core::{Clock, FixedClock};
use richer_strategy::JsVal;
use serde_json::Value;

fn tools_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/tools")
}

fn tmp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "richer-tools4-{}-{}-{}",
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

fn arr(v: &JsVal) -> &[JsVal] {
    match v {
        JsVal::Array(a) => a.as_slice(),
        _ => &[],
    }
}

fn jstr(v: &JsVal) -> String {
    v.js_to_string()
}

fn cmp_vals(a: &JsVal, b: &JsVal) -> std::cmp::Ordering {
    match (a, b) {
        (JsVal::Number(x), JsVal::Number(y)) => x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal),
        _ => jstr(a).cmp(&jstr(b)),
    }
}

fn filter_eq(rows: &[JsVal], col: &str, val: &str) -> Vec<JsVal> {
    rows.iter()
        .filter(|r| {
            let v = prop(r, col);
            jstr(&v) == val
        })
        .cloned()
        .collect()
}

fn filter_in(rows: &[JsVal], col: &str, vals: &[String]) -> Vec<JsVal> {
    rows.iter()
        .filter(|r| {
            let v = jstr(&prop(r, col));
            vals.iter().any(|x| *x == v)
        })
        .cloned()
        .collect()
}

fn sort_by_col(rows: &mut Vec<JsVal>, col: &str) {
    // Stable sort by one ascending column (PostgREST order(...)).
    rows.sort_by(|a, b| cmp_vals(&prop(a, col), &prop(b, col)));
}

fn ts_str(v: &JsVal) -> String {
    jstr(v)
}

struct OracleGateway {
    tables: JsVal,
    batch_sizes: Vec<usize>,
    event_offsets: Vec<usize>,
}

impl OracleGateway {
    fn table(&self, name: &str) -> Vec<JsVal> {
        arr(&prop(&self.tables, name)).to_vec()
    }
}

impl GoldenDogGateway for OracleGateway {
    fn experiment_row(&mut self, exp_id: &str) -> Result<Option<JsVal>, String> {
        let rows = filter_eq(&self.table("experiments"), "id", exp_id);
        Ok(rows.into_iter().next())
    }
    fn experiment_tokens_page(
        &mut self,
        exp_id: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let rows = filter_eq(&self.table("experiment_tokens"), "experiment_id", exp_id);
        Ok(rows.into_iter().skip(offset).take(limit).collect())
    }
    fn window_token_creates_page(
        &mut self,
        start: &str,
        end: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let rows: Vec<JsVal> = self
            .table("wss_events")
            .into_iter()
            .filter(|r| {
                jstr(&prop(r, "kind")) == "token_create"
                    && ts_str(&prop(r, "block_time")) >= start.to_string()
                    && ts_str(&prop(r, "block_time")) <= end.to_string()
            })
            .collect();
        Ok(rows.into_iter().skip(offset).take(limit).collect())
    }
    fn token_profiles_batch(&mut self, tokens: &[String]) -> Result<Vec<JsVal>, String> {
        self.batch_sizes.push(tokens.len());
        Ok(filter_in(&self.table("token_profiles"), "token_address", tokens))
    }
    fn token_creates_batch(
        &mut self,
        tokens: &[String],
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        self.event_offsets.push(offset);
        let rows: Vec<JsVal> = self
            .table("wss_events")
            .into_iter()
            .filter(|r| jstr(&prop(r, "kind")) == "token_create")
            .collect();
        let mut rows = filter_in(&rows, "token_address", tokens);
        sort_by_col(&mut rows, "block_time");
        Ok(rows.into_iter().skip(offset).take(limit).collect())
    }
    fn graduations_batch(
        &mut self,
        tokens: &[String],
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let rows: Vec<JsVal> = self
            .table("wss_events")
            .into_iter()
            .filter(|r| jstr(&prop(r, "kind")) == "graduation")
            .collect();
        let mut rows = filter_in(&rows, "token_address", tokens);
        sort_by_col(&mut rows, "block_time");
        Ok(rows.into_iter().skip(offset).take(limit).collect())
    }
    fn strategy_library_get(&mut self, key: &str) -> Result<Option<JsVal>, String> {
        let is_uuid = key.len() == 36
            && key.as_bytes().iter().enumerate().all(|(i, c)| {
                if matches!(i, 8 | 13 | 18 | 23) {
                    *c == b'-'
                } else {
                    c.is_ascii_hexdigit()
                }
            });
        let rows = if is_uuid {
            filter_eq(&self.table("strategy_library"), "id", key)
        } else {
            filter_eq(&self.table("strategy_library"), "name", key)
        };
        Ok(rows.into_iter().next())
    }
    fn signals_page(
        &mut self,
        exp_id: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let rows = filter_eq(&self.table("strategy_signals"), "experiment_id", exp_id);
        let mut rows: Vec<JsVal> = rows
            .into_iter()
            .filter(|r| jstr(&prop(r, "signal_type")) == "BUY")
            .collect();
        sort_by_col(&mut rows, "created_at");
        Ok(rows.into_iter().skip(offset).take(limit).collect())
    }
    fn ticks_page(
        &mut self,
        token: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let rows = filter_eq(&self.table("wss_price_ticks"), "token_address", token);
        Ok(rows.into_iter().skip(offset).take(limit).collect())
    }
}

fn normalize_stdout_lines(text: &str) -> String {
    // Replace any absolute path ending in scripts/golden-dog-miss/data/... with DATA/...
    let marker = "scripts/golden-dog-miss/data/";
    text.split('\n')
        .map(|line| {
            if let Some(p) = line.find(marker) {
                // find start of the path token (preceded by space or '=' or start)
                let before = &line[..p];
                let path_start = before
                    .rfind(" /")
                    .map(|i| i + 1)
                    .or_else(|| if before.starts_with('/') { Some(0) } else { None });
                match path_start {
                    Some(st) => {
                        let mut s = before[..st].to_string();
                        s.push_str("DATA/");
                        s.push_str(&line[p + marker.len()..]);
                        s
                    }
                    None => line.to_string(),
                }
            } else {
                line.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn golden_dog_cli_js_oracle_parity() {
    let text = fs::read_to_string(tools_dir().join("golden_dog_cli.json")).unwrap();
    let raw: Value = serde_json::from_str(&text).unwrap();
    let doc = decode_fixture(&raw).unwrap();
    let clock_ms = to_num(&prop(&doc, "clock"));
    let cases = arr(&prop(&doc, "cases")).to_vec();
    assert!(cases.len() >= 6);
    let mut saw_partial_fail = false;
    for c in cases {
        let id = jstr(&prop(&c, "id"));
        let args: Vec<String> = arr(&prop(&c, "args")).iter().map(jstr).collect();
        let tables = prop(&c, "tables");
        let expect = prop(&c, "expect");
        let exp_exit = to_num(&prop(&expect, "exitCode")) as i32;
        let root = tmp_dir(&format!("oracle-{}", id));
        let gw = OracleGateway {
            tables,
            batch_sizes: Vec::new(),
            event_offsets: Vec::new(),
        };
        let clock: Rc<dyn Clock> = Rc::new(FixedClock::new(clock_ms));
        let mut env = GoldenDogEnv {
            root: root.clone(),
            clock,
            gateway: Box::new(gw),
            logs: Vec::new(),
            stderr: Vec::new(),
        };
        if id == "gd_window_deep_partial_fail" {
            saw_partial_fail = true;
            assert_eq!(exp_exit, 0, "JS async main quirk: partialFail still exits 0");
            assert!(arr(&prop(&expect, "stderr"))
                .iter()
                .any(|l| jstr(l).contains("⚠ 深挖失败")));
        }
        let code = gd_run(&args, &mut env);
        if code != exp_exit {
            panic!("{} exit js={} rust={} stderr={:?}", id, exp_exit, code, env.stderr);
        }
        let js_out = arr(&prop(&expect, "stdout"))
            .iter()
            .map(jstr)
            .collect::<Vec<_>>()
            .join("\n");
        let rs_out = env.logs.join("\n");
        assert_eq!(
            normalize_stdout_lines(&js_out),
            normalize_stdout_lines(&rs_out),
            "{} stdout mismatch",
            id
        );
        let js_err = arr(&prop(&expect, "stderr"))
            .iter()
            .map(jstr)
            .collect::<Vec<_>>()
            .join("\n");
        let rs_err = env.stderr.join("\n");
        assert_eq!(js_err, rs_err, "{} stderr mismatch", id);
        // Files byte comparison (JS keys relative to repo root).
        let exp_files = prop(&expect, "files");
        let js_files = match &exp_files {
            JsVal::Object(es) => es.as_slice(),
            _ => &[],
        };
        for (rel, content) in js_files {
            let p = root.join(rel);
            let got = fs::read_to_string(&p)
                .unwrap_or_else(|e| panic!("{} missing file {}: {}", id, rel, e));
            assert_eq!(
                got,
                content.js_to_string(),
                "{} file {} bytes mismatch",
                id,
                rel
            );
        }
        // No unexpected files under scripts/golden-dog-miss/data for this case.
        if js_files.is_empty() {
            assert!(
                !root.join("scripts/golden-dog-miss/data").exists(),
                "{} wrote unexpected files",
                id
            );
        }
    }
    assert!(saw_partial_fail, "oracle must include partial-fail case");
}

#[test]
fn daily_parse_fixture_js_oracle_parity() {
    let text = fs::read_to_string(tools_dir().join("daily_parse.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    let ops = doc.get("ops").and_then(|v| v.as_array()).unwrap();
    assert!(ops.len() >= 16);
    for op in ops {
        let op_name = op.get("op").and_then(|v| v.as_str()).unwrap();
        let input = decode_fixture(op.get("input").unwrap()).unwrap();
        let out = jstr(&prop(&input, "out"));
        let expected = op.get("expect").cloned().unwrap_or(Value::Null);
        let got = match op_name {
            "dp.token" => parse_token_profile_run(&out),
            "dp.wallet" => parse_wallet_profiles_run(&out),
            "dp.sybilScan" => parse_sybil_scan_run(&out),
            "dp.sybilBuild" => parse_sybil_build_run(&out),
            other => panic!("unknown op {other}"),
        };
        // Compare via codec-encoded fixture JSON (no NaN/undefined in these parsers).
        let got_v: Value = serde_json::from_str(&serde_json::to_string(&got).unwrap()).unwrap();
        let diffs = richer_core::compare::compare_json(
            &expected,
            &got_v,
            &richer_core::compare::CompareOptions::default(),
        );
        if !diffs.is_empty() {
            panic!(
                "{} ({}) diffs: {:?}",
                op.get("expectId").and_then(|v| v.as_str()).unwrap_or(""),
                op_name,
                diffs
                    .iter()
                    .map(|d| format!("{} {} js={:?} rust={:?}", d.path, d.reason, d.js, d.rust))
                    .collect::<Vec<_>>()
            );
        }
    }
}


#[test]
fn golden_dog_batch_sizes_and_event_pagination() {
    let batch_sizes = Rc::new(RefCell::new(Vec::new()));
    let create_offsets = Rc::new(RefCell::new(Vec::new()));
    struct SharedGw {
        tokens: Vec<String>,
        batch_sizes: Rc<RefCell<Vec<usize>>>,
        create_offsets: Rc<RefCell<Vec<usize>>>,
    }
    impl GoldenDogGateway for SharedGw {
        fn experiment_row(&mut self, _e: &str) -> Result<Option<JsVal>, String> { Ok(None) }
        fn experiment_tokens_page(&mut self, _e: &str, _o: usize, _l: usize) -> Result<Vec<JsVal>, String> { Ok(vec![]) }
        fn window_token_creates_page(&mut self, _s: &str, _e: &str, offset: usize, limit: usize) -> Result<Vec<JsVal>, String> {
            if offset > 0 { return Ok(vec![]); }
            Ok(self.tokens.iter().take(limit).map(|t| {
                decode_fixture(&serde_json::json!({"token_address": t, "platform": "fourmeme", "block_time": "2026-01-01T00:00:00Z"})).unwrap()
            }).collect())
        }
        fn token_profiles_batch(&mut self, tokens: &[String]) -> Result<Vec<JsVal>, String> {
            self.batch_sizes.borrow_mut().push(tokens.len());
            Ok(tokens.iter().map(|t| {
                decode_fixture(&serde_json::json!({
                    "token_address": t, "category": "quality", "peak_mcap_usd": 9000,
                    "max_change_percent": 900, "final_change_percent": 800, "classifier_version": "bsc-v3"
                })).unwrap()
            }).collect())
        }
        fn token_creates_batch(&mut self, tokens: &[String], offset: usize, limit: usize) -> Result<Vec<JsVal>, String> {
            self.create_offsets.borrow_mut().push(offset);
            let n = if offset == 0 { limit } else { 1 };
            let tok = tokens.first().cloned().unwrap_or_default();
            Ok((0..n).map(|i| {
                decode_fixture(&serde_json::json!({
                    "token_address": tok, "platform": "fourmeme",
                    "block_time": format!("2026-01-01T00:{:02}:{:02}Z", (offset + i) / 60 % 60, (offset + i) % 60),
                    "payload": {"blockNumber": 100 + (offset + i) as i64, "symbol": "BND"}
                })).unwrap()
            }).collect())
        }
        fn graduations_batch(&mut self, _t: &[String], _o: usize, _l: usize) -> Result<Vec<JsVal>, String> { Ok(vec![]) }
        fn strategy_library_get(&mut self, _k: &str) -> Result<Option<JsVal>, String> { Ok(None) }
        fn signals_page(&mut self, _e: &str, _o: usize, _l: usize) -> Result<Vec<JsVal>, String> { Ok(vec![]) }
        fn ticks_page(&mut self, _t: &str, _o: usize, _l: usize) -> Result<Vec<JsVal>, String> { Ok(vec![]) }
    }
    let tokens: Vec<String> = (0..250).map(|i| format!("0x{:040x}", i + 1)).collect();
    let args: Vec<String> = [
        "--window", "2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", "--list", "--dry",
    ].iter().map(|s| s.to_string()).collect();
    let root2 = tmp_dir("gd-batch2");
    let clock2: Rc<dyn Clock> = Rc::new(FixedClock::new(1_767_225_600_000.0));
    let mut env2 = GoldenDogEnv {
        root: root2,
        clock: clock2,
        gateway: Box::new(SharedGw {
            tokens,
            batch_sizes: batch_sizes.clone(),
            create_offsets: create_offsets.clone(),
        }),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code2 = gd_run(&args, &mut env2);
    assert_eq!(code2, 0, "stderr={:?} logs={:?}", env2.stderr, env2.logs);
    assert!(env2.logs.iter().any(|l| l.contains("：250 只（快出内盘剔除 0 只）")));
    assert_eq!(*batch_sizes.borrow(), vec![100usize, 100, 50], "DIV-M3-TOOLS-002 ≤100 batches");
    let offs = create_offsets.borrow().clone();
    assert_eq!(offs, vec![0usize, 1000, 0, 1000, 0, 1000], "event pagination per batch");
}
