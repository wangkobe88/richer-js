//! W6 offline wallet-profile builder CLI orchestration
//! (`scripts/build-wallet-profiles.cjs`, spec `wallet-profile-scoring.md` §7).
//!
//! Pure helpers (`bucketOf`/`walletKey`/`makeVisitor`/`normalizeTokenProfileRow`)
//! live in `richer-analysis::wallet::cli_pure`; this module is the thin CLI shell:
//! args, `GlobalTickCache` state machine, stages 1-5, protocol lines,
//! checkpoint/resume, retries and injected fs/DB/clock/logger traits.
//!
//! Real DB is never touched here: callers inject [`TickGateway`] + [`Sleeper`] +
//! [`Clock`]. The binary subcommand constructs an explicit fail-loud gateway until
//! the deployment adapter is wired.

use std::cell::RefCell;
use std::fs;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::rc::Rc;

use indexmap::{IndexMap, IndexSet};
use richer_analysis::jstime::{date_ms_of, to_iso_string};
use richer_analysis::jsutil::*;
use richer_analysis::wallet::cli_pure::{self, Visitor, BUCKETS};
use richer_analysis::wallet::constants::{
    default_good_action_config, default_low_level_config, default_tiny_level_config,
};
use richer_analysis::wallet::observable::{
    compute_good_action, compute_low_level_bad_action, compute_tiny_level_bad_action,
};
use richer_analysis::wallet::profile_builder::build_profile_from_ticks;
use richer_backtest::gzip::{GzipReader, GzipWriter};
use richer_core::jsnum;
use richer_core::Clock;
use richer_strategy::JsVal;

pub const TOKEN_BATCH: usize = 100;
pub const UPSERT_BATCH: usize = 200;
pub const DATA_MAX_RETRIES: usize = 6;
pub const UPSERT_MAX_RETRIES: usize = 3;
pub const DB_SLEEP_MS: f64 = 200.0;
pub const SELECT_COLS: &str = "id, token_address, trade_type, trader_address, sender_address, price_bnb, price_usd, bnb_amount, token_amount, block_number, block_time, received_at, tx_hash, price_outlier";
pub const CACHE_KEY: &str = "global-wallet-profiles";

/// Injected sleeper (`queryWithRetry` backoff + `fetchTicksPageAfter` page pause).
pub trait Sleeper {
    fn sleep_ms(&mut self, ms: f64);
}

pub struct RealSleeper;
impl Sleeper for RealSleeper {
    fn sleep_ms(&mut self, ms: f64) {
        if ms > 0.0 {
            std::thread::sleep(std::time::Duration::from_millis(ms as u64));
        }
    }
}

/// Injected DB gateway (each method is ONE raw attempt; retry/backoff handled here).
pub trait TickGateway {
    /// One `wss_price_ticks` page query (`id > after_id`, id asc, limit 1000).
    fn fetch_ticks_page_after(&mut self, after_id: Option<f64>) -> Result<Vec<JsVal>, String>;
    /// DB `max(id)` (`id desc limit 1`); `Ok(None)` = empty table.
    fn fetch_max_tick_id(&mut self) -> Result<Option<f64>, String>;
    /// One `token_profiles` chunk (≤100 tokens, `.in('token_address', batch)`).
    fn query_token_profiles_batch(&mut self, batch: &[String]) -> Result<Vec<JsVal>, String>;
    /// One `wallet_offline_profiles` upsert batch (onConflict address).
    fn upsert_wallet_profiles_batch(&mut self, batch: &[JsVal]) -> Result<(), String>;
}

/// Fail-loud placeholder gateway for the real binary (no DB transport yet).
pub struct UnavailableGateway;
impl TickGateway for UnavailableGateway {
    fn fetch_ticks_page_after(&mut self, _after_id: Option<f64>) -> Result<Vec<JsVal>, String> {
        Err("build-wallet-profiles: 真实 DB 网关未接线（W6 离线编排需宿主注入 TickGateway）"
            .to_string())
    }
    fn fetch_max_tick_id(&mut self) -> Result<Option<f64>, String> {
        Err("build-wallet-profiles: 真实 DB 网关未接线（W6 离线编排需宿主注入 TickGateway）"
            .to_string())
    }
    fn query_token_profiles_batch(&mut self, _batch: &[String]) -> Result<Vec<JsVal>, String> {
        Err("build-wallet-profiles: 真实 DB 网关未接线（W6 离线编排需宿主注入 TickGateway）"
            .to_string())
    }
    fn upsert_wallet_profiles_batch(&mut self, _batch: &[JsVal]) -> Result<(), String> {
        Err("build-wallet-profiles: 真实 DB 网关未接线（W6 离线编排需宿主注入 TickGateway）"
            .to_string())
    }
}

pub type LogBuf = Rc<RefCell<Vec<String>>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TickCacheSource {
    Miss,
    Fresh,
    Stale,
}

impl TickCacheSource {
    pub fn as_str(&self) -> &'static str {
        match self {
            TickCacheSource::Miss => "miss",
            TickCacheSource::Fresh => "fresh",
            TickCacheSource::Stale => "stale",
        }
    }
}

#[derive(Debug, Clone)]
pub struct CacheResult {
    pub source: TickCacheSource,
    pub rows: u64,
    pub max_id: f64,
}

/// `GlobalTickCache.forEachTick` data source (retry/page-sleep wrapped at CLI layer).
pub trait CacheSource {
    fn fetch_page(&mut self, after_id: Option<f64>) -> Result<Vec<JsVal>, String>;
    fn db_max_id(&mut self) -> Result<Option<f64>, String>;
}

pub struct GlobalTickCache {
    pub workdir: PathBuf,
    pub clock: Rc<dyn Clock>,
    pub log: LogBuf,
    /// Error-level log stream (JS default logger routes `logger.error` to
    /// `console.error`/stderr). `None` keeps errors in `log` (tick-cache scenario
    /// tests label them by prefix).
    pub err_log: Option<LogBuf>,
}

fn push_log(log: &LogBuf, msg: String) {
    log.borrow_mut().push(msg);
}

fn js_nullable_string(v: &JsVal) -> String {
    match v {
        JsVal::Null => "null".to_string(),
        JsVal::Undefined => "undefined".to_string(),
        JsVal::String(s) => s.clone(),
        other => str_of(other),
    }
}

struct MetaParsed {
    max_id: f64,
    rows: f64,
    gzip_bytes: JsVal,
    columns_tag: JsVal,
}

