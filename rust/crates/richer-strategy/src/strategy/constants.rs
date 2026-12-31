//! Baseline constants and factor key-set providers (single source for validation).

use crate::js_value::FactorKeySet;

include!("constants_generated.rs");

/// `SIGNAL_GATE_BP_LEVELS` export (order fixed).
pub const SIGNAL_GATE_BP_LEVELS: &[&str] = &["good", "neutral", "poor", "insufficient"];

/// `SELL_DEBOUNCE_KEYS` export (order = error/display/normalization order).
pub const SELL_DEBOUNCE_KEYS: &[&str] = &["debounceMs", "minTicks", "maxWaitMs"];

/// `SELL_PASS_GATE_IDS` export (`sell-gate-layer.js`).
pub const SELL_PASS_GATE_IDS: &[&str] = &["weak_zhuang"];

/// `SELL_POINT_TYPE_VERSION` (SPT8 baseline).
pub const SELL_POINT_TYPE_VERSION: &str = "SPT8";

/// `POINT_TYPE_VERSION` (PT333 baseline).
pub const POINT_TYPE_VERSION: &str = "PT333";

/// `FACTOR_PREBUY_VERSION` baseline.
pub const FACTOR_PREBUY_VERSION: &str = "FP183";
/// Factor-generation versions baseline.
pub const CHEAT_FACTOR_VERSION: &str = "CF1";
pub const ACT_FRONT_FACTOR_VERSION: &str = "AF3";
pub const BUY_POINT_FACTOR_VERSION: &str = "BPF3";

/// Jev-generation (`v1`) baseline version constants (for audit parity).
pub const CHEAT_QUESTIONS_VERSION: &str = "D3.81";
pub const ACT_FRONT_QUESTIONS_VERSION: &str = "AF1";
pub const BUY_POINT_QUESTIONS_VERSION: &str = "BP69";

/// Rust-only 税率因子键（与 `richer_fa::TAX_FACTOR_KEYS` 同步；JS 封存后新增，
/// 条件可用、不进 JS 490 键 probe/对拍宇宙）。
pub const TAX_FACTOR_KEYS: [&str; 5] = [
    "buyTaxBps",
    "sellTaxBps",
    "taxRoundTripBps",
    "isTaxToken",
    "protocolFeeBps",
];

pub fn fa_baseline_key_set() -> FactorKeySet {
    let mut set = FactorKeySet::from_strings(FA_BASELINE_FACTOR_IDS.iter().copied());
    for k in TAX_FACTOR_KEYS {
        set.insert_str(k);
    }
    set
}

pub fn pre_buy_baseline_key_set() -> FactorKeySet {
    FactorKeySet::from_strings(PRE_BUY_CONDITION_FACTOR_KEYS.iter().copied())
}

pub fn gmgn_baseline_key_set() -> FactorKeySet {
    FactorKeySet::from_strings(GMGN_CONDITION_FACTOR_KEYS.iter().copied())
}

/// `FactorBuilder.getAvailableFactorIds()` semantics: hardcoded 59 ∪ FA keys.
pub fn get_available_factor_ids_from(fa_keys: &FactorKeySet) -> FactorKeySet {
    let mut out = fa_keys.clone();
    for k in HARDCODED_AVAILABLE_FACTOR_IDS {
        out.insert_str(k);
    }
    out
}

/// Baseline `FactorBuilder.getAvailableFactorIds()` (490 keys).
pub fn get_available_factor_ids() -> FactorKeySet {
    get_available_factor_ids_from(&fa_baseline_key_set())
}

/// Full three-set bundle required by `validate_legs` / `validate_pack` (non-optional per Q27).
#[derive(Debug, Clone)]
pub struct FactorKeySets {
    pub fa: FactorKeySet,
    pub pre_buy: FactorKeySet,
    pub gmgn: FactorKeySet,
}

impl FactorKeySets {
    pub fn baseline() -> Self {
        Self {
            fa: get_available_factor_ids(),
            pre_buy: pre_buy_baseline_key_set(),
            gmgn: gmgn_baseline_key_set(),
        }
    }

    pub fn from_fa(fa: FactorKeySet) -> Self {
        Self {
            fa,
            pre_buy: pre_buy_baseline_key_set(),
            gmgn: gmgn_baseline_key_set(),
        }
    }
}

impl Default for FactorKeySets {
    fn default() -> Self {
        Self::baseline()
    }
}
