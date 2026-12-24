//! M1-T4h injection projection block (67 keys, JS L11766–12065 selection).
//!
//! Four snapshot channels (narrative / accountHealth / cheat / factorPreBuy)
//! plus the CD381 anchor integration (`priceBackToAlmostLaunch`, T4b anchor
//! API/helper owned by `price_back.rs`). `gmgnEntry*` 5 keys belong to T4d and
//! are not emitted here; `priceBackToAlmostLaunch` belongs to T4b and is
//! recomputed here with the real `currentVsLaunchPct` (T4b's builder runs with
//! `None` upstream and is overwritten at this slot).
//!
//! Unconditional: never gated by `neededKeys` (spec §4.1/§4.8). Pure projection
//! except the anchor `minVsLaunch` monotonic update.

use indexmap::IndexMap;
use richer_core::fa_shared_constants::cheat_grade_score_value;
use serde_json::Value;

use crate::holder_concentration::judge_holder_concentration;
use crate::price_back::compute_price_back_to_almost_launch;
use crate::shared::{NarrativeFactorConfig, SharedFaState};
use crate::state::TokenState;
use crate::types::{FactorMap, FactorValue, TimeMs};
use crate::util::{value_strict_number_opt, value_to_number, value_truthy};

/// JS `state.tokenAddress && map ? map.get(state.tokenAddress) || null : null`
/// (exact key, no case folding; falsy snapshot values filtered).
fn lookup<'a>(map: &'a Option<IndexMap<String, Value>>, token: &str) -> Option<&'a Value> {
    if token.is_empty() {
        return None;
    }
    let map = map.as_ref()?;
    let val = map.get(token)?;
    if value_truthy(val) {
        Some(val)
    } else {
        None
    }
}

/// JS property read `obj[key]` for an arbitrary snapshot value; only plain
/// objects carry own properties here (non-object primitives/arrays yield
/// `undefined`).
fn field_raw<'a>(obj: &'a Value, key: &str) -> Option<&'a Value> {
    match obj {
        Value::Object(m) => m.get(key),
        _ => None,
    }
}

fn is_js_undefined_value(v: &Value) -> bool {
    match v {
        Value::Object(m) if m.len() == 1 => {
            matches!(m.get("$jsUndefined"), Some(Value::Bool(true)))
        }
        _ => false,
    }
}

/// Convert a raw JS value (fixture-encoded) into the typed `FactorValue`
/// surface. Own-property `undefined` stays `Undefined`; primitives pass
/// through; non-canonical nested objects/arrays are `jsOnly` and map to Null.
fn raw_to_factor(v: &Value) -> FactorValue {
    match v {
        Value::Null => FactorValue::Null,
        Value::Bool(b) => FactorValue::Bool(*b),
        Value::Number(n) => FactorValue::Number(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => FactorValue::StrOwned(s.clone()),
        Value::Object(_) => {
            if is_js_undefined_value(v) {
                FactorValue::Undefined
            } else if let Some(x) = value_strict_number_opt(Some(v)) {
                FactorValue::Number(x)
            } else {
                FactorValue::Null
            }
        }
        Value::Array(_) => FactorValue::Null,
    }
}

/// JS `x ?? null` on a property read.
fn coalesce_null(field: Option<&Value>) -> FactorValue {
    match field {
        None => FactorValue::Null,
        Some(v) => match raw_to_factor(v) {
            FactorValue::Undefined => FactorValue::Null,
            other => other,
        },
    }
}

/// JS `x ?? default` on a property read (coalesces both null and undefined).
fn coalesce_or(field: Option<&Value>, default: FactorValue) -> FactorValue {
    match field {
        None => default,
        Some(v) => match raw_to_factor(v) {
            FactorValue::Null | FactorValue::Undefined => default,
            other => other,
        },
    }
}

/// JS property read returning undefined for missing keys (`x` direct read).
fn direct_read(snapshot: &Value, key: &str) -> FactorValue {
    match field_raw(snapshot, key) {
        None => FactorValue::Undefined,
        Some(v) => raw_to_factor(v),
    }
}

fn read_truthy_field<'a>(snapshot: &'a Value, key: &str) -> Option<&'a Value> {
    let v = field_raw(snapshot, key)?;
    if value_truthy(v) {
        Some(v)
    } else {
        None
    }
}

