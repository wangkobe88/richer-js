//! `core/sell-debounce.js` — sell-leg debounce resolution/summary pure functions.
//!
//! Zero state, zero I/O. Faithful port including:
//! - `_isWindowParams` (`Number.isFinite` strict numeric domain, no integer/bound checks)
//! - `sellLegDebounceByType` priority (`sellDebounceByType` even `{}` wins; raw
//!   `sellDebounce.byType` fallback)
//! - error message verbatim (id fallback `?` when strategy falsy, `undefined` when
//!   id missing; `JSON.stringify({bypassDebounce, sellDebounce})` with undefined
//!   keys omitted) — requires serde_json `preserve_order` for input key order
//! - `summarizeSellLegDebounce` deterministic UTF-8 byte order (Q6; no ICU),
//!   bypass first, second pass skipping only strict `bypassDebounce === true`,
//!   `bypass` counts only in first pass; `maxSellDebounceMs` includes byType windows
//!   for bypass legs too

use crate::error::{RicherError, RicherResult};
use crate::js::{self, JsNum};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

pub const RETIRED_WS_SELL_DEBOUNCE_KEYS: [&str; 3] =
    ["sellDebounceMs", "sellDebounceMinTicks", "sellDebounceMaxWaitMs"];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowParams {
    pub debounce_ms: f64,
    pub min_ticks: f64,
    pub max_wait_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SellDebounceResolution {
    pub immediate: bool,
    pub params: Option<WindowParams>,
    pub type_key: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SellDebouncerCtorParams<F> {
    pub debounce_ms: f64,
    pub min_ticks: f64,
    pub max_wait_ms: f64,
    pub mode: String,
    pub on_fire: F,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BypassTrace {
    pub mode: String,
}

/// SellConfirmDebouncer fire entry snapshot consumed by `sellDebounceFireTrace`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FireInfo {
    pub start_ts: JsNum,
    #[serde(default)]
    pub ticks_seen: JsNum,
    pub debounce_ms: JsNum,
    pub min_ticks: JsNum,
    pub max_wait_ms: JsNum,
    #[serde(default)]
    pub forced: bool,
    #[serde(default)]
    pub type_key: Option<JsNum>,
}

impl FireInfo {
    /// JS-shape adapter for arbitrary `{startTs, ticksSeen, ...}` objects.
    pub fn from_value(v: &Value) -> Self {
        let prop = |k: &str| js::js_get_prop(v, k).cloned();
        let forced = matches!(prop("forced"), Some(Value::Bool(true)));
        let type_key = match prop("typeKey") {
            Some(x) if !js::is_js_nullish(&x) => Some(JsNum::from_value(&x)),
            _ => None,
        };
        Self {
            start_ts: prop("startTs").map(|x| JsNum::from_value(&x)).unwrap_or(JsNum::Undefined),
            ticks_seen: prop("ticksSeen").map(|x| JsNum::from_value(&x)).unwrap_or(JsNum::Undefined),
            debounce_ms: prop("debounceMs").map(|x| JsNum::from_value(&x)).unwrap_or(JsNum::Undefined),
            min_ticks: prop("minTicks").map(|x| JsNum::from_value(&x)).unwrap_or(JsNum::Undefined),
            max_wait_ms: prop("maxWaitMs").map(|x| JsNum::from_value(&x)).unwrap_or(JsNum::Undefined),
            forced,
            type_key,
        }
    }

    pub fn numbers(
        start_ts: f64,
        ticks_seen: f64,
        debounce_ms: f64,
        min_ticks: f64,
        max_wait_ms: f64,
        forced: bool,
        type_key: Option<String>,
    ) -> Self {
        Self {
            start_ts: JsNum::Number(start_ts),
            ticks_seen: JsNum::Number(ticks_seen),
            debounce_ms: JsNum::Number(debounce_ms),
            min_ticks: JsNum::Number(min_ticks),
            max_wait_ms: JsNum::Number(max_wait_ms),
            forced,
            type_key: type_key.map(|s| JsNum::Other(Value::String(s))),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FireTrace {
    pub mode: String,
    pub debounce_ms: JsNum,
    pub min_ticks: JsNum,
    pub max_wait_ms: JsNum,
    pub wait_ms: JsNum,
    pub ticks: JsNum,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none", default)]
    pub r#type: Option<JsNum>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub forced: Option<bool>,
}

fn finite_number(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64().filter(|x| x.is_finite()),
        Value::Object(m) if m.len() == 1 && m.contains_key("$jsNumber") => {
            js::decode_js_number_encoding(v).filter(|x| x.is_finite())
        }
        _ => None,
    }
}

/// `_isWindowParams(p)`: non-null object with three finite numeric fields
/// (`debounceMs > 0`, `minTicks >= 0`, `maxWaitMs >= 0`). No integer/upper bound.
pub fn is_window_params(p: &Value) -> bool {
    as_window_params(p).is_some()
}

fn as_window_params(p: &Value) -> Option<WindowParams> {
    if !matches!(p, Value::Object(_)) || js::is_js_undefined(p) {
        return None;
    }
    let debounce_ms = finite_number(js::js_get_prop(p, "debounceMs")?)?;
    let min_ticks = finite_number(js::js_get_prop(p, "minTicks")?)?;
    let max_wait_ms = finite_number(js::js_get_prop(p, "maxWaitMs")?)?;
    if debounce_ms > 0.0 && min_ticks >= 0.0 && max_wait_ms >= 0.0 {
        Some(WindowParams {
            debounce_ms,
            min_ticks,
            max_wait_ms,
        })
    } else {
        None
    }
}

/// Retired engine-level sell debounce keys present on the experiment's own ws section.
/// Values do not matter (even `undefined`/`null`/`0`), fixed key order.
pub fn retired_sell_debounce_keys(ws_section: Option<&Value>) -> Vec<&'static str> {
    let Some(Value::Object(m)) = ws_section else {
        return Vec::new();
    };
    RETIRED_WS_SELL_DEBOUNCE_KEYS
        .iter()
        .filter(|k| m.contains_key(**k))
        .copied()
        .collect()
}

/// Neutral placeholder ctor params (T263: no engine-level defaults).
pub fn sell_debouncer_ctor_params<F>(mode: &str, on_fire: F) -> SellDebouncerCtorParams<F> {
    SellDebouncerCtorParams {
        debounce_ms: 0.0,
        min_ticks: 0.0,
        max_wait_ms: 120000.0,
        mode: mode.to_string(),
        on_fire,
    }
}

fn is_objectish(v: &Value) -> bool {
    matches!(v, Value::Object(_) | Value::Array(_)) && !js::is_js_undefined(v)
}

/// Resolve the leg's per-sell-point-type override table:
/// loaded `strategy.sellDebounceByType` (even `{}`) takes priority, else raw
/// `strategy.sellDebounce.byType`, else null.
pub fn sell_leg_debounce_by_type<'a>(strategy: Option<&'a Value>) -> Option<&'a Value> {
    let s = strategy?;
    if !is_objectish(s) {
        return None;
    }
    if let Some(bt) = js::js_get_prop(s, "sellDebounceByType") {
        if is_objectish(bt) {
            return Some(bt);
        }
    }
    let p = js::js_get_prop(s, "sellDebounce")?;
    if !is_objectish(p) {
        return None;
    }
    let bt = js::js_get_prop(p, "byType")?;
    if is_objectish(bt) {
        Some(bt)
    } else {
        None
    }
}

#[derive(Debug, Clone, Copy)]
enum Prop<'a> {
    Undefined,
    Null,
    Present(&'a Value),
}

fn strategy_truthy(strategy: Option<&Value>) -> bool {
    strategy.map_or(false, js::js_is_truthy)
}

fn prop<'a>(strategy: Option<&'a Value>, key: &str) -> Prop<'a> {
    match strategy {
        Some(s) if js::js_is_truthy(s) => match js::js_get_prop(s, key) {
            None => Prop::Undefined,
            Some(v) if js::is_js_undefined(v) => Prop::Undefined,
            Some(v) => Prop::Present(v),
        },
        _ => Prop::Undefined,
    }
}

