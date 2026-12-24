//! Pure normalization helpers mirroring `src/strategies/StrategyEngine.js` §1.5.

use serde::ser::SerializeMap;
use serde::{Serialize, Serializer};

use crate::numeric::{js_number_parse_str, js_number_to_string, js_trim};

use super::constants::{SELL_DEBOUNCE_KEYS, SELL_PASS_GATE_IDS, SELL_POINT_TYPE_IDS, SIGNAL_GATE_BP_LEVELS};
use super::value::{is_js_integer, number_to_fixture_json, JsVal};

// ── normalizeCards ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub enum Cards {
    All,
    Number(f64),
    Null,
}

impl Cards {
    pub fn is_null(&self) -> bool {
        matches!(self, Cards::Null)
    }

    pub fn to_js_val(&self) -> JsVal {
        match self {
            Cards::All => JsVal::String("all".to_string()),
            Cards::Number(n) => JsVal::Number(*n),
            Cards::Null => JsVal::Null,
        }
    }

    pub fn to_fixture_json(&self) -> serde_json::Value {
        match self {
            Cards::All => serde_json::Value::String("all".to_string()),
            Cards::Number(n) => number_to_fixture_json(*n),
            Cards::Null => serde_json::Value::Null,
        }
    }
}

impl Serialize for Cards {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.to_fixture_json().serialize(serializer)
    }
}

/// `normalizeCards(raw, action)`.
pub fn normalize_cards(raw: &JsVal, action: &str) -> Cards {
    match raw {
        JsVal::String(s) => {
            let lowered = js_trim(s).to_lowercase();
            if lowered == "all" && action == "sell" {
                return Cards::All;
            }
            let n = js_number_parse_str(&lowered);
            if is_js_integer(n) && n > 0.0 {
                Cards::Number(n)
            } else {
                Cards::Null
            }
        }
        JsVal::Number(n) => {
            if is_js_integer(*n) && *n > 0.0 {
                Cards::Number(*n)
            } else {
                Cards::Null
            }
        }
        _ => Cards::Null,
    }
}

// ── Shared limits ────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy)]
struct Limit {
    lo: f64,
    hi: f64,
    int_only: bool,
}

const LIMIT_MIN_TICKS: Limit = Limit { lo: 0.0, hi: 1000.0, int_only: true };
const LIMIT_DEBOUNCE_MS: Limit = Limit { lo: 0.0, hi: 600000.0, int_only: false };
const LIMIT_MAX_WAIT_MS: Limit = Limit { lo: 0.0, hi: 600000.0, int_only: false };

fn limit_for(key: &str) -> Option<Limit> {
    match key {
        "minTicks" => Some(LIMIT_MIN_TICKS),
        "debounceMs" => Some(LIMIT_DEBOUNCE_MS),
        "maxWaitMs" => Some(LIMIT_MAX_WAIT_MS),
        _ => None,
    }
}

fn limit_type_word(limit: Limit) -> &'static str {
    if limit.int_only { "整数" } else { "数值" }
}

fn value_in_limit(n: f64, limit: Limit) -> bool {
    n.is_finite()
        && n >= limit.lo
        && n <= limit.hi
        && (!limit.int_only || is_js_integer(n))
}

// ── Result wrapper ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct NormalizeResult<T> {
    pub normalized: Option<T>,
    pub error: Option<String>,
    /// JS normalization threw (e.g. ToPrimitive TypeError / prototype-key
    /// `lim is not iterable`); callers must propagate instead of returning a 400.
    pub thrown: Option<String>,
}

impl<T> NormalizeResult<T> {
    pub fn from_thrown(message: impl Into<String>) -> Self {
        let message = message.into();
        Self {
            normalized: None,
            error: Some(message.clone()),
            thrown: Some(message),
        }
    }
}

const LIM_NOT_ITERABLE: &str = "lim is not iterable";

/// Own/inherited Object.prototype property names (JS `LIMITS[k]` lookup hits
/// these for user keys like `toString`/`constructor`/`__proto__`).
const JS_OBJECT_PROTOTYPE_KEYS: [&str; 12] = [
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
    "__proto__",
    "constructor",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "toString",
    "valueOf",
];

fn is_js_prototype_key(key: &str) -> bool {
    JS_OBJECT_PROTOTYPE_KEYS.contains(&key)
}

