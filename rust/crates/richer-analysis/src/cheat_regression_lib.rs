//! Cheat-detection regression pure lib (`scripts/cheat-detection/lib.mjs`,
//! baseline 093732b3): fixture schema validation, observation interpreter,
//! case builders and anchor counting. Zero DB/network/clock.

use std::collections::HashSet;

use richer_strategy::JsVal;

use crate::jsutil::{prop, to_num};
use crate::jstime::date_parse_value;

pub const VERDICTS: [&str; 5] = ["cheat", "unhealthy", "healthy", "strongbacked", "unclear"];
pub const PATTERNS: [&str; 8] = [
    "dev_self_trade",
    "same_block_burst",
    "equal_amount_split",
    "rapid_churn",
    "wash_pump",
    "quota_ladder",
    "slow_coordinated_accumulation",
    "none_apparent",
];

fn obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(entries)
}

fn arr_of(v: &JsVal) -> &[JsVal] {
    match v {
        JsVal::Array(a) => a.as_slice(),
        _ => &[],
    }
}

pub fn verdicts_jsval() -> JsVal {
    JsVal::object_from(
        VERDICTS
            .iter()
            .enumerate()
            .map(|(i, s)| (i.to_string(), JsVal::String((*s).to_string())))
            .collect(),
    )
}

pub fn patterns_jsval() -> JsVal {
    JsVal::object_from(
        PATTERNS
            .iter()
            .enumerate()
            .map(|(i, s)| (i.to_string(), JsVal::String((*s).to_string())))
            .collect(),
    )
}

fn is_valid_cd(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() < 3 || !bytes.starts_with(b"CD") {
        return false;
    }
    bytes[2..].iter().all(|b| b.is_ascii_digit())
}

fn is_addr(s: &str) -> bool {
    let bytes = s.as_bytes();
    // JS regex /^0x[0-9a-fA-F]{40}$/ on UTF-16 code units: only ASCII hex
    // passes, so any non-ASCII input fails length/hex checks without slicing.
    bytes.len() == 42
        && bytes.starts_with(b"0x")
        && bytes[2..].iter().all(|b| b.is_ascii_hexdigit())
}

fn is_js_integer_num(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(n) if n.is_finite() && n.fract() == 0.0 => Some(*n),
        _ => None,
    }
}

fn template_value(v: &JsVal) -> String {
    v.js_to_string()
}

