//! `backfill-token-creates` CLI contract (spec §10.6).

use serde_json::{json, Map, Value};

use crate::config::{
    EnvConfig, Platform, FM_DEFAULT_TOKEN_MANAGER_V2,
    FL_DEFAULT_PORTAL,
};
use crate::event_decode::{parse_fl_token_created_info, parse_fm_token_create_info};
use crate::sinks::{Callbacks, ChainRpc, Clock, DbClient, Logger, RawLog, SelectQuery, Sleeper};
use crate::token_create_backfill::{
    backfill_missed_token_creates_with, BackfillConfig, BackfillOpts,
};
use crate::topic0::{FL_TOKEN_CREATED_TOPIC0, FM_TOKEN_CREATE_TOPIC0};
use crate::types::{iso_from_ms, js_number_of, js_string_of, parse_int_hex, truthy};

#[derive(Debug, Clone, PartialEq)]
pub struct CliArgs {
    pub from_block: u64,
    pub to_block: u64,
    pub platforms: Vec<Platform>,
    pub dry: bool,
}

pub fn parse_args(args: &[String]) -> Result<CliArgs, String> {
    // Mirror scripts/backfill-token-creates.cjs:
    //   const argVal = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
    //   const DRY = args.includes('--dry');
    //   const PLATFORMS = (argVal('--platforms') || 'fourmeme,flap').split(',').map(s=>s.trim()).filter(Boolean);
    let arg_val = |k: &str| -> Option<String> {
        args.iter()
            .position(|a| a == k)
            .and_then(|i| args.get(i + 1).cloned())
    };
    let from = arg_val("--from-block");
    let to = arg_val("--to-block");
    let dry = args.iter().any(|a| a == "--dry");
    if from.is_none() || to.is_none() {
        return Err(
            "用法: node scripts/backfill-token-creates.cjs --from-block <n> --to-block <n> [--platforms fourmeme,flap] [--dry]"
                .to_string(),
        );
    }
    let from_s = from.unwrap_or_default();
    let to_s = to.unwrap_or_default();
    // JS: const FROM_BLOCK = Number(FROM); const TO_BLOCK = Number(TO);
    //     if (!Number.isInteger(FROM_BLOCK) || !Number.isInteger(TO_BLOCK) || FROM_BLOCK < 0 || FROM_BLOCK > TO_BLOCK)
    let from_num = richer_core::jsnum::string_to_number(&from_s);
    let to_num = richer_core::jsnum::string_to_number(&to_s);
    let valid = |x: f64| x.is_finite() && x.fract() == 0.0 && x >= 0.0 && x <= u64::MAX as f64;
    if !valid(from_num) || !valid(to_num) || from_num > to_num {
        return Err(format!(
            "FATAL --from-block/--to-block 非法: {} ~ {}",
            from_s, to_s
        ));
    }
    let plat_str = arg_val("--platforms")
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "fourmeme,flap".to_string());
    let mut platforms: Vec<Platform> = Vec::new();
    for part in plat_str.split(',') {
        let p = part.trim();
        if p.is_empty() {
            continue;
        }
        match p {
            "fourmeme" => platforms.push(Platform::Fourmeme),
            "flap" => platforms.push(Platform::Flap),
            other => {
                return Err(format!(
                    "FATAL 未知平台: {}（仅支持 fourmeme/flap）",
                    other
                ))
            }
        }
    }
    Ok(CliArgs {
        from_block: from_num as u64,
        to_block: to_num as u64,
        platforms,
        dry,
    })
}

#[derive(Debug, Clone)]
pub struct CliOutcome {
    pub head: u64,
    pub rows: Vec<Value>,
    pub summaries: Vec<Value>,
    pub wrote: usize,
    pub readback: usize,
    pub dry: bool,
}

struct CollectCallbacks {
    rows: Vec<Value>,
    platform: Platform,
}

