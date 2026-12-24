//! M3-T13 daily/roster tools:
//! - `build-sybil-clusters` (`scripts/build-sybil-clusters.cjs`; reads gz pair
//!   cache, prints protocol lines anchored by daily `parse.js`, writes
//!   `config/rosters/sybil-clusters.json` on `--commit` with generatedAt
//!   stability).
//! - `build-machine-wallets-roster` (`scripts/build-machine-wallets-roster.cjs`;
//!   DB via injected [`MachineRosterGateway`], writes
//!   `config/rosters/machine-wallets.json` on `--write`).
//!
//! Pure cluster/roster algorithms live in `richer_analysis::roster`.

use std::fs;
use std::path::PathBuf;
use std::rc::Rc;

use richer_analysis::jsutil::prop;
use richer_analysis::jstime::to_iso_string;
use richer_analysis::roster::{
    build_clusters_from_pairs, build_sybil_out_clusters, with_stable_generated_at, SybilOpts,
};
use richer_backtest::gzip::gunzip;
use richer_core::jsnum;
use richer_core::Clock;
use richer_core::SystemClock;
use richer_strategy::JsVal;

use crate::tools_json::{parse_ordered, pretty_stringify_indent};

fn js_num_str(x: f64) -> String {
    jsnum::number_to_string(x)
}

fn utf16_slice(s: &str, start: usize, end: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    let a = start.min(units.len());
    let b = end.min(units.len());
    if b <= a {
        return String::new();
    }
    String::from_utf16_lossy(&units[a..b])
}

// ───────────────────────────── build-sybil-clusters ─────────────────────────────

pub struct SybilEnv {
    pub root: PathBuf,
    pub clock: Rc<dyn Clock>,
    pub logs: Vec<String>,
    pub stderr: Vec<String>,
}

impl SybilEnv {
    pub fn new(root: PathBuf, clock: Rc<dyn Clock>) -> Self {
        SybilEnv { root, clock, logs: Vec::new(), stderr: Vec::new() }
    }
}

fn arg_of_f64(argv: &[String], name: &str, dflt: f64) -> f64 {
    let i = match argv.iter().position(|a| a == name) {
        Some(i) => i,
        None => return dflt,
    };
    let v = match argv.get(i + 1) {
        Some(s) => JsVal::str(s.clone()).js_to_number(),
        None => f64::NAN, // Number(undefined) = NaN → default
    };
    if v.is_finite() {
        v
    } else {
        dflt
    }
}

fn arg_str(argv: &[String], name: &str, dflt: &str) -> String {
    match argv.iter().position(|a| a == name) {
        Some(i) => match argv.get(i + 1) {
            Some(s) => s.clone(),
            None => dflt.to_string(),
        },
        None => dflt.to_string(),
    }
}

/// Run `build-sybil-clusters`; returns process exit code.
pub fn run_build_sybil_clusters(argv: &[String], env: &mut SybilEnv) -> i32 {
    match sybil_inner(argv, env) {
        Ok(code) => code,
        Err(msg) => {
            env.stderr.push(msg);
            1
        }
    }
}

