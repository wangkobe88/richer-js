//! `cheat-regression` CLI (M3-T1, `scripts/cheat-detection/{run,replay}.mjs`,
//! baseline 093732b3). No live Jev/LLM: every mode that would call Jev exits 3
//! with `UNSUPPORTED_LIVE_LLM` before any DB/file/network access (spec §1.2).
//!
//! Supported deterministic modes: `--list`, run `--dry`, replay
//! (`--replay [archive]` / `--archive`), `--update-expect`, `--experiment --dry`.
//! Live guards: run non-dry, `--add` (any), `--experiment` non-dry → exit 3;
//! `--add` empty value → usage exit 2.

use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use richer_analysis::cheat_regression_lib::{
    anchor_count_at, assert_expectation, load_and_validate_fixtures, update_expect,
};
use richer_analysis::cheat_result_mapper::{
    build_observation, ACTIVITY_LEVELS, BUNDLED_LEVELS, EXT_PHENOMENON_IDS, LEVEL_ORDER_KEYS,
    PHENOMENON_IDS, STALL_BURST_LEVELS,
};
use richer_analysis::cheat_shadow_judge::judge_code_levels;
use richer_analysis::cheat_snapshot::build_snapshot_from_rows;
use richer_analysis::cheat_state_builder::build_cheat_state;
use richer_analysis::jsutil::{prop, to_num};
use richer_analysis::jstime::{date_parse_value, date_ms_of, to_iso_string};
use richer_core::jsnum;
use richer_core::Clock;
use richer_strategy::JsVal;

use crate::tools_json::{compact_stringify, parse_ordered, pretty_stringify};

pub const PULL_LIMIT: usize = 3000;
pub const UNSUPPORTED_LLM_MARK: &str = "UNSUPPORTED_LIVE_LLM";

/// Injected DB gateway for cheat-regression (each method = one raw PostgREST query).
pub trait CheatGateway {
    /// `wss_price_ticks` eq token, order block_number asc, log_index asc, limit n.
    fn pull_ticks_to_anchor(&mut self, token: &str, n: usize) -> Result<Vec<JsVal>, String>;
    /// `wss_price_ticks` same order, limit PULL_LIMIT+1.
    fn pull_full(&mut self, token: &str) -> Result<Vec<JsVal>, String>;
    /// `wss_events` kind='token_create' eq token order id asc limit 5
    /// (select platform,payload,block_time).
    fn load_token_meta_rows(&mut self, token: &str) -> Result<Vec<JsVal>, String>;
    /// `trades` select token_address,token_symbol,created_at eq exp direction=buy
    /// success=true order created_at asc limit 1000.
    fn fetch_first_buys(&mut self, exp_id: &str) -> Result<Vec<JsVal>, String>;
}

/// Fail-loud placeholder for the real binary (no DB transport wired yet).
pub struct UnavailableCheatGateway;
impl CheatGateway for UnavailableCheatGateway {
    fn pull_ticks_to_anchor(&mut self, _t: &str, _n: usize) -> Result<Vec<JsVal>, String> {
        Err("cheat-regression: 真实 DB 网关未接线（需宿主注入 CheatGateway）".to_string())
    }
    fn pull_full(&mut self, _t: &str) -> Result<Vec<JsVal>, String> {
        Err("cheat-regression: 真实 DB 网关未接线（需宿主注入 CheatGateway）".to_string())
    }
    fn load_token_meta_rows(&mut self, _t: &str) -> Result<Vec<JsVal>, String> {
        Err("cheat-regression: 真实 DB 网关未接线（需宿主注入 CheatGateway）".to_string())
    }
    fn fetch_first_buys(&mut self, _e: &str) -> Result<Vec<JsVal>, String> {
        Err("cheat-regression: 真实 DB 网关未接线（需宿主注入 CheatGateway）".to_string())
    }
}

pub struct CheatEnv {
    pub root: PathBuf,
    pub clock: Rc<dyn Clock>,
    pub gateway: Box<dyn CheatGateway>,
    pub logs: Vec<String>,
    pub stderr: Vec<String>,
    pub exit_code: i32,
}

impl CheatEnv {
    pub fn new(root: PathBuf, clock: Rc<dyn Clock>, gateway: Box<dyn CheatGateway>) -> Self {
        Self {
            root,
            clock,
            gateway,
            logs: Vec::new(),
            stderr: Vec::new(),
            exit_code: 0,
        }
    }
    fn fixtures_path(&self) -> PathBuf {
        self.root.join("scripts").join("cheat-detection").join("fixtures.json")
    }
    fn data_dir(&self) -> PathBuf {
        self.root.join("scripts").join("cheat-detection").join("data")
    }
    fn now_ms(&self) -> f64 {
        self.clock.now_ms()
    }
    fn now_iso(&self) -> String {
        to_iso_string(self.now_ms()).unwrap_or_default()
    }
}

#[derive(Debug, Default, Clone)]
pub struct CheatArgs {
    pub only: Vec<String>,
    pub add: Option<String>,
    pub case_id: Option<String>,
    pub note: String,
    pub because: String,
    pub anchor: Option<f64>,
    pub update_expect: Vec<String>,
    pub experiment: Option<String>,
    pub settle_ms: Option<f64>,
    pub only_new: bool,
    pub dry: bool,
    pub observe: bool,
    pub list: bool,
    pub replay: bool,
    pub replay_file: Option<String>,
    pub show: Option<String>,
}