impl<T: Serialize> Serialize for NormalizeResult<T> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(2))?;
        match &self.normalized {
            Some(v) => map.serialize_entry("normalized", v)?,
            None => map.serialize_entry("normalized", &serde_json::Value::Null)?,
        }
        match &self.error {
            Some(e) => map.serialize_entry("error", e)?,
            None => map.serialize_entry("error", &serde_json::Value::Null)?,
        }
        map.end()
    }
}

// ── SellDebounce section / byType ────────────────────────────────────────────

/// `{debounceMs, minTicks, maxWaitMs}` (fixed key order).
#[derive(Debug, Clone, PartialEq)]
pub struct SellDebounceParams {
    pub debounce_ms: f64,
    pub min_ticks: f64,
    pub max_wait_ms: f64,
}

impl SellDebounceParams {
    pub fn to_js_val(&self) -> JsVal {
        JsVal::object_pairs([
            ("debounceMs", JsVal::Number(self.debounce_ms)),
            ("minTicks", JsVal::Number(self.min_ticks)),
            ("maxWaitMs", JsVal::Number(self.max_wait_ms)),
        ])
    }

    pub fn to_fixture_json(&self) -> serde_json::Value {
        let mut map = serde_json::Map::new();
        map.insert("debounceMs".into(), number_to_fixture_json(self.debounce_ms));
        map.insert("minTicks".into(), number_to_fixture_json(self.min_ticks));
        map.insert("maxWaitMs".into(), number_to_fixture_json(self.max_wait_ms));
        serde_json::Value::Object(map)
    }
}

impl Serialize for SellDebounceParams {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.to_fixture_json().serialize(serializer)
    }
}

/// `{类型 id: {debounceMs, minTicks, maxWaitMs}}` — ordered entries.
#[derive(Debug, Clone, PartialEq)]
pub struct SellDebounceByType {
    pub entries: Vec<(String, SellDebounceParams)>,
}

impl SellDebounceByType {
    pub fn new() -> Self {
        Self { entries: Vec::new() }
    }

    pub fn get(&self, id: &str) -> Option<&SellDebounceParams> {
        self.entries.iter().find(|(k, _)| k == id).map(|(_, v)| v)
    }

    pub fn to_js_val(&self) -> JsVal {
        JsVal::object_from(
            self.entries
                .iter()
                .map(|(k, v)| (k.clone(), v.to_js_val()))
                .collect(),
        )
    }

    pub fn to_fixture_json(&self) -> serde_json::Value {
        let mut map = serde_json::Map::new();
        for (k, v) in &self.entries {
            map.insert(k.clone(), v.to_fixture_json());
        }
        serde_json::Value::Object(map)
    }
}

impl Default for SellDebounceByType {
    fn default() -> Self {
        Self::new()
    }
}

impl Serialize for SellDebounceByType {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.to_fixture_json().serialize(serializer)
    }
}

/// Section-level normalized debounce (values in original key encounter order + typed accessors).
#[derive(Debug, Clone, PartialEq)]
pub struct SellDebounceSection {
    pub debounce_ms: Option<f64>,
    pub min_ticks: Option<f64>,
    pub max_wait_ms: Option<f64>,
    pub by_type: Option<SellDebounceByType>,
    /// Keys written in JS insertion order (`debounceMs`/`minTicks`/`maxWaitMs`/`byType`).
    pub order: Vec<String>,
}

impl SellDebounceSection {
    pub fn field(&self, key: &str) -> Option<f64> {
        match key {
            "debounceMs" => self.debounce_ms,
            "minTicks" => self.min_ticks,
            "maxWaitMs" => self.max_wait_ms,
            _ => None,
        }
    }

    pub fn to_js_val(&self) -> JsVal {
        let mut out = Vec::new();
        for k in &self.order {
            match k.as_str() {
                "debounceMs" => {
                    if let Some(v) = self.debounce_ms {
                        out.push((k.clone(), JsVal::Number(v)));
                    }
                }
                "minTicks" => {
                    if let Some(v) = self.min_ticks {
                        out.push((k.clone(), JsVal::Number(v)));
                    }
                }
                "maxWaitMs" => {
                    if let Some(v) = self.max_wait_ms {
                        out.push((k.clone(), JsVal::Number(v)));
                    }
                }
                "byType" => {
                    if let Some(bt) = &self.by_type {
                        out.push((k.clone(), bt.to_js_val()));
                    }
                }
                _ => {}
            }
        }
        JsVal::object_from(out)
    }

