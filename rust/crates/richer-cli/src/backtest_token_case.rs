//! `backtest-token-case` (M3-T11, `scripts/backtest-token-case.cjs`, baseline
//! 093732b3): single-token gate-chain backtest tool.
//!
//! Three modes:
//! - `create` (default, dry-run unless `--commit`): clone base config →
//!   `backtest.{startTime,endTime,tokenAddresses:[token]}` + whole-pack swap
//!   (`cfg.strategyId`), anti-cheat `signalGateReal`/`strategyId`/pack modules,
//!   `buySignalMaxPerToken` raise to ≥ buy leg count.
//! - `--run <expId> [--timeout-min 40]`: terminal-status guard (prevent signal
//!   doubling), detached spawn, 15s status polling.
//! - `--report <expId> [--token] [--baseline]`: BUY signals × cheat/BP gates ×
//!   trades summary (old PnL convention: only `success === false` skipped).
//!
//! All DB/OS interactions go through injected traits (`BtcGateway`,
//! `EngineSpawner`, `sleep_ms`); the binary defaults fail-loud.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use richer_analysis::jsutil::{js_gte, prop, spread_js_obj, to_fixed_str};
use richer_analysis::jstime::{date_ms_of, to_iso_string};
use richer_core::Clock;
use richer_core::SystemClock;
use richer_strategy::JsVal;

use crate::tools_json::compact_stringify;

pub const TERMINAL_STATUS: [&str; 4] = ["completed", "failed", "stopped", "error"];

pub trait BtcGateway {
    /// `experiments` select id,experiment_name,config eq id limit 1.
    fn experiment_row(&mut self, id: &str) -> Result<Option<JsVal>, String>;
    /// `experiments` select experiment_name eq id limit 1 (report nameOf; errors ignored by caller).
    fn experiment_name(&mut self, id: &str) -> Result<Option<JsVal>, String>;
    /// `wss_events` select block_time eq kind token_create eq token_address order asc limit 1.
    fn token_create_earliest(&mut self, token: &str) -> Result<Option<JsVal>, String>;
    /// `strategy_library` select id,name,version,definition,updated_at eq id|name limit 1.
    fn strategy_library_get(
        &mut self,
        key: &str,
        by_id: bool,
    ) -> Result<Option<JsVal>, String>;
    /// `experiments` select status eq id limit 1. `Ok(Undefined)` = no row.
    fn experiment_status(&mut self, id: &str) -> Result<JsVal, String>;
    /// `ExperimentFactory.createFromConfig(cfg, 'backtest')` → container `{id}`.
    fn create_experiment(&mut self, cfg: &JsVal) -> Result<JsVal, String>;
    /// report: `strategy_signals` select created_at,metadata,reason,token_address
    /// eq experiment_id + signal_type='BUY' [eq token] order created_at asc limit 500.
    fn report_signals(
        &mut self,
        exp_id: &str,
        token: Option<&str>,
    ) -> Result<Vec<JsVal>, String>;
    /// report: `trades` select token_address,trade_direction,input_currency,
    /// input_amount,output_currency,output_amount,success,sold_cards
    /// eq experiment_id [eq token] limit 2000.
    fn report_trades(
        &mut self,
        exp_id: &str,
        token: Option<&str>,
    ) -> Result<Vec<JsVal>, String>;
}

pub struct UnavailableBtcGateway;
impl BtcGateway for UnavailableBtcGateway {
    fn experiment_row(&mut self, _i: &str) -> Result<Option<JsVal>, String> {
        Err("backtest-token-case: 真实 DB 网关未接线（需宿主注入 BtcGateway）".to_string())
    }
    fn experiment_name(&mut self, _i: &str) -> Result<Option<JsVal>, String> {
        Err("backtest-token-case: 真实 DB 网关未接线".to_string())
    }
    fn token_create_earliest(&mut self, _t: &str) -> Result<Option<JsVal>, String> {
        Err("backtest-token-case: 真实 DB 网关未接线".to_string())
    }
    fn strategy_library_get(
        &mut self,
        _k: &str,
        _b: bool,
    ) -> Result<Option<JsVal>, String> {
        Err("backtest-token-case: 真实 DB 网关未接线".to_string())
    }
    fn experiment_status(&mut self, _i: &str) -> Result<JsVal, String> {
        Err("backtest-token-case: 真实 DB 网关未接线".to_string())
    }
    fn create_experiment(&mut self, _c: &JsVal) -> Result<JsVal, String> {
        Err("backtest-token-case: 真实 DB 网关未接线".to_string())
    }
    fn report_signals(
        &mut self,
        _e: &str,
        _t: Option<&str>,
    ) -> Result<Vec<JsVal>, String> {
        Err("backtest-token-case: 真实 DB 网关未接线".to_string())
    }
    fn report_trades(
        &mut self,
        _e: &str,
        _t: Option<&str>,
    ) -> Result<Vec<JsVal>, String> {
        Err("backtest-token-case: 真实 DB 网关未接线".to_string())
    }
}