fn prop_as_value<'a>(p: Prop<'a>) -> Option<&'a Value> {
    match p {
        Prop::Present(v) => Some(v),
        _ => None,
    }
}

fn error_message(strategy: Option<&Value>, p: Prop<'_>) -> String {
    let id = if strategy_truthy(strategy) {
        match prop(strategy, "id") {
            Prop::Present(v) => js::js_to_string_value(v),
            _ => "undefined".to_string(),
        }
    } else {
        "?".to_string()
    };
    let mut parts: Vec<String> = Vec::new();
    if strategy_truthy(strategy) {
        if let Prop::Present(v) = prop(strategy, "bypassDebounce") {
            parts.push(format!(
                "\"bypassDebounce\":{}",
                js::js_json_stringify(v)
            ));
        }
    }
    match p {
        Prop::Undefined => {}
        Prop::Null => parts.push("\"sellDebounce\":null".to_string()),
        Prop::Present(v) => parts.push(format!(
            "\"sellDebounce\":{}",
            js::js_json_stringify(v)
        )),
    }
    let payload = format!("{{{}}}", parts.join(","));
    format!(
        "卖腿[{}] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {{debounceMs>0,minTicks,maxWaitMs}} 确认窗；引擎级缺省已退役）: {}",
        id, payload
    )
}

/// Resolve a loaded/raw sell leg with optional sell-point-type override.
pub fn resolve_sell_leg_debounce(
    strategy: Option<&Value>,
    type_key: Option<&str>,
) -> RicherResult<SellDebounceResolution> {
    // 1. Strict bypass (overrides ignore).
    if matches!(prop(strategy, "bypassDebounce"), Prop::Present(Value::Bool(true))) {
        return Ok(SellDebounceResolution {
            immediate: true,
            params: None,
            type_key: None,
        });
    }
    // 2. Only truthy typeKey looks up the override table ('' is falsy).
    let type_key_truthy = type_key.map_or(false, |s| !s.is_empty());
    let bt = if type_key_truthy {
        sell_leg_debounce_by_type(strategy)
    } else {
        None
    };
    // 3/4. Own-property override value, only valid if window params.
    let ov = match (bt, type_key) {
        (Some(btv), Some(k)) if js::js_has_own(btv, k) => js::js_get_prop(btv, k).cloned(),
        _ => None,
    };
    let ov_params = ov.as_ref().and_then(as_window_params);
    let use_ov = ov_params.is_some();
    // 5. Base window.
    let base_prop = if strategy_truthy(strategy) {
        prop(strategy, "sellDebounce")
    } else {
        Prop::Null
    };
    let base_params = prop_as_value(base_prop).and_then(as_window_params);
    let (params, effective_type) = if let Some(ovp) = ov_params {
        (
            Some(ovp),
            type_key.map(|s| s.to_string()),
        )
    } else if let Some(bp) = base_params {
        (Some(bp), None)
    } else {
        return Err(RicherError::Js(error_message(strategy, base_prop)));
    };
    Ok(SellDebounceResolution {
        immediate: false,
        params,
        type_key: if use_ov { effective_type } else { None },
    })
}