impl Callbacks for CollectCallbacks {
    fn has_on_backfill_token_create(&self) -> bool {
        true
    }
    fn on_backfill_token_create(&mut self, info: &Value) {
        let token_address = if truthy(info.get("token")) {
            info.get("token").cloned().unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        let block_time = if truthy(info.get("blockTimeMs")) {
            Value::String(iso_from_ms(js_number_of(info.get("blockTimeMs"))))
        } else {
            Value::Null
        };
        let mut m = Map::new();
        m.insert("kind".into(), Value::String("token_create".into()));
        m.insert(
            "platform".into(),
            Value::String(self.platform.as_str().into()),
        );
        m.insert("token_address".into(), token_address);
        m.insert("block_time".into(), block_time);
        m.insert("payload".into(), info.clone());
        self.rows.push(Value::Object(m));
    }
}

fn fixed_config() -> BackfillConfig {
    BackfillConfig {
        enabled: true,
        max_blocks: 20000.0,
        overlap_blocks: 0.0,
        chunk_blocks: 5000.0,
        rpc_url: None,
    }
}

/// CLI console sink (JS `console.log/error` equivalent).
pub trait CliConsole {
    fn log_line(&mut self, line: &str);
    fn error_line(&mut self, line: &str);
}

#[derive(Debug, Default, Clone)]
pub struct BufferCliConsole {
    pub stdout: Vec<String>,
    pub stderr: Vec<String>,
}

impl CliConsole for BufferCliConsole {
    fn log_line(&mut self, line: &str) {
        self.stdout.push(line.to_string());
    }
    fn error_line(&mut self, line: &str) {
        self.stderr.push(line.to_string());
    }
}

struct SharedConsole {
    inner: std::rc::Rc<std::cell::RefCell<BufferCliConsole>>,
}
impl CliConsole for SharedConsole {
    fn log_line(&mut self, line: &str) {
        self.inner.borrow_mut().log_line(line);
    }
    fn error_line(&mut self, line: &str) {
        self.inner.borrow_mut().error_line(line);
    }
}
struct CliConsoleLogger {
    inner: std::rc::Rc<std::cell::RefCell<BufferCliConsole>>,
}
impl Logger for CliConsoleLogger {
    fn info(&self, msg: &str) {
        self.inner
            .borrow_mut()
            .log_line(&format!("[INFO] backfill-token-creates {}", msg));
    }
    fn warn(&self, msg: &str) {
        self.inner
            .borrow_mut()
            .error_line(&format!("[WARN] backfill-token-creates {}", msg));
    }
    fn error(&self, msg: &str) {
        self.inner
            .borrow_mut()
            .error_line(&format!("[ERROR] backfill-token-creates {}", msg));
    }
    fn debug(&self, _msg: &str) {}
}

#[derive(Debug, Clone)]
pub struct CliCapture {
    pub exit_code: i32,
    pub stdout_lines: Vec<String>,
    pub stderr_lines: Vec<String>,
    pub outcome: Option<CliOutcome>,
    pub error: Option<String>,
}

/// Format JS CLI fatal error stack contract (used by both binary and fixture capture).
pub fn format_cli_fatal(msg: &str, platform: &str) -> String {
    if msg.starts_with("wss_events 写入失败:") {
        return format!(
            "FATAL Error: {}\n    at main (<ROOT>/scripts/backfill-token-creates.cjs:122:26)",
            msg
        );
    }
    if msg.starts_with("查询已有 token_create 失败:") {
        let line = if platform == "flap" { 90 } else { 71 };
        return format!(
            "FATAL Error: {}\n    at backfillMissedTokenCreates (<ROOT>/src/collectors/token-create-backfill.js:258:26)\n    at async main (<ROOT>/scripts/backfill-token-creates.cjs:{}:21)",
            msg, line
        );
    }
    if msg.starts_with("回读失败:") {
        return format!(
            "FATAL Error: {}\n    at main (<ROOT>/scripts/backfill-token-creates.cjs:130:26)",
            msg
        );
    }
    format!("FATAL Error: {}", msg)
}

fn execute_backfill_cli(
    args: &CliArgs,
    rpc: &mut dyn ChainRpc,
    db: &mut dyn DbClient,
    _env: &EnvConfig,
    logger: &dyn Logger,
    console: &mut dyn CliConsole,
    sleeper: &dyn Sleeper,
    clock: &dyn Clock,
) -> Result<CliOutcome, (String, Option<String>)> {
    // JS main(): const head = await provider.getBlockNumber(); prints block range/head.
    let head = rpc.get_block_number().map_err(|e| (e, None))?;
    console.log_line(&format!(
        "块区间 {}→{}（当前 head={}，dry={}，platforms={}）",
        args.from_block,
        args.to_block,
        head,
        if args.dry { "true" } else { "false" },
        args.platforms
            .iter()
            .map(|p| p.as_str())
            .collect::<Vec<_>>()
            .join(",")
    ));
    let mut rows: Vec<Value> = Vec::new();
    let mut summaries: Vec<Value> = Vec::new();
    // JS runs fourmeme block first, then flap block (order fixed regardless of
    // --platforms order).
    let mut order: Vec<Platform> = Vec::new();
    if args.platforms.contains(&Platform::Fourmeme) {
        order.push(Platform::Fourmeme);
    }
    if args.platforms.contains(&Platform::Flap) {
        order.push(Platform::Flap);
    }
    for platform in &order {
        let (addresses, topic0, platform_str) = match platform {
            Platform::Fourmeme => (
                vec![FM_DEFAULT_TOKEN_MANAGER_V2.to_string()],
                FM_TOKEN_CREATE_TOPIC0.to_string(),
                "fourmeme".to_string(),
            ),
            Platform::Flap => (
                vec![FL_DEFAULT_PORTAL.to_string()],
                FL_TOKEN_CREATED_TOPIC0.to_string(),
                "flap".to_string(),
            ),
        };
        let plat = *platform;
        let mut decode_log = move |log_like: &Value, block_time_ms: f64| -> Result<Option<Value>, String> {
            let data = match log_like.get("data") {
                Some(Value::String(s)) if !s.is_empty() => s.clone(),
                _ => "0x".to_string(),
            };
            let bn = parse_int_hex(log_like.get("blockNumber"));
            let tx_hash = log_like.get("transactionHash").and_then(|v| v.as_str());
            match plat {
                Platform::Fourmeme => {
                    parse_fm_token_create_info(&data, bn, block_time_ms, tx_hash).map(Some)
                }
                Platform::Flap => {
                    parse_fl_token_created_info(&data, bn, block_time_ms, tx_hash).map(Some)
                }
            }
        };
        let mut callbacks = CollectCallbacks {
            rows: Vec::new(),
            platform: plat,
        };
        let range_override = json!({
            "fromBlock": args.from_block,
            "toBlock": args.to_block
        });
        let opts = BackfillOpts {
            platform: platform_str.clone(),
            module_name: "backfill-token-creates".to_string(),
            addresses,
            topic0,
            decode_log: &mut decode_log,
            callbacks: &mut callbacks,
            logger,
            config: fixed_config(),
            rpc: Some(rpc),
            db: Some(db),
            dry_run: false,
            range_override: Some(range_override),
        };
        let summary = backfill_missed_token_creates_with(opts, sleeper, clock)
            .map_err(|e| (e, Some(platform_str.clone())))?;
        let summary_json = serde_json::to_string(&summary).unwrap_or_else(|_| "null".to_string());
        console.log_line(&format!("{}: {}", platform_str, summary_json));
        summaries.push(summary);
        rows.extend(callbacks.rows);
    }
    for r in &rows {
        let platform = r
            .get("platform")
            .map(|v| match v {
                Value::String(s) => s.clone(),
                Value::Null => "null".to_string(),
                other => other.to_string(),
            })
            .unwrap_or_else(|| "undefined".to_string());
        let bt_s = match r.get("block_time") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Null) | None => "null".to_string(),
            Some(v) => js_string_of(Some(v)),
        };
        let token_s = match r.get("token_address") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Null) | None => "null".to_string(),
            Some(v) => js_string_of(Some(v)),
        };
        let payload = r.get("payload");
        let sym_name = payload
            .and_then(|p| p.get("symbol"))
            .filter(|v| truthy(Some(v)))
            .or_else(|| payload.and_then(|p| p.get("name")).filter(|v| truthy(Some(v))))
            .map(|v| js_string_of(Some(v)))
            .unwrap_or_default();
        console.log_line(&format!(
            "  + {} {} {} {}",
            platform, bt_s, token_s, sym_name
        ));
    }
    if args.dry {
        console.log_line(&format!("[dry] 将补录 {} 条，未写库", rows.len()));
        return Ok(CliOutcome {
            head,
            rows,
            summaries,
            wrote: 0,
            readback: 0,
            dry: true,
        });
    }
    if rows.is_empty() {
        console.log_line("无需补录（全部已存在）");
        return Ok(CliOutcome {
            head,
            rows,
            summaries,
            wrote: 0,
            readback: 0,
            dry: false,
        });
    }
    let mut wrote = 0usize;
    let mut i = 0usize;
    while i < rows.len() {
        let end = std::cmp::min(i + 100, rows.len());
        db.insert("wss_events", &rows[i..end])
            .map_err(|e| (format!("wss_events 写入失败: {}", e.message), None))?;
        wrote += end - i;
        i = end;
    }
    let mut readback = 0usize;
    let addrs: Vec<String> = rows
        .iter()
        .map(|r| match r.get("token_address") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Null) | None => "null".to_string(),
            Some(other) => other.to_string(),
        })
        .collect();
    let mut i = 0usize;
    while i < addrs.len() {
        let end = std::cmp::min(i + 50, addrs.len());
        let batch: Vec<Value> = addrs[i..end]
            .iter()
            .map(|a| Value::String(a.clone()))
            .collect();
        let q = SelectQuery::new("wss_events", &["token_address"])
            .eq("kind", Value::String("token_create".to_string()))
            .r#in("token_address", batch);
        let data = db
            .select(&q)
            .map_err(|e| (format!("回读失败: {}", e.message), None))?;
        readback += data.len();
        i = end;
    }
    console.log_line(&format!(
        "WROTE {} 条；回读 token_address 命中 {} 行",
        rows.len(),
        readback
    ));
    let _: &dyn Fn(&RawLog) = &|_| {};
    Ok(CliOutcome {
        head,
        rows,
        summaries,
        wrote,
        readback,
        dry: false,
    })
}