/// `loadAndValidateFixtures(doc)` → `{ cases, errors }`.
pub fn load_and_validate_fixtures(doc: &JsVal) -> JsVal {
    let mut errors: Vec<String> = Vec::new();
    let cases_val = if doc.js_truthy() { prop(doc, "cases") } else { JsVal::Undefined };
    let cases: Vec<JsVal> = match &cases_val {
        JsVal::Array(a) => a.to_vec(),
        _ => Vec::new(),
    };
    if cases.is_empty() {
        errors.push("cases 为空".to_string());
    }
    let mut seen_id: HashSet<String> = HashSet::new();
    let mut seen_point: HashSet<String> = HashSet::new();
    for c in &cases {
        let case_id_v = prop(c, "caseId");
        let tag = if case_id_v.js_truthy() {
            case_id_v.js_to_string()
        } else {
            "(无 caseId)".to_string()
        };
        let case_id_s = if case_id_v.js_truthy() {
            case_id_v.js_to_string()
        } else {
            String::new()
        };
        if !is_valid_cd(&case_id_s) {
            errors.push(format!("{tag}: caseId 须为 CD<n>"));
        }
        if seen_id.contains(&case_id_s) {
            errors.push(format!("{tag}: caseId 重复"));
        }
        seen_id.insert(case_id_s);

        let addr_v = prop(c, "addr");
        let addr_s = if addr_v.js_truthy() {
            addr_v.js_to_string()
        } else {
            String::new()
        };
        if !is_addr(&addr_s) {
            errors.push(format!("{tag}: addr 须为 0x+40hex"));
        }
        let anchor = prop(c, "anchor");
        let anchor_tick = if anchor.js_truthy() {
            prop(&anchor, "tickCount")
        } else {
            anchor.clone()
        };
        let point_key = format!(
            "{}#{}",
            addr_s.to_lowercase(),
            template_value(&anchor_tick)
        );
        if seen_point.contains(&point_key) {
            errors.push(format!("{tag}: 代币×点位重复（同 addr 同 anchor 才算一案重）"));
        }
        seen_point.insert(point_key);

        let n_v = if anchor.js_truthy() {
            prop(&anchor, "tickCount")
        } else {
            anchor.clone()
        };
        match is_js_integer_num(&n_v) {
            Some(n) if n >= 1.0 => {}
            _ => errors.push(format!(
                "{tag}: anchor.tickCount 必填且为正整数（防全史马后炮——as-of 锚是一等公民）"
            )),
        }

        let expect_v = prop(c, "expect");
        let e = if expect_v.js_truthy() {
            expect_v
        } else {
            JsVal::object()
        };
        let verdict = prop(&e, "verdict");
        if !matches!(verdict, JsVal::Undefined) {
            let ok = matches!(&verdict, JsVal::String(s) if VERDICTS.contains(&s.as_str()));
            if !ok {
                errors.push(format!(
                    "{tag}: expect.verdict 须在 {}",
                    VERDICTS.join("/")
                ));
            }
        }
        let patterns = prop(&e, "patternsIncludes");
        if !matches!(patterns, JsVal::Undefined) {
            let ok = match &patterns {
                JsVal::Array(items) => {
                    !items.is_empty()
                        && items.iter().all(|p| {
                            matches!(p, JsVal::String(s) if PATTERNS.contains(&s.as_str()))
                        })
                }
                _ => false,
            };
            if !ok {
                errors.push(format!(
                    "{tag}: expect.patternsIncludes 须为非空 PATTERNS 子集（any-of 语义）"
                ));
            }
        }
        let cheat_prob = prop(&e, "cheatProbGte");
        if !matches!(cheat_prob, JsVal::Undefined) {
            let ok = matches!(&cheat_prob, JsVal::Number(n) if n.is_finite() && *n >= 0.0 && *n <= 10.0);
            if !ok {
                errors.push(format!("{tag}: expect.cheatProbGte 须为 0-10 数值"));
            }
        }
        if matches!(verdict, JsVal::Undefined)
            && matches!(patterns, JsVal::Undefined)
            && matches!(cheat_prob, JsVal::Undefined)
        {
            errors.push(format!(
                "{tag}: expect 至少一个断言键（纯 observe 票也须写 verdict 现状）"
            ));
        }
        if !prop(c, "expectSince").js_truthy() || !prop(c, "expectBecause").js_truthy() {
            errors.push(format!(
                "{tag}: expectSince/expectBecause 必填（预期留痕=长期维护的根）"
            ));
        }
    }
    obj(vec![
        ("cases", JsVal::array(cases)),
        (
            "errors",
            JsVal::array(errors.into_iter().map(JsVal::String).collect()),
        ),
    ])
}

/// `interpret(obs)` — D3.5 pass-through; falsy obs → null.
pub fn interpret(obs: &JsVal) -> JsVal {
    if !obs.js_truthy() {
        return JsVal::Null;
    }
    let nn = |key: &str| {
        let v = prop(obs, key);
        if v.is_nullish() {
            JsVal::Null
        } else {
            v
        }
    };
    obj(vec![
        ("phenomena", nn("phenomena")),
        ("extLevels", nn("extLevels")),
        ("activityLevel", nn("activityLevel")),
        ("bundledDominance", nn("bundledDominance")),
        ("abnormalBehavior", nn("abnormalBehavior")),
        ("anchors", nn("anchors")),
    ])
}

/// `assertExpectation()` — D3.5 returns `{failures: []}` always.
pub fn assert_expectation() -> JsVal {
    obj(vec![("failures", JsVal::array(Vec::new()))])
}

