//! M3 strategy tools CLI JS oracle parity: `strategy migrate-debounce`,
//! `strategy derive-pack`, `strategy deploy` (external OQ-4 snapshot).
//! Zero DB / network (fake StrategyLibraryRepo + fixture packs).

use std::cell::RefCell;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use richer_analysis::jsutil::{decode_fixture, prop};
use richer_analysis::strategy_library::{definitions_equal, StrategyLibraryRepo};
use richer_cli::clone_experiment::{
    run_clone_experiment, CloneEnv, CloneGateway,
};
use richer_cli::strategy_tools::{
    deploy_pack, derive_pack, migrate_debounce, StrategyToolEnv,
};
use richer_core::{Clock, FixedClock};
use richer_strategy::strategy::constants::FactorKeySets;
use richer_strategy::strategy::validate::validate_pack;
use richer_strategy::JsVal;
use serde_json::Value;

fn tools_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/tools")
}

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn tmp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "richer-tools7-{}-{}-{}",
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

fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 36 {
        return false;
    }
    b.iter().enumerate().all(|(i, c)| match i {
        8 | 13 | 18 | 23 => *c == b'-',
        _ => c.is_ascii_hexdigit(),
    })
}

struct FakeRepo {
    packs: Vec<JsVal>,
    next_id: RefCell<usize>,
}

impl FakeRepo {
    fn new(packs: &Value) -> Self {
        let mut out = Vec::new();
        if let Some(arr) = packs.as_array() {
            for p in arr {
                out.push(decode_fixture(p).unwrap());
            }
        }
        Self {
            packs: out,
            next_id: RefCell::new(900),
        }
    }
    fn row_sets(&self, row: &JsVal, payload: &JsVal) -> JsVal {
        let mut entries: Vec<(String, JsVal)> = match row {
            JsVal::Object(a) => (**a).clone(),
            _ => Vec::new(),
        };
        let set = |entries: &mut Vec<(String, JsVal)>, k: &str, v: JsVal| {
            if let Some(pos) = entries.iter().position(|(key, _)| key == k) {
                entries[pos].1 = v;
            } else {
                entries.push((k.to_string(), v));
            }
        };
        if let Some(arc) = payload.as_array() {
            let _ = arc;
        }
        if let JsVal::Object(arc) = payload {
            for (k, v) in arc.iter() {
                set(&mut entries, k, v.clone());
            }
        }
        JsVal::object_from(entries)
    }
}

