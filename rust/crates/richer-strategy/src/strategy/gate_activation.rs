//! Point-type policy → unified gate-layer activation pure functions.
//!
//! Mirrors `src/trading-engine/core/gate-layer.js` `resolveGateActivation` / `gateUsage`
//! plus the unified (`_gateLayerUnified` v2) FP dispatch rules from
//! `AbstractTradingEngine._gateLayerEvaluate` and `factor-pre-buy-check.evaluateFactorPreBuy`
//! (`regularNeeded` / armed / additive / allow-with-regular-arms).
//! Zero DB / zero network / no clock.

use super::value::JsVal;

/// `CHEAT_RULESET_IDS` (`cheat-grade.js`, order fixed).
pub const CHEAT_RULESET_IDS: [&str; 3] = ["g23", "g23NoSlowGrind", "g23NoE"];

/// The only three regular-arm-chain codes (`GATE_ARM_CODES` complement of
/// `ACTIVATION_ONLY_ARM_CODES`): `fam_holding_thin`, `fam_holding_dumping`,
/// `holder_trend_loss`.
pub const REGULAR_ARM_CODES: [&str; 3] = [
    "fam_holding_thin",
    "fam_holding_dumping",
    "holder_trend_loss",
];

/// Known gate arm subcodes: frozen snapshot of JS `GATE_ARM_CODES` unique
/// subcodes (120) at baseline `093732b3`. `GATE_ARM_CODES` / arm predicates are
/// owned by `factor-pre-buy-check.js` (`analysis.factor-gates`); this snapshot
/// exists only so the pure policy model enforces the contract "arm codes not in
/// any `GATE_ARM_CODES` subcode set are harmless no-ops (never activate/block)".
/// When the analysis slice lands it may re-export/replace this list.
pub const KNOWN_GATE_ARM_SUBCODES: [&str; 120] = [
    "quiet_hold_post_bigbuy_churn_high", "quiet_hold_mcap_low", "quiet_hold_top2_concentrated", "hhr_weak_rebound_low",
    "organic_max_block_buy_wallets_low", "hhr_price_vs_mean180_low", "hmct_holders_ex_dust_low", "organic_dev_selfbuy_high",
    "confirm_age_stale", "epr_rebound_chase_5s_high", "mm_late_shape_broken", "mm_late_no_pit_drop",
    "epr_abs_max_block_buy_wallets_low", "epr_abs_mcap_from_peak_high", "epr_abs_fall_stale", "mm_early_fall_leg_stale",
    "mm_early_sellpoint_famous_sell_high", "crowd_buy_in", "fam_holding_thin", "fam_holding_dumping",
    "wash_wallet_cluster", "holder_trend_loss", "split_buy_mid", "gap_split_shape",
    "late_reheat", "rise_leg_absent", "spike_end_entry", "rise_leg_too_short",
    "rise_leg_start_high", "tiny_buy_crowd", "dust_padded_crowd", "launch_bundle_dom",
    "dev_unwound", "mm_heavy_sell_pressure", "mm_notorious_holder", "mm_giant_buy_block",
    "mm_double_giant_block", "mm_big_buyer_dumping", "prior_buyers_gone", "mm_pure_pair_share",
    "mm_fast_block_pull", "mm_pulse_leg", "mm_burst_then_dry", "mm_holder_stall",
    "high_hold_peak_dry", "high_hold_long_gap", "mm_multi_wallet_bundle", "high_hold_60s_band",
    "mm_exact_roundtrip", "mm_big_block_buy", "high_hold_mean180_premium", "mm_first_block_pump_fade",
    "mm_famous_heavy", "high_hold_machine_net_buy", "mm_early_high_ath", "mm_early_low_exact_sell",
    "market_newborn_hot", "high_hold_thin_roundtrip", "high_hold_thin_turnover", "high_hold_ma60_deep_fall",
    "high_hold_near_peak_high_cap", "high_hold_holder_shrink", "mm_thin_main_blocks", "mm_tail_quiet",
    "mm_low_block_liquidity", "mm_micro_bundle_streak", "mm_first_block_small_bundle", "mm_uniform_buy_amount",
    "mm_dev_partial_sell", "mm_no_buyer_after_first_wave", "mm_recent_block_rise", "mm_post_peak_dry",
    "mm_first_big_buy_blocks", "mm_first_big_buy_stale", "mm_launch_break_big_age", "mm_holder_recent4_no_growth",
    "mm_holder_fast_drawdown_rebound", "high_hold_gap90", "high_hold_launch_mcap_dump", "mm_holder_recent4_weak",
    "mm_top2_bundle_hold_low", "mm_machine_net_buy_heavy", "mm_early_real_holders_thin", "high_hold_sell_tick_heavy",
    "high_hold_act90_heavy", "mm_reg_blk_net_buy_weak", "mm_reg_act15s_overheated", "mm_reg_post_gap_buy_thin",
    "mm_early_wave_crowd", "mm_early_first_block_pump", "mm_early_weak_momentum", "mm_early_never_dipped_floor",
    "mm_early_low_block_net_buy", "mm_early_holders_crowded", "high_hold_anchor_whale_buy", "mm_late_weak_rebound_pit",
    "high_hold_net_buy_negative", "mm_early_post_peak_liq_high", "mm_early_micro_bundle_single", "mm_reg_effective_buyers_thin",
    "mm_early_block_liq_uniform", "mm_early_first_block_share_high", "high_hold_sybil_cluster_overhang", "high_hold_block_liquidity_heavy",
    "high_hold_burst_wave_sell_heavy", "mm_early_age_since_first_big_buy_recent", "mm_early_same_wallet_roundtrip", "mm_early_huge_block_buy",
    "mm_small_bundle_share_high", "mm_post_peak_small_buy_dominant", "epr_gmgn_crowd_high", "epr_launch_below_140",
    "epr_launch_above_240", "epr_lifetime_volume_high", "epr_first_block_pump", "mm_reg_launch_bundle_cluster_dom",
    "high_hold_launch_big_buy_thin", "high_hold_rise_concentration_low", "hmct_sybil_cluster_thin", "hmct_chg30_overextended",
];