fn strict_bool_true(snapshot: &Value, key: &str) -> bool {
    matches!(field_raw(snapshot, key), Some(Value::Bool(true)))
}

fn strict_number(snapshot: &Value, key: &str) -> Option<f64> {
    field_raw(snapshot, key).and_then(|v| value_strict_number_opt(Some(v)))
}

/// JS relational read of a property (`x < limit`): missing/undefined -> NaN,
/// null -> +0, other values via ToNumber.
fn relational_number(field: Option<&Value>) -> f64 {
    match field {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(v) if is_js_undefined_value(v) => f64::NAN,
        Some(v) => value_to_number(v),
    }
}

fn fv_to_json(v: &FactorValue) -> Value {
    v.to_json()
}

fn factor_number_or_null(level: Option<i32>) -> FactorValue {
    match level {
        Some(x) => FactorValue::Number(x as f64),
        None => FactorValue::Null,
    }
}

fn compute_narrative_retry_due(
    nar: Option<&Value>,
    now_ms: TimeMs,
    cfg: &NarrativeFactorConfig,
) -> FactorValue {
    let nar = match nar {
        Some(v) => v,
        None => return FactorValue::Number(0.0),
    };
    if strict_number(nar, "rating") != Some(1.0) {
        return FactorValue::Number(0.0);
    }
    if strict_bool_true(nar, "inFlight") {
        return FactorValue::Number(0.0);
    }
    let account_only = strict_bool_true(nar, "accountOnly");
    let corpus_empty = strict_bool_true(nar, "corpusEmpty");
    if !(account_only || corpus_empty) {
        return FactorValue::Number(0.0);
    }
    let no_corpus_arm = corpus_empty && !account_only;
    let max_analyses = if no_corpus_arm {
        cfg.no_corpus_max_analyses
    } else {
        cfg.max_analyses
    };
    let rounds = relational_number(field_raw(nar, "rounds"));
    if !(rounds < max_analyses) {
        return FactorValue::Number(0.0);
    }
    let completed_at = match strict_number(nar, "completedAt") {
        Some(x) if x.is_finite() => x,
        _ => return FactorValue::Number(0.0),
    };
    let interval = if no_corpus_arm {
        cfg.no_corpus_interval_ms
    } else {
        cfg.interval_ms
    };
    if now_ms - completed_at >= interval {
        FactorValue::Number(1.0)
    } else {
        FactorValue::Number(0.0)
    }
}

fn project_narrative(
    factors: &mut FactorMap,
    token: &str,
    now_ms: TimeMs,
    shared: &SharedFaState,
) {
    let nar = lookup(&shared.narrative_factor_overrides, token);
    let coalesce = |key: &str| match nar {
        None => FactorValue::Null,
        Some(s) => coalesce_null(field_raw(s, key)),
    };
    factors
        .fields
        .insert("narrativeRating".to_string(), coalesce("rating"));
    factors.fields.insert(
        "narrativeRounds".to_string(),
        match nar {
            None => FactorValue::Number(0.0),
            Some(s) => coalesce_or(field_raw(s, "rounds"), FactorValue::Number(0.0)),
        },
    );
    factors
        .fields
        .insert("narrativeCategory".to_string(), coalesce("category"));
    factors
        .fields
        .insert("narrativeSuperIp".to_string(), coalesce("superIp"));
    factors.fields.insert(
        "narrativeSuperIpSlogan".to_string(),
        coalesce("recognizedEntitySlogan"),
    );
    factors.fields.insert(
        "narrativeRetryDue".to_string(),
        compute_narrative_retry_due(nar, now_ms, &shared.narrative_factor_config),
    );
}

