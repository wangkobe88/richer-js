//! Read-only GMGN `GET /v1/user/wallet_stats` smoke CLI (M3 evidence tool;
//! NOT part of the production CLI surface).
//!
//! Uses the production `CurlGmgnTransport` (safe `curl -K` 0600 config,
//! Normal Auth `X-APIKEY` header, 429 retry semantics) through
//! `richer_cli::gmgn_readonly_smoke`, requests one wallet once and prints a
//! sanitized summary (base host, masked wallet, request shape, HTTP status,
//! response field shape, timing). Zero side effects: no DB, no orders, no
//! files written, no API key printed.
//!
//! Env: `GMGN_API_KEY` (process env wins over `<RJ_ROOT|cwd>/config/.env`,
//! shared dotenv parser), optional `GMGN_API_BASE_URL` (Rust-only seam,
//! default `https://openapi.gmgn.ai`).
//!
//! Exit codes: 0 = HTTP success with JSON `code` 0 / "0"; 1 = request/response
//! failure or missing key; 2 = CLI/config error.

use std::io::Write;
use std::process::ExitCode;

use richer_cli::gmgn_client::{resolve_gmgn_base_url, CurlGmgnTransport};
use richer_cli::gmgn_readonly_smoke::run_smoke_cli_with;
use richer_cli::gmgn_wallet_profiles::resolve_gmgn_api_key;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let api_key = resolve_gmgn_api_key();
    let base_url = resolve_gmgn_base_url();
    let outcome = run_smoke_cli_with(&args, api_key, base_url, CurlGmgnTransport::new);
    print!("{}", outcome.stdout);
    eprint!("{}", outcome.stderr);
    let _ = std::io::stdout().flush();
    let _ = std::io::stderr().flush();
    let code = if outcome.exit_code >= 0 && outcome.exit_code <= 255 {
        outcome.exit_code as u8
    } else {
        1
    };
    ExitCode::from(code)
}
