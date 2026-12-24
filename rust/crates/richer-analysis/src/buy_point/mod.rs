//! M3 buy-point-analysis (buy-point-snapshot / result-mapper / BuyPointCheckService /
//! participant-profile / BP gate-layer side / retained judges).
//!
//! Semantic spec: `docs/rust-migration/specs/richer-analysis/buy-point-analysis.md`
//! (r2, baseline `093732b3`). Pure functions; clock/DB/IO injected via traits.
//! Jev v1 / state-builder / legacy chain are intentionally not migrated (Lead Gate 0).

pub mod gate_layer;
pub mod judges;
pub mod mapper;
pub mod participant_profile;
pub mod primitives;
pub mod responder;
pub mod service;
pub mod snapshot;
pub mod state_builder;

pub use crate::engine_contract::JsThrowError as BpError;
