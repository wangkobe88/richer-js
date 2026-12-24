//! Buy-point factor-generation responder (`src/market-analysis/factor-responders.js`, BPF3).
//!
//! BPF3 answers no dimension questions: `answers={}`; the only BP code gate is the
//! stuffing gate inside the service/mapper chain. Pure projection, no snapshot use.

use richer_strategy::JsVal;

pub const BUY_POINT_FACTOR_VERSION: &str = "BPF3";
/// Historical Jev question-set version (metadata/audit only; text not migrated).
pub const BUY_POINT_QUESTIONS_VERSION: &str = "BP69";
/// Active question ids (market_pattern / entry_shape / holder_concentration).
pub const BUY_POINT_QUESTION_IDS: [&str; 3] =
    ["market_pattern", "entry_shape", "holder_concentration"];

/// `factorModel(version)`.
pub fn factor_model(version: &str) -> String {
    format!("factor@{}", version)
}

/// `answerBuyPointQuestions(_snapshot = null)` — constant BPF3 projection.
pub fn answer_buy_point_questions(_snapshot: &JsVal) -> JsVal {
    JsVal::object_pairs([
        ("answers", JsVal::object()),
        (
            "model",
            JsVal::String(factor_model(BUY_POINT_FACTOR_VERSION)),
        ),
        ("usage", JsVal::Null),
    ])
}
