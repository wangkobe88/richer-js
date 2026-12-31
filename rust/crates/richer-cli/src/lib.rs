//! Unified Rust CLI library (Rust-first default entry; legacy JS oracle retained).
//!
//! `richer-cli` is the default CLI entry for this repository (wrapped by
//! `bin/richer-cli`). Legacy JS entries (`main.js`, `src/run-engine.js`,
//! `src/web-server.js`) are kept in place as oracle/fallback only; see
//! `legacy/README.md`.

pub mod backtest;
pub mod backtest_prod;
pub mod backtest_token_case;
pub mod build_token_profiles;
pub mod buy_point;
pub mod buy_point_build_set;
pub mod buy_point_run;
pub mod case_sync;
pub mod cheat_regression;
pub mod clone_experiment;
pub mod condition;
pub mod daily_parse;
pub mod daily_tools;
pub mod engine;
pub mod engine_rosters;
pub mod engine_stats;
pub mod exp_cleanup;
pub mod exp_cleanup_legacy;
pub mod exp_cleanup_pure;
pub mod exp_tools;
pub mod gmgn_client;
pub mod gmgn_readonly_smoke;
pub mod gmgn_token_forensics;
pub mod gmgn_wallet_profiles;
pub mod golden_dog_miss;
pub mod instance_lock;
pub mod logger;
pub mod mine_ladder;
pub mod noconv_tokens;
pub mod prod_gateways;
pub mod runner;
pub mod scan_copy;
pub mod scan_unknown_factors;
pub mod signal;
pub mod strategy_tools;
pub mod token_lifecycle_backfill;
pub mod token_tax_backfill;
pub mod tools_json;
pub mod wallet_profiles;

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

