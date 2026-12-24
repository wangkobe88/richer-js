//! Golden-dog miss locator pure lib (`scripts/golden-dog-miss/lib.mjs`,
//! baseline 093732b3): golden-dog selection, fast-graduation exclusion, age
//! union, miss bucketing, signal normalization, CSV and gate-row formatting.

use richer_strategy::condition_evaluator::{ConditionEvaluator, ConditionInput};
use richer_strategy::strategy::point_type::point_types;
use richer_strategy::JsVal;

use crate::jsutil::{js_add, js_lt, js_lte, prop, to_fixed_str, to_num};
use crate::v8_sort::v8_sort_by;

pub const DEFAULT_MIN_GAIN: f64 = 500.0;
pub const DEFAULT_EXCLUDE_CATEGORIES: [&str; 3] = ["wash", "high_mcap_wash", "pump_dump"];
pub const FAST_GRADUATION_BELOW_BLOCKS: f64 = 4.0;

/// `CATEGORY_LABELS` key order (source object literal).
pub const CATEGORY_LABELS: [(&str, &str); 8] = [
    ("wash", "流水盘"),
    ("high_mcap_wash", "高市值流水盘"),
    ("pump_dump", "拉高出货"),
    ("high_mcap", "高市值"),
    ("quality", "优质"),
    ("normal", "普通"),
    ("low_quality", "低质量"),
    ("low_activity", "低活跃"),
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

/// `POINT_TYPE_LABELS` as JS object (id → label||id).
pub fn point_type_labels_jsval() -> JsVal {
    JsVal::object_from(
        point_types()
            .iter()
            .map(|t| {
                let label = if t.label.is_empty() {
                    t.id.clone()
                } else {
                    t.label.clone()
                };
                (t.id.clone(), JsVal::String(label))
            })
            .collect(),
    )
}

/// `CATEGORY_LABELS` as JS object.
pub fn category_labels_jsval() -> JsVal {
    JsVal::object_from(
        CATEGORY_LABELS
            .iter()
            .map(|(k, v)| ((*k).to_string(), JsVal::String((*v).to_string())))
            .collect(),
    )
}

fn point_type_label(pt: &str) -> JsVal {
    for t in point_types() {
        if t.id == pt {
            return JsVal::String(if t.label.is_empty() {
                t.id.clone()
            } else {
                t.label.clone()
            });
        }
    }
    JsVal::String(pt.to_string())
}

fn category_label(cat: &JsVal) -> JsVal {
    if let JsVal::String(s) = cat {
        for (k, v) in CATEGORY_LABELS.iter() {
            if *k == s.as_str() {
                return JsVal::String((*v).to_string());
            }
        }
        return JsVal::String(s.clone());
    }
    if cat.js_truthy() {
        cat.clone()
    } else {
        JsVal::String(String::new())
    }
}

/// `toNum(v)`: null/undefined/'' → None; else finite Number(v) or None.
fn to_num_opt(v: &JsVal) -> Option<f64> {
    if v.is_nullish() {
        return None;
    }
    if matches!(v, JsVal::String(s) if s.is_empty()) {
        return None;
    }
    let n = to_num(v);
    if n.is_finite() {
        Some(n)
    } else {
        None
    }
}

fn js_num_cmp(diff: f64) -> std::cmp::Ordering {
    if diff.is_nan() {
        std::cmp::Ordering::Equal
    } else if diff < 0.0 {
        std::cmp::Ordering::Less
    } else if diff > 0.0 {
        std::cmp::Ordering::Greater
    } else {
        std::cmp::Ordering::Equal
    }
}

fn js_values_same(a: &JsVal, b: &JsVal) -> bool {
    match (a, b) {
        (JsVal::Number(x), JsVal::Number(y)) => (x.is_nan() && y.is_nan()) || x == y,
        _ => a.js_strict_eq(b),
    }
}

fn set_has(items: &[JsVal], v: &JsVal) -> bool {
    items.iter().any(|x| js_values_same(x, v))
}

fn prop_or_nullish_default(v: JsVal, default: JsVal) -> JsVal {
    if v.is_nullish() {
        default
    } else {
        v
    }
}

/// `isFastGraduation({createBlock, graduationBlock, belowBlocks})`.
/// JS destructuring default `= {}` applies only to `undefined`; `null` throws
/// V8 TypeError (destructure null). Primitive boxes read undefined props → false.
pub fn is_fast_graduation(
    input: &JsVal,
) -> Result<bool, crate::engine_contract::JsThrowError> {
    if matches!(input, JsVal::Null) {
        return Err(crate::engine_contract::JsThrowError::type_error(
            "Cannot destructure property 'createBlock' of '(intermediate value)(intermediate value)(intermediate value)' as it is null.",
        ));
    }
    let create_block = prop(input, "createBlock");
    let graduation_block = prop(input, "graduationBlock");
    let below_v = prop(input, "belowBlocks");
    // JS default parameter applies only to `undefined`; null → Number(null)=0.
    let below_blocks = if matches!(below_v, JsVal::Undefined) {
        FAST_GRADUATION_BELOW_BLOCKS
    } else {
        to_num(&below_v)
    };
    let c = match to_num_opt(&create_block) {
        Some(v) => v,
        None => return Ok(false),
    };
    let g = match to_num_opt(&graduation_block) {
        Some(v) => v,
        None => return Ok(false),
    };
    let span = g - c;
    Ok(span >= 0.0 && span < below_blocks)
}

/// `selectGoldenDogs(profiles, opts)`.
pub fn select_golden_dogs(profiles: &JsVal, opts: &JsVal) -> JsVal {
    let min_gain_v = prop(opts, "minGain");
    let min_gain = if min_gain_v.is_nullish() {
        DEFAULT_MIN_GAIN
    } else {
        to_num(&min_gain_v)
    };
    let exclude_v = prop(opts, "excludeCategories");
    let exclude: Vec<JsVal> = if exclude_v.is_nullish() {
        DEFAULT_EXCLUDE_CATEGORIES
            .iter()
            .map(|s| JsVal::String((*s).to_string()))
            .collect()
    } else if let JsVal::String(st) = &exclude_v {
        st.chars().map(|c| JsVal::String(c.to_string())).collect()
    } else {
        arr_of(&exclude_v).to_vec()
    };
    let mut out: Vec<JsVal> = Vec::new();
    for p in arr_of(profiles) {
        let gain_v = prop(p, "max_change_percent");
        let gain = match to_num_opt(&gain_v) {
            Some(g) => g,
            None => continue,
        };
        if gain < min_gain {
            continue;
        }
        let cat = prop(p, "category");
        if cat.is_nullish() || matches!(&cat, JsVal::String(s) if s.is_empty()) {
            continue;
        }
        if set_has(&exclude, &cat) {
            continue;
        }
        let label = category_label(&cat);
        let mut entries: Vec<(String, JsVal)> = match p {
            JsVal::Object(es) => es.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
            _ => Vec::new(),
        };
        if let Some(pos) = entries.iter().position(|(k, _)| k == "categoryLabel") {
            entries[pos].1 = label;
        } else {
            entries.push(("categoryLabel".to_string(), label));
        }
        out.push(JsVal::object_from(entries));
    }
    v8_sort_by(&mut out, |a, b| {
        let ga = to_num_opt(&prop(a, "max_change_percent")).unwrap_or(-1e18);
        let gb = to_num_opt(&prop(b, "max_change_percent")).unwrap_or(-1e18);
        js_num_cmp(gb - ga)
    });
    JsVal::array(out)
}

/// `computeLegsAgeUnion(buyLegs)`.
pub fn compute_legs_age_union(buy_legs: &JsVal) -> JsVal {
    let legs = match buy_legs {
        JsVal::Array(a) if !a.is_empty() => a.as_slice(),
        _ => return JsVal::Null,
    };
    let mut lo = f64::INFINITY;
    let mut hi = f64::NEG_INFINITY;
    for leg in legs {
        let cond = if leg.js_truthy() {
            prop(leg, "condition")
        } else {
            leg.clone()
        };
        if cond.is_nullish() {
            return JsVal::Null;
        }
        let range = match &cond {
            JsVal::String(s) => {
                ConditionEvaluator::extract_buy_range_from_condition(ConditionInput::Str(s))
            }
            other => {
                let jsv = other.to_js_value();
                ConditionEvaluator::extract_buy_range_from_js_value(&jsv)
            }
        };
        let r = match range {
            Some(r) => r,
            None => return JsVal::Null,
        };
        let mn = r.min_age_minutes.unwrap_or(f64::NEG_INFINITY);
        let mx = r.max_age_minutes.unwrap_or(f64::INFINITY);
        if mn < lo {
            lo = mn;
        }
        if mx > hi {
            hi = mx;
        }
    }
    obj(vec![
        ("minAgeMinutes", JsVal::Number(lo)),
        ("maxAgeMinutes", JsVal::Number(hi)),
    ])
}

fn top_primary(sigs: &[&JsVal], key: &str) -> JsVal {
    let mut counts: Vec<(JsVal, f64)> = Vec::new();
    for s in sigs {
        let v = prop(s, key);
        let c = if v.js_truthy() {
            v
        } else {
            JsVal::String("(未知)".to_string())
        };
        if let Some(pos) = counts.iter().position(|(k, _)| js_values_same(k, &c)) {
            counts[pos].1 += 1.0;
        } else {
            counts.push((c, 1.0));
        }
    }
    v8_sort_by(&mut counts, |a, b| js_num_cmp(b.1 - a.1));
    match counts.first() {
        Some((k, _)) => k.clone(),
        None => JsVal::Undefined,
    }
}

/// `classifyMissBySignals({bought, signals})`.
pub fn classify_miss_by_signals(input: &JsVal) -> JsVal {
    let bought = prop(input, "bought").js_truthy();
    let signals_v = prop(input, "signals");
    let sigs: &[JsVal] = match &signals_v {
        JsVal::Array(a) => a.as_slice(),
        _ => &[],
    };
    let signal_count = JsVal::Number(sigs.len() as f64);
    if bought {
        let executed = sigs.iter().filter(|s| prop(s, "executed").js_truthy()).count();
        return obj(vec![
            ("bucket", JsVal::String("A".into())),
            ("label", JsVal::String("已买入（非漏）".into())),
            ("executedSignals", JsVal::Number(executed as f64)),
            ("signalCount", signal_count),
        ]);
    }
    if sigs.is_empty() {
        return obj(vec![
            ("bucket", JsVal::String("D".into())),
            ("label", JsVal::String("零 BUY 信号".into())),
            ("signalCount", JsVal::Number(0.0)),
        ]);
    }
    let executed = sigs.iter().filter(|s| prop(s, "executed").js_truthy()).count();
    if executed > 0 {
        return obj(vec![
            ("bucket", JsVal::String("A".into())),
            ("label", JsVal::String("已买入（信号已执行）".into())),
            ("executedSignals", JsVal::Number(executed as f64)),
            ("signalCount", signal_count),
        ]);
    }
    let blocked: Vec<&JsVal> = sigs
        .iter()
        .filter(|s| {
            matches!(prop(s, "pass"), JsVal::Bool(false))
                || js_gt_zero(&prop(s, "blockedCount"))
        })
        .collect();
    if !blocked.is_empty() {
        return obj(vec![
            ("bucket", JsVal::String("B".into())),
            ("label", JsVal::String("有信号被门链拒".into())),
            ("blockedCount", JsVal::Number(blocked.len() as f64)),
            ("primaryCode", top_primary(&blocked, "primaryCode")),
            ("primaryGate", top_primary(&blocked, "primaryGate")),
            ("signalCount", signal_count),
        ]);
    }
    obj(vec![
        ("bucket", JsVal::String("C".into())),
        ("label", JsVal::String("有信号过门未成交".into())),
        ("signalCount", signal_count),
    ])
}

fn js_gt_zero(v: &JsVal) -> bool {
    let zero = JsVal::Number(0.0);
    js_lt(&zero, v)
}

/// `classifyZeroSignalSubBucket({bornTooLate, minEvaluableAgeMs, observedAgeMs})`.
pub fn classify_zero_signal_sub_bucket(input: &JsVal) -> JsVal {
    if prop(input, "bornTooLate").js_truthy() {
        return obj(vec![
            ("sub", JsVal::String("D1".into())),
            (
                "label",
                JsVal::String("出生晚于实验活跃期（实验已停/无后续活动）".into()),
            ),
        ]);
    }
    let min_age = prop_or_nullish_default(prop(input, "minEvaluableAgeMs"), JsVal::Number(0.0));
    let obs = prop_or_nullish_default(prop(input, "observedAgeMs"), JsVal::Number(0.0));
    if js_lt(&JsVal::Number(0.0), &min_age) && js_lt(&obs, &min_age) {
        let min_num = to_num(&min_age);
        let obs_num = to_num(&obs);
        return obj(vec![
            ("sub", JsVal::String("D2".into())),
            (
                "label",
                JsVal::String(format!(
                    "未达可评估年龄（prefilter：需 ≥{}min，实验期内存活 {}min）",
                    to_fixed_str(min_num / 60000.0, 2),
                    to_fixed_str(obs_num / 60000.0, 2)
                )),
            ),
        ]);
    }
    obj(vec![
        ("sub", JsVal::String("D3_OR_D4".into())),
        (
            "label",
            JsVal::String("已达可评估年龄 → 需重放判定（D3 无腿命中 / D4 理论命中未触发）".into()),
        ),
    ])
}

/// `normalizeSignal(sig)`.
pub fn normalize_signal(sig: &JsVal) -> JsVal {
    let m_v = prop(sig, "metadata");
    let m = if m_v.js_truthy() { m_v } else { JsVal::object() };
    let gl_v = prop(&m, "gateLayer");
    let gl = if gl_v.js_truthy() { gl_v } else { JsVal::Null };
    let fc_v = prop(&m, "factorCheck");
    let fc = if fc_v.js_truthy() { fc_v } else { JsVal::Null };
    let sg_v = prop(&m, "signalGate");
    let sg = if sg_v.js_truthy() { sg_v } else { JsVal::object() };
    let gates_v = if fc.js_truthy() {
        prop(&fc, "gates")
    } else {
        JsVal::Undefined
    };
    let gates: Vec<JsVal> = match &gates_v {
        JsVal::Array(a) => a.to_vec(),
        _ => Vec::new(),
    };
    let pt = {
        let mp = prop(&m, "pointType");
        let mpt = if mp.js_truthy() { prop(&mp, "type") } else { JsVal::Undefined };
        if mpt.js_truthy() {
            mpt
        } else {
            let glpt_obj = if gl.js_truthy() { prop(&gl, "pointType") } else { JsVal::Undefined };
            let glpt = if glpt_obj.js_truthy() {
                prop(&glpt_obj, "type")
            } else {
                JsVal::Undefined
            };
            if glpt.js_truthy() {
                glpt
            } else {
                JsVal::Null
            }
        }
    };
    let pass = if gl.js_truthy() {
        JsVal::Bool(matches!(prop(&gl, "pass"), JsVal::Bool(true)))
    } else {
        JsVal::Null
    };
    let primary = if gl.js_truthy() {
        prop(&gl, "primary")
    } else {
        JsVal::Undefined
    };
    let primary_code = if gl.js_truthy() && primary.js_truthy() {
        let v = prop(&primary, "code");
        if v.js_truthy() {
            v
        } else {
            JsVal::Null
        }
    } else {
        JsVal::Null
    };
    let primary_gate = if gl.js_truthy() && primary.js_truthy() {
        let v = prop(&primary, "gate");
        if v.js_truthy() {
            v
        } else {
            JsVal::Null
        }
    } else {
        JsVal::Null
    };
    let blocked_count = gates
        .iter()
        .filter(|g| matches!(prop(g, "blocked"), JsVal::Bool(true)))
        .count();
    let nullish_to_null = |v: JsVal| if v.is_nullish() { JsVal::Null } else { v };
    let executed = prop(sig, "executed").js_truthy();
    obj(vec![
        ("executed", JsVal::Bool(executed)),
        ("pass", pass),
        ("primaryCode", primary_code),
        ("primaryGate", primary_gate),
        ("blockedCount", JsVal::Number(blocked_count as f64)),
        ("gates", JsVal::array(gates)),
        ("triggerNo", nullish_to_null(prop(&sg, "triggerNo"))),
        ("legId", nullish_to_null(prop(&sg, "legId"))),
        ("pointType", pt),
        (
            "executionStatus",
            nullish_to_null(prop(&m, "execution_status")),
        ),
        (
            "executionReason",
            nullish_to_null(prop(&m, "execution_reason")),
        ),
    ])
}

fn map_get_entry(map: &JsVal, key: &JsVal) -> JsVal {
    let entries = match crate::jsutil::as_map_entries(map) {
        Some(e) => e,
        None => return JsVal::Undefined,
    };
    for (k, v) in entries {
        if k.js_strict_eq(key)
            || matches!((&k, key), (JsVal::Number(a), JsVal::Number(b)) if a == b || (a.is_nan() && b.is_nan()))
        {
            return v;
        }
    }
    JsVal::Undefined
}

/// `legsForReplay(buyLegs)` → `{ legs, byId }` (`byId` encoded as `$jsMap` markers).
/// `null`/`undefined` legs throw JS TypeError on `leg.priority`.
pub fn legs_for_replay(buy_legs: &JsVal) -> Result<JsVal, crate::engine_contract::JsThrowError> {
    let mut legs: Vec<JsVal> = Vec::new();
    let mut map_entries: Vec<(JsVal, JsVal)> = Vec::new();
    for leg in arr_of(buy_legs) {
        match leg {
            JsVal::Null => {
                return Err(crate::engine_contract::JsThrowError::type_error(
                    "Cannot read properties of null (reading 'priority')",
                ))
            }
            JsVal::Undefined => {
                return Err(crate::engine_contract::JsThrowError::type_error(
                    "Cannot read properties of undefined (reading 'priority')",
                ))
            }
            _ => {}
        }
        let id_v = if leg.js_truthy() {
            prop(leg, "id")
        } else {
            JsVal::Undefined
        };
        let id = if id_v.js_truthy() {
            id_v
        } else {
            let pr = if leg.js_truthy() {
                prop(leg, "priority")
            } else {
                JsVal::Undefined
            };
            let pr_v = if pr.is_nullish() {
                JsVal::String("?".into())
            } else {
                pr
            };
            let s = js_add(&JsVal::String("P".into()), &pr_v);
            JsVal::String(s.js_to_string())
        };
        let priority = if leg.js_truthy() {
            prop(leg, "priority")
        } else {
            JsVal::Undefined
        };
        let condition = if leg.js_truthy() {
            prop(leg, "condition")
        } else {
            JsVal::Undefined
        };
        let point_type_v = if leg.js_truthy() {
            prop(leg, "pointType")
        } else {
            JsVal::Undefined
        };
        let point_type = if point_type_v.js_truthy() {
            point_type_v
        } else {
            JsVal::Null
        };
        let desc_v = if leg.js_truthy() {
            prop(leg, "description")
        } else {
            JsVal::Undefined
        };
        let label_v = if leg.js_truthy() {
            prop(leg, "label")
        } else {
            JsVal::Undefined
        };
        let description = if desc_v.js_truthy() {
            desc_v
        } else if label_v.js_truthy() {
            label_v
        } else {
            JsVal::String(String::new())
        };
        let entry = obj(vec![
            ("id", id.clone()),
            ("priority", priority),
            ("condition", condition),
            ("pointType", point_type),
            ("description", description),
        ]);
        legs.push(entry.clone());
        if let Some(pos) = map_entries
            .iter()
            .position(|(k, _)| js_values_same(k, &id))
        {
            map_entries[pos].1 = entry;
        } else {
            map_entries.push((id, entry));
        }
    }
    let by_id = JsVal::object_from(vec![(
        "$jsMap".to_string(),
        JsVal::array(
            map_entries
                .into_iter()
                .map(|(k, v)| JsVal::array(vec![k, v]))
                .collect(),
        ),
    )]);
    Ok(obj(vec![
        ("legs", JsVal::array(legs)),
        ("byId", by_id),
    ]))
}

/// `pickEarliestShouldBuy(mineHits, byId)`.
pub fn pick_earliest_should_buy(mine_hits: &JsVal, by_id: &JsVal) -> JsVal {
    let hits = match mine_hits {
        JsVal::Array(a) if !a.is_empty() => a.as_slice(),
        _ => return JsVal::Null,
    };
    let hit = &hits[0];
    let hit_id = prop(hit, "legId");
    let leg_lookup = map_get_entry(by_id, &hit_id);
    let leg = if leg_lookup.js_truthy() {
        leg_lookup
    } else {
        JsVal::object()
    };
    let pt_v = prop(&leg, "pointType");
    let pt = if pt_v.js_truthy() { pt_v } else { JsVal::Null };
    let hit_priority = prop(hit, "priority");
    let leg_priority = prop(&leg, "priority");
    let priority = if !hit_priority.is_nullish() {
        hit_priority
    } else if !leg_priority.is_nullish() {
        leg_priority
    } else {
        JsVal::Null
    };
    let point_type_label = if pt.js_truthy() {
        match &pt {
            JsVal::String(s) => point_type_label(s),
            other => other.clone(),
        }
    } else {
        JsVal::Null
    };
    let price = prop(hit, "priceBnb");
    let price_out = if price.is_nullish() { JsVal::Null } else { price };
    let anchor = prop(hit, "anchorTickCount");
    let anchor_out = if anchor.is_nullish() { JsVal::Null } else { anchor };
    obj(vec![
        ("legId", hit_id),
        ("priority", priority),
        ("pointType", pt),
        ("pointTypeLabel", point_type_label),
        ("tsIso", prop(hit, "tsIso")),
        ("priceBnb", price_out),
        ("anchorTickCount", anchor_out),
    ])
}

fn csv_esc(v: &JsVal) -> String {
    if v.is_nullish() {
        return String::new();
    }
    let s = v.js_to_string();
    if s.contains('"') || s.contains(',') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s
    }
}

