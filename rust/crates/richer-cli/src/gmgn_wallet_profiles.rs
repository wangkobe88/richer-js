//! `build-gmgn-wallet-profiles` CLI (M3-T7, `scripts/build-gmgn-wallet-profiles.cjs`,
//! baseline 093732b3). GMGN wallet-profile offline backfill into
//! `gmgn_wallet_profiles`.
//!
//! Exact contract (spec `analysis-tools.md` §2.7.1):
//! - args: `--days --since-id --limit --min-bnb --rank-by --period --interval-ms
//!   --refresh-days --max-ban --commit` (days/limit/min-bnb/interval-ms/refresh-days
//!   finite >0, rank-by tokens|trades|bnb, period 7d|30d, GMGN_API_KEY required;
//!   max-ban/since-id unvalidated; top-level errors print `Error: <msg>` exit 1)
//! - stage 1: id keyset scan of `wss_price_ticks` (buy/sell, bnb ≥ min-bnb, page
//!   1000, 200ms sleep/on each non-empty page, wallet = sender||trader lower)
//! - ranking (stable descending; top20 overview; coverage; dry-run stops before DB)
//! - stage 2: existing rows in batches of 50; fresh iff `fetched_at > now-refreshDays`
//! - stage 3: per-wallet API fetch → `apiRow` → 50-row upsert batches
//!   (`num(null)=0`, `num(undefined)=null`; empty-row counter; 30s pause on rate
//!   limit, `max-ban` rounds → flush-best-effort then exit 2; mid-loop upsert
//!   failure → two `[fatal]` lines + exit 3; final `flush(true)` failure → outer
//!   catch `[fatal] Error: ...` exit 1; fail ratio >20% → `[warn]` exit 1).
//!
//! DB and GMGN API are injected via traits. The binary wires the production
//! `ProdGmgnProfilesGateway` (PostgREST service-key safe curl) and
//! `CurlGmgnTransport` (GMGN Normal Auth safe curl); the `Unavailable*`
//! placeholders remain for tests / explicit no-network host injection.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use indexmap::{IndexMap, IndexSet};
use richer_analysis::jsutil::{js_add, js_or_zero, prop, to_fixed_str};
use richer_analysis::jstime::{date_ms_of, to_iso_string};
use richer_analysis::v8_sort::v8_sort_by;
use richer_core::jsnum;
use richer_core::Clock;
use richer_strategy::JsVal;

use crate::gmgn_client::{
    js_arg_raw, js_arg_string, resolve_gmgn_base_url, CurlGmgnTransport, GmgnClient, RealSleeper,
    Sleeper, SystemUuid, WalletStatsCall, WalletStatsProvider,
};

pub const PAGE_SIZE: usize = 1000;
pub const DB_SLEEP_MS: f64 = 200.0;
pub const UPSERT_BATCH: usize = 50;
pub const EXISTING_BATCH: usize = 50;
pub const RATE_LIMIT_PAUSE_MS: f64 = 30000.0;
pub const MAX_FAIL_LOOKAHEAD: f64 = 5.0;
pub const FAIL_RATIO_LIMIT: f64 = 0.2;

/// One `wss_price_ticks` keyset page query.
#[derive(Debug, Clone, PartialEq)]
pub struct ProfilesTicksQuery {
    pub since_id: f64,
    pub since_iso: String,
    pub after_id: Option<f64>,
    pub min_bnb: f64,
    pub page_size: usize,
}

