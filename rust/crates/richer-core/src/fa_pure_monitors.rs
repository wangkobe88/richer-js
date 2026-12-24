//! M1 FA pure monitors / algorithms (zero DB / zero network / zero clock).
//!
//! Sources (semantic baseline `093732b3`):
//! - `src/trading-engine/core/burst-cooldown-exit.js` (full)
//! - `src/market-analysis/buy-point-snapshot.js` `detectSwings` +
//!   `src/services/FourMemeFactorAggregator.js` `_detectSwingsOnArr` (shared
//!   zigzag core with BP / FA shape adapters)
//! - `src/market-analysis/mm-shape-monitor.js` (full)
//!
//! Spec: `docs/rust-migration/specs/richer-core/fa-pure-monitors.md`.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::RicherError;
use crate::fa_shared_constants::{
    MARKET_MAKER_BUY_TYPES, BURST_CREW_END_GRACE_MS, BURST_CREW_LOOKBACK_MS, BURST_CREW_WIN_MS,
};
use crate::jsnum;

pub use crate::fa_shared_constants::{
    BurstCooldownConfig, BURST_COOLDOWN_DEFAULTS, BURST_CREW_RING_MAX,
};

// ───────────────────────── JS value model / fixture codec ─────────────────────────

/// Minimal JS runtime value model for the fixture / quirk adapter layer.
/// `Missing` = absent property / omitted argument; `Undefined` = explicit JS
/// `undefined`; `Null` = JS `null`; `Set` preserves insertion order.
#[derive(Debug, Clone, PartialEq)]
pub enum JsValue {
    Missing,
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    Str(String),
    BigInt(String),
    Array(Vec<JsValue>),
    Object(Vec<(String, JsValue)>),
    Set(Vec<JsValue>),
    Map(Vec<(JsValue, JsValue)>),
    Throw { name: String, message: String },
}

fn decode_fixture_object_marker(m: &Map<String, Value>) -> Option<JsValue> {
    if m.len() != 1 {
        return None;
    }
    let (k, v) = m.iter().next()?;
    if !k.starts_with("$js") {
        return None;
    }
    Some(match k.as_str() {
        "$jsNumber" => {
            let s = v.as_str().unwrap_or("");
            let x = match s {
                "NaN" => f64::NAN,
                "Infinity" => f64::INFINITY,
                "-Infinity" => f64::NEG_INFINITY,
                "-0" => -0.0,
                other => jsnum::string_to_number(other),
            };
            JsValue::Number(x)
        }
        "$jsUndefined" => JsValue::Undefined,
        "$jsSet" => {
            let arr = v.as_array().map(|a| a.as_slice()).unwrap_or(&[]);
            JsValue::Set(arr.iter().map(decode_js_value).collect())
        }
        "$jsMap" => {
            let arr = v.as_array().map(|a| a.as_slice()).unwrap_or(&[]);
            JsValue::Map(
                arr.iter()
                    .filter_map(|pair| {
                        let p = pair.as_array()?;
                        if p.len() != 2 {
                            return None;
                        }
                        Some((decode_js_value(&p[0]), decode_js_value(&p[1])))
                    })
                    .collect(),
            )
        }
        "$jsBigInt" => JsValue::BigInt(v.as_str().unwrap_or("").to_string()),
        "$jsThrow" => JsValue::Throw {
            name: v
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("Error")
                .to_string(),
            message: v
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        },
        other => panic!("decode_js_value: unknown $js marker {other}"),
    })
}

/// Decode fixture `$js*` encodings into [`JsValue`].
pub fn decode_js_value(v: &Value) -> JsValue {
    match v {
        Value::Null => JsValue::Null,
        Value::Bool(b) => JsValue::Bool(*b),
        Value::Number(n) => JsValue::Number(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => JsValue::Str(s.clone()),
        Value::Array(a) => JsValue::Array(a.iter().map(decode_js_value).collect()),
        Value::Object(m) => {
            if let Some(marker) = decode_fixture_object_marker(m) {
                return marker;
            }
            JsValue::Object(
                m.iter()
                    .map(|(k, val)| (k.clone(), decode_js_value(val)))
                    .collect(),
            )
        }
    }
}

/// Encode [`JsValue`] back to fixture `$js*` encoding (output side).
pub fn encode_js_value(v: &JsValue) -> Value {
    match v {
        JsValue::Missing | JsValue::Undefined => {
            let mut m = Map::new();
            m.insert("$jsUndefined".to_string(), Value::Bool(true));
            Value::Object(m)
        }
        JsValue::Null => Value::Null,
        JsValue::Bool(b) => Value::Bool(*b),
        JsValue::Number(x) => jsnum::encode_number(*x),
        JsValue::Str(s) => Value::String(s.clone()),
        JsValue::BigInt(s) => {
            let mut m = Map::new();
            m.insert("$jsBigInt".to_string(), Value::String(s.clone()));
            Value::Object(m)
        }
        JsValue::Array(a) => Value::Array(a.iter().map(encode_js_value).collect()),
        JsValue::Object(entries) => {
            let mut m = Map::new();
            for (k, val) in entries {
                m.insert(k.clone(), encode_js_value(val));
            }
            Value::Object(m)
        }
        JsValue::Set(items) => {
            let mut m = Map::new();
            m.insert(
                "$jsSet".to_string(),
                Value::Array(items.iter().map(encode_js_value).collect()),
            );
            Value::Object(m)
        }
        JsValue::Map(items) => {
            let mut m = Map::new();
            let pairs = items
                .iter()
                .map(|(k, val)| Value::Array(vec![encode_js_value(k), encode_js_value(val)]))
                .collect();
            m.insert("$jsMap".to_string(), Value::Array(pairs));
            Value::Object(m)
        }
        JsValue::Throw { name, message } => {
            let mut inner = Map::new();
            inner.insert("name".to_string(), Value::String(name.clone()));
            inner.insert("message".to_string(), Value::String(message.clone()));
            let mut m = Map::new();
            m.insert("$jsThrow".to_string(), Value::Object(inner));
            Value::Object(m)
        }
    }
}

/// JS property read on the Value layer. Missing key on an object yields
/// `Missing`; non-object primitives / arrays yield `Undefined` (JS boxes
/// primitives; arrays/sets have no such named property).
pub fn js_get_prop(v: &JsValue, key: &str) -> JsValue {
    match v {
        JsValue::Object(entries) => entries
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, val)| val.clone())
            .unwrap_or(JsValue::Missing),
        _ => JsValue::Undefined,
    }
}

/// JS truthiness (`ToBoolean`).
pub fn js_is_truthy(v: &JsValue) -> bool {
    match v {
        JsValue::Missing | JsValue::Undefined | JsValue::Null => false,
        JsValue::Bool(b) => *b,
        JsValue::Number(x) => *x != 0.0 && !x.is_nan(),
        JsValue::Str(s) => !s.is_empty(),
        JsValue::BigInt(s) => {
            let t = s.trim_start_matches('-');
            t.chars().any(|c| c != '0')
        }
        JsValue::Array(_)
        | JsValue::Object(_)
        | JsValue::Set(_)
        | JsValue::Map(_)
        | JsValue::Throw { .. } => true,
    }
}