/// True iff `code` is a known JS `GATE_ARM_CODES` subcode.
pub fn is_known_gate_arm_code(code: &str) -> bool {
    KNOWN_GATE_ARM_SUBCODES.contains(&code)
}

/// True iff `code` is a regular-arm-chain code (all other gate subcodes are
/// activation-only; unknown/inert codes are treated as activation-only so they
/// never block by themselves — harmless no-op contract).
pub fn is_regular_arm_code(code: &str) -> bool {
    REGULAR_ARM_CODES.contains(&code)
}

/// `resolveGateActivation(policy)` output (key order `fp,fpExempt,fpActiveArms,
/// tpa,af,cheat,cheatRuleset,bp`).
#[derive(Debug, Clone, PartialEq)]
pub struct GateActivation {
    /// `'skip'` | `'cheatOnly'` | `'all'`
    pub fp: String,
    pub fp_exempt: Vec<JsVal>,
    pub fp_active_arms: Vec<JsVal>,
    /// `'active'` | `'skip'`
    pub tpa: String,
    /// `'pass'` | `'active'`
    pub af: String,
    /// `'skip'` | `'active'`
    pub cheat: String,
    pub cheat_ruleset: String,
    /// `'skip'` | `'stuffingOnly'` | `'full'`
    pub bp: String,
}

impl Default for GateActivation {
    fn default() -> Self {
        // JS `resolveGateActivation(null)` / `{}` defaults.
        Self {
            fp: "all".to_string(),
            fp_exempt: Vec::new(),
            fp_active_arms: Vec::new(),
            tpa: "skip".to_string(),
            af: "active".to_string(),
            cheat: "active".to_string(),
            cheat_ruleset: "g23".to_string(),
            bp: "full".to_string(),
        }
    }
}