pub fn usage() -> String {
    [
        "richer 0.1.0 — richer-js Rust-first backend (legacy JS oracle retained)",
        "",
        "用法: richer-cli <subcommand> [args...]",
        "",
        "子命令:",
        "  parity condition         从 stdin 读条件用例（JSON 数组或 JSONL），调用 richer-strategy",
        "                           ConditionEvaluator 输出逐条 JSONL 结果（M1-T1 对拍/fuzz 回放）",
        "  parity condition-bench   从 stdin 读基准规格，预热+编译缓存后批量计时求值（M1-T1 基准）",
        "  condition                同 `parity condition` 的顶层别名",
        "  condition-bench          同 `parity condition-bench` 的顶层别名",
        "  backtest -e <id> [--force] [--dry-run]  回测单任务入口（M2-T8 / R5；PostgREST 生产装配 tick/写库/统计）",
        "  build-wallet-profiles [--threshold N] [--days N] [--dry-run] [--resume]",
        "                           离线钱包画像构建（W6 CLI 编排；二进制走真实 PostgREST service-key）",
        "  scan-unknown-factors     存量条件未知因子扫描（只读；退出码 1=有命中）",
        "  cheat-regression [mode]  作弊盘回归集（--list / --dry / --replay / --update-expect；",
        "                           需实时 Jev 的入口 UNSUPPORTED_LIVE_LLM exit 3）",
        "  golden-dog-miss [args]   金狗漏买定位（--exp <id> | --window <s> <e> [--list] [--deep] [--dry]）",
        "  build-token-profiles (--experiment <id> | --days <N>) [--resume <file>]",
        "                           离线批量代币分类（bsc-v3；二进制走真实 PostgREST service-key）",
        "  build-gmgn-wallet-profiles [--days N] [--limit N] [--rank-by tokens|trades|bnb]",
        "                           [--period 30d|7d] [--min-bnb N] [--since-id N] [--interval-ms N]",
        "                           [--refresh-days N] [--max-ban N] [--commit]",
        "                           离线 GMGN 钱包画像回填（别名 gmgn-wallet-profiles；DB=真实 PostgREST；GMGN HTTP=安全 curl Normal Auth，--commit 才请求）",
        "  gmgn-token-forensics --token <0x40hex> [--anchor <ISO>] [--window <sec>] [--fetch-miss]",
        "                           单票参与者画像复盘（DB=真实 PostgREST；GMGN HTTP=安全 curl Normal Auth，--fetch-miss 才请求）",
        "  exp-types <id> <csv>     核对实验点位类型有效激活表（只读；0 相符 / 8 不符 / 4 缺实验 / 2 用法）",
        "  exp-window <id> <startISO> <endISO> <名> [描述]",
        "                           改写刚克隆时间窗回测实验窗口（写库；断言失败 exit 9）",
        "  token-tax-backfill [--commit] [--platform both|flap|fourmeme] [--days N|--from ISO --to ISO]",
        "                           [--limit N] [--only-missing] [--workers N] [--batch N]",
        "                           代币税率全量回填/补漏 token_tax_profiles（只读 eth_call；缺省 dry-run）",
        "  buy-point build-set-signals --set <name>",
        "                           买点集合信号标记（sets/<set>-signals.json；DB=真实 PostgREST）",
        "  buy-point build-set ...  买点测试集构建（DB=真实 PostgREST；DIV-M3-TOOLS-001 definition.buyLegs）",
        "  buy-point run ...        --dry 确定性组装（非 dry → UNSUPPORTED_LIVE_LLM exit 3）",
        "  strategy <sub>           deploy / derive-pack / migrate-debounce（策略包工具；--commit 写库走真实 PostgREST service-key）",
        "  clone-experiment ...     实验克隆（纯配置变换 + 真实 PostgREST；--dry 零写；只建行不启动）",
        "  noconv-tokens <expId>…   逐票回合归因（加宽买信号匹配；DB=真实 PostgREST）",
        "  case-sync (--collection <名|uuid> [--token 0x…] | --list)",
        "                           Case 集合同步（复用 richer-analysis::case_collection；二进制走真实 PostgREST service-key）",
        "  exp-cleanup [args]       回测实验归档/派生导出/级联删除/回读（缺省 dry-run；--commit 才写库；DB=真实 PostgREST service-key）",
        "  backtest-token-case [args] 单 token 门链回测（create --commit/--run/--report 走真实 PostgREST；--commit 只建行不启动）",
        "  build-sybil-clusters [args]  sybil 大簇名单构建（读 pair 缓存 gz；--commit 写 roster）",
        "  build-machine-wallets-roster [--write]  机器钱包名单回填（DB=真实 PostgREST）",
        "  scan-copy-trade-clusters [--from-cache] [--commit] [--help]",
        "                           跟单簇钱包扫描 → copy-wallet-roster.json（DB=真实 PostgREST）",
        "  daily-parse <kind>       读取 stdin 输出 daily 协议解析 JSON（token|wallet|sybil-scan|sybil-build）",
        "  engine -e <id> [...]     虚拟/实盘交易引擎（M5：DB/策略包/锁/状态；live 需 --approve-live）",
        "  run-engine -e <id>       虚拟引擎别名（等价 run-engine.js；拒绝 live）",
        "  start-experiment -e <id> main.js start-experiment 的 Rust 等价入口（= engine；live 需 --approve-live）",
        "  web [args...]            委托同目录 richer-web 启动本地 Web 后端（默认入口 bin/richer-web / npm run web；本地 only，182 禁止）",
        "  parity                   JS↔Rust 对拍工具（M1+ 接入）",
        "  status                   打印迁移阶段与默认入口状态",
        "",
        "说明:",
        "  - 实时采集器内嵌于 `engine`（不提供独立 `collector` 子命令）；TokenCreate 历史回填用 richer-collector 的 `backfill-token-creates` 二进制。",
        "  - `web` 委托同目录 `richer-web` 二进制（或 RICHER_WEB_BIN）；`npm run web` 经 `bin/richer-web` 包装并缺省注入 --repo-root。",
        "  - 默认入口 Rust-first（bin/richer-cli、bin/richer-web）；JS 旧入口（main.js / src/run-engine.js / src/web-server.js）保留为 legacy/oracle，见 legacy/README.md。",
    ]
    .join("\n")
}