/// Read gzip JSONL line by line (`_streamRead`). Returns count of non-empty lines.
/// `on_line` receives each non-empty line without trailing `\n`/`\r`.
fn stream_gzip_lines(
    path: &Path,
    on_line: &mut dyn FnMut(&str) -> Result<(), String>,
    mut on_gap: Option<&mut dyn FnMut() -> Result<(), String>>,
) -> Result<u64, String> {
    let f = File::open(path).map_err(|e| format!("open {}: {}", path.display(), e))?;
    let mut gr = GzipReader::new(f).map_err(|e| e.to_string())?;
    let mut buf = [0u8; 65536];
    let mut pending: Vec<u8> = Vec::new();
    let mut n: u64 = 0;
    let mut process_line = |mut line: Vec<u8>, n: &mut u64| -> Result<(), String> {
        let s = String::from_utf8(std::mem::take(&mut line))
            .map_err(|e| format!("utf8: {}", e))?;
        if s.is_empty() {
            return Ok(());
        }
        on_line(&s)?;
        *n += 1;
        if *n % 2000 == 0 {
            if let Some(gap) = on_gap.as_mut() {
                gap()?;
            }
        }
        Ok(())
    };
    loop {
        let got = gr.read_chunk(&mut buf).map_err(|e| e.to_string())?;
        if got == 0 {
            break;
        }
        pending.extend_from_slice(&buf[..got]);
        while let Some(pos) = pending.iter().position(|&b| b == b'\n') {
            let mut line: Vec<u8> = pending.drain(..=pos).collect();
            line.pop();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            process_line(line, &mut n)?;
        }
    }
    if !pending.is_empty() {
        if pending.last() == Some(&b'\r') {
            pending.pop();
        }
        process_line(pending, &mut n)?;
    }
    Ok(n)
}

fn parse_json_line(line: &str) -> Result<JsVal, String> {
    let v: serde_json::Value =
        serde_json::from_str(line).map_err(|e| format!("JSON.parse: {}", e))?;
    decode_fixture(&v)
}

impl GlobalTickCache {
    pub fn new(workdir: PathBuf, clock: Rc<dyn Clock>, log: LogBuf) -> Self {
        Self {
            workdir,
            clock,
            log,
            err_log: None,
        }
    }

    pub fn with_error_log(mut self, err_log: LogBuf) -> Self {
        self.err_log = Some(err_log);
        self
    }

    fn push_error(&self, msg: String) {
        match &self.err_log {
            Some(e) => push_log(e, msg),
            None => push_log(&self.log, msg),
        }
    }
    fn cache_dir(&self) -> PathBuf {
        self.workdir.join("data").join("tick-cache")
    }
    fn data_path(&self) -> PathBuf {
        self.cache_dir().join(format!("{}.jsonl.gz", CACHE_KEY))
    }
    fn meta_path(&self) -> PathBuf {
        self.cache_dir().join(format!("{}.meta.json", CACHE_KEY))
    }
    fn tmp_path(&self) -> PathBuf {
        PathBuf::from(format!("{}.tmp", self.data_path().display()))
    }
    fn ensure_dir(&self) -> Result<(), String> {
        let d = self.cache_dir();
        if !d.exists() {
            fs::create_dir_all(&d).map_err(|e| format!("mkdir {}: {}", d.display(), e))?;
        }
        Ok(())
    }
    fn read_meta(&self) -> Option<MetaParsed> {
        let text = fs::read_to_string(self.meta_path()).ok()?;
        let parsed: serde_json::Value = serde_json::from_str(&text).ok()?;
        if !parsed.is_object() {
            return None;
        }
        let max_id = parsed.get("maxId").and_then(|v| v.as_f64())?;
        let rows = parsed.get("rows").and_then(|v| v.as_f64())?;
        if !max_id.is_finite() || !rows.is_finite() {
            return None;
        }
        let raw = decode_fixture(&parsed).ok()?;
        Some(MetaParsed {
            max_id,
            rows,
            gzip_bytes: prop(&raw, "gzipBytes"),
            columns_tag: prop(&raw, "columnsTag"),
        })
    }
    fn write_meta_atomic(&self, meta: &JsVal) -> Result<(), String> {
        let mp = self.meta_path();
        let tmp = PathBuf::from(format!("{}.tmp", mp.display()));
        let text = meta.js_json_stringify();
        fs::write(&tmp, text.as_bytes()).map_err(|e| format!("write meta tmp: {}", e))?;
        fs::rename(&tmp, &mp).map_err(|e| format!("rename meta: {}", e))
    }
    pub fn drop_cache(&self) {
        let _ = fs::remove_file(self.data_path());
        let _ = fs::remove_file(self.meta_path());
    }
    pub fn clear(&self) {
        self.drop_cache();
    }

    pub fn for_each_tick(
        &mut self,
        source: &mut dyn CacheSource,
        visit: &mut dyn FnMut(&JsVal) -> Result<(), String>,
        mut on_page_gap: Option<&mut dyn FnMut() -> Result<(), String>>,
        columns_tag: Option<&str>,
    ) -> Result<CacheResult, String> {
        let data_path = self.data_path();
        let meta = self.read_meta();
        let data_exists = data_path.exists();
        let mut size_ok = false;
        if data_exists {
            if let Some(m) = &meta {
                if let Ok(md) = fs::metadata(&data_path) {
                    size_ok = matches!(m.gzip_bytes, JsVal::Number(n) if n == md.len() as f64);
                }
            }
        }
        if !data_exists || meta.is_none() || !size_ok {
            if data_exists || meta.is_some() {
                push_log(
                    &self.log,
                    format!(
                        "[GlobalTickCache] 缓存失配（data={}, meta={}, sizeOk={}）→ 删除全量重拉",
                        data_exists,
                        meta.is_some(),
                        size_ok
                    ),
                );
                self.drop_cache();
            }
            return self.full_fetch(source, visit, "MISS", &mut on_page_gap, columns_tag);
        }
        let meta = match meta {
            Some(m) => m,
            None => return Err("meta vanished".to_string()),
        };
        if let Some(tag) = columns_tag {
            if !strict_eq_str(&meta.columns_tag, tag) {
                push_log(
                    &self.log,
                    format!(
                        "[GlobalTickCache] columnsTag 漂移（cache='{}' → 本次='{}'）→ 删除全量重拉",
                        js_nullable_string(&meta.columns_tag),
                        tag
                    ),
                );
                self.drop_cache();
                return self.full_fetch(source, visit, "MISS", &mut on_page_gap, Some(tag));
            }
        }
        let db_max = match source.db_max_id() {
            Err(e) => {
                push_log(
                    &self.log,
                    format!(
                        "[GlobalTickCache] max(id) 校验失败({})，保守用缓存: cacheMax={} / {} 行",
                        e,
                        num_str(meta.max_id),
                        num_str(meta.rows)
                    ),
                );
                return self.stream_only(visit, &meta, &mut on_page_gap);
            }
            Ok(v) => v,
        };
        let Some(db_max) = db_max else {
            push_log(
                &self.log,
                "[GlobalTickCache] DB max(id)=null（表空）→ 删除缓存全量重拉".to_string(),
            );
            self.drop_cache();
            return self.full_fetch(source, visit, "MISS", &mut on_page_gap, None);
        };
        if db_max < meta.max_id {
            push_log(
                &self.log,
                format!(
                    "[GlobalTickCache] DB max(id)={} < cache={}（表回缩）→ 删除缓存全量重拉",
                    num_str(db_max),
                    num_str(meta.max_id)
                ),
            );
            self.drop_cache();
            return self.full_fetch(source, visit, "MISS", &mut on_page_gap, None);
        }
        if db_max == meta.max_id {
            return self.stream_only(visit, &meta, &mut on_page_gap);
        }
        self.stale_rewrite(source, visit, &meta, db_max, &mut on_page_gap, columns_tag)
    }

