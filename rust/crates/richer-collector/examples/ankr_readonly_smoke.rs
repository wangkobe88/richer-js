//! Read-only ANKR WSS smoke CLI (M4 Gate 4 evidence tool; NOT part of the
//! production CLI surface).
//!
//! Connects to the production ANKR WSS endpoint read from an env file
//! (`config/.env` by default — same `ANKR_WS_URL` / `ANKR_API_KEY` keys the
//! collector uses; optional `--config-file` provides per-platform ws section
//! overrides like an experiment config), sends the production `newHeads` +
//! whitelisted `logs` subscriptions for fourmeme/flap, decodes events with the
//! production decoders and prints only sanitized in-memory counters/samples.
//!
//! Zero side effects: no DB, no JSON-RPC, no `WssEventWriter`, no sender
//! resolver, no files written. The full URL / API key is never printed (the
//! output is additionally scrubbed for the resolved path secret).
//!
//! Exit codes: 0 = all requested platforms connected, subscribed and ran the
//! full window; 1 = at least one platform failed (fail-loud, see failure
//! category); 2 = CLI/config error.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use richer_collector::ankr_readonly_smoke::{
    collect_url_secrets, failure_category, run_smoke_platform, scrub_secrets,
    PlatformSmokeReport, SmokeOptions,
};
use richer_collector::config::{CollectorConfig, EnvConfig, Platform};
use serde_json::{json, Value};

const DEFAULT_DURATION_SEC: u64 = 30;
const DEFAULT_CONNECT_TIMEOUT_MS: u64 = 15_000;
const DEFAULT_ENV_FILE: &str = "config/.env";
const DEFAULT_CONFIG_FILE: &str = "config/default.json";

struct CliArgs {
    duration_sec: u64,
    env_file: PathBuf,
    config_file: Option<PathBuf>,
    platforms: Vec<Platform>,
    json: bool,
    help: bool,
    options: SmokeOptions,
}

impl Default for CliArgs {
    fn default() -> Self {
        Self {
            duration_sec: DEFAULT_DURATION_SEC,
            env_file: PathBuf::from(DEFAULT_ENV_FILE),
            config_file: None,
            platforms: vec![Platform::Fourmeme, Platform::Flap],
            json: false,
            help: false,
            options: SmokeOptions {
                duration_ms: DEFAULT_DURATION_SEC * 1000,
                connect_timeout_ms: DEFAULT_CONNECT_TIMEOUT_MS,
                ..SmokeOptions::default()
            },
        }
    }
}

fn print_help() {
    println!(
        "用法: ankr_readonly_smoke [选项]\n\
         \n\
         只读 ANKR WSS 烟测（不写 DB、不调 RPC、不落文件、不发单）。\n\
         \n\
         选项:\n\
         \x20 --duration-sec <N>          采样窗口秒数（缺省 30，范围 1..=600）\n\
         \x20 --env-file <path>           .env 路径（缺省 config/.env；进程环境变量优先）\n\
         \x20 --config-file <path>        可选 JSON（仅合并 fourmemeWs/flapWs 段，模拟实验配置覆盖）\n\
         \x20 --platforms <list>          fourmeme,flap / both（缺省 both）\n\
         \x20 --connect-timeout-ms <N>    连接/握手超时（缺省 15000）\n\
         \x20 --ping-interval-ms <N>      WS ping 间隔（缺省取 collector 配置，0=不发）\n\
         \x20 --openssl-program <path>    openssl 程序（缺省 openssl）\n\
         \x20 --ca-file <path>            可选 CA 文件（本地/测试用）\n\
         \x20 --json                      仅输出 JSON 摘要（stdout）\n\
         \x20 --help                      显示本帮助\n\
         \n\
         端点从 ANKR_WS_URL 或 ANKR_API_KEY（wss://rpc.ankr.com/bsc/ws/<key>）解析；\n\
         日志仅显示脱敏 host 与掩码 URL（wss://host/ws/***）。"
    );
}