fn split_csv(v: &str) -> Vec<String> {
    v.split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn next_arg(argv: &[String], i: &mut usize) -> String {
    *i += 1;
    argv.get(*i).cloned().unwrap_or_default()
}

/// Strict parseArgs (unknown → Err; caller maps to stderr+exit2).
pub fn parse_args(argv: &[String]) -> Result<CheatArgs, String> {
    let mut a = CheatArgs::default();
    let mut i = 0usize;
    while i < argv.len() {
        let arg = &argv[i];
        match arg.as_str() {
            "--list" => a.list = true,
            "--only" => a.only = split_csv(&next_arg(argv, &mut i)),
            "--add" => a.add = Some(next_arg(argv, &mut i)),
            "--case" => a.case_id = Some(next_arg(argv, &mut i)),
            "--note" => a.note = next_arg(argv, &mut i),
            "--because" => a.because = next_arg(argv, &mut i),
            "--anchor" => {
                let v = next_arg(argv, &mut i);
                a.anchor = Some(jsnum::string_to_number(&v));
            }
            "--update-expect" => a.update_expect = split_csv(&next_arg(argv, &mut i)),
            "--experiment" => a.experiment = Some(next_arg(argv, &mut i)),
            "--settle-ms" => {
                let v = next_arg(argv, &mut i);
                a.settle_ms = Some(jsnum::string_to_number(&v));
            }
            "--only-new" => a.only_new = true,
            "--dry" => a.dry = true,
            "--observe" => a.observe = true,
            "--replay" => {
                a.replay = true;
                // Optional archive value: consume next unless it starts with `--`.
                if i + 1 < argv.len() && !argv[i + 1].starts_with("--") {
                    i += 1;
                    a.replay_file = Some(argv[i].clone());
                }
            }
            "--archive" => {
                a.replay = true;
                a.replay_file = Some(next_arg(argv, &mut i));
            }
            "--show" => {
                a.replay = true;
                let v = next_arg(argv, &mut i);
                if !v.is_empty() {
                    a.show = Some(v);
                }
            }
            other => return Err(format!("未知参数: {other}")),
        }
        i += 1;
    }
    Ok(a)
}

fn live_llm_guard(env: &mut CheatEnv, mode: &str) -> i32 {
    env.stderr.push(format!(
        "{}: {} 需要实时 Jev/LLM；Rust CLI 仅支持 v2 确定性路径 + --dry + answersRaw 重放（Gate 0 不迁 Jev）",
        UNSUPPORTED_LLM_MARK, mode
    ));
    3
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn pad_end(s: &str, n: usize) -> String {
    let mut out = s.to_string();
    let l = utf16_len(s);
    if l < n {
        out.push_str(&" ".repeat(n - l));
    }
    out
}

fn slice_utf16(s: &str, start: usize, end: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    let st = start.min(units.len());
    let en = end.min(units.len());
    if st >= en {
        return String::new();
    }
    String::from_utf16_lossy(&units[st..en])
}

fn to_fixed(v: &JsVal, d: u32) -> String {
    let x = to_num(v);
    let dv = jsnum::JsValue::Number(d as f64);
    jsnum::to_fixed(x, Some(&dv)).unwrap_or_else(|e| e.to_string())
}

fn num_display(v: &JsVal) -> String {
    v.js_to_string()
}

fn is_null(v: &JsVal) -> bool {
    matches!(v, JsVal::Null)
}

fn obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(entries)
}

fn set_key(v: &mut JsVal, key: &str, val: JsVal) {
    richer_analysis::jsutil::obj_set(v, key, val);
}

fn read_fixtures(env: &mut CheatEnv) -> Result<(JsVal, Vec<JsVal>, Vec<String>), i32> {
    let path = env.fixtures_path();
    let text = match fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) => {
            env.stderr.push(format!("❌ Error: read {}: {}", path.display(), e));
            return Err(1);
        }
    };
    let doc = match parse_ordered(&text) {
        Ok(d) => d,
        Err(e) => {
            env.stderr.push(format!("❌ SyntaxError: {}", e));
            return Err(1);
        }
    };
    let validated = load_and_validate_fixtures(&doc);
    let errors: Vec<String> = match prop(&validated, "errors") {
        JsVal::Array(a) => a.iter().map(|x| x.js_to_string()).collect(),
        _ => Vec::new(),
    };
    if !errors.is_empty() {
        let mut msg = String::from("fixtures 校验失败:");
        for e in errors.iter() {
            msg.push_str(&format!("\n  - {}", e));
        }
        env.stderr.push(msg);
        return Err(2);
    }
    let cases: Vec<JsVal> = match prop(&validated, "cases") {
        JsVal::Array(a) => a.to_vec(),
        _ => Vec::new(),
    };
    Ok((doc, cases, Vec::new()))
}

fn cmd_list(env: &mut CheatEnv, cases: &[JsVal]) {
    env.logs.push(format!("作弊盘回归集共 {} 票：", cases.len()));
    for c in cases {
        let case_id = prop(c, "caseId").js_to_string();
        let symbol = prop(c, "symbol");
        let sym_s = if symbol.is_nullish() {
            String::new()
        } else {
            symbol.js_to_string()
        };
        let anchor = prop(c, "anchor");
        let tick = prop(&anchor, "tickCount");
        let capped = matches!(prop(&anchor, "capped"), JsVal::Bool(true));
        let expect = prop(c, "expect");
        let mut exp_parts: Vec<String> = Vec::new();
        let verdict = prop(&expect, "verdict");
        if verdict.js_truthy() {
            exp_parts.push(format!("verdict={}", verdict.js_to_string()));
        }
        let cp = prop(&expect, "cheatProbGte");
        if !matches!(cp, JsVal::Undefined) {
            exp_parts.push(format!("P≥{}", cp.js_to_string()));
        }
        let pi = prop(&expect, "patternsIncludes");
        if pi.js_truthy() {
            if let JsVal::Array(items) = &pi {
                let joined: Vec<String> = items.iter().map(|x| x.js_to_string()).collect();
                exp_parts.push(format!("pattern∈[{}]", joined.join("|")));
            }
        }
        let exp = exp_parts.join(" ");
        let obs = if prop(c, "observe").js_truthy() {
            " [observe]"
        } else {
            ""
        };
        let note_v = prop(c, "note");
        let note_raw = if note_v.is_nullish() { String::new() } else { note_v.js_to_string() };
        let note = slice_utf16(&note_raw, 0, 40).replace('\n', " ");
        env.logs.push(format!(
            "  {} {} @{}{} {}{}  {}",
            pad_end(&case_id, 5),
            slice_utf16(&pad_end(&sym_s, 12), 0, 12),
            num_display(&tick),
            if capped { "+" } else { "" },
            exp,
            obs,
            note
        ));
    }
}

fn load_token_meta(env: &mut CheatEnv, token: &str) -> Result<JsVal, String> {
    let rows = env
        .gateway
        .load_token_meta_rows(token)
        .map_err(|e| format!("wss_events 查询失败: {}", e))?;
    let hit = rows.iter().find(|r| {
        let p = prop(r, "payload");
        if !p.js_truthy() {
            return false;
        }
        prop(&p, "symbol").js_truthy()
            || prop(&p, "name").js_truthy()
            || prop(&p, "creator").js_truthy()
    });
    let p = if let Some(h) = hit {
        prop(h, "payload")
    } else {
        JsVal::object()
    };
    let block_time_ms = prop(&p, "blockTimeMs");
    let created_at = if block_time_ms.js_truthy() {
        let ms = date_ms_of(&block_time_ms);
        JsVal::String(to_iso_string(ms)?)
    } else if let Some(h) = hit {
        prop(h, "block_time")
    } else {
        JsVal::Null
    };
    let platform_v = match hit {
        Some(h) => prop(h, "platform"),
        None => JsVal::Null,
    };
    let platform_is_flap_gang = matches!(&platform_v, JsVal::String(s) if s == "flap" || s == "gang");
    let ts_v = prop(&p, "totalSupply");
    let total_supply = if ts_v.is_nullish() {
        if hit.is_some() && platform_is_flap_gang {
            JsVal::Number(1e9)
        } else {
            JsVal::Null
        }
    } else {
        ts_v
    };
    let or_null = |x: JsVal| if x.js_truthy() { x } else { JsVal::Null };
    let tx_hash = {
        let a = prop(&p, "txHash");
        if a.js_truthy() {
            a
        } else {
            let b = prop(&p, "tx_hash");
            if b.js_truthy() { b } else { JsVal::Null }
        }
    };
    Ok(obj(vec![
        ("address", JsVal::String(token.to_string())),
        ("symbol", or_null(prop(&p, "symbol"))),
        ("name", or_null(prop(&p, "name"))),
        ("platform", platform_v),
        ("createdAt", created_at),
        ("creatorAddress", or_null(prop(&p, "creator"))),
        ("createTxHash", tx_hash),
        ("totalSupply", total_supply),
    ]))
}

fn quote_token_of(rows: &[JsVal]) -> JsVal {
    for r in rows.iter().rev() {
        let q = prop(r, "quote_token");
        if q.js_truthy() {
            return q;
        }
    }
    JsVal::Null
}

struct SnapshotBundle {
    snapshot: JsVal,
    prompt_chars: JsVal,
    derived: JsVal,
    code_levels: JsVal,
}

