//! `buildFactorGates` / `finalizeGateRows` / `gateActivated` /
//! `filterArmsByClass` (119 gate rows + row templates).
//!
//! Labels and `line` texts are generated from the baseline JS-oracle fixture
//! (`registry_generated.rs`); dynamic `value` rendering and `hit` predicates
//! follow the JS source line-for-line with `jsnum` formatting semantics.

use richer_core::jsnum;
use richer_core::jsnum::JsValue;
use richer_strategy::JsVal;

use crate::factor_checks::arms::{fin, nv};
use crate::factor_checks::registry::{activation_only_set, gate_codes, GATE_TEMPLATES};

// ── formatting helpers (JS `Number.prototype.toFixed` / `String(number)`) ──

fn fixed_str(x: f64, digits: u32) -> String {
    jsnum::to_fixed(x, Some(&JsValue::Number(digits as f64))).unwrap_or_else(|_| "NaN".to_string())
}

fn fixed_num(x: f64, digits: u32) -> f64 {
    jsnum::to_fixed_to_f64(x, Some(&JsValue::Number(digits as f64))).unwrap_or(f64::NAN)
}

fn fixed_num_str(x: f64, digits: u32) -> String {
    jsnum::number_to_string(fixed_num(x, digits))
}

fn num_to_string(x: f64) -> String {
    jsnum::number_to_string(x)
}

/// `d(v, unit)`: `v === null || undefined ? '-' : String(v) + unit`.
fn d(v: &JsVal, unit: &str) -> String {
    match v {
        JsVal::Null | JsVal::Undefined => "-".to_string(),
        other => format!("{}{}", other.js_to_string(), unit),
    }
}

fn fixed_opt_unit(x: Option<f64>, digits: u32, unit: &str) -> String {
    match x {
        Some(v) => format!(" {}{}", fixed_num_str(v, digits), unit),
        None => " —".to_string(),
    }
}

// ── parts accessors (missing arm fields read as JS `null`) ────────────

fn a_present(parts: &JsVal, arm: &str) -> bool {
    let a = parts.prop(arm);
    a.js_truthy() && matches!(a, JsVal::Object(_) | JsVal::Array(_))
}

fn afield(parts: &JsVal, arm: &str, field: &str) -> JsVal {
    let a = parts.prop(arm);
    if !a.js_truthy() || !matches!(a, JsVal::Object(_) | JsVal::Array(_)) {
        // JS `const x = parts.<arm> || null` → property access short-circuits
        // to null/falsy; represent absent as Undefined so `=== null` checks
        // distinguish absent vs present-with-null (SKIP_ARM proxy / arm field).
        return JsVal::Undefined;
    }
    match a.prop(field) {
        JsVal::Undefined => JsVal::Null,
        other => other,
    }
}

fn anum(parts: &JsVal, arm: &str, field: &str) -> Option<f64> {
    fin(&afield(parts, arm, field))
}

fn araw(parts: &JsVal, arm: &str, field: &str) -> JsVal {
    afield(parts, arm, field)
}

fn ahit(parts: &JsVal, arm: &str) -> bool {
    matches!(afield(parts, arm, "hit"), JsVal::Bool(true))
}

fn has_non_null(v: &JsVal) -> bool {
    !matches!(v, JsVal::Null | JsVal::Undefined)
}

fn tf_raw(parts: &JsVal, key: &str) -> JsVal {
    let tf = parts.prop("trendFactors");
    if !tf.js_truthy() {
        return JsVal::Null;
    }
    match tf {
        JsVal::Object(_) | JsVal::Array(_) => match tf.prop(key) {
            JsVal::Undefined => JsVal::Null,
            other => other,
        },
        _ => JsVal::Null,
    }
}

fn tf_fin(parts: &JsVal, key: &str) -> Option<f64> {
    fin(&tf_raw(parts, key))
}

fn mk_value(s: String) -> JsVal {
    JsVal::String(s)
}

fn push_row(
    rows: &mut Vec<JsVal>,
    id: &str,
    value: JsVal,
    hit: bool,
    hit_code: Option<&str>,
) {
    let Some(&(gid, label, line, category)) = GATE_TEMPLATES
        .iter()
        .find(|(gid, _, _, _)| *gid == id)
    else {
        // All ids are static registry-generated entries (119/119 parity-locked).
        return;
    };
    let mut entries: Vec<(String, JsVal)> = vec![
        ("category".to_string(), JsVal::str(category)),
        ("id".to_string(), JsVal::str(gid)),
        ("label".to_string(), JsVal::str(label)),
        ("value".to_string(), value),
        ("line".to_string(), JsVal::str(line)),
        ("hit".to_string(), JsVal::Bool(hit)),
    ];
    if let Some(hc) = hit_code {
        entries.push(("hitCode".to_string(), JsVal::String(hc.to_string())));
    }
    rows.push(JsVal::object_from(entries));
}

// ── gate activation / arm class filtering ─────────────────────────────

fn as_string_vec(v: &JsVal) -> Option<Vec<String>> {
    match v {
        JsVal::Array(items) => Some(
            items
                .iter()
                .map(|x| match x {
                    JsVal::String(s) => s.clone(),
                    other => other.js_to_string(),
                })
                .collect(),
        ),
        JsVal::Object(entries) if entries.len() == 1 && entries[0].0 == "$jsSet" => {
            match &entries[0].1 {
                JsVal::Array(items) => Some(
                    items
                        .iter()
                        .map(|x| match x {
                            JsVal::String(s) => s.clone(),
                            other => other.js_to_string(),
                        })
                        .collect(),
                ),
                _ => Some(Vec::new()),
            }
        }
        _ => None,
    }
}

/// `gateActivated(gateId, armClass, exempt, allow = null, addOnly = null)`.
pub fn gate_activated(
    gate_id: &str,
    arm_class: &JsVal,
    exempt: &JsVal,
    allow: &JsVal,
    add_only: &JsVal,
) -> bool {
    let codes = match gate_codes(gate_id) {
        Some(c) if !c.is_empty() => c,
        _ => return false,
    };
    // const ex = Array.isArray(exempt) ? exempt : (exempt ? [...exempt] : [])
    let ex: Vec<String> = match exempt {
        JsVal::Array(_) => as_string_vec(exempt).unwrap_or_default(),
        _ => {
            if exempt.js_truthy() {
                as_string_vec(exempt).unwrap_or_default()
            } else {
                Vec::new()
            }
        }
    };
    if allow.js_truthy() {
        let allow_items = as_string_vec(allow).unwrap_or_default();
        return codes
            .iter()
            .any(|c| allow_items.iter().any(|a| a == c) && !ex.iter().any(|e| e == c));
    }
    let only: Vec<&str> = codes
        .iter()
        .copied()
        .filter(|c| activation_only_set().contains(*c))
        .collect();
    if only.len() == codes.len() {
        let add_items = if add_only.js_truthy() {
            as_string_vec(add_only).unwrap_or_default()
        } else {
            Vec::new()
        };
        return !add_items.is_empty()
            && only
                .iter()
                .any(|c| add_items.iter().any(|a| a == c) && !ex.iter().any(|e| e == c));
    }
    let famous_reason = codes
        .iter()
        .copied()
        .find(|c| *c == "fam_holding_thin" || *c == "fam_holding_dumping");
    let parts = JsVal::object_pairs([
        (
            "arms",
            JsVal::array(codes.iter().map(|c| JsVal::str(*c)).collect()),
        ),
        (
            "famousReason",
            famous_reason.map(JsVal::str).unwrap_or(JsVal::Null),
        ),
    ]);
    let ex_v = JsVal::array(ex.into_iter().map(JsVal::String).collect());
    let res = filter_arms_by_class(
        &parts,
        arm_class,
        &ex_v,
        &JsVal::Null,
        &JsVal::Null,
    );
    !matches!(res.prop("reason"), JsVal::Null)
}

/// `filterArmsByClass(parts, armClass, exempt = [], allow = null, add = null)`.
pub fn filter_arms_by_class(
    parts: &JsVal,
    arm_class: &JsVal,
    exempt: &JsVal,
    allow: &JsVal,
    add: &JsVal,
) -> JsVal {
    let arms: Vec<String> = match parts.prop("arms") {
        JsVal::Array(items) => items
            .iter()
            .map(|x| match x {
                JsVal::String(s) => s.clone(),
                other => other.js_to_string(),
            })
            .collect(),
        _ => Vec::new(),
    };
    let famous_reason = parts.prop("famousReason");
    let ex: Option<Vec<String>> = match exempt {
        JsVal::Array(_) => {
            let v = as_string_vec(exempt).unwrap_or_default();
            if v.is_empty() {
                None
            } else {
                Some(v)
            }
        }
        _ => None,
    };
    let add_set: Option<Vec<String>> = if !allow.js_truthy() {
        match add {
            JsVal::Array(_) => {
                let v = as_string_vec(add).unwrap_or_default();
                if v.is_empty() {
                    None
                } else {
                    Some(v)
                }
            }
            _ => None,
        }
    } else {
        None
    };
    let is_only = |c: &str| activation_only_set().contains(c);
    let added = |c: &str| {
        add_set
            .as_ref()
            .map(|a| a.iter().any(|x| x == c))
            .unwrap_or(false)
    };
    let fx = |r: &JsVal| -> JsVal {
        let truthy_and_in = ex
            .as_ref()
            .map(|e| {
                r.js_truthy()
                    && match r {
                        JsVal::String(s) => e.iter().any(|x| x == s),
                        _ => false,
                    }
            })
            .unwrap_or(false);
        if truthy_and_in {
            JsVal::Null
        } else {
            r.clone()
        }
    };
    if allow.js_truthy() {
        let allowed = as_string_vec(allow).unwrap_or_default();
        let filtered: Vec<JsVal> = arms
            .into_iter()
            .filter(|c| !ex.as_ref().map(|e| e.contains(c)).unwrap_or(false))
            .filter(|c| allowed.iter().any(|a| a == c))
            .map(JsVal::String)
            .collect();
        let reason = filtered.first().cloned().unwrap_or(JsVal::Null);
        return JsVal::object_pairs([("arms", JsVal::array(filtered)), ("reason", reason)]);
    }
    let is_cheat_class = matches!(arm_class, JsVal::String(s) if s == "cheat");
    if !is_cheat_class {
        let eff: Vec<String> = if ex.is_some() || add_set.is_some() {
            arms.into_iter()
                .filter(|c| {
                    let not_ex = !ex.as_ref().map(|e| e.contains(c)).unwrap_or(false);
                    not_ex && (!is_only(c) || added(c))
                })
                .collect()
        } else {
            arms
        };
        let fx_reason = fx(&famous_reason);
        let reason = if fx_reason.js_truthy() {
            fx_reason
        } else {
            eff.first()
                .map(|s| JsVal::String(s.clone()))
                .unwrap_or(JsVal::Null)
        };
        return JsVal::object_pairs([
            (
                "arms",
                JsVal::array(eff.into_iter().map(JsVal::String).collect()),
            ),
            ("reason", reason),
        ]);
    }
    // cheat branch: CHEAT_CLASS_ARM_CODES is empty, only added explicit arms survive.
    let filtered: Vec<JsVal> = arms
        .into_iter()
        .filter(|c| !ex.as_ref().map(|e| e.contains(c)).unwrap_or(false))
        .filter(|c| is_only(c) && added(c))
        .map(JsVal::String)
        .collect();
    let reason = filtered.first().cloned().unwrap_or(JsVal::Null);
    JsVal::object_pairs([("arms", JsVal::array(filtered)), ("reason", reason)])
}