    pub fn to_fixture_json(&self) -> serde_json::Value {
        let mut map = serde_json::Map::new();
        for k in &self.order {
            match k.as_str() {
                "debounceMs" => {
                    if let Some(v) = self.debounce_ms {
                        map.insert(k.clone(), number_to_fixture_json(v));
                    }
                }
                "minTicks" => {
                    if let Some(v) = self.min_ticks {
                        map.insert(k.clone(), number_to_fixture_json(v));
                    }
                }
                "maxWaitMs" => {
                    if let Some(v) = self.max_wait_ms {
                        map.insert(k.clone(), number_to_fixture_json(v));
                    }
                }
                "byType" => {
                    if let Some(bt) = &self.by_type {
                        map.insert(k.clone(), bt.to_fixture_json());
                    }
                }
                _ => {}
            }
        }
        serde_json::Value::Object(map)
    }
}

impl Serialize for SellDebounceSection {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.to_fixture_json().serialize(serializer)
    }
}

fn is_nullish(v: &JsVal) -> bool {
    v.is_nullish()
}

fn string_array<'a>(ids: &'a [&'a str]) -> Vec<String> {
    ids.iter().map(|s| (*s).to_string()).collect()
}

/// `normalizeSellDebounceByType(raw)` with baseline SPT8 ids.
pub fn normalize_sell_debounce_by_type(raw: &JsVal) -> NormalizeResult<SellDebounceByType> {
    let known: Vec<String> = string_array(SELL_POINT_TYPE_IDS);
    normalize_sell_debounce_by_type_with(raw, &known)
}

/// `normalizeSellDebounceByType(raw)` with injected sell-point-type ids.
pub fn normalize_sell_debounce_by_type_with(
    raw: &JsVal,
    known_ids: &[String],
) -> NormalizeResult<SellDebounceByType> {
    if is_nullish(raw) {
        return NormalizeResult {
            normalized: None,
            error: None,
            thrown: None,
        };
    }
    match raw {
        JsVal::Object(_) => {}
        _ => {
            return NormalizeResult {
                normalized: None,
                error: Some(format!(
                    "sellDebounce.byType 必须是对象 {{卖出点位类型 id: {{debounceMs,minTicks,maxWaitMs}}}}，实际 {}",
                    raw.js_json_stringify()
                )),
                thrown: None,
            };
        }
    }
    let mut entries: Vec<(String, SellDebounceParams)> = Vec::new();
    for id in raw.keys() {
        let entry = raw.prop(&id);
        if !known_ids.iter().any(|k| k == &id) {
            return NormalizeResult {
                normalized: None,
                error: Some(format!(
                    "sellDebounce.byType 未知卖出点位类型 \"{}\"（可用：{}）",
                    id,
                    known_ids.join("/")
                )),
                thrown: None,
            };
        }
        if !entry.js_truthy() || !entry.is_object_like() || entry.as_array().is_some() {
            return NormalizeResult {
                normalized: None,
                error: Some(format!(
                    "sellDebounce.byType.{} 必须是对象 {{debounceMs,minTicks,maxWaitMs}}，实际 {}",
                    id,
                    entry.js_json_stringify()
                )),
                thrown: None,
            };
        }
        let missing: Vec<&str> = SELL_DEBOUNCE_KEYS
            .iter()
            .filter(|k| entry.prop(k).is_nullish())
            .copied()
            .collect();
        if !missing.is_empty() {
            return NormalizeResult {
                normalized: None,
                error: Some(format!(
                    "sellDebounce.byType.{} 三键须齐全（覆盖条目是完整确认窗），缺：{}",
                    id,
                    missing.join("/")
                )),
                thrown: None,
            };
        }
        let debounce_raw = entry.prop("debounceMs");
        let debounce_num = match debounce_raw.js_to_number_checked() {
            Ok(n) => n,
            Err(e) => return NormalizeResult::from_thrown(e),
        };
        if !(debounce_num > 0.0) {
            let debounce_str = match debounce_raw.js_to_string_checked() {
                Ok(s) => s,
                Err(e) => return NormalizeResult::from_thrown(e),
            };
            return NormalizeResult {
                normalized: None,
                error: Some(format!(
                    "sellDebounce.byType.{}.debounceMs={}（确认窗冻结时间须 >0）",
                    id, debounce_str
                )),
                thrown: None,
            };
        }
        let mut o: Vec<(String, JsVal)> = Vec::new();
        let mut params = SellDebounceParams {
            debounce_ms: 0.0,
            min_ticks: 0.0,
            max_wait_ms: 0.0,
        };
        for k in entry.keys() {
            let lim = match limit_for(&k) {
                Some(l) => l,
                None => {
                    if is_js_prototype_key(&k) {
                        let val = entry.prop(&k);
                        if let Err(e) = val.js_to_number_checked() {
                            return NormalizeResult::from_thrown(e);
                        }
                        return NormalizeResult::from_thrown(LIM_NOT_ITERABLE);
                    }
                    return NormalizeResult {
                        normalized: None,
                        error: Some(format!(
                            "sellDebounce.byType.{} 未知键 \"{}\"（仅支持 minTicks/debounceMs/maxWaitMs）",
                            id, k
                        )),
                        thrown: None,
                    };
                }
            };
            let val = entry.prop(&k);
            let n = match val.js_to_number_checked() {
                Ok(n) => n,
                Err(e) => return NormalizeResult::from_thrown(e),
            };
            if !value_in_limit(n, lim) {
                return NormalizeResult {
                    normalized: None,
                    error: Some(format!(
                        "sellDebounce.byType.{}.{} 非法值 {}（须{} ∈ [{}, {}]）",
                        id,
                        k,
                        val.js_json_stringify(),
                        limit_type_word(lim),
                        js_number_to_string(lim.lo),
                        js_number_to_string(lim.hi)
                    )),
                    thrown: None,
                };
            }
            match k.as_str() {
                "debounceMs" => params.debounce_ms = n,
                "minTicks" => params.min_ticks = n,
                "maxWaitMs" => params.max_wait_ms = n,
                _ => {}
            }
            o.push((k, JsVal::Number(n)));
        }
        entries.push((id, params));
    }
    if entries.is_empty() {
        NormalizeResult {
            normalized: None,
            error: None,
            thrown: None,
        }
    } else {
        NormalizeResult {
            normalized: Some(SellDebounceByType { entries }),
            error: None,
            thrown: None,
        }
    }
}

