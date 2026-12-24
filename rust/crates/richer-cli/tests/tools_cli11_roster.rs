//! M3-T13 roster tools coverage: pure JS-oracle fixture parity
//! (`roster_pure.json`), `build-sybil-clusters` CLI gz cache → roster file
//! (commit / generatedAt stability / protocol lines), and
//! `build-machine-wallets-roster` CLI via injected fake gateway. Zero DB/network.

use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use richer_analysis::jsutil::{jval, prop};
use richer_analysis::roster::{
    build_clusters_from_pairs, build_roster, check_sanity_gate, diff_rosters, semantic_roster_key,
    with_stable_generated_at, RosterOpts, SanityInputs, SybilOpts,
};
use richer_backtest::gzip::gzip;
use richer_cli::daily_tools::{
    run_build_machine_wallets_roster, run_build_sybil_clusters, MachineRosterEnv,
    MachineRosterGateway, SybilEnv,
};
use richer_cli::tools_json::parse_ordered;
use richer_core::compare::{compare_json, CompareOptions};
use richer_core::{Clock, FixedClock};
use richer_strategy::JsVal;
use serde_json::Value;

fn tools_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/tools")
}

fn tmp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "richer-roster-{}-{}-{}",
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

fn as_array(v: &JsVal) -> Vec<JsVal> {
    match v {
        JsVal::Array(a) => (**a).clone(),
        _ => Vec::new(),
    }
}

fn num_or(v: &JsVal, default: f64) -> f64 {
    match v {
        JsVal::Undefined => default,
        other => other.js_to_number(),
    }
}

fn str_or(v: &JsVal, default: &str) -> String {
    match v {
        JsVal::Undefined => default.to_string(),
        other => other.js_to_string(),
    }
}

fn opt_obj<'a>(v: &'a JsVal) -> &'a JsVal {
    v
}

