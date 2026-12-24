//! Pure planning/summary helpers for `CheatCheckService` tick pull / shadow audit /
//! meta normalization / write-row digest (no I/O).

use richer_core::jsnum;
use richer_strategy::JsVal;

use crate::engine_contract::JsThrowError;
use crate::jsutil::{js_add, js_lt, js_lte, js_to_fixed_expr, prop};
use crate::jstime::{date_ms_of, to_iso_string};

pub const MAX_SAFE_INTEGER: f64 = 9007199254740991.0;

fn tpl(v: &JsVal) -> String {
    v.js_to_string()
}

fn nullish_coalesce(v: &JsVal, fallback: JsVal) -> JsVal {
    match v {
        JsVal::Null | JsVal::Undefined => fallback,
        other => other.clone(),
    }
}

/// `_watermarkOf(rowsAsc)`.
pub fn watermark_of(rows_asc: &JsVal) -> JsVal {
    let last = match rows_asc {
        JsVal::Array(items) => match items.last() {
            Some(v) if v.js_truthy() => v.clone(),
            _ => return JsVal::Null,
        },
        _ => return JsVal::Null,
    };
    let block = prop(&last, "block_number");
    if matches!(block, JsVal::Null | JsVal::Undefined) {
        return JsVal::Null;
    }
    let log_raw = prop(&last, "log_index");
    let log = nullish_coalesce(&log_raw, JsVal::Null);
    let log_key = nullish_coalesce(&log_raw, JsVal::Number(0.0));
    let key = format!("{}:{}", tpl(&block), tpl(&log_key));
    JsVal::object_pairs([
        ("block", block),
        ("log", log),
        ("key", JsVal::String(key)),
    ])
}

/// `_latestQuoteToken(rowsAsc)`.
pub fn latest_quote_token(rows_asc: &JsVal) -> JsVal {
    if let JsVal::Array(items) = rows_asc {
        for r in items.iter().rev() {
            let q = prop(r, "quote_token");
            if q.js_truthy() {
                return q;
            }
        }
    }
    JsVal::Null
}

/// `_shadowAudit` alignment filter: rows at or before mem watermark.
pub fn shadow_align(db_rows: &JsVal, wm: &JsVal) -> JsVal {
    let items: Vec<JsVal> = match db_rows {
        JsVal::Array(a) => a.as_ref().clone(),
        _ => Vec::new(),
    };
    let wm_block = prop(wm, "block");
    let wm_log = nullish_coalesce(&prop(wm, "log"), JsVal::Number(0.0));
    let mut out: Vec<JsVal> = Vec::new();
    for r in items {
        let b_raw = prop(&r, "block_number");
        let b = nullish_coalesce(&b_raw, JsVal::Number(MAX_SAFE_INTEGER));
        let keep = if !b.js_strict_eq(&wm_block) {
            js_lt(&b, &wm_block)
        } else {
            let log_v = nullish_coalesce(&prop(&r, "log_index"), JsVal::Number(0.0));
            js_lte(&log_v, &wm_log)
        };
        if keep {
            out.push(r);
        }
    }
    JsVal::array(out)
}

/// `digest(rows)` inside `_shadowAudit`.
pub fn shadow_digest(rows: &JsVal) -> String {
    let items: &[JsVal] = match rows {
        JsVal::Array(a) => a.as_slice(),
        _ => &[],
    };
    let parts: Vec<String> = items
        .iter()
        .map(|r| {
            let sender = nullish_coalesce(&prop(r, "sender_address"), JsVal::String("null".into()));
            let outlier = nullish_coalesce(&prop(r, "price_outlier"), JsVal::Bool(false));
            format!(
                "{}:{}:{}:{}:{}:{}:{}:{}",
                tpl(&prop(r, "block_number")),
                tpl(&prop(r, "log_index")),
                tpl(&prop(r, "trader_address")),
                tpl(&sender),
                tpl(&prop(r, "bnb_amount")),
                tpl(&prop(r, "trade_type")),
                tpl(&prop(r, "price_bnb")),
                tpl(&outlier)
            )
        })
        .collect();
    parts.join(";")
}

