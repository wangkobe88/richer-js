//! Buy-point result mapper (`src/market-analysis/buy-point-result-mapper.js`, BP1).
//!
//! Pure function: Jev answers + buyDerived anchors -> `BuyPointObservation`
//! `{dimensions, assessment, anchors(146 keys)}`. Gate chain: stuffing ->
//! market_pattern -> entry_shape (with malicious_dump total-volume exemption) ->
//! (retired activity gate) -> chip gate (disabled by default) -> neutral.
//! No DB / network / clock.

use richer_strategy::JsVal;

use crate::buy_point::BpError;
use crate::jsutil::{js_gt, prop};

pub const DIMENSION_IDS: [&str; 5] = [
    "price_trend",
    "holder_concentration",
    "price_level",
    "market_pattern",
    "entry_shape",
];
pub const PRICE_TREND_LEVELS: [&str; 6] =
    ["fast_up", "slow_up", "fast_down", "slow_down", "flat", "volatile"];
pub const ACTIVITY_LEVELS: [&str; 5] = ["low", "mid", "high", "ultra", "burst"];
pub const HOLDER_CONCENTRATION_LEVELS: [&str; 4] = ["none", "weak", "moderate", "strong"];
pub const PRICE_LEVEL_LEVELS: [&str; 6] = [
    "almost_launch",
    "near_launch",
    "low",
    "mid",
    "high",
    "very_high",
];
pub const MARKET_PATTERN_LEVELS: [&str; 3] = ["famous_monopoly", "one_wave_dump", "none"];
pub const PATTERN_GATE_POOR_BUCKETS: [&str; 2] = ["famous_monopoly", "one_wave_dump"];
pub const NORMAL_ENTRY_LAUNCH_PCT: f64 = 28.5;
pub const STUFFING_MAX_EQ_WALLETS: f64 = 8.0;
pub const DUMP_EXEMPT_TOTAL_VOLUME_BNB: f64 = 20.0;
pub const ENTRY_SHAPE_LEVELS: [&str; 5] = [
    "crash",
    "malicious_dump",
    "spike",
    "normal_dip",
    "flat",
];
pub const ENTRY_GATE_POOR_BUCKETS: [&str; 2] = ["crash", "malicious_dump"];
pub const CHIP_GATE_ENABLED: bool = false;
pub const ASSESSMENT_LEVELS: [&str; 4] = ["good", "neutral", "poor", "insufficient"];

/// JS module export names in order (`Object.keys(buyPointResultMapper)`).
pub const MAPPER_EXPORT_NAMES: [&str; 15] = [
    "buildBuyPointObservation",
    "DIMENSION_IDS",
    "PRICE_TREND_LEVELS",
    "ACTIVITY_LEVELS",
    "STUFFING_MAX_EQ_WALLETS",
    "DUMP_EXEMPT_TOTAL_VOLUME_BNB",
    "HOLDER_CONCENTRATION_LEVELS",
    "PRICE_LEVEL_LEVELS",
    "MARKET_PATTERN_LEVELS",
    "PATTERN_GATE_POOR_BUCKETS",
    "NORMAL_ENTRY_LAUNCH_PCT",
    "ENTRY_SHAPE_LEVELS",
    "ENTRY_GATE_POOR_BUCKETS",
    "CHIP_GATE_ENABLED",
    "ASSESSMENT_LEVELS",
];

#[derive(Debug, Clone)]
struct Dim {
    bucket: String,
    prob: JsVal,
}

fn dim_to_js(d: &Dim) -> JsVal {
    JsVal::object_pairs([
        ("bucket", JsVal::String(d.bucket.clone())),
        ("prob", d.prob.clone()),
    ])
}

/// JS `v && v[key]` (falsy `v` short-circuits to `v` itself).
fn and_prop(v: &JsVal, key: &str) -> JsVal {
    if v.js_truthy() {
        prop(v, key)
    } else {
        v.clone()
    }
}

