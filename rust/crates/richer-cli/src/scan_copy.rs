//! `scan-copy-trade-clusters` CLI (M3-T13, `scripts/scan-copy-trade-clusters.cjs`
//! baseline `093732b3`). Read-only wss_price_ticks scan (DB via injected
//! [`CopyScanGateway`]) → pair cache gz → matrix v3 + final roster report;
//! `--commit` writes `config/rosters/copy-wallet-roster.json` only when all
//! anchors hit. `--from-cache` works standalone (no DB).
//!
//! Pure pass1/pass2/dump/load/report live in `richer_analysis::copy_scan`;
//! copy-roster criterion lives in `richer_analysis::roster::build_roster_pairs`.
//! Zero real DB/network; CLI binary gateway is an `Unavailable*` fail-loud stub.

use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use richer_analysis::copy_scan::{
    dump_pairs_payload, fly_buyers_from_meta_opt, format_load_cache_line, normalize_tick_row,
    parse_pairs_cache, pass1, pass2, report, roster_pairs_from_loaded, roster_pairs_from_scan,
    to_locale_string, PairStat, ScanRow, ANCHORS, PAGE,
};
use richer_analysis::jsutil::{prop, to_fixed_str};
use richer_analysis::jstime::to_iso_string;
use richer_analysis::roster::{build_roster_pairs, RosterOpts, RosterPair};
use richer_backtest::gzip::{gunzip, gzip};
use richer_core::jsnum;
use richer_core::Clock;
use richer_core::SystemClock;
use richer_strategy::JsVal;

use crate::tools_json::{parse_ordered, pretty_stringify_indent};

pub const USAGE: &str = "用法（在 182 跑；红线：重查询不去本地）：
  richer scan-copy-trade-clusters [--days 14] [--min-tokens 5] [--block-win 5] [--sell-win 8]
     [--co-token-thr 3] [--min-followers 2] [--commit]
     [--extreme-co 200] [--extreme-ratio 0.8] [--rescue-hops 1] [--no-orphan-rescue]
     [--from-cache] [--member-needs-leader] [--sell-sync-thr N] [--even-thr N]
  --commit 缺省只打印报告不写名单文件；--from-cache 复用 data/offline-cache/copy-trade-pairs.json.gz
  对应 JS: scripts/scan-copy-trade-clusters.cjs（RJ_ROOT 或 cwd 为仓库根）";

/// `wss_price_ticks` page gateway:
/// `select('id, token_address, trade_type, trader_address, sender_address, bnb_amount, block_number, block_time')`
/// `.gt('id', after_id).order('id',{ascending:true}).limit(limit)` (+ `.gte('block_time', since_iso)` when Some).
pub trait CopyScanGateway {
    fn fetch_ticks_page(
        &mut self,
        after_id: f64,
        since_iso: Option<&str>,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
}

pub struct UnavailableCopyScanGateway;
impl CopyScanGateway for UnavailableCopyScanGateway {
    fn fetch_ticks_page(
        &mut self,
        _after_id: f64,
        _since_iso: Option<&str>,
        _limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        Err("scan-copy-trade-clusters: 真实 DB 网关未接线（需宿主注入 CopyScanGateway）".to_string())
    }
}

pub struct CopyScanEnv {
    pub root: PathBuf,
    pub clock: Rc<dyn Clock>,
    pub gateway: Box<dyn CopyScanGateway>,
    pub stdout: String,
    pub stderr: String,
}

impl CopyScanEnv {
    pub fn with_gateway(
        root: PathBuf,
        clock: Rc<dyn Clock>,
        gateway: Box<dyn CopyScanGateway>,
    ) -> Self {
        CopyScanEnv {
            root,
            clock,
            gateway,
            stdout: String::new(),
            stderr: String::new(),
        }
    }

    fn out_line(&mut self, s: &str) {
        self.stdout.push_str(s);
        self.stdout.push('\n');
    }