/// `_normalizeMeta(token, tokenMeta, pull, createMeta = null)`.
pub fn normalize_meta(
    token: &str,
    token_meta: &JsVal,
    pull: &JsVal,
    create_meta: &JsVal,
) -> Result<JsVal, JsThrowError> {
    let tm = if token_meta.js_truthy() {
        token_meta.clone()
    } else {
        JsVal::Undefined
    };
    let created_at = {
        let cms = prop(&tm, "createdAtMs");
        if cms.js_truthy() {
            let ms = date_ms_of(&cms);
            let iso = to_iso_string(ms)
                .map_err(|m| JsThrowError { name: "RangeError", message: m })?;
            JsVal::String(iso)
        } else {
            let c = prop(&tm, "createdAt");
            if c.js_truthy() { c } else { JsVal::Null }
        }
    };
    let creator_engine = prop(&tm, "creatorAddress");
    let creator = if creator_engine.js_truthy() {
        creator_engine
    } else if create_meta.js_truthy() {
        let c = prop(create_meta, "creator");
        if c.js_truthy() { c } else { JsVal::Null }
    } else {
        JsVal::Null
    };
    let create_tx = if create_meta.js_truthy() {
        let t = prop(create_meta, "txHash");
        if t.js_truthy() { t } else { JsVal::Null }
    } else {
        JsVal::Null
    };
    let quote = prop(pull, "quoteToken");
    Ok(JsVal::object_pairs([
        ("address", JsVal::String(token.to_string())),
        (
            "symbol",
            nullish_coalesce(&or_null(&prop(&tm, "symbol")), JsVal::Null),
        ),
        (
            "name",
            nullish_coalesce(&or_null(&prop(&tm, "name")), JsVal::Null),
        ),
        (
            "platform",
            nullish_coalesce(&or_null(&prop(&tm, "platform")), JsVal::Null),
        ),
        (
            "quoteToken",
            nullish_coalesce(&or_null(&quote), JsVal::Null),
        ),
        ("createdAt", created_at),
        (
            "totalSupply",
            nullish_coalesce(&prop(&tm, "totalSupply"), JsVal::Null),
        ),
        ("creatorAddress", creator),
        ("createTxHash", create_tx),
    ]))
}

fn or_null(v: &JsVal) -> JsVal {
    if v.js_truthy() { v.clone() } else { JsVal::Null }
}

/// One row of `snapshot_digest.activity` (29 keys in JS source order).
const ACTIVITY_KEYS: [&str; 26] = [
    "ticksPerMin",
    "avgTradeBnb",
    "maxGapSec",
    "idlePct",
    "spanSec",
    "tickCount",
    "buyMedianBnb",
    "throughputBnbPerMin",
    "maxDrawdownPct",
    "nearSegTickN",
    "nearSegTicksPerMin",
    "nearSegBuyMedianBnb",
    "nearSegBnbPerMin",
    "nearSegMaxGapSec",
    "nearSegBuyN",
    "nearSegSellN",
    "nearTail10TickN",
    "nearTail10BnbPerMin",
    "nearPre20BnbPerMin",
    "nearTail5TickN",
    "nearTail5BuyN",
    "nearTail5BuyBnb",
    "nearTail10SellWallets",
    "actWeightedThroughputBnbPerMin",
    "nearPre10GapSec",
    "nearPre10Wallets",
];