impl StrategyLibraryRepo for FakeRepo {
    fn list(&mut self) -> Result<Vec<JsVal>, String> {
        Ok(self
            .packs
            .iter()
            .map(|p| {
                let mut entries: Vec<(String, JsVal)> = match p {
                    JsVal::Object(a) => (**a).clone(),
                    _ => Vec::new(),
                };
                let def = prop(p, "definition");
                let buy_n = match prop(&def, "buyLegs") {
                    JsVal::Array(a) => a.len(),
                    _ => 0,
                };
                let sell_n = match prop(&def, "sellLegs") {
                    JsVal::Array(a) => a.len(),
                    _ => 0,
                };
                entries.push(("buyLegCount".into(), JsVal::Number(buy_n as f64)));
                entries.push(("sellLegCount".into(), JsVal::Number(sell_n as f64)));
                let uc = prop(p, "usageCount");
                entries.push((
                    "usageCount".into(),
                    if uc.js_truthy() { uc } else { JsVal::Number(0.0) },
                ));
                JsVal::object_from(entries)
            })
            .collect())
    }
    fn get_by_id(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        Ok(self
            .packs
            .iter()
            .find(|p| matches!(prop(p, "id"), JsVal::String(s) if s == id))
            .cloned())
    }
    fn get_by_key(&mut self, key: &str) -> Result<Option<JsVal>, String> {
        if is_uuid(key) {
            self.get_by_id(key)
        } else {
            Ok(self
                .packs
                .iter()
                .find(|p| matches!(prop(p, "name"), JsVal::String(s) if s == key))
                .cloned())
        }
    }
    fn create(&mut self, payload: &JsVal) -> Result<JsVal, String> {
        let def = prop(payload, "definition");
        let check = validate_pack(&def, &FactorKeySets::baseline());
        if !check.valid {
            return Err(check.errors.join("; "));
        }
        let mut n = self.next_id.borrow_mut();
        let id = format!("new-{}", *n);
        *n += 1;
        let row = JsVal::object_pairs([
            ("id", JsVal::String(id)),
            ("name", prop(payload, "name")),
            ("description", prop(payload, "description")),
            ("definition", def),
            ("version", JsVal::Number(1.0)),
            ("usageCount", JsVal::Number(0.0)),
        ]);
        self.packs.push(row.clone());
        Ok(JsVal::object_pairs([
            ("id", prop(&row, "id")),
            ("name", prop(&row, "name")),
            ("version", JsVal::Number(1.0)),
        ]))
    }
    fn update(&mut self, id: &str, payload: &JsVal) -> Result<JsVal, String> {
        let def = prop(payload, "definition");
        let check = validate_pack(&def, &FactorKeySets::baseline());
        if !check.valid {
            return Err(check.errors.join("; "));
        }
        let pos = self
            .packs
            .iter()
            .position(|p| matches!(prop(p, "id"), JsVal::String(s) if s == id))
            .ok_or_else(|| format!("策略库条目查询失败: no rows for {}", id))?;
        let cur = self.packs[pos].clone();
        let expected = prop(payload, "expectedVersion").js_to_number();
        let actual = prop(&cur, "version").js_to_number();
        if expected != actual {
            return Err(format!(
                "版本冲突: expected {}, actual {}",
                richer_core::jsnum::number_to_string(expected),
                richer_core::jsnum::number_to_string(actual)
            ));
        }
        let new_version = expected + 1.0;
        let row = self.row_sets(
            &cur,
            &JsVal::object_pairs([
                ("name", prop(payload, "name")),
                ("description", prop(payload, "description")),
                ("definition", def),
                ("version", JsVal::Number(new_version)),
            ]),
        );
        self.packs[pos] = row.clone();
        Ok(JsVal::object_pairs([
            ("id", JsVal::String(id.to_string())),
            ("name", prop(&row, "name")),
            ("version", JsVal::Number(new_version)),
        ]))
    }
}