fn make_snapshot(
    env: &mut CheatEnv,
    token: &str,
    rows: &[JsVal],
    anchor_capped: bool,
) -> Result<SnapshotBundle, String> {
    let meta0 = load_token_meta(env, token)?;
    let mut meta = meta0;
    set_key(&mut meta, "quoteToken", quote_token_of(rows));
    let rows_v = JsVal::array(rows.to_vec());
    let options = obj(vec![
        ("capped", JsVal::Bool(anchor_capped)),
        ("anchorTickCount", JsVal::Number(rows.len() as f64)),
    ]);
    let snapshot = build_snapshot_from_rows(&rows_v, &meta, &options)?;
    let st = build_cheat_state(&snapshot).map_err(|e| e.message)?;
    let state = prop(&st, "state");
    let prompt_chars = prop(&st, "promptChars");
    let derived = prop(&snapshot, "derived");
    let code_levels = judge_code_levels(&derived);
    let _ = state;
    Ok(SnapshotBundle {
        snapshot,
        prompt_chars,
        derived,
        code_levels,
    })
}

fn run_case_line(bundle: &SnapshotBundle, anchor: &JsVal) -> String {
    let d = &bundle.derived;
    let cb = &bundle.code_levels;
    let wash = prop(cb, "washPair");
    let ins = prop(cb, "insiderSupplySell");
    let code_line = format!(
        "影子 wash={}(p{}) ins={}(p{})",
        {
            let b = prop(&wash, "bucket");
            if b.is_nullish() { "-".to_string() } else { b.js_to_string() }
        },
        {
            let l = prop(&wash, "level");
            if l.is_nullish() { "-".to_string() } else { l.js_to_string() }
        },
        {
            let b = prop(&ins, "bucket");
            if b.is_nullish() { "-".to_string() } else { b.js_to_string() }
        },
        {
            let l = prop(&ins, "level");
            if l.is_nullish() { "-".to_string() } else { l.js_to_string() }
        }
    );
    let top1_buy = prop(d, "top1BuyPct");
    let top1_str = if is_null(&top1_buy) {
        "-".to_string()
    } else {
        format!("{}%", to_fixed(&top1_buy, 1))
    };
    let sb_hold = prop(d, "sameBlockHoldPct");
    let sb_str = if is_null(&sb_hold) { "-".to_string() } else { format!("{}%", to_fixed(&sb_hold, 1)) };
    let eq_hold = prop(d, "equalBandHoldPct");
    let eq_str = if is_null(&eq_hold) { "-".to_string() } else { format!("{}%", to_fixed(&eq_hold, 1)) };
    let t1_supply = prop(d, "top1HoldSupplyPct");
    let t1_circ = prop(d, "top1HoldCircPct");
    let t1_s = if t1_supply.is_nullish() {
        "-".to_string()
    } else {
        format!("{}%", to_fixed(&t1_supply, 1))
    };
    let t1_c = if t1_circ.is_nullish() {
        "-".to_string()
    } else {
        format!("{}%", to_fixed(&t1_circ, 1))
    };
    let act = prop(d, "activityLevel");
    let act_s = if act.is_nullish() { "-".to_string() } else { act.js_to_string() };
    let uneven = if prop(d, "activityUneven").js_truthy() { "~起伏" } else { "" };
    let same_clusters = match prop(d, "sameBlockClusters") {
        JsVal::Array(a) => a.len(),
        _ => 0,
    };
    let eq_clusters = match prop(d, "equalClusters") {
        JsVal::Array(a) => a.len(),
        _ => 0,
    };
    let tick_count = prop(anchor, "tickCount");
    let capped = matches!(prop(anchor, "capped"), JsVal::Bool(true));
    format!(
        "  锚={}{} 笔 | 买 {}/{} 卖 {}/{} | 钱包 {} top1 {} churn {} 同块簇 {} 等额簇 {} sbHold {} eqHold {} t1供/流 {}/{} act(代码)={}{} | {} | state {} chars",
        num_display(&tick_count),
        if capped { "(capped)" } else { "" },
        to_fixed(&prop(d, "totalBuyBnb"), 3),
        num_display(&prop(d, "buyN")),
        to_fixed(&prop(d, "totalSellBnb"), 3),
        num_display(&prop(d, "sellN")),
        num_display(&prop(d, "walletCount")),
        top1_str,
        num_display(&prop(d, "churn60sWalletCount")),
        same_clusters,
        eq_clusters,
        sb_str,
        eq_str,
        t1_s,
        t1_c,
        act_s,
        uneven,
        code_line,
        num_display(&bundle.prompt_chars)
    )
}

fn digest_of(d: &JsVal) -> JsVal {
    let nn = |k: &str| prop(d, k);
    let len_of = |k: &str| match prop(d, k) {
        JsVal::Array(a) => JsVal::Number(a.len() as f64),
        _ => JsVal::Number(0.0),
    };
    let spike_raw = prop(d, "spikeBuyBnb");
    let spike = if spike_raw.is_nullish() {
        JsVal::Null
    } else {
        obj(vec![
            ("preGapSec", prop(d, "spikePreGapSec")),
            ("clusterN", prop(d, "spikeClusterN")),
            ("clusterBuyBnb", prop(d, "spikeClusterBuyBnb")),
            ("buyBnb", prop(d, "spikeBuyBnb")),
            ("buyN", prop(d, "spikeBuyN")),
            ("wallets", prop(d, "spikeWallets")),
            ("fromDt", prop(d, "spikeFromDt")),
            ("toDt", prop(d, "spikeToDt")),
            ("posPct", prop(d, "spikePosPct")),
            ("buyPctInBurst", prop(d, "spikeBuyPctInBurst")),
            ("posNetBnb", prop(d, "spikePosNetBnb")),
            ("holdPctAll", prop(d, "spikeHoldPctAll")),
        ])
    };
    obj(vec![
        ("totalBuyBnb", nn("totalBuyBnb")),
        ("totalSellBnb", nn("totalSellBnb")),
        ("buyN", nn("buyN")),
        ("sellN", nn("sellN")),
        ("walletCount", nn("walletCount")),
        ("top1BuyPct", nn("top1BuyPct")),
        ("top2BuyPct", nn("top2BuyPct")),
        ("routerPct", nn("routerPct")),
        ("unresolvedSenderTickCount", nn("unresolvedSenderTickCount")),
        ("churn60sWalletCount", nn("churn60sWalletCount")),
        ("sameBlockClusterCount", len_of("sameBlockClusters")),
        ("equalClusterCount", len_of("equalClusters")),
        ("sameBlockHoldPct", nn("sameBlockHoldPct")),
        ("equalBandHoldPct", nn("equalBandHoldPct")),
        ("top1HoldSupplyPct", nn("top1HoldSupplyPct")),
        ("top1HoldCircPct", nn("top1HoldCircPct")),
        ("ticksPerMin", nn("ticksPerMin")),
        ("avgTradeBnb", nn("avgTradeBnb")),
        ("maxGapSec", nn("maxGapSec")),
        ("idlePct", nn("idlePct")),
        ("activityLevel", nn("activityLevel")),
        ("activityCv", nn("activityCv")),
        ("activityUneven", nn("activityUneven")),
        ("famousHoldPct", nn("famousHoldPct")),
        ("famousTop1Pct", nn("famousTop1Pct")),
        ("famousFollowerPct", nn("famousFollowerPct")),
        ("famousDominancePct", nn("famousDominancePct")),
        ("famousDominanceLevel", nn("famousDominanceLevel")),
        ("spike", spike),
        ("priceArc", nn("priceArc")),
    ])
}