pub fn sell_debounce_bypass_trace() -> BypassTrace {
    BypassTrace {
        mode: "bypass".to_string(),
    }
}

/// Confirm-window fire trace. `waitMs = max(0, round(fireTs - startTs))`;
/// `type` only when `typeKey` truthy; `forced` only when `=== true`.
pub fn sell_debounce_fire_trace(info: &FireInfo, fire_ts: f64) -> FireTrace {
    let elapsed = fire_ts - info.start_ts.to_number();
    let wait_ms = js::js_math_max(0.0, js::js_math_round(elapsed));
    let type_field = info
        .type_key
        .as_ref()
        .filter(|v| v.is_truthy())
        .cloned();
    FireTrace {
        mode: "window".to_string(),
        debounce_ms: info.debounce_ms.clone(),
        min_ticks: info.min_ticks.clone(),
        max_wait_ms: info.max_wait_ms.clone(),
        wait_ms: JsNum::Number(wait_ms),
        ticks: info.ticks_seen.clone(),
        r#type: type_field,
        forced: if info.forced { Some(true) } else { None },
    }
}

fn window_label(p: &WindowParams) -> String {
    format!(
        "冻结{}ms·证据{}tick·上限{}s",
        js::js_number_to_string(p.debounce_ms),
        js::js_number_to_string(p.min_ticks),
        js::js_number_to_string(js::js_math_round(p.max_wait_ms / 1000.0))
    )
}

fn is_sell_leg(s: &Value) -> bool {
    if !js::js_is_truthy(s) {
        return false;
    }
    matches!(js::js_get_prop(s, "action"), Some(Value::String(a)) if a == "sell")
}

/// One-line startup summary of sell-leg debounce distribution (UTF-8 byte order).
pub fn summarize_sell_leg_debounce(strategies: Option<&[Value]>) -> RicherResult<String> {
    let legs = strategies.unwrap_or(&[]);
    let mut bypass: u64 = 0;
    let mut groups: BTreeMap<String, u64> = BTreeMap::new();
    for s in legs {
        if !is_sell_leg(s) {
            continue;
        }
        let r = resolve_sell_leg_debounce(Some(s), None)?;
        if r.immediate {
            bypass += 1;
            continue;
        }
        let p = r.params.expect("non-immediate resolution has params");
        let label = window_label(&p);
        *groups.entry(label).or_insert(0) += 1;
    }
    let mut parts: Vec<String> = Vec::new();
    if bypass > 0 {
        parts.push(format!("立即卖×{}", js::js_number_to_string(bypass as f64)));
    }
    for (label, n) in groups {
        parts.push(format!("{}×{}", label, js::js_number_to_string(n as f64)));
    }
    // Second pass: per-type overrides (skips only strict bypassDebounce === true).
    let mut by_type: BTreeMap<String, u64> = BTreeMap::new();
    for s in legs {
        if !is_sell_leg(s) {
            continue;
        }
        if matches!(js::js_get_prop(s, "bypassDebounce"), Some(Value::Bool(true))) {
            continue;
        }
        if let Some(bt) = sell_leg_debounce_by_type(Some(s)) {
            for (k, v) in js::js_entries(bt) {
                if let Some(p) = as_window_params(&v) {
                    let key = format!("{}:{}", k, window_label(&p));
                    *by_type.entry(key).or_insert(0) += 1;
                }
            }
        }
    }
    if !by_type.is_empty() {
        let items: Vec<String> = by_type
            .iter()
            .map(|(k, n)| format!("{}×{}", k, js::js_number_to_string(*n as f64)))
            .collect();
        parts.push(format!("按类型覆盖 {}", items.join(" + ")));
    }
    Ok(parts.join(" ｜ "))
}

