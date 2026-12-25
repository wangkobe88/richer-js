//! Read-only external-market watcher smoke CLI (M4 Gate 4 evidence tool; NOT
//! part of the production CLI surface).
//!
//! Builds the production watcher stack (`build_production_watcher` +
//! `AnkrWatcherClient` / `WatcherClientHandle` / `ThreadedWsTransport` +
//! safe-curl `CurlRpc`), discovers or validates one PCS V2 pool for a token,
//! subscribes only to that pool's `Swap`/`Sync` logs, pumps for a short window
//! and prints sanitized in-memory counters/samples.
//!
//! Zero side effects: no DB, no `WssEventWriter`, no sender resolver, no
//! orders, no files written, no experiment changes. The full URL / API key is
//! never printed (output is additionally scrubbed for resolved path secrets).
//!
//! Exit codes: 0 = connected, subscribed and ran the full window; 1 = failed
//! (fail-loud, see failure category); 2 = CLI/config error.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use richer_collector::adapters::load_dotenv_file;
use richer_collector::ankr_readonly_smoke::scrub_secrets;
use richer_collector::config::EnvConfig;
use richer_collector::external_market::external_market_watcher::WatcherConfig;
use richer_collector::external_watcher_smoke::{
    collect_watcher_secrets, run_watcher_smoke, ExternalWatcherSmokeReport, WatcherSmokeOptions,
    WatcherSmokeRequest,
};
use serde_json::{json, Value};

const DEFAULT_DURATION_SEC: u64 = 30;
const DEFAULT_POLL_INTERVAL_MS: u64 = 20;
const DEFAULT_CONNECT_TIMEOUT_MS: u64 = 15_000;
const DEFAULT_SUBSCRIBE_TIMEOUT_MS: u64 = 15_000;
const DEFAULT_ENV_FILE: &str = "config/.env";
const DEFAULT_CONFIG_FILE: &str = "config/default.json";

struct CliArgs {
    token: Option<String>,
    pair: Option<String>,
    quote: Option<String>,
    platform: Option<String>,
    duration_sec: u64,
    poll_interval_ms: u64,
    connect_timeout_ms: u64,
    subscribe_timeout_ms: u64,
    env_file: PathBuf,
    config_file: Option<PathBuf>,
    json: bool,
    help: bool,
}

impl Default for CliArgs {
    fn default() -> Self {
        Self {
            token: None,
            pair: None,
            quote: None,
            platform: None,
            duration_sec: DEFAULT_DURATION_SEC,
            poll_interval_ms: DEFAULT_POLL_INTERVAL_MS,
            connect_timeout_ms: DEFAULT_CONNECT_TIMEOUT_MS,
            subscribe_timeout_ms: DEFAULT_SUBSCRIBE_TIMEOUT_MS,
            env_file: PathBuf::from(DEFAULT_ENV_FILE),
            config_file: None,
            json: false,
            help: false,
        }
    }
}

fn print_help() {
    println!(
        "用法: external_watcher_smoke --token <addr> [选项]\n\
         \n\
         只读外盘 watcher 烟测（不写 DB、不发单、不改实验、不落文件）。\n\
         用生产 build_production_watcher/AnkrWatcherClient/CurlRpc 做池发现/校验，\n\
         只订阅该 PCS V2 池的 Swap/Sync logs，短时 pump 并输出脱敏计数摘要。\n\
         \n\
         选项:\n\
         \x20 --token <addr>            目标代币地址（必填，0x + 40 hex）\n\
         \x20 --pair <addr>             可选 PCS V2 pair 地址（缺省走 factory.getPair 发现）\n\
         \x20 --quote <addr>            可选计价币地址（缺省发现路径按 WBNB 优先）\n\
         \x20 --platform <name>         可选平台标签（如 fourmeme/flap）\n\
         \x20 --duration-sec <N>        采样窗口秒数（缺省 30，范围 1..=600）\n\
         \x20 --poll-interval-ms <N>    pump 间隔毫秒（缺省 20，范围 1..=5000）\n\
         \x20 --connect-timeout-ms <N>  连接打开超时（缺省 15000，>=100）\n\
         \x20 --subscribe-timeout-ms <N> 订阅确认超时（缺省 15000，>=100）\n\
         \x20 --env-file <path>         .env 路径（缺省 config/.env；进程环境变量优先）\n\
         \x20 --config-file <path>      可选 JSON（externalMarket 配置覆盖）\n\
         \x20 --json                    仅输出 JSON 摘要（stdout）\n\
         \x20 --help                    显示本帮助\n\
         \n\
         端点从 ANKR_WS_URL / ANKR_HTTP_RPC_URL 解析；日志仅显示脱敏 host 与掩码 URL。"
    );
}

fn parse_u64(name: &str, v: &str) -> Result<u64, String> {
    v.parse::<u64>()
        .map_err(|_| format!("{name} 需要非负整数，收到: {v}"))
}