fn parse_platforms(s: &str) -> Result<Vec<Platform>, String> {
    let mut out: Vec<Platform> = Vec::new();
    for part in s.split(',').map(|p| p.trim()).filter(|p| !p.is_empty()) {
        match part {
            "both" => {
                for p in [Platform::Fourmeme, Platform::Flap] {
                    if !out.contains(&p) {
                        out.push(p);
                    }
                }
            }
            "fourmeme" => {
                if !out.contains(&Platform::Fourmeme) {
                    out.push(Platform::Fourmeme);
                }
            }
            "flap" => {
                if !out.contains(&Platform::Flap) {
                    out.push(Platform::Flap);
                }
            }
            other => return Err(format!("未知平台: {other}（仅支持 fourmeme/flap/both）")),
        }
    }
    if out.is_empty() {
        return Err("--platforms 不能为空".to_string());
    }
    Ok(out)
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
            "--duration-sec" => {
                let v = take("--duration-sec")?;
                let n = parse_u64("--duration-sec", &v)?;
                if n == 0 || n > 600 {
                    return Err("--duration-sec 须在 1..=600".to_string());
                }
                cli.duration_sec = n;
            }
            "--env-file" => {
                cli.env_file = PathBuf::from(take("--env-file")?);
            }
            "--config-file" => {
                cli.config_file = Some(PathBuf::from(take("--config-file")?));
            }
            "--platforms" => {
                let v = take("--platforms")?;
                cli.platforms = parse_platforms(&v)?;
            }
            "--connect-timeout-ms" => {
                let v = take("--connect-timeout-ms")?;
                let n = parse_u64("--connect-timeout-ms", &v)?;
                if n < 100 {
                    return Err("--connect-timeout-ms 须 >= 100".to_string());
                }
                cli.options.connect_timeout_ms = n;
            }
            "--ping-interval-ms" => {
                let v = take("--ping-interval-ms")?;
                let n = parse_u64("--ping-interval-ms", &v)?;
                cli.options.ping_interval_ms = Some(n);
            }
            "--openssl-program" => {
                cli.options.openssl_program = take("--openssl-program")?;
            }
            "--ca-file" => {
                cli.options.openssl_ca_file = Some(take("--ca-file")?);
            }
            "--json" => {
                cli.json = true;
            }
            other => return Err(format!("未知参数: {other}（--help 查看用法）")),
        }
        i += 1;
    }
    cli.options.duration_ms = cli.duration_sec.saturating_mul(1000);
    Ok(cli)
}

fn merge_section(full: &mut Value, key: &str, sec: &Value) {
    let dst = match full.get_mut(key).and_then(|v| v.as_object_mut()) {
        Some(d) => d,
        None => return,
    };
    let src = match sec.as_object() {
        Some(s) => s,
        None => return,
    };
    for (k, v) in src {
        dst.insert(k.clone(), v.clone());
    }
}

fn load_ws_config(full: &mut Value, parsed: &Value) {
    for key in ["fourmemeWs", "flapWs"] {
        if let Some(sec) = parsed.get(key) {
            if sec.is_object() {
                merge_section(full, key, sec);
            }
        }
    }
}

/// Build the per-platform ws sections: compiled defaults <- `config/default.json`
/// <- optional `--config-file` (shallow per-section override, mirroring
/// experiment-level section overrides).
fn build_full_config(config_file: Option<&Path>) -> Result<Value, String> {
    let mut full = json!({
        "fourmemeWs": CollectorConfig::default_json_section(Platform::Fourmeme),
        "flapWs": CollectorConfig::default_json_section(Platform::Flap),
    });
    let default_path = Path::new(DEFAULT_CONFIG_FILE);
    if default_path.is_file() {
        let text = std::fs::read_to_string(default_path)
            .map_err(|e| format!("读取 {DEFAULT_CONFIG_FILE} 失败: {e}"))?;
        if let Ok(parsed) = serde_json::from_str::<Value>(&text) {
            load_ws_config(&mut full, &parsed);
        }
    }
    if let Some(path) = config_file {
        let text = std::fs::read_to_string(path)
            .map_err(|e| format!("读取 --config-file 失败: {e}"))?;
        let parsed: Value = serde_json::from_str(&text)
            .map_err(|_| "解析 --config-file JSON 失败".to_string())?;
        load_ws_config(&mut full, &parsed);
    }
    Ok(full)
}

fn wall_clock_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

fn push_secret(out: &mut Vec<String>, raw: &str) {
    let t = raw.trim();
    if t.chars().count() >= 8 && !out.iter().any(|x| x == t) {
        out.push(t.to_string());
    }
}

/// Collect secret candidates from the env (URL path/query/fragment secrets
/// via the library extractor, plus a raw `ANKR_API_KEY`) so early failures can
/// use the library's context-aware sanitizer.
fn collect_env_secrets(env: &EnvConfig) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for key in ["ANKR_WS_URL", "ANKR_API_KEY"] {
        if let Some(v) = env.get(key) {
            if key == "ANKR_API_KEY" {
                push_secret(&mut out, v);
            } else {
                for s in collect_url_secrets(v) {
                    if !out.contains(&s) {
                        out.push(s);
                    }
                }
            }
        }
    }
    out
}

