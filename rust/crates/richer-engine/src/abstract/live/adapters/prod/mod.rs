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
pub mod gate;
pub mod postgrest;
pub mod postgrest_repos;
pub mod signer;
pub mod system;
pub mod trader_factory;

pub use chain::{HttpChainRpc, RpcPriceOracle, PCS_V2_ROUTER, USDT, WBNB};
pub use signer::{Secp256k1WalletFactory, SignerWallet};
pub use curl_http::{
    build_curl_args, build_curl_config, check_curl_available, curl_config_quote, parse_curl_stdout,
    run_curl_raw, write_curl_config_file, CurlConfigFile, RawHttpResponse, RawHttpTransport,
    SafeCurlTransport,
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
    UnavailableExternalMarketFactory, WSS_TRANSPORT_UNAVAILABLE,
};
pub use trader_factory::{ProdTraderAdapter, ProdTraderFactory};
