//! M3 analysis-tools: buy-point build-set.mjs JS-oracle parity (fake PostgREST
//! gateway emulating the sandbox's query semantics) + build-set safety/shape
//! tests (chunk sizes, pagination quirk, fail-loud ladder definition
//! DIV-M3-TOOLS-001, gateway errors). Zero DB / network.

use std::cell::RefCell;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use richer_analysis::jsutil::{decode_fixture, prop};
use richer_analysis::v8_sort::v8_sort_by;
use richer_cli::buy_point_build_set::{build_set, BuildSetEnv, BuildSetGateway};
use richer_core::{Clock, FixedClock};
use richer_strategy::JsVal;
use serde_json::Value;

fn tools_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/tools")
}

fn tmp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "richer-tools6-{}-{}-{}",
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

fn is_nullish(v: &JsVal) -> bool {
    matches!(v, JsVal::Null | JsVal::Undefined)
}

fn cmp_vals(a: &JsVal, b: &JsVal) -> std::cmp::Ordering {
    if let (JsVal::Number(x), JsVal::Number(y)) = (a, b) {
        return x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal);
    }
    let sa = a.js_to_string();
    let sb = b.js_to_string();
    sa.encode_utf16().cmp(sb.encode_utf16())
}

#[derive(Clone)]
enum Filter {
    Eq(String, JsVal),
    In(String, Vec<JsVal>),
    Gt(String, JsVal),
    Gte(String, JsVal),
    Lte(String, JsVal),
}

fn passes(row: &JsVal, f: &Filter) -> bool {
    match f {
        Filter::Eq(col, val) => prop(row, col).js_strict_eq(val),
        Filter::In(col, arr) => arr.iter().any(|x| prop(row, col).js_strict_eq(x)),
        Filter::Gt(col, val) => {
            let v = prop(row, col);
            !is_nullish(&v) && cmp_vals(&v, val) == std::cmp::Ordering::Greater
        }
        Filter::Gte(col, val) => {
            let v = prop(row, col);
            !is_nullish(&v) && cmp_vals(&v, val) != std::cmp::Ordering::Less
        }
        Filter::Lte(col, val) => {
            let v = prop(row, col);
            !is_nullish(&v) && cmp_vals(&v, val) != std::cmp::Ordering::Greater
        }
    }
}

struct FakeBsGw {
    tables: HashMap<String, Vec<JsVal>>,
    schema: HashMap<String, Vec<String>>,
    calls: Rc<RefCell<Vec<String>>>,
    fail_on: HashMap<String, String>,
}

impl FakeBsGw {
    fn from_json(tables: &Value, schema: &Value) -> Self {
        let mut tmap = HashMap::new();
        if let Some(obj) = tables.as_object() {
            for (k, rows) in obj {
                let arr = rows.as_array().cloned().unwrap_or_default();
                let decoded: Vec<JsVal> = arr
                    .iter()
                    .map(|r| decode_fixture(r).unwrap_or(JsVal::Null))
                    .collect();
                tmap.insert(k.clone(), decoded);
            }
        }
        let mut smap = HashMap::new();
        if let Some(obj) = schema.as_object() {
            for (k, cols) in obj {
                let arr = cols
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter_map(|c| c.as_str().map(|s| s.to_string()))
                            .collect()
                    })
                    .unwrap_or_default();
                smap.insert(k.clone(), arr);
            }
        }
        Self {
            tables: tmap,
            schema: smap,
            calls: Rc::new(RefCell::new(Vec::new())),
            fail_on: HashMap::new(),
        }
    }

    fn query(
        &self,
        table: &str,
        filters: &[Filter],
        orders: &[(String, bool)],
        range: Option<(usize, usize)>,
        limit: Option<usize>,
        select: &str,
    ) -> Result<Vec<JsVal>, String> {
        if let Some(msg) = self.fail_on.get(table) {
            return Err(msg.clone());
        }
        let mut rows: Vec<JsVal> = self.tables.get(table).cloned().unwrap_or_default();
        rows.retain(|r| filters.iter().all(|f| passes(r, f)));
        if !orders.is_empty() {
            let ords = orders.to_vec();
            v8_sort_by(&mut rows, |a, b| {
                for (col, asc) in &ords {
                    let c = cmp_vals(&prop(a, col), &prop(b, col));
                    if c != std::cmp::Ordering::Equal {
                        return if *asc { c } else { c.reverse() };
                    }
                }
                std::cmp::Ordering::Equal
            });
        }
        if let Some((from, to)) = range {
            if from >= rows.len() {
                rows.clear();
            } else {
                let end = std::cmp::min(to + 1, rows.len());
                rows = rows[from..end].to_vec();
            }
        } else if let Some(n) = limit {
            rows.truncate(n);
        }
        let cols: Vec<String> = if select.trim() == "*" || select.is_empty() {
            Vec::new()
        } else {
            select.split(',').map(|s| s.trim().to_string()).collect()
        };
        if cols.is_empty() {
            return Ok(rows);
        }
        if let Some(sch) = self.schema.get(table) {
            for c in &cols {
                if !sch.contains(c) {
                    return Err(format!("column {}.{} does not exist", table, c));
                }
            }
        }
        let mut out = Vec::with_capacity(rows.len());
        for r in rows {
            let mut entries: Vec<(String, JsVal)> = Vec::new();
            for c in &cols {
                let mut v = prop(&r, c);
                if matches!(v, JsVal::Undefined) {
                    v = JsVal::Null;
                }
                entries.push((c.clone(), v));
            }
            out.push(JsVal::object_from(entries));
        }
        Ok(out)
    }
}