pub trait EngineSpawner {
    /// Spawn `node src/run-engine.js <run_id>` detached in `cwd`, write pid stub
    /// to `log_file`, return pid.
    fn spawn(
        &mut self,
        run_id: &str,
        cwd: &Path,
        log_file: &Path,
        now_iso: &str,
    ) -> Result<u32, String>;
}

pub struct RealEngineSpawner;
impl EngineSpawner for RealEngineSpawner {
    fn spawn(
        &mut self,
        run_id: &str,
        cwd: &Path,
        log_file: &Path,
        now_iso: &str,
    ) -> Result<u32, String> {
        let child = std::process::Command::new("node")
            .arg("src/run-engine.js")
            .arg(run_id)
            .current_dir(cwd)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let pid = child.id();
        let mut out = OpenOptions::new()
            .create(true)
            .append(true)
            .open(log_file)
            .map_err(|e| e.to_string())?;
        let line = format!("# spawn pid={} at {}\n", pid, now_iso);
        out.write_all(line.as_bytes()).map_err(|e| e.to_string())?;
        Ok(pid)
    }
}

pub struct FakeSpawner {
    pub pid: u32,
    pub fail: Option<String>,
    pub calls: Vec<(String, String)>,
}
impl EngineSpawner for FakeSpawner {
    fn spawn(
        &mut self,
        run_id: &str,
        _cwd: &Path,
        _log_file: &Path,
        _now_iso: &str,
    ) -> Result<u32, String> {
        self.calls.push((run_id.to_string(), String::new()));
        if let Some(e) = &self.fail {
            return Err(e.clone());
        }
        Ok(self.pid)
    }
}

pub struct BtcEnv {
    pub root: PathBuf,
    pub clock: Rc<dyn Clock>,
    pub gateway: Box<dyn BtcGateway>,
    pub spawner: Box<dyn EngineSpawner>,
    pub sleep_ms: Box<dyn FnMut(f64)>,
    pub logs: Vec<String>,
    pub stderr: Vec<String>,
}

impl BtcEnv {
    pub fn with_gateway(root: PathBuf, clock: Rc<dyn Clock>, gateway: Box<dyn BtcGateway>) -> Self {
        BtcEnv {
            root,
            clock,
            gateway,
            spawner: Box::new(RealEngineSpawner),
            sleep_ms: Box::new(|ms| {
                std::thread::sleep(std::time::Duration::from_millis(ms.max(0.0) as u64))
            }),
            logs: Vec::new(),
            stderr: Vec::new(),
        }
    }
}

// ───────────────────────────── helpers ─────────────────────────────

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

fn js_num_str(x: f64) -> String {
    richer_core::jsnum::number_to_string(x)
}

fn arg_val(argv: &[String], k: &str) -> Option<String> {
    let i = argv.iter().position(|a| a == k)?;
    argv.get(i + 1).cloned()
}

fn arg_int(argv: &[String], k: &str, d: f64) -> f64 {
    match arg_val(argv, k) {
        Some(v) => JsVal::str(v).js_to_number(),
        None => d,
    }
}

fn truthy_opt(v: &Option<String>) -> bool {
    matches!(v, Some(s) if !s.is_empty())
}

fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 36 {
        return false;
    }
    for (i, c) in b.iter().enumerate() {
        let ok = match i {
            8 | 13 | 18 | 23 => *c == b'-',
            _ => c.is_ascii_hexdigit(),
        };
        if !ok {
            return false;
        }
    }
    true
}

fn json_clone(v: &JsVal) -> JsVal {
    match v {
        JsVal::Undefined => JsVal::Undefined,
        JsVal::Null => JsVal::Null,
        JsVal::Bool(b) => JsVal::Bool(*b),
        JsVal::Number(n) => {
            if n.is_finite() {
                JsVal::Number(*n)
            } else {
                JsVal::Null
            }
        }
        JsVal::String(s) => JsVal::String(s.clone()),
        JsVal::Array(items) => JsVal::array(items.iter().map(|x| match x {
            JsVal::Undefined => JsVal::Null,
            other => json_clone(other),
        }).collect()),
        JsVal::Object(entries) => JsVal::object_from(
            entries
                .iter()
                .filter(|(_, val)| !matches!(val, JsVal::Undefined))
                .map(|(k, val)| (k.clone(), json_clone(val)))
                .collect(),
        ),
    }
}