fn write_fixtures_safely(env: &mut CheatEnv, doc: &JsVal) -> Result<(), String> {
    let path = env.fixtures_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir: {}", e))?;
    }
    let data_dir = env.data_dir();
    fs::create_dir_all(&data_dir).map_err(|e| format!("mkdir data: {}", e))?;
    let tmp = PathBuf::from(format!("{}.tmp", path.display()));
    let text = format!("{}\n", pretty_stringify(doc));
    fs::write(&tmp, text.as_bytes()).map_err(|e| format!("write tmp: {}", e))?;
    fs::rename(&tmp, &path).map_err(|e| format!("rename: {}", e))?;
    env.logs
        .push(format!("fixtures 已写回 {}", path.display()));
    Ok(())
}

// ───────────────────────── run mode (dry) ─────────────────────────

fn cmd_run(env: &mut CheatEnv, args: &CheatArgs, cases: &[JsVal]) -> i32 {
    // Targets + --only validation.
    let targets: Vec<JsVal> = if args.only.is_empty() {
        cases.to_vec()
    } else {
        cases
            .iter()
            .filter(|c| args.only.contains(&prop(c, "caseId").js_to_string()))
            .cloned()
            .collect()
    };
    let missing: Vec<String> = args
        .only
        .iter()
        .filter(|id| !cases.iter().any(|c| prop(c, "caseId").js_to_string() == **id))
        .cloned()
        .collect();
    if !missing.is_empty() {
        env.stderr
            .push(format!("caseId 不存在: {}", missing.join(",")));
        return 2;
    }
    let version = "(dry)";
    let data_dir = env.data_dir();
    let prompt_dir = data_dir.join("prompts");
    let _ = fs::create_dir_all(&data_dir);
    let _ = fs::create_dir_all(&prompt_dir);
    let mut results: Vec<JsVal> = Vec::new();
    let mut failed = 0usize;
    for c in targets.iter() {
        let case_id = prop(c, "caseId").js_to_string();
        let symbol = prop(c, "symbol");
        let addr = prop(c, "addr").js_to_string();
        let anchor = prop(c, "anchor");
        let tick_count = to_num(&prop(&anchor, "tickCount"));
        let capped = matches!(prop(&anchor, "capped"), JsVal::Bool(true));
        env.logs.push(String::new());
        env.logs.push(format!(
            "▶ {} {} {} @{}{}",
            case_id,
            symbol.js_to_string(),
            addr,
            num_display(&prop(&anchor, "tickCount")),
            if capped { "+" } else { "" }
        ));
        let token = addr.to_lowercase();
        let n = if tick_count.is_finite() && tick_count > 0.0 { tick_count as usize } else { 0 };
        let ticket: Result<SnapshotBundle, String> = (|| {
            let rows = env
                .gateway
                .pull_ticks_to_anchor(&token, n)
                .map_err(|e| format!("wss_price_ticks 查询失败: {}", e))?;
            if rows.len() < n {
                return Err(format!(
                    "锚截窗不足：锚={} 实际={}（fixture 过期/数据缺——宁停不冒充）",
                    n,
                    rows.len()
                ));
            }
            make_snapshot(env, &token, &rows, capped)
        })();
        match ticket {
            Ok(b) => {
                let line = run_case_line(&b, &anchor);
                env.logs.push(line);
                env.logs.push(format!(
                    "  --dry：state 已组装（{} chars），未烧 Jev",
                    num_display(&b.prompt_chars)
                ));
                // dry success: `continue` before results.push (no archive).
            }
            Err(msg) => {
                failed += 1;
                env.stderr.push(format!("  ❌ 异常: {}", msg));
                results.push(obj(vec![
                    ("caseId", JsVal::String(case_id)),
                    ("addr", JsVal::String(addr)),
                    ("anchor", anchor.clone()),
                    ("questionVersion", JsVal::String(version.to_string())),
                    ("error", JsVal::String(msg)),
                    ("pass", JsVal::Bool(false)),
                ]));
            }
        }
    }
    if !results.is_empty() {
        let doc = obj(vec![
            ("ranAt", JsVal::String(env.now_iso())),
            ("questionVersion", JsVal::String(version.to_string())),
            ("dry", JsVal::Bool(args.dry)),
            ("results", JsVal::array(results.clone())),
        ]);
        let ts = env.now_iso().replace([':', '.'], "-");
        let path = data_dir.join(format!("cd-run-{}.json", ts));
        if let Err(e) = fs::write(&path, pretty_stringify(&doc).as_bytes()) {
            env.stderr.push(format!("❌ {}", e));
            return 1;
        }
    }
    env.logs.push(String::new());
    env.logs.push(format!(
        "dry 组装完成：{} 票存档{}（D3.5 判定层停产——PASS=链路跑通，无 verdict 对拍）",
        results.len(),
        if failed > 0 {
            format!("，异常 {}", failed)
        } else {
            String::new()
        }
    ));
    let _ = assert_expectation();
    0
}

// ───────────────────────── --experiment --dry baseline ─────────────────────────

