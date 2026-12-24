//! Shared wallet-profile / TPA-profile constants (single source of truth).
//!
//! `HIGH_FREQ_THRESHOLD` is the Lead-ruled single landing spot (2026-12-24):
//! `richer_core::wallet_profile::HIGH_FREQ_THRESHOLD` (`usize = 200`);
//! `richer-analysis` wallet / TPA profile modules must reference this constant
//! and must not duplicate the literal.

/// Wallet is considered high-frequency when it traded at least this many distinct tokens.
/// JS source: `scripts/shared/wallet-category.js` `HIGH_FREQ_THRESHOLD = 200`.
pub const HIGH_FREQ_THRESHOLD: usize = 200;

/// Stall sell leg signature factor (`stall-sell-leg.js` / FA factor key).
/// Single source of truth for `richer-analysis` (no literal duplication).
pub const STALL_SIGNATURE_FACTOR: &str = "idleSecSinceLastSubstantialTick";

/// Premise-fail sell leg factor (`entry-premise.js` / FA factor key).
/// Single source of truth for `richer-analysis` (no literal duplication).
pub const PREMISE_FAIL_FACTOR: &str = "entryPremiseFailed";
