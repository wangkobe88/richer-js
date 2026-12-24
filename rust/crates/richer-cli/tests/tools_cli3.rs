//! M3 analysis-tools CLI tests part 3: mine-ladder parity fixture + exp-types /
//! exp-window / buy-point build-set-signals. Zero DB / zero network.

use std::cell::RefCell;
use std::fs;
use std::path::PathBuf;
use std::rc::Rc;

use richer_analysis::jsutil::{decode_fixture, jval, prop};
use richer_cli::build_token_profiles::{build_profile_row, TokenProfileGateway};
use richer_cli::buy_point::{build_set_signals, BuyPointEnv, BuyPointSignalsGateway};
use richer_cli::exp_tools::{
    run_exp_types, run_exp_window, ExpTypesEnv, ExpTypesGateway, ExpWindowEnv, ExpWindowGateway,
};
use richer_cli::mine_ladder::mine_ladder_points;
use richer_core::compare::{compare_json, CompareOptions};
use richer_core::{Clock, FixedClock};
use richer_strategy::strategy::point_type::{
    effective_point_type_active, resolve_point_type_override,
};
use richer_strategy::JsVal;
use serde_json::{json, Value};

fn jv(tag: &str, v: Value) -> JsVal {
    let holder = richer_analysis::jsutil::decode_fixture(&json!({ tag: v })).unwrap();
    prop(&holder, tag)
}

fn tmp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "richer-tools3-{}-{}-{}",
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

fn fixed_clock() -> Rc<dyn Clock> {
    Rc::new(FixedClock::new(1_767_225_600_000.0))
}