/// Injected DB gateway for `build-gmgn-wallet-profiles`.
pub trait GmgnProfilesGateway {
    /// `gmgn_wallet_profiles` select `buy_count` limit 1 (structure probe).
    fn probe_table(&mut self) -> Result<Vec<JsVal>, String>;
    /// `wss_price_ticks` select `id,token_address,sender_address,trader_address,bnb_amount`
    /// `.in('trade_type',['buy','sell'])` `.gte('bnb_amount',min_bnb)` `.order('id',asc)`
    /// `.limit(1000)` + (`gte('id',since_id)` if since_id>0 else `gt('block_time',since_iso)`)
    /// + optional `gt('id',after_id)`.
    fn ticks_page(&mut self, q: &ProfilesTicksQuery) -> Result<Vec<JsVal>, String>;
    /// `gmgn_wallet_profiles` select `address,fetched_at,fetch_count` `.in('address', batch)`.
    fn existing_profiles(&mut self, batch: &[String]) -> Result<Vec<JsVal>, String>;
    /// `gmgn_wallet_profiles` upsert batch with `onConflict: 'address'`.
    fn upsert_profiles(&mut self, batch: &[JsVal]) -> Result<(), String>;
}

/// Fail-loud placeholder gateway for the binary.
pub struct UnavailableGmgnProfilesGateway;
impl GmgnProfilesGateway for UnavailableGmgnProfilesGateway {
    fn probe_table(&mut self) -> Result<Vec<JsVal>, String> {
        Err("build-gmgn-wallet-profiles: 真实 DB 网关未接线（需宿主注入 GmgnProfilesGateway）"
            .to_string())
    }
    fn ticks_page(&mut self, _q: &ProfilesTicksQuery) -> Result<Vec<JsVal>, String> {
        Err("build-gmgn-wallet-profiles: 真实 DB 网关未接线".to_string())
    }
    fn existing_profiles(&mut self, _batch: &[String]) -> Result<Vec<JsVal>, String> {
        Err("build-gmgn-wallet-profiles: 真实 DB 网关未接线".to_string())
    }
    fn upsert_profiles(&mut self, _batch: &[JsVal]) -> Result<(), String> {
        Err("build-gmgn-wallet-profiles: 真实 DB 网关未接线".to_string())
    }
}

pub struct GmgnProfilesEnv {
    pub clock: Rc<dyn Clock>,
    pub sleeper: Box<dyn Sleeper>,
    pub gateway: Box<dyn GmgnProfilesGateway>,
    pub api: Box<dyn WalletStatsProvider>,
    pub gmgn_api_key: Option<String>,
    pub stdout: String,
    pub stderr: String,
    pub sleeps: Vec<f64>,
    pub api_calls: Vec<WalletStatsCall>,
}

impl GmgnProfilesEnv {
    fn log(&mut self, msg: &str) {
        self.stdout.push_str(msg);
        self.stdout.push('\n');
    }

    fn sleep(&mut self, ms: f64) {
        self.sleeps.push(ms);
        self.sleeper.sleep_ms(ms);
    }

    fn call_api(&mut self, chain: &str, wallet: &str, period: &str) -> Result<JsVal, crate::gmgn_client::GmgnError> {
        self.api_calls.push(WalletStatsCall {
            chain: chain.to_string(),
            wallet: wallet.to_string(),
            period: period.to_string(),
        });
        self.api.get_wallet_stats(chain, wallet, period)
    }
}

#[derive(Debug, Clone)]
pub struct RuntimeErr {
    pub name: &'static str,
    pub message: String,
}

impl RuntimeErr {
    fn error(message: String) -> Self {
        Self { name: "Error", message }
    }
    fn range(message: String) -> Self {
        Self { name: "RangeError", message }
    }
}

#[derive(Debug, Clone)]
pub struct ProfilesArgs {
    pub days: f64,
    pub since_id: f64,
    pub limit: f64,
    pub min_bnb: f64,
    pub rank_by: String,
    pub period: String,
    pub interval_ms: f64,
    pub refresh_days: f64,
    pub max_ban: f64,
    pub commit: bool,
}

fn arg_string_or(args: &[String], name: &str, default: &str) -> String {
    js_arg_string(args, name, default)
}

fn parse_f64_arg(args: &[String], name: &str, default: &str) -> f64 {
    let raw = arg_string_or(args, name, default);
    jsnum::parse_float(&raw)
}

