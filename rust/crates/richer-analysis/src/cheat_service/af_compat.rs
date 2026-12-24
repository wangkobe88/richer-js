//! Compatibility seam for the AF3 judge + `actFrontRoute`.
//!
//! The authoritative AF3 rule table (`act_judge.rs` / `act_front.rs`) is owned
//! by `factor-checks.md` §3.5 and lives in `crate::factor_checks`. This module
//! re-exports those symbols (single owner; no duplicated rule table).
pub use crate::factor_checks::act_front::{
    act_front_route, AF_REJECT_PATHS, AF_SKIP_CHEAT_PATHS,
};
pub use crate::factor_checks::act_judge::{
    judge_act_front_factor, judge_act_front_factor_full, judge_act_level,
    judge_stall_burst_wave, ACT_JUDGE_VERSION, BURST_WAVE_AVG_MIN_BNB, BURST_WAVE_MAX_SEC_SINCE_END,
    BURST_WAVE_MIN_BNB,
};