/// `buildCase({...})`.
pub fn build_case(input: &JsVal) -> JsVal {
    let case_id = prop(input, "caseId");
    let symbol_v = prop(input, "symbol");
    let symbol = if symbol_v.is_nullish() {
        JsVal::String(String::new())
    } else {
        symbol_v
    };
    let addr_v = prop(input, "addr");
    let addr = JsVal::String(addr_v.js_to_string().to_lowercase());
    let platform_v = prop(input, "platform");
    let platform = if platform_v.is_nullish() {
        JsVal::Null
    } else {
        platform_v
    };
    let anchor_tick_count = prop(input, "anchorTickCount");
    let capped = prop(input, "capped").js_truthy();
    let mut anchor_entries = vec![("tickCount", anchor_tick_count)];
    if capped {
        anchor_entries.push(("capped", JsVal::Bool(true)));
    }
    let anchor = obj(anchor_entries);
    let interp = prop(input, "interp");
    let verdict = if interp.js_truthy() {
        let v = prop(&interp, "verdict");
        if v.js_truthy() {
            v
        } else {
            JsVal::String("unclear".into())
        }
    } else {
        JsVal::String("unclear".into())
    };
    let expect = obj(vec![("verdict", verdict)]);
    let note_v = prop(input, "note");
    let note_truthy = note_v.js_truthy();
    let note = if note_v.is_nullish() {
        JsVal::String(String::new())
    } else {
        note_v.clone()
    };
    let today = prop(input, "today");
    let expect_because = if note_truthy {
        JsVal::String(format!("--add 基线快照（{}）", note_v.js_to_string()))
    } else {
        JsVal::String("--add 基线快照（人工复核改写）".into())
    };
    let observe = prop(input, "observe").js_truthy();
    let mut entries = vec![
        ("caseId", case_id),
        ("symbol", symbol),
        ("addr", addr),
        ("platform", platform),
        ("anchor", anchor),
        ("expect", expect),
        ("note", note),
        ("addedAt", today.clone()),
        ("expectSince", today),
        ("expectBecause", expect_because),
    ];
    if observe {
        entries.push(("observe", JsVal::Bool(true)));
    }
    obj(entries)
}

fn set_in_place(entries: &mut Vec<(String, JsVal)>, key: &str, val: JsVal) {
    if let Some(pos) = entries.iter().position(|(k, _)| k == key) {
        entries[pos].1 = val;
    } else {
        entries.push((key.to_string(), val));
    }
}

/// `updateExpect(oldCase, interp, because, today)`.
pub fn update_expect(old_case: &JsVal, interp: &JsVal, because: &JsVal, today: &JsVal) -> JsVal {
    let mut entries: Vec<(String, JsVal)> = match old_case {
        JsVal::Object(es) => es.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
        _ => Vec::new(),
    };
    let old_expect = prop(old_case, "expect");
    let mut expect_entries: Vec<(String, JsVal)> = match &old_expect {
        JsVal::Object(es) => es.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
        _ => Vec::new(),
    };
    if interp.js_truthy() {
        let verdict = prop(interp, "verdict");
        if verdict.js_truthy() {
            set_in_place(&mut expect_entries, "verdict", verdict);
        }
    }
    let expect = JsVal::object_from(expect_entries);
    set_in_place(&mut entries, "expect", expect);
    set_in_place(&mut entries, "expectSince", today.clone());
    set_in_place(&mut entries, "expectBecause", because.clone());
    JsVal::object_from(entries)
}

/// `anchorCountAt(rowsAsc, isoTime)`: count rows with `block_time <= isoTime`.
pub fn anchor_count_at(rows_asc: &JsVal, iso_time: &JsVal) -> f64 {
    if !iso_time.js_truthy() {
        return 0.0;
    }
    let t = date_parse_value(iso_time);
    if !t.is_finite() {
        return 0.0;
    }
    let mut n = 0.0f64;
    for r in arr_of(rows_asc) {
        let bt_v = if r.js_truthy() {
            prop(r, "block_time")
        } else {
            r.clone()
        };
        let bt = date_parse_value(&bt_v);
        if bt.is_finite() && bt <= t {
            n += 1.0;
        }
    }
    n
}