fn nullish(v: &JsVal, fallback: JsVal) -> JsVal {
    match v {
        JsVal::Null | JsVal::Undefined => fallback,
        other => other.clone(),
    }
}

fn delete_key(v: &mut JsVal, key: &str) {
    if let JsVal::Object(arc) = v {
        let entries = std::sync::Arc::make_mut(arc);
        entries.retain(|(k, _)| k != key);
    }
}

fn set_key(v: &mut JsVal, key: &str, val: JsVal) {
    if let JsVal::Object(arc) = v {
        let entries = std::sync::Arc::make_mut(arc);
        if let Some(pos) = entries.iter().position(|(k, _)| k == key) {
            entries[pos].1 = val;
        } else {
            entries.push((key.to_string(), val));
        }
    }
}

// ───────────────────────────── create ─────────────────────────────

pub struct CaseAssembly {
    pub cfg: JsVal,
    pub name: String,
    pub buy_leg_count: usize,
    pub sell_leg_count: usize,
    pub module_keys: Vec<String>,
    pub module_entries: String,
    pub buy_signal_max_per_token: JsVal,
    pub signal_gate_real: JsVal,
    pub cheat_check_on: bool,
    pub buy_point_check_on: bool,
}

/// Pure cfg assembly (after anchor/window/pack validation).
pub fn assemble_case_config(
    base_cfg: &JsVal,
    src: &str,
    exp_name: &str,
    token: &str,
    lib: &JsVal,
    start_iso: &str,
    end_iso: &str,
    name_opt: Option<&str>,
) -> Result<CaseAssembly, String> {
    let cfg = json_clone(base_cfg);
    if matches!(
        prop(&prop(&cfg, "backtest"), "signalGateReal"),
        JsVal::Bool(true)
    ) == false
    {
        return Err(
            "基底 backtest.signalGateReal !== true——不是门链回测形状，拒绝克隆".to_string(),
        );
    }
    let sid = prop(&cfg, "strategyId");
    if !sid.js_truthy() {
        return Err("基底无 config.strategyId（T202 前旧形状）——请先用 clone-experiment.cjs --pack 转换基底再作 case 源".to_string());
    }
    let def_v = prop(lib, "definition");
    let def = if def_v.js_truthy() {
        def_v
    } else {
        JsVal::object()
    };
    let buy_legs = match prop(&def, "buyLegs") {
        JsVal::Array(a) => (*a).clone(),
        _ => Vec::new(),
    };
    let sell_legs = match prop(&def, "sellLegs") {
        JsVal::Array(a) => (*a).clone(),
        _ => Vec::new(),
    };
    if buy_legs.is_empty() || sell_legs.is_empty() {
        return Err("策略包 definition 腿不全（买/卖均须非空）".to_string());
    }
    let modules = prop(&def, "modules");
    let cheat_v = prop(&modules, "cheatCheck");
    let bp_v = prop(&modules, "buyPointCheck");
    if !(modules.js_truthy() && cheat_v.js_truthy() && bp_v.js_truthy()) {
        return Err(
            "策略包 modules 缺 cheatCheck/buyPointCheck——单票门链回测要求门链在包内启用"
                .to_string(),
        );
    }
    let mut module_keys: Vec<String> = Vec::new();
    let mut module_entries: Vec<String> = Vec::new();
    if let JsVal::Object(entries) = &modules {
        for (k, v) in entries.iter() {
            module_keys.push(k.clone());
            module_entries.push(format!("{}:{}", k, v.js_to_string()));
        }
    }
    let mut cfg = cfg;
    // cfg.backtest = { ...cfg.backtest, startTime, endTime, tokenAddresses: [TOKEN] }
    let mut bt_entries: Vec<(String, JsVal)> = Vec::new();
    spread_js_obj(&mut bt_entries, &prop(&cfg, "backtest"));
    let set_bt = |entries: &mut Vec<(String, JsVal)>, k: &str, v: JsVal| {
        if let Some(pos) = entries.iter().position(|(key, _)| key == k) {
            entries[pos].1 = v;
        } else {
            entries.push((k.to_string(), v));
        }
    };
    set_bt(&mut bt_entries, "startTime", JsVal::str(start_iso));
    set_bt(&mut bt_entries, "endTime", JsVal::str(end_iso));
    set_bt(
        &mut bt_entries,
        "tokenAddresses",
        JsVal::array(vec![JsVal::str(token)]),
    );
    let backtest_obj = JsVal::object_from(bt_entries);
    set_key(&mut cfg, "backtest", backtest_obj);
    set_key(&mut cfg, "strategyId", prop(lib, "id"));
    delete_key(&mut cfg, "strategyResolved");
    let sc = prop(&cfg, "strategiesConfig");
    if sc.js_truthy() {
        let mut sc_obj = sc;
        delete_key(&mut sc_obj, "buyStrategies");
        delete_key(&mut sc_obj, "sellStrategies");
        delete_key(&mut sc_obj, "libraryRefs");
        set_key(&mut cfg, "strategiesConfig", sc_obj);
    }
    let mut fm_entries: Vec<(String, JsVal)> = Vec::new();
    spread_js_obj(&mut fm_entries, &prop(&cfg, "fourmemeWs"));
    let mut fm = JsVal::object_from(fm_entries);
    let cur_v = prop(&fm, "buySignalMaxPerToken");
    let cur = if cur_v.js_truthy() {
        cur_v.js_to_number()
    } else {
        0.0
    };
    if cur < buy_legs.len() as f64 {
        set_key(&mut fm, "buySignalMaxPerToken", JsVal::Number(buy_legs.len() as f64));
    }
    let buy_signal_max = prop(&fm, "buySignalMaxPerToken");
    set_key(&mut cfg, "fourmemeWs", fm);
    let lib_name = prop(lib, "name").js_to_string();
    let lib_version = prop(lib, "version").js_to_string();
    let token_slice = utf16_slice(token, 0, 8);
    let name = match name_opt {
        Some(x) if !x.is_empty() => x.to_string(),
        _ => format!("bt-case-{}-{}-v{}门链", token_slice, lib_name, lib_version),
    };
    let modules_join = module_keys.join("+");
    let desc = format!(
        "单 case 门链回测（backtest-token-case.cjs）：基底 {} {}；token {}；策略包={} v{}（买{}/卖{} 腿，modules={}）；窗口 {} → {}",
        utf16_slice(src, 0, 8),
        exp_name,
        token,
        lib_name,
        lib_version,
        buy_legs.len(),
        sell_legs.len(),
        modules_join,
        start_iso,
        end_iso
    );
    set_key(&mut cfg, "name", JsVal::str(name.clone()));
    set_key(&mut cfg, "description", JsVal::str(desc));
    let sgr = prop(&prop(&cfg, "backtest"), "signalGateReal");
    Ok(CaseAssembly {
        cfg,
        name,
        buy_leg_count: buy_legs.len(),
        sell_leg_count: sell_legs.len(),
        module_keys,
        module_entries: module_entries.join(" "),
        buy_signal_max_per_token: buy_signal_max,
        signal_gate_real: sgr,
        cheat_check_on: cheat_v.js_truthy(),
        buy_point_check_on: bp_v.js_truthy(),
    })
}