pub fn status_json() -> serde_json::Value {
    serde_json::json!({
        "name": "richer-cli",
        "version": env!("CARGO_PKG_VERSION"),
        "migrationStage": "M7-rust-default",
        "defaultLanguage": "rust",
        "defaultEntries": {
            "cli": "bin/richer-cli",
            "web": "bin/richer-web"
        },
        "subcommands": [
            "backtest", "build-wallet-profiles", "scan-unknown-factors",
            "cheat-regression", "golden-dog-miss", "build-token-profiles",
            "build-gmgn-wallet-profiles", "gmgn-wallet-profiles", "gmgn-token-forensics", "exp-types",
            "exp-window", "buy-point", "strategy", "clone-experiment", "noconv-tokens",
            "exp-cleanup", "exp-cleanup-list", "exp-cleanup-archive", "exp-cleanup-delete", "exp-cleanup-readback",
            "backtest-token-case", "build-sybil-clusters",
            "build-machine-wallets-roster", "scan-copy-trade-clusters", "daily-parse", "case-sync",
            "engine", "run-engine", "start-experiment", "web",
            "parity condition", "parity condition-bench",
            "condition", "condition-bench", "parity", "status"
        ],
        "note": "Rust-default / JS-legacy consolidation (phase 1): Rust is the default language and entry (richer-cli / richer-web, launched via bin/ wrappers); legacy JS runtime entries (main.js, src/run-engine.js, src/web-server.js, narrative/news-monitor) are retained in place as oracle/fallback (see legacy/README.md) — physical JS cleanup is phase 2 after live cutover. Gate0 non-migrated modules remain legacy JS: narrative engine / Jev v1 / gang / legacy preBuy / default-off GMGN / OPB / news-monitor. Real-time collector is embedded in `engine` (no standalone collector subcommand; historical TokenCreate backfill = richer-collector's backfill-token-creates bin); `web` delegates to the sibling richer-web binary.",
    })
}

const WEB_USAGE: &str = "\
用法: richer-cli web [args...]
  委托同目录 richer-web 二进制启动本地 Web 后端（默认入口：npm run web / bin/richer-web）。
  本地 only（默认监听 127.0.0.1，182 禁止启动 web）；参数原样透传：
    --env-file <path>   dotenv 路径（缺省 <repo-root>/config/.env）
    --repo-root <path>  仓库根（bin/richer-web 包装缺省注入当前仓库根）
    --host <addr>       监听地址（缺省 127.0.0.1）
  也可直接运行 richer-web；端口由 WEB_PORT 决定（缺省 3000）。";

/// Resolve the `richer-web` binary for the `web` subcommand.
///
/// Precedence: explicit non-empty `RICHER_WEB_BIN` (must be an existing file;
/// a stale override fails loud instead of silently falling back) -> sibling
/// `richer-web` next to the current executable. Legacy JS `src/web-server.js`
/// is never invoked.
pub fn resolve_web_bin() -> Option<PathBuf> {
    let override_val = std::env::var_os("RICHER_WEB_BIN");
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf));
    resolve_web_bin_from(override_val.as_deref(), exe_dir.as_deref())
}

fn resolve_web_bin_from(override_val: Option<&OsStr>, exe_dir: Option<&Path>) -> Option<PathBuf> {
    if let Some(v) = override_val {
        if !v.is_empty() {
            let path = PathBuf::from(v);
            return if path.is_file() { Some(path) } else { None };
        }
    }
    let dir = exe_dir?;
    let candidate = dir.join(format!("richer-web{}", std::env::consts::EXE_SUFFIX));
    if candidate.is_file() { Some(candidate) } else { None }
}

pub fn run_web_subcommand(args: &[String]) -> i32 {
    if args
        .iter()
        .any(|a| matches!(a.as_str(), "--help" | "-h" | "help"))
    {
        println!("{WEB_USAGE}");
        return 0;
    }
    let Some(bin) = resolve_web_bin() else {
        eprintln!(
            "richer-cli web: 未找到 richer-web 二进制（RICHER_WEB_BIN 未设置或不可执行，且当前可执行文件同目录下无 richer-web）。\n  构建：cargo build --release --offline --manifest-path rust/Cargo.toml -p richer-web --bin richer-web\n  或运行 bin/richer-web / npm run web（本地 only，182 禁止启动 web）。"
        );
        return 2;
    };
    match Command::new(&bin).args(args).status() {
        Ok(status) => {
            #[cfg(unix)]
            {
                use std::os::unix::process::ExitStatusExt;
                if let Some(sig) = status.signal() {
                    return 128 + sig;
                }
            }
            status.code().unwrap_or(1)
        }
        Err(e) => {
            eprintln!("richer-cli web: 启动 {} 失败: {e}", bin.display());
            1
        }
    }
}

