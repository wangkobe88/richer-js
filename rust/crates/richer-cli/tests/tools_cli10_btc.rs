//! M3-T11 `backtest-token-case` CLI JS oracle parity
//! (`backtest_token_case.json`, 15 cases: create dry/commit/guards, run
//! terminal guard/spawn+poll, report gates/PnL, baseline/token filter) plus
//! timeout unit. Zero DB / network.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use richer_analysis::jsutil::{decode_fixture, prop};
use richer_cli::backtest_token_case::{
    run_backtest_token_case, BtcEnv, BtcGateway, EngineSpawner,
};
use richer_cli::tools_json::compact_stringify;
use richer_core::Clock;
use richer_strategy::JsVal;
use serde_json::Value;

fn tools_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/tools")
}

fn tmp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "richer-btc-{}-{}-{}",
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

fn table(rows: &HashMap<String, Vec<JsVal>>, name: &str) -> Vec<JsVal> {
    rows.get(name).cloned().unwrap_or_default()
}

fn str_eq(v: &JsVal, expect: &str) -> bool {
    matches!(v, JsVal::String(s) if s == expect)
}

struct FakeBtcGw {
    tables: HashMap<String, Vec<JsVal>>,
    status_seq: RefCell<HashMap<String, Vec<String>>>,
    created: RefCell<Option<JsVal>>,
    calls: Vec<String>,
}

impl FakeBtcGw {
    fn from_case(case: &Value) -> Self {
        let mut tables = HashMap::new();
        if let Some(obj) = case["tables"].as_object() {
            for (k, rows) in obj {
                let arr = rows.as_array().cloned().unwrap_or_default();
                let decoded: Vec<JsVal> = arr.iter().map(|r| decode_fixture(r).unwrap()).collect();
                tables.insert(k.clone(), decoded);
            }
        }
        let mut seq: HashMap<String, Vec<String>> = HashMap::new();
        if let Some(obj) = case["statusSequence"].as_object() {
            for (k, v) in obj {
                let arr: Vec<String> = v
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|x| x.as_str().unwrap().to_string())
                    .collect();
                seq.insert(k.clone(), arr);
            }
        }
        FakeBtcGw {
            tables,
            status_seq: RefCell::new(seq),
            created: RefCell::new(None),
            calls: Vec::new(),
        }
    }
}

impl BtcGateway for FakeBtcGw {
    fn experiment_row(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        self.calls.push(format!("experiment_row:{id}"));
        Ok(table(&self.tables, "experiments")
            .into_iter()
            .find(|r| str_eq(&prop(r, "id"), id)))
    }
    fn experiment_name(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        self.calls.push(format!("experiment_name:{id}"));
        Ok(table(&self.tables, "experiments")
            .into_iter()
            .find(|r| str_eq(&prop(r, "id"), id))
            .map(|r| JsVal::object_pairs([("experiment_name", prop(&r, "experiment_name"))])))
    }
    fn token_create_earliest(&mut self, token: &str) -> Result<Option<JsVal>, String> {
        self.calls.push(format!("token_create:{token}"));
        let mut rows: Vec<JsVal> = table(&self.tables, "wss_events")
            .into_iter()
            .filter(|r| {
                str_eq(&prop(r, "kind"), "token_create")
                    && str_eq(&prop(r, "token_address"), token)
            })
            .collect();
        rows.sort_by(|a, b| {
            prop(a, "block_time")
                .js_to_string()
                .cmp(&prop(b, "block_time").js_to_string())
        });
        Ok(rows.into_iter().next().map(|r| {
            JsVal::object_pairs([("block_time", prop(&r, "block_time"))])
        }))
    }
    fn strategy_library_get(
        &mut self,
        key: &str,
        by_id: bool,
    ) -> Result<Option<JsVal>, String> {
        self.calls.push(format!("lib:{key}:{by_id}"));
        let field = if by_id { "id" } else { "name" };
        Ok(table(&self.tables, "strategy_library")
            .into_iter()
            .find(|r| str_eq(&prop(r, field), key)))
    }
    fn experiment_status(&mut self, id: &str) -> Result<JsVal, String> {
        self.calls.push(format!("status:{id}"));
        {
            let mut seq = self.status_seq.borrow_mut();
            if let Some(list) = seq.get_mut(id) {
                if !list.is_empty() {
                    return Ok(JsVal::str(list.remove(0)));
                }
            }
        }
        Ok(table(&self.tables, "experiments")
            .into_iter()
            .find(|r| str_eq(&prop(r, "id"), id))
            .map(|r| prop(&r, "status"))
            .unwrap_or(JsVal::Undefined))
    }
    fn create_experiment(&mut self, cfg: &JsVal) -> Result<JsVal, String> {
        self.calls.push("create".to_string());
        *self.created.borrow_mut() = Some(cfg.clone());
        Ok(JsVal::object_pairs([("id", JsVal::str("new-exp-12345678"))]))
    }
    fn report_signals(
        &mut self,
        exp_id: &str,
        token: Option<&str>,
    ) -> Result<Vec<JsVal>, String> {
        self.calls.push(format!("signals:{exp_id}"));
        let mut rows: Vec<JsVal> = table(&self.tables, "strategy_signals")
            .into_iter()
            .filter(|r| {
                str_eq(&prop(r, "experiment_id"), exp_id)
                    && str_eq(&prop(r, "signal_type"), "BUY")
                    && token
                        .map(|t| str_eq(&prop(r, "token_address"), t))
                        .unwrap_or(true)
            })
            .collect();
        rows.sort_by(|a, b| {
            prop(a, "created_at")
                .js_to_string()
                .cmp(&prop(b, "created_at").js_to_string())
        });
        rows.truncate(500);
        Ok(rows)
    }
    fn report_trades(
        &mut self,
        exp_id: &str,
        token: Option<&str>,
    ) -> Result<Vec<JsVal>, String> {
        self.calls.push(format!("trades:{exp_id}"));
        let mut rows: Vec<JsVal> = table(&self.tables, "trades")
            .into_iter()
            .filter(|r| {
                str_eq(&prop(r, "experiment_id"), exp_id)
                    && token
                        .map(|t| str_eq(&prop(r, "token_address"), t))
                        .unwrap_or(true)
            })
            .collect();
        rows.truncate(2000);
        Ok(rows)
    }
}

