//! O-2 wallet profile builder / observable features / wallet scorer modules.
//! Spec: `docs/rust-migration/specs/richer-analysis/wallet-profile-scoring.md` (r2).

pub mod bad_action_human;
pub mod classifier;
pub mod cli_pure;
pub mod constants;
pub mod observable;
pub mod profile_builder;
pub mod scorer;
pub mod tpa_adapter;

pub use constants::HIGH_FREQ_THRESHOLD;