/// Unified CLI dispatch returning an integer exit code.
pub fn run_cli(args: &[String]) -> i32 {
    match args.first().map(String::as_str) {
        Some("status") => {
            match serde_json::to_string(&status_json()) {
                Ok(s) => println!("{s}"),
                Err(e) => {
                    eprintln!("status serialization failed: {e}");
                    return 1;
                }
            }
            0
        }
        Some("--help" | "-h" | "help") | None => {
            println!("{}", usage());
            0
        }
        Some("condition") => condition::run_batch(),
        Some("condition-bench") => condition::run_bench(),
        Some("backtest") => backtest::run_backtest_cli(&args[1..]),
        Some("build-wallet-profiles") => wallet_profiles::run_cli_subcommand(&args[1..]),
        Some("scan-unknown-factors") => {
            scan_unknown_factors::run_cli_subcommand(&args[1..])
        }
        Some("cheat-regression") => cheat_regression::run_cli_subcommand(&args[1..]),
        Some("golden-dog-miss") => golden_dog_miss::run_cli_subcommand(&args[1..]),
        Some("build-token-profiles") => build_token_profiles::run_cli_subcommand(&args[1..]),
        Some("build-gmgn-wallet-profiles") | Some("gmgn-wallet-profiles") => {
            gmgn_wallet_profiles::run_cli_subcommand(&args[1..])
        }
        Some("gmgn-token-forensics") => gmgn_token_forensics::run_cli_subcommand(&args[1..]),
        Some("token-lifecycle-backfill") => {
            token_lifecycle_backfill::run_cli_subcommand(&args[1..])
        }
        Some("token-tax-backfill") => token_tax_backfill::run_cli_subcommand(&args[1..]),
        Some("exp-types") => exp_tools::run_exp_types_cli(&args[1..]),
        Some("exp-window") => exp_tools::run_exp_window_cli(&args[1..]),
        Some("buy-point") => buy_point::run_cli_subcommand(&args[1..]),
        Some("daily-parse") => daily_parse::run_cli_subcommand(&args[1..]),
        Some("strategy") => strategy_tools::run_cli_subcommand(&args[1..]),
        Some("clone-experiment") => clone_experiment::run_cli_subcommand(&args[1..]),
        Some("noconv-tokens") => noconv_tokens::run_cli_subcommand(&args[1..]),
        Some("case-sync") => case_sync::run_cli_subcommand(&args[1..]),
        Some("exp-cleanup") => exp_cleanup::run_cli_subcommand(&args[1..]),
        Some("backtest-token-case") => backtest_token_case::run_cli_subcommand(&args[1..]),
        Some("build-sybil-clusters") => daily_tools::run_build_sybil_clusters_cli(&args[1..]),
        Some("build-machine-wallets-roster") => {
            daily_tools::run_build_machine_wallets_roster_cli(&args[1..])
        }
        Some("scan-copy-trade-clusters") => scan_copy::run_scan_copy_trade_clusters_cli(&args[1..]),
        Some("exp-cleanup-list") => exp_cleanup_legacy::run_exp_cleanup_list_cli(&args[1..]),
        Some("exp-cleanup-archive") => exp_cleanup_legacy::run_exp_cleanup_archive_cli(&args[1..]),
        Some("exp-cleanup-delete") => exp_cleanup_legacy::run_exp_cleanup_delete_cli(&args[1..]),
        Some("exp-cleanup-readback") => {
            exp_cleanup_legacy::run_exp_cleanup_readback_cli(&args[1..])
        }
        Some("engine") => engine::run_cli_subcommand(&args[1..]),
        Some("run-engine") => engine::run_cli_subcommand_with(&args[1..], true),
        Some("start-experiment") => engine::run_cli_subcommand(&args[1..]),
        Some("web") => run_web_subcommand(&args[1..]),
        Some("collector") => {
            eprintln!(
                "richer-cli: 没有独立的 collector 子命令——实时采集器内嵌在 `richer-cli engine` 进程中运行；TokenCreate 历史回填请用 richer-collector 的 `backfill-token-creates` 二进制。"
            );
            2
        }
        Some("parity") => match args.get(1).map(String::as_str) {
            Some("condition") => condition::run_batch(),
            Some("condition-bench") => condition::run_bench(),
            Some("--help" | "-h" | "help") | None => {
                println!(
                    "用法: richer parity <condition|condition-bench>\n  condition         stdin JSON 数组/JSONL 用例 → stdout 逐条 JSONL\n  condition-bench   stdin JSON 基准规格 → stdout JSON"
                );
                0
            }
            Some(other) => {
                eprintln!("richer parity: 未知子命令 {other:?}（支持 condition / condition-bench）");
                2
            }
        },
        Some(other) => {
            eprintln!("richer: 未知子命令 {other:?}（见 --help）");
            2
        }
    }
}

