//! M3 analysis-tools CLI tests: daily_parse protocol, scan-unknown-factors
//! (pure + pagination + exit codes), cheat-regression (list / dry / replay /
//! update-expect / live-LLM guard). Zero DB / zero network (fake gateways).

use std::cell::RefCell;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use richer_analysis::jsutil::prop;
use richer_cli::cheat_regression::{
    parse_args as cheat_parse_args, run_with_env as cheat_run, CheatEnv, CheatGateway,
};
use richer_cli::daily_parse::{
    parse_sybil_build_run, parse_sybil_scan_run, parse_token_profile_run,
    parse_wallet_profiles_run,
};
use richer_cli::scan_unknown_factors::{run_with_env as scan_run, ScanEnv, ScanGateway};
use richer_core::{Clock, FixedClock};
use richer_strategy::JsVal;
use serde_json::{json, Value};

// ───────────────────────── daily_parse ─────────────────────────

#[test]
fn daily_parse_token_profile_protocol() {
    let out = [
        "[build-token-profiles] virtual 实验 572033ad-xxxx 处理中（sc=bsc-v2）",
        "拉取全史 ticks ...",
        "token 全集 1234",
        "ticks 456789 / 1200 token（34567ms）",
        "── 分类分布 ──",
        "  wash             123",
        "  high_mcap_wash    45",
        "  normal           900",
        "  pump_dump         66",
        "  low_activity     100",
        "写入 token_profiles 1234 行（source=offline, bsc-v2.4）",
        "完成",
    ]
    .join("\n");
    let r = parse_token_profile_run(&out);
    assert_eq!(r["tokens"], json!(1234));
    assert_eq!(r["ticks"], json!(456789));
    assert_eq!(r["tokens_with_ticks"], json!(1200));
    assert_eq!(r["fetch_ms"], json!(34567));
    assert_eq!(r["written"], json!(1234));
    assert_eq!(r["classifier_version"], json!("bsc-v2.4"));
    assert_eq!(
        r["category_counts"],
        json!({"wash":123,"high_mcap_wash":45,"normal":900,"pump_dump":66,"low_activity":100})
    );
    // 反例：无缩进分类行不匹配
    let c = parse_token_profile_run("── 分类分布 ──\n  wash   1\nwash 2\n   wash 3")
        ["category_counts"]
        .clone();
    assert_eq!(c, json!({"wash": 1}));
    // 容错
    let e = parse_token_profile_run("完全无关的输出\n另一行");
    assert_eq!(e["tokens"], Value::Null);
    assert_eq!(e["ticks"], Value::Null);
    assert_eq!(e["written"], Value::Null);
    assert_eq!(e["classifier_version"], Value::Null);
    assert_eq!(e["category_counts"], json!({}));
}

#[test]
fn daily_parse_wallet_profiles_protocol() {
    let out = [
        "[GlobalTickCache] STALE: 复用 1200000 行，增量拉取 ...",
        "[阶段1] stale 1234567 行 / 45.6 万 trader / HF(count≥3)=12345 / 89s",
        "[阶段2] HF 钱包 64 磁盘桶 spill ...",
        "[阶段3] 8901 token → 有分类行 7654（85.9%）/ 1s",
        "[阶段4] 12345 个 HF 钱包 profile / 45s",
        "  upsert 200/12345",
        "  upsert 12000/12345",
        "=== 完成 === upsert 12345 行（threshold=3 days=14）/ offline cache 已失效 / 总耗时 123s",
    ]
    .join("\n");
    let r = parse_wallet_profiles_run(&out);
    assert_eq!(r["cache_source"], json!("stale"));
    assert_eq!(r["rows_scanned"], json!(1234567));
    assert_eq!(r["threshold"], json!(3));
    assert_eq!(r["high_freq_found"], json!(12345));
    assert_eq!(r["tp_tokens"], json!(8901));
    assert_eq!(r["tp_hit"], json!(7654));
    assert_eq!(r["hf_profiles"], json!(12345));
    assert_eq!(r["upserted"], json!(12345));
    let out2 = "[阶段4] 100 个 HF 钱包 profile / 1s\n  upsert 50/100";
    let r2 = parse_wallet_profiles_run(out2);
    assert_eq!(r2["upserted"], Value::Null);
    let r3 = parse_wallet_profiles_run("无关输出");
    assert_eq!(r3["cache_source"], Value::Null);
    assert_eq!(r3["rows_scanned"], Value::Null);
    assert_eq!(r3["high_freq_found"], Value::Null);
    assert_eq!(r3["tp_tokens"], Value::Null);
    assert_eq!(r3["hf_profiles"], Value::Null);
    assert_eq!(r3["upserted"], Value::Null);
    assert_eq!(r3["threshold"], json!(3));
}

