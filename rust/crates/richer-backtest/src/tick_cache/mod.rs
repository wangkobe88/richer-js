//! BacktestTickCache: pure codec (S1), atomic file store (S2), state machine (S3),
//! sidecar derivation/validation, and engine source seams (S4, see `tick_source`).

pub mod codec;
pub mod sidecar;
pub mod state;
pub mod store;

pub use codec::{
    addr_digest, graduation_filename, platform_key, token_meta_filename, CACHE_VERSION,
    DEFAULT_REL_CACHE_DIR, DELTA_COMPACTION_ROWS, DRAIN_THRESHOLD_BYTES, TICK_SELECT_COLUMNS,
};
pub use state::{
    CacheSource, FetchOutcome, GetOrFetchArgs, TickCache, TickSource, TAG as TICK_CACHE_LOG_TAG,
};