/// `normalizeSellDebounce(raw)` (segment-level).
pub fn normalize_sell_debounce(raw: &JsVal) -> NormalizeResult<SellDebounceSection> {
    if is_nullish(raw) {
        return NormalizeResult {
            normalized: None,
            error: None,
            thrown: None,
        };
    }
    if !raw.is_object_like() || raw.as_array().is_some() {
        return NormalizeResult {
            normalized: None,
            error: Some(format!(
                "sellDebounce 必须是对象（键：minTicks/debounceMs/maxWaitMs），实际 {}",
                raw.js_json_stringify()
            )),
            thrown: None,
        };
    }
    let mut section = SellDebounceSection {
        debounce_ms: None,
        min_ticks: None,
        max_wait_ms: None,
        by_type: None,
        order: Vec::new(),
    };
    for k in raw.keys() {
        if k == "byType" {
            let bt = normalize_sell_debounce_by_type(&raw.prop("byType"));
            if let Some(t) = bt.thrown {
                return NormalizeResult::from_thrown(t);
            }
            if let Some(e) = bt.error {
                return NormalizeResult {
                    normalized: None,
                    error: Some(e),
                    thrown: None,
                };
            }
            if let Some(b) = bt.normalized {
                section.by_type = Some(b);
                section.order.push(k);
            }
            continue;
        }
        let lim = match limit_for(&k) {
            Some(l) => l,
            None => {
                if is_js_prototype_key(&k) {
                    let v = raw.prop(&k);
                    if v.is_nullish() {
                        continue;
                    }
                    if let Err(e) = v.js_to_number_checked() {
                        return NormalizeResult::from_thrown(e);
                    }
                    return NormalizeResult::from_thrown(LIM_NOT_ITERABLE);
                }
                return NormalizeResult {
                    normalized: None,
                    error: Some(format!(
                        "sellDebounce 未知键 \"{}\"（仅支持 minTicks/debounceMs/maxWaitMs/byType）",
                        k
                    )),
                    thrown: None,
                };
            }
        };
        let v = raw.prop(&k);
        if v.is_nullish() {
            continue;
        }
        let n = match v.js_to_number_checked() {
            Ok(n) => n,
            Err(e) => return NormalizeResult::from_thrown(e),
        };
        if !value_in_limit(n, lim) {
            return NormalizeResult {
                normalized: None,
                error: Some(format!(
                    "sellDebounce.{} 非法值 {}（须{} ∈ [{}, {}]）",
                    k,
                    v.js_json_stringify(),
                    limit_type_word(lim),
                    js_number_to_string(lim.lo),
                    js_number_to_string(lim.hi)
                )),
                thrown: None,
            };
        }
        match k.as_str() {
            "debounceMs" => section.debounce_ms = Some(n),
            "minTicks" => section.min_ticks = Some(n),
            "maxWaitMs" => section.max_wait_ms = Some(n),
            _ => {}
        }
        section.order.push(k);
    }
    if section.order.is_empty() {
        NormalizeResult {
            normalized: None,
            error: None,
            thrown: None,
        }
    } else {
        NormalizeResult {
            normalized: Some(section),
            error: None,
            thrown: None,
        }
    }
}