/// `typeof v === 'number' && Number.isFinite(v)` -> `Some(f64)`.
fn fin(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(n) if n.is_finite() => Some(*n),
        _ => None,
    }
}

fn opt_num(v: Option<f64>) -> JsVal {
    match v {
        Some(n) => JsVal::Number(n),
        None => JsVal::Null,
    }
}

fn levels_for(id: &str) -> &'static [&'static str] {
    match id {
        "price_trend" => &PRICE_TREND_LEVELS,
        "holder_concentration" => &HOLDER_CONCENTRATION_LEVELS,
        "price_level" => &PRICE_LEVEL_LEVELS,
        "market_pattern" => &MARKET_PATTERN_LEVELS,
        "entry_shape" => &ENTRY_SHAPE_LEVELS,
        _ => &[],
    }
}

/// JS `Object.entries(v)` for object/array/string inputs (own enumerable order).
fn object_entries(v: &JsVal) -> Vec<(String, JsVal)> {
    match v {
        JsVal::Object(_) => v.own_entries(),
        JsVal::Array(items) => items
            .iter()
            .enumerate()
            .map(|(i, x)| (i.to_string(), x.clone()))
            .collect(),
        JsVal::String(s) => s
            .chars()
            .enumerate()
            .map(|(i, c)| (i.to_string(), JsVal::String(c.to_string())))
            .collect(),
        _ => Vec::new(),
    }
}

/// `_choice(answers, id, levels, false)`.
fn choice(answers: &JsVal, id: &str, levels: &[&str]) -> Result<Option<Dim>, BpError> {
    let a = and_prop(answers, id);
    let probabilities = prop(&a, "probabilities");
    if !a.js_truthy() || !probabilities.js_truthy() {
        return Ok(None);
    }
    let mut best: Option<(String, JsVal)> = None;
    for (bucket, p) in object_entries(&probabilities) {
        match &best {
            None => best = Some((bucket, p)),
            Some((_, best_prob)) => {
                if js_gt(&p, best_prob) {
                    best = Some((bucket, p));
                }
            }
        }
    }
    let Some((bucket, prob)) = best else {
        // JS: `levels.includes(best.bucket)` with `best === null` throws TypeError.
        return Err(BpError::type_error(
            "Cannot read properties of null (reading 'bucket')",
        ));
    };
    if !levels.iter().any(|l| *l == bucket) {
        return Err(BpError::error(format!(
            "题 {} 未知桶名 '{}'（题集/映射漂移——桶域须同步）",
            id, bucket
        )));
    }
    Ok(Some(Dim { bucket, prob }))
}

/// `_num(anchors, key)`.
fn num_anchor(anchors: &JsVal, key: &str) -> JsVal {
    opt_num(fin(&and_prop(anchors, key)))
}

/// `_num(anchors, key)` as Option<f64>.
fn anchor_fin(anchors: &JsVal, key: &str) -> Option<f64> {
    fin(&and_prop(anchors, key))
}

/// `_actNum/_chipNum/_openNum(anchors, key)`.
fn sub_num(anchors: &JsVal, container: &str, key: &str) -> JsVal {
    let a = and_prop(anchors, container);
    let v = and_prop(&a, key);
    opt_num(fin(&v))
}

/// Nested object read guarded only by `typeof x === 'number'` (no finite check).
fn strict_num(container: &JsVal, key: &str) -> JsVal {
    if !container.js_truthy() {
        return JsVal::Null;
    }
    match prop(container, key) {
        JsVal::Number(n) => JsVal::Number(n),
        _ => JsVal::Null,
    }
}