    fn err_line(&mut self, s: &str) {
        self.stderr.push_str(s);
        self.stderr.push('\n');
    }
}

fn js_num_str(x: f64) -> String {
    jsnum::number_to_string(x)
}

fn arg_of(argv: &[String], name: &str, default: f64) -> f64 {
    match argv.iter().position(|a| a == name) {
        Some(i) => match argv.get(i + 1) {
            Some(v) => JsVal::str(v.clone()).js_to_number(),
            None => default,
        },
        None => default,
    }
}

fn has_flag(argv: &[String], flag: &str) -> bool {
    argv.iter().any(|a| a == flag)
}

fn pad_start(s: &str, width: usize) -> String {
    let n = s.encode_utf16().count();
    if n >= width {
        s.to_string()
    } else {
        format!("{}{}", " ".repeat(width - n), s)
    }
}

fn pad_end(s: &str, width: usize) -> String {
    let n = s.encode_utf16().count();
    if n >= width {
        s.to_string()
    } else {
        format!("{}{}", s, " ".repeat(width - n))
    }
}

fn fs_err_msg(path: &Path, e: &std::io::Error) -> String {
    let p = path.to_string_lossy();
    match e.kind() {
        std::io::ErrorKind::NotFound => {
            format!("Error: ENOENT: no such file or directory, open '{}'", p)
        }
        std::io::ErrorKind::PermissionDenied => {
            format!("Error: EACCES: permission denied, open '{}'", p)
        }
        _ => format!("Error: {}", e),
    }
}

enum FetchMeta {
    Fresh { days: f64, min_tokens: f64, block_win: f64, sell_win: f64 },
    Cache(JsVal),
}

impl FetchMeta {
    fn get(&self, key: &str) -> JsVal {
        match self {
            FetchMeta::Fresh { days, min_tokens, block_win, sell_win } => match key {
                "days" => JsVal::Number(*days),
                "minTokens" => JsVal::Number(*min_tokens),
                "blockWin" => JsVal::Number(*block_win),
                "sellWin" => JsVal::Number(*sell_win),
                _ => JsVal::Undefined,
            },
            FetchMeta::Cache(meta) => prop(meta, key),
        }
    }
}

fn fetch_all(
    env: &mut CopyScanEnv,
    since_ms: f64,
    since_iso: &str,
) -> Result<Vec<ScanRow>, String> {
    // Probe: gte(block_time)+order(id) shape may time out on planner; fall back
    // to full-table id keyset + in-memory time filter.
    let mut with_time_filter = true;
    if let Err(e) = env.gateway.fetch_ticks_page(0.0, Some(since_iso), PAGE) {
        env.out_line(&format!(
            "[形状] gte(block_time) 形状不可用（{}），退全表 id keyset + 内存时间过滤",
            e
        ));
        with_time_filter = false;
    }
    let mut rows: Vec<ScanRow> = Vec::new();
    let mut last_id = 0.0_f64;
    let mut pages = 0usize;
    let mut fetch_total = 0usize;
    let t0 = env.clock.now_ms();
    loop {
        let since_arg = if with_time_filter { Some(since_iso) } else { None };
        let data = env
            .gateway
            .fetch_ticks_page(last_id, since_arg, PAGE)
            .map_err(|e| format!("Error: {}", e))?;
        for row in &data {
            if let Some(sr) = normalize_tick_row(row, with_time_filter, since_ms)? {
                rows.push(sr);
            }
        }
        pages += 1;
        fetch_total += data.len();
        let last = match data.last() {
            Some(v) => v,
            None => {
                return Err(
                    "TypeError: Cannot read properties of undefined (reading 'id')".to_string(),
                )
            }
        };
        last_id = richer_analysis::jsutil::to_num(&prop(last, "id"));
        if pages % 500 == 0 {
            let mins = (env.clock.now_ms() - t0) / 60000.0;
            env.out_line(&format!(
                "[拉取] {} 行（内存 {}），{} min",
                fetch_total,
                rows.len(),
                to_fixed_str(mins, 1)
            ));
        }
        if data.len() < PAGE {
            break;
        }
    }
    let mins = (env.clock.now_ms() - t0) / 60000.0;
    env.out_line(&format!(
        "[拉取] 完成：DB {} 行 → 内存 {} 行（{} 万，{} min）",
        fetch_total,
        rows.len(),
        to_fixed_str(rows.len() as f64 / 1e4, 1),
        to_fixed_str(mins, 1)
    ));
    Ok(rows)
}

fn dump_pairs(
    env: &mut CopyScanEnv,
    pairs: &[(String, PairStat)],
    rows: &[ScanRow],
    meta_v: &JsVal,
    min_tokens: f64,
) -> Result<Vec<String>, String> {
    let dump = dump_pairs_payload(meta_v, pairs, rows, min_tokens);
    let payload_text = dump.payload.js_json_stringify();
    let bytes = gzip(payload_text.as_bytes());
    let path = env
        .root
        .join("data")
        .join("offline-cache")
        .join("copy-trade-pairs.json.gz");
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| fs_err_msg(parent, &e))?;
    }
    fs::write(&path, &bytes).map_err(|e| fs_err_msg(&path, &e))?;
    env.out_line(&format!(
        "[缓存] pair 统计 dump → {}（{} 对，{} MB）",
        path.display(),
        to_locale_string(dump.pairs_count as f64),
        to_fixed_str(bytes.len() as f64 / 1e6, 1)
    ));
    Ok(dump.fly_buyers)
}

