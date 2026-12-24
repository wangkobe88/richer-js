//! `backfill-token-creates` CLI thin shell (spec §10.6).
//!
//! Reuses production `run_backfill_cli_capture` + `CurlRpc`/`SupabaseDbClient`
//! adapters (system curl transport; no extra offline cargo dependencies).

use std::rc::Rc;

use richer_collector::adapters::{
    default_rpc_url, env_with_dotenv, BlockingSleeper, CurlRpc, RealClock, SupabaseDbClient,
};
use richer_collector::cli::run_backfill_cli_capture;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let env = env_with_dotenv();
    // Parse validation first so malformed args don't require transports/env.
    if let Err(msg) = richer_collector::cli::parse_args(&args) {
        eprintln!("{}", msg);
        std::process::exit(1);
    }
    let db = match SupabaseDbClient::from_env(&env) {
        Ok(d) => d,
        Err(msg) => {
            eprintln!("FATAL Error: {}", msg);
            std::process::exit(1);
        }
    };
    let mut rpc = CurlRpc::new(&default_rpc_url(&env));
    let mut db = db;
    let clock = Rc::new(RealClock::new());
    let sleeper = BlockingSleeper {
        clock: Rc::clone(&clock),
    };
    let cap = run_backfill_cli_capture(&args, &mut rpc, &mut db, &env, &sleeper, clock.as_ref());
    for line in cap.stdout_lines {
        println!("{}", line);
    }
    for line in cap.stderr_lines {
        eprintln!("{}", line);
    }
    std::process::exit(cap.exit_code);
}