fn usage(env: &mut BtcEnv) -> i32 {
    env.stderr
        .push("用法见文件头注释。示例：".to_string());
    env.stderr.push(
        "  node scripts/backtest-token-case.cjs --src <基底> --token 0x... [--commit]".to_string(),
    );
    env.stderr
        .push("  node scripts/backtest-token-case.cjs --run <expId>".to_string());
    env.stderr.push(
        "  node scripts/backtest-token-case.cjs --report <expId> [--token 0x...] [--baseline <基底>]"
            .to_string(),
    );
    1
}

struct CreateArgs {
    src: Option<String>,
    token: String,
    pack: String,
    pre_min: f64,
    post_min: f64,
    start: Option<String>,
    end: Option<String>,
    name: Option<String>,
    commit: bool,
}

fn parse_create(argv: &[String]) -> CreateArgs {
    let src = arg_val(argv, "--src");
    let token = arg_val(argv, "--token")
        .unwrap_or_default()
        .to_lowercase();
    let pack = match arg_val(argv, "--pack") {
        Some(p) if !p.is_empty() => p,
        _ => "trading-standard-v1".to_string(),
    };
    CreateArgs {
        src,
        token,
        pack,
        pre_min: arg_int(argv, "--pre-min", 15.0),
        post_min: arg_int(argv, "--post-min", 30.0),
        start: arg_val(argv, "--start"),
        end: arg_val(argv, "--end"),
        name: arg_val(argv, "--name"),
        commit: argv.iter().any(|a| a == "--commit"),
    }
}

