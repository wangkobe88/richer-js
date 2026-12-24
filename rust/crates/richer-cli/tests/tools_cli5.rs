//! M3 analysis-tools: buy-point run.mjs --dry JS-oracle CLI parity
//! (`buy_point_run.json`) + live-LLM guard smoke tests. Zero DB / network.

use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use richer_cli::buy_point_run::{run_buy_point, BuyPointRunEnv};
use richer_core::{Clock, FixedClock};
use serde_json::Value;

fn tools_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/tools")
}

fn tmp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "richer-tools5-{}-{}-{}",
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

fn norm_paths(s: &str, roots: &[String]) -> String {
    let mut out = s.to_string();
    let mut sorted: Vec<&String> = roots.iter().collect();
    sorted.sort_by_key(|r| std::cmp::Reverse(r.len()));
    for r in sorted {
        if !r.is_empty() {
            out = out.replace(r, "<ROOT>");
        }
    }
    out
}

fn write_case_files(root: &Path, case: &Value) {
    let sets = root.join("scripts/buy-point/sets/testset-ticks");
    fs::create_dir_all(&sets).unwrap();
    fs::write(
        root.join("scripts/buy-point/sets/testset.json"),
        serde_json::to_string(&case["set"]).unwrap(),
    )
    .unwrap();
    if let Some(ticks) = case["ticks"].as_object() {
        for (tok, rows) in ticks {
            fs::write(
                sets.join(format!("{}.json", tok)),
                serde_json::to_string(&serde_json::json!({ "token": tok, "rows": rows })).unwrap(),
            )
            .unwrap();
        }
    }
}

#[test]
fn buy_point_run_dry_js_oracle_parity() {
    let text = fs::read_to_string(tools_dir().join("buy_point_run.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    let cases = doc["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 6);
    let clock: Rc<dyn Clock> = Rc::new(FixedClock::new(doc["clock"].as_f64().unwrap()));
    for c in cases {
        let id = c["id"].as_str().unwrap();
        let root = tmp_dir(id);
        write_case_files(&root, c);
        let args: Vec<String> = c["args"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        let mut env = BuyPointRunEnv {
            root: root.clone(),
            clock: clock.clone(),
            logs: Vec::new(),
            stderr: Vec::new(),
        };
        let code = run_buy_point(&args, &mut env);
        let expect = &c["expect"];
        assert_eq!(
            code,
            expect["exitCode"].as_i64().unwrap() as i32,
            "{id} exit; stderr={:?}",
            env.stderr
        );
        let roots = vec![
            root.display().to_string(),
            fs::canonicalize(&root)
                .map(|p| p.display().to_string())
                .unwrap_or_default(),
        ];
        let stdout = norm_paths(&env.logs.iter().map(|l| format!("{l}\n")).collect::<String>(), &roots);
        let stderr = norm_paths(&env.stderr.iter().map(|l| format!("{l}\n")).collect::<String>(), &roots);
        assert_eq!(stdout, expect["stdout"].as_str().unwrap(), "{id} stdout");
        assert_eq!(stderr, expect["stderr"].as_str().unwrap(), "{id} stderr");
        let exp_files = expect["files"].as_object().unwrap();
        let data_dir = root.join("scripts/buy-point/data");
        let mut got_files: Vec<String> = Vec::new();
        if data_dir.exists() {
            for e in fs::read_dir(&data_dir).unwrap() {
                got_files.push(e.unwrap().file_name().to_string_lossy().to_string());
            }
        }
        got_files.sort();
        let mut exp_names: Vec<String> = exp_files.keys().cloned().collect();
        exp_names.sort();
        let got_names: Vec<String> = got_files
            .iter()
            .map(|f| format!("scripts/buy-point/data/{f}"))
            .collect();
        assert_eq!(got_names, exp_names, "{id} archive file set");
        for (rel, content) in exp_files {
            let p = root.join(rel);
            let got = norm_paths(&fs::read_to_string(&p).unwrap(), &roots);
            assert_eq!(&got, content.as_str().unwrap(), "{id} archive {rel}");
        }
        fs::remove_dir_all(&root).ok();
    }
}

#[test]
fn buy_point_run_non_dry_unsupported_live_llm() {
    let root = tmp_dir("llm-guard");
    // Even with nonexistent set/args, non-dry must reject before any IO.
    let mut env = BuyPointRunEnv {
        root: root.clone(),
        clock: Rc::new(FixedClock::new(1767225600000.0)),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let args = vec!["--set".to_string(), "nope".to_string()];
    let code = run_buy_point(&args, &mut env);
    assert_eq!(code, 3);
    assert!(env.logs.is_empty());
    assert!(env.stderr[0].starts_with("UNSUPPORTED_LIVE_LLM: buy-point run"));
    assert!(!root.join("scripts/buy-point/data").exists());
    // --dry with nonexistent set → exit 2 (set missing message)
    let mut env2 = BuyPointRunEnv {
        root: root.clone(),
        clock: Rc::new(FixedClock::new(1767225600000.0)),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code2 = run_buy_point(
        &["--set".to_string(), "nope".to_string(), "--dry".to_string()],
        &mut env2,
    );
    assert_eq!(code2, 2);
    assert!(env2.stderr[0].contains("set 不存在:"));
    fs::remove_dir_all(&root).ok();
}