/// `_writeRow` digest object.
pub fn build_digest(
    pull: &JsVal,
    mapped: &JsVal,
    derived: &JsVal,
    strongbacker_like: bool,
) -> Result<JsVal, JsThrowError> {
    let rows: Vec<JsVal> = match prop(pull, "rows") {
        JsVal::Array(a) => a.as_ref().clone(),
        _ => Vec::new(),
    };
    // JS: `let buyBnb = 0; buyBnb += r.bnb_amount || 0; Number(buyBnb.toFixed(4))`.
    // `+=` uses JS `+` (string bnb_amount concatenates → `.toFixed` TypeError).
    let mut buy_bnb = JsVal::Number(0.0);
    let mut sell_bnb = JsVal::Number(0.0);
    for r in rows.iter() {
        let bnb_v = prop(r, "bnb_amount");
        let add = if bnb_v.js_truthy() {
            bnb_v
        } else {
            JsVal::Number(0.0)
        };
        if matches!(prop(r, "trade_type"), JsVal::String(s) if s == "buy") {
            buy_bnb = js_add(&buy_bnb, &add);
        } else {
            sell_bnb = js_add(&sell_bnb, &add);
        }
    }
    let buy_bnb_num = js_to_fixed_expr(&buy_bnb, 4, "buyBnb")?;
    let sell_bnb_num = js_to_fixed_expr(&sell_bnb, 4, "sellBnb")?;
    let mut act_entries: Vec<(String, JsVal)> = Vec::with_capacity(29);
    for k in ACTIVITY_KEYS.iter() {
        act_entries.push((
            (*k).to_string(),
            nullish_coalesce(&prop(derived, k), JsVal::Null),
        ));
    }
    act_entries.push((
        "level".to_string(),
        nullish_coalesce(&prop(derived, "activityLevel"), JsVal::Null),
    ));
    act_entries.push((
        "cv".to_string(),
        nullish_coalesce(&prop(derived, "activityCv"), JsVal::Null),
    ));
    act_entries.push((
        "uneven".to_string(),
        nullish_coalesce(&prop(derived, "activityUneven"), JsVal::Null),
    ));
    let quote = prop(pull, "quoteToken");
    let m = |k: &str| nullish_coalesce(&prop(mapped, k), JsVal::Null);
    Ok(JsVal::object_pairs([
        ("tickCount", prop(pull, "anchorTickCount")),
        ("capped", prop(pull, "capped")),
        ("watermark", prop(pull, "watermark")),
        ("quoteToken", if quote.js_truthy() { quote } else { JsVal::Null }),
        ("buyBnb", JsVal::Number(buy_bnb_num)),
        ("sellBnb", JsVal::Number(sell_bnb_num)),
        ("phenomena", m("phenomena")),
        ("extLevels", m("extLevels")),
        ("activityLevel", m("activityLevel")),
        ("bundledDominance", m("bundledDominance")),
        ("abnormalBehavior", JsVal::Null),
        ("anchors", m("anchors")),
        ("grade", m("grade")),
        ("gradeReasons", m("gradeReasons")),
        ("gradeVersion", m("gradeVersion")),
        ("anchorSellCount", m("anchorSellCount")),
        (
            "strongbackerLike",
            JsVal::Number(if strongbacker_like { 1.0 } else { 0.0 }),
        ),
        ("activity", JsVal::object_from(act_entries)),
    ]))
}

/// `_writeRow` cheat_detection row object.
pub fn build_row(
    token: &str,
    meta: &JsVal,
    pull: &JsVal,
    mapped: &JsVal,
    raw: &JsVal,
    context: &JsVal,
    digest: JsVal,
    version: JsVal,
    is_first: bool,
) -> JsVal {
    let platform = prop(meta, "platform");
    let verdict = nullish_coalesce(&prop(mapped, "verdict"), JsVal::str("observed"));
    let answers_raw = if raw.js_truthy() {
        let model = prop(raw, "model");
        let usage = prop(raw, "usage");
        JsVal::object_pairs([
            ("answers", prop(raw, "answers")),
            ("model", if model.js_truthy() { model } else { JsVal::Null }),
            ("usage", if usage.js_truthy() { usage } else { JsVal::Null }),
        ])
    } else {
        JsVal::Null
    };
    let jev_prompt = if raw.js_truthy() && is_first {
        prop(raw, "state")
    } else {
        JsVal::Null
    };
    let fail_reason = prop(mapped, "failReason");
    let source_exp = prop(context, "experimentId");
    JsVal::object_pairs([
        ("token_address", JsVal::String(token.to_string())),
        ("platform", if platform.js_truthy() { platform } else { JsVal::Null }),
        ("question_version", version),
        ("verdict", verdict),
        ("cheat_prob", JsVal::Null),
        ("pattern_type", JsVal::Null),
        ("answers_raw", answers_raw),
        ("jev_prompt", jev_prompt),
        ("snapshot_digest", digest),
        ("anchor_tick_count", prop(pull, "anchorTickCount")),
        (
            "fail_reason",
            if fail_reason.js_truthy() { fail_reason } else { JsVal::Null },
        ),
        (
            "source_experiment_id",
            if source_exp.js_truthy() { source_exp } else { JsVal::Null },
        ),
    ])
}

pub fn number_to_string(x: f64) -> String {
    jsnum::number_to_string(x)
}