fn create(env: &mut BtcEnv, argv: &[String]) -> Result<i32, String> {
    let a = parse_create(argv);
    if !truthy_opt(&a.src) || a.token.is_empty() {
        return Ok(usage(env));
    }
    let src = a.src.clone().unwrap_or_default();
    let exp_row = env
        .gateway
        .experiment_row(&src)?
        .ok_or_else(|| format!("基底实验不存在: {}", src))?;
    let exp_name = prop(&exp_row, "experiment_name").js_to_string();
    let raw_cfg = prop(&exp_row, "config");
    let base_cfg = json_clone(&raw_cfg);
    // pre-validation order mirrors JS: config clone → signalGateReal → strategyId
    if !matches!(prop(&prop(&base_cfg, "backtest"), "signalGateReal"), JsVal::Bool(true)) {
        return Err(
            "基底 backtest.signalGateReal !== true——不是门链回测形状，拒绝克隆".to_string(),
        );
    }
    if !prop(&base_cfg, "strategyId").js_truthy() {
        return Err("基底无 config.strategyId（T202 前旧形状）——请先用 clone-experiment.cjs --pack 转换基底再作 case 源".to_string());
    }
    let ev = env
        .gateway
        .token_create_earliest(&a.token)?
        .ok_or_else(|| format!("wss_events 无 token_create 行: {}", a.token))?;
    let block_time = prop(&ev, "block_time");
    let created_ms = date_ms_of(&block_time);
    let created_iso = to_iso_string(created_ms)?;
    let start_iso = match &a.start {
        Some(s) if !s.is_empty() => s.clone(),
        _ => to_iso_string(created_ms - a.pre_min * 60000.0)?,
    };
    let end_iso = match &a.end {
        Some(s) if !s.is_empty() => s.clone(),
        _ => to_iso_string(created_ms + a.post_min * 60000.0)?,
    };
    let by_id = is_uuid(&a.pack);
    let lib = env
        .gateway
        .strategy_library_get(&a.pack, by_id)?
        .ok_or_else(|| format!("策略包不存在: {}", a.pack))?;
    let asm = assemble_case_config(
        &base_cfg,
        &src,
        &exp_name,
        &a.token,
        &lib,
        &start_iso,
        &end_iso,
        a.name.as_deref(),
    )?;
    // dry-run printing
    env.logs.push(format!(
        "== 基底 == {} ({})",
        exp_name,
        utf16_slice(&src, 0, 8)
    ));
    env.logs
        .push(format!("== token == {} | 创建锚 {}", a.token, created_iso));
    let override_note = if truthy_opt(&a.start) || truthy_opt(&a.end) {
        " 显式覆盖"
    } else {
        ""
    };
    env.logs.push(format!(
        "== 窗口 == {} → {} （前 {}min/后 {}min{}）",
        start_iso,
        end_iso,
        js_num_str(a.pre_min),
        js_num_str(a.post_min),
        override_note
    ));
    env.logs.push(format!(
        "== token 集限定 == backtest.tokenAddresses = [{}]（源实验 token 表裁剪到单票）",
        a.token
    ));
    env.logs.push(format!(
        "== 策略包 == {} v{}（买{}/卖{} 腿，modules={}）",
        prop(&lib, "name").js_to_string(),
        prop(&lib, "version").js_to_string(),
        asm.buy_leg_count,
        asm.sell_leg_count,
        asm.module_entries
    ));
    let def_v = prop(&lib, "definition");
    let def = if def_v.js_truthy() { def_v } else { JsVal::object() };
    if let JsVal::Array(buy_legs) = prop(&def, "buyLegs") {
        for l in buy_legs.iter() {
            let priority = prop(l, "priority").js_to_string();
            let cond = prop(l, "condition").js_to_string();
            let cards_v = prop(l, "cards");
            let cards = if cards_v.js_truthy() {
                format!(" [cards:{}]", cards_v.js_to_string())
            } else {
                String::new()
            };
            env.logs.push(format!(
                "   p{} {}{}",
                priority,
                utf16_slice(&cond, 0, 90),
                cards
            ));
        }
    }
    let stall_v = prop(&def, "stallClose");
    let stall_disp = if stall_v.js_truthy() { stall_v } else { JsVal::Null };
    let burst_v = prop(&def, "burstCooldown");
    let burst_disp = match burst_v {
        JsVal::Null | JsVal::Undefined => JsVal::Null,
        other => other,
    };
    env.logs.push(format!(
        "== 机制 == stallClose={} | burstCooldown={}",
        compact_stringify(&stall_disp),
        compact_stringify(&burst_disp)
    ));
    env.logs.push(format!(
        "== 帽 == buySignalMaxPerToken = {} | signalGateReal = {} | 门链=策略包 modules（cheat/BP={}/{}）",
        asm.buy_signal_max_per_token.js_to_string(),
        asm.signal_gate_real.js_to_string(),
        asm.cheat_check_on,
        asm.buy_point_check_on
    ));
    env.logs.push(format!("== 新名 == {}", asm.name));
    if !a.commit {
        env.logs.push(String::new());
        env.logs
            .push("[dry-run] 未建实验；加 --commit 真建".to_string());
        return Ok(0);
    }
    let container = env.gateway.create_experiment(&asm.cfg)?;
    let new_id = prop(&container, "id");
    env.logs.push(String::new());
    env.logs.push("========================================".to_string());
    env.logs
        .push(format!("NEW_EXP_ID={}", new_id.js_to_string()));
    env.logs.push("========================================".to_string());
    env.logs.push(format!(
        "跑（182）: node scripts/backtest-token-case.cjs --run {}",
        new_id.js_to_string()
    ));
    Ok(0)
}