/// Result of `normalizeSellLegDebounce(leg)`.
///
/// JS returns `byType` only on the successful confirmation-window path; `by_type_present`
/// tracks key presence so fixtures compare key sets exactly.
#[derive(Debug, Clone, PartialEq)]
pub struct SellLegDebounceResult {
    pub bypass: bool,
    pub params: Option<SellDebounceParams>,
    pub by_type: Option<SellDebounceByType>,
    pub by_type_present: bool,
    pub error: Option<String>,
    pub thrown: Option<String>,
}

impl Serialize for SellLegDebounceResult {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let len = if self.by_type_present { 4 } else { 3 };
        let mut map = serializer.serialize_map(Some(len))?;
        map.serialize_entry("bypass", &self.bypass)?;
        match &self.params {
            Some(p) => map.serialize_entry("params", p)?,
            None => map.serialize_entry("params", &serde_json::Value::Null)?,
        }
        if self.by_type_present {
            match &self.by_type {
                Some(bt) => map.serialize_entry("byType", bt)?,
                None => map.serialize_entry("byType", &serde_json::Value::Null)?,
            }
        }
        match &self.error {
            Some(e) => map.serialize_entry("error", e)?,
            None => map.serialize_entry("error", &serde_json::Value::Null)?,
        }
        map.end()
    }
}

/// `normalizeSellLegDebounce(leg)`.
pub fn normalize_sell_leg_debounce(leg: &JsVal) -> SellLegDebounceResult {
    let err = |msg: String| SellLegDebounceResult {
        bypass: false,
        params: None,
        by_type: None,
        by_type_present: false,
        error: Some(msg),
        thrown: None,
    };
    let bypass = leg.js_truthy()
        && matches!(leg.prop("bypassDebounce"), JsVal::Bool(true));
    let sd_raw = if leg.js_truthy() {
        leg.prop("sellDebounce")
    } else {
        JsVal::Null
    };
    let sd = normalize_sell_debounce(&sd_raw);
    if let Some(t) = sd.thrown {
        return SellLegDebounceResult {
            bypass: false,
            params: None,
            by_type: None,
            by_type_present: false,
            error: Some(t.clone()),
            thrown: Some(t),
        };
    }
    if let Some(e) = sd.error {
        return err(e);
    }
    if bypass && sd.normalized.is_some() {
        return err("卖腿同时携带 bypassDebounce:true 与 sellDebounce（互斥）：立即卖=只留 bypassDebounce；确认窗=去掉 bypassDebounce 并配齐 sellDebounce 三键".to_string());
    }
    if bypass {
        return SellLegDebounceResult {
            bypass: true,
            params: None,
            by_type: None,
            by_type_present: false,
            error: None,
            thrown: None,
        };
    }
    let section = match sd.normalized {
        Some(s) => s,
        None => {
            return err("卖腿未配置去抖（T263：卖腿去抖是卖出策略的一部分，无引擎级缺省）——二选一：bypassDebounce:true（立即卖）或 sellDebounce:{debounceMs,minTicks,maxWaitMs}（确认窗）".to_string());
        }
    };
    let missing: Vec<&str> = SELL_DEBOUNCE_KEYS
        .iter()
        .filter(|k| match **k {
            "debounceMs" => section.debounce_ms.is_none(),
            "minTicks" => section.min_ticks.is_none(),
            "maxWaitMs" => section.max_wait_ms.is_none(),
            _ => true,
        })
        .copied()
        .collect();
    if !missing.is_empty() {
        return err(format!(
            "sellDebounce 三键须齐全（debounceMs=冻结时间 / minTicks=证据 tick 数 / maxWaitMs=等待上限；T263 起不再回落引擎级缺省），缺：{}",
            missing.join("/")
        ));
    }
    let debounce_ms = section.debounce_ms.unwrap_or(f64::NAN);
    if !(debounce_ms > 0.0) {
        return err(format!(
            "sellDebounce.debounceMs={}（确认窗冻结时间须 >0；不冻结=立即卖请改用 bypassDebounce:true）",
            js_number_to_string(debounce_ms)
        ));
    }
    SellLegDebounceResult {
        bypass: false,
        params: Some(SellDebounceParams {
            debounce_ms,
            min_ticks: section.min_ticks.unwrap(),
            max_wait_ms: section.max_wait_ms.unwrap(),
        }),
        by_type: section.by_type,
        by_type_present: true,
        error: None,
        thrown: None,
    }
}