    fn finish_writer(&self, writer: GzipWriter<File>, tmp: &Path) -> Result<f64, String> {
        let (file, _) = writer.finish().map_err(|e| format!("gzip: {}", e))?;
        drop(file);
        let size = fs::metadata(tmp)
            .map_err(|e| format!("stat tmp: {}", e))?
            .len() as f64;
        fs::rename(tmp, self.data_path()).map_err(|e| format!("rename cache: {}", e))?;
        Ok(size)
    }

    fn full_fetch(
        &mut self,
        source: &mut dyn CacheSource,
        visit: &mut dyn FnMut(&JsVal) -> Result<(), String>,
        label: &str,
        on_page_gap: &mut Option<&mut dyn FnMut() -> Result<(), String>>,
        columns_tag: Option<&str>,
    ) -> Result<CacheResult, String> {
        self.ensure_dir()?;
        let t0 = self.clock.now_ms();
        let tmp = self.tmp_path();
        let file = File::create(&tmp).map_err(|e| format!("create tmp: {}", e))?;
        let mut writer = GzipWriter::new(file);
        let inner: Result<(u64, f64), String> = (|| {
            let mut rows: u64 = 0;
            let mut max_id = 0.0f64;
            let mut after_id: Option<f64> = None;
            loop {
                let page = source.fetch_page(after_id)?;
                if page.is_empty() {
                    break;
                }
                for row in page.iter() {
                    visit(row)?;
                    let line = row.js_json_stringify();
                    writer
                        .write_bytes(line.as_bytes())
                        .and_then(|_| writer.write_bytes(b"\n"))
                        .map_err(|e| format!("gzip write: {}", e))?;
                    rows += 1;
                    let id = to_num(&prop(row, "id"));
                    if id.is_finite() && id > max_id {
                        max_id = id;
                    }
                }
                let last = page.last().cloned().unwrap_or(JsVal::Null);
                let last_id = to_num(&prop(&last, "id"));
                if !last_id.is_finite() {
                    let s = last.js_json_stringify();
                    return Err(format!(
                        "tick 行缺 id（row={}）",
                        js_slice_prefix(&s, 120)
                    ));
                }
                after_id = Some(last_id);
                if let Some(gap) = on_page_gap.as_mut() {
                    gap()?;
                }
            }
            Ok((rows, max_id))
        })();
        let (rows, max_id) = match inner {
            Ok(v) => v,
            Err(e) => {
                drop(writer);
                let _ = fs::remove_file(&tmp);
                return Err(e);
            }
        };
        let size = match self.finish_writer(writer, &tmp) {
            Ok(s) => s,
            Err(e) => {
                let _ = fs::remove_file(&tmp);
                return Err(e);
            }
        };
        let now = self.clock.now_ms();
        let saved = to_iso_string(now)?;
        let col = match columns_tag {
            Some(s) if !s.is_empty() => JsVal::String(s.to_string()),
            _ => JsVal::Null,
        };
        let meta = JsVal::object_pairs([
            ("maxId", JsVal::Number(max_id)),
            ("rows", JsVal::Number(rows as f64)),
            ("gzipBytes", JsVal::Number(size)),
            ("savedAt", JsVal::String(saved)),
            ("columnsTag", col),
        ]);
        self.write_meta_atomic(&meta)?;
        push_log(
            &self.log,
            format!(
                "[GlobalTickCache] {}: DB 全量拉取 {} 行 / {}MB / {}s → cache 落盘",
                label,
                rows,
                to_fixed_str(size / 1048576.0, 1),
                to_fixed_str((now - t0) / 1000.0, 0)
            ),
        );
        Ok(CacheResult {
            source: TickCacheSource::Miss,
            rows,
            max_id,
        })
    }

    fn stream_only(
        &mut self,
        visit: &mut dyn FnMut(&JsVal) -> Result<(), String>,
        meta: &MetaParsed,
        gap: &mut Option<&mut dyn FnMut() -> Result<(), String>>,
    ) -> Result<CacheResult, String> {
        let t0 = self.clock.now_ms();
        let data_path = self.data_path();
        let res = stream_gzip_lines(
            &data_path,
            &mut |line| {
                let row = parse_json_line(line)?;
                visit(&row)
            },
            gap.as_mut().map(|g| &mut **g as &mut dyn FnMut() -> Result<(), String>),
        );
        match res {
            Ok(rows) => {
                let now = self.clock.now_ms();
                push_log(
                    &self.log,
                    format!(
                        "[GlobalTickCache] FRESH: cache 命中 {} 行 / maxId={} / {}s",
                        rows,
                        num_str(meta.max_id),
                        to_fixed_str((now - t0) / 1000.0, 0)
                    ),
                );
                Ok(CacheResult {
                    source: TickCacheSource::Fresh,
                    rows,
                    max_id: meta.max_id,
                })
            }
            Err(e) => {
                self.push_error(format!(
                    "[GlobalTickCache] FRESH 读失败({}) → 删缓存（下次重拉），本次中止",
                    e
                ));
                self.drop_cache();
                Err(format!("global tick cache 读失败已删除，请重跑: {}", e))
            }
        }
    }

