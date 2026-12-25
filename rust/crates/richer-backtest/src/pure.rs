//! M2-T1 backtest pure functions (backtest-engine.md §1.1 / §6.3 / §8.1).
//!
//! Zero DB / zero network / zero wall clock. All JS semantics (truthiness,
//! nullish coalescing, insertion order, UTF-16 string limits) are mirrored.

use std::cmp::Ordering;
use std::str::FromStr;

use rust_decimal::prelude::ToPrimitive;
use rust_decimal::Decimal;

use crate::js_json::{self, JsonValue};
use crate::time_iso;
use crate::tick_cache::codec;

pub use crate::sha::sha1_hex;

/// `compareByChainOrder(a, b)`:
/// `(a.block_number - b.block_number) || (a.log_index - b.log_index) || (a.id - b.id)`.
pub fn compare_by_chain_order(a: &JsonValue, b: &JsonValue) -> f64 {
    let field = |row: &JsonValue, key: &str| -> f64 {
        row.get(key).map(|v| v.js_to_number()).unwrap_or(f64::NAN)
    };
    // JS: `(a.block_number - b.block_number) || (a.log_index - b.log_index) || (a.id - b.id)`.
    // `||` returns the first truthy term, otherwise the final operand itself
    // (so all-NaN / mixed-zero terms evaluate to the last term, possibly NaN).
    let mut last = f64::NAN;
    for key in ["block_number", "log_index", "id"] {
        let diff = field(a, key) - field(b, key);
        if diff != 0.0 && !diff.is_nan() {
            return diff;
        }
        last = diff;
    }
    last
}