const TICK_COLS_BS: &str = "id,block_time,block_number,log_index,tx_hash,trade_type,bnb_amount,token_amount,price_bnb,price_outlier,trader_address,sender_address,quote_token,token_address";

impl BuildSetGateway for FakeBsGw {
    fn experiments_by_ids(&mut self, ids: &[String]) -> Result<Vec<JsVal>, String> {
        self.calls.borrow_mut().push(format!("experiments_by_ids:{}", ids.len()));
        self.query(
            "experiments",
            &[Filter::In(
                "id".into(),
                ids.iter().map(|s| JsVal::String(s.clone())).collect(),
            )],
            &[],
            None,
            None,
            "id,experiment_name,created_at",
        )
    }
    fn latest_live_experiments(&mut self, limit: usize) -> Result<Vec<JsVal>, String> {
        self.calls.borrow_mut().push(format!("latest_live:{}", limit));
        self.query(
            "experiments",
            &[Filter::Eq("trading_mode".into(), JsVal::str("live"))],
            &[("created_at".into(), false)],
            None,
            Some(limit),
            "id,experiment_name,created_at",
        )
    }
    fn signals_page(
        &mut self,
        exp_id: &str,
        from: usize,
        to: usize,
    ) -> Result<Vec<JsVal>, String> {
        self.calls
            .borrow_mut()
            .push(format!("signals_page:{}:{}:{}", exp_id, from, to));
        self.query(
            "strategy_signals",
            &[
                Filter::Eq("experiment_id".into(), JsVal::str(exp_id)),
                Filter::Eq("signal_type".into(), JsVal::str("BUY")),
            ],
            &[("created_at".into(), true), ("id".into(), true)],
            Some((from, to)),
            None,
            "id,token_address,token_symbol,created_at,metadata",
        )
    }
    fn trades_page(&mut self, exp_id: &str, from: usize, to: usize) -> Result<Vec<JsVal>, String> {
        self.calls
            .borrow_mut()
            .push(format!("trades_page:{}:{}:{}", exp_id, from, to));
        self.query(
            "trades",
            &[
                Filter::Eq("experiment_id".into(), JsVal::str(exp_id)),
                Filter::Eq("trade_direction".into(), JsVal::str("buy")),
                Filter::Eq("success".into(), JsVal::Bool(true)),
            ],
            &[("created_at".into(), true), ("id".into(), true)],
            Some((from, to)),
            None,
            "id,token_address,input_currency,input_amount,output_amount,executed_at,created_at,signal_id",
        )
    }
    fn signal_meta_by_ids(&mut self, ids: &[JsVal]) -> Result<Vec<JsVal>, String> {
        self.calls
            .borrow_mut()
            .push(format!("signal_meta:{}", ids.len()));
        self.query(
            "strategy_signals",
            &[Filter::In("id".into(), ids.to_vec())],
            &[],
            None,
            None,
            "id,metadata",
        )
    }
    fn cheat_grade_rows(&mut self, tokens: &[String]) -> Result<Vec<JsVal>, String> {
        self.calls
            .borrow_mut()
            .push(format!("cheat:{}", tokens.len()));
        self.query(
            "cheat_detection",
            &[
                Filter::Eq("is_valid".into(), JsVal::Bool(true)),
                Filter::In(
                    "token_address".into(),
                    tokens.iter().map(|s| JsVal::String(s.clone())).collect(),
                ),
            ],
            &[("analyzed_at".into(), false)],
            None,
            Some(1000),
            "token_address,analyzed_at,snapshot_digest",
        )
    }
    fn strategy_library_by_name(&mut self, name: &str) -> Result<Option<JsVal>, String> {
        self.calls.borrow_mut().push(format!("strategy_library:{}", name));
        let rows = self.query(
            "strategy_library",
            &[Filter::Eq("name".into(), JsVal::str(name))],
            &[],
            None,
            None,
            "id,name,version,definition",
        )?;
        if rows.is_empty() {
            Ok(None)
        } else if rows.len() > 1 {
            Err("multiple rows returned".into())
        } else {
            Ok(Some(rows[0].clone()))
        }
    }
    fn token_create_rows(&mut self, token: &str) -> Result<Vec<JsVal>, String> {
        self.calls.borrow_mut().push(format!("token_create:{}", token));
        self.query(
            "wss_events",
            &[
                Filter::Eq("kind".into(), JsVal::str("token_create")),
                Filter::Eq("token_address".into(), JsVal::str(token)),
            ],
            &[("id".into(), true)],
            None,
            Some(5),
            "platform,payload,block_time",
        )
    }
    fn ticks_page(
        &mut self,
        token: &str,
        start_iso: &str,
        end_iso: &str,
        anchor_id: f64,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        self.calls.borrow_mut().push(format!(
            "ticks:{}:{}:{}:{}",
            token, anchor_id, limit, start_iso
        ));
        self.query(
            "wss_price_ticks",
            &[
                Filter::Eq("token_address".into(), JsVal::str(token)),
                Filter::Gte("block_time".into(), JsVal::str(start_iso)),
                Filter::Lte("block_time".into(), JsVal::str(end_iso)),
                Filter::Gt("id".into(), JsVal::Number(anchor_id)),
            ],
            &[("id".into(), true)],
            None,
            Some(limit),
            TICK_COLS_BS,
        )
    }
    fn trade_join_rows(&mut self, exp_id: &str, token: &str) -> Result<Vec<JsVal>, String> {
        self.calls
            .borrow_mut()
            .push(format!("trade_join:{}:{}", exp_id, token));
        self.query(
            "trades",
            &[
                Filter::Eq("experiment_id".into(), JsVal::str(exp_id)),
                Filter::Eq("token_address".into(), JsVal::str(token)),
            ],
            &[("created_at".into(), true)],
            None,
            Some(2001),
            "id,trade_direction,success,input_amount,output_amount,created_at,executed_at,signal_id",
        )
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
                let rel = p
                    .strip_prefix(base)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                acc.push(rel);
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

fn run_env(root: &Path, gw: FakeBsGw, args: &[String], clock_ms: f64) -> (i32, String, String, Rc<RefCell<Vec<String>>>) {
    let calls = gw.calls.clone();
    let mut env = BuildSetEnv {
        root: root.to_path_buf(),
        clock: Rc::new(FixedClock::new(clock_ms)) as Rc<dyn Clock>,
        gateway: Box::new(gw),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = build_set(args, &mut env);
    let stdout: String = env.logs.iter().map(|l| format!("{l}\n")).collect();
    let stderr: String = env.stderr.iter().map(|l| format!("{l}\n")).collect();
    (code, stdout, stderr, calls)
}

#[test]
fn build_set_js_oracle_parity() {
    let text = fs::read_to_string(tools_dir().join("buy_point_build_set.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    let cases = doc["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 10);
    let clock = doc["clock"].as_f64().unwrap();
    for c in cases {
        let id = c["id"].as_str().unwrap();
        let root = tmp_dir(id);
        let gw = FakeBsGw::from_json(&c["tables"], &c["schema"]);
        let args: Vec<String> = c["args"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        let (code, stdout, stderr, _calls) = run_env(&root, gw, &args, clock);
        let expect = &c["expect"];
        let roots = vec![
            root.display().to_string(),
            fs::canonicalize(&root)
                .map(|p| p.display().to_string())
                .unwrap_or_default(),
        ];
        assert_eq!(
            code,
            expect["exitCode"].as_i64().unwrap() as i32,
            "{id} exit; stderr={:?}",
            stderr
        );
        assert_eq!(
            norm_paths(&stdout, &roots),
            expect["stdout"].as_str().unwrap(),
            "{id} stdout"
        );
        assert_eq!(
            norm_paths(&stderr, &roots),
            expect["stderr"].as_str().unwrap(),
            "{id} stderr"
        );
        // Files: compare all expected files and ensure no extras.
        let exp_files = expect["files"].as_object().unwrap();
        let mut got_files: Vec<String> = Vec::new();
        walk_files(&root.join("scripts/buy-point/sets"), &root, &mut got_files);
        let mut exp_names: Vec<String> = exp_files.keys().cloned().collect();
        exp_names.sort();
        assert_eq!(got_files, exp_names, "{id} file set");
        for (rel, content) in exp_files {
            let got = fs::read_to_string(root.join(rel)).unwrap();
            assert_eq!(&got, content.as_str().unwrap(), "{id} file {rel}");
            // JS oracle file bytes are compared raw (root-independent).
        }
        fs::remove_dir_all(&root).ok();
    }
}

fn small_tables() -> Value {
    let t = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let t2 = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    serde_json::json!({
        "experiments": [
            {"id":"exp-1","experiment_name":"E1","created_at":"2026-01-01T00:00:00.000Z","trading_mode":"live","status":"stopped"}
        ],
        "trades": [
            {"id":1,"experiment_id":"exp-1","token_address":t,"trade_direction":"buy","success":true,"input_currency":"BNB","input_amount":0.1,"output_amount":100,"executed_at":"2026-01-01T00:00:05.000Z","created_at":"2026-01-01T00:00:05.000Z","signal_id":1},
            {"id":2,"experiment_id":"exp-1","token_address":t2,"trade_direction":"buy","success":true,"input_currency":"BNB","input_amount":0.1,"output_amount":100,"executed_at":"2026-01-01T00:00:06.000Z","created_at":"2026-01-01T00:00:06.000Z","signal_id":1}
        ],
        "strategy_signals": [
            {"id":1,"experiment_id":"exp-1","token_address":t,"token_symbol":"AAA","created_at":"2026-01-01T00:00:05.000Z","signal_type":"BUY","metadata":{"price":0.001,"strategyName":"s1"}}
        ],
        "cheat_detection": [],
        "strategy_library": [],
        "wss_events": [],
        "wss_price_ticks": []
    })
}

fn schema_val() -> Value {
    serde_json::json!({
        "experiments": ["id","experiment_name","created_at","trading_mode","status"],
        "trades": ["id","experiment_id","token_address","trade_direction","success","input_currency","input_amount","output_amount","executed_at","created_at","signal_id"],
        "strategy_signals": ["id","experiment_id","token_address","token_symbol","created_at","signal_type","metadata"],
        "cheat_detection": ["token_address","analyzed_at","snapshot_digest","is_valid"],
        "strategy_library": ["id","name","version","legs","definition"],
        "wss_events": ["id","token_address","kind","platform","payload","block_time"],
        "wss_price_ticks": ["id","block_time","block_number","log_index","tx_hash","trade_type","bnb_amount","token_amount","price_bnb","price_outlier","trader_address","sender_address","quote_token","token_address"]
    })
}

#[test]
fn build_set_ladder_definition_contract_div001() {
    let root = tmp_dir("div001");
    let mut tables = small_tables();
    // Only v2 definition (NO `legs` column) — JS would fail on v2 schema; Rust reads definition.buyLegs.
    tables["strategy_library"] = serde_json::json!([{
        "id": "pack-1",
        "name": "signal-source-ladder-v1",
        "version": 7,
        "definition": {"modules": {"pointType": "v1"}, "buyLegs": [{"priority": 1, "condition": "tradeCount >= 1"}], "sellLegs": []}
    }]);
    tables["wss_events"] = serde_json::json!([
        {"id": 1, "token_address": "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "kind": "token_create", "platform": "fourmeme", "block_time": "2026-01-01T00:00:00.000Z", "payload": {"symbol": "AAA", "name": "A", "creator": format!("0x{}", "11".repeat(20)), "totalSupply": 1000}},
        {"id": 2, "token_address": "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "kind": "token_create", "platform": "fourmeme", "block_time": "2026-01-01T00:00:00.000Z", "payload": {"symbol": "BBB", "name": "B", "creator": format!("0x{}", "11".repeat(20)), "totalSupply": 1000}}
    ]);
    tables["wss_price_ticks"] = serde_json::json!([
        {"id": 1, "block_time": "2026-01-01T00:00:01.000Z", "block_number": 100, "log_index": 0,
         "tx_hash": "0x01", "trade_type": "buy", "bnb_amount": 0.05, "token_amount": 10,
         "price_bnb": 1.0e-9, "price_outlier": false, "trader_address": "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
         "sender_address": "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "quote_token": null,
         "token_address": "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
    ]);
    // Schema must NOT offer `legs` (DIV-M3-TOOLS-001: v2 schema dropped it).
    let mut schema = schema_val();
    schema["strategy_library"] = serde_json::json!(["id", "name", "version", "definition"]);
    let gw = FakeBsGw::from_json(&tables, &schema);
    let (code, _out, err, calls) = run_env(
        &root,
        gw,
        &["--name".into(), "s".into(), "--exps".into(), "exp-1".into()],
        1767225600000.0,
    );
    assert_eq!(code, 0, "stderr={err:?}");
    let cl = calls.borrow();
    assert!(cl.iter().any(|c| c == "strategy_library:signal-source-ladder-v1"), "calls={:?}", *cl);
    drop(cl);
    // Ladder leg actually matched via definition.buyLegs (not a null->0-leg pass).
    let set_text = fs::read_to_string(root.join("scripts/buy-point/sets/s.json")).unwrap();
    let set_doc = richer_cli::tools_json::parse_ordered(&set_text).unwrap();
    let counts = prop(&set_doc, "counts");
    assert_eq!(prop(&prop(&counts, "ladderByLeg"), "t1").js_to_number(), 1.0);
    assert_eq!(prop(&counts, "pointsBySource").prop("ladder").js_to_number(), 1.0);
    fs::remove_dir_all(&root).ok();
}

#[test]
fn build_set_ladder_fail_fast_shapes() {
    let root = tmp_dir("ladder-fail");
    let run = |rows: Value| -> (i32, String) {
        let mut tables = small_tables();
        tables["strategy_library"] = rows;
        let gw = FakeBsGw::from_json(&tables, &schema_val());
        let (c, _o, e, _) = run_env(
            &root,
            gw,
            &["--name".into(), "s".into(), "--exps".into(), "exp-1".into()],
            1767225600000.0,
        );
        (c, e)
    };
    let (c, e) = run(serde_json::json!([]));
    assert_eq!(c, 1);
    assert!(e.contains("strategy_library 无条目 signal-source-ladder-v1"), "{e}");
    let (c, e) = run(serde_json::json!([{"id":"p","name":"signal-source-ladder-v1","version":1,"definition":"bad"}]));
    assert_eq!(c, 1);
    assert!(e.contains("definition 非对象"), "{e}");
    let (c, e) = run(serde_json::json!([{"id":"p","name":"signal-source-ladder-v1","version":1,"definition":{"buyLegs":"x"}}]));
    assert_eq!(c, 1);
    assert!(e.contains("definition.buyLegs 非数组"), "{e}");
    let (c, e) = run(serde_json::json!([{"id":"p","name":"signal-source-ladder-v1","version":1,"definition":{"buyLegs":[{"priority":1}]}}]));
    assert_eq!(c, 1);
    assert!(e.contains("腿形状非法（condition 缺）"), "{e}");
    fs::remove_dir_all(&root).ok();
}

#[test]
fn build_set_shape_and_error_paths() {
    let root = tmp_dir("shape");
    // gateway error → ❌ Error: experiments 查询失败: boom, exit 1
    {
        let mut gw = FakeBsGw::from_json(&small_tables(), &schema_val());
        gw.fail_on.insert("experiments".into(), "boom".into());
        let (c, o, e, _) = run_env(
            &root,
            gw,
            &["--name".into(), "s".into(), "--exps".into(), "exp-1".into(), "--legs-lib".into(), "none".into()],
            1767225600000.0,
        );
        assert_eq!(c, 1);
        assert_eq!(e.trim(), "❌ Error: experiments 查询失败: boom");
        assert_eq!(o.trim_end(), "构建买入点位测试集: s（源=trades / 去重窗 0s / ticks 窗盖至最晚点位+15min / 前向 horizon 60,300,900s / ladder 挖掘=none）");
    }
    // missing explicit exp → exit 2 (header still printed first, B3)
    {
        let gw = FakeBsGw::from_json(&small_tables(), &schema_val());
        let (c, o, e, _) = run_env(
            &root,
            gw,
            &["--name".into(), "s".into(), "--exps".into(), "nope".into(), "--legs-lib".into(), "none".into()],
            1767225600000.0,
        );
        assert_eq!(c, 2);
        assert_eq!(e.trim(), "实验不存在: nope");
        assert_eq!(o.trim_end(), "构建买入点位测试集: s（源=trades / 去重窗 0s / ticks 窗盖至最晚点位+15min / 前向 horizon 60,300,900s / ladder 挖掘=none）");
    }
    // invalid token address → exit 1
    {
        let mut tables = small_tables();
        tables["trades"][0]["token_address"] = serde_json::json!("0x123");
        let gw = FakeBsGw::from_json(&tables, &schema_val());
        let (c, _o, e, _) = run_env(
            &root,
            gw,
            &["--name".into(), "s".into(), "--exps".into(), "exp-1".into(), "--legs-lib".into(), "none".into()],
            1767225600000.0,
        );
        assert_eq!(c, 1);
        assert!(e.contains("token 地址非法: 0x123"), "{e}");
    }
    fs::remove_dir_all(&root).ok();
}

#[test]
fn build_set_chunk_sizes_and_limit_quirk() {
    let root = tmp_dir("chunks");
    let t = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    // 26 distinct tokens → cheat batches 25+1; 101 signal ids → meta chunks 100+1;
    // trades >2000 → exit 1.
    let mut trades = Vec::new();
    for i in 0..26 {
        let tok = format!("0x{:040x}", i + 1);
        trades.push(serde_json::json!({
            "id": i + 1, "experiment_id": "exp-1", "token_address": tok,
            "trade_direction": "buy", "success": true, "input_currency": "BNB",
            "input_amount": 0.1, "output_amount": 100,
            "executed_at": "2026-01-01T00:00:05.000Z", "created_at": "2026-01-01T00:00:05.000Z", "signal_id": null
        }));
    }
    let mut signals = Vec::new();
    for i in 0..101 {
        signals.push(serde_json::json!({
            "id": i + 1, "experiment_id": "exp-1", "token_address": t,
            "token_symbol": "AAA", "created_at": "2026-01-01T00:00:05.000Z",
            "signal_type": "BUY", "metadata": {"price": 0.001, "strategyName": "s1", "tokenCreateTime": 1767225600}
        }));
    }
    let tables = serde_json::json!({
        "experiments": [{"id":"exp-1","experiment_name":"E1","created_at":"2026-01-01T00:00:00.000Z","trading_mode":"live","status":"stopped"}],
        "trades": trades,
        "strategy_signals": signals,
        "cheat_detection": [],
        "strategy_library": [],
        "wss_events": [],
        "wss_price_ticks": []
    });
    let gw = FakeBsGw::from_json(&tables, &schema_val());
    let (c, _o, _e, calls) = run_env(
        &root,
        gw,
        &[
            "--name".into(), "t".into(), "--exps".into(), "exp-1".into(), "--legs-lib".into(), "none".into(),
            "--tick-time-from-meta".into(),
        ],
        1767225600000.0,
    );
    // trade join for 26 tokens has <=2000 rows → succeeds (wss_events empty -> loadTokenMeta fine)
    assert_eq!(c, 0, "26 trades build-set should succeed (e={_e:?})");
    let cl = calls.borrow();
    let cheat_calls: Vec<&String> = cl.iter().filter(|c| c.starts_with("cheat:")).collect();
    assert_eq!(cheat_calls.len(), 2, "cheat batches: {:?}", cheat_calls);
    assert_eq!(cheat_calls[0], "cheat:25");
    assert_eq!(cheat_calls[1], "cheat:1");
    // tick-time-from-meta on trades: signal_ids all null → no meta call
    drop(cl);
    fs::remove_dir_all(&root).ok();

    // signals source with 101 signals → meta chunks 100+1
    let root2 = tmp_dir("chunks2");
    let mut tables2 = serde_json::json!({
        "experiments": [{"id":"exp-1","experiment_name":"E1","created_at":"2026-01-01T00:00:00.000Z","trading_mode":"live","status":"stopped"}],
        "trades": [],
        "strategy_signals": signals,
        "cheat_detection": [],
        "strategy_library": [],
        "wss_events": [],
        "wss_price_ticks": []
    });
    let _ = &mut tables2;
    let gw2 = FakeBsGw::from_json(&tables2, &schema_val());
    let (c2, _o2, e2, calls2) = run_env(
        &root2,
        gw2,
        &["--name".into(), "t".into(), "--exps".into(), "exp-1".into(), "--source".into(), "signals".into(), "--legs-lib".into(), "none".into(), "--tick-time-from-meta".into()],
        1767225600000.0,
    );
    assert_eq!(c2, 0, "signals build should succeed? e={e2:?}");
    // tick-time-from-meta only applies to trades source → no meta chunk calls; verify dedupe signal fetch pages.
    let cl2 = calls2.borrow();
    assert!(cl2.iter().any(|c| c.starts_with("signals_page:exp-1:0:999")), "calls2={:?}", *cl2);
    drop(cl2);
    fs::remove_dir_all(&root2).ok();

    // trade join > 2000 → exit 1
    let mut tables3 = small_tables();
    let mut join_rows = Vec::new();
    for i in 0..2001 {
        join_rows.push(serde_json::json!({
            "id": i + 1, "experiment_id": "exp-1", "token_address": t,
            "trade_direction": "buy", "success": true, "input_currency": "BNB",
            "input_amount": 0.1, "output_amount": 100,
            "executed_at": "2026-01-01T00:00:05.000Z", "created_at": "2026-01-01T00:00:05.000Z", "signal_id": null
        }));
    }
    tables3["trades"] = serde_json::json!(join_rows);
    let gw3 = FakeBsGw::from_json(&tables3, &schema_val());
    let root3 = tmp_dir("join2000");
    let (c3, _o3, e3, _) = run_env(
        &root3,
        gw3,
        &["--name".into(), "t".into(), "--exps".into(), "exp-1".into(), "--legs-lib".into(), "none".into()],
        1767225600000.0,
    );
    assert_eq!(c3, 1);
    assert!(e3.contains("trades 超 2000 帽"), "{e3}");
    fs::remove_dir_all(&root3).ok();

    // limitExp quirk: 1001 rows, limit-exp 1000 → partial page passes guard (no error)
    let mut tables4 = small_tables();
    let mut rows4 = Vec::new();
    for i in 0..1001 {
        rows4.push(serde_json::json!({
            "id": i + 1, "experiment_id": "exp-1", "token_address": t,
            "trade_direction": "buy", "success": true, "input_currency": "BNB",
            "input_amount": 0.1, "output_amount": 100,
            "executed_at": "2026-01-01T00:00:05.000Z", "created_at": "2026-01-01T00:00:05.000Z", "signal_id": null
        }));
    }
    tables4["trades"] = serde_json::json!(rows4);
    let gw4 = FakeBsGw::from_json(&tables4, &schema_val());
    let root4 = tmp_dir("limitquirk");
    let (c4, _o4, e4, _) = run_env(
        &root4,
        gw4,
        &["--name".into(), "t".into(), "--exps".into(), "exp-1".into(), "--legs-lib".into(), "none".into(), "--limit-exp".into(), "1000".into()],
        1767225600000.0,
    );
    assert_eq!(c4, 0, "partial page over limitExp must not fail (JS quirk): {e4:?}");
    fs::remove_dir_all(&root4).ok();
    let _ = root;
}