/// `OBS_ANCHOR_KEYS`: `[outputKey, derivedKey]`. `burstMaxGapSec` reads
/// `maxGapSec`; all others read the same key.
pub const OBS_ANCHOR_KEYS: [(&str, &str); 59] = [
    ("sameBlockHoldPct", "sameBlockHoldPct"),
    ("equalBandHoldPct", "equalBandHoldPct"),
    ("bundleBuyPct", "bundleBuyPct"),
    ("top1HoldSupplyPct", "top1HoldSupplyPct"),
    ("top1HoldCircPct", "top1HoldCircPct"),
    ("washPairCount", "washPairCount"),
    ("washPairSellPct", "washPairSellPct"),
    ("washPairBuyPct", "washPairBuyPct"),
    ("top2HoldSupplyPct", "top2HoldSupplyPct"),
    ("top1Top2HoldSupplyPct", "top1Top2HoldSupplyPct"),
    ("top1Top2FirstBuyGapSec", "top1Top2FirstBuyGapSec"),
    ("clusterHoldSupplyPct", "clusterHoldSupplyPct"),
    ("t1PlusClusterSupplyPct", "t1PlusClusterSupplyPct"),
    ("posHolderCount", "posHolderCount"),
    ("top1Top2HoldCircPct", "top1Top2HoldCircPct"),
    ("top3HoldCircPct", "top3HoldCircPct"),
    ("burstMaxGapSec", "maxGapSec"),
    ("burstWaveBuyBnb", "burstWaveBuyBnb"),
    ("burstWaveWallets", "burstWaveWallets"),
    ("noBuySellPct", "noBuySellPct"),
    ("maxBlockBuyCount", "maxBlockBuyCount"),
    ("maxBlockBuyPct", "maxBlockBuyPct"),
    ("maxBlockPreGapSec", "maxBlockPreGapSec"),
    ("sameAmountWalletPct", "sameAmountWalletPct"),
    ("creatorPeakHoldSupplyPct", "creatorPeakHoldSupplyPct"),
    ("sameBlockHoldCircPct", "sameBlockHoldCircPct"),
    ("equalBandHoldCircPct", "equalBandHoldCircPct"),
    ("buyerWalletCount", "buyerWalletCount"),
    ("clusterRoundTripPct", "clusterRoundTripPct"),
    ("clusterRoundTripSellPct", "clusterRoundTripSellPct"),
    ("clusterRoundTripBlocks", "clusterRoundTripBlocks"),
    ("spikeBuyPctInBurst", "spikeBuyPctInBurst"),
    ("spikeHoldPctAll", "spikeHoldPctAll"),
    ("anchorBuySellRatio", "anchorBuySellRatio"),
    ("noBuySellVolumePct", "noBuySellVolumePct"),
    ("insiderSellPct", "insiderSellPct"),
    ("insiderSellBuyPct", "insiderSellBuyPct"),
    ("insiderSellWallets", "insiderSellWallets"),
    ("noBuySellWalletsExCreator", "noBuySellWalletsExCreator"),
    ("noBuySellVolumePctExCreator", "noBuySellVolumePctExCreator"),
    ("exactEqualBlockBuyPct", "exactEqualBlockBuyPct"),
    ("exactEqualBlockClusterCount", "exactEqualBlockClusterCount"),
    ("exactEqualBlockMaxWallets", "exactEqualBlockMaxWallets"),
    ("pulseBlockCount", "pulseBlockCount"),
    ("pulseBlockBuyPct", "pulseBlockBuyPct"),
    ("pulseMaxGapBlocks", "pulseMaxGapBlocks"),
    ("pumpStablePoints", "pumpStablePoints"),
    ("pumpStableSpanSec", "pumpStableSpanSec"),
    ("pumpStableR2", "pumpStableR2"),
    ("pumpStableSlopePctPerMin", "pumpStableSlopePctPerMin"),
    ("pumpRisePerBuyBnb", "pumpRisePerBuyBnb"),
    ("pumpSellTickCountPct", "pumpSellTickCountPct"),
    ("postStallSpanSec", "postStallSpanSec"),
    ("postStallBuyBnb", "postStallBuyBnb"),
    ("postStallBuyerCount", "postStallBuyerCount"),
    ("postStallFreshBuyerPct", "postStallFreshBuyerPct"),
    ("postStallEqualClusterPct", "postStallEqualClusterPct"),
    ("postStallMaxBlockBuyPct", "postStallMaxBlockBuyPct"),
    ("routerEntryBuyPct", "routerEntryBuyPct"),
];

/// `obsAnchors(d)`: every key `d[k] ?? null` (missing/undefined/null → null).
pub fn obs_anchors(d: &JsVal) -> JsVal {
    JsVal::object_from(
        OBS_ANCHOR_KEYS
            .iter()
            .map(|(out_key, derived_key)| {
                let v = prop(d, derived_key);
                (
                    (*out_key).to_string(),
                    if v.is_nullish() { JsVal::Null } else { v },
                )
            })
            .collect(),
    )
}

/// `Number(v)` helper exported for CLI.
pub fn num_of(v: &JsVal) -> f64 {
    to_num(v)
}