pub fn run_main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    ExitCode::from(run_cli(&args) as u8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usage_lists_planned_subcommands() {
        let u = usage();
        for c in [
            "backtest",
            "engine",
            "start-experiment",
            "web",
            "parity",
            "parity condition",
            "parity condition-bench",
            "condition",
        ] {
            assert!(u.contains(c), "usage 缺 {c}");
        }
        assert!(
            u.contains("内嵌于 `engine`"),
            "usage 应说明实时采集器内嵌于 engine"
        );
        assert!(
            u.contains("legacy/README.md"),
            "usage 应指向 legacy/README.md 旧 JS 归档说明"
        );
    }

    #[test]
    fn web_bin_resolution_prefers_override_and_sibling() {
        let dir = std::env::temp_dir().join(format!("richer-cli-webbin-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let sibling = dir.join(format!("richer-web{}", std::env::consts::EXE_SUFFIX));
        let override_file = dir.join("override-web");
        std::fs::write(&sibling, b"#!/bin/sh\n").unwrap();
        std::fs::write(&override_file, b"#!/bin/sh\n").unwrap();

        // sibling found when no override
        assert_eq!(resolve_web_bin_from(None, Some(&dir)), Some(sibling.clone()));
        // empty override behaves like unset
        assert_eq!(
            resolve_web_bin_from(Some(OsStr::new("")), Some(&dir)),
            Some(sibling.clone())
        );
        // explicit override wins over sibling
        assert_eq!(
            resolve_web_bin_from(Some(override_file.as_os_str()), Some(&dir)),
            Some(override_file.clone())
        );
        // stale override fails loud — never silently falls back to sibling
        assert_eq!(
            resolve_web_bin_from(Some(OsStr::new("/definitely/not/here")), Some(&dir)),
            None
        );
        // missing sibling + no override
        assert_eq!(resolve_web_bin_from(None, None), None);
        let empty_dir = dir.join("empty");
        std::fs::create_dir_all(&empty_dir).unwrap();
        assert_eq!(resolve_web_bin_from(None, Some(&empty_dir)), None);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn web_subcommand_dispatches_and_fails_loud() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("richer-cli-webspawn-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fake-richer-web");
        std::fs::write(&script, b"#!/bin/sh\nexit 7\n").unwrap();
        let mut perms = std::fs::metadata(&script).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script, perms).unwrap();

        let prev = std::env::var_os("RICHER_WEB_BIN");
        // stale override -> usage error 2 (fail loud, no JS fallback)
        std::env::set_var("RICHER_WEB_BIN", "/definitely/not/here");
        assert_eq!(run_cli(&["web".to_string()]), 2);
        // valid override -> spawn and propagate child exit code
        std::env::set_var("RICHER_WEB_BIN", &script);
        assert_eq!(run_cli(&["web".to_string()]), 7);
        // --help handled locally without spawning
        assert_eq!(run_cli(&["web".to_string(), "--help".to_string()]), 0);
        // collector is explained and rejected, never dispatched
        assert_eq!(run_cli(&["collector".to_string()]), 2);

        match prev {
            Some(v) => std::env::set_var("RICHER_WEB_BIN", v),
            None => std::env::remove_var("RICHER_WEB_BIN"),
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
