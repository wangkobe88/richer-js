//! Unified Rust CLI entrypoint (bin: richer-cli). Subcommand dispatch lives in
//! `richer_cli::run_cli` so integration tests can exercise it directly.

fn main() -> std::process::ExitCode {
    richer_cli::run_main()
}