// ───────────────────────────── run ─────────────────────────────

fn is_terminal_status(st: &JsVal) -> bool {
    matches!(st, JsVal::String(ref s) if TERMINAL_STATUS.iter().any(|t| t == s))
}

fn run_mode(env: &mut BtcEnv, argv: &[String]) -> Result<i32, String> {
    let run_id = arg_val(argv, "--run").unwrap_or_default();
    let timeout_min = arg_int(argv, "--timeout-min", 40.0);
    let pre = env.gateway.experiment_status(&run_id)?;
    if is_terminal_status(&pre) {
        return Err(format!(
            "实验已终态（{}）——拒绝重跑（防信号行翻倍）；重跑请 --src --token --commit 另建新实验",
            pre.js_to_string()
        ));
    }
    let id8 = utf16_slice(&run_id, 0, 8);
    let log_file = env.root.join("data").join(format!("btc-{}.log", id8));
    let now_iso = to_iso_string(env.clock.now_ms())?;
    let pid = env.spawner.spawn(&run_id, &env.root, &log_file, &now_iso)?;
    env.logs.push(format!(
        "已后台启动 pid={}（日志: run-engine 实验日志 + {}）",
        pid,
        log_file.to_string_lossy()
    ));
    env.logs.push("轮询状态…".to_string());
    let deadline = env.clock.now_ms() + timeout_min * 60000.0;
    loop {
        (env.sleep_ms)(15000.0);
        let st = env.gateway.experiment_status(&run_id)?;
        let now = env.clock.now_ms();
        let iso = to_iso_string(now)?;
        let hms = utf16_slice(&iso, 11, 19);
        env.logs.push(format!(
            "  [{}] status={}",
            hms,
            st.js_to_string()
        ));
        if is_terminal_status(&st) {
            env.logs.push(String::new());
            env.logs
                .push(format!("终态 = {}", st.js_to_string()));
            env.logs.push(format!(
                "报告: node scripts/backtest-token-case.cjs --report {}",
                run_id
            ));
            return Ok(0);
        }
        if now > deadline {
            env.logs.push(String::new());
            env.logs.push(format!(
                "超时（{}min）——进程仍在跑，可自行查 status",
                js_num_str(timeout_min)
            ));
            return Ok(0);
        }
    }
}

// ───────────────────────────── report ─────────────────────────────

fn name_of(env: &mut BtcEnv, exp_id: &str) -> String {
    let fallback = utf16_slice(exp_id, 0, 8);
    match env.gateway.experiment_name(exp_id) {
        Ok(Some(row)) => {
            let v = prop(&row, "experiment_name");
            if v.js_truthy() {
                v.js_to_string()
            } else {
                fallback
            }
        }
        _ => fallback,
    }
}

pub struct PnlSummary {
    pub buy: f64,
    pub sell: f64,
    pub net: f64,
    pub n_buy: usize,
    pub n_sell: usize,
    pub tokens: usize,
}

pub fn pnl_compute(rows: &[JsVal]) -> PnlSummary {
    let mut buy = 0.0_f64;
    let mut sell = 0.0_f64;
    let mut n_b = 0usize;
    let mut n_s = 0usize;
    for r in rows {
        if matches!(prop(r, "success"), JsVal::Bool(false)) {
            continue;
        }
        let num_or_zero = |key: &str| -> f64 {
            let v = prop(r, key);
            let vv = if v.js_truthy() { v } else { JsVal::Number(0.0) };
            vv.js_to_number()
        };
        let dir = prop(r, "trade_direction");
        if matches!(dir, JsVal::String(ref s) if s == "buy") {
            let bnb_in = if matches!(prop(r, "input_currency"), JsVal::String(ref s) if s == "BNB")
            {
                num_or_zero("input_amount")
            } else if matches!(prop(r, "output_currency"), JsVal::String(ref s) if s == "BNB")
            {
                num_or_zero("output_amount")
            } else {
                0.0
            };
            buy += bnb_in;
            n_b += 1;
        } else if matches!(dir, JsVal::String(ref s) if s == "sell") {
            let bnb_out = if matches!(prop(r, "output_currency"), JsVal::String(ref s) if s == "BNB")
            {
                num_or_zero("output_amount")
            } else if matches!(prop(r, "input_currency"), JsVal::String(ref s) if s == "BNB") {
                num_or_zero("input_amount")
            } else {
                0.0
            };
            sell += bnb_out;
            n_s += 1;
        }
    }
    let mut toks: Vec<JsVal> = Vec::new();
    for r in rows {
        let t = prop(r, "token_address");
        if !toks.iter().any(|x| x.js_strict_eq(&t)) {
            toks.push(t);
        }
    }
    PnlSummary {
        buy,
        sell,
        net: sell - buy,
        n_buy: n_b,
        n_sell: n_s,
        tokens: toks.len(),
    }
}