fn sybil_inner(argv: &[String], env: &mut SybilEnv) -> Result<i32, String> {
    let edge_mode = arg_str(argv, "--edge-mode", "and");
    if edge_mode != "and" && edge_mode != "or" {
        return Err(format!("--edge-mode 只支持 and|or（收到 {}）", edge_mode));
    }
    let co_thr = arg_of_f64(argv, "--co-thr", 50.0);
    let ratio = arg_of_f64(argv, "--ratio", 0.5);
    let and_ratio = arg_of_f64(argv, "--and-ratio", 0.7);
    let min_size = arg_of_f64(argv, "--min-size", 3.0);
    let tier2_co = arg_of_f64(argv, "--tier2-co", 20.0);
    let tier2_ratio = arg_of_f64(argv, "--tier2-ratio", 0.85);
    let tier2_and_ratio = arg_of_f64(argv, "--tier2-and-ratio", 0.85);
    let dist_tokens = arg_of_f64(argv, "--dist-tokens", 50.0);
    let commit = argv.iter().any(|a| a == "--commit");

    let pairs_file = env.root.join("data").join("offline-cache").join("copy-trade-pairs.json.gz");
    let out_file = env.root.join("config").join("rosters").join("sybil-clusters.json");
    if !pairs_file.exists() {
        return Err(format!(
            "pair 缓存不存在：{}（182 上由 scan-copy-trade-clusters.cjs 生成）",
            pairs_file.to_string_lossy()
        ));
    }
    let gz = fs::read(&pairs_file).map_err(|e| e.to_string())?;
    let raw = gunzip(&gz).map_err(|e| format!("{}", e.0))?;
    let text = String::from_utf8_lossy(&raw).to_string();
    let parsed = parse_ordered(&text)?;
    let pairs_v = prop(&parsed, "pairs");
    let pairs: Vec<JsVal> = match &pairs_v {
        JsVal::Array(a) => (**a).clone(),
        _ => Vec::new(),
    };
    if !matches!(pairs_v, JsVal::Array(_)) || pairs.is_empty() {
        return Err("pair 缓存为空（pairs 缺失/非数组）".to_string());
    }
    let meta = prop(&parsed, "meta");
    let wallets_v = prop(&meta, "wallets");
    let wallets_stat: Option<JsVal> = if wallets_v.js_truthy() {
        Some(wallets_v.clone())
    } else {
        None
    };
    if wallets_stat.is_none() {
        env.logs.push(
            "[警告] pair 缓存无 meta.wallets（老缓存）——分发号通道跳过；重扫（scan-copy-trade-clusters fresh 路径）后生效"
                .to_string(),
        );
    }
    let opts = SybilOpts {
        edge_mode: edge_mode.clone(),
        co_thr,
        ratio,
        and_ratio,
        min_size,
        tier2_co,
        tier2_ratio,
        tier2_and_ratio,
        dist_tokens,
    };
    let res = build_clusters_from_pairs(&pairs, wallets_stat.as_ref(), &opts);
    let out_clusters = build_sybil_out_clusters(&pairs, &res.clusters, tier2_co);
    let days_v = prop(&meta, "days");
    let days_disp = match &days_v {
        JsVal::Null | JsVal::Undefined => "?".to_string(),
        other => other.js_to_string(),
    };
    let wallets_disp = match &wallets_stat {
        Some(ws) => {
            let n = match ws {
                JsVal::Object(es) => es.len(),
                JsVal::Array(a) => a.len(),
                _ => 0,
            };
            format!("{} 个", n)
        }
        None => "无（老缓存）".to_string(),
    };
    env.logs.push(format!(
        "pair 缓存: {} 条（days={}，wallets 统计 {}）",
        pairs.len(),
        days_disp,
        wallets_disp
    ));
    env.logs.push(format!(
        "判据模式: edgeMode={}{}",
        edge_mode,
        if edge_mode == "and" {
            format!(
                " (一档两比>={} / 二档两比>={})",
                js_num_str(and_ratio),
                js_num_str(tier2_and_ratio)
            )
        } else {
            format!(
                " (一档任一>={} / 二档任一>={})",
                js_num_str(ratio),
                js_num_str(tier2_ratio)
            )
        }
    ));
    if edge_mode == "and" {
        env.logs.push(format!(
            "一档强边(co>={} 且 同步卖>={} 且 等额>={}): {} 条",
            js_num_str(co_thr),
            js_num_str(and_ratio),
            js_num_str(and_ratio),
            res.tier1_edges
        ));
        env.logs.push(format!(
            "二档强边(co>={} 且 同步卖>={} 且 等额>={}): {} 条",
            js_num_str(tier2_co),
            js_num_str(tier2_and_ratio),
            js_num_str(tier2_and_ratio),
            res.tier2_edges
        ));
    } else {
        env.logs.push(format!(
            "一档强边(co>={} 且 同步卖/等额>={}): {} 条",
            js_num_str(co_thr),
            js_num_str(ratio),
            res.tier1_edges
        ));
        env.logs.push(format!(
            "二档强边(co>={} 且 同步卖/等额>={}): {} 条",
            js_num_str(tier2_co),
            js_num_str(tier2_ratio),
            res.tier2_edges
        ));
    }
    env.logs.push(format!(
        "分发号(零买入纯卖 tokens>={}): {} 个",
        js_num_str(dist_tokens),
        res.distributors.len()
    ));
    env.logs.push(format!(
        "大簇(size>={}): {} 个，钱包并集（含分发号）{} 个",
        js_num_str(min_size),
        res.clusters.len(),
        res.union.len()
    ));
    let mut hist: Vec<(usize, usize)> = Vec::new();
    for c in &res.clusters {
        let len = c.len();
        if let Some(pos) = hist.iter().position(|(s, _)| *s == len) {
            hist[pos].1 += 1;
        } else {
            hist.push((len, 1));
        }
    }
    hist.sort_by(|a, b| b.0.cmp(&a.0));
    env.logs.push(format!(
        "簇大小分布: {}",
        hist.iter()
            .map(|(s, n)| format!("{}:{}", s, n))
            .collect::<Vec<String>>()
            .join(" ")
    ));
    env.logs.push("Top10 簇:".to_string());
    for c in out_clusters.iter().take(10) {
        let wallets: Vec<String> = match prop(c, "wallets") {
            JsVal::Array(a) => a.iter().take(3).map(|w| w.js_to_string()).collect(),
            _ => Vec::new(),
        };
        env.logs.push(format!(
            "  #{} size={} maxCo={} pairs={} {}…",
            prop(c, "id").js_to_string(),
            prop(c, "size").js_to_string(),
            prop(c, "maxCo").js_to_string(),
            prop(c, "pairs").js_to_string(),
            wallets.join(" ")
        ));
    }
    let probe = "0x371903abb32f5f69b536b77495e92adedfea25da";
    let mut hit_line = "未命中（簇可能滑出 14 天窗）".to_string();
    for c in out_clusters.iter() {
        if let JsVal::Array(ws) = prop(c, "wallets") {
            if ws.iter().any(|w| matches!(w, JsVal::String(s) if s == probe)) {
                hit_line = format!(
                    "命中簇 #{} size={}",
                    prop(c, "id").js_to_string(),
                    prop(c, "size").js_to_string()
                );
                break;
            }
        }
    }
    env.logs
        .push(format!("乌龟案探针 {}: {}", probe, hit_line));
    let probe2 = "0x7154c0de04431c41a97d0f3770d8a31dad4c2022";
    env.logs.push(format!(
        "0x2fe5 分发号探针 {}: {}",
        probe2,
        if res.union.iter().any(|w| w == probe2) {
            "命中"
        } else {
            "未命中（窗口内票数/形状可能变化）"
        }
    ));
    if !commit {
        env.logs.push(String::new());
        env.logs
            .push("（未写文件；加 --commit 写入）".to_string());
        return Ok(0);
    }
    let prev_roster: Option<JsVal> = fs::read_to_string(&out_file)
        .ok()
        .and_then(|t| parse_ordered(&t).ok());
    let now_iso = to_iso_string(env.clock.now_ms())?;
    let note = "sybil 大簇（用户裁定 2026-10-20 乌龟案 + 2026-10-26 0x2fe5 团伙案；2026-12-22 边判据收紧为双边 AND）：".to_string()
        + &format!(
            "edgeMode={}；一档强边(co>={} 且 同步卖与等额镜像均达线) + 二档强边(co>={} 且 两比均达线，新批次补盲) ",
            edge_mode,
            js_num_str(co_thr),
            js_num_str(tier2_co)
        )
        + "+ 分发号通道(零买入纯卖 tokens>=50，pair 域结构性隐身) 连通分量 size>=3——"
        + "FA 因子 sybilClusterHolderCircPct 原料（簇内钱包合计净持仓÷流通×100）。"
        + "独立于 copy-wallet-roster.json（主名单 memberNeedsLeader 剪掉的闭环小簇在此补齐）；"
        + "size=2 镜像对（铁指纹）走 sybil-clusters-manual.json 人工锚定（FA loader 合并，本脚本不覆盖）；"
        + "维护=scripts/daily-model-update 例行流程 step5（14 天重扫 → 本脚本 --commit → 自动 commit/push）。";
    let source_days = match &days_v {
        JsVal::Null | JsVal::Undefined => JsVal::Null,
        other => other.clone(),
    };
    let params = JsVal::object_pairs([
        ("edgeMode", JsVal::str(edge_mode.clone())),
        ("coThr", JsVal::Number(co_thr)),
        ("ratio", JsVal::Number(ratio)),
        ("andRatio", JsVal::Number(and_ratio)),
        ("minSize", JsVal::Number(min_size)),
        ("tier2Co", JsVal::Number(tier2_co)),
        ("tier2Ratio", JsVal::Number(tier2_ratio)),
        ("tier2AndRatio", JsVal::Number(tier2_and_ratio)),
        ("distTokens", JsVal::Number(dist_tokens)),
        ("source", JsVal::str("copy-trade-pairs.json.gz")),
        ("sourceDays", source_days),
    ]);
    let out = JsVal::object_pairs([
        ("version", JsVal::Number(1.0)),
        ("generatedAt", JsVal::str(now_iso.clone())),
        ("note", JsVal::str(note)),
        ("params", params),
        ("clusters", JsVal::array(out_clusters)),
        (
            "distributors",
            JsVal::array(res.distributors.iter().map(|w| JsVal::str(w.clone())).collect()),
        ),
        (
            "wallets",
            JsVal::array(res.union.iter().map(|w| JsVal::str(w.clone())).collect()),
        ),
    ]);
    let stable_out = with_stable_generated_at(prev_roster.as_ref(), &out, &now_iso);
    if let Some(parent) = out_file.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&out_file, format!("{}\n", pretty_stringify_indent(&stable_out, 1)))
        .map_err(|e| e.to_string())?;
    env.logs.push(String::new());
    env.logs.push(format!(
        "已写入 {}（{} 簇 + {} 分发号 / {} 钱包）",
        out_file.to_string_lossy(),
        res.clusters.len(),
        res.distributors.len(),
        res.union.len()
    ));
    if prop(&stable_out, "generatedAt").js_to_string() != now_iso {
        env.logs.push(format!(
            "（语义内容未变，保留原 generatedAt={}）",
            prop(&stable_out, "generatedAt").js_to_string()
        ));
    }
    Ok(0)
}

