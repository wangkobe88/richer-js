//! Compatibility re-export. The authoritative gate-layer pure decision core is
//! owned by `factor_checks.md` §4 and lives in `crate::factor_checks::gate_layer`.
//! Kept as a re-export so existing BP/TPA/cheat consumers and tests stay intact
//! without a second implementation.
pub use crate::factor_checks::gate_layer::*;