/// JS default `Array.prototype.sort()` string comparison (UTF-16 code units).
pub fn js_string_cmp(a: &str, b: &str) -> Ordering {
    let mut ai = a.encode_utf16();
    let mut bi = b.encode_utf16();
    loop {
        match (ai.next(), bi.next()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) => {
                if x != y {
                    return x.cmp(&y);
                }
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FilterTokenMetaOutcome {
    pub before: usize,
    pub kept: usize,
    pub removed: usize,
    pub missing: Vec<String>,
}

/// `filterTokenMetaByAddresses(metaMap, addresses)` operating on an insertion
/// ordered `Vec<(key, value)>` (JS Map order preserved).
pub fn filter_token_meta_by_addresses(
    meta: &mut Vec<(String, JsonValue)>,
    addresses: Option<&[JsonValue]>,
) -> FilterTokenMetaOutcome {
    let before = meta.len();
    let mut want: Vec<String> = Vec::new();
    if let Some(addrs) = addresses {
        for a in addrs {
            if let JsonValue::String(s) = a {
                if !s.is_empty() {
                    let lower = s.to_lowercase();
                    if !want.contains(&lower) {
                        want.push(lower);
                    }
                }
            }
        }
    }
    // keyHit: Map<lowerKey, 原键>, insertion order of first occurrence.
    let mut key_hit: Vec<(String, String)> = Vec::new();
    for (key, _) in meta.iter() {
        let lower = key.to_lowercase();
        if let Some(slot) = key_hit.iter_mut().find(|(k, _)| *k == lower) {
            slot.1 = key.clone();
        } else {
            key_hit.push((lower, key.clone()));
        }
    }
    let mut missing: Vec<String> = Vec::new();
    for a in &want {
        if !key_hit.iter().any(|(k, _)| k == a) {
            missing.push(a.clone());
        }
    }
    missing.sort_by(|a, b| js_string_cmp(a, b));
    let mut removed = 0usize;
    for (lower, key) in key_hit.iter() {
        if !want.iter().any(|w| w == lower) {
            let before_len = meta.len();
            meta.retain(|(k, _)| k != key);
            removed += before_len - meta.len();
        }
    }
    FilterTokenMetaOutcome {
        before,
        kept: meta.len(),
        removed,
        missing,
    }
}

/// `filterTickRowsByTokenSet(rows, filter)` over JS row objects.
/// Empty / absent filter returns the input rows unchanged (value copy here).
pub fn filter_tick_rows_by_token_set(
    rows: Vec<JsonValue>,
    filter: Option<&[JsonValue]>,
) -> Vec<JsonValue> {
    let Some(filter) = filter else {
        return rows;
    };
    if filter.is_empty() {
        return rows;
    }
    let want: Vec<String> = filter
        .iter()
        .map(|a| a.js_to_string().to_lowercase())
        .collect();
    rows.into_iter()
        .filter(|r| {
            let token = match r.get("token_address") {
                Some(v) if v.truthy() => v.js_to_string(),
                _ => String::new(),
            };
            let lower = token.to_lowercase();
            want.iter().any(|w| *w == lower)
        })
        .collect()
}

/// `buildWindowCacheScopeKey(startMs, endMs)`.
pub fn build_window_cache_scope_key(start_ms: f64, end_ms: f64) -> Result<String, String> {
    time_iso::window_scope_key(start_ms, end_ms)
}

/// `buildCaseCacheScopeKey(collectionId)`.
pub fn build_case_cache_scope_key(collection_id: &str) -> String {
    codec::build_case_cache_scope_key(collection_id)
}

/// `tokenMetaFromCreatePayload(platform, payload, blockTime)` re-export.
pub fn token_meta_from_create_payload(
    row_platform: Option<&JsonValue>,
    payload: Option<&JsonValue>,
    block_time: Option<&JsonValue>,
) -> JsonValue {
    codec::token_meta_from_create_payload(row_platform, payload, block_time)
}

fn set_object_property(obj: &mut JsonValue, key: &str, value: JsonValue) {
    if let JsonValue::Object(entries) = obj {
        if let Some(slot) = entries.iter_mut().rev().find(|(k, _)| k == key) {
            slot.1 = value;
        } else {
            entries.push((key.to_string(), value));
        }
    }
}

/// `ensureTicksBlockTime(ticks)` (T266): fills `block_time` from `timestamp`
/// when `block_time` is falsy and `timestamp != null`.
pub fn ensure_ticks_block_time(ticks: &mut [JsonValue]) -> Result<usize, String> {
    let mut n = 0usize;
    for t in ticks.iter_mut() {
        if t.as_object().is_none() {
            return Err("ensureTicksBlockTime: tick row must be an object".to_string());
        }
        let block_time_truthy = t.get("block_time").map(|v| v.truthy()).unwrap_or(false);
        if block_time_truthy {
            continue;
        }
        let ts = match t.get("timestamp") {
            Some(v) if !v.is_nullish() => v.clone(),
            _ => continue, // `t.timestamp != null` is false for missing/null
        };
        let ms = time_iso::js_date_value_ms(Some(&ts));
        if !ms.is_finite() {
            return Err("Invalid time value".to_string());
        }
        let iso = time_iso::to_iso_string(ms)?;
        set_object_property(t, "block_time", JsonValue::String(iso));
        n += 1;
    }
    Ok(n)
}

#[derive(Debug, Clone, PartialEq)]
pub struct MemPullResult {
    pub rows: Vec<JsonValue>,
    pub anchor_tick_count: usize,
    pub capped: bool,
}

pub(crate) const PULL_LIMIT: usize = 3000;
pub(crate) const HEAD_LIMIT: usize = 300;

fn nullish_get<'a>(row: &'a JsonValue, key: &str) -> Option<&'a JsonValue> {
    match row.get(key) {
        Some(v) if !v.is_nullish() => Some(v),
        _ => None,
    }
}

pub(crate) fn tick_ts_for_anchor(row: &JsonValue) -> f64 {
    if let Some(vt) = nullish_get(row, "vt") {
        return vt.js_to_number();
    }
    if let Some(ts) = nullish_get(row, "timestamp") {
        return ts.js_to_number();
    }
    match nullish_get(row, "block_time") {
        Some(bt) if bt.truthy() => time_iso::js_date_value_ms(Some(bt)),
        _ => f64::INFINITY,
    }
}

pub(crate) fn template_field(row: &JsonValue, key: &str) -> String {
    match row.get(key) {
        Some(v) => v.js_to_string(),
        None => "undefined".to_string(),
    }
}

pub(crate) fn apply_block_time_patch(rows: &mut [JsonValue]) -> Result<(), String> {
    for r in rows.iter_mut() {
        if r.as_object().is_none() {
            continue;
        }
        let bt_truthy = r.get("block_time").map(|v| v.truthy()).unwrap_or(false);
        if bt_truthy {
            continue;
        }
        let ts = match r.get("timestamp") {
            Some(v) if !v.is_nullish() => v.clone(),
            _ => continue,
        };
        let ms = time_iso::js_date_value_ms(Some(&ts));
        if !ms.is_finite() {
            return Err("Invalid time value".to_string());
        }
        let iso = time_iso::to_iso_string(ms)?;
        set_object_property(r, "block_time", JsonValue::String(iso));
    }
    Ok(())
}

/// `memPullTicksFromIndex(index, tokenAddress, anchorMs)` (T148b/T148c/T148d).
/// `rows_by_token` is the per-token index in chain order (mutable: JS patches
/// `block_time` in place on the shared row objects); lookup lowercases the
/// token address exactly like JS (`String(tokenAddress || '').toLowerCase()`).
///
/// T148d: rows in `rows[..cut]` receive `block_time` rebuilt from `timestamp`
/// **in place**, so both the returned `asOf` rows and the capped `headOnly`
/// rows (`rows.slice(0, 300)`, same object references in JS) carry the ISO
/// `block_time`.
pub fn mem_pull_ticks_from_index(
    rows_by_token: Option<&mut [(String, Vec<JsonValue>)]>,
    token_address: Option<&JsonValue>,
    anchor_ms: Option<f64>,
) -> Result<MemPullResult, String> {
    let token = match token_address {
        Some(v) if v.truthy() => v.js_to_string().to_lowercase(),
        _ => String::new(),
    };
    let rows: &mut Vec<JsonValue> = match rows_by_token {
        Some(idx) => match idx.iter_mut().find(|(k, _)| *k == token) {
            Some((_, v)) => v,
            None => {
                return Ok(MemPullResult {
                    rows: Vec::new(),
                    anchor_tick_count: 0,
                    capped: false,
                })
            }
        },
        None => {
            return Ok(MemPullResult {
                rows: Vec::new(),
                anchor_tick_count: 0,
                capped: false,
            })
        }
    };
    if rows.is_empty() {
        return Ok(MemPullResult {
            rows: Vec::new(),
            anchor_tick_count: 0,
            capped: false,
        });
    }
    let mut cut = rows.len();
    if let Some(anchor) = anchor_ms {
        if anchor.is_finite() && anchor > 0.0 {
            let mut lo = 0usize;
            let mut hi = rows.len();
            while lo < hi {
                let mid = lo + (hi - lo) / 2;
                let ts = tick_ts_for_anchor(&rows[mid]);
                if ts <= anchor {
                    lo = mid + 1;
                } else {
                    hi = mid;
                }
            }
            cut = lo;
        }
    }
    // JS shallow-copies `asOf = rows.slice(0, cut)` but mutates the shared row
    // objects in place; patch the same prefix in the input index.
    apply_block_time_patch(&mut rows[..cut])?;
    let as_of: Vec<JsonValue> = rows[..cut].to_vec();
    if as_of.len() <= PULL_LIMIT {
        let count = as_of.len();
        return Ok(MemPullResult {
            rows: as_of,
            anchor_tick_count: count,
            capped: false,
        });
    }
    let tail_start = as_of.len() - PULL_LIMIT;
    let tail: Vec<JsonValue> = as_of[tail_start..].to_vec();
    // `headOnly = rows.slice(0, HEAD_LIMIT)` shares the already-patched row
    // objects (capped implies cut > PULL_LIMIT > HEAD_LIMIT).
    let head_only: &[JsonValue] = &rows[..rows.len().min(HEAD_LIMIT)];
    let mut seen: Vec<String> = Vec::with_capacity(tail.len());
    for r in &tail {
        seen.push(format!(
            "{}:{}",
            template_field(r, "block_number"),
            template_field(r, "log_index")
        ));
    }
    let mut out: Vec<JsonValue> = Vec::new();
    for r in head_only {
        let key = format!(
            "{}:{}",
            template_field(r, "block_number"),
            template_field(r, "log_index")
        );
        if !seen.iter().any(|s| *s == key) {
            out.push(r.clone());
        }
    }
    let tail_len = tail.len();
    out.extend(tail);
    Ok(MemPullResult {
        rows: out,
        anchor_tick_count: tail_len,
        capped: true,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopLossKind {
    Price,
    Time,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StopLossHit {
    pub kind: StopLossKind,
    pub profit_percent: f64,
    pub hold_duration: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StopLossConfig {
    pub price_pct: Option<f64>,
    pub time_sec: Option<f64>,
}

impl StopLossConfig {
    pub fn enabled(&self) -> bool {
        self.price_pct.is_some() || self.time_sec.is_some()
    }
}

/// BacktestEngine `_stopLossHit(factors)` (§8.1): price arm checked first.
pub fn stop_loss_hit(
    cfg: &StopLossConfig,
    profit_percent: Option<f64>,
    real_hold_duration: Option<f64>,
) -> Option<StopLossHit> {
    if !cfg.enabled() {
        return None;
    }
    let profit_finite = profit_percent.map(|p| p.is_finite()).unwrap_or(false);
    let profit = profit_percent.unwrap_or(f64::NAN);
    if let Some(price_pct) = cfg.price_pct {
        if profit_finite && profit <= price_pct {
            return Some(StopLossHit {
                kind: StopLossKind::Price,
                profit_percent: profit,
                hold_duration: None,
            });
        }
    }
    if let Some(time_sec) = cfg.time_sec {
        let hold_finite = real_hold_duration.map(|h| h.is_finite()).unwrap_or(false);
        let hold = real_hold_duration.unwrap_or(f64::NAN);
        if hold_finite && hold > time_sec && profit_finite && profit <= 0.0 {
            return Some(StopLossHit {
                kind: StopLossKind::Time,
                profit_percent: profit,
                hold_duration: Some(hold),
            });
        }
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BuyAmountParams {
    pub cards_enabled: bool,
    pub per_card_bnb: Option<f64>,
    pub trade_amount: f64,
    pub balance: f64,
    pub card_quota_ratio: f64,
}

fn decimal_from_f64(v: f64) -> Option<Decimal> {
    if !v.is_finite() {
        return None;
    }
    Decimal::from_str(&richer_core::jsnum::number_to_string(v)).ok()
}

fn decimal_mul_to_f64(a: f64, b: f64, c: Option<f64>) -> f64 {
    let (Some(da), Some(db)) = (decimal_from_f64(a), decimal_from_f64(b)) else {
        return f64::NAN;
    };
    let mut d = da * db;
    if let Some(ratio) = c {
        match decimal_from_f64(ratio) {
            Some(dr) => d *= dr,
            None => return f64::NAN,
        }
    }
    d.to_f64().unwrap_or(f64::NAN)
}

/// `_calculateBuyAmount(signal)` (§5.1.1). `signal_cards` is `None` when the
/// signal omits `cards` (`?? 1`); `card_quota_ratio` defaults to 1.
pub fn calculate_buy_amount(
    params: &BuyAmountParams,
    signal_cards: Option<f64>,
) -> f64 {
    if params.cards_enabled {
        let cards = signal_cards.unwrap_or(1.0);
        let per_card = params.per_card_bnb.unwrap_or(f64::NAN);
        let amt = if params.card_quota_ratio == 1.0 {
            decimal_mul_to_f64(per_card, cards, None)
        } else {
            decimal_mul_to_f64(per_card, cards, Some(params.card_quota_ratio))
        };
        if params.balance >= amt {
            amt
        } else {
            0.0
        }
    } else if params.card_quota_ratio != 1.0 {
        let amt = decimal_mul_to_f64(params.trade_amount, params.card_quota_ratio, None);
        if params.balance >= amt {
            amt
        } else {
            0.0
        }
    } else if params.balance < params.trade_amount {
        0.0
    } else {
        params.trade_amount
    }
}

/// `_isTpaGateActiveForLoad`: true iff pointType module enabled and some
/// effective-active point type has `policy.tpaCheck === 'active'`.
pub fn is_tpa_gate_active_for_load(
    modules_point_type_on: bool,
    active_by_id: Option<&[(String, bool)]>,
    registry: &[richer_strategy::strategy::PointTypeEntry],
) -> bool {
    if !modules_point_type_on {
        return false;
    }
    for t in registry {
        let on = match active_by_id.and_then(|m| m.iter().find(|(k, _)| *k == t.id)) {
            Some((_, v)) => *v,
            None => richer_strategy::strategy::point_type::point_type_active_default(t),
        };
        if !on {
            continue;
        }
        let tpa = t.policy.prop("tpaCheck");
        if matches!(tpa, richer_strategy::JsVal::String(s) if s == "active") {
            return true;
        }
    }
    false
}

/// Build a JSON value matching the JS `filterTokenMetaByAddresses` input shape.
pub fn json_value_from_serde(v: &serde_json::Value) -> JsonValue {
    js_json::parse_json(&v.to_string()).unwrap_or(JsonValue::Null)
}
