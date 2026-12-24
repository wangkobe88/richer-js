//! `factor-responders.js` (CF1 / AF3 / BPF3) — factor-generation responders.
//!
//! Pure projections over cheat-grade/cheat-result-mapper and act-judge. No DB,
//! network, or clock. Re-exports the AF3 judge wrappers owned by `act_judge`.

use richer_strategy::JsVal;

use crate::cheat_grade::{grade_observation, levels_from_observation, CHEAT_RULESET_IDS};
use crate::cheat_result_mapper::{EXT_PHENOMENON_IDS, PHENOMENON_IDS};
use crate::engine_contract::JsThrowError;
use crate::factor_checks::act_judge;

pub const CHEAT_FACTOR_VERSION: &str = "CF1";
pub const ACT_FRONT_FACTOR_VERSION: &str = "AF3";
pub const BUY_POINT_FACTOR_VERSION: &str = "BPF3";
/// Historical Jev question-set version (metadata/audit only).
pub const BUY_POINT_QUESTIONS_VERSION: &str = "BP69";
pub const BUY_POINT_QUESTION_IDS: [&str; 3] = [
    "market_pattern",
    "entry_shape",
    "holder_concentration",
];

/// `factorModel(version)` → `factor@<version>`.
pub fn factor_model(version: &str) -> String {
    format!("factor@{}", version)
}

/// `buildFactorObservation(levels = {}, anchors = null)`.
pub fn build_factor_observation(levels: &JsVal, anchors: &JsVal) -> JsVal {
    let lv = if levels.js_truthy() {
        levels.clone()
    } else {
        JsVal::object()
    };
    let phen = |id: &str| match lv.prop(id) {
        JsVal::Undefined | JsVal::Null => JsVal::Null,
        other => other,
    };
    let phenomena = JsVal::object_from(
        PHENOMENON_IDS
            .iter()
            .map(|id| ((*id).to_string(), phen(id)))
            .collect(),
    );
    let ext_levels = JsVal::object_from(
        EXT_PHENOMENON_IDS
            .iter()
            .map(|id| ((*id).to_string(), phen(id)))
            .collect(),
    );
    let activity = {
        let a = lv.prop("activity_level");
        if a.js_truthy() {
            JsVal::object_pairs([("bucket", a), ("prob", JsVal::Null)])
        } else {
            JsVal::Null
        }
    };
    let anchors_v = if anchors.js_truthy() {
        anchors.clone()
    } else {
        JsVal::object()
    };
    JsVal::object_pairs([
        ("phenomena", phenomena),
        ("extLevels", ext_levels),
        ("activityLevel", activity),
        ("bundledDominance", JsVal::Null),
        ("anchors", anchors_v),
    ])
}

/// `cheatFactorLevels(_snapshot = null)` → `{}`.
pub fn cheat_factor_levels(_snapshot: &JsVal) -> JsVal {
    JsVal::object()
}

/// `judgeCheatFactor(snapshot = null, opts = {})`.
pub fn judge_cheat_factor(
    snapshot: &JsVal,
    opts: &JsVal,
) -> Result<JsVal, JsThrowError> {
    let obs = build_factor_observation(&cheat_factor_levels(snapshot), &JsVal::Null);
    // obs.grade / gradeReasons / gradeVersion are written onto obs (not in final output).
    let mut obs_entries = obs.own_entries();
    let graded = grade_observation(&obs, &JsVal::object())?;
    obs_entries.push(("grade".to_string(), graded.prop("grade")));
    obs_entries.push(("gradeReasons".to_string(), graded.prop("reasons")));
    obs_entries.push(("gradeVersion".to_string(), graded.prop("version")));
    let obs = JsVal::object_from(obs_entries);

    if matches!(opts, JsVal::Null) {
        return Err(JsThrowError::type_error(
            "Cannot read properties of null (reading 'ruleset')".to_string(),
        ));
    }
    let opts_ref = if matches!(opts, JsVal::Undefined) {
        JsVal::object()
    } else {
        opts.clone()
    };
    let ruleset_v = opts_ref.prop("ruleset");
    let valid_ruleset = match &ruleset_v {
        JsVal::String(s) if CHEAT_RULESET_IDS.contains(&s.as_str()) => Some(s.clone()),
        _ => None,
    };
    let ruleset = valid_ruleset.clone().unwrap_or_else(|| "g23".to_string());
    let (gate_grade, gate_reasons) = if ruleset == "g23" {
        (graded.prop("grade"), graded.prop("reasons"))
    } else {
        let ex = JsVal::object_pairs([("ruleset", JsVal::str(ruleset.clone()))]);
        let g = grade_observation(&obs, &ex)?;
        (g.prop("grade"), g.prop("reasons"))
    };
    let lv = levels_from_observation(&obs, &JsVal::object());
    let mut out: Vec<(String, JsVal)> = vec![
        ("status".to_string(), JsVal::str("analyzed")),
        ("grade".to_string(), gate_grade),
        ("reasons".to_string(), gate_reasons),
    ];
    if ruleset != "g23" {
        out.push(("rawGrade".to_string(), graded.prop("grade")));
        out.push(("ruleset".to_string(), JsVal::str(ruleset)));
    }
    out.push(("levels".to_string(), lv.prop("levels")));
    out.push(("buckets".to_string(), lv.prop("buckets")));
    out.push(("anchors".to_string(), lv.prop("anchors")));
    out.push((
        "model".to_string(),
        JsVal::String(factor_model(CHEAT_FACTOR_VERSION)),
    ));
    Ok(JsVal::object_from(out))
}

/// `judgeActFrontFactorFull(snapshot = null)` — owned by `act_judge.rs`.
pub fn judge_act_front_factor_full(snapshot: &JsVal) -> JsVal {
    act_judge::judge_act_front_factor_full(snapshot)
}

/// `judgeActFrontFactor(snapshot = null)` — four-key wrapper.
pub fn judge_act_front_factor(snapshot: &JsVal) -> JsVal {
    act_judge::judge_act_front_factor(snapshot)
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

/// Convenience `judgeCheatFactor()` with defaults (service factor gate).
pub fn judge_cheat_factor_default() -> Result<JsVal, JsThrowError> {
    judge_cheat_factor(&JsVal::Null, &JsVal::Undefined)
}

/// `buildFactorObservation()` argument helper for fixtures/services.
pub fn build_factor_observation_args(levels: Option<&JsVal>, anchors: Option<&JsVal>) -> JsVal {
    let lv = levels.cloned().unwrap_or(JsVal::Undefined);
    let an = anchors.cloned().unwrap_or(JsVal::Null);
    build_factor_observation(&lv, &an)
}