fn cmd_experiment(env: &mut CheatEnv, args: &CheatArgs, doc: &JsVal, cases: &[JsVal]) -> i32 {
    let exp = args.experiment.clone().unwrap_or_default();
    let settle_ms = match args.settle_ms {
        Some(v) if v.is_finite() && v >= 0.0 => v,
        _ => 4000.0,
    };
    let first_buys = match env.gateway.fetch_first_buys(&exp) {
        Ok(rows) => rows,
        Err(e) => {
            env.stderr.push(format!("FATAL trades 查询失败: {}", e));
            return 1;
        }
    };
    let mut by_token: Vec<(String, JsVal)> = Vec::new();
    for r in first_buys.iter() {
        let addr_v = prop(r, "token_address");
        let addr = if addr_v.js_truthy() { addr_v.js_to_string().to_lowercase() } else { String::new() };
        let created = prop(r, "created_at");
        if addr.is_empty() || !created.js_truthy() {
            continue;
        }
        if by_token.iter().any(|(a, _)| *a == addr) {
            continue;
        }
        let sym_v = prop(r, "token_symbol");
        let symbol = if sym_v.js_truthy() { sym_v } else { JsVal::str("?") };
        by_token.push((
            addr.clone(),
            obj(vec![
                ("addr", JsVal::String(addr)),
                ("symbol", symbol),
                ("firstBuyAt", created),
            ]),
        ));
    }
    let mut targets: Vec<JsVal> = by_token.into_iter().map(|(_, v)| v).collect();
    if targets.is_empty() {
        env.stderr.push(format!("实验 {} 无成功买入 trade", exp));
        return 1;
    }
    let version = "(dry)";
    env.logs.push(format!(
        "实验 {}：{} 票有成功买入{}；锚=首笔成功买 created_at + {}ms 内 tick 数{}",
        exp,
        targets.len(),
        if args.only_new { "" } else { "（--only-new 未开：已收录票也重复真调）" },
        num_display(&JsVal::Number(settle_ms)),
        "；--dry 只组装不烧 Jev 不收录"
    ));
    env.logs.push(String::new());

    let known_addr: Vec<(String, String)> = cases
        .iter()
        .map(|c| (prop(c, "addr").js_to_string(), prop(c, "caseId").js_to_string()))
        .collect();
    if args.only_new {
        let before = targets.len();
        targets.retain(|t| !known_addr.iter().any(|(a, _)| *a == prop(t, "addr").js_to_string()));
        env.logs.push(format!(
            "--only-new：已收录 {} 票跳过（不拉 ticks 不烧 Jev），差集 {} 票\n",
            before - targets.len(),
            targets.len()
        ));
        if targets.is_empty() {
            env.logs.push("差集为空，无新票".to_string());
            return 0;
        }
    }

    let header = format!(
        "{}{}{}{}{}{}{}{}{}{}{}",
        "# ",
        pad_end("symbol", 12),
        pad_end("plat", 9),
        pad_end("锚", 6),
        pad_end("买/卖", 9),
        pad_end("Σ买BNB", 8),
        pad_end("钱包", 6),
        pad_end("top1%", 7),
        pad_end("churn", 6),
        pad_end("同块", 5),
        pad_end("等额", 5)
    ) + "state";
    env.logs.push(header);

    let mut results: Vec<JsVal> = Vec::new();
    let mut had_error = false;
    for (idx, t) in targets.iter().enumerate() {
        let addr = prop(t, "addr").js_to_string();
        let symbol_v = prop(t, "symbol");
        let symbol = if symbol_v.js_truthy() { symbol_v } else { JsVal::str("?") };
        let sym_s = symbol.js_to_string();
        let mut row_head = format!(
            "{} {}",
            pad_end(&format!("{}", idx + 1), 2),
            pad_end(&slice_utf16(&sym_s, 0, 12), 12)
        );
        let attempt: Result<(JsVal, JsVal), String> = (|| {
            let mut rows = env
                .gateway
                .pull_full(&addr)
                .map_err(|e| format!("wss_price_ticks 查询失败: {}", e))?;
            let full_capped = rows.len() > PULL_LIMIT;
            if full_capped {
                rows.truncate(PULL_LIMIT);
            }
            if rows.is_empty() {
                return Err("__norows__".to_string());
            }
            let first_buy_at_v = prop(t, "firstBuyAt");
            let anchor_ms = date_parse_value(&first_buy_at_v) + settle_ms;
            let anchor_iso = to_iso_string(anchor_ms)?;
            let rows_v = JsVal::array(rows.clone());
            let raw_anchor = anchor_count_at(&rows_v, &JsVal::String(anchor_iso));
            if raw_anchor < 1.0 {
                return Err("__anchor0__".to_string());
            }
            let capped = full_capped && raw_anchor > PULL_LIMIT as f64;
            let anchor_n = (raw_anchor.min(PULL_LIMIT as f64)) as usize;
            let window: Vec<JsVal> = rows[..anchor_n].to_vec();
            let bundle = make_snapshot(env, &addr, &window, capped)?;
            let d = &bundle.derived;
            let plat = prop(&bundle.snapshot, "tokenMeta");
            let plat_v = prop(&plat, "platform");
            row_head = format!(
                "{}{}{}{}{}{}{}{}{}{}{}{}",
                pad_end(&format!("{}", idx + 1), 2),
                pad_end(&slice_utf16(&sym_s, 0, 12), 12),
                pad_end(
                    &if plat_v.js_truthy() { plat_v.js_to_string() } else { "-".to_string() },
                    9
                ),
                pad_end(
                    &format!("{}{}", anchor_n, if capped { "+" } else { "" }),
                    6
                ),
                pad_end(
                    &format!("{}/{}", num_display(&prop(d, "buyN")), num_display(&prop(d, "sellN"))),
                    9
                ),
                pad_end(&to_fixed(&prop(d, "totalBuyBnb"), 2), 8),
                pad_end(&num_display(&prop(d, "walletCount")), 6),
                pad_end(
                    &if is_null(&prop(d, "top1BuyPct")) {
                        "-".to_string()
                    } else {
                        to_fixed(&prop(d, "top1BuyPct"), 1)
                    },
                    7
                ),
                pad_end(&num_display(&prop(d, "churn60sWalletCount")), 6),
                pad_end(
                    &match prop(d, "sameBlockClusters") {
                        JsVal::Array(a) => a.len().to_string(),
                        _ => "0".to_string(),
                    },
                    5
                ),
                pad_end(
                    &match prop(d, "equalClusters") {
                        JsVal::Array(a) => a.len().to_string(),
                        _ => "0".to_string(),
                    },
                    5
                ),
                num_display(&bundle.prompt_chars)
            );
            let base = obj(vec![
                ("addr", JsVal::String(addr.clone())),
                ("symbol", symbol.clone()),
                ("platform", plat_v),
                ("firstBuyAt", first_buy_at_v),
                ("anchorTickCount", JsVal::Number(anchor_n as f64)),
                ("capped", JsVal::Bool(capped)),
                ("digest", digest_of(d)),
            ]);
            Ok((base, JsVal::Number(window.len() as f64)))
        })();
        match attempt {
            Ok((base, window_len)) if to_num(&window_len) < 8.0 => {
                env.logs
                    .push(format!("{}  → skipped_insufficient_ticks（<8 不调 Jev）", row_head));
                let mut row = base;
                set_key(&mut row, "minTicksSkipped", JsVal::Bool(true));
                results.push(row);
            }
            Ok((base, _)) => {
                env.logs.push(format!("{}  → (dry 未烧 Jev)", row_head));
                let mut row = base;
                set_key(&mut row, "dry", JsVal::Bool(true));
                results.push(row);
            }
            Err(msg) if msg == "__norows__" => {
                env.logs.push(format!("{} wss_price_ticks 无行，跳过", row_head));
            }
            Err(msg) if msg == "__anchor0__" => {
                env.logs
                    .push(format!("{} 锚=0（首买前无 tick=数据洞），跳过", row_head));
            }
            Err(msg) => {
                had_error = true;
                env.stderr.push(format!("{} ❌ {}", row_head, msg));
                results.push(obj(vec![
                    ("addr", JsVal::String(addr)),
                    ("symbol", symbol),
                    ("error", JsVal::String(msg)),
                ]));
            }
        }
    }

    let data_dir = env.data_dir();
    let _ = fs::create_dir_all(&data_dir);
    let ts = env.now_iso().replace([':', '.'], "-");
    let arch_name = format!("cd-baseline-{}-{}.json", slice_utf16(&exp, 0, 8), ts);
    let arch_path = data_dir.join(&arch_name);
    let arch_doc = obj(vec![
        ("ranAt", JsVal::String(env.now_iso())),
        ("experimentId", JsVal::String(exp.clone())),
        ("settleMs", JsVal::Number(settle_ms)),
        ("questionVersion", JsVal::String(version.to_string())),
        ("dry", JsVal::Bool(args.dry)),
        ("results", JsVal::array(results.clone())),
    ]);
    if let Err(e) = fs::write(&arch_path, pretty_stringify(&arch_doc).as_bytes()) {
        env.stderr.push(format!("❌ {}", e));
        return 1;
    }

    let mut dist: Vec<(String, f64)> = Vec::new();
    for r in results.iter() {
        let k = if prop(r, "error").js_truthy() {
            "error".to_string()
        } else if prop(r, "interp").js_truthy() {
            let a = prop(&prop(r, "interp"), "activityLevel");
            if a.js_truthy() {
                prop(&a, "bucket").js_to_string()
            } else {
                "act缺失".to_string()
            }
        } else if prop(r, "minTicksSkipped").js_truthy() {
            "skipped_minTicks".to_string()
        } else {
            "dry".to_string()
        };
        if let Some(pos) = dist.iter().position(|(x, _)| *x == k) {
            dist[pos].1 += 1.0;
        } else {
            dist.push((k, 1.0));
        }
    }
    env.logs.push(String::new());
    env.logs.push(format!(
        "活跃度档分布：{}",
        dist.iter()
            .map(|(k, v)| format!("{}={}", k, num_display(&JsVal::Number(*v))))
            .collect::<Vec<_>>()
            .join(" ")
    ));
    env.logs.push("捆绑主导度档分布：（无）".to_string());
    env.logs.push(format!("基线存档：{}", arch_path.display()));
    let _ = doc;
    if had_error {
        1
    } else {
        0
    }
}