struct CliAdvClock {
    now: std::cell::Cell<f64>,
}
impl Clock for CliAdvClock {
    fn now_ms(&self) -> f64 {
        self.now.get()
    }
}
impl CliAdvClock {
    fn new() -> Self {
        Self {
            now: std::cell::Cell::new(0.0),
        }
    }
    fn advance(&self, ms: f64) {
        self.now.set(self.now.get() + ms);
    }
}
struct CliBlockingSleeper {
    clock: std::rc::Rc<CliAdvClock>,
}
impl Sleeper for CliBlockingSleeper {
    fn sleep_ms(&self, ms: f64) {
        if ms.is_finite() && ms > 0.0 {
            std::thread::sleep(std::time::Duration::from_secs_f64(ms / 1000.0));
            self.clock.advance(ms);
        }
    }
}

/// Production CLI flow with injected Clock/Sleeper/console (zero network in tests).
#[allow(clippy::too_many_arguments)]
pub fn run_backfill_cli_with(
    args: &CliArgs,
    rpc: &mut dyn ChainRpc,
    db: &mut dyn DbClient,
    env: &EnvConfig,
    logger: &dyn Logger,
    console: &mut dyn CliConsole,
    sleeper: &dyn Sleeper,
    clock: &dyn Clock,
) -> Result<CliOutcome, String> {
    execute_backfill_cli(args, rpc, db, env, logger, console, sleeper, clock)
        .map_err(|(e, _)| e)
}

