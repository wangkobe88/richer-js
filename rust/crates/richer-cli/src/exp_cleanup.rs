//! `exp-cleanup` (M3-T12, `scripts/exp-cleanup.cjs`, baseline 093732b3).
//!
//! Destructive backtest-experiment cleanup tool:
//!   candidate list (read-only) → archive full rows (+ md5) → derived export
//!   (round-pnl / tokens; optional --skip-derived) → concurrent-style cascade
//!   delete → independent readback.
//!
//! **Safety red lines (mirrors JS):**
//! - default is dry-run (read-only list + safety checks); writes require `--commit`.
//! - only `trading_mode === 'backtest'`; never `running` / `initializing`;
//!   `wss_price_ticks` rows attributable to candidates must be 0; no engine
//!   process mentioning a candidate id; archive present with md5; delete-time
//!   exact id assertions; independent readback of 11 child tables + dangling refs.
//! - every DB interaction goes through the injected [`ExpCleanupGateway`]; the
//!   binary wires `prod_gateways::ProdExpCleanupGateway` (real PostgREST,
//!   service-key only). The default dry-run path issues GET/HEAD only; DELETE
//!   methods are reached solely behind the explicit `--commit` precondition
//!   gates.
//!
//! Divergences recorded in the module report: execution is deterministic
//! sequential (JS runs pools of N); `localeCompare(...,'zh')` is approximated by
//! UTF-16 code-unit order (ASCII/identifier exact); FATAL omits JS stack frames.

use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::rc::Rc;

pub use crate::exp_cleanup_pure::{
    chunk_array, compile_regex, is_transient_error, is_transient_error_message, md5_hex,
    opts_to_jsval, parse_args, select_candidates, ExpCleanupOpts, JsRegex, SelectOpts,
    SelectResult,
};
use crate::exp_cleanup_pure::js_num_str;
use crate::tools_json::{compact_stringify, parse_ordered, pretty_stringify_indent};
use richer_analysis::jsutil::{prop, to_fixed_num, to_fixed_str};
use richer_analysis::jstime::to_iso_string;
use richer_core::Clock;
use richer_core::SystemClock;
use richer_strategy::JsVal;

pub const CHILDREN: [(&str, usize); 3] = [
    ("strategy_signals", 400),
    ("trades", 400),
    ("experiment_tokens", 400),
];

pub const READBACK_TABLES: [&str; 11] = [
    "strategy_signals",
    "trades",
    "experiment_tokens",
    "token_holders",
    "early_participant_trades",
    "experiment_events",
    "portfolio_snapshots",
    "experiment_time_series_data",
    "token_position_analyses",
    "narrative_analysis_rounds",
    "wss_price_ticks",
];

pub const SELECT_PAGE: usize = 1000;

const USAGE: &str = "用法：RJ_ROOT=<工作树> node scripts/exp-cleanup.cjs --before <experimentId> [--match <正则>] [--keep <id,id,…>]
       [--archive-dir <目录>] [--concurrency 8] [--http-concurrency 24] [--batch 400]
       [--derived-concurrency 6] [--skip-derived] [--list <step1.json>] [--commit]
  缺省 dry-run（只读清单+安全核对）；--commit 才归档并删除。详见文件头。";

/// Gateway error preserving JS distinction between PostgREST response errors
/// (`res.error`, prefixed with the dbCall label) and thrown transport errors.
#[derive(Debug, Clone)]
pub enum DbErr {
    Response(String),
    Thrown(String),
}

impl DbErr {
    pub fn response(m: impl Into<String>) -> Self {
        DbErr::Response(m.into())
    }
    pub fn thrown(m: impl Into<String>) -> Self {
        DbErr::Thrown(m.into())
    }
}

/// Injected DB gateway (each method mirrors one PostgREST query shape).
pub trait ExpCleanupGateway {
    /// `experiments` select <list cols> order id range(offset, offset+limit-1).
    fn experiments_page(&mut self, offset: usize, limit: usize) -> Result<Vec<JsVal>, DbErr>;
    /// `experiments` select <cols> eq id limit 1.
    fn experiment_by_id(&mut self, id: &str, cols: &str) -> Result<Option<JsVal>, DbErr>;
    /// `experiments` select <cols> `.in('id', ids)` (batch ≤50).
    fn experiments_by_ids(
        &mut self,
        ids: &[String],
        cols: &str,
    ) -> Result<Vec<JsVal>, DbErr>;
    /// `experiments` select id count exact head (all rows).
    fn experiments_count(&mut self) -> Result<u64, DbErr>;
    /// `trades` select id,trade_status,trade_direction,input_currency,input_amount,
    /// output_currency,output_amount eq experiment_id limit N.
    fn trades_for_experiment(
        &mut self,
        exp_id: &str,
        limit: usize,
    ) -> Result<Vec<JsVal>, DbErr>;
    /// count exact head eq experiment_id for `table`.
    fn count_eq_by_experiment(&mut self, table: &str, exp_id: &str) -> Result<u64, DbErr>;
    /// count exact head `.in('experiment_id', ids)` for `table` (batch ≤50 or ≤10).
    fn count_in_by_experiment(
        &mut self,
        table: &str,
        exp_ids: &[String],
    ) -> Result<u64, DbErr>;
    /// count exact head `.in('id', ids)` for `table` (batch ≤50).
    fn count_in_by_id(&mut self, table: &str, ids: &[String]) -> Result<u64, DbErr>;
    /// child table select id eq experiment_id limit N (no ORDER BY).
    fn child_select_ids(
        &mut self,
        table: &str,
        exp_id: &str,
        limit: usize,
    ) -> Result<Vec<JsVal>, DbErr>;
    /// child table delete eq experiment_id `.in('id', ids)` select id.
    fn child_delete_ids(
        &mut self,
        table: &str,
        exp_id: &str,
        ids: &[String],
    ) -> Result<Vec<JsVal>, DbErr>;
    /// experiments delete eq id select id.
    fn experiment_delete(&mut self, id: &str) -> Result<Vec<JsVal>, DbErr>;
    /// readback: experiments select id,experiment_name,status,trading_mode,config
    /// order id range(offset, offset+limit-1); `count` Some on offset==0.
    fn readback_experiments_page(
        &mut self,
        offset: usize,
        limit: usize,
    ) -> Result<(Vec<JsVal>, Option<u64>), DbErr>;
}

pub struct UnavailableExpCleanupGateway;
impl ExpCleanupGateway for UnavailableExpCleanupGateway {
    fn experiments_page(&mut self, _o: usize, _l: usize) -> Result<Vec<JsVal>, DbErr> {
        Err(DbErr::thrown("exp-cleanup: 真实 DB 网关未接线（需宿主注入 ExpCleanupGateway）"))
    }
    fn experiment_by_id(&mut self, _i: &str, _c: &str) -> Result<Option<JsVal>, DbErr> {
        Err(DbErr::thrown("exp-cleanup: 真实 DB 网关未接线"))
    }
    fn experiments_by_ids(&mut self, _i: &[String], _c: &str) -> Result<Vec<JsVal>, DbErr> {
        Err(DbErr::thrown("exp-cleanup: 真实 DB 网关未接线"))
    }
    fn experiments_count(&mut self) -> Result<u64, DbErr> {
        Err(DbErr::thrown("exp-cleanup: 真实 DB 网关未接线"))
    }
    fn trades_for_experiment(&mut self, _e: &str, _l: usize) -> Result<Vec<JsVal>, DbErr> {
        Err(DbErr::thrown("exp-cleanup: 真实 DB 网关未接线"))
    }
    fn count_eq_by_experiment(&mut self, _t: &str, _e: &str) -> Result<u64, DbErr> {
        Err(DbErr::thrown("exp-cleanup: 真实 DB 网关未接线"))
    }
    fn count_in_by_experiment(&mut self, _t: &str, _i: &[String]) -> Result<u64, DbErr> {
        Err(DbErr::thrown("exp-cleanup: 真实 DB 网关未接线"))
    }
    fn count_in_by_id(&mut self, _t: &str, _i: &[String]) -> Result<u64, DbErr> {
        Err(DbErr::thrown("exp-cleanup: 真实 DB 网关未接线"))
    }
    fn child_select_ids(
        &mut self,
        _t: &str,
        _e: &str,
        _l: usize,
    ) -> Result<Vec<JsVal>, DbErr> {
        Err(DbErr::thrown("exp-cleanup: 真实 DB 网关未接线"))
    }
    fn child_delete_ids(
        &mut self,
        _t: &str,
        _e: &str,
        _i: &[String],
    ) -> Result<Vec<JsVal>, DbErr> {
        Err(DbErr::thrown("exp-cleanup: 真实 DB 网关未接线"))
    }
    fn experiment_delete(&mut self, _i: &str) -> Result<Vec<JsVal>, DbErr> {
        Err(DbErr::thrown("exp-cleanup: 真实 DB 网关未接线"))
    }
    fn readback_experiments_page(
        &mut self,
        _o: usize,
        _l: usize,
    ) -> Result<(Vec<JsVal>, Option<u64>), DbErr> {
        Err(DbErr::thrown("exp-cleanup: 真实 DB 网关未接线"))
    }
}