#[test]
fn daily_parse_sybil_protocol() {
    let scan = [
        "[参数] days=14 minTokens=5 blockWin=5 sellWin=8 commit=false",
        "[拉取] 500000 行（内存 406887），0.5 min",
        "[拉取] 完成：DB 4494487 行 → 内存 3628398 行（362.8 万，3.8 min）",
        "[Pass1] 钱包 81167 → 活跃（>= 5 token）19895",
        "[Pass2] token 首买索引 34644，配对评估 1,573,556 次，pair 总数 827,188",
        "[缓存] pair 统计 dump → /home/ubuntu/richer-js/data/offline-cache/copy-trade-pairs.json.gz（827,188 对，12.8 MB）",
        "（dry-run：未写名单文件。矩阵选档后带参数加 --commit 重跑）",
    ]
    .join("\n");
    let r = parse_sybil_scan_run(&scan);
    assert_eq!(r["rows_db"], json!(4494487));
    assert_eq!(r["rows_memory"], json!(3628398));
    assert_eq!(r["wallets_seen"], json!(81167));
    assert_eq!(r["min_tokens"], json!(5));
    assert_eq!(r["active_wallets"], json!(19895));
    assert_eq!(r["tokens_indexed"], json!(34644));
    assert_eq!(r["pair_evals"], json!(1573556));
    assert_eq!(r["pairs"], json!(827188));
    assert_eq!(r["cache_mb"], json!(12.8));
    let e = parse_sybil_scan_run("无关输出");
    assert_eq!(e["rows_db"], Value::Null);
    assert_eq!(e["pairs"], Value::Null);
    assert_eq!(e["active_wallets"], Value::Null);

    let build = [
        "[警告] 无",
        "pair 缓存: 827188 条（days=14，wallets 统计 19895 个）",
        "判据模式: edgeMode=and (一档两比>=0.7 / 二档两比>=0.85)",
        "一档强边(co>=50 且 同步卖>=0.7 且 等额>=0.7): 768 条",
        "二档强边(co>=20 且 同步卖>=0.85 且 等额>=0.85): 617 条",
        "分发号(零买入纯卖 tokens>=50): 148 个",
        "大簇(size>=3): 149 个，钱包并集（含分发号）798 个",
        "簇大小分布: 20:1 11:1 10:4",
        "Top10 簇:",
        "  #0 size=20 maxCo=59 pairs=190 0xaa…",
        "乌龟案探针 0x3719…: 未命中（簇可能滑出 14 天窗）",
        "已写入 /home/ubuntu/richer-js/config/rosters/sybil-clusters.json（149 簇 + 148 分发号 / 798 钱包）",
    ]
    .join("\n");
    let b = parse_sybil_build_run(&build);
    assert_eq!(b["cache_pairs"], json!(827188));
    assert_eq!(b["source_days"], json!(14));
    assert_eq!(b["wallets_stat_count"], json!(19895));
    assert_eq!(b["edge_mode"], json!("and"));
    assert_eq!(b["tier1_edges"], json!(768));
    assert_eq!(b["tier2_edges"], json!(617));
    assert_eq!(b["dist_tokens"], json!(50));
    assert_eq!(b["distributors"], json!(148));
    assert_eq!(b["min_size"], json!(3));
    assert_eq!(b["clusters"], json!(149));
    assert_eq!(b["wallets"], json!(798));
    assert_eq!(b["written_clusters"], json!(149));
    assert_eq!(b["written_distributors"], json!(148));
    assert_eq!(b["written_wallets"], json!(798));
    let old = parse_sybil_build_run(
        "pair 缓存: 10 条（days=14，wallets 统计 无（老缓存））\n判据模式: edgeMode=and",
    );
    assert_eq!(old["cache_pairs"], json!(10));
    assert_eq!(old["wallets_stat_count"], Value::Null);
    assert_eq!(old["edge_mode"], json!("and"));
}

#[test]
fn daily_parse_write_version_whitespace_backtrack_b1() {
    // JS `/^写入 token_profiles\s+(\d+)\s*行（source=offline,\s*([^）]+)）/m`:
    // `\s*` backtracks so `[^）]+` eats one whitespace when only whitespace
    // precedes `）`; trim yields "". Zero chars between comma and `）` fails.
    let cases: [(&str, Option<u64>, Option<&str>); 6] = [
        ("写入 token_profiles 7 行（source=offline, ）", Some(7), Some("")),
        ("写入 token_profiles 7 行（source=offline, \n）", Some(7), Some("")),
        (
            "写入 token_profiles 7 行（source=offline,\u{feff}\u{2028}\u{2029} \r\n\t）",
            Some(7),
            Some(""),
        ),
        (
            "写入 token_profiles 7 行（source=offline, \n\u{2028}\u{feff} bsc-v3\u{3000}）",
            Some(7),
            Some("bsc-v3"),
        ),
        ("写入 token_profiles 7 行（source=offline,）", None, None),
        ("写入 token_profiles 7 行（source=offline, \u{00a0}）", Some(7), Some("")),
    ];
    for (text, exp_written, exp_ver) in cases {
        let r = parse_token_profile_run(text);
        let got_written = r["written"].as_u64();
        let got_ver = r["classifier_version"].as_str();
        assert_eq!(got_written, exp_written, "written for {text:?}");
        assert_eq!(got_ver, exp_ver, "classifier_version for {text:?}");
    }
    // Mixed whitespace around version keeps inner whitespace after JS trim.
    let r = parse_token_profile_run(
        "写入 token_profiles 7 行（source=offline, \u{2028} bsc v3 \t）",
    );
    assert_eq!(r["written"], json!(7));
    assert_eq!(r["classifier_version"], json!("bsc v3"));
}

// ───────────────────────── scan-unknown-factors ─────────────────────────

struct FakeScanGateway {
    exp_pages: Vec<Vec<JsVal>>,
    pack_pages: Vec<Vec<JsVal>>,
    fail_exp: Option<String>,
    calls: Rc<RefCell<Vec<String>>>,
}

impl ScanGateway for FakeScanGateway {
    fn fetch_experiments_page(&mut self, offset: usize, limit: usize) -> Result<Vec<JsVal>, String> {
        self.calls
            .borrow_mut()
            .push(format!("experiments:{}:{}", offset, limit));
        if let Some(e) = &self.fail_exp {
            return Err(e.clone());
        }
        let idx = offset / 1000;
        Ok(self.exp_pages.get(idx).cloned().unwrap_or_default())
    }
    fn fetch_strategy_library_page(&mut self, offset: usize, _limit: usize) -> Result<Vec<JsVal>, String> {
        self.calls
            .borrow_mut()
            .push(format!("packs:{}", offset));
        let idx = offset / 1000;
        Ok(self.pack_pages.get(idx).cloned().unwrap_or_default())
    }
}

fn scan_doc(tag: &str, v: Value) -> JsVal {
    let holder =
        richer_analysis::jsutil::decode_fixture(&json!({ tag: v })).unwrap_or(JsVal::Undefined);
    richer_analysis::jsutil::prop(&holder, tag)
}