pub fn run_build_sybil_clusters_cli(args: &[String]) -> i32 {
    let root = std::env::var("RJ_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let mut env = SybilEnv::new(root, Rc::new(SystemClock));
    let code = run_build_sybil_clusters(args, &mut env);
    for l in env.logs.iter() {
        println!("{}", l);
    }
    for e in env.stderr.iter() {
        eprintln!("{}", e);
    }
    code
}

// ───────────────────────────── build-machine-wallets-roster ─────────────────────────────

pub trait MachineRosterGateway {
    /// `gmgn_wallet_profiles` select address,tags order address [gt('address', after)] limit 1000.
    fn profiles_page(
        &mut self,
        after: Option<&str>,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
}

pub struct UnavailableMachineRosterGateway;
impl MachineRosterGateway for UnavailableMachineRosterGateway {
    fn profiles_page(&mut self, _a: Option<&str>, _l: usize) -> Result<Vec<JsVal>, String> {
        Err("build-machine-wallets-roster: 真实 DB 网关未接线（需宿主注入 MachineRosterGateway）".to_string())
    }
}

pub struct MachineRosterEnv {
    pub root: PathBuf,
    pub clock: Rc<dyn Clock>,
    pub gateway: Box<dyn MachineRosterGateway>,
    pub logs: Vec<String>,
    pub stderr: Vec<String>,
}

impl MachineRosterEnv {
    pub fn with_gateway(
        root: PathBuf,
        clock: Rc<dyn Clock>,
        gateway: Box<dyn MachineRosterGateway>,
    ) -> Self {
        MachineRosterEnv { root, clock, gateway, logs: Vec::new(), stderr: Vec::new() }
    }
}

const MACHINE_TAGS: [&str; 2] = ["arbitrager", "sandwich_bot"];

fn machine_arg(argv: &[String], name: &str, def: JsVal) -> JsVal {
    let flag = format!("--{}", name);
    let i = match argv.iter().position(|a| a == &flag) {
        Some(i) => i,
        None => return def,
    };
    match argv.get(i + 1) {
        Some(v) if !v.is_empty() && !v.starts_with("--") => JsVal::str(v.clone()),
        _ => JsVal::Bool(true),
    }
}

fn is_addr(a: &str) -> bool {
    let b = a.as_bytes();
    b.len() == 42 && b[0] == b'0' && b[1] == b'x' && b[2..].iter().all(|c| c.is_ascii_hexdigit() && matches!(c, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn run_build_machine_wallets_roster(argv: &[String], env: &mut MachineRosterEnv) -> i32 {
    match machine_inner(argv, env) {
        Ok(code) => code,
        Err(msg) => {
            env.stderr.push(format!("FATAL {}", msg));
            1
        }
    }
}

fn machine_inner(argv: &[String], env: &mut MachineRosterEnv) -> Result<i32, String> {
    let write_v = machine_arg(argv, "write", JsVal::Bool(false));
    let write = matches!(write_v, JsVal::Bool(true))
        || matches!(&write_v, JsVal::String(s) if s == "true");
    let default_date = utf16_slice(&to_iso_string(env.clock.now_ms())?, 0, 10);
    let date = match machine_arg(argv, "date", JsVal::str(default_date.clone())) {
        JsVal::Bool(true) => {
            // `--date` with no value → String(true) = "true" in JS arg()
            "true".to_string()
        }
        other => other.js_to_string(),
    };
    let roster_path = env
        .root
        .join("config")
        .join("rosters")
        .join("machine-wallets.json");
    let mut rows: Vec<JsVal> = Vec::new();
    let mut after: Option<String> = None;
    loop {
        let page = env
            .gateway
            .profiles_page(after.as_deref(), 1000)
            .map_err(|e| format!("gmgn_wallet_profiles 读取失败: {}", e))?;
        if page.is_empty() {
            break;
        }
        let n = page.len();
        let last_addr = prop(page.last().unwrap_or(&JsVal::Undefined), "address")
            .js_to_string();
        after = Some(last_addr);
        rows.extend(page);
        if n < 1000 {
            break;
        }
    }
    let mut wallets: Vec<String> = Vec::new();
    for r in &rows {
        let tags_v = prop(r, "tags");
        let hit = match &tags_v {
            JsVal::Array(tags) => tags.iter().any(|t| {
                matches!(t, JsVal::String(s) if MACHINE_TAGS.iter().any(|x| x == s))
            }),
            _ => false,
        };
        if !hit {
            continue;
        }
        let addr = {
            let a = prop(r, "address");
            if a.js_truthy() {
                a.js_to_string().to_lowercase()
            } else {
                String::new()
            }
        };
        if !addr.is_empty() && !wallets.contains(&addr) {
            wallets.push(addr);
        }
    }
    wallets.sort();
    let bad: Vec<String> = wallets.iter().filter(|w| !is_addr(w)).cloned().collect();
    if !bad.is_empty() {
        return Err(format!(
            "名单含非法地址 {} 个: {}",
            bad.len(),
            bad.iter().take(3).cloned().collect::<Vec<String>>().join(",")
        ));
    }
    let prev: Option<JsVal> = match fs::read_to_string(&roster_path) {
        Ok(t) => Some(parse_ordered(&t)?),
        Err(e) => {
            if e.kind() == std::io::ErrorKind::NotFound {
                None
            } else {
                return Err(e.to_string());
            }
        }
    };
    let prev_wallets: Vec<String> = match prev.as_ref() {
        Some(p) => match prop(p, "wallets") {
            JsVal::Array(a) => a.iter().map(|w| w.js_to_string().to_lowercase()).collect(),
            _ => Vec::new(),
        },
        None => Vec::new(),
    };
    let prev_set: Vec<String> = {
        let mut v: Vec<String> = Vec::new();
        for w in &prev_wallets {
            if !v.contains(w) {
                v.push(w.clone());
            }
        }
        v
    };
    let added = wallets.iter().filter(|w| !prev_set.contains(w)).count();
    let removed = prev_set.iter().filter(|w| !wallets.contains(w)).count();
    let default_version = match prev.as_ref() {
        Some(p) => {
            let pv = prop(p, "version");
            if pv.js_truthy() {
                pv.js_to_number() + 1.0
            } else {
                1.0
            }
        }
        None => 1.0,
    };
    let version = match machine_arg(argv, "version", JsVal::Number(default_version)) {
        JsVal::Bool(true) => JsVal::Number(1.0).js_to_number(),
        other => other.js_to_number(),
    };
    let tags_join = MACHINE_TAGS.join(",");
    let note = format!(
        "机器钱包名单（GMGN 画像库 gmgn_wallet_profiles tags={{{}}} 提取，2026-12-16 T345 更新快照；v1=2026-11-24 609 址快照〔dex_bot/arbitrager/sandwich_bot，dex_bot 标签现表从未出现，实际=arbitrager/sandwich_bot〕；本快照 {} 生成 {} 址静态快照，不含 wash_trader；winrate 中位 0.23，信号价值=吸筹流方向非钱包质量）",
        tags_join,
        date,
        wallets.len()
    );
    let payload = JsVal::object_pairs([
        ("version", JsVal::Number(version)),
        ("note", JsVal::str(note.clone())),
        (
            "wallets",
            JsVal::array(wallets.iter().map(|w| JsVal::str(w.clone())).collect()),
        ),
    ]);
    let prev_disp = match prev.as_ref() {
        Some(p) => format!(
            "{} ({}址)",
            prop(p, "version").js_to_string(),
            match prop(p, "wallets") {
                JsVal::Array(a) => a.len(),
                _ => 0,
            }
        ),
        None => "无".to_string(),
    };
    env.logs.push(format!(
        "tableRows={} tags={{{}}} wallets={} | prev={} added={} removed={}",
        rows.len(),
        tags_join,
        wallets.len(),
        prev_disp,
        added,
        removed
    ));
    env.logs.push(format!("note={}", note));
    if !write {
        env.logs.push("[dry] 未写文件（加 --write 写入）".to_string());
        return Ok(0);
    }
    if let Some(parent) = roster_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&roster_path, format!("{}\n", pretty_stringify_indent(&payload, 2)))
        .map_err(|e| e.to_string())?;
    let back_text = fs::read_to_string(&roster_path).map_err(|e| e.to_string())?;
    let back = parse_ordered(&back_text)?;
    let back_ver = prop(&back, "version").js_to_number();
    let back_len = match prop(&back, "wallets") {
        JsVal::Array(a) => a.len() as f64,
        _ => 0.0,
    };
    if back_ver != version || back_len != wallets.len() as f64 {
        return Err("写回校验失败".to_string());
    }
    env.logs.push(format!(
        "WROTE {} version={} wallets={}",
        roster_path.to_string_lossy(),
        prop(&back, "version").js_to_string(),
        back_len
    ));
    Ok(0)
}

pub fn run_build_machine_wallets_roster_cli(args: &[String]) -> i32 {
    let root = std::env::var("RJ_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let mut env = MachineRosterEnv::with_gateway(
        root,
        Rc::new(SystemClock),
        Box::new(UnavailableMachineRosterGateway),
    );
    let code = run_build_machine_wallets_roster(args, &mut env);
    for l in env.logs.iter() {
        println!("{}", l);
    }
    for e in env.stderr.iter() {
        eprintln!("{}", e);
    }
    code
}