fn parse_int_arg(args: &[String], name: &str, default: &str) -> f64 {
    let raw = arg_string_or(args, name, default);
    jsnum::parse_int(&raw, Some(10.0))
}

fn raw_arg_display(args: &[String], name: &str) -> String {
    match js_arg_raw(args, name) {
        Some(v) => v.js_to_string(),
        None => "undefined".to_string(),
    }
}

fn parse_args(args: &[String]) -> Result<ProfilesArgs, String> {
    let days = parse_f64_arg(args, "days", "14");
    let since_id = parse_int_arg(args, "since-id", "0");
    let limit = parse_int_arg(args, "limit", "1000");
    let min_bnb = parse_f64_arg(args, "min-bnb", "0.01");
    let rank_by = arg_string_or(args, "rank-by", "tokens");
    let period = arg_string_or(args, "period", "30d");
    let interval_ms = parse_int_arg(args, "interval-ms", "400");
    let refresh_days = parse_f64_arg(args, "refresh-days", "7");
    let max_ban = parse_int_arg(args, "max-ban", "5");
    let commit_raw = js_arg_raw(args, "commit").unwrap_or(JsVal::Bool(false));
    let commit = matches!(&commit_raw, JsVal::Bool(true))
        || matches!(&commit_raw, JsVal::String(s) if s == "true");

    for (name, val) in [
        ("days", days),
        ("limit", limit),
        ("min-bnb", min_bnb),
        ("interval-ms", interval_ms),
        ("refresh-days", refresh_days),
    ] {
        if !val.is_finite() || val <= 0.0 {
            return Err(format!("--{} 非法: {}", name, raw_arg_display(args, name)));
        }
    }
    if !(rank_by == "tokens" || rank_by == "trades" || rank_by == "bnb") {
        return Err(format!("--rank-by 非法: {}", rank_by));
    }
    if !(period == "7d" || period == "30d") {
        return Err(format!("--period 非法: {}", period));
    }
    Ok(ProfilesArgs {
        days,
        since_id,
        limit,
        min_bnb,
        rank_by,
        period,
        interval_ms,
        refresh_days,
        max_ban,
        commit,
    })
}

/// `walletOf(r) = (r.sender_address || r.trader_address || '').toLowerCase()`.
pub fn wallet_of(r: &JsVal) -> String {
    let s = prop(r, "sender_address");
    let t = prop(r, "trader_address");
    if s.js_truthy() {
        s.js_to_string().to_lowercase()
    } else if t.js_truthy() {
        t.js_to_string().to_lowercase()
    } else {
        String::new()
    }
}

fn token_of(r: &JsVal) -> String {
    let v = prop(r, "token_address");
    if v.js_truthy() {
        v.js_to_string().to_lowercase()
    } else {
        String::new()
    }
}

fn num_or_null(v: JsVal) -> JsVal {
    let n = v.js_to_number();
    if n.is_finite() {
        JsVal::Number(n)
    } else {
        JsVal::Null
    }
}

fn common_section(data: &JsVal, key: &str) -> JsVal {
    let object_like = matches!(data, JsVal::Object(_) | JsVal::Array(_));
    let v = if object_like {
        prop(data, key)
    } else {
        JsVal::Undefined
    };
    if v.js_truthy() {
        v
    } else {
        JsVal::object()
    }
}