fn run_scan(
    exp_pages: Vec<Vec<Value>>,
    pack_pages: Vec<Vec<Value>>,
    fail_exp: Option<&str>,
) -> (i32, Vec<String>, Vec<String>, Vec<String>) {
    let calls = Rc::new(RefCell::new(Vec::new()));
    let gw = FakeScanGateway {
        exp_pages: exp_pages
            .into_iter()
            .map(|p| p.into_iter().map(|v| scan_doc("x", v)).collect())
            .collect(),
        pack_pages: pack_pages
            .into_iter()
            .map(|p| p.into_iter().map(|v| scan_doc("x", v)).collect())
            .collect(),
        fail_exp: fail_exp.map(|s| s.to_string()),
        calls: calls.clone(),
    };
    let mut env = ScanEnv {
        gateway: Box::new(gw),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = scan_run(&mut env);
    let calls_out = calls.borrow().clone();
    (code, env.logs, env.stderr, calls_out)
}

#[test]
fn scan_unknown_clean_and_findings() {
    // Clean documents: valid pack ref + legacy shape.
    let packs = vec![json!({
        "id": "p1", "name": "pack1", "version": 1,
        "definition": {
            "buyLegs": [{"condition": "tokenAgeSec >= 15 AND tradeCount >= 1"}],
            "sellLegs": [{"condition": "profitPercent > 100"}],
        }
    })];
    let exps = vec![
        json!({"id": "e1", "experiment_name": "exp1", "status": "stopped", "config": {"strategyId": "p1"}}),
        json!({"id": "e2", "experiment_name": "exp2", "status": "stopped", "config": {"strategiesConfig": {
            "buyStrategies": [{"condition": "tradeCount >= 2"}],
            "sellStrategies": [{"condition": "profitPercent > 10"}],
        }}}),
    ];
    let (code, logs, stderr, _calls) = run_scan(vec![exps], vec![packs.clone()], None);
    assert_eq!(code, 0, "clean scan exit 0; stderr={:?}", stderr);
    assert_eq!(logs[0], "experiments: 2 行");
    assert_eq!(logs[1], "strategy_library: 1 策略包");
    assert_eq!(logs[2], "");
    assert_eq!(logs[3], "════════ 扫描结果 ════════");
    assert_eq!(
        logs[4],
        "✓ 全部条件字段干净——未知因子 fail-fast 上线零拒启风险"
    );

    // Findings: missing pack, unknown FA/PB/GM keys, syntax error, mutual exclusion.
    let bad_packs = vec![
        json!({
            "id": "p2", "name": "badpack", "version": 3,
            "definition": {
                "buyLegs": [
                    {"condition": "unknownFaKey > 1"},
                    {"condition": "tradeCount >= "},
                    {"condition": "tradeCount >= 1", "narrativeTriggerCondition": "a > 1", "narrativeCallCondition": "b > 1"},
                    {"preBuyCheckCondition": "unknownPbKey > 1"},
                    {"gmgnCheckCondition": "gmgnRiskCovered > 0 AND tradeCount > 1"},
                ],
                "sellLegs": [{"condition": "notARealFactor >= 1"}],
            }
        }),
        // referenced pack also gets findings (duplicate finding behavior preserved)
        json!({
            "id": "p1", "name": "refpack", "version": 1,
            "definition": {"buyLegs": [{"condition": "bogusKey > 1"}], "sellLegs": []}
        }),
    ];
    let bad_exps = vec![
        json!({"id": "e1", "experiment_name": "refExp", "status": "stopped", "config": {"strategyId": "p1"}}),
        json!({"id": "e2", "experiment_name": "missingPackExp", "status": "stopped", "config": {"strategyId": "nope"}}),
        json!({"id": "e3", "experiment_name": "legacyExp", "status": "stopped", "config": {"strategiesConfig": {
            "buyStrategies": [{"condition": "oldUnknown > 1", "narrativeTriggerCondition": "x > 1", "narrativeCallCondition": "y > 1"}],
            "sellStrategies": [{"repeatBuyCheckCondition": "nopePb > 1"}],
        }}}),
    ];
    let (code, logs, stderr, _calls) = run_scan(vec![bad_exps], vec![bad_packs], None);
    assert_eq!(code, 1, "findings exit 1; stderr={:?}", stderr);
    let finding_lines: Vec<&String> = logs.iter().filter(|l| l.starts_with('✗')).collect();
    assert!(finding_lines.iter().any(|l| l.contains("实验[refExp]→包[refpack] buy腿[0] condition: 未知因子: bogusKey")));
    assert!(finding_lines.iter().any(|l| l.contains("实验[missingPackExp] strategyId=nope 在 strategy_library 无对应策略包（重启将被拒）")));
    assert!(finding_lines.iter().any(|l| l.contains("实验[legacyExp] buy腿[0] condition: 未知因子: oldUnknown")));
    assert!(finding_lines.iter().any(|l| l.contains("实验[legacyExp] buy腿[0] narrativeTriggerCondition 与 narrativeCallCondition 互斥（T202 后属旧形状，重启将被拒）")));
    assert!(finding_lines.iter().any(|l| l.contains("实验[legacyExp] sell腿[0] repeatBuyCheckCondition: 未知因子: nopePb")));
    assert!(finding_lines.iter().any(|l| l.contains("库[badpack] buy腿[0] condition: 未知因子: unknownFaKey")));
    assert!(finding_lines.iter().any(|l| l.contains("库[badpack] buy腿[1] condition 语法错误:")));
    assert!(finding_lines.iter().any(|l| l.contains("库[badpack] buy腿[2] narrativeTriggerCondition 与 narrativeCallCondition 互斥（更新将被 400）")));
    assert!(finding_lines.iter().any(|l| l.contains("库[badpack] buy腿[3] preBuyCheckCondition: 未知因子: unknownPbKey")));
    assert!(finding_lines.iter().any(|l| l.contains("库[badpack] buy腿[4] gmgnCheckCondition: 未知因子: tradeCount")));
    assert!(finding_lines.iter().any(|l| l.contains("库[badpack] sell腿[0] condition: 未知因子: notARealFactor")));
    // Referenced pack is also scanned in the library loop → duplicate finding (JS quirk preserved).
    let dup_count = finding_lines
        .iter()
        .filter(|l| l.contains("bogusKey"))
        .count();
    assert_eq!(dup_count, 2);
    let total = finding_lines.len();
    assert!(logs.last().unwrap().contains(&format!("共 {} 处未知因子/语法问题", total)));
}

#[test]
fn scan_unknown_paginates_over_1000_rows() {
    // DIV-M3-TOOLS-002: page 2 tail row must be scanned (JS truncates at 1000).
    let mut page1: Vec<Value> = (0..1000)
        .map(|i| json!({"id": format!("e{i}"), "experiment_name": format!("exp{i}"), "config": {"strategiesConfig": {"buyStrategies": [{"condition": "tradeCount >= 1"}]}}}))
        .collect();
    page1.push(json!({"id": "e_tail", "experiment_name": "tailExp", "config": {"strategyId": "missingPack"}}));
    let (code, logs, _stderr, calls) = run_scan(vec![page1], vec![vec![]], None);
    assert_eq!(code, 1);
    assert!(calls.iter().any(|c| c == "experiments:0:1000"));
    assert!(calls.iter().any(|c| c == "experiments:1000:1000"));
    assert!(logs.iter().any(|l| l.contains("实验[tailExp] strategyId=missingPack")));
    assert!(logs.iter().any(|l| l == "experiments: 1001 行"));
}

#[test]
fn scan_unknown_query_error_is_fatal() {
    let (code, logs, stderr, _calls) = run_scan(vec![], vec![], Some("boom"));
    assert_eq!(code, 1);
    assert!(logs.is_empty());
    assert_eq!(stderr, vec!["FATAL experiments 查询失败: boom".to_string()]);
}

// ───────────────────────── cheat-regression ─────────────────────────

struct FakeCheatGateway {
    ticks: Vec<(String, usize, Vec<JsVal>)>, // token, requested n → rows
    full: Vec<(String, Vec<JsVal>)>,
    meta: Vec<(String, Vec<JsVal>)>,
    first_buys: Vec<JsVal>,
    calls: Rc<RefCell<Vec<String>>>,
    fail_first_buys: Option<String>,
}

impl CheatGateway for FakeCheatGateway {
    fn pull_ticks_to_anchor(&mut self, token: &str, n: usize) -> Result<Vec<JsVal>, String> {
        self.calls.borrow_mut().push(format!("pull:{}:{}", token, n));
        for (t, nn, rows) in &self.ticks {
            if t == token && *nn == n {
                return Ok(rows.clone());
            }
        }
        Ok(Vec::new())
    }
    fn pull_full(&mut self, token: &str) -> Result<Vec<JsVal>, String> {
        self.calls.borrow_mut().push(format!("full:{}", token));
        for (t, rows) in &self.full {
            if t == token {
                return Ok(rows.clone());
            }
        }
        Ok(Vec::new())
    }
    fn load_token_meta_rows(&mut self, token: &str) -> Result<Vec<JsVal>, String> {
        self.calls.borrow_mut().push(format!("meta:{}", token));
        for (t, rows) in &self.meta {
            if t == token {
                return Ok(rows.clone());
            }
        }
        Ok(Vec::new())
    }
    fn fetch_first_buys(&mut self, exp_id: &str) -> Result<Vec<JsVal>, String> {
        self.calls.borrow_mut().push(format!("first:{}", exp_id));
        if let Some(e) = &self.fail_first_buys {
            return Err(e.clone());
        }
        Ok(self.first_buys.clone())
    }
}

fn tmp_root(tag: &str) -> PathBuf {
    let base = std::env::temp_dir();
    let p = base.join(format!(
        "richer-tools-{}-{}-{}",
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

fn write_fixtures(root: &Path, doc: &Value) {
    let dir = root.join("scripts").join("cheat-detection");
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join("fixtures.json"),
        format!("{}\n", serde_json::to_string_pretty(doc).unwrap()),
    )
    .unwrap();
}

fn write_archive(root: &Path, name: &str, doc: &Value) {
    let dir = root.join("scripts").join("cheat-detection").join("data");
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join(name),
        serde_json::to_string_pretty(doc).unwrap(),
    )
    .unwrap();
}

fn sample_case(id: &str, addr: &str, verdict: &str) -> Value {
    json!({
        "caseId": id, "symbol": "SYM", "addr": addr,
        "anchor": {"tickCount": 2},
        "expect": {"verdict": verdict},
        "note": "note\nline", "addedAt": "2026-01-01",
        "expectSince": "2026-01-01", "expectBecause": "why"
    })
}

fn mk_tick(i: usize) -> JsVal {
    let ts = 1767225600000.0 + (i as f64) * 500.0;
    let iso = richer_analysis::jstime::to_iso_string(ts).unwrap();
    scan_doc("x", json!({
        "token_address": "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "price_usd": 1.0,
        "block_time": iso,
        "block_number": 100 + i,
        "log_index": 0,
        "tx_hash": format!("0x{:064x}", i + 1),
        "trade_type": if i % 2 == 0 { "buy" } else { "sell" },
        "bnb_amount": 0.02,
        "token_amount": 100.0,
        "price_bnb": 1.0 + 0.05 * (i as f64),
        "price_outlier": false,
        "trader_address": format!("0xW{}", i % 3),
        "sender_address": null,
        "quote_token": null,
    }))
}

fn cheat_env(root: PathBuf, gw: FakeCheatGateway) -> CheatEnv {
    let clock: Rc<dyn Clock> = Rc::new(FixedClock::new(1_767_225_600_000.0));
    CheatEnv::new(root, clock, Box::new(gw))
}

fn dummy_gw() -> FakeCheatGateway {
    FakeCheatGateway {
        ticks: vec![],
        full: vec![],
        meta: vec![],
        first_buys: vec![],
        calls: Rc::new(RefCell::new(Vec::new())),
        fail_first_buys: None,
    }
}

#[test]
fn cheat_parse_args_strict() {
    assert!(cheat_parse_args(&["--nope".to_string()]).is_err());
    let a = cheat_parse_args(&[
        "--only".to_string(),
        "CD1, CD2".to_string(),
        "--dry".to_string(),
    ])
    .unwrap();
    assert_eq!(a.only, vec!["CD1".to_string(), "CD2".to_string()]);
    assert!(a.dry);
    let a2 = cheat_parse_args(&["--add".to_string()]).unwrap();
    assert_eq!(a2.add, Some(String::new()));
}

#[test]
fn cheat_live_llm_guards_exit3_zero_writes() {
    let root = tmp_root("cheat-guard");
    // valid fixtures present, but guard must fire before any DB/file access.
    write_fixtures(
        &root,
        &json!({"cases": [sample_case("CD1", "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "cheat")]}),
    );
    let cases: Vec<Vec<String>> = vec![
        vec!["--add".into(), "0xabc".into(), "--case".into(), "CD2".into(), "--note".into(), "n".into()],
        vec!["--add".into(), "0xabc".into(), "--case".into(), "CD2".into(), "--note".into(), "n".into(), "--dry".into()],
        vec!["--experiment".into(), "exp1".into()],
        vec![],
    ];
    for argv in cases {
        let gw = dummy_gw();
        let calls = gw.calls.clone();
        let mut env = cheat_env(root.clone(), gw);
        let code = cheat_run(&argv, &mut env);
        assert_eq!(code, 3, "argv={:?} stderr={:?}", argv, env.stderr);
        assert!(env.stderr[0].starts_with("UNSUPPORTED_LIVE_LLM: "));
        assert!(env.stderr[0].contains("Gate 0 不迁 Jev"));
        assert!(calls.borrow().is_empty(), "no gateway call before guard");
        let data_dir = root.join("scripts/cheat-detection/data");
        assert!(!data_dir.exists(), "no file written by guard");
    }
    // --add empty value → usage exit 2
    let mut env = cheat_env(root.clone(), dummy_gw());
    let code = cheat_run(&["--add".to_string()], &mut env);
    assert_eq!(code, 2);
}

#[test]
fn cheat_list_and_fixture_validation() {
    let root = tmp_root("cheat-list");
    write_fixtures(
        &root,
        &json!({"cases": [
            sample_case("CD1", "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "cheat"),
            {"caseId":"CD2","symbol":"LONGERSYMBOLXYZ","addr":"0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","anchor":{"tickCount":5,"capped":true},"expect":{"verdict":"healthy","cheatProbGte":3.5,"patternsIncludes":["wash_pump","none_apparent"]},"note":"abcdefghijklmnopqrstuvwxyz0123456789EXTRA","expectSince":"2026-01-01","expectBecause":"b","observe":true}
        ]}),
    );
    let mut env = cheat_env(root.clone(), dummy_gw());
    let code = cheat_run(&["--list".to_string()], &mut env);
    assert_eq!(code, 0);
    assert_eq!(env.logs[0], "作弊盘回归集共 2 票：");
    assert_eq!(
        env.logs[1],
        "  CD1   SYM          @2 verdict=cheat  note line"
    );
    assert_eq!(
        env.logs[2],
        "  CD2   LONGERSYMBOL @5+ verdict=healthy P≥3.5 pattern∈[wash_pump|none_apparent] [observe]  abcdefghijklmnopqrstuvwxyz0123456789EXTR"
    );
    // Invalid fixtures → exit 2.
    let root2 = tmp_root("cheat-badfx");
    write_fixtures(&root2, &json!({"cases": [{"caseId": "X1"}]}));
    let mut env2 = cheat_env(root2, dummy_gw());
    let code2 = cheat_run(&["--list".to_string()], &mut env2);
    assert_eq!(code2, 2);
    assert!(env2.stderr[0].starts_with("fixtures 校验失败:"));
    assert!(env2.stderr[0].contains("caseId 须为 CD<n>"));
}

#[test]
fn cheat_run_dry_no_archive_and_error_archive() {
    let root = tmp_root("cheat-dry");
    write_fixtures(
        &root,
        &json!({"cases": [sample_case("CD1", "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "cheat")]}),
    );
    // Success dry: 2 ticks match anchor → no cd-run archive written.
    let ticks: Vec<JsVal> = (0..2).map(mk_tick).collect();
    let gw = FakeCheatGateway {
        ticks: vec![("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into(), 2, ticks.clone())],
        full: vec![],
        meta: vec![],
        first_buys: vec![],
        calls: Rc::new(RefCell::new(Vec::new())),
        fail_first_buys: None,
    };
    let calls = gw.calls.clone();
    let mut env = cheat_env(root.clone(), gw);
    let code = cheat_run(&["--dry".to_string()], &mut env);
    assert_eq!(code, 0, "stderr={:?}", env.stderr);
    assert!(calls.borrow().iter().any(|c| c == "pull:0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:2"));
    assert!(env.logs.iter().any(|l| l.contains("--dry：state 已组装（")), "logs={:?} stderr={:?}", env.logs, env.stderr);
    assert!(env.logs.iter().any(|l| l == "dry 组装完成：0 票存档（D3.5 判定层停产——PASS=链路跑通，无 verdict 对拍）"));
    let data_dir = root.join("scripts/cheat-detection/data");
    let arch_count = fs::read_dir(&data_dir)
        .map(|rd| {
            rd.flatten()
                .filter(|e| e.file_name().to_string_lossy().starts_with("cd-run-"))
                .count()
        })
        .unwrap_or(0);
    assert_eq!(arch_count, 0, "successful dry must not write cd-run archive");

    // Insufficient anchor → per-case error row → error archive written with dry:true.
    let gw2 = FakeCheatGateway {
        ticks: vec![("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into(), 2, vec![mk_tick(0)])],
        full: vec![],
        meta: vec![],
        first_buys: vec![],
        calls: Rc::new(RefCell::new(Vec::new())),
        fail_first_buys: None,
    };
    let mut env2 = cheat_env(root.clone(), gw2);
    let code2 = cheat_run(&["--dry".to_string()], &mut env2);
    assert_eq!(code2, 0);
    assert!(env2
        .stderr
        .iter()
        .any(|l| l.contains("锚截窗不足：锚=2 实际=1（fixture 过期/数据缺——宁停不冒充）")));
    let archives: Vec<PathBuf> = fs::read_dir(&data_dir)
        .unwrap()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.file_name().unwrap().to_string_lossy().starts_with("cd-run-"))
        .collect();
    assert_eq!(archives.len(), 1);
    let arch = richer_cli::tools_json::parse_ordered(&fs::read_to_string(&archives[0]).unwrap()).unwrap();
    assert!(matches!(richer_analysis::jsutil::prop(&arch, "dry"), JsVal::Bool(true)));
    let results = richer_analysis::jsutil::prop(&arch, "results");
    match results {
        JsVal::Array(a) => {
            assert_eq!(a.len(), 1);
            assert!(richer_analysis::jsutil::prop(&a[0], "error").js_truthy());
        }
        _ => panic!("results array missing"),
    }
}

#[test]
fn cheat_update_expect_populates_from_run_archive_and_baseline_unreachable() {
    let root = tmp_root("cheat-update");
    write_fixtures(
        &root,
        &json!({"cases": [sample_case("CD1", "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "cheat")]}),
    );
    // baseline-only archive (no caseId) cannot be matched (single-arg quirk).
    write_archive(
        &root,
        "cd-baseline-2025-01-01T00-00-00-000Z.json",
        &json!({"ranAt":"2025-01-01T00:00:00.000Z","results":[{"addr":"0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","interp":{"verdict":"healthy"}}]}),
    );
    let mut env = cheat_env(root.clone(), dummy_gw());
    let code = cheat_run(
        &["--update-expect".into(), "CD1".into(), "--because".into(), "CD1 裁定".into()],
        &mut env,
    );
    assert_eq!(code, 1);
    assert!(env.stderr[0].contains("CD1 无 run 存档判读——先跑一次 --only CD1 再更新"));

    // cd-run archive matches caseId; interp without verdict leaves expect.verdict preserved.
    write_archive(
        &root,
        "cd-run-2025-02-01T00-00-00-000Z.json",
        &json!({"ranAt":"2025-02-01T00:00:00.000Z","results":[{"caseId":"CD1","interp":{"phenomena":null,"extLevels":null,"activityLevel":null,"bundledDominance":null,"abnormalBehavior":null,"anchors":null}}]}),
    );
    let mut env2 = cheat_env(root.clone(), dummy_gw());
    let code2 = cheat_run(
        &["--update-expect".into(), "CD1".into(), "--because".into(), "CD1 裁定".into()],
        &mut env2,
    );
    assert_eq!(code2, 0, "stderr={:?}", env2.stderr);
    assert!(env2.logs.iter().any(|l| l.contains("CD1: expect 留痕更新（D3.5 机器不写 verdict——expect.verdict 人工改写：\"cheat\"）  because=CD1 裁定")));
    assert!(env2.logs.iter().any(|l| l.starts_with("fixtures 已写回 ")));
    let written = richer_cli::tools_json::parse_ordered(
        &fs::read_to_string(root.join("scripts/cheat-detection/fixtures.json")).unwrap(),
    )
    .unwrap();
    let cases = richer_analysis::jsutil::prop(&written, "cases");
    let c0 = match cases {
        JsVal::Array(a) => a[0].clone(),
        _ => panic!("cases"),
    };
    assert_eq!(richer_analysis::jsutil::prop(&c0, "expectBecause").js_to_string(), "CD1 裁定");
    let expect = richer_analysis::jsutil::prop(&c0, "expect");
    assert_eq!(richer_analysis::jsutil::prop(&expect, "verdict").js_to_string(), "cheat");
    // today = 2026-01-01 (clock 1767225600000 ms = 2026-01-01T00:00:00Z)
    assert_eq!(richer_analysis::jsutil::prop(&c0, "expectSince").js_to_string(), "2026-01-01");

    // --dry does not write.
    let before = fs::read_to_string(root.join("scripts/cheat-detection/fixtures.json")).unwrap();
    let mut env3 = cheat_env(root.clone(), dummy_gw());
    let code3 = cheat_run(
        &["--update-expect".into(), "CD1".into(), "--because".into(), "dry".into(), "--dry".into()],
        &mut env3,
    );
    assert_eq!(code3, 0);
    let after = fs::read_to_string(root.join("scripts/cheat-detection/fixtures.json")).unwrap();
    assert_eq!(before, after);
    // Missing --because → exit 2
    let mut env4 = cheat_env(root.clone(), dummy_gw());
    let code4 = cheat_run(&["--update-expect".into(), "CD1".into()], &mut env4);
    assert_eq!(code4, 2);
}

#[test]
fn cheat_experiment_dry_baseline_archive() {
    let root = tmp_root("cheat-exp");
    write_fixtures(
        &root,
        &json!({"cases": [sample_case("CD9", "0xcccccccccccccccccccccccccccccccccccccccc", "unclear")]}),
    );
    let token = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let ticks: Vec<JsVal> = (0..10).map(mk_tick).collect();
    let meta_rows = vec![scan_doc(
        "x",
        json!({"platform": "fourmeme", "block_time": "2026-01-01T00:00:00.000Z",
               "payload": {"symbol": "AAA", "name": "Aaa", "creator": "0xC", "txHash": "0x1", "totalSupply": 1000}}),
    )];
    let first_buys = vec![scan_doc(
        "x",
        json!({"token_address": token, "token_symbol": "AAA", "created_at": "2026-01-01T00:00:00.000Z"}),
    )];
    let gw = FakeCheatGateway {
        ticks: vec![],
        full: vec![(token.to_string(), ticks)],
        meta: vec![(token.to_string(), meta_rows)],
        first_buys,
        calls: Rc::new(RefCell::new(Vec::new())),
        fail_first_buys: None,
    };
    let mut env = cheat_env(root.clone(), gw);
    let code = cheat_run(
        &["--experiment".into(), "exp-12345678-abcd".into(), "--dry".into()],
        &mut env,
    );
    assert_eq!(code, 0, "stderr={:?} logs={:?}", env.stderr, env.logs);
    assert!(env.logs[0].starts_with("实验 exp-12345678-abcd：1 票有成功买入"));
    assert!(env.logs.iter().any(|l| l.contains("基线存档：")));
    assert!(env.logs.iter().any(|l| l == "活跃度档分布：dry=1"), "logs={:?} stderr={:?}", env.logs, env.stderr);
    let data_dir = root.join("scripts/cheat-detection/data");
    let files: Vec<String> = fs::read_dir(&data_dir)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    let arch_name = files
        .iter()
        .find(|f| f.starts_with("cd-baseline-exp-1234-"))
        .unwrap();
    assert!(!files.is_empty());
    let arch = richer_cli::tools_json::parse_ordered(
        &fs::read_to_string(data_dir.join(arch_name)).unwrap(),
    )
    .unwrap();
    assert_eq!(
        prop(&arch, "experimentId").js_to_string(),
        "exp-12345678-abcd"
    );
    assert_eq!(prop(&arch, "dry"), JsVal::Bool(true));
    let results = prop(&arch, "results");
    let r0 = match results {
        JsVal::Array(a) => a[0].clone(),
        _ => panic!("results"),
    };
    let digest = prop(&r0, "digest");
    for k in [
        "totalBuyBnb", "totalSellBnb", "buyN", "sellN", "walletCount", "top1BuyPct",
        "top2BuyPct", "routerPct", "unresolvedSenderTickCount", "churn60sWalletCount",
        "sameBlockClusterCount", "equalClusterCount", "sameBlockHoldPct", "equalBandHoldPct",
        "top1HoldSupplyPct", "top1HoldCircPct", "ticksPerMin", "avgTradeBnb", "maxGapSec",
        "idlePct", "activityLevel", "activityCv", "activityUneven", "famousHoldPct",
        "famousTop1Pct", "famousFollowerPct", "famousDominancePct", "famousDominanceLevel",
        "spike", "priceArc",
    ] {
        assert!(
            matches!(digest.own_entries().iter().find(|(x, _)| x == k), Some(_)),
            "digest missing key {}",
            k
        );
    }
    assert!(prop(&r0, "dry").js_truthy(), "entry dry flag");
}

#[test]
fn cheat_replay_distribution_and_show() {
    let root = tmp_root("cheat-replay");
    write_fixtures(
        &root,
        &json!({"cases": [sample_case("CD1", "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "cheat")]}),
    );
    // Extract a real answersRaw object from the existing analysis fixture.
    let mapper_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/analysis/cheat/mapper_observation.json");
    let mapper = richer_cli::tools_json::parse_ordered(&fs::read_to_string(mapper_path).unwrap()).unwrap();
    let answers = {
        let fixtures = richer_analysis::jsutil::prop(&mapper, "fixtures");
        let op = match fixtures {
            JsVal::Array(a) => richer_analysis::jsutil::prop(&a[0], "ops"),
            _ => panic!("fixtures"),
        };
        let input = match op {
            JsVal::Array(a) => a
                .iter()
                .find(|o| richer_analysis::jsutil::prop(o, "op").js_to_string() == "mapper.buildObservation")
                .map(|o| richer_analysis::jsutil::prop(o, "input"))
                .unwrap(),
            _ => panic!("ops"),
        };
        richer_analysis::jsutil::prop(&input, "answers")
    };
    let answers_json = serde_json::from_str::<Value>(&answers.js_json_stringify()).unwrap();
    write_archive(
        &root,
        "cd-run-2026-01-02T00-00-00-000Z.json",
        &json!({
            "ranAt":"2026-01-02T00:00:00.000Z","questionVersion":"D3.81","dry":false,
            "results":[
                {"caseId":"CD1","answersRaw": answers_json, "anchors": null},
                {"caseId":"CD1","dry":true},
                {"caseId":"CD1"}
            ]
        }),
    );
    let mut env = cheat_env(root.clone(), dummy_gw());
    let code = cheat_run(
        &["--replay".into(), "cd-run-2026-01-02T00-00-00-000Z.json".into(), "--show".into(), "CD1".into()],
        &mut env,
    );
    assert_eq!(code, 0, "stderr={:?}", env.stderr);
    assert!(env.logs[0].starts_with("存档: "));
    assert!(env.logs[0].contains("questionVersion=D3.81"));
    assert!(env.logs.iter().any(|l| l.contains("⚠ 1 行无 answersRaw（旧版存档）——已跳过")));
    assert!(env.logs.iter().any(|l| l.starts_with("== 现象档位×人工裁定类分布")));
    assert!(env.logs.iter().any(|l| l.starts_with("== 活跃度档×人工裁定类分布")));
    assert!(env.logs.iter().any(|l| l.starts_with("== 捆绑主导度档×人工裁定类分布")));
    assert!(env.logs.iter().any(|l| l == "== CD1 观测明细 =="));
    assert!(env.logs.iter().any(|l| l.contains("人工裁定=cheat")));
    // --show missing → exit 2
    let mut env2 = cheat_env(root.clone(), dummy_gw());
    let code2 = cheat_run(&["--replay".into(), "cd-run-2026-01-02T00-00-00-000Z.json".into(), "--show".into(), "CD404".into()], &mut env2);
    assert_eq!(code2, 2);
    // data/ dir missing → JS readdirSync ENOENT uncaught exit 1 (N5⑤)
    let root3 = tmp_root("cheat-replay-empty");
    write_fixtures(&root3, &json!({"cases": [sample_case("CD1", "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "cheat")]}));
    let mut env3 = cheat_env(root3.clone(), dummy_gw());
    let code3 = cheat_run(&["--replay".into()], &mut env3);
    assert_eq!(code3, 1);
    // data/ dir exists but no cd-run archive → exit 2
    fs::create_dir_all(root3.join("scripts/cheat-detection/data")).unwrap();
    let mut env4 = cheat_env(root3, dummy_gw());
    let code4 = cheat_run(&["--replay".into()], &mut env4);
    assert_eq!(code4, 2);
}

#[test]
fn cheat_non_ascii_fixtures_validate_exit2() {
    let root = tmp_root("cheat-nonascii");
    write_fixtures(
        &root,
        &json!({"cases": [
            {"caseId":"C€","symbol":"S","addr":"0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","anchor":{"tickCount":1},"expect":{"verdict":"cheat"},"expectSince":"s","expectBecause":"b"}
        ]}),
    );
    let mut env = cheat_env(root.clone(), dummy_gw());
    let code = cheat_run(&["--list".to_string()], &mut env);
    assert_eq!(code, 2);
    assert!(env.stderr[0].contains("fixtures 校验失败:"));
    assert!(env.stderr[0].contains("caseId 须为 CD<n>"));
    write_fixtures(
        &root,
        &json!({"cases": [
            {"caseId":"CD1","symbol":"S","addr":format!("é{}", "a".repeat(40)),"anchor":{"tickCount":1},"expect":{"verdict":"cheat"},"expectSince":"s","expectBecause":"b"}
        ]}),
    );
    let mut env2 = cheat_env(root.clone(), dummy_gw());
    let code2 = cheat_run(&["--list".to_string()], &mut env2);
    assert_eq!(code2, 2);
    assert!(env2.stderr[0].contains("addr 须为 0x+40hex"));
    // run mode (dry) also validates first → exit 2, no panic
    let mut env3 = cheat_env(root, dummy_gw());
    let code3 = cheat_run(&["--dry".to_string()], &mut env3);
    assert_eq!(code3, 2);
}

#[test]
fn cheat_list_precedence_and_meta_error_and_undefined_verdict() {
    let root = tmp_root("cheat-prec");
    write_fixtures(
        &root,
        &json!({"cases": [
            {"caseId":"CD1","symbol":"S","addr":"0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","anchor":{"tickCount":1},"expect":{"cheatProbGte":5},"expectSince":"s","expectBecause":"b"}
        ]}),
    );
    // --list wins over non-dry --experiment / --add (JS main order)
    let mut env = cheat_env(root.clone(), dummy_gw());
    let code = cheat_run(
        &["--list".into(), "--experiment".into(), "exp1".into()],
        &mut env,
    );
    assert_eq!(code, 0, "stderr={:?}", env.stderr);
    assert_eq!(env.logs[0], "作弊盘回归集共 1 票：");
    let mut env2 = cheat_env(root.clone(), dummy_gw());
    let code2 = cheat_run(
        &["--list".into(), "--add".into(), "0xabc".into(), "--case".into(), "CD2".into(), "--note".into(), "n".into()],
        &mut env2,
    );
    assert_eq!(code2, 0);

    // --update-expect with missing old expect.verdict → JSON.stringify(undefined) → "undefined"
    write_archive(
        &root,
        "cd-run-2026-01-03T00-00-00-000Z.json",
        &json!({"ranAt":"2026-01-03T00:00:00Z","results":[{"caseId":"CD1","interp":{"phenomena":null,"extLevels":null,"activityLevel":null,"bundledDominance":null,"abnormalBehavior":null,"anchors":null}}]}),
    );
    let mut env3 = cheat_env(root.clone(), dummy_gw());
    let code3 = cheat_run(
        &["--update-expect".into(), "CD1".into(), "--because".into(), "b".into()],
        &mut env3,
    );
    assert_eq!(code3, 0, "stderr={:?}", env3.stderr);
    assert!(env3.logs[0].contains("expect.verdict 人工改写：undefined"));

    // loadTokenMeta gateway error prefix wss_events 查询失败
    struct ErrMetaGw;
    impl CheatGateway for ErrMetaGw {
        fn pull_ticks_to_anchor(&mut self, _t: &str, _n: usize) -> Result<Vec<JsVal>, String> {
            Ok((0..2).map(mk_tick).collect())
        }
        fn pull_full(&mut self, _t: &str) -> Result<Vec<JsVal>, String> { Ok(vec![]) }
        fn load_token_meta_rows(&mut self, _t: &str) -> Result<Vec<JsVal>, String> {
            Err("meta boom".into())
        }
        fn fetch_first_buys(&mut self, _e: &str) -> Result<Vec<JsVal>, String> { Ok(vec![]) }
    }
    write_fixtures(
        &root,
        &json!({"cases": [sample_case("CD1", "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "cheat")]}),
    );
    let clock: Rc<dyn Clock> = Rc::new(FixedClock::new(1_767_225_600_000.0));
    let mut env4 = CheatEnv::new(root.clone(), clock, Box::new(ErrMetaGw));
    let code4 = cheat_run(&["--dry".to_string()], &mut env4);
    assert_eq!(code4, 0);
    assert!(
        env4.stderr.iter().any(|l| l.contains("wss_events 查询失败: meta boom")),
        "stderr={:?}",
        env4.stderr
    );
}