fn load_pairs_cache(
    env: &mut CopyScanEnv,
) -> Result<(Vec<(String, JsVal)>, JsVal, Vec<String>), String> {
    let path = env
        .root
        .join("data")
        .join("offline-cache")
        .join("copy-trade-pairs.json.gz");
    let gz = fs::read(&path).map_err(|e| fs_err_msg(&path, &e))?;
    let raw = gunzip(&gz).map_err(|e| format!("Error: {}", e.0))?;
    let text = String::from_utf8_lossy(&raw).to_string();
    let parsed = parse_ordered(&text).map_err(|e| format!("SyntaxError: {}", e))?;
    let loaded = parse_pairs_cache(&parsed)?;
    let line = format_load_cache_line(&parsed, loaded.pairs.len())?;
    env.out_line(&line);
    let fly = fly_buyers_from_meta_opt(&loaded.meta)?;
    Ok((loaded.pairs, loaded.meta, fly))
}

fn full_report(env: &mut CopyScanEnv, wallets: &[JsVal], fly_buyers: &[String]) -> bool {
    let r = report(wallets, fly_buyers);
    let leaders = wallets
        .iter()
        .filter(|w| matches!(prop(w, "role"), JsVal::String(ref s) if s == "leader"))
        .count();
    let members = wallets.len() - leaders;
    env.out_line(&format!(
        "\n════════ 名单 {} 钱包（leader {} / member {}）════════",
        wallets.len(),
        leaders,
        members
    ));
    env.out_line("\n[锚检查]（未命中=判据失准，调参重跑，绝不 --commit）");
    for a in ANCHORS.iter() {
        let hit = wallets
            .iter()
            .find(|w| matches!(prop(w, "address"), JsVal::String(ref s) if s == a));
        let line = match hit {
            Some(w) => format!(
                "  {} ✅ role={} followers={} co={} 卖同步={} 等额={}",
                a,
                prop(w, "role").js_to_string(),
                prop(w, "followers").js_to_string(),
                prop(w, "coTokens").js_to_string(),
                prop(w, "syncedSells").js_to_string(),
                prop(w, "evenBuys").js_to_string(),
            ),
            None => format!("  {} ❌ 未命中", a),
        };
        env.out_line(&line);
    }
    let hit_suffix = if r.fly_hits.is_empty() {
        String::new()
    } else {
        format!("：{}", r.fly_hits.join(", "))
    };
    env.out_line(&format!(
        "\n[FLY 簇检查] 买家 {}，名单命中 {}{}",
        r.fly_buyers,
        r.fly_hits.len(),
        hit_suffix
    ));
    env.out_line("\n[Top 强度样本 20]");
    for w in wallets.iter().take(20) {
        env.out_line(&format!(
            "  {} followers={} co={} 卖同步={} 等额={} {}",
            pad_end(&prop(w, "role").js_to_string(), 6),
            pad_start(&prop(w, "followers").js_to_string(), 3),
            pad_start(&prop(w, "coTokens").js_to_string(), 3),
            pad_start(&prop(w, "syncedSells").js_to_string(), 3),
            pad_start(&prop(w, "evenBuys").js_to_string(), 3),
            prop(w, "address").js_to_string(),
        ));
    }
    r.anchor_ok
}