// ── finalize row triple ──────────────────────────────────────────────

pub fn finalize_gate_rows(rows: &[JsVal], gate_policy: &JsVal) -> Vec<JsVal> {
    let policy = if gate_policy.js_truthy() {
        gate_policy.clone()
    } else {
        JsVal::object()
    };
    let blocking: Vec<String> = match policy.prop("blocking") {
        JsVal::Array(items) => items
            .iter()
            .map(|x| match x {
                JsVal::String(s) => s.clone(),
                other => other.js_to_string(),
            })
            .collect(),
        _ => Vec::new(),
    };
    let reason_v = policy.prop("reason");
    let arm_class = policy.prop("armClass");
    let exempt = policy.prop("exempt");
    let allow = policy.prop("allow");
    let add_only = policy.prop("addOnly");
    rows.iter()
        .map(|row| {
            if matches!(row.prop("group"), JsVal::String(ref s) if s == "trend") {
                return row.clone();
            }
            let id = row.prop("id");
            let id_s = match &id {
                JsVal::String(s) => s.clone(),
                _ => String::new(),
            };
            let codes = gate_codes(&id_s).unwrap_or(&[]);
            let hit_code = row.prop("hitCode");
            let hit = matches!(row.prop("hit"), JsVal::Bool(true));
            let code = if codes.len() == 1 {
                JsVal::str(codes[0])
            } else if hit {
                if !matches!(hit_code, JsVal::Null | JsVal::Undefined) {
                    hit_code.clone()
                } else if !codes.is_empty() {
                    JsVal::str(codes[0])
                } else {
                    JsVal::Null
                }
            } else {
                JsVal::Null
            };
            let activated = gate_activated(&id_s, &arm_class, &exempt, &allow, &add_only);
            let blocked = hit
                && codes.iter().any(|c| {
                    (matches!(&reason_v, JsVal::String(s) if s == c))
                        || blocking.iter().any(|b| b == c)
                });
            let mut entries: Vec<(String, JsVal)> = Vec::new();
            for (k, v) in row.own_entries() {
                if k == "hitCode" {
                    continue;
                }
                entries.push((k, v));
            }
            entries.push(("code".to_string(), code));
            entries.push(("activated".to_string(), JsVal::Bool(activated)));
            entries.push(("blocked".to_string(), JsVal::Bool(blocked)));
            entries.push(("source".to_string(), JsVal::str("gate")));
            entries.push(("group".to_string(), JsVal::str("fp")));
            JsVal::object_from(entries)
        })
        .collect()
}

// ── buildFactorGates ─────────────────────────────────────────────────