/// `apiRow(addr, data, prevCount)` — exact `num()`/`tags`/`fund_from_address`
/// semantics from `scripts/build-gmgn-wallet-profiles.cjs:144-165`.
pub fn api_row(
    addr: &str,
    data: &JsVal,
    prev_count: &JsVal,
    period: &str,
    now_ms: f64,
) -> Result<JsVal, RuntimeErr> {
    let fetched_at = to_iso_string(now_ms).map_err(RuntimeErr::range)?;
    let common = common_section(data, "common");
    let pnl = common_section(data, "pnl_stat");
    let tags_v = prop(&common, "tags");
    let tags = match tags_v {
        JsVal::Array(items) => {
            JsVal::array(items.iter().map(|t| JsVal::String(t.js_to_string())).collect())
        }
        _ => JsVal::array(Vec::new()),
    };
    let fund_v = prop(&common, "fund_from_address");
    let fund = if fund_v.js_truthy() {
        JsVal::String(fund_v.js_to_string().to_lowercase())
    } else {
        JsVal::Null
    };
    let prev = js_or_zero(prev_count);
    let fetch_count = js_add(&prev, &JsVal::Number(1.0));
    Ok(JsVal::object_pairs([
        ("address", JsVal::String(addr.to_string())),
        ("tags", tags),
        ("created_at_sec", num_or_null(prop(&common, "created_at"))),
        ("fund_from_address", fund),
        ("stats_period", JsVal::String(period.to_string())),
        ("buy_count", num_or_null(prop(data, "buy"))),
        ("sell_count", num_or_null(prop(data, "sell"))),
        ("token_num", num_or_null(prop(&pnl, "token_num"))),
        ("realized_profit", num_or_null(prop(data, "realized_profit"))),
        ("winrate", num_or_null(prop(&pnl, "winrate"))),
        ("last_active_sec", num_or_null(prop(data, "last_timestamp"))),
        ("native_balance_bnb", num_or_null(prop(data, "native_balance_bnb"))),
        ("fetched_at", JsVal::String(fetched_at)),
        ("fetch_count", fetch_count),
    ]))
}

pub fn is_empty_row(row: &JsVal) -> bool {
    matches!(prop(row, "created_at_sec"), JsVal::Null)
        && matches!(prop(row, "tags"), JsVal::Array(items) if items.is_empty())
        && matches!(prop(row, "buy_count"), JsVal::Null)
}

/// `/relation .* does not exist|Could not find the table/i` test used by
/// `existingRows` to distinguish the missing-table error.
pub fn matches_missing_table(message: &str) -> bool {
    let lower = message.to_lowercase();
    if lower.contains("could not find the table") {
        return true;
    }
    for line in lower.split('\n') {
        if let Some(pos) = line.find("relation ") {
            if line[pos + "relation ".len()..].contains(" does not exist") {
                return true;
            }
        }
    }
    false
}

struct WalletStat {
    trades: f64,
    bnb: f64,
    tokens: IndexSet<String>,
}

enum Outcome {
    Exit(i32),
    Fatal(RuntimeErr),
}

fn collect_wallets(
    a: &ProfilesArgs,
    env: &mut GmgnProfilesEnv,
) -> Result<(IndexMap<String, WalletStat>, f64), RuntimeErr> {
    let since_ms = env.clock.now_ms() - a.days * 86400.0 * 1000.0;
    let since = to_iso_string(since_ms).map_err(RuntimeErr::range)?;
    let mut stat: IndexMap<String, WalletStat> = IndexMap::new();
    let mut after_id: Option<f64> = None;
    let mut rows_scanned = 0.0f64;
    loop {
        let q = ProfilesTicksQuery {
            since_id: a.since_id,
            since_iso: since.clone(),
            after_id,
            min_bnb: a.min_bnb,
            page_size: PAGE_SIZE,
        };
        let page = env
            .gateway
            .ticks_page(&q)
            .map_err(|m| RuntimeErr::error(format!("ticks 拉取失败: {}", m)))?;
        if page.is_empty() {
            break;
        }
        rows_scanned += page.len() as f64;
        for r in &page {
            let w = wallet_of(r);
            let tok = token_of(r);
            if w.is_empty() || tok.is_empty() {
                continue;
            }
            let entry = stat.entry(w).or_insert_with(|| WalletStat {
                trades: 0.0,
                bnb: 0.0,
                tokens: IndexSet::new(),
            });
            entry.trades += 1.0;
            entry.bnb += prop(r, "bnb_amount").js_to_number();
            entry.tokens.insert(tok);
            let idv = prop(r, "id");
            if !idv.is_nullish() {
                after_id = Some(match idv {
                    JsVal::Number(n) => n,
                    other => other.js_to_number(),
                });
            } else {
                after_id = None;
            }
        }
        env.sleep(DB_SLEEP_MS);
        env.stdout.push_str(&format!(
            "\r[scan] rows={} wallets={}   ",
            jsnum::number_to_string(rows_scanned),
            stat.len()
        ));
        if page.len() < PAGE_SIZE {
            break;
        }
    }
    env.stdout.push('\n');
    Ok((stat, rows_scanned))
}

