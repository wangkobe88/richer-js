//! richer-core: shared types, canonical JSON comparison, decimal/time/error primitives.
//! M0 foundation crate — see `docs/rust-migration/README.md`.

pub mod compare;
pub mod decimal;
pub mod error;
pub mod time;
pub mod types;

pub use error::{RicherError, RicherResult};
