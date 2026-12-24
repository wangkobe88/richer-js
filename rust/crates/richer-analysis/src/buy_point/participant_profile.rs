//! Participant profile (T193 v2 observation segment, PP1).
//!
//! Pure functions live in `sell_side::participant_profile` (shared single source);
//! this module re-exports them under the buy-point surface.

pub use crate::sell_side::participant_profile::{
    aggregate_participant_profile, select_top_buyers, select_top_buyers_json,
    BOT_TAGS, DEFAULTS_MIN_BUY_BNB, DEFAULTS_TOP_N, PARTICIPANT_PROFILE_VERSION,
    SMALL_LOSER_MIN_USD, YOUNG_MAX_AGE_DAYS,
};
