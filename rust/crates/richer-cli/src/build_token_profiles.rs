//! `build-token-profiles` CLI (M3-T5, `scripts/build-token-profiles.cjs`,
//! baseline 093732b3). Pure classifier lives in
//! `richer_analysis::token_classifier`. DB via injected [`TokenProfileGateway`].
//!
//! Protocol lines (`parseTokenProfileRun`) are byte-exact:
//!   `token 全集 N` / `ticks X / Y token（Zms）` /
//!   `写入 token_profiles N 行（source=offline, bsc-v3）` / `  {cat padEnd16} {n padStart4}`.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::rc::Rc;

use richer_analysis::jsutil::{prop, to_num};
use richer_analysis::jstime::{date_ms_of, to_iso_string};
use richer_analysis::token_classifier::{
    classify_token, compute_first_idle_visible_at, map_db_tick_row, CLASSIFIER_VERSION,
    DEFAULT_QUALITY_MARKET_CAP_THRESHOLD,
};
use richer_analysis::v8_sort::v8_sort_by;
use richer_core::jsnum;
use richer_core::Clock;
use richer_strategy::JsVal;

use crate::tools_json::parse_ordered;

pub const UPSERT_BATCH: usize = 100;
pub const TICK_BATCH: usize = 100;
pub const TICK_PAGE: usize = 1000;
pub const CREATE_PAGE: usize = 1000;
pub const CHUNK_TOKENS_DEFAULT: usize = 2000;
pub const DAY_MS: f64 = 86_400_000.0;