    fn stale_rewrite(
        &mut self,
        source: &mut dyn CacheSource,
        visit: &mut dyn FnMut(&JsVal) -> Result<(), String>,
        old: &MetaParsed,
        db_max: f64,
        gap: &mut Option<&mut dyn FnMut() -> Result<(), String>>,
        columns_tag: Option<&str>,
    ) -> Result<CacheResult, String> {
        self.ensure_dir()?;
        let t0 = self.clock.now_ms();
        let tmp = self.tmp_path();
        let data_path = self.data_path();
        let file = File::create(&tmp).map_err(|e| format!("create tmp: {}", e))?;
        let mut writer = GzipWriter::new(file);
        let mut max_id = old.max_id;
        let mut old_done = false;
        let inner: Result<(u64, f64), String> = (|| {
            // ① old rows passthrough (JSON bytes preserved, newline normalized)
            // Inline old-row read with gap support.
            let mut n_old: u64 = 0;
            {
                let f = File::open(&data_path).map_err(|e| format!("open {}: {}", data_path.display(), e))?;
                let mut gr = GzipReader::new(f).map_err(|e| e.to_string())?;
                let mut buf = [0u8; 65536];
                let mut pending: Vec<u8> = Vec::new();
                let mut handle = |mut line: Vec<u8>, n: &mut u64| -> Result<(), String> {
                    let s = String::from_utf8(std::mem::take(&mut line))
                        .map_err(|e| format!("utf8: {}", e))?;
                    if s.is_empty() {
                        return Ok(());
                    }
                    let row = parse_json_line(&s)?;
                    visit(&row)?;
                    writer
                        .write_bytes(s.as_bytes())
                        .and_then(|_| writer.write_bytes(b"\n"))
                        .map_err(|e| format!("gzip write: {}", e))?;
                    *n += 1;
                    if *n % 2000 == 0 {
                        if let Some(g) = gap.as_mut() {
                            g()?;
                        }
                    }
                    Ok(())
                };
                loop {
                    let got = gr.read_chunk(&mut buf).map_err(|e| e.to_string())?;
                    if got == 0 {
                        break;
                    }
                    pending.extend_from_slice(&buf[..got]);
                    while let Some(pos) = pending.iter().position(|&b| b == b'\n') {
                        let mut line: Vec<u8> = pending.drain(..=pos).collect();
                        line.pop();
                        if line.last() == Some(&b'\r') {
                            line.pop();
                        }
                        handle(line, &mut n_old)?;
                    }
                }
                if !pending.is_empty() {
                    if pending.last() == Some(&b'\r') {
                        pending.pop();
                    }
                    handle(pending, &mut n_old)?;
                }
            }
            old_done = true;
            // ② incremental
            let mut rows = n_old;
            let mut after_id = old.max_id;
            loop {
                let page = source.fetch_page(Some(after_id))?;
                if page.is_empty() {
                    break;
                }
                for row in page.iter() {
                    visit(row)?;
                    let line = row.js_json_stringify();
                    writer
                        .write_bytes(line.as_bytes())
                        .and_then(|_| writer.write_bytes(b"\n"))
                        .map_err(|e| format!("gzip write: {}", e))?;
                    rows += 1;
                    let id = to_num(&prop(row, "id"));
                    if id.is_finite() && id > max_id {
                        max_id = id;
                    }
                }
                let last = page.last().cloned().unwrap_or(JsVal::Null);
                let last_id = to_num(&prop(&last, "id"));
                if !last_id.is_finite() {
                    return Err(format!("增量 tick 行缺 id（afterId={}）", num_str(old.max_id)));
                }
                after_id = last_id;
                if let Some(g) = gap.as_mut() {
                    g()?;
                }
            }
            Ok((rows, max_id))
        })();
        let (rows, max_id) = match inner {
            Ok(v) => v,
            Err(e) => {
                drop(writer);
                let _ = fs::remove_file(&tmp);
                if !old_done {
                    self.drop_cache();
                }
                return Err(e);
            }
        };
        let size = match self.finish_writer(writer, &tmp) {
            Ok(s) => s,
            Err(e) => {
                let _ = fs::remove_file(&tmp);
                return Err(e);
            }
        };
        let now = self.clock.now_ms();
        let saved = to_iso_string(now)?;
        let col = match columns_tag {
            Some(s) if !s.is_empty() => JsVal::String(s.to_string()),
            _ => JsVal::Null,
        };
        let meta = JsVal::object_pairs([
            ("maxId", JsVal::Number(max_id)),
            ("rows", JsVal::Number(rows as f64)),
            ("gzipBytes", JsVal::Number(size)),
            ("savedAt", JsVal::String(saved)),
            ("columnsTag", col),
        ]);
        self.write_meta_atomic(&meta)?;
        push_log(
            &self.log,
            format!(
                "[GlobalTickCache] STALE: cacheMax={} → DB={} | 旧行透传 + 增量至 maxId={} | 共 {} 行 / {}s",
                num_str(old.max_id),
                num_str(db_max),
                num_str(max_id),
                rows,
                to_fixed_str((now - t0) / 1000.0, 0)
            ),
        );
        Ok(CacheResult {
            source: TickCacheSource::Stale,
            rows,
            max_id,
        })
    }
}

fn strict_eq_str(v: &JsVal, tag: &str) -> bool {
    matches!(v, JsVal::String(s) if s == tag)
}

// ───────────────────────── args ─────────────────────────

#[derive(Debug, Clone, PartialEq)]
enum ArgVal {
    Str(String),
    True,
}

impl ArgVal {
    fn display(&self) -> String {
        match self {
            ArgVal::Str(s) => s.clone(),
            ArgVal::True => "true".to_string(),
        }
    }
    fn is_true_or_true_str(&self) -> bool {
        matches!(self, ArgVal::True) || matches!(self, ArgVal::Str(s) if s == "true")
    }
}

fn raw_arg(args: &[String], name: &str, def: Option<ArgVal>) -> Option<ArgVal> {
    let flag = format!("--{}", name);
    if let Some(pos) = args.iter().position(|a| *a == flag) {
        let v = args.get(pos + 1);
        match v {
            Some(s) if !s.is_empty() && !s.starts_with("--") => Some(ArgVal::Str(s.clone())),
            _ => Some(ArgVal::True),
        }
    } else {
        def
    }
}