// ───────────────────────── --update-expect ─────────────────────────

fn latest_archived_interp(data_dir: &Path, case_id: &str) -> Option<JsVal> {
    let rd = fs::read_dir(data_dir).ok()?;
    let mut files: Vec<(String, String)> = Vec::new();
    for ent in rd.flatten() {
        let name = ent.file_name().to_string_lossy().to_string();
        let ok = (name.starts_with("cd-run-") || name.starts_with("cd-baseline-"))
            && name.ends_with(".json");
        if !ok {
            continue;
        }
        let ts = extract_embedded_ts(&name).unwrap_or_default();
        files.push((name, ts));
    }
    files.sort_by(|a, b| a.1.cmp(&b.1));
    for (name, _) in files.iter().rev() {
        let text = match fs::read_to_string(data_dir.join(name)) {
            Ok(t) => t,
            Err(_) => continue,
        };
        let doc = match parse_ordered(&text) {
            Ok(d) => d,
            Err(_) => continue,
        };
        let results = prop(&doc, "results");
        if let JsVal::Array(rows) = &results {
            for r in rows.iter() {
                // Single-arg latestArchivedInterp: addr fallback is unreachable.
                let hit = matches!(prop(r, "caseId"), JsVal::String(s) if s == case_id)
                    && prop(r, "interp").js_truthy()
                    && !prop(r, "error").js_truthy();
                if hit {
                    return Some(prop(r, "interp"));
                }
            }
        }
    }
    None
}

/// First match of `(20\d{2}-\d{2}-\d{2}T[\d-]+Z)` in name.
fn extract_embedded_ts(name: &str) -> Option<String> {
    let bytes = name.as_bytes();
    for i in 0..bytes.len() {
        if i + 20 > bytes.len() {
            break;
        }
        if bytes[i..].starts_with(b"20")
            && bytes[i + 2].is_ascii_digit()
            && bytes[i + 3].is_ascii_digit()
            && bytes[i + 4] == b'-'
            && bytes[i + 5].is_ascii_digit()
            && bytes[i + 6].is_ascii_digit()
            && bytes[i + 7] == b'-'
            && bytes[i + 8].is_ascii_digit()
            && bytes[i + 9].is_ascii_digit()
            && bytes[i + 10] == b'T'
        {
            let mut j = i + 11;
            while j < bytes.len()
                && (bytes[j].is_ascii_digit() || bytes[j] == b'-')
            {
                j += 1;
            }
            if j < bytes.len() && bytes[j] == b'Z' {
                return Some(name[i..=j].to_string());
            }
        }
    }
    None
}

fn cmd_update_expect(env: &mut CheatEnv, args: &CheatArgs, doc: &JsVal, cases: &[JsVal]) -> i32 {
    if args.because.is_empty() {
        env.stderr.push(
            "--update-expect 必须带 --because \"<CD 编号> <裁定一句话>\"".to_string(),
        );
        return 2;
    }
    let today = slice_utf16(&env.now_iso(), 0, 10);
    let today_v = JsVal::String(today);
    let mut changed = false;
    let mut next_cases: Vec<JsVal> = cases.to_vec();
    for id in args.update_expect.iter() {
        let idx = next_cases
            .iter()
            .position(|c| prop(c, "caseId").js_to_string() == *id);
        let idx = match idx {
            Some(i) => i,
            None => {
                env.stderr.push(format!("caseId 不存在: {}", id));
                return 2;
            }
        };
        let interp = latest_archived_interp(&env.data_dir(), id);
        let interp = match interp {
            Some(v) => v,
            None => {
                env.stderr.push(format!(
                    "{} 无 run 存档判读——先跑一次 --only {} 再更新（不重烧 Jev，以已跑结果为准）",
                    id, id
                ));
                return 1;
            }
        };
        let old_expect = prop(&next_cases[idx], "expect");
        let verdict = prop(&old_expect, "verdict");
        let verdict_display = compact_stringify(&verdict);
        env.logs.push(format!(
            "{}: expect 留痕更新（D3.5 机器不写 verdict——expect.verdict 人工改写：{}）  because={}",
            id, verdict_display, args.because
        ));
        next_cases[idx] = update_expect(
            &next_cases[idx],
            &interp,
            &JsVal::String(args.because.clone()),
            &today_v,
        );
        changed = true;
    }
    if changed && !args.dry {
        let mut next_doc = doc.clone();
        set_key(&mut next_doc, "cases", JsVal::array(next_cases));
        if let Err(e) = write_fixtures_safely(env, &next_doc) {
            env.stderr.push(format!("FATAL {}", e));
            return 1;
        }
    } else if changed {
        env.logs.push("--dry：未写回 fixtures".to_string());
    }
    0
}

// ───────────────────────── replay ─────────────────────────

