//! `backfill-token-creates` CLI thin shell (spec §10.6).
//!
//! Argument validation follows the JS CLI contract. The real network / PostgREST
//! transport adapter is not available in this offline workspace (no reqwest /
//! tokio dependencies reviewed yet); inject transports via `richer_collector::cli`.

use richer_collector::cli::parse_args;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match parse_args(&args) {
        Err(msg) => {
            eprintln!("{}", msg);
            std::process::exit(1);
        }
        Ok(parsed) => {
            eprintln!(
                "backfill-token-creates: 参数校验通过 (blocks {}→{}, platforms={:?}, dry={})，但离线构建缺少 HTTP/DB 传输适配器（reqwest/tokio 依赖未引入）；请使用 richer_collector::cli::run_backfill_cli 注入传输",
                parsed.from_block, parsed.to_block, parsed.platforms, parsed.dry
            );
            std::process::exit(1);
        }
    }
}