fn js_parse_int(s: &str) -> f64 {
    let t = s.trim_start();
    let mut chars: Vec<char> = t.chars().collect();
    let mut idx = 0usize;
    let mut sign = 1.0;
    if idx < chars.len() && (chars[idx] == '+' || chars[idx] == '-') {
        if chars[idx] == '-' {
            sign = -1.0;
        }
        idx += 1;
    }
    let start = idx;
    let mut val = 0.0f64;
    while idx < chars.len() && chars[idx].is_ascii_digit() {
        val = val * 10.0 + (chars[idx] as u8 - b'0') as f64;
        idx += 1;
    }
    if idx == start {
        return f64::NAN;
    }
    let _ = &mut chars;
    sign * val
}

fn js_parse_float(s: &str) -> f64 {
    let t = s.trim_start();
    let bytes = t.as_bytes();
    let mut i = 0usize;
    if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
        i += 1;
    }
    let mut digits = 0usize;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
        digits += 1;
    }
    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
            digits += 1;
        }
    }
    if digits == 0 {
        return f64::NAN;
    }
    let mut end = i;
    if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
        let mut j = i + 1;
        if j < bytes.len() && (bytes[j] == b'+' || bytes[j] == b'-') {
            j += 1;
        }
        let ds = j;
        while j < bytes.len() && bytes[j].is_ascii_digit() {
            j += 1;
        }
        if j > ds {
            end = j;
        }
    }
    t[..end].parse::<f64>().unwrap_or(f64::NAN)
}

#[derive(Debug, Clone)]
pub struct CliArgs {
    pub threshold: f64,
    pub days: Option<f64>,
    pub dry_run: bool,
    pub resume: bool,
}

impl CliArgs {
    pub fn threshold_display(&self) -> String {
        jsnum::number_to_string(self.threshold)
    }
    pub fn days_display(&self) -> String {
        match self.days {
            Some(d) => jsnum::number_to_string(d),
            None => "全历史".to_string(),
        }
    }
}

pub fn parse_cli_args(args: &[String]) -> Result<CliArgs, String> {
    let threshold_arg = raw_arg(args, "threshold", Some(ArgVal::Str("3".to_string())))
        .unwrap_or(ArgVal::Str("3".to_string()));
    let threshold = js_parse_int(&threshold_arg.display());
    let days_raw = raw_arg(args, "days", None);
    let days = match &days_raw {
        Some(ArgVal::Str(s)) => Some(js_parse_float(s)),
        _ => None,
    };
    let dry_run = match raw_arg(args, "dry-run", None) {
        None => false,
        Some(v) => v.is_true_or_true_str(),
    };
    let resume = match raw_arg(args, "resume", None) {
        None => false,
        Some(v) => v.is_true_or_true_str(),
    };
    if !threshold.is_finite() || threshold < 1.0 {
        return Err(format!("--threshold 非法: {}", threshold_arg.display()));
    }
    if let Some(d) = days {
        if !d.is_finite() || d <= 0.0 {
            return Err(format!(
                "--days 非法: {}",
                days_raw.as_ref().map(|v| v.display()).unwrap_or_default()
            ));
        }
    }
    Ok(CliArgs {
        threshold,
        days,
        dry_run,
        resume,
    })
}

// ───────────────────────── env / retries ─────────────────────────

/// Test/diagnostic observer (captures intermediate artifacts before cleanup).
pub trait CliObserver {
    fn bucket_lines(&mut self, name: &str, lines: &[String]);
    fn checkpoint_removed(&mut self, rows: &[JsVal]);
    fn offline_cache_removed(&mut self, existed: bool);
}

pub struct CliEnv {
    pub workdir: PathBuf,
    pub clock: Rc<dyn Clock>,
    pub sleeper: Box<dyn Sleeper>,
    pub gateway: Box<dyn TickGateway>,
    pub logs: Vec<String>,
    /// Error-level lines (JS `console.error`: GlobalTickCache FRESH read failure
    /// etc.). Real binary prints to stderr; default empty.
    pub errors: Vec<String>,
    pub observer: Option<Box<dyn CliObserver>>,
}

impl CliEnv {
    fn log(&mut self, msg: String) {
        self.logs.push(msg);
    }
    fn sleep(&mut self, ms: f64) {
        self.sleeper.sleep_ms(ms);
    }
}

fn query_with_retry<T>(
    env: &mut CliEnv,
    max_attempts: usize,
    mut f: impl FnMut(&mut CliEnv) -> Result<T, String>,
) -> Result<T, String> {
    let mut last_err = String::new();
    for attempt in 1..=max_attempts {
        match f(env) {
            Ok(v) => return Ok(v),
            Err(e) => {
                last_err = e;
                if attempt < max_attempts {
                    let ms = 1000.0 * 2f64.powi((attempt as i32) - 1);
                    env.sleep(ms);
                }
            }
        }
    }
    Err(last_err)
}

struct CliCacheSource<'a> {
    env: &'a mut CliEnv,
}

impl<'a> CacheSource for CliCacheSource<'a> {
    fn fetch_page(&mut self, after_id: Option<f64>) -> Result<Vec<JsVal>, String> {
        let after_display = match after_id {
            Some(v) => num_str(v),
            None => "null".to_string(),
        };
        let page = query_with_retry(self.env, DATA_MAX_RETRIES, |env| {
            env.gateway.fetch_ticks_page_after(after_id).map_err(|msg| {
                format!("fetchTicksPageAfter(afterId={}): {}", after_display, msg)
            })
        })?;
        self.env.sleep(DB_SLEEP_MS);
        Ok(page)
    }
    fn db_max_id(&mut self) -> Result<Option<f64>, String> {
        query_with_retry(self.env, DATA_MAX_RETRIES, |env| {
            env.gateway
                .fetch_max_tick_id()
                .map_err(|msg| format!("fetchMaxTickId: {}", msg))
        })
    }
}

