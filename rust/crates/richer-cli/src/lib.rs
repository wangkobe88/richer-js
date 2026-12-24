//! Unified Rust CLI library (M0 skeleton + M1 parity drivers + M2 backtest).

pub mod backtest;
pub mod condition;
pub mod instance_lock;
pub mod logger;
pub mod runner;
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
        "  backtest -e <id> [--force]  回测单任务入口（M2-T8 / R5；引擎主循环 T2-T7/T9 待 M3/M5）",
        "  build-wallet-profiles [--threshold N] [--days N] [--dry-run] [--resume]",
        "                           离线钱包画像构建（W6 CLI 编排；DB 网关由宿主注入，二进制占位 fail-loud）",
        "  engine                   虚拟/实盘交易引擎（M5 接入）",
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
        "migrationStage": "M2-batch2",
        "subcommands": [
            "backtest", "build-wallet-profiles", "engine", "collector", "web",
            "parity condition", "parity condition-bench",
            "condition", "condition-bench", "parity", "status"
        ],
        "note": "M1-T1 ConditionEvaluator drivers + M2-T1 config/Gate0/coverage + M2-T8 runner core / backtest entry implemented; BacktestEngine T2-T7/T9 pending M3/M5",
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
        Some("start-experiment") => {
            // Alias kept for symmetry with `main.js start-experiment`; supports
            // -e/--experiment-id and --force.
            backtest::run_backtest_cli(&args[1..])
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
