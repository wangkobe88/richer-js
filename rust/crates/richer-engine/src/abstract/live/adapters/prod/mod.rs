//! Production factories/adapters for the M5 engine ports.
//!
//! - `curl_http`: safe `curl -K` 0600 HTTP transport (secrets never in argv).
//! - `postgrest` / `postgrest_repos`: PostgREST client + repository traits.
//! - `chain`: JSON-RPC `ChainRpc` + PCS V2 `PriceOracle`.
//! - `signer`: pure-Rust secp256k1 `WalletFactory` / `Wallet` (EIP-155 legacy
//!   signing; no external crypto crate).
//! - `trader_factory`: `TraderFactory` bridging `traders::{FourMeme,Flap,PCS}`.
//! - `gate`: M3 gate services (`AnalysisGateServices`).
//! - `system`: OS clock/ids/env/fs/probe/lock/logger/Telegram/sinks.
//!
//! `richer-engine` stays free of async/network crates; production network I/O
//! is delegated to the system `curl` binary with secrets in a `0600` config.

pub use richer_supabase::{HttpRequest, SupabaseConfig};

pub mod analysis_db;
pub mod chain;
pub mod curl_http;
pub mod external_market;
pub mod gate;
pub mod postgrest;
pub mod postgrest_repos;
pub mod signer;
pub mod system;
pub mod trader_factory;

pub use chain::{HttpChainRpc, RpcPriceOracle, PCS_V2_ROUTER, USDT, WBNB};
pub use signer::{Secp256k1WalletFactory, SignerWallet};
pub use curl_http::{
    build_curl_args, build_curl_config, check_curl_available, curl_config_quote,
    curl_failure_message, parse_curl_stdout, run_curl_raw, write_curl_config_file, CurlConfigFile,
    RawHttpResponse, RawHttpTransport, SafeCurlTransport,
};
pub use analysis_db::{AnalysisDbAdapter, PARTICIPANT_PROFILE_COLUMNS};
pub use gate::{
    build_production_gate_services, build_production_gate_services_with_db, GateModuleFlags,
    ProdGateServicesFactory,
};
pub use postgrest::{
    build_count_head_request, build_mutation_request, build_select_request, clean_select_columns,
    encode_q, filters_from_json, parse_content_range_count, PgFilter, PostgrestStore, SelectSpec,
};
pub use system::{
    CurlTelegramHttp, EngineLockManager, ProdAlertSink, ProdEventSink, StdConsole, StdEnvConfig,
    StdFileSystem, StdLogger, StdProcessProbe, StdRosterLoader, StdThreeArgLogger,
    SystemEngineClock, SystemIdGenerator, SystemLiveClock, SystemSleeper,
    UnavailableExternalMarketFactory, COLLECTOR_HOST_DB_CONFIG_ERROR,
    ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE, WSS_TRANSPORT_UNAVAILABLE,
};
pub use richer_collector::collector_host::{
    CollectorRuntime as ProdCollectorRuntime, EventWriterHandle as ProdEventWriterHandle,
    RuntimeDeps as ProdCollectorRuntimeDeps, SharedDbClient as ProdSharedDbClient,
};
pub use trader_factory::{ProdTraderAdapter, ProdTraderFactory};
pub use external_market::{
    collector_env_from_std, watcher_config_from_external_market, EngineProdExternalMarketWatcher,
    ProdExternalMarketFactory, WatcherClockFromEngine,
};

/// Production startup preflight for the M4 network adapters (safe curl +
/// strict openssl s_client). Not called on `--dry-run` (zero-spawn contract).
pub fn check_production_network_prereqs() -> Result<(), String> {
    check_curl_available()?;
    richer_collector::ws_transport::check_openssl_available()?;
    Ok(())
}