fn fetch_token_profiles(
    env: &mut CliEnv,
    tokens: &[String],
) -> Result<IndexMap<String, JsVal>, String> {
    let arr: Vec<String> = tokens.to_vec();
    let mut map: IndexMap<String, JsVal> = IndexMap::new();
    let mut i = 0usize;
    while i < arr.len() {
        let end = (i + TOKEN_BATCH).min(arr.len());
        let batch: Vec<String> = arr[i..end].to_vec();
        let data = query_with_retry(env, DATA_MAX_RETRIES, |e| {
            e.gateway.query_token_profiles_batch(&batch).map_err(|msg| {
                format!(
                    "token_profiles 批量查询失败（offset {}, {} token）: {}",
                    i,
                    batch.len(),
                    msg
                )
            })
        })?;
        for r in data.iter() {
            if r.js_truthy() {
                let addr = str_of(&prop(r, "token_address"));
                if !map.contains_key(&addr) {
                    let norm = cli_pure::normalize_token_profile_row(r)?;
                    map.insert(addr, norm);
                }
            }
        }
        i += TOKEN_BATCH;
    }
    for t in arr.iter() {
        if !map.contains_key(t) {
            map.insert(t.clone(), JsVal::Null);
        }
    }
    Ok(map)
}

fn upsert_profiles(env: &mut CliEnv, rows: &[JsVal]) -> Result<usize, String> {
    let mut n = 0usize;
    let total = rows.len();
    let mut i = 0usize;
    while i < total {
        let end = (i + UPSERT_BATCH).min(total);
        let batch: Vec<JsVal> = rows[i..end].to_vec();
        query_with_retry(env, UPSERT_MAX_RETRIES, |e| {
            e.gateway
                .upsert_wallet_profiles_batch(&batch)
                .map_err(|msg| format!("upsert 失败 batch@{}: {}", i, msg))
        })?;
        n += batch.len();
        env.log(format!("  upsert {}/{}", n, total));
        i += UPSERT_BATCH;
    }
    Ok(n)
}

fn write_checkpoint(env: &mut CliEnv, ckpt: &Path, rows: &[JsVal]) -> Result<(), String> {
    if let Some(parent) = ckpt.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir checkpoint dir: {}", e))?;
    }
    let file = File::create(ckpt).map_err(|e| format!("create checkpoint: {}", e))?;
    let mut writer = GzipWriter::new(file);
    for r in rows.iter() {
        let line = r.js_json_stringify();
        writer
            .write_bytes(line.as_bytes())
            .and_then(|_| writer.write_bytes(b"\n"))
            .map_err(|e| format!("gzip write: {}", e))?;
    }
    let (mut file, _) = writer.finish().map_err(|e| format!("gzip finish: {}", e))?;
    file.flush().map_err(|e| format!("flush checkpoint: {}", e))?;
    env.log(format!(
        "checkpoint 写入: {}（{} 行）",
        ckpt.display(),
        rows.len()
    ));
    Ok(())
}

fn read_checkpoint_rows(ckpt: &Path) -> Result<Vec<JsVal>, String> {
    let mut rows: Vec<JsVal> = Vec::new();
    stream_gzip_lines(
        ckpt,
        &mut |line| {
            rows.push(parse_json_line(line)?);
            Ok(())
        },
        None,
    )?;
    Ok(rows)
}