// ── normalizeSignalGate ──────────────────────────────────────────────────────

/// Normalized `signalGate` (fixed key order per spec §1.3 / §1.5.5).
#[derive(Debug, Clone, PartialEq)]
pub struct SignalGate {
    pub max_triggers: f64,
    pub cheat_recheck: bool,
    pub recheck_condition: Option<String>,
    pub bp_pass_levels: Vec<String>,
    pub trigger_cooldown_sec: f64,
    pub fp_retry: f64,
}

impl SignalGate {
    pub fn default_normalized() -> Self {
        Self {
            max_triggers: 1.0,
            cheat_recheck: false,
            recheck_condition: None,
            bp_pass_levels: vec!["good".to_string(), "neutral".to_string()],
            trigger_cooldown_sec: 3.0,
            fp_retry: 0.0,
        }
    }

    pub fn to_fixture_json(&self) -> serde_json::Value {
        let mut map = serde_json::Map::new();
        map.insert("maxTriggers".into(), number_to_fixture_json(self.max_triggers));
        map.insert("cheatRecheck".into(), serde_json::Value::Bool(self.cheat_recheck));
        map.insert(
            "recheckCondition".into(),
            match &self.recheck_condition {
                Some(s) => serde_json::Value::String(s.clone()),
                None => serde_json::Value::Null,
            },
        );
        map.insert(
            "bpPassLevels".into(),
            serde_json::Value::Array(
                self.bp_pass_levels
                    .iter()
                    .map(|s| serde_json::Value::String(s.clone()))
                    .collect(),
            ),
        );
        map.insert(
            "triggerCooldownSec".into(),
            number_to_fixture_json(self.trigger_cooldown_sec),
        );
        map.insert("fpRetry".into(), number_to_fixture_json(self.fp_retry));
        serde_json::Value::Object(map)
    }
}

impl Serialize for SignalGate {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.to_fixture_json().serialize(serializer)
    }
}

const SIGNAL_GATE_KEYS: &[&str] = &[
    "maxTriggers",
    "cheatRecheck",
    "recheckCondition",
    "bpPassLevels",
    "fpRetry",
    "triggerCooldownSec",
];