#[test]
fn mine_ladder_js_oracle_parity() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/tools");
    let text = fs::read_to_string(dir.join("mine_ladder.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    let ops = doc.get("ops").and_then(|v| v.as_array()).unwrap();
    assert_eq!(ops.len(), 6);
    let opts = CompareOptions {
        max_diffs: 10,
        ..CompareOptions::default()
    };
    for op in ops {
        let input = decode_fixture(op.get("input").unwrap()).unwrap();
        let expected = op.get("expect").cloned().unwrap_or(Value::Null);
        let rows = prop(&input, "rowsAsc");
        let meta = prop(&input, "meta");
        let legs = prop(&input, "legs");
        let got: Value = match mine_ladder_points(&rows, &meta, &legs, None) {
            Ok(v) => jval(&v),
            Err(e) => json!({"$jsThrow": {"name": "Error", "message": e}}),
        };
        let diffs = compare_json(&expected, &got, &opts);
        if !diffs.is_empty() {
            panic!(
                "{} diffs: {:?}",
                op.get("expectId").and_then(|v| v.as_str()).unwrap_or(""),
                diffs
                    .iter()
                    .map(|d| format!("{} {} js={:?} rust={:?}", d.path, d.reason, d.js, d.rust))
                    .collect::<Vec<_>>()
            );
        }
    }
}

// ───────────────────────── exp-types ─────────────────────────

struct FakeExpTypesGw(Option<JsVal>);
impl ExpTypesGateway for FakeExpTypesGw {
    fn experiment_row(&mut self, _id: &str) -> Result<Option<JsVal>, String> {
        Ok(self.0.clone())
    }
}

fn registry_active_ids() -> Vec<String> {
    let eff = effective_point_type_active(None);
    let mut got: Vec<String> = eff
        .entries()
        .iter()
        .filter(|(k, _)| {
            richer_strategy::strategy::point_type::active_lookup(&eff, k) == Some(true)
        })
        .map(|(k, _)| k.clone())
        .collect();
    got.sort();
    got
}

#[test]
fn exp_types_paths() {
    let exp_row = jv("x", json!({"id": "exp-1", "experiment_name": "E1", "config": {}}));
    let want = registry_active_ids();
    let csv = want.join(",");
    let run = |argv: Vec<String>, row: Option<JsVal>| -> (i32, Vec<String>, Vec<String>) {
        let mut env = ExpTypesEnv {
            gateway: Box::new(FakeExpTypesGw(row)),
            logs: Vec::new(),
            stderr: Vec::new(),
        };
        let code = run_exp_types(&argv, &mut env);
        (code, env.logs, env.stderr)
    };
    // usage
    let (c, _, e) = run(vec![], None);
    assert_eq!(c, 2);
    assert!(e[0].starts_with("用法：tmp-noconv-exptypes.cjs"));
    // duplicate want
    let (c, _, e) = run(vec!["exp-1".into(), "normal,normal".into()], Some(exp_row.clone()));
    assert_eq!(c, 2);
    assert_eq!(e[0], "期望清单有重复");
    // missing experiment
    let (c, _, e) = run(vec!["exp-x".into(), "normal".into()], None);
    assert_eq!(c, 4);
    assert_eq!(e[0], "EXP_MISSING null");
    // matching
    let (c, logs, _) = run(vec!["exp-1".into(), csv.clone()], Some(exp_row.clone()));
    assert_eq!(c, 0);
    assert!(logs[0].starts_with("EXP_POINTTYPES id=exp-1 name=E1 source=registry PT=PT"));
    assert!(logs[1].ends_with(" ✓"));
    // mismatch
    let mut want2 = want.clone();
    want2.pop();
    let (c, logs, _) = run(vec!["exp-1".into(), want2.join(",")], Some(exp_row.clone()));
    assert_eq!(c, 8);
    assert!(logs[1].contains("｜期望="));
    // override source
    let cfg_pt = json!({"pointTypes": {"active": {"normal": true}}});
    let ov_row = jv("x", json!({"id": "exp-2", "experiment_name": "E2", "config": cfg_pt}));
    let cfg_v = prop(&ov_row, "config");
    let pt_v = prop(&cfg_v, "pointTypes");
    let ov = resolve_point_type_override(&pt_v).unwrap();
    let eff = effective_point_type_active(ov.as_ref());
    let mut got: Vec<String> = eff
        .entries()
        .iter()
        .filter(|(k, _)| richer_strategy::strategy::point_type::active_lookup(&eff, k) == Some(true))
        .map(|(k, _)| k.clone())
        .collect();
    got.sort();
    let (c, logs, _) = run(vec!["exp-2".into(), got.join(",")], Some(ov_row));
    assert_eq!(c, 0);
    assert!(logs[0].contains("source=override"));
}

// ───────────────────────── exp-window ─────────────────────────

struct FakeExpWindowGw {
    row: Option<JsVal>,
    sig_count: f64,
    trd_count: f64,
    update_ok: bool,
    corrupt_readback: bool,
    last_patch: Rc<RefCell<Option<JsVal>>>,
}

impl ExpWindowGateway for FakeExpWindowGw {
    fn experiment_row(&mut self, _id: &str) -> Result<Option<JsVal>, String> {
        Ok(self.row.clone())
    }
    fn count_signals(&mut self, _id: &str) -> Result<f64, String> {
        Ok(self.sig_count)
    }
    fn count_trades(&mut self, _id: &str) -> Result<f64, String> {
        Ok(self.trd_count)
    }
    fn update_experiment(&mut self, _id: &str, patch: &JsVal) -> Result<Vec<JsVal>, String> {
        *self.last_patch.borrow_mut() = Some(patch.clone());
        if !self.update_ok {
            return Err("db boom".to_string());
        }
        // Build readback row: merge patch into row.
        let mut row = self.row.clone().unwrap_or_else(JsVal::object);
        for (k, v) in patch.own_entries() {
            richer_analysis::jsutil::obj_set(&mut row, &k, v);
        }
        if self.corrupt_readback {
            let cfg = prop(&row, "config");
            let mut bt = prop(&cfg, "backtest");
            richer_analysis::jsutil::obj_set(&mut bt, "startTime", JsVal::str("WRONG"));
            let mut cfg2 = cfg.clone();
            richer_analysis::jsutil::obj_set(&mut cfg2, "backtest", bt);
            richer_analysis::jsutil::obj_set(&mut row, "config", cfg2);
        }
        Ok(vec![row])
    }
}

fn base_exp_row() -> JsVal {
    jv(
        "x",
        json!({
            "id": "exp-1", "experiment_name": "old", "experiment_description": "olddesc",
            "status": "stopped", "trading_mode": "backtest",
            "config": {
                "name": "old", "description": "olddesc", "strategyId": "pack-1",
                "pointTypes": {"active": {"normal": true}},
                "backtest": {"startTime": "a", "endTime": "b", "signalGateReal": true, "initialBalance": 100}
            }
        }),
    )
}

fn run_win(argv: Vec<String>, gw: FakeExpWindowGw) -> (i32, Vec<String>, Vec<String>) {
    let mut env = ExpWindowEnv {
        gateway: Box::new(gw),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = run_exp_window(&argv, &mut env);
    (code, env.logs, env.stderr)
}

fn win_gw() -> FakeExpWindowGw {
    FakeExpWindowGw {
        row: Some(base_exp_row()),
        sig_count: 0.0,
        trd_count: 0.0,
        update_ok: true,
        corrupt_readback: false,
        last_patch: Rc::new(RefCell::new(None)),
    }
}

#[test]
fn exp_window_success_and_assertions() {
    let gw = win_gw();
    let patch_cell = gw.last_patch.clone();
    let (c, logs, stderr) = run_win(
        vec![
            "exp-1".into(),
            "2026-12-05T03:19:14Z".into(),
            "2026-12-07T00:00:00Z".into(),
            "newName".into(),
            "newDesc".into(),
        ],
        gw,
    );
    assert_eq!(c, 0, "stderr={:?}", stderr);
    let line = &logs[0];
    assert!(line.starts_with("SET_WINDOW_OK exp-1｜newName｜2026-12-05T03:19:14Z ~ 2026-12-07T00:00:00Z｜44.68 小时｜signalGateReal=true｜initialBalance=100｜点位类型覆盖段="), "line={}", line);
    assert!(line.ends_with("｜包=pack-1"));
    // last patch shape: config.name/description/backtest updated; experiment_description updated
    let patch = patch_cell.borrow().clone().unwrap();
    assert_eq!(prop(&patch, "experiment_name").js_to_string(), "newName");
    assert_eq!(prop(&patch, "experiment_description").js_to_string(), "newDesc");
    let cfg = prop(&patch, "config");
    assert_eq!(prop(&cfg, "name").js_to_string(), "newName");
    assert_eq!(prop(&cfg, "description").js_to_string(), "newDesc");
    let bt = prop(&cfg, "backtest");
    assert_eq!(prop(&bt, "startTime").js_to_string(), "2026-12-05T03:19:14Z");
    assert_eq!(prop(&bt, "endTime").js_to_string(), "2026-12-07T00:00:00Z");

    // usage
    let (c, _, e) = run_win(vec![], win_gw());
    assert_eq!(c, 9);
    assert!(e[0].starts_with("ABORT 用法："));
    // invalid times
    let (c, _, e) = run_win(
        vec!["exp-1".into(), "bad".into(), "2026-12-07T00:00:00Z".into(), "n".into()],
        win_gw(),
    );
    assert_eq!(c, 9);
    assert_eq!(e[0], "ABORT 起止时刻非法");
    // e <= s
    let (c, _, _) = run_win(
        vec!["exp-1".into(), "2026-12-07T00:00:00Z".into(), "2026-12-07T00:00:00Z".into(), "n".into()],
        win_gw(),
    );
    assert_eq!(c, 9);
    // not backtest
    let mut gw = win_gw();
    gw.row = Some(jv("x", json!({"trading_mode": "virtual", "status": "stopped", "config": {}})));
    let (c, _, e) = run_win(vec!["e".into(), "2026-12-05T00:00:00Z".into(), "2026-12-06T00:00:00Z".into(), "n".into()], gw);
    assert_eq!(c, 9);
    assert_eq!(e[0], "ABORT 不是回测实验：virtual");
    // not stopped
    let mut gw = win_gw();
    gw.row = Some(jv("x", json!({"trading_mode": "backtest", "status": "running", "config": {}})));
    let (c, _, e) = run_win(vec!["e".into(), "2026-12-05T00:00:00Z".into(), "2026-12-06T00:00:00Z".into(), "n".into()], gw);
    assert_eq!(c, 9);
    assert_eq!(e[0], "ABORT 状态不是 stopped：running");
    // source experiment channel
    let mut gw = win_gw();
    gw.row = Some(jv("x", json!({"trading_mode": "backtest", "status": "stopped", "config": {"backtest": {"sourceExperimentId": "src"}}})));
    let (c, _, e) = run_win(vec!["e".into(), "2026-12-05T00:00:00Z".into(), "2026-12-06T00:00:00Z".into(), "n".into()], gw);
    assert_eq!(c, 9);
    assert_eq!(e[0], "ABORT 不是时间窗通道（带源实验 / 集合 id）");
    // nonzero counts
    let mut gw = win_gw();
    gw.sig_count = 2.0;
    gw.trd_count = 1.0;
    let (c, _, e) = run_win(vec!["e".into(), "2026-12-05T00:00:00Z".into(), "2026-12-06T00:00:00Z".into(), "n".into()], gw);
    assert_eq!(c, 9);
    assert_eq!(e[0], "ABORT 名下已有数据（信号 2 / 成交 1）——只能改从未跑过的克隆行");
    // update failure
    let mut gw = win_gw();
    gw.update_ok = false;
    let (c, _, e) = run_win(vec!["e".into(), "2026-12-05T00:00:00Z".into(), "2026-12-06T00:00:00Z".into(), "n".into()], gw);
    assert_eq!(c, 9);
    assert_eq!(e[0], "ABORT 写库失败：db boom");
    // readback mismatch
    let mut gw = win_gw();
    gw.corrupt_readback = true;
    let (c, _, e) = run_win(vec!["e".into(), "2026-12-05T00:00:00Z".into(), "2026-12-06T00:00:00Z".into(), "n".into()], gw);
    assert_eq!(c, 9);
    assert!(e[0].starts_with("ABORT 回读不符："));
}

// ───────────────────────── build-set-signals ─────────────────────────

struct FakeBpGw {
    count: f64,
    pages: Vec<Vec<JsVal>>,
    fail_count: Option<String>,
    calls: Rc<RefCell<Vec<String>>>,
}

impl BuyPointSignalsGateway for FakeBpGw {
    fn count_buy_signals(&mut self, exp: &str) -> Result<f64, String> {
        self.calls.borrow_mut().push(format!("count:{}", exp));
        if let Some(e) = &self.fail_count {
            return Err(e.clone());
        }
        Ok(self.count)
    }
    fn buy_signals_page(&mut self, exp: &str, offset: usize, limit: usize) -> Result<Vec<JsVal>, String> {
        self.calls.borrow_mut().push(format!("page:{}:{}:{}", exp, offset, limit));
        let idx = offset / limit;
        Ok(self.pages.get(idx).cloned().unwrap_or_default())
    }
}

fn setup_bp_set(root: &PathBuf, set: &str, token: &str, rows: Value) {
    let sets = root.join("scripts/buy-point/sets");
    fs::create_dir_all(sets.join(format!("{}-ticks", set))).unwrap();
    fs::write(
        sets.join(format!("{}.json", set)),
        json!({
            "setName": set,
            "tokens": {},
            "points": [
                {"pointId": "BP-S001", "experimentId": "exp-12345678", "tokenAddress": token},
                {"pointId": "BP-S002", "experimentId": "", "tokenAddress": token.to_uppercase()}
            ]
        })
        .to_string(),
    )
    .unwrap();
    fs::write(
        sets.join(format!("{}-ticks", set)).join(format!("{}.json", token)),
        json!({"rows": rows}).to_string(),
    )
    .unwrap();
}

#[test]
fn buy_point_build_set_signals_marks() {
    let root = tmp_dir("bp-sig");
    let tok = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let rows = json!([
        {"block_time": "2026-01-01T00:00:00.000Z", "price_bnb": 1.0, "price_outlier": false},
        {"block_time": "2026-01-01T00:00:01.000Z", "price_bnb": 2.0, "price_outlier": false},
        {"block_time": "2026-01-01T00:00:02.000Z", "price_bnb": 1.5, "price_outlier": false},
        {"block_time": "2026-01-01T00:00:03.000Z", "price_bnb": 3.0, "price_outlier": true},
        {"block_time": "2026-01-01T00:00:04.000Z", "price_bnb": 2.5, "price_outlier": false},
        {"block_time": "2026-01-01T00:02:00.000Z", "price_bnb": 4.0, "price_outlier": false},
    ]);
    setup_bp_set(&root, "myset", tok, rows);
    let sig1 = jv("x", json!({
        "id": 1, "created_at": "2026-01-01T00:00:01.000Z", "token_address": tok,
        "metadata": {"signalGate": {"legId": "buy_3_20", "triggerNo": 2, "reason": "sg-reason"},
                     "execution_status": "executed", "execution_reason": null}
    }));
    let sig2 = jv("x", json!({
        "id": 2, "created_at": "2026-01-01T00:00:02.000Z", "token_address": tok.to_uppercase(),
        "metadata": {"execution_status": "blocked", "execution_reason": "ex-reason"}
    }));
    let sig3 = jv("x", json!({"id": 3, "created_at": "2026-01-01T00:00:00.000Z", "token_address": tok, "metadata": {}}));
    let calls = Rc::new(RefCell::new(Vec::new()));
    let gw = FakeBpGw {
        count: 3.0,
        pages: vec![vec![sig1, sig2, sig3]],
        fail_count: None,
        calls: calls.clone(),
    };
    let mut env = BuyPointEnv {
        root: root.clone(),
        clock: fixed_clock(),
        gateway: Box::new(gw),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = build_set_signals(&["--set".into(), "myset".into()], &mut env);
    assert_eq!(code, 0, "stderr={:?}", env.stderr);
    assert_eq!(env.logs[0], "set: myset | points: 2 | tokens: 1 | exps: exp-12345678");
    assert_eq!(env.logs[1], "exp exp-1234 BUY 信号行: 3 / 3");
    assert!(env.logs[2].starts_with("输出: "));
    assert!(env.logs[2].ends_with("| tokens 带标记: 1 | 信号标记总数: 3"));
    assert_eq!(calls.borrow()[0], "count:exp-12345678");
    let out_text = fs::read_to_string(root.join("scripts/buy-point/sets/myset-signals.json")).unwrap();
    let out = richer_cli::tools_json::parse_ordered(&out_text).unwrap();
    assert_eq!(prop(&out, "setName").js_to_string(), "myset");
    assert_eq!(prop(&out, "generatedBy").js_to_string(), "build-set-signals.cjs");
    let marks = prop(&out, "marks");
    let arr = prop(&marks, tok);
    assert_eq!(arr.as_array().map(|a| a.len()), Some(3));
    let m0 = prop(&prop(&arr, "0"), "dummy");
    let _ = m0;
    // order = created_at asc: sig3 (00:00:00), sig1 (00:00:01), sig2 (00:00:02)
    let list = match &arr {
        JsVal::Array(a) => a.clone(),
        _ => panic!(),
    };
    let first = list[1].clone();
    assert_eq!(prop(&first, "legId").js_to_string(), "buy_3_20");
    assert_eq!(prop(&first, "leg").js_to_string(), "t20");
    assert_eq!(prop(&first, "triggerNo").js_to_string(), "2");
    assert_eq!(prop(&first, "tickNo").js_to_string(), "2");
    assert_eq!(prop(&first, "totalTicks").js_to_string(), "6");
    assert_eq!(prop(&first, "priceBnb").js_to_string(), "2");
    assert_eq!(prop(&first, "vsFirstPct").js_to_string(), "100");
    assert_eq!(prop(&first, "exec").js_to_string(), "executed");
    assert_eq!(prop(&first, "reason").js_to_string(), "sg-reason");
    let fwd = prop(&first, "fwd");
    // +60s: rows after idx=1: idx2 (1.5), idx3 outlier skipped, idx4 (2.5), idx5 (4.0 at 120s > 61s → skipped)
    let f60 = prop(&fwd, "60");
    assert_eq!(prop(&f60, "mx").js_to_string(), "25"); // (2.5/2-1)*100=25
    assert_eq!(prop(&f60, "last").js_to_string(), "25");
    // +300s includes 4.0 at 120s → (4/2-1)*100=100
    let f300 = prop(&fwd, "300");
    assert_eq!(prop(&f300, "mx").js_to_string(), "100");
    assert_eq!(prop(&f300, "last").js_to_string(), "100");
    let f900 = prop(&fwd, "900");
    assert_eq!(prop(&f900, "mx").js_to_string(), "100");
    let second = list[2].clone();
    assert!(matches!(prop(&second, "legId"), JsVal::Null));
    assert!(matches!(prop(&second, "leg"), JsVal::Null));
    assert_eq!(prop(&second, "reason").js_to_string(), "ex-reason");
    let third = list[0].clone();
    assert_eq!(prop(&third, "tickNo").js_to_string(), "1");
    assert_eq!(prop(&third, "reason"), JsVal::Null);

    // LIMIT exceeded → exit 1
    let mut env2 = BuyPointEnv {
        root: root.clone(),
        clock: fixed_clock(),
        gateway: Box::new(FakeBpGw { count: 4001.0, pages: vec![], fail_count: None, calls: Rc::new(RefCell::new(Vec::new())) }),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let c2 = build_set_signals(&["--set".into(), "myset".into()], &mut env2);
    assert_eq!(c2, 1);
    assert!(env2.stderr[0].contains("信号行 4001 > 上限 4000"));

    // count error → fail-loud message exit 1
    let mut env3 = BuyPointEnv {
        root: root.clone(),
        clock: fixed_clock(),
        gateway: Box::new(FakeBpGw { count: 0.0, pages: vec![], fail_count: Some("boom".into()), calls: Rc::new(RefCell::new(Vec::new())) }),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let c3 = build_set_signals(&["--set".into(), "myset".into()], &mut env3);
    assert_eq!(c3, 1);
    assert_eq!(env3.stderr[0], "strategy_signals 计数失败: boom");

    // missing --set → usage exit 1
    let mut env4 = BuyPointEnv {
        root,
        clock: fixed_clock(),
        gateway: Box::new(FakeBpGw { count: 0.0, pages: vec![], fail_count: None, calls: Rc::new(RefCell::new(Vec::new())) }),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    assert_eq!(build_set_signals(&[], &mut env4), 1);
    assert!(env4.stderr[0].starts_with("用法: node scripts/buy-point/build-set-signals.cjs"));
}

#[test]
fn buy_point_build_set_signals_corrupt_ticks_fail_loud() {
    let root = tmp_dir("bp-sig-bad");
    let tok = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let sets = root.join("scripts/buy-point/sets");
    fs::create_dir_all(sets.join("badset-ticks")).unwrap();
    fs::write(
        sets.join("badset.json"),
        json!({"setName":"badset","points":[{"pointId":"BP-S001","experimentId":"exp-1","tokenAddress":tok}]}).to_string(),
    )
    .unwrap();
    fs::write(sets.join("badset-ticks").join(format!("{}.json", tok)), "{not json").unwrap();
    let sig = jv("x", json!({"id": 1, "created_at": "2026-01-01T00:00:00Z", "token_address": tok, "metadata": {}}));
    let gw = FakeBpGw {
        count: 1.0,
        pages: vec![vec![sig]],
        fail_count: None,
        calls: Rc::new(RefCell::new(Vec::new())),
    };
    let mut env = BuyPointEnv {
        root: root.clone(),
        clock: fixed_clock(),
        gateway: Box::new(gw),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = build_set_signals(&["--set".into(), "badset".into()], &mut env);
    assert_eq!(code, 1, "corrupt ticks JSON must fail-loud (N4); logs={:?} stderr={:?}", env.logs, env.stderr);
    assert!(!env.stderr.is_empty());
    assert!(!env.stderr[0].is_empty());
    assert!(!env.stderr[0].starts_with("warn:"));
    assert!(!env.logs.iter().any(|l| l.contains("warn: ticks 文件缺")));
}

#[test]
fn btp_error_paths_align_js() {
    struct ErrExpGw;
    impl TokenProfileGateway for ErrExpGw {
        fn experiment_row(&mut self, _id: &str) -> Result<Option<JsVal>, String> {
            Err("pg boom".into())
        }
        fn experiment_tokens_page(&mut self, _e: &str, _o: usize, _l: usize) -> Result<Vec<JsVal>, String> { Ok(vec![]) }
        fn latest_tick(&mut self) -> Result<Option<JsVal>, String> { Ok(None) }
        fn token_create_page(&mut self, _f: &str, _t: &str, _c: Option<&(String, String)>, _l: usize) -> Result<Vec<JsVal>, String> { Ok(vec![]) }
        fn ticks_page(&mut self, _b: &[String], _o: usize, _l: usize) -> Result<Vec<JsVal>, String> { Ok(vec![]) }
        fn upsert_token_profiles(&mut self, _b: &[JsVal]) -> Result<(), String> { Ok(()) }
    }
    let mut env = richer_cli::build_token_profiles::BuildEnv {
        clock: fixed_clock(),
        gateway: Box::new(ErrExpGw),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    // experiment query error → direct `实验不存在: <msg>` (no FATAL prefix), exit 1
    let code = richer_cli::build_token_profiles::run_with_opts(
        &["--experiment".into(), "exp-x".into()], Some(2000), &mut env,
    );
    assert_eq!(code, 1);
    assert_eq!(env.stderr[0], "实验不存在: pg boom");
    assert!(!env.stderr[0].starts_with("FATAL"));

    // experiment row missing → `实验不存在: null`
    struct NoneExpGw;
    impl TokenProfileGateway for NoneExpGw {
        fn experiment_row(&mut self, _id: &str) -> Result<Option<JsVal>, String> { Ok(None) }
        fn experiment_tokens_page(&mut self, _e: &str, _o: usize, _l: usize) -> Result<Vec<JsVal>, String> { Ok(vec![]) }
        fn latest_tick(&mut self) -> Result<Option<JsVal>, String> { Ok(None) }
        fn token_create_page(&mut self, _f: &str, _t: &str, _c: Option<&(String, String)>, _l: usize) -> Result<Vec<JsVal>, String> { Ok(vec![]) }
        fn ticks_page(&mut self, _b: &[String], _o: usize, _l: usize) -> Result<Vec<JsVal>, String> { Ok(vec![]) }
        fn upsert_token_profiles(&mut self, _b: &[JsVal]) -> Result<(), String> { Ok(()) }
    }
    let mut env2 = richer_cli::build_token_profiles::BuildEnv {
        clock: fixed_clock(),
        gateway: Box::new(NoneExpGw),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let c2 = richer_cli::build_token_profiles::run_with_opts(
        &["--experiment".into(), "exp-x".into()], Some(2000), &mut env2,
    );
    assert_eq!(c2, 1);
    assert_eq!(env2.stderr[0], "实验不存在: null");

    // latest_tick missing → FATAL `wss_price_ticks 最新行查询失败: null`
    let mut env3 = richer_cli::build_token_profiles::BuildEnv {
        clock: fixed_clock(),
        gateway: Box::new(NoneExpGw),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let c3 = richer_cli::build_token_profiles::run_with_opts(
        &["--days".into(), "1".into()], Some(2000), &mut env3,
    );
    assert_eq!(c3, 1);
    assert_eq!(env3.stderr[0], "FATAL wss_price_ticks 最新行查询失败: null");
}

#[test]
fn btp_profile_row_tick_time_truthy_zero() {
    // JS `r.firstTickTime ? new Date(...).toISOString() : null` → 0 is falsy → null.
    let r = jv("x", json!({
        "category": "normal", "maxMarketCap": 100, "maxChangePercent": 1.0,
        "finalChangePercent": 2.0, "classInfo": null, "reason": null,
        "flashCrashPeriod": null, "blockDump": null, "violentCrashBlocks": [],
        "firstTickTime": 0, "lastTickTime": 1767225600000.0
    }));
    let row = build_profile_row("0xabc", &r, &JsVal::Null, "2026-01-01T00:00:00.000Z");
    let prof = prop(&row, "profile");
    assert!(matches!(prop(&prof, "first_tick_time"), JsVal::Null));
    assert_eq!(
        prop(&prof, "last_tick_time").js_to_string(),
        "2026-01-01T00:00:00.000Z"
    );
    // category_visible_at uses `visMs != null` (0 is NOT nullish → epoch ISO)
    let row2 = build_profile_row("0xabc", &r, &JsVal::Number(0.0), "2026-01-01T00:00:00.000Z");
    assert_eq!(
        prop(&row2, "category_visible_at").js_to_string(),
        "1970-01-01T00:00:00.000Z"
    );
}