fn cmd_replay(env: &mut CheatEnv, args: &CheatArgs, cases: &[JsVal]) -> i32 {
    let data_dir = env.data_dir();
    let file = match &args.replay_file {
        Some(f) if !f.is_empty() => {
            let p = Path::new(f);
            if p.is_absolute() {
                f.clone()
            } else {
                data_dir.join(f).to_string_lossy().to_string()
            }
        }
        _ => {
            let rd = match fs::read_dir(&data_dir) {
                Ok(r) => r,
                Err(e) => {
                    // JS replay.mjs readdirSync uncaught ENOENT → exit 1.
                    env.stderr
                        .push(format!("❌ Error: ENOENT: no such file or directory, scandir '{}': {}", data_dir.display(), e));
                    return 1;
                }
            };
            let mut names: Vec<String> = rd
                .flatten()
                .map(|e| e.file_name().to_string_lossy().to_string())
                .filter(|n| n.starts_with("cd-run-") && n.ends_with(".json"))
                .collect();
            names.sort();
            match names.last() {
                Some(n) => n.clone(),
                None => {
                    env.stderr.push("data/ 无 cd-run 存档".to_string());
                    return 2;
                }
            }
        }
    };
    let text = match fs::read_to_string(&file) {
        Ok(t) => t,
        Err(e) => {
            env.stderr.push(format!("❌ Error: read {}: {}", file, e));
            return 1;
        }
    };
    let archive = match parse_ordered(&text) {
        Ok(d) => d,
        Err(e) => {
            env.stderr.push(format!("❌ SyntaxError: {}", e));
            return 1;
        }
    };
    let by_id: Vec<(String, JsVal)> = cases
        .iter()
        .map(|c| (prop(c, "caseId").js_to_string(), c.clone()))
        .collect();
    env.logs.push(format!(
        "存档: {}  questionVersion={}  跑时={}",
        file,
        prop(&archive, "questionVersion").js_to_string(),
        prop(&archive, "ranAt").js_to_string()
    ));
    env.logs.push("（D3.5 判定层停产——重放=观测数据分析，无 verdict 对拍；expect.verdict=人工裁定类标签）".to_string());

    struct ReplayRow {
        case_id: String,
        cls: Option<String>,
        obs_err: Option<String>,
        obs: Option<JsVal>,
    }
    let mut rows: Vec<ReplayRow> = Vec::new();
    let mut no_answers = 0usize;
    if let JsVal::Array(results) = prop(&archive, "results") {
        for r in results.iter() {
            let case_id = prop(r, "caseId").js_to_string();
            let c = by_id.iter().find(|(id, _)| *id == case_id).map(|(_, c)| c.clone());
            let c = match c {
                Some(c) => c,
                None => continue,
            };
            if prop(r, "error").js_truthy()
                || prop(r, "minTicksSkipped").js_truthy()
                || prop(r, "dry").js_truthy()
            {
                continue;
            }
            let answers = prop(r, "answersRaw");
            if !answers.js_truthy() {
                no_answers += 1;
                continue;
            }
            let anchors_v = prop(r, "anchors");
            let anchors = if anchors_v.is_nullish() { JsVal::Null } else { anchors_v };
            match build_observation(&answers, &anchors) {
                Ok(obs) => rows.push(ReplayRow {
                    case_id,
                    cls: {
                        let v = prop(&prop(&c, "expect"), "verdict");
                        if v.is_nullish() { None } else { Some(v.js_to_string()) }
                    },
                    obs_err: None,
                    obs: Some(obs),
                }),
                Err(e) => rows.push(ReplayRow {
                    case_id,
                    cls: {
                        let v = prop(&prop(&c, "expect"), "verdict");
                        if v.is_nullish() { None } else { Some(v.js_to_string()) }
                    },
                    obs_err: Some(e.message),
                    obs: None,
                }),
            }
        }
    }
    if no_answers > 0 {
        env.logs.push(format!(
            "⚠ {} 行无 answersRaw（旧版存档）——已跳过",
            no_answers
        ));
    }
    let classes = ["cheat", "unhealthy", "healthy"];
    let lvl: Vec<&str> = LEVEL_ORDER_KEYS.iter().map(|(k, _)| *k).collect();

    env.logs.push(String::new());
    env.logs.push("== 现象档位×人工裁定类分布（none/weak/moderate/strong；sbw 行=none/burst）==".to_string());
    let mut all_ph: Vec<&str> = PHENOMENON_IDS.to_vec();
    all_ph.extend(EXT_PHENOMENON_IDS.iter().copied());
    for ph in all_ph {
        let lv: Vec<&str> = if ph == "stall_burst_wave" {
            STALL_BURST_LEVELS.to_vec()
        } else {
            lvl.clone()
        };
        let cells: Vec<String> = classes
            .iter()
            .map(|k| {
                let mut null_n = 0usize;
                let mut counts: Vec<(String, usize)> = lv.iter().map(|l| ((*l).to_string(), 0)).collect();
                for r in rows.iter() {
                    if r.cls.as_deref() != Some(*k) {
                        continue;
                    }
                    if let Some(obs) = &r.obs {
                        let v = if EXT_PHENOMENON_IDS.contains(&ph) {
                            prop(&prop(obs, "extLevels"), ph)
                        } else {
                            prop(&prop(obs, "phenomena"), ph)
                        };
                        if v.is_nullish() {
                            null_n += 1;
                        } else {
                            let vs = v.js_to_string();
                            if let Some(pos) = counts.iter().position(|(x, _)| *x == vs) {
                                counts[pos].1 += 1;
                            } else if let Some(pos) = counts.iter().position(|(x, _)| *x == vs) {
                                // unreachable; kept for clarity
                                counts[pos].1 = 1;
                            } else {
                                counts.push((vs, 1));
                            }
                        }
                    }
                }
                // JS quirk: out-of-domain values overwrite (`d[v] = 1`).
                let mut extra_seen: Vec<(String, usize)> = Vec::new();
                for r in rows.iter() {
                    if r.cls.as_deref() != Some(*k) {
                        continue;
                    }
                    if let Some(obs) = &r.obs {
                        let v = if EXT_PHENOMENON_IDS.contains(&ph) {
                            prop(&prop(obs, "extLevels"), ph)
                        } else {
                            prop(&prop(obs, "phenomena"), ph)
                        };
                        if !v.is_nullish() {
                            let vs = v.js_to_string();
                            if !lv.iter().any(|l| *l == vs) {
                                if let Some(pos) = extra_seen.iter().position(|(x, _)| *x == vs) {
                                    extra_seen[pos].1 = 1;
                                } else {
                                    extra_seen.push((vs, 1));
                                }
                            }
                        }
                    }
                }
                let mut s = format!(
                    "{}: {}",
                    k,
                    lv.iter()
                        .map(|l| {
                            counts
                                .iter()
                                .find(|(x, _)| x == l)
                                .map(|(_, n)| *n)
                                .unwrap_or(0)
                                .to_string()
                        })
                        .collect::<Vec<_>>()
                        .join("/")
                );
                if null_n > 0 {
                    s.push_str(&format!("/{}null", null_n));
                }
                if !extra_seen.is_empty() {
                    s.push_str(&format!(
                        " 域外:{}",
                        extra_seen
                            .iter()
                            .map(|(x, n)| format!("{}×{}", x, n))
                            .collect::<Vec<_>>()
                            .join(",")
                    ));
                }
                s
            })
            .collect();
        env.logs
            .push(format!("  {} {}", pad_end(ph, 24), cells.join("  |  ")));
    }

    env.logs.push(String::new());
    env.logs
        .push("== 活跃度档×人工裁定类分布（low/mid/high/ultra；<D3.5 存档缺席=null）==".to_string());
    {
        let cells: Vec<String> = classes
            .iter()
            .map(|k| {
                let mut d: Vec<(String, usize)> = ACTIVITY_LEVELS
                    .iter()
                    .map(|l| ((*l).to_string(), 0))
                    .collect();
                let mut null_n = 0usize;
                for r in rows.iter() {
                    if r.cls.as_deref() != Some(*k) {
                        continue;
                    }
                    if let Some(obs) = &r.obs {
                        let al = prop(obs, "activityLevel");
                        let v = if al.js_truthy() { prop(&al, "bucket") } else { JsVal::Null };
                        if v.is_nullish() {
                            null_n += 1;
                        } else {
                            let vs = v.js_to_string();
                            if let Some(pos) = d.iter().position(|(x, _)| *x == vs) {
                                d[pos].1 += 1;
                            }
                        }
                    }
                }
                let mut s = format!(
                    "{}: {}",
                    k,
                    d.iter().map(|(_, n)| n.to_string()).collect::<Vec<_>>().join("/")
                );
                if null_n > 0 {
                    s.push_str(&format!("/{}null", null_n));
                }
                s
            })
            .collect();
        env.logs.push(format!(
            "  {} {}",
            pad_end("activity_level", 24),
            cells.join("  |  ")
        ));
    }

    env.logs.push(String::new());
    env.logs
        .push("== 捆绑主导度档×人工裁定类分布（low/mid/high；<D3.8 存档缺席=null）==".to_string());
    {
        let cells: Vec<String> = classes
            .iter()
            .map(|k| {
                let mut d: Vec<(String, usize)> = BUNDLED_LEVELS
                    .iter()
                    .map(|l| ((*l).to_string(), 0))
                    .collect();
                let mut null_n = 0usize;
                for r in rows.iter() {
                    if r.cls.as_deref() != Some(*k) {
                        continue;
                    }
                    if let Some(obs) = &r.obs {
                        let bd = prop(obs, "bundledDominance");
                        let v = if bd.js_truthy() { prop(&bd, "bucket") } else { JsVal::Null };
                        if v.is_nullish() {
                            null_n += 1;
                        } else {
                            let vs = v.js_to_string();
                            if let Some(pos) = d.iter().position(|(x, _)| *x == vs) {
                                d[pos].1 += 1;
                            }
                        }
                    }
                }
                let mut s = format!(
                    "{}: {}",
                    k,
                    d.iter().map(|(_, n)| n.to_string()).collect::<Vec<_>>().join("/")
                );
                if null_n > 0 {
                    s.push_str(&format!("/{}null", null_n));
                }
                s
            })
            .collect();
        env.logs.push(format!(
            "  {} {}",
            pad_end("bundled_dom", 24),
            cells.join("  |  ")
        ));
    }

    env.logs.push(String::new());
    env.logs.push(
        "== 持仓占比锚分布（med / q25 / q75 / null 数；D3.0 存档无锚行全 null）==".to_string(),
    );
    let med = |arr: &[Option<f64>]| -> Option<f64> {
        let mut s: Vec<f64> = arr.iter().filter_map(|x| *x).collect();
        s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        if s.is_empty() { None } else { Some(s[s.len() / 2]) }
    };
    let q = |arr: &[Option<f64>], p: f64| -> Option<f64> {
        let mut s: Vec<f64> = arr.iter().filter_map(|x| *x).collect();
        s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        if s.is_empty() { None } else { Some(s[((s.len() as f64 * p).floor() as usize).min(s.len() - 1)]) }
    };
    for key in ["sameBlockHoldPct", "equalBandHoldPct"] {
        for k in classes {
            let arr: Vec<Option<f64>> = rows
                .iter()
                .filter(|r| r.cls.as_deref() == Some(k))
                .map(|r| match &r.obs {
                    Some(obs) => {
                        let a = prop(obs, "anchors");
                        if a.js_truthy() {
                            let v = prop(&a, key);
                            if v.is_nullish() { None } else { Some(to_num(&v)) }
                        } else {
                            None
                        }
                    }
                    None => None,
                })
                .collect();
            if arr.iter().any(|v| v.is_some()) || !arr.is_empty() {
                let fmt_opt = |v: Option<f64>| match v {
                    Some(x) => jsnum::number_to_string(x),
                    None => "null".to_string(),
                };
                let null_n = arr.iter().filter(|v| v.is_none()).count();
                env.logs.push(format!(
                    "  {} {} med={}  q25={}  q75={}  null={}",
                    slice_utf16(key, 0, 2),
                    pad_end(k, 10),
                    fmt_opt(med(&arr)),
                    fmt_opt(q(&arr, 0.25)),
                    fmt_opt(q(&arr, 0.75)),
                    null_n
                ));
            }
        }
    }
    if rows.iter().any(|r| r.obs_err.is_some()) {
        env.logs.push(String::new());
        env.logs.push("== 组装异常（fail-loud 留痕，不静默）==".to_string());
        for r in rows.iter() {
            if let Some(e) = &r.obs_err {
                env.logs.push(format!("  {} {}", pad_end(&r.case_id, 5), e));
            }
        }
    }
    if let Some(show_id) = &args.show {
        let r = rows.iter().find(|x| x.case_id == *show_id);
        let r = match r {
            Some(r) => r,
            None => {
                env.stderr.push(format!("\n--show {} 无重放行", show_id));
                return 2;
            }
        };
        env.logs.push(String::new());
        env.logs.push(format!("== {} 观测明细 ==", show_id));
        let act = match &r.obs {
            Some(obs) => {
                let a = prop(obs, "activityLevel");
                if a.js_truthy() { prop(&a, "bucket").js_to_string() } else { "null".to_string() }
            }
            None => "null".to_string(),
        };
        let bd = match &r.obs {
            Some(obs) => {
                let a = prop(obs, "bundledDominance");
                if a.js_truthy() { prop(&a, "bucket").js_to_string() } else { "null".to_string() }
            }
            None => "null".to_string(),
        };
        let anchor_val = |k: &str| -> String {
            match &r.obs {
                Some(obs) => {
                    let a = prop(obs, "anchors");
                    if a.js_truthy() {
                        let v = prop(&a, k);
                        if v.is_nullish() { "-".to_string() } else { v.js_to_string() }
                    } else {
                        "-".to_string()
                    }
                }
                None => "-".to_string(),
            }
        };
        env.logs.push(format!(
            "  人工裁定={}  activity={}  bundled={}  sbHold={} eqHold={}",
            r.cls.clone().unwrap_or_else(|| "（未裁定）".to_string()),
            act,
            bd,
            anchor_val("sameBlockHoldPct"),
            anchor_val("equalBandHoldPct")
        ));
        if let Some(obs) = &r.obs {
            for ph in PHENOMENON_IDS {
                env.logs.push(format!(
                    "  {} {}",
                    pad_end(ph, 24),
                    prop(&prop(obs, "phenomena"), ph).js_to_string()
                ));
            }
            for ph in EXT_PHENOMENON_IDS {
                env.logs.push(format!(
                    "  {} {}",
                    pad_end(ph, 24),
                    prop(&prop(obs, "extLevels"), ph).js_to_string()
                ));
            }
        }
    }
    0
}

