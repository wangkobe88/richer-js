//! T4h `bpHolderConcentration` judge adapter: thin re-export of the single
//! source of truth in `richer_core::fa_shared_constants` (core spec §10).
//! Never duplicate the judge logic here.

pub use richer_core::fa_shared_constants::{
    judge_holder_concentration, HolderConcentrationJudgment, HolderConcentrationTrace,
    HOLDER_CLUSTER_MIN_CIRC_PCT, HOLDER_LAYER_MIN_MID_WALLETS, HOLDER_LAYER_MIN_WALLETS,
    HOLDER_PRICE_EXEMPT_MAX_VS_LAUNCH_PCT, HOLDER_SOLO_MAX_HOLDERS, HOLDER_SOLO_MIN_BUYERS,
    HOLDER_SOLO_TOP1_PCT, HOLDER_STRONG_TOP1_PCT, HOLDER_STRONG_TOP2_PCT,
    HOLDER_STRONG_TOP3_PCT, HOLDER_WEAK_TOP1_PCT, HOLDER_WEAK_TOP2_PCT, LEVEL_BUCKETS,
};

/// Convenience: the judge's `.level` (0–3 / null), matching the JS FA
/// projection `judgeHolderConcentration(...).level`.
pub fn judge_holder_concentration_level(
    anchors: Option<&serde_json::Value>,
    current_vs_launch_pct: Option<&serde_json::Value>,
) -> Option<i32> {
    judge_holder_concentration(anchors, current_vs_launch_pct).level
}