fn walk_files(dir: &Path, base: &Path, acc: &mut Vec<String>) {
    if let Ok(rd) = fs::read_dir(dir) {
        let mut ents: Vec<_> = rd.map(|e| e.unwrap()).collect();
        ents.sort_by_key(|e| e.file_name());
        for e in ents {
            let p = e.path();
            if p.is_dir() {
                walk_files(&p, base, acc);
            } else {
                acc.push(
                    p.strip_prefix(base)
                        .unwrap()
                        .to_string_lossy()
                        .replace('\\', "/"),
                );
            }
        }
    }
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


struct FakeCloneGw {
    tables: std::collections::HashMap<String, Vec<JsVal>>,
    inserted: Rc<RefCell<Vec<JsVal>>>,
}

impl FakeCloneGw {
    fn new(packs: &Value, tables: &Value) -> Self {
        let mut map: std::collections::HashMap<String, Vec<JsVal>> = std::collections::HashMap::new();
        if let Some(obj) = tables.as_object() {
            for (k, rows) in obj {
                let arr = rows.as_array().cloned().unwrap_or_default();
                map.insert(
                    k.clone(),
                    arr.iter().map(|r| decode_fixture(r).unwrap()).collect(),
                );
            }
        }
        let parr = packs.as_array().cloned().unwrap_or_default();
        map.insert(
            "strategy_library".into(),
            parr.iter().map(|r| decode_fixture(r).unwrap()).collect(),
        );
        Self {
            tables: map,
            inserted: Rc::new(RefCell::new(Vec::new())),
        }
    }
    fn project(row: &JsVal, cols: &[&str]) -> JsVal {
        let mut entries = Vec::new();
        for c in cols {
            let v = prop(row, c);
            entries.push((c.to_string(), v));
        }
        JsVal::object_from(entries)
    }
}
impl CloneGateway for FakeCloneGw {
    fn experiment_row(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        Ok(self
            .tables
            .get("experiments")
            .and_then(|rows| {
                rows.iter()
                    .find(|r| matches!(prop(r, "id"), JsVal::String(s) if s == id))
            })
            .cloned())
    }
    fn strategy_library_by_key(&mut self, key: &str) -> Result<Option<JsVal>, String> {
        let rows = self.tables.get("strategy_library").cloned().unwrap_or_default();
        let found = if is_uuid(key) {
            rows.iter()
                .find(|r| matches!(prop(r, "id"), JsVal::String(s) if s == key))
        } else {
            rows.iter()
                .find(|r| matches!(prop(r, "name"), JsVal::String(s) if s == key))
        };
        Ok(found.map(|r| Self::project(r, &["id", "name", "version", "definition"])))
    }
    fn strategy_library_by_id(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        let rows = self.tables.get("strategy_library").cloned().unwrap_or_default();
        Ok(rows
            .iter()
            .find(|r| matches!(prop(r, "id"), JsVal::String(s) if s == id))
            .map(|r| Self::project(r, &["name", "version", "definition"])))
    }
    fn executor_row(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        let rows = self.tables.get("executors").cloned().unwrap_or_default();
        Ok(rows
            .iter()
            .find(|r| matches!(prop(r, "id"), JsVal::String(s) if s == id))
            .map(|r| Self::project(r, &["name", "address", "blockchain"])))
    }
    fn reuse_wallet_exp_config(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        let rows = self.tables.get("experiments").cloned().unwrap_or_default();
        Ok(rows
            .iter()
            .find(|r| matches!(prop(r, "id"), JsVal::String(s) if s == id))
            .map(|r| prop(r, "config")))
    }
    fn case_collection_name(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        let rows = self.tables.get("case_collections").cloned().unwrap_or_default();
        Ok(rows
            .iter()
            .find(|r| matches!(prop(r, "id"), JsVal::String(s) if s == id))
            .map(|r| Self::project(r, &["name"])))
    }
    fn insert_experiment(&mut self, row: &JsVal) -> Result<(), String> {
        self.inserted.borrow_mut().push(row.clone());
        Ok(())
    }
}

#[test]
fn strategy_cli_js_oracle_parity() {
    let text = fs::read_to_string(tools_dir().join("strategy_tools_cli.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    let cases = doc["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 32);
    let clock = doc["clock"].as_f64().unwrap();
    for c in cases {
        let id = c["id"].as_str().unwrap();
        let root = tmp_dir(id);
        // Provide external pack snapshot under root/config/strategy-packs via symlink.
        std::os::unix::fs::symlink(repo_root().join("config"), root.join("config"))
            .expect("symlink config");
        let repo = FakeRepo::new(&c["packs"]);
        let args: Vec<String> = c["args"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        let mut logs: Vec<String> = Vec::new();
        let mut stderr: Vec<String> = Vec::new();
        let mut inserted_json: Option<String> = None;
        let code = if c["script"].as_str().unwrap() == "scripts/clone-experiment.cjs" {
            let gw = FakeCloneGw::new(&c["packs"], &c["tables"]);
            let inserted = gw.inserted.clone();
            let mut env = CloneEnv {
                root: root.clone(),
                gateway: Box::new(gw),
                new_id: Some("00000000-0000-4000-8000-000000000001".to_string()),
                logs: Vec::new(),
                stderr: Vec::new(),
            };
            let code = run_clone_experiment(&args, &mut env);
            logs.extend(env.logs);
            stderr.extend(env.stderr);
            let ins = inserted.borrow();
            if !ins.is_empty() {
                inserted_json = Some(
                    JsVal::array(ins.iter().cloned().collect())
                        .js_json_stringify(),
                );
            }
            code
        } else {
            let mut env = StrategyToolEnv {
                root: root.clone(),
                clock: Rc::new(FixedClock::new(clock)) as Rc<dyn Clock>,
                repo: Box::new(repo),
                logs: Vec::new(),
                stderr: Vec::new(),
            };
            let code = match c["script"].as_str().unwrap() {
                "scripts/migrate-sell-debounce-legs.cjs" => migrate_debounce(&args, &mut env),
                "scripts/deploy-factor-generation-pack.cjs" => derive_pack(&args, &mut env),
                "scripts/deploy-trading-strategy.cjs" => deploy_pack(&args, &mut env),
                other => panic!("unknown script {other}"),
            };
            logs.extend(env.logs);
            stderr.extend(env.stderr);
            code
        };
        let stdout: String = logs.iter().map(|l| format!("{l}\n")).collect();
        let stderr_s: String = stderr.iter().map(|l| format!("{l}\n")).collect();
        let roots = vec![
            root.display().to_string(),
            fs::canonicalize(&root)
                .map(|p| p.display().to_string())
                .unwrap_or_default(),
        ];
        let expect = &c["expect"];
        assert_eq!(
            code,
            expect["exitCode"].as_i64().unwrap() as i32,
            "{id} exit stderr={:?}",
            stderr_s
        );
        assert_eq!(
            norm_paths(&stdout, &roots),
            expect["stdout"].as_str().unwrap(),
            "{id} stdout"
        );
        assert_eq!(
            norm_paths(&stderr_s, &roots),
            expect["stderr"].as_str().unwrap(),
            "{id} stderr"
        );
        let exp_files = expect["files"].as_object().unwrap();
        let mut got: Vec<String> = Vec::new();
        walk_files(&root.join("logs"), &root, &mut got);
        let mut got_files = got.clone();
        if inserted_json.is_some() {
            got_files.push("inserted-experiments.json".to_string());
        }
        let mut exp_names: Vec<String> = exp_files.keys().cloned().collect();
        exp_names.sort();
        let mut got_sorted = got_files.clone();
        got_sorted.sort();
        assert_eq!(got_sorted, exp_names, "{id} files");
        for (rel, content) in exp_files {
            if rel == "inserted-experiments.json" {
                assert_eq!(
                    inserted_json.as_deref().unwrap_or(""),
                    content.as_str().unwrap(),
                    "{id} inserted rows"
                );
            } else {
                let got_txt = fs::read_to_string(root.join(rel)).unwrap();
                assert_eq!(&got_txt, content.as_str().unwrap(), "{id} file {rel}");
            }
        }
        fs::remove_dir_all(&root).ok();
    }
}

#[test]
fn deploy_update_validation_errors() {
    // Deploy canonical compare / validation error paths via fake repo.
    let root = tmp_dir("deploy-bad");
    std::os::unix::fs::symlink(repo_root().join("config"), root.join("config")).unwrap();
    let bad_pack = root.join("bad.json");
    fs::write(&bad_pack, r#"{"schemaVersion":1,"name":"x","description":"d","definition":{"buyLegs":[]}}"#).unwrap();
    let repo = FakeRepo::new(&serde_json::json!([]));
    let mut env = StrategyToolEnv {
        root: root.clone(),
        clock: Rc::new(FixedClock::new(1767225600000.0)) as Rc<dyn Clock>,
        repo: Box::new(repo),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = deploy_pack(
        &["--pack-file".into(), bad_pack.display().to_string()],
        &mut env,
    );
    assert_eq!(code, 1);
    assert!(env.stderr[0].starts_with("FATAL 包校验失败（不入库）"), "{:?}", env.stderr);
    // Missing snapshot file → FATAL exit 1.
    let mut env2 = StrategyToolEnv {
        root: root.clone(),
        clock: Rc::new(FixedClock::new(1767225600000.0)) as Rc<dyn Clock>,
        repo: Box::new(FakeRepo::new(&serde_json::json!([]))),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code2 = deploy_pack(&["--pack-file".into(), "/nonexistent/pack.json".into()], &mut env2);
    assert_eq!(code2, 1);
    assert!(env2.stderr[0].starts_with("FATAL 策略包快照读取失败:"), "{:?}", env2.stderr);
    fs::remove_dir_all(&root).ok();
    let _ = definitions_equal(&JsVal::Null, &JsVal::Null);
}
