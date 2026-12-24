//! richer-analysis — M3: TPA gate / sell gate layer / sell-side analysis helpers /
//! buy-point analysis (snapshot, mapper, service, participant profile, gate-layer BP,
//! retained judges) + cheat-snapshot pure core.
//!
//! Semantic spec: `docs/rust-migration/specs/richer-analysis/tpa-sell-gate.md`
//! (baseline `093732b3`). Pure functions; clock/DB/builder/scorer are injected
//! via traits in `tpa_io`. No DB/network/system-clock in pure paths.

pub const CRATE_NAME: &str = "richer-analysis";

pub mod buy_point;
pub mod case_collection;
pub mod buy_point_lib;
pub mod cheat_grade;
pub mod cheat_regression_lib;
pub mod cheat_result_mapper;
pub mod cheat_service;
pub mod cheat_shadow_judge;
pub mod cheat_snapshot;
pub mod cheat_state_builder;
pub mod copy_scan;
pub mod engine_contract;
pub mod factor_checks;
pub mod factor_sell_filter;
pub mod golden_dog_lib;
pub mod jstime;
pub mod jsutil;
pub mod participant_profile;
pub mod roster;
pub mod sell_gate_layer;
pub mod sell_point_classifier;
pub mod sell_side;
pub mod strategy_library;
pub mod tpa_conviction;
pub mod tpa_gate;
pub mod tpa_gate_layer;
pub mod tpa_io;
pub mod tpa_service;
pub mod token_classifier;
pub mod v8_sort;
pub mod wallet;