/// `normalizeSignalGate(raw)`.
pub fn normalize_signal_gate(raw: &JsVal) -> NormalizeResult<SignalGate> {
    let fail = |msg: String| NormalizeResult {
        normalized: None,
        error: Some(msg),
        thrown: None,
    };
    if is_nullish(raw) {
        return NormalizeResult {
            normalized: None,
            error: None,
            thrown: None,
        };
    }
    if !raw.is_object_like() || raw.as_array().is_some() {
        return fail(format!(
            "signalGate 必须是对象（键：maxTriggers/cheatRecheck/bpPassLevels），实际 {}",
            raw.js_json_stringify()
        ));
    }
    for k in raw.keys() {
        if !SIGNAL_GATE_KEYS.contains(&k.as_str()) {
            return fail(format!(
                "signalGate 未知键 \"{}\"（仅支持 maxTriggers/cheatRecheck/recheckCondition/bpPassLevels/fpRetry/triggerCooldownSec）",
                k
            ));
        }
    }
    let mut out = SignalGate::default_normalized();

    let max_triggers = raw.prop("maxTriggers");
    if !max_triggers.is_nullish() {
        let n = match max_triggers.js_to_number_checked() {
            Ok(n) => n,
            Err(e) => return NormalizeResult::from_thrown(e),
        };
        if !is_js_integer(n) || n < 1.0 || n > 100.0 {
            return fail(format!(
                "signalGate.maxTriggers 非法值 {}（须整数 ∈ [1, 100]）",
                max_triggers.js_json_stringify()
            ));
        }
        out.max_triggers = n;
    }

    let cheat_recheck = raw.prop("cheatRecheck");
    if !cheat_recheck.is_nullish() {
        match cheat_recheck {
            JsVal::Bool(b) => out.cheat_recheck = b,
            other => {
                return fail(format!(
                    "signalGate.cheatRecheck 非法值 {}（须 bool）",
                    other.js_json_stringify()
                ));
            }
        }
    }

    let rc = raw.prop("recheckCondition");
    if !rc.is_nullish() {
        match &rc {
            JsVal::String(s) if !js_trim(s).is_empty() => {
                let len = s.encode_utf16().count();
                if len > 500 {
                    return fail(format!(
                        "signalGate.recheckCondition 超长（{} > 500 字符）",
                        len
                    ));
                }
                out.recheck_condition = Some(s.clone());
            }
            other => {
                return fail(format!(
                    "signalGate.recheckCondition 非法值 {}（须非空字符串因子表达式）",
                    other.js_json_stringify()
                ));
            }
        }
    }

    let bp = raw.prop("bpPassLevels");
    if !bp.is_nullish() {
        let arr: Vec<JsVal> = match &bp {
            JsVal::Array(items) => items.as_ref().clone(),
            other => vec![other.clone()],
        };
        let valid = !arr.is_empty()
            && arr.iter().all(|item| match item {
                JsVal::String(s) => SIGNAL_GATE_BP_LEVELS.contains(&s.as_str()),
                _ => false,
            });
        if !valid {
            return fail(format!(
                "signalGate.bpPassLevels 非法值 {}（须 good/neutral/poor/insufficient 的非空子集）",
                bp.js_json_stringify()
            ));
        }
        out.bp_pass_levels = arr
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
    }

    let cooldown = raw.prop("triggerCooldownSec");
    if !cooldown.is_nullish() {
        let n = match cooldown.js_to_number_checked() {
            Ok(n) => n,
            Err(e) => return NormalizeResult::from_thrown(e),
        };
        if !n.is_finite() || n <= 0.0 || n > 3600.0 {
            return fail(format!(
                "signalGate.triggerCooldownSec 非法值 {}（须 (0, 3600] 数值，单位秒）",
                cooldown.js_json_stringify()
            ));
        }
        out.trigger_cooldown_sec = n;
    }

    let fp_retry = raw.prop("fpRetry");
    if !fp_retry.is_nullish() {
        let n = match fp_retry.js_to_number_checked() {
            Ok(n) => n,
            Err(e) => return NormalizeResult::from_thrown(e),
        };
        if !is_js_integer(n) || n < 0.0 || n > 10.0 {
            return fail(format!(
                "signalGate.fpRetry 非法值 {}（须整数 ∈ [0, 10]）",
                fp_retry.js_json_stringify()
            ));
        }
        out.fp_retry = n;
    }

    NormalizeResult {
        normalized: Some(out),
        error: None,
        thrown: None,
    }
}

// ── normalizeSellKind ────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SellKind {
    Proactive,
    Detection,
}

impl SellKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            SellKind::Proactive => "proactive",
            SellKind::Detection => "detection",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SellKindNormalized {
    pub sell_kind: SellKind,
    pub pass_gate: Option<String>,
}

impl SellKindNormalized {
    pub fn to_js_val(&self) -> JsVal {
        JsVal::object_pairs([
            ("sellKind", JsVal::String(self.sell_kind.as_str().to_string())),
            (
                "passGate",
                match &self.pass_gate {
                    Some(s) => JsVal::String(s.clone()),
                    None => JsVal::Null,
                },
            ),
        ])
    }