fn cmp_desc_from_diff(d: f64) -> std::cmp::Ordering {
    if d.is_nan() || d == 0.0 {
        std::cmp::Ordering::Equal
    } else if d < 0.0 {
        std::cmp::Ordering::Less
    } else {
        std::cmp::Ordering::Greater
    }
}

fn upsert_rows(env: &mut GmgnProfilesEnv, rows: &[JsVal]) -> Result<(), String> {
    let mut i = 0usize;
    while i < rows.len() {
        let end = (i + UPSERT_BATCH).min(rows.len());
        let batch = &rows[i..end];
        env.gateway
            .upsert_profiles(batch)
            .map_err(|m| format!("upsert 失败: {}", m))?;
        i = end;
    }
    Ok(())
}

fn flush_profiles(
    force: bool,
    pending: &mut Vec<JsVal>,
    env: &mut GmgnProfilesEnv,
) -> Result<(), String> {
    if pending.is_empty() {
        return Ok(());
    }
    if !force && pending.len() < UPSERT_BATCH {
        return Ok(());
    }
    let rows = pending.clone();
    upsert_rows(env, &rows)?;
    pending.clear();
    Ok(())
}

fn run_main(a: &ProfilesArgs, env: &mut GmgnProfilesEnv) -> Outcome {
    env.log(&format!(
        "[build-gmgn-wallet-profiles] days={} since-id={} limit={} min-bnb={} rank-by={} period={} refresh-days={} interval={}ms commit={}",
        jsnum::number_to_string(a.days),
        jsnum::number_to_string(a.since_id),
        jsnum::number_to_string(a.limit),
        jsnum::number_to_string(a.min_bnb),
        a.rank_by,
        a.period,
        jsnum::number_to_string(a.refresh_days),
        jsnum::number_to_string(a.interval_ms),
        a.commit
    ));
    let t0 = env.clock.now_ms();
    if a.commit {
        if let Err(msg) = env.gateway.probe_table() {
            return Outcome::Fatal(RuntimeErr::error(format!(
                "表结构预检失败（须新列 buy_count——旧结构表（buy_7d 时代）DROP 重建，见 migrations/create_gmgn_wallet_profiles.sql）: {}",
                msg
            )));
        }
    }
    let (stat, rows_scanned) = match collect_wallets(a, env) {
        Ok(v) => v,
        Err(e) => return Outcome::Fatal(e),
    };
    let elapsed_scan = to_fixed_str((env.clock.now_ms() - t0) / 1000.0, 0);
    env.log(&format!(
        "[scan] 完成：{} 行 → {} 去重钱包（{}s）",
        jsnum::number_to_string(rows_scanned),
        stat.len(),
        elapsed_scan
    ));
    if stat.is_empty() {
        env.log("无钱包，退出");
        return Outcome::Exit(0);
    }

    let rank_by = a.rank_by.clone();
    let rank_key = |e: &WalletStat| -> f64 {
        match rank_by.as_str() {
            "tokens" => e.tokens.len() as f64,
            "trades" => e.trades,
            _ => e.bnb,
        }
    };
    let mut ranked: Vec<(&String, &WalletStat)> = stat.iter().collect();
    v8_sort_by(&mut ranked, |x, y| {
        cmp_desc_from_diff(rank_key(y.1) - rank_key(x.1))
    });
    env.log(&format!("[rank] {} 降序 top20 概览：", a.rank_by));
    for (w, e) in ranked.iter().take(20) {
        env.log(&format!(
            "   {} 票{} 笔{} {}B",
            w,
            e.tokens.len(),
            jsnum::number_to_string(e.trades),
            to_fixed_str(e.bnb, 1)
        ));
    }
    let take_n = if a.limit >= ranked.len() as f64 {
        ranked.len()
    } else if a.limit <= 0.0 {
        0
    } else {
        a.limit.trunc() as usize
    };
    let targets: Vec<String> = ranked
        .iter()
        .take(take_n)
        .map(|(w, _)| (*w).clone())
        .collect();
    let mut covered = 0.0f64;
    for w in &targets {
        if let Some(e) = stat.get(w) {
            covered += e.bnb;
        }
    }
    let mut total_bnb = 0.0f64;
    for e in stat.values() {
        total_bnb += e.bnb;
    }
    let coverage = covered / total_bnb * 100.0;
    env.log(&format!(
        "[rank] 抓取面={}/{} 钱包，覆盖窗内成交额 {}%",
        targets.len(),
        stat.len(),
        to_fixed_str(coverage, 1)
    ));
    if !a.commit {
        env.log("[dry-run] 到此为止——加 --commit 逐钱包拉 GMGN 并落表");
        return Outcome::Exit(0);
    }

    // ── stage 2: existing rows ──
    let fresh_since_ms = env.clock.now_ms() - a.refresh_days * 86400.0 * 1000.0;
    let fresh_since = match to_iso_string(fresh_since_ms) {
        Ok(s) => s,
        Err(e) => return Outcome::Fatal(RuntimeErr::range(e)),
    };
    let fresh_since_parsed = date_ms_of(&JsVal::String(fresh_since));
    let mut fresh: HashSet<String> = HashSet::new();
    let mut prev_count: IndexMap<String, JsVal> = IndexMap::new();
    for batch in targets.chunks(EXISTING_BATCH) {
        let rows = match env.gateway.existing_profiles(batch) {
            Ok(r) => r,
            Err(msg) => {
                if matches_missing_table(&msg) {
                    return Outcome::Fatal(RuntimeErr::error(
                        "gmgn_wallet_profiles 表不存在——先在 Supabase SQL editor 执行 migrations/create_gmgn_wallet_profiles.sql"
                            .to_string(),
                    ));
                }
                return Outcome::Fatal(RuntimeErr::error(format!("profiles 表读失败: {}", msg)));
            }
        };
        for r in rows {
            let key = prop(&r, "address").js_to_string().to_lowercase();
            let fc = prop(&r, "fetch_count");
            prev_count.insert(
                key.clone(),
                if fc.js_truthy() {
                    fc
                } else {
                    JsVal::Number(0.0)
                },
            );
            let fa = prop(&r, "fetched_at");
            if fa.js_truthy() && date_ms_of(&fa) > fresh_since_parsed {
                fresh.insert(key);
            }
        }
    }
    let todo: Vec<String> = targets
        .iter()
        .filter(|w| !fresh.contains(*w))
        .cloned()
        .collect();
    env.log(&format!(
        "[inc] 表内新鲜跳过 {}，待拉 {}",
        targets.len() - todo.len(),
        todo.len()
    ));

    // ── stage 3: fetch + upsert ──
    let mut ok = 0.0f64;
    let mut fail = 0.0f64;
    let mut empty = 0.0f64;
    let mut ban_streak = 0.0f64;
    let mut pending: Vec<JsVal> = Vec::new();
    let mut i = 0usize;
    while i < todo.len() {
        let addr = todo[i].clone();
        match env.call_api("bsc", &addr, &a.period) {
            Err(e) if e.is_rate_limit() => {
                ban_streak += 1.0;
                let api_err = e.api_error().unwrap_or("").to_string();
                env.log(&format!(
                    "\n[429] {} {}（第 {}/{} 轮）→ 暂停 30s",
                    addr,
                    api_err,
                    jsnum::number_to_string(ban_streak),
                    jsnum::number_to_string(a.max_ban)
                ));
                if ban_streak >= a.max_ban {
                    let _ = flush_profiles(true, &mut pending, env);
                    env.log(&format!(
                        "[stop] 连续 {} 轮限流，停机。已落 {} 行（fail={}）；配额恢复后重跑（增量语义自动续）",
                        jsnum::number_to_string(a.max_ban),
                        jsnum::number_to_string(ok),
                        jsnum::number_to_string(fail)
                    ));
                    return Outcome::Exit(2);
                }
                env.sleep(RATE_LIMIT_PAUSE_MS);
                continue;
            }
            Err(e) => {
                fail += 1.0;
                if fail <= MAX_FAIL_LOOKAHEAD || fail % 50.0 == 0.0 {
                    let msg = e.message();
                    let disp = if msg.is_empty() {
                        e.name().to_string()
                    } else {
                        msg
                    };
                    env.log(&format!("\n[fail] {}: {}", addr, disp));
                }
                env.sleep(a.interval_ms);
                i += 1;
                continue;
            }
            Ok(data) => {
                let prev = prev_count
                    .get(&addr)
                    .cloned()
                    .unwrap_or(JsVal::Number(0.0));
                let row = match api_row(&addr, &data, &prev, &a.period, env.clock.now_ms()) {
                    Ok(r) => r,
                    Err(e) => return Outcome::Fatal(e),
                };
                if is_empty_row(&row) {
                    empty += 1.0;
                }
                pending.push(row);
                ok += 1.0;
                ban_streak = 0.0;
                if let Err(msg) = flush_profiles(false, &mut pending, env) {
                    env.stderr.push_str(&format!(
                        "\n[fatal] upsert 失败（表结构/权限？）——停机防配额空烧: {}\n",
                        msg
                    ));
                    env.stderr.push_str(&format!(
                        "[fatal] 已拉取未落表 {} 行丢弃；修复表后重跑（增量语义自动续）\n",
                        pending.len()
                    ));
                    return Outcome::Exit(3);
                }
                if i % 10 == 0 || i == todo.len() - 1 {
                    env.stdout.push_str(&format!(
                        "\r[fetch] {}/{} ok={} empty={} fail={}   ",
                        i + 1,
                        todo.len(),
                        jsnum::number_to_string(ok),
                        jsnum::number_to_string(empty),
                        jsnum::number_to_string(fail)
                    ));
                }
                env.sleep(a.interval_ms);
                i += 1;
            }
        }
    }
    if let Err(msg) = flush_profiles(true, &mut pending, env) {
        return Outcome::Fatal(RuntimeErr::error(msg));
    }
    let elapsed = to_fixed_str((env.clock.now_ms() - t0) / 1000.0, 0);
    let suffix = if a.commit {
        ""
    } else {
        "  [dry-run 未落表——加 --commit 生效]"
    };
    env.log(&format!(
        "\n[done] {}s：ok={}（空数据行 {}）fail={}{}",
        elapsed,
        jsnum::number_to_string(ok),
        jsnum::number_to_string(empty),
        jsnum::number_to_string(fail),
        suffix
    ));
    if fail > 0.0 && fail / (todo.len().max(1) as f64) > FAIL_RATIO_LIMIT {
        env.log("[warn] 失败率 >20%，建议检查网络/配额后重跑（增量语义自动续）");
        return Outcome::Exit(1);
    }
    Outcome::Exit(0)
}