// ───────────────────────── dispatch ─────────────────────────

pub fn run_with_env(cli_args: &[String], env: &mut CheatEnv) -> i32 {
    let args = match parse_args(cli_args) {
        Ok(a) => a,
        Err(msg) => {
            env.stderr.push(msg);
            return 2;
        }
    };
    // JS main order: parse → load/validate fixtures → --list → --add → --experiment → --update-expect → run.
    let (doc, cases) = match read_fixtures(env) {
        Ok((d, c, _)) => (d, c),
        Err(code) => return code,
    };
    if args.list {
        cmd_list(env, &cases);
        return 0;
    }
    if let Some(add) = &args.add {
        if add.is_empty() {
            env.stderr
                .push("--add 必须带地址（--add <addr>；空值不静默跑全量 run）".to_string());
            return 2;
        }
        if args.case_id.as_deref().unwrap_or("").is_empty() {
            env.stderr.push("--add 必须带 --case <CDn>".to_string());
            return 2;
        }
        if args.note.is_empty() {
            env.stderr.push("--add 必须带 --note（案由留痕）".to_string());
            return 2;
        }
        return live_llm_guard(env, "cheat-regression --add");
    }
    if args.replay {
        return cmd_replay(env, &args, &cases);
    }
    if let Some(exp_id) = &args.experiment {
        if !exp_id.is_empty() && !args.dry {
            return live_llm_guard(env, "cheat-regression --experiment");
        }
        if !exp_id.is_empty() {
            return cmd_experiment(env, &args, &doc, &cases);
        }
    }
    if !args.update_expect.is_empty() {
        return cmd_update_expect(env, &args, &doc, &cases);
    }
    if !args.dry {
        return live_llm_guard(env, "cheat-regression run");
    }
    cmd_run(env, &args, &cases)
}

pub fn run_cli_subcommand(args: &[String]) -> i32 {
    let root = std::env::var("RJ_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let clock: Rc<dyn Clock> = Rc::new(richer_core::SystemClock);
    let store = crate::prod_gateways::ProdStore::from_env();
    let mut env = CheatEnv::new(
        root,
        clock,
        Box::new(crate::prod_gateways::ProdCheatGateway::new(store)),
    );
    let code = run_with_env(args, &mut env);
    for l in env.logs.iter() {
        println!("{}", l);
    }
    for e in env.stderr.iter() {
        eprintln!("{}", e);
    }
    code
}