/// Run `build-wallet-profiles` pipeline. Returns upserted count (0 on dry-run; resume count).
pub fn run_with_env(cli_args: &[String], env: &mut CliEnv) -> Result<usize, String> {
    let args = parse_cli_args(cli_args)?;
    let threshold = args.threshold;
    env.log(format!(
        "=== build-wallet-profiles === threshold={} days={} dryRun={} resume={}",
        args.threshold_display(),
        args.days_display(),
        args.dry_run,
        args.resume
    ));
    let offline_dir = env.workdir.join("data").join("offline-cache");
    let spill_dir = offline_dir.join("_spill");
    let ckpt = offline_dir.join("_build_rows_checkpoint.jsonl.gz");
    let offline_cache = offline_dir.join("wallet_offline_profiles.jsonl.gz");

    if args.resume {
        if !ckpt.exists() {
            return Err(format!("--resume 但 checkpoint 不存在: {}", ckpt.display()));
        }
        let rows = read_checkpoint_rows(&ckpt)?;
        env.log(format!("[resume] checkpoint 读回 {} 行 → 直接 upsert", rows.len()));
        upsert_profiles(env, &rows)?;
        let existed_offline = offline_cache.exists();
        let _ = fs::remove_file(&offline_cache);
        if let Some(obs) = env.observer.as_mut() {
            obs.checkpoint_removed(&rows);
            obs.offline_cache_removed(existed_offline);
        }
        let _ = fs::remove_file(&ckpt);
        env.log(format!(
            "[resume] 完成：upsert {} 行 / offline cache 已失效 / checkpoint 已删",
            rows.len()
        ));
        return Ok(rows.len());
    }

    let since_ms = args.days.map(|d| env.clock.now_ms() - d * 86400000.0);
    let log_buf: LogBuf = Rc::new(RefCell::new(Vec::new()));
    let err_buf: LogBuf = Rc::new(RefCell::new(Vec::new()));
    let mut tick_cache = GlobalTickCache::new(
        env.workdir.clone(),
        env.clock.clone(),
        log_buf.clone(),
    )
    .with_error_log(err_buf.clone());

    // ── stage 1: count ──
    env.log("[阶段1] 全表遍历 count 筛 HF…".to_string());
    let t1 = env.clock.now_ms();
    let mut wallet_stat: IndexMap<String, f64> = IndexMap::new();
    let c1 = {
        let mut source = CliCacheSource { env };
        let log_buf_c = log_buf.clone();
        let mut visitor = Visitor::new(since_ms, "count");
        let mut visit = |t: &JsVal| -> Result<(), String> {
            let mut cb = |_tt: &JsVal, _bt: f64, w: &JsVal| {
                let key = str_of(w);
                let c = wallet_stat.entry(key).or_insert(0.0);
                *c += 1.0;
            };
            let mut logs = Vec::new();
            let r = visitor.visit(t, &mut cb, &mut logs);
            if !logs.is_empty() && logs.len() > 0 {
                log_buf_c.borrow_mut().extend(logs);
            }
            r
        };
        let r = tick_cache.for_each_tick(&mut source, &mut visit, None, Some(SELECT_COLS));
        r
    };
    { let mut lb = log_buf.borrow_mut(); env.logs.append(&mut lb); }
    { let mut eb = err_buf.borrow_mut(); env.errors.append(&mut eb); }
    let c1 = c1?;
    let mut hf_set: IndexSet<String> = IndexSet::new();
    for (addr, count) in wallet_stat.iter() {
        if *count >= threshold {
            hf_set.insert(addr.clone());
        }
    }
    env.log(format!(
        "[阶段1] {} {} 行 / {} 万 wallet / HF(count≥{})={} / {}s",
        c1.source.as_str(),
        c1.rows,
        to_fixed_str((wallet_stat.len() as f64) / 10000.0, 1),
        args.threshold_display(),
        hf_set.len(),
        to_fixed_str((env.clock.now_ms() - t1) / 1000.0, 0)
    ));

    // ── stage 2: spill ──
    env.log("[阶段2] spill HF ticks → 64 桶…".to_string());
    let t2 = env.clock.now_ms();
    let _ = fs::remove_dir_all(&spill_dir);
    fs::create_dir_all(&spill_dir).map_err(|e| format!("mkdir spill: {}", e))?;
    let mut bucket_paths: Vec<PathBuf> = Vec::new();
    let mut bucket_writers: Vec<BufWriter<File>> = Vec::new();
    for b in 0..BUCKETS {
        let p = spill_dir.join(format!("bucket-{:02}.jsonl", b));
        bucket_paths.push(p.clone());
        let f = File::create(&p).map_err(|e| format!("create bucket: {}", e))?;
        bucket_writers.push(BufWriter::new(f));
    }
    let mut all_tokens: IndexSet<String> = IndexSet::new();
    let spill_err: Rc<RefCell<Option<String>>> = Rc::new(RefCell::new(None));
    let c2 = {
        let mut source = CliCacheSource { env };
        let log_buf_c = log_buf.clone();
        let spill_err_w = spill_err.clone();
        let mut visitor = Visitor::new(since_ms, "spill");
        let mut visit = |t: &JsVal| -> Result<(), String> {
            let mut cb = |tt: &JsVal, _bt: f64, w: &JsVal| {
                let wk = str_of(w);
                if !hf_set.contains(&wk) {
                    return;
                }
                let tok = str_of(&prop(tt, "token_address"));
                all_tokens.insert(tok);
                let row = JsVal::array(vec![
                    prop(tt, "token_address"),
                    prop(tt, "bnb_amount"),
                    prop(tt, "price_usd"),
                    prop(tt, "trade_type"),
                    prop(tt, "block_time"),
                    prop(tt, "block_number"),
                    w.clone(),
                ]);
                let line = row.js_json_stringify();
                let b = cli_pure::bucket_of(&wk);
                let res = bucket_writers[b]
                    .write_all(line.as_bytes())
                    .and_then(|_| bucket_writers[b].write_all(b"\n"));
                if let Err(e) = res {
                    let mut se = spill_err_w.borrow_mut();
                    if se.is_none() {
                        *se = Some(e.to_string());
                    }
                }
            };
            let mut logs = Vec::new();
            let r = visitor.visit(t, &mut cb, &mut logs);
            if !logs.is_empty() {
                log_buf_c.borrow_mut().extend(logs);
            }
            r
        };
        let spill_err_gap = spill_err.clone();
        let mut gap = || -> Result<(), String> {
            if let Some(e) = spill_err_gap.borrow().as_ref() {
                return Err(format!("spill 桶写入失败: {}", e));
            }
            Ok(())
        };
        tick_cache.for_each_tick(&mut source, &mut visit, Some(&mut gap), Some(SELECT_COLS))
    };
    for w in bucket_writers.iter_mut() {
        if let Err(e) = w.flush() {
            let mut se = spill_err.borrow_mut();
            if se.is_none() {
                *se = Some(e.to_string());
            }
        }
    }
    drop(bucket_writers);
    { let mut lb = log_buf.borrow_mut(); env.logs.append(&mut lb); }
    { let mut eb = err_buf.borrow_mut(); env.errors.append(&mut eb); }
    if let Some(e) = spill_err.borrow().as_ref() {
        return Err(format!("spill 桶写入失败: {}", e));
    }
    let c2 = c2?;
    let mut spill_bytes = 0u64;
    for p in bucket_paths.iter() {
        spill_bytes += fs::metadata(p).map(|m| m.len()).unwrap_or(0);
    }
    env.log(format!(
        "[阶段2] {} {} 行 / HF ticks spill {}MB / tokens={} / {}s",
        c2.source.as_str(),
        c2.rows,
        to_fixed_str((spill_bytes as f64) / 1048576.0, 1),
        all_tokens.len(),
        to_fixed_str((env.clock.now_ms() - t2) / 1000.0, 0)
    ));

    // ── stage 3: token_profiles ──
    env.log("[阶段3] 预查 token_profiles…".to_string());
    let t3 = env.clock.now_ms();
    let token_list: Vec<String> = all_tokens.iter().cloned().collect();
    let tp_map = fetch_token_profiles(env, &token_list)?;
    let mut tp_hit = 0usize;
    for v in tp_map.values() {
        if v.js_truthy() {
            tp_hit += 1;
        }
    }
    let tp_pct = (tp_hit as f64) / (all_tokens.len().max(1) as f64) * 100.0;
    env.log(format!(
        "[阶段3] {} token → 有分类行 {}（{}%）/ {}s",
        all_tokens.len(),
        tp_hit,
        to_fixed_str(tp_pct, 1),
        to_fixed_str((env.clock.now_ms() - t3) / 1000.0, 0)
    ));

    // ── stage 4: buckets → build ──
    env.log("[阶段4] 逐桶 build…".to_string());
    let t4 = env.clock.now_ms();
    let mut rows: Vec<JsVal> = Vec::new();
    let tp_js = {
        let entries: Vec<JsVal> = tp_map
            .iter()
            .map(|(k, v)| JsVal::array(vec![JsVal::String(k.clone()), v.clone()]))
            .collect();
        JsVal::object_pairs([("$jsMap", JsVal::array(entries))])
    };
    let low_cfg = default_low_level_config();
    let tiny_cfg = default_tiny_level_config();
    let good_cfg = default_good_action_config();
    let opts_null = JsVal::object_pairs([("asOfMs", JsVal::Null)]);
    for b in 0..BUCKETS {
        let mut by_wallet: IndexMap<String, (JsVal, Vec<JsVal>)> = IndexMap::new();
        let mut lines: Vec<String> = Vec::new();
        {
            let data = fs::read(&bucket_paths[b])
                .map_err(|e| format!("read bucket {}: {}", b, e))?;
            let text = String::from_utf8_lossy(&data);
            for line in text.lines() {
                if !line.is_empty() {
                    lines.push(line.to_string());
                }
            }
        }
        for line in lines.iter() {
            let parsed = parse_json_line(line)?;
            let arr = match &parsed {
                JsVal::Array(a) => a.to_vec(),
                _ => return Err("bucket 行非数组".to_string()),
            };
            let get = |idx: usize| arr.get(idx).cloned().unwrap_or(JsVal::Undefined);
            let wallet = get(6);
            let wk = str_of(&wallet);
            let tick = JsVal::object_pairs([
                ("token_address", get(0)),
                ("bnb_amount", get(1)),
                ("price_usd", get(2)),
                ("trade_type", get(3)),
                ("block_time", get(4)),
                ("block_number", get(5)),
            ]);
            let entry = by_wallet
                .entry(wk)
                .or_insert_with(|| (wallet.clone(), Vec::new()));
            entry.1.push(tick);
        }
        for (addr, (_addr_raw, ticks)) in by_wallet.iter() {
            let mut max_bt = 0.0f64;
            for tk in ticks.iter() {
                let ms = date_ms_of(&prop(tk, "block_time"));
                if ms > max_bt {
                    max_bt = ms;
                }
            }
            let ticks_js = JsVal::array(ticks.clone());
            let mut profile =
                build_profile_from_ticks(&ticks_js, &tp_js, &opts_null).map_err(|e| e)?;
            let ll = compute_low_level_bad_action(&ticks_js, &tp_js, &low_cfg)?;
            let good = compute_good_action(&ticks_js, &tp_js, &good_cfg)?;
            let tl = compute_tiny_level_bad_action(&ticks_js, &tp_js, &tiny_cfg)?;
            obj_set(&mut profile, "lowLevelBadAction", ll);
            obj_set(&mut profile, "goodAction", good);
            obj_set(&mut profile, "tinyLevelBadAction", tl);
            let now_iso = to_iso_string(env.clock.now_ms())?;
            let data_through = to_iso_string(max_bt)?;
            let row = JsVal::object_pairs([
                ("address", JsVal::String(addr.clone())),
                ("data_through", JsVal::String(data_through)),
                ("computed_at", JsVal::String(now_iso.clone())),
                ("profile", profile),
                ("updated_at", JsVal::String(now_iso)),
            ]);
            rows.push(row);
        }
        if let Some(obs) = env.observer.as_mut() {
            let name = format!("bucket-{:02}.jsonl", b);
            obs.bucket_lines(&name, &lines);
        }
        let _ = fs::remove_file(&bucket_paths[b]);
        if (b + 1) % 8 == 0 || b == BUCKETS - 1 {
            env.log(format!(
                "  桶 {}/{} 完成（rows={}）",
                b + 1,
                BUCKETS,
                rows.len()
            ));
        }
    }
    env.log(format!(
        "[阶段4] {} 个 HF 钱包 profile / {}s",
        rows.len(),
        to_fixed_str((env.clock.now_ms() - t4) / 1000.0, 0)
    ));
    if !rows.is_empty() {
        let s = &rows[0];
        let addr = str_of(&prop(s, "address"));
        let dt = str_of(&prop(s, "data_through"));
        let prof = prop(s, "profile");
        let tc = prop(&prof, "tokenCount");
        let total_bnb = to_num(&prop(&prof, "totalBnb"));
        let bad14 = prop(&prof, "badCount14d");
        let ll = prop(&prof, "lowLevelBadAction");
        let ll_s = ll.js_json_stringify();
        env.log(format!(
            "样例: {} data_through={} tokenCount={} totalBnb={} bad14d={} llBA={}",
            addr,
            dt,
            str_of(&tc),
            to_fixed_str(total_bnb, 2),
            str_of(&bad14),
            js_slice_prefix(&ll_s, 80)
        ));
    }
    if args.dry_run {
        let _ = fs::remove_dir_all(&spill_dir);
        env.log(format!(
            "[dry-run] 完成：HF={}，未写表、未写 checkpoint",
            rows.len()
        ));
        return Ok(0);
    }
    // ── stage 5 ──
    write_checkpoint(env, &ckpt, &rows)?;
    upsert_profiles(env, &rows)?;
    let existed_offline = offline_cache.exists();
    let _ = fs::remove_file(&offline_cache);
    if let Some(obs) = env.observer.as_mut() {
        obs.checkpoint_removed(&rows);
        obs.offline_cache_removed(existed_offline);
    }
    let _ = fs::remove_file(&ckpt);
    let _ = fs::remove_dir_all(&spill_dir);
    env.log(format!(
        "=== 完成 === upsert {} 行（threshold={} days={}）/ offline cache 已失效 / checkpoint + spill 已清理",
        rows.len(),
        args.threshold_display(),
        args.days_display()
    ));
    Ok(rows.len())
}