/// `toCsv(rows, columns)` — BOM + header (labels) + rows + trailing newline.
pub fn to_csv(rows: &JsVal, columns: &JsVal) -> String {
    let cols = arr_of(columns);
    let head: Vec<String> = cols
        .iter()
        .map(|c| csv_esc(&prop(c, "label")))
        .collect();
    let mut lines: Vec<String> = vec![head.join(",")];
    for r in arr_of(rows) {
        let line: Vec<String> = cols
            .iter()
            .map(|c| {
                let key = prop(c, "key");
                let v = if r.js_truthy() {
                    prop(r, &key.js_to_string())
                } else {
                    JsVal::Undefined
                };
                csv_esc(&v)
            })
            .collect();
        lines.push(line.join(","));
    }
    format!("\u{FEFF}{}\n", lines.join("\n"))
}

/// `fmtGateRow(g)`.
pub fn fmt_gate_row(g: &JsVal) -> String {
    let mut flags: Vec<&str> = Vec::new();
    if matches!(prop(g, "hit"), JsVal::Bool(true)) {
        flags.push("命中");
    }
    if matches!(prop(g, "activated"), JsVal::Bool(true)) {
        flags.push("激活");
    }
    if matches!(prop(g, "blocked"), JsVal::Bool(true)) {
        flags.push("拦截");
    }
    let flag = if flags.is_empty() {
        String::new()
    } else {
        format!(" [{}]", flags.join("+"))
    };
    let label_v = prop(g, "label");
    let id_v = prop(g, "id");
    let name = if !label_v.is_nullish() {
        label_v
    } else if !id_v.is_nullish() {
        id_v
    } else {
        JsVal::String("?".into())
    };
    let blocked = matches!(prop(g, "blocked"), JsVal::Bool(true));
    let value_v = prop(g, "value");
    let value = if value_v.is_nullish() {
        String::new()
    } else {
        value_v.js_to_string()
    };
    format!(
        "{}{} {}{}",
        name.js_to_string(),
        flag,
        if blocked { "🚫 " } else { "" },
        value
    )
}

// Silence unused-import warnings for helpers reserved for parity tests.
#[allow(dead_code)]
fn _js_lte_used(a: &JsVal, b: &JsVal) -> bool {
    js_lte(a, b)
}