fn project_issuer(factors: &mut FactorMap, token: &str, shared: &SharedFaState) {
    let ah = lookup(&shared.account_health_overrides, token);
    let value = match ah {
        None => FactorValue::Null,
        Some(s) => match field_raw(s, "state") {
            None => FactorValue::Undefined,
            Some(Value::String(x)) if x == "unknown" => FactorValue::Null,
            Some(v) => raw_to_factor(v),
        },
    };
    factors
        .fields
        .insert("issuerAccountState".to_string(), value);
}

fn project_code_level(cg: Option<&Value>, sub: &str) -> FactorValue {
    let cg = match cg {
        Some(v) => v,
        None => return FactorValue::Null,
    };
    let code_levels = match read_truthy_field(cg, "codeLevels") {
        Some(v) => v,
        None => return FactorValue::Null,
    };
    let sub_obj = match read_truthy_field(code_levels, sub) {
        Some(v) => v,
        None => return FactorValue::Null,
    };
    coalesce_null(field_raw(sub_obj, "level"))
}

const LEVEL_FIELDS: [(&str, &str); 16] = [
    ("cheatEqualAmountSplit", "equalAmountSplit"),
    ("cheatCoordinatedSellBack", "coordinatedSellBack"),
    ("cheatCreatorFrontRun", "creatorFrontRun"),
    ("cheatSellDispersion", "sellDispersion"),
    ("cheatStallBurstWave", "stallBurstWave"),
    ("cheatAmountTiering", "amountTiering"),
    ("cheatSameBlockBuyWave", "sameBlockBuyWave"),
    ("cheatInsiderSupplySell", "insiderSupplySell"),
    ("cheatSlowGrindPump", "slowGrindPump"),
    ("cheatWashPair", "washPair"),
    ("cheatHoldingsBalance", "holdingsBalance"),
    ("cheatBurstSpikeConcentration", "burstSpikeConcentration"),
    ("cheatStrongBackerPressure", "strongBackerPressure"),
    ("cheatActivityLevel", "activityLevel"),
    ("cheatBundledDominance", "bundledDominance"),
    ("cheatAbnormalBehaviorRatio", "abnormalBehavior"),
];

const ANCHOR_FIELDS: [(&str, &str); 34] = [
    ("cheatSameBlockHoldPct", "sameBlockHoldPct"),
    ("cheatEqualBandHoldPct", "equalBandHoldPct"),
    ("cheatSameBlockHoldCircPct", "sameBlockHoldCircPct"),
    ("cheatEqualBandHoldCircPct", "equalBandHoldCircPct"),
    ("cheatBuyerWalletCount", "buyerWalletCount"),
    ("cheatWashPairCount", "washPairCount"),
    ("cheatWashPairSellPct", "washPairSellPct"),
    ("cheatWashPairBuyPct", "washPairBuyPct"),
    ("cheatTop1HoldSupplyPct", "top1HoldSupplyPct"),
    ("cheatTop1HoldCircPct", "top1HoldCircPct"),
    ("cheatTop2HoldSupplyPct", "top2HoldSupplyPct"),
    ("cheatTop1Top2HoldSupplyPct", "top1Top2HoldSupplyPct"),
    ("cheatTop1Top2FirstBuyGapSec", "top1Top2FirstBuyGapSec"),
    ("cheatClusterHoldSupplyPct", "clusterHoldSupplyPct"),
    ("cheatT1PlusClusterSupplyPct", "t1PlusClusterSupplyPct"),
    ("cheatBurstMaxGapSec", "burstMaxGapSec"),
    ("cheatBurstWaveBuyBnb", "burstWaveBuyBnb"),
    ("cheatBurstWaveWallets", "burstWaveWallets"),
    ("cheatNoBuySellPct", "noBuySellPct"),
    ("cheatInsiderSellPct", "insiderSellPct"),
    ("cheatInsiderSellBuyPct", "insiderSellBuyPct"),
    ("cheatInsiderSellWallets", "insiderSellWallets"),
    ("cheatNoBuySellWalletsExCreator", "noBuySellWalletsExCreator"),
    ("cheatNoBuySellVolumePctExCreator", "noBuySellVolumePctExCreator"),
    ("cheatSpikeBuyPctInBurst", "spikeBuyPctInBurst"),
    ("cheatSpikeHoldPctAll", "spikeHoldPctAll"),
    ("cheatAnchorBuySellRatio", "anchorBuySellRatio"),
    ("cheatExactEqualBlockBuyPct", "exactEqualBlockBuyPct"),
    ("cheatMaxBlockBuyCount", "maxBlockBuyCount"),
    ("cheatMaxBlockBuyPct", "maxBlockBuyPct"),
    ("cheatMaxBlockPreGapSec", "maxBlockPreGapSec"),
    ("cheatSameAmountWalletPct", "sameAmountWalletPct"),
    ("cheatCreatorPeakHoldSupplyPct", "creatorPeakHoldSupplyPct"),
    ("cheatRouterEntryBuyPct", "routerEntryBuyPct"),
];