/// Real CLI subcommand entry (`richer build-wallet-profiles ...`).
pub fn run_cli_subcommand(args: &[String]) -> i32 {
    // JS top-level arg validation throws before main().catch -> `Error: <message>`.
    if let Err(e) = parse_cli_args(args) {
        eprintln!("Error: {}", e);
        return 1;
    }
    let workdir = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let clock: Rc<dyn Clock> = Rc::new(richer_core::SystemClock);
    let store = crate::prod_gateways::ProdStore::from_env();
    let mut env = CliEnv {
        workdir,
        clock,
        sleeper: Box::new(RealSleeper),
        gateway: Box::new(crate::prod_gateways::ProdWalletProfileGateway::new(store)),
        logs: Vec::new(),
        errors: Vec::new(),
        observer: None,
    };
    let res = run_with_env(args, &mut env);
    for l in env.logs.iter() {
        println!("{}", l);
    }
    for l in env.errors.iter() {
        eprintln!("{}", l);
    }
    match res {
        Ok(_) => 0,
        Err(e) => {
            eprintln!("build-wallet-profiles 失败: {}", e);
            1
        }
    }
}

/// Helper for tests: build a `CliEnv` with an injected gateway.
pub fn run_with_gateway(
    args: &[String],
    workdir: PathBuf,
    clock: Rc<dyn Clock>,
    sleeper: Box<dyn Sleeper>,
    gateway: Box<dyn TickGateway>,
) -> (Result<usize, String>, Vec<String>) {
    let mut env = CliEnv {
        workdir,
        clock,
        sleeper,
        gateway,
        logs: Vec::new(),
        errors: Vec::new(),
        observer: None,
    };
    let res = run_with_env(args, &mut env);
    (res, env.logs)
}