/// Injected DB gateway (each method = one raw PostgREST query/page).
pub trait TokenProfileGateway {
    /// `experiments` select id,config eq id `.single()`.
    fn experiment_row(&mut self, id: &str) -> Result<Option<JsVal>, String>;
    /// `experiment_tokens` select token_address, raw_api_data, created_at eq exp
    /// order created_at asc, token_address asc range(offset, offset+limit-1).
    fn experiment_tokens_page(
        &mut self,
        exp_id: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
    /// `wss_price_ticks` select id,block_time order id desc limit 1.
    fn latest_tick(&mut self) -> Result<Option<JsVal>, String>;
    /// `wss_events` kind='token_create' gte from lt to order block_time asc,
    /// token_address asc limit 1000 (+ `.or(cursor filter)` when cursor given).
    fn token_create_page(
        &mut self,
        from_iso: &str,
        to_iso: &str,
        cursor: Option<&(String, String)>,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
    /// `wss_price_ticks` select cols `.in('token_address', batch)` order block_time asc range page.
    fn ticks_page(
        &mut self,
        batch: &[String],
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
    /// `token_profiles` upsert batch onConflict token_address.
    fn upsert_token_profiles(&mut self, batch: &[JsVal]) -> Result<(), String>;
}

pub struct UnavailableTokenProfileGateway;
impl TokenProfileGateway for UnavailableTokenProfileGateway {
    fn experiment_row(&mut self, _id: &str) -> Result<Option<JsVal>, String> {
        Err("build-token-profiles: 真实 DB 网关未接线（需宿主注入 TokenProfileGateway）".to_string())
    }
    fn experiment_tokens_page(&mut self, _e: &str, _o: usize, _l: usize) -> Result<Vec<JsVal>, String> {
        Err("build-token-profiles: 真实 DB 网关未接线".to_string())
    }
    fn latest_tick(&mut self) -> Result<Option<JsVal>, String> {
        Err("build-token-profiles: 真实 DB 网关未接线".to_string())
    }
    fn token_create_page(
        &mut self,
        _f: &str,
        _t: &str,
        _c: Option<&(String, String)>,
        _l: usize,
    ) -> Result<Vec<JsVal>, String> {
        Err("build-token-profiles: 真实 DB 网关未接线".to_string())
    }
    fn ticks_page(&mut self, _b: &[String], _o: usize, _l: usize) -> Result<Vec<JsVal>, String> {
        Err("build-token-profiles: 真实 DB 网关未接线".to_string())
    }
    fn upsert_token_profiles(&mut self, _b: &[JsVal]) -> Result<(), String> {
        Err("build-token-profiles: 真实 DB 网关未接线".to_string())
    }
}

pub struct BuildEnv {
    pub clock: Rc<dyn Clock>,
    pub gateway: Box<dyn TokenProfileGateway>,
    pub logs: Vec<String>,
    pub stderr: Vec<String>,
}

fn obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(entries)
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn pad_end(s: &str, n: usize) -> String {
    let l = utf16_len(s);
    if l >= n {
        s.to_string()
    } else {
        format!("{}{}", s, " ".repeat(n - l))
    }
}

fn pad_start(s: &str, n: usize) -> String {
    let l = utf16_len(s);
    if l >= n {
        s.to_string()
    } else {
        format!("{}{}", " ".repeat(n - l), s)
    }
}

fn slice_utf16(s: &str, n: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    if units.len() <= n {
        s.to_string()
    } else {
        String::from_utf16_lossy(&units[..n])
    }
}

/// `tokenCreateKeysetFilter(cursor)`.
pub fn token_create_keyset_filter(cursor: Option<&(String, String)>) -> Option<String> {
    cursor.map(|(bt, addr)| {
        format!(
            "block_time.gt.{},and(block_time.eq.{},token_address.gt.{})",
            bt, bt, addr
        )
    })
}

/// `universeFingerprint(tokenList, chunkTokens)`.
pub fn universe_fingerprint(token_list: &[String], chunk_tokens: usize) -> String {
    let first = token_list.first().cloned().unwrap_or_default();
    let last = token_list.last().cloned().unwrap_or_default();
    format!(
        "# universe={} first={} last={} chunk={} classifier={}",
        token_list.len(),
        first,
        last,
        chunk_tokens,
        CLASSIFIER_VERSION
    )
}

/// `readResumeFile(file, fingerprint)` → completed block set (throws on invalid/mismatch).
pub fn read_resume_file(file: &str, fingerprint: &str) -> Result<HashSet<i64>, String> {
    let mut done: HashSet<i64> = HashSet::new();
    if !PathBuf::from(file).exists() {
        return Ok(done);
    }
    let text = fs::read_to_string(file).map_err(|e| format!("read {}: {}", file, e))?;
    let mut head: Option<String> = None;
    for raw in text.split('\n') {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('#') {
            if head.is_none() {
                head = Some(line.to_string());
            }
            continue;
        }
        if !line.bytes().all(|b| b.is_ascii_digit()) {
            return Err(format!(
                "续跑文件格式非法（非块号行）: {} → {}",
                file, line
            ));
        }
        if let Ok(n) = line.parse::<i64>() {
            done.insert(n);
        }
    }
    let head = match head {
        Some(h) => h,
        None => return Err(format!("续跑文件缺首行指纹，拒跑: {}", file)),
    };
    if head != fingerprint {
        return Err(format!(
            "续跑文件指纹不符，拒跑（token 全集/块大小/分类器版本已变；换新文件或删旧文件重新开始）\n  文件 {}\n  当前 {}",
            head, fingerprint
        ));
    }
    Ok(done)
}

fn opt_iso(v: &JsVal) -> JsVal {
    if v.is_nullish() {
        JsVal::Null
    } else {
        let ms = to_num(v);
        match to_iso_string(ms) {
            Ok(s) => JsVal::String(s),
            Err(_) => JsVal::Null,
        }
    }
}

/// JS truthy gate (`r.firstTickTime ? new Date(...).toISOString() : null`).
fn opt_iso_truthy(v: &JsVal) -> JsVal {
    if !v.js_truthy() {
        JsVal::Null
    } else {
        opt_iso(v)
    }
}

/// `buildProfileRow(addr, r, visMs, nowIso)`.
pub fn build_profile_row(addr: &str, r: &JsVal, vis_ms: &JsVal, now_iso: &str) -> JsVal {
    let max_mc_raw = prop(r, "maxMarketCap");
    let max_mc = {
        let n = to_num(&max_mc_raw);
        if max_mc_raw.js_truthy() && n.is_finite() { n } else { 0.0 }
    };
    let max_change = {
        let v = prop(r, "maxChangePercent");
        if v.is_nullish() { JsVal::Null } else { v }
    };
    let final_change = {
        let v = prop(r, "finalChangePercent");
        if v.is_nullish() { JsVal::Null } else { v }
    };
    let visible_at = if !vis_ms.is_nullish() {
        opt_iso(vis_ms)
    } else {
        JsVal::String(now_iso.to_string())
    };
    let reason = {
        let v = prop(r, "reason");
        if v.js_truthy() { v } else { JsVal::Null }
    };
    let flash = {
        let v = prop(r, "flashCrashPeriod");
        if v.js_truthy() { v } else { JsVal::Null }
    };
    let block_dump = {
        let v = prop(r, "blockDump");
        if v.js_truthy() { v } else { JsVal::Null }
    };
    let violent = prop(r, "violentCrashBlocks");
    let violent = if violent.js_truthy() {
        violent
    } else {
        JsVal::array(Vec::new())
    };
    let category = prop(r, "category");
    let profile = obj(vec![
        ("version", JsVal::Number(1.0)),
        ("category", category.clone()),
        ("source", JsVal::str("offline")),
        ("classified_at", JsVal::String(now_iso.to_string())),
        ("classifier_version", JsVal::str(CLASSIFIER_VERSION)),
        ("max_market_cap_usd", JsVal::Number(max_mc)),
        ("max_change_percent", max_change.clone()),
        ("final_change_percent", final_change.clone()),
        ("class_info", prop(r, "classInfo")),
        (
            "config_snapshot",
            obj(vec![(
                "qualityMarketCapThreshold",
                JsVal::Number(DEFAULT_QUALITY_MARKET_CAP_THRESHOLD),
            )]),
        ),
        ("reason", reason),
        ("category_visible_at", visible_at.clone()),
        ("flash_crash_period", flash),
        ("block_dump", block_dump),
        ("violent_crash_blocks", violent),
        ("first_tick_time", opt_iso_truthy(&prop(r, "firstTickTime"))),
        ("last_tick_time", opt_iso_truthy(&prop(r, "lastTickTime"))),
        ("conflict", JsVal::Null),
    ]);
    obj(vec![
        ("token_address", JsVal::String(addr.to_string())),
        ("category", category),
        ("source", JsVal::str("offline")),
        ("classifier_version", JsVal::str(CLASSIFIER_VERSION)),
        ("classified_at", JsVal::String(now_iso.to_string())),
        ("category_visible_at", visible_at),
        ("peak_mcap_usd", JsVal::Number(max_mc)),
        ("max_change_percent", max_change),
        ("final_change_percent", final_change),
        ("profile", profile),
    ])
}

/// `buildNoTickRow(addr, nowIso)`.
pub fn build_no_tick_row(addr: &str, now_iso: &str) -> JsVal {
    let profile = obj(vec![
        ("version", JsVal::Number(1.0)),
        ("category", JsVal::str("low_activity")),
        ("source", JsVal::str("offline")),
        ("classified_at", JsVal::String(now_iso.to_string())),
        ("classifier_version", JsVal::str(CLASSIFIER_VERSION)),
        ("max_market_cap_usd", JsVal::Number(0.0)),
        ("max_change_percent", JsVal::Null),
        ("final_change_percent", JsVal::Null),
        ("class_info", JsVal::Null),
        ("reason", JsVal::str("low_activity: 无 ticks")),
        ("category_visible_at", JsVal::String(now_iso.to_string())),
        ("flash_crash_period", JsVal::Null),
        ("block_dump", JsVal::Null),
        ("violent_crash_blocks", JsVal::array(Vec::new())),
        ("first_tick_time", JsVal::Null),
        ("last_tick_time", JsVal::Null),
        ("conflict", JsVal::Null),
    ]);
    obj(vec![
        ("token_address", JsVal::String(addr.to_string())),
        ("category", JsVal::str("low_activity")),
        ("source", JsVal::str("offline")),
        ("classifier_version", JsVal::str(CLASSIFIER_VERSION)),
        ("classified_at", JsVal::String(now_iso.to_string())),
        ("category_visible_at", JsVal::String(now_iso.to_string())),
        ("peak_mcap_usd", JsVal::Number(0.0)),
        ("max_change_percent", JsVal::Null),
        ("final_change_percent", JsVal::Null),
        ("profile", profile),
    ])
}

#[derive(Debug, Default, Clone)]
pub struct BuildArgs {
    pub experiment: Option<String>,
    pub days: Option<f64>,
    pub resume: Option<String>,
}

/// Parse CLI args; unknown/missing/invalid return Err (caller prints raw stderr, exit 1).
pub fn parse_args(argv: &[String]) -> Result<BuildArgs, String> {
    let mut exp_id: Option<String> = None;
    let mut days: Option<f64> = None;
    let mut resume: Option<String> = None;
    let mut i = 0usize;
    while i < argv.len() {
        match argv[i].as_str() {
            "--experiment" => {
                i += 1;
                exp_id = argv.get(i).cloned();
            }
            "--days" => {
                i += 1;
                let raw = argv.get(i).map(String::as_str).unwrap_or("undefined");
                days = Some(jsnum::string_to_number(raw));
            }
            "--resume" => {
                i += 1;
                resume = argv.get(i).cloned();
            }
            other => return Err(format!("未知参数: {}", other)),
        }
        i += 1;
    }
    let has_exp = exp_id.as_deref().map(|s| !s.is_empty()).unwrap_or(false);
    if !has_exp && days.is_none() {
        return Err("须给 --experiment <experimentId> 或 --days <N>（可同时给）".to_string());
    }
    if let Some(d) = days {
        if !(d.is_finite() && d > 0.0) {
            return Err(format!("--days 非法: {}（须为正数）", jsnum::number_to_string(d)));
        }
    }
    Ok(BuildArgs {
        experiment: exp_id,
        days,
        resume,
    })
}

fn run_main(args: &BuildArgs, chunk_tokens: usize, env: &mut BuildEnv) -> Result<(), String> {
    let mut meta: HashMap<String, f64> = HashMap::new();
    if let Some(exp_id_raw) = &args.experiment {
        let exp_id = exp_id_raw.clone();
        if !exp_id.is_empty() {
            let exp = match env.gateway.experiment_row(&exp_id) {
                Ok(Some(e)) => e,
                Ok(None) => {
                    env.stderr.push("实验不存在: null".to_string());
                    return Err("__DIRECT_EXIT__".to_string());
                }
                Err(msg) => {
                    env.stderr.push(format!("实验不存在: {}", msg));
                    return Err("__DIRECT_EXIT__".to_string());
                }
            };
            let mut cfg_v = prop(&exp, "config");
            if matches!(cfg_v, JsVal::String(_)) {
                if let JsVal::String(s) = &cfg_v {
                    cfg_v = parse_ordered(s)?;
                }
            }
            let cfg = if cfg_v.js_truthy() { cfg_v } else { JsVal::object() };
            let bt = prop(&cfg, "backtest");
            let src_v = if bt.js_truthy() {
                prop(&bt, "sourceExperimentId")
            } else {
                JsVal::Undefined
            };
            let src_id = if src_v.js_truthy() {
                src_v.js_to_string()
            } else {
                exp_id.clone()
            };
            env.logs.push(format!(
                "实验 {} → 代币源实验 {}",
                slice_utf16(&exp_id, 8),
                slice_utf16(&src_id, 8)
            ));
            let mut tokens: Vec<JsVal> = Vec::new();
            let mut off = 0usize;
            loop {
                let page = env
                    .gateway
                    .experiment_tokens_page(&src_id, off, 1000)
                    .map_err(|e| format!("experiment_tokens 查询失败: {}", e))?;
                let n = page.len();
                tokens.extend(page);
                if n < 1000 {
                    break;
                }
                off += 1000;
            }
            for r in tokens {
                let raw = prop(&r, "raw_api_data");
                let ts_v = if raw.js_truthy() { prop(&raw, "totalSupply") } else { JsVal::Undefined };
                let ts = to_num(&ts_v);
                let supply = if ts.is_finite() && ts > 0.0 { ts } else { 0.0 };
                meta.insert(prop(&r, "token_address").js_to_string(), supply);
            }
            env.logs.push(format!("--experiment token {}", meta.len()));
        }
    }
    if let Some(days) = args.days {
        let latest = match env.gateway.latest_tick() {
            Ok(Some(l)) => l,
            Ok(None) => {
                return Err("wss_price_ticks 最新行查询失败: null".to_string())
            }
            Err(msg) => {
                return Err(format!("wss_price_ticks 最新行查询失败: {}", msg))
            }
        };
        let latest_bt = prop(&latest, "block_time");
        let latest_ms = date_ms_of(&latest_bt);
        let since_ms = latest_ms - days * DAY_MS;
        let since_iso = to_iso_string(since_ms)?;
        let mut n = 0usize;
        let slices = jsnum::ceil((latest_ms - since_ms) / DAY_MS).max(1.0) as usize;
        for k in 0..slices {
            let slice_start = since_ms + (k as f64) * DAY_MS;
            let slice_end = if k == slices - 1 {
                latest_ms + 1.0
            } else {
                slice_start + DAY_MS
            };
            let from_iso = to_iso_string(slice_start)?;
            let to_iso = to_iso_string(slice_end)?;
            let mut cursor: Option<(String, String)> = None;
            loop {
                let page = env
                    .gateway
                    .token_create_page(
                        &from_iso,
                        &to_iso,
                        cursor.as_ref(),
                        CREATE_PAGE,
                    )
                    .map_err(|e| {
                        format!(
                            "wss_events token_create 查询失败（片 {} ~ {}，{}）: {}",
                            from_iso,
                            to_iso,
                            if cursor.is_some() { "片内续页" } else { "片内首页" },
                            e
                        )
                    })?;
                if page.is_empty() {
                    break;
                }
                for r in &page {
                    let platform = prop(r, "platform");
                    let payload = prop(r, "payload");
                    let mut supply = if payload.js_truthy() {
                        to_num(&prop(&payload, "totalSupply"))
                    } else {
                        f64::NAN
                    };
                    let plat = platform.js_to_string();
                    if plat == "flap" {
                        supply = 1e9;
                    } else if plat == "gang" {
                        supply = 1e9;
                    }
                    let addr = prop(r, "token_address").js_to_string();
                    if !meta.contains_key(&addr) {
                        meta.insert(addr, if supply.is_finite() && supply > 0.0 { supply } else { 0.0 });
                        n += 1;
                    }
                }
                if page.len() < CREATE_PAGE {
                    break;
                }
                let last = &page[page.len() - 1];
                cursor = Some((
                    prop(last, "block_time").js_to_string(),
                    prop(last, "token_address").js_to_string(),
                ));
            }
        }
        env.logs.push(format!(
            "--days {}：自最新 ticks {} 回溯至 {}，新建 token {}",
            jsnum::number_to_string(days),
            latest_bt.js_to_string(),
            since_iso,
            n
        ));
    }
    let mut token_list: Vec<String> = meta.keys().cloned().collect();
    token_list.sort();
    env.logs.push(format!("token 全集 {}", token_list.len()));

    let mut done: HashSet<i64> = HashSet::new();
    if let Some(resume_file) = &args.resume {
        let fp = universe_fingerprint(&token_list, chunk_tokens);
        done = read_resume_file(resume_file, &fp)?;
        if !PathBuf::from(resume_file).exists() {
            fs::write(resume_file, format!("{}\n", fp))
                .map_err(|e| format!("write resume: {}", e))?;
        }
        if !done.is_empty() {
            env.logs.push(format!(
                "[续跑] {} 已完成 {} 块，跳过",
                resume_file,
                done.len()
            ));
        }
    }

    let chunk_count = if token_list.is_empty() {
        0
    } else {
        (token_list.len() + chunk_tokens - 1) / chunk_tokens
    };
    let mut dist: Vec<(String, i64)> = Vec::new();
    let mut total_ticks = 0usize;
    let mut tokens_with_ticks = 0usize;
    let mut written = 0usize;
    let mut fetch_ms = 0.0f64;
    let t0 = env.clock.now_ms();
    for c in 0..chunk_count {
        if done.contains(&(c as i64)) {
            continue;
        }
        let start = c * chunk_tokens;
        let end = ((c + 1) * chunk_tokens).min(token_list.len());
        let part: Vec<String> = token_list[start..end].to_vec();
        let t_load = env.clock.now_ms();
        let mut slim_by_tok: Vec<(String, Vec<JsVal>)> = Vec::new();
        let mut chunk_ticks = 0usize;
        let mut i = 0usize;
        while i < part.len() {
            let bend = (i + TICK_BATCH).min(part.len());
            let batch = part[i..bend].to_vec();
            let mut off = 0usize;
            loop {
                let rows = env
                    .gateway
                    .ticks_page(&batch, off, TICK_PAGE)
                    .map_err(|e| format!("ticks 查询失败: {}", e))?;
                for t in &rows {
                    let slim = map_db_tick_row(t);
                    if slim.is_nullish() || !slim.js_truthy() {
                        continue;
                    }
                    let key = prop(t, "token_address").js_to_string();
                    if let Some((_, arr)) = slim_by_tok.iter_mut().find(|(k, _)| *k == key) {
                        arr.push(slim);
                    } else {
                        slim_by_tok.push((key, vec![slim]));
                    }
                    chunk_ticks += 1;
                }
                if rows.len() < TICK_PAGE {
                    break;
                }
                off += TICK_PAGE;
            }
            i += TICK_BATCH;
        }
        // chain order: (ts, blockNumber, logIndex ?? 0)
        for (_, arr) in slim_by_tok.iter_mut() {
            v8_sort_by(arr, |x, y| {
                let d_ts = to_num(&prop(x, "ts")) - to_num(&prop(y, "ts"));
                let d_bn = to_num(&prop(x, "blockNumber")) - to_num(&prop(y, "blockNumber"));
                let lx = prop(x, "logIndex");
                let ly = prop(y, "logIndex");
                let lxv = if lx.is_nullish() { 0.0 } else { to_num(&lx) };
                let lyv = if ly.is_nullish() { 0.0 } else { to_num(&ly) };
                let d_li = lxv - lyv;
                let d = [d_ts, d_bn, d_li]
                    .iter()
                    .copied()
                    .find(|x| !x.is_nan() && *x != 0.0)
                    .unwrap_or(0.0);
                if d.is_nan() {
                    std::cmp::Ordering::Equal
                } else if d < 0.0 {
                    std::cmp::Ordering::Less
                } else if d > 0.0 {
                    std::cmp::Ordering::Greater
                } else {
                    std::cmp::Ordering::Equal
                }
            });
        }
        fetch_ms += env.clock.now_ms() - t_load;
        let now_iso = to_iso_string(env.clock.now_ms()).unwrap_or_default();
        let mut rows_out: Vec<JsVal> = Vec::new();
        for (addr, slim_ticks) in slim_by_tok.iter() {
            let ticks_v = JsVal::array(slim_ticks.clone());
            let supply = meta.get(addr).copied().unwrap_or(0.0);
            let cfg = obj(vec![("totalSupply", JsVal::Number(supply))]);
            let r = classify_token(&ticks_v, &cfg, true).map_err(|e| e.message)?;
            let vis = compute_first_idle_visible_at(&ticks_v, &JsVal::object());
            let cat = prop(&r, "category").js_to_string();
            if let Some(pos) = dist.iter().position(|(k, _)| *k == cat) {
                dist[pos].1 += 1;
            } else {
                dist.push((cat, 1));
            }
            rows_out.push(build_profile_row(addr, &r, &vis, &now_iso));
        }
        for addr in part.iter() {
            if slim_by_tok.iter().any(|(k, _)| k == addr) {
                continue;
            }
            if let Some(pos) = dist.iter().position(|(k, _)| k == "low_activity") {
                dist[pos].1 += 1;
            } else {
                dist.push(("low_activity".to_string(), 1));
            }
            rows_out.push(build_no_tick_row(addr, &now_iso));
        }
        let mut i = 0usize;
        while i < rows_out.len() {
            let bend = (i + UPSERT_BATCH).min(rows_out.len());
            let batch = rows_out[i..bend].to_vec();
            env.gateway
                .upsert_token_profiles(&batch)
                .map_err(|e| format!("token_profiles 写入失败: {}", e))?;
            i += UPSERT_BATCH;
        }
        written += rows_out.len();
        total_ticks += chunk_ticks;
        tokens_with_ticks += slim_by_tok.len();
        if let Some(resume_file) = &args.resume {
            use std::io::Write;
            let mut f = fs::OpenOptions::new()
                .append(true)
                .open(resume_file)
                .map_err(|e| format!("续跑文件追加失败: {}", e))?;
            writeln!(f, "{}", c).map_err(|e| format!("续跑文件追加失败: {}", e))?;
        }
        let el = (env.clock.now_ms() - t0) / 1000.0;
        let done_le = done.iter().filter(|x| **x <= c as i64).count();
        let done_chunks = (c + 1) - done_le;
        let done_total = chunk_count as i64 - done.len() as i64;
        let cum = (((c + 1) * chunk_tokens).min(token_list.len())) as f64;
        let el_s = {
            let dv = jsnum::JsValue::Number(0.0);
            jsnum::to_fixed(el, Some(&dv)).unwrap_or_else(|_| "0".to_string())
        };
        let avg_part = if done_chunks > 1 {
            let dv = jsnum::JsValue::Number(1.0);
            format!(
                "，均 {}s/块",
                jsnum::to_fixed(el / (done_chunks as f64), Some(&dv)).unwrap_or_default()
            )
        } else {
            String::new()
        };
        env.logs.push(format!(
            "[进度] 块 {}/{}（累计 token {}/{}）ticks {} 已写 {}（{}s{}）",
            done_chunks,
            done_total,
            jsnum::number_to_string(cum),
            token_list.len(),
            total_ticks,
            written,
            el_s,
            avg_part
        ));
    }
    env.logs.push(format!(
        "ticks {} / {} token（{}ms）",
        total_ticks, tokens_with_ticks, jsnum::number_to_string(fetch_ms)
    ));
    env.logs.push(format!(
        "写入 token_profiles {} 行（source=offline, {}）",
        written, CLASSIFIER_VERSION
    ));
    env.logs.push("── 分类分布 ──".to_string());
    let mut dist_sorted = dist.clone();
    v8_sort_by(&mut dist_sorted, |a, b| {
        let d = (b.1 as f64) - (a.1 as f64);
        if d < 0.0 {
            std::cmp::Ordering::Less
        } else if d > 0.0 {
            std::cmp::Ordering::Greater
        } else {
            std::cmp::Ordering::Equal
        }
    });
    for (cat, n) in &dist_sorted {
        env.logs.push(format!(
            "  {} {}",
            pad_end(cat, 16),
            pad_start(&n.to_string(), 4)
        ));
    }
    Ok(())
}

/// Run with explicit chunk size (test injection).
pub fn run_with_opts(argv: &[String], chunk_tokens: Option<usize>, env: &mut BuildEnv) -> i32 {
    let args = match parse_args(argv) {
        Ok(a) => a,
        Err(msg) => {
            env.stderr.push(msg);
            return 1;
        }
    };
    let chunk = chunk_tokens.unwrap_or(CHUNK_TOKENS_DEFAULT);
    match run_main(&args, chunk, env) {
        Ok(()) => 0,
        Err(msg) if msg == "__DIRECT_EXIT__" => 1,
        Err(msg) => {
            env.stderr.push(format!("FATAL {}", msg));
            1
        }
    }
}

pub fn run_cli_subcommand(args: &[String]) -> i32 {
    let clock: Rc<dyn Clock> = Rc::new(richer_core::SystemClock);
    let store = crate::prod_gateways::ProdStore::from_env();
    let mut env = BuildEnv {
        clock,
        gateway: Box::new(crate::prod_gateways::ProdTokenProfileGateway::new(store)),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = run_with_opts(args, None, &mut env);
    for l in env.logs.iter() {
        println!("{}", l);
    }
    for e in env.stderr.iter() {
        eprintln!("{}", e);
    }
    code
}