/// Engine process probe (JS: `ps -eo pid,args | grep -E 'node .*(run-engine|main\.js)' | grep -v grep || true`).
///
/// **Safety divergence (registered as DIV-M3-TOOLS-004; Lead-assigned)**:
/// unlike the JS baseline (which catches
/// probe failures and treats them as "no engine process"), the Rust probe is
/// fail-closed: spawn failure / non-zero exit / non-empty stderr / non-UTF-8
/// output returns `Err` and aborts before any candidate re-check or delete.
pub trait ProcProbe {
    fn list_engine_processes(&mut self) -> Result<String, String>;
}

/// Filter `ps -eo pid,args` output with the same semantics as
/// `grep -E 'node .*(run-engine|main\.js)' | grep -v grep`.
pub fn filter_engine_process_lines(ps_stdout: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    for line in ps_stdout.lines() {
        if line.contains("grep") {
            continue;
        }
        let Some(idx) = line.find("node ") else {
            continue;
        };
        let rest = &line[idx + "node ".len()..];
        if rest.contains("run-engine") || rest.contains("main.js") {
            out.push(line);
        }
    }
    if out.is_empty() {
        String::new()
    } else {
        let mut s = out.join("\n");
        s.push('\n');
        s
    }
}

pub struct RealProcProbe {
    pub ps_program: String,
}

impl RealProcProbe {
    pub fn new() -> Self {
        RealProcProbe { ps_program: "ps".to_string() }
    }
    pub fn with_program(program: impl Into<String>) -> Self {
        RealProcProbe { ps_program: program.into() }
    }
}

impl Default for RealProcProbe {
    fn default() -> Self {
        Self::new()
    }
}

/// Validate the raw `ps -eo pid,args` output fail-closed (non-zero exit,
/// signal death, non-empty stderr or non-UTF-8 stdout all return `Err`).
pub fn validate_ps_output(
    program: &str,
    exit_code: Option<i32>,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
) -> Result<String, String> {
    if exit_code != Some(0) {
        let code = match exit_code {
            Some(c) => c.to_string(),
            None => "signal".to_string(),
        };
        let stderr_s = String::from_utf8_lossy(&stderr);
        return Err(format!(
            "进程探针失败：{} 退出码 {}（stderr: {}）",
            program,
            code,
            stderr_s.trim()
        ));
    }
    let stderr_s = String::from_utf8_lossy(&stderr);
    if !stderr_s.trim().is_empty() {
        return Err(format!(
            "进程探针失败：{} stderr 非空：{}",
            program,
            stderr_s.trim()
        ));
    }
    let stdout_s = String::from_utf8(stdout)
        .map_err(|e| format!("进程探针失败：{} 输出非 UTF-8：{}", program, e))?;
    Ok(filter_engine_process_lines(&stdout_s))
}

impl ProcProbe for RealProcProbe {
    fn list_engine_processes(&mut self) -> Result<String, String> {
        let out = std::process::Command::new(&self.ps_program)
            .args(["-eo", "pid,args"])
            .output()
            .map_err(|e| format!("进程探针失败：无法执行 {}：{}", self.ps_program, e))?;
        validate_ps_output(&self.ps_program, out.status.code(), out.stdout, out.stderr)
    }
}

pub struct DerivedRunResult {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

pub struct DerivedRunRequest<'a> {
    pub script: &'a str,
    pub args: &'a [String],
    pub cwd: &'a Path,
}

