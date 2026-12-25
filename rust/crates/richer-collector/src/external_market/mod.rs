//! External-market pure logic (M4):
//! chain-configs, swap-decoder, pool-discovery, ankr-ws-client, watcher.
//! Engine wiring lives in M5 (`richer-engine`); pure contract helpers are
//! exposed here where useful for parity tests.

pub mod ankr_ws_client;
pub mod chain_configs;
pub mod external_market_watcher;
pub mod pool_discovery;
pub mod prod;
pub mod swap_decoder;
pub mod u256;
pub mod wiring;

pub use chain_configs::{BSC, NATIVE_TOKEN_ADDRESS};
pub use swap_decoder::PoolInfo;
pub use u256::{I256, U256};