fn pnl_line(p: &PnlSummary) -> String {
    format!(
        "  成交: 买 {} 笔 {} BNB / 卖 {} 笔 {} BNB → 净 {}{}",
        p.n_buy,
        to_fixed_str(p.buy, 4),
        p.n_sell,
        to_fixed_str(p.sell, 4),
        if p.net >= 0.0 { "+" } else { "" },
        to_fixed_str(p.net, 4)
    )
}

fn dedupe_signals(rows: &[JsVal]) -> (Vec<JsVal>, usize) {
    let mut seen: Vec<String> = Vec::new();
    let mut out: Vec<JsVal> = Vec::new();
    let mut dup = 0usize;
    for s in rows {
        let md = prop(s, "metadata");
        let sg = prop(&md, "signalGate");
        let key = format!(
            "{}|{}|{}",
            prop(s, "created_at").js_to_string(),
            prop(&sg, "legId").js_to_string(),
            prop(&sg, "triggerNo").js_to_string()
        );
        if seen.contains(&key) {
            dup += 1;
        } else {
            seen.push(key);
            out.push(s.clone());
        }
    }
    (out, dup)
}

fn fmt_signals(env: &mut BtcEnv, rows: &[JsVal], label: &str) {
    env.logs.push(String::new());
    env.logs.push(format!("──── {} ────", label));
    if rows.is_empty() {
        env.logs.push("（无 BUY 信号）".to_string());
        return;
    }
    let (out, dup) = dedupe_signals(rows);
    if dup > 0 {
        env.logs.push(format!(
            "⚠ 检测到 {} 行重复信号（同时刻同腿——疑似同实验被跑过多次），已按 (时刻,腿,triggerNo) 去重展示",
            dup
        ));
    }
    for s in &out {
        let m = prop(s, "metadata");
        let m = if m.js_truthy() { m } else { JsVal::object() };
        let sg = prop(&m, "signalGate");
        let sg = if sg.js_truthy() { sg } else { JsVal::object() };
        let cc = prop(&m, "cheatCheck");
        let cc = if cc.js_truthy() { cc } else { JsVal::object() };
        let exempt_v = prop(&cc, "exempt");
        let ex = if exempt_v.js_truthy() {
            format!(
                " exempt:{}←{}",
                prop(&exempt_v, "code").js_to_string(),
                prop(&exempt_v, "originalGrade").js_to_string()
            )
        } else {
            String::new()
        };
        let denied_v = prop(&cc, "exemptDenied");
        let dn = if denied_v.js_truthy() {
            format!(" denied:{}", denied_v.js_to_string())
        } else {
            String::new()
        };
        let mr_v = prop(&cc, "marketReset");
        let rs = if mr_v.js_truthy() {
            let inner = match &mr_v {
                JsVal::Object(_) | JsVal::Array(_) => {
                    let v = prop(&mr_v, "minVsLaunchPct");
                    nullish(&v, JsVal::str("?")).js_to_string()
                }
                _ => "y".to_string(),
            };
            format!(" reset({})", inner)
        } else {
            String::new()
        };
        let lv = prop(&cc, "levels");
        let lv = if lv.js_truthy() { lv } else { JsVal::object() };
        let mut arms: Vec<&str> = Vec::new();
        if js_gte(&prop(&lv, "slowGrindPump"), &JsVal::Number(3.0)) {
            arms.push("pump");
        }
        if js_gte(&prop(&lv, "washPair"), &JsVal::Number(3.0)) {
            arms.push("wash");
        }
        if js_gte(&prop(&lv, "holdingsBalance"), &JsVal::Number(3.0)) {
            arms.push("holdings");
        }
        let arm_s = if arms.is_empty() {
            String::new()
        } else {
            format!(" 三臂:{}", arms.join(","))
        };
        let leg_id = nullish(&prop(&sg, "legId"), JsVal::str("-")).js_to_string();
        let trig = nullish(&prop(&sg, "triggerNo"), JsVal::str("-")).js_to_string();
        let grade_raw = nullish(&prop(&cc, "grade"), prop(&cc, "status"));
        let grade = nullish(&grade_raw, JsVal::str("-")).js_to_string();
        env.logs.push(format!(
            "{} {} t{} | cheat={}{}{}{}{}",
            prop(s, "created_at").js_to_string(),
            js_pad_end(&leg_id, 9),
            trig,
            grade,
            ex,
            dn,
            rs,
            arm_s
        ));
        let bp = prop(&m, "buyPoint");
        if bp.js_truthy() {
            let as_v = prop(&bp, "assessment");
            let as_v = if as_v.js_truthy() { as_v } else { JsVal::object() };
            let bucket = nullish(&prop(&as_v, "bucket"), prop(&bp, "status"));
            let bucket = nullish(&bucket, JsVal::str("-"));
            let rule = nullish(&prop(&as_v, "rule"), JsVal::str("-"));
            let prob = nullish(&prop(&as_v, "prob"), JsVal::str("-"));
            env.logs.push(format!(
                "    bp={} rule={} prob={}",
                bucket.js_to_string(),
                rule.js_to_string(),
                prob.js_to_string()
            ));
        }
        let exec_st = nullish(&prop(&m, "execution_status"), JsVal::str("-")).js_to_string();
        let reason_v = prop(&m, "execution_reason");
        let reason_part = if reason_v.js_truthy() {
            format!("| {}", utf16_slice(&reason_v.js_to_string(), 0, 80))
        } else {
            String::new()
        };
        env.logs
            .push(format!("    exec={} {}", exec_st, reason_part));
    }
}