struct FakeSpawner {
    pid: u32,
    write_stub: bool,
    calls: Vec<String>,
}
impl EngineSpawner for FakeSpawner {
    fn spawn(
        &mut self,
        run_id: &str,
        _cwd: &Path,
        log_file: &Path,
        now_iso: &str,
    ) -> Result<u32, String> {
        self.calls.push(run_id.to_string());
        if self.write_stub {
            let line = format!("# spawn pid={} at {}\n", self.pid, now_iso);
            fs::write(log_file, line).map_err(|e| e.to_string())?;
        }
        Ok(self.pid)
    }
}

struct FixedOrCellClock(Rc<Cell<f64>>);
impl Clock for FixedOrCellClock {
    fn now_ms(&self) -> f64 {
        self.0.get()
    }
}

#[test]
fn backtest_token_case_cli_js_oracle_parity() {
    let text = fs::read_to_string(tools_dir().join("backtest_token_case.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    let cases = doc["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 15);
    for c in cases {
        let id = c["id"].as_str().unwrap();
        let args: Vec<String> = c["args"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        let gw = FakeBtcGw::from_case(c);
        let root = tmp_dir(id);
        if id == "btc_run_success" {
            fs::create_dir_all(root.join("data")).unwrap();
        }
        let clock_ms = Rc::new(Cell::new(doc["clock"].as_f64().unwrap()));
        let clock: Rc<dyn Clock> = Rc::new(FixedOrCellClock(clock_ms.clone()));
        let mut env = BtcEnv::with_gateway(root.clone(), clock, Box::new(gw));
        env.spawner = Box::new(FakeSpawner {
            pid: 4242,
            write_stub: true,
            calls: Vec::new(),
        });
        env.sleep_ms = Box::new(|_ms| {});
        let code = run_backtest_token_case(&args, &mut env);
        let expect = &c["expect"];
        assert_eq!(
            code,
            expect["exitCode"].as_i64().unwrap() as i32,
            "{id} exit; stderr={:?}",
            env.stderr
        );
        let root_str = root.to_string_lossy().to_string();
        let rust_stdout = env
            .logs
            .iter()
            .map(|l| l.replace(&root_str, "__ROOT__"))
            .collect::<Vec<String>>()
            .join("\n");
        let js_stdout = expect["stdout"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect::<Vec<String>>()
            .join("\n");
        assert_eq!(rust_stdout, js_stdout, "{id} stdout");
        let rust_stderr = env.stderr.join("\n");
        let js_stderr = expect["stderr"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect::<Vec<String>>()
            .join("\n");
        assert_eq!(rust_stderr, js_stderr, "{id} stderr");
        // files
        if let Some(files) = expect["files"].as_object() {
            for (rel, content) in files {
                if rel == "commit-cfg.json" {
                    // captured inside FakeBtcGw — verify through a fresh run below
                    continue;
                }
                let got = fs::read_to_string(root.join(rel)).unwrap_or_default();
                let exp = content.as_str().unwrap().replace("__ROOT__", &root_str);
                assert_eq!(got, exp, "{id} file {rel}");
            }
        }
        fs::remove_dir_all(&root).ok();
    }
}

#[test]
fn backtest_token_case_commit_cfg_matches_js() {
    let text = fs::read_to_string(tools_dir().join("backtest_token_case.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    let c = doc["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == "btc_create_commit")
        .unwrap();
    let args: Vec<String> = c["args"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    let root = tmp_dir("commitcfg");
    let expected = c["expect"]["files"]["commit-cfg.json"].as_str().unwrap();
    let captured = Rc::new(RefCell::new(Option::<JsVal>::None));
    struct CaptureGw {
        inner: FakeBtcGw,
        slot: Rc<RefCell<Option<JsVal>>>,
    }
    impl BtcGateway for CaptureGw {
        fn experiment_row(&mut self, id: &str) -> Result<Option<JsVal>, String> {
            self.inner.experiment_row(id)
        }
        fn experiment_name(&mut self, id: &str) -> Result<Option<JsVal>, String> {
            self.inner.experiment_name(id)
        }
        fn token_create_earliest(&mut self, t: &str) -> Result<Option<JsVal>, String> {
            self.inner.token_create_earliest(t)
        }
        fn strategy_library_get(&mut self, k: &str, b: bool) -> Result<Option<JsVal>, String> {
            self.inner.strategy_library_get(k, b)
        }
        fn experiment_status(&mut self, i: &str) -> Result<JsVal, String> {
            self.inner.experiment_status(i)
        }
        fn create_experiment(&mut self, cfg: &JsVal) -> Result<JsVal, String> {
            *self.slot.borrow_mut() = Some(cfg.clone());
            self.inner.create_experiment(cfg)
        }
        fn report_signals(&mut self, e: &str, t: Option<&str>) -> Result<Vec<JsVal>, String> {
            self.inner.report_signals(e, t)
        }
        fn report_trades(&mut self, e: &str, t: Option<&str>) -> Result<Vec<JsVal>, String> {
            self.inner.report_trades(e, t)
        }
    }
    let mut env2 = BtcEnv::with_gateway(
        root.clone(),
        Rc::new(FixedOrCellClock(Rc::new(Cell::new(
            doc["clock"].as_f64().unwrap(),
        )))),
        Box::new(CaptureGw {
            inner: FakeBtcGw::from_case(c),
            slot: captured.clone(),
        }),
    );
    let code2 = run_backtest_token_case(&args, &mut env2);
    assert_eq!(code2, 0, "{:?}", env2.stderr);
    let cfg = captured.borrow().clone().unwrap();
    assert_eq!(&compact_stringify(&cfg), expected);
    fs::remove_dir_all(&root).ok();
}

#[test]
fn backtest_token_case_run_timeout_with_advancing_clock() {
    let root = tmp_dir("timeout");
    fs::create_dir_all(root.join("data")).unwrap();
    let clock_ms = Rc::new(Cell::new(1767225600000.0));
    let mut real_gw = FakeBtcGw {
        tables: HashMap::new(),
        status_seq: RefCell::new(HashMap::new()),
        created: RefCell::new(None),
        calls: Vec::new(),
    };
    real_gw.tables.insert(
        "experiments".to_string(),
        vec![JsVal::object_pairs([
            ("id", JsVal::str("exp-run")),
            ("status", JsVal::str("running")),
        ])],
    );
    struct ClockRef(Rc<Cell<f64>>);
    impl Clock for ClockRef {
        fn now_ms(&self) -> f64 {
            self.0.get()
        }
    }
    let clock: Rc<dyn Clock> = Rc::new(ClockRef(clock_ms.clone()));
    let mut env = BtcEnv::with_gateway(root.clone(), clock, Box::new(real_gw));
    env.spawner = Box::new(FakeSpawner { pid: 7, write_stub: false, calls: Vec::new() });
    let ms_clone = clock_ms.clone();
    env.sleep_ms = Box::new(move |_| {
        ms_clone.set(ms_clone.get() + 15.0 * 60_000.0);
    });
    let args: Vec<String> = vec![
        "--run".into(),
        "exp-run".into(),
        "--timeout-min".into(),
        "1".into(),
    ];
    let code = run_backtest_token_case(&args, &mut env);
    assert_eq!(code, 0, "{:?}", env.stderr);
    let out = env.logs.join("\n");
    assert!(out.contains("超时（1min）——进程仍在跑，可自行查 status"), "{out}");
    fs::remove_dir_all(&root).ok();
}