const BP_ANCHOR_FIELDS: [&str; 7] = [
    "posHolderCount",
    "top1HoldCircPct",
    "top1Top2HoldCircPct",
    "top3HoldCircPct",
    "sameBlockHoldCircPct",
    "equalBandHoldCircPct",
    "buyerWalletCount",
];

fn project_bp_holder_concentration(an: Option<&Value>, factors: &FactorMap) -> FactorValue {
    let an = match an {
        Some(v) => v,
        None => return FactorValue::Null,
    };
    // JS constructs a fresh object with the seven anchors `?? null`.
    let mut input = serde_json::Map::new();
    for key in BP_ANCHOR_FIELDS {
        let v = coalesce_null(field_raw(an, key));
        input.insert(key.to_string(), fv_to_json(&v));
    }
    let input_val = Value::Object(input);
    // `factors.currentVsLaunchPct ?? null` (missing counts as nullish).
    let vs_val = match factors.get("currentVsLaunchPct") {
        None => Value::Null,
        Some(FactorValue::Null) | Some(FactorValue::Undefined) => Value::Null,
        Some(other) => other.to_json(),
    };
    let level = judge_holder_concentration(Some(&input_val), Some(&vs_val)).level;
    factor_number_or_null(level)
}

fn project_cheat(
    factors: &mut FactorMap,
    token: &str,
    shared: &SharedFaState,
) {
    let cg = lookup(&shared.cheat_factor_overrides, token);
    let lv = cg.and_then(|s| read_truthy_field(s, "levels"));
    let an = cg.and_then(|s| read_truthy_field(s, "anchors"));

    // Grade 3 keys.
    let grade = match cg {
        None => FactorValue::Null,
        Some(s) => match field_raw(s, "grade").and_then(cheat_grade_score_value) {
            Some(x) => FactorValue::Number(x as f64),
            None => FactorValue::Null,
        },
    };
    factors.fields.insert("cheatGrade".to_string(), grade);
    let unhealthy_grades = match cg {
        None => FactorValue::Number(0.0),
        Some(s) => coalesce_or(field_raw(s, "unhealthyGrades"), FactorValue::Number(0.0)),
    };
    factors
        .fields
        .insert("cheatUnhealthyGrades".to_string(), unhealthy_grades);
    let blocked = if cg.map(|s| strict_bool_true(s, "blocked")).unwrap_or(false) {
        1.0
    } else {
        0.0
    };
    factors
        .fields
        .insert("cheatBlocked".to_string(), FactorValue::Number(blocked));

    // codeLevels 2 keys.
    factors.fields.insert(
        "cheatWashPairCodeLevel".to_string(),
        project_code_level(cg, "washPair"),
    );
    factors.fields.insert(
        "cheatInsiderSupplyCodeLevel".to_string(),
        project_code_level(cg, "insiderSupplySell"),
    );

    // levels 16 keys.
    for (key, field) in LEVEL_FIELDS {
        let v = match lv {
            None => FactorValue::Null,
            Some(s) => coalesce_null(field_raw(s, field)),
        };
        factors.fields.insert(key.to_string(), v);
    }

    // anchors 34 keys.
    for (key, field) in ANCHOR_FIELDS {
        let v = match an {
            None => FactorValue::Null,
            Some(s) => coalesce_null(field_raw(s, field)),
        };
        factors.fields.insert(key.to_string(), v);
    }

    // bpHolderConcentration.
    factors.fields.insert(
        "bpHolderConcentration".to_string(),
        project_bp_holder_concentration(an, factors),
    );

    // cheatStrongbackerLike (strict number === 1).
    let sb_like = if cg.map(|s| strict_number(s, "strongbackerLike") == Some(1.0)).unwrap_or(false) {
        1.0
    } else {
        0.0
    };
    factors.fields.insert(
        "cheatStrongbackerLike".to_string(),
        FactorValue::Number(sb_like),
    );
}