/// Collect secret candidates (URL path/query/fragment secrets, env API key)
/// so the final output can be scrubbed even if an error message ever echoed
/// them. URL-shaped tokens are already redacted by the library.
fn collect_secrets(env: &EnvConfig, configs: &[CollectorConfig]) -> Vec<String> {
    let mut out = collect_env_secrets(env);
    for c in configs {
        if let Some(u) = c.ws_url.as_deref() {
            for s in collect_url_secrets(u) {
                if !out.contains(&s) {
                    out.push(s);
                }
            }
        }
    }
    out
}

fn format_human(report: &PlatformSmokeReport) -> String {
    let mut lines: Vec<String> = Vec::new();
    let ep = match &report.endpoint {
        Some(e) => format!(
            "endpoint={} host={} tls={} port={}",
            e.masked_url, e.host, e.tls, e.port
        ),
        None => "endpoint=<none>".to_string(),
    };
    let failure = match &report.failure {
        Some(f) => format!("category={} detail={}", f.category, f.detail),
        None => "none".to_string(),
    };
    lines.push(format!(
        "[{}] ok={} failure={}",
        report.platform, report.ok, failure
    ));
    lines.push(format!(
        "[{}] {} opened={} connect_ms={} elapsed_ms={}/{}",
        report.platform,
        ep,
        report.opened,
        report
            .connect_elapsed_ms
            .map(|v| v.to_string())
            .unwrap_or_else(|| "-".to_string()),
        report.session_elapsed_ms,
        report.duration_requested_ms
    ));
    lines.push(format!(
        "[{}] subscriptions: newHeads_ack={} logs_ack={} log_addresses={} topics={} pings_sent={} reconnects={} close_sent={}",
        report.platform,
        report.ack_new_heads,
        report.ack_logs,
        report.log_addresses.len(),
        report.topic_whitelist_count,
        report.pings_sent,
        report.reconnects,
        report.graceful_close_sent
    ));
    lines.push(format!(
        "[{}] transport: messages={} rpc_results={} rpc_errors={} json_parse_failed={} non_object={} head_pushes={} malformed_heads={} unknown_frames={} unknown_sub_pushes={} transport_errors={} close_events={}",
        report.platform,
        report.messages_total,
        report.rpc_results,
        report.rpc_errors,
        report.json_parse_failed,
        report.non_object_frames,
        report.head_pushes,
        report.malformed_heads,
        report.unknown_frames,
        report.subscription_pushes_unknown,
        report.transport_errors.len(),
        report.close_events.len()
    ));
    lines.push(format!(
        "[{}] logs: received={} decoded_ok={} decode_failed={} field_valid={} metadata_valid={} valid_rate={} decode_ok_rate={} distinct_tokens={} distinct_txs={} blocks={} block_range={:?}..{:?}",
        report.platform,
        report.logs_received,
        report.logs_decoded_ok,
        report.logs_decode_failed,
        report.logs_field_valid,
        report.logs_metadata_valid,
        if report.logs_received > 0 {
            format!("{:.4}", report.logs_field_valid as f64 / report.logs_received as f64)
        } else {
            "-".to_string()
        },
        if report.logs_decoded_ok + report.logs_decode_failed > 0 {
            format!(
                "{:.4}",
                report.logs_decoded_ok as f64
                    / (report.logs_decoded_ok + report.logs_decode_failed) as f64
            )
        } else {
            "-".to_string()
        },
        report.distinct_tokens,
        report.distinct_txs,
        report.distinct_blocks,
        report.block_min,
        report.block_max
    ));
    if !report.events_by_type.is_empty() {
        let evs: Vec<String> = report
            .events_by_type
            .iter()
            .map(|(k, v)| {
                format!(
                    "{}={}(ok={},fail={},valid={})",
                    k, v.total, v.decoded_ok, v.decoded_failed, v.field_valid
                )
            })
            .collect();
        lines.push(format!("[{}] events: {}", report.platform, evs.join(" ")));
    }
    if !report.unknown_topic0.is_empty() {
        let unk: Vec<String> = report
            .unknown_topic0
            .iter()
            .map(|(k, v)| format!("{}={}", k, v))
            .collect();
        lines.push(format!(
            "[{}] unknown_topic0: {}",
            report.platform,
            unk.join(" ")
        ));
    }
    if let Some(l) = &report.head_latency {
        lines.push(format!(
            "[{}] head latency ms: count={} min={:.1} med={:.1} p95={:.1} max={:.1}",
            report.platform, l.count, l.min_ms, l.median_ms, l.p95_ms, l.max_ms
        ));
    }
    if let Some(l) = &report.log_latency {
        lines.push(format!(
            "[{}] log latency ms: count={} min={:.1} med={:.1} p95={:.1} max={:.1} (unresolved={})",
            report.platform,
            l.count,
            l.min_ms,
            l.median_ms,
            l.p95_ms,
            l.max_ms,
            report.pending_log_latency_unresolved
        ));
    }
    for s in report.samples.iter().take(5) {
        lines.push(format!(
            "[{}] sample: event={} token={} tx={} block={:?} logIndex={:?} decode_ok={} metadata_valid={}",
            report.platform, s.event, s.token, s.tx, s.block_number, s.log_index, s.decode_ok, s.metadata_valid
        ));
    }
    for e in &report.transport_errors {
        lines.push(format!("[{}] transport_error: {}", report.platform, e));
    }
    for c in &report.close_events {
        lines.push(format!(
            "[{}] close: code={} reason={} at_ms={}",
            report.platform, c.code, c.reason, c.elapsed_ms
        ));
    }
    for w in &report.warnings {
        lines.push(format!("[{}] warning: {}", report.platform, w));
    }
    lines.join("\n")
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
    // Process env wins over the env file (dotenv fill-missing semantics).
    let mut vars: BTreeMap<String, String> = std::env::vars().collect();
    let env_file_exists = cli.env_file.is_file();
    let mut env = EnvConfig { vars: std::mem::take(&mut vars) };
    if env_file_exists {
        richer_collector::adapters::load_dotenv_file(&cli.env_file, &mut env);
    }
    let full_config = match build_full_config(cli.config_file.as_deref()) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("配置错误: {e}");
            std::process::exit(2);
        }
    };

    let env_secrets = collect_env_secrets(&env);
    let mut configs: Vec<(Platform, CollectorConfig)> = Vec::new();
    let mut early_failures: Vec<PlatformSmokeReport> = Vec::new();
    for p in &cli.platforms {
        match CollectorConfig::from_full_config(*p, &full_config, &env) {
            Ok(c) => configs.push((*p, c)),
            Err(e) => {
                let mut r = PlatformSmokeReport::failure_with_secrets(
                    *p,
                    failure_category::CONFIG_ERROR,
                    e,
                    &env_secrets,
                );
                r.duration_requested_ms = cli.options.duration_ms;
                early_failures.push(r);
            }
        }
    }
    let secrets = collect_secrets(
        &env,
        &configs.iter().map(|(_, c)| c.clone()).collect::<Vec<_>>(),
    );

    let mut handles = Vec::new();
    for (platform, cfg) in configs {
        let opts = cli.options.clone();
        handles.push((
            platform,
            std::thread::spawn(move || {
                let wall = wall_clock_ms;
                run_smoke_platform(platform, &cfg, &opts, &wall)
            }),
        ));
    }
    let mut reports: Vec<PlatformSmokeReport> = Vec::new();
    for (platform, h) in handles {
        match h.join() {
            Ok(r) => reports.push(r),
            Err(_) => {
                reports.push(PlatformSmokeReport::failure(
                    platform,
                    "thread_panic",
                    "smoke thread panicked".to_string(),
                ));
            }
        }
    }
    for r in early_failures {
        reports.push(r);
    }
    // Preserve requested platform order in output.
    reports.sort_by_key(|r| {
        cli.platforms
            .iter()
            .position(|p| p.as_str() == r.platform)
            .unwrap_or(usize::MAX)
    });

    let ok = reports.iter().all(|r| r.ok);
    if cli.json {
        let summary = json!({
            "tool": "ankr_readonly_smoke",
            "schema": "m4-ankr-readonly-smoke-v1",
            "ok": ok,
            "scope": "read-only ANKR WSS smoke: no DB, no JSON-RPC, no WssEventWriter, no sender resolver, no orders",
            "env_file_loaded": env_file_exists,
            "duration_sec": cli.duration_sec,
            "platforms": reports.iter().map(|r| r.to_json()).collect::<Vec<_>>()
        });
        let text = serde_json::to_string_pretty(&summary).unwrap_or_else(|_| "{}".to_string());
        println!("{}", scrub_secrets(&text, &secrets));
    } else {
        let mut lines: Vec<String> = Vec::new();
        lines.push("== ANKR WSS 只读烟测（M4，零 DB/零 RPC/零写）==".to_string());
        lines.push(format!(
            "env_file={} loaded={} platforms={} duration_sec={}",
            cli.env_file.display(),
            env_file_exists,
            cli.platforms
                .iter()
                .map(|p| p.as_str())
                .collect::<Vec<_>>()
                .join(","),
            cli.duration_sec
        ));
        for r in &reports {
            lines.push(format_human(r));
        }
        lines.push(format!("SUMMARY ok={}", ok));
        let text = scrub_secrets(&lines.join("\n"), &secrets);
        println!("{}", text);
    }
    std::process::exit(if ok { 0 } else { 1 });
}
