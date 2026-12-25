//! Unified Rust CLI library (M0 skeleton + M1 parity drivers + M2 backtest).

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
pub mod tools_json;
pub mod wallet_profiles;

use std::process::ExitCode;

pub fn usage() -> String {
    [
        "richer 0.1.0 — richer-js Rust backend migration",
        "",
        "用法: richer <subcommand> [args...]",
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
        "  engine -e <id> [...]     虚拟/实盘交易引擎（M5：DB/策略包/锁/状态；live 需 --approve-live）\n  run-engine -e <id>       虚拟引擎别名（等价 run-engine.js；拒绝 live）",
        "  collector                实时采集器（M4 接入）",
        "  web                      Web 后端（M6 接入）",
        "  parity                   JS↔Rust 对拍工具（M1+ 接入）",
        "  status                   打印迁移骨架状态",
    ]
    .join("\n")
}

pub fn status_json() -> serde_json::Value {
    serde_json::json!({
        "name": "richer-cli",
        "version": env!("CARGO_PKG_VERSION"),
        "migrationStage": "M3-real-transport-write",
        "subcommands": [
            "backtest", "build-wallet-profiles", "scan-unknown-factors",
            "cheat-regression", "golden-dog-miss", "build-token-profiles",
            "build-gmgn-wallet-profiles", "gmgn-wallet-profiles", "gmgn-token-forensics", "exp-types",
            "exp-window", "buy-point", "strategy", "clone-experiment", "noconv-tokens",
            "exp-cleanup", "backtest-token-case", "build-sybil-clusters",
            "build-machine-wallets-roster", "scan-copy-trade-clusters", "daily-parse", "case-sync", "engine", "run-engine", "collector", "web",
            "parity condition", "parity condition-bench",
            "condition", "condition-bench", "parity", "status"
        ],
        "note": "M1-T1 ConditionEvaluator drivers + M2-T1 config/Gate0/coverage + M2-T8 runner core / backtest production wiring (PostgREST tick/metadata/write/stats) + M3 tools real PostgREST read/write gateways (service key; clone/strategy repo/case-sync/backtest-token-case create/exp-cleanup writes wired; see docs/rust-migration/specs/tools/analysis-tools.md §9) implemented",
    })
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
            "collector",
            "web",
            "parity",
            "parity condition",
            "parity condition-bench",
            "condition",
        ] {
            assert!(u.contains(c), "usage 缺 {c}");
        }
    }
}