/// `build-gmgn-wallet-profiles <args...>` → exit code.
pub fn run_build_gmgn_wallet_profiles_with_args(
    argv: &[String],
    env: &mut GmgnProfilesEnv,
) -> i32 {
    let args = match parse_args(argv) {
        Ok(a) => a,
        Err(msg) => {
            env.stderr.push_str(&format!("Error: {}\n", msg));
            return 1;
        }
    };
    let key_ok = match &env.gmgn_api_key {
        Some(k) => !k.is_empty(),
        None => false,
    };
    if !key_ok {
        env.stderr
            .push_str("Error: GMGN_API_KEY 缺失（config/.env）\n");
        return 1;
    }
    match run_main(&args, env) {
        Outcome::Exit(code) => code,
        Outcome::Fatal(e) => {
            env.stderr.push_str(&format!("[fatal] {}: {}\n", e.name, e.message));
            1
        }
    }
}

/// Read one key from `<root>/config/.env` using the shared `dotenv@16.6.1`
/// parser (`richer_core::dotenv`): full quoting/escape/comment/export/`: `
/// semantics, BOM/CRLF/multiline support, and later duplicate keys in the
/// file win over earlier ones (Node `parse()` object assignment). The shared
/// lossy UTF-8 reader matches Node `fs.readFileSync(path, 'utf8')` on invalid
/// bytes (QA N-d); lookup goes through `parse_to_map`, so JS object integer
/// key enumeration order is not observable here.
pub fn read_dotenv_key(root: &Path, key: &str) -> Option<String> {
    let path: PathBuf = root.join("config").join(".env");
    let text = richer_core::dotenv::read_utf8_lossy(&path).ok()?;
    richer_core::dotenv::parse_to_map(&text).remove(key)
}

