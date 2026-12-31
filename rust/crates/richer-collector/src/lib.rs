//! richer-collector — M4 collector core (fourmeme/flap ankr WSS + SenderResolver
//! + WssEventWriter + TokenCreate backfill).
//!
//! Behavior spec: `docs/rust-migration/specs/richer-collector/collector-core.md` r2.

pub mod abi;
pub mod adapters;
pub mod ankr_readonly_smoke;
pub mod cli;
pub mod collector;
pub mod collector_host;
pub mod config;
pub mod event_decode;
pub mod external_market;
pub mod external_watcher_smoke;
pub mod external_trailing_exit;
pub mod quote_map;
pub mod quote_rate;
pub mod rpc;
pub mod router_events;
pub mod sender_resolver;
pub mod sinks;
pub mod tax_profile;
pub mod tick_ring;
pub mod timer_trace;
pub mod token_create_backfill;
pub mod topic0;
pub mod types;
pub mod ws_protocol;
pub mod ws_transport;
pub mod wss_event_writer;

pub const CRATE_NAME: &str = "richer-collector";
pub const MIGRATION_STATUS: &str = "M4";

pub use collector::{resolve_collector_platforms, Collector, CollectorDeps};
pub use config::{CollectorConfig, EnvConfig, Platform, SenderResolveConfig};
pub use sender_resolver::{resolve_ankr_http_url_from_env, SenderResolver, KIND_EOA};
pub use wss_event_writer::{WssEventWriter, WssEventWriterConfig};