fn project_pre_cheat_and_price_back(
    factors: &mut FactorMap,
    token: &str,
    state: &TokenState,
    shared: &mut SharedFaState,
) {
    let cg = lookup(&shared.cheat_factor_overrides, token);
    let pre_cheat = match cg {
        None => FactorValue::Null,
        Some(s) => match field_raw(s, "grade") {
            Some(v) if value_truthy(v) => raw_to_factor(v),
            _ => FactorValue::Null,
        },
    };
    factors
        .fields
        .insert("preCheatResult".to_string(), pre_cheat);

    // CD381 anchor: T4b owns the anchor map/helper; recompute at full-build
    // slot with the real T4c `currentVsLaunchPct` (`_vsL != null`).
    let vs_launch = match factors.get("currentVsLaunchPct") {
        Some(FactorValue::Number(x)) => Some(*x),
        _ => None,
    };
    let price_back = compute_price_back_to_almost_launch(
        vs_launch,
        &state.token_address,
        &mut shared.cheat_gate_price_anchor,
    );
    let price_back_fv = match price_back {
        Some(x) => FactorValue::Number(x as f64),
        None => FactorValue::Null,
    };
    factors
        .fields
        .insert("priceBackToAlmostLaunch".to_string(), price_back_fv);
}

fn project_factor_pre_buy(factors: &mut FactorMap, token: &str, shared: &SharedFaState) {
    let fp = lookup(&shared.factor_pre_buy_overrides, token);
    let (blocked, reason) = match fp {
        None => (FactorValue::Null, FactorValue::Null),
        Some(s) => (direct_read(s, "blocked"), direct_read(s, "reason")),
    };
    factors
        .fields
        .insert("factorPreBuyBlocked".to_string(), blocked);
    factors
        .fields
        .insert("factorPreBuyReason".to_string(), reason);
}

/// T4h projection block entry point, invoked at the T4g tail slot (before
/// `mmShapeBrokenSec`/`mmShapeBrokenStrictSec`/`secSinceOrganicShape`).
///
/// Note: `gmgnEntry*` 5 keys are projected by T4d (`t4d_factors.rs`); the
/// issuer→gmgnEntry→cheat order slot is preserved semantically (compare is
/// key-order insensitive).
pub(crate) fn project_injections(
    factors: &mut FactorMap,
    state: &TokenState,
    now_ms: TimeMs,
    shared: &mut SharedFaState,
) {
    let token = state.token_address.clone();
    project_narrative(factors, &token, now_ms, shared);
    project_issuer(factors, &token, shared);
    project_cheat(factors, &token, shared);
    project_pre_cheat_and_price_back(factors, &token, state, shared);
    project_factor_pre_buy(factors, &token, shared);
}