#[test]
fn roster_pure_fixture_parity() {
    let text = fs::read_to_string(tools_dir().join("roster_pure.json")).unwrap();
    let doc = parse_ordered(&text).unwrap();
    let ops = as_array(&prop(&doc, "ops"));
    assert_eq!(ops.len(), 40);
    let cmp = CompareOptions { max_diffs: 10, ..CompareOptions::default() };
    for op in &ops {
        let op_name = prop(op, "op").js_to_string();
        let expect_id = prop(op, "expectId").js_to_string();
        let input = prop(op, "input");
        let expected = prop(op, "expect");
        let got: JsVal = match op_name.as_str() {
            "sybil.buildClustersFromPairs" => {
                let pairs = as_array(&prop(&input, "pairs"));
                let wallets_v = prop(&input, "wallets");
                let wallets_opt = if matches!(wallets_v, JsVal::Null | JsVal::Undefined) {
                    None
                } else {
                    Some(wallets_v.clone())
                };
                let o = prop(&input, "opts");
                let opts = SybilOpts {
                    edge_mode: str_or(&prop(&o, "edgeMode"), "and"),
                    co_thr: num_or(&prop(&o, "coThr"), 50.0),
                    ratio: num_or(&prop(&o, "ratio"), 0.5),
                    and_ratio: num_or(&prop(&o, "andRatio"), 0.7),
                    min_size: num_or(&prop(&o, "minSize"), 3.0),
                    tier2_co: num_or(&prop(&o, "tier2Co"), 20.0),
                    tier2_ratio: num_or(&prop(&o, "tier2Ratio"), 0.85),
                    tier2_and_ratio: num_or(&prop(&o, "tier2AndRatio"), 0.85),
                    dist_tokens: num_or(&prop(&o, "distTokens"), 50.0),
                };
                build_clusters_from_pairs(&pairs, wallets_opt.as_ref(), &opts).to_jsval()
            }
            "roster.semanticRosterKey" => {
                let obj = prop(&input, "obj");
                JsVal::str(semantic_roster_key(&obj))
            }
            "roster.withStableGeneratedAt" => {
                let prev_v = prop(&input, "prev");
                let prev_opt = if matches!(prev_v, JsVal::Null | JsVal::Undefined) {
                    None
                } else {
                    Some(prev_v)
                };
                let next = prop(&input, "next");
                let now_iso = prop(&input, "nowIso").js_to_string();
                with_stable_generated_at(prev_opt.as_ref(), &next, &now_iso)
            }
            "roster.diffRosters" => {
                let prev_v = prop(&input, "prev");
                let prev_opt = if matches!(prev_v, JsVal::Null | JsVal::Undefined) {
                    None
                } else {
                    Some(prev_v)
                };
                let next = prop(&input, "next");
                diff_rosters(prev_opt.as_ref(), &next)
            }
            "roster.checkSanityGate" => {
                let prev_v = prop(&input, "prev");
                let prev_opt = if matches!(prev_v, JsVal::Null | JsVal::Undefined) {
                    None
                } else {
                    Some(prev_v)
                };
                let next = prop(&input, "next");
                let scan_v = prop(&input, "scan");
                let scan_opt = if matches!(scan_v, JsVal::Null | JsVal::Undefined) {
                    None
                } else {
                    Some(scan_v)
                };
                let build_v = prop(&input, "build");
                let build_opt = if matches!(build_v, JsVal::Null | JsVal::Undefined) {
                    None
                } else {
                    Some(build_v)
                };
                let limits_v = prop(&input, "limits");
                let limits_opt = if matches!(limits_v, JsVal::Null | JsVal::Undefined) {
                    None
                } else {
                    Some(limits_v)
                };
                check_sanity_gate(&SanityInputs {
                    prev: prev_opt.as_ref(),
                    next: &next,
                    scan: scan_opt.as_ref(),
                    build: build_opt.as_ref(),
                    limits: limits_opt.as_ref(),
                })
            }
            "roster.buildRoster" => {
                let pairs_arr = as_array(&prop(&input, "pairs"));
                let mut pairs: Vec<(String, JsVal)> = Vec::new();
                for pr in pairs_arr {
                    if let JsVal::Array(kv) = pr {
                        if kv.len() >= 2 {
                            pairs.push((kv[0].js_to_string(), kv[1].clone()));
                        }
                    }
                }
                let opts_v = prop(&input, "opts");
                let o = opt_obj(&opts_v);
                let defaults = RosterOpts::default();
                let orphan_v = prop(o, "orphanRescue");
                let opts = RosterOpts {
                    co_thr: num_or(&prop(o, "coThr"), 0.0 / 0.0),
                    sell_sync_thr: num_or(&prop(o, "sellSyncThr"), 0.0 / 0.0),
                    even_thr: num_or(&prop(o, "evenThr"), 0.0 / 0.0),
                    min_followers: num_or(&prop(o, "minFollowers"), 0.0 / 0.0),
                    member_needs_leader: prop(o, "memberNeedsLeader").js_truthy(),
                    orphan_rescue: if matches!(orphan_v, JsVal::Undefined) {
                        defaults.orphan_rescue
                    } else {
                        orphan_v.js_truthy()
                    },
                    extreme_co: num_or(&prop(o, "extremeCo"), defaults.extreme_co),
                    extreme_ratio: num_or(&prop(o, "extremeRatio"), defaults.extreme_ratio),
                    rescue_hops: num_or(&prop(o, "rescueHops"), defaults.rescue_hops),
                };
                let r = build_roster(&pairs, &opts);
                JsVal::object_pairs([
                    ("wallets", JsVal::array(r.wallets)),
                    (
                        "rescued",
                        JsVal::array(r.rescued.iter().map(|w| JsVal::str(w.clone())).collect()),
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

// ───────────────────────────── sybil CLI ─────────────────────────────

/// Exact `config/rosters/sybil-clusters.json` bytes (JS JSON.stringify(out,
/// null, 1) + "\n") for the known `pairs_payload(14, true)` fixture at the
/// fixed clock; note text is byte-identical to
/// `scripts/build-sybil-clusters.cjs:243-249` (QA B2).
const EXPECTED_SYBIL_NOTE: &str = "sybil 大簇（用户裁定 2026-10-20 乌龟案 + 2026-10-26 0x2fe5 团伙案；2026-12-22 边判据收紧为双边 AND）：edgeMode=and；一档强边(co>=50 且 同步卖与等额镜像均达线) + 二档强边(co>=20 且 两比均达线，新批次补盲) + 分发号通道(零买入纯卖 tokens>=50，pair 域结构性隐身) 连通分量 size>=3——FA 因子 sybilClusterHolderCircPct 原料（簇内钱包合计净持仓÷流通×100）。独立于 copy-wallet-roster.json（主名单 memberNeedsLeader 剪掉的闭环小簇在此补齐）；size=2 镜像对（铁指纹）走 sybil-clusters-manual.json 人工锚定（FA loader 合并，本脚本不覆盖）；维护=scripts/daily-model-update 例行流程 step5（14 天重扫 → 本脚本 --commit → 自动 commit/push）。";

const EXPECTED_SYBIL_ROSTER: &str = r#"{
 "version": 1,
 "generatedAt": "2026-01-01T00:00:00.000Z",
 "note": "sybil 大簇（用户裁定 2026-10-20 乌龟案 + 2026-10-26 0x2fe5 团伙案；2026-12-22 边判据收紧为双边 AND）：edgeMode=and；一档强边(co>=50 且 同步卖与等额镜像均达线) + 二档强边(co>=20 且 两比均达线，新批次补盲) + 分发号通道(零买入纯卖 tokens>=50，pair 域结构性隐身) 连通分量 size>=3——FA 因子 sybilClusterHolderCircPct 原料（簇内钱包合计净持仓÷流通×100）。独立于 copy-wallet-roster.json（主名单 memberNeedsLeader 剪掉的闭环小簇在此补齐）；size=2 镜像对（铁指纹）走 sybil-clusters-manual.json 人工锚定（FA loader 合并，本脚本不覆盖）；维护=scripts/daily-model-update 例行流程 step5（14 天重扫 → 本脚本 --commit → 自动 commit/push）。",
 "params": {
  "edgeMode": "and",
  "coThr": 50,
  "ratio": 0.5,
  "andRatio": 0.7,
  "minSize": 3,
  "tier2Co": 20,
  "tier2Ratio": 0.85,
  "tier2AndRatio": 0.85,
  "distTokens": 50,
  "source": "copy-trade-pairs.json.gz",
  "sourceDays": 14
 },
 "clusters": [
  {
   "id": 0,
   "size": 4,
   "maxCo": 116,
   "pairs": 6,
   "wallets": [
    "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "0xcccccccccccccccccccccccccccccccccccccccc",
    "0xdddddddddddddddddddddddddddddddddddddddd"
   ]
  }
 ],
 "distributors": [
  "0xaaaa"
 ],
 "wallets": [
  "0xaaaa",
  "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "0xcccccccccccccccccccccccccccccccccccccccc",
  "0xdddddddddddddddddddddddddddddddddddddddd"
 ]
}
"#;


const A: &str = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B: &str = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const C: &str = "0xcccccccccccccccccccccccccccccccccccccccc";
const D: &str = "0xdddddddddddddddddddddddddddddddddddddddd";

fn write_pairs_gz(root: &Path, payload: &Value) {
    let dir = root.join("data/offline-cache");
    fs::create_dir_all(&dir).unwrap();
    let text = serde_json::to_string(payload).unwrap();
    fs::write(dir.join("copy-trade-pairs.json.gz"), gzip(text.as_bytes())).unwrap();
}

fn pairs_payload(days: Option<f64>, with_wallets: bool) -> Value {
    let mut meta = serde_json::json!({});
    if let Some(d) = days {
        meta["days"] = serde_json::json!(d);
    }
    if with_wallets {
        meta["wallets"] = serde_json::json!({
            "0xaaaa": {"buys": 0, "sells": 3, "tokens": 60},
            "0xbbbb": {"buys": 1, "sells": 3, "tokens": 60}
        });
    }
    let pk = |a: &str, b: &str| if a < b { format!("{}|{}", a, b) } else { format!("{}|{}", b, a) };
    serde_json::json!({
        "meta": meta,
        "pairs": [
            {"k": pk(A, B), "co": 116, "sellSync": 84, "even": 88},
            {"k": pk(A, C), "co": 116, "sellSync": 84, "even": 88},
            {"k": pk(A, D), "co": 116, "sellSync": 84, "even": 88},
            {"k": pk(B, C), "co": 116, "sellSync": 84, "even": 88},
            {"k": pk(B, D), "co": 116, "sellSync": 84, "even": 88},
            {"k": pk(C, D), "co": 116, "sellSync": 84, "even": 88}
        ]
    })
}

fn fixed_clock_at(ms: f64) -> Rc<dyn Clock> {
    Rc::new(FixedClock::new(ms))
}

#[test]
fn sybil_cli_dry_commit_and_stable_generated_at() {
    let root = tmp_dir("sybil");
    fs::create_dir_all(root.join("config/rosters")).unwrap();
    write_pairs_gz(&root, &pairs_payload(Some(14.0), true));
    // dry-run
    let mut env = SybilEnv::new(root.clone(), fixed_clock_at(1767225600000.0));
    let code = run_build_sybil_clusters(&[], &mut env);
    assert_eq!(code, 0, "{:?}", env.stderr);
    let out = env.logs.join("\n");
    assert!(out.contains("pair 缓存: 6 条（days=14，wallets 统计 2 个）"), "{out}");
    assert!(out.contains("判据模式: edgeMode=and (一档两比>=0.7 / 二档两比>=0.85)"), "{out}");
    assert!(out.contains("一档强边(co>=50 且 同步卖>=0.7 且 等额>=0.7): 6 条"), "{out}");
    assert!(out.contains("二档强边(co>=20 且 同步卖>=0.85 且 等额>=0.85): 0 条"), "{out}");
    assert!(out.contains("分发号(零买入纯卖 tokens>=50): 1 个"), "{out}");
    assert!(out.contains("大簇(size>=3): 1 个，钱包并集（含分发号）5 个"), "{out}");
    assert!(out.contains("簇大小分布: 4:1"), "{out}");
    assert!(out.contains("Top10 簇:"), "{out}");
    assert!(out.contains("乌龟案探针 0x371903abb32f5f69b536b77495e92adedfea25da: 未命中"), "{out}");
    assert!(out.contains("0x2fe5 分发号探针 0x7154c0de04431c41a97d0f3770d8a31dad4c2022: 未命中"), "{out}");
    assert!(out.contains("（未写文件；加 --commit 写入）"), "{out}");
    let cache = root.join("config/rosters/sybil-clusters.json");
    assert!(!cache.exists());
    // protocol parse anchor (daily parse.js)
    let parsed = richer_cli::daily_parse::parse_sybil_build_run(&out);
    assert_eq!(parsed["cache_pairs"], 6, "{parsed}");
    assert_eq!(parsed["source_days"], 14, "{parsed}");
    assert_eq!(parsed["edge_mode"], "and", "{parsed}");
    assert_eq!(parsed["tier1_edges"], 6, "{parsed}");
    assert_eq!(parsed["clusters"], 1, "{parsed}");
    assert_eq!(parsed["wallets"], 5, "{parsed}");
    // commit
    let mut env2 = SybilEnv::new(root.clone(), fixed_clock_at(1767225600000.0));
    let code2 = run_build_sybil_clusters(&["--commit".into()], &mut env2);
    assert_eq!(code2, 0, "{:?}", env2.stderr);
    assert!(env2.logs.join("\n").contains("已写入"), "{:?}", env2.logs);
    let text = fs::read_to_string(&cache).unwrap();
    assert!(text.ends_with('\n'));
    let doc: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(doc["note"], EXPECTED_SYBIL_NOTE);
    assert_eq!(text, EXPECTED_SYBIL_ROSTER);
    assert_eq!(doc["version"], 1);
    assert_eq!(doc["generatedAt"], "2026-01-01T00:00:00.000Z");
    assert_eq!(doc["params"]["edgeMode"], "and");
    assert_eq!(doc["params"]["sourceDays"], 14);
    assert_eq!(doc["clusters"].as_array().unwrap().len(), 1);
    assert_eq!(doc["clusters"][0]["size"], 4);
    assert_eq!(doc["clusters"][0]["maxCo"], 116);
    assert_eq!(doc["clusters"][0]["pairs"], 6);
    assert_eq!(doc["distributors"], serde_json::json!(["0xaaaa"]));
    assert_eq!(doc["wallets"].as_array().unwrap().len(), 5);
    // commit again with later clock, same semantics → keep generatedAt
    let mut env3 = SybilEnv::new(root.clone(), fixed_clock_at(1767312000000.0));
    let code3 = run_build_sybil_clusters(&["--commit".into()], &mut env3);
    assert_eq!(code3, 0, "{:?}", env3.stderr);
    assert!(env3.logs.join("\n").contains("保留原 generatedAt=2026-01-01T00:00:00.000Z"), "{:?}", env3.logs);
    let doc2: Value = serde_json::from_str(&fs::read_to_string(&cache).unwrap()).unwrap();
    assert_eq!(doc2["generatedAt"], "2026-01-01T00:00:00.000Z");
    // OR mode changes params → new generatedAt
    let mut env4 = SybilEnv::new(root.clone(), fixed_clock_at(1767312000000.0));
    let code4 = run_build_sybil_clusters(&["--commit".into(), "--edge-mode".into(), "or".into()], &mut env4);
    assert_eq!(code4, 0, "{:?}", env4.stderr);
    let doc3: Value = serde_json::from_str(&fs::read_to_string(&cache).unwrap()).unwrap();
    assert_eq!(doc3["generatedAt"], "2026-01-02T00:00:00.000Z");
    assert_eq!(doc3["params"]["edgeMode"], "or");
}

#[test]
fn sybil_cli_errors_and_old_cache() {
    let root = tmp_dir("sybilerr");
    // missing cache
    let mut env = SybilEnv::new(root.clone(), fixed_clock_at(1767225600000.0));
    assert_eq!(run_build_sybil_clusters(&[], &mut env), 1);
    assert!(env.stderr[0].contains("pair 缓存不存在："));
    // invalid edge mode
    let mut env2 = SybilEnv::new(root.clone(), fixed_clock_at(1767225600000.0));
    assert_eq!(
        run_build_sybil_clusters(&["--edge-mode".into(), "x".into()], &mut env2),
        1
    );
    assert_eq!(env2.stderr, vec!["--edge-mode 只支持 and|or（收到 x）".to_string()]);
    // empty pairs
    write_pairs_gz(&root, &serde_json::json!({"meta": {}, "pairs": []}));
    let mut env3 = SybilEnv::new(root.clone(), fixed_clock_at(1767225600000.0));
    assert_eq!(run_build_sybil_clusters(&[], &mut env3), 1);
    assert_eq!(env3.stderr, vec!["pair 缓存为空（pairs 缺失/非数组）".to_string()]);
    // old cache without meta.wallets
    write_pairs_gz(&root, &pairs_payload(None, false));
    let mut env4 = SybilEnv::new(root.clone(), fixed_clock_at(1767225600000.0));
    assert_eq!(run_build_sybil_clusters(&[], &mut env4), 0, "{:?}", env4.stderr);
    let out = env4.logs.join("\n");
    assert!(out.contains("[警告] pair 缓存无 meta.wallets（老缓存）"), "{out}");
    assert!(out.contains("pair 缓存: 6 条（days=?，wallets 统计 无（老缓存））"), "{out}");
    assert!(out.contains("分发号(零买入纯卖 tokens>=50): 0 个"), "{out}");
}

// ───────────────────────────── machine roster CLI ─────────────────────────────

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
                Some(a) => prop(r, "address").js_to_string().as_str() > a,
                None => true,
            })
            .cloned()
            .collect();
        rows.truncate(limit);
        Ok(rows)
    }
}

fn prof(addr: &str, tags: Vec<&str>) -> JsVal {
    JsVal::object_pairs([
        ("address", JsVal::str(addr)),
        (
            "tags",
            JsVal::array(tags.into_iter().map(JsVal::str).collect()),
        ),
    ])
}

#[test]
fn machine_roster_cli_dry_write_version_and_pagination() {
    let root = tmp_dir("machine");
    fs::create_dir_all(root.join("config/rosters")).unwrap();
    let w1 = "0x1111111111111111111111111111111111111111";
    let w2 = "0x2222222222222222222222222222222222222222";
    let w3 = "0x3333333333333333333333333333333333333333";
    let gw = FakeMachineGw {
        rows: vec![
            prof(&w1.to_uppercase().replace("0X", "0x"), vec!["arbitrager", "other"]),
            prof(w2, vec!["sandwich_bot"]),
            prof(w3, vec!["wash_trader"]),
        ],
        pages: 0,
    };
    let clock = fixed_clock_at(1767225600000.0);
    let mut env = MachineRosterEnv::with_gateway(root.clone(), clock.clone(), Box::new(gw));
    let code = run_build_machine_wallets_roster(&[], &mut env);
    assert_eq!(code, 0, "{:?}", env.stderr);
    let out = env.logs.join("\n");
    assert!(out.contains(&format!(
        "tableRows=3 tags={{arbitrager,sandwich_bot}} wallets=2 | prev=无 added=2 removed=0"
    )), "{out}");
    assert!(out.contains("本快照 2026-01-01 生成 2 址静态快照"), "{out}");
    assert!(out.contains("[dry] 未写文件（加 --write 写入）"), "{out}");
    let roster = root.join("config/rosters/machine-wallets.json");
    assert!(!roster.exists());
    // write
    let gw2 = FakeMachineGw {
        rows: vec![
            prof(w1, vec!["arbitrager"]),
            prof(w2, vec!["sandwich_bot"]),
            prof(w3, vec!["wash_trader"]),
        ],
        pages: 0,
    };
    let mut env2 = MachineRosterEnv::with_gateway(root.clone(), clock.clone(), Box::new(gw2));
    let code2 = run_build_machine_wallets_roster(&["--write".into()], &mut env2);
    assert_eq!(code2, 0, "{:?}", env2.stderr);
    assert!(env2.logs.join("\n").contains("WROTE "), "{:?}", env2.logs);
    let doc: Value = serde_json::from_str(&fs::read_to_string(&roster).unwrap()).unwrap();
    assert_eq!(doc["version"], 1);
    assert_eq!(doc["wallets"], serde_json::json!([w1, w2]));
    assert!(doc["note"].as_str().unwrap().contains("本快照 2026-01-01 生成 2 址静态快照"));
    // second write: prev version 1 → 2; remove w2, add w3 (invalid tags? use w3 with arbitrager)
    let w4 = "0x4444444444444444444444444444444444444444";
    let gw3 = FakeMachineGw {
        rows: vec![prof(w1, vec!["arbitrager"]), prof(w4, vec!["sandwich_bot"])],
        pages: 0,
    };
    let mut env3 = MachineRosterEnv::with_gateway(root.clone(), clock.clone(), Box::new(gw3));
    let code3 = run_build_machine_wallets_roster(
        &["--write".into(), "--date".into(), "2026-12-16".into()],
        &mut env3,
    );
    assert_eq!(code3, 0, "{:?}", env3.stderr);
    let out3 = env3.logs.join("\n");
    assert!(out3.contains("wallets=2 | prev=1 (2址) added=1 removed=1"), "{out3}");
    assert!(out3.contains("本快照 2026-12-16 生成 2 址静态快照"), "{out3}");
    let doc3: Value = serde_json::from_str(&fs::read_to_string(&roster).unwrap()).unwrap();
    assert_eq!(doc3["version"], 2);
    assert_eq!(doc3["wallets"], serde_json::json!([w1, w4]));
    // explicit version
    let gw4 = FakeMachineGw {
        rows: vec![prof(w1, vec!["arbitrager"])],
        pages: 0,
    };
    let mut env4 = MachineRosterEnv::with_gateway(root.clone(), clock.clone(), Box::new(gw4));
    let code4 = run_build_machine_wallets_roster(
        &["--write".into(), "--version".into(), "9".into()],
        &mut env4,
    );
    assert_eq!(code4, 0, "{:?}", env4.stderr);
    let doc4: Value = serde_json::from_str(&fs::read_to_string(&roster).unwrap()).unwrap();
    assert_eq!(doc4["version"], 9);
}

#[test]
fn machine_roster_cli_invalid_addr_and_pagination() {
    let root = tmp_dir("machinebad");
    let gw = FakeMachineGw {
        rows: vec![prof("0xNOTANADDRESS", vec!["arbitrager"])],
        pages: 0,
    };
    let clock = fixed_clock_at(1767225600000.0);
    let mut env = MachineRosterEnv::with_gateway(root.clone(), clock.clone(), Box::new(gw));
    let code = run_build_machine_wallets_roster(&[], &mut env);
    assert_eq!(code, 1);
    assert!(env.stderr[0].starts_with("FATAL 名单含非法地址 1 个: 0xnotanaddress"), "{:?}", env.stderr);

    // pagination: 1001 rows → two pages
    let mut rows = Vec::new();
    for i in 0..1001 {
        let addr = format!("0x{:040x}", i + 1);
        rows.push(prof(&addr, vec!["arbitrager"]));
    }
    let gw2 = FakeMachineGw { rows, pages: 0 };
    let mut env2 = MachineRosterEnv::with_gateway(root.clone(), clock, Box::new(gw2));
    let code2 = run_build_machine_wallets_roster(&[], &mut env2);
    assert_eq!(code2, 0, "{:?}", env2.stderr);
    let out = env2.logs.join("\n");
    assert!(out.contains("tableRows=1001"), "{out}");
    assert!(out.contains("wallets=1001"), "{out}");
}