fn scan_inner(argv: &[String], env: &mut CopyScanEnv) -> Result<i32, String> {
    if has_flag(argv, "--help") || has_flag(argv, "-h") {
        env.out_line(USAGE);
        return Ok(0);
    }
    let days = arg_of(argv, "--days", 14.0);
    let min_tokens = arg_of(argv, "--min-tokens", 5.0);
    let block_win = arg_of(argv, "--block-win", 5.0);
    let sell_win = arg_of(argv, "--sell-win", 8.0);
    let co_token_thr = arg_of(argv, "--co-token-thr", 3.0);
    let min_followers = arg_of(argv, "--min-followers", 2.0);
    let orphan_rescue = !has_flag(argv, "--no-orphan-rescue");
    let extreme_co = arg_of(argv, "--extreme-co", 200.0);
    let extreme_ratio = arg_of(argv, "--extreme-ratio", 0.8);
    let rescue_hops = arg_of(argv, "--rescue-hops", 1.0);
    let commit = has_flag(argv, "--commit");
    let from_cache = has_flag(argv, "--from-cache");
    let member_needs_leader_final = has_flag(argv, "--member-needs-leader");
    let final_sell_sync_thr = arg_of(argv, "--sell-sync-thr", 0.0);
    let final_even_thr = arg_of(argv, "--even-thr", 0.0);

    let now_ms = env.clock.now_ms();
    let since_ms = now_ms - days * 86400e3;
    let since_iso = match to_iso_string(since_ms) {
        Ok(v) => v,
        Err(e) => {
            // Module-load RangeError (outside the IIFE's FATAL catch in JS).
            env.err_line(&format!("RangeError: {}", e));
            return Ok(1);
        }
    };

    env.out_line(&format!(
        "[参数] days={} minTokens={} blockWin={} sellWin={} commit={}{}",
        js_num_str(days),
        js_num_str(min_tokens),
        js_num_str(block_win),
        js_num_str(sell_win),
        if commit { "true" } else { "false" },
        if from_cache { "（读缓存，取数参数以缓存 meta 为准）" } else { "" }
    ));

    let roster_pairs: Vec<RosterPair>;
    let meta: FetchMeta;
    let fly_buyers: Vec<String>;
    if from_cache {
        let (pairs, meta_v, fly) = load_pairs_cache(env)?;
        roster_pairs = roster_pairs_from_loaded(&pairs);
        meta = FetchMeta::Cache(meta_v);
        fly_buyers = fly;
    } else {
        let rows = fetch_all(env, since_ms, &since_iso)?;
        if rows.is_empty() {
            env.err_line("空数据，中止");
            return Ok(1);
        }
        let p1 = pass1(&rows, min_tokens);
        env.out_line(&format!(
            "[Pass1] 钱包 {} → 活跃（>= {} token）{}",
            p1.wallet_count,
            js_num_str(min_tokens),
            p1.active.len()
        ));
        let p2 = pass2(&rows, &p1.active, block_win, sell_win);
        env.out_line(&format!(
            "[Pass2] token 首买索引 {}，配对评估 {} 次，pair 总数 {}",
            p2.token_index_count,
            to_locale_string(p2.pair_eval),
            to_locale_string(p2.pairs.len() as f64)
        ));
        let fetch_meta_v = JsVal::object_pairs([
            ("days", JsVal::Number(days)),
            ("minTokens", JsVal::Number(min_tokens)),
            ("blockWin", JsVal::Number(block_win)),
            ("sellWin", JsVal::Number(sell_win)),
        ]);
        let fly = dump_pairs(env, &p2.pairs, &rows, &fetch_meta_v, min_tokens)?;
        roster_pairs = roster_pairs_from_scan(&p2.pairs);
        meta = FetchMeta::Fresh { days, min_tokens, block_win, sell_win };
        fly_buyers = fly;
    }

    // ── calibration matrix v3 (memberNeedsLeader=on; rescue on/off delta) ──
    env.out_line("\n════════ 定标矩阵 v3（memberNeedsLeader=on）════════");
    env.out_line("coThr  sync/even  minFol  名单   leader  锚   FLY命中  救援+");
    for co_thr in [50.0_f64, 100.0, 200.0, 240.0] {
        for (sell_sync_thr, even_thr) in [(0.0_f64, 0.0_f64), (5.0, 10.0), (20.0, 40.0), (100.0, 200.0)] {
            for min_fol in [2.0_f64, 5.0, 10.0, 20.0] {
                let on_opts = RosterOpts {
                    co_thr,
                    sell_sync_thr,
                    even_thr,
                    min_followers: min_fol,
                    member_needs_leader: true,
                    orphan_rescue,
                    extreme_co,
                    extreme_ratio,
                    rescue_hops,
                };
                let off_opts = RosterOpts {
                    co_thr,
                    sell_sync_thr,
                    even_thr,
                    min_followers: min_fol,
                    member_needs_leader: true,
                    orphan_rescue: false,
                    extreme_co,
                    extreme_ratio,
                    rescue_hops,
                };
                let on = build_roster_pairs(&roster_pairs, &on_opts);
                let off = build_roster_pairs(&roster_pairs, &off_opts);
                let rep = report(&on.wallets, &fly_buyers);
                let leaders = on
                    .wallets
                    .iter()
                    .filter(|w| matches!(prop(w, "role"), JsVal::String(ref s) if s == "leader"))
                    .count();
                let size = on.wallets.len();
                let rescue = size as f64 - off.wallets.len() as f64;
                let rescue_txt = if rescue != 0.0 {
                    format!("+{}", js_num_str(rescue))
                } else {
                    "  0".to_string()
                };
                env.out_line(&format!(
                    "{}  {}/{}   {}  {}  {}  {}  {}  {}",
                    pad_start(&js_num_str(co_thr), 5),
                    pad_start(&js_num_str(sell_sync_thr), 3),
                    pad_start(&js_num_str(even_thr), 3),
                    pad_start(&js_num_str(min_fol), 5),
                    pad_start(&js_num_str(size as f64), 5),
                    pad_start(&js_num_str(leaders as f64), 5),
                    if rep.anchor_ok { "✅" } else { "❌" },
                    pad_start(&js_num_str(rep.fly_hits.len() as f64), 5),
                    rescue_txt
                ));
            }
        }
    }

    // ── final parameters (CLI overrides; memberNeedsLeader defaults false) ──
    env.out_line(&format!(
        "\n[终版] coThr={} sellSyncThr={} evenThr={} minFollowers={} memberNeedsLeader={} orphanRescue={} extremeCo={} extremeRatio={}",
        js_num_str(co_token_thr),
        js_num_str(final_sell_sync_thr),
        js_num_str(final_even_thr),
        js_num_str(min_followers),
        if member_needs_leader_final { "true" } else { "false" },
        if orphan_rescue { "true" } else { "false" },
        js_num_str(extreme_co),
        js_num_str(extreme_ratio)
    ));
    let final_opts = RosterOpts {
        co_thr: co_token_thr,
        sell_sync_thr: final_sell_sync_thr,
        even_thr: final_even_thr,
        min_followers,
        member_needs_leader: member_needs_leader_final,
        orphan_rescue,
        extreme_co,
        extreme_ratio,
        rescue_hops,
    };
    let final_res = build_roster_pairs(&roster_pairs, &final_opts);
    if !final_res.rescued.is_empty() {
        env.out_line(&format!(
            "\n[救援臂收编] {} 个（孤立强指纹簇全体成员）：",
            final_res.rescued.len()
        ));
        for w in final_res.wallets.iter() {
            let addr = prop(w, "address").js_to_string();
            if !final_res.rescued.iter().any(|x| x == &addr) {
                continue;
            }
            env.out_line(&format!(
                "  co={} 卖同步={} 等额={} {}",
                pad_start(&prop(w, "coTokens").js_to_string(), 4),
                pad_start(&prop(w, "syncedSells").js_to_string(), 4),
                pad_start(&prop(w, "evenBuys").js_to_string(), 4),
                addr
            ));
        }
    }
    let anchor_ok = full_report(env, &final_res.wallets, &fly_buyers);
    if !commit {
        env.out_line("\n（dry-run：未写名单文件。矩阵选档后带参数加 --commit 重跑）");
        return Ok(0);
    }
    if !anchor_ok {
        env.err_line("\n锚检查失败——拒绝写名单，调参重跑");
        return Ok(1);
    }
    let gen_now = to_iso_string(env.clock.now_ms()).map_err(|e| format!("RangeError: {}", e))?;
    let wallet_count = final_res.wallets.len();
    let out_obj = JsVal::object_pairs([
        ("version", JsVal::Number(1.0)),
        ("generatedAt", JsVal::str(gen_now)),
        (
            "params",
            JsVal::object_pairs([
                ("days", meta.get("days")),
                ("minTokens", meta.get("minTokens")),
                ("blockWin", meta.get("blockWin")),
                ("sellWin", meta.get("sellWin")),
                ("coTokenThr", JsVal::Number(co_token_thr)),
                ("sellSyncThr", JsVal::Number(final_sell_sync_thr)),
                ("evenThr", JsVal::Number(final_even_thr)),
                ("minFollowers", JsVal::Number(min_followers)),
                (
                    "memberNeedsLeader",
                    JsVal::Bool(member_needs_leader_final),
                ),
                ("orphanRescue", JsVal::Bool(orphan_rescue)),
                ("extremeCo", JsVal::Number(extreme_co)),
                ("extremeRatio", JsVal::Number(extreme_ratio)),
            ]),
        ),
        ("wallets", JsVal::array(final_res.wallets)),
    ]);
    let roster_path = env
        .root
        .join("config")
        .join("rosters")
        .join("copy-wallet-roster.json");
    if let Some(parent) = roster_path.parent() {
        fs::create_dir_all(parent).map_err(|e| fs_err_msg(parent, &e))?;
    }
    let text = pretty_stringify_indent(&out_obj, 2);
    fs::write(&roster_path, text.as_bytes()).map_err(|e| fs_err_msg(&roster_path, &e))?;
    env.out_line(&format!(
        "\n✅ 名单写入 {}（{} 钱包）——git push 后重启实验进程生效",
        roster_path.display(),
        wallet_count
    ));
    Ok(0)
}

/// Run `scan-copy-trade-clusters` against an injected environment; returns exit code.
pub fn run_scan_copy_trade_clusters(argv: &[String], env: &mut CopyScanEnv) -> i32 {
    match scan_inner(argv, env) {
        Ok(code) => code,
        Err(msg) => {
            env.err_line(&format!("FATAL: {}", msg));
            1
        }
    }
}

pub fn run_scan_copy_trade_clusters_cli(args: &[String]) -> i32 {
    let root = std::env::var("RJ_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let store = crate::prod_gateways::ProdStore::from_env();
    let mut env = CopyScanEnv::with_gateway(
        root,
        Rc::new(SystemClock),
        Box::new(crate::prod_gateways::ProdCopyScanGateway::new(store)),
    );
    let code = run_scan_copy_trade_clusters(args, &mut env);
    print!("{}", env.stdout);
    eprint!("{}", env.stderr);
    code
}
