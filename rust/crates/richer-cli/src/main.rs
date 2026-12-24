//! Unified Rust CLI entrypoint (M0 skeleton + M1 parity drivers).

mod condition;

use std::process::ExitCode;

fn usage() -> String {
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
        "  backtest                 回测引擎（M2 接入）",
        "  engine                   虚拟/实盘交易引擎（M5 接入）",
        "  collector                实时采集器（M4 接入）",
        "  web                      Web 后端（M6 接入）",
        "  parity                   JS↔Rust 对拍工具（M1+ 接入）",
        "  status                   打印迁移骨架状态",
    ]
    .join("\n")
}

fn status() -> ExitCode {
    let s = serde_json::json!({
        "name": "richer-cli",
        "version": env!("CARGO_PKG_VERSION"),
        "migrationStage": "M1",
        "subcommands": [
            "backtest", "engine", "collector", "web",
            "parity condition", "parity condition-bench",
            "condition", "condition-bench", "parity", "status"
        ],
        "note": "M1-T1 ConditionEvaluator CLI drivers implemented; other subcommands land in M2-M6",
    });
    println!("{s}");
    ExitCode::SUCCESS
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match args.first().map(String::as_str) {
        Some("status") => return status(),
        Some("--help" | "-h" | "help") | None => {
            println!("{}", usage());
            0
        }
        Some("condition") => condition::run_batch(),
        Some("condition-bench") => condition::run_bench(),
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
    };
    ExitCode::from(code as u8)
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