pub fn build_factor_gates(parts: &JsVal) -> Vec<JsVal> {
    let mut rows: Vec<JsVal> = Vec::with_capacity(119);

    // ── 25 directly-read trendFactors rows + explicit arm rows ──
    // 1 quiet_hold_post_bigbuy_churn_high
    {
        let num = tf_fin(parts, "tradesPerSecSinceFirstBigBuy05");
        let hit = num.map(|v| v >= 0.33).unwrap_or(false);
        let value = format!(
            "首笔大买单后成交速率{}",
            match num {
                Some(v) => format!(" {} 笔/秒", num_to_string(v)),
                None => " —".to_string(),
            }
        );
        push_row(&mut rows, "quiet_hold_post_bigbuy_churn_high", mk_value(value), hit, None);
    }
    // 2
    {
        let num = tf_fin(parts, "marketCap");
        let hit = num.map(|v| v <= 15.0).unwrap_or(false);
        let value = format!(
            "当前市值{}",
            match num { Some(v) => format!(" {} BNB", num_to_string(v)), None => " —".to_string() }
        );
        push_row(&mut rows, "quiet_hold_mcap_low", mk_value(value), hit, None);
    }
    // 3
    {
        let num = tf_fin(parts, "top2HolderCircPct");
        let hit = num.map(|v| v >= 20.0).unwrap_or(false);
        let value = format!(
            "前两大持币占流通{}",
            match num { Some(v) => format!(" {}%", num_to_string(v)), None => " —".to_string() }
        );
        push_row(&mut rows, "quiet_hold_top2_concentrated", mk_value(value), hit, None);
    }
    // 4
    {
        let num = tf_fin(parts, "reboundFromLow5sPct");
        let hit = num.map(|v| v <= 7.0).unwrap_or(false);
        let value = format!(
            "前5s自低点反弹{}",
            match num { Some(v) => format!(" {}%", num_to_string(v)), None => " —".to_string() }
        );
        push_row(&mut rows, "hhr_weak_rebound_low", mk_value(value), hit, None);
    }
    // 5
    {
        let num = tf_fin(parts, "maxBlockBuyWallets");
        let hit = num.map(|v| v <= 4.0).unwrap_or(false);
        let value = format!(
            "单块买入钱包数峰值{}",
            match num { Some(v) => format!(" {}", num_to_string(v)), None => " —".to_string() }
        );
        push_row(&mut rows, "organic_max_block_buy_wallets_low", mk_value(value), hit, None);
    }
    // 6
    {
        let num = tf_fin(parts, "priceVsMean180Pct");
        let hit = num.map(|v| v <= 1.56).unwrap_or(false);
        let value = format!(
            "较180s均笔价{}",
            match num { Some(v) => format!(" {}%", num_to_string(v)), None => " —".to_string() }
        );
        push_row(&mut rows, "hhr_price_vs_mean180_low", mk_value(value), hit, None);
    }
    // 7
    {
        let num = tf_fin(parts, "holdersExDust");
        let hit = num.map(|v| v <= 21.0).unwrap_or(false);
        let value = format!(
            "剔尘持币人{}",
            match num { Some(v) => format!(" {}", num_to_string(v)), None => " —".to_string() }
        );
        push_row(&mut rows, "hmct_holders_ex_dust_low", mk_value(value), hit, None);
    }
    // 8
    {
        let num = tf_fin(parts, "devSelfBuySupplyPct");
        let hit = num.map(|v| v >= 7.5).unwrap_or(false);
        let value = format!(
            "dev自买占总供应{}",
            match num { Some(v) => format!(" {}%", num_to_string(v)), None => " —".to_string() }
        );
        push_row(&mut rows, "organic_dev_selfbuy_high", mk_value(value), hit, None);
    }
    // 9
    {
        let num = tf_fin(parts, "tokenAgeSec");
        let hit = num.map(|v| v >= 8.0).unwrap_or(false);
        let value = format!(
            "票龄{}",
            match num { Some(v) => format!(" {}s", num_to_string(v)), None => " —".to_string() }
        );
        push_row(&mut rows, "confirm_age_stale", mk_value(value), hit, None);
    }
    // 10
    {
        let num = tf_fin(parts, "chg5Pct");
        let hit = num.map(|v| v >= 20.0).unwrap_or(false);
        let value = format!(
            "5s涨幅{}",
            match num { Some(v) => format!(" {}%", num_to_string(v)), None => " —".to_string() }
        );
        push_row(&mut rows, "epr_rebound_chase_5s_high", mk_value(value), hit, None);
    }
    // 11
    {
        let num = tf_fin(parts, "mmShapeBrokenStrictSec");
        let hit = num.map(|v| v >= 5.0).unwrap_or(false);
        let value = format!(
            "形态破位{}",
            match num { Some(v) => format!(" {}s", num_to_string(v)), None => " —".to_string() }
        );
        push_row(&mut rows, "mm_late_shape_broken", mk_value(value), hit, None);
    }
    // 12
    {
        let num = tf_fin(parts, "maxBlockDropPct");
        let hit = num.map(|v| v <= 5.0).unwrap_or(false);
        let value = format!(
            "最大单块跌幅{}",
            match num { Some(v) => format!(" {}%", num_to_string(v)), None => " —".to_string() }
        );
        push_row(&mut rows, "mm_late_no_pit_drop", mk_value(value), hit, None);
    }
    // 13
    {
        let num = tf_fin(parts, "maxBlockBuyWallets");
        let hit = num.map(|v| v <= 5.0).unwrap_or(false);
        let value = format!(
            "单块买入钱包峰值{}",
            match num { Some(v) => format!(" {}", num_to_string(v)), None => " —".to_string() }
        );
        push_row(&mut rows, "epr_abs_max_block_buy_wallets_low", mk_value(value), hit, None);
    }
    // 14
    {
        let num = tf_fin(parts, "mcapFromPeakPct");
        let hit = num.map(|v| v >= 40.0).unwrap_or(false);
        let value = format!(
            "距峰回撤{}",
            match num { Some(v) => format!(" {}%", num_to_string(v)), None => " —".to_string() }
        );
        push_row(&mut rows, "epr_abs_mcap_from_peak_high", mk_value(value), hit, None);
    }
    // 15
    {
        let num = tf_fin(parts, "fallLegSec");
        let hit = num.map(|v| v >= 9.0).unwrap_or(false);
        let value = format!(
            "下跌腿持续{}",
            match num { Some(v) => format!(" {}s", num_to_string(v)), None => " —".to_string() }
        );
        push_row(&mut rows, "epr_abs_fall_stale", mk_value(value), hit, None);
    }
    // 16
    {
        let num = tf_fin(parts, "fallLegSec");
        let hit = num.map(|v| v >= 0.55).unwrap_or(false);
        let value = format!(
            "下跌腿持续{}",
            match num { Some(v) => format!(" {}s", num_to_string(v)), None => " —".to_string() }
        );
        push_row(&mut rows, "mm_early_fall_leg_stale", mk_value(value), hit, None);
    }
    // 17
    {
        let num = tf_fin(parts, "recentFamousSellBnb");
        let hit = num.map(|v| v > 0.795).unwrap_or(false);
        let value = format!(
            "famous近60s卖出{}",
            match num { Some(v) => format!(" {} BNB", num_to_string(v)), None => " —".to_string() }
        );
        push_row(&mut rows, "mm_early_sellpoint_famous_sell_high", mk_value(value), hit, None);
    }
    // 18 fam_holding
    {
        let famous = parts.prop("famous");
        let t = {
            let tr = famous.prop("trace");
            if tr.js_truthy() { tr } else { JsVal::object() }
        };
        let value = format!(
            "自卖比{} 总买{} chg30{}",
            d(&t.prop("soldRatio"), ""),
            d(&t.prop("totalBuyBnb"), "B"),
            d(&t.prop("chg30Pct"), "%")
        );
        let reason = famous.prop("reason");
        let hit = matches!(&reason, JsVal::String(s) if s == "fam_holding_thin" || s == "fam_holding_dumping");
        let hc = match &reason {
            JsVal::String(s) => Some(s.clone()),
            _ => None,
        };
        push_row(&mut rows, "fam_holding", mk_value(value), hit, hc.as_deref());
    }
    // 19 holder_trend_loss
    {
        let slope = araw(parts, "holderTrendLoss", "slope");
        let gr = araw(parts, "holderTrendLoss", "growthRatio");
        let value = format!("斜率{} 增长率{}", d(&slope, ""), d(&gr, "%"));
        push_row(
            &mut rows,
            "holder_trend_loss",
            mk_value(value),
            ahit(parts, "holderTrendLoss"),
            None,
        );
    }
    // 20 wash_wallet
    {
        let value = format!(
            "买笔{} 对倒{}户",
            d(&araw(parts, "wash", "ratioPct"), "%"),
            d(&araw(parts, "wash", "washWallets"), "")
        );
        push_row(&mut rows, "wash_wallet", mk_value(value), ahit(parts, "wash"), None);
    }
    // 21 split_buy
    {
        let value = format!(
            "拆单{}（{}钱包/{}）",
            d(&araw(parts, "splitBuy", "sharePct"), "%"),
            d(&araw(parts, "splitBuy", "wallets"), ""),
            d(&araw(parts, "splitBuy", "bnb"), "B")
        );
        push_row(&mut rows, "split_buy", mk_value(value), ahit(parts, "splitBuy"), None);
    }
    // 22 gap_split
    {
        let value = format!(
            "空窗{}占{} 前{}后{}",
            d(&araw(parts, "gapSplit", "maxGapSec"), "s"),
            d(&araw(parts, "gapSplit", "gapRatioPct"), "%"),
            d(&araw(parts, "gapSplit", "preBuyBnb"), "B"),
            d(&araw(parts, "gapSplit", "postBuyBnb"), "B")
        );
        push_row(&mut rows, "gap_split", mk_value(value), ahit(parts, "gapSplit"), None);
    }
    // 23 late_reheat
    {
        let value = format!(
            "票龄{} 近30s{}",
            d(&araw(parts, "lateReheat", "ageSec"), "s"),
            d(&araw(parts, "lateReheat", "act30Bnb"), "B")
        );
        push_row(&mut rows, "late_reheat", mk_value(value), ahit(parts, "lateReheat"), None);
    }
    // 24 crowd_buy_in
    {
        let value = format!(
            "买前30s涌入{}（捆绑合一）",
            d(&araw(parts, "crowdBuyIn", "wallets"), "个")
        );
        push_row(&mut rows, "crowd_buy_in", mk_value(value), ahit(parts, "crowdBuyIn"), None);
    }
    // 25 rise_leg_absent
    {
        let value = format!(
            "上涨腿{} 下跌腿{}",
            d(&araw(parts, "riseLegAbsent", "riseLegSec"), "s"),
            d(&araw(parts, "riseLegAbsent", "fallLegSec"), "s")
        );
        push_row(&mut rows, "rise_leg_absent", mk_value(value), ahit(parts, "riseLegAbsent"), None);
    }
    // 26 spike_end_entry
    {
        let value = format!(
            "末3秒涨幅占腿幅{}",
            d(&araw(parts, "spikeEndEntry", "tailSharePct"), "%")
        );
        push_row(&mut rows, "spike_end_entry", mk_value(value), ahit(parts, "spikeEndEntry"), None);
    }
    // 27 rise_leg_too_short
    {
        let value = format!("腿龄{}", d(&araw(parts, "riseLegTooShort", "riseLegSec"), "s"));
        push_row(&mut rows, "rise_leg_too_short", mk_value(value), ahit(parts, "riseLegTooShort"), None);
    }
    // 28 rise_leg_start_high
    {
        let value = format!(
            "腿起点较首价{}",
            d(&araw(parts, "riseLegStartHigh", "startVsFirstPct"), "%")
        );
        push_row(&mut rows, "rise_leg_start_high", mk_value(value), ahit(parts, "riseLegStartHigh"), None);
    }
    // 29 tiny_buy_crowd
    {
        let value = format!(
            "买前60s买入{} 超小额占比{}",
            d(&araw(parts, "tinyBuyCrowd", "buyCount"), "笔"),
            d(&araw(parts, "tinyBuyCrowd", "tinySharePct"), "%")
        );
        push_row(&mut rows, "tiny_buy_crowd", mk_value(value), ahit(parts, "tinyBuyCrowd"), None);
    }
    // 30 dust_padded_crowd
    {
        let value = format!(
            "含尘买入{}（尘埃单{}）超小额占比{}｜不计尘埃单{}/{}",
            d(&araw(parts, "dustPaddedCrowd", "allN"), "笔"),
            d(&araw(parts, "dustPaddedCrowd", "dustN"), "笔"),
            d(&araw(parts, "dustPaddedCrowd", "tinyShareAllPct"), "%"),
            d(&araw(parts, "dustPaddedCrowd", "baseBuyCount"), "笔"),
            d(&araw(parts, "dustPaddedCrowd", "baseTinySharePct"), "%")
        );
        push_row(&mut rows, "dust_padded_crowd", mk_value(value), ahit(parts, "dustPaddedCrowd"), None);
    }
    // 31 launch_bundle_dom
    {
        let value = format!(
            "捆绑块占开盘买入{}",
            d(&araw(parts, "launchBundleDom", "domPct"), "%")
        );
        push_row(&mut rows, "launch_bundle_dom", mk_value(value), ahit(parts, "launchBundleDom"), None);
    }
    // 32 dev_unwound
    {
        let value = format!(
            "创建时自买{} 当前持仓{} 留存{}",
            d(&araw(parts, "devUnwound", "selfBuyPct"), "%"),
            d(&araw(parts, "devUnwound", "holdPct"), "%"),
            d(&araw(parts, "devUnwound", "retainedPct"), "%")
        );
        push_row(&mut rows, "dev_unwound", mk_value(value), ahit(parts, "devUnwound"), None);
    }
    // 33 mm_heavy_sell_pressure
    {
        let value = format!(
            "块窗净额失衡度{} 买点价较发行价{}",
            d(&araw(parts, "mmHeavySellPressure", "blkNetBuyRatioPct"), "%"),
            d(&araw(parts, "mmHeavySellPressure", "cvPct"), "%")
        );
        push_row(&mut rows, "mm_heavy_sell_pressure", mk_value(value), ahit(parts, "mmHeavySellPressure"), None);
    }
    // 34 mm_notorious_holder
    {
        let value = format!(
            "臭名钱包合计持仓占流通{} 占供应量{}",
            d(&araw(parts, "mmNotoriousHolder", "circPct"), "%"),
            d(&araw(parts, "mmNotoriousHolder", "supplyPct"), "%")
        );
        push_row(&mut rows, "mm_notorious_holder", mk_value(value), ahit(parts, "mmNotoriousHolder"), None);
    }
    // 35 mm_giant_buy_block
    {
        let mb = anum(parts, "mmGiantBuyBlock", "maxBlockBuyBnb");
        let value = format!(
            "最大单块买额{}",
            match mb { Some(v) => format!("{}B", fixed_num_str(v, 2)), None => "-".to_string() }
        );
        push_row(&mut rows, "mm_giant_buy_block", mk_value(value), ahit(parts, "mmGiantBuyBlock"), None);
    }
    // 36 mm_double_giant_block
    {
        let v = anum(parts, "mmDoubleGiantBlock", "top2BlockBuyBnb");
        let value = format!(
            "两最大块买额和{}",
            match v { Some(x) => format!("{}B", fixed_num_str(x, 2)), None => "-".to_string() }
        );
        push_row(&mut rows, "mm_double_giant_block", mk_value(value), ahit(parts, "mmDoubleGiantBlock"), None);
    }
    // 37 mm_big_buyer_dumping
    {
        let bd = JsVal::object();
        let mb_raw = araw(parts, "mmBigBuyerDumping", "maxBuyBnb");
        let ls_raw = araw(parts, "mmBigBuyerDumping", "lastSellSec");
        let _ = bd;
        let has_bn = has_non_null(&mb_raw);
        let fresh = has_non_null(&ls_raw)
            && matches!(&ls_raw, JsVal::Number(n) if *n <= 10.0);
        let mb_part = if has_bn {
            format!("{}B", fixed_num_str(mb_raw.as_f64().unwrap_or(f64::NAN), 2))
        } else {
            "-".to_string()
        };
        let ls_part = if has_non_null(&ls_raw) {
            match ls_raw.as_f64() {
                Some(v) => format!("{}s", fixed_num_str(v, 1)),
                None => "-".to_string(),
            }
        } else {
            "-".to_string()
        };
        let value = format!(
            "最大单笔买入{} 最近一笔卖出距今{}{}",
            mb_part,
            ls_part,
            if has_bn && !fresh { "（已停手）" } else { "" }
        );
        push_row(&mut rows, "mm_big_buyer_dumping", mk_value(value), ahit(parts, "mmBigBuyerDumping"), None);
    }
    // 38 prior_buyers_gone
    {
        let pg = parts.prop("priorBuyersGone");
        let decent = afield(parts, "priorBuyersGone", "decent");
        let ok = has_non_null(&decent);
        let value = if ok {
            let hold = anum(parts, "priorBuyersGone", "holdPct");
            let hold_str = match hold {
                Some(v) => format!("{}%", fixed_num_str(v, 1)),
                None => "-".to_string(),
            };
            format!(
                "买点前像样买家{}个 仍持有{}个（{}）｜买过{}个钱包 买{}B 卖{}B",
                d(&decent, ""),
                d(&araw(parts, "priorBuyersGone", "held"), ""),
                hold_str,
                d(&araw(parts, "priorBuyersGone", "buyers"), ""),
                d(&araw(parts, "priorBuyersGone", "buyBnb"), ""),
                d(&araw(parts, "priorBuyersGone", "sellBnb"), "")
            )
        } else {
            let reason = if pg.js_truthy() && pg.prop("reason").js_truthy() {
                pg.prop("reason").js_to_string()
            } else {
                "未评估".to_string()
            };
            format!("买点前像样买家 —（{}）", reason)
        };
        push_row(&mut rows, "prior_buyers_gone", mk_value(value), ahit(parts, "priorBuyersGone"), None);
    }
    // 39 mm_pure_pair_share
    {
        let pp = parts.prop("mmPurePairShare");
        let share = araw(parts, "mmPurePairShare", "sharePct");
        let exempt = matches!(afield(parts, "mmPurePairShare", "exempt"), JsVal::Bool(true));
        let suffix = if exempt {
            let by = araw(parts, "mmPurePairShare", "exemptBy");
            format!(
                "（{}）",
                if matches!(by, JsVal::String(ref s) if s == "solo_sell") {
                    "单卖方豁免"
                } else {
                    "典型做市豁免"
                }
            )
        } else {
            String::new()
        };
        let _ = pp;
        let value = format!("同块 ≥2 钱包买入块占买额{}{}", d(&share, "%"), suffix);
        push_row(&mut rows, "mm_pure_pair_share", mk_value(value), ahit(parts, "mmPurePairShare"), None);
    }
    // 40 mm_fast_block_pull
    {
        let f = afield(parts, "mmFastBlockPull", "chg10Pct");
        let value = format!(
            "近 10 个有交易块涨幅{}",
            if a_present(parts, "mmFastBlockPull") && matches!(f, JsVal::Null) {
                " —（不足 11 个有交易块）".to_string()
            } else {
                format!(" {}", d(&f, "%"))
            }
        );
        push_row(&mut rows, "mm_fast_block_pull", mk_value(value), ahit(parts, "mmFastBlockPull"), None);
    }
    // 41 mm_pulse_leg
    {
        let f = afield(parts, "mmPulseLeg", "concPct");
        let value = format!(
            "腿内最大 10 秒桶涨幅占全腿{}",
            if a_present(parts, "mmPulseLeg") && matches!(f, JsVal::Null) {
                " —（无上涨腿 / 腿无涨幅）".to_string()
            } else {
                format!(" {}", d(&f, "%"))
            }
        );
        push_row(&mut rows, "mm_pulse_leg", mk_value(value), ahit(parts, "mmPulseLeg"), None);
    }
    // 42 mm_burst_then_dry
    {
        let mb_opt = anum(parts, "mmBurstThenDry", "maxBlockBuyBnb");
        let has_pl = anum(parts, "mmBurstThenDry", "postPeakLiqPct").is_some();
        let mb_str = match mb_opt {
            Some(v) => format!(" {}B", fixed_num_str(v, 2)),
            None => " —".to_string(),
        };
        let pl_str = if has_pl {
            format!(" {}%", d(&araw(parts, "mmBurstThenDry", "postPeakLiqPct"), ""))
        } else {
            " —（峰值就在此刻 / 键缺席）".to_string()
        };
        let value = format!("最大单块买额{}｜峰后流动性比{}", mb_str, pl_str);
        push_row(&mut rows, "mm_burst_then_dry", mk_value(value), ahit(parts, "mmBurstThenDry"), None);
    }
    // 43 mm_holder_stall
    {
        let present = a_present(parts, "mmHolderStall");
        let f = afield(parts, "mmHolderStall", "medianUp");
        let val = if present && matches!(f, JsVal::Null) {
            " —（键缺席）".to_string()
        } else if present && matches!(f, JsVal::Number(v) if v == 0.0) {
            " 未上升".to_string()
        } else {
            " 上升".to_string()
        };
        let value = format!("持有人数中位数{}", val);
        push_row(&mut rows, "mm_holder_stall", mk_value(value), ahit(parts, "mmHolderStall"), None);
    }
    // 44 high_hold_peak_dry
    {
        let ppl = anum(parts, "highHoldPeakDry", "postPeakLiqPct");
        let ath = anum(parts, "highHoldPeakDry", "athVsLaunchPct");
        let n60 = anum(parts, "highHoldPeakDry", "relTrades60s");
        let value = format!(
            "峰后流动性比{}｜历史最高较首价{}｜近60s笔数{}",
            ppl.map(|_| format!(" {}%", d(&araw(parts, "highHoldPeakDry", "postPeakLiqPct"), ""))).unwrap_or_else(|| " —".to_string()),
            ath.map(|_| format!(" {}%", d(&araw(parts, "highHoldPeakDry", "athVsLaunchPct"), ""))).unwrap_or_else(|| " —".to_string()),
            n60.map(|_| format!(" {}", d(&araw(parts, "highHoldPeakDry", "relTrades60s"), ""))).unwrap_or_else(|| " —".to_string()),
        );
        push_row(&mut rows, "high_hold_peak_dry", mk_value(value), ahit(parts, "highHoldPeakDry"), None);
    }
    // 45 high_hold_long_gap
    {
        let g = anum(parts, "highHoldLongGap", "maxTickGapSec");
        let rec = anum(parts, "highHoldLongGap", "secSinceLastLongTickGap");
        let value = format!(
            "买前最长 tick 静默{}｜上次长断档结束距今{}",
            g.map(|_| format!(" {}s", d(&araw(parts, "highHoldLongGap", "maxTickGapSec"), ""))).unwrap_or_else(|| " —".to_string()),
            rec.map(|_| format!(" {}s", d(&araw(parts, "highHoldLongGap", "secSinceLastLongTickGap"), ""))).unwrap_or_else(|| " —".to_string()),
        );
        push_row(&mut rows, "high_hold_long_gap", mk_value(value), ahit(parts, "highHoldLongGap"), None);
    }
    // 46 mm_multi_wallet_bundle
    {
        let share = araw(parts, "mmMultiWalletBundle", "sharePct");
        let med = araw(parts, "mmMultiWalletBundle", "perWalletMedianBnb");
        let value = format!(
            "多钱包捆绑块参与钱包占比{}｜每钱包买额中位{}",
            if has_non_null(&share) { format!(" {}%", d(&share, "")) } else { " —".to_string() },
            if has_non_null(&med) { format!(" {}B", d(&med, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_multi_wallet_bundle", mk_value(value), ahit(parts, "mmMultiWalletBundle"), None);
    }
    // 47 high_hold_60s_band
    {
        let c = anum(parts, "highHoldChg60Band", "chg60Pct");
        let value = format!(
            "60秒涨幅{}",
            c.map(|_| format!(" {}%", d(&araw(parts, "highHoldChg60Band", "chg60Pct"), ""))).unwrap_or_else(|| " —".to_string())
        );
        push_row(&mut rows, "high_hold_60s_band", mk_value(value), ahit(parts, "highHoldChg60Band"), None);
    }
    // 48 mm_exact_roundtrip
    {
        let share = araw(parts, "mmExactRoundtrip", "sellSharePct");
        let cross = araw(parts, "mmExactRoundtrip", "crossSellCount");
        let ws = araw(parts, "mmExactRoundtrip", "walletSharePct");
        let value = format!(
            "原数卖回卖单占比{}｜跨地址同额配对{}｜同钱包往返钱包占比{}",
            if has_non_null(&share) { format!(" {}%", d(&share, "")) } else { " —".to_string() },
            if has_non_null(&cross) { format!(" {} 笔", d(&cross, "")) } else { " —".to_string() },
            if has_non_null(&ws) { format!(" {}%", d(&ws, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_exact_roundtrip", mk_value(value), ahit(parts, "mmExactRoundtrip"), None);
    }
    // 49 mm_big_block_buy
    {
        let mb = anum(parts, "mmBigBlockBuy", "maxBlockBuyBnb");
        let value = format!("最大单块买额{}", fixed_opt_unit(mb, 2, "B"));
        push_row(&mut rows, "mm_big_block_buy", mk_value(value), ahit(parts, "mmBigBlockBuy"), None);
    }
    // 50 high_hold_mean180_premium
    {
        let v = anum(parts, "highHoldMean180Premium", "priceVsMean180Pct");
        let value = format!(
            "较近180s均笔价升水{}",
            v.map(|_| format!(" {}%", d(&araw(parts, "highHoldMean180Premium", "priceVsMean180Pct"), ""))).unwrap_or_else(|| " —".to_string())
        );
        push_row(&mut rows, "high_hold_mean180_premium", mk_value(value), ahit(parts, "highHoldMean180Premium"), None);
    }
    // 51 mm_first_block_pump_fade
    {
        let rise = anum(parts, "mmFirstBlockPumpFade", "firstBlockRiseFromLaunchPct");
        let share = anum(parts, "mmFirstBlockPumpFade", "firstBlockBuyAmountSharePct");
        let value = format!(
            "首块较发行价涨幅{}｜首块买额占全部买入{}",
            rise.map(|_| format!(" {}%", d(&araw(parts, "mmFirstBlockPumpFade", "firstBlockRiseFromLaunchPct"), ""))).unwrap_or_else(|| " —".to_string()),
            share.map(|_| format!(" {}%", d(&araw(parts, "mmFirstBlockPumpFade", "firstBlockBuyAmountSharePct"), ""))).unwrap_or_else(|| " —".to_string())
        );
        push_row(&mut rows, "mm_first_block_pump_fade", mk_value(value), ahit(parts, "mmFirstBlockPumpFade"), None);
    }
    // 52 mm_famous_heavy
    {
        let v = araw(parts, "mmFamousHeavy", "sharePct");
        let value = format!(
            "famous买入额占比{}",
            if has_non_null(&v) { format!(" {}%", d(&v, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_famous_heavy", mk_value(value), ahit(parts, "mmFamousHeavy"), None);
    }
    // 53 high_hold_machine_net_buy
    {
        let m = anum(parts, "highHoldMachineNetBuy", "machineNetBuy180");
        let value = format!(
            "买前180s机器钱包净买入{}",
            m.map(|_| format!(" {}B", d(&araw(parts, "highHoldMachineNetBuy", "machineNetBuy180"), ""))).unwrap_or_else(|| " —".to_string())
        );
        push_row(&mut rows, "high_hold_machine_net_buy", mk_value(value), ahit(parts, "highHoldMachineNetBuy"), None);
    }
    // 54 mm_early_high_ath
    {
        let a = araw(parts, "mmEarlyHighAth", "athVsFloorPct");
        let value = format!(
            "历史最高较发行地板{}",
            if has_non_null(&a) { format!(" {}%", d(&a, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_early_high_ath", mk_value(value), ahit(parts, "mmEarlyHighAth"), None);
    }
    // 55 mm_early_low_exact_sell
    {
        let l = araw(parts, "mmEarlyLowExactSell", "sellSharePct");
        let value = format!(
            "卖单原数卖回占比{}",
            if has_non_null(&l) { format!(" {}%", d(&l, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_early_low_exact_sell", mk_value(value), ahit(parts, "mmEarlyLowExactSell"), None);
    }
    // 56 market_newborn_hot
    {
        let n = araw(parts, "marketNewbornHot", "marketNewbornCount1h");
        let value = format!(
            "近1小时全市场新出生代币数{}",
            if has_non_null(&n) { format!(" {} 个", d(&n, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "market_newborn_hot", mk_value(value), ahit(parts, "marketNewbornHot"), None);
    }
    // 57 high_hold_thin_roundtrip
    {
        let share = araw(parts, "highHoldThinRoundtrip", "sellSharePct");
        let cross = araw(parts, "highHoldThinRoundtrip", "crossSellCount");
        let ratio = anum(parts, "highHoldThinRoundtrip", "avgTradeRatio");
        let value = format!(
            "原数卖回占比{}｜跨地址同额配对{}｜笔均/全市场笔均{}",
            if has_non_null(&share) { format!(" {}%", d(&share, "")) } else { " —".to_string() },
            if has_non_null(&cross) { format!(" {} 笔", d(&cross, "")) } else { " —".to_string() },
            ratio.map(|r| format!(" {}%", fixed_str(r * 100.0, 1))).unwrap_or_else(|| " —".to_string())
        );
        push_row(&mut rows, "high_hold_thin_roundtrip", mk_value(value), ahit(parts, "highHoldThinRoundtrip"), None);
    }
    // 58 high_hold_thin_turnover
    {
        let mc = araw(parts, "highHoldThinTurnover", "marketCap");
        let vol = araw(parts, "highHoldThinTurnover", "actTotalBnb60s");
        let ratio = anum(parts, "highHoldThinTurnover", "turnover60Ratio");
        let value = format!(
            "市值{}｜近60s成交额{}｜60s换手{}",
            if has_non_null(&mc) { format!(" {}B", d(&mc, "")) } else { " —".to_string() },
            if has_non_null(&vol) { format!(" {}B", d(&vol, "")) } else { " —".to_string() },
            ratio.map(|r| format!(" {}%", fixed_str(r * 100.0, 2))).unwrap_or_else(|| " —".to_string())
        );
        push_row(&mut rows, "high_hold_thin_turnover", mk_value(value), ahit(parts, "highHoldThinTurnover"), None);
    }
    // 59 high_hold_ma60_deep_fall
    {
        let v = araw(parts, "highHoldMa60DeepFall", "priceMa60SlopePct");
        let value = format!(
            "近60s均笔价较前60s{}",
            if has_non_null(&v) { format!(" {}%", d(&v, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "high_hold_ma60_deep_fall", mk_value(value), ahit(parts, "highHoldMa60DeepFall"), None);
    }
    // 60 high_hold_near_peak_high_cap
    {
        let mc = araw(parts, "highHoldNearPeakHighCap", "marketCap");
        let po = araw(parts, "highHoldNearPeakHighCap", "mcapFromPeakPct");
        let value = format!(
            "市值{}｜距峰回撤{}",
            if has_non_null(&mc) { format!(" {}B", d(&mc, "")) } else { " —".to_string() },
            if has_non_null(&po) { format!(" {}%", d(&po, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "high_hold_near_peak_high_cap", mk_value(value), ahit(parts, "highHoldNearPeakHighCap"), None);
    }
    // 61 high_hold_holder_shrink
    {
        let hs = parts.prop("highHoldHolderShrink");
        let reason = afield(parts, "highHoldHolderShrink", "reason");
        let val = if a_present(parts, "highHoldHolderShrink") && matches!(&reason, JsVal::Null) {
            let high = araw(parts, "highHoldHolderShrink", "holdersAtHigh");
            let now = araw(parts, "highHoldHolderShrink", "holdersNow");
            let delta = araw(parts, "highHoldHolderShrink", "delta");
            let growth = afield(parts, "highHoldHolderShrink", "growthPct");
            let delta_str = if has_non_null(&delta) {
                let dnum = delta.as_f64().unwrap_or(f64::NAN);
                if dnum > 0.0 {
                    format!("+{}", d(&delta, ""))
                } else {
                    d(&delta, "")
                }
            } else {
                " —".to_string()
            };
            let growth_suffix = if has_non_null(&growth) {
                format!(" / {}%", d(&growth, ""))
            } else {
                String::new()
            };
            format!(
                "峰值秒持币{} → 现{}（Δ{}{}）",
                if has_non_null(&high) { format!(" {}", d(&high, "")) } else { " —".to_string() },
                if has_non_null(&now) { format!(" {}", d(&now, "")) } else { " —".to_string() },
                delta_str,
                growth_suffix
            )
        } else {
            let reason_s = if reason.js_truthy() { reason.js_to_string() } else { "no_data".to_string() };
            format!("—（{}）", reason_s)
        };
        let _ = hs;
        push_row(&mut rows, "high_hold_holder_shrink", mk_value(val), ahit(parts, "highHoldHolderShrink"), None);
    }
    // 62 mm_thin_main_blocks
    {
        let waves = anum(parts, "mmThinMainBlocks", "waves");
        let wmw = anum(parts, "mmThinMainBlocks", "waveMinWallets");
        let wmax = anum(parts, "mmThinMainBlocks", "waveMaxWalletBnb");
        let value = format!(
            "前期捆绑波次{}｜最早两波次最小钱包{}｜最早两波次单钱包最大买额{}",
            waves.map(|_| format!(" {} 个", d(&araw(parts, "mmThinMainBlocks", "waves"), ""))).unwrap_or_else(|| " —".to_string()),
            wmw.map(|_| format!(" {} 钱包", d(&araw(parts, "mmThinMainBlocks", "waveMinWallets"), ""))).unwrap_or_else(|| " —".to_string()),
            wmax.map(|v| format!(" {}B", fixed_num_str(v, 2))).unwrap_or_else(|| " —".to_string()),
        );
        push_row(&mut rows, "mm_thin_main_blocks", mk_value(value), ahit(parts, "mmThinMainBlocks"), None);
    }
    // 63 mm_tail_quiet
    {
        let t6 = araw(parts, "mmTailQuiet", "tailBuyBnb6s");
        let t4 = araw(parts, "mmTailQuiet", "tailBuyBnb4s");
        let gb = araw(parts, "mmTailQuiet", "prevTickGapBlocks");
        let gs = araw(parts, "mmTailQuiet", "prevTickGapSec");
        let value = format!(
            "近6s买盘{}｜近4s买盘{}｜末块间隔{}{}",
            if has_non_null(&t6) { format!(" {}B", d(&t6, "")) } else { " —".to_string() },
            if has_non_null(&t4) { format!(" {}B", d(&t4, "")) } else { " —".to_string() },
            if has_non_null(&gb) { format!(" {}块", d(&gb, "")) } else { " —".to_string() },
            if has_non_null(&gs) { format!("/{}s", d(&gs, "")) } else { String::new() },
        );
        push_row(&mut rows, "mm_tail_quiet", mk_value(value), ahit(parts, "mmTailQuiet"), None);
    }
    // 64 mm_low_block_liquidity
    {
        let med = araw(parts, "mmLowBlockLiquidity", "blockLiquidityMedBnb");
        let bcr = araw(parts, "mmLowBlockLiquidity", "buyCountRatioPct");
        let big = araw(parts, "mmLowBlockLiquidity", "bigBuyersCount");
        let exempt = matches!(afield(parts, "mmLowBlockLiquidity", "exempt"), JsVal::Bool(true));
        let value = format!(
            "块成交额中位{}｜买笔占比{}｜0.19B级买家{}{}",
            if has_non_null(&med) { format!(" {}B", d(&med, "")) } else { " —".to_string() },
            if has_non_null(&bcr) { format!(" {}%", d(&bcr, "")) } else { " —".to_string() },
            if has_non_null(&big) { format!(" {}", d(&big, "")) } else { " —".to_string() },
            if exempt { "（活跃买盘+大户在场豁免）" } else { "" }
        );
        push_row(&mut rows, "mm_low_block_liquidity", mk_value(value), ahit(parts, "mmLowBlockLiquidity"), None);
    }
    // 65 mm_micro_bundle_streak
    {
        let s = araw(parts, "mmMicroBundleStreak", "streak");
        let value = format!(
            "连续小额多钱包块{}",
            if has_non_null(&s) { format!(" {} 块", d(&s, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_micro_bundle_streak", mk_value(value), ahit(parts, "mmMicroBundleStreak"), None);
    }
    // 66 mm_first_block_small_bundle
    {
        let n = araw(parts, "mmFirstBlockSmallBundle", "launchFirstBlockWallets");
        let tot = araw(parts, "mmFirstBlockSmallBundle", "firstBlockBuyTotalBnb");
        let mx = araw(parts, "mmFirstBlockSmallBundle", "firstBlockBuyMaxWalletBnb");
        let value = format!(
            "首块钱包{}｜首块总额{}｜首块单钱包最大{}",
            if has_non_null(&n) { format!(" {} 个", d(&n, "")) } else { " —".to_string() },
            if has_non_null(&tot) { format!(" {}B", d(&tot, "")) } else { " —".to_string() },
            if has_non_null(&mx) { format!(" {}B", d(&mx, "")) } else { " —".to_string() },
        );
        push_row(&mut rows, "mm_first_block_small_bundle", mk_value(value), ahit(parts, "mmFirstBlockSmallBundle"), None);
    }
    // 67 mm_uniform_buy_amount
    {
        let r = araw(parts, "mmUniformBuyAmount", "coreRatio");
        let c = araw(parts, "mmUniformBuyAmount", "coreCount");
        let value = format!(
            "核心带买额比{}｜核心带笔数{}",
            if has_non_null(&r) { format!(" {}×", d(&r, "")) } else { " —".to_string() },
            if has_non_null(&c) { format!(" {}", d(&c, "")) } else { " —".to_string() },
        );
        push_row(&mut rows, "mm_uniform_buy_amount", mk_value(value), ahit(parts, "mmUniformBuyAmount"), None);
    }
    // 68 mm_dev_partial_sell
    {
        let sb = anum(parts, "mmDevPartialSell", "selfBuyPct");
        let h = anum(parts, "mmDevPartialSell", "holdPct");
        let r = araw(parts, "mmDevPartialSell", "retainPct");
        let value = format!(
            "dev 自买{}｜当前留存{}｜留存比{}",
            sb.map(|v| format!(" {}%", fixed_str(v, 2))).unwrap_or_else(|| " —".to_string()),
            h.map(|v| format!(" {}%", fixed_str(v, 2))).unwrap_or_else(|| " —".to_string()),
            if has_non_null(&r) { format!(" {}%", d(&r, "")) } else { " —".to_string() },
        );
        push_row(&mut rows, "mm_dev_partial_sell", mk_value(value), ahit(parts, "mmDevPartialSell"), None);
    }
    // 69 mm_no_buyer_after_first_wave
    {
        let a = araw(parts, "mmNoBuyerAfterFirstWave", "firstSecondBuyBnb");
        let b = araw(parts, "mmNoBuyerAfterFirstWave", "postFirstSecondMaxWalletBuyBnb");
        let value = format!(
            "首时点买入额{}｜首时点外最大单钱包{}",
            if has_non_null(&a) { format!(" {}B", d(&a, "")) } else { " —".to_string() },
            if has_non_null(&b) { format!(" {}B", d(&b, "")) } else { " —".to_string() },
        );
        push_row(&mut rows, "mm_no_buyer_after_first_wave", mk_value(value), ahit(parts, "mmNoBuyerAfterFirstWave"), None);
    }
    // 70 mm_recent_block_rise
    {
        let r = araw(parts, "mmRecentBlockRise", "recentMaxBlockRisePct");
        let a = araw(parts, "mmRecentBlockRise", "maxBlockRisePct");
        let value = format!(
            "近30s最大单块涨幅{}｜全史最大{}",
            if has_non_null(&r) { format!(" {}%", d(&r, "")) } else { " —".to_string() },
            if has_non_null(&a) { format!(" {}%", d(&a, "")) } else { " —".to_string() },
        );
        push_row(&mut rows, "mm_recent_block_rise", mk_value(value), ahit(parts, "mmRecentBlockRise"), None);
    }
    // 71 mm_post_peak_dry
    {
        let pl = araw(parts, "mmPostPeakDry", "postPeakLiqPct");
        let value = format!(
            "峰后流动性比{}",
            if has_non_null(&pl) { format!(" {}%", d(&pl, "")) } else { " —（峰值就在此刻 / 键缺席）".to_string() }
        );
        push_row(&mut rows, "mm_post_peak_dry", mk_value(value), ahit(parts, "mmPostPeakDry"), None);
    }
    // 72 mm_first_big_buy_blocks
    {
        let n05 = araw(parts, "mmFirstBigBuyBlocks", "tradedBlkCountSinceFirstBigBuy05");
        let n08 = araw(parts, "mmFirstBigBuyBlocks", "tradedBlkCountSinceFirstBigBuy08");
        let value = format!(
            "0.5B块起块数{}｜0.8B块起块数{}",
            if has_non_null(&n05) { format!(" {}", d(&n05, "")) } else { " —".to_string() },
            if has_non_null(&n08) { format!(" {}", d(&n08, "")) } else { " —".to_string() },
        );
        push_row(&mut rows, "mm_first_big_buy_blocks", mk_value(value), ahit(parts, "mmFirstBigBuyBlocks"), None);
    }
    // 73 mm_first_big_buy_stale
    {
        let a08 = araw(parts, "mmFirstBigBuyStale", "tokenAgeSecSinceFirstBigBuy08");
        let value = format!(
            "首大买入(0.8B)距今{}",
            if has_non_null(&a08) { format!(" {}s", d(&a08, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_first_big_buy_stale", mk_value(value), ahit(parts, "mmFirstBigBuyStale"), None);
    }
    // 74 mm_launch_break_big_age
    {
        let m = araw(parts, "mmLaunchBreakBigAge", "minVsFirstPricePct");
        let a = araw(parts, "mmLaunchBreakBigAge", "tokenAgeSecSinceFirstBigBuy08");
        let value = format!(
            "最低/首价{}｜B0=0.8块距今{}",
            if has_non_null(&m) { format!(" {}%", d(&m, "")) } else { " —".to_string() },
            if has_non_null(&a) { format!(" {}s", d(&a, "")) } else { " —".to_string() },
        );
        push_row(&mut rows, "mm_launch_break_big_age", mk_value(value), ahit(parts, "mmLaunchBreakBigAge"), None);
    }
    // 75 mm_holder_recent4_no_growth
    {
        let v = araw(parts, "mmHolderRecent4NoGrowth", "holderRecent4BlockNetChange");
        let value = format!(
            "最近4块持有者净变化{}",
            if has_non_null(&v) { format!(" {}", d(&v, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_holder_recent4_no_growth", mk_value(value), ahit(parts, "mmHolderRecent4NoGrowth"), None);
    }
    // 76 mm_holder_fast_drawdown_rebound
    {
        let abs = araw(parts, "mmHolderFastDrawdownRebound", "holderFastDrawdownAbs");
        let drop = araw(parts, "mmHolderFastDrawdownRebound", "holderFastDrawdownDropBlocks");
        let jump = araw(parts, "mmHolderFastDrawdownRebound", "holderFastDrawdownReboundJump");
        let recb = araw(parts, "mmHolderFastDrawdownRebound", "holderFastDrawdownRecoveryBlocks");
        let recms = araw(parts, "mmHolderFastDrawdownRebound", "holderFastDrawdownRecoveryMs");
        let value = format!(
            "回撤{}{}｜单块回升{}｜拉回{}{}",
            if has_non_null(&abs) { format!(" {}", d(&abs, "")) } else { " —".to_string() },
            if has_non_null(&drop) { format!("({}块)", d(&drop, "")) } else { String::new() },
            if has_non_null(&jump) { format!(" +{}", d(&jump, "")) } else { " —".to_string() },
            if has_non_null(&recb) { format!(" {}块", d(&recb, "")) } else { " —".to_string() },
            if has_non_null(&recms) { format!("/{}ms", d(&recms, "")) } else { String::new() },
        );
        push_row(&mut rows, "mm_holder_fast_drawdown_rebound", mk_value(value), ahit(parts, "mmHolderFastDrawdownRebound"), None);
    }
    // 77 high_hold_gap90
    {
        let g = araw(parts, "highHoldGap90", "maxTickGapAfter20TradesSec");
        let f = araw(parts, "highHoldGap90", "famousLifetimeBuyBnb");
        let value = format!(
            "前期20笔后最长空窗{}｜famous累计买入{}",
            if has_non_null(&g) { format!(" {}s", d(&g, "")) } else { " —".to_string() },
            if has_non_null(&f) { format!(" {}", d(&f, "")) } else { " —".to_string() },
        );
        push_row(&mut rows, "high_hold_gap90", mk_value(value), ahit(parts, "highHoldGap90"), None);
    }
    // 78 high_hold_launch_mcap_dump
    {
        let l = anum(parts, "highHoldLaunchMcapDump", "launchMarketCapBnb");
        let e = araw(parts, "highHoldLaunchMcapDump", "earlyReturn");
        let value = format!(
            "首笔折算市值{}｜较首笔{}",
            l.map(|v| format!(" {} BNB", fixed_str(v, 2))).unwrap_or_else(|| " —".to_string()),
            if has_non_null(&e) { format!(" {}%", d(&e, "")) } else { " —".to_string() },
        );
        push_row(&mut rows, "high_hold_launch_mcap_dump", mk_value(value), ahit(parts, "highHoldLaunchMcapDump"), None);
    }
    // 79 mm_holder_recent4_weak
    {
        let w = araw(parts, "mmHolderRecent4Weak", "holderTrendRecent4RiseCount");
        let value = format!(
            "最近4块上涨步数{}",
            if has_non_null(&w) { format!(" {}/4", d(&w, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_holder_recent4_weak", mk_value(value), ahit(parts, "mmHolderRecent4Weak"), None);
    }
    // 80 mm_top2_bundle_hold_low
    {
        let v = anum(parts, "mmTop2BundleHoldLow", "top2BundleClusterHoldCircPct");
        let f = anum(parts, "mmTop2BundleHoldLow", "famousLifetimeBuyBnb");
        let value = format!(
            "前两大捆绑簇持仓占流通{}｜famous买入{}",
            v.map(|x| format!(" {}%", fixed_str(x, 1))).unwrap_or_else(|| " —".to_string()),
            f.map(|x| format!(" {} BNB", fixed_str(x, 2))).unwrap_or_else(|| " —".to_string()),
        );
        push_row(&mut rows, "mm_top2_bundle_hold_low", mk_value(value), ahit(parts, "mmTop2BundleHoldLow"), None);
    }
    // 81 mm_machine_net_buy_heavy
    {
        let m = araw(parts, "mmMachineNetBuyHeavy", "machineNetBuy180");
        let value = format!(
            "买前180s机器钱包净买入{}",
            if has_non_null(&m) { format!(" {}B", d(&m, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_machine_net_buy_heavy", mk_value(value), ahit(parts, "mmMachineNetBuyHeavy"), None);
    }
    // 82 mm_early_real_holders_thin
    {
        let h = araw(parts, "mmEarlyRealHoldersThin", "holdersExSybil");
        let value = format!(
            "剔sybil后真实持币钱包数{}",
            if has_non_null(&h) { format!(" {}", d(&h, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_early_real_holders_thin", mk_value(value), ahit(parts, "mmEarlyRealHoldersThin"), None);
    }
    // 83 high_hold_sell_tick_heavy
    {
        let s = araw(parts, "highHoldSellTickHeavy", "buyCountRatioPct");
        let value = format!(
            "买笔占比{}",
            if has_non_null(&s) { format!(" {}%", d(&s, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "high_hold_sell_tick_heavy", mk_value(value), ahit(parts, "highHoldSellTickHeavy"), None);
    }
    // 84 high_hold_act90_heavy
    {
        let a = araw(parts, "highHoldAct90Heavy", "actTotalBnb90s");
        let value = format!(
            "90s总成交额{}",
            if has_non_null(&a) { format!(" {}B", d(&a, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "high_hold_act90_heavy", mk_value(value), ahit(parts, "highHoldAct90Heavy"), None);
    }
    // 85 mm_reg_blk_net_buy_weak
    {
        let b = araw(parts, "mmRegBlkNetBuyWeak", "blkNetBuyRatioPct");
        let value = format!(
            "块窗净买占比{}",
            if has_non_null(&b) { format!(" {}%", d(&b, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_reg_blk_net_buy_weak", mk_value(value), ahit(parts, "mmRegBlkNetBuyWeak"), None);
    }
    // 86 mm_reg_act15s_overheated
    {
        let o = araw(parts, "mmRegAct15sOverheated", "actTotalBnb15s");
        let value = format!(
            "15s总成交额{}",
            if has_non_null(&o) { format!(" {}B", d(&o, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_reg_act15s_overheated", mk_value(value), ahit(parts, "mmRegAct15sOverheated"), None);
    }
    // 87 mm_reg_post_gap_buy_thin
    {
        let v = araw(parts, "mmRegPostGapBuyThin", "legPostGapBuyBnb");
        let g = araw(parts, "mmRegPostGapBuyThin", "legMaxGapSec");
        let value = if has_non_null(&v) && has_non_null(&g) {
            format!("空档后买入 {}B（空档 {}s）", d(&v, ""), d(&g, ""))
        } else {
            " —".to_string()
        };
        push_row(&mut rows, "mm_reg_post_gap_buy_thin", mk_value(value), ahit(parts, "mmRegPostGapBuyThin"), None);
    }
    // 88 mm_early_wave_crowd
    {
        let w = araw(parts, "mmEarlyWaveCrowd", "launchFirstWaveWallets");
        let value = format!(
            "首波钱包数{}",
            if has_non_null(&w) { format!(" {}", d(&w, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_early_wave_crowd", mk_value(value), ahit(parts, "mmEarlyWaveCrowd"), None);
    }
    // 89 mm_early_first_block_pump
    {
        let f = araw(parts, "mmEarlyFirstBlockPump", "firstBlockRiseFromLaunchPct");
        let value = format!(
            "首块较发行价{}",
            if has_non_null(&f) { format!(" {}%", d(&f, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_early_first_block_pump", mk_value(value), ahit(parts, "mmEarlyFirstBlockPump"), None);
    }
    // 90 mm_early_weak_momentum
    {
        let m = araw(parts, "mmEarlyWeakMomentum", "earlyReturn");
        let value = format!(
            "现价较首笔{}",
            if has_non_null(&m) { format!(" {}%", d(&m, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_early_weak_momentum", mk_value(value), ahit(parts, "mmEarlyWeakMomentum"), None);
    }
    // 91 mm_early_never_dipped_floor
    {
        let n = araw(parts, "mmEarlyNeverDippedFloor", "launchMinVsFloorPct");
        let value = format!(
            "历史最低较地板{}",
            if has_non_null(&n) { format!(" {}%", d(&n, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_early_never_dipped_floor", mk_value(value), ahit(parts, "mmEarlyNeverDippedFloor"), None);
    }
    // 92 mm_early_low_block_net_buy
    {
        let l = araw(parts, "mmEarlyLowBlockNetBuy", "blkNetBuyRatioPct");
        let value = format!(
            "块窗净买占比{}",
            if has_non_null(&l) { format!(" {}%", d(&l, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_early_low_block_net_buy", mk_value(value), ahit(parts, "mmEarlyLowBlockNetBuy"), None);
    }
    // 93 mm_early_holders_crowded
    {
        let h = araw(parts, "mmEarlyHoldersCrowded", "holdersExDust");
        let value = format!(
            "非尘持币钱包{}",
            if has_non_null(&h) { format!(" {}", d(&h, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_early_holders_crowded", mk_value(value), ahit(parts, "mmEarlyHoldersCrowded"), None);
    }
    // 94 high_hold_anchor_whale_buy
    {
        let a = araw(parts, "highHoldAnchorWhaleBuy", "anchor15sMaxBuyBnb");
        let value = format!(
            "买前15s最大单笔买入{}",
            if has_non_null(&a) { format!(" {}B", d(&a, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "high_hold_anchor_whale_buy", mk_value(value), ahit(parts, "highHoldAnchorWhaleBuy"), None);
    }
    // 95 mm_late_weak_rebound_pit
    {
        let w = araw(parts, "mmLateWeakReboundPit", "reboundFromLow5sPct");
        let value = format!(
            "5秒自低点反弹{}",
            if has_non_null(&w) { format!(" {}%", d(&w, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_late_weak_rebound_pit", mk_value(value), ahit(parts, "mmLateWeakReboundPit"), None);
    }
    // 96 high_hold_net_buy_negative
    {
        let nb = araw(parts, "highHoldNetBuyNegative", "tradesNetBuyRatioLongWin");
        let value = format!(
            "主趋势净买比{}",
            if has_non_null(&nb) { format!(" {}%", d(&nb, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "high_hold_net_buy_negative", mk_value(value), ahit(parts, "highHoldNetBuyNegative"), None);
    }
    // 97 mm_early_post_peak_liq_high
    {
        let p = araw(parts, "mmEarlyPostPeakLiqHigh", "postPeakLiqPct");
        let value = format!(
            "峰后流动性比{}",
            if has_non_null(&p) { format!(" {}%", d(&p, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_early_post_peak_liq_high", mk_value(value), ahit(parts, "mmEarlyPostPeakLiqHigh"), None);
    }
    // 98 mm_early_micro_bundle_single
    {
        let m = araw(parts, "mmEarlyMicroBundleSingle", "microBundleBlockStreak");
        let value = format!(
            "小额捆绑块连续{}",
            if has_non_null(&m) { format!(" {}", d(&m, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_early_micro_bundle_single", mk_value(value), ahit(parts, "mmEarlyMicroBundleSingle"), None);
    }
    // 99 mm_reg_effective_buyers_thin
    {
        let e = araw(parts, "mmRegEffectiveBuyersThin", "bundledEffBuyers300");
        let b = araw(parts, "mmRegEffectiveBuyersThin", "buyCount60s");
        let value = format!(
            "300s有效独立买家{} / 60s买入笔{}",
            if has_non_null(&e) { format!(" {}", d(&e, "")) } else { " —".to_string() },
            if has_non_null(&b) { format!(" {}", d(&b, "")) } else { " —".to_string() },
        );
        push_row(&mut rows, "mm_reg_effective_buyers_thin", mk_value(value), ahit(parts, "mmRegEffectiveBuyersThin"), None);
    }
    // 100 mm_early_block_liq_uniform
    {
        let b = araw(parts, "mmEarlyBlockLiqUniform", "blockLiquidityCv");
        let value = format!(
            "块成交额变异系数{}",
            if has_non_null(&b) { format!(" {}", d(&b, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_early_block_liq_uniform", mk_value(value), ahit(parts, "mmEarlyBlockLiqUniform"), None);
    }
    // 101 mm_early_first_block_share_high
    {
        let fs = araw(parts, "mmEarlyFirstBlockShareHigh", "firstBlockBuyAmountSharePct");
        let value = format!(
            "首块买入额占比{}",
            if has_non_null(&fs) { format!(" {}%", d(&fs, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_early_first_block_share_high", mk_value(value), ahit(parts, "mmEarlyFirstBlockShareHigh"), None);
    }
    // 102 high_hold_sybil_cluster_overhang
    {
        let sy = araw(parts, "highHoldSybilClusterOverhang", "sybilClusterHolderCircPct");
        let value = format!(
            "Sybil大簇持仓占流通{}",
            if has_non_null(&sy) { format!(" {}%", d(&sy, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "high_hold_sybil_cluster_overhang", mk_value(value), ahit(parts, "highHoldSybilClusterOverhang"), None);
    }
    // 103 high_hold_block_liquidity_heavy
    {
        let bh = araw(parts, "highHoldBlockLiquidityHeavy", "blockLiquidityMedBnb");
        let value = format!(
            "每块成交额中位{}",
            if has_non_null(&bh) { format!(" {}B", d(&bh, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "high_hold_block_liquidity_heavy", mk_value(value), ahit(parts, "highHoldBlockLiquidityHeavy"), None);
    }
    // 104 high_hold_burst_wave_sell_heavy
    {
        let bw = araw(parts, "highHoldBurstWaveSellHeavy", "burstWaveSellBnb");
        let value = format!(
            "断流重启波内累计卖出{}",
            if has_non_null(&bw) { format!(" {}B", d(&bw, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "high_hold_burst_wave_sell_heavy", mk_value(value), ahit(parts, "highHoldBurstWaveSellHeavy"), None);
    }
    // 105 mm_early_age_since_first_big_buy_recent
    {
        let ae = araw(parts, "mmEarlyAgeSinceFirstBigBuyRecent", "tokenAgeSecSinceFirstBigBuy05");
        let value = format!(
            "首大买入块距今{}",
            if has_non_null(&ae) { format!(" {}s", d(&ae, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_early_age_since_first_big_buy_recent", mk_value(value), ahit(parts, "mmEarlyAgeSinceFirstBigBuyRecent"), None);
    }
    // 106 mm_early_same_wallet_roundtrip
    {
        let share = araw(parts, "mmEarlySameWalletRoundtrip", "sellSharePct");
        let cross = araw(parts, "mmEarlySameWalletRoundtrip", "crossSellCount");
        let value = format!(
            "卖单原数卖回占比{}｜跨钱包配对卖单{}",
            if has_non_null(&share) { format!(" {}%", d(&share, "")) } else { " —".to_string() },
            if has_non_null(&cross) { format!(" {}", d(&cross, "")) } else { " —".to_string() },
        );
        push_row(&mut rows, "mm_early_same_wallet_roundtrip", mk_value(value), ahit(parts, "mmEarlySameWalletRoundtrip"), None);
    }
    // 107 mm_early_huge_block_buy
    {
        let mb = araw(parts, "mmEarlyHugeBlockBuy", "maxBlockBuyBnb");
        let med = araw(parts, "mmEarlyHugeBlockBuy", "blockLiquidityMedBnb");
        let cv = araw(parts, "mmEarlyHugeBlockBuy", "blockLiquidityCv");
        let exempt = matches!(afield(parts, "mmEarlyHugeBlockBuy", "exempt"), JsVal::Bool(true));
        let value = format!(
            "最大单块买额{}｜块成交额中位{}｜块成交额CV{}{}",
            if has_non_null(&mb) { format!(" {}B", d(&mb, "")) } else { " —".to_string() },
            if has_non_null(&med) { format!(" {}B", d(&med, "")) } else { " —".to_string() },
            if has_non_null(&cv) { format!(" {}", d(&cv, "")) } else { " —".to_string() },
            if exempt { "（形态豁免·整体大额块）" } else { "" }
        );
        push_row(&mut rows, "mm_early_huge_block_buy", mk_value(value), ahit(parts, "mmEarlyHugeBlockBuy"), None);
    }
    // 108 mm_small_bundle_share_high
    {
        let sb = parts.prop("mmSmallBundleShareHigh");
        let share = afield(parts, "mmSmallBundleShareHigh", "sharePct");
        let single = afield(parts, "mmSmallBundleShareHigh", "maxSingleBuyBnb");
        let top1 = afield(parts, "mmSmallBundleShareHigh", "top1HolderCircPct");
        let exempt = matches!(afield(parts, "mmSmallBundleShareHigh", "exempt"), JsVal::Bool(true));
        let _ = sb;
        let value = format!(
            "小买入块参与钱包占比{}｜单笔最大买额{}｜top1持仓{}{}",
            if has_non_null(&share) { format!(" {}%", d(&share, "")) } else { " —".to_string() },
            if has_non_null(&single) { format!(" {}B", d(&single, "")) } else { " —".to_string() },
            if has_non_null(&top1) { format!(" {}%", d(&top1, "")) } else { " —".to_string() },
            if exempt { "｜大额参与豁免" } else { "" }
        );
        push_row(&mut rows, "mm_small_bundle_share_high", mk_value(value), ahit(parts, "mmSmallBundleShareHigh"), None);
    }
    // 109 mm_post_peak_small_buy_dominant
    {
        let pd = parts.prop("mmPostPeakSmallBuyDominant");
        let pl = afield(parts, "mmPostPeakSmallBuyDominant", "postPeakLiqPct");
        let sb = afield(parts, "mmPostPeakSmallBuyDominant", "smallBuyShareBnbPct");
        let sc = afield(parts, "mmPostPeakSmallBuyDominant", "smallBuyShareCntPct");
        let pb = afield(parts, "mmPostPeakSmallBuyDominant", "postPeakBuyBnb");
        let _ = pd;
        let value = format!(
            "峰后流动性比{}｜峰后买单小额金额占比{}｜小额笔数占比{}｜峰后买单额{}",
            if has_non_null(&pl) { format!(" {}%", d(&pl, "")) } else { " —".to_string() },
            if has_non_null(&sb) { format!(" {}%", d(&sb, "")) } else { " —".to_string() },
            if has_non_null(&sc) { format!(" {}%", d(&sc, "")) } else { " —".to_string() },
            if has_non_null(&pb) { format!(" {}B", d(&pb, "")) } else { " —".to_string() },
        );
        push_row(&mut rows, "mm_post_peak_small_buy_dominant", mk_value(value), ahit(parts, "mmPostPeakSmallBuyDominant"), None);
    }
    // 110 epr_gmgn_crowd_high (raw numeric value)
    {
        let num = tf_fin(parts, "gmgnUserPct");
        let hit = num.map(|v| v >= 75.0).unwrap_or(false);
        push_row(&mut rows, "epr_gmgn_crowd_high", nv(num), hit, None);
    }
    // 111 epr_launch_below_140
    {
        let num = tf_fin(parts, "currentVsLaunchPct");
        let hit = num.map(|v| v < 140.0).unwrap_or(false);
        push_row(&mut rows, "epr_launch_below_140", nv(num), hit, None);
    }
    // 112 epr_launch_above_240
    {
        let num = tf_fin(parts, "currentVsLaunchPct");
        let hit = num.map(|v| v > 240.0).unwrap_or(false);
        push_row(&mut rows, "epr_launch_above_240", nv(num), hit, None);
    }
    // 113 epr_lifetime_volume_high
    {
        let num = tf_fin(parts, "lifetimeTradeVolumeBnb");
        let hit = num.map(|v| v >= 30.0).unwrap_or(false);
        push_row(&mut rows, "epr_lifetime_volume_high", nv(num), hit, None);
    }
    // 114 epr_first_block_pump
    {
        let num = tf_fin(parts, "firstBlockRiseFromLaunchPct");
        let hit = num.map(|v| v >= 150.0).unwrap_or(false);
        push_row(&mut rows, "epr_first_block_pump", nv(num), hit, None);
    }
    // 115 mm_reg_launch_bundle_cluster_dom
    {
        let l = araw(parts, "mmRegLaunchBundleClusterDom", "launchBundleClusterSharePct");
        let value = format!(
            "出生窗首买簇占比{}",
            if has_non_null(&l) { format!(" {}%", d(&l, "")) } else { " —".to_string() }
        );
        push_row(&mut rows, "mm_reg_launch_bundle_cluster_dom", mk_value(value), ahit(parts, "mmRegLaunchBundleClusterDom"), None);
    }
    // 116 high_hold_launch_big_buy_thin
    {
        let num = tf_fin(parts, "launchBigBuyBnb");
        let hit = num.map(|v| v <= 1.01).unwrap_or(false);
        let value = format!(
            "开盘大户买入{}",
            match num {
                Some(v) => format!(" {} BNB", num_to_string(v)),
                None => " —".to_string(),
            }
        );
        push_row(&mut rows, "high_hold_launch_big_buy_thin", mk_value(value), hit, None);
    }
    // 117 high_hold_rise_concentration_low
    {
        let num = tf_fin(parts, "riseConcentrationEndPct");
        let hit = num.map(|v| v <= 50.1).unwrap_or(false);
        push_row(&mut rows, "high_hold_rise_concentration_low", nv(num), hit, None);
    }
    // 118 hmct_sybil_cluster_thin
    {
        let sy = araw(parts, "hmctSybilClusterThin", "sybilClusterHolderCircPct");
        let hes = araw(parts, "hmctSybilClusterThin", "holdersExSybil");
        let h = araw(parts, "hmctSybilClusterThin", "holders");
        let value = format!(
            "Sybil大簇持仓占流通{}｜持币{}｜剔簇{}",
            if has_non_null(&sy) { format!(" {}%", d(&sy, "")) } else { " —".to_string() },
            if has_non_null(&h) { format!(" {}", d(&h, "")) } else { " —".to_string() },
            if has_non_null(&hes) { format!(" {}", d(&hes, "")) } else { " —".to_string() },
        );
        push_row(&mut rows, "hmct_sybil_cluster_thin", mk_value(value), ahit(parts, "hmctSybilClusterThin"), None);
    }
    // 119 hmct_chg30_overextended
    {
        let num = tf_fin(parts, "chg30Pct");
        let hit = num.map(|v| v >= 211.5).unwrap_or(false);
        push_row(&mut rows, "hmct_chg30_overextended", nv(num), hit, None);
    }

    let gate_policy = parts.prop("gatePolicy");
    finalize_gate_rows(&rows, &gate_policy)
}

/// Convenience wrapper returning a `JsVal` array (fixture `buildFactorGates`).
pub fn build_factor_gates_val(parts: &JsVal) -> JsVal {
    JsVal::array(build_factor_gates(parts))
}