/// Spawns the JS derived-export scripts (`tmp-round-pnl.cjs`, `tmp-noconv-tokens.cjs`).
pub trait DerivedRunner {
    fn run(&mut self, req: &DerivedRunRequest<'_>) -> DerivedRunResult;
}

pub struct RealDerivedRunner {
    pub node: String,
}
impl RealDerivedRunner {
    pub fn new() -> Self {
        RealDerivedRunner { node: "node".to_string() }
    }
}
impl DerivedRunner for RealDerivedRunner {
    fn run(&mut self, req: &DerivedRunRequest<'_>) -> DerivedRunResult {
        let script_path = req.cwd.join("scripts").join(req.script);
        let out = std::process::Command::new(&self.node)
            .arg(&script_path)
            .args(req.args)
            .current_dir(req.cwd)
            .output();
        match out {
            Ok(o) => DerivedRunResult {
                code: o.status.code().unwrap_or(1),
                stdout: String::from_utf8_lossy(&o.stdout).to_string(),
                stderr: String::from_utf8_lossy(&o.stderr).to_string(),
            },
            Err(_) => DerivedRunResult {
                code: 1,
                stdout: String::new(),
                stderr: String::new(),
            },
        }
    }
}

pub trait TarRunner {
    fn pack(&mut self, dir: &Path, files: &[String]) -> Result<(), String>;
}

pub struct RealTarRunner;
impl TarRunner for RealTarRunner {
    fn pack(&mut self, dir: &Path, files: &[String]) -> Result<(), String> {
        let out = std::process::Command::new("tar")
            .arg("-czf")
            .arg("derived-data.tar.gz")
            .args(files)
            .current_dir(dir)
            .output();
        match out {
            Ok(o) if o.status.success() => Ok(()),
            Ok(o) => Err(String::from_utf8_lossy(&o.stderr).trim().to_string()),
            Err(e) => Err(e.to_string()),
        }
    }
}

pub struct ExpCleanupEnv {
    pub root: PathBuf,
    pub clock: Rc<dyn Clock>,
    pub gateway: Box<dyn ExpCleanupGateway>,
    pub proc_probe: Box<dyn ProcProbe>,
    pub derived: Box<dyn DerivedRunner>,
    pub tar: Box<dyn TarRunner>,
    pub sleeps: Vec<u64>,
    pub sleep_enabled: bool,
    pub jitter: Box<dyn FnMut() -> u64>,
    pub logs: Vec<String>,
    pub stderr: Vec<String>,
}

impl ExpCleanupEnv {
    /// Convenience constructor for tests/CLI: deterministic zero jitter, no real sleep.
    pub fn with_gateway(
        root: PathBuf,
        clock: Rc<dyn Clock>,
        gateway: Box<dyn ExpCleanupGateway>,
    ) -> Self {
        ExpCleanupEnv {
            root,
            clock,
            gateway,
            proc_probe: Box::new(FakeProcProbe { out: String::new(), err: None }),
            derived: Box::new(FakeDerivedRunner::default()),
            tar: Box::new(FakeTarRunner::default()),
            sleeps: Vec::new(),
            sleep_enabled: false,
            jitter: Box::new(|| 0),
            logs: Vec::new(),
            stderr: Vec::new(),
        }
    }
}

pub struct FakeProcProbe {
    pub out: String,
    /// `Some(msg)` simulates a failed probe (fail-closed error path).
    pub err: Option<String>,
}
impl ProcProbe for FakeProcProbe {
    fn list_engine_processes(&mut self) -> Result<String, String> {
        match &self.err {
            Some(msg) => Err(msg.clone()),
            None => Ok(self.out.clone()),
        }
    }
}

#[derive(Default)]
pub struct FakeDerivedRunner {
    pub results: std::collections::HashMap<String, DerivedRunResult>,
    pub calls: Vec<(String, Vec<String>)>,
}
impl DerivedRunner for FakeDerivedRunner {
    fn run(&mut self, req: &DerivedRunRequest<'_>) -> DerivedRunResult {
        self.calls.push((req.script.to_string(), req.args.to_vec()));
        self.results.remove(req.script).unwrap_or(DerivedRunResult {
            code: 0,
            stdout: String::new(),
            stderr: String::new(),
        })
    }
}

#[derive(Default)]
pub struct FakeTarRunner {
    pub result: Option<Result<(), String>>,
    pub calls: Vec<Vec<String>>,
}
impl TarRunner for FakeTarRunner {
    fn pack(&mut self, _dir: &Path, files: &[String]) -> Result<(), String> {
        self.calls.push(files.to_vec());
        self.result.clone().unwrap_or(Ok(()))
    }
}

// ───────────────────────────── JS string/path helpers ─────────────────────────────

fn utf16_slice(s: &str, start: usize, end: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    let a = start.min(units.len());
    let b = end.min(units.len());
    if b <= a {
        return String::new();
    }
    String::from_utf16_lossy(&units[a..b])
}

fn js_pad_end(s: &str, target: usize) -> String {
    let len = s.encode_utf16().count();
    if len >= target {
        s.to_string()
    } else {
        let mut out = s.to_string();
        for _ in 0..(target - len) {
            out.push(' ');
        }
        out
    }
}

fn js_pad_start(s: &str, target: usize) -> String {
    let len = s.encode_utf16().count();
    if len >= target {
        s.to_string()
    } else {
        let mut out = String::new();
        for _ in 0..(target - len) {
            out.push(' ');
        }
        out.push_str(s);
        out
    }
}

fn js_str_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

fn node_dirname(p: &str) -> String {
    if p.is_empty() {
        return ".".to_string();
    }
    let trimmed = p.trim_end_matches('/');
    if trimmed.is_empty() {
        return "/".to_string();
    }
    match trimmed.rfind('/') {
        None => ".".to_string(),
        Some(0) => "/".to_string(),
        Some(i) => trimmed[..i].to_string(),
    }
}

fn as_array(v: &JsVal) -> Vec<JsVal> {
    match v {
        JsVal::Array(items) => (**items).clone(),
        _ => Vec::new(),
    }
}

fn is_array(v: &JsVal) -> bool {
    matches!(v, JsVal::Array(_))
}

fn str_field(v: &JsVal, key: &str) -> String {
    prop(v, key).js_to_string()
}

fn id_of(v: &JsVal) -> JsVal {
    prop(v, "id")
}

fn id_str(v: &JsVal) -> String {
    prop(v, "id").js_to_string()
}

fn is_running_status(v: &JsVal) -> bool {
    matches!(prop(v, "status"), JsVal::String(ref s) if s == "running" || s == "initializing")
}

fn is_backtest(v: &JsVal) -> bool {
    matches!(prop(v, "trading_mode"), JsVal::String(ref s) if s == "backtest")
}

// ───────────────────────────── runtime context ─────────────────────────────

struct Ctx<'a> {
    env: &'a mut ExpCleanupEnv,
    opts: ExpCleanupOpts,
    archive_dir: PathBuf,
    log_file: Option<PathBuf>,
}

impl<'a> Ctx<'a> {
    fn now_ms(&self) -> f64 {
        self.env.clock.now_ms()
    }

    fn iso_now(&self) -> Result<String, String> {
        to_iso_string(self.now_ms())
    }

    fn log(&mut self, line: &str) {
        self.env.logs.push(line.to_string());
        if let Some(p) = &self.log_file {
            if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(p) {
                let _ = f.write_all(format!("{}\n", line).as_bytes());
            }
        }
    }

    fn db_call<T>(
        &mut self,
        label: &str,
        mut f: impl FnMut(&mut dyn ExpCleanupGateway) -> Result<T, DbErr>,
    ) -> Result<T, String> {
        let retries = 5usize;
        let mut last_err = String::new();
        for attempt in 0..=retries {
            let outcome = match f(self.env.gateway.as_mut()) {
                Ok(v) => return Ok(v),
                Err(DbErr::Response(raw)) => {
                    let full = format!("{}: {}", label, raw);
                    if !is_transient_error_message(&full) || attempt == retries {
                        return Err(full);
                    }
                    full
                }
                Err(DbErr::Thrown(raw)) => {
                    if !is_transient_error_message(&raw) || attempt == retries {
                        return Err(raw);
                    }
                    raw
                }
            };
            last_err = outcome;
            let raw_base = 400.0_f64 * 2f64.powi(attempt as i32);
            let base = if raw_base < 8000.0_f64 { raw_base } else { 8000.0_f64 };
            let jit = (self.env.jitter)() % 200;
            let delay = base + jit as f64;
            let line = format!(
                "  ↻ 重试 {}（{}/{}）：{}｜{}ms 后",
                label,
                attempt + 1,
                retries,
                utf16_slice(&last_err, 0, 120),
                js_num_str(delay)
            );
            self.log(&line);
            self.env.sleeps.push(delay as u64);
            if self.env.sleep_enabled {
                std::thread::sleep(std::time::Duration::from_millis(delay as u64));
            }
        }
        Err(last_err)
    }

    fn fetch_all_experiments(&mut self) -> Result<Vec<JsVal>, String> {
        let mut out: Vec<JsVal> = Vec::new();
        let mut off = 0usize;
        loop {
            let r = self.db_call("experiments 分页", |gw| {
                gw.experiments_page(off, SELECT_PAGE)
            })?;
            let n = r.len();
            out.extend(r);
            if n < SELECT_PAGE {
                break;
            }
            off += SELECT_PAGE;
        }
        Ok(out)
    }

    fn fetch_experiments_by_ids(
        &mut self,
        cols: &str,
        ids: &[String],
    ) -> Result<Vec<JsVal>, String> {
        let chunks = chunk_array(ids, 50.0);
        let mut out: Vec<JsVal> = Vec::new();
        for (i, ch) in chunks.iter().enumerate() {
            let label = format!("experiments .in() #{}", i);
            let rows = self.db_call(&label, |gw| gw.experiments_by_ids(ch, cols))?;
            out.extend(rows);
        }
        Ok(out)
    }

    fn count_by_experiment(&mut self, table: &str, ids: &[String]) -> Result<u64, String> {
        let chunks = chunk_array(ids, 50.0);
        let mut total: u64 = 0;
        for (i, ch) in chunks.iter().enumerate() {
            let label = format!("{} count #{}", table, i);
            let n = self.db_call(&label, |gw| gw.count_in_by_experiment(table, ch))?;
            total = total.wrapping_add(n);
        }
        Ok(total)
    }

    fn count_by_id(&mut self, table: &str, ids: &[String]) -> Result<u64, String> {
        let chunks = chunk_array(ids, 50.0);
        let mut total: u64 = 0;
        for (i, ch) in chunks.iter().enumerate() {
            let label = format!("{} remain #{}", table, i);
            let n = self.db_call(&label, |gw| gw.count_in_by_id(table, ch))?;
            total = total.wrapping_add(n);
        }
        Ok(total)
    }

}

fn fmt_ms(ms: f64) -> String {
    format!("{}s", to_fixed_str(ms / 1000.0, 1))
}

fn file_write(path: &Path, text: &str) -> Result<(), String> {
    fs::write(path, text.as_bytes()).map_err(|e| e.to_string())
}