impl GateActivation {
    /// JS output object (insertion order `fp,fpExempt,fpActiveArms,tpa,af,cheat,
    /// cheatRuleset,bp`).
    pub fn to_js_val(&self) -> JsVal {
        let arr = |items: &[JsVal]| JsVal::array(items.to_vec());
        JsVal::object_pairs([
            ("fp", JsVal::str(self.fp.clone())),
            ("fpExempt", arr(&self.fp_exempt)),
            ("fpActiveArms", arr(&self.fp_active_arms)),
            ("tpa", JsVal::str(self.tpa.clone())),
            ("af", JsVal::str(self.af.clone())),
            ("cheat", JsVal::str(self.cheat.clone())),
            ("cheatRuleset", JsVal::str(self.cheat_ruleset.clone())),
            ("bp", JsVal::str(self.bp.clone())),
        ])
    }
}

fn prop_strict_str(v: &JsVal, expected: &str) -> bool {
    matches!(v, JsVal::String(s) if s == expected)
}

fn arm_array(v: &JsVal) -> Vec<JsVal> {
    match v {
        JsVal::Array(items) => items.as_ref().clone(),
        _ => Vec::new(),
    }
}

/// `resolveGateActivation(policy)`.
pub fn resolve_gate_activation(policy: &JsVal) -> GateActivation {
    // JS `const p = policy || {}` — falsy policy behaves as empty object.
    let empty = JsVal::object();
    let p: &JsVal = if policy.js_truthy() { policy } else { &empty };
    let arms_kind = p.prop("factorCheckArms");
    let fp = if prop_strict_str(&arms_kind, "skip") {
        "skip"
    } else if prop_strict_str(&arms_kind, "cheatOnly") {
        "cheatOnly"
    } else {
        "all"
    };
    let fp_exempt = arm_array(&p.prop("factorCheckArmExempt"));
    let fp_active_arms = arm_array(&p.prop("factorCheckArmActivate"));
    let tpa = if prop_strict_str(&p.prop("tpaCheck"), "active") {
        "active"
    } else {
        "skip"
    };
    let af = if prop_strict_str(&p.prop("actFront"), "pass") {
        "pass"
    } else {
        "active"
    };
    let cheat_val = p.prop("cheatCheck");
    let cheat = if prop_strict_str(&cheat_val, "skip") {
        "skip"
    } else {
        "active"
    };
    let cheat_ruleset = match &cheat_val {
        JsVal::String(s) if CHEAT_RULESET_IDS.contains(&s.as_str()) => s.clone(),
        _ => "g23".to_string(),
    };
    let bp_val = p.prop("buyPoint");
    let bp = if prop_strict_str(&bp_val, "skip") {
        "skip"
    } else if prop_strict_str(&bp_val, "stuffingOnly") {
        "stuffingOnly"
    } else {
        "full"
    };
    GateActivation {
        fp: fp.to_string(),
        fp_exempt,
        fp_active_arms,
        tpa: tpa.to_string(),
        af: af.to_string(),
        cheat: cheat.to_string(),
        cheat_ruleset,
        bp: bp.to_string(),
    }
}

/// `gateUsage(activation)` output (key order `fp,tpa,af,cheat,bp`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GateUsage {
    pub fp: bool,
    pub tpa: bool,
    pub af: bool,
    pub cheat: bool,
    pub bp: bool,
}

impl GateUsage {
    pub fn to_js_val(&self) -> JsVal {
        JsVal::object_pairs([
            ("fp", JsVal::Bool(self.fp)),
            ("tpa", JsVal::Bool(self.tpa)),
            ("af", JsVal::Bool(self.af)),
            ("cheat", JsVal::Bool(self.cheat)),
            ("bp", JsVal::Bool(self.bp)),
        ])
    }
}

/// `gateUsage(activation)` (pass `GateActivation::default()` for JS `{}`/null).
pub fn gate_usage(activation: &GateActivation) -> GateUsage {
    GateUsage {
        fp: !(activation.fp == "skip" && activation.fp_active_arms.is_empty()),
        tpa: activation.tpa == "active",
        af: activation.af != "pass",
        cheat: activation.cheat != "skip",
        bp: activation.bp != "skip",
    }
}

