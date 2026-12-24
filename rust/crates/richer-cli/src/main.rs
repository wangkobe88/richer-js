//! Unified Rust CLI entrypoint (M0 skeleton).
//! Planned subcommands: engine / backtest / collector / web / parity.

use std::process::ExitCode;

fn usage() -> String {
    [
        "richer 0.1.0 — richer-js Rust backend migration (M0 skeleton)",
        "",
        "用法: richer <subcommand> [args...]",
        "",
        "规划中的子命令:",
        "  backtest   回测引擎（M2 接入）",
        "  engine     虚拟/实盘交易引擎（M5 接入）",
        "  collector  实时采集器（M4 接入）",
        "  web        Web 后端（M6 接入）",
        "  parity     JS↔Rust 对拍工具（M1+ 接入；M0 使用 scripts/rust-parity/compare.cjs）",
        "  status     打印迁移骨架状态",
    ]
    .join("\n")
}

fn status() -> ExitCode {
    let s = serde_json::json!({
        "name": "richer-cli",
        "version": env!("CARGO_PKG_VERSION"),
        "migrationStage": "M0",
        "subcommands": ["backtest", "engine", "collector", "web", "parity", "status"],
        "note": "M0 skeleton only; real subcommands land in M1-M6",
    });
    println!("{s}");
    ExitCode::SUCCESS
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("status") => status(),
        Some("--help" | "-h" | "help") | None => {
            println!("{}", usage());
            ExitCode::SUCCESS
        }
        Some(other) => {
            eprintln!("richer: 子命令 {other:?} 在 M0 尚未实现（见 --help）");
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usage_lists_planned_subcommands() {
        let u = usage();
        for c in ["backtest", "engine", "collector", "web", "parity"] {
            assert!(u.contains(c), "usage 缺 {c}");
        }
    }
}