fn js_to_string(v: &JsValue) -> String {
    match v {
        JsValue::Missing | JsValue::Undefined => "undefined".to_string(),
        JsValue::Null => "null".to_string(),
        JsValue::Bool(b) => b.to_string(),
        JsValue::Number(x) => jsnum::number_to_string(*x),
        JsValue::Str(s) => s.clone(),
        JsValue::BigInt(s) => s.clone(),
        JsValue::Array(items) => items
            .iter()
            .map(|x| match x {
                JsValue::Null | JsValue::Undefined | JsValue::Missing => String::new(),
                other => js_to_string(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        JsValue::Object(_) => "[object Object]".to_string(),
        JsValue::Set(_) => "[object Set]".to_string(),
        JsValue::Map(_) => "[object Map]".to_string(),
        JsValue::Throw { name, message } => format!("{name}: {message}"),
    }
}

/// JS `ToNumber` on the Value layer.
pub fn js_to_number(v: &JsValue) -> f64 {
    match v {
        JsValue::Missing | JsValue::Undefined => f64::NAN,
        JsValue::Null => 0.0,
        JsValue::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        JsValue::Number(x) => *x,
        JsValue::Str(s) => jsnum::string_to_number(s),
        JsValue::BigInt(s) => jsnum::string_to_number(s),
        JsValue::Array(_) => jsnum::string_to_number(&js_to_string(v)),
        JsValue::Object(_)
        | JsValue::Set(_)
        | JsValue::Map(_)
        | JsValue::Throw { .. } => f64::NAN,
    }
}

fn js_is_nullish(v: &JsValue) -> bool {
    matches!(
        v,
        JsValue::Missing | JsValue::Undefined | JsValue::Null
    )
}

fn js_f64_or(x: f64, default: f64) -> f64 {
    if x == 0.0 || x.is_nan() {
        default
    } else {
        x
    }
}

/// JS `ToPrimitive` (default/number hint) for the Value layer's primitives.
/// Plain arrays join with `,`; plain objects/sets/maps stringify like JS
/// default `valueOf().toString()` (`[object Object]` etc.).
fn js_to_primitive(v: &JsValue) -> JsValue {
    match v {
        JsValue::Missing => JsValue::Undefined,
        JsValue::Array(_)
        | JsValue::Object(_)
        | JsValue::Set(_)
        | JsValue::Map(_)
        | JsValue::Throw { .. } => JsValue::Str(js_to_string(v)),
        other => other.clone(),
    }
}

fn utf16_less(a: &str, b: &str) -> bool {
    let mut ia = a.encode_utf16();
    let mut ib = b.encode_utf16();
    loop {
        match (ia.next(), ib.next()) {
            (Some(x), Some(y)) => {
                if x != y {
                    return x < y;
                }
            }
            (Some(_), None) => return false,
            (None, Some(_)) => return true,
            (None, None) => return false,
        }
    }
}

/// JS Abstract Relational Comparison (`a < b`).
/// Returns `None` when the comparison is undefined (e.g. either side NaN);
/// `Some(true/false)` otherwise. Both-string operands compare lexicographically
/// by UTF-16 code units; otherwise both sides go through ToNumber.
fn js_abstract_less(a: &JsValue, b: &JsValue) -> Option<bool> {
    let pa = js_to_primitive(a);
    let pb = js_to_primitive(b);
    if let (JsValue::Str(sa), JsValue::Str(sb)) = (&pa, &pb) {
        return Some(utf16_less(sa, sb));
    }
    let na = js_to_number(&pa);
    let nb = js_to_number(&pb);
    if na.is_nan() || nb.is_nan() {
        return None;
    }
    Some(na < nb)
}

/// JS `a < b` (undefined result -> false).
pub fn js_less_than_value(a: &JsValue, b: &JsValue) -> bool {
    js_abstract_less(a, b) == Some(true)
}

/// JS `a >= b` (`IsLessThan(a, b)` negated; undefined -> false).
pub fn js_greater_equal_value(a: &JsValue, b: &JsValue) -> bool {
    match js_abstract_less(a, b) {
        None => false,
        Some(lt) => !lt,
    }
}

// ───────────────────────── burst-cooldown-exit.js ─────────────────────────

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BurstCrewRow {
    pub ms: f64,
    pub side: String,
    pub w: Option<String>,
    pub bnb: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BurstCrew {
    /// Insertion order preserved (JS Set iteration order).
    pub crew_set: Vec<String>,
    pub win_start_ms: f64,
    pub win_end_ms: f64,
    pub crew_bnb: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BurstArm {
    pub t0_ms: f64,
    /// `None` = missing/null (both behave as empty set).
    pub own_wallets: Option<HashSet<String>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BurstCooldownView {
    #[serde(rename = "t0Ms")]
    pub t0_ms: f64,
    #[serde(rename = "crewSize")]
    pub crew_size: u64,
    #[serde(rename = "crewBnb")]
    pub crew_bnb: f64,
    #[serde(rename = "w1Bnb")]
    pub w1_bnb: f64,
    #[serde(rename = "w2Bnb")]
    pub w2_bnb: f64,
    #[serde(rename = "w2SoFarBnb")]
    pub w2_so_far_bnb: f64,
    #[serde(rename = "lastAbs1Ms")]
    pub last_abs1_ms: Option<f64>,
    #[serde(rename = "lastAbs2Ms")]
    pub last_abs2_ms: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BurstCdInfo {
    pub batch: String,
    #[serde(rename = "w1Bnb")]
    pub w1_bnb: f64,
    #[serde(rename = "w2Bnb")]
    pub w2_bnb: f64,
    #[serde(rename = "crewSize")]
    pub crew_size: u64,
    #[serde(rename = "elapsedSec")]
    pub elapsed_sec: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum BurstCooldownVerdict {
    Sell {
        batch: String,
        reason: String,
        info: BurstCdInfo,
    },
    Release {
        reason: String,
    },
}

/// Value-layer (`evaluateBurstCooldown` JS semantics) info card. Unlike the
/// typed [`BurstCdInfo`], each field retains the raw JS value read from the
/// view: absent properties stay `undefined`, non-finite numbers stay
/// `NaN/±Infinity/-0`, and strings/null/booleans are not coerced.
#[derive(Debug, Clone, PartialEq)]
pub struct BurstCdInfoValue {
    pub batch: String,
    pub w1_bnb: JsValue,
    pub w2_bnb: JsValue,
    pub crew_size: JsValue,
    pub elapsed_sec: JsValue,
}

impl BurstCdInfoValue {
    /// Fixture-protocol JSON (`$jsNumber`/`$jsUndefined` preserved).
    pub fn to_json_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("batch".to_string(), Value::String(self.batch.clone()));
        m.insert("w1Bnb".to_string(), encode_js_value(&self.w1_bnb));
        m.insert("w2Bnb".to_string(), encode_js_value(&self.w2_bnb));
        m.insert("crewSize".to_string(), encode_js_value(&self.crew_size));
        m.insert("elapsedSec".to_string(), encode_js_value(&self.elapsed_sec));
        Value::Object(m)
    }
}

impl Serialize for BurstCdInfoValue {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        self.to_json_value().serialize(serializer)
    }
}

/// Value-layer verdict preserving exact JS field values (including
/// `undefined`/NaN/Infinity/-0) for the fixture/quirk entry.
#[derive(Debug, Clone, PartialEq)]
pub enum BurstCooldownVerdictValue {
    Sell {
        batch: String,
        reason: String,
        info: BurstCdInfoValue,
    },
    Release {
        reason: String,
    },
}

impl BurstCooldownVerdictValue {
    /// Fixture-protocol JSON (key order `action,batch,reason,info` /
    /// `action,reason`; info keys `batch,w1Bnb,w2Bnb,crewSize,elapsedSec`).
    pub fn to_json_value(&self) -> Value {
        let mut m = Map::new();
        match self {
            BurstCooldownVerdictValue::Sell {
                batch,
                reason,
                info,
            } => {
                m.insert("action".to_string(), Value::String("sell".to_string()));
                m.insert("batch".to_string(), Value::String(batch.clone()));
                m.insert("reason".to_string(), Value::String(reason.clone()));
                m.insert("info".to_string(), info.to_json_value());
            }
            BurstCooldownVerdictValue::Release { reason } => {
                m.insert("action".to_string(), Value::String("release".to_string()));
                m.insert("reason".to_string(), Value::String(reason.clone()));
            }
        }
        Value::Object(m)
    }
}

impl Serialize for BurstCooldownVerdictValue {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        self.to_json_value().serialize(serializer)
    }
}

fn bnb_or_zero_opt(v: Option<f64>) -> f64 {
    match v {
        None => 0.0,
        Some(x) => {
            if x == 0.0 || x.is_nan() {
                0.0
            } else {
                x
            }
        }
    }
}

fn bnb_or_zero_js(v: &JsValue) -> f64 {
    if js_is_truthy(v) {
        js_to_number(v)
    } else {
        0.0
    }
}

fn round4(x: f64) -> f64 {
    jsnum::to_fixed_to_f64(
        x,
        Some(&jsnum::JsValue::Number(4.0)),
    )
    .expect("toFixed(4) digits always in range")
}

fn js_or_zero(x: f64) -> f64 {
    if x == 0.0 || x.is_nan() {
        0.0
    } else {
        x
    }
}

fn round_elapsed_sec(elapsed: f64) -> i64 {
    let r = jsnum::round(elapsed / 1000.0);
    if r.is_nan() {
        0
    } else if r >= i64::MAX as f64 {
        i64::MAX
    } else if r <= i64::MIN as f64 {
        i64::MIN
    } else {
        r as i64
    }
}

/// Typed production entry: `locateBurstCrew(ring, t0Ms)`.
pub fn locate_burst_crew(ring: Option<&[BurstCrewRow]>, t0_ms: f64) -> Option<BurstCrew> {
    let ring = ring?;
    if ring.is_empty() {
        return None;
    }
    let lo = t0_ms - BURST_CREW_LOOKBACK_MS;
    let hi = t0_ms + BURST_CREW_END_GRACE_MS;
    let rows: Vec<&BurstCrewRow> = ring
        .iter()
        .filter(|t| t.ms >= lo && t.ms <= hi)
        .collect();
    if rows.is_empty() {
        return None;
    }
    struct Best {
        n: usize,
        i: usize,
        end_idx: usize,
        buy_bnb: f64,
        end_ms: f64,
    }
    let wallet_truthy = |w: &Option<String>| matches!(w, Some(s) if !s.is_empty());
    let mut best: Option<Best> = None;
    for i in 0..rows.len() {
        let mut j = i;
        while j < rows.len() && rows[j].ms - rows[i].ms <= BURST_CREW_WIN_MS {
            j += 1;
        }
        let n = j - i;
        if n == 0 {
            continue;
        }
        let mut buy_bnb = 0.0;
        for k in i..j {
            if rows[k].side == "buy" && wallet_truthy(&rows[k].w) {
                buy_bnb += bnb_or_zero_opt(rows[k].bnb);
            }
        }
        let end_ms = rows[j - 1].ms;
        let better = match &best {
            None => true,
            Some(b) => {
                n > b.n
                    || (n == b.n
                        && (buy_bnb > b.buy_bnb
                            || (buy_bnb == b.buy_bnb && end_ms > b.end_ms)))
            }
        };
        if better {
            best = Some(Best {
                n,
                i,
                end_idx: j - 1,
                buy_bnb,
                end_ms,
            });
        }
    }
    let best = match best {
        Some(b) if b.n > 0 => b,
        _ => return None,
    };
    let _ = best.buy_bnb; // retained for tie-break diagnostic parity
    let _ = best.end_ms;
    let win_start_ms = rows[best.i].ms;
    let win_end_ms = rows[best.end_idx].ms;
    let mut crew_set = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut crew_bnb = 0.0;
    for t in &rows {
        if t.ms >= win_start_ms && t.ms <= win_end_ms && t.side == "buy" {
            if let Some(w) = &t.w {
                if !w.is_empty() {
                    if seen.insert(w.clone()) {
                        crew_set.push(w.clone());
                    }
                    crew_bnb += bnb_or_zero_opt(t.bnb);
                }
            }
        }
    }
    Some(BurstCrew {
        crew_set,
        win_start_ms,
        win_end_ms,
        crew_bnb,
    })
}

/// Typed production entry: `buildBurstCooldownView(ring, arm, cfg)`.
pub fn build_burst_cooldown_view(
    ring: Option<&[BurstCrewRow]>,
    arm: &BurstArm,
    cfg: &BurstCooldownConfig,
) -> BurstCooldownView {
    let c1 = js_f64_or(cfg.check1_sec, BURST_COOLDOWN_DEFAULTS.check1_sec) * 1000.0;
    let c2 = js_f64_or(cfg.check2_sec, BURST_COOLDOWN_DEFAULTS.check2_sec) * 1000.0;
    let crew = locate_burst_crew(ring, arm.t0_ms);
    let (crew_set, crew_bnb) = match &crew {
        Some(c) => (c.crew_set.clone(), c.crew_bnb),
        None => (Vec::new(), 0.0),
    };
    let crew_lookup: HashSet<&str> = crew_set.iter().map(|s| s.as_str()).collect();
    let empty_own: HashSet<String> = HashSet::new();
    let own = arm.own_wallets.as_ref().unwrap_or(&empty_own);
    let mut w1_bnb = 0.0;
    let mut w2_bnb = 0.0;
    let mut last_abs1_ms: Option<f64> = None;
    let mut last_abs2_ms: Option<f64> = None;
    let rows = ring.unwrap_or(&[]);
    for t in rows {
        if t.side != "buy" || t.ms < arm.t0_ms {
            continue;
        }
        let w = match &t.w {
            Some(s) if !s.is_empty() => s,
            _ => continue,
        };
        if crew_lookup.contains(w.as_str()) || own.contains(w) {
            continue;
        }
        if t.ms < arm.t0_ms + c1 {
            w1_bnb += bnb_or_zero_opt(t.bnb);
            if t.ms > last_abs1_ms.unwrap_or(0.0) {
                last_abs1_ms = Some(t.ms);
            }
        } else if t.ms < arm.t0_ms + c2 {
            w2_bnb += bnb_or_zero_opt(t.bnb);
            if t.ms > last_abs2_ms.unwrap_or(0.0) {
                last_abs2_ms = Some(t.ms);
            }
        }
    }
    let crew_bnb_r = round4(js_or_zero(crew_bnb));
    let w1_r = round4(w1_bnb);
    let w2_r = round4(w2_bnb);
    BurstCooldownView {
        t0_ms: arm.t0_ms,
        crew_size: crew_set.len() as u64,
        crew_bnb: crew_bnb_r,
        w1_bnb: w1_r,
        w2_bnb: w2_r,
        w2_so_far_bnb: w2_r,
        last_abs1_ms,
        last_abs2_ms,
    }
}

/// Typed production entry: `evaluateBurstCooldown(view, nowMs, cfg)`.
pub fn evaluate_burst_cooldown(
    view: Option<&BurstCooldownView>,
    now_ms: f64,
    cfg: &BurstCooldownConfig,
) -> Option<BurstCooldownVerdict> {
    let view = view?;
    let c1 = js_f64_or(cfg.check1_sec, BURST_COOLDOWN_DEFAULTS.check1_sec) * 1000.0;
    let c2 = js_f64_or(cfg.check2_sec, BURST_COOLDOWN_DEFAULTS.check2_sec) * 1000.0;
    let conf_sec =
        js_f64_or(cfg.check2_confirm_sec, BURST_COOLDOWN_DEFAULTS.check2_confirm_sec) * 1000.0;
    let x1 = cfg.check1_min_absorb_bnb;
    let x2 = cfg.check2_min_absorb_bnb;
    let elapsed = now_ms - view.t0_ms;
    if elapsed < c1 {
        return None;
    }
    if view.w1_bnb < x1 {
        return Some(BurstCooldownVerdict::Sell {
            batch: "w1".to_string(),
            reason: "burst 承接冷盘·批1(15s 承接不足)".to_string(),
            info: BurstCdInfo {
                batch: "w1".to_string(),
                w1_bnb: view.w1_bnb,
                w2_bnb: view.w2_bnb,
                crew_size: view.crew_size,
                elapsed_sec: round_elapsed_sec(elapsed),
            },
        });
    }
    if elapsed >= c2 {
        if view.w2_bnb < x2 {
            return Some(BurstCooldownVerdict::Sell {
                batch: "w2-final".to_string(),
                reason: "burst 承接冷盘·批2(30s 承接不足)".to_string(),
                info: BurstCdInfo {
                    batch: "w2-final".to_string(),
                    w1_bnb: view.w1_bnb,
                    w2_bnb: view.w2_bnb,
                    crew_size: view.crew_size,
                    elapsed_sec: round_elapsed_sec(elapsed),
                },
            });
        }
        return Some(BurstCooldownVerdict::Release {
            reason: "burst 承接在场(30s 存活解除)".to_string(),
        });
    }
    let last_ok = match view.last_abs2_ms {
        None => true,
        Some(last) => now_ms - last >= conf_sec,
    };
    if elapsed >= c1 + conf_sec && view.w2_so_far_bnb < x2 && last_ok {
        return Some(BurstCooldownVerdict::Sell {
            batch: "w2-fast".to_string(),
            reason: "burst 承接冷盘·批2(段内承接枯竭)".to_string(),
            info: BurstCdInfo {
                batch: "w2-fast".to_string(),
                w1_bnb: view.w1_bnb,
                w2_bnb: view.w2_so_far_bnb,
                crew_size: view.crew_size,
                elapsed_sec: round_elapsed_sec(elapsed),
            },
        });
    }
    None
}

// ── Value adapter layer (fixture / JS quirk entry; all fixture ops use this) ──

fn row_prop_js(t: &JsValue, key: &str) -> JsValue {
    js_get_prop(t, key)
}

fn row_ms_js(t: &JsValue) -> f64 {
    js_to_number(&row_prop_js(t, "ms"))
}

fn row_side_buy_js(t: &JsValue) -> bool {
    matches!(row_prop_js(t, "side"), JsValue::Str(s) if s == "buy")
}

fn row_wallet_js(t: &JsValue) -> Option<String> {
    match row_prop_js(t, "w") {
        JsValue::Str(s) if !s.is_empty() => Some(s),
        _ => None,
    }
}

fn row_bnb_js(t: &JsValue) -> f64 {
    bnb_or_zero_js(&row_prop_js(t, "bnb"))
}

/// Value-layer `locateBurstCrew`.
pub fn locate_burst_crew_value(ring: &JsValue, t0_ms: f64) -> Option<BurstCrew> {
    let all = match ring {
        JsValue::Array(a) if !a.is_empty() => a.as_slice(),
        _ => return None,
    };
    let lo = t0_ms - BURST_CREW_LOOKBACK_MS;
    let hi = t0_ms + BURST_CREW_END_GRACE_MS;
    let rows: Vec<&JsValue> = all
        .iter()
        .filter(|t| {
            let ms = row_ms_js(t);
            ms >= lo && ms <= hi
        })
        .collect();
    if rows.is_empty() {
        return None;
    }
    struct Best {
        n: usize,
        i: usize,
        end_idx: usize,
        buy_bnb: f64,
        end_ms: f64,
    }
    let mut best: Option<Best> = None;
    for i in 0..rows.len() {
        let mut j = i;
        while j < rows.len() && row_ms_js(rows[j]) - row_ms_js(rows[i]) <= BURST_CREW_WIN_MS {
            j += 1;
        }
        let n = j - i;
        if n == 0 {
            continue;
        }
        let mut buy_bnb = 0.0;
        for k in i..j {
            if row_side_buy_js(rows[k]) && row_wallet_js(rows[k]).is_some() {
                buy_bnb += row_bnb_js(rows[k]);
            }
        }
        let end_ms = row_ms_js(rows[j - 1]);
        let better = match &best {
            None => true,
            Some(b) => {
                n > b.n
                    || (n == b.n
                        && (buy_bnb > b.buy_bnb
                            || (buy_bnb == b.buy_bnb && end_ms > b.end_ms)))
            }
        };
        if better {
            best = Some(Best {
                n,
                i,
                end_idx: j - 1,
                buy_bnb,
                end_ms,
            });
        }
    }
    let best = match best {
        Some(b) if b.n > 0 => b,
        _ => return None,
    };
    let _ = best.buy_bnb;
    let _ = best.end_ms;
    let win_start_ms = row_ms_js(rows[best.i]);
    let win_end_ms = row_ms_js(rows[best.end_idx]);
    let mut crew_set = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut crew_bnb = 0.0;
    for t in &rows {
        let ms = row_ms_js(t);
        if ms >= win_start_ms && ms <= win_end_ms && row_side_buy_js(t) {
            if let Some(w) = row_wallet_js(t) {
                if seen.insert(w.clone()) {
                    crew_set.push(w);
                }
                crew_bnb += row_bnb_js(t);
            }
        }
    }
    Some(BurstCrew {
        crew_set,
        win_start_ms,
        win_end_ms,
        crew_bnb,
    })
}

fn cfg_prop_throw(cfg: &JsValue, key: &str) -> JsValue {
    match cfg {
        JsValue::Null => panic!("TypeError: Cannot read properties of null (reading '{key}')"),
        JsValue::Undefined | JsValue::Missing => {
            panic!("TypeError: Cannot read properties of undefined (reading '{key}')")
        }
        JsValue::Object(entries) => entries
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.clone())
            .unwrap_or(JsValue::Missing),
        _ => JsValue::Undefined,
    }
}

fn cfg_seconds_js(cfg: &JsValue, key: &str, default: f64) -> f64 {
    let v = cfg_prop_throw(cfg, key);
    let sec = if js_is_truthy(&v) {
        js_to_number(&v)
    } else {
        default
    };
    sec * 1000.0
}

/// Raw JS value for `cfg[key] != null ? cfg[key] : default` (only
/// `null`/`undefined`/missing fall back; 0/false/"" stay raw).
fn cfg_threshold_js_value(cfg: &JsValue, key: &str, default: f64) -> JsValue {
    let v = cfg_prop_throw(cfg, key);
    if js_is_nullish(&v) {
        JsValue::Number(default)
    } else {
        v
    }
}

/// Property read on the evaluate `view` argument, normalizing absent keys to
/// JS `undefined` (the actual value JS reads).
fn view_prop_value(view: &JsValue, key: &str) -> JsValue {
    match js_get_prop(view, key) {
        JsValue::Missing => JsValue::Undefined,
        v => v,
    }
}

fn arm_prop_throw(arm: &JsValue, key: &str) -> JsValue {
    match arm {
        JsValue::Null => panic!("TypeError: Cannot read properties of null (reading '{key}')"),
        JsValue::Undefined | JsValue::Missing => {
            panic!("TypeError: Cannot read properties of undefined (reading '{key}')")
        }
        JsValue::Object(entries) => entries
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.clone())
            .unwrap_or(JsValue::Missing),
        _ => JsValue::Undefined,
    }
}

/// Value-layer `buildBurstCooldownView`.
pub fn build_burst_cooldown_view_value(
    ring: &JsValue,
    arm: &JsValue,
    cfg: &JsValue,
) -> BurstCooldownView {
    let c1 = cfg_seconds_js(cfg, "check1Sec", BURST_COOLDOWN_DEFAULTS.check1_sec);
    let c2 = cfg_seconds_js(cfg, "check2Sec", BURST_COOLDOWN_DEFAULTS.check2_sec);
    let t0_v = arm_prop_throw(arm, "t0Ms");
    let t0_ms = js_to_number(&t0_v);
    let crew = locate_burst_crew_value(ring, t0_ms);
    let (crew_set, crew_bnb) = match crew {
        Some(c) => (c.crew_set, c.crew_bnb),
        None => (Vec::new(), 0.0),
    };
    let crew_lookup: HashSet<&str> = crew_set.iter().map(|s| s.as_str()).collect();
    let own_prop = js_get_prop(arm, "ownWallets");
    let own: HashSet<String> = match &own_prop {
        JsValue::Set(items) => items
            .iter()
            .filter_map(|x| match x {
                JsValue::Str(s) => Some(s.clone()),
                _ => None,
            })
            .collect(),
        _ if !js_is_truthy(&own_prop) => HashSet::new(),
        _ => panic!("TypeError: ownWallets.has is not a function"),
    };
    let rows: &[JsValue] = match ring {
        JsValue::Array(a) => a.as_slice(),
        _ if !js_is_truthy(ring) || matches!(ring, JsValue::Null) => &[],
        _ => panic!("TypeError: ring is not iterable"),
    };
    let mut w1_bnb = 0.0;
    let mut w2_bnb = 0.0;
    let mut last_abs1_ms: Option<f64> = None;
    let mut last_abs2_ms: Option<f64> = None;
    for t in rows {
        let ms = row_ms_js(t);
        if !row_side_buy_js(t) || ms < t0_ms {
            continue;
        }
        let w = match row_wallet_js(t) {
            Some(w) => w,
            None => continue,
        };
        if crew_lookup.contains(w.as_str()) || own.contains(&w) {
            continue;
        }
        if ms < t0_ms + c1 {
            w1_bnb += row_bnb_js(t);
            if ms > last_abs1_ms.unwrap_or(0.0) {
                last_abs1_ms = Some(ms);
            }
        } else if ms < t0_ms + c2 {
            w2_bnb += row_bnb_js(t);
            if ms > last_abs2_ms.unwrap_or(0.0) {
                last_abs2_ms = Some(ms);
            }
        }
    }
    let crew_bnb_r = round4(js_or_zero(crew_bnb));
    let w1_r = round4(w1_bnb);
    let w2_r = round4(w2_bnb);
    BurstCooldownView {
        t0_ms,
        crew_size: crew_set.len() as u64,
        crew_bnb: crew_bnb_r,
        w1_bnb: w1_r,
        w2_bnb: w2_r,
        w2_so_far_bnb: w2_r,
        last_abs1_ms,
        last_abs2_ms,
    }
}

/// Value-layer `evaluateBurstCooldown` (exact JS semantics for complete and
/// partial/NaN views: branch decisions use JS relational comparisons and the
/// returned info preserves raw JS values, including `undefined`, NaN/±Infinity
/// and `-0`).
pub fn evaluate_burst_cooldown_value(
    view: &JsValue,
    now_ms: f64,
    cfg: &JsValue,
) -> Option<BurstCooldownVerdictValue> {
    if !js_is_truthy(view) {
        return None;
    }
    let c1 = cfg_seconds_js(cfg, "check1Sec", BURST_COOLDOWN_DEFAULTS.check1_sec);
    let c2 = cfg_seconds_js(cfg, "check2Sec", BURST_COOLDOWN_DEFAULTS.check2_sec);
    let conf_sec = cfg_seconds_js(
        cfg,
        "check2ConfirmSec",
        BURST_COOLDOWN_DEFAULTS.check2_confirm_sec,
    );
    let x1 = cfg_threshold_js_value(
        cfg,
        "check1MinAbsorbBnb",
        BURST_COOLDOWN_DEFAULTS.check1_min_absorb_bnb,
    );
    let x2 = cfg_threshold_js_value(
        cfg,
        "check2MinAbsorbBnb",
        BURST_COOLDOWN_DEFAULTS.check2_min_absorb_bnb,
    );
    let elapsed = now_ms - js_to_number(&view_prop_value(view, "t0Ms"));
    if elapsed < c1 {
        return None;
    }
    let w1_raw = view_prop_value(view, "w1Bnb");
    let w2_raw = view_prop_value(view, "w2Bnb");
    let crew_raw = view_prop_value(view, "crewSize");
    let elapsed_sec = JsValue::Number(jsnum::round(elapsed / 1000.0));
    if js_less_than_value(&w1_raw, &x1) {
        return Some(BurstCooldownVerdictValue::Sell {
            batch: "w1".to_string(),
            reason: "burst 承接冷盘·批1(15s 承接不足)".to_string(),
            info: BurstCdInfoValue {
                batch: "w1".to_string(),
                w1_bnb: w1_raw,
                w2_bnb: w2_raw,
                crew_size: crew_raw,
                elapsed_sec,
            },
        });
    }
    if elapsed >= c2 {
        if js_less_than_value(&w2_raw, &x2) {
            return Some(BurstCooldownVerdictValue::Sell {
                batch: "w2-final".to_string(),
                reason: "burst 承接冷盘·批2(30s 承接不足)".to_string(),
                info: BurstCdInfoValue {
                    batch: "w2-final".to_string(),
                    w1_bnb: w1_raw,
                    w2_bnb: w2_raw,
                    crew_size: crew_raw,
                    elapsed_sec,
                },
            });
        }
        return Some(BurstCooldownVerdictValue::Release {
            reason: "burst 承接在场(30s 存活解除)".to_string(),
        });
    }
    let w2_sofar_raw = view_prop_value(view, "w2SoFarBnb");
    let last_abs2 = view_prop_value(view, "lastAbs2Ms");
    let last_ok = matches!(last_abs2, JsValue::Null)
        || now_ms - js_to_number(&last_abs2) >= conf_sec;
    if elapsed >= c1 + conf_sec && js_less_than_value(&w2_sofar_raw, &x2) && last_ok {
        return Some(BurstCooldownVerdictValue::Sell {
            batch: "w2-fast".to_string(),
            reason: "burst 承接冷盘·批2(段内承接枯竭)".to_string(),
            info: BurstCdInfoValue {
                batch: "w2-fast".to_string(),
                w1_bnb: w1_raw,
                w2_bnb: w2_sofar_raw,
                crew_size: crew_raw,
                elapsed_sec,
            },
        });
    }
    None
}

// ───────────────────────── zigzag swings (shared core + adapters) ─────────────────────────

/// Buy-point snapshot `BP_SWING_THRESHOLD_PCT` (BP `computeBuyPointDerived`).
pub const BP_SWING_THRESHOLD_PCT: f64 = 20.0;
/// FA `_trendSwingsOf` threshold.
pub const TREND_SWING_PCT: f64 = 5.0;
/// FA `_flexFall` default threshold (`factorParams.flexFallSwingPct ?? 8`).
pub const FLEX_FALL_SWING_PCT_DEFAULT: f64 = 8.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SwingKind {
    High,
    Low,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SwingPoint {
    pub dt: f64,
    pub price: f64,
    pub kind: SwingKind,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwingLeg {
    pub from_dt: f64,
    pub to_dt: f64,
    pub ampl_pct: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SwingCoreResult {
    pub points: Vec<SwingPoint>,
    pub legs: Vec<SwingLeg>,
    /// `None` only when input length < 2; otherwise `Some(0 | 1 | -1)`.
    pub last_dir: Option<i32>,
    /// Input index of the last element assigned to `ext` (unique source for
    /// re-binding the original BP object); `None` when length < 2.
    pub ext_index: Option<usize>,
    /// Convenience `(dt, price)` of `ext`; adapters must use `ext_index`.
    pub ext: Option<(f64, f64)>,
}

fn tofixed2(x: f64) -> f64 {
    jsnum::to_fixed_to_f64(
        x,
        Some(&jsnum::JsValue::Number(2.0)),
    )
    .expect("toFixed(2) digits always in range")
}

/// Zigzag swing core: one implementation for BP `detectSwings` and FA
/// `_detectSwingsOnArr`. `points` are `(dt, price)` pairs; no sorting, no
/// epsilon — exact JS f64 expression order.
pub fn detect_swings_core(points: &[(f64, f64)], thr_pct: f64) -> SwingCoreResult {
    if points.len() < 2 {
        return SwingCoreResult {
            points: Vec::new(),
            legs: Vec::new(),
            last_dir: None,
            ext_index: None,
            ext: None,
        };
    }
    let mut out_points: Vec<SwingPoint> = Vec::new();
    let mut dir: i32 = 0;
    let mut ext_idx: usize = 0;
    let mut ext = points[0];
    let mut run_max = points[0];
    let mut run_min = points[0];
    for i in 1..points.len() {
        let t = points[i];
        let p = t.1;
        if dir == 0 {
            if p >= run_max.1 {
                run_max = t;
                ext = t;
                ext_idx = i;
            } else if p <= run_min.1 {
                run_min = t;
                ext = t;
                ext_idx = i;
            } else {
                let from_max = (p / run_max.1 - 1.0) * 100.0;
                let from_min = (p / run_min.1 - 1.0) * 100.0;
                if from_max <= -thr_pct {
                    out_points.push(SwingPoint {
                        dt: run_max.0,
                        price: run_max.1,
                        kind: SwingKind::High,
                    });
                    dir = -1;
                    ext = t;
                    ext_idx = i;
                } else if from_min >= thr_pct {
                    out_points.push(SwingPoint {
                        dt: run_min.0,
                        price: run_min.1,
                        kind: SwingKind::Low,
                    });
                    dir = 1;
                    ext = t;
                    ext_idx = i;
                }
            }
        } else if dir == 1 {
            if p >= ext.1 {
                ext = t;
                ext_idx = i;
            } else if (p / ext.1 - 1.0) * 100.0 <= -thr_pct {
                out_points.push(SwingPoint {
                    dt: ext.0,
                    price: ext.1,
                    kind: SwingKind::High,
                });
                dir = -1;
                ext = t;
                ext_idx = i;
            }
        } else {
            if p <= ext.1 {
                ext = t;
                ext_idx = i;
            } else if (p / ext.1 - 1.0) * 100.0 >= thr_pct {
                out_points.push(SwingPoint {
                    dt: ext.0,
                    price: ext.1,
                    kind: SwingKind::Low,
                });
                dir = 1;
                ext = t;
                ext_idx = i;
            }
        }
    }
    let mut seq: Vec<(f64, f64)> = out_points.iter().map(|p| (p.dt, p.price)).collect();
    seq.push((ext.0, ext.1));
    let mut legs = Vec::new();
    for i in 1..seq.len() {
        let raw = (seq[i].1 / seq[i - 1].1 - 1.0) * 100.0;
        legs.push(SwingLeg {
            from_dt: seq[i - 1].0,
            to_dt: seq[i].0,
            ampl_pct: tofixed2(raw),
        });
    }
    SwingCoreResult {
        points: out_points,
        legs,
        last_dir: Some(dir),
        ext_index: Some(ext_idx),
        ext: Some((ext.0, ext.1)),
    }
}

fn empty_swings_json() -> Value {
    let mut m = Map::new();
    m.insert("points".to_string(), Value::Array(Vec::new()));
    m.insert("legs".to_string(), Value::Array(Vec::new()));
    m.insert("lastDir".to_string(), Value::Null);
    m.insert("ext".to_string(), Value::Null);
    Value::Object(m)
}

fn swing_kind_name(k: SwingKind) -> &'static str {
    match k {
        SwingKind::High => "high",
        SwingKind::Low => "low",
    }
}

fn swing_point_to_json(p: &SwingPoint) -> Value {
    let mut m = Map::new();
    m.insert("dt".to_string(), jsnum::encode_number(p.dt));
    m.insert("price".to_string(), jsnum::encode_number(p.price));
    m.insert(
        "kind".to_string(),
        Value::String(swing_kind_name(p.kind).to_string()),
    );
    Value::Object(m)
}

fn swing_leg_to_json(l: &SwingLeg) -> Value {
    let mut m = Map::new();
    m.insert("fromDt".to_string(), jsnum::encode_number(l.from_dt));
    m.insert("toDt".to_string(), jsnum::encode_number(l.to_dt));
    m.insert("amplPct".to_string(), jsnum::encode_number(l.ampl_pct));
    Value::Object(m)
}

fn swings_core_to_json(core: &SwingCoreResult, ext: Value) -> Value {
    let mut m = Map::new();
    m.insert(
        "points".to_string(),
        Value::Array(core.points.iter().map(swing_point_to_json).collect()),
    );
    m.insert(
        "legs".to_string(),
        Value::Array(core.legs.iter().map(swing_leg_to_json).collect()),
    );
    m.insert(
        "lastDir".to_string(),
        match core.last_dir {
            None => Value::Null,
            Some(d) => jsnum::encode_number(d as f64),
        },
    );
    m.insert("ext".to_string(), ext);
    Value::Object(m)
}

/// BP adapter (`buy-point-snapshot.js::detectSwings`) over JS values.
/// Preserves the original `rel[ext_index]` object (including extra fields).
/// `null`/`undefined` input throws the JS TypeError verbatim.
pub fn detect_swings_bp_value(rel: &JsValue, thr_pct: f64) -> Result<Value, RicherError> {
    let arr = match rel {
        JsValue::Array(a) => a,
        JsValue::Null => {
            return Err(RicherError::JsTypeError(
                "Cannot read properties of null (reading 'length')".to_string(),
            ))
        }
        JsValue::Undefined | JsValue::Missing => {
            return Err(RicherError::JsTypeError(
                "Cannot read properties of undefined (reading 'length')".to_string(),
            ))
        }
        _ => {
            return Err(RicherError::JsTypeError(
                "detectSwings: rel is not an array".to_string(),
            ))
        }
    };
    if arr.len() < 2 {
        return Ok(empty_swings_json());
    }
    let mut pts: Vec<(f64, f64)> = Vec::with_capacity(arr.len());
    for t in arr {
        let dt = js_to_number(&js_get_prop(t, "dt"));
        let price = js_to_number(&js_get_prop(t, "priceBnb"));
        pts.push((dt, price));
    }
    let core = detect_swings_core(&pts, thr_pct);
    let ext_val = match core.ext_index {
        Some(idx) => encode_js_value(&arr[idx]),
        None => Value::Null,
    };
    Ok(swings_core_to_json(&core, ext_val))
}

/// FA adapter (`FourMemeFactorAggregator.js::_detectSwingsOnArr`) over JS values.
/// `null`/`undefined`/falsy or <2 elements -> empty result; `ext` is normalized
/// to exactly `{dt: ts, priceBnb: price}` (extra fields dropped).
pub fn detect_swings_fa_value(arr: &JsValue, thr_pct: f64) -> Value {
    if !js_is_truthy(arr) {
        return empty_swings_json();
    }
    let items = match arr {
        JsValue::Array(a) => a,
        _ => return empty_swings_json(),
    };
    if items.len() < 2 {
        return empty_swings_json();
    }
    let mut pts: Vec<(f64, f64)> = Vec::with_capacity(items.len());
    for t in items {
        let ts = js_to_number(&js_get_prop(t, "ts"));
        let price = js_to_number(&js_get_prop(t, "price"));
        pts.push((ts, price));
    }
    let core = detect_swings_core(&pts, thr_pct);
    let ext_val = match core.ext_index {
        Some(idx) => {
            let orig = &items[idx];
            let dt = js_get_prop(orig, "ts");
            let price = js_get_prop(orig, "price");
            let mut m = Map::new();
            m.insert("dt".to_string(), encode_js_value(&dt));
            m.insert("priceBnb".to_string(), encode_js_value(&price));
            Value::Object(m)
        }
        None => Value::Null,
    };
    swings_core_to_json(&core, ext_val)
}

// ───────────────────────── mm-shape-monitor.js ─────────────────────────

pub const MM_SHAPE_LOOSE_LINES: [(&str, f64); 5] = [
    ("blockGapLe1Pct16", 60.0),
    ("tradesPerSecSinceLaunch", 1.0),
    ("actTotalBnb", 0.29),
    ("bundle2WalletBnbSharePct", 40.0),
    ("bundle2WalletBnbShareWinPct", 40.0),
];
pub const MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT: f64 = 70.0;
pub const MM_SHAPE_LOOSE_KEYS: [&str; 6] = [
    "blockGapLe1Pct16",
    "tradesPerSecSinceLaunch",
    "actTotalBnb",
    "bundle2WalletBnbSharePct",
    "bundle2WalletBnbShareWinPct",
    "currentVsLaunchPct",
];
pub const MM_SHAPE_BROKEN_MIN_SEC: f64 = 3.0;
pub const MM_SHAPE_EXEMPT_BUY_TYPES: [&str; 10] = [
    "market_maker_rhythm_pit",
    "market_maker_low_pit",
    "market_maker_regular_pit",
    "mm_early_confirm",
    "mm_early_sellpoint_block",
    "mm_early_sellpoint_famous",
    "mm_early_sellpoint_peakcap",
    "mm_early_sellpoint_effective_buy",
    "mm_early_absorption_rebound",
    "mm_early_sellpoint",
];
pub const MM_SHAPE_STRICT_LINES: [(&str, f64); 5] = [
    ("blockGapLe1Pct16", 75.0),
    ("tradesPerSecSinceLaunch", 1.25),
    ("actTotalBnb", 1.0),
    ("bundle2WalletBnbSharePct", 50.0),
    ("bundle2WalletBnbShareWinPct", 50.0),
];
pub const MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT: f64 = 75.0;
pub const MM_SHAPE_STRICT_KEYS: [&str; 6] = [
    "blockGapLe1Pct16",
    "tradesPerSecSinceLaunch",
    "actTotalBnb",
    "bundle2WalletBnbSharePct",
    "bundle2WalletBnbShareWinPct",
    "currentVsLaunchPct",
];

fn mm_shape_alive_value(
    factors: Option<&Value>,
    keys: &[&str; 6],
    lines: &[(&str, f64); 5],
    floor_pct: f64,
) -> Option<bool> {
    let factors = factors?;
    let fv = decode_js_value(factors);
    if !js_is_truthy(&fv) {
        return None;
    }
    // Evidence pass first (precedence): any non-finite-number key -> None.
    for k in keys {
        match js_get_prop(&fv, k) {
            JsValue::Number(x) if x.is_finite() => {}
            _ => return None,
        }
    }
    for (k, line) in lines {
        let x = js_to_number(&js_get_prop(&fv, k));
        if x < *line {
            return Some(false);
        }
    }
    let cur = js_to_number(&js_get_prop(&fv, "currentVsLaunchPct"));
    if cur < floor_pct {
        return Some(false);
    }
    Some(true)
}

/// `isMmShapeAliveLoose(factors) -> true | false | null`.
/// `None` = insufficient evidence (JS `null`).
pub fn is_mm_shape_alive_loose(factors: Option<&Value>) -> Option<bool> {
    mm_shape_alive_value(
        factors,
        &MM_SHAPE_LOOSE_KEYS,
        &MM_SHAPE_LOOSE_LINES,
        MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT,
    )
}

/// `isMmShapeAliveStrict(factors) -> true | false | null`.
pub fn is_mm_shape_alive_strict(factors: Option<&Value>) -> Option<bool> {
    mm_shape_alive_value(
        factors,
        &MM_SHAPE_STRICT_KEYS,
        &MM_SHAPE_STRICT_LINES,
        MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT,
    )
}

fn mm_shape_alive_map(
    factors: Option<&HashMap<String, f64>>,
    keys: &[&str; 6],
    lines: &[(&str, f64); 5],
    floor_pct: f64,
) -> Option<bool> {
    let f = factors?;
    for k in keys {
        match f.get(*k) {
            Some(x) if x.is_finite() => {}
            _ => return None,
        }
    }
    for (k, line) in lines {
        let x = match f.get(*k) {
            Some(x) => *x,
            None => return None,
        };
        if x < *line {
            return Some(false);
        }
    }
    let cur = match f.get("currentVsLaunchPct") {
        Some(x) => *x,
        None => return None,
    };
    if cur < floor_pct {
        return Some(false);
    }
    Some(true)
}

/// Typed map entry for `isMmShapeAliveLoose` (preserves evidence precedence).
pub fn is_mm_shape_alive_loose_map(
    factors: Option<&HashMap<String, f64>>,
) -> Option<bool> {
    mm_shape_alive_map(
        factors,
        &MM_SHAPE_LOOSE_KEYS,
        &MM_SHAPE_LOOSE_LINES,
        MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT,
    )
}

/// Typed map entry for `isMmShapeAliveStrict` (preserves evidence precedence).
pub fn is_mm_shape_alive_strict_map(
    factors: Option<&HashMap<String, f64>>,
) -> Option<bool> {
    mm_shape_alive_map(
        factors,
        &MM_SHAPE_STRICT_KEYS,
        &MM_SHAPE_STRICT_LINES,
        MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT,
    )
}

/// `MM_SHAPE_EXEMPT_BUY_TYPES.includes(pointTypeId)` (strict equality).
pub fn is_mm_shape_exempt_buy_type(point_type_id: Option<&str>) -> bool {
    match point_type_id {
        Some(id) => MM_SHAPE_EXEMPT_BUY_TYPES.contains(&id),
        None => false,
    }
}

/// Value adapter: only JS strings can match; no coercion.
pub fn is_mm_shape_exempt_buy_type_value(v: &Value) -> bool {
    match v {
        Value::String(s) => is_mm_shape_exempt_buy_type(Some(s.as_str())),
        _ => false,
    }
}

fn is_ascii_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// Hand-written JS-equivalent matcher for
/// `/boughtByPointType\s*==\s*'(?:<MARKET_MAKER_BUY_TYPES joined by |>|'/'`.
/// Uses the exact ECMAScript `\s` set (`jsnum::is_js_whitespace`, U+0085 not
/// included) and literal type ids (current 13 ids have no regex metacharacters).
pub fn mm_positive_type_condition_matches(text: &str) -> bool {
    let chars: Vec<char> = text.chars().collect();
    let needle: Vec<char> = "boughtByPointType".chars().collect();
    let n = chars.len();
    let mut start = 0usize;
    while start + needle.len() <= n {
        if chars[start..start + needle.len()] == needle[..] {
            let mut pos = start + needle.len();
            while pos < n && jsnum::is_js_whitespace(chars[pos]) {
                pos += 1;
            }
            if pos + 1 < n && chars[pos] == '=' && chars[pos + 1] == '=' {
                pos += 2;
                while pos < n && jsnum::is_js_whitespace(chars[pos]) {
                    pos += 1;
                }
                if pos < n && chars[pos] == '\'' {
                    pos += 1;
                    for t in MARKET_MAKER_BUY_TYPES {
                        let tc: Vec<char> = t.chars().collect();
                        if pos + tc.len() < n
                            && chars[pos..pos + tc.len()] == tc[..]
                            && chars[pos + tc.len()] == '\''
                        {
                            return true;
                        }
                    }
                }
            }
        }
        start += 1;
    }
    false
}

/// Hand-written JS-equivalent matcher for
/// `/\b(?:profitPercent|drawdownFromHighestSinceLastBuy)\s*<=?/`.
/// `\b` is the (non-`u`) ASCII word boundary `[A-Za-z0-9_]`; `\s` is the exact
/// ECMAScript set.
pub fn mm_loss_drawdown_condition_matches(text: &str) -> bool {
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let keys = ["profitPercent", "drawdownFromHighestSinceLastBuy"];
    for i in 0..n {
        // Key starts with an ASCII word char, so \b holds iff i == 0 or the
        // previous char is a non-word char.
        if i > 0 && is_ascii_word_char(chars[i - 1]) {
            continue;
        }
        for key in keys {
            let kc: Vec<char> = key.chars().collect();
            if i + kc.len() <= n && chars[i..i + kc.len()] == kc[..] {
                let mut pos = i + kc.len();
                while pos < n && jsnum::is_js_whitespace(chars[pos]) {
                    pos += 1;
                }
                if pos < n && chars[pos] == '<' {
                    return true;
                }
            }
        }
    }
    false
}

/// `isMmDownsideExitLeg(leg)`.
/// Text priority: `leg.condition` if it is a string (even empty — no fallback),
/// else `leg.conditionText` if it is a string; both non-string -> false.
pub fn is_mm_downside_exit_leg(leg: Option<&Value>) -> bool {
    let leg = match leg {
        Some(v) => v,
        None => return false,
    };
    let lv = decode_js_value(leg);
    if matches!(
        lv,
        JsValue::Null | JsValue::Undefined | JsValue::Missing
    ) {
        return false;
    }
    let cond = js_get_prop(&lv, "condition");
    let text = match cond {
        JsValue::Str(s) => Some(s),
        _ => match js_get_prop(&lv, "conditionText") {
            JsValue::Str(s) => Some(s),
            _ => None,
        },
    };
    let text = match text {
        Some(s) if !s.is_empty() => s,
        _ => return false,
    };
    mm_positive_type_condition_matches(&text) && mm_loss_drawdown_condition_matches(&text)
}