/// `gateUsage(activation)` with JS nullish activation (`{}` → all-true defaults
/// except tpa=false).
pub fn gate_usage_opt(activation: Option<&GateActivation>) -> GateUsage {
    match activation {
        Some(a) => gate_usage(a),
        None => gate_usage(&GateActivation::default()),
    }
}

/// Policy-referenced names that are not gate subcodes (inert / harmless).
pub const INERT_POLICY_ARM_CODES: [&str; 3] = ["act_low", "arb_bot_holdings", "oversell_residual"];

/// FP evaluation mode (`factorCheckArms` × `factorCheckArmActivate`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FpMode {
    /// `factorCheckArms === 'skip'` ∧ no explicit arms: whole FP gate skipped.
    Skip,
    /// `factorCheckArms === 'skip'` ∧ explicit arms: replace-style allow list.
    Armed,
    /// `factorCheckArms !== 'skip'` ∧ explicit arms: overlay on regular chain.
    Additive,
    /// `factorCheckArms === 'all'` ∧ no explicit arms.
    All,
    /// `factorCheckArms === 'cheatOnly'` ∧ no explicit arms.
    CheatOnly,
}

impl FpMode {
    pub fn label(&self) -> &'static str {
        match self {
            FpMode::Skip => "skip",
            FpMode::Armed => "armed",
            FpMode::Additive => "additive",
            FpMode::All => "all",
            FpMode::CheatOnly => "cheatOnly",
        }
    }
}

/// Four-mode classifier matching `_gateLayerEvaluate` dispatch.
pub fn fp_mode(activation: &GateActivation) -> FpMode {
    let has_arms = !activation.fp_active_arms.is_empty();
    match activation.fp.as_str() {
        "skip" => {
            if has_arms {
                FpMode::Armed
            } else {
                FpMode::Skip
            }
        }
        "cheatOnly" => {
            if has_arms {
                FpMode::Additive
            } else {
                FpMode::CheatOnly
            }
        }
        _ => {
            if has_arms {
                FpMode::Additive
            } else {
                FpMode::All
            }
        }
    }
}

/// FP call arguments the unified engine passes to `evaluateFactorPreBuy`
/// (`AbstractTradingEngine._gateLayerEvaluate` L2152-2163).
#[derive(Debug, Clone, PartialEq)]
pub struct FpEngineArgs {
    pub arm_class: Option<&'static str>,
    pub arm_exempt: Option<Vec<JsVal>>,
    pub arm_allow: Option<Vec<JsVal>>,
    pub arm_add: Option<Vec<JsVal>>,
    pub prune_inactive_arms: bool,
}

/// Engine FP args mapping: `armExempt` only when `fp !== 'skip'` and non-empty;
/// armed passes only `armAllow` (no exempt); additive passes `armAdd`
/// (+ `armExempt` when non-skip and non-empty); `pruneInactiveArms: true`.
pub fn fp_engine_args(activation: &GateActivation) -> FpEngineArgs {
    let is_skip = activation.fp == "skip";
    let has_arms = !activation.fp_active_arms.is_empty();
    FpEngineArgs {
        arm_class: if activation.fp == "cheatOnly" {
            Some("cheat")
        } else {
            None
        },
        arm_exempt: if !is_skip && !activation.fp_exempt.is_empty() {
            Some(activation.fp_exempt.clone())
        } else {
            None
        },
        arm_allow: if is_skip && has_arms {
            Some(activation.fp_active_arms.clone())
        } else {
            None
        },
        arm_add: if !is_skip && has_arms {
            Some(activation.fp_active_arms.clone())
        } else {
            None
        },
        prune_inactive_arms: true,
    }
}

fn is_cheat_class(activation: &GateActivation) -> bool {
    activation.fp == "cheatOnly"
}