/// Resolve a key with Node `dotenv.config()` precedence: a present process
/// env value always wins (even if empty); otherwise read `config/.env`.
/// `root` is evaluated lazily only when the process env is absent.
pub fn resolve_dotenv_key_with<F>(
    process_value: Option<std::ffi::OsString>,
    key: &str,
    root: F,
) -> Option<String>
where
    F: FnOnce() -> Option<PathBuf>,
{
    if let Some(v) = process_value {
        return Some(v.to_string_lossy().into_owned());
    }
    let root = root()?;
    read_dotenv_key(&root, key)
}

/// Resolve `GMGN_API_KEY` (process env wins over `config/.env`, matching dotenv).
pub fn resolve_gmgn_api_key() -> Option<String> {
    resolve_dotenv_key_with(std::env::var_os("GMGN_API_KEY"), "GMGN_API_KEY", || {
        std::env::var("RJ_ROOT")
            .ok()
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .or_else(|| std::env::current_dir().ok())
    })
}

pub fn run_cli_subcommand(args: &[String]) -> i32 {
    use std::io::Write;
    let clock: Rc<dyn Clock> = Rc::new(richer_core::SystemClock);
    let gmgn_api_key = resolve_gmgn_api_key();
    let client = GmgnClient::new(
        resolve_gmgn_base_url(),
        gmgn_api_key.clone().unwrap_or_default(),
        8000,
        Box::new(CurlGmgnTransport::new()),
        clock.clone(),
        Box::new(RealSleeper),
        Box::new(SystemUuid::new()),
    );
    let store = crate::prod_gateways::ProdStore::from_env();
    let mut env = GmgnProfilesEnv {
        clock,
        sleeper: Box::new(RealSleeper),
        gateway: Box::new(crate::prod_gateways::ProdGmgnProfilesGateway::new(store)),
        api: Box::new(client),
        gmgn_api_key,
        stdout: String::new(),
        stderr: String::new(),
        sleeps: Vec::new(),
        api_calls: Vec::new(),
    };
    let code = run_build_gmgn_wallet_profiles_with_args(args, &mut env);
    print!("{}", env.stdout);
    eprint!("{}", env.stderr);
    let _ = std::io::stdout().flush();
    let _ = std::io::stderr().flush();
    code
}
