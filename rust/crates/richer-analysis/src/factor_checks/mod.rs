//! M3 factor-checks owner module (`docs/rust-migration/specs/richer-analysis/factor-checks.md`):
//! factor-pre-buy-check (FP183 119 gates / 120 arm codes / 117 explicit arms),
//! factor-responders (CF1 / AF3 / BPF3), AF3 act judge + actFrontRoute,
//! unified gate-layer decision core (GL2), retained judges.
//!
//! Cross-spec ownership:
//! - `module_registry` pure parsing + `resolve_strategy_pack` + runtime Gate 0
//!   live in `richer-strategy::strategy::{module_registry, pack, gate0}` (not copied here).
//! - `holder_concentration` lives in `richer-fa` / `richer-core::fa_shared_constants`.
//! - `act-stage` comes from `richer_core::fa_shared_constants`.
//!
//! Zero DB / network / system clock in pure paths. Jev v1 (narrative / gang) is
//! intentionally not migrated (Gate 0).

pub mod act_front;
pub mod act_judge;
pub mod arms;
pub mod eval;
pub mod gate_layer;
pub mod gates;
pub mod registry;
pub mod responders;
pub mod retained_judges;

pub use act_front::{
    act_front_route, act_front_route_default, af_reject_paths_jsval, af_skip_cheat_paths_jsval,
    is_af_reject_path, is_af_skip_cheat_path, AF_REJECT_PATHS, AF_SKIP_CHEAT_PATHS,
};
pub use act_judge::{
    judge_act_front_factor, judge_act_front_factor_full, judge_act_level, judge_act_level_checked,
    judge_stall_burst_wave, judge_stall_burst_wave_checked, lines_jsval, ACT_JUDGE_VERSION,
    LINES_ORDER,
};
pub use arms::{
    arm_dust_padded_crowd, arm_high_hold_holder_shrink, arm_mm_big_buyer_dumping,
    arm_prior_buyers_gone, arm_tiny_buy_crowd, burst_context_background_cold, eval_explicit_arm,
    holder_shrink_stats, judge_famous_danger, last_min_buy_stats_all, prior_buyers_stats,
    BURST_CONTEXT_PRESEG_MIN_BNB, BURST_CONTEXT_PRESEG_MIN_TICKS,
};
pub use eval::evaluate_factor_pre_buy;
pub use gates::{
    build_factor_gates, build_factor_gates_val, filter_arms_by_class, finalize_gate_rows,
    gate_activated,
};
pub use registry::{
    arm_codes, category_by_id_val, categories_val, factor_gate_category,
    factor_gate_category_val, gate_arm_codes_val, gate_codes, gate_row_order, gate_template,
    registry_order, strip_confirm_gate_skip_arms, ACTIVATION_ONLY_ARM_CODES,
    CONFIRM_GATE_SKIP_ARM_CODES, FACTOR_PREBUY_VERSION, GATE_ARM_CODES, GATE_ROW_ORDER,
    ONLY_HITS_ORDER, REGULAR_ARM_CODES,
};
pub use responders::{
    answer_buy_point_questions, build_factor_observation, cheat_factor_levels, factor_model,
    judge_cheat_factor, judge_cheat_factor_default, ACT_FRONT_FACTOR_VERSION,
    BUY_POINT_FACTOR_VERSION, CHEAT_FACTOR_VERSION,
};
pub use retained_judges::{judge_crash_form, judge_crash_numeric, judge_malicious_dump};
pub use richer_strategy::strategy::constants::{
    ACT_FRONT_QUESTIONS_VERSION, CHEAT_QUESTIONS_VERSION, POINT_TYPE_VERSION,
};
