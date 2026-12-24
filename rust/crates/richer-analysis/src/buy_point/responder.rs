//! Compatibility re-export. BPF3 responder is owned by `factor_checks.md`
//! and lives in `crate::factor_checks::responders` (single source).
pub use crate::factor_checks::responders::{
    answer_buy_point_questions, factor_model, BUY_POINT_FACTOR_VERSION, BUY_POINT_QUESTION_IDS,
    BUY_POINT_QUESTIONS_VERSION,
};