/// JS `Math.max(...arms.map(e => e.prob))` (ToNumber coercion, NaN propagation, +0 > -0).
fn best_prob(arms: &[Dim]) -> JsVal {
    if arms.is_empty() {
        return JsVal::Null;
    }
    let mut acc = f64::NEG_INFINITY;
    for a in arms {
        let x = a.prob.js_to_number();
        if x.is_nan() {
            return JsVal::Number(f64::NAN);
        }
        if x > acc {
            acc = x;
        } else if x == 0.0 && acc == 0.0 && x.is_sign_positive() {
            acc = x;
        }
    }
    JsVal::Number(acc)
}

/// `buildBuyPointObservation(answers, anchors = null)`.
pub fn build_buy_point_observation(
    answers: &JsVal,
    anchors: Option<&JsVal>,
    chip_gate_enabled: bool,
) -> Result<JsVal, BpError> {
    let null_anchors = JsVal::Null;
    let anchors: &JsVal = match anchors {
        Some(v) => v,
        None => &null_anchors,
    };

    let mut dims: Vec<Option<Dim>> = Vec::with_capacity(DIMENSION_IDS.len());
    for id in DIMENSION_IDS.iter() {
        dims.push(choice(answers, id, levels_for(id))?);
    }

    let eq_wallets: Option<f64> = if anchors.js_truthy() {
        fin(&prop(anchors, "exactEqualBlockMaxWallets"))
    } else {
        None
    };

    // ① pattern gate
    let mut pattern_arms: Vec<Dim> = Vec::new();
    if let Some(mp) = &dims[3] {
        if PATTERN_GATE_POOR_BUCKETS
            .iter()
            .any(|b| *b == mp.bucket.as_str())
        {
            pattern_arms.push(mp.clone());
        }
    }

    // ② entry_shape gate + BP78/BP82 malicious_dump total-volume exemption
    let mut entry_arms: Vec<Dim> = match &dims[4] {
        Some(es) if ENTRY_GATE_POOR_BUCKETS.iter().any(|b| *b == es.bucket.as_str()) => {
            vec![es.clone()]
        }
        _ => Vec::new(),
    };
    let mut entry_exempt: Option<f64> = None;
    if !entry_arms.is_empty()
        && dims[4]
            .as_ref()
            .map(|d| d.bucket.as_str() == "malicious_dump")
            .unwrap_or(false)
    {
        let tv = anchor_fin(anchors, "totalVolumeBnb");
        let d1 = if anchors.js_truthy() {
            prop(anchors, "dumpBlock")
        } else {
            JsVal::Null
        };
        let d2 = if anchors.js_truthy() {
            prop(anchors, "dump2Block")
        } else {
            JsVal::Null
        };
        let r1 = if d1.js_truthy() {
            fin(&prop(&d1, "followBuyRatio"))
        } else {
            None
        };
        let r2 = if d2.js_truthy() {
            fin(&prop(&d2, "followBuyRatio"))
        } else {
            None
        };
        let has_dump_row = d1.js_truthy() || d2.js_truthy();
        let obs_blocked = has_dump_row && r1.is_none() && r2.is_none();
        if let Some(tv_val) = tv {
            if tv_val >= DUMP_EXEMPT_TOTAL_VOLUME_BNB && !obs_blocked {
                entry_arms.clear();
                entry_exempt = Some(tv_val);
            }
        }
    }

    // ③ activity gate: removed (T144/BP68); retained as empty arm list.
    let gate_arms: Vec<Dim> = Vec::new();

    // ④ chip gate (disabled by default; parameterised for tests)
    let chip_arms: Vec<Dim> = match &dims[1] {
        Some(hc) if hc.bucket == "strong" => vec![hc.clone()],
        _ => Vec::new(),
    };

    // ⓪ stuffing gate (first in chain)
    let stuffing_hit = match eq_wallets {
        Some(v) => v >= STUFFING_MAX_EQ_WALLETS,
        None => false,
    };

    let bucket: &str;
    let prob: JsVal;
    let rule: &str;
    if stuffing_hit {
        bucket = "poor";
        prob = JsVal::Null;
        rule = "stuffing_gate";
    } else if !pattern_arms.is_empty() {
        bucket = "poor";
        prob = best_prob(&pattern_arms);
        rule = "pattern_gate";
    } else if !entry_arms.is_empty() {
        bucket = "poor";
        prob = best_prob(&entry_arms);
        rule = "entry_gate";
    } else if !gate_arms.is_empty() {
        bucket = "poor";
        prob = best_prob(&gate_arms);
        rule = "activity_gate";
    } else if chip_gate_enabled && !chip_arms.is_empty() {
        bucket = "poor";
        prob = best_prob(&chip_arms);
        rule = "chip_gate";
    } else {
        bucket = "neutral";
        prob = JsVal::Null;
        rule = "gates_passed";
    }
    let mut assessment_entries: Vec<(String, JsVal)> = vec![
        ("bucket".to_string(), JsVal::str(bucket)),
        ("prob".to_string(), prob),
        ("rule".to_string(), JsVal::str(rule)),
    ];
    if let Some(tv) = entry_exempt {
        assessment_entries.push((
            "exempt".to_string(),
            JsVal::object_pairs([
                ("code", JsVal::str("dump_total_volume")),
                ("totalVolumeBnb", JsVal::Number(tv)),
            ]),
        ));
    }
    let assessment = JsVal::object_from(assessment_entries);

    let mut dimensions_entries: Vec<(String, JsVal)> = Vec::with_capacity(5);
    for (i, id) in DIMENSION_IDS.iter().enumerate() {
        let v = match &dims[i] {
            Some(d) => dim_to_js(d),
            None => JsVal::Null,
        };
        dimensions_entries.push((id.to_string(), v));
    }
    let dimensions = JsVal::object_from(dimensions_entries);

    // JS `const b = anchors || {};`
    let b: JsVal = if anchors.js_truthy() {
        anchors.clone()
    } else {
        JsVal::object()
    };

    let mut a: Vec<(String, JsVal)> = Vec::with_capacity(146);
    let mut push = |k: &str, v: JsVal| a.push((k.to_string(), v));

    // time-position family
    push("tokenAgeSec", num_anchor(&b, "tokenAgeSec"));
    push("spanSec", num_anchor(&b, "spanSec"));
    push("currentVsAthPct", num_anchor(&b, "currentVsAthPct"));
    push("secSinceAth", num_anchor(&b, "secSinceAth"));
    // launch-price family
    push("launchPriceBnb", num_anchor(&b, "launchPriceBnb"));
    push("currentVsLaunchPct", num_anchor(&b, "currentVsLaunchPct"));
    push("athVsLaunchPct", num_anchor(&b, "athVsLaunchPct"));
    push("minVsLaunchPct", num_anchor(&b, "minVsLaunchPct"));
    push("curVsMinGapPct", num_anchor(&b, "curVsMinGapPct"));
    let lc = prop(&b, "launchCovered");
    let lc_out = match &lc {
        JsVal::Null | JsVal::Undefined => JsVal::Null,
        other => JsVal::Number(if other.js_truthy() { 1.0 } else { 0.0 }),
    };
    push("launchCovered", lc_out);
    // mcap family
    push("mcapBnb", num_anchor(&b, "mcapBnb"));
    push("mcapPeakBnb", num_anchor(&b, "mcapPeakBnb"));
    push("mcapFromPeakPct", num_anchor(&b, "mcapFromPeakPct"));
    // holder flow family
    push("holdersNow", num_anchor(&b, "holdersNow"));
    push("holdersDelta60", num_anchor(&b, "holdersDelta60"));
    // momentum family
    push("chg5Pct", num_anchor(&b, "chg5Pct"));
    push("chg10Pct", num_anchor(&b, "chg10Pct"));
    push("chg30Pct", num_anchor(&b, "chg30Pct"));
    push("maxChg5Pct", num_anchor(&b, "maxChg5Pct"));
    push("maxDn5Pct", num_anchor(&b, "maxDn5Pct"));
    push("nearMaxUp5Pct", num_anchor(&b, "nearMaxUp5Pct"));
    push("nearMaxDn5Pct", num_anchor(&b, "nearMaxDn5Pct"));
    push("recentDip5Pct", num_anchor(&b, "recentDip5Pct"));
    push("recentDip5SecAgo", num_anchor(&b, "recentDip5SecAgo"));
    push(
        "recentDip5UnrecoveredPct",
        num_anchor(&b, "recentDip5UnrecoveredPct"),
    );
    // first buy family
    push("firstBuyBnb", num_anchor(&b, "firstBuyBnb"));
    push("firstBuySharePct", num_anchor(&b, "firstBuySharePct"));
    push("firstBuyDtSec", num_anchor(&b, "firstBuyDtSec"));
    // swing family
    push("swingHighCount", num_anchor(&b, "swingHighCount"));
    push("swingLowCount", num_anchor(&b, "swingLowCount"));
    push("swingLastDir", num_anchor(&b, "swingLastDir"));
    push("secSinceSwingHigh", num_anchor(&b, "secSinceSwingHigh"));
    push("secSinceSwingLow", num_anchor(&b, "secSinceSwingLow"));
    push(
        "currentVsSwingHighPct",
        num_anchor(&b, "currentVsSwingHighPct"),
    );
    push(
        "currentVsSwingLowPct",
        num_anchor(&b, "currentVsSwingLowPct"),
    );
    push("swingRisePct", num_anchor(&b, "swingRisePct"));
    push("swingRiseSec", num_anchor(&b, "swingRiseSec"));
    push("swingMaxAmplPct", num_anchor(&b, "swingMaxAmplPct"));
    // window family `...flat`
    let win_keys = [
        "buyBnb",
        "sellBnb",
        "buyN",
        "sellN",
        "netBnb",
        "buySharePct",
        "ticksPerMin",
        "buyers",
        "sellers",
        "newBuyers",
    ];
    for w in [30i32, 60, 120] {
        for k in win_keys.iter() {
            let cap_k = {
                let mut cs = k.chars();
                match cs.next() {
                    Some(c0) => format!("{}{}", c0.to_ascii_uppercase(), cs.as_str()),
                    None => String::new(),
                }
            };
            let out_key = format!("win{}{}", w, cap_k);
            let val = {
                let aw = and_prop(anchors, "win");
                let wv = and_prop(&aw, &w.to_string());
                let v = and_prop(&wv, k);
                opt_num(fin(&v))
            };
            push(&out_key, val);
        }
    }
    // participation / rhythm family
    push("top1BuyPct60", num_anchor(&b, "top1BuyPct60"));
    push("top1SellPct60", num_anchor(&b, "top1SellPct60"));
    push("routerBuyPct60", num_anchor(&b, "routerBuyPct60"));
    push("halfTpmEarly", num_anchor(&b, "halfTpmEarly"));
    push("halfTpmLate", num_anchor(&b, "halfTpmLate"));
    let burst = prop(&b, "burst5In120");
    push("burst5N", strict_num(&burst, "n"));
    push("burst5BuyBnb", strict_num(&burst, "buyBnb"));
    push("burst5Wallets", strict_num(&burst, "wallets"));
    let bundled = prop(&b, "bundledBlock");
    push("bundledBlockBnb", strict_num(&bundled, "buyBnb"));
    push("bundledBlockWallets", strict_num(&bundled, "wallets"));
    push("bundledBlockN", strict_num(&bundled, "n"));
    push("bundledBlockDt", strict_num(&bundled, "dt"));
    push(
        "exactEqualBlockMaxWallets",
        num_anchor(&b, "exactEqualBlockMaxWallets"),
    );
    let dump1 = prop(&b, "dumpBlock");
    push("dumpBlockBnb", strict_num(&dump1, "sellBnb"));
    push("dumpBlockDropPct", strict_num(&dump1, "dropPct"));
    push("dumpBlockSellers", strict_num(&dump1, "sellers"));
    push("dumpBlockTopSellerPct", strict_num(&dump1, "topSellerPct"));
    push(
        "dumpBlockFollowBuyRatio",
        strict_num(&dump1, "followBuyRatio"),
    );
    push(
        "dumpBlockFollowBuyBnb",
        strict_num(&dump1, "followBuyBnb"),
    );
    push(
        "dumpBlockSecToAnchor",
        strict_num(&dump1, "secToAnchor"),
    );
    let dump2 = prop(&b, "dump2Block");
    push("dump2BlockBnb", strict_num(&dump2, "sellBnb"));
    push("dump2BlockDropPct", strict_num(&dump2, "dropPct"));
    push("dump2BlockSellers", strict_num(&dump2, "sellers"));
    push("dump2BlockTopSellerPct", strict_num(&dump2, "topSellerPct"));
    push(
        "dump2BlockFollowBuyRatio",
        strict_num(&dump2, "followBuyRatio"),
    );
    push(
        "dump2BlockFollowBuyBnb",
        strict_num(&dump2, "followBuyBnb"),
    );
    push(
        "dump2BlockSecToAnchor",
        strict_num(&dump2, "secToAnchor"),
    );
    push("totalVolumeBnb", num_anchor(&b, "totalVolumeBnb"));
    // phase split family
    let ps = prop(&b, "phaseSplit");
    push(
        "phaseSplitSecSinceFirstSell",
        strict_num(&ps, "secSinceFirstSell"),
    );
    push("phaseSplitPreBuyBnb", strict_num(&ps, "preBuyBnb"));
    push("phaseSplitPreBuyN", strict_num(&ps, "preBuyN"));
    push(
        "phaseSplitPreBuySharePct",
        strict_num(&ps, "preBuySharePct"),
    );
    push("phaseSplitPostBuyBnb", strict_num(&ps, "postBuyBnb"));
    push("phaseSplitPostBuyN", strict_num(&ps, "postBuyN"));
    push("phaseSplitPostSellBnb", strict_num(&ps, "postSellBnb"));
    push("phaseSplitPostSellN", strict_num(&ps, "postSellN"));
    let ps_pb = if ps.js_truthy() {
        prop(&ps, "postBundledBlock")
    } else {
        ps.clone()
    };
    push(
        "phaseSplitPostBundledBnb",
        if ps.js_truthy() && ps_pb.js_truthy() {
            strict_num(&ps_pb, "buyBnb")
        } else {
            JsVal::Null
        },
    );
    push(
        "phaseSplitPostBundledN",
        if ps.js_truthy() && ps_pb.js_truthy() {
            strict_num(&ps_pb, "n")
        } else {
            JsVal::Null
        },
    );
    // sell pressure family
    push("bigHolderSellBnb60", num_anchor(&b, "bigHolderSellBnb60"));
    push("exitSellerCount60", num_anchor(&b, "exitSellerCount60"));
    // activity family (`act` prefix)
    push("actSpanSec", sub_num(anchors, "activity", "spanSec"));
    push("actTickCount", sub_num(anchors, "activity", "tickCount"));
    push("actIdlePct", sub_num(anchors, "activity", "idlePct"));
    push("actBuyMedianBnb", sub_num(anchors, "activity", "buyMedianBnb"));
    push(
        "actThroughputBnbPerMin",
        sub_num(anchors, "activity", "throughputBnbPerMin"),
    );
    push(
        "actMaxDrawdownPct",
        sub_num(anchors, "activity", "maxDrawdownPct"),
    );
    push("actNearSegTickN", sub_num(anchors, "activity", "nearSegTickN"));
    push(
        "actNearSegTicksPerMin",
        sub_num(anchors, "activity", "nearSegTicksPerMin"),
    );
    push(
        "actNearSegBuyMedianBnb",
        sub_num(anchors, "activity", "nearSegBuyMedianBnb"),
    );
    push(
        "actNearSegBnbPerMin",
        sub_num(anchors, "activity", "nearSegBnbPerMin"),
    );
    push(
        "actNearSegMaxGapSec",
        sub_num(anchors, "activity", "nearSegMaxGapSec"),
    );
    push("actNearSegBuyN", sub_num(anchors, "activity", "nearSegBuyN"));
    push("actNearSegSellN", sub_num(anchors, "activity", "nearSegSellN"));
    push(
        "actNearTail5TickN",
        sub_num(anchors, "activity", "nearTail5TickN"),
    );
    push(
        "actNearTail5BuyN",
        sub_num(anchors, "activity", "nearTail5BuyN"),
    );
    push(
        "actNearTail5BuyBnb",
        sub_num(anchors, "activity", "nearTail5BuyBnb"),
    );
    push(
        "actNearTail10TickN",
        sub_num(anchors, "activity", "nearTail10TickN"),
    );
    push(
        "actNearTail10BnbPerMin",
        sub_num(anchors, "activity", "nearTail10BnbPerMin"),
    );
    push(
        "actNearPre20BnbPerMin",
        sub_num(anchors, "activity", "nearPre20BnbPerMin"),
    );
    push(
        "actNearTail10SellWallets",
        sub_num(anchors, "activity", "nearTail10SellWallets"),
    );
    push(
        "actNearTail5BuySharePct",
        sub_num(anchors, "activity", "nearTail5BuySharePct"),
    );
    // chip family
    push(
        "chipFamousDominancePct",
        sub_num(anchors, "chip", "famousDominancePct"),
    );
    push(
        "chipFamousFollowerTop3Pct",
        sub_num(anchors, "chip", "famousFollowerTop3Pct"),
    );
    push(
        "chipFamousGroupBuyPct",
        sub_num(anchors, "chip", "famousGroupBuyPct"),
    );
    push(
        "chipPosHolderCount",
        sub_num(anchors, "chip", "posHolderCount"),
    );
    push(
        "chipTop1HoldCircPct",
        sub_num(anchors, "chip", "top1HoldCircPct"),
    );
    push(
        "chipTop1Top2HoldCircPct",
        sub_num(anchors, "chip", "top1Top2HoldCircPct"),
    );
    push(
        "chipTop3HoldCircPct",
        sub_num(anchors, "chip", "top3HoldCircPct"),
    );
    push(
        "chipSameBlockHoldPct",
        sub_num(anchors, "chip", "sameBlockHoldPct"),
    );
    push(
        "chipEqualBandHoldPct",
        sub_num(anchors, "chip", "equalBandHoldPct"),
    );
    push("chipBuyersTotal", sub_num(anchors, "chip", "buyersTotal"));
    // open segment family
    push("openSegBuyBnb", sub_num(anchors, "openSeg", "buyBnb"));
    push("openSegBuyN", sub_num(anchors, "openSeg", "buyN"));
    push(
        "openSegBuySharePct",
        sub_num(anchors, "openSeg", "buySharePct"),
    );
    push("openSegBigBuyN", sub_num(anchors, "openSeg", "bigBuyN"));
    push("openSegBigBuyBnb", sub_num(anchors, "openSeg", "bigBuyBnb"));
    push("openLateBuyBnb", sub_num(anchors, "openSeg", "lateBuyBnb"));
    push(
        "openLateTicksPerMin",
        sub_num(anchors, "openSeg", "lateTicksPerMin"),
    );

    Ok(JsVal::object_pairs([
        ("dimensions", dimensions),
        ("assessment", assessment),
        ("anchors", JsVal::object_from(a)),
    ]))
}