/// Maximum confirm-window debounceMs across sell legs (including byType windows).
pub fn max_sell_debounce_ms(strategies: Option<&[Value]>) -> RicherResult<f64> {
    let legs = strategies.unwrap_or(&[]);
    let mut max = 0.0f64;
    for s in legs {
        if !is_sell_leg(s) {
            continue;
        }
        let r = resolve_sell_leg_debounce(Some(s), None)?;
        if !r.immediate {
            let p = r.params.as_ref().expect("non-immediate resolution has params");
            if p.debounce_ms > max {
                max = p.debounce_ms;
            }
        }
        if let Some(bt) = sell_leg_debounce_by_type(Some(s)) {
            for v in js::js_values(bt) {
                if let Some(p) = as_window_params(&v) {
                    if p.debounce_ms > max {
                        max = p.debounce_ms;
                    }
                }
            }
        }
    }
    Ok(max)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const W: (f64, f64, f64) = (3500.0, 5.0, 120000.0);
    const WF: (f64, f64, f64) = (1000.0, 1.0, 60000.0);
    const WM: (f64, f64, f64) = (8000.0, 5.0, 60000.0);

    fn win(t: (f64, f64, f64)) -> Value {
        json!({"debounceMs": t.0, "minTicks": t.1, "maxWaitMs": t.2})
    }

    #[test]
    fn retired_ws_keys_order_and_own_property() {
        let v = json!({"sellDebounceMs": 3500, "foo": 1, "sellDebounceMinTicks": 5});
        assert_eq!(
            retired_sell_debounce_keys(Some(&v)),
            vec!["sellDebounceMs", "sellDebounceMinTicks"]
        );
        let all = json!({
            "sellDebounceMaxWaitMs": null,
            "sellDebounceMinTicks": 0,
            "sellDebounceMs": {"$jsUndefined": true}
        });
        assert_eq!(
            retired_sell_debounce_keys(Some(&all)),
            vec!["sellDebounceMs", "sellDebounceMinTicks", "sellDebounceMaxWaitMs"]
        );
        assert!(retired_sell_debounce_keys(Some(&json!({}))).is_empty());
        assert!(retired_sell_debounce_keys(Some(&json!(null))).is_empty());
        assert!(retired_sell_debounce_keys(Some(&json!("x"))).is_empty());
        assert!(retired_sell_debounce_keys(Some(&json!([1, 2]))).is_empty());
        assert!(retired_sell_debounce_keys(None).is_empty());
    }

    #[test]
    fn ctor_params_neutral_placeholder() {
        let f = || {};
        let cp = sell_debouncer_ctor_params("virtual", f);
        assert_eq!(cp.debounce_ms, 0.0);
        assert_eq!(cp.min_ticks, 0.0);
        assert_eq!(cp.max_wait_ms, 120000.0);
        assert_eq!(cp.mode, "virtual");
        // onFire stored verbatim (same closure type instance)
        let g = || {};
        let cp2 = sell_debouncer_ctor_params("weird", g);
        assert_eq!(cp2.mode, "weird");
    }

    #[test]
    fn resolve_bypass_and_window_copy() {
        let by = json!({"id": "s1", "action": "sell", "bypassDebounce": true, "sellDebounce": null});
        let r = resolve_sell_leg_debounce(Some(&by), None).unwrap();
        assert_eq!(r, SellDebounceResolution { immediate: true, params: None, type_key: None });
        // bypass ignores override table too
        let by2 = json!({"id": "s1", "bypassDebounce": true, "sellDebounceByType": {"mid_cap": win(WM)}});
        let r2 = resolve_sell_leg_debounce(Some(&by2), Some("mid_cap")).unwrap();
        assert!(r2.immediate && r2.params.is_none() && r2.type_key.is_none());

        let leg = json!({"id": "s2", "action": "sell", "bypassDebounce": false, "sellDebounce": win(W)});
        let r = resolve_sell_leg_debounce(Some(&leg), None).unwrap();
        assert!(!r.immediate);
        assert_eq!(r.params, Some(WindowParams { debounce_ms: 3500.0, min_ticks: 5.0, max_wait_ms: 120000.0 }));
        assert_eq!(r.type_key, None);
    }

    #[test]
    fn resolve_by_type_override_and_fallback() {
        let bt = json!({"low_cap": win(WF), "mid_cap": win(WM)});
        let loaded = json!({
            "id": "s7", "action": "sell", "bypassDebounce": false,
            "sellDebounce": win(W), "sellDebounceByType": bt
        });
        let raw = json!({"id": "s8", "action": "sell", "sellDebounce": {
            "debounceMs": 3500, "minTicks": 5, "maxWaitMs": 120000,
            "byType": {"low_cap": win(WF)}
        }});
        for (tid, expect) in [
            ("market_maker_loss", None),
            ("mega_cap", None),
            ("ultra_cap", None),
            ("high_cap", None),
            ("mid_cap", Some(WindowParams { debounce_ms: 8000.0, min_ticks: 5.0, max_wait_ms: 60000.0 })),
            ("low_cap", Some(WindowParams { debounce_ms: 1000.0, min_ticks: 1.0, max_wait_ms: 60000.0 })),
            ("normal", None),
            ("unknown_cap", None),
        ] {
            let r = resolve_sell_leg_debounce(Some(&loaded), Some(tid)).unwrap();
            if let Some(p) = expect {
                assert_eq!(r.params.as_ref(), Some(&p), "type {tid}");
                assert_eq!(r.type_key.as_deref(), Some(tid));
            } else {
                assert_eq!(r.params, Some(WindowParams { debounce_ms: 3500.0, min_ticks: 5.0, max_wait_ms: 120000.0 }));
                assert_eq!(r.type_key, None);
            }
        }
        let rraw = resolve_sell_leg_debounce(Some(&raw), Some("low_cap")).unwrap();
        assert_eq!(rraw.type_key.as_deref(), Some("low_cap"));
        assert_eq!(rraw.params.unwrap().debounce_ms, 1000.0);
        // falsy/absent typeKey -> no lookup
        let r_empty = resolve_sell_leg_debounce(Some(&loaded), Some("")).unwrap();
        assert_eq!(r_empty.type_key, None);
        assert_eq!(r_empty.params.unwrap().debounce_ms, 3500.0);
        let r_none = resolve_sell_leg_debounce(Some(&loaded), None).unwrap();
        assert_eq!(r_none.type_key, None);
        // loaded table wins over raw byType
        let both = json!({
            "sellDebounce": {"debounceMs": 3500, "minTicks": 5, "maxWaitMs": 120000,
                             "byType": {"low_cap": win(WF)}},
            "sellDebounceByType": {"mid_cap": win(WM)}
        });
        let rb = resolve_sell_leg_debounce(Some(&both), Some("low_cap")).unwrap();
        assert_eq!(rb.params.unwrap().debounce_ms, 3500.0);
        assert_eq!(rb.type_key, None);
        // empty {} sellDebounceByType wins (no fallback to raw byType)
        let empty_bt = json!({
            "sellDebounce": {"debounceMs": 3500, "minTicks": 5, "maxWaitMs": 120000,
                             "byType": {"low_cap": win(WF)}},
            "sellDebounceByType": {}
        });
        let re = resolve_sell_leg_debounce(Some(&empty_bt), Some("low_cap")).unwrap();
        assert_eq!(re.params.unwrap().debounce_ms, 3500.0);
        assert_eq!(re.type_key, None);
        // null sellDebounceByType falls back to raw byType
        let null_bt = json!({
            "sellDebounce": {"debounceMs": 3500, "minTicks": 5, "maxWaitMs": 120000,
                             "byType": {"low_cap": win(WF)}},
            "sellDebounceByType": null
        });
        let rn = resolve_sell_leg_debounce(Some(&null_bt), Some("low_cap")).unwrap();
        assert_eq!(rn.type_key.as_deref(), Some("low_cap"));
        assert_eq!(rn.params.unwrap().debounce_ms, 1000.0);
        // invalid override entries fall back to base (no throw)
        let bad = json!({
            "id": "s9", "sellDebounce": {"debounceMs": 3500, "minTicks": 5, "maxWaitMs": 120000},
            "sellDebounceByType": {
                "mid_cap": {"debounceMs": 0, "minTicks": 1, "maxWaitMs": 3000},
                "ultra_cap": "x"
            }
        });
        for tid in ["mid_cap", "ultra_cap"] {
            let r = resolve_sell_leg_debounce(Some(&bad), Some(tid)).unwrap();
            assert_eq!(r.type_key, None);
            assert_eq!(r.params.unwrap().debounce_ms, 3500.0);
        }
        // Q9: numeric typeKey normalized by adapter -> '5'
        let num_key = json!({"sellDebounce": win(W), "sellDebounceByType": {"5": win(WF)}});
        let r5 = resolve_sell_leg_debounce(Some(&num_key), Some("5")).unwrap();
        assert_eq!(r5.type_key.as_deref(), Some("5"));
        assert_eq!(r5.params.unwrap().debounce_ms, 1000.0);
    }

    #[test]
    fn resolve_invalid_throws_with_context() {
        let check = |leg: Option<Value>, expect: &str| {
            let r = resolve_sell_leg_debounce(leg.as_ref(), None);
            let err = r.unwrap_err();
            assert_eq!(err.to_string(), expect);
        };
        check(Some(json!({"id": "s1"})), "卖腿[s1] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: {}");
        check(None, "卖腿[?] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: {\"sellDebounce\":null}");
        check(Some(json!({})), "卖腿[undefined] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: {}");
        check(Some(json!({"id": "s1", "sellDebounce": null})), "卖腿[s1] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: {\"sellDebounce\":null}");
        check(Some(json!({"id": "s1", "sellDebounce": {}})), "卖腿[s1] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: {\"sellDebounce\":{}}");
        check(Some(json!({"id": "s1", "sellDebounce": {"minTicks": 8}})), "卖腿[s1] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: {\"sellDebounce\":{\"minTicks\":8}}");
        check(Some(json!({"id": "s1", "sellDebounce": {"debounceMs": 0, "minTicks": 0, "maxWaitMs": 120000}})), "卖腿[s1] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: {\"sellDebounce\":{\"debounceMs\":0,\"minTicks\":0,\"maxWaitMs\":120000}}");
        check(Some(json!({"id": "s1", "sellDebounce": []})), "卖腿[s1] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: {\"sellDebounce\":[]}");
        check(Some(json!({"id": "s1", "bypassDebounce": "true"})), "卖腿[s1] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: {\"bypassDebounce\":\"true\"}");
        check(Some(json!({"id": "s1", "bypassDebounce": 1})), "卖腿[s1] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: {\"bypassDebounce\":1}");
        check(Some(json!({"id": "s1", "sellDebounce": {"debounceMs": "5", "minTicks": 1, "maxWaitMs": 1}})), "卖腿[s1] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: {\"sellDebounce\":{\"debounceMs\":\"5\",\"minTicks\":1,\"maxWaitMs\":1}}");
        check(Some(json!("x")), "卖腿[undefined] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: {}");
        check(Some(json!(0)), "卖腿[?] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: {\"sellDebounce\":null}");
        check(Some(json!(false)), "卖腿[?] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: {\"sellDebounce\":null}");
        // order of keys in sellDebounce is preserved in JSON.stringify output
        check(Some(json!({"id": "s1", "sellDebounce": {"minTicks": 8, "maxWaitMs": 1}})), "卖腿[s1] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: {\"sellDebounce\":{\"minTicks\":8,\"maxWaitMs\":1}}");
        // missing sellDebounce key omitted; present null included
        check(Some(json!({"id": "s1", "sellDebounce": {"$jsUndefined": true}})), "卖腿[s1] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: {}");
    }

    #[test]
    fn bypass_trace_and_fire_trace_rounding() {
        assert_eq!(sell_debounce_bypass_trace(), BypassTrace { mode: "bypass".to_string() });
        assert_eq!(
            serde_json::to_value(sell_debounce_bypass_trace()).unwrap(),
            json!({"mode": "bypass"})
        );
        let info = FireInfo::numbers(1000.0, 6.0, 3500.0, 5.0, 120000.0, false, None);
        let t = sell_debounce_fire_trace(&info, 4512.0);
        assert_eq!(
            serde_json::to_value(&t).unwrap(),
            json!({
                "mode": "window", "debounceMs": 3500, "minTicks": 5,
                "maxWaitMs": 120000, "waitMs": 3512, "ticks": 6
            })
        );
        // forced case
        let info_f = FireInfo::numbers(1000.0, 3.0, 3500.0, 5.0, 120000.0, true, None);
        let tf = sell_debounce_fire_trace(&info_f, 120003.0);
        assert_eq!(tf.wait_ms, JsNum::Number(119003.0));
        assert_eq!(tf.ticks, JsNum::Number(3.0));
        assert_eq!(tf.forced, Some(true));
        // clock regression / negative -> 0
        let info_r = FireInfo::numbers(5000.0, 6.0, 3500.0, 5.0, 120000.0, false, None);
        let tr = sell_debounce_fire_trace(&info_r, 4512.0);
        assert_eq!(tr.wait_ms, JsNum::Number(0.0));
        // half-ms rounding: diff 0.5 -> 1; 1.5 -> 2; -0.5 -> 0
        let i0 = FireInfo::numbers(1000.0, 0.0, 3500.0, 5.0, 120000.0, false, None);
        assert_eq!(sell_debounce_fire_trace(&i0, 1000.5).wait_ms, JsNum::Number(1.0));
        assert_eq!(sell_debounce_fire_trace(&i0, 1001.5).wait_ms, JsNum::Number(2.0));
        assert_eq!(sell_debounce_fire_trace(&i0, 999.5).wait_ms, JsNum::Number(0.0));
        // forced false never emits key
        assert!(!serde_json::to_value(&t).unwrap().as_object().unwrap().contains_key("forced"));
    }

    #[test]
    fn fire_trace_type_and_forced_key_presence() {
        let info = FireInfo::numbers(1000.0, 6.0, 3500.0, 5.0, 120000.0, false, Some("mid_cap".into()));
        let v = serde_json::to_value(sell_debounce_fire_trace(&info, 4512.0)).unwrap();
        assert_eq!(v["type"], json!("mid_cap"));
        let empty = FireInfo::numbers(1000.0, 6.0, 3500.0, 5.0, 120000.0, false, Some("".into()));
        assert!(!serde_json::to_value(sell_debounce_fire_trace(&empty, 4512.0)).unwrap().as_object().unwrap().contains_key("type"));
        let null_ts = FireInfo {
            start_ts: JsNum::Null,
            ticks_seen: JsNum::Number(0.0),
            debounce_ms: JsNum::Undefined,
            min_ticks: JsNum::Number(1.0),
            max_wait_ms: JsNum::Number(60000.0),
            forced: true,
            type_key: None,
        };
        let v2 = serde_json::to_value(sell_debounce_fire_trace(&null_ts, 1000.0)).unwrap();
        assert_eq!(v2["waitMs"], json!(1000));
        assert_eq!(v2["forced"], json!(true));
        assert_eq!(v2["debounceMs"], json!({"$jsUndefined": true}));
    }

    #[test]
    fn summarize_groups_and_bytype() {
        let legs = vec![
            json!({"id": "a", "action": "sell", "bypassDebounce": true, "sellDebounce": null}),
            json!({"id": "b", "action": "sell", "bypassDebounce": true, "sellDebounce": null}),
            json!({"id": "c", "action": "sell", "bypassDebounce": false, "sellDebounce": win(W)}),
            json!({"id": "d", "action": "sell", "bypassDebounce": false, "sellDebounce": win((2000.0, 0.0, 120000.0))}),
            json!({"id": "e", "action": "sell", "bypassDebounce": false, "sellDebounce": win((3500.0, 8.0, 120000.0))}),
            json!({"id": "f", "action": "buy", "bypassDebounce": false, "sellDebounce": null}),
        ];
        assert_eq!(
            summarize_sell_leg_debounce(Some(&legs)).unwrap(),
            "立即卖×2 ｜ 冻结2000ms·证据0tick·上限120s×1 ｜ 冻结3500ms·证据5tick·上限120s×1 ｜ 冻结3500ms·证据8tick·上限120s×1"
        );
        assert_eq!(summarize_sell_leg_debounce(Some(&[])).unwrap(), "");
        assert_eq!(summarize_sell_leg_debounce(None).unwrap(), "");

        // byType summary + loaded/raw windows
        let bt_loaded = json!({"id": "s7", "action": "sell", "bypassDebounce": false,
            "sellDebounce": win(W), "sellDebounceByType": {"low_cap": win(WF), "mid_cap": win(WM)}});
        let plain = json!({"id": "s2", "action": "sell", "bypassDebounce": false, "sellDebounce": win(W)});
        assert_eq!(
            summarize_sell_leg_debounce(Some(&[bt_loaded, plain])).unwrap(),
            "冻结3500ms·证据5tick·上限120s×2 ｜ 按类型覆盖 low_cap:冻结1000ms·证据1tick·上限60s×1 + mid_cap:冻结8000ms·证据5tick·上限60s×1"
        );
        // 8000 sorts before 800 (UTF-8 byte order / Node localeCompare in this domain)
        let order = vec![
            json!({"action": "sell", "sellDebounce": win((800.0, 1.0, 60000.0))}),
            json!({"action": "sell", "sellDebounce": win((8000.0, 5.0, 60000.0))}),
            json!({"action": "sell", "sellDebounce": win((1500.0, 3.0, 1500.0))}),
        ];
        assert_eq!(
            summarize_sell_leg_debounce(Some(&order)).unwrap(),
            "冻结1500ms·证据3tick·上限2s×1 ｜ 冻结8000ms·证据5tick·上限60s×1 ｜ 冻结800ms·证据1tick·上限60s×1"
        );
        // second pass skips strict bypass legs, even with valid byType table
        let bypass_bt = json!({"action": "sell", "bypassDebounce": true,
            "sellDebounceByType": {"low_cap": win(WF)}});
        assert_eq!(summarize_sell_leg_debounce(Some(&[bypass_bt])).unwrap(), "立即卖×1");
        // bypass:false leg with byType counts; sellDebounceByType empty overrides raw byType
        let bp_false = json!({"action": "sell", "bypassDebounce": false, "sellDebounce": win(W),
            "sellDebounceByType": {}});
        assert_eq!(summarize_sell_leg_debounce(Some(&[bp_false.clone()])).unwrap(),
                   "冻结3500ms·证据5tick·上限120s×1");
        let raw_bt = json!({"action": "sell", "bypassDebounce": false,
            "sellDebounce": {"debounceMs": 3500, "minTicks": 5, "maxWaitMs": 120000,
                             "byType": {"low_cap": win(WF)}}});
        assert!(summarize_sell_leg_debounce(Some(&[raw_bt])).unwrap().contains("按类型覆盖 low_cap:冻结1000ms·证据1tick·上限60s×1"));
        // main pack F21 summary (40 sell legs) exact
        let mut pack: Vec<Value> = Vec::new();
        for i in 0..10 {
            pack.push(json!({"id": format!("bp{i}"), "action": "sell", "bypassDebounce": true}));
        }
        for _ in 0..11 {
            pack.push(json!({"action": "sell", "bypassDebounce": false, "sellDebounce": win((1500.0, 3.0, 60000.0))}));
        }
        for _ in 0..10 {
            pack.push(json!({"action": "sell", "bypassDebounce": false, "sellDebounce": win((2500.0, 3.0, 60000.0))}));
        }
        let mut one_5 = json!({"action": "sell", "bypassDebounce": false, "sellDebounce": win((3500.0, 5.0, 120000.0))});
        one_5["sellDebounceByType"] = json!({"low_cap": win(WF), "mid_cap": win(WM)});
        pack.push(one_5);
        pack.push(json!({"action": "sell", "bypassDebounce": false, "sellDebounce": win((3500.0, 8.0, 120000.0))}));
        for _ in 0..2 {
            pack.push(json!({"action": "sell", "bypassDebounce": false, "sellDebounce": win((8000.0, 5.0, 60000.0))}));
        }
        for _ in 0..10 {
            pack.push(json!({"action": "sell", "bypassDebounce": false, "sellDebounce": win((1000.0, 1.0, 60000.0)),
                             "sellDebounceByType": {"low_cap": win(WF), "mid_cap": win(WM)}}));
        }
        // Wait: 10+11+10+1+1+2+10 = 45; F21 pack actually has 10 bypass + 11 + 10 + 1 + 1 + 2 + 10? Spec sample says 10 bypass, 5 of 1000, 11 of 1500, 10 of 2500, 1 of 3500/5, 1 of 3500/8, 2 of 8000, byType low 10 + mid 10.
        // Build separate shape matching F21 exactly:
        pack.clear();
        for _ in 0..10 { pack.push(json!({"action": "sell", "bypassDebounce": true})); }
        for _ in 0..5 { pack.push(json!({"action": "sell", "bypassDebounce": false, "sellDebounce": win((1000.0, 1.0, 60000.0))})); }
        for _ in 0..11 { pack.push(json!({"action": "sell", "bypassDebounce": false, "sellDebounce": win((1500.0, 3.0, 60000.0))})); }
        for _ in 0..10 {
            pack.push(json!({"action": "sell", "bypassDebounce": false, "sellDebounce": win((2500.0, 3.0, 60000.0)),
                             "sellDebounceByType": {"low_cap": win(WF), "mid_cap": win(WM)}}));
        }
        pack.push(json!({"action": "sell", "bypassDebounce": false, "sellDebounce": win((3500.0, 5.0, 120000.0))}));
        pack.push(json!({"action": "sell", "bypassDebounce": false, "sellDebounce": win((3500.0, 8.0, 120000.0))}));
        for _ in 0..2 { pack.push(json!({"action": "sell", "bypassDebounce": false, "sellDebounce": win((8000.0, 5.0, 60000.0))})); }
        assert_eq!(pack.len(), 40);
        assert_eq!(
            summarize_sell_leg_debounce(Some(&pack)).unwrap(),
            "立即卖×10 ｜ 冻结1000ms·证据1tick·上限60s×5 ｜ 冻结1500ms·证据3tick·上限60s×11 ｜ 冻结2500ms·证据3tick·上限60s×10 ｜ 冻结3500ms·证据5tick·上限120s×1 ｜ 冻结3500ms·证据8tick·上限120s×1 ｜ 冻结8000ms·证据5tick·上限60s×2 ｜ 按类型覆盖 low_cap:冻结1000ms·证据1tick·上限60s×10 + mid_cap:冻结8000ms·证据5tick·上限60s×10"
        );
        // invalid sell leg throws
        let bad = vec![json!({"id": "x", "action": "sell"})];
        assert!(summarize_sell_leg_debounce(Some(&bad)).is_err());
    }

    #[test]
    fn max_sell_debounce_includes_bytype() {
        let legs = vec![
            json!({"id": "a", "action": "sell", "bypassDebounce": true, "sellDebounce": null}),
            json!({"id": "b", "action": "sell", "bypassDebounce": true, "sellDebounce": null}),
            json!({"id": "c", "action": "sell", "bypassDebounce": false, "sellDebounce": win(W)}),
            json!({"id": "d", "action": "sell", "bypassDebounce": false, "sellDebounce": win((2000.0, 0.0, 120000.0))}),
            json!({"id": "e", "action": "sell", "bypassDebounce": false, "sellDebounce": win((3500.0, 8.0, 120000.0))}),
            json!({"id": "f", "action": "buy", "bypassDebounce": false, "sellDebounce": null}),
        ];
        assert_eq!(max_sell_debounce_ms(Some(&legs)).unwrap(), 3500.0);
        assert_eq!(max_sell_debounce_ms(Some(&[])).unwrap(), 0.0);
        assert_eq!(max_sell_debounce_ms(None).unwrap(), 0.0);
        let only_bypass = vec![json!({"id": "x", "action": "sell", "bypassDebounce": true, "sellDebounce": null})];
        assert_eq!(max_sell_debounce_ms(Some(&only_bypass)).unwrap(), 0.0);
        // bypass leg with valid byType still contributes (JS second loop unconditional)
        let bypass_bt = vec![json!({"id": "x", "action": "sell", "bypassDebounce": true,
            "sellDebounceByType": {"mid_cap": win(WM)}})];
        assert_eq!(max_sell_debounce_ms(Some(&bypass_bt)).unwrap(), 8000.0);
        let bt_loaded = json!({"id": "s7", "action": "sell", "bypassDebounce": false,
            "sellDebounce": win(W), "sellDebounceByType": {"low_cap": win(WF), "mid_cap": win(WM)}});
        let bt_raw = json!({"id": "s8", "action": "sell",
            "sellDebounce": {"debounceMs": 3500, "minTicks": 5, "maxWaitMs": 120000, "byType": {"mid_cap": win(WM)}}});
        assert_eq!(max_sell_debounce_ms(Some(&[bt_loaded])).unwrap(), 8000.0);
        assert_eq!(max_sell_debounce_ms(Some(&[bt_raw])).unwrap(), 8000.0);
        let bad = vec![json!({"id": "x", "action": "sell"})];
        assert!(max_sell_debounce_ms(Some(&bad)).is_err());
    }
    #[test]
    fn resolve_invalid_preserves_noncanonical_key_order() {
        const PREFIX: &str = "卖腿[";
        // Minimal counterexample from QA B-1: minTicks before debounceMs.
        let leg = json!({
            "id": "x", "action": "sell",
            "sellDebounce": {"minTicks": 8, "debounceMs": 0}
        });
        let err = resolve_sell_leg_debounce(Some(&leg), None).unwrap_err();
        assert!(err.to_string().starts_with(PREFIX));
        assert!(
            err.to_string()
                .ends_with(": {\"sellDebounce\":{\"minTicks\":8,\"debounceMs\":0}}"),
            "got={}",
            err
        );
        // Nested byType key order + top-level bypassDebounce ordering.
        let leg2 = json!({
            "id": "y", "action": "sell", "bypassDebounce": false,
            "sellDebounce": {
                "minTicks": 8, "debounceMs": 0,
                "byType": {
                    "mid_cap": {"maxWaitMs": 5, "debounceMs": 0, "minTicks": 1},
                    "low_cap": {"minTicks": 2, "maxWaitMs": 3, "debounceMs": 4}
                }
            }
        });
        let err2 = resolve_sell_leg_debounce(Some(&leg2), None).unwrap_err();
        assert!(
            err2.to_string().ends_with(
                ": {\"bypassDebounce\":false,\"sellDebounce\":{\"minTicks\":8,\"debounceMs\":0,\"byType\":{\"mid_cap\":{\"maxWaitMs\":5,\"debounceMs\":0,\"minTicks\":1},\"low_cap\":{\"minTicks\":2,\"maxWaitMs\":3,\"debounceMs\":4}}}}"
            ),
            "got={}",
            err2
        );
        // Encoded Set/Map wrappers serialize as "{}" like JS JSON.stringify(new Set/Map).
        let leg3 = json!({
            "id": "z", "action": "sell",
            "sellDebounce": {
                "minTicks": 8, "debounceMs": 0,
                "set": {"$jsSet": [1, 2]}, "map": {"$jsMap": [["a", 1]]}
            }
        });
        let err3 = resolve_sell_leg_debounce(Some(&leg3), None).unwrap_err();
        assert!(
            err3.to_string().ends_with(
                ": {\"sellDebounce\":{\"minTicks\":8,\"debounceMs\":0,\"set\":{},\"map\":{}}}"
            ),
            "got={}",
            err3
        );
    }
    #[test]
    fn fire_trace_non_string_truthy_type_key_preserved() {
        let info_v = json!({
            "startTs": 1000, "ticksSeen": 1, "debounceMs": 100,
            "minTicks": 0, "maxWaitMs": 1000, "forced": false, "typeKey": 5
        });
        let info = FireInfo::from_value(&info_v);
        let v = serde_json::to_value(sell_debounce_fire_trace(&info, 1100.0)).unwrap();
        assert_eq!(v["type"], json!(5)); // raw truthy value preserved (not stringified)
        let info_zero = FireInfo::from_value(&json!({"startTs": 0, "typeKey": 0}));
        let v0 = serde_json::to_value(sell_debounce_fire_trace(&info_zero, 0.0)).unwrap();
        assert!(v0.get("type").is_none());
    }
}