/// Does the armed allow list contain any regular-arm-chain code? (B5: weak /
/// smart / steady contain `fam_holding_thin`, `fam_holding_dumping`,
/// `holder_trend_loss` → the regular chain must be computed and can block.)
pub fn fp_allow_contains_regular_arm(activation: &GateActivation) -> bool {
    if !(activation.fp == "skip" && !activation.fp_active_arms.is_empty()) {
        return false;
    }
    activation
        .fp_active_arms
        .iter()
        .any(|c| matches!(c, JsVal::String(s) if is_regular_arm_code(s)))
}

/// `regularNeeded = !pruneInactive || (armClass !== 'cheat' && (!allowArms ||
/// allowArms.some(c => REGULAR_ARM_CODES.has(c))))` (unified engine passes
/// `pruneInactiveArms: true`).
pub fn fp_regular_needed(activation: &GateActivation, prune_inactive_arms: bool) -> bool {
    if !prune_inactive_arms {
        return true;
    }
    if is_cheat_class(activation) {
        return false;
    }
    let allow_present = activation.fp == "skip" && !activation.fp_active_arms.is_empty();
    if !allow_present {
        return true;
    }
    fp_allow_contains_regular_arm(activation)
}

/// Pure FP arm policy resolved from a point-type policy.
#[derive(Debug, Clone, PartialEq)]
pub struct FpArmPolicy {
    pub mode: FpMode,
    pub arm_class: Option<&'static str>,
    pub arm_exempt: Option<Vec<JsVal>>,
    pub arm_allow: Option<Vec<JsVal>>,
    pub arm_add: Option<Vec<JsVal>>,
    pub prune_inactive_arms: bool,
    pub regular_needed: bool,
}

/// Resolve full policy-consumption view (mode + args + `regular_needed`).
pub fn fp_arm_policy(activation: &GateActivation) -> FpArmPolicy {
    let args = fp_engine_args(activation);
    FpArmPolicy {
        mode: fp_mode(activation),
        arm_class: args.arm_class,
        arm_exempt: args.arm_exempt,
        arm_allow: args.arm_allow,
        arm_add: args.arm_add,
        prune_inactive_arms: args.prune_inactive_arms,
        regular_needed: fp_regular_needed(activation, args.prune_inactive_arms),
    }
}

fn vec_contains_code(items: &[JsVal], code: &str) -> bool {
    items
        .iter()
        .any(|v| matches!(v, JsVal::String(s) if s == code))
}

/// Pure decision: would a hit of `code` be blocked under the unified FP policy
/// for this activation? Models `evaluateFactorPreBuy` + `filterArmsByClass`
/// (pruneInactiveArms=true) without arm predicates:
/// - Skip / CheatOnly(no add): never.
/// - Armed (skip+allow): only codes in the allow list (regular chain is
///   computed iff allow contains regular codes); armed passes no `armExempt`.
/// - Additive (all/cheatOnly + add): regular-chain codes block when computed
///   and not exempt; activation-only codes block iff listed in `add` and not
///   exempt.
/// - All: regular-chain codes block unless exempt; activation-only never.
pub fn fp_arm_blocks_code(activation: &GateActivation, code: &str) -> bool {
    // Unknown / deleted arm names (not in the 120 GATE_ARM_CODES subcodes) are
    // harmless no-ops (spec §2.4 / §2.6.1).
    if !is_known_gate_arm_code(code) {
        return false;
    }
    let policy = fp_arm_policy(activation);
    let exempt = policy.arm_exempt.as_deref().unwrap_or(&[]);
    match policy.mode {
        FpMode::Skip | FpMode::CheatOnly => false,
        FpMode::Armed => match &policy.arm_allow {
            Some(allow) => vec_contains_code(allow, code),
            None => false,
        },
        FpMode::Additive => {
            if is_regular_arm_code(code) {
                policy.regular_needed && !vec_contains_code(exempt, code)
            } else {
                match &policy.arm_add {
                    Some(add) => {
                        vec_contains_code(add, code) && !vec_contains_code(exempt, code)
                    }
                    None => false,
                }
            }
        }
        FpMode::All => {
            if is_regular_arm_code(code) {
                !vec_contains_code(exempt, code)
            } else {
                false
            }
        }
    }
}