fn report(env: &mut BtcEnv, argv: &[String]) -> Result<i32, String> {
    let token_v = arg_val(argv, "--token").unwrap_or_default().to_lowercase();
    let tok: Option<String> = if token_v.is_empty() { None } else { Some(token_v) };
    let report_id = arg_val(argv, "--report").unwrap_or_default();
    let baseline_id = arg_val(argv, "--baseline");
    let tok_ref = tok.as_deref();
    if let Some(bl) = baseline_id.clone().filter(|x| !x.is_empty()) {
        let rows = env.gateway.report_signals(&bl, tok_ref)?;
        let nm = name_of(env, &bl);
        let tok_disp = match &tok {
            Some(t) => format!(" token={}", utf16_slice(t, 0, 10)),
            None => String::new(),
        };
        let label = format!("基底 {}（{}）{}", nm, utf16_slice(&bl, 0, 8), tok_disp);
        fmt_signals(env, &rows, &label);
        let trades = env.gateway.report_trades(&bl, tok_ref)?;
        let p = pnl_compute(&trades);
        env.logs.push(pnl_line(&p));
    }
    let rows = env.gateway.report_signals(&report_id, tok_ref)?;
    let nm = name_of(env, &report_id);
    let tok_disp = match &tok {
        Some(t) => format!(" token={}", utf16_slice(t, 0, 10)),
        None => "（全部 token）".to_string(),
    };
    let label = format!("本次 {}（{}）{}", nm, utf16_slice(&report_id, 0, 8), tok_disp);
    fmt_signals(env, &rows, &label);
    let trades = env.gateway.report_trades(&report_id, tok_ref)?;
    let p = pnl_compute(&trades);
    env.logs.push(pnl_line(&p));
    Ok(0)
}

// ───────────────────────────── entry ─────────────────────────────

pub fn run_backtest_token_case(argv: &[String], env: &mut BtcEnv) -> i32 {
    match dispatch(argv, env) {
        Ok(code) => code,
        Err(msg) => {
            env.stderr.push(format!("FATAL {}", msg));
            1
        }
    }
}

fn dispatch(argv: &[String], env: &mut BtcEnv) -> Result<i32, String> {
    if truthy_opt(&arg_val(argv, "--run")) {
        return run_mode(env, argv);
    }
    if truthy_opt(&arg_val(argv, "--report")) {
        return report(env, argv);
    }
    create(env, argv)
}

pub fn run_cli_subcommand(args: &[String]) -> i32 {
    let root = std::env::var("RJ_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let clock: Rc<dyn Clock> = Rc::new(SystemClock);
    let store = crate::prod_gateways::ProdStore::from_env();
    let mut env =
        BtcEnv::with_gateway(root, clock, Box::new(crate::prod_gateways::ProdBtcGateway::new(store)));
    let code = run_backtest_token_case(args, &mut env);
    for l in env.logs.iter() {
        println!("{}", l);
    }
    for e in env.stderr.iter() {
        eprintln!("{}", e);
    }
    code
}
