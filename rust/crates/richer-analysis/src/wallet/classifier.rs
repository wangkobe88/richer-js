//! `wallet-scorer.js` zhuang-retail classifier + token-level aggregation.

use std::collections::HashSet;

use richer_strategy::JsVal;

use crate::jsutil::*;
use crate::wallet::constants::*;

fn prop_throw(v: &JsVal, key: &str) -> Result<JsVal, String> {
    match v {
        JsVal::Null => Err(format!("Cannot read properties of null (reading '{}')", key)),
        JsVal::Undefined => Err(format!(
            "Cannot read properties of undefined (reading '{}')",
            key
        )),
        _ => Ok(prop(v, key)),
    }
}

fn nullish_or_num0(v: JsVal) -> JsVal {
    if v.is_nullish() {
        JsVal::Number(0.0)
    } else {
        v
    }
}

/// `_bucketTotal(b)` — returns raw JS value (JS `+` chain can string-concatenate).
fn bucket_total(b: &JsVal) -> JsVal {
    if !b.js_truthy() {
        return JsVal::Number(1.0);
    }
    let total = prop(b, "total");
    if !total.is_nullish() {
        return if total.js_truthy() {
            total
        } else {
            JsVal::Number(1.0)
        };
    }
    let mut acc: Option<JsVal> = None;
    for k in ["dust", "tiny", "small", "medium", "big"] {
        let v = prop(b, k);
        let term = if v.js_truthy() { v } else { JsVal::Number(0.0) };
        acc = Some(match acc {
            None => term,
            Some(a) => js_add(&a, &term),
        });
    }
    let sum = acc.unwrap_or(JsVal::Number(0.0));
    if sum.js_truthy() {
        sum
    } else {
        JsVal::Number(1.0)
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ZhuangDims {
    pub low_tiny: bool,
    pub big_dom: bool,
    pub rush: bool,
}

pub fn zhuang_dims(p: &JsVal) -> Result<ZhuangDims, String> {
    prop_throw(p, "lowTinyRatio")?;
    let low_tiny_raw = nullish_or_num0(prop(p, "lowTinyRatio"));
    let buckets = prop(p, "buckets");
    let big_dom_ratio = if buckets.js_truthy() {
        let big = nullish_or_num0(prop(&buckets, "big"));
        to_num(&big) / to_num(&bucket_total(&buckets))
    } else {
        0.0
    };
    let early_raw = nullish_or_num0(prop(p, "earlyLargeBuyCount"));
    let buy_raw = nullish_or_num0(prop(p, "buyCount"));
    let early_ratio = to_num(&early_raw) / max2(to_num(&buy_raw), 1.0);
    Ok(ZhuangDims {
        low_tiny: js_gte(&low_tiny_raw, &JsVal::Number(0.5)),
        big_dom: big_dom_ratio > 0.3,
        rush: early_ratio >= ZR_EARLY_LARGE_BUY_RATIO_THR
            || js_gte(&early_raw, &JsVal::Number(ZR_EARLY_LARGE_BUY_COUNT_THR)),
    })
}

/// `_isSniperLike(p)`: tc >= 300, creator exempt.
pub fn is_sniper_like(p: &JsVal) -> Result<bool, String> {
    prop_throw(p, "tokenCount")?;
    let tc = nullish_coalesce(
        &prop(p, "tokenCount"),
        nullish_coalesce(&prop(p, "rawTotal"), JsVal::Number(0.0)),
    );
    let mut is_sniper = js_gte(&tc, &JsVal::Number(ZR_SNIPER_TOKENCOUNT_THR));
    if prop(p, "isCreator").js_truthy() {
        is_sniper = false;
    }
    Ok(is_sniper)
}

#[derive(Debug, Clone)]
pub struct ClassifyDetail {
    pub bucket: &'static str,
    pub low_tiny: bool,
    pub big_dom: bool,
    pub rush: bool,
    pub raw_total: JsVal,
    pub token_count: JsVal,
}

impl ClassifyDetail {
    pub fn to_jsval(&self) -> JsVal {
        JsVal::object_pairs([
            ("bucket", JsVal::str(self.bucket)),
            (
                "dims",
                JsVal::object_pairs([
                    ("lowTiny", JsVal::Bool(self.low_tiny)),
                    ("bigDom", JsVal::Bool(self.big_dom)),
                    ("rush", JsVal::Bool(self.rush)),
                ]),
            ),
            (
                "subtype",
                JsVal::object_pairs([
                    ("dust", JsVal::Bool(self.low_tiny)),
                    ("big", JsVal::Bool(self.big_dom || self.rush)),
                ]),
            ),
            ("rawTotal", self.raw_total.clone()),
            ("tokenCount", self.token_count.clone()),
        ])
    }
}

/// `classifyHolderDetail(p)`.
pub fn classify_holder_detail(
    p: &JsVal,
    bad_human: Option<&HashSet<String>>,
) -> Result<ClassifyDetail, String> {
    prop_throw(p, "tokenCount")?;
    let tc = nullish_coalesce(
        &prop(p, "tokenCount"),
        nullish_coalesce(&prop(p, "rawTotal"), JsVal::Number(0.0)),
    );
    let raw_total = nullish_coalesce(&prop(p, "rawTotal"), tc.clone());
    let dims = zhuang_dims(p)?;
    let is_zhuang = dims.low_tiny || dims.big_dom || dims.rush;
    let sniper = is_sniper_like(p)?;
    let mut bucket: &'static str;
    if js_lt(&raw_total, &JsVal::Number(3.0)) {
        bucket = "new_wallet";
    } else if is_zhuang && !sniper {
        bucket = "zhuang";
    } else if sniper || js_gt(&tc, &JsVal::Number(100.0)) {
        bucket = "retail";
    } else {
        bucket = "neutral";
    }
    let addr = prop(p, "address");
    if addr.js_truthy() {
        if let (Some(set), JsVal::String(s)) = (bad_human, &addr) {
            if set.contains(s) {
                bucket = if sniper { "retail" } else { "zhuang" };
            }
        }
    }
    Ok(ClassifyDetail {
        bucket,
        low_tiny: dims.low_tiny,
        big_dom: dims.big_dom,
        rush: dims.rush,
        raw_total,
        token_count: tc,
    })
}

/// `classifyHolder(p)`.
pub fn classify_holder(
    p: &JsVal,
    bad_human: Option<&HashSet<String>>,
) -> Result<&'static str, String> {
    Ok(classify_holder_detail(p, bad_human)?.bucket)
}

/// `zhuangSubtype(p)`.
pub fn zhuang_subtype(
    p: &JsVal,
    bad_human: Option<&HashSet<String>>,
) -> Result<JsVal, String> {
    let d = classify_holder_detail(p, bad_human)?;
    Ok(JsVal::object_pairs([
        ("dust", JsVal::Bool(d.low_tiny)),
        ("big", JsVal::Bool(d.big_dom || d.rush)),
    ]))
}

struct ScoreAcc {
    w_sum: f64,
    w: f64,
    cnt: f64,
}

impl Default for ScoreAcc {
    fn default() -> Self {
        Self {
            w_sum: 0.0,
            w: 0.0,
            cnt: 0.0,
        }
    }
}

fn bidx(bucket: &str) -> usize {
    match bucket {
        "retail" => 0,
        "new_wallet" => 1,
        "zhuang" => 2,
        _ => 3,
    }
}

/// JS `for (const h of (scoredHolders || []))` iterator semantics:
/// falsy → empty; Array/String/`$jsSet`/`$jsMap` iterate; other truthy values throw
/// `TypeError: (scoredHolders || []) is not iterable` (same message V8 uses).
pub fn iterable_holders(scored_holders: &JsVal) -> Result<Vec<JsVal>, String> {
    crate::wallet::js_iterable_items(
        scored_holders,
        true,
        "(scoredHolders || []) is not iterable",
    )
}

/// `computeZhuangRetail(scoredHolders)`.
pub fn compute_zhuang_retail(
    scored_holders: &JsVal,
    bad_human: Option<&HashSet<String>>,
) -> Result<JsVal, String> {
    let mut acc = [0.0f64; 4];
    let mut score_acc: [ScoreAcc; 4] = [
        ScoreAcc::default(),
        ScoreAcc::default(),
        ScoreAcc::default(),
        ScoreAcc::default(),
    ];
    let mut zhuang_dust = 0.0f64;
    let mut zhuang_big = 0.0f64;
    let mut holder_count = 0.0f64;
    let holders = iterable_holders(scored_holders)?;
    for h in holders.iter() {
        if h.is_nullish() {
            continue;
        }
        let fp_raw = prop(h, "floatPct");
        let fp_val = if fp_raw.js_truthy() {
            fp_raw
        } else {
            JsVal::Number(0.0)
        };
        let fp = to_num(&fp_val);
        if fp <= 0.0 {
            continue;
        }
        let score_val = prop(h, "score");
        if score_val.is_nullish() {
            continue;
        }
        holder_count += 1.0;
        let detail = classify_holder_detail(h, bad_human)?;
        let bi = bidx(detail.bucket);
        acc[bi] += fp;
        let sc = &mut score_acc[bi];
        sc.w_sum += to_num(&score_val) * fp;
        sc.w += fp;
        sc.cnt += 1.0;
        if detail.bucket == "zhuang" {
            if detail.low_tiny {
                zhuang_dust += fp;
            }
            if detail.big_dom || detail.rush {
                zhuang_big += fp;
            }
        }
    }
    let sum = acc.iter().sum::<f64>();
    let pct = |v: f64| -> JsVal {
        if sum > 0.0 {
            JsVal::Number(to_fixed_num(v / sum * 100.0, 2))
        } else {
            JsVal::Number(0.0)
        }
    };
    let wavg = |b: &ScoreAcc| -> JsVal {
        if b.w > 0.0 {
            JsVal::Number(to_fixed_num(b.w_sum / b.w, 3))
        } else {
            JsVal::Null
        }
    };
    let zhuang_score = wavg(&score_acc[2]);
    let retail_score = wavg(&score_acc[0]);
    let (min_zr, gap_zr) = match (&zhuang_score, &retail_score) {
        (JsVal::Number(z), JsVal::Number(r)) => (
            JsVal::Number(to_fixed_num(min2(*z, *r), 3)),
            JsVal::Number(to_fixed_num(z - r, 3)),
        ),
        _ => (JsVal::Null, JsVal::Null),
    };
    let ratio = to_fixed_num(acc[2] / max2(acc[0], 0.01), 2);
    let balance = to_fixed_num(
        1.0 - (acc[0] - acc[2]).abs() / (acc[0] + acc[2] + 0.01),
        3,
    );
    Ok(JsVal::object_pairs([
        ("retailPct", pct(acc[0])),
        ("newWalletPct", pct(acc[1])),
        ("zhuangPct", pct(acc[2])),
        ("neutralPct", pct(acc[3])),
        ("zhuangDustPct", pct(zhuang_dust)),
        ("zhuangBigPct", pct(zhuang_big)),
        ("ratio", JsVal::Number(ratio)),
        ("balance", JsVal::Number(balance)),
        ("holderCount", JsVal::Number(holder_count)),
        ("zhuangScore", zhuang_score),
        ("retailScore", retail_score),
        ("newWalletScore", wavg(&score_acc[1])),
        ("neutralScore", wavg(&score_acc[3])),
        ("minZR", min_zr),
        ("gapZR", gap_zr),
        ("zhuangScoredCount", JsVal::Number(score_acc[2].cnt)),
        ("retailScoredCount", JsVal::Number(score_acc[0].cnt)),
        ("newWalletScoredCount", JsVal::Number(score_acc[1].cnt)),
        ("neutralScoredCount", JsVal::Number(score_acc[3].cnt)),
    ]))
}

/// `computeZhuangRetailRatio(zr)`.
pub fn compute_zhuang_retail_ratio(zr: &JsVal) -> JsVal {
    if !zr.js_truthy() {
        return JsVal::Null;
    }
    let hc = nullish_coalesce(&prop(zr, "holderCount"), JsVal::Number(0.0));
    if js_lte(&hc, &JsVal::Number(0.0)) {
        return JsVal::Null;
    }
    let retail = nullish_coalesce(&prop(zr, "retailPct"), JsVal::Number(0.0));
    let zhuang = nullish_coalesce(&prop(zr, "zhuangPct"), JsVal::Number(0.0));
    let new_wallet = nullish_coalesce(&prop(zr, "newWalletPct"), JsVal::Number(0.0));
    let zhuang_new = js_add(&zhuang, &new_wallet);
    if js_gt(&retail, &JsVal::Number(0.0)) {
        JsVal::Number(to_num(&zhuang_new) / to_num(&retail))
    } else {
        JsVal::Number(f64::INFINITY)
    }
}