fn parse_args(args: &[String]) -> Result<CliArgs, String> {
    let mut cli = CliArgs::default();
    let mut i = 0usize;
    while i < args.len() {
        let a = args[i].as_str();
        let mut take = |name: &str| -> Result<String, String> {
            i += 1;
            args.get(i)
                .cloned()
                .ok_or_else(|| format!("{name} 缺少参数值"))
        };
        match a {
            "--help" | "-h" => {
                cli.help = true;
                return Ok(cli);
            }
            "--token" => cli.token = Some(take("--token")?),
            "--pair" => cli.pair = Some(take("--pair")?),
            "--quote" => cli.quote = Some(take("--quote")?),
            "--platform" => cli.platform = Some(take("--platform")?),
            "--duration-sec" => {
                let v = take("--duration-sec")?;
                let n = parse_u64("--duration-sec", &v)?;
                if n == 0 || n > 600 {
                    return Err("--duration-sec 须在 1..=600".to_string());
                }
                cli.duration_sec = n;
            }
            "--poll-interval-ms" => {
                let v = take("--poll-interval-ms")?;
                let n = parse_u64("--poll-interval-ms", &v)?;
                if n == 0 || n > 5000 {
                    return Err("--poll-interval-ms 须在 1..=5000".to_string());
                }
                cli.poll_interval_ms = n;
            }
            "--connect-timeout-ms" => {
                let v = take("--connect-timeout-ms")?;
                let n = parse_u64("--connect-timeout-ms", &v)?;
                if n < 100 {
                    return Err("--connect-timeout-ms 须 >= 100".to_string());
                }
                cli.connect_timeout_ms = n;
            }
            "--subscribe-timeout-ms" => {
                let v = take("--subscribe-timeout-ms")?;
                let n = parse_u64("--subscribe-timeout-ms", &v)?;
                if n < 100 {
                    return Err("--subscribe-timeout-ms 须 >= 100".to_string());
                }
                cli.subscribe_timeout_ms = n;
            }
            "--env-file" => cli.env_file = PathBuf::from(take("--env-file")?),
            "--config-file" => cli.config_file = Some(PathBuf::from(take("--config-file")?)),
            "--json" => cli.json = true,
            other => return Err(format!("未知参数: {other}（--help 查看用法）")),
        }
        i += 1;
    }
    if cli.token.as_deref().map(|s| s.trim().is_empty()).unwrap_or(true) {
        return Err("--token 必填".to_string());
    }
    Ok(cli)
}

fn extract_external_market(v: &Value) -> Option<Value> {
    if let Some(sec) = v.get("externalMarket") {
        if sec.is_object() {
            return Some(sec.clone());
        }
    }
    if let Some(sec) = v.get("fourmemeWs").and_then(|x| x.get("externalMarket")) {
        if sec.is_object() {
            return Some(sec.clone());
        }
    }
    if v.is_object() {
        Some(v.clone())
    } else {
        None
    }
}

/// Compiled defaults <- `config/default.json` externalMarket section <-
/// optional `--config-file` (externalMarket section override).
fn build_watcher_config(config_file: Option<&Path>) -> Result<WatcherConfig, String> {
    let mut section = json!({});
    let default_path = Path::new(DEFAULT_CONFIG_FILE);
    if default_path.is_file() {
        let text = std::fs::read_to_string(default_path)
            .map_err(|e| format!("读取 {DEFAULT_CONFIG_FILE} 失败: {e}"))?;
        match serde_json::from_str::<Value>(&text) {
            Ok(parsed) => {
                if let Some(sec) = extract_external_market(&parsed) {
                    section = sec;
                }
            }
            Err(_) => return Err(format!("解析 {DEFAULT_CONFIG_FILE} JSON 失败")),
        }
    }
    if let Some(path) = config_file {
        let text = std::fs::read_to_string(path)
            .map_err(|e| format!("读取 --config-file 失败: {e}"))?;
        let parsed: Value = serde_json::from_str(&text)
            .map_err(|_| "解析 --config-file JSON 失败".to_string())?;
        match extract_external_market(&parsed) {
            Some(sec) => section = sec,
            None => return Err("--config-file 无 externalMarket 对象".to_string()),
        }
    }
    Ok(WatcherConfig::from_json(&section))
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cli = match parse_args(&args) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("参数错误: {e}");
            std::process::exit(2);
        }
    };
    if cli.help {
        print_help();
        return;
    }
    let config = match build_watcher_config(cli.config_file.as_deref()) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("配置错误: {e}");
            std::process::exit(2);
        }
    };
    // Process env wins over the env file (dotenv fill-missing semantics).
    let vars: BTreeMap<String, String> = std::env::vars().collect();
    let env_file_exists = cli.env_file.is_file();
    let mut env = EnvConfig { vars };
    if env_file_exists {
        load_dotenv_file(&cli.env_file, &mut env);
    }
    let options = WatcherSmokeOptions {
        duration_ms: cli.duration_sec.saturating_mul(1000),
        poll_interval_ms: cli.poll_interval_ms,
        connect_timeout_ms: cli.connect_timeout_ms,
        subscribe_timeout_ms: cli.subscribe_timeout_ms,
        ..WatcherSmokeOptions::default()
    };
    let request = WatcherSmokeRequest {
        token: cli.token.unwrap_or_default(),
        pair: cli.pair,
        quote: cli.quote,
        platform: cli.platform,
        config: config.clone(),
    };
    let secrets = collect_watcher_secrets(&config, &env);
    let report = run_watcher_smoke(&request, &env, &options);

    if cli.json {
        let mut value = report.to_json();
        if let Some(obj) = value.as_object_mut() {
            obj.insert("env_file_loaded".to_string(), json!(env_file_exists));
        }
        let text =
            serde_json::to_string_pretty(&value).unwrap_or_else(|_| "{}".to_string());
        println!("{}", scrub_secrets(&text, &secrets));
    } else {
        let mut lines: Vec<String> = Vec::new();
        lines.push("== 外盘 watcher 只读烟测（M4，零 DB/零发单/零写）==".to_string());
        lines.push(format!(
            "env_file={} loaded={} duration_sec={}",
            cli.env_file.display(),
            env_file_exists,
            cli.duration_sec
        ));
        lines.push(render_report(&report));
        let text = scrub_secrets(&lines.join("\n"), &secrets);
        println!("{}", text);
    }
    std::process::exit(if report.ok { 0 } else { 1 });
}

fn render_report(report: &ExternalWatcherSmokeReport) -> String {
    report.format_human()
}