fn append_file(path: &Path, text: &str) -> Result<(), String> {
    let mut f = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| e.to_string())?;
    f.write_all(text.as_bytes()).map_err(|e| e.to_string())
}

// ───────────────────────────── main flow ─────────────────────────────

/// Run `exp-cleanup`; returns the process exit code.
pub fn run_exp_cleanup(argv: &[String], env: &mut ExpCleanupEnv) -> i32 {
    match run_inner(argv, env) {
        Ok(code) => code,
        Err(msg) => {
            env.stderr.push(format!("FATAL {}", msg));
            1
        }
    }
}

fn run_inner(argv: &[String], env: &mut ExpCleanupEnv) -> Result<i32, String> {
    let opts = parse_args(argv)?;
    if opts.help {
        env.logs.push(USAGE.to_string());
        return Ok(0);
    }
    let root = env.root.clone();
    let now_iso = {
        let ms = env.clock.now_ms();
        to_iso_string(ms)?
    };
    let stamp: String = {
        let filtered: String = now_iso
            .chars()
            .filter(|c| *c != '-' && *c != ':' && *c != 'T')
            .collect();
        utf16_slice(&filtered, 0, 14)
    };
    let archive_dir: PathBuf = match &opts.archive_dir {
        Some(d) => PathBuf::from(d),
        None => {
            let root_s = root.to_string_lossy().to_string();
            let parent = if root_s.is_empty() {
                ".".to_string()
            } else {
                node_dirname(&root_s)
            };
            PathBuf::from(parent).join(format!("exp-bt-cleanup-{}", stamp))
        }
    };
    let archive_dir_str = archive_dir.to_string_lossy().to_string();
    let mut ctx = Ctx { env, opts, archive_dir, log_file: None };

    // ── 1. 清单 ──
    let mut listed: JsVal;
    if let Some(list_path) = ctx.opts.list.clone().filter(|s| !s.is_empty()) {
        let text = fs::read_to_string(&list_path).map_err(|e| e.to_string())?;
        listed = parse_ordered(&text)?;
        if !is_array(&prop(&listed, "candidates")) {
            return Err(format!("清单缺少 candidates：{}", list_path));
        }
        if !is_array(&prop(&listed, "keep")) {
            richer_analysis::jsutil::obj_set(&mut listed, "keep", JsVal::array(Vec::new()));
        }
    } else {
        let all = ctx.fetch_all_experiments()?;
        let mut before_created_at: Option<JsVal> = None;
        let mut before_created_value: JsVal = JsVal::Null;
        if let Some(before) = ctx.opts.before.clone().filter(|s| !s.is_empty()) {
            let t = ctx.db_call("目标实验查询", |gw| {
                gw.experiment_by_id(&before, "id,experiment_name,created_at,trading_mode,status")
            })?;
            let row = match t {
                Some(r) => r,
                None => return Err(format!("--before 目标实验不在库：{}", before)),
            };
            let bca = prop(&row, "created_at");
            before_created_value = bca.clone();
            if bca.js_truthy() {
                before_created_at = Some(bca.clone());
            }
            let bca_disp = if bca.js_truthy() {
                bca.js_to_string()
            } else {
                "null".to_string()
            };
            let line = format!(
                "边界：{} = {}（{}/{}，created {}）",
                before,
                str_field(&row, "experiment_name"),
                str_field(&row, "trading_mode"),
                str_field(&row, "status"),
                bca_disp
            );
            ctx.log(&line);
        }
        let sel = select_candidates(
            &all,
            &SelectOpts {
                before_created_at,
                pattern: ctx.opts.match_pat.clone(),
                keep: ctx.opts.keep.clone(),
            },
        )?;
        let mut cand = sel.candidates.clone();
        for x in cand.iter_mut() {
            let eid = id_str(x);
            let id8 = utf16_slice(&eid, 0, 8);
            let label_trades = format!("trades {}", id8);
            let rows = ctx.db_call(&label_trades, |gw| {
                gw.trades_for_experiment(&eid, 5000)
            })?;
            let ok: Vec<&JsVal> = rows
                .iter()
                .filter(|v| matches!(prop(v, "trade_status"), JsVal::String(ref s) if s == "success"))
                .collect();
            let mut pnl = 0.0_f64;
            for v in &ok {
                let buy = matches!(prop(v, "trade_direction"), JsVal::String(ref s) if s == "buy");
                let num_or_zero = |key: &str| -> f64 {
                    let amt = prop(v, key);
                    let vv = if amt.js_truthy() { amt } else { JsVal::Number(0.0) };
                    vv.js_to_number()
                };
                let val = if buy {
                    if matches!(prop(v, "input_currency"), JsVal::String(ref s) if s == "BNB") {
                        num_or_zero("input_amount")
                    } else {
                        num_or_zero("output_amount")
                    }
                } else if matches!(prop(v, "output_currency"), JsVal::String(ref s) if s == "BNB") {
                    num_or_zero("output_amount")
                } else {
                    num_or_zero("input_amount")
                };
                pnl += if buy { -val } else { val };
            }
            let label_sig = format!("signals count {}", id8);
            let sigs = ctx.db_call(&label_sig, |gw| {
                gw.count_eq_by_experiment("strategy_signals", &eid)
            })?;
            richer_analysis::jsutil::obj_set(
                x,
                "trades",
                JsVal::Number(ok.len() as f64),
            );
            richer_analysis::jsutil::obj_set(x, "signals", JsVal::Number(sigs as f64));
            richer_analysis::jsutil::obj_set(
                x,
                "pnlApprox",
                JsVal::Number(to_fixed_num(pnl, 4)),
            );
        }
        let not_backtest: Vec<&JsVal> = cand.iter().filter(|x| !is_backtest(x)).collect();
        let running: Vec<&JsVal> = cand.iter().filter(|x| is_running_status(x)).collect();
        let match_field = match &ctx.opts.match_pat {
            Some(m) if !m.is_empty() => JsVal::str(m.clone()),
            _ => match &ctx.opts.before {
                Some(b) if !b.is_empty() => JsVal::str(format!("before:{}", b)),
                _ => JsVal::str("."),
            },
        };
        let before_field = match &ctx.opts.before {
            Some(b) => JsVal::str(b.clone()),
            None => JsVal::Null,
        };
        listed = JsVal::object_from(vec![
            ("at".to_string(), JsVal::str(now_iso.clone())),
            ("match".to_string(), match_field),
            ("before".to_string(), before_field),
            ("beforeCreatedAt".to_string(), before_created_value),
            ("total".to_string(), JsVal::Number(all.len() as f64)),
            ("candidates".to_string(), JsVal::array(cand.clone())),
            (
                "keep".to_string(),
                JsVal::array(sel.keep.iter().map(id_of).collect()),
            ),
            (
                "keptButMatched".to_string(),
                JsVal::array(sel.matched_but_kept.clone()),
            ),
            ("tickRows".to_string(), JsVal::Number(0.0)),
            ("notBacktest".to_string(), JsVal::Number(not_backtest.len() as f64)),
            ("running".to_string(), JsVal::Number(running.len() as f64)),
        ]);
    }

    let cand = as_array(&prop(&listed, "candidates"));
    let mut want_ids: Vec<String> = cand.iter().map(id_str).collect();
    want_ids.sort_by(|a, b| js_str_cmp(a, b));
    if want_ids.is_empty() {
        ctx.log("候选 0 行——无事可做");
        return Ok(0);
    }
    let listed_keep = as_array(&prop(&listed, "keep"));
    for k in &listed_keep {
        let ks = k.js_to_string();
        if want_ids.iter().any(|w| w == &ks) {
            return Err(format!("删除集里出现保留行 {}", ks));
        }
    }

    // ── 2. 安全核对（只读）──
    let not_backtest: Vec<&JsVal> = cand.iter().filter(|x| !is_backtest(x)).collect();
    let running: Vec<&JsVal> = cand.iter().filter(|x| is_running_status(x)).collect();
    if !not_backtest.is_empty() {
        let list: Vec<String> = not_backtest
            .iter()
            .map(|x| format!("{} {}", id_str(x), str_field(x, "trading_mode")))
            .collect();
        return Err(format!("候选含非回测模式：{}", list.join("；")));
    }
    if !running.is_empty() {
        let list: Vec<String> = running
            .iter()
            .map(|x| format!("{} {}", id_str(x), str_field(x, "status")))
            .collect();
        return Err(format!("候选含在运行实验：{}", list.join("；")));
    }
    let tick_rows = ctx.count_by_experiment("wss_price_ticks", &want_ids)?;
    richer_analysis::jsutil::obj_set(
        &mut listed,
        "tickRows",
        JsVal::Number(tick_rows as f64),
    );
    let total_disp = match prop(&listed, "total") {
        JsVal::Undefined | JsVal::Null => "?".to_string(),
        other => other.js_to_string(),
    };
    let summary = format!(
        "候选 {} 行｜实验行共 {}｜保留 {} 行｜非回测 {}｜在运行 {}｜wss_price_ticks 归属 {} 行",
        cand.len(),
        total_disp,
        listed_keep.len(),
        not_backtest.len(),
        running.len(),
        tick_rows
    );
    ctx.log(&summary);
    let mut sorted_cand = cand.clone();
    sorted_cand.sort_by(|a, b| {
        js_str_cmp(
            &str_field(a, "created_at"),
            &str_field(b, "created_at"),
        )
    });
    for x in &sorted_cand {
        let mv = prop(x, "trading_mode").js_to_string();
        let stv = prop(x, "status").js_to_string();
        let cr_v = prop(x, "created_at");
        let cr = if cr_v.js_truthy() { cr_v.js_to_string() } else { String::new() };
        let mut line = format!(
            "  {}｜{}｜{}｜{}",
            id_str(x),
            js_pad_end(&mv, 8),
            js_pad_end(&stv, 9),
            utf16_slice(&cr, 0, 16)
        );
        if !matches!(prop(x, "trades"), JsVal::Undefined) {
            line.push_str(&format!(
                "｜成交 {} 信号 {}｜≈{} B",
                js_pad_start(&prop(x, "trades").js_to_string(), 3),
                js_pad_start(&prop(x, "signals").js_to_string(), 5),
                prop(x, "pnlApprox").js_to_string()
            ));
        }
        line.push_str(&format!("｜{}", prop(x, "experiment_name").js_to_string()));
        ctx.log(&line);
    }
    if tick_rows != 0 {
        return Err(format!(
            "wss_price_ticks 有 {} 行归属这些实验——中止",
            tick_rows
        ));
    }
    if !ctx.opts.commit {
        ctx.log(&format!(
            "DRY_RUN_OK 候选 {} 行全部 backtest 且不在运行、ticks 归属 0；加 --commit 执行归档+删除（归档目录缺省 {}）",
            cand.len(),
            archive_dir_str
        ));
        return Ok(0);
    }

    // ── 3. --commit：归档目录 + 清单 ──
    fs::create_dir_all(&ctx.archive_dir).map_err(|e| e.to_string())?;
    let log_file = ctx.archive_dir.join("cleanup.log");
    if !log_file.exists() {
        file_write(&log_file, "")?;
    }
    ctx.log_file = Some(log_file);
    let list_path = ctx.archive_dir.join("cleanup-list-step1.json");
    if !list_path.exists() {
        file_write(&list_path, &pretty_stringify_indent(&listed, 1))?;
    }
    let now_iso2 = ctx.iso_now()?;
    ctx.log(&format!(
        "归档目录：{}（{}）",
        archive_dir_str, now_iso2
    ));

    // ── 4. 归档整行（含 config）──
    let arch_file = ctx.archive_dir.join("experiments-archive.json");
    let archive_md5: Option<String>;
    if arch_file.exists() {
        let prev_text = fs::read_to_string(&arch_file).map_err(|e| e.to_string())?;
        let prev = parse_ordered(&prev_text)?;
        let prev_exps = as_array(&prop(&prev, "experiments"));
        let mut prev_ids: Vec<String> = prev_exps.iter().map(id_str).collect();
        prev_ids.sort_by(|a, b| js_str_cmp(a, b));
        if prev_ids != want_ids {
            return Err("既有归档行集 ≠ 本次清单（换归档目录或换 --list）".to_string());
        }
        let bytes = fs::read(&arch_file).map_err(|e| e.to_string())?;
        let md5 = md5_hex(&bytes);
        ctx.log(&format!(
            "归档已在位，复用：{}｜{} 行｜md5 {}",
            arch_file.to_string_lossy(),
            prev_ids.len(),
            md5
        ));
        archive_md5 = Some(md5);
    } else {
        let rows = ctx.fetch_experiments_by_ids("*", &want_ids)?;
        let mut got: Vec<String> = rows.iter().map(id_str).collect();
        got.sort_by(|a, b| js_str_cmp(a, b));
        if rows.len() != want_ids.len() || got != want_ids {
            return Err(format!(
                "归档行数 {} ≠ 清单 {}（可能部分已删；用 --list <既有清单> 断点续跑）",
                rows.len(),
                want_ids.len()
            ));
        }
        let at = ctx.iso_now()?;
        let body = JsVal::object_from(vec![
            ("at".to_string(), JsVal::str(at)),
            ("match".to_string(), prop(&listed, "match")),
            ("count".to_string(), JsVal::Number(rows.len() as f64)),
            ("experiments".to_string(), JsVal::array(rows.clone())),
        ]);
        let text = pretty_stringify_indent(&body, 1);
        file_write(&arch_file, &text)?;
        if !list_path.exists() {
            file_write(&list_path, &pretty_stringify_indent(&listed, 1))?;
        }
        let bytes = fs::read(&arch_file).map_err(|e| e.to_string())?;
        let md5 = md5_hex(&bytes);
        ctx.log(&format!(
            "ARCHIVE_OK {} 行 → {}｜md5 {}｜{} 字节",
            rows.len(),
            arch_file.to_string_lossy(),
            md5,
            bytes.len()
        ));
        archive_md5 = Some(md5);
    }

    // ── 5. 派生数据导出 ──
    if !ctx.opts.skip_derived {
        export_derived(&mut ctx, &cand)?;
    } else {
        ctx.log("跳过派生数据导出（--skip-derived）");
    }

    // ── 6. 删除前断言 + 并发删除 ──
    let procs = ctx.env.proc_probe.list_engine_processes()?;
    let proc_hits: Vec<&str> = procs
        .split('\n')
        .filter(|l| !l.is_empty() && want_ids.iter().any(|id| l.contains(id.as_str())))
        .collect();
    if !proc_hits.is_empty() {
        let joined = proc_hits.join(" | ");
        return Err(format!(
            "有引擎进程在跑候选实验：{}",
            utf16_slice(&joined, 0, 300)
        ));
    }
    let mut left_rows = ctx.fetch_experiments_by_ids(
        "id,experiment_name,status,trading_mode",
        &want_ids,
    )?;
    let left_bad: Vec<&JsVal> = left_rows
        .iter()
        .filter(|x| !is_backtest(x) || is_running_status(x))
        .collect();
    if !left_bad.is_empty() {
        let list: Vec<String> = left_bad
            .iter()
            .map(|x| {
                format!(
                    "{} {}/{}",
                    id_str(x),
                    str_field(x, "trading_mode"),
                    str_field(x, "status")
                )
            })
            .collect();
        return Err(format!("存在非回测 / 在运行的行：{}", list.join("；")));
    }
    let left_ids: Vec<String> = left_rows.iter().map(id_str).collect();
    if ctx.count_by_experiment("wss_price_ticks", &left_ids)? != 0 {
        return Err("删除前复核 wss_price_ticks 归属非 0——中止".to_string());
    }
    let total_before = ctx.db_call("experiments count", |gw| gw.experiments_count())?;
    ctx.log(&format!(
        "ASSERT_OK 待删 {} 行（已删 {}）｜全部 backtest 且不在运行｜ticks 归属 0｜无候选引擎进程｜归档在位 md5 {}｜实验表现存 {} 行",
        left_rows.len(),
        cand.len().saturating_sub(left_rows.len()),
        archive_md5.clone().unwrap_or_else(|| "null".to_string()),
        total_before
    ));

    for x in left_rows.iter_mut() {
        let eid = id_str(x);
        let id8 = utf16_slice(&eid, 0, 8);
        let label = format!("pre-count {}", id8);
        let s = ctx.db_call(&label, |gw| {
            gw.count_eq_by_experiment("strategy_signals", &eid)
        })?;
        let t = ctx.db_call(&label, |gw| {
            gw.count_eq_by_experiment("experiment_tokens", &eid)
        })?;
        richer_analysis::jsutil::obj_set(
            x,
            "_n",
            JsVal::Number((s + t) as f64),
        );
    }
    let mut queue = left_rows.clone();
    queue.sort_by(|a, b| {
        let na = prop(a, "_n").js_to_number();
        let nb = prop(b, "_n").js_to_number();
        nb.partial_cmp(&na).unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut done: Vec<String> = Vec::new();
    let mut failed: Vec<JsVal> = Vec::new();
    let t0 = ctx.now_ms();
    let mut processed = 0usize;
    let total = queue.len();
    for x in &queue {
        let ts = ctx.now_ms();
        match delete_one(&mut ctx, x) {
            Ok(r) => {
                let rid = prop(&r, "id").js_to_string();
                done.push(rid.clone());
                processed += 1;
                let now = ctx.now_ms();
                let elapsed = (now - t0) / 1000.0;
                let eta = if processed > 0 {
                    (elapsed / processed as f64) * (total - processed) as f64
                } else {
                    0.0
                };
                let name = prop(x, "experiment_name").js_to_string();
                ctx.log(&format!(
                    "  ✓ {}｜{}｜{}｜已删 {}/{}｜累计 {}｜ETA {}",
                    rid,
                    utf16_slice(&name, 0, 44),
                    fmt_ms(now - ts),
                    processed,
                    total,
                    fmt_ms(now - t0),
                    fmt_ms(eta * 1000.0)
                ));
            }
            Err(e) => {
                let err_s = e;
                failed.push(JsVal::object_from(vec![
                    ("id".to_string(), id_of(x)),
                    ("name".to_string(), prop(x, "experiment_name")),
                    (
                        "error".to_string(),
                        JsVal::str(utf16_slice(&err_s, 0, 400)),
                    ),
                ]));
                processed += 1;
                let name = prop(x, "experiment_name").js_to_string();
                ctx.log(&format!(
                    "  ✗ {}｜{}｜{}",
                    id_str(x),
                    utf16_slice(&name, 0, 44),
                    utf16_slice(&err_s, 0, 200)
                ));
            }
        }
    }

    let remain_after = ctx.count_by_id("experiments", &want_ids)?;
    let total_after = ctx.db_call("experiments count", |gw| gw.experiments_count())?;
    let fail_disp = if !failed.is_empty() {
        format!(
            "：{}",
            utf16_slice(&compact_stringify(&failed[0]), 0, 240)
        )
    } else {
        String::new()
    };
    let now_rb = ctx.now_ms();
    ctx.log(&format!(
        "READBACK 本次删除 {} 行｜失败 {}{}｜删除集（{}）剩余实验行 {}｜实验表 {} → {}｜耗时 {}",
        done.len(),
        failed.len(),
        fail_disp,
        want_ids.len(),
        remain_after,
        total_before,
        total_after,
        fmt_ms(now_rb - t0)
    ));
    let delete_log = JsVal::object_from(vec![
        (
            "at".to_string(),
            JsVal::str(ctx.iso_now()?),
        ),
        (
            "archiveMd5".to_string(),
            match &archive_md5 {
                Some(m) => JsVal::str(m.clone()),
                None => JsVal::Null,
            },
        ),
        (
            "done".to_string(),
            JsVal::array(done.iter().map(|s| JsVal::str(s.clone())).collect()),
        ),
        ("failed".to_string(), JsVal::array(failed.clone())),
        ("remain".to_string(), JsVal::Number(remain_after as f64)),
        ("totalBefore".to_string(), JsVal::Number(total_before as f64)),
        ("totalAfter".to_string(), JsVal::Number(total_after as f64)),
        (
            "elapsedSec".to_string(),
            JsVal::Number(to_fixed_num((ctx.now_ms() - t0) / 1000.0, 1)),
        ),
    ]);
    let delete_log_path = ctx
        .archive_dir
        .join(format!("delete-log-{}.json", js_num_str(ctx.now_ms())));
    file_write(&delete_log_path, &pretty_stringify_indent(&delete_log, 1))?;

    // ── 7. 独立回读 ──
    let match_v = prop(&listed, "match");
    let match_str = if match_v.js_truthy() {
        match_v.js_to_string()
    } else {
        String::new()
    };
    let keep_strs: Vec<String> = listed_keep.iter().map(|v| v.js_to_string()).collect();
    let bad = readback(&mut ctx, &want_ids, &keep_strs, &match_str)?;
    if remain_after != 0 || !failed.is_empty() || bad {
        Ok(if bad { 3 } else { 4 })
    } else {
        Ok(0)
    }
}

fn delete_one(ctx: &mut Ctx<'_>, x: &JsVal) -> Result<JsVal, String> {
    let eid = id_str(x);
    let id8 = utf16_slice(&eid, 0, 8);
    let mut stats: Vec<(String, JsVal)> = Vec::new();
    for (table, default_batch) in CHILDREN {
        let db = default_batch as f64;
        let batch = if ctx.opts.batch < db { ctx.opts.batch } else { db };
        let mut n: u64 = 0;
        let mut guard = 0usize;
        loop {
            guard += 1;
            if guard > 100000 {
                break;
            }
            let label_sel = format!("{} select {}", table, id8);
            let s = ctx.db_call(&label_sel, |gw| {
                gw.child_select_ids(table, &eid, SELECT_PAGE)
            })?;
            if s.is_empty() {
                break;
            }
            let ids: Vec<String> = s.iter().map(id_str).collect();
            let chunks = chunk_array(&ids, batch);
            for (ci, ch) in chunks.iter().enumerate() {
                let label_del = format!("{} delete {} #{}", table, id8, ci);
                let d = ctx.db_call(&label_del, |gw| {
                    gw.child_delete_ids(table, &eid, ch)
                })?;
                let got = d.len();
                n += got as u64;
                if got != ch.len() {
                    let line = format!(
                        "  ⚠ {} {} 批删除返回 {}/{}（已重试/可重入，回读兜底）",
                        table,
                        id8,
                        got,
                        ch.len()
                    );
                    ctx.log(&line);
                }
            }
        }
        stats.push((table.to_string(), JsVal::Number(n as f64)));
    }
    let label_del = format!("experiments delete {}", id8);
    let d = ctx.db_call(&label_del, |gw| gw.experiment_delete(&eid))?;
    if d.is_empty() {
        let label_ver = format!("experiments verify {}", id8);
        let c = ctx.db_call(&label_ver, |gw| gw.experiment_by_id(&eid, "id"))?;
        if c.is_some() {
            return Err("实验行未删除（仍存在）".to_string());
        }
    } else if d.len() != 1 {
        return Err(format!("experiments delete 返回 {} 行", d.len()));
    }
    Ok(JsVal::object_from(vec![
        ("id".to_string(), JsVal::str(eid)),
        ("name".to_string(), prop(x, "experiment_name")),
        ("stats".to_string(), JsVal::object_from(stats)),
    ]))
}

// ───────────────────────────── derived export ─────────────────────────────

fn is_lower_uuid_char(c: char) -> bool {
    c.is_ascii_digit() || ('a'..='f').contains(&c) || c == '-'
}

fn extract_uuids_from_tokens(text: &str, prefix: &str, suffix: &str, into: &mut HashSet<String>) {
    let mut pos = 0usize;
    while pos < text.len() {
        let rest = &text[pos..];
        let idx = match rest.find(prefix) {
            Some(i) => pos + i,
            None => break,
        };
        let after_prefix = idx + prefix.len();
        let tail = &text[after_prefix..];
        if tail.len() >= 36 && tail.is_char_boundary(36) {
            let cand = &tail[..36];
            if cand.chars().all(is_lower_uuid_char) && tail[36..].starts_with(suffix) {
                into.insert(cand.to_string());
            }
        }
        pos = after_prefix;
    }
}

fn extract_uuid_runs_36(text: &str, into: &mut HashSet<String>) {
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        if chars[i] == '-' || chars[i].is_ascii_digit() || ('a'..='f').contains(&chars[i]) {
            let start = i;
            while i < chars.len()
                && (chars[i] == '-' || chars[i].is_ascii_digit() || ('a'..='f').contains(&chars[i]))
            {
                i += 1;
            }
            let mut p = start;
            while i - p >= 36 {
                let s: String = chars[p..p + 36].iter().collect();
                into.insert(s);
                p += 36;
            }
        } else {
            i += 1;
        }
    }
}

fn extract_exp_fields(text: &str, into: &mut HashSet<String>) {
    let mut pos = 0usize;
    let prefix = "\"exp\":\"";
    while pos < text.len() {
        let rest = &text[pos..];
        let idx = match rest.find(prefix) {
            Some(i) => pos + i,
            None => break,
        };
        let after = idx + prefix.len();
        let tail = &text[after..];
        let ok = if tail.len() >= 37 && tail.is_char_boundary(36) {
            let cand = &tail[..36];
            cand.chars().all(is_lower_uuid_char) && tail.as_bytes().get(36) == Some(&b'"')
        } else {
            false
        };
        if ok {
            into.insert(tail[..36].to_string());
        }
        pos = after;
    }
}

fn ensure_empty(path: &Path) -> Result<(), String> {
    if !path.exists() {
        file_write(path, "")?;
    }
    Ok(())
}

fn export_derived(ctx: &mut Ctx<'_>, cand: &[JsVal]) -> Result<(), String> {
    let ids: Vec<String> = cand.iter().map(id_str).collect();
    let dir = ctx.archive_dir.clone();
    let f_round = dir.join("round-pnl-by-type.txt");
    let f_round_err = dir.join("round-pnl-by-type.err");
    let f_round_fail = dir.join("round-pnl-fail.txt");
    let f_tok = dir.join("tokens.jsonl");
    let f_nfail = dir.join("noconv-fail.txt");
    let f_nerr = dir.join("noconv-stderr.txt");
    let files_all = [
        &f_round, &f_round_err, &f_round_fail, &f_tok, &f_nfail, &f_nerr,
    ];
    for f in files_all {
        ensure_empty(f)?;
    }
    let round_text = fs::read_to_string(&f_round).map_err(|e| e.to_string())?;
    let mut round_done: HashSet<String> = HashSet::new();
    extract_uuids_from_tokens(&round_text, "━━ ", " ━━", &mut round_done);
    let tok_text = fs::read_to_string(&f_tok).map_err(|e| e.to_string())?;
    let mut tok_done: HashSet<String> = HashSet::new();
    extract_exp_fields(&tok_text, &mut tok_done);
    let nfail_text = fs::read_to_string(&f_nfail).map_err(|e| e.to_string())?;
    extract_uuid_runs_36(&nfail_text, &mut tok_done);
    let todo: Vec<String> = ids
        .iter()
        .filter(|id| !round_done.contains(*id) || !tok_done.contains(*id))
        .cloned()
        .collect();
    let line = format!(
        "派生数据导出：共 {} 行｜已完成 round-pnl {} / tokens {}｜待跑 {}（并发 {}）",
        ids.len(),
        round_done.len(),
        tok_done.len(),
        todo.len(),
        js_num_str(ctx.opts.derived_concurrency)
    );
    ctx.log(&line);
    let mut tok_ok = 0usize;
    let mut tok_fail = 0usize;
    let mut r_ok = 0usize;
    let mut r_fail = 0usize;
    let t0 = ctx.now_ms();
    let root = ctx.env.root.clone();
    for id in &todo {
        if !round_done.contains(id) {
            let args = vec![id.clone(), "--by-type".to_string()];
            let r = ctx.env.derived.run(&DerivedRunRequest {
                script: "tmp-round-pnl.cjs",
                args: &args,
                cwd: &root,
            });
            if r.code == 0 {
                append_file(&f_round, &r.stdout)?;
                r_ok += 1;
            } else {
                append_file(&f_round_fail, &format!("{} rc={}\n", id, r.code))?;
                append_file(&f_round_err, &r.stderr)?;
                r_fail += 1;
            }
        }
        if !tok_done.contains(id) {
            let args = vec![id.clone()];
            let r = ctx.env.derived.run(&DerivedRunRequest {
                script: "tmp-noconv-tokens.cjs",
                args: &args,
                cwd: &root,
            });
            append_file(&f_nerr, &r.stderr)?;
            if r.code == 0 {
                let found = r
                    .stdout
                    .split('\n')
                    .find(|l| l.starts_with("TOKENS_RESULT="))
                    .map(|s| s.to_string());
                match found {
                    Some(l) if !l.is_empty() => {
                        append_file(&f_tok, &format!("{}\n", l))?;
                        tok_ok += 1;
                    }
                    _ => {
                        append_file(&f_nfail, &format!("{} rc=0 无 TOKENS_RESULT\n", id))?;
                        tok_fail += 1;
                    }
                }
            } else {
                append_file(&f_nfail, &format!("{} rc={}\n", id, r.code))?;
                tok_fail += 1;
            }
        }
    }
    let elapsed = (ctx.now_ms() - t0) / 1000.0;
    let line = format!(
        "派生数据导出完成：round-pnl 本轮成功 {} 失败 {}｜tokens 本轮成功 {} 失败 {}｜耗时 {}s",
        r_ok,
        r_fail,
        tok_ok,
        tok_fail,
        to_fixed_str(elapsed, 1)
    );
    ctx.log(&line);
    let tar_candidates = [
        "round-pnl-by-type.txt",
        "tokens.jsonl",
        "noconv-fail.txt",
        "noconv-stderr.txt",
        "round-pnl-fail.txt",
    ];
    let files: Vec<String> = tar_candidates
        .iter()
        .filter(|f| dir.join(f).exists())
        .map(|f| f.to_string())
        .collect();
    match ctx.env.tar.pack(&dir, &files) {
        Ok(()) => match fs::read(dir.join("derived-data.tar.gz")) {
            Ok(bytes) => {
                let md5 = md5_hex(&bytes);
                ctx.log(&format!("DERIVED_ARCHIVE_OK derived-data.tar.gz｜md5 {}", md5));
            }
            Err(e) => {
                ctx.log(&format!(
                    "  ⚠ tar 打包失败（原始文件仍在归档目录）：{}",
                    e
                ));
            }
        },
        Err(e) => {
            ctx.log(&format!(
                "  ⚠ tar 打包失败（原始文件仍在归档目录）：{}",
                e
            ));
        }
    }
    Ok(())
}

// ───────────────────────────── readback ─────────────────────────────

fn readback(
    ctx: &mut Ctx<'_>,
    want_ids: &[String],
    keep: &[String],
    match_str: &str,
) -> Result<bool, String> {
    let chunks = chunk_array(want_ids, 10.0);
    let mut rows: Vec<JsVal> = Vec::new();
    let mut total_count: Option<u64> = None;
    let mut off = 0usize;
    loop {
        let r = ctx.db_call("readback experiments", |gw| {
            gw.readback_experiments_page(off, SELECT_PAGE)
        })?;
        let (page, cnt) = r;
        if off == 0 {
            total_count = Some(cnt.unwrap_or(0));
        }
        let n = page.len();
        rows.extend(page);
        if n < SELECT_PAGE {
            break;
        }
        off += SELECT_PAGE;
    }
    let at = ctx.iso_now()?;
    let mut out_entries: Vec<(String, JsVal)> = Vec::new();
    out_entries.push(("at".to_string(), JsVal::str(at)));
    out_entries.push(("match".to_string(), JsVal::str(match_str.to_string())));
    let deleted_set_remaining = rows
        .iter()
        .filter(|r| want_ids.iter().any(|w| w == &id_str(r)))
        .count();
    let keep_rows: Vec<String> = keep
        .iter()
        .map(|id| match rows.iter().find(|x| matches!(id_of(x), JsVal::String(ref s) if s == id)) {
            Some(r) => format!(
                "{}｜{}｜{}｜{}",
                id,
                str_field(r, "trading_mode"),
                str_field(r, "status"),
                str_field(r, "experiment_name")
            ),
            None => format!("{}｜★不在库", id),
        })
        .collect();
    let keep_missing: Vec<String> = keep
        .iter()
        .filter(|id| !rows.iter().any(|x| matches!(id_of(x), JsVal::String(ref s) if s == *id)))
        .cloned()
        .collect();
    let exp_obj = JsVal::object_from(vec![
        (
            "total".to_string(),
            JsVal::Number(total_count.unwrap_or(0) as f64),
        ),
        ("returned".to_string(), JsVal::Number(rows.len() as f64)),
        (
            "deletedSetRemaining".to_string(),
            JsVal::Number(deleted_set_remaining as f64),
        ),
        (
            "keep".to_string(),
            JsVal::array(keep_rows.iter().map(|s| JsVal::str(s.clone())).collect()),
        ),
        (
            "keepMissing".to_string(),
            JsVal::array(keep_missing.iter().map(|s| JsVal::str(s.clone())).collect()),
        ),
    ]);
    out_entries.push(("experiments".to_string(), exp_obj));
    let mut child_entries: Vec<(String, JsVal)> = Vec::new();
    for table in READBACK_TABLES {
        let mut sum: u64 = 0;
        let mut err_msg: Option<String> = None;
        for (i, c) in chunks.iter().enumerate() {
            let label = format!("{} readback #{}", table, i);
            match ctx.db_call(&label, |gw| gw.count_in_by_experiment(table, c)) {
                Ok(n) => sum = sum.wrapping_add(n),
                Err(e) => {
                    err_msg = Some(utf16_slice(&e, 0, 200));
                    break;
                }
            }
        }
        let v = match err_msg {
            Some(e) => JsVal::object_from(vec![("error".to_string(), JsVal::str(e))]),
            None => JsVal::object_from(vec![("rows".to_string(), JsVal::Number(sum as f64))]),
        };
        child_entries.push((table.to_string(), v));
    }
    let children_obj = JsVal::object_from(child_entries.clone());
    out_entries.push(("children".to_string(), children_obj));
    let mut by_mode_entries: Vec<(String, JsVal)> = Vec::new();
    for r in &rows {
        let k = format!(
            "{}/{}",
            str_field(r, "trading_mode"),
            str_field(r, "status")
        );
        let cur = by_mode_entries
            .iter()
            .find(|(key, _)| key == &k)
            .map(|(_, v)| v.js_to_number())
            .unwrap_or(0.0);
        let new_v = JsVal::Number(cur + 1.0);
        if let Some(pos) = by_mode_entries.iter().position(|(key, _)| key == &k) {
            by_mode_entries[pos].1 = new_v;
        } else {
            by_mode_entries.push((k, new_v));
        }
    }
    let by_mode_obj = JsVal::object_from(by_mode_entries.clone());
    out_entries.push(("byMode".to_string(), by_mode_obj));
    let mut dangling: Vec<String> = Vec::new();
    for r in &rows {
        let cfg_v = prop(r, "config");
        let cfg_use = if cfg_v.js_truthy() {
            cfg_v
        } else {
            JsVal::object()
        };
        let s = compact_stringify(&cfg_use);
        let hits: Vec<String> = want_ids
            .iter()
            .filter(|i| s.contains(i.as_str()))
            .cloned()
            .collect();
        if !hits.is_empty() {
            dangling.push(format!(
                "{} {} → {}",
                id_str(r),
                str_field(r, "experiment_name"),
                hits.join(",")
            ));
        }
    }
    out_entries.push((
        "danglingRefs".to_string(),
        JsVal::array(dangling.iter().map(|s| JsVal::str(s.clone())).collect()),
    ));
    let mut sorted_rows = rows.clone();
    sorted_rows.sort_by(|a, b| {
        js_str_cmp(
            &str_field(a, "experiment_name"),
            &str_field(b, "experiment_name"),
        )
    });
    let all_lines: Vec<JsVal> = sorted_rows
        .iter()
        .map(|r| {
            JsVal::str(format!(
                "{}｜{}｜{}｜{}",
                id_str(r),
                str_field(r, "trading_mode"),
                str_field(r, "status"),
                str_field(r, "experiment_name")
            ))
        })
        .collect();
    out_entries.push(("all".to_string(), JsVal::array(all_lines)));
    let out = JsVal::object_from(out_entries);
    file_write(
        &ctx.archive_dir.join("readback.json"),
        &pretty_stringify_indent(&out, 1),
    )?;
    let mut child_bad: Vec<String> = Vec::new();
    for (table, v) in &child_entries {
        let err_v = prop(v, "error");
        let rows_v = prop(v, "rows");
        let bad_entry = err_v.js_truthy()
            || matches!(rows_v, JsVal::Number(n) if n != 0.0)
            || matches!(rows_v, JsVal::Undefined);
        if bad_entry {
            child_bad.push(table.clone());
        }
    }
    let bad = deleted_set_remaining != 0 || !child_bad.is_empty() || !dangling.is_empty();
    let log_obj = JsVal::object_from(vec![
        ("experiments".to_string(), prop(&out, "experiments")),
        ("children".to_string(), prop(&out, "children")),
        ("byMode".to_string(), prop(&out, "byMode")),
        ("danglingRefs".to_string(), prop(&out, "danglingRefs")),
    ]);
    ctx.log(&pretty_stringify_indent(&log_obj, 1));
    if bad {
        let line = format!(
            "READBACK_FAIL 残留={} 子表={} 悬空={} keepMissing={}",
            deleted_set_remaining,
            if child_bad.is_empty() {
                "0".to_string()
            } else {
                child_bad.join(",")
            },
            dangling.len(),
            keep_missing.len()
        );
        ctx.log(&line);
    } else {
        ctx.log(&format!(
            "READBACK_OK 删除集剩余 0｜11 张子表残留全 0｜悬空引用 0｜保留 {} 行在位",
            keep.len()
        ));
    }
    Ok(bad)
}

// ───────────────────────────── CLI entry ─────────────────────────────

pub fn run_cli_subcommand(args: &[String]) -> i32 {
    let root = std::env::var("RJ_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let clock: Rc<dyn Clock> = Rc::new(SystemClock);
    let store = crate::prod_gateways::ProdStore::from_env();
    let mut env = ExpCleanupEnv::with_gateway(
        root,
        clock,
        Box::new(crate::prod_gateways::ProdExpCleanupGateway::new(store)),
    );
    env.proc_probe = Box::new(RealProcProbe::new());
    env.derived = Box::new(RealDerivedRunner::new());
    env.tar = Box::new(RealTarRunner);
    env.sleep_enabled = true;
    let seed = env.clock.now_ms().max(0.0) as u64;
    let mut state = seed;
    env.jitter = Box::new(move || {
        state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (state >> 33) % 200
    });
    let code = run_exp_cleanup(args, &mut env);
    for l in env.logs.iter() {
        println!("{}", l);
    }
    for e in env.stderr.iter() {
        eprintln!("{}", e);
    }
    code
}