/// Capture full exit code/stdout/stderr for CLI shell + fixtures.
#[allow(clippy::too_many_arguments)]
pub fn run_backfill_cli_capture(
    args: &[String],
    rpc: &mut dyn ChainRpc,
    db: &mut dyn DbClient,
    env: &EnvConfig,
    sleeper: &dyn Sleeper,
    clock: &dyn Clock,
) -> CliCapture {
    let parsed = match parse_args(args) {
        Ok(p) => p,
        Err(msg) => {
            return CliCapture {
                exit_code: 1,
                stdout_lines: Vec::new(),
                stderr_lines: vec![msg],
                outcome: None,
                error: None,
            }
        }
    };
    let shared = std::rc::Rc::new(std::cell::RefCell::new(BufferCliConsole::default()));
    let logger = CliConsoleLogger {
        inner: shared.clone(),
    };
    let mut console = SharedConsole {
        inner: shared.clone(),
    };
    let result = execute_backfill_cli(&parsed, rpc, db, env, &logger, &mut console, sleeper, clock);
    let buffered = shared.borrow().clone();
    match result {
        Ok(out) => CliCapture {
            exit_code: 0,
            stdout_lines: buffered.stdout,
            stderr_lines: buffered.stderr,
            outcome: Some(out),
            error: None,
        },
        Err((msg, platform)) => {
            let plat = platform.unwrap_or_else(|| {
                parsed
                    .platforms
                    .first()
                    .map(|p| p.as_str().to_string())
                    .unwrap_or_else(|| "fourmeme".to_string())
            });
            let fatal = format_cli_fatal(&msg, &plat);
            let mut stderr = buffered.stderr;
            stderr.push(fatal);
            CliCapture {
                exit_code: 1,
                stdout_lines: buffered.stdout,
                stderr_lines: stderr,
                outcome: None,
                error: Some(msg),
            }
        }
    }
}

/// Backwards-compatible CLI flow with injected transports (zero network in tests).
pub fn run_backfill_cli(
    args: &CliArgs,
    rpc: &mut dyn ChainRpc,
    db: &mut dyn DbClient,
    env: &EnvConfig,
    logger: &dyn Logger,
) -> Result<CliOutcome, String> {
    let clock_rc = std::rc::Rc::new(CliAdvClock::new());
    let sleeper = CliBlockingSleeper {
        clock: clock_rc.clone(),
    };
    let mut console = BufferCliConsole::default();
    execute_backfill_cli(args, rpc, db, env, logger, &mut console, &sleeper, clock_rc.as_ref())
        .map_err(|(e, _)| e)
}