    pub fn to_fixture_json(&self) -> serde_json::Value {
        let mut map = serde_json::Map::new();
        map.insert(
            "sellKind".into(),
            serde_json::Value::String(self.sell_kind.as_str().to_string()),
        );
        map.insert(
            "passGate".into(),
            match &self.pass_gate {
                Some(s) => serde_json::Value::String(s.clone()),
                None => serde_json::Value::Null,
            },
        );
        serde_json::Value::Object(map)
    }
}

impl Serialize for SellKindNormalized {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.to_fixture_json().serialize(serializer)
    }
}

/// `normalizeSellKind(leg, action)`.
pub fn normalize_sell_kind(leg: &JsVal, action: &str) -> NormalizeResult<SellKindNormalized> {
    let raw_kind = if leg.js_truthy() {
        leg.prop("sellKind")
    } else {
        JsVal::Null
    };
    let raw_pass = if leg.js_truthy() {
        leg.prop("passGate")
    } else {
        JsVal::Null
    };
    let is_empty_string = |v: &JsVal| matches!(v, JsVal::String(s) if s.is_empty());
    let has_marker = (!raw_kind.is_nullish() && !is_empty_string(&raw_kind))
        || (!raw_pass.is_nullish() && !is_empty_string(&raw_pass));
    if action != "sell" {
        if has_marker {
            return NormalizeResult {
                normalized: None,
                error: Some(
                    "非卖腿携带 sellKind/passGate（卖出信号二分类）：该字段仅卖腿可配，拒绝启动"
                        .to_string(),
                ),
                thrown: None,
            };
        }
        return NormalizeResult {
            normalized: None,
            error: None,
            thrown: None,
        };
    }
    let kind = if raw_kind.is_nullish()
        || matches!(&raw_kind, JsVal::String(s) if s.is_empty())
        || matches!(&raw_kind, JsVal::String(s) if s == "proactive")
    {
        Some(SellKind::Proactive)
    } else if matches!(&raw_kind, JsVal::String(s) if s == "detection") {
        Some(SellKind::Detection)
    } else {
        None
    };
    let kind = match kind {
        Some(k) => k,
        None => {
            let raw_kind_s = match raw_kind.js_to_string_checked() {
                Ok(s) => s,
                Err(e) => return NormalizeResult::from_thrown(e),
            };
            return NormalizeResult {
                normalized: None,
                error: Some(format!(
                    "sellKind 非法值 \"{}\"（仅支持 'proactive' | 'detection'）",
                    raw_kind_s
                )),
                thrown: None,
            };
        }
    };
    let pass: Option<JsVal> = if raw_pass.is_nullish() || is_empty_string(&raw_pass) {
        None
    } else {
        Some(raw_pass)
    };
    match kind {
        SellKind::Detection => {
            let pass = match pass {
                Some(p) => p,
                None => {
                    return NormalizeResult {
                        normalized: None,
                        error: Some(
                            "检测腿（sellKind='detection'）必须指定 passGate（通过门 id）".to_string(),
                        ),
                        thrown: None,
                    };
                }
            };
            let pass_str = match &pass {
                JsVal::String(s) if SELL_PASS_GATE_IDS.contains(&s.as_str()) => s.clone(),
                other => {
                    let pass_s = match other.js_to_string_checked() {
                        Ok(s) => s,
                        Err(e) => return NormalizeResult::from_thrown(e),
                    };
                    return NormalizeResult {
                        normalized: None,
                        error: Some(format!(
                            "passGate 未知通过门 \"{}\"（可用：{}）",
                            pass_s,
                            SELL_PASS_GATE_IDS.join("/")
                        )),
                        thrown: None,
                    };
                }
            };
            NormalizeResult {
                normalized: Some(SellKindNormalized {
                    sell_kind: SellKind::Detection,
                    pass_gate: Some(pass_str),
                }),
                error: None,
                thrown: None,
            }
        }
        SellKind::Proactive => {
            if pass.is_some() {
                return NormalizeResult {
                    normalized: None,
                    error: Some(
                        "主动腿（sellKind='proactive'）不得携带 passGate（通过门仅检测腿可用）"
                            .to_string(),
                    ),
                    thrown: None,
                };
            }
            NormalizeResult {
                normalized: Some(SellKindNormalized {
                    sell_kind: SellKind::Proactive,
                    pass_gate: None,
                }),
                error: None,
                thrown: None,
            }
        }
    }
}
